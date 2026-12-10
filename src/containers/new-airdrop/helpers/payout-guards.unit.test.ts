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
import { decodeShelleyAddress } from '@/functions/backend/decodeShelleyAddress'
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

const withStakeKeys = <R extends { address: string; stakeKey: string }>(list: R[]): R[] =>
  list.map((r) => ({ ...r, stakeKey: (decodeShelleyAddress(r.address)?.stakeAddress || r.stakeKey) as R['stakeKey'] }))

const setup = (wallet: Partial<MockWalletOptions> = {}) => {
  const w = testWallet(21, [...Array.from({ length: 30 }, () => ({ lovelace: ada(1.5) })), { lovelace: ada(4_000) }])
  const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos, ...wallet })
  // stake keys as a real list has them (reward addresses), so a TX's outputs name them too
  const all = withStakeKeys(makeRecipients(rng(5), 502, () => 2_000_000, { networkId: 0 }))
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
    getUtxoSpentState: ctx.ledger.utxoSpentState,
    onBatchSubmitted: session.onBatchSubmitted,
    onTxConfirmed: session.onTxConfirmed,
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

  it('a wallet not on the list is named by its stake key; change may come at another address of the wallet', async () => {
    const ctx = setup()
    const tx = await firstTx(ctx)
    // a wallet with a stake key (one without can't be named: snapshots leave those out)
    const leaving = ctx.recipients.find((x) => tx.recipients.some((r) => r.stakeKey === x.stakeKey) && x.stakeKey.startsWith('stake_test'))!
    const list = ctx.recipients.filter((x) => x !== leaving)
    const inFlight = { txHash: '', cbor: tx.cbor, at: Date.now(), change: ctx.w.address }
    const read = readInFlight(inFlight, list, ctx.devFee.address, 'lovelace')
    expect(read).toMatchObject({ listed: tx.recipients.length - 1, unknownOutputs: 0 })
    expect(read.unresolved?.recipients.map((r) => r.stakeKey)).toContain(leaving.stakeKey)
    expect(read.unresolved?.recipients).toHaveLength(tx.recipients.length)
    // the wallet handed out another change address of the same account: still change
    const parsed = Address.fromBech32(ctx.w.address)
    const rotated = Address.toBech32(new Address.Address({ networkId: 0, paymentCredential: makeKey(rng(3)).credential, stakingCredential: parsed.stakingCredential }))
    expect(readInFlight({ ...inFlight, change: rotated }, ctx.recipients, ctx.devFee.address, 'lovelace').unresolved?.recipients).toHaveLength(tx.recipients.length)
    // a record saved before #155 has no change address: the payer's stake key tells the change
    const payer = decodeShelleyAddress(ctx.w.address)!.stakeAddress
    const legacy = readInFlight({ ...inFlight, change: undefined }, ctx.recipients, ctx.devFee.address, 'lovelace', { payer })
    expect(legacy.unresolved?.recipients.map((r) => r.stakeKey).sort()).toEqual(tx.recipients.map((r) => r.stakeKey).sort())
    expect(() => readInFlight({ ...inFlight, cbor: 'not cbor' }, ctx.recipients, ctx.devFee.address, 'lovelace')).toThrow()
  })

  it('the fee is output 0 of the TX that carries it, never the service wallet\'s payout', async () => {
    const ctx = setup()
    const tx = await firstTx(ctx) // TX 0: the fee is output 0
    const inFlight = { txHash: '', cbor: tx.cbor, at: Date.now(), change: ctx.w.address }
    const dev = { stakeKey: ctx.devFee.stakeKey, address: ctx.devFee.address, payout: 3_000_000 } as (typeof ctx.recipients)[number]
    for (const fee of [true, undefined]) {
      // flagged, or a record saved before the flag: output 0 to the fee address is the fee
      const read = readInFlight({ ...inFlight, fee }, [dev, ...ctx.recipients], ctx.devFee.address, 'lovelace')
      expect(read.unresolved?.devFee).toBe(true)
      expect(read.unresolved?.recipients.some((r) => r.stakeKey === dev.stakeKey)).toBe(false)
    }
    // a TX that doesn't carry the fee: an output to the service wallet is its payout
    const read = readInFlight({ ...inFlight, fee: false }, [dev, ...ctx.recipients], ctx.devFee.address, 'lovelace')
    expect(read.unresolved?.devFee).toBe(false)
    expect(read.unresolved?.recipients.find((r) => r.stakeKey === dev.stakeKey)).toBeDefined()
  })

  it('one this page cannot read stays saved and holds every reload until it can no longer land', () => {
    const ctx = setup()
    const at = Date.now()
    const inFlight = { txHash: 'ee'.repeat(32), cbor: '00', at, change: ctx.w.address }
    store.set(ctx.key, JSON.stringify({ v: 2, savedAt: at, payer: null, paid: [], devFeePaid: false, unresolvedTxs: [], inFlight: [inFlight], airdropId: null, unrecorded: [] }))
    expect(open(ctx).isBlocked()).toBe(true)
    expect(open(ctx).isBlocked()).toBe(true) // a second reload, or another tab
    expect(JSON.parse(store.get(ctx.key)!).inFlight).toHaveLength(1)
    const later = open(ctx, ctx.recipients, { now: () => inFlightUntil(inFlight) + 1 })
    expect(later.isBlocked()).toBe(false)
    expect(later.canDiscard()).toBe(true)
  })

  it('another airdrop of the token is neither taken in nor retired by a list that shares no wallet with it', async () => {
    const ctx = setup()
    const tx = await firstTx(ctx)
    const at = Date.now()
    store.set(ctx.key, JSON.stringify({ v: 2, savedAt: at, payer: null, paid: [], devFeePaid: false, unresolvedTxs: [], inFlight: [{ txHash: 'ff'.repeat(32), cbor: tx.cbor, at, change: ctx.w.address }], airdropId: null, unrecorded: [] }))
    const other = withStakeKeys(makeRecipients(rng(77), 20, () => 2_000_000, { networkId: 0 }))
    const page = open(ctx, other)
    expect(page.resumedFrom).toBeNull()
    expect(page.isBlocked()).toBe(false)
    expect(JSON.parse(store.get(ctx.key)!).inFlight).toHaveLength(1)
    // reopened, the airdrop still knows its TX
    expect(open(ctx).unresolvedTxs).toHaveLength(1)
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

  it('not after 10 days; after "Start over" it still asks, for what that run paid', async () => {
    const ctx = setup()
    await run(ctx, open(ctx))
    expect(open(ctx, ctx.recipients, { now: () => Date.now() + RECENTLY_PAID_MS + 1 }).recentlyPaid).toBeNull()

    const other = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    store.clear()
    const page = open(other)
    await run(other, page)
    const paid = page.paid.map((p) => p.stakeKey).sort()
    expect(paid.length).toBeGreaterThan(0)
    expect(page.discard()).toBe('discarded')
    expect(open(other).recentlyPaid?.paid.map((p) => p.stakeKey).sort()).toEqual(paid)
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

describe('a page opened while another run holds the lock takes nothing from it (C1)', { timeout: 30_000 }, () => {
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

  it('on another list that shares wallets with a stopped payout: after it, both lists ask before paying them again', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    const stopped = await run(ctx, open(ctx)) // airdrop 1 pays some, then stops
    const paidBy1 = stopped.paidRecipients.length
    expect(paidBy1).toBeGreaterThan(0)
    const overlapping = [...ctx.recipients.slice(0, 10), ...withStakeKeys(makeRecipients(rng(78), 5, () => 2_000_000, { networkId: 0 }))]
    const page2 = open(ctx, overlapping) // airdrop 2: shows airdrop 1's progress, the user starts over
    expect(page2.resumedFrom?.listChanged).toBe(true)
    expect(page2.discard()).toBe('discarded')
    // the started-over list opens clean, and asks about the wallets airdrop 1 paid
    const again2 = open(ctx, overlapping)
    expect(again2.resumedFrom).toBeNull()
    expect(again2.recentlyPaid?.paid.length).toBeGreaterThan(0)
    // airdrop 1 reopened: whom it paid (and the fee) comes back with "Skip them"
    const reopened = open(ctx)
    expect(reopened.recentlyPaid?.paid).toHaveLength(paidBy1)
    reopened.skipRecentlyPaid()
    expect(reopened.paid).toHaveLength(paidBy1)
    expect(reopened.devFeePaid).toBe(true)
  })

  it('without run locks, a related record another tab changed since is taken in again, not deleted', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    await run(ctx, open(ctx)) // airdrop 1 pays some, then stops
    const changed = ctx.recipients.slice(1)
    const page = open(ctx, changed) // takes airdrop 1's record in
    // meanwhile a tab on airdrop 1's list saves a TX it is sending
    const txFor = async (seed: number) => {
      const list = withStakeKeys(makeRecipients(rng(seed), 5, () => 2_000_000, { networkId: 0 }))
      const preview = await previewPayout({ wallet: ctx.ledger.wallet, recipients: list, tokenId: 'lovelace', devFee: null, getProtocolParams: async () => PP, getTipSlot: async () => TIP })
      return preview.plan!.txs[0]
    }
    const tabTx = await txFor(81)
    open(ctx).onSubmit(tabTx.txHash, tabTx.cbor, ctx.w.address)
    // this page sends: the record changed since it was taken in, so it stays, and its TX joins in
    const own = await txFor(82)
    page.onSubmit(own.txHash, own.cbor, ctx.w.address)
    expect(store.has(ctx.key)).toBe(true)
    expect(page.unresolvedTxs.map((u) => u.txHash)).toContain(tabTx.txHash)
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
  /** Each payer's write token, signed when it connected (#135): only these wallets have one here. */
  const TOKENS: Record<string, string> = { stake_test1old: 'tok-old', stake_test1me: 'tok-me' }
  const tokenFor = (stakeKey: string) => TOKENS[stakeKey] ?? null
  const batch = (txHash: string, stakeKey: string, extra: Record<string, unknown> = {}) => ({ txHash, recipients: [{ stakeKey: stakeKey as never, quantity: 1 }], ...extra })
  type Target = { id: string; tokenId: string; method: string | null }

  it("survives finish and is retried on load under its own airdrop id, with its payer's token (#135)", async () => {
    const ctx = setup()
    const page = open(ctx)
    await run(ctx, page, {}, ctx.recipients)
    // a finished page: what it couldn't record was kept apart
    keepPendingHistory('lovelace', [
      batch('a1', ctx.recipients[0].stakeKey, { airdropId: 'old-payer-airdrop', creator: 'stake_test1old', method: 'holders' }),
      batch('a3', ctx.recipients[2].stakeKey, { airdropId: 'refused', creator: 'stake_test1old', method: 'holders' }),
    ])
    const record = vi.fn(async (target: Target, _txHash: string, _r: unknown, _o?: { writeToken?: string }) => {
      if (target.id === 'refused') throw new AirdropRecordError(422, 'no')
    })
    const completeRecord = vi.fn(async (_id: string, _o?: { writeToken?: string }) => undefined)
    await retryPendingHistory({ record: record as never, completeRecord, tokenFor })
    expect(record.mock.calls.map((c) => [c[0], c[1], c[3]?.writeToken])).toEqual([
      [{ id: 'old-payer-airdrop', tokenId: 'lovelace', method: 'holders' }, 'a1', 'tok-old'],
      [{ id: 'refused', tokenId: 'lovelace', method: 'holders' }, 'a3', 'tok-old'],
    ])
    expect(completeRecord.mock.calls.map((c) => [c[0], c[1]?.writeToken]).sort()).toEqual([
      ['old-payer-airdrop', 'tok-old'],
      ['refused', 'tok-old'],
    ])
    expect(loadPendingHistory()).toEqual([])
  })

  it('a 401 or 403 (expired or refused token) keeps the batch pending until its wallet connects again, never dropped (#135)', async () => {
    keepPendingHistory('lovelace', [
      batch('u1', 'stake_test1x', { airdropId: 'a1', creator: 'stake_test1me' }),
      batch('u2', 'stake_test1y', { airdropId: 'a2', creator: 'stake_test1me' }),
    ])
    const completeRecord = vi.fn(async () => undefined)
    const refuseToken = vi.fn()
    await retryPendingHistory({
      record: async ({ id }) => Promise.reject(new AirdropRecordError(id === 'a1' ? 401 : 403, 'no token')),
      completeRecord,
      tokenFor,
      refuseToken,
    })
    expect(loadPendingHistory()).toMatchObject([
      { txHash: 'u1', airdropId: 'a1' },
      { txHash: 'u2', airdropId: 'a2' },
    ])
    expect(completeRecord).not.toHaveBeenCalled()
    // the refused token is forgotten, so the wallet signs again on its next connect (#177)
    expect(refuseToken).toHaveBeenCalledWith('stake_test1me', TOKENS['stake_test1me'], 'no token')
  })

  it("a refused token is forgotten: its payer's other batches wait without asking again (#177)", async () => {
    const live: Record<string, string> = { stake_test1me: 'tok-refused' }
    keepPendingHistory('lovelace', [
      batch('r1', 'stake_test1x', { airdropId: 'a1', creator: 'stake_test1me' }),
      batch('r2', 'stake_test1y', { airdropId: 'a1', creator: 'stake_test1me' }),
    ])
    const record = vi.fn(async () => Promise.reject(new AirdropRecordError(401, 'The write token has expired')))
    const refuseToken = vi.fn((stakeKey: string) => void delete live[stakeKey])
    await retryPendingHistory({ record, completeRecord: vi.fn(), tokenFor: (k) => live[k] ?? null, refuseToken })
    expect(record).toHaveBeenCalledTimes(1)
    expect(refuseToken).toHaveBeenCalledTimes(1)
    expect(loadPendingHistory()).toMatchObject([{ txHash: 'r1' }, { txHash: 'r2' }])
  })

  it('a refused completion forgets the token too (#177)', async () => {
    keepPendingHistory('lovelace', [batch('c1', 'stake_test1x', { airdropId: 'a1', creator: 'stake_test1me' })])
    const refuseToken = vi.fn()
    await retryPendingHistory({
      record: async () => undefined,
      completeRecord: async () => Promise.reject(new AirdropRecordError(401, 'expired')),
      tokenFor,
      refuseToken,
    })
    expect(refuseToken).toHaveBeenCalledWith('stake_test1me', TOKENS['stake_test1me'], 'expired')
  })

  it('a batch whose payer has no token here waits without asking the server, and is recorded once it connects (#135)', async () => {
    keepPendingHistory('lovelace', [
      batch('n1', 'stake_test1x', { airdropId: 'a1', creator: 'stake_test1away' }),
      batch('n2', 'stake_test1y', { airdropId: 'a2' }), // kept before #155: no payer, never guessed
    ])
    const record = vi.fn(async () => undefined)
    await retryPendingHistory({ record, completeRecord: async () => undefined, tokenFor })
    expect(record).not.toHaveBeenCalled()
    expect(loadPendingHistory().map((b) => b.txHash)).toEqual(['n1', 'n2'])
    // that wallet connects (and signs) here
    await retryPendingHistory({ record, completeRecord: async () => undefined, tokenFor: (k) => (k === 'stake_test1away' ? 'tok-away' : null) })
    expect(record).toHaveBeenCalledTimes(1)
    expect(loadPendingHistory().map((b) => b.txHash)).toEqual(['n2'])
  })

  it('batches kept without an airdrop id get one new id per payout, kept with them', async () => {
    keepPendingHistory('lovelace', [batch('p1', 'stake_test1x', { airdropId: null, creator: 'stake_test1me' }), batch('p2', 'stake_test1y', { airdropId: null, creator: 'stake_test1me' })])
    keepPendingHistory('lovelace', [batch('p3', 'stake_test1z', { airdropId: null, creator: 'stake_test1me' })])
    const ids: string[] = []
    await retryPendingHistory({
      record: async ({ id }) => {
        ids.push(id)
        throw new Error('offline')
      },
      tokenFor,
    })
    expect(ids[0]).toMatch(/^[A-Za-z0-9_-]{20}$/)
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).not.toBe(ids[0])
    expect(loadPendingHistory().map((b) => b.airdropId)).toEqual([ids[0], ids[0], ids[2]])
  })

  it('old batches of one payout from two payers (a takeover) get one new id per payer', async () => {
    keepPendingHistory('lovelace', [
      batch('t1', 'stake_test1x', { airdropId: null, creator: 'stake_test1me' }),
      batch('t2', 'stake_test1y', { airdropId: null, creator: 'stake_test1old' }),
      batch('t3', 'stake_test1z', { airdropId: null, creator: 'stake_test1me' }),
    ])
    const ids = new Map<string, string>()
    await retryPendingHistory({ record: async ({ id }, txHash) => void ids.set(txHash, id), completeRecord: async () => undefined, tokenFor })
    expect(ids.get('t1')).toBe(ids.get('t3'))
    expect(ids.get('t2')).not.toBe(ids.get('t1'))
  })

  it('a retry asked for while another holds the lock runs once after it, not skipped', async () => {
    const held = new Set<string>()
    const waiters: (() => void)[] = []
    vi.stubGlobal('navigator', {
      locks: {
        request: async (name: string, a: unknown, b?: unknown) => {
          const opts = (typeof a === 'function' ? {} : a) as { ifAvailable?: boolean }
          const cb = (typeof a === 'function' ? a : b) as (lock: unknown) => Promise<unknown>
          if (held.has(name)) {
            if (opts.ifAvailable) return cb(null)
            await new Promise<void>((resolve) => waiters.push(resolve))
          }
          held.add(name)
          try {
            return await cb({ name })
          } finally {
            held.delete(name)
            waiters.shift()?.()
          }
        },
      },
    })
    try {
      keepPendingHistory('lovelace', [batch('q1', 'stake_test1x', { airdropId: 'a1', creator: 'stake_test1away' })])
      let release!: () => void
      const first = retryPendingHistory({ record: () => new Promise<void>((r) => (release = r)), tokenFor: () => 'tok' })
      await new Promise((r) => setTimeout(r, 0))
      // the load-time retry is stuck on another batch; this wallet connects meanwhile
      keepPendingHistory('lovelace', [batch('q2', 'stake_test1y', { airdropId: 'a2', creator: 'stake_test1away' })])
      const recorded: string[] = []
      const second = retryPendingHistory({ record: async (_t, txHash) => void recorded.push(txHash), completeRecord: async () => undefined, tokenFor: () => 'tok' })
      const third = retryPendingHistory({ record: async (_t, txHash) => void recorded.push(txHash), tokenFor: () => 'tok' }) // not stacked
      release()
      await Promise.all([first, second, third])
      expect(recorded).toEqual(['q2'])
      expect(loadPendingHistory()).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a server that is down keeps the batch', async () => {
    keepPendingHistory('lovelace', [batch('d1', 'stake_test1x', { airdropId: 'a1', creator: 'stake_test1me' })])
    await retryPendingHistory({ record: async () => Promise.reject(new AirdropRecordError(503, 'db_unavailable')), tokenFor })
    expect(loadPendingHistory()).toMatchObject([{ txHash: 'd1', airdropId: 'a1' }])
    await retryPendingHistory({ record: async () => undefined, completeRecord: async () => undefined, tokenFor })
    expect(loadPendingHistory()).toEqual([])
  })

  it('a rate limit keeps the batch', async () => {
    keepPendingHistory('lovelace', [batch('r1', 'stake_test1x', { airdropId: 'a1', creator: 'stake_test1me' })])
    await retryPendingHistory({ record: async () => Promise.reject(new AirdropRecordError(429, 'slow down')), tokenFor })
    expect(loadPendingHistory()).toMatchObject([{ txHash: 'r1', airdropId: 'a1' }])
  })

  it('a batch that failed for now stays for the next load, and its airdrop is not completed yet', async () => {
    keepPendingHistory('lovelace', [batch('b1', 'stake_test1x', { airdropId: 'x', creator: 'stake_test1me' })])
    const completeRecord = vi.fn(async () => undefined)
    await retryPendingHistory({ record: async () => Promise.reject(new Error('offline')), completeRecord, tokenFor })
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
