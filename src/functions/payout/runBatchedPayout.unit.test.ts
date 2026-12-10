import { describe, expect, it } from "vitest";
import * as Address from "@evolution-sdk/evolution/Address";
import * as Credential from "@evolution-sdk/evolution/Credential";
import type { PayoutRecipient, StakeKey } from "@/@types";
import { MAINNET_PROTOCOL_PARAMS as PP } from "./fixtures/mainnetProtocolParams";
import { createMockLedger, testWallet, type MockWalletOptions } from "./fixtures/mockCip30Ledger";
import { ada, byronLikeAddress, makeRecipients, nftUnit, policy, rng } from "./fixtures/plannerWallets";
import type { PlannerAssets } from "./planTypes";
import { DEFAULT_EXPIRY_GRACE_MS, DEFAULT_TTL_SECONDS, getUnpaidRecipients, runBatchedPayout } from "./runBatchedPayout";
import type { BatchSubmittedInfo, RunBatchedPayoutParams, UnresolvedPayoutTx } from "./types";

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
      getUtxoSpentState: ledger.utxoSpentState,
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

describe("runBatchedPayout with bulk signing", () => {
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

describe("runBatchedPayout fallbacks", () => {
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

  it("submit of TX k fails twice and it isn't seen, its signed bytes not kept: stops with it unresolved, waits while it can land, replans once it expired", async () => {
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

    // A caller that kept no signed bytes (saved before #175): the TX can only wait out its TTL.
    const resume = (r: typeof first) => ({
      recipients: r.recipients,
      paidStakeKeys: r.paidStakeKeys,
      paidRecipients: r.paidRecipients,
      devFeePaid: r.devFeePaid,
      unresolvedTxs: r.unresolvedTxs.map(({ cbor: _cbor, ...u }) => u),
    });
    // Still inside its validity window: nothing is planned, signed or sent.
    clock += 30 * 60 * 1000;
    const signsBefore = ledger.signCalls.length;
    const waiting = await run(resume(first));
    expect(waiting.errorCode).toBe("SUBMIT_FAILED");
    expect(waiting.error).toContain("may still reach the chain");
    expect(waiting.error).toContain("Sign all works again as soon as it confirms");
    expect(waiting.unresolvedTxs).toEqual(resume(first).unresolvedTxs);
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

  // #182: callers decide on the status phase, never its title text
  it("reports each signing round and each on-chain check with its phase", async () => {
    const recipients = lovelaceRecipients(600);
    const { run } = setup({ recipients, wallet: { submit: (attempt) => (attempt === 2 ? "reject" : "ok") } });
    const phases: string[] = [];
    const result = await run({ onStatus: ({ phase }) => phases.push(phase) });
    expect(result.ended).toBe(true);
    expect(phases[0]).toBe("signing");
    expect(phases.filter((p) => p === "signing")).toHaveLength(result.signing.bulkCalls + result.signing.singleCalls);
    expect(phases.filter((p) => p !== "signing").every((p) => p === "checking")).toBe(true);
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

  it("confirming earlier TXs fails right after TX k's submit errored: TXs 0..k stay unresolved and are recorded once they landed", async () => {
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
    // TX 0 (sent, not confirmed) and TX 1 (submit errored): neither counts as paid yet.
    expect(first.unresolvedTxs).toHaveLength(2);
    expect(first.txHashes).toEqual([]);
    expect(first.paidRecipients).toEqual([]);
    expect(first.ended).toBe(false);
    for (const u of first.unresolvedTxs) expect(ledger.blocks.map((b) => b.hash)).toContain(u.txHash);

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
    expect(result.errorCode).toBe("CHAIN_ERROR");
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

describe("runBatchedPayout resume after reload", () => {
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

describe("runBatchedPayout: failed submits, unconfirmed and chained TXs (#156)", { timeout: 60_000 }, () => {
  /** What the UI keeps between runs. */
  const resume = (r: Awaited<ReturnType<ReturnType<typeof setup>["run"]>>) => ({
    recipients: r.recipients,
    paidStakeKeys: r.paidStakeKeys,
    paidRecipients: r.paidRecipients,
    devFeePaid: r.devFeePaid,
    unresolvedTxs: r.unresolvedTxs,
  });
  /** A caller that kept no signed bytes (saved before #175): a dropped TX can only wait out its TTL. */
  const withoutBytes = (r: Awaited<ReturnType<ReturnType<typeof setup>["run"]>>) => ({
    ...resume(r),
    unresolvedTxs: r.unresolvedTxs.map(({ cbor: _cbor, ...u }) => u),
  });
  /** No address got more than one output (nobody paid twice), whatever else happened. */
  const expectNobodyPaidTwice = (ledger: ReturnType<typeof createMockLedger>, recipients: PayoutRecipient[]) => {
    for (const r of recipients) expect(ledger.paidTo(r.address).length, `${r.stakeKey} outputs`).toBeLessThanOrEqual(1);
  };
  const submits = (events: string[]) => events.filter((e) => e.startsWith("submit:"));

  it("a submit that throws notSubmitted stops at once with NOT_SUBMITTED: no retry, no settle wait, nothing unresolved, no later TX sent", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { submit: (attempt) => (attempt >= 2 ? "not-submitted" : "ok") } });
    let lookups = 0;
    const result = await run({
      isTxOnChain: async (hash) => {
        lookups += 1;
        return ledger.isTxOnChain(hash);
      },
    });
    expect(result.errorCode).toBe("NOT_SUBMITTED");
    expect(result.error).toContain("Progress could not be saved");
    expect(result.unresolvedTxs).toEqual([]);
    expect(lookups).toBe(0);
    // TX 0 went out and is confirmed; TX 1 never reached the wallet's network; TX 2.. not tried.
    expect(submits(ledger.events)).toHaveLength(1);
    expect(result.txHashes).toEqual(ledger.blocks.map((b) => b.hash));
    expect(result.ended).toBe(false);
    expectNobodyPaidTwice(ledger, recipients);
  });

  it("onBeforeSubmit gets each TX in stake-key form (inputs, ttlSlot) before its submit; a throw there is NOT_SUBMITTED and the wallet isn't called", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients });
    const seen: UnresolvedPayoutTx[] = [];
    const result = await run({
      onBeforeSubmit: (tx) => {
        seen.push(tx);
        ledger.events.push(`before:${tx.txHash}`);
        if (seen.length === 2) throw new Error("Storage is full");
      },
    });
    expect(result.errorCode).toBe("NOT_SUBMITTED");
    expect(result.error).toContain("Storage is full");
    expect(result.unresolvedTxs).toEqual([]);
    expect(submits(ledger.events)).toEqual([`submit:${seen[0].txHash}`]);
    expect(ledger.events.indexOf(`before:${seen[0].txHash}`)).toBeLessThan(ledger.events.indexOf(`submit:${seen[0].txHash}`));
    for (const tx of seen) {
      expect(tx.inputs?.length).toBeGreaterThan(0);
      expect(tx.ttlSlot).toBeGreaterThan(0);
      expect(tx.recipients.length).toBeGreaterThan(0);
      for (const r of tx.recipients) expect(recipients.find((x) => x.stakeKey === r.stakeKey)?.payout).toBe(r.quantity);
    }
    expect(result.paidRecipients).toHaveLength(seen[0].recipients.length);
  });

  it("a confirmation that times out leaves the TX unresolved, not paid; the next run records it once it landed", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients });
    let confirms = 0;
    let lastHash = "";
    const first = await run({
      confirmTx: async (hash) => {
        confirms += 1;
        if (confirms === 3) {
          lastHash = hash;
          throw new Error("Not in a block after 15 minutes");
        }
        return ledger.confirmTx(hash);
      },
    });
    expect(first.errorCode).toBe("CHAIN_ERROR");
    expect(first.ended).toBe(false);
    expect(first.unresolvedTxs.map((u) => u.txHash)).toEqual([lastHash]);
    expect(first.txHashes).not.toContain(lastHash);
    expect(first.paidRecipients.some((p) => p.txHash === lastHash)).toBe(false);
    for (const r of first.unresolvedTxs[0].recipients) expect(first.paidStakeKeys.has(r.stakeKey)).toBe(false);

    const done = await run(resume(first));
    expect(done.error).toBeUndefined();
    expect(done.ended).toBe(true);
    expect(done.txHashes).toContain(lastHash);
    expect(done.unresolvedTxs).toEqual([]);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("a sent TX the node drops (with its chained children), its signed bytes not kept: all stay unresolved and unpaid, then are proven off chain after their TTL and replanned, each recipient paid once", async () => {
    const recipients = lovelaceRecipients(600);
    let clock = Date.now();
    const { ledger, run } = setup({
      recipients,
      shapes: [{ lovelace: ada(2_000) }],
      params: { now: () => clock, getTipSlot: async () => Math.floor(clock / 1000) },
    });
    let dropped: string[] = [];
    const first = await run({
      confirmTx: async (hash) => {
        if (!dropped.length) {
          dropped = ledger.evict(hash);
          throw new Error("Not in a block after 15 minutes");
        }
        return ledger.confirmTx(hash);
      },
    });
    expect(first.errorCode).toBe("CHAIN_ERROR");
    expect(dropped.length).toBeGreaterThanOrEqual(3);
    expect(new Set(first.unresolvedTxs.map((u) => u.txHash))).toEqual(new Set(dropped));
    expect(first.paidRecipients).toEqual([]);
    expect(first.paidStakeKeys.size).toBe(0);
    expect(first.ended).toBe(false);
    expect(ledger.blocks).toHaveLength(0);

    // Inside the TTL: nothing is planned.
    const waiting = await run(withoutBytes(first));
    expect(waiting.errorCode).toBe("SUBMIT_FAILED");
    expect(waiting.unresolvedTxs).toHaveLength(dropped.length);

    clock += (DEFAULT_TTL_SECONDS + 3_600) * 1000;
    const done = await run({ ...withoutBytes(waiting), confirmTx: ledger.confirmTx });
    expect(done.error).toBeUndefined();
    expect(done.ended).toBe(true);
    expect(done.unresolvedTxs).toEqual([]);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("a sent TX the node drops (with its chained children), its signed bytes kept: inside the TTL they're sent again as signed, nothing planned in their place, each recipient paid once (#175)", async () => {
    const recipients = lovelaceRecipients(600);
    let clock = Date.now();
    const { ledger, run } = setup({
      recipients,
      shapes: [{ lovelace: ada(2_000) }],
      params: { now: () => clock, getTipSlot: async () => Math.floor(clock / 1000) },
    });
    let dropped: string[] = [];
    const first = await run({
      confirmTx: async (hash) => {
        if (!dropped.length) {
          dropped = ledger.evict(hash);
          throw new Error("Not in a block after 15 minutes");
        }
        return ledger.confirmTx(hash);
      },
    });
    expect(first.errorCode).toBe("CHAIN_ERROR");
    expect(dropped.length).toBeGreaterThanOrEqual(3);
    expect(first.unresolvedTxs.every((u) => !!u.cbor)).toBe(true);

    clock += 10 * 60 * 1000;
    const done = await run(resume(first));
    expect(done.error).toBeUndefined();
    expect(done.ended).toBe(true);
    expect(done.unresolvedTxs).toEqual([]);
    for (const hash of dropped) expect(ledger.blocks.filter((b) => b.hash === hash)).toHaveLength(1);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("an unresolved TX with no matched recipients that carries the service fee is checked on chain, not dropped", async () => {
    const recipients = lovelaceRecipients(20);
    const { ledger, run, w } = setup({ recipients, shapes: [{ lovelace: ada(500) }] });
    const devFee = { address: w.address, stakeKey: "stake_test_dev", lovelace: 1_500_000 };
    // TX 0 reached the chain, but the chain API lags: it ends unresolved.
    const sent = await run({ devFee, isTxOnChain: async () => false, wallet: { ...ledger.wallet, submitTx: async (cbor) => {
      await ledger.wallet.submitTx(cbor);
      throw new Error("Network error: request timed out");
    } } });
    expect(sent.errorCode).toBe("SUBMIT_FAILED");
    const [entry] = sent.unresolvedTxs;
    expect(entry.devFee).toBe(true);
    // A reload restored it without its recipients (outputs it couldn't match).
    const signsBefore = ledger.signCalls.length;
    const next = await run({ devFee, unresolvedTxs: [{ ...entry, recipients: [] }] });
    expect(next.errorCode).toBe("SUBMIT_FAILED");
    expect(next.error).toContain("which recipients it paid isn't known");
    expect(ledger.signCalls.length).toBe(signsBefore);
    expectNobodyPaidTwice(ledger, recipients);
  });

  it("an unresolved service-fee TX whose recipients are all paid still waits for the chain while it can land", async () => {
    const recipients = lovelaceRecipients(20);
    const { ledger, run } = setup({ recipients });
    const unresolvedTxs = [{ txHash: "ee".repeat(32), recipients: [{ stakeKey: recipients[0].stakeKey, quantity: recipients[0].payout }], devFee: true, inputs: [`${"dd".repeat(32)}#0`], ttlSlot: Math.floor(Date.now() / 1000) + 600, expiresAt: Date.now() + 600_000 }];
    const result = await run({
      devFee: { address: recipients[1].address, stakeKey: "stake_test_dev", lovelace: 1_500_000 },
      paidStakeKeys: new Set([recipients[0].stakeKey]),
      unresolvedTxs,
    });
    expect(result.errorCode).toBe("SUBMIT_FAILED");
    expect(result.error).toContain("may still reach the chain");
    expect(result.unresolvedTxs).toEqual(unresolvedTxs);
    expect(ledger.signCalls).toHaveLength(0);
  });

  it("an expired unresolved TX the chain API still can't find, but whose input it spent, is recorded as landed, not replanned", async () => {
    const recipients = lovelaceRecipients(600);
    let clock = Date.now();
    const { ledger, run } = setup({
      recipients,
      params: { now: () => clock, getTipSlot: async () => Math.floor(clock / 1000), isTxOnChain: async () => false },
      wallet: { submit: (attempt) => (attempt === 2 ? "accept-then-throw" : "ok") },
    });
    const first = await run();
    expect(first.errorCode).toBe("SUBMIT_FAILED");
    const late = first.unresolvedTxs[0].txHash;
    expect(ledger.blocks.map((b) => b.hash)).toContain(late);

    clock += (DEFAULT_TTL_SECONDS + 3_600) * 1000;
    const done = await run(resume(first));
    expect(done.error).toBeUndefined();
    expect(done.ended).toBe(true);
    expect(done.txHashes).toContain(late);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("an expired unresolved TX whose input can't be checked stops the run: nothing is sent", async () => {
    const recipients = lovelaceRecipients(20);
    const { ledger, run } = setup({ recipients });
    const unresolvedTxs = [{ txHash: "ee".repeat(32), recipients: [{ stakeKey: recipients[0].stakeKey, quantity: recipients[0].payout }], devFee: false, inputs: [`${"dd".repeat(32)}#0`], ttlSlot: 1, expiresAt: 0 }];
    const result = await run({ unresolvedTxs, getUtxoSpentState: async () => Promise.reject(new Error("chain API down")) });
    expect(result.errorCode).toBe("CHAIN_ERROR");
    expect(result.unresolvedTxs).toEqual(unresolvedTxs);
    expect(ledger.signCalls).toHaveLength(0);
  });

  it("a chained TX refused on mempool inputs, with no time left to send it again: replaced (the next TX spends its inputs) and the run goes on", async () => {
    const recipients = lovelaceRecipients(600);
    const start = Date.now();
    let late = false;
    const { ledger, run } = setup({ recipients, shapes: [{ lovelace: ada(2_000) }], wallet: { rejectMempoolInputs: true } });
    const result = await run({
      now: () => (late ? start + DEFAULT_TTL_SECONDS * 1000 : start),
      confirmTx: async (hash) => {
        late = true; // confirming TX 0 runs into TX 1's TTL margin
        return ledger.confirmTx(hash);
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.unresolvedTxs).toEqual([]);
    // The replacement goes out alone (only it spends the replaced TX's inputs); the rest after it.
    expect(ledger.signCalls.map((c) => c.txs).slice(1, 2)).toEqual([1]);
    expect(result.signing.bulkCalls).toBe(3);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("a replaced TX that did reach the node can't land next to its replacement: nobody is paid twice, and the next run settles both", async () => {
    const recipients = lovelaceRecipients(600);
    const start = Date.now();
    let clock = start;
    const { ledger, run } = setup({
      recipients,
      shapes: [{ lovelace: ada(2_000) }],
      params: { now: () => clock, getTipSlot: async () => Math.floor(clock / 1000) },
      wallet: { submit: (attempt) => (attempt === 2 ? "accept-then-throw" : "ok") },
    });
    const first = await run({
      // The chain API lags: TX 1 looks absent although it is in a block.
      isTxOnChain: async () => false,
      confirmTx: async (hash) => {
        clock = start + DEFAULT_TTL_SECONDS * 1000;
        return ledger.confirmTx(hash);
      },
    });
    expect(first.errorCode).toBe("SUBMIT_FAILED");
    expect(first.unresolvedTxs.length).toBe(2);
    expectNobodyPaidTwice(ledger, recipients);

    clock += (2 * DEFAULT_TTL_SECONDS + 3_600) * 1000;
    const done = await run(resume(first));
    expect(done.error).toBeUndefined();
    expect(done.ended).toBe(true);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });
});

describe("runBatchedPayout: review fixes (#156)", { timeout: 60_000 }, () => {
  const resume = (r: Awaited<ReturnType<ReturnType<typeof setup>["run"]>>) => ({
    recipients: r.recipients,
    paidStakeKeys: r.paidStakeKeys,
    paidRecipients: r.paidRecipients,
    devFeePaid: r.devFeePaid,
    unresolvedTxs: r.unresolvedTxs,
  });
  const withoutBytes = (r: Awaited<ReturnType<ReturnType<typeof setup>["run"]>>) => ({
    ...resume(r),
    unresolvedTxs: r.unresolvedTxs.map(({ cbor: _cbor, ...u }) => u),
  });
  const paidTwice = (ledger: ReturnType<typeof createMockLedger>, recipients: PayoutRecipient[]) =>
    recipients.filter((r) => ledger.paidTo(r.address).length > 1).length;

  it("a retry of a TX whose first submit reached the node, refused as notSubmitted, keeps it (checked on chain), never drops it", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { submit: (a) => (a === 2 ? "accept-then-throw" : a === 3 ? "not-submitted" : "ok") } });
    const first = await run();
    expect(first.errorCode).not.toBe("NOT_SUBMITTED");
    const second = first.ended ? first : await run(resume(first));
    expect(second.ended).toBe(true);
    expect(paidTwice(ledger, recipients)).toBe(0);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("the same when onBeforeSubmit throws on that retry", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { submit: (a) => (a === 2 ? "accept-then-throw" : "ok") } });
    let calls = 0;
    const first = await run({
      onBeforeSubmit: () => {
        calls += 1;
        if (calls === 3) throw Object.assign(new Error("Progress could not be saved"), { notSubmitted: true });
      },
    });
    expect(first.errorCode).not.toBe("NOT_SUBMITTED");
    const second = first.ended ? first : await run(resume(first));
    expect(second.ended).toBe(true);
    expect(paidTwice(ledger, recipients)).toBe(0);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("a throw after a submit (onBatchSubmitted fails) keeps the sent TX unresolved and unpaid, not ended; the next run records it once", async () => {
    const recipients = lovelaceRecipients(20);
    const { ledger, run } = setup({ recipients });
    const first = await run({
      onBatchSubmitted: () => {
        throw new Error("Database unavailable");
      },
    });
    expect(first.errorCode).toBe("INTERNAL");
    expect(first.ended).toBe(false);
    expect(first.unresolvedTxs).toHaveLength(1);
    expect(first.paidRecipients).toEqual([]);
    const second = await run(resume(first));
    expect(second.ended).toBe(true);
    expect(second.paidRecipients).toHaveLength(20);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("an unresolved TX the caller also lists as paying its recipients is still checked on chain; a dropped one is paid again after its TTL, once", async () => {
    const recipients = lovelaceRecipients(600);
    let clock = Date.now();
    const { ledger, run } = setup({ recipients, shapes: [{ lovelace: ada(2_000) }], params: { now: () => clock, getTipSlot: async () => Math.floor(clock / 1000) } });
    let dropped = false;
    const first = await run({
      confirmTx: async (hash) => {
        if (!dropped) {
          dropped = true;
          ledger.evict(hash);
          throw new Error("Not in a block after 15 minutes");
        }
        return ledger.confirmTx(hash);
      },
    });
    expect(first.unresolvedTxs.length).toBeGreaterThan(0);
    // A caller that kept what onBatchSubmitted reported, under the unresolved TXs' own hashes.
    const own = first.unresolvedTxs.flatMap((u) => u.recipients.map((r) => ({ stakeKey: r.stakeKey, txHash: u.txHash, quantity: r.quantity })));
    const callerState = {
      ...withoutBytes(first),
      paidStakeKeys: new Set([...first.paidStakeKeys, ...own.map((p) => p.stakeKey)]),
      paidRecipients: [...first.paidRecipients, ...own],
    };
    let checks = 0;
    const waiting = await run({ ...callerState, isTxOnChain: async (h) => ((checks += 1), ledger.isTxOnChain(h)) });
    expect(checks).toBeGreaterThan(0);
    expect(waiting.ended).toBe(false);
    expect(waiting.errorCode).toBe("SUBMIT_FAILED");
    expect(waiting.paidRecipients.some((p) => own.some((o) => o.txHash === p.txHash))).toBe(false);

    clock += (DEFAULT_TTL_SECONDS * 1000 + DEFAULT_EXPIRY_GRACE_MS) * 2;
    const after = await run(callerState);
    expect(after.ended).toBe(true);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("a caller's entry marked as carrying the service fee, dropped as off chain, doesn't make the fee be paid again", async () => {
    const recipients = lovelaceRecipients(30);
    const dev = { stakeKey: "stake_test1dev" as StakeKey, address: lovelaceRecipients(1, 99)[0].address, lovelace: 5_000_000 };
    const { ledger, run, w } = setup({ recipients: recipients.slice(0, 20), params: { devFee: dev } });
    const first = await run();
    expect(first.devFeePaid).toBe(true);
    // An expired entry that never landed (its input is unspent), restored with `devFee: true`.
    const spare = w.utxos.find((u) => ledger.blocks.every((b) => !b.inputs.includes(`${u.txHash}#${u.outputIndex}`)))!;
    const entry = {
      txHash: "ee".repeat(32),
      recipients: [{ stakeKey: recipients[20].stakeKey, quantity: recipients[20].payout }],
      devFee: true,
      inputs: [`${spare.txHash}#${spare.outputIndex}`],
      ttlSlot: 1,
      expiresAt: 0,
    };
    const second = await run({ ...resume(first), recipients: [...first.recipients, ...recipients.slice(20)], devFeePaid: true, unresolvedTxs: [entry] });
    expect(second.ended).toBe(true);
    expect(ledger.paidTo(dev.address)).toHaveLength(1);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });
});

describe("runBatchedPayout: batching and chaining (#156)", { timeout: 60_000 }, () => {
  /** Records every wait the runner asks for. */
  const waits = () => {
    const calls: number[] = [];
    return { calls, wait: async (ms: number) => void calls.push(ms) };
  };

  it("a wallet that takes at most N TXs per signTxs call (-1 InvalidRequest): the chain is signed in halves, still in bulk", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { bulkLimit: 2 } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.txHashes.length).toBeGreaterThanOrEqual(3);
    expect(ledger.signCalls.every((c) => c.kind === "bulk")).toBe(true);
    expect(ledger.signCalls[0].txs).toBe(result.txHashes.length);
    expect(result.signing.sequentialFallback).toBe(false);
    expect(result.signing.maxTxsPerApproval).toBe(2);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("the user declines TX k after approving TXs 0..k-1: those are sent and recorded, then the run stops with no other prompt", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, wallet: { cip103: false, decline: (call) => call === 3 } });
    const result = await run();
    expect(result.errorCode).toBe("USER_DECLINED");
    expect(ledger.signCalls).toHaveLength(3);
    expect(ledger.blocks).toHaveLength(2);
    expect(result.txHashes).toEqual(ledger.blocks.map((b) => b.hash));
    expect(result.unresolvedTxs).toEqual([]);
    expect(result.ended).toBe(false);
    expect(result.paidRecipients.length).toBeGreaterThan(0);
    for (const p of result.paidRecipients) expect(ledger.paidTo(recipients.find((x) => x.stakeKey === p.stakeKey)!.address)).toHaveLength(1);
  });

  it("never more unconfirmed bytes in flight than about two blocks (the node's mempool): the oldest is confirmed first", async () => {
    const recipients = lovelaceRecipients(600);
    const { ledger, run } = setup({ recipients, params: { getProtocolParams: async () => ({ ...PP, maxBlockBodySize: PP.maxTxSize }) } });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.txHashes.length).toBeGreaterThanOrEqual(3);
    // Walk the events: submits add a TX in flight, the runner's confirmations take it out.
    const inFlight = new Set<string>();
    let most = 0;
    for (const e of ledger.events) {
      if (e.startsWith("submit:")) inFlight.add(e.slice(7));
      if (e.startsWith("confirm:")) inFlight.delete(e.slice(8));
      most = Math.max(most, inFlight.size);
    }
    expect(most).toBeLessThanOrEqual(2);
    expectPaidExactlyOnce(ledger, recipients, "lovelace");
  });

  it("after a confirmation the run waits once for the chain to settle before planning again, not after every TX", async () => {
    const recipients = lovelaceRecipients(600);
    const happy = setup({ recipients });
    const w1 = waits();
    expect((await happy.run({ wait: w1.wait, chainSettleMs: 30_000 })).ended).toBe(true);
    expect(w1.calls.filter((ms) => ms === 30_000)).toHaveLength(0);

    // One UTxO, a wallet that can't sign chained inputs: one plan per TX, each after a settle.
    const { ledger, run } = setup({ recipients: lovelaceRecipients(900), shapes: [{ lovelace: ada(2_000) }], wallet: { unknownInputs: "omit" } });
    const w2 = waits();
    const result = await run({ wait: w2.wait, chainSettleMs: 30_000 });
    expect(result.ended).toBe(true);
    const plans = ledger.signCalls.length;
    expect(plans).toBeGreaterThanOrEqual(3);
    expect(w2.calls.filter((ms) => ms === 30_000)).toHaveLength(plans - 1);
  });

  it("a wallet slow to list the change this run confirmed: waits for it (bounded), then plans with the known change anyway", async () => {
    const recipients = lovelaceRecipients(500);
    // Lists the new change only from its 4th getUtxos call on.
    const late = setup({ recipients, shapes: [{ lovelace: ada(2_000) }], wallet: { unknownInputs: "omit", hideNewOutputs: (call) => call <= 3 } });
    const w1 = waits();
    const lateResult = await late.run({ wait: w1.wait, changeWaitMs: 60_000, changePollMs: 5_000 });
    expect(lateResult.error).toBeUndefined();
    expect(lateResult.ended).toBe(true);
    expect(w1.calls.filter((ms) => ms === 5_000)).toHaveLength(2);
    expectPaidExactlyOnce(late.ledger, recipients, "lovelace");

    // Never lists it: after 60 s the run plans with the change it knows was confirmed.
    const never = setup({ recipients, shapes: [{ lovelace: ada(2_000) }], wallet: { unknownInputs: "omit", hideNewOutputs: () => true } });
    const w2 = waits();
    const neverResult = await never.run({ wait: w2.wait, changeWaitMs: 60_000, changePollMs: 5_000 });
    expect(neverResult.error).toBeUndefined();
    expect(neverResult.ended).toBe(true);
    const rounds = never.ledger.signCalls.length - 1;
    expect(w2.calls.filter((ms) => ms === 5_000)).toHaveLength(rounds * 12);
    expectPaidExactlyOnce(never.ledger, recipients, "lovelace");
  });

  it("refuses settings that would loop forever: a TTL inside the send margin, a zero change poll", async () => {
    const { ledger, run } = setup({ recipients: lovelaceRecipients(10) });
    expect((await run({ ttlSeconds: 60 })).errorCode).toBe("INVALID_INPUT");
    expect((await run({ changeWaitMs: 60_000, changePollMs: 0 })).errorCode).toBe("INVALID_INPUT");
    expect(ledger.signCalls).toHaveLength(0);
  });

  it("recipients at a Byron or script-payment address are listed as unpayable; the rest are paid and the run ends", async () => {
    const recipients = lovelaceRecipients(10);
    recipients[0].address = byronLikeAddress(rng(5));
    recipients[1].address = Address.toBech32(new Address.Address({ networkId: 0, paymentCredential: Credential.makeScriptHash(new Uint8Array(28).fill(3)) }));
    const { ledger, run } = setup({ recipients });
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.unpayableRecipients).toEqual([recipients[0].stakeKey, recipients[1].stakeKey]);
    expect(result.paidRecipients.map((p) => p.stakeKey)).toEqual(recipients.slice(2).map((r) => r.stakeKey));
    for (const r of recipients.slice(0, 2)) expect(ledger.paidTo(r.address)).toHaveLength(0);
  });
});

describe("runBatchedPayout: the service-fee wallet on the list (#156)", { timeout: 60_000 }, () => {
  const devOf = (row: PayoutRecipient) => ({ stakeKey: row.stakeKey, address: row.address, lovelace: 5_000_000 });

  for (const tokenId of ["lovelace", TOKEN]) {
    for (const where of ["TX 0", "a later TX"] as const) {
      it(`${tokenId === "lovelace" ? "ADA" : "token"} payout, its payout in ${where}: it gets both its payout and the fee, as separate outputs`, async () => {
        const recipients = tokenId === "lovelace" ? lovelaceRecipients(600) : makeRecipients(rng(2), 400, () => 1_000, { networkId: 0 });
        const row = where === "TX 0" ? recipients[0] : recipients[recipients.length - 1];
        const dev = devOf(row);
        const { ledger, run } = setup({ recipients, tokenId, params: { devFee: dev } });
        const result = await run();
        expect(result.error).toBeUndefined();
        expect(result.ended).toBe(true);
        expect(result.devFeePaid).toBe(true);
        expect(result.paidRecipients.some((p) => p.stakeKey === row.stakeKey)).toBe(true);
        const outs = ledger.paidTo(dev.address);
        expect(outs).toHaveLength(2);
        const fee = outs.find((o) => !Object.keys(o.assets).length && o.lovelace === BigInt(dev.lovelace))!;
        expect(fee.txHash).toBe(result.txHashes[0]);
        const payout = outs.find((o) => o !== fee)!;
        if (tokenId === "lovelace") expect(payout.lovelace).toBe(BigInt(row.payout));
        else expect(payout.assets[tokenId]).toBe(BigInt(row.payout));
        expect(payout.txHash === result.txHashes[0]).toBe(where === "TX 0");
        expect(result.txHashes.length).toBeGreaterThan(1);
      });
    }
  }

  it("resume where the fee was already paid: its payout is sent, the fee isn't sent again", async () => {
    const recipients = lovelaceRecipients(20);
    const row = recipients[3];
    const dev = devOf(row);
    const { ledger, run } = setup({ recipients, params: { devFee: dev, devFeePaid: true } });
    const result = await run();
    expect(result.ended).toBe(true);
    const outs = ledger.paidTo(dev.address);
    expect(outs).toHaveLength(1);
    expect(outs[0].lovelace).toBe(BigInt(row.payout));
  });
});
