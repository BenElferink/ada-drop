import * as Address from '@evolution-sdk/evolution/Address'
import * as Assets from '@evolution-sdk/evolution/Assets'
import type * as UTxO from '@evolution-sdk/evolution/UTxO'
import * as KeyHash from '@evolution-sdk/evolution/KeyHash'
import * as PrivateKey from '@evolution-sdk/evolution/PrivateKey'
import * as TransactionHash from '@evolution-sdk/evolution/TransactionHash'
import * as TransactionWitnessSet from '@evolution-sdk/evolution/TransactionWitnessSet'
import * as VKey from '@evolution-sdk/evolution/VKey'
import { plannerUtxoToCip30Hex } from './cip30Utxos'
import { assertPreprodAddress, createPreprodWallet } from './fundWalletFromFaucet'
import { DEMETER_BLOCKFROST_PREPROD_HOST, KOIOS_PREPROD_BASE_URL, type ChainProvider } from './preprodProvider'
import { hexToBytes, txHashOfCbor } from './txMeasure'
import type { PayoutWallet, TxSignatureRequest } from './types'
import type { PlannerAssets, PlannerUtxo } from './planTypes'

/**
 * Test-only CIP-30 wallet on Cardano preprod (#146): what a browser extension gives the payout,
 * backed by one key of the test mnemonic. It implements CIP-103 `signTxs` (switchable), counts
 * every signing request, and submits the signed CBOR as is, so the planned body bytes reach the
 * node unchanged. Preprod only: the address and the provider are checked.
 */

const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex')

export type PreprodCip30Wallet = {
  api: PayoutWallet
  address: string
  /** Signing requests: one entry per `signTxs` call (its TX count) or `signTx` (1). */
  signRequests: { kind: 'bulk' | 'single'; txs: number }[]
  /** Size in bytes of every signed TX this wallet submitted, by hash. */
  submittedSizes: Map<string, number>
}

/** Submits raw CBOR (Koios, or Demeter's Blockfrost port when its key is set) and returns the node's TX id. */
const submitRaw = async (cbor: string, env: Record<string, string | undefined>): Promise<string> => {
  const key = env.BLOCKFROST_API_KEY_PREPROD
  const url = key ? `https://${key}.${DEMETER_BLOCKFROST_PREPROD_HOST}/tx/submit` : `${KOIOS_PREPROD_BASE_URL}/submittx`
  const headers: Record<string, string> = { 'content-type': 'application/cbor', accept: 'application/json' }
  if (!key && env.KOIOS_API_KEY) headers.authorization = `Bearer ${env.KOIOS_API_KEY}`
  const res = await fetch(url, { method: 'POST', headers, body: Buffer.from(cbor, 'hex') })
  const text = await res.text()
  if (!res.ok) throw { code: 2, info: `Submit failed (${res.status}): ${text.slice(0, 500)}` }
  return JSON.parse(text) as string
}

const toPlannerUtxo = (u: UTxO.UTxO): PlannerUtxo => {
  const assets: PlannerAssets = {}
  for (const unit of Assets.getUnits(u.assets)) if (unit !== 'lovelace') assets[unit] = Assets.getByUnit(u.assets, unit)
  return {
    txHash: TransactionHash.toHex(u.transactionId),
    outputIndex: Number(u.index),
    address: Address.toBech32(u.address),
    lovelace: u.assets.lovelace,
    assets,
    hasScriptRef: u.scriptRef !== undefined,
  }
}

export const createPreprodCip30Wallet = async (opts: {
  mnemonic: string[]
  keyIndex: number
  provider: ChainProvider
  env?: Record<string, string | undefined>
  cip103?: boolean
}): Promise<PreprodCip30Wallet> => {
  const { mnemonic, keyIndex, provider, env = process.env, cip103 = true } = opts
  const { address } = await createPreprodWallet(mnemonic, { provider, keyIndex })
  assertPreprodAddress(address)

  const key = PrivateKey.fromMnemonicCardano(mnemonic.join(' '), { account: 0, index: keyIndex })
  const vkey = VKey.fromPrivateKey(key)
  const credential = Address.fromBech32(address).paymentCredential
  if (credential._tag !== 'KeyHash' || toHex(credential.hash) !== toHex(KeyHash.fromVKey(vkey).hash)) {
    throw new Error(`Derived key ${keyIndex} does not match ${address}`)
  }

  const signRequests: PreprodCip30Wallet['signRequests'] = []
  const submittedSizes = new Map<string, number>()
  const sign = (cbor: string): string => {
    const hash = hexToBytes(txHashOfCbor(cbor))
    const witness = new TransactionWitnessSet.VKeyWitness({ vkey, signature: PrivateKey.sign(key, hash) })
    return TransactionWitnessSet.toCBORHex(TransactionWitnessSet.fromVKeyWitnesses([witness]))
  }

  const api: PayoutWallet = {
    getUtxos: async () => (await provider.getUtxos(Address.fromBech32(address))).map((u) => plannerUtxoToCip30Hex(toPlannerUtxo(u))),
    getChangeAddress: async () => toHex(Address.toBytes(Address.fromBech32(address))),
    signTx: async (cbor: string) => {
      signRequests.push({ kind: 'single', txs: 1 })
      return sign(cbor)
    },
    submitTx: async (cbor: string) => {
      const planned = txHashOfCbor(cbor)
      const txHash = await submitRaw(cbor, env)
      if (txHash !== planned) throw new Error(`Node returned ${txHash} for ${planned}`)
      submittedSizes.set(txHash, cbor.length / 2)
      return txHash
    },
  }
  if (cip103) {
    api.cip103 = {
      signTxs: async (requests: readonly TxSignatureRequest[]) => {
        signRequests.push({ kind: 'bulk', txs: requests.length })
        return requests.map((r) => sign(r.cbor))
      },
    }
  }
  return { api, address, signRequests, submittedSizes }
}
