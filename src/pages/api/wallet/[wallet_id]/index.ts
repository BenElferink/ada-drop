import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import { isChainNotFoundOrInvalid, isChainRateLimited, CHAIN_BUSY_RETRY_AFTER_SECONDS, CHAIN_BUSY_MESSAGE } from '@/functions/backend/chainError'
import type { BaseToken, Wallet } from '@/@types'
import { POLICY_IDS } from '@/constants'
import populateToken from '@/functions/backend/populateToken'
import { formatTokenAmountFromChain, splitTokenId } from '@/functions'
import resolveWalletIdentifiers, { InvalidWalletIdentifierError } from '@/functions/backend/resolveWalletIdentifiers'
import { decodeShelleyAddress } from '@/functions/backend/decodeShelleyAddress'
import resolveTokenRegisteredMetadata from '@/functions/backend/resolveTokenRegisteredMetadata'
import { isWalletId } from '@/functions/backend/routeIds'
import { allowChainRead } from '@/db/readLimit'

export const config = {
  maxDuration: 300,
  api: {
    responseLimit: false,
  },
}

const INVALID_WALLET_MESSAGE = 'Please provide a valid wallet identifer: $handle / addr1... / stake1...'

const handler = async (req: NextApiRequest, res: NextApiResponse<Wallet>) => {
  // Error bodies echo the requested id as plain text: never let a browser render them as HTML.
  // res.json() sets its own JSON content type for successful responses.
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  const { method, query } = req

  const walletId = query.wallet_id?.toString()
  const allAddresses = !!query.all_addresses && query.all_addresses == 'true'
  const withStakePool = !!query.with_stake_pool && query.with_stake_pool == 'true'
  const withTokens = !!query.with_tokens && query.with_tokens == 'true'
  const populateTokens = !!query.populate_tokens && query.populate_tokens == 'true'

  if (!walletId || !isWalletId(walletId)) return res.status(400).end(INVALID_WALLET_MESSAGE)

  try {
    switch (method) {
      case 'GET': {
        if (!(await allowChainRead(req, res, 'wallet'))) return
        const { stakeKey, addresses } = await resolveWalletIdentifiers(walletId)

        const populatedAddresses = []
        const ownedUnitsByAddress = []

        // Address balances are only needed for tokens of wallets without a stake key
        const needsAddressAmounts = withTokens && !stakeKey

        for (let idx = 0; idx < addresses.length; idx++) {
          const addr = addresses[idx]
          const decoded = needsAddressAmounts ? null : decodeShelleyAddress(addr)

          if (decoded) {
            populatedAddresses.push({
              address: addr,
              isScript: decoded.isScript,
            })
          } else {
            const { script, amount } = await blockfrost.addresses(addr)

            populatedAddresses.push({
              address: addr,
              isScript: script,
            })

            ownedUnitsByAddress.push(...amount)
          }

          if (!allAddresses) break
        }

        const wallet: Wallet = {
          stakeKey,
          addresses: populatedAddresses,
        }

        if (withStakePool && stakeKey) {
          const account = await blockfrost.accounts(stakeKey)
          const poolId = account.pool_id || ''

          wallet.poolId = poolId
        }

        if (withTokens) {
          const units = []

          if (stakeKey) {
            const ownedUnitsByStake = await blockfrost.accountsAddressesAssetsAll(stakeKey, { batchSize: 1 })

            units.push(...ownedUnitsByStake)
          } else {
            units.push(...ownedUnitsByAddress)
          }

          wallet.handles = []
          wallet.tokens = await Promise.all(
            units.map(async ({ unit, quantity }) => {
              if (populateTokens) return await populateToken(unit, { quantity })

              const tokenId = unit
              const tokenAmountOnChain = Number(quantity)
              let tokenAmountDecimals = 0

              const isFungible = tokenAmountOnChain > 1
              let tokenNameTicker = ''

              if (isFungible) {
                const { decimals, ticker } = await resolveTokenRegisteredMetadata(tokenId)

                tokenAmountDecimals = decimals
                tokenNameTicker = ticker
              }

              const token: BaseToken = {
                tokenId,
                isFungible,
                tokenAmount: {
                  onChain: tokenAmountOnChain,
                  decimals: tokenAmountDecimals,
                  display: formatTokenAmountFromChain(tokenAmountOnChain, tokenAmountDecimals),
                },
                tokenName: {
                  onChain: '',
                  ticker: '',
                  display: '',
                },
              }

              if (isFungible) {
                token.tokenName.ticker = tokenNameTicker
              }

              return token
            })
          )

          wallet.handles.push(
            ...wallet.tokens
              .filter(({ tokenId }) => tokenId.indexOf(POLICY_IDS['ADA_HANDLE']) === 0)
              .map(({ tokenId }) => `$${splitTokenId(tokenId, POLICY_IDS['ADA_HANDLE']).tokenName}`)
          )
        }

        return res.status(200).json(wallet)
      }

      default: {
        res.setHeader('Allow', 'GET')
        return res.status(405).end()
      }
    }
  } catch (error: any) {
    console.error(error)

    if (error instanceof InvalidWalletIdentifierError) {
      return res.status(400).end(INVALID_WALLET_MESSAGE)
    }

    if (isChainNotFoundOrInvalid(error)) {
      return res.status(404).end(`Wallet not found: ${walletId}`)
    }

    // Rate limited even after our paced retries: tell the browser to wait and retry, not abort
    if (isChainRateLimited(error)) {
      res.setHeader('Retry-After', String(CHAIN_BUSY_RETRY_AFTER_SECONDS))
      return res.status(503).end(CHAIN_BUSY_MESSAGE)
    }

    return res.status(500).end()
  }
}

export default handler
