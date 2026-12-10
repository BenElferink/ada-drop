'use client'

import { useMemo, type FC, type ReactNode } from 'react'
import { WeldProvider, useExtensions, useWallet } from '@ada-anvil/weld/react'
import { SUPPORTED_WALLETS, type EnabledWalletApi } from '@ada-anvil/weld'

/** Wallet connection: Weld keeps the CIP-30 connection, restores the last wallet on reload (cookies) and refreshes its state. */
export const WalletProvider: FC<{ children: ReactNode }> = ({ children }) => <WeldProvider updateInterval={30_000}>{children}</WeldProvider>

export interface WalletRow {
  /** The `window.cardano.<id>` key. */
  id: string
  /** Installed: the name the wallet reports about itself. Otherwise the catalog's name. */
  name: string
  icon: string
  /** Installed only: the CIP-30 API version the wallet reports. */
  version?: string
  /** Not installed only: where to get the wallet. */
  website?: string
  installed: boolean
}

interface ExtensionLike {
  info: { key: string }
  defaultApi: { name: string; icon: string; apiVersion: string }
}

interface CatalogWallet {
  key: string
  displayName: string
  icon: string
  website?: string
}

/**
 * Install pages the catalog gets wrong. Weld's `nufiSnap` (MetaMask with the NuFi snap) points at
 * NuFi's store page; the install is MetaMask's own (#158).
 */
const WEBSITE_FIXES: Record<string, string> = {
  nufiSnap: 'https://chromewebstore.google.com/detail/metamask/nkbihfbeogaeaoehlefnkodbefgpgknn',
}

/**
 * Every supported wallet plus every CIP-30 wallet found on `window.cardano` (also those outside the catalog).
 * Installed wallets come first, then the rest, each A-Z.
 */
export const mergeWallets = (catalog: CatalogWallet[], extensions: ExtensionLike[]): WalletRow[] => {
  const installed: WalletRow[] = extensions.map(({ info, defaultApi }) => ({
    id: info.key,
    name: defaultApi.name,
    icon: defaultApi.icon,
    version: defaultApi.apiVersion,
    installed: true,
  }))
  const installedIds = new Set(installed.map((w) => w.id))
  const missing: WalletRow[] = catalog
    .filter((w) => !installedIds.has(w.key))
    .map((w) => ({ id: w.key, name: w.displayName, icon: w.icon, website: WEBSITE_FIXES[w.key] ?? w.website, installed: false }))

  const byName = (a: WalletRow, b: WalletRow) => a.name.localeCompare(b.name)
  return [...installed.sort(byName), ...missing.sort(byName)]
}

export const useWalletRows = (): WalletRow[] => {
  const all = useExtensions('allArr')
  return useMemo(() => mergeWallets(SUPPORTED_WALLETS, all), [all])
}

/** The connected wallet's key (`window.cardano.<key>`), or '' when none is connected. */
export const useConnectedWalletKey = (): string => useWallet((s) => (s.isConnected ? s.key : '')) || ''

/** The connected wallet's stake address (bech32), or '' while disconnected. */
export const useStakeKey = (): string => useWallet((s) => (s.isConnected ? s.stakeAddressBech32 : '')) || ''

/** The connected wallet's change address (bech32), or '' while disconnected. */
export const useChangeAddress = (): string => useWallet((s) => (s.isConnected ? s.changeAddressBech32 : '')) || ''

/** The connected wallet's raw CIP-30 API (for signing), or undefined while disconnected. */
export const useCip30Api = (): EnabledWalletApi | undefined => useWallet((s) => (s.isConnected ? s.handler.enabledApi : undefined))

/** The connected wallet account (`<wallet key>:<stake address>`), or '' while disconnected. */
export const useOwnerKey = (): string => useWallet((s) => (s.isConnected ? `${s.key}:${s.stakeAddressBech32}` : '')) || ''
