// #147: a reload in the middle of a payout must never pay a wallet (or the service fee) twice.
// Runs runBatchedPayout on the mock CIP-30 ledger, "reloads" by building a new session from what
// the first one saved in localStorage, and runs again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PayoutRecipient } from '@/@types'
import { MAINNET_PROTOCOL_PARAMS as PP } from '@/functions/payout/fixtures/mainnetProtocolParams'
import { createMockLedger, testWallet, type MockWalletOptions } from '@/functions/payout/fixtures/mockCip30Ledger'
import { ada, makeRecipients, rng } from '@/functions/payout/fixtures/plannerWallets'
import { runBatchedPayout, type RunBatchedPayoutParams, type UnresolvedPayoutTx } from '@/functions/payout'
import { createPayoutSession, PayoutNotSavedError } from './payout-session'
import { observePayoutWallet } from './payout-wallet'
import { payoutStoreKey } from './payout-store'
import { withRoundUp } from './payout-display'
import { MIN_LOVELACES_PER_WALLET } from '@/constants/common'

const TIP = 150_000_000

let store: Map<string, string>
let refuseWrites = false
beforeEach(() => {
  store = new Map()
  refuseWrites = false
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (refuseWrites) throw new DOMException('quota', 'QuotaExceededError')
      store.set(k, v)
    },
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
  const key = payoutStoreKey('lovelace', recipients)
  return { ledger, recipients, devFee, key, spare: all.slice(-1) }
}

type Ctx = ReturnType<typeof setup>

/** One page load: a session restored from storage, and a run through it (as the payout step does). */
const pageLoad = (ctx: Ctx, overrides: Partial<RunBatchedPayoutParams> = {}, recipients: PayoutRecipient[] = ctx.recipients, now?: () => number) => {
  const session = createPayoutSession({ key: payoutStoreKey('lovelace', recipients), tokenId: 'lovelace', recipients, devFeeAddress: ctx.devFee.address, ...(now ? { now } : {}) })
  /** `rows`: what the payout step pays (the list, rounded up where the user chose it, #176). */
  const run = async (shown: PayoutRecipient[] = recipients) => {
    session.sync()
    // as the payout step does: with what a run saved (another tab's too), the list is final from here on
    const rows = withRoundUp(shown, session.roundedUp, 'lovelace')
    session.setRoundedUp(rows)
    const result = await runBatchedPayout({
      wallet: observePayoutWallet(ctx.ledger.wallet, { onSubmit: session.onSubmit }),
      recipients: rows,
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
      onBatchSubmitted: session.onBatchSubmitted,
      onTxConfirmed: session.onTxConfirmed,
      // as the payout step does: each TX saved in the run's own form before its submit (#158)
      onBeforeSubmit: session.onBeforeSubmit,
      ...overrides,
    })
    session.applyResult(result)
    if (result.ended && !result.unresolvedTxs.length) session.finish()
    return result
  }
  return { session, run }
}

const expectEachPaidOnce = (ctx: Ctx, recipients: PayoutRecipient[]) => {
  for (const r of recipients) expect(ctx.ledger.paidTo(r.address), r.stakeKey).toHaveLength(1)
  expect(ctx.ledger.paidTo(ctx.devFee.address), 'service fee').toHaveLength(1)
}

