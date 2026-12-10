// #109 parity: the form steps (Choose Token, Policy IDs, Stake Pools, DReps, Upload File) were redesigned. The rules that
// decide what reaches the snapshot or the payout moved out of the components into helpers; each helper is pinned here
// against the old step code, copied verbatim from feat/51-59-neon-console @4130b27, over every option combination.
import { describe, expect, it, vi } from 'vitest'
import { ApiRequestError } from '@/functions/getWithRetry'
import type { PayoutRecipient, PolicyRankOptions, PolicyTraitOptions, PolicyWhaleOptions, TokenAmount, Wallet } from '@/@types'

const api = vi.hoisted(() => ({ stakePool: { getData: vi.fn() } }))
vi.mock('@/utils/api', () => ({ default: api }))

import { StatusType } from '@/@types/status'
import { formatTokenAmountFromChain, formatTokenAmountToChain } from '@/functions'
import { deepClone } from '@/functions/deepClone'
import { INIT_RANK_POINTS, INIT_TRAIT_POINTS, INIT_WHALE_POINTS } from '@/constants'
import { AmountType, hasDecimalComma, maxRecipientsFor, toTokenAmount } from './helpers/token-amount'
import { verifyMinRequiredAda } from './helpers/verify-min-required-ada'
import { mergeByStakeKey, parseRecipientRows } from './helpers/recipient-rows'
import { isRankRowComplete, isTraitRowComplete, isWhaleRowComplete, pointsRowsOnToggle, withoutPointsRow } from './helpers/policy-settings'
import { resolvePoolIds } from './steps/stake-pools'

// ---------- Choose Token ----------

/** The old input's `.replace('%', '').replaceAll(',', '')`: only the first `%` went, every comma did. */
const oldCleanAmount = (raw: string) => {
  const percent = raw.indexOf('%')
  const withoutPercent = percent < 0 ? raw : raw.slice(0, percent) + raw.slice(percent + 1)
  return withoutPercent.replaceAll(',', '')
}

/**
 * The old `handleAmountChange` (with the input's own `.replace('%', '').replaceAll(',', '')`), as a function of the
 * previous amount: it returns the amount the step held afterwards.
 */
const oldAmountChange = (raw: string, amountType: AmountType, prev: TokenAmount, maxTokenAmount: TokenAmount | undefined): TokenAmount => {
  const val = oldCleanAmount(raw)
  let result = prev
  let v = Number(val)

  if (!isNaN(v)) {
    if (amountType === AmountType.Fixed) v = formatTokenAmountToChain(v, prev.decimals)
    v = Math.floor(v)

    if (amountType === AmountType.Fixed) {
      const min = 0
      const max = maxTokenAmount?.onChain || 0

      // verify the amount is between the min and max ranges (with the help of available balance)
      v = v < min ? min : v > max ? max : v

      result = { onChain: v, display: formatTokenAmountFromChain(v, prev.decimals), decimals: prev.decimals }
    }

    if (amountType === AmountType.Percent) {
      const min = 0
      const max = 100

      v = v < min ? min : v > max ? max : v
      v = Math.floor((maxTokenAmount?.onChain || 0) * (v / 100))

      result = { onChain: v, display: formatTokenAmountFromChain(v, prev.decimals), decimals: prev.decimals }
    }
  }

  return result
}

const INPUTS = ['', '0', '1', '7', '1.5', '0.5', '0.000001', '0.0000015', '12,345.67', '1,000,000', '50%', '100', '101', '-5', 'abc', '1e3', '  7 ', '99.99', '3.333333333', '%', '.', '1.']
const BALANCES = [0, 1, 3, 999, 5_000_000, 123_456_789_012]
const isFractional = (input: string) => {
  const v = Number(oldCleanAmount(input))
  return !isNaN(v) && v > 0 && v < 100 && !Number.isInteger(v)
}
const DECIMALS = [0, 2, 6]

