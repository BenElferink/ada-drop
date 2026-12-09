import { describe, expect, it } from "vitest";
import { Address, Assets, TransactionHash } from "@evolution-sdk/evolution";
import type { PayoutRecipient, StakeKey } from "@/@types";
import { runBatchedPayout } from "./runBatchedPayout";
import { confirmTxOnChain } from "./confirmTxOnChain";
import {
  createPreprodWallet,
  getPreprodPayer,
  resolveFundingSource,
  sweepWalletsTo,
  type PreprodWallet,
} from "./fundWalletFromFaucet";
import { createPreprodCip30Wallet } from "./preprodCip30Wallet.testnet";
import { FIXTURE_KEY_INDEX, describeFixture, ensureFixtureToken, ensureFragmentedNftWallet } from "./preprodFixture";
import { createPreprodProvider, createPreprodTipSlot } from "./preprodProvider";
import { fromEvolutionProtocolParams } from "./protocolParams";
import type { RunBatchedPayoutResult } from "./types";

// Live #146 payout on Cardano preprod: the fragmented, NFT-heavy fixture wallet (key 50) pays
// 60 of the test mnemonic's own addresses (keys 101..160) through a CIP-30 + CIP-103 wallet, once in
// ADA and once in a native token. Each payout is planned by size, signed in ONE signTxs call,
// submitted in order and confirmed. Everything is swept back to the fixture afterwards, so a run
// spends only fees. Needs PREPROD_TEST_WALLET_MNEMONIC (the fixture is derived from it).

const { provider, name: providerName } = createPreprodProvider();
const fundingSource = resolveFundingSource();
const skip = fundingSource.kind !== "mnemonic" && process.env.REQUIRE_TESTNET_SECRETS !== "1";
if (skip) console.warn("Skipping live preprod payout test: it needs PREPROD_TEST_WALLET_MNEMONIC");

const ADDRESSES = 60;
/** Recipient key indexes start here: clear of the payer (0), other tests (1..5) and the fixture (50). */
const FIRST_RECIPIENT_KEY = 101;
/** Rows per address: 360 recipients, so each payout needs a chain of full TXs (180 ADA outputs fit in one). */
const ROWS_PER_ADDRESS = 6;
const PAYOUT_LOVELACE = 1_500_000;
const PAYOUT_TOKENS = 1_000;
/** ADA the fixture should hold so both payouts fit next to the ADA locked with its NFTs. */
const FIXTURE_MIN_LOVELACE = 900_000_000n;

const cardanoscan = (txHash: string) => `https://preprod.cardanoscan.io/transaction/${txHash}`;
const confirm = (txHash: string) =>
  confirmTxOnChain(txHash, { provider, postConfirmDelayMs: 5_000, pollIntervalMs: 3_000, timeoutMs: 300_000 });
const isTxOnChain = async (txHash: string) => {
  try {
    return await provider.awaitTx(TransactionHash.fromHex(txHash), 2_000, 4_000);
  } catch {
    return false;
  }
};

const recipientsFor = (wallets: PreprodWallet[], tag: string, payout: number): PayoutRecipient[] =>
  wallets.flatMap(({ address, keyIndex }) =>
    Array.from({ length: ROWS_PER_ADDRESS }, (_, row) => ({
      stakeKey: `test_${tag}_${keyIndex}_${row}` as StakeKey,
      address,
      payout,
    })),
  );

/** Sweeps in groups, so no sweep TX outgrows maxTxSize. */
const sweepBack = async (wallets: PreprodWallet[], to: string) => {
  for (let i = 0; i < wallets.length; i += 20) {
    const sweep = await sweepWalletsTo(wallets.slice(i, i + 20), to, provider);
    if (sweep) {
      console.log(`Swept ${sweep.lovelace} lovelace from ${sweep.inputs} UTxOs back to the fixture: ${cardanoscan(sweep.txHash)}`);
      await confirm(sweep.txHash);
    }
  }
};

