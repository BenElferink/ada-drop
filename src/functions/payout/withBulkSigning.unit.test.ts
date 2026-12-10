import { afterEach, describe, expect, it, vi } from "vitest";
import type { PayoutWallet } from "./types";
import { withBulkSigning } from "./withBulkSigning";

const CHANGE = "00".repeat(57);
const plain = (): PayoutWallet => ({
  getUtxos: async () => [],
  getChangeAddress: async () => CHANGE,
  signTx: async () => "",
  submitTx: async () => "",
});
const bulk = (): PayoutWallet => ({ ...plain(), cip103: { signTxs: async () => [] } });

const inject = (enable: () => Promise<unknown>) => {
  vi.stubGlobal("window", { cardano: { eternl: { enable: vi.fn(enable) } } });
  return (globalThis as unknown as { window: { cardano: { eternl: { enable: ReturnType<typeof vi.fn> } } } }).window.cardano.eternl.enable;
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
});
