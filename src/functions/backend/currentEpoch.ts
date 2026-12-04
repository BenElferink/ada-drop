import type { EpochInfo } from '@/@types'

// Mainnet: Shelley began with epoch 208 (2020-07-29T21:44:51Z) and every epoch since lasts 5 days,
// so the current epoch follows from the clock. A change of epoch length would need an update here.
export const SHELLEY_FIRST_EPOCH = 208
export const SHELLEY_START_MS = 1_596_059_091_000
export const EPOCH_LENGTH_MS = 432_000_000

/** The mainnet epoch at `nowTime` (ms): its number, bounds (ms) and how far through it we are. */
export const currentEpoch = (nowTime: number = Date.now()): EpochInfo => {
  const elapsed = Math.floor((nowTime - SHELLEY_START_MS) / EPOCH_LENGTH_MS)
  const startTime = SHELLEY_START_MS + elapsed * EPOCH_LENGTH_MS
  const endTime = startTime + EPOCH_LENGTH_MS

  return {
    epoch: SHELLEY_FIRST_EPOCH + elapsed,
    startTime,
    endTime,
    nowTime,
    percent: (100 / EPOCH_LENGTH_MS) * (nowTime - startTime),
  }
}
