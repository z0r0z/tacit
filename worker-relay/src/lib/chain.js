// viem clients + the minimal ABIs the relay calls on-chain.

import { createPublicClient, createWalletClient, custom, fallback, http, getAddress } from 'viem';
import { mainnet } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { CFG, ADDR } from './config.js';
import { makeBaseFeeHistory } from './base-fee-history.js';
import { makeFailover } from './rpc-failover.js';

// Chain object: default to mainnet; for other chainIds viem still works with an
// explicit id override via the transport (the pool addresses drive correctness, not chain metadata).
const chain = CFG.chainId === 1 ? mainnet : { ...mainnet, id: CFG.chainId };

// Reads go down the configured endpoints in order: a single provider going slow or rate-limiting
// otherwise aborts the whole cycle, and for reflection that discards an already-paid proof. An endpoint that is over its
// quota, rate limited or down is put aside for a while (and said in the log, host only) rather than asked first on every
// call; lib/rpc-failover.js has the rules. Each endpoint is asked once with an 8 s timeout: the failover is the retry.
export const rpcFailover = makeFailover(
  CFG.rpcUrls.map((url) => ({ url, request: http(url, { timeout: 8_000, retryCount: 0 })({ chain }).request })),
  { log: (line) => console.warn(line) },
);
const transport = custom({ request: rpcFailover.request }, { retryCount: 1 });
// Settle txs go out via a PRIVATE endpoint (Flashbots Protect) so the proof never hits the public mempool —
// otherwise a searcher copies it, lands it first as msg.sender to steal the bound fee, and reverts our tx.
// Receipts are still polled on publicClient (the tx is private only until it's mined).
const settleTransport = CFG.settleRpcUrl ? http(CFG.settleRpcUrl) : transport;

export const publicClient = createPublicClient({ chain, transport });
// The last day's base fees, read once and shared by the stages of one process (lib/gas-pace.js measures a price against them).
export const baseFeeHistory = makeBaseFeeHistory(publicClient);

// The live gas price in gwei when it is above MAX_GAS_GWEI, else null (also null when the guard is off or the price
// cannot be read, so a flaky RPC never stalls a lane).
// The live gas price when it is above `capGwei` (MAX_GAS_GWEI by default; the header feeder passes its own HEADER_MAX_GAS_GWEI), else null.
export async function gasAboveCap(capGwei = CFG.maxGasGwei) {
  if (!(capGwei > 0)) return null;
  try {
    const gwei = Number(await publicClient.getGasPrice()) / 1e9;
    return gwei > capGwei ? gwei : null;
  } catch { return null; }
}

// A SECOND opinion, deliberately not sharing the fallback list above. viem's fallback() sticks with the
// first endpoint that doesn't error, so as long as RPC_URL answers every call — receipts included — every
// read in a normal cycle goes through it alone; the public fallbacks are all reachability insurance, not a
// disagreement check. The reflection cursor is unrewindable once acked, so before advancing it, cross-check
// against an endpoint that was never party to the submission.
export const verifyClient = createPublicClient({ chain, transport: http(CFG.reflectionVerifyRpcUrl) });

