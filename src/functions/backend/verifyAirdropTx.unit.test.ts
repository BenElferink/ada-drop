import { describe, expect, it } from 'vitest'
import { bech32 } from 'bech32'
import { WALLETS } from '@/constants'
import { baseAddressOf, enterpriseAddressOf, lovelace, payoutTx, stakeKeyOf, token, TOKEN } from '@/db/testing/chainFixtures'
import type { ChainTx } from './chainTx'
import { decodeShelleyAddress } from './decodeShelleyAddress'
import recorded from './fixtures/preprod-payout-txs.json'
import { verifyAirdropTx } from './verifyAirdropTx'

// Real transactions recorded on Cardano preprod: one batched 1.5 ADA payout in two txs from the
// test wallet (the creator) to three other accounts, and the tx that swept the funds back.
const preprod = recorded as unknown as Record<'payout1' | 'payout2' | 'sweep', ChainTx>

// The same txs with every address moved to mainnet (header network id 1), since only mainnet txs
// are accepted (#135). Credentials and amounts are unchanged.
const mainnetAddress = (address: string) => {
  const bytes = bech32.fromWords(bech32.decode(address, 1023).words)
  return bech32.encode('addr', bech32.toWords([(bytes[0] & 0xf0) | 1, ...bytes.slice(1)]), 1023)
}
const onMainnet = (tx: ChainTx): ChainTx => ({
  ...tx,
  inputs: tx.inputs.map((u) => ({ ...u, address: mainnetAddress(u.address) })),
  outputs: tx.outputs.map((u) => ({ ...u, address: mainnetAddress(u.address) })),
})
const payout1 = onMainnet(preprod.payout1)
const payout2 = onMainnet(preprod.payout2)
const sweep = onMainnet(preprod.sweep)

const stakeOf = (address: string) => decodeShelleyAddress(address)!.stakeAddress
const CREATOR = stakeOf(payout1.inputs[0].address)
const paidIn = (tx: ChainTx) =>
  tx.outputs.map((o) => stakeOf(o.address)).filter((s) => s !== CREATOR)
const [R1, R2] = paidIn(payout1)
const [R3] = paidIn(payout2)

const verify = (
  tx: ChainTx,
  recipients: { stakeKey: string; qty: string }[],
  tokenId = 'lovelace',
  creatorStakeKey = CREATOR,
  unclaimedAllowed: string[] = [],
) => verifyAirdropTx({ tx, tokenId, creatorStakeKey, recipients, unclaimedAllowed })

describe('verifyAirdropTx on recorded preprod txs, moved to mainnet', () => {
  it('fixtures are what the tests assume', () => {
    expect(new Set([CREATOR, R1, R2, R3]).size).toBe(4)
    expect(CREATOR.startsWith('stake1')).toBe(true)
  })

  it('accepts a claim matching the outputs', () => {
    expect(verify(payout1, [{ stakeKey: R1, qty: '1500000' }, { stakeKey: R2, qty: '1500000' }])).toEqual({ ok: true, totalQty: '3000000' })
    expect(verify(payout2, [{ stakeKey: R3, qty: '1500000' }])).toEqual({ ok: true, totalQty: '1500000' })
  })

  it('rejects a claim that leaves out a recipient the tx pays', () => {
    expect(verify(payout1, [{ stakeKey: R2, qty: '1500000' }])).toMatchObject({ ok: false, reason: `Claim leaves out ${R1}, which the transaction pays` })
  })

  it('rejects a wrong quantity', () => {
    expect(verify(payout1, [{ stakeKey: R1, qty: '1500001' }])).toMatchObject({ ok: false })
    expect(verify(payout1, [{ stakeKey: R1, qty: '1500000' }, { stakeKey: R2, qty: '1499999' }])).toMatchObject({ ok: false })
  })

  it('rejects the wrong token (an ADA payout claimed as a token airdrop)', () => {
    expect(verify(payout1, [{ stakeKey: R1, qty: '1500000' }], TOKEN)).toMatchObject({ ok: false, reason: expect.stringContaining("don't pay exactly") })
  })

  it('rejects a recipient the tx did not pay', () => {
    expect(verify(payout2, [{ stakeKey: R1, qty: '1500000' }])).toMatchObject({ ok: false })
  })

  it('rejects the wrong sender', () => {
    expect(verify(payout1, [{ stakeKey: R1, qty: '1500000' }, { stakeKey: R2, qty: '1500000' }], 'lovelace', R3)).toMatchObject({
      ok: false,
      reason: "Transaction was not paid from the airdrop creator's wallet",
    })
    // The sweep was paid from the recipients' accounts, not the creator's.
    expect(verify(sweep, [{ stakeKey: CREATOR, qty: sweep.outputs[0].amount[0].quantity }])).toMatchObject({ ok: false })
  })

  it("rejects claiming the creator's change as a payout", () => {
    const change = payout1.outputs.find((o) => stakeOf(o.address) === CREATOR)!.amount[0].quantity
    const all = [{ stakeKey: R1, qty: '1500000' }, { stakeKey: R2, qty: '1500000' }]
    expect(verify(payout1, [...all, { stakeKey: CREATOR, qty: change }])).toMatchObject({ ok: false, reason: 'The creator cannot be claimed as a recipient' })
  })

  it('lets an allowed stake key (the service fee) go unclaimed, and only that one', () => {
    expect(verify(payout1, [{ stakeKey: R2, qty: '1500000' }], 'lovelace', CREATOR, [R1])).toEqual({ ok: true, totalQty: '1500000' })
    expect(verify(payout1, [{ stakeKey: R2, qty: '1500000' }], 'lovelace', CREATOR, [R3])).toMatchObject({ ok: false })
  })
})

