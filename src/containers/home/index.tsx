'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { MeshProvider, useRewardAddress } from '@meshsdk/react'
import { ToastList } from '@odigos/ui-kit/containers/toast-list'
import { useDarkMode } from '@odigos/ui-kit/store/useDarkMode'
import { Button, Callout, KbdHint, Segmented, Spinner, Toaster, useTheme } from '@/ui'
import { AirdropRow, TableHead, TableSkeleton } from './airdrop-table'
import { monthLabel, totalCount } from './format'
import { MonthNav, MonthSelect } from './month-nav'
import { useHomeSelection } from './selection'
import { TopBar } from './top-bar'
import { useAirdropList, useAirdropMonths } from './use-airdrops'
import { useSearch } from './use-search'

type Scope = 'all' | 'mine'

// Console dialogs, and the legacy kit's modals and drawers. While one is open the page shortcuts stay quiet.
const OVERLAYS = 'dialog[open], [aria-modal="true"], [data-id^="modal"], [data-id="drawer"]'

const Home = () => {
  const stakeKey = useRewardAddress() || ''
  const [searchInput, setSearchInput] = useState('')
  const [month, setMonth] = useState('')
  const [scopeChoice, setScope] = useState<Scope>('all')
  const [version, setVersion] = useState(0)

  const scope: Scope = stakeKey ? scopeChoice : 'all'
  const search = useSearch(searchInput)
  // The API has one `q`: "Mine" uses it for the stake key, unless a search needs it (then filter here).
  const q = scope === 'mine' && !search.q ? stakeKey : search.q
  const months = useAirdropMonths(version)
  const list = useAirdropList({ month, q, ready: search.ready }, version)
  const items = scope === 'mine' ? list.items.filter((a) => a.creatorStakeKey === stakeKey) : list.items
  const { selectedId, select, open, clear } = useHomeSelection()

  const searchRef = useRef<HTMLInputElement>(null)
  const newRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)

  // The legacy popups (wallet, New Airdrop) still read the old dark-mode store.
  const { theme } = useTheme()
  const setDarkMode = useDarkMode((s) => s.setDarkMode)
  useEffect(() => setDarkMode(theme === 'dark'), [theme, setDarkMode])

  useEffect(() => {
    clear()
    scrollRef.current?.scrollTo({ top: 0 })
  }, [month, q, scope, clear])

  const { hasMore, loadMore, loading, loadingMore, error } = list

  // Re-observing after each page keeps loading while the end of the list is still on screen.
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel || !hasMore || loadingMore || error) return

    const observer = new IntersectionObserver((entries) => entries[0]?.isIntersecting && loadMore(), {
      root: scrollRef.current,
      rootMargin: '300px',
    })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, loadMore, loadingMore, error, items.length])

  const move = useCallback(
    (step: 1 | -1) => {
      if (!items.length) return
      const index = items.findIndex((a) => a.id === selectedId)
      const next = items[Math.min(items.length - 1, Math.max(0, index + step))]
      if (!next) return

      select(next.id)
      const row = scrollRef.current?.querySelector<HTMLElement>(`[data-airdrop-row="${CSS.escape(next.id)}"]`)
      row?.focus({ preventScroll: true })
      row?.scrollIntoView({ block: 'nearest' })
    },
    [items, selectedId, select]
  )

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector(OVERLAYS)) return

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return

      const target = e.target as HTMLElement
      if (target === searchRef.current) {
        if (e.key === 'Escape') searchRef.current?.blur()
        else if (e.key === 'ArrowDown') {
          e.preventDefault()
          move(1)
        }
        return
      }
      if (target.closest('input, textarea, select, [role="radiogroup"], [contenteditable="true"]')) return

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        move(e.key === 'ArrowDown' ? 1 : -1)
      } else if (e.key === 'Enter' && selectedId && !target.closest('button, a')) {
        e.preventDefault()
        open(selectedId)
      } else if (e.key === 'Escape') {
        clear()
      } else if (e.key.toLowerCase() === 'n' && !e.repeat) {
        e.preventDefault()
        newRef.current?.click()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [move, open, clear, selectedId])

  const filtered = !!(searchInput.trim() || scope === 'mine')
  const monthCount = month ? (months.find((m) => m.month === month)?.count ?? 0) : totalCount(months)
  // The API has no total for a search, so count what is loaded.
  const total = filtered ? `${items.length}${hasMore ? '+' : ''}` : String(monthCount)

  const body = () => {
    if (search.problem) return <p className='px-5! py-10! text-center text-muted'>{search.problem}</p>
    if (loading) return <TableSkeleton />
    if (error && !items.length)
      return (
        <div className='mx-auto! flex max-w-md flex-col items-center gap-3 px-5! py-10!'>
          <Callout tone='danger' title='Could not load airdrops'>
            {error}
          </Callout>
          <Button onClick={list.retry}>Try again</Button>
        </div>
      )
    if (!items.length && !hasMore)
      return (
        <p className='px-5! py-10! text-center text-muted'>
          {filtered ? 'No airdrops match.' : month ? `No airdrops in ${monthLabel(month)}.` : 'No airdrops yet.'}
        </p>
      )

    return (
      <>
        {items.map((a) => (
          <AirdropRow key={a.id} airdrop={a} mine={!!stakeKey && a.creatorStakeKey === stakeKey} selected={a.id === selectedId} onOpen={() => open(a.id)} />
        ))}
        {error ? (
          <div className='flex items-center justify-center gap-3 py-3! text-xs text-danger'>
            {error}
            <Button size='sm' onClick={loadMore}>
              Try again
            </Button>
          </div>
        ) : (
          hasMore && (
            <div ref={sentinelRef} className='flex h-11 items-center justify-center text-muted'>
              <Spinner />
            </div>
          )
        )}
      </>
    )
  }

  return (
    <div className='flex h-dvh flex-col bg-bg'>
      <TopBar search={searchInput} onSearch={setSearchInput} searchRef={searchRef} newRef={newRef} onAirdropFinished={() => setVersion((v) => v + 1)} />

      <div className='console flex min-h-0 flex-1'>
        <MonthNav months={months} value={month} onChange={setMonth} />

        {/* #68 adds the inspector as a sibling of <main>, driven by useHomeSelection().openId */}
        <main className='flex min-w-0 flex-1 flex-col'>
          <div className='flex flex-wrap items-center gap-3 border-b! border-line px-4! py-3! md:px-5!'>
            <h1 className='text-base! font-semibold!'>Airdrops</h1>
            <span className='font-mono text-xs text-muted'>{loading || (error && !items.length) ? '' : total}</span>
            {!!stakeKey && (
              <Segmented<Scope>
                aria-label='Whose airdrops'
                value={scope}
                onChange={setScope}
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'mine', label: 'Mine' },
                ]}
              />
            )}
            <span className='flex-1' />
            <MonthSelect months={months} value={month} onChange={setMonth} />
          </div>

          <TableHead />
          <div ref={scrollRef} className='min-h-0 flex-1 overflow-y-auto'>
            {body()}
          </div>

          <div className='flex gap-4 border-t! border-line px-5! py-2.5! text-xs text-muted max-md:hidden'>
            <KbdHint keys={['↑', '↓']}>navigate</KbdHint>
            <KbdHint keys={['↵']}>open</KbdHint>
            <KbdHint keys={['esc']}>clear</KbdHint>
            <span className='flex-1' />
            {!!items.length && (
              <span className='font-mono'>
                {items.length} of {total}
              </span>
            )}
          </div>
        </main>
      </div>
    </div>
  )
}

export const HomePage = () => (
  <MeshProvider>
    <Home />
    <ToastList />
    <Toaster />
  </MeshProvider>
)
