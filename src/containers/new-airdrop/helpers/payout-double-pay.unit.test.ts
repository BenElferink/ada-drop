// #155: reopening, reloading or rebuilding the list in the middle of a payout must never pay a
// wallet (or the service fee) twice. Each scenario runs the payout step's flow on the mock CIP-30
// ledger: a page opens a session (asking first whether another run of the token holds the lock),
// and Sign all takes the token's run lock, syncs, and runs. Both failed on 30aa480 (#61 audit: C1
// paid 242 of 500 wallets twice; C2 paid 257 wallets and the service fee twice).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Address from '@evolution-sdk/evolution/Address'
import type { PayoutRecipient } from '@/@types'
import { MAINNET_PROTOCOL_PARAMS as PP } from '@/functions/payout/fixtures/mainnetProtocolParams'
import { createMockLedger, testWallet } from '@/functions/payout/fixtures/mockCip30Ledger'
import { ada, makeKey, makeRecipients, rng } from '@/functions/payout/fixtures/plannerWallets'
import { runBatchedPayout, type BatchSubmittedInfo, type PayoutWallet, type RunBatchedPayoutResult } from '@/functions/payout'
import { decodeShelleyAddress } from '@/functions/backend/decodeShelleyAddress'
import { createPayoutSession } from './payout-session'
import { observePayoutWallet } from './payout-wallet'
import { payoutStoreKey } from './payout-store'

const TIP = 150_000_000
const TOKEN = 'lovelace'
const LOCK = `ada-drop:payout-run:${TOKEN}`

let store: Map<string, string>
/** `navigator.locks`, as one browser shares it across its tabs. */
let held: Set<string>
beforeEach(() => {
  store = new Map()
  held = new Set()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  })
  vi.stubGlobal('navigator', {
    locks: {
      request: async (name: string, _opts: unknown, cb: (lock: { name: string } | null) => Promise<unknown>) => {
        if (held.has(name)) return cb(null)
        held.add(name)
        try {
          return await cb({ name })
        } finally {
          held.delete(name)
        }
      },
      query: async () => ({ held: [...held].map((name) => ({ name })), pending: [] }),
    },
  })
})
afterEach(() => vi.unstubAllGlobals())

const withStakeKeys = <R extends { address: string; stakeKey: string }>(list: R[]): R[] =>
  list.map((r) => ({ ...r, stakeKey: (decodeShelleyAddress(r.address)?.stakeAddress || r.stakeKey) as R['stakeKey'] }))

const setup = () => {
  const w = testWallet(21, [...Array.from({ length: 30 }, () => ({ lovelace: ada(1.5) })), { lovelace: ada(4_000) }])
  const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos })
  // stake keys as a real list has them (reward addresses), so a TX's outputs name them too
  const all = withStakeKeys(makeRecipients(rng(5), 502, () => 2_000_000, { networkId: 0 }))
  const dev = all[0]
  const recipients = all.slice(1, -1)
  const devFee = { address: dev.address, stakeKey: dev.stakeKey, lovelace: 250_000_000 }
  return { ledger, recipients, devFee, spare: all.slice(-1) }
}
type Ctx = ReturnType<typeof setup>

/** A page (or a reopened modal) on the payout step: its session is opened as the step opens it. */
const openPage = async (ctx: Ctx, recipients: PayoutRecipient[]) => {
  const runLockHeld = (await navigator.locks.query()).held?.some((l) => l.name === LOCK) ?? false
  const session = createPayoutSession({
    key: payoutStoreKey(TOKEN, recipients),
    tokenId: TOKEN,
    recipients,
    devFeeAddress: ctx.devFee.address,
    runLockHeld,
  } as Parameters<typeof createPayoutSession>[0])
  return { session, recipients }
}
type Page = Awaited<ReturnType<typeof openPage>>

type SignAllOptions = {
  wallet?: PayoutWallet
  onBatchSubmitted?: (info: BatchSubmittedInfo) => Promise<void> | void
}

