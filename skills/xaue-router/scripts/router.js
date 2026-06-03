#!/usr/bin/env node
/**
 * router.js — CLI for calling the XAUERouter contract.
 *
 * Commands (all emit single-line JSON on stdout; errors go to stderr):
 *   address                                       — wallet address
 *   balance                                       — ETH / XAUT / XAUE balances
 *   allowance      --token XAUT|XAUE              — ERC-20 allowance to router
 *   approve        --token XAUT|XAUE --amount N   — approve router (auto reset for USDT-like)
 *   is-blacklisted --account 0x...                — router blacklist state
 *   paused                                        — router pause state
 *   config-show                                   — dump resolved config (read-only)
 *
 *   mint           --amount N                     — XAUT -> XAUE via router
 *   request-redeem --amount N                     — burn XAUE, create redemption request
 *   status         --req-id N                     — user-visible redemption status
 *   request        --req-id N                     — full routerRedemptions() row
 *   claim-xaut     --req-id N                     — claim XAUT after approval
 *   claim-rejected --req-id N                     — claim XAUE after rejection
 *   list           [--user 0x] [--from-block N]   — scan RedemptionRequestedViaRouter events
 *
 * Common flags:
 *   --json            force machine-readable output (default)
 *
 * All write ops wait for 1 confirmation and return { txHash, status, gasUsed, ... }.
 */

import process from 'node:process';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import {
  Contract,
  formatUnits,
  parseUnits,
  ZeroAddress,
  isAddress,
} from 'ethers';
import { ROUTER_ABI, ERC20_ABI, ROUTER_STATUS, ROUTER_STATUS_CODES, applySlippage, quoteForMint, quoteForRedeem } from './lib/abi.js';
import { loadConfig, tokenSpec } from './lib/config.js';
import { createProvider } from './lib/provider.js';
import { createSigner } from './lib/signer.js';
import { parseArgs } from './lib/cli.js';

export { parseArgs };

const ENV_TEMPLATE = [
  '# xaue-router configuration',
  '',
  '# Required: wallet private key',
  'PRIVATE_KEY=REPLACE_ME',
  '',
  '# Optional: Ethereum RPC endpoint',
  '# Defaults to a public node if not set (rate-limited, not recommended for production)',
  '# ETH_RPC_URL=https://mainnet.infura.io/v3/<key>',
  '',
  '# Optional: contract address overrides (mainnet defaults are built-in)',
  '# XAUE_ROUTER_ADDRESS=0x...',
  '# XAUE_TOKEN_ADDRESS=0x...',
  '# XAUE_TOKEN_DECIMALS=18',
  '# XAUT_TOKEN_ADDRESS=0x...',
  '# XAUT_TOKEN_DECIMALS=6',
].join('\n') + '\n';

// Load ~/.xaueshop/.env — file is authoritative, overwrites process.env.
// If the file does not exist, create a template and exit.
(function loadEnv() {
  const envDir  = join(homedir(), '.xaueshop');
  const envFile = join(envDir, '.env');

  if (!existsSync(envFile)) {
    mkdirSync(envDir, { recursive: true, mode: 0o700 });
    writeFileSync(envFile, ENV_TEMPLATE, { mode: 0o600 });
    process.stdout.write(
      `~/.xaueshop/.env not found — created a template.\n` +
      `Edit ${envFile} and fill in the values, then retry.\n`,
    );
    process.exit(0);
  }

  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
})();

// --------------------------------------------------------------------------
// Context builder
// --------------------------------------------------------------------------

async function buildContext({ needSigner }) {
  const cfg = loadConfig();
  const provider = createProvider();
  const signer = needSigner ? await createSigner({}, provider) : null;

  const routerAddr = cfg.contracts.router;
  const router = new Contract(routerAddr, ROUTER_ABI, signer ?? provider);
  const xaut = new Contract(cfg.tokens.XAUT.address, ERC20_ABI, signer ?? provider);
  const xaue = new Contract(cfg.tokens.XAUE.address, ERC20_ABI, signer ?? provider);

  return { cfg, provider, signer, router, xaut, xaue, routerAddr };
}

function tokenContract(ctx, symbol) {
  const t = tokenSpec(ctx.cfg, symbol);
  if (symbol === 'XAUT') return { contract: ctx.xaut, decimals: t.decimals };
  if (symbol === 'XAUE') return { contract: ctx.xaue, decimals: t.decimals };
  throw new Error(`Unknown token "${symbol}"`);
}

