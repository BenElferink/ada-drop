import { describe, expect, it } from 'vitest'
import { isChainNotFound, isChainNotFoundOrInvalid, isChainRateLimited } from './chainError'

// Shapes as thrown by @blockfrost/blockfrost-js
const blockfrost404 = { status_code: 404, error: 'Not Found', message: 'The requested component has not been found.' }
const demeterEmpty404 = { status_code: 404, error: 'Not Found', message: '404: Not Found' }
const malformed400 = { status_code: 400, error: 'Bad Request', message: 'Invalid or malformed pool id format.' }
const timeout = { code: 'ETIMEDOUT', message: "Timeout awaiting 'request' for 20000ms" }
const rateLimited = { status_code: 429, error: 'Too Many Requests', message: '429: Too Many Requests' }

describe('chain error classification', () => {
  it('treats 404s as not found whatever the wording', () => {
    expect(isChainNotFound(blockfrost404)).toBe(true)
    expect(isChainNotFound(demeterEmpty404)).toBe(true)
    expect(isChainNotFound(malformed400)).toBe(false)
  })

  it('treats 400 and 404 as not found or invalid', () => {
    expect(isChainNotFoundOrInvalid(blockfrost404)).toBe(true)
    expect(isChainNotFoundOrInvalid(demeterEmpty404)).toBe(true)
    expect(isChainNotFoundOrInvalid(malformed400)).toBe(true)
  })

  it('leaves timeouts, rate limits and non-errors as server errors', () => {
    for (const error of [timeout, rateLimited, null, undefined, new Error('boom')]) {
      expect(isChainNotFound(error)).toBe(false)
      expect(isChainNotFoundOrInvalid(error)).toBe(false)
    }
  })

  it('flags 429s that survived the client retries as rate limited', () => {
    expect(isChainRateLimited(rateLimited)).toBe(true)
    for (const error of [blockfrost404, demeterEmpty404, malformed400, timeout, null, undefined]) {
      expect(isChainRateLimited(error)).toBe(false)
    }
  })
})