describe('payout session: reload safety (#147)', { timeout: 30_000 }, () => {
  it('a reload while a failed submit is being checked: the TX that landed meanwhile is recorded, not paid again', async () => {
    // TX 1's first submit reaches the node but the wallet reports an error; the page reloads while
    // runBatchedPayout is still watching for it.
    const ctx = setup({ submit: (attempt) => (attempt === 2 ? 'accept-then-throw' : 'ok') })
    let reachedWatch!: () => void
    const watching = new Promise<void>((resolve) => (reachedWatch = resolve))
    const first = pageLoad(ctx, {
      isTxOnChain: () => {
        reachedWatch()
        return new Promise<boolean>(() => undefined) // the page is gone before this answers
      },
    })
    void first.run()
    await watching
    expect(first.session.paid.length).toBeGreaterThan(0)
    expect(first.session.devFeePaid).toBe(true)
    const paidBefore = first.session.paid.length

    // reload
    const second = pageLoad(ctx)
    expect(second.session.resumedFrom?.paid).toBe(paidBefore)
    expect(second.session.devFeePaid).toBe(true)
    expect(second.session.unresolvedTxs).toHaveLength(1)

    const result = await second.run()
    expect(result.error).toBeUndefined()
    expect(result.ended).toBe(true)
    expectEachPaidOnce(ctx, ctx.recipients)
    // finished: nothing left to restore, so the same list can be airdropped again later
    expect(JSON.parse(store.get(ctx.key)!).closed?.reason).toBe('finished')
    expect(pageLoad(ctx).session.resumedFrom).toBeNull()
  })

  it('a reload after the run stopped on a TX that may still land: the next run checks it first', async () => {
    const ctx = setup({ submit: (attempt) => (attempt === 2 ? 'accept-then-throw' : 'ok') })
    const first = pageLoad(ctx, { isTxOnChain: async () => false })
    const stopped = await first.run()
    expect(stopped.errorCode).toBe('SUBMIT_FAILED')
    expect(stopped.unresolvedTxs).toHaveLength(1)

    const second = pageLoad(ctx)
    expect(second.session.unresolvedTxs.map((u) => u.txHash)).toEqual(stopped.unresolvedTxs.map((u) => u.txHash))
    const result = await second.run()
    expect(result.error).toBeUndefined()
    expectEachPaidOnce(ctx, ctx.recipients)
  })

  it('a reload after a decline keeps what was paid and the paid service fee', async () => {
    // a wallet without CIP-103 that can't sign a chained TX: TX 0 goes out, then one prompt per
    // TX, and the user declines the next one
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    const first = pageLoad(ctx)
    const stopped = await first.run()
    expect(stopped.errorCode).toBe('USER_DECLINED')
    expect(stopped.devFeePaid).toBe(true)

    const second = pageLoad(ctx)
    expect(second.session.devFeePaid).toBe(true)
    expect(second.session.canDiscard()).toBe(true)
    const result = await second.run()
    expect(result.ended).toBe(true)
    expectEachPaidOnce(ctx, ctx.recipients)
  })

  it('"Start over" is refused while a TX may still land', async () => {
    const ctx = setup({ submit: (attempt) => (attempt === 2 ? 'accept-then-throw' : 'ok') })
    await pageLoad(ctx, { isTxOnChain: async () => false }).run()
    const reloaded = pageLoad(ctx)
    expect(reloaded.session.canDiscard()).toBe(false)
  })

  it('the key is the token and the list, not the wallet: switching account keeps the progress', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    expect(payoutStoreKey('lovelace', ctx.recipients.slice(1))).not.toBe(ctx.key)
    expect(payoutStoreKey('abc', ctx.recipients)).not.toBe(ctx.key)
    expect(payoutStoreKey('lovelace', [...ctx.recipients].reverse())).toBe(ctx.key)

    const first = pageLoad(ctx)
    first.session.setPayer('stake_test1walletA')
    await first.run()
    expect(first.session.payer).toBe('stake_test1walletA')
    // another account (or a reload with it): the same record, which names the wallet that paid
    const again = pageLoad(ctx)
    expect(again.session.payer).toBe('stake_test1walletA')
    again.session.setPayer('stake_test1walletB')
    expect(again.session.payer).toBe('stake_test1walletA')
    expect(again.session.devFeePaid).toBe(true)
  })

  it('a list that changed after a stop resumes: wallets paid earlier and the fee are not paid again', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    const stopped = await pageLoad(ctx).run()
    expect(stopped.errorCode).toBe('USER_DECLINED')
    const paidKeys = new Set(stopped.paidRecipients.map((p) => p.stakeKey))
    expect(paidKeys.size).toBeGreaterThan(0)

    // a fresh snapshot: one wallet left (an unpaid one), one joined
    const dropped = ctx.recipients.find((r) => !paidKeys.has(r.stakeKey))!
    const changed = [...ctx.recipients.filter((r) => r !== dropped), ...ctx.spare]
    const second = pageLoad(ctx, {}, changed)
    expect(second.session.resumedFrom?.listChanged).toBe(true)
    expect(second.session.devFeePaid).toBe(true)
    expect(store.has(ctx.key)).toBe(true) // the old record is kept until this page sends anything
    const result = await second.run()
    expect(store.has(ctx.key)).toBe(false) // then it is retired: taken in, not left to be found twice
    expect(result.error).toBeUndefined()
    expect(result.ended).toBe(true)
    expectEachPaidOnce(ctx, changed)
    expect(ctx.ledger.paidTo(dropped.address)).toHaveLength(0)
  })

  it('two tabs on one payout: the second takes in what the first sent before it runs', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    const tabA = pageLoad(ctx)
    const tabB = pageLoad(ctx) // open before A pays anything
    expect(tabB.session.resumedFrom).toBeNull()
    await tabA.run()
    const result = await tabB.run()
    expect(result.ended).toBe(true)
    expectEachPaidOnce(ctx, ctx.recipients)
  })

  it('a tab opened before another tab finished the payout pays nobody again', async () => {
    const ctx = setup()
    const tabB = pageLoad(ctx) // left at "Ready"
    const done = await pageLoad(ctx).run()
    expect(done.ended).toBe(true)
    tabB.session.sync()
    expect(tabB.session.closedElsewhere).toBe(true)
    // even run anyway, its submit refuses
    const result = await tabB.run()
    expect(result.errorCause).toMatchObject({ name: 'PayoutClosedElsewhereError' })
    expectEachPaidOnce(ctx, ctx.recipients)
    // a page opened after it starts a new payout of the same list
    const later = pageLoad(ctx)
    later.session.sync()
    expect(later.session.closedElsewhere).toBe(false)
  })

  it('a tab with an overlapping list opened before another finished pays nobody again', async () => {
    const ctx = setup()
    const changed = [...ctx.recipients.slice(1), ...ctx.spare]
    const tabL2 = pageLoad(ctx, {}, changed)
    await pageLoad(ctx).run()
    tabL2.session.sync()
    expect(tabL2.session.closedElsewhere).toBe(true)
    await tabL2.run()
    expectEachPaidOnce(ctx, ctx.recipients)
    expect(ctx.ledger.paidTo(ctx.spare[0].address)).toHaveLength(0)
  })

  it('a stop in one tab is taken in by an overlapping list in another', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    const changed = [...ctx.recipients.slice(1), ...ctx.spare]
    const tabL2 = pageLoad(ctx, {}, changed) // opened before L1 paid anything
    const stopped = await pageLoad(ctx).run()
    expect(stopped.paidRecipients.length).toBeGreaterThan(0)
    const result = await tabL2.run()
    expect(result.error).toBeUndefined()
    expectEachPaidOnce(ctx, changed)
  })

  it('another wallet can take over once the user confirms', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    const first = pageLoad(ctx)
    first.session.setPayer('stake_test1walletA')
    await first.run()
    first.session.setAirdropId('airdrop-a')
    const again = pageLoad(ctx)
    again.session.takeOverPayer('stake_test1walletB')
    expect(again.session.payer).toBe('stake_test1walletB')
    expect(again.session.airdropId).toBeNull()
    expect(again.session.devFeePaid).toBe(true)
  })

  it('a write by one tab keeps what the other tab saved', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    const tabA = pageLoad(ctx)
    const tabB = pageLoad(ctx)
    await tabA.run()
    const paidByA = tabA.session.paid.length
    tabB.session.setAirdropId('airdrop-b') // B writes without having synced
    const reloaded = pageLoad(ctx)
    expect(reloaded.session.paid).toHaveLength(paidByA)
    expect(reloaded.session.devFeePaid).toBe(true)
    expect(reloaded.session.airdropId).toBe('airdrop-b')
  })

  it('an in-flight TX that cannot be read blocks the payout until it could no longer land', () => {
    const ctx = setup()
    const at = Date.now()
    store.set(ctx.key, JSON.stringify({ v: 2, savedAt: at, payer: null, paid: [], devFeePaid: false, unresolvedTxs: [], inFlight: [{ txHash: 'ff'.repeat(32), cbor: 'not cbor', at }], airdropId: null, unrecorded: [] }))
    const reloaded = pageLoad(ctx)
    expect(reloaded.session.blockedUntil).toBeGreaterThan(at)
    expect(reloaded.session.canDiscard()).toBe(false)
  })

  it('a refused save stops the TX before it is sent', async () => {
    const ctx = setup()
    const page = pageLoad(ctx)
    refuseWrites = true
    const result = await page.run()
    expect(result.error).toBeDefined()
    for (const r of ctx.recipients) expect(ctx.ledger.paidTo(r.address)).toHaveLength(0)
    // with #156 the refused TX isn't kept as unresolved: nothing is left to save, and the stop says why
    expect(result.errorCode).toBe('NOT_SUBMITTED')
    expect(page.session.unresolvedTxs).toEqual([])
    // the TX never left the page, and says so (#155)
    expect(result.errorCause).toBeInstanceOf(PayoutNotSavedError)
    expect(result.errorCause).toMatchObject({ notSubmitted: true })
  })

  it('another token starts clean', () => {
    const ctx = setup()
    store.set(ctx.key, JSON.stringify({ v: 2, savedAt: Date.now(), payer: null, paid: [{ stakeKey: ctx.recipients[0].stakeKey, txHash: 'h', quantity: 1 }], devFeePaid: true, unresolvedTxs: [], inFlight: [], airdropId: null, unrecorded: [] }))
    const other = createPayoutSession({ key: payoutStoreKey('abc', ctx.recipients), tokenId: 'abc', recipients: ctx.recipients, devFeeAddress: null })
    expect(other.resumedFrom).toBeNull()
  })
})

