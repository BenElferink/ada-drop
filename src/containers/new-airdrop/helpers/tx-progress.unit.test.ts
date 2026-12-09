import { describe, expect, it } from 'vitest'
import { initialTxProgress, txProgressReducer, type TxEvent, type TxProgress } from './tx-progress'

const run = (events: TxEvent[], from: TxProgress = initialTxProgress()) => events.reduce(txProgressReducer, from)
const states = (p: TxProgress) => p.rows.map((r) => r.state)
const plan: TxEvent = { type: 'plan', sentBefore: 0, txs: [{ recipients: 200, fee: 900_000n }, { recipients: 200, fee: 900_000n }, { recipients: 50, fee: 300_000n }] }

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

  it('TXs sent before a reload lead the list', () => {
    const p = run([{ ...plan, sentBefore: 2 } as TxEvent, { type: 'round', batchCount: 5 }, { type: 'sign-request', count: 3, bulk: true }])
    expect(states(p)).toEqual(['submitted', 'submitted', 'signing', 'signing', 'signing'])
  })
})