describe('Choose Token: the amount sent is the old one for every input', () => {
  for (const type of [AmountType.Fixed, AmountType.Percent])
    for (const decimals of DECIMALS)
      for (const balance of BALANCES)
        it(`${type} · ${decimals} decimals · balance ${balance}`, () => {
          const prev = { onChain: 42, display: formatTokenAmountFromChain(42, decimals), decimals }
          const max = { onChain: balance, display: formatTokenAmountFromChain(balance, decimals), decimals }
          for (const input of INPUTS) {
            // #133: a fractional percent is now taken to 0.01% instead of floored to a whole percent (token-amount.unit.test.ts)
            if (type === AmountType.Percent && isFractional(input)) continue
            // not a number: the step keeps the previous amount, as before (and Next now asks for a number)
            const now = toTokenAmount(input, type, decimals, balance) ?? prev
            expect(now, JSON.stringify(input)).toEqual(oldAmountChange(input, type, prev, max))
          }
        })

  it('a chip (25%, 50%, Max) is the old Percent input of that number', () => {
    for (const p of [25, 50, 100]) expect(toTokenAmount(String(p), AmountType.Percent, 6, 5_000_000)).toEqual(oldAmountChange(String(p), AmountType.Percent, { onChain: 0, display: 0, decimals: 6 }, { onChain: 5_000_000, display: 5, decimals: 6 }))
  })

  it('a decimal amount can now be typed and gives the on-chain amount of that value', () => {
    expect(toTokenAmount('1.5', AmountType.Fixed, 6, 10_000_000)).toEqual({ onChain: 1_500_000, display: 1, decimals: 6 })
  })
})

describe('Choose Token: a decimal comma is refused, thousands separators pass', () => {
  it.each(['1,5', '0,25', '1,0000', '12,34', '1,5%', '1,000,5', ','])('%s is refused', (t) => expect(hasDecimalComma(t)).toBe(true))
  it.each(['1,000', '12,345.67', '1,000,000', '1,000%', '', '7', '1.5', '1e3'])('%s passes, read as before', (t) => expect(hasDecimalComma(t)).toBe(false))
})

describe('Choose Token: the ADA reach note agrees with the payout check', () => {
  it.each([0, 999_999, 1_000_000, 1_199_999, 1_200_000, 7_654_321, 123_000_000])('%s lovelace', (owned) => {
    for (const isLovelace of [true, false]) {
      const n = maxRecipientsFor(owned, isLovelace)
      const recipients = (k: number) => Array.from({ length: k }, () => ({}) as PayoutRecipient)
      if (n > 0) expect(verifyMinRequiredAda(recipients(n), owned, isLovelace).isError).toBe(false)
      expect(verifyMinRequiredAda(recipients(n + 1), owned, isLovelace).isError).toBe(true)
    }
  })
})

// ---------- Upload File (Custom List) ----------

interface OldRowError {
  row: number
  type: StatusType
  message: string
  origin: string
}

