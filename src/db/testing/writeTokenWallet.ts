import { bech32 } from 'bech32'
import * as KeyHash from '@evolution-sdk/evolution/KeyHash'
import * as PrivateKey from '@evolution-sdk/evolution/PrivateKey'
import * as VKey from '@evolution-sdk/evolution/VKey'
import { SignData } from '@evolution-sdk/evolution/cose'
import { makeAirdropWriteToken, newAirdropId } from '@/functions/airdropWriteProof'
import type { AirdropMethodCode } from '@/@types'

// Test-only CIP-30 `signData` for the airdrop write token (#135): a real ed25519 key, signing as a
// wallet does (COSE_Sign1 over the reward address). Localhost and PGlite only; never a real wallet.

export const TEST_SITE = 'localhost:3000'

export interface TestSigner {
  /** Mainnet ('stake1…') or testnet ('stake_test1…') reward address of the key. */
  stakeKey: string
  /** Its credential, the 28-byte key hash. */
  credential: number[]
  signData: (payloadHex: string, addressHex?: string) => Promise<{ signature: string; key: string }>
}

const hex = (bytes: Uint8Array | number[]) => Buffer.from(bytes).toString('hex')

/** A deterministic signer: the private key is 32 bytes of `seed`. */
export const testSigner = (seed: number, networkId: 0 | 1 = 1): TestSigner => {
  const privateKey = PrivateKey.fromBytes(Uint8Array.from({ length: 32 }, (_, i) => (seed * 31 + i) & 0xff))
  const credential = Array.from(KeyHash.fromVKey(VKey.fromPrivateKey(privateKey)).hash)
  const rewardAddress = [0xe0 | networkId, ...credential]
  const stakeKey = bech32.encode(networkId === 1 ? 'stake' : 'stake_test', bech32.toWords(rewardAddress), 1023)
  return {
    stakeKey,
    credential,
    signData: async (payloadHex, addressHex = hex(rewardAddress)) => {
      const signed = SignData.signData(addressHex, Uint8Array.from(Buffer.from(payloadHex, 'hex')), privateKey)
      return { signature: hex(signed.signature), key: hex(signed.key) }
    },
  }
}

/** Mainnet base address paying to and staked with the signer's key credential. */
export const baseAddressOfSigner = (signer: TestSigner): string =>
  bech32.encode('addr', bech32.toWords([0x01, ...signer.credential, ...signer.credential]), 1023)

export interface TokenOptions {
  airdropId?: string
  tokenId?: string
  method?: AirdropMethodCode | null
  site?: string
  now?: number
  signData?: TestSigner['signData']
}

/**
 * A write token signed by `signer` (it covers all of the signer's airdrops), plus an airdrop to use
 * it for: `airdropId` (new by default), `tokenId` and `method`, which go in each request's body.
 */
export const writeTokenFor = async (
  signer: TestSigner,
  options: TokenOptions = {},
): Promise<{ token: string; airdropId: string; tokenId: string; method: AirdropMethodCode | null }> => {
  const token = await makeAirdropWriteToken({ site: options.site ?? TEST_SITE, creatorStakeKey: signer.stakeKey }, options.signData ?? signer.signData, options.now)
  return { token, airdropId: options.airdropId ?? newAirdropId(), tokenId: options.tokenId ?? 'lovelace', method: options.method === undefined ? 'holders' : options.method }
}
