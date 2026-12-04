import { describe, expect, it } from 'vitest'
import { bech32 } from 'bech32'
import { normalizeDrepId } from './normalizeDrepId'

// A mainnet DRep in each form the chain API answers with the same delegators (checked 2026-12-04)
const KEY_CIP129 = 'drep1y24tjwhn6e436jcsz839r48qslrmtyz6ahxthhr99h7jglq56vmey'
const KEY_LEGACY = 'drep142un4u7kdvw5kyq3ufgafcy8c76eqkhdejaacefdl5j8ctnwxzy'
const KEY_HEX = '22aab93af3d66b1d4b1011e251d4e087c7b5905aedccbbdc652dfd247c'
// A script DRep, CIP-129 and CIP-105
const SCRIPT_CIP129 = 'drep1yvqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtamcdjnhva'
const SCRIPT_LEGACY = 'drep_script1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqzlw7sgt2y2'

const ok = (drepId: string) => ({ ok: true, drepId })
const rejected = (input: string) => {
  const r = normalizeDrepId(input)
  expect(r.ok).toBe(false)
  return r.ok ? '' : r.error
}

describe('normalizeDrepId', () => {
  it('keeps a CIP-129 key or script ID as it is', () => {
    expect(normalizeDrepId(KEY_CIP129)).toEqual(ok(KEY_CIP129))
    expect(normalizeDrepId(SCRIPT_CIP129)).toEqual(ok(SCRIPT_CIP129))
  })

  it('turns the legacy CIP-105 forms into CIP-129', () => {
    expect(normalizeDrepId(KEY_LEGACY)).toEqual(ok(KEY_CIP129))
    expect(normalizeDrepId(SCRIPT_LEGACY)).toEqual(ok(SCRIPT_CIP129))
  })

  it('turns CIP-129 hex (either case) into the bech32 ID', () => {
    expect(normalizeDrepId(KEY_HEX)).toEqual(ok(KEY_CIP129))
    expect(normalizeDrepId(KEY_HEX.toUpperCase())).toEqual(ok(KEY_CIP129))
  })

  it('ignores surrounding spaces and upper case bech32', () => {
    expect(normalizeDrepId(`  ${KEY_CIP129}\n`)).toEqual(ok(KEY_CIP129))
    expect(normalizeDrepId(KEY_LEGACY.toUpperCase())).toEqual(ok(KEY_CIP129))
  })

  it('rejects a bare 28-byte hash: it could be a key or a script', () => {
    expect(rejected(KEY_HEX.slice(2))).toMatch(/key or a script/)
  })

  it('rejects the special voting options', () => {
    expect(rejected('drep_always_abstain')).toMatch(/not DReps/)
    expect(rejected('drep_always_no_confidence')).toMatch(/not DReps/)
  })

  it('rejects a DRep public key with a pointer to the drep1 ID', () => {
    const vk = bech32.encode('drep_vk', bech32.toWords(new Uint8Array(32).fill(7)), 1023)
    expect(rejected(vk)).toMatch(/public key/)
  })

  it('rejects other CIP-129 headers, wrong lengths, bad checksums and other IDs', () => {
    const withHeader = (header: number) => bech32.encode('drep', bech32.toWords([header, ...new Uint8Array(28)]), 1023)
    expect(normalizeDrepId(withHeader(0x22)).ok).toBe(true)
    expect(rejected(withHeader(0x02))).toMatch(/Not a DRep ID/) // committee cold key header
    expect(rejected(withHeader(0x12))).toMatch(/Not a DRep ID/) // committee hot key header
    expect(rejected(bech32.encode('drep', bech32.toWords(new Uint8Array(20)), 1023))).toMatch(/Not a DRep ID/)
    expect(rejected(bech32.encode('drep_script', bech32.toWords(new Uint8Array(29)), 1023))).toMatch(/Not a DRep ID/)
    expect(rejected(KEY_CIP129.slice(0, -1) + (KEY_CIP129.endsWith('y') ? 'q' : 'y'))).toMatch(/Not a DRep ID/)
    expect(rejected('pool1z5uqdk7dzdxaae5633fqfcu2eqzy3a3rgtuvy087fdld7yws0xt')).toMatch(/Not a DRep ID/)
    expect(rejected('stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw')).toMatch(/Not a DRep ID/)
    expect(rejected('22aab9')).toMatch(/Not a DRep ID/)
    expect(rejected('')).toMatch(/Not a DRep ID/)
  })
})
