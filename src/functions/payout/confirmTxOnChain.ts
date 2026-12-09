import { TransactionHash } from "@evolution-sdk/evolution";
import { sleep } from "@/functions/sleep";
import type { ChainProvider } from "./preprodProvider";

export type ConfirmTxOnChainOptions = {
  /** Any Evolution chain provider (the preprod client from createPreprodProvider). */
  provider: Pick<ChainProvider, "awaitTx">;
  /** Extra wait after the TX is seen in a block so the next chained TX can spend change. */
  postConfirmDelayMs?: number;
  pollIntervalMs?: number;
  timeoutMs?: number;
};

/**
 * Wait until the TX is in a block, then optionally wait before returning.
 * Used by CI / headless payouts; production UI keeps using the Next API wrapper.
 */
export const confirmTxOnChain = async (
  txHash: string,
  options: ConfirmTxOnChainOptions,
): Promise<void> => {
  const {
    provider,
    postConfirmDelayMs = 10_000,
    pollIntervalMs = 2_000,
    timeoutMs = 180_000,
  } = options;

  let confirmed = false;
  let reason = "";
  try {
    confirmed = await provider.awaitTx(
      TransactionHash.fromHex(txHash),
      pollIntervalMs,
      timeoutMs,
    );
  } catch (error) {
    reason = ` (${(error as Error).message})`;
  }
  if (!confirmed) {
    throw new Error(`Timed out waiting for confirmation of ${txHash}${reason}`);
  }
  if (postConfirmDelayMs > 0) await sleep(postConfirmDelayMs);
};
