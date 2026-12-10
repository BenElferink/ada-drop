import * as Address from "@evolution-sdk/evolution/Address";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import { MIN_LOVELACES_PER_WALLET } from "@/constants/common";
import type { PayoutRecipient, StakeKey } from "@/@types";
import { cip30UtxosToPlannerUtxos } from "./cip30Utxos";
import { isPayableAddress, planPayout } from "./planPayout";
import { PayoutPlanError, type PlannedTx, type PlannerUtxo } from "./planTypes";
import { fetchIsTxOnChain, fetchProtocolParams, fetchTipSlot, fetchUtxoSpentState } from "./protocolParams";
import { sleep } from "@/functions/sleep";
import { PayoutSignError, signPlannedTxs, walletErrorInfo } from "./signPlannedTxs";
import { txHashOfCbor } from "./txMeasure";
import {
  isNotSubmittedError,
  type PaidRecipient,
  type PayoutErrorCode,
  type RunBatchedPayoutParams,
  type RunBatchedPayoutResult,
  type SigningStats,
  type UnresolvedPayoutTx,
} from "./types";

/** Long enough to approve and send a whole chain; short, so a TX left unresolved expires soon. */
export const DEFAULT_TTL_SECONDS = 60 * 60;
export const DEFAULT_EXPIRY_GRACE_MS = 10 * 60 * 1000;

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export const getUnpaidRecipients = (
  recipients: PayoutRecipient[],
  tokenId: string,
  paidStakeKeys: Set<StakeKey>,
): PayoutRecipient[] =>
  recipients.filter(({ txHash, stakeKey, payout }) => {
    if (txHash || paidStakeKeys.has(stakeKey)) return false;
    if (tokenId === "lovelace" && payout < MIN_LOVELACES_PER_WALLET)
      return false;
    return true;
  });

/** CIP-30 `getChangeAddress` gives hex bytes; some wallets answer bech32. */
export const changeAddressToBech32 = (raw: string): string =>
  /^addr(_test)?1/.test(raw) ? raw : Address.toBech32(Address.fromHex(raw));

class StopPayout extends Error {
  constructor(
    readonly code: PayoutErrorCode,
    message: string,
    readonly original?: unknown,
  ) {
    super(message);
  }
}

/**
 * Headless airdrop payout (#146), shared by the UI and CI:
 *
 * 1. Plan every unpaid recipient into a chain of size-measured TXs (`planPayout`) from the
 *    wallet's current UTxOs and the current protocol parameters.
 * 2. Get the whole chain signed in one wallet approval (CIP-103 `signTxs`), or with one `signTx`
 *    per TX when the wallet has no CIP-103.
 * 3. Submit in order (recording each TX through `onBatchSubmitted` right after its submit), then
 *    confirm.
 *
 * Fallbacks, each paying every recipient at most once:
 * - The wallet refuses the chain (TX k+1 spends TX k's change, unknown to the wallet): the signed
 *   prefix is sent, and from then on each round plans afresh and signs only its first TX, which
 *   spends confirmed UTxOs only.
 * - Submitting TX k fails: the TXs before it are confirmed and TX k is sent once more (its inputs
 *   are now on chain). If that fails too and TX k doesn't show up on chain, the run stops and
 *   returns TX k in `unresolvedTxs`: a submit error doesn't prove it stayed off chain, and it can
 *   land until its TTL, so its recipients are never replanned before then. The next run checks it
 *   first (recorded if it landed, dropped once expired and proven off chain).
 * - TX k can't be sent again before its TTL margin: the rest is replanned, and the new chain's
 *   first TX spends TX k's inputs, so at most one of the two can ever land.
 * - A confirmation fails or times out: that TX and every TX sent after it go to `unresolvedTxs`,
 *   and their recipients count as unpaid until the chain shows them.
 * - `onBeforeSubmit` throws, or the wallet's submit throws a `NotSubmittedError`: the TX never
 *   left the page, so the run stops with `NOT_SUBMITTED` and nothing about it is kept.
 */
