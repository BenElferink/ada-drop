import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextApiRequest, NextApiResponse } from "next";
import type { AirdropDetailResponse, AirdropRecipientsResponse, PayoutRecipient } from "@/@types";
import type { ChainTx } from "@/functions/backend/chainTx";
import { baseAddressOf, stakeKeyOf, TOKEN } from "@/db/testing/chainFixtures";
import { callRoute, createTestDb } from "@/db/testing/routeHarness";
import { baseAddressOfSigner, testSigner, writeTokenFor } from "@/db/testing/writeTokenWallet";
import type { Db } from "@/db/types";
import { writeRateLimits } from "@/db/schema";

// Mocked end to end (#54, #135): the creator's write token (CIP-30 signData by a test key) →
// runBatchedPayout → recordAirdropTx → /api/airdrops write routes → on-chain check against a fake
// mainnet chain → Postgres (PGlite) → read API. The fake chain sees exactly the outputs the payout
// built, and only indexes each tx after it was first asked for it. Localhost and PGlite only.

const fake = vi.hoisted(() => ({
  creatorAddress: "",
  chain: new Map<string, ChainTx>(),
  lookups: new Map<string, number>(),
  tamper: null as null | ((tx: ChainTx) => ChainTx),
}));

let currentDb: Db | null = null;
vi.mock("@/db/client", () => ({ getDb: () => currentDb }));
vi.mock("@/functions/sleep", () => ({ sleep: async () => undefined }));
vi.mock("@/functions/backend/airdropTokenRow", () => ({
  airdropTokenRow: async (tokenId: string) => ({ tokenId, name: "HOSKY", ticker: "HOSKY", decimals: 0, thumb: "" }),
}));
vi.mock("@/functions/backend/chainTx", () => ({
  blockfrostChainTxSource: {
    getTxOutputs: async (txHash: string) => {
      const seen = (fake.lookups.get(txHash) || 0) + 1;
      fake.lookups.set(txHash, seen);
      if (seen <= 3) return null; // first request: not indexed yet → 202
      const tx = fake.chain.get(txHash) ?? null;
      return tx && fake.tamper ? fake.tamper(tx) : tx;
    },
  },
}));

import listRoute from "@/pages/api/airdrops";
import detailRoute from "@/pages/api/airdrops/[airdrop_id]";
import recipientsRoute from "@/pages/api/airdrops/[airdrop_id]/recipients";
import txsRoute from "@/pages/api/airdrops/[airdrop_id]/txs";
import completeRoute from "@/pages/api/airdrops/[airdrop_id]/complete";
import { AirdropRecordError, checkAirdropWriteToken, completeAirdropRecord, recordAirdropTx } from "@/functions/recordAirdropTx";
import * as Address from "@evolution-sdk/evolution/Address";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import { runBatchedPayout } from "./runBatchedPayout";
import { MAINNET_PROTOCOL_PARAMS } from "./fixtures/mainnetProtocolParams";
import { createMockLedger, testWallet } from "./fixtures/mockCip30Ledger";
import { ada, assetsOf } from "./fixtures/plannerWallets";
import { txHashOfCbor } from "./txMeasure";

type Handler = (req: NextApiRequest, res: NextApiResponse) => unknown;

const routeFetch: typeof fetch = async (input, init) => {
  const m = String(input).match(/^\/api\/airdrops(?:\/([^/]+)\/(txs|complete))?$/);
  if (!m) throw new Error(`unexpected url ${String(input)}`);
  const handler: Handler = !m[1] ? listRoute : m[2] === "txs" ? txsRoute : completeRoute;
  const query: Record<string, string> = m[1] ? { airdrop_id: decodeURIComponent(m[1]) } : {};
  const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
  const r = await callRoute(handler, { method: init?.method, query, body: JSON.parse(String(init?.body)), headers: authorization ? { authorization } : {} });
  return new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers });
};
const options = { fetch: routeFetch, sleep: async () => undefined };

// The creator's stake key, whose wallet signs the write token (its UTxOs on the fake chain carry it).
const CREATOR = testSigner(1);
const DEV = 99;

/** Signs the creator's write token (as connecting the wallet does) and checks it with the server; a new airdrop id. */
const proveCreator = async (method: "holders" | "custom") => {
  const { token: writeToken, airdropId } = await writeTokenFor(CREATOR, { tokenId: TOKEN, method });
  expect(await checkAirdropWriteToken(writeToken, options)).toMatchObject({ creatorStakeKey: CREATOR.stakeKey });
  return { airdropId, target: { id: airdropId, tokenId: TOKEN, method }, writeOptions: { ...options, writeToken } };
};

/**
 * The creator's wallet on a mock ledger. Each submit also puts the TX on the fake chain the record
 * routes verify against, spent from the creator, with the outputs the planned TX really has.
 */
