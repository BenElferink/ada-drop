// #182: cnft.tools' "not found" is told by the 404 status, never by its error text.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const axios = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('axios', () => ({ default: axios }))

import cnftTools from './cnft-tools'

const POLICY = 'ab'.repeat(28)
const rejectWith = (error: unknown) => axios.get.mockImplementation(async () => Promise.reject(error))
const failWith = (status: number, data: unknown) => rejectWith({ response: { status, data } })

describe('cnftTools', () => {
  beforeEach(() => {
    axios.get.mockReset()
  })

  it.each([
    ['getPolicyRanks', (id: string) => cnftTools.getPolicyRanks(id)],
    ['getTokens', (id: string) => cnftTools.getTokens(id)],
  ])('%s: a 404 is "no such policy", whatever its text', async (_name, call) => {
    failWith(404, { error: 'Policy ID not found' })
    await expect(call(POLICY)).resolves.toBeNull()
    failWith(404, { error: 'Not here' })
    await expect(call(POLICY)).resolves.toBeNull()
  })

  it.each([
    ['getPolicyRanks', (id: string) => cnftTools.getPolicyRanks(id)],
    ['getTokens', (id: string) => cnftTools.getTokens(id)],
  ])('%s: any other failure is an error, even with the not-found text', async (_name, call) => {
    failWith(500, { error: 'Policy ID not found' })
    await expect(call(POLICY)).rejects.toMatchObject({ response: { status: 500 } })
    rejectWith(new Error('Network Error'))
    await expect(call(POLICY)).rejects.toThrow('Network Error')
  })
})
