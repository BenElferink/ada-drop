# Payout CI (Cardano preprod)

Live regression coverage for ADA Drop payouts: the size-measured planner (`planPayout`, [#64](https://github.com/BenElferink/ada-drop/issues/64)) and
`runBatchedPayout` ([#146](https://github.com/BenElferink/ada-drop/issues/146)), which gets a whole planned chain signed in one wallet approval
(CIP-103 `signTxs`) and falls back to one `signTx` per TX when it must.

## What runs where

| Workflow | Trigger | What it proves |
|---|---|---|
| `.github/workflows/ci.yml` | PR / push to `main` | Planner packing; on a mock CIP-30 ledger: one `signTxs` per chain, no CIP-103, chained-input refusal, submit failure mid-chain, a "failed" submit that landed, decline, resume after reload; each recipient paid exactly once — no chain |
| `.github/workflows/payout-testnet.yml` | Monthly (1st) + manual | On **preprod**: the fragmented NFT fixture pays 360 recipients in ADA and in a token, each chain signed in one `signTxs` call |

## Funding: the reusable preprod test wallet

The preprod faucet API no longer accepts a shared key (keys are issued individually), so the
live test pays from a **pre-funded, reusable preprod wallet** whose mnemonic lives in
`PREPROD_TEST_WALLET_MNEMONIC`. Each run:

1. Loads the wallet (account 0, key 0; `m/1852'/1815'/0'/0/k`) and checks it holds ≥ 20 tADA
2. Brings the fragmented NFT fixture (key 50, below) into shape, mints its fungible test token once,
   and tops its ADA up from key 0 when short
3. Through a test CIP-30 wallet with CIP-103 on the fixture key (`preprodCip30Wallet.testnet.ts`), pays
   360 recipients (6 rows each for 60 addresses of the **same mnemonic**, key indexes 101–160) 1.5 tADA, then
   1,000 test tokens: each payout is a chain of several full TXs, signed in **one** `signTxs` call
4. Asserts the chain was one wallet approval, each TX's size ≤ `maxTxSize`, and every address holds
   exactly its rows' payouts, in the TXs recorded for them
5. Sweeps the 60 addresses back to the fixture (also on failure, and it picks up leftovers of earlier failed runs)

A run spends only fees (a few tADA), so one faucet top-up lasts for many runs.

> **Never use a mnemonic that holds mainnet funds.** The same words control the matching mainnet
> addresses. Use only the fresh wallet the script below creates.

Wallets, chain access and TX building for this harness run on the [Evolution SDK](https://github.com/no-witness-labs/evolution-sdk)
(no Mesh). Every wallet comes from a preprod client (chain id 0, network magic 1), every address is
checked to be a testnet (network id 0) address, and the chain provider is preprod only, so this path
can't reach mainnet. The payout sees the wallet only through CIP-30 (`preprodCip30Wallet.testnet.ts`),
as in the browser; it submits the signed CBOR as is.

### One-time setup (local)

```bash
npx tsx scripts/new-preprod-test-wallet.ts
```

The script writes a fresh 24-word mnemonic as `PREPROD_TEST_WALLET_MNEMONIC` into `.env.local`
of the **main checkout** (git worktrees share it; mode 0600, never printed) and prints the preprod
address. Fund that address at the [testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet/)
(network **Preprod**). If the mnemonic is already set in the shell or any env file the test reads,
the script writes nothing and prints that wallet's address again so you can top it up. `--env-file <path>` writes elsewhere.

`npm run test:payout:testnet` reads `.env` and `.env.local` from the main checkout and the current
directory (later wins; variables already set in the shell win over both). Only the test's own keys
are passed through (`PREPROD_TEST_WALLET_MNEMONIC`, `CARDANO_PREPROD_FAUCET_API_KEY`,
`BLOCKFROST_API_KEY_PREPROD`, `KOIOS_API_KEY`, `REQUIRE_TESTNET_SECRETS`).

### CI secrets

| Secret | Description |
|---|---|
| `PREPROD_TEST_WALLET_MNEMONIC` | Mnemonic of the funded test wallet (same value as in `.env.local`) |
| `CARDANO_PREPROD_FAUCET_API_KEY` | Optional fallback: an individually issued faucet API key; used only when no mnemonic is set, to fund a throwaway wallet |
| `BLOCKFROST_API_KEY_PREPROD` | Optional: key of a [Demeter](https://demeter.run/docs/blockfrost) Blockfrost **preprod** port; switches the test to Demeter |
| `KOIOS_API_KEY` | Optional: Koios token for a higher rate limit than the public tier |

The workflow sets `REQUIRE_TESTNET_SECRETS=1`, so it fails instead of skipping when no funding
secret is set. Run it from **Actions → Payout testnet → Run workflow**.

## Fragmented NFT-heavy fixture wallet

[`preprodFixture.ts`](../src/functions/payout/preprodFixture.ts) puts a derived key of the same mnemonic
(key index 50) into the shape that used to break the Mesh builder: 80 dust UTxOs plus 320 native
assets (1 each, `AdaDropFixture0001`…, four per UTxO) minted under a native-script policy of that key, plus
two bundle UTxOs of 120 assets with 32-byte names each (4,239 B serialized, near `maxValueSize`'s 5,000 B), the
case where spending one input forces the planner to split change. The fixture summary logs each bundle's size.
`ensureFragmentedNftWallet` is idempotent: it counts what is on chain and funds (from key 0), mints
and splits only what is missing, so after the first run it is three reads and no TX. The first run
spends about 300 tADA moved to the fixture (kept there) plus a few tADA of fees, in ~10 chained TXs.
It is run by `npm run test:payout:testnet` (`preprodFixture.testnet.test.ts`), and the fully packed
payout tests ([#146](https://github.com/BenElferink/ada-drop/issues/146)) pay from it.

## Chain provider

Chain access needs no secret: [Koios](https://koios.rest) public preprod by default,
Demeter when `BLOCKFROST_API_KEY_PREPROD` is set. Evolution's providers don't retry, so
`createPreprodProvider` installs a retry on the global `fetch` for the provider's own host only:
429s and dropped connections back off 2, 4, 8, 16, 16 s (Demeter's free tier allows 5 req/s).

## Local commands

```bash
# Unit only (no secrets)
npm test

# Live preprod; skips with a message when no funding is configured
npm run test:payout:testnet
```

## Notes

- Don't run two live runs with the same wallet at once (local + CI): they compete for the same UTxOs.
- Service fee (`devFee`) is disabled in the test so mainnet DEV addresses are never used on preprod.
- Production UI and CI share [`src/functions/payout/runBatchedPayout.ts`](../src/functions/payout/runBatchedPayout.ts).
  In the browser it reads protocol parameters from `GET /api/protocol-params`, the chain tip slot
  (for each TX's TTL) from `GET /api/chain-tip` and, after a submit
  error, asks `GET /api/transaction/<hash>` whether the TX landed. If it didn't, the run stops and
  returns it in `unresolvedTxs`: it can still land until its TTL slot (1 hour), so the caller passes it
  back on the next run, which records it if it landed and plans its recipients again only once it
  has expired.
