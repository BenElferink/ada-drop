// #155: the pieces behind "never pay a wallet twice" on reopen, reload or a rebuilt list —
// stake-credential matching, the recently-paid warning, the no-locks guard at submit, "Start over",
// the run lock, the not-submitted marker and the airdrop-history retry.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Address from '@evolution-sdk/evolution/Address'
import { MAINNET_PROTOCOL_PARAMS as PP } from '@/functions/payout/fixtures/mainnetProtocolParams'
import { createMockLedger, testWallet, type MockWalletOptions } from '@/functions/payout/fixtures/mockCip30Ledger'
import { ada, makeKey, makeRecipients, rng } from '@/functions/payout/fixtures/plannerWallets'
import { previewPayout, runBatchedPayout, type RunBatchedPayoutParams } from '@/functions/payout'
import { AirdropRecordError } from '@/functions/recordAirdropTx'
import { createPayoutSession, type PayoutSession } from './payout-session'
import { observePayoutWallet } from './payout-wallet'
import { RECENTLY_PAID_MS, inFlightToUnresolved, inFlightUntil, payoutStoreKey, readInFlight } from './payout-store'
import { isPayoutRunLocked, withPayoutRunLock } from './payout-lock'
import { keepPendingHistory, loadPendingHistory, retryPendingHistory } from './payout-history'
import { isPayoutRunning, markPayoutRunning } from './payout-running'

const TIP = 150_000_000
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

const setup = (wallet: Partial<MockWalletOptions> = {}) => {
  const w = testWallet(21, [...Array.from({ length: 30 }, () => ({ lovelace: ada(1.5) })), { lovelace: ada(4_000) }])
  const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos, ...wallet })
  const all = makeRecipients(rng(5), 502, () => 2_000_000, { networkId: 0 })
  const dev = all[0]
  const recipients = all.slice(1, -1)
  const devFee = { address: dev.address, stakeKey: dev.stakeKey, lovelace: 250_000_000 }
  return { w, ledger, recipients, devFee, key: payoutStoreKey('lovelace', recipients) }
}
type Ctx = ReturnType<typeof setup>

const open = (ctx: Ctx, recipients = ctx.recipients, extra: { runLockHeld?: boolean; now?: () => number } = {}) =>
  createPayoutSession({ key: payoutStoreKey('lovelace', recipients), tokenId: 'lovelace', recipients, devFeeAddress: ctx.devFee.address, ...extra })

const run = async (ctx: Ctx, session: PayoutSession, overrides: Partial<RunBatchedPayoutParams> = {}, recipients = ctx.recipients) => {
  session.sync()
  const result = await runBatchedPayout({
    wallet: observePayoutWallet(ctx.ledger.wallet, { onSubmit: session.onSubmit }),
    recipients,
    tokenId: 'lovelace',
    devFee: ctx.devFee,
    ...session.runParams(),
    getProtocolParams: async () => PP,
    getTipSlot: async () => TIP,
    confirmTx: ctx.ledger.confirmTx,
    isTxOnChain: ctx.ledger.isTxOnChain,
    settleMs: 30_000,
    settlePollMs: 10_000,
    wait: async () => undefined,
    onBatchSubmitted: session.onBatchSubmitted,
    ...overrides,
  })
  session.applyResult(result)
  if (result.ended && !result.unresolvedTxs.length) session.finish()
  return result
}

/** The first TX of the plan, unsigned (outputs are all `inFlightToUnresolved` reads). */
const firstTx = async (ctx: Ctx) => {
  const preview = await previewPayout({ wallet: ctx.ledger.wallet, recipients: ctx.recipients, tokenId: 'lovelace', devFee: ctx.devFee, getProtocolParams: async () => PP, getTipSlot: async () => TIP })
  if (!preview.plan) throw new Error(preview.error)
  return preview.plan.txs[0]
}

