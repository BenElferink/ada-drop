# Features

How an airdrop runs, from picking recipients to the public record.

- [The New Airdrop flow](#the-new-airdrop-flow)
- [Airdrop methods](#airdrop-methods)
- [Who gets how much](#who-gets-how-much)
- [Payout](#payout)
- [Airdrop history](#airdrop-history)
- [Wallets](#wallets)

## The New Airdrop flow

**New airdrop** opens a modal that walks through one flow per method. Every flow starts the same way and ends with the
payout; only the middle step differs.

```mermaid
flowchart TD
    M["1 · Airdrop Method"] --> T["2 · Choose Token<br/>token + amount"]
    T --> H["3 · Policy IDs"]
    T --> P["3 · Stake Pools"]
    T --> D["3 · DReps"]
    T --> L["3 · Load File"]
    H --> R["4 · Review & Snapshot<br/>summary, blacklist, run"]
    P --> R
    D --> R
    R --> PAY["5 · Run Payout"]
    L --> PAY2["4 · Run Payout"]

    classDef locked stroke-dasharray: 4 3
    class PAY,PAY2 locked
```

- **Choose Token** lists the connected wallet's ADA and native tokens. The amount is **Fixed** (in the token's units,
  with 25% / 50% / Max shortcuts) or **% of balance**.
- **Back** works on every step until the snapshot starts. The payout step (dashed) has no Back: it only follows a
  snapshot or a loaded file. Enter moves to the next step.
- Settings handed to the snapshot are covered by parity tests (`form-steps-parity.unit.test.ts`,
  `split-parity.unit.test.ts`), so UI changes can't silently change who gets paid.

## Airdrop methods

| Method | Step 3 takes | Recipients | Share |
|---|---|---|---|
| **Token & NFT Holders** | One or more policy IDs, each with a weight and optional NFT bonus points | Every stake key holding a token of the policies | Per token held × the policy's weight, plus bonuses |
| **Stake Pool Delegators** | `pool1…` IDs (ticker shown once resolved) | Every stake key delegated to the pools, with live stake | By delegated ADA |
| **DRep Delegators** | `drep1…` (CIP-129 or CIP-105), `drep_script1…` or CIP-129 hex | Every stake key delegated to the DReps, with live stake | By delegated ADA |
| **Custom List** | An `.xlsx` / `.xls` sheet with **Wallet** and **Amount** columns | Each row's wallet (address, stake key or `$handle`) | The row's amount |

The Custom List step offers a starter sheet. Its wallet column also accepts the headers `address`, `stake key` and
`handle` (and their variants).

**Your wallet's setup.** When the connected wallet belongs to a known project (`src/data/known-wallets.json`), the
method step offers its own setup first: Token & NFT Holders of its policy, with its CSWAP LP farmers paid as holders.
Every field stays editable.

### Holder options

| Option | What it does |
|---|---|
| Weight | Multiplies the policy's share, e.g. 2× for pass holders over PFP holders. |
| Trait points | Extra tokens per held NFT whose trait (category + value) matches. |
| Rank points | Extra tokens per held NFT whose [cnft.tools](https://cnft.tools) rarity rank falls in a range. |
| Whale points | Extra tokens for holding at least *N* NFTs of the policy; *stackable* pays them once per full group of *N*. The biggest matching group wins. |

### Excluded automatically

- Blacklisted wallets (address, stake key or `$handle`, resolved to stake keys) and, under **Advanced**, blacklisted
  asset IDs.
- Script addresses and addresses outside Shelley mainnet.
- CIP-68 reference tokens (they carry metadata, not a share) and burned tokens.
- Delegators with 0 live stake.
- Anyone whose payout rounds down to 0, and ADA payouts under ₳1 (a protocol minimum per output).

## Who gets how much

For holders, the amount is split by **points**: each token held is worth its policy's weight.

```mermaid
flowchart LR
    A["Amount to send"] --> S["share per point =<br/>amount ÷ Σ (tokens held × weight)"]
    S --> P["holder payout =<br/>Σ (tokens held × weight × share)<br/>+ trait + rank + whale points"]
    P --> F["floor to the token's<br/>smallest unit"]
```

Delegators work the same way with delegated ADA in place of tokens held. A stake key with several addresses is paid
at one of them: the address holding its first token (holders) or its first address (delegators). The review step
lists every recipient, biggest payout first, before anything is signed.

## Payout

```mermaid
flowchart TD
    A[Recipients] --> B["Plan: pack outputs into<br/>full TXs (size-measured)"]
    B --> C{"Wallet supports<br/>CIP-103?"}
    C -- yes --> D["Sign the whole chain<br/>in one approval"]
    C -- no --> E["Sign each TX"]
    D --> F["Submit in order;<br/>each TX spends the last one's change"]
    E --> F
    F --> G["Record each TX in the history<br/>(server checks it on mainnet)"]
    F -. "reload, decline,<br/>network error" .-> H["Resume: check what landed,<br/>re-plan only the unpaid"]
    H --> B
```

- **Packing.** The planner fills each transaction up to the protocol's size limit with exact fee and min-ADA math
  (`src/functions/payout/planPayout.ts`), so a payout to hundreds of wallets takes a handful of transactions.
- **Chaining.** Each transaction spends the previous one's change, so the whole chain can be signed before any of it
  is submitted. Wallets with CIP-103 (`signTxs`) approve it once; others are asked once per transaction.
- **Service fee.** ₳0.5 per recipient, at least ₳1, paid in ADA as one extra output in the first transaction.
- **On-chain message.** Every payout transaction carries the CIP-20 message "🪂 Airdropped with https://adadrop.app".
- **Resume.** Progress is saved in the browser before every submit. After a reload, a transaction that may still land
  (it has a 1-hour TTL) is checked on the chain first; its recipients are planned again only once it has expired
  unseen. No recipient is paid twice.
- **Balance checks.** Before signing, the step checks the wallet holds the tokens, the ADA for outputs and fees, and the
  service fee, and says how much more is needed.

## Airdrop history

The home page lists every recorded airdrop, newest first.

- **Months** in the sidebar (a dropdown on phones) filter the list; **All time** shows everything.
- **Search** (⌘K / Ctrl K) matches a token's name or ticker, a token or policy ID prefix, or a creator's stake key.
- **Mine** shows the connected wallet's own airdrops.
- **Inspector**: click a row (or ↑ ↓ then Enter) for its transactions and recipients. The selection is kept in the
  URL (`?airdrop=…&tx=…`), so it survives a reload and can be shared.
- **Known wallets** (`src/data/known-wallets.json`) show their project's icon and a short description.
- **Legacy airdrops** (before February 2025) were copied from the old Firestore store as totals only: they have no
  transaction or recipient list ([database](./database.md#legacy-airdrops)).

An airdrop appears once its first transaction is verified on mainnet. Payouts from a wallet that can't sign messages
still run, but aren't added to the history.

## Wallets

The wallet drawer lists every [Weld](https://github.com/Cardano-Forge/weld)-supported wallet plus any other CIP-30
wallet the browser exposes, installed ones first. ADA Drop also runs inside Eternl's dApp browser.

On connect the wallet is asked to sign one message (no transaction, no funds) that proves it owns its stake key. That
signature lets the server accept history records from this wallet for 24 hours. Declining cancels the connect; a
wallet that can't sign messages connects without it. More: [HTTP API](./api.md#write-api).
