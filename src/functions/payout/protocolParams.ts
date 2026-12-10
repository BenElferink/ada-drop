import type { PlannerProtocolParams } from "./planTypes";
import type { UtxoSpentState } from "./types";
import { sleep } from "@/functions/sleep";

/** JSON shape of `GET /api/protocol-params` (bigints as decimal strings). */
export type ProtocolParamsResponse = {
  maxTxSize: number;
  maxValueSize: number;
  minFeeA: number;
  minFeeB: number;
  coinsPerUtxoByte: string;
  maxBlockBodySize?: number;
};

/** Blockfrost `epochs/latest/parameters` → the planner's fields. */
export const toProtocolParamsResponse = (p: {
  max_tx_size: number;
  max_val_size: string | null;
  min_fee_a: number;
  min_fee_b: number;
  coins_per_utxo_size: string | null;
  max_block_size?: number | null;
}): ProtocolParamsResponse => {
  if (p.max_val_size == null || p.coins_per_utxo_size == null) throw new Error("Protocol parameters are incomplete");
  return {
    maxTxSize: Number(p.max_tx_size),
    maxValueSize: Number(p.max_val_size),
    minFeeA: Number(p.min_fee_a),
    minFeeB: Number(p.min_fee_b),
    coinsPerUtxoByte: String(p.coins_per_utxo_size),
    ...(p.max_block_size ? { maxBlockBodySize: Number(p.max_block_size) } : {}),
  };
};

export const fromProtocolParamsResponse = (r: ProtocolParamsResponse): PlannerProtocolParams => ({
  maxTxSize: r.maxTxSize,
  maxValueSize: r.maxValueSize,
  minFeeA: r.minFeeA,
  minFeeB: r.minFeeB,
  coinsPerUtxoByte: BigInt(r.coinsPerUtxoByte),
  ...(r.maxBlockBodySize ? { maxBlockBodySize: r.maxBlockBodySize } : {}),
});

/** Evolution provider parameters (the preprod harness) → the planner's fields. */
export const fromEvolutionProtocolParams = (p: {
  maxTxSize: number;
  maxValSize: number;
  minFeeA: number;
  minFeeB: number;
  coinsPerUtxoByte: bigint;
}): PlannerProtocolParams => ({
  maxTxSize: Number(p.maxTxSize),
  maxValueSize: Number(p.maxValSize),
  minFeeA: Number(p.minFeeA),
  minFeeB: Number(p.minFeeB),
  coinsPerUtxoByte: BigInt(p.coinsPerUtxoByte),
});

/**
 * Browser default: the app's own API route, read before every plan and never cached (a plan built
 * with the last epoch's parameters right after a boundary can be rejected).
 */
export const fetchProtocolParams = async (): Promise<PlannerProtocolParams> => {
  const res = await fetch("/api/protocol-params", { cache: "no-store" });
  if (!res.ok) throw new Error(`Could not read the protocol parameters (${res.status}): ${await res.text().catch(() => "")}`.trim());
  return fromProtocolParamsResponse((await res.json()) as ProtocolParamsResponse);
};

/** Browser default for `getTipSlot`: the chain's current slot, uncached. */
export const fetchTipSlot = async (): Promise<number> => {
  const res = await fetch("/api/chain-tip", { cache: "no-store" });
  if (!res.ok) throw new Error(`Could not read the chain tip (${res.status})`);
  const { slot } = (await res.json()) as { slot: number };
  if (!Number.isSafeInteger(slot)) throw new Error("The chain tip has no slot");
  return slot;
};

/** Same as the server's `CHAIN_NOT_FOUND_HEADER` (kept here so this module stays client-safe). */
const CHAIN_NOT_FOUND_HEADER = "X-Chain-Not-Found";

/**
 * A 404 our route marked as the chain API's own "not found". Any other 404 (a misrouted request, a
 * missing route) proves nothing, so it's an error, never "not on chain".
 */
const isChainNotFoundResponse = (res: Response) => res.status === 404 && res.headers.get(CHAIN_NOT_FOUND_HEADER) === "1";

/** How long a lookup waits out the chain API's rate limit (503/429 with Retry-After) in all. */
export const CHAIN_BUSY_BUDGET_MS = 60_000;

/**
 * An uncached GET that waits out a rate limit, as the route's Retry-After asks, for up to
 * `CHAIN_BUSY_BUDGET_MS`: a busy chain API is not an answer, and stopping the payout on it is
 * needless. Any other response is returned as is.
 */
export const fetchChain = async (url: string, wait: (ms: number) => Promise<unknown> = sleep): Promise<Response> => {
  let waited = 0;
  for (;;) {
    const res = await fetch(url, { cache: "no-store" });
    if (res.status !== 503 && res.status !== 429) return res;
    // No (or a zero) Retry-After, as a CDN's 429 may send: wait a few seconds, never spin.
    const retryAfter = Number(res.headers.get("Retry-After") ?? "");
    const ms = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 5_000;
    if (waited + ms > CHAIN_BUSY_BUDGET_MS) return res;
    await wait(ms);
    waited += ms;
  }
};

/** Browser default for `isTxOnChain`: the app's transaction route, uncached. */
export const fetchIsTxOnChain = async (txHash: string): Promise<boolean> => {
  const res = await fetchChain(`/api/transaction/${encodeURIComponent(txHash)}`);
  if (isChainNotFoundResponse(res)) return false;
  if (!res.ok) throw new Error(`Could not look up transaction ${txHash} (${res.status})`);
  const data = (await res.json()) as { block?: string | null };
  return !!data.block;
};

/** Browser default for `getUtxoSpentState`: `GET /api/utxo/<tx hash>/<index>`, uncached. */
export const fetchUtxoSpentState = async (ref: string): Promise<UtxoSpentState> => {
  const match = /^([0-9a-f]{64})#(\d+)$/.exec(ref);
  if (!match) throw new Error(`Not a UTxO reference: ${ref}`);
  const res = await fetchChain(`/api/utxo/${match[1]}/${match[2]}`);
  if (isChainNotFoundResponse(res)) return { status: "no-output" };
  if (!res.ok) throw new Error(`Could not look up UTxO ${ref} (${res.status})`);
  const { spentBy } = (await res.json()) as { spentBy?: unknown };
  if (spentBy === null) return { status: "unspent" };
  if (typeof spentBy === "string" && /^[0-9a-f]{64}$/.test(spentBy)) return { status: "spent", by: spentBy };
  throw new Error(`The UTxO lookup for ${ref} gave no answer`);
};
