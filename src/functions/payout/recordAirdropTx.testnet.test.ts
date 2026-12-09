import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { NextApiRequest, NextApiResponse } from "next";
import type {
  AirdropDetailResponse,
  AirdropRecipientsResponse,
  PayoutRecipient,
} from "@/@types";
import type { ChainTx, ChainTxUtxo } from "@/functions/backend/chainTx";
import { decodeShelleyAddress } from "@/functions/backend/decodeShelleyAddress";
import { callRoute, createTestDb } from "@/db/testing/routeHarness";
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

// End to end on Cardano preprod (#54): a real batched payout whose every tx is recorded through
// the /api/airdrops write routes, verified on-chain (Koios preprod in place of the mainnet chain
// API), and stored in an in-memory Postgres. Recipients are the payer's own accounts 1..3, swept
// back afterwards, so a run spends only fees.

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
import detailRoute from "@/pages/api/airdrops/[airdrop_id]";
import recipientsRoute from "@/pages/api/airdrops/[airdrop_id]/recipients";
import txsRoute from "@/pages/api/airdrops/[airdrop_id]/txs";
import completeRoute from "@/pages/api/airdrops/[airdrop_id]/complete";
import {
  AirdropRecordError,
  completeAirdropRecord,
  createAirdropRecord,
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
  const r = await callRoute(handler, { method: init?.method, query, body });
  return new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers });
};

const { provider, name: providerName } = createPreprodProvider();
const fundingSource = resolveFundingSource();
const skip = fundingSource.kind === "none" && process.env.REQUIRE_TESTNET_SECRETS !== "1";

const PAYOUT_LOVELACE = 1_500_000;
const stakeKeyOf = (address: string) => decodeShelleyAddress(address)?.stakeAddress || "";

describe.skipIf(skip)("payout recording on Cardano preprod", () => {
  let close: () => Promise<void>;
  beforeAll(async () => {
    const t = await createTestDb();
    currentDb = t.db;
    close = t.close;
  });
  afterAll(async () => close?.());

  it("records every batch of a real payout as verified rows, and rejects a false claim", async () => {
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

    const options = { fetch: routeFetch };
    const airdropId = await createAirdropRecord({ creatorStakeKey, tokenId: "lovelace", method: "custom" }, options);
    const other = await createAirdropRecord({ creatorStakeKey, tokenId: "lovelace", method: "custom" }, options);
    const recordings: Promise<void>[] = [];
    const submitted: string[] = [];
    let lie: unknown = "not tried";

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
          if (submitted.length === 1) {
            // First, a false claim about this real tx (1 lovelace too much) under another airdrop:
            // answered 202 until the chain has it, then refused.
            const [first] = batchRecipients;
            lie = await recordAirdropTx(other, txHash, [{ ...first, quantity: first.quantity + 1 }], options).then(
              () => "stored",
              (error) => error,
            );
          }
          recordings.push(recordAirdropTx(airdropId, txHash, batchRecipients, options));
        },
      });
      expect(result.error).toBeUndefined();
      await Promise.all(recordings);
      await completeAirdropRecord(airdropId, options);

      expect(submitted).toEqual(result.txHashes);
      const detail = await callRoute<AirdropDetailResponse>(detailRoute, { query: { airdrop_id: airdropId } });
      expect(detail.status).toBe(200);
      expect(detail.body).toMatchObject({
        creatorStakeKey,
        txCount: submitted.length,
        recipientCount: 3,
        totalQty: String(3 * PAYOUT_LOVELACE),
      });
      expect(detail.body.txs.map((t) => t.txHash).sort()).toEqual([...submitted].sort());
      console.log(`GET /api/airdrops/${airdropId} → ${detail.status}\n${JSON.stringify(detail.body, null, 2)}`);

      const stored = await callRoute<AirdropRecipientsResponse>(recipientsRoute, { query: { airdrop_id: airdropId } });
      expect(stored.body.items.map((i) => i.stakeKey).sort()).toEqual(recipients.map((r) => r.stakeKey).sort());

      // Recording the same tx again changes nothing.
      await recordAirdropTx(airdropId, submitted[0], result.paidRecipients.filter((r) => r.txHash === submitted[0]), options);
      const again = await callRoute<AirdropDetailResponse>(detailRoute, { query: { airdrop_id: airdropId } });
      expect(again.body.txCount).toBe(submitted.length);

      // The false claim was refused and stored nothing.
      console.log(`False claim (1 lovelace too much) on ${submitted[0]} → ${(lie as AirdropRecordError).status} ${(lie as Error).message}`);
      expect(lie).toBeInstanceOf(AirdropRecordError);
      expect(lie).toMatchObject({ status: 422 });
      expect((await callRoute(detailRoute, { query: { airdrop_id: other } })).status).toBe(404); // still unlisted

      const listed = await callRoute<{ items: { id: string }[] }>(listRoute);
      expect(listed.body.items.map((i) => i.id)).toEqual([airdropId]);
    } finally {
      const sweep = await sweepWalletsTo(recipientWallets, payer.address, provider);
      if (sweep) {
        console.log(`Swept ${sweep.lovelace} lovelace back: https://preprod.cardanoscan.io/transaction/${sweep.txHash}`);
        await confirmTxOnChain(sweep.txHash, { provider, postConfirmDelayMs: 0 });
      }
    }
  });
});
