import * as cardanoSerialization from '@emurgo/cardano-serialization-lib-nodejs'
import { ERROR_TYPES } from '@/constants'
import adaHandle from '@/utils/ada-handle'
import blockfrost from '@/utils/blockfrost'
import type { Address, StakeKey } from '@/@types'
import { isAdaHandle, isAddressHex, isMainnetAddress, isMainnetStakeAddress } from './routeIds'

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

  // only well-formed ids reach the chain API's paths (#181)
  let stakeKey = isMainnetStakeAddress(walletIdentifier) ? walletIdentifier : ''
  let walletAddress = isMainnetAddress(walletIdentifier) ? walletIdentifier : ''
  const handle = isAdaHandle(walletIdentifier) ? walletIdentifier : ''

  if (!stakeKey && !walletAddress && !handle) {
    if (!isAddressHex(walletIdentifier)) throw new InvalidWalletIdentifierError()
    let stringFromCbor = ''

    try {
      stringFromCbor = cardanoSerialization.Address.from_bytes(Buffer.from(walletIdentifier, 'hex')).to_bech32()
    } catch (_) {}

    stakeKey = isMainnetStakeAddress(stringFromCbor) ? stringFromCbor : ''
    walletAddress = isMainnetAddress(stringFromCbor) ? stringFromCbor : ''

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
