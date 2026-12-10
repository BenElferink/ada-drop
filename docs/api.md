# HTTP API

All routes live in `src/pages/api` and run on Vercel's Node runtime.

- [Chain routes](#chain-routes): what the snapshot and payout read from Cardano
- [Read API](#read-api): the public airdrop history
- [Write API](#write-api): how a payout gets recorded
- [Cron](#cron)

Common to every route:

- Only the listed method is allowed; anything else answers `405` with `Allow`.
- Error bodies that echo an id are plain text, never HTML.
- A chain provider that is busy answers `503` with `Retry-After`; the browser's request helper
  (`src/utils/api.ts`) waits and retries.

## Chain routes

Server-side proxies to the [chain provider](./chain-provider.md), so its keys never reach the browser. Routes marked
**limited** count against a per-IP budget per minute, shared by all server instances (`src/db/readLimit.ts`): over it,
`429` with `Retry-After`.

| Route | Query | Returns | Limit / min |
|---|---|---|---|
| `GET /api/wallet/:id` | `all_addresses`, `with_stake_pool`, `with_tokens`, `populate_tokens` | A wallet by address, stake key or `$handle`: stake key, addresses, pool, tokens | 150 |
| `GET /api/policy/:id` | `all_tokens`, `with_burned`, `with_ranks` | The policy's tokens (ranks from cnft.tools) | 30 |
| `GET /api/policy/:id/holders` | `after`, `exclude_tokens` | 5,000 stake keys per page from one Kupo scan, in stake-key order; `501` when a scan doesn't fit the policy | 120 |
| `GET /api/token/:id` | `populate_mint_tx` | Token metadata (on-chain, CIP-68 or the token registry), decimals, image | — |
| `GET /api/token/:id/owners` | `page` | 100 holders per page, from Kupo when configured | 120 |
| `GET /api/pool/:id` | — | `{ poolId, ticker }` (`pool1…` IDs only) | — |
| `GET /api/pool/:id/delegators` | `page` | Delegators with their live stake | 120 |
| `GET /api/drep/:id` | — | DRep status and name (`drep1…`, CIP-129) | — |
| `GET /api/drep/:id/delegators` | `page` | Delegators with their live stake, 100 per page | 120 |
| `GET /api/epoch` | — | Current epoch, its start and end (computed, no chain call) | — |
| `GET /api/chain-tip` | — | `{ slot }`: payout TTLs are set from it, not the browser clock | — |
| `GET /api/protocol-params` | — | Parameters the payout planner sizes and prices TXs with | — |
| `GET /api/transaction/:hash` | `with_utxos` | A TX, or `404` (`X-Chain-Not-Found`) if the chain hasn't seen it. Not cached. | — |
| `GET /api/utxo/:hash/:index` | — | `{ spentBy }`: the TX that spent an output, or `null`. Not cached. | — |

Response types are in [`src/@types`](../src/@types).

## Read API

Public, `GET` only, cached at the CDN (`Cache-Control: public, s-maxage=60, stale-while-revalidate=300`).
Response types: [`src/@types/airdrops-api.ts`](../src/@types/airdrops-api.ts).

- Quantities (`totalQty`, `qty`) are base-unit decimal strings: format them with `token.decimals`.
- Timestamps are ISO 8601 UTC strings. Months are UTC.
- An airdrop is listed once at least one of its transactions is verified on-chain; other ids are `404`.
- Paged routes return `{ items, nextCursor }`; pass `nextCursor` back as `cursor` until it is `null`.
- Errors: `{ error }` with `400` (bad params), `404`, `405`, `503` (no `DATABASE_URL`) or `500`.

| Route | Params | Returns |
|---|---|---|
| `GET /api/airdrops` | `cursor`, `limit` (1–100, default 50), `month` (`YYYY-MM`), `q` | Airdrops, newest first (shape below) |
| `GET /api/airdrops/months` | — | `[{ month: 'YYYY-MM', count }]`, newest first |
| `GET /api/airdrops/:id` | — | The list item plus `txs: [{ txHash, createdAt, recipientCount, totalQty }]`, oldest first |
| `GET /api/airdrops/:id/recipients` | `tx`, `cursor`, `limit` (1–1000, default 100) | `{ items: [{ stakeKey, txHash, qty }], nextCursor }`, biggest `qty` first, ties by `txHash` then `stakeKey` |

A list item:

```ts
{
  id: string
  createdAt: string                // ISO 8601
  creatorStakeKey: string
  token: { id, name, ticker, decimals, thumb }
  method: 'holders' | 'delegators' | 'custom' | null   // null: recorded before methods were stored
  totalQty: string                 // base units
  recipientCount: number
  txCount: number
  legacy: boolean                  // a total copied from Firestore: no txs or recipients (counts 0 = unknown)
}
```

`q` matches the token name or ticker (case-insensitive substring), the start of the token id (so a policy id works),
or an exact creator stake key.

## Write API

The payout step records each transaction through these routes; the browser has no database access. Previews share
the production database, so nothing is stored without proof (see [`AGENTS.md`](../AGENTS.md)).

```mermaid
sequenceDiagram
    autonumber
    participant W as Wallet
    participant B as Browser
    participant S as Server
    participant C as Cardano (mainnet)
    participant DB as Postgres

    Note over W,B: on connect
    B->>W: signData(reward address, message)
    W-->>B: CIP-8 signature = write token (24 h)
    B->>S: POST /api/airdrops (Bearer token)
    S-->>B: 200 { creatorStakeKey, expiresAt }

    Note over B,DB: after each payout TX is submitted
    B->>S: POST /api/airdrops/:id/txs { tokenId, method, txHash, recipients }
    S->>S: check token, rate limits
    S->>C: read the TX
    alt not on-chain yet
        S-->>B: 202 { retryAfter }
    else outputs match the claim
        S->>DB: insert airdrop (first TX) + tx + recipients, one transaction
        S-->>B: 201
    else mismatch
        S-->>B: 422, nothing stored
    end
```

### Write token

When a wallet connects, it signs one CIP-30 `signData` message from its reward address, naming the site, the stake
key, a nonce and the time. That signed message is the write token (`Authorization: Bearer`). The server re-checks it
on every write, before any database read or chain lookup.

- It lasts 24 hours and covers only airdrops that stake key creates: each request names its airdrop id, token and
  method, and an existing airdrop must be that stake key's, with the same token and method.
- Mainnet stake keys only. Helpers: [`src/functions/airdropWriteProof.ts`](../src/functions/airdropWriteProof.ts).
- As with any CIP-8 message, a wallet shows the requesting site's origin, not the `site` line: sign ADA Drop
  messages only on ADA Drop.

In the app ([`write-token.ts`](../src/containers/connect-wallet/write-token.ts)):

- The token is kept in the browser per stake key. A declined signature cancels the connect.
- A wallet restored on reload, or switched to another account, without a live token counts as disconnected:
  connecting again signs again. New Airdrop also asks for it when the token has under an hour left, so it can't
  expire mid-payout.
- A wallet that can't sign data connects without a token: its payouts run, with a note that they aren't saved to
  the history. One without `signData` stays that way for a day; an error that isn't a decline (code 3), or no answer
  within 2 minutes (some hardware wallets), only for that page.
- The payout step asks the wallet for nothing but its transactions.

### No row without a verified TX

The airdrop row is created in the same database transaction as its first TX, once that TX is read from mainnet and
checked:

- every input and output is a mainnet address, and every input belongs to the creator's stake key;
- the outputs to each claimed recipient's stake key sum to exactly the claimed quantity of the airdrop's token;
- the claim lists every stake key the TX pays that token to, except the creator (change) and, on ADA airdrops, the
  service fee wallet (which may also be a claimed recipient). The creator can't be claimed.

Batches that couldn't be recorded are kept in the browser and retried on every load and whenever a wallet connects,
each with its own payer's token. One whose payer has no live token here, or whose token is refused (`401`/`403`),
waits until that wallet connects again; it is never dropped for that
([`payout-history.ts`](../src/containers/new-airdrop/helpers/payout-history.ts)).

### Routes

Client helper: [`src/functions/recordAirdropTx.ts`](../src/functions/recordAirdropTx.ts). Types:
[`src/@types/airdrops-write-api.ts`](../src/@types/airdrops-write-api.ts). Every route answers `401` without a valid
write token.

| Route | Body | Answers |
|---|---|---|
| `POST /api/airdrops` | `{}` | `200 { creatorStakeKey, expiresAt }`: the token is valid. Stores nothing. |
| `POST /api/airdrops/:id/txs` | `{ tokenId, method, txHash, recipients: [{ stakeKey, qty }] }`; `:id` is 20 URL-safe characters, 1–250 recipients, `qty` a positive base-unit string | `201` recorded (the first one creates the airdrop) · `200` already recorded with the same recipients (idempotent on `txHash`) · `202 { retryAfter }` not on-chain yet · `400` bad id, token or method · `422` the TX doesn't match the claim, nothing stored · `409` recorded under another airdrop or with other recipients, or the id belongs to another creator, token or method |
| `POST /api/airdrops/:id/complete` | `{}` | `200` status `completed` · `409` no verified TX yet, or another creator's airdrop. Later TXs are still recorded. |

### Limits

- Writes are never cached. Bodies are capped (64 kB for TXs, 1 kB otherwise).
- Per IP per minute, in each server instance's memory: 10 token checks, 30 TX posts, 30 completes.
- The chain calls those writes make are also counted in Postgres (`write_rate_limits`), across instances: per IP (an
  IPv6 client by its /64), per creator stake key, and in total. The total stays at half the chain provider's rate, so
  the rest of the app keeps its reads.
- `429` and `503` carry `Retry-After`, except `503 { code: 'db_unavailable' }` (no database configured), which a
  retry can't fix: the client gives up at once.

## Cron

`GET /api/_cron/sync-tokens` runs weekly (`vercel.json`) and refreshes every `tokens` row (name, ticker, decimals,
image) from the chain. Vercel sends `Authorization: Bearer $CRON_SECRET`; without the secret set, the route answers
`401` to everyone.
