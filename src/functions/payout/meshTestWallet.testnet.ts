import { BlockfrostProvider, KoiosProvider, MeshWallet, type IFetcher, type ISubmitter } from '@meshsdk/core'
import { sleep } from '@/functions/sleep'
import { DEMETER_BLOCKFROST_PREPROD_HOST } from './preprodProvider'

/**
 * Test-only bridge for the live tests that still drive the Mesh payout builder (`runBatchedPayout`).
 * It builds the `MeshWallet` and Mesh provider those tests need from the same mnemonic and
 * env as the Evolution harness. Delete it with the Mesh builder (#147).
 */

type MeshChainProvider = IFetcher & ISubmitter

const RATE_LIMIT_RETRIES = 5

/** Mesh providers throw a serialized HTTP error; a 429 shows up as `"status":429` in it. */
const isRateLimited = (error: unknown): boolean => {
  let text: string
  try {
    text = typeof error === 'string' ? error : JSON.stringify(error) ?? String(error)
  } catch {
    text = String(error)
  }
  return /"status":\s*429\b/.test(text) || (error instanceof Error && /"status":\s*429\b/.test(error.message))
}

/** Retries any Mesh provider call the API rate-limited (Mesh's providers don't retry). */
const withRateLimitRetry = <T extends object>(provider: T): T =>
  new Proxy(provider, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof value !== 'function') return value
      return async (...args: unknown[]) => {
        for (let attempt = 0; ; attempt++) {
          try {
            return await value.apply(target, args)
          } catch (error) {
            if (!isRateLimited(error) || attempt >= RATE_LIMIT_RETRIES) throw error
            await sleep(Math.min(2_000 * 2 ** attempt, 16_000))
          }
        }
      }
    },
  })

/** Mesh chain provider on preprod: Demeter with `BLOCKFROST_API_KEY_PREPROD`, else Koios. */
export const createMeshPreprodProvider = (env: NodeJS.ProcessEnv = process.env): MeshChainProvider => {
  const key = env.BLOCKFROST_API_KEY_PREPROD
  if (key) return withRateLimitRetry(new BlockfrostProvider(`https://${key}.${DEMETER_BLOCKFROST_PREPROD_HOST}`))
  return withRateLimitRetry(new KoiosProvider('preprod', env.KOIOS_API_KEY as string))
}

/** A preprod (network id 0) MeshWallet for the mnemonic at `m/1852'/1815'/accountIndex'/0/keyIndex`. */
export const createMeshPreprodWallet = async (
  words: string[],
  provider: MeshChainProvider,
  opts: { accountIndex?: number; keyIndex?: number } = {}
): Promise<{ wallet: MeshWallet; address: string }> => {
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: 'mnemonic', words },
    accountIndex: opts.accountIndex ?? 0,
    keyIndex: opts.keyIndex ?? 0,
  })
  await wallet.init()
  if ((await wallet.getNetworkId()) !== 0) throw new Error('Mesh wallet is not on preprod')
  return { wallet, address: await wallet.getChangeAddress() }
}
