/**
 * Creates the reusable preprod wallet for `npm run test:payout:testnet`.
 *
 *   npx tsx scripts/new-preprod-test-wallet.ts [--env-file <path>]
 *
 * Writes a fresh 24-word mnemonic as PREPROD_TEST_WALLET_MNEMONIC into `.env.local` of the main
 * checkout (shared by every worktree) without printing it, and prints only the preprod address to
 * fund at the faucet. If the variable already exists, nothing is written and the existing wallet's
 * address is printed (use that to top it up).
 */
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'
import { MeshWallet } from '@meshsdk/core'
import {
  PREPROD_FAUCET_WEB_URL,
  PREPROD_TEST_WALLET_MNEMONIC_ENV,
  createPreprodWallet,
  parseMnemonic,
} from '../src/functions/payout/fundWalletFromFaucet'
import { mainCheckoutDir } from './testnetEnv'

const main = async () => {
  const flag = process.argv.indexOf('--env-file')
  const envFile = flag !== -1 ? path.resolve(process.argv[flag + 1]) : path.join(mainCheckoutDir(), '.env.local')

  const existing = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8'))[PREPROD_TEST_WALLET_MNEMONIC_ENV] : undefined

  let words: string[]
  if (existing?.trim()) {
    words = parseMnemonic(existing)
    console.log(`${PREPROD_TEST_WALLET_MNEMONIC_ENV} already set in ${envFile}; left unchanged.`)
  } else {
    words = MeshWallet.brew(false, 256) as string[]
    const line = `${PREPROD_TEST_WALLET_MNEMONIC_ENV}="${words.join(' ')}"\n`
    if (existsSync(envFile)) {
      const current = readFileSync(envFile, 'utf8')
      appendFileSync(envFile, (current && !current.endsWith('\n') ? '\n' : '') + line)
    } else {
      writeFileSync(envFile, line)
    }
    chmodSync(envFile, 0o600)
    console.log(`Wrote a new ${PREPROD_TEST_WALLET_MNEMONIC_ENV} to ${envFile} (not printed).`)
  }

  const { address } = await createPreprodWallet(words)
  console.log(`\nPreprod test wallet address (fund it at the faucet, network "Preprod"):\n\n  ${address}\n`)
  console.log(`Faucet: ${PREPROD_FAUCET_WEB_URL}`)
  console.log('Then run: npm run test:payout:testnet')
}

main().catch((error) => {
  console.error((error as Error).message)
  process.exit(1)
})
