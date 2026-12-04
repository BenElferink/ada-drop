import { create } from 'zustand'

interface WalletDrawerStore {
  isOpen: boolean
  open: () => void
  close: () => void
  /** The wallet being connected, '' when none: drives the spinners. */
  pendingWalletId: string
  setPendingWalletId: (walletId: string) => void
}

/** Open / close the wallet drawer from anywhere. Needs one <ConnectWallet /> mounted. */
export const useWalletDrawer = create<WalletDrawerStore>((set) => ({
  isOpen: false,
  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false }),
  pendingWalletId: '',
  setPendingWalletId: (pendingWalletId) => set({ pendingWalletId }),
}))
