import { supportsBulkSigning } from "./signPlannedTxs";
import type { PayoutWallet } from "./types";

type InjectedWallet = { enable?: (opts?: { extensions?: { cip: number }[] }) => Promise<unknown> };

/** How long to wait for the wallet's answer before going on with the plain API (it may prompt). */
export const BULK_SIGNING_ENABLE_TIMEOUT_MS = 5_000;

/**
 * Settled answers per (API object, wallet): only those are reused. A call still pending (a wallet
 * prompt left open) is shared, so the wallet is never asked twice at once, but never waited for
 * past the timeout and never stored as a "no".
 */
const answers = new WeakMap<object, Map<string, { settled: boolean; result: Promise<PayoutWallet> }>>();

const askForBulkSigning = async (api: PayoutWallet, injected: InjectedWallet): Promise<PayoutWallet> => {
  try {
    const extended = (await injected.enable!({ extensions: [{ cip: 103 }] })) as PayoutWallet | undefined;
    if (!extended || !supportsBulkSigning(extended)) return api;
    // Same account only: the payout must come from the wallet the user sees connected.
    const [mine, theirs] = await Promise.all([api.getChangeAddress(), extended.getChangeAddress()]);
    return mine === theirs ? extended : api;
  } catch {
    return api;
  }
};

/**
 * The connected wallet's API with CIP-103 bulk signing when the wallet offers it (#146).
 *
 * Weld enables wallets without CIP-30 extensions, so `api.cip103` is missing even on wallets that
 * implement it. This asks the same wallet once more for CIP-103; the site is already authorised,
 * so wallets usually answer without a prompt. Any failure, or an answer for another account, keeps
 * the plain API (one `signTx` per transaction). A wallet that doesn't answer within `timeoutMs`
 * (a prompt left open or dismissed) gets the plain API for now; that isn't remembered, so a later
 * call picks up the answer once it comes.
 */
export const withBulkSigning = async (
  api: PayoutWallet,
  walletKey: string,
  { timeoutMs = BULK_SIGNING_ENABLE_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<PayoutWallet> => {
  if (supportsBulkSigning(api) || !walletKey || typeof window === "undefined") return api;
  const injected = (window as unknown as { cardano?: Record<string, InjectedWallet | undefined> }).cardano?.[walletKey];
  if (typeof injected?.enable !== "function") return api;

  let perApi = answers.get(api);
  if (!perApi) answers.set(api, (perApi = new Map()));
  let entry = perApi.get(walletKey);
  if (!entry) {
    const created: { settled: boolean; result: Promise<PayoutWallet> } = { settled: false, result: askForBulkSigning(api, injected) };
    created.result.then(() => (created.settled = true));
    perApi.set(walletKey, (entry = created));
  }
  if (entry.settled) return entry.result;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<PayoutWallet>((resolve) => (timer = setTimeout(() => resolve(api), timeoutMs)));
  try {
    return await Promise.race([entry.result, timedOut]);
  } finally {
    clearTimeout(timer);
  }
};
