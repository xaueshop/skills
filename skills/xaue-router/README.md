# xaue-router

Mint and redeem XAUE tokens via the XAUERouter contract directly from your AI assistant.

## Prerequisites

- Node.js >= 20.19.0
- An Ethereum wallet private key with ETH (gas) and XAUT

## Installation

```bash
cd skills/xaue-router/scripts
npm install
```

## Configuration

### Mainnet

Only one environment variable is required:

| Variable | Description |
|----------|-------------|
| `PRIVATE_KEY` | Wallet private key (0x...) |

All contract addresses and the RPC endpoint default to mainnet values. Set `ETH_RPC_URL` to a dedicated node for production reliability (a public fallback is used otherwise):

| Provider | Free tier | URL format |
|----------|-----------|------------|
| [Alchemy](https://alchemy.com) | 300M CU/month | `https://eth-mainnet.g.alchemy.com/v2/<KEY>` |
| [Infura](https://infura.io) | 100K req/day | `https://mainnet.infura.io/v3/<KEY>` |

### Claude Code (skill usage)

On first run, the skill auto-creates a config template at `~/.xaueshop/.env`:

```bash
node router.js balance
# → ~/.xaueshop/.env not found — created a template.
#    Edit the file and fill in the values, then retry.
```

For mainnet, only `PRIVATE_KEY` is required. No `export` or `source` needed — the file is loaded automatically on every run.

Then tell your AI assistant:

> "Mint 10 XAUE" or "Redeem 5 XAUE" or "Check my redemption status for request 3"

## CLI Reference

```bash
cd scripts

node router.js balance
node router.js allowance --token XAUT|XAUE
node router.js approve   --token XAUT|XAUE --amount N
node router.js mint      --amount N
node router.js request-redeem --amount N
node router.js status    --req-id N
node router.js claim-xaut    --req-id N
node router.js claim-rejected --req-id N
node router.js list      [--user 0x...] [--from-block N]
node router.js is-blacklisted --account 0x...
node router.js paused
node router.js config-show
```

All commands emit single-line JSON to stdout; errors go to stderr with a non-zero exit code.

## Tests

```bash
cd scripts
npm test
```
