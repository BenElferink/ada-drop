import { afterEach, describe, expect, it, vi } from "vitest";
import { MAINNET_PROTOCOL_PARAMS as PP } from "./fixtures/mainnetProtocolParams";
import { createMockLedger, testWallet } from "./fixtures/mockCip30Ledger";
import { ada, makeRecipients, rng } from "./fixtures/plannerWallets";
import { runBatchedPayout } from "./runBatchedPayout";
import type { PayoutWallet, TxSignatureRequest } from "./types";
import { TYPHON_WALLET_KEY, withBulkSigning } from "./withBulkSigning";

const CHANGE = "00".repeat(57);
const plain = (): PayoutWallet => ({
  getUtxos: async () => [],
  getChangeAddress: async () => CHANGE,
  signTx: async () => "",
  submitTx: async () => "",
});
const bulk = (): PayoutWallet => ({ ...plain(), cip103: { signTxs: async () => [] } });

const inject = (enable: () => Promise<unknown>, key = "eternl") => {
  vi.stubGlobal("window", { cardano: { [key]: { enable: vi.fn(enable) } } });
  return (globalThis as unknown as { window: { cardano: Record<string, { enable: ReturnType<typeof vi.fn> }> } }).window.cardano[key].enable;
};

/** A one-UTxO wallet on the mock ledger and 600 recipients: the planner chains 3+ TXs. */
const chainedPayout = () => {
  const w = testWallet(7, [{ lovelace: ada(5_000) }]);
  const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos });
  const recipients = makeRecipients(rng(1), 600, () => 1_500_000, { networkId: 0 });
  const run = (wallet: PayoutWallet) =>
    runBatchedPayout({
      wallet,
      recipients,
      tokenId: "lovelace",
      devFee: null,
      getProtocolParams: async () => PP,
      getTipSlot: async () => Math.floor(Date.now() / 1000),
      confirmTx: ledger.confirmTx,
      isTxOnChain: ledger.isTxOnChain,
      getUtxoSpentState: ledger.utxoSpentState,
      wait: async () => undefined,
    });
  /** The same wallet without CIP-103, as Weld enables it. */
  const { cip103: _bulk, ...plainApi } = ledger.wallet;
  return { ledger, run, plainApi: plainApi as PayoutWallet, bulkApi: ledger.wallet };
};

