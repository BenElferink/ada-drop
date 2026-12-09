import { describe, expect, it } from "vitest";
import type { PayoutRecipient, StakeKey } from "@/@types";
import { MAINNET_PROTOCOL_PARAMS as PP } from "./fixtures/mainnetProtocolParams";
import { createMockLedger, testWallet, type MockWalletOptions } from "./fixtures/mockCip30Ledger";
import { ada, makeRecipients, nftUnit, policy, rng } from "./fixtures/plannerWallets";
import type { PlannerAssets } from "./planTypes";
import { DEFAULT_EXPIRY_GRACE_MS, DEFAULT_TTL_SECONDS, getUnpaidRecipients, runBatchedPayout } from "./runBatchedPayout";
import type { BatchSubmittedInfo, RunBatchedPayoutParams } from "./types";

const TOKEN = `${"ab".repeat(28)}${Buffer.from("DROP").toString("hex")}`;

/** A fragmented, NFT-heavy wallet: dust, NFT UTxOs, and one big ADA UTxO. */
const nftHeavyShapes = (seed: number, tokens = 0n) => {
  const r = rng(seed);
  const pol = policy(r);
  const shapes: { lovelace: bigint; assets?: PlannerAssets }[] = [];
  for (let i = 0; i < 40; i += 1) shapes.push({ lovelace: ada(1.2) });
  for (let i = 0; i < 30; i += 1) {
    const assets: PlannerAssets = {};
    for (let j = 0; j < 6; j += 1) assets[nftUnit(r, pol)] = 1n;
    shapes.push({ lovelace: ada(2), assets });
  }
  shapes.push({ lovelace: ada(5_000), ...(tokens ? { assets: { [TOKEN]: tokens } } : {}) });
  return shapes;
};

type Setup = {
  recipients: PayoutRecipient[];
  tokenId?: string;
  wallet?: Partial<MockWalletOptions>;
  shapes?: { lovelace: bigint; assets?: PlannerAssets }[];
  params?: Partial<RunBatchedPayoutParams>;
};

const setup = ({ recipients, tokenId = "lovelace", wallet = {}, shapes, params = {} }: Setup) => {
  const w = testWallet(7, shapes ?? nftHeavyShapes(8, tokenId === "lovelace" ? 0n : 10_000_000n));
  const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos, ...wallet });
  const submitted: BatchSubmittedInfo[] = [];
  const run = (overrides: Partial<RunBatchedPayoutParams> = {}) =>
    runBatchedPayout({
      wallet: ledger.wallet,
      recipients,
      tokenId,
      devFee: null,
      getProtocolParams: async () => PP,
      getTipSlot: async () => Math.floor(Date.now() / 1000),
      confirmTx: ledger.confirmTx,
      isTxOnChain: ledger.isTxOnChain,
      settleMs: 30_000,
      settlePollMs: 10_000,
      wait: async () => undefined,
      onBatchSubmitted: (info) => {
        ledger.events.push(`record:${info.txHash}`);
        submitted.push(info);
      },
      ...params,
      ...overrides,
    });
  return { w, ledger, submitted, run };
};

/** Every recipient got exactly one output, of exactly its payout, in a block. */
const expectPaidExactlyOnce = (ledger: ReturnType<typeof createMockLedger>, recipients: PayoutRecipient[], tokenId: string) => {
  for (const r of recipients) {
    const outs = ledger.paidTo(r.address);
    expect(outs, `${r.stakeKey} outputs`).toHaveLength(1);
    if (tokenId === "lovelace") expect(outs[0].lovelace).toBe(BigInt(r.payout));
    else expect(outs[0].assets[tokenId]).toBe(BigInt(r.payout));
  }
};

/** Each TX is recorded right after its submit and before its confirmation. */
const expectRecordedBeforeConfirm = (events: string[]) => {
  for (const e of events.filter((x) => x.startsWith("confirm:"))) {
    const hash = e.slice("confirm:".length);
    const submit = events.indexOf(`submit:${hash}`);
    const record = events.indexOf(`record:${hash}`);
    expect(submit).toBeGreaterThanOrEqual(0);
    expect(record).toBeGreaterThan(submit);
    expect(events.indexOf(e)).toBeGreaterThan(record);
  }
};

const lovelaceRecipients = (n: number, seed = 1) => makeRecipients(rng(seed), n, () => 1_500_000, { networkId: 0 });

