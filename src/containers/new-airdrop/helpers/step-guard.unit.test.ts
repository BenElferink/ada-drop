import { describe, expect, it, vi } from 'vitest'
import { createStepGuard } from './step-guard'

// A validate() whose result the test decides later, like "Verifying Data..." on a step.
const deferred = () => {
  let resolve!: (isOk: boolean) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<boolean>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('createStepGuard', () => {
  it('ignores a second press while the first check is pending, and advances once', async () => {
    const guard = createStepGuard()
    const validate = deferred()
    const run = vi.fn(() => validate.promise)
    const advance = vi.fn()

    const first = guard.check(run, advance)
    expect(guard.busy).toBe(true)
    expect(guard.check(run, advance)).toBeNull()
    expect(guard.check(run, advance)).toBeNull()

    validate.resolve(true)
    await first

    expect(run).toHaveBeenCalledTimes(1)
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it('stays held after a pass until the step changes', async () => {
    const guard = createStepGuard()
    const advance = vi.fn()

    await guard.check(() => Promise.resolve(true), advance)

    // a press that lands before the next step has rendered
    expect(guard.busy).toBe(true)
    expect(guard.check(() => Promise.resolve(true), advance)).toBeNull()
    expect(guard.hold()).toBe(false)

    guard.settle()
    expect(guard.busy).toBe(false)
    await guard.check(() => Promise.resolve(true), advance)
    expect(advance).toHaveBeenCalledTimes(2)
  })

  it('releases on a failed check, and a later press works', async () => {
    const guard = createStepGuard()
    const advance = vi.fn()

    await guard.check(() => Promise.resolve(false), advance)
    expect(advance).not.toHaveBeenCalled()
    expect(guard.busy).toBe(false)

    await guard.check(() => Promise.resolve(true), advance)
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it('releases on a rejected check and passes the error on', async () => {
    const guard = createStepGuard()
    const advance = vi.fn()
    const error = new Error('network')

    await expect(guard.check(() => Promise.reject(error), advance)).rejects.toBe(error)
    expect(advance).not.toHaveBeenCalled()
    expect(guard.busy).toBe(false)

    await guard.check(() => Promise.resolve(true), advance)
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it('releases when the check throws before returning a promise', async () => {
    const guard = createStepGuard()
    const error = new Error('sync')

    await expect(
      guard.check(() => {
        throw error
      }, vi.fn())
    ).rejects.toBe(error)
    expect(guard.busy).toBe(false)
  })

  it('releases when advance throws', async () => {
    const guard = createStepGuard()
    const error = new Error('advance')

    await expect(
      guard.check(
        () => Promise.resolve(true),
        () => {
          throw error
        }
      )
    ).rejects.toBe(error)
    expect(guard.busy).toBe(false)
  })

  it('drops a pending check whose step changed (Back, cancel) and frees the guard', async () => {
    const guard = createStepGuard()
    const stale = deferred()
    const advance = vi.fn()

    const first = guard.check(() => stale.promise, advance)
    guard.settle()
    expect(guard.busy).toBe(false)

    // the new step's press runs and holds the guard
    const fresh = deferred()
    const second = guard.check(() => fresh.promise, advance)
    expect(second).not.toBeNull()

    // the old step's check resolving now neither advances nor frees the new one
    stale.resolve(true)
    await first
    expect(advance).not.toHaveBeenCalled()
    expect(guard.busy).toBe(true)

    fresh.resolve(true)
    await second
    expect(advance).toHaveBeenCalledTimes(1)
  })

  it('a stale rejection does not free a newer check', async () => {
    const guard = createStepGuard()
    const stale = deferred()

    const first = guard.check(() => stale.promise, vi.fn())
    guard.settle()
    guard.check(() => new Promise<boolean>(() => {}), vi.fn())

    stale.reject(new Error('late'))
    await expect(first).rejects.toThrow('late')
    expect(guard.busy).toBe(true)
  })

  it('hold takes the guard once (a double click on a method card)', () => {
    const guard = createStepGuard()

    expect(guard.hold()).toBe(true)
    expect(guard.hold()).toBe(false)
    expect(guard.check(() => Promise.resolve(true), vi.fn())).toBeNull()

    guard.settle()
    expect(guard.hold()).toBe(true)
  })

  it('hold is refused while a check is pending', () => {
    const guard = createStepGuard()

    guard.check(() => new Promise<boolean>(() => {}), vi.fn())
    expect(guard.hold()).toBe(false)
  })
})
