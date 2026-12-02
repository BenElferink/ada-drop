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
| `NEXT_PUBLIC_IPFS_GATEWAY_URL` | `https://ipfs.filebase.io/ipfs/` | Gateway used to render `ipfs://` images |

## Setting up Demeter

1. Sign in at <https://console.demeter.run>, create a project, and add a **Blockfrost** port on
   **cardano-mainnet** (Free tier).
2. Copy the port's API key into `BLOCKFROST_API_KEY` (Vercel and local `.env`).
3. Within 30 days, enroll the project in the [free-tier program](https://demeter.run/free-tier)
   (open-source projects qualify; the repository link is what they check), or the port is suspended.

The Free tier allows 5 requests/second and about 430,000/day. Over the limit Demeter answers `429`
with an empty body; the client paces itself to `BLOCKFROST_RATE_LIMIT_RPS` and backs off on `429`.

## Known differences from blockfrost.io

From [Dolos's conformance report](https://github.com/txpipe/dolos/blob/main/docs/content/apis/blockfrost-conformance.mdx):

- Pool metadata is fetched live, so a pool whose metadata file changed may show no ticker.
- Token-registry `metadata` can be `null`; ADA Drop falls back to the Cardano token registry.
- Responses are cached for up to 20 s (addresses, accounts, epoch) or a few minutes (txs, assets).
- No IPFS, mempool or webhooks. Images use the public gateway above.

## Rolling back

Until 2027-01-31 blockfrost.io still answers: set `BLOCKFROST_API_URL=https://cardano-mainnet.blockfrost.io/api/v0`,
put the blockfrost.io key back in `BLOCKFROST_API_KEY`, and redeploy.
