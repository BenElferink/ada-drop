# AGENTS.md

Rules for coding agents working in this repo.

## Previews use the production database

Vercel Preview deployments read and write the **production** Neon database (`DATABASE_URL` is the same).
Stub, mock or test data must never reach it.

- Mock wallets, test keys, fixtures, seeds and the chain stubs run **only on localhost**, against a local Postgres
  or PGlite (`npm test`). `npm run db:seed` refuses any non-local database; keep it that way.
- On a Preview, go no further than the plan step of a payout: **no signing, no submitting, and no
  `/api/airdrops*` writes** (`POST /api/airdrops`, `/txs`, `/complete`).
- The write API enforces this too (#135): it records mainnet airdrops only, needs a write token signed by the
  creator's wallet, and creates an airdrop row only with its first transaction verified on mainnet. Never add a
  route, flag or script that writes airdrop rows without that proof.
- Database migrations ship as files in a PR. Running one against production is the owner's call.
