import type { PayoutRecipient } from '@/@types'
import { ADA, MIN_LOVELACES_PER_WALLET } from '@/constants'
import { formatTokenAmountFromChain } from '@/functions/formatTokenAmount'
import { prettyNumber } from '@/functions/prettyNumber'

/**
 * Display-only views of the payout step's list (#158): the numbers the step shows are the numbers
 * the payout sends.
 */

/** An ADA payout under the minimum: the payout skips it unless it is rounded up. */
export const isUnderMin = (recipient: Pick<PayoutRecipient, 'payout'>, tokenId: string) =>
  tokenId === 'lovelace' && recipient.payout < MIN_LOVELACES_PER_WALLET

/**
 * The list with the wallets a started run rounded up (`roundedUp`, #176) raised to the minimum
 * again, as the user chose before it started. Only wallets under it: nothing else changes.
 */
export const withRoundUp = (rows: readonly PayoutRecipient[], roundedUp: readonly string[] | null, tokenId: string): PayoutRecipient[] => {
  const keys = new Set(roundedUp ?? [])
  return rows.map((r) => (keys.has(r.stakeKey) && isUnderMin(r, tokenId) ? { ...r, payout: MIN_LOVELACES_PER_WALLET } : r))
}

/** An amount in the token's own units: ₳ in front for ADA, the ticker after anything else. */
export const formatPayoutAmount = (onChain: number, token: { tokenId: string; ticker: string; decimals: number }) => {
  const amount = prettyNumber(formatTokenAmountFromChain(onChain, token.decimals, false))
  return token.tokenId === 'lovelace' ? `${ADA['SYMBOL']}${amount}` : `${amount} ${token.ticker}`
}

/** The list's rows, unpaid first, then by payout (largest first). Sorts a copy, never the state. */
export const sortPayoutRows = <T extends Pick<PayoutRecipient, 'payout' | 'txHash'>>(recipients: readonly T[]): T[] =>
  [...recipients].sort((a, b) => {
    if (!!a.txHash !== !!b.txHash) return a.txHash ? 1 : -1
    return b.payout - a.payout
  })

/**
 * What the payout pays: wallets under the minimum are skipped, so they count neither in the amount
 * nor in the wallets. `paid` counts wallets on this list only (saved progress of an earlier list
 * can name wallets that left it).
 */
export const payoutTotals = (recipients: readonly PayoutRecipient[], tokenId: string) => {
  let amount = 0
  let wallets = 0
  let underMin = 0
  let underMinShortfall = 0
  let paid = 0
  let min = Infinity
  let max = -Infinity
  for (const r of recipients) {
    if (r.txHash) paid += 1
    // a wallet paid already was sent its amount (rounded up then, or before a reload)
    if (!r.txHash && isUnderMin(r, tokenId)) {
      underMin += 1
      underMinShortfall += MIN_LOVELACES_PER_WALLET - r.payout
      continue
    }
    amount += r.payout
    wallets += 1
    if (r.payout < min) min = r.payout
    if (r.payout > max) max = r.payout
  }
  return {
    /** Sum of the payouts that are sent. */
    amount,
    /** Wallets that are paid (the list less those under the minimum). */
    wallets,
    /** The whole list. */
    listSize: recipients.length,
    underMin,
    /** What rounding every wallet under the minimum up would add. */
    underMinShortfall,
    paid,
    /** Smallest and largest payout sent; null when nothing is sent. */
    range: wallets ? { min, max } : null,
  }
}

/** `12` or `12/15` when 3 wallets are under the minimum. */
export const walletsLabel = (totals: { wallets: number; listSize: number }) =>
  totals.wallets === totals.listSize ? `${totals.wallets}` : `${totals.wallets}/${totals.listSize}`

/** Wallets on this list among `paid` (saved progress can name wallets that left the list). */
export const countOnList = (paid: readonly { stakeKey: string }[], recipients: readonly Pick<PayoutRecipient, 'stakeKey'>[]) => {
  const onList = new Set(recipients.map((r) => r.stakeKey))
  return new Set(paid.map((p) => p.stakeKey).filter((k) => onList.has(k))).size
}

/** Entries of wallets on this list only. */
export const onListOnly = <T extends { stakeKey: string }>(paid: readonly T[], recipients: readonly Pick<PayoutRecipient, 'stakeKey'>[]): T[] => {
  const onList = new Set(recipients.map((r) => r.stakeKey))
  return paid.filter((p) => onList.has(p.stakeKey))
}

export type ReceiptRow = { amount: number; tokenName: string; address: string; stakeKey: string; txHash: string; note: string }

/**
 * The receipt: one row per wallet on the list, then the service fee as its own row once it was
 * paid. The fee wallet can also be on the list: its payout row and the fee row are both kept.
 */
export const receiptRows = (
  recipients: readonly PayoutRecipient[],
  token: { tokenId: string; ticker: string; decimals: number },
  fee: { paid: boolean; lovelace: number; address: string; stakeKey: string; txHash?: string | null },
  /** What each paid wallet's TX carried: the receipt shows the amount actually paid (#176). */
  paid: readonly { stakeKey: string; quantity: number }[] = [],
): ReceiptRow[] => {
  const carried = new Map(paid.map((p) => [p.stakeKey, p.quantity]))
  const rows: ReceiptRow[] = recipients.map((r) => ({
    amount: formatTokenAmountFromChain(r.txHash ? (carried.get(r.stakeKey) ?? r.payout) : r.payout, token.decimals, false),
    tokenName: token.ticker,
    address: r.address,
    stakeKey: r.stakeKey,
    txHash: r.txHash ?? '',
    note: r.txHash ? 'paid' : isUnderMin(r, token.tokenId) ? 'skipped: under the minimum' : 'not paid',
  }))
  if (fee.paid)
    rows.push({
      amount: formatTokenAmountFromChain(fee.lovelace, ADA['DECIMALS'], false),
      tokenName: 'ADA',
      address: fee.address,
      stakeKey: fee.stakeKey,
      txHash: fee.txHash ?? '',
      note: 'service fee',
    })
  return rows
}

/**
 * The status shown once a receipt downloaded: only the receipt's own earlier error is cleared. A
 * warning or error about the payout (history not saved, paid with an error) stays (#158).
 */
export const statusAfterReceipt = <S extends { title: string }>(prev: S, receiptErrorTitle: string, cleared: S): S =>
  prev.title === receiptErrorTitle ? cleared : prev
