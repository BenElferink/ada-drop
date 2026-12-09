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
}

export const DEFAULT_FRAGMENTED_SHAPE: FragmentedWalletShape = {
  assets: 320,
  assetsPerUtxo: 4,
  dustUtxos: 80,
  dustLovelace: 1_000_000n,
}

/** Mints and dust outputs per TX, small enough for the 16 kB limit with room to spare. */
const ASSETS_PER_MINT_TX = 40
const DUST_PER_TX = 40
/** Lovelace each NFT UTxO is funded with (above its min-UTxO, which the builder tops up if needed). */
const NFT_UTXO_LOVELACE = 2_000_000n
const FEE_BUFFER_LOVELACE = 20_000_000n

const assetNameHex = (n: number): string => Buffer.from(`AdaDropFixture${String(n).padStart(4, '0')}`).toString('hex')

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
  for (const utxo of utxos) {
    const own = Assets.getUnits(utxo.assets).filter((u) => u !== 'lovelace' && u.startsWith(policyId))
    own.forEach((u) => units.add(u))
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
  }
}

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
  const txHashes: string[] = []

  if (!missingNames.length && !missingDust) {
    log(`Fixture ${fixture.address} already complete: ${state.utxoCount} UTxOs, ${have.size} assets`)
    return { ...state, txHashes }
  }

  // 1. Fund the fixture for everything it still has to create.
  const nftUtxos = Math.ceil(missingNames.length / shape.assetsPerUtxo)
  const need =
    BigInt(missingDust) * shape.dustLovelace + BigInt(nftUtxos) * NFT_UTXO_LOVELACE + FEE_BUFFER_LOVELACE
  const held = BigInt(await getWalletLovelace(fixture))
  if (held < need) {
    const send = need - held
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

  const toAddress = Address.fromBech32(fixture.address)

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
    const txHash = await submitAndConfirm(provider, await tx.build())
    txHashes.push(txHash)
    log(`Minted ${batch.length} assets (${i + batch.length}/${missingNames.length}): ${txHash}`)
  }

  // 3. Dust: ADA-only UTxOs.
  for (let left = missingDust; left > 0; left -= DUST_PER_TX) {
    let tx = fixture.client.newTx()
    for (let k = 0; k < Math.min(left, DUST_PER_TX); k += 1) {
      tx = tx.payToAddress({ address: toAddress, assets: Assets.fromLovelace(shape.dustLovelace) })
    }
    const txHash = await submitAndConfirm(provider, await tx.build())
    txHashes.push(txHash)
    log(`Created ${Math.min(left, DUST_PER_TX)} dust UTxOs: ${txHash}`)
  }

  return { ...(await readFixtureState(fixture, provider)), txHashes }
}
