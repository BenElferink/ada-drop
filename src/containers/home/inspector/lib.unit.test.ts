import { describe, expect, it } from 'vitest'
import { averageAmount, exactAmount, exportName, exportRows, fetchAllRecipients, readSelection, writeSelection } from './lib'

describe('amounts', () => {
  it('keeps every digit and drops grouping', () => {
    expect(exactAmount('123456789012345678901234567890', 0)).toBe('123456789012345678901234567890')
    expect(exactAmount('1234567890001', 6)).toBe('1234567.890001')
    expect(exactAmount('1000000', 6)).toBe('1')
  })

  it('averages per wallet without rounding to whole units', () => {
    expect(averageAmount('3000000', 3, 6)).toBe('1')
    expect(averageAmount('10', 4, 0)).toBe('2.5')
    expect(averageAmount('10', 0, 0)).toBe('—')
  })
})

describe('URL selection', () => {
  it('round-trips airdrop and tx, keeping other params', () => {
    const search = writeSelection('?utm=x', { airdrop: 'a 1', tx: 'ff' })
    expect(readSelection(search)).toEqual({ airdrop: 'a 1', tx: 'ff' })
    expect(search).toContain('utm=x')
  })

  it('clears both on close and ignores a tx without an airdrop', () => {
    expect(writeSelection('?airdrop=a&tx=ff', { airdrop: '', tx: 'ff' })).toBe('')
    expect(readSelection('?tx=ff')).toEqual({ airdrop: '', tx: '' })
  })
})

describe('export', () => {
  it('writes one row per wallet with the handle where known', () => {
    const items = [
      { stakeKey: 'stake1a', txHash: 't1', qty: '1500000' },
      { stakeKey: 'stake1b', txHash: 't1', qty: '1' },
    ]
    expect(exportRows(items, new Map([['stake1a', '$alice']]), 6).slice(1)).toEqual([
      ['stake1a', '$alice', '1.5', 't1'],
      ['stake1b', '', '0.000001', 't1'],
    ])
  })

  it('keeps the order given (biggest first, as the API pages them)', () => {
    const items = [
      { stakeKey: 'stake1b', txHash: 't2', qty: '20' },
      { stakeKey: 'stake1a', txHash: 't1', qty: '10' },
      { stakeKey: 'stake1c', txHash: 't1', qty: '10' },
    ]
    expect(exportRows(items, new Map(), 0).slice(1).map((r) => r[0])).toEqual(['stake1b', 'stake1a', 'stake1c'])
  })

  it('builds a safe file name', () => {
    expect(exportName('H/S K', '2026-11-20T00:00:00.000Z')).toBe('ada-drop_HSK_2026-11-20')
    expect(exportName('₳', '2026-11-20T00:00:00.000Z')).toBe('ada-drop_token_2026-11-20')
  })

  const item = (stakeKey: string) => ({ stakeKey, txHash: 't', qty: '1' })
  const pages = new Map([
    [undefined, { items: [item('a'), item('b')], nextCursor: '2' }],
    ['2', { items: [item('c')], nextCursor: null }],
  ])

  it('collects every page in order', async () => {
    const all = await fetchAllRecipients(async (cursor) => pages.get(cursor)!, 3)
    expect(all.map((r) => r.stakeKey)).toEqual(['a', 'b', 'c'])
  })

  it('fails instead of returning part of the wallets', async () => {
    await expect(fetchAllRecipients(async (cursor) => pages.get(cursor)!, 4)).rejects.toThrow('Got 3 of 4')
    const broken = async (cursor?: string) => {
      if (cursor) throw new Error('offline')
      return pages.get(cursor)!
    }
    await expect(fetchAllRecipients(broken, 3)).rejects.toThrow('offline')
  })
})
