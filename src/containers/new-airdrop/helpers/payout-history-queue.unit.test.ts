// The airdrop history of a payout run (#178): batches are saved at submit, recorded only once their
// TX is in a block, kept across a reload, dropped when the run proves their TX off chain, and the
// record's completion is retried. Wired to runBatchedPayout and the payout session as the payout
// step does, over the mock ledger (localhost-only fixtures).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PayoutRecipient } from '@/@types'
import { MAINNET_PROTOCOL_PARAMS as PP } from '@/functions/payout/fixtures/mainnetProtocolParams'
import { createMockLedger, testWallet } from '@/functions/payout/fixtures/mockCip30Ledger'
import { ada, makeRecipients, rng } from '@/functions/payout/fixtures/plannerWallets'
import { runBatchedPayout, type RunBatchedPayoutParams } from '@/functions/payout'
import { AirdropRecordError, AirdropTxNotOnChainError } from '@/functions/recordAirdropTx'
import { createPayoutSession } from './payout-session'
import { observePayoutWallet } from './payout-wallet'
import { payoutStoreKey, type PaidBatch } from './payout-store'
import {
  createHistoryQueue,
  keepPendingCompletion,
  keepPendingHistory,
  loadPendingCompletions,
  loadPendingHistory,
  retryPendingHistory,
  UNCONFIRMED_DROP_AFTER_MS,
} from './payout-history'

const TIP = 150_000_000
const PAYER = 'stake_test1payer'
const TOKEN = 'tok-payer'

let store: Map<string, string>
beforeEach(() => {
  store = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  })
})
afterEach(() => vi.unstubAllGlobals())

const setup = () => {
  const w = testWallet(21, [...Array.from({ length: 30 }, () => ({ lovelace: ada(1.5) })), { lovelace: ada(4_000) }])
  const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos })
  const all = makeRecipients(rng(5), 502, () => 2_000_000, { networkId: 0 })
  const devFee = { address: all[0].address, stakeKey: all[0].stakeKey, lovelace: 250_000_000 }
  return { ledger, recipients: all.slice(1, -1) as PayoutRecipient[], devFee }
}
type Ctx = ReturnType<typeof setup>

/** The history server: records only TXs in a block (else it would answer 202 until the timeout). */
const historyServer = (ctx: Ctx) => {
  const recorded: { id: string; txHash: string; recipients: number }[] = []
  const completed: string[] = []
  const record = vi.fn(async (target: { id: string }, txHash: string, claimed: unknown[]) => {
    if (!ctx.ledger.blocks.some((b) => b.hash === txHash)) throw new Error('Could not record airdrop: transaction not on-chain yet')
    recorded.push({ id: target.id, txHash, recipients: claimed.length })
  })
  const completeRecord = vi.fn(async (id: string) => void completed.push(id))
  return { recorded, completed, record, completeRecord }
}

type Server = ReturnType<typeof historyServer>

