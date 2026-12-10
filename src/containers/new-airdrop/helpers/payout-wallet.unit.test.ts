// M5 (#158): the payout checks the wallet signs for the account the page shows.
import { describe, expect, it } from 'vitest'
import { rewardAddressToBech32, walletSignsFor } from './payout-wallet'

// CIP-19 test vectors (reward address, key hash)
const MAINNET_HEX = 'e1337b62cfff6403a06a3acbc34f8c46003c69fe79a3628cefa9c47251'
const MAINNET = 'stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw'
const TESTNET_HEX = 'e0337b62cfff6403a06a3acbc34f8c46003c69fe79a3628cefa9c47251'
const TESTNET = 'stake_test1uqehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gssrtvn'

describe('rewardAddressToBech32', () => {
  it('encodes CIP-30 hex reward addresses', () => {
    expect(rewardAddressToBech32(MAINNET_HEX)).toBe(MAINNET)
    expect(rewardAddressToBech32(TESTNET_HEX)).toBe(TESTNET)
  })
  it('keeps bech32 and refuses anything else', () => {
    expect(rewardAddressToBech32(MAINNET)).toBe(MAINNET)
    expect(rewardAddressToBech32('01' + MAINNET_HEX.slice(2))).toBeNull()
    expect(rewardAddressToBech32('zz')).toBeNull()
  })
})

describe('walletSignsFor', () => {
  const api = (addresses: string[]) => ({ getRewardAddresses: async () => addresses })
  it('matches the shown stake key', async () => {
    await expect(walletSignsFor(api([MAINNET_HEX]), MAINNET)).resolves.toBe(true)
  })
  it('refuses another account, no account or no stake key', async () => {
    await expect(walletSignsFor(api([TESTNET_HEX]), MAINNET)).resolves.toBe(false)
    await expect(walletSignsFor(api([]), MAINNET)).resolves.toBe(false)
    await expect(walletSignsFor(api([MAINNET_HEX]), '')).resolves.toBe(false)
    await expect(walletSignsFor({}, MAINNET)).resolves.toBe(false)
  })
})
