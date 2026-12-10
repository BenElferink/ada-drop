import { create } from 'zustand'

interface WalletDrawerStore {
  isOpen: boolean
  open: () => void
  close: () => void
  /** The wallet being connected (and signing its proof), '' when none: drives the spinners. */
  pendingWalletId: string
  setPendingWalletId: (walletId: string) => void
  /** Why the wallet was disconnected or must connect again (#135), shown in the drawer. */
  notice: string | null
  setNotice: (notice: string | null) => void
  /** Bumped to make the drawer check the connected wallet's proof again. */
  recheck: number
  /** The connected wallet must connect (and sign) again: disconnects it and opens the drawer. */
  requestReconnect: (notice: string) => void
}

/** Open / close the wallet drawer from anywhere. Needs one <ConnectWallet /> mounted. */
export const useWalletDrawer = create<WalletDrawerStore>((set) => ({
  isOpen: false,
  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false }),
  pendingWalletId: '',
  setPendingWalletId: (pendingWalletId) => set({ pendingWalletId }),
  notice: null,
  setNotice: (notice) => set({ notice }),
  recheck: 0,
  requestReconnect: (notice) => set((s) => ({ notice, recheck: s.recheck + 1, isOpen: true })),
}))
