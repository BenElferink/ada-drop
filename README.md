# ₳D₳ Drop

The first and only open-source Airdrop tool for the Cardano Blockchain

<img src='./docs/preview.png' />

## CI / payout regression tests

See [docs/payout-ci.md](./docs/payout-ci.md) for unit tests and the live Cardano preprod chained-payout workflow.

## Chain provider

Chain data comes from a Blockfrost-compatible API (Demeter by default). See [docs/chain-provider.md](./docs/chain-provider.md) for environment variables and setup.

## UI (Console design system)

The UI is built with Tailwind v4 and the components in `src/ui/` (import from `@/ui`).

- **Gallery:** `/ui` shows every component (`/ui?view=both` puts light and dark side by side). Local dev and Vercel Preview only; it 404s in production.
- **Opt in:** wrap a new screen's root in `className='console'`. That applies the Console base styles (font, colors, resets, focus ring) only inside it, so legacy pages stay unchanged. Tailwind's preflight is not loaded.
- **Tokens** (`src/app/globals.css`) are Tailwind colors: `bg`, `surface`, `surface-2`, `line` (borders), `fg`, `muted`, `accent` / `on-accent` / `accent-soft`, `ok`, `warn`, `danger` (each with `-soft`), `hover`, `sel`, `scrim`. Fonts: `font-sans` (Geist), `font-mono` (Geist Mono, use it for amounts, keys and hashes). Extra text size: `text-2xs` (11px labels).
- **Theme:** follows the OS until toggled; the choice is stored in `localStorage` (`ada-drop:theme`) and applied before paint. Use `<ThemeToggle />` or `useTheme()` (`theme`, `setTheme`, `toggleTheme`, `resetTheme`). Prefer tokens over `dark:`; a `.light` / `.dark` class on any element forces a theme for that subtree.

| Component | Use |
|---|---|
| `Button`, `IconButton`, `buttonClass()` | `variant` primary / secondary / ghost / danger, `size` sm / md / lg, `loading`, `kbd` hint. `buttonClass()` styles a `<Link>` as a button. |
| `Input`, `Textarea`, `Select`, `Field` | `Input` takes `leading` / `trailing`, `mono`, `dense`, `invalid`. `Field` wires label, hint and error ids: `<Field label='Amount'>{(p) => <Input {...p} />}</Field>`. |
| `Checkbox`, `Toggle` | Native checkbox (switch role for `Toggle`) with `label` / `description`. |
| `Segmented`, `Tabs` | Controlled single choice; arrow keys move. `Tabs` wraps its children in the tab panel. |
| `Stepper` | Wizard steps with done / current state. |
| `Table`, `THead`, `TH`, `TR`, `TD` | Dense table; `TR selected` / `interactive`, `TD numeric` / `mono` / `muted`. |
| `Dialog`, `Drawer` | Native `<dialog>` modals (focus trap, Escape, focus return). `dismissible={false}` keeps them open; `Drawer` side right / left / bottom. Phones get a full-screen dialog. |
| `toast()`, `Toaster` | Mount `<Toaster />` once; call `toast({ title, description, tone })` anywhere. |
| `Tooltip` | Hover / focus hint around one focusable child. |
| `Badge`, `Dot`, `Kbd`, `KbdHint` | Status labels and keyboard hints. |
| `Progress`, `SegmentedProgress`, `Skeleton`, `Spinner` | Loading and progress (one segment per TX batch). |
| `Callout`, `Stat`, `SummaryRow`, `TokenMark` | Notices, mono figures, summary rows, token avatars. |
| `FileDrop` | Click, keyboard or drag-and-drop file picker. |

## Database

