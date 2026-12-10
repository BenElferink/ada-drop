import { supportsBulkSigning } from "./signPlannedTxs";
import type { PayoutWallet, TxSignatureRequest } from "./types";

type InjectedWallet = { enable?: (opts?: { extensions?: { cip: number }[] }) => Promise<unknown> };

/** How long to wait for the wallet's answer before going on with the plain API (it may prompt). */
export const BULK_SIGNING_ENABLE_TIMEOUT_MS = 5_000;

/** Typhon's key under `window.cardano` (and Weld's). */
export const TYPHON_WALLET_KEY = "typhoncip30";

/**
 * Typhon's bulk call is its own: `api.signTxs(cbors: string[], partialSign: boolean)`, not the
 * CIP-103 request objects (#174; Mesh called it the same way). This wallet exposes it as
 * `cip103.signTxs`, so the signer calls it like any other bulk-signing wallet.
 */
const typhonWallets = new WeakMap<object, PayoutWallet>();
const typhonWallet = (api: PayoutWallet): PayoutWallet => {
  let wallet = typhonWallets.get(api);
  if (!wallet) {
    const signTxs = api.signTxs as unknown as (txs: string[], partialSign: boolean) => Promise<readonly string[]>;
    wallet = {
      getUtxos: () => api.getUtxos(),
      getChangeAddress: () => api.getChangeAddress(),
      signTx: (tx, partialSign) => api.signTx(tx, partialSign),
      submitTx: (tx) => api.submitTx(tx),
      cip103: {
        // One flag for the whole call: partial signing if any TX asks for it. The planner's always
        // do; a mixed batch would let the wallet partial-sign every TX in it.
        signTxs: (requests: readonly TxSignatureRequest[]) =>
          signTxs.call(api, requests.map((r) => r.cbor), requests.some((r) => r.partialSign === true)),
      },
    };
    typhonWallets.set(api, wallet);
  }
  return wallet;
};

/**
 * Settled answers per (API object, wallet, account): only those are reused. A call still pending (a wallet
 * prompt left open) is shared, so the wallet is never asked twice at once, but never waited for
 * past the timeout and never stored as a "no".
 */
const answers = new WeakMap<object, Map<string, { settled: boolean; result: Promise<PayoutWallet> }>>();

const TIMED_OUT = Symbol("timed out");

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
 * call picks up the answer once it comes, and `onLateAnswer` says when it brought bulk signing.
 * Callers ask again before each use rather than keep a result (#174): a kept timeout would pin the
 * page to one prompt per TX.
 *
 * Answers are kept per `account` too: a switch inside the wallet can keep the same API object (#158).
 */
export const withBulkSigning = async (
  api: PayoutWallet,
  walletKey: string,
  {
    timeoutMs = BULK_SIGNING_ENABLE_TIMEOUT_MS,
    account = "",
    onLateAnswer,
  }: { timeoutMs?: number; account?: string; onLateAnswer?: () => void } = {},
): Promise<PayoutWallet> => {
  // Typhon's own call only when it offers no CIP-103 one (an `experimental` object may hold other calls)
  if (walletKey === TYPHON_WALLET_KEY && typeof api.signTxs === "function" && !api.cip103?.signTxs && !api.experimental?.signTxs) {
    return typhonWallet(api);
  }
  if (supportsBulkSigning(api) || !walletKey || typeof window === "undefined") return api;
  const injected = (window as unknown as { cardano?: Record<string, InjectedWallet | undefined> }).cardano?.[walletKey];
  if (typeof injected?.enable !== "function") return api;

  let perApi = answers.get(api);
  if (!perApi) answers.set(api, (perApi = new Map()));
  const key = `${walletKey}\n${account}`;
  let entry = perApi.get(key);
  if (!entry) {
    const created: { settled: boolean; result: Promise<PayoutWallet> } = { settled: false, result: askForBulkSigning(api, injected) };
    created.result.then(() => (created.settled = true));
    perApi.set(key, (entry = created));
  }
  if (entry.settled) return entry.result;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<typeof TIMED_OUT>((resolve) => (timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs)));
  try {
    const answer = await Promise.race([entry.result, timedOut]);
    if (answer !== TIMED_OUT) return answer;
    if (onLateAnswer) void entry.result.then((late) => late !== api && onLateAnswer());
    return api;
  } finally {
    clearTimeout(timer);
  }
};
