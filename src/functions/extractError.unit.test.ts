import { describe, expect, it } from 'vitest'
import { extractError } from './extractError'

describe('extractError', () => {
  it('reads a raw CIP-30 decline ({ code, info }) instead of "[object Object]"', () => {
    expect(extractError({ code: 2, info: 'User declined to sign the transaction' }).message).toBe('User declined to sign the transaction')
  })

  it('reads the wallet error from a wrapper whose message hides it', () => {
    const wrapped = new Error('Failed to sign: [object Object]', { cause: { code: 2, info: 'user declined' } })
    expect(extractError(wrapped).message).toBe('user declined')
  })

  it('names a bare wallet code', () => {
    expect(extractError({ code: -3 }).message).toBe('Wallet error -3')
  })

  it('keeps plain errors and strings', () => {
    expect(extractError(new Error('boom')).message).toBe('boom')
    expect(extractError('nope').message).toBe('nope')
    expect(extractError(undefined).message).toBe('unknown error')
  })

  it('unwraps "[Label]: {json}" messages to their info', () => {
    expect(extractError(new Error('[BrowserWallet] signTx: {"code":2,"info":"Declined"}.')).message).toBe('Declined')
    expect(extractError(new Error('[Wallet] submit: not json.')).message).toBe('not json')
  })

  it('keeps an HTTP error body', () => {
    expect(extractError({ response: { status: 404, data: { message: 'not found' } } })).toEqual({ statusCode: 404, message: 'not found' })
    expect(extractError({ response: { status: 500, data: 'bad' } })).toEqual({ statusCode: 500, message: 'bad' })
  })
})
