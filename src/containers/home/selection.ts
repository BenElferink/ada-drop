import { create } from 'zustand'

interface HomeSelection {
  /** Highlighted row (↑ ↓). */
  selectedId: string
  /** Airdrop opened with ↵ or a click: the inspector (#68) renders from this. */
  openId: string
  /** Tx the inspector's wallets are filtered to; '' for all of them. */
  tx: string
  select: (id: string) => void
  open: (id: string, tx?: string) => void
  setTx: (tx: string) => void
  /** Closes the inspector; the row stays highlighted. */
  close: () => void
  clear: () => void
}

export const useHomeSelection = create<HomeSelection>((set) => ({
  selectedId: '',
  openId: '',
  tx: '',
  select: (selectedId) => set((s) => ({ selectedId, openId: s.openId ? selectedId : '', tx: selectedId === s.openId ? s.tx : '' })),
  open: (id, tx) => set((s) => ({ selectedId: id, openId: id, tx: tx ?? (id === s.openId ? s.tx : '') })),
  setTx: (tx) => set({ tx }),
  close: () => set({ openId: '', tx: '' }),
  clear: () => set({ selectedId: '', openId: '', tx: '' }),
}))
