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
 * A TX that was handed to the wallet but isn't known to be in a block: its submit errored, or its
 * confirmation failed or timed out (with every TX sent after it). It may still land until it
 * expires, so its recipients are not planned again before then. Plain data: the caller keeps it
 * (across a reload too) and passes it back as `unresolvedTxs`.
 *
 * `onBeforeSubmit` hands the caller this same form before every submit, so a reload mid-submit
 * can restore it without reading the TX's outputs.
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
  /**
   * The signed TX as it was handed to the wallet's submit. While its inputs are unspent and its
   * TTL hasn't passed, the next run sends these same bytes again instead of waiting (#175): the
   * same hash can land only once.
   */
  cbor?: string;
};

/**
 * Thrown (or rejected) by `wallet.submitTx` or `onBeforeSubmit` when the TX was certainly not
 * handed to the network, e.g. the caller couldn't save its progress first. The run stops with
 * `NOT_SUBMITTED` and the TX is neither retried nor kept as unresolved.
 */
export type NotSubmittedError = Error & { notSubmitted: true };

/** Whether `error` (or an error in its `cause` chain) says the TX never left the page. */
export const isNotSubmittedError = (error: unknown): boolean => {
  let current: unknown = error;
  for (let depth = 0; current != null && typeof current === "object" && depth < 6; depth += 1) {
    if ((current as { notSubmitted?: unknown }).notSubmitted === true) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
};

/** Where an input of an unresolved TX stands on chain. */
export type UtxoSpentState =
  /** In a block and unspent: the TX that spends it hasn't landed. */
  | { status: "unspent" }
  /** Spent by `by` (the unresolved TX itself when it landed). */
  | { status: "spent"; by: string }
  /** The TX that creates it isn't in a block (an unconfirmed parent's change). */
  | { status: "no-output" };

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
  /**
   * After TXs were confirmed, waited once before the next plan or a resubmit, so the wallet's
   * backend sees their change (default 30 s). Not waited after each confirmation.
   */
  chainSettleMs?: number;
  /**
   * Before planning again, how long to wait for change this run confirmed to show in the wallet's
   * `getUtxos` (default 60 s, polled every `changePollMs`, default 5 s). Past that, the known change
   * is planned with anyway.
   */
  changeWaitMs?: number;
  changePollMs?: number;
  /** How long to watch for a TX whose submit failed before stopping (default 90 s). */
  settleMs?: number;
  /** Poll interval while watching (default 10 s). */
  settlePollMs?: number;
  /**
   * Where an input (`txHash#index`) of an expired unresolved TX stands, checked before the TX is
   * dropped: an unspent input proves it never landed. Default: `GET /api/utxo/<ref>`.
   */
  getUtxoSpentState?: (ref: string) => Promise<UtxoSpentState>;
  /** Waits between polls (tests). */
  wait?: (ms: number) => Promise<unknown>;
  /**
   * Resolves once the TX is in a block. A rejection (failure or timeout) leaves its fate unknown:
   * it and every TX sent after it go to `unresolvedTxs`, and their recipients count as unpaid.
   */
  confirmTx: (txHash: string) => Promise<void>;
  /**
   * Called before every `submitTx`, with the TX in the form `unresolvedTxs` takes (stake keys,
   * inputs, `ttlSlot`). Persist it here: if the page reloads mid-submit, pass it back as an
   * unresolved TX. A throw stops the run with `NOT_SUBMITTED` before the wallet is called.
   */
  onBeforeSubmit?: (tx: UnresolvedPayoutTx) => void | Promise<void>;
  /**
   * A TX was submitted: its recipients count as paid for this run. It may still drop out of the
   * mempool until `onTxConfirmed`, so keep it as a TX that may still land until then (#175).
   */
  onBatchSubmitted?: (info: BatchSubmittedInfo) => void | Promise<void>;
  /** `confirmTx` resolved for this TX: it is in a block, and its recipients are paid for good. */
  onTxConfirmed?: (txHash: string) => void | Promise<void>;
  onStatus?: (info: {
    /** `signing`: a new signing round (the first, or a replan); `checking`: a failed send is being looked up on chain. */
    phase: PayoutStatusPhase;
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
 * - `CHAIN_ERROR`: protocol parameters or a confirmation failed (an unconfirmed TX is returned in
 *   `unresolvedTxs`)
 * - `NOT_SUBMITTED`: a TX was certainly not sent (`onBeforeSubmit` threw, or the wallet's submit
 *   threw a `NotSubmittedError`). Nothing about it needs checking: fix the cause and run again
 */
export type PayoutErrorCode =
  | PayoutPlanErrorCode
  | "USER_DECLINED"
  | "SIGN_FAILED"
  | "SUBMIT_FAILED"
  | "WALLET_ERROR"
  | "CHAIN_ERROR"
  | "NOT_SUBMITTED";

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
  /** Every payable recipient is paid and confirmed, and no TX is unresolved. */
  ended: boolean;
  txHashes: string[];
  recipients: PayoutRecipient[];
  paidRecipients: PaidRecipient[];
  paidStakeKeys: Set<StakeKey>;
  devFeePaid: boolean;
  signing: SigningStats;
  /** TXs that may still land: keep them and pass them back as `unresolvedTxs` before retrying. */
  unresolvedTxs: UnresolvedPayoutTx[];
  /**
   * Unpaid recipients whose address can't be paid (Byron, or a script payment part). The rest of
   * the list is paid without them, and `ended` doesn't wait for them: show them to the user.
   */
  unpayableRecipients: StakeKey[];
  /** Readable reason (a wallet's `info`, never "[object Object]"). */
  error?: string;
  errorCode?: PayoutErrorCode;
  /** The original error (a `PayoutPlanError` carries its shortfall fields). */
  errorCause?: unknown;
};

/** What the runner is doing when it reports a status: callers decide on this, never the title text. */
export type PayoutStatusPhase = "signing" | "checking";
