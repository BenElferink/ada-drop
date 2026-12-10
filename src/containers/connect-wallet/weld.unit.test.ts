import { describe, expect, it } from 'vitest'
import { mergeWallets } from './weld'

const ext = (key: string, name: string) => ({ info: { key }, defaultApi: { name, icon: `data:${key}`, apiVersion: '0.1.0' } })
const cat = (key: string, displayName: string) => ({ key, displayName, icon: `https://icon/${key}`, website: `https://${key}.example` })

describe('mergeWallets', () => {
  const catalog = [cat('eternl', 'Eternl'), cat('lace', 'Lace'), cat('vespr', 'Vespr'), cat('typhon', 'Typhon')]

  it('lists installed wallets first, then the rest, each A-Z', () => {
    const rows = mergeWallets(catalog, [ext('lace', 'Lace'), ext('eternl', 'Eternl')])
    expect(rows.map((r) => [r.id, r.installed])).toEqual([
      ['eternl', true],
      ['lace', true],
      ['typhon', false],
      ['vespr', false],
    ])
  })

  it('shows installed wallets with the name, icon and version they report, and no install link', () => {
    const [row] = mergeWallets(catalog, [ext('eternl', 'Eternl Wallet')])
    expect(row).toEqual({ id: 'eternl', name: 'Eternl Wallet', icon: 'data:eternl', version: '0.1.0', installed: true })
  })

  it('shows missing wallets with the catalog icon and website to install from', () => {
    const rows = mergeWallets(catalog, [ext('eternl', 'Eternl')])
    expect(rows.find((r) => r.id === 'vespr')).toEqual({
      id: 'vespr',
      name: 'Vespr',
      icon: 'https://icon/vespr',
      website: 'https://vespr.example',
      installed: false,
    })
  })

  it('lists a window.cardano wallet outside the catalog as installed', () => {
    const rows = mergeWallets(catalog, [ext('mystery', 'Mystery')])
    expect(rows[0]).toMatchObject({ id: 'mystery', installed: true })
    expect(rows).toHaveLength(5)
  })

  it('lists the whole catalog as not installed when nothing is installed', () => {
    const rows = mergeWallets(catalog, [])
    expect(rows).toHaveLength(4)
    expect(rows.every((r) => !r.installed)).toBe(true)
  })

  it("sends MetaMask (Weld's nufiSnap) to MetaMask's store page, not NuFi's (#158)", () => {
    const rows = mergeWallets([{ ...cat('nufiSnap', 'MetaMask'), website: 'https://chrome.google.com/webstore/detail/nufi/x' }], [])
    expect(rows[0].website).toBe('https://chromewebstore.google.com/detail/metamask/nkbihfbeogaeaoehlefnkodbefgpgknn')
  })
})