describe.skipIf(skip)("runBatchedPayout with bulk signing on Cardano preprod", () => {
  it("pays 360 recipients in ADA and in a token from the fragmented NFT wallet, each chain signed in one signTxs call", async () => {
    if (fundingSource.kind !== "mnemonic") throw new Error("Needs PREPROD_TEST_WALLET_MNEMONIC");
    console.log(`Using chain provider: ${providerName}`);
    const payer = await getPreprodPayer({ provider, source: fundingSource, minLovelace: 20_000_000 });
    const mnemonic = payer.mnemonic;

    const state = await ensureFragmentedNftWallet({ provider, payer, mnemonic, log: console.log });
    console.log(describeFixture(state));
    const token = await ensureFixtureToken({ provider, mnemonic, log: console.log });
    const fixture = await createPreprodWallet(mnemonic, { provider, keyIndex: FIXTURE_KEY_INDEX });

    const recipientWallets: PreprodWallet[] = [];
    for (let k = FIRST_RECIPIENT_KEY; k < FIRST_RECIPIENT_KEY + ADDRESSES; k += 1) {
      recipientWallets.push(await createPreprodWallet(mnemonic, { provider, keyIndex: k }));
    }
    // Sweeping a recipient empties it: never let that be the fixture or the payer.
    expect(recipientWallets.map((w) => w.address)).not.toContain(fixture.address);
    expect(recipientWallets.map((w) => w.address)).not.toContain(payer.address);
    // Leftovers of an earlier failed run go back first, so the checks below count this run only.
    await sweepBack(recipientWallets, fixture.address);

    const held = (await provider.getUtxos(Address.fromBech32(fixture.address))).reduce((s, u) => s + u.assets.lovelace, 0n);
    if (held < FIXTURE_MIN_LOVELACE) {
      const send = FIXTURE_MIN_LOVELACE - held + 50_000_000n;
      // From the payer's largest ADA-only UTxO: its other UTxOs may carry many assets.
      const plain = (await provider.getUtxos(Address.fromBech32(payer.address))).filter((u) => Assets.getUnits(u.assets).length === 1);
      const [largest] = plain.sort((x, y) => (x.assets.lovelace < y.assets.lovelace ? 1 : -1));
      if (!largest || largest.assets.lovelace < send + 2_000_000n) throw new Error(`Payer ${payer.address} has no ADA-only UTxO above ${send} lovelace`);
      const built = await payer.client
        .newTx()
        .payToAddress({ address: Address.fromBech32(fixture.address), assets: Assets.fromLovelace(send) })
        .build({ availableUtxos: [largest] });
      const txHash = TransactionHash.toHex(await (await built.sign()).submit());
      console.log(`Topped up the fixture with ${send} lovelace: ${cardanoscan(txHash)}`);
      await confirm(txHash);
    }

    const { maxTxSize } = await provider.getProtocolParameters();
    const runPayout = async (tag: string, tokenId: string, payout: number) => {
      const wallet = await createPreprodCip30Wallet({ mnemonic, keyIndex: FIXTURE_KEY_INDEX, provider });
      expect(wallet.address).toBe(fixture.address);
      const recipients = recipientsFor(recipientWallets, tag, payout);
      const recorded: string[] = [];
      const result: RunBatchedPayoutResult = await runBatchedPayout({
        wallet: wallet.api,
        recipients,
        tokenId,
        devFee: null,
        getProtocolParams: async () => fromEvolutionProtocolParams(await provider.getProtocolParameters()),
        getTipSlot: createPreprodTipSlot(),
        confirmTx: confirm,
        isTxOnChain,
        onBatchSubmitted: ({ txHash }) => {
          recorded.push(txHash);
        },
      });
      expect(result.error, result.error).toBeUndefined();
      expect(result.ended).toBe(true);
      expect(result.txHashes.length).toBeGreaterThanOrEqual(2);
      // One wallet approval covered the whole chain.
      expect(wallet.signRequests).toEqual([{ kind: "bulk", txs: result.txHashes.length }]);
      expect(result.signing).toMatchObject({ bulkCalls: 1, singleCalls: 0, sequentialFallback: false });
      expect(recorded).toEqual(result.txHashes);
      expect(result.paidRecipients).toHaveLength(recipients.length);

      console.log(`${tag}: ${recipients.length} recipients in ${result.txHashes.length} TXs, one signTxs call (${JSON.stringify(wallet.signRequests)})`);
      for (const txHash of result.txHashes) {
        const size = wallet.submittedSizes.get(txHash)!;
        const paidHere = result.paidRecipients.filter((p) => p.txHash === txHash).length;
        expect(size).toBeLessThanOrEqual(maxTxSize);
        console.log(`  ${txHash} ${size}/${maxTxSize} B, ${paidHere} recipients ${cardanoscan(txHash)}`);
      }

      // On chain: each address holds exactly its rows' payouts, each in the TX recorded for that row.
      const addressOf = new Map(recipients.map((r) => [r.stakeKey, r.address]));
      const atRecipients = await Promise.all(recipientWallets.map((w) => provider.getUtxos(Address.fromBech32(w.address))));
      atRecipients.forEach((utxos, i) => {
        const address = recipientWallets[i].address;
        const paid = utxos.filter((u) =>
          tokenId === "lovelace"
            ? u.assets.lovelace === BigInt(payout) && Assets.getUnits(u.assets).length === 1
            : Assets.getUnits(u.assets).includes(tokenId) && Assets.getByUnit(u.assets, tokenId) === BigInt(payout),
        );
        const onChain = paid.map((u) => TransactionHash.toHex(u.transactionId)).sort();
        const recordedForAddress = result.paidRecipients.filter((p) => addressOf.get(p.stakeKey) === address).map((p) => p.txHash).sort();
        expect(onChain, `${address} payouts`).toHaveLength(ROWS_PER_ADDRESS);
        expect(onChain, `${address} payout TXs`).toEqual(recordedForAddress);
      });
      return result;
    };

    try {
      await runPayout("ada", "lovelace", PAYOUT_LOVELACE);
      await sweepBack(recipientWallets, fixture.address);
      await runPayout("token", token.unit, PAYOUT_TOKENS);
    } finally {
      await sweepBack(recipientWallets, fixture.address).catch((e) => console.error("Sweep back failed:", e));
    }
  });
});