/** The old `handleFile` loop, with `setFileErrors` / `setPayoutRecipients` collected instead of set. */
const oldParse = async (rows: Record<string, any>[], decimals: number, getData: (id: string) => Promise<Wallet>) => {
  let fileErrors: OldRowError[] = []
  const setFileErrors = (f: (prev: OldRowError[]) => OldRowError[]) => (fileErrors = f(fileErrors))
  const defaultData = { tokenAmount: { decimals } }

  const payload: PayoutRecipient[] = []

  const walletKeys = ['wallet', 'address', 'stakekey', 'stake-key', 'stake key', 'handle', 'adahandle', 'ada-handle', 'ada handle']
  const amountKeys = ['amount']

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const detectedKeys = { wallet: false, amount: false }
    const payoutWallet: PayoutRecipient = { stakeKey: '', address: '', txHash: '', payout: 0 }

    for await (const [objKey, keyVal] of Object.entries(row)) {
      const key = objKey?.toString().trim().toLowerCase()
      const val = keyVal?.toString().trim()

      if (walletKeys.concat(amountKeys).includes(key)) {
        if (amountKeys.includes(key) && !detectedKeys['amount']) {
          detectedKeys['amount'] = true

          const n = Number(
            val
              .replace(/[^\d.]/g, '') // remove everything except digits and dots
              .replace(/^\.*/g, '') // remove leading dots
              .replace(/\.{2,}/g, '.') // collapse multiple dots
              .replace(/(\..*)\./g, '$1') // keep only the first dot
          )

          if (isNaN(n) || n <= 0) {
            setFileErrors((prev) => [...prev, { row: i + 1, type: StatusType.Error, message: 'Amount is invalid', origin: val }])
          } else {
            const amountOnChain = formatTokenAmountToChain(n, defaultData.tokenAmount.decimals)
            payoutWallet['payout'] = amountOnChain
          }
        }

        if (walletKeys.includes(key) && !detectedKeys['wallet']) {
          detectedKeys['wallet'] = true

          try {
            const { stakeKey, addresses } = await getData(val)

            if (addresses[0].address.indexOf('addr1') !== 0) {
              setFileErrors((prev) => [...prev, { row: i + 1, type: StatusType.Error, message: 'Address is not on Cardano', origin: addresses[0].address }])
            } else if (addresses[0].isScript) {
              // !! ignore script wallets
            } else if (!stakeKey) {
              // TODO: undo this and rely on an address ??
              setFileErrors((prev) => [
                ...prev,
                { row: i + 1, type: StatusType.Error, message: 'Address has no registered Stake Key', origin: addresses[0].address },
              ])
            } else {
              payoutWallet['address'] = addresses[0].address
              payoutWallet['stakeKey'] = stakeKey
            }
          } catch (error: any) {
            const errMsg = error?.response?.data || error?.message || error?.toString() || 'UNKNOWN ERROR'
            setFileErrors((prev) => [
              ...prev,
              {
                row: i + 1,
                type: StatusType.Error,
                message: errMsg.includes('provide a valid wallet') ? 'Invalid wallet identifier' : errMsg,
                origin: val,
              },
            ])
          }
        }
      }
    }

    if (!detectedKeys['wallet'] || !detectedKeys['amount']) {
      setFileErrors((prev) => [
        ...prev,
        {
          row: i + 1,
          type: StatusType.Error,
          message: 'Row is missing required columns',
          origin:
            (!detectedKeys['wallet'] ? 'wallet' : '') +
            (!detectedKeys['wallet'] && !detectedKeys['amount'] ? ' & ' : '') +
            (!detectedKeys['amount'] ? 'amount' : ''),
        },
      ])
    }

    payload.push(payoutWallet)
  }

  return { recipients: payload.filter(({ payout }) => !!payout).sort((a, b) => b.payout - a.payout), errors: fileErrors }
}

const stake = (n: number) => `stake1u${String(n).padStart(52, '0')}`
const addr = (n: number) => `addr1q${String(n).padStart(92, '0')}`

/** A chain: walletN resolves to stake key N; the named ones fail in each way the step handles. */
const getWallet = async (id: string): Promise<Wallet> => {
  if (id === 'testnet') return { stakeKey: stake(90), addresses: [{ address: 'addr_test1qq', isScript: false }] } as Wallet
  if (id === 'script') return { stakeKey: stake(91), addresses: [{ address: addr(91), isScript: true }] } as Wallet
  if (id === 'enterprise') return { stakeKey: '', addresses: [{ address: addr(92), isScript: false }] } as Wallet
  if (id === 'bad') throw new ApiRequestError('Please provide a valid wallet identifer: $handle / addr1... / stake1...', 400, false)
  if (id === 'down') throw new Error('Request failed with status code 503')
  if (id === 'weird') throw 'socket hang up'
  const m = id.match(/^(?:\$?wallet|stake|addr)(\d+)$/)
  if (!m) throw new ApiRequestError('Please provide a valid wallet identifer: $handle / addr1... / stake1...', 400, false)
  const n = Number(m[1])
  return { stakeKey: stake(n), addresses: [{ address: addr(n), isScript: false }] } as Wallet
}