/** One page load of the payout step: its session, its history queue, and a run wired as the step does. */
const pageLoad = (ctx: Ctx, server: Pick<Server, 'record' | 'completeRecord'>, overrides: Partial<RunBatchedPayoutParams> = {}) => {
  const session = createPayoutSession({ key: payoutStoreKey('lovelace', ctx.recipients), tokenId: 'lovelace', recipients: ctx.recipients, devFeeAddress: ctx.devFee.address })
  let airdropId = session.airdropId
  const history = createHistoryQueue(
    {
      tokenId: 'lovelace',
      method: 'custom',
      batches: session.unrecorded,
      save: (b) => session.setUnrecorded(b),
      payer: () => PAYER,
      airdropId: () => airdropId,
      setAirdropId: (id) => {
        airdropId = id
        session.setAirdropId(id)
      },
    },
    { record: server.record, completeRecord: server.completeRecord, tokenFor: (k) => (k === PAYER ? TOKEN : null), refuseToken: vi.fn() },
  )
  /** The run, then (like the step) the history: settled, finished, and the payout closed if it ended. */
  const run = async ({ finishHistory = true } = {}) => {
    session.sync()
    session.setPayer(PAYER)
    const result = await runBatchedPayout({
      wallet: observePayoutWallet(ctx.ledger.wallet, { onSubmit: session.onSubmit }),
      recipients: ctx.recipients,
      tokenId: 'lovelace',
      devFee: ctx.devFee,
      ...session.runParams(),
      getProtocolParams: async () => PP,
      getTipSlot: async () => TIP,
      confirmTx: ctx.ledger.confirmTx,
      isTxOnChain: ctx.ledger.isTxOnChain,
      getUtxoSpentState: ctx.ledger.utxoSpentState,
      settleMs: 30_000,
      settlePollMs: 10_000,
      wait: async () => undefined,
      onBeforeSubmit: session.onBeforeSubmit,
      onBatchSubmitted: (info) => {
        session.onBatchSubmitted(info)
        history.submitted(info.txHash, info.batchRecipients)
      },
      onTxConfirmed: (txHash) => {
        session.onTxConfirmed(txHash)
        history.confirmed(txHash)
      },
      ...overrides,
    })
    session.applyResult(result)
    history.settle({ landed: new Set(session.paid.map((p) => p.txHash)), mayLand: new Set(session.unresolvedTxs.map((u) => u.txHash)) })
    if (!finishHistory) return { result, unsaved: -1 }
    const unsaved = await history.finish(result.ended)
    if (result.ended) session.finish()
    return { result, unsaved }
  }
  return { session, history, run, airdropId: () => airdropId }
}

/** A first page load whose run stops (the page closes) the moment it waits for a confirmation. */
const closeWhileConfirming = async (ctx: Ctx, server: Server) => {
  let closed!: () => void
  const waiting = new Promise<void>((resolve) => (closed = resolve))
  const first = pageLoad(ctx, server, {
    confirmTx: () => {
      closed()
      return new Promise<void>(() => undefined)
    },
  })
  void first.run()
  await waiting
  return first
}