describe('payout session: a TX whose confirmation failed (#156 contract, #158)', { timeout: 30_000 }, () => {
  it("its wallets are not kept as paid, and the next run pays nobody twice once it landed", async () => {
    const ctx = setup()
    let confirms = 0
    const first = pageLoad(ctx, {
      confirmTx: async (txHash) => {
        confirms += 1
        await ctx.ledger.confirmTx(txHash)
        // TX 2 reached the chain, but its confirmation timed out here
        if (confirms === 2) throw new Error('confirmation timed out')
      },
    })
    const result = await first.run()
    expect(result.unresolvedTxs.length).toBeGreaterThan(0)
    const maybe = new Set(result.unresolvedTxs.map((u) => u.txHash))
    // none of the session's paid entries name a TX that may not have landed
    expect(first.session.paid.filter((p) => maybe.has(p.txHash))).toEqual([])
    expect(first.session.unresolvedTxs.map((u) => u.txHash).sort()).toEqual([...maybe].sort())

    // a reload: the unresolved TXs are checked on chain (they landed), so their wallets aren't paid again
    const second = pageLoad(ctx)
    const after = await second.run()
    expect(after.ended).toBe(true)
    expectEachPaidOnce(ctx, ctx.recipients)
  })

  it("the fee TX's confirmation fails: the fee isn't kept as paid, and is paid once after the reload", async () => {
    const ctx = setup()
    let confirms = 0
    const first = pageLoad(ctx, {
      confirmTx: async (txHash) => {
        confirms += 1
        await ctx.ledger.confirmTx(txHash)
        // TX 1 (with the service fee) reached the chain, but its confirmation timed out here
        if (confirms === 1) throw new Error('confirmation timed out')
      },
    })
    const result = await first.run()
    expect(result.unresolvedTxs.some((u) => u.devFee)).toBe(true)
    // the session follows the run: the TX that may not land holds the fee, not the flag
    expect(first.session.devFeePaid).toBe(false)
    expect(first.session.feeTxHash).toBeNull()

    const second = pageLoad(ctx)
    const after = await second.run()
    expect(after.ended).toBe(true)
    expectEachPaidOnce(ctx, ctx.recipients)
  })
})

