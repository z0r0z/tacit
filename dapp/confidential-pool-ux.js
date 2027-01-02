
import { getConfidentialDeployment, activeNetwork, syncProtectedOutpoints, shownTicker, nativeEvmAssetId } from './confidential-deployments.js';
import { bodyType } from './rpc-body.js';
import { hedgedRpc, nodeHealth, QUOTA } from './trade/rpc.js';
import { walletNode, connectedInjected, logSpan, refuses, isShared } from './eth-nodes.js';
import * as ethNodes from './eth-nodes.js';   // (a namespace: eth-nodes.js has no cache token, and a browser may hold an older one without batchSize)
import { pace, once } from './rpc-pace.js';
import { jsonRpc } from './json-rpc.js';
import { walletRpcFetch } from './private-route.js';
import { makeEvmAccount } from './evm-account.js';
import { makeConfidentialIndexer } from './confidential-indexer.js';
import { makeMemoWorkers } from './confidential-memo-workers.js';
import { makeBridgeWorkers } from './confidential-bridge-workers.js';
import { makeConfidentialEvmLog } from './confidential-evm-log.js';
import { makeConfidentialRelay } from './confidential-relay.js';
import { verifyConfidentialInvoice } from './confidential-invoice.js';
import { makeEvmTx as makeEvmTxRaw } from './evm-tx.js';
import { guardSigner } from './deposit-pause.js';
const makeEvmTx = (deps) => guardSigner(makeEvmTxRaw(deps));
import { makeRecoveryGuard } from './confidential-recovery-guard.js';
import { makeConfidentialRouter } from './confidential-router.js';
import { makeConfidentialTransfer } from './confidential-transfer.js';
import { makeConfidentialRoute } from './confidential-route.js';
import { makeConfidentialSwap } from './confidential-swap.js';
import { makeConfidentialSwapCoordinator } from './confidential-swap-coordinator.js';
import { makeConfidentialLp } from './confidential-lp.js';
import { makeConfidentialCdp } from './confidential-cdp.js';
import { makeConfidentialFarm } from './confidential-farm.js';
import { makeConfidentialFarmProgram } from './confidential-farm-program.js';
import { makeConfidentialDefiActions } from './confidential-defi-actions.js';
import { makeConfidentialStealth } from './confidential-stealth.js';
import { makeConfidentialAirdrop } from './confidential-airdrop.js';
import { makeTacAirdrop, makeRpcCall as makeAirdropRpcCall } from './tac-airdrop.js';
import { makeConfidentialLockScan } from './confidential-lock-scan.js';
import { makeConfidentialBridgeMint } from './confidential-bridge-mint.js';
import { makeBridgeBurnBroadcaster } from './bridge-burn-broadcast.js';
import { signSchnorr, SECP_N } from './bulletproofs.js';
import { randomScalar, bppH, G as BPP_G } from './bulletproofs-plus.js';
import { hmac, sha256 as vendorSha256 } from './vendor/tacit-deps.min.js';
import { loadSnapshot, pointerCall, readPointer, poolTrees, sameTrees, selectLogs, snapshotCovers, treesOf } from './pool-snapshot.js';
import * as poolSnap from './pool-snapshot.js';
import { sharedTreeWorkers as treeWorkers } from './confidential-tree-workers-shared.js';
import { makeConfidentialRecovery, privBytes, deriveOutputKeys } from './confidential-recovery.js';
import { makeImportedFarmStore } from './confidential-secret-store.js';
import { makeBtcHistoryProvider, routedHistoryOptions } from './confidential-recovery-btc.js';
import { makeCbtcNoteRecovery } from './cbtc-note-recovery.js';

let _externalTacHolders = () => [];
export function setExternalTacHolders(fn) { _externalTacHolders = typeof fn === 'function' ? fn : () => []; }

// The pool-minted tokens (TAC, cBTC, cUSD) are listed under their shared ids only: the same token registered again under its own id is not an asset of its own.
const POOL_MINTED = {
  1: {
    '0xa1313eb9f3a445606d9583bcac3ebeb56a858279': '0xf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b',
    '0xdf1d99148beb7a9aff1d95c49b3d22b7ed90d696': '0x62a20d98fc1cd20289621d1315294cb8772f934d822e404b71e1f471cf0679c8',
    '0x23cacffac2674514a6d4f6cd420b4cc2ac921564': '0x8f4490dd3728b0ee904d7a67c11b37ffd463a5c7f08b79810006995ee8a9679d',
  },
};
export function withoutShadowRegistrations(chainId, list) {
  const shared = POOL_MINTED[Number(chainId)] || {};
  return (list || []).filter((x) => { const id = shared[String(x?.underlying).toLowerCase()]; return !id || id === String(x.assetId).toLowerCase(); });
}

let _logDb = null;
function browserLogStore() {
  if (typeof indexedDB === 'undefined') return null;
  const open = () => (_logDb ||= new Promise((res, rej) => {
    const r = indexedDB.open('tacit-pool-logs', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('q');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error('log store blocked'));
  }));
  const run = (mode, fn) => open().then((db) => new Promise((res, rej) => {
    const t = db.transaction('q', mode), req = fn(t.objectStore('q'));
    t.oncomplete = () => res(req.result);
    t.onerror = t.onabort = () => rej(t.error);
  }));
  return { get: (k) => run('readonly', (st) => st.get(k)), put: (k, v) => run('readwrite', (st) => st.put(v, k)), del: (k) => run('readwrite', (st) => st.delete(k)) };
}

const _keyForgetters = new Set();
// treeWorkers (above): the workers that make the levels of the pool's trees (Tree.prepare), one set for the page. Namespace imports and optional calls below, as these sit in plain
// modules that can be a copy apart for a few minutes after a deploy: a tree or a module without them is made as it always was.

export function forgetKeys() {
  for (const forget of _keyForgetters) { try { forget(); } catch { } }
}

export function makeConfidentialPoolUx({ secp, keccak256, sha256, fetchImpl, ownFetch, network, logStore, snapshotOpts = {} } = {}) {
  const cfg = getConfidentialDeployment(network);
  if (!cfg || !cfg.pool) throw new Error(`confidential pool not deployed on "${network || activeNetwork()}"`);
  // A page may name a fetch for the relay's API (tacit.js sets one that goes through the private route); with none, the plain fetch.
  const _fetch = fetchImpl || (typeof fetch !== 'undefined' ? (u, i) => (globalThis.__tacitRelayFetch || fetch)(u, i) : null);

  const evm = makeEvmAccount({ secp, keccak256, sha256 });
  const indexer = makeConfidentialIndexer({ secp, keccak256, sha256 });
  const evmLog = makeConfidentialEvmLog({ keccak256 });
  const memo = indexer._memo;
  const _memoFilter = makeMemoWorkers();
  const _bridgeWorkers = makeBridgeWorkers();
  const _ownKeys = new Map();
  const guard = makeRecoveryGuard({ memo, openKeyFor: (pub) => _ownKeys.get(String(pub).toLowerCase()) || null });
  const relay = makeConfidentialRelay({ base: cfg.relayBase, others: cfg.relays || [], fetchImpl: _fetch, guard, checkEmittedMemos, saveMismatchedMemos });
  const SAVED_MEMOS_PREFIX = 'tacit:unrecoverable-memos:';
  function saveMismatchedMemos({ txHash, leaves, memos }) {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(`${SAVED_MEMOS_PREFIX}${txHash}`, JSON.stringify({ leaves, memos, savedAt: Date.now() }));
  }
  function savedMemosByLeaf() {
    const byLeaf = new Map();
    try {
      if (typeof localStorage === 'undefined') return byLeaf;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(SAVED_MEMOS_PREFIX)) continue;
        let rec; try { rec = JSON.parse(localStorage.getItem(k)); } catch { continue; }
        if (!rec || !Array.isArray(rec.leaves) || !Array.isArray(rec.memos)) continue;
        rec.leaves.forEach((lf, j) => { if (typeof rec.memos[j] === 'string') byLeaf.set(String(lf).toLowerCase(), rec.memos[j]); });
      }
    } catch { }
    return byLeaf;
  }
  function withSavedMemos(events) {
    const saved = savedMemosByLeaf();
    if (!saved.size) return events;
    return events.map((ev) => {
      if (!ev || ev.type !== 'LeavesInserted' || !Array.isArray(ev.leaves) || !ev.leaves.some((lf) => saved.has(String(lf).toLowerCase()))) return ev;
      return { ...ev, memos: ev.leaves.map((lf, i) => saved.get(String(lf).toLowerCase()) ?? ev.memos[i]) };
    });
  }
  async function checkEmittedMemos({ txHash, leaves, memos }) {
    let receipt = null;
    for (let attempt = 0; attempt < 3 && !receipt; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 400 * attempt));
      try { receipt = await ownRpc('eth_getTransactionReceipt', [txHash]); } catch { }
    }
    if (!receipt || !Array.isArray(receipt.logs)) return { ok: null, mismatched: [], reason: 'receipt unavailable' };
    const emitted = new Map();
    for (const log of receipt.logs) {
      if (cfg.pool && String(log.address || '').toLowerCase() !== String(cfg.pool).toLowerCase()) continue;
      const ev = evmLog.decodeLog(log);
      if (!ev || ev.type !== 'LeavesInserted') continue;
      ev.leaves.forEach((lf, i) => emitted.set(String(lf).toLowerCase(), String(ev.memos[i] ?? '0x').toLowerCase()));
    }
    const norm = (m) => '0x' + String(m ?? '').replace(/^0x/, '').toLowerCase();
    const opensHere = (leaf, m) => [..._ownKeys.values()].some((priv) => !!memo.openMemo(priv, leaf, m));
    const mismatched = [];
    leaves.forEach((lf, i) => {
      const got = emitted.get(String(lf).toLowerCase());
      if (got !== undefined && (got === norm(memos[i]) || opensHere(lf, got))) return;
      mismatched.push({ index: i, leaf: lf, expected: norm(memos[i]), emitted: got ?? null });
    });
    return { ok: mismatched.length === 0, mismatched };
  }

  const _poolAssets = cfg.assets.filter((a) => a.assetId);
  const assetByTicker = Object.fromEntries(_poolAssets.map((a) => [a.ticker, a]));

  // Any ERC-20 the pool has registered (anyone may, with registerWrappedAuto) is a pool asset in its own form. An external
  // token's id comes from its address, so a token no list names resolves on chain and joins the lookups here (by ticker,
  // by id, the wrap walk) without a config entry.
  const tokenTicker = (addr) => `x:${String(addr).toLowerCase()}`;
  function addAsset(row) {
    const id = String(row.assetId).toLowerCase(), had = _poolAssets.find((a) => String(a.assetId).toLowerCase() === id);
    if (had) return had;
    if (!cfg.assets.some((a) => String(a.assetId || '').toLowerCase() === id)) cfg.assets.push(row);
    _poolAssets.push(row);
    assetByTicker[row.ticker] = row;
    return row;
  }
  const _shown = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim().slice(0, n);
  function _abiText(hex) {
    const h = String(hex || '').replace(/^0x/, ''), text = (x) => new TextDecoder().decode(Uint8Array.from((x.match(/../g) || []).map((b) => parseInt(b, 16))));
    if (h.length >= 128) {
      const off = Number(BigInt('0x' + h.slice(0, 64))) * 2;
      if (off + 64 <= h.length) {
        const n = Number(BigInt('0x' + h.slice(off, off + 64)));
        if (n <= 256 && off + 64 + n * 2 <= h.length) return text(h.slice(off + 64, off + 64 + n * 2));
      }
    }
    return h.length === 64 ? text(h.replace(/(00)+$/, '')) : '';
  }
  const _decAsset = (hex) => {
    const out = String(hex || '').replace(/^0x/, '');
    if (out.length < 6 * 64) return null;
    const w = (i) => BigInt('0x' + out.slice(i * 64, i * 64 + 64));
    return { registered: w(0) === 1n, underlying: '0x' + out.slice(88, 128), unitScale: w(2), poolMinted: w(4) === 1n, decimals: Number(w(5)) };
  };
  const _decMeta = (sy, nm, d) => {
    const dec = /^0x[0-9a-f]{64}/i.test(String(d)) ? BigInt(String(d).slice(0, 66)) : null;
    return { symbol: _shown(_abiText(sy), 16), name: _shown(_abiText(nm), 40), decimals: dec != null && dec <= 77n ? Number(dec) : null };
  };
  const _assetsCall = (assetId) => '0x' + _selector('assets(bytes32)') + String(assetId).replace(/^0x/, '').toLowerCase().padStart(64, '0');
  async function readAsset(assetId) { return _decAsset(await ethCall(cfg.pool, _assetsCall(assetId))); }
  async function tokenMeta(token) {
    const q = (sig) => ethCall(token, '0x' + _selector(sig)).catch(() => '0x');
    const [sy, nm, d] = await Promise.all([q('symbol()'), q('name()'), q('decimals()')]);
    return _decMeta(sy, nm, d);
  }
  // What the pool holds under each token's id and the token's own symbol, name and decimals: four reads a token, all in one Multicall3 call
  // (separate reads where that call fails). _multicall is the pool module's, declared below and used only when this runs.
  async function _assetReads(tokens) {
    const ids = tokens.map((u) => nativeEvmAssetId(cfg.chainId, u)), sel = (sig) => '0x' + _selector(sig);
    const got = await _multicall(tokens.flatMap((u, i) => [{ to: cfg.pool, data: _assetsCall(ids[i]) }, { to: u, data: sel('symbol()') }, { to: u, data: sel('name()') }, { to: u, data: sel('decimals()') }])).catch(() => null);
    if (got) return tokens.map((u, i) => ({ onPool: got[4 * i] ? _decAsset(got[4 * i]) : null, meta: _decMeta(got[4 * i + 1], got[4 * i + 2], got[4 * i + 3]) }));
    return Promise.all(tokens.map(async (u, i) => { const [onPool, meta] = await Promise.all([readAsset(ids[i]), tokenMeta(u)]); return { onPool, meta }; }));
  }
  // A token as a pool asset: its row (what every pool call reads) and whether the pool has registered it yet. Before the
  // first shield registers it, the row carries the scale registerWrappedAuto will give it: min(decimals, 8) on Tacit.
  // The block a token was registered in, from the registrations read above (undefined when unknown: its deposits are then read from the deploy block).
  const _regBlock = async (assetId) => (await registeredTokens().catch(() => [])).find((x) => x.assetId === assetId)?.block;
  async function externalAsset(token) {
    const underlying = String(token || '').toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(underlying) || /^0x0{40}$/.test(underlying)) throw new Error('not a token address');
    const assetId = nativeEvmAssetId(cfg.chainId, underlying);
    const had = _poolAssets.find((a) => String(a.assetId).toLowerCase() === assetId);
    if (had && had.since === 'none') {
      // a row attached before its registration landed (a deposit that carries the registration): registered now, its deposits are read from there
      if (!(await readAsset(assetId))?.registered) return { row: had, registered: false };
      _regP = null; had.since = await _regBlock(assetId);
      return { row: had, registered: true };
    }
    if (had) return { row: had, registered: true };
    const [{ onPool, meta }] = await _assetReads([underlying]);
    return _rowOf(underlying, assetId, onPool, meta);
  }
  async function _rowOf(underlying, assetId, onPool, meta) {
    const registered = !!onPool?.registered;
    if (registered && (onPool.poolMinted || onPool.underlying.toLowerCase() !== underlying)) throw new Error('the pool holds a different asset under this id');
    const decimals = registered ? onPool.decimals : meta.decimals;
    if (decimals == null) throw new Error('the token does not say how many decimals it has');
    const tacitDecimals = Math.min(decimals, 8);
    const row = { ticker: tokenTicker(underlying), assetId, underlying, unitScale: String(registered ? onPool.unitScale : 10n ** BigInt(decimals - tacitDecimals)),
      decimals, tacitDecimals, native: false, live: true, runtime: true, symbol: meta.symbol, name: meta.name, since: registered ? await _regBlock(assetId) : 'none' };
    return { row: registered ? addAsset(row) : row, registered };
  }
  // Many tokens at once (a page listing the pool's tokens): one Multicall3 call for all of them; a registered one joins the lookups, so a later
  // externalAsset for it reads nothing. A token that cannot be read comes back as { token, error }.
  async function externalAssets(tokens) {
    const idOf = (u) => nativeEvmAssetId(cfg.chainId, u), known = (u) => _poolAssets.find((a) => String(a.assetId).toLowerCase() === idOf(u) && a.since !== 'none');
    const list = [...new Set((tokens || []).map((t) => String(t || '').toLowerCase()))].filter((u) => /^0x[0-9a-f]{40}$/.test(u) && !/^0x0{40}$/.test(u));
    const had = list.filter((u) => known(u)), fresh = list.filter((u) => !had.includes(u)), reads = fresh.length ? await _assetReads(fresh) : [];
    const out = await Promise.all(fresh.map((u, i) => _rowOf(u, idOf(u), reads[i].onPool, reads[i].meta).catch((e) => ({ token: u, error: e }))));
    return [...out, ...had.map((u) => ({ row: known(u), registered: true }))];
  }
  const registerTokenCall = (token) => ({ to: cfg.pool, data: '0x' + _selector('registerWrappedAuto(address,bytes32)') + String(token).replace(/^0x/, '').toLowerCase().padStart(64, '0') + '0'.repeat(64) });
  // Every outside token anyone has registered with the pool, from its AssetRegistered events: read once from the pool's deploy block, then
  // from where the last read ended (kept in this browser). Pool-minted assets (cUSD, cBTC) name their canonical token here too; the page's
  // externalAsset check drops those, as their id is not the token's own.
  const _REG_KEY = `tacit-pool-registered-v1:${cfg.chainId}`;
  // mainnet's registrations up to the block named (each with the block it was registered in), so a first visit reads only what came after
  const _REG_SEED = Number(cfg.chainId) === 1 ? { through: 26412611, list: [['0xf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b', '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', 25998751], ['0x62a20d98fc1cd20289621d1315294cb8772f934d822e404b71e1f471cf0679c8', '0xdf1d99148beb7a9aff1d95c49b3d22b7ed90d696', 25998751], ['0x8f4490dd3728b0ee904d7a67c11b37ffd463a5c7f08b79810006995ee8a9679d', '0x23cacffac2674514a6d4f6cd420b4cc2ac921564', 25998751], ['0xc50e8dd9666f64a23e5457d686382901f08aaea3554328fc4ac25d2f9fac6c00', '0xdac17f958d2ee523a2206206994597c13d831ec7', 26012097], ['0xb649504659bb1ec4d8680cfae2e9d14b7bc151f8ba75d983e3323d8015dccd06', '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0', 26020176], ['0xc05bfed4c4eb61d2b39b643f841b78964ec96715a5795853b94be0dbc569c1d6', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 26020202], ['0x1097c9e552ae4fce2a8c416b93403953fa445a5f2cdae8ced36d9a78cfe40832', '0x2018139a8fdd3666855be3315c7683b4d6ab7aef', 26021073], ['0x9cb6a17c0a61a40fa936296e9ec2b428e2a3b7c70cdb76ed25c6937124a3cc11', '0xa0f6b02561c8ef08335b69ad25e022c0b342147c', 26201988], ['0xda4acdbe7c276dd82c39c3fd470aa1d18d562504b678cfa5a8144c8afddd5db4', '0x9de27883c5dc9db47be12e595d59b8f1abec8570'], ['0x45addc633189749428e8fc36ea4ca067fcb4b0c7abc186a095360db10dbe0b48', '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c', 26336918]].map(([assetId, underlying, block]) => ({ assetId, underlying, ...(block ? { block } : {}) })) } : null;
  // Read-only fallback for the explorer if the log service is offline.
  const knownRegistrations = () => withoutShadowRegistrations(cfg.chainId, _REG_SEED?.list || []);
  let _regP = null, _regAt = 0;
  function registeredTokens() {
    if (_regP && Date.now() - _regAt < 10 * 60e3) return _regP;
    _regAt = Date.now();
    return (_regP = (async () => {
      let known = null;
      try { known = JSON.parse(_store?.getItem(_REG_KEY) || 'null'); } catch { }
      if (_REG_SEED && !(known?.through >= _REG_SEED.through)) known = { through: _REG_SEED.through, list: [...(known?.list || []), ..._REG_SEED.list] };
      const deploy = Number(cfg.deployBlock || 0), head = await headBlock();
      if (!Number.isFinite(head)) throw new Error('no head block');
      const from = known?.through ? Math.max(deploy, known.through + 1) : deploy;
      const logs = from <= head ? await getLogsChunked({ address: cfg.pool, topics: [_topic('AssetRegistered(bytes32,address,uint256,string,string,uint8)')] }, from, head) : [];
      const all = new Map((known?.list || []).map((x) => [x.assetId, x]));
      for (const l of logs) {
        const id = lc(l.topics?.[1]), u = '0x' + lc(l.topics?.[2]).slice(26);
        if (/^0x[0-9a-f]{64}$/.test(id) && /^0x[0-9a-f]{40}$/.test(u) && !/^0x0{40}$/.test(u)) all.set(id, { assetId: id, underlying: u, block: _blockOf(l) });
      }
      const list = withoutShadowRegistrations(cfg.chainId, [...all.values()]);
      try { _store?.setItem(_REG_KEY, JSON.stringify({ through: head, list })); } catch { }
      return list;
    })().catch((e) => { _regP = null; throw e; }));
  }
  // The registered tokens a private swap reaches: those with a tETH pool holding reserves at one of the fee tiers the swap card quotes.
  const SWAP_TIERS = [30, 5, 100, 1];
  async function pooledTokens() {
    const eth = assetByTicker.cETH?.assetId, list = await registeredTokens(), out = [];
    if (!eth) return out;
    await Promise.all(list.map(async (x) => {
      for (const feeBps of SWAP_TIERS) {
        const r = await poolReserves(routePoolId(eth, x.assetId, feeBps)).catch(() => null);
        if (r && r.reserveA > 0n && r.reserveB > 0n) { out.push({ ...x, feeBps }); return; }
      }
    }));
    return out;
  }

  function account(walletPriv) { return evm.deriveEvmAccount(walletPriv, cfg.evmNetwork); }

  const _store = (() => { try { return globalThis.localStorage || null; } catch { return null; } })();
  const _health = nodeHealth({ store: _store, key: `tacit-pool-rpc-rest-v1:${cfg.chainId}`, shared: _fetch || true });
  const _logHealth = nodeHealth({ store: _store, key: `tacit-pool-rpc-logrest-v1:${cfg.chainId}`, strict: true, shared: _fetch || true });
  let _walletGet = null;
  const currentWallet = () => (_walletGet ? _walletGet() : Number(cfg.chainId) === 1 ? connectedInjected() : null);
  const _wallet = walletNode(currentWallet);
  // Compare against queue entry, not dispatch. Slow public retries must not
  // make the same batch wait on a silent provider again. A new wallet can help.
  const walletLogsRestUntil = new WeakMap();
  function logWallet(params, started) {
    const provider = currentWallet();
    if (!provider || started < walletLogsRestUntil.get(provider)) return null;
    const node = walletNode(() => provider);
    return node.usable('eth_getLogs', params) ? { provider, node } : null;
  }
  const SPANS = `tacit-pool-rpc-span-v1:${cfg.chainId}`;
  const _spans = (() => { try { return JSON.parse(_store?.getItem(SPANS) || 'null') || {}; } catch { return {}; } })();
  const _eps = (cfg.logRpcs || cfg.rpcs).map((url) => ({ url, span: Math.min(Number(_spans[url]) > 0 ? Number(_spans[url]) : Infinity, logSpan(url)) }));
  const _keepSpan = (ep) => { _spans[ep.url] = ep.span; try { _store?.setItem(SPANS, JSON.stringify(_spans)); } catch { } };
  const _fixed = (method, params) => method === 'eth_getLogs' && /^0x[0-9a-f]+$/i.test(String(params?.[0]?.fromBlock)) && /^0x[0-9a-f]+$/i.test(String(params?.[0]?.toBlock));
  function _post(ep, method, params, ms, started) {
    const run = () => _postNow(ep, method, params, ms, started);
    return _fixed(method, params) ? once(_fetch, `${ep.url}|${JSON.stringify(params)}`, 20000, run) : run();
  }
  async function _postNow(ep, method, params, ms = 10000, started = Date.now()) {
    if (ep.wallet) {
      // once() defers the send. Recheck the slot and use exactly the provider checked here.
      const wallet = logWallet(params, started);
      if (!wallet) throw Object.assign(new Error('wallet unavailable'), { walletSkipped: true });
      const deadline = new Error('wallet log read timed out');
      let timer;
      try {
        return await Promise.race([
          wallet.node.send(method, params),
          new Promise((_, reject) => {
            timer = setTimeout(reject, ms, deadline);
          }),
        ]);
      } catch (e) {
        if (e === deadline) {
          walletLogsRestUntil.set(wallet.provider, Date.now() + 30_000);
          throw Object.assign(deadline, { walletTimeout: true });
        }
        throw Object.assign(new Error(e?.message || 'the wallet did not answer'), { kind: 'rpc' });
      } finally { clearTimeout(timer); }
    }
    let r;
    try {
      const signal = AbortSignal.timeout(ms);
      r = await pace(ep.url, method, () => _fetch(ep.url, { method: 'POST', headers: { 'content-type': bodyType(ep.url) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal }), signal);
    } catch (e) {
      throw Object.assign(new Error((e && e.message) || String(e)), { kind: 'transport', timeout: !!e && (e.name === 'TimeoutError' || e.name === 'AbortError') });
    }
    let j = null;
    try { j = await r.json(); } catch { }
    if (j && j.error) {
      const msg = String(j.error.message || 'rpc error');
      throw Object.assign(new Error(msg), { kind: r.status === 429 || /rate limit|too many requests|usage limit|requests per/i.test(msg) ? 'busy' : 'rpc', quota: QUOTA.test(msg), retryMs: (Number(j.error.data?.retryAfter) || Number(/retry in ~?(\d+)\s*s\b/i.exec(msg)?.[1]) || 0) * 1000 });
    }
    if (!r.ok || !j) throw Object.assign(new Error(`rpc ${r.status}`), { kind: r.status === 429 ? 'busy' : 'http' });
    return j.result;
  }
  async function rpc(method, params, { retryPasses = 2 } = {}) {
    if (!_fetch) throw new Error('no fetch implementation');
    let lastErr;
    for (let pass = 0; pass < retryPasses; pass++) {
      if (pass > 0) await new Promise((res) => setTimeout(res, 800 * pass));
      try {
        const out = await hedgedRpc([...cfg.rpcs, _wallet], method, params, { health: _health, fetchImpl: _fetch, hedgeMs: 1500, timeoutMs: 30e3, lastTimeoutMs: 60e3 });
        // The hash is shown and linked in the UI, so a reply that is not a 32-byte hash is an error.
        if (method === 'eth_sendRawTransaction' && !/^0x[0-9a-fA-F]{64}$/.test(String(out))) throw new Error('the RPC endpoint returned something that is not a transaction hash');
        return out;
      } catch (e) {
        if (e.revert) throw Object.assign(e, { kind: 'rpc' });
        lastErr = e;
      }
    }
    if (lastErr?.rpc) throw Object.assign(lastErr, { kind: 'rpc' });
    throw Object.assign(new Error(`Ethereum's public nodes did not answer (${String(lastErr?.message || 'no answer').slice(0, 80)})`), { kind: 'transport', unreachable: true, cause: lastErr });
  }

  // The reads that name the key's own: the receipt of a settle it sent, the spent flag of its own lock or position nullifiers, the state of its own Bitcoin outpoints, its own deposits. A node that
  // answered one would learn which transaction, nullifier or outpoint is the key's, so these go to the wallet-read gateway of the private route (private-route.js walletRpcFetch) and never to
  // the connected wallet's node. When the road cannot carry one it fails (`routeDown`): it is never answered as "not found" or "zero", and never asked of a public node in the open.
  // A page that names its own fetch (a test's: `ownFetch`, or `fetchImpl` for all) reads with that.
  let _ownReader = null;
  const _ownRead = () => (_ownReader ||= jsonRpc((cfg.rpcs || []).slice(0, 2), ownFetch || fetchImpl || walletRpcFetch(cfg.chainId, { sensitive: () => true })));
  async function ownRpc(method, params) {
    try { return await _ownRead()(method, params); } catch (e) {
      if (e && e.routeDown) throw Object.assign(e, { kind: 'transport', unreachable: true });
      throw Object.assign(e || new Error('rpc error'), { kind: e && e.rpc ? 'rpc' : 'transport' });
    }
  }
  const ownCall = (to, data) => ownRpc('eth_call', [{ to: String(to).toLowerCase(), data }, 'latest']);

  // Transactions by hash, many at once → Map(lowercase hash → { hash, input, to } | null). They go as JSON-RPC batches to the nodes that take them (eth-nodes.js
  // batchSize), a few batches at a time, each to the first such node in health order that answers it; a transaction is taken only when the node names it by the
  // hash asked for. What no batch gave (a node down, an error or a null for one of them) is read one by one through rpc(), as it always was. A first look for a
  // key's swaps reads the ~380 lock transactions and a window of settles: one request each took 12 to 14 s from the public nodes, batches of 25 take about 2 s
  // (measured from a browser's network, 2026-11-25).
  const TX_BATCH_AT_ONCE = 3, TX_BATCH_MS = 12e3, TX_SINGLE_AT_ONCE = 6;
  // A transaction found does not change, so a later look at the same hashes (a swap list is read again on every sign-in, quote and reload of its page) is answered from here, not from the nodes.
  const _txSeen = new Map();
  async function readTxs(hashes) {
    const all = [...new Set((hashes || []).map((h) => String(h).toLowerCase()).filter((h) => /^0x[0-9a-f]{64}$/.test(h)))];
    const out = new Map();
    for (const h of all) if (_txSeen.has(h)) out.set(h, _txSeen.get(h));
    const want = all.filter((h) => !out.has(h));
    const batchOf = (u) => Number(ethNodes.batchSize?.(u)) || 0;
    const nodes = want.length > 1 && _fetch ? (cfg.rpcs || []).filter((u) => typeof u === 'string' && batchOf(u) > 1) : [];
    if (nodes.length) {
      const size = Math.min(...nodes.map(batchOf)), groups = [];
      for (let i = 0; i < want.length; i += size) groups.push(want.slice(i, i + size));
      let next = 0;
      const one = async (group) => {
        for (const url of _health.order(nodes)) {
          if (_health.quotaRest(url)) continue;
          const ask = group.filter((h) => !out.has(h));
          if (!ask.length) return;
          try {
            const signal = AbortSignal.timeout(TX_BATCH_MS);
            const body = JSON.stringify(ask.map((h, id) => ({ jsonrpc: '2.0', id, method: 'eth_getTransactionByHash', params: [h] })));
            const r = await pace(url, 'eth_getTransactionByHash', () => _fetch(url, { method: 'POST', headers: { 'content-type': bodyType(url) }, body, signal }), signal);
            let j = null; try { j = await r.json(); } catch { }
            if (!Array.isArray(j)) {
              const msg = String((j && j.error && j.error.message) || `rpc ${r.status}`);
              _health.fail(url, QUOTA.test(msg) ? 'quota' : r.status === 429 || /rate.?limit|too many/i.test(msg) ? 'limited' : 'down');
              continue;
            }
            _health.ok(url);
            for (const x of j) {
              const h = x && Number.isInteger(x.id) ? ask[x.id] : null, t = x && x.result;
              if (h && t && String(t.hash || '').toLowerCase() === h && typeof t.input === 'string') out.set(h, { hash: h, input: t.input, to: t.to == null ? null : String(t.to).toLowerCase() });
            }
          } catch (e) { _health.fail(url, e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'slow' : 'down'); }
        }
      };
      await Promise.all(Array.from({ length: Math.min(TX_BATCH_AT_ONCE, groups.length) }, async () => { while (next < groups.length) await one(groups[next++]); }));
    }
    const rest = want.filter((h) => !out.has(h));
    let k = 0;
    await Promise.all(Array.from({ length: Math.min(TX_SINGLE_AT_ONCE, rest.length) }, async () => {
      while (k < rest.length) {
        const h = rest[k++];
        try { const t = await rpc('eth_getTransactionByHash', [h]); out.set(h, t && typeof t.input === 'string' ? { hash: h, input: t.input, to: t.to == null ? null : String(t.to).toLowerCase() } : null); } catch { /* left out: the caller reads it again */ }
      }
    }));
    for (const [h, t] of out) if (t) _txSeen.set(h, t);
    return out;
  }

  function ethCall(to, data) { return rpc('eth_call', [{ to: String(to).toLowerCase(), data }, 'latest']); }

  function _narrower(e, span) {
    if (e.kind === 'transport') return e.timeout && span > 2000 ? { span: Math.floor(span / 2) } : null;
    if (e.kind !== 'rpc') return null;
    const cap = e.message.match(/(?:max(?:imum)?\b\D{0,24}|\bover\s+|\bup to\s+|limited to\s+(?:a\s+)?)([\d,]{2,})/i);
    if (cap) { const n = Number(cap[1].replace(/,/g, '')); return n < span ? { span: n, cap: n } : null; }
    return /too (large|wide|big|many)|exceed|more than|response size/i.test(e.message) && span > 1 ? { span: Math.floor(span / 2) } : null;
  }
  const _walletEp = { url: 'wallet', wallet: true, span: 5000 };
  const _namesNoOne = (params) => (params.topics || []).slice(1).every((t) => t == null);
  // The first of `eps` to give a chunk of logs, or null when none does. They are asked in order: the next when one has failed, and also when the last one asked has said nothing for `hedge` ms, since a
  // public node now and then takes a request and never answers it (one held a whole Portfolio for its 25 s, 2027-01-02). Two nodes are then asked for the same public logs; a read that names the
  // key's own accounts is given no hedge, and is with one node at a time. The connected wallet is asked last, once no node is still being waited for.
  const LOG_HEDGE_MS = 5000;
  function _firstLogs(eps, hedge, ask) {
    return new Promise((resolve, reject) => {
      const asked = new Map();
      let next = 0, over = false, timer = 0;
      const done = (got) => {
        over = true; clearTimeout(timer);
        if (got) for (const [ep, at] of asked) if (Date.now() - at >= hedge) _logHealth.fail(ep.url, 'slow');
        resolve(got);
      };
      const launch = () => {
        clearTimeout(timer);
        const ep = eps[next];
        if (over || (asked.size && (!ep || ep.wallet))) return;
        if (!ep) return done(null);
        next++; asked.set(ep, Date.now());
        if (hedge) timer = setTimeout(launch, hedge);
        ask(ep, () => over).then((got) => { asked.delete(ep); if (over) return; if (got) done(got); else launch(); }, (e) => { over = true; clearTimeout(timer); reject(e); });
      };
      launch();
    });
  }
  async function _logsIn(params, from, to, prog = null, started = Date.now()) {
    const out = [];
    let walletTimedOut = false;
    for (let start = from, lastErr = null, lastWide = false; start <= to;) {
      let got = null;
      for (let pass = 0; pass < 2 && !got; pass++) {
        if (pass > 0) await new Promise((res) => setTimeout(res, 400));
        const narrow = (e) => e.span < 5000;
        const last = (e) => !!ethNodes.lastResort?.(e.url), wide = _eps.map((e, i) => [e, i]).sort(([a, i], [b, j]) => (last(a) - last(b)) || (narrow(a) - narrow(b)) || (isShared(a.url) - isShared(b.url)) || (a.span < b.span) - (a.span > b.span) || i - j).map(([e]) => e);
        const byUrl = new Map(wide.map((e) => [e.url, e]));
        const ordered = _logHealth.order(wide.map((e) => e.url)).map((u) => byUrl.get(u));
        const range = (ep) => ({ fromBlock: '0x' + start.toString(16), toBlock: '0x' + Math.min(to, start + ep.span - 1).toString(16) });
        const refused = (ep) => refuses(ep.url, 'eth_getLogs', [range(ep)], to);
        const eps = [...ordered.filter((ep) => !refused(ep) && !_logHealth.quotaRest(ep.url)), ...(!walletTimedOut && _namesNoOne(params) ? [_walletEp] : [])];
        got = await _firstLogs(eps, _namesNoOne(params) ? LOG_HEDGE_MS : 0, async (ep, over) => {
          let span = Math.min(to - start + 1, ep.span);
          for (let tries = 0; tries < 16 && !over(); tries++) {
            const end = start + span - 1;
            const filter = { ...params, fromBlock: '0x' + start.toString(16), toBlock: '0x' + end.toString(16) };
            // The wallet checks both block bounds. Check the actual chunk, including any narrower retry.
            if (ep.wallet && !logWallet([filter], started)) break;
            try {
              const logs = await _post(ep, 'eth_getLogs', [filter], 25000, started);
              if (!over()) _logHealth.ok(ep.url);
              return { logs: Array.isArray(logs) ? logs : [], end };
            } catch (e) {
              if (over()) break;
              // The injected request cannot be aborted. Retry public nodes only after a timeout.
              if (ep.wallet && e.walletSkipped) break; // No request was sent. Keep the public node's error.
              if (ep.wallet && e.walletTimeout) {
                walletTimedOut = true;
                lastErr = e;
                break;
              }
              const wide = !narrow(ep);
              if (wide || !lastWide) { lastErr = e; lastWide = wide; }
              const n = _narrower(e, span);
              if (!n) { _logHealth.fail(ep.url, e.quota ? 'quota' : e.kind === 'busy' ? 'limited' : e.timeout ? 'slow' : 'down', e.quota ? e.retryMs : null); break; }
              if (n.cap && n.cap < ep.span) { ep.span = n.cap; _keepSpan(ep); }
              span = n.span;
            }
          }
          return null;
        });
      }
      if (!got) throw lastErr || new Error('eth_getLogs: no endpoint answered');
      out.push(...got.logs);
      start = got.end + 1;
      if (prog) { prog.logs = out; prog.next = start; }
    }
    return out;
  }

  const FINAL = 64;
  const _logsCache = new Map();
  const _kept = logStore === undefined ? browserLogStore() : logStore;
  const _keptAt = new Map();
  const _qkey = (params, from) => `${cfg.chainId}|${String(cfg.pool).toLowerCase()}|${JSON.stringify(params.address)}|${JSON.stringify(params.topics)}|${from}`;
  const _blockOf = (l) => Number(BigInt(l.blockNumber));
  const _hasEveryLeaf = (params, from) => {
    const T = String(evmLog.TOPIC0.LeavesInserted).toLowerCase(), t0 = params.topics && params.topics[0];
    return (t0 == null || [].concat(t0).some((t) => String(t).toLowerCase() === T)) && from <= Number(cfg.deployBlock || 0);
  };
  const _leafCountAt = async (to) => Number(BigInt(await rpc('eth_call', [{ to: cfg.pool, data: '0x0be4f422' }, '0x' + to.toString(16)])));
  async function _leavesAddUp(params, from, logs, to, count = null) {
    if (!_hasEveryLeaf(params, from)) return null;
    const T = String(evmLog.TOPIC0.LeavesInserted).toLowerCase(), pool = String(cfg.pool).toLowerCase();
    let next = 0;
    for (const l of logs) {
      if (String((l.topics || [])[0] || '').toLowerCase() !== T || String(l.address || pool).toLowerCase() !== pool) continue;
      const [ev] = evmLog.decodeLogs([l]);      // (kept by the log, for the read that follows)
      if (!ev || Number(ev.firstLeafIndex) !== next) return false;
      next += ev.leaves.length;
    }
    try { return next === await (count || _leafCountAt(to)); } catch { return null; }
  }
  const _allTopics = () => {
    const T = evmLog.TOPIC0;
    return [T.LeavesInserted, T.NullifiersSpent, T.LockLeavesInserted, T.Wrap, T.CdpPositionInserted, T.CrossOutRecorded,
      ...(cfg.farm && cfg.farm.manager ? [T.Bonded, T.Harvested] : [])];
  };
  const _snapAddrs = () => [cfg.pool, ...(cfg.farm && cfg.farm.manager ? [cfg.farm.manager] : [])];
  const _allParams = () => ({ address: cfg.farm && cfg.farm.manager ? [cfg.pool, cfg.farm.manager] : cfg.pool, topics: [_allTopics()] });
  const _snapFits = (params) => Number(cfg.chainId) === 1 && snapshotCovers(params, { addresses: _snapAddrs(), topics: _allTopics() }) &&
    [].concat(params.address).some((a) => String(a).toLowerCase() === String(cfg.pool).toLowerCase()) &&
    [evmLog.TOPIC0.LeavesInserted, evmLog.TOPIC0.LockLeavesInserted, evmLog.TOPIC0.CdpPositionInserted].every((t) => [].concat(params.topics[0]).map((x) => String(x).toLowerCase()).includes(String(t).toLowerCase()));
  // A snapshot that could not be had because something failed at once (a pointer read that errored, a gateway that answered with an error) is asked for again, twice at most, before the
  // page gives up on it: with none, the page's first read of the pool walks the whole history block range by block range, which took minutes. No record at all is an answer, not a failure,
  // and is not asked again; an attempt that already spent 8 s or more (a gateway that hangs) is not repeated, so a slow failure never costs more than it did.
  // `to`: the block it goes to, told as soon as the pointer to it is read (null when there is none), so what comes after that block can be read while the pieces are on their way; `got`: the snapshot.
  let _snapRun = null;
  function _snapshot() {
    if (_snapRun) return _snapRun;
    let tell;
    const to = new Promise((r) => { tell = r; }), got = (async () => {
      for (let i = 0; ; i++) {
        const t0 = Date.now(), r = await _snapOnce(tell);
        if (r.got || !r.retry || i === 2 || Date.now() - t0 >= 8000) return r.got;
        await new Promise((res) => setTimeout(res, snapshotOpts.retryMs ?? 1500 * (i + 1)));
      }
    })().finally(() => tell(null));
    return (_snapRun = { to, got });
  }
  async function _snapOnce(tell) {
    let erred = false;
    let ptr = readPointer(await rpc('eth_call', [pointerCall(keccak256), 'latest']).catch(() => { erred = true; return null; }));
    if (!ptr && cfg.relayBase) ptr = await _fetch(`${cfg.relayBase}/pool/snapshot`, { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null)).catch(() => { erred = true; return null; });
    if (!ptr || !ptr.cid) return { got: null, retry: erred };
    if (Number.isSafeInteger(ptr.to)) tell(ptr.to);
    try {
      return { got: await loadSnapshot(ptr.cid, { fetchImpl: _fetch, sha256, gateways: snapshotOpts.gateways, expect: { chainId: cfg.chainId, pool: cfg.pool, addresses: _snapAddrs(), topics: _allTopics() }, onPiece: _landed, onManifest: (m) => tell(m.to), inputsLater: true }), retry: false };
    } catch { return { got: null, retry: true }; }
    finally { if (!_ahead.who) _letGo(); }
  }
  // A browser's first read of the pool downloads the pool's whole history and then tries the key on every memo in it: the link busy and the processor idle, then the other way round
  // (2026-12-25, a 5 Mbps link: 33 s, then 29 s). So while a balance waits for the history, the memos of each piece are tried as it lands, one piece at a time, and it stops when the
  // history is in, so the quick pass over the newest notes never waits behind it for longer than a piece. All that comes of it is which memos are NOT the key's, which the scan then passes
  // over (scanSliced keeps that by leaf and memo, whatever list they came in). The notes, the checks against the pool's trees and what is stored are the scan's own, as before. With no
  // workers it does nothing: the page's own thread is not given this while the page is still opening. The key is let go when the balance has its history.
  // The search for the key's bridge mints goes over each piece in the same way, in its own workers (_seekAhead): it was the longest part of a first read, three seconds after all else was known.
  const _ahead = { who: null, pieces: [], step: null, mints: [], trying: null, seeking: null };
  function _landed(logs) { _ahead.pieces.push(logs); _ahead.mints.push(logs); _tryAhead(); _seekAhead(); }
  const _letGo = () => { _ahead.who = null; _ahead.pieces = []; _ahead.mints = []; };
  // Two balances of one key wait for the same history (the front page's and its swap card's): they are one here, and what either asks for is done.
  function _aheadFor(id, o) {
    const wk = lc(id.pubHex), was = _ahead.who, who = was && was.wk === wk ? was : { wk, id, key: _scanKeyHex(id.priv), bridge: false, amounts: [], done: null, line: [], lost: false };
    if (o.bridge !== false && !who.bridge) {
      const sig = (who.amounts = _mintAmounts(id.pubHex, o.bridgeAmounts)).join(','), hints = _loadFoundHints(wk);
      who.bridge = true;
      _loadTried(wk, true, sig, _bridgeFastTried);
      who.done = (lf) => _bridgeFastTried.has(`${wk}:${sig}:${lf}`) || hints.has(lf);      // (on this device, by an earlier visit)
    }
    return (_ahead.who = who);
  }
  function _tryAhead() {
    if (_ahead.trying || !_ahead.who || !_ahead.pieces.length || typeof Worker !== 'function') return;
    _ahead.trying = _tryPieces().finally(() => { _ahead.trying = null; });
  }
  async function _tryPieces() {
    try {
      const pool = String(cfg.pool).toLowerCase(), topic = String(evmLog.TOPIC0.LeavesInserted).toLowerCase();
      while (_ahead.who && _ahead.pieces.length) {
        const logs = _ahead.pieces.shift().filter((l) => String(l.address).toLowerCase() === pool && String(l.topics[0]).toLowerCase() === topic);
        await (_ahead.step = memo.scanSliced(_ahead.who.key, indexer.index(evmLog.decodeLogs(logs)).leaves.filter(Boolean), [], () => '', { filter: _memoFilter }));
      }
    } catch { /* the scan tries whatever this did not */ }
  }
  // One turn of the key's bridge search for as long as there is work for it, three parts of it with the workers at a time so that they are never without. A scan that wants the same search waits for the
  // parts begun here and takes what they came to (_mintSaid); the parts not begun when the history is in are its own. A block is never split between pieces, so what a transaction spent and the
  // leaves it left are in one. A part is 12 nullifiers or more, as fewer are no work for workers, and with no workers, or ones that fail, nothing is done here.
  function _seekAhead() {
    const who = _ahead.who;
    if (!who || !who.bridge || who.lost || typeof Worker !== 'function') return;
    for (const logs of _ahead.mints.splice(0)) who.line.push(..._mintsIn(logs, who.done));
    const forgets = _forgets, part = () => {
      let n = 0, k = 0;
      while (k < who.line.length && (n < 12 || n + who.line[k].spent.length <= 48)) n += who.line[k++].spent.length;
      return _ahead.who === who && !who.lost && n >= 12 ? { n, of: k } : null;
    };
    if (_ahead.seeking || !part()) return;
    const lane = async () => {
      for (let p; (p = part()); ) {
        const txs = who.line.splice(0, p.of);
        const r = await _mintWalk(who.id, { nullifiersOfTx: new Map(txs.map((x) => [x.t, x.spent])) }, true, who.amounts, new Map(txs.map((x) => [x.t, x.leaves])), p.n, { here: false });
        if (!r || forgets !== _forgets) { who.lost = true; return; }
        const found = new Map(r.found.map((n) => [lc(n.leaf), n]));
        for (const x of txs) for (const lf of x.leaves) _mintSaid.set(_mintAsked(who.wk, who.amounts, x.spent, lf), found.get(lf) || null);
      }
    };
    _ahead.seeking = _inTurn(`bridge true ${who.wk}`, () => Promise.all([lane(), lane(), lane()])).catch(() => { who.lost = true; }).then(() => { _ahead.seeking = null; _seekAhead(); });
  }
  const _treesAt = (to) => { const tag = '0x' + to.toString(16); return poolTrees((slot) => rpc('eth_getStorageAt', [cfg.pool, slot, tag])); };
  async function _treesHold(logs, onChain) {
    let notes = null;
    try {
      const opts = { decodeLogs: evmLog.decodeLogs, Tree: indexer._pool.Tree, pool: cfg.pool };
      const [mine, theirs] = await Promise.all([poolSnap.treesOfAsync ? poolSnap.treesOfAsync(logs, { ...opts, workers: treeWorkers, onNotes: (keys, tree) => { notes = { keys, tree }; } }) : treesOf(logs, opts), onChain]);
      if (!sameTrees(mine, theirs)) return false;
      if (notes) indexer.built?.(notes.keys, notes.tree);      // (the scan that waits for this history wants the same tree)
      return true;
    } catch { return false; }
  }
  // The snapshot's transaction inputs (the settle calldata of the transactions that inserted lock leaves, which the lock scan would read one by one from the
  // nodes) are taken into the cache the scan reads first, but only after a few of them, drawn at random, are found equal to what a node says: a snapshot that
  // lied about one would be found out with the first draws, and the scan's own check (the lock tree's count and root on chain, strict) stands behind the rest.
  // A draw no node can answer proves nothing; with none proved, nothing is taken and the scan reads from the nodes as before.
  // (they come after the logs, and nothing waits for them but the lock scan: lockReaders)
  let _seeding = null;
  async function _seedTxInputs(snap) {
    const held = snap && await snap.txInputs;
    if (!(held instanceof Map) || !held.size) return 0;
    try {
      const keys = [...held.keys()], draws = new Set(), r = new Uint32Array(Math.min(3, keys.length));
      (globalThis.crypto || {}).getRandomValues ? globalThis.crypto.getRandomValues(r) : r.forEach((_, i) => { r[i] = Math.floor(Math.random() * 2 ** 32); });
      for (const x of r) draws.add(keys[x % keys.length]);
      // (the draws are asked together, beside the page's other reads)
      const said = await Promise.all([...draws].map((h) => rpc('eth_getTransactionByHash', [h]).then((t) => [h, t], () => [h, null])));
      let proved = 0;
      for (const [h, t] of said) {
        if (!t || !t.input) continue;
        if (String(t.input).toLowerCase() !== held.get(h)) return 0;
        proved++;
      }
      if (!proved) return 0;
      let n = 0;
      for (const [h, i] of held) if (!_txInputs.has(h)) { _txInputs.set(h, i); n++; }
      return n;
    } catch { return 0; }
  }
  const _audits = new Set();
  function _auditSnapshot(params, from, snapTo, key) {
    if (_audits.has(key)) return;
    _audits.add(key);
    setTimeout(async () => {
      try {
        const fresh = await _logsIn(params, from, snapTo);
        const c = _logsCache.get(key);
        if (!c) return;
        const id = (l) => [_blockOf(l), Number(BigInt(l.logIndex)), l.address, l.data, ...(l.topics || [])].join('|').toLowerCase();
        const old = c.logs.filter((l) => _blockOf(l) <= snapTo);
        const logs = old.length === fresh.length && old.every((l, i) => id(l) === id(fresh[i])) ? c.logs : [...fresh, ...c.logs.filter((l) => _blockOf(l) > snapTo)];
        _logsCache.set(key, { ...c, logs, snapTo: null });
        if (_kept) await _kept.put(key, { v: 1, finalTo: c.toBlock - FINAL, logs: logs.filter((l) => _blockOf(l) <= c.toBlock - FINAL) });
      } catch { _audits.delete(key); }
    }, snapshotOpts.auditMs ?? 30000);
  }
  const _logsBusy = new Map();
  async function getLogsChunked(params, from, to) {
    const key = _qkey(params, from);
    const started = Date.now();
    let queued = false;
    for (let r; (r = _logsBusy.get(key)); ) { queued = true; await r.catch(() => {}); }
    // A caller that waited behind a read of this very query takes its answer when that read reached the head the caller asked for: a block after it is read again, as ever. Every such caller
    // used to read the last 64 blocks from a node again whatever the head, one after another (a page asks the same question eight times in its first twenty seconds, 3-5 s each on the
    // gateway, so the last one waited half a minute or more). The answer is exactly what that re-read would have returned, since the head is the same; a read that finished more than 8 s ago, or
    // a caller that did not wait, always looks at the chain.
    if (queued) {
      const c = _logsCache.get(key);
      if (c && c.at && Date.now() - c.at < 8000 && c.toBlock >= to) return c.logs.filter((l) => _blockOf(l) <= to);
    }
    const run = _getLogsChunked(params, from, to, key, started);
    _logsBusy.set(key, run);
    try { return await run; } finally { if (_logsBusy.get(key) === run) _logsBusy.delete(key); }
  }
  function _keepPartial(key, cached, walkFrom, to, prog, snapTo) {
    const finalTo = Math.min(prog.next - 1, to - FINAL);
    if (finalTo < walkFrom) return;
    const logs = [...(cached ? cached.logs.filter((l) => _blockOf(l) < walkFrom) : []), ...prog.logs.filter((l) => _blockOf(l) <= finalTo)];
    _logsCache.set(key, { toBlock: finalTo + FINAL, logs, stored: true, snapTo, ...(cached && cached.snap ? { snap: true } : {}) });
    if (_kept) _kept.put(key, { v: 1, finalTo, logs, ...(snapTo ? { snap: snapTo } : {}) }).catch(() => {});
  }
  async function _getLogsChunked(params, from, to, key, started) {
    let cached = _logsCache.get(key);
    if (!cached && _kept) {
      const rec = await (_keptReads.get(key) || _kept.get(key).catch(() => null));
      _keptReads.delete(key);
      if (rec && rec.v === 1 && Array.isArray(rec.logs) && Number.isFinite(rec.finalTo)) _logsCache.set(key, cached = { toBlock: rec.finalTo + FINAL, logs: rec.logs, stored: true, snapTo: Number.isSafeInteger(rec.snap) ? rec.snap : null });
    }
    if (cached && !cached.stored && to <= cached.toBlock - FINAL) return cached.logs.filter((l) => _blockOf(l) <= to);
    let snapTo = cached ? cached.snapTo || null : null;
    // A first read waits for none of its parts longer than it must: the blocks after the snapshot and the pool's own trees are asked for once the pointer to it says how far it goes.
    // A part asked for ahead that failed, or does not fit what came, is asked for again where it was asked before.
    const ahead = (p) => { p.catch(() => {}); return p; };
    let after = null, chainTrees = null;
    if (!cached && from <= Number(cfg.deployBlock || 0) && _snapFits(params)) {
      const snap = _snapshot(), end = await snap.to;
      if (end != null && end < to) { const at = Math.max(from, end + 1); after = { at, logs: ahead(_logsIn(params, at, to, null, started)) }; chainTrees = ahead(_treesAt(to)); }
      const s = await snap.got;
      if (s && s.manifest.to < to) { snapTo = s.manifest.to; cached = { toBlock: snapTo + FINAL, logs: selectLogs(s.logs, params), stored: true, snap: true }; _seeding = _seedTxInputs(s); }
    }
    const walkFrom = cached ? Math.max(from, cached.toBlock - FINAL + 1) : from;
    const count = cached && cached.stored && !cached.snap && _hasEveryLeaf(params, from) ? ahead(_leafCountAt(to)) : null;
    const prog = { next: walkFrom, logs: [] };
    let fresh = after && after.at === walkFrom ? await after.logs.catch(() => null) : null;
    if (!fresh) try { fresh = await _logsIn(params, walkFrom, to, prog, started); } catch (e) { _keepPartial(key, cached, walkFrom, to, prog, snapTo); throw e; }
    let logs = [...(cached ? cached.logs.filter((l) => _blockOf(l) < walkFrom) : []), ...fresh].filter((l) => _blockOf(l) <= to);
    let sound = true;
    if (cached && cached.snap ? !(await _treesHold(logs, ahead((chainTrees || _treesAt(to)).catch(() => _treesAt(to))))) : cached && cached.stored && (await _leavesAddUp(params, from, logs, to, count)) === false) {
      logs = await _logsIn(params, from, to, null, started);
      sound = (await _leavesAddUp(params, from, logs, to)) !== false;
      snapTo = null;
      if (_kept) _kept.del(key).catch(() => {});
    }
    _logsCache.set(key, { toBlock: to, logs, snapTo, at: Date.now() });
    if (_kept && sound && Date.now() - (_keptAt.get(key) || 0) > 60000) {
      _keptAt.set(key, Date.now());
      const keep = () => { _kept.put(key, { v: 1, finalTo: to - FINAL, logs: logs.filter((l) => _blockOf(l) <= to - FINAL), ...(snapTo ? { snap: snapTo } : {}) }).catch(() => {}); };
      // (a first read's is fifty thousand logs, and the copy of them holds the thread: it is made once the answer that waits for this read is out)
      if (cached && cached.snap) setTimeout(keep, snapshotOpts.keepMs ?? 2500); else keep();
    }
    if (snapTo) _auditSnapshot(params, from, snapTo, key);
    return logs;
  }
  async function headBlock() { return parseInt(await rpc('eth_blockNumber', []), 16); }
  // While the chain is asked for its newest block: the history kept on this device is read, and with none kept the snapshot is begun.
  const _keptReads = new Map();
  function _firstLook(from) {
    const params = _allParams(), key = _qkey(params, from);
    if (_logsCache.has(key) || _logsBusy.has(key) || _keptReads.has(key)) return;
    const kept = _kept ? _kept.get(key).catch(() => null) : Promise.resolve(null);
    if (_kept) _keptReads.set(key, kept);
    if (from <= Number(cfg.deployBlock || 0) && _snapFits(params)) kept.then((rec) => { if (!rec) _snapshot(); });
  }
  async function fetchEvents({ fromBlock = cfg.deployBlock, toBlock = 'latest', include = [] } = {}) {
    const from = typeof fromBlock === 'number' ? fromBlock : parseInt(String(fromBlock), 16);
    if (toBlock === 'latest') _firstLook(from);
    const to = toBlock === 'latest' ? await headBlock() : (typeof toBlock === 'number' ? toBlock : parseInt(String(toBlock), 16));
    const inc = new Set(include);
    const T = evmLog.TOPIC0;
    const manager = cfg.farm && cfg.farm.manager ? String(cfg.farm.manager).toLowerCase() : null;
    const all = _allTopics();
    const want = new Set([T.LeavesInserted, T.NullifiersSpent, T.LockLeavesInserted,
      ...(inc.has('wraps') ? [T.Wrap] : []), ...(inc.has('cdp') ? [T.CdpPositionInserted] : []), ...(inc.has('crossouts') ? [T.CrossOutRecorded] : []),
      ...(inc.has('bonds') && manager ? [T.Bonded, T.Harvested] : [])].map((t) => String(t).toLowerCase()));
    const managerTopics = new Set([T.Bonded, T.Harvested].map((t) => String(t).toLowerCase()));
    const poolLc = String(cfg.pool).toLowerCase();
    const logs = (await getLogsChunked(_allParams(), from, to)).filter((l) => {
      const t = String((l.topics || [])[0] || '').toLowerCase(), a = String(l.address || '').toLowerCase();
      if (!want.has(t)) return false;
      if (managerTopics.has(t)) return !!manager && a === manager;
      return !inc.size || !a || a === poolLc;
    });
    return evmLog.decodeLogs(logs);
  }

  const lc = (h) => String(h == null ? '' : h).toLowerCase();
  const _cbtcRec = makeCbtcNoteRecovery({ hmac, sha256: vendorSha256, curveOrder: SECP_N });
  let _rec = null;
  const recovery = () => _rec || (_rec = makeConfidentialRecovery({
    pool, memo, keccak256, secp, hmac, sha256: vendorSha256, curveOrder: SECP_N, lockScan: _lockScan, airdrop: _airdrop, cdp: _cdp,
    bpp: { H: bppH(), G: BPP_G }, bridgeWorkers: _bridgeWorkers,
  }));
  const _rev = (h) => (String(h).replace(/^0x/, '').match(/../g) || []).reverse().join('');
  const _ckKey = (pubHex) => `tacit-memo-ck-v1:${network || activeNetwork()}:${_hex(sha256(new TextEncoder().encode('tacit-memo-ck-v1:' + lc(pubHex)))).slice(0, 32)}`;
  // A digest of the leaves below `upTo`, taken a block of 256 at a time, each block folded into the one before. `state` ({ at, h }, the fold over the
  // whole blocks below `at`) lets a caller that asks again for a larger `upTo` carry on from where it stopped instead of reading every leaf again; the value
  // is the same either way, and the same as before the state existed, so a checkpoint kept by an older page is still read.
  const _enc = new TextEncoder();
  // SHA-256 as the browser does it where it can (off this thread, and many times faster than the one in script), else the script's: one value, so what either wrote the other reads.
  const _browserSha = async (b) => { const c = globalThis.crypto; return c && c.subtle ? new Uint8Array(await c.subtle.digest('SHA-256', b)) : null; };
  const _shaHex = async (text) => { const b = _enc.encode(text); return _hex((await _browserSha(b).catch(() => null)) || sha256(b)); };
  // hands the thread back for a moment, without the second's wait a timer has in a background tab
  const _handBack = () => new Promise((r) => { if (typeof MessageChannel === 'undefined') return setTimeout(r, 0); const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });
  function _leavesBlock(leaves, from, to) {
    let s = '';
    for (let j = from; j < to; j++) { const l = leaves[j]; s += lc(l.leaf) + '|' + (typeof l.memo === 'string' ? l.memo : JSON.stringify(l.memo ?? '')) + ';'; }
    return _enc.encode(s);
  }
  const _joined = (h, b) => { const c = new Uint8Array(32 + b.length); c.set(h); c.set(b, 32); return c; };
  const _fold = (h, b) => sha256(_joined(h, b));
  // takes `state` over the whole blocks below `upTo` with the browser's own hash; what it does not do (no such hash here, or it failed) _leavesDigest does. `state.was`, a Map, is given the fold at each
  async function _foldAhead(leaves, upTo, state) {
    try {
      while (state.at + 256 <= upTo) {
        const h = await _browserSha(_joined(state.h, _leavesBlock(leaves, state.at, state.at + 256)));
        if (!h) return;
        state.h = h; state.at += 256; state.was?.set(state.at, h);
      }
    } catch { }
  }
  function _leavesDigest(leaves, upTo, state = { at: 0, h: new Uint8Array(32) }) {
    while (state.at + 256 <= upTo) { state.h = _fold(state.h, _leavesBlock(leaves, state.at, state.at + 256)); state.at += 256; }
    return _hex(state.at < upTo ? _fold(state.h, _leavesBlock(leaves, state.at, upTo)) : state.h);
  }
  async function _loadMemoCk(key, leaves, state) {
    if (typeof localStorage === 'undefined') return null;
    try {
      const o = JSON.parse(localStorage.getItem(key) || 'null');
      if (!o || o.v !== 1 || !Number.isInteger(o.upTo) || o.upTo < 1 || o.upTo > leaves.length || !Array.isArray(o.mine)) return null;
      await _foldAhead(leaves, o.upTo, state);
      if (o.digest === _leavesDigest(leaves, o.upTo, state)) return o;
    } catch { }
    state.at = 0; state.h = new Uint8Array(32);      // (the leaves are not the ones it was made of: the scan begins at the first, and so do its checkpoints)
    return null;
  }
  // `upTo` below the end of the leaves is a partial checkpoint: a scan cut short keeps how far it got (everything below it opened or ruled out) and the next one
  // starts there; it is read back by _loadMemoCk like any other, whose digest says whether the leaves below it are still the same.
  function _saveMemoCk(key, leaves, found, upTo = leaves.length, state = undefined) {
    if (typeof localStorage === 'undefined' || !leaves.length || !(upTo >= 1) || upTo > leaves.length) return;
    try { localStorage.setItem(key, JSON.stringify({ v: 1, upTo, digest: _leavesDigest(leaves, upTo, state), mine: found.filter((n) => n.leafIndex < upTo).map((n) => n.leafIndex) })); } catch {}
  }
  const _bridgeFound = new Map();
  const _bridgeFastTried = new Set();
  const _bridgeTried = new Set();
  // A bridge mint is looked for among the transactions that spent something and left a leaf with no memo. The first search (`fast`) is for TAC alone, and for no amount above all there is of it
  // (21,000,000, in units of 10^-8). A leaf the farm names as a deposit's receipt is that receipt and no note, so it is not looked for: they were a third of the whole.
  const ALL_TAC = 2_100_000_000_000_000n;
  const _mintAmounts = (pubHex, given) => [...new Set([...(given || []), ..._storedBridgeAmounts(pubHex)].map((v) => { try { return BigInt(v); } catch { return 0n; } }).filter((v) => v > 0n).map(String))].sort();
  const _mintAssets = (fast) => [...new Map(_poolAssets.filter((a) => a.bitcoinLink && (!fast || a.ticker === 'TAC' || a.ticker === 'cTAC')).map((a) => [lc(a.assetId), { assetId: a.assetId }])).values()];
  const _mintWalk = (id, tx, fast, amounts, unexplained, maxNullifiers, more = {}) => recovery().walkBridgeMints({ priv: id.priv, tx, unexplained, assets: _mintAssets(fast), values: amounts.map((v) => BigInt(v)),
    destIndexes: fast ? 1 : 8, maxExp: fast ? 15 : 18, most: fast ? ALL_TAC : null, maxNullifiers, ...more });
  const _receiptsIn = (events) => new Set((events || []).filter((e) => e && e.type === 'Bonded').map((e) => lc(e.receipt)));
  // What the first search came to for a leaf while the history was still landing (_seekAhead): the note, or null, by all that was asked: the key, the amounts, what its transaction spent, the leaf.
  // The scan takes an answer only to its own question, over the history that was checked. Dropped with the key, by forget below.
  const _mintSaid = new Map();
  const _mintAsked = (wk, amounts, spent, leaf) => [wk, amounts.join(','), spent.join(','), leaf].join('|');
  // The transactions of a piece of the history that the search looks at, with the leaves of each that were not looked for before.
  function _mintsIn(logs, done) {
    const events = evmLog.decodeLogs(logs), { nullifiersOfTx } = recovery().txIndex(events), receipts = _receiptsIn(events), by = new Map();
    for (const e of events) {
      if (e.type !== 'LeavesInserted' || !e.txHash) continue;
      const t = lc(e.txHash), spent = nullifiersOfTx.get(t);
      if (spent) e.leaves.forEach((lf, i) => { if ((!e.memos[i] || e.memos[i] === '0x') && !receipts.has(lc(lf)) && !done(lc(lf))) (by.get(t) || by.set(t, { t, spent, leaves: [] }).get(t)).leaves.push(lc(lf)); });
    }
    return [...by.values()];
  }
  const _triedStoreKey = (wk, fast) => `tacit-bridge-tried-v2:${network || activeNetwork()}:${fast ? 'fast' : 'full'}:${wk}`;
  const _foundStoreKey = (wk) => `tacit-bridge-found-v1:${network || activeNetwork()}:${wk}`;
  function _loadFoundHints(wk) {
    if (typeof localStorage === 'undefined') return new Map();
    try { return new Map((JSON.parse(localStorage.getItem(_foundStoreKey(wk)) || '[]') || []).filter((h) => h && h.leaf).map((h) => [lc(h.leaf), h])); } catch { return new Map(); }
  }
  function _saveFoundHints(wk, hints) {
    if (typeof localStorage === 'undefined') return;
    try { localStorage.setItem(_foundStoreKey(wk), JSON.stringify([...hints.values()].slice(-512))); } catch {}
  }
  function _loadTried(wk, fast, sig, into) {
    if (typeof localStorage === 'undefined') return;
    try { const o = JSON.parse(localStorage.getItem(_triedStoreKey(wk, fast)) || 'null'); if (o && o.sig === sig) for (const lf of o.leaves || []) into.add(`${wk}:${sig}:${lf}`); } catch {}
  }
  function _saveTried(wk, fast, sig, from) {
    if (typeof localStorage === 'undefined') return;
    const pre = `${wk}:${sig}:`, leaves = [...from].filter((x) => x.startsWith(pre)).map((x) => x.slice(pre.length)).slice(-6000);
    try { localStorage.setItem(_triedStoreKey(wk, fast), JSON.stringify({ sig, leaves })); } catch {}
  }
  const _netName = network || activeNetwork();
  const _bridgeHintKeys = (pubHex) => {
    const p = lc(pubHex).replace(/^0x/, '');
    return { journal: `tacit-burndep-bridge-v1:${_netName}:${p}`, own: `tacit-bridge-amounts-v1:${_netName}:${p}` };
  };
  function _storedBridgeAmounts(pubHex) {
    if (typeof localStorage === 'undefined') return [];
    const k = _bridgeHintKeys(pubHex), out = [];
    const num = (v) => { const x = v && typeof v === 'object' ? v.__big : v; return /^\d+$/.test(String(x ?? '')) ? String(x) : null; };
    try { for (const r of JSON.parse(localStorage.getItem(k.journal) || '[]') || []) for (const v of [r?.source?.amount, r?.dest?.value]) { const x = num(v); if (x) out.push(x); } } catch {}
    try { for (const v of JSON.parse(localStorage.getItem(k.own) || '[]') || []) { const x = num(v); if (x) out.push(x); } } catch {}
    return out;
  }
  function addBridgeAmountHint(walletPriv, amount) {
    const v = BigInt(amount);
    if (v <= 0n) throw new Error('addBridgeAmountHint: amount must be positive');
    if (typeof localStorage === 'undefined') return false;
    const k = _bridgeHintKeys(identity(walletPriv).pubHex).own;
    let list = [];
    try { list = JSON.parse(localStorage.getItem(k) || '[]') || []; } catch {}
    if (!list.includes(v.toString())) list.push(v.toString());
    try { localStorage.setItem(k, JSON.stringify(list.slice(-32))); return true; } catch { return false; }
  }
  const _btcHistoryCache = new Map();
  const BTC_HISTORY_TTL_MS = 10 * 60 * 1000;
  function _defaultBtcHistory(priv) {
    const key = _hex(sha256(secp.getPublicKey(privBytes(priv), true)));
    const hit = _btcHistoryCache.get(key);
    if (hit && Date.now() - hit.at < BTC_HISTORY_TTL_MS) return hit.promise;
    const hrp = Number(cfg.chainId) === 1 ? 'bc' : 'tb';
    // the key's own script history is read through the private route (a page that names its own fetch, a test's, reads with that); a road that fails fails the read, and it is not read in the open
    const promise = (fetchImpl ? Promise.resolve({}) : routedHistoryOptions(hrp)).then((route) => makeBtcHistoryProvider({ fetchImpl: _fetch, sha256, hrp, store: _kept, ...route }).history(priv));
    const entry = { at: Date.now(), promise };
    _btcHistoryCache.set(key, entry);
    promise.catch(() => { entry.at = Date.now() - BTC_HISTORY_TTL_MS + 60000; });
    return promise;
  }
  let _forgets = 0;
  const forget = () => { _forgets++; _letGo(); _ownKeys.clear(); _btcHistoryCache.clear(); _bridgeFound.clear(); _mintSaid.clear(); _wrapWalks.clear(); _wrapMemos.clear(); _walking.clear(); _notMine.clear(); };
  _keyForgetters.add(forget);
  const _lockVBtcCache = new Map();
  async function _cbtcLockVBtcMany(outputs) {
    const sel = '0x' + _selector('cbtcLockVBtc(bytes32)');
    const rows = (outputs || []).map((o) => ({ txid: o.txid, vout: o.vout, outpoint: pool.outpointKey('0x' + _rev(o.txid), o.vout) }));
    const ask = [...new Set(rows.map((r) => r.outpoint).filter((op) => !_lockVBtcCache.has(op)))];
    for (let i = 0; i < ask.length; i += 200) {
      const part = ask.slice(i, i + 200);
      const got = await _multicall(part.map((op) => ({ to: cfg.pool, data: sel + _word(op) })), ownCall).catch(() => null);
      for (let j = 0; j < part.length; j++) {
        const r = got && got[j] != null ? got[j] : await ownCall(cfg.pool, sel + _word(part[j]));
        const vBtc = BigInt(r && r !== '0x' ? r : '0x0');
        if (vBtc > 0n) _lockVBtcCache.set(part[j], vBtc);
      }
    }
    return rows.map((r) => ({ ...r, vBtc: _lockVBtcCache.get(r.outpoint) || 0n }));
  }

  async function _cbtcLockStateMany(outputs) {
    const sels = ['cbtcLockVBtc(bytes32)', 'cbtcLockSpent(bytes32)', 'cbtcLockRedeemed(bytes32)'].map((sig) => '0x' + _selector(sig));
    const ops = (outputs || []).map((o) => pool.outpointKey('0x' + _rev(o.txid), o.vout));
    const flag = (r) => !!(r && r !== '0x' && BigInt(r) !== 0n);
    const out = [];
    for (let i = 0; i < ops.length; i += 200) {
      const part = ops.slice(i, i + 200);
      const got = await _multicall(part.flatMap((op) => sels.map((sel) => ({ to: cfg.pool, data: sel + _word(op) }))), ownCall).catch(() => null);
      for (let j = 0; j < part.length; j++) {
        const outpoint = part[j];
        const v = await Promise.all(sels.map((sel, k) => (got && got[3 * j + k] != null ? got[3 * j + k] : ownCall(cfg.pool, sel + _word(outpoint)))));
        const vBtc = BigInt(v[0] && v[0] !== '0x' ? v[0] : '0x0');
        if (vBtc > 0n) _lockVBtcCache.set(outpoint, vBtc);
        out.push(vBtc > 0n ? { outpoint, vBtc, spent: flag(v[1]), redeemed: flag(v[2]) } : { outpoint, vBtc, spent: false, redeemed: false });
      }
    }
    return out;
  }
  async function cbtcLockState(txid, vout) {
    return (await _cbtcLockStateMany([{ txid, vout }]))[0];
  }

  async function syncCbtcLockReservations(walletPriv, { btcHistory = null } = {}) {
    const id = identity(walletPriv);
    const h = typeof btcHistory === 'function' ? await btcHistory(id.priv) : (btcHistory || await _defaultBtcHistory(id.priv));
    const recorded = new Set((await _cbtcLockVBtcMany(h.lockOutputs)).filter((r) => r.vBtc > 0n).map((r) => `${r.txid}:${r.vout}`));
    const locks = (h.lockOutputs || []).filter((o) => recorded.has(`${o.txid}:${o.vout}`));
    const states = new Map((await _cbtcLockStateMany(locks)).map((st, i) => [`${locks[i].txid}:${locks[i].vout}`, st]));
    return syncProtectedOutpoints({ lockOutputs: locks, lockState: (txid, vout) => states.get(`${txid}:${vout}`) });
  }

  const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
  // A read through the wallet-read gateway (`call` is not the shared reader) is carried in bodies of at most 32 KB, so it goes in groups of about 40 calls (<= ~18 KB of hex), one request each, a few at a
  // time, and the results are put end to end in the order asked. A group that fails fails the whole read: nothing is filled in for it as "zero" or "not found".
  const MULTICALL_GROUP = 40, MULTICALL_GROUP_HEX = 18_000, MULTICALL_PARALLEL = 4;
  async function _multicall(calls, call = ethCall) {
    if (!calls.length) return [];
    if (call !== ethCall) {
      const groups = [];
      let cur = [], size = 0;
      for (const c of calls) {
        const w = String(c.data).length + 450;   // (the hex one entry takes: its address, its flag, its offset and length words, its padded data)
        if (cur.length && (cur.length >= MULTICALL_GROUP || size + w > MULTICALL_GROUP_HEX)) { groups.push(cur); cur = []; size = 0; }
        cur.push(c); size += w;
      }
      if (cur.length) groups.push(cur);
      if (groups.length > 1) {
        const res = [];
        for (let i = 0; i < groups.length; i += MULTICALL_PARALLEL) res.push(...await Promise.all(groups.slice(i, i + MULTICALL_PARALLEL).map((g) => _multicallOne(g, call))));
        return res.flat();
      }
    }
    return _multicallOne(calls, call);
  }
  async function _multicallOne(calls, call) {
    const bodies = calls.map(({ to, data }) => {
      const d = String(data).replace(/^0x/, '');
      return _word(to) + _word(1n) + _word(0x60n) + _word(BigInt(d.length / 2)) + d.padEnd(Math.ceil(d.length / 64) * 64, '0');
    });
    let off = calls.length * 32;
    const heads = bodies.map((b) => { const o = _word(BigInt(off)); off += b.length / 2; return o; });
    const out = String(await call(MULTICALL3, '0x82ad56cb' + _word(0x20n) + _word(BigInt(calls.length)) + heads.join('') + bodies.join(''))).replace(/^0x/, '');
    const at = (i) => BigInt('0x' + (out.slice(i * 64, i * 64 + 64) || '0'));
    const arr = Number(at(0)) / 32;
    return calls.map((_, i) => {
      const e = arr + 1 + Number(at(arr + 1 + i)) / 32;
      if (at(e) !== 1n) return null;
      const b = e + Number(at(e + 1)) / 32, len = Number(at(b));
      return '0x' + out.slice(64 * (b + 1), 64 * (b + 1) + len * 2);
    });
  }

  const _topic = (sig) => '0x' + _hex(keccak256(new TextEncoder().encode(sig)));
  const _addrTopic = (a) => '0x' + '0'.repeat(24) + String(a).replace(/^0x/, '').toLowerCase();
  let _btcScripts = null;
  async function cbtcBonds(walletPriv, { accounts = [], btcHistory = null } = {}) {
    const engine = lc(cfg.collateralEngine);
    if (!engine || !cfg.pool) return { maintenanceBps: 0n, graceWindow: 0n, locks: [] };
    const id = identity(walletPriv);
    const helpers = [[cfg.cbtcEscrowHelper, 'helper'], ...(cfg.cbtcEscrowHelpersRetired || []).map((a) => [a, 'retired'])].filter(([a]) => a).map(([a, src]) => [lc(a), src]);
    const accts = [...new Set([account(walletPriv).address, ...accounts].filter(Boolean).map(lc))];
    const history = typeof btcHistory === 'function' ? btcHistory(id.priv) : Promise.resolve(btcHistory || _defaultBtcHistory(id.priv));
    const [hist, posts] = await Promise.all([
      history.catch(() => null),
      headBlock().then((to) => getLogsChunked({
        address: [engine, ...helpers.map(([a]) => a)],
        topics: [[_topic('EscrowPosted(bytes32,address,uint256)'), _topic('HelperEscrowPosted(bytes32,address,uint256)')], null, accts.map(_addrTopic)],
      }, Number(cfg.deployBlock || 0), to)),
    ]);
    _btcScripts ||= makeBtcHistoryProvider({ fetchImpl: _fetch, sha256, hrp: Number(cfg.chainId) === 1 ? 'bc' : 'tb' });
    const everydaySpk = _hex(_btcScripts.walletScripts(id.priv).funding).toLowerCase();
    const outputs = new Map();
    for (const o of hist?.lockOutputs || []) outputs.set(lc(pool.outpointKey('0x' + _rev(o.txid), o.vout)), o);
    const ops = [...new Set([...outputs.keys(), ...posts.map((l) => lc(l.topics[1]))])];
    const own = [[cfg.pool, 'cbtcLockVBtc(bytes32)'], [cfg.pool, 'cbtcMinted(bytes32)'], [cfg.pool, 'cbtcLockSpent(bytes32)'], [cfg.pool, 'cbtcLockRedeemed(bytes32)'],
      [engine, 'escrowTotal(bytes32)'], [engine, 'escrowSlashed(bytes32)']];
    const shares = [...helpers.flatMap(([contract, src]) => accts.map((acct) => ({ contract, src, acct, sig: 'helperEscrowOf(bytes32,address)' }))),
      ...accts.map((acct) => ({ contract: engine, src: 'engine', acct, sig: 'escrowOf(bytes32,address)' }))];
    const per = own.length + shares.length;
    const r = await _multicall([
      { to: engine, data: '0x' + _selector('escrowMaintenanceBps()') },
      ...ops.flatMap((op) => [
        ...own.map(([to, sig]) => ({ to, data: '0x' + _selector(sig) + _word(op) })),
        ...shares.map((s) => ({ to: s.contract, data: '0x' + _selector(s.sig) + _word(op) + _word(s.acct) })),
      ]),
    ], ownCall);   // (it names the key's own outpoints and accounts)
    const n = (x) => (x && x !== '0x' ? BigInt(x.slice(0, 66)) : 0n);
    const maintenanceBps = n(r[0]);
    const locks = [];
    ops.forEach((op, i) => {
      const v = r.slice(1 + i * per, 1 + (i + 1) * per).map(n);
      const [vBtc, minted, spent, redeemed, total, slashed] = v;
      const mine = shares.map((s, j) => ({ ...s, share: v[own.length + j] })).filter((s) => s.share > 0n);
      if (vBtc === 0n && !mine.length) return;
      const state = slashed ? 'slashed' : spent ? (minted ? 'forfeit' : 'free') : redeemed ? 'free' : minted ? 'backing' : 'pending';
      const out = outputs.get(op) || null, takeable = state === 'pending' || state === 'free';
      locks.push({
        op, txid: out?.txid || null, vout: out ? out.vout : null, vBtc, state, total, minted: !!minted, spent: !!spent, redeemed: !!redeemed, slashed: !!slashed,
        everyday: !!out && out.spk === everydaySpk && !spent && !redeemed, health: null, par: null,
        bonds: mine.map((s) => ({
          src: s.src, contract: s.contract, account: s.acct, share: s.share,
          take: takeable ? { to: s.contract, data: '0x' + _selector(s.src === 'engine' ? 'claimEscrow(bytes32)' : 'reclaimEscrow(bytes32)') + _word(op) } : null,
        })),
      });
    });
    const backing = locks.filter((l) => l.state === 'backing');
    if (backing.length) {
      const p = await _multicall(backing.map((l) => ({ to: engine, data: '0x' + _selector('wstEthForBtc(uint256)') + _word(l.vBtc) }))).catch(() => []);
      backing.forEach((l, i) => { const par = n(p[i]); l.par = par > 0n ? par : null; });
    }
    let graceWindow = 0n;
    if (maintenanceBps > 0n && backing.length) {
      const h = await _multicall([
        { to: engine, data: '0x' + _selector('escrowGraceWindow()') },
        ...backing.flatMap((l) => [{ to: engine, data: '0x' + _selector('checkEscrowHealth(bytes32)') + _word(l.op) }, { to: engine, data: '0x' + _selector('escrowUnhealthySince(bytes32)') + _word(l.op) }]),
      ]);
      graceWindow = n(h[0]);
      backing.forEach((l, i) => {
        const x = h[1 + 2 * i], since = n(h[2 + 2 * i]);
        if (!x) return;
        const w = (k) => BigInt('0x' + x.slice(2 + 64 * k, 66 + 64 * k));
        l.health = { healthy: w(0) === 1n, have: w(1), want: w(2), flaggedAt: since, due: since > 0n ? since + graceWindow : 0n };
      });
    }
    const rank = { forfeit: 0, free: 1, pending: 2, backing: 3, slashed: 4 };
    locks.sort((a, b) => rank[a.state] - rank[b.state] || (b.health && !b.health.healthy) - (a.health && !a.health.healthy));
    return { maintenanceBps, graceWindow, locks };
  }

  const _knownAssets = (notes) => [...new Set([..._poolAssets.map((a) => a.assetId), ...notes.map((n) => n.asset)].map(lc))];

  const _spentDeposits = new Set();
  async function _stillWaiting(deposits) {
    const ask = deposits.filter((d) => !_spentDeposits.has(lc(d.depositId)));
    const sel = '0x' + _selector('depositStatus(bytes32)');
    const got = await _multicall(ask.map((d) => ({ to: cfg.pool, data: sel + _word(d.depositId) })), ownCall).catch(() => null);
    const waiting = [];
    for (let i = 0; i < ask.length; i++) {
      let r = got && got[i] != null ? got[i] : null;
      if (r == null) { try { r = await ownCall(cfg.pool, sel + _word(ask[i].depositId)); } catch { r = null; } }
      if (r && r !== '0x' && BigInt(r) === 2n) _spentDeposits.add(lc(ask[i].depositId)); else waiting.push(ask[i]);
    }
    return waiting;
  }

  let _paths = { root: null, at: new Map() };
  function _pathAt(tree, root, leafIndex) {
    if (_paths.root !== root) _paths = { root, at: new Map() };
    let p = _paths.at.get(leafIndex);
    if (!p) _paths.at.set(leafIndex, (p = tree.rootAndPath(leafIndex).path));
    return p;
  }
  // Two whole scans of one key at once (the front page's and its swap card's, or one begun ahead of being asked for) take turns at each search, so the second finds the work of the first done and
  // passes over it instead of doing it again beside it.
  const _turns = new Map();
  function _inTurn(name, f) {
    const mine = (_turns.get(name) || Promise.resolve()).then(f), over = mine.then(() => {}, () => {});
    _turns.set(name, over);
    over.then(() => { if (_turns.get(name) === over) _turns.delete(name); });
    return mine;
  }
  const _wrapWalks = new Map();
  // What the walks of a key have worked out, kept for the next walk of it (the walk runs again for every new wrap in the pool): derived from the key, so dropped with it, by forget above.
  const _wrapMemos = new Map();
  const _walking = new Map();
  // The WebAssembly the scan's workers use, for what is searched here (the walk over the key's own deposits, and the payment locks): null where it does not run, and that is then all script.
  let _fast = null;
  const _fastScan = () => (_fast ||= import('./scan-fast.js').then((m) => m.scanFast({ checkShared: (key, point) => secp.ProjectivePoint.fromHex(_hex(point)).multiply(key).toRawBytes(true) }), () => null));
  async function _walkWrapsOf(id, events) {
    const assets = [...new Map(_poolAssets.map((a) => [lc(a.assetId), a])).values()];
    const ids = new Map();
    let s = assets.map((a) => `${lc(a.assetId)}=${_wrapIndexHint(id.pubHex, a.assetId)}`).join(',') + '#';
    for (const e of events || []) {
      if (!e || e.type !== 'Wrap') continue;
      const k = lc(e.assetId);
      (ids.get(k) || ids.set(k, new Set()).get(k)).add(lc(e.depositId));
      s += `${k}|${lc(e.depositId)}|${e.amount};`;
    }
    const key = _hex(sha256(new TextEncoder().encode(s)));
    const wk = lc(id.pubHex), kept = _wrapWalks.get(wk);
    let w = kept && kept.key === key ? kept.w : null;
    if (!w) {
      const run = _walking.get(wk + key) || (() => { const R = recovery(), memo = _wrapMemos.get(wk) || _wrapMemos.set(wk, R.newWrapMemo()).get(wk), r = _fastScan().then((fast) => R.walkWrapsSliced({ priv: id.priv, events, assets, memo, fast, minIndex: (assetId) => _wrapIndexHint(id.pubHex, assetId) })); _walking.set(wk + key, r); r.then(() => _walking.delete(wk + key), () => _walking.delete(wk + key)); return r; })();
      const forgets = _forgets;
      w = await run;
      const byAsset = new Map(w.scanned.map((sc) => [lc(sc.assetId), { ids: ids.get(lc(sc.assetId)) || new Set(), through: sc.scannedThrough, used: new Set(w.found.filter((n) => lc(n.asset) === lc(sc.assetId)).map((n) => n.index)) }]));
      if (forgets === _forgets) _wrapWalks.set(wk, { key, w, byAsset });
    }
    return { found: w.found.map((n) => ({ ...n })), scanned: w.scanned.map((sc) => ({ ...sc })) };
  }

  async function _scanNotes({ walletPriv, events, deep = false, cbtc = true, btcHistory = null, bridge = true, bridgeAmounts = [], recent = 0, whole = null }) {
    const R = recovery();
    const id = identity(walletPriv);
    const { leaves, spent } = indexer.index(events);
    const tree = indexer.buildTree(leaves);
    await tree.prepare?.(treeWorkers);
    const root = tree.root();
    const slot = new Map();
    leaves.forEach((l, i) => { if (l) slot.set(lc(l.leaf), i); });
    const nu = (n, leaf) => pool.nativeNu(n.owner, n.secret, leaf);
    const memoNu = (n, leaf) => {
      if (n.receiveIndex != null) {
        const nk = receiveNk(walletPriv, n.receiveIndex);
        if (lc(pool.nkToOwner(nk)) !== lc(n.owner)) throw new Error('not this key\'s receive owner');
        n.secret = nk;
      }
      return nu(n, leaf);
    };
    const all = new Map();
    const diag = { errors: {} };
    const addDerived = (n, source, extra = {}) => {
      const lf = lc(n.leaf), leafIndex = slot.get(lf);
      if (leafIndex == null) return false;
      const held = all.get(lf);
      if (held) {
        if (held.inboundUnverified) { held.inboundUnverified = false; held.keyDerivedBy = source; }
        return false;
      }
      all.set(lf, { value: BigInt(n.value), blinding: n.blinding, secret: n.secret, asset: n.asset, owner: n.owner, cx: n.cx, cy: n.cy, leaf: n.leaf, leafIndex, nullifier: nu(n, n.leaf), source, ...extra });
      return true;
    };
    // (the digest of the leaves, as far as the checkpoint's check took it: the checkpoints this scan writes carry on from there, so every leaf is read once)
    const _ck = _ckKey(id.pubHex), ckState = { at: 0, h: new Uint8Array(32) };
    const held = leaves.filter(Boolean);
    let covered = recent > 0 && !deep ? await _loadMemoCk(_ck, leaves, ckState) : null;
    // (the newest notes alone, unless nearly all the rest was ruled out while the history landed: the whole is then as soon done)
    const quick = recent > 0 && !covered && memo.untried(_scanKeyHex(id.priv), held, 4 * recent) > 4 * recent;
    if (quick) { cbtc = false; bridge = false; } else whole?.();
    const emptyLeaves = leaves.filter((l) => l && (!l.memo || l.memo === '0x'));
    diag.leaves = leaves.filter(Boolean).length; diag.emptyMemoLeaves = emptyLeaves.length;
    const btcHist = cbtc && emptyLeaves.length
      ? Promise.resolve().then(() => (typeof btcHistory === 'function' ? btcHistory(id.priv) : (btcHistory || _defaultBtcHistory(id.priv))))
      : null;
    let btcIn = false;
    if (btcHist) btcHist.catch(() => {}).then(() => { btcIn = true; });

    const wk = lc(id.pubHex);
    const fast = !deep, forgets = _forgets;
    diag.quick = quick;
    diag.bridge = { attempted: false, found: 0, unexplainedLeaves: 0, unsearchedLeaves: 0, candidatesTried: 0 };
    const openMemos = async () => {
      if (!covered && !quick && !deep) covered = await _loadMemoCk(_ck, leaves, ckState);
      // a partial checkpoint stops at a whole block of 256 leaves, so the digest of what is kept is carried on from the one before
      // (the digests are made beside the scan by the browser, off this thread; one not ready when it is wanted is made here)
      const folds = { at: ckState.at, h: ckState.h, was: new Map() }, folding = quick ? null : _foldAhead(leaves, leaves.length, folds);
      let ckAt = 0, ckUpTo = covered ? covered.upTo : 0;
      const keepProgress = quick ? null : ({ upTo, mine }) => {
        const now = Date.now(), at = upTo - (upTo % 256);
        if (now - ckAt < 2500 || at <= ckUpTo) return;
        ckAt = now; ckUpTo = at;
        _saveMemoCk(_ck, leaves, mine, at, folds.was.has(at) ? { at, h: folds.was.get(at) } : ckState);
      };
      const got = await memo.scanSliced(_scanKeyHex(id.priv), quick ? held.slice(-recent) : held, [], memoNu, { covered, filter: _memoFilter, onProgress: keepProgress });
      await folding;
      if (!quick) _saveMemoCk(_ck, leaves, got, leaves.length, folds.at < ckState.at ? ckState : folds);
      return got;
    };
    const searchBridge = async (explained) => {
      const finds = [];
      const amounts = _mintAmounts(id.pubHex, bridgeAmounts), receipts = _receiptsIn(events);
      diag.bridge.amountsTried = amounts.length;
      const todo = new Map();
      const triedSet = fast ? _bridgeFastTried : _bridgeTried;
      const triedKey = (lf) => `${wk}:${amounts.join(',')}:${lf}`;
      _loadTried(wk, fast, amounts.join(','), triedSet);
      const hints = _loadFoundHints(wk), rebuild = new Map();
      const keep = (n) => {
        if (forgets === _forgets) _bridgeFound.set(wk + ':' + lc(n.leaf), n);
        hints.set(lc(n.leaf), { leaf: lc(n.leaf), value: String(n.value), asset: n.asset, destIndex: Number(n.destIndex) || 0, burnNullifier: n.burnNullifier });
        finds.push(n);
      };
      for (const l of emptyLeaves) {
        const lf = lc(l.leaf);
        if (explained.has(lf) || receipts.has(lf)) continue;
        const kept = _bridgeFound.get(wk + ':' + lf);
        if (kept) { finds.push(kept); continue; }
        const t = tx.txOfLeaf.get(lf);
        if (!t || !(tx.nullifiersOfTx.get(t) || []).length) continue;
        if (hints.has(lf)) { if (!rebuild.has(t)) rebuild.set(t, []); rebuild.get(t).push(lf); continue; }
        if (triedSet.has(triedKey(lf))) continue;
        if (!todo.has(t)) todo.set(t, []);
        todo.get(t).push(lf);
      }
      if (rebuild.size) {
        try {
          const hs = [...rebuild.values()].flat().map((lf) => hints.get(lf));
          const r = await R.walkBridgeMints({ priv: id.priv, tx, unexplained: rebuild, assets: [...new Map(hs.map((h) => [lc(h.asset), { assetId: h.asset }])).values()],
            values: [...new Set(hs.map((h) => h.value))].map((v) => BigInt(v)), roundValues: false, destIndexes: Math.max(...hs.map((h) => h.destIndex)) + 1, maxNullifiers: 4096 });
          const got = new Set(r.found.map((n) => lc(n.leaf)));
          for (const n of r.found) keep(n);
          for (const [t, lfs] of rebuild) for (const lf of lfs) if (!got.has(lf)) { hints.delete(lf); if (!todo.has(t)) todo.set(t, []); todo.get(t).push(lf); }
        } catch (e) { diag.errors.bridge = String(e && e.message || e); }
      }
      diag.bridge.unexplainedLeaves = [...todo.values()].reduce((sN, a) => sN + a.length, 0);
      if (bridge && fast && _mintSaid.size) {
        for (const [t, lfs] of [...todo]) {
          const spent = tx.nullifiersOfTx.get(t), left = lfs.filter((lf) => {
            const k = _mintAsked(wk, amounts, spent, lf);
            if (!_mintSaid.has(k)) return true;
            const n = _mintSaid.get(k);
            _mintSaid.delete(k);
            if (n) keep(n); else triedSet.add(triedKey(lf));
            diag.bridge.attempted = true;
            return false;
          });
          if (left.length) todo.set(t, left); else todo.delete(t);
        }
        if (diag.bridge.attempted) _saveTried(wk, fast, amounts.join(','), triedSet);
      }
      const looked = (lfs, found) => { const got = new Set(found.map((n) => lc(n.leaf))); for (const n of found) keep(n); for (const lf of lfs) if (!got.has(lf)) triedSet.add(triedKey(lf)); };
      if (!bridge) { diag.bridge.searchSkipped = true; todo.clear(); }
      // A first answer (`recent`) does not wait for a long search either. With `covered` the notes are known at once, but a search that was cut short (the page closed in its first minutes)
      // was finished here before anything was shown: 1,069 transactions, most of a minute. It is left to the full read the caller makes next, as on a first visit; a short one is done here.
      // So is one that was begun while the history landed and is still at it.
      else if (recent > 0 && todo.size > (behind ? 0 : 64)) { diag.quick = true; diag.bridge.searchSkipped = true; cbtc = false; todo.clear(); }
      if (todo.size) {
        diag.bridge.attempted = true;
        try {
          const slices = [];
          if (fast) {
            let part = [], n = 0, total = 0;
            for (const g of [...todo].reverse()) {
              const k = (tx.nullifiersOfTx.get(g[0]) || []).length;
              if (total + k > 4096) break;
              if (part.length && n + k > 48) { slices.push([part, n]); part = []; n = 0; }
              part.push(g); n += k; total += k;
            }
            if (part.length) slices.push([part, n]);
          } else slices.push([[...todo].reverse(), 16]);
          // (with workers the next slices are asked for before the one in hand is done, so that they are never without work; what each came to is kept in the order they were cut)
          const searched = new Set(), begun = [], beside = typeof Worker === 'function' ? 3 : 1;
          const begin = (k) => { const slice = new Map([...slices[k][0]].reverse()), r = _mintWalk(id, tx, fast, amounts, slice, slices[k][1]); r.catch(() => {}); return { slice, r }; };
          for (let k = 0, savedAt = 0; k < slices.length; k++) {
            for (let j = k; j < slices.length && j < k + beside; j++) begun[j] ||= begin(j);
            const { slice } = begun[k], r = await begun[k].r;
            for (const t of (r.searched || slice.keys())) searched.add(t);
            diag.bridge.candidatesTried += r.tried;
            looked([...slice].flatMap(([t, lfs]) => (!r.searched || r.searched.has(t) ? lfs : [])), r.found);
            if (k < slices.length - 1 && !r.found.length && Date.now() - savedAt < 300) continue;
            savedAt = Date.now();
            _saveTried(wk, fast, amounts.join(','), triedSet);
            _saveFoundHints(wk, hints);
          }
          diag.bridge.unsearchedLeaves = [...todo].filter(([t]) => !searched.has(t)).reduce((sN, [, a]) => sN + a.length, 0);
        } catch (e) { diag.errors.bridge = String(e && e.message || e); }
      }
      _saveFoundHints(wk, hints);
      return finds;
    };
    // The three searches run beside each other: the memos in one set of workers, the walk over the key's own deposits here, and the search for its bridge mints in other workers, which needs to
    // know only which leaves the walk explained (a leaf with a memo is never among the ones it looks through). What they find is put together in one order, whichever ends first.
    const memosRun = quick ? openMemos() : _inTurn(`memos ${wk}`, openMemos), walkRun = _walkWrapsOf(id, events), tx = R.txIndex(events);
    const behind = recent > 0 && bridge && !!_ahead.seeking, bridgeRun = walkRun.then((w) => w.found, () => []).then((own) => {
      const explained = new Set(own.map((n) => lc(n.leaf))), search = () => searchBridge(explained);
      return bridge && !behind ? _inTurn(`bridge ${fast} ${wk}`, search) : search();
    });
    for (const p of [memosRun, walkRun, bridgeRun]) p.catch(() => {});

    for (const n of await memosRun) all.set(lc(n.leaf), { ...n, inboundUnverified: true });
    diag.memoNotes = all.size;

    diag.wrap = { found: 0, pending: [], unsettled: [], scanned: [], truncated: [] };
    try {
      const w = await walkRun;
      diag.wrap.scanned = w.scanned;
      diag.wrap.truncated = w.scanned.filter((s) => s.stoppedAtMaxIndex).map((s) => s.assetId);
      const wrapTx = new Map((events || []).filter((e) => e && e.type === 'Wrap' && e.txHash).map((e) => [lc(e.depositId), e.txHash]));
      for (const n of w.found) {
        if (slot.has(lc(n.leaf))) { if (addDerived(n, 'wrap', { wrapIndex: n.index })) diag.wrap.found++; }
        else if (!all.has(lc(n.leaf))) diag.wrap.unsettled.push({ index: n.index, asset: n.asset, value: n.value, depositId: n.depositId, txHash: wrapTx.get(lc(n.depositId)) || null });
      }
    } catch (e) { diag.errors.wrap = String(e && e.message || e); }
    diag.wrap.pending = await _stillWaiting(diag.wrap.unsettled);

    for (const n of await bridgeRun) if (addDerived(n, 'bridge-mint', { burnNullifier: n.burnNullifier })) diag.bridge.found++;
    const unexplained = () => emptyLeaves.filter((l) => !all.has(lc(l.leaf)));

    diag.cbtc = { attempted: false, found: 0, anchors: 0, lockOutputs: 0, locksRecorded: 0 };
    // (a first answer gives the key's Bitcoin history a moment, and is then given without it: the full read the caller makes next has it)
    if (recent > 0 && btcHist && !btcIn) await Promise.race([btcHist.catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
    if (recent > 0 && cbtc && btcHist && !btcIn) diag.quick = true;
    else if (cbtc && btcHist && unexplained().length) {
      diag.cbtc.attempted = true;
      try {
        const h = await btcHist;
        const seenA = new Set(), anchors = [];
        for (const a of h.anchors || []) { const k = `${a.txid}:${a.vout}`; if (!seenA.has(k)) { seenA.add(k); anchors.push(a); } }
        diag.cbtc.anchors = anchors.length; diag.cbtc.lockOutputs = (h.lockOutputs || []).length;
        const locks = (await _cbtcLockVBtcMany(h.lockOutputs)).filter((r) => r.vBtc > 0n);
        diag.cbtc.locksRecorded = locks.length;
        const cbtcNotes = R.scanCbtcNotes({ priv: id.priv, anchors, locks, cbtcAsset: pool.CBTC_ZK_ASSET_ID, slotOf: (lf) => (slot.has(lc(lf)) ? slot.get(lc(lf)) : null), rec: _cbtcRec });
        for (const n of cbtcNotes) if (addDerived(n, 'cbtc', { lockOutpoint: n.lockOutpoint })) diag.cbtc.found++;
      } catch (e) { diag.errors.cbtc = String(e && e.message || e); }
    }

    diag.change = { attempted: false, found: 0, skipped: [] };
    if (deep) {
      diag.change.attempted = true;
      try {
        const parents = [...all.values()].map((n) => ({ ...n, nullifier: n.nullifier }));
        const getTxInput = async (h) => { const t = await rpc('eth_getTransactionByHash', [h]); return t && t.input; };
        const c = await R.walkChange({ parents, tx, knownLeaves: new Set(all.keys()), getTxInput });
        diag.change.skipped = c.skipped;
        for (const n of c.found) if (addDerived(n, 'change', { parentLeaf: n.parentLeaf })) diag.change.found++;
      } catch (e) { diag.errors.change = String(e && e.message || e); }
    }

    diag.derived = { attempted: false, found: 0, skipped: [], depositsLocated: 0 };
    if (deep) {
      diag.derived.attempted = true;
      try {
        const getTxInput = async (h) => { const t = await rpc('eth_getTransactionByHash', [h]); return t && t.input; };
        // the search for the transaction of the key's own deposit reads at most 64 transactions, so it goes to the wallet-read gateway (a read that fails there leaves the deposit not located, never located wrongly)
        const getOwnTxInput = async (h) => { const t = await ownRpc('eth_getTransactionByHash', [h]); return t && t.input; };
        const pendingDeposits = diag.wrap.unsettled.map((d) => ({ depositId: d.depositId, asset: d.asset, value: d.value }));
        const at = pendingDeposits.length ? await R.locateDepositTx({ deposits: pendingDeposits, events, getTxInput: getOwnTxInput }) : new Map();
        const deposits = pendingDeposits.map((d) => ({ ...d, txHash: at.get(lc(d.depositId)) || null })).filter((d) => d.txHash);
        diag.derived.depositsLocated = deposits.length;
        const d = await R.walkDerivedOutputs({
          priv: id.priv, parents: [...all.values()], deposits, tx, knownLeaves: new Set(all.keys()), getTxInput,
          assets: _knownAssets([...all.values()]), lpShareOf: (pid) => _lp.lpShareId(pid),
        });
        diag.derived.skipped = d.skipped;
        for (const n of d.found) if (addDerived(n, 'derived', { role: n.role, roleIndex: n.index })) diag.derived.found++;
      } catch (e) { diag.errors.derived = String(e && e.message || e); }
    }

    const owned = [...all.values()].sort((a, b) => a.leafIndex - b.leafIndex);
    const notes = owned.filter((n) => !spent.has(lc(n.nullifier))).map((n) => ({ ...n, path: _pathAt(tree, root, n.leafIndex), root }));
    diag.unattributedEmptyLeaves = unexplained().map((l) => ({ leafIndex: l.leafIndex, leaf: l.leaf }));
    diag.inboundUnverified = notes.filter((n) => n.inboundUnverified).length;
    return { notes, owned, tree, root, slot, spent, leaves, tx, diag, id };
  }

  async function balance(scanPriv, opts) {
    const o = opts || {};
    treeWorkers.warm?.().catch(() => {});          // the workers that make the tree's levels start while the history is read
    _fastScan();
    const id = identity(scanPriv), who = _aheadFor(id, o);      // (its memos are tried, and its bridge mints looked for, as the history lands)
    _tryAhead(); _seekAhead();
    // the key's own Bitcoin history, the last thing the scan looks at, is asked for beside the pool's
    const btc = o.cbtc === false ? null : Promise.resolve().then(() => (typeof o.btcHistory === 'function' ? o.btcHistory(id.priv) : (o.btcHistory || _defaultBtcHistory(id.priv))));
    btc?.catch(() => {});
    let events;
    try {
      events = withSavedMemos(await fetchEvents({ fromBlock: o.fromBlock, toBlock: o.toBlock, include: ['wraps', 'bonds'] }));
      // (what landed last is nearly done: a first answer that waits a moment for it is most often the whole one)
      if (o.recent > 0 && (_ahead.trying || _ahead.seeking)) await Promise.race([Promise.all([_ahead.trying, _ahead.seeking]), new Promise((r) => setTimeout(r, 300))]);
    } finally { if (_ahead.who === who) _letGo(); }
    await _ahead.step?.catch(() => {});      // the piece in hand is finished first: the same workers do both, one request at a time, and the scan would only try it again
    let tier = null;
    const st = await _scanNotes({ walletPriv: scanPriv, events, cbtc: o.cbtc !== false, btcHistory: btc, bridge: o.bridge !== false, bridgeAmounts: o.bridgeAmounts || [], recent: o.recent || 0,
      whole: () => { if (o.fromBlock == null && o.toBlock == null && o.bridge !== false) { tier = _tacOutside(scanPriv); tier.catch(() => {}); } } });
    // What a quick pass left out is what its caller asks for next, once it has drawn what the pass found. It begins meanwhile, over the same history: which memos are not the key's and which mints
    // were looked for is kept with the key, so that read waits for its turn and finds them done.
    if (st.diag.quick) { const f = _forgets; _handBack().then(() => (f === _forgets ? _scanNotes({ walletPriv: scanPriv, events, cbtc: false, bridge: o.bridge !== false, bridgeAmounts: o.bridgeAmounts || [] }) : null)).catch(() => {}); }
    const notes = st.notes;
    const byAsset = {};
    for (const n of notes) {
      const id = String(n.asset || '').toLowerCase();
      (byAsset[id] ||= { asset: id, ticker: tickerOf(id), value: 0n, notes: [] });
      byAsset[id].value += BigInt(n.value);
      byAsset[id].notes.push(n);
    }
    const ctac = assetByTicker.cTAC;
    // (a scan that left out the bridge-mint walk, or read only the newest leaves, may not hold all of the key's cTAC: the holder tier is set only from a whole one)
    if (ctac && ctac.assetId && o.fromBlock == null && o.toBlock == null && o.bridge !== false && !(st.diag && st.diag.quick)) {
      const held = byAsset[String(ctac.assetId).toLowerCase()];
      _privateTacWei = held ? held.value * BigInt(ctac.unitScale || '1') : 0n;
      const outside = await tier?.catch(() => null);
      if (outside != null) _accountTacWei = outside;
    }
    const out = { notes, byAsset, poolStats: poolStatsFromEvents(events), diag: st.diag, leafCount: st.leaves.length, reading: !!(st.diag && st.diag.quick) };
    if (o.spent) out.spentNotes = (st.owned || []).filter((n) => st.spent.has(lc(n.nullifier))).map((n) => ({ nullifier: n.nullifier, asset: n.asset, value: n.value, owner: n.owner }));
    if (o.positions && !out.reading && cfg.farm && cfg.farm.manager && o.fromBlock == null && o.toBlock == null) {
      out.diag = { ...st.diag, errors: { ...((st.diag && st.diag.errors) || {}) } };
      try { out.farmPositions = await farmPositions({ walletPriv: scanPriv, events, _scan: st, _diag: {} }); }
      catch (e) { out.diag.errors.farm = String((e && e.message) || e); }
    }
    return out;
  }

  // The TAC the key's holder tier counts beside its notes, or null when there is none to ask about; read while a whole scan runs.
  async function _tacOutside(scanPriv) {
    const tac = assetByTicker.cTAC?.underlying;
    if (!tac) return null;
    let ext = [];
    try { ext = _externalTacHolders() || []; } catch {}
    // the key's own account and the connected wallet are asked in separate reads (one call naming both would tie the two): the account through the private route, the wallet's own balance
    // through the reader that already knows the wallet; each one alone, one after the other, never in one multicall
    const bal = (a) => '0x70a08231' + a.slice(2).padStart(64, '0');
    const mine = String(account(scanPriv).address || '').toLowerCase();
    const wallets = [...new Set(ext.map((a) => String(a || '').toLowerCase()).filter((a) => /^0x[0-9a-f]{40}$/.test(a) && a !== mine))];
    let sum = 0n;
    if (/^0x[0-9a-f]{40}$/.test(mine)) sum += BigInt((await ownCall(tac, bal(mine))) || '0x0');
    for (const a of wallets) sum += BigInt((await ethCall(tac, bal(a))) || '0x0');
    return sum;
  }

  function poolStatsFromEvents(events) {
    let totalNotesCreated = 0, totalNullifiersSpent = 0;
    for (const e of events || []) {
      if (e.type === 'LeavesInserted') {
        const end = Number(e.firstLeafIndex) + (e.leaves ? e.leaves.length : 0);
        if (end > totalNotesCreated) totalNotesCreated = end;
      } else if (e.type === 'NullifiersSpent') {
        totalNullifiersSpent += (e.nullifiers ? e.nullifiers.length : 0);
      }
    }
    return { totalNotesCreated, totalNullifiersSpent, outstandingNotes: Math.max(0, totalNotesCreated - totalNullifiersSpent) };
  }

  function tickerOf(assetIdHex) {
    const id = String(assetIdHex || '').toLowerCase();
    const a = cfg.assets.find((x) =>
      (x.assetId && x.assetId.toLowerCase() === id)
      || (x.bitcoinLink && x.bitcoinLink.toLowerCase() === id));
    return a ? a.ticker : null;
  }
  function poolTickerOf(assetIdHex) {
    const id = lc(assetIdHex);
    if (cfg.farm && cfg.farm.rewardAsset && id === lc(cfg.farm.rewardAsset)) return 'cTAC';
    const rows = cfg.assets.filter((x) => (x.assetId && lc(x.assetId) === id) || (x.bitcoinLink && lc(x.bitcoinLink) === id));
    const row = rows.find((x) => RELAY_FEE_ASSETS[x.ticker]) || rows.find((x) => /^c/.test(x.ticker)) || rows[0];
    return row ? row.ticker : null;
  }

  const evmTx = makeEvmTx({ secp, keccak256 });
  const pool = indexer._pool;
  const _lp = makeConfidentialLp({
    keccak256,
    pool,
    kernelSign: (a) => _ct.kernelSign(a),
    rangeProve: (...a) => _ct.rangeProve(...a),
  });
  const _cdp = makeConfidentialCdp({ keccak256, pool, signSchnorr });
  const _farm = makeConfidentialFarm({ keccak256, pool });
  const defiActions = (walletPriv) => makeConfidentialDefiActions({ pool, cdp: _cdp, farm: _farm, relay, id: identity(walletPriv), chainBindingHex, secp, ephRand: freshEph });
  async function mintCbtc({ walletPriv, outpoint, vBtc, blinding, selfSettle = null, waitOpts } = {}) {
    return defiActions(walletPriv).mintCbtc({ outpoint, vBtc: BigInt(vBtc), blinding, selfSettle, waitOpts });
  }

  const _hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const _word = (v) => (typeof v === 'bigint' ? v.toString(16) : String(v).replace(/^0x/, '')).padStart(64, '0');
  const _b32b = (h) => { const s = String(h).replace(/^0x/, '').padStart(64, '0'); const o = new Uint8Array(32); for (let i = 0; i < 32; i++) o[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16); return o; };
  const _pad32 = (h, what) => { const s = String(h == null ? '' : h).replace(/^0x/, ''); if (/[^0-9a-fA-F]/.test(s) || s.length > 64) throw new Error(`transfer: ${what} not a ≤32-byte hex value (${h})`); return '0x' + s.padStart(64, '0'); };
  const _evmAddr = (a, what) => {
    let s = String(a == null ? '' : a).trim();
    if (s && !s.startsWith('0x') && !s.startsWith('0X')) s = '0x' + s;
    if (!/^0x[0-9a-fA-F]{40}$/.test(s)) throw new Error(`${what}: "${a}" is not a valid Ethereum address (need 0x + 40 hex digits)`);
    return s.toLowerCase();
  };
  const _rootFromPath = (leafHex, index, path) => {
    let h = _b32b(leafHex);
    for (let i = 0; i < path.length; i++) {
      const sib = _b32b(path[i]);
      const pair = new Uint8Array(64);
      if (((index >>> i) & 1) === 0) { pair.set(h, 0); pair.set(sib, 32); } else { pair.set(sib, 0); pair.set(h, 32); }
      h = keccak256(pair);
    }
    return '0x' + _hex(h);
  };
  const _selector = (sig) => _hex(keccak256(new TextEncoder().encode(sig)).subarray(0, 4));

  const freshEph = () => randomScalar();

  const deriveOutput = (walletPriv, anchor, role, index = 0) => deriveOutputKeys({ hmac, sha256: vendorSha256, curveOrder: SECP_N }, walletPriv, anchor, role, index);
  const RECEIVE_ANCHOR = '0x' + _hex(vendorSha256(new TextEncoder().encode('tacit-receive-v1')));
  const receiveNk = (walletPriv, index) => deriveOutput(walletPriv, RECEIVE_ANCHOR, 'receive', index).nk;
  function receiveCode({ walletPriv, index }) {
    if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) throw new Error('receiveCode: index must be a uint32');
    return `tacitrecv1:${identity(walletPriv).pubHex}:${index}:${pool.nkToOwner(receiveNk(walletPriv, index))}`;
  }
  function parseReceiveCode(code) {
    const m = /^tacitrecv1:(0x0[23][0-9a-fA-F]{64}):(\d{1,10}):(0x[0-9a-fA-F]{64})$/.exec(String(code || '').trim());
    if (!m || Number(m[2]) > 0xffffffff) throw new Error('not a Tacit receive code');
    return { pubHex: m[1].toLowerCase(), index: Number(m[2]), owner: m[3].toLowerCase() };
  }
  const _lockLeafOf = (r) => r.leaf || r.lockLeaf || _stealth.stealthLockLeafBlind(r.asset, r.lCx, r.lCy, r.ownerPub, r.deadline, r.refundPub);
  const _noteAnchor = (n, id) => {
    const owner = n.owner || id.owner;
    return pool.nativeNu(owner, n.secret, pool.leaf(n.asset, n.cx, n.cy, owner));
  };

  function identity(walletPriv) {
    const priv = walletPriv instanceof Uint8Array
      ? walletPriv
      : Uint8Array.from((String(walletPriv).replace(/^0x/, '').match(/../g) || []).map((h) => parseInt(h, 16)));
    const pub = secp.getPublicKey(priv, true);
    _ownKeys.set('0x' + _hex(pub), '0x' + _hex(priv));
    const tag = new TextEncoder().encode('tacit-evm-cnote-secret-v1');
    const buf = new Uint8Array(priv.length + tag.length); buf.set(priv); buf.set(tag, priv.length);
    const secret = '0x' + _hex(keccak256(buf));
    return { priv, pubHex: '0x' + _hex(pub), owner: pool.nkToOwner(secret), secret };
  }

  function buildWrap({ walletPriv, amountWei, ticker = 'cETH', index = 0 }) {
    const meta = assetByTicker[ticker];
    if (!meta) throw new Error(`unknown asset ${ticker}`);
    const amount = BigInt(amountWei);
    const unitScale = BigInt(meta.unitScale);
    if (amount <= 0n || amount % unitScale !== 0n) throw new Error('amount not aligned to unitScale');
    return _wrapOf({ walletPriv, meta, value: amount / unitScale, amount, index });
  }
  function buildShareWrap({ walletPriv, poolId, shares, index = 0 }) {
    const value = BigInt(shares);
    if (value <= 0n) throw new Error('buildShareWrap: no shares');
    return _wrapOf({ walletPriv, meta: { assetId: _lp.lpShareId(poolId) }, value, amount: value, index });
  }
  function _wrapOf({ walletPriv, meta, value, amount, index }) {
    if (value > (2n ** 64n - 1n)) throw new Error('value exceeds u64');

    const id = identity(walletPriv);
    const { secret, blinding } = pool.deriveNote(id.priv, meta.assetId, index);
    const owner = pool.nkToOwner(secret);
    const blindingHex = '0x' + BigInt(blinding).toString(16).padStart(64, '0');
    const { cx, cy } = pool.commitXY(value, blindingHex);
    const leaf = pool.leaf(meta.assetId, cx, cy, owner);
    const commit = pool.depositCommit(cx, cy, owner);
    const depositId = pool.depositId(meta.assetId, value, cx, cy, owner);
    const cb = chainBindingHex();
    const wrapCtx = pool.intentContext('tacit-wrap-intent-v1', cb, meta.assetId, depositId,
      [[cx, cy, owner]], [value]);
    const wrapNonce = pool.deriveOpeningNonce(blindingHex, wrapCtx, 'wrap');
    const wrapSig = pool.openingSigma(value, blindingHex, wrapCtx, wrapNonce);
    const note = { value: value.toString(), blinding: blindingHex, secret, asset: meta.assetId, owner, cx, cy };

    const ephRand = freshEph;
    const outputs = [{ ...note, ownerPub: id.pubHex }];
    const memos = guard.sealMemosForOutputs({ outputs, ephRand });
    guard.assertOutputsRecoverable({ leaves: [leaf], outputs, memos });
    const memoHex = memos[0];

    const calldata = '0x' + _selector('wrap(bytes32,uint256,bytes32)')
      + _word(meta.assetId) + _word(amount) + _word(commit);

    return {
      note, leaf, depositId, commit, memo: memoHex, memos, outputs, ephRand, index,
      wrapOp: { chainBinding: cb, asset: meta.assetId, value: value.toString(), cx, cy, owner,
        sigR: wrapSig.R, sigZ: wrapSig.z },
      to: cfg.pool, amount: amount.toString(), calldata,
      wrapArgs: { assetId: meta.assetId, amount: amount.toString(), commit },
    };
  }

  async function submitWrapSettle({ built, waitOpts, depositTx = null, selfSettle = null } = {}) {
    if (!built || !built.wrapOp) throw new Error('submitWrapSettle: pass the buildWrap() result');
    const spec = { type: 'wrap', op: built.wrapOp, leaves: [built.leaf], outputs: built.outputs, memos: built.memos, ephRand: built.ephRand };
    if (selfSettle) {
      const proven = await relay.prove(depositTx ? { ...spec, depositTx } : spec, waitOpts);
      if (proven.status === 'settled') return proven;
      _proofFor(proven, [built.leaf]);
      const memos = proven.memos || built.memos;
      const sent = await selfSettle({ jobId: proven.jobId, publicValues: proven.publicValues, proof: proven.proof, memos });
      return relay.verifyEmittedMemos({ jobId: proven.jobId, status: 'settled', ...sent }, [built.leaf], memos);
    }
    const sub = await relay.submitOp({ ...spec, mode: 'settle', depositTx }, waitOpts);
    const st = sub.status === 'settled' ? { jobId: sub.jobId, ...sub } : await relay.waitForSettle(sub.jobId, waitOpts).catch((e) => { throw _sealedOpen(e, sub.sealedMemos, [built.leaf]); });
    return relay.verifyEmittedMemos(st, [built.leaf], sub.sealedMemos);
  }

  const _reservedWrapIndex = new Map();
  const WRAP_INDEX_HINT_PREFIX = 'tacit:next-wrap-index:';
  const _wrapHintKey = (pubHex, assetId) => `${WRAP_INDEX_HINT_PREFIX}${pubHex}:${String(assetId).toLowerCase()}`;
  function _wrapIndexHint(pubHex, assetId) {
    const key = _wrapHintKey(pubHex, assetId);
    let n = 0;
    try { n = Math.max(0, parseInt(localStorage.getItem(key), 10) || 0); } catch { }
    for (const i of _reservedWrapIndex.get(key) || []) n = Math.max(n, i + 1);
    return n;
  }
  // The wallet's own pass of the pool (fetchEvents from the deploy block: every event in one query) already holds every Wrap log. What it finished, as
  // far as the last FINAL blocks, is the start of an asset's deposits; only a pass that completed here counts (a record loaded from the browser's store is
  // checked at the end of its pass, and one from a later block than the deploy block is not the history).
  function _knownWraps(asset) {
    const c = _logsCache.get(_qkey(_allParams(), Number(cfg.deployBlock || 0)));
    if (!c || c.stored) return null;
    const through = c.toBlock - FINAL, W = lc(evmLog.TOPIC0.Wrap), pool = lc(cfg.pool);
    return { through, logs: c.logs.filter((l) => _blockOf(l) <= through && lc(l.address || pool) === pool && lc((l.topics || [])[0]) === W && lc((l.topics || [])[2]) === asset) };
  }
  async function wrapLogs(assetId) {
    const asset = String(assetId).toLowerCase(), since = _poolAssets.find((a) => String(a.assetId).toLowerCase() === asset)?.since;
    if (since === 'none') return [];
    const deploy = Math.max(Number(cfg.deployBlock || 0), Number.isFinite(since) ? since : 0);
    for (let attempt = 0; ; attempt++) {
      try {
        const head = await headBlock();
        if (!Number.isFinite(head)) throw new Error('no head block');
        // The wallet's own pass of the pool holds every Wrap log (see _knownWraps), and on a first visit that pass starts from the snapshot. A read of an asset's deposits that started while the
        // pass was still under way found nothing known and walked the asset's whole history block range by block range, beside the pass and for as long as it took (2026-12-01: 140 reads and
        // 4 minutes, for a shield pressed while the snapshot was still downloading). It waits for a pass that is under way. It never starts one: a caller that asks for one asset's deposits
        // alone (an integrator's wrap) reads only that asset's, as before.
        for (let r; !_knownWraps(asset) && (r = _logsBusy.get(_qkey(_allParams(), Number(cfg.deployBlock || 0)))); ) await r.catch(() => {});
        const known = _knownWraps(asset);
        const logs = await getLogsChunked({ address: cfg.pool, topics: [evmLog.TOPIC0.Wrap, null, asset] }, known ? Math.max(deploy, known.through + 1) : deploy, head);
        return known ? [...known.logs, ...logs] : logs;
      } catch (e) {
        if (attempt >= 2) throw e;
        await new Promise((res) => setTimeout(res, 600 * (attempt + 1)));
      }
    }
  }
  async function warmWrapLogs({ ticker = 'cETH' } = {}) {
    const meta = assetByTicker[ticker];
    if (meta) await wrapLogs(meta.assetId);
  }
  async function nextWrapIndex({ walletPriv, ticker = 'cETH' } = {}) {
    const meta = assetByTicker[ticker];
    if (!meta) throw new Error(`unknown asset ${ticker}`);
    const id = identity(walletPriv);
    const assetId = String(meta.assetId).toLowerCase();
    const unitScale = BigInt(meta.unitScale);
    let events;
    try {
      events = evmLog.decodeLogs(await wrapLogs(assetId)).filter((e) => e.type === 'Wrap');
    } catch (e) {
      throw new Error(`nextWrapIndex: could not read this asset's wrap deposits (${e && e.message ? e.message : e}); retry, or pass an explicit index`);
    }
    const matchSet = (list) => ({ ids: new Set(list.map((e) => lc(e.depositId))), values: [...new Set(list.filter((e) => e.amount % unitScale === 0n).map((e) => e.amount / unitScale))] });
    const walked = (_wrapWalks.get(lc(id.pubHex)) || { byAsset: new Map() }).byAsset.get(assetId) || null;
    const all = matchSet(events), since = walked ? matchSet(events.filter((e) => !walked.ids.has(lc(e.depositId)))) : all;
    const hintKey = _wrapHintKey(id.pubHex, assetId);
    const start = _wrapIndexHint(id.pubHex, assetId);
    const taken = _reservedWrapIndex.get(hintKey) || new Set();
    for (let i = start; ; i++) {
      if (taken.has(i)) continue;
      const tried = !!walked && i <= walked.through;
      if (tried && walked.used.has(i)) continue;
      const { secret, blinding } = pool.deriveNote(id.priv, meta.assetId, i);
      const owner = pool.nkToOwner(secret);
      const blindingHex = '0x' + BigInt(blinding).toString(16).padStart(64, '0');
      const { ids, values } = tried ? since : all;
      const used = values.some((v) => {
        const { cx, cy } = pool.commitXY(v, blindingHex);
        return ids.has(lc(pool.depositId(meta.assetId, v, cx, cy, owner)));
      });
      if (used) continue;
      taken.add(i);
      _reservedWrapIndex.set(hintKey, taken);
      try { localStorage.setItem(hintKey, String(i + 1)); } catch { }
      return i;
    }
  }
  function nextShareIndex({ walletPriv, poolId, owned = [], used = [] } = {}) {
    const id = identity(walletPriv), assetId = String(_lp.lpShareId(poolId)).toLowerCase(), hintKey = _wrapHintKey(id.pubHex, assetId);
    const owners = new Set(owned.filter((n) => String(n.asset).toLowerCase() === assetId).map((n) => String(n.owner).toLowerCase()));
    const taken = _reservedWrapIndex.get(hintKey) || new Set();
    for (let i = _wrapIndexHint(id.pubHex, assetId); ; i++) {
      if (taken.has(i) || used.includes(i) || owners.has(String(pool.nkToOwner(pool.deriveNote(id.priv, assetId, i).secret)).toLowerCase())) continue;
      taken.add(i); _reservedWrapIndex.set(hintKey, taken);
      try { localStorage.setItem(hintKey, String(i + 1)); } catch { }
      return i;
    }
  }
  function releaseShareIndex({ walletPriv, poolId, index } = {}) {
    if (!Number.isInteger(index) || index < 0) return;
    const key = _wrapHintKey(identity(walletPriv).pubHex, String(_lp.lpShareId(poolId)).toLowerCase()), taken = _reservedWrapIndex.get(key);
    if (taken && taken.delete(index) && !taken.size) _reservedWrapIndex.delete(key);
    try { if (parseInt(localStorage.getItem(key), 10) === index + 1) localStorage.setItem(key, String(index)); } catch { }
  }
  async function shareDeposits(walletPriv, { router, amm, pools = [], accounts = [], fromBlock } = {}) {
    const id = identity(walletPriv), accts = [...new Set([account(walletPriv).address, ...accounts, amm].filter(Boolean).map(lc))];
    const tokens = [...new Set(pools.map((p) => lc(p.token)))];
    if (!router || !tokens.length) return [];
    const logs = await headBlock().then((to) => getLogsChunked({
      address: tokens, topics: [_topic('Transfer(address,address,uint256)'), _addrTopic(router), accts.map(_addrTopic)],
    }, Number(fromBlock ?? cfg.deployBlock ?? 0), to));
    const zaps = [], seen = new Set(), hashes = [...new Set(logs.map((l) => lc(l.transactionHash)))], inputs = [];
    for (let i = 0; i < hashes.length; i += 8) inputs.push(...await Promise.all(hashes.slice(i, i + 8).map(async (hash) => lc((await rpc('eth_getTransactionByHash', [hash]))?.input || ''))));
    for (const [h, hash] of hashes.entries()) {
      const input = inputs[h];
      for (let at = input.indexOf('f9d1fa01'); at > 0; at = input.indexOf('f9d1fa01', at + 8)) {
        if (at % 2) continue;
        const w = (i) => input.slice(at + 8 + i * 64, at + 72 + i * 64), token = '0x' + w(0).slice(24), fee = Number(BigInt('0x' + (w(1) || '0')));
        const p = pools.find((x) => lc(x.token) === token && (x.feeBps == null || Number(x.feeBps) === fee));
        if (!p || w(6).length < 64) continue;
        const shares = BigInt('0x' + w(4)), commit = '0x' + w(6), asset = lc(_lp.lpShareId(p.poolId));
        const depositId = '0x' + _hex(keccak256(Uint8Array.from([..._b32b(asset), ..._b32b(_word(shares)), ..._b32b(commit)])));
        if (seen.has(depositId)) continue;
        seen.add(depositId); zaps.push({ poolId: p.poolId, asset, shares, commit, depositId, tx: hash });
      }
    }
    if (!zaps.length) return [];
    const st = await _multicall(zaps.map((z) => ({ to: cfg.pool, data: '0x' + _selector('depositStatus(bytes32)') + _word(z.depositId) })));
    const found = [], keys = new Map(), keyAt = (asset, i) => {
      const ks = keys.get(asset) || keys.set(asset, []).get(asset);
      if (!ks[i]) { const { secret, blinding } = pool.deriveNote(id.priv, asset, i); ks[i] = { owner: pool.nkToOwner(secret), blind: '0x' + BigInt(blinding).toString(16).padStart(64, '0') }; }
      return ks[i];
    };
    for (const [n, z] of zaps.entries()) {
      if (!st[n] || st[n] === '0x' || BigInt(st[n].slice(0, 66)) !== 1n) continue;
      for (let i = 0, top = Math.max(256, _wrapIndexHint(id.pubHex, z.asset) + 24); i < top; i++) {
        const { owner, blind } = keyAt(z.asset, i), { cx, cy } = pool.commitXY(z.shares, blind);
        if (lc(pool.depositCommit(cx, cy, owner)) !== z.commit) continue;
        found.push({ poolId: z.poolId, shares: z.shares, index: i, depositId: lc(pool.depositId(z.asset, z.shares, cx, cy, owner)), tx: z.tx });
        break;
      }
    }
    return found;
  }
  function releaseWrapIndex({ walletPriv, ticker = 'cETH', index } = {}) {
    const meta = assetByTicker[ticker];
    if (!meta || !Number.isInteger(index) || index < 0) return;
    const key = _wrapHintKey(identity(walletPriv).pubHex, String(meta.assetId).toLowerCase());
    const taken = _reservedWrapIndex.get(key);
    if (taken && taken.delete(index) && !taken.size) _reservedWrapIndex.delete(key);
    try { if (parseInt(localStorage.getItem(key), 10) === index + 1) localStorage.setItem(key, String(index)); } catch { }
  }

  async function wrap({ walletPriv, amountWei, ticker = 'cETH', index, gasLimit = 220000n, broadcast = true } = {}) {
    if (index == null) index = await nextWrapIndex({ walletPriv, ticker });
    const w = buildWrap({ walletPriv, amountWei, ticker, index });
    const acct = account(walletPriv);
    const nonce = BigInt(await rpc('eth_getTransactionCount', [acct.address, 'pending']));
    const tip = await _priorityTip();
    const base = BigInt(await rpc('eth_gasPrice', []) || '0x3b9aca00');
    const tx = {
      chainId: BigInt(cfg.chainId), nonce, maxPriorityFeePerGas: tip, maxFeePerGas: base * 2n + tip,
      gasLimit: BigInt(gasLimit), to: cfg.pool, value: BigInt(w.amount), data: w.calldata,
    };
    const signed = evmTx.signEip1559(tx, acct.priv);
    if (broadcast) {
      let simErr = null;
      try {
        await rpc('eth_call', [{ from: acct.address, to: cfg.pool, value: '0x' + BigInt(w.amount).toString(16), data: w.calldata }, 'latest']);
      } catch (e) { simErr = e; }
      if (simErr) {
        const raw = String(simErr && (simErr.data || simErr.message) || simErr);
        const dup = /0xad2fa98e/i.test(raw) || /DepositExists/i.test(raw);
        throw new Error(dup
          ? `this exact deposit (${ticker} ${w.amount} at wrap index ${index}) has already been registered on the pool and can never be registered again — wrap a different amount, or let nextWrapIndex pick a fresh index instead of pinning one`
          : `wrap would revert on-chain, not broadcasting: ${raw.slice(0, 200)}`);
      }
    }
    const txHash = broadcast ? await rpc('eth_sendRawTransaction', [signed.raw]) : null;
    return { ...w, from: acct.address, nonce: nonce.toString(), signedRaw: signed.raw, txHash };
  }

  const _router = makeConfidentialRouter({ secp, keccak256, sha256, cfg });
  function wrapPermitType(meta) {
    if (meta.native) return 'native';
    if (meta.permitType) return meta.permitType;
    return meta.permitName ? 'eip2612' : 'permit2';
  }

  async function _permit2State(token, owner) {
    const p2 = _router.PERMIT2_ADDRESS;
    let nonce = 0n, approved = 0n;
    try {
      const r = await ethCall(p2, '0x' + _selector('allowance(address,address,address)') + _word(owner) + _word(token) + _word(cfg.router));
      const h = String(r || '').replace(/^0x/, '');
      if (h.length >= 3 * 64) nonce = BigInt('0x' + h.slice(128, 192));
    } catch {}
    try {
      const a = await ethCall(token, '0x' + _selector('allowance(address,address)') + _word(owner) + _word(p2));
      approved = a && a !== '0x' ? BigInt(a) : 0n;
    } catch {}
    return { nonce, approved, permit2: p2 };
  }

  async function buildRouterWrap({ walletPriv, amountWei, ticker = 'cETH', index, permitDeadline } = {}) {
    if (!cfg.router) throw new Error('ConfidentialRouter not deployed for this network');
    if (index == null) index = await nextWrapIndex({ walletPriv, ticker });
    const w = buildWrap({ walletPriv, amountWei, ticker, index });
    const meta = assetByTicker[ticker];
    const acct = account(walletPriv);
    const kind = wrapPermitType(meta);

    if (kind === 'native') {
      const b = _router.buildWrapETH({ commit: w.commit, amount: w.amount });
      return { ...w, to: b.to, value: b.value.toString(), calldata: b.calldata, via: 'router', permitType: 'native' };
    }
    const nowSecs = permitDeadline != null ? 0 : await rpc('eth_getBlockByNumber', ['latest', false]).then((b) => Number(BigInt(b.timestamp))).catch(() => Math.floor(Date.now() / 1000));
    const deadline = BigInt(permitDeadline ?? (nowSecs + 3600));
    if (kind === 'eip2612') {
      const tokenNonce = await _erc2612Nonce(meta.underlying, acct.address);
      const b = _router.buildWrapWithPermit({ priv: acct.priv, owner: acct.address, token: meta.underlying,
        name: meta.permitName || meta.ticker, version: meta.permitVersion || '1', amount: w.amount, commit: w.commit, tokenNonce, deadline });
      return { ...w, to: b.to, value: '0', calldata: b.calldata, via: 'router', permitType: 'eip2612' };
    }
    const st = await _permit2State(meta.underlying, acct.address);
    if (st.approved < BigInt(w.amount)) {
      return { ...w, to: cfg.router, value: '0', via: 'router', permitType: 'permit2',
        needsPermit2Approval: { token: meta.underlying, spender: st.permit2, amount: w.amount } };
    }
    const b = _router.buildWrapWithPermit2({ priv: acct.priv, token: meta.underlying, amount: w.amount, commit: w.commit,
      permit2Nonce: st.nonce, expiration: Number(deadline), sigDeadline: deadline });
    return { ...w, to: b.to, value: '0', calldata: b.calldata, via: 'router', permitType: 'permit2' };
  }

  function routerConfigured() { return !!cfg.router; }

  async function _priorityTip() {
    const CAP = 1500000000n;
    try {
      const t = BigInt(await rpc('eth_maxPriorityFeePerGas', []));
      if (t > 0n) return t < CAP ? t : CAP;
      return 100000000n;
    } catch { return CAP; }
  }
  async function _sendEvmTx({ acct, to, value = 0n, data, gasLimit, nonce, send = true }) {
    const n = nonce != null ? BigInt(nonce) : BigInt(await rpc('eth_getTransactionCount', [acct.address, 'pending']));
    const tip = await _priorityTip();
    const base = BigInt(await rpc('eth_gasPrice', []) || '0x3b9aca00');
    const tx = { chainId: BigInt(cfg.chainId), nonce: n, maxPriorityFeePerGas: tip, maxFeePerGas: base * 2n + tip,
      gasLimit: BigInt(gasLimit), to, value: BigInt(value), data };
    if (send) {
      const need = tx.gasLimit * tx.maxFeePerGas + tx.value;
      const have = BigInt(await rpc('eth_getBalance', [acct.address, 'latest']));
      if (have < need) throw new Error(`insufficient ETH for gas: ${acct.address} holds ${have} wei and this transaction reserves ${need} wei up front (gas limit x max fee + value)`);
      const hexq = (v) => '0x' + BigInt(v).toString(16);
      let why = null;
      try { await rpc('eth_call', [{ from: acct.address, to, value: hexq(tx.value), data, gas: hexq(tx.gasLimit) }, 'latest']); }
      catch (e) { const m = String((e && e.message) || e); if (/revert|out of gas|gas required exceeds/i.test(m)) why = m; }
      if (why) {
        const err = new Error(`this transaction would fail on chain, so it was not sent (${why.slice(0, 160)})`);
        err.wouldRevert = true;
        throw err;
      }
    }
    const signed = evmTx.signEip1559(tx, acct.priv);
    let txHash = null;
    if (send) {
      try { txHash = await rpc('eth_sendRawTransaction', [signed.raw]); }
      catch (e) {
        if (/already known|known transaction|already imported|nonce too low/i.test(String(e?.message || e))) txHash = signed.txHash;
        else { if (e?.kind === 'transport') e.maybeSent = true; throw e; }
      }
    }
    return { txHash, nonce: n, signedRaw: signed.raw };
  }
  async function _waitReceipt(txHash, tries = 60) {
    // a read that fails (nodes busy for a moment) says nothing of a sent transaction: it is read again, within a minute of the time the polls take
    const end = Date.now() + tries * 3000 + 60000;
    let routeDown = false;
    for (let i = 0; i < tries && Date.now() < end; i++) {
      let r = null;
      try { r = await ownRpc('eth_getTransactionReceipt', [txHash]); routeDown = false; } catch (e) { routeDown = !!(e && e.routeDown); }
      if (r && r.blockNumber) {
        if (r.status === '0x0') {
          const err = new Error(`transaction ${txHash} reverted on chain, so it changed nothing`);
          err.reverted = true; err.receipt = r;
          throw err;
        }
        return r;
      }
      await new Promise((res) => setTimeout(res, 3000));
    }
    // a receipt that could not be read through the private route is not a receipt that is not there: it is said as not checked, to be tried again
    throw Object.assign(new Error(routeDown ? `receipt not checked ${txHash}: the private route is not answering, try again in a minute` : `receipt timeout ${txHash}`), routeDown ? { routeDown: true } : {});
  }

  async function routerWrap({ walletPriv, amountWei, ticker = 'cETH', index, gasLimit = 300000n, broadcast = true } = {}) {
    const acct = account(walletPriv);
    if (index == null) index = await nextWrapIndex({ walletPriv, ticker });
    let w = await buildRouterWrap({ walletPriv, amountWei, ticker, index });
    if (w.needsPermit2Approval) {
      if (!broadcast) throw new Error('Permit2 not approved for this token — approve the Permit2 singleton once, then wrap');
      const { token, spender } = w.needsPermit2Approval;
      const approveData = '0x' + _selector('approve(address,uint256)') + _word(spender) + _word(2n ** 256n - 1n);
      const ap = await _sendEvmTx({ acct, to: token, data: approveData, gasLimit: 80000n });
      await _waitReceipt(ap.txHash);
      w = await buildRouterWrap({ walletPriv, amountWei, ticker, index });
      if (w.needsPermit2Approval) throw new Error('Permit2 approval did not take effect');
    }
    const meta = assetByTicker[ticker];
    if (broadcast && w.permitType !== 'native' && meta && meta.underlying) {
      const held = BigInt(await ethCall(meta.underlying, '0x70a08231' + _word(acct.address)) || '0x0');
      const want = BigInt(amountWei);
      if (held < want) {
        const dec = Number(meta.decimals ?? 18), unit = shownTicker(ticker);
        const show = (v) => { const t = (Number(v) / 10 ** dec).toLocaleString('en-US', { maximumFractionDigits: 6 }); return `${t} ${unit}`; };
        throw new Error(`this key’s address ${acct.address} holds ${show(held)}; wrapping ${show(want)} needs that much there first`);
      }
    }
    const sent = await _sendEvmTx({ acct, to: w.to, value: BigInt(w.value), data: w.calldata, gasLimit, send: broadcast });
    return { ...w, from: acct.address, nonce: sent.nonce.toString(), signedRaw: sent.signedRaw, txHash: sent.txHash };
  }

  function buildWrapTransferOp({ walletPriv, amountWei, ticker = 'cETH', recipientPubHex, receiveCode: code = null, amount, fee = 0n, index = 0 }) {
    const meta = assetByTicker[ticker];
    if (!meta) throw new Error(`unknown asset ${ticker}`);
    const deposit = BigInt(amountWei);
    const unitScale = BigInt(meta.unitScale);
    if (deposit <= 0n || deposit % unitScale !== 0n) throw new Error('amount not aligned to unitScale');
    const depositValue = deposit / unitScale;
    if (depositValue > (2n ** 64n - 1n)) throw new Error('value exceeds u64');
    amount = BigInt(amount); fee = BigInt(fee);
    if (amount <= 0n) throw new Error('wrap-and-send: zero recipient amount');
    if (amount + fee > depositValue) throw new Error('wrap-and-send: amount + fee exceeds the deposit');
    const change = depositValue - amount - fee;

    const id = identity(walletPriv);
    const to = code ? parseReceiveCode(code) : null;
    if (to) recipientPubHex = to.pubHex;
    const isSelf = String(recipientPubHex).toLowerCase() === String(id.pubHex).toLowerCase();
    if (!isSelf && !to) {
      throw new Error(
        'wrap-and-send: cannot send to a third party directly — a native note owner is keccak(nk ‖ dom), so a '
        + 'pubkey-derived owner mints a note that is unspendable forever and burns the wrapped ETH. Use the '
        + 'stealth lock/claim path (confidential-stealth.js) instead.',
      );
    }
    const { secret: depSecret, blinding: depBlindingBn } = pool.deriveNote(id.priv, meta.assetId, index);
    const depOwner = pool.nkToOwner(depSecret);
    const depBlinding = '0x' + BigInt(depBlindingBn).toString(16).padStart(64, '0');
    const { cx: dcx, cy: dcy } = pool.commitXY(depositValue, depBlinding);
    const depositCommit = pool.depositCommit(dcx, dcy, depOwner);
    const depositId = pool.depositId(meta.assetId, depositValue, dcx, dcy, depOwner);

    const recvKeys = deriveOutput(walletPriv, depositId, 'send', 0);
    const recvNk = to ? null : recvKeys.nk;
    const recipientOwner = to ? to.owner : pool.nkToOwner(recvNk);

    const rRecv = recvKeys.blinding;
    const txOutputs = [{ value: amount, blinding: rRecv, owner: recipientOwner }];
    let rChange = null, changeNk = null, changeOwner = null;
    if (change > 0n) {
      const changeKeys = deriveOutput(walletPriv, depositId, 'change', 0);
      rChange = changeKeys.blinding;
      changeNk = changeKeys.nk;
      changeOwner = pool.nkToOwner(changeNk);
      txOutputs.push({ value: change, blinding: rChange, owner: changeOwner });
    }
    const t = _ct.buildTransfer({
      inputs: [{ value: depositValue, blinding: BigInt(depBlindingBn) }],
      outputs: txOutputs, fee, assetId: meta.assetId,
    });
    if (!_ct.verifyTransfer({ ...t, fee })) throw new Error('wrap-and-send: self-verify failed (conservation/range)');

    const cb = chainBindingHex();
    const ctx = pool.intentContext('tacit-wraptransfer-intent-v1', cb, meta.assetId, depositId, [[dcx, dcy, depOwner]], [depositValue]);
    const nonce = pool.deriveOpeningNonce(depBlinding, ctx, 'wrap');
    const sig = pool.openingSigma(depositValue, depBlinding, ctx, nonce);

    const beHex = (n) => '0x' + n.toString(16).padStart(64, '0');
    const ptHex = (P) => '0x' + _hex(P.toRawBytes(true));
    const xy = (P) => { const a = P.toAffine(); return { cx: beHex(a.x), cy: beHex(a.y) }; };
    const outOwners = [recipientOwner]; if (change > 0n) outOwners.push(changeOwner);
    const outMeta = txOutputs.map((_, j) => ({ ...xy(t.outC[j]), owner: outOwners[j] }));

    const op = {
      chainBinding: cb, asset: meta.assetId, value: depositValue.toString(),
      deposit: { cx: dcx, cy: dcy, owner: depOwner, sigR: sig.R, sigZ: sig.z },
      outputs: outMeta.map((m) => ({ cx: m.cx, cy: m.cy, owner: m.owner })),
      rangeProof: '0x' + _hex(t.rangeProof), kernel: { R: ptHex(t.kernel.R), z: beHex(t.kernel.z) },
      fee: fee.toString(),
    };

    const leaves = outMeta.map((m) => pool.leaf(meta.assetId, m.cx, m.cy, m.owner));
    const outputs = [{ value: amount.toString(), blinding: beHex(rRecv), secret: to ? memo.receiveSecret(to.index) : recvNk, asset: meta.assetId, owner: recipientOwner, cx: outMeta[0].cx, cy: outMeta[0].cy, ownerPub: recipientPubHex }];
    if (change > 0n) outputs.push({ value: change.toString(), blinding: beHex(rChange), secret: changeNk, asset: meta.assetId, owner: changeOwner, cx: outMeta[1].cx, cy: outMeta[1].cy, ownerPub: id.pubHex });
    const ephRand = freshEph;
    const memos = guard.sealMemosForOutputs({ outputs, ephRand });
    guard.assertOutputsRecoverable({ leaves, outputs, memos });

    return { op, leaves, outputs, memos, ephRand, depositCommit, depositId, amount, change, fee, asset: meta.assetId, amountWei: deposit, meta, index };
  }

  async function _erc2612Nonce(token, owner) {
    try {
      const r = await ethCall(token, '0x' + _selector('nonces(address)') + _word(owner));
      return r && r !== '0x' ? BigInt(r) : 0n;
    } catch { return 0n; }
  }

  const ZERO_RCPT_HEX = '0x' + '00'.repeat(33);

  function _depositLeg({ id, ticker, amountWei, index }) {
    const meta = assetByTicker[ticker];
    if (!meta) throw new Error(`unknown asset ${ticker}`);
    const deposit = BigInt(amountWei);
    const unitScale = BigInt(meta.unitScale);
    if (deposit <= 0n || deposit % unitScale !== 0n) throw new Error(`${ticker}: amount not aligned to unitScale`);
    const value = deposit / unitScale;
    if (value > (2n ** 64n - 1n)) throw new Error(`${ticker}: value exceeds u64`);
    const { secret, blinding: bn } = pool.deriveNote(id.priv, meta.assetId, index);
    const owner = pool.nkToOwner(secret);
    const blinding = '0x' + BigInt(bn).toString(16).padStart(64, '0');
    const { cx, cy } = pool.commitXY(value, blinding);
    return { meta, value, blinding, cx, cy, owner, depositId: pool.depositId(meta.assetId, value, cx, cy, owner) };
  }

  async function _wrapLpOnce({ walletPriv, aTicker, bTicker, aAmountWei, bAmountWei, feeBps = 30, fee = 0n, deadline = 0n, aIndex = 0, bIndex = 0, selfRelay = false, selfSettle = null, maxDonationBps, waitOpts } = {}) {
    const id = identity(walletPriv);
    let A = _depositLeg({ id, ticker: aTicker, amountWei: aAmountWei, index: aIndex });
    let B = _depositLeg({ id, ticker: bTicker, amountWei: bAmountWei, index: bIndex });
    if (BigInt(A.meta.assetId) === BigInt(B.meta.assetId)) throw new Error('wrap-lp: pick two different assets');
    if (BigInt(A.meta.assetId) > BigInt(B.meta.assetId)) { const t = A; A = B; B = t; }
    const assetA = A.meta.assetId, assetB = B.meta.assetId;
    const res = await poolReserves(routePoolId(assetA, assetB, feeBps));
    const rA = res ? BigInt(res.reserveA) : 0n, rB = res ? BigInt(res.reserveB) : 0n;
    const sharesPre = res ? BigInt(res.totalShares) : 0n;
    if (BigInt(fee) >= A.value) throw new Error('wrap-lp: fee >= A contribution');
    const addA = A.value - BigInt(fee);
    assertLpInRatio('wrap-lp', { addA, addB: B.value, reserveA: rA, reserveB: rB, sharesPre, maxDonationBps });
    const dShares = sharesPre === 0n
      ? _lp.isqrt(addA * B.value) - _lp.MINIMUM_LIQUIDITY
      : _lp.lpAddShares(sharesPre, addA, B.value, rA, rB);
    if (dShares <= 0n) throw new Error('wrap-lp: contribution below one share');

    const pid = _lp.poolId(assetA, assetB, feeBps);
    const lpAsset = _lp.lpShareId(pid);
    const shareKeys = deriveOutput(walletPriv, A.depositId, 'lpShare', 0);
    const rShares = shareKeys.blinding;
    const sC = pool.commitXY(dShares, rShares);
    const cb = chainBindingHex();
    const shareNk = shareKeys.nk;
    const shareOwner = pool.nkToOwner(shareNk);
    const ctx = pool.intentContext('tacit-wrap-lp-v1', cb, assetA, assetB,
      [[A.cx, A.cy, A.owner], [B.cx, B.cy, B.owner], [sC.cx, sC.cy, shareOwner], [lpAsset, pid, shareOwner]],
      [A.value, B.value, dShares, BigInt(deadline), BigInt(fee)]);
    const sigOf = (leg, tag) => pool.openingSigma(leg.value, leg.blinding, ctx, pool.deriveOpeningNonce(leg.blinding, ctx, tag));
    const aSig = sigOf(A, 'wrap-lp-a'), bSig = sigOf(B, 'wrap-lp-b');
    const sSig = pool.openingSigma(dShares, rShares, ctx, pool.deriveOpeningNonce(rShares, ctx, 'wrap-lp-share'));

    const beHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
    const op = {
      op: 32, chainBinding: cb, spendRoot: '0x' + '00'.repeat(32), assetA, assetB, feeBps: Number(feeBps),
      protocolFeeBps: 0, protocolFeeRecipient: ZERO_RCPT_HEX,
      reserveAPre: rA.toString(), reserveBPre: rB.toString(), sharesPre: sharesPre.toString(),
      a: { value: A.value.toString(), cx: A.cx, cy: A.cy, owner: A.owner, sigR: aSig.R, sigZ: aSig.z },
      b: { value: B.value.toString(), cx: B.cx, cy: B.cy, owner: B.owner, sigR: bSig.R, sigZ: bSig.z },
      share: { cx: sC.cx, cy: sC.cy, owner: shareOwner, sigR: sSig.R, sigZ: sSig.z },
      opDeadline: BigInt(deadline).toString(), deadline: BigInt(deadline).toString(), fee: BigInt(fee).toString(),
      depositIds: [A.depositId, B.depositId],
    };
    const shareLeaf = pool.leaf(lpAsset, sC.cx, sC.cy, shareOwner);
    const outputs = [{ value: dShares.toString(), blinding: beHex(rShares), secret: shareNk, asset: lpAsset, owner: shareOwner, cx: sC.cx, cy: sC.cy, ownerPub: id.pubHex }];
    const ephRand = freshEph;
    const sealedMemos = guard.sealMemosForOutputs({ outputs, ephRand });
    guard.assertOutputsRecoverable({ leaves: [shareLeaf], outputs, memos: sealedMemos });
    const r = await _dispatch({ type: 'wraplp', spec: { op, leaves: [shareLeaf], outputs, ephRand }, sealedMemos, selfRelay, selfSettle, walletPriv, waitOpts: res ? _watchQueued(waitOpts, () => _poolMoved(routePoolId(assetA, assetB, feeBps), { reserveA: rA, reserveB: rB, totalShares: sharesPre })) : waitOpts, pair: sharesPre === 0n ? { assetA, assetB, feeBps } : null });
    return { ...r, dShares, pid, lpAsset, assetA, assetB, firstMint: sharesPre === 0n };
  }

  async function buildWrapSwap({ walletPriv, fromTicker = 'cETH', toTicker = null, toAsset = null, amountWei, feeBps = 30, minOut = 0n, fee = 0n, deadline = 0n, index = 0 } = {}) {
    const id = identity(walletPriv);
    const D = _depositLeg({ id, ticker: fromTicker, amountWei, index });
    const outAsset = toAsset || assetByTicker[toTicker]?.assetId;
    if (!outAsset) throw new Error(`unknown asset ${toTicker}`);
    const inAsset = D.meta.assetId;
    if (BigInt(inAsset) === BigInt(outAsset)) throw new Error('wrap-swap: pick two different assets');
    const lo = BigInt(inAsset) < BigInt(outAsset);
    const assetA = lo ? inAsset : outAsset, assetB = lo ? outAsset : inAsset;
    const res = await poolReserves(routePoolId(assetA, assetB, feeBps));
    if (!res) throw new Error('wrap-swap: pool is not initialized');
    const rA = BigInt(res.reserveA), rB = BigInt(res.reserveB);
    if (BigInt(fee) >= D.value) throw new Error('wrap-swap: fee >= input');
    const swapIn = D.value - BigInt(fee);
    const [rIn, rOut] = lo ? [rA, rB] : [rB, rA];
    const amountOut = _route.getAmountOut(swapIn, rIn, rOut, feeBps);
    if (amountOut < BigInt(minOut)) throw new Error('wrap-swap: quote below minOut');

    const outKeys = deriveOutput(walletPriv, D.depositId, 'swapOut', 0);
    const rOutBl = outKeys.blinding;
    const oC = pool.commitXY(amountOut, rOutBl);
    const pid = _lp.poolId(assetA, assetB, feeBps);
    const cb = chainBindingHex();
    const direction = lo ? 0 : 1;
    const outNk = outKeys.nk;
    const outOwner = pool.nkToOwner(outNk);
    const ctx = pool.intentContext('tacit-wrap-swap-v1', cb, assetA, assetB,
      [[D.cx, D.cy, D.owner], [oC.cx, oC.cy, outOwner], [D.depositId, pid, outOwner]],
      [BigInt(direction), D.value, amountOut, BigInt(minOut), BigInt(deadline), BigInt(fee)]);
    const dSig = pool.openingSigma(D.value, D.blinding, ctx, pool.deriveOpeningNonce(D.blinding, ctx, 'wrap-swap-in'));
    const oSig = pool.openingSigma(amountOut, rOutBl, ctx, pool.deriveOpeningNonce(rOutBl, ctx, 'wrap-swap-out'));

    const beHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
    const op = {
      op: 33, chainBinding: cb, spendRoot: '0x' + '00'.repeat(32), assetA, assetB, feeBps: Number(feeBps),
      protocolFeeBps: 0, protocolFeeRecipient: ZERO_RCPT_HEX,
      reserveAPre: rA.toString(), reserveBPre: rB.toString(), direction,
      amountIn: D.value.toString(), fee: BigInt(fee).toString(),
      deposit: { cx: D.cx, cy: D.cy, owner: D.owner, sigR: dSig.R, sigZ: dSig.z },
      minOut: BigInt(minOut).toString(),
      out: { cx: oC.cx, cy: oC.cy, owner: outOwner, sigR: oSig.R, sigZ: oSig.z },
      opDeadline: BigInt(deadline).toString(), deadline: BigInt(deadline).toString(),
      depositIds: [D.depositId],
    };
    const outLeaf = pool.leaf(outAsset, oC.cx, oC.cy, outOwner);
    const outputs = [{ value: amountOut.toString(), blinding: beHex(rOutBl), secret: outNk, asset: outAsset, owner: outOwner, cx: oC.cx, cy: oC.cy, ownerPub: id.pubHex }];
    const ephRand = freshEph;
    const memos = guard.sealMemosForOutputs({ outputs, ephRand });
    guard.assertOutputsRecoverable({ leaves: [outLeaf], outputs, memos });
    return { op, leaves: [outLeaf], outputs, ephRand, memos, amountOut, pid, assetIn: inAsset, assetOut: outAsset, feeBps: Number(feeBps), reserveA: rA, reserveB: rB, index,
      depositId: D.depositId, leaf: outLeaf, commit: pool.depositCommit(D.cx, D.cy, D.owner), amount: String(BigInt(amountWei)), wrapArgs: { assetId: inAsset } };
  }

  async function wrapSwap({ walletPriv, fromTicker, toTicker, toAsset = null, amountWei, feeBps = 30, minOut = 0n, fee = 0n, deadline = 0n, index = 0, selfRelay = false, selfSettle = null, waitOpts } = {}) {
    const args = { walletPriv, fromTicker, toTicker, toAsset, amountWei, feeBps, minOut, fee, deadline, index };
    const b = await buildWrapSwap(args);
    return submitWrapSwap({ walletPriv, built: b, rebuild: () => buildWrapSwap(args), selfRelay, selfSettle, waitOpts });
  }
  // `rebuild` (optional) builds the same swap again on the pool's reserves now. Given one, a settle the pool refused because it moved (see routeMoved) is sent again that way, as often as the pool moves
  // under it: the deposit the swap spends is still waiting in the pool, and the holder's least (minOut) still bounds the price, so a quote that fell past it stops here. The answer carries what the sent swap pays.
  async function submitWrapSwap({ walletPriv, built: b, rebuild = null, selfRelay = false, selfSettle = null, waitOpts } = {}) {
    const again = swapRetry(waitOpts);
    for (;;) {
      try {
        const r = await _dispatch({ type: 'wrapswap', spec: { op: b.op, leaves: b.leaves, outputs: b.outputs, ephRand: b.ephRand }, sealedMemos: b.memos, selfRelay, selfSettle, walletPriv, waitOpts: rebuild ? _watchQueued(waitOpts, () => _poolMoved(b.pid, { reserveA: b.reserveA, reserveB: b.reserveB })) : waitOpts });
        return { ...r, amountOut: b.amountOut, pid: b.pid, assetIn: b.assetIn, assetOut: b.assetOut };
      } catch (e) {
        if (!rebuild || !(await wrapSwapMoved(e, b))) throw e;
        if (!(await again(e))) throw _poolKeptMoving(e, ' Press again for a fresh quote.');
        try { b = await rebuild(); }
        catch (e2) { throw /below minOut/.test(String(e2?.message)) ? _priceMoved() : e2; }
      }
    }
  }
  async function proveWrapSwap({ walletPriv, fromTicker = 'cETH', toTicker = null, toAsset = null, amountWei, feeBps = 30, deadline = 0n, index, ahead = false, waitOpts, onBuilt } = {}) {
    if (!cfg.router) throw new Error('ConfidentialRouter not deployed for this network');
    if (index == null) index = await nextWrapIndex({ walletPriv, ticker: fromTicker });
    const built = await buildWrapSwap({ walletPriv, fromTicker, toTicker, toAsset, amountWei, feeBps, deadline, index });
    onBuilt?.(built);
    const proven = await relay.prove({ type: 'wrapswap', op: built.op, leaves: built.leaves, outputs: built.outputs, memos: built.memos, ephRand: built.ephRand, ...(ahead ? { ahead: true } : {}) }, waitOpts);
    if (!proven.publicValues || !proven.proof) throw new Error(`the prover returned no proof for this swap (${proven.status || 'no status'})`);
    if (!wrapProofFits(built, proven)) throw Object.assign(new Error('the proof returned is not for this swap, so it is not used and nothing was sent'), { code: 'wrong_proof' });
    return { built, proven: { ...proven, memos: proven.memos || built.memos } };
  }

  async function wrapAndSend({ walletPriv, amountWei, ticker = 'cETH', recipientPubHex, amount, fee = 0n, ethFeeWei = 0n, feeRecipient, index, gasLimit = 1400000n, broadcast = true, permit = null, waitOpts, onBuilt } = {}) {
    if (!cfg.router) throw new Error('ConfidentialRouter not deployed for this network');
    if (BigInt(fee) !== 0n) throw new Error('wrap-and-send: the proof-bound fee must be 0 on the user-sent path (use ethFeeWei for the wrap fee)');
    ethFeeWei = BigInt(ethFeeWei || 0n);
    const skimTo = ethFeeWei > 0n ? (feeRecipient || cfg.relayFeeRecipient) : (feeRecipient || '0x0000000000000000000000000000000000000000');
    if (ethFeeWei > 0n && (!skimTo || /^0x0+$/i.test(skimTo))) throw new Error('wrap-and-send: ethFeeWei set but no feeRecipient');
    if (index == null) index = await nextWrapIndex({ walletPriv, ticker });
    const b = buildWrapTransferOp({ walletPriv, amountWei, ticker, recipientPubHex, amount, fee, index });
    onBuilt?.({ memos: b.memos, depositCommit: b.depositCommit, wrapAmount: b.amountWei.toString(), native: !!b.meta.native });
    const proven = await relay.prove(
      { type: 'wraptransfer', op: b.op, leaves: b.leaves, outputs: b.outputs, ephRand: b.ephRand, memos: b.memos },
      waitOpts,
    );
    const acct = account(walletPriv);
    let value, calldata;
    if (b.meta.native) {
      value = b.amountWei + ethFeeWei;
      calldata = _router.wrapAndSettleETHCalldata({ wrapAmount: b.amountWei, commit: b.depositCommit, publicValues: proven.publicValues, proof: proven.proof, memos: proven.memos || b.memos, feeRecipient: skimTo });
    } else {
      let deadline, sig;
      if (permit) {
        ({ deadline } = permit);
        deadline = BigInt(deadline);
        sig = { v: permit.v, r: permit.r, s: permit.s };
      } else {
        deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
        const permitNonce = await _erc2612Nonce(b.meta.underlying, acct.address);
        sig = _router.signErc2612({
          token: b.meta.underlying, name: b.meta.permitName || b.meta.ticker, version: b.meta.permitVersion || '1',
          owner: acct.address, value: b.amountWei, nonce: permitNonce, deadline, priv: acct.priv, spender: cfg.router,
        });
      }
      value = ethFeeWei;
      calldata = _router.wrapAndSettleWithPermitCalldata({
        token: b.meta.underlying, amount: b.amountWei, commit: b.depositCommit, deadline, v: sig.v, r: sig.r, s: sig.s,
        publicValues: proven.publicValues, proof: proven.proof, memos: proven.memos || b.memos, feeRecipient: skimTo,
      });
    }
    const nonce = BigInt(await rpc('eth_getTransactionCount', [acct.address, 'pending']));
    const tip = await _priorityTip();
    const base = BigInt(await rpc('eth_gasPrice', []) || '0x3b9aca00');
    const tx = {
      chainId: BigInt(cfg.chainId), nonce, maxPriorityFeePerGas: tip, maxFeePerGas: base * 2n + tip,
      gasLimit: BigInt(gasLimit), to: cfg.router, value: BigInt(value), data: calldata,
    };
    const signed = evmTx.signEip1559(tx, acct.priv);
    const txHash = broadcast ? await rpc('eth_sendRawTransaction', [signed.raw]) : null;
    return { ...b, from: acct.address, to: cfg.router, value: value.toString(), calldata, nonce: nonce.toString(), signedRaw: signed.raw, txHash, jobId: proven.jobId };
  }

  function wrapAndMintCusdCall({ token, amount, commit, deadline, v, r, s, publicValues, proof, memos }) {
    if (!cfg.router) throw new Error('ConfidentialRouter not deployed for this network');
    return { to: cfg.router, value: 0n, data: _router.wrapAndMintCusdWithPermitCalldata({ token, amount, commit, deadline, v, r, s, publicValues, proof, memos }) };
  }

  async function resumeWrapAndSend({ jobId, memos, depositCommit, wrapAmount, ethFeeWei = 0n, feeRecipient, gasLimit = 1400000n, waitOpts } = {}) {
    if (!cfg.router) throw new Error('ConfidentialRouter not deployed for this network');
    if (!jobId) throw new Error('resume: jobId required');
    if (!Array.isArray(memos) || !memos.length || !depositCommit || wrapAmount == null) {
      throw new Error('resume: memos + depositCommit + wrapAmount required (captured at prove time via onBuilt)');
    }
    ethFeeWei = BigInt(ethFeeWei || 0n);
    const skimTo = ethFeeWei > 0n ? (feeRecipient || cfg.relayFeeRecipient) : (feeRecipient || '0x0000000000000000000000000000000000000000');
    const proven = await relay.waitForProof(jobId, waitOpts);
    if (!proven.publicValues || !proven.proof) throw new Error('resume: relay returned no proof for this job');
    const value = BigInt(wrapAmount) + ethFeeWei;
    const calldata = _router.wrapAndSettleETHCalldata({ wrapAmount: BigInt(wrapAmount), commit: depositCommit, publicValues: proven.publicValues, proof: proven.proof, memos, feeRecipient: skimTo });
    return { to: cfg.router, value: value.toString(), calldata, gasLimit: gasLimit.toString(), jobId, depositCommit };
  }

  async function proveWrap({ walletPriv, amountWei, ticker = 'cETH', index, waitOpts, onBuilt, ahead = false } = {}) {
    if (!cfg.router) throw new Error('ConfidentialRouter not deployed for this network');
    if (index == null) index = await nextWrapIndex({ walletPriv, ticker });
    const built = buildWrap({ walletPriv, amountWei, ticker, index });
    onBuilt?.(built);
    const proven = await relay.prove({ type: 'wrap', op: built.wrapOp, leaves: [built.leaf], outputs: built.outputs, memos: built.memos, ephRand: built.ephRand, ...(ahead ? { ahead: true } : {}) }, waitOpts);
    if (!proven.publicValues || !proven.proof) throw new Error(`the prover returned no proof for this wrap (${proven.status || 'no status'})`);
    if (!wrapProofFits(built, proven)) throw Object.assign(new Error('the proof returned is not for this wrap, so it is not used and nothing was sent'), { code: 'wrong_proof' });
    return { built, proven: { ...proven, memos: proven.memos || built.memos } };
  }

  function wrapProofFits(built, proven) {
    try {
      const h = String(proven.publicValues).replace(/^0x/, '').toLowerCase(), w = (i) => BigInt('0x' + h.slice(i * 64, i * 64 + 64));
      if (w(0) !== 32n) return false;
      const list = (head) => { const at = 1 + Number(w(head) / 32n), len = Number(w(at)); return Array.from({ length: len }, (_, k) => '0x' + h.slice((at + 1 + k) * 64, (at + 2 + k) * 64)); };
      const deposits = list(6), leaves = list(5), lc = (x) => String(x).toLowerCase();
      return deposits.length === 1 && deposits[0] === lc(built.depositId) && leaves.length === 1 && leaves[0] === lc(built.leaf);
    } catch { return false; }
  }

  function wrapSettleCall({ built, proven, ethFeeWei = 0n, feeRecipient, gasLimit = 750000n, permit = null, permit2 = null }) {
    if (!cfg.router) throw new Error('ConfidentialRouter not deployed for this network');
    const meta = _poolAssets.find((m) => String(m.assetId).toLowerCase() === String(built.wrapArgs.assetId).toLowerCase());
    if (!meta) throw new Error('wrapSettleCall: not a pool asset');
    ethFeeWei = BigInt(ethFeeWei || 0n);
    const skimTo = ethFeeWei > 0n ? (feeRecipient || cfg.relayFeeRecipient) : '0x0000000000000000000000000000000000000000';
    if (ethFeeWei > 0n && (!skimTo || /^0x0+$/i.test(skimTo))) throw new Error('wrapSettleCall: a fee needs a recipient');
    const amount = BigInt(built.amount), settle = { commit: built.commit, publicValues: proven.publicValues, proof: proven.proof, memos: proven.memos, feeRecipient: skimTo };
    if (meta.native) {
      return { to: cfg.router, value: amount + ethFeeWei, data: _router.wrapAndSettleETHCalldata({ wrapAmount: amount, ...settle }), gasLimit: BigInt(gasLimit) };
    }
    if (!meta.underlying) throw new Error(`wrapSettleCall: ${meta.ticker} has no token to wrap from`);
    if (permit) {
      const data = _router.wrapAndSettleWithPermitCalldata({ token: meta.underlying, amount, deadline: BigInt(permit.deadline), v: permit.v, r: permit.r, s: permit.s, ...settle });
      return { to: cfg.router, value: ethFeeWei, data, gasLimit: BigInt(gasLimit) };
    }
    if (permit2) {
      const data = _router.wrapAndSettleWithPermit2Calldata({ token: meta.underlying, amount, permitSingle: permit2.permitSingle, signature: permit2.signature, ...settle });
      return { to: cfg.router, value: ethFeeWei, data, gasLimit: BigInt(gasLimit) };
    }
    throw new Error(`wrapSettleCall: a ${meta.ticker} wrap needs the holder's permit for the router`);
  }

  async function sendPreparedTx({ walletPriv, to, value = 0n, calldata, gasLimit }) {
    const acct = account(walletPriv);
    return _sendEvmTx({ acct, to, value: BigInt(value), data: calldata, gasLimit: BigInt(gasLimit) });
  }

  function lpBondPosition({ walletPriv, controller, lpAsset, anchorLeaf }) {
    if (!controller || !lpAsset || !anchorLeaf) throw new Error('lp-bond: position needs controller, lpAsset and anchorLeaf');
    const id = identity(walletPriv);
    const hb = (h, n) => Uint8Array.from((String(h).replace(/^0x/, '').padStart(n * 2, '0').match(/../g) || []).map((x) => parseInt(x, 16)));
    const enc = new TextEncoder();
    const body = [hb(String(controller).replace(/^0x/, '').slice(-40), 20), hb(lpAsset, 32), hb(anchorLeaf, 32)];
    const tagged = (tag) => {
      const t = enc.encode(tag);
      const m = new Uint8Array(t.length + id.priv.length + 84); m.set(t); m.set(id.priv, t.length); let o = t.length + id.priv.length;
      for (const x of body) { m.set(x, o); o += x.length; }
      return keccak256(m);
    };
    let d = 0n; for (const x of tagged('tacit-evm-lp-bond-receipt-key-v1')) d = (d << 8n) | BigInt(x);
    d %= SECP_N; if (d === 0n) d = 1n;
    const ownerPriv = '0x' + d.toString(16).padStart(64, '0');
    const owner = '0x' + _hex(secp.getPublicKey(hb(ownerPriv, 32), true).subarray(1));
    const nonce = '0x' + _hex(tagged('tacit-evm-lp-bond-nonce-v1'));
    return { owner, ownerPriv, nonce };
  }

  function buildLpBondOp({ walletPriv, controller, aNote, bNote, feeBps = 30, reserveAPre, reserveBPre, sharesPre, opDeadline = 0n, fee = 0n, maxDonationBps } = {}) {
    if (!aNote || !bNote) throw new Error('lp-bond: need an A note and a B note');
    if (!controller) throw new Error('lp-bond: farm controller address required');
    const id = identity(walletPriv);
    fee = BigInt(fee);
    let nA = aNote, nB = bNote;
    const rA = BigInt(reserveAPre), rB = BigInt(reserveBPre);
    if (BigInt(nA.asset) > BigInt(nB.asset)) [nA, nB] = [nB, nA];
    const assetA = nA.asset, assetB = nB.asset;
    const dA = BigInt(nA.value), dB = BigInt(nB.value);
    if (fee >= dA) throw new Error('lp-bond: fee >= A contribution');
    const S = BigInt(sharesPre);
    assertLpInRatio('lp-bond', { addA: dA - fee, addB: dB, reserveA: rA, reserveB: rB, sharesPre: S, maxDonationBps });
    const dShares = pool.lpAddShares(S, dA - fee, dB, rA, rB);
    if (dShares <= 0n) throw new Error('lp-bond: zero derived shares (check the add ratio / reserves)');

    const addr20 = (a) => '0x' + String(a).replace(/^0x/, '').padStart(40, '0').slice(-40);
    const pid = pool.evmPoolId(assetA, assetB, feeBps), lpAsset = pool.evmLpShareId(pid);
    // The farm a pool's shares bond into is the farm program's to say, not the caller's: a standalone farm holds only its own pool's shares, and
    // the launch manager holds none of them. A controller that does not fit the pool is refused by the pool AFTER the proof has been made, so the
    // pool's own farm is used here, and a standalone farm named for another pool is refused before anything is proved.
    const solo = (cfg.farm && cfg.farm.standalone) || [], low = (x) => String(x || '').toLowerCase();
    const owning = solo.find((x) => low(x.lpAsset) === low(lpAsset));
    if (owning) controller = owning.controller;
    else if (solo.some((x) => low(x.controller) === low(addr20(controller)))) throw new Error('lp-bond: that farm takes a different pool’s liquidity than this one');
    const controller32 = '0x' + '00'.repeat(12) + addr20(controller).replace(/^0x/, '');
    const cb = chainBindingHex();
    const aOwner = nA.owner || id.owner, bOwner = nB.owner || id.owner;
    const anchorLeaf = pool.leaf(assetA, nA.cx, nA.cy, aOwner);
    const position = lpBondPosition({ walletPriv, controller: addr20(controller), lpAsset, anchorLeaf });
    const { owner, nonce: bondNonce } = position;
    const ctx = pool.intentContext('tacit-lp-bond-v1', cb, assetA, assetB,
      [[nA.cx, nA.cy, aOwner], [nB.cx, nB.cy, bOwner], [controller32, bondNonce, owner], [lpAsset, pid, owner]],
      [dA, dB, dShares, BigInt(opDeadline), fee]);
    const aSig = pool.openingSigma(dA, nA.blinding, ctx, pool.deriveOpeningNonce(nA.blinding, ctx, 'lp-bond-a'));
    const bSig = pool.openingSigma(dB, nB.blinding, ctx, pool.deriveOpeningNonce(nB.blinding, ctx, 'lp-bond-b'));
    if (!pool.verifyOpeningSigma(nA.cx, nA.cy, dA, aSig.R, aSig.z, ctx)) throw new Error('lp-bond: A sigma self-verify failed');
    if (!pool.verifyOpeningSigma(nB.cx, nB.cy, dB, bSig.R, bSig.z, ctx)) throw new Error('lp-bond: B sigma self-verify failed');

    const op = {
      chainBinding: cb, spendRoot: nA.root, controller: addr20(controller), owner,
      bondNonce, assetA, assetB, feeBps: Number(feeBps),
      reserveAPre: rA.toString(), reserveBPre: rB.toString(), sharesPre: S.toString(),
      a: { cx: nA.cx, cy: nA.cy, owner: aOwner, nk: nA.secret, index: Number(nA.leafIndex), path: nA.path, d: dA.toString(), sigR: aSig.R, sigZ: aSig.z },
      b: { cx: nB.cx, cy: nB.cy, owner: bOwner, nk: nB.secret, index: Number(nB.leafIndex), path: nB.path, d: dB.toString(), sigR: bSig.R, sigZ: bSig.z },
      opDeadline: Number(opDeadline), fee: fee.toString(),
    };
    const receiptLeaf = pool.farmReceiptLeaf(controller32, lpAsset, dShares, owner, bondNonce);
    return { op, dShares, assetA, assetB, dA, dB, lpAsset, pid, bondNonce, receiptOwner: owner, receiptLeaf, anchorLeaf, controller: addr20(controller) };
  }

  async function sameRoot(walletPriv, a, b, { scan = balance } = {}) {
    const lcs = (x) => String(x || '').toLowerCase();
    if (a && b && a.root && lcs(a.root) === lcs(b.root)) return [a, b];
    const same = (x, n) => (x.leaf && n.leaf ? lcs(x.leaf) === lcs(n.leaf) : BigInt(x.cx) === BigInt(n.cx) && BigInt(x.cy) === BigInt(n.cy));
    const { notes = [] } = await scan(walletPriv);
    const a2 = notes.find((x) => same(x, a)), b2 = notes.find((x) => same(x, b));
    if (!a2 || !b2) throw new Error('a note to spend is not in a fresh scan (already spent, or not visible yet) — rescan and retry in a moment');
    if (lcs(a2.root) !== lcs(b2.root)) throw new Error('the notes to spend came back under two roots — retry in a moment');
    return [a2, b2];
  }

  async function _lpBondOnce({ walletPriv, controller, aNote, bNote, feeBps = 30, selfRelay = false, selfSettle = null, maxDonationBps, waitOpts } = {}) {
    if (!controller) throw new Error('lp-bond: farm controller not configured for this network');
    [aNote, bNote] = await sameRoot(walletPriv, aNote, bNote);
    const res = await poolReserves(routePoolId(aNote.asset, bNote.asset, feeBps));
    if (!res) throw new Error('lp-bond: pool not initialized for this pair / fee tier');
    const b = buildLpBondOp({
      walletPriv, controller, aNote, bNote, feeBps,
      reserveAPre: res.reserveA, reserveBPre: res.reserveB, sharesPre: res.totalShares, maxDonationBps,
    });
    const leaves = [b.receiptLeaf];
    const outputs = [{ seedDerived: true }];
    const sealedMemos = guard.sealMemosForOutputs({ outputs, ephRand: freshEph });
    guard.assertOutputsRecoverable({ leaves, outputs, memos: sealedMemos });
    const rec = ((cfg.farm && cfg.farm.standalone) || []).some((x) => String(x.lpAsset).toLowerCase() === String(b.lpAsset).toLowerCase()) ? lpBondRecord({ walletPriv, controller: b.controller, lpAsset: b.lpAsset, anchorLeaf: b.anchorLeaf, shares: b.dShares, receiptLeaf: b.receiptLeaf }) : null;
    let r;
    try { r = await _dispatch({ type: 'lpbond', spec: { op: b.op, leaves, outputs, ephRand: freshEph }, sealedMemos, selfRelay, selfSettle, walletPriv, waitOpts: _watchQueued(waitOpts, () => _poolMoved(routePoolId(aNote.asset, bNote.asset, feeBps), res)) }); }
    catch (e) {
      // proved and waiting to be sent, or still in the relay's line: it may yet land, and its position is then kept all the same
      if (rec && e && (e.code === 'open' || e.open || /settle timed out|status polling for job/i.test(String(e.message || '')))) keepFarmPosition(rec, { walletPriv, quick: 0 }).catch(() => {});
      throw e;
    }
    const out = { ...r, dShares: b.dShares, bondNonce: b.bondNonce, receiptOwner: b.receiptOwner, receiptLeaf: b.receiptLeaf, anchorLeaf: b.anchorLeaf, lpAsset: b.lpAsset, assetA: b.assetA, assetB: b.assetB, controller: b.controller };
    // a stand-alone farm leaves nothing on chain a position can be found by, so the record is made here, once the settle can be seen (no throw: the bond has landed)
    if (rec) out.kept = await keepFarmPosition(rec, { walletPriv }).catch(() => false);
    return out;
  }

  const _farmCfg = () => {
    if (!cfg.farm || !cfg.farm.manager) throw new Error('farm: no farm program on this network');
    return cfg.farm;
  };
  const _farmC32 = (manager) => '0x' + '00'.repeat(12) + String(manager).replace(/^0x/, '').toLowerCase();
  const _scanKeyHex = (p) => (p instanceof Uint8Array ? '0x' + _hex(p) : (String(p).startsWith('0x') ? String(p) : '0x' + String(p)));
  const _noteLeaf = (n) => pool.leaf(n.asset, n.cx, n.cy, n.owner);
  function farmProgram() {
    return makeConfidentialFarmProgram({ rpc, config: { pool: cfg.pool, ..._farmCfg() } });
  }
  // The controller holding positions in an LP-share asset: a standalone farm's own (cfg.farm.standalone), else the manager.
  const _farmControllerOf = (lpAsset) => {
    const f = (_farmCfg().standalone || []).find((x) => String(x.lpAsset).toLowerCase() === String(lpAsset || '').toLowerCase());
    return f ? f.controller : _farmCfg().manager;
  };
  const _farmSolo = (lpAsset) => (_farmCfg().standalone || []).some((x) => String(x.lpAsset).toLowerCase() === String(lpAsset || '').toLowerCase());
  // A standalone farm emits no Harvested events: a position's harvests are counted by the reward notes this wallet holds whose
  // keys are the receipt's harvest keys (deriveOutput(…, 'harvest', k)), k = 0, 1, … until one is not there.
  async function _soloHarvestCount(walletPriv, receiptLeaf, st) {
    const nks = new Set((st || await _scanNotes({ walletPriv, events: await fetchEvents({ include: ['wraps', 'bonds'] }), cbtc: false, bridge: false })).owned
      .map((n) => String(n.secret || '').toLowerCase()).filter(Boolean));
    let k = 0;
    while (k < 10000 && nks.has(String(deriveOutput(walletPriv, receiptLeaf, 'harvest', k).nk).toLowerCase())) k++;
    return k;
  }

  async function farmBond({ walletPriv, controller, lpNote, selfSettle = null, waitOpts } = {}) {
    const farm = _farmCfg();
    if (!lpNote) throw new Error('farm-bond: an LP-share note is required');
    const lpAsset = String(lpNote.asset).toLowerCase(), ctl = _farmControllerOf(lpAsset);
    if (controller && String(controller).toLowerCase() !== String(ctl).toLowerCase()) throw new Error('farm-bond: controller is not the farm for this LP asset');
    const pid = await farmProgram().pidOf(lpAsset);
    if (pid == null) throw new Error('farm-bond: the farm has no pool for this LP asset');
    const anchorLeaf = _noteLeaf(lpNote);
    const { owner, nonce } = lpBondPosition({ walletPriv, controller: ctl, lpAsset, anchorLeaf });
    const leg = { cx: lpNote.cx, cy: lpNote.cy, value: String(lpNote.value), index: Number(lpNote.leafIndex), path: lpNote.path, blinding: lpNote.blinding, owner: lpNote.owner, nk: lpNote.secret };
    const r = await defiActions(walletPriv).bondFarm({ controller: ctl, nonce, lpAsset, legs: [leg], spendRoot: lpNote.root, receiptOwner: owner, selfSettle, waitOpts });
    const receiptLeaf = pool.farmReceiptLeaf(_farmC32(ctl), lpAsset, BigInt(lpNote.value), owner, nonce);
    return { ...r, pid, controller: ctl, lpAsset, shares: String(lpNote.value), anchorLeaf, receiptLeaf, receiptOwner: owner };
  }

  async function farmPositions({ walletPriv, events, _scan = null, _diag = null } = {}) {
    const farm = _farmCfg();
    const lpAssets = new Set([...(farm.pools || []), ...(farm.standalone || [])].map((p) => String(p.lpAsset).toLowerCase()));
    const evs = events || await fetchEvents({ include: ['wraps', 'bonds'] });
    const st = _scan || await _scanNotes({ walletPriv, events: evs, cbtc: false, bridge: false });
    const { slot } = st;
    const hits = new Map();
    const held = st.owned.filter((n) => lpAssets.has(String(n.asset).toLowerCase()));
    for (const n of held) {
      const lpAsset = String(n.asset).toLowerCase(), ctl = _farmControllerOf(lpAsset);
      const anchorLeaf = _noteLeaf(n);
      const { owner, nonce } = lpBondPosition({ walletPriv, controller: ctl, lpAsset, anchorLeaf });
      const receiptLeaf = pool.farmReceiptLeaf(_farmC32(ctl), lpAsset, BigInt(n.value), owner, nonce);
      const receiptIndex = slot.get(receiptLeaf.toLowerCase());
      if (receiptIndex != null) hits.set(receiptLeaf.toLowerCase(), { lpAsset, anchorLeaf, receiptLeaf, receiptIndex, shares: String(n.value), via: 'lp-note' });
    }
    const bonded = evs.filter((e) => e && e.type === 'Bonded');
    const derived = recovery().deriveFarmPositions({
      bonded, pools: farm.pools || [], anchors: st.owned.map((n) => ({ leaf: _noteLeaf(n) })), manager: farm.manager,
      lpBondPosition: ({ controller, lpAsset, anchorLeaf }) => lpBondPosition({ walletPriv, controller, lpAsset, anchorLeaf }),
    });
    for (const d of derived.found) {
      const receiptIndex = slot.get(d.receiptLeaf);
      if (receiptIndex != null && !hits.has(d.receiptLeaf)) hits.set(d.receiptLeaf, { lpAsset: d.lpAsset, anchorLeaf: d.anchorLeaf, receiptLeaf: d.receiptLeaf, receiptIndex, via: 'bonded-event' });
    }
    if ((farm.standalone || []).length) await recoverSoloFarmPositions({ walletPriv, st, events: evs });
    const imported = [];
    for (const rec of await _importedFarmRecords(walletPriv)) {
      const receiptIndex = slot.get(String(rec.receiptLeaf).toLowerCase());
      if (receiptIndex == null || hits.has(String(rec.receiptLeaf).toLowerCase())) continue;
      hits.set(String(rec.receiptLeaf).toLowerCase(), { lpAsset: rec.lpAsset, anchorLeaf: null, receiptLeaf: rec.receiptLeaf, receiptIndex, shares: rec.shares, via: 'imported-record', own: !!rec.own });
      imported.push(rec.receiptLeaf);
    }
    const prog = farmProgram();
    const list = [...hits.values()];
    const live = await Promise.all(list.map((h) => prog.position(h.receiptLeaf, { lpAsset: h.lpAsset, shares: h.shares })));
    if (_diag) {
      Object.assign(_diag, {
        bondedEvents: bonded.length, derivedFromEvents: derived.found.length, anchorsTried: st.owned.length,
        bondedNotDerived: derived.unresolved.length, importedRecords: imported.length, checkedLive: list.length,
        derivedClosed: list.filter((_h, i) => !live[i].live).map((h) => h.receiptIndex),
        receipts: list.map((h) => ({ receiptLeaf: h.receiptLeaf, lpAsset: h.lpAsset })),
      });
    }
    return list.map((h, i) => ({ h, p: live[i] })).filter(({ p }) => p.live).map(({ h, p }) => ({
      pid: p.pid, pair: (_farmPoolOf(h.lpAsset) || {}).pair || null, controller: _farmControllerOf(h.lpAsset), lpAsset: h.lpAsset,
      ...(_farmSolo(h.lpAsset) ? { standalone: true } : {}),
      shares: p.shares, receiptLeaf: h.receiptLeaf, receiptIndex: h.receiptIndex, anchorLeaf: h.anchorLeaf,
      unlockAt: p.unlockAt, pendingUnits: p.pendingUnits, pendingTac: p.pendingTac,
      ...(h.via === 'imported-record' && !h.own ? { imported: true } : {}),
    })).sort((a, b) => a.receiptIndex - b.receiptIndex);
  }
  const _farmPoolOf = (lpAsset) => [...(_farmCfg().pools || []), ...(_farmCfg().standalone || [])].find((p) => String(p.lpAsset).toLowerCase() === String(lpAsset).toLowerCase());

  const _farmStore = makeImportedFarmStore({ sha256 });
  const _importedFarmRecords = (walletPriv) => _farmStore.list(walletPriv);
  async function importFarmPosition(record, { events, walletPriv, own = false } = {}) {
    const farm = _farmCfg();
    const r = record || {};
    const hex32 = (v, what) => { const h = String(v || '').toLowerCase(); if (!/^0x[0-9a-f]{64}$/.test(h)) throw new Error(`farm-import: ${what} must be a 32-byte hex value`); return h; };
    const rec = {
      lpAsset: hex32(r.lpAsset, 'lpAsset'), receiptLeaf: hex32(r.receiptLeaf, 'receiptLeaf'),
      owner: hex32(r.owner, 'owner'), nonce: hex32(r.nonce, 'nonce'), ownerPriv: hex32(r.ownerPriv, 'ownerPriv'), shares: String(BigInt(r.shares)),
      ...(own ? { own: true } : {}),
    };
    const ctl = _farmControllerOf(rec.lpAsset);
    if (r.controller && String(r.controller).toLowerCase() !== String(ctl).toLowerCase()) throw new Error('farm-import: the record is for a different farm');
    if (!_farmPoolOf(rec.lpAsset)) throw new Error('farm-import: the farm has no pool for this LP asset');
    const derivedLeaf = pool.farmReceiptLeaf(_farmC32(ctl), rec.lpAsset, BigInt(rec.shares), rec.owner, rec.nonce);
    if (derivedLeaf.toLowerCase() !== rec.receiptLeaf) throw new Error('farm-import: the record keys do not reproduce the receipt leaf');
    const xOnly = '0x' + _hex(secp.getPublicKey(Uint8Array.from((rec.ownerPriv.slice(2).match(/../g)).map((h) => parseInt(h, 16))), true).subarray(1));
    if (xOnly !== rec.owner) throw new Error('farm-import: ownerPriv is not the private key of the receipt owner');
    const evs = events || await fetchEvents();
    const { leaves } = indexer.index(evs);
    if (!leaves.some((l) => l && String(l.leaf).toLowerCase() === rec.receiptLeaf)) throw new Error('farm-import: the receipt leaf is not in the pool tree');
    const prog = farmProgram();
    const cur = await prog.position(rec.receiptLeaf, { lpAsset: rec.lpAsset, shares: rec.shares });
    if (!cur.live) throw new Error('farm-import: the farm does not hold this position live (already unbonded?)');
    const pid = await prog.pidOf(rec.lpAsset);
    if (pid == null || Number(cur.pid) !== Number(pid) || String(cur.shares) !== rec.shares) throw new Error('farm-import: the record does not match the manager\'s position');
    const saved = await _farmStore.add(walletPriv || null, rec);
    await _farmStore.migrate(walletPriv || null).catch(() => ({}));
    return { imported: true, persisted: saved.persisted, receiptLeaf: rec.receiptLeaf, pid: cur.pid, lpAsset: rec.lpAsset, shares: cur.shares, unlockAt: cur.unlockAt, pendingUnits: cur.pendingUnits };
  }

  // What a page keeps of a position it opened with lpBond. A stand-alone farm emits nothing a position could later be found by, and the shares of
  // an add-and-bond sit in no note, so without this record the position is on chain and nowhere on the page. The keys re-derive from the wallet
  // key; the record is the shape importFarmPosition takes (its secret is sealed under the wallet key by the store).
  function lpBondRecord({ walletPriv, controller, lpAsset, anchorLeaf, shares, receiptLeaf }) {
    const { owner, nonce, ownerPriv } = lpBondPosition({ walletPriv, controller, lpAsset, anchorLeaf });
    return { lpAsset, receiptLeaf, owner, nonce, ownerPriv, shares: String(shares), controller };
  }
  // importFarmPosition refuses a position that is not visible yet (the settle not mined, a node or an event read a block behind): those are tried
  // again; a record that cannot be right is not.
  const _keepLater = (e) => !/different farm|no pool for this LP asset|do not reproduce|not the private key|does not match|must be a 32-byte/i.test(String((e && e.message) || e));
  // Keep a record once its position can be seen: `quick` tries, `quickGapMs` apart, are waited for; then, if it is still not visible, it is tried
  // quietly for a few minutes more. Never throws. → true when the record is kept.
  async function keepFarmPosition(rec, { walletPriv, importer = importFarmPosition, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), quick = 5, quickGapMs = 4000, later = 12, laterGapMs = 15000, background = true } = {}) {
    const once = async () => { try { await importer(rec, { walletPriv, own: true }); return 'kept'; } catch (e) { return _keepLater(e) ? 'later' : 'no'; } };
    for (let i = 0; i < quick; i++) {
      const st = await once();
      if (st !== 'later') return st === 'kept';
      if (i < quick - 1) await sleep(quickGapMs);
    }
    if (background) (async () => { for (let i = 0; i < later; i++) { await sleep(laterGapMs); if ((await once()) !== 'later') return; } })().catch(() => {});
    return false;
  }

  // Positions opened with lpBond into a stand-alone farm before a page kept a record of them (keepFarmPosition), and positions on a device that never had
  // one, are found from the settle that opened each. The wallet's spent notes say which settles to read: only one that spent two of them which could be the
  // two sides of a stand-alone farm's pool is fetched, once per page, and its entry is the wallet's only if the wallet's own key re-derives its receipt leaf.
  // A position found is kept as a record (importFarmPosition checks it is in the pool tree and live in the farm), so it is listed, harvested and exited like
  // any other. Never throws. → the receipt leaves kept.
  const _soloChecked = new Set();
  async function recoverSoloFarmPositions({ walletPriv, st, events, getTxInput = async (h) => { const t = await rpc('eth_getTransactionByHash', [h]); return t && t.input; }, importer = importFarmPosition, checked = _soloChecked } = {}) {
    const kept = [];
    try {
      const solo = (cfg.farm && cfg.farm.standalone) || [];
      if (!solo.length || !st || !Array.isArray(st.owned) || !st.spent) return kept;
      const spentIn = new Map();
      for (const e of events || []) if (e && e.type === 'NullifiersSpent' && e.txHash) for (const nf of e.nullifiers || []) spentIn.set(lc(nf), e.txHash);
      const byTx = new Map();
      for (const n of st.owned) {
        const nu = lc(n.nullifier), h = nu && st.spent.has(nu) ? spentIn.get(nu) : null;
        if (!h) continue;
        if (!byTx.has(h)) byTx.set(h, []);
        byTx.get(h).push(n);
      }
      const sides = (notes) => {
        const assets = [...new Set(notes.map((n) => lc(n.asset)))];
        for (let i = 0; i < assets.length; i++) for (let j = i + 1; j < assets.length; j++) for (const f of solo) {
          if (lc(pool.evmLpShareId(pool.evmPoolId(assets[i], assets[j], f.feeBps ?? 30))) === lc(f.lpAsset)) return true;
        }
        return false;
      };
      const who = lc(st.id && st.id.pubHex);
      for (const [h, notes] of byTx) {
        const key = `${who}:${lc(h)}`;
        if (checked.has(key) || notes.length < 2 || !sides(notes)) continue;
        let input;
        try { input = await getTxInput(h); } catch { continue; }
        if (!input) continue;
        const decoded = _lockScan.decodeSettleCalls(input), mints = [];
        for (const call of (decoded && decoded.calls) || []) { try { mints.push(...recovery().decodeCdpFields(call.publicValues).mints); } catch { /* a call that does not read holds none */ } }
        const hits = recovery().deriveStandalonePositions({
          mints, standalone: solo, anchors: notes.map((n) => ({ leaf: n.leaf || _noteLeaf(n) })),
          lpBondPosition: ({ controller, lpAsset, anchorLeaf }) => lpBondPosition({ walletPriv, controller, lpAsset, anchorLeaf }),
        });
        let done = true;
        for (const p of hits) {
          try { await importer({ ...p, shares: String(p.shares) }, { events, walletPriv, own: true }); kept.push(p.receiptLeaf); }
          catch (e) { if (/not in the pool tree/i.test(String((e && e.message) || e))) done = false; }   // not visible yet: looked at again; a closed position is not
        }
        if (done) checked.add(key);
      }
    } catch { /* recovery is best effort: what it cannot read it leaves */ }
    return kept;
  }

  const FARM_UNBOND_DUST_UNITS = 100000n;
  async function _farmReceipt({ walletPriv, position }) {
    const farm = _farmCfg();
    if (!position || !position.receiptLeaf) throw new Error('farm: a position from farmPositions is required');
    const shares = BigInt(position.shares);
    const stored = (await _importedFarmRecords(walletPriv)).find((r) => String(r.receiptLeaf).toLowerCase() === String(position.receiptLeaf).toLowerCase());
    if (!stored && !position.anchorLeaf) throw new Error('farm: a position from farmPositions is required');
    const ctl = _farmControllerOf(position.lpAsset);
    const keys = stored ? { owner: stored.owner, nonce: stored.nonce, ownerPriv: stored.ownerPriv }
      : lpBondPosition({ walletPriv, controller: ctl, lpAsset: position.lpAsset, anchorLeaf: position.anchorLeaf });
    const leaf = pool.farmReceiptLeaf(_farmC32(ctl), position.lpAsset, shares, keys.owner, keys.nonce);
    if (leaf.toLowerCase() !== String(position.receiptLeaf).toLowerCase()) throw new Error('farm: this position does not belong to this wallet');
    const cur = await farmProgram().position(leaf, { lpAsset: position.lpAsset, shares });
    if (!cur.live) throw new Error('farm: position is not live (already unbonded?)');
    const evs = await fetchEvents({ include: ['bonds'] });
    const { leaves } = indexer.index(evs);
    const idx = leaves.findIndex((l) => l && String(l.leaf).toLowerCase() === leaf.toLowerCase());
    if (idx < 0) throw new Error('farm: receipt leaf not in the pool tree yet');
    const tree = indexer.buildTree(leaves);
    const harvestCount = _farmSolo(position.lpAsset) ? await _soloHarvestCount(walletPriv, leaf)
      : evs.filter((e) => e && e.type === 'Harvested' && lc(e.receipt) === lc(leaf)).length;
    return { keys, shares, idx, path: tree.rootAndPath(idx).path, root: tree.root(), cur, receiptLeaf: leaf, harvestCount, controller: ctl };
  }

  async function poolLeafCount() { return Number(BigInt(await rpc('eth_call', [{ to: cfg.pool, data: '0x0be4f422' }, 'latest']))); }
  async function refreshFarmPending(positions) {
    const prog = farmProgram();
    const live = await Promise.all((positions || []).map((x) => prog.position(x.receiptLeaf, { lpAsset: x.lpAsset, shares: x.shares }).catch(() => null)));
    return (positions || []).map((x, i) => (live[i] === null ? x : live[i].live ? { ...x, shares: live[i].shares, unlockAt: live[i].unlockAt, pendingUnits: live[i].pendingUnits, pendingTac: live[i].pendingTac } : null)).filter(Boolean);
  }
  async function farmHarvest({ walletPriv, position, fee = 0n, claimBps = 10000n, selfSettle = null, waitOpts } = {}) {
    const farm = _farmCfg();
    fee = BigInt(fee);
    const rc = await _farmReceipt({ walletPriv, position });
    const reward = (BigInt(rc.cur.pendingUnits) * BigInt(claimBps)) / 10000n;
    if (reward <= fee) throw new Error('farm-harvest: nothing to claim beyond the relay fee yet');
    const rk = deriveOutput(walletPriv, rc.receiptLeaf, 'harvest', rc.harvestCount);
    const rb = rk.blinding, rewardNk = rk.nk;
    const rewardNote = { ...pool.commitXY(reward - fee, rb), blinding: rb };
    const r = await defiActions(walletPriv).harvestFarm({
      controller: rc.controller, shares: rc.shares, nonce: rc.keys.nonce, harvestNonce: deriveOutput(walletPriv, rc.receiptLeaf, 'harvestNonce', rc.harvestCount).nk,
      reward, oldIndex: rc.idx, oldPath: rc.path, lpAsset: position.lpAsset, rewardAsset: farm.rewardAsset, rewardNote, rewardNk,
      fee, spendRoot: rc.root, receiptOwner: rc.keys.owner, receiptOwnerPriv: rc.keys.ownerPriv, selfSettle, waitOpts,
    });
    return { ...r, reward, fee, net: reward - fee };
  }

  async function farmUnbond({ walletPriv, position, forfeitPending = false, selfSettle = null, waitOpts } = {}) {
    const farm = _farmCfg();
    const rc = await _farmReceipt({ walletPriv, position });
    const chainSecs = await rpc('eth_getBlockByNumber', ['latest', false]).then((b) => Number(BigInt(b.timestamp))).catch(() => Math.floor(Date.now() / 1000));
    if (rc.cur.unlockAt > chainSecs) throw new Error(`farm-unbond: locked until ${rc.cur.unlockAt}`);
    const pendingUnits = BigInt(rc.cur.pendingUnits || 0);
    if (!forfeitPending && pendingUnits > FARM_UNBOND_DUST_UNITS) {
      throw new Error(`farm-unbond: ${pendingUnits} reward units are still pending and would be forfeited; harvest first, or pass forfeitPending: true`);
    }
    const uk = deriveOutput(walletPriv, rc.receiptLeaf, 'unbond', 0);
    const ub = uk.blinding, lpNk = uk.nk;
    const releaseNote = { ...pool.commitXY(rc.shares, ub), blinding: ub };
    const r = await defiActions(walletPriv).unbondFarm({
      controller: rc.controller, shares: rc.shares, nonce: rc.keys.nonce, lpAsset: position.lpAsset, oldIndex: rc.idx, oldPath: rc.path,
      releaseNote, lpNk, fee: 0n, spendRoot: rc.root, receiptOwner: rc.keys.owner, receiptOwnerPriv: rc.keys.ownerPriv, selfSettle, waitOpts,
    });
    return { ...r, shares: rc.shares };
  }

  async function farmRedeem({ walletPriv, note, to, feeOpts, wait = false, selfSettle = null, waitOpts } = {}) {
    const farm = _farmCfg();
    if (!note || String(note.asset).toLowerCase() !== String(farm.rewardAsset).toLowerCase()) throw new Error('farm-redeem: a farm reward (wTAC) note is required');
    const recipient = _evmAddr(to || account(walletPriv).address, 'farm-redeem: recipient');
    const u = await unwrap({ note, walletPriv, recipient, feeOpts, wait, selfSettle, waitOpts });
    const wei = BigInt(u.net) * BigInt(farm.unitScale || 10n ** 10n);
    const withdrawData = '0x' + _selector('withdraw(uint256,address)') + _word(wei) + _word(recipient);
    return {
      unwrap: { jobId: u.jobId, status: u.status, txHash: u.txHash || null, fee: u.fee, net: u.net },
      recipient,
      next: [
        { step: 'withdraw', to: farm.rewardToken, data: withdrawData, amountWei: wei.toString(), note: 'once the wTAC ERC20 has landed; withdraw the balance actually received' },
        { step: 'wrap', ticker: 'TAC', token: farm.tac, amountWei: wei.toString(), note: 'optional: buildWrap/wrap the TAC ERC20 back into a TAC note' },
      ],
    };
  }

  function toLpAddWire(op) {
    const { dA, dB, share, sSig, aKernelR, aKernelZ, bKernelR, bKernelZ, ...rest } = op;
    const wire = JSON.parse(JSON.stringify(rest, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
    wire.dA = dA.toString();
    wire.dB = dB.toString();
    wire.share = { cx: share.cx, cy: share.cy, owner: share.owner };
    wire.sSig = { R: sSig.R, z: sSig.z };
    wire.aKernel = { R: aKernelR, z: aKernelZ };
    wire.bKernel = { R: bKernelR, z: bKernelZ };
    wire.deadline = Number(op.deadline ?? 0n);
    wire.fee = Number(op.fee ?? 0n);
    return wire;
  }
  async function _lpAddOnce({ walletPriv, aNote, bNote, feeBps = 30, fee = 0n, deadline = 0n, selfRelay = false, selfSettle = null, contributeA = null, contributeB = null, maxDonationBps, waitOpts } = {}) {
    if (!aNote || !bNote) throw new Error('lp-add: need an A note and a B note');
    if (BigInt(aNote.asset) === BigInt(bNote.asset)) throw new Error('lp-add: A and B must be different assets');
    [aNote, bNote] = await sameRoot(walletPriv, aNote, bNote);
    const id = identity(walletPriv);
    let nA = aNote, nB = bNote;
    let cA = contributeA == null ? null : BigInt(contributeA);
    let cB = contributeB == null ? null : BigInt(contributeB);
    if (BigInt(nA.asset) > BigInt(nB.asset)) { [nA, nB] = [nB, nA]; [cA, cB] = [cB, cA]; }
    const assetA = nA.asset, assetB = nB.asset;
    const dA = cA == null ? BigInt(nA.value) : cA;
    const dB = cB == null ? BigInt(nB.value) : cB;
    if (dA <= 0n || dB <= 0n) throw new Error('lp-add: contribution must be positive');
    if (dA > BigInt(nA.value) || dB > BigInt(nB.value)) throw new Error('lp-add: contribution exceeds the note');
    const changeA = BigInt(nA.value) - dA;
    const changeB = BigInt(nB.value) - dB;
    const anchor = _noteAnchor(nA, id);
    const keysA = changeA > 0n ? deriveOutput(walletPriv, anchor, 'change', 0) : null;
    const keysB = changeB > 0n ? deriveOutput(walletPriv, anchor, 'change', 1) : null;
    const rChangeA = keysA ? keysA.blinding : null;
    const rChangeB = keysB ? keysB.blinding : null;
    const nkA = keysA ? keysA.nk : null;
    const nkB = keysB ? keysB.nk : null;
    const changeOwnerA = nkA ? pool.nkToOwner(nkA) : null;
    const changeOwnerB = nkB ? pool.nkToOwner(nkB) : null;
    const aChange = changeA > 0n ? [{ value: changeA, blinding: rChangeA, owner: changeOwnerA }] : [];
    const bChange = changeB > 0n ? [{ value: changeB, blinding: rChangeB, owner: changeOwnerB }] : [];
    const res = await poolReserves(routePoolId(assetA, assetB, feeBps));
    const reserveAPre = res ? BigInt(res.reserveA) : 0n;
    const reserveBPre = res ? BigInt(res.reserveB) : 0n;
    const sharesPre = res ? BigInt(res.totalShares) : 0n;
    if (BigInt(fee) >= dA) throw new Error('lp-add: fee >= A contribution');
    assertLpInRatio('lp-add', { addA: dA - BigInt(fee), addB: dB, reserveA: reserveAPre, reserveB: reserveBPre, sharesPre, maxDonationBps });
    const shareKeys = deriveOutput(walletPriv, anchor, 'lpShare', 0);
    const rShares = shareKeys.blinding;
    const shareNk = shareKeys.nk;
    const shareOwner = pool.nkToOwner(shareNk);
    const noteRef = (n) => ({ owner: n.owner || id.owner, nk: n.secret, leafIndex: Number(n.leafIndex), path: n.path });
    const op = _lp.buildAdd({
      assetA, assetB, chainBinding: chainBindingHex(), feeBps,
      reserveAPre, reserveBPre, sharesPre,
      aNote: noteRef(nA), bNote: noteRef(nB),
      dA, dB,
      rA: BigInt(nA.blinding), rB: BigInt(nB.blinding),
      shareOwner, rShares, deadline, fee: BigInt(fee),
      aChange, bChange,
    });
    op.spendRoot = nA.root;

    const beHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
    const pid = _lp.poolId(assetA, assetB, feeBps);
    const lpAsset = _lp.lpShareId(pid);
    const shareLeaf = pool.leaf(lpAsset, op.share.cx, op.share.cy, shareOwner);
    const shareOutput = { value: op.dShares.toString(), blinding: beHex(rShares), secret: shareNk, asset: lpAsset, owner: shareOwner, cx: op.share.cx, cy: op.share.cy, ownerPub: id.pubHex };
    const changeOutputs = [];
    const changeLeaves = [];
    for (const c of (op.aChange || [])) {
      changeLeaves.push(pool.leaf(assetA, c.cx, c.cy, changeOwnerA));
      changeOutputs.push({ value: c.value.toString(), blinding: beHex(c.blinding), secret: nkA, asset: assetA, owner: changeOwnerA, cx: c.cx, cy: c.cy, ownerPub: id.pubHex });
    }
    for (const c of (op.bChange || [])) {
      changeLeaves.push(pool.leaf(assetB, c.cx, c.cy, changeOwnerB));
      changeOutputs.push({ value: c.value.toString(), blinding: beHex(c.blinding), secret: nkB, asset: assetB, owner: changeOwnerB, cx: c.cx, cy: c.cy, ownerPub: id.pubHex });
    }
    const allOutputs = [shareOutput, ...changeOutputs];
    const allLeaves = [shareLeaf, ...changeLeaves];
    const ephRand = freshEph;
    const memos = guard.sealMemosForOutputs({ outputs: allOutputs, ephRand });
    guard.assertOutputsRecoverable({ leaves: allLeaves, outputs: allOutputs, memos });

    const opWire = toLpAddWire(op);
    const r = await _dispatch({ type: 'lp', spec: { op: opWire, leaves: allLeaves, outputs: allOutputs, ephRand }, sealedMemos: memos, selfRelay, selfSettle, walletPriv, waitOpts: res ? _watchQueued(waitOpts, () => _poolMoved(routePoolId(assetA, assetB, feeBps), { reserveA: reserveAPre, reserveB: reserveBPre, totalShares: sharesPre })) : waitOpts, pair: sharesPre === 0n ? { assetA, assetB, feeBps } : null });
    return { ...r, dShares: op.dShares, pid, lpAsset, assetA, assetB, firstMint: sharesPre === 0n };
  }

  const LP_MAX_DONATION_BPS = 50n;
  function assertLpInRatio(tag, { addA, addB, reserveA, reserveB, sharesPre, maxDonationBps = LP_MAX_DONATION_BPS }) {
    const S = BigInt(sharesPre);
    if (S === 0n) return;
    const a = BigInt(addA), b = BigInt(addB), rA = BigInt(reserveA), rB = BigInt(reserveB);
    const minted = pool.lpAddShares(S, a, b, rA, rB);
    const ceilDiv = (x, y) => (x + y - 1n) / y;
    const lostA = a - ceilDiv(minted * rA, S), lostB = b - ceilDiv(minted * rB, S);
    const over = (lost, add, r) => lost > ceilDiv(r, S) && lost * 10000n > add * BigInt(maxDonationBps);
    if (over(lostA, a, rA) || over(lostB, b, rB)) {
      throw new Error(`${tag}: off-ratio contribution (${lostA > 0n ? lostA : 0n} A, ${lostB > 0n ? lostB : 0n} B would go to the existing LPs); size both legs to the pool ratio with quoteLpAdd first`);
    }
  }

  async function quoteLpAdd({ assetA, assetB, feeBps = 30, amountA, fee = null } = {}) {
    let a = assetA, b = assetB, flip = false;
    if (BigInt(a) > BigInt(b)) { [a, b] = [b, a]; flip = true; }
    const res = await poolReserves(routePoolId(a, b, feeBps));
    const rA = res ? BigInt(res.reserveA) : 0n, rB = res ? BigInt(res.reserveB) : 0n;
    const sharesPre = res ? BigInt(res.totalShares) : 0n;
    const amtA = BigInt(amountA);
    const f = fee == null ? await gasAwareMinFee(poolTickerOf(a), 'lp') : BigInt(fee);
    if (f >= amtA) throw new Error(`lp-add: the relay fee (${f}) is not covered by this contribution — add more`);
    const addA = amtA - f;
    if (!res || sharesPre === 0n) {
      return { init: true, assetA: a, assetB: b, flip, amountA: amtA, addA, amountB: null, fee: f, sharesPre, reserveA: rA, reserveB: rB };
    }
    if (rA === 0n) throw new Error('lp-add: pool has no A reserve');
    const amountB = (addA * rB + rA - 1n) / rA;
    return { init: false, assetA: a, assetB: b, flip, amountA: amtA, addA, amountB, fee: f, sharesPre, reserveA: rA, reserveB: rB };
  }

  async function ensureExactNote({ walletPriv, asset, amount, notes, onStep, selfSettle = null, waitOpts } = {}) {
    const want = BigInt(amount);
    const mine = (notes || []).filter((n) => String(n.asset).toLowerCase() === String(asset).toLowerCase());
    const exact = mine.find((n) => BigInt(n.value) === want);
    if (exact) return { note: exact, split: false };
    const ticker = poolTickerOf(asset);
    const splitFee = selfSettle || !ticker ? 0n : await gasAwareMinFee(ticker, 'transfer');
    const src = mine.filter((n) => BigInt(n.value) >= want + splitFee).sort((x, y) => (BigInt(x.value) > BigInt(y.value) ? 1 : -1))[0];
    if (!src) throw new Error(`lp-add: no single ${ticker} note covers ${want}${splitFee ? ' plus the split fee' : ''} — consolidate first`);
    onStep?.({ status: 'splitting', asset, ticker, amount: want.toString() });
    const id = identity(walletPriv);
    await transfer({ walletPriv, notes: [src], recipientPubHex: id.pubHex, amount: want, fee: splitFee, selfSettle, waitOpts });
    const { byAsset } = await balance(walletPriv);
    const fresh = (byAsset[String(asset).toLowerCase()]?.notes || []).find((n) => BigInt(n.value) === want);
    if (!fresh) throw new Error('lp-add: the split settled but the sized note is not scannable yet — retry in a moment');
    return { note: fresh, split: true };
  }

  function toLpRemoveWire(op) {
    const { share, sPok, a, aSig, b, bSig, ...rest } = op;
    const wire = JSON.parse(JSON.stringify(rest, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
    wire.reserveAPre = Number(op.reserveAPre);
    wire.reserveBPre = Number(op.reserveBPre);
    wire.sharesPre = Number(op.sharesPre);
    wire.dA = Number(op.dA);
    wire.remA = Number(op.remA);
    wire.dB = Number(op.dB);
    wire.remB = Number(op.remB);
    wire.deadline = Number(op.deadline ?? 0n);
    wire.fee = Number(op.fee ?? 0n);
    wire.share = {
      cx: share.cx, cy: share.cy, owner: share.owner, leafIndex: Number(share.leafIndex), path: share.path,
      dShares: Number(op.dShares), pokR: sPok.R, pokZv: sPok.zV, pokZr: sPok.zR, nk: share.nk,
    };
    wire.a = { cx: a.cx, cy: a.cy, owner: a.owner, sigR: aSig.R, sigZ: aSig.z };
    wire.b = { cx: b.cx, cy: b.cy, owner: b.owner, sigR: bSig.R, sigZ: bSig.z };
    return wire;
  }
  async function _lpRemoveOnce({ walletPriv, assetA, assetB, feeBps = 30, shareNote, fee = null, deadline = 0n, selfRelay = false, selfSettle = null, waitOpts } = {}) {
    if (!shareNote) throw new Error('lp-remove: need an LP-share note');
    if (!shareNote.path || shareNote.root == null) throw new Error('lp-remove: share note is missing its membership witness — rescan first');
    const id = identity(walletPriv);
    let a = assetA, b = assetB;
    if (BigInt(a) > BigInt(b)) { [a, b] = [b, a]; }
    const pid = _lp.poolId(a, b, feeBps);
    const lpAsset = _lp.lpShareId(pid);
    if (String(shareNote.asset).toLowerCase() !== String(lpAsset).toLowerCase()) {
      throw new Error('lp-remove: that share note belongs to a different pair or fee tier');
    }
    const res = await poolReserves(routePoolId(a, b, feeBps));
    if (!res) throw new Error('lp-remove: pool is not initialized');
    const sharesPre = BigInt(res.totalShares);
    const burn = BigInt(shareNote.value);
    if (burn <= 0n) throw new Error('lp-remove: share note has no value');

    const tickerA = poolTickerOf(a);
    const dAExpected = (BigInt(res.reserveA) * burn) / sharesPre;
    let f = fee == null ? await gasAwareMinFee(tickerA, 'lpremove') : BigInt(fee);
    if (f >= dAExpected) {
      throw new Error(`lp-remove: the relay fee (${f}) is not covered by this withdrawal (${dAExpected} ${tickerA}) — burn more shares, or self-settle`);
    }

    const anchor = _noteAnchor(shareNote, id);
    const keysA = deriveOutput(walletPriv, anchor, 'lpOut', 0), keysB = deriveOutput(walletPriv, anchor, 'lpOut', 1);
    const rA = keysA.blinding, rB = keysB.blinding;
    const nkA = keysA.nk, nkB = keysB.nk;
    const ownerA = pool.nkToOwner(nkA), ownerB = pool.nkToOwner(nkB);
    const op = _lp.buildRemove({
      assetA: a, assetB: b, chainBinding: chainBindingHex(), feeBps,
      reserveAPre: BigInt(res.reserveA), reserveBPre: BigInt(res.reserveB), sharesPre,
      shareNote: { owner: shareNote.owner, nk: shareNote.secret, leafIndex: Number(shareNote.leafIndex), path: shareNote.path },
      dShares: burn, rShares: BigInt(shareNote.blinding),
      aOwner: ownerA, rA, bOwner: ownerB, rB, deadline, fee: f,
    });
    op.spendRoot = shareNote.root;
    _lp.verifyRemove(op, {
      merkleRootFrom: (lf, idx, path) => String(_rootFromPath(lf, idx, path)).toLowerCase(),
      spendRoot: String(op.spendRoot).toLowerCase(),
    });

    const beHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
    const outA = { value: (op.dA - f).toString(), blinding: beHex(rA), secret: nkA, asset: a, owner: ownerA, cx: op.a.cx, cy: op.a.cy, ownerPub: id.pubHex };
    const outB = { value: op.dB.toString(), blinding: beHex(rB), secret: nkB, asset: b, owner: ownerB, cx: op.b.cx, cy: op.b.cy, ownerPub: id.pubHex };
    const leaves = [pool.leaf(a, op.a.cx, op.a.cy, ownerA), pool.leaf(b, op.b.cx, op.b.cy, ownerB)];
    const ephRand = freshEph;
    const memos = guard.sealMemosForOutputs({ outputs: [outA, outB], ephRand });
    guard.assertOutputsRecoverable({ leaves, outputs: [outA, outB], memos });
    if (f > 0n) { const u = await feeUsdFor(f, tickerA).catch(() => null); if (u != null) op.feeUsd = u; }

    const opWire = toLpRemoveWire(op);
    const r = await _dispatch({ type: 'lpremove', spec: { op: opWire, leaves, outputs: [outA, outB], ephRand }, sealedMemos: memos, selfRelay, selfSettle, walletPriv, waitOpts: _watchQueued(waitOpts, () => _removalMoved(routePoolId(a, b, feeBps), op.dA, op.dB, burn)) });
    return { ...r, burned: burn, dA: op.dA, dB: op.dB, netA: op.dA - f, fee: f, pid, lpAsset, assetA: a, assetB: b };
  }

  const CDP_POS_TOPIC0 = '0x' + _hex(keccak256(new TextEncoder().encode('CdpPositionInserted(bytes32)')));
  async function cdpPositionTree() {
    const logs = await getLogsChunked({ address: cfg.pool, topics: [CDP_POS_TOPIC0] }, Number(cfg.deployBlock || 0), await headBlock());
    const leaves = (logs || []).map((l) => l.topics[1]);
    const tree = new pool.Tree();
    for (const lf of leaves) tree.insert(lf);
    const indexOf = (leafHex) => leaves.findIndex((x) => String(x).toLowerCase() === String(leafHex).toLowerCase());
    return { tree, leaves, root: tree.root(), indexOf, pathFor: (i) => tree.rootAndPath(i) };
  }

  const _ct = makeConfidentialTransfer({ keccak256 });
  const _stealth = makeConfidentialStealth({ keccak256, secp, signSchnorr, curveOrder: SECP_N, pool, transfer: _ct });
  const _airdropLazy = Object.fromEntries(['ephPriv', 'lockBlinding', 'refundPriv', 'refundPubOf', 'sealStealthMemo', 'sealStealthSenderTail'].map((k) => [k, (...a) => _airdrop[k](...a)]));
  const _bridgeMint = makeConfidentialBridgeMint({ pool, ct: _ct, relay, fetchImpl: _fetch, relayBase: cfg.relayBase, stealth: _stealth, airdrop: _airdropLazy });
  const _bridgeBurn = makeBridgeBurnBroadcaster({ pool, bridgeMint: _bridgeMint, fetchImpl: _fetch, relayBase: cfg.relayBase });
  function bridgeBurnToPool({ prims, chainBinding, ...args } = {}) {
    return _bridgeBurn.broadcastBridgeBurn({ ...args, prims, chainBinding: chainBinding || chainBindingHex() });
  }
  function buildTransferOp({ walletPriv, notes, recipientPubHex, amount, fee = 0n, feeUsd = null }) {
    if (!notes || !notes.length) throw new Error('transfer: no input notes');
    const asset = notes[0].asset;
    if (notes.some((n) => n.asset !== asset)) throw new Error('transfer: all inputs must be one asset');
    amount = BigInt(amount); fee = BigInt(fee);
    const total = notes.reduce((s, n) => s + BigInt(n.value), 0n);
    if (amount + fee > total) throw new Error('transfer: amount + fee exceeds input value');
    const change = total - amount - fee;
    const id = identity(walletPriv);

    const isSelf = String(recipientPubHex).toLowerCase() === String(id.pubHex).toLowerCase();
    if (!isSelf) {
      throw new Error(
        'transfer: cannot send to a third party directly — a native note owner is keccak(nk ‖ dom), so the '
        + 'sender would have to know the recipient\'s spend key, and a pubkey-derived owner mints a note that '
        + 'is unspendable forever. Use the stealth lock/claim path (confidential-stealth.js) instead.',
      );
    }
    const anchor = _noteAnchor(notes[0], id);
    const recvKeys = deriveOutput(walletPriv, anchor, 'send', 0);
    const recvNk = recvKeys.nk;
    const recipientOwner = pool.nkToOwner(recvNk);
    const rRecv = recvKeys.blinding;
    const txOutputs = [{ value: amount, blinding: rRecv, owner: recipientOwner }];
    let rChange = null, changeNk = null, changeOwner = null;
    if (change > 0n) {
      const changeKeys = deriveOutput(walletPriv, anchor, 'change', 0);
      rChange = changeKeys.blinding;
      changeNk = changeKeys.nk;
      changeOwner = pool.nkToOwner(changeNk);
      txOutputs.push({ value: change, blinding: rChange, owner: changeOwner });
    }

    const t = _ct.buildTransfer({
      inputs: notes.map((n) => ({ value: BigInt(n.value), blinding: BigInt(n.blinding) })),
      outputs: txOutputs,
      fee,
      assetId: asset,
      domain: 'transfer',
    });
    if (!_ct.verifyTransfer(t)) throw new Error('transfer: self-verify failed');

    const beHex = (n) => '0x' + n.toString(16).padStart(64, '0');
    const ptHex = (P) => '0x' + _hex(P.toRawBytes(true));
    const xy = (P) => { const a = P.toAffine(); return { cx: beHex(a.x), cy: beHex(a.y) }; };
    const cb = chainBindingHex();
    const spendRoot = notes[0].root;

    const inMeta = notes.map((n, i) => {
      const c = xy(t.inC[i]);
      if (String(c.cx).toLowerCase() !== String(n.cx).toLowerCase() || String(c.cy).toLowerCase() !== String(n.cy).toLowerCase()) {
        throw new Error('transfer: recomputed input commitment ≠ scanned note (value/blinding recovery mismatch)');
      }
      const leafIndex = Number(n.leafIndex);
      if (n.root == null || !n.path || n.path.length !== 32) throw new Error(`transfer: input ${i} missing membership witness (root/path)`);
      const cx = _pad32(n.cx, `input ${i} cx`), cy = _pad32(n.cy, `input ${i} cy`);
      const owner = _pad32(n.owner, `input ${i} owner`), secret = _pad32(n.secret, `input ${i} secret`);
      const path = n.path.map((p, k) => _pad32(p, `input ${i} path[${k}]`));
      const lf = pool.leaf(asset, cx, cy, owner);
      const reRoot = _rootFromPath(lf, leafIndex, path);
      if (reRoot.toLowerCase() !== _pad32(spendRoot, 'spendRoot').toLowerCase()) {
        throw new Error(`transfer: input ${i} membership does not reconstruct spendRoot (leafIndex ${leafIndex}); note witness is stale — rescan before sending`);
      }
      return { cx, cy, owner, nk: secret, leafIndex, path, secret };
    });
    const outOwners = [recipientOwner]; if (change > 0n) outOwners.push(changeOwner);
    const outMeta = txOutputs.map((_, j) => ({ cx: xy(t.outC[j]).cx, cy: xy(t.outC[j]).cy, owner: _pad32(outOwners[j], `output ${j} owner`) }));

    const op = {
      chainBinding: _pad32(cb, 'chainBinding'), spendRoot: _pad32(spendRoot, 'spendRoot'), asset: _pad32(asset, 'asset'),
      inputs: inMeta, outputs: outMeta,
      rangeProof: '0x' + _hex(t.rangeProof), kernel: { R: ptHex(t.kernel.R), z: beHex(t.kernel.z) },
      fee: fee.toString(),
      ...(feeUsd != null ? { feeUsd } : {}),
    };
    // Kept only when the debug flag is set: localStorage.setItem('tacit-debug-op', '1').
    try { if (typeof window !== 'undefined' && window.localStorage?.getItem('tacit-debug-op') === '1') window.__lastTransferOp = JSON.parse(JSON.stringify(op)); } catch { }

    const leaves = outMeta.map((m) => pool.leaf(asset, m.cx, m.cy, m.owner));
    const outputs = [{ value: amount.toString(), blinding: beHex(rRecv), secret: recvNk, asset, owner: recipientOwner, cx: outMeta[0].cx, cy: outMeta[0].cy, ownerPub: recipientPubHex }];
    if (change > 0n) outputs.push({ value: change.toString(), blinding: beHex(rChange), secret: changeNk, asset, owner: changeOwner, cx: outMeta[1].cx, cy: outMeta[1].cy, ownerPub: id.pubHex });
    const ephRand = freshEph;
    const memos = guard.sealMemosForOutputs({ outputs, ephRand });
    guard.assertOutputsRecoverable({ leaves, outputs, memos });

    return { op, leaves, outputs, memos, ephRand, amount, change, fee, asset };
  }

  async function transfer({ walletPriv, notes, recipientPubHex, amount, fee = 0n, feeUsd = null, selfRelay = false, selfSettle = null, waitOpts } = {}) {
    if (feeUsd == null && BigInt(fee) > 0n) {
      feeUsd = await feeUsdFor(fee, poolTickerOf(notes?.[0]?.asset)).catch(() => null);
    }
    const b = buildTransferOp({ walletPriv, notes, recipientPubHex, amount, fee, feeUsd });
    return _dispatch({
      type: 'transfer', spec: { op: b.op, leaves: b.leaves, outputs: b.outputs, ephRand: b.ephRand },
      sealedMemos: b.memos, selfRelay, selfSettle, walletPriv, waitOpts,
    });
  }

  const OP_ID_TRANSFER_HEX = '0x' + _hex(new TextEncoder().encode('tacit.op.transfer')).padEnd(64, '0');
  function buildFastlaneExitOp({ walletPriv, notes, authPriv, spendRoot, bitcoinSpentRoot, fee = 0n } = {}) {
    if (!notes || !notes.length) throw new Error('fastlane: no input notes');
    const asset = notes[0].asset;
    if (notes.some((n) => String(n.asset).toLowerCase() !== String(asset).toLowerCase())) throw new Error('fastlane: all inputs must be one asset');
    if (!spendRoot || /^(0x)?0*$/.test(String(spendRoot))) throw new Error('fastlane: spendRoot (the Bitcoin pool root) is required');
    if (!bitcoinSpentRoot || /^(0x)?0*$/.test(String(bitcoinSpentRoot))) throw new Error('fastlane: a non-zero bitcoinSpentRoot is required (it is what makes the batch Bitcoin-homed)');
    fee = BigInt(fee);
    const total = notes.reduce((s, n) => s + BigInt(n.value), 0n);
    if (fee >= total) throw new Error('fastlane: fee >= input value');
    const id = identity(walletPriv);
    const cb = chainBindingHex();
    const beHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
    const hb = (h) => Uint8Array.from((String(h).replace(/^0x/, '').padStart(64, '0').match(/../g) || []).map((x) => parseInt(x, 16)));
    const lt = (a, b) => BigInt(a) < BigInt(b);

    const anchor0 = (() => {
      const n0 = notes[0], priv0 = n0.authPriv ?? authPriv;
      if (priv0 == null) throw new Error('fastlane: input 0 needs its Taproot key (authPriv)');
      const authKey0 = '0x' + _hex(secp.getPublicKey(hb(beHex(priv0)), true).subarray(1));
      return pool.nullifier(pool.btcNoteLeafBound(asset, _pad32(n0.cx, 'input 0 cx'), _pad32(n0.cy, 'input 0 cy'), authKey0, cb));
    })();
    const outKeys = deriveOutput(walletPriv, anchor0, 'exit', 0);
    const outNk = outKeys.nk;
    const outOwner = pool.nkToOwner(outNk);
    const rOut = outKeys.blinding;
    const t = _ct.buildTransfer({
      inputs: notes.map((n) => ({ value: BigInt(n.value), blinding: BigInt(n.blinding) })),
      outputs: [{ value: total - fee, blinding: rOut, owner: outOwner }],
      fee, assetId: asset, domain: 'transfer',
    });
    if (!_ct.verifyTransfer(t)) throw new Error('fastlane: transfer self-verify failed');
    const xy = (P) => { const a = P.toAffine(); return { cx: beHex(a.x), cy: beHex(a.y) }; };
    const outs = t.outC.map((P) => ({ ...xy(P), owner: outOwner }));
    const outLeaves = outs.map((o) => pool.leaf(asset, o.cx, o.cy, o.owner));

    const inputs = notes.map((n, i) => {
      const c = xy(t.inC[i]);
      if (String(c.cx).toLowerCase() !== String(n.cx).toLowerCase() || String(c.cy).toLowerCase() !== String(n.cy).toLowerCase()) {
        throw new Error(`fastlane: input ${i} opening does not match its commitment`);
      }
      const priv = n.authPriv ?? authPriv;
      if (priv == null) throw new Error(`fastlane: input ${i} needs its Taproot key (authPriv)`);
      const authKey = '0x' + _hex(secp.getPublicKey(hb(beHex(priv)), true).subarray(1));
      if (n.authKey && String(n.authKey).toLowerCase() !== authKey) throw new Error(`fastlane: input ${i} authPriv is not the note's Taproot key`);
      const lf = pool.btcNoteLeafBound(asset, c.cx, c.cy, authKey, cb);
      if (String(_rootFromPath(lf, Number(n.leafIndex), n.path)).toLowerCase() !== String(spendRoot).toLowerCase()) {
        throw new Error(`fastlane: input ${i} is not a member of the Bitcoin pool root (stale path or wrong root)`);
      }
      const nu = pool.nullifier(lf);
      const low = n.low || {};
      const lowLeaf = pool.imtLeaf(low.value, low.next);
      const nonMember = String(_rootFromPath(lowLeaf, Number(low.index), low.path || [])).toLowerCase() === String(bitcoinSpentRoot).toLowerCase()
        && lt(low.value, nu) && (BigInt(low.next) === 0n || lt(nu, low.next));
      if (!nonMember) throw new Error(`fastlane: input ${i} non-membership witness does not prove it unspent on Bitcoin`);
      const msg = pool.btcNoteSpendMsg(cb, OP_ID_TRANSFER_HEX, lf, nu, outLeaves, fee, 0n);
      const sig = '0x' + _hex(signSchnorr(hb(msg), hb(beHex(priv))));
      return { cx: c.cx, cy: c.cy, owner: authKey, leafIndex: Number(n.leafIndex), path: n.path,
        low: { value: low.value, next: low.next, index: Number(low.index), path: low.path }, sig };
    });

    const op = {
      chainBinding: cb, spendRoot, bitcoinSpentRoot,
      transfer: {
        asset, inputs, outputs: outs,
        rangeProof: '0x' + _hex(t.rangeProof), fee: fee.toString(),
        kernel: { R: '0x' + _hex(t.kernel.R.toRawBytes(true)), z: beHex(t.kernel.z) },
      },
    };
    const outputs = [{ value: (total - fee).toString(), blinding: beHex(rOut), secret: outNk, asset, owner: outOwner, cx: outs[0].cx, cy: outs[0].cy, ownerPub: id.pubHex }];
    const memos = guard.sealMemosForOutputs({ outputs, ephRand: freshEph });
    guard.assertOutputsRecoverable({ leaves: outLeaves, outputs, memos });
    return { op, leaves: outLeaves, outputs, memos, fee, amount: total - fee, asset };
  }

  // `built`: an op buildFastlaneExitOp made for an earlier try. The same op is the same job to the API (it dedupes a submit by the op), so a
  // try that ran out of patience picks up the job it left in the queue instead of queuing a second.
  async function fastlaneExit({ selfRelay = true, selfSettle = null, waitOpts, built = null, ...args } = {}) {
    const b = built || buildFastlaneExitOp(args);
    return _dispatch({ type: 'fastlane', spec: { op: b.op, leaves: b.leaves, outputs: b.outputs, ephRand: freshEph }, sealedMemos: b.memos, selfRelay, selfSettle, walletPriv: args.walletPriv, waitOpts });
  }

  const _airdrop = makeConfidentialAirdrop({ stealth: _stealth, secp, sha256, keccak256, curveOrder: SECP_N, pool, transfer: _ct });
  const _lockScan = makeConfidentialLockScan({ pool });
  const _bytesHex = (b) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const _scalarHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');

  async function stealthSend({ walletPriv, recipientPubHex, notes, amount, deadline, selfRelay = false, selfSettle = null, waitOpts, onBuilt } = {}) {
    if (!notes || !notes.length) throw new Error('stealthSend: no input notes');
    const asset = notes[0].asset;
    if (notes.some((n) => n.asset !== asset)) throw new Error('stealthSend: all inputs must be one asset');
    amount = BigInt(amount);
    if (amount <= 0n) throw new Error('stealthSend: amount must be positive');
    const id = identity(walletPriv);
    if (String(recipientPubHex).toLowerCase() === String(id.pubHex).toLowerCase()) {
      throw new Error('stealthSend: recipient is your own address — use transfer() (a plain self-send) instead, it needs no proof round trip and no claim step');
    }
    const { note } = await ensureExactNote({ walletPriv, asset, amount, notes, selfSettle, waitOpts });
    const { op, memo, built } = _stealthBuild({ id, recipientPubHex, note, asset, amount, deadline });
    await onBuilt?.(built);

    const r = await _dispatch({ type: 'stealthlock', spec: { op, lockMemos: [memo] }, sealedMemos: [memo], selfRelay, selfSettle, walletPriv, waitOpts });
    const memoCheck = await checkEmittedLockMemos({ txHash: r && r.txHash, lockLeaves: [op.lockLeaf], memos: [memo] });
    return { ...r, ...built, ...(memoCheck ? { memoCheck } : {}) };
  }
  async function stealthSendAhead({ walletPriv, recipientPubHex, note, amount, deadline, waitOpts } = {}) {
    amount = BigInt(amount);
    if (!note || BigInt(note.value) !== amount) throw new Error('stealthSendAhead: a note of exactly the amount is required');
    const id = identity(walletPriv);
    if (String(recipientPubHex).toLowerCase() === String(id.pubHex).toLowerCase()) throw new Error('stealthSend: recipient is your own address');
    const { op, memo, built } = _stealthBuild({ id, recipientPubHex, note, asset: note.asset, amount, deadline });
    const proven = await relay.prove({ type: 'stealthlock', op, lockMemos: [memo], memos: [memo], ahead: true }, { ...waitOpts, viaRelay: true });
    if (!proven || !proven.publicValues) throw new Error(proven && proven.error || 'stealthSendAhead: no proof');
    return { note, amount, recipientPubHex, built, memo, lockLeaf: op.lockLeaf, proven };
  }
  async function stealthSendAheadSend(a, { waitOpts } = {}) {
    const posted = await _postMade({ type: 'stealthlock', publicValues: a.proven.publicValues, proof: a.proven.proof, memos: [a.memo] });
    let st = posted.status === 'settled' ? { ...posted } : await relay.waitForSettle(posted.jobId, waitOpts);
    if (!st.txHash && st.status === 'settled') { try { const rs = await relay.status(posted.jobId); if (rs && rs.txHash) st = { ...st, txHash: rs.txHash }; } catch { } }
    const memoCheck = await checkEmittedLockMemos({ txHash: st && st.txHash, lockLeaves: [a.lockLeaf], memos: [a.memo] });
    return { ...st, ...a.built, ...(memoCheck ? { memoCheck } : {}) };
  }
  function _stealthBuild({ id, recipientPubHex, note, asset, amount, deadline }) {
    const deadlineB = deadline != null ? BigInt(deadline) : coarseDeadline(90 * 24 * 3600, 3600);
    if (deadlineB <= 0n) throw new Error('stealthSend: deadline required');

    const ephemeralPriv = randomScalar();
    const { ownerPub } = _stealth.oneTimeAddress({ recipientSpendPub: recipientPubHex, ephemeralPriv });
    const lBlinding = _scalarHex(randomScalar());
    const refundPriv = randomScalar();
    const refundPub = _bytesHex(secp.ProjectivePoint.BASE.multiply(refundPriv).toRawBytes(true).slice(1));

    const op = _stealth.buildStealthLock({
      chainBinding: chainBindingHex(), asset, locker: note.owner, refundPub, ownerPub, amount,
      deadline: deadlineB, spendRoot: note.root, nNote: note, lBlinding,
    });
    const recipientMemo = _airdrop.sealStealthMemo({ recipientSpendPub: recipientPubHex, ephemeralPriv, asset, amount, lBlinding, deadline: deadlineB, refundPub });
    const refundPrivHex = _scalarHex(refundPriv);
    const ephemeralPub = _bytesHex(secp.ProjectivePoint.BASE.multiply(ephemeralPriv).toRawBytes(true));
    const senderTail = _airdrop.sealStealthSenderTail({
      senderPriv: _bytesHex(id.priv), ephemeralPub,
      asset, amount, lBlinding, deadline: deadlineB, refundPriv: refundPrivHex, ownerPub, recipientPub: recipientPubHex,
    });
    const memo = recipientMemo + senderTail.replace(/^0x/, '');
    const built = { lockLeaf: op.lockLeaf, asset, amount: amount.toString(), deadline: deadlineB.toString(), refundPriv: refundPrivHex, refundPub, recipientPubHex, memo, lCx: op.lCx, lCy: op.lCy, ownerPub, lBlinding };
    return { op, memo, built };
  }

  async function checkEmittedLockMemos({ txHash, lockLeaves, memos }) {
    if (!txHash) return { ok: null, mismatched: [], reason: 'no settle tx hash — the lock memo was never checked' };
    let input = null;
    try { const t = await ownRpc('eth_getTransactionByHash', [txHash]); input = t && t.input; } catch { }   // (the key's own relayed settle: the gateway, never the shared reader)
    if (!input) return { ok: null, mismatched: [], reason: 'settle calldata unavailable — the lock memo was not checked' };
    const decoded = _lockScan.decodeSettleCalls(input);
    const norm = (m) => '0x' + String(m ?? '').replace(/^0x/, '').toLowerCase();
    const want = lockLeaves.map((lf) => String(lf).toLowerCase());
    for (const call of (decoded && decoded.calls) || []) {
      let fields;
      try { fields = _lockScan.decodePublicValuesLockFields(call.publicValues); } catch { continue; }
      const got = (fields.lockLeaves || []).map((lf) => String(lf).toLowerCase());
      if (got.length !== want.length || got.some((lf, i) => lf !== want[i])) continue;
      if (call.memos.length !== fields.leavesCount + fields.lockLeaves.length) continue;
      const tail = call.memos.slice(fields.leavesCount);
      const mismatched = [], moved = [];
      memos.forEach((m, i) => {
        if (norm(tail[i]) === norm(m)) return;
        // The memo is in this settle, only not where the pool pairs it for the lock (a batch whose ops went in an order that pairs wrong). The lock scan offers the settle's other
        // stealth-sized memos for a lock, so the recipient and the sender still find it: that is not a lock the recipient may miss.
        if (call.memos.some((x) => norm(x) === norm(m))) { moved.push(i); return; }
        mismatched.push({ index: i, lockLeaf: lockLeaves[i], expected: norm(m), emitted: tail[i] == null ? null : norm(tail[i]) });
      });
      if (mismatched.length && typeof saveMismatchedMemos === 'function') {
        try { await saveMismatchedMemos({ txHash, leaves: lockLeaves, memos, memoCheck: { ok: false, mismatched } }); } catch { }
      }
      return { ok: mismatched.length === 0, mismatched, ...(moved.length ? { moved } : {}) };
    }
    return { ok: null, mismatched: [], reason: 'this settle carries no matching lock-leaf set — the lock memo was not checked' };
  }

  const LOCK_COUNT_SLOT = '0x54';
  const LOCK_ROOT_SLOT = '0x55';
  const _txInputs = new Map();
  // The lock transactions' inputs are kept across visits: a transaction does not change, and a returning page read all of them again from the nodes (about 420 requests on every
  // load, 2026-11-26). They are held only as what the nodes said, with a digest that tells a copy cut short or damaged in storage from a whole one (which is then read from the
  // nodes again and replaced), and the lock scan below still checks the set it builds against the lock tree's count and root on chain.
  const _inputsKey = () => `lockinputs|${cfg.chainId}|${String(cfg.pool).toLowerCase()}`;
  const _digestOf = (items) => _shaHex(items.map(([h, i]) => `${h}:${i}`).join(','));
  let _inputsLoaded = null, _inputsSavedAt = 0, _inputsSavedN = 0;
  function _loadTxInputs() {
    return _inputsLoaded ||= (async () => {
      if (!_kept) return;
      try {
        const rec = await _kept.get(_inputsKey());
        if (rec && rec.v === 1 && Array.isArray(rec.items) && rec.d === await _digestOf(rec.items)) {
          for (const it of rec.items) {
            const h = Array.isArray(it) ? it[0] : null, i = Array.isArray(it) ? it[1] : null;
            if (typeof h === 'string' && /^0x[0-9a-f]{64}$/.test(h) && typeof i === 'string' && /^0x[0-9a-f]*$/i.test(i) && !_txInputs.has(h)) _txInputs.set(h, i);
          }
        }
      } catch { /* read from the nodes, as before */ }
      _inputsSavedN = _txInputs.size;
    })();
  }
  function _keepTxInputs() {
    if (!_kept || _txInputs.size <= _inputsSavedN || Date.now() - _inputsSavedAt < 20000) return;
    _inputsSavedAt = Date.now(); _inputsSavedN = _txInputs.size;
    Promise.resolve().then(async () => { const items = [..._txInputs]; return _kept.put(_inputsKey(), { v: 1, d: await _digestOf(items), items }); }).catch(() => {});
  }
  let _lockSetAt = null;
  async function scanLockSet(opts = {}) {
    const requested = opts && opts.toBlock;
    const head = requested == null || requested === 'latest'
      ? await headBlock()
      : (typeof requested === 'number' ? requested : parseInt(String(requested), 16));
    const shared = !(opts && opts.events) && Object.keys(opts || {}).every((k) => k === 'toBlock');
    if (shared && _lockSetAt && _lockSetAt.head === head) return _lockSetAt.p;
    const p = _readLockSet(opts, head);
    if (shared) { _lockSetAt = { head, p }; p.catch(() => { if (_lockSetAt && _lockSetAt.p === p) _lockSetAt = null; }); }
    return p;
  }
  // How the lock scan reads a lock's transaction: from the input where that says what ran (sent to the pool, or a relayer batch whose every call ran; only those
  // inputs are kept), else from its trace.
  let _tracer = null;
  const _trace = cfg.trace || (Number(cfg.chainId) === 1 ? async (txHash) => {
    _tracer ||= (await import('./fastbridge-evm.js')).makeTxTracer({ pool: cfg.pool });
    return _tracer(txHash);
  } : null);
  const _lockTxElsewhere = new Map();
  async function lockReaders(events) {
    await Promise.all([_loadTxInputs(), _seeding]);
    const take = async (h, tx) => {
      if (!tx || !tx.input) return null;
      let straight;
      try { straight = await _lockScan.readsStraight(tx.input, tx.to, () => rpc('eth_getTransactionReceipt', [h]), _topic('Relayed(address,address,uint256,uint256)'), { pool: cfg.pool }); }
      catch { return { input: tx.input, to: tx.to ?? null, straight: false }; }   // (a receipt that could not be read is asked for again at the next look)
      if (straight) { _txInputs.set(h, tx.input); return { input: tx.input }; }
      const kept = { input: tx.input, to: tx.to ?? null, straight: false };
      _lockTxElsewhere.set(h, kept);
      return kept;
    };
    // the lock transactions not held yet (from the snapshot, or an earlier scan) are read together first, so the scan finds them all here
    const need = [...new Set((events || []).filter((e) => e && e.type === 'LockLeavesInserted' && e.txHash).map((e) => String(e.txHash).toLowerCase()))].filter((h) => !_txInputs.has(h) && !_lockTxElsewhere.has(h));
    if (need.length > 1) {
      try {
        const read = [...(await readTxs(need))];
        let k = 0;
        await Promise.all(Array.from({ length: Math.min(6, read.length) }, async () => { while (k < read.length) { const [h, t] = read[k++]; await take(h, t); } }));
      } catch { /* the scan reads them one by one */ }
    }
    const getTx = async (txHash) => {
      const k = String(txHash).toLowerCase();
      if (_txInputs.has(k)) return { input: _txInputs.get(k) };
      if (_lockTxElsewhere.has(k)) return _lockTxElsewhere.get(k);
      return take(k, await rpc('eth_getTransactionByHash', [txHash]));
    };
    return { getTx, trace: _trace, poolAddress: cfg.pool };
  }
  async function _readLockSet(opts, head) {
    await _loadTxInputs();
    const events = (opts && opts.events) || await fetchEvents({ ...opts, toBlock: head });
    const reads = await lockReaders(events);
    const getLockState = async () => {
      const tag = '0x' + head.toString(16);
      const [count, root] = await Promise.all([
        rpc('eth_getStorageAt', [cfg.pool, LOCK_COUNT_SLOT, tag]),
        rpc('eth_getStorageAt', [cfg.pool, LOCK_ROOT_SLOT, tag]),
      ]);
      return { count, root };
    };
    const set = await _lockScan.scanLockLeaves({ events, ...reads, getLockState, strict: true });
    _keepTxInputs();
    return set;
  }

  async function scanStealthLocks({ walletPriv, opts } = {}) {
    const set = await scanLockSet(opts);
    const mine = await _flagSpentLocks(await _openReceivedLocks(walletPriv, set));
    return {
      mine,
      lockSetRoot: set.lockSetRoot,
      verified: set.verified ?? null,
      locksWithoutMemo: set.lockMemos.filter((m) => !m).length,
      ...(set.unverifiedReason ? { unverifiedReason: set.unverifiedReason } : {}),
    };
  }
  const _lockMemosAt = (set, i) => {
    const c = set.lockMemoCandidates && set.lockMemoCandidates[i];
    return (c && c.length ? c : [set.lockMemos[i]]).filter(Boolean);
  };
  // A key's locks among the pool's, each memo opened at most once while the key is open: almost all of them are another's, and that does not change, but every look (one a minute while the page is
  // in view, for what was sent to the key and again for what it sent) tried them all. What is kept is which are not the key's, by leaf and memo; forget, above, drops it with the key. They are
  // opened in slices, so the page draws and answers meanwhile. From one visit to the next a record like the notes' checkpoint is kept: how many locks were tried, a digest of those and their
  // memos, and which to open again (the key's own, and any that could not be tried); with other locks or other memos below that count, every one is tried again.
  const _notMine = new Map();
  const _lockCkKey = (wk) => `tacit-lock-ck-v1:${network || activeNetwork()}:${_hex(sha256(_enc.encode('tacit-lock-ck-v1:' + wk))).slice(0, 32)}`;
  const _locksDigest = (set, upTo) => { let s = ''; for (let i = 0; i < upTo; i++) s += `${lc(set.lockLeaves[i])}|${_lockMemosAt(set, i).join(',')};`; return _shaHex(s); };
  async function _triedLocks(wk, set) {
    const tried = new Set();
    try {
      const o = JSON.parse(localStorage.getItem(_lockCkKey(wk)) || 'null');
      if (o && o.v === 1 && Number.isInteger(o.upTo) && o.upTo <= set.lockLeaves.length && Array.isArray(o.again) && o.digest === await _locksDigest(set, o.upTo)) {
        const again = new Set(o.again);
        for (let i = 0; i < o.upTo; i++) if (!again.has(i)) for (const m of _lockMemosAt(set, i)) tried.add(`${lc(set.lockLeaves[i])}|${m}`);
      }
    } catch { /* no record: every one is tried */ }
    return tried;
  }
  async function _keepTriedLocks(wk, set, again) {
    try { const upTo = set.lockLeaves.length; localStorage.setItem(_lockCkKey(wk), JSON.stringify({ v: 1, upTo, digest: await _locksDigest(set, upTo), again })); } catch { /* the next visit tries them */ }
  }
  // memo → its shared point with the key (33 bytes), for the memos the module reads: most of what trying one costs. Any other is worked out as the memo is opened.
  async function _sharedPoints(priv, memos) {
    const points = new Map(), fast = memos.length ? await _fastScan() : null, key = BigInt(_bytesHex(priv));
    let t0 = Date.now();
    for (let at = 0; fast && at < memos.length; at += 64) {
      if (Date.now() - t0 > 12) { await _handBack(); t0 = Date.now(); }
      const part = memos.slice(at, at + 64), got = fast.shared(key, part.map((m) => Uint8Array.from(m.slice(2, 68).match(/../g) || [], (x) => parseInt(x, 16))));
      if (!got) break;
      got.forEach((p, i) => { if (p) points.set(part[i], p); });
    }
    return points;
  }
  async function _openLocks(side, walletPriv, set, open) {
    const me = identity(walletPriv), wk = `${side}|${lc(me.pubHex)}`, tried = await (_notMine.get(wk) || _notMine.set(wk, _triedLocks(wk, set)).get(wk)), out = [], again = [];
    const points = await _sharedPoints(me.priv, set.lockLeaves.flatMap((leaf, i) => _lockMemosAt(set, i).filter((m) => !tried.has(`${lc(leaf)}|${m}`))));
    let t0 = Date.now(), fresh = false;
    for (let i = 0; i < set.lockLeaves.length; i++) {
      const leaf = set.lockLeaves[i];
      for (const m of _lockMemosAt(set, i)) {
        const at = `${lc(leaf)}|${m}`;
        if (tried.has(at)) continue;
        if (Date.now() - t0 > 12) { await _handBack(); t0 = Date.now(); }
        try {
          const o = open(leaf, m, points.get(m));
          if (!o) { tried.add(at); fresh = true; continue; }
          out.push({ ...o, leaf, lIndex: i, lPath: set.tree.rootAndPath(i).path });
          again.push(i);
          break;
        } catch { again.push(i); }
      }
    }
    if (fresh) _keepTriedLocks(wk, set, again);
    return out;
  }
  function _openReceivedLocks(walletPriv, set) {
    const recipientSpendPriv = _bytesHex(identity(walletPriv).priv);
    return _openLocks('in', walletPriv, set, (leaf, memoHex, point) => {
      const m = _airdrop.openStealthMemo({ recipientSpendPriv, leaf, memoHex, point });
      return m && { ...m, oneTimePriv: _stealth.recoverOneTimeKey({ recipientSpendPriv, ephemeralPub: m.ephemeralPub, point }).oneTimePriv };
    });
  }
  // the same locks with whether each was spent, a few asked at a time; null where that could not be read
  async function _flagSpentLocks(locks) {
    const out = new Array(locks.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, locks.length) }, async () => {
      while (next < locks.length) {
        const i = next++;
        let spent = null;
        try { spent = await _mappingFlag(LOCK_SPENT_SLOT, pool.nullifier(locks[i].leaf)); } catch { }
        out[i] = { ...locks[i], spent };
      }
    }));
    return out;
  }

  async function scanSentLocks({ walletPriv, opts } = {}) {
    const set = await scanLockSet(opts);
    return { sent: await _openSentLocks(walletPriv, set), lockSetRoot: set.lockSetRoot };
  }
  const LOCK_SPENT_SLOT = 119n;
  async function _mappingFlag(slot, key) {
    const k = _hex(keccak256(Uint8Array.from([..._b32b(key), ..._b32b('0x' + slot.toString(16))])));
    const v = await ownRpc('eth_getStorageAt', [cfg.pool, '0x' + k, 'latest']);
    if (!v) throw new Error('the node gave no value for a storage read');
    return BigInt(v) !== 0n;
  }
  async function _openSentLocks(walletPriv, set) {
    const senderPriv = _bytesHex(identity(walletPriv).priv), R = recovery();
    return _flagSpentLocks(await _openLocks('out', walletPriv, set, (leaf, m, point) => R.openSentLocks({ senderPriv, lockLeaves: [leaf], lockMemos: [m], points: [point] })[0]));
  }

  async function stealthClaim({ walletPriv, lockRecord, lockSetRoot, fee = 0n, selfRelay = false, selfSettle = null, waitOpts } = {}) {
    const id = identity(walletPriv);
    const net = BigInt(lockRecord.amount) - BigInt(fee);
    if (net <= 0n) throw new Error('stealthClaim: fee exceeds the locked amount');
    const claimKeys = deriveOutput(walletPriv, pool.nullifier(_lockLeafOf(lockRecord)), 'claim', 0);
    const mBlinding = claimKeys.blinding;
    const claimNk = claimKeys.nk;
    const claimOwner = pool.nkToOwner(claimNk);
    const claim = _stealth.buildStealthClaim({
      chainBinding: chainBindingHex(), asset: lockRecord.asset, lCx: lockRecord.lCx, lCy: lockRecord.lCy,
      ownerPub: lockRecord.ownerPub, amount: lockRecord.amount, deadline: lockRecord.deadline,
      locker: lockRecord.refundPub, lBlinding: lockRecord.lBlinding, lockSetRoot,
      lIndex: lockRecord.lIndex, lPath: lockRecord.lPath, oneTimePriv: lockRecord.oneTimePriv,
      mOwner: claimOwner, fee, mBlinding,
    });
    const mLeaf = pool.leaf(lockRecord.asset, claim.mCx, claim.mCy, claimOwner);
    const output = { value: net.toString(), blinding: _scalarHex(mBlinding), secret: claimNk, asset: lockRecord.asset, owner: claimOwner, cx: claim.mCx, cy: claim.mCy, ownerPub: id.pubHex };
    const ephRand = freshEph;
    const memos = guard.sealMemosForOutputs({ outputs: [output], ephRand });
    guard.assertOutputsRecoverable({ leaves: [mLeaf], outputs: [output], memos });
    const op = { ...claim, mRange: _bytesHex(claim.mRange) };
    const r = await _dispatch({ type: 'stealthclaim', spec: { op, leaves: [mLeaf], outputs: [output], ephRand }, sealedMemos: memos, selfRelay, selfSettle, walletPriv, waitOpts });
    return { ...r, net, asset: lockRecord.asset };
  }

  async function stealthRefund({ walletPriv, lockRecord, refundPriv, lockSetRoot, fee = 0n, selfRelay = false, selfSettle = null, waitOpts } = {}) {
    const id = identity(walletPriv);
    const net = BigInt(lockRecord.amount) - BigInt(fee);
    if (net <= 0n) throw new Error('stealthRefund: fee exceeds the locked amount');
    const refundKeys = deriveOutput(walletPriv, pool.nullifier(_lockLeafOf(lockRecord)), 'refund', 0);
    const oBlinding = refundKeys.blinding;
    const refundNk = refundKeys.nk;
    const refundOwner = pool.nkToOwner(refundNk);
    const refund = _stealth.buildStealthRefund({
      chainBinding: chainBindingHex(), asset: lockRecord.asset, lCx: lockRecord.lCx, lCy: lockRecord.lCy,
      ownerPub: lockRecord.ownerPub, amount: lockRecord.amount, deadline: lockRecord.deadline,
      locker: lockRecord.refundPub, lockerPriv: refundPriv, refundOwner, lockSetRoot,
      lIndex: lockRecord.lIndex, lPath: lockRecord.lPath, lBlinding: lockRecord.lBlinding, fee, oBlinding,
    });
    const oLeaf = pool.leaf(lockRecord.asset, refund.oCx, refund.oCy, refundOwner);
    const output = { value: net.toString(), blinding: _scalarHex(oBlinding), secret: refundNk, asset: lockRecord.asset, owner: refundOwner, cx: refund.oCx, cy: refund.oCy, ownerPub: id.pubHex };
    const ephRand = freshEph;
    const memos = guard.sealMemosForOutputs({ outputs: [output], ephRand });
    guard.assertOutputsRecoverable({ leaves: [oLeaf], outputs: [output], memos });
    const op = { ...refund, oRange: _bytesHex(refund.oRange) };
    const r = await _dispatch({ type: 'stealthrefund', spec: { op, leaves: [oLeaf], outputs: [output], ephRand }, sealedMemos: memos, selfRelay, selfSettle, walletPriv, waitOpts });
    return { ...r, net, asset: lockRecord.asset };
  }

  // the lock set read last is let go, so the next look reads it afresh (a swap that waits longer than it should on a lock: dapp/fastbridge-evm.js forget)
  function forgetLockSet() { _lockSetAt = null; }
  async function stealthLockPosition({ lockLeaf, opts } = {}) {
    const { tree, lockLeaves, lockSetRoot } = await scanLockSet(opts);
    const lIndex = lockLeaves.findIndex((l) => String(l).toLowerCase() === String(lockLeaf).toLowerCase());
    if (lIndex < 0) return null;
    const { path } = tree.rootAndPath(lIndex);
    return { lIndex, lPath: path, lockSetRoot };
  }

  async function crossOut({ walletPriv, notes, amount, destOwner, destBlinding, destChain = 1, fee = 0n, selfRelay = false, selfSettle = null, waitOpts } = {}) {
    if (!notes || !notes.length) throw new Error('crossOut: no input notes');
    const id = identity(walletPriv);
    const asset = notes[0].asset;
    if (notes.some((n) => n.asset !== asset)) throw new Error('crossOut: all inputs must be one asset');
    const total = notes.reduce((s, n) => s + BigInt(n.value), 0n);
    fee = BigInt(fee);
    amount = amount != null ? BigInt(amount) : total - fee;
    if (amount + fee !== total) throw new Error('crossOut: Σnotes must equal amount+fee (no ETH change in a bridge_burn)');
    if (destChain === 1) {
      const k = String(destOwner || '').replace(/^0x/, '');
      if (!/^[0-9a-fA-F]{64}$/.test(k) || /^0{64}$/.test(k)) {
        throw new Error('crossOut: a Bitcoin destination needs destOwner = the recipient x-only Taproot key (32 non-zero bytes); an owner label would mint an unspendable note');
      }
    }
    if (destOwner == null || /^(0x)?0*$/.test(String(destOwner))) throw new Error('crossOut: destOwner (the destination note owner) is required');
    const owner = destOwner;
    const rDest = destBlinding != null ? BigInt(destBlinding) : (() => {
      const privBytes = walletPriv instanceof Uint8Array
        ? walletPriv
        : Uint8Array.from((String(walletPriv).replace(/^0x/, '').match(/../g) || []).map((h) => parseInt(h, 16)));
      const domain = new TextEncoder().encode('tacit-crossout-blinding-v1');
      const nullifierBytes = Uint8Array.from((String(notes[0].nullifier).replace(/^0x/, '').match(/../g) || []).map((h) => parseInt(h, 16)));
      const msg = new Uint8Array(domain.length + nullifierBytes.length);
      msg.set(domain); msg.set(nullifierBytes, domain.length);
      const raw = hmac(sha256, privBytes, msg);
      let b = 0n; for (const x of raw) b = (b << 8n) | BigInt(x);
      b %= SECP_N;
      return b === 0n ? 1n : b;
    })();
    const t = _ct.buildBridgeBurn({
      inputs: notes.map((n) => ({ value: BigInt(n.value), blinding: BigInt(n.blinding) })),
      outputs: [{ value: amount, blinding: rDest, owner }],
      assetId: asset, destChain, bindNullifier: notes[0].nullifier, fee,
    });
    const beHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
    const ptHex = (P) => '0x' + _hex(P.toRawBytes(true));
    const xy = (P) => { const a = P.toAffine(); return { cx: beHex(a.x), cy: beHex(a.y) }; };
    const ZERO32_NK = '0x' + '00'.repeat(32);
    const inMeta = notes.map((n, i) => { const c = xy(t.inC[i]); const isBearer = String(n.owner || '').replace(/^0x/, '').toLowerCase() === '0'.repeat(64); return { cx: c.cx, cy: c.cy, owner: n.owner || id.owner, nk: isBearer ? ZERO32_NK : n.secret, leafIndex: Number(n.leafIndex), path: n.path, secret: n.secret }; });
    const op = {
      chainBinding: chainBindingHex(), spendRoot: notes[0].root, asset,
      destChain,
      inputs: inMeta,
      outputs: t.crossOuts.map((c) => ({ cx: c.cx, cy: c.cy, owner: c.owner })),
      crossOuts: t.crossOuts,
      rangeProof: '0x' + _hex(t.rangeProof), kernel: { R: ptHex(t.kernel.R), z: beHex(t.kernel.z) },
      fee: fee.toString(),
    };
    const r = await _dispatch({ type: 'bridgeburn', spec: { op, leaves: [], outputs: null, ephRand: null }, sealedMemos: [], selfRelay, selfSettle, walletPriv, waitOpts });
    let ethBlock = null;
    let claimIdVerified = false;
    let claimIdNote = 'not checked (no settle tx hash)';
    if (r.txHash) {
      try {
        const receipt = await ownRpc('eth_getTransactionReceipt', [r.txHash]);
        const blockNumber = receipt?.blockNumber ? Number(BigInt(receipt.blockNumber)) : null;
        const real = (receipt?.logs || [])
          .filter((l) => !cfg.pool || String(l.address || '').toLowerCase() === String(cfg.pool).toLowerCase())
          .map((l) => evmLog.decodeLog(l))
          .filter((e) => e && e.type === 'CrossOutRecorded');
        let matchedAll = t.crossOuts.length > 0;
        for (const co of t.crossOuts) {
          const match = real.find((e) => String(e.destCommitment).toLowerCase() === String(co.destCommitment).toLowerCase());
          if (!match) { matchedAll = false; continue; }
          if (String(match.claimId).toLowerCase() !== String(co.claimId).toLowerCase()) co.claimId = match.claimId;
        }
        claimIdVerified = matchedAll;
        claimIdNote = matchedAll ? 'corroborated against CrossOutRecorded' : 'no matching CrossOutRecorded event for every destCommitment';
        if (matchedAll) ethBlock = blockNumber;
      } catch (e) {
        claimIdNote = `verification failed: ${String(e && e.message || e).slice(0, 120)}`;
      }
    }
    return { ...r, crossOuts: t.crossOuts, destOwner: owner, destBlinding: beHex(rDest), amount: amount.toString(), asset, ethBlock, claimIdVerified, claimIdNote };
  }

  async function payInvoice({ payerPriv, invoice, gasLimit = 220000n, broadcast = true } = {}) {
    if (!verifyConfidentialInvoice(invoice, { pool, assetByTicker, chainBinding: chainBindingHex() })) {
      throw new Error('invoice failed verification (malformed / not claimable)');
    }
    const acct = account(payerPriv);
    const amount = BigInt(invoice.amount);
    const native = String(invoice.underlying).toLowerCase() === '0x0000000000000000000000000000000000000000';
    let to, value, calldata;
    if (native) {
      to = cfg.pool; value = amount;
      calldata = '0x' + _selector('wrap(bytes32,uint256,bytes32)') + _word(invoice.assetId) + _word(amount) + _word(invoice.commit);
    } else {
      if (!cfg.router) throw new Error('ERC20 invoice payment needs the ConfidentialRouter (not deployed)');
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
      const meta = assetByTicker[invoice.ticker] || { ticker: invoice.ticker };
      if (wrapPermitType(meta) !== 'eip2612') throw new Error(`An invoice in ${meta.ticker} cannot be paid from here: the token takes no signed permit. Nothing was sent.`);
      const permitNonce = await _erc2612Nonce(invoice.underlying, acct.address);
      const sig = _router.signErc2612({ token: invoice.underlying, name: meta.permitName || meta.ticker, version: meta.permitVersion || '1', owner: acct.address, value: amount, nonce: permitNonce, deadline, priv: acct.priv, spender: cfg.router });
      to = cfg.router; value = 0n;
      calldata = _router.wrapWithPermitCalldata({ token: invoice.underlying, amount, commit: invoice.commit, deadline, v: sig.v, r: sig.r, s: sig.s });
    }
    // read first: a payment the contract would refuse is not sent
    if (broadcast) {
      try { await rpc('eth_call', [{ from: acct.address, to, value: '0x' + BigInt(value).toString(16), data: calldata }, 'latest']); }
      catch (e) { throw new Error(`This payment would not go through, so nothing was sent: ${String((e && e.message) || e).slice(0, 160)}`); }
    }
    const nonce = BigInt(await rpc('eth_getTransactionCount', [acct.address, 'pending']));
    const tip = await _priorityTip();
    const base = BigInt(await rpc('eth_gasPrice', []) || '0x3b9aca00');
    const tx = { chainId: BigInt(cfg.chainId), nonce, maxPriorityFeePerGas: tip, maxFeePerGas: base * 2n + tip, gasLimit: BigInt(gasLimit), to, value: BigInt(value), data: calldata };
    const signed = evmTx.signEip1559(tx, acct.priv);
    const txHash = broadcast ? await rpc('eth_sendRawTransaction', [signed.raw]) : null;
    return { from: acct.address, to, amount: amount.toString(), commit: invoice.commit, signedRaw: signed.raw, txHash };
  }

  const _route = makeConfidentialRoute({ keccak256, pool, kernelSign: (a) => _ct.kernelSign(a), rangeProve: (...a) => _ct.rangeProve(...a) });
  async function poolReserves(poolIdHex, block = 'latest') {
    const data = '0x' + _selector('pools(bytes32)') + _word(poolIdHex);
    const res = block === 'latest' ? await ethCall(cfg.pool, data) : await rpc('eth_call', [{ to: String(cfg.pool).toLowerCase(), data }, block]);
    const hex = String(res || '').replace(/^0x/, '');
    if (hex.length < 64 * 7) return null;
    const word = (i) => hex.slice(i * 64, i * 64 + 64);
    const init = BigInt('0x' + word(0)) !== 0n;
    if (!init) return null;
    return {
      init, assetA: '0x' + word(1), assetB: '0x' + word(2),
      reserveA: BigInt('0x' + word(3)), reserveB: BigInt('0x' + word(4)),
      feeBps: Number(BigInt('0x' + word(5))), totalShares: BigInt('0x' + word(6)),
    };
  }
  const _isqrt = (n) => { if (n < 2n) return n; let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
  async function poolFeeApr(poolIdHex, days = 7) {
    try {
      const head = BigInt(await rpc('eth_blockNumber', []));
      const [now, then] = await Promise.all([poolReserves(poolIdHex), poolReserves(poolIdHex, '0x' + (head - BigInt(days) * 7200n).toString(16))]);
      if (!now || !then || !(now.totalShares > 0n) || !(then.totalShares > 0n)) return null;
      const k1 = _isqrt(now.reserveA * now.reserveB), k0 = _isqrt(then.reserveA * then.reserveB);
      if (!(k0 > 0n)) return null;
      const grown = Number((k1 * then.totalShares * 10n ** 12n) / (k0 * now.totalShares)) / 1e12 - 1;
      return Math.max(0, grown) * 365 / days;
    } catch { return null; }
  }
  async function poolCurrentRoot() {
    const res = await ethCall(cfg.pool, '0x' + _selector('currentRoot()'));
    const hex = String(res || '').replace(/^0x/, '');
    if (hex.length < 64) throw new Error('pool currentRoot() unavailable');
    return '0x' + hex.slice(0, 64);
  }
  const routePoolId = (a, b, feeBps) => _route.poolId(a, b, feeBps);

  const _swap = makeConfidentialSwap({ keccak256, pool });
  const _swapCoordinator = makeConfidentialSwapCoordinator({
    swap: _swap,
    pool,
    kernelSign: (x) => _ct.kernelSign(x),
    chainBindingHex,
    ephRand: freshEph,
    reservesFor: async (poolId) => {
      const r = await poolReserves(poolId);
      if (!r) return null;
      return { reserveA: r.reserveA, reserveB: r.reserveB, feeBps: r.feeBps, spendRoot: await poolCurrentRoot() };
    },
    submitBatch: async ({ op, leaves, outputs, ephRand }) =>
      relay.settle({ type: 'swap', op, leaves, outputs, ephRand }),
  });
  const swapBatched = (intent) => _swapCoordinator.addIntent(intent);
  const swapBatchPending = () => _swapCoordinator.pending();
  const swapBatchFlush = (poolId) => _swapCoordinator.flush(poolId);

  async function quoteRoute({ asset0, amountIn, path, fee = 0n }) {
    let curAsset = asset0, curAmount = BigInt(amountIn) - BigInt(fee);
    const hops = [];
    for (const h of path) {
      const r = await poolReserves(routePoolId(curAsset, h.assetNext, h.feeBps));
      if (!r) return null;
      const curIsLo = BigInt(curAsset) <= BigInt(h.assetNext);
      const rIn = curIsLo ? r.reserveA : r.reserveB;
      const rOut = curIsLo ? r.reserveB : r.reserveA;
      const out = _route.getAmountOut(curAmount, rIn, rOut, h.feeBps);
      hops.push({ assetNext: h.assetNext, feeBps: h.feeBps, reserveAPre: r.reserveA, reserveBPre: r.reserveB });
      curAsset = h.assetNext; curAmount = out;
    }
    return { amountOut: curAmount, assetFinal: curAsset, hops };
  }

  async function _routeBuild({ walletPriv, inNote, amountIn, path, minOut, fee = 0n, split = null } = {}) {
    const q = await quoteRoute({ asset0: inNote.asset, amountIn, path, fee });
    if (!q) throw new Error('route: a hop pool is not initialized');
    const id = identity(walletPriv);
    const spend = BigInt(amountIn);
    const total = BigInt(inNote.value);
    if (spend <= 0n || spend > total) throw new Error('route: amountIn exceeds the note');
    const changeVal = total - spend;
    const anchor = _noteAnchor(inNote, id);
    const outKeys = deriveOutput(walletPriv, anchor, 'swapOut', 0);
    const rOut = outKeys.blinding;
    const outNk = outKeys.nk;
    const outOwner = pool.nkToOwner(outNk);
    const parts = split ? split.map(BigInt) : changeVal > 0n ? [changeVal] : [];
    if (parts.some((v) => v <= 0n) || parts.reduce((a, v) => a + v, 0n) !== changeVal) throw new Error('route: the split does not add up to the change');
    if (![0, 1, 2, 4, 8].includes(parts.length)) throw new Error('route: the change is 0, 1, 2, 4 or 8 notes');
    const change = parts.map((value, i) => { const k = deriveOutput(walletPriv, anchor, 'change', i); return { value, blinding: k.blinding, owner: pool.nkToOwner(k.nk), nk: k.nk }; });
    const op = _route.buildRoute({
      asset0: inNote.asset, chainBinding: chainBindingHex(), inNote, amountIn: spend,
      rIn: BigInt(inNote.blinding), hops: q.hops, minOut: BigInt(minOut), outOwner, rOut,
      deadline: 0n, fee: BigInt(fee), change: change.map(({ value, blinding, owner }) => ({ value, blinding, owner })), noteValue: total,
    });
    op.spendRoot = inNote.root;
    const beHex = (n) => '0x' + n.toString(16).padStart(64, '0');
    const leaf = pool.leaf(q.assetFinal, op.out.cx, op.out.cy, outOwner);
    const outputs = [{ value: q.amountOut.toString(), blinding: beHex(rOut), secret: outNk, asset: q.assetFinal, owner: outOwner, cx: op.out.cx, cy: op.out.cy, ownerPub: id.pubHex }];
    const leaves = [leaf];
    for (const [i, c] of (op.change || []).entries()) {
      leaves.push(pool.leaf(inNote.asset, c.cx, c.cy, change[i].owner));
      outputs.push({ value: c.value.toString(), blinding: beHex(c.blinding), secret: change[i].nk, asset: inNote.asset, owner: change[i].owner, cx: c.cx, cy: c.cy, ownerPub: id.pubHex });
    }
    const ephRand = freshEph;
    const sealedMemos = guard.sealMemosForOutputs({ outputs, ephRand });
    const wireOp = { ...op, change: (op.change || []).map((c) => ({ cx: c.cx, cy: c.cy, owner: c.owner })) };
    return { q, spec: { op: wireOp, leaves, outputs, ephRand }, sealedMemos };
  }
  // A route's proof binds the pools' reserves as they stood when it was built, and the pool refuses it (PoolReserveMismatch, 0x29b3c833) unless they are still exact when it settles. A trade landing
  // in the minutes between build and settle fails the job for good and leaves the note unspent. `routeMoved` says whether `e` is that: a refusal the relay called final (not a wait that ran out, not
  // a broadcast that may still land) while the pools now hold other reserves than the op bound. The reserves are read from the chain, so it holds whether or not the relay named the revert.
  // How a settle was refused, from what the relay said: 'named' when the ack carries PoolReserveMismatch, 'final' when the job ended for good on some other revert, null for anything that may
  // still land or is about something else (a wait that ran out, a broadcast that may still land, the fee floor).
  function _poolRefusal(e) {
    const m = String(e?.message || '');
    if (e?.open || e?.notPosted || /possibly still pending/i.test(m)) return null;
    if (/29b3c833|PoolReserveMismatch/i.test(`${e?.data?.data || e?.data || ''} ${m}`)) return 'named';
    return /^settle (failed|reverted)/i.test(m) && !/fee below the current floor/i.test(m) ? 'final' : null;
  }
  async function routeMoved(e, { asset0, amountIn, path, fee = 0n, hops }) {
    const how = _poolRefusal(e);
    if (how !== 'final') return how === 'named';
    const now = await quoteRoute({ asset0, amountIn, path, fee }).catch(() => null);
    return !!now && now.hops.length === hops.length
      && now.hops.some((h, i) => BigInt(h.reserveAPre) !== BigInt(hops[i].reserveAPre) || BigInt(h.reserveBPre) !== BigInt(hops[i].reserveBPre));
  }
  // The same for a wrap-swap (`built` is what buildWrapSwap returned): the one pool it binds now holds other reserves than it was built on.
  async function wrapSwapMoved(e, built) {
    const how = _poolRefusal(e);
    if (how !== 'final') return how === 'named';
    const now = await poolReserves(built.pid).catch(() => null);
    return !!now && (BigInt(now.reserveA) !== BigInt(built.reserveA) || BigInt(now.reserveB) !== BigInt(built.reserveB));
  }
  // The same swap built again on the reserves now, as often as the pool moves under it: the holder's least (minOut) still bounds what it may take, so a price that fell past it stops here.
  // How often depends on what the refusal cost. One BEFORE any proof (the relay's check, "… not proved: the pool moved") cost the relay nothing and the holder some seconds, so it is tried again promptly
  // and several times, after a short pause for the chain to move on. One AFTER the proof (the pool moved while it was proved) cost a proof and about a minute, so it is tried fewer times. A swap is
  // A swap whose pool moved while it still waited unclaimed in the relay's queue (`waitOpts.whileQueued`, see confidential-relay.js waitForSettle) is built again at once and counted apart (`queued`): the relay was asked for nothing.
  // not chased for longer than the budget either way, which runs from the FIRST refusal: the wait in the relay's queue before it (minutes, when it is busy) is not the swap being chased, and each
  // new try waits its own turn there. `waitOpts.onAgain({ cheap, attempt })` lets a page say that it is happening.
  const MOVED = { cheap: 6, dear: 4, queued: 12, pauseMs: 1500, budgetMs: 480_000 };
  const _refusedBeforeProof = (e) => /not proved: the pool moved/i.test(String(e?.message || ''));
  const _wait = (ms) => new Promise((r) => setTimeout(r, ms));
  function swapRetry(waitOpts, now = Date.now) {
    let t0 = null;
    const used = { cheap: 0, dear: 0, queued: 0 };
    return async (e) => {                              // -> true: build it again and send it; false: stop
      const queued = !!e?.staleQueued, cheap = queued || _refusedBeforeProof(e), kind = queued ? 'queued' : cheap ? 'cheap' : 'dear', t = now();
      if (t0 === null) t0 = t;
      if (++used[kind] > MOVED[kind] || t - t0 > MOVED.budgetMs) return false;
      try { waitOpts?.onAgain?.({ cheap, attempt: used.cheap + used.dear + used.queued }); } catch { /* a page's wording never stops a swap */ }
      if (cheap && !queued) await (waitOpts?.sleep || _wait)(MOVED.pauseMs);       // (a swap that went stale while queued is built again at once: nothing was asked of the relay)
      return true;
    };
  }
  // A liquidity add, bond or removal the pool moved under is built again on the pool as it is now, as a swap is. The pool pins an add's reserves and share total exactly and takes a removal only up to its pro-rata share of the
  // pool as it stands, so a trade landing between the build and the settle refuses either (PoolReserveMismatch): the relay says so before any proof ("… not proved: the pool moved") or the pool does after one. The notes are
  // unspent either way, and a build reads the pool afresh, so the same press goes again, within swapRetry's counts and budget. Only a refusal that names that revert is chased.
  // What a job still waiting in the relay's queue is built on, read again while it waits (see waitOpts.whileQueued): a swap's hops, an add's reserves and share total, a removal's withdrawal against the pool now.
  const _watchQueued = (waitOpts, moved) => ({ ...waitOpts, whileQueued: moved });
  async function _hopsMoved({ asset0, amountIn, path, fee, hops }) {
    const now = await quoteRoute({ asset0, amountIn, path, fee });
    return !!now && now.hops.length === hops.length && now.hops.some((h, i) => BigInt(h.reserveAPre) !== BigInt(hops[i].reserveAPre) || BigInt(h.reserveBPre) !== BigInt(hops[i].reserveBPre));
  }
  async function _poolMoved(poolId, res) {
    const now = await poolReserves(poolId);
    return !!now && (BigInt(now.reserveA) !== BigInt(res.reserveA) || BigInt(now.reserveB) !== BigInt(res.reserveB) || (res.totalShares != null && BigInt(now.totalShares) !== BigInt(res.totalShares)));
  }
  async function _removalMoved(poolId, dA, dB, burn) {
    const now = await poolReserves(poolId);
    return !!now && (BigInt(dA) * BigInt(now.totalShares) > BigInt(now.reserveA) * BigInt(burn) || BigInt(dB) * BigInt(now.totalShares) > BigInt(now.reserveB) * BigInt(burn));
  }
  async function _againOnMove(waitOpts, run) {
    const again = swapRetry(waitOpts);
    for (;;) {
      try { return await run(); }
      catch (e) {
        if (_poolRefusal(e) !== 'named') throw e;
        if (!(await again(e))) throw _poolKeptMoving(e, ' Nothing was spent; press again for a fresh quote.', 'liquidity');
      }
    }
  }
  const lpRemove = (args = {}) => _againOnMove(args.waitOpts, () => _lpRemoveOnce(args));
  const lpAdd = (args = {}) => _againOnMove(args.waitOpts, () => _lpAddOnce(args));
  const lpBond = (args = {}) => _againOnMove(args.waitOpts, () => _lpBondOnce(args));
  const wrapLp = (args = {}) => _againOnMove(args.waitOpts, () => _wrapLpOnce(args));
  const _priceMoved = () => Object.assign(new Error('The price moved past what was quoted, so the swap was not sent.'), { moved: true, said: true });
  const _poolKeptMoving = (cause, tail, what = 'swap') => Object.assign(new Error(`The pool kept moving while your ${what} was proved, so it did not go through.${tail}`), { moved: true, said: true, poolMoving: true, cause });
  async function route({ walletPriv, inNote, amountIn, path, minOut, fee = 0n, split = null, selfRelay = false, selfSettle = null, waitOpts, onBuilt = null } = {}) {
    const again = swapRetry(waitOpts);
    for (let first = true; ; first = false) {
      const { q, spec, sealedMemos } = await _routeBuild({ walletPriv, inNote, amountIn, path, minOut, fee, split });
      if (!first && q.amountOut < BigInt(minOut)) throw _priceMoved();
      onBuilt?.(spec.leaves[0]);      // the coin this swap makes, known before it is sent
      let r;
      try { r = await _dispatch({ type: 'route', spec, sealedMemos, selfRelay, selfSettle, walletPriv, waitOpts: _watchQueued(waitOpts, () => _hopsMoved({ asset0: inNote.asset, amountIn, path, fee, hops: q.hops })) }); }
      catch (e) {
        if (!(await routeMoved(e, { asset0: inNote.asset, amountIn, path, fee, hops: q.hops }))) throw e;
        if (!(await again(e))) throw _poolKeptMoving(e, ' Nothing was spent; press again for a fresh quote.');
        continue;
      }
      return r && typeof r === 'object' ? { ...r, amountOut: q.amountOut, outLeaf: spec.leaves[0] } : r;
    }
  }
  async function routeAhead({ walletPriv, inNote, amountIn, path, minOut, fee = 0n, split = null, waitOpts } = {}) {
    const b = await _routeBuild({ walletPriv, inNote, amountIn, path, minOut, fee, split });
    const proven = await relay.prove({ type: 'route', ...b.spec, memos: b.sealedMemos, ahead: true }, { ...waitOpts, viaRelay: true });
    if (!proven || !proven.publicValues) throw new Error(proven && proven.error || 'routeAhead: no proof');
    return { note: inNote, amountIn: BigInt(amountIn), path, minOut: BigInt(minOut), fee: BigInt(fee), split, hops: b.q.hops, out: b.q.amountOut, proven, leaves: b.spec.leaves, memos: proven.memos || b.sealedMemos };
  }
  const routeAheadSend = (a, o) => _postAhead('route', a, o);
  async function transferAhead({ walletPriv, notes, recipientPubHex, amount, fee = 0n, feeUsd = null, waitOpts } = {}) {
    if (feeUsd == null && BigInt(fee) > 0n) feeUsd = await feeUsdFor(fee, poolTickerOf(notes?.[0]?.asset)).catch(() => null);
    const b = buildTransferOp({ walletPriv, notes, recipientPubHex, amount, fee, feeUsd });
    const proven = await relay.prove({ type: 'transfer', op: b.op, leaves: b.leaves, outputs: b.outputs, ephRand: b.ephRand, memos: b.memos, ahead: true }, { ...waitOpts, viaRelay: true });
    if (!proven || !proven.publicValues) throw new Error(proven && proven.error || 'transferAhead: no proof');
    return { notes, amount: BigInt(amount), fee: BigInt(fee), recipientPubHex, proven, leaves: b.leaves, memos: proven.memos || b.memos };
  }
  const transferAheadSend = (a, o) => _postAhead('transfer', a, o);
  async function cutForAnyone({ walletPriv, notes, amount, fee, waitOpts } = {}) {
    const b = buildTransferOp({ walletPriv, notes, recipientPubHex: identity(walletPriv).pubHex, amount: BigInt(amount), fee: BigInt(fee), feeUsd: null });
    const proven = await relay.prove({ type: 'transfer', op: b.op, leaves: b.leaves, outputs: b.outputs, ephRand: b.ephRand, memos: b.memos }, waitOpts);
    if (!proven || !proven.publicValues) throw new Error(proven && proven.error || 'cutForAnyone: no proof');
    return { type: 'transfer', note: notes[0], proven, memos: proven.memos || b.memos, deadlineMs: 0 };
  }
  async function lockForAnyone({ walletPriv, recipientPubHex, note, feeNote, fee, deadline, proveBatch, onUpdate } = {}) {
    const id = identity(walletPriv);
    if (String(recipientPubHex).toLowerCase() === String(id.pubHex).toLowerCase()) throw new Error('lockForAnyone: that is your own address');
    if (!feeNote || BigInt(feeNote.value) <= BigInt(fee)) throw new Error('lockForAnyone: the fee note does not cover the fee');
    if (String(feeNote.root).toLowerCase() !== String(note.root).toLowerCase()) throw new Error('lockForAnyone: the two notes are read at different roots; read the balance again');
    const { op: lockOp, memo, built } = _stealthBuild({ id, recipientPubHex, note, asset: note.asset, amount: BigInt(note.value), deadline });
    const t = buildTransferOp({ walletPriv, notes: [feeNote], recipientPubHex: id.pubHex, amount: BigInt(feeNote.value) - BigInt(fee), fee: BigInt(fee), feeUsd: null });
    guard.assertOutputsRecoverable({ leaves: t.leaves, outputs: t.outputs, memos: t.memos });
    const r = await proveBatch([{ type: 'transfer', op: t.op, memos: t.memos }, { type: 'stealthlock', op: lockOp, memos: [memo] }], { onUpdate });
    if (!r || !r.publicValues) throw new Error('lockForAnyone: no proof');
    return { type: 'stealthlock', note, proven: { publicValues: r.publicValues, proof: r.proof }, memos: [...t.memos, memo], built, deadlineMs: 0 };
  }
  async function _postMade(spec) {
    let posted;
    try { posted = await relay.postProof(spec); }
    catch (e) { if (e && e.unanswered) throw e; throw Object.assign(new Error(String(e && e.message || e)), { notPosted: true, cause: e }); }
    if (!posted || !posted.jobId) throw Object.assign(new Error((posted && posted.error) || 'the relay would not take the proof made ahead'), { notPosted: true });
    return posted;
  }
  async function _postAhead(type, a, { waitOpts } = {}) {
    const posted = await _postMade({ type, publicValues: a.proven.publicValues, proof: a.proven.proof, memos: a.memos });
    let st = posted.status === 'settled' ? { ...posted, status: 'settled' } : await relay.waitForSettle(posted.jobId, waitOpts);
    if (!st.txHash && st.status === 'settled') {
      try { const rs = await relay.status(posted.jobId); if (rs && rs.txHash) st = { ...st, txHash: rs.txHash }; } catch { }
    }
    return relay.verifyEmittedMemos(st, a.leaves, a.memos);
  }

  async function submitSettle({ settlerPriv, publicValues, proof, memos = [], gasLimit = 1200000n, broadcast = true, pair = null } = {}) {
    const acct = account(settlerPriv);
    const data = settleCalldata({ publicValues, proof, memos, pair });
    const nonce = BigInt(await rpc('eth_getTransactionCount', [acct.address, 'pending']));
    const tip = await _priorityTip();
    const base = BigInt(await rpc('eth_gasPrice', []) || '0x3b9aca00');
    const tx = { chainId: BigInt(cfg.chainId), nonce, maxPriorityFeePerGas: tip, maxFeePerGas: base * 2n + tip, gasLimit: BigInt(gasLimit), to: cfg.pool, value: 0n, data };
    const signed = evmTx.signEip1559(tx, acct.priv);
    const txHash = broadcast ? await rpc('eth_sendRawTransaction', [signed.raw]) : null;
    return { from: acct.address, txHash, signedRaw: signed.raw };
  }

  async function settleFromAccount({ settlerPriv, publicValues, proof, memos = [], pair = null } = {}) {
    const acct = account(settlerPriv);
    const data = settleCalldata({ publicValues, proof, memos, pair });
    let gasLimit = 1200000n;
    try { gasLimit = (BigInt(await rpc('eth_estimateGas', [{ from: acct.address, to: cfg.pool, data }])) * 13n) / 10n; } catch { }
    const sent = await _sendEvmTx({ acct, to: cfg.pool, data, gasLimit });
    await _waitReceipt(sent.txHash);
    return { from: acct.address, txHash: sent.txHash };
  }

  function settleCalldata({ publicValues, proof, memos = [], pair = null } = {}) {
    const pv = String(publicValues).startsWith('0x') ? publicValues : '0x' + publicValues;
    const pf = String(proof).startsWith('0x') ? proof : '0x' + proof;
    const strip0x = (h) => String(h).replace(/^0x/, '');
    const enc = (hex) => { const b = strip0x(hex); const len = (b.length / 2); const padded = b + '0'.repeat((64 - (b.length % 64)) % 64); return { len, padded }; };
    const word = (n) => BigInt(n).toString(16).padStart(64, '0');
    const a = enc(pv), b = enc(pf);
    const pvBlock = word(a.len) + a.padded;
    const pfBlock = word(b.len) + b.padded;
    const headWords = pair ? 6 : 3;
    const offPv = headWords * 32;
    const offPf = offPv + 32 + a.padded.length / 2;
    const offMemos = offPf + 32 + b.padded.length / 2;
    const memosBlock = memos.length === 0 ? word(0) : (() => {
      let head = word(memos.length), body = '', cursor = memos.length * 32;
      for (const m of memos) { const e = enc(m); head += word(cursor); body += word(e.len) + e.padded; cursor += 32 + e.padded.length / 2; }
      return head + body;
    })();
    return '0x' + (pair ? _selector('createPairAndSettle(bytes32,bytes32,uint32,bytes,bytes,bytes[])') : _selector('settle(bytes,bytes,bytes[])'))
      + (pair ? word(BigInt(pair.assetA)) + word(BigInt(pair.assetB)) + word(BigInt(pair.feeBps)) : '')
      + word(offPv) + word(offPf) + word(offMemos) + pvBlock + pfBlock + memosBlock;
  }

  function _sealedOpen(e, sealedMemos = [], leaves = []) {
    if (!e || !e.open) return e;
    const m = e.open.memos, s = sealedMemos || [];
    if (Array.isArray(m) && m.length === s.length && m.every((x, i) => String(x).toLowerCase() === String(s[i]).toLowerCase())) e.open = { ...e.open, memos: s, leaves };
    else { e.open = null; e.code = undefined; }
    return e;
  }

  // The leaves a proof's public values append (the pool's PublicValues.leaves, the fifth field, which it emits as LeavesInserted), read
  // as wrapProofFits reads them. A proof sent from the holder's own account carries every output leaf the op was built with.
  function _proofLeaves(publicValues) {
    const h = String(publicValues).replace(/^0x/, '').toLowerCase(), w = (i) => BigInt('0x' + h.slice(i * 64, i * 64 + 64));
    if (w(0) !== 32n) throw new Error('public values');
    const at = 1 + Number(w(5) / 32n), len = Number(w(at));
    if (len > 4096 || h.length < (at + 1 + len) * 64) throw new Error('public values');
    return Array.from({ length: len }, (_, k) => w(at + 1 + k));
  }
  function _proofHasLeaves(publicValues, leaves) {
    if (!Array.isArray(leaves) || !leaves.length) return true;
    try {
      const got = new Set(_proofLeaves(publicValues)), n = (x) => (typeof x === 'bigint' ? x : BigInt('0x' + String(x).replace(/^0x/i, '')));
      return leaves.every((lf) => got.has(n(lf)));
    } catch { return false; }
  }
  function _proofFor(proven, leaves) {
    if (proven && proven.publicValues != null && !_proofHasLeaves(proven.publicValues, leaves)) {
      throw Object.assign(new Error('the proof returned is not for this operation, so it is not used and nothing was sent'), { code: 'wrong_proof' });
    }
    return proven;
  }

  async function _dispatch({ type, spec, sealedMemos, selfRelay, selfSettle = null, walletPriv, waitOpts, pair = null }) {
    if (!selfRelay && !selfSettle) return relay.settle({ type, ...spec, memos: sealedMemos }, waitOpts);
    const proven = await relay.prove({ type, ...spec, memos: sealedMemos }, waitOpts);
    if (proven.status === 'settled') return proven;
    _proofFor(proven, spec.leaves);
    const memos = proven.memos || sealedMemos;
    if (selfSettle) return { jobId: proven.jobId, ...(await selfSettle({ jobId: proven.jobId, publicValues: proven.publicValues, proof: proven.proof, memos, pair })) };
    return settleFromAccount({ settlerPriv: walletPriv, publicValues: proven.publicValues, proof: proven.proof, memos, pair });
  }

  const RELAY_FEE_BPS = 30n;
  const HOLDER_FEE_TIERS = [[10000n, 15n], [1000n, 20n], [100n, 25n]];
  let _privateTacWei = 0n;
  let _accountTacWei = 0n;
  let _publicTacWei = 0n;
  function setPublicTacHeld(wei) { _publicTacWei = BigInt(wei || 0); }
  function holderFeeBps() {
    const whole = (_privateTacWei + _accountTacWei + _publicTacWei) / 10n ** 18n;
    for (const [min, bps] of HOLDER_FEE_TIERS) if (whole >= min) return bps;
    return RELAY_FEE_BPS;
  }
  const CTAC_FEE_FLOOR_UNDERLYING = 750000000000000000n;
  const RELAY_FEE_ASSETS = {
    cETH:  { usd: 'eth',    minUnderlying: 100000000000000n },
    cUSDC: { usd: 'stable', minUnderlying: 300000n },
    cUSDT: { usd: 'stable', minUnderlying: 300000n },
    cUSD:  { usd: 'stable', minUnderlying: 300000000000000000n },
    cBTC:  { usd: '0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c', minUnderlying: 2000000000000n },
    cTAC:  { minUnderlying: CTAC_FEE_FLOOR_UNDERLYING },
  };
  const _unitScaleOf = (ticker) => BigInt((assetByTicker[ticker] && assetByTicker[ticker].unitScale) || '1');
  function relayFeeEligible(ticker) { return !!RELAY_FEE_ASSETS[ticker]; }
  function relayMinFee(ticker) {
    const wei = RELAY_FEE_ASSETS[ticker] && RELAY_FEE_ASSETS[ticker].minUnderlying;
    return wei == null ? 0n : wei / _unitScaleOf(ticker);
  }
  const SETTLE_GAS = { unwrap: 380000n, sendunwrap: 680000n, transfer: 620000n, lp: 780000n, lpremove: 720000n, route: 600000n, swap: 600000n, bridgeburn: 430000n };
  const PROVE_COST_WEI = 40000000000000n;
  const PROVE_TOKEN = '0x6BEF15D938d4E72056AC92Ea4bDD0D76B1C4ad29';
  const ZQUOTER = '0x000000bd2DB80567c23E353ca95a251c573cBf9B';
  const PROVE_PROBE_WEI = 100000000000000000000n;
  const PROVE_PER_OP_BPS = 3892n;
  let _proveCost = { at: 0, v: null };

  async function proveCostWei() {
    if (Date.now() - _proveCost.at < 300000 && _proveCost.v) return _proveCost.v;
    try {
      const w = (x) => BigInt(x).toString(16).padStart(64, '0');
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const data = '0xe7798987' + w(ZQUOTER) + w(0) + w(PROVE_TOKEN) + w(0) + w(PROVE_PROBE_WEI) + w(50) + w(deadline);
      const r = await rpc('eth_call', [{ to: ZQUOTER, data }, 'latest']);
      if (!r || r.length < 2 + 256) return _proveCost.v || PROVE_COST_WEI;
      const ethOut = BigInt('0x' + r.slice(2).slice(192, 256));
      if (ethOut <= 0n) return _proveCost.v || PROVE_COST_WEI;
      const perOp = (ethOut * PROVE_PER_OP_BPS) / 10000n / (PROVE_PROBE_WEI / (10n ** 18n));
      const lo = PROVE_COST_WEI / 10n, hi = PROVE_COST_WEI * 10n;
      const v = perOp < lo ? lo : perOp > hi ? hi : perOp;
      _proveCost = { at: Date.now(), v };
      return v;
    } catch { return _proveCost.v || PROVE_COST_WEI; }
  }
  let _gp = null;
  // The nodes the page asks do not agree on the gas price (the project's own gateway said 0.20 to 0.31 gwei while the public nodes said 0.14 to 0.16, and the first to answer wins), so one read
  // quoted a relay fee 30% different from the next, and now and then one node said something wild (1.3 gwei at a minute when the chain's base fee never left 0.19) that the whole quote followed.
  // Up to five nodes are asked at once and the price is the second highest answer when three or more came (one node out of line, high or low, is outvoted; the highest of two), a node that
  // does not answer in four seconds is left out, and if none does the usual race runs.
  const _gasReads = async () => {
    const urls = (cfg.rpcs || []).map((u) => (typeof u === 'string' ? u : u && u.url)).filter(Boolean).slice(0, 5);
    const got = (await Promise.allSettled(urls.map((url) => _postNow({ url }, 'eth_gasPrice', [], 4000)))).filter((x) => x.status === 'fulfilled' && /^0x[0-9a-f]+$/i.test(String(x.value))).map((x) => BigInt(x.value)).sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
    return got.length ? '0x' + (got.length >= 3 ? got[1] : got[0]).toString(16) : rpc('eth_gasPrice', []);
  };
  const _gasPriceNow = () => {
    if (_gp && Date.now() - _gp.at < 8e3) return _gp.p;
    const p = Promise.resolve(_gasReads());
    _gp = { at: Date.now(), p };
    p.catch(() => { if (_gp && _gp.p === p) _gp = null; });
    return p;
  };
  const _ladderFee = (v) => {
    let x = BigInt(v);
    if (x <= 0n) return 0n;
    let digits = 0n, t = x;
    while (t > 0n) { t /= 10n; digits += 1n; }
    if (digits <= 2n) return x;
    const scale = 10n ** (digits - 2n);
    return ((x + scale - 1n) / scale) * scale;
  };
  // A token the pool holds by registration (SPX …) has no row in the table of assets a fee is paid in, but the relay still prices it, through the pool that pairs it with
  // tETH (the ratio of the two reserves, less 20%), and holds a relayed route or withdrawal to the same gas floor as any asset. Offered nothing, the job is turned back
  // ("relay fee below the current floor"), after a note may already have been combined for it. So its fee is the tETH fee for the same op, in the token at that price with the
  // 20% put back. A transfer stays free (the relay carries a fee-less one), and a token no pool pairs with tETH keeps the 0 it had.
  const TOKEN_FEE_KINDS = new Set(['route', 'unwrap', 'sendunwrap']);
  // The relay's own rule (worker _ammUsdPerUnit): the tiers it reads, and only pools whose tETH side holds TOKEN_FEE_MIN_DEPTH_USD (TOKEN_FEE_MIN_DEPTH_WEI when no ETH price
  // is read). Among those the lowest tETH-per-token reading is taken, as the relay takes it, with no further cap.
  const TOKEN_FEE_TIERS = [30, 100, 5];
  const TOKEN_FEE_MIN_DEPTH_USD = 2000;
  const TOKEN_FEE_MIN_DEPTH_WEI = 10n ** 18n;
  const AMM_HAIRCUT_BPS = 2000n;
  async function tokenMinFee(meta, opKind) {
    const eth = assetByTicker.cETH;
    if (!eth || !meta.assetId || lc(meta.assetId) === lc(eth.assetId)) return 0n;
    const tokLo = BigInt(meta.assetId) <= BigInt(eth.assetId);
    const [ethFee, reads, ethPx] = await Promise.all([gasAwareMinFee('cETH', opKind), Promise.all(TOKEN_FEE_TIERS.map((f) => poolReserves(routePoolId(meta.assetId, eth.assetId, f)).catch(() => null))), ethUsdPrice().catch(() => null)]);
    const scale = _unitScaleOf('cETH');
    const deep = (rEth) => (Number.isFinite(ethPx) && ethPx > 0 ? (Number(rEth * scale) / 1e18) * ethPx >= TOKEN_FEE_MIN_DEPTH_USD : rEth * scale >= TOKEN_FEE_MIN_DEPTH_WEI);
    let low = null;
    for (const r of reads) {
      if (!r || !(r.totalShares > 0n)) continue;
      const rTok = tokLo ? r.reserveA : r.reserveB, rEth = tokLo ? r.reserveB : r.reserveA;
      if (!(rTok > 0n && rEth > 0n) || !deep(rEth)) continue;
      if (low == null || rEth * low[1] < low[0] * rTok) low = [rEth, rTok];
    }
    if (!low) return 0n;
    const [rEth, rTok] = low;
    const num = BigInt(ethFee) * rTok * 10000n, den = rEth * (10000n - AMM_HAIRCUT_BPS);
    return _ladderFee((num + den - 1n) / den);
  }
  // The floor comes from the gas price, which the ten nodes the page asks do not agree on (the project's own gateway said 0.20 to 0.31 gwei while the public nodes said 0.14 to 0.16, and the
  // first to answer wins), so quoted twice a moment apart it came out 0.00023 to 0.00042 ETH with nothing changed; a press that held the fee it was shown against a fresh one was stopped
  // on the difference, one press in two. The quote is now the highest of the last ninety seconds' readings (each reading itself the second highest of several nodes, _gasReads, so one wild node
  // does not set it): a reading below it changes nothing, so what a card shows cannot be undercut and then overtaken by the next read; it rises at once when a reading is higher and falls only when
  // the high readings age out. The relay's own floor sits several times under the quote at today's gas, so the extra is the price of a figure that holds still. A fee the relay refuses lets go
  // of the history (_floorRefused).
  const _held = new Map(), HOLD_MS = 90000;
  const _steady = (key, v) => {
    const t = Date.now(), seen = (_held.get(key) || []).filter((x) => t - x.t < HOLD_MS);
    seen.push({ t, v });
    if (seen.length > 64) seen.splice(0, seen.length - 64);
    _held.set(key, seen);
    return seen.reduce((m, x) => (x.v > m ? x.v : m), 0n);
  };
  async function gasAwareMinFee(ticker, opKind) {
    const staticFloor = relayMinFee(ticker);
    const pol = RELAY_FEE_ASSETS[ticker];
    const meta = assetByTicker[ticker];
    if (!pol && meta && TOKEN_FEE_KINDS.has(opKind)) return tokenMinFee(meta, opKind).catch(() => staticFloor);
    // TAC has no price feed, so its fee was the flat floor whatever the gas was. At 6 gwei the relay's floor for a TAC route is about 6 TAC and the page offered 2, so every TAC swap and
    // exit was turned back and quoting again changed nothing. It is priced like a registered token, from the pool that pairs it with tETH, and never under its flat floor.
    if (pol && !pol.usd && meta) {
      const priced = await tokenMinFee(meta, opKind).catch(() => 0n);
      return priced > staticFloor ? (staticFloor > 0n && priced > staticFloor * 50n ? _ladderFee(staticFloor * 50n) : priced) : staticFloor;
    }
    if (!pol || !meta) return staticFloor;
    let gwei; try { gwei = BigInt((await _gasPriceNow()) || '0'); } catch { return staticFloor; }
    if (gwei <= 0n) return staticFloor;
    const DRIFT_HEADROOM_WEI = 300000000n;
    const margin = gwei * 135n / 100n;
    const quoteGwei = margin > gwei + DRIFT_HEADROOM_WEI ? margin : gwei + DRIFT_HEADROOM_WEI;
    const costWei = (SETTLE_GAS[opKind] || 500000n) * quoteGwei + (await proveCostWei()) * 135n / 100n;
    let floor;
    if (pol.usd === 'eth') {
      floor = _ladderFee(costWei / _unitScaleOf(ticker));
      // held to a thousand times the static floor (0.1 ETH), as the floors below are held to fifty
      if (staticFloor > 0n && floor > staticFloor * 1000n) floor = _ladderFee(staticFloor * 1000n);
    } else if (pol.usd) {
      const ethPx = await ethUsdPrice();
      const assetPx = pol.usd === 'stable' ? 1 : await feedUsdPrice(pol.usd);
      if (!ethPx || !assetPx || !Number.isFinite(meta.decimals)) return staticFloor;
      const costUsd = (Number(costWei) / 1e18) * ethPx;
      const underlying = BigInt(Math.ceil((costUsd / assetPx) * 10 ** meta.decimals));
      floor = _ladderFee(underlying / _unitScaleOf(ticker));
      if (staticFloor > 0n && floor > staticFloor * 50n) floor = _ladderFee(staticFloor * 50n);
    } else {
      return staticFloor;
    }
    return _steady(`${ticker}:${opKind}`, _ladderFee(floor > staticFloor ? floor : staticFloor));
  }

  async function quoteTransferFee(amount, ticker = 'cETH', { minFee } = {}) {
    const fee = _ladderFee(minFee != null ? BigInt(minFee) : await gasAwareMinFee(ticker, 'transfer'));
    const v = BigInt(amount);
    return fee > v ? v : fee;
  }

  const CHAINLINK_ETH_USD = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419';
  const _feedPx = new Map();
  async function feedUsdPrice(feed) {
    const k = String(feed).toLowerCase();
    const c = _feedPx.get(k);
    if (c && Date.now() - c.at < 60000 && c.v) return c.v;
    try {
      const r = await rpc('eth_call', [{ to: feed, data: '0xfeaf968c' }, 'latest']);
      if (!r || r.length < 2 + 128) return c ? c.v : null;
      const answer = BigInt('0x' + r.slice(2).slice(64, 128));
      if (answer > 0n) { const v = Number(answer) / 1e8; _feedPx.set(k, { at: Date.now(), v }); return v; }
    } catch { }
    return c ? c.v : null;
  }
  const ethUsdPrice = () => feedUsdPrice(CHAINLINK_ETH_USD);
  async function feeUsdFor(feeUnits, ticker = 'cETH') {
    const meta = assetByTicker[ticker];
    const pol = RELAY_FEE_ASSETS[ticker];
    if (!meta || !pol || !pol.usd) return null;
    const px = pol.usd === 'eth' ? await ethUsdPrice()
      : pol.usd === 'stable' ? 1
      : await feedUsdPrice(pol.usd);
    if (!px || !Number.isFinite(meta.decimals)) return null;
    const underlying = Number(BigInt(feeUnits) * _unitScaleOf(ticker));
    return (underlying / 10 ** meta.decimals) * px;
  }

  function chainBindingHex() {
    const cid = BigInt(cfg.chainId).toString(16).padStart(64, '0');
    const addr = cfg.pool.replace(/^0x/, '').toLowerCase().padStart(40, '0');
    const bytes = Uint8Array.from(((cid + addr).match(/../g) || []).map((h) => parseInt(h, 16)));
    return '0x' + _hex(keccak256(bytes));
  }

  function coarseDeadline(ttlSecs = 3600, bucket = 600) {
    return BigInt(Math.ceil((Math.floor(Date.now() / 1000) + ttlSecs) / bucket) * bucket);
  }

  function quoteUnwrapFee(value, ticker = 'cETH', { feeBps = holderFeeBps(), minFee } = {}) {
    const v = BigInt(value);
    const floor = minFee != null ? BigInt(minFee) : relayMinFee(ticker);
    const pct = (v * BigInt(feeBps) + 9999n) / 10000n;
    let fee = _ladderFee(pct > floor ? pct : floor);
    if (fee > v) fee = v;
    return { fee, net: v - fee, value: v };
  }

  function buildUnwrap({ note, walletPriv, recipient, feeOpts, selfSettle = false, ttlSecs = 3600 } = {}) {
    if (!note) throw new Error('buildUnwrap: note required');
    const ticker = poolTickerOf(note.asset) || 'cETH';
    let fee, net;
    if (selfSettle) {
      fee = 0n; net = BigInt(note.value);
    } else {
      ({ fee, net } = quoteUnwrapFee(note.value, ticker, feeOpts || {}));
      if (net <= 0n) throw new Error('note too small for a gasless exit (relay fee ≥ value); self-settle instead');
    }
    const to = _evmAddr(recipient || account(walletPriv).address, 'buildUnwrap: recipient');
    const cb = chainBindingHex();
    const recip32 = '0x' + '0'.repeat(24) + to.replace(/^0x/, '');
    const deadline = ttlSecs > 0 ? coarseDeadline(ttlSecs) : 0n;
    const ctx = pool.intentContext('tacit-unwrap-intent-v1', cb, note.asset, recip32,
      [[note.cx, note.cy, note.owner]], [BigInt(note.value), fee, deadline]);
    const nonce = pool.deriveOpeningNonce(note.blinding, ctx, 'unwrap');
    const sig = pool.openingSigma(BigInt(note.value), note.blinding, ctx, nonce);
    const op = {
      chainBinding: cb,
      spendRoot: note.root,
      asset: note.asset,
      cx: note.cx, cy: note.cy, owner: note.owner,
      leafIndex: Number(note.leafIndex),
      path: note.path,
      nk: note.secret,
      secret: note.secret,
      value: String(note.value),
      recipient: to,
      fee: fee.toString(),
      deadline: deadline.toString(),
      sigR: sig.R, sigZ: sig.z,
    };
    return { op, fee, net, recipient: to, asset: note.asset, ticker, selfSettle };
  }

  function buildAttestMeta({ etchTx, etchIndex, etchWtxidSiblings, etchCoinbase,
    etchCoinbaseTxidSiblings, etchBlockRoot, note } = {}) {
    if (!note?.path || note.root == null) throw new Error('buildAttestMeta: funded note membership required');
    if (!Array.isArray(etchWtxidSiblings) || !Array.isArray(etchCoinbaseTxidSiblings)) {
      throw new Error('buildAttestMeta: BIP141 paths required');
    }
    return {
      etchTx, etchIndex: Number(etchIndex), etchWtxidSiblings, etchCoinbase,
      etchCoinbaseTxidSiblings, etchBlockRoot,
      cx: note.cx, cy: note.cy, owner: note.owner, leafIndex: Number(note.leafIndex),
      path: note.path, poolRoot: note.root,
    };
  }

  async function waitForExit({ walletPriv, note, jobId, waitOpts }) {
    let stop = false;
    const relayP = relay.waitForSettle(jobId, waitOpts).then((st) => ({ status: st.status, txHash: st.txHash }));
    const sameNote = (n) => { try { return BigInt(n.cx) === BigInt(note.cx) && BigInt(n.cy) === BigInt(note.cy); } catch { return false; } };
    const chainP = new Promise((resolve) => {
      (async () => {
        let seen = false, misses = 0;
        for (let i = 0; i < 80 && !stop; i++) {
          await new Promise((r) => setTimeout(r, 6000));
          if (stop) return;
          try {
            const { byAsset } = await balance(walletPriv);
            const held = byAsset[String(note.asset).toLowerCase()];
            if (held?.notes?.some(sameNote)) { seen = true; misses = 0; continue; }
            if (seen && ++misses >= 2) return resolve({ status: 'settled', txHash: null });
          } catch { }
        }
        resolve(null);
      })();
    });
    try {
      return await new Promise((resolve, reject) => {
        chainP.then((st) => { if (st) resolve(st); });
        relayP.then(resolve, (e) => (e && e.unreachable ? chainP.then((st) => (st ? resolve(st) : reject(e))) : reject(e)));
      });
    } finally { stop = true; }
  }

  const _floorRefused = (e) => { const hit = /fee below the current floor/i.test(String((e && e.message) || e)); if (hit) _held.clear(); return hit; };
  // A fee the relay turns back is sent again at twice the last, up to twice more (a refusal costs nothing: it comes before anything is proved), as gas can climb past a quote between one try and the next.
  async function _withFloorRetry(ticker, opKind, feeOpts, run) {
    let minFee = await gasAwareMinFee(ticker, opKind);
    for (let tries = 0; ; tries++) {
      try { return await run({ ...feeOpts, minFee }); }
      catch (e) {
        if (!_floorRefused(e)) throw e;
        if (tries >= 2) throw Object.assign(new Error('The network fee rose while this was being sent. Try again in a minute; the fee is worked out again each time.'), { code: 'FEE_MOVED', cause: e });
        minFee = (minFee > 0n ? minFee : relayMinFee(ticker)) * 2n;
      }
    }
  }
  async function unwrap(args = {}) {
    if (!args.note || args.selfSettle || (args.feeOpts && args.feeOpts.minFee != null)) return _unwrapOnce(args);
    return _withFloorRetry(poolTickerOf(args.note.asset) || 'cETH', 'unwrap', args.feeOpts, (feeOpts) => _unwrapOnce({ ...args, feeOpts }));
  }
  async function _unwrapOnce({ note, walletPriv, recipient, feeOpts, wait = true, waitOpts, selfSettle = null } = {}) {
    if (selfSettle) {
      const built = buildUnwrap({ note, walletPriv, recipient, selfSettle: true });
      const proven = await relay.prove({ type: 'unwrap', op: built.op, memos: [] }, waitOpts);
      if (proven.status === 'settled') return { ...built, jobId: proven.jobId, status: 'settled', txHash: proven.txHash || null };
      const sent = await selfSettle({ jobId: proven.jobId, publicValues: proven.publicValues, proof: proven.proof, memos: [] });
      return { ...built, jobId: proven.jobId, status: 'settled', txHash: sent && sent.txHash };
    }
    const ticker = poolTickerOf(note.asset) || 'cETH';
    const minFee = (feeOpts && feeOpts.minFee != null) ? feeOpts.minFee : await gasAwareMinFee(ticker, 'unwrap');
    const built = buildUnwrap({ note, walletPriv, recipient, feeOpts: { ...feeOpts, minFee } });
    const sub = await relay.submitOp({ type: 'unwrap', op: built.op, memos: [] }, waitOpts);
    if (!wait) return { ...built, jobId: sub.jobId, status: sub.status };
    const st = await waitForExit({ walletPriv, note, jobId: sub.jobId, waitOpts }).catch((e) => { throw _sealedOpen(e, [], []); });
    return { ...built, jobId: sub.jobId, status: st.status, txHash: st.txHash };
  }

  async function exitAhead({ note, walletPriv, recipient, amount, feeOpts, waitOpts } = {}) {
    if (!note) throw new Error('exitAhead: note required');
    amount = BigInt(amount);
    const ticker = poolTickerOf(note.asset) || 'cETH', opts = { ...waitOpts, viaRelay: true };
    if (_exitKind(note, amount) === 'unwrap') {
      const minFee = (feeOpts && feeOpts.minFee != null) ? feeOpts.minFee : await gasAwareMinFee(ticker, 'unwrap');
      const built = buildUnwrap({ note, walletPriv, recipient, feeOpts: { ...feeOpts, minFee } });
      const proven = await relay.prove({ type: 'unwrap', op: built.op, memos: [], ahead: true }, opts);
      if (!proven || !proven.publicValues) throw new Error(proven && proven.error || 'exitAhead: no proof');
      return { type: 'unwrap', note, amount, recipient, fee: built.fee, proven, leaves: [], memos: [], out: built };
    }
    const x = await _sendUnwrapExit({ note, walletPriv, recipient, amount, feeOpts });
    const proven = await relay.prove({ type: 'sendunwrap', op: x.op, leaves: [x.changeLeaf], outputs: x.changeOut, ephRand: x.ephRand, ahead: true }, opts);
    if (!proven || !proven.publicValues) throw new Error(proven && proven.error || 'exitAhead: no proof');
    return { type: 'sendunwrap', note, amount, recipient, fee: x.out.fee, proven, leaves: [x.changeLeaf], memos: proven.memos, out: x.out };
  }
  async function exitAheadSend(a, { walletPriv, waitOpts } = {}) {
    const memos = a.proven.memos || a.memos || [];
    const posted = await _postMade({ type: a.type, publicValues: a.proven.publicValues, proof: a.proven.proof, memos });
    const st = await waitForExit({ walletPriv, note: a.note, jobId: posted.jobId, waitOpts });
    let landed = st;
    if (!landed.txHash && landed.status === 'settled') {
      try { const rs = await relay.status(posted.jobId); if (rs && rs.txHash) landed = { ...landed, txHash: rs.txHash }; } catch { }
    }
    const checked = a.leaves.length ? await relay.verifyEmittedMemos(landed, a.leaves, memos) : landed;
    return { ...a.out, jobId: posted.jobId, status: checked.status || landed.status, txHash: checked.txHash || landed.txHash, ...(checked.memoCheck ? { memoCheck: checked.memoCheck } : {}) };
  }

  async function exitForAnyone({ note, walletPriv, recipient, amount, fee, ttl = 3 * 3600, waitOpts } = {}) {
    if (!note) throw new Error('exitForAnyone: note required');
    amount = BigInt(amount);
    const feeOpts = { feeBps: 0, minFee: BigInt(fee) };
    if (_exitKind(note, amount) === 'unwrap') {
      const built = buildUnwrap({ note, walletPriv, recipient, feeOpts, ttlSecs: ttl });
      const proven = await relay.prove({ type: 'unwrap', op: built.op, memos: [] }, waitOpts);
      if (!proven || !proven.publicValues) throw new Error(proven && proven.error || 'exitForAnyone: no proof');
      return { type: 'unwrap', note, proven, memos: [], out: built, deadlineMs: Number(built.op.deadline || 0) * 1000 };
    }
    const x = await _sendUnwrapExit({ note, walletPriv, recipient, amount, feeOpts, ttl });
    const proven = await relay.prove({ type: 'sendunwrap', op: x.op, leaves: [x.changeLeaf], outputs: x.changeOut, ephRand: x.ephRand }, waitOpts);
    if (!proven || !proven.publicValues) throw new Error(proven && proven.error || 'exitForAnyone: no proof');
    return { type: 'sendunwrap', note, proven, memos: proven.memos || [], out: x.out, deadlineMs: Number(x.op.opDeadline || 0) * 1000 };
  }
  async function watchSpent({ walletPriv, note, untilMs, everyMs = 30000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    const same = (n) => { try { return BigInt(n.cx) === BigInt(note.cx) && BigInt(n.cy) === BigInt(note.cy); } catch { return false; } };
    let misses = 0;
    for (;;) {
      try {
        const held = (await balance(walletPriv)).byAsset[String(note.asset).toLowerCase()];
        if (held?.notes?.some(same)) misses = 0; else if (++misses >= 2) return 'settled';
      } catch { }
      if (Date.now() > untilMs + 120e3) return 'expired';
      await sleep(everyMs);
    }
  }

  const _exitKind = (note, amount) => (BigInt(note.value) === BigInt(amount) ? 'unwrap' : 'sendunwrap');
  async function sendUnwrap(args = {}) {
    if (!args.note || args.selfSettle || (args.feeOpts && args.feeOpts.minFee != null)) return _sendUnwrapOnce(args);
    return _withFloorRetry(poolTickerOf(args.note.asset) || 'cETH', _exitKind(args.note, args.amount), args.feeOpts, (feeOpts) => _sendUnwrapOnce({ ...args, feeOpts }));
  }
  async function _sendUnwrapExit({ note, walletPriv, recipient, amount, feeOpts, selfSettle = null, ttl = 3600 } = {}) {
    if (!note) throw new Error('sendUnwrap: note required');
    const ticker = poolTickerOf(note.asset) || 'cETH';
    amount = BigInt(amount);
    const noteValue = BigInt(note.value);
    if (amount > noteValue) throw new Error('sendUnwrap: amount exceeds the note (merge notes first)');
    const fee = selfSettle ? 0n : quoteUnwrapFee(amount, ticker, { ...feeOpts, minFee: (feeOpts && feeOpts.minFee != null) ? feeOpts.minFee : await gasAwareMinFee(ticker, _exitKind(note, amount)) }).fee;
    const payout = amount - fee;
    if (payout <= 0n) throw new Error('sendUnwrap: amount too small for the relay fee');
    const change = noteValue - amount;
    if (change === 0n) return { exact: true };
    const id = identity(walletPriv);
    const to = _evmAddr(recipient, 'sendUnwrap: recipient');
    const beHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
    const rChange = pool.deriveOpeningNonce(note.blinding, note.cx, 'sendunwrap-change-v1');
    const changeNk = '0x' + pool.deriveOpeningNonce(note.blinding, note.cx, 'sendunwrap-change-nk-v1').toString(16).padStart(64, '0');
    const changeOwner = pool.nkToOwner(changeNk);
    const built = _stealth.buildSendUnwrap({
      chainBinding: chainBindingHex(), asset: note.asset,
      note: { cx: note.cx, cy: note.cy, owner: note.owner, nk: note.secret, blinding: note.blinding, value: noteValue, leafIndex: Number(note.leafIndex), path: note.path, secret: note.secret },
      recipient: to, payout, fee, opDeadline: coarseDeadline(ttl),
      change: [{ value: change, blinding: rChange, owner: changeOwner }],
      spendRoot: note.root,
    });
    const changeOut = [{ value: change.toString(), blinding: beHex(rChange), secret: changeNk, asset: note.asset, owner: changeOwner, cx: built.change[0].cx, cy: built.change[0].cy, ownerPub: id.pubHex }];
    const changeLeaf = pool.leaf(note.asset, built.change[0].cx, built.change[0].cy, changeOwner);
    const ephRand = freshEph;
    const op = {
      chainBinding: built.chainBinding, spendRoot: built.spendRoot, asset: built.asset,
      input: built.input, recipient: built.recipient, payout: built.payout, fee: built.fee, opDeadline: built.opDeadline,
      pokR: built.pokR, pokZv: built.pokZv, pokZr: built.pokZr, change: built.change,
      rangeProof: built.rangeProof, kernel: { R: built.kernelR, z: built.kernelZ },
    };
    const out = { ...built, fee, payout, change, recipient: to, ticker };
    return { op, changeLeaf, changeOut, ephRand, out };
  }
  async function _sendUnwrapOnce({ note, walletPriv, recipient, amount, feeOpts, wait = true, waitOpts, selfSettle = null } = {}) {
    const x = await _sendUnwrapExit({ note, walletPriv, recipient, amount, feeOpts, selfSettle });
    if (x.exact) return unwrap({ note, walletPriv, recipient, feeOpts, wait, waitOpts, selfSettle });
    const { op, changeLeaf, changeOut, ephRand, out } = x;
    if (selfSettle) {
      const spec = { type: 'sendunwrap', op, leaves: [changeLeaf], outputs: changeOut };
      const sealed = guard.sealMemosForOutputs({ outputs: changeOut, ephRand });
      const proven = await relay.prove({ ...spec, memos: sealed }, waitOpts);
      if (proven.status === 'settled') return { ...out, jobId: proven.jobId, status: 'settled', txHash: proven.txHash || null };
      _proofFor(proven, [changeLeaf]);
      const memos = proven.memos || sealed;
      const sent = await selfSettle({ jobId: proven.jobId, publicValues: proven.publicValues, proof: proven.proof, memos });
      const checked = await relay.verifyEmittedMemos({ jobId: proven.jobId, status: 'settled', ...sent }, [changeLeaf], memos);
      return { ...out, jobId: proven.jobId, status: 'settled', txHash: checked.txHash, ...(checked.memoCheck ? { memoCheck: checked.memoCheck } : {}) };
    }
    const sub = await relay.submitOp({ type: 'sendunwrap', op, leaves: [changeLeaf], outputs: changeOut, ephRand }, waitOpts);
    const verifyMemos = async () => {
      let st = { jobId: sub.jobId, status: sub.status, txHash: sub.txHash || null };
      if (!st.txHash) {
        try { const rs = await relay.status(sub.jobId); if (rs) st = { ...st, status: rs.status || st.status, txHash: rs.txHash || null }; } catch { }
      }
      return relay.verifyEmittedMemos(st, [changeLeaf], sub.sealedMemos);
    };
    if (!wait) {
      if (sub.status === 'settled') {
        const early = await verifyMemos();
        return { ...out, jobId: sub.jobId, status: early.status, txHash: early.txHash || null, ...(early.memoCheck ? { memoCheck: early.memoCheck } : {}), verifyMemos };
      }
      return { ...out, jobId: sub.jobId, status: sub.status, memoCheck: { ok: null, reason: 'the settle has not landed yet — call verifyMemos() once it has' }, verifyMemos };
    }
    const st = await waitForExit({ walletPriv, note, jobId: sub.jobId, waitOpts }).catch((e) => { throw _sealedOpen(e, sub.sealedMemos, [changeLeaf]); });
    let landed = st;
    if (!landed.txHash && landed.status === 'settled') {
      try { const rs = await relay.status(sub.jobId); if (rs && rs.txHash) landed = { ...landed, txHash: rs.txHash }; } catch { }
    }
    const checked = await relay.verifyEmittedMemos(landed, [changeLeaf], sub.sealedMemos);
    return { ...out, jobId: sub.jobId, status: checked.status, txHash: checked.txHash, ...(checked.memoCheck ? { memoCheck: checked.memoCheck } : {}) };
  }

  const CDP_SPENT_SLOT = 163n;
  async function recoverCdpPositions({ walletPriv, events, cdpCfg = {} } = {}) {
    const controller = cfg.collateralEngine;
    if (!controller) return { positions: [], skipped: 'no collateral engine configured' };
    const evs = events || await fetchEvents({ include: ['cdp'] });
    const positionEvents = evs.filter((e) => e && e.type === 'CdpPositionInserted');
    if (!positionEvents.length) return { positions: [], positionEvents: 0 };
    const getTxInput = async (h) => { const t = await rpc('eth_getTransactionByHash', [h]); return t && t.input; };
    const leafOrder = positionEvents.map((e) => lc(e.leaf));
    const r = await recovery().walkCdpPositions({
      priv: identity(walletPriv).priv, controller, positionEvents, getTxInput,
      positionIndexOf: (leaf) => { const i = leafOrder.indexOf(lc(leaf)); return i < 0 ? null : i; }, ...cdpCfg,
    });
    const positions = [];
    for (const p of r.positions) {
      let spent = null;
      try { spent = await _mappingFlag(CDP_SPENT_SLOT, _cdp.positionNullifier(p.positionLeaf)); } catch { spent = null; }
      positions.push({ ...p, spent, live: spent == null ? null : !spent });
    }
    return { positions: positions.filter((p) => p.spent !== true), positionEvents: positionEvents.length, opened: r.allOpened.length, nextKeyNonce: r.nextKeyNonce, allOpened: r.allOpened, skipped: r.skipped || [] };
  }

  async function recover({ walletPriv, events, toBlock, deep = true, btcHistory = null, bridgeAmounts = [], cbtc = true, cdp = true, farm = true, locks = true } = {}) {
    if (!walletPriv) throw new Error('recover: walletPriv required');
    const head = events ? null : (toBlock == null || toBlock === 'latest' ? await headBlock() : (typeof toBlock === 'number' ? toBlock : parseInt(String(toBlock), 16)));
    const evs = events || withSavedMemos(await fetchEvents({ toBlock: head, include: ['wraps', 'cdp', 'bonds'] }));
    const st = await _scanNotes({ walletPriv, events: evs, deep, cbtc, btcHistory, bridgeAmounts });
    const d = { errors: { ...st.diag.errors } };
    const notes = [...st.notes];
    const cbtcNotes = notes.filter((n) => n.source === 'cbtc');

    let farmList = [];
    d.farm = { attempted: false };
    if (farm && cfg.farm && cfg.farm.manager) {
      d.farm = { attempted: true };
      try { farmList = await farmPositions({ walletPriv, events: evs, _scan: st, _diag: d.farm }); }
      catch (e) { d.errors.farm = String((e && e.message) || e); }
    }

    let sentLocks = [], receivedLocks = [];
    d.locks = { attempted: false, lockLeaves: 0, sent: 0, received: 0, unspentSent: 0 };
    if (locks) {
      try {
        const set = await scanLockSet({ events: evs, ...(head != null ? { toBlock: head } : {}) });
        d.locks = { attempted: true, lockLeaves: set.lockLeaves.length, verifiedAgainstPool: set.verified, locksWithoutMemo: set.lockMemos.filter((m) => !m).length };
        receivedLocks = await _flagSpentLocks(await _openReceivedLocks(walletPriv, set));
        sentLocks = await _openSentLocks(walletPriv, set);
        d.locks.sent = sentLocks.length; d.locks.received = receivedLocks.length;
        d.locks.unspentSent = sentLocks.filter((l) => l.spent === false).length;
        d.locks.sentSpentUnknown = sentLocks.filter((l) => l.spent == null).length;
      } catch (e) { d.errors.locks = String((e && e.message) || e); }
    }

    let cdpPositions = [], cdpOpened = [];
    d.cdp = { attempted: false };
    if (cdp && cfg.collateralEngine) {
      d.cdp = { attempted: true };
      try {
        const r = await recoverCdpPositions({ walletPriv, events: evs });
        cdpPositions = r.positions; cdpOpened = r.allOpened || []; Object.assign(d.cdp, { positionEvents: r.positionEvents || 0, found: r.positions.length, nextKeyNonce: r.nextKeyNonce ?? 0, skipped: r.skipped || [] });
      } catch (e) { d.errors.cdp = String((e && e.message) || e); }
    }

    d.derivedOutputs = { attempted: false, jobs: 0, found: 0 };
    try {
      const R = recovery();
      const known = new Set(st.owned.map((n) => lc(n.leaf)));
      const adopt = (list) => {
        const out = [];
        for (const n of list) {
          const lf = lc(n.leaf), leafIndex = st.slot.get(lf);
          if (leafIndex == null || known.has(lf)) continue;
          known.add(lf);
          const note = { value: BigInt(n.value), blinding: n.blinding, secret: n.secret, asset: n.asset, owner: n.owner, cx: n.cx, cy: n.cy, leaf: n.leaf, leafIndex, nullifier: pool.nativeNu(n.owner, n.secret, n.leaf), source: 'derived', role: n.role, roleIndex: n.index };
          st.owned.push(note); out.push(note);
          if (!st.spent.has(lc(note.nullifier))) notes.push({ ...note, path: st.tree.rootAndPath(leafIndex).path, root: st.root });
        }
        return out;
      };
      const jobs = [];
      if (cfg.farm && Array.isArray(d.farm.receipts)) {
        const bondedBy = new Map(evs.filter((e) => e && e.type === 'Bonded').map((e) => [lc(e.receipt), e]));
        const harvests = new Map();
        for (const e of evs) if (e && e.type === 'Harvested') { const k = lc(e.receipt); if (!harvests.has(k)) harvests.set(k, []); harvests.get(k).push(e); }
        for (const rc of d.farm.receipts) {
          const k = lc(rc.receiptLeaf), b = bondedBy.get(k);
          if (b) jobs.push({ anchor: rc.receiptLeaf, role: 'unbond', index: 0, assets: [rc.lpAsset], values: [BigInt(b.shares)] });
          (harvests.get(k) || []).forEach((e, i) => jobs.push({ anchor: rc.receiptLeaf, role: 'harvest', index: i, assets: [cfg.farm.rewardAsset], values: R.netCandidates(e.reward) }));
        }
      }
      for (const l of receivedLocks) jobs.push({ anchor: pool.nullifier(l.leaf), role: 'claim', index: 0, assets: [l.asset], values: R.netCandidates(l.amount) });
      for (const l of sentLocks) jobs.push({ anchor: pool.nullifier(l.leaf), role: 'refund', index: 0, assets: [l.asset], values: R.netCandidates(l.amount) });
      for (const p of cdpOpened) {
        const anchor = _cdp.positionNullifier(p.positionLeaf);
        const legs = [...p.basket].sort((a, b) => (BigInt(a.asset) < BigInt(b.asset) ? -1 : BigInt(a.asset) > BigInt(b.asset) ? 1 : 0));
        legs.forEach((leg, i) => jobs.push({ anchor, role: 'cdpRelease', index: i, assets: [leg.asset], values: i === 0 ? R.netCandidates(leg.value) : [BigInt(leg.value)] }));
      }
      d.derivedOutputs = { attempted: jobs.length > 0, jobs: jobs.length, found: 0 };
      let frontier = adopt(R.walkDirectOutputs({ priv: identity(walletPriv).priv, jobs, isLeaf: (lf) => st.slot.has(lc(lf)), known }).found);
      d.derivedOutputs.found = frontier.length;
      const getTxInput = async (h) => { const t = await rpc('eth_getTransactionByHash', [h]); return t && t.input; };
      for (let round = 0; deep && frontier.length && round < 4; round++) {
        const w = await R.walkDerivedOutputs({
          priv: identity(walletPriv).priv, parents: frontier, tx: st.tx, knownLeaves: known, getTxInput,
          assets: _knownAssets(st.owned), lpShareOf: (pid) => _lp.lpShareId(pid),
        });
        frontier = adopt(w.found);
        d.derivedOutputs.found += frontier.length;
      }
      notes.sort((a, b) => a.leafIndex - b.leafIndex);
      st.diag.unattributedEmptyLeaves = st.leaves.filter((l) => l && (!l.memo || l.memo === '0x') && !known.has(lc(l.leaf))).map((l) => ({ leafIndex: l.leafIndex, leaf: l.leaf }));
    } catch (e) { d.errors.derivedOutputs = String((e && e.message) || e); }

    const src = (k) => notes.filter((n) => n.source === k).length;
    d.notes = {
      leaves: st.diag.leaves, unspent: notes.length, viaMemo: notes.filter((n) => !n.source).length, viaWrapWalk: src('wrap'), viaChangeWalk: src('change'),
      inboundUnverified: notes.filter((n) => n.inboundUnverified).length,
      viaBridgeMintWalk: src('bridge-mint'), viaCbtcScan: src('cbtc'), viaDerivedOutputs: src('derived'),
      pendingWraps: st.diag.wrap.pending.length,
      derivedAlreadySpent: st.owned.filter((n) => n.source && st.spent.has(lc(n.nullifier))).map((n) => ({ leafIndex: n.leafIndex, source: n.source })),
      emptyMemoLeavesNotAttributed: st.diag.unattributedEmptyLeaves.length,
    };
    d.wrap = st.diag.wrap; d.cbtc = st.diag.cbtc; d.bridge = st.diag.bridge; d.change = st.diag.change; d.derived = st.diag.derived;
    d.coverage = {
      notes: {
        memo: true,
        wrapWalk: !d.errors.wrap && !(d.wrap.truncated || []).length,
        changeWalk: deep && !d.errors.change && !(d.change && d.change.skipped && d.change.skipped.length),
        derivedOutputs: deep && !d.errors.derived && !d.errors.derivedOutputs && !(d.derived && d.derived.skipped && d.derived.skipped.length),
        bridgeMintWalk: !d.errors.bridge && !(d.bridge && d.bridge.unsearchedLeaves > 0),
        cbtcScan: cbtc && d.cbtc.attempted ? !d.errors.cbtc : (cbtc ? 'not needed' : false),
      },
      farmPositions: { derived: d.farm.attempted && !d.errors.farm, needsImportedRecord: 'positions opened under a key not derived from this wallet — importFarmPosition(record)' },
      stealthLocks: { sent: d.locks.attempted && !d.errors.locks, received: d.locks.attempted && !d.errors.locks },
      cdpPositions: { derived: d.cdp.attempted && !d.errors.cdp && !(d.cdp.skipped || []).length, needsSavedRecord: 'positions opened under a key not derived from this wallet' },
      complete: Object.keys(d.errors).length === 0
        && !(d.change && d.change.skipped && d.change.skipped.length)
        && !(d.derived && d.derived.skipped && d.derived.skipped.length)
        && !(d.cdp && d.cdp.skipped && d.cdp.skipped.length)
        && !(d.bridge && d.bridge.unsearchedLeaves > 0),
      skipped: {
        bridgeLeaves: (d.bridge && d.bridge.unsearchedLeaves) || 0,
        change: (d.change && d.change.skipped) || [],
        derived: (d.derived && d.derived.skipped) || [],
        cdp: (d.cdp && d.cdp.skipped) || [],
      },
    };
    d.unresolved = {
      notes: 'empty-memo leaves no wallet channel explained (other holders\' seed-derived notes, or notes outside the derivation windows): ' + st.diag.unattributedEmptyLeaves.length,
      pendingWraps: st.diag.wrap.pending, changeSkipped: st.diag.change.skipped,
      farmBondedNotDerived: d.farm.bondedNotDerived ?? null,
    };
    return { notes, farmPositions: farmList, sentLocks, receivedLocks, cbtc: cbtcNotes, cdpPositions, diagnostics: d };
  }

  const _tacAirdrop = makeTacAirdrop({
    chainId: cfg.chainId, keccak256, fetchImpl: _fetch,
    call: makeAirdropRpcCall({ rpcs: cfg.rpcs, fetchImpl: _fetch }),
    ux: { cfg, assetByTicker, buildWrap, nextWrapIndex, submitWrapSettle },
  });

  return { cfg, assets: _poolAssets, assetByTicker, addAsset, externalAsset, externalAssets, readAsset, registerTokenCall, tokenTicker, registeredTokens, knownRegistrations, pooledTokens, lpShareId: (poolId) => String(_lp.lpShareId(poolId)).toLowerCase(), account, identity, rpc, ownRpc, ownEthCall: ownCall, useWallet: (get) => { _walletGet = typeof get === 'function' ? get : null; }, ethCall, fetchEvents, balance, poolStatsFromEvents, tickerOf, poolTickerOf,
    deriveOutput, receiveCode, parseReceiveCode, buildWrap, buildShareWrap, nextShareIndex, releaseShareIndex, shareDeposits, nextWrapIndex, warmWrapLogs, releaseWrapIndex, wrap, submitWrapSettle, buildRouterWrap, routerWrap, routerConfigured, buildWrapTransferOp, wrapAndSend, wrapAndMintCusdCall, resumeWrapAndSend, proveWrap, wrapProofFits, wrapSettleCall, sendPreparedTx, buildTransferOp, transfer, stealthSend, scanStealthLocks, scanLockSet, lockReaders, readTxs, stealthClaim, stealthRefund, stealthLockPosition, forgetLockSet, crossOut, payInvoice, quoteUnwrapFee, ladderFee: _ladderFee, poolLeafCount, refreshFarmPending, holderFeeBps, setPublicTacHeld, quoteTransferFee, quoteOpFee: gasAwareMinFee, feeUsdFor, relayFeeEligible, buildUnwrap, unwrap, sendUnwrap, sendUnwrapExitOp: _sendUnwrapExit, exitAhead, exitAheadSend, exitForAnyone, watchSpent, cutForAnyone, lockForAnyone, addBridgeAmountHint, buildAttestMeta, chainBindingHex,
    settleFromAccount, erc2612Nonce: _erc2612Nonce, waitReceipt: _waitReceipt, poolReserves, poolFeeApr, poolCurrentRoot, sameRoot, routePoolId, quoteRoute, route, routeMoved, swapRetry, routeAhead, routeAheadSend, transferAhead, transferAheadSend, stealthSendAhead, stealthSendAheadSend, swapBatched, swapBatchPending, swapBatchFlush, lpBondPosition, buildLpBondOp, lpBond, farmProgram, farmBond, farmPositions, importFarmPosition, lpBondRecord, keepFarmPosition, recoverSoloFarmPositions, decodeCdpMints: (pv) => recovery().decodeCdpFields(pv).mints, recover, recoverCdpPositions, scanSentLocks, farmHarvest, farmUnbond, farmRedeem, buildFastlaneExitOp, fastlaneExit, lpAdd, lpRemove, quoteLpAdd, wrapLp, wrapSwap, buildWrapSwap, submitWrapSwap, proveWrapSwap, ensureExactNote, mintCbtc, defiActions, cdp: _cdp, cdpPositionTree, submitSettle, settleCalldata,
    cbtcLockState, syncCbtcLockReservations, cbtcBonds, forgetKeys: forget,
    relay, indexer, evmLog, evmTx, pool, memo, router: _router, stealth: _stealth, bridgeMint: _bridgeMint, bridgeBurn: _bridgeBurn, bridgeBurnToPool, airdrop: _airdrop, tacAirdrop: _tacAirdrop, lockScan: _lockScan };
}