describe('in-flight TXs are matched by stake credential (C2)', { timeout: 30_000 }, () => {
  it('finds a wallet at another address of the same stake key; change and the fee are not wallets', async () => {
    const ctx = setup()
    const tx = await firstTx(ctx)
    const r = rng(7)
    const moved = ctx.recipients.map((x) => {
      const a = Address.fromBech32(x.address)
      return a.stakingCredential
        ? { ...x, address: Address.toBech32(new Address.Address({ networkId: 0, paymentCredential: makeKey(r).credential, stakingCredential: a.stakingCredential })) }
        : x
    })
    const u = inFlightToUnresolved({ txHash: '', cbor: tx.cbor, at: Date.now(), change: ctx.w.address }, moved, ctx.devFee.address, 'lovelace')!
    expect(u.devFee).toBe(true)
    expect(u.recipients.map((p) => p.stakeKey).sort()).toEqual(tx.recipients.map((p) => p.stakeKey).sort())
  })

  it('outputs to none of them are counted, not guessed; change may come at another address of the wallet', async () => {
    const ctx = setup()
    const tx = await firstTx(ctx)
    const leaving = ctx.recipients.find((x) => x.stakeKey === tx.recipients[0].stakeKey)!
    const list = ctx.recipients.filter((x) => x !== leaving)
    const inFlight = { txHash: '', cbor: tx.cbor, at: Date.now(), change: ctx.w.address }
    const read = readInFlight(inFlight, list, ctx.devFee.address, 'lovelace')
    expect(read.unknownOutputs).toBe(1)
    expect(read.unresolved?.recipients).toHaveLength(tx.recipients.length - 1)
    // the wallet handed out another change address of the same account: still change
    const parsed = Address.fromBech32(ctx.w.address)
    const rotated = Address.toBech32(new Address.Address({ networkId: 0, paymentCredential: makeKey(rng(3)).credential, stakingCredential: parsed.stakingCredential }))
    expect(readInFlight({ ...inFlight, change: rotated }, ctx.recipients, ctx.devFee.address, 'lovelace').unknownOutputs).toBe(0)
    // a record saved before #155 has no change address: the change is an unknown output, the wallets still match
    const legacy = readInFlight({ ...inFlight, change: undefined }, ctx.recipients, ctx.devFee.address, 'lovelace')
    expect(legacy.unknownOutputs).toBeGreaterThan(0)
    expect(legacy.unresolved?.recipients).toHaveLength(tx.recipients.length)
    expect(() => readInFlight({ ...inFlight, cbor: 'not cbor' }, ctx.recipients, ctx.devFee.address, 'lovelace')).toThrow()
  })

  it('one that pays only wallets not on the list stays saved and holds every reload until it can no longer land', async () => {
    const ctx = setup()
    const tx = await firstTx(ctx)
    const paidByIt = new Set(tx.recipients.map((r) => r.stakeKey))
    const list = ctx.recipients.filter((r) => !paidByIt.has(r.stakeKey))
    const key = payoutStoreKey('lovelace', list)
    const at = Date.now()
    const inFlight = { txHash: 'ee'.repeat(32), cbor: tx.cbor, at, change: ctx.w.address }
    store.set(key, JSON.stringify({ v: 2, savedAt: at, payer: null, paid: [], devFeePaid: false, unresolvedTxs: [], inFlight: [inFlight], airdropId: null, unrecorded: [] }))
    // no service fee on this page's side: the TX pays nobody it knows
    const page = () => createPayoutSession({ key, tokenId: 'lovelace', recipients: list, devFeeAddress: null })
    expect(page().isBlocked()).toBe(true)
    expect(page().isBlocked()).toBe(true) // a second reload, or another tab
    expect(JSON.parse(store.get(key)!).inFlight).toHaveLength(1)
    const later = createPayoutSession({ key, tokenId: 'lovelace', recipients: list, devFeeAddress: null, now: () => inFlightUntil(inFlight) + 1 })
    expect(later.isBlocked()).toBe(false)
    expect(later.canDiscard()).toBe(true)
  })
})