describe('history batches are saved at submit and recorded once confirmed (#178)', { timeout: 60_000 }, () => {
  it('a reload before the TXs confirmed keeps their batches; once they land, each is recorded once and the record completes', async () => {
    const ctx = setup()
    const server = historyServer(ctx)
    const first = await closeWhileConfirming(ctx, server)
    const sent = ctx.ledger.mempool.map((t) => t.hash)
    expect(sent.length).toBeGreaterThan(1)
    // saved with the payout at submit, not recorded: nothing is in a block yet
    expect(first.session.unrecorded.map((b) => b.txHash)).toEqual(sent)
    expect(first.session.unrecorded.every((b) => b.unconfirmed)).toBe(true)
    expect(server.record).not.toHaveBeenCalled()

    ctx.ledger.mine()
    const second = pageLoad(ctx, server)
    expect(second.history.batches.map((b) => b.txHash)).toEqual(sent)
    const { result, unsaved } = await second.run()
    expect(result.ended).toBe(true)
    expect(unsaved).toBe(0)
    expect(server.recorded.map((r) => r.txHash).sort()).toEqual([...sent].sort())
    expect(server.recorded.reduce((n, r) => n + r.recipients, 0)).toBe(ctx.recipients.length)
    // one record for the whole payout, completed once
    expect(new Set(server.recorded.map((r) => r.id)).size).toBe(1)
    expect(server.completed).toEqual([server.recorded[0].id])
    expect(loadPendingHistory()).toEqual([])
    expect(loadPendingCompletions()).toEqual([])
  })

  it('a reload while confirmed batches still wait in the recording queue: they are recorded by the next run, not lost', async () => {
    const ctx = setup()
    const server = historyServer(ctx)
    // the history server hangs: the page closes with every batch confirmed but not recorded yet
    const hanging = { ...server, record: vi.fn(() => new Promise<void>(() => undefined)) }
    const first = pageLoad(ctx, hanging)
    const { result } = await first.run({ finishHistory: false })
    expect(result.ended).toBe(true)
    const sent = [...new Set(result.paidRecipients.map((p) => p.txHash))]
    expect(first.session.unrecorded.map((b) => b.txHash).sort()).toEqual([...sent].sort())
    expect(first.session.unrecorded.some((b) => b.unconfirmed)).toBe(false)

    const second = pageLoad(ctx, server)
    expect(second.history.batches).toHaveLength(sent.length)
    const { unsaved } = await second.run()
    expect(unsaved).toBe(0)
    expect(server.recorded.map((r) => r.txHash).sort()).toEqual([...sent].sort())
    expect(server.completed).toHaveLength(1)
    expectNothingPaidTwice(ctx)
  })

  it('a TX that never lands is never recorded: its batch is dropped once the run proves it off chain, and the record completes', async () => {
    const ctx = setup()
    const server = historyServer(ctx)
    await closeWhileConfirming(ctx, server)
    const sent = ctx.ledger.mempool.map((t) => t.hash)
    // the node drops them; a reload long after their TTL proves them off chain (inputs unspent)
    for (const hash of sent) ctx.ledger.evict(hash)
    const second = pageLoad(ctx, server, { getTipSlot: async () => TIP + 1_000_000 })
    expect(second.history.batches.map((b) => b.txHash)).toEqual(sent)
    const { result, unsaved } = await second.run()
    expect(result.error).toBeUndefined()
    expect(result.ended).toBe(true)
    expect(unsaved).toBe(0)
    // never recorded, never retried, and gone from what the browser keeps
    for (const hash of sent) expect(server.recorded.some((r) => r.txHash === hash)).toBe(false)
    expect(second.history.batches).toEqual([])
    expect(loadPendingHistory()).toEqual([])
    // the TXs that paid them instead are recorded, and the record completes
    expect(server.recorded.reduce((n, r) => n + r.recipients, 0)).toBe(ctx.recipients.length)
    expect(server.completed).toHaveLength(1)
    expectNothingPaidTwice(ctx)
  })

  it('a TX that may still land keeps its batch, unrecorded, and the run does not wait on "Saving…" for it', async () => {
    const ctx = setup()
    const server = historyServer(ctx)
    const first = await closeWhileConfirming(ctx, server)
    const sent = ctx.ledger.mempool.map((t) => t.hash)
    // the stopped run left them unresolved: settle keeps them, finish doesn't try to record them
    first.history.settle({ landed: new Set(), mayLand: new Set(sent) })
    expect(await first.history.finish(false)).toBe(0)
    expect(server.record).not.toHaveBeenCalled()
    expect(first.history.batches.map((b) => b.txHash)).toEqual(sent)
  })
})

const expectNothingPaidTwice = (ctx: Ctx) => {
  for (const r of ctx.recipients) expect(ctx.ledger.paidTo(r.address), r.stakeKey).toHaveLength(1)
}

