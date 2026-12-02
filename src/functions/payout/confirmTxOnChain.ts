import type { IFetcher } from "@meshsdk/core";
import { sleep } from "@/functions/sleep";

export type ConfirmTxOnChainOptions = {
  /** Any Mesh chain fetcher (KoiosProvider, BlockfrostProvider, ...). */
  fetcher: Pick<IFetcher, "fetchTxInfo">;
  /** Extra wait after the TX is seen in a block so the next chained TX can spend change. */
  postConfirmDelayMs?: number;
  pollIntervalMs?: number;
  timeoutMs?: number;
};

/**
 * Poll the chain provider until the TX is in a block, then optionally wait before returning.
 * Used by CI / headless payouts; production UI keeps using the Next API wrapper.
 * Providers throw while the TX is not indexed yet, so every lookup error is treated as "not yet".
 */
export const confirmTxOnChain = async (
  txHash: string,
  options: ConfirmTxOnChainOptions,
): Promise<void> => {
  const {
    fetcher,
    postConfirmDelayMs = 10_000,
    pollIntervalMs = 2_000,
    timeoutMs = 180_000,
  } = options;

  const started = Date.now();
  let lastError: unknown;

  while (Date.now() - started < timeoutMs) {
    try {
      const tx = await fetcher.fetchTxInfo(txHash);
      if (tx?.block) {
        if (postConfirmDelayMs > 0) await sleep(postConfirmDelayMs);
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(pollIntervalMs);
  }

  const reason = lastError ? ` (last error: ${JSON.stringify(lastError)})` : "";
  throw new Error(`Timed out waiting for confirmation of ${txHash}${reason}`);
};
