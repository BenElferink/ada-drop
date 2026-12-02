import { describe, expect, it } from "vitest";
import { MeshWallet } from "@meshsdk/core";
import type { PayoutRecipient } from "@/@types";
import { runBatchedPayout } from "./runBatchedPayout";
import { confirmTxOnChain } from "./confirmTxOnChain";
import { createFundedPreprodWallet } from "./fundWalletFromFaucet";
import { createPreprodProvider } from "./preprodProvider";

// Koios public preprod by default (no secret); BLOCKFROST_API_KEY_PREPROD switches to Demeter.
const { provider, name: providerName } = createPreprodProvider();

describe("runBatchedPayout on Cardano preprod", () => {
  it("funds a throwaway wallet from the faucet, then completes ≥2 chained batched TXs", async () => {
    console.log(`Using chain provider: ${providerName}`);

    const { wallet, address, lovelace } = await createFundedPreprodWallet({
      provider,
      minLovelace: 20_000_000,
      balanceTimeoutMs: 300_000,
    });

    expect(lovelace).toBeGreaterThanOrEqual(20_000_000);
    console.log(
      `Funded throwaway preprod wallet ${address} with ${lovelace} lovelace`,
    );

    // Throwaway receive addresses (outputs only)
    const recipients: PayoutRecipient[] = [];
    for (let i = 0; i < 5; i += 1) {
      const wordsBrew = MeshWallet.brew() as string[];
      const recv = new MeshWallet({
        networkId: 0,
        key: { type: "mnemonic", words: wordsBrew },
      });
      await recv.init();
      recipients.push({
        stakeKey: `test_recipient_${i}`,
        address: await recv.getChangeAddress(),
        payout: 1_500_000,
      });
    }

    const submitted: string[] = [];

    const result = await runBatchedPayout({
      wallet: wallet as any,
      recipients,
      tokenId: "lovelace",
      batchSize: 2, // 5 recipients → 3 chained batches
      devFee: null,
      confirmTx: async (txHash) => {
        await confirmTxOnChain(txHash, {
          fetcher: provider,
          postConfirmDelayMs: 8_000,
          pollIntervalMs: 2_000,
          timeoutMs: 180_000,
        });
      },
      onBatchSubmitted: async ({ txHash }) => {
        submitted.push(txHash);
      },
    });

    expect(result.error).toBeUndefined();
    expect(result.ended).toBe(true);
    expect(result.txHashes.length).toBeGreaterThanOrEqual(2);
    expect(submitted.length).toBeGreaterThanOrEqual(2);
    expect(result.paidRecipients).toHaveLength(5);
    expect(result.recipients.every((r) => !!r.txHash)).toBe(true);

    const firstHash = result.txHashes[0];
    const outputs = await provider.fetchUTxOs(firstHash);
    const payoutOutputs = outputs.filter(({ output }) =>
      recipients.some(
        (r) =>
          r.address === output.address &&
          output.amount.some(
            (a) => a.unit === "lovelace" && a.quantity === "1500000",
          ),
      ),
    );
    expect(payoutOutputs.length).toBeGreaterThanOrEqual(1);
  });
});
