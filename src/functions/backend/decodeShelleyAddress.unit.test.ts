import { describe, expect, it } from 'vitest'
import { decodeShelleyAddress } from './decodeShelleyAddress'

// CIP-19 test vectors; expected values cross-checked with cardano-serialization-lib
const KEY_STAKE = 'stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw'
const SCRIPT_STAKE = 'stake178phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gtcccycj5'

describe('decodeShelleyAddress', () => {
  it.each([
    ['type 0 key/key', 'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x', KEY_STAKE, false],
    ['type 1 script/key', 'addr1z8phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gten0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgs9yc0hh', KEY_STAKE, true],
    ['type 2 key/script', 'addr1yx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerkr0vd4msrxnuwnccdxlhdjar77j6lg0wypcc9uar5d2shs2z78ve', SCRIPT_STAKE, false],
    ['type 3 script/script', 'addr1x8phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gt7r0vd4msrxnuwnccdxlhdjar77j6lg0wypcc9uar5d2shskhj42g', SCRIPT_STAKE, true],
    ['type 6 enterprise key', 'addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl8', '', false],
    ['type 7 enterprise script', 'addr1w8phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gtcyjy7wx', '', true],
    [
      'testnet base',
      'addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgs68faae',
      'stake_test1uqehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gssrtvn',
      false,
    ],
  ])('%s', (_label, address, stakeAddress, isScript) => {
    expect(decodeShelleyAddress(address)).toEqual({ stakeAddress, isScript })
  })

  it.each([
    ['pointer address (needs chain lookup)', 'addr1gx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer5pnz75xxcrzqf96k'],
    ['reward address', KEY_STAKE],
    ['Byron address', 'Ae2tdPwUPEZFRbyhz3cpfC2CumGzNkFBN2L42rcUc2yjQpEkxDbkPodpMAi'],
    ['bad checksum', 'addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl9'],
    ['empty', ''],
  ])('returns null for %s', (_label, address) => {
    expect(decodeShelleyAddress(address)).toBeNull()
  })
})
