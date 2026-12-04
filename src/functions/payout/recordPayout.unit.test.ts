import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { NextApiRequest, NextApiResponse } from "next";
import type { AirdropDetailResponse, AirdropRecipientsResponse, PayoutRecipient } from "@/@types";
import type { ChainTx } from "@/functions/backend/chainTx";
import { baseAddressOf, stakeKeyOf, TOKEN } from "@/db/testing/chainFixtures";
import { callRoute, createTestDb } from "@/db/testing/routeHarness";
import type { Db } from "@/db/types";

// Mocked end to end (#54): runBatchedPayout → recordAirdropTx → /api/airdrops write routes →
// on-chain check against a fake chain → Postgres (PGlite) → read API. The fake chain sees exactly
// the outputs the payout built, and only indexes each tx after it was first asked for it.

const fake = vi.hoisted(() => ({
  creatorAddress: "",
  built: [] as { address: string; unit: string; quantity: string }[][],
  chain: new Map<string, ChainTx>(),
  lookups: new Map<string, number>(),
  tamper: null as null | ((tx: ChainTx) => ChainTx),
}));

vi.mock("@meshsdk/core", () => ({
  Transaction: class MockTransaction {
    outputs: { address: string; unit: string; quantity: string }[] = [];
    sendLovelace({ address }: { address: string }, quantity: string) {
      this.outputs.push({ address, unit: "lovelace", quantity });
      return this;
    }
    sendAssets({ address }: { address: string }, assets: { unit: string; quantity: string }[]) {
      this.outputs.push({ address, unit: "lovelace", quantity: "1200000" });
      for (const a of assets) this.outputs.push({ address, ...a });
      return this;
    }
    async build() {
      fake.built.push(this.outputs);
      return `unsigned-${fake.built.length - 1}`;
    }
  },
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
import { AirdropRecordError, completeAirdropRecord, createAirdropRecord, recordAirdropTx } from "@/functions/recordAirdropTx";
import { runBatchedPayout } from "./runBatchedPayout";

type Handler = (req: NextApiRequest, res: NextApiResponse) => unknown;

const routeFetch: typeof fetch = async (input, init) => {
  const m = String(input).match(/^\/api\/airdrops(?:\/([^/]+)\/(txs|complete))?$/);
  if (!m) throw new Error(`unexpected url ${String(input)}`);
  const handler: Handler = !m[1] ? listRoute : m[2] === "txs" ? txsRoute : completeRoute;
  const query: Record<string, string> = m[1] ? { airdrop_id: decodeURIComponent(m[1]) } : {};
  const r = await callRoute(handler, { method: init?.method, query, body: JSON.parse(String(init?.body)) });
  return new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers });
};
const options = { fetch: routeFetch, sleep: async () => undefined };

const CREATOR = 1;
const DEV = 99;

/** A wallet that "submits" by putting the last built tx on the fake chain, spent from the creator. */
const fakeWallet = () => {
  let n = 0;
  return {
    signTx: async (tx: string) => `signed:${tx}`,
    submitTx: async (signed: string) => {
      const outputs = fake.built[Number(signed.split("-").pop())];
      const txHash = (++n).toString(16).padStart(64, "a");
      const byAddress = new Map<string, { unit: string; quantity: string }[]>();
      for (const { address, unit, quantity } of outputs) byAddress.set(address, [...(byAddress.get(address) || []), { unit, quantity }]);
      fake.chain.set(txHash, {
        txHash,
        inputs: [{ address: fake.creatorAddress, amount: [{ unit: "lovelace", quantity: "900000000" }, { unit: TOKEN, quantity: "10000000" }] }],
        outputs: [
          ...[...byAddress].map(([address, amount]) => ({ address, amount })),
          { address: fake.creatorAddress, amount: [{ unit: "lovelace", quantity: "800000000" }] },
        ],
      });
      return txHash;
    },
  };
};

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
    fake.creatorAddress = baseAddressOf(CREATOR);
  });
  afterAll(async () => close?.());

  it("records each batch as it is submitted and lists the completed airdrop", async () => {
    const airdropId = await createAirdropRecord({ creatorStakeKey: stakeKeyOf(CREATOR), tokenId: TOKEN, method: "holders" }, options);
    const recordings: Promise<void>[] = [];

    const result = await runBatchedPayout({
      wallet: fakeWallet(),
      recipients,
      tokenId: TOKEN,
      batchSize: 2,
      devFee: { address: baseAddressOf(DEV), stakeKey: stakeKeyOf(DEV), lovelace: 2_500_000 },
      confirmTx: async () => undefined,
      onBatchSubmitted: ({ txHash, batchRecipients }) => {
        recordings.push(recordAirdropTx(airdropId, txHash, batchRecipients, options));
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.txHashes).toHaveLength(3);
    await Promise.all(recordings);
    await completeAirdropRecord(airdropId, options);

    // Every tx was first answered 202 (not indexed), then verified and stored.
    for (const txHash of result.txHashes) expect(fake.lookups.get(txHash)).toBe(4);

    const detail = await callRoute<AirdropDetailResponse>(detailRoute, { query: { airdrop_id: airdropId } });
    expect(detail.body).toMatchObject({ txCount: 3, recipientCount: 5, totalQty: "15000", method: "holders" });
    expect(detail.body.txs.map((t) => t.txHash).sort()).toEqual([...result.txHashes].sort());

    const stored = await callRoute<AirdropRecipientsResponse>(recipientsRoute, { query: { airdrop_id: airdropId, limit: "100" } });
    expect(stored.body.items.map(({ stakeKey, qty, txHash }) => ({ stakeKey, qty, txHash })).sort((a, b) => a.qty.length - b.qty.length || a.qty.localeCompare(b.qty))).toEqual(
      result.paidRecipients.map(({ stakeKey, quantity, txHash }) => ({ stakeKey, qty: String(quantity), txHash })),
    );
    expect(stored.body.items.some((i) => i.stakeKey === stakeKeyOf(DEV))).toBe(false); // service fee is not a recipient
  });

  it("refuses a batch whose on-chain outputs differ from the claim", async () => {
    fake.built.length = 0;
    fake.tamper = (tx) => ({ ...tx, outputs: tx.outputs.map((o) => ({ ...o, amount: o.amount.map((a) => (a.unit === TOKEN ? { ...a, quantity: "1" } : a)) })) });
    const airdropId = await createAirdropRecord({ creatorStakeKey: stakeKeyOf(CREATOR), tokenId: TOKEN, method: "custom" }, options);
    const errors: unknown[] = [];

    await runBatchedPayout({
      wallet: { ...fakeWallet(), submitTx: async (signed: string) => `b${(await fakeWallet().submitTx(signed)).slice(1)}` },
      recipients: recipients.slice(0, 1),
      tokenId: TOKEN,
      devFee: null,
      confirmTx: async () => undefined,
      onBatchSubmitted: async ({ txHash, batchRecipients }) => {
        fake.chain.set(txHash, fake.chain.get(`a${txHash.slice(1)}`)!);
        await recordAirdropTx(airdropId, txHash, batchRecipients, options).catch((e) => errors.push(e));
      },
    });
    fake.tamper = null;

    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(AirdropRecordError);
    expect((errors[0] as AirdropRecordError).status).toBe(422);
    expect((await callRoute(detailRoute, { query: { airdrop_id: airdropId } })).status).toBe(404);
  });
});
