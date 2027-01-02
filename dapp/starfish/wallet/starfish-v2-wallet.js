/* The browser owner of TacitBlocks v2's WASM wallet.
 *
 * This module intentionally keeps the binding behind a small page-facing
 * adapter.  The page supplies Ethereum reads, signatures and transactions;
 * the wallet seed, counters, scan and proof never leave this tab.
 */

import initWasm, { AssetTerms, Wallet, seedFromRoot, shortAddressMatches } from './tacit_wallet_v2.js';
import {
  V2_ALPHA, V2_ASSETS, V2_CONTRACTS, V2_REGISTRY_SCHEME, VALUE_DECIMALS, V2_FORCE_DELAY_SECONDS, STABLE_PAY, stableZapOf, formatValue, formatUnits,
  v2Fetch, readV2Fee, readV2State, readV2PendingNotes, readV2Receipt, postV2Address, postV2Spend,
  postV2Forced,
} from '/starfish/wallet/starfish-v2.js?cb=edd504be';
import { addRow, commitRows, dropRow, markNotMade, markReturned, earnedFor, marksOf, newLeaves, poolsOf, readRows, renameRow, settleRows, totalsOf } from '/starfish/wallet/activity.js?cb=7c413636';
import { makeScanCache } from '/starfish/wallet/scan-cache.js?cb=bace8f03';
import { Replay, decodePublished, replayFromEthereum } from '/starfish/wallet/exodus-local.js?cb=ed8913cd';

const UNIT = 10n ** 10n;
const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const ZERO20 = new Uint8Array(20);
const ZERO32 = new Uint8Array(32);
const WORD = (n) => BigInt(n).toString(16).padStart(64, '0');
// Hexadecimal text to bytes and back, by table. A block's memos are over a kilobyte each and a chain's worth of them is megabytes: read two characters at a
// time through `parseInt`, and written a byte at a time through `toString`, they were most of what a scan cost outside the wallet's own work.
const HEX_DIGIT = new Uint8Array(16), HEX_VALUE = new Uint8Array(128), hexDecoder = new TextDecoder();
for (let i = 0; i < 16; i++) { HEX_DIGIT[i] = '0123456789abcdef'.charCodeAt(i); HEX_VALUE[HEX_DIGIT[i]] = i; HEX_VALUE['0123456789ABCDEF'.charCodeAt(i)] = i; }
const hexOfBytes = (u) => {
  const out = new Uint8Array(u.length * 2);
  for (let i = 0, j = 0; i < u.length; i++) { const b = u[i]; out[j++] = HEX_DIGIT[b >> 4]; out[j++] = HEX_DIGIT[b & 15]; }
  return hexDecoder.decode(out);
};
const strip = (x) => x instanceof Uint8Array ? hexOfBytes(x) : String(x || '').replace(/^0x/, '');
const hex = (x) => `0x${strip(x)}`;
const bytes = (x, size = null) => {
  if (x instanceof Uint8Array) {
    if (size != null && x.length !== size) throw new Error(`expected ${size} bytes`);
    return new Uint8Array(x);
  }
  const s = strip(x);
  if (!/^[0-9a-f]*$/i.test(s) || s.length % 2) throw new Error('malformed hexadecimal data');
  const out = new Uint8Array(s.length / 2);
  // (every character is one of 0-9, a-f, A-F: the line above saw to it)
  for (let i = 0, j = 0; i < out.length; i++, j += 2) out[i] = (HEX_VALUE[s.charCodeAt(j)] << 4) | HEX_VALUE[s.charCodeAt(j + 1)];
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
// The data an Ethereum node gives with a revert: on the error itself, or in the node's own error (json-rpc.js keeps that as `rpc`).
const revertData = (e) => [e?.data, e?.rpc?.data].map((d) => String(d?.data ?? d ?? '')).join(' ').trim();
const assetWord = (id) => word(id);
// a deployment that names its own assets (the Tide Pool's four slots) reads and shows those, not Starfish's
const assetList = () => cfg.assets || V2_ASSETS;
const tokenName = (id) => (cfg.assets || V2_ASSETS).find((x) => x.id === id)?.symbol || `asset ${id}`;
// a value unit is 1e10 of an asset's smallest unit: 1e-8 of an 18-decimal token, but far less of a wrapped LP slot
// (`decimals` 22 makes a unit 1e-12 LP), so a message that names an amount reads the asset's own decimals
const unitDecimals = (id) => { const d = assetList().find((x) => x.id === Number(id))?.decimals; return Number.isInteger(d) && d >= 10 ? d - 10 : VALUE_DECIMALS; };
const assetValue = (id, units, max) => { const d = unitDecimals(id); return formatUnits(units, d, d === VALUE_DECIMALS ? (max ?? 8) : d); };
const now = () => Math.floor(Date.now() / 1000);
const json = (x) => { try { return JSON.parse(x); } catch { return []; } };

const SEL = Object.freeze({
  tokenOf: 'bae667bc', tac: '60a0d00d', switchedTac: 'e6fa71d8', dai: 'e0bab4c4', wsteth: 'd9fb643a',
  boxHash: '34ec6c91', pools: 'b5217bb4', capOf: '6cc6a48c', wstethCost: '20a67ade',
  queueHash: '22281024', commits: '47885781', frozen: '054f7d9c', noteRoot: 'aec543b9', height: '0ef26743',
  nonces: '7ecebe00', name: '06fdde03', domain: '3644e515', allowance: 'dd62ed3e',
  registryNonce: 'ed2a2d64', registryDomain: '3644e515', registryMeta: '7aa8b5ad',
  permit2Nonce: '927da105', registryTypeHash: 'fe04b106', approve: '095ea7b3', balanceOf: '70a08231', stale: '4e03f8ed',
  deposit: 'c86a63b1', permit: 'e26b203f', daiPermit: '7eda8e7a', permit2: '0c560a84', ethWst: 'b0508348',
  force: '4965c9d5', reclaim: '1daa57fb', maxForcedLen: 'a7c7a872', forceFee: '67561b06', forceFeeNow: 'e6a772b5',
  stableSwap: '4738fbd1', stableQuote: '8f79306e',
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
// A box's address, or its owner key, is noted as the person's own as soon as it is derived or loaded: a read that carries one then goes through the private route or not at all
// (private-route.js `namesBox`, which reads this set).
function markBox(value) {
  const a = (typeof value === 'string' ? value : hex(value)).toLowerCase().replace(/^0x/, '');
  if (/^[0-9a-f]{40}$/.test(a)) (globalThis.__tacitBoxes ||= new Set()).add(a);
  return value;
}
// Who is about to be paid, by address or by the node of a name: read in the open next to the connected account, it would tie the two together. Held the same way.
// (a read is held when its text carries the address: so never the connected account, a contract this page reads, or one that is nearly all zeros, which are in any read)
function markPayee(value) {
  const a = strip(String(value || '')).toLowerCase(), known = [WNS, GNS, ENS, MULTICALL3, ...Object.values(configuredContracts()).flatMap((v) => (v && typeof v === 'object' ? Object.values(v) : v))];
  try { known.push(owner()); } catch { /* no account connected */ }
  if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(a) && !/^0{16}/.test(a) && !known.some((k) => typeof k === 'string' && strip(k).toLowerCase() === a)) (globalThis.__tacitBoxes ||= new Set()).add(a);
  return value;
}
const NOT_CHECKED = 'The private route is not answering, so this was not checked. Try again in a minute.';
const namesBox = (data) => [...(globalThis.__tacitBoxes || [])].some((a) => String(data).toLowerCase().includes(a));
function markingBoxes(w) {
  for (const name of ['boxAt', 'newBox', 'boxOwner']) {
    if (typeof w[name] !== 'function') continue;
    const derive = w[name].bind(w);
    w[name] = (...args) => markBox(derive(...args));
  }
  return w;
}
// A deposit whose refund address is not the connected account may pay back to a box: its reads are held too.
function markRefund(refund) {
  let mine = null;
  try { mine = owner(); } catch { /* no account connected: held */ }
  if (String(refund).toLowerCase() !== mine) markBox(String(refund));
}
function configuredContracts() { return { ...V2_CONTRACTS, ...(globalThis.__tacitV2?.contracts || {}), ...(cfg.contracts || {}) }; }
function owner() {
  const value = typeof cfg.owner === 'function' ? cfg.owner() : cfg.owner;
  if (!/^0x[0-9a-f]{40}$/i.test(String(value || ''))) throw new Error('Connect an Ethereum wallet first.');
  return String(value).toLowerCase();
}
async function read(to, data) {
  if (typeof cfg.read !== 'function') throw new Error('The Ethereum wallet is not ready for Starfish.');
  return cfg.read(to, `0x${strip(data)}`);
}
async function readAt(to, data, blockTag = 'latest', chainId = Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1)) {
  if (typeof cfg.readAt === 'function') return cfg.readAt(to, `0x${strip(data)}`, blockTag, chainId);
  if (Number(chainId) === Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1) && blockTag === 'latest') return read(to, data);
  throw new Error('This page cannot read a settled Starfish block on that chain.');
}
async function blockAt(blockTag = 'latest', chainId = Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1)) {
  if (typeof cfg.getBlock !== 'function') throw new Error('This page cannot read a settled Starfish block yet.');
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
    // the word most endpoints gave, when at least quorumNeeded() gave it and more than gave any other: one endpoint that answers otherwise does not stop the wallet
    const ranked = [...seen.entries()].sort((x, y) => y[1] - x[1]);
    const [best, n] = ranked[0] || [null, 0];
    // a read that names a box and got no answer was held back from the open nodes: not checked, and said so
    if (!ranked.length && namesBox(selector)) throw Object.assign(new Error(NOT_CHECKED), { routeDown: true });
    if (n < quorumNeeded() || (ranked[1] && ranked[1][1] >= n)) throw new Error('Too few Ethereum endpoints agreed on a Starfish contract setting. Try again in a minute; nothing was prepared.');
    if (ranked.length > 1) console.warn(`Starfish: ${ranked.slice(1).reduce((t, r) => t + r[1], 0)} Ethereum endpoint(s) gave another value for a contract setting; ${n} agreed and were taken.`);
    return best;
  }
  const w = strip(await read(to, `0x${selector}`));
  if (w.length < 64) throw new Error('An Ethereum read of the Starfish contracts failed. Nothing was prepared.');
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
  // TidePool (four ERC-20 slots, no TAC switch): its tokens are read by tokenOf and fill the wallet's four never-pay-this fields
  if (Array.isArray(c.tokens)) {
    const [t1, t2, t3, t4] = await Promise.all([1, 2, 3, 4].map(async (i) => {
      const a = `0x${(await readWordQuorum(c.chain, `${SEL.tokenOf}${assetWord(i)}`)).slice(24)}`;
      if (String(c.tokens[i - 1] || '').toLowerCase() !== a) throw new Error(`The chain names ${a} for asset ${i} where this page was configured with ${c.tokens[i - 1]}. Nothing was prepared.`);
      return a;
    }));
    const boxHash = await readBytes32(c.boxes, SEL.boxHash, c.boxHash || null);
    return { chain: c.chain, zap: c.zap, boxes: c.boxes, registry: c.registry, tac: t2, switchedTac: t1, dai: t3, wsteth: t4, boxHash };
  }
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
function startWasm() {
  if (!wasmReady) wasmReady = initWasm().then((x) => { wasmOutput = x; return x; }, (e) => { wasmReady = null; throw e; });      // a failed load (a dropped connection) is tried again by the next ask, not kept
  return wasmReady;
}
// `known`: the chain's answers, where they are being read already (`readAhead`); null there is a read that failed, made again here.
async function initWallet(known = null) {
  const [, info] = await Promise.all([startWasm(), known ? known.then((x) => x || chainInfo()) : chainInfo()]);
  return info;
}
// A second deployment on this site (the SPX page's TidePool) keeps its records apart: `cfg.storeTag` prefixes every key this wallet writes,
// so its pending deposits, counters, boxes and activity never show in Starfish beta's wallet, which shares the origin's storage. Unset: the keys as ever.
function tagged(s) {
  const t = cfg.storeTag;
  if (!t || !s) return s;
  const k = (x) => `${t}|${x}`;
  return { getItem: (x) => s.getItem(k(x)), setItem: (x, v) => s.setItem(k(x), v), removeItem: (x) => s.removeItem(k(x)) };
}
const store = () => { try { return tagged(globalThis.localStorage || null); } catch { return null; } };
function storageGet(k) { try { return store()?.getItem(k) || null; } catch { return null; } }
let storageFailed = false;
const activityStore = store;
function storageSet(k, v) { try { store()?.setItem(k, v); return true; } catch { storageFailed = true; return false; } }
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
// An unreadable journal cannot authorize a replacement write or rule out a stale posting flag.
function pendingSnapshot(short, recover = false) {
  try {
    const storage = store(), key = pendingKey(short), raw = storage?.getItem(key);
    if (raw === undefined) return null;
    if (raw === null) return [];
    let rows;
    try { rows = JSON.parse(raw); } catch { /* preserve the original below */ }
    if (Array.isArray(rows)) return rows.filter((x) => x && x.id && x.payload);
    // Only a new, complete spend can start a fresh journal. Never overwrite a different backup.
    if (!recover) return null;
    const backup = key + ':corrupt';
    if (storage.getItem(backup) === null) storage.setItem(backup, raw);
    if (storage.getItem(backup) !== raw || storage.getItem(key) !== raw) return null;
    return [];
  } catch { return null; }
}
function pendingRead(short) { return pendingSnapshot(short) ?? []; }
// No cap on the rows: every row is a spend that has not landed (landed and refused ones are dropped), and its bytes are the only copy a forced send or a deposit's reclaim can be built
// from, so one is never evicted to make room (a count cap dropped the oldest in silence). When the browser's storage is full the write fails as a whole, the rows already kept stay, and
// `pendingPut` says so: `announce` tells the page its new spend was not saved.
function pendingWrite(short, rows) { return storageSet(pendingKey(short), JSON.stringify(rows)); }
function pendingPut(short, row) {
  const rows = pendingSnapshot(short, !!(row.id && row.payload)), key = String(row.id);
  if (!rows) return [];
  const at = rows.findIndex((x) => String(x.id) === key);
  if (at >= 0) rows[at] = { ...rows[at], ...row };
  else rows.push(row);
  return pendingWrite(short, rows) ? rows : [];
}
function pendingDrop(short, id) {
  const rows = pendingSnapshot(short)?.filter((x) => String(x.id) !== String(id));
  if (!rows) return [];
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
// How many endpoints must agree on a read: POOL_QUORUM, unless the host's `cfg.quorum()` says 1. A host says 1 only where the person chose, by their own
// setting, to trust the one endpoint they typed (the page's "Trust only my own node"); anything else the host returns, or a throw, stays at POOL_QUORUM.
const quorumNeeded = () => { try { return typeof cfg.quorum === 'function' && cfg.quorum() === 1 ? 1 : POOL_QUORUM; } catch { return POOL_QUORUM; } };
const POOL_AGREE_BPS = 50n;
const poolWorth = (asset, r) => { const t = new AssetTerms(Number(asset), readWord(r), readWord(r, 1)); try { return BigInt(t.paidOut(1_000_000_000n)); } finally { t.free?.(); } };
async function readChainPool(asset, direction = 'deposit', withCap = true) {
  const c = configuredContracts(), key = assetWord(asset), data = `0x${SEL.pools}${key}`;
  withCap &&= !c.noCaps;   // a deployment with no caps (TidePool) has no capOf to read
  const capAsk = withCap ? read(c.chain, `0x${SEL.capOf}${key}`) : null;
  capAsk?.catch(() => {});   // awaited below; a pool read that fails first is the error that shows
  let poolResult;
  if (typeof cfg.readEach === 'function') {
    const answers = (await cfg.readEach(c.chain, data)).filter((x) => x != null && strip(x).length >= 128);
    if (answers.length < quorumNeeded()) throw said('Too few Ethereum endpoints answered for the page to trust the pool rate. Try again in a minute.');
    const worths = answers.map((r) => poolWorth(asset, r));
    const at = (better) => worths.reduce((best, w, i) => (better(w, worths[best]) ? i : best), 0);
    if (direction === 'spend') {
      const hi = at((a, b) => a > b), lo = at((a, b) => a < b);
      if ((worths[hi] - worths[lo]) * 10_000n > worths[hi] * POOL_AGREE_BPS) throw said('Your Ethereum endpoints disagree about the pool. Try again in a minute.');
      poolResult = answers[hi];
    } else poolResult = answers[at((a, b) => a < b)];
  } else poolResult = await read(c.chain, data);
  return { asset: Number(asset), pool: readWord(poolResult), shares: readWord(poolResult, 1), cap: withCap ? readWord(await capAsk) : null };
}
// Reads of one pool asked for at the same moment (`balances` and `pendingIncoming` of one refresh) share one read. A read that has finished is never reused:
// the next call asks the endpoints again, so nothing here can make a price older than the read it joined.
const poolReads = new Map();
async function chainPool(asset, direction = 'deposit', withCap = true) {
  const key = `${Number(asset)}|${direction}|${withCap}|${String(configuredContracts().chain).toLowerCase()}`;
  let read = poolReads.get(key);
  if (!read) {
    const made = read = readChainPool(asset, direction, withCap);
    const done = () => { if (poolReads.get(key) === made) poolReads.delete(key); };
    poolReads.set(key, made); made.then(done, done);
  }
  return { ...(await read) };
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
// How a DAI deposit is paid for. DAI's own permit has no amount (it allows every DAI the holder has, for good), so it is never signed here. In order:
// an allowance that already covers the deposit is used as it stands (to the chain, or one an older deposit left with the zap); a DAI approval the holder
// already gave Permit2 takes a signature for exactly this deposit; otherwise the holder approves the chain for exactly the deposit, which the deposit spends to zero.
const DAI_APPROVAL_WAIT_MS = 10 * 60_000;
async function daiAllowance(token, who, spender) { return readWord(await read(token, `0x${SEL.allowance}${addr(who)}${addr(spender)}`)); }
async function daiApprove(token, who, spender, base, options) {
  options.onStage?.('approve', { step: 'wallet', amount: String(base / UNIT) });
  let hash;
  try { hash = sentHash(await sendTx({ to: token, data: staticCall(SEL.approve, [addr(spender), word(base)]), value: 0n, label: 'Approve this DAI deposit' })); }
  catch (e) {
    const text = sendFailureText(e, 3);
    throw said(/cancelled/.test(text) ? 'You cancelled the DAI approval in your wallet. Nothing was sent.' : text, { cause: e });
  }
  options.onStage?.('approve', { step: 'mining', txHash: hash });
  const until = Date.now() + DAI_APPROVAL_WAIT_MS;
  for (;;) {
    if (await daiAllowance(token, who, spender).catch(() => 0n) >= base) return;
    const status = hash && cfg.txStatus ? await Promise.resolve(cfg.txStatus(hash)).catch(() => null) : null;
    if (status === 'reverted') throw said('The DAI approval failed on Ethereum, so nothing was deposited. Press Deposit to try again.');
    if (status === 'mined' && await daiAllowance(token, who, spender) < base) throw said('The DAI approval confirmed for less than this deposit, so nothing was deposited. Press Deposit and keep the amount your wallet suggests.');
    if (Date.now() >= until) throw said('The DAI approval has not confirmed yet, so nothing was deposited. Once it confirms, press Deposit again.');
    await pause(Number(cfg.pollMs ?? 3000));
  }
}
// What became of a sent transaction: 'mined' or 'reverted' once its receipt is read (cfg.txStatus), or null when no receipt came within `waitMs`
// or no reader is configured (the caller goes on: only a revert is a reason to stop).
async function txOutcome(hash, waitMs = 180_000) {
  if (!hash || !cfg.txStatus) return null;
  const until = Date.now() + waitMs;
  for (;;) {
    const status = await Promise.resolve(cfg.txStatus(hash)).catch(() => null);
    if (status === 'mined') return status;
    // one endpoint's "reverted" is read again before anything is dropped on it: a real deposit's record goes only on a revert read twice
    if (status === 'reverted') { await pause(Number(cfg.pollMs ?? 3000)); const again = await Promise.resolve(cfg.txStatus(hash)).catch(() => null); if (again === 'reverted' || again === 'mined') return again; }
    if (Date.now() >= until) return null;
    await pause(Number(cfg.pollMs ?? 3000));
  }
}
async function daiDeposit(built, token, who, c, options) {
  const base = amountBase(built.spent.depositAmount());
  if (readWord(await read(token, `0x${SEL.balanceOf}${addr(who)}`)) < base) throw said('Not enough DAI in your wallet for this deposit. Nothing was sent.');
  const [toChain, toZap, toPermit2] = await Promise.all([c.chain, c.zap, PERMIT2].map((s) => daiAllowance(token, who, s)));
  let out;
  if (toChain >= base) out = { to: c.chain, data: chainDepositData(built.asset, built.spent, built.refund) };
  else if (toZap >= base) {
    // no signature: the zap passes over a permit that does not verify and pulls on the allowance it has
    out = { to: c.zap, data: daiPermitData(built.asset, built.spent, built.refund, 0n, 0n, `0x${'00'.repeat(64)}1b`) };
  } else if (toPermit2 >= base) {
    // Permit2's signature-transfer nonces are unordered, each good once: a random one
    const nonce = randomNonce(), deadline = BigInt(now() + 1800);
    options.onStage?.('sign', { amount: String(built.spent.depositAmount()) });
    const sig = await signTypedData({
      types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], PermitTransferFrom: [{ name: 'permitted', type: 'TokenPermissions' }, { name: 'spender', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }], TokenPermissions: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }] },
      primaryType: 'PermitTransferFrom', domain: { name: 'Permit2', chainId: Number(cfg.chainId || 1), verifyingContract: PERMIT2 },
      message: { permitted: { token, amount: String(base) }, spender: c.zap, nonce: String(nonce), deadline: String(deadline) },
    }, who);
    out = { to: c.zap, data: permit2Data(built.asset, built.spent, built.refund, nonce, deadline, sig) };
  } else {
    await daiApprove(token, who, c.chain, base, options);
    out = { to: c.chain, data: chainDepositData(built.asset, built.spent, built.refund) };
  }
  // the rate can move while an approval or a signature is waited for: a deposit the chain would now refuse is stopped before its spend is posted
  const stale = readWord(await read(c.chain, `0x${SEL.stale}${assetWord(built.asset)}${word(built.spent.depositShares())}${word(built.spent.depositAmount())}`));
  if (stale !== 0n) throw said('The pool rate moved while you were confirming, so nothing was deposited. Press Deposit again for a fresh quote.');
  return out;
}
function chainDepositData(asset, spent, refund) { return staticCall(SEL.deposit, [assetWord(asset), word(spent.depositShares()), word(spent.depositAmount()), wordBytes(hex(spent.body())), addr(refund)]); }
function ethWstethData(asset, spent, refund) { return staticCall(SEL.ethWst, [assetWord(asset), word(spent.depositShares()), word(spent.depositAmount()), wordBytes(hex(spent.body())), addr(refund)]); }
// DAI or wstETH paid for in ETH (TacitV2SwapZap): zQuoter builds the exact-output swap, with the zap as its recipient, and names the most ETH it can cost.
const SWAP_SEL = Object.freeze({ quote: 'e7798987', deposit: 'e6d51f19' }), SWAP_SLIPPAGE_BPS = 30n, SWAP_AGREE_BPS = 200n;
// What is confirmed leaves the price this much room to rise while the proof is made.
const swapCeiling = (max) => max * 10_100n / 10_000n;
const isSwapKind = (asset, kind) => kind === 'eth-swap' && (Number(asset) === 3 || Number(asset) === 4 || (Number(asset) === 2 && !!configuredContracts().swapZapTac));
const swapZapFor = (c, asset) => (Number(asset) === 2 ? c.swapZapTac : c.swapZap);
// TAC has no quoter: the zap prices it itself, for each share of the ETH sent to the Tacit AMM beside the Precision pool.
const TAC_COST_SEL = '9b5be290', TAC_SPLITS = Object.freeze([0n, 5_000n, 7_500n]);
async function tacQuote(zap, units) {
  const best = await Promise.all(TAC_SPLITS.map(async (bps) => {
    const data = `0x${TAC_COST_SEL}${word(amountBase(units))}${word(bps)}`;
    const ok = (x) => typeof x === 'string' && /^0x[0-9a-f]{64}$/i.test(x) && BigInt(x) > 0n;
    let cost = null;
    if (typeof cfg.readEach !== 'function') {
      const x = await read(zap, data).catch(() => null);
      if (ok(x)) cost = BigInt(x);
    } else {
      // as for a route: two endpoints must name about the same price (one, where the person trusts only their own)
      const all = (await cfg.readEach(zap, data)).filter(ok).map((x) => BigInt(x)).sort((x, y) => (x < y ? -1 : 1));
      if (quorumNeeded() === 1) cost = all[0] ?? null;
      else for (let i = 0; i + 1 < all.length && cost == null; i++) if ((all[i + 1] - all[i]) * 10_000n <= all[i] * SWAP_AGREE_BPS) cost = all[i];
    }
    return cost == null ? null : { route: bps ? word(bps) : '', max: cost * (10_000n + SWAP_SLIPPAGE_BPS) / 10_000n };
  }));
  return best.filter(Boolean).sort((x, y) => (x.max < y.max ? -1 : 1))[0] || null;
}
function decodeSwapQuote(result) {
  const s = strip(result || '');
  if (s.length < 9 * 64) return null;
  const at = Number(readWord(s, 4)) * 2, len = Number(BigInt(`0x${s.slice(at, at + 64) || '0'}`));
  const route = s.slice(at + 64, at + 64 + len * 2), max = readWord(s, 6);
  return len >= 68 && route.length === len * 2 && max > 0n ? { route, max } : null;
}
// What a route swaps through, without its price limit and deadline: selector, recipient, direction, venue words, tokens and amount.
// By selector: the route's length in words, and how many of them lead up to and include the amount. null: not a route the zap takes.
const SWAP_ROUTES = Object.freeze({
  c391b381: [2, 2], // ethToExactWSTETH
  '6e0a4f98': [7, 5], // swapV2
  afeae12b: [8, 6], // swapV3
  '21c0dad2': [9, 7], // swapV4
  '9d5b5af8': [10, 8], // swapVZ
});
function swapVenue(route) {
  const r = route.toLowerCase(), sel = r.slice(0, 8), shape = SWAP_ROUTES[sel];
  if (!shape || r.length !== 8 + shape[0] * 64) return null;
  // on V2 the deadline word also picks the pool: all ones is Sushi
  // on V2 and zAMM the deadline word also picks the pool: all ones is Sushi on V2 and the first zAMM on zAMM
  return r.slice(0, 8 + shape[1] * 64) + (/^f+$/.test(r.slice(-64)) ? (sel === '6e0a4f98' ? ':sushi' : sel === '9d5b5af8' ? ':zamm0' : '') : '');
}
async function swapQuote(info, asset, units, deadline) {
  const c = configuredContracts(), token = tokenFor(info, asset);
  if (!/^0x[0-9a-f]{40}$/i.test(String(swapZapFor(c, asset) || '')) || !token) throw said('Paying with ETH is not available. Nothing was sent.');
  if (Number(asset) === 2) {
    // once TAC has switched, the zap still prices the old TAC, which the chain no longer takes
    if (tacSwitched(info)) throw said('Paying with ETH is not available for TAC right now. Nothing was sent. Pay with TAC.');
    const q = await tacQuote(c.swapZapTac, units);
    if (!q) throw said('There is no ETH price for this much TAC that two Ethereum nodes agree on right now. Nothing was sent. Try again, try another amount, or pay with TAC.');
    return q;
  }
  const data = `0x${SWAP_SEL.quote}${addr(c.swapZap)}${word(1)}${word(0)}${addr(token)}${word(amountBase(units))}${word(SWAP_SLIPPAGE_BPS)}${word(deadline)}`;
  const none = `There is no ETH price for this much ${tokenName(asset)} right now. Nothing was sent. Try another amount, or pay with ${tokenName(asset)}.`;
  if (typeof cfg.readEach !== 'function') {
    const q = cheaper(decodeSwapQuote(await read(c.quoter, data).catch(() => null)), Number(asset) === 4 ? await lidoQuote(c, units, false) : null);
    if (!q) throw said(none);
    return q;
  }
  const lido = Number(asset) === 4 ? await lidoQuote(c, units, true) : null;
  // the price is an endpoint's word, and it bounds what the swap may take: two endpoints must name about the same
  const all = (await cfg.readEach(c.quoter, data)).map(decodeSwapQuote).filter(Boolean).sort((x, y) => (x.max < y.max ? -1 : 1));
  if (!all.length) throw said(none);
  // where the person trusts only the one endpoint they typed, its answer is the price and the route
  if (quorumNeeded() === 1) return cheaper(all[0], lido);
  // the route too: it is taken only when two endpoints name the same venue for it, so one endpoint cannot pick the pool
  for (let i = 0; i < all.length; i++) {
    const venue = swapVenue(all[i].route);
    if (!venue) continue;
    for (let j = i + 1; j < all.length; j++) {
      if ((all[j].max - all[i].max) * 10_000n <= all[i].max * SWAP_AGREE_BPS && swapVenue(all[j].route) === venue) return cheaper(all[i], lido);
    }
  }
  if (lido) return lido;
  throw said('The price of this swap could not be checked on two Ethereum endpoints. Nothing was sent. Try again in a moment.');
}
// wstETH can also be minted at Lido's own rate (zRouter ethToExactWSTETH, paid to the zap): whichever of that and the swap costs less is taken
const LIDO_ROUTE = 'c391b381';
const tacSwitched = (info) => !!info?.switchedTac && strip(info.tac || '').toLowerCase() === strip(info.switchedTac).toLowerCase();
const cheaper = (a, b) => (!a ? b : !b ? a : b.max < a.max ? b : a);
async function lidoQuote(c, units, quorum) {
  const base = amountBase(units), data = `0x${SEL.wstethCost}${word(units)}`;   // the Zap prices Starfish units (1e-8 wstETH)
  const ok = (x) => typeof x === 'string' && /^0x[0-9a-f]{64}$/i.test(x) && BigInt(x) > 0n;
  let cost = null;
  if (!quorum || typeof cfg.readEach !== 'function') {
    const x = await read(c.zap, data).catch(() => null);
    if (ok(x)) cost = BigInt(x);
  } else {
    const all = (await cfg.readEach(c.zap, data).catch(() => [])).filter(ok).map((x) => BigInt(x)).sort((x, y) => (x < y ? -1 : 1));
    if (quorumNeeded() === 1) cost = all[0] ?? null;
    else for (let i = 0; i + 1 < all.length && cost == null; i++) if ((all[i + 1] - all[i]) * 10_000n <= all[i] * SWAP_AGREE_BPS) cost = all[i];
  }
  // the room covers Lido's daily rate update landing in between: ETH not needed comes back
  return cost == null ? null : { route: `${LIDO_ROUTE}${addr(c.swapZap)}${word(base)}`, max: cost * (10_000n + SWAP_SLIPPAGE_BPS) / 10_000n };
}
function ethText(wei) {
  const up = (BigInt(wei) + 999_999_999_999n) / 1_000_000_000_000n, frac = String(up % 1_000_000n).padStart(6, '0').replace(/0+$/, '');
  return `${up / 1_000_000n}${frac ? `.${frac}` : ''}`;
}
function swapNote(asset, max, gets) {
  return `${formatValue(gets)} ${tokenName(asset)} lands private: the fee is bought on top of it.\nYou pay at most ${ethText(max)} ETH, plus the network fee. The swap to ${tokenName(asset)} and the deposit are one transaction, and ETH it does not need comes back in it.\nIf this deposit is never picked up, it is returned to you in ${tokenName(asset)}, not ETH, after 7 days.`;
}
function ethSwapData(asset, spent, refund, deadline, route) {
  return `0x${SWAP_SEL.deposit}${depositTuple(asset, spent, refund)}${word(deadline)}${word(224)}${dynamicBytes(route)}`;
}
// DAI paid for in USDC, USDT or USDS (TacitV2StableZap): a Permit2 signature pulls the pay token and the zap swaps
// it to DAI itself, so only DAI (asset 3) takes this kind. `isSwapKind`'s ETH path is untouched by any of this.
const isStableKind = (asset, kind) => kind === 'stable-swap' && Number(asset) === 3;
function stableSwapData(asset, spent, refund, token, amountIn, minDy, nonce, deadline, signature) {
  const d = depositTuple(asset, spent, refund), s = strip(signature);
  return `0x${SEL.stableSwap}${d}${addr(token)}${word(amountIn)}${word(minDy)}${word(nonce)}${word(deadline)}${word(352)}${dynamicBytes(s)}`;
}
function stableNote(payKey, amountIn, decimals, daiValue) {
  const symbol = STABLE_PAY.find((p) => p.key === payKey)?.symbol || payKey.toUpperCase();
  const shown = Number(amountIn) / 10 ** decimals;
  return `${formatValue(daiValue)} DAI lands private, zapped from ${symbol}: the fee is bought on top of it.\nYou pay up to ${shown.toLocaleString('en-US', { maximumFractionDigits: 6 })} ${symbol}, plus the network fee. The swap to DAI and the deposit are one transaction, and ${symbol} it does not need comes back as DAI.\nIf this deposit is never picked up, it is returned to you in DAI, not ${symbol}, after 7 days.`;
}
// Curve prices USDC and USDT into DAI live, through the zap's own view. USDS has no such view here (Uniswap's own
// quoter reverts by design to return its answer, which is not safe to read from a page the way Curve's view is), so
// it gets a flat buffer instead: DAI and USDS trade close to 1:1, and this only sizes how much is pulled -- the
// zap's own floor (`minDy`, set to exactly the DAI this deposit asks for) is what actually protects the deposit.
const STABLE_SLIPPAGE_BPS = 50n;
// The DAI (in wei) an amount of the pay token buys now: Curve's own view for USDC and USDT, USDS at par (as `stableAmountIn` sizes it).
async function stableOut(c, payKey, amountIn) {
  if (payKey === 'usds') return amountIn;
  return readAgreedWord(stableZapOf(c, payKey), `${SEL.stableQuote}${addr(c[payKey])}${word(amountIn)}`);   // (the deposit and the swap's floor are sized by it: no one endpoint's word is enough)
}
// USDS goes into DAI through Uniswap's one DAI/USDS pool (0.3%), which is thin: a swap bigger than the DAI it holds cannot fill, and the zap's exact-output swap then reverts. Three quarters
// of the DAI the pool holds is taken as the most that comes in as USDS at one time (a read by quorum); a deposit above it is refused here, before any signature, with the way out.
const USDS_POOL = '0xe9F1E2EF814f5686C30ce6fb7103d0F780836C67';
export async function usdsRoom() {
  return BigInt(`0x${await readWordQuorum('0x6B175474E89094C44Da98b954EedeAC495271d0F', `70a08231${addr(USDS_POOL)}`)}`) * 75n / 100n;
}
async function checkUsdsRoom(daiWei) {
  const room = await usdsRoom();
  if (BigInt(daiWei) > room) throw said(`The USDS pool holds little DAI right now: about ${formatValue(room / UNIT)} DAI at most can come in as USDS at once. Use USDC or USDT for more. Nothing was sent.`);
}
// USDe is paid out of one Curve pool whose DAI side is small (about 60k DAI), and BOLD goes through a deep BOLD/USDC pool: the same three-quarters rule, read off the pool's own balance by quorum. → DAI wei.
const USDE_POOL = '0xF36a4BA50C603204c3FC6d2dA8b78A7b69CBC67d', BOLD_POOL = '0xEFc6516323FbD28e80B85A497B65A86243a54B3E', USDC_TOKEN = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
export async function stableRoom(key) {
  if (key === 'usds') return usdsRoom();
  if (key === 'usde') return BigInt(`0x${await readWordQuorum(DAI_TOKEN, `70a08231${addr(USDE_POOL)}`)}`) * 75n / 100n;
  if (key === 'bold') return BigInt(`0x${await readWordQuorum(USDC_TOKEN, `70a08231${addr(BOLD_POOL)}`)}`) * 10n ** 12n * 75n / 100n;
  return null;
}
async function checkStableRoom(key, daiWei) {
  if (key === 'usds') return checkUsdsRoom(daiWei);
  if (key !== 'usde' && key !== 'bold') return;
  const room = await stableRoom(key);
  if (BigInt(daiWei) > room) throw said(`The ${key === 'usde' ? 'USDe' : 'BOLD'} pool holds little ${key === 'usde' ? 'DAI' : 'USDC'} right now: about ${formatValue(room / UNIT)} DAI at most can come in as ${key === 'usde' ? 'USDe' : 'BOLD'} at once. Use USDC or USDT for more. Nothing was sent.`);
}
// Paying an exact amount: what lands is sized off its own quote, less the same cushion, and nothing is bought on top.
const stableLandsFor = (out) => out * (10_000n - STABLE_SLIPPAGE_BPS) / 10_000n / 10_000_000_000n;
function stableExactNote(payKey, pay, decimals, landed) {
  const symbol = STABLE_PAY.find((p) => p.key === payKey)?.symbol || payKey.toUpperCase();
  const shown = Number(pay) / 10 ** decimals;
  return `You pay exactly ${shown.toLocaleString('en-US', { maximumFractionDigits: 6 })} ${symbol}, plus the network fee. About ${formatValue(landed)} DAI lands private, after the node fee. Any DAI the swap returns above the deposit comes back to your wallet. The swap to DAI and the deposit are one transaction.`;
}
async function stableAmountIn(c, payKey, base) {
  const token = c[payKey], decimals = STABLE_PAY.find((p) => p.key === payKey)?.decimals ?? 18;
  const scale = 10n ** BigInt(18 - decimals);
  let amountIn = (base / scale) * (10_000n + STABLE_SLIPPAGE_BPS) / 10_000n + 1n;
  if (payKey === 'usds') { await checkUsdsRoom(base); return amountIn; }
  await checkStableRoom(payKey, base);
  // The quote sizes what the wallet is asked to pay, all of which the zap swaps. It is read as the endpoints agree on it, and a read that fails stops the
  // deposit: taken as "nothing comes out", it would size the payment up round after round (to a sixth over par) on no price at all, and what is paid over
  // the pool's true price is room for whoever orders the block. A pool that still does not give the amount after the last round stops it too.
  for (let k = 0; k < 6; k++) {
    const dy = await readAgreedWord(stableZapOf(c, payKey), `${SEL.stableQuote}${addr(token)}${word(amountIn)}`);
    if (dy >= base) return amountIn;
    amountIn += amountIn / 40n + 1n;
  }
  throw said(`The pool does not give that much DAI for ${payKey.toUpperCase()} near its price right now. Nothing was sent. Try a smaller amount, or pay with another coin.`);
}
const USDT_TOKEN = '0xdac17f958d2ee523a2206206994597c13d831ec7';
// Lets Permit2 move `needed` of `token` (exactly that much, never an unlimited amount). USDT refuses to change an allowance that is not zero, so
// it is set to zero first. Each approval is waited for on Ethereum.
async function stableApprovePermit2(token, who, options, needed) {
  needed = BigInt(needed);
  const have = await daiAllowance(token, who, PERMIT2).catch(() => 0n);
  if (have >= needed) return;
  const approve = async (amount, label) => {
    options.onStage?.('approve', { step: 'wallet', amount: String(amount) });
    let hash;
    try { hash = sentHash(await sendTx({ to: token, data: staticCall(SEL.approve, [addr(PERMIT2), word(amount)]), value: 0n, label })); }
    catch (e) {
      const text = sendFailureText(e, 3);
      throw said(/cancelled/.test(text) ? 'You cancelled the approval in your wallet. Nothing was sent.' : /refused this deposit/.test(text) ? 'Your wallet could not send the approval for Permit2. Nothing was deposited.' : text, { cause: e });
    }
    options.onStage?.('approve', { step: 'mining', txHash: hash });
    const until = Date.now() + DAI_APPROVAL_WAIT_MS;
    for (;;) {
      const now = await daiAllowance(token, who, PERMIT2).catch(() => null);
      if (now != null && (amount === 0n ? now === 0n : now >= amount)) return;
      const status = hash && cfg.txStatus ? await Promise.resolve(cfg.txStatus(hash)).catch(() => null) : null;
      if (status === 'reverted') throw said('The approval failed on Ethereum, so nothing was deposited. Press Deposit to try again.');
      if (Date.now() >= until) throw said('The approval has not confirmed yet, so nothing was deposited. Once it confirms, press Deposit again.');
      await pause(Number(cfg.pollMs ?? 3000));
    }
  };
  if (have > 0n && String(token).toLowerCase() === USDT_TOKEN) await approve(0n, 'Reset the USDT allowance for Permit2 (USDT needs this first)');
  await approve(needed, 'Approve this amount for Permit2');
}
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
  if (typeof cfg.sendTx !== 'function') throw new Error('The Ethereum wallet is not ready for Starfish.');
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
  if (was && was !== now) throw new Error(`This Starfish key already committed its recovery to ${was}. The chain pays the earliest commitment, so a new commitment to ${now} cannot replace it. Recover to ${was}, or use a different Starfish key. Nothing was sent.`);
}
// Whether Ethereum holds this key's commitment to `address` on any deployment (`commits(commitment)` is the time it was made, 0 for none). A read that fails throws:
// the exit does not start on a guess.
async function exodusCommitted(wallet, address, deployments, elsewhere) {
  if (!/^0x[0-9a-f]{40}$/i.test(String(address))) return false;
  const calls = json(wallet.exodusCommitCalls(bytes(address, 20), elsewhere));
  for (const [i, call] of calls.entries()) {
    if (readWord(await readAt(call.to, `0x${SEL.commits}${strip(call.data).slice(-64)}`, 'latest', deployments[i]?.chainId)) > 0n) return true;
  }
  return false;
}
// Waits until the chain's time has passed `target` (the commit's time and the contract's REVEAL_DELAY), then returns readings taken at a settled block that is itself
// past it. The wallet builds the bind from the readings it is handed and refuses ones from before the delay ("not REVEAL_DELAY old yet"), so the readings taken right
// after the commit (`first`) are not the ones to bind with: the page that waited an hour in its tab would otherwise fail at the last step and ask to start again.
// The readings a bind is built from, checked with several endpoints for every deployment read: the chain is frozen, and the commitment is there from the
// time the reading gave.
async function exodusAgreed(calls, reads) {
  const here = Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1);
  for (const [i, call] of calls.entries()) {
    const r = reads[i];
    if (Number(r.deployment.chainId) !== here) throw new Error('This page cannot check a commitment on that chain with more than one endpoint. Nothing was sent.');
    const [committed, frozen] = await Promise.all([readWordQuorum(call.to, `${SEL.commits}${strip(call.data).slice(-64)}`), i === 0 ? readWordQuorum(call.to, SEL.frozen) : null]);
    if (BigInt(`0x${committed}`) === 0n || BigInt(`0x${committed}`) !== BigInt(r.committed)) throw new Error('The Ethereum endpoints do not agree that your recovery commitment is on chain. Nothing was sent. Try again in a few minutes.');
    if (i === 0 && BigInt(`0x${frozen}`) !== 1n) throw new Error('The Ethereum endpoints do not agree that the chain is frozen. Nothing was sent.');
  }
}
async function exodusReadsPast(wallet, calls, minimumByChain, options, target, first) {
  const chainId = first[0].deployment.chainId;
  for (;;) {
    checkAbort(options.signal);
    const timestamp = blockTime(await blockAt('latest', chainId));
    if (timestamp >= target) {
      const reads = await exodusReads(wallet, calls, minimumByChain, options);
      if (reads[0].now >= target) return reads;
      options.onStage?.('settling', { reads });   // the latest block is past it but the settled one (a couple of blocks back) is not yet
    } else options.onStage?.('waiting', { reads: first, target, timestamp });
    await pause(Number(options.pollMs ?? 10_000));
  }
}
async function exodus(wallet, payout, options = {}) {
  const to = bytes(payout || owner(), 20), deployments = exodusDeployments(), elsewhere = deploymentAddresses(deployments.slice(1));
  await assertPayable(hex(to));
  const payoutKey = exodusPayoutKey(wallet.shortAddress());
  // The address written down binds only when Ethereum has its commitment. It is written when a commit is sent: one that never reached a block binds nothing, and
  // neither does a record that came from somewhere else (a file of records). Such a record is passed over, and replaced when this commit goes out.
  const stored = storageGet(payoutKey);
  if (stored && String(stored).toLowerCase() !== hex(to).toLowerCase() && await exodusCommitted(wallet, stored, deployments, elsewhere)) checkExodusPayout(stored, hex(to));
  const rawCalls = json(wallet.exodusCommitCalls(to, elsewhere));
  const calls = rawCalls.map((call, i) => ({ ...call, chainId: deployments[i]?.chainId }));
  if (!calls.length || calls.length !== deployments.length) throw new Error('The Starfish wallet could not build its exodus commit calls.');
  options.onStage?.('committing', { calls });
  const sent = [], minimumByChain = new Map();
  for (const call of calls) {
    const tx = await sendExodusTx(call, { label: `Commit Starfish recovery on chain ${call.chainId}` });
    sent.push(tx);
    // the address is held only once a commit is out: a wallet prompt that was refused commits nothing, and must not lock the address
    if (sent.length === 1) storageSet(payoutKey, hex(to));
    const n = blockNumber(tx.receipt);
    if (n) minimumByChain.set(Number(call.chainId), n > (minimumByChain.get(Number(call.chainId)) || 0n) ? n : minimumByChain.get(Number(call.chainId)));
  }
  options.onStage?.('reading', { commits: sent });
  const committed = await exodusReads(wallet, calls, minimumByChain, options);
  const target = committed[0].committed + BigInt(EXODUS_REVEAL_DELAY);
  const reads = await exodusReadsPast(wallet, calls, minimumByChain, options, target, committed);
  await exodusAgreed(calls, reads);
  options.onStage?.('binding', { reads });
  const bind = hex(wallet.exodusBindCall(to, elsewhere, exodusReadings(reads)));
  const binding = await sendExodusTx({ chainId: calls[0].chainId, to: calls[0].to, data: bind }, { label: 'Bind Starfish recovery' });
  return { payout: hex(to), commits: sent, reads, bind: binding, revealAt: target };
}
// After the bind: the payout. `exit` pays a binding only once it is BIND_SETTLE (one day) old, and credits `owed`, which `withdraw` pays out.
// Where it stands is read from Ethereum alone. The frozen state's bytes and each nullifier's absence witness come from a leader (`GET /exodus`):
// the contract checks both, and the bind already made the nullifier key public, so asking for them tells the leader nothing new.
const EXODUS_BIND_SETTLE = 86_400n;
const EXODUS_SEL = Object.freeze({ bindings: '2680c7d8', hasher: '568781a1', ownerOf: 'a67e84b1', owed: 'a7bd6f1b', withdraw: '1b258d50' });
const ALREADY_EXITED = /AlreadyExited|f6596278/i;
async function exodusStatus(wallet, payout = null) {
  const stored = storageGet(exodusPayoutKey(wallet.shortAddress()));
  let who = stored || payout;
  if (!who) { try { who = owner(); } catch { who = null; } }
  const deployments = exodusDeployments();
  if (!who) {
    // No payout is known yet: a recovery-phrase account that has not connected a wallet. What an exit has committed depends on the payout, but whether
    // the chain is frozen does not, so that much is read; the exit asks for the payout wallet when it starts, and the status is read again with it.
    const d = deployments[0], settled = await settledBlock(d, 0n, Number(cfg.exodusConfirmations ?? 2));
    const core = hex(d.lander), frozen = readWord(await readAt(core, `0x${SEL.frozen}`, settled.tag, d.chainId)) !== 0n;
    return { payout: null, core, chainId: Number(d.chainId), frozen, committed: 0n, now: blockTime(settled.block), owed: {}, stage: frozen ? 'frozen' : 'open' };
  }
  const to = bytes(who, 20), elsewhere = deploymentAddresses(deployments.slice(1));
  const calls = json(wallet.exodusCommitCalls(to, elsewhere)).map((call, i) => ({ ...call, chainId: deployments[i]?.chainId }));
  if (!calls.length || calls.length !== deployments.length) throw new Error('The Starfish wallet could not build its exodus commit calls.');
  const core = calls[0].to, chainId = Number(calls[0].chainId), confirmations = Number(cfg.exodusConfirmations ?? 2);
  const reads = await Promise.all(calls.map(async (call) => {
    const d = deploymentOf(call), settled = await settledBlock(d, 0n, confirmations);
    const commitment = `0x${strip(call.data).slice(-64)}`;
    const [committed, frozen] = await Promise.all([readAt(call.to, `0x${SEL.commits}${commitment.slice(2)}`, settled.tag, d.chainId), readAt(call.to, `0x${SEL.frozen}`, settled.tag, d.chainId)]);
    return { deployment: d, tag: settled.tag, block: settled.block, committed: readWord(committed), now: blockTime(settled.block), frozen: readWord(frozen) !== 0n };
  }));
  const r = reads[0], base = { payout: hex(to), core, chainId, frozen: r.frozen, committed: r.committed, now: r.now, owed: {} };
  if (!r.frozen) return { ...base, stage: 'open' };
  if (r.committed === 0n) return { ...base, stage: 'frozen' };
  const bindAt = r.committed + BigInt(EXODUS_REVEAL_DELAY);
  let owner32 = null;
  if (r.now >= bindAt && reads.every((x) => x.committed > 0n && x.committed < x.now)) {
    try {
      await exodusAgreed(calls, reads);
      const call = strip(wallet.exodusBindCall(to, elsewhere, exodusReadings(reads)));
      const hasher = `0x${strip(await readAt(core, `0x${EXODUS_SEL.hasher}`, 'latest', chainId)).slice(24, 64)}`;
      owner32 = strip(await readAt(hasher, `0x${EXODUS_SEL.ownerOf}${call.slice(8, 72)}${call.slice(72, 136)}`, 'latest', chainId)).slice(0, 64);
    } catch { owner32 = null; }
  }
  if (!owner32) return { ...base, stage: 'committed', bindAt };
  const b = strip(await readAt(core, `0x${EXODUS_SEL.bindings}${owner32}`, 'latest', chainId));
  const boundTo = `0x${b.slice(24, 64)}`.toLowerCase(), boundAt = readWord(b, 2);
  if (/^0x0{40}$/.test(boundTo)) return { ...base, stage: 'committed', bindAt };
  if (boundTo !== hex(to).toLowerCase()) return { ...base, stage: 'elsewhere', boundTo };
  const payoutAt = boundAt + EXODUS_BIND_SETTLE;
  const owedRows = await Promise.all([1, 2, 3, 4].map(async (id) => [id, readWord(await readAt(core, `0x${EXODUS_SEL.owed}${WORD(id)}${WORD(BigInt(hex(to)))}`, 'latest', chainId))]));
  return { ...base, stage: r.now >= payoutAt ? 'payable' : 'bound', boundAt, payoutAt, owed: Object.fromEntries(owedRows) };
}
const STATE_LEN = 2264, STATE_NF = 1064, WITNESS_LEN = 32 * 3 + 8 + 32 * 32;
const STATE_SEL = 'c19d93fb', NF_ROOT_SEL = 'd3b4feca';
/// The frozen state's bytes, checked as `freeze` checked them (sha256("tacit-v2-state" ‖ s) is the contract's `state`), and the nullifier
/// root and size `exit` reads from them.
async function checkFrozenState(core, chainId, state) {
  if (state.length !== STATE_LEN) throw new Error('A leader gave a frozen state of the wrong size. Nothing was sent. Try another leader.');
  const [want, hasherWord] = await Promise.all([readAt(core, `0x${STATE_SEL}`, 'latest', chainId), readAt(core, `0x${EXODUS_SEL.hasher}`, 'latest', chainId)]);
  const got = strip(await sha256(concat(te.encode('tacit-v2-state'), state)));
  if (got.toLowerCase() !== strip(want).slice(0, 64).toLowerCase()) throw new Error('A leader gave a frozen state that does not match Ethereum’s. Nothing was sent. Try another leader.');
  const nfSize = state.slice(STATE_NF + 32, STATE_NF + 40).reduce((n, b) => (n << 8n) | BigInt(b), 0n);
  return { nfRoot: strip(state.slice(STATE_NF, STATE_NF + 32)), nfSize, hasher: `0x${strip(hasherWord).slice(24, 64)}` };
}
/// One nullifier's absence witness (nullifier ‖ low value ‖ low next ‖ index (8 bytes) ‖ 32 path words), checked as `_exit` checks it:
/// the low record is in the frozen tree (its root, through the contract's HASHER) and the nullifier falls strictly between it and its next.
async function witnessHolds(w, nullifier, { nfRoot, nfSize, hasher, chainId }) {
  if (w.length !== WITNESS_LEN || strip(w.slice(0, 32)) !== strip(nullifier)) return false;
  const nf = BigInt(hex(w.slice(0, 32))), low = BigInt(hex(w.slice(32, 64))), next = BigInt(hex(w.slice(64, 96)));
  const index = w.slice(96, 104).reduce((n, b) => (n << 8n) | BigInt(b), 0n);
  if (index >= nfSize || low >= nf || (next !== 0n && nf >= next)) return false;
  const data = `0x${NF_ROOT_SEL}${strip(w.slice(32, 64))}${strip(w.slice(64, 96))}${WORD(index)}${strip(w.slice(104))}`;
  return strip(await readAt(hasher, data, 'latest', chainId)).slice(0, 64).toLowerCase() === nfRoot.toLowerCase();
}
/// Where the frozen state and the witnesses are asked for. A page may give `cfg.exodusSources` (every leader it knows, on or off, the seats'
/// announced ones too): each is asked in turn and the first answer that passes the checks is taken, so one leader that is down or wrong does
/// not stop the exit. Without it, the page's own leader route is asked, as before.
async function exodusAskers() {
  const viaRoute = (rel) => v2Fetch(rel).catch(() => null);
  if (!cfg.exodusSources) return [viaRoute];
  const urls = [...new Set(((await cfg.exodusSources()) || []).map((u) => String(u).replace(/\/+$/, '')).filter(Boolean))];
  const direct = (u) => (rel) => fetch(`${u}${rel}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return [viaRoute, ...urls.map(direct)];
}
/// Whether this page can read the chain's own block records to rebuild its state (exodus-local.js): it needs a reader of logs, and the
/// deployment must be the beta's (the alpha's records are not the beta's).
function canRebuild(chainId) {
  return typeof cfg.getLogs === 'function' && !onAlpha('chain') && Number(chainId) === Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1);
}
// A rebuild kept for the next ask: reading every block takes a while, and a retry (after a cancel, a dropped connection, or a chain that moved
// on while it was read) goes on from the block it reached instead of reading them all again.
const rebuilds = new Map();
/// The chain's state rebuilt from the landing contract's own `Published` logs, with no leader asked: the bytes a leader's `/exodus` gives, and
/// the nullifier tree its witnesses are read from. The bytes are held to the contract's `state` as a leader's are, so a record an endpoint gets
/// wrong cannot pass. The first read is every block of the chain (about a minute at a few hundred blocks), so `options.onStage('rebuilding',
/// { done, of })` says where it is, and `options.signal` cancels it.
async function exodusRebuild(core, chainId, options = {}) {
  if (!canRebuild(chainId)) throw Object.assign(new Error('This page cannot rebuild the chain\'s state from Ethereum here.'), { code: 'EXODUS_REBUILD_UNAVAILABLE' });
  const id = `${chainId}|${String(core).toLowerCase()}`, headOf = async () => Number(readWord(await readAt(core, `0x${SEL.height}`, 'latest', chainId)));
  let rp = rebuilds.get(id);
  if (!rp || rp.refused) rp = new Replay({ chainId, landing: core });
  for (let attempt = 0; ; attempt++) {
    const height = await headOf();
    if (rp.height > height) rp = new Replay({ chainId, landing: core });   // a chain shorter than what was read: the old read was not this chain's
    rebuilds.set(id, rp);
    try {
      options.onStage?.('rebuilding', { done: rp.height, of: height });
      await replayFromEthereum({ landing: core, chainId, height, getLogs: cfg.getLogs, fromBlock: cfg.v2FromBlock ?? globalThis.__tacitV2?.fromBlock ?? '0x0', signal: options.signal, replay: rp, onProgress: (p) => options.onStage?.('rebuilding', p) });
    } catch (e) { if (rp.refused) rebuilds.delete(id); throw e; }
    const state = rp.stateBytes();
    try { return { state, replay: rp, ...(await checkFrozenState(core, chainId, state)) }; }
    catch (e) {
      if (!/does not match/.test(String(e?.message))) throw e;
      // the chain may have landed a block while this was read: go on from where it stopped (twice at most) before calling the records wrong
      if (attempt < 2 && (await headOf()) > rp.height) continue;
      rebuilds.delete(id);
      throw new Error('The state rebuilt from Ethereum\'s block records is not the one the contract holds: an endpoint gave a wrong record. Nothing was sent. Try again.');
    }
  }
}
/// The frozen (or, before a freeze, the current) state's bytes from the first source whose bytes hash to the contract's `state`. With no
/// leader giving them, or `options.fromEthereum`, the page rebuilds them from Ethereum's own block records (`exodusRebuild`); the answer then
/// carries the `replay`, which has every witness.
async function exodusState(core, chainId, askers, options = {}) {
  let wrong = null;
  if (!options.fromEthereum) {
    for (const [i, ask] of askers.entries()) {
      const got = await ask('/exodus');
      if (!got?.stateBytes) continue;
      try { const state = bytes(got.stateBytes); return { state, at: i, ...(await checkFrozenState(core, chainId, state)) }; } catch (e) { wrong = e; }
    }
  }
  try { const r = await exodusRebuild(core, chainId, options); return { state: r.state, at: -1, nfRoot: r.nfRoot, nfSize: r.nfSize, hasher: r.hasher, replay: r.replay }; }
  catch (e) {
    if (options.fromEthereum || e?.name === 'AbortError') throw e;
    if (e?.code === 'EXODUS_REBUILD_UNAVAILABLE') throw wrong || new Error('No leader gave the frozen state. Nothing was sent. Turn a leader on in Settings and try again.');
    throw new Error(`${wrong ? wrong.message : 'No leader gave the frozen state.'} The page then tried to rebuild it from Ethereum's block records: ${e?.message || 'it could not.'}`);
  }
}
async function exodusPayout(wallet, options = {}) {
  const st = await exodusStatus(wallet);
  if (st.stage === 'bound') throw new Error(`The payout opens ${new Date(Number(st.payoutAt) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC, one day after binding. Nothing was sent.`);
  if (st.stage !== 'payable') throw new Error('Your balance is not bound to a payout address yet. Nothing was sent.');
  const to = st.payout, exits = [];
  if (!options.withdrawOnly) {
    // Any leader may give the frozen state and the witnesses: none is trusted. The state must hash to the contract's `state` (as `freeze`
    // checked it), and each witness must hash, through the contract's own HASHER, to that state's nullifier root, as `exit` will check it.
    // With no leader giving them, or `options.fromEthereum`, the state and every witness come from Ethereum's own block records (exodusRebuild).
    // the notes the wallet has not taken yet (it was not scanned while a leader was up) are found from Ethereum's own block records
    await scanFromEthereum(wallet, st.core, st.chainId, options);
    const askers = options.fromEthereum ? [] : await exodusAskers();
    const got = await exodusState(st.core, st.chainId, askers, options);
    const { state, at, nfRoot, nfSize, hasher } = got;
    let local = got.replay || null;
    // a witness from the rebuilt chain: null when the note's nullifier is in the tree (it was spent), else held to the frozen root as a leader's is
    const fromChain = async (nf) => {
      const c = local.witness(nf);
      if (c && !(await witnessHolds(c, nf, { nfRoot, nfSize, hasher, chainId: st.chainId }))) throw new Error('A witness rebuilt from Ethereum does not match the frozen chain. Nothing was sent.');
      return c;
    };
    // the source that gave the state is asked first for each witness, then the others; a witness that does not hold is passed over
    const order = [askers[at], ...askers.filter((_, k) => k !== at)].filter(Boolean);
    const nfs = wallet.exodusNullifiers(), parts = [];
    // what the wallet's own scan says of each (the nullifiers are those of every note worth something, in the order of `notes`): spent ones are asked about too
    const unspent = json(wallet.notes()).filter((n) => BigInt(n.value) > 0n).map((n) => n.spent == null);
    for (let i = 0; i < nfs.length; i += 32) {
      let w = null, wrong = false, answered = false, doubted = false;
      if (local) { const c = await fromChain(nfs.slice(i, i + 32)); if (c) parts.push(c); continue; }
      for (const ask of order) {
        const got = await ask(`/exodus?nullifier=${hex(nfs.slice(i, i + 32))}`);
        // a leader that answered says "here is its witness" or "no witness: it is spent"; one that did not answer (down, an error) has said nothing
        if (!(got && typeof got === 'object' && got.nullifier && typeof got.nullifier === 'object')) continue;
        answered = true;
        if (!got.nullifier.witness) { doubted = unspent[i / 32] !== false; continue; }
        const c = bytes(got.nullifier.witness);
        if (await witnessHolds(c, nfs.slice(i, i + 32), { nfRoot, nfSize, hasher, chainId: st.chainId })) { w = c; break; }
        wrong = true;
      }
      // no leader gave a witness that holds, or none answered: the chain's own block records can, when this page can read them. The state they make
      // is held to the contract's `state`, and must be the state the witnesses so far were built on. So with a note a leader calls spent and this wallet's own scan does
      // not: one of the two is wrong, and an exit built without the note would leave it unpaid.
      if (!w && (!answered || wrong || doubted) && canRebuild(st.chainId)) {
        const r = await exodusRebuild(st.core, st.chainId, options);
        if (hex(r.state) !== hex(state)) throw new Error('The state rebuilt from Ethereum is not the one a leader gave. Nothing was sent.');
        local = r.replay;
        const c = await fromChain(nfs.slice(i, i + 32));
        if (c) parts.push(c);
        continue;
      }
      // no answer at all is not "spent": an exit built without this note would leave it unpaid, and the page would call it done
      if (!w && !answered) throw new Error('No leader answered about one of your notes, so nothing was sent: an exit built without it would leave it unpaid. Turn a leader on in Settings, or try again when one is up.');
      if (!w && !wrong) continue;
      if (!w) throw new Error('A leader gave a nullifier witness that does not match the frozen chain. Nothing was sent. Try another leader.');
      parts.push(w);
    }
    const calls = json(wallet.exodusExitCalls(state, concat(...parts), bytes(to, 20), bytes(to, 20)));
    // A call whose notes have all exited already (an exit sent before: by this page before it was closed or lost sight of its transaction, or by anyone) pays nothing
    // new, and the contract refuses it. It is asked of Ethereum first (`exit` takes no account of who sends it), so that it is not sent at all: a wallet that sends a
    // refused call reports only that Ethereum refused it, and the payout would stop there, before the withdrawal, each time it was pressed.
    const paidAlready = async (data) => {
      try { await readAt(st.core, data, 'latest', st.chainId); return false; }
      catch (e) { return ALREADY_EXITED.test(`${e?.message || ''} ${e?.data || ''} ${e?.rpc?.message || ''} ${e?.rpc?.data || ''}`); }
    };
    for (const [i, data] of calls.entries()) {
      if (await paidAlready(data)) continue;
      options.onStage?.('exiting', { at: i + 1, of: calls.length });
      try { exits.push(await sendExodusTx({ chainId: st.chainId, to: st.core, data }, { label: `Pay out your balance (${i + 1} of ${calls.length})` })); }
      // refused, by the wallet or on Ethereum: passed over only when it is the refusal of a call that pays nothing new (another exit landed first)
      catch (e) { if (!ALREADY_EXITED.test(`${e?.message || ''} ${e?.data || ''}`) && !(await paidAlready(data))) throw e; }
    }
  }
  const withdrawals = [];
  // `withdraw` pays the address it names. What the exits credited is owed to the payout address; the refund of a spend this account posted that no block took
  // (`refundForced`, below) is owed to the account that posted it, which is the payout address unless another one was connected to post it: then it is a withdrawal of its own.
  const dues = [1, 2, 3, 4].map((id) => [id, to]);
  let poster = null; try { poster = owner(); } catch { /* no wallet is connected: nothing is owed to a poster this page can name */ }
  if (poster && poster.toLowerCase() !== String(to).toLowerCase()) dues.push([ETH_ASSET_ID, poster]);
  for (const [id, who] of dues) {
    const owed = readWord(await readAt(st.core, `0x${EXODUS_SEL.owed}${WORD(id)}${WORD(BigInt(who))}`, 'latest', st.chainId));
    if (owed === 0n) continue;
    options.onStage?.('withdrawing', { asset: id, to: who });
    withdrawals.push({ asset: id, to: who, amount: owed, tx: await sendExodusTx({ chainId: st.chainId, to: st.core, data: `0x${EXODUS_SEL.withdraw}${WORD(id)}${WORD(BigInt(who))}` }, { label: id === ETH_ASSET_ID && who !== to ? 'Withdraw your refund' : 'Withdraw your payout' }) });
  }
  return { payout: to, exits, withdrawals };
}
// ───────────── Spends posted to the queue that no block took ─────────────
// `force` escrows ETH with a posted spend, for whoever lands the block that takes it. Once the chain is frozen no block will: the escrow stays in the contract until
// `refundForced(i)` (anyone may call it, once for each entry no block reached) credits it, in ETH, to the address that posted the entry, and `withdraw` pays that address.
// The entries come from the contract's own views, `queueDone` up to `queued`, each with its poster (`forcedBy`) and its escrow in value units (`forcedFee`): no event is read.
// An entry below `queueDone` was taken by a block (its escrow went to the block's leader), and one with no escrow has nothing to give back.
const REFUND_SEL = Object.freeze({ refundForced: '26153147', forcedFee: 'ecab9b5d', forcedBy: '04dc98f0', queueDone: '67e41467', queued: '16049ddf' });
const FORCED_REFUNDED = '0x93946b86d47b291c1ca7411c3d1307caa7a331f5c0dd60422d478f1b391a9fe6';   // ForcedRefunded(uint256 indexed index, address indexed to, uint256 amount)
const ETH_ASSET_ID = 1, REFUND_SCAN = 2048;   // the most waiting entries one look reads: a longer queue is said to be read in part
/// Where the connected account stands on the posted spends no block took: `{ core, chainId, account, supported, frozen, waiting, checked, entries, zero, others, total, credited }`.
/// `entries` are the account's own with an escrow (`{ index, fee, amount }`, amount in wei), `zero` its own with none, `others` the waiting ones of other addresses,
/// `total` what refunding `entries` credits and `credited` what is owed to the account in ETH already (refunded, not withdrawn). Nothing is sent. Before the freeze nothing
/// is refundable, so `frozen` false is all it reads; with no wallet connected it reads how many entries wait.
async function exodusRefunds(options = {}) {
  const d = exodusDeployments()[0], chainId = Number(d.chainId), core = hex(d.lander);
  let account = null; try { account = owner(); } catch { /* no wallet is connected */ }
  const found = { core, chainId, account, supported: !onAlpha('chain'), frozen: false, waiting: 0, checked: 0, entries: [], zero: 0, others: 0, total: 0n, credited: 0n };
  if (!found.supported) return found;   // the alpha's contract has no refund call
  const ask = async (sel, arg = '') => {
    const got = await readAt(core, `0x${sel}${arg}`, 'latest', chainId);
    if (strip(got).length < 64) throw new Error('Ethereum gave no answer about the posted spends. Nothing was sent.');
    return got;
  };
  found.frozen = readWord(await ask(SEL.frozen)) !== 0n;
  if (!found.frozen) return found;
  const [done, queued] = (await Promise.all([ask(REFUND_SEL.queueDone), ask(REFUND_SEL.queued)])).map((x) => readWord(x));
  const end = queued < done + BigInt(REFUND_SCAN) ? queued : done + BigInt(REFUND_SCAN);
  found.waiting = queued > done ? Number(queued - done) : 0;
  if (!account) return found;
  for (let j = done; j < end; j += 16n) {
    checkAbort(options.signal);
    const part = [];
    for (let k = j; k < j + 16n && k < end; k++) part.push(k);
    const by = await Promise.all(part.map((k) => ask(REFUND_SEL.forcedBy, WORD(k))));
    const mine = part.filter((_, n) => `0x${strip(by[n]).slice(24, 64)}`.toLowerCase() === account);
    found.checked += part.length;
    found.others += part.length - mine.length;
    const fees = await Promise.all(mine.map((k) => ask(REFUND_SEL.forcedFee, WORD(k))));
    mine.forEach((k, n) => { const fee = readWord(fees[n]); if (fee === 0n) found.zero++; else found.entries.push({ index: k, fee, amount: fee * UNIT }); });
  }
  found.total = found.entries.reduce((n, e) => n + e.amount, 0n);
  found.credited = readWord(await ask(EXODUS_SEL.owed, `${WORD(ETH_ASSET_ID)}${WORD(BigInt(account))}`));
  return found;
}
/// What a receipt says one `refundForced` credited (its `ForcedRefunded` log), or null when the receipt carries no such log.
function refundedIn(receipt, core, index) {
  for (const l of receipt?.logs || []) {
    if (String(l?.address || '').toLowerCase() !== core.toLowerCase() || String(l?.topics?.[0] || '').toLowerCase() !== FORCED_REFUNDED) continue;
    try { if (BigInt(l.topics[1]) === BigInt(index)) return BigInt(l.data); } catch { /* a log that is not this one's */ }
  }
  return null;
}
/// `refundForced` for each posted spend of the connected account that no block took, one transaction each, signed in the user's wallet. `onStage('refunding', { at, of, index, amount })`
/// before each and `onStage('refunded', { index, amount, to, tx })` after; resolves `{ account, refunds, skipped, total }` (`amount` is what the transaction's log says it credited, else
/// what the entry held). The credit is owed to `account` in ETH: the payout withdraws it (`exodusPayout`), or `exodusRefundWithdraw` does on its own. When a transaction fails, the error
/// carries the refunds made so far as `refunds`.
async function exodusRefund(options = {}) {
  const found = await exodusRefunds(options);
  if (!found.supported) throw new Error('This chain\'s contract has no call to refund a posted spend. Nothing was sent.');
  if (!found.frozen) throw new Error('The chain is not frozen, so no posted spend is refunded yet. Nothing was sent.');
  if (!found.account) throw new Error('Connect the Ethereum wallet that posted the spends. Nothing was sent.');
  const refunds = [], skipped = [];
  try {
    for (const [k, e] of found.entries.entries()) {
      checkAbort(options.signal);
      // anyone may refund an entry, so one may have been refunded since it was read: its escrow is read again, and an entry that holds none is passed over
      const fee = readWord(await readAt(found.core, `0x${REFUND_SEL.forcedFee}${WORD(e.index)}`, 'latest', found.chainId));
      if (fee === 0n) { skipped.push({ index: e.index, reason: 'refunded' }); continue; }
      options.onStage?.('refunding', { at: k + 1, of: found.entries.length, index: e.index, amount: fee * UNIT });
      const tx = await sendExodusTx({ chainId: found.chainId, to: found.core, data: `0x${REFUND_SEL.refundForced}${WORD(e.index)}` }, { label: `Refund a posted spend (${k + 1} of ${found.entries.length})` });
      const row = { index: e.index, amount: refundedIn(tx.receipt, found.core, e.index) ?? fee * UNIT, to: found.account, tx };
      refunds.push(row);
      options.onStage?.('refunded', row);
    }
  } catch (e) { if (e && typeof e === 'object') e.refunds = refunds; throw e; }
  return { account: found.account, refunds, skipped, total: refunds.reduce((n, r) => n + r.amount, 0n) };
}
/// Withdraws the ETH the chain owes the connected account (what `refundForced` credited it), on its own: for an account with no balance to pay out, which never reaches the payout.
/// `{ account, amount, tx }`, `tx` null and nothing sent when nothing is owed.
async function exodusRefundWithdraw(options = {}) {
  const d = exodusDeployments()[0], chainId = Number(d.chainId), core = hex(d.lander), account = owner();
  const amount = readWord(await readAt(core, `0x${EXODUS_SEL.owed}${WORD(ETH_ASSET_ID)}${WORD(BigInt(account))}`, 'latest', chainId));
  if (amount === 0n) return { account, amount, tx: null };
  options.onStage?.('withdrawing', { asset: ETH_ASSET_ID, to: account });
  return { account, amount, tx: await sendExodusTx({ chainId, to: core, data: `0x${EXODUS_SEL.withdraw}${WORD(ETH_ASSET_ID)}${WORD(BigInt(account))}` }, { label: 'Withdraw your refund' }) };
}
/// Deposits the contract still holds that name `address` for their refund (or were sent from it): made on Ethereum, taken by no block, not taken back. Found
/// from the contract's `Deposited` events alone, so a browser that lost its record of one (cleared storage, another device) can still find it and take it
/// back. -> [{ asset, shares, amount, body, refund, madeAt, reclaimAt, now }] (amount in value units, times in seconds; `now`: the contract gives it back at
/// once, else from `reclaimAt`, seven days after it was made, unless a block takes it first). `reclaim` is for anyone to send, and pays the refund address.
const DEPOSITED_TOPIC = '0x6d416aa11f7b944874fb73a05959b85779562f9bec1bcfe93dfa8ad5ad743c37';   // Deposited(bytes32,uint256,uint256,bytes32,address,address)
async function heldDeposits(address) {
  const who = String(address || '').trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(who)) throw said('Enter an Ethereum (0x) address.');
  if (typeof cfg.getLogs !== 'function') throw said('This page cannot read Ethereum logs, so it cannot look for a deposit.');
  const c = configuredContracts();
  const logs = await cfg.getLogs({ address: c.chain, topics: [DEPOSITED_TOPIC], fromBlock: logsFrom(), toBlock: 'latest' });
  // (the seven days are counted on Ethereum's clock: the latest block's time, and this device's only when that cannot be read)
  let at = 0; try { at = Number(BigInt((await cfg.getBlock?.('latest'))?.timestamp ?? 0)); } catch { /* this device's clock */ }
  if (!(at > 0)) at = Math.floor(Date.now() / 1000);
  const out = [], seen = new Set();
  for (const l of logs || []) {
    const d = strip(l.data || '').toLowerCase(), from = `0x${strip(l.topics?.[2] || '').slice(24)}`.toLowerCase();
    if (d.length < 256 || !l.topics?.[1]) continue;
    const refund = `0x${d.slice(216, 256)}`;
    if (refund !== who && from !== who) continue;
    const r = { asset: `0x${strip(l.topics[1]).toLowerCase()}`, shares: String(BigInt(`0x${d.slice(0, 64)}`)), amount: String(BigInt(`0x${d.slice(64, 128)}`)), body: `0x${d.slice(128, 192)}`, refund };
    const id = `${r.asset}:${r.shares}:${r.amount}:${r.body}:${r.refund}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const held = await depositOnChain(r);
    if (!held) throw said('The Ethereum endpoints did not agree about a deposit. Nothing was changed: try again.');
    if (held.held) out.push({ ...r, madeAt: held.madeAt, reclaimAt: held.reclaimAt, now: !!held.pastTaking || at >= held.reclaimAt });
  }
  return out;
}
/// Takes back a deposit `heldDeposits` found (`reclaim`), from the connected wallet. Asked of Ethereum first: one the contract would refuse now is not sent.
async function takeBackDeposit(r) {
  markRefund(r.refund);
  const c = configuredContracts();
  const data = `0x${SEL.reclaim}${strip(r.asset)}${word(BigInt(r.shares))}${word(BigInt(r.amount))}${strip(r.body)}${addr(r.refund)}`;
  try { await read(c.chain, data); }
  catch (e) {
    const why = `${e?.data || ''} ${e?.message || ''}`;
    if (e?.revert || /revert/i.test(why) || /^0x[0-9a-f]{8}/i.test(revertData(e))) throw said(/3c8046cf/i.test(`${why} ${revertData(e)}`) ? 'A post of this deposit is waiting for a block, so it cannot be taken back now. Nothing was sent.' : 'The contract does not give this deposit back yet: a block may still take it. Nothing was sent.');
    throw said('Ethereum did not answer, so nothing was sent. Try again.', { cause: e });
  }
  const txHash = sentHash(await sendTx({ to: c.chain, data, value: 0n, label: 'Take back a Starfish deposit' }));
  const outcome = await txOutcome(txHash);
  if (outcome === 'reverted') throw said('Ethereum refused it, so the deposit is still held. Only the gas was spent. Try again later.', { txHash });
  depositReads.clear();
  return { txHash, outcome, asset: Number(BigInt(r.asset)), amount: String(r.amount), refund: String(r.refund) };
}
/// What the contract holds for an address it could not pay as a block landed: a receiver that refused ETH or needed more gas than a payout carries, a token that
/// refused the transfer. -> [{ asset, amount }] in base units, the assets with something held. `withdraw(asset, address)` sends it on: anyone may send that
/// transaction, and it pays that address whoever sends it.
async function owedTo(address) {
  const who = String(address || '').trim();
  if (!/^0x[0-9a-f]{40}$/i.test(who)) throw said('Enter an Ethereum (0x) address.');
  markPayee(who);
  const d = exodusDeployments()[0], chainId = Number(d.chainId), core = hex(d.lander);
  const rows = await Promise.all(assetList().map(async (a) => ({ asset: Number(a.id), amount: readWord(await readAt(core, `0x${EXODUS_SEL.owed}${WORD(a.id)}${WORD(BigInt(who))}`, 'latest', chainId)) })));
  return rows.filter((r) => r.amount > 0n);
}
/// Sends on what the contract holds of `asset` for `address` (`withdraw`), from the connected wallet. -> { asset, to, amount, tx }, `tx` null and nothing sent when nothing is held.
async function collectOwed(asset, address) {
  const who = String(address || '').trim(), id = Number(asset);
  const amount = (await owedTo(who)).find((r) => r.asset === id)?.amount || 0n;
  if (amount === 0n) return { asset: id, to: who, amount, tx: null };
  const d = exodusDeployments()[0];
  return { asset: id, to: who, amount, tx: await sendExodusTx({ chainId: Number(d.chainId), to: hex(d.lander), data: `0x${EXODUS_SEL.withdraw}${WORD(id)}${WORD(BigInt(who))}` }, { label: 'Send on a payout that was held' }) };
}
function statusId(id) { return String(id || '').replace(/^0x/, ''); }
async function readReceipt(id) {
  try { return await readV2Receipt(id); }
  catch (e) { return e?.status === 404 ? { status: 'missing', id } : transientError(e) ? { status: 'unreachable', id, ...(e?.routeDown ? { routeDown: true } : {}) } : null; }
}
/// A leader that is restarting answers 503 ("starting") until it has caught up, and one that is down does not answer: both pass, and what was
/// sent to it is sent again. A 400 is a refusal; anything else is not known to pass.
function transientError(e) { const n = Number(e?.status || 0); return n === 0 || n === 502 || n === 503 || n === 504 || n === 429; }
/// A deposit reads the leader's fee and state before anything is proven. A leader that is restarting or cannot be reached then (502, 503, 504, 429, or
/// a request the network dropped) is said in words, with what it means for the deposit, and never as "The Starfish node returned 503."
const NO_LEADER = 'The leader is not answering just now, so this deposit was not started. Nothing was sent and nothing was taken: try again in a minute.';
const leaderRead = (read) => Promise.resolve(read).catch((e) => {
  const n = Number(e?.status || 0), dropped = n === 0 && (e instanceof TypeError || e?.name === 'AbortError' || e?.name === 'TimeoutError');
  throw !e?.said && (n === 502 || n === 503 || n === 504 || n === 429 || dropped) ? said(NO_LEADER, { cause: e, status: n }) : e;
});
/// The wait before resending a row after `tries` failed sends: 15 s, 30 s, 60 s, then every 2 minutes.
const resendDelay = (tries) => (tries <= 0 ? 0 : Math.min(15_000 * 2 ** (tries - 1), 120_000));
/// The wait the leader asked for (`retryAfter` seconds in its 503 body), else `fallback` ms; held to 1 s .. 60 s.
const askedWait = (e, fallback) => (Number(e?.retryAfter) > 0 ? Math.min(Math.max(Number(e.retryAfter) * 1000, 1_000), 60_000) : fallback);
/// How long a new spend is resent to a leader that is starting before the page gives up (a leader replaying its queue took about 2.5 minutes).
const POST_WINDOW_MS = 5 * 60_000;
// A stale posting flag after a failed storage write is not an interrupted reload on this page.
// Only the in-flight lock below blocks a manual retry.
const stalePosts = new Set();
const STALLED_MS = 15 * 60_000;
// What a send the leader took leaves cleared on its row.
// A spend no leader took when it was made has no row in the activity list: it gets one (`act`, kept with it) once one takes it.
function rowOnTaken(short, record, id) {
  if (!record.act || !record.payload) return;
  try { addRow(activityStore(), short, { ...record.act, id, at: Date.now(), marks: marksOf(bytes(record.payload)) }); } catch { /* the scan shows it */ }
}
const TAKEN = { act: null, leader: null, routeDown: false, tries: 0, retryAt: 0, refusals: 0, refusedAt: 0, posting: false, unanswered: false };
// A send that was posted and never answered for: it may be on its way, or not. Until that is known it locks the next one, or a second press could pay twice.
const noAnswer = (x) => x?.kind !== 'deposit' && x?.status === 'unsent' && x.unanswered === true;
// Nothing, or something other than a leader, answered the post: the spend may have been taken all the same.
const unheard = (e) => { const n = Number(e?.status || 0); return n === 0 || n === 408 || n === 429 || n >= 500; };
const KEPT_ONCE = 'It is saved in this browser and can go out only once. Check your activity before you send again.';
const NO_ANSWER = `The leader did not answer, so this may or may not have gone out. ${KEPT_ONCE}`;
/// A leader names a spend by the SHA-256 of its bytes, so one it never answered for can still be asked about.
const spendId = async (payload) => strip(hex(await sha256(bytes(payload)))).toLowerCase();
/// Keeps an unanswered send under that name, with a row in the activity list. -> the name, or null when the saved copy is gone or could not be written
/// (`posted`: its bytes, for a caller that has them: another tab may have given the copy its name already)
async function nameUnanswered(short, id, posted = null) {
  const at = (rows) => rows.findIndex((r) => r.id === id);
  const payload = pendingRead(short).find((r) => r.id === id)?.payload;
  if (!payload) { const name = posted && await spendId(posted); return name && pendingRead(short).some((r) => r.id === name && noAnswer(r)) ? name : null; }
  const name = await spendId(payload), rows = pendingRead(short), i = at(rows);
  if (i < 0 || rows[i].payload !== payload) return null;
  const named = { ...rows[i], id: name, status: 'unsent', posting: false, unanswered: true };
  // (another tab that was answered meanwhile has it under that name already)
  const there = rows.some((r) => r.id === name);
  rows.splice(i, 1, ...(there ? [] : [named]));
  if (!pendingWrite(short, rows)) return null;
  const marks = !there && named.act && Date.now() - Number(named.acceptedAt) < 86_400_000 ? marksOf(bytes(payload)) : null;
  if (marks) try { addRow(activityStore(), short, { ...named.act, id: name, at: Number(named.acceptedAt) || Date.now(), marks }); } catch { /* the scan shows it */ }
  return name;
}
// Whether a spend the leader does not have is posted again with nobody asking. A deposit always is: the contract holds its money, and only a block takes it in.
// A send is while it counts as on its way. Once its owner has read that it was refused, or that it did not go, they may have paid another way: it goes again only
// when they press "Resend now". One never answered for goes by itself only while it is fresh.
const goesAgain = (r, at) => r.kind === 'deposit' || (r.status === 'unsent' ? noAnswer(r) && at - Number(r.acceptedAt) < POST_WINDOW_MS : r.status !== 'refused' && !r.refusedAt);
// How long a post whose answer was lost can still arrive: a sealed one is taken for five minutes after it was made (sealed-request.js CLOCK_WINDOW), and a forwarder may hold it that long.
const ON_THE_ROAD_MS = 330_000;
// A spend the leader refuses when it is sent again stays saved (a later leader may take it, or it can be posted), is tried ever less often (a minute,
// doubling to an hour), and is not shown as in line meanwhile (`standing`).
function keepRefused(short, record, e) {
  const refusals = Number(record.refusals || 0) + 1, at = Date.now();
  pendingPut(short, pendingInfo({ ...record, leader: null, posting: false, unanswered: false, refusals, refusedAt: at, retryAt: at + Math.min(60_000 * 2 ** (refusals - 1), 3_600_000) }, { status: 'refused', id: record.id, error: String(e.nodeReason || e.message || '').slice(0, 240) }));
}
// The caller supplies one reader per gateway voice. A single valid success
// takes precedence. To report a revert, two readers must name the same block.
export async function receiptStatus(readers, hash) {
  if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash)) return null;
  const results = await Promise.allSettled([...new Set(readers)].map(async read => read('eth_getTransactionReceipt', [hash])));
  const failures = new Set();
  let reverted = false;
  for (const { value: tx } of results) {
    if (typeof tx?.transactionHash !== 'string' || tx.transactionHash.toLowerCase() !== hash.toLowerCase() ||
        typeof tx.blockHash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(tx.blockHash)) continue;
    if (tx.status === '0x1') return 'mined';
    if (tx.status !== '0x0') continue;
    const block = tx.blockHash.toLowerCase();
    if (failures.has(block)) reverted = true;
    failures.add(block);
  }
  return reverted ? 'reverted' : null;
}

// Compare the exact saved attempt after an asynchronous read. A replacement
// may reuse the id, and a scan may already have removed the original.
function pendingSame(short, expected) {
  const live = pendingRead(short).find(r => r.id === expected.id);
  return !!live && JSON.stringify(live) === JSON.stringify(expected);
}

// One in-flight retry per saved row in this page, shared by manual and background
// recovery. Keep the old proof until its replacement can be saved in one write.
const retrying = new Set();
const retryKey = (short, id) => JSON.stringify([pendingKey(short), id]);
async function resendRow(short, record, background = false) {
  const key = retryKey(short, record.id);
  if (record.shelved)
    throw new Error('Check the status of this spend before retrying.');
  if (retrying.has(key)) throw new Error('This spend is already being sent.');
  if (!pendingSame(short, record)) throw new Error('This spend changed. Refresh to check its status.');
  retrying.add(key);
  try {
    if (background) {
      const sending = { ...record, leader: 'resending' };
      pendingPut(short, sending);
      if (pendingSame(short, sending)) record = sending;
      else if (!pendingSame(short, record)) throw new Error('This spend changed. Refresh to check its status.');
    }
    let reply;
    try { reply = await postV2Spend(record.payload, record.announce); }
    catch (e) {
      if (!pendingSame(short, record)) throw new Error('This spend changed. Refresh to check its status.');
      if (e?.status === 400) keepRefused(short, record, e);
      else if (transientError(e)) {
        const tries = Number(record.tries || 0) + 1;
        pendingPut(short, { id: record.id, tries, retryAt: Date.now() + askedWait(e, resendDelay(tries)), leader: 'restarting', routeDown: !!e?.routeDown,
          ...(record.kind !== 'deposit' && ['unsent', 'refused'].includes(record.status) ? { status: 'unsent', unanswered: true, refusedAt: 0, lostAt: Date.now() } : {}) });
        return null;
      } else pendingPut(short, { id: record.id, leader: null, retryAt: Date.now() + 120_000 });
      throw e;
    }
    const rows = pendingRead(short), at = rows.findIndex(r => r.id === record.id);
    if (at < 0 || JSON.stringify(rows[at]) !== JSON.stringify(record))
      throw new Error('This spend changed. Refresh to check its status.');
    const id = statusId(reply?.id) || record.id;
    // (an answer without an id has not taken a spend that no leader was known to have)
    const missing = !statusId(reply?.id) && (record.status === 'unsent' || String(record.id).startsWith('local:'));
    if (missing || rows.some((r, i) => i !== at && r.id === id)) {
      // Keep both proofs intact and avoid posting again on every refresh.
      pendingPut(short, { id: record.id, leader: null, retryAt: Date.now() + 120_000 });
      throw new Error(missing ? 'No receipt id was returned. Check the saved spend before retrying.' : 'This spend changed. Refresh to check its status.');
    }
    rows[at] = pendingInfo({ ...record, id, ...TAKEN }, reply);
    if (!pendingWrite(short, rows)) throw new Error('The reply could not be saved. Check this spend before retrying.');
    stalePosts.delete(key);
    if (id !== record.id) renameRow(activityStore(), short, record.id, id);
    rowOnTaken(short, record, id);
    return reply;
  } finally { retrying.delete(key); }
}
// A node that evicted a spend for a richer one, or a receipt it no longer has, did not refuse it for good: it is posted again.
const EVICTED = /took its place|mempool is full/i;
// a deposit a leader could not take yet (it was starting, or its view was behind): it can take it later, so the row offers "Resend now"
const TAKEABLE_LATER = /no longer takeable|not takeable now|not made on Ethereum in time|no longer pending on Ethereum/i;
// what a leader says of a deposit it stopped waiting for: once the contract holds it after all, it is handed in again
const CAME_LATE = /not made on Ethereum in time|no longer pending on Ethereum/i;
function needsRepost(r) { return r?.status === 'missing' || (r?.status === 'refused' && EVICTED.test(String(r.error || ''))); }
function pendingInfo(record, receipt = null) {
  return { ...record, status: receipt?.status || record.status || 'queued', forceReady: Date.now() >= Number(record.acceptedAt || 0) + V2_FORCE_DELAY_SECONDS * 1000, receipt: receipt || record.receipt || undefined };
}
// How long to wait before the next look at a receipt: a second at first (a landing the leader already has is seen at once), then every 2 s, then every 4 s,
// since a block takes minutes. A tab nobody is looking at asks no more than every 5 s.
const receiptPollMs = (waited, hidden = false) => Math.max(hidden ? 5000 : 0, waited < 10_000 ? 1000 : waited < 60_000 ? 2000 : 4000);
const tabHidden = () => { try { return globalThis.document?.hidden === true; } catch { return false; } };
async function waitReceipt(recordOrId, options = {}) {
  const record = typeof recordOrId === 'object' ? recordOrId : { id: recordOrId };
  let id = statusId(record.id);
  if (!id) return null;
  const short = record.short || options.short;
  const began = Date.now(), deadline = began + Number(options.timeoutMs ?? 180_000);
  let lastRetry = 0, waitTries = 0;
  // the page is told of a stage when it changes, not at every poll (the caller has shown 'accepted' by the time it waits here)
  let told = options.told ?? 'accepted';
  const tell = (stage, info) => { if (told === stage) return; told = stage; options.onStage?.(stage, info); };
  for (;;) {
    const r = await readReceipt(id);
    if (r?.status === 'unreachable') tell('restarting', { ...record, receipt: r });
    if (needsRepost(r) && record.payload && Date.now() - lastRetry >= resendDelay(waitTries)) {
      lastRetry = Date.now();
      tell('retrying', { ...record, receipt: r });
      try {
        let reposted;
        try { reposted = await postV2Spend(record.payload, record.announce); waitTries = 0; }
        catch (e) { if (!transientError(e)) throw e; waitTries++; if (short) pendingPut(short, { id, tries: waitTries, retryAt: Date.now() + resendDelay(waitTries), leader: 'restarting' }); tell('restarting', { ...record, receipt: r }); continue; }
        if (short) pendingPut(short, { id, ...TAKEN });
        if (reposted?.status === 'landed') {
          if (short) pendingPut(short, pendingInfo({ ...record, id }, reposted));   // kept until a scan sees it: see reconcilePending
          tell('landed', { ...record, receipt: reposted });
          return reposted;
        }
        const nextId = statusId(reposted?.id) || id;
        if (short && nextId !== id) { pendingDrop(short, id); renameRow(activityStore(), short, id, nextId); }
        record.id = id = nextId;
        pendingPut(short, pendingInfo(record, reposted));
        tell('accepted', { ...record, receipt: reposted, acceptedAt: record.acceptedAt });
      } catch (e) {
        // refused: said once and left to reconcilePending's slower resends. Anything else: the next poll retries without turning an accepted spend into an error.
        if (e?.status === 400) { if (short) keepRefused(short, { ...record, id }, e); return { status: 'refused', id, error: String(e.nodeReason || e.message || '').slice(0, 240) }; }
      }
    } else if (r?.status === 'landed') {
      // a leader's word that it landed: the row (the spend's only copy for a forced send) stays, marked landed, until the wallet's own scan of
      // blocks checked against Ethereum sees its inputs spent (reconcilePending drops it then)
      if (short) pendingPut(short, pendingInfo({ ...record, id }, r));
      tell('landed', { ...record, receipt: r });
      return r;
    } else if (r?.status === 'refused') {
      // the record stays (as refused): a deposit's spend is the only copy of what the contract holds for it, and a send refused by one leader may be
      // taken by another or forced; the user drops it (clearPending) or a scan that sees it spent does
      if (short) pendingPut(short, pendingInfo({ ...record, id }, r));
      return r;
    } else if (r?.status === 'queued' || r?.status === 'pending' || r?.status === 'waiting') {
      tell('accepted', { ...record, receipt: r, acceptedAt: record.acceptedAt });
    }
    if (Date.now() >= deadline) return { status: 'waiting', id };
    await new Promise((resolve) => setTimeout(resolve, receiptPollMs(Date.now() - began, tabHidden())));
  }
}
// Whether a deposit is held by the contract now: `pending(depositKey(...))`, read by quorum (a wrong "not there" would drop the only record a reclaim
// is built from). -> { held, madeAt, reclaimAt, pastTaking } (times in seconds), or null when the endpoints did not agree.
// `pastTaking` (a page that sets `cfg.staleReclaim`): the deposit is held and no longer buys its shares (`stale`). No block lowers a rate, so no block can
// ever take it, and the contract gives it back at once. `stale` is asked first: a yes for a deposit found held right after means it was already past then.
const RECLAIM_AFTER_SECONDS = 7 * 24 * 3600;
const depositReads = new Map();
/// (`fresh`: asked again whatever was kept)
async function depositOnChain(r, fresh = false) {
  markRefund(r.refund);
  const c = configuredContracts(), id = `${strip(r.asset)}:${r.shares}:${r.amount}:${strip(r.body)}:${String(r.refund).toLowerCase()}`;
  const kept = depositReads.get(id);
  if (!fresh && kept && Date.now() - kept.at < 60_000) return kept.value;
  let stale = false;
  if (cfg.staleReclaim) try { stale = readWord(await readWordQuorum(c.chain, `${SEL.stale}${strip(r.asset)}${word(r.shares)}${word(r.amount)}`)) !== 0n; } catch { /* not known: the leader's words and the seven days stand */ }
  const key = await readWordQuorum(c.chain, `0aea3f4f${strip(r.asset)}${word(r.shares)}${word(r.amount)}${strip(r.body)}${addr(r.refund)}`);
  const words = [];
  if (typeof cfg.readEach === 'function') { for (const x of await cfg.readEach(c.chain, `0x1808eeb8${key}`)) if (x != null && strip(x).length >= 192) words.push(strip(x).slice(0, 192).toLowerCase()); }
  else { const x = strip(await read(c.chain, `0x1808eeb8${key}`)); if (x.length >= 192) words.push(x.slice(0, 192).toLowerCase()); }
  const need = typeof cfg.readEach === 'function' ? quorumNeeded() : 1;
  if (words.length < need || new Set(words).size > 1) return null;
  const w = words[0], held = !/^0+$/.test(w.slice(24, 64)), madeAt = Number(BigInt(`0x${w.slice(64, 128)}`));
  const value = { held, madeAt, reclaimAt: held ? madeAt + RECLAIM_AFTER_SECONDS : 0, pastTaking: held && stale };
  depositReads.set(id, { at: Date.now(), value });
  return value;
}
// Whether the chain is frozen now: `frozen()`, read by quorum. A frozen chain takes no more blocks and no forced entries (a forced entry reverts), and gives every
// pending deposit back at once. A read that fails leaves the last answer standing (false before there is one), and is made again at the next pass.
let lastFrozen = false;
async function chainFrozen() {
  try { lastFrozen = readWord(await readWordQuorum(configuredContracts().chain, SEL.frozen)) !== 0n; } catch { /* the last answer stands */ }
  return lastFrozen;
}
const DEPOSIT_NOT_MADE = /not made on Ethereum in time|may be reclaimed now/i;
// the leader's refusal of a deposit the rate has outrun
const OUTRUN = /amount is missing, of nothing, or less than its value/i;
// How long a deposit may be missing from the contract before its row stops waiting (the node's own wait for one).
const DEPOSIT_UNSENT_MS = 60 * 60_000;
const DEPOSIT_NOT_SEEN = 'Ethereum holds no deposit for the one you started, so the leader stopped waiting for it and nothing was taken. If its transaction is still pending in your wallet, cancel it there before you deposit again: one that lands later is shown here, with a way to take it back.';
const DEPOSIT_SHELVED = 'Ethereum holds no deposit for an earlier one you started, so it is no longer waiting for a block. Check your private balance and your wallet\u2019s pending transactions before you deposit again.';
// A page reloaded while the wallet was asking never drew this deposit's row. Once the contract holds the deposit, the row is made from the saved
// spend, so the card shows it and can take it back.
function drawHeld(short, record) {
  const store = activityStore(), units = String(record.lands ?? record.amount);
  if (!store || !record.payload || !/^\d+$/.test(units)) return;
  const marks = marksOf(bytes(record.payload));
  if (!marks?.body || readRows(store, short).some((r) => String(r.id) === String(record.id) || r.marks.body === marks.body)) return;
  addRow(store, short, { id: record.id, kind: 'deposit', asset: Number(record.asset), units, at: Number(record.acceptedAt) || Date.now(), txHash: record.txHash || null, mined: true, marks });
}
async function reconcilePending(wallet, options = {}) {
  const short = wallet.shortAddress(), rows = pendingRead(short), out = [];
  const frozen = rows.length ? await chainFrozen() : false;
  const seen = (record) => { try { return !!record.payload && scannedSpend(wallet, bytes(record.payload)); } catch { return false; } };
  // A concurrent resend can change the saved display state during a read.
  // Discard the stale result, but keep the same proof visible while it is sent.
  function stale(expected) {
    if (pendingSame(short, expected)) return false;
    if (retrying.has(retryKey(short, expected.id))) {
      const live = pendingRead(short).find(r => r.id === expected.id);
      if (live && live.payload === expected.payload) out.push(live);
    }
    return true;
  }
  for (let row of rows) {
    if (stale(row)) continue;
    let record = { ...row, short };
    // only the wallet's own scan of checked blocks lets a row go: a leader saying "landed" (or dropping the receipt) cannot delete the copy a forced send needs
    if (seen(record)) {
      pendingDrop(short, record.id);
      // Its notes are spent, which is this spend landing only when a block holds what it makes (its deposit, or one of its outputs). Spent by another
      // spend of this wallet (one made after a leader refused or lost this one), this one was never taken and never will be: said so, not as a landing.
      if (landedItself(wallet, bytes(record.payload))) options.onStage?.('landed', { ...record, seen: true });
      else options.onStage?.('dropped', { ...record, message: 'A later spend of yours used the same funds, so this one was never taken. It moved nothing: your balance shows what was sent.' });
      continue;
    }
    if (retrying.has(retryKey(short, row.id))) { out.push(row); continue; }
    if ((record.forcedTx || record.forcedLost) && !record.forcedOutcome) {
      record.forcedOutcome = await forcedOutcomeNow(short, record);
      // (only what was saved: a write that failed leaves the row as it was read, and it must still match)
      if (record.forcedOutcome && pendingRead(short).find(x => x.id === row.id)?.forcedOutcome) row.forcedOutcome = record.forcedOutcome;
      if (stale(row)) continue;
    }
    if (String(record.id).startsWith('local:')) {
      // a send cut off by a reload has no answer: from here it goes by the name a leader would give it, and is asked about below
      const cut = (record.posting || noAnswer(record)) && record.payload && !stalePosts.has(retryKey(short, record.id));
      const name = cut ? await nameUnanswered(short, record.id) : null, named = name && pendingRead(short).find((x) => x.id === name);
      if (!named) { const left = pendingRead(short).find((x) => x.id === row.id); if (left) out.push(pendingInfo({ ...left, short })); continue; }   // never accepted by a leader: kept for "Force this spend"
      if (out.some((x) => x.id === name) || rows.some((x) => x.id === name)) continue;   // (it is in this list under that name too)
      row = named; record = { ...row, short };
    }
    const receipt = await readReceipt(record.id);
    if (stale(row)) continue;
    if (retrying.has(retryKey(short, row.id))) { out.push(row); continue; }
    if (receipt?.status === 'landed') {
      pendingPut(short, pendingInfo(record, receipt));
      options.onStage?.('landed', { ...record, receipt });
      const current = pendingRead(short).find((x) => String(x.id) === String(record.id));
      if (current) out.push(pendingInfo(current));
      continue;
    }
    let expected = row;
    if (receipt?.status === 'refused' && !needsRepost(receipt)) {
      const next = pendingInfo(record, receipt);
      if (pendingPut(short, next).length) expected = next;
    }   // kept: one leader's refusal is not the chain's, and Force stays possible
    if (noAnswer(record)) {
      const at = options.now || Date.now();
      // the leader has it: its answer was all that was lost
      if (receipt && !needsRepost(receipt) && !['unreachable', 'refused'].includes(receipt.status)) pendingPut(short, pendingInfo({ ...record, ...TAKEN }, receipt));
      // it does not, and the send is too old to go by itself (a post still on the road is given its time to arrive): it did not go, and its owner says what next
      else if (needsRepost(receipt) && !goesAgain(record, at) && at - Number(record.lostAt || record.acceptedAt) >= ON_THE_ROAD_MS) {
        pendingPut(short, { id: record.id, unanswered: false, leader: null, routeDown: false });
        record.unanswered = false;
      }
    }
    let held = null;
    if (record.kind === 'deposit' && record.reclaim) {
      // a deposit's spend means something only while the contract holds its deposit: read that, and drop a row whose deposit never reached Ethereum
      held = await depositOnChain(record.reclaim).catch(() => null);
      if (stale(expected)) continue;
      // The record a take-back is made from goes only on a "not held" read at that moment, after everything else the drop rests on: the kept answer can be older than the
      // transaction that made the deposit, and "not held" beside "mined" would then read as made and given back.
      const gone = async () => { held = await depositOnChain(record.reclaim, true).catch(() => null); return !!held && !held.held; };
      if (retrying.has(retryKey(short, row.id))) { out.push(expected); continue; }
      // held before and past taking then (or refused for that), and held no more: no block took it, so it was sent back to its refund address
      if (cfg.staleReclaim && held && !held.held && (record.pastTaking || (record.onChain === true && receipt?.status === 'refused' && OUTRUN.test(String(receipt?.error || '')))) && await gone()) {
        if (stale(expected)) continue;
        pendingDrop(short, record.id);
        try { dropRow(activityStore(), short, record.id); } catch {}
        options.onStage?.('dropped', { ...record, message: 'The pool\u2019s price moved past this deposit before its block, so it was sent back to its refund address.' });
        continue;
      }
      // A deposit that was made (seen held, or its transaction ran), is held no more and is no longer taken by the leader went back to its refund address,
      // by the return service or by hand: the scan, asked above, has no block with it. It is said as that, never as a deposit that did not go through.
      const refused = held && !held.held && receipt?.status === 'refused' && !needsRepost(receipt) && !record.forced && !record.forcedTx;
      const expired = !record.shelved && held && !held.held && !record.seenHeld && !record.forced && record.status !== 'landed' &&
        (options.now || Date.now()) - Number(record.acceptedAt) >= DEPOSIT_UNSENT_MS;
      let status = null, lookupFailed = false;
      if (record.txHash && cfg.txStatus && (expired || (refused && !record.seenHeld && !record.onChain))) {
        try { status = await cfg.txStatus(record.txHash); } catch { lookupFailed = true; }
        if (stale(expected)) continue;
        if (retrying.has(retryKey(short, row.id))) { out.push(expected); continue; }
      }
      if (refused && (record.seenHeld || record.onChain === true || status === 'mined') && await gone()) {
        if (stale(expected)) continue;
        pendingDrop(short, record.id);
        try { markReturned(activityStore(), short, record.id); } catch {}
        options.onStage?.('dropped', { ...record, message: 'No block took this deposit in, so it was sent back to its refund address.' });
        continue;
      }
      if (stale(expected)) continue;
      if (held && !held.held && receipt?.status === 'refused' && DEPOSIT_NOT_MADE.test(String(receipt?.error || ''))) {
        if (!/not made on Ethereum in time/i.test(String(receipt?.error || ''))) {
          if (!(await gone())) { if (!stale(expected)) out.push(pendingInfo({ ...expected, short })); continue; }
          if (stale(expected)) continue;
          pendingDrop(short, record.id);
          try { dropRow(activityStore(), short, record.id); } catch {}
          options.onStage?.('dropped', { ...record, message: 'The contract no longer holds this deposit: it was already reclaimed to its refund address.' });
          continue;
        }
        // The leader stopped waiting for a deposit the contract does not hold. Its transaction can still land, after any wait (left unanswered in the wallet, held back by
        // a low fee, queued for a second signer), and this row is the only record a take-back can be made from: it is shelved with its bytes, never dropped, and comes
        // back below once the contract holds the deposit.
        if (!record.shelved) { pendingPut(short, { id: record.id, shelved: true, onChain: false }); record.shelved = true; }
        if (options.onStage && !record.told) { pendingPut(short, { id: record.id, told: true }); options.onStage('dropped', { ...record, message: DEPOSIT_NOT_SEEN }); }
        continue;
      }
      // The leader's refusal above is not enough: a leader that restarted has forgotten the spend, and posting it again would start its wait over, for good.
      // So the chain decides. A row past that wait with no deposit on the contract is shelved: not posted, not shown. Its bytes stay, and it comes back
      // if the deposit turns up (a wallet that sends the transaction late).
      if (held?.held && record.shelved) { pendingPut(short, { id: record.id, shelved: false, told: false }); record.shelved = false; }
      if (expired && !lookupFailed && (!record.txHash || (cfg.txStatus && status !== 'mined'))) {
        pendingPut(short, { id: record.id, shelved: true, onChain: false });
        record.shelved = true;
      }
      if (record.shelved) {
        // said once, by the first pass that has someone to tell: the one made as the wallet opens has nobody
        if (options.onStage && !record.told) { pendingPut(short, { id: record.id, told: true }); options.onStage('dropped', { ...record, message: DEPOSIT_SHELVED }); }
        continue;
      }
      if (held) pendingPut(short, { id: record.id, onChain: held.held, reclaimAt: held.reclaimAt, reclaimNow: held.held && (held.pastTaking || /may be reclaimed now/i.test(String(receipt?.error || ''))), ...(held.held ? { seenHeld: true } : {}), ...(held.pastTaking ? { pastTaking: true } : {}) });
      if (held?.held) drawHeld(short, record);
    }
    if (receipt?.status === 'unreachable') pendingPut(short, { id: record.id, leader: 'restarting', routeDown: !!receipt.routeDown });
    else if (receipt && !needsRepost(receipt) && receipt.status !== 'refused' && (record.leader || record.refusedAt)) pendingPut(short, { id: record.id, ...TAKEN });
    const late = record.kind === 'deposit' && held?.held === true && !held.pastTaking && receipt?.status === 'refused' && CAME_LATE.test(String(receipt.error || ''));
    if (!record.shelved && (needsRepost(receipt) || late) && record.payload && goesAgain(record, options.now || Date.now()) && (options.now || Date.now()) >= Number(record.retryAt || 0)) {
      const saved = pendingRead(short).find(x => x.id === record.id);
      if (!saved || saved.payload !== row.payload) continue;
      options.onStage?.('retrying', record);
      try {
        const reposted = await resendRow(short, saved, true);
        if (!reposted) options.onStage?.('restarting', record);
        else options.onStage?.(reposted.status === 'landed' ? 'landed' : 'accepted', { ...record, receipt: reposted });
      } catch { /* the saved row below is authoritative */ }
    }
    const current = pendingRead(short).find((x) => String(x.id) === String(record.id));
    // (a block being built is the leader's word of this moment: shown, and not kept with the row)
    if (current) out.push({ ...pendingInfo(current), ...(receipt?.status === 'building' ? { receipt } : {}) });
  }
  // (not kept with the row: whether the chain is frozen is the chain's, read again each pass)
  return out.map((x) => ({ ...x, frozen }));
}
/// "Resend now": bypass the backoff for this attempt.
async function resendNow(wallet, id) {
  const short = wallet.shortAddress(), row = pendingRead(short).find((x) => String(x.id) === String(id));
  if (!row?.payload) throw new Error('This browser does not hold that spend any more.');
  const reposted = await resendRow(short, row);
  return reposted || { status: 'restarting', ...(pendingRead(short).find(x => x.id === row.id)?.routeDown ? { routeDown: true } : {}) };
}
// The contract refuses a forced entry above MAX_FORCED_LEN (and the node refuses to queue one), so a proven spend over it could never be forced
// onto Ethereum if the node dropped it: refuse before anything is sent.
const MAX_FORCED_LEN = 126_976;
function checkForcedFits(payload) {
  const n = payload instanceof Uint8Array ? payload.length : bytes(payload).length;
  if (n > MAX_FORCED_LEN) throw new Error(`This spend proves to ${n} bytes, over the ${MAX_FORCED_LEN} bytes Ethereum takes for a forced entry. It could not be forced on-chain if the node dropped it. Nothing was sent: spend fewer notes at once.`);
}
// A spend's proof is not a fixed size: its randomness moves it a few KB (honest proofs measured up to 123,796 bytes; one send re-proved 60 times ranged 120,106-125,130), and a
// payload over MAX_FORCED_LEN is refused by the node and could never be forced onto Ethereum. The limit stays (contract and guest); the wallet proves again, with fresh randomness
// and the same statement (building a spend twice gives the same spend; only the proof's randomness is new), until one fits, up to PROOF_ATTEMPTS, and only then sends.
const PROOF_ATTEMPTS = 8;
const NODE_REFUSES_SIZE = /more bytes than the landing contract queues/i;
const forcedLimits = new Map();
/// The most bytes the chain queues for a forced entry: its public MAX_FORCED_LEN(), never above the wallet's own copy (the node refuses past that whatever a chain says), and that copy
/// when the read gives nothing usable.
async function forcedLimit() {
  const chain = String(configuredContracts().chain || '').toLowerCase();
  if (forcedLimits.has(chain)) return forcedLimits.get(chain);
  let limit = MAX_FORCED_LEN;
  try {
    const n = Number(readWord(await read(chain, `0x${SEL.maxForcedLen}`)));
    if (Number.isSafeInteger(n) && n > 0 && n < MAX_FORCED_LEN) limit = n;
  } catch { /* a chain without the getter, or no answer: the wallet's own limit */ }
  forcedLimits.set(chain, limit);
  return limit;
}
/// Proves with `build()` (which makes a proven spend each time it is called) until the payload fits, then hands it to `post(spent)` when given. Each attempt is reported
/// (`options.onStage('proof', { attempt, of, bytes, limit, fits })`). A node that refuses a payload for its size (its own limit, which a later size must beat) counts as a
/// failed attempt too. After the last, it throws and nothing has been sent. → { spent, posted, attempts: [bytes…] }.
// the proof holds this thread until it is done: what the page has just said ("Making the proof…") is first given a frame to be painted in (a hidden tab or a
// host with no frames waits at most a moment)
const painted = () => new Promise((done) => {
  if (typeof requestAnimationFrame !== 'function') { setTimeout(done, 0); return; }
  const t = setTimeout(done, 80);
  requestAnimationFrame(() => { clearTimeout(t); setTimeout(done, 0); });
});
async function proveFitting(build, options = {}, post = null) {
  const of = Math.max(1, Math.min(32, Number(options.proofAttempts ?? cfg.proofAttempts ?? PROOF_ATTEMPTS) || PROOF_ATTEMPTS));
  let limit = await forcedLimit();
  const attempts = [];
  for (let attempt = 1; attempt <= of; attempt++) {
    await painted();
    const spent = build();
    const size = spent.payload().length;
    attempts.push(size);
    const fits = size <= limit;
    options.onStage?.('proof', { attempt, of, bytes: size, limit, fits });
    if (!fits) continue;
    if (!post) return { spent, posted: null, attempts };
    try { return { spent, posted: await post(spent), attempts }; } catch (e) {
      if (!NODE_REFUSES_SIZE.test(String(e?.nodeReason || ''))) throw e;
      limit = size - 1;                         // the node's limit is under what the contract's allows: the next proof must beat this one
      options.onStage?.('proof', { attempt, of, bytes: size, limit, fits: false, nodeRefused: true });
    }
  }
  throw said(`Proving this spend gave ${attempts.length} proofs, each over the ${limit} bytes Ethereum takes for a forced entry (${attempts.join(', ')} bytes). Nothing was sent. Try again, or send a smaller amount.`, { proofSizes: attempts, limit });
}
async function announce(spent, options = {}, wait = true) {
  checkForcedFits(spent.payload());
  const payload = hex(spent.payload());
  const short = options.short || null;
  // The proven spend is kept BEFORE any leader is asked: if every leader refuses or none answers, its bytes are what "Force this spend" sends.
  // (A deposit's bytes are kept only once its Ethereum transaction is out: before that there is nothing to force or reclaim.)
  const localId = `local:${payload.slice(0, 16)}${Date.now().toString(36)}`, early = short && options.pending?.kind !== 'deposit';
  // (`posting`: a leader is being asked. A row still saying so once no page is posting it was cut off by a reload: see reconcilePending)
  const initial = early && pendingInfo({ id: localId, payload, announce: options.announce || null, acceptedAt: Date.now(), short, ...(options.pending || {}), status: 'unsent', ...(options.direct ? { direct: true } : { posting: true, unanswered: true, ...(options.activity ? { act: options.activity } : {}) }) });
  const saved = initial && pendingPut(short, initial).length > 0;
  // Storage can recover while the leader is answering. Retry the full save only if the first one failed.
  function saveFailure(patch) {
    if (!initial) return;
    const updated = pendingPut(short, { ...(saved ? { id: localId } : initial), ...patch });
    checkPostingFlag();
    if (!updated.length) options.onStage?.('warning', { message: 'Could not update the saved spend. Check browser storage before retrying.' });
  }
  // "Skip leaders" (the card's direct post): the proven spend is saved above and no leader is asked. The caller goes on to `force`, the same call "Send it yourself" makes.
  if (options.direct) {
    if (!early || !pendingRead(short).some((x) => String(x.id) === localId)) throw said('This browser could not save the spend, so nothing was posted. Enable browser storage and try again.');
    // (the card's activity row is drawn once the spend is posted, in `force`: a cancelled post leaves no row behind)
    if (options.activity) pendingPut(short, { id: localId, activity: options.activity });
    return { direct: true, id: localId, payload, acceptedAt: Date.now(), receipt: null, pending: { ...(options.pending || {}), id: localId, status: 'unsent' } };
  }
  const key = early && retryKey(short, localId);
  if (key) retrying.add(key);
  // Remember only failed writes: a saved posting flag would otherwise trigger another post on the next scan.
  function checkPostingFlag() {
    if (!key) return;
    const rows = pendingSnapshot(short);
    if (!rows || rows.some(r => r.id === localId && r.posting)) stalePosts.add(key);
  }
  let posted;
  try {
    // a leader that is starting (503 "starting") or briefly unreachable gets the same bytes again after the wait it asks for (10 s by default),
    // for up to about 5 minutes; a deposit's Ethereum transaction is sent only after a leader has taken its spend
    const started = Date.now(), windowMs = Number(options.postWindowMs ?? POST_WINDOW_MS);
    for (let tries = 0; ; tries++) {
      try { posted = await postV2Spend(payload, options.announce); break; }
      catch (e) {
        const wait = Number(options.postDelayMs ?? askedWait(e, 10_000));
        if (!transientError(e) || e?.routeDown || (options.postTries != null && tries >= Number(options.postTries)) || Date.now() - started + wait > windowMs) throw e;
        options.onStage?.('restarting', { before: true, tries: tries + 1, waitMs: wait });
        await new Promise((ok) => setTimeout(ok, wait));
      }
    }
  }
  catch (e) {
    // (the reader said not to reach the leader straight: a deposit is paid only after a leader takes its spend, so the wallet has paid nothing)
    if (e?.routeDown && options.pending?.kind === 'deposit') e = said(`${e.message} Nothing was taken from your wallet.`, { cause: e, status: e.status, routeDown: true });
    if (transientError(e) && !e?.routeDown && options.pending?.kind === 'deposit') e = said('The leader is restarting and did not answer in time. Nothing was sent and nothing was taken: try again in a minute.', { cause: e, status: e?.status });
    // a leader that refuses a spend says why, and the card gives its reason in quotes (a deposit's spend is refused before anything is paid)
    else if (e?.status === 400 && !e.said) {
      const why = typeof e.nodeReason === 'string' ? e.nodeReason.replace(/\s+/g, ' ').trim().slice(0, 160) : '', deposit = options.pending?.kind === 'deposit';
      e = said(`The leader did not take this${deposit ? ' deposit' : ''}${why ? ` (it said: "${why}")` : ''}. Nothing was sent${deposit ? ' and nothing was taken. Press Deposit again for a fresh one' : ', and nothing left your balance'}.`, { cause: e, status: 400, nodeReason: e.nodeReason });
    }
    const lost = !!early && unheard(e);
    saveFailure({ status: e?.status === 400 ? 'refused' : 'unsent', error: String(e?.nodeReason || e?.message || e).slice(0, 240), posting: false, unanswered: lost, ...(lost ? { lostAt: Date.now() } : {}) });
    // no word of a send: it is kept by the name a leader would give it, so that it can be asked about, and the page is told that it may be on its way
    const name = lost ? await nameUnanswered(short, localId, payload) : null;
    // (the one-file page's route says in its own words that it is down, and what to do about it)
    if (name) throw said(e?.routeDown && e.status ? `${e.message} ${KEPT_ONCE}` : NO_ANSWER, { cause: e, status: e?.status, unanswered: true, id: name, ...(e?.routeDown ? { routeDown: true } : {}) });
    throw e;
  } finally {
    // The first request owns the lock through all its retries and backoff, never through a later manual resend.
    if (key) retrying.delete(key);
  }
  const record = { id: statusId(posted?.id), payload, announce: options.announce || null, acceptedAt: Date.now(), short, ...(options.pending || {}) };
  // a leader that answers without an id has not taken the spend: the copy kept above stays (for a resend or "Force this spend")
  if (!record.id) {
    saveFailure({ status: 'unsent', error: 'The leader answered without taking the spend.', posting: false, unanswered: false });
    throw said(options.pending?.kind === 'deposit' ? 'The leader answered without taking the deposit. Nothing was sent and nothing was taken: try again in a minute.' : 'The leader did not take the spend. It is saved here: send it again, or post it to Ethereum yourself.', { status: 502 });
  }
  if (record.id && short) {
    const accepted = { ...pendingInfo(record, posted), unanswered: false };
    // A deposit has no earlier copy. Retry only the local write, never the leader request.
    if (!pendingPut(short, accepted).length) pendingPut(short, accepted);
    if (early && pendingRead(short).some((x) => String(x.id) === String(record.id))) pendingDrop(short, localId);
    checkPostingFlag();
    // the browser's storage is full or blocked: the spend's bytes (the only copy for a forced send) are NOT saved
    if (!pendingRead(short).some((x) => String(x.id) === String(record.id))) options.onStage?.('warning', { message: 'This browser could not save the spend for later: if the node drops it, "Send it yourself" will not be available after you leave this page. Keep this tab open until it lands.' });
  }
  // what the card shows until the block is scanned; a deposit's row is made only once its Ethereum transaction is out
  if (short && options.activity) addRow(activityStore(), short, { ...options.activity, id: record.id, at: record.acceptedAt, marks: marksOf(bytes(payload)) });
  options.onStage?.('accepted', { ...record, receipt: posted });
  const receipt = wait ? await waitReceipt(record, options) : null;
  // (`acceptedAt` is the page's own clock in ms, as every row keeps it: the node's own, in seconds, stays in `posted` and in the receipt)
  return { ...posted, acceptedAt: record.acceptedAt, receipt, payload, pending: record };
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
const logsFrom = () => cfg.v2FromBlock ?? globalThis.__tacitV2?.fromBlock ?? '0x0';
const toHex = (n) => `0x${BigInt(n).toString(16)}`;
// The `Published` logs of these heights: from the Ethereum blocks `span` names ([first, last]), or from all of them since the deployment.
async function publishedLogs(heights, span = null) {
  if (typeof cfg.getLogs !== 'function') throw new Error('This page cannot read the landing contract\'s block records, so it cannot check the node\'s blocks.');
  return cfg.getLogs({ address: configuredContracts().chain, topics: [PUBLISHED_TOPIC, heights.map((h) => `0x${word(h)}`)], fromBlock: span ? toHex(span[0]) : logsFrom(), toBlock: span ? toHex(span[1]) : 'latest' });
}
// Where the record of each height `from`..`to` is: the contract's `Landed(height indexed, state, noteRoot, by indexed, words)`, a few hundred bytes for a block where
// `Published` is tens of thousands. `words` is the SHA-256 of the block's public values. The same read gives every caps the contract has set (`CapsSet(caps, from)`), which
// is what a block's last public value holds. -> { at: height -> { l1, words }, caps }
// `since`: the Ethereum block of the last height known, as heights land in order; a height not found from there (a reorg moved it) is looked for since the deployment.
// Asked only of a host whose `getLogs` reads the range it is given (`logSpans`).
const LANDED_TOPIC = '0x6b81a6ace4698ebd504b19c51c29db008487debb3ffbbd02be075388d6289742';
const CAPS_TOPIC = '0x671ccc26759fa8657325ee311832bf149522d2584958b96aca587e0a313db5d2';
const REORG_ROOM = 64;
async function landings(from, to, since = null) {
  const found = new Map(), caps = new Set();
  const ask = async (at) => {
    for (const l of await cfg.getLogs({ address: configuredContracts().chain, topics: [[LANDED_TOPIC, CAPS_TOPIC]], fromBlock: at, toBlock: 'latest' }) || []) {
      if (l.topics[0].toLowerCase() === CAPS_TOPIC) { caps.add(hex(bytes(l.data).subarray(0, 32)).toLowerCase()); continue; }
      const h = Number(BigInt(l.topics[1]));
      if (h >= from && h <= to) found.set(h, { l1: Number(BigInt(l.blockNumber)), words: hex(bytes(l.data).subarray(64, 96)).toLowerCase() });
    }
  };
  if (since != null) await ask(toHex(Math.max(0, since - REORG_ROOM)));
  if (found.size < to - from + 1) await ask(logsFrom());
  for (let h = from; h <= to; h++) if (!found.has(h)) throw new Error(`The chain has no record of block ${h}: the node's blocks are not checked.`);
  return { at: found, caps };
}
// Holds node-served blocks to the chain's own record of each height: the note root, and the outputs, nullifiers and deposits it published.
// A node that marks a note spent, hides one or invents one cannot make its lists hash to what the contract recorded.
async function verifyBlocks(blocks, given = null) {
  const pools = new Map();
  if (!blocks.length) return pools;
  // `given`: the logs of these heights, when the caller has them already
  const logs = given || await publishedLogs(blocks.map((b) => Number(b.height)));
  const byHeight = new Map();
  for (const l of logs || []) byHeight.set(Number(BigInt(l.topics[1])), l);
  for (const b of blocks) {
    const h = Number(b.height), log = byHeight.get(h);
    if (!log) throw new Error(`The chain has no record of block ${h}: the node's blocks are not checked.`);
    const pv = publishedValues(log);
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
    pools.set(h, poolsOf(pv));
    // kept with the block for a return visit: its record's public values, and the Ethereum block that holds it
    b.pv = hex(pv);
    if (log.blockNumber != null) b.l1 = Number(BigInt(log.blockNumber));
  }
  return pools;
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

// Whether the scanned blocks hold what spend `p` itself makes: its deposit's record, or one of its two outputs. (A spend that names no output is told
// by its inputs alone, as every spend was before.)
function landedItself(wallet, p) {
  let m = null; try { m = marksOf(p); } catch { /* not a payload this page reads: by its inputs */ }
  if (!m) return true;
  if (m.body) return !!scannedInputs.get(wallet)?.has('deposit:' + hex(p.subarray(81, 113)));
  if (!m.out.length) return true;
  const leaves = scans.get(wallet)?.leaves;
  return !leaves || m.out.some((l) => leaves.has(l));
}
// Per wallet instance: what its verified blocks held (output leaves, and each height's pool counts), the blocks themselves for the cache,
// and the one scan that may run at a time.
const scans = new WeakMap();
function scanOf(wallet) {
  if (!scans.has(wallet)) scans.set(wallet, { leaves: new Set(), pools: new Map(), blocks: [], last: null, cache: null, resumed: false, turn: Promise.resolve() });
  return scans.get(wallet);
}
function takeBlocks(wallet, fetched, pools) {
  const mine = scanOf(wallet);
  if (!scannedInputs.has(wallet)) scannedInputs.set(wallet, new Set());
  const seen = scannedInputs.get(wallet);
  for (const b of fetched) {
    const leaves = concat(...(b.leaves || []).map((x) => bytes(x)));
    const memos = concat(...(b.memos || []).map((x) => bytes(x)));
    const nullifiers = concat(...(b.nullifiers || []).map((x) => bytes(x)));
    const deposits = concat(...(b.deposits || []).map((x) => bytes(x)));
    wallet.scan(leaves, memos, nullifiers, deposits, bytes(b.noteRoot, 32));
    for (let i = 0; i < nullifiers.length; i += 32) seen.add(hex(nullifiers.subarray(i, i + 32)));
    // A published deposit record is asset, shares, body, amount (four words).
    for (let i = 0; i < deposits.length; i += 128) seen.add('deposit:' + hex(deposits.subarray(i + 64, i + 96)));
    for (let i = 0; i < leaves.length; i += 32) mine.leaves.add(strip(leaves.subarray(i, i + 32)));
    mine.pools.set(Number(b.height), pools.get(Number(b.height)));
    mine.blocks.push(b);
    mine.last = b.pv && b.l1 ? b : null;   // where the next scan goes on from
  }
}
// A long run of blocks (a first visit, or a return to a chain that has grown) takes the wallet about a millisecond a note, all of it on the page's own thread:
// taken in one go, the page neither draws nor answers until the last block is in. So a run is taken a stretch at a time, the page getting a turn between
// stretches. Each block is still taken whole and in order, so between stretches the wallet stands at a height the chain had, as it already does between the
// kept blocks and the new ones; a short run (the few blocks of a later scan) fits one stretch and is taken exactly as before. A tab nobody is looking at
// gets no turns: there is nothing to draw, and its timers run slow. `of` is the height the scan is going to, for whoever shows how far it is.
const TAKE_STRETCH_MS = 40;
const pageTurn = () => new Promise((ok) => {
  if (typeof MessageChannel !== 'function') { setTimeout(ok, 0); return; }
  const c = new MessageChannel();
  c.port1.onmessage = () => { c.port1.close(); ok(); };
  c.port2.postMessage(0);
});
const stepped = (detail) => { try { globalThis.dispatchEvent?.(new CustomEvent('tacit:v2-scan-step', { detail })); } catch { /* no events here */ } };
async function takeBlocksPaced(wallet, fetched, pools, of = 0, { clock = Date.now, turn = pageTurn } = {}) {
  let from = clock();
  for (let i = 0; i < fetched.length; i++) {
    takeBlocks(wallet, [fetched[i]], pools);
    if (i + 1 < fetched.length && clock() - from >= TAKE_STRETCH_MS && globalThis.document?.hidden !== true) {
      stepped({ height: Number(fetched[i].height), of: Number(of) || Number(fetched[fetched.length - 1].height) });
      await turn();
      from = clock();
    }
  }
}
// The blocks a scan took are kept for the next visit once the scan has answered, not before it does: they are written whole (every block, sealed, as one record),
// which is work a balance does not wait for. One write at a time, in the order the scans ended; `scanOf(wallet).saving` ends when the last one has.
// A host that is clearing what the device holds sets `cfg.keepNothing` first: a write still waiting is then not made after the clearing.
function keepBlocks(mine) {
  if (!mine.cache) return;
  mine.saving = (mine.saving || Promise.resolve()).then(() => new Promise((ok) => setTimeout(ok, 0))).then(() => (cfg.keepNothing ? null : mine.cache?.save(mine.blocks))).catch(() => {});
}
// Kept blocks the chain contradicts, or that do not fit together.
const KEPT_WRONG = /does not match the landing contract|malformed|hexadecimal|bytes/;
// A return visit. Each kept block carries the record it was held to when it was read, and is held to it again; each record starts from the state and the note root
// the one before it ended with, which the contract demands of every block it lands; and the last record is the chain's own, by the hash in its `Landed` log. A chain
// that holds that last block holds every block before it, so no other record is read again.
async function verifyKept(kept, landed) {
  const pools = await verifyBlocks(kept, kept.map((b) => recordLog(b.height, b.pv, b.l1)));
  const wrong = (h) => { throw new Error(`The kept block ${h} does not match the landing contract's record.`); };
  for (let i = 1; i < kept.length; i++) {
    const was = bytes(kept[i - 1].pv), is = bytes(kept[i].pv);
    if (pvWord(is, 0) !== pvWord(was, 1) || pvWord(is, 2) !== pvWord(was, 3)) wrong(kept[i].height);
  }
  const tip = kept[kept.length - 1];
  if (hex(await sha256(bytes(tip.pv))).toLowerCase() !== landed.at.get(Number(tip.height))?.words) wrong(tip.height);
  return pools;
}
// The blocks this browser kept, for a wallet that has taken none yet, or the ones read ahead for it; [] when there are none to use.
async function keptBlocks(wallet, mine, to) {
  if (mine.resumed) return [];
  mine.resumed = true;
  if (Number(wallet.height()) !== 0) return [];
  let kept = mine.cache ? await mine.cache.load() : [];
  if (!kept.length) kept = (await aheadHere()?.blocks) || [];
  if (kept.length > to) { mine.resumed = false; return []; }   // the node names a lower height than was verified here: not this scan's to judge
  return kept;
}
// The node's blocks `from`..`to`, up to the first it does not have.
async function nodeBlocks(from, to) {
  const got = [];
  while (from + got.length <= to) {
    const at = from + got.length, page = await v2Fetch(`/blocks?from=${at}&limit=${Math.min(100, to - at + 1)}`), blocks = page?.blocks || [];
    if (!blocks.length) break;
    for (const [i, b] of blocks.entries()) {
      if (Number(b.height) !== at + i) throw new Error(`The leader skipped block ${at + i}.`);
      if (at + i <= to) got.push(b);
    }
  }
  return got;
}
// What is the same for every wallet, and a first visit reads once its reader has signed, seconds of it: the contract's fixed addresses, where the record of each block is, and the blocks. A page that knows
// a signature is coming has them read from here while it is asked for; with `blocks: false` the blocks, megabytes of them, are left for when it is. They are checked as any blocks are, and held to the chain
// once more, as kept ones are, before a wallet takes them: nothing in them is the reader's, and nothing of the reader is asked with them. Each is read once; one that failed (null), again by the next ask.
const chainNamed = () => JSON.stringify([Number(cfg.chainId || 1), configuredContracts()]);
let ahead = null;
const aheadHere = () => (ahead?.of === chainNamed() ? ahead : null);
export function readAhead({ blocks = true } = {}) {
  if (cfg.logSpans !== true || typeof cfg.getLogs !== 'function') return;
  const a = aheadHere() || (ahead = { of: chainNamed() }), once = (k, job) => { a[k] ||= job().catch(() => (a[k] = null)); };
  const had = async (k) => (await a[k]) ?? Promise.reject(new Error('Not read ahead.'));   // (what one of them goes by: where that failed, it fails too, and is asked again with it)
  startWasm().catch(() => {});
  once('info', chainInfo);
  once('to', async () => Number((await stateWhenRead()).height));
  once('landed', async () => landings(1, await had('to')));
  if (blocks) once('blocks', async () => { const landed = had('landed'); landed.catch(() => {}); return (await blocksAndRecords(1, await had('to'), null, landed)).blocks; });
}
const recordLog = (height, pv, l1) => ({ topics: [PUBLISHED_TOPIC, `0x${word(height)}`], data: `0x${word(32)}${word(strip(pv).length / 2)}${strip(pv)}`, blockNumber: l1 });
// Runs `job` over `items`, `lanes` at a time. -> the answers in order.
async function inLanes(items, lanes, job) {
  const out = []; let next = 0;
  await Promise.all(Array.from({ length: Math.min(lanes, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await job(items[i]); } }));
  return out;
}
const spansOf = (from, to, size) => { const out = []; for (let a = from; a <= to; a += size) out.push([a, Math.min(to, a + size - 1)]); return out; };
// Blocks `from`..`to` on a host that reads no named range: a hundred at a time, each hundred's records asked for since the deployment. -> { blocks, pools }, up to the first
// block the node does not have.
async function blocksByHundreds(from, to, blocksOf) {
  const blocks = [], pools = new Map();
  for (const [a, b] of spansOf(from, to, 100)) {
    const got = await blocksOf(a, b);
    for (const [h, p] of await verifyBlocks(got)) pools.set(h, p);
    blocks.push(...got);
    if (got.length < b - a + 1) break;
  }
  return { blocks, pools };
}
// The public values of a block, made again from the block as the node serves it (TacitBlocksV2 `land` and block/src `BlockOut`: eighteen words). `state` and `noteRoot`:
// what the block before it ended with. What no block carries is given: the spend relation (word 9), the queue's hash at the block's count (word 11) and the caps in force
// (word 17). Whether they are right is for the chain's hash of the values to say.
async function valuesAgain(b, { state, noteRoot }, relation, queueHash, caps) {
  const list = async (tag, items) => bytes(await listHash(tag, (items || []).length, concat(new Uint8Array(0), ...(items || []).map((x) => bytes(x)))), 32);
  const outs = await Promise.all(b.leaves.map(async (l, i) => concat(bytes(l, 32), await sha256(concat(te.encode('tacit-v2-memo'), bytes(b.memos[i]))))));
  const pools = (a) => concat(...[a, a + 1].flatMap((i) => [u64be(b.pools[i].pool), u64be(b.pools[i].shares)]));
  const pv = concat(state, bytes(b.state, 32), noteRoot, bytes(b.noteRoot, 32), await list(1, outs), await list(2, b.nullifiers), await list(3, b.anchors), await list(4, b.deposits), await list(5, b.exits),
    relation, bytes(word(b.queue), 32), queueHash, concat(new Uint8Array(4), bytes(b.feeTo, 20), u64be(b.time)), pools(0), pools(2), await list(6, b.migrations), await list(7, b.migrationTotals), caps);
  return pv.length === 32 * 18 ? pv : null;
}
// The records of `blocks` (heights in a row; `was`: the public values of the block before the first, null at the start of the chain). `Published` repeats what the node
// has served already, tens of thousands of bytes a block, so a record is made again from the node's block and is the chain's when it hashes to what `Landed` holds. Only
// the chain's first record is read, for what every block shares; the contract gives the queue's hash at each count. A record that is not made that way (a node whose
// blocks lack a part of it) is read, fifty heights at a time. -> the logs, for verifyBlocks.
async function recordsFor(blocks, was, landed) {
  const found = new Map(), start = Number(blocks[0].height), part = (pv, i) => pv.subarray(32 * i, 32 * i + 32);
  const records = async (hs) => { for (const l of await publishedLogs(hs, [landed.at.get(hs[0]).l1, landed.at.get(hs[hs.length - 1]).l1]) || []) found.set(Number(BigInt(l.topics[1])), publishedValues(l)); };
  const counts = [...new Set(blocks.map((b) => b.queue).filter((n) => n != null).map(String))];
  const [queues] = await Promise.all([
    Promise.all(counts.map(async (n) => [n, await read(configuredContracts().chain, `${SEL.queueHash}${word(n)}`).then((r) => bytes(word(readWord(r)), 32)).catch(() => null)])).then((all) => new Map(all)),
    was ? null : records([start]),
  ]);
  const like = was || found.get(start), caps = [...new Set([...(like ? [pvWord(like, 17)] : []), ...landed.caps])].map((c) => bytes(c, 32));
  if (like) await Promise.all(blocks.map(async (b, i) => {
    const h = Number(b.height), queueHash = queues.get(String(b.queue));
    if (found.has(h) || !queueHash) return;
    const before = i ? { state: bytes(blocks[i - 1].state, 32), noteRoot: bytes(blocks[i - 1].noteRoot, 32) } : { state: part(was, 1), noteRoot: part(was, 3) };
    const pv = await valuesAgain(b, before, part(like, 9), queueHash, caps[0]);
    for (const c of pv ? caps : []) { pv.set(c, 32 * 17); if (hex(await sha256(pv)).toLowerCase() === landed.at.get(h).words) { found.set(h, pv); return; } }
  }).map((made) => made.catch(() => {})));
  const left = blocks.map((b) => Number(b.height)).filter((h) => !found.has(h));
  await inLanes(spansOf(0, left.length - 1, 50), 2, ([a, b]) => records(left.slice(a, b + 1)));
  return [...found].map(([h, pv]) => recordLog(h, hex(pv), landed.at.get(h)?.l1));
}
// Blocks `from`..`to` on a host that reads a named range. `landed`: where each one's record is, and its hash. -> { blocks, pools }, as above.
async function blocksAndRecords(from, to, was, landed) {
  const blocks = [];
  for (const [i, got] of (await inLanes(spansOf(from, to, 100), 4, ([a, b]) => nodeBlocks(a, b))).entries()) {
    if (blocks.length < 100 * i) break;
    blocks.push(...got);
  }
  return { blocks, pools: blocks.length ? await verifyBlocks(blocks, await recordsFor(blocks, was, await landed)) : new Map() };
}
// A host that reads the chain itself (the one-file page, which has every block from Ethereum logs) marks its /state `syncing` while that read is not done.
// The scan waits for it to settle: a wallet scanned to the height of a read that had only begun would answer "0" for notes it has not been given yet.
// A host that serves blocks from a node never says so, and its /state is taken as it comes.
const SYNC_WAIT_MS = 90_000;
async function stateWhenRead() {
  const until = Date.now() + (Number(cfg.syncWaitMs) > 0 ? Number(cfg.syncWaitMs) : SYNC_WAIT_MS);
  // (a host that is still reading is asked again at once, as its answer already waits; one that has read and failed asks for a longer wait each time, to 10 s:
  // a chain that cannot be read is not asked about every few seconds for a minute and a half)
  // (a host that reads the chain's height itself gives it by `cfg.scanState`: { height, syncing?, retryMs? }, with no leader asked. A scan takes nothing else from the state.)
  for (let n = 0; ; n++) {
    const state = await (typeof cfg.scanState === 'function' ? cfg.scanState() : readV2State());
    // (a leader that has just started reads its own blocks again, and until it has, the height it names is not the chain's: a balance read up to there would be wrong)
    if (!state?.syncing && state?.starting !== true) return state;
    if (Date.now() >= until) throw said(state.syncing ? 'Still reading the chain from Ethereum. Your balance shows when it has been read.' : 'The Starfish leader has just started and is still reading its blocks. Your balance shows when it has read them. Your funds are safe.', { syncing: true });
    const asked = Number(state.retryMs) || (state.syncing ? 0 : 3000);
    await new Promise((resolve) => setTimeout(resolve, asked ? Math.min(10_000, Math.max(100, Math.round(asked * 1.5 ** Math.min(n, 12)))) : 400));
  }
}
// Every block is fetched and checked against the chain BEFORE the wallet takes any of them: a failed check leaves the wallet as it was
// (nothing is saved after a failed scan).
async function scanOnce(wallet, live = null) {
  const mine = scanOf(wallet);
  const state = await stateWhenRead();
  if (live) live.stated = true;   // (the height this scan goes to is settled: a caller that asks from now on wants a chain read after it asked)
  // What the leader holds that no block has taken yet is asked for now, while the blocks are read and checked, and used once they are taken (it was asked for after them,
  // one more round trip before a balance showed). The height is settled first, as it was: what is still waiting at the leader from here on is in no block this scan takes.
  const waiting = Promise.all([v2Fetch('/deposits').catch(() => null), readV2PendingNotes().catch(() => null)]);
  const to = Number(state?.height || 0), spans = cfg.logSpans === true && typeof cfg.getLogs === 'function';
  let kept = await keptBlocks(wallet, mine, to);
  if (spans && !kept.every((b) => b.pv && b.l1)) kept = [];   // kept before blocks carried their records: read again, with them
  for (;;) {
    const from = (kept.length || Number(wallet.height())) + 1, tip = kept[kept.length - 1] || null, last = tip || mine.last;
    try {
      const landed = !spans || (!tip && from > to) ? null : landings(tip ? from - 1 : from, to, last?.l1);
      // the new blocks are read while the kept ones are checked; a kept block that is wrong is the answer whatever the new ones say
      const fresh = from > to ? null : spans ? blocksAndRecords(from, to, last ? bytes(last.pv) : null, landed) : blocksByHundreds(from, to, nodeBlocks);
      fresh?.catch(() => {}); landed?.catch(() => {});
      if (tip) {
        const pools = spans ? await verifyKept(kept, await landed) : (await blocksByHundreds(1, from - 1, async (a, b) => kept.slice(a - 1, b))).pools;
        await takeBlocksPaced(wallet, kept, pools, to);
        kept = [];
      }
      const { blocks, pools } = await fresh || { blocks: [] };
      await takeBlocksPaced(wallet, blocks, pools, to);
      keepBlocks(mine);   // (those read ahead are not kept yet; what is kept already is not written again)
      break;
    } catch (e) {
      if (!kept.length) throw e;
      // blocks the chain contradicts are thrown away and the node is asked for all of them; a read that failed leaves them for another scan
      if (!KEPT_WRONG.test(String(e?.message))) { mine.resumed = false; throw e; }
      await mine.cache?.clear();
      ahead = null;
      kept = [];
    }
  }
  const [pending, notes] = await waiting;
  for (const d of pending?.deposits || []) { try { wallet.pending(bytes(d.record, 128)); } catch {} }
  let incoming = [];
  if (notes?.leaves?.length && notes?.memos?.length === notes.leaves.length && typeof wallet.pendingNotes === 'function') {
    const short = typeof wallet.shortAddress === 'function' ? wallet.shortAddress() : null;
    const fresh = newLeaves(notes.leaves, mine.leaves, short ? readRows(activityStore(), short) : []);
    try { if (fresh.length) incoming = json(wallet.pendingNotes(concat(...fresh.map((i) => bytes(notes.leaves[i]))), concat(...fresh.map((i) => bytes(notes.memos[i]))))); } catch {}
  }
  return { state, incoming, unread: !notes };   // (`unread`: the leader did not say what is waiting)
}
// The page around the wallet may show what the last scan reached (the one-file wallet's badge does): an event, never anything of the keys.
const scanned = (detail) => { try { globalThis.dispatchEvent?.(new CustomEvent('tacit:v2-scan', { detail })); } catch { /* no events here */ } };
function scanWallet(wallet) {
  const mine = scanOf(wallet);
  // A scan that has not yet settled on the chain's height serves every caller that asks meanwhile: one refresh asks for the balances and for what is arriving at
  // once, and a second scan right behind the first would read the same node and the same blocks again. A scan that has its height already would hand a caller the
  // chain as it stood before that caller asked (a spend is built on it): that caller gets the next scan, which starts when this one ends and serves all who ask meanwhile.
  if (mine.live && !mine.live.stated) return mine.live.run;
  if (mine.next) return mine.next.run;
  const scan = { stated: false, run: null };
  mine.next = scan;
  scan.run = mine.turn.then(() => { if (mine.next === scan) mine.next = null; mine.live = scan; return scanOnce(wallet, scan); });
  mine.turn = scan.run.then(() => {}, () => {});
  const free = () => { if (mine.live === scan) mine.live = null; if (mine.next === scan) mine.next = null; };
  scan.run.then(free, free);
  scan.run.then((r) => scanned({ height: Number(wallet.height()), to: Number(r?.state?.height || 0), error: '' }), (e) => scanned({ height: Number(wallet.height()), error: e?.syncing ? '' : String(e?.message || e).slice(0, 160), ...(e?.syncing ? { syncing: true } : {}) }));
  return scan.run;
}
// The wallet's own notes from Ethereum alone. A leader's feed is how the wallet normally learns its notes; with no leader answering, a wallet that
// was not scanned up to the chain's head (a new device, a cleared browser) would find none, and an exit built from it would pay nothing. The blocks past
// the ones the wallet has taken are read from the landing contract's own `Published` logs, in the shape a leader gives them, and held to those logs'
// public values as a leader's blocks are (an endpoint that gives a list that does not hash to its public values is refused). A wrong memo can hide a
// note from the wallet but cannot invent one: the exit's proofs are checked by the contract against the frozen chain.
const chunksOf = (u, n) => { const out = []; for (let i = 0; i < u.length; i += n) out.push(hex(u.subarray(i, i + n))); return out; };
function blockOfLog(log) {
  const r = decodePublished(log);
  return { height: r.height, noteRoot: hex(r.pv.subarray(96, 128)), leaves: chunksOf(r.leaves, 32), memos: chunksOf(r.memos, MEMO_LEN), nullifiers: chunksOf(r.nullifiers, 32), deposits: chunksOf(r.deposits, 128) };
}
function scanFromEthereum(wallet, core, chainId, options = {}) {
  if (typeof wallet.height !== 'function' || !canRebuild(chainId)) return Promise.resolve(0);
  const mine = scanOf(wallet);
  const run = mine.turn.then(async () => {
    const head = Number(readWord(await readAt(core, `0x${SEL.height}`, 'latest', chainId))), start = Number(wallet.height());
    let taken = 0;
    for (let from = start + 1; from <= head; from += 100) {
      checkAbort(options.signal);
      const to = Math.min(from + 99, head), heights = Array.from({ length: to - from + 1 }, (_, i) => from + i);
      options.onStage?.('scanning', { done: from - 1, of: head });
      const logs = await cfg.getLogs({ address: core, topics: [PUBLISHED_TOPIC, heights.map((h) => `0x${word(h)}`)], fromBlock: logsFrom(), toBlock: 'latest' });
      const by = new Map();
      for (const l of logs || []) {
        const h = Number(BigInt(l.topics[1])), old = by.get(h);
        if (old && String(old.data).toLowerCase() !== String(l.data).toLowerCase()) throw new Error(`Ethereum's endpoints gave two different records for block ${h}. Nothing was sent.`);
        by.set(h, l);
      }
      const blocks = heights.map((h) => { const l = by.get(h); if (!l) throw new Error(`Ethereum gave no record of block ${h}, so the notes in it cannot be found yet. Nothing was sent.`); return blockOfLog(l); });
      await takeBlocksPaced(wallet, blocks, await verifyBlocks(blocks, logs), head);
      taken += blocks.length;
    }
    if (taken) { try { await mine.cache?.save(mine.blocks); } catch { /* kept for the next visit only */ } }
    options.onStage?.('scanning', { done: head, of: head });
    return taken;
  });
  mine.turn = run.then(() => {}, () => {});
  return run;
}
/// (`sure`: throws when the leader's list of waiting notes could not be read, which otherwise counts as an empty one)
async function pendingIncoming(wallet, { sure = false } = {}) {
  const { incoming, unread } = await scanWallet(wallet);
  if (sure && unread) throw said('The leader did not say what is waiting for a block. Try again in a minute.');
  const pools = await Promise.all(assetList().map((a) => chainPool(a.id, 'spend', false)));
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
// What a deposit may leave in the pool beyond what its amount buys, in basis points (the room for the rate to rise before its block lands): 25. A
// deposit already stale when made is refused by the contract before it takes anything, so it is made again; one the rate outruns after that is not
// taken by a block and waits for its reclaim. A host sets the room with `depositRoomBps`, a number or (asset, { pool, shares }) -> bps, up to
// `depositRoomMax` (50 unless set): in a small pool one spend landing first moves the rate past 25.
const DEPOSIT_ROOM_BPS = 25n;
function depositRoomBps(asset, chain) {
  const v = typeof cfg.depositRoomBps === 'function' ? cfg.depositRoomBps(asset, chain) : cfg.depositRoomBps;
  const most = Math.max(50, Math.min(10_000, Math.floor(Number(cfg.depositRoomMax)) || 0));
  // never less than the default: a deposit paid at the exact cost stops being takeable once the rate rises, and what is not used comes back
  return v == null ? DEPOSIT_ROOM_BPS : BigInt(Math.max(Number(DEPOSIT_ROOM_BPS), Math.min(most, Math.floor(Number(v)) || 0)));
}
// The most a spend may pay as its fee, which the node names: the page refuses a quote above it. In value units (1e-8 of a token): 5% of the amount, and
// at least a floor for each asset (ETH 0.005, wstETH 0.004, DAI 20, TAC 8: without one, an amount under twenty times the fee, change left by a send among them, could not move), or what the host names in
// `maxTip` (units, an object by asset number, or a function of the asset and the amount); an `options.maxTip` of one call beats both. The fee shows as
// the 'fee' stage before anything is proven. `feeCap` and `feeMinimum` are also what a card asks before its button is pressed.
const MAX_TIP_BPS = 500n, TIP_FLOOR = { 1: 500_000n, 2: 800_000_000n, 3: 2_000_000_000n, 4: 400_000n };
const namedTip = (asset, amount) => (typeof cfg.maxTip === 'function' ? cfg.maxTip(Number(asset), amount) : cfg.maxTip?.[Number(asset)]);
export function feeCap(asset, amount, named = null) {
  const set = named ?? namedTip(asset, amount);
  if (set != null) return BigInt(set);
  const share = BigInt(amount) * MAX_TIP_BPS / 10_000n, floor = TIP_FLOOR[Number(asset)] ?? 0n;
  return share > floor ? share : floor;
}
// The smallest amount a fee of `units` passes on, rounded up to three figures: 0 when the asset's floor covers it, null when a host names the cap.
export function feeMinimum(asset, units) {
  const fee = BigInt(units);
  if (namedTip(asset, fee) != null) return null;
  if (fee <= (TIP_FLOOR[Number(asset)] ?? 0n)) return 0n;
  const least = (fee * 10_000n + MAX_TIP_BPS - 1n) / MAX_TIP_BPS, digits = String(least).length, step = 10n ** BigInt(Math.max(0, digits - 3));
  return (least + step - 1n) / step * step;
}
function checkFee(terms, asset, fee, amount, options = {}) {
  const units = BigInt(terms.paidOut(fee)), cap = feeCap(asset, amount, options.maxTip);
  if (units > cap) {
    const sym = tokenName(asset), shown = (u) => assetValue(asset, u, 6), least = options.maxTip == null ? feeMinimum(asset, units) : null;
    throw new Error(least
      ? `The fee is ${shown(units)} ${sym} right now, more than 5% of this amount, so it was not paid. Use at least ${shown(least)} ${sym}, or try again when gas is cheaper. Nothing was sent.`
      : `The fee is now ${shown(units)} ${sym}, more than the ${shown(cap)} ${sym} this allows. Try again. Nothing was sent.`);
  }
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
// What the user is shown before anything is proven or sent: the amount, the node's fee, and where it goes. `options.confirm` answers.
async function confirmSpend(options, info) {
  if (typeof options.confirm !== 'function') return;
  if (!(await options.confirm(info))) throw new Error('Cancelled. Nothing was sent.');
}
function feeEntry(fee, asset) { return fee?.assets?.find((x) => Number(x.asset) === Number(asset)) || {}; }
// An error whose words are already plain: the page shows its message as it is (`said`).
const said = (message, extra = {}) => Object.assign(new Error(message), { said: true }, extra);
// What each refusal of the slot's LpDepositZap (contracts/starfish/src/LpDepositZap.sol) means to the person who pressed the button, by the error's selector (`cast sig`) or its name.
// The zap takes exactly `amount * LP_PER_UNIT` of the LP token and swallows a permit that does not fit (a different value, a used nonce, a deadline gone), so the pull then reverts
// with TransferFromFailed: that one error is what a permit, a Permit2 transfer or an approval that does not match the cost looks like.
const LP_ZAP_REFUSALS = [
  { sel: '7939f424', name: 'TransferFromFailed', text: 'The zap could not take your liquidity tokens: what you signed or approved does not match what this deposit costs, or it ran out. Nothing was sent. Press again and sign exactly the amount shown.' },
  { sel: 'f7242ea2', name: 'BadRefund', text: 'This account cannot receive a refund from the pool, so the zap refused the deposit. Use another account. Nothing was sent.' },
  { sel: 'ce846e1f', name: 'ShortArrival', text: 'Fewer liquidity tokens reached the zap than this deposit costs (a token that takes a fee on every transfer does this), so it refused. Nothing was sent.' },
  { sel: '749b5939', name: 'BadAmount', text: 'That deposit is empty, so the zap refused it. Nothing was sent.' },
  { sel: '1b5580b2', name: 'BadAsset', text: 'This zap does not take that slot\'s deposits. Nothing was sent.' },
  { sel: '1aef8a01', name: 'BadWrap', text: 'The pool\'s token did not take the deposit as expected, so the zap refused it. Nothing was sent.' },
];
/// The 4-byte selector of the revert data a wallet's error carries, wherever the wallet or its library put it (`data`, a nested `error`, `cause` or `info`, or the message's own text): '' if none.
/// An address or a hash is not one: a selector is 8 hex digits followed by whole 32-byte words or nothing.
function revertSelector(e, depth = 0) {
  if (e == null || depth > 5) return '';
  if (typeof e === 'string') { const m = /0x([0-9a-f]{8})(?:[0-9a-f]{64})*(?![0-9a-f])/i.exec(e); return m ? m[1].toLowerCase() : ''; }
  if (typeof e !== 'object') return '';
  for (const k of ['data', 'error', 'cause', 'info', 'originalError', 'shortMessage', 'message']) { const found = revertSelector(e[k], depth + 1); if (found) return found; }
  return '';
}
function lpRefusalText(e, message) {
  const sel = revertSelector(e);
  const hit = LP_ZAP_REFUSALS.find((x) => x.sel === sel || new RegExp(`\\b${x.name}\\b`).test(message));
  return hit ? hit.text : '';
}
const USER_REFUSED_LP = /\b(?:user (?:rejected|denied|declined|cancell?ed)|(?:rejected|denied|declined|cancell?ed) by (?:the )?user)\b/i;
const WALLET_CANCELLED = /user (rejected|denied|cancel)|rejected the request|denied transaction|request (was )?rejected|cancell?ed|declined/i;
// What a failed Ethereum send says, in plain words and never the wallet's own raw text (a JSON-RPC body, a node's URL, a storage slot).
// `cfg.revertText(e)` (the page's own words for a contract's known refusals) is asked first.
function sendFailureText(e, asset, kind = '') {
  const m = String(e?.shortMessage || e?.message || e || '');
  if (e?.code === 4001 || e?.code === 'ACTION_REJECTED' || WALLET_CANCELLED.test(m) || (kind === 'lp' && USER_REFUSED_LP.test(m))) return 'You cancelled the deposit in your wallet. No funds moved.';
  // a sentence the caller's own hook made for the reader (a wallet on the wrong network, no wallet connected) is theirs to say, not ours to replace
  if (e?.said && m.length <= 240 && /^[A-Z0-9][^{}<>[\]]*[.!?]$/.test(m) && !/0x[0-9a-f]{8,}|https?:/i.test(m)) return m;
  if (e?.lowFunds || /insufficient funds|exceeds the balance|insufficient balance|not enough funds/i.test(m)) return Number(asset) === 1 && kind !== 'lp' ? 'Not enough ETH for this deposit and its network fee. Nothing was sent.' : 'Not enough ETH to pay the network fee. Nothing was sent.';
  let known = ''; try { known = typeof cfg.revertText === 'function' ? cfg.revertText(e) || '' : ''; } catch {}
  if (known) return `${String(known).replace(/\s+$/, '')} Nothing was sent.`;
  if (kind === 'lp') { const refusal = lpRefusalText(e, m); if (refusal) return refusal; }
  if (/allowance|TRANSFER_FROM_FAILED|AllowanceExpired|InsufficientAllowance|transfer amount exceeds allowance/i.test(m)) return kind === 'lp' ? 'The zap is not allowed to take that much of your liquidity tokens, so nothing moved. Press again to give it exactly that much.' : 'Permit2 is not allowed to move enough of that coin from your account, so nothing moved. Press Deposit again to approve the amount.';
  if (/revert|out of gas|intrinsic gas|unpredictable_gas_limit|always failing/i.test(m)) return kind === 'lp' ? 'Ethereum refused this deposit when your wallet checked it, so nothing moved. Your liquidity tokens are still in your wallet. Press again.' : 'Ethereum refused this deposit when your wallet checked it, so nothing moved. The pool rate or the cap may have just changed. Press again for a fresh quote.';
  if (/failed to fetch|network|load failed|timed? ?out|timeout|rate.?limit|too many requests|\b[45]\d\d\b|rpc|archive|storage|estimate ?gas|gas required|econn|offline/i.test(m)) return 'Your wallet could not reach Ethereum to set up this deposit. Nothing was sent. Try again in a moment.';
  return 'Your wallet could not send the deposit. Nothing was sent. Try again.';
}
// After one of these the wallet may still send the deposit, or already has: the request timed out, the connection to the wallet dropped, or the node
// had the transaction already. LP deposits also retain the proof on unknown provider failures.
const MAY_HAVE_SENT = /timed? ?out|timeout|request expired|disconnect|connection (closed|lost|reset|interrupted|terminated)|socket|no response|failed to fetch|load failed|network ?(error|request failed)|failed to publish|publish payload|already known|not (yet )?(been )?mined|econn|offline/i;
function mayHaveSent(e, kind) {
  if (e?.ambiguous) return true;
  if (e?.said || e?.lowFunds || [4001, 5000, 'ACTION_REJECTED'].includes(e?.code)) return false;
  const m = String(e?.shortMessage || e?.message || e || '');
  if (kind === 'lp') {
    // A generic provider error can follow a broadcast. Drop only on a specific refusal.
    if (MAY_HAVE_SENT.test(m)) return true;
    // Providers also cancel operations and reject requests. Only accept a bare
    // cancellation phrase without a provider code, or an explicit user refusal.
    if (USER_REFUSED_LP.test(m)) return false;
    if (WALLET_CANCELLED.test(m)) {
      const walletReply = /^(?:request (?:was )?rejected|transaction (?:was )?(?:cancell?ed|declined)|cancell?ed in your wallet)\.?$/i;
      return e?.code != null || !walletReply.test(m.trim());
    }
    return !lpRefusalText(e, m) && !/insufficient funds|insufficient balance|execution reverted|intrinsic gas too low/i.test(m);
  }
  return MAY_HAVE_SENT.test(m) && !/user (rejected|denied|cancel)|rejected the request|denied transaction|insufficient funds|revert|allowance|gas required|estimate ?gas/i.test(m);
}
// What a deposit's failed send leaves behind. Its saved spend goes only when nothing left the wallet: the copy is what takes a sent deposit back.
function sendFailed(e, short, id, asset, kind = '') {
  if (mayHaveSent(e, kind)) throw said('Your wallet did not answer, so this page cannot tell whether the deposit was sent. Check your wallet\u2019s activity before you deposit again. If it was sent, it shows here once Ethereum has it.', { cause: e, unsure: true });
  pendingDrop(short, id);
  throw said(sendFailureText(e, asset, kind), { dropped: true, droppedId: id, cause: e });
}
// What was built (its refund address, its signature) is for the account connected at the press: another one must not pay for it.
function sameAccount(who) {
  let now = null; try { now = owner(); } catch { /* disconnected */ }
  if (now !== who) throw said('The connected account changed, so nothing was sent. Press Deposit again.');
}
// The refund address is the account that pays the deposit, never a fresh box: `force` takes a deposit's spend only from its refund address
// (TacitBlocksV2.force), and a box can send nothing, so a deposit refunded to one could never be forced into a block. The account is already public
// in the deposit's own transaction, so this shows nothing more.
function refundAddress() { return bytes(owner(), 20); }
function assertOpenForDeposits() {
  if (V2_ALPHA) throw said('Starfish alpha takes no new deposits. Use Starfish beta. Nothing was sent.');
}
// An exit paid to the chain contract or to a token it holds is credited to that address for good, so none of them is taken as a destination
// (the switched TAC included, before it has any code). Read from the chain, and checked before anything is proven.
async function assertPayable(to) {
  const c = configuredContracts(), dest = strip(to).toLowerCase();
  // a chain with no caps and a list of tokens (the Tide Pool) names its slots' tokens in the deployment: it has none of Starfish's TAC, DAI or wstETH getters
  const held = c.noCaps && Array.isArray(c.tokens) ? [...c.tokens, ...(c.deadEnds || [])].filter(Boolean)
    : await Promise.all(['TAC()', 'tacToken()', 'SWITCHED_TAC()', 'DAI()', 'WSTETH()'].map((sig) => readAddress(c.chain, strip(cfg.keccak(new TextEncoder().encode(sig))).slice(0, 8))));
  // Every other contract this page is set to (the zaps, the deposit boxes, the swap router, the verifiers) holds what it is paid for good too, and so does the code
  // every swap escrow runs (the router's BOX_IMPL). The swap router refuses, at the swap and at its refund alike, an intent that pays the boxes, the zap or
  // that code: a withdraw-as to one of them would leave its escrow with no way out.
  const own = Object.values(c).filter((v) => typeof v === 'string' && /^0x[0-9a-f]{40}$/i.test(v));
  const impl = c.calls && !c.noCaps ? await readAddress(c.calls, strip(cfg.keccak(new TextEncoder().encode('BOX_IMPL()'))).slice(0, 8)).catch(() => null) : null;
  if ([bytes(c.chain, 20), ...held, ...own, ...(impl ? [impl] : [])].some((a) => strip(a).toLowerCase() === dest)) throw said('That address is one of Starfish\'s own contracts or tokens: money paid to it can never be taken out. Nothing was sent.');
}
async function buildDeposit(wallet, asset, amount, kind = null, options = {}) {
  const [feeQuote, state, chain] = await Promise.all([leaderRead(readV2Fee()), leaderRead(readV2State()), chainPool(asset, 'deposit')]);
  const room = roomFor(feeQuote, state, asset, chain);
  let value = BigInt(amount);
  if (value <= 0n) throw new Error('Enter a positive amount.');
  if (value >= 1n << 64n) throw new Error('That amount is too large.');
  const terms = termsFor(asset, chain.pool, chain.shares), f = feeEntry(feeQuote, asset);
  const fee = BigInt(f.depositFee ?? terms.feeForTip(BigInt(f.tip ?? 0), false) ?? 0);
  // paying with ETH or a stablecoin, the amount asked for is what lands private: the fee is bought on top of it
  if (isStableKind(asset, kind) && options.payExact != null) {
    const key = STABLE_PAY.some((p) => p.key === options.payToken) ? options.payToken : null;
    if (!key || BigInt(options.payExact) <= 0n) throw said('Pick which stablecoin to pay with. Nothing was sent.');
    value = stableLandsFor(await stableOut(configuredContracts(), key, BigInt(options.payExact)));
    await checkStableRoom(key, amountBase(value));
    if (value <= 0n) throw said('That is too small to swap and deposit. Nothing was sent.');
  } else if (isSwapKind(asset, kind) || isStableKind(asset, kind) || options.landsExact) {
    // (with `landsExact` a plain deposit is sized the same way: the fee goes on top of the amount typed, which is what lands private)
    const want = value;
    value += terms.paidOut(fee);
    for (let k = 0; k < 8; k++) {
      const s = terms.bought(value, depositRoomBps(asset, chain)), got = s > fee ? terms.paidOut(s - fee) : 0n;
      if (got >= want) break;
      value += want - got + 1n;
    }
  }
  if (room && value > room.room) throw new Error(`That deposit is over the live ${tokenName(asset)} cap.`);
  // a deposit must buy more than its fee (the wallet refuses one that does not): said before anything is asked of the user
  const shares = terms.bought(value, depositRoomBps(asset, chain));
  if (shares <= fee) throw said(`The amount is too small for the ${assetValue(asset, terms.paidOut(fee))} ${tokenName(asset)} node fee.`);
  const feeUnits = checkFee(terms, asset, fee, value, options);
  // paying with ETH: priced before anything is proven, so the most it can cost is in what the user confirms
  let swapMax = null;
  if (isSwapKind(asset, kind)) swapMax = (await swapQuote(await initWallet(), Number(asset), value, BigInt(now() + 1800))).max;
  if (swapMax != null) swapMax = swapCeiling(swapMax);
  // paying with a stablecoin: same idea, sized in the pay token's own units instead of ETH
  let stableMax = null, payToken = null;
  if (isStableKind(asset, kind)) {
    payToken = STABLE_PAY.some((p) => p.key === options.payToken) ? options.payToken : null;
    if (!payToken) throw said('Pick which stablecoin to pay with. Nothing was sent.');
    stableMax = options.payExact != null ? BigInt(options.payExact) : await stableAmountIn(configuredContracts(), payToken, amountBase(value));
  }
  const note = swapMax != null ? swapNote(asset, swapMax, BigInt(amount))
    : stableMax != null && options.payExact != null ? stableExactNote(payToken, stableMax, STABLE_PAY.find((p) => p.key === payToken).decimals, terms.paidOut(shares - fee))
    : stableMax != null ? stableNote(payToken, stableMax, STABLE_PAY.find((p) => p.key === payToken).decimals, BigInt(amount))
    : options.landsExact ? `${formatValue(BigInt(amount))} ${tokenName(asset)} lands private: the fee is added on top.`
    : undefined;
  await checkHeld(Number(asset), kind, swapMax != null ? swapMax : stableMax != null ? stableMax : amountBase(value), payToken);
  // the same facts as rows a page can show: what lands private, what the user pays and in which coin, and the rest of the note on its own
  const sym = tokenName(asset), payP = payToken ? STABLE_PAY.find((p) => p.key === payToken) : null, few = Number(asset) === 2 || Number(asset) === 3 ? 2 : 6;
  const pay = swapMax != null ? `at most ${ethText(swapMax)} ETH (swapped to ${formatValue(value, few)} ${sym}), plus network gas`
    : stableMax != null ? `${options.payExact != null ? 'exactly' : 'up to'} ${(Number(stableMax) / 10 ** payP.decimals).toLocaleString('en-US', { maximumFractionDigits: 6 })} ${payP.symbol} (swapped to ${formatValue(value, few)} DAI), plus network gas`
    : `${formatValue(value, 6)} ${sym}, plus network gas`;
  const more = swapMax != null ? `The swap and the deposit are one transaction, and ETH it does not need comes back in it. If this deposit is never picked up, it is returned to you in ${sym}, not ETH, after 7 days.`
    : stableMax != null ? (options.payExact != null ? 'The swap and the deposit are one transaction. Any DAI the swap returns above the deposit comes back to your wallet.' : `The swap and the deposit are one transaction, and ${payP.symbol} it does not need comes back as DAI. If this deposit is never picked up, it is returned to you in DAI, not ${payP.symbol}, after 7 days.`)
    : '';
  // paid in the asset itself, the rows do not add up without saying what the rest is
  const over = swapMax == null && stableMax == null ? value - terms.paidOut(shares - fee) - BigInt(feeUnits) : 0n;
  const rest = over > 0n ? `What you pay is ${formatValue(over, 6)} ${sym} more than what lands and the fee: the pool\u2019s 0.1% withdrawal fee, paid ahead, and room in case the rate moves. The room that is not used comes back to your wallet when the block lands.` : '';
  await confirmSpend(options, { kind: 'deposit', asset: sym, amount: String(value), fee: String(feeUnits), note, lands: String(terms.paidOut(shares - fee)), pay, more: more || rest, places: few, exact: options.payExact == null });
  const refund = refundAddress();
  // (each attempt takes its own deposit nonce from the wallet's counter, which is fine: nothing has gone to Ethereum, and the body the transaction names is the last proof's)
  const { spent } = await proveFitting(() => wallet.deposit(terms, shares, value, fee, refund), options);
  return { feeQuote, state, terms, asset, value, fee, shares, refund, spent, kind, swapMax, stableMax, payToken };
}
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
// What the connected Ethereum wallet holds of what a deposit takes: ETH (a plain ETH deposit or one paid with ETH), the asset's token, or the stablecoin it is paid with.
async function publicHeld(asset, kind, payToken, who = owner()) {
  const c = configuredContracts();
  if (Number(asset) === 1 || isSwapKind(asset, kind) || kind === 'eth-wsteth') return { symbol: 'ETH', decimals: 18, have: BigInt(`0x${await readWordQuorum(MULTICALL3, `4d2301cc${addr(who)}`)}`) };
  const pay = payToken && STABLE_PAY.find((p) => p.key === payToken);
  const token = pay ? c[payToken] : `0x${(await readWordQuorum(c.chain, `${SEL.tokenOf}${assetWord(Number(asset))}`)).slice(24)}`;
  return { symbol: pay ? pay.symbol : tokenName(asset), decimals: pay ? pay.decimals : 18, have: BigInt(`0x${await readWordQuorum(token, `70a08231${addr(who)}`)}`) };
}
async function checkHeld(asset, kind, need, payToken) {
  let h; try { h = await publicHeld(asset, kind, payToken); } catch { return; }   // a read that fails is left to the wallet, which refuses what it cannot pay
  if (h.have >= BigInt(need)) return;
  const shown = (x) => formatValue(x * 10n ** 8n / 10n ** BigInt(h.decimals), 6);
  throw said(h.have === 0n ? `You have 0 ${h.symbol} in your Ethereum wallet. Nothing was sent.` : `That needs ${shown(BigInt(need))} ${h.symbol} and your Ethereum wallet has ${shown(h.have)}. Nothing was sent.`);
}
async function deposit(wallet, asset, amount, options = {}) {
  assertOpenForDeposits();
  options.onStage?.('sending', { asset, amount: String(amount), kind: 'deposit' });
  const who = owner();
  const built = await buildDeposit(wallet, Number(asset), BigInt(amount), Number(asset) === 4 || isSwapKind(asset, options.kind) || isStableKind(asset, options.kind) ? options.kind : null, options);
  saveCounters(wallet, wallet.shortAddress());
  const info = await initWallet();
  const c = configuredContracts(), body = built.spent.body();
  const base = amountBase(built.value);
  let data, value = 0n, to = built.kind === 'eth-wsteth' ? c.zap : built.asset === 1 ? c.chain : c.zap;
  if (isStableKind(built.asset, built.kind)) {
    const token = c[built.payToken];
    const zap = stableZapOf(c, built.payToken);
    if (!zap || !/^0x[0-9a-f]{40}$/i.test(String(token || ''))) throw said('Paying with a stablecoin is not available. Nothing was sent.');
    // the floor the zap must deliver in DAI is the deposit's own amount (what every other branch's calldata encodes via `spent.depositAmount()`,
    // not the pre-signature `built.value` estimate `base` above was sized from): re-derived here so the swap can never under-fund the deposit it feeds.
    const stableBase = amountBase(built.spent.depositAmount());
    // re-sized after the proof, same as the ETH case: the quote is asked for again, and nothing is sent that could pay more than what was confirmed
    const exact = options.payExact != null;
    const amountIn = exact ? BigInt(options.payExact) : await stableAmountIn(c, built.payToken, stableBase);
    if (exact && await stableOut(c, built.payToken, amountIn) < stableBase) throw said('The price moved while this was proving. Nothing was sent. Press Deposit again for a fresh quote.');
    if (amountIn > built.stableMax) throw said('The price moved while this was proving. Nothing was sent. Press Deposit again for a fresh quote.');
    await stableApprovePermit2(token, who, options, amountIn);
    const nonce = randomNonce(), deadline = BigInt(now() + 1800);
    options.onStage?.('sign', { amount: String(amountIn) });
    const sig = await signTypedData({
      types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], PermitTransferFrom: [{ name: 'permitted', type: 'TokenPermissions' }, { name: 'spender', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }], TokenPermissions: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }] },
      primaryType: 'PermitTransferFrom', domain: { name: 'Permit2', chainId: Number(cfg.chainId || 1), verifyingContract: PERMIT2 },
      message: { permitted: { token, amount: String(amountIn) }, spender: zap, nonce: String(nonce), deadline: String(deadline) },
    }, who);
    to = zap; data = stableSwapData(built.asset, built.spent, built.refund, token, amountIn, stableBase, nonce, deadline, sig);
  } else if (built.asset === 3 && !isSwapKind(built.asset, built.kind)) {
    ({ to, data } = await daiDeposit(built, tokenFor(info, 3), who, c, options));
  } else if (built.asset === 1 && built.kind !== 'wsteth') {
    data = chainDepositData(built.asset, built.spent, built.refund); value = base;
  } else if (isSwapKind(built.asset, built.kind)) {
    // the route is asked for again after the proof, and is not sent if it could cost more than what was confirmed
    const deadline = BigInt(now() + 1800), q = await swapQuote(info, built.asset, built.value, deadline);
    if (q.max > built.swapMax) throw said(`The ETH price moved while this was proving: it could now cost ${ethText(q.max)} ETH. Nothing was sent. Press again for a fresh quote.`);
    to = swapZapFor(c, built.asset); data = ethSwapData(built.asset, built.spent, built.refund, deadline, q.route); value = q.max;
  } else if (built.asset === 4 && built.kind === 'eth-wsteth') {
    const cost = readWord(await read(c.zap, `0x${SEL.wstethCost}${word(built.value)}`));
    // a few basis points over the cost, so Lido's daily rate update landing in between does not revert it: the zap returns what is over, as wstETH
    data = ethWstethData(built.asset, built.spent, built.refund); value = cost + cost * 5n / 10_000n + 1n;
  } else {
    const token = tokenFor(info, built.asset);
    if (!token) throw new Error(`The ${tokenName(built.asset)} token is not configured on this chain.`);
    const meta = await tokenMeta(token, tokenName(built.asset));
    const deadline = BigInt(now() + 1800), nonce = readWord(await read(token, `0x${SEL.nonces}${addr(who)}`));
    if ((built.asset === 2 || built.asset === 4) && built.kind !== 'permit2') {
      const sig = await signErc2612({ token, name: meta.name || tokenName(built.asset), owner: who, spender: c.zap, value: base, nonce, deadline });
      data = permitData(built.asset, built.spent, built.refund, deadline, sig);
    } else {
      // Permit2's signature-transfer nonces are unordered, each good once (the allowance nonce is another counter): a random one
      const permitNonce = randomNonce();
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
  const posted = await announce(built.spent, { ...quiet, short, pending: { asset: Number(asset), amount: String(amount), lands: String(built.terms.paidOut(built.shares - built.fee)), kind: 'deposit', reclaim: { asset: assetWord(built.asset), shares: String(spent_shares(built.spent)), amount: String(built.spent.depositAmount()), body: hex(body), refund: hex(built.refund) } } }, false);
  options.onStage?.('wallet', { ...posted.pending });
  let txHash;
  try { sameAccount(who); txHash = await sendTx({ to, data, value, label: `Shield ${tokenName(built.asset)} into Starfish` }); }
  // a refused prompt, a failed check or a revert: nothing went out, the spend's record goes at once so it is never posted again, and the page gets
  // plain words, never the wallet's raw text
  catch (e) { sendFailed(e, short, posted.pending.id, built.kind === 'eth-swap' ? 1 : built.asset); }
  // the wallet has sent it: the page stops asking for a confirmation and says it is out, while Ethereum runs it
  options.onStage?.('sent', { ...posted.pending, txHash: sentHash(txHash) });
  pendingPut(short, { id: posted.pending.id, txHash: sentHash(txHash) });
  addRow(activityStore(), short, { id: posted.pending.id, kind: 'deposit', asset: built.asset, units: String(built.terms.paidOut(built.shares - built.fee)), at: Date.now(), txHash: sentHash(txHash), marks: marksOf(built.spent.payload()) });
  // the deposit counts as accepted only once Ethereum has run its transaction: one that reverted moved nothing, and says so
  if (await txOutcome(sentHash(txHash)) === 'reverted') {
    pendingDrop(short, posted.pending.id);
    try { dropRow(activityStore(), short, posted.pending.id); } catch { /* the row stays, the scan shows no deposit */ }
    throw said('Ethereum ran the deposit transaction and refused it, so nothing moved (only its network fee was paid). Try again with a fresh quote.', { dropped: true, droppedId: posted.pending.id, reverted: true });
  }
  options.onStage?.('accepted', { ...posted.pending, receipt: posted, txHash });
  const receipt = await waitReceipt(posted.pending, { ...options, short });
  return { ...posted, receipt, txHash, body: hex(body), refund: hex(built.refund), value: built.value, proof: built.spent };
}
// ───────────── Tide Pool: a deposit paid from ETH or from the pair's other token, through the slot's LP zap ─────────────
// The slot's token is an LP share, so one zap call swaps, adds liquidity, wraps and deposits (contracts/starfish/src/LpZap.sol, PrecisionLpZap.sol). `units` is the deposit's
// amount: the page sets it from the zap's own quote less a tight bound, so the call reverts, costing only gas, unless what is paid buys at least that much LP.
// The refund address is the connected account (never a box, as every deposit here), and is refused when it is a place a payout is lost.
const zapSel = (sig) => strip(cfg.keccak(new TextEncoder().encode(sig))).slice(0, 8);
const ZAP_TUPLE = '(bytes32,uint256,uint256,bytes32,address)';
const lcAddr = (a) => `0x${strip(a).toLowerCase().padStart(40, '0')}`;
/// The calldata of each zap-in path for a built deposit. `pay`: { kind: 'eth' } (the amount is the call's value), { kind: 'token', amount, via: 'allowance' } or
/// { kind: 'token', amount, via: 'permit2', nonce, deadline, signature }.
function zapInData(asset, spent, refund, pay) {
  const d = depositTuple(asset, spent, refund);
  if (pay.kind === 'eth') return `0x${zapSel(`zapInEth(${ZAP_TUPLE})`)}${d}`;
  if (pay.via === 'permit2') return `0x${zapSel(`zapInTokenPermit2(${ZAP_TUPLE},uint256,uint256,uint256,bytes)`)}${d}${word(pay.amount)}${word(pay.nonce)}${word(pay.deadline)}${word(288)}${dynamicBytes(strip(pay.signature))}`;
  return `0x${zapSel(`zapInToken(${ZAP_TUPLE},uint256)`)}${d}${word(pay.amount)}`;
}
// Lets `spender` move exactly `needed` of `token` from `who` (never more), waited for on Ethereum. Permit2 is the usual spender: one approval of it serves every Permit2 signature after.
async function approveExact(token, who, spender, needed, options) {
  needed = BigInt(needed);
  if (await daiAllowance(token, who, spender).catch(() => 0n) >= needed) return;
  options.onStage?.('approve', { step: 'wallet', amount: String(needed), spender, token });
  let hash;
  try { hash = sentHash(await sendTx({ to: token, data: staticCall(SEL.approve, [addr(spender), word(needed)]), value: 0n, label: 'Approve this amount' })); }
  catch (e) { const text = sendFailureText(e, 1); throw said(/cancelled/.test(text) ? 'You cancelled the approval in your wallet. Nothing was sent.' : 'Your wallet could not send the approval. Nothing was deposited.', { cause: e }); }
  options.onStage?.('approve', { step: 'mining', txHash: hash });
  for (const until = Date.now() + DAI_APPROVAL_WAIT_MS; ; await pause(Number(cfg.pollMs ?? 3000))) {
    if (await daiAllowance(token, who, spender).catch(() => 0n) >= needed) return;
    const status = hash && cfg.txStatus ? await Promise.resolve(cfg.txStatus(hash)).catch(() => null) : null;
    if (status === 'reverted') throw said('The approval failed on Ethereum, so nothing was deposited. Press again to try once more.');
    if (Date.now() >= until) throw said('The approval has not confirmed yet, so nothing was deposited. Once it confirms, press again.');
  }
}
// ───────────── Tide Pool: a deposit of liquidity tokens the holder already has, through the slot's LpDepositZap ─────────────
// No swap, no price and nothing to sandwich: a deposit of `units` takes exactly `units * LP_PER_UNIT` of the slot's LP token from its caller (contracts/starfish/src/LpDepositZap.sol), paid by
// the token's own EIP-2612 permit, by a Permit2 signature or by an allowance. The wallet reads LP_PER_UNIT from the zap and signs and approves for that amount and no other.
const PERMIT_TYPEHASH = '6e71edae12b1b97f4d1f60370fef10105fa2faae0126114a169c64845d6126c9';   // keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)")
const EIP712_DOMAIN = 'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)';
const hashText = (text) => strip(cfg.keccak(new TextEncoder().encode(text)));
/// The domain separator a token with this name and version computes: keccak(typehash, keccak(name), keccak(version), chainId, token). A permit is checked against it.
function domainSeparatorOf({ name, version = '1', chainId, token }) {
  return strip(cfg.keccak(bytes(`${hashText(EIP712_DOMAIN)}${hashText(name)}${hashText(version)}${word(chainId)}${addr(token)}`)));
}
/// The typed data of an EIP-2612 permit that lets `spender` take `value` of `token` from `owner` (once, by `nonce`, until `deadline`).
function permitTyped({ name, version = '1', chainId, token, owner: who, spender, value, nonce, deadline }) {
  return {
    types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
    primaryType: 'Permit', domain: { name, version, chainId: Number(chainId), verifyingContract: token },
    message: { owner: who, spender, value: String(value), nonce: String(nonce), deadline: String(deadline) },
  };
}
function permit2Typed({ token, amount, spender, nonce, deadline }) {
  return {
    types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], PermitTransferFrom: [{ name: 'permitted', type: 'TokenPermissions' }, { name: 'spender', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }], TokenPermissions: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }] },
    primaryType: 'PermitTransferFrom', domain: { name: 'Permit2', chainId: Number(cfg.chainId || 1), verifyingContract: PERMIT2 },
    message: { permitted: { token, amount: String(amount) }, spender, nonce: String(nonce), deadline: String(deadline) },
  };
}
/// The calldata of each way to pay a deposit of LP: `via` 'held' (the zap's allowance already covers it), 'allowance' (the same, once approved), 'permit' { deadline, signature }, 'permit2' { nonce, deadline, signature }.
function lpDepositData(asset, spent, refund, pay) {
  const d = depositTuple(asset, spent, refund);
  if (pay.via === 'permit') { const s = splitSig(pay.signature); return `0x${zapSel(`depositLpPermit(${ZAP_TUPLE},uint256,uint8,bytes32,bytes32)`)}${d}${word(pay.deadline)}${word(s.v)}${wordBytes(s.r)}${wordBytes(s.s)}`; }
  if (pay.via === 'permit2') return `0x${zapSel(`depositLpPermit2(${ZAP_TUPLE},uint256,uint256,bytes)`)}${d}${word(pay.nonce)}${word(pay.deadline)}${word(256)}${dynamicBytes(strip(pay.signature))}`;
  return `0x${zapSel(`depositLp(${ZAP_TUPLE})`)}${d}`;
}
/// Whether a signature of this token's permit would be taken: it names the standard Permit typehash, and the domain separator it names is the one computed here from its name
/// (version "1", this chain, the token). → { name } or null. A token that fails either is paid another way, never by a permit that would fail on Ethereum.
async function tokenPermits(token) {
  try {
    const [typehash, meta] = await Promise.all([read(token, `0x${zapSel('PERMIT_TYPEHASH()')}`).catch(() => null), tokenMeta(token, null)]);
    if (!meta.name || !meta.domain) return null;
    if (typehash == null) {
      // a token that keeps its typehash private (OpenZeppelin's ERC20Permit from v5 on, BOLD among them) says what it signs over with EIP-5267's eip712Domain(): taken only
      // when that names exactly the four fields, its own name, version "1", this chain and itself, with no salt or extensions. A token that names its typehash must name the standard one.
      if (!eip712DomainIs(await read(token, `0x${zapSel('eip712Domain()')}`), { name: meta.name, chainId: cfg.chainId || 1, token })) return null;
    } else if (strip(typehash).slice(-64).toLowerCase() !== PERMIT_TYPEHASH) return null;
    return domainSeparatorOf({ name: meta.name, chainId: cfg.chainId || 1, token }) === strip(meta.domain).toLowerCase() ? { name: meta.name } : null;
  } catch { return null; }
}
/// Whether an eip712Domain() answer (fields, name, version, chainId, verifyingContract, salt, extensions) is exactly { name, version "1", chainId, token } and nothing else.
function eip712DomainIs(data, { name, chainId, token }) {
  const s = strip(data), w = (i) => BigInt(`0x${s.slice(i * 64, i * 64 + 64) || '0'}`);
  const str = (i) => { const off = Number(w(i)) * 2, len = Number(BigInt(`0x${s.slice(off, off + 64) || '0'}`)); return new TextDecoder().decode(bytes(`0x${s.slice(off + 64, off + 64 + len * 2)}`)); };
  const extensions = Number(BigInt(`0x${s.slice(Number(w(6)) * 2, Number(w(6)) * 2 + 64) || '0'}`));
  return s.length >= 64 * 7 && s.slice(0, 2) === '0f' && /^0+$/.test(s.slice(2, 64)) && str(1) === name && str(2) === '1' && w(3) === BigInt(chainId)
    && w(4) === BigInt(token) && w(5) === 0n && extensions === 0;
}
/// How the zap is paid in LP, from what Ethereum says now, in this order: 'held' (its allowance already covers it: nothing to sign), 'permit' (the token's own signature: no approval
/// transaction), 'permit2' (Permit2 already has the allowance: a signature only), else 'allowance' (one exact approval of the zap).
async function lpVia(token, zap, who, need, permit) {
  if (await daiAllowance(token, who, zap).catch(() => 0n) >= need) return 'held';
  if (permit) return 'permit';
  if (await daiAllowance(token, who, PERMIT2).catch(() => 0n) >= need) return 'permit2';
  return 'allowance';
}
async function lpAuthorize({ asset, spent, refund, token, zap, who, payAmount, via, permit, options }) {
  if (via === 'held') return lpDepositData(asset, spent, refund, { via });
  if (via === 'allowance') { await approveExact(token, who, zap, payAmount, options); return lpDepositData(asset, spent, refund, { via }); }
  const deadline = BigInt(now() + 1800);
  if (via === 'permit') {
    const nonce = readWord(await read(token, `0x${SEL.nonces}${addr(who)}`));
    options.onStage?.('sign', { amount: String(payAmount), via, spender: zap, token });
    const signature = await signTypedData(permitTyped({ name: permit.name, chainId: cfg.chainId || 1, token, owner: who, spender: zap, value: payAmount, nonce, deadline }), who);
    return lpDepositData(asset, spent, refund, { via, deadline, signature });
  }
  await approveExact(token, who, PERMIT2, payAmount, options);
  const nonce = randomNonce();   // Permit2's signature-transfer nonces are unordered, each good once
  options.onStage?.('sign', { amount: String(payAmount), via, spender: zap, token });
  const signature = await signTypedData(permit2Typed({ token, amount: payAmount, spender: zap, nonce, deadline }), who);
  return lpDepositData(asset, spent, refund, { via, nonce, deadline, signature });
}
async function zapDeposit(wallet, asset, units, options = {}) {
  assertOpenForDeposits();
  const c = configuredContracts(), pay = options.pay || {}, lp = pay.kind === 'lp';
  const zap = lp ? c.lpZaps?.[Number(asset)] : c.zaps?.[Number(asset)];
  if (!/^0x[0-9a-f]{40}$/i.test(String(zap || ''))) throw said(lp ? 'This slot takes no liquidity tokens here. Nothing was sent.' : 'This slot has no zap here. Nothing was sent.');
  if (pay.kind !== 'eth' && pay.kind !== 'token' && !lp) throw said('Pick ETH or the token to pay with. Nothing was sent.');
  const payAmount = BigInt(pay.amount || 0);
  if (payAmount <= 0n) throw said('Enter an amount to pay. Nothing was sent.');
  const token = lp ? c.lpTokens?.[Number(asset)] : pay.kind === 'token' ? c.payTokens?.[Number(asset)] : null;
  if ((lp || pay.kind === 'token') && !/^0x[0-9a-f]{40}$/i.test(String(token || ''))) throw said(lp ? 'That liquidity token is not set for this slot. Nothing was sent.' : 'That token is not set for this slot. Nothing was sent.');
  const who = owner(), refund = refundAddress();
  if ([zap, c.chain, token, ...(c.deadEnds || [])].filter(Boolean).some((a) => lcAddr(a) === lcAddr(refund)) || /^0x0{40}$/.test(lcAddr(refund))) throw said(lp ? 'This account cannot receive a refund from the pool, so the deposit was not started. Use another account. Nothing was sent.' : 'The connected account cannot take the change from this deposit. Nothing was sent.');
  let value = BigInt(units);
  if (value <= 0n) throw said(lp ? 'That is less than one unit of the pool. Nothing was sent.' : 'What you pay buys too little to deposit. Nothing was sent.');
  if (value >= 1n << 64n) throw said('That amount is too large. Nothing was sent.');
  const [feeQuote, state, chain] = await Promise.all([leaderRead(readV2Fee()), leaderRead(readV2State()), chainPool(asset, 'deposit')]);
  void state;
  const terms = termsFor(asset, chain.pool, chain.shares), f = feeEntry(feeQuote, asset);
  const fee = BigInt(f.depositFee ?? terms.feeForTip(BigInt(f.tip ?? 0), false) ?? 0);
  const shares = terms.bought(value, depositRoomBps(asset, chain));
  if (shares <= fee) throw said(`The amount is too small for the ${assetValue(asset, terms.paidOut(fee))} ${tokenName(asset)} node fee. Nothing was sent.`);
  const feeUnits = checkFee(terms, asset, fee, value, options);
  let via = null, permit = null;
  if (lp) {
    // the zap takes exactly `units * LP_PER_UNIT`: what is signed or approved is that, read from the zap itself, and never an amount the page names alone
    const per = readWord(await read(zap, `0x${zapSel('LP_PER_UNIT()')}`));
    if (per <= 0n || payAmount !== value * per) throw said('What you pay does not match what this slot takes for that deposit. Nothing was sent.');
    if (readWord(await read(token, `0x${SEL.balanceOf}${addr(who)}`)) < payAmount) throw said('Your Ethereum wallet holds less of that liquidity token than this. Nothing was sent.');
    permit = await tokenPermits(token);
    via = pay.via && pay.via !== 'auto' ? pay.via : await lpVia(token, zap, who, payAmount, permit);
    if (!['held', 'allowance', 'permit', 'permit2'].includes(via) || (via === 'permit' && !permit)) throw said('That liquidity token cannot be paid that way. Nothing was sent.');
  } else if (pay.kind === 'eth') {
    const have = readWord(await readWordQuorum(MULTICALL3, `4d2301cc${addr(who)}`).catch(() => '0'.repeat(64)));
    if (have && have < payAmount) throw said('Your Ethereum wallet has less ETH than this. Nothing was sent.');
  } else {
    const got = await read(token, `0x${SEL.balanceOf}${addr(who)}`).catch(() => null);
    if (got == null) throw said('Your Ethereum wallet\u2019s balance could not be read just now. Nothing was sent. Try again in a moment.');
    const have = readWord(got);
    if (have < payAmount) throw said('Your Ethereum wallet holds less of that token than this. Nothing was sent.');
  }
  await confirmSpend(options, { kind: 'deposit', asset: tokenName(asset), amount: String(value), fee: String(feeUnits), note: options.note, lands: String(terms.paidOut(shares - fee)), pay: options.payText, more: options.more, places: 6, exact: false, ...(lp ? { via, payAmount: String(payAmount), spender: zap, token } : {}) });
  options.onStage?.('sending', { asset, amount: String(value), kind: 'deposit' });
  const { spent } = await proveFitting(() => wallet.deposit(terms, shares, value, fee, refund), options);
  saveCounters(wallet, wallet.shortAddress());
  const body = spent.body();
  if (lp && BigInt(spent.depositAmount()) !== value) throw said('The proof does not match what you pay. Nothing was sent.');
  let data, ethValue = 0n;
  if (pay.kind === 'eth') { data = zapInData(asset, spent, refund, pay); ethValue = payAmount; }
  else if (lp) data = await lpAuthorize({ asset, spent, refund, token, zap, who, payAmount, via, permit, options });
  else if (pay.via === 'allowance') {
    await approveExact(token, who, zap, payAmount, options);
    data = zapInData(asset, spent, refund, { ...pay, amount: payAmount });
  } else {
    await approveExact(token, who, PERMIT2, payAmount, options);
    const nonce = randomNonce(), deadline = BigInt(now() + 1800);
    options.onStage?.('sign', { amount: String(payAmount) });
    const signature = await signTypedData({
      types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], PermitTransferFrom: [{ name: 'permitted', type: 'TokenPermissions' }, { name: 'spender', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }], TokenPermissions: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }] },
      primaryType: 'PermitTransferFrom', domain: { name: 'Permit2', chainId: Number(cfg.chainId || 1), verifyingContract: PERMIT2 },
      message: { permitted: { token, amount: String(payAmount) }, spender: zap, nonce: String(nonce), deadline: String(deadline) },
    }, who);
    data = zapInData(asset, spent, refund, { kind: 'token', via: 'permit2', amount: payAmount, nonce, deadline, signature });
  }
  const short = wallet.shortAddress();
  const quiet = { ...options, onStage: (stage, info) => { if (stage !== 'accepted') options.onStage?.(stage, info); } };
  const posted = await announce(spent, { ...quiet, short, pending: { asset: Number(asset), amount: String(value), lands: String(terms.paidOut(shares - fee)), kind: 'deposit', reclaim: { asset: assetWord(asset), shares: String(spent_shares(spent)), amount: String(spent.depositAmount()), body: hex(body), refund: hex(refund) } } }, false);
  options.onStage?.('wallet', { ...posted.pending });
  let txHash;
  try { sameAccount(who); txHash = await sendTx({ to: zap, data, value: ethValue, label: lp ? 'Deposit your liquidity tokens into the Tide Pool' : `Join the Tide Pool with ${pay.kind === 'eth' ? 'ETH' : 'your token'}` }); }
  catch (e) { sendFailed(e, short, posted.pending.id, 1, lp ? 'lp' : ''); }
  options.onStage?.('sent', { ...posted.pending, txHash: sentHash(txHash) });
  pendingPut(short, { id: posted.pending.id, txHash: sentHash(txHash) });
  addRow(activityStore(), short, { id: posted.pending.id, kind: 'deposit', asset: Number(asset), units: String(terms.paidOut(shares - fee)), at: Date.now(), txHash: sentHash(txHash), marks: marksOf(spent.payload()) });
  if (await txOutcome(sentHash(txHash)) === 'reverted') {
    pendingDrop(short, posted.pending.id);
    try { dropRow(activityStore(), short, posted.pending.id); } catch { /* the row stays, the scan shows no deposit */ }
    throw said(lp ? 'Ethereum ran the deposit and refused it, so nothing moved (only its network fee was paid). Your liquidity tokens are still in your wallet. Try again.' : 'Ethereum ran the deposit and refused it, so nothing moved (only its network fee was paid). The price may have moved past your limit: try again for a fresh quote.', { dropped: true, droppedId: posted.pending.id, reverted: true });
  }
  options.onStage?.('accepted', { ...posted.pending, receipt: posted, txHash });
  const receipt = await waitReceipt(posted.pending, { ...options, short });
  return { ...posted, receipt, txHash, body: hex(body), refund: hex(refund), value, proof: spent };
}
// the route and the node carry a path's `:` as it is (an encoded %3A is not a carried path)
const pathPart = (x) => encodeURIComponent(x).replace(/%3A/gi, ':');
// A .wei, .gwei or .eth name is paid at the Starfish address its owner put on it (the name's `tacit2` text record), or else at the one the
// address the name points to has registered. Every read needs two endpoints to give the same answer, and the whole address is checked against
// the short one. .wei names live in WNS, .gwei names in GNS (a fork of it, the same calls), .eth names in ENS (through the name's resolver).
const WNS = '0x0000000000696760E15f265e828DB644A0c242EB', GNS = '0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6', ENS = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e';
const WEI_NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(wei|gwei|eth)$/;
function weiNode(name) {
  let node = new Uint8Array(32);
  for (const label of name.split('.').reverse()) node = bytes(cfg.keccak(concat(node, bytes(cfg.keccak(new TextEncoder().encode(label))))));
  return strip(hex(node));
}
async function agreed(to, data) {
  const seen = (await cfg.readEach(to, data)).filter((x) => typeof x === 'string' && /^0x[0-9a-f]*$/i.test(x)).map((x) => x.toLowerCase());
  // the answer most endpoints gave, when quorumNeeded() gave it and more than gave any other (a name decides where money goes: two endpoints that agree on one
  // answer are not taken over three that agree on another, wherever they stand in the list)
  const count = new Map(); for (const x of seen) count.set(x, (count.get(x) || 0) + 1);
  const ranked = [...count.entries()].sort((a, b) => b[1] - a[1]);
  const hit = ranked[0] && ranked[0][1] >= quorumNeeded() && !(ranked[1] && ranked[1][1] >= ranked[0][1]) ? ranked[0][0] : null;
  if (!seen.length && namesBox(data)) throw Object.assign(new Error(NOT_CHECKED), { routeDown: true });
  if (!hit) throw new Error(quorumNeeded() === 1 ? 'The name could not be read from your Ethereum endpoint. Try again in a moment.' : 'The name could not be checked on two Ethereum endpoints. Try again in a moment.');
  return hit;
}
// Where a name is read: its node, its registry (an .eth name's is its ENS resolver), and the selector that reads the address it points to.
async function nameAt(name) {
  const node = markPayee(weiNode(name));
  // text(bytes32,string) and resolve/addr: WNS and GNS answer the same selectors as an ENS resolver does for text
  if (!/\.eth$/.test(name)) return { node, reg: /\.gwei$/.test(name) ? GNS : WNS, ownerSel: '4f896d4f' };
  const reg = `0x${strip(await agreed(ENS, `0x0178b8bf${node}`)).slice(-40)}`;
  if (/^0x0{40}$/.test(reg)) throw new Error(`${name} has no resolver on ENS.`);
  return { node, reg, ownerSel: '3b3b57de' };
}
// The Ethereum address a name points to, as two endpoints say it: what a withdrawal to a name pays. It is shown in full before anything is sent.
async function resolveNameAddress(raw) {
  const name = String(raw || '').trim().toLowerCase();
  if (!WEI_NAME.test(name)) throw said('Enter an Ethereum (0x) address, or a .wei, .gwei or .eth name. Nothing was sent.');
  const { node, reg, ownerSel } = await nameAt(name);
  const out = strip(await agreed(reg, `0x${ownerSel}${node}`));
  if (out.length < 64 || /^0{40}$/.test(out.slice(24, 64))) throw said(`${name} does not point to an Ethereum address. Nothing was sent.`);
  return checksumAddress(markPayee(`0x${out.slice(24, 64)}`));
}
async function resolveWeiName(name) {
  const { node, reg, ownerSel } = await nameAt(name);
  const key = new TextEncoder().encode('tacit2');
  const data = `0x59d1d43c${node}${word(64)}${word(key.length)}${strip(hex(key)).padEnd(64, '0')}`;
  const out = strip(await agreed(reg, data));
  let text = '';
  if (out.length >= 128) {
    const len = Number(BigInt(`0x${out.slice(64, 128)}`));
    if (len > 0 && len <= 8192 && out.length >= 128 + len * 2) text = new TextDecoder().decode(bytes(`0x${out.slice(128, 128 + len * 2)}`)).trim();
  }
  let short = /^tacit2:[0-9a-f]{64}$/i.test(text) ? text.toLowerCase() : '';
  if (!short) {
    const owner = markPayee(`0x${strip(await agreed(reg, `0x${ownerSel}${node}`)).slice(-40)}`);
    const c = configuredContracts();
    if (c.registry && !/^0x0{40}$/.test(owner)) {
      const hash = (await readWordQuorum(c.registry, `${SEL.registryMeta}${addr(owner)}${word(V2_REGISTRY_SCHEME)}`).catch(() => '')).slice(-64);
      if (hash && !/^0+$/.test(hash)) short = `tacit2:${hash}`;
    }
  }
  if (!short) throw new Error(`${name} has not added a Starfish address yet.`);
  const got = await wholeAddressAt(short, name);
  if (!got?.address || !shortAddressMatches(short, got.address)) throw new Error(`The Starfish address on ${name} could not be checked.`);
  return got.address;
}
// The whole address behind a short one, from the leader's address book. `who` is how the reader named the payee.
async function wholeAddressAt(short, who) {
  try { return await v2Fetch(`/address/${pathPart(short)}`); } catch (e) {
    if (e?.status !== 404) throw e;
    if (/no address with that hash/i.test(String(e.nodeReason || ''))) throw said(`Starfish does not have the full address for ${who} yet. Ask them to publish it again, or paste their whole tacit2: address. Nothing was sent.`);
    throw said('Starfish is not answering right now. Try again in a minute. Nothing was sent.');
  }
}
async function resolveRecipient(raw) {
  const s = String(raw || '').trim();
  if (WEI_NAME.test(s.toLowerCase())) return resolveWeiName(s.toLowerCase());
  if (/^tacit2:/i.test(s) && s.length <= 72) {
    const got = await wholeAddressAt(s, 'this short address');
    if (!got?.address || !shortAddressMatches(s, got.address)) throw new Error('That short Starfish address did not match the whole address returned by the node.');
    return got.address;
  }
  if (/^tacit2:/i.test(s)) return s;
  if (/^tacit1/i.test(s)) {
    if (typeof cfg.resolveTacit1 !== 'function') throw new Error('This page cannot resolve tacit1 recipients yet.');
    const registrant = markPayee(await cfg.resolveTacit1(s));
    const c = configuredContracts();
    const hash = (await readWordQuorum(c.registry, `${SEL.registryMeta}${addr(registrant)}${word(V2_REGISTRY_SCHEME)}`)).slice(-64);
    if (!hash || /^0+$/.test(hash)) throw new Error('That tacit1 address has not registered a Starfish address.');
    const short = `tacit2:${hash}`;
    const got = await wholeAddressAt(short, 'this recipient');
    if (!got?.address || !shortAddressMatches(short, got.address)) throw new Error('The registered Starfish address did not match its short address.');
    return got.address;
  }
  if (/^0x[0-9a-f]{40}$/i.test(s)) { markPayee(s); return null; }
  throw new Error('Enter a tacit2: address or a .wei, .gwei or .eth name.');
}
// a spend a leader holds blocks the next one; one marked landed, refused, or never accepted does not (it is kept only for "Force this spend")
// (one posted to Ethereum is out too, whatever a leader said of it, until a block takes it: a day is well past that)
const postedOut = (x) => (!!x.forcedTx || x.forcedIn != null || !!x.forcedLost) && x.forcedOutcome !== 'reverted' && x.status !== 'landed' && Date.now() - Number(x.forcedAt || 0) < 86_400_000;
const landingStill = (x) => x.kind === 'send' && (!['landed', 'refused', 'unsent'].includes(x.status) || postedOut(x));
const LANDING_STILL = 'An earlier spend is still landing. It is locked in this wallet until the block arrives.';
const POST_FIRST = 'Your wallet never answered about the last spend you posted to Ethereum, so it may be on its way. Nothing was sent this time, so that it is not paid twice. Check your wallet\u2019s activity, and try again in half an hour.';
const ANSWER_FIRST = 'Your last send has had no answer from the leader yet, so it may already be on its way. Nothing was sent this time, so that it is not paid twice: try again in a few minutes.';
// (the way on when no leader is there to answer: that same send posted to Ethereum is the one that counts, and the next can go once it has landed)
const SETTLE_FIRST = 'Your last send has had no answer from the leader, so it may already be on its way. Nothing was sent this time, so that it is not paid twice. To settle it without a leader, open your Starfish wallet and press \u201cSend it yourself\u201d on that send.';
/// Throws while an earlier spend of this wallet may still land. (`direct`: the caller sees to the unanswered ones itself.)
async function clearToSpend(wallet, { direct = false, tail = '' } = {}) {
  const rows = () => pendingRead(wallet.shortAddress());
  if (rows().some((x) => noAnswer(x) || x.forcedLost)) await reconcilePending(wallet).catch(() => {});   // the leader, or the contract's queue, may be able to say by now
  const out = rows().filter(landingStill);
  if (out.some((x) => !x.forcedLost || !['refused', 'unsent'].includes(x.status))) throw new Error(LANDING_STILL + tail);
  if (out.length && !direct) throw said(POST_FIRST);
  if (!direct && rows().some(noAnswer)) throw said(ANSWER_FIRST);
}
async function send(wallet, asset, amount, recipient, options = {}) {
  await scanWallet(wallet);
  // a spend a leader holds blocks the next one; one marked landed, refused, or never accepted does not (it is kept only for "Force this spend")
  await clearToSpend(wallet, { direct: !!options.direct });
  options.onStage?.('sending', { asset, amount: String(amount), recipient, kind: 'send' });
  // a direct post needs a chain that takes forced entries: not the alpha, and not a frozen one (checked before anything is proven)
  if (options.direct) {
    if (onAlpha('chain')) throw said('This chain takes no direct post from here. Nothing was sent.');
    if (await chainFrozen()) throw said('The chain is frozen, so no spend can be posted to it. Nothing was sent.');
  }
  let raw = String(recipient || '').trim();
  // on a withdrawal a name stands for the Ethereum address it points to (on a send it stands for the Starfish address on it)
  const named = options.ethereum && WEI_NAME.test(raw.toLowerCase()) ? raw.toLowerCase() : null;
  if (named) raw = await resolveNameAddress(named);
  // "Skip leaders" for the payment no leader answered for, or whose post the wallet app never answered for, posts that very spend, never a second one beside it
  const lost = options.direct ? pendingRead(wallet.shortAddress()).filter((x) => (noAnswer(x) && !x.forcedTx && x.forcedIn == null) || (x.forcedLost && postedOut(x))) : [];
  if (lost.length) {
    const to = (v) => (/^0x[0-9a-f]{40}$/i.test(v) ? v.toLowerCase() : v);
    const same = lost.find((x) => Number(x.asset) === Number(asset) && String(x.amount) === String(amount) && to(x.recipient) === to(raw));
    if (!same) throw said(lost.some((x) => x.forcedLost) ? POST_FIRST : SETTLE_FIRST);
    return { direct: true, id: same.id, payload: same.payload, acceptedAt: Date.now(), receipt: null, pending: { asset: Number(asset), amount: String(amount), recipient: raw, kind: 'send', id: same.id, status: 'unsent' } };
  }
  const resolved = await resolveRecipient(raw), { terms } = await poolTerms(wallet, Number(asset));
  const feeQuote = await readV2Fee().catch(() => null), f = feeEntry(feeQuote, Number(asset));   // no leader answering: the chain's least fee, and the spend is kept for "Force this spend"
  const fee = BigInt(f.fee ?? terms.leastFee());
  const value = BigInt(amount);
  if (value <= 0n || value >= 1n << 64n) throw new Error('Enter an amount between zero and the largest this wallet can send.');
  // An exact exit (`exitShares`, `exitPaid`: the SPX page's key-recoverable exit box, whose payout names the exit's own plan): the page fixed the shares and what they
  // pay out. At the rate the spend is built on they must pay out exactly that, or nothing is sent (the page plans again on `rateMoved`).
  const exact = options.exitShares != null;
  const shares = exact ? BigInt(options.exitShares) : terms.bought(value, 0n);
  if (exact) {
    if (!/^0x[0-9a-f]{40}$/i.test(String(recipient || '').trim())) throw said('An exact exit goes to an Ethereum address. Nothing was sent.');
    if (shares <= 0n || shares >= 1n << 64n || BigInt(terms.paidOut(shares)) !== BigInt(options.exitPaid ?? -1)) throw said('The pool\u2019s rate moved since this exit was planned. Plan it again. Nothing was sent.', { rateMoved: true });
  }
  const held = BigInt(wallet.balance(Number(asset)));
  if (held === 0n) throw said(`You have 0 ${tokenName(asset)} privately. Nothing was sent.`);
  if (shares + fee > held) throw said(`That is more than your private ${tokenName(asset)} with the fee. You have ${assetValue(asset, terms.paidOut(held), 6)}. Nothing was sent.`);
  const feeUnits = checkFee(terms, asset, fee, value, options);
  const typed = /^0x[0-9a-f]{40}$/i.test(raw);
  if (typed) { checkTypedAddress(raw); await assertPayable(raw); }
  // paying your own private address moves nothing out: the confirmation says so (a name can point to it without looking like it)
  const self = !typed && shortAddressMatches(wallet.shortAddress(), resolved || raw);
  await confirmSpend(options, {
    kind: 'send', asset: tokenName(asset), amount: String(value), fee: String(feeUnits),
    recipient: typed ? checksumAddress(raw) : raw.length > 80 ? `${raw.slice(0, 24)}…${raw.slice(-12)} (${raw.length} characters)` : raw,
    exit: typed,
    ...(self ? { self: true } : {}),
    ...(named ? { name: named } : {}),
    // Quote only this exit. The address may also collect an earlier refund.
    ...(typed ? { exitProceeds: String(terms.paidOut(shares)) } : {}),
  });
  const pending = { asset: Number(asset), amount: String(amount), recipient: raw, kind: 'send' };
  const build = typed ? () => wallet.exit(terms, bytes(raw, 20), shares, fee) : () => wallet.send(terms, resolved || raw, shares, fee);
  const { spent, posted, attempts } = await proveFitting(build, options, async (made) => {
    saveCounters(wallet, wallet.shortAddress());
    if (typeof options.beforePost === 'function') await options.beforePost();   // exit and call: its intent is published once the proof is made, before the leader is asked
    return announce(made, { ...options, short: wallet.shortAddress(), pending, activity: { kind: options.activityKind || (typed ? 'withdraw' : 'send'), asset: Number(asset), units: String(value + feeUnits) } });
  });
  saveCounters(wallet, wallet.shortAddress());
  return { ...posted, body: hex(spent.body()), proof: spent, proofAttempts: attempts };
}
// Merges the wallet's two largest notes of `asset` into one: a spend to the wallet's own address for the notes' whole worth less the leader's fee. The amount is given in
// SHARES, not units, so the spend leaves no change (`Wallet::select` takes the two largest because no one note covers their sum; the spend still writes its second output,
// a note of value 0, which `select` and every balance skip). It goes the same road as `send`: the leader's fee quote, the proof, `announce`, the kept spend and the progress stages.
// One spend merges one pair: with more than two notes left the caller presses again. A leader that does not answer stops it before anything is proven (a merge is not worth a forced entry).
//   → { ...posted, merged: units of the new note, fee: units, notes: { before, after } } like `send`
const notesOf = (wallet, asset) => json(wallet.notes()).filter((n) => Number(n.asset) === Number(asset) && n.spent == null && BigInt(n.value) > 0n).map((n) => BigInt(n.value)).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
// what a merge would do now, from the notes and the fee alone: { count, shares, fee } or the reason it cannot
function combinePlan(values, fee) {
  if (values.length < 2) return { count: values.length, reason: 'You need at least two notes to combine.' };
  const two = values[0] + values[1];
  if (two <= fee) return { count: values.length, reason: 'The two largest notes are worth less than the fee, so they cannot be combined.' };
  return { count: values.length, shares: two - fee, fee };
}
async function combine(wallet, asset, options = {}) {
  await scanWallet(wallet);
  await clearToSpend(wallet);
  const quote = await readV2Fee().catch(() => null);
  if (!quote || feeEntry(quote, Number(asset)).fee == null) throw said('The leader is not answering, so nothing was sent. Try again in a minute.');
  const fee = BigInt(feeEntry(quote, Number(asset)).fee);
  const values = notesOf(wallet, asset), plan = combinePlan(values, fee);
  if (plan.reason) throw said(`${plan.reason} Nothing was sent.`);
  const { terms } = await poolTerms(wallet, Number(asset));
  const merged = BigInt(terms.paidOut(plan.shares));
  const feeUnits = checkFee(terms, asset, fee, merged, options);
  options.onStage?.('sending', { asset, amount: String(merged), recipient: wallet.shortAddress(), kind: 'send' });
  await confirmSpend(options, { kind: 'combine', asset: tokenName(asset), amount: String(merged), fee: String(feeUnits), notes: values.length, after: values.length - 1 });
  const pending = { asset: Number(asset), amount: String(merged), recipient: wallet.shortAddress(), kind: 'send', combine: true };
  const { spent, posted, attempts } = await proveFitting(() => wallet.send(terms, wallet.address(), plan.shares, fee), options, async (made) => {
    saveCounters(wallet, wallet.shortAddress());
    return announce(made, { ...options, short: wallet.shortAddress(), pending, activity: { kind: 'combine', asset: Number(asset), units: String(merged + feeUnits) } });
  });
  saveCounters(wallet, wallet.shortAddress());
  return { ...posted, body: hex(spent.body()), proof: spent, proofAttempts: attempts, merged: String(merged), fee: String(feeUnits), notes: { before: values.length, after: values.length - 1 } };
}
const spent_shares = (spent) => spent.depositShares();
// A deposit no block took in goes back to its refund address (the contract's `reclaim`, anyone may call it once it is allowed).
async function reclaim(wallet, id) {
  const row = pendingRead(wallet.shortAddress()).find((x) => String(x.id) === String(id));
  if (!row?.reclaim) throw new Error('No deposit record to reclaim.');
  const r = row.reclaim, c = configuredContracts();
  const data = `0x${SEL.reclaim}${strip(r.asset)}${word(r.shares)}${word(r.amount)}${strip(r.body)}${addr(r.refund)}`;
  // asked of Ethereum first: a reclaim the contract would refuse (a forced entry for this deposit is queued: DepositQueued) is not sent
  try { await read(c.chain, data); }
  catch (e) {
    if (e?.revert || /revert|3c8046cf/i.test(`${revertData(e)} ${e?.message || ''}`)) {
      throw said(/3c8046cf/i.test(`${revertData(e)} ${e?.message || ''}`) ? 'A forced entry for this deposit is queued, so it cannot be taken back now. It comes back if a block does not take it. Nothing was sent.' : 'Ethereum would refuse the reclaim right now, so nothing was sent. Try again later.');
    }
  }
  const txHash = sentHash(await sendTx({ to: c.chain, data, value: 0n, label: 'Reclaim a Starfish deposit' }));
  // the result is Ethereum's, not the wallet's: the transaction is waited for, and only a mined reclaim takes the deposit's rows away
  const outcome = await txOutcome(txHash);
  if (outcome === 'reverted') throw said('Ethereum refused the reclaim, so your deposit is still held. Only the gas was spent. Try again later.', { txHash });
  if (outcome === 'mined') {
    pendingDrop(wallet.shortAddress(), row.id);
    try { dropRow(activityStore(), wallet.shortAddress(), row.id); } catch { /* the row stays, the scan shows no deposit */ }
  }
  return { txHash, outcome, asset: Number(BigInt(`0x${strip(r.asset)}`)), amount: String(r.amount), refund: String(r.refund) };
}
// The beta chain's `force` is payable: it needs msg.value >= the chain's least forced-entry escrow, a whole number of 1e10-wei units, held for the leader that lands the block
// taking the entry. The chain says what that is now: `forceFeeNow()` (a view that follows the base fee, at least `FORCE_FEE()`, at most 0.01 ETH) or, on a build without it,
// `FORCE_FEE()`; the alpha has neither (both reads revert) and `force` takes no value. A revert is read as "not there" and nothing else is: a read that fails any other way
// stops the send rather than guessing. The base fee can move before the entry is mined, so the price that follows it is sent with 30% and a small fixed headroom more (any excess is
// not refunded: it goes to the leader that takes the entry), never above the 0.01 ETH ceiling, which the deploy script and the contract also hold; a fee over the ceiling or off the unit is refused.
// The ceiling is the contract's `FORCE_FEE_CAP` (an internal constant: no getter), copied here; tests/starfish-force-fee-cap.test.mjs reads it from the contract source and fails when the two differ.
const MAX_FORCE_FEE_WEI = 10n ** 16n;
async function readFee(chain, selector) {
  let out;
  try { out = await read(chain, `0x${selector}`); }
  catch (e) {
    if (e?.revert) return null;
    throw new Error('The fee for a forced entry could not be read just now. No transaction was sent.');
  }
  const w = strip(out);
  if (w.length < 64) return null;
  const fee = readWord(w);
  if (fee > MAX_FORCE_FEE_WEI || fee % UNIT !== 0n) throw new Error('The chain asks a forced-entry fee this page does not expect. No transaction was sent.');
  return fee;
}
// The base fee rises at most 12.5% a block (1.125^2 = 1.27), so a quote that is mined a block or two later is covered by 30% more. Anything above the least escrow is NOT
// refunded (it is escrowed whole for the leader that lands the entry), so the margin is kept small: 30% and a fixed 10 units (1e11 wei) for a quote near the floor, not 50%.
const FORCE_FEE_MARGIN_PCT = 30n, FORCE_FEE_HEADROOM_WEI = 10n * UNIT;
async function forceFee(chain) {
  const now = await readFee(chain, SEL.forceFeeNow);
  if (now != null) {
    const more = now + now * FORCE_FEE_MARGIN_PCT / 100n + FORCE_FEE_HEADROOM_WEI, up = (more + UNIT - 1n) / UNIT * UNIT;
    return up > MAX_FORCE_FEE_WEI ? MAX_FORCE_FEE_WEI : up;
  }
  return (await readFee(chain, SEL.forceFee)) ?? 0n;
}
// The contract's queue keeps a hash for every entry, sha256(domain ‖ the hash before it ‖ sha256(payload)), so whether a spend was posted can be read from it by the spend alone.
const QUEUE_DOMAIN = te.encode('tacit-v2-queue'), POST_LOST_MS = 30 * 60_000, QUEUE_LOOK_MS = 30_000, queueLooks = new Map();
const queueEnd = async () => readWord(await readWordQuorum(configuredContracts().chain, REFUND_SEL.queued));
/// The queue's entry that holds `payload`, looked for from entry `from` on (the last few, when that was never read). -> its number, null when it is not there, undefined when that could not be
/// read, or when so many were posted since that not all of them were looked at.
async function queuedAs(payload, from) {
  try {
    const chain = configuredContracts().chain, end = await queueEnd(), own = await sha256(bytes(payload));
    const known = from != null && BigInt(from) <= end, most = known ? 64n : 12n;
    let at = known ? BigInt(from) : 0n;
    const cut = known && end - at > most;
    if (end - at > most) at = end - most;
    const hashes = await Promise.all(Array.from({ length: Number(end - at) + 1 }, (_, k) => readWordQuorum(chain, `${SEL.queueHash}${word(at + BigInt(k))}`)));
    for (let k = 0; k + 1 < hashes.length; k++) if (strip(hex(await sha256(concat(QUEUE_DOMAIN, bytes(hashes[k], 32), own)))) === strip(hashes[k + 1])) return Number(at) + k;
    return cut ? undefined : null;
  } catch { return undefined; }
}
/// A post the wallet app never answered for (`forcedLost`): in the queue by now, or, half an hour on, not sent. -> 'mined' or null. The row says what was found.
async function lostPostNow(short, record, pressed = false) {
  const key = retryKey(short, record.id);
  if (!pressed && Date.now() - (queueLooks.get(key) || 0) < QUEUE_LOOK_MS) return null;   // (each look is a few reads of every endpoint)
  queueLooks.set(key, Date.now());
  const at = await queuedAs(record.payload, record.forcedFrom), current = pendingRead(short).find((x) => x.id === record.id);
  if (!current?.forcedLost || current.payload !== record.payload) return current?.forcedOutcome || null;
  if (at != null) { pendingPut(short, { id: record.id, forced: true, forcedLost: false, forcedIn: at, forcedOutcome: 'mined' }); return 'mined'; }
  if (at === null && Date.now() - Number(record.forcedAt || 0) >= POST_LOST_MS) pendingPut(short, { id: record.id, forced: false, forcedLost: false, forcedAt: 0 });
  return null;
}
/// What became of a row's posted transaction: kept once known, asked for while it is not. -> 'mined', 'reverted' or null.
async function forcedOutcomeNow(short, record, pressed = false) {
  if (record.forcedLost) return lostPostNow(short, record, pressed);
  if (!record.forcedTx || record.forcedOutcome) return record.forcedOutcome || null;
  const seen = await txOutcome(record.forcedTx, 0);   // one look ("reverted" read twice), not a wait
  if (!seen) return null;
  const current = pendingRead(short).find(x => x.id === record.id);
  if (!current || current.payload !== record.payload || current.forcedTx !== record.forcedTx || current.forcedOutcome) return null;
  pendingPut(short, { id: record.id, forcedOutcome: seen });
  if (seen === 'reverted' && record.activity) dropRow(activityStore(), short, record.id);
  return seen;
}
async function force(wallet, payload, { confirmAnyway, confirmPost, refusal, direct = false } = {}) {
  const p = bytes(payload);
  checkForcedFits(p);
  const checkInputs = () => {
    if (scannedSpend(wallet, p)) throw new Error('These funds were already spent, so nothing was posted.');
  };
  checkInputs();
  // A node can lag or refuse a valid spend. Its opinion alone cannot veto forcing.
  let checked;
  try {
    // a direct post asks no leader at all (the spend was proven on this device a moment ago)
    checked = direct ? {} : (await postV2Forced(hex(p))) || {};
  } catch (e) {
    checked = e?.status === 400
      ? { status: 'refused', error: e.nodeReason }
      : { nodeCheck: 'failed', nodeError: e?.message || String(e) };
  }
  if (checked.status === 'refused' || refusal) {
    const reason = String(checked.error || refusal || 'The node gave no reason.').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 240);
    if (typeof confirmAnyway !== 'function' || await confirmAnyway(reason) !== true) {
      throw new Error('The leader refused the spend. Nothing was posted.');
    }
  }
  // A balance refresh can finish while the user is reading the warning.
  checkInputs();
  // a second press while the first forced entry is out (or once it is mined) would pay a second escrow for the same spend
  const short = wallet.shortAddress(), mine = hex(p).toLowerCase();
  const rowOf = () => pendingRead(short).find((x) => String(x.payload || '').toLowerCase() === mine);
  let before = rowOf();
  // a posted transaction whose outcome was never seen is looked up again: one Ethereum refused does not stand in the way of another
  if (before && await forcedOutcomeNow(short, before, true) === 'reverted') before = rowOf();
  if (before?.forcedLost) before = rowOf();   // (read again: the queue may have said by now that it arrived)
  if ((before?.forcedTx || before?.forcedIn != null) && before.forcedOutcome !== 'reverted') throw said(`This spend was already forced on Ethereum (${before.forcedTx ? `transaction ${String(before.forcedTx).slice(0, 12)}…` : `number ${before.forcedIn} in the chain's queue`}). It is waiting for a block to take it. No transaction was sent.`);
  // A spend that carries a deposit (flag 1 of the payload's header) is taken into the queue only from the address the deposit names for its refund: the
  // contract finds the deposit by that address, and from any other its `force` reverts (NotDepositor), with the gas spent and nothing posted.
  if (p[64] & 1) {
    const named = String(before?.reclaim?.refund || '').toLowerCase(); let me = ''; try { me = owner(); } catch { /* no wallet connected: the send below says so */ }
    if (/^0x[0-9a-f]{40}$/.test(named) && me && named !== me) throw said(`Only ${checksumAddress(named)} can post this deposit to Ethereum: it is the address the deposit names for its refund, and the contract takes the post from no other. Switch your wallet to that account, or leave it to a leader. No transaction was sent.`);
  }
  const c = configuredContracts();
  const fee = await forceFee(c.chain);
  // a page that can show a sheet is asked before the wallet: what is posted, and the escrow that goes with it
  if (typeof confirmPost === 'function' && (await confirmPost({ fee, bytes: p.length, ...(before?.forcedLost ? { again: true } : {}) })) !== true) throw said('Cancelled. Nothing was posted.');
  const from = before ? await queueEnd().catch(() => null) : null;
  let txHash;
  try { txHash = sentHash(await sendTx({ to: c.chain, data: forcedData(p), value: fee, label: fee ? `Post forced Starfish spend (fee ${formatUnits(fee, 18, 6)} ETH)` : 'Post forced Starfish spend' })); }
  catch (e) {
    if (!mayHaveSent(e)) throw e;
    // The wallet app may have sent it all the same. The row says so, and holds the next spend until the contract's queue shows this one or half an hour has passed without it.
    if (before) {
      pendingPut(short, { id: before.id, forcedLost: true, forcedAt: Date.now(), forcedOutcome: null, ...(before.forcedLost ? {} : { forcedFrom: from == null ? null : String(from) }) });
      if (before.activity && short && activityStore()) addRow(activityStore(), short, { ...before.activity, id: before.id, at: Date.now(), marks: marksOf(p) });
    }
    throw said('Your wallet did not answer, so this page cannot tell whether the spend was posted to Ethereum. Check your wallet\u2019s activity before you press again. If it was posted, it shows here once Ethereum has it.', { cause: e, unsure: true });
  }
  if (before) pendingPut(short, { id: before.id, forced: true, forcedLost: false, forcedTx: txHash, forcedAt: Date.now(), forcedOutcome: null });
  // a direct post (card): the spend shows in the activity list as a sent one does, so the row is the same as for a forced spend
  if (before?.activity && short && activityStore()) addRow(activityStore(), short, { ...before.activity, id: before.id, at: Date.now(), txHash, marks: marksOf(p) });
  const outcome = await txOutcome(txHash);
  if (before) pendingPut(short, { id: before.id, forcedOutcome: outcome });
  // (the row this post drew goes with it: a refused one posted nothing)
  if (outcome === 'reverted' && before?.activity) dropRow(activityStore(), short, before.id);
  if (outcome === 'reverted') throw said('Ethereum refused it, so the spend was not posted. Only the gas was spent. You can try again.', { txHash });
  return { ...checked, txHash, outcome, ...(fee ? { forceFee: String(fee) } : {}) };
}
async function balances(wallet) {
  // (a balance shows no cap, so none is read: the same four reads `view` makes, and made as `view` makes them, while the wallet scans and not after it)
  const rates = Promise.all(assetList().map((a) => chainPool(a.id, 'spend', false)));
  rates.catch(() => {});   // awaited below: a scan that fails is the error that shows
  await scanWallet(wallet);
  const pools = await rates, out = {};
  for (const p of pools) out[p.asset] = String(termsFor(p.asset, p.pool, p.shares).paidOut(BigInt(wallet.balance(p.asset))));
  return out;
}
// What one spend of this wallet's notes of `asset` can send, in the value units `send` takes, at the pool's rate and the node's fee now. A spend takes up to two notes (the smallest
// that covers it, else the two largest: Wallet::select), so a wallet in more than two notes moves less in one spend than it holds. `balances()` is what an EXIT of everything would pay,
// 10 bps under its worth, and a send is not an exit: the most a send can move is the notes' worth less the fee, not the balance less the fee. Both are the wallet's own arithmetic
// (`terms.bought` is what `send` calls), searched for the largest amount whose shares the notes cover, so nothing is proved or sent to find it.
//   → { send: the most one spend can send (0 when the two largest notes do not cover the fee), gross: all the wallet's shares of the asset in units, partial: more than two notes }
// Units are bounded at 1e16 (100 million ETH): the rate's arithmetic is checked, and under that bound it cannot overflow, so the search can trust it.
async function sendable(wallet, asset) {
  await scanWallet(wallet);
  const { terms } = await poolTerms(wallet, Number(asset), 'spend');
  try {
    const fee = BigInt(feeEntry(await readV2Fee().catch(() => null), asset).fee ?? terms.leastFee());
    const shares = json(wallet.notes()).filter((n) => Number(n.asset) === Number(asset) && n.spent == null && BigInt(n.value) > 0n).map((n) => BigInt(n.value)).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
    // the largest amount whose shares `cover` holds: `bought` only grows with the amount
    const unitsFor = (cover) => {
      let lo = 0n, hi = cover * 4n + 1_000n;
      if (hi > 10n ** 16n) hi = 10n ** 16n;
      while (lo < hi) {
        const mid = (lo + hi + 1n) >> 1n;
        if (BigInt(terms.bought(mid, 0n)) <= cover) lo = mid; else hi = mid - 1n;
      }
      return lo;
    };
    const all = shares.reduce((a, b) => a + b, 0n), two = (shares[0] ?? 0n) + (shares[1] ?? 0n);
    return { send: two > fee ? unitsFor(two - fee) : 0n, gross: unitsFor(all), partial: shares.length > 2, count: shares.length, canCombine: shares.length > 2 && two > fee };
  } finally { terms.free?.(); }
}
// What the card draws: the balances, what is on its way in or out, and what the holdings have earned, all from one scan. Everything that reads
/// What a row's kept spend says about it, for the card: a leader that is restarting, a spend being resent, a mined deposit no block has taken for a
/// while, and, for a deposit the node refused, whether the contract holds it (and from when it can be taken back) or its transaction never went through.
function standing(r, p, now = Date.now()) {
  if (['landed', 'failed', 'superseded', 'notmade', 'returned'].includes(r.state)) return r;
  const deposit = r.kind === 'deposit';
  // `gone`: nothing is waiting for this deposit (reconcilePending shelved its record), or the record a take-back is made from is no longer kept
  if (!p) return deposit && !r.mined && r.state === 'reclaimable' ? { ...r, state: 'gone' } : r;
  if (p.shelved) return { ...r, state: 'gone' };
  // a send posted to Ethereum waits for a block, whatever a leader says of it. One no leader answered for may be on its way or not; one the leader does not have is not.
  // (one the wallet app never answered for may be posted or not: it is looked for in the contract's queue, and its row says so)
  if (!deposit && p.forcedLost && postedOut(p) && ['refused', 'unsent'].includes(p.status)) return { ...r, state: 'unanswered', post: true };
  if (!deposit && postedOut(p)) return { ...r, state: 'waiting' };
  if (!deposit && p.status === 'unsent' && !p.forcedTx && p.forcedIn == null) return { ...r, state: p.unanswered ? 'unanswered' : 'unsent', ...(p.direct ? { post: true } : {}) };
  // refused when it was sent again: not in line. (A deposit says so once the contract holds it; before that it may only be waiting for Ethereum.)
  // (a send a leader refused is not sent again by itself, `goesAgain`, so it is not said to be while no leader answers)
  if ((p.refusedAt || (!deposit && p.status === 'refused')) && ['open', 'sent', 'waiting'].includes(r.state) && (!deposit || p.onChain === true)) r = { ...r, state: deposit ? 'reclaimable' : 'refused' };
  if (r.state === 'reclaimable' || r.state === 'refused') {
    if (!deposit) return r;
    if (p.onChain === false) return { ...r, state: p.seenHeld ? 'waiting' : 'notmade' };
    if (p.onChain === true) return { ...r, state: p.reclaimNow || (Number(p.reclaimAt) > 0 && now / 1000 >= Number(p.reclaimAt)) ? 'reclaimable' : 'held', reclaimAt: Number(p.reclaimAt) || 0, resendable: TAKEABLE_LATER.test(String(p.receipt?.error || p.error || '')) };
    return { ...r, state: 'held', reclaimAt: 0 };
  }
  const live = !['missing', 'unreachable'].includes(p.receipt?.status) && !p.leader;
  if (deposit && r.mined && !live && now - Number(r.at || p.acceptedAt || now) > STALLED_MS) return { ...r, state: 'stalled' };
  if (p.leader === 'restarting' || p.receipt?.status === 'unreachable') return { ...r, state: 'restarting' };
  if (p.leader === 'resending' || p.receipt?.status === 'missing') return { ...r, state: 'resending' };
  return r;
}
const reconciledAt = new WeakMap();
// the wallet's notes and the rows' standing is taken in one synchronous step after the last read// the wallet's notes and the rows' standing is taken in one synchronous step after the last read, so an amount is never both in a balance and arriving.
async function view(wallet) {
  // the pool rates do not depend on the scan, so both are read at once; a balance shows no cap, so none is read
  const [{ incoming }, pools] = await Promise.all([scanWallet(wallet), Promise.all(assetList().map((a) => chainPool(a.id, 'spend', false)))]);
  // kept spends a leader lost or could not take are sent again here, on each row's own backoff (reconcilePending), at most every 15 s
  if (Date.now() - (reconciledAt.get(wallet) || 0) >= 15_000) { reconciledAt.set(wallet, Date.now()); reconcilePending(wallet).catch(() => {}); }   // not awaited: the balance does not wait on a leader
  const short = wallet.shortAddress(), store = activityStore(), mine = scanOf(wallet);
  const before = store ? readRows(store, short) : [];
  const height = Number(wallet.height()), notes = json(wallet.notes());
  const balance = Object.fromEntries(assetList().map((a) => [a.id, BigInt(wallet.balance(a.id))]));
  const seen = { leaves: new Set(mine.leaves), nullifiers: new Set(), deposits: new Set() };
  for (const x of scannedInputs.get(wallet) || []) { if (x.startsWith('deposit:')) seen.deposits.add(strip(x.slice(8))); else seen.nullifiers.add(strip(x)); }
  const settled = await settleRows(before, seen, {
    txStatus: cfg.txStatus,
    receipt: async (id) => { const r = await readReceipt(statusId(id)); return !r ? null : r.status === 'refused' && !needsRepost(r) ? 'refused' : 'other'; },
  });
  const kept = new Map(pendingRead(short).map((p) => [String(p.id), p]));
  const rows = (store ? commitRows(store, short, before, settled) : []).map((r) => standing(r, kept.get(String(r.id))));
  const worth = (id) => (pool, shares, held) => { const t = termsFor(id, pool, shares); try { return BigInt(t.paidOut(BigInt(held))); } finally { t.free?.(); } };
  const out = { height, balances: {}, earned: {}, rows, totals: {}, noteSplit: Object.fromEntries(pools.map((p) => [p.asset, notes.filter((n) => Number(n.asset) === p.asset && n.spent == null && BigInt(n.value) > 0n).map((n) => BigInt(n.value)).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)).map((v) => String(worth(p.asset)(p.pool, p.shares, v)))])), noteCounts: Object.fromEntries(assetList().map((a) => [a.id, notes.filter((n) => Number(n.asset) === a.id && n.spent == null && BigInt(n.value) > 0n).length])) };
  for (const p of pools) {
    out.balances[p.asset] = String(worth(p.asset)(p.pool, p.shares, balance[p.asset]));
    let earned = null;
    try { earned = earnedFor(notes.filter((n) => n.made <= height).map((n) => (n.spent != null && n.spent > height ? { ...n, spent: null } : n)), p.asset, (h) => mine.pools.get(h)?.[p.asset - 1], p, worth(p.asset)); } catch {}
    if (earned != null && earned > 0n) out.earned[p.asset] = String(earned);
  }
  const units = incoming.map((x) => ({ asset: Number(x.asset), units: worth(Number(x.asset))(pools.find((p) => p.asset === Number(x.asset)).pool, pools.find((p) => p.asset === Number(x.asset)).shares, x.value) }));
  out.totals = totalsOf(rows, units);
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
  if (typeof keccak !== 'function') throw new Error('The page cannot sign the Starfish registry entry.');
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

// ───────────── Exit and call (TacitV2Calls, beta periphery) ─────────────
// A spend exits to the ESCROW of an intent (a CREATE2 clone whose address commits to every field of it); whoever runs `execute(intent)` after the exit lands makes the calls the
// intent names (a swap, a zap, a repayment) with what the exit paid, pays the keeper's bounty, sends each output to `to` (at least its floor) and the rest to `refund`. After the
// deadline anyone may `refund` what the escrow holds. This is PUBLIC composability, not privacy: the calls, outputs, executor and the exit's exact amount are public. It is OFF
// unless the host sets `__tacitV2.exitAndCall = true` (or `cfg.exitAndCall`) and names the router (`contracts.calls`); nothing else in this module uses it.
// The ABI is the router's at contracts commit `6a76d2b45` (src/TacitV2Calls.sol: `Intent` ends in `canceller`); the selectors are checked against the signatures in
// tests/starfish-v2-calls.test.mjs, and the tuple encoding against `cast calldata`.
const CALLS_SEL = Object.freeze({ escrowOf: 'f4c04d8f', announce: 'aff907e9', execute: '43362ea5', refund: 'a3aa3c40' });
const INTENT_ROOM_UNITS = 2n;   // (units of 1e10 wei) plus POOL_AGREE_BPS of the quote: how far below the quoted payout an intent asks for, see `exitAndCall`
const MAX_INTENT_CALLS = 8, MIN_INTENT_SECONDS = 600, MAX_INTENT_SECONDS = 30 * 86400;
const U256 = (1n << 256n) - 1n;
const exitAndCallOn = () => cfg.exitAndCall === true || globalThis.__tacitV2?.exitAndCall === true;
const padTo32 = (n) => Math.ceil(n / 32) * 32;
function encBytes(h) { const b = strip(h); return word(b.length / 2) + b.padEnd(padTo32(b.length / 2) * 2, '0'); }
function encCall(c) { return addr(c.target) + word(c.value) + addr(c.token) + word(c.amount) + word(c.push ? 1 : 0) + word(192) + encBytes(c.data || '0x'); }
function encDynamicArray(items, enc) {
  const bodies = items.map(enc);
  let at = items.length * 32;
  const heads = bodies.map((b) => { const o = word(at); at += b.length / 2; return o; });
  return word(items.length) + heads.join('') + bodies.join('');
}
/// The tuple `Intent` as the ABI encodes it (no selector, no outer offset): asset, amount, bounty, calls[], outTokens[], minOuts[], to, refund, deadline, nonce, canceller.
function encodeIntent(i) {
  const calls = encDynamicArray(i.calls, encCall);
  const outs = word(i.outTokens.length) + i.outTokens.map(addr).join('');
  const mins = word(i.minOuts.length) + i.minOuts.map(word).join('');
  const head = 11 * 32, o1 = head, o2 = o1 + calls.length / 2, o3 = o2 + outs.length / 2;
  return wordBytes(i.asset) + word(i.amount) + word(i.bounty) + word(o1) + word(o2) + word(o3) + addr(i.to) + addr(i.refund) + word(i.deadline) + word(i.nonce) + addr(i.canceller) + calls + outs + mins;
}
const intentCall = (name, i) => `0x${CALLS_SEL[name]}${word(32)}${encodeIntent(i)}`;
/// The router's `Announced(escrow indexed, intent)`: what `announce` emits, and what a wallet with nothing kept recovers its intents from.
const ANNOUNCED_TOPIC = '0x29802826b60e7aa4419bb439d68eacfa5e2f74bb202d97fd6760f43706669481';
const CALLS_BORN_BLOCK = 26645808;   // no router code before the beta's landing contract was deployed
/// `encodeIntent` read back: the tuple's ABI words (no selector, no outer offset) -> the intent, or an error for anything malformed.
function decodeIntent(h) {
  h = strip(h).toLowerCase();
  const at = (i) => { if (i < 0 || i + 64 > h.length) throw new Error('An announced intent is shorter than it says.'); return h.slice(i, i + 64); };
  const n = (i) => { const v = BigInt(`0x${at(i)}`); if (v > 1n << 32n) throw new Error('An announced intent names an offset out of range.'); return Number(v) * 2; };
  const ad = (i) => `0x${at(i).slice(24)}`, big = (i) => BigInt(`0x${at(i)}`);
  const callsAt = n(192), outsAt = n(256), minsAt = n(320);   // head: asset, amount, bounty, three offsets, to, refund, deadline, nonce, canceller
  const calls = [], cn = n(callsAt) / 2;
  if (cn > MAX_INTENT_CALLS * 2) throw new Error('An announced intent has too many calls.');
  for (let k = 0; k < cn; k++) {
    const base = callsAt + 64, c = base + n(base + 64 * k), dAt = c + n(c + 320), len = n(dAt) / 2;
    if (dAt + 64 + len * 2 > h.length) throw new Error('An announced call is shorter than it says.');
    calls.push({ target: ad(c), value: big(c + 64), token: ad(c + 128), amount: big(c + 192), push: big(c + 256) !== 0n, data: `0x${h.slice(dAt + 64, dAt + 64 + len * 2)}` });
  }
  const outN = n(outsAt) / 2, minN = n(minsAt) / 2;
  if (outN > 8 || minN > 8) throw new Error('An announced intent has too many outputs.');
  return {
    asset: `0x${at(0)}`, amount: big(64), bounty: big(128), calls,
    outTokens: Array.from({ length: outN }, (_, k) => ad(outsAt + 64 + 64 * k)), minOuts: Array.from({ length: minN }, (_, k) => big(minsAt + 64 + 64 * k)),
    to: ad(384), refund: ad(448), deadline: big(512), nonce: big(576), canceller: ad(640),
  };
}
/// Finds this wallet's exit-and-call intents on Ethereum (the router's `Announced` events whose payee, refund address or canceller is the connected
/// account or one of `addresses`), checks each against its escrow, and keeps any this browser does not hold. -> the intents found.
/// This browser's intents as a backup file's text (an intent is public data: it moves nothing and names no key, but it is the one thing a refund needs).
function exportIntents(wallet) { return JSON.stringify({ kind: 'tacit-v2-intents', version: 1, intents: intentsRead(wallet.shortAddress()).map((r) => ({ escrow: r.escrow, note: r.note, intent: JSON.parse(intentJson(r.intent)), ...(r.swap ? { swap: r.swap } : {}) })) }, null, 1); }
/// A backup file's intents, each checked against the escrow the router derives for it, kept beside those this browser holds. -> how many were new.
async function importIntents(wallet, text) {
  let list; try { const j = JSON.parse(String(text)); list = Array.isArray(j) ? j : j?.intents; } catch {}
  if (!Array.isArray(list)) throw new Error('This file is not a swap backup from this page.');
  const short = wallet.shortAddress(), rows = intentsReadWhole(short), fresh = []; let added = 0;
  for (const r of list) {
    let intent; try { intent = intentBack(r.intent); } catch { continue; }
    const escrow = await escrowFor(intent).catch(() => '');
    if (!escrow || (r.escrow && String(r.escrow).toLowerCase() !== escrow)) continue;
    if (rows.some((x) => String(x.escrow).toLowerCase() === escrow)) continue;
    // (a swap along a live route is run by the relay, never by the router's own `execute`: the row is told apart by the contract its call is made to)
    const live = !!V2_CONTRACTS.liveRoute && sameAddr(intent.calls?.[0]?.target || '', V2_CONTRACTS.liveRoute) ? { live: { token: String(intent.outTokens[0]).toLowerCase(), floor: String(intent.minOuts[0]), relay: String(intent.canceller).toLowerCase() } } : {};
    const row = { escrow, intent, createdAt: now(), status: 'saved', note: r.note ? String(r.note).slice(0, 80) : 'Restored from a backup', ...live, ...(swapMetaOk(wallet, r.swap, intent) ? { swap: r.swap } : {}) };
    rows.push(row); fresh.push(row); added++;
  }
  if (added && !intentsMerge(short, fresh)) throw new Error('This browser could not keep the restored swaps. Your file is unchanged: try again.');
  return added;
}
async function recoverIntents(wallet, { addresses = [], swapOf = null, only = null, unseal = null } = {}) {
  const c = requireCalls(), short = wallet.shortAddress();
  if (typeof cfg.getLogs !== 'function') throw new Error('This page cannot read Ethereum logs, so it cannot look for your swaps.');
  let me = null; try { me = owner(); } catch { /* a recovery-phrase account with no wallet connected: the typed address alone */ }
  const mine = new Set([me, ...addresses].filter((a) => /^0x[0-9a-f]{40}$/i.test(String(a || ''))).map((a) => String(a).toLowerCase()));
  const logs = await cfg.getLogs({ address: c.calls, topics: [ANNOUNCED_TOPIC], fromBlock: `0x${CALLS_BORN_BLOCK.toString(16)}`, toBlock: 'latest' });
  const rows = intentsReadWhole(short), found = [], seen = new Set(), fresh = [], reopened = [];
  for (const l of logs || []) {
    let intent; try { intent = decodeIntent(strip(l.data).slice(64)); } catch { continue; }
    let escrow = `0x${strip(l.topics?.[1] || '').slice(24)}`.toLowerCase();
    // (`unseal`: a swap is published as its owner's sealed copy, in a record that names no swap, see `swapSeal`: one this wallet's keys open is taken as the
    // intent it holds; its escrow is the one the router derives for what was opened, not the record's)
    let opened = null;
    if (typeof unseal === 'function') { try { opened = await unseal(intent); } catch { opened = null; } }
    if (opened) {
      // (a copy this wallet's key opens was made by this wallet: AES-GCM says so. It needs no address of the account's to vouch for it, as a plain record does.
      // Its escrow is wanted for certain: one that cannot be placed just now ends the search with an error, so a swap that is there is never reported as none)
      intent = opened;
      try { escrow = await escrowFor(intent); }
      catch (e) { throw new Error('Your swaps could not be read from Ethereum just now. Try again in a moment.', { cause: e }); }
    } else {
      if (![intent.to, intent.refund, intent.canceller].some((a) => mine.has(String(a).toLowerCase()))) continue;
      if (await escrowFor(intent).catch(() => '') !== escrow) continue;   // an event whose intent is not the one its escrow commits to
    }
    // (`swapOf`: a private swap of this wallet's is kept as one, so the page's runner takes it up; one already kept is left as it is. `only`: which of them count)
    const swap = typeof swapOf === 'function' ? swapOf(intent) : null;
    if (seen.has(escrow)) continue;   // the same swap published again (a relay that restarted, anyone replaying the record) is one swap
    if (typeof only === 'function' && !(await only({ escrow, intent, swap, sealed: !!opened }))) continue;
    seen.add(escrow);
    found.push({ escrow, intent, ...(swap ? { swap } : {}) });
    const had = rows.find((r) => String(r.escrow).toLowerCase() === escrow);
    if (had && had.status === 'done') reopened.push(escrow);   // its escrow's balance says whether it is done
    if (!had) fresh.push({ escrow, intent, createdAt: now(), status: 'saved', note: swap ? `${tokenName(swap.from)} \u2192 ${tokenName(swap.to)}` : 'Recovered from Ethereum', ...(swap ? { swap } : {}) });
  }
  if (found.length && !intentsMerge(short, fresh, reopened)) throw new Error('This browser could not keep the recovered swaps. They are still on Ethereum: try again.');
  return found;
}
const refundCall = (i, token) => `0x${CALLS_SEL.refund}${word(64)}${addr(token)}${encodeIntent(i)}`;
/// What the contract refuses in `_check` / `BadTarget`, and what the wallet refuses on top: an unbounded floor (a zero minimum lets any output pass), too many calls, a deadline
/// too near to run or so far that funds sit for a month.
function checkIntent(i, { chain, router, now: at = now() } = {}) {
  const bad = (m) => { throw new Error(`${m} Nothing was sent.`); };
  const isAddr = (x) => /^0x[0-9a-f]{40}$/i.test(String(x || ''));
  const is = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const ZERO = '0x' + '00'.repeat(20);
  for (const [k, v] of [['amount', i.amount], ['bounty', i.bounty], ['nonce', i.nonce]]) { let n; try { n = BigInt(v); } catch { bad(`The intent's ${k} is not a number.`); } if (n < 0n || n > U256) bad(`The intent's ${k} is out of range.`); }
  { let a = 0n; try { a = BigInt(i.asset); } catch {} if (a < 1n || a > 4n) bad('The intent names no asset of the chain.'); }
  if (BigInt(i.amount) <= 0n) bad('The intent exits nothing.');
  if (BigInt(i.bounty) > BigInt(i.amount)) bad('The keeper\'s bounty is more than the exit.');
  if (!Array.isArray(i.calls) || i.calls.length > MAX_INTENT_CALLS) bad(`An intent makes at most ${MAX_INTENT_CALLS} calls.`);
  if (!Array.isArray(i.outTokens) || !Array.isArray(i.minOuts) || i.outTokens.length !== i.minOuts.length) bad('Each output needs its own minimum.');
  if (i.outTokens.length > 8) bad('An intent has at most 8 outputs.');
  i.minOuts.forEach((m) => { if (BigInt(m) <= 0n) bad('Every output needs a minimum above zero: with none, a bad price would be accepted.'); });
  i.outTokens.forEach((t) => { if (!isAddr(t)) bad('An output token is not an address (zero is ETH).'); });
  if (!isAddr(i.refund) || is(i.refund, ZERO) || is(i.refund, router) || is(i.refund, chain)) bad('The refund address cannot be paid.');
  if (i.outTokens.length && (!isAddr(i.to) || is(i.to, ZERO) || is(i.to, router) || is(i.to, chain))) bad('The output address cannot be paid.');
  if (!isAddr(i.canceller)) bad('The canceller is not an address (zero is no one).');
  for (const c of i.calls) {
    if (!isAddr(c.target) || is(c.target, ZERO) || is(c.target, chain) || is(c.target, router)) bad('A call goes to the chain, the router or nowhere, which the router refuses.');
    if (!isAddr(c.token)) bad('A call\'s token is not an address.');
    if (!/^0x([0-9a-f]{2})*$/i.test(String(c.data || '0x'))) bad('A call\'s data is not hexadecimal.');
  }
  if (!Number.isSafeInteger(Number(i.deadline)) || BigInt(i.deadline) < BigInt(at + MIN_INTENT_SECONDS)) bad('The deadline is too near for anyone to run it.');
  if (BigInt(i.deadline) > BigInt(at + MAX_INTENT_SECONDS)) bad('The deadline is more than 30 days away.');
  return true;
}
const intentKey = (short) => `tacit-v2-intents:${short}`;
const intentJson = (i) => JSON.stringify({ ...i, asset: String(i.asset), amount: String(i.amount), bounty: String(i.bounty), nonce: String(i.nonce), deadline: String(i.deadline), minOuts: i.minOuts.map(String), calls: i.calls.map((c) => ({ ...c, value: String(c.value), amount: String(c.amount) })) });
const intentBack = (o) => ({ ...o, canceller: o.canceller || `0x${'00'.repeat(20)}`, amount: BigInt(o.amount), bounty: BigInt(o.bounty), nonce: BigInt(o.nonce), deadline: BigInt(o.deadline), minOuts: o.minOuts.map(BigInt), calls: o.calls.map((c) => ({ ...c, value: BigInt(c.value), amount: BigInt(c.amount) })) });
function intentsRead(short) { try { const rows = JSON.parse(storageGet(intentKey(short)) || '[]'); return Array.isArray(rows) ? rows.filter((r) => r?.escrow && r.intent).map((r) => ({ ...r, intent: intentBack(r.intent) })) : []; } catch { return []; } }
// No cap on the rows: an intent whose escrow has not been refunded or paid is the only preimage a refund can be built from, and nothing here knows an escrow is empty, so none is evicted
// (a cap of 32 dropped the oldest in silence). A full browser storage makes the write fail as a whole (the rows already kept stay) and `exitAndCall` then sends nothing.
function intentsWrite(short, rows) { return storageSet(intentKey(short), JSON.stringify(rows.map((r) => ({ ...r, intent: JSON.parse(intentJson(r.intent)) })))); }
/// The stored rows, or a throw when the stored text is not a list this page reads whole: a write over unreadable rows would destroy intents that may still be refunded.
function intentsReadWhole(short) {
  const raw = storageGet(intentKey(short)), rows = intentsRead(short);
  if (raw) {
    let n = -1;
    try { const list = JSON.parse(raw); n = Array.isArray(list) ? list.length : -1; } catch {}
    if (n !== rows.length) throw new Error('This browser holds exit-and-call intents this page cannot read, so nothing was sent: a new intent would write over them, and an escrow whose intent is lost cannot be refunded by you.');
  }
  return rows;
}
/// Adds rows to the list as it stands now (another tab, or a swap made while a file or the chain was read, may have written to it), and takes the ones in `reopened` up again.
function intentsMerge(short, fresh, reopened = []) {
  const rows = intentsReadWhole(short), key = (r) => String(r.escrow).toLowerCase(), has = new Set(rows.map(key)), again = new Set(reopened.map((x) => String(x).toLowerCase()));
  for (const r of rows) if (r.status === 'done' && again.has(key(r))) r.status = 'saved';
  for (const r of fresh) if (!has.has(key(r))) { has.add(key(r)); rows.push(r); }
  return intentsWrite(short, rows);
}
// how long a review of a swap may stay open: its price, its least and its deadline were set before it was shown
const SHEET_GOOD_MS = 5 * 60_000;
const randomNonce = () => { const b = new Uint8Array(32); (globalThis.crypto || cfg.crypto).getRandomValues(b); return BigInt(hex(b)); };
const requireCalls = () => {
  if (!exitAndCallOn()) throw new Error('Exit and call is not switched on in this build. Nothing was sent.');
  const c = configuredContracts();
  if (!/^0x[0-9a-f]{40}$/i.test(String(c.calls || ''))) throw new Error('The router for exit and call is not configured. Nothing was sent.');
  return c;
};
/// An intent's escrow as the router computes it (`escrowOf`): a PUSH0 clone of its box code (`impl`, BOX_IMPL) at the salt keccak256(abi.encode(INTENT_TAG, chain
/// id, intent)). `encoded`: the intent's ABI bytes.
const INTENT_TAG_TEXT = 'TacitV2Calls.Intent.v1';
function escrowLocal(calls, impl, encoded) {
  const k = (h) => strip(cfg.keccak(bytes(h)));
  const tag = strip(cfg.keccak(new TextEncoder().encode(INTENT_TAG_TEXT)));
  const salt = k(`0x${tag}${word(BigInt(cfg.chainId || globalThis.__tacitV2?.chainId || 1))}${word(96)}${encoded}`);
  const init = k(`0x602d5f8160095f39f35f5f365f5f37365f73${strip(impl).toLowerCase()}5af43d5f5f3e6029573d5ffd5b3d5ff3`);
  return `0x${k(`0xff${strip(calls).toLowerCase()}${salt}${init}`).slice(24)}`;
}
// (an intent that is nobody's: the router is asked for its escrow once, to hold the address computed here against the router's own)
const ESCROW_PROBE = Object.freeze({ asset: `0x${'0'.repeat(63)}1`, amount: 1n, bounty: 0n, calls: [], outTokens: [], minOuts: [], to: `0x${'0'.repeat(39)}1`, refund: `0x${'0'.repeat(39)}1`, deadline: 1n, nonce: 1n, canceller: `0x${'0'.repeat(40)}` });
const escrowImpls = new Map();   // router -> its box code, once checked
async function escrowImplOf(calls) {
  const key = String(calls).toLowerCase();
  if (escrowImpls.has(key)) return escrowImpls.get(key);
  const probe = encodeIntent(ESCROW_PROBE);
  const [implWord, says] = await Promise.all([readWordQuorum(calls, strip(cfg.keccak(new TextEncoder().encode('BOX_IMPL()'))).slice(0, 8)), readWordQuorum(calls, `${CALLS_SEL.escrowOf}${word(32)}${probe}`)]);
  const impl = `0x${implWord.slice(24)}`;
  if (/^0x0{40}$/.test(impl) || escrowLocal(calls, impl, probe) !== `0x${says.slice(24)}`) throw new Error('This page could not confirm the swap address it computes. Nothing was sent.');
  escrowImpls.set(key, impl);
  return impl;
}
/// The escrow of an intent: an exit is bound to this address in its proof, so a wrong one strands it. Computed here, as the router computes it, and never asked
/// of a node: the question would carry the intent, and whoever is shown a live intent can run it. The router's box code is read once, by quorum, and the address
/// computed for an intent that is nobody's is held against the router's own answer before any is trusted. (A page that gives this module no `keccak` asks the
/// router, by quorum, as before.) Never zero and never the chain or the router.
async function escrowFor(intent) {
  const c = requireCalls();
  const escrow = typeof cfg.keccak === 'function'
    ? escrowLocal(c.calls, await escrowImplOf(c.calls), encodeIntent(intent))
    : `0x${(await readWordQuorum(c.calls, `${CALLS_SEL.escrowOf}${word(32)}${encodeIntent(intent)}`)).slice(24)}`;
  if (/^0x0{40}$/.test(escrow) || escrow === c.calls.toLowerCase() || escrow === String(c.chain).toLowerCase()) throw new Error('The router named an address no exit can go to. Nothing was sent.');
  return escrow;
}
/// The spend that exits to the escrow: the ordinary typed-address exit (`send`), through a hook so a test can stand in for the proving. 
let spendTo = (wallet, asset, amount, escrow, options) => send(wallet, asset, amount, escrow, options);
/// Exits `amount` (value units, as `send`) of `asset` to the escrow of an intent made from `fields` ({ bounty, calls, outTokens, minOuts, to, refund, deadline, nonce?, canceller? }) and keeps the
/// intent in this browser BEFORE the spend is sent (an intent lost is an escrow that can only be refunded by someone who has it: `announce` publishes it). → { intent, escrow, ...posted }.
async function exitAndCall(wallet, asset, amount, fields, options = {}) {
  const c = requireCalls();
  await scanWallet(wallet);
  // checked before anything is published or paid for: a locked wallet would announce an intent whose exit is then refused
  await clearToSpend(wallet, { tail: ' Nothing was sent.' });
  const { terms } = await poolTerms(wallet, Number(asset));
  const value = BigInt(amount);
  if (value <= 0n || value >= 1n << 64n) throw new Error('Enter an amount between zero and the largest this wallet can send.');
  // asked before anything is reviewed or saved (the spend checks it again, with the fee)
  if (terms.bought(value, 0n) > BigInt(wallet.balance(Number(asset)))) throw said(`That is more than your private ${tokenName(asset)}. Nothing was sent.`);
  const proceeds = BigInt(terms.paidOut(terms.bought(value, 0n)));   // what the exit pays at the rate read now, in units
  // The router runs an intent only when its escrow holds at least `intent.amount` (else it reverts NotFunded until the deadline, or the exit asset is refunded early), and the exit pays at the
  // rate of the block it lands in, not the rate read here: the endpoints that were read may differ by POOL_AGREE_BPS (the dearest is taken), and a rate that moves, or a rounding unit, would make an
  // exit that pays one unit less than the quote short for good. So the intent asks for the quote less that room and a couple of units; what the escrow holds above it goes to the refund address.
  let room = INTENT_ROOM_UNITS + proceeds * POOL_AGREE_BPS / 10_000n;
  if (fields.room === 'tight') {
    // A swap back into the pool cannot leave half a percent of every exit behind in a box. No block lowers a pool's rate, so the exit pays at least what the LOWEST rate the endpoints gave pays
    // for its shares (the reading a deposit is built on): the intent asks for that, less a few units for rounding. An endpoint that answers low only leaves more for the refund address; one that
    // answers high changes nothing here.
    const low = await chainPool(Number(asset), 'deposit', false), lowTerms = termsFor(Number(asset), low.pool, low.shares);
    let least; try { least = BigInt(lowTerms.paidOut(terms.bought(value, 0n))); } finally { lowTerms.free?.(); }
    // (an endpoint far below the others would shrink the swap and send the rest round again, for a second set of fees: past the agreement the spend's own reading
    // is held to, nothing is sent)
    if (proceeds > least && (proceeds - least) * 10_000n > proceeds * POOL_AGREE_BPS) throw said('Your Ethereum endpoints disagree about the pool. Try again in a minute. Nothing was sent.');
    room = 2n * INTENT_ROOM_UNITS + (proceeds > least ? proceeds - least : 0n);
  }
  const asked = proceeds - room;
  if (asked <= 0n) throw new Error('That amount is too small to swap. Nothing was sent.');
  // `fields.plan(askedWei)` builds the calls and floors from the amount the escrow will certainly hold (what a swap must be sized to), after it is known
  if (typeof fields.plan === 'function') fields = { ...fields, ...(await fields.plan(asked * UNIT)) };
  const intent = {
    asset: `0x${word(Number(asset))}`, amount: asked * UNIT, bounty: BigInt(fields.bounty ?? 0), calls: fields.calls || [], outTokens: fields.outTokens || [], minOuts: (fields.minOuts || []).map(BigInt),
    to: fields.to || fields.refund, refund: fields.refund, deadline: BigInt(fields.deadline), nonce: fields.nonce != null ? BigInt(fields.nonce) : randomNonce(),
    canceller: fields.canceller || '0x' + '00'.repeat(20),
  };
  intent.calls = intent.calls.map((k) => ({ target: k.target, value: BigInt(k.value ?? 0), token: k.token || '0x' + '00'.repeat(20), amount: BigInt(k.amount ?? 0), push: !!k.push, data: k.data || '0x' }));
  checkIntent(intent, { chain: c.chain, router: c.calls });
  if (intent.outTokens.length) {
    // the router refuses to run an intent that names the exit's own token as an output, and the exit would wait in its escrow for a refund
    const paid = `0x${(await readWordQuorum(c.chain, `${SEL.tokenOf}${assetWord(Number(asset))}`)).slice(24)}`;
    if (intent.outTokens.some((t) => String(t).toLowerCase() === paid)) throw new Error('An output cannot be the token the exit pays: what is left of that goes to the refund address. Nothing was sent.');
  }
  const escrow = await escrowFor(intent);
  // the leader's fee, on top of the amount: said before anything is agreed to, and what the spend below is held to
  const fee = checkFee(terms, asset, BigInt(feeEntry(await readV2Fee().catch(() => null), Number(asset)).fee ?? terms.leastFee()), value, options), shownAt = Date.now();
  await confirmSpend(options, {
    kind: 'exit-and-call', asset: tokenName(asset), amount: String(value), fee: String(fee), exitProceeds: String(proceeds), intentAmount: String(asked), escrow, bounty: String(intent.bounty), deadline: String(intent.deadline),
    calls: intent.calls.map((k) => ({ target: k.target, value: String(k.value), token: k.token, amount: String(k.amount), data: k.data })), outputs: intent.outTokens.map((t, n) => ({ token: t, min: String(intent.minOuts[n]) })), ...(options.name ? { name: options.name } : {}), to: intent.to, refund: intent.refund, canceller: intent.canceller,
    swap: fields.swap ? { key: fields.swap.key, quoted: String(fields.swap.quoted), floor: String(fields.swap.floor), ...(fields.swap.key === 'any' ? { symbol: fields.swap.symbol, decimals: fields.swap.decimals, token: fields.swap.token } : {}) } : undefined,
    ...(fields.keep?.swap ? { back: { from: fields.keep.swap.from, to: fields.keep.swap.to, keeper: !!fields.keep.swap.relay } } : {}),
    note: 'Public: the calls, the outputs, whoever runs them and the exact amount are visible on Ethereum. A private send is the ordinary one.',
  });
  // the price, the least it may pay and the deadline were set before the question: an answer that took long is to a price that is gone
  if (Date.now() - shownAt > SHEET_GOOD_MS) throw said('This was left open for a while, so its price is out of date. Nothing was sent. Press again for a new one.');
  const short = wallet.shortAddress(), before = intentsReadWhole(short);
  const earlier = before.some((r) => r.escrow === escrow);   // an earlier try of this same intent may still be on its way: its row is never forgotten
  const rows = before.filter((r) => r.escrow !== escrow);
  rows.push({ escrow, intent, createdAt: now(), status: 'saved', note: fields.note ? String(fields.note).slice(0, 80) : undefined, ...(fields.keep || {}) });
  const kept = intentsWrite(short, rows) ? intentsRead(short) : null;
  if (!kept || kept.length !== rows.length || !rows.every((r) => kept.some((k) => k.escrow === r.escrow))) throw new Error('This browser could not save the intent, so nothing was sent: an exit to an escrow whose intent is lost cannot be refunded by you. Enable browser storage and try again.');
  // Nothing can reach the escrow until the proven spend is handed to `announce`, which keeps its bytes for a resend or a forced post. A failure before
  // that (no balance, a proof that could not be made, a cancelled transaction) forgets the row, or it would show a swap that never started. After that it stays.
  let handedOver = false;
  const forget = () => { if (handedOver || earlier) return; try { intentsWrite(short, intentsReadWhole(short).filter((r) => r.escrow !== escrow)); } catch {} };
  try {
    // The intent is also saved on Ethereum before the spend is sent (the router's `announce`, which moves nothing), so it can be recovered from
    // the chain with the wallet alone if this browser's copy is lost: an escrow cannot be refunded without its intent. What is saved is a copy
    // sealed for this wallet (`options.sealOut(intent)` -> { tag, data }, see `swapSeal`), in a record that names no swap: an intent in the open can
    // be run by anyone, at the moment and the price they arrange. It is one transaction from the connected account; when the intent pays another
    // address, `options.publishIntent({ to, refund })` decides (true: save it; false: keep only this browser's copy), and with no such answer the
    // copy is kept here only. (With no `sealOut`, a caller of this module directly, the intent itself is published, as it was.)
    let me = ''; try { me = String(owner()).toLowerCase(); } catch { /* a recovery-phrase account with no wallet connected */ }
    const linked = [intent.to, intent.refund].some((a) => String(a).toLowerCase() !== me);
    let publish = options.announce;
    if (publish == null) publish = !linked ? true : typeof options.publishIntent === 'function' ? await options.publishIntent({ to: intent.to, refund: intent.refund, escrow }) : false;
    // published once the exit's proof is made (a proof that cannot be built pays for no announcement), and before the leader is asked for it
    let published = false;
    const publishNow = async () => {
      if (publish !== true || published) return;   // a proof the leader refuses for its size is made again: the intent is published once
      published = true;
      let hash, record = intent;
      if (typeof options.sealOut === 'function') {
        try { record = sealCarrier(await options.sealOut(intent)); }
        catch (e) { throw said('This browser could not seal the swap details for safekeeping. Nothing was sent.', { cause: e }); }
      }
      try { hash = sentHash(await sendTx({ to: c.calls, data: intentCall('announce', record), value: 0n, label: 'Save a sealed copy of the swap details on Ethereum, so they can be recovered' })); }
      catch (e) { throw said(/cancel|reject|denied/i.test(String(e?.message || e)) ? 'You cancelled publishing the swap details. Nothing was sent.' : 'The swap details could not be published on Ethereum. Nothing was sent.', { cause: e }); }
      if (await txOutcome(hash) === 'reverted') throw said('Ethereum refused the transaction publishing the swap details. Nothing was sent.');
      intentMark(short, escrow, 'announced');
    };
    // `options.handOver({ intent, escrow })` gives the intent to whoever will run it (a keeper), once, at the same moment: a keeper that refuses it ends this with nothing sent
    let given = false;
    const giveNow = async () => { if (given || typeof options.handOver !== 'function') return; await options.handOver({ intent, escrow }); given = true; };
    const posted = await spendTo(wallet, Number(asset), value, escrow, { ...options, maxTip: options.maxTip ?? fee + fee / 4n + 1n, confirm: null, beforePost: async () => { await publishNow(); await giveNow(); handedOver = true; } });
    return { ...posted, intent, escrow, published: publish === true };
  } catch (e) { forget(); throw e; }
}
// → { txHash, outcome }: 'mined' once its receipt says so, null when none came in time (the escrow's balance then says where it stands); a revert throws
async function sendIntent(name, intent, extra = '', label, onSent) {
  const c = requireCalls();
  const data = name === 'refund' ? refundCall(intent, extra) : intentCall(name, intent);
  const txHash = sentHash(await sendTx({ to: c.calls, data, value: 0n, label }));
  try { onSent?.(txHash); } catch { /* a page's progress line never stops the wait */ }
  const outcome = await txOutcome(txHash);
  if (outcome === 'reverted') throw said(name === 'refund' ? 'Ethereum refused the refund, so the funds are still in the escrow. Try again.' : 'Ethereum refused the swap, so the funds are still in the escrow. Try again, or refund it.', { txHash });
  return { txHash, outcome };
}
const executeIntent = (intent, onSent) => sendIntent('execute', intent, '', 'Run the exit-and-call intent', onSent);
const refundIntent = (intent, token = '0x' + '00'.repeat(20), onSent) => sendIntent('refund', intent, token, 'Refund an exit-and-call intent', onSent);

// ───────────── Withdraw as a stablecoin: DAI out, swapped by the router's intent ─────────────
// A Withdraw of DAI can exit to the escrow of an intent whose one call swaps that DAI into USDC, USDT or USDS and pays it to the address typed. Curve's 3pool has no receiver
// argument (the escrow receives, the intent's own sweep forwards it to `to`); Uniswap's SwapRouter02 pays `recipient` directly. PUBLIC by nature (the swap is on Ethereum), and the
// exit's amount is visible: the ordinary withdrawal stays the private-looking one. The mechanism ran on mainnet with real funds (contracts/starfish/script/ProveStableZapOut.s.sol).
const DAI_TOKEN = '0x6B175474E89094C44Da98b954EedeAC495271d0F';
const CURVE_3POOL = '0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7', SWAP_ROUTER02 = '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', QUOTER2 = '0x61fFE014bA17989E743c5F6cB21bF9697530B21e';
// Venues out of DAI. 'curve': one swap on a Curve pool whose four-argument `exchange` pays its caller (the escrow; the intent sweeps it to `to`): the 3pool for USDC and USDT, the USDe/DAI pool for USDe
// (DAI is its coin 1). 'bold': two swaps in the same call list, DAI to USDC on the 3pool and USDC to BOLD on Curve's BOLD/USDC pool. 'uni': Uniswap's SwapRouter02, which pays `recipient` itself.
const STABLE_OUT = Object.freeze({
  usdc: { kind: 'curve', pool: CURVE_3POOL, i: 0n, j: 1n, dec: 12n },
  usdt: { kind: 'curve', pool: CURVE_3POOL, i: 0n, j: 2n, dec: 12n },
  usds: { kind: 'uni', fee: 3000n, dec: 0n },
  usde: { kind: 'curve', pool: '0xF36a4BA50C603204c3FC6d2dA8b78A7b69CBC67d', i: 1n, j: 0n, dec: 0n },
  bold: { kind: 'bold', pool: '0xEFc6516323FbD28e80B85A497B65A86243a54B3E', dec: 0n },
});
// BOLD's first hop (DAI to USDC, 3pool) is floored this tight, and the second hop is sized to that floor: the call list cannot size a later call from an earlier one's result, so the USDC the first hop
// returns above its floor stays in the escrow and is swept to `to` as USDC (about BOLD_HOP1_BPS of the amount: the first hop is quoted that much above its floor; its minimum is one unit because an intent needs a floor above zero on every output, so a first hop that pays exactly its floor leaves nothing to sweep and the run reverts whole, safe, to be run again). The final BOLD floor is the quote of the second hop less BOLD_HOP2_BPS.
const BOLD_HOP1_BPS = 10n, BOLD_HOP2_BPS = 40n;
const OUT_SLIPPAGE_BPS = 50n, OUT_DEADLINE_SECONDS = 6 * 3600;
const outTokenOf = (key) => { const t = configuredContracts()[key]; if (!STABLE_OUT[key] || !/^0x[0-9a-f]{40}$/i.test(String(t || ''))) throw new Error('That token cannot be received here. Nothing was sent.'); return t; };
/// The HIGHEST answer of the endpoints that agreed enough to be heard: a quote that is too low would set too low a floor (a price a sandwich could take), one too high only makes the swap
/// fail its floor, so the dearest is taken. → bigint.
async function readAgreedWord(to, data, nth = 0) {   // (`nth`: which word of the answer is the figure)
  const words = [], from = nth * 64, till = from + 64;
  if (typeof cfg.readEach === 'function') { for (const x of await cfg.readEach(to, `0x${data}`)) if (x != null && strip(x).length >= till) words.push(BigInt(`0x${strip(x).slice(from, till)}`)); }
  else { const x = strip(await read(to, `0x${data}`)); if (x.length >= till) words.push(BigInt(`0x${x.slice(from, till)}`)); }
  if (words.length < (typeof cfg.readEach === 'function' ? quorumNeeded() : 1)) throw new Error('Too few Ethereum endpoints answered for a price. Try again in a minute; nothing was sent.');
  if (words.length === 1) return words[0];
  // A price sets the swap's floor: one endpoint answering high would make the swap revert, one answering low would let it be taken. So the answers
  // must agree (within POOL_AGREE_BPS of their median, at least quorumNeeded() of them), and the lowest of those that agree is taken.
  const sorted = [...words].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), mid = sorted[(sorted.length - 1) >> 1];
  const near = sorted.filter((w) => (w > mid ? w - mid : mid - w) * 10_000n <= mid * POOL_AGREE_BPS);
  if (near.length < quorumNeeded()) throw new Error('The Ethereum endpoints disagree about the swap price. Try again in a minute, or change your endpoints; nothing was sent.');
  return near[0];
}
/// The quote of one Curve pool's own view: `get_dy(i, j, dx)`, the dearest answer of the endpoints that agree.
const curveDy = (pool, i, j, dx) => readAgreedWord(pool, `5e0d443f${word(i)}${word(j)}${word(dx)}`);
/// What `daiWei` of DAI buys of the token, by the venue this page uses for it (Curve's own view, two of them chained for BOLD, or Uniswap's quoter). → bigint (token units).
export async function stableOutQuote(key, daiWei) {
  const r = STABLE_OUT[key], token = outTokenOf(key), dx = BigInt(daiWei);
  if (dx <= 0n) return 0n;
  if (r.kind === 'curve') return curveDy(r.pool, r.i, r.j, dx);
  if (r.kind === 'bold') {
    const usdc = (await curveDy(CURVE_3POOL, 0n, 1n, dx)) * (10000n - BOLD_HOP1_BPS) / 10000n;
    return usdc > 0n ? curveDy(r.pool, 1n, 0n, usdc) : 0n;
  }
  return readAgreedWord(QUOTER2, `c6a5026a${addr(DAI_TOKEN)}${addr(token)}${word(dx)}${word(r.fee)}${word(0)}`);
}
/// Whether the venue is too thin for `daiWei`: a quote more than 2% under par means a partial fill, which the swap would then fail. BOLD is not worth a dollar to the cent (it trades a little above), so its
/// check compares the rate at the full amount with the rate at a tenth of it (a deep pool barely moves). → { quoted, thin }
export async function stableOutCheck(key, daiWei) {
  if (ETH_OUT[key]) return ethOutCheck(key, daiWei);   // to ETH: `daiWei` is the withdrawn coin (wei), DAI or wstETH
  const r = STABLE_OUT[key], dx = BigInt(daiWei), quoted = await stableOutQuote(key, dx);
  if (r.kind !== 'bold') return { quoted, thin: quoted * 10n ** r.dec * 100n < dx * 98n };
  const probe = dx / 10n;
  if (probe <= 0n) return { quoted, thin: false };
  const probeQ = await stableOutQuote(key, probe);
  return { quoted, thin: quoted * probe * 100n < probeQ * dx * 98n };
}
/// The calls and floors of the swap intent for `daiWei` of DAI (the amount the intent asks of its escrow) paid to `to`: the quote less OUT_SLIPPAGE_BPS is the floor.
export async function stableExitPlan(key, to, daiWei) {
  if (ETH_OUT[key]) return ethExitPlan(key, to, daiWei);   // to ETH: `daiWei` is the withdrawn coin (wei), DAI or wstETH
  const r = STABLE_OUT[key], token = outTokenOf(key), dx = BigInt(daiWei);
  const { quoted, thin } = await stableOutCheck(key, dx);
  if (quoted <= 0n) throw new Error('The swap quote came back empty. Nothing was sent.');
  if (thin) throw new Error(`The ${key === 'usde' ? 'USDe' : key.toUpperCase()} pool is too thin for this much right now. Try less, or receive ${key === 'usds' ? 'USDC or USDT' : key === 'usde' || key === 'bold' ? 'USDC, USDT or DAI' : 'DAI'}. Nothing was sent.`);
  if (r.kind === 'curve') {
    const floor = quoted * (10000n - OUT_SLIPPAGE_BPS) / 10000n;
    if (floor <= 0n) throw new Error('The swap quote came back empty. Nothing was sent.');
    return { calls: [{ target: r.pool, value: 0n, token: DAI_TOKEN, amount: dx, push: false, data: `0x3df02124${word(r.i)}${word(r.j)}${word(dx)}${word(floor)}` }], outTokens: [token], minOuts: [floor], swap: { key, quoted, floor } };
  }
  if (r.kind === 'bold') {
    // hop 1 floor = the 3pool's quote less BOLD_HOP1_BPS; hop 2 swaps exactly that floor; the BOLD floor is hop 2's quote less BOLD_HOP2_BPS (about OUT_SLIPPAGE_BPS in all); any USDC above hop 1's floor is swept too
    const usdcIn = (await curveDy(CURVE_3POOL, 0n, 1n, dx)) * (10000n - BOLD_HOP1_BPS) / 10000n;
    const hop2 = usdcIn > 0n ? await curveDy(r.pool, 1n, 0n, usdcIn) : 0n, floor = hop2 * (10000n - BOLD_HOP2_BPS) / 10000n;
    if (usdcIn <= 0n || floor <= 0n) throw new Error('The swap quote came back empty. Nothing was sent.');
    return {
      calls: [
        { target: CURVE_3POOL, value: 0n, token: DAI_TOKEN, amount: dx, push: false, data: `0x3df02124${word(0)}${word(1)}${word(dx)}${word(usdcIn)}` },
        { target: r.pool, value: 0n, token: USDC_TOKEN, amount: usdcIn, push: false, data: `0x3df02124${word(1)}${word(0)}${word(usdcIn)}${word(floor)}` },
      ],
      outTokens: [token, USDC_TOKEN], minOuts: [floor, 1n], swap: { key, quoted: hop2, floor },
    };
  }
  const floor = quoted * (10000n - OUT_SLIPPAGE_BPS) / 10000n;
  if (floor <= 0n) throw new Error('The swap quote came back empty. Nothing was sent.');
  return { calls: [{ target: SWAP_ROUTER02, value: 0n, token: DAI_TOKEN, amount: dx, push: false, data: `0x04e45aaf${addr(DAI_TOKEN)}${addr(token)}${word(r.fee)}${addr(to)}${word(dx)}${word(floor)}${word(0)}` }], outTokens: [], minOuts: [], swap: { key, quoted, floor } };
}
// ───────────── Withdraw as ETH (from DAI or wstETH): swapped by the router's intent ─────────────
// A Withdraw of DAI or wstETH can exit to the escrow of an intent whose one call is SwapRouter02's multicall: an exact-input Uniswap swap to WETH kept by SwapRouter02 (recipient ADDRESS_THIS),
// then all of it unwrapped and paid to `to` as plain ETH, the floor checked on both steps. Routes: wstETH through the wstETH/WETH 0.01% pool (Curve's stETH pools pay within a few thousandths of a
// percent, but need an unwrap to stETH first, and stETH moves a wei or two short); DAI through DAI/USDC 0.01% then USDC/WETH 0.05% (within a few thousandths of a percent of Curve's 3pool then
// Uniswap, and far above the thin DAI/WETH pools at size). Public, like the stable swaps. Fork-tested against the live beta core and the live router:
// contracts/starfish/test/TacitV2CallsEthOutFork.t.sol.
const WSTETH_TOKEN = '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', WETH_TOKEN = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const ROUTER_SELF = `0x${'00'.repeat(19)}02`;   // SwapRouter02's ADDRESS_THIS: the swap's WETH stays in the router for the unwrap that follows in the same multicall
const uniPath = (...hops) => hops.map((h) => (typeof h === 'bigint' ? h.toString(16).padStart(6, '0') : strip(h).toLowerCase())).join('');
// `key` as exitToStable takes it → the asset withdrawn, its token, the Uniswap path to WETH and the note kept with the intent
const ETH_OUT = Object.freeze({
  eth: { asset: 3, token: DAI_TOKEN, symbol: 'DAI', path: uniPath(DAI_TOKEN, 100n, USDC_TOKEN, 500n, WETH_TOKEN), note: 'DAI → ETH' },
  'wsteth-eth': { asset: 4, token: WSTETH_TOKEN, symbol: 'wstETH', path: uniPath(WSTETH_TOKEN, 100n, WETH_TOKEN), note: 'wstETH → ETH' },
});
/// `bytes[]` as the ABI encodes it after a selector whose only argument it is: the offset word, the length, each item's offset, then each item (length and right-padded bytes).
function bytesArrayArg(items) {
  const hexes = items.map((x) => strip(x)), heads = [], tails = [];
  let at = 32n * BigInt(hexes.length);
  for (const h of hexes) {
    const padded = h.padEnd(Math.ceil(h.length / 64) * 64, '0');
    heads.push(word(at)); tails.push(word(h.length / 2) + padded);
    at += 32n + BigInt(padded.length / 2);
  }
  return word(32) + word(hexes.length) + heads.join('') + tails.join('');
}
/// What `wei` of the withdrawn coin pays in ETH along the route (Uniswap's quoter, `quoteExactInput`), the dearest answer of the endpoints that agree. → bigint (wei).
const ethOutQuote = (r, wei) => readAgreedWord(QUOTER2, `cdca1753${word(64)}${word(wei)}${word(r.path.length / 2)}${r.path.padEnd(Math.ceil(r.path.length / 64) * 64, '0')}`);
/// Whether the route is too thin for `wei`: the rate at the full amount more than 2% under the rate at a tenth of it. → { quoted, thin }
async function ethOutCheck(key, wei) {
  const r = ETH_OUT[key], dx = BigInt(wei), quoted = await ethOutQuote(r, dx), probe = dx / 10n;
  if (probe <= 0n) return { quoted, thin: false };
  const probeQ = await ethOutQuote(r, probe);
  return { quoted, thin: quoted * probe * 100n < probeQ * dx * 98n };
}
/// The call and floor of the intent that swaps `wei` of the withdrawn coin (the amount the intent asks of its escrow) and pays the ETH to `to`: the quote less OUT_SLIPPAGE_BPS is the floor.
async function ethExitPlan(key, to, wei) {
  const r = ETH_OUT[key], dx = BigInt(wei), { quoted, thin } = await ethOutCheck(key, dx);
  if (quoted <= 0n) throw new Error('The swap quote came back empty. Nothing was sent.');
  if (thin) throw new Error(`The ${r.symbol} to ETH pools are too thin for this much right now. Try less, or receive ${r.symbol}. Nothing was sent.`);
  const floor = quoted * (10000n - OUT_SLIPPAGE_BPS) / 10000n;
  if (floor <= 0n) throw new Error('The swap quote came back empty. Nothing was sent.');
  // exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum)): the tuple's offset, then its head (path offset 0x80, recipient, amount, floor), then the path
  const swap = `b858183f${word(32)}${word(128)}${addr(ROUTER_SELF)}${word(dx)}${word(floor)}${word(r.path.length / 2)}${r.path.padEnd(Math.ceil(r.path.length / 64) * 64, '0')}`;
  const unwrap = `49404b7c${word(floor)}${addr(to)}`;
  return { calls: [{ target: SWAP_ROUTER02, value: 0n, token: r.token, amount: dx, push: false, data: `0xac9650d8${bytesArrayArg([swap, unwrap])}` }], outTokens: [], minOuts: [], swap: { key, quoted, floor } };
}
/// The token an intent's exit pays its escrow: none for ETH (asset 1, a private swap out of ETH), wstETH for asset 4, else DAI (every other swap here leaves DAI).
const intentToken = (intent) => (BigInt(intent.asset) === 1n ? null : BigInt(intent.asset) === 2n ? ANY_TAC : BigInt(intent.asset) === 4n ? WSTETH_TOKEN : DAI_TOKEN);
/// Withdraws `amount` (value units) of DAI as `key` (usdc, usdt, usds, usde, bold, or eth for plain ETH), or of wstETH as ETH (`key` 'wsteth-eth'), to the Ethereum address `to`. The exit lands in
/// the escrow; the swap runs when `executeIntent` is sent for it (by anyone, after the block lands). What the exit pays above the swap's input, and everything if the intent is never run, goes to
/// `to` (`refund`) in the coin that was withdrawn.
async function exitToStable(wallet, amount, key, to, options = {}) {
  if (!ETH_OUT[key]) outTokenOf(key);
  to = String(to || '').trim();
  const named = WEI_NAME.test(to.toLowerCase()) ? to.toLowerCase() : null;
  if (named) { to = await resolveNameAddress(named); options = { ...options, name: named }; }
  if (!/^0x[0-9a-f]{40}$/i.test(to)) throw new Error('Enter an Ethereum address. Nothing was sent.');
  if (/^0x0{40}$/i.test(to)) throw new Error('That is the zero address: nothing sent to it can be taken out. Nothing was sent.');
  markPayee(to);
  // the same checks as a plain withdrawal: a mistyped checksum, or one of Starfish's own contracts or tokens, is refused before anything is proven
  checkTypedAddress(to);
  await assertPayable(to);
  const e = ETH_OUT[key];
  if (e) return exitAndCall(wallet, e.asset, amount, { bounty: 0n, calls: [], outTokens: [], minOuts: [], to, refund: to, deadline: BigInt(now() + OUT_DEADLINE_SECONDS), note: e.note, plan: (wei) => ethExitPlan(key, to, wei) }, options);
  return exitAndCall(wallet, 3, amount, { bounty: 0n, calls: [], outTokens: [], minOuts: [], to, refund: to, deadline: BigInt(now() + OUT_DEADLINE_SECONDS), note: `DAI → ${key.toUpperCase()}`, plan: (dai) => stableExitPlan(key, to, dai) }, options);
}
// ───────────── Withdraw as any token ─────────────
// The exit lands in an escrow whose one call is `swap(relay)` on the helper TacitV2LiveRoute: the relay alone chooses the route, from whatever aggregator quotes
// best at the moment the swap runs, and the router holds the run to this intent's floor and address. The floor is set HERE, from Uniswap's quoter through the
// wallet's own endpoints, so it does not rest on the relay's word; a token those pools do not price is refused.
const ANY_SLIP_BPS = 300n;
const ANY_FEES = Object.freeze([100n, 500n, 3000n, 10000n]);
const ANY_TO_WETH = Object.freeze({ 1: [WETH_TOKEN], 2: [WETH_TOKEN], 3: [DAI_TOKEN, 100n, USDC_TOKEN, 500n, WETH_TOKEN], 4: [WSTETH_TOKEN, 100n, WETH_TOKEN] });
// TAC has no Uniswap v3 market: a price of it, either way against ETH, is read from the one TAC/ETH band of the Precision pool the app pins (two endpoints
// agreeing), and the ETH side is priced on to or from the other coin on v3. The route the relay runs may be any that pays at least the floor.
const ANY_TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
const PRECISION_LENS = '0x000000bad3a2fa57ed74fa06000573ccddf6b7fb', PRECISION_TAC_POOL = '0x0155358241411db868ba714ae7c83a27087e3d6e';
const QUOTE_BEST_SEL = '2adaa389', TOKEN_OF_SEL = 'bae667bc';
const NO_ADDR = '0x' + '00'.repeat(20);
async function tacPoolQuote(tokenIn, wei) {
  // quoteBest(ETH, TAC, sender, tokenIn, amount, 0, scan): → (pool, amountOut, …)
  const data = `0x${QUOTE_BEST_SEL}${addr(NO_ADDR)}${addr(ANY_TAC)}${addr(NO_ADDR)}${addr(tokenIn)}${word(wei)}${word(0)}${word(128)}`;
  const out = (x) => (typeof x === 'string' && x.length >= 130 && sameAddr(`0x${strip(x).slice(24, 64)}`, PRECISION_TAC_POOL) ? BigInt(`0x${strip(x).slice(64, 128)}`) : 0n);
  if (typeof cfg.readEach !== 'function') return out(await read(PRECISION_LENS, data).catch(() => null));
  const all = (await cfg.readEach(PRECISION_LENS, data)).map(out).filter((x) => x > 0n).sort((x, y) => (x < y ? -1 : 1));
  if (quorumNeeded() === 1) return all[0] ?? 0n;
  for (let i = 0; i + 1 < all.length; i++) if ((all[i + 1] - all[i]) * 10_000n <= all[i] * SWAP_AGREE_BPS) return all[i];   // (the lower of the two: the floor errs low)
  return 0n;
}
const ANY_LIVE_SEL = '0x03438dd0';   // swap(address)
const sameAddr = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const anyRoute = () => { const a = String(configuredContracts().liveRoute || '').toLowerCase(); return /^0x[0-9a-f]{40}$/.test(a) && !/^0x0{40}$/.test(a) ? a : ''; };
// Many tokens have their market on Uniswap v2, whose router quotes a pair from its reserves. Those know nothing of a token that keeps a share of each transfer, and a floor set from them could never
// be paid, so such a price counts only for a token that Uniswap's own detector (it borrows a little from the pair, looks at what arrived and passes it on) says arrives whole, or within ANY_TAX_BPS of it.
const V2_ROUTER = '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D', FEE_DETECTOR = '0xbc708B192552e19A088b4C4B8772aEeA83bCf760', ANY_TAX_BPS = 50n;
async function arrivesWhole(token) {
  const data = `0xaa3ad4e4${addr(token)}${addr(WETH_TOKEN)}${word(10000)}`, each = typeof cfg.readEach === 'function';   // validate(token, WETH, amount)
  const said = (each ? await cfg.readEach(FEE_DETECTOR, data) : [await read(FEE_DETECTOR, data).catch(() => null)]).filter((x) => x != null && strip(x).length >= 320).map(strip);
  const at = (h, i) => BigInt(`0x${h.slice(i * 64, i * 64 + 64)}`);   // (what a buy keeps in bps, a sale, whether any transfer keeps some, whether passing it on failed, whether a sale did)
  return said.length >= (each ? quorumNeeded() : 1) && said.every((h) => at(h, 0) <= ANY_TAX_BPS && at(h, 2) === 0n && at(h, 3) === 0n);
}
async function v2Quote(token, eth) {
  const [out, whole] = await Promise.all([readAgreedWord(V2_ROUTER, `d06ca61f${word(eth)}${word(64)}${word(2)}${addr(WETH_TOKEN)}${addr(token)}`, 3), arrivesWhole(token)]);   // getAmountsOut(eth, [WETH, token])
  return whole ? out : 0n;
}
/// What `wei` of the withdrawn coin buys of `token` on Uniswap v3: the best of the routes through each fee tier. `wide`: the routes through USDC and the token's Uniswap v2 pair too.
/// `among`: only these of them, by name; `seen`, a Map, is told what each one pays. → bigint (the token's base units)
async function anyOutQuote(asset, token, wei, wide = false, { among = null, seen = null } = {}) {
  if (Number(asset) !== 2 && sameAddr(token, ANY_TAC)) {
    // buying TAC: the coin in ETH first (ETH is that already), then what the pool gives for it
    const eth = Number(asset) === 1 ? BigInt(wei) : await anyOutQuote(asset, WETH_TOKEN, wei);
    return eth > 0n ? tacPoolQuote(NO_ADDR, eth) : 0n;
  }
  if (Number(asset) === 2) {
    const eth = await tacPoolQuote(ANY_TAC, wei);
    if (eth <= 0n || sameAddr(token, WETH_TOKEN)) return eth;
    wei = eth;
  }
  const head = ANY_TO_WETH[Number(asset)], paths = [];
  for (const f of ANY_FEES) paths.push(uniPath(...head, f, token));
  if (head.length > 1 && sameAddr(token, WETH_TOKEN)) paths.push(uniPath(...head));   // (the way to WETH itself: what a buy of TAC is first turned into)
  if (Number(asset) === 3) for (const f of [100n, 500n]) paths.push(uniPath(DAI_TOKEN, f, token), uniPath(DAI_TOKEN, 100n, USDC_TOKEN, f, token));
  if (wide && !sameAddr(token, WETH_TOKEN)) {
    if (!sameAddr(token, USDC_TOKEN)) for (const f of ANY_FEES) paths.push(uniPath(...(Number(asset) === 3 ? [DAI_TOKEN, 100n, USDC_TOKEN] : [...head, 500n, USDC_TOKEN]), f, token));
    paths.push('v2');
  }
  const v2 = async () => v2Quote(token, head.length > 1 ? await ethOutQuote({ path: uniPath(...head) }, wei) : BigInt(wei));
  const ways = [...new Set(paths)].filter((p) => !among || among.includes(p));
  const got = await Promise.allSettled(ways.map((path) => (path === 'v2' ? v2() : ethOutQuote({ path }, wei))));
  return got.reduce((best, r, i) => { const pays = r.status === 'fulfilled' ? r.value : 0n; seen?.set(ways[i], pays); return pays > best ? pays : best; }, 0n);
}
// Tokens that one pool of Uniswap v3 was seen not to carry: looked at in all their markets from the first look on.
const ANY_WIDE = new Set();
/// → { quoted, tenth, floor, thin, ways }: `tenth` is what a tenth of it buys, `thin` when the full amount gets a rate more than 2% under that (and then `ways`, for `anyOutMost`: the routes that
/// paid most, for the amount and for the tenth). `once`: the first look alone, for a caller that only takes a good answer and asks for the rest itself.
export async function anyOutCheck(asset, token, wei, { once = false } = {}) {
  const dx = BigInt(wei), pair = `${Number(asset)}>${String(token).toLowerCase()}`;
  if (!ANY_TO_WETH[Number(asset)] || !/^0x[0-9a-f]{40}$/i.test(String(token))) throw new Error('That swap cannot be made here. Nothing was sent.');
  if (dx <= 0n) return { quoted: 0n, tenth: 0n, floor: 0n, thin: false };
  const seen = [new Map(), new Map()];
  const look = (wide) => Promise.all([anyOutQuote(asset, token, dx, wide, { seen: seen[0] }), dx / 10n > 0n ? anyOutQuote(asset, token, dx / 10n, wide, { seen: seen[1] }) : 0n]);
  const says = ([quoted, tenth]) => ({ quoted, tenth, floor: quoted * (10000n - ANY_SLIP_BPS) / 10000n, thin: thinAt(dx, quoted, tenth) });
  const first = await look(ANY_WIDE.has(pair)), said = says(first), near = [...seen[0].keys()];
  if (once || (said.floor > 0n && !said.thin)) return said;
  // No one pool of Uniswap v3 carries it: its other markets are looked at, and the first ones once more, for a read that failed can only make a price look worse than it is.
  const more = await look(true), last = says(first.map((x, i) => (more[i] > x ? more[i] : x)));
  const top = (m, n) => [...m].filter(([, pays]) => pays > 0n).sort((a, b) => (a[1] > b[1] ? -1 : 1)).slice(0, n).map(([way]) => way);
  const ways = [...new Set([...top(seen[0], 1), ...top(seen[1], 2)])];
  if (ways.some((way) => !near.includes(way))) ANY_WIDE.add(pair);
  return last.thin ? { ...last, ways } : last;
}
const thinAt = (dx, pays, tenth) => tenth > 0n && pays * (dx / 10n) * 100n < tenth * dx * 98n;
// Sizes each a cube root of ten under the last: the third one down from any of them is its tenth, so eight quotes of a route say of six sizes whether it carries them.
const ANY_STEPS = Object.freeze([1_000_000n, 464_159n, 215_443n]);
const anySize = (dx, i) => dx * ANY_STEPS[i % 3] / (ANY_STEPS[0] * 10n ** BigInt(Math.floor(i / 3)));
/// For `wei` that `anyOutCheck` found too thin, as `was` says: about the most of it that the same routes carry, held a little inside the 2%, as the pools are looked at once more when the swap is sent.
/// → bigint, 0n where they do not carry a ten-thousandth of it, null where the nodes did not say. (A look at every route may still know better, so the amount is put to `anyOutCheck` before it is used.)
export async function anyOutMost(asset, token, wei, was) {
  const dx = BigInt(wei), pays = new Map([[dx, was.quoted], [dx / 10n, was.tenth]]), size = [dx], most = 0.017;
  const ask = (xs) => Promise.all([...new Set(xs)].filter((x) => x > 0n && !pays.has(x)).map(async (x) => { pays.set(x, await anyOutQuote(asset, token, x, true, { among: was.ways })); }));
  // what the size costs: how far the rate of `x` is under the rate of its tenth, as a part of one
  const costs = (x, tenth) => { const a = pays.get(x) ?? 0n, b = pays.get(tenth) ?? 0n; return a > 0n && b > 0n && x > 0n ? 1 - Number(a * tenth * 1_000_000n / (b * x)) / 1e6 : 1; };
  // (down to a hundredth of it; where they carry none of those either, to a ten-thousandth)
  let k = -1;
  for (const last of [9, 15]) {
    while (size.length <= last) size.push(anySize(dx, size.length));
    await ask(size);
    k = size.findIndex((x, i) => i > 0 && i + 3 < size.length && costs(x, size[i + 3]) <= most);
    if (k > 0) break;
  }
  if (k < 0) return size.slice(-3).some((x) => pays.get(x) > 0n) ? 0n : null;
  // the limit is between this size and the one above it: where the cost would reach it, if it grew evenly between them, and half way there
  const low = Math.max(costs(size[k], size[k + 3]), 1e-4), high = costs(size[k - 1], size[k + 2]), step = Number(size[k - 1]) / Number(size[k]);
  const part = high > low ? Math.min(Math.max(Math.log(most / low) / Math.log(high / low), 0), 1) : 0;
  const between = [0.97 * step ** part, step ** (part / 2)].filter((m) => m > 1.05).map((m) => size[k] * BigInt(Math.round(m * 1e6)) / 1_000_000n);
  await ask(between.flatMap((x) => [x, x / 10n]));
  return between.find((x) => costs(x, x / 10n) <= most) ?? size[k];
}
async function exitToAny(wallet, asset, amount, out, to, options = {}) {
  asset = Number(asset);
  const helper = anyRoute(), relay = String(options.keeper?.relay || '').toLowerCase(), bounty = BigInt(options.keeper?.bounty ?? 0), token = String(out?.token || '').toLowerCase();
  const source = { 1: null, 2: ANY_TAC, 3: DAI_TOKEN, 4: WSTETH_TOKEN }[asset];
  if (!helper || source === undefined) throw new Error('That swap cannot be made here yet. Nothing was sent.');
  if (!/^0x[0-9a-f]{40}$/.test(token) || /^0x0{40}$/.test(token) || (source && sameAddr(token, source)) || sameAddr(token, helper)) throw new Error('That token cannot be received here. Nothing was sent.');
  if (!/^0x[0-9a-f]{40}$/.test(relay) || bounty <= 0n) throw new Error('The relay\'s terms for the swap could not be read. Nothing was sent.');
  if (bounty / UNIT > feeCap(asset, BigInt(amount))) throw said(`Running this swap costs ${assetValue(asset, bounty / UNIT, 6)} ${tokenName(asset)} at this gas price, more than this wallet pays for a swap of this size. Try a larger amount, or wait for gas to come down. Nothing was sent.`);
  to = String(to || '').trim();
  const named = WEI_NAME.test(to.toLowerCase()) ? to.toLowerCase() : null;
  if (named) { to = await resolveNameAddress(named); options = { ...options, name: named }; }
  if (!/^0x[0-9a-f]{40}$/i.test(to)) throw new Error('Enter an Ethereum address. Nothing was sent.');
  if (/^0x0{40}$/i.test(to) || sameAddr(to, helper)) throw new Error('Nothing sent to that address can be taken out. Nothing was sent.');
  markPayee(to);
  checkTypedAddress(to);
  await assertPayable(to);
  // (the chain may one day pay TAC as another token: the pool priced above is the old one's, so no swap is made of it then)
  if (asset === 2 && !sameAddr(`0x${(await readWordQuorum(V2_CONTRACTS.chain, `${TOKEN_OF_SEL}${assetWord(2n)}`)).slice(24)}`, ANY_TAC)) throw new Error('TAC cannot be swapped to another token here any more. Nothing was sent.');
  const symbol = String(out.symbol || 'token').slice(0, 12), decimals = Number(out.decimals);
  const meta = { token, symbol, decimals, relay };
  return exitAndCall(wallet, asset, amount, {
    bounty, calls: [], outTokens: [], minOuts: [], to, refund: to, canceller: relay, deadline: BigInt(now() + SWAP_DEADLINE_SECONDS),
    note: `${tokenName(asset)} \u2192 ${symbol}`, keep: { live: meta },
    plan: async (wei) => {
      const spend = BigInt(wei) - bounty;
      if (spend <= 0n) throw said(`That is too little to swap: running the swap costs ${assetValue(asset, bounty / UNIT, 6)} ${tokenName(asset)} right now. Nothing was sent.`);
      const { quoted, floor, thin } = await anyOutCheck(asset, token, spend);
      if (floor <= 0n) throw new Error(`There is no price for ${symbol} to hold this swap to. Nothing was sent.`);
      if (thin) throw new Error(`The ${symbol} pools are too thin for this much right now. Try less. Nothing was sent.`);
      Object.assign(meta, { quoted: String(quoted), floor: String(floor) });
      return {
        calls: [{ target: helper, value: source ? 0n : spend, token: source || '0x' + '00'.repeat(20), amount: source ? spend : 0n, push: false, data: `${ANY_LIVE_SEL}${addr(relay)}` }],
        outTokens: [token], minOuts: [floor], swap: { key: 'any', quoted, floor, symbol, decimals, token },
      };
    },
  }, {
    ...options, announce: false,
    handOver: async ({ intent }) => options.handOver?.({ intent }),
  });
}
// ───────────── Swap in private: one coin out, another back in through a deposit box ─────────────
// A swap between two of the pool's coins with no Ethereum account in it. The coin held exits to the escrow of an intent whose one call is a Uniswap route (SwapRouter02) into the other coin, paid
// straight to a deposit box of this wallet's own keys; that box is then completed into a deposit like any other (`completeBox`), so the bought coin is private again. What the swap leaves of the
// exit's coin, and all of it if the swap is never run, goes to the same key's box of the coin that left, which completes back in the same way. Box n of this flow is the wallet's box at index
// SWAP_BASE + n, one n for each swap: the keys alone find every box again, and no two swaps share an address. A keeper (the relay) runs the intent for its `bounty`, which the run itself pays in the
// exit's coin; with no keeper the connected wallet runs it. On Ethereum it shows that someone swapped this much, not who, and not where the coin came from or goes inside the pool.
// Fork-tested against the live beta core, router and boxes, for all six pairs: contracts/starfish/test/TacitV2CallsSwapBackFork.t.sol.
const SWAP_BASE = 0x53570000;
const SWAP_ASSETS = Object.freeze([1, 3, 4]);
const SWAP_TOKEN = Object.freeze({ 1: null, 3: DAI_TOKEN, 4: WSTETH_TOKEN });
// The floor under the quote. The swap runs once the exit's block has landed, twenty minutes or more after the quote, and the price moves meanwhile: the run pays the price of its own moment,
// and the floor is only the least it may pay. A pair whose price moves (ETH or wstETH against DAI) gets 3%: on mainnet a 1% floor was passed by a fall of ETH between the quote and the block,
// and a swap past its floor waits out its deadline and comes back less the fees, which is worse for its owner than a run a little under the quote. wstETH against ETH (one coin and its staked
// form) gets 1%. A price past the floor fails the run whole, and it is run again when the price is back.
const SWAP_SLIP_MOVING = 300n, SWAP_SLIP_STAKED = 100n;
const SWAP_PAIRS = Object.freeze({
  '3>1': { path: uniPath(DAI_TOKEN, 100n, USDC_TOKEN, 500n, WETH_TOKEN), slip: SWAP_SLIP_MOVING },
  '4>1': { path: uniPath(WSTETH_TOKEN, 100n, WETH_TOKEN), slip: SWAP_SLIP_STAKED },
  '1>3': { path: uniPath(WETH_TOKEN, 500n, USDC_TOKEN, 100n, DAI_TOKEN), slip: SWAP_SLIP_MOVING },
  '1>4': { path: uniPath(WETH_TOKEN, 100n, WSTETH_TOKEN), slip: SWAP_SLIP_STAKED },
  '3>4': { path: uniPath(DAI_TOKEN, 100n, USDC_TOKEN, 500n, WETH_TOKEN, 100n, WSTETH_TOKEN), slip: SWAP_SLIP_MOVING },
  '4>3': { path: uniPath(WSTETH_TOKEN, 100n, WETH_TOKEN, 500n, USDC_TOKEN, 100n, DAI_TOKEN), slip: SWAP_SLIP_MOVING },
});
// How long a swap may wait to run. Its exit lands in a few minutes; a price past the floor is tried again until then, and after it the coin that left goes back to its box.
const SWAP_DEADLINE_SECONDS = 2 * 3600;
const swapPair = (from, to) => { const p = SWAP_PAIRS[`${Number(from)}>${Number(to)}`]; if (!p) throw new Error('Those two coins cannot be swapped here. Nothing was sent.'); return p; };
/// The pairs a private swap takes, as [from, to] asset numbers.
export const swapPairs = () => Object.keys(SWAP_PAIRS).map((k) => k.split('>').map(Number));
/// What `wei` of one coin buys of the other along the route (Uniswap's quoter), the floor a swap would be held to, and whether the route is too thin for it (the rate at the full amount more
/// than 2% under the rate at a tenth of it). → { quoted, floor, thin } in the bought coin's base units.
export async function swapOutCheck(from, to, wei) {
  const p = swapPair(from, to), dx = BigInt(wei);
  if (dx <= 0n) return { quoted: 0n, floor: 0n, thin: false };
  const quoted = await ethOutQuote(p, dx), probe = dx / 10n;
  const thin = probe > 0n ? quoted * probe * 100n < (await ethOutQuote(p, probe)) * dx * 98n : false;
  return { quoted, floor: quoted * (10000n - p.slip) / 10000n, thin };
}
/// The call and floor of the intent that swaps `wei` of `from` into `to` and pays it to `box`. Into ETH the route ends in WETH kept by SwapRouter02 and unwrapped to the box in the same multicall;
/// into a token the route pays the box itself. Out of ETH the call carries the ETH (SwapRouter02 wraps it); out of a token the escrow approves exactly the amount for the call.
async function swapPlan(from, to, box, wei) {
  const dx = BigInt(wei), { quoted, floor, thin } = await swapOutCheck(from, to, dx);
  if (quoted <= 0n || floor <= 0n) throw new Error('The swap quote came back empty. Nothing was sent.');
  if (thin) throw new Error(`The ${tokenName(Number(from))} to ${tokenName(Number(to))} pools are too thin for this much right now. Try less. Nothing was sent.`);
  return { calls: [swapCall(from, to, box, dx, floor)], outTokens: [], minOuts: [], swap: { key: `${Number(from)}>${Number(to)}`, quoted, floor } };
}
/// The one call of a swap's intent: `dx` of `from` along the pair's route, `floor` the least of `to` it may pay, to `box`. (Also what a swap found again on Ethereum
/// is checked against, byte for byte: `swapMetaOf`.)
function swapCall(from, to, box, dx, floor) {
  const p = swapPair(from, to);
  const path = p.path.padEnd(Math.ceil(p.path.length / 64) * 64, '0');
  const exactInput = (recipient) => `b858183f${word(32)}${word(128)}${addr(recipient)}${word(dx)}${word(floor)}${word(p.path.length / 2)}${path}`;
  const data = Number(to) === 1 ? `0xac9650d8${bytesArrayArg([exactInput(ROUTER_SELF), `49404b7c${word(floor)}${addr(box)}`])}` : `0x${exactInput(box)}`;
  return Number(from) === 1
    ? { target: SWAP_ROUTER02, value: BigInt(dx), token: `0x${'00'.repeat(20)}`, amount: 0n, push: false, data }
    : { target: SWAP_ROUTER02, value: 0n, token: SWAP_TOKEN[Number(from)], amount: BigInt(dx), push: false, data };
}
/// Whether `intent` is a swap of this wallet's own, from the keys alone, and if so its record (`swap`, as `swapPrivate` keeps it). `boxes`: this wallet's swap
/// addresses, lower case -> { n, asset }. It is one when it pays one slot's box of another coin, refunds that slot's box of the coin that leaves, and its one call
/// is exactly the call this wallet builds for that pair, amount and floor (the floor is read out of the call, then the call is built again and compared).
function swapMetaOf(wallet, intent, boxes) {
  try {
    const from = Number(BigInt(intent.asset)), pay = boxes.get(String(intent.to).toLowerCase()), back = boxes.get(String(intent.refund).toLowerCase());
    if (!pay || !back || pay.n !== back.n || back.asset !== from || pay.asset === from || !SWAP_PAIRS[`${from}>${pay.asset}`]) return null;
    if (intent.calls?.length !== 1 || intent.outTokens?.length || intent.minOuts?.length) return null;
    const call = intent.calls[0], dx = from === 1 ? BigInt(call.value) : BigInt(call.amount), data = strip(call.data).toLowerCase();
    if (dx <= 0n || dx + BigInt(intent.bounty) > BigInt(intent.amount)) return null;
    const at = data.indexOf(word(dx));   // `exactInput` names the amount, then the floor
    if (at < 0) return null;
    const floor = BigInt(`0x${data.slice(at + 64, at + 128) || '0'}`);
    if (floor <= 0n) return null;
    const built = swapCall(from, pay.asset, intent.to, dx, floor), same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
    if (strip(built.data).toLowerCase() !== data || !same(built.target, call.target) || !same(built.token, call.token) || built.value !== BigInt(call.value) || built.amount !== BigInt(call.amount) || call.push) return null;
    const relay = /^0x0{40}$/i.test(String(intent.canceller || '')) ? null : String(intent.canceller).toLowerCase();
    const meta = { v: 1, n: pay.n, from, to: pay.asset, toBox: String(intent.to).toLowerCase(), fromBox: String(intent.refund).toLowerCase(), bounty: String(intent.bounty), relay,
      units: String(BigInt(intent.amount) / UNIT), quoted: String(floor), floor: String(floor), found: true };
    return swapMetaOk(wallet, meta, intent) ? meta : null;
  } catch { return null; }
}
/// For a browser that kept nothing (another device, cleared storage): this wallet's swaps that are still on their way, found again from Ethereum and the keys
/// alone. The relay publishes each swap it takes (the router's `Announced`); the ones that pay this wallet's swap addresses are read back, checked against their
/// escrows and against the call this wallet builds, and kept, so the page's runner takes each from where it stands. -> how many were found that were not kept.
async function swapRecover(wallet, seal = null) {
  const short = wallet.shortAddress();
  let top = Number(storageGet(swapNextKey(short)) || 0);
  if (!Number.isSafeInteger(top) || top < 0) top = 0;
  for (const r of intentsRead(short)) if (Number.isSafeInteger(r.swap?.n)) top = Math.max(top, r.swap.n + 1);
  const slots = Math.min(0xffff, Math.max(SWAP_RECOVER_SLOTS, top + 32)), boxes = new Map();
  for (let n = 0; n < slots; n++) for (const a of SWAP_ASSETS) boxes.set(hex(wallet.boxAt(SWAP_BASE + n, a)).toLowerCase(), { n, asset: a });
  const had = new Set(intentsRead(short).map((r) => String(r.escrow).toLowerCase()));
  // only swaps still on their way: the escrow holds the exit, or may yet (its time has not run out). One that is over has nothing left to find here: a coin it
  // left at a one-time address is found by `swapScan`.
  // (a record in the open is anyone's to write, and a past swap's addresses are public: one counts only when its escrow holds the coin. A copy this wallet's key
  // opened is its own, and counts while its exit may still land.)
  const live = async ({ escrow, intent, swap, sealed }) => !!swap && !had.has(escrow) && ['ready', 'refundable', 'short', ...(sealed ? ['waiting'] : [])].includes((await intentStatus({ escrow, intent, status: 'saved' })).state);
  // the sealed copies: each slot's tag, from the keys, and the copy published under it opened with that slot's key
  let unseal = null;
  if (seal) {
    const tags = new Map();
    for (let n = 0; n < slots; n++) tags.set((await seal.tag(n)).toLowerCase(), n);
    unseal = async (record) => {
      const n = tags.get(String(record.to).toLowerCase());
      return n == null || record.calls?.length !== 1 ? null : seal.open(n, record.calls[0].data);
    };
  }
  const found = await recoverIntents(wallet, { addresses: [...boxes.keys()], swapOf: (intent) => swapMetaOf(wallet, intent, boxes), only: live, unseal });
  return found.length;
}
// ───────────── A swap's intent, sealed for its owner ─────────────
// A swap's intent is all anyone needs to run it, and whoever runs it chooses the moment: with the intent in the open, a trader can push the pools, run the swap at
// its floor and trade back, and the owner is paid the floor where the market would have paid more. So the intent is not published. What goes on Ethereum for the
// keys to find again (the relay sends it, `announce` on the router) is a copy only this wallet opens: the intent's ABI bytes, packed and filled out to one size,
// under AES-256-GCM with a key made from the wallet's seed and the swap's slot, in a record shaped like an intent that names no swap and is addressed to a tag made
// the same way. The record tells nobody which swap it is, what it buys or where it pays: every pair's copy is the same length. Slot n's key and tag:
// HMAC-SHA256(seed, label ‖ chain binding ‖ n), as an exit's salt is made.
const SWAP_SEAL_LABEL = 'tacit-starfish-swap-seal-v1', SWAP_TAG_LABEL = 'tacit-starfish-swap-tag-v1', SWAP_SEAL_VERSION = 1;
// (sizes, in bytes: what is sealed is filled out to SEAL_FILL, or past it to the next SEAL_STEP, so a swap's copy is 476 bytes whichever pair it is; an intent
// of more than SEAL_INTENT_MAX, or a copy of more than SEAL_COPY_MAX, is refused when it is made, so one is never saved that would not open again)
const SEAL_FILL = 448, SEAL_STEP = 64, SEAL_INTENT_MAX = 16_384, SEAL_COPY_MAX = 4096;
// (the slot of the copies an account saves itself, for a withdrawal that is swapped on its way out: above every swap slot. One tag for all an account sends,
// made with that account's address: the account is the sender each time, so the tag joins nothing that is not joined already, and two accounts' copies are
// not joined by it.)
const OUT_SEAL_SLOT = 0xffffffff;
/// What goes on Ethereum for a sealed copy: a record in the router's `Announced` shape that names no swap, addressed to the copy's tag, its one call's data the copy.
const sealCarrier = (seal) => {
  if (!/^0x[0-9a-f]{40}$/i.test(String(seal?.tag || '')) || !/^0x([0-9a-f]{2})+$/i.test(String(seal?.data || ''))) throw new Error('a sealed copy is a tag and its bytes');
  const none = `0x${'00'.repeat(20)}`;
  return { asset: `0x${word(0)}`, amount: 0n, bounty: 0n, calls: [{ target: none, value: 0n, token: none, amount: 0n, push: false, data: seal.data }], outTokens: [], minOuts: [], to: seal.tag, refund: seal.tag, deadline: 0n, nonce: 0n, canceller: none };
};
async function swapSealMac(rootB, chainId, lander, label, n, account = null) {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error('A swap slot is a whole number below 2^32.');
  const te = new TextEncoder(), subtle = (globalThis.crypto || cfg.crypto).subtle;
  const binding = new Uint8Array(await subtle.digest('SHA-256', concat(te.encode('tacit-v2-chain'), bytes(word(chainId), 32), bytes(lander, 20))));
  const seed = seedFromRoot(rootB);
  try {
    const key = await subtle.importKey('raw', seed, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const k4 = new Uint8Array(4); new DataView(k4.buffer).setUint32(0, n);
    return new Uint8Array(await subtle.sign('HMAC', key, concat(te.encode(label), binding, k4, ...(account ? [bytes(account, 20)] : []))));
  } finally { seed.fill?.(0); }
}
// (`account`: for a copy an account saves itself, the tag is made with that account too, so copies sent from two accounts of one wallet are not joined by it)
const swapSealTag = async (rootB, chainId, lander, n, account = null) => hex((await swapSealMac(rootB, chainId, lander, SWAP_TAG_LABEL, n, account)).slice(0, 20));
const swapSealKey = async (rootB, chainId, lander, n) => (globalThis.crypto || cfg.crypto).subtle.importKey('raw', await swapSealMac(rootB, chainId, lander, SWAP_SEAL_LABEL, n), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
// An intent's ABI bytes are mostly zeros (padding): a run of zeros is written as a zero byte and its length (1 to 255), every other byte as itself.
function packZeros(b) {
  const out = [];
  for (let i = 0; i < b.length; i++) {
    if (b[i] !== 0) { out.push(b[i]); continue; }
    let run = 1;
    while (i + 1 < b.length && b[i + 1] === 0 && run < 255) { i++; run++; }
    out.push(0, run);
  }
  return Uint8Array.from(out);
}
function unpackZeros(b, most = SEAL_INTENT_MAX) {
  const out = [];
  for (let i = 0; i < b.length; i++) {
    if (b[i] !== 0) { out.push(b[i]); continue; }
    const run = b[++i];
    if (!run) throw new Error('a sealed swap is malformed');
    for (let k = 0; k < run; k++) out.push(0);
    if (out.length > most) throw new Error('a sealed swap is too long');
  }
  return Uint8Array.from(out);
}
/// The sealed copy of `intent` for swap slot `n`: { tag, data }, what the relay is handed to publish. A fresh nonce each time, so a copy made again differs.
/// What is sealed: the version, the packed intent's length (two bytes), the packed intent, then zeros up to the one size. (`account`: see `swapSealTag`.)
async function swapSeal(rootB, chainId, lander, n, intent, account = null) {
  const subtle = (globalThis.crypto || cfg.crypto).subtle, iv = (globalThis.crypto || cfg.crypto).getRandomValues(new Uint8Array(12));
  const whole = bytes(encodeIntent(intent));
  if (whole.length > SEAL_INTENT_MAX) throw new Error('This swap is too large to seal a copy of.');
  const packed = packZeros(whole), body = 3 + packed.length;
  const size = body <= SEAL_FILL ? SEAL_FILL : Math.ceil(body / SEAL_STEP) * SEAL_STEP;
  if (packed.length > 0xffff || 12 + size + 16 > SEAL_COPY_MAX) throw new Error('This swap is too large to seal a copy of.');
  const plain = new Uint8Array(size);
  plain[0] = SWAP_SEAL_VERSION; plain[1] = packed.length >> 8; plain[2] = packed.length & 255; plain.set(packed, 3);
  const sealed = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(SWAP_SEAL_LABEL) }, await swapSealKey(rootB, chainId, lander, n), plain));
  return { tag: await swapSealTag(rootB, chainId, lander, n, account), data: hex(concat(iv, sealed)) };
}
/// A sealed copy opened with slot `n`'s key: the intent, or null when it is not this wallet's, was changed, or is malformed.
async function swapUnseal(rootB, chainId, lander, n, data) {
  try {
    const all = bytes(data);
    if (all.length < 12 + 16 + 3 || all.length > SEAL_COPY_MAX) return null;
    const subtle = (globalThis.crypto || cfg.crypto).subtle;
    const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12), additionalData: new TextEncoder().encode(SWAP_SEAL_LABEL) }, await swapSealKey(rootB, chainId, lander, n), all.slice(12)));
    if (plain[0] !== SWAP_SEAL_VERSION) return null;
    const len = (plain[1] << 8) | plain[2];
    if (3 + len > plain.length) return null;
    return decodeIntent(hexOfBytes(unpackZeros(plain.slice(3, 3 + len))));
  } catch { return null; }
}
const SWAP_RECOVER_SLOTS = 96;
/// The three boxes of swap slot `n` and where each stands on Ethereum: what it holds of its coin, and whether it was ever completed or reclaimed (`epoch` above zero).
async function swapSlotState(wallet, n) {
  const c = configuredContracts(), i = SWAP_BASE + n;
  return Promise.all(SWAP_ASSETS.map(async (a) => {
    const box = hex(wallet.boxAt(i, a));
    const [held, epoch] = await Promise.all([publicHeld(a, null, null, box), readWordQuorum(c.boxes, `${BOX_SEL.epoch}${addr(hex(wallet.boxOwner(i, a)))}${assetWord(a)}`)]);
    return { n, index: i, asset: a, box, held: BigInt(held.have), moved: BigInt(`0x${epoch}`) > 0n };
  }));
}
const swapNextKey = (short) => `tacit-v2-swap-next:${short}`;
/// The first swap slot never used: past every slot a swap kept in this browser took, and one whose boxes Ethereum says hold nothing and never moved.
async function swapSlot(wallet) {
  const short = wallet.shortAddress();
  let n = 0;
  for (const r of intentsRead(short)) if (Number.isSafeInteger(r.swap?.n)) n = Math.max(n, r.swap.n + 1);
  const kept = Number(storageGet(swapNextKey(short)) || 0);
  if (Number.isSafeInteger(kept) && kept > n) n = kept;
  for (let tries = 0; tries < 64 && n < 0xffff; tries++, n++) {
    if (!(await swapSlotState(wallet, n)).some((b) => b.held > 0n || b.moved)) return n;
  }
  throw new Error('No unused swap address was found. Try again in a moment. Nothing was sent.');
}
/// The boxes of this wallet's swap slots that hold a coin now, found from the keys alone (for a browser that kept nothing): slots in order, until eight in a row were
/// never used (a swap that did not start leaves its slot unused, so a few in a row can sit before one that was), and past every slot this browser knows of.
async function swapScan(wallet, { most = 1024, gap = 8 } = {}) {
  const found = [], short = wallet.shortAddress();
  let top = Number(storageGet(swapNextKey(short)) || 0);
  if (!Number.isSafeInteger(top) || top < 0) top = 0;
  for (const r of intentsRead(short)) if (Number.isSafeInteger(r.swap?.n)) top = Math.max(top, r.swap.n + 1);
  for (let n = 0, misses = 0; n < most && (misses < gap || n < top); n++) {
    const boxes = await swapSlotState(wallet, n);
    for (const b of boxes) if (b.held > 0n) found.push(b);
    misses = boxes.some((b) => b.held > 0n || b.moved) ? 0 : misses + 1;
  }
  return found;
}
/// Refuses a swap whose bought coin the pool has no room for under its cap: it would wait in its box until there is room.
async function swapRoom(to, wei) {
  const chain = await chainPool(Number(to), 'deposit');
  if (chain.cap == null || BigInt(chain.cap) === (1n << 64n) - 1n) return;
  const room = BigInt(chain.cap) > BigInt(chain.pool) ? BigInt(chain.cap) - BigInt(chain.pool) : 0n;
  if (BigInt(wei) / UNIT > room) throw said(`Starfish has room for ${assetValue(Number(to), room, 6)} ${tokenName(Number(to))} right now, less than this swap would bring in. Try less. Nothing was sent.`);
}
/// Whether a swap's kept record is this wallet's own and its intent's: its two boxes are the ones the keys give for its slot, and the intent pays them.
function swapMetaOk(wallet, m, intent) {
  try {
    if (!m || m.v !== 1 || !Number.isSafeInteger(m.n) || m.n < 0 || m.n >= 0xffff || !SWAP_PAIRS[`${m.from}>${m.to}`]) return false;
    const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
    return same(m.toBox, hex(wallet.boxAt(SWAP_BASE + m.n, m.to))) && same(m.fromBox, hex(wallet.boxAt(SWAP_BASE + m.n, m.from))) && same(intent.to, m.toBox) && same(intent.refund, m.fromBox);
  } catch { return false; }
}
/// Swaps `amount` (value units, as `send`) of `from` into `to`, both coins of the pool, and brings it back in private. `options.keeper` ({ relay, bounty }: the relay's address and what
/// it asks, in the base units of `from`, to run the swap) and `options.handOver({ intent, escrow })` (gives the keeper the intent before the spend is sent; a keeper that refuses ends it with
/// nothing sent) make it run with no Ethereum account; without them the connected wallet runs it with `executeIntent` once the exit's block has landed. → { intent, escrow, swap, ...posted }.
async function swapPrivate(wallet, from, amount, to, options = {}) {
  from = Number(from); to = Number(to);
  swapPair(from, to);
  requireCalls();
  assertOpenForDeposits();   // the bought coin comes back in as a deposit
  if (typeof wallet.boxAt !== 'function' || typeof wallet.boxOwner !== 'function') throw new Error('This build of the Starfish wallet has no deposit boxes on this deployment. Nothing was sent.');
  const keeper = options.keeper || null;
  if (keeper && (!/^0x[0-9a-f]{40}$/i.test(String(keeper.relay || '')) || !/^\d+$/.test(String(keeper.bounty ?? '')))) throw new Error('The relay\'s terms for the swap could not be read. Nothing was sent.');
  const bounty = keeper ? BigInt(keeper.bounty) : 0n;
  // what the relay asks to run it is held to the wallet's cap on any relay's fee (a twentieth of the amount, or the coin's floor), whatever the relay names
  if (bounty / UNIT > feeCap(from, BigInt(amount))) throw said(`Running this swap costs ${assetValue(from, bounty / UNIT, 6)} ${tokenName(from)} at this gas price, more than this wallet pays for a swap of this size. Try a larger amount, or wait for gas to come down. Nothing was sent.`);
  const n = await swapSlot(wallet), index = SWAP_BASE + n;
  const toBox = hex(wallet.boxAt(index, to)), fromBox = hex(wallet.boxAt(index, from));
  // (`units`: what was typed, and `est`: what the page said would land, are for the page's own row. `tip`, `tipBack`: what the relay asked, when the swap was
  // made, to bring a coin in from its one-time address, the bought one and the one that left: what it asks later is held to these)
  const num = (k) => (/^\d+$/.test(String(options[k] ?? '')) ? { [k]: String(options[k]) } : {});
  // (`arrive`: the relay takes deposits prepared ahead for what the swap pays, and brings it in itself)
  const meta = { v: 1, n, from, to, toBox, fromBox, bounty: String(bounty), relay: keeper ? String(keeper.relay).toLowerCase() : null, units: String(amount), ...num('est'), ...num('tip'), ...num('tipBack'), ...(keeper?.arrive ? { arrive: 1 } : {}) };
  const r = await exitAndCall(wallet, from, amount, {
    bounty, calls: [], outTokens: [], minOuts: [], to: toBox, refund: fromBox, canceller: keeper ? keeper.relay : undefined, deadline: BigInt(now() + SWAP_DEADLINE_SECONDS),
    note: `${tokenName(from)} \u2192 ${tokenName(to)}`, room: 'tight', keep: { swap: meta },
    plan: async (wei) => {
      if (bounty >= BigInt(wei)) throw said(`That is too little to swap: running the swap costs ${assetValue(from, bounty / UNIT, 6)} ${tokenName(from)} right now. Nothing was sent.`);
      const plan = await swapPlan(from, to, toBox, BigInt(wei) - bounty);
      await swapRoom(to, plan.swap.quoted);
      Object.assign(meta, { quoted: String(plan.swap.quoted), floor: String(plan.swap.floor) });
      return plan;
    },
  }, {
    ...options, announce: false, activityKind: 'swap',
    // the keeper is handed the intent to run and, with it, the owner's sealed copy to publish (`swapSeal`): never the intent itself in the open
    handOver: typeof options.handOver !== 'function' ? undefined : async ({ intent, escrow }) => {
      let seal = null;
      if (typeof options.seal === 'function') {
        try { seal = await options.seal(n, intent); }
        catch (e) { throw said('This browser could not seal the swap\'s record for safekeeping. Nothing was sent.', { cause: e }); }
      }
      return options.handOver({ intent, escrow, seal });
    },
  });
  storageSet(swapNextKey(wallet.shortAddress()), String(n + 1));
  return { ...r, swap: meta };
}
/// Where a swap stands, from Ethereum alone: its escrow (as `intentStatus`), then the two boxes of its slot. `stage`: 'leaving' (the exit's block has not landed), 'ready' (the escrow holds the
/// exit: the swap can run), 'arrived' (the bought coin is in its box: complete it), 'returned' (the swap did not run and the coin that left is in its box: complete it), 'refundable' (time ran out
/// with the exit still in its escrow), 'short' (the escrow holds less than the swap needs), 'done' (nothing of it is left on Ethereum). A box counts as holding the swap's coin from half of what
/// was expected: the few units a swap leaves behind, or dust someone sent, are not it.
async function swapStatus(row) {
  const m = row.swap;
  if (!m) throw new Error('That is not a swap of this page.');
  markBox(m.toBox); markBox(m.fromBox);
  const [st, got, back] = await Promise.all([intentStatus(row), publicHeld(m.to, null, null, m.toBox), publicHeld(m.from, null, null, m.fromBox)]);
  const floor = BigInt(m.floor || 0), asked = BigInt(row.intent.amount), has = BigInt(got.have), kept = BigInt(back.have);
  const stage = floor > 0n && has * 2n >= floor ? 'arrived' : kept * 2n >= asked ? 'returned'
    : st.state === 'ready' || st.state === 'refundable' || st.state === 'short' ? st.state : st.state === 'waiting' ? 'leaving' : 'done';
  return { stage, got: has, back: kept, escrow: st };
}
/// Writes what a page learned of a swap into its kept record (the deposit that completes it, when it was last tried): `patch` is merged into the row's `swap`.
function swapMark(short, escrow, patch) {
  const rows = intentsReadWhole(short), i = rows.findIndex((r) => r.escrow === escrow);
  if (i < 0 || !rows[i].swap) return false;
  rows[i] = { ...rows[i], swap: { ...rows[i].swap, ...patch } };
  return intentsWrite(short, rows);
}
/// Where a stored intent stands: the exit's coin its escrow holds (a read by quorum), compared with what it asks for.
// What an escrow holds counts what the core credited it but did not send (the router pulls that first). An empty escrow is done once the router
// says its intent ran (`ran`, so a swap finished from another page or browser shows as done too), or once its deadline has passed: nothing is left
// to press then, and if its block lands later the escrow holds funds again and it shows as one to refund.
async function intentStatus(row) {
  const c = configuredContracts(), esc = addr(markPayee(row.escrow)), token = intentToken(row.intent);
  const [held, owed] = await Promise.all([
    token ? readWordQuorum(token, `70a08231${esc}`) : readWordQuorum(MULTICALL3, `4d2301cc${esc}`),   // (ETH: Multicall3's getEthBalance, a read like the others)
    readWordQuorum(c.chain, `${OWED_SELECTOR}${assetWord(BigInt(row.intent.asset))}${esc}`).catch(() => '0'),
  ]);
  const have = BigInt(`0x${held}`) + BigInt(`0x${strip(owed) || '0'}`);
  const asked = BigInt(row.intent.amount), late = BigInt(now()) > BigInt(row.intent.deadline);
  let ran = false;
  if (have === 0n && !late && /^0x[0-9a-f]{40}$/i.test(String(c.calls || ''))) ran = BigInt(`0x${await readWordQuorum(c.calls, `${RAN_SELECTOR}${esc}`)}`) !== 0n;
  const state = have === 0n && (row.status === 'done' || ran || late) ? 'done' : have >= asked && !late ? 'ready' : have > 0n && late ? 'refundable' : have > 0n ? 'short' : 'waiting';
  return { state, have, asked };
}
const OWED_SELECTOR = 'a7bd6f1b', RAN_SELECTOR = 'abbdf9af';   // owed(bytes32,address) on the core, ran(address) on the router
/// Whether the spend that was to fill an intent's escrow was refused, or went nowhere, by this wallet's own record of it (one posted, or with no answer yet, may still land).
const exitRefused = (short, escrow) => pendingRead(short).some((x) => x.kind === 'send' && String(x.recipient || '').toLowerCase() === String(escrow).toLowerCase() && ['refused', 'unsent'].includes(x.status) && !noAnswer(x) && !x.posting && !postedOut(x));
/// Where a kept intent stands for this wallet: `intentStatus`, with `unsent` when nothing is on its way to its escrow.
async function intentStands(short, row) {
  const st = await intentStatus(row);
  return st.state === 'waiting' && (row.unsent === true || exitRefused(short, row.escrow)) ? { ...st, unsent: true } : st;
}
/// Lets go of a send that did not go (refused, or had by no leader) and is not posted either: its bytes go, and an intent it was to fill says from now on that nothing is on its way.
function dismissRow(short, id) {
  const p = pendingRead(short).find((x) => String(x.id) === String(id));
  if (p?.kind === 'send' && ['refused', 'unsent'].includes(p.status) && !noAnswer(p) && !p.forcedTx && p.forcedIn == null && !p.forcedLost) {
    pendingDrop(short, p.id);
    try {
      const rows = intentsReadWhole(short), at = rows.findIndex((r) => String(r.escrow).toLowerCase() === String(p.recipient || '').toLowerCase());
      if (at >= 0) { rows[at] = { ...rows[at], unsent: true }; intentsWrite(short, rows); }
    } catch { /* the swap's own row stays as it was */ }
  }
  dropRow(activityStore(), short, id);
}
function intentMark(short, escrow, status) {
  const rows = intentsReadWhole(short);
  const i = rows.findIndex((r) => r.escrow === escrow);
  if (i >= 0) { rows[i] = { ...rows[i], status }; intentsWrite(short, rows); }
}
// ───────────── Deposit boxes: completing and reclaiming ─────────────
// What a box's owner signs names the boxes contract's `epoch(owner, asset)`, which moves with every completion and reclaim of that box, so it is read just before
// signing and passed to the wasm wallet. The alpha's boxes contract was deployed before the epoch: nothing is read there, and the wasm wallet signs its older messages.
const ALPHA = Object.freeze({ chainId: 1, chain: '0x0000000000000c9e1d42cbd694a1dd3715e22d83', boxes: '0x000000000000405778dce503380cfc52cd3b4116' });
const BOX_SEL = Object.freeze({ epoch: '4397f764', complete: '6cb392d2', reclaim: '4c66168c' });
const onAlpha = (what) => Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1) === ALPHA.chainId && String(configuredContracts()[what] || '').toLowerCase() === ALPHA[what];
async function boxEpoch(wallet, index, asset, road = null) {
  wallet.boxAt?.(index, asset); wallet.boxOwner?.(index, asset);   // (both are noted before anything is read for this box)
  if (onAlpha('boxes')) return 0n;
  if (typeof wallet.boxOwner !== 'function') throw new Error('This build of the Starfish wallet cannot sign for a deposit box on this deployment. Nothing was signed.');
  const at = `${BOX_SEL.epoch}${addr(hex(wallet.boxOwner(index, asset)))}${assetWord(asset)}`;
  let e;
  if (road) {
    // `road(to, data)` reads in place of the page's own nodes: the read names a box, and a caller may have to keep it on one route
    const w = String(await road(configuredContracts().boxes, `0x${strip(at)}`));
    if (!/^0x[0-9a-f]{64}$/i.test(w)) throw new Error('Ethereum could not be read just now. Nothing was signed.');
    e = BigInt(w);
  } else e = BigInt(`0x${await readWordQuorum(configuredContracts().boxes, at)}`);
  if (e >= 1n << 64n) throw new Error('The boxes contract named an epoch this page does not expect. Nothing was signed.');
  return e;
}
const sigTail = (sig) => word(65) + strip(sig).padEnd(192, '0');
function completeCall(asset, call, spent, refund, tip, tipTo, validUntil) {
  return `0x${BOX_SEL.complete}${assetWord(asset)}${addr(hex(call.owner()))}${word(spent.depositShares())}${word(spent.depositAmount())}${wordBytes(hex(spent.body()))}${addr(hex(refund))}${word(tip)}${addr(hex(tipTo))}${word(validUntil)}${word(320)}${sigTail(hex(call.signature()))}`;
}
function reclaimBoxCall(asset, call, token, to, validUntil) {
  return `0x${BOX_SEL.reclaim}${assetWord(asset)}${addr(hex(call.owner()))}${addr(hex(token))}${addr(hex(to))}${word(validUntil)}${word(192)}${sigTail(hex(call.signature()))}`;
}
function boxIndexOf(index) {
  const i = Number(index);
  if (!Number.isSafeInteger(i) || i < 0 || i >= 0xffffffff) throw new Error('Name the deposit box by its index. Nothing was signed.');
  return i;
}
/// Completes box `index` of `asset` into a deposit of `amount` (value units). The spend goes to the node first and the signed `complete` call to Ethereum after it, as `deposit` does.
/// `options`: refund (default the connected account), tip (base units of the asset's token, default 0), tipTo (default whoever sends the call), submit (sends the signed call in place
/// of the connected wallet and answers its transaction hash; an error it marks `ambiguous` may still have been sent, so the spend's record is kept).
/// A price mark as a completion carries it: a 16-bit mantissa, then an 8-bit shift. Zero for none.
function packMark(mark) {
  const m = BigInt(mark || 0);
  let shift = 0n;
  while (m >> shift > 0xffffn) shift++;
  return ((m >> shift) << 8n) | shift;
}
async function completeBox(wallet, index, asset, amount, options = {}) {
  assertOpenForDeposits();
  const i = boxIndexOf(index), id = Number(asset), value = BigInt(amount);
  if (value <= 0n || value >= 1n << 64n) throw new Error('Enter a positive amount.');
  const refund = options.refund ? bytes(options.refund, 20) : refundAddress();
  const tip = BigInt(options.tip ?? 0), tipTo = options.tipTo ? bytes(options.tipTo, 20) : ZERO20;
  const [feeQuote, chain] = await Promise.all([leaderRead(readV2Fee()), chainPool(id, 'deposit')]);
  const terms = termsFor(id, chain.pool, chain.shares), f = feeEntry(feeQuote, id);
  const fee = BigInt(f.depositFee ?? terms.feeForTip(BigInt(f.tip ?? 0), false) ?? 0);
  const shares = terms.bought(value, depositRoomBps(id, chain));
  if (shares <= fee) throw said(`The amount is too small for the ${assetValue(id, terms.paidOut(fee))} ${tokenName(id)} node fee.`);
  const feeUnits = checkFee(terms, id, fee, value, options);
  await confirmSpend(options, { kind: 'complete-box', asset: tokenName(id), amount: String(value), fee: String(feeUnits), tip: String(tip), refund: hex(refund) });
  const epoch = await boxEpoch(wallet, i, id, options.read);
  // boxes that trade to complete take the pool price the owner saw, packed above the time (`options.priceMark`: the contract's `priceMark`)
  const validUntil = BigInt(now() + 1800) | (packMark(options.priceMark) << 40n);
  let call = null;
  const { spent } = await proveFitting(() => {
    call = wallet.completeBox(i, terms, shares, value, fee, refund, tip, tipTo, validUntil, epoch);
    return call.spent();
  }, options);
  const short = wallet.shortAddress();
  saveCounters(wallet, short);
  const data = completeCall(id, call, spent, refund, tip, tipTo, validUntil);
  const quiet = { ...options, onStage: (stage, info) => { if (stage !== 'accepted') options.onStage?.(stage, info); } };
  const posted = await announce(spent, { ...quiet, short, pending: { asset: id, amount: String(value), lands: String(terms.paidOut(shares - fee)), kind: 'deposit', reclaim: { asset: assetWord(id), shares: String(spent.depositShares()), amount: String(spent.depositAmount()), body: hex(spent.body()), refund: hex(refund) } } }, false);
  let txHash;
  try { txHash = options.submit ? await options.submit(data) : await sendTx({ to: configuredContracts().boxes, data, value: 0n, label: `Complete a Starfish ${tokenName(id)} deposit box` }); }
  catch (e) {
    if (!options.submit) sendFailed(e, short, posted.pending.id, id);
    if (e?.ambiguous) throw e;
    pendingDrop(short, posted.pending.id);
    throw said(e.message, { dropped: true, droppedId: posted.pending.id, cause: e });
  }
  addRow(activityStore(), short, { id: posted.pending.id, kind: 'deposit', asset: id, units: String(terms.paidOut(shares - fee)), at: Date.now(), txHash: sentHash(txHash), marks: marksOf(spent.payload()) });
  options.onStage?.('accepted', { ...posted.pending, receipt: posted, txHash });
  const receipt = await waitReceipt(posted.pending, { ...options, short });
  return { ...posted, receipt, txHash };
}
/// A deposit of box `index` of `asset` made ready and sent nowhere: the box's signed `complete` call and the proven spend that takes that deposit in, for whoever
/// is to send it later (the swap relay, once a swap has paid the box: dapp/starfish/wallet/swap.js). It is completeBox up to the point where anything leaves:
/// the box is not read, no node is told and no row is made. `options`: refund, tip (base units), tipTo, validUntil (unix seconds). → { data, payload, amount, lands }.
async function prepareBox(wallet, index, asset, amount, options = {}) {
  assertOpenForDeposits();
  const i = boxIndexOf(index), id = Number(asset), value = BigInt(amount);
  if (value <= 0n || value >= 1n << 64n) throw new Error('Enter a positive amount.');
  const refund = bytes(options.refund, 20), tip = BigInt(options.tip ?? 0), tipTo = bytes(options.tipTo, 20), validUntil = BigInt(options.validUntil);
  const [feeQuote, chain] = await Promise.all([leaderRead(readV2Fee()), chainPool(id, 'deposit')]);
  const terms = termsFor(id, chain.pool, chain.shares), f = feeEntry(feeQuote, id);
  const fee = BigInt(f.depositFee ?? terms.feeForTip(BigInt(f.tip ?? 0), false) ?? 0);
  const shares = terms.bought(value, depositRoomBps(id, chain));
  if (shares <= fee) throw said(`The amount is too small for the ${assetValue(id, terms.paidOut(fee))} ${tokenName(id)} node fee.`);
  checkFee(terms, id, fee, value, options);
  const epoch = await boxEpoch(wallet, i, id, options.read);
  let call = null;
  const { spent } = await proveFitting(() => {
    call = wallet.completeBox(i, terms, shares, value, fee, refund, tip, tipTo, validUntil, epoch);
    return call.spent();
  }, options);
  saveCounters(wallet, wallet.shortAddress());
  return { data: completeCall(id, call, spent, refund, tip, tipTo, validUntil), payload: hex(spent.payload()), amount: String(value), lands: String(terms.paidOut(shares - fee)) };
}
/// Sends box `index` of `asset`'s whole balance of `token` (default ETH) to `to`, which is named by the caller and signed by the box's owner.
async function reclaimBox(wallet, index, asset, to, options = {}) {
  const i = boxIndexOf(index), id = Number(asset);
  // a typed address is held to its checksum and kept off the pool's own contracts, as Send and Withdraw hold it: what a box pays to a wrong one is gone
  const raw = typeof to === 'string' ? to.trim() : '';
  if (/^0x[0-9a-f]{40}$/i.test(raw)) { checkTypedAddress(raw); await assertPayable(raw); }
  const dest = bytes(to, 20), token = options.token ? bytes(options.token, 20) : ZERO20;
  await confirmSpend(options, { kind: 'reclaim-box', asset: tokenName(id), to: hex(dest), token: hex(token) });
  const epoch = await boxEpoch(wallet, i, id, options.read);
  const validUntil = BigInt(now() + 1800);
  const call = wallet.reclaimBox(i, id, token, dest, validUntil, epoch);
  return { txHash: await sendTx({ to: configuredContracts().boxes, data: reclaimBoxCall(id, call, token, dest, validUntil), value: 0n, label: 'Reclaim a Starfish deposit box' }) };
}
// ───────────── Freezing a chain that stopped serving its queue ─────────────
// The beta chain judges `freeze(bytes,uint256)` on the deadline of the queue entry it is given (an index already reached, so 0, reads as the oldest unreached one), and a
// later entry can fall due before the oldest, so a user names their own. The alpha's is `freeze(bytes)` and judges the oldest alone.
const FREEZE_SEL = Object.freeze({ alpha: 'bb11fb62', beta: 'b317d5ae', queueDone: '67e41467', queued: '16049ddf', forcedBy: '04dc98f0' });
const FREEZE_SCAN = 256n;
function freezeCall(stateBytes, entry = null) {
  const b = strip(stateBytes), tail = word(b.length / 2) + b.padEnd(padTo32(b.length / 2) * 2, '0');
  return entry == null ? `0x${FREEZE_SEL.alpha}${word(32)}${tail}` : `0x${FREEZE_SEL.beta}${word(64)}${word(entry)}${tail}`;
}
/// The unreached queue entries `who` posted, oldest first (the oldest FREEZE_SCAN unreached and the newest FREEZE_SCAN are looked at).
async function ownQueued(chain, who) {
  const [done, queued] = (await Promise.all([read(chain, `0x${FREEZE_SEL.queueDone}`), read(chain, `0x${FREEZE_SEL.queued}`)])).map((x) => readWord(x));
  const at = new Set();
  for (let j = done; j < queued && j < done + FREEZE_SCAN; j++) at.add(j);
  for (let j = queued - 1n; j >= done && j >= queued - FREEZE_SCAN; j--) at.add(j);
  const list = [...at].sort((x, y) => (x < y ? -1 : 1)), own = [];
  for (let k = 0; k < list.length; k += 16) {
    const part = list.slice(k, k + 16);
    const by = await Promise.all(part.map((j) => read(chain, `0x${FREEZE_SEL.forcedBy}${word(j)}`)));
    part.forEach((j, n) => { if (`0x${strip(by[n]).slice(-40)}`.toLowerCase() === who) own.push(j); });
  }
  return own;
}
/// Freezes the chain for its exodus, on the state bytes the node serves (the contract checks them against its own `state`, so the node is not trusted for them). On the beta the call is
/// tried (eth_call) on `options.entry` when given, otherwise on the oldest unreached entry and then on each of the connected account's own, and the first the chain takes is sent.
async function freezeChain(options = {}) {
  const chain = configuredContracts().chain, alpha = onAlpha('chain'), chainId = Number(cfg.chainId ?? 1);
  const valid = (x) => /^0x([0-9a-f]{2})+$/i.test(String(x || ''));
  let stateBytes = options.stateBytes;
  if (stateBytes == null) {
    // the alpha's node gives the bytes as they are; on the beta each answer is held to the contract's `state` (a stale or wrong one is passed over),
    // and with no leader giving them, or `options.fromEthereum`, the page rebuilds them from Ethereum's own block records
    if (alpha) stateBytes = (await v2Fetch('/exodus'))?.stateBytes;
    else stateBytes = hex((await exodusState(chain, chainId, options.fromEthereum ? [] : await exodusAskers(), options)).state);
  }
  if (!valid(stateBytes)) throw new Error('The Starfish chain\'s state could not be read just now. Nothing was sent.');
  let tries;
  if (alpha) tries = [null];
  else if (options.entry != null && String(options.entry).trim() !== '') {
    if (!/^\d+$/.test(String(options.entry).trim())) throw new Error('Enter the posted spend’s number, or leave it empty. Nothing was sent.');
    tries = [BigInt(String(options.entry).trim())];
  } else {
    let who = null; try { who = owner(); } catch {}
    tries = [0n, ...(who ? await ownQueued(chain, who) : [])];
  }
  for (const entry of tries) {
    const data = freezeCall(stateBytes, entry);
    try { await read(chain, data); }
    catch (e) {
      if (e?.revert) continue;
      throw new Error('Ethereum could not be asked whether the chain can be frozen. Nothing was sent.');
    }
    return { txHash: await sendTx({ to: chain, data, value: 0n, label: 'Freeze the Starfish chain for recovery' }), entry: entry == null ? null : String(entry) };
  }
  throw new Error(alpha || options.entry == null ? 'The chain cannot be frozen yet: no posted spend has waited long enough, or the chain just changed. Nothing was sent.' : 'The Starfish chain cannot be frozen on that entry now. Nothing was sent.');
}
// The SPX page's key-recoverable exit (dapp/spx/tide-lp.js): the most shares, up to what `value` units buy, whose payout at `terms` is `r` modulo `mod` (the payout carries the exit's
// reference block, so a device with nothing kept can rebuild the exit box's terms). -> { shares, paid, heldShares, heldUnits }: what is held back stays in the change note. Null when no
// payout that small has the residue. The payout only falls as the shares do, so the first match going down is the largest.
// The exit an SPX-page exit box takes from `value` units (the key-recoverable exit, dapp/spx/tide-lp.js planLeave): the largest payout P under what the whole of `value` pays out
// with P = r (mod `mod`), paid by the fewest shares that pay exactly P (the shares that would pay no more stay in the change note). The payout only grows with the shares
// (block/src/lib.rs paid_out: worth less a rounded-up 10 bps), so the fewest shares paying at least P are found by halving. A rate of q units a share reaches only every q-th
// payout: with `mod` prime, some P of the residue is reached within q laps, and `laps` caps the search. -> { shares, paid, heldShares, heldUnits } or null (too small)
function trimExit(terms, value, mod, r, laps = 64n) {
  if (mod <= 0n || r < 0n || r >= mod) throw new Error('A residue is below its modulus.');
  const pay = (x) => BigInt(terms.paidOut(x));
  const full = BigInt(terms.bought(value, 0n)), fullPaid = full > 0n ? pay(full) : 0n;
  for (let P = fullPaid - (((fullPaid - r) % mod) + mod) % mod, i = 0n; P > 0n && i < laps; P -= mod, i++) {
    let lo = 1n, hi = full;
    while (lo < hi) { const mid = (lo + hi) / 2n; if (pay(mid) >= P) hi = mid; else lo = mid + 1n; }
    if (pay(lo) === P) return { shares: lo, paid: P, heldShares: full - lo, heldUnits: fullPaid - P };
  }
  return null;
}
const EXIT_SALT_LABEL = 'tacit-v2-lp-exit-salt';
async function exitSaltOf(rootB, chainId, lander, k) {
  const n = Number(k);
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error('An exit salt index is a whole number below 2^32.');
  const te = new TextEncoder(), subtle = (globalThis.crypto || cfg.crypto).subtle;
  const binding = new Uint8Array(await subtle.digest('SHA-256', concat(te.encode('tacit-v2-chain'), bytes(word(chainId), 32), bytes(lander, 20))));
  const seed = seedFromRoot(rootB);
  try {
    const key = await subtle.importKey('raw', seed, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const k4 = new Uint8Array(4); new DataView(k4.buffer).setUint32(0, n);
    return hex(new Uint8Array(await subtle.sign('HMAC', key, concat(te.encode(EXIT_SALT_LABEL), binding, k4))));
  } finally { seed.fill?.(0); }
}
function adapter(root) {
  const rootKey = keyOf(root);
  const sealChain = () => Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1);
  // the sealed copy of an intent this account saves on Ethereum itself (a withdrawal swapped on its way out): made once the wallet is ready, so `lander` is set
  const sealOut = (intent) => swapSeal(rootBytes(root), sealChain(), lander, OUT_SEAL_SLOT, intent, owner());
  let lander = null;
  let wallet = null;
  const ready = initWallet(aheadHere()?.info).then(async (info) => {
    lander = info.chain;
    wallet = markingBoxes(new Wallet(seedFromRoot(rootBytes(root)), BigInt(cfg.chainId || globalThis.__tacitV2?.chainId || 1), bytes(info.chain, 20), bytes(info.tac || ZERO20, 20), bytes(info.switchedTac || ZERO20, 20), bytes(info.dai || ZERO20, 20), bytes(info.wsteth || ZERO20, 20), bytes(info.boxes, 20), info.boxHash));
    const short = wallet.shortAddress();
    restoreCounters(wallet, short);
    scanOf(wallet).cache = await makeScanCache({ root: rootBytes(root), chainId: Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1), core: info.chain, short }).catch(() => null);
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
        storage = store();
        if (!storage?.getItem || !storage?.setItem) throw unavailable();
        // Recover the shared box counter from every asset record, including a prior interrupted write.
        const cached = new Map();
        let nextBox = Number(w.counters()[1]);
        for (const a of assetList()) {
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
          if (/^0x[0-9a-f]{40}$/i.test(kept)) return markBox(kept);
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
    // what the connected Ethereum wallet holds of what a deposit pays with: { symbol, decimals, have } (token units)
    held: (asset, kind, payToken) => publicHeld(Number(asset), kind || null, payToken || null),
    // what a deposit box (or any address) holds of an asset: { symbol, decimals, have }
    boxHeld: (asset, address) => publicHeld(Number(asset), null, null, markBox(address)),
    sendable: async (asset) => sendable(await use(), asset),
    // the fee limit a card checks before its button (`checkFee` above): the cap for an amount, and the smallest amount a fee passes on
    resolveName: (name) => resolveNameAddress(name),
    feeLimit: (asset, amount) => feeCap(asset, amount),
    feeMinimum: (asset, units) => feeMinimum(asset, units),
    // what an exit of `value` units of an asset pays out (the wallet's own arithmetic at the pool's rate now), for a page that fixes a payout's floor before it asks for the exit
    exitPays: async (asset, value) => { const { terms } = await poolTerms(await use(), Number(asset)); try { return BigInt(terms.paidOut(terms.bought(BigInt(value), 0n))); } finally { terms.free?.(); } },
    notes: async () => json((await use()).notes()),
    // the SPX page's key-recoverable exit (`trimExit`, `exitSaltOf` above): the shares an exit of `value` units keeps so its payout is `r` modulo `mod`, and the exit box salt `k`
    exitTrim: async (asset, value, mod, r) => { const { terms } = await poolTerms(await use(), Number(asset)); try { return trimExit(terms, BigInt(value), BigInt(mod), BigInt(r)); } finally { terms.free?.(); } },
    exitSalt: async (k) => { await use(); return exitSaltOf(rootBytes(root), Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1), lander, k); },
    view: async () => view(await use()),
    // whether a block this wallet has scanned took in the deposit with this body (the swap page's hop: it sends only once its own deposit has landed)
    depositSeen: async (body) => { const w = await use(); await scanWallet(w); const want = strip(body).toLowerCase(); return [...(scannedInputs.get(w) || [])].some((x) => x.startsWith('deposit:') && strip(x.slice(8)).toLowerCase() === want); },
    // a send that did not go is over once its row is dismissed: its saved bytes go with it
    dismiss: async (id) => dismissRow((await use()).shortAddress(), id),
    // the Tide Pool's zap-in: ETH or the pair's token buys LP and deposits it, in one transaction (zapDeposit above)
    zapDeposit: async (asset, units, o = {}) => { const w = await use(); const r = await zapDeposit(w, Number(asset), BigInt(units), o); saveCounters(w, w.shortAddress()); return r; },
    deposit: async (asset, amount, chainOrOptions) => { const w = await use(); const o = typeof chainOrOptions === 'object' ? chainOrOptions : {}; const r = await deposit(w, Number(asset), BigInt(amount), o); saveCounters(w, w.shortAddress()); return r; },
    pending: async ({ onStage } = {}) => { const w = await use(); return reconcilePending(w, { onStage }).catch(() => pendingRead(w.shortAddress()).filter((x) => !x.shelved)); },
    // lets the user clear a send the node says is still queued (a node that answers so for ever keeps every later send refused): the record
    // goes, and the spend, if it lands after all, is read from the blocks as any other
    clearPending: async (id = null) => { const w = await use(), short = w.shortAddress(); for (const r of pendingRead(short)) if (id == null || String(r.id) === String(id)) pendingDrop(short, r.id); return pendingRead(short); },
    pendingIncoming: async (options) => pendingIncoming(await use(), options),
    send: async (asset, amount, recipient, options = {}) => send(await use(), Number(asset), BigInt(amount), recipient, options),
    combine: async (asset, options = {}) => combine(await use(), Number(asset), options),
    force: async (payload, options) => force(await use(), payload, options),
    frozen: async () => { await use(); return chainFrozen(); },
    // exit and call (beta chain, behind `__tacitV2.exitAndCall`): see the block above `adapter`
    exitAndCall: async (asset, amount, fields, options = {}) => exitAndCall(await use(), Number(asset), BigInt(amount), fields, { sealOut, ...options }),
    executeIntent: async (intent, onSent) => executeIntent(intent, onSent),
    refundIntent: async (intent, token, onSent) => refundIntent(intent, token, onSent),
    intents: async () => intentsRead((await use()).shortAddress()),
    exitToStable: async (amount, key, to, options = {}) => exitToStable(await use(), BigInt(amount), key, to, { sealOut, ...options }),
    exitToAny: async (asset, amount, out, to, options = {}) => exitToAny(await use(), asset, BigInt(amount), out, to, options),
    intentStatus: async (row) => intentStands((await use()).shortAddress(), row),
    recoverIntents: async (options = {}) => {
      const w = await use();
      // (the copies this account saved itself are under its own tag: with no account connected there is none to look under, and only records in the open are read)
      let me = null; try { me = owner(); } catch { /* a recovery-phrase account with no wallet connected */ }
      const tag = me ? (await swapSealTag(rootBytes(root), sealChain(), lander, OUT_SEAL_SLOT, me)).toLowerCase() : null;
      return recoverIntents(w, { ...(tag ? { unseal: (record) => (String(record.to).toLowerCase() === tag && record.calls?.length === 1 ? swapUnseal(rootBytes(root), sealChain(), lander, OUT_SEAL_SLOT, record.calls[0].data) : null) } : {}), ...options });
    },
    exportIntents: async () => exportIntents(await use()),
    importIntents: async (text) => importIntents(await use(), text),
    intentMark: async (escrow, status) => intentMark((await use()).shortAddress(), escrow, status),
    // a swap between two of the pool's coins that comes back in private (see `swapPrivate`): the swap itself, where one stands, the boxes the keys find, and what a page notes of one
    swapPrivate: async (from, amount, to, options = {}) => {
      const w = await use();
      const r = await swapPrivate(w, from, BigInt(amount), to, { ...options, seal: (n, intent) => swapSeal(rootBytes(root), sealChain(), lander, n, intent) });
      saveCounters(w, w.shortAddress());
      return r;
    },
    // the sealed copy of a kept swap, made again (for a relay that is handed the swap a second time)
    swapSeal: async (row) => { await use(); return Number.isSafeInteger(row?.swap?.n) && row.intent ? swapSeal(rootBytes(root), sealChain(), lander, row.swap.n, row.intent) : null; },
    swapStatus: async (row) => { await use(); return swapStatus(row); },
    swapScan: async (options = {}) => swapScan(await use(), options),
    swapRecover: async () => swapRecover(await use(), { tag: (n) => swapSealTag(rootBytes(root), sealChain(), lander, n), open: (n, data) => swapUnseal(rootBytes(root), sealChain(), lander, n, data) }),
    swapSlot: async (n) => swapSlotState(await use(), Number(n)),
    // whether the pool still holds a deposit the relay made from a swap's one-time address (null when Ethereum cannot say)
    swapDeposit: async ({ asset, shares, amount, body, refund }) => { await use(); return depositOnChain({ asset: word(asset), shares, amount, body, refund }); },
    // sends one the pool will not take back to its one-time address, from the connected wallet (which pays the gas)
    swapTakeBack: async ({ asset, shares, amount, body, refund }) => { await use(); return takeBackDeposit({ asset: word(asset), shares, amount, body, refund }); },
    swapMark: async (escrow, patch) => swapMark((await use()).shortAddress(), escrow, patch),
    swapBase: SWAP_BASE,
    reclaim: async (id) => reclaim(await use(), id),
    resend: async (id) => resendNow(await use(), id),
    register: async () => register(await use()),
    exodus: async (to, options = {}) => exodus(await use(), to, options),
    exodusStatus: async (to = null) => exodusStatus(await use(), to),
    exodusPayout: async (options = {}) => exodusPayout(await use(), options),
    // the posted spends of the connected Ethereum account that no block took: what they hold, their refunds one by one, and the withdrawal of what the refunds credited (these need no Starfish key)
    exodusRefunds: async (options = {}) => exodusRefunds(options),
    exodusRefund: async (options = {}) => exodusRefund(options),
    exodusRefundWithdraw: async (options = {}) => exodusRefundWithdraw(options),
    // a payout the contract could not deliver (see owedTo): what it holds for an address, and the transaction that sends it on
    owedTo: (address) => owedTo(address),
    // a deposit the contract still holds (no block took it), found from the chain alone, and the transaction that takes it back
    heldDeposits: (address) => heldDeposits(address),
    takeBackDeposit: (row) => takeBackDeposit(row),
    collectOwed: (asset, address) => collectOwed(asset, address),
    exodusCoverage: () => exodusCoverage(),
    // for the consent: whether the exit asks every leader the page knows (switched off ones too), and the address the payout goes to when a wallet is connected
    exodusAsksAllLeaders: () => typeof cfg.exodusSources === 'function',
    // whether the page can rebuild the chain's state from Ethereum's own block records, with no leader (the consent offers to skip the leaders)
    exodusRebuildable: () => canRebuild(Number(cfg.chainId ?? 1)),
    exodusPayoutTo: () => { try { return owner(); } catch { return null; } },
    // a box by its index alone, with nothing kept: the Tacit V1 move finds its boxes this way (move.js)
    boxAt: async (index, asset) => hex((await use()).boxAt(boxIndexOf(index), Number(asset))),
    // what the points service takes as this box's own word for `to`: a reclaim signature good until second 1, which the boxes contract no longer takes
    boxProof: async (index, asset, to) => {
      const w = await use(), call = w.reclaimBox(boxIndexOf(index), Number(asset), ZERO20, bytes(to, 20), 1n, 0n);
      return { asset: Number(asset), boxSignature: hex(call.signature()) };
    },
    completeBox: async (index, asset, amount, options = {}) => completeBox(await use(), index, asset, amount, options),
    prepareBox: async (index, asset, amount, options = {}) => prepareBox(await use(), index, asset, amount, options),
    reclaimBox: async (index, asset, to, options = {}) => reclaimBox(await use(), index, asset, to, options),
    freeze: async (options = {}) => { await use(); return freezeChain(options); },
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
export const __test = { intentStands, dismissRow, stableOut, clearToSpend, swapSeal, swapUnseal, swapSealTag, packZeros, unpackZeros, swapCall, sealCarrier, OUT_SEAL_SLOT, escrowLocal, swapRecover, swapMetaOf, leaderRead, bytes, strip, stableAmountIn, owedTo, collectOwed, heldDeposits, takeBackDeposit, takeBlocks, takeBlocksPaced, standing, reclaimBox, send, resolveNameAddress, checksumAddress, trimExit, exitSaltOf, tokenPermits, eip712DomainIs, zapInData, lpDepositData, domainSeparatorOf, permitTyped, permit2Typed, lpVia, zapDeposit, assertPayable, exodus, exodusState, exodusRebuild, canRebuild, rebuilds, exodusReads, exodusReadsPast, reclaim, exodusStatus, exodusPayout, resolveRecipient, readWordQuorum, resendNow, resendDelay, depositOnChain, pendingInfo, readAgreedWord, decodeIntent, recoverIntents, exportIntents, importIntents, scanOf, forgetAhead: () => { ahead = null; }, view, announce, boxEpoch, completeBox, completeCall, reclaimBoxCall, BOX_SEL, freezeCall, freezeChain, FREEZE_SEL, proveFitting, forcedLimit, PROOF_ATTEMPTS, encodeIntent, intentCall, refundCall, checkIntent, escrowFor, exitAndCall, executeIntent, refundIntent, intentsRead, CALLS_SEL, setSpender: (f) => { spendTo = f; }, setScanner: (f) => { scanWallet = f; }, exitToStable, intentStatusOf: (row) => intentStatus(row), swapPrivate, swapPlan, swapStatus, swapScan, swapSlot, swapMark, swapMetaOk, SWAP_BASE, SWAP_PAIRS, MAX_FORCE_FEE_WEI, forceFee, chainPool, poolTerms, combine, combinePlan, notesOf, sendable, checkTypedAddress, confirmSpend, force, scanWallet, needsRepost, verifyBlocks, checkExodusPayout, checkForcedFits, exodusCoverage, deposit, waitReceipt, reconcilePending, sendFailureText, pendingRead, pendingPut, pendingDrop, MAX_FORCED_LEN, PUBLISHED_TOPIC, exodusRefunds, exodusRefund, exodusRefundWithdraw, REFUND_SEL, FORCED_REFUNDED, EXODUS_SEL, configure: (o) => { cfg = { ...cfg, ...o }; } };
export function configureV2Wallet(options = {}) { cfg = { ...cfg, ...options }; }
export function v2WalletFactory() {
  // a root's keys are per deployment (the wasm wallet derives them from the chain id and the landing contract), so a wallet made for one is never handed back for another
  return { forRoot(root) { const k = `${Number(cfg.chainId || globalThis.__tacitV2?.chainId || 1)}:${String(configuredContracts().chain || '').toLowerCase()}:${keyOf(root)}`; if (!instances.has(k)) { const a = adapter(root); instances.set(k, a); a.ready.catch(() => { if (instances.get(k) === a) instances.delete(k); }); } return instances.get(k); } };      // a wallet that could not start is not kept: the next ask makes a fresh one, so one failed read does not leave it broken until the tab is reloaded
}
const factory = v2WalletFactory();
globalThis.__tacitV2Wallet = factory;
globalThis.__tacitV2Wallet.configure = configureV2Wallet;
globalThis.__tacitV2Wallet.benchmark = async (root, ...args) => factory.forRoot(root).benchmark(...args);
export default factory;
// (kept apart from `__test` above, so that a change to either line does not touch the other)
export const __perfTest = { receiptPollMs, stateWhenRead, SYNC_WAIT_MS, poolReads, scanOf, balances, pendingIncoming, painted };