/** "Sign all": the token's run lock, then sync and the refusals, then the run (as the step does). */
const signAll = (ctx: Ctx, page: Page, opts: SignAllOptions = {}) =>
  navigator.locks.request(LOCK, { ifAvailable: true }, async (lock): Promise<RunBatchedPayoutResult | 'locked' | 'closed-elsewhere'> => {
    if (!lock) return 'locked'
    const { session, recipients } = page
    session.sync()
    if (session.closedElsewhere) return 'closed-elsewhere'
    const result = await runBatchedPayout({
      wallet: observePayoutWallet(opts.wallet ?? ctx.ledger.wallet, { onSubmit: session.onSubmit }),
      recipients,
      tokenId: TOKEN,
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
      onBatchSubmitted: async (info) => {
        session.onBatchSubmitted(info)
        await opts.onBatchSubmitted?.(info)
      },
      onTxConfirmed: session.onTxConfirmed,
    })
    session.applyResult(result)
    if (result.ended && !result.unresolvedTxs.length) session.finish()
    return result
  })

/** Outputs in a block paying this stake key, at any of its addresses. */
const paidCount = (ctx: Ctx, addresses: readonly string[]) => addresses.reduce((n, a) => n + ctx.ledger.paidTo(a).length, 0)

/** `devOnList`: the service wallet is on the list too, so its address gets its payout as well (checked apart). */
const expectNobodyPaidTwice = (ctx: Ctx, lists: PayoutRecipient[][], { devOnList = false } = {}) => {
  const addresses = new Map<string, Set<string>>()
  for (const r of lists.flat()) addresses.set(r.stakeKey, (addresses.get(r.stakeKey) ?? new Set()).add(r.address))
  const twice = [...addresses].filter(([, a]) => paidCount(ctx, [...a]) > 1).map(([k]) => k)
  expect(twice, `${twice.length} wallet(s) paid twice`).toEqual([])
  if (!devOnList) expect(ctx.ledger.paidTo(ctx.devFee.address).length, 'service fee outputs').toBeLessThanOrEqual(1)
}

/** Holds the run after its first TX is submitted (and saved) until `release()`. */
const pauseAfterFirstTx = () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  let paused!: () => void
  const reached = new Promise<void>((resolve) => (paused = resolve))
  let first = true
  return {
    reached,
    release,
    onBatchSubmitted: async () => {
      if (!first) return
      first = false
      paused()
      await gate
    },
  }
}

describe('a payout reopened mid-run never pays a wallet twice (#155, C1)', { timeout: 60_000 }, () => {
  it('the modal reopened with a rebuilt list while the first run goes on', async () => {
    const ctx = setup()
    const l1 = ctx.recipients
    const runA = await openPage(ctx, l1)
    const pause = pauseAfterFirstTx()
    const runningA = signAll(ctx, runA, { onBatchSubmitted: pause.onBatchSubmitted })
    await pause.reached // TX 1 is out; the user cancels the modal (the run goes on) and opens it again

    // a fresh snapshot: one wallet left, one joined
    const l2 = [...l1.slice(1), ...ctx.spare]
    const reopened = await openPage(ctx, l2)
    expect(await signAll(ctx, reopened)).toBe('locked') // run A still holds the token's lock

    pause.release()
    const a = await runningA
    expect(a).toMatchObject({ ended: true })

    // run A finished meanwhile: Sign all on the reopened page refuses, and says to reload
    expect(await signAll(ctx, reopened)).toBe('closed-elsewhere')
    const reloaded = await openPage(ctx, l2)
    // the step asks before paying wallets a payout that just finished paid; here: skip them
    reloaded.session.skipRecentlyPaid?.()
    const result = await signAll(ctx, reloaded)
    expect(result).toMatchObject({ ended: true })
    expectNobodyPaidTwice(ctx, [l1, l2])
    expect(paidCount(ctx, [ctx.spare[0].address])).toBe(1)
  })

  it('a second tab with the same list while the first run goes on', async () => {
    const ctx = setup()
    const tabA = await openPage(ctx, ctx.recipients)
    const pause = pauseAfterFirstTx()
    const runningA = signAll(ctx, tabA, { onBatchSubmitted: pause.onBatchSubmitted })
    await pause.reached

    const tabB = await openPage(ctx, ctx.recipients)
    expect(await signAll(ctx, tabB)).toBe('locked')
    pause.release()
    expect(await runningA).toMatchObject({ ended: true })
    expect(await signAll(ctx, tabB)).toBe('closed-elsewhere')

    const reloaded = await openPage(ctx, ctx.recipients)
    reloaded.session.skipRecentlyPaid?.()
    await signAll(ctx, reloaded)
    expectNobodyPaidTwice(ctx, [ctx.recipients])
  })

  it('without a choice, a TX that pays a wallet the finished payout paid is refused before it is sent', async () => {
    const ctx = setup()
    expect(await signAll(ctx, await openPage(ctx, ctx.recipients))).toMatchObject({ ended: true })
    const again = await openPage(ctx, ctx.recipients)
    const result = await signAll(ctx, again)
    expect(result).toMatchObject({ errorCause: { name: 'PayoutRepeatUnconfirmedError', notSubmitted: true } })
    expectNobodyPaidTwice(ctx, [ctx.recipients])
  })
})

