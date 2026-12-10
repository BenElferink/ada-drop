// #121: a Custom List row whose wallet is a script address is never a recipient (it used to reach the payout with an
// empty address and a positive amount). It is listed as skipped, with its row number. Every other row is unchanged.
import { describe, expect, it } from 'vitest'
import { ApiRequestError } from '@/functions/getWithRetry'
import type { Wallet } from '@/@types'
import { StatusType } from '@/@types/status'
import { CHAIN_API_CONCURRENCY } from '@/constants'
import { AMOUNT_DECIMAL_COMMA, AMOUNT_DOTS, AMOUNT_NEGATIVE } from './amount-cell'
import { INVALID_WALLET_ID, mergeByStakeKey, parseRecipientRows, SCRIPT_WALLET_SKIPPED, type RowError } from './recipient-rows'

const stake = (n: number) => `stake1u${String(n).padStart(52, '0')}`
const addr = (n: number) => `addr1q${String(n).padStart(92, '0')}`
const scriptAddr = (n: number) => `addr1w${String(n).padStart(92, '0')}`

/** walletN → stake key N; scriptN → a script address; the named ones fail in each way the step handles. */
const getWallet = async (id: string): Promise<Wallet> => {
  if (id === 'testnet') return { stakeKey: stake(90), addresses: [{ address: 'addr_test1qq', isScript: false }] } as Wallet
  if (id === 'enterprise') return { stakeKey: '', addresses: [{ address: addr(92), isScript: false }] } as Wallet
  if (id === 'bad') throw new ApiRequestError('Please provide a valid wallet identifer: $handle / addr1... / stake1...', 400, false)
  let m = id.match(/^script(\d+)$/)
  if (m) return { stakeKey: stake(500 + Number(m[1])), addresses: [{ address: scriptAddr(Number(m[1])), isScript: true }] } as Wallet
  m = id.match(/^wallet(\d+)$/)
  if (!m) throw new ApiRequestError('Please provide a valid wallet identifer: $handle / addr1... / stake1...', 400, false)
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
      { Wallet: 'script2', Amount: '1,000,000' },
      ...OTHER_ROWS.slice(5),
      { Amount: 3, Wallet: 'script3' },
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

describe('parseRecipientRows: amounts in exponent form or past the decimals are exact or refused (#132)', () => {
  /** The Amount column as the step gets it: a real sheet, read by xlsx the way the Upload File step reads it. */
  const xlsxRows = async (amounts: unknown[]) => {
    const { read, utils, write } = await import('xlsx')
    const sheet = utils.aoa_to_sheet([['Amount', 'Wallet'], ...amounts.map((a, i) => [a, `wallet${i + 1}`])])
    const buffer = write({ SheetNames: ['s'], Sheets: { s: sheet } }, { type: 'buffer', bookType: 'xlsx' })
    const wb = read(buffer, { type: 'buffer' })
    return utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]])
  }
  const csvRows = async (amounts: string[]) => {
    const { read, utils } = await import('xlsx')
    const wb = read(['Amount,Wallet', ...amounts.map((a, i) => `${a},wallet${i + 1}`)].join('\n'), { type: 'string' })
    return utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]])
  }
  const parse = async (rows: Record<string, unknown>[], decimals: number) => {
    const { recipients, errors } = await parseRecipientRows(rows, decimals, { getWallet })
    return {
      paid: Object.fromEntries(recipients.map((r) => [Number(r.stakeKey.slice(7)), r.payout])),
      errors: errors.map(({ row, message, origin }) => [row, message, origin]),
    }
  }

  it('an xlsx number cell is read from its value, exponent included', async () => {
    const rows = await xlsxRows([1e6, 1.5e3, 1e-7, 2.5e-6])
    expect(rows.map((r) => r.Amount)).toEqual([1e6, 1500, 1e-7, 2.5e-6])
    expect(await parse(rows, 8)).toEqual({ paid: { 1: 1e14, 2: 1.5e11, 3: 10, 4: 250 }, errors: [] })
  })

  it('an xlsx text cell in exponent form is read as that number', async () => {
    const rows = await xlsxRows(['1e6', '1.5E+3', '2E-1', ' 1.5e3 '])
    expect(rows.map((r) => r.Amount)).toEqual(['1e6', '1.5E+3', '2E-1', ' 1.5e3 '])
    expect(await parse(rows, 2)).toEqual({ paid: { 1: 100_000_000, 2: 150_000, 3: 20, 4: 150_000 }, errors: [] })
  })

  it('a CSV cell in exponent form is read as that number', async () => {
    const rows = await csvRows(['1e6', '1.5E+3', '1e-7', '"1.5E+3"'])
    expect(await parse(rows, 8)).toEqual({ paid: { 1: 1e14, 2: 1.5e11, 3: 10, 4: 1.5e11 }, errors: [] })
  })

  it('1e-7 with 0 decimals is refused, never paid 17 tokens', async () => {
    for (const rows of [await xlsxRows([1e-7]), await xlsxRows(['1e-7']), await csvRows(['1e-7']), [{ Amount: 1e-7, Wallet: 'wallet1' }]])
      expect(await parse(rows, 0)).toEqual({ paid: {}, errors: [[1, 'Amount has decimals, but this token has none: round it in the sheet', String(rows[0].Amount)]] })
  })

  it('decimals past the token decimals are refused, not floored', async () => {
    const rows = await xlsxRows([0.123, '0.123', 2.5e-7, '1.000', 0.1])
    expect(await parse(rows, 2)).toEqual({
      paid: { 4: 100, 5: 10 },
      errors: [
        [1, 'Amount has more than 2 decimals, this token\'s maximum: round it in the sheet', '0.123'],
        [2, 'Amount has more than 2 decimals, this token\'s maximum: round it in the sheet', '0.123'],
        [3, 'Amount has more than 2 decimals, this token\'s maximum: round it in the sheet', '2.5e-7'],
      ],
    })
    // a CSV number past what a double holds is read as the nearest double, whose digits are then too many
    expect((await parse(await csvRows(['0.1234567890123456789']), 6)).errors).toEqual([
      [1, 'Amount has more than 6 decimals, this token\'s maximum: round it in the sheet', '0.12345678901234568'],
    ])
  })

  it('more base units than a number holds exactly are refused, not rounded', async () => {
    const rows = await xlsxRows([1e21, '12345678901234567', Number.MAX_SAFE_INTEGER, '9007199254740992'])
    expect(await parse(rows, 0)).toEqual({
      paid: { 3: Number.MAX_SAFE_INTEGER },
      errors: [
        [1, 'Amount is too large to pay exactly', '1e+21'],
        [2, 'Amount is too large to pay exactly', '12345678901234567'],
        [4, 'Amount is too large to pay exactly', '9007199254740992'],
      ],
    })
    // 0.01 of a token with 18 decimals is already past the limit
    expect((await parse(await xlsxRows([0.01, 0.009]), 18)).errors.map(([row, message]) => [row, message])).toEqual([[1, 'Amount is too large to pay exactly']])
  })

  it('text with an exponent among other text is refused, not read without its e', async () => {
    const rows = [{ Amount: '2e6 ADA', Wallet: 'wallet1' }, { Amount: '₳1.5E+3', Wallet: 'wallet2' }]
    expect(await parse(rows, 0)).toEqual({ paid: {}, errors: [[1, 'Amount is invalid', '2e6 ADA'], [2, 'Amount is invalid', '₳1.5E+3']] })
  })

  it('zero and non-finite number cells are invalid, a negative one has a minus sign', async () => {
    const rows = [0, -0, NaN, Infinity].map((Amount, i) => ({ Amount, Wallet: `wallet${i + 1}` }))
    expect((await parse(rows, 0)).errors.map(([row, message]) => [row, message])).toEqual(rows.map((_, i) => [i + 1, 'Amount is invalid']))
    expect((await parse([{ Amount: -5, Wallet: 'wallet1' }], 0)).errors).toEqual([[1, AMOUNT_NEGATIVE, '-5']])
  })

  // #180: `-5` paid 5, `1,5` paid 15 and `1.234,56` paid 1.23456, with no problem listed
  it('a sign or a decimal comma is refused on its row, never changed', async () => {
    const rows = [
      { Amount: '-5', Wallet: 'wallet1' },
      { Amount: '1,5', Wallet: 'wallet2' },
      { Amount: '1.234,56', Wallet: 'wallet3' },
      { Amount: '1,000,000', Wallet: 'wallet4' },
      { Amount: '2', Wallet: 'wallet5' },
    ]
    expect(await parse(rows, 6)).toEqual({
      paid: { 4: 1_000_000_000_000, 5: 2_000_000 },
      errors: [
        [1, AMOUNT_NEGATIVE, '-5'],
        [2, AMOUNT_DECIMAL_COMMA, '1,5'],
        [3, AMOUNT_DECIMAL_COMMA, '1.234,56'],
      ],
    })
  })

  it('text cells are read as the number inside them; a second dot is refused (#180)', async () => {
    const rows = ['₳1,000.29', '0.2.9', '..29', '0..29', '12 345', '$0.57 ADA'].map((Amount, i) => ({ Amount, Wallet: `wallet${i + 1}` }))
    expect(await parse(rows, 2)).toEqual({
      paid: { 1: 100_029, 5: 1_234_500, 6: 57 },
      errors: [
        [2, AMOUNT_DOTS, '0.2.9'],
        [3, AMOUNT_DOTS, '..29'],
        [4, AMOUNT_DOTS, '0..29'],
      ],
    })
  })
})

