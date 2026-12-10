// #158: the payout step's numbers are the numbers the payout sends.
import { describe, expect, it } from 'vitest'
import type { PayoutRecipient } from '@/@types'
import { countOnList, formatPayoutAmount, onListOnly, payoutTotals, receiptRows, sortPayoutRows, statusAfterReceipt, walletsLabel, withRoundUp } from './payout-display'

const r = (n: number, payout: number, txHash?: string): PayoutRecipient => ({ stakeKey: `stake${n}`, address: `addr${n}`, payout, ...(txHash ? { txHash } : {}) })
const ADA = { tokenId: 'lovelace', ticker: 'ADA', decimals: 6 }
const TOKEN = { tokenId: 'policy.token', ticker: 'ADA', decimals: 0 }

describe('payoutTotals', () => {
  it('leaves wallets under the minimum out of the amount and the wallets', () => {
    const t = payoutTotals([r(1, 5_000_000), r(2, 500_000), r(3, 2_000_000, 'tx')], 'lovelace')
    expect(t).toMatchObject({ amount: 7_000_000, wallets: 2, listSize: 3, underMin: 1, underMinShortfall: 500_000, paid: 1, range: { min: 2_000_000, max: 5_000_000 } })
    expect(walletsLabel(t)).toBe('2/3')
  })
  it('has no minimum for tokens', () => {
    const t = payoutTotals([r(1, 5), r(2, 1)], 'policy.token')
    expect(t).toMatchObject({ amount: 6, wallets: 2, underMin: 0 })
    expect(walletsLabel(t)).toBe('2')
  })
  it('a wallet under the minimum that was paid counts as paid, not skipped', () => {
    const t = payoutTotals([r(1, 5_000_000), r(2, 500_000, 'tx')], 'lovelace')
    expect(t).toMatchObject({ amount: 5_500_000, wallets: 2, underMin: 0, paid: 1 })
  })
  it('nothing sent: no range', () => {
    expect(payoutTotals([r(1, 1)], 'lovelace').range).toBeNull()
  })
})

describe('formatPayoutAmount', () => {
  it('picks ₳ by token id, not ticker', () => {
    expect(formatPayoutAmount(1_500_000, ADA)).toBe('₳1.5')
    // a token whose ticker is "ADA" is not ADA
    expect(formatPayoutAmount(15, TOKEN)).toBe('15 ADA')
  })
})

describe('sortPayoutRows', () => {
  it('sorts a copy: unpaid first, then largest payout', () => {
    const list = [r(1, 1, 'tx'), r(2, 2), r(3, 3)]
    const before = [...list]
    expect(sortPayoutRows(list).map((x) => x.stakeKey)).toEqual(['stake3', 'stake2', 'stake1'])
    expect(list).toEqual(before)
  })
})

describe('paid counts', () => {
  it('counts wallets on the list only, once each', () => {
    const list = [r(1, 1), r(2, 1)]
    const paid = [{ stakeKey: 'stake1' }, { stakeKey: 'stake1' }, { stakeKey: 'gone' }]
    expect(countOnList(paid, list)).toBe(1)
    expect(onListOnly(paid, list)).toHaveLength(2)
  })
})

describe('receiptRows', () => {
  const fee = { lovelace: 2_000_000, address: 'addrDev', stakeKey: 'stakeDev', txHash: 'feeTx' }
  it('lists the fee wallet’s payout and the service fee separately', () => {
    const rows = receiptRows([{ ...r(9, 3_000_000, 'tx1'), stakeKey: 'stakeDev', address: 'addrDev' }, r(2, 100_000)], ADA, { ...fee, paid: true })
    expect(rows).toEqual([
      { amount: 3, tokenName: 'ADA', address: 'addrDev', stakeKey: 'stakeDev', txHash: 'tx1', note: 'paid' },
      { amount: 0.1, tokenName: 'ADA', address: 'addr2', stakeKey: 'stake2', txHash: '', note: 'skipped: under the minimum' },
      { amount: 2, tokenName: 'ADA', address: 'addrDev', stakeKey: 'stakeDev', txHash: 'feeTx', note: 'service fee' },
    ])
  })
  it('no fee row before the fee is paid', () => {
    expect(receiptRows([r(1, 5_000_000)], ADA, { ...fee, paid: false })).toHaveLength(1)
  })
})

describe('statusAfterReceipt', () => {
  const cleared = { type: 'info', title: '', message: '' }
  it("keeps a warning about the payout (history not saved) after the receipt downloads", () => {
    const warning = { type: 'warning', title: '', message: 'Payout finished, but 1 transaction(s) could not be saved to the airdrop history' }
    expect(statusAfterReceipt(warning, 'Error downloading receipt', cleared)).toBe(warning)
  })
  it("clears only the receipt's own earlier error", () => {
    expect(statusAfterReceipt({ type: 'error', title: 'Error downloading receipt', message: 'x' }, 'Error downloading receipt', cleared)).toBe(cleared)
  })
})

describe('withRoundUp (#176)', () => {
  it('raises the saved wallets under the minimum to it, and nothing else', () => {
    const list = [r(1, 400_000), r(2, 5_000_000), r(3, 300_000)]
    expect(withRoundUp(list, ['stake1', 'stake2', 'stake9'], 'lovelace')).toEqual([r(1, 1_000_000), r(2, 5_000_000), r(3, 300_000)])
  })
  it('nothing saved, or a token payout: the list as is', () => {
    const list = [r(1, 400_000)]
    expect(withRoundUp(list, null, 'lovelace')).toEqual(list)
    expect(withRoundUp(list, ['stake1'], 'policy.token')).toEqual(list)
  })
})

describe('receiptRows: the amounts paid (#176)', () => {
  it('a paid wallet shows what its TX carried', () => {
    const rows = receiptRows([r(1, 400_000, 'tx1'), r(2, 2_000_000)], ADA, { paid: false, lovelace: 0, address: '', stakeKey: '' }, [{ stakeKey: 'stake1', quantity: 1_000_000 }])
    expect(rows.map((x) => x.amount)).toEqual([1, 2])
  })
})

