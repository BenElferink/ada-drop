// #94: DRep delegator snapshots, and parity for pool delegators now that both share one delegator loop.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AirdropSettings, Delegator, SnapshotProgressCounts } from '@/@types'

const api = vi.hoisted(() => ({
  policy: { getData: vi.fn(), getHolders: vi.fn() },
  token: { getData: vi.fn(), getOwners: vi.fn() },
  wallet: { getData: vi.fn() },
  stakePool: { getDelegators: vi.fn() },
  drep: { getDelegators: vi.fn() },
}))
vi.mock('@/utils/api', () => ({ default: api }))
vi.mock('@/utils/cswap', () => ({ default: { getFarmers: vi.fn() } }))

import { DREP_PAGES_AT_ONCE, runSnapshot } from './run-snapshot'
import { ADA, CHAIN_API_CONCURRENCY, INIT_AIRDROP_SETTINGS } from '@/constants'
import { chunk, eachLimit, formatTokenAmountFromChain } from '@/functions'
import { AirdropMethodType } from '@/@types'

const stake = (n: number) => `stake1u${String(n).padStart(52, '0')}`
const addr = (n: number) => `addr1q${String(n).padStart(92, '0')}`
const numOf = (stakeKey: string) => Number(stakeKey.slice(7))
const ada = (n: number) => n * 1_000_000

const TOKEN = { tokenId: 'lovelace', tokenName: { onChain: 'lovelace', display: 'ADA', ticker: 'ADA' }, thumb: '' }
const amount = (onChain: number) => ({ tokenAmount: { onChain, display: onChain / 1e6, decimals: 6 } })

/** Delegator lists per pool or DRep, served 100 a page like our routes. */
let lists: Record<string, Delegator[]> = {}
const pageOf = (id: string, page: number) => (lists[id] || []).slice((page - 1) * 100, page * 100)

beforeEach(() => {
  Object.values(api).forEach((group) => Object.values(group).forEach((fn) => fn.mockReset()))
  lists = {}
  api.wallet.getData.mockImplementation(async (stakeKey: string) => ({ stakeKey, addresses: [{ address: addr(numOf(stakeKey)), isScript: false }] }))
  api.stakePool.getDelegators.mockImplementation(async (poolId: string, { page }: { page: number }) => ({ poolId, page, delegators: pageOf(poolId, page) }))
  api.drep.getDelegators.mockImplementation(async (drepId: string, { page }: { page: number }) => ({ drepId, page, delegators: pageOf(drepId, page) }))
})

const settings = (over: Partial<AirdropSettings>): AirdropSettings => ({ ...structuredClone(INIT_AIRDROP_SETTINGS), ...TOKEN, ...amount(ada(1000)), ...over })

/** Progress updates, in order, as the step's state would see them. */
const run = async (s: AirdropSettings) => {
  const states: SnapshotProgressCounts[] = []
  let state: SnapshotProgressCounts = {}
  const setProgress = (fn: unknown) => {
    state = typeof fn === 'function' ? fn(state) : fn
    states.push(state)
  }
  const out = await runSnapshot('', s, setProgress as never)
  return { out, states, last: state }
}

// ---------- the pool delegator snapshot before #94, copied verbatim (helpers/run-snapshot.ts @8f59927) ----------
// Only the delegator part: with no policies, the rest of runSnapshot only sets the policy progress.

