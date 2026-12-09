import type { PayoutRecipient, StakeKey } from "@/@types";
import type { PayoutPlanErrorCode, PlannerProtocolParams } from "./planTypes";

/** One CIP-103 signature request. */
export type TxSignatureRequest = { cbor: string; partialSign?: boolean };

/**
 * The connected wallet's CIP-30 API (Weld's `enabledApi`, or a test wallet). The bulk-signing
 * namespaces are optional: without them every TX is signed with its own `signTx`.
 */
export type PayoutWallet = {
  getUtxos: () => Promise<readonly string[] | null | undefined>;
  getChangeAddress: () => Promise<string>;
  signTx: (tx: string, partialSign?: boolean) => Promise<string>;
  submitTx: (tx: string) => Promise<string>;
  cip103?: { signTxs: (requests: readonly TxSignatureRequest[]) => Promise<readonly string[]> };
  experimental?: { signTxs?: (requests: readonly TxSignatureRequest[]) => Promise<readonly string[]> };
  signTxs?: (requests: readonly TxSignatureRequest[]) => Promise<readonly string[]>;
};

export type PaidRecipient = {
  stakeKey: StakeKey;
  txHash: string;
  quantity: number;
};

export type DevFee = {
  address: string;
  stakeKey: StakeKey;
  lovelace: number;
};

/**
 * A TX whose submit errored and that wasn't seen on chain. It may still land until it expires, so
 * its recipients are not planned again before then. Plain data: the caller keeps it (across a
 * reload too) and passes it back as `unresolvedTxs`.
 */
export type UnresolvedPayoutTx = {
  txHash: string;
  recipients: { stakeKey: StakeKey; quantity: number }[];
  /** Its inputs (`txHash#index`): if it landed, the next plan never spends them. */
  inputs?: string[];
  /** Whether it carried the service-fee output. */
  devFee: boolean;
  /** Its invalid-hereafter slot: once the chain tip is past it (plus the grace), it can't land. */
  ttlSlot?: number;
  /** Local-clock estimate of when `ttlSlot` passes (display, and entries without `ttlSlot`). */
  expiresAt: number;
};

export type BatchSubmittedInfo = {
  txHash: string;
  batchRecipients: PaidRecipient[];
  allPaidRecipients: PaidRecipient[];
  batchIndex: number;
  batchCount: number;
};

export type RunBatchedPayoutParams = {
  wallet: PayoutWallet;
  recipients: PayoutRecipient[];
  tokenId: string;
  /** Stake keys already submitted this run (resume). */
  paidStakeKeys?: Set<StakeKey>;
  /** Recipients already recorded as paid this run. */
  paidRecipients?: PaidRecipient[];
  /**
   * TXs an earlier run couldn't resolve (its `unresolvedTxs`). Each is checked before anything is
   * planned: recorded if it landed, dropped once expired, otherwise the run stops untouched.
   */
  unresolvedTxs?: UnresolvedPayoutTx[];
  /** Kept after an unresolved TX expires, for chain indexers that lag (default 10 min). */
  expiryGraceMs?: number;
  /** Whether the service-fee output was already included in a submitted TX. */
  devFeePaid?: boolean;
  /** Service fee sink; omit/null to skip (e.g. testnet CI). */
  devFee?: DevFee | null;
  /** Current protocol parameters, read before every plan. Default: `GET /api/protocol-params`. */
  getProtocolParams?: () => Promise<PlannerProtocolParams>;
  /**
   * The chain's current slot, read before every plan and when checking an unresolved TX, so TTLs
   * don't depend on the browser clock. Default: `GET /api/chain-tip`.
   */
  getTipSlot?: () => Promise<number>;
  /** How long each planned TX stays valid, in seconds (default 1 hour; 1 slot = 1 s). */
  ttlSeconds?: number;
  /** Local clock: time elapsed since a plan (TTL margin) and displayed times (tests). */
  now?: () => number;
  /**
   * Whether a TX is in a block. Asked after a submit error and for each `unresolvedTxs` entry, so
   * a TX that reached the chain anyway is recorded instead of paid again.
   * Default: `GET /api/transaction/<hash>`.
   */
  isTxOnChain?: (txHash: string) => Promise<boolean>;
  /** How long to watch for a TX whose submit failed before stopping (default 90 s). */
  settleMs?: number;
  /** Poll interval while watching (default 10 s). */
  settlePollMs?: number;
  /** Waits between polls (tests). */
  wait?: (ms: number) => Promise<unknown>;
  confirmTx: (txHash: string) => Promise<void>;
  onBatchSubmitted?: (info: BatchSubmittedInfo) => void | Promise<void>;
  onStatus?: (info: {
    title: string;
    message: string;
    batchSize: number;
    batchCount: number;
  }) => void;
};

/**
 * Why a payout stopped. The planner's codes come through as they are; the rest:
 * - `USER_DECLINED`: the user declined signing, or the wallet withdrew access
 * - `SIGN_FAILED`: the wallet couldn't sign (and no fallback was left)
 * - `SUBMIT_FAILED`: the wallet couldn't submit a TX, or an unresolved TX may still land; see
 *   `unresolvedTxs`
 * - `WALLET_ERROR`: reading UTxOs or the change address failed
 * - `CHAIN_ERROR`: protocol parameters or a confirmation failed
 */
export type PayoutErrorCode =
  | PayoutPlanErrorCode
  | "USER_DECLINED"
  | "SIGN_FAILED"
  | "SUBMIT_FAILED"
  | "WALLET_ERROR"
  | "CHAIN_ERROR";

export type SigningStats = {
  /** CIP-103 `signTxs` calls (each covered a whole planned chain). */
  bulkCalls: number;
  /** Single-TX `signTx` prompts. */
  singleCalls: number;
  /** Switched to one TX per signature after the wallet refused a chained TX. */
  sequentialFallback: boolean;
  /** Largest number of TXs one wallet approval covered. */
  maxTxsPerApproval: number;
};

export type RunBatchedPayoutResult = {
  ended: boolean;
  txHashes: string[];
  recipients: PayoutRecipient[];
  paidRecipients: PaidRecipient[];
  paidStakeKeys: Set<StakeKey>;
  devFeePaid: boolean;
  signing: SigningStats;
  /** TXs that may still land: keep them and pass them back as `unresolvedTxs` before retrying. */
  unresolvedTxs: UnresolvedPayoutTx[];
  /** Readable reason (a wallet's `info`, never "[object Object]"). */
  error?: string;
  errorCode?: PayoutErrorCode;
  /** The original error (a `PayoutPlanError` carries its shortfall fields). */
  errorCause?: unknown;
};
