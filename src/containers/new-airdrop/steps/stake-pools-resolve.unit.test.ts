import { describe, expect, it, vi } from 'vitest'
import { resolvePools, resolveStakePools, type PoolLookup } from './stake-pools-resolve'
import { INIT_AIRDROP_SETTINGS } from '@/constants'
import type { AirdropSettings } from '@/@types'

const POOL = 'pool1' + 'm'.repeat(51)
const OTHER_POOL = 'pool1' + 'n'.repeat(51)

// a lookup that also knows the pools by ticker
const pools: Record<string, { poolId: string; ticker: string }> = {
  MOCK: { poolId: POOL, ticker: 'MOCK' },
  [POOL]: { poolId: POOL, ticker: 'MOCK' },
  [OTHER_POOL]: { poolId: OTHER_POOL, ticker: 'OTHR' },
}
const lookup = () =>
  vi.fn<PoolLookup>(async (s) => {
    if (!pools[s]) throw new Error('400')
    return pools[s]
  })

// what the modal's Next does with the step's getData(): `{ ...prev, ...getData() }`
const settings = { ...INIT_AIRDROP_SETTINGS, airdropMethod: 'Stake Pool Delegators' } as AirdropSettings
const confirm = (stepData: { stakePools: string[] }) => ({ ...settings, ...stepData })

describe('resolveStakePools (#123)', () => {
  it('a pool entered by ticker and confirmed at once reaches the settings as its pool ID', async () => {
    // the input still holds the ticker: the 1 s debounced lookup hasn't replaced it yet
    const { data, hasError } = await resolveStakePools({ stakePools: ['MOCK'] }, lookup())

    expect(hasError).toBe(false)
    // before the fix getData() returned the input as typed, and the snapshot asked for the delegators of "MOCK"
    expect(confirm(data).stakePools).toEqual([POOL])
  })

  it('one pool entered twice is one pool, so its delegators are paid once', async () => {
    const { data } = await resolveStakePools({ stakePools: ['MOCK', OTHER_POOL, POOL] }, lookup())
    expect(confirm(data).stakePools).toEqual([POOL, OTHER_POOL])
  })

  it('pool IDs the debounce already resolved come back unchanged', async () => {
    const { data, infos, hasError } = await resolveStakePools({ stakePools: [POOL, OTHER_POOL] }, lookup())

    expect(data).toEqual({ stakePools: [POOL, OTHER_POOL] })
    expect(infos.map((i) => i.ticker)).toEqual(['MOCK', 'OTHR'])
    expect(hasError).toBe(false)
  })

  it('empty rows are left out and not looked up', async () => {
    const l = lookup()
    const { data } = await resolveStakePools({ stakePools: ['', POOL, ''] }, l)

    expect(data).toEqual({ stakePools: [POOL] })
    expect(l).toHaveBeenCalledTimes(1)
  })

  it('an entry that cannot be resolved is an error and stays as typed', async () => {
    const { data, hasError } = await resolveStakePools({ stakePools: ['nope', 'MOCK'] }, lookup())

    expect(hasError).toBe(true)
    expect(data).toEqual({ stakePools: ['nope', POOL] })
  })
})

describe('resolvePools', () => {
  it('keeps the order, keeps empty entries, drops resolved duplicates and keeps failed entries as typed', async () => {
    expect((await resolvePools(['MOCK', '', OTHER_POOL, POOL, 'z', 'z'], lookup())).poolIds).toEqual([POOL, '', OTHER_POOL, 'z', 'z'])
  })

  it('a lookup that throws or has no pool ID is an error, not a crash', async () => {
    const down: PoolLookup = async () => {
      throw new Error('503')
    }
    expect(await resolvePools(['a'], down)).toEqual({ poolIds: ['a'], infos: [], hasError: true })
    expect(await resolvePools(['a'], async () => ({ poolId: '', ticker: '' }))).toEqual({ poolIds: ['a'], infos: [], hasError: true })
  })
})