describe("getUnpaidRecipients", () => {
  it("excludes under-min lovelace and already-paid recipients", () => {
    const recipients: PayoutRecipient[] = [
      { stakeKey: "a", address: "addr_a", payout: 2_000_000 },
      { stakeKey: "b", address: "addr_b", payout: 500_000 },
      { stakeKey: "c", address: "addr_c", payout: 2_000_000, txHash: "x" },
      { stakeKey: "d", address: "addr_d", payout: 2_000_000 },
    ];
    expect(getUnpaidRecipients(recipients, "lovelace", new Set(["d"])).map((r) => r.stakeKey)).toEqual(["a"]);
    expect(getUnpaidRecipients(recipients, TOKEN, new Set()).map((r) => r.stakeKey)).toEqual(["a", "b", "d"]);
  });
});

describe("runBatchedPayout with bulk signing", { timeout: 30_000 }, () => {
  it("signs the whole chain in one CIP-103 call and pays every recipient once", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, submitted, run } = setup({ recipients });
    const result = await run();

    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.txHashes.length).toBeGreaterThanOrEqual(3);
    expect(ledger.signCalls).toEqual([{ kind: "bulk", txs: result.txHashes.length }]);
    expect(result.signing).toMatchObject({ bulkCalls: 1, singleCalls: 0, sequentialFallback: false, maxTxsPerApproval: result.txHashes.length });
    expect(ledger.blocks.map((b) => b.hash)).toEqual(result.txHashes);
    expect(submitted.map((s) => s.batchIndex)).toEqual(result.txHashes.map((_, i) => i));
    expect(submitted.every((s) => s.batchCount === result.txHashes.length)).toBe(true);
    expect(result.paidRecipients).toHaveLength(600);
    expect(result.recipients.every((r) => !!r.txHash)).toBe(true);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
    expectRecordedBeforeConfirm(ledger.events);
  });

  it("pays a native token from an NFT-heavy wallet, with the dev fee once in the first TX", async () => {
    const recipients = makeRecipients(rng(2), 250, () => 1_000, { networkId: 0 });
    const dev = { stakeKey: "stake_test1dev" as StakeKey, address: lovelaceRecipients(1, 99)[0].address, lovelace: 5_000_000 };
    const { ledger, run } = setup({ recipients, tokenId: TOKEN, params: { devFee: dev } });
    const result = await run();

    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.devFeePaid).toBe(true);
    expect(result.signing.bulkCalls).toBe(1);
    expectPaidExactlyOnce(ledger, recipients, TOKEN);
    const devOuts = ledger.paidTo(dev.address);
    expect(devOuts).toHaveLength(1);
    expect(devOuts[0].txHash).toBe(result.txHashes[0]);
    expect(result.paidRecipients.some((p) => p.stakeKey === dev.stakeKey)).toBe(false);
  });

  it("skips recipients below the minimum and those already paid", async () => {
    const recipients = lovelaceRecipients(10);
    recipients[0].payout = 500_000;
    recipients[1].txHash = "f".repeat(64);
    const { ledger, run } = setup({ recipients, params: { paidStakeKeys: new Set([recipients[2].stakeKey]) } });
    const result = await run();
    expect(result.ended).toBe(true);
    expect(result.paidRecipients.map((p) => p.stakeKey)).toEqual(recipients.slice(3).map((r) => r.stakeKey));
    for (const r of recipients.slice(0, 3)) expect(ledger.paidTo(r.address)).toHaveLength(0);
  });
});

