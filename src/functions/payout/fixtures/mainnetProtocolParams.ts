import type { PlannerProtocolParams } from "../planTypes";

/**
 * Cardano mainnet protocol parameters, epoch 672 (protocol version 11), read on 2026-12-09 from
 * Koios `GET https://api.koios.rest/api/v1/epoch_params?limit=1`.
 * Test fixture only: the app must always pass the live parameters.
 */
export const MAINNET_PROTOCOL_PARAMS: PlannerProtocolParams = {
  maxTxSize: 16384,
  maxValueSize: 5000,
  minFeeA: 44,
  minFeeB: 155381,
  coinsPerUtxoByte: 4310n,
};
