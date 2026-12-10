import type { ChainTx, ChainTxUtxo } from './chainTx'
import { decodeShelleyAddress, shelleyAddressNetworkId } from './decodeShelleyAddress'

export interface ClaimedRecipient {
  stakeKey: string
  qty: string // base units, decimal string
}

export interface VerifyAirdropTxParams {
  tx: ChainTx
  tokenId: string // 'lovelace' or policy id + hex asset name
  creatorStakeKey: string
  recipients: ClaimedRecipient[]
  /**
   * Stake keys that may receive the token without being claimed (the service fee wallet, in ADA
   * airdrops). One of them may also be a claimed recipient: then one of its outputs must carry
   * exactly the claim, and its other outputs are the unclaimed fee.
   */
  unclaimedAllowed?: string[]
}

export type VerifyAirdropTxResult = { ok: true; totalQty: string } | { ok: false; reason: string }

const stakeKeyOf = (address: string): string => decodeShelleyAddress(address)?.stakeAddress || ''

const qtyOf = (utxo: ChainTxUtxo, unit: string): bigint =>
  utxo.amount.reduce((sum, a) => (a.unit === unit ? sum + BigInt(a.quantity) : sum), BigInt(0))

/**
 * Check a payout claim against the transaction on-chain. The claim must describe the tx exactly:
 * - every input and output address is a mainnet Shelley address, so a testnet (or stubbed) chain
 *   can't get a tx recorded in the shared database (#135);
 * - every input the tx spent belongs to the creator's stake key (so the creator paid it);
 * - the outputs to each claimed recipient's stake key carry, in total, exactly the claimed quantity
 *   of the airdrop's token (for ADA: exactly that many lovelace);
 * - every other output carrying the token goes back to the creator (change) or to an
 *   `unclaimedAllowed` stake key (the service fee), so a claim can't leave recipients out.
 * The creator can't be claimed as a recipient: their change output would be indistinguishable.
 */
export const verifyAirdropTx = ({ tx, tokenId, creatorStakeKey, recipients, unclaimedAllowed = [] }: VerifyAirdropTxParams): VerifyAirdropTxResult => {
  if (!tx.inputs.length || !tx.outputs.length) return { ok: false, reason: 'Transaction failed on-chain or moved no funds' }

  if ([...tx.inputs, ...tx.outputs].some((utxo) => shelleyAddressNetworkId(utxo.address) !== 1)) {
    return { ok: false, reason: 'Transaction is not a mainnet transaction' }
  }

  if (!creatorStakeKey || tx.inputs.some((input) => stakeKeyOf(input.address) !== creatorStakeKey)) {
    return { ok: false, reason: "Transaction was not paid from the airdrop creator's wallet" }
  }

  if (!recipients.length) return { ok: false, reason: 'No recipients claimed' }

  const outputsByStakeKey = new Map<string, ChainTxUtxo[]>()
  for (const output of tx.outputs) {
    if (qtyOf(output, tokenId) <= BigInt(0)) continue
    const stakeKey = stakeKeyOf(output.address)
    if (!stakeKey) return { ok: false, reason: 'Transaction pays the airdrop token to an address without a stake key' }
    outputsByStakeKey.set(stakeKey, [...(outputsByStakeKey.get(stakeKey) || []), output])
  }

  const claimed = new Set<string>()
  let total = BigInt(0)

  for (const { stakeKey, qty } of recipients) {
    if (stakeKey === creatorStakeKey) return { ok: false, reason: 'The creator cannot be claimed as a recipient' }
    if (claimed.has(stakeKey)) return { ok: false, reason: `Recipient ${stakeKey} is claimed twice` }
    claimed.add(stakeKey)

    const amount = /^\d+$/.test(qty) ? BigInt(qty) : BigInt(0)
    if (amount <= BigInt(0)) return { ok: false, reason: `Quantity for ${stakeKey} must be a positive whole number` }

    const paid = (outputsByStakeKey.get(stakeKey) || []).map((output) => qtyOf(output, tokenId))
    const matches = unclaimedAllowed.includes(stakeKey)
      ? paid.includes(amount) // the fee wallet: its payout, plus any fee outputs
      : paid.reduce((sum, q) => sum + q, BigInt(0)) === amount
    if (!matches) return { ok: false, reason: `The outputs to ${stakeKey} don't pay exactly ${qty} of the airdrop token` }

    total += amount
  }

  for (const stakeKey of outputsByStakeKey.keys()) {
    if (stakeKey !== creatorStakeKey && !claimed.has(stakeKey) && !unclaimedAllowed.includes(stakeKey)) {
      return { ok: false, reason: `Claim leaves out ${stakeKey}, which the transaction pays` }
    }
  }

  return { ok: true, totalQty: total.toString() }
}