describe('a payout that just finished: asked before its wallets are paid again (C1)', { timeout: 30_000 }, () => {
  it('names them, and "Skip them" counts them (and the fee) as paid', async () => {
    const ctx = setup()
    expect(await run(ctx, open(ctx))).toMatchObject({ ended: true })
    const later = open(ctx, [...ctx.recipients.slice(1)])
    expect(later.repeatChoice).toBe('ask')
    expect(later.recentlyPaid?.paid).toHaveLength(ctx.recipients.length - 1)
    later.skipRecentlyPaid()
    expect(later.repeatChoice).toBe('skip')
    expect(later.paid).toHaveLength(ctx.recipients.length - 1)
    expect(later.devFeePaid).toBe(true)
  })

  it('"Pay again" (a new airdrop) pays them a second time on purpose', async () => {
    const ctx = setup()
    await run(ctx, open(ctx))
    const again = open(ctx)
    again.payRecentlyPaidAgain()
    expect(await run(ctx, again)).toMatchObject({ ended: true })
    for (const r of ctx.recipients) expect(ctx.ledger.paidTo(r.address)).toHaveLength(2)
  })

  it('not after a week, nor after "Start over"', async () => {
    const ctx = setup()
    await run(ctx, open(ctx))
    expect(open(ctx, ctx.recipients, { now: () => Date.now() + RECENTLY_PAID_MS + 1 }).recentlyPaid).toBeNull()

    const other = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    store.clear()
    const page = open(other)
    await run(other, page)
    expect(page.discard()).toBe('discarded')
    expect(open(other).recentlyPaid).toBeNull()
  })
})

describe('without run locks, a TX that pays a wallet another writer paid is refused (#155)', { timeout: 60_000 }, () => {
  it('a tab that never synced: its TX paying wallets another tab paid since is not sent', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    const tabA = open(ctx) // opened before anything was paid
    const tx = await firstTx(ctx) // what tab A would send first
    const stopped = await run(ctx, open(ctx)) // tab B pays TX 1, then the user declines
    expect(stopped.paidRecipients.length).toBeGreaterThan(0)
    expect(() => tabA.onSubmit('aa'.repeat(32), tx.cbor, ctx.w.address)).toThrow(expect.objectContaining({ name: 'PayoutConflictError', notSubmitted: true }))
    // nothing of tab A's was saved as in flight
    expect(JSON.parse(store.get(ctx.key)!).inFlight).toEqual([])
  })

  it('nor one paying a wallet another tab has in flight', async () => {
    const ctx = setup()
    const tabA = open(ctx)
    const tx = await firstTx(ctx)
    const other = payoutStoreKey('lovelace', ctx.recipients.slice(1))
    store.set(other, JSON.stringify({ v: 2, savedAt: Date.now(), payer: null, paid: [], devFeePaid: false, unresolvedTxs: [], inFlight: [{ txHash: 'ee'.repeat(32), cbor: tx.cbor, at: Date.now(), change: ctx.w.address }], airdropId: null, unrecorded: [] }))
    expect(() => tabA.onSubmit('aa'.repeat(32), tx.cbor, ctx.w.address)).toThrow(expect.objectContaining({ name: 'PayoutConflictError' }))
    // the same TX (a retried submit) is not a conflict with itself
    store.delete(other)
    expect(() => tabA.onSubmit('aa'.repeat(32), tx.cbor, ctx.w.address)).not.toThrow()
    expect(() => tabA.onSubmit('aa'.repeat(32), tx.cbor, ctx.w.address)).not.toThrow()
  })

  it('an in-flight TX another writer saved that cannot be read refuses every send', async () => {
    const ctx = setup()
    const page = open(ctx)
    store.set(
      payoutStoreKey('lovelace', ctx.recipients.slice(3)),
      JSON.stringify({ v: 2, savedAt: Date.now(), payer: null, paid: [], devFeePaid: false, unresolvedTxs: [], inFlight: [{ txHash: 'ff'.repeat(32), cbor: 'not cbor', at: Date.now() }], airdropId: null, unrecorded: [] }),
    )
    const tx = await firstTx(ctx)
    expect(() => page.onSubmit('aa'.repeat(32), tx.cbor, ctx.w.address)).toThrow(expect.objectContaining({ name: 'PayoutConflictError' }))
  })
})

describe('a page opened while another run holds the lock takes nothing from it (C1)', () => {
  it('related records stay where they are', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    await run(ctx, open(ctx))
    const changed = ctx.recipients.slice(1)
    const locked = open(ctx, changed, { runLockHeld: true })
    expect(locked.resumedFrom).toBeNull()
    expect(store.has(ctx.key)).toBe(true)
    // once the lock is free, the same page takes it in at Sign all
    locked.sync()
    expect(locked.paid.length).toBeGreaterThan(0)
  })
})