export const runBatchedPayout = async (
  params: RunBatchedPayoutParams,
): Promise<RunBatchedPayoutResult> => {
  const {
    wallet,
    recipients: initialRecipients,
    tokenId,
    confirmTx,
    onBatchSubmitted,
    onTxConfirmed,
    onStatus,
    devFee = null,
    getProtocolParams = fetchProtocolParams,
    getTipSlot = fetchTipSlot,
    ttlSeconds = DEFAULT_TTL_SECONDS,
    now = Date.now,
    isTxOnChain = fetchIsTxOnChain,
    getUtxoSpentState = fetchUtxoSpentState,
    onBeforeSubmit,
    settleMs = 90_000,
    settlePollMs = 10_000,
    wait = sleep,
    expiryGraceMs = DEFAULT_EXPIRY_GRACE_MS,
    chainSettleMs = 30_000,
    changeWaitMs = 60_000,
    changePollMs = 5_000,
  } = params;
  const unresolved: UnresolvedPayoutTx[] = (params.unresolvedTxs ?? []).map((u) => ({ ...u, recipients: [...u.recipients] }));

  let recipients = initialRecipients.map((r) => ({ ...r }));
  const paidStakeKeys = params.paidStakeKeys
    ? new Set(params.paidStakeKeys)
    : new Set<StakeKey>();
  let paidRecipients: PaidRecipient[] = [...(params.paidRecipients || [])];
  let txHashes: string[] = [...new Set(paidRecipients.map((r) => r.txHash))];
  let devFeePaid = !!params.devFeePaid;
  const signing: SigningStats = { bulkCalls: 0, singleCalls: 0, sequentialFallback: false, maxTxsPerApproval: 0 };
  let batchIndex = txHashes.length;
  /** Inputs of TXs this run sent: never planned again, even while the wallet still lists them. */
  const spentByUs = new Set<string>();
  /** TXs sent this run and not confirmed yet, in the order they were sent. */
  const inFlight = new Map<string, UnresolvedPayoutTx>();
  /** Every TX this run sent, by hash (sizes for the in-flight limit, change once confirmed). */
  const plannedByHash = new Map<string, PlannedTx>();
  /** Change of TXs this run confirmed: the wallet should list it before the next plan. */
  const ownChange = new Map<string, PlannerUtxo>();
  /** Something was confirmed since the last settle wait. */
  let confirmedSinceSettle = false;
  /**
   * TXs whose submit failed and that are replaced instead of waited for: the next plan's first TX
   * spends all their inputs, so they can't land once it does (`replacementHash`).
   */
  let replacing: { entry: UnresolvedPayoutTx; inputs: PlannerUtxo[] }[] = [];
  let replacementHash: string | undefined;

  /** TXs that may still land go back to the caller as unresolved. */
  const keepReplacedAsUnresolved = () => {
    for (const r of replacing) if (!unresolved.some((u) => u.txHash === r.entry.txHash)) unresolved.push(r.entry);
    replacing = [];
    replacementHash = undefined;
  };

  /** Rows the planner leaves out for their address (Byron, script payment part): never paid. */
  const unpayable = new Set(recipients.filter((r) => !isPayableAddress(r.address)).map((r) => r.stakeKey));

  /** Unpaid rows, counting a stake key as paid when any of its rows is (as the planner does). */
  const unpaidCount = () => {
    const paid = new Set(paidStakeKeys);
    for (const r of recipients) if (r.txHash) paid.add(r.stakeKey);
    return getUnpaidRecipients(recipients, tokenId, paid).filter((r) => !unpayable.has(r.stakeKey)).length;
  };

  const result = (stop?: StopPayout): RunBatchedPayoutResult => {
    keepReplacedAsUnresolved();
    const stillUnpaid = unpaidCount();
    return {
      ended: stillUnpaid === 0 && unresolved.length === 0 && inFlight.size === 0,
      txHashes,
      recipients,
      paidRecipients,
      paidStakeKeys,
      devFeePaid,
      signing: { ...signing },
      unresolvedTxs: unresolved.map((u) => ({ ...u, recipients: [...u.recipients] })),
      unpayableRecipients: recipients.filter((r) => unpayable.has(r.stakeKey) && !r.txHash && !paidStakeKeys.has(r.stakeKey)).map((r) => r.stakeKey),
      ...(stop ? { error: stop.message, errorCode: stop.code, errorCause: stop.original ?? stop } : {}),
    };
  };

  /** Rows to plan: anything paid this run carries a txHash, so the planner skips it. */
  const planRecipients = (): PayoutRecipient[] => {
    const hashOf = new Map(paidRecipients.map((r) => [r.stakeKey, r.txHash]));
    return recipients.map((r) =>
      !r.txHash && paidStakeKeys.has(r.stakeKey)
        ? { ...r, txHash: hashOf.get(r.stakeKey) ?? "paid" }
        : r,
    );
  };

  /**
   * Records a submitted TX: duplicate-pay state, then `onBatchSubmitted` (the DB write). It stays
   * in flight until `confirmAll` sees it in a block.
   */
  const markSubmitted = async (tx: UnresolvedPayoutTx, batchCount: number) => {
    const { txHash } = tx;
    inFlight.set(txHash, tx);
    const batchPaid: PaidRecipient[] = [];
    for (const { stakeKey, quantity } of tx.recipients) {
      paidStakeKeys.add(stakeKey);
      const entry = { stakeKey, txHash, quantity: Number(quantity) };
      if (!paidRecipients.some((p) => p.stakeKey === stakeKey && p.txHash === txHash)) paidRecipients.push(entry);
      batchPaid.push(entry);
    }
    if (tx.devFee) devFeePaid = true;
    if (!txHashes.includes(txHash)) txHashes.push(txHash);
    const paidKeys = new Set(tx.recipients.map((r) => r.stakeKey));
    recipients = recipients.map((item) =>
      !item.txHash && paidKeys.has(item.stakeKey) ? { ...item, txHash } : item,
    );
    try {
      await onBatchSubmitted?.({
        txHash,
        batchRecipients: batchPaid,
        allPaidRecipients: [...paidRecipients],
        batchIndex,
        batchCount,
      });
    } finally {
      batchIndex += 1;
    }
  };

  /** TXs still in flight when the run stops: they may land, so they go back as unresolved. */
  const keepInFlightAsUnresolved = () => {
    for (const tx of inFlight.values()) {
      unmark(tx);
      if (!unresolved.some((u) => u.txHash === tx.txHash)) unresolved.push(tx);
    }
    inFlight.clear();
  };

  /** Another TX than `txHash` is recorded as paying `key`. */
  const paidElsewhere = (key: StakeKey, txHash: string) =>
    paidRecipients.some((p) => p.stakeKey === key && p.txHash !== txHash) ||
    recipients.some((r) => r.stakeKey === key && !!r.txHash && r.txHash !== txHash);

  /**
   * Undoes `markSubmitted` (or a caller's record) for a TX whose fate is unknown: what is recorded
   * under its hash goes, and its recipients count as unpaid again unless another TX paid them.
   * `fee`: also count the service fee as unpaid, for this run's own TXs only (the planner puts it
   * in one TX). A caller's entry may be marked as carrying it while another TX paid it.
   */
  const unmark = (tx: UnresolvedPayoutTx, { fee = true } = {}) => {
    const recordedHere = new Set([
      ...paidRecipients.filter((p) => p.txHash === tx.txHash).map((p) => p.stakeKey),
      ...recipients.filter((r) => r.txHash === tx.txHash).map((r) => r.stakeKey),
    ]);
    for (const key of recordedHere) if (!paidElsewhere(key, tx.txHash)) paidStakeKeys.delete(key);
    paidRecipients = paidRecipients.filter((p) => p.txHash !== tx.txHash);
    txHashes = txHashes.filter((h) => h !== tx.txHash);
    recipients = recipients.map((r) => {
      if (r.txHash !== tx.txHash) return r;
      const { txHash: _dropped, ...rest } = r;
      void _dropped;
      return rest;
    });
    if (fee && tx.devFee) devFeePaid = false;
  };

  /**
   * Waits for each TX to be in a block. One that isn't (failure or timeout) may still land: it
   * and every other TX still in flight (sent after it, often spending its change) go to
   * `unresolved`, with their recipients unpaid, and the run stops.
   */
  const confirmAll = async (hashes: string[]) => {
    for (const hash of hashes) {
      try {
        await confirmTx(hash);
      } catch (error) {
        const left = [...inFlight.values()];
        keepInFlightAsUnresolved();
        throw new StopPayout(
          "CHAIN_ERROR",
          `Transaction ${hash} was sent but isn't confirmed (${walletErrorInfo(error).message}). ${
            left.length > 1 ? `It and ${left.length - 1} transaction${left.length === 2 ? "" : "s"} sent after it are` : "It is"
          } kept as unresolved: ${left.length > 1 ? "they" : "it"} may still land, so ${left.length > 1 ? "their" : "its"} recipients aren't paid again before the next run checks the chain.`,
          error,
        );
      }
      inFlight.delete(hash);
      confirmedSinceSettle = true;
      await onTxConfirmed?.(hash);
      for (const c of plannedByHash.get(hash)?.change ?? []) ownChange.set(refOf(c), c);
      if (hash === replacementHash) {
        // The replacement spent the replaced TXs' inputs: they can never land now.
        replacing = [];
        replacementHash = undefined;
      }
    }
  };

  const refOf = (u: { txHash: string; outputIndex: number }) => `${u.txHash}#${u.outputIndex}`;

  /** One wait for the wallet's backend to see what was confirmed, before planning or resending. */
  const settleChain = async () => {
    if (confirmedSinceSettle && chainSettleMs > 0) await wait(chainSettleMs);
    confirmedSinceSettle = false;
  };
  const markSpent = (refs: readonly string[] | undefined) => {
    for (const ref of refs ?? []) spentByUs.add(ref);
  };

  const toUnresolved = (tx: PlannedTx, expiresAt: number, ttlSlot: number): UnresolvedPayoutTx => ({
    txHash: tx.txHash,
    inputs: tx.inputs.map(refOf),
    ttlSlot,
    recipients: tx.recipients.map(({ stakeKey, quantity }) => ({ stakeKey, quantity: Number(quantity) })),
    devFee: !!tx.devFee,
    expiresAt,
  });

  /** TXs closer than this to their TTL aren't sent: the rest of the chain is replanned instead. */
  const TTL_MARGIN_MS = 2 * 60 * 1000;

  /**
   * Sends signed TXs in order and confirms them. Returns how many were sent and, if one failed,
   * which (counted from 0 in `txs`) and why. `expired`: it stopped before a TX near its TTL (never
   * sent, so safe to replan). `replace`: TX k's first submit failed while the TXs before it were
   * unconfirmed, and there's no time left to send it again: it is replaced, not waited for.
   * `notSubmitted`: TX k certainly wasn't sent (the TXs before it are confirmed).
   */
  const submitChain = async (
    txs: readonly PlannedTx[],
    signed: readonly string[],
    batchCount: number,
    expiresAt: number,
    ttlSlot: number,
    mempoolBytes: number,
  ): Promise<{ sent: number; failedAt?: number; error?: unknown; expired?: boolean; replace?: number; notSubmitted?: number }> => {
    let pending: string[] = [];
    let retried = -1;
    let lastError: unknown;
    let sent = 0;
    const pendingBytes = () => pending.reduce((n, h) => n + (plannedByHash.get(h)?.size ?? 0), 0);
    for (let i = 0; i < signed.length; ) {
      const tx = txs[i];
      // Duplicate-pay guard: never send a TX that pays a stake key already paid.
      const repeat = tx.recipients.find((r) => paidStakeKeys.has(r.stakeKey));
      if (repeat) throw new StopPayout("INTERNAL", `Refusing to pay ${repeat.stakeKey} twice`);
      // No more unconfirmed bytes than a node's mempool holds: wait for the oldest first.
      while (pending.length && pendingBytes() + tx.size > mempoolBytes) {
        await confirmAll([pending[0]]);
        pending = pending.slice(1);
      }
      if (now() > expiresAt - TTL_MARGIN_MS) {
        // TX i's first submit may already have reached the node: replace it (its inputs are spent
        // by the next plan's first TX), so it can never land as well.
        if (retried === i) return { sent, replace: i, error: lastError };
        // Never attempted: safe to replan once the TXs before it are confirmed.
        await confirmAll(pending);
        return { sent, expired: true };
      }
      // with the signed bytes: after a reload, a TX that may still land can be sent again as is (#175)
      const entry = { ...toUnresolved(tx, expiresAt, ttlSlot), cbor: signed[i] };
      // Outside the submit's try: a throw here means the wallet wasn't called this time. On a
      // retry, TX i's first submit may still have reached the node, so it isn't "not sent".
      try {
        await onBeforeSubmit?.(entry);
      } catch (error) {
        if (retried === i) return { sent, failedAt: i, error };
        await confirmAll(pending);
        return { sent, notSubmitted: i, error };
      }
      try {
        await wallet.submitTx(signed[i]);
      } catch (error) {
        lastError = error;
        if (isNotSubmittedError(error)) {
          if (retried === i) return { sent, failedAt: i, error };
          await confirmAll(pending);
          return { sent, notSubmitted: i, error };
        }
        try {
          await confirmAll(pending);
        } catch (confirmError) {
          // TX k may still land: keep it so no later run pays its recipients again.
          unresolved.push(entry);
          throw confirmError;
        }
        if (pending.length && retried !== i) {
          // Its inputs (the previous TX's change) are on chain now; the wallet may accept it.
          pending = [];
          retried = i;
          await settleChain();
          continue;
        }
        return { sent, failedAt: i, error };
      }
      markSpent(entry.inputs);
      plannedByHash.set(tx.txHash, tx);
      await markSubmitted(entry, batchCount);
      pending.push(tx.txHash);
      sent += 1;
      i += 1;
    }
    await confirmAll(pending);
    return { sent };
  };

  /** Watches for a TX whose submit failed: true once it is in a block, false after `settleMs`. */
  const settle = async (txHash: string): Promise<boolean> => {
    const polls = Math.max(0, Math.ceil(settleMs / Math.max(1, settlePollMs)));
    for (let i = 0; ; i += 1) {
      if (await isTxOnChain(txHash)) return true;
      if (i >= polls) return false;
      await wait(settlePollMs);
    }
  };

  /**
   * Whether an expired unresolved TX is proven off chain by one of its inputs: unspent, spent by
   * another TX, or never created (an unconfirmed parent's change). `landed`: spent by this TX.
   * Entries from before inputs were kept are judged by their TTL alone.
   */
  const inputVerdict = async (u: UnresolvedPayoutTx): Promise<"off-chain" | "landed"> => {
    const ref = u.inputs?.[0];
    if (!ref) return "off-chain";
    let state;
    try {
      state = await getUtxoSpentState(ref);
    } catch (error) {
      throw new StopPayout(
        "CHAIN_ERROR",
        `Could not check whether ${u.txHash} can still land (input ${ref}: ${walletErrorInfo(error).message}). Nothing was sent; try again.`,
        error,
      );
    }
    return state.status === "spent" && state.by === u.txHash ? "landed" : "off-chain";
  };

  /** Records an unresolved TX that is in a block. */
  const recordLanded = async (u: UnresolvedPayoutTx) => {
    unresolved.splice(unresolved.indexOf(u), 1);
    markSpent(u.inputs);
    await markSubmitted(u, batchIndex + 1);
    await confirmAll([u.txHash]);
  };

  /**
   * Sends a TX that may still land again, as the very bytes signed earlier (#175): a chained TX
   * the wallet refused while its parent was unconfirmed, or one that dropped out of the mempool.
   * Only while its TTL hasn't passed and every input is unspent in a block. The same hash can land
   * only once, so this can't pay anyone twice. True once it is sent and confirmed; false (nothing
   * changed) when it can't be sent now, and the caller waits as before.
   */
  const resendSaved = async (u: UnresolvedPayoutTx, tip: number): Promise<boolean> => {
    // far enough from its TTL to be confirmed after the submit (as `submitChain` keeps it)
    if (!u.cbor || u.ttlSlot === undefined || u.ttlSlot - tip <= TTL_MARGIN_MS / 1000 || !u.inputs?.length || !u.recipients.length) return false;
    if (!sameAsThisList(u)) return false;
    // anyone (or the fee) it pays already paid by another TX: sending it would pay them twice
    if (u.recipients.some((r) => paidStakeKeys.has(r.stakeKey) || paidElsewhere(r.stakeKey, u.txHash))) return false;
    if (u.devFee && devFeePaid) return false;
    try {
      const states = await Promise.all(u.inputs.map((ref) => getUtxoSpentState(ref)));
      if (!states.every((state) => state.status === "unspent")) return false;
    } catch {
      return false;
    }
    const entry: UnresolvedPayoutTx = { ...u, recipients: u.recipients.map((r) => ({ ...r })) };
    try {
      await onBeforeSubmit?.(entry);
    } catch (error) {
      throw new StopPayout("NOT_SUBMITTED", `Transaction ${u.txHash} was not sent: ${walletErrorInfo(error).message}`, error);
    }
    try {
      await wallet.submitTx(u.cbor);
    } catch (error) {
      if (isNotSubmittedError(error)) {
        throw new StopPayout("NOT_SUBMITTED", `Transaction ${u.txHash} was not sent: ${walletErrorInfo(error).message}`, error);
      }
      // refused: it stays unresolved, and may still land until its TTL passes
      return false;
    }
    unresolved.splice(unresolved.indexOf(u), 1);
    markSpent(u.inputs);
    await markSubmitted(entry, batchIndex + 1);
    await confirmAll([u.txHash]);
    return true;
  };

  /**
   * A saved TX pays what this list asks for: every wallet in it is on the list with the same
   * amount, and the service fee it carries (output 0) is this payout's, to the same address. A
   * list changed since (wallets removed, an amount fixed, so a new fee) is planned afresh instead.
   */
  const sameAsThisList = (u: UnresolvedPayoutTx): boolean => {
    let tx: Transaction.Transaction;
    try {
      if (txHashOfCbor(u.cbor!) !== u.txHash) return false;
      tx = Transaction.fromCBORHex(u.cbor!);
    } catch {
      return false;
    }
    const payoutOf = new Map(recipients.map((r) => [r.stakeKey, r.payout]));
    if (u.recipients.some((r) => payoutOf.get(r.stakeKey) !== r.quantity)) return false;
    if (!u.devFee) return true;
    const fee = tx.body.outputs[0];
    if (!devFee || !fee) return false;
    try {
      return Address.toBech32(fee.address) === devFee.address && fee.assets.lovelace === BigInt(devFee.lovelace) && !Object.keys(fee.assets.multiAsset ?? {}).length;
    } catch {
      return false;
    }
  };

  /**
   * Settles earlier unresolved TXs before planning: records the ones that landed, drops the ones
   * past their TTL (and the grace) once the chain proves they're off it, and stops while any can
   * still land. Only a TX whose every recipient is already paid, and that carries no service fee,
   * is dropped without asking the chain.
   */
  const resolveEarlier = async () => {
    // Whatever the caller recorded under an unresolved TX's hash isn't proven paid: it is recorded
    // again only if the chain shows the TX. Stake keys the caller passes without a TX (no
    // `paidRecipients` entry, no row hash) are trusted as paid by another TX; `devFeePaid` too.
    for (const u of unresolved) unmark(u, { fee: false });
    batchIndex = txHashes.length;
    while (unresolved.length) {
      const u = unresolved[0];
      if (u.recipients.length && !u.devFee && u.recipients.every((r) => paidElsewhere(r.stakeKey, u.txHash))) {
        unresolved.shift();
        continue;
      }
      let landed: boolean;
      try {
        landed = await isTxOnChain(u.txHash);
      } catch (error) {
        throw new StopPayout(
          "CHAIN_ERROR",
          `Could not check whether ${u.txHash} reached the chain (${walletErrorInfo(error).message}). Nothing was sent; try again.`,
          error,
        );
      }
      if (landed) {
        if (!u.recipients.length) {
          // Who it paid isn't known (an entry restored without its recipients): replanning could
          // pay them twice, so stop until someone checks it.
          throw new StopPayout(
            "SUBMIT_FAILED",
            `Transaction ${u.txHash} reached the chain, but which recipients it paid isn't known. Nothing was sent; check it on an explorer before paying the rest.`,
          );
        }
        await recordLanded(u);
        continue;
      }
      let until: number;
      if (u.ttlSlot !== undefined) {
        let tip: number;
        try {
          tip = await getTipSlot();
        } catch (error) {
          throw new StopPayout("CHAIN_ERROR", `Could not read the chain tip to check ${u.txHash}: ${walletErrorInfo(error).message}. Nothing was sent; try again.`, error);
        }
        const left = u.ttlSlot - tip + Math.ceil(expiryGraceMs / 1000);
        until = now() + left * 1000;
        if (left < 0) {
          if ((await inputVerdict(u)) === "landed") await recordLanded(u);
          else unresolved.shift();
          continue;
        }
        if (await resendSaved(u, tip)) continue;
      } else {
        until = u.expiresAt + expiryGraceMs;
        if (now() > until) {
          if ((await inputVerdict(u)) === "landed") await recordLanded(u);
          else unresolved.shift();
          continue;
        }
      }
      throw new StopPayout(
        "SUBMIT_FAILED",
        `Transaction ${u.txHash} may still reach the chain until about ${timeOf(until)}. Sign all works again as soon as it confirms, or after that time at the latest, so its recipients aren't paid twice.`,
      );
    }
  };

  let sequential = false;
  /** Set when the user stopped signing after approving a prefix: thrown once that prefix is sent. */
  let declined: StopPayout | null = null;

  try {
    // Values that would make a loop below spin forever (a TTL inside the send margin re-plans at
    // once; a zero poll never advances the change wait).
    if (!(ttlSeconds * 1000 > TTL_MARGIN_MS)) throw new StopPayout("INVALID_INPUT", `ttlSeconds must be more than ${TTL_MARGIN_MS / 1000}`);
    if (changeWaitMs > 0 && !(changePollMs > 0)) throw new StopPayout("INVALID_INPUT", "changePollMs must be positive");
    await resolveEarlier();
    for (;;) {
      if (!unpaidCount()) return result();
      if (declined) throw declined;

      // Fresh wallet state and parameters for every plan.
      await settleChain();
      let utxos: PlannerUtxo[];
      let skippedUtxos = 0;
      let changeAddress: string;
      try {
        // The wallet's view can lag the chain: leave out what this run already spent, and wait
        // (bounded) for the change this run confirmed; past that, plan with it anyway.
        for (const ref of ownChange.keys()) if (spentByUs.has(ref)) ownChange.delete(ref);
        let read = cip30UtxosToPlannerUtxos(await wallet.getUtxos());
        for (let waited = 0; waited < changeWaitMs; waited += changePollMs) {
          const listed = new Set(read.utxos.map(refOf));
          if ([...ownChange.keys()].every((ref) => listed.has(ref))) break;
          await wait(changePollMs);
          read = cip30UtxosToPlannerUtxos(await wallet.getUtxos());
        }
        utxos = read.utxos.filter((u) => !spentByUs.has(refOf(u)));
        for (const [ref, u] of ownChange) if (!utxos.some((x) => refOf(x) === ref)) utxos.push(u);
        // A replaced TX's inputs are spent by the next TX, listed by the wallet yet or not.
        for (const r of replacing) {
          for (const input of r.inputs) if (!utxos.some((u) => refOf(u) === refOf(input))) utxos.push(input);
        }
        skippedUtxos = read.skipped.length;
        changeAddress = changeAddressToBech32(await wallet.getChangeAddress());
      } catch (error) {
        throw new StopPayout("WALLET_ERROR", `Could not read the wallet: ${walletErrorInfo(error).message}`, error);
      }

      let protocolParams;
      try {
        protocolParams = await getProtocolParams();
      } catch (error) {
        throw new StopPayout("CHAIN_ERROR", walletErrorInfo(error).message, error);
      }

      let tipSlot: number;
      try {
        tipSlot = await getTipSlot();
      } catch (error) {
        throw new StopPayout("CHAIN_ERROR", walletErrorInfo(error).message, error);
      }
      // TTL from the chain's own clock (1 slot = 1 s); the local clock only times the margin.
      const ttlSlot = tipSlot + ttlSeconds;
      const planNow = now();
      const expiresAt = planNow + ttlSeconds * 1000;
      let plan;
      try {
        plan = planPayout({
          utxos,
          changeAddress,
          protocolParams,
          recipients: planRecipients(),
          tokenUnit: tokenId,
          devFee: devFeePaid ? null : devFee,
          ttl: BigInt(ttlSlot),
          ...(replacing.length ? { requiredInputs: replacing.flatMap((r) => r.inputs) } : {}),
        });
      } catch (error) {
        if (error instanceof PayoutPlanError) {
          const note = skippedUtxos ? ` (${skippedUtxos} wallet UTxO${skippedUtxos === 1 ? "" : "s"} couldn't be read and weren't used)` : "";
          throw new StopPayout(error.code, `${error.message}${note}`, error);
        }
        throw error;
      }

      // While replacing, only TX 0 (which spends the replaced TXs' inputs) goes out: a later TX of
      // the new chain could pay their recipients too and still land if a replaced TX wins.
      const toSign = sequential || replacing.length ? plan.txs.slice(0, 1) : plan.txs;
      const batchCount = batchIndex + plan.txs.length;
      const recipientCount = toSign.reduce((n, t) => n + t.recipients.length, 0);
      onStatus?.({
        phase: "signing",
        title: "Waiting for your wallet",
        message:
          toSign.length > 1
            ? `Approve ${toSign.length} transactions (${recipientCount} recipients) in your wallet`
            : `Approve 1 transaction (${recipientCount} recipients) in your wallet`,
        batchSize: Math.max(...toSign.map((t) => t.recipients.length)),
        batchCount,
      });

      let signedResult;
      try {
        signedResult = await signPlannedTxs(wallet, toSign, { bulk: !sequential });
      } catch (error) {
        if (error instanceof PayoutSignError) throw new StopPayout("USER_DECLINED", error.message, error);
        throw error;
      }
      if (signedResult.method === "bulk") signing.bulkCalls += signedResult.calls;
      else signing.singleCalls += signedResult.calls;
      if (signedResult.signed.length) signing.maxTxsPerApproval = Math.max(signing.maxTxsPerApproval, signedResult.largestCall);

      const { signed, stoppedAt } = signedResult;
      if (stoppedAt?.reason === "declined") {
        // TXs 0..k-1 were approved before the stop: send them, then stop (no other prompt).
        declined = new StopPayout("USER_DECLINED", stoppedAt.wallet?.message ?? "Signing was declined", stoppedAt.wallet);
      } else if (stoppedAt && !sequential) {
        // The wallet won't sign the whole chain: one TX per signature from here on.
        sequential = true;
        signing.sequentialFallback = true;
      }
      if (!signed.length) {
        // CIP-103 refused even TX 0's batch: replan and try that TX alone with `signTx`.
        if (signedResult.method === "bulk") continue;
        const why = stoppedAt?.wallet?.message ?? "the wallet returned no signature for a required key";
        throw new StopPayout("SIGN_FAILED", `The wallet could not sign the transaction: ${why}`, stoppedAt?.wallet);
      }

      if (replacing.length) replacementHash = toSign[0].txHash;
      // A node's mempool holds about two blocks: never more unconfirmed bytes than that in flight.
      const mempoolBytes = protocolParams.maxBlockBodySize ? 2 * protocolParams.maxBlockBodySize : Number.POSITIVE_INFINITY;
      const sent = await submitChain(toSign, signed, batchCount, expiresAt, ttlSlot, mempoolBytes);
      // Near the TTL: what wasn't sent is replanned with a fresh one.
      if (sent.expired) continue;
      if (sent.notSubmitted !== undefined) {
        const tx = toSign[sent.notSubmitted];
        throw new StopPayout(
          "NOT_SUBMITTED",
          `Transaction ${tx.txHash} was not sent: ${walletErrorInfo(sent.error).message}`,
          sent.error,
        );
      }
      if (sent.replace !== undefined) {
        const tx = toSign[sent.replace];
        const entry = toUnresolved(tx, expiresAt, ttlSlot);
        let landed: boolean;
        try {
          // Its parent is confirmed now: had the node kept it, it is likely in a block too.
          landed = await isTxOnChain(tx.txHash);
        } catch (error) {
          unresolved.push(entry);
          throw new StopPayout(
            "CHAIN_ERROR",
            `Could not check whether ${tx.txHash} reached the chain (${walletErrorInfo(error).message}). Nothing was resent; check the transaction before continuing.`,
            sent.error,
          );
        }
        if (landed) {
          markSpent(entry.inputs);
          await markSubmitted(entry, batchCount);
          await confirmAll([tx.txHash]);
        } else {
          replacing.push({ entry, inputs: tx.inputs });
        }
        continue;
      }
      if (sent.failedAt !== undefined) {
        // A submit error doesn't prove the TX stayed off chain (a timeout after the node took it).
        // Replanning its recipients then could pay them twice, so first watch for it.
        const failed = toSign[sent.failedAt];
        // Kept as unresolved first, so no throw below can lose it; removed only once it landed. With
        // its signed bytes: a later run sends it again as is once its parent is in a block (#175).
        const entry = { ...toUnresolved(failed, expiresAt, ttlSlot), cbor: signed[sent.failedAt] };
        // A failed replacement doesn't free the TXs it replaced: unless it lands (confirmAll then
        // drops them), result() returns them as unresolved too.
        unresolved.push(entry);
        const message = walletErrorInfo(sent.error).message;
        onStatus?.({
          phase: "checking",
        title: "Checking the network",
          message: `Sending ${failed.txHash} failed (${message}); checking whether it reached the chain`,
          batchSize: failed.recipients.length,
          batchCount,
        });
        let landed: boolean;
        try {
          landed = await settle(failed.txHash);
        } catch (error) {
          throw new StopPayout(
            "SUBMIT_FAILED",
            `The wallet could not submit ${failed.txHash} (${message}), and checking whether it reached the chain failed (${walletErrorInfo(error).message}). Nothing was resent; check the transaction before continuing.`,
            sent.error,
          );
        }
        if (landed) {
          // It reached the chain after all: record it; the next round plans what is left.
          unresolved.splice(unresolved.indexOf(entry), 1);
          markSpent(entry.inputs);
          await markSubmitted(entry, batchCount);
          await confirmAll([failed.txHash]);
          continue;
        }
        // Not seen, but it can still land until its TTL: never replan its recipients before then.
        throw new StopPayout(
          "SUBMIT_FAILED",
          `The wallet could not submit ${failed.txHash} (${message}), and it hasn't reached the chain yet. Nothing was resent. It may still land until about ${timeOf(expiresAt + expiryGraceMs)}; continue after that, so its recipients aren't paid twice.`,
          sent.error,
        );
      }
    }
  } catch (error) {
    keepInFlightAsUnresolved();
    if (error instanceof StopPayout) return result(error);
    return result(new StopPayout("INTERNAL", walletErrorInfo(error).message, error));
  }
};
