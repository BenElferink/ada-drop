import { Address, Assets, NativeScripts, Script, ScriptHash, TransactionHash } from '@evolution-sdk/evolution'
import { confirmTxOnChain } from './confirmTxOnChain'
import {
  assertPreprodAddress,
  createPreprodWallet,
  getWalletLovelace,
  type PreprodWallet,
} from './fundWalletFromFaucet'
import type { ChainProvider } from './preprodProvider'

/**
 * Fixture for the fully packed payout tests (#146): a preprod wallet in the fragmented, NFT-heavy
 * shape that used to break the Mesh builder: many dust UTxOs plus 300+ native assets spread over
 * many UTxOs, all minted under a native-script policy of the fixture key itself.
 *
 * The fixture is a derived key of the test mnemonic (`m/1852'/1815'/0'/0/FIXTURE_KEY_INDEX`), so it
 * stays out of the way of the payout test (key 0 pays, keys 1..5 receive) and costs nothing but
 * fees to keep. `ensureFragmentedNftWallet` is idempotent: it counts what is on chain and tops up
 * only what is missing (it never mints a name twice), so every run after the first is a read.
 *
 * Preprod only: it needs a preprod provider and a preprod payer, and every address is checked.
 */

export const FIXTURE_KEY_INDEX = 50

export type FragmentedWalletShape = {
  /** Distinct native assets (1 each), named `AdaDropFixture0001`... under the fixture policy. */
  assets: number
  /** Assets per NFT UTxO. */
  assetsPerUtxo: number
  /** ADA-only UTxOs of `dustLovelace` each. */
  dustUtxos: number
  dustLovelace: bigint
  /** UTxOs each holding `assetsPerBundle` assets with 32-byte names: a value near `maxValueSize` (5,000 B). */
  bundleUtxos: number
  assetsPerBundle: number
}

export const DEFAULT_FRAGMENTED_SHAPE: FragmentedWalletShape = {
  assets: 320,
  assetsPerUtxo: 4,
  dustUtxos: 80,
  dustLovelace: 1_000_000n,
  // 120 assets × (32-byte name + quantity) ≈ 4.2 kB serialized, under the 5 kB cap but past 4 kB
  bundleUtxos: 2,
  assetsPerBundle: 120,
}

/** Smallest serialized output value a bundle UTxO must have to count as near `maxValueSize`. */
export const MIN_BUNDLE_VALUE_BYTES = 4_000

/** Mints and dust outputs per TX, small enough for the 16 kB limit with room to spare. */
const ASSETS_PER_MINT_TX = 40
const DUST_PER_TX = 40
/** Lovelace each NFT UTxO is funded with (above its min-UTxO, which the builder tops up if needed). */
const NFT_UTXO_LOVELACE = 2_000_000n
const FEE_BUFFER_LOVELACE = 20_000_000n
/** A ~4 kB value needs ~18 ADA of min-UTxO; funded with headroom. */
const BUNDLE_UTXO_LOVELACE = 25_000_000n

const assetNameHex = (n: number): string => Buffer.from(`AdaDropFixture${String(n).padStart(4, '0')}`).toString('hex')
/** 32-byte (the maximum) asset name of asset `n` in bundle `b`. */
const bundleNameHex = (b: number, n: number): string =>
  Buffer.from(`AdaDropBundle${b}_${String(n).padStart(3, '0')}`.padEnd(32, 'x')).toString('hex')
const BUNDLE_NAME_HEX_LENGTH = 64

export type FixtureState = {
  address: string
  policyId: string
  /** Fixture assets on chain, as `policyId + nameHex` units. */
  assetUnits: string[]
  utxoCount: number
  /** UTxOs holding only lovelace. */
  dustUtxoCount: number
  /** UTxOs holding fixture assets. */
  nftUtxoCount: number
  lovelace: number
  /** UTxOs holding 100+ long-named fixture assets, with the CBOR size of their output value. */
  bundleUtxos: { txHash: string; index: number; assetCount: number; valueBytes: number }[]
}

const policyOf = (keyHash: Uint8Array) => {
  const script = NativeScripts.makeScriptPubKey(keyHash)
  return { script, policyId: ScriptHash.toHex(ScriptHash.fromScript(script)) }
}

