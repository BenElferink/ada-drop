import type { StakeKey } from "@/@types";
import { cip30UtxosToPlannerUtxos } from "./cip30Utxos";
import { planPayout } from "./planPayout";
import { PayoutPlanError, type PayoutPlan } from "./planTypes";
import { fetchProtocolParams, fetchTipSlot } from "./protocolParams";
import { changeAddressToBech32, DEFAULT_TTL_SECONDS } from "./runBatchedPayout";
import { supportsBulkSigning, walletErrorInfo } from "./signPlannedTxs";
import type { PayoutErrorCode, RunBatchedPayoutParams } from "./types";

export type PreviewPayoutParams = Pick<
  RunBatchedPayoutParams,
  "wallet" | "recipients" | "tokenId" | "paidStakeKeys" | "paidRecipients" | "devFee" | "devFeePaid" | "getProtocolParams" | "getTipSlot" | "ttlSeconds"
>;

export type PayoutPreview =
  | {
      plan: PayoutPlan;
      /** The wallet signs the whole chain in one approval (CIP-103); otherwise it prompts once per TX. */
      bulkSigning: boolean;
      /** Wallet UTxOs that couldn't be read (left unspent). */
      skippedUtxos: number;
      error?: undefined;
    }
  | { plan?: undefined; error: string; errorCode: PayoutErrorCode; errorCause: unknown };

/**
 * The plan `runBatchedPayout` would sign next, without signing anything (#147): the same wallet
 * UTxOs, change address, protocol parameters, TTL and recipients (anything already paid is
 * skipped), so the totals shown before "Sign all" are the ones the wallet is asked to approve.
 * `runBatchedPayout` plans again from fresh wallet state when it starts, so a wallet that changed in
 * between gets the plan that matches it.
 */
export const previewPayout = async (params: PreviewPayoutParams): Promise<PayoutPreview> => {
  const {
    wallet,
    recipients,
    tokenId,
    devFee = null,
    getProtocolParams = fetchProtocolParams,
    getTipSlot = fetchTipSlot,
    ttlSeconds = DEFAULT_TTL_SECONDS,
  } = params;
  const paid = new Set<StakeKey>(params.paidStakeKeys ?? []);
  const hashOf = new Map((params.paidRecipients ?? []).map((r) => [r.stakeKey, r.txHash]));
  const fail = (errorCode: PayoutErrorCode, error: string, errorCause: unknown): PayoutPreview => ({ error, errorCode, errorCause });

  let utxos;
  let changeAddress: string;
  try {
    utxos = cip30UtxosToPlannerUtxos(await wallet.getUtxos());
    changeAddress = changeAddressToBech32(await wallet.getChangeAddress());
  } catch (error) {
    return fail("WALLET_ERROR", `Could not read the wallet: ${walletErrorInfo(error).message}`, error);
  }

  let protocolParams;
  let tipSlot: number;
  try {
    [protocolParams, tipSlot] = await Promise.all([getProtocolParams(), getTipSlot()]);
  } catch (error) {
    return fail("CHAIN_ERROR", walletErrorInfo(error).message, error);
  }

  try {
    const plan = planPayout({
      utxos: utxos.utxos,
      changeAddress,
      protocolParams,
      recipients: recipients.map((r) =>
        !r.txHash && paid.has(r.stakeKey) ? { ...r, txHash: hashOf.get(r.stakeKey) ?? "paid" } : r,
      ),
      tokenUnit: tokenId,
      devFee: params.devFeePaid ? null : devFee,
      ttl: BigInt(tipSlot + ttlSeconds),
    });
    return { plan, bulkSigning: supportsBulkSigning(wallet), skippedUtxos: utxos.skipped.length };
  } catch (error) {
    if (error instanceof PayoutPlanError) return fail(error.code, error.message, error);
    return fail("INTERNAL", walletErrorInfo(error).message, error);
  }
};