async function walletAddress(ctx) {
  if (!ctx.signer) throw new Error('walletAddress: signer required');
  return (ctx.signer.address ?? await ctx.signer.getAddress());
}

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------

function toJsonPrintable(v) {
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.map(toJsonPrintable);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = toJsonPrintable(v[k]);
    return o;
  }
  return v;
}

function emit(obj) {
  process.stdout.write(JSON.stringify(toJsonPrintable(obj)) + '\n');
}

function needsResetApprove(cfg, symbol) {
  return Boolean(cfg.token_rules?.[symbol]?.requires_reset_approve);
}

async function waitOk(tx, label) {
  const rec = await tx.wait(1);
  if (!rec || rec.status !== 1) throw new Error(`${label}: transaction reverted (${tx.hash})`);
  return {
    txHash: tx.hash,
    gasUsed: rec.gasUsed,
    blockNumber: rec.blockNumber,
  };
}

// --------------------------------------------------------------------------
// Read commands
// --------------------------------------------------------------------------

async function cmdAddress(args) {
  const ctx = await buildContext({ needSigner: true });
  emit({ address: await walletAddress(ctx) });
}

async function cmdBalance(args) {
  const ctx = await buildContext({ needSigner: true });
  const addr = await walletAddress(ctx);
  const [eth, xautBal, xaueBal] = await Promise.all([
    ctx.provider.getBalance(addr),
    ctx.xaut.balanceOf(addr),
    ctx.xaue.balanceOf(addr),
  ]);
  emit({
    address: addr,
    ETH: formatUnits(eth, 18),
    XAUT: formatUnits(xautBal, ctx.cfg.tokens.XAUT.decimals),
    XAUE: formatUnits(xaueBal, ctx.cfg.tokens.XAUE.decimals),
  });
}

async function cmdAllowance(args) {
  if (!['XAUT', 'XAUE'].includes(args.token)) throw new Error('--token must be XAUT or XAUE');
  const ctx = await buildContext({ needSigner: true });
  const addr = await walletAddress(ctx);
  const { contract, decimals } = tokenContract(ctx, args.token);
  const raw = await contract.allowance(addr, ctx.routerAddr);
  emit({
    address: addr,
    token: args.token,
    spender: ctx.routerAddr,
    allowance: formatUnits(raw, decimals),
    allowanceRaw: raw,
  });
}

async function cmdIsBlacklisted(args) {
  if (!args.account || !isAddress(args.account)) throw new Error('--account must be a valid address');
  const ctx = await buildContext({ needSigner: false });
  const flag = await ctx.router.blacklist(args.account);
  emit({ account: args.account, blacklisted: Boolean(flag) });
}

async function cmdPaused(args) {
  const ctx = await buildContext({ needSigner: false });
  let paused = false;
  try { paused = Boolean(await ctx.router.paused()); }
  catch { /* Router might not expose paused() if not Pausable */ paused = null; }
  emit({ paused });
}

async function cmdConfigShow() {
  const cfg = loadConfig();
  emit({
    contracts: cfg.contracts,
    tokens: cfg.tokens,
    token_rules: cfg.token_rules,
    event_scan: cfg.event_scan,
  });
}

// --------------------------------------------------------------------------
// Approve (handles USDT-style reset)
// --------------------------------------------------------------------------

async function cmdApprove(args) {
  if (!['XAUT', 'XAUE'].includes(args.token)) throw new Error('--token must be XAUT or XAUE');
  if (!args.amount) throw new Error('--amount is required');

  const ctx = await buildContext({ needSigner: true });
  const addr = await walletAddress(ctx);
  const { contract, decimals } = tokenContract(ctx, args.token);
  const amountRaw = parseUnits(String(args.amount), decimals);

  const events = [];
  if (needsResetApprove(ctx.cfg, args.token)) {
    const current = await contract.allowance(addr, ctx.routerAddr);
    if (current > 0n) {
      const reset = await contract.approve(ctx.routerAddr, 0n);
      events.push({ step: 'reset', ...(await waitOk(reset, 'approve reset')) });
    }
  }
  const tx = await contract.approve(ctx.routerAddr, amountRaw);
  const receipt = await waitOk(tx, 'approve');

  emit({
    address: addr,
    token: args.token,
    spender: ctx.routerAddr,
    amount: formatUnits(amountRaw, decimals),
    events,
    ...receipt,
  });
}

// --------------------------------------------------------------------------
// Mint
// --------------------------------------------------------------------------