const paymentKeyHash = (address: string): Uint8Array => {
  const credential = Address.fromBech32(address).paymentCredential
  if (credential._tag !== 'KeyHash') throw new Error('Fixture address must be a key address')
  return credential.hash
}

/** Reads the fixture wallet's current shape from chain. */
export const readFixtureState = async (fixture: PreprodWallet, provider: ChainProvider): Promise<FixtureState> => {
  const { policyId } = policyOf(paymentKeyHash(fixture.address))
  const utxos = await provider.getUtxos(Address.fromBech32(fixture.address))
  const units = new Set<string>()
  let dust = 0
  let nft = 0
  const bundles: FixtureState['bundleUtxos'] = []
  for (const utxo of utxos) {
    const own = Assets.getUnits(utxo.assets).filter((u) => u !== 'lovelace' && u.startsWith(policyId))
    own.forEach((u) => units.add(u))
    const long = own.filter((u) => u.length - policyId.length === BUNDLE_NAME_HEX_LENGTH)
    if (long.length >= MIN_BUNDLE_ASSETS) {
      bundles.push({
        txHash: TransactionHash.toHex(utxo.transactionId),
        index: Number(utxo.index),
        assetCount: long.length,
        valueBytes: Assets.toCBORBytes(utxo.assets).length,
      })
    }
    if (own.length) nft += 1
    else if (Assets.getUnits(utxo.assets).every((u) => u === 'lovelace')) dust += 1
  }
  return {
    address: fixture.address,
    policyId,
    assetUnits: [...units].sort(),
    utxoCount: utxos.length,
    dustUtxoCount: dust,
    nftUtxoCount: nft,
    lovelace: Number(utxos.reduce((sum, u) => sum + u.assets.lovelace, 0n)),
    bundleUtxos: bundles,
  }
}

/** A UTxO counts as a bundle from this many long-named assets. */
const MIN_BUNDLE_ASSETS = 100

/** One line per bundle UTxO with its serialized value size, for the fixture summary. */
export const describeFixture = (state: FixtureState): string =>
  `Fixture ${state.address}: ${state.utxoCount} UTxOs (${state.dustUtxoCount} dust, ${state.nftUtxoCount} with assets), ` +
  `${state.assetUnits.length} assets, ${state.lovelace} lovelace; policy ${state.policyId}; ` +
  `bundle UTxOs: ${state.bundleUtxos.map((b) => `${b.txHash}#${b.index} ${b.assetCount} assets ${b.valueBytes} B`).join(', ') || 'none'}`

export type EnsureFragmentedWalletOptions = {
  provider: ChainProvider
  /** Funds the fixture when it lacks tADA (the reusable test wallet, key 0). */
  payer: PreprodWallet
  mnemonic: string[]
  shape?: FragmentedWalletShape
  keyIndex?: number
  log?: (message: string) => void
}

/** Submits a built TX and waits until it is on chain, so the next TX can spend its change. */
const submitAndConfirm = async (
  provider: ChainProvider,
  built: { sign: () => Promise<{ submit: () => Promise<TransactionHash.TransactionHash> }> }
): Promise<string> => {
  const submitted = await (await built.sign()).submit()
  const txHash = TransactionHash.toHex(submitted)
  await confirmTxOnChain(txHash, { provider, postConfirmDelayMs: 3_000, pollIntervalMs: 3_000, timeoutMs: 240_000 })
  return txHash
}

/**
 * Brings the fixture wallet up to `shape` and returns its state. Tops up only what is missing, so a
 * complete fixture costs three provider reads and no TX. Throws with the address to fund when the
 * payer cannot cover a top-up.
 */
