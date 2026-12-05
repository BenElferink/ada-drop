import blockfrost from '@/utils/blockfrost'
import { isChainNotFound } from './chainError'

export interface ChainTxAmount {
  unit: string // 'lovelace' or policy id + hex asset name
  quantity: string // base units, decimal string
}

export interface ChainTxUtxo {
  address: string
  amount: ChainTxAmount[]
}

/** A transaction as the chain recorded it: only the inputs it spent and the outputs it created. */
export interface ChainTx {
  txHash: string
  inputs: ChainTxUtxo[]
  outputs: ChainTxUtxo[]
}

/** Reads transactions from the chain. `null`: not indexed (yet), or not a transaction at all. */
export interface ChainTxSource {
  getTxOutputs: (txHash: string) => Promise<ChainTx | null>
}

const toUtxo = ({ address, amount }: ChainTxUtxo): ChainTxUtxo => ({
  address,
  amount: amount.map(({ unit, quantity }) => ({ unit, quantity })),
})

/**
 * Blockfrost-compatible chain API (Demeter, see `src/utils/blockfrost.ts`).
 * A tx whose scripts failed validation spent only its collateral and created none of its outputs,
 * so it comes back with no inputs or outputs. Reference inputs are read, not spent: left out.
 */
export const blockfrostChainTxSource: ChainTxSource = {
  getTxOutputs: async (txHash) => {
    try {
      const [tx, utxos] = await Promise.all([blockfrost.txs(txHash), blockfrost.txsUtxos(txHash)])

      if (!tx.valid_contract) return { txHash, inputs: [], outputs: [] }

      return {
        txHash,
        inputs: utxos.inputs.filter((i) => !i.collateral && !i.reference).map(toUtxo),
        outputs: utxos.outputs.filter((o) => !o.collateral).map(toUtxo),
      }
    } catch (error) {
      if (isChainNotFound(error)) return null
      throw error
    }
  },
}
