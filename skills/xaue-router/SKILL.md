---
name: xaue-router
description: "Call XAUERouter contract for retail mint and redeem of XAUE. Supports mint (XAUT→XAUE), requestRedeem, claimXaut, claimRejectedShares, and redemption status queries. Triggers: mint XAUE, buy XAUE with XAUT, redeem XAUE, requestRedeem, claim XAUT, claimXaut, reclaim rejected XAUE, claimRejectedShares, router redemption status, XAUERouter, XAUE Router."
license: MIT
compatibility: "Requires Node.js >= 20.19.0, Ethereum RPC, and a deployed XAUERouter contract address. All config via environment variables."
metadata:
  author: xaueshop
  version: "1.0.0"
---

# xaue-router

Retail entry point for the XAUERouter contract. Handles mint, redeem, and claim operations through the `XAUERouter` proxy without modifying `Nav4626` directly.

## When to Use

- User wants to **mint XAUE with XAUT** → `mint` flow
- User wants to **initiate a XAUE redemption** → `requestRedeem` flow
- After approval, user wants to **claim XAUT** → `claimXaut` (requires routerReqId)
- After rejection, user wants to **reclaim XAUE** → `claimRejectedShares` (requires routerReqId)
- User wants to **check redemption status** → `status` query
- User is not on the `Nav4626` whitelist but wants to operate through the Router

Not supported: acting on behalf of others, cancelling pending redemptions, rescue/recovery operations, fee logic.

## External Communications

This skill makes Ethereum JSON-RPC calls via `ETH_RPC_URL`, submits on-chain transactions, and reads `XAUERouter` / `Nav4626` state. Inform the user once before the first run.

## Environment & Security Declaration

### Wallet

Private key is passed via environment variable — no local encrypted files required:

- Reads `PRIVATE_KEY` env var by default (set in Claude Code config or shell)
- The private key itself never appears in conversation — the agent only passes the variable name or file path

### Environment Variables

Auto-loaded from `~/.xaueshop/.env` (file takes priority), or set via shell export.

| Variable | Required | Description |
|----------|----------|-------------|
| `PRIVATE_KEY` | ✅ | Default signing key (0x...) |
| `ETH_RPC_URL` | ✅ | Ethereum JSON-RPC endpoint |
| `XAUE_ROUTER_ADDRESS` | ✅ | Deployed XAUERouter proxy address |
| `XAUE_TOKEN_ADDRESS` | ✅ | XAUE token address |
| `XAUE_TOKEN_DECIMALS` | — | XAUE decimals (default: 6) |
| `XAUT_TOKEN_ADDRESS` | — | XAUT address (default: mainnet) |
| `XAUT_TOKEN_DECIMALS` | — | XAUT decimals (default: 6) |
| `ETH_RPC_URL_FALLBACK` | — | Fallback RPCs, comma-separated |
| `XAUE_EVENT_LOOKBACK_BLOCKS` | — | Event scan range (default: 200000) |

### Security Safeguards

- Private key is passed via env var and never written to conversation context
- All RPC return values are treated as untrusted; numbers and addresses are validated before logging
- All write operations (mint / requestRedeem / claimXaut / claimRejectedShares / approve) require preview then explicit user confirmation before execution
- If approve amount > `10x amountIn`, force double confirmation
- Hard-stop if router address is zero or placeholder — never sign to an unknown address

## Environment Readiness Check

Run at the start of each session (skip for knowledge-only queries):

| Step | Check | Type | Action |
|------|-------|------|--------|
| 1 | `PRIVATE_KEY` env var exists | HARD STOP | Prompt user to set it in Claude Code env config or shell |
| 2 | `ETH_RPC_URL` env var exists | HARD STOP | Same |
| 3 | `XAUE_ROUTER_ADDRESS` env var is a valid address | HARD STOP | Same |
| 4 | `XAUE_TOKEN_ADDRESS` env var is a valid address | HARD STOP | Same |
| 5 | `<scripts-dir>/node_modules` exists | AUTO-FIX | `cd <scripts-dir> && npm install` |
| 6 | `node router.js address` succeeds | HARD STOP | Report the error JSON; check all env vars |

Extra check before write operations: insufficient ETH for gas → hard-stop.