const ROWS: Record<string, Record<string, any>[]> = {
  plain: [
    { Amount: '10', Wallet: 'wallet1' },
    { Amount: 250, Wallet: 'wallet2' },
    { Amount: '0.5', Wallet: 'wallet3' },
  ],
  'ties keep file order': [
    { Amount: 5, Wallet: 'wallet1' },
    { Amount: 7, Wallet: 'wallet2' },
    { Amount: 5, Wallet: 'wallet3' },
    { Amount: 5, Wallet: 'wallet4' },
  ],
  'messy amounts': [
    { Amount: '₳1,000.5', Wallet: 'wallet1' },
    { Amount: 'abc', Wallet: 'wallet6' },
    { Amount: '0', Wallet: 'wallet7' },
    { Amount: '12 345', Wallet: 'wallet10' },
  ],
  'every wallet failure': [
    { Amount: 1, Wallet: 'testnet' },
    { Amount: 2, Wallet: 'script' },
    { Amount: 3, Wallet: 'enterprise' },
    { Amount: 4, Wallet: 'bad' },
    { Amount: 5, Wallet: 'down' },
    { Amount: 6, Wallet: 'weird' },
    { Amount: 'x', Wallet: 'bad' },
  ],
  'column names': [
    { ' AMOUNT ': 1, address: 'addr1' },
    { amount: 2, 'Stake Key': 'stake2' },
    { Amount: 3, 'stake-key': 'stake3' },
    { Amount: 4, stakekey: 'stake4' },
    { Amount: 5, handle: '$wallet5' },
    { Amount: 6, 'ADA Handle': '$wallet6' },
    { Amount: 7, adahandle: '$wallet7' },
    { Amount: 8, 'ada-handle': '$wallet8' },
  ],
  'missing and extra columns': [
    { Wallet: 'wallet1' },
    { Amount: 2 },
    { Note: 'hi' },
    {},
    { Name: 'x', Amount: 3, Wallet: 'wallet3', Extra: 'y' },
  ],
  'first column wins': [
    { Amount: 1, amount: 99, Wallet: 'wallet1', Address: 'wallet2' },
    { Address: 'wallet3', Wallet: 'bad', Amount: 'abc', amount: 4 },
  ],
}

/** #121: script wallet rows are no longer recipients; every other row must match the old code. */
const withoutScriptRows = (rows: Record<string, any>[]) => rows.filter((r) => !Object.values(r).includes('script'))

/** #132: an amount with more decimals than the token has is refused now (the old code floored it, to 0 or a unit less). */
const HAS_FRACTIONS = ['plain', 'messy amounts']