async function cmdMint(args) {
  if (!args.amount) throw new Error('--amount is required');
  const ctx = await buildContext({ needSigner: true });
  const decimals = ctx.cfg.tokens.XAUT.decimals;
  const amount = parseUnits(String(args.amount), decimals);
  if (amount <= 0n) throw new Error('--amount must be greater than 0');
  const addr = await walletAddress(ctx);

  // Quick safety: blacklist + paused + XAUT balance + allowance
  const [isBlocked, pausedState, xautBal, allowance] = await Promise.all([
    ctx.router.blacklist(addr),
    ctx.router.paused().catch(() => false),
    ctx.xaut.balanceOf(addr),
    ctx.xaut.allowance(addr, ctx.routerAddr),
  ]);
  if (isBlocked) throw new Error('Router: sender is blacklisted — cannot mint');
  if (pausedState) throw new Error('Router: paused — cannot mint');
  if (xautBal < amount) throw new Error(`Insufficient XAUT balance (have ${formatUnits(xautBal, decimals)}, need ${args.amount})`);
  if (allowance < amount) throw new Error(`Insufficient allowance (have ${formatUnits(allowance, decimals)}); run approve first`);

  const xaueDecimals = ctx.cfg.tokens.XAUE.decimals;
  const q = await quoteForMint(ctx.router, amount, decimals, xaueDecimals, ctx.provider);
  const minXaueOut = q?.minXaueOut ?? 0n;

  const xaueBefore = await ctx.xaue.balanceOf(addr);
  const tx = await ctx.router.mint(amount, minXaueOut);
  const receipt = await waitOk(tx, 'mint');
  const xaueAfter = await ctx.xaue.balanceOf(addr);
  const xaueDelta = xaueAfter - xaueBefore;

  emit({
    address:      addr,
    xautAmount:   formatUnits(amount, decimals),
    xaueExpected: q ? formatUnits(q.xaueExpected, xaueDecimals) : null,
    xaueMinOut:   formatUnits(minXaueOut, xaueDecimals),
    xaueAmount:   formatUnits(xaueDelta, xaueDecimals),
    slippageBps:  q ? 30 : null,
    ...receipt,
  });
}

// --------------------------------------------------------------------------
// requestRedeem — parse routerReqId / navReqId from event
// --------------------------------------------------------------------------

async function cmdRequestRedeem(args) {
  if (!args.amount) throw new Error('--amount is required');
  const ctx = await buildContext({ needSigner: true });
  const decimals = ctx.cfg.tokens.XAUE.decimals;
  const amount = parseUnits(String(args.amount), decimals);
  if (amount <= 0n) throw new Error('--amount must be greater than 0');
  const addr = await walletAddress(ctx);

  const [isBlocked, pausedState, xaueBal, allowance] = await Promise.all([
    ctx.router.blacklist(addr),
    ctx.router.paused().catch(() => false),
    ctx.xaue.balanceOf(addr),
    ctx.xaue.allowance(addr, ctx.routerAddr),
  ]);
  if (isBlocked) throw new Error('Router: sender is blacklisted — cannot requestRedeem');
  if (pausedState) throw new Error('Router: paused — cannot requestRedeem');
  if (xaueBal < amount) throw new Error(`Insufficient XAUE balance (have ${formatUnits(xaueBal, decimals)}, need ${args.amount})`);
  if (allowance < amount) throw new Error(`Insufficient allowance; run approve first`);

  const xautDecimals = ctx.cfg.tokens.XAUT.decimals;
  const q = await quoteForRedeem(ctx.router, amount, xautDecimals, decimals, ctx.provider);
  const minXautOut = q?.minXautOut ?? 0n;

  const tx = await ctx.router.requestRedeem(amount, minXautOut);
  const rec = await tx.wait(1);
  if (!rec || rec.status !== 1) throw new Error(`requestRedeem: transaction reverted (${tx.hash})`);

  const iface = ctx.router.interface;
  let parsed = null;
  for (const log of rec.logs ?? []) {
    try {
      const d = iface.parseLog(log);
      if (d?.name === 'RedemptionRequestedViaRouter') { parsed = d.args; break; }
    } catch { /* foreign log; skip */ }
  }

  emit({
    address:      addr,
    xaueAmount:   formatUnits(amount, decimals),
    xautExpected: q ? formatUnits(q.xautExpected, xautDecimals) : null,
    xautMinOut:   formatUnits(minXautOut, xautDecimals),
    slippageBps:  q ? 30 : null,
    routerReqId:  parsed?.routerReqId ?? null,
    navReqId:     parsed?.navReqId ?? null,
    ...(parsed === null && { warning: 'routerReqId not found in logs — run `list` to locate your request' }),
    txHash:       tx.hash,
    gasUsed:      rec.gasUsed,
    blockNumber:  rec.blockNumber,
  });
}