describe('verifyAirdropTx refuses testnet txs (#135)', () => {
  it('rejects the recorded preprod txs as they are', () => {
    const creator = decodeShelleyAddress(preprod.payout1.inputs[0].address)!.stakeAddress
    const recipients = preprod.payout1.outputs
      .map((o) => decodeShelleyAddress(o.address)!.stakeAddress)
      .filter((s) => s !== creator)
      .map((stakeKey) => ({ stakeKey, qty: '1500000' }))
    expect(verify(preprod.payout1, recipients, 'lovelace', creator)).toEqual({ ok: false, reason: 'Transaction is not a mainnet transaction' })
  })

  it('rejects a mainnet-looking claim with a single testnet input or output', () => {
    const tx = payoutTx('t', 1, TOKEN, [{ stake: 11, qty: '5' }])
    const testnetOutput = { ...tx, outputs: [...tx.outputs, { address: preprod.payout1.outputs[0].address, amount: [lovelace(1_000_000)] }] }
    const testnetInput = { ...tx, inputs: [...tx.inputs, { address: preprod.payout1.inputs[0].address, amount: [lovelace(1)] }] }
    const byron = { ...tx, outputs: [...tx.outputs, { address: 'Ae2tdPwUPEZ4YjgvykNpoFeYUxoyhNj2kg8KfKWN2FizsSpLUPv68MpTVDo', amount: [lovelace(1_000_000)] }] }
    for (const bad of [testnetOutput, testnetInput, byron]) {
      expect(verify(bad, [{ stakeKey: stakeKeyOf(11), qty: '5' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false, reason: 'Transaction is not a mainnet transaction' })
    }
  })
})

describe('verifyAirdropTx amounts per recipient (#135)', () => {
  const A = stakeKeyOf(11)
  const DEV = WALLETS['STAKE_KEYS']['DEV']
  const devOutput = (qty: number) => ({ address: WALLETS['ADDRESSES']['DEV'], amount: [lovelace(qty)] })

  it('needs the outputs to a recipient to sum to the claim, not just one of them', () => {
    const tx = payoutTx('t', 1, TOKEN, [{ stake: 11, qty: '100' }])
    tx.outputs.push({ address: baseAddressOf(11, 211), amount: [lovelace(1_200_000), token('900')] })
    expect(verify(tx, [{ stakeKey: A, qty: '100' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false })
    expect(verify(tx, [{ stakeKey: A, qty: '900' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false })
    expect(verify(tx, [{ stakeKey: A, qty: '1000' }], TOKEN, stakeKeyOf(1))).toEqual({ ok: true, totalQty: '1000' })
  })

  it('accepts the fee wallet as a claimed recipient next to its fee output (ADA airdrop)', () => {
    const tx = payoutTx('t', 1, 'lovelace', [{ stake: 11, qty: 1_500_000 }])
    tx.outputs.unshift(devOutput(2_000_000)) // the fee, TX 0 output 0
    tx.outputs.push(devOutput(1_500_000)) // its payout as a recipient
    const claim = [{ stakeKey: A, qty: '1500000' }, { stakeKey: DEV, qty: '1500000' }]
    expect(verify(tx, claim, 'lovelace', stakeKeyOf(1), [DEV])).toEqual({ ok: true, totalQty: '3000000' })
    // its claim must still match one output exactly
    expect(verify(tx, [{ stakeKey: A, qty: '1500000' }, { stakeKey: DEV, qty: '1600000' }], 'lovelace', stakeKeyOf(1), [DEV])).toMatchObject({ ok: false })
    // a later TX pays it without a fee
    const later = payoutTx('u', 1, 'lovelace', [{ stake: 11, qty: 1_500_000 }])
    later.outputs.push(devOutput(1_500_000))
    expect(verify(later, claim, 'lovelace', stakeKeyOf(1), [DEV])).toEqual({ ok: true, totalQty: '3000000' })
    // the fee alone, unclaimed
    const feeOnly = payoutTx('v', 1, 'lovelace', [{ stake: 11, qty: 1_500_000 }])
    feeOnly.outputs.unshift(devOutput(2_000_000))
    expect(verify(feeOnly, [{ stakeKey: A, qty: '1500000' }], 'lovelace', stakeKeyOf(1), [DEV])).toEqual({ ok: true, totalQty: '1500000' })
  })

  it('accepts the fee wallet as a claimed recipient of a token airdrop, where the fee carries no token', () => {
    const tx = payoutTx('t', 1, TOKEN, [{ stake: 11, qty: '100' }])
    tx.outputs.unshift(devOutput(2_000_000))
    tx.outputs.push({ address: WALLETS['ADDRESSES']['DEV'], amount: [lovelace(1_200_000), token('40')] })
    expect(verify(tx, [{ stakeKey: A, qty: '100' }, { stakeKey: DEV, qty: '40' }], TOKEN, stakeKeyOf(1))).toEqual({ ok: true, totalQty: '140' })
    // unclaimed tokens to it are refused: the route allows unclaimed fee outputs on ADA airdrops only
    expect(verify(tx, [{ stakeKey: A, qty: '100' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false })
  })
})

describe('verifyAirdropTx rules', () => {
  const A = stakeKeyOf(11)
  const B = stakeKeyOf(12)

  it('checks token quantities, ignoring the min-ADA that travels with them', () => {
    const tx = payoutTx('t', 1, TOKEN, [{ stake: 11, qty: '500' }])
    expect(verify(tx, [{ stakeKey: A, qty: '500' }], TOKEN, stakeKeyOf(1))).toEqual({ ok: true, totalQty: '500' })
    expect(verify(tx, [{ stakeKey: A, qty: '1200000' }], 'lovelace', stakeKeyOf(1))).toMatchObject({ ok: true }) // its ADA, if the airdrop were ADA
  })

  it('ignores outputs without the token (a service fee paid in ADA on a token airdrop)', () => {
    const tx = payoutTx('t', 1, TOKEN, [{ stake: 11, qty: '500' }])
    tx.outputs.push({ address: baseAddressOf(99), amount: [lovelace(2_500_000)] })
    expect(verify(tx, [{ stakeKey: A, qty: '500' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: true })
    expect(verify(tx, [{ stakeKey: A, qty: '500' }], 'lovelace', stakeKeyOf(1))).toMatchObject({ ok: false }) // on an ADA airdrop it must be allowed
    expect(verify(tx, [{ stakeKey: A, qty: '1200000' }], 'lovelace', stakeKeyOf(1), [stakeKeyOf(99)])).toMatchObject({ ok: true })
  })

  it('keeps quantities beyond 2^53 exact', () => {
    const big = '98765432109876543210987654321'
    const tx = payoutTx('t', 1, TOKEN, [{ stake: 11, qty: big }])
    expect(verify(tx, [{ stakeKey: A, qty: big }], TOKEN, stakeKeyOf(1))).toEqual({ ok: true, totalQty: big })
    expect(verify(tx, [{ stakeKey: A, qty: '98765432109876543210987654320' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false })
  })

  it('sums a token split over several assets entries of one output', () => {
    const tx: ChainTx = {
      txHash: 't',
      inputs: [{ address: baseAddressOf(1), amount: [lovelace(9_000_000)] }],
      outputs: [{ address: baseAddressOf(11), amount: [lovelace(1_200_000), token('2'), token('3')] }],
    }
    expect(verify(tx, [{ stakeKey: A, qty: '5' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: true })
  })

  it('rejects if any input is not the creator\'s, including enterprise addresses', () => {
    const tx = payoutTx('t', 1, TOKEN, [{ stake: 11, qty: '5' }])
    const mixed = { ...tx, inputs: [...tx.inputs, { address: baseAddressOf(2), amount: [lovelace(1)] }] }
    const enterprise = { ...tx, inputs: [{ address: enterpriseAddressOf(1), amount: [lovelace(1)] }] }
    expect(verify(mixed, [{ stakeKey: A, qty: '5' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false })
    expect(verify(enterprise, [{ stakeKey: A, qty: '5' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false })
  })

  it('rejects token outputs to an address without a stake key', () => {
    const tx: ChainTx = {
      txHash: 't',
      inputs: [{ address: baseAddressOf(1), amount: [lovelace(9_000_000)] }],
      outputs: [{ address: enterpriseAddressOf(11), amount: [lovelace(1_200_000), token('5')] }],
    }
    expect(verify(tx, [{ stakeKey: A, qty: '5' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false })
  })

  it('rejects empty, failed, duplicate and non-positive claims', () => {
    const tx = payoutTx('t', 1, TOKEN, [{ stake: 11, qty: '5' }, { stake: 12, qty: '5' }])
    expect(verify(tx, [], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false })
    expect(verify({ txHash: 't', inputs: [], outputs: [] }, [{ stakeKey: A, qty: '5' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false })
    expect(verify(tx, [{ stakeKey: A, qty: '5' }, { stakeKey: A, qty: '5' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false })
    expect(verify(tx, [{ stakeKey: A, qty: '5' }, { stakeKey: B, qty: '0' }], TOKEN, stakeKeyOf(1))).toMatchObject({ ok: false })
  })
})
