import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'

/** Env files read for the live preprod test, lowest precedence first. */
export const TESTNET_ENV_FILES = ['.env', '.env.local']

/** Only these keys are passed to the live test; other app secrets in the env files stay out. */
export const TESTNET_ENV_KEYS = [
  'PREPROD_TEST_WALLET_MNEMONIC',
  'CARDANO_PREPROD_FAUCET_API_KEY',
  'BLOCKFROST_API_KEY_PREPROD',
  'KOIOS_API_KEY',
  'REQUIRE_TESTNET_SECRETS',
]

/**
 * The main checkout of this repo (the parent of the shared `.git` dir), so git worktrees
 * reuse the one `.env.local` that holds the preprod test wallet. Falls back to `cwd`.
 */
export const mainCheckoutDir = (cwd: string = process.cwd()): string => {
  try {
    const gitCommonDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return path.basename(gitCommonDir) === '.git' ? path.dirname(gitCommonDir) : cwd
  } catch {
    return cwd
  }
}

/**
 * `TESTNET_ENV_KEYS` from `.env` / `.env.local` in the main checkout, then in `cwd` (later wins).
 * Variables already set in the shell are left out, so they keep precedence.
 */
export const readTestnetEnv = (cwd: string = process.cwd()): Record<string, string> => {
  const dirs = [...new Set([mainCheckoutDir(cwd), cwd])]
  const merged: Record<string, string> = {}
  for (const dir of dirs) {
    for (const file of TESTNET_ENV_FILES) {
      const full = path.join(dir, file)
      if (existsSync(full)) Object.assign(merged, parseEnv(readFileSync(full, 'utf8')))
    }
  }
  const picked: Record<string, string> = {}
  for (const key of TESTNET_ENV_KEYS) {
    if (merged[key] !== undefined && process.env[key] === undefined) picked[key] = merged[key]
  }
  return picked
}
