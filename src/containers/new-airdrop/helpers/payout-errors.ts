import type { PayoutErrorCode } from '@/functions/payout'
import { ADA } from '@/constants'
import { formatTokenAmountFromChain, prettyNumber } from '@/functions'

type Cause = { lovelaceShortfall?: bigint; tokenShortfall?: bigint; stakeKey?: string } | undefined

/**
 * A stopped payout or plan (`runBatchedPayout` / `previewPayout`) as a title and a message a user
 * can act on (#147). `error` is already readable (a wallet's `info`, never "[object Object]").
 */
export const describePayoutError = (
  { error, errorCode, errorCause }: { error: string; errorCode?: PayoutErrorCode; errorCause?: unknown },
  token: { ticker: string; decimals: number },
): { title: string; message: string } => {
  const cause = (errorCause && typeof errorCause === 'object' ? errorCause : undefined) as Cause
  // rounded up, so adding the shown amount is always enough
  const ada = (lovelace: bigint) => `${ADA['SYMBOL']}${prettyNumber(Math.ceil(formatTokenAmountFromChain(Number(lovelace), ADA['DECIMALS'], false) * 100) / 100)}`
  const tokens = (q: bigint) => prettyNumber(formatTokenAmountFromChain(Number(q), token.decimals, false), token.decimals)

  // the page refused to send a TX (see PayoutSession.onSubmit): its own message says why
  let pageRefused = false
  for (let c: unknown = errorCause, depth = 0; c && typeof c === 'object' && depth < 5; c = (c as { cause?: unknown }).cause, depth += 1) {
    const name = (c as { name?: unknown }).name
    if (name === 'PayoutNotSavedError') return { title: "Progress couldn't be saved", message: error }
    if (name === 'PayoutClosedElsewhereError') return { title: 'Finished in another window', message: error }
    if (typeof name === 'string' && name.startsWith('Payout') && (c as { notSubmitted?: unknown }).notSubmitted === true) pageRefused = true
  }

  switch (errorCode) {
    case 'USER_DECLINED':
      return { title: 'Signing declined', message: `Your wallet said: “${error.replace(/[.\s]+$/, '')}”. Nothing more was sent; Sign all to try again.` }
    case 'SIGN_FAILED':
      return { title: "Your wallet couldn't sign", message: error }
    case 'SUBMIT_FAILED':
      return { title: 'A transaction may still be on its way', message: error }
    case 'WALLET_ERROR':
      return { title: "Couldn't read your wallet", message: `${error}. Check the wallet is unlocked and connected, then try again.` }
    case 'CHAIN_ERROR':
      return { title: 'Network problem', message: error }
    case 'NOT_SUBMITTED':
      return {
        title: 'Nothing was sent',
        message: pageRefused
          ? error
          : `${error.replace(/[.\s]+$/, '')}. That transaction never left this page, so it can't land: fix the cause, then Sign all again.`,
      }
    case 'INSUFFICIENT_ADA':
      return {
        title: 'Not enough ADA',
        message: cause?.lovelaceShortfall
          ? `Add at least ${ada(cause.lovelaceShortfall)} to your wallet, then try again.`
          : error,
      }
    case 'INSUFFICIENT_TOKEN':
      return {
        title: `Not enough ${token.ticker}`,
        message: cause?.tokenShortfall
          ? `Add at least ${tokens(cause.tokenShortfall)} ${token.ticker} to your wallet, then try again.`
          : error,
      }
    case 'RECIPIENT_TOO_LARGE':
      return { title: "A payout doesn't fit in a transaction", message: error }
    case 'INVALID_INPUT':
      return { title: 'The recipient list has a problem', message: error }
    case 'NOTHING_TO_PAY':
      return { title: 'Nothing left to pay', message: error }
    default:
      return { title: 'Payout stopped', message: error }
  }
}
