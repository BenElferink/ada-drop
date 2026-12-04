/**
 * Lets the New Airdrop modal move forward one step at a time (#128).
 *
 * A second Enter or Next press while a step's async `validate()` is pending must not run it again,
 * or both passes advance and the flow skips a step (e.g. Review & Snapshot).
 *
 * - `check` runs a step's validate. A pass calls `advance` and keeps the guard held until `settle()`,
 *   so presses that arrive before the next step renders are ignored too. A fail or an error releases it.
 * - `hold` takes the guard for an advance that needs no check (a method card click).
 * - `settle` is called once the step has changed (or the modal opened or closed). It frees the guard
 *   and drops any check still pending: its result belongs to a step that is no longer shown.
 */
export interface StepGuard {
  /** A check is pending or an advance has not rendered yet. */
  readonly busy: boolean
  /** Starts an advance with no check. False (and nothing happens) while busy. */
  hold: () => boolean
  /**
   * Runs `run` and, when it resolves true, `advance`. Ignored while busy: returns null.
   * Otherwise returns the chain, which rejects when `run` rejects (the guard is released first).
   */
  check: (run: () => Promise<boolean>, advance: () => void) => Promise<void> | null
  /** The shown step changed: free the guard and drop a pending check's result. */
  settle: () => void
}

export const createStepGuard = (): StepGuard => {
  let state: 'idle' | 'checking' | 'advancing' = 'idle'
  // bumped by settle(): a check started before it no longer counts
  let generation = 0

  const advanceOnce = (advance: () => void) => {
    state = 'advancing'
    try {
      advance()
    } catch (error) {
      state = 'idle'
      throw error
    }
  }

  return {
    get busy() {
      return state !== 'idle'
    },

    hold: () => {
      if (state !== 'idle') return false
      state = 'advancing'
      return true
    },

    check: (run, advance) => {
      if (state !== 'idle') return null

      state = 'checking'
      const startedAt = generation

      let pending: Promise<boolean>
      try {
        // Promise.resolve: a non-promise result can't throw past the try and leave the guard checking
        pending = Promise.resolve(run())
      } catch (error) {
        state = 'idle'
        return Promise.reject(error)
      }

      return pending.then(
        (isOk) => {
          if (startedAt !== generation) return
          if (isOk) advanceOnce(advance)
          else state = 'idle'
        },
        (error) => {
          if (startedAt === generation) state = 'idle'
          throw error
        }
      )
    },

    settle: () => {
      generation += 1
      state = 'idle'
    },
  }
}