// `null` when no signing key is configured, rather than throwing at import.
//
// Not every service in this repo signs anything: the points indexer and the monitor read chain state and
// nothing else. Building a wallet unconditionally at module scope meant importing `publicClient` from here
// REQUIRED a private key, which is why RELAY_KEY ended up on services that have no use for it — including a
// public web service. A key's blast radius should be bounded by which boxes hold it, and that is only
// achievable if a keyless service can actually boot. Anything that genuinely signs has its key and is
// unaffected; anything that does not gets `null` and fails loudly at the point of use if it ever tries.
function walletFor(pk, tp = transport) {
  if (!pk) return null;
  const account = privateKeyToAccount(pk.startsWith('0x') ? pk : `0x${pk}`);
  return createWalletClient({ account, chain, transport: tp });
}
export const relayWallet = walletFor(CFG.relayKey);
export const settleWallet = walletFor(CFG.settleKey || CFG.relayKey, settleTransport);
// The same signer over each configured private endpoint, tried in order: one relay refusing a submission
// (stale validator, outage) would otherwise waste a proof the relay has already paid for.
export const settleWallets = [
  // retryCount 0: viem's default asks a failing endpoint three more times with a short delay, which a rate-limited endpoint counts as four requests; the settle relay's
  // rounds (and its one backoff retry for a rate limit) are the retries.
  ...(CFG.settleRpcUrls || []).map((url) => ({ url, wallet: walletFor(CFG.settleKey || CFG.relayKey, http(url, { retryCount: 0, timeout: 10_000 })) })),
  ...(CFG.settleAllowPublic ? [{ url: `${CFG.rpcUrl} (PUBLIC)`, wallet: walletFor(CFG.settleKey || CFG.relayKey, transport) }] : []),
].filter((e) => e.wallet);

// Every address the relay spends from, deduped — the set the monitor must watch and replenish must fund.
//
// SETTLE_KEY defaults to RELAY_KEY, so for a single-key deployment this is one entry and nothing changes.
// When they are split, though, the two roles diverge in a way that is easy to miss: the SETTLE wallet is
// `msg.sender` on every settle, so it is both the address that burns the gas AND the address the pool's
// `_payout` credits the fee to. The RELAY wallet pays for the maintenance lane — header attestation,
// reflection — which earns nothing at all.
//
// Watching or funding only one of them is therefore not a partial view, it is the wrong view: on a split
// deployment the settle wallet can be minutes from empty while the relay wallet looks healthy, and a
// replenish that tops up `relayWallet` refills the one that is not paying for settles. Both roles are
// named here so neither can be addressed by accident.
export const fundedWallets = (() => {
  const seen = new Map();
  for (const [role, w] of [['relay', relayWallet], ['settle', settleWallet]]) {
    if (!w) continue; // keyless service (points, monitor) — nothing to fund or watch here
    const addr = w.account.address.toLowerCase();
    const prior = seen.get(addr);
    if (prior) { prior.roles.push(role); continue; }
    // `publicWallet`: the same signer over the public read endpoints, for plain transfers and small treasury swaps that carry nothing a
    // searcher could take and that a private builder may leave unmined for minutes (a relay-wallet transfer sat unconfirmed for three
    // minutes on 2026-10-16 and was dropped). Settles stay on the private endpoints.
    seen.set(addr, { address: w.account.address, wallet: w, publicWallet: role === 'settle' ? walletFor(CFG.settleKey || CFG.relayKey) : w, roles: [role] });
  }
  return [...seen.values()];
})();

// Live ETH/USD (Chainlink). The relay's cost is gas × ETH price, so a hardcoded price misprices every job
// the moment ETH moves — overstating cost rejects profitable work, understating it relays at a loss. Cached
// ~1 min (the feed moves more slowly than that); falls back to the static CFG.ethPriceUsd if the read fails.
let _ethUsd = { at: 0, v: null };
export async function ethUsdPrice() {
  if (Date.now() - _ethUsd.at < 60_000 && _ethUsd.v) return _ethUsd.v;
  try {
    const { data } = await publicClient.call({ to: getAddress(ADDR.ethUsdFeed), data: '0xfeaf968c' }); // latestRoundData()
    const hex = String(data || '').replace(/^0x/, '');
    if (hex.length >= 128) {
      const answer = BigInt('0x' + hex.slice(64, 128)); // int256 answer (word[1]), 8 decimals
      if (answer > 0n) _ethUsd = { at: Date.now(), v: Number(answer) / 1e8 };
    }
  } catch { /* keep the last good price, else the static fallback */ }
  return _ethUsd.v ?? CFG.ethPriceUsd;
}

