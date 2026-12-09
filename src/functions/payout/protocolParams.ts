import type { PlannerProtocolParams } from "./planTypes";

/** JSON shape of `GET /api/protocol-params` (bigints as decimal strings). */
export type ProtocolParamsResponse = {
  maxTxSize: number;
  maxValueSize: number;
  minFeeA: number;
  minFeeB: number;
  coinsPerUtxoByte: string;
};

/** Blockfrost `epochs/latest/parameters` → the planner's fields. */
export const toProtocolParamsResponse = (p: {
  max_tx_size: number;
  max_val_size: string | null;
  min_fee_a: number;
  min_fee_b: number;
  coins_per_utxo_size: string | null;
}): ProtocolParamsResponse => {
  if (p.max_val_size == null || p.coins_per_utxo_size == null) throw new Error("Protocol parameters are incomplete");
  return {
    maxTxSize: Number(p.max_tx_size),
    maxValueSize: Number(p.max_val_size),
    minFeeA: Number(p.min_fee_a),
    minFeeB: Number(p.min_fee_b),
    coinsPerUtxoByte: String(p.coins_per_utxo_size),
  };
};

export const fromProtocolParamsResponse = (r: ProtocolParamsResponse): PlannerProtocolParams => ({
  maxTxSize: r.maxTxSize,
  maxValueSize: r.maxValueSize,
  minFeeA: r.minFeeA,
  minFeeB: r.minFeeB,
  coinsPerUtxoByte: BigInt(r.coinsPerUtxoByte),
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

/** Browser default: the app's own API route, read before every plan (CDN-cached for minutes; parameters change per epoch). */
export const fetchProtocolParams = async (): Promise<PlannerProtocolParams> => {
  const res = await fetch("/api/protocol-params");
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

/** Browser default for `isTxOnChain`: the app's transaction route (404 = not in a block yet). */
export const fetchIsTxOnChain = async (txHash: string): Promise<boolean> => {
  const res = await fetch(`/api/transaction/${encodeURIComponent(txHash)}`);
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`Could not look up transaction ${txHash} (${res.status})`);
  const data = (await res.json()) as { block?: string | null };
  return !!data.block;
};
