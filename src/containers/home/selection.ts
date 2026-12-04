import { create } from 'zustand'

interface HomeSelection {
  /** Highlighted row (↑ ↓). */
  selectedId: string
  /** Airdrop opened with ↵ or a click: the inspector (#68) renders from this. */
  openId: string
  select: (id: string) => void
  open: (id: string) => void
  clear: () => void
}

export const useHomeSelection = create<HomeSelection>((set) => ({
  selectedId: '',
  openId: '',
  select: (selectedId) => set((s) => ({ selectedId, openId: s.openId ? selectedId : '' })),
  open: (id) => set({ selectedId: id, openId: id }),
  clear: () => set({ selectedId: '', openId: '' }),
}))