describe('Upload File: the recipients and the problems are the old ones', () => {
  for (const decimals of [0, 6])
    for (const [name, rows] of Object.entries(ROWS).filter(([name]) => decimals > 0 || !HAS_FRACTIONS.includes(name)))
      it(`${name} · ${decimals} decimals`, async () => {
        const seen: unknown[] = []
        const progress: number[][] = []
        const now = await parseRecipientRows(rows, decimals, { getWallet, onError: (e) => seen.push(e), onRow: (c, m) => progress.push([c, m]) })
        const old = await oldParse(rows, decimals, getWallet)

        expect(now.recipients).toEqual((await oldParse(withoutScriptRows(rows), decimals, getWallet)).recipients)
        expect(now.errors).toEqual(old.errors)
        // the step lists problems as they're found, and counts every row
        expect(seen).toEqual(old.errors)
        expect(progress).toEqual(rows.map((_, i) => [i + 1, rows.length]))
      })

  it('all the sheets at once', async () => {
    const all = Object.values(ROWS).flat()
    const now = await parseRecipientRows(all, 6, { getWallet })
    // #147: a wallet in several rows is paid once, its amounts added (the old parser listed it twice)
    const old = (await oldParse(withoutScriptRows(all), 6, getWallet)).recipients
    expect(now.recipients).toEqual(mergeByStakeKey(old).sort((a, b) => b.payout - a.payout))
    expect(now.errors).toEqual((await oldParse(all, 6, getWallet)).errors)
  })

  it('#132: amounts the token cannot hold exactly are refused, the other rows are as before', async () => {
    const tooPrecise = (row: number, origin: string) => ({ row, type: StatusType.Error, message: 'Amount has decimals, but this token has none: round it in the sheet', origin })
    const now = await parseRecipientRows(ROWS['messy amounts'], 0, { getWallet })
    const old = await oldParse(ROWS['messy amounts'], 0, getWallet)
    // '₳1,000.5' was floored to 1000
    expect(old.recipients.map(({ payout }) => payout)).toEqual([12_345, 1000])
    expect(now.recipients).toEqual(old.recipients.filter(({ payout }) => payout === 12_345))
    expect(now.errors).toEqual([...old.errors, tooPrecise(1, '₳1,000.5')].sort((a, b) => a.row - b.row))

    // a plain decimal is read as typed: the old cleaning dropped the leading dot of '.5' and paid 5 tokens
    const half = [{ Amount: '.5', Wallet: 'wallet3' }]
    expect((await oldParse(half, 6, getWallet)).recipients.map(({ payout }) => payout)).toEqual([5_000_000])
    expect((await parseRecipientRows(half, 6, { getWallet })).recipients.map(({ payout }) => payout)).toEqual([500_000])
    expect((await parseRecipientRows(half, 0, { getWallet })).errors).toEqual([tooPrecise(1, '.5')])

    // a millionth of a token, as text or as a number cell (which the old code read as 17 tokens)
    const tiny = [
      { Amount: '0.0000001', Wallet: 'wallet8' },
      { Amount: 1e-7, Wallet: 'wallet9' },
    ]
    expect((await oldParse(tiny, 6, getWallet)).recipients.map(({ payout }) => payout)).toEqual([17_000_000])
    for (const decimals of [0, 6]) {
      const message = decimals ? "Amount has more than 6 decimals, this token's maximum: round it in the sheet" : 'Amount has decimals, but this token has none: round it in the sheet'
      expect(await parseRecipientRows(tiny, decimals, { getWallet })).toEqual({
        recipients: [],
        errors: [
          { row: 1, type: StatusType.Error, message, origin: '0.0000001' },
          { row: 2, type: StatusType.Error, message, origin: '1e-7' },
        ],
        skipped: [],
      })
    }
  })

  it('#180: a sign, a decimal comma, a second dot or another separator is refused on its row, the old code changed the amount', async () => {
    const error = (row: number, message: string, origin: string) => ({ row, type: StatusType.Error, message, origin })
    const rows = [
      { Amount: '-3', Wallet: 'wallet1' },
      { Amount: '1,5', Wallet: 'wallet2' },
      { Amount: '1.234,56', Wallet: 'wallet3' },
      { Amount: '1.000.000', Wallet: 'wallet4' },
      { Amount: '1/2', Wallet: 'wallet5' },
      { Amount: '.5 ADA', Wallet: 'wallet6' },
    ]
    const old = await oldParse(rows, 6, getWallet)
    expect(old.errors).toEqual([])
    // .5 ADA paid 5, 1/2 paid 12 and 1.000.000 paid 1
    expect(old.recipients.map(({ payout }) => payout)).toEqual([15_000_000, 12_000_000, 5_000_000, 3_000_000, 1_234_560, 1_000_000])
    expect(await parseRecipientRows(rows.slice(0, 5), 6, { getWallet })).toEqual({
      recipients: [],
      errors: [
        error(1, 'Amount has a minus sign: only positive amounts can be paid', '-3'),
        error(2, 'Amount has a comma that could mean decimals: write 1.5 for decimals, and 1500 or 1,000,000 for thousands', '1,5'),
        error(3, 'Amount has a comma that could mean decimals: write 1.5 for decimals, and 1500 or 1,000,000 for thousands', '1.234,56'),
        error(4, 'Amount has more than one dot: write 1.5 for decimals, and 1500 or 1,000,000 for thousands', '1.000.000'),
        error(5, 'Amount is invalid', '1/2'),
      ],
      skipped: [],
    })
    expect((await parseRecipientRows(rows.slice(5), 6, { getWallet })).recipients.map(({ payout }) => payout)).toEqual([500_000])
  })

  it('leaves a script wallet row out of the recipients and lists it as skipped (#121)', async () => {
    const { recipients, errors, skipped } = await parseRecipientRows([{ Amount: 2, Wallet: 'script' }], 0, { getWallet })
    expect(recipients).toEqual([])
    expect(errors).toEqual([])
    expect(skipped).toEqual([{ row: 1, type: StatusType.Warning, message: 'Script wallet, not paid', origin: addr(91) }])
  })
})

// ---------- Policy IDs ----------

