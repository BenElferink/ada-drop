# Architecture

ADA Drop is one Next.js app on Vercel. The browser does the airdrop work (snapshot math, transaction building,
signing through the user's wallet); the server proxies chain reads, serves the airdrop history, and records payouts
only after checking them on mainnet.

- [Components](#components)
- [Request paths](#request-paths)
- [Security model](#security-model)
- [Repository map](#repository-map)
- [Deployment and configuration](#deployment-and-configuration)

## Components

```mermaid
flowchart TB
    subgraph browser["Browser"]
        direction TB
        HOME["Home<br/>history, search, inspector"]
        MODAL["New airdrop modal<br/>snapshot + payout"]
        WALLET["Wallet extension<br/>CIP-30 via Weld"]
        LS[("localStorage<br/>theme, write token,<br/>payout progress")]
    end

    subgraph vercel["Vercel"]
        direction TB
        CHAINAPI["Chain routes<br/>/api/wallet, policy, token,<br/>pool, drep, transaction, ..."]
        READAPI["Read API<br/>GET /api/airdrops*"]
        WRITEAPI["Write API<br/>POST /api/airdrops*"]
        CRON["Weekly cron<br/>/api/_cron/sync-tokens"]
    end

    subgraph data["Data"]
        NEON[("Neon Postgres")]
        BF["Demeter<br/>Blockfrost API"]
        KUPO["Demeter<br/>Kupo"]
    end

    subgraph third["Third-party APIs"]
        HANDLE["api.handle.me"]
        CSWAP["api.cswap.trade"]
        CNFT["cnft.tools<br/>rarity ranks"]
        REG["Cardano token registry"]
        IPFS["IPFS gateway"]
    end

    MODAL --> CHAINAPI
    MODAL <--> WALLET
    MODAL --> WRITEAPI
    MODAL <--> LS
    MODAL --> HANDLE
    MODAL --> CSWAP
    HOME --> READAPI
    HOME --> IPFS

    CHAINAPI --> BF
    CHAINAPI --> KUPO
    CHAINAPI --> CNFT
    CHAINAPI --> REG
    READAPI --> NEON
    WRITEAPI --> NEON
    WRITEAPI --> BF
    CRON --> NEON
    CRON --> BF
```

| Part | Where | Notes |
|---|---|---|
| Pages | `src/app` | App Router. The root layout renders the app in the browser only (`ssr: false`): wallets and the theme live on `window`. `/ui` is the component gallery (dev and Preview only). |
| Home | `src/containers/home` | Airdrop table, month list, ⌘K search, "Mine" filter, inspector drawer with transactions and wallets. State lives in the URL (`?airdrop=`). |
| New airdrop | `src/containers/new-airdrop` | The modal: one flow per method (`flows.ts`), the snapshot (`helpers/run-snapshot.ts`) and the payout step. |
| Wallet | `src/containers/connect-wallet` | Weld wallet drawer, ADA Handle lookup, the signed write token. |
| Payout engine | `src/functions/payout` | Plans, signs and submits chained transactions; also used by the preprod CI test. |
| API routes | `src/pages/api` | Pages Router API routes (Node runtime, up to 300 s). |
| Database | `src/db` | Drizzle schema, queries, route handlers, rate limits. Imports `server-only`. |
| Chain clients | `src/utils` | Blockfrost (paced to the plan's rate), Kupo (streamed scans), cnft.tools, token registry, cswap, ADA Handle. |
| UI kit | `src/ui` | Console design system ([UI kit](./ui.md)). |

## Request paths

### Snapshot: chain reads through our API

The browser never calls the chain provider directly: the API keys stay on the server. Each chain route answers one
question (a policy's tokens, a token's holders, a pool's delegators, ...), and the snapshot pages through them two
requests at a time.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (snapshot)
    participant A as /api/policy/:id/holders
    participant L as Rate limit (Postgres)
    participant K as Kupo
    participant F as Blockfrost API

    B->>A: GET ?after=<last stake key>
    A->>L: count this IP's call
    alt Kupo key set, 20+ tokens, at most 25 fungible
        A->>K: /matches/{policy}.*?unspent (streamed, cached)
        K-->>A: every unspent output holding the policy
        A-->>B: a page of 5,000 stake keys with NFT counts and amounts
    else otherwise
        A-->>B: 501
        B->>A: token by token: /api/policy/:id, then /api/token/:id/owners
        A->>F: assets, addresses (or one Kupo scan per token)
    end
```

A policy with trait or rank options skips the scan and goes token by token, since it needs each token's metadata.

Big reads are limited per IP per minute in the shared `write_rate_limits` table, so one client can't use up the
chain provider's quota (`src/db/readLimit.ts`). Busy or rate-limited answers carry `Retry-After`, which the browser's
request helper waits out. Why Kupo, and its limits: [chain provider](./chain-provider.md).

### Payout: built and signed in the browser

```mermaid
sequenceDiagram
    autonumber
    participant U as Payout step
    participant P as Planner
    participant W as Wallet (CIP-30)
    participant A as Our API
    participant C as Cardano

    U->>A: GET /api/protocol-params, /api/chain-tip
    U->>W: getUtxos, getChangeAddress
    U->>P: recipients + UTxOs + params
    P-->>U: chain of full TXs (each spends the previous change)
    alt wallet has CIP-103
        U->>W: signTxs (all TXs, one approval)
    else
        U->>W: signTx per TX
    end
    loop each TX
        U->>U: save progress (localStorage)
        U->>W: submitTx
        W->>C: submit
        U-)A: POST /api/airdrops/:id/txs (queued)
        A->>C: read the TX, check outputs
        A--)U: 201 recorded, or 202 not on-chain yet
    end
    U->>A: POST /api/airdrops/:id/complete
```

Progress is saved in `localStorage` before every submit, so a reload resumes the payout: a TX that may still land is
checked against the chain (`GET /api/transaction/:hash`) before its recipients are planned again. Records that fail
are queued in the browser and retried on the next load or wallet connect. The full contract is in [HTTP API](./api.md).

### History: the public read API

The home page reads `GET /api/airdrops`, `/months`, `/:id` and `/:id/recipients`. Answers are cached at Vercel's CDN
for 60 s (stale for 5 minutes more); after a payout the client adds a cache-busting parameter so the new airdrop shows
at once.

## Security model

| Concern | How it is handled |
|---|---|
| Keys | Chain and database keys are server-only. `src/constants/keys.ts` and `src/db/*` import `server-only`, so a client import fails the build. |
| Who may write history | A wallet signs a CIP-30 `signData` message when it connects. That signature is the write token (24 h, its own stake key only). |
| What may be written | An airdrop row is created only with its first TX, read from mainnet and matched output by output against the claimed recipients. No row without a verified TX. |
| Previews | Vercel Previews share the production database. Mock wallets, seeds and test data run on localhost only ([`AGENTS.md`](../AGENTS.md)). |
| Abuse | Per-IP limits in memory and in Postgres (across instances), body size caps, and a global budget that keeps chain calls under half the provider's rate. |
| Browser | A strict Content-Security-Policy (`next.config.ts`): own scripts only, framing only by Eternl's dApp browser, a fixed list of `connect-src` hosts, no plugins. |
| Funds | Non-custodial. The planner refuses malformed input; each TX is size-checked; every recipient is paid at most once across retries and reloads. |

## Repository map

```text
src/
├── app/              App Router: root layout, home page, /ui gallery, globals.css (Tailwind tokens)
├── pages/api/        API routes (chain reads, airdrop history, cron)
├── containers/
│   ├── home/         History: table, months, search, inspector
│   ├── new-airdrop/  The modal: steps, journeys (one per method), snapshot and payout helpers
│   └── connect-wallet/  Weld drawer, write token, ADA Handle
├── functions/
│   ├── payout/       Planner, signing, submit, resume; preprod test harness
│   ├── backend/      Server helpers: holders, token metadata, TX verification, chain errors
│   └── *.ts          Small shared helpers (formatting, retries, ids)
├── db/               Drizzle schema, migrations, queries, handlers, rate limits, test harness
├── ui/               Console design system components
├── utils/            HTTP clients: our API, Blockfrost, Kupo, cnft.tools, cswap, token registry, ADA Handle
├── hooks/ store/     Wallet and epoch hooks, Zustand wallet store
├── constants/        Shared constants; keys.ts is server-only
├── @types/           Shared types, including the API response types
├── data/             known-wallets.json (projects whose airdrops get a name and icon)
└── icons/            Cardano logo, social icons
scripts/              db-seed, preprod test wallet setup
docs/                 These guides
```

## Deployment and configuration

`main` deploys to [adadrop.app](https://adadrop.app); every branch gets a Vercel Preview (sharing the production
database, see above). Vercel runs the weekly cron in `vercel.json`, which refreshes the `tokens` rows from the chain.

| Variable | Where | Purpose |
|---|---|---|
| `DATABASE_URL` | Server | Postgres. Unset: history routes answer `503`. [Database](./database.md) |
| `CRON_SECRET` | Server | Bearer secret Vercel sends to `/api/_cron/*`. Unset: those routes answer `401`. |
| `BLOCKFROST_API_URL`, `BLOCKFROST_API_KEY`, `BLOCKFROST_RATE_LIMIT_RPS` | Server | Blockfrost-compatible chain API. [Chain provider](./chain-provider.md) |
| `KUPO_API_URL`, `KUPO_API_KEY` | Server | Kupo for holder scans. Unset key: holders come from the Blockfrost API. |
| `NEXT_PUBLIC_IPFS_GATEWAY_URL` | Browser | Gateway for `ipfs://` images. |

The preprod payout test has its own secrets: [payout CI](./payout-ci.md).