describe("payout session: the run's own form of each TX, saved before its submit (#156 contract, #158)", { timeout: 30_000 }, () => {
  it('a reload after onBeforeSubmit, before the submit resolved: the exact recipients and the fee flag come back', async () => {
    const ctx = setup()
    // the service wallet is also on the list: its own payout is a recipient, the fee is apart
    const dev = { stakeKey: ctx.devFee.stakeKey, address: ctx.devFee.address, payout: 3_000_000 } as PayoutRecipient
    const recipients = [dev, ...ctx.recipients]
    let saved!: UnresolvedPayoutTx
    let reachedSubmit!: () => void
    const submitting = new Promise<void>((resolve) => (reachedSubmit = resolve))
    const first = pageLoad(
      ctx,
      {
        onBeforeSubmit: (entry) => {
          first.session.onBeforeSubmit(entry)
          saved = structuredClone(entry)
          reachedSubmit()
          return new Promise<void>(() => undefined) // the page is gone before the submit resolves
        },
      },
      recipients,
    )
    void first.run()
    await submitting
    expect(saved.devFee).toBe(true)
    expect(saved.recipients.find((r) => r.stakeKey === dev.stakeKey)?.quantity).toBe(dev.payout)

    // reload: that TX comes back as the run described it, not as read again from its CBOR
    const second = pageLoad(ctx, {}, recipients)
    expect(second.session.unresolvedTxs).toEqual([saved])
    expect(second.session.devFeePaid).toBe(false)
  })

  it('a refused save in onBeforeSubmit: nothing is sent, and the run stops with NOT_SUBMITTED', async () => {
    const ctx = setup()
    const first = pageLoad(ctx, {
      onBeforeSubmit: (entry) => {
        refuseWrites = true
        first.session.onBeforeSubmit(entry)
      },
    })
    const result = await first.run()
    expect(result.errorCode).toBe('NOT_SUBMITTED')
    expect(ctx.ledger.paidTo(ctx.devFee.address)).toHaveLength(0)
  })

  it('the receipt names the fee TX after a reload and after Done', async () => {
    const ctx = setup({ cip103: false, unknownInputs: 'throw', decline: (call) => call === 3 })
    const first = pageLoad(ctx)
    await first.run()
    const feeTx = ctx.ledger.paidTo(ctx.devFee.address)[0].txHash
    expect(first.session.feeTxHash).toBe(feeTx)

    const second = pageLoad(ctx)
    expect(second.session.feeTxHash).toBe(feeTx)
    const result = await second.run()
    expect(result.ended).toBe(true)
    // finished (the saved record is gone): the receipt still names it
    expect(second.session.feeTxHash).toBe(feeTx)
  })
})

