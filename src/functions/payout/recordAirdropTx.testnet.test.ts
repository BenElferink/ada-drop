import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { NextApiRequest, NextApiResponse } from "next";
import type { PayoutRecipient } from "@/@types";
import type { ChainTx, ChainTxUtxo } from "@/functions/backend/chainTx";
import { decodeShelleyAddress } from "@/functions/backend/decodeShelleyAddress";
import { callRoute, createTestDb } from "@/db/testing/routeHarness";
import { testSigner, writeTokenFor } from "@/db/testing/writeTokenWallet";
import { airdropRecipients, airdrops, airdropTxs, tokens } from "@/db/schema";
import type { Db } from "@/db/types";
import { runBatchedPayout } from "./runBatchedPayout";
import { confirmTxOnChain } from "./confirmTxOnChain";
import {
  createPreprodWallet,
  getPreprodPayer,
  resolveFundingSource,
  sweepWalletsTo,
} from "./fundWalletFromFaucet";
import { createPreprodProvider, createPreprodTipSlot } from "./preprodProvider";
import { TransactionHash } from "@evolution-sdk/evolution";
import { createPreprodCip30Wallet } from "./preprodCip30Wallet.testnet";
import { fromEvolutionProtocolParams } from "./protocolParams";

// End to end on Cardano preprod (#54, #135): a real batched payout whose every tx is posted to the
// /api/airdrops write routes, with Koios preprod in place of the mainnet chain API and an in-memory
// Postgres. Since #135 the write API records mainnet airdrops only (Previews share the production
// database), so every preprod write is refused and nothing is stored. Recipients are the payer's
// own accounts 1..3, swept back afterwards, so a run spends only fees.

type KoiosUtxo = {
  value: string;
  payment_addr: { bech32: string };
  asset_list?: { policy_id: string; asset_name: string | null; quantity: string }[];
};

const fromKoios = (u: KoiosUtxo): ChainTxUtxo => ({
  address: u.payment_addr.bech32,
  amount: [
    { unit: "lovelace", quantity: u.value },
    ...(u.asset_list || []).map((a) => ({
      unit: a.policy_id + (a.asset_name || ""),
      quantity: a.quantity,
    })),
  ],
});

const koiosTx = vi.hoisted(() => ({
  get: async (txHash: string): Promise<ChainTx | null> => {
    const res = await fetch("https://preprod.koios.rest/api/v1/tx_utxos", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ _tx_hashes: [txHash] }),
    });
    if (res.status === 429) throw { status_code: 429 };
    if (!res.ok) throw new Error(`Koios ${res.status}`);
    const [tx] = (await res.json()) as { inputs: KoiosUtxo[]; outputs: KoiosUtxo[] }[];
    if (!tx) return null;
    return { txHash, inputs: tx.inputs.map(fromKoios), outputs: tx.outputs.map(fromKoios) };
  },
}));

let currentDb: Db | null = null;
vi.mock("@/db/client", () => ({ getDb: () => currentDb }));
vi.mock("@/functions/backend/chainTx", () => ({
  blockfrostChainTxSource: { getTxOutputs: (h: string) => koiosTx.get(h) },
}));
vi.mock("@/functions/backend/airdropTokenRow", () => ({
  airdropTokenRow: async (tokenId: string) => ({ tokenId, name: "ADA", ticker: "ADA", decimals: 6, thumb: "" }),
}));

import listRoute from "@/pages/api/airdrops";
import txsRoute from "@/pages/api/airdrops/[airdrop_id]/txs";
import completeRoute from "@/pages/api/airdrops/[airdrop_id]/complete";
import {
  AirdropRecordError,
  checkAirdropWriteToken,
  completeAirdropRecord,
  recordAirdropTx,
} from "@/functions/recordAirdropTx";

type Handler = (req: NextApiRequest, res: NextApiResponse) => unknown;

/** `fetch` that serves /api/airdrops/* from the route handlers in this process. */
const routeFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const m = url.match(/^\/api\/airdrops(?:\/([^/]+)\/(txs|complete))?$/);
  if (!m) throw new Error(`unexpected url ${url}`);
  const handler: Handler = !m[1] ? listRoute : m[2] === "txs" ? txsRoute : completeRoute;
  const query: Record<string, string> = m[1] ? { airdrop_id: decodeURIComponent(m[1]) } : {};
  const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
  const r = await callRoute(handler, { method: init?.method, query, body, headers: authorization ? { authorization } : {} });
  return new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers });
};

const { provider, name: providerName } = createPreprodProvider();
const fundingSource = resolveFundingSource();
const skip = fundingSource.kind === "none" && process.env.REQUIRE_TESTNET_SECRETS !== "1";

const PAYOUT_LOVELACE = 1_500_000;
const stakeKeyOf = (address: string) => decodeShelleyAddress(address)?.stakeAddress || "";

