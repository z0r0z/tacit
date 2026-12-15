/* The browser owner of TacitBlocks v2's WASM wallet.
 *
 * This module intentionally keeps the binding behind a small page-facing
 * adapter.  The page supplies Ethereum reads, signatures and transactions;
 * the wallet seed, counters, scan and proof never leave this tab.
 */

import initWasm, { AssetTerms, Wallet, seedFromRoot, shortAddressMatches } from './tacit_wallet_v2.js';
import {
  V2_ASSETS, V2_CONTRACTS, V2_REGISTRY_SCHEME, VALUE_DECIMALS, V2_FORCE_DELAY_SECONDS, formatValue,
  v2Fetch, readV2Fee, readV2State, readV2PendingNotes, readV2Receipt, postV2Address, postV2Spend,
  postV2Forced,
} from './starfish-v2.js';

const UNIT = 10n ** 10n;
const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const ZERO20 = new Uint8Array(20);
const ZERO32 = new Uint8Array(32);
const WORD = (n) => BigInt(n).toString(16).padStart(64, '0');
const strip = (x) => x instanceof Uint8Array ? [...x].map((b) => b.toString(16).padStart(2, '0')).join('') : String(x || '').replace(/^0x/, '');
const hex = (x) => `0x${strip(x)}`;
const bytes = (x, size = null) => {
  if (x instanceof Uint8Array) {
    if (size != null && x.length !== size) throw new Error(`expected ${size} bytes`);
    return new Uint8Array(x);
  }
  const s = strip(x);
  if (!/^[0-9a-f]*$/i.test(s) || s.length % 2) throw new Error('malformed hexadecimal data');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  if (size != null && out.length !== size) throw new Error(`expected ${size} bytes`);
  return out;
};
const addr = (x) => WORD(`0x${strip(x).padStart(40, '0')}`);
const word = (x) => WORD(x);
const wordBytes = (x) => {
  const s = strip(x);
  if (s.length > 64) throw new Error('word is too long');
  return s.padStart(64, '0');
};
const concat = (...xs) => {
  const n = xs.reduce((a, x) => a + x.length, 0), out = new Uint8Array(n);
  let at = 0;
  for (const x of xs) { out.set(x, at); at += x.length; }
  return out;
};
const assetWord = (id) => word(id);
const tokenName = (id) => V2_ASSETS.find((x) => x.id === id)?.symbol || `asset ${id}`;
const now = () => Math.floor(Date.now() / 1000);
const json = (x) => { try { return JSON.parse(x); } catch { return []; } };

const SEL = Object.freeze({
  tokenOf: 'bae667bc', tac: '60a0d00d', switchedTac: 'e6fa71d8', dai: 'e0bab4c4', wsteth: 'd9fb643a',
  boxHash: '34ec6c91', pools: 'b5217bb4', capOf: '6cc6a48c', wstethCost: '20a67ade',
  commits: '47885781', frozen: '054f7d9c', noteRoot: 'aec543b9', height: '0ef26743',
  nonces: '7ecebe00', name: '06fdde03', domain: '3644e515', allowance: 'dd62ed3e',
  registryNonce: 'ed2a2d64', registryDomain: '3644e515', registryMeta: '7aa8b5ad',
  permit2Nonce: '927da105', registryTypeHash: 'fe04b106',
  deposit: 'c86a63b1', permit: 'e26b203f', daiPermit: '7eda8e7a', permit2: '0c560a84', ethWst: 'b0508348',
  force: '4965c9d5', reclaim: '1daa57fb',
});

let cfg = {};
let wasmOutput = null;
let wasmReady = null;
const instances = new Map();
const registered = new Set();

