// #147: a reload in the middle of a payout must never pay a wallet (or the service fee) twice.
// Runs runBatchedPayout on the mock CIP-30 ledger, "reloads" by building a new session from what
// the first one saved in localStorage, and runs again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PayoutRecipient } from '@/@types'
import { MAINNET_PROTOCOL_PARAMS as PP } from '@/functions/payout/fixtures/mainnetProtocolParams'
import { createMockLedger, testWallet, type MockWalletOptions } from '@/functions/payout/fixtures/mockCip30Ledger'
import { ada, makeRecipients, rng } from '@/functions/payout/fixtures/plannerWallets'
import { runBatchedPayout, type RunBatchedPayoutParams } from '@/functions/payout'
import { createPayoutSession } from './payout-session'
import { observePayoutWallet } from './payout-wallet'
import { payoutStoreKey } from './payout-store'

const CREATOR = 'stake_test1creator'
const TIP = 150_000_000

let store: Map<string, string>
beforeEach(() => {
  store = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
})
afterEach(() => vi.unstubAllGlobals())

const setup = (wallet: Partial<MockWalletOptions> = {}) => {
  const w = testWallet(21, [...Array.from({ length: 30 }, () => ({ lovelace: ada(1.5) })), { lovelace: ada(4_000) }])
  const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos, ...wallet })
  const all = makeRecipients(rng(5), 501, () => 2_000_000, { networkId: 0 })
  const dev = all[0]
  const recipients = all.slice(1)
  const devFee = { address: dev.address, stakeKey: dev.stakeKey, lovelace: 250_000_000 }
  const key = payoutStoreKey(CREATOR, 'lovelace', recipients)
  return { ledger, recipients, devFee, key }
}

type Ctx = ReturnType<typeof setup>

/** One page load: a session restored from storage, and a run through it (as the payout step does). */
const pageLoad = (ctx: Ctx, overrides: Partial<RunBatchedPayoutParams> = {}) => {
  const session = createPayoutSession({ key: ctx.key, recipients: ctx.recipients, devFeeAddress: ctx.devFee.address })
  const run = async () => {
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
    expect(store.has(ctx.key)).toBe(false)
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

  it('another recipient list or token starts clean', () => {
    const ctx = setup()
    store.set(ctx.key, JSON.stringify({ v: 1, savedAt: Date.now(), paid: [{ stakeKey: 'x', txHash: 'h', quantity: 1 }], devFeePaid: true, unresolvedTxs: [], inFlight: [], airdropId: null, unrecorded: [] }))
    expect(payoutStoreKey(CREATOR, 'lovelace', ctx.recipients.slice(1))).not.toBe(ctx.key)
    expect(payoutStoreKey(CREATOR, 'abc', ctx.recipients)).not.toBe(ctx.key)
    expect(payoutStoreKey(CREATOR, 'lovelace', [...ctx.recipients].reverse())).toBe(ctx.key)
    const other = createPayoutSession({ key: payoutStoreKey(CREATOR, 'abc', ctx.recipients), recipients: ctx.recipients, devFeeAddress: null })
    expect(other.resumedFrom).toBeNull()
  })
})
