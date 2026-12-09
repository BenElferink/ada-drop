import { Address, PrivateKey, TransactionHash, UTxO, type Client as EvolutionClient } from '@evolution-sdk/evolution'
import { bech32 } from 'bech32'
import { sleep } from '@/functions/sleep'
import type { ChainProvider } from './preprodProvider'

/**
 * Funding for the live preprod payout test (Evolution SDK, no Mesh).
 *
 * Primary: a reusable, pre-funded preprod wallet whose mnemonic comes from
 * `PREPROD_TEST_WALLET_MNEMONIC` (create it with `npx tsx scripts/new-preprod-test-wallet.ts`).
 * The test pays addresses derived from that same mnemonic and sweeps them back, so a run
 * only spends fees and one faucet top-up lasts for thousands of runs.
 *
 * Fallback: with `CARDANO_PREPROD_FAUCET_API_KEY` (an individually issued faucet key), brew a
 * throwaway wallet and fund it from the faucet API.
 *
 * Everything here is preprod only: wallets come from a preprod client (network id 0) and every
 * address is checked to be a testnet address before it is used.
 */

export const PREPROD_TEST_WALLET_MNEMONIC_ENV = 'PREPROD_TEST_WALLET_MNEMONIC'
export const PREPROD_FAUCET_API_KEY_ENV = 'CARDANO_PREPROD_FAUCET_API_KEY'
export const PREPROD_FAUCET_SEND_MONEY_URL = 'https://faucet.preprod.world.dev.cardano.org/send-money'
export const PREPROD_FAUCET_WEB_URL = 'https://docs.cardano.org/cardano-testnets/tools/faucet/'

const PREPROD_NETWORK_ID = 0

/** Throws unless `address` is a Cardano testnet (network id 0) Shelley address. */
export const assertPreprodAddress = (address: string): void => {
  let networkId: number
  try {
    const { prefix, words } = bech32.decode(address, 1023)
    if (prefix !== 'addr_test') throw new Error(`prefix ${prefix}`)
    networkId = bech32.fromWords(words)[0] & 0x0f
  } catch (error) {
    throw new Error(`Refusing non-preprod address ${address}: ${(error as Error).message}`)
  }
  if (networkId !== PREPROD_NETWORK_ID) {
    throw new Error(`Refusing address ${address}: network id ${networkId}, expected ${PREPROD_NETWORK_ID} (preprod)`)
  }
}

