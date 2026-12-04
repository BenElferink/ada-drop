import type { ChainTx, ChainTxUtxo } from './chainTx'
import { decodeShelleyAddress } from './decodeShelleyAddress'

export interface ClaimedRecipient {
  stakeKey: string
  qty: string // base units, decimal string
}

export interface VerifyAirdropTxParams {
  tx: ChainTx
  tokenId: string // 'lovelace' or policy id + hex asset name
  creatorStakeKey: string
  recipients: ClaimedRecipient[]
}

export type VerifyAirdropTxResult = { ok: true; totalQty: string } | { ok: false; reason: string }

const stakeKeyOf = (address: string): string => decodeShelleyAddress(address)?.stakeAddress || ''

const qtyOf = (utxo: ChainTxUtxo, unit: string): bigint =>
  utxo.amount.reduce((sum, a) => (a.unit === unit ? sum + BigInt(a.quantity) : sum), BigInt(0))

/**
 * Check a payout claim against the transaction on-chain:
 * - every input the tx spent belongs to the creator's stake key (so the creator paid it), and
 * - every claimed recipient has an output to an address of their stake key carrying exactly the
 *   claimed quantity of the airdrop's token (for ADA: exactly that many lovelace).
 * Other outputs (service fee, change) are allowed; claims for anything else are not.
 */
export const verifyAirdropTx = ({ tx, tokenId, creatorStakeKey, recipients }: VerifyAirdropTxParams): VerifyAirdropTxResult => {
  if (!tx.inputs.length || !tx.outputs.length) return { ok: false, reason: 'Transaction failed on-chain or moved no funds' }

  if (!creatorStakeKey || tx.inputs.some((input) => stakeKeyOf(input.address) !== creatorStakeKey)) {
    return { ok: false, reason: "Transaction was not paid from the airdrop creator's wallet" }
  }

  if (!recipients.length) return { ok: false, reason: 'No recipients claimed' }

  const outputsByStakeKey = new Map<string, ChainTxUtxo[]>()
  for (const output of tx.outputs) {
    const stakeKey = stakeKeyOf(output.address)
    if (!stakeKey) continue
    outputsByStakeKey.set(stakeKey, [...(outputsByStakeKey.get(stakeKey) || []), output])
  }

  const seen = new Set<string>()
  let total = BigInt(0)

  for (const { stakeKey, qty } of recipients) {
    if (seen.has(stakeKey)) return { ok: false, reason: `Recipient ${stakeKey} is claimed twice` }
    seen.add(stakeKey)

    const claimed = /^\d+$/.test(qty) ? BigInt(qty) : BigInt(0)
    if (claimed <= BigInt(0)) return { ok: false, reason: `Quantity for ${stakeKey} must be a positive whole number` }

    const outputs = outputsByStakeKey.get(stakeKey) || []
    if (!outputs.some((output) => qtyOf(output, tokenId) === claimed)) {
      return { ok: false, reason: `No output pays ${qty} of the airdrop token to ${stakeKey}` }
    }

    total += claimed
  }

  return { ok: true, totalQty: total.toString() }
}
