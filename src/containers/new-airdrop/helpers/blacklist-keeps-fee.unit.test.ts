// A creator's wallet blacklist can never stop the service fee. Blacklisting the service wallet's
// stake key removes only its airdrop share; the fee is still planned to WALLETS.ADDRESSES.DEV,
// exactly once. Not blacklisted, that wallet gets both its share and the fee (#155's rule).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiRequestError } from '@/functions/getWithRetry'
import * as Address from '@evolution-sdk/evolution/Address'
import * as Assets from '@evolution-sdk/evolution/Assets'
import * as Transaction from '@evolution-sdk/evolution/Transaction'
import type { AirdropSettings, Delegator, PayoutRecipient, StakeKey } from '@/@types'

const api = vi.hoisted(() => ({
  policy: { getData: vi.fn(), getHolders: vi.fn() },
  token: { getData: vi.fn(), getOwners: vi.fn() },
  wallet: { getData: vi.fn() },
  stakePool: { getDelegators: vi.fn() },
  drep: { getDelegators: vi.fn() },
}))
vi.mock('@/utils/api', () => ({ default: api }))
vi.mock('@/utils/cswap', () => ({ default: { getFarmers: vi.fn() } }))

import { runSnapshot } from './run-snapshot'
import { INIT_AIRDROP_SETTINGS, INIT_POLICY_SETTINGS, POLICY_SCAN_UNAVAILABLE, WALLETS } from '@/constants'
import { AirdropMethodType } from '@/@types'
import { decodeShelleyAddress } from '@/functions/backend/decodeShelleyAddress'
import { planPayout } from '@/functions/payout/planPayout'
import { MAINNET_PROTOCOL_PARAMS as PP } from '@/functions/payout/fixtures/mainnetProtocolParams'
import { ada, baseAddress, makeKey, rng, utxo } from '@/functions/payout/fixtures/plannerWallets'

const DEV_STAKE = WALLETS.STAKE_KEYS.DEV as StakeKey
const DEV_ADDRESS = WALLETS.ADDRESSES.DEV
/** The fee as the payout step passes it (run-payout.tsx `devFeeParams`). */
const DEV_FEE = { address: DEV_ADDRESS, stakeKey: DEV_STAKE, lovelace: 5_000_000 }

const r = rng(2026_12_10)
const OTHERS = Array.from({ length: 4 }, () => {
  const k = makeKey(r)
  const address = baseAddress(k)
  return { address, stakeKey: decodeShelleyAddress(address)!.stakeAddress as StakeKey }
})
/** Every wallet a snapshot finds: the service wallet and four others, each with the same weight. */
const WALLETS_FOUND = [{ address: DEV_ADDRESS, stakeKey: DEV_STAKE }, ...OTHERS]
const addressOf = (stakeKey: string) => WALLETS_FOUND.find((w) => w.stakeKey === stakeKey)!.address

const POLICY = 'ab'.repeat(28)
const NFTS = WALLETS_FOUND.map((_, i) => POLICY + Buffer.from(`Nft${i}`).toString('hex'))
const POOL = 'pool1blacklistkeepsfee'
const DREP = 'drep1y24tjwhn6e436jcsz839r48qslrmtyz6ahxthhr99h7jglq56vmey'
const delegators: Delegator[] = WALLETS_FOUND.map(({ stakeKey }) => ({ stakeKey, delegatedLovelaces: 100_000_000 }))

beforeEach(() => {
  Object.values(api).forEach((group) => Object.values(group).forEach((fn) => fn.mockReset()))
  api.wallet.getData.mockImplementation(async (stakeKey: string) => ({ stakeKey, addresses: [{ address: addressOf(stakeKey), isScript: false }] }))
  api.stakePool.getDelegators.mockImplementation(async (poolId: string, { page }: { page: number }) => ({ poolId, page, delegators: page === 1 ? delegators : [] }))
  api.drep.getDelegators.mockImplementation(async (drepId: string, { page }: { page: number }) => ({ drepId, page, delegators: page === 1 ? delegators : [] }))
})

/** Holders, one policy scan: one NFT per wallet, every wallet on one page. */
const scanApi = () =>
  api.policy.getHolders.mockImplementation(async (policyId: string) => ({
    policyId,
    tokenCount: NFTS.length,
    fungibleTokenCount: 0,
    holderCount: WALLETS_FOUND.length,
    excluded: [],
    holders: WALLETS_FOUND.map(({ stakeKey, address }) => ({ stakeKey, address, nfts: 1, fungibleAmount: 0 })),
  }))