describe("withBulkSigning", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("returns the CIP-103 API when the wallet answers for the same account", async () => {
    const extended = bulk();
    inject(async () => extended);
    const api = plain();
    await expect(withBulkSigning(api, "eternl")).resolves.toBe(extended);
  });

  it("a wallet that never answers (prompt left open): the plain API after the timeout, not stuck", async () => {
    vi.useFakeTimers();
    inject(() => new Promise(() => undefined));
    const api = plain();
    const result = withBulkSigning(api, "eternl", { timeoutMs: 5_000 });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toBe(api);
  });

  it("a timed-out answer isn't remembered: a later call gets the bulk API once the wallet answers, without asking again", async () => {
    vi.useFakeTimers();
    let answer: (w: PayoutWallet) => void = () => undefined;
    const enable = inject(() => new Promise((resolve) => (answer = resolve)));
    const api = plain();
    const first = withBulkSigning(api, "eternl", { timeoutMs: 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(first).resolves.toBe(api);

    const extended = bulk();
    answer(extended);
    await expect(withBulkSigning(api, "eternl", { timeoutMs: 1_000 })).resolves.toBe(extended);
    expect(enable).toHaveBeenCalledTimes(1);
  });

  it("a settled refusal is remembered: the wallet isn't asked again", async () => {
    const enable = inject(async () => {
      throw new Error("refused");
    });
    const api = plain();
    await expect(withBulkSigning(api, "eternl")).resolves.toBe(api);
    await expect(withBulkSigning(api, "eternl")).resolves.toBe(api);
    expect(enable).toHaveBeenCalledTimes(1);
  });

  it("a slow answer (#174): the preview gets the plain API, and Sign all, asked again for the same account, signs the whole chain in one call", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { ledger, run, plainApi, bulkApi } = chainedPayout();
    let answer: (w: PayoutWallet) => void = () => undefined;
    const enable = inject(() => new Promise((resolve) => (answer = resolve)));
    const lateAnswers = vi.fn();
    const ask = () => withBulkSigning(plainApi, "eternl", { account: "stake1me", onLateAnswer: lateAnswers });

    const preview = ask();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(preview).resolves.toBe(plainApi);

    answer(bulkApi);
    await vi.advanceTimersByTimeAsync(0);
    // the page plans again with bulk signing once the answer is in
    expect(lateAnswers).toHaveBeenCalledTimes(1);
    vi.useRealTimers();

    const result = await run(await ask());
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.txHashes.length).toBeGreaterThanOrEqual(3);
    expect(ledger.signCalls).toEqual([{ kind: "bulk", txs: result.txHashes.length }]);
    expect(enable).toHaveBeenCalledTimes(1);
  });

  it("no late-answer callback when the late answer is a refusal, or when the answer came in time", async () => {
    vi.useFakeTimers();
    let answer: (w: PayoutWallet) => void = () => undefined;
    inject(() => new Promise((resolve) => (answer = resolve)));
    const api = plain();
    const lateAnswers = vi.fn();
    const first = withBulkSigning(api, "eternl", { timeoutMs: 1_000, onLateAnswer: lateAnswers });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(first).resolves.toBe(api);
    answer({ ...plain(), getChangeAddress: async () => "11".repeat(57), cip103: { signTxs: async () => [] } });
    await vi.advanceTimersByTimeAsync(0);
    expect(lateAnswers).not.toHaveBeenCalled();

    const extended = bulk();
    inject(async () => extended);
    const other = plain();
    const onTime = vi.fn();
    await expect(withBulkSigning(other, "eternl", { onLateAnswer: onTime })).resolves.toBe(extended);
    await vi.advanceTimersByTimeAsync(0);
    expect(onTime).not.toHaveBeenCalled();
  });

  it("an account switch inside the wallet (same API object) asks again, for the new account", async () => {
    const enable = inject(async () => bulk());
    const api = plain();
    await withBulkSigning(api, "eternl", { account: "stake1a" });
    await withBulkSigning(api, "eternl", { account: "stake1a" });
    expect(enable).toHaveBeenCalledTimes(1);
    await withBulkSigning(api, "eternl", { account: "stake1b" });
    expect(enable).toHaveBeenCalledTimes(2);
  });

  it("Typhon (#174): its direct signTxs takes (cbor[], partialSign), and the whole chain is signed in one call", async () => {
    const { ledger, run, plainApi, bulkApi } = chainedPayout();
    const calls: unknown[][] = [];
    const typhon: PayoutWallet = {
      ...plainApi,
      // other CIP-30 extras live here; no signTxs among them
      experimental: { getCollateral: async () => [] } as PayoutWallet["experimental"],
      // Typhon's shape: strings and one flag. CIP-103 request objects would be refused.
      signTxs: (async (txs: unknown, partialSign: unknown) => {
        calls.push([txs, partialSign]);
        if (!Array.isArray(txs) || txs.some((t) => typeof t !== "string")) throw { code: -1, info: "Invalid transactions" };
        return bulkApi.cip103!.signTxs(txs.map((cbor: string) => ({ cbor, partialSign: partialSign === true })));
      }) as unknown as (requests: readonly TxSignatureRequest[]) => Promise<readonly string[]>,
    };
    const enable = inject(async () => undefined, TYPHON_WALLET_KEY);

    const wallet = await withBulkSigning(typhon, TYPHON_WALLET_KEY, { account: "stake1me" });
    expect(await withBulkSigning(typhon, TYPHON_WALLET_KEY, { account: "stake1me" })).toBe(wallet);
    const result = await run(wallet);
    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.txHashes.length).toBeGreaterThanOrEqual(3);
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe(true);
    expect((calls[0][0] as string[]).length).toBe(result.txHashes.length);
    expect(ledger.signCalls).toEqual([{ kind: "bulk", txs: result.txHashes.length }]);
    expect(result.signing.bulkCalls).toBe(1);
    expect(enable).not.toHaveBeenCalled();
  });

  it("other wallets keep the CIP-103 request objects, Eternl's cip103 namespace included (unchanged)", async () => {
    const seen: unknown[] = [];
    const eternl: PayoutWallet = { ...plain(), cip103: { signTxs: async (requests) => (seen.push(requests), []) } };
    const wallet = await withBulkSigning(eternl, "eternl");
    expect(wallet).toBe(eternl);
    await wallet.cip103!.signTxs([{ cbor: "84", partialSign: true }]);
    expect(seen).toEqual([[{ cbor: "84", partialSign: true }]]);
  });
});