/** Splits a mnemonic from env (spaces, newlines or commas) into words; never logs it. */
export const parseMnemonic = (raw: string): string[] => {
  const words = raw
    .trim()
    .replace(/^["']|["']$/g, '')
    .split(/[\s,]+/)
    .filter(Boolean)
  if (![12, 15, 24].includes(words.length)) {
    throw new Error(`${PREPROD_TEST_WALLET_MNEMONIC_ENV} must hold 12, 15 or 24 words (got ${words.length})`)
  }
  return words
}

export type PreprodWallet = {
  /** Evolution signing client (preprod chain, with the provider if one was given). */
  client: EvolutionClient.SigningClient
  address: string
  keyIndex: number
}

/** A preprod signing wallet for `words` at `m/1852'/1815'/accountIndex'/0/keyIndex`; checks it is on preprod. */
export const createPreprodWallet = async (
  words: string[],
  opts: { provider: ChainProvider; accountIndex?: number; keyIndex?: number }
): Promise<PreprodWallet> => {
  if (opts.provider.chain.id !== PREPROD_NETWORK_ID || opts.provider.chain.networkMagic !== 1) {
    throw new Error(`Provider chain ${opts.provider.chain.name} is not preprod`)
  }
  const keyIndex = opts.keyIndex ?? 0
  const client = opts.provider.withSeed({
    mnemonic: words.join(' '),
    accountIndex: opts.accountIndex ?? 0,
    paymentIndex: keyIndex,
    addressType: 'Base',
  })
  const address = Address.toBech32(await client.address())
  assertPreprodAddress(address)
  return { client, address, keyIndex }
}

export type PreprodPayer = PreprodWallet & {
  /** Kept in memory only, to derive the test's own recipient wallets. Never log it. */
  mnemonic: string[]
  lovelace: number
  source: 'mnemonic' | 'faucet'
}

export type FundingSource =
  | { kind: 'mnemonic'; words: string[] }
  | { kind: 'faucet'; apiKey: string }
  | { kind: 'none'; reason: string }

/** Picks the funding source from env: the test wallet mnemonic first, then a faucet API key. */
export const resolveFundingSource = (env: Record<string, string | undefined> = process.env): FundingSource => {
  const rawMnemonic = env[PREPROD_TEST_WALLET_MNEMONIC_ENV]
  if (rawMnemonic?.trim()) return { kind: 'mnemonic', words: parseMnemonic(rawMnemonic) }

  const apiKey = env[PREPROD_FAUCET_API_KEY_ENV]
  if (apiKey?.trim()) return { kind: 'faucet', apiKey: apiKey.trim() }

  return {
    kind: 'none',
    reason:
      `Neither ${PREPROD_TEST_WALLET_MNEMONIC_ENV} nor ${PREPROD_FAUCET_API_KEY_ENV} is set. ` +
      `Create a reusable preprod test wallet with \`npx tsx scripts/new-preprod-test-wallet.ts\`, ` +
      `fund the printed address at ${PREPROD_FAUCET_WEB_URL}, then re-run (see docs/payout-ci.md).`,
  }
}

export type GetPreprodPayerOptions = {
  provider: ChainProvider
  source: Exclude<FundingSource, { kind: 'none' }>
  /** Minimum lovelace the payer must hold before the test starts (default 20 ADA). */
  minLovelace?: number
  balancePollIntervalMs?: number
  balanceTimeoutMs?: number
}

/** Loads the funded test wallet (or faucet-funds a throwaway one) and checks its balance. */
export const getPreprodPayer = async (options: GetPreprodPayerOptions): Promise<PreprodPayer> => {
  const { provider, source, minLovelace = 20_000_000, balancePollIntervalMs = 5_000, balanceTimeoutMs = 300_000 } = options

  if (source.kind === 'mnemonic') {
    const wallet = await createPreprodWallet(source.words, { provider })
    const { address } = wallet
    const lovelace = await getWalletLovelace(wallet)
    if (lovelace < minLovelace) {
      throw new Error(
        `Preprod test wallet ${address} holds ${lovelace} lovelace, needs ≥ ${minLovelace}. ` +
          `Top it up at ${PREPROD_FAUCET_WEB_URL} (preprod, this address).`
      )
    }
    return { ...wallet, mnemonic: source.words, lovelace, source: 'mnemonic' }
  }

  const funded = await createFundedPreprodWallet({
    provider,
    faucetApiKey: source.apiKey,
    minLovelace,
    balancePollIntervalMs,
    balanceTimeoutMs,
  })
  return { ...funded, source: 'faucet' }
}

export type FundedTestnetWallet = PreprodWallet & {
  mnemonic: string[]
  lovelace: number
  faucetResponse: unknown
}

export type CreateFundedPreprodWalletOptions = {
  /** Chain provider used to read the balance and submit transactions (see createPreprodProvider). */
  provider: ChainProvider
  /** Individually issued preprod faucet API key. */
  faucetApiKey: string
  /** Minimum lovelace required before continuing (default 20 ADA). */
  minLovelace?: number
  balancePollIntervalMs?: number
  balanceTimeoutMs?: number
}

/**
 * Brew a one-off wallet, request tADA from the preprod faucet API, and wait until
 * the chain provider reports a sufficient balance.
 */
export const createFundedPreprodWallet = async (
  options: CreateFundedPreprodWalletOptions
): Promise<FundedTestnetWallet> => {
  const { provider, faucetApiKey, minLovelace = 20_000_000, balancePollIntervalMs = 5_000, balanceTimeoutMs = 300_000 } =
    options

  const mnemonic = PrivateKey.generateMnemonic(256).split(' ')
  const wallet = await createPreprodWallet(mnemonic, { provider })
  const { address } = wallet
  const faucetResponse = await requestPreprodFaucetFunds(address, faucetApiKey)

  const lovelace = await waitForWalletLovelace(wallet, minLovelace, {
    pollIntervalMs: balancePollIntervalMs,
    timeoutMs: balanceTimeoutMs,
    address,
  })

  return { ...wallet, mnemonic, lovelace, faucetResponse }
}

export const requestPreprodFaucetFunds = async (address: string, apiKey: string): Promise<unknown> => {
  assertPreprodAddress(address)
  const url = `${PREPROD_FAUCET_SEND_MONEY_URL}/${encodeURIComponent(address)}?api_key=${encodeURIComponent(apiKey)}`
  const res = await fetch(url, { method: 'POST' })
  const text = await res.text()

  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {
    // non-JSON body is fine; surface as text
  }

  if (!res.ok) {
    throw new Error(`Preprod faucet request failed (${res.status}): ${typeof body === 'string' ? body : JSON.stringify(body)}`)
  }

  // Some faucet errors still return HTTP 200 with an error payload
  if (body && typeof body === 'object' && 'error' in (body as object)) {
    throw new Error(`Preprod faucet error: ${JSON.stringify(body)}`)
  }

  return body
}

export const getWalletLovelace = async (wallet: PreprodWallet): Promise<number> => {
  const utxos = await wallet.client.getWalletUtxos()
  return Number(utxos.reduce((sum, u) => sum + u.assets.lovelace, 0n))
}

export const waitForWalletLovelace = async (
  wallet: PreprodWallet,
  minLovelace: number,
  opts: { pollIntervalMs: number; timeoutMs: number; address: string }
): Promise<number> => {
  const started = Date.now()
  let last = 0

  while (Date.now() - started < opts.timeoutMs) {
    last = await getWalletLovelace(wallet)
    if (last >= minLovelace) return last
    await sleep(opts.pollIntervalMs)
  }

  throw new Error(`Timed out waiting for faucet funds on ${opts.address} (have ${last} lovelace, need ≥ ${minLovelace})`)
}

/**
 * Recipient wallets derived from the payer's own mnemonic (account 0, key indexes 1..count),
 * so the payout's outputs stay in the test's hands and can be swept back.
 */
export const createOwnRecipientWallets = async (
  mnemonic: string[],
  count: number,
  provider: ChainProvider
): Promise<PreprodWallet[]> => {
  const wallets: PreprodWallet[] = []
  for (let keyIndex = 1; keyIndex <= count; keyIndex += 1) {
    wallets.push(await createPreprodWallet(mnemonic, { provider, keyIndex }))
  }
  return wallets
}

/**
 * Spend every UTxO held by `from` back to `toAddress` in one TX, signed by each wallet that
 * holds inputs. Returns null when there is nothing to sweep. The TX is submitted, not awaited.
 */
export const sweepWalletsTo = async (
  from: PreprodWallet[],
  toAddress: string,
  provider: ChainProvider
): Promise<{ txHash: string; inputs: number; lovelace: number } | null> => {
  assertPreprodAddress(toAddress)

  const utxos: UTxO.UTxO[] = []
  const signers: PreprodWallet[] = []
  for (const wallet of from) {
    assertPreprodAddress(wallet.address)
    const held = await provider.getUtxos(Address.fromBech32(wallet.address))
    if (!held.length) continue
    utxos.push(...held)
    signers.push(wallet) // only wallets with inputs sign, so no extra witnesses
  }
  if (!utxos.length) return null

  // The first signer's client builds the TX; every signer (it too, as the inputs aren't all its own)
  // adds its witness, derived from the inputs it holds.
  const built = await signers[0].client
    .newTx()
    .collectFrom({ inputs: utxos })
    .build({ changeAddress: Address.fromBech32(toAddress), availableUtxos: [] })
  const tx = await built.toTransaction()
  const witnesses = await Promise.all(signers.map((w) => w.client.signTx(tx, { utxos })))
  const submit = await built.assemble(witnesses)
  const txHash = await submit.submit()

  const lovelace = Number(utxos.reduce((sum, u) => sum + u.assets.lovelace, 0n))
  return { txHash: TransactionHash.toHex(txHash), inputs: utxos.length, lovelace }
}
