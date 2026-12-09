import { describe, expect, it } from 'vitest'
import { initialTxProgress, sentTxs, txProgressReducer, type TxEvent, type TxProgress } from './tx-progress'

const run = (events: TxEvent[], from: TxProgress = initialTxProgress()) => events.reduce(txProgressReducer, from)
const states = (p: TxProgress) => p.rows.map((r) => r.state)
const plan: TxEvent = { type: 'plan', sentBefore: [], txs: [{ recipients: 200, fee: 900_000n }, { recipients: 200, fee: 900_000n }, { recipients: 50, fee: 300_000n }] }

describe('txProgressReducer (#147)', () => {
  it('one approval for the chain: signed, submitted, confirmed per TX', () => {
    let p = run([plan, { type: 'round', batchCount: 3 }, { type: 'sign-request', count: 3, bulk: true }])
    expect(states(p)).toEqual(['signing', 'signing', 'signing'])
    p = run([{ type: 'signed', count: 3 }, { type: 'submitted', index: 0, txHash: 'a', recipients: 200 }, { type: 'submitted', index: 1, txHash: 'b', recipients: 200 }], p)
    expect(states(p)).toEqual(['submitted', 'submitted', 'signed'])
    p = run([{ type: 'submitted', index: 2, txHash: 'c', recipients: 50 }, { type: 'confirming', txHash: 'a' }, { type: 'confirmed', txHash: 'a' }], p)
    expect(states(p)).toEqual(['confirmed', 'submitted', 'submitted'])
    expect(p.perTxPrompts).toBe(false)
    expect(p.rows[0]).toMatchObject({ txHash: 'a', fee: 900_000n, recipients: 200 })
  })

  it('a wallet without bulk signing prompts per TX, and says so', () => {
    const p = run([plan, { type: 'round', batchCount: 3 }, { type: 'sign-request', count: 1, bulk: false }, { type: 'signed', count: 1 }, { type: 'sign-request', count: 1, bulk: false }])
    expect(states(p)).toEqual(['signed', 'signing', 'pending'])
    expect(p.perTxPrompts).toBe(true)
  })

  it('a replan after a refused chain keeps the sent TXs and renumbers the rest', () => {
    const p = run([
      plan,
      { type: 'round', batchCount: 3 },
      { type: 'sign-request', count: 3, bulk: true },
      { type: 'signed', count: 1 },
      { type: 'submitted', index: 0, txHash: 'a', recipients: 200 },
      { type: 'confirmed', txHash: 'a' },
      { type: 'round', batchCount: 4 },
      { type: 'sign-request', count: 1, bulk: false },
    ])
    expect(states(p)).toEqual(['confirmed', 'signing', 'pending', 'pending'])
    expect(p.rows[1].recipients).toBeUndefined()
    expect(p.perTxPrompts).toBe(true)
  })

  it('a stop puts what was signed but not sent back to pending', () => {
    const p = run([plan, { type: 'round', batchCount: 3 }, { type: 'sign-request', count: 3, bulk: true }, { type: 'signed', count: 3 }, { type: 'submitted', index: 0, txHash: 'a', recipients: 200 }, { type: 'stopped' }])
    expect(states(p)).toEqual(['submitted', 'pending', 'pending'])
  })

  it('the plan for the rest, after a stop, keeps the TXs this page saw go out', () => {
    const stopped = run([plan, { type: 'round', batchCount: 3 }, { type: 'sign-request', count: 1, bulk: false }, { type: 'signed', count: 1 }, { type: 'submitted', index: 0, txHash: 'a', recipients: 200 }, { type: 'confirmed', txHash: 'a' }, { type: 'stopped' }])
    const p = run([{ type: 'plan', sentBefore: [{ txHash: 'a', recipients: 200 }], txs: [{ recipients: 250, fee: 1_000_000n }] }], stopped)
    expect(states(p)).toEqual(['confirmed', 'pending'])
    expect(p.rows[0]).toMatchObject({ txHash: 'a', recipients: 200 })
    expect(p.rows[0].earlier).toBeUndefined()
    expect(p.rows[1]).toMatchObject({ recipients: 250, fee: 1_000_000n })
    expect(p.roundStart).toBe(1)
    expect(p.perTxPrompts).toBe(false)
  })

  it('TXs sent before a reload lead the list', () => {
    const sentBefore = [{ txHash: 'x', recipients: 245 }, { txHash: 'y', recipients: 10 }]
    const p = run([{ ...plan, sentBefore } as TxEvent, { type: 'round', batchCount: 5 }, { type: 'sign-request', count: 3, bulk: true }])
    expect(states(p)).toEqual(['submitted', 'submitted', 'signing', 'signing', 'signing'])
    expect(p.rows[0]).toMatchObject({ txHash: 'x', recipients: 245, earlier: true })
  })

  it('sentTxs groups paid wallets by TX', () => {
    expect(sentTxs([{ txHash: 'a' }, { txHash: 'b' }, { txHash: 'a' }])).toEqual([{ txHash: 'a', recipients: 2 }, { txHash: 'b', recipients: 1 }])
  })
})
