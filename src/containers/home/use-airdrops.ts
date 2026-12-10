'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import axios from 'axios'
import type { AirdropListItem, AirdropListResponse, AirdropMonthCount, AirdropMonthsResponse, ApiErrorResponse } from '@/@types'

const errorMessage = (error: unknown): string =>
  (axios.isAxiosError<ApiErrorResponse>(error) && error.response?.data?.error) || 'Could not reach the server'

/**
 * The list endpoints are cached by the CDN for a minute, then served stale for five more while they refresh
 * (`READ_CACHE_CONTROL`). A page that just changed them (an airdrop finished here) must not get that copy back:
 * from then on its requests carry `fresh`, unique per change, so the CDN has no copy of them (#201). The first load
 * (`version` 0) has none and is served from the CDN as before.
 */
export const freshParam = (version: number): { fresh?: number } => (version ? { fresh: version } : {})

/** The `version` after a change here: the time of it, and always above the last one, so its `fresh` is new. */
export const nextVersion = (prev: number, now = Date.now()) => Math.max(now, prev + 1)

export const listParams = ({ month, q }: Pick<ListQuery, 'month' | 'q'>, version: number, cursor?: string) => ({
  month: month || undefined,
  q: q || undefined,
  cursor,
  ...freshParam(version),
})

export const useAirdropMonths = (version: number) => {
  const [months, setMonths] = useState<AirdropMonthCount[]>([])

  useEffect(() => {
    let stale = false
    axios
      .get<AirdropMonthsResponse>('/api/airdrops/months', { params: freshParam(version) })
      // The list request reports failures; the sidebar just stays empty.
      .then(({ data }) => !stale && setMonths(data))
      .catch((error) => console.error(error))
    return () => {
      stale = true
    }
  }, [version])

  return months
}

export interface ListQuery {
  month: string
  q: string
  /** false while the query isn't known yet (a $handle still resolving). */
  ready: boolean
}

interface ListState {
  key: string
  items: AirdropListItem[]
  nextCursor: string | null
  error: string
}

/** One filtered, cursor-paged list. Changing the query (or `version`) starts over; answers for an old query are dropped. */
export const useAirdropList = ({ month, q, ready }: ListQuery, version: number) => {
  const [retries, setRetries] = useState(0)
  const key = JSON.stringify([month, q, version, retries])
  const [state, setState] = useState<ListState>({ key: '', items: [], nextCursor: null, error: '' })
  const [loadingKey, setLoadingKey] = useState('') // the query whose next page is in flight
  const keyRef = useRef(key)
  const busyRef = useRef(false)

  const fetchPage = useCallback(
    (cursor?: string) => axios.get<AirdropListResponse>('/api/airdrops', { params: listParams({ month, q }, version, cursor) }),
    [month, q, version]
  )

  useEffect(() => {
    keyRef.current = key
    busyRef.current = false
    if (!ready) return

    fetchPage()
      .then(({ data }) => keyRef.current === key && setState({ key, items: data.items, nextCursor: data.nextCursor, error: '' }))
      .catch((error) => keyRef.current === key && setState({ key, items: [], nextCursor: null, error: errorMessage(error) }))
  }, [key, ready, fetchPage])

  const current = ready && state.key === key
  const nextCursor = current ? state.nextCursor : null

  const loadMore = useCallback(() => {
    if (!nextCursor || busyRef.current) return
    busyRef.current = true
    setLoadingKey(key)

    fetchPage(nextCursor)
      .then(({ data }) => {
        if (keyRef.current !== key) return
        setState((prev) => ({ key, items: [...prev.items, ...data.items], nextCursor: data.nextCursor, error: '' }))
      })
      .catch((error) => {
        if (keyRef.current !== key) return
        setState((prev) => ({ ...prev, error: errorMessage(error) }))
      })
      .finally(() => {
        if (keyRef.current !== key) return
        busyRef.current = false
        setLoadingKey('')
      })
  }, [key, nextCursor, fetchPage])

  return {
    items: current ? state.items : [],
    hasMore: !!nextCursor,
    loading: !current,
    loadingMore: loadingKey === key,
    error: current ? state.error : '',
    loadMore,
    retry: () => setRetries((n) => n + 1),
  }
}
