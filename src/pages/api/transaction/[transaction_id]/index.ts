import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import { CHAIN_NOT_FOUND_HEADER, CHAIN_NOT_FOUND_MESSAGE, isChainNotFound, isChainRateLimited, CHAIN_BUSY_RETRY_AFTER_SECONDS, CHAIN_BUSY_MESSAGE } from '@/functions/backend/chainError'
import type { Transaction, Utxo } from '@/@types'
import { isTxHash } from '@/functions/backend/routeIds'

export const config = {
  maxDuration: 300,
  api: {
    responseLimit: false,
  },
}

const handler = async (req: NextApiRequest, res: NextApiResponse<Transaction>) => {
  // Error bodies echo the requested id as plain text: never let a browser render them as HTML.
  // res.json() sets its own JSON content type for successful responses.
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  const { method, query } = req

  const transactionId = query.transaction_id?.toString()
  const withUtxos = !!query.with_utxos && query.with_utxos == 'true'

  if (!transactionId || !isTxHash(transactionId)) return res.status(400).end('Invalid transaction hash')

  try {
    switch (method) {
      case 'GET': {
        const tx = await blockfrost.txs(transactionId)

        const payload: Transaction = {
          transactionId,
          block: tx.block,
          blockHeight: tx.block_height,
        }

        if (withUtxos) {
          const txUtxos = await blockfrost.txsUtxos(transactionId)
          const utxos: Utxo[] = []

          for (const input of txUtxos.inputs) {
            const fromAddress = input.address

            for (const output of txUtxos.outputs) {
              const toAddress = output.address

              if (toAddress !== fromAddress) {
                const tokens: Utxo['tokens'] = []

                output.amount.forEach(({ unit, quantity }) => {
                  if (unit !== 'lovelace' && !!input.amount.find((inp) => inp.unit === unit)) {
                    tokens.push({
                      tokenId: unit,
                      tokenAmount: {
                        onChain: Number(quantity),
                      },
                    })
                  }
                })

                if (tokens.length) {
                  utxos.push({
                    address: {
                      from: fromAddress,
                      to: toAddress,
                    },
                    tokens,
                  })
                }
              }
            }
          }

          payload.utxos = utxos
        }

        return res.status(200).json(payload)
      }

      default: {
        res.setHeader('Allow', 'GET')
        return res.status(405).end()
      }
    }
  } catch (error: any) {
    // Not in a block (yet): the expected answer while a payout polls for its confirmation, so nothing is logged (#184).
    // Payout code decides on the status and this header, never the text.
    if (isChainNotFound(error)) {
      res.setHeader(CHAIN_NOT_FOUND_HEADER, '1')
      res.setHeader('Cache-Control', 'no-store')
      return res.status(404).end(`${CHAIN_NOT_FOUND_MESSAGE} ${transactionId}`)
    }

    console.error(error)

    // Rate limited even after our paced retries: tell the browser to wait and retry, not abort
    if (isChainRateLimited(error)) {
      res.setHeader('Retry-After', String(CHAIN_BUSY_RETRY_AFTER_SECONDS))
      return res.status(503).end(CHAIN_BUSY_MESSAGE)
    }

    return res.status(500).end()
  }
}

export default handler