describe('payout session: a reload before the sent TXs confirmed (#175)', { timeout: 60_000 }, () => {
  /** A first page load whose run stops (the page closes) the moment it waits for a confirmation. */
  const closeWhileConfirming = async (ctx: Ctx, now?: () => number) => {
    let closed!: () => void
    const waiting = new Promise<void>((resolve) => (closed = resolve))
    const first = pageLoad(
      ctx,
      {
        confirmTx: () => {
          closed()
          return new Promise<void>(() => undefined)
        },
      },
      ctx.recipients,
      now,
    )
    void first.run()
    await waiting
    return first
  }

  it('the sent TXs drop out of the mempool: their wallets are not counted as paid, and the next run pays each once', async () => {
    const ctx = setup()
    await closeWhileConfirming(ctx)
    const sent = ctx.ledger.mempool.map((t) => t.hash)
    expect(sent.length).toBeGreaterThan(0)
    // the node drops them, with every TX chained on them
    for (const hash of sent) ctx.ledger.evict(hash)
    expect(ctx.ledger.mempool).toHaveLength(0)

    const second = pageLoad(ctx)
    expect(second.session.paid).toHaveLength(0)
    expect(second.session.devFeePaid).toBe(false)
    expect(second.session.unresolvedTxs.map((u) => u.txHash)).toEqual(expect.arrayContaining(sent))
    const result = await second.run()
    expect(result.error).toBeUndefined()
    expect(result.ended).toBe(true)
    // sent again as signed, not planned anew
    for (const hash of sent) expect(ctx.ledger.blocks.filter((b) => b.hash === hash)).toHaveLength(1)
    expectEachPaidOnce(ctx, ctx.recipients)
  })

  it('the sent TXs land after the reload: they are recorded once, and nobody is paid again', async () => {
    const ctx = setup()
    await closeWhileConfirming(ctx)
    const sent = ctx.ledger.mempool.map((t) => t.hash)
    ctx.ledger.mine()

    const second = pageLoad(ctx)
    expect(second.session.paid).toHaveLength(0)
    const result = await second.run()
    expect(result.error).toBeUndefined()
    expect(result.ended).toBe(true)
    for (const hash of sent) expect(ctx.ledger.blocks.filter((b) => b.hash === hash)).toHaveLength(1)
    expectEachPaidOnce(ctx, ctx.recipients)
  })

  it('a chained TX the wallet refused while its parent was in the mempool is sent again as signed, not waited for until its TTL', async () => {
    // one big UTxO: TX 1 spends TX 0's change, which this wallet won't submit before it is in a block
    const ctx = setup({ rejectMempoolInputs: true })
    await closeWhileConfirming(ctx)
    const parents = ctx.ledger.mempool.map((t) => t.hash)
    // the parent lands while the page is closed
    ctx.ledger.mine()

    const second = pageLoad(ctx)
    const refused = second.session.unresolvedTxs.filter((u) => !parents.includes(u.txHash))
    expect(refused).toHaveLength(1)
    const result = await second.run()
    expect(result.error).toBeUndefined()
    expect(result.ended).toBe(true)
    // the very TX signed before the reload landed
    expect(ctx.ledger.blocks.filter((b) => b.hash === refused[0].txHash)).toHaveLength(1)
    expectEachPaidOnce(ctx, ctx.recipients)
  })

  it('a saved TX whose input another TX spent meanwhile is not sent again, and waits as before', async () => {
    const ctx = setup()
    await closeWhileConfirming(ctx)
    const sent = ctx.ledger.mempool.map((t) => t.hash)
    for (const hash of sent) ctx.ledger.evict(hash)
    // the chain says another TX spent their inputs (the wallet sent something else meanwhile)
    const second = pageLoad(ctx, { getUtxoSpentState: async () => ({ status: 'spent', by: 'ff'.repeat(32) }) })
    const submitsBefore = ctx.ledger.events.filter((e) => e.startsWith('submit:')).length
    const result = await second.run()
    expect(ctx.ledger.events.filter((e) => e.startsWith('submit:'))).toHaveLength(submitsBefore)
    expect(result.errorCode).toBe('SUBMIT_FAILED')
    expect(result.ended).toBe(false)
    for (const r of ctx.recipients) expect(ctx.ledger.paidTo(r.address)).toHaveLength(0)
  })

  it('"Start over" hours later, after the sent TXs landed while the page was closed: the next page asks before paying their wallets and the fee again', async () => {
    const ctx = setup()
    let t = Date.now()
    const now = () => t
    await closeWhileConfirming(ctx, now)
    const sent = new Set(ctx.ledger.mempool.map((x) => x.hash))
    ctx.ledger.mine()
    t += 3 * 60 * 60 * 1000
    const second = pageLoad(ctx, {}, ctx.recipients, now)
    expect(second.session.discard()).toBe('discarded')

    const third = pageLoad(ctx, {}, ctx.recipients, now)
    const landed = new Set(ctx.ledger.blocks.filter((b) => sent.has(b.hash)).flatMap((b) => b.outputs.map((o) => o.address)))
    const landedWallets = ctx.recipients.filter((r) => landed.has(r.address)).map((r) => r.stakeKey)
    expect(landedWallets.length).toBeGreaterThan(0)
    expect(third.session.repeatChoice).toBe('ask')
    expect(new Set(third.session.recentlyPaid?.paid.map((p) => p.stakeKey))).toEqual(new Set(landedWallets))
    expect(third.session.recentlyPaid?.devFeePaid).toBe(true)
  })

  it('two tabs without run locks: the end of one run keeps a TX the other tab sent and is still confirming', () => {
    const ctx = setup()
    const open = () => createPayoutSession({ key: ctx.key, tokenId: 'lovelace', recipients: ctx.recipients, devFeeAddress: ctx.devFee.address })
    const a = open()
    const b = open()
    a.runParams()
    b.runParams()
    const tx = (hash: string, i: number, devFee: boolean) => ({
      txHash: hash.repeat(64),
      recipients: [{ stakeKey: ctx.recipients[i].stakeKey, quantity: 2_000_000 }],
      devFee,
      expiresAt: Date.now() + 3_600_000,
      inputs: [`${'c'.repeat(63)}${i}#0`],
      ttlSlot: TIP + 3_600,
    })
    const submitted = (session: ReturnType<typeof open>, u: ReturnType<typeof tx>) => {
      session.onBeforeSubmit(u)
      const p = { stakeKey: u.recipients[0].stakeKey, txHash: u.txHash, quantity: 2_000_000 }
      session.onBatchSubmitted({ txHash: u.txHash, batchRecipients: [p], allPaidRecipients: [p], batchIndex: 0, batchCount: 1 })
      return p
    }
    const y = tx('b', 0, false)
    submitted(b, y)
    const x = tx('a', 1, true)
    const px = submitted(a, x)
    a.onTxConfirmed(x.txHash)
    a.applyResult({
      ended: false,
      txHashes: [x.txHash],
      recipients: ctx.recipients,
      paidRecipients: [px],
      paidStakeKeys: new Set([px.stakeKey]),
      devFeePaid: true,
      signing: { bulkCalls: 0, singleCalls: 0, sequentialFallback: false, maxTxsPerApproval: 0 },
      unresolvedTxs: [],
      unpayableRecipients: [],
    })
    // the other tab closes before its TX confirms: a fresh page still knows it may land
    expect(open().unresolvedTxs.map((u) => u.txHash)).toEqual([y.txHash])
  })

  it('the list changed after the sent TXs dropped (100 wallets removed): only a TX that pays wallets still on the list, at their amounts, is sent again, and no removed wallet is paid', async () => {
    const ctx = setup()
    await closeWhileConfirming(ctx)
    const sent = ctx.ledger.mempool.map((x) => x.hash)
    for (const hash of sent) ctx.ledger.evict(hash)
    const kept = ctx.recipients.slice(0, 400)
    const removed = ctx.recipients.slice(400)
    const result = await pageLoad(ctx, {}, kept).run()
    // they may still land until their TTL: the run waits for that instead
    expect(result.errorCode).toBe('SUBMIT_FAILED')
    const removedAddresses = new Set(removed.map((r) => r.address))
    const resent = ctx.ledger.blocks.filter((b) => sent.includes(b.hash))
    expect(resent.length).toBeLessThan(sent.length)
    for (const b of resent) for (const o of b.outputs) expect(removedAddresses.has(o.address)).toBe(false)
    for (const r of removed) expect(ctx.ledger.paidTo(r.address)).toHaveLength(0)
    for (const r of kept) expect(ctx.ledger.paidTo(r.address).length).toBeLessThanOrEqual(1)
  })

  it('a confirmation that timed out: the signed bytes are kept, and after the TXs dropped the next page sends them again', async () => {
    const ctx = setup()
    let timedOut = false
    const first = pageLoad(ctx, {
      confirmTx: async () => {
        timedOut = true
        throw new Error('timed out')
      },
    })
    const stopped = await first.run()
    expect(timedOut).toBe(true)
    expect(stopped.errorCode).toBe('CHAIN_ERROR')
    const kept = first.session.unresolvedTxs
    expect(kept.length).toBeGreaterThan(0)
    expect(kept.every((u) => !!u.cbor)).toBe(true)
    const sent = ctx.ledger.mempool.map((x) => x.hash)
    for (const hash of sent) ctx.ledger.evict(hash)

    const result = await pageLoad(ctx).run()
    expect(result.error).toBeUndefined()
    expect(result.ended).toBe(true)
    for (const hash of sent) expect(ctx.ledger.blocks.filter((b) => b.hash === hash)).toHaveLength(1)
    expectEachPaidOnce(ctx, ctx.recipients)
  })

  it('a chained TX refused twice (its parent just landed, the wallet lags): the run stops, and the next page sends that TX again as signed', async () => {
    let refuse = true
    const seen: string[] = []
    const ctx = setup({
      submit: (_attempt, hash) => {
        if (!seen.includes(hash)) seen.push(hash)
        return refuse && seen.indexOf(hash) === 1 ? 'reject' : 'ok'
      },
    })
    const first = pageLoad(ctx)
    const stopped = await first.run()
    expect(stopped.errorCode).toBe('SUBMIT_FAILED')
    const refused = seen[1]
    expect(ctx.ledger.blocks.some((b) => b.hash === refused)).toBe(false)
    expect(first.session.unresolvedTxs.find((u) => u.txHash === refused)?.cbor).toBeTruthy()

    refuse = false
    const result = await pageLoad(ctx).run()
    expect(result.error).toBeUndefined()
    expect(result.ended).toBe(true)
    expect(ctx.ledger.blocks.filter((b) => b.hash === refused)).toHaveLength(1)
    expectEachPaidOnce(ctx, ctx.recipients)
  })
})