const oldPoolSnapshot = async (settings: AirdropSettings, setProgress: (fn: (prev: SnapshotProgressCounts) => SnapshotProgressCounts) => void) => {
  const { tokenAmount, stakePools, blacklistWallets } = settings
  const delegators: Delegator[] = []

  for (let sIdx = 0; sIdx < stakePools.length; sIdx++) {
    const poolId = stakePools[sIdx]

    setProgress((prev) => ({
      ...prev,
      pool: { ...prev.pool, current: sIdx, max: stakePools.length },
    }))

    let continueLoop = true
    const allFetched: Delegator[] = []
    for (let page = 1; continueLoop; page++) {
      const fetched = await api.stakePool.getDelegators(poolId, { page })

      setProgress((prev) => ({
        ...prev,
        delegator: { ...prev.delegator, current: prev.delegator?.current || 0, max: (prev.delegator?.max || 0) + fetched.delegators.length },
      }))

      allFetched.push(...fetched.delegators)
      if (!fetched.delegators.length) continueLoop = false
    }

    await eachLimit<typeof allFetched>(chunk<(typeof allFetched)[0]>(allFetched || [], 10), CHAIN_API_CONCURRENCY, async (items) => {
      for (let dIdx = 0; dIdx < items.length; dIdx++) {
        const { stakeKey, delegatedLovelaces } = items[dIdx]
        const isBlacklisted = !!blacklistWallets.find((str) => str === stakeKey)

        setProgress((prev) => ({
          ...prev,
          delegator: { ...prev.delegator, current: (prev.delegator?.current || 0) + 1, max: allFetched.length },
        }))

        if (!!delegatedLovelaces && !isBlacklisted) {
          const { addresses } = await api.wallet.getData(stakeKey)

          delegators.push({
            stakeKey,
            address: addresses[0].address,
            delegatedLovelaces,
          })
        }
      }
    })

    setProgress((prev) => ({
      ...prev,
      delegator: { ...prev.delegator, current: allFetched.length, max: allFetched.length },
    }))
  }

  setProgress((prev) => ({
    ...prev,
    pool: { ...prev.pool, current: stakePools.length, max: stakePools.length },
  }))

  let divider = 0
  for (const { delegatedLovelaces } of delegators) {
    divider += formatTokenAmountFromChain(delegatedLovelaces, ADA['DECIMALS'])
  }

  let sharePerToken = tokenAmount?.onChain / divider
  if (sharePerToken == Infinity || sharePerToken == null || isNaN(sharePerToken)) sharePerToken = 0

  return delegators
    .map(({ stakeKey, address, delegatedLovelaces }) => {
      const amountForStake = formatTokenAmountFromChain(delegatedLovelaces, ADA['DECIMALS']) * sharePerToken
      const payout = Math.floor(amountForStake)

      return {
        stakeKey,
        address: address as string,
        payout,
        txHash: '',
      }
    })
    .filter(({ payout }) => !!payout)
    .sort((a, b) => b.payout - a.payout)
}

const runOld = async (s: AirdropSettings) => {
  const states: SnapshotProgressCounts[] = []
  let state: SnapshotProgressCounts = {}
  const out = await oldPoolSnapshot(s, (fn) => {
    state = fn(state)
    states.push(state)
  })
  return { out, states, last: state }
}

// ---------- fixtures ----------

/** `n` delegators numbered from `from`, with varied stake (some zero). */
const delegatorsOf = (from: number, n: number, stakeOf = (i: number) => (i % 17 === 5 ? 0 : ada(1 + ((i * 37) % 500)) + i)) =>
  Array.from({ length: n }, (_, i) => ({ stakeKey: stake(from + i), delegatedLovelaces: stakeOf(i) }))

describe('Stake Pool Delegators: same snapshot and progress as before the shared loop', () => {
  it.each([
    ['one pool, one page', { pool1a: delegatorsOf(1, 40) }, ['pool1a'], []],
    ['one pool, three pages', { pool1a: delegatorsOf(1, 250) }, ['pool1a'], []],
    ['exactly one full page', { pool1a: delegatorsOf(1, 100) }, ['pool1a'], []],
    ['two pools, wallets blacklisted', { pool1a: delegatorsOf(1, 130), pool1b: delegatorsOf(1000, 60) }, ['pool1a', 'pool1b'], [stake(3), stake(1010)]],
    ['empty pool', { pool1a: [] }, ['pool1a'], []],
  ])('%s', async (_, poolLists, stakePools, blacklistWallets) => {
    const s = settings({ airdropMethod: AirdropMethodType.PoolDelegators, stakePools, blacklistWallets })

    lists = structuredClone(poolLists)
    const before = await runOld(s)
    const beforeCalls = api.stakePool.getDelegators.mock.calls.map((c) => [c[0], c[1].page])
    const beforeWallets = api.wallet.getData.mock.calls.length

    api.stakePool.getDelegators.mockClear()
    api.wallet.getData.mockClear()
    const after = await run(s)

    expect(after.out).toEqual(before.out)
    // the old run never touched the policy, token, holder or DRep rows
    const delegatorRows = (p: SnapshotProgressCounts) => ({ pool: p.pool, delegator: p.delegator })
    expect(after.states.filter((p) => p.pool || p.delegator).map(delegatorRows).slice(0, before.states.length)).toEqual(before.states.map(delegatorRows))
    expect(delegatorRows(after.last)).toEqual(delegatorRows(before.last))
    // same pages, one at a time, same address lookups; no DRep calls
    expect(api.stakePool.getDelegators.mock.calls.map((c) => [c[0], c[1].page])).toEqual(beforeCalls)
    expect(api.wallet.getData.mock.calls.length).toBe(beforeWallets)
    expect(api.drep.getDelegators).not.toHaveBeenCalled()
  })
})