// ── ABIs (minimal) ──
// NOTE: knownReflectionDigest / lastRelayHeight are INTERNAL vars on the deployed pool — no public
// getter (calls revert). Read them by storage slot via readReflectionDigest() / readRelayHeight() below.
// Only attest/settle are external functions.
export const POOL_ABI = [
  { type: 'function', name: 'attestBitcoinStateProven', stateMutability: 'nonpayable', inputs: [{ type: 'bytes' }, { type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'settle', stateMutability: 'nonpayable', inputs: [{ type: 'bytes' }, { type: 'bytes' }, { type: 'bytes[]' }], outputs: [] },
  { type: 'function', name: 'attestedReflectionDigest', stateMutability: 'view', inputs: [], outputs: [{ type: 'bytes32' }] },
  // The Bitcoin block hash reflection has attested up to. The pool exposes no attested HEIGHT getter, so
  // the monitor resolves this through BitcoinLightRelay.blockHeight to compute the reflection lag.
  { type: 'function', name: 'attestedReflectionTip', stateMutability: 'view', inputs: [], outputs: [{ type: 'bytes32' }] },
  // Live counters (NOT "as of last attest" despite the name — these read the pool's current storage
  // directly, ConfidentialPool.sol:1031-1040). Cheap view calls the eth-state sidecar uses to log/sanity-
  // check freshness against; they are diagnostic only, not the sidecar's trigger (see eth-state-sidecar.js
  // header comment for why "crossOutCount changed" alone is the wrong gate for this protocol).
  { type: 'function', name: 'attestedCrossOutCount', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'attestedBitcoinConsumedCount', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
];

// Storage slot of ConfidentialPool.knownReflectionDigest (an internal var — no getter, so it is read
// by slot). RE-DERIVE THIS AFTER ANY POOL STORAGE CHANGE, do not trust a remembered number:
//   forge inspect src/ConfidentialPool.sol:ConfidentialPool storage-layout --json
// Current layout: 78 knownBitcoinRoot / 79 knownBitcoinSpentRoot / 80 knownBitcoinBurnRoot /
// 81 knownReflectionDigest. A stale value here is not cosmetic: this read is the idempotency check, so
// pointing it at the wrong slot makes "already attested" undetectable — the folder then re-proves the
// same batch and never acks, and the scan cursor stops advancing.
export const POOL_SLOT_REFLECTION_DIGEST = 81n;

export const ERC20_ABI = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
];

// Succinct vApp deposit(uint256) — tops up the network prover balance in PROVE.
export const VAPP_ABI = [
  { type: 'function', name: 'deposit', stateMutability: 'nonpayable', inputs: [{ type: 'uint256' }], outputs: [] },
];

// zQuoter (ADDR.zQuoter) has no single "auto, try everything" entrypoint — replenish.js's quote() calls
// BOTH of these and keeps whichever gives the better result:
//   buildBestSwap (0xe7798987) — single-pool, ready-to-fire callData + msgValue. Works for any pair with
//     direct PROVE liquidity (ETH, USDC) but NoRoute()s pairs whose liquidity sits behind the WETH hub.
//   buildBestSwapViaETHMulticall (a two-leg tokenIn->ETH->tokenOut route) — covers exactly that hub case
//     (wstETH, USDT -> PROVE verified 2026-09-23). Returns each leg's own Quote (`a`, `b`) plus `multicall`,
//     which is ALREADY the ready-to-fire zRouter calldata for both legs bundled together — same shape as
//     buildBestSwap's `callData` once renamed, so quote() can treat both candidates uniformly.
// Both exactOut=false (exact-in, optimize for highest amountOut) and exactOut=true (exact-out, optimize
// for lowest amountIn) are real call sites in replenish.js — see its comment for which.
export const ZQUOTER_ABI = [
  {
    type: 'function', name: 'buildBestSwap', stateMutability: 'view',
    inputs: [
      { name: 'to', type: 'address' }, { name: 'exactOut', type: 'bool' },
      { name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' },
      { name: 'swapAmount', type: 'uint256' }, { name: 'slippageBps', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
    ],
    outputs: [
      { name: 'best', type: 'tuple', components: [
        { name: 'source', type: 'uint8' }, { name: 'feeBps', type: 'uint256' },
        { name: 'amountIn', type: 'uint256' }, { name: 'amountOut', type: 'uint256' }] },
      { name: 'callData', type: 'bytes' }, { name: 'amountLimit', type: 'uint256' }, { name: 'msgValue', type: 'uint256' },
    ],
  },
  {
    type: 'function', name: 'buildBestSwapViaETHMulticall', stateMutability: 'view',
    inputs: [
      { name: 'to', type: 'address' }, { name: 'refundTo', type: 'address' }, { name: 'exactOut', type: 'bool' },
      { name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' },
      { name: 'swapAmount', type: 'uint256' }, { name: 'slippageBps', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
    ],
    outputs: [
      { name: 'a', type: 'tuple', components: [
        { name: 'source', type: 'uint8' }, { name: 'feeBps', type: 'uint256' },
        { name: 'amountIn', type: 'uint256' }, { name: 'amountOut', type: 'uint256' }] },
      { name: 'b', type: 'tuple', components: [
        { name: 'source', type: 'uint8' }, { name: 'feeBps', type: 'uint256' },
        { name: 'amountIn', type: 'uint256' }, { name: 'amountOut', type: 'uint256' }] },
      { name: 'calls', type: 'bytes[]' }, { name: 'multicall', type: 'bytes' }, { name: 'msgValue', type: 'uint256' },
    ],
  },
];

// zRouter (verified 0x0000…600e4) — fire the zQuoter callData via a raw tx (to: zRouter, data, value),
// or swapV4 directly for a known V4 pool. execute() is the generic passthrough.
export const ZROUTER_ABI = [
  {
    type: 'function', name: 'swapV4', stateMutability: 'payable',
    inputs: [
      { name: 'to', type: 'address' }, { name: 'exactOut', type: 'bool' }, { name: 'swapFee', type: 'uint24' },
      { name: 'tickSpace', type: 'int24' }, { name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' },
      { name: 'swapAmount', type: 'uint256' }, { name: 'amountLimit', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
    ],
    outputs: [{ name: 'amountIn', type: 'uint256' }, { name: 'amountOut', type: 'uint256' }],
  },
  { type: 'function', name: 'execute', stateMutability: 'payable', inputs: [{ name: 'target', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }], outputs: [{ type: 'bytes' }] },
  { type: 'function', name: 'multicall', stateMutability: 'payable', inputs: [{ type: 'bytes[]' }], outputs: [{ type: 'bytes[]' }] },
];

// BitcoinLightRelay — advanceTip(bytes) appends confirmed BTC headers; tipHeight() = confirmed height.
export const RELAY_ABI = [
  { type: 'function', name: 'tipHeight', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'tip', stateMutability: 'view', inputs: [], outputs: [{ type: 'bytes32' }] },
  { type: 'function', name: 'blockParent', stateMutability: 'view', inputs: [{ name: 'h', type: 'bytes32' }], outputs: [{ type: 'bytes32' }] },
  { type: 'function', name: 'blockWork', stateMutability: 'view', inputs: [{ name: 'h', type: 'bytes32' }], outputs: [{ type: 'uint256' }] },
  // Used by the monitor's on-chain reflection-lag fallback to resolve the pool's attested TIP HASH to a
  // height (the pool exposes no height getter). Returns 0 for a hash the relay has never seen.
  { type: 'function', name: 'blockHeight', stateMutability: 'view', inputs: [{ name: 'h', type: 'bytes32' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'advanceTip', stateMutability: 'nonpayable', inputs: [{ name: 'headers', type: 'bytes' }], outputs: [] },
];
export const HEADER_RELAY = getAddress(ADDR.headerRelay);

export const POOL = getAddress(ADDR.pool);
export const ROUTER = getAddress(ADDR.router);
export const VAPP = getAddress(ADDR.vApp);
export const PROVE = getAddress(ADDR.prove);
export const ZQUOTER = getAddress(ADDR.zQuoter);
export const ZROUTER = getAddress(ADDR.zRouter);

// `at` reads at a past state ({ blockNumber } or { blockTag }); left out, the latest.
export async function readPool(fn, args = [], at = {}) {
  return publicClient.readContract({ address: POOL, abi: POOL_ABI, functionName: fn, args, ...at });
}
// The pool's cross-out and consume counts, the two an attest must match (at `at`, else the latest), or null when they cannot be read.
export async function readPoolCounts(at = {}) {
  try {
    const [crossOuts, consumed] = await Promise.all([readPool('attestedCrossOutCount', [], at), readPool('attestedBitcoinConsumedCount', [], at)]);
    return { crossOuts: BigInt(crossOuts), consumed: BigInt(consumed) };
  } catch { return null; }
}

// The digest the pool has attested up to — the reflection-folder's idempotency check (skip a batch that
// is already on-chain, and recognise an "already attested" revert so it acks instead of looping).
// Prefer the view: it cannot drift when the pool's storage layout shifts. The slot read is a fallback for
// pools without `attestedReflectionDigest()`.
export async function readReflectionDigest(client = publicClient, blockNumber) {
  const at = blockNumber === undefined ? {} : { blockNumber };
  try {
    const d = await client.readContract({ address: POOL, abi: POOL_ABI, functionName: 'attestedReflectionDigest', ...at });
    if (d) return d;
  } catch { /* pre-getter pool — fall through to the pinned slot */ }
  return client.getStorageAt({ address: POOL, slot: `0x${POOL_SLOT_REFLECTION_DIGEST.toString(16)}`, ...at });
}

// What to WATCH, as opposed to what to sign with: fundedWallets, corrected by SETTLE_ADDRESS when this
// service does not hold the settle key.
//
// Without the key, `settleWallet` falls back to RELAY_KEY and fundedWallets reports one wallet carrying both
// roles — wrong, and silently so. SETTLE_ADDRESS says where the settle wallet really is, so the monitor can
// watch it with nothing but a public address. Replenish still needs the actual key to sign the swaps, so it
// keeps using fundedWallets.
// A read-only client for a chain other than the one CFG.chainId points at (points-indexer.js's multichain
// zRouter scan — mainnet, Base, Robinhood all run the same zRouter address). `rpcUrl` may name several
// endpoints, comma-separated: they are tried in order, so one provider throttling this address (Base's public
// node answers `request limit reached` under a long catch-up) does not stall that chain's scan.
export function clientForChain(chainId, rpcUrl) {
  const urls = String(rpcUrl || '').split(',').map((u) => u.trim()).filter(Boolean);
  if (!urls.length) throw new Error(`clientForChain: no RPC URL for chain ${chainId}`);
  const transport = urls.length === 1 ? http(urls[0]) : fallback(urls.map((u) => http(u)), { rank: false });
  return createPublicClient({ chain: { ...mainnet, id: chainId, name: `chain-${chainId}` }, transport });
}

export const watchedWallets = (() => {
  const out = fundedWallets.map((w) => ({ address: w.address, roles: [...w.roles] }));
  // A keyless watcher (the monitor) names the relay wallet by address.
  if (CFG.relayAddress && /^0x[0-9a-fA-F]{40}$/.test(CFG.relayAddress) && !out.some((w) => w.roles.includes('relay'))) out.push({ address: getAddress(CFG.relayAddress), roles: ['relay'] });
  const declared = CFG.settleAddress;
  if (!declared) return out;
  const addr = getAddress(declared);
  if (out.some((w) => w.address.toLowerCase() === addr.toLowerCase() && w.roles.includes('settle'))) return out;
  for (const w of out) w.roles = w.roles.filter((r) => r !== 'settle');
  const kept = out.filter((w) => w.roles.length);
  const existing = kept.find((w) => w.address.toLowerCase() === addr.toLowerCase());
  if (existing) existing.roles.push('settle');
  else kept.push({ address: addr, roles: ['settle'] });
  return kept;
})();
