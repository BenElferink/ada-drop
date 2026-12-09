import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useConnectedWalletKey,
  useCip30Api,
} from "@/containers/connect-wallet/weld";
import { utils, writeFileXLSX } from "xlsx";
import { useConnectedWallet } from "@/hooks";
import { StatusType } from "@/@types/status";
import {
  runBatchedPayout,
  withBulkSigning,
  type PayoutWallet,
  type UnresolvedPayoutTx,
} from "@/functions/payout";
import {
  completeAirdropRecord,
  createAirdropRecord,
  recordAirdropTx,
} from "@/functions/recordAirdropTx";
import { deepClone } from "@/functions/deepClone";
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
  PayoutProgressCounts,
  PayoutRecipient,
  StakeKey,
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
  SegmentedProgress,
  Spinner,
  TD,
  TH,
  THead,
  TR,
  Table,
  type SegmentState,
  type Tone,
} from "@/ui";
import { StepHeading } from "../components";
import { FooterAction, Summary, SummaryPanel } from "../summary-panel";
import {
  ConfirmPopup,
  DownloadIcon,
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

type PaidBatch = {
  txHash: string;
  recipients: { stakeKey: StakeKey; quantity: number }[];
};

interface RunPayoutProps {
  defaultData: Data;
  payoutRecipients: PayoutRecipient[];
}

export const RunPayout = forwardRef<FormRef<Data>, RunPayoutProps>(
  ({ defaultData, payoutRecipients }, ref) => {
    const cip30Api = useCip30Api();
    const walletKey = useConnectedWalletKey();
    const { stakeKey, lovelaces, tokens } = useConnectedWallet();

    const [status, setStatus] = useState({
      type: StatusType.Info,
      title: "",
      message: "",
    });
    const [allowPreFlightChecks, setAllowPreFlightChecks] = useState(true);
    const [ranPreFlightChecks, setRanPreFlightChecks] = useState(false);
    const [started, setStarted] = useState(false);
    const [ended, setEnded] = useState(false);
    const [progress, setProgress] = useState<PayoutProgressCounts>({
      batch: { current: 0, max: 0 },
    });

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
    const devPayed = useRef(false);
    /** Stake keys successfully submitted on-chain this run — survives recursive retries (unlike React state). */
    const paidStakeKeysRef = useRef<Set<StakeKey>>(new Set());
    // TXs whose submit failed but may still land: checked by the next run before it plans (#146).
    const unresolvedTxsRef = useRef<UnresolvedPayoutTx[]>([]);
    /** Recipients paid so far — must persist across size-retry calls. */
    const dbRecipientsRef = useRef<
      { stakeKey: StakeKey; txHash: string; quantity: number }[]
    >([]);
    /** Server-side airdrop record for this run — created with the first paid batch. */
    const airdropIdRef = useRef<string | null>(null);
    /** Batch recordings run one after another, in the background of the payout. */
    const recordingRef = useRef<Promise<void>>(Promise.resolve());
    /** Batches the server couldn't record yet; retried when the payout stops. */
    const unrecordedRef = useRef<PaidBatch[]>([]);
    const ticker = useMemo(
      () =>
        defaultData.tokenName.ticker ||
        defaultData.tokenName.display ||
        defaultData.tokenName.onChain,
      [defaultData],
    );

    useImperativeHandle(ref, () => ({
      getData: () => defaultData,
      validate: () => {
        let isOk = status.type !== StatusType.Error;

        if (isOk && !started && !ended) {
          isOk = false;
          setStatus({
            type: StatusType.Warning,
            title: "",
            message: 'Payout not started, please click "Batch TXs"',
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
                title: "Preflight checks",
                message: "Verifying final output vs. your wallet balance",
              }
            : prev,
        );

        if (!!lovelaces) {
          setTimeout(() => {
            const { isError: balanceErr, missingBalance } =
              verifyMinRequiredBalance(
                processedRecipients,
                tokens,
                defaultData.tokenId,
              );

            // not enough funds to airdrop
            if (balanceErr) {
              setStatus({
                type: StatusType.Error,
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
              const devFeeAda = formatTokenAmountFromChain(
                devFee,
                ADA["DECIMALS"],
              );

              const {
                isError: adaErr,
                neededAda,
                ownedAda,
                missingAda,
              } = verifyMinRequiredAda(
                processedRecipients,
                lovelaces,
                isLovelace,
              );

              // not enough ada for cardano + fees
              if (adaErr) {
                setStatus({
                  type: StatusType.Error,
                  title: "Insufficient ADA for Cardano",
                  message: `Please acquire another ${ADA["SYMBOL"]}${prettyNumber(missingAda + devFeeAda)} and try again`,
                });
              }
              // not enough ada for fees
              else if (neededAda + devFeeAda > ownedAda) {
                setStatus({
                  type: StatusType.Error,
                  title: "Insufficient ADA for fees",
                  message: `Please acquire another ${ADA["SYMBOL"]}${prettyNumber(neededAda + devFeeAda - ownedAda)} and try again`,
                });
              } else {
                const hasRecipientsWithLessThanMinimumLovelaces =
                  defaultData.tokenId === "lovelace" &&
                  processedRecipients.some(
                    (recipient) => recipient.payout < MIN_LOVELACES_PER_WALLET,
                  );

                if (hasRecipientsWithLessThanMinimumLovelaces) {
                  setStatus({
                    type: StatusType.Warning,
                    title: "Insufficient recipients",
                    message: `Some wallets have less than ${ADA["SYMBOL"]}${MIN_ADA_PER_WALLET} assigned to them, please check the list below or they will be excluded from the airdrop`,
                  });
                } else {
                  setStatus((prev) =>
                    prev.title?.includes("Insufficient") ||
                    prev.title?.includes("Preflight")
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
        }
      }
    }, [
      allowPreFlightChecks,
      lovelaces,
      tokens,
      devFee,
      processedRecipients,
      defaultData,
    ]);

    // The server verifies each tx on-chain before storing it (#54).
    const recordBatch = useCallback(
      async ({ txHash, recipients }: PaidBatch, timeoutMs?: number) => {
        // A payout to the creator's own wallet can't be told apart from change, so it isn't claimed.
        const claimed = recipients.filter((r) => r.stakeKey !== stakeKey);
        if (!claimed.length) return;

        try {
          if (!airdropIdRef.current) {
            airdropIdRef.current = await createAirdropRecord({
              creatorStakeKey: stakeKey,
              tokenId: defaultData.tokenId,
              method: METHOD_CODES[defaultData.airdropMethod] ?? null,
            });
          }
          await recordAirdropTx(airdropIdRef.current, txHash, claimed, {
            timeoutMs,
          });
          console.log("Airdrop tx recorded", airdropIdRef.current, txHash);
        } catch (error) {
          console.error("Error recording airdrop tx:", txHash, error);
          unrecordedRef.current.push({ txHash, recipients });
        }
      },
      [defaultData, stakeKey],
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

        if (
          complete &&
          airdropIdRef.current &&
          !unrecordedRef.current.length
        ) {
          await completeAirdropRecord(airdropIdRef.current).catch((error) =>
            console.error("Error completing airdrop record:", error),
          );
        }

        return unrecordedRef.current.length;
      },
      [recordBatch],
    );

    const seedPaidStateFromRecipients = useCallback(
      (recipients: PayoutRecipient[]) => {
        const alreadyPaid = recipients.filter(({ txHash }) => !!txHash);
        paidStakeKeysRef.current = new Set(
          alreadyPaid.map(({ stakeKey: sk }) => sk),
        );
        dbRecipientsRef.current = alreadyPaid.map(
          ({ stakeKey: sk, txHash, payout }) => ({
            stakeKey: sk,
            txHash: txHash as string,
            quantity: payout,
          }),
        );
      },
      [],
    );

    const runPayout = useCallback(async (): Promise<void> => {
      setAllowPreFlightChecks(false);
      setStarted(true);
      setStatus({ type: StatusType.Info, title: "", message: "" });

      // Seed from any wallets already marked paid (resume after partial failure).
      seedPaidStateFromRecipients(processedRecipients);
      if (!paidStakeKeysRef.current.size) {
        airdropIdRef.current = null;
        unrecordedRef.current = [];
      }

      if (!cip30Api) {
        setStatus({ type: StatusType.Error, title: "", message: "Connect your wallet to run the payout" });
        setStarted(false);
        return;
      }

      const result = await runBatchedPayout({
        wallet: await withBulkSigning(cip30Api as unknown as PayoutWallet, walletKey),
        recipients: processedRecipients,
        tokenId: defaultData.tokenId,
        paidStakeKeys: paidStakeKeysRef.current,
        paidRecipients: dbRecipientsRef.current,
        devFeePaid: devPayed.current,
        unresolvedTxs: unresolvedTxsRef.current,
        devFee: {
          address: WALLETS["ADDRESSES"]["DEV"],
          stakeKey: WALLETS["STAKE_KEYS"]["DEV"],
          lovelace: devFee,
        },
        confirmTx: async (txHash) => {
          setStatus({
            type: StatusType.Info,
            title: "Awaiting network confirmation",
            message: txHash,
          });
          await txConfirmation(txHash);
        },
        onStatus: ({ message, batchCount }) => {
          setStatus({
            type: StatusType.Info,
            title: "Batching transactions",
            message,
          });
          setProgress({ batch: { current: 0, max: batchCount } });
        },
        onBatchSubmitted: async ({
          txHash,
          batchRecipients,
          allPaidRecipients,
          batchIndex,
          batchCount,
        }) => {
          paidStakeKeysRef.current = new Set(
            allPaidRecipients.map((r) => r.stakeKey),
          );
          dbRecipientsRef.current = allPaidRecipients;
          devPayed.current = true;

          setProcessedRecipients((prev) =>
            prev.map((item) => {
              const paid = allPaidRecipients.find(
                (r) => r.stakeKey === item.stakeKey,
              );
              return paid ? { ...item, txHash: paid.txHash } : item;
            }),
          );

          queueRecordBatch({ txHash, recipients: batchRecipients });
          setProgress({ batch: { current: batchIndex + 1, max: batchCount } });
        },
      });

      paidStakeKeysRef.current = result.paidStakeKeys;
      dbRecipientsRef.current = result.paidRecipients;
      devPayed.current = result.devFeePaid;
      unresolvedTxsRef.current = result.unresolvedTxs;
      setProcessedRecipients(result.recipients);

      if (result.error) {
        const stillUnpaid = result.recipients.filter(({ txHash, payout }) => {
          if (txHash) return false;
          if (
            defaultData.tokenId === "lovelace" &&
            payout < MIN_LOVELACES_PER_WALLET
          )
            return false;
          return true;
        }).length;
        const partial = result.paidRecipients;
        const partialNote = partial.length
          ? stillUnpaid && result.unresolvedTxs.length
            ? ` (${partial.length} recipients paid, ${stillUnpaid} remaining)`
            : stillUnpaid
            ? ` (${partial.length} recipients paid, ${stillUnpaid} remaining — click Build TXs to continue)`
            : ` (${partial.length} recipients paid — progress saved)`
          : "";

        setStatus({
          type: StatusType.Error,
          title: "",
          message: `${result.error}${partialNote}`,
        });
        setProgress({ batch: { current: 0, max: 0 } });
        setStarted(false);

        await finishRecording(!!result.ended);
        if (result.ended) setEnded(true);
        return;
      }

      setStatus({ type: StatusType.Info, title: "", message: "" });
      const unrecorded = await finishRecording(true);
      setStatus(
        unrecorded
          ? {
              type: StatusType.Warning,
              title: "",
              message: `Payout finished, but ${unrecorded} transaction(s) could not be saved to the airdrop history`,
            }
          : { type: StatusType.Info, title: "", message: "" },
      );
      setStarted(false);
      setEnded(true);
    }, [
      defaultData,
      processedRecipients,
      devFee,
      cip30Api,
      walletKey,
      queueRecordBatch,
      finishRecording,
      seedPaidStateFromRecipients,
    ]);

    const downloadReceipt = useCallback(() => {
      try {
        const wb = utils.book_new();
        const ws = utils.json_to_sheet(
          processedRecipients.map((item) => ({
            amount: formatTokenAmountFromChain(
              item.payout,
              defaultData.tokenAmount.decimals,
            ),
            tokenName: ticker,
            address: item.address,
            stakeKey: item.stakeKey,
            txHash: item.txHash,
          })),
          { header: ["amount", "tokenName", "address", "stakeKey", "txHash"] },
        );

        ws["!cols"] = [
          { width: 20 },
          { width: 15 },
          { width: 100 },
          { width: 70 },
          { width: 70 },
        ];
        utils.book_append_sheet(wb, ws, "receipt");

        writeFileXLSX(
          wb,
          `ADA Drop - receipt (${new Date().toLocaleDateString()}).xlsx`,
        );
        setStatus({ type: StatusType.Info, title: "", message: "" });
      } catch (error: any) {
        const errMsg =
          error?.response?.data ||
          error?.message ||
          error?.toString() ||
          "UNKNOWN ERROR";
        setStatus({
          type: StatusType.Error,
          title: "Error downloading receipt",
          message: errMsg,
        });
      }
    }, [processedRecipients, defaultData, ticker]);

    const [warn, setWarn] = useState({
      isOpen: false,
      stakeKey: "",
    });

    const rows = useMemo(
      () =>
        processedRecipients
          .sort((a, b) => {
            const aHasTx = !!a.txHash;
            const bHasTx = !!b.txHash;

            if (aHasTx && !bHasTx) return 1; // a goes after b
            if (!aHasTx && bHasTx) return -1; // a goes before b

            // If both have or both don't have txHash, sort by payout descending
            return b.payout - a.payout;
          })
          .map((item) => {
            const isUnderMin =
              defaultData.tokenId === "lovelace" &&
              item.payout < MIN_LOVELACES_PER_WALLET;
            const isPayed = !!item.txHash;

            const status = isUnderMin
              ? StatusType.Error
              : isPayed
                ? StatusType.Success
                : StatusType.Info;
            const statusText = isUnderMin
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

    const serviceFeeAda = useMemo(
      () =>
        `${ADA["SYMBOL"]}${prettyNumber(formatTokenAmountFromChain(devFee, ADA["DECIMALS"], false))}`,
      [devFee],
    );

    const totalAmount = useMemo(() => {
      const count = prettyNumber(
        formatTokenAmountFromChain(
          processedRecipients.reduce((prev, curr) => prev + curr.payout, 0),
          defaultData.tokenAmount.decimals,
          false,
        ),
      );

      if (ticker === "ADA") return `${ADA["SYMBOL"]}${count}`;
      return `${count} ${ticker}`;
    }, [processedRecipients, defaultData, ticker]);

    const totalUnderMin = useMemo(() => {
      if (defaultData.tokenId !== "lovelace") return { wallets: 0, amount: 0 };

      const filtered = processedRecipients.filter(
        (item) => item.payout < MIN_LOVELACES_PER_WALLET,
      );
      const reduced = filtered.reduce(
        (prev, curr) => prev + (MIN_LOVELACES_PER_WALLET - curr.payout),
        0,
      );

      return { wallets: filtered.length, amount: reduced };
    }, [processedRecipients, defaultData]);

    const walletsLabel = `${processedRecipients.length - totalUnderMin.wallets}${
      !!totalUnderMin.wallets ? `/${processedRecipients.length}` : ""
    }`;

    // Display only: the smallest and largest payout, from the same list the payout sends.
    const perWallet = useMemo(() => {
      if (!processedRecipients.length) return "-";
      const fmt = (n: number) => {
        const amount = prettyNumber(
          formatTokenAmountFromChain(
            n,
            defaultData.tokenAmount.decimals,
            false,
          ),
        );
        return ticker === "ADA" ? `${ADA["SYMBOL"]}${amount}` : amount;
      };
      let min = processedRecipients[0].payout;
      let max = min;
      for (const { payout } of processedRecipients) {
        if (payout < min) min = payout;
        if (payout > max) max = payout;
      }
      const range = min === max ? fmt(min) : `${fmt(min)} – ${fmt(max)}`;
      return ticker === "ADA" ? range : `${range} ${ticker}`;
    }, [processedRecipients, defaultData, ticker]);

    const batchCurrent = progress.batch?.current || 0;
    const batchSegments: SegmentState[] = Array.from(
      { length: progress.batch?.max || 0 },
      (_, i) =>
        i < batchCurrent
          ? "done"
          : i === batchCurrent && started
            ? "active"
            : "pending",
    );

    // Display only: which of the step's states to show, read from the payout's own state.
    const batchMax = progress.batch?.max || 0;
    const paidCount = processedRecipients.filter(({ txHash }) => !!txHash).length;
    const isError = status.type === StatusType.Error;
    const phase:
      | "checking"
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
          : !isError
            ? "ready"
            : // the preflight checks stop for good once a payout has started
              allowPreFlightChecks
              ? "blocked"
              : "failed";

    const badge: Record<typeof phase, { tone: Tone; label: string }> = {
      checking: { tone: "neutral", label: "Checking" },
      blocked: { tone: "danger", label: "Can't pay yet" },
      ready: { tone: "accent", label: "Ready" },
      running: {
        tone: "accent",
        label: batchMax
          ? `Batch ${Math.min(batchCurrent + 1, batchMax)} / ${batchMax}`
          : "Building",
      },
      failed: { tone: "danger", label: "Stopped" },
      done: isError
        ? { tone: "warn", label: "Paid, with an error" }
        : { tone: "ok", label: "Done" },
    };

    // One line in the footer on what happens next.
    const nextLine = {
      checking: "Checking your wallet covers the airdrop and fees…",
      blocked: "Your wallet can't cover this payout yet, see above.",
      ready:
        status.title === "Insufficient recipients"
          ? `${totalUnderMin.wallets} wallet(s) under ${ADA["SYMBOL"]}${MIN_ADA_PER_WALLET} are skipped unless you round them up.`
          : "Next: your wallet asks you to sign each batch.",
      running: !batchMax
        ? "Building the transactions. Keep this window open."
        : batchCurrent >= batchMax
          ? "Every batch is submitted. Saving the history…"
          : `Sign batch ${batchCurrent + 1} of ${batchMax} in your wallet. Keep this window open.`,
      failed: paidCount
        ? `${paidCount} wallet(s) paid. Build TXs again to continue.`
        : "Nothing was sent. Build TXs again to retry.",
      done: isError
        ? "Every wallet is paid, but see the error above. Download the receipt, then Finish."
        : "Every transaction is submitted. Download the receipt, then Finish.",
    }[phase];

    return (
      <>
        <StepHeading
          title="Airdrop Payout"
          description={
            <>
              <span className="font-mono text-fg">{totalAmount}</span> to
              airdrop ·{" "}
              <span className="font-mono text-fg">{serviceFeeAda}</span> service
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
              onClick={downloadReceipt}
            >
              Download Receipt
            </Button>
          ) : (
            <Button
              size="lg"
              variant="primary"
              // spinner while the preflight checks run
              leading={
                ranPreFlightChecks ? (
                  <SendIcon />
                ) : (
                  <Spinner className="size-3.5" label="Running preflight checks" />
                )
              }
              loading={started}
              disabled={!ranPreFlightChecks || started || ended}
              onClick={() => {
                runPayout();
              }}
            >
              {!started
                ? "Build TXs"
                : !batchMax
                  ? "Building TXs…"
                  : batchCurrent >= batchMax
                    ? "Saving…"
                    : `Signing ${batchCurrent + 1} of ${batchMax}…`}
            </Button>
          )}
        </FooterAction>

        {phase === "ready" && !status.message && (
          <Callout className="w-full" title="Ready to pay">
            Check the list below, then click Build TXs at the bottom. Your
            wallet asks you to sign each batch.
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
        {status.title === "Insufficient recipients" && (
          <Button
            size="lg"
            className="w-full"
            leading={<PlusIcon />}
            onClick={() => setWarn({ isOpen: true, stakeKey: "" })}
          >
            {`Round up to ${ADA["SYMBOL"]}${MIN_ADA_PER_WALLET} for ${totalUnderMin.wallets} recipients`}
          </Button>
        )}

        {progress.batch?.max ? (
          <div className="flex w-full flex-col gap-2">
            <div className="flex justify-between gap-3 text-xs">
              <span className="text-muted">TX batches</span>
              <span className="font-mono">
                {progress.batch.current} / {progress.batch.max}
              </span>
            </div>
            <SegmentedProgress label="TX batches" segments={batchSegments} />
          </div>
        ) : null}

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
                      {row.status === StatusType.Error && (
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
              { label: "Service fee", value: serviceFeeAda },
              {
                label: "Paying from",
                value: (
                  <span title={stakeKey}>
                    {truncateStringInMiddle(stakeKey, 7)}
                  </span>
                ),
              },
            ]}
            total={`${totalAmount} + ${serviceFeeAda}`}
            totalHint="Network fees not included"
            note="The list is final on this step, so Back is locked: to change it, cancel and start over. Keep this window open until every batch confirms."
          />
        </Summary>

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