describe('DRep Delegators', () => {
  const DREP = 'drep1y24tjwhn6e436jcsz839r48qslrmtyz6ahxthhr99h7jglq56vmey'
  const DREP2 = 'drep1ytfp45ce8cjxffyhpdk7l8ran5t905ur38tsp9yl2n40ltqp86tsu'
  const drepSettings = (over: Partial<AirdropSettings> = {}) => settings({ airdropMethod: AirdropMethodType.DrepDelegators, dreps: [DREP], ...over })

  it('splits by delegated stake, floors each share and lists the biggest first', async () => {
    lists[DREP] = [
      { stakeKey: stake(1), delegatedLovelaces: ada(100) },
      { stakeKey: stake(2), delegatedLovelaces: ada(300) },
      { stakeKey: stake(3), delegatedLovelaces: ada(600) },
    ]
    const { out } = await run(drepSettings(amount(1_000_001)))

    // 1,000,001 base units over 1,000 ADA: 1,000.001 per ADA, floored per delegator
    expect(out).toEqual([
      { stakeKey: stake(3), address: addr(3), payout: 600_000, txHash: '' },
      { stakeKey: stake(2), address: addr(2), payout: 300_000, txHash: '' },
      { stakeKey: stake(1), address: addr(1), payout: 100_000, txHash: '' },
    ])
    expect(out.reduce((s, r) => s + r.payout, 0)).toBeLessThanOrEqual(1_000_001)
  })

  it('skips zero-stake and blacklisted delegators, and leaves their stake out of the split', async () => {
    lists[DREP] = [
      { stakeKey: stake(1), delegatedLovelaces: ada(100) },
      { stakeKey: stake(2), delegatedLovelaces: 0 },
      { stakeKey: stake(3), delegatedLovelaces: ada(900) },
      { stakeKey: stake(4), delegatedLovelaces: ada(100) },
    ]
    const { out } = await run(drepSettings({ blacklistWallets: [stake(3)], ...amount(ada(200)) }))

    expect(out.map(({ stakeKey, payout }) => [stakeKey, payout])).toEqual([
      [stake(1), ada(100)],
      [stake(4), ada(100)],
    ])
    // no address lookup for skipped delegators
    expect(api.wallet.getData.mock.calls.map((c) => c[0]).sort()).toEqual([stake(1), stake(4)])
  })

  it('drops delegators whose share floors to 0', async () => {
    lists[DREP] = [
      { stakeKey: stake(1), delegatedLovelaces: ada(999_999) },
      { stakeKey: stake(2), delegatedLovelaces: ada(1) },
    ]
    const { out } = await run(drepSettings(amount(999_999)))
    expect(out.map((r) => r.stakeKey)).toEqual([stake(1)])
  })

  it(`reads every page, ${DREP_PAGES_AT_ONCE} at a time, up to the first empty page`, async () => {
    lists[DREP] = delegatorsOf(1, 950, () => ada(1))
    const { out, last } = await run(drepSettings())

    const pages = api.drep.getDelegators.mock.calls.map((c) => c[1].page)
    expect(pages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(out).toHaveLength(950)
    expect(new Set(out.map((r) => r.payout))).toEqual(new Set([Math.floor(ada(1000) / 950)]))
    expect(last.drep).toEqual({ current: 1, max: 1 })
    expect(last.delegator).toEqual({ current: 950, max: 950 })
  })

  it('stops at an exact multiple of the page size', async () => {
    lists[DREP] = delegatorsOf(1, 400, () => ada(1))
    const { out } = await run(drepSettings())
    expect(api.drep.getDelegators.mock.calls.map((c) => c[1].page)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(out).toHaveLength(400)
  })

  it('pays a stake key listed twice only once', async () => {
    lists[DREP] = [...delegatorsOf(1, 100, () => ada(1)), { stakeKey: stake(50), delegatedLovelaces: ada(1) }, ...delegatorsOf(101, 9, () => ada(1))]
    const { out } = await run(drepSettings(amount(ada(109))))

    expect(out).toHaveLength(109)
    expect(new Set(out.map((r) => r.stakeKey)).size).toBe(109)
    expect(out.every((r) => r.payout === ada(1))).toBe(true)
  })

  it('combines several DReps into one split', async () => {
    lists[DREP] = [{ stakeKey: stake(1), delegatedLovelaces: ada(300) }]
    lists[DREP2] = [{ stakeKey: stake(2), delegatedLovelaces: ada(100) }]
    const { out, last } = await run(drepSettings({ dreps: [DREP, DREP2], ...amount(ada(40)) }))

    expect(out.map(({ stakeKey, payout }) => [stakeKey, payout])).toEqual([
      [stake(1), ada(30)],
      [stake(2), ada(10)],
    ])
    expect(last.drep).toEqual({ current: 2, max: 2 })
  })

  it('pays nothing when no delegator has stake', async () => {
    lists[DREP] = [{ stakeKey: stake(1), delegatedLovelaces: 0 }]
    expect((await run(drepSettings())).out).toEqual([])
  })

  it('surfaces a failed page instead of paying a partial list', async () => {
    lists[DREP] = delegatorsOf(1, 300, () => ada(1))
    api.drep.getDelegators.mockImplementation(async (drepId: string, { page }: { page: number }) => {
      if (page === 3) throw new Error('Chain API rate limit reached, retry shortly')
      return { drepId, page, delegators: pageOf(drepId, page) }
    })
    await expect(run(drepSettings())).rejects.toThrow('rate limit')
  })

  it('never calls the pool routes', async () => {
    lists[DREP] = [{ stakeKey: stake(1), delegatedLovelaces: ada(1) }]
    await run(drepSettings())
    expect(api.stakePool.getDelegators).not.toHaveBeenCalled()
  })
})

// #183: pool delegators are merged by stake key like DRep delegators, and script or off-Cardano payout addresses are
// skipped like holders are (not paid, their stake left out of the split).
describe('#183 delegator snapshots: repeated stake keys and script addresses', () => {
  const DREP = 'drep1y24tjwhn6e436jcsz839r48qslrmtyz6ahxthhr99h7jglq56vmey'
  const scriptAddr = (n: number) => `addr1w${String(n).padStart(92, '0')}`
  const pool = (over: Partial<AirdropSettings> = {}) => settings({ airdropMethod: AirdropMethodType.PoolDelegators, stakePools: ['pool1a'], ...over })

  it('pays a pool delegator listed twice (a repeated page) only once', async () => {
    lists.pool1a = [...delegatorsOf(1, 100, () => ada(1)), { stakeKey: stake(50), delegatedLovelaces: ada(1) }, ...delegatorsOf(101, 9, () => ada(1))]
    const { out } = await run(pool(amount(ada(109))))

    expect(out).toHaveLength(109)
    expect(new Set(out.map((r) => r.stakeKey)).size).toBe(109)
    expect(out.every((r) => r.payout === ada(1))).toBe(true)
  })

  it('pays a delegator of two listed pools once, with its stake counted once', async () => {
    lists.pool1a = [{ stakeKey: stake(1), delegatedLovelaces: ada(100) }]
    lists.pool1b = [
      { stakeKey: stake(1), delegatedLovelaces: ada(100) },
      { stakeKey: stake(2), delegatedLovelaces: ada(100) },
    ]
    const { out } = await run(pool({ stakePools: ['pool1a', 'pool1b'], ...amount(ada(200)) }))
    expect(out.map(({ stakeKey, payout }) => [stakeKey, payout])).toEqual([
      [stake(1), ada(100)],
      [stake(2), ada(100)],
    ])
  })

  it.each([
    ['pool', () => pool(amount(ada(200)))],
    ['DRep', () => settings({ airdropMethod: AirdropMethodType.DrepDelegators, dreps: [DREP], ...amount(ada(200)) })],
  ])('%s: a delegator whose payout address is a script, or not on Cardano, is skipped and left out of the split', async (_kind, s) => {
    const list = [
      { stakeKey: stake(1), delegatedLovelaces: ada(100) },
      { stakeKey: stake(2), delegatedLovelaces: ada(500) },
      { stakeKey: stake(3), delegatedLovelaces: ada(100) },
      { stakeKey: stake(4), delegatedLovelaces: ada(300) },
    ]
    lists.pool1a = list
    lists[DREP] = list
    api.wallet.getData.mockImplementation(async (stakeKey: string) => {
      const n = numOf(stakeKey)
      if (n === 2) return { stakeKey, addresses: [{ address: scriptAddr(2), isScript: true }] }
      if (n === 4) return { stakeKey, addresses: [{ address: 'addr_test1qq', isScript: false }] }
      return { stakeKey, addresses: [{ address: addr(n), isScript: false }] }
    })
    const { out } = await run(s())
    expect(out).toEqual([
      { stakeKey: stake(1), address: addr(1), payout: ada(100), txHash: '' },
      { stakeKey: stake(3), address: addr(3), payout: ada(100), txHash: '' },
    ])
  })
})