describe('payout session: a round-up survives a reload (#176)', { timeout: 30_000 }, () => {
  /** Every 50th wallet on the list is under the minimum; the user rounds them all up. */
  const roundUpSetup = () => {
    const ctx = setup()
    const list = ctx.recipients.map((r, i) => (i % 50 === 0 ? { ...r, payout: 400_000 } : r))
    const under = list.filter((r) => r.payout < MIN_LOVELACES_PER_WALLET)
    const rounded = list.map((r) => (r.payout < MIN_LOVELACES_PER_WALLET ? { ...r, payout: MIN_LOVELACES_PER_WALLET } : r))
    return { ctx: { ...ctx, recipients: list, key: payoutStoreKey('lovelace', list) }, list, under, rounded }
  }

  it('a reload mid-run restores the rounded-up wallets, and each is paid the minimum once', async () => {
    const { ctx, list, under, rounded } = roundUpSetup()
    expect(under.length).toBeGreaterThan(5)
    let closed!: () => void
    const waiting = new Promise<void>((resolve) => (closed = resolve))
    const first = pageLoad(ctx, {
      confirmTx: () => {
        closed()
        return new Promise<void>(() => undefined)
      },
    })
    void first.run(rounded)
    await waiting

    // reload: the page builds its rows from the list again
    const second = pageLoad(ctx)
    expect(new Set(second.session.roundedUp)).toEqual(new Set(under.map((r) => r.stakeKey)))
    const rows = withRoundUp(list, second.session.roundedUp, 'lovelace')
    expect(rows).toEqual(rounded)
    const result = await second.run(rows)
    expect(result.error).toBeUndefined()
    expect(result.ended).toBe(true)
    expectEachPaidOnce(ctx, list)
    for (const r of under) expect(ctx.ledger.paidTo(r.address)[0].lovelace).toBe(BigInt(MIN_LOVELACES_PER_WALLET))
  })

  it('a run started with nothing rounded up: after a reload the list is final (nothing to round up)', async () => {
    const { ctx } = roundUpSetup()
    let closed!: () => void
    const waiting = new Promise<void>((resolve) => (closed = resolve))
    const first = pageLoad(ctx, {
      confirmTx: () => {
        closed()
        return new Promise<void>(() => undefined)
      },
    })
    void first.run()
    await waiting
    expect(pageLoad(ctx).session.roundedUp).toEqual([])
  })

  it('nothing sent yet: nothing is kept, the list can still be rounded up', () => {
    const { ctx } = roundUpSetup()
    expect(pageLoad(ctx).session.roundedUp).toBeNull()
  })

  it('two tabs: a tab opened before the other one\'s run started pays the wallets that run rounded up the same', async () => {
    const { ctx, list, under, rounded } = roundUpSetup()
    const b = pageLoad(ctx)
    let closed!: () => void
    const waiting = new Promise<void>((resolve) => (closed = resolve))
    // tab A sends TX 1, then is closed while its wallet sends TX 2 (which never reaches the node)
    let submits = 0
    const hangOnSecond = {
      ...ctx.ledger.wallet,
      submitTx: (cbor: string) => ((submits += 1) === 2 ? (closed(), new Promise<string>(() => undefined)) : ctx.ledger.wallet.submitTx(cbor)),
    }
    const a: ReturnType<typeof pageLoad> = pageLoad(ctx, { wallet: observePayoutWallet(hangOnSecond, { onSubmit: (...args) => a.session.onSubmit(...args) }) })
    void a.run(rounded)
    await waiting
    ctx.ledger.mine()
    // the wallets rounded up are in the TX that didn't go out
    expect(under.some((r) => !ctx.ledger.paidTo(r.address).length)).toBe(true)

    // tab B still shows the list as it was when it opened
    const result = await b.run(list)
    expect(result.error).toBeUndefined()
    expect(result.ended).toBe(true)
    expectEachPaidOnce(ctx, list)
    for (const r of under) expect(ctx.ledger.paidTo(r.address)[0].lovelace).toBe(BigInt(MIN_LOVELACES_PER_WALLET))
  })

  it('the receipt still has what each wallet was paid once the payout finished', async () => {
    const { ctx, under, rounded } = roundUpSetup()
    const page = pageLoad(ctx)
    const result = await page.run(rounded)
    expect(result.ended).toBe(true)
    expect(page.session.paid).toEqual([])
    const paid = new Map(page.session.receiptPaid.map((p) => [p.stakeKey, p.quantity]))
    for (const r of under) expect(paid.get(r.stakeKey)).toBe(MIN_LOVELACES_PER_WALLET)
  })
})

