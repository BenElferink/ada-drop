import { describe, expect, it, vi } from 'vitest'
import { resolveBlacklist, resolveEntries, type BlacklistLookups } from './blacklist-resolve'
import { snapshotSettings } from '../helpers/snapshot-settings'
import type { AirdropSettings } from '@/@types'

const ADDRESS = 'addr1q' + 'a'.repeat(98)
const ADDRESS_2 = 'addr1q' + 'b'.repeat(98) // another address of the same wallet
const STAKE_KEY = 'stake1u' + '1'.repeat(52)
const OTHER_KEY = 'stake1u' + '2'.repeat(52)
const FINGERPRINT = 'asset1' + 'f'.repeat(38)
const TOKEN_ID = 'ab'.repeat(28) + '01'
const OTHER_TOKEN = 'ab'.repeat(28) + '02'

// mirrors /api/wallet and /api/token: a stake key or an asset ID resolves to itself
const wallets: Record<string, string> = { [ADDRESS]: STAKE_KEY, [ADDRESS_2]: STAKE_KEY, [STAKE_KEY]: STAKE_KEY, [OTHER_KEY]: OTHER_KEY }
const tokens: Record<string, string> = { [FINGERPRINT]: TOKEN_ID, [TOKEN_ID]: TOKEN_ID, [OTHER_TOKEN]: OTHER_TOKEN }
const lookups = (): BlacklistLookups => ({
  stakeKey: vi.fn(async (s: string) => {
    if (!wallets[s]) throw new Error('404')
    return wallets[s]
  }),
  tokenId: vi.fn(async (s: string) => tokens[s]),
})

const settings = {
  airdropMethod: 'Token & NFT Holders',
  policies: [{ policyId: 'ab'.repeat(28), hasConditions: false }],
  stakePools: [],
  dreps: [],
  blacklistWallets: [],
  blacklistTokens: [],
} as unknown as AirdropSettings

describe('resolveBlacklist (#117)', () => {
  it('an address confirmed before its debounced lookup ran reaches the snapshot as its stake key', async () => {
    // the inputs still hold the raw address: the 1 s debounce hasn't replaced it yet
    const inputs = { blacklistWallets: [ADDRESS], blacklistTokens: [] }

    const { data, walletsError, tokensError } = await resolveBlacklist(inputs, lookups())

    expect(walletsError).toBe(false)
    expect(tokensError).toBe(false)
    expect(snapshotSettings(settings, data).blacklistWallets).toEqual([STAKE_KEY])
    // before the fix the snapshot got the inputs as typed, and excludes by stake key, so this wallet was paid
    expect(snapshotSettings(settings, inputs).blacklistWallets).toEqual([ADDRESS])
  })

  it('an asset fingerprint confirmed before its debounced lookup ran reaches the snapshot as its asset ID', async () => {
    const { data, tokensError } = await resolveBlacklist({ blacklistWallets: [], blacklistTokens: [FINGERPRINT] }, lookups())

    expect(tokensError).toBe(false)
    expect(snapshotSettings(settings, data).blacklistTokens).toEqual([TOKEN_ID])
  })

  it('two addresses of one wallet become one stake key', async () => {
    const { data } = await resolveBlacklist({ blacklistWallets: [ADDRESS, ADDRESS_2], blacklistTokens: [] }, lookups())
    expect(data.blacklistWallets).toEqual([STAKE_KEY])
  })

  it('inputs the debounce already resolved come back unchanged', async () => {
    const inputs = { blacklistWallets: [STAKE_KEY, OTHER_KEY], blacklistTokens: [TOKEN_ID, OTHER_TOKEN] }
    const { data, walletsError, tokensError } = await resolveBlacklist(inputs, lookups())

    expect(data).toEqual(inputs)
    expect(walletsError || tokensError).toBe(false)
  })

  it('an empty blacklist stays empty and looks nothing up', async () => {
    const l = lookups()
    const { data, walletsError, tokensError } = await resolveBlacklist({ blacklistWallets: [], blacklistTokens: [] }, l)

    expect(data).toEqual({ blacklistWallets: [], blacklistTokens: [] })
    expect(walletsError || tokensError).toBe(false)
    expect(l.stakeKey).not.toHaveBeenCalled()
    expect(l.tokenId).not.toHaveBeenCalled()
  })

  it('empty rows are left out', async () => {
    const { data } = await resolveBlacklist({ blacklistWallets: ['', STAKE_KEY, ''], blacklistTokens: [''] }, lookups())
    expect(data).toEqual({ blacklistWallets: [STAKE_KEY], blacklistTokens: [] })
  })

  it('an entry that cannot be resolved is an error and stays as typed', async () => {
    const { data, walletsError, tokensError } = await resolveBlacklist({ blacklistWallets: ['nope', ADDRESS], blacklistTokens: ['bad'] }, lookups())

    expect(walletsError).toBe(true)
    expect(tokensError).toBe(true)
    expect(data).toEqual({ blacklistWallets: ['nope', STAKE_KEY], blacklistTokens: ['bad'] })
  })
})

describe('resolveEntries', () => {
  it('keeps the order, keeps empty entries, drops resolved duplicates and keeps failed entries as typed', async () => {
    const lookup = async (s: string) => ({ a: 'X', b: 'Y', c: 'X' })[s]
    expect(await resolveEntries(['a', '', 'b', 'c', 'z', 'z'], lookup)).toEqual({ values: ['X', '', 'Y', 'z', 'z'], hasError: true })
  })

  it('a lookup that throws is an error, not a crash', async () => {
    const lookup = async () => {
      throw new Error('network')
    }
    expect(await resolveEntries(['a'], lookup)).toEqual({ values: ['a'], hasError: true })
  })
})
