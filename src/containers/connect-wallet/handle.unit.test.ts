import { describe, expect, it } from 'vitest'
import { POLICY_IDS } from '@/constants/common'
import { resolveAdaHandle } from './handle'

const unit = (name: string, prefix = '') => ({ unit: `${POLICY_IDS['ADA_HANDLE']}${prefix}${Buffer.from(name).toString('hex')}` })

describe('resolveAdaHandle', () => {
  it('is empty without a handle', () => {
    expect(resolveAdaHandle()).toBe('')
    expect(resolveAdaHandle([{ unit: 'lovelace' }])).toBe('')
  })

  it('picks the shortest handle, CIP-68 included', () => {
    expect(resolveAdaHandle([unit('longer-name'), unit('ben', '000de140')])).toBe('$ben')
  })

  it('ignores CIP-68 reference tokens', () => {
    expect(resolveAdaHandle([unit('a', '000643b0')])).toBe('')
  })
})
