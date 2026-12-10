import { StatusType } from '@/@types/status'
import { readAmountCell } from './amount-cell'
import { ApiRequestError } from '@/functions/getWithRetry'
import { CHAIN_API_CONCURRENCY } from '@/constants'
import type { PayoutRecipient, Wallet } from '@/@types'

export interface RowError {
  row: number
  type: StatusType
  message: string
  origin: string
}

/** Column names that hold the wallet (any one, case and spaces around it ignored). */
export const WALLET_COLUMNS = ['wallet', 'address', 'stakekey', 'stake-key', 'stake key', 'handle', 'adahandle', 'ada-handle', 'ada handle']
export const AMOUNT_COLUMNS = ['amount']

interface ParseOptions {
  /** The wallet route: rejects with an `ApiRequestError` (400 for an id that isn't a wallet). */
  getWallet: (walletId: string) => Promise<Wallet>
  /** Each problem as it's found, so the step can list them while the file loads. */
  onError?: (error: RowError) => void
  /** Each row left out of the payout as it's found (a script wallet), listed apart from the problems. */
  onSkip?: (skipped: RowError) => void
  /** After each row: rows done and rows in the sheet. */
  onRow?: (current: number, max: number) => void
  /** Wallet lookups in flight at once: each is a chain API call, so it stays within its rate limit. */
  concurrency?: number
}

type Lookup = { wallet: Wallet; error?: undefined } | { wallet?: undefined; error: unknown }

/** The row's wallet cell: the first wallet column, as the row loop reads it. */
const walletCellOf = (row: Record<string, any>): string | undefined => {
  for (const [objKey, keyVal] of Object.entries(row)) {
    if (WALLET_COLUMNS.includes(objKey?.toString().trim().toLowerCase())) return keyVal?.toString().trim()
  }
  return undefined
}

/**
 * Looks every row's wallet up ahead of the row loop, `concurrency` at a time and in row order (#184: one at a time
 * took ~5 min for 600 rows). The loop still reads the rows one by one, so problems and progress come in row order.
 */
const lookUpAhead = (rows: Record<string, any>[], getWallet: ParseOptions['getWallet'], concurrency: number): (Promise<Lookup> | undefined)[] => {
  const cells = rows.map(walletCellOf)
  const lookups: (Promise<Lookup> | undefined)[] = []
  let running = 0
  const queue: (() => void)[] = []
  const next = () => {
    if (running >= concurrency) return
    const start = queue.shift()
    if (start) start()
  }
  cells.forEach((cell, i) => {
    if (cell === undefined) return
    lookups[i] = new Promise<Lookup>((resolve) => {
      queue.push(() => {
        running++
        getWallet(cell)
          .then((wallet) => resolve({ wallet }), (error: unknown) => resolve({ error }))
          .finally(() => {
            running--
            next()
          })
      })
    })
  })
  for (let k = 0; k < concurrency; k++) next()
  return lookups
}

/** A row whose wallet column isn't a $handle, an address or a stake key. */
export const INVALID_WALLET_ID = 'Invalid wallet identifier'

/** What a skipped row says in the Upload File step. */
export const SCRIPT_WALLET_SKIPPED = 'Script wallet, not paid'

/**
 * The Custom List rows → the recipients the payout gets: the old Upload File loop, moved out of the step.
 * Each row reads the first amount column and the first wallet column it meets. Recipients are the rows with a payout,
 * largest first. A row whose wallet is a script address is never a recipient: it is listed in `skipped` instead.
 */