describe("runBatchedPayout fallbacks", { timeout: 30_000 }, () => {
  it("without CIP-103: one signTx per TX, chain still sent in one go", async () => {
    const recipients = lovelaceRecipients(500);
    const { ledger, run } = setup({ recipients, wallet: { cip103: false } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(ledger.signCalls.every((c) => c.kind === "single")).toBe(true);
    expect(ledger.signCalls).toHaveLength(result.txHashes.length);
    expect(result.signing).toMatchObject({ bulkCalls: 0, singleCalls: result.txHashes.length, sequentialFallback: false });
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("without CIP-103, refusing chained inputs: sends what it signed, then one TX per round", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { cip103: false, unknownInputs: "throw" } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.signing.sequentialFallback).toBe(true);
    expect(result.txHashes.length).toBeGreaterThanOrEqual(3);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
    expectRecordedBeforeConfirm(ledger.events);
  });

  it("CIP-103 wallet that refuses a chained TX: falls back to signing one TX at a time", async () => {
    const recipients = lovelaceRecipients(500);
    const { ledger, run } = setup({ recipients, wallet: { unknownInputs: "throw" } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(ledger.signCalls[0]).toMatchObject({ kind: "bulk" });
    expect(ledger.signCalls.slice(1).every((c) => c.kind === "single")).toBe(true);
    expect(result.signing).toMatchObject({ bulkCalls: 1, sequentialFallback: true });
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("CIP-103 wallet that leaves out the chained input's witness: sends the signed prefix, replans the rest", async () => {
    // One UTxO only: TX k+1 spends nothing but TX k's change, which the wallet doesn't know yet.
    const shapes = [{ lovelace: ada(2_000) }];
    const recipients = lovelaceRecipients(500);
    const { ledger, run } = setup({ recipients, shapes, wallet: { unknownInputs: "omit" } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.signing.sequentialFallback).toBe(true);
    expect(ledger.signCalls[0].kind).toBe("bulk");
    expect(ledger.signCalls[0].txs).toBeGreaterThanOrEqual(2);
    // Nothing missing a witness was ever submitted (the ledger would have thrown).
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("submit fails mid-chain once: confirms the TXs before it and sends it again", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { submit: (attempt) => (attempt === 2 ? "reject" : "ok") } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.signing.bulkCalls).toBe(1); // no replan, no second approval
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
    expectRecordedBeforeConfirm(ledger.events);
  });

  it("submit of TX k fails twice and it isn't seen: stops with it unresolved, waits while it can land, replans once it expired", async () => {
    const recipients = lovelaceRecipients(600);
    let firstHash = "";
    const start = Date.now();
    let clock = start;
    const { ledger, submitted, run } = setup({
      recipients,
      // The chain's tip follows the same clock: the TX expires when the tip passes its TTL slot.
      params: { now: () => clock, getTipSlot: async () => Math.floor(clock / 1000) },
      wallet: {
        submit: (attempt, hash) => {
          if (attempt === 1) firstHash = hash;
          return attempt === 2 || attempt === 3 ? "reject" : "ok";
        },
      },
    });
    const first = await run();
    expect(first.errorCode).toBe("SUBMIT_FAILED");
    expect(first.error).toContain("Nothing was resent");
    expect(first.txHashes).toEqual([firstHash]);
    expect(first.unresolvedTxs).toHaveLength(1);
    const [stuck] = first.unresolvedTxs;
    expect(stuck.txHash).not.toBe(firstHash);
    expect(stuck.recipients.length).toBeGreaterThan(0);
    expect(stuck.expiresAt).toBe(start + DEFAULT_TTL_SECONDS * 1000);

    const resume = (r: typeof first) => ({
      recipients: r.recipients,
      paidStakeKeys: r.paidStakeKeys,
      paidRecipients: r.paidRecipients,
      devFeePaid: r.devFeePaid,
      unresolvedTxs: r.unresolvedTxs,
    });
    // Still inside its validity window: nothing is planned, signed or sent.
    clock += 30 * 60 * 1000;
    const signsBefore = ledger.signCalls.length;
    const waiting = await run(resume(first));
    expect(waiting.errorCode).toBe("SUBMIT_FAILED");
    expect(waiting.error).toContain("may still reach the chain");
    expect(waiting.unresolvedTxs).toEqual(first.unresolvedTxs);
    expect(ledger.signCalls.length).toBe(signsBefore);
    expect(waiting.txHashes).toEqual([firstHash]);

    // Past its TTL and the grace: it can't land any more, so its recipients are planned again.
    clock = stuck.expiresAt + DEFAULT_EXPIRY_GRACE_MS + 2_000;
    const done = await run(resume(waiting));
    expect(done.error).toBeUndefined();
    expect(done.ended).toBe(true);
    expect(done.unresolvedTxs).toEqual([]);
    expect(done.txHashes[0]).toBe(firstHash);
    expect(done.txHashes).not.toContain(stuck.txHash);
    expect(new Set(submitted.map((s) => s.txHash)).size).toBe(submitted.length);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("a failed submit that lands after the run stopped is recorded by the next run, not paid again", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { submit: (attempt) => (attempt === 2 ? "accept-then-throw" : "ok") } });
    // The chain API lags past the settle window: the TX looks absent.
    const first = await run({ isTxOnChain: async () => false });
    expect(first.errorCode).toBe("SUBMIT_FAILED");
    expect(first.unresolvedTxs).toHaveLength(1);
    const lateHash = first.unresolvedTxs[0].txHash;
    expect(first.txHashes).not.toContain(lateHash);
    expect(ledger.blocks.map((b) => b.hash)).toContain(lateHash); // it did land

    const done = await run({
      recipients: first.recipients,
      paidStakeKeys: first.paidStakeKeys,
      paidRecipients: first.paidRecipients,
      devFeePaid: first.devFeePaid,
      unresolvedTxs: first.unresolvedTxs,
    });
    expect(done.error).toBeUndefined();
    expect(done.ended).toBe(true);
    expect(done.unresolvedTxs).toEqual([]);
    expect(done.txHashes).toContain(lateHash);
    expect(done.txHashes).toEqual(ledger.blocks.map((b) => b.hash));
    expect(done.paidRecipients.filter((p) => p.txHash === lateHash)).toHaveLength(first.unresolvedTxs[0].recipients.length);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("confirming earlier TXs fails right after TX k's submit errored: TX k stays unresolved and is recorded once it landed", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { submit: (attempt) => (attempt === 2 ? "accept-then-throw" : "ok") } });
    let confirms = 0;
    const first = await run({
      confirmTx: async (txHash) => {
        confirms += 1;
        if (confirms === 1) {
          ledger.mine();
          throw new Error("Chain busy (503)");
        }
        return ledger.confirmTx(txHash);
      },
    });
    expect(first.errorCode).toBe("CHAIN_ERROR");
    expect(first.unresolvedTxs).toHaveLength(1);
    const lateHash = first.unresolvedTxs[0].txHash;
    expect(ledger.blocks.map((b) => b.hash)).toContain(lateHash);

    const done = await run({
      recipients: first.recipients,
      paidStakeKeys: first.paidStakeKeys,
      paidRecipients: first.paidRecipients,
      devFeePaid: first.devFeePaid,
      unresolvedTxs: first.unresolvedTxs,
    });
    expect(done.error).toBeUndefined();
    expect(done.ended).toBe(true);
    expect(done.txHashes).toEqual(ledger.blocks.map((b) => b.hash));
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("a wallet whose UTxO view lags the chain: inputs this run spent are never planned again", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { cip103: false, unknownInputs: "throw", staleView: true } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.signing.sequentialFallback).toBe(true);
    expect(result.unresolvedTxs).toEqual([]);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("a TX close to its TTL isn't sent: the rest of the chain is replanned with a fresh TTL", async () => {
    const recipients = lovelaceRecipients(600);
    const start = Date.now();
    let calls = 0;
    // Call 1 plans, call 2 checks TX 0; from TX 1 on the chain's TTL has (almost) passed.
    const now = () => (++calls <= 2 ? start : start + DEFAULT_TTL_SECONDS * 1000);
    const { ledger, submitted, run } = setup({ recipients, params: { now } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.signing.bulkCalls).toBe(2);
    expect(new Set(submitted.map((s) => s.txHash)).size).toBe(submitted.length);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("TTL margin reached while retrying a TX whose first submit reached the node: settled, never replanned blind", async () => {
    const recipients = lovelaceRecipients(600);
    const start = Date.now();
    let late = false;
    const { ledger, run } = setup({ recipients, wallet: { submit: (attempt) => (attempt === 2 ? "accept-then-throw" : "ok") } });
    const result = await run({
      now: () => (late ? start + DEFAULT_TTL_SECONDS * 1000 : start),
      confirmTx: async (txHash) => {
        late = true; // confirming the TXs before it takes us into the TTL margin
        return ledger.confirmTx(txHash);
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.unresolvedTxs).toEqual([]);
    expect(result.txHashes).toEqual(ledger.blocks.map((b) => b.hash));
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("without CIP-103, a wallet that leaves out the chained input's witness is asked once more, not for every TX", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, shapes: [{ lovelace: ada(2_000) }], wallet: { cip103: false, unknownInputs: "omit" } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.txHashes.length).toBeGreaterThanOrEqual(3);
    // TX 1's missing witness stops the first round at once; then one prompt per TX.
    expect(result.signing.singleCalls).toBe(result.txHashes.length + 1);
    expect(ledger.signCalls).toHaveLength(result.txHashes.length + 1);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("a CIP-103 wallet that rejects with nothing (popup closed) counts as a decline: no second prompt", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients });
    const wallet = { ...ledger.wallet, cip103: { signTxs: () => Promise.reject(undefined) } };
    const result = await run({ wallet });
    expect(result.errorCode).toBe("USER_DECLINED");
    expect(result.signing.singleCalls).toBe(0);
    expect(ledger.blocks).toHaveLength(0);
  });

  it("wallet that won't submit on mempool inputs: each chained TX goes out once the one before is confirmed", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, shapes: [{ lovelace: ada(2_000) }], wallet: { rejectMempoolInputs: true } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.txHashes.length).toBeGreaterThanOrEqual(3);
    expect(result.signing.bulkCalls).toBe(1);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
    expectRecordedBeforeConfirm(ledger.events);
  });

  it("a submit that errors but reached the chain is recorded, not paid again", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { submit: (attempt) => (attempt === 2 ? "accept-then-throw" : "ok") } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.txHashes).toEqual(ledger.blocks.map((b) => b.hash));
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("stops without resending when it can't tell whether a failed submit reached the chain", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { submit: (attempt) => (attempt >= 2 ? "reject" : "ok") } });
    const result = await run({ isTxOnChain: async () => Promise.reject(new Error("chain API down")) });
    expect(result.errorCode).toBe("SUBMIT_FAILED");
    expect(result.error).toContain("Nothing was resent");
    expect(result.ended).toBe(false);
    expect(result.txHashes).toHaveLength(1);
    expect(ledger.blocks).toHaveLength(1);
    expect(result.unresolvedTxs).toHaveLength(1); // it may still land: kept for the next run
  });

  it("a next run whose check of an unresolved TX fails sends nothing", async () => {
    const recipients = lovelaceRecipients(20);
    const { ledger, run } = setup({ recipients });
    const unresolvedTxs = [{ txHash: "ff".repeat(32), recipients: [{ stakeKey: recipients[0].stakeKey, quantity: recipients[0].payout }], devFee: false, expiresAt: Date.now() + 60_000 }];
    const result = await run({ unresolvedTxs, isTxOnChain: async () => Promise.reject(new Error("chain API down")) });
    expect(result.errorCode).toBe("SUBMIT_FAILED");
    expect(result.unresolvedTxs).toEqual(unresolvedTxs);
    expect(ledger.signCalls).toHaveLength(0);
    expect(ledger.blocks).toHaveLength(0);
  });

  it("first submit refused for good: stops with a readable error", async () => {
    const recipients = lovelaceRecipients(20);
    const { run } = setup({ recipients, wallet: { submit: () => "reject" } });
    const result = await run();
    expect(result.errorCode).toBe("SUBMIT_FAILED");
    expect(result.error).toContain("Submit refused");
    expect(result.error).not.toContain("[object Object]");
    expect(result.paidRecipients).toHaveLength(0);
    expect(result.ended).toBe(false);
  });

  it("user declines: nothing is sent and the wallet's message survives", async () => {
    const recipients = lovelaceRecipients(300);
    const { ledger, run } = setup({ recipients, wallet: { decline: () => true } });
    const result = await run();
    expect(result.errorCode).toBe("USER_DECLINED");
    expect(result.error).toBe("User declined to sign the transaction.");
    expect(ledger.blocks).toHaveLength(0);
    expect(ledger.signCalls).toHaveLength(1);
  });

  it("surfaces planner errors with their code and shortfall", async () => {
    const recipients = lovelaceRecipients(50);
    const { run } = setup({ recipients, shapes: [{ lovelace: ada(10) }] });
    const result = await run();
    expect(result.errorCode).toBe("INSUFFICIENT_ADA");
    expect((result.errorCause as { lovelaceShortfall?: bigint }).lovelaceShortfall).toBeGreaterThan(0n);
  });
});

describe("runBatchedPayout resume after reload", { timeout: 30_000 }, () => {
  it("a second run with the stored txHashes pays only the rest, each recipient once", async () => {
    const recipients = lovelaceRecipients(600);
    let allowSubmits = 2;
    const { ledger, run } = setup({
      recipients,
      wallet: { submit: () => (allowSubmits-- > 0 ? "ok" : "reject") },
    });
    const first = await run();
    expect(first.ended).toBe(false);
    expect(first.txHashes).toHaveLength(2);

    // Reload: only what the DB/receipt kept: each paid row's txHash.
    const reloaded = first.recipients.map(({ stakeKey, address, payout, txHash }) => ({ stakeKey, address, payout, ...(txHash ? { txHash } : {}) }));
    allowSubmits = Number.POSITIVE_INFINITY;
    const second = await run({
      recipients: reloaded,
      paidStakeKeys: new Set(reloaded.filter((r) => r.txHash).map((r) => r.stakeKey)),
      paidRecipients: first.paidRecipients,
    });
    expect(second.error).toBeUndefined();
    expect(second.ended).toBe(true);
    expect(second.paidRecipients).toHaveLength(600);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });
});