describe('"Start over" (#155)', { timeout: 30_000 }, () => {
  it('takes in what another tab saved first, and refuses while it may still land', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    await run(ctx, open(ctx))
    const page = open(ctx)
    expect(page.canDiscard()).toBe(true)
    // another tab of a changed list has a TX in flight since this page opened
    const tx = await firstTx(ctx)
    const other = payoutStoreKey('lovelace', ctx.recipients.slice(2))
    store.set(other, JSON.stringify({ v: 2, savedAt: Date.now(), payer: null, paid: [], devFeePaid: false, unresolvedTxs: [], inFlight: [{ txHash: 'ee'.repeat(32), cbor: tx.cbor, at: Date.now(), change: ctx.w.address }], airdropId: null, unrecorded: [] }))
    expect(page.discard()).toBe('busy')
    expect(page.canDiscard()).toBe(false)
  })

  it('refuses when another tab saved progress the user has not seen', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    const page = open(ctx) // nothing paid yet when it opened
    const stopped = await run(ctx, open(ctx, ctx.recipients.slice(1))) // another list of the token pays some, then stops
    expect(stopped.paidRecipients.length).toBeGreaterThan(0)
    expect(page.discard()).toBe('changed')
    expect(page.paid.length).toBeGreaterThan(0)
    // asked again, with that progress shown
    expect(page.discard()).toBe('discarded')
  })

  it('refuses once another run finished it', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    await run(ctx, open(ctx))
    const page = open(ctx)
    const other = open(ctx)
    expect(other.discard()).toBe('discarded')
    expect(page.discard()).toBe('closed-elsewhere')
  })

  it('keeps unrecorded history batches, not marked complete', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    const page = open(ctx)
    await run(ctx, page)
    page.setUnrecorded([{ txHash: 'ab'.repeat(32), recipients: [{ stakeKey: ctx.recipients[0].stakeKey, quantity: 1 }], airdropId: 'a1', creator: 'stake_test1payer' }])
    expect(page.discard()).toBe('discarded')
    expect(loadPendingHistory()).toMatchObject([{ txHash: 'ab'.repeat(32), airdropId: 'a1', complete: false, tokenId: 'lovelace' }])
  })
})

describe('the run lock', () => {
  it('runs without navigator.locks; refuses while another holds it', async () => {
    expect(await withPayoutRunLock('t', () => 1)).toEqual({ ran: true, value: 1 })
    const held = new Set<string>()
    vi.stubGlobal('navigator', {
      locks: {
        request: async (name: string, _o: unknown, cb: (l: unknown) => Promise<unknown>) => {
          if (held.has(name)) return cb(null)
          held.add(name)
          try {
            return await cb({ name })
          } finally {
            held.delete(name)
          }
        },
        query: async () => ({ held: [...held].map((name) => ({ name })) }),
      },
    })
    expect(await isPayoutRunLocked('t')).toBe(false)
    await withPayoutRunLock('t', async () => {
      expect(await isPayoutRunLocked('t')).toBe(true)
      expect(await isPayoutRunLocked('other')).toBe(false)
      expect(await withPayoutRunLock('t', () => 2)).toEqual({ ran: false })
    })
  })

  it('a run marks the page running until it ends', () => {
    const listeners = new Map<string, unknown>()
    vi.stubGlobal('window', { addEventListener: (t: string, l: unknown) => listeners.set(t, l), removeEventListener: (t: string) => listeners.delete(t) })
    const end = markPayoutRunning()
    expect(isPayoutRunning()).toBe(true)
    expect(listeners.has('beforeunload')).toBe(true)
    end()
    end()
    expect(isPayoutRunning()).toBe(false)
    expect(listeners.has('beforeunload')).toBe(false)
  })
})