export const ensureFragmentedNftWallet = async (
  options: EnsureFragmentedWalletOptions
): Promise<FixtureState & { txHashes: string[] }> => {
  const { provider, payer, mnemonic, shape = DEFAULT_FRAGMENTED_SHAPE, keyIndex = FIXTURE_KEY_INDEX, log = () => {} } = options
  if (keyIndex === payer.keyIndex) throw new Error('The fixture must not be the payer key')

  const fixture = await createPreprodWallet(mnemonic, { provider, keyIndex })
  assertPreprodAddress(fixture.address)
  const { script, policyId } = policyOf(paymentKeyHash(fixture.address))

  const state = await readFixtureState(fixture, provider)
  const have = new Set(state.assetUnits)
  const missingNames: number[] = []
  for (let n = 1; n <= shape.assets; n += 1) if (!have.has(policyId + assetNameHex(n))) missingNames.push(n)
  const missingDust = Math.max(0, shape.dustUtxos - state.dustUtxoCount)
  const missingBundles = Math.max(0, shape.bundleUtxos - state.bundleUtxos.length)
  const txHashes: string[] = []

  if (!missingNames.length && !missingDust && !missingBundles) {
    log(`Fixture ${fixture.address} already complete: ${state.utxoCount} UTxOs, ${have.size} assets`)
    return { ...state, txHashes }
  }

  const toAddress = Address.fromBech32(fixture.address)

  // 1. Fund the fixture for everything it still has to create.
  const nftUtxos = Math.ceil(missingNames.length / shape.assetsPerUtxo)
  const need =
    BigInt(missingDust) * shape.dustLovelace +
    BigInt(nftUtxos) * NFT_UTXO_LOVELACE +
    BigInt(missingBundles) * BUNDLE_UTXO_LOVELACE +
    FEE_BUFFER_LOVELACE
  // Every step builds from the largest ADA-only UTxO (see buildFromChange), so that one must cover `need`.
  const plainNow = (await provider.getUtxos(Address.fromBech32(fixture.address))).filter((u) =>
    Assets.getUnits(u.assets).every((x) => x === 'lovelace')
  )
  const held = plainNow.reduce((max, u) => (u.assets.lovelace > max ? u.assets.lovelace : max), 0n)
  if (held < need) {
    const send = need
    const payerLovelace = BigInt(await getWalletLovelace(payer))
    if (payerLovelace < send + FEE_BUFFER_LOVELACE) {
      throw new Error(
        `Fixture top-up needs ${send} lovelace but payer ${payer.address} holds ${payerLovelace}. ` +
          `Fund the payer at the preprod faucet first.`
      )
    }
    const funding = await payer.client
      .newTx()
      .payToAddress({ address: Address.fromBech32(fixture.address), assets: Assets.fromLovelace(send) })
      .build()
    const txHash = await submitAndConfirm(provider, funding)
    txHashes.push(txHash)
    log(`Funded fixture with ${send} lovelace: ${txHash}`)
  }

  // Build from the largest ADA-only UTxO (the change), so coin selection never re-spends the dust
  // and assets already created. Needs a recent read: every step confirms before the next.
  const buildFromChange = async (tx: ReturnType<PreprodWallet['client']['newTx']>) => {
    const plain = (await provider.getUtxos(toAddress)).filter((u) => Assets.getUnits(u.assets).every((x) => x === 'lovelace'))
    const [largest] = plain.sort((x, y) => (x.assets.lovelace < y.assets.lovelace ? 1 : -1))
    if (!largest) throw new Error(`Fixture ${fixture.address} has no ADA-only UTxO to build from`)
    return tx.build({ availableUtxos: [largest] })
  }

  // 2. Mint the missing assets in batches, each spread over `assetsPerUtxo`-sized UTxOs.
  for (let i = 0; i < missingNames.length; i += ASSETS_PER_MINT_TX) {
    const batch = missingNames.slice(i, i + ASSETS_PER_MINT_TX)
    let tx = fixture.client
      .newTx()
      .attachScript({ script: script as Script.Script })
      .mintAssets({
        assets: Assets.fromRecord(Object.fromEntries(batch.map((n) => [policyId + assetNameHex(n), 1n]))),
      })
    for (let j = 0; j < batch.length; j += shape.assetsPerUtxo) {
      const group = batch.slice(j, j + shape.assetsPerUtxo)
      tx = tx.payToAddress({
        address: toAddress,
        assets: Assets.fromRecord({
          lovelace: NFT_UTXO_LOVELACE,
          ...Object.fromEntries(group.map((n) => [policyId + assetNameHex(n), 1n])),
        }),
        autoMinUtxo: true,
      })
    }
    const txHash = await submitAndConfirm(provider, await buildFromChange(tx))
    txHashes.push(txHash)
    log(`Minted ${batch.length} assets (${i + batch.length}/${missingNames.length}): ${txHash}`)
  }

  // 3. Bundles: one TX each mints `assetsPerBundle` long-named assets into a single UTxO.
  let nextBundle = 1
  for (let made = 0; made < missingBundles; made += 1) {
    while (have.has(policyId + bundleNameHex(nextBundle, 1))) nextBundle += 1
    const names = Array.from({ length: shape.assetsPerBundle }, (_, i) => policyId + bundleNameHex(nextBundle, i + 1))
    const record = Object.fromEntries(names.map((u) => [u, 1n]))
    const tx = fixture.client
      .newTx()
      .attachScript({ script: script as Script.Script })
      .mintAssets({ assets: Assets.fromRecord(record) })
      .payToAddress({
        address: toAddress,
        assets: Assets.fromRecord({ lovelace: BUNDLE_UTXO_LOVELACE, ...record }),
        autoMinUtxo: true,
      })
    const txHash = await submitAndConfirm(provider, await buildFromChange(tx))
    txHashes.push(txHash)
    have.add(names[0])
    log(`Minted bundle ${nextBundle} (${shape.assetsPerBundle} assets, 32-byte names): ${txHash}`)
  }

  // 4. Dust: ADA-only UTxOs.
  for (let left = missingDust; left > 0; left -= DUST_PER_TX) {
    let tx = fixture.client.newTx()
    for (let k = 0; k < Math.min(left, DUST_PER_TX); k += 1) {
      tx = tx.payToAddress({ address: toAddress, assets: Assets.fromLovelace(shape.dustLovelace) })
    }
    const txHash = await submitAndConfirm(provider, await buildFromChange(tx))
    txHashes.push(txHash)
    log(`Created ${Math.min(left, DUST_PER_TX)} dust UTxOs: ${txHash}`)
  }

  return { ...(await readFixtureState(fixture, provider)), txHashes }
}

