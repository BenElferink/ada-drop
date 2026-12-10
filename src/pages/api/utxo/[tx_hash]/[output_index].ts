import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import {
  CHAIN_BUSY_MESSAGE,
  CHAIN_BUSY_RETRY_AFTER_SECONDS,
  CHAIN_NOT_FOUND_HEADER,
  isChainNotFound,
  isChainRateLimited,
} from '@/functions/backend/chainError'

/** `spentBy`: the TX that spent the output, or null while it is unspent. */
export type UtxoSpentResponse = { spentBy: string | null }

/**
 * Whether a UTxO is spent, and by which TX (#156). The payout checks one input of a TX it lost
 * track of before dropping it: an unspent input proves the TX never landed. 404 with
 * `X-Chain-Not-Found` means the TX that would create the output isn't in a block.
 */
const handler = async (req: NextApiRequest, res: NextApiResponse<UtxoSpentResponse | string>) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).end()
  }

  const txHash = req.query.tx_hash?.toString() ?? ''
  const indexText = req.query.output_index?.toString() ?? ''
  if (!/^[0-9a-f]{64}$/.test(txHash) || !/^\d{1,5}$/.test(indexText)) return res.status(400).end('Expected /api/utxo/<tx hash>/<output index>')
  const outputIndex = Number(indexText)

  try {
    const { outputs } = await blockfrost.txsUtxos(txHash)
    const output = outputs.find((o) => o.output_index === outputIndex)
    if (!output) return res.status(422).end(`Transaction ${txHash} has no output ${outputIndex}`)
    // Older Blockfrost-compatible backends leave the field out: unknown, not unspent.
    const spentBy = (output as { consumed_by_tx?: string | null }).consumed_by_tx
    if (spentBy === undefined) return res.status(502).end('The chain API did not say whether the output is spent')
    return res.status(200).json({ spentBy })
  } catch (error) {
    console.error(error)
    if (isChainNotFound(error)) {
      res.setHeader(CHAIN_NOT_FOUND_HEADER, '1')
      return res.status(404).end(`Transaction ${txHash} is not in a block`)
    }
    if (isChainRateLimited(error)) {
      res.setHeader('Retry-After', String(CHAIN_BUSY_RETRY_AFTER_SECONDS))
      return res.status(503).end(CHAIN_BUSY_MESSAGE)
    }
    return res.status(500).end()
  }
}

export default handler
