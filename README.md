<div align="center">

<img src="./public/assets/cardano.svg" width="72" alt="" />

# ₳D₳ Drop

**The airdrop tool for Cardano.**
Snapshot holders or delegators, then pay ADA or any native token straight from your own wallet.

[adadrop.app](https://adadrop.app) · [X](https://x.com/BadFoxMC) · [Discord](https://discord.gg/H72xVv7fHd)

<img src="./docs/preview.png" alt="ADA Drop: the airdrop history, with the month list, the airdrop table and the inspector" />

</div>

## What it does

| | |
|---|---|
| 🎯 **Pick recipients four ways** | Token & NFT holders of one or more policies, stake pool delegators, DRep delegators, or your own spreadsheet. |
| ⚖️ **Split it your way** | Weighted policies, bonus amounts per NFT trait, rarity rank or holding size, blacklists for wallets and tokens. Delegators are paid by stake. |
| ✍️ **Few signatures** | The payout is packed into as few full transactions as the protocol allows, chained so a CIP-103 wallet signs them all in one approval. |
| 🔁 **Safe to resume** | Every transaction is tracked in the browser. Close the tab mid-payout and the next run picks up where it stopped, never paying anyone twice. |
| 📜 **Public history** | Every airdrop is recorded once its transactions are verified on mainnet, and listed by month with its transactions and recipients. |
| 🔓 **Non-custodial** | Funds never leave your wallet except in transactions you sign. No account, no deposit. |

## How an airdrop works

```mermaid
flowchart LR
    A([Connect wallet]) --> B[Pick a method]
    B --> C[Choose the token<br/>and amount]
    C --> D{Method}
    D -- "Holders" --> E[Policy IDs]
    D -- "Pool delegators" --> F[Stake pools]
    D -- "DRep delegators" --> G[DReps]
    D -- "Custom list" --> H[Upload .xlsx]
    E & F & G --> I[Review, blacklist<br/>and run snapshot]
    I --> J[Run payout]
    H --> J
    J --> K([Recorded in the<br/>public history])
```

The [feature guide](./docs/features.md) walks through each step, the split math and the payout.

## Architecture at a glance

```mermaid
flowchart LR
    subgraph Browser
        UI["Next.js app<br/>(Console UI)"]
        W["Cardano wallet<br/>(CIP-30 via Weld)"]
    end
    subgraph Vercel
        API["API routes<br/>/api/*"]
    end
    DB[("Neon Postgres<br/>airdrop history")]
    CH["Demeter<br/>Blockfrost + Kupo"]

    UI <-- "sign + submit txs" --> W
    UI -- "snapshot reads,<br/>history, records" --> API
    API --> CH
    API --> DB
```

The browser builds and signs every transaction. The server only reads the chain, serves the history, and records a
transaction after checking it on mainnet. Details: [architecture](./docs/architecture.md).

## Quick start

For developing a contribution only (see [License](#license)). Requires Node 22 and Bun 1.4.

```bash
bun install --frozen-lockfile
cp .env.example .env.local   # then fill in the keys you have
bun run dev                  # http://localhost:3000
```

Without `DATABASE_URL` the app still runs: the history routes answer `503`. Without `BLOCKFROST_API_KEY` chain reads
fail. See [database](./docs/database.md) for a local Postgres and [chain provider](./docs/chain-provider.md) for free
Demeter keys.

| Command | Does |
|---|---|
| `bun run dev` | Dev server |
| `bun run check` | Typecheck, lint, unit tests and production build |
| `bun run test` | Unit and route tests (in-memory Postgres, mock wallets; no network) |
| `bun run test:payout:testnet` | Live payout test on Cardano preprod ([payout CI](./docs/payout-ci.md)) |
| `bun run db:generate` / `db:migrate` / `db:seed` | Drizzle migrations; seed refuses non-local databases |

## Documentation

| Guide | What's in it |
|---|---|
| [Features](./docs/features.md) | Airdrop methods, options, split math, payout, history |
| [Architecture](./docs/architecture.md) | Components, request paths, security model, repo map |
| [HTTP API](./docs/api.md) | Chain routes, the public read API and the write API |
| [Database](./docs/database.md) | Schema, migrations, local setup, legacy airdrops |
| [Chain provider](./docs/chain-provider.md) | Demeter Blockfrost and Kupo setup and limits |
| [Payout CI](./docs/payout-ci.md) | Unit tests and the live preprod payout test |
| [UI kit](./docs/ui.md) | The Console design system in `src/ui` |

## Built with

[Next.js](https://nextjs.org) 16 · React 19 · [Tailwind CSS](https://tailwindcss.com) 4 ·
[Weld](https://github.com/Cardano-Forge/weld) (wallets) · [Evolution SDK](https://github.com/no-witness-labs/evolution-sdk) (transactions) ·
[Drizzle](https://orm.drizzle.team) on [Neon](https://neon.tech) · [Demeter](https://demeter.run) (chain data) ·
[Vitest](https://vitest.dev) with [PGlite](https://pglite.dev)

## Contributing

Issues and pull requests are welcome; by sending one you agree to the contribution terms in [`LICENSE`](./LICENSE). Read [`AGENTS.md`](./AGENTS.md) first: Vercel Preview deployments share the
production database, so mock wallets, seeds and test data run on localhost only.

## License

Source-available, view only ([`LICENSE`](./LICENSE)). You can read and audit the code, and run it locally to develop a
contribution, but not copy, modify, host or reuse it. ADA Drop is used at [adadrop.app](https://adadrop.app).