export const parseRecipientRows = async (
  rows: Record<string, any>[],
  decimals: number,
  { getWallet, onError, onSkip, onRow, concurrency = CHAIN_API_CONCURRENCY }: ParseOptions
) => {
  const lookups = lookUpAhead(rows, getWallet, Math.max(1, concurrency))
  const payload: PayoutRecipient[] = []
  const errors: RowError[] = []
  const skipped: RowError[] = []
  const fail = (error: RowError) => {
    errors.push(error)
    onError?.(error)
  }
  const skip = (row: RowError) => {
    skipped.push(row)
    onSkip?.(row)
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const detectedKeys = { wallet: false, amount: false }
    let isScriptWallet = false
    const payoutWallet: PayoutRecipient = { stakeKey: '', address: '', txHash: '', payout: 0 }

    for await (const [objKey, keyVal] of Object.entries(row)) {
      const key = objKey?.toString().trim().toLowerCase()
      const val = keyVal?.toString().trim()

      if (WALLET_COLUMNS.concat(AMOUNT_COLUMNS).includes(key)) {
        if (AMOUNT_COLUMNS.includes(key) && !detectedKeys['amount']) {
          detectedKeys['amount'] = true

          // a number cell is read from its value, not its text: `1e-7` used to be cleaned to 17 tokens (#132)
          const amount = readAmountCell(keyVal, decimals)
          if (amount.error !== undefined) {
            fail({ row: i + 1, type: StatusType.Error, message: amount.error, origin: val ?? '' })
          } else {
            payoutWallet['payout'] = amount.units
          }
        }

        if (WALLET_COLUMNS.includes(key) && !detectedKeys['wallet']) {
          detectedKeys['wallet'] = true

          try {
            const lookup = await lookups[i]!
            if (lookup.error !== undefined || !lookup.wallet) throw lookup.error
            const { stakeKey, addresses } = lookup.wallet

            if (addresses[0].address.indexOf('addr1') !== 0) {
              fail({ row: i + 1, type: StatusType.Error, message: 'Address is not on Cardano', origin: addresses[0].address })
            } else if (addresses[0].isScript) {
              // script wallets get no payout: the row is left out of the recipients below, whichever column came first
              isScriptWallet = true
              skip({ row: i + 1, type: StatusType.Warning, message: SCRIPT_WALLET_SKIPPED, origin: addresses[0].address })
            } else if (!stakeKey) {
              // TODO: undo this and rely on an address ??
              fail({ row: i + 1, type: StatusType.Error, message: 'Address has no registered Stake Key', origin: addresses[0].address })
            } else {
              payoutWallet['address'] = addresses[0].address
              payoutWallet['stakeKey'] = stakeKey
            }
          } catch (error: any) {
            // the wallet route answers 400 only for an id that isn't a wallet: decided by status, never the text
            const invalidId = error instanceof ApiRequestError && error.status === 400
            const errMsg = error?.response?.data || error?.message || error?.toString() || 'UNKNOWN ERROR'
            fail({ row: i + 1, type: StatusType.Error, message: invalidId ? INVALID_WALLET_ID : String(errMsg), origin: val })
          }
        }
      }
    }

    if (!detectedKeys['wallet'] || !detectedKeys['amount']) {
      fail({
        row: i + 1,
        type: StatusType.Error,
        message: 'Row is missing required columns',
        origin:
          (!detectedKeys['wallet'] ? 'wallet' : '') +
          (!detectedKeys['wallet'] && !detectedKeys['amount'] ? ' & ' : '') +
          (!detectedKeys['amount'] ? 'amount' : ''),
      })
    }

    if (!isScriptWallet) payload.push(payoutWallet)
    onRow?.(i + 1, rows.length)
  }

  return { recipients: mergeByStakeKey(payload.filter(({ payout }) => !!payout)).sort((a, b) => b.payout - a.payout), errors, skipped }
}

/**
 * One recipient per stake key: rows for the same wallet are paid once, with their amounts added (the
 * payout planner refuses a stake key listed twice). The first row's address is kept. Rows without a
 * stake key (they carry a problem that blocks the step) are left as they are.
 */
export const mergeByStakeKey = (recipients: PayoutRecipient[]): PayoutRecipient[] => {
  const byKey = new Map<string, PayoutRecipient>()
  const out: PayoutRecipient[] = []
  for (const r of recipients) {
    const first = r.stakeKey ? byKey.get(r.stakeKey) : undefined
    if (first) {
      first.payout += r.payout
      continue
    }
    const copy = { ...r }
    if (r.stakeKey) byKey.set(r.stakeKey, copy)
    out.push(copy)
  }
  return out
}
