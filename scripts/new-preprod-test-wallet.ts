/**
 * Creates the reusable preprod wallet for `npm run test:payout:testnet`.
 *
 *   npx tsx scripts/new-preprod-test-wallet.ts [--env-file <path>]
 *
 * Writes a fresh 24-word mnemonic as PREPROD_TEST_WALLET_MNEMONIC into `.env.local` of the main
 * checkout (shared by every worktree, mode 0600) without printing it, and prints only the preprod
 * address to fund at the faucet. If the variable is already set in the shell or any env file the
 * test reads, nothing is written and that wallet's address is printed (use it to top up).
 */
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'
import { PrivateKey } from '@evolution-sdk/evolution'
import {
  PREPROD_FAUCET_WEB_URL,
  PREPROD_TEST_WALLET_MNEMONIC_ENV,
  createPreprodWallet,
  parseMnemonic,
} from '../src/functions/payout/fundWalletFromFaucet'
import { createPreprodProvider } from '../src/functions/payout/preprodProvider'
import { mainCheckoutDir, readTestnetEnv } from './testnetEnv'

const main = async () => {
  const flag = process.argv.indexOf('--env-file')
  if (flag !== -1 && !process.argv[flag + 1]) throw new Error('Usage: new-preprod-test-wallet.ts [--env-file <path>]')
  const envFile = flag !== -1 ? path.resolve(process.argv[flag + 1]) : path.join(mainCheckoutDir(), '.env.local')

  // An existing wallet anywhere the test reads from (shell, .env, .env.local) is reused, never replaced.
  const inTarget = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8'))[PREPROD_TEST_WALLET_MNEMONIC_ENV] : undefined
  const inShell = process.env[PREPROD_TEST_WALLET_MNEMONIC_ENV]
  const inEnvFiles = readTestnetEnv()[PREPROD_TEST_WALLET_MNEMONIC_ENV]
  const existing = [inShell, inEnvFiles, inTarget].find((v) => v?.trim())

  let words: string[]
  if (existing) {
    words = parseMnemonic(existing)
    const where = inShell?.trim() ? 'the shell environment' : inEnvFiles?.trim() ? 'an env file the test reads' : envFile
    console.log(`${PREPROD_TEST_WALLET_MNEMONIC_ENV} already set in ${where}; nothing written.`)
  } else {
    words = PrivateKey.generateMnemonic(256).split(' ')
    const line = `${PREPROD_TEST_WALLET_MNEMONIC_ENV}="${words.join(' ')}"\n`
    if (existsSync(envFile)) {
      chmodSync(envFile, 0o600) // restrict before the mnemonic lands in it
      const current = readFileSync(envFile, 'utf8')
      appendFileSync(envFile, (current && !current.endsWith('\n') ? '\n' : '') + line)
    } else {
      writeFileSync(envFile, line, { mode: 0o600 })
    }
    console.log(`Wrote a new ${PREPROD_TEST_WALLET_MNEMONIC_ENV} to ${envFile} (not printed).`)
  }

  const { address } = await createPreprodWallet(words, { provider: createPreprodProvider().provider })
  console.log(`\nPreprod test wallet address (fund it at the faucet, network "Preprod"):\n\n  ${address}\n`)
  console.log(`Faucet: ${PREPROD_FAUCET_WEB_URL}`)
  console.log('Then run: npm run test:payout:testnet')
}

main().catch((error) => {
  console.error((error as Error).message)
  process.exit(1)
})