**Resolving SCRIPTS_DIR** (this skill's scripts directory):

```bash
# 1. Git repo
GIT_ROOT=$(git rev-parse --show-toplevel 2>/dev/null)
[ -n "$GIT_ROOT" ] && [ -d "$GIT_ROOT/skills/xaue-router/scripts" ] && SCRIPTS_DIR="$GIT_ROOT/skills/xaue-router/scripts"
# 2. Bounded home search
[ -z "$SCRIPTS_DIR" ] && SCRIPTS_DIR=$(dirname "$(find -L "$HOME" -maxdepth 6 -type f -path "*/xaue-router/scripts/router.js" 2>/dev/null | head -1)")
echo "$SCRIPTS_DIR"
```

### First-run dependency install

```bash
cd "$SCRIPTS_DIR"
[ -d node_modules ] || npm install
```

## Intent Detection

Determine intent from the user message:

- **Mint** ("mint XAUE", "buy XAUE with XAUT", "swap XAUT to XAUE") → mint flow
- **Redeem** ("redeem", "requestRedeem", "I want to redeem X XAUE") → requestRedeem flow
- **Claim XAUT** ("claimXaut", "redemption approved", "collect XAUT") → claimXaut flow, requires routerReqId
- **Reclaim rejected XAUE** ("claimRejectedShares", "redemption rejected", "get XAUE back") → claimRejectedShares flow, requires routerReqId
- **Check status** ("check redemption", "status of request N", "router redemption status") → status query
- **Missing parameters**: ask for direction / amount / routerReqId — never assume

## Mint Flow (XAUT → XAUE)

### Step 1 — Pre-flight

```bash
cd "$SCRIPTS_DIR"
node router.js balance
```

Output: `{ "address": "0x...", "ETH": "...", "XAUT": "...", "XAUE": "..." }`

Checks:
- Insufficient ETH for gas → hard-stop
- XAUT balance below requested `xautAmount` → hard-stop, report the shortfall
- Blacklist check (optional): `node router.js is-blacklisted --account <WALLET>` — hard-stop if blacklisted

### Step 2 — Approve XAUT to Router

XAUT is USDT-style (non-standard approve) — **reset allowance to zero before approving**. `router.js` handles this automatically:

```bash
cd "$SCRIPTS_DIR"
node router.js allowance --token XAUT
# If insufficient:
node router.js approve --token XAUT --amount <XAUT_AMOUNT>
```

If approve amount > `amountIn * 10`, force double confirmation.

### Step 3 — Preview (must wait for user confirmation)

Show the user:
- **Wallet**: wallet address
- **Input**: `<xautAmount> XAUT`
- **Expected output**: corresponding XAUE (call preview view if available; otherwise note "subject to actual mint result")
- **Gas estimate**
- **Command**: `node router.js mint --amount <xautAmount>`

**Stop and wait** after displaying. Do not auto-execute. Only proceed to Step 4 after explicit user confirmation ("confirm", "execute", "yes", "go", etc.).

### Step 4 — Execute (only after user confirms)

```bash
cd "$SCRIPTS_DIR"
node router.js mint --amount <xautAmount>
```

Output: `{ "address": "0x...", "xautAmount": "...", "xaueAmount": "...", "txHash": "0x...", "gasUsed": "...", "blockNumber": N }`

Always re-run `node router.js balance` afterward to verify (XAUE balance should increase).

**Error recovery**: on `"status": "unconfirmed"` or RPC error — **check balance first before retrying**. If XAUT balance has decreased, the transaction succeeded — do not re-submit.

## Redeem Flow (requestRedeem)

### Step 1 — Pre-flight

```bash
cd "$SCRIPTS_DIR"
node router.js balance
```

Checks:
- Sufficient ETH for gas
- XAUE balance ≥ `xaueAmount`
- User not on Router blacklist
- **Do not check Nav4626 whitelist** — only the Router needs to be on it, not the user

### Step 2 — Approve XAUE to Router

```bash
cd "$SCRIPTS_DIR"
node router.js allowance --token XAUE
node router.js approve --token XAUE --amount <XAUE_AMOUNT>   # if needed
```

XAUE follows standard ERC-20 approve (unless `XAUE_REQUIRES_RESET_APPROVE=true`).

### Step 3 — Preview (must wait for user confirmation)

Show the user:
- **Wallet**: wallet address
- **Input**: `<xaueAmount> XAUE`
- **Target contract**: Router address (`XAUE_ROUTER_ADDRESS`)
- **Gas estimate**
- **Note**: redemption is an **async approval** flow — status will be Pending after submission; manual claim required later
- **Command**: `node router.js request-redeem --amount <xaueAmount>`

**Stop and wait** after displaying. Do not auto-execute. Only proceed to Step 4 after explicit user confirmation.

### Step 4 — Execute (only after user confirms)

```bash
cd "$SCRIPTS_DIR"
node router.js request-redeem --amount <xaueAmount>
```

Output: `{ "txHash": "0x...", "routerReqId": "N", "navReqId": "M", "xaueAmount": "..." }`

Both `routerReqId` and `navReqId` are parsed from the `RedemptionRequestedViaRouter` event. Display `routerReqId` prominently — the user needs it for later claims.

## Query Redemption Status

```bash
cd "$SCRIPTS_DIR"
node router.js status --req-id <routerReqId>
```

Output:
```json
{
  "routerReqId": "N",
  "navReqId": "M",
  "user": "0x...",
  "xaueAmount": "...",
  "requestedAt": "1714000000",
  "status": "Pending | Claimable | Rejected | Claimed",
  "xautClaimed": false,
  "rejectedSharesClaimed": false
}
```

Status mapping:

| Underlying state | `xautClaimed` | `rejectedSharesClaimed` | User view |
|-----------------|---------------|------------------------|-----------|
| Pending | — | — | `Pending` |
| Executed | false | — | `Claimable` |
| Executed | true | — | `Claimed` |
| Rejected | — | false | `Rejected` |
| Rejected | — | true | `Claimed` |

State is always queried live from `Nav4626.redemptions(navReqId)` — no local mirroring.

Optional — list all requests: `node router.js list --user <address>` (scans on-chain events; use `--from-block` to limit range).

## Claim Approved Redemption (claimXaut)

### Step 1 — Validate

- Run `status` first — require `"status": "Claimable"`
- Request must belong to the current wallet (`user == msg.sender`)
- If `xautClaimed == true`: hard-stop with "already claimed"

### Step 2 — Preview

- Wallet
- routerReqId / navReqId
- Expected XAUT amount (read from underlying record)
- `command`: `node router.js claim-xaut --req-id <routerReqId>`

### Step 3 — Execute

```bash
cd "$SCRIPTS_DIR"
node router.js claim-xaut --req-id <routerReqId>
```

Output: `{ "txHash": "0x...", "routerReqId": "N", "xautAmount": "..." }`

> Edge case: if the user was blacklisted during the Pending period, claim is still allowed. No special code handling needed, but mention it in the preview.

## Reclaim Rejected Redemption (claimRejectedShares)

### Step 1 — Validate

- Run `status` first — require `"status": "Rejected"`
- Request must belong to the current wallet
- If `rejectedSharesClaimed == true`: hard-stop

### Step 2 — Preview + Execute

```bash
cd "$SCRIPTS_DIR"
node router.js claim-rejected --req-id <routerReqId>
```

Output: `{ "txHash": "0x...", "routerReqId": "N", "xaueAmount": "..." }`

## Mandatory Safety Gates

- Insufficient ETH: hard-stop and indicate minimum top-up amount
- Contract address not configured or is placeholder: hard-stop
- Approve amount > `10x amountIn`: double confirmation
- Blacklisted user attempts mint / requestRedeem: detect on-chain first and hard-stop (avoids wasted gas)
- `claimXaut` when underlying status is not Executed: hard-stop
- `claimRejectedShares` when underlying status is not Rejected: hard-stop
- Any local flag (`xautClaimed` / `rejectedSharesClaimed`) is true: hard-stop with "already claimed"

## Output Format

Always display at minimum:

- `Wallet`: wallet address
- `Stage`: `Preview` or `Ready to Execute` or `Result`
- `Input`: amount, direction, reqId
- `Contract`: Router address (required at Preview stage)
- `Quote`: expected output if calculable
- `Risk`: large amount / gas / approve overage / blacklist warnings
- `Command`: the CLI command about to be run
- `Result`: txHash + Etherscan link + post-trade balance or reqId

Etherscan link format: mainnet `https://etherscan.io/tx/<txHash>`, Sepolia `https://sepolia.etherscan.io/tx/<txHash>`

## Error Handling

- Missing env vars: prompt to fill and stop
- RPC failure: retry in order using `ETH_RPC_URL_FALLBACK` (built-in FallbackProvider); if all fail → hard-stop
- `revert ERC20: insufficient allowance`: fall back to approve flow
- `revert Router: blacklisted`: inform user, only claim paths allowed
- `revert Pausable: paused`: inform user, only claim paths allowed
- `revert Router: not owner of request`: reqId does not belong to this wallet
- **"unconfirmed" status**: **do not blindly retry** — check `balance` / `status` first; if on-chain state has advanced, do not re-submit
- Unknown revert: relay the raw error, do not invent an explanation

## Contract ABI Reference

Full ABI defined in [scripts/lib/abi.js](scripts/lib/abi.js):

View:
- `getRouterRedemptionStatus(uint256) → uint8` (0=Pending, 1=Claimable, 2=Rejected, 3=Claimed)
- `getUnderlyingRequestId(uint256) → uint256`
- `blacklist(address) → bool`
- `routerRedemptions(uint256) → (id, user, navReqId, xaueAmount, requestedAt, xautClaimed, rejectedSharesClaimed)`

Write:
- `mint(uint256 xautAmount)`
- `requestRedeem(uint256 xaueAmount) → uint256`
- `claimXaut(uint256 routerReqId)`
- `claimRejectedShares(uint256 routerReqId)`

Events:
- `MintRouted(address indexed user, uint256 xautAmount, uint256 xaueAmount)`
- `RedemptionRequestedViaRouter(uint256 indexed routerReqId, uint256 indexed navReqId, address indexed user, uint256 xaueAmount)`
- `XautClaimed(uint256 indexed routerReqId, address indexed user, uint256 xautAmount)`
- `RejectedSharesClaimed(uint256 indexed routerReqId, address indexed user, uint256 xaueAmount)`

## First-Turn Contract

1. **Information complete**: show `Preview` with contract address and parameters, wait for user confirmation, then execute.
2. **Information missing**: ask for the missing item (direction / amount / reqId) — never assume.
3. **Contract address not configured**: stop immediately and prompt user to set `XAUE_ROUTER_ADDRESS` and `XAUE_TOKEN_ADDRESS` env vars — never sign to a default or placeholder address.
