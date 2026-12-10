/**
 * A debounced lookup for one blacklist input list (#119). Create it once per list and keep it across renders:
 * every `schedule()` restarts the same timer, so a burst of keystrokes sends one lookup after the pause.
 * Each `schedule()` or `cancel()` also retires every earlier lookup, so a response that arrives after the input
 * changed again (or after validate() resolved the list) is dropped instead of overwriting newer input.
 */
export interface LatestLookup<I> {
  schedule: (input: I) => void
  cancel: () => void
}

export const createLatestLookup = <I, R>(lookup: (input: I) => Promise<R>, onResult: (result: R, input: I) => void, wait: number): LatestLookup<I> => {
  let timeout: ReturnType<typeof setTimeout> | null = null
  let generation = 0

  const clear = () => {
    if (timeout) clearTimeout(timeout)
    timeout = null
  }

  return {
    schedule: (input) => {
      clear()
      const current = ++generation

      timeout = setTimeout(async () => {
        timeout = null
        const result = await lookup(input)
        if (current === generation) onResult(result, input)
      }, wait)
    },
    cancel: () => {
      clear()
      generation++
    },
  }
}
