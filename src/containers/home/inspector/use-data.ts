'use client'

import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import axios from 'axios'
import type { AirdropDetailResponse, AirdropRecipientItem, AirdropRecipientsResponse, ApiErrorResponse } from '@/@types'
import adaHandle from '@/utils/ada-handle'
import { fetchAllRecipients } from './lib'

const errorMessage = (error: unknown): string =>
  (axios.isAxiosError<ApiErrorResponse>(error) && error.response?.data?.error) || 'Could not reach the server'

const url = (id: string) => `/api/airdrops/${encodeURIComponent(id)}`

/** One airdrop with its txs. Answers for a previously open airdrop are dropped. */
export const useAirdropDetail = (id: string, version: number) => {
  const [retries, setRetries] = useState(0)
  const key = JSON.stringify([id, version, retries])
  const [state, setState] = useState<{ key: string; data?: AirdropDetailResponse; error: string }>({ key: '', error: '' })

  useEffect(() => {
    if (!id) return
    const abort = new AbortController()
    axios
      .get<AirdropDetailResponse>(url(id), { signal: abort.signal })
      .then(({ data }) => setState({ key, data, error: '' }))
      .catch((error) => !abort.signal.aborted && setState({ key, error: errorMessage(error) }))
    return () => abort.abort()
  }, [id, key])

  const current = state.key === key
  return {
    detail: current ? state.data : undefined,
    error: current ? state.error : '',
    retry: () => setRetries((n) => n + 1),
  }
}

/** Cursor-paged wallets. Mount with a `key` per airdrop + tx: the state is for that pair only. */
export const useRecipients = (id: string, tx: string) => {
  const [items, setItems] = useState<AirdropRecipientItem[]>([])
  // undefined: first page not loaded yet; null: no more pages.
  const [cursor, setCursor] = useState<string | null | undefined>(undefined)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const abortRef = useRef<AbortController | null>(null)

  const fetchPage = useCallback(
    (from?: string) => {
      abortRef.current?.abort()
      const abort = new AbortController()
      abortRef.current = abort

      return axios
        .get<AirdropRecipientsResponse>(`${url(id)}/recipients`, { params: { tx: tx || undefined, cursor: from }, signal: abort.signal })
        .then(({ data }) => {
          setItems((prev) => (from ? [...prev, ...data.items] : data.items))
          setCursor(data.nextCursor)
          setLoading(false)
        })
        .catch((e) => {
          if (abort.signal.aborted) return
          setError(errorMessage(e))
          setLoading(false)
        })
    },
    [id, tx]
  )

  useEffect(() => {
    fetchPage()
    return () => abortRef.current?.abort()
  }, [fetchPage])

  /** Next page, or the same one again after an error. */
  const loadMore = () => {
    if (loading) return
    setError('')
    setLoading(true)
    fetchPage(cursor ?? undefined)
  }

  return { items, hasMore: !!cursor, loading, error, loadMore }
}

/** Every wallet of the airdrop, whatever the list shows. */
export const loadAllRecipients = (id: string, expected: number, signal: AbortSignal) =>
  fetchAllRecipients(
    async (cursor) => (await axios.get<AirdropRecipientsResponse>(`${url(id)}/recipients`, { params: { limit: 1000, cursor }, signal })).data,
    expected,
  ).catch((error) => {
    throw new Error(axios.isAxiosError(error) ? errorMessage(error) : (error as Error).message)
  })

/** The handles looked up so far. Export uses only these: a lookup per wallet of a large airdrop would take too long. */
export const knownHandles = (): ReadonlyMap<string, string> => handleCache

// Stake key → '$handle' ('' when it has none). Shared by every panel; failed lookups stay out so they retry.
const handleCache = new Map<string, string>()

const resolveHandles = async (stakeKeys: string[], cancelled: () => boolean, onResolved?: () => void) => {
  const queue = stakeKeys.filter((key) => !handleCache.has(key))

  const worker = async () => {
    for (let key = queue.shift(); key && !cancelled(); key = queue.shift()) {
      try {
        handleCache.set(key, await adaHandle.resolveHandleFromHolder(key))
        onResolved?.()
      } catch (error) {
        console.error(error)
      }
    }
  }

  await Promise.all([worker(), worker(), worker()])
  return handleCache as ReadonlyMap<string, string>
}


/** $handles for these wallets, filled in as they resolve. */
export const useHandles = (stakeKeys: string[]): ReadonlyMap<string, string> => {
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const joined = stakeKeys.join()

  useEffect(() => {
    let stale = false
    if (joined) resolveHandles(joined.split(','), () => stale, () => !stale && rerender())
    return () => {
      stale = true
    }
  }, [joined])

  return handleCache
}
