import * as cardanoSerialization from '@emurgo/cardano-serialization-lib-nodejs'
import { ERROR_TYPES } from '@/constants'
import adaHandle from '@/utils/ada-handle'
import blockfrost from '@/utils/blockfrost'
import type { Address, StakeKey } from '@/@types'

/** The id is not a $handle, an address or a stake key (or the handle has no holder): the route answers 400. */
export class InvalidWalletIdentifierError extends Error {
  constructor() {
    super(ERROR_TYPES['INVALID_WALLET_IDENTIFIER'])
    this.name = 'InvalidWalletIdentifierError'
  }
}

const resolveWalletIdentifiers = async (
  walletIdentifier?: string
): Promise<{
  stakeKey: StakeKey
  addresses: Address['address'][]
}> => {
  if (!walletIdentifier) throw new InvalidWalletIdentifierError()

  let stakeKey = walletIdentifier.indexOf('stake1') === 0 ? walletIdentifier : ''
  let walletAddress = walletIdentifier.indexOf('addr1') === 0 ? walletIdentifier : ''
  const handle = walletIdentifier.indexOf('$') === 0 ? walletIdentifier : ''

  if (!stakeKey && !walletAddress && !handle) {
    let stringFromCbor = ''

    try {
      stringFromCbor = cardanoSerialization.Address.from_bytes(
        walletIdentifier.length % 2 === 0 && /^[0-9A-F]*$/i.test(walletIdentifier)
          ? Buffer.from(walletIdentifier, 'hex')
          : Buffer.from(walletIdentifier, 'utf-8')
      ).to_bech32()
    } catch (_) {}

    stakeKey = stringFromCbor.indexOf('stake1') === 0 ? stringFromCbor : ''
    walletAddress = stringFromCbor.indexOf('addr1') === 0 ? stringFromCbor : ''

    if (!stakeKey && !walletAddress) throw new InvalidWalletIdentifierError()
  }

  if (!stakeKey) {
    if (!walletAddress) {
      walletAddress = (await adaHandle.resolveHolderFromHandle(handle)).address

      if (!walletAddress) throw new InvalidWalletIdentifierError()
    }

    const { stake_address } = await blockfrost.addresses(walletAddress)
    stakeKey = stake_address || ''
  }

  const addresses = stakeKey ? (await blockfrost.accountsAddressesAll(stakeKey, { batchSize: 1 })).map((obj) => obj.address) : [walletAddress]

  return {
    stakeKey,
    addresses,
  }
}

export default resolveWalletIdentifiers