const creatorWallet = () => {
  // Fragmented: the 15,000 tokens sit 20 per UTxO, so paying them takes 750+ inputs and the
  // planner has to spread the payout over several chained TXs.
  const shapes = Array.from({ length: 760 }, () => ({ lovelace: ada(1.2), assets: { [TOKEN]: 20n } }));
  const w = testWallet(31, [...shapes, { lovelace: ada(50) }], 1);
  const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos });
  const submitTx = ledger.wallet.submitTx;
  ledger.wallet.submitTx = async (signed: string) => {
    const txHash = await submitTx(signed);
    const tx = Transaction.fromCBORHex(signed);
    fake.chain.set(txHashOfCbor(signed), {
      txHash,
      inputs: [{ address: fake.creatorAddress, amount: [{ unit: "lovelace", quantity: "900000000" }, { unit: TOKEN, quantity: "10000000" }] }],
      outputs: tx.body.outputs.map((o) => {
        const address = Address.toBech32(o.address);
        return {
          address: address === w.address ? fake.creatorAddress : address,
          amount: [
            { unit: "lovelace", quantity: String(o.assets.lovelace) },
            ...Object.entries(assetsOf(o.assets)).map(([unit, q]) => ({ unit, quantity: String(q) })),
          ],
        };
      }),
    });
    return txHash;
  };
  return ledger;
};

const payoutDefaults = (ledger: ReturnType<typeof creatorWallet>) => ({
  wallet: ledger.wallet,
  getProtocolParams: async () => MAINNET_PROTOCOL_PARAMS,
  getTipSlot: async () => Math.floor(Date.now() / 1000),
  confirmTx: ledger.confirmTx,
  isTxOnChain: ledger.isTxOnChain,
});

const recipients: PayoutRecipient[] = [11, 12, 13, 14, 15].map((seed, i) => ({
  stakeKey: stakeKeyOf(seed),
  address: baseAddressOf(seed),
  payout: 1000 * (i + 1),
}));

describe("payout → verified airdrop record (mocked chain)", () => {
  let close: () => Promise<void>;
  beforeAll(async () => {
    const t = await createTestDb();
    currentDb = t.db;
    close = t.close;
    fake.creatorAddress = baseAddressOfSigner(CREATOR);
  });
  afterAll(async () => close?.());
  // each test pays from one IP within a minute: start with fresh chain-call budgets (#135)
  beforeEach(async () => {
    await currentDb!.delete(writeRateLimits);
  });

  it("records each batch as it is submitted and lists the completed airdrop", async () => {
    const { airdropId, target, writeOptions } = await proveCreator("holders");
    expect((await callRoute(detailRoute, { query: { airdrop_id: airdropId } })).status).toBe(404); // nothing stored yet
    const recordings: Promise<void>[] = [];

    const ledger = creatorWallet();
    const result = await runBatchedPayout({
      ...payoutDefaults(ledger),
      recipients,
      tokenId: TOKEN,
      devFee: { address: baseAddressOf(DEV), stakeKey: stakeKeyOf(DEV), lovelace: 2_500_000 },
      onBatchSubmitted: ({ txHash, batchRecipients }) => {
        recordings.push(recordAirdropTx(target, txHash, batchRecipients, writeOptions));
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.txHashes.length).toBeGreaterThanOrEqual(2);
    expect(result.signing.bulkCalls).toBe(1);
    await Promise.all(recordings);
    await completeAirdropRecord(airdropId, writeOptions);

    // Every tx was first answered 202 (not indexed), then verified and stored.
    for (const txHash of result.txHashes) expect(fake.lookups.get(txHash)).toBe(4);

    const detail = await callRoute<AirdropDetailResponse>(detailRoute, { query: { airdrop_id: airdropId } });
    expect(detail.body).toMatchObject({ creatorStakeKey: CREATOR.stakeKey, txCount: result.txHashes.length, recipientCount: 5, totalQty: "15000", method: "holders" });
    expect(detail.body.txs.map((t) => t.txHash).sort()).toEqual([...result.txHashes].sort());

    const stored = await callRoute<AirdropRecipientsResponse>(recipientsRoute, { query: { airdrop_id: airdropId, limit: "100" } });
    expect(stored.body.items.map(({ stakeKey, qty, txHash }) => ({ stakeKey, qty, txHash })).sort((a, b) => a.qty.length - b.qty.length || a.qty.localeCompare(b.qty))).toEqual(
      result.paidRecipients.map(({ stakeKey, quantity, txHash }) => ({ stakeKey, qty: String(quantity), txHash })),
    );
    expect(stored.body.items.some((i) => i.stakeKey === stakeKeyOf(DEV))).toBe(false); // service fee is not a recipient
  });

  it("refuses a batch whose on-chain outputs differ from the claim", async () => {
    fake.tamper = (tx) => ({ ...tx, outputs: tx.outputs.map((o) => ({ ...o, amount: o.amount.map((a) => (a.unit === TOKEN ? { ...a, quantity: "1" } : a)) })) });
    const { airdropId, target, writeOptions } = await proveCreator("custom");
    const errors: unknown[] = [];

    await runBatchedPayout({
      ...payoutDefaults(creatorWallet()),
      recipients: recipients.slice(0, 1),
      tokenId: TOKEN,
      devFee: null,
      onBatchSubmitted: async ({ txHash, batchRecipients }) => {
        await recordAirdropTx(target, txHash, batchRecipients, writeOptions).catch((e) => errors.push(e));
      },
    });
    fake.tamper = null;

    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(AirdropRecordError);
    expect((errors[0] as AirdropRecordError).status).toBe(422);
    expect((await callRoute(detailRoute, { query: { airdrop_id: airdropId } })).status).toBe(404);
  });
});
