import { describe, expect, it } from 'vitest'
import { currentEpoch, EPOCH_LENGTH_MS } from './currentEpoch'

const at = (iso: string) => currentEpoch(Date.parse(iso))

describe('currentEpoch', () => {
  it('matches known mainnet epoch boundaries', () => {
    expect(at('2020-07-29T21:44:51Z')).toMatchObject({ epoch: 208, percent: 0 })
    // the Vasil hard fork happened at the start of epoch 365
    expect(at('2022-09-22T21:44:51Z')).toMatchObject({ epoch: 365, startTime: Date.parse('2022-09-22T21:44:51Z') })
    expect(at('2022-09-22T21:44:50.999Z').epoch).toBe(364)
  })

  it('reports bounds in ms and progress in percent', () => {
    const start = currentEpoch(Date.parse('2022-09-22T21:44:51Z'))
    const half = currentEpoch(start.startTime + EPOCH_LENGTH_MS / 2)

    expect(half).toEqual({ ...start, nowTime: start.startTime + EPOCH_LENGTH_MS / 2, percent: 50 })
    expect(half.endTime - half.startTime).toBe(EPOCH_LENGTH_MS)
  })
})
