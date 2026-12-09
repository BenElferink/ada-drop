import { supportsBulkSigning } from "./signPlannedTxs";
import type { PayoutWallet } from "./types";

type InjectedWallet = { enable?: (opts?: { extensions?: { cip: number }[] }) => Promise<unknown> };

/**
 * The connected wallet's API with CIP-103 bulk signing when the wallet offers it (#146).
 *
 * Weld enables wallets without CIP-30 extensions, so `api.cip103` is missing even on wallets that
 * implement it. This asks the same wallet once more for CIP-103; the site is already authorised,
 * so wallets answer without a prompt. Any failure, or an answer for another account, keeps the
 * plain API (one `signTx` per transaction).
 */
export const withBulkSigning = async (api: PayoutWallet, walletKey: string): Promise<PayoutWallet> => {
  if (supportsBulkSigning(api) || !walletKey || typeof window === "undefined") return api;
  const injected = (window as unknown as { cardano?: Record<string, InjectedWallet | undefined> }).cardano?.[walletKey];
  if (typeof injected?.enable !== "function") return api;
  try {
    const extended = (await injected.enable({ extensions: [{ cip: 103 }] })) as PayoutWallet | undefined;
    if (!extended || !supportsBulkSigning(extended)) return api;
    // Same account only: the payout must come from the wallet the user sees connected.
    const [mine, theirs] = await Promise.all([api.getChangeAddress(), extended.getChangeAddress()]);
    return mine === theirs ? extended : api;
  } catch {
    return api;
  }
};
