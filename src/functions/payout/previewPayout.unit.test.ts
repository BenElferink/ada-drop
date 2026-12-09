import { describe, expect, it } from "vitest";
import { MAINNET_PROTOCOL_PARAMS as PP } from "./fixtures/mainnetProtocolParams";
import { createMockLedger, testWallet } from "./fixtures/mockCip30Ledger";
import { ada, makeRecipients, rng } from "./fixtures/plannerWallets";
import { previewPayout } from "./previewPayout";
import { runBatchedPayout } from "./runBatchedPayout";

const TIP = 150_000_000;
const shapes = [
  ...Array.from({ length: 40 }, () => ({ lovelace: ada(1.2) })),
  { lovelace: ada(3_000) },
];

const setup = (cip103 = true) => {
  const w = testWallet(11, shapes);
  const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos, cip103 });
  const recipients = makeRecipients(rng(3), 500, () => 2_000_000, { networkId: 0 });
  const devFee = { address: recipients[0].address, stakeKey: "stake_test_dev", lovelace: 90_000_000 };
  const common = {
    wallet: ledger.wallet,
    recipients: recipients.slice(1),
    tokenId: "lovelace",
    devFee,
    getProtocolParams: async () => PP,
    getTipSlot: async () => TIP,
  };
  return { ledger, common };
};

describe("previewPayout (#147)", { timeout: 30_000 }, () => {
  it("shows exactly the chain runBatchedPayout then signs and sends", async () => {
    const { ledger, common } = setup();
    const preview = await previewPayout(common);
    if (preview.error !== undefined) throw new Error(preview.error);
    expect(preview.plan.txs.length).toBeGreaterThan(1);
    expect(preview.bulkSigning).toBe(true);

    const result = await runBatchedPayout({ ...common, confirmTx: ledger.confirmTx, isTxOnChain: ledger.isTxOnChain });
    expect(result.error).toBeUndefined();
    expect(result.txHashes).toEqual(preview.plan.txs.map((t) => t.txHash));
    expect(ledger.blocks.reduce((sum, b) => sum + b.fee, 0n)).toBe(preview.plan.totals.fees);
    expect(ledger.signCalls).toEqual([{ kind: "bulk", txs: preview.plan.txs.length }]);
  });

  it("leaves out recipients already paid, and the service fee once it was paid", async () => {
    const { common } = setup();
    const paid = common.recipients.slice(0, 10).map((r) => ({ stakeKey: r.stakeKey, txHash: "ff".repeat(32), quantity: r.payout }));
    const preview = await previewPayout({
      ...common,
      paidStakeKeys: new Set(paid.map((p) => p.stakeKey)),
      paidRecipients: paid,
      devFeePaid: true,
    });
    if (preview.error !== undefined) throw new Error(preview.error);
    expect(preview.plan.totals.recipientCount).toBe(common.recipients.length - 10);
    expect(preview.plan.totals.devFeeLovelace).toBe(0n);
  });

  it("says when the wallet will prompt once per transaction", async () => {
    const { common } = setup(false);
    const preview = await previewPayout(common);
    expect(preview.error).toBeUndefined();
    expect(preview.plan && preview.bulkSigning).toBe(false);
  });

  it("returns the planner's coded error with its shortfall", async () => {
    const { common } = setup();
    const preview = await previewPayout({ ...common, recipients: common.recipients.map((r) => ({ ...r, payout: 50_000_000 })) });
    if (preview.error === undefined) throw new Error("planned");
    expect(preview.errorCode).toBe("INSUFFICIENT_ADA");
    expect((preview.errorCause as { lovelaceShortfall?: bigint }).lovelaceShortfall).toBeGreaterThan(0n);
  });

  it("returns WALLET_ERROR with the wallet's own words", async () => {
    const { common } = setup();
    const wallet = { ...common.wallet, getUtxos: async () => Promise.reject({ code: -3, info: "Refused" }) };
    const preview = await previewPayout({ ...common, wallet });
    expect(preview).toMatchObject({ errorCode: "WALLET_ERROR", error: "Could not read the wallet: Refused" });
  });
});