/** The first wallet with a stake key (TX 1 pays it); one without can't be named (snapshots leave those out). */
const firstStaked = (list: PayoutRecipient[]) => list.find((r) => r.stakeKey.startsWith('stake_test'))!
const withoutFirstStaked = (list: PayoutRecipient[]) => list.filter((r) => r !== firstStaked(list))

/** A wallet whose submit reaches the node but never answers: the page reloads meanwhile. */
const hanging = (ctx: Ctx): PayoutWallet => ({
  ...ctx.ledger.wallet,
  submitTx: async (cbor) => {
    await ctx.ledger.wallet.submitTx(cbor)
    return new Promise<string>(() => undefined)
  },
})

/** The same wallets (stake keys), each base address rebuilt with another payment key. */
const otherAddresses = (recipients: PayoutRecipient[]): PayoutRecipient[] => {
  const r = rng(99)
  return recipients.map((x) => {
    const parsed = Address.fromBech32(x.address)
    if (!parsed.stakingCredential) return x
    const moved = new Address.Address({ networkId: parsed.networkId, paymentCredential: makeKey(r).credential, stakingCredential: parsed.stakingCredential })
    return { ...x, address: Address.toBech32(moved) }
  })
}

describe('a reload mid-submit never pays a wallet twice (#155, C2)', { timeout: 60_000 }, () => {
  it('the rebuilt list gives the same wallets other addresses', async () => {
    const ctx = setup()
    // TX 1 (the service fee and the first wallets) reaches the node; the page reloads before the
    // wallet's submit answers
    const hanging: PayoutWallet = {
      ...ctx.ledger.wallet,
      submitTx: async (cbor) => {
        await ctx.ledger.wallet.submitTx(cbor)
        return new Promise<string>(() => undefined)
      },
    }
    const first = await openPage(ctx, ctx.recipients)
    void signAll(ctx, first, { wallet: hanging })
    await vi.waitFor(() => expect(ctx.ledger.mempool.length).toBe(1))
    held.clear() // the reload ends the page, and its lock with it

    const rebuilt = otherAddresses(ctx.recipients)
    expect(rebuilt.filter((r, i) => r.address !== ctx.recipients[i].address).length).toBeGreaterThan(400)
    const reloaded = await openPage(ctx, rebuilt)
    const result = await signAll(ctx, reloaded)
    expect(result).toMatchObject({ ended: true })
    expectNobodyPaidTwice(ctx, [ctx.recipients, rebuilt])
    expect(ctx.ledger.paidTo(ctx.devFee.address)).toHaveLength(1)
  })

  it('a wallet the in-flight TX paid left the rebuilt list: the rest are checked on chain, also after another reload', async () => {
    const ctx = setup()
    const hanging: PayoutWallet = {
      ...ctx.ledger.wallet,
      submitTx: async (cbor) => {
        await ctx.ledger.wallet.submitTx(cbor)
        return new Promise<string>(() => undefined)
      },
    }
    void signAll(ctx, await openPage(ctx, ctx.recipients), { wallet: hanging })
    await vi.waitFor(() => expect(ctx.ledger.mempool.length).toBe(1))
    held.clear()

    // the same list, but the first wallet (paid by that TX) has left it
    const changed = ctx.recipients.slice(1)
    const reloaded = await openPage(ctx, changed)
    expect(reloaded.session.unresolvedTxs).toHaveLength(1)
    // a second reload (or another tab) before anything runs still knows the TX
    const again = await openPage(ctx, changed)
    expect(again.session.unresolvedTxs).toHaveLength(1)
    expect(await signAll(ctx, again)).toMatchObject({ ended: true })
    expectNobodyPaidTwice(ctx, [ctx.recipients])
    expect(ctx.ledger.paidTo(ctx.devFee.address)).toHaveLength(1)
  })

  it('a wallet the in-flight TX paid leaves the list, then comes back: it is not paid again', async () => {
    const ctx = setup()
    void signAll(ctx, await openPage(ctx, ctx.recipients), { wallet: hanging(ctx) })
    await vi.waitFor(() => expect(ctx.ledger.mempool.length).toBe(1))
    held.clear()
    await openPage(ctx, withoutFirstStaked(ctx.recipients)) // reloaded with a wallet TX 1 paid gone; nothing run
    const back = await openPage(ctx, ctx.recipients) // and with it back
    expect(await signAll(ctx, back)).toMatchObject({ ended: true })
    expectNobodyPaidTwice(ctx, [ctx.recipients])
  })

  it('a wallet the in-flight TX paid comes back after the shorter list finished, and is skipped', async () => {
    const ctx = setup()
    void signAll(ctx, await openPage(ctx, ctx.recipients), { wallet: hanging(ctx) })
    await vi.waitFor(() => expect(ctx.ledger.mempool.length).toBe(1))
    held.clear()
    expect(await signAll(ctx, await openPage(ctx, withoutFirstStaked(ctx.recipients)))).toMatchObject({ ended: true })
    const back = await openPage(ctx, ctx.recipients)
    expect(back.session.recentlyPaid?.paid.map((p) => p.stakeKey)).toContain(firstStaked(ctx.recipients).stakeKey)
    back.session.skipRecentlyPaid()
    await signAll(ctx, back)
    expectNobodyPaidTwice(ctx, [ctx.recipients])
  })

  it('opening another airdrop of the token mid-submit leaves this one to resume', async () => {
    const ctx = setup()
    void signAll(ctx, await openPage(ctx, ctx.recipients), { wallet: hanging(ctx) })
    await vi.waitFor(() => expect(ctx.ledger.mempool.length).toBe(1))
    held.clear()
    await openPage(ctx, withStakeKeys(makeRecipients(rng(77), 40, () => 2_000_000, { networkId: 0 }))) // airdrop Y, opened only
    const reopened = await openPage(ctx, ctx.recipients) // airdrop X again
    expect(reopened.session.unresolvedTxs).toHaveLength(1)
    expect(await signAll(ctx, reopened)).toMatchObject({ ended: true })
    expectNobodyPaidTwice(ctx, [ctx.recipients])
  })
})

