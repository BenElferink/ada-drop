import { describe, expect, it } from "vitest";
import { createPreprodWallet, getPreprodPayer, resolveFundingSource } from "./fundWalletFromFaucet";
import {
  DEFAULT_FRAGMENTED_SHAPE,
  FIXTURE_KEY_INDEX,
  MIN_BUNDLE_VALUE_BYTES,
  describeFixture,
  ensureFragmentedNftWallet,
} from "./preprodFixture";
import { createPreprodProvider } from "./preprodProvider";

const { provider, name: providerName } = createPreprodProvider();
const fundingSource = resolveFundingSource();
const skip = fundingSource.kind !== "mnemonic" && process.env.REQUIRE_TESTNET_SECRETS !== "1";

describe.skipIf(skip)("fragmented NFT-heavy fixture wallet on Cardano preprod", () => {
  it("is in shape: 300+ native assets and many dust UTxOs (tops up only what is missing)", async () => {
    if (fundingSource.kind !== "mnemonic") throw new Error("The fixture needs PREPROD_TEST_WALLET_MNEMONIC");
    console.log(`Using chain provider: ${providerName}`);

    const payer = await getPreprodPayer({ provider, source: fundingSource, minLovelace: 20_000_000 });
    const state = await ensureFragmentedNftWallet({
      provider,
      payer,
      mnemonic: payer.mnemonic,
      log: console.log,
    });

    const fixture = await createPreprodWallet(payer.mnemonic, { provider, keyIndex: FIXTURE_KEY_INDEX });
    console.log(describeFixture(state));
    expect(state.address).toBe(fixture.address);
    expect(state.assetUnits.length).toBeGreaterThanOrEqual(DEFAULT_FRAGMENTED_SHAPE.assets);
    expect(state.assetUnits.length).toBeGreaterThan(300);
    expect(state.dustUtxoCount).toBeGreaterThanOrEqual(DEFAULT_FRAGMENTED_SHAPE.dustUtxos);
    // Near-maxValueSize bundles (5,000 B): spending one forces the planner to split change.
    expect(state.bundleUtxos.length).toBeGreaterThanOrEqual(DEFAULT_FRAGMENTED_SHAPE.bundleUtxos);
    for (const b of state.bundleUtxos) {
      expect(b.valueBytes).toBeGreaterThanOrEqual(MIN_BUNDLE_VALUE_BYTES);
      expect(b.valueBytes).toBeLessThan(5_000);
    }

    // Second call is a pure read: nothing is minted twice.
    const again = await ensureFragmentedNftWallet({ provider, payer, mnemonic: payer.mnemonic });
    expect(again.txHashes).toEqual([]);
    expect(again.assetUnits).toEqual(state.assetUnits);
  });
});