describe('history queue, without a chain (#178)', () => {
  const batch = (txHash: string, extra: Partial<PaidBatch> = {}): PaidBatch => ({ txHash, recipients: [{ stakeKey: `stake_test1${txHash}` as never, quantity: 1 }], ...extra })
  const queue = (batches: PaidBatch[] = [], deps: Parameters<typeof createHistoryQueue>[1] = {}) => {
    let saved: readonly PaidBatch[] = batches
    let airdropId: string | null = null
    const q = createHistoryQueue(
      { tokenId: 'lovelace', method: 'custom', batches, save: (b) => (saved = b), payer: () => PAYER, airdropId: () => airdropId, setAirdropId: (id) => (airdropId = id) },
      { tokenFor: () => TOKEN, refuseToken: vi.fn(), newId: () => 'air-1', ...deps },
    )
    return { q, saved: () => saved, airdropId: () => airdropId }
  }

  it('records nothing at submit; records at confirmation; removes the batch once recorded', async () => {
    const record = vi.fn(async () => undefined)
    const { q, saved } = queue([], { record, completeRecord: vi.fn(async () => undefined) })
    q.submitted('t1', [{ stakeKey: 'stake_test1a' as never, quantity: 5 }])
    expect(saved()).toEqual([{ txHash: 't1', recipients: [{ stakeKey: 'stake_test1a', quantity: 5 }], creator: PAYER, airdropId: 'air-1', method: 'custom', unconfirmed: true }])
    expect(record).not.toHaveBeenCalled()
    q.confirmed('t1')
    expect(saved()[0].unconfirmed).toBeUndefined()
    expect(await q.finish(true)).toBe(0)
    expect(record).toHaveBeenCalledTimes(1)
    expect(record).toHaveBeenCalledWith({ id: 'air-1', tokenId: 'lovelace', method: 'custom' }, 't1', [{ stakeKey: 'stake_test1a', quantity: 5 }], { timeoutMs: undefined, writeToken: TOKEN })
    expect(saved()).toEqual([])
  })

  it('a failed /complete is kept and retried on the next load until it goes through', async () => {
    const completeRecord = vi.fn(async () => Promise.reject(new AirdropRecordError(503, 'Database unavailable')))
    const { q } = queue([], { record: vi.fn(async () => undefined), completeRecord })
    q.submitted('t1', [{ stakeKey: 'stake_test1a' as never, quantity: 5 }])
    q.confirmed('t1')
    await q.finish(true)
    expect(loadPendingCompletions()).toEqual([{ airdropId: 'air-1', creator: PAYER }])

    // next load: still failing, still kept; then it goes through and is forgotten
    await retryPendingHistory({ completeRecord, tokenFor: () => TOKEN, refuseToken: vi.fn() })
    expect(loadPendingCompletions()).toHaveLength(1)
    const ok = vi.fn(async () => undefined)
    await retryPendingHistory({ completeRecord: ok, tokenFor: () => TOKEN, refuseToken: vi.fn() })
    expect(ok).toHaveBeenCalledWith('air-1', { timeoutMs: 60_000, writeToken: TOKEN })
    expect(loadPendingCompletions()).toEqual([])
  })

  it('a completion waits for its payer to connect, keeps through a refused token, and is dropped when refused for good', async () => {
    keepPendingCompletion({ airdropId: 'air-2', creator: PAYER })
    const completeRecord = vi.fn(async () => undefined)
    await retryPendingHistory({ completeRecord, tokenFor: () => null })
    expect(completeRecord).not.toHaveBeenCalled()
    expect(loadPendingCompletions()).toHaveLength(1)

    const refuseToken = vi.fn()
    await retryPendingHistory({ completeRecord: async () => Promise.reject(new AirdropRecordError(401, 'expired')), tokenFor: () => TOKEN, refuseToken })
    expect(refuseToken).toHaveBeenCalledWith(PAYER, TOKEN, 'expired')
    expect(loadPendingCompletions()).toHaveLength(1)

    await retryPendingHistory({ completeRecord: async () => Promise.reject(new AirdropRecordError(409, 'Airdrop has no verified transactions yet')), tokenFor: () => TOKEN })
    expect(loadPendingCompletions()).toEqual([])
  })

  it('a completion waits while its record still has kept batches, then completes after them', async () => {
    keepPendingHistory('lovelace', [batch('k1', { airdropId: 'air-3', creator: PAYER })], false)
    keepPendingCompletion({ airdropId: 'air-3', creator: PAYER })
    const calls: string[] = []
    await retryPendingHistory({
      record: async (_t, txHash) => void calls.push(`record:${txHash}`),
      completeRecord: async (id) => void calls.push(`complete:${id}`),
      tokenFor: () => TOKEN,
    })
    expect(calls).toEqual(['record:k1', 'complete:air-3'])
    expect(loadPendingCompletions()).toEqual([])
  })

  it('the retry resolves with what the server stored, so the list refreshes only once it landed (#201)', async () => {
    // nothing kept: nothing to refresh
    expect(await retryPendingHistory({ tokenFor: () => TOKEN })).toBe(0)

    keepPendingHistory('lovelace', [batch('r1', { airdropId: 'air-4', creator: PAYER })], true)
    // its payer isn't connected: nothing stored, nothing to refresh
    const record = vi.fn(async () => undefined)
    expect(await retryPendingHistory({ record, completeRecord: vi.fn(async () => undefined), tokenFor: () => null })).toBe(0)
    expect(record).not.toHaveBeenCalled()
    // the server is down: still nothing stored
    const down = async () => Promise.reject(new AirdropRecordError(503, 'Database unavailable'))
    expect(await retryPendingHistory({ record: down, completeRecord: down, tokenFor: () => TOKEN })).toBe(0)

    // it lands: the batch and the record's completion are stored, and the count says so after both
    const calls: string[] = []
    const stored = await retryPendingHistory({
      record: async (_t, txHash) => void calls.push(`record:${txHash}`),
      completeRecord: async (id) => void calls.push(`complete:${id}`),
      tokenFor: () => TOKEN,
    })
    calls.push('resolved')
    expect(stored).toBe(2)
    expect(calls).toEqual(['record:r1', 'complete:air-4', 'resolved'])
    expect(loadPendingHistory()).toEqual([])
  })

  it("a takeover after a TX was sent keeps that TX in its first payer's record; the new payer starts its own", async () => {
    let payer = 'stake_test1first'
    let airdropId: string | null = null
    const ids = ['air-first', 'air-second']
    const record = vi.fn(async (_target: { id: string }, _txHash: string) => undefined)
    const q = createHistoryQueue(
      { tokenId: 'lovelace', method: 'custom', batches: [], save: () => undefined, payer: () => payer, airdropId: () => airdropId, setAirdropId: (id) => (airdropId = id) },
      { record, completeRecord: vi.fn(async () => undefined), tokenFor: () => TOKEN, newId: () => ids.shift()! },
    )
    q.submitted('t1', [{ stakeKey: 'stake_test1a' as never, quantity: 1 }])
    // the user continues with another wallet before t1 confirmed (the step resets the run's record)
    payer = 'stake_test1second'
    airdropId = null
    q.submitted('t2', [{ stakeKey: 'stake_test1b' as never, quantity: 1 }])
    q.confirmed('t1')
    q.confirmed('t2')
    await q.finish(false)
    expect(record.mock.calls.map((c) => [c[0].id, c[1]])).toEqual([
      ['air-first', 't1'],
      ['air-second', 't2'],
    ])
  })

  it('a started-over payout keeps a TX it never saw confirmed: recorded if it landed, dropped once clearly off chain', async () => {
    const t0 = Date.now()
    keepPendingHistory('lovelace', [batch('landed', { creator: PAYER, unconfirmed: true }), batch('lost', { creator: PAYER, unconfirmed: true })], false, t0)
    expect(loadPendingHistory().map((b) => [b.txHash, b.keptAt])).toEqual([
      ['landed', t0],
      ['lost', t0],
    ])
    const recorded: string[] = []
    const record = async (_t: unknown, txHash: string) => {
      if (txHash === 'lost') throw new AirdropTxNotOnChainError()
      recorded.push(txHash)
    }
    // soon after: the one on chain is recorded; the other may only be lagging, so it stays
    await retryPendingHistory({ record, tokenFor: () => TOKEN, now: () => t0 + 60_000 })
    expect(recorded).toEqual(['landed'])
    expect(loadPendingHistory().map((b) => b.txHash)).toEqual(['lost'])
    // well after: still not on chain, so it never landed: dropped
    await retryPendingHistory({ record, tokenFor: () => TOKEN, now: () => t0 + UNCONFIRMED_DROP_AFTER_MS + 1 })
    expect(loadPendingHistory()).toEqual([])
  })

  it('a confirmed batch is never dropped for "not on chain yet" (an indexer lag), however old', async () => {
    keepPendingHistory('lovelace', [batch('c1', { creator: PAYER })], true, 0)
    await retryPendingHistory({ record: async () => Promise.reject(new AirdropTxNotOnChainError()), tokenFor: () => TOKEN })
    expect(loadPendingHistory().map((b) => b.txHash)).toEqual(['c1'])
  })

  it("the run's record is completed later when another payer's batches are still waiting", async () => {
    const completeRecord = vi.fn(async () => undefined)
    // another payer's confirmed batch (before a takeover) waits: that wallet has no token here
    const other = batch('o1', { creator: 'stake_test1other', airdropId: 'air-other' })
    const { q } = queue([other], { record: vi.fn(async () => undefined), completeRecord, tokenFor: (k) => (k === PAYER ? TOKEN : null) })
    q.submitted('t1', [{ stakeKey: 'stake_test1a' as never, quantity: 5 }])
    q.confirmed('t1')
    expect(await q.finish(true)).toBe(1)
    // its own record has nothing left: completed now
    expect(completeRecord).toHaveBeenCalledWith('air-1', expect.objectContaining({ writeToken: TOKEN }))
    expect(loadPendingCompletions()).toEqual([])
  })

  it('a record whose own batches are left is kept to complete after them on a later load', async () => {
    const completeRecord = vi.fn(async () => undefined)
    const { q } = queue([], { record: async () => Promise.reject(new Error('offline')), completeRecord })
    q.submitted('t1', [{ stakeKey: 'stake_test1a' as never, quantity: 5 }])
    q.confirmed('t1')
    expect(await q.finish(true)).toBe(1)
    expect(completeRecord).not.toHaveBeenCalled()
    expect(loadPendingCompletions()).toEqual([{ airdropId: 'air-1', creator: PAYER }])
  })

  it('an unexpected error in one recording does not stop the queue or hang finish', async () => {
    const record = vi.fn(async () => undefined)
    let calls = 0
    const tokenFor = () => {
      calls += 1
      if (calls === 1) throw new Error('storage blocked')
      return TOKEN
    }
    const { q } = queue([], { record, completeRecord: vi.fn(async () => undefined), tokenFor })
    q.submitted('t1', [{ stakeKey: 'stake_test1a' as never, quantity: 5 }])
    q.submitted('t2', [{ stakeKey: 'stake_test1b' as never, quantity: 5 }])
    q.confirmed('t1')
    q.confirmed('t2')
    expect(await q.finish(false)).toBe(0)
    expect(record.mock.calls.map((c) => (c as unknown[])[1])).toEqual(['t2', 't1'])
  })

  it('a batch the server refuses for good is dropped, and counted as not saved', async () => {
    const { q, saved } = queue([], { record: async () => Promise.reject(new AirdropRecordError(422, 'mismatch')), completeRecord: vi.fn(async () => undefined) })
    q.submitted('t1', [{ stakeKey: 'stake_test1a' as never, quantity: 5 }])
    q.confirmed('t1')
    expect(await q.finish(true)).toBe(1)
    expect(saved()).toEqual([])
  })

  it('a batch whose payer has no token here stays saved, unrecorded, and the record is not completed', async () => {
    const completeRecord = vi.fn(async () => undefined)
    const { q, saved } = queue([], { tokenFor: () => null, record: vi.fn(), completeRecord })
    q.submitted('t1', [{ stakeKey: 'stake_test1a' as never, quantity: 5 }])
    q.confirmed('t1')
    expect(await q.finish(true)).toBe(1)
    expect(saved()).toHaveLength(1)
    expect(completeRecord).not.toHaveBeenCalled()
  })
})