Airdrops live in Postgres ([Neon](https://neon.tech) in production), read and written only by server
routes through [Drizzle](https://orm.drizzle.team). The browser never sees the connection string.

| Variable | Description |
|---|---|
| `DATABASE_URL` | Postgres connection string, server-only (never `NEXT_PUBLIC_`). A `*.neon.tech` host uses Neon's serverless driver, any other host `node-postgres`. Unset: the app still builds and runs, and the `/api/airdrops` routes answer `503`. |
| `CRON_SECRET` | Server-only. Vercel sends it as `Authorization: Bearer …` to the weekly `/api/_cron/sync-tokens` job (`vercel.json`), which refreshes the `tokens` rows from the chain. Unset: the route answers `401` to everyone. |

- Schema: [`src/db/schema.ts`](./src/db/schema.ts); SQL migrations in [`src/db/migrations`](./src/db/migrations).
- Server code gets the database from `getDb()` in [`src/db/client.ts`](./src/db/client.ts), which imports
  `server-only`, so a client component that imports it fails the build.
- Quantities are on-chain base units (lovelace, or the token's smallest unit) stored as `numeric`.

### Local database (no Neon account)

With a local Postgres (for example `brew install postgresql@18 && brew services start postgresql@18`):

```bash
createdb ada_drop
echo 'DATABASE_URL=postgres://localhost:5432/ada_drop' >> .env.local
export DATABASE_URL=postgres://localhost:5432/ada_drop
npm run db:migrate   # apply src/db/migrations
npm run db:seed      # optional sample airdrops; localhost databases only
npm run dev
```

After changing `src/db/schema.ts`, run `npm run db:generate` and commit the new migration.
The route tests (`npm test`) run against an in-memory [PGlite](https://pglite.dev) database and need no server.

### Copying airdrops from Firestore

`npm run db:migrate-firestore` copies the Firestore `airdrops` collection into `tokens`, `airdrops`,
`airdrop_txs` and `airdrop_recipients`, then verifies every airdrop, tx and recipient against the source.
The app itself no longer uses Firebase; only this one-off script does. It only reads Firestore (REST `GET`s with
`NEXT_PUBLIC_FIREBASE_PROJECT_ID` / `NEXT_PUBLIC_FIREBASE_API_KEY`, set just for the run).
Loading and verification run in one transaction: any verification diff rolls the whole run back.
Re-running is safe and, with no new Firestore writes, changes nothing.

```bash
npm run db:migrate-firestore -- --export firestore.json             # optional: snapshot the source (keep it out of git)
npm run db:migrate-firestore -- --from firestore.json --dry-run     # report what would change, then roll back
npm run db:migrate-firestore -- --from firestore.json --report report.json
npm run db:migrate-firestore -- --verify-only                       # compare Postgres to live Firestore
```

A `DATABASE_URL` that is not on localhost (Neon) also needs `--allow-remote`. Without `--from` it reads live Firestore.
Run it only before the app writes airdrops to Postgres: each run rewrites the airdrops it copied, with their txs and
recipients, to match Firestore exactly.

Verification recomputes everything from the raw documents and re-checks every skip and dropped tx below. Two kinds of
diff need `--accept <kind>[,<kind>]` after you have looked at them: `invalid` (a document that could not be parsed is
left out) and `shared-diff` (a tx recorded by two documents with different recipients keeps only the earlier copy).
If an airdrop already in Postgres later becomes skipped (its total edited to zero, say), runs fail until that airdrop
is removed from Postgres by hand.
What it does with irregular documents, all listed in the printed report and in `--report`:

- Documents with no recipients become legacy, summary-only airdrops with their recorded `tokenAmount.onChain`
  (a float rounded to a whole unit). Those whose total is 0 are skipped as write bugs (the old site hid them).
- A document with recipients but a zero or missing total is migrated with the sum of its recipients.
- Duplicate entries for one (tx, stake key) in a document are merged by summing their quantities.
- A tx hash recorded by two documents stays with the earlier one; a document left with no txs is skipped as a duplicate.
- `total_qty` is the sum of the migrated recipients. Older documents' `tokenAmount.onChain` can differ from it; the report lists those.
- `method` is null (Firestore never stored it) and `status` is `completed`. Each token's name, ticker, decimals and thumb come
  from its latest document, and never overwrite a newer `updated_at` already in Postgres.

## Read API

Public, `GET` only, cached at the CDN (`Cache-Control: public, s-maxage=60, stale-while-revalidate=300`).
Response types are exported from [`src/@types/airdrops-api.ts`](./src/@types/airdrops-api.ts).

- Quantities (`totalQty`, `qty`) are base-unit decimal strings: format them with `token.decimals`.
- Timestamps are ISO 8601 UTC strings. Months are UTC.
- An airdrop is listed only once at least one of its transactions is verified on-chain; other airdrops are `404`.
- Paged routes return `{ items, nextCursor }`; pass `nextCursor` back as `cursor` until it is `null`.
- Errors: `{ error }` with `400` (bad params), `404`, `405`, `503` (no `DATABASE_URL`) or `500`.

| Route | Params | Returns |
|---|---|---|
| `GET /api/airdrops` | `cursor`, `limit` (1–100, default 50), `month` (`YYYY-MM`), `q` | `{ items: [{ id, createdAt, creatorStakeKey, token: { id, name, ticker, decimals, thumb }, method, totalQty, recipientCount, txCount, legacy }], nextCursor }`, newest first. `legacy`: a summary copied from Firestore with no txs or recipients recorded (counts are 0 = unknown) |
| `GET /api/airdrops/months` | — | `[{ month: 'YYYY-MM', count }]`, newest first |
| `GET /api/airdrops/:id` | — | the list item plus `txs: [{ txHash, createdAt, recipientCount, totalQty }]`, oldest first |
| `GET /api/airdrops/:id/recipients` | `tx`, `cursor`, `limit` (1–1000, default 100) | `{ items: [{ stakeKey, txHash, qty }], nextCursor }`, biggest `qty` first, ties by `txHash` then `stakeKey` |

`q` matches the token name or ticker (case-insensitive substring), the start of the token id (so a policy id
works), or an exact creator stake key. `method` is `holders`, `delegators`, `custom`, or `null` for airdrops
recorded before the method was stored.

## Write API

The payout step records each payout transaction through these routes; the browser has no database access.
Previews share the production database, so nothing is stored without proof (see [`AGENTS.md`](./AGENTS.md)):

- **Write token.** When a wallet connects, it signs one CIP-30 `signData` message from its reward address, naming
  the site, the stake key, a nonce and the time. That signed message is the wallet's write token
  (`Authorization: Bearer`); the server re-checks it on every write before any database read or chain lookup.
  It lasts 24 hours and works only for airdrops that stake key creates: each request names its airdrop id, token
  and method, and an existing airdrop must be that stake key's, with the same token and method. Mainnet stake keys
  only. Helpers: [`src/functions/airdropWriteProof.ts`](./src/functions/airdropWriteProof.ts).
  As with any CIP-8 message, a wallet shows the requesting site's origin, not the `site` line: sign ADA Drop
  messages only on ADA Drop.
- **No row without a verified tx.** The airdrop row is created in the same database transaction as its first tx,
  once that tx is read from the mainnet chain and checked: every input and output is a mainnet address, every
  input belongs to the creator's stake key, the outputs to each claimed recipient's stake key sum to exactly the
  claimed quantity of the airdrop's token, and the claim lists every stake key the tx pays that token to, except
  the creator (change) and, on ADA airdrops, the service fee wallet (which may also be a claimed recipient).
  The creator can't be claimed.

In the app, connecting a wallet signs this message right after the wallet is enabled, and the token is kept in the
browser per stake key ([`write-token.ts`](./src/containers/connect-wallet/write-token.ts)). A declined signature
cancels the connect. A wallet restored on reload, or switched to another account, without a live token is treated
as disconnected: connecting again signs again; New airdrop also asks for that when the token has less than an hour
left, so it can't expire mid-payout. A wallet that can't sign data connects without a token: its payouts run, with a note that
they aren't saved to the history yet. One without `signData` stays that way for a day; an error that isn't a decline
(code 3), or no answer within 2 minutes, as with some hardware wallets, only for that page: it's asked again on the
next connect or reload. The payout step itself asks the wallet for nothing but its transactions. Batches that couldn't be recorded
are kept in the browser and retried on every load and whenever a wallet connects, each with its own payer's token;
one whose payer has no live token here, or whose token is refused (`401`/`403`), waits until that wallet connects
again and is never dropped for that ([`payout-history.ts`](./src/containers/new-airdrop/helpers/payout-history.ts)).

The client helper is [`src/functions/recordAirdropTx.ts`](./src/functions/recordAirdropTx.ts); types are
in [`src/@types/airdrops-write-api.ts`](./src/@types/airdrops-write-api.ts). Every route answers `401` without a
valid write token.

| Route | Body | Answers |
|---|---|---|
| `POST /api/airdrops` | `{}` | `200 { creatorStakeKey, expiresAt }`: the write token is valid. Stores nothing. |
| `POST /api/airdrops/:id/txs` | `{ tokenId, method, txHash, recipients: [{ stakeKey, qty }] }` (`:id` 20 URL-safe characters, 1–250 recipients, `qty` a positive base-unit string) | `201` recorded (the first one creates the airdrop) · `200` already recorded with the same recipients (idempotent on `txHash`) · `202 { retryAfter }` not on-chain yet, retry · `400` a bad id, token or method · `422` the tx doesn't match the claim, nothing stored · `409` recorded under another airdrop or with other recipients, or the id belongs to another creator (or another token or method) |
| `POST /api/airdrops/:id/complete` | `{}` | `200` status `completed` · `409` no verified tx yet (no airdrop exists), or another creator's airdrop. Later txs are still recorded. |

Writes are never cached. Bodies are capped (64 kB for txs) and each IP is limited per minute (10 token checks,
30 tx posts, 30 completes) in each server instance's memory. The chain calls those writes make are also counted in
the database (`write_rate_limits`), across instances: per IP (an IPv6 client by its /64), per creator stake key, and in
total, where the total stays at half the chain provider's per-minute rate so the rest of the app keeps its reads. `429` and `503` carry `Retry-After`, except a `503 { code: 'db_unavailable' }` (no database
configured), which a retry can't fix: the client gives up at once.