describe('Policy IDs: points rows follow the old rules', () => {
  const values = ['', 'Eyewear']
  const nums = [0, 1, 5]

  it('a trait, rank or whale row counts exactly when the old filter kept it', () => {
    for (const category of values)
      for (const trait of values)
        for (const amount of nums) {
          const row: PolicyTraitOptions = { category, trait, amount }
          expect(isTraitRowComplete(row)).toBe(!!row.category && !!row.trait && !!row.amount)
        }
    for (const minRange of nums)
      for (const maxRange of nums)
        for (const amount of nums) {
          const row: PolicyRankOptions = { minRange, maxRange, amount }
          expect(isRankRowComplete(row)).toBe(!!row.minRange && !!row.maxRange && !!row.amount)
        }
    for (const groupSize of nums)
      for (const amount of nums)
        for (const shouldStack of [true, false]) {
          const row: PolicyWhaleOptions = { groupSize, amount, shouldStack }
          expect(isWhaleRowComplete(row)).toBe(!!row.groupSize && !!row.amount)
        }
  })

  it('switching points on starts one empty row, switching off clears them', () => {
    for (const init of [INIT_TRAIT_POINTS, INIT_RANK_POINTS, INIT_WHALE_POINTS] as object[]) {
      for (const bool of [true, false]) expect(pointsRowsOnToggle(bool, init)).toEqual(bool ? [deepClone(init)] : [])
      // a fresh row each time, never the shared constant
      expect(pointsRowsOnToggle(true, init)[0]).not.toBe(init)
    }
  })

  it('removing a row is the old splice, and the last row is emptied', () => {
    /** The old "Remove row" handler, on one policy's rows. */
    const oldRemove = <Row>(rows: Row[], idx: number, init: Row) => {
      const arr = deepClone<Row[]>(rows || [])
      if (arr.length > 1) {
        arr.splice(idx, 1)
        return arr
      }
      return [deepClone(init)]
    }
    const rows: PolicyTraitOptions[] = [
      { category: 'a', trait: 'b', amount: 1 },
      { category: 'c', trait: '', amount: 2 },
      { category: '', trait: 'd', amount: 0 },
    ]
    for (let n = 1; n <= rows.length; n++)
      for (let idx = 0; idx < n; idx++) {
        const some = rows.slice(0, n)
        expect(withoutPointsRow(some, idx, INIT_TRAIT_POINTS)).toEqual(oldRemove(some, idx, INIT_TRAIT_POINTS))
        // the rows in state are copied, never changed in place
        expect(some).toEqual(rows.slice(0, n))
      }
  })
})

// ---------- Stake Pools ----------

/** The old `resolvePoolIds` of the Stake Pools step. */
const oldResolvePoolIds = async (pools: string[]) => {
  const payload: string[] = []
  let hasError = false

  for await (const str of pools) {
    try {
      if (!!str) {
        const { poolId } = await api.stakePool.getData(str)
        if (!poolId) throw new Error(`no pool ID for: ${str}`)

        if (!payload.find((str) => str === poolId)) {
          payload.push(poolId)
        }
      } else {
        payload.push('')
      }
    } catch (_) {
      hasError = true
      payload.push(str)
    }
  }

  return { poolIds: payload, hasError }
}

describe('Stake Pools: the pool IDs are resolved as before', () => {
  const POOL = (n: number) => `pool1${String(n).padStart(51, 'q')}`
  api.stakePool.getData.mockImplementation(async (id: string) => {
    if (id === 'down') throw new Error('503')
    if (id === 'nopool') return { poolId: '', ticker: '' }
    const m = id.match(/^(?:pool|ticker|hex)(\d+)$/) || id.match(/^pool1q*(\d+)$/)
    if (!m) throw new Error('404')
    return { poolId: POOL(Number(m[1])), ticker: `T${m[1]}` }
  })

  it.each([
    [['pool1']],
    [['ticker1', 'hex1', POOL(1)]],
    [['ticker1', '', 'pool2']],
    [['ticker1', 'nope', 'pool2', 'down', 'nopool']],
    [['', '']],
    [[]],
  ])('%j', async (input) => {
    const now = await resolvePoolIds(input)
    const old = await oldResolvePoolIds(input)
    expect({ poolIds: now.poolIds, hasError: now.hasError }).toEqual(old)
    // the tickers shown are the resolved pools, once each
    expect(now.infos.map(({ poolId }) => poolId)).toEqual(old.poolIds.filter((id) => id.startsWith('pool1') && id.length === 56))
  })
})
