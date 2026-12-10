// The home list after a change here (#201): the list endpoints are CDN-cached (s-maxage=60,
// stale-while-revalidate=300), so the refetch after Finish must not be answered from that cache.
import { describe, expect, it } from 'vitest'
import { READ_CACHE_CONTROL } from '@/db/api'
import { freshParam, listParams, nextVersion } from './use-airdrops'

describe('home list refetch after a change here (#201)', () => {
  it('the endpoints it refetches are cached by the CDN', () => {
    // if this ever becomes no-store, `fresh` is no longer needed
    expect(READ_CACHE_CONTROL).toMatch(/s-maxage=\d+/)
  })

  it('the first load has no `fresh`: it is served from the CDN as before', () => {
    expect(freshParam(0)).toEqual({})
    expect(listParams({ month: '', q: '' }, 0)).toEqual({ month: undefined, q: undefined, cursor: undefined })
  })

  it('after Finish every request (months, first page, next pages) carries a `fresh` the CDN has never seen', () => {
    const v = nextVersion(0, 1_765_385_760_000)
    expect(freshParam(v)).toEqual({ fresh: v })
    expect(listParams({ month: '2026-12', q: 'abc' }, v)).toEqual({ month: '2026-12', q: 'abc', cursor: undefined, fresh: v })
    expect(listParams({ month: '', q: '' }, v, 'c1')).toEqual({ month: undefined, q: undefined, cursor: 'c1', fresh: v })
  })

  it('each change gets a new `fresh`, even two in the same millisecond or with the clock behind', () => {
    const now = 1_765_385_760_000
    const a = nextVersion(0, now)
    const b = nextVersion(a, now)
    const c = nextVersion(b, now - 60_000)
    expect(new Set([a, b, c]).size).toBe(3)
    expect(a).toBeLessThan(b)
    expect(b).toBeLessThan(c)
  })

  it('`fresh` is the time of the change, not a per-page counter another visitor shares', () => {
    // a counter would give every visitor's first Finish `fresh=1`: one cached answer for all of them
    expect(nextVersion(0, 1_765_385_760_000)).toBe(1_765_385_760_000)
  })
})
