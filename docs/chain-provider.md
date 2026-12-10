# Chain provider

ADA Drop reads Cardano data through a **Blockfrost-compatible REST API**. Blockfrost.io is
[shutting down](https://blog.blockfrost.io/blockfrost-is-shutting-down/) (IPFS and preprod on
2026-12-30, mainnet on 2027-01-31), so the default is **[Demeter](https://demeter.run)'s Blockfrost
port** (TxPipe, served by the open-source [Dolos](https://docs.txpipe.io/dolos/apis/minibf) node).

## Environment

| Variable | Default | Description |
|---|---|---|
| `BLOCKFROST_API_URL` | `https://cardano-mainnet.blockfrost-m1.dmtr.host/api/v0` | Base URL of any Blockfrost-compatible API, including `/api/v0` |
| `BLOCKFROST_API_KEY` | — | Key of the port behind `BLOCKFROST_API_URL` (sent as `project_id`) |
| `BLOCKFROST_RATE_LIMIT_RPS` | `5` | Requests/second the port allows (Demeter: Free 5, Flexible 20, Pro I 100) |
| `KUPO_API_URL` | `https://cardano-mainnet-v2.kupo-m1.dmtr.host` | Kupo-compatible API used for token holder lists |
| `KUPO_API_KEY` | — | Key of the Kupo port (sent as `dmtr-api-key`). Unset: holder lists use the Blockfrost API |
| `NEXT_PUBLIC_IPFS_GATEWAY_URL` | `https://ipfs.filebase.io/ipfs/` | Gateway used to render `ipfs://` images |

## Setting up Demeter

1. Sign in at <https://console.demeter.run>, create a project, and add a **Blockfrost** port on
   **cardano-mainnet** (Free tier).
2. Copy the port's API key into `BLOCKFROST_API_KEY` (Vercel and local `.env`).
3. Within 30 days, enroll the project in the [free-tier program](https://demeter.run/free-tier)
   (open-source projects qualify; the repository link is what they check), or the port is suspended.
   The program is for public, not-yet-earning work; ADA Drop is source-available (view only, see
   [`LICENSE`](../LICENSE)) and charges a fee, so a review may decline it. If it does, move the port to the
   Flexible plan in the console (no minimum fee; the endpoint stays the same).

The Free tier allows 5 requests/second and about 430,000/day. Over the limit Demeter answers `429`
with an empty body; the client paces itself to `BLOCKFROST_RATE_LIMIT_RPS` and backs off on `429`.

## Where holder lists come from

```mermaid
flowchart TD
    A["Holder snapshot of a policy"] --> B{"Trait or rank<br/>options?"}
    B -- yes --> T["Token by token"]
    B -- no --> C{"KUPO_API_KEY set,<br/>20+ tokens,<br/>≤ 25 fungible?"}
    C -- yes --> P["One Kupo policy scan<br/>/api/policy/:id/holders"]
    C -- no --> T
    T --> D{"KUPO_API_KEY set and<br/>a non-empty asset name?"}
    D -- yes --> K["One Kupo scan per token<br/>/api/token/:id/owners"]
    D -- no --> F["Blockfrost API pages<br/>/assets/:asset/addresses"]
```

## Token holders via Kupo

With `KUPO_API_KEY` set, `/api/token/{id}/owners` reads all of a token's unspent outputs from
Demeter's [Kupo port](https://demeter.run/docs/kupo) in one `/matches/{policy}.{asset}?unspent`
call, then sums them per address and orders the addresses the way the Blockfrost API does: by each
address's earliest such output (slot, then output index). The snapshot pays a holder at the first of
its addresses in that order, so payout addresses are the same either way. One scan serves every
page of a snapshot, cached per server instance for 10 minutes (`X-Holders-Source: kupo` /
`kupo-cache` on the response). Tokens with an empty asset name keep using the Blockfrost API.

A Kupo scan has the same 120 s deadline as other Demeter calls and its response holds every output's
full value, so a token held in hundreds of thousands of outputs can still fail ("Too many holders
to list"). Add a **Kupo** port on **cardano-mainnet** (Free tier) in the same Demeter project and put
its key in `KUPO_API_KEY`.

## Policy snapshots via Kupo

A holder snapshot of a policy with 20 or more tokens (and no trait or rank options) reads every
holder from one Kupo `/matches/{policy}.*?unspent` scan through `/api/policy/{id}/holders`, instead
of listing the policy and calling two routes per token. The scan is streamed and summed per stake key
(NFT count and whole fungible amount), cached like the token-holder scans, and paged in stake-key order
(5,000 a page, each page starting after the previous page's last stake key). Pages of one snapshot can
come from different scans (another server instance, or a rescan after 30 minutes); paging by stake key
still lists each stake key exactly once. HOSKYCashGrab (420,420 NFTs, 20k holder addresses) scans in about 75–90 s; SpaceBudz (10k) in
about 16 s.

Policies with fewer than 20 tokens stay token by token: one Kupo scan per asset is far lighter than a
policy-wide scan (MIN: 58 s per asset, while its policy scan passes Demeter's 120 s deadline). So do
policies with more than 25 fungible tokens, since each needs its own decimals lookup.

Payout address: the stake key's address with the earliest unspent output holding the policy. Token by
token, it was the address holding the stake key's first token in policy order. Both are addresses of
the same stake key.

## Known differences from blockfrost.io

Measured against Demeter mainnet (2026-12-03) and from [Dolos's conformance report](https://github.com/txpipe/dolos/blob/main/docs/content/apis/blockfrost-conformance.mdx):

- **Holders of widely held fungible tokens are slow.** An uncached `/assets/{asset}/addresses` page took
  ~40 s for MIN and ~115 s for HOSKY, and some HOSKY pages hit Demeter's 120 s deadline (`504`).
  NFTs, policy listings, pools, wallets and txs answer in about a second. Repeat pages are served from
  Demeter's cache for a few minutes. The client allows 115 s per request and retries once.
- **Some 404s have an empty body** (e.g. an unknown tx), so routes decide by HTTP status, never by error text.
- Delegator lists also include delegators with 0 live stake; the snapshot already skips them.
- Pool metadata is fetched live, so a pool whose metadata file changed may show no ticker.
- Token-registry `metadata` can be `null`; ADA Drop falls back to the Cardano token registry.
- Responses are cached for up to 20 s (addresses, accounts, epoch) or a few minutes (txs, assets).
- No IPFS, mempool or webhooks. Images use the public gateway above.

## Rolling back

Until 2027-01-31 blockfrost.io still answers: set `BLOCKFROST_API_URL=https://cardano-mainnet.blockfrost.io/api/v0`,
put the blockfrost.io key back in `BLOCKFROST_API_KEY`, and redeploy.