// --------------------------------------------------------------------------
// status / request / list
// --------------------------------------------------------------------------

async function readRouterRequest(ctx, reqId) {
  const row = await ctx.router.routerRedemptions(reqId);
  return {
    id: row[0],
    user: row[1],
    navReqId: row[2],
    xaueAmount: row[3],
    requestedAt: row[4],
    xautClaimed: row[5],
    rejectedSharesClaimed: row[6],
  };
}

async function cmdStatus(args) {
  if (args.reqId == null) throw new Error('--req-id is required');
  const ctx = await buildContext({ needSigner: false });
  const reqId = BigInt(args.reqId);
  const [row, statusIdx] = await Promise.all([
    readRouterRequest(ctx, reqId),
    ctx.router.getRouterRedemptionStatus(reqId),
  ]);
  if (row.user === ZeroAddress) throw new Error(`Request ${args.reqId} does not exist`);

  const statusName = ROUTER_STATUS[Number(statusIdx)] ?? `Unknown(${statusIdx})`;
  emit({
    routerReqId: reqId,
    navReqId: row.navReqId,
    user: row.user,
    xaueAmount: formatUnits(row.xaueAmount, ctx.cfg.tokens.XAUE.decimals),
    xaueAmountRaw: row.xaueAmount,
    requestedAt: row.requestedAt,
    status: statusName,
    statusCode: Number(statusIdx),
    xautClaimed: row.xautClaimed,
    rejectedSharesClaimed: row.rejectedSharesClaimed,
  });
}

async function cmdRequest(args) {
  if (args.reqId == null) throw new Error('--req-id is required');
  const ctx = await buildContext({ needSigner: false });
  const row = await readRouterRequest(ctx, BigInt(args.reqId));
  if (row.user === ZeroAddress) throw new Error(`Request ${args.reqId} does not exist`);
  emit({
    routerReqId: row.id,
    user: row.user,
    navReqId: row.navReqId,
    xaueAmount: formatUnits(row.xaueAmount, ctx.cfg.tokens.XAUE.decimals),
    xaueAmountRaw: row.xaueAmount,
    requestedAt: row.requestedAt,
    xautClaimed: row.xautClaimed,
    rejectedSharesClaimed: row.rejectedSharesClaimed,
  });
}

async function cmdList(args) {
  const ctx = await buildContext({ needSigner: !args.user });
  const user = args.user || await walletAddress(ctx);
  if (!isAddress(user)) throw new Error(`Invalid --user address: ${user}`);

  const latest = await ctx.provider.getBlockNumber();
  const lookback = BigInt(ctx.cfg.event_scan?.default_lookback_blocks ?? 200000);
  const fromBlock = args.fromBlock ? BigInt(args.fromBlock) : BigInt(latest) - lookback;
  const from = fromBlock < 0n ? 0n : fromBlock;
  const MAX_SCAN_RANGE = 500_000n;
  if (BigInt(latest) - from > MAX_SCAN_RANGE) {
    throw new Error(
      `Block range too large (${BigInt(latest) - from} blocks). ` +
      `Use --from-block with a recent block number, or adjust event_scan.default_lookback_blocks.`,
    );
  }

  const filter = ctx.router.filters.RedemptionRequestedViaRouter(null, null, user);
  const events = await ctx.router.queryFilter(filter, Number(from), latest);

  const rows = events.map((e) => ({
    routerReqId: e.args?.routerReqId,
    navReqId: e.args?.navReqId,
    xaueAmount: formatUnits(e.args?.xaueAmount ?? 0n, ctx.cfg.tokens.XAUE.decimals),
    blockNumber: e.blockNumber,
    txHash: e.transactionHash,
  }));

  emit({ user, fromBlock: from, toBlock: BigInt(latest), count: rows.length, items: rows });
}

// --------------------------------------------------------------------------
// claim-xaut / claim-rejected
// --------------------------------------------------------------------------

