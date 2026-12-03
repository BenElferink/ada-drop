import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { KupoMatch } from '@/utils/kupo'

const fetchUnspentMatches = vi.hoisted(() => vi.fn())
vi.mock('@/utils/kupo', () => ({ fetchUnspentMatches }))

import { aggregateAssetHolders, clearAssetHoldersCache, getAssetHolders, kupoAsset } from './assetHolders'

const POLICY = 'c0e65618da9d3d39d20d0f7cdefc6481aebe616fe063a447d8647c90'
const NAME = '56454741'
const KEY = `${POLICY}.${NAME}`
const OTHER = `${POLICY}.00`

const utxo = (address: string, quantity: number | bigint, slot: number, outputIndex: number, extra: Record<string, number> = {}): KupoMatch => ({
  transaction_id: `${slot}-${outputIndex}`,
  output_index: outputIndex,
  address,
  value: { coins: 1_500_000, assets: { [KEY]: quantity as number, ...extra } },
  created_at: { slot_no: slot, header_hash: 'h' },
})

describe('aggregateAssetHolders', () => {
  it('sums each address and orders by its earliest (slot, output index), like the Blockfrost API', () => {
    const holders = aggregateAssetHolders(
      [
        utxo('addr_c', 5, 300, 0),
        utxo('addr_a', 1, 200, 3),
        utxo('addr_b', 7, 200, 1),
        utxo('addr_a', 2, 100, 9), // makes addr_a's earliest (100, 9)
        utxo('addr_c', 5, 50, 4, { [OTHER]: 99 }), // makes addr_c's earliest (50, 4)
      ],
      KEY
    )

    expect(holders).toEqual([
      { address: 'addr_c', quantity: '10' },
      { address: 'addr_a', quantity: '3' },
      { address: 'addr_b', quantity: '7' },
    ])
  })

  it('compares output index only within the same slot, and breaks full ties by address', () => {
    const holders = aggregateAssetHolders([utxo('addr_z', 1, 10, 0), utxo('addr_y', 1, 10, 0), utxo('addr_x', 1, 10, 2), utxo('addr_w', 1, 9, 5)], KEY)
    expect(holders.map((h) => h.address)).toEqual(['addr_w', 'addr_y', 'addr_z', 'addr_x'])
  })

  it('keeps exact totals past 2^53', () => {
    const big = 10n ** 18n
    const holders = aggregateAssetHolders([utxo('addr_a', big, 1, 0), utxo('addr_a', big + 1n, 2, 0)], KEY)
    expect(holders).toEqual([{ address: 'addr_a', quantity: (2n * big + 1n).toString() }])
  })

  it('ignores outputs without the asset', () => {
    const match = utxo('addr_a', 1, 1, 0)
    delete match.value.assets
    expect(aggregateAssetHolders([match], KEY)).toEqual([])
  })
})

describe('kupoAsset', () => {
  it('builds the pattern from a token id', () => {
    expect(kupoAsset(POLICY + NAME)).toEqual({ pattern: KEY, key: KEY })
    expect(kupoAsset((POLICY + NAME).toUpperCase())).toEqual({ pattern: KEY, key: KEY })
  })

  it.each([['empty asset name', POLICY], ['not hex', `${POLICY}zz`], ['odd length name', `${POLICY}abc`], ['lovelace', 'lovelace']])(
    'returns null for %s',
    (_label, tokenId) => {
      expect(kupoAsset(tokenId)).toBeNull()
    }
  )
})

describe('getAssetHolders cache', () => {
  beforeEach(() => {
    clearAssetHoldersCache()
    fetchUnspentMatches.mockReset()
  })

  it('scans once per token for all pages, then again 10 minutes after the last read', async () => {
    fetchUnspentMatches.mockResolvedValue([utxo('addr_a', 1, 1, 0)])

    expect(await getAssetHolders(POLICY + NAME, 0)).toEqual({ holders: [{ address: 'addr_a', quantity: '1' }], cached: false })
    expect((await getAssetHolders(POLICY + NAME, 60_000)).cached).toBe(true)
    expect(fetchUnspentMatches).toHaveBeenCalledTimes(1)
    expect(fetchUnspentMatches).toHaveBeenCalledWith(KEY)

    expect((await getAssetHolders(POLICY + NAME, 60_000 + 10 * 60 * 1000 + 1)).cached).toBe(false)
    expect(fetchUnspentMatches).toHaveBeenCalledTimes(2)
  })

  it('keeps a scan alive while pages keep being read', async () => {
    fetchUnspentMatches.mockResolvedValue([utxo('addr_a', 1, 1, 0)])
    const MIN = 60_000

    await getAssetHolders(POLICY + NAME, 0)
    expect((await getAssetHolders(POLICY + NAME, 9 * MIN)).cached).toBe(true)
    expect((await getAssetHolders(POLICY + NAME, 18 * MIN)).cached).toBe(true) // 9 min after the last read
    expect(fetchUnspentMatches).toHaveBeenCalledTimes(1)
    expect((await getAssetHolders(POLICY + NAME, 29 * MIN)).cached).toBe(false) // 11 min idle
  })

  it('rescans 30 minutes after a scan even while pages keep being read', async () => {
    fetchUnspentMatches.mockResolvedValue([utxo('addr_a', 1, 1, 0)])
    const MIN = 60_000

    await getAssetHolders(POLICY + NAME, 0)
    for (const at of [8, 16, 24]) expect((await getAssetHolders(POLICY + NAME, at * MIN)).cached).toBe(true)
    expect((await getAssetHolders(POLICY + NAME, 30 * MIN)).cached).toBe(false)
    expect(fetchUnspentMatches).toHaveBeenCalledTimes(2)
  })

  it('keeps a token that is still being read while 40 other tokens pass through', async () => {
    fetchUnspentMatches.mockResolvedValue([utxo('addr_a', 1, 1, 0)])
    const other = (i: number) => POLICY + i.toString(16).padStart(4, '0')

    await getAssetHolders(POLICY + NAME, 0)
    for (let i = 0; i < 40; i++) {
      await getAssetHolders(other(i), i + 1)
      if (i % 5 === 0) expect((await getAssetHolders(POLICY + NAME, i + 1)).cached).toBe(true)
    }
    expect((await getAssetHolders(POLICY + NAME, 100)).cached).toBe(true)
    expect(fetchUnspentMatches).toHaveBeenCalledTimes(41)
  })

  it('shares one scan between concurrent requests', async () => {
    let release: (value: KupoMatch[]) => void = () => {}
    fetchUnspentMatches.mockReturnValue(new Promise((resolve) => (release = resolve)))

    const first = getAssetHolders(POLICY + NAME, 0)
    const second = getAssetHolders(POLICY + NAME, 1)
    release([utxo('addr_a', 1, 1, 0)])

    expect((await first).holders).toEqual((await second).holders)
    expect(fetchUnspentMatches).toHaveBeenCalledTimes(1)
  })

  it('does not cache a failed scan', async () => {
    fetchUnspentMatches.mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce([utxo('addr_a', 1, 1, 0)])

    await expect(getAssetHolders(POLICY + NAME, 0)).rejects.toThrow('busy')
    expect((await getAssetHolders(POLICY + NAME, 1)).holders).toHaveLength(1)
    expect(fetchUnspentMatches).toHaveBeenCalledTimes(2)
  })

  it('refuses tokens Kupo cannot match', async () => {
    await expect(getAssetHolders(POLICY)).rejects.toThrow("Kupo can't match")
    expect(fetchUnspentMatches).not.toHaveBeenCalled()
  })
})
