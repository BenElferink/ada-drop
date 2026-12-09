import * as Address from "@evolution-sdk/evolution/Address";
import { MIN_LOVELACES_PER_WALLET } from "@/constants/common";
import type { PayoutRecipient, StakeKey } from "@/@types";
import { cip30UtxosToPlannerUtxos } from "./cip30Utxos";
import { planPayout } from "./planPayout";
import { PayoutPlanError, type PlannedTx, type PlannerUtxo } from "./planTypes";
import { fetchIsTxOnChain, fetchProtocolParams, fetchTipSlot } from "./protocolParams";
import { sleep } from "@/functions/sleep";
import { PayoutSignError, signPlannedTxs, walletErrorInfo } from "./signPlannedTxs";
import type {
  PaidRecipient,
  PayoutErrorCode,
  RunBatchedPayoutParams,
  RunBatchedPayoutResult,
  SigningStats,
  UnresolvedPayoutTx,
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
 *   first (recorded if it landed, dropped once expired).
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
    onStatus,
    devFee = null,
    getProtocolParams = fetchProtocolParams,
    getTipSlot = fetchTipSlot,
    ttlSeconds = DEFAULT_TTL_SECONDS,
    now = Date.now,
    isTxOnChain = fetchIsTxOnChain,
    settleMs = 90_000,
    settlePollMs = 10_000,
    wait = sleep,
    expiryGraceMs = DEFAULT_EXPIRY_GRACE_MS,
  } = params;
  const unresolved: UnresolvedPayoutTx[] = (params.unresolvedTxs ?? []).map((u) => ({ ...u, recipients: [...u.recipients] }));

  let recipients = initialRecipients.map((r) => ({ ...r }));
  const paidStakeKeys = params.paidStakeKeys
    ? new Set(params.paidStakeKeys)
    : new Set<StakeKey>();
  const paidRecipients: PaidRecipient[] = [...(params.paidRecipients || [])];
  const txHashes: string[] = [...new Set(paidRecipients.map((r) => r.txHash))];
  let devFeePaid = !!params.devFeePaid;
  const signing: SigningStats = { bulkCalls: 0, singleCalls: 0, sequentialFallback: false, maxTxsPerApproval: 0 };
  let batchIndex = txHashes.length;
  /** Inputs of TXs this run sent: never planned again, even while the wallet still lists them. */
  const spentByUs = new Set<string>();

  /** Unpaid rows, counting a stake key as paid when any of its rows is (as the planner does). */
  const unpaidCount = () => {
    const paid = new Set(paidStakeKeys);
    for (const r of recipients) if (r.txHash) paid.add(r.stakeKey);
    return getUnpaidRecipients(recipients, tokenId, paid).length;
  };

  const result = (stop?: StopPayout): RunBatchedPayoutResult => {
    const stillUnpaid = unpaidCount();
    return {
      ended: stillUnpaid === 0,
      txHashes,
      recipients,
      paidRecipients,
      paidStakeKeys,
      devFeePaid,
      signing: { ...signing },
      unresolvedTxs: unresolved.map((u) => ({ ...u, recipients: [...u.recipients] })),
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

  /** Records a submitted TX: duplicate-pay state, then `onBatchSubmitted` (the DB write). */
  const markSubmitted = async (
    tx: { txHash: string; recipients: readonly { stakeKey: StakeKey; quantity: bigint | number }[]; devFee: unknown },
    batchCount: number,
  ) => {
    const { txHash } = tx;
    const batchPaid: PaidRecipient[] = [];
    for (const { stakeKey, quantity } of tx.recipients) {
      paidStakeKeys.add(stakeKey);
      const entry = { stakeKey, txHash, quantity: Number(quantity) };
      paidRecipients.push(entry);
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

  const confirmAll = async (hashes: string[]) => {
    for (const hash of hashes) {
      try {
        await confirmTx(hash);
      } catch (error) {
        throw new StopPayout("CHAIN_ERROR", `Transaction ${hash} was sent but not confirmed: ${walletErrorInfo(error).message}`, error);
      }
    }
  };

  const refOf = (u: { txHash: string; outputIndex: number }) => `${u.txHash}#${u.outputIndex}`;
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
   * sent, so safe to replan).
   */
  const submitChain = async (
    txs: readonly PlannedTx[],
    signed: readonly string[],
    batchCount: number,
    expiresAt: number,
    ttlSlot: number,
  ): Promise<{ sent: number; failedAt?: number; error?: unknown; expired?: boolean }> => {
    let pending: string[] = [];
    let retried = -1;
    let lastError: unknown;
    let sent = 0;
    for (let i = 0; i < signed.length; ) {
      const tx = txs[i];
      // Duplicate-pay guard: never send a TX that pays a stake key already paid.
      const repeat = tx.recipients.find((r) => paidStakeKeys.has(r.stakeKey));
      if (repeat) throw new StopPayout("INTERNAL", `Refusing to pay ${repeat.stakeKey} twice`);
      if (now() > expiresAt - TTL_MARGIN_MS) {
        // TX i's first submit may already have reached the node: settle it like any failed submit.
        if (retried === i) return { sent, failedAt: i, error: lastError };
        // Never attempted: safe to replan once the TXs before it are confirmed.
        await confirmAll(pending);
        return { sent, expired: true };
      }
      try {
        await wallet.submitTx(signed[i]);
      } catch (error) {
        lastError = error;
        try {
          await confirmAll(pending);
        } catch (confirmError) {
          // TX k may still land: keep it so no later run pays its recipients again.
          unresolved.push(toUnresolved(tx, expiresAt, ttlSlot));
          throw confirmError;
        }
        if (pending.length && retried !== i) {
          // Its inputs (the previous TX's change) are on chain now; the wallet may accept it.
          pending = [];
          retried = i;
          continue;
        }
        return { sent, failedAt: i, error };
      }
      markSpent(tx.inputs.map(refOf));
      await markSubmitted(tx, batchCount);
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
   * Settles earlier unresolved TXs before planning: records the ones that landed, drops the ones
   * past their TTL (and the grace), and stops while any can still land.
   */
  const resolveEarlier = async () => {
    while (unresolved.length) {
      const u = unresolved[0];
      if (u.recipients.every((r) => paidStakeKeys.has(r.stakeKey))) {
        unresolved.shift();
        continue;
      }
      let landed: boolean;
      try {
        landed = await isTxOnChain(u.txHash);
      } catch (error) {
        throw new StopPayout(
          "SUBMIT_FAILED",
          `Could not check whether ${u.txHash} reached the chain (${walletErrorInfo(error).message}). Nothing was sent; try again.`,
          error,
        );
      }
      if (landed) {
        unresolved.shift();
        markSpent(u.inputs);
        await markSubmitted(u, batchIndex + 1);
        await confirmAll([u.txHash]);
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
        if (left < 0) {
          unresolved.shift();
          continue;
        }
        until = now() + left * 1000;
      } else {
        if (now() > u.expiresAt + expiryGraceMs) {
          unresolved.shift();
          continue;
        }
        until = u.expiresAt + expiryGraceMs;
      }
      throw new StopPayout(
        "SUBMIT_FAILED",
        `Transaction ${u.txHash} may still reach the chain until about ${timeOf(until)}. Continue after that, so its recipients aren't paid twice.`,
      );
    }
  };

  let sequential = false;

  try {
    await resolveEarlier();
    for (;;) {
      if (!unpaidCount()) return result();

      // Fresh wallet state and parameters for every plan.
      let utxos: PlannerUtxo[];
      let skippedUtxos = 0;
      let changeAddress: string;
      try {
        const read = cip30UtxosToPlannerUtxos(await wallet.getUtxos());
        // The wallet's view can lag the chain: leave out what this run already spent.
        utxos = read.utxos.filter((u) => !spentByUs.has(refOf(u)));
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
        });
      } catch (error) {
        if (error instanceof PayoutPlanError) {
          const note = skippedUtxos ? ` (${skippedUtxos} wallet UTxO${skippedUtxos === 1 ? "" : "s"} couldn't be read and weren't used)` : "";
          throw new StopPayout(error.code, `${error.message}${note}`, error);
        }
        throw error;
      }

      const toSign = sequential ? plan.txs.slice(0, 1) : plan.txs;
      const batchCount = batchIndex + plan.txs.length;
      const recipientCount = toSign.reduce((n, t) => n + t.recipients.length, 0);
      onStatus?.({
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
        signedResult = await signPlannedTxs(wallet, toSign, {
          bulk: !sequential,
          networkId: changeAddress.startsWith("addr1") ? 1 : 0,
        });
      } catch (error) {
        if (error instanceof PayoutSignError) throw new StopPayout("USER_DECLINED", error.message, error);
        throw error;
      }
      if (signedResult.method === "bulk") signing.bulkCalls += signedResult.calls;
      else signing.singleCalls += signedResult.calls;
      if (signedResult.method === "bulk" && signedResult.signed.length) {
        signing.maxTxsPerApproval = Math.max(signing.maxTxsPerApproval, signedResult.signed.length);
      } else if (signedResult.signed.length) {
        signing.maxTxsPerApproval = Math.max(signing.maxTxsPerApproval, 1);
      }

      const { signed, stoppedAt } = signedResult;
      if (stoppedAt && !sequential) {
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

      const sent = await submitChain(toSign, signed, batchCount, expiresAt, ttlSlot);
      // Near the TTL: what wasn't sent is replanned with a fresh one.
      if (sent.expired) continue;
      if (sent.failedAt !== undefined) {
        // A submit error doesn't prove the TX stayed off chain (a timeout after the node took it).
        // Replanning its recipients then could pay them twice, so first watch for it.
        const failed = toSign[sent.failedAt];
        // Kept as unresolved first, so no throw below can lose it; removed only once it landed.
        const entry = toUnresolved(failed, expiresAt, ttlSlot);
        unresolved.push(entry);
        const message = walletErrorInfo(sent.error).message;
        onStatus?.({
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
          await markSubmitted(failed, batchCount);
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
    if (error instanceof StopPayout) return result(error);
    return result(new StopPayout("INTERNAL", walletErrorInfo(error).message, error));
  }
};