function rootBytes(root) {
  if (root instanceof Uint8Array) return bytes(root, 32);
  if (root instanceof ArrayBuffer) return bytes(new Uint8Array(root), 32);
  return bytes(root, 32);
}
function keyOf(root) { return [...rootBytes(root)].map((x) => x.toString(16).padStart(2, '0')).join(''); }
function configuredContracts() { return { ...V2_CONTRACTS, ...(globalThis.__tacitV2?.contracts || {}), ...(cfg.contracts || {}) }; }
function owner() {
  const value = typeof cfg.owner === 'function' ? cfg.owner() : cfg.owner;
  if (!/^0x[0-9a-f]{40}$/i.test(String(value || ''))) throw new Error('Connect an Ethereum wallet first.');
  return String(value).toLowerCase();
}
async function read(to, data) {
  if (typeof cfg.read !== 'function') throw new Error('The Ethereum wallet is not ready for v2.');
  return cfg.read(to, `0x${strip(data)}`);
}
async function readAt(to, data, blockTag = 'latest', chainId = Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1)) {
  if (typeof cfg.readAt === 'function') return cfg.readAt(to, `0x${strip(data)}`, blockTag, chainId);
  if (Number(chainId) === Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1) && blockTag === 'latest') return read(to, data);
  throw new Error('This page cannot read a settled v2 block on that chain.');
}
async function blockAt(blockTag = 'latest', chainId = Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1)) {
  if (typeof cfg.getBlock !== 'function') throw new Error('This page cannot read a settled v2 block yet.');
  return cfg.getBlock(blockTag, chainId);
}
function readWord(result, index = 0) {
  const s = strip(result);
  return BigInt(`0x${s.slice(index * 64, index * 64 + 64).padEnd(64, '0')}`);
}
// A chain read the wallet builds its keys and box addresses on: at least POOL_QUORUM endpoints must give the same word (`cfg.readEach`), and a
// failed read is an error, never a zero that would be remembered (a wrong token or box hash makes a box address nobody can recover).
async function readWordQuorum(to, selector) {
  if (typeof cfg.readEach === 'function') {
    const seen = new Map();
    for (const x of await cfg.readEach(to, `0x${selector}`)) {
      if (x == null || strip(x).length < 64) continue;
      const w = strip(x).slice(0, 64).toLowerCase();
      seen.set(w, (seen.get(w) || 0) + 1);
    }
    const [best, n] = [...seen.entries()].sort((x, y) => y[1] - x[1])[0] || [null, 0];
    if (n < POOL_QUORUM || seen.size > 1) throw new Error('Too few Ethereum endpoints agreed on a v2 contract setting. Try again in a minute; nothing was prepared.');
    return best;
  }
  const w = strip(await read(to, `0x${selector}`));
  if (w.length < 64) throw new Error('An Ethereum read of the v2 contracts failed. Nothing was prepared.');
  return w.slice(0, 64).toLowerCase();
}
async function readAddress(to, selector, fallback = null) {
  const a = `0x${(await readWordQuorum(to, selector)).slice(24)}`;
  if (fallback && fallback.toLowerCase() !== a) throw new Error(`The chain names ${a} where this page was configured with ${fallback}. Nothing was prepared.`);
  return a;
}
async function readBytes32(to, selector, fallback = null) {
  const w = await readWordQuorum(to, selector);
  if (fallback && strip(fallback).toLowerCase() !== w) throw new Error('The chain\'s box code hash is not the one this page expects. Nothing was prepared.');
  return bytes(`0x${w}`, 32);
}
async function chainInfo() {
  const c = configuredContracts();
  const fallback = {
    chain: c.chain,
    zap: c.zap,
    boxes: c.boxes,
    registry: c.registry,
    tac: c.tac || null,
    switchedTac: c.switchedTac || null,
    dai: c.dai || null,
    wsteth: c.wsteth || null,
    boxHash: c.boxHash || null,
  };
  const [tac, switchedTac, dai, wsteth, boxHash] = await Promise.all([
    readAddress(c.chain, SEL.tac, fallback.tac), readAddress(c.chain, SEL.switchedTac, fallback.switchedTac),
    readAddress(c.chain, SEL.dai, fallback.dai), readAddress(c.chain, SEL.wsteth, fallback.wsteth),
    readBytes32(c.boxes, SEL.boxHash, fallback.boxHash),
  ]);
  return { ...fallback, tac, switchedTac, dai, wsteth, boxHash };
}
async function initWallet() {
  if (!wasmReady) wasmReady = initWasm().then((x) => { wasmOutput = x; return x; });
  await wasmReady;
  return chainInfo();
}
function storageGet(k) { try { return globalThis.localStorage?.getItem(k) || null; } catch { return null; } }
let storageFailed = false;
function storageSet(k, v) { try { globalThis.localStorage?.setItem(k, v); return true; } catch { storageFailed = true; return false; } }
function countersKey(short) { return `tacit-v2-counters:${short}`; }
function restoreCounters(wallet, short) {
  try {
    const c = JSON.parse(storageGet(countersKey(short)) || 'null');
    if (Array.isArray(c) && c.length === 2) wallet.restoreCounters(BigInt(c[0]), Number(c[1]));
  } catch {}
}
function saveCounters(wallet, short) {
  try { const c = wallet.counters(); storageSet(countersKey(short), JSON.stringify([String(c[0]), String(c[1])])); } catch {}
}
function pendingKey(short) { return `tacit-v2-pending:${short}`; }
function pendingRead(short) {
  try {
    const rows = JSON.parse(storageGet(pendingKey(short)) || '[]');
    return Array.isArray(rows) ? rows.filter((x) => x && x.id && x.payload) : [];
  } catch { return []; }
}
function pendingWrite(short, rows) { return storageSet(pendingKey(short), JSON.stringify(rows.slice(-16))); }
function pendingPut(short, row) {
  const rows = pendingRead(short), key = String(row.id);
  const at = rows.findIndex((x) => String(x.id) === key);
  if (at >= 0) rows[at] = { ...rows[at], ...row };
  else rows.push(row);
  pendingWrite(short, rows);
  return rows;
}
function pendingDrop(short, id) {
  const rows = pendingRead(short).filter((x) => String(x.id) !== String(id));
  pendingWrite(short, rows);
  return rows;
}
function termsFor(asset, pool, shares) { return new AssetTerms(Number(asset), BigInt(pool), BigInt(shares)); }
// The pool's rate is read from several endpoints (`cfg.readEach(to, data)`: each endpoint's answer, those that failed left out), and which rate the page
// builds on depends on what it builds, because the two directions fail on opposite sides:
//  - a DEPOSIT takes the answer where a share is worth LEAST: an endpoint that names a dearer rate than the chain's would have the deposit buy fewer shares
//    than its amount is worth (the difference stays in the pool), while one that names a cheaper rate only makes the deposit stale, which the contract
//    refuses before it takes anything;
//  - a SEND or an EXIT turns the typed amount into shares at the rate and the block program pays any payout up to the shares' real worth, so a rate an
//    endpoint names too low has the user give up more shares than the amount needs (the difference stays in the pool, or is the payee's), and one named too
//    high makes a spend the block refuses. The rate only rises from block to block, so the answers that are honest differ by no more than the pool
//    gained between the blocks they are at: far less than POOL_AGREE_BPS (the page's own room for a rate rising before a deposit's block, at most 50 bps).
//    The page therefore asks the answers to agree within POOL_AGREE_BPS, and refuses to build when they do not; of those that agree it takes the dearest
//    (an endpoint a block behind is the one that is low). One endpoint can then only stop a spend, never move the rate it is built on by more than that.
// The fee ceiling (`checkFee`) and the payout the wallet shows read the same terms the shares were made from.
// With no `readEach` (a host with one endpoint) the one read is used; with it, fewer than two answers is refused.
const POOL_QUORUM = 2;
const POOL_AGREE_BPS = 50n;
const poolWorth = (asset, r) => { const t = new AssetTerms(Number(asset), readWord(r), readWord(r, 1)); try { return BigInt(t.paidOut(1_000_000_000n)); } finally { t.free?.(); } };
async function chainPool(asset, direction = 'deposit') {
  const c = configuredContracts(), key = assetWord(asset), data = `0x${SEL.pools}${key}`;
  let poolResult;
  if (typeof cfg.readEach === 'function') {
    const answers = (await cfg.readEach(c.chain, data)).filter((x) => x != null && strip(x).length >= 128);
    if (answers.length < POOL_QUORUM) throw said('Too few Ethereum endpoints answered for the page to trust the pool rate. Try again in a minute.');
    const worths = answers.map((r) => poolWorth(asset, r));
    const at = (better) => worths.reduce((best, w, i) => (better(w, worths[best]) ? i : best), 0);
    if (direction === 'spend') {
      const hi = at((a, b) => a > b), lo = at((a, b) => a < b);
      if ((worths[hi] - worths[lo]) * 10_000n > worths[hi] * POOL_AGREE_BPS) throw said('The network endpoints disagree about the pool. Try again in a minute.');
      poolResult = answers[hi];
    } else poolResult = answers[at((a, b) => a < b)];
  } else poolResult = await read(c.chain, data);
  const capResult = await read(c.chain, `0x${SEL.capOf}${key}`);
  return { asset: Number(asset), pool: readWord(poolResult), shares: readWord(poolResult, 1), cap: readWord(capResult) };
}
function amountBase(amount) { return BigInt(amount) * UNIT; }
function depositTuple(asset, spent, refund) {
  return [assetWord(asset), word(spent.depositShares()), word(spent.depositAmount()), wordBytes(hex(spent.body())), addr(refund)].join('');
}
function staticCall(selector, args) { return `0x${selector}${args.join('')}`; }
function dynamicBytes(data) {
  const s = strip(data), padded = s.padEnd(Math.ceil(s.length / 64) * 64, '0');
  return `${word(s.length / 2)}${padded}`;
}
function splitSig(sig) {
  const b = sig instanceof Uint8Array ? sig : bytes(sig);
  if (b.length !== 65) throw new Error('signature must be 65 bytes');
  let v = b[64]; if (v < 27) v += 27;
  if (v !== 27 && v !== 28) throw new Error('signature recovery id is invalid');
  return { v, r: `0x${[...b.slice(0, 32)].map((x) => x.toString(16).padStart(2, '0')).join('')}`, s: `0x${[...b.slice(32, 64)].map((x) => x.toString(16).padStart(2, '0')).join('')}` };
}
function permitData(asset, spent, refund, deadline, sig) {
  const d = depositTuple(asset, spent, refund), s = splitSig(sig);
  return staticCall(SEL.permit, [d, word(deadline), word(s.v), wordBytes(s.r), wordBytes(s.s)]);
}
function daiPermitData(asset, spent, refund, nonce, expiry, sig) {
  const d = depositTuple(asset, spent, refund), s = splitSig(sig);
  return staticCall(SEL.daiPermit, [d, word(nonce), word(expiry), word(s.v), wordBytes(s.r), wordBytes(s.s)]);
}
function permit2Data(asset, spent, refund, nonce, deadline, signature) {
  const d = depositTuple(asset, spent, refund), s = strip(signature);
  return `0x${SEL.permit2}${d}${word(nonce)}${word(deadline)}${word(256)}${dynamicBytes(s)}`;
}
function chainDepositData(asset, spent, refund) { return staticCall(SEL.deposit, [assetWord(asset), word(spent.depositShares()), word(spent.depositAmount()), wordBytes(hex(spent.body())), addr(refund)]); }
function ethWstethData(asset, spent, refund) { return staticCall(SEL.ethWst, [assetWord(asset), word(spent.depositShares()), word(spent.depositAmount()), wordBytes(hex(spent.body())), addr(refund)]); }
function forcedData(payload) { return `0x${SEL.force}${word(32)}${dynamicBytes(hex(payload))}`; }
function tokenFor(info, asset) {
  if (asset === 2) return info.tac || info.switchedTac;
  if (asset === 3) return info.dai;
  if (asset === 4) return info.wsteth;
  return null;
}
async function tokenMeta(token, fallback) {
  const [name, domain] = await Promise.all([
    read(token, `0x${SEL.name}`).then((x) => decodeAbiString(x)).catch(() => fallback),
    read(token, `0x${SEL.domain}`).then((x) => `0x${strip(x).slice(-64)}`).catch(() => null),
  ]);
  return { name, domain };
}
function decodeAbiString(data) {
  const s = strip(data), off = Number(BigInt(`0x${s.slice(0, 64) || '0'}`)) * 2, len = Number(BigInt(`0x${s.slice(off, off + 64) || '0'}`));
  return new TextDecoder().decode(bytes(`0x${s.slice(off + 64, off + 64 + len * 2)}`));
}
async function signErc2612({ token, name, owner: who, spender, value, nonce, deadline }) {
  if (typeof cfg.signErc2612 !== 'function') throw new Error('This wallet cannot sign an EIP-2612 permit.');
  return cfg.signErc2612({ token, name, owner: who, spender, value, nonce, deadline });
}
async function signTypedData(typed, who) {
  if (typeof cfg.signTypedData !== 'function') throw new Error('This wallet cannot sign a Permit2 approval.');
  return cfg.signTypedData(typed, who);
}
async function sendTx(tx) {
  if (typeof cfg.sendTx !== 'function') throw new Error('The Ethereum wallet is not ready for v2.');
  return cfg.sendTx(tx);
}
const EXODUS_REVEAL_DELAY = 3600;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function checkAbort(signal) { if (signal?.aborted) throw new DOMException('The exodus recovery was cancelled.', 'AbortError'); }
function blockNumber(block) {
  try { return BigInt(block?.number ?? block?.blockNumber ?? 0); } catch { return 0n; }
}
function blockTime(block) {
  try { return BigInt(block?.timestamp ?? 0); } catch { return 0n; }
}
function blockTag(number) { return `0x${BigInt(number).toString(16)}`; }
// The tokens a deployment's `bind` refuses a payout to (TAC, the TAC it switches to, DAI, wstETH): another deployment is not used without
// them, since a payout fit for this chain may be refused there and the commitment made for it could never be bound.
const OTHER_TOKENS = [['tac', 'tac'], ['switchedTac', 'switched_tac'], ['dai', 'dai'], ['wsteth', 'wsteth']];
function deploymentOf(value, needTokens = false) {
  const chainId = Array.isArray(value) ? value[0] : value?.chainId ?? value?.chain;
  const lander = Array.isArray(value) ? value[1] : value?.lander ?? value?.to ?? value?.address;
  const chain = Number(chainId);
  if (!Number.isSafeInteger(chain) || chain <= 0) throw new Error('An exodus deployment needs a chain id.');
  const d = { chainId: chain, lander: bytes(lander, 20) };
  if (needTokens) {
    d.tokens = OTHER_TOKENS.map(([camel, snake]) => {
      const t = value?.[camel] ?? value?.[snake] ?? value?.tokens?.[camel];
      if (t == null) throw new Error(`An exodus deployment on chain ${chain} needs its ${camel} address.`);
      return bytes(t, 20);
    });
  }
  return d;
}
// The deployments an exodus covers, pinned in the page: the primary landing contract (chain 1, `V2_CONTRACTS.chain`) is the wallet's own, and
// `PINNED_EXODUS_DEPLOYMENTS` lists every other one (chain id, landing contract, TAC, switched TAC, DAI, wstETH). A host's `exodusDeployments`
// may add to this list and never drop from it; whatever it adds, or a primary it changes, is a visible warning.
const PINNED_EXODUS_DEPLOYMENTS = Object.freeze([]);
function exodusCoverage() {
  const all = exodusDeployments(), pinned = new Set([`1:${V2_CONTRACTS.chain.toLowerCase()}`, ...PINNED_EXODUS_DEPLOYMENTS.map((d) => { const x = deploymentOf(d, true); return `${x.chainId}:${hex(x.lander)}`; })]);
  const warnings = [];
  for (const d of all) if (!pinned.has(`${d.chainId}:${hex(d.lander)}`)) warnings.push(`Deployment ${hex(d.lander)} on chain ${d.chainId} is not in this page's pinned list: it was added by the host.`);
  for (const k of pinned) if (!all.some((d) => `${d.chainId}:${hex(d.lander)}` === k)) warnings.push(`Pinned deployment ${k} is not covered by this wallet.`);
  return { count: all.length, deployments: all.map((d) => ({ chainId: d.chainId, lander: hex(d.lander) })), warnings };
}
function exodusDeployments() {
  const c = configuredContracts();
  const current = { chainId: Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1), lander: bytes(c.chain, 20) };
  const configured = typeof cfg.exodusDeployments === 'function' ? cfg.exodusDeployments() : cfg.exodusDeployments || globalThis.__tacitV2?.deployments || [];
  const out = [current], seen = new Set([`${current.chainId}:${hex(current.lander)}`]);
  for (const item of [...PINNED_EXODUS_DEPLOYMENTS, ...configured]) {
    const d = deploymentOf(item, true), key = `${d.chainId}:${hex(d.lander)}`;
    if (!seen.has(key)) { seen.add(key); out.push(d); }
  }
  return out;
}
// 108 bytes each, as the wallet takes them: the chain id (u64, big-endian), the landing contract and its TAC, switched TAC, DAI and wstETH
function deploymentAddresses(deployments) {
  const out = new Uint8Array(deployments.length * 108), view = new DataView(out.buffer);
  deployments.forEach((d, i) => {
    view.setBigUint64(i * 108, BigInt(d.chainId));
    out.set(d.lander, i * 108 + 8);
    d.tokens.forEach((t, k) => out.set(t, i * 108 + 28 + 20 * k));
  });
  return out;
}
// 45 bytes each, one for every deployment in the order of the commit calls: chain id (u64), landing contract, commits(c) (u64), the block's time (u64), frozen() (one byte)
function exodusReadings(reads) {
  const out = new Uint8Array(reads.length * 45), view = new DataView(out.buffer);
  reads.forEach((r, i) => {
    const at = i * 45;
    view.setBigUint64(at, BigInt(r.deployment.chainId));
    out.set(r.deployment.lander, at + 8);
    view.setBigUint64(at + 28, BigInt(r.committed));
    view.setBigUint64(at + 36, BigInt(r.now));
    out[at + 44] = r.frozen ? 1 : 0;
  });
  return out;
}
function sentHash(sent) {
  if (typeof sent === 'string') return sent;
  return sent?.hash || sent?.txHash || sent?.transactionHash || null;
}
async function sendExodusTx(call, options = {}) {
  const chainId = Number(call.chainId), tx = { to: call.to, data: call.data, value: 0n, chainId, label: options.label };
  const sent = typeof cfg.sendChainTx === 'function' ? await cfg.sendChainTx(tx) : await sendTx(tx);
  const hash = sentHash(sent), receipt = hash && typeof cfg.waitTx === 'function' ? await cfg.waitTx(hash, chainId) : sent?.receipt || null;
  return { chainId, to: call.to, data: call.data, hash, receipt };
}
async function settledBlock(deployment, minimum, confirmations, signal) {
  for (;;) {
    checkAbort(signal);
    const latest = await blockAt('latest', deployment.chainId), tip = blockNumber(latest), need = BigInt(minimum || 0) + BigInt(confirmations);
    if (tip >= need && tip >= BigInt(confirmations)) {
      const at = tip - BigInt(confirmations), block = await blockAt(blockTag(at), deployment.chainId);
      if (blockNumber(block) === at || blockNumber(block) === 0n && at === 0n) return { tag: blockTag(at), block };
    }
    await pause(1000);
  }
}
async function exodusReads(wallet, calls, minimumByChain, options) {
  const confirmations = Number(options.confirmations ?? cfg.exodusConfirmations ?? 2);
  for (;;) {
    checkAbort(options.signal);
    const rows = await Promise.all(calls.map(async (call) => {
      const d = deploymentOf(call), settled = await settledBlock(d, minimumByChain.get(d.chainId) || 0n, confirmations, options.signal);
      const commitment = `0x${strip(call.data).slice(-64)}`;
      const [committed, frozen] = await Promise.all([
        readAt(call.to, `0x${SEL.commits}${commitment.slice(2)}`, settled.tag, d.chainId),
        readAt(call.to, `0x${SEL.frozen}`, settled.tag, d.chainId),
      ]);
      return { deployment: d, tag: settled.tag, block: settled.block, committed: readWord(committed), now: blockTime(settled.block), frozen: readWord(frozen) !== 0n };
    }));
    const ready = rows.every((r) => r.committed > 0n && r.committed < r.now) && rows[0]?.frozen;
    if (ready) return rows;
    options.onStage?.('settling', { reads: rows });
    await pause(Number(options.pollMs ?? 10_000));
  }
}
// The contract keeps the EARLIEST commitment a seed made on a deployment: a later commit to another address would lose to an earlier one that
// anyone can reveal once the keys are out. So the page remembers the first payout address a seed committed to and refuses any other.
function exodusPayoutKey(short) { return `tacit-v2-exodus-payout:${short}`; }
function checkExodusPayout(stored, to) {
  const was = String(stored || '').toLowerCase(), now = String(to).toLowerCase();
  if (was && was !== now) throw new Error(`This v2 key already committed its recovery to ${was}. The chain pays the earliest commitment, so a new commitment to ${now} cannot replace it. Recover to ${was}, or use a different v2 key. Nothing was sent.`);
}
async function exodus(wallet, payout, options = {}) {
  const to = bytes(payout || owner(), 20), deployments = exodusDeployments(), elsewhere = deploymentAddresses(deployments.slice(1));
  const payoutKey = exodusPayoutKey(wallet.shortAddress());
  checkExodusPayout(storageGet(payoutKey), hex(to));
  const rawCalls = json(wallet.exodusCommitCalls(to, elsewhere));
  const calls = rawCalls.map((call, i) => ({ ...call, chainId: deployments[i]?.chainId }));
  if (!calls.length || calls.length !== deployments.length) throw new Error('The v2 wallet could not build its exodus commit calls.');
  options.onStage?.('committing', { calls });
  storageSet(payoutKey, hex(to));
  const sent = [], minimumByChain = new Map();
  for (const call of calls) {
    const tx = await sendExodusTx(call, { label: `Commit v2 recovery on chain ${call.chainId}` });
    sent.push(tx);
    const n = blockNumber(tx.receipt);
    if (n) minimumByChain.set(Number(call.chainId), n > (minimumByChain.get(Number(call.chainId)) || 0n) ? n : minimumByChain.get(Number(call.chainId)));
  }
  options.onStage?.('reading', { commits: sent });
  const reads = await exodusReads(wallet, calls, minimumByChain, options);
  const target = reads[0].committed + BigInt(EXODUS_REVEAL_DELAY);
  for (;;) {
    checkAbort(options.signal);
    const block = await blockAt('latest', reads[0].deployment.chainId), timestamp = blockTime(block);
    if (timestamp >= target) break;
    options.onStage?.('waiting', { reads, target, timestamp });
    await pause(Number(options.pollMs ?? 10_000));
  }
  options.onStage?.('binding', { reads });
  const bind = hex(wallet.exodusBindCall(to, elsewhere, exodusReadings(reads)));
  const binding = await sendExodusTx({ chainId: calls[0].chainId, to: calls[0].to, data: bind }, { label: 'Bind v2 recovery' });
  return { payout: hex(to), commits: sent, reads, bind: binding, revealAt: target };
}
function statusId(id) { return String(id || '').replace(/^0x/, ''); }
async function readReceipt(id) {
  try { return await readV2Receipt(id); }
  catch (e) { return e?.status === 404 ? { status: 'missing', id } : null; }
}
// A node that evicted a spend for a richer one, or a receipt it no longer has, did not refuse it for good: it is posted again.
const EVICTED = /took its place|mempool is full/i;
function needsRepost(r) { return r?.status === 'missing' || (r?.status === 'refused' && EVICTED.test(String(r.error || ''))); }
function pendingInfo(record, receipt = null) {
  return { ...record, status: receipt?.status || record.status || 'queued', forceReady: Date.now() >= Number(record.acceptedAt || 0) + V2_FORCE_DELAY_SECONDS * 1000, receipt: receipt || undefined };
}
async function waitReceipt(recordOrId, options = {}) {
  const record = typeof recordOrId === 'object' ? recordOrId : { id: recordOrId };
  let id = statusId(record.id);
  if (!id) return null;
  const short = record.short || options.short;
  const deadline = Date.now() + Number(options.timeoutMs ?? 180_000);
  let lastRetry = 0;
  // the page is told of a stage when it changes, not at every poll (the caller has shown 'accepted' by the time it waits here)
  let told = options.told ?? 'accepted';
  const tell = (stage, info) => { if (told === stage) return; told = stage; options.onStage?.(stage, info); };
  for (;;) {
    const r = await readReceipt(id);
    if (needsRepost(r) && record.payload && Date.now() - lastRetry >= 2_000) {
      lastRetry = Date.now();
      tell('retrying', { ...record, receipt: r });
      try {
        const reposted = await postV2Spend(record.payload, record.announce);
        if (reposted?.status === 'landed') {
          if (short) pendingDrop(short, id);
          tell('landed', { ...record, receipt: reposted });
          return reposted;
        }
        const nextId = statusId(reposted?.id) || id;
        if (short && nextId !== id) pendingDrop(short, id);
        record.id = id = nextId;
        pendingPut(short, pendingInfo(record, reposted));
        tell('accepted', { ...record, receipt: reposted, acceptedAt: record.acceptedAt });
      } catch { /* the next poll retries without turning an accepted spend into an error */ }
    } else if (r?.status === 'landed') {
      if (short) pendingDrop(short, id);
      tell('landed', { ...record, receipt: r });
      return r;
    } else if (r?.status === 'refused') {
      // a deposit's spend is the only copy of what the contract holds for it: its record stays (as refused) until it lands
      if (short) { if (record.kind === 'deposit' || record.pending?.kind === 'deposit') pendingPut(short, pendingInfo({ ...record, id }, r)); else pendingDrop(short, id); }
      return r;
    } else if (r?.status === 'queued' || r?.status === 'pending' || r?.status === 'waiting') {
      tell('accepted', { ...record, receipt: r, acceptedAt: record.acceptedAt });
    }
    if (Date.now() >= deadline) return { status: 'waiting', id };
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
async function reconcilePending(wallet, options = {}) {
  const short = wallet.shortAddress(), rows = pendingRead(short), out = [];
  for (const row of rows) {
    const record = { ...row, short };
    const receipt = await readReceipt(record.id);
    if (receipt?.status === 'landed') {
      pendingDrop(short, record.id);
      options.onStage?.('landed', { ...record, receipt });
      continue;
    }
    if (receipt?.status === 'refused' && !needsRepost(receipt)) {
      if (record.kind !== 'deposit') { pendingDrop(short, record.id); continue; }
      pendingPut(short, pendingInfo(record, receipt));
    }
    if (needsRepost(receipt) && record.payload) {
      options.onStage?.('retrying', record);
      try {
        const reposted = await postV2Spend(record.payload, record.announce);
        if (reposted?.status === 'landed') {
          pendingDrop(short, record.id);
          options.onStage?.('landed', { ...record, receipt: reposted });
          continue;
        }
        const nextId = statusId(reposted?.id) || record.id;
        if (nextId !== record.id) pendingDrop(short, record.id);
        pendingPut(short, pendingInfo({ ...record, id: nextId }, reposted));
        options.onStage?.('accepted', { ...record, receipt: reposted });
      } catch { /* keep the bytes: a later visit gets another chance */ }
    }
    const current = pendingRead(short).find((x) => String(x.id) === String(record.id));
    if (current) out.push(pendingInfo(current));
  }
  return out;
}
// The contract refuses a forced entry above MAX_FORCED_LEN (and the node refuses to queue one), so a proven spend over it could never be forced
// onto Ethereum if the node dropped it: refuse before anything is sent.
const MAX_FORCED_LEN = 126_976;
function checkForcedFits(payload) {
  const n = payload instanceof Uint8Array ? payload.length : bytes(payload).length;
  if (n > MAX_FORCED_LEN) throw new Error(`This spend proves to ${n} bytes, over the ${MAX_FORCED_LEN} bytes Ethereum takes for a forced entry. It could not be forced on-chain if the node dropped it. Nothing was sent: spend fewer notes at once.`);
}
async function announce(spent, options = {}, wait = true) {
  checkForcedFits(spent.payload());
  const payload = hex(spent.payload());
  const posted = await postV2Spend(payload, options.announce);
  const short = options.short || null;
  const record = { id: statusId(posted?.id), payload, announce: options.announce || null, acceptedAt: Date.now(), short, ...(options.pending || {}) };
  if (record.id && short) {
    pendingPut(short, pendingInfo(record, posted));
    // the browser's storage is full or blocked: the spend's bytes (the only copy for a forced send) are NOT saved
    if (!pendingRead(short).some((x) => String(x.id) === String(record.id))) options.onStage?.('warning', { message: 'This browser could not save the spend for later: if the node drops it, "Send it yourself" will not be available after you leave this page. Keep this tab open until it lands.' });
  }
  options.onStage?.('accepted', { ...record, receipt: posted });
  const receipt = wait ? await waitReceipt(record, options) : null;
  return { ...posted, receipt, payload, pending: record };
}
// The landing contract's own `Published(height indexed, publicValues, lists)` log is what a block's lists are held to: its public values
// carry the note root after the block (word 3) and the hash of each list (outputs 4, nullifiers 5, deposits 7), as `land` checked them.
const PUBLISHED_TOPIC = '0x48e8ae899223da1e5ce9475cb52ee864ebe68cc2f92e86ed0c97fe7af17be6e4';
const MEMO_LEN = 1152;
const te = new TextEncoder();
async function sha256(b) { return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', b)); }
function u64be(n) { const o = new Uint8Array(8); new DataView(o.buffer).setBigUint64(0, BigInt(n)); return o; }
async function listHash(tag, count, items) { return hex(await sha256(concat(te.encode('tacit-v2-list'), Uint8Array.of(tag), u64be(count), items))); }
function pvWord(pv, i) { return hex(pv.subarray(32 * i, 32 * i + 32)).toLowerCase(); }
function publishedValues(log) {
  const d = bytes(log.data), off = Number(BigInt(hex(d.subarray(0, 32)))), len = Number(BigInt(hex(d.subarray(off, off + 32))));
  if (len < 32 * 17 || off + 32 + len > d.length) throw new Error('A Published log with malformed public values.');
  return d.subarray(off + 32, off + 32 + len);
}
// Holds node-served blocks to the chain's own record of each height: the note root, and the outputs, nullifiers and deposits it published.
// A node that marks a note spent, hides one or invents one cannot make its lists hash to what the contract recorded.
async function verifyBlocks(blocks) {
  if (!blocks.length) return;
  if (typeof cfg.getLogs !== 'function') throw new Error('This page cannot read the landing contract\'s block records, so it cannot check the node\'s blocks.');
  const c = configuredContracts(), heights = blocks.map((b) => Number(b.height));
  const logs = await cfg.getLogs({ address: c.chain, topics: [PUBLISHED_TOPIC, heights.map((h) => `0x${word(h)}`)], fromBlock: cfg.v2FromBlock ?? globalThis.__tacitV2?.fromBlock ?? '0x0', toBlock: 'latest' });
  const byHeight = new Map();
  for (const l of logs || []) byHeight.set(Number(BigInt(l.topics[1])), publishedValues(l));
  for (const b of blocks) {
    const h = Number(b.height), pv = byHeight.get(h);
    if (!pv) throw new Error(`The chain has no record of block ${h}: the node's blocks are not checked.`);
    const fail = (what) => { throw new Error(`The node's block ${h} does not match the landing contract's record (${what}).`); };
    if (pvWord(pv, 3) !== hex(bytes(b.noteRoot, 32)).toLowerCase()) fail('note root');
    const leaves = (b.leaves || []).map((x) => bytes(x, 32)), memos = (b.memos || []).map((x) => bytes(x));
    if (memos.length !== leaves.length || memos.some((m) => m.length !== MEMO_LEN)) fail('outputs');
    const items = concat(new Uint8Array(0), ...(await Promise.all(leaves.map(async (l, i) => concat(l, await sha256(concat(te.encode('tacit-v2-memo'), memos[i])))))));
    if (await listHash(1, leaves.length, items) !== pvWord(pv, 4)) fail('outputs');
    const nfs = (b.nullifiers || []).map((x) => bytes(x, 32));
    if (await listHash(2, nfs.length, concat(new Uint8Array(0), ...nfs)) !== pvWord(pv, 5)) fail('nullifiers');
    const deps = (b.deposits || []).map((x) => bytes(x));
    if (deps.some((x) => x.length !== 128) || await listHash(4, deps.length, concat(new Uint8Array(0), ...deps)) !== pvWord(pv, 7)) fail('deposits');
  }
}
// Positive evidence only. Remember inputs from blocks checked against Published
// logs, scoped to this wallet instance. An incomplete scan cannot rule out a spend.
const scannedInputs = new WeakMap();
function scannedSpend(wallet, p) {
  const seen = scannedInputs.get(wallet);
  if (!seen) return false;
  // Forced header (anchor, asset, flags), optional deposit (shares, amount, body),
  // then public words 3 and 4 hold the two input nullifiers.
  const deposit = p[64] & 1, at = 65 + (deposit ? 48 : 0);
  if (p.length < at + 10 * 32) return false;
  if (deposit && seen.has('deposit:' + hex(p.subarray(81, 113)))) return true;
  return [3, 4].some(i => {
    const nf = p.subarray(at + i * 32, at + (i + 1) * 32);
    return nf.some(Boolean) && seen.has(hex(nf));
  });
}

// Every block is fetched and checked against the chain BEFORE the wallet takes any of them: a failed check leaves the wallet as it was
// (counters are the only thing the page saves, and nothing is saved after a failed scan).
async function scanWallet(wallet) {
  const state = await readV2State();
  const from = Number(wallet.height()) + 1, to = Number(state?.height || 0);
  const fetched = [];
  let at = from;
  while (at <= to) {
    const page = await v2Fetch(`/blocks?from=${at}&limit=100`);
    const blocks = page?.blocks || [];
    if (!blocks.length) break;
    for (const b of blocks) {
      if (Number(b.height) !== at) throw new Error(`The node skipped block ${at}.`);
      fetched.push(b);
      at++;
    }
    await verifyBlocks(blocks);
  }
  for (const b of fetched) {
    const leaves = concat(...(b.leaves || []).map((x) => bytes(x)));
    const memos = concat(...(b.memos || []).map((x) => bytes(x)));
    const nullifiers = concat(...(b.nullifiers || []).map((x) => bytes(x)));
    const deposits = concat(...(b.deposits || []).map((x) => bytes(x)));
    wallet.scan(leaves, memos, nullifiers, deposits, bytes(b.noteRoot, 32));
    if (!scannedInputs.has(wallet)) scannedInputs.set(wallet, new Set());
    const seen = scannedInputs.get(wallet);
    for (let i = 0; i < nullifiers.length; i += 32) seen.add(hex(nullifiers.subarray(i, i + 32)));
    // A published deposit record is asset, shares, body, amount (four words).
    for (let i = 0; i < deposits.length; i += 128) seen.add('deposit:' + hex(deposits.subarray(i + 64, i + 96)));
  }
  const pending = await v2Fetch('/deposits').catch(() => null);
  for (const d of pending?.deposits || []) { try { wallet.pending(bytes(d.record, 128)); } catch {} }
  const notes = await readV2PendingNotes().catch(() => null);
  let incoming = [];
  if (notes?.leaves?.length && notes?.memos?.length && typeof wallet.pendingNotes === 'function') {
    try { incoming = json(wallet.pendingNotes(concat(...notes.leaves.map((x) => bytes(x))), concat(...notes.memos.map((x) => bytes(x))))); } catch {}
  }
  return { state, incoming };
}
async function pendingIncoming(wallet) {
  const { incoming } = await scanWallet(wallet);
  const pools = await Promise.all(V2_ASSETS.map((a) => chainPool(a.id, 'spend')));
  const terms = new Map(pools.map((p) => [p.asset, termsFor(p.asset, p.pool, p.shares)]));
  return incoming.map((x) => ({ asset: Number(x.asset), value: String(terms.get(Number(x.asset))?.paidOut(BigInt(x.value)) || 0n) }));
}
// `direction`: 'spend' (a send or an exit, and what a balance can pay out) or 'deposit', as chainPool takes it
async function poolTerms(wallet, asset, direction = 'spend') {
  const p = await chainPool(asset, direction);
  return { wallet, pool: p, terms: termsFor(asset, p.pool, p.shares) };
}
function roomFor(fee, state, asset, chain = null) {
  const f = fee?.assets?.find((x) => Number(x.asset) === Number(asset));
  const p = state?.pools?.find((x) => Number(x.asset) === Number(asset));
  const cap = f?.cap ?? chain?.cap ?? p?.cap;
  const pool = f?.pool ?? chain?.pool ?? p?.pool;
  if (cap == null || pool == null || BigInt(cap) === (1n << 64n) - 1n) return null;
  const room = BigInt(cap) > BigInt(pool) ? BigInt(cap) - BigInt(pool) : 0n;
  return { cap: BigInt(cap), pool: BigInt(pool), room };
}
// What a deposit may leave in the pool beyond what its amount buys, in basis points (the room for the rate to rise before its block lands): at most 50, and a
// deposit the rate outruns is refused by the contract before it takes anything, so it is made again. A host may set less (`depositRoomBps`).
const DEPOSIT_ROOM_BPS = 25n;
function depositRoomBps() {
  const v = cfg.depositRoomBps;
  return v == null ? DEPOSIT_ROOM_BPS : BigInt(Math.max(0, Math.min(50, Math.floor(Number(v)))));
}
// The most a spend may pay as its fee, which the node names: the page refuses a quote above it. In value units (1e-8 of a token): 5% of the amount, and
// at least a floor for each asset (ETH 0.005, wstETH 0.004, DAI 20; TAC has none: its price is the node's word too), or what the host names in
// `maxTip` (units, an object by asset number, or a function of the asset and the amount); an `options.maxTip` of one call beats both. The fee shows as
// the 'fee' stage before anything is proven.
const MAX_TIP_BPS = 500n, TIP_FLOOR = { 1: 500_000n, 2: 0n, 3: 2_000_000_000n, 4: 400_000n };
function checkFee(terms, asset, fee, amount, options = {}) {
  const units = BigInt(terms.paidOut(fee));
  let cap;
  const named = options.maxTip ?? (typeof cfg.maxTip === 'function' ? cfg.maxTip(Number(asset), amount) : cfg.maxTip?.[Number(asset)]);
  if (named != null) cap = BigInt(named);
  else { const share = BigInt(amount) * MAX_TIP_BPS / 10_000n, floor = TIP_FLOOR[Number(asset)] ?? 0n; cap = share > floor ? share : floor; }
  if (units > cap) throw new Error(`The node asks about ${units} units of its fee for this spend, more than this page pays (${cap}). Nothing was sent.`);
  options.onStage?.('fee', { asset: Number(asset), shares: String(fee), units: String(units), cap: String(cap) });
  return units;
}
// EIP-55 mixed-case form of an address (`cfg.keccak`): a typed exit address is shown, and held, to it.
function checksumAddress(a) {
  const lower = strip(a).toLowerCase(), keccak = cfg.keccak;
  if (typeof keccak !== 'function') return `0x${lower}`;
  const h = strip(keccak(new TextEncoder().encode(lower)));
  return `0x${[...lower].map((ch, i) => (parseInt(h[i], 16) >= 8 ? ch.toUpperCase() : ch)).join('')}`;
}
function checkTypedAddress(raw) {
  const body = raw.slice(2);
  if (body !== body.toLowerCase() && body !== body.toUpperCase() && checksumAddress(raw) !== `0x${body}`) throw new Error('That Ethereum address has a bad checksum: a character was mistyped. Nothing was sent.');
}
// Gas link (ERC-5564 H5, as in the ephemeral snap 0.8.1). A fresh account (a one-time stealth address) holds no ETH of its own: whoever sent it
// the ETH for gas is public, and the deposit or forced entry it sends ties that sender to it. Checked only for an account the page names fresh
// (`options.oneTime`, else `cfg.oneTime(who)`). Where the network logs plain ETH transfers (EIP-7708, from block `cfg.ethTransferLogsFrom`) the
// senders are read, and the send is refused when one is a wallet tied to the user (`cfg.linked()`: [{ address, why }]) or has an ERC-6538
// meta-address (scheme 1 or 3); a read that fails refuses too. Where it does not, the user is told before confirming. Returns the warnings.
const SYSTEM_ADDRESS = '0xfffffffffffffffffffffffffffffffffffffffe';
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const GAS_UNSEEN = 'This network does not log plain ETH transfers yet, so this page cannot see where the ETH for gas on this one-time address came from. If it came from a wallet tied to you, this transaction links the two.';
async function gasSources(who) {
  if (cfg.ethTransferLogsFrom == null) return { read: 'unavailable', from: [] };
  try {
    const logs = await cfg.getLogs({ address: SYSTEM_ADDRESS, topics: [TRANSFER_TOPIC, null, `0x${addr(who)}`], fromBlock: hex(BigInt(cfg.ethTransferLogsFrom).toString(16)), toBlock: 'latest' });
    const from = [...new Set(logs.filter((l) => String(l?.address).toLowerCase() === SYSTEM_ADDRESS && l.topics?.length === 3 && String(l.topics[0]).toLowerCase() === TRANSFER_TOPIC).map((l) => `0x${strip(l.topics[1]).slice(24).toLowerCase()}`))];
    const registered = [];
    for (const a of from) for (const scheme of [1, 3]) if (readWord(await read(configuredContracts().registry, `0x${SEL.registryMeta}${addr(a)}${word(scheme)}`), 1) > 0n) { registered.push(a); break; }
    return { read: 'ok', from, registered };
  } catch { return { read: 'failed', from: [] }; }
}
function gasLinkChecks(ev, linked) {
  if (ev.read === 'failed') return [{ level: 'block', text: 'Could not read where the ETH for gas on this one-time address came from. Nothing was sent, try again.' }];
  if (ev.read === 'unavailable') return [{ level: 'warn', text: GAS_UNSEEN }];
  for (const g of ev.from) {
    const hit = linked.find((l) => strip(l.address).toLowerCase() === strip(g));
    if (hit) return [{ level: 'block', text: `The ETH for gas on this one-time address came from ${hit.why} (${g}). Sending from it links the two. Nothing was sent.` }];
    if (ev.registered.includes(g)) return [{ level: 'block', text: `The ETH for gas on this one-time address came from ${g}, which has a stealth meta-address in the ERC-6538 registry. Sending from it links the two. Nothing was sent.` }];
  }
  return [];
}
async function checkGasLink(options = {}) {
  if (options.oneTime === false || (options.oneTime == null && typeof cfg.oneTime !== 'function')) return [];
  const who = owner();
  if (!(options.oneTime ?? (await cfg.oneTime(who)))) return [];
  const checks = gasLinkChecks(await gasSources(who), (typeof cfg.linked === 'function' ? await cfg.linked() : null) || []);
  const stop = checks.find((x) => x.level === 'block');
  if (stop) throw said(stop.text, { gasLink: true });
  return checks.map((x) => x.text);
}
// What the user is shown before anything is proven or sent: the amount, the node's fee, and where it goes. `options.confirm` answers.
async function confirmSpend(options, info) {
  if (typeof options.confirm !== 'function') return;
  if (!(await options.confirm(info))) throw new Error('Cancelled. Nothing was sent.');
}
function feeEntry(fee, asset) { return fee?.assets?.find((x) => Number(x.asset) === Number(asset)) || {}; }
// An error whose words are already plain: the page shows its message as it is (`said`).
const said = (message, extra = {}) => Object.assign(new Error(message), { said: true }, extra);
// What a failed Ethereum send says, in plain words and never the wallet's own raw text (a JSON-RPC body, a node's URL, a storage slot).
// `cfg.revertText(e)` (the page's own words for a contract's known refusals) is asked first.
function sendFailureText(e, asset) {
  const m = String(e?.shortMessage || e?.message || e || '');
  if (e?.code === 4001 || e?.code === 'ACTION_REJECTED' || /user (rejected|denied|cancel)|rejected the request|denied transaction|request (was )?rejected|cancell?ed|declined/i.test(m)) return 'You cancelled the deposit in your wallet. Nothing was sent.';
  if (e?.lowFunds || /insufficient funds|exceeds the balance|insufficient balance|not enough funds/i.test(m)) return Number(asset) === 1 ? 'Not enough ETH for this deposit and its network fee. Nothing was sent.' : 'Not enough ETH to pay the network fee. Nothing was sent.';
  let known = ''; try { known = typeof cfg.revertText === 'function' ? cfg.revertText(e) || '' : ''; } catch {}
  if (known) return `${String(known).replace(/\s+$/, '')} Nothing was sent.`;
  if (/revert|out of gas|intrinsic gas|unpredictable_gas_limit|always failing/i.test(m)) return 'Ethereum refused this deposit when your wallet checked it, so nothing moved. The pool rate or the cap may have just changed. Press again for a fresh quote.';
  if (/failed to fetch|network|load failed|timed? ?out|timeout|rate.?limit|too many requests|\b[45]\d\d\b|rpc|archive|storage|estimate ?gas|gas required|econn|offline/i.test(m)) return 'Your wallet could not reach Ethereum to set up this deposit. Nothing was sent. Try again in a moment.';
  return 'Your wallet could not send the deposit. Nothing was sent. Try again.';
}
// The refund address is the account that pays the deposit, never a fresh box: `force` takes a deposit's spend only from its refund address
// (TacitBlocksV2.force), and a box can send nothing, so a deposit refunded to one could never be forced into a block. The account is already public
// in the deposit's own transaction, so this shows nothing more.
function refundAddress() { return bytes(owner(), 20); }
async function buildDeposit(wallet, asset, amount, kind = null, options = {}) {
  const [feeQuote, state, chain] = await Promise.all([readV2Fee(), readV2State(), chainPool(asset, 'deposit')]);
  const room = roomFor(feeQuote, state, asset, chain);
  const value = BigInt(amount);
  if (value <= 0n) throw new Error('Enter a positive amount.');
  if (value >= 1n << 64n) throw new Error('That amount is too large.');
  if (room && value > room.room) throw new Error(`That deposit is over the live ${tokenName(asset)} cap.`);
  const terms = termsFor(asset, chain.pool, chain.shares), f = feeEntry(feeQuote, asset);
  const fee = BigInt(f.depositFee ?? terms.feeForTip(BigInt(f.tip ?? 0), false) ?? 0);
  // a deposit must buy more than its fee (the wallet refuses one that does not): said before anything is asked of the user
  const shares = terms.bought(value, depositRoomBps());
  if (shares <= fee) throw said(`Deposit more than the ${formatValue(terms.paidOut(fee))} ${tokenName(asset)} node fee.`);
  const feeUnits = checkFee(terms, asset, fee, value, options);
  await confirmSpend(options, { kind: 'deposit', asset: tokenName(asset), amount: String(value), fee: String(feeUnits), note: Number(asset) === 3 && kind !== 'permit2' ? 'The DAI permit approves the v2 zap contract to take any amount of your DAI, with no expiry on the allowance.' : undefined, gasLink: options.gasLink?.length ? options.gasLink : undefined });
  const refund = refundAddress();
  const spent = wallet.deposit(terms, shares, value, fee, refund);
  return { feeQuote, state, terms, asset, value, fee, shares, refund, spent, kind };
}
async function deposit(wallet, asset, amount, options = {}) {
  options.onStage?.('sending', { asset, amount: String(amount), kind: 'deposit' });
  const who = owner();
  const gasLink = await checkGasLink(options);
  const built = await buildDeposit(wallet, Number(asset), BigInt(amount), Number(asset) === 4 ? options.kind : null, { ...options, gasLink });
  saveCounters(wallet, wallet.shortAddress());
  const info = await initWallet();
  const c = configuredContracts(), body = built.spent.body();
  const base = amountBase(built.value);
  let data, value = 0n;
  if (built.asset === 1 && built.kind !== 'wsteth') {
    data = chainDepositData(built.asset, built.spent, built.refund); value = base;
  } else if (built.asset === 4 && built.kind === 'eth-wsteth') {
    const cost = readWord(await read(c.zap, `0x${SEL.wstethCost}${word(built.value)}`));
    data = ethWstethData(built.asset, built.spent, built.refund); value = cost;
  } else {
    const token = tokenFor(info, built.asset);
    if (!token) throw new Error(`The ${tokenName(built.asset)} token is not configured on this chain.`);
    const meta = await tokenMeta(token, tokenName(built.asset));
    const deadline = BigInt(now() + 1800), nonce = readWord(await read(token, `0x${SEL.nonces}${addr(who)}`));
    if (built.asset === 3 && built.kind !== 'permit2') {
      const sig = await signTypedData({
        types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], Permit: [{ name: 'holder', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'expiry', type: 'uint256' }, { name: 'allowed', type: 'bool' }] },
        primaryType: 'Permit', domain: { name: meta.name || 'Dai Stablecoin', version: '1', chainId: Number(cfg.chainId || 1), verifyingContract: token },
        message: { holder: who, spender: c.zap, nonce: String(nonce), expiry: String(deadline), allowed: true },
      }, who);
      data = daiPermitData(built.asset, built.spent, built.refund, nonce, deadline, sig);
    } else if ((built.asset === 2 || built.asset === 4) && built.kind !== 'permit2') {
      const sig = await signErc2612({ token, name: meta.name || tokenName(built.asset), owner: who, spender: c.zap, value: base, nonce, deadline });
      data = permitData(built.asset, built.spent, built.refund, deadline, sig);
    } else {
      const permitNonce = readWord(await read(PERMIT2, `0x${SEL.permit2Nonce}${addr(who)}${addr(token)}${word(c.zap)}`), 2);
      const permitDeadline = deadline;
      const typed = { types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], PermitTransferFrom: [{ name: 'permitted', type: 'TokenPermissions' }, { name: 'spender', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }], TokenPermissions: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }] }, primaryType: 'PermitTransferFrom', domain: { name: 'Permit2', chainId: Number(cfg.chainId || 1), verifyingContract: PERMIT2 }, message: { permitted: { token, amount: String(base) }, spender: c.zap, nonce: String(permitNonce), deadline: String(permitDeadline) } };
      const sig = await signTypedData(typed, who);
      data = permit2Data(built.asset, built.spent, built.refund, permitNonce, permitDeadline, sig);
    }
  }
  // The leader must have the proof before the Ethereum transaction is sent: once the transaction is out, a closed tab or a lost connection cannot strand
  // the deposit, because the node already holds the spend that takes it in. (A spend whose deposit is not on Ethereum yet waits at the node for up to an
  // hour, then it is refused, so one that is never followed by its transaction costs nothing.) The page is told 'accepted' only once the transaction is out.
  const short = wallet.shortAddress();
  const quiet = { ...options, onStage: (stage, info) => { if (stage !== 'accepted') options.onStage?.(stage, info); } };
  const posted = await announce(built.spent, { ...quiet, short, pending: { asset: Number(asset), amount: String(amount), kind: 'deposit', reclaim: { asset: assetWord(built.asset), shares: String(spent_shares(built.spent)), amount: String(built.spent.depositAmount()), body: hex(body), refund: hex(built.refund) } } }, false);
  options.onStage?.('wallet', { ...posted.pending });
  let txHash;
  try { txHash = await sendTx({ to: built.kind === 'eth-wsteth' ? c.zap : built.asset === 1 ? c.chain : c.zap, data, value, label: `Shield ${tokenName(built.asset)} into v2` }); }
  catch (e) {
    // Whatever stopped it (a refused prompt, a gas estimate that failed, a revert, the network), nothing went to Ethereum: the spend's record goes at once,
    // so it is never posted again, and the page gets plain words, never the wallet's raw text.
    pendingDrop(short, posted.pending.id);
    throw said(sendFailureText(e, built.asset), { dropped: true, droppedId: posted.pending.id, cause: e });
  }
  options.onStage?.('accepted', { ...posted.pending, receipt: posted, txHash });
  const receipt = await waitReceipt(posted.pending, { ...options, short });
  return { ...posted, receipt, txHash, body: hex(body), refund: hex(built.refund), value: built.value, proof: built.spent };
}
// the route and the node carry a path's `:` as it is (an encoded %3A is not a carried path)
const pathPart = (x) => encodeURIComponent(x).replace(/%3A/gi, ':');
async function resolveRecipient(raw) {
  const s = String(raw || '').trim();
  if (/^tacit2:/i.test(s) && s.length <= 72) {
    const got = await v2Fetch(`/address/${pathPart(s)}`);
    if (!got?.address || !shortAddressMatches(s, got.address)) throw new Error('That short v2 address did not match the whole address returned by the node.');
    return got.address;
  }
  if (/^tacit2:/i.test(s)) return s;
  if (/^tacit1/i.test(s)) {
    if (typeof cfg.resolveTacit1 !== 'function') throw new Error('This page cannot resolve tacit1 recipients yet.');
    const registrant = await cfg.resolveTacit1(s);
    const c = configuredContracts();
    const hash = (await readWordQuorum(c.registry, `${SEL.registryMeta}${addr(registrant)}${word(V2_REGISTRY_SCHEME)}`)).slice(-64);
    if (!hash || /^0+$/.test(hash)) throw new Error('That tacit1 address has not registered a v2 address.');
    const short = `tacit2:${hash}`;
    const got = await v2Fetch(`/address/${pathPart(short)}`);
    if (!got?.address || !shortAddressMatches(short, got.address)) throw new Error('The registered v2 address did not match its short address.');
    return got.address;
  }
  if (/^0x[0-9a-f]{40}$/i.test(s)) return null;
  throw new Error('Enter a whole or short v2 address, or a registered tacit1 address.');
}
async function send(wallet, asset, amount, recipient, options = {}) {
  await scanWallet(wallet);
  const waiting = pendingRead(wallet.shortAddress()).find((x) => x.kind === 'send' && x.status !== 'landed');
  if (waiting) throw new Error('An earlier spend is still landing. It is locked in this wallet until the block arrives.');
  options.onStage?.('sending', { asset, amount: String(amount), recipient, kind: 'send' });
  const raw = String(recipient || '').trim();
  const resolved = await resolveRecipient(raw), { terms } = await poolTerms(wallet, Number(asset));
  const feeQuote = await readV2Fee(), f = feeEntry(feeQuote, Number(asset));
  const fee = BigInt(f.fee ?? terms.leastFee());
  const value = BigInt(amount);
  if (value <= 0n || value >= 1n << 64n) throw new Error('Enter an amount between zero and the largest this wallet can send.');
  const shares = terms.bought(value, 0n);
  const feeUnits = checkFee(terms, asset, fee, value, options);
  const typed = /^0x[0-9a-f]{40}$/i.test(raw);
  if (typed) checkTypedAddress(raw);
  await confirmSpend(options, {
    kind: 'send', asset: tokenName(asset), amount: String(value), fee: String(feeUnits),
    recipient: typed ? checksumAddress(raw) : raw.length > 80 ? `${raw.slice(0, 24)}…${raw.slice(-12)} (${raw.length} characters)` : raw,
    exit: typed,
    // Quote only this exit. The address may also collect an earlier refund.
    ...(typed ? { exitProceeds: String(terms.paidOut(shares)) } : {}),
  });
  if (typed) {
    const spent = wallet.exit(terms, bytes(raw, 20), shares, fee);
    saveCounters(wallet, wallet.shortAddress());
    const posted = await announce(spent, { ...options, short: wallet.shortAddress(), pending: { asset: Number(asset), amount: String(amount), recipient: raw, kind: 'send' } });
    saveCounters(wallet, wallet.shortAddress());
    return { ...posted, body: hex(spent.body()), proof: spent };
  }
  const spent = wallet.send(terms, resolved || raw, shares, fee);
  saveCounters(wallet, wallet.shortAddress());
  const posted = await announce(spent, { ...options, short: wallet.shortAddress(), pending: { asset: Number(asset), amount: String(amount), recipient: raw, kind: 'send' } });
  saveCounters(wallet, wallet.shortAddress());
  return { ...posted, body: hex(spent.body()), proof: spent };
}
const spent_shares = (spent) => spent.depositShares();
// A deposit no block took in goes back to its refund address (the contract's `reclaim`, anyone may call it once it is allowed).
async function reclaim(wallet, id) {
  const row = pendingRead(wallet.shortAddress()).find((x) => String(x.id) === String(id));
  if (!row?.reclaim) throw new Error('No deposit record to reclaim.');
  const r = row.reclaim, c = configuredContracts();
  const data = `0x${SEL.reclaim}${strip(r.asset)}${word(r.shares)}${word(r.amount)}${strip(r.body)}${addr(r.refund)}`;
  return { txHash: await sendTx({ to: c.chain, data, value: 0n, label: 'Reclaim a v2 deposit' }) };
}
async function force(wallet, payload, options = {}) {
  const { confirmAnyway, refusal } = options;
  const p = bytes(payload);
  checkForcedFits(p);
  // H5 gas link: a fresh one-time address whose gas ETH came from a linked wallet is refused, an unreadable source is warned about
  const gasLink = await checkGasLink(options);
  if (gasLink.length) await confirmSpend(options, { kind: 'force', gasLink });
  const checkInputs = () => {
    if (scannedSpend(wallet, p)) throw new Error('The wallet verified that an input was already spent. No transaction was sent.');
  };
  checkInputs();
  // A node can lag or refuse a valid spend. Its opinion alone cannot veto forcing.
  let checked;
  try {
    checked = (await postV2Forced(hex(p))) || {};
  } catch (e) {
    checked = e?.status === 400
      ? { status: 'refused', error: e.nodeReason }
      : { nodeCheck: 'failed', nodeError: e?.message || String(e) };
  }
  if (checked.status === 'refused' || refusal) {
    const reason = String(checked.error || refusal || 'The node gave no reason.').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 240);
    if (typeof confirmAnyway !== 'function' || await confirmAnyway(reason) !== true) {
      throw new Error('The node refused the spend. No transaction was sent.');
    }
  }
  // A balance refresh can finish while the user is reading the warning.
  checkInputs();
  const c = configuredContracts();
  const txHash = await sendTx({ to: c.chain, data: forcedData(p), value: 0n, label: 'Post forced v2 spend' });
  return { ...checked, txHash };
}
async function balances(wallet) {
  await scanWallet(wallet);
  const pools = await Promise.all(V2_ASSETS.map((a) => chainPool(a.id, 'spend'))), out = {};
  for (const p of pools) out[p.asset] = String(termsFor(p.asset, p.pool, p.shares).paidOut(BigInt(wallet.balance(p.asset))));
  return out;
}
async function register(wallet) {
  const address = wallet.address(), short = wallet.shortAddress();
  await postV2Address(address);
  const registrant = typeof cfg.registrant === 'function' ? cfg.registrant() : cfg.registrant;
  if (!/^0x[0-9a-f]{40}$/i.test(String(registrant || '')) || typeof cfg.signDigest !== 'function') return { address, short, registered: false };
  const key = `${String(registrant).toLowerCase()}:${short}`;
  if (registered.has(key)) return { address, short, registered: true };
  const c = configuredContracts();
  const nonce = readWord(await read(c.registry, `0x${SEL.registryNonce}${addr(registrant)}`));
  const domain = `0x${strip(await read(c.registry, `0x${SEL.registryDomain}`)).slice(-64)}`;
  const keccak = cfg.keccak;
  if (typeof keccak !== 'function') throw new Error('The page cannot sign the v2 registry entry.');
  const typeHash = bytes(await read(c.registry, `0x${SEL.registryTypeHash}`), 32);
  const shortBytes = bytes(short.slice(short.indexOf(':') + 1), 32);
  const entry = keccak(concat(bytes(typeHash), bytes(word(V2_REGISTRY_SCHEME)), bytes(keccak(shortBytes)), bytes(word(nonce))));
  const digest = keccak(concat(bytes('0x1901'), bytes(domain), bytes(entry)));
  const sig = splitSig(await cfg.signDigest(digest));
  const signature = concat(bytes(sig.r), bytes(sig.s), Uint8Array.of(sig.v));
  const posted = await v2Fetch('/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ registrant, signature: hex(signature), address }) });
  registered.add(key);
  return { address, short, registered: true, ...posted };
}
function adapter(root) {
  const rootKey = keyOf(root);
  let wallet = null;
  const ready = initWallet().then(async (info) => {
    wallet = new Wallet(seedFromRoot(rootBytes(root)), BigInt(cfg.chainId || globalThis.__tacitV2?.chainId || 1), bytes(info.chain, 20), bytes(info.tac || ZERO20, 20), bytes(info.switchedTac || ZERO20, 20), bytes(info.dai || ZERO20, 20), bytes(info.wsteth || ZERO20, 20), bytes(info.boxes, 20), info.boxHash);
    const short = wallet.shortAddress();
    restoreCounters(wallet, short);
    // Opening the tile does not hand the node the whole address: it learns it only when the page asks for it (adapter.register), so a spend cannot be tied to an address by what the page sent at start.
    if (cfg.registerAtStart === true) await register(wallet).catch((e) => { if (cfg.requireRegistration) throw e; });
    await reconcilePending(wallet).catch(() => {});
    return { wallet, info, short };
  });
  const use = async () => { await ready; return wallet; };
  return {
    ready,
    address: async () => (await use()).address(),
    shortAddress: async () => (await use()).shortAddress(),
    // a Move deposit box is kept per asset and handed out again until the user asks for a new one: a second press does not burn another index
    newBox: async (asset, fresh = false) => {
      const w = await use(), id = Number(asset), short = w.shortAddress(), key = `tacit-v2-box:${short}:${id}`;
      // Do not hand out an address when its recovery record cannot be read, written and read back.
      let storage;
      const unavailable = () => new Error('This browser could not save the migration address. No new address was provided. Enable browser storage and try again.');
      const put = (k, value) => { storage.setItem(k, value); if (storage.getItem(k) !== value) throw unavailable(); };
      try {
        storage = globalThis.localStorage;
        if (!storage?.getItem || !storage?.setItem) throw unavailable();
        // Recover the shared box counter from every asset record, including a prior interrupted write.
        const cached = new Map();
        let nextBox = Number(w.counters()[1]);
        for (const a of V2_ASSETS) {
          const raw = storage.getItem(`tacit-v2-box:${short}:${a.id}`);
          cached.set(a.id, raw);
          if (!raw || /^0x[0-9a-f]{40}$/i.test(raw)) continue;
          const r = JSON.parse(raw);
          if (r?.v !== 1 || r.asset !== a.id || !Number.isSafeInteger(r.index) || r.index < 0
            || r.index >= 0xffffffff || r.address !== hex(w.boxAt(r.index, a.id))) throw unavailable();
          nextBox = Math.max(nextBox, r.index + 1);
        }
        w.restoreCounters(w.counters()[0], nextBox);
        const kept = cached.get(id);
        if (kept && !fresh) {
          // Preserve old cached addresses; never silently replace an address a user may already have funded.
          if (/^0x[0-9a-f]{40}$/i.test(kept)) return kept;
          const record = JSON.parse(kept);
          if (record?.v !== 1 || record.asset !== id || !Number.isSafeInteger(record.index) || record.index < 0
            || record.index >= 0xffffffff || record.address !== hex(w.boxAt(record.index, id))) throw unavailable();
          const c = w.counters();
          w.restoreCounters(c[0], Math.max(Number(c[1]), record.index + 1));
          const next = w.counters();
          put(countersKey(short), JSON.stringify([String(next[0]), String(next[1])]));
          return record.address;
        }
        const index = Number(w.counters()[1]);
        if (index >= 0xffffffff) throw unavailable();
        const address = hex(w.newBox(id));
        // Record first: if interrupted before the counter write, reload can recover the counter from this index.
        put(key, JSON.stringify({ v: 1, asset: id, index, address }));
        const c = w.counters();
        put(countersKey(short), JSON.stringify([String(c[0]), String(c[1])]));
        return address;
      } catch { throw unavailable(); }
    },
    balances: async () => balances(await use()),
    notes: async () => json((await use()).notes()),
    deposit: async (asset, amount, chainOrOptions) => { const w = await use(); const o = typeof chainOrOptions === 'object' ? chainOrOptions : {}; const r = await deposit(w, Number(asset), BigInt(amount), o); saveCounters(w, w.shortAddress()); return r; },
    pending: async ({ onStage } = {}) => { const w = await use(); return reconcilePending(w, { onStage }).catch(() => pendingRead(w.shortAddress())); },
    // lets the user clear a send the node says is still queued (a node that answers so for ever keeps every later send refused): the record
    // goes, and the spend, if it lands after all, is read from the blocks as any other
    clearPending: async (id = null) => { const w = await use(), short = w.shortAddress(); for (const r of pendingRead(short)) if (id == null || String(r.id) === String(id)) pendingDrop(short, r.id); return pendingRead(short); },
    pendingIncoming: async () => pendingIncoming(await use()),
    send: async (asset, amount, recipient, options = {}) => send(await use(), Number(asset), BigInt(amount), recipient, options),
    force: async (payload, options = {}) => force(await use(), payload, options),
    reclaim: async (id) => reclaim(await use(), id),
    register: async () => register(await use()),
    exodus: async (to, options = {}) => exodus(await use(), to, options),
    exodusCoverage: () => exodusCoverage(),
    benchmark: async (asset = 1, amount = 1000000n) => {
      const w = await use(), { terms } = await poolTerms(w, asset, 'deposit'), refund = w.newBox(asset), start = performance.now();
      const proof = w.deposit(terms, terms.bought(BigInt(amount), 100n), BigInt(amount), 0n, refund);
      const elapsedMs = performance.now() - start;
      saveCounters(w, w.shortAddress());
      return { elapsedMs, memoryBytes: wasmOutput?.memory?.buffer?.byteLength || null, payloadBytes: proof.payload().length, short: w.shortAddress() };
    },
    get memoryBytes() { return wasmOutput?.memory?.buffer?.byteLength || null; },
    get rootKey() { return rootKey; },
  };
}
export const __test = { chainPool, poolTerms, send, checkTypedAddress, checksumAddress, confirmSpend, force, scanWallet, needsRepost, verifyBlocks, checkExodusPayout, checkForcedFits, checkGasLink, gasLinkChecks, exodusCoverage, deposit, waitReceipt, reconcilePending, sendFailureText, pendingRead, MAX_FORCED_LEN, PUBLISHED_TOPIC, configure: (o) => { cfg = { ...cfg, ...o }; } };
export function configureV2Wallet(options = {}) { cfg = { ...cfg, ...options }; }
export function v2WalletFactory() {
  return { forRoot(root) { const k = keyOf(root); if (!instances.has(k)) instances.set(k, adapter(root)); return instances.get(k); } };
}
const factory = v2WalletFactory();
globalThis.__tacitV2Wallet = factory;
globalThis.__tacitV2Wallet.configure = configureV2Wallet;
globalThis.__tacitV2Wallet.benchmark = async (root, ...args) => factory.forRoot(root).benchmark(...args);
export default factory;
