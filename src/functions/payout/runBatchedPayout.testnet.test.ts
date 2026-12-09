import { describe, expect, it } from "vitest";
import type { PayoutRecipient } from "@/@types";
import { runBatchedPayout } from "./runBatchedPayout";
import { confirmTxOnChain } from "./confirmTxOnChain";
import {
  createOwnRecipientWallets,
  getPreprodPayer,
  resolveFundingSource,
  sweepWalletsTo,
} from "./fundWalletFromFaucet";
import { createPreprodProvider } from "./preprodProvider";
import { createMeshPreprodProvider, createMeshPreprodWallet } from "./meshTestWallet.testnet";

// Koios public preprod by default (no secret); BLOCKFROST_API_KEY_PREPROD switches to Demeter.
const { provider, name: providerName } = createPreprodProvider();

// PREPROD_TEST_WALLET_MNEMONIC (reusable funded wallet) or CARDANO_PREPROD_FAUCET_API_KEY (throwaway wallet).
const fundingSource = resolveFundingSource();
const requireSecrets = process.env.REQUIRE_TESTNET_SECRETS === "1";
const skip = fundingSource.kind === "none" && !requireSecrets;
if (skip && fundingSource.kind === "none") {
  console.warn(`Skipping live preprod payout test: ${fundingSource.reason}`);
}

const RECIPIENT_COUNT = 5;
const PAYOUT_LOVELACE = 1_500_000;

const cardanoscan = (txHash: string) =>
  `https://preprod.cardanoscan.io/transaction/${txHash}`;

const confirm = (txHash: string) =>
  confirmTxOnChain(txHash, {
    provider,
    postConfirmDelayMs: 8_000,
    pollIntervalMs: 2_000,
    timeoutMs: 180_000,
  });

describe.skipIf(skip)("runBatchedPayout on Cardano preprod", () => {
  it("completes ≥2 chained batched TXs paying every recipient, then sweeps the payouts back", async () => {
    if (fundingSource.kind === "none") throw new Error(fundingSource.reason);
    console.log(
      `Using chain provider: ${providerName}; funding: ${fundingSource.kind}`,
    );

    const payer = await getPreprodPayer({
      provider,
      source: fundingSource,
      minLovelace: 20_000_000,
    });
    console.log(`Payer ${payer.address} holds ${payer.lovelace} lovelace`);

    // The Mesh builder still under test needs a MeshWallet (same key as the Evolution payer).
    const meshProvider = createMeshPreprodProvider();
    const meshPayer = await createMeshPreprodWallet(payer.mnemonic, meshProvider);
    expect(meshPayer.address).toBe(payer.address);

    // Recipients are the payer's own derived addresses (key indexes 1..5), swept back below,
    // so a run spends only fees.
    const recipientWallets = await createOwnRecipientWallets(
      payer.mnemonic,
      RECIPIENT_COUNT,
      provider,
    );
    const recipients: PayoutRecipient[] = recipientWallets.map(
      ({ address, keyIndex }) => ({
        stakeKey: `test_recipient_${keyIndex}`,
        address,
        payout: PAYOUT_LOVELACE,
      }),
    );

    let payoutFailed = true;
    try {
      const submitted: string[] = [];

      const result = await runBatchedPayout({
        wallet: meshPayer.wallet as any,
        recipients,
        tokenId: "lovelace",
        batchSize: 2, // 5 recipients → 3 chained batches
        devFee: null,
        confirmTx: confirm,
        onBatchSubmitted: async ({ txHash, batchIndex, batchCount }) => {
          submitted.push(txHash);
          console.log(
            `Batch ${batchIndex + 1}/${batchCount}: ${cardanoscan(txHash)}`,
          );
        },
      });

      expect(result.error).toBeUndefined();
      expect(result.ended).toBe(true);
      expect(result.txHashes.length).toBeGreaterThanOrEqual(2);
      expect(submitted.length).toBeGreaterThanOrEqual(2);
      expect(result.paidRecipients).toHaveLength(RECIPIENT_COUNT);
      expect(result.recipients.every((r) => !!r.txHash)).toBe(true);

      // Every recipient's output is on chain in the TX that paid it.
      for (const txHash of result.txHashes) {
        const outputs = await meshProvider.fetchUTxOs(txHash);
        const paidHere = result.recipients.filter((r) => r.txHash === txHash);
        for (const r of paidHere) {
          const found = outputs.some(
            ({ output }) =>
              output.address === r.address &&
              output.amount.some(
                (a) =>
                  a.unit === "lovelace" &&
                  a.quantity === String(PAYOUT_LOVELACE),
              ),
          );
          expect(
            found,
            `${r.stakeKey} output missing in ${txHash}`,
          ).toBe(true);
        }
      }
      payoutFailed = false;
    } finally {
      // Return every payout (and leftovers of earlier failed runs) to the payer.
      try {
        const sweep = await sweepWalletsTo(
          recipientWallets,
          payer.address,
          provider,
        );
        if (sweep) {
          console.log(
            `Swept ${sweep.lovelace} lovelace from ${sweep.inputs} UTxOs back to payer: ${cardanoscan(sweep.txHash)}`,
          );
          await confirm(sweep.txHash);
        }
      } catch (sweepError) {
        // Don't hide the payout failure behind a sweep failure; the next run sweeps leftovers.
        if (!payoutFailed) throw sweepError;
        console.error("Sweep back to payer failed:", sweepError);
      }
    }
  });
});
