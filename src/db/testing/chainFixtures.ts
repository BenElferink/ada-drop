import { bech32 } from 'bech32'
import type { ChainTx, ChainTxAmount } from '@/functions/backend/chainTx'

// Real-format CIP-19 addresses for tests: credentials are 28 bytes filled with a seed byte.

const cred = (seed: number) => Array.from({ length: 28 }, () => seed & 0xff)

/** Mainnet reward address of key-credential `seed`. */
export const stakeKeyOf = (seed: number): string => bech32.encode('stake', bech32.toWords([0xe1, ...cred(seed)]), 1023)

/** Mainnet base address paying key-credential `payment`, staked to `stake`. */
export const baseAddressOf = (stake: number, payment = stake + 100): string =>
  bech32.encode('addr', bech32.toWords([0x01, ...cred(payment), ...cred(stake)]), 1023)

/** Mainnet enterprise address (no stake credential). */
export const enterpriseAddressOf = (payment: number): string => bech32.encode('addr', bech32.toWords([0x61, ...cred(payment)]), 1023)

export const TOKEN = 'a0028f350aaabe0545fdcb56b039bfb08e4bb4d8c4d7c3c7d481c235484f534b59' // HOSKY

export const lovelace = (quantity: number | string): ChainTxAmount => ({ unit: 'lovelace', quantity: String(quantity) })
export const token = (quantity: number | string, unit = TOKEN): ChainTxAmount => ({ unit, quantity: String(quantity) })

/**
 * A payout tx as the chain would return it: spent from `creator` (a seed, or an address), one output
 * per recipient (token airdrops carry min-ADA too), plus change back to the creator.
 */
export const payoutTx = (
  txHash: string,
  creator: number | string,
  tokenId: string,
  recipients: { stake: number; qty: string | number }[],
): ChainTx => {
  const from = typeof creator === 'string' ? creator : baseAddressOf(creator)
  return {
  txHash,
  inputs: [{ address: from, amount: [lovelace(500_000_000), token('1000000000000')] }],
  outputs: [
    ...recipients.map(({ stake, qty }) => ({
      address: baseAddressOf(stake),
      amount: tokenId === 'lovelace' ? [lovelace(qty)] : [lovelace(1_200_000), token(qty, tokenId)],
    })),
    { address: from, amount: [lovelace(400_000_000), token('999999999000')] },
  ],
  }
}
