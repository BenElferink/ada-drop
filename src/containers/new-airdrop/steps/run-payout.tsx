import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  useConnectedWalletKey,
  useCip30Api,
} from "@/containers/connect-wallet/weld";
import { useConnectedWallet } from "@/hooks";
import { StatusType } from "@/@types/status";
import {
  previewPayout,
  runBatchedPayout,
  withBulkSigning,
  type PayoutPlan,
  type PayoutWallet,
  type SigningStats,
} from "@/functions/payout";
import {
  completeAirdropRecord,
  recordAirdropTx,
} from "@/functions/recordAirdropTx";
import { newAirdropId } from "@/functions/airdropWriteProof";
import {
  isTokenRefusal,
  NO_SIGN_DATA_NOTE,
  NO_TOKEN_NOTE,
  PROOF_REFUSED_NOTE,
  refuseWalletProof,
  walletHasNoSignData,
  walletProofRefusal,
  walletProofState,
  walletWriteToken,
} from "@/containers/connect-wallet/write-token";
import { deepClone } from "@/functions/deepClone";
import { describePayoutError } from "../helpers/payout-errors";
import { CLOSED_ELSEWHERE_MESSAGE, createPayoutSession, type PayoutSession } from "../helpers/payout-session";
import { isPayoutRunLocked, withPayoutRunLock } from "../helpers/payout-lock";
import { markPayoutRunning } from "../helpers/payout-running";
import { isExpiredUnresolved, payoutStoreKey, type PaidBatch } from "../helpers/payout-store";
import { observePayoutWallet, walletSignsFor } from "../helpers/payout-wallet";
import {
  countOnList,
  formatPayoutAmount,
  isUnderMin,
  onListOnly,
  payoutTotals,
  receiptRows,
  sortPayoutRows,
  statusAfterReceipt,
  walletsLabel as walletsLabelOf,
  withRoundUp,
} from "../helpers/payout-display";

const RECEIPT_ERROR_TITLE = "Error downloading receipt";
import { initialTxProgress, isSent, sentTxs, txProgressReducer } from "../helpers/tx-progress";
import { verifyMinRequiredAda } from "../helpers/verify-min-required-ada";
import { verifyMinRequiredBalance } from "../helpers/verify-min-required-balance";
import {
  ADA,
  MIN_ADA_PER_WALLET,
  MIN_LOVELACES_PER_WALLET,
  WALLETS,
} from "@/constants";
import { AirdropMethodType } from "@/@types";
import type {
  AirdropMethodCode,
  AirdropSettings,
  FormRef,
  PayoutRecipient,
} from "@/@types";
import {
  formatTokenAmountFromChain,
  formatTokenAmountToChain,
  getTokenName,
  prettyNumber,
  truncateStringInMiddle,
  txConfirmation,
} from "@/functions";
import {
  Badge,
  Button,
  Callout,
  IconButton,
  Spinner,
  TD,
  TH,
  THead,
  TR,
  Table,
  type Tone,
} from "@/ui";
import { StepHeading } from "../components";
import { FooterAction, Summary, SummaryPanel } from "../summary-panel";
import {
  ConfirmPopup,
  DownloadIcon,
  PayoutPlanView,
  PlusIcon,
  RowStatus,
  SendIcon,
  StatusNote,
} from "../run-ui";

type Data = AirdropSettings;

const METHOD_CODES: Record<AirdropMethodType, AirdropMethodCode | null> = {
  [AirdropMethodType.EMPTY]: null,
  [AirdropMethodType.Holders]: "holders",
  [AirdropMethodType.PoolDelegators]: "delegators",
  [AirdropMethodType.DrepDelegators]: "delegators",
  [AirdropMethodType.CustomList]: "custom",
};

/** Rows marked paid from what an earlier run (or page load) sent. */
const withPaid = (
  rows: PayoutRecipient[],
  paid: readonly { stakeKey: string; txHash: string }[],
): PayoutRecipient[] => {
  const hashOf = new Map(paid.map((p) => [p.stakeKey, p.txHash]));
  return rows.map((r) =>
    !r.txHash && hashOf.has(r.stakeKey) ? { ...r, txHash: hashOf.get(r.stakeKey) } : r,
  );
};

const timeOf = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

interface RunPayoutProps {
  defaultData: Data;
  payoutRecipients: PayoutRecipient[];
}

