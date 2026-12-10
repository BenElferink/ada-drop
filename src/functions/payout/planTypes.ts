import type { PayoutRecipient, StakeKey } from "@/@types";
import type { DevFee } from "./types";

/** Native assets keyed by unit (policy id hex + asset name hex). Never contains `lovelace`. */
export type PlannerAssets = Record<string, bigint>;

/**
 * A spendable output the planner may use as an input.
 * `address` is bech32 (Shelley) or base58 (Byron).
 */
export type PlannerUtxo = {
  txHash: string;
  outputIndex: number;
  address: string;
  lovelace: bigint;
  assets: PlannerAssets;
  /**
   * The output carries a reference script. Such outputs are never selected: spending them adds a
   * reference-script fee the planner doesn't charge. Required so a converter can't forget it.
   */
  hasScriptRef: boolean;
};

/** Current protocol parameters. Always read them from the chain; never hard-code them. */
export type PlannerProtocolParams = {
  maxTxSize: number;
  maxValueSize: number;
  minFeeA: number;
  minFeeB: number;
  coinsPerUtxoByte: bigint;
  /**
   * Largest block body, in bytes. A node's mempool holds about two blocks' worth: the payout keeps
   * no more unconfirmed bytes than that in flight. Unknown (some providers): no limit.
   */
  maxBlockBodySize?: number;
};

export type PlanPayoutParams = {
  /** Wallet UTxOs (CIP-30 `getUtxos`, converted). */
  utxos: readonly PlannerUtxo[];
  /** Change address: Shelley base or enterprise address with a key payment credential. */
  changeAddress: string;
  protocolParams: PlannerProtocolParams;
  recipients: readonly PayoutRecipient[];
  /** `lovelace`, or the paid token's unit (policy id hex + asset name hex). */
  tokenUnit: string;
  /** Service fee output, placed in the first TX. Omit or null to skip. */
  devFee?: DevFee | null;
  /** Optional invalid-hereafter slot written into every TX. */
  ttl?: bigint;
  /** Bytes kept free below `maxTxSize` (default `SIZE_MARGIN_BYTES`). */
  sizeMarginBytes?: number;
  /**
   * UTxOs the first TX must spend (added to the pool if missing). Replacing a TX whose fate is
   * unknown: spending its inputs makes the two mutually exclusive on chain.
   */
  requiredInputs?: readonly PlannerUtxo[];
};

export type PlannedRecipient = {
  stakeKey: StakeKey;
  address: string;
  /** Amount paid in `tokenUnit` (lovelace for ADA payouts). */
  quantity: bigint;
  /** Lovelace in the output (the payout itself for ADA payouts, the min ADA for token payouts). */
  lovelace: bigint;
  outputIndex: number;
};

export type PlannedTx = {
  /** Position in the chain; TX k may spend change of TX k-1, so submit in this order. */
  index: number;
  /** Unsigned transaction (empty witness set), ready for CIP-30 `signTx`. */
  cbor: string;
  txHash: string;
  /** Serialized size once signed (placeholder witnesses measured). */
  size: number;
  /** Largest signed size its fee pays for (`size` plus the planner's size margin). */
  maxSignedSize?: number;
  fee: bigint;
  recipients: PlannedRecipient[];
  devFee: { address: string; lovelace: bigint; outputIndex: number } | null;
  inputs: PlannerUtxo[];
  /** This TX's change, as UTxOs later TXs (or the wallet) can spend. */
  change: PlannerUtxo[];
  witnesses: { vkey: number; bootstrap: number };
  /**
   * Part of `fee` above the network minimum: leftover lovelace below min UTxO that had no input
   * left to carry it (wallet fully spent). 0 normally; show it when the fee looks high.
   */
  dustToFee: bigint;
};

export type SkippedRecipient = {
  stakeKey: StakeKey;
  /**
   * `unsupported-address`: a Byron address, or one whose payment part is a script (funds sent
   * there may need a script to move). Not paid; the rest of the list is.
   */
  reason: "already-paid" | "below-min-lovelace" | "unsupported-address";
};

export type PayoutPlan = {
  txs: PlannedTx[];
  skipped: SkippedRecipient[];
  /** Size each TX was packed against (`maxTxSize - sizeMarginBytes`). */
  sizeLimit: number;
  totals: {
    txCount: number;
    recipientCount: number;
    fees: bigint;
    /** Sum of `quantity` over all recipients, in `tokenUnit`. */
    quantity: bigint;
    /** Lovelace in recipient outputs (payouts or the min ADA sent with tokens). */
    recipientLovelace: bigint;
    devFeeLovelace: bigint;
    /** Lovelace that leaves the wallet: recipient outputs + dev fee + fees. */
    lovelaceNeeded: bigint;
  };
};

export type PayoutPlanErrorCode =
  | "NOTHING_TO_PAY"
  | "INSUFFICIENT_ADA"
  | "INSUFFICIENT_TOKEN"
  | "RECIPIENT_TOO_LARGE"
  | "INVALID_INPUT"
  | "INTERNAL";

export class PayoutPlanError extends Error {
  readonly code: PayoutPlanErrorCode;
  /** INSUFFICIENT_ADA: at least this many more lovelace are needed. */
  readonly lovelaceShortfall?: bigint;
  /** INSUFFICIENT_TOKEN: at least this many more tokens are needed. */
  readonly tokenShortfall?: bigint;
  /** RECIPIENT_TOO_LARGE / INVALID_INPUT: the recipient concerned. */
  readonly stakeKey?: StakeKey;

  constructor(
    code: PayoutPlanErrorCode,
    message: string,
    extra: {
      lovelaceShortfall?: bigint;
      tokenShortfall?: bigint;
      stakeKey?: StakeKey;
    } = {},
  ) {
    super(message);
    this.name = "PayoutPlanError";
    this.code = code;
    this.lovelaceShortfall = extra.lovelaceShortfall;
    this.tokenShortfall = extra.tokenShortfall;
    this.stakeKey = extra.stakeKey;
  }
}
