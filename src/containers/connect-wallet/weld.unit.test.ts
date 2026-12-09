import { describe, expect, it } from 'vitest'
import { toInstalledWallets } from './weld'

describe('toInstalledWallets', () => {
  it('lists each wallet by its window.cardano key with the name, icon and version it reports', () => {
    expect(
      toInstalledWallets([
        { info: { key: 'eternl' }, defaultApi: { name: 'Eternl', icon: 'data:eternl', apiVersion: '0.1.0' } },
        { info: { key: 'nufiSnap' }, defaultApi: { name: 'MetaMask NuFi Snap', icon: 'data:nufi', apiVersion: '1.0.0' } },
      ])
    ).toEqual([
      { id: 'eternl', name: 'Eternl', icon: 'data:eternl', version: '0.1.0' },
      { id: 'nufiSnap', name: 'MetaMask NuFi Snap', icon: 'data:nufi', version: '1.0.0' },
    ])
  })

  it('returns an empty list when no wallet is installed', () => {
    expect(toInstalledWallets([])).toEqual([])
  })
})
