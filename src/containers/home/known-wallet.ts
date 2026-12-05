import knownWallets from '@/data/known-wallets.json'

/** The entry of `known-wallets.json` that lists this stake key. */
export const findKnownWallet = (stakeKey: string) => knownWallets.find((known) => known.wallets.includes(stakeKey))
