import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchChain, fetchIsTxOnChain, fetchProtocolParams, fetchUtxoSpentState } from "./protocolParams";

const HASH = "ab".repeat(32);
const respond = (status: number, body: unknown = "", headers: Record<string, string> = {}) =>
  vi.fn(async (..._args: unknown[]) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers }));

describe("chain lookups the payout drops unresolved TXs on (#156)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("isTxOnChain: only our route's marked 404 means not in a block, and it is never cached", async () => {
    const marked = respond(404, "", { "X-Chain-Not-Found": "1" });
    vi.stubGlobal("fetch", marked);
    await expect(fetchIsTxOnChain(HASH)).resolves.toBe(false);
    expect(marked.mock.calls[0][1]).toMatchObject({ cache: "no-store" });

    // A misrouted request or a missing route proves nothing about the chain.
    vi.stubGlobal("fetch", respond(404, "This page could not be found"));
    await expect(fetchIsTxOnChain(HASH)).rejects.toThrow("(404)");

    vi.stubGlobal("fetch", respond(200, { block: "b1" }));
    await expect(fetchIsTxOnChain(HASH)).resolves.toBe(true);
  });

  it("utxo spent state: unspent, spent by a TX, or its TX not in a block; anything else is an error", async () => {
    const unspent = respond(200, { spentBy: null });
    vi.stubGlobal("fetch", unspent);
    await expect(fetchUtxoSpentState(`${HASH}#3`)).resolves.toEqual({ status: "unspent" });
    expect(unspent.mock.calls[0][0]).toBe(`/api/utxo/${HASH}/3`);
    expect(unspent.mock.calls[0][1]).toMatchObject({ cache: "no-store" });

    vi.stubGlobal("fetch", respond(200, { spentBy: "cd".repeat(32) }));
    await expect(fetchUtxoSpentState(`${HASH}#0`)).resolves.toEqual({ status: "spent", by: "cd".repeat(32) });

    vi.stubGlobal("fetch", respond(404, "", { "X-Chain-Not-Found": "1" }));
    await expect(fetchUtxoSpentState(`${HASH}#0`)).resolves.toEqual({ status: "no-output" });

    vi.stubGlobal("fetch", respond(404));
    await expect(fetchUtxoSpentState(`${HASH}#0`)).rejects.toThrow("(404)");
    vi.stubGlobal("fetch", respond(200, {}));
    await expect(fetchUtxoSpentState(`${HASH}#0`)).rejects.toThrow("gave no answer");
  });
});

describe("chain lookups under a rate limit (#156)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("wait out a 503/429 as Retry-After asks, then answer; a limit that outlasts the budget is returned", async () => {
    const answers = [respond(503, "busy", { "Retry-After": "2" }), respond(429, "slow down", { "Retry-After": "3" }), respond(200, { block: "b1" })];
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async (...args: unknown[]) => answers[n++](...args)));
    const waits: number[] = [];
    const res = await fetchChain(`/api/transaction/${HASH}`, async (ms) => void waits.push(ms));
    expect(res.status).toBe(200);
    expect(waits).toEqual([2_000, 3_000]);

    vi.stubGlobal("fetch", respond(503, "busy", { "Retry-After": "30" }));
    const waited: number[] = [];
    expect((await fetchChain(`/api/transaction/${HASH}`, async (ms) => void waited.push(ms))).status).toBe(503);
    expect(waited).toEqual([30_000, 30_000]);
  });

  it("a 429 without Retry-After (or with 0) waits a few seconds each time and gives up at the budget, never spinning", async () => {
    const bare = respond(429, "Too Many Requests");
    vi.stubGlobal("fetch", bare);
    const waits: number[] = [];
    expect((await fetchChain(`/api/transaction/${HASH}`, async (ms) => void waits.push(ms))).status).toBe(429);
    expect(waits.every((ms) => ms === 5_000)).toBe(true);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(60_000);
    expect(bare.mock.calls.length).toBe(waits.length + 1);

    vi.stubGlobal("fetch", respond(503, "busy", { "Retry-After": "0" }));
    const zero: number[] = [];
    await fetchChain(`/api/transaction/${HASH}`, async (ms) => void zero.push(ms));
    expect(zero.length).toBeGreaterThan(0);
    expect(zero.every((ms) => ms === 5_000)).toBe(true);
  });
});

describe("protocol parameters (#156)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("are read fresh for every plan (never from the browser cache), with the max block size", async () => {
    const answer = respond(200, { maxTxSize: 16384, maxValueSize: 5000, minFeeA: 44, minFeeB: 155381, coinsPerUtxoByte: "4310", maxBlockBodySize: 90112 });
    vi.stubGlobal("fetch", answer);
    await expect(fetchProtocolParams()).resolves.toMatchObject({ maxTxSize: 16384, coinsPerUtxoByte: 4310n, maxBlockBodySize: 90112 });
    expect(answer.mock.calls[0][1]).toMatchObject({ cache: "no-store" });
  });
});