/** Fungible token of the fixture policy, for the token payout test (#146). */
export const FIXTURE_TOKEN_NAME_HEX = Buffer.from('AdaDropFixtureFT').toString('hex')
const FIXTURE_TOKEN_SUPPLY = 1_000_000_000n

/**
 * Makes sure the fixture holds the fungible fixture token (`AdaDropFixtureFT`, 1e9 units, minted
 * once). Payout tests sweep it back to the fixture, so later runs are a read. Returns its unit.
 */
export const ensureFixtureToken = async (options: {
  provider: ChainProvider
  mnemonic: string[]
  keyIndex?: number
  log?: (message: string) => void
}): Promise<{ unit: string; held: bigint; txHash: string | null }> => {
  const { provider, mnemonic, keyIndex = FIXTURE_KEY_INDEX, log = () => {} } = options
  const fixture = await createPreprodWallet(mnemonic, { provider, keyIndex })
  assertPreprodAddress(fixture.address)
  const { script, policyId } = policyOf(paymentKeyHash(fixture.address))
  const unit = policyId + FIXTURE_TOKEN_NAME_HEX
  const toAddress = Address.fromBech32(fixture.address)
  const utxos = await provider.getUtxos(toAddress)
  const held = utxos.reduce((sum, u) => sum + (Assets.getUnits(u.assets).includes(unit) ? Assets.getByUnit(u.assets, unit) : 0n), 0n)
  if (held > 0n) {
    log(`Fixture token ${unit}: ${held} held`)
    return { unit, held, txHash: null }
  }
  const plain = utxos.filter((u) => Assets.getUnits(u.assets).every((x) => x === 'lovelace'))
  const [largest] = plain.sort((x, y) => (x.assets.lovelace < y.assets.lovelace ? 1 : -1))
  if (!largest) throw new Error(`Fixture ${fixture.address} has no ADA-only UTxO to mint from`)
  const built = await fixture.client
    .newTx()
    .attachScript({ script: script as Script.Script })
    .mintAssets({ assets: Assets.fromRecord({ [unit]: FIXTURE_TOKEN_SUPPLY }) })
    .payToAddress({ address: toAddress, assets: Assets.fromRecord({ lovelace: 2_000_000n, [unit]: FIXTURE_TOKEN_SUPPLY }), autoMinUtxo: true })
    .build({ availableUtxos: [largest] })
  const txHash = await submitAndConfirm(provider, built)
  log(`Minted ${FIXTURE_TOKEN_SUPPLY} fixture tokens ${unit}: ${txHash}`)
  return { unit, held: FIXTURE_TOKEN_SUPPLY, txHash }
}
