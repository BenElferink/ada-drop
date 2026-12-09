'use client'

import { useMemo, type FC, type ReactNode } from 'react'
import { WeldProvider, useExtensions, useWallet } from '@ada-anvil/weld/react'
import type { EnabledWalletApi } from '@ada-anvil/weld'
import { BrowserWallet } from '@meshsdk/core'

/** Wallet connection: Weld keeps the CIP-30 connection, restores the last wallet on reload (cookies) and refreshes its state. */
export const WalletProvider: FC<{ children: ReactNode }> = ({ children }) => <WeldProvider updateInterval={30_000}>{children}</WeldProvider>

export interface InstalledWallet {
  /** The `window.cardano.<id>` key. */
  id: string
  /** The name the wallet reports about itself. */
  name: string
  icon: string
  /** The CIP-30 API version the wallet reports. */
  version: string
}

interface ExtensionLike {
  info: { key: string }
  defaultApi: { name: string; icon: string; apiVersion: string }
}

/** Every CIP-30 wallet found on `window.cardano`, as the drawer lists it. */
export const toInstalledWallets = (extensions: ExtensionLike[]): InstalledWallet[] =>
  extensions.map(({ info, defaultApi }) => ({ id: info.key, name: defaultApi.name, icon: defaultApi.icon, version: defaultApi.apiVersion }))

export const useInstalledWallets = (): InstalledWallet[] => {
  const all = useExtensions('allArr')
  return useMemo(() => toInstalledWallets(all), [all])
}

/** The connected wallet's key (`window.cardano.<key>`), or '' when none is connected. */
export const useConnectedWalletKey = (): string => useWallet((s) => (s.isConnected ? s.key : '')) || ''

/** The connected wallet's stake address (bech32), or '' while disconnected. */
export const useStakeKey = (): string => useWallet((s) => (s.isConnected ? s.stakeAddressBech32 : '')) || ''

/** The connected wallet's change address (bech32), or '' while disconnected. */
export const useChangeAddress = (): string => useWallet((s) => (s.isConnected ? s.changeAddressBech32 : '')) || ''

/** The connected wallet's raw CIP-30 API (for signing), or undefined while disconnected. */
export const useCip30Api = (): EnabledWalletApi | undefined => useWallet((s) => (s.isConnected ? s.handler.enabledApi : undefined))

/**
 * A Mesh `BrowserWallet` on the wallet Weld connected. The wallet is already enabled for this site,
 * so extensions answer without a second prompt. Only the Mesh payout builder needs this (until #146).
 */
export const getMeshWallet = (walletKey: string): Promise<BrowserWallet> => BrowserWallet.enable(walletKey)