export const RunPayout = forwardRef<FormRef<Data>, RunPayoutProps>(
  ({ defaultData, payoutRecipients }, ref) => {
    const cip30Api = useCip30Api();
    const walletKey = useConnectedWalletKey();
    const { stakeKey, lovelaces, tokens } = useConnectedWallet();

    const [status, setStatus] = useState<{
      type: StatusType;
      title: string;
      message: string;
      /** Set by the preflight checks: cleared once they pass, never decided by the title text (#182). */
      preflight?: boolean;
    }>({
      type: StatusType.Info,
      title: "",
      message: "",
    });
    const [allowPreFlightChecks, setAllowPreFlightChecks] = useState(true);
    const [ranPreFlightChecks, setRanPreFlightChecks] = useState(false);
    const [started, setStarted] = useState(false);
    const [ended, setEnded] = useState(false);
    /** A run was started on this page (the list is final from then on, #158). */
    const [ranOnce, setRanOnce] = useState(false);
    /** The history writes after a stopped run: Sign all waits for them. */
    const [recording, setRecording] = useState(false);

    const [processedRecipients, setProcessedRecipients] = useState(
      deepClone(payoutRecipients),
    );
    const devFee = useMemo(
      () =>
        formatTokenAmountToChain(
          Math.max(MIN_ADA_PER_WALLET, payoutRecipients.length * 0.5),
          ADA["DECIMALS"],
        ),
      [payoutRecipients],
    );
    const devFeeParams = useMemo(
      () => ({
        address: WALLETS["ADDRESSES"]["DEV"],
        stakeKey: WALLETS["STAKE_KEYS"]["DEV"],
        lovelace: devFee,
      }),
      [devFee],
    );

    /**
     * What was paid, and what may still land, for this token and list: kept in this browser so a
     * reload resumes the payout instead of paying anyone twice (#147). Not keyed by the wallet, so
     * switching account can't hide it; the wallet that paid is kept inside.
     */
    const storeKey = useMemo(
      () => payoutStoreKey(defaultData.tokenId, payoutRecipients),
      [defaultData.tokenId, payoutRecipients],
    );
    const [session, setSession] = useState<PayoutSession | null>(null);
    /** The restored payout had already sent the service fee (shown as paid earlier, #158). */
    const [devFeePaidAtOpen, setDevFeePaidAtOpen] = useState(false);
    const devFeePaid = !!session?.devFeePaid;
    /** This payout's TXs came from another wallet: only that wallet may continue it. */
    const otherPayer =
      session?.payer && stakeKey && session.payer !== stakeKey ? session.payer : null;
    /** An earlier TX this page can't read may still land until then. */
    const blockedUntil = session?.isBlocked() ? session.blockedUntil : 0;
    /** Server-side airdrop record for this run — created with the first paid batch. */
    const airdropIdRef = useRef<string | null>(null);
    /** Airdrop ids of other payers' batches (before a takeover), one per payer, so a payout isn't split. */
    const otherAirdropIdsRef = useRef(new Map<string, string>());
    /** Batch recordings run one after another, in the background of the payout. */
    const recordingRef = useRef<Promise<void>>(Promise.resolve());
    /** Batches the server couldn't record yet; retried when the payout stops. */
    const unrecordedRef = useRef<PaidBatch[]>([]);
    const startedRef = useRef(false);

    const openSession = useCallback(
      async (key: string, isCurrent: () => boolean = () => true) => {
        // another run of this token (a closed modal's, another tab's) is still writing its record:
        // nothing is taken from it until it ends (#155)
        const runLockHeld = await isPayoutRunLocked(defaultData.tokenId);
        if (!isCurrent() || startedRef.current) return;
        const next = createPayoutSession({
          key,
          tokenId: defaultData.tokenId,
          recipients: payoutRecipients,
          devFeeAddress: WALLETS["ADDRESSES"]["DEV"],
          runLockHeld,
        });
        airdropIdRef.current = next.airdropId;
        otherAirdropIdsRef.current.clear();
        unrecordedRef.current = [...next.unrecorded];
        setSession(next);
        setDevFeePaidAtOpen(next.devFeePaid);
        // a run already started: the wallets it rounded up are paid the same after a reload (#176)
        setProcessedRecipients((prev) =>
          withPaid(withRoundUp(prev, next.roundedUp, defaultData.tokenId), next.paid),
        );
      },
      [payoutRecipients, defaultData.tokenId],
    );

    useEffect(() => {
      let current = true;
      if (!startedRef.current) void openSession(storeKey, () => current);
      return () => {
        current = false;
      };
    }, [storeKey, openSession]);

    /** The plan shown before signing, from the same inputs the payout signs with. */
    const [preview, setPreview] = useState<{
      plan: PayoutPlan | null;
      bulkSigning: boolean;
      /** The plan covers only what is left: earlier TXs already paid some wallets. */
      partial: boolean;
    } | null>(null);
    const [previewError, setPreviewError] = useState<{ title: string; message: string } | null>(null);
    const [planning, setPlanning] = useState(false);
    const [txProgress, dispatchTx] = useReducer(txProgressReducer, undefined, initialTxProgress);
    const [signingStats, setSigningStats] = useState<SigningStats | null>(null);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const [confirmTakeOver, setConfirmTakeOver] = useState(false);
    const [confirmRepeat, setConfirmRepeat] = useState(false);
    /** Re-render after the session changes in place (another wallet took over). */
    const [, setSessionTick] = useState(0);

    /** Bumped when the wallet's CIP-103 answer came after the plan was made: plan again with it (#174). */
    const [bulkAnswerTick, setBulkAnswerTick] = useState(0);
    /**
     * The connected wallet with CIP-103 bulk signing when it offers it (#146). Asked again on every
     * use (the preview, Sign all): `withBulkSigning` keeps settled answers per API object and
     * account (#158), never a timeout, so a slow first answer doesn't pin the page to one prompt
     * per TX (#174).
     */
    const getPayoutWallet = useCallback((): Promise<PayoutWallet> | null => {
      if (!cip30Api || !stakeKey) return null;
      return withBulkSigning(cip30Api as unknown as PayoutWallet, walletKey, {
        account: stakeKey,
        onLateAnswer: () => setBulkAnswerTick((n) => n + 1),
      });
    }, [cip30Api, walletKey, stakeKey]);

    const ticker = useMemo(
      () =>
        defaultData.tokenName.ticker ||
        defaultData.tokenName.display ||
        defaultData.tokenName.onChain,
      [defaultData],
    );
    const tokenInfo = useMemo(
      () => ({ ticker, decimals: defaultData.tokenAmount.decimals }),
      [ticker, defaultData],
    );

    useImperativeHandle(ref, () => ({
      getData: () => defaultData,
      validate: () => {
        // the run ended (every wallet paid), also with an error after it: Finish works (M3, #158)
        if (ended) return Promise.resolve(true);
        let isOk = status.type !== StatusType.Error;

        if (isOk && !started && !ended) {
          isOk = false;
          setStatus({
            type: StatusType.Warning,
            title: "",
            message: 'Payout not started, please click "Sign all"',
          });
        }
        if (isOk && !ended) {
          isOk = false;
          setStatus({
            type: StatusType.Warning,
            title: "",
            message: "Payout is still running, please wait until it ends",
          });
        }

        return Promise.resolve(isOk);
      },
    }));

    useEffect(() => {
      if (allowPreFlightChecks) {
        setStatus((prev) =>
          !prev.title && !prev.message
            ? {
                type: StatusType.Info,
                preflight: true,
                title: "Preflight checks",
                message: "Verifying final output vs. your wallet balance",
              }
            : prev,
        );

        // connected: Weld reads the balance on connect, so 0 means an empty wallet, not "loading"
        if (stakeKey) {
          const timer = setTimeout(() => {
            if (startedRef.current) return;
            // a resumed payout: only what is left has to be covered
            const unpaid = processedRecipients.filter(({ txHash }) => !txHash);
            const { isError: balanceErr, missingBalance } =
              verifyMinRequiredBalance(
                unpaid,
                tokens,
                defaultData.tokenId,
              );

            // not enough funds to airdrop
            if (balanceErr) {
              setStatus({
                type: StatusType.Error,
                preflight: true,
                title: "Insufficient airdrop funds",
                message: `Please acquire another ${prettyNumber(
                  formatTokenAmountFromChain(
                    missingBalance,
                    defaultData.tokenAmount.decimals,
                  ),
                )} ${getTokenName(defaultData.tokenName)} and try again`,
              });
            } else {
              const isLovelace = defaultData.tokenId === "lovelace";
              const devFeeAda = devFeePaid
                ? 0
                : formatTokenAmountFromChain(devFee, ADA["DECIMALS"]);

              const {
                isError: adaErr,
                neededAda,
                ownedAda,
                missingAda,
              } = verifyMinRequiredAda(
                unpaid,
                lovelaces,
                isLovelace,
              );

              // not enough ada for cardano + fees
              if (adaErr) {
                setStatus({
                  type: StatusType.Error,
                  preflight: true,
                  title: "Insufficient ADA for Cardano",
                  message: `Please acquire another ${ADA["SYMBOL"]}${prettyNumber(missingAda + devFeeAda)} and try again`,
                });
              }
              // not enough ada for fees
              else if (neededAda + devFeeAda > ownedAda) {
                setStatus({
                  type: StatusType.Error,
                  preflight: true,
                  title: "Insufficient ADA for fees",
                  message: `Please acquire another ${ADA["SYMBOL"]}${prettyNumber(neededAda + devFeeAda - ownedAda)} and try again`,
                });
              } else {
                const hasRecipientsWithLessThanMinimumLovelaces =
                  defaultData.tokenId === "lovelace" &&
                  unpaid.some(
                    (recipient) => recipient.payout < MIN_LOVELACES_PER_WALLET,
                  );

                if (hasRecipientsWithLessThanMinimumLovelaces) {
                  setStatus({
                    type: StatusType.Warning,
                    preflight: true,
                    title: "Insufficient recipients",
                    message: `Some wallets have less than ${ADA["SYMBOL"]}${MIN_ADA_PER_WALLET} assigned to them, please check the list below or they will be excluded from the airdrop`,
                  });
                } else {
                  setStatus((prev) =>
                    prev.preflight
                      ? {
                          type: StatusType.Info,
                          title: "",
                          message: "",
                        }
                      : prev,
                  );
                }
              }
            }

            setRanPreFlightChecks(true);
          }, 1000);
          // a newer check (or Sign all) replaces this one: it can't overwrite a run's status
          return () => clearTimeout(timer);
        }
      }
    }, [
      allowPreFlightChecks,
      stakeKey,
      lovelaces,
      tokens,
      devFee,
      devFeePaid,
      processedRecipients,
      defaultData,
    ]);

    // The plan preview: after the preflight checks, and again when the list changes, including
    // after a run stopped part way (the rest is planned again).
    // A failed preflight check blocks it; an error from a run that stopped doesn't.
    const blockedByPreflight = status.type === StatusType.Error && allowPreFlightChecks;
    const previewSeq = useRef(0);
    useEffect(() => {
      if (!ranPreFlightChecks || blockedByPreflight || started || ended || !session) return;
      const walletPromise = getPayoutWallet();
      if (!walletPromise) return;
      const seq = ++previewSeq.current;
      setPlanning(true);
      setPreviewError(null);
      void (async () => {
        const params = session.runParams();
        // Wallets in a TX that may still land are checked when the payout starts, not planned now;
        // one past its TTL can't land, and the payout plans its wallets again (as runBatchedPayout does).
        const live = session.unresolvedTxs.filter((u) => !isExpiredUnresolved(u));
        const pending = live.flatMap((u) => u.recipients.map((r) => r.stakeKey));
        // let the "Planning" state paint before the (synchronous) planner runs
        await new Promise((resolve) => setTimeout(resolve, 0));
        const result = await previewPayout({
          wallet: await walletPromise,
          recipients: processedRecipients,
          tokenId: defaultData.tokenId,
          paidStakeKeys: new Set([...(params.paidStakeKeys ?? []), ...pending]),
          paidRecipients: params.paidRecipients,
          devFeePaid: params.devFeePaid || live.some((u) => u.devFee),
          devFee: devFeeParams,
        });
        if (seq !== previewSeq.current) return;
        setPlanning(false);
        if (result.plan) {
          // saved progress of an earlier list can name wallets that left it: counted on this list only
          const sentBefore = sentTxs(onListOnly(params.paidRecipients ?? [], processedRecipients));
          setPreview({ plan: result.plan, bulkSigning: result.bulkSigning, partial: !!sentBefore.length });
          dispatchTx({
            type: "plan",
            sentBefore,
            txs: result.plan.txs.map((t) => ({ recipients: t.recipients.length, fee: t.fee })),
          });
        } else if (result.errorCode === "NOTHING_TO_PAY") {
          // everything is paid (or waits on a TX that may still land): Sign all settles it
          setPreview({ plan: null, bulkSigning: true, partial: true });
        } else {
          setPreview(null);
          setPreviewError(describePayoutError(result, tokenInfo));
        }
      })();
    }, [
      ranPreFlightChecks,
      blockedByPreflight,
      started,
      ended,
      session,
      getPayoutWallet,
      bulkAnswerTick,
      stakeKey,
      processedRecipients,
      defaultData,
      devFeeParams,
      tokenInfo,
    ]);

    // The server verifies each tx on-chain before storing it (#54), with its creator's write token,
    // signed when that wallet connected (#135). The airdrop is created with its first verified tx.
    const recordBatch = useCallback(
      async (batch: PaidBatch, timeoutMs?: number) => {
        const { txHash, recipients } = batch;
        // a retried batch goes in the record of the wallet that paid it, not this one's (#155)
        const creator = batch.creator ?? stakeKey;
        const own = creator === stakeKey;
        let airdropId = batch.airdropId ?? (own ? airdropIdRef.current : null);
        // A payout to the creator's own wallet can't be told apart from change, so it isn't claimed.
        const claimed = recipients.filter((r) => r.stakeKey !== creator);
        if (!claimed.length) return;

        if (!airdropId) {
          airdropId = (!own && creator ? otherAirdropIdsRef.current.get(creator) : null) ?? newAirdropId();
          if (own) {
            airdropIdRef.current = airdropId;
            session?.setAirdropId(airdropId);
          } else if (creator) otherAirdropIdsRef.current.set(creator, airdropId);
        }
        const method = batch.method ?? METHOD_CODES[defaultData.airdropMethod] ?? null;
        // only its creator's token, and only while that wallet's is live in this browser
        const writeToken = creator ? walletWriteToken(creator) : null;
        try {
          if (!writeToken) throw new Error("No write token for this wallet: kept until it connects again");
          await recordAirdropTx({ id: airdropId, tokenId: defaultData.tokenId, method }, txHash, claimed, {
            timeoutMs,
            writeToken,
          });
          console.log("Airdrop tx recorded", airdropId, txHash);
        } catch (error) {
          console.error("Error recording airdrop tx:", txHash, error);
          // a refused token is forgotten: kept until that wallet connects and signs again (#177)
          if (creator && writeToken && isTokenRefusal(error)) refuseWalletProof(creator, writeToken, error.message);
          unrecordedRef.current.push({ txHash, recipients, airdropId, creator, method });
          session?.setUnrecorded(unrecordedRef.current);
        }
      },
      [defaultData, stakeKey, session],
    );

    const queueRecordBatch = useCallback(
      (batch: PaidBatch) => {
        recordingRef.current = recordingRef.current.then(() =>
          recordBatch(batch),
        );
      },
      [recordBatch],
    );

    /** Waits for queued recordings, retries failed ones once, then optionally completes the airdrop. */
    const finishRecording = useCallback(
      async (complete: boolean): Promise<number> => {
        setStatus((prev) =>
          prev.message
            ? prev
            : {
                type: StatusType.Info,
                title: "",
                message: "Saving airdrop history...",
              },
        );
        await recordingRef.current;

        for (const batch of unrecordedRef.current.splice(0)) {
          await recordBatch(batch, 2 * 60_000);
        }
        session?.setUnrecorded(unrecordedRef.current);

        const writeToken = stakeKey ? walletWriteToken(stakeKey) : null;
        if (
          complete &&
          airdropIdRef.current &&
          writeToken &&
          !unrecordedRef.current.length
        ) {
          await completeAirdropRecord(airdropIdRef.current, { writeToken }).catch((error) => {
            console.error("Error completing airdrop record:", error);
            if (stakeKey && isTokenRefusal(error)) refuseWalletProof(stakeKey, writeToken, error.message);
          });
        }

        return unrecordedRef.current.length;
      },
      [recordBatch, session, stakeKey],
    );

    const runLocked = useCallback(async (
      walletPromise: Promise<PayoutWallet>,
      session: PayoutSession,
      recipients: PayoutRecipient[],
    ): Promise<void> => {
      setProcessedRecipients(recipients);
      setStatus({
        type: StatusType.Info,
        title: "Planning",
        message: "Reading your wallet and planning the transactions…",
      });
      // let that paint before the (synchronous) planner runs
      await new Promise((resolve) => setTimeout(resolve, 0));

      const wallet = observePayoutWallet(await walletPromise, {
        onSignRequest: (count, bulk) => dispatchTx({ type: "sign-request", count, bulk }),
        onSigned: (count) => dispatchTx({ type: "signed", count }),
        onSubmit: session.onSubmit,
      });

      const result = await runBatchedPayout({
        wallet,
        recipients,
        tokenId: defaultData.tokenId,
        ...session.runParams(),
        devFee: devFeeParams,
        // each TX is saved in the run's own (stake-key) form before its submit (#156, #158)
        onBeforeSubmit: session.onBeforeSubmit,
        confirmTx: async (txHash) => {
          dispatchTx({ type: "confirming", txHash });
          setStatus({
            type: StatusType.Info,
            title: "Awaiting network confirmation",
            message: txHash,
          });
          await txConfirmation(txHash);
          dispatchTx({ type: "confirmed", txHash });
        },
        onStatus: ({ phase, title, message, batchCount }) => {
          setStatus({ type: StatusType.Info, title, message });
          // a new signing round (the first, or a replan after a refused chain)
          if (phase === "signing") dispatchTx({ type: "round", batchCount });
        },
        // a sent TX counts as paid in the saved payout only once it is in a block (#175)
        onTxConfirmed: session.onTxConfirmed,
        onBatchSubmitted: async (info) => {
          session.onBatchSubmitted(info);
          setProcessedRecipients((prev) => withPaid(prev, info.allPaidRecipients));
          queueRecordBatch({ txHash: info.txHash, recipients: info.batchRecipients });
          dispatchTx({
            type: "submitted",
            index: info.batchIndex,
            txHash: info.txHash,
            recipients: info.batchRecipients.length,
          });
        },
      });

      session.applyResult(result);
      dispatchTx({ type: "stopped" });
      setSigningStats(result.signing);
      setProcessedRecipients(result.recipients);

      if (result.error) {
        const stillUnpaid = result.recipients.filter(
          (r) => !r.txHash && !isUnderMin(r, defaultData.tokenId),
        ).length;
        // wallets on this list only, and not those in a TX that may not have landed
        const paidSoFar = result.recipients.filter((r) => !!r.txHash).length;
        // the footer says how to continue
        const partialNote = paidSoFar
          ? stillUnpaid
            ? ` (${paidSoFar} recipients paid, ${stillUnpaid} remaining)`
            : ` (${paidSoFar} recipients paid — progress saved)`
          : "";
        const { title, message } = describePayoutError(
          { error: result.error, errorCode: result.errorCode, errorCause: result.errorCause },
          tokenInfo,
        );

        setStatus({
          type: StatusType.Error,
          title,
          message: `${message}${partialNote}`,
        });

        // Sign all waits for the history writes, so a second run can't start a second record
        setRecording(true);
        await finishRecording(!!result.ended);
        setRecording(false);
        if (result.ended) {
          session.finish();
          setEnded(true);
        }
        setStarted(false);
        startedRef.current = false;
        return;
      }

      setStatus({ type: StatusType.Info, title: "", message: "" });
      const unrecorded = await finishRecording(true);
      session.finish();
      setStatus(
        unrecorded && stakeKey && walletProofState(stakeKey) === "unsupported"
          ? { type: StatusType.Warning, title: "", message: "Payout finished. It isn't saved to the airdrop history (see the note above)." }
          : unrecorded
          ? {
              type: StatusType.Warning,
              title: "",
              message: `Payout finished, but ${unrecorded} transaction(s) could not be saved to the airdrop history`,
            }
          : { type: StatusType.Info, title: "", message: "" },
      );
      setStarted(false);
      startedRef.current = false;
      setEnded(true);
    }, [
      defaultData,
      devFeeParams,
      tokenInfo,
      queueRecordBatch,
      finishRecording,
      stakeKey,
    ]);

    const startPayout = useCallback(async (): Promise<void> => {
      // a second click before the first rendered: that run is this page's
      if (startedRef.current) return;
      setAllowPreFlightChecks(false);
      setStarted(true);
      startedRef.current = true;
      setStatus({ type: StatusType.Info, title: "", message: "" });

      const walletPromise = getPayoutWallet();
      if (!walletPromise || !session) {
        setStatus({ type: StatusType.Error, title: "", message: "Connect your wallet to run the payout" });
        setStarted(false);
        startedRef.current = false;
        return;
      }

      // a preview still being planned must not reset the TX rows of this run
      previewSeq.current += 1;
      setPlanning(false);

      const refuse = (message: string) => {
        setStatus({ type: StatusType.Error, title: "", message });
        setStarted(false);
        startedRef.current = false;
      };
      if (!stakeKey) return refuse("Connect your wallet to run the payout");

      if (session.repeatChoice === "ask")
        return refuse("Some wallets on this list were paid by a payout that just finished: choose whether to skip them or pay them again first.");

      const run = async () => {
        // take in what another tab of this payout sent meanwhile
        session.sync();
        if (session.closedElsewhere) {
          refuse(CLOSED_ELSEWHERE_MESSAGE);
          return;
        }
        if (session.payer && session.payer !== stakeKey) {
          refuse("This payout was sent from another wallet. Switch back to it, or choose to continue with this one.");
          return;
        }
        if (session.isBlocked()) {
          refuse(`An earlier transaction can't be checked. Continue after about ${timeOf(session.blockedUntil)}.`);
          return;
        }
        // the wallet must sign for the account shown (and recorded as the payer): M5, #158
        const signsForShown = await walletSignsFor(
          cip30Api as unknown as { getRewardAddresses?: () => Promise<string[]> },
          stakeKey,
        ).catch(() => false);
        if (!signsForShown) {
          refuse("Your wallet is signing with another account than the one shown. Reconnect the wallet (or switch it back), then Sign all again.");
          return;
        }
        session.setPayer(stakeKey);
        // the list is final from here on (a refusal above leaves it editable); its round-ups, and
        // those a run of another tab saved, are saved with what the run sends, for a reload (#176)
        const rows = withRoundUp(processedRecipients, session.roundedUp, defaultData.tokenId);
        session.setRoundedUp(rows);
        setRanOnce(true);
        await runLocked(walletPromise, session, withPaid(rows, session.paid));
      };

      // one run per payout across this browser's tabs (and a closed modal whose run goes on);
      // per token: lists that overlap (a list that changed) can't run side by side either
      const { ran } = await withPayoutRunLock(defaultData.tokenId, run);
      if (!ran)
        refuse(
          "This payout is already running in another window or tab. Let it finish there, then reload this page.",
        );
    }, [
      getPayoutWallet,
      cip30Api,
      session,
      stakeKey,
      defaultData.tokenId,
      processedRecipients,
      runLocked,
    ]);

    // the modal won't close silently, and leaving the page asks first, until the run ends (#155)
    const runPayout = useCallback(async (): Promise<void> => {
      const ended = markPayoutRunning();
      try {
        await startPayout();
      } finally {
        ended();
      }
    }, [startPayout]);

    /** "Start over": holding the run lock, after taking in what other writers saved (#155). */
    const startOver = useCallback(async () => {
      setConfirmDiscard(false);
      if (!session || startedRef.current) return;
      const outcome = await withPayoutRunLock(defaultData.tokenId, () => session.discard());
      if (!outcome.ran)
        return setStatus({ type: StatusType.Error, title: "", message: "This payout is running in another window or tab. Let it finish there, then reload this page." });
      if (outcome.value === "closed-elsewhere")
        return setStatus({ type: StatusType.Error, title: "", message: CLOSED_ELSEWHERE_MESSAGE });
      if (outcome.value === "busy" || outcome.value === "changed") {
        setProcessedRecipients((prev) =>
          withPaid(withRoundUp(prev, session.roundedUp, defaultData.tokenId), session.paid),
        );
        setSessionTick((n) => n + 1);
        return setStatus({
          type: StatusType.Error,
          title: "",
          message:
            outcome.value === "busy"
              ? "Something this payout sent may still land, so it can't start over yet."
              : "Another window saved progress for wallets on this list, shown now. Check it, then Start over again if you still mean to.",
        });
      }
      setProcessedRecipients(deepClone(payoutRecipients));
      await openSession(storeKey);
    }, [session, defaultData.tokenId, payoutRecipients, openSession, storeKey]);

    const downloadReceipt = useCallback(async () => {
      try {
        // xlsx is loaded only for the receipt (#158)
        const { utils, writeFileXLSX } = await import("xlsx");
        const wb = utils.book_new();
        const ws = utils.json_to_sheet(
          receiptRows(
            processedRecipients,
            { tokenId: defaultData.tokenId, ticker, decimals: defaultData.tokenAmount.decimals },
            {
              // a payout that ended paid the fee; one resumed after it went out did too
              paid: ended || !!session?.devFeePaid || devFeePaidAtOpen,
              lovelace: devFee,
              address: WALLETS["ADDRESSES"]["DEV"],
              stakeKey: WALLETS["STAKE_KEYS"]["DEV"],
              txHash: session?.feeTxHash,
            },
            session?.receiptPaid ?? [],
          ),
          { header: ["amount", "tokenName", "address", "stakeKey", "txHash", "note"] },
        );

        ws["!cols"] = [
          { width: 20 },
          { width: 15 },
          { width: 100 },
          { width: 70 },
          { width: 70 },
          { width: 28 },
        ];
        utils.book_append_sheet(wb, ws, "receipt");

        writeFileXLSX(
          wb,
          `ADA Drop - receipt (${new Date().toLocaleDateString()}).xlsx`,
        );
        // a warning or an error about the payout (history not saved, paid with an error) stays
        setStatus((prev) => statusAfterReceipt(prev, RECEIPT_ERROR_TITLE, { type: StatusType.Info, title: "", message: "" }));
      } catch (error: any) {
        const errMsg =
          error?.response?.data ||
          error?.message ||
          error?.toString() ||
          "UNKNOWN ERROR";
        setStatus({
          type: StatusType.Error,
          title: RECEIPT_ERROR_TITLE,
          message: errMsg,
        });
      }
    }, [processedRecipients, defaultData, ticker, ended, session, devFeePaidAtOpen, devFee]);

    const [warn, setWarn] = useState({
      isOpen: false,
      stakeKey: "",
    });

    const tokenFormat = useMemo(
      () => ({ tokenId: defaultData.tokenId, ticker, decimals: defaultData.tokenAmount.decimals }),
      [defaultData, ticker],
    );
    // Display only: what the payout sends (wallets under the minimum are skipped, #158).
    const totals = useMemo(
      () => payoutTotals(processedRecipients, defaultData.tokenId),
      [processedRecipients, defaultData.tokenId],
    );
    /**
     * The list is final once a run started, also after it stopped, and once a wallet on it was
     * paid: rounding up can't change what was (or is being) sent.
     */
    const canRoundUp = !started && !ended && !ranOnce && !totals.paid && !session?.roundedUp;

    const rows = useMemo(
      () =>
        sortPayoutRows(processedRecipients).map((item) => {
          const isPayed = !!item.txHash;
          const underMin = !isPayed && isUnderMin(item, defaultData.tokenId);

          const status = underMin
            ? StatusType.Error
            : isPayed
              ? StatusType.Success
              : StatusType.Info;
          const statusText = underMin
            ? `Below minim required amount (of ${ADA["SYMBOL"]}${MIN_ADA_PER_WALLET})`
            : isPayed
              ? "Payment Success"
              : "Pending Payment";

          return {
            stakeKey: item.stakeKey,
            status,
            statusText,
            amount: prettyNumber(
              formatTokenAmountFromChain(
                item.payout,
                defaultData.tokenAmount.decimals,
                false,
              ),
            ),
            stakeKeyShort: truncateStringInMiddle(item.stakeKey, 11),
            txHash: item.txHash,
            txHashShort: truncateStringInMiddle(item.txHash, 11) || "-",
          };
        }),
      [processedRecipients, defaultData],
    );

    /**
     * The service fee goes out once per airdrop: a payout resumed after it went out neither shows
     * nor adds it again (#158).
     */
    const feePaidEarlier = devFeePaidAtOpen;
    const serviceFeeAda = useMemo(
      () =>
        `${ADA["SYMBOL"]}${prettyNumber(formatTokenAmountFromChain(devFee, ADA["DECIMALS"], false))}`,
      [devFee],
    );
    const serviceFeeLabel = feePaidEarlier ? "paid earlier" : serviceFeeAda;

    const totalAmount = formatPayoutAmount(totals.amount, tokenFormat);
    const totalUnderMin = { wallets: totals.underMin, amount: totals.underMinShortfall };
    const walletsLabel = walletsLabelOf(totals);

    // Display only: the smallest and largest payout, from the same list the payout sends.
    const perWallet = !totals.range
      ? "-"
      : totals.range.min === totals.range.max
        ? formatPayoutAmount(totals.range.min, tokenFormat)
        : tokenFormat.tokenId === "lovelace"
          ? `${formatPayoutAmount(totals.range.min, tokenFormat)} – ${formatPayoutAmount(totals.range.max, tokenFormat)}`
          : `${prettyNumber(formatTokenAmountFromChain(totals.range.min, tokenFormat.decimals, false))} – ${formatPayoutAmount(totals.range.max, tokenFormat)}`;

    // Display only: where the payout stands, read from its own state.
    const plan = preview?.plan ?? null;
    const txRows = txProgress.rows;
    const txTotal = txRows.length;
    const txSent = txRows.filter(isSent).length;
    const txConfirmed = txRows.filter((r) => r.state === "confirmed").length;
    const awaitingSignature = txRows.some((r) => r.state === "signing");
    const paidCount = totals.paid;
    const isError = status.type === StatusType.Error;
    const phase:
      | "checking"
      | "planning"
      | "blocked"
      | "ready"
      | "running"
      | "failed"
      | "done" = ended
      ? "done"
      : started
        ? "running"
        : !ranPreFlightChecks
          ? "checking"
          : isError
            ? // the preflight checks stop for good once a payout has started
              allowPreFlightChecks
              ? "blocked"
              : "failed"
            : previewError
              ? "blocked"
              : planning || !preview
                ? "planning"
                : "ready";

    const badge: Record<typeof phase, { tone: Tone; label: string }> = {
      checking: { tone: "neutral", label: "Checking" },
      planning: { tone: "neutral", label: "Planning" },
      blocked: { tone: "danger", label: "Can't pay yet" },
      ready: { tone: "accent", label: "Ready" },
      running: {
        tone: "accent",
        label: !txTotal
          ? "Planning"
          : txSent < txTotal
            ? `TX ${txSent + 1} / ${txTotal}`
            : `Confirmed ${txConfirmed} / ${txTotal}`,
      },
      failed: { tone: "danger", label: "Stopped" },
      done: isError
        ? { tone: "warn", label: "Paid, with an error" }
        : { tone: "ok", label: "Done" },
    };

    // How the wallet will be (or was) asked: one approval for the chain, or one per TX (#146).
    const planTxCount = plan?.txs.length ?? 0;
    // prompts still to come: the TXs of this round not yet sent, else the plan's
    const promptsLeft = (txTotal ? txTotal - txSent : 0) || planTxCount;
    const perTxPrompts =
      txProgress.perTxPrompts ||
      !!signingStats?.sequentialFallback ||
      (!!preview && !preview.bulkSigning && planTxCount > 1);
    const fellBackToPerTx =
      (txProgress.perTxPrompts || !!signingStats?.sequentialFallback) && !!preview?.bulkSigning;

    // One line in the footer on what happens next.
    const nextLine = {
      checking: "Checking your wallet covers the airdrop and fees…",
      planning: "Planning the transactions from your wallet…",
      blocked: "Your wallet can't cover this payout yet, see above.",
      ready:
        status.title === "Insufficient recipients"
          ? `${totalUnderMin.wallets} wallet(s) under ${ADA["SYMBOL"]}${MIN_ADA_PER_WALLET} are skipped unless you round them up.`
          : !planTxCount
            ? "Next: Sign all checks the earlier transactions and finishes the payout."
            : perTxPrompts
              ? `Next: your wallet asks you to sign each of the ${planTxCount} transactions.`
              : planTxCount > 1
                ? `Next: your wallet asks once to sign all ${planTxCount} transactions.`
                : "Next: your wallet asks you to sign the transaction.",
      running: awaitingSignature
        ? "Approve in your wallet. Keep this window open."
        : !txTotal
          ? "Planning the transactions. Keep this window open."
          : txConfirmed >= txTotal
            ? "Every transaction is confirmed. Saving the history…"
            : txSent >= txTotal
              ? `Waiting for confirmations (${txConfirmed} of ${txTotal}). Keep this window open.`
              : `Sending transaction ${txSent + 1} of ${txTotal}. Keep this window open.`,
      failed: paidCount
        ? `${paidCount} wallet(s) paid. Sign all again to continue.`
        : "Nothing was sent. Sign all again to retry.",
      done: isError
        ? "Every wallet is paid, but see the error above. Download the receipt, then Finish."
        : "Every transaction is submitted. Download the receipt, then Finish.",
    }[phase];

    const ada = (lovelace: bigint | number) =>
      `${ADA["SYMBOL"]}${prettyNumber(formatTokenAmountFromChain(Number(lovelace), ADA["DECIMALS"], false))}`;
    const resumed = !ended ? session?.resumedFrom : null;
    const pendingTxs =
      !started && !ended ? (session?.unresolvedTxs ?? []).filter((u) => !isExpiredUnresolved(u)) : [];

    return (
      <>
        <StepHeading
          title="Airdrop Payout"
          description={
            <>
              <span className="font-mono text-fg">{totalAmount}</span> to
              airdrop ·{" "}
              <span className="font-mono text-fg">{serviceFeeLabel}</span> service
              fee · <span className="font-mono text-fg">{walletsLabel}</span>{" "}
              wallets
            </>
          }
          action={
            <Badge tone={badge[phase].tone} dot className="mt-1.5">
              {badge[phase].label}
            </Badge>
          }
        />

        {/* The step's one primary action lives in the modal footer, always in view; Finish shows once it's done. */}
        <FooterAction holdNext={!ended}>
          <p
            className="min-w-48 flex-1 text-xs leading-snug text-muted max-sm:min-w-0 max-sm:basis-full"
          >
            {nextLine}
          </p>
          {ended ? (
            <Button
              size="lg"
              className="text-ok"
              leading={<DownloadIcon />}
              onClick={() => void downloadReceipt()}
            >
              Download Receipt
            </Button>
          ) : (
            <Button
              size="lg"
              variant="primary"
              // spinner while the preflight checks and the plan run
              leading={
                ranPreFlightChecks && !planning ? (
                  <SendIcon />
                ) : (
                  <Spinner className="size-3.5" label="Preparing the payout" />
                )
              }
              loading={started}
              disabled={
                !ranPreFlightChecks ||
                planning ||
                started ||
                ended ||
                recording ||
                !!otherPayer ||
                !!blockedUntil ||
                session?.repeatChoice === "ask"
              }
              onClick={() => {
                runPayout();
              }}
            >
              {recording
                ? "Saving…"
                : !started
                ? planTxCount > 1
                  ? `Sign all (${planTxCount} TXs)`
                  : "Sign all"
                : awaitingSignature
                  ? "Approve in wallet…"
                  : !txTotal
                    ? "Planning…"
                    : txSent < txTotal
                      ? `Sending ${txSent + 1} of ${txTotal}…`
                      : txConfirmed < txTotal
                        ? `Confirming ${txConfirmed + 1} of ${txTotal}…`
                        : "Saving…"}
            </Button>
          )}
        </FooterAction>

        {resumed && (
          <Callout
            className="w-full"
            title="Resuming an unfinished payout"
            action={
              !started && session?.canDiscard() ? (
                <Button size="sm" variant="ghost" onClick={() => setConfirmDiscard(true)}>
                  Start over
                </Button>
              ) : undefined
            }
          >
            {`Saved ${new Date(resumed.savedAt).toLocaleString()}${
              resumed.listChanged ? ", for an earlier version of this list" : ""
            }: ${countOnList(session?.paid ?? [], payoutRecipients)} wallet(s) on this list already paid${
              session?.devFeePaid ? ", service fee included" : ""
            }. They won't be paid again.${
              resumed.listChanged ? " If this is a new airdrop, Start over." : ""
            }`}
          </Callout>
        )}

        {!!session?.recentlyPaid && session.repeatChoice === "ask" && !started && !ended && (
          <Callout
            className="w-full"
            tone="warn"
            title="Some of these wallets were just paid"
            action={
              <span className="flex gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    session.skipRecentlyPaid();
                    setDevFeePaidAtOpen(session.devFeePaid);
                    setProcessedRecipients((prev) => withPaid(prev, session.paid));
                    setSessionTick((n) => n + 1);
                  }}
                >
                  Skip them
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmRepeat(true)}>
                  Pay again
                </Button>
              </span>
            }
          >
            {`A payout of this token that finished ${new Date(session.recentlyPaid.at).toLocaleString()} paid ${session.recentlyPaid.paid.length} wallet(s) on this list. If this continues that airdrop, skip them; pay them again only if this is a new airdrop.`}
          </Callout>
        )}

        {!!otherPayer && !ended && (
          <Callout
            className="w-full"
            tone="warn"
            title="Started from another wallet"
            action={
              !started ? (
                <Button size="sm" variant="ghost" onClick={() => setConfirmTakeOver(true)}>
                  Continue with this wallet
                </Button>
              ) : undefined
            }
          >
            {`This payout was sent from ${truncateStringInMiddle(otherPayer, 7)}. Switch back to that wallet, or continue with this one: wallets already paid stay paid either way.`}
          </Callout>
        )}

        {!!blockedUntil && !ended && (
          <Callout className="w-full" tone="danger" title="An earlier transaction can't be checked">
            {`A transaction this payout was sending can't be read back, so it's unknown whom it paid. It can no longer land after about ${timeOf(
              blockedUntil,
            )}: continue after that, and check the wallets on an explorer before paying them again.`}
          </Callout>
        )}

        {!!session?.saveIssue && !ended && (
          <Callout className="w-full" tone="warn" title="Progress isn't being saved">
            {session.saveIssue === "failed"
              ? "This browser refused to save the payout's progress (its storage may be full). Nothing more is sent until it can be saved: free some space for this site, then Sign all again."
              : "This browser keeps no site storage, so a reload would forget what was paid. Keep this window open until the payout finishes."}
          </Callout>
        )}

        {!!pendingTxs.length && (
          <Callout className="w-full" tone="warn" title="A transaction may still land">
            {`${pendingTxs.length} earlier transaction(s) for ${pendingTxs.reduce((n, u) => n + u.recipients.length, 0)} wallet(s) may still reach the chain until about ${timeOf(
              Math.max(...pendingTxs.map((u) => u.expiresAt)),
            )}. Sign all checks them first and pays those wallets only if they never landed.`}
          </Callout>
        )}

        {phase === "ready" && !status.message && (
          <Callout className="w-full" title="Ready to pay">
            Check the plan and the list below, then click Sign all at the
            bottom.
          </Callout>
        )}

        {perTxPrompts && !ended && (
          <Callout className="w-full" tone="warn" title="Your wallet signs one transaction at a time">
            {fellBackToPerTx
              ? "It couldn't approve the whole chain at once, so it now asks for each transaction. Approve every prompt and keep this window open."
              : `${promptsLeft === 1 ? "It will ask you once." : `It will ask you ${promptsLeft} times, once per transaction.`} Approve every prompt and keep this window open.`}
          </Callout>
        )}

        {!!stakeKey && walletProofState(stakeKey) === "unsupported" && (
          <Callout className="w-full" tone="warn" title="Airdrop history">
            {walletHasNoSignData(stakeKey) ? NO_SIGN_DATA_NOTE : walletProofRefusal(stakeKey) ? PROOF_REFUSED_NOTE : NO_TOKEN_NOTE}
          </Callout>
        )}

        {ended && status.type !== StatusType.Error && (
          <Callout className="w-full" tone="ok" title="Airdrop complete">
            Download the receipt, then click Finish
          </Callout>
        )}
        <StatusNote
          type={status.type}
          title={status.title}
          message={status.message}
        />
        {previewError && !status.message && (
          <StatusNote
            type={StatusType.Error}
            title={previewError.title}
            message={previewError.message}
          />
        )}
        {status.title === "Insufficient recipients" && canRoundUp && (
          <Button
            size="lg"
            className="w-full"
            leading={<PlusIcon />}
            onClick={() => setWarn({ isOpen: true, stakeKey: "" })}
          >
            {`Round up to ${ADA["SYMBOL"]}${MIN_ADA_PER_WALLET} for ${totalUnderMin.wallets} recipients`}
          </Button>
        )}

        {phase === "planning" && !plan && (
          <div role="status" className="flex w-full items-center gap-2 text-xs text-muted">
            <Spinner className="size-3.5 text-accent" label="Planning" />
            Planning the transactions for {walletsLabel} wallets…
          </div>
        )}
        {plan && (
          <PayoutPlanView
            recipients={plan.totals.recipientCount}
            transactions={plan.totals.txCount}
            fees={ada(plan.totals.fees)}
            adaNeeded={ada(plan.totals.lovelaceNeeded)}
            adaNeededHint={
              defaultData.tokenId === "lovelace"
                ? `Leaves your wallet: the payouts${plan.totals.devFeeLovelace ? ", the service fee" : ""} and the network fees.`
                : `Leaves your wallet: the minimum ADA sent with each token output${plan.totals.devFeeLovelace ? ", the service fee" : ""} and the network fees.`
            }
            rows={txRows}
            partial={!!preview?.partial}
            formatFee={ada}
          />
        )}

        <div className="w-full overflow-hidden rounded-[10px] border border-line">
          <Table
            minWidth={520}
            className="[&_tbody_tr:last-child>td]:border-b-0"
          >
            <THead className="bg-surface-2">
              <tr>
                <TH className="w-14">
                  <span className="sr-only">Status</span>
                </TH>
                <TH>Amount</TH>
                <TH>Stake Key</TH>
                <TH>Tx Hash</TH>
              </tr>
            </THead>
            <tbody>
              {rows.map((row, i) => (
                <TR key={`${row.stakeKey}-${i}`}>
                  <TD className="w-14">
                    <span className="flex items-center gap-1">
                      <RowStatus status={row.status} text={row.statusText} />
                      {row.status === StatusType.Error && canRoundUp && (
                        <IconButton
                          aria-label={`Round up to ${ADA["SYMBOL"]}${MIN_ADA_PER_WALLET} for this wallet`}
                          size="sm"
                          variant="ghost"
                          className="text-accent"
                          onClick={() =>
                            setWarn({ isOpen: true, stakeKey: row.stakeKey })
                          }
                        >
                          <PlusIcon />
                        </IconButton>
                      )}
                    </span>
                  </TD>
                  <TD mono>{row.amount}</TD>
                  <TD mono muted title={row.stakeKey}>
                    {row.stakeKeyShort}
                  </TD>
                  <TD mono muted={!row.txHash} title={row.txHash || undefined}>
                    {row.txHashShort}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </div>

        <Summary>
          <SummaryPanel
            rows={[
              { label: "Method", value: defaultData.airdropMethod },
              { label: "Token", value: ticker },
              { label: "Recipients", value: walletsLabel },
              { label: "Per wallet", value: perWallet },
              { label: "Service fee", value: serviceFeeLabel },
              {
                label: "Network fees",
                value: plan ? ada(plan.totals.fees) : "—",
              },
              {
                label: "Paying from",
                value: (
                  <span title={stakeKey}>
                    {truncateStringInMiddle(stakeKey, 7)}
                  </span>
                ),
              },
            ]}
            total={feePaidEarlier ? totalAmount : `${totalAmount} + ${serviceFeeAda}`}
            totalHint={
              plan
                ? `+ ${ada(plan.totals.fees)} network fees`
                : "Network fees not included"
            }
            note="The list is final on this step, so Back is locked: to change it, cancel and start over. Keep this window open until every transaction confirms."
          />
        </Summary>

        <ConfirmPopup
          open={confirmTakeOver}
          title="Continue with this wallet?"
          note={
            <Callout tone="neutral">
              The rest of the payout is paid from the connected wallet. Wallets
              already paid, and the service fee if it went out, are not paid
              again.
            </Callout>
          }
          approveText="Continue"
          denyText="Back"
          onApprove={() => {
            setConfirmTakeOver(false);
            if (!session || !stakeKey) return;
            session.takeOverPayer(stakeKey);
            airdropIdRef.current = null;
            setSessionTick((n) => n + 1);
          }}
          onDeny={() => setConfirmTakeOver(false)}
        />

        <ConfirmPopup
          open={confirmRepeat}
          title="Pay these wallets again?"
          note={
            <Callout tone="warn">
              {`The ${session?.recentlyPaid?.paid.length ?? 0} wallet(s) a payout of this token just paid will be paid a second time. Do this only for a new airdrop.`}
            </Callout>
          }
          approveText="Pay again"
          denyText="Back"
          onApprove={() => {
            setConfirmRepeat(false);
            session?.payRecentlyPaidAgain();
            setSessionTick((n) => n + 1);
          }}
          onDeny={() => setConfirmRepeat(false)}
        />

        <ConfirmPopup
          open={confirmDiscard}
          title="Start this payout over?"
          note={
            <Callout tone="warn">
              The wallets marked paid will be paid again. Do this only if the
              earlier payout never went out, or you mean to pay them twice.
            </Callout>
          }
          approveText="Start over"
          denyText="Keep"
          onApprove={() => void startOver()}
          onDeny={() => setConfirmDiscard(false)}
        />

        <ConfirmPopup
          open={warn.isOpen}
          title={`Round up to ${ADA["SYMBOL"]}${MIN_ADA_PER_WALLET} ${warn.stakeKey ? "for this wallet" : `for all ${totalUnderMin.wallets} wallets`}?`}
          description={warn.stakeKey}
          note={
            warn.isOpen ? (
              <Callout tone="warn">
                {`This will increase the total pool size by ${ADA["SYMBOL"]}${formatTokenAmountFromChain(
                  warn.stakeKey
                    ? MIN_LOVELACES_PER_WALLET -
                        (processedRecipients.find(
                          (x) => x.stakeKey === warn.stakeKey,
                        )?.payout || 0)
                    : totalUnderMin.amount,
                  ADA["DECIMALS"],
                  false,
                )}!`}
              </Callout>
            ) : undefined
          }
          approveText="Yes"
          denyText="No"
          onApprove={() => {
            // the list is final once a run started (#158)
            if (!canRoundUp || startedRef.current) return setWarn({ isOpen: false, stakeKey: "" });
            setProcessedRecipients((prev) =>
              prev.map((item) =>
                (!!warn.stakeKey && item.stakeKey === warn.stakeKey) ||
                (!warn.stakeKey && item.payout < MIN_LOVELACES_PER_WALLET)
                  ? {
                      ...item,
                      payout: MIN_LOVELACES_PER_WALLET,
                    }
                  : item,
              ),
            );
            setWarn({ isOpen: false, stakeKey: "" });
          }}
          onDeny={() => {
            setWarn({ isOpen: false, stakeKey: "" });
          }}
        />
      </>
    );
  },
);

RunPayout.displayName = RunPayout.name;