async function cmdClaimXaut(args) {
  if (args.reqId == null) throw new Error('--req-id is required');
  const ctx = await buildContext({ needSigner: true });
  const addr = await walletAddress(ctx);
  const reqId = BigInt(args.reqId);

  const row = await readRouterRequest(ctx, reqId);
  if (row.user === ZeroAddress) throw new Error(`Request ${reqId} does not exist`);
  if (row.user.toLowerCase() !== addr.toLowerCase()) throw new Error('Request does not belong to this wallet');
  if (row.xautClaimed) throw new Error('XAUT already claimed for this request');

  const statusIdx = Number(await ctx.router.getRouterRedemptionStatus(reqId));
  if (statusIdx !== ROUTER_STATUS_CODES.Claimable) {
    throw new Error(`Request status is ${ROUTER_STATUS[statusIdx]}; must be Claimable to claim XAUT`);
  }

  const xautBefore = await ctx.xaut.balanceOf(addr);
  const tx = await ctx.router.claimXaut(reqId);
  const receipt = await waitOk(tx, 'claimXaut');
  const xautAfter = await ctx.xaut.balanceOf(addr);
  const delta = xautAfter - xautBefore;

  emit({
    address: addr,
    routerReqId: reqId,
    xautAmount: formatUnits(delta, ctx.cfg.tokens.XAUT.decimals),
    ...receipt,
  });
}

async function cmdClaimRejected(args) {
  if (args.reqId == null) throw new Error('--req-id is required');
  const ctx = await buildContext({ needSigner: true });
  const addr = await walletAddress(ctx);
  const reqId = BigInt(args.reqId);

  const row = await readRouterRequest(ctx, reqId);
  if (row.user === ZeroAddress) throw new Error(`Request ${reqId} does not exist`);
  if (row.user.toLowerCase() !== addr.toLowerCase()) throw new Error('Request does not belong to this wallet');
  if (row.rejectedSharesClaimed) throw new Error('Rejected XAUE already claimed for this request');

  const statusIdx = Number(await ctx.router.getRouterRedemptionStatus(reqId));
  if (statusIdx !== ROUTER_STATUS_CODES.Rejected) {
    throw new Error(`Request status is ${ROUTER_STATUS[statusIdx]}; must be Rejected to claim shares back`);
  }

  const xaueBefore = await ctx.xaue.balanceOf(addr);
  const tx = await ctx.router.claimRejectedShares(reqId);
  const receipt = await waitOk(tx, 'claimRejectedShares');
  const xaueAfter = await ctx.xaue.balanceOf(addr);
  const delta = xaueAfter - xaueBefore;

  emit({
    address: addr,
    routerReqId: reqId,
    xaueAmount: formatUnits(delta, ctx.cfg.tokens.XAUE.decimals),
    ...receipt,
  });
}

// --------------------------------------------------------------------------
// init — create ~/.xaueshop/.env template
// --------------------------------------------------------------------------

function cmdInit(args) {
  const envDir  = join(homedir(), '.xaueshop');
  const envFile = join(envDir, '.env');

  if (existsSync(envFile) && !args.force) {
    process.stdout.write(`~/.xaueshop/.env already exists. Use --force to overwrite.\n  ${envFile}\n`);
    return;
  }

  mkdirSync(envDir, { recursive: true, mode: 0o700 });
  writeFileSync(envFile, ENV_TEMPLATE, { mode: 0o600 });

  process.stdout.write(`Created ~/.xaueshop/.env\n  ${envFile}\n\nNext: edit the file and replace REPLACE_ME values.\n`);
}

// --------------------------------------------------------------------------
// Dispatch
// --------------------------------------------------------------------------

const HANDLERS = {
  'init':           cmdInit,
  'address':        cmdAddress,
  'balance':        cmdBalance,
  'allowance':      cmdAllowance,
  'approve':        cmdApprove,
  'is-blacklisted': cmdIsBlacklisted,
  'paused':         cmdPaused,
  'config-show':    cmdConfigShow,
  'mint':           cmdMint,
  'request-redeem': cmdRequestRedeem,
  'status':         cmdStatus,
  'request':        cmdRequest,
  'list':           cmdList,
  'claim-xaut':     cmdClaimXaut,
  'claim-rejected': cmdClaimRejected,
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const handler = HANDLERS[args.command];
  if (!handler) throw new Error(`Unhandled command: ${args.command}`);
  await handler(args);
}

main().catch((err) => {
  const payload = { error: err?.message || String(err) };
  if (err?.code) payload.code = err.code;
  process.stderr.write(JSON.stringify(payload) + '\n');
  process.exit(1);
});
