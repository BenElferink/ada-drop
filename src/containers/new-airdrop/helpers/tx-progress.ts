/**
 * Per-TX progress of the payout step (#147): one row per transaction of the chain, moved along by
 * what `runBatchedPayout` and the wallet report. Display only: nothing here decides what is paid.
 */
export type TxRowState = 'pending' | 'signing' | 'signed' | 'submitted' | 'confirming' | 'confirmed'

export type TxRow = {
  state: TxRowState
  txHash?: string
  /** Wallets this TX pays (from the plan, then from what was submitted). */
  recipients?: number
  /** Network fee in lovelace, as planned. */
  fee?: bigint
  /** Sent before this page loaded (a resumed payout): whether it is in a block isn't tracked here. */
  earlier?: boolean
}

export type TxProgress = {
  rows: TxRow[]
  /** First row of the current signing round (rows before it are submitted). */
  roundStart: number
  /** Rows the wallet has signed in this round. */
  signedInRound: number
  /** Signing rounds started (a replan after a wallet refused a chained TX starts another). */
  rounds: number
  /** The wallet was asked for one TX at a time while the round had more than one. */
  perTxPrompts: boolean
}

export type TxEvent =
  /** The plan shown before signing; `sentBefore` went out on an earlier run (or before a reload). */
  | { type: 'plan'; sentBefore: { txHash: string; recipients: number }[]; txs: { recipients: number; fee: bigint }[] }
  /** `runBatchedPayout` planned and is about to ask the wallet: `batchCount` TXs in all. */
  | { type: 'round'; batchCount: number }
  | { type: 'sign-request'; count: number; bulk: boolean }
  | { type: 'signed'; count: number }
  | { type: 'submitted'; index: number; txHash: string; recipients: number }
  | { type: 'confirming'; txHash: string }
  | { type: 'confirmed'; txHash: string }
  /** The run ended: anything signed but never sent goes back to pending. */
  | { type: 'stopped' }

export const initialTxProgress = (): TxProgress => ({ rows: [], roundStart: 0, signedInRound: 0, rounds: 0, perTxPrompts: false })

const SENT: TxRowState[] = ['submitted', 'confirming', 'confirmed']
export const isSent = (row: TxRow) => SENT.includes(row.state)

/** The TXs that paid these recipients, in the order first seen, with how many wallets each paid. */
export const sentTxs = (paid: { txHash: string }[]) => {
  const counts = new Map<string, number>()
  for (const { txHash } of paid) counts.set(txHash, (counts.get(txHash) ?? 0) + 1)
  return [...counts].map(([txHash, recipients]) => ({ txHash, recipients }))
}

const firstUnsent = (rows: TxRow[]) => {
  let i = rows.length
  while (i > 0 && !isSent(rows[i - 1])) i -= 1
  return i
}

const setRange = (rows: TxRow[], from: number, count: number, state: TxRowState) => {
  const next = [...rows]
  for (let i = from; i < from + count; i += 1) next[i] = { ...(next[i] ?? {}), state }
  return next
}

export const txProgressReducer = (p: TxProgress, e: TxEvent): TxProgress => {
  switch (e.type) {
    case 'plan': {
      // a TX this page already saw go out keeps its row (a replan after a stop); one from before a
      // reload is marked `earlier`
      const seen = new Map(p.rows.filter((r) => isSent(r) && r.txHash).map((r) => [r.txHash, r]))
      const sent: TxRow[] = e.sentBefore.map((t) => seen.get(t.txHash) ?? { state: 'submitted', earlier: true, ...t })
      return { ...initialTxProgress(), rows: [...sent, ...e.txs.map((t) => ({ state: 'pending' as const, ...t }))], roundStart: sent.length }
    }
    case 'round': {
      const start = firstUnsent(p.rows)
      const rows = p.rows.slice(0, Math.max(start, e.batchCount))
      for (let i = start; i < e.batchCount; i += 1) {
        // a replan can split the rest differently: its numbers come back as each TX is sent
        rows[i] = p.rounds === 0 && rows[i] ? { ...rows[i], state: 'pending' } : { state: 'pending' }
      }
      return { ...p, rows, roundStart: start, signedInRound: 0, rounds: p.rounds + 1 }
    }
    case 'sign-request': {
      const from = p.roundStart + p.signedInRound
      const waiting = p.rows.length - from
      return {
        ...p,
        rows: setRange(p.rows, from, Math.min(e.count, Math.max(waiting, 0)), 'signing'),
        perTxPrompts: p.perTxPrompts || (!e.bulk && p.rows.length - p.roundStart > 1),
      }
    }
    case 'signed': {
      const from = p.roundStart + p.signedInRound
      const count = Math.min(e.count, Math.max(p.rows.length - from, 0))
      return { ...p, rows: setRange(p.rows, from, count, 'signed'), signedInRound: p.signedInRound + count }
    }
    case 'submitted': {
      const rows = [...p.rows]
      while (rows.length <= e.index) rows.push({ state: 'pending' })
      rows[e.index] = { ...rows[e.index], state: 'submitted', txHash: e.txHash, recipients: e.recipients }
      return { ...p, rows }
    }
    case 'confirming':
    case 'confirmed': {
      const state: TxRowState = e.type
      return { ...p, rows: p.rows.map((r) => (r.txHash === e.txHash ? { ...r, state } : r)) }
    }
    case 'stopped':
      return { ...p, rows: p.rows.map((r) => (isSent(r) ? r : { ...r, state: 'pending' })), signedInRound: 0 }
  }
}