/** Holders, token by token (no scan available): the same NFTs, one owner each. */
const perTokenApi = () => {
  api.policy.getHolders.mockRejectedValue(new ApiRequestError(POLICY_SCAN_UNAVAILABLE, 501, false))
  const amount = { onChain: 1, decimals: 0, display: 1 }
  api.policy.getData.mockResolvedValue({ policyId: POLICY, tokens: NFTS.map((tokenId) => ({ tokenId, isFungible: false, tokenAmount: amount })) })
  api.token.getData.mockImplementation(async (tokenId: string) => ({ tokenId, tokenAmount: amount }))
  api.token.getOwners.mockImplementation(async (tokenId: string, { page }: { page: number }) => {
    const w = WALLETS_FOUND[NFTS.indexOf(tokenId)]
    return { tokenId, page, owners: page === 1 ? [{ quantity: 1, stakeKey: w.stakeKey, addresses: [{ address: w.address, isScript: false }] }] : [] }
  })
}

const base = (): AirdropSettings => ({
  ...structuredClone(INIT_AIRDROP_SETTINGS),
  tokenId: 'lovelace',
  tokenAmount: { onChain: 1_000_000_000, display: 1000, decimals: 6 },
})

const METHODS: [string, () => void, Partial<AirdropSettings>][] = [
  ['Holders, policy scan', scanApi, { airdropMethod: AirdropMethodType.Holders, policies: [{ ...structuredClone(INIT_POLICY_SETTINGS), policyId: POLICY }] }],
  ['Holders, token by token', perTokenApi, { airdropMethod: AirdropMethodType.Holders, policies: [{ ...structuredClone(INIT_POLICY_SETTINGS), policyId: POLICY }] }],
  ['Stake Pool Delegators', () => {}, { airdropMethod: AirdropMethodType.PoolDelegators, stakePools: [POOL] }],
  ['DRep Delegators', () => {}, { airdropMethod: AirdropMethodType.DrepDelegators, dreps: [DREP] }],
]

const snapshot = (arrange: () => void, over: Partial<AirdropSettings>, blacklistWallets: StakeKey[]) => {
  arrange()
  return runSnapshot('' as StakeKey, { ...base(), ...over, blacklistWallets }, () => {})
}

/** The payout step's plan for a snapshot: a funded mainnet wallet, the fee passed as `devFee`. */
const plan = (recipients: PayoutRecipient[]) => {
  const payer = baseAddress(makeKey(rng(7)))
  return planPayout({
    utxos: [utxo(rng(8), payer, ada(5_000))],
    changeAddress: payer,
    protocolParams: PP,
    recipients,
    tokenUnit: 'lovelace',
    devFee: DEV_FEE,
  })
}

/** Lovelace of every output, across the whole chain, that pays the service wallet's address. */
const outputsToDev = (p: ReturnType<typeof plan>) =>
  p.txs.flatMap((tx) =>
    Transaction.fromCBORHex(tx.cbor)
      .body.outputs.filter((o) => Address.toBech32(o.address) === DEV_ADDRESS)
      .map((o) => Assets.lovelaceOf(o.assets)),
  )

describe('the blacklist never removes the service fee', () => {
  it('the service address is the service stake key', () => {
    expect(decodeShelleyAddress(DEV_ADDRESS)?.stakeAddress).toBe(DEV_STAKE)
  })

  describe.each(METHODS)('%s', (_label, arrange, over) => {
    it('blacklisted: the snapshot drops its share and the plan still pays the fee, once', async () => {
      const recipients = await snapshot(arrange, over, [DEV_STAKE])
      expect(recipients.map((r) => r.stakeKey).sort()).toEqual(OTHERS.map((w) => w.stakeKey).sort())
      expect(recipients.every((r) => r.payout > 0)).toBe(true)

      const p = plan(recipients)
      const feeTxs = p.txs.filter((tx) => tx.devFee)
      expect(feeTxs).toHaveLength(1)
      expect(feeTxs[0].devFee).toEqual({ address: DEV_ADDRESS, lovelace: BigInt(DEV_FEE.lovelace), outputIndex: 0 })
      expect(p.totals.devFeeLovelace).toBe(BigInt(DEV_FEE.lovelace))
      expect(p.txs.flatMap((tx) => tx.recipients).filter((x) => x.stakeKey === DEV_STAKE || x.address === DEV_ADDRESS)).toEqual([])
      expect(p.skipped).toEqual([])
      // on chain: one output to the service address, the fee, and no airdrop share
      expect(outputsToDev(p)).toEqual([BigInt(DEV_FEE.lovelace)])
    })

    it('not blacklisted: it gets its share and the fee, each once', async () => {
      const recipients = await snapshot(arrange, over, [])
      const share = recipients.find((x) => x.stakeKey === DEV_STAKE)
      expect(share).toBeDefined()
      expect(recipients).toHaveLength(WALLETS_FOUND.length)

      const p = plan(recipients)
      expect(p.txs.filter((tx) => tx.devFee)).toHaveLength(1)
      expect(p.txs.flatMap((tx) => tx.recipients).filter((x) => x.stakeKey === DEV_STAKE).map((x) => x.quantity)).toEqual([BigInt(share!.payout)])
      expect(outputsToDev(p).sort()).toEqual([BigInt(DEV_FEE.lovelace), BigInt(share!.payout)].sort())
    })
  })
})