describe('the wallet wrapper', () => {
  it('passes the change address, and marks what fails before the submit as not submitted', async () => {
    const ctx = setup()
    const tx = await firstTx(ctx)
    const submitTx = vi.fn(async () => 'hash')
    const seen: string[] = []
    const ok = observePayoutWallet({ ...ctx.ledger.wallet, submitTx }, { onSubmit: (_h, _c, change) => void seen.push(change) })
    await ok.submitTx(tx.cbor)
    expect(seen).toEqual([ctx.w.address])
    const refusing = observePayoutWallet({ ...ctx.ledger.wallet, submitTx }, {
      onSubmit: () => {
        throw new Error('no')
      },
    })
    await expect(refusing.submitTx(tx.cbor)).rejects.toMatchObject({ notSubmitted: true })
    expect(submitTx).toHaveBeenCalledTimes(1)
  })
})

describe('airdrop history not recorded at finish (M4)', () => {
  it('survives finish and is retried on load under its own airdrop id', async () => {
    const ctx = setup()
    const page = open(ctx)
    await run(ctx, page, {}, ctx.recipients)
    // a finished page: what it couldn't record was kept apart
    keepPendingHistory('lovelace', [
      { txHash: 'a1', recipients: [{ stakeKey: ctx.recipients[0].stakeKey, quantity: 1 }], airdropId: 'old-payer-airdrop', creator: 'stake_test1old' },
      { txHash: 'a2', recipients: [{ stakeKey: ctx.recipients[1].stakeKey, quantity: 1 }], airdropId: null, creator: 'stake_test1old', method: 'holders' },
      { txHash: 'a3', recipients: [{ stakeKey: ctx.recipients[2].stakeKey, quantity: 1 }], airdropId: 'refused' },
    ])
    const record = vi.fn(async (id: string, _txHash: string) => {
      if (id === 'refused') throw new AirdropRecordError(422, 'no')
    })
    const create = vi.fn(async () => 'created')
    const completeRecord = vi.fn(async (_id: string) => undefined)
    await retryPendingHistory({ record, create, completeRecord })
    expect(record.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['old-payer-airdrop', 'a1'],
      ['created', 'a2'],
      ['refused', 'a3'],
    ])
    expect(create).toHaveBeenCalledWith({ creatorStakeKey: 'stake_test1old', tokenId: 'lovelace', method: 'holders' }, expect.anything())
    expect(completeRecord.mock.calls.map((c) => c[0]).sort()).toEqual(['created', 'old-payer-airdrop', 'refused'])
    expect(loadPendingHistory()).toEqual([])
  })

  it('a server that is down keeps the batch, and the record created for it', async () => {
    keepPendingHistory('lovelace', [{ txHash: 'd1', recipients: [{ stakeKey: 'stake_test1x' as never, quantity: 1 }], airdropId: null, creator: 'stake_test1me' }])
    const create = vi.fn(async () => 'made-once')
    await retryPendingHistory({ create, record: async () => Promise.reject(new AirdropRecordError(503, 'db_unavailable')) })
    expect(loadPendingHistory()).toMatchObject([{ txHash: 'd1', airdropId: 'made-once' }])
    await retryPendingHistory({ create, record: async () => undefined, completeRecord: async () => undefined })
    expect(create).toHaveBeenCalledTimes(1)
    expect(loadPendingHistory()).toEqual([])
  })

  it('a batch that failed for now stays for the next load, and its airdrop is not completed yet', async () => {
    keepPendingHistory('lovelace', [{ txHash: 'b1', recipients: [{ stakeKey: 'stake_test1x' as never, quantity: 1 }], airdropId: 'x' }])
    const completeRecord = vi.fn(async () => undefined)
    await retryPendingHistory({ record: async () => Promise.reject(new Error('offline')), completeRecord })
    expect(loadPendingHistory()).toHaveLength(1)
    expect(completeRecord).not.toHaveBeenCalled()
  })

  it('finish() keeps what is still unrecorded', async () => {
    const ctx = setup()
    const page = open(ctx)
    page.setUnrecorded([{ txHash: 'c1', recipients: [{ stakeKey: ctx.recipients[0].stakeKey, quantity: 1 }], airdropId: 'a', creator: 'stake_test1me' }])
    page.finish()
    expect(loadPendingHistory()).toMatchObject([{ txHash: 'c1', airdropId: 'a', complete: true }])
  })
})
