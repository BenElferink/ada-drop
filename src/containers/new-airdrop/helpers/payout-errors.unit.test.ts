import { describe, expect, it } from 'vitest'
import { PayoutPlanError } from '@/functions/payout'
import { describePayoutError } from './payout-errors'

const ada = { ticker: 'ADA', decimals: 6 }

describe('describePayoutError (#147)', () => {
  it('turns a shortfall into the amount to add, rounded up', () => {
    const cause = new PayoutPlanError('INSUFFICIENT_ADA', 'short', { lovelaceShortfall: 12_345_678n })
    expect(describePayoutError({ error: 'short', errorCode: 'INSUFFICIENT_ADA', errorCause: cause }, ada)).toEqual({
      title: 'Not enough ADA',
      message: 'Add at least ₳12.35 to your wallet, then try again.',
    })
  })

  it('names the token that is short', () => {
    const cause = new PayoutPlanError('INSUFFICIENT_TOKEN', 'short', { tokenShortfall: 1_500n })
    expect(describePayoutError({ error: 'short', errorCode: 'INSUFFICIENT_TOKEN', errorCause: cause }, { ticker: 'DROP', decimals: 3 }).message).toBe(
      'Add at least 1.500 DROP to your wallet, then try again.'
    )
  })

  it('quotes the wallet on a decline', () => {
    expect(describePayoutError({ error: 'User declined to sign the transaction.', errorCode: 'USER_DECLINED' }, ada)).toEqual({
      title: 'Signing declined',
      message: 'Your wallet said: “User declined to sign the transaction”. Nothing more was sent; Sign all to try again.',
    })
  })

  it('keeps the wait-until time of a TX that may still land', () => {
    const error = 'Transaction ab may still reach the chain until about 14:05. Continue after that, so its recipients aren’t paid twice.'
    expect(describePayoutError({ error, errorCode: 'SUBMIT_FAILED' }, ada).message).toBe(error)
  })

  it('falls back to the error itself', () => {
    expect(describePayoutError({ error: 'boom' }, ada)).toEqual({ title: 'Payout stopped', message: 'boom' })
  })

  it('a TX the page refused to send unsaved says so', () => {
    const cause = Object.assign(new Error('refused'), { name: 'PayoutNotSavedError' })
    expect(describePayoutError({ error: 'The wallet could not submit …', errorCode: 'SUBMIT_FAILED', errorCause: cause }, ada).title).toBe("Progress couldn't be saved")
  })
})