// #182: an invalid wallet id is told by the route's 400, never by the error's text
describe('parseRecipientRows: wallet lookup failures', () => {
  const failWith = (error: unknown) => async () => Promise.reject(error)
  const rows = [{ Amount: 1, Wallet: 'x' }]
  const message = async (error: unknown) => (await parseRecipientRows(rows, 0, { getWallet: failWith(error) })).errors[0].message

  it('a 400 is an invalid wallet identifier, whatever its text', async () => {
    expect(await message(new ApiRequestError('anything', 400, false))).toBe(INVALID_WALLET_ID)
  })

  it('any other failure shows its own text, even one that mentions a valid wallet', async () => {
    expect(await message(new ApiRequestError('Please provide a valid wallet identifier', 404, true))).toBe('Please provide a valid wallet identifier')
    expect(await message(new ApiRequestError('Chain API rate limit reached, retry shortly', 503, false))).toBe('Chain API rate limit reached, retry shortly')
    expect(await message('Please provide a valid wallet identifier')).toBe('Please provide a valid wallet identifier')
  })
})

// #184: wallet lookups run a few at a time (within the chain API's rate limit), and the result stays in row order
describe('parseRecipientRows: wallet lookups with bounded concurrency', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ Amount: i + 1, Wallet: i === 4 ? 'bad' : `wallet${i + 1}` }))
  /** getWallet that answers after a delay, later rows sooner, and counts the lookups in flight. */
  const slowLookups = () => {
    let inFlight = 0
    let maxInFlight = 0
    const order: string[] = []
    const lookup = async (id: string) => {
      order.push(id)
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 30 - rows.findIndex((row) => row.Wallet === id) * 2))
      inFlight--
      return getWallet(id)
    }
    return { lookup, stats: () => ({ maxInFlight, order }) }
  }

  it('keeps at most `concurrency` lookups in flight, started in row order', async () => {
    for (const concurrency of [1, 2, 3]) {
      const { lookup, stats } = slowLookups()
      await parseRecipientRows(rows, 0, { getWallet: lookup, concurrency })
      expect(stats().maxInFlight, String(concurrency)).toBe(concurrency)
      expect(stats().order).toEqual(rows.map((r) => r.Wallet))
    }
  })

  it('defaults to the chain API concurrency', async () => {
    const { lookup, stats } = slowLookups()
    await parseRecipientRows(rows, 0, { getWallet: lookup })
    expect(stats().maxInFlight).toBe(CHAIN_API_CONCURRENCY)
  })

  it('gives the same recipients, problems and progress as one lookup at a time', async () => {
    const run = async (concurrency: number) => {
      const seen: RowError[] = []
      const progress: number[][] = []
      const { lookup } = slowLookups()
      const out = await parseRecipientRows(rows, 0, { getWallet: lookup, concurrency, onError: (e) => seen.push(e), onRow: (c, m) => progress.push([c, m]) })
      return { out, seen, progress }
    }
    const one = await run(1)
    const many = await run(4)
    expect(many).toEqual(one)
    expect(one.out.errors.map((e) => e.row)).toEqual([5])
    expect(one.progress).toEqual(rows.map((_, i) => [i + 1, rows.length]))
  })
})