describe('the service wallet on the list gets its payout and the fee, each once (#155)', { timeout: 60_000 }, () => {
  /** The service wallet as a snapshot lists it, at the fee address. */
  const devOnList = (ctx: Ctx): PayoutRecipient => ({ stakeKey: ctx.devFee.stakeKey, address: ctx.devFee.address, payout: 3_000_000 } as PayoutRecipient)
  const amounts = (ctx: Ctx) => ctx.ledger.paidTo(ctx.devFee.address).map((o) => Number(o.lovelace)).sort((a, b) => a - b)

  const reloadMidSubmit = async (ctx: Ctx, list: PayoutRecipient[]) => {
    void signAll(ctx, await openPage(ctx, list), { wallet: hanging(ctx) })
    await vi.waitFor(() => expect(ctx.ledger.mempool.length).toBe(1))
    held.clear()
    return openPage(ctx, list)
  }

  it('paid in TX 0 next to the fee: the fee output is not its payout', async () => {
    const ctx = setup()
    const dev = devOnList(ctx)
    const list = [dev, ...ctx.recipients]
    const reloaded = await reloadMidSubmit(ctx, list)
    const tx0 = reloaded.session.unresolvedTxs[0]
    expect(tx0.devFee).toBe(true)
    expect(tx0.recipients.filter((r) => r.stakeKey === dev.stakeKey)).toEqual([{ stakeKey: dev.stakeKey, quantity: dev.payout }])
    expect(await signAll(ctx, reloaded)).toMatchObject({ ended: true })
    expect(amounts(ctx)).toEqual([dev.payout, ctx.devFee.lovelace])
    expectNobodyPaidTwice(ctx, [ctx.recipients], { devOnList: true })
  })

  it('paid in a later TX: TX 0 carrying the fee does not mark it paid', async () => {
    const ctx = setup()
    const dev = devOnList(ctx)
    const list = [...ctx.recipients, dev]
    const reloaded = await reloadMidSubmit(ctx, list)
    const tx0 = reloaded.session.unresolvedTxs[0]
    expect(tx0.devFee).toBe(true)
    expect(tx0.recipients.some((r) => r.stakeKey === dev.stakeKey)).toBe(false)
    expect(await signAll(ctx, reloaded)).toMatchObject({ ended: true })
    expect(amounts(ctx)).toEqual([dev.payout, ctx.devFee.lovelace])
    expectNobodyPaidTwice(ctx, [ctx.recipients], { devOnList: true })
  })
})
