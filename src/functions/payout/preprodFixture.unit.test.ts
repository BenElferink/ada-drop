import { describe, expect, it, vi } from 'vitest'
import { Address, Assets, PrivateKey, TransactionHash, UTxO } from '@evolution-sdk/evolution'
import { createPreprodWallet } from './fundWalletFromFaucet'
import {
  DEFAULT_FRAGMENTED_SHAPE,
  MIN_BUNDLE_VALUE_BYTES,
  describeFixture,
  ensureFragmentedNftWallet,
  readFixtureState,
} from './preprodFixture'
import { createPreprodProvider } from './preprodProvider'

const words = PrivateKey.generateMnemonic(256).split(' ')
const { provider: base } = createPreprodProvider({})

const nameHex = (n: number) => Buffer.from(`AdaDropFixture${String(n).padStart(4, '0')}`).toString('hex')

/** A provider whose chain holds exactly `utxos` (and rejects any attempt to build or submit). */
const providerWith = (utxos: (policyId: string) => { lovelace: bigint; units?: string[] }[]) => {
  const provider = Object.assign(Object.create(base), {
    getUtxos: vi.fn(async (address: Address.Address) => {
      const policyId = policyIdOf(address)
      return utxos(policyId).map(
        (u, i) =>
          new UTxO.UTxO({
            transactionId: TransactionHash.fromHex('ab'.repeat(32)),
            index: BigInt(i),
            address,
            assets: Assets.fromRecord({ lovelace: u.lovelace, ...Object.fromEntries((u.units ?? []).map((x) => [x, 1n])) }),
          })
      )
    }),
  })
  return provider as typeof base & { getUtxos: ReturnType<typeof vi.fn> }
}

import { NativeScripts, ScriptHash } from '@evolution-sdk/evolution'
const policyIdOf = (address: Address.Address) =>
  ScriptHash.toHex(ScriptHash.fromScript(NativeScripts.makeScriptPubKey(address.paymentCredential.hash)))

describe('readFixtureState / ensureFragmentedNftWallet', () => {
  it('counts dust, NFT UTxOs and distinct fixture assets', async () => {
    const provider = providerWith((policy) => [
      { lovelace: 1_000_000n },
      { lovelace: 5_000_000n },
      { lovelace: 2_000_000n, units: [policy + nameHex(1), policy + nameHex(2)] },
      { lovelace: 2_000_000n, units: [policy + nameHex(2), 'ee'.repeat(28) + '41'] }, // a foreign policy asset is not ours
    ])
    const fixture = await createPreprodWallet(words, { provider, keyIndex: 50 })
    const state = await readFixtureState(fixture, provider)

    expect(state).toMatchObject({ utxoCount: 4, dustUtxoCount: 2, nftUtxoCount: 2, lovelace: 10_000_000 })
    expect(state.assetUnits).toHaveLength(2)
  })

  it('does nothing when the fixture is already complete', async () => {
    const shape = { assets: 6, assetsPerUtxo: 3, dustUtxos: 2, dustLovelace: 1_000_000n, bundleUtxos: 0, assetsPerBundle: 120 }
    const provider = providerWith((policy) => [
      { lovelace: 1_000_000n },
      { lovelace: 1_000_000n },
      { lovelace: 2_000_000n, units: [1, 2, 3].map((n) => policy + nameHex(n)) },
      { lovelace: 2_000_000n, units: [4, 5, 6].map((n) => policy + nameHex(n)) },
    ])
    const payer = await createPreprodWallet(words, { provider })
    const log = vi.fn()

    const result = await ensureFragmentedNftWallet({ provider, payer, mnemonic: words, shape, log })
    expect(result.txHashes).toEqual([])
    expect(result.assetUnits).toHaveLength(6)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('already complete'))
  })

  it('refuses the payer key as the fixture and asks for funds when the payer is empty', async () => {
    const provider = providerWith(() => [])
    const payer = await createPreprodWallet(words, { provider })
    await expect(ensureFragmentedNftWallet({ provider, payer, mnemonic: words, keyIndex: 0 })).rejects.toThrow(/payer key/)
    await expect(ensureFragmentedNftWallet({ provider, payer, mnemonic: words })).rejects.toThrow(/Fund the payer/)
  })

  it('detects bundle UTxOs with their serialized value size, and tops up a missing one', async () => {
    const bundleName = (n: number) =>
      Buffer.from(`AdaDropBundle1_${String(n).padStart(3, '0')}`.padEnd(32, 'x')).toString('hex')
    const provider = providerWith((policy) => [
      { lovelace: 25_000_000n, units: Array.from({ length: 120 }, (_, i) => policy + bundleName(i + 1)) },
    ])
    const fixture = await createPreprodWallet(words, { provider, keyIndex: 50 })
    const state = await readFixtureState(fixture, provider)

    expect(state.bundleUtxos).toHaveLength(1)
    expect(state.bundleUtxos[0]).toMatchObject({ assetCount: 120 })
    expect(state.bundleUtxos[0].valueBytes).toBeGreaterThanOrEqual(MIN_BUNDLE_VALUE_BYTES)
    expect(describeFixture(state)).toContain(`${state.bundleUtxos[0].valueBytes} B`)

    // The default shape wants 2 bundles, so the one on chain is not enough: it tries to top up (and the payer is empty).
    const payer = await createPreprodWallet(words, { provider })
    await expect(ensureFragmentedNftWallet({ provider, payer, mnemonic: words })).rejects.toThrow(/Fund the payer/)
  })

  it('defaults to a shape past the 300-asset mark with many dust UTxOs', () => {
    expect(DEFAULT_FRAGMENTED_SHAPE.assets).toBeGreaterThan(300)
    expect(DEFAULT_FRAGMENTED_SHAPE.dustUtxos).toBeGreaterThanOrEqual(50)
    expect(DEFAULT_FRAGMENTED_SHAPE.bundleUtxos).toBeGreaterThanOrEqual(2)
  })
})
