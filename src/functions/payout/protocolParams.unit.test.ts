import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchIsTxOnChain, fetchUtxoSpentState } from "./protocolParams";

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
