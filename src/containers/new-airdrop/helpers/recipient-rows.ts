import { StatusType } from '@/@types/status'
import { formatTokenAmountToChain } from '@/functions'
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
  /** `api.wallet.getData`. */
  getWallet: (walletId: string) => Promise<Wallet>
  /** Each problem as it's found, so the step can list them while the file loads. */
  onError?: (error: RowError) => void
  /** Each row left out of the payout as it's found (a script wallet), listed apart from the problems. */
  onSkip?: (skipped: RowError) => void
  /** After each row: rows done and rows in the sheet. */
  onRow?: (current: number, max: number) => void
}

/** What a skipped row says in the Upload File step. */
export const SCRIPT_WALLET_SKIPPED = 'Script wallet, not paid'

/**
 * The Custom List rows → the recipients the payout gets: the old Upload File loop, moved out of the step.
 * Each row reads the first amount column and the first wallet column it meets. Recipients are the rows with a payout,
 * largest first. A row whose wallet is a script address is never a recipient: it is listed in `skipped` instead.
 */
export const parseRecipientRows = async (rows: Record<string, any>[], decimals: number, { getWallet, onError, onSkip, onRow }: ParseOptions) => {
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

          const n = Number(
            val
              .replace(/[^\d.]/g, '') // remove everything except digits and dots
              .replace(/^\.*/g, '') // remove leading dots
              .replace(/\.{2,}/g, '.') // collapse multiple dots
              .replace(/(\..*)\./g, '$1') // keep only the first dot
          )

          if (isNaN(n) || n <= 0) {
            fail({ row: i + 1, type: StatusType.Error, message: 'Amount is invalid', origin: val })
          } else {
            payoutWallet['payout'] = formatTokenAmountToChain(n, decimals)
          }
        }

        if (WALLET_COLUMNS.includes(key) && !detectedKeys['wallet']) {
          detectedKeys['wallet'] = true

          try {
            const { stakeKey, addresses } = await getWallet(val)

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
            const errMsg = error?.response?.data || error?.message || error?.toString() || 'UNKNOWN ERROR'
            fail({
              row: i + 1,
              type: StatusType.Error,
              message: errMsg.includes('provide a valid wallet') ? 'Invalid wallet identifier' : errMsg,
              origin: val,
            })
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

  return { recipients: payload.filter(({ payout }) => !!payout).sort((a, b) => b.payout - a.payout), errors, skipped }
}
