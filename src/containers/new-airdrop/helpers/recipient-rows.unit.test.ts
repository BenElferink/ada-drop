// #121: a Custom List row whose wallet is a script address is never a recipient (it used to reach the payout with an
// empty address and a positive amount). It is listed as skipped, with its row number. Every other row is unchanged.
import { describe, expect, it } from 'vitest'
import type { Wallet } from '@/@types'
import { StatusType } from '@/@types/status'
import { mergeByStakeKey, parseRecipientRows, SCRIPT_WALLET_SKIPPED, type RowError } from './recipient-rows'

const stake = (n: number) => `stake1u${String(n).padStart(52, '0')}`
const addr = (n: number) => `addr1q${String(n).padStart(92, '0')}`
const scriptAddr = (n: number) => `addr1w${String(n).padStart(92, '0')}`

/** walletN → stake key N; scriptN → a script address; the named ones fail in each way the step handles. */
const getWallet = async (id: string): Promise<Wallet> => {
  if (id === 'testnet') return { stakeKey: stake(90), addresses: [{ address: 'addr_test1qq', isScript: false }] } as Wallet
  if (id === 'enterprise') return { stakeKey: '', addresses: [{ address: addr(92), isScript: false }] } as Wallet
  if (id === 'bad') throw { response: { data: 'Please provide a valid wallet identifier' } }
  let m = id.match(/^script(\d+)$/)
  if (m) return { stakeKey: stake(500 + Number(m[1])), addresses: [{ address: scriptAddr(Number(m[1])), isScript: true }] } as Wallet
  m = id.match(/^wallet(\d+)$/)
  if (!m) throw { response: { data: 'Please provide a valid wallet identifier' } }
  return { stakeKey: stake(Number(m[1])), addresses: [{ address: addr(Number(m[1])), isScript: false }] } as Wallet
}

const skippedRow = (row: number, n: number): RowError => ({ row, type: StatusType.Warning, message: SCRIPT_WALLET_SKIPPED, origin: scriptAddr(n) })
const isScriptRow = (row: Record<string, unknown>) => Object.values(row).some((v) => /^script\d+$/.test(String(v)))