describe.skipIf(skip)("payout recording on Cardano preprod", () => {
  let close: () => Promise<void>;
  let db: Db;
  beforeAll(async () => {
    const t = await createTestDb();
    currentDb = db = t.db;
    close = t.close;
  });
  afterAll(async () => close?.());

  it("refuses to record a real preprod payout and stores no row (#135)", async () => {
    if (fundingSource.kind === "none") throw new Error(fundingSource.reason);
    console.log(`Chain provider: ${providerName}; verifier: Koios preprod`);

    const payer = await getPreprodPayer({ provider, source: fundingSource, minLovelace: 20_000_000 });
    const creatorStakeKey = stakeKeyOf(payer.address);

    // The payer as a CIP-30 wallet, as the browser hands it to the payout.
    const wallet = await createPreprodCip30Wallet({ mnemonic: payer.mnemonic, keyIndex: 0, provider });
    expect(wallet.address).toBe(payer.address);

    const recipientWallets = [];
    for (const accountIndex of [1, 2, 3]) {
      recipientWallets.push(await createPreprodWallet(payer.mnemonic, { provider, accountIndex }));
    }
    const recipients: PayoutRecipient[] = recipientWallets.map(({ address }) => ({
      stakeKey: stakeKeyOf(address),
      address,
      payout: PAYOUT_LOVELACE,
    }));
    expect(new Set([creatorStakeKey, ...recipients.map((r) => r.stakeKey)]).size).toBe(4);

    // A testnet key's write token is refused outright; a mainnet key's token can't record a testnet payout.
    const testnetToken = await writeTokenFor(testSigner(5, 0), { site: "localhost:3000" });
    const mainnetToken = await writeTokenFor(testSigner(5, 1), { site: "localhost:3000" });
    const refusedToken = await checkAirdropWriteToken(testnetToken.token, { fetch: routeFetch }).catch((e) => e);
    expect(refusedToken).toMatchObject({ status: 401 });
    expect(await checkAirdropWriteToken(mainnetToken.token, { fetch: routeFetch })).toMatchObject({ creatorStakeKey: testSigner(5, 1).stakeKey });

    const outcomes: Promise<unknown>[] = [];
    const submitted: string[] = [];
    const attempt = (p: Promise<unknown>) => p.then(() => "stored", (error) => error);

    try {
      const result = await runBatchedPayout({
        wallet: wallet.api,
        recipients,
        tokenId: "lovelace",
        devFee: null,
        getProtocolParams: async () => fromEvolutionProtocolParams(await provider.getProtocolParameters()),
        getTipSlot: createPreprodTipSlot(),
        isTxOnChain: (txHash) => provider.awaitTx(TransactionHash.fromHex(txHash), 2_000, 4_000).catch(() => false),
        confirmTx: (txHash) =>
          confirmTxOnChain(txHash, { provider, postConfirmDelayMs: 8_000, pollIntervalMs: 2_000, timeoutMs: 180_000 }),
        // As in run-payout.tsx: record right after submit, before the tx is confirmed.
        onBatchSubmitted: async ({ txHash, batchRecipients }) => {
          submitted.push(txHash);
          console.log(`Submitted https://preprod.cardanoscan.io/transaction/${txHash}`);
          outcomes.push(
            attempt(recordAirdropTx({ id: testnetToken.airdropId, tokenId: "lovelace", method: testnetToken.method }, txHash, batchRecipients, { fetch: routeFetch, writeToken: testnetToken.token })),
            attempt(recordAirdropTx({ id: mainnetToken.airdropId, tokenId: "lovelace", method: mainnetToken.method }, txHash, batchRecipients, { fetch: routeFetch, writeToken: mainnetToken.token })),
          );
        },
      });
      expect(result.error).toBeUndefined();
      expect(submitted).toEqual(result.txHashes);

      const results = await Promise.all(outcomes);
      for (const [i, outcome] of results.entries()) {
        console.log(`Record attempt ${i} → ${(outcome as AirdropRecordError).status} ${(outcome as Error).message}`);
        expect(outcome).toBeInstanceOf(AirdropRecordError);
        // testnet token: 401 · mainnet token: 400, the claim's testnet stake keys are refused before any chain lookup
        expect(outcome).toMatchObject(
          i % 2 === 0
            ? { status: 401, message: "The write token must be signed by a mainnet stake key" }
            : { status: 400, message: expect.stringContaining("must be a mainnet stake address") },
        );
      }
      const completed = await attempt(completeAirdropRecord(mainnetToken.airdropId, { fetch: routeFetch, writeToken: mainnetToken.token }));
      expect(completed).toMatchObject({ status: 409 });

      for (const table of [airdrops, airdropTxs, airdropRecipients, tokens]) expect(await db.select().from(table)).toEqual([]);
      const listed = await callRoute<{ items: { id: string }[] }>(listRoute);
      expect(listed.body.items).toEqual([]);
    } finally {
      const sweep = await sweepWalletsTo(recipientWallets, payer.address, provider);
      if (sweep) {
        console.log(`Swept ${sweep.lovelace} lovelace back: https://preprod.cardanoscan.io/transaction/${sweep.txHash}`);
        await confirmTxOnChain(sweep.txHash, { provider, postConfirmDelayMs: 0 });
      }
    }
  });
});
