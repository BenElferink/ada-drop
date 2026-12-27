# Database

The airdrop history lives in Postgres ([Neon](https://neon.tech) in production), read and written only by server
routes through [Drizzle](https://orm.drizzle.team). The browser never sees the connection string.

> [!WARNING]
> Vercel Previews use the **production** database. Seeds, fixtures and mock wallets run against a local database
> only. Running a migration against production is the owner's call. See [`AGENTS.md`](../AGENTS.md).

## Configuration

| Variable | Description |
|---|---|
| `DATABASE_URL` | Server-only (never `NEXT_PUBLIC_`). A `*.neon.tech` host uses Neon's serverless driver, any other host `node-postgres`. Unset: the app still builds and runs, and the `/api/airdrops` routes answer `503`. |
| `CRON_SECRET` | Server-only. Vercel sends it as `Authorization: Bearer …` to the weekly `/api/_cron/sync-tokens` job, which refreshes the `tokens` rows from the chain. Unset: the route answers `401` to everyone. |

Server code gets the database from `getDb()` in [`src/db/client.ts`](../src/db/client.ts), which imports
`server-only`: a client component that imports it fails the build.

## Schema

[`src/db/schema.ts`](../src/db/schema.ts) is the source of truth; SQL migrations are in
[`src/db/migrations`](../src/db/migrations).

```mermaid
erDiagram
    tokens ||--o{ airdrops : "is sent in"
    airdrops ||--o{ airdrop_txs : "paid by"
    airdrop_txs ||--o{ airdrop_recipients : "pays"

    tokens {
        text token_id PK "lovelace, or policy id + hex name"
        text name
        text ticker
        int decimals "0 to 255"
        text thumb
        timestamptz updated_at
    }
    airdrops {
        text id PK "20 URL-safe characters"
        timestamptz created_at
        text creator_stake_key
        text token_id FK
        text method "holders, delegators, custom, or null"
        numeric total_qty "base units"
        int recipient_count
        int tx_count
        text status "active or completed"
        bool legacy "total only, from Firestore"
    }
    airdrop_txs {
        text tx_hash PK
        text airdrop_id FK
        timestamptz created_at
        int recipient_count
        numeric total_qty
    }
    airdrop_recipients {
        text tx_hash PK, FK
        text stake_key PK
        text airdrop_id FK
        numeric qty
    }
```

`write_rate_limits` (`bucket`, `window_start`, `count`) holds per-minute counters for the rate limits shared by all
server instances. It stores no airdrop data.

Rules the schema enforces:

- **Quantities** are on-chain base units (lovelace, or the token's smallest unit), stored as `numeric` because they can
  exceed 2^53, and travel as strings. Checks reject negatives, fractions, `NaN` and `Infinity`.
- **No unverified rows.** Every airdrop has a verified TX (`tx_count > 0`) unless it is a legacy summary. There is no
  `pending` status: the write API creates a row only together with its first TX, verified on mainnet.
- **Recipients can't cross airdrops.** `(tx_hash, airdrop_id)` on a recipient must match its TX's own airdrop.
- **Legacy airdrops** are `completed` and have no TX or recipient rows.
- **Timestamps** keep millisecond precision, so a row's `created_at` survives a round trip through a JS `Date` (and
  through a paging cursor).

## Local database

No Neon account needed. With a local Postgres (for example `brew install postgresql@18 && brew services start postgresql@18`):

```bash
createdb ada_drop
echo 'DATABASE_URL=postgres://localhost:5432/ada_drop' >> .env.local
export DATABASE_URL=postgres://localhost:5432/ada_drop
bun run db:migrate   # apply src/db/migrations
bun run db:seed      # optional sample airdrops; refuses any non-local database
bun run dev
```

After changing `schema.ts`, run `bun run db:generate` and commit the new migration with the change.

The route tests (`bun run test`) run against an in-memory [PGlite](https://pglite.dev) database and need no server
(`src/db/testing/routeHarness.ts`).

## Legacy airdrops

The history lived in Firestore until the move to Postgres ([#136](https://github.com/BenElferink/ada-drop/pull/136)). A one-off script copied it into the tables above,
verified every row against the source, and was removed ([#58](https://github.com/BenElferink/ada-drop/issues/58)) after a final re-copy changed nothing. What the copied
rows look like:

- Documents with no recipients became legacy, summary-only airdrops (2022-12 to 2025-02) with their recorded total
  (a float rounded to a whole unit). Those whose total was 0 were skipped as write bugs.
- Duplicate entries for one (TX, stake key) in a document were merged by summing their quantities.
- A TX hash recorded by two documents stayed with the earlier one; a document left with no TXs was skipped.
- `total_qty` is the sum of the copied recipients; older documents' recorded totals can differ from it.
- `method` is null (Firestore never stored it) and `status` is `completed`.