describe('parseRecipientRows: script wallet rows', () => {
  it('a script wallet row with an amount is not a recipient, and is listed as skipped with its row number', async () => {
    const skips: RowError[] = []
    const rows = [
      { Amount: 10, Wallet: 'wallet1' },
      { Amount: 20, Wallet: 'script1' },
      { Amount: 5, Wallet: 'wallet2' },
    ]
    const { recipients, errors, skipped } = await parseRecipientRows(rows, 0, { getWallet, onSkip: (s) => skips.push(s) })

    expect(recipients).toEqual([
      { stakeKey: stake(1), address: addr(1), txHash: '', payout: 10 },
      { stakeKey: stake(2), address: addr(2), txHash: '', payout: 5 },
    ])
    expect(recipients.every(({ address }) => !!address)).toBe(true)
    expect(errors).toEqual([])
    expect(skipped).toEqual([skippedRow(2, 1)])
    // the step lists them as they're found
    expect(skips).toEqual(skipped)
  })

  it.each([
    ['amount before wallet', { Amount: 7, Wallet: 'script3' }],
    ['wallet before amount', { Wallet: 'script3', Amount: 7 }],
    ['other column names', { 'Stake Key': 'script3', ' AMOUNT ': '7' }],
  ])('the column order does not matter: %s', async (_, row) => {
    for (const decimals of [0, 6]) {
      const { recipients, errors, skipped } = await parseRecipientRows([{ Amount: 1, Wallet: 'wallet1' }, row], decimals, { getWallet })
      expect(recipients.map(({ stakeKey }) => stakeKey)).toEqual([stake(1)])
      expect(errors).toEqual([])
      expect(skipped).toEqual([skippedRow(2, 3)])
    }
  })

  it('a sheet of only script wallets has no recipients', async () => {
    const { recipients, errors, skipped } = await parseRecipientRows(
      [
        { Amount: 1, Wallet: 'script1' },
        { Wallet: 'script2', Amount: 2 },
      ],
      6,
      { getWallet }
    )
    expect(recipients).toEqual([])
    expect(errors).toEqual([])
    expect(skipped).toEqual([skippedRow(1, 1), skippedRow(2, 2)])
  })

  it('a script wallet row keeps its other problems (they still block the step)', async () => {
    const { recipients, errors, skipped } = await parseRecipientRows([{ Amount: 'abc', Wallet: 'script1' }, { Wallet: 'script2' }], 0, { getWallet })
    expect(recipients).toEqual([])
    expect(errors).toEqual([
      { row: 1, type: StatusType.Error, message: 'Amount is invalid', origin: 'abc' },
      { row: 2, type: StatusType.Error, message: 'Row is missing required columns', origin: 'amount' },
    ])
    expect(skipped).toEqual([skippedRow(1, 1), skippedRow(2, 2)])
  })

  describe('every other row gives the same result as before', () => {
    const OTHER_ROWS: Record<string, unknown>[] = [
      { Amount: '10', Wallet: 'wallet1' },
      { Wallet: 'wallet2', Amount: 250 },
      { Amount: '0.5', Wallet: 'wallet3' },
      { Amount: '₳1,000.5', Wallet: 'wallet4' },
      { Amount: 5, Wallet: 'wallet5' },
      { Amount: 5, Wallet: 'wallet6' },
      { Amount: '-3', Wallet: 'wallet7' },
      { Amount: 1, Wallet: 'testnet' },
      { Amount: 3, Wallet: 'enterprise' },
      { Amount: 4, Wallet: 'bad' },
      { Wallet: 'wallet8' },
      { Amount: 2 },
      { Name: 'x', Amount: 3, Wallet: 'wallet9', Extra: 'y' },
    ]
    // the same sheet with script rows at the start, in the middle and at the end, in both column orders
    const WITH_SCRIPTS: Record<string, unknown>[] = [
      { Amount: 99, Wallet: 'script1' },
      ...OTHER_ROWS.slice(0, 5),
      { Wallet: 'script2', Amount: '1,000' },
      ...OTHER_ROWS.slice(5),
      { Amount: 0.000001, Wallet: 'script3' },
    ]

    it('a sheet without script wallets skips nothing', async () => {
      for (const decimals of [0, 6]) {
        const { skipped } = await parseRecipientRows(OTHER_ROWS, decimals, { getWallet })
        expect(skipped).toEqual([])
      }
    })

    it('adding script wallet rows changes nothing for the other rows', async () => {
      for (const decimals of [0, 6]) {
        const without = await parseRecipientRows(OTHER_ROWS, decimals, { getWallet })
        const progress: number[][] = []
        const withScripts = await parseRecipientRows(WITH_SCRIPTS, decimals, { getWallet, onRow: (c, m) => progress.push([c, m]) })

        // same recipients, same order
        expect(withScripts.recipients).toEqual(without.recipients)
        // same problems, on the same rows of the sheet
        const sheetRow = WITH_SCRIPTS.map((r, i) => (isScriptRow(r) ? -1 : i + 1)).filter((n) => n > 0)
        expect(withScripts.errors).toEqual(without.errors.map((e) => ({ ...e, row: sheetRow[e.row - 1] })))
        expect(withScripts.skipped).toEqual([skippedRow(1, 1), skippedRow(7, 2), skippedRow(WITH_SCRIPTS.length, 3)])
        // every row is still counted
        expect(progress).toEqual(WITH_SCRIPTS.map((_, i) => [i + 1, WITH_SCRIPTS.length]))
      }
    })
  })
})

describe('parseRecipientRows: the same wallet twice (#147)', () => {
  it('pays a wallet listed in several rows once, with the amounts added', async () => {
    const rows = [
      { wallet: 'wallet1', amount: '5' },
      { wallet: 'wallet2', amount: '3' },
      { wallet: 'wallet1', amount: '2.5' },
    ]
    const { recipients, errors } = await parseRecipientRows(rows, 6, { getWallet })
    expect(errors).toEqual([])
    expect(recipients).toEqual([
      { stakeKey: stake(1), address: addr(1), txHash: '', payout: 7_500_000 },
      { stakeKey: stake(2), address: addr(2), txHash: '', payout: 3_000_000 },
    ])
  })

  it('leaves rows without a stake key alone', () => {
    const noKey = { stakeKey: '', address: '', txHash: '', payout: 1 }
    expect(mergeByStakeKey([noKey, { ...noKey }])).toHaveLength(2)
  })
})
