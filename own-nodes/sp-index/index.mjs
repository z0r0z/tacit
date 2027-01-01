// Silent-payment tweak index (BIP-352). For every block it publishes, per
// transaction with at least one taproot output, the public tweak data
// input_hash·A_sum (33-byte compressed) and that transaction's taproot outputs.
// A wallet multiplies each tweak by its own scan key and compares outputs
// locally, so the index never learns which outputs, if any, belong to whom.
// Eligibility and the tweak come from dapp/bip352.js, the same code the wallet
// runs.
//
// Mainnet only, read from our own bitcoind (getblock verbosity 3, which carries each input's prevout). Runs beside it (own-nodes/docker-compose.yml);
// nothing to install: node:sqlite is the store.
//
// Env:
//   BTC_RPC_URL       bitcoind JSON-RPC; BTC_RPC_USER / BTC_RPC_PASS, or credentials in the URL
//   SP_DB             SQLite file (default /data/index-v2.db)
//   START_HEIGHT      first height indexed on an empty database (default tip - 1000)
//   MIN_SATS          transactions with no taproot output of at least this are left out (default 547: 546 and under is the dust that carries inscriptions and tokens)
//   REORG_DEPTH       deepest rollback attempted before halting (default 100)
//   POLL_SECS         tip poll interval (default 30)
//   PREFETCH          blocks read and worked out ahead, each in a thread of its own (default 4), so the HTTP side never waits for one
//   PORT              HTTP port (default 10000)
//
// HTTP (GET, CORS *):
//   /health                  { ok, network, height, source }
//   /sp/tip                  { network, height, hash, time, startHeight }
//   /sp/tweaks?from=&to=     { tip, blocks: [{ height, hash, time, tweaks: [{ txid, tweak, outputs: [{ vout, xonly, value }] }] }] }, at most 100 blocks;
//                            a transaction whose taproot outputs have all been spent is left out

import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { bip352PublicTweakFromEsploraTx } from '../../dapp/bip352.js';

const log = (...a) => console.log(`[sp-index ${new Date().toISOString()}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bytesToHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const RANGE_MAX = 100;

export const MIN_SATS = 547;

// ---------------------------------------------------------------- tweaks

// Esplora-shaped tx → index entry, or null when the tx has no taproot output
// or contributes no tweak (coinbase, witness v2+ input, no eligible key).
export function tweakEntryForTx(tx, minSats = MIN_SATS) {
  const outputs = [];
  (tx.vout || []).forEach((o, vout) => {
    const spk = o.scriptpubkey || '';
    if (spk.length === 68 && spk.startsWith('5120')) outputs.push({ vout, xonly: spk.slice(4), value: Number(o.value) });
  });
  // By transaction, not by output: a receiver looks for its payments in order, so a small one must not go missing ahead of a larger one.
  if (!outputs.some((o) => o.value >= minSats)) return null;
  let tweak;
  try { tweak = bip352PublicTweakFromEsploraTx(tx); } catch { return null; }
  if (!tweak) return null;
  return { txid: tx.txid, tweak: bytesToHex(tweak), outputs };
}

export function computeBlockTweaks(txs, minSats = MIN_SATS) {
  const out = [];
  for (const tx of txs) {
    const e = tweakEntryForTx(tx, minSats);
    if (e) out.push(e);
  }
  return out;
}

// The taproot outputs a block spends, as txid:vout.
export function blockSpends(txs) {
  const out = [];
  for (const tx of txs) for (const v of tx.vin || []) if (/^5120[0-9a-f]{64}$/.test(v.prevout?.scriptpubkey || '')) out.push(`${v.txid}:${v.vout}`);
  return out;
}

// ---------------------------------------------------------------- source

// bitcoind: getblock verbosity 3 includes each input's prevout.
export function makeRpcSource({ url, user, pass, fetchImpl = fetch } = {}) {
  const u = new URL(url);
  const auth = user || u.username ? Buffer.from(`${decodeURIComponent(user || u.username)}:${decodeURIComponent(pass || u.password)}`).toString('base64') : null;
  u.username = ''; u.password = '';
  let id = 0;
  async function rpc(method, params = []) {
    let last;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const r = await fetchImpl(u.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Basic ${auth}` } : {}) },
          body: JSON.stringify({ jsonrpc: '1.0', id: ++id, method, params }),
          signal: AbortSignal.timeout(120_000),
        });
        const j = await r.json();
        if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message}`), { rpc: true, missing: j.error.code === -8 });
        return j.result;
      } catch (e) { if (e.rpc) throw e; last = e; }
      await sleep(1000 * 2 ** attempt);
    }
    throw last;
  }
  const sats = (btc) => Math.round(Number(btc) * 1e8);
  return {
    name: 'bitcoind',
    tipHeight: () => rpc('getblockcount'),
    blockHash: (h) => rpc('getblockhash', [h]),
    async block(hash) {
      const b = await rpc('getblock', [hash, 3]);
      const txs = b.tx.map((t) => ({
        txid: t.txid,
        vin: t.vin.map((v) => v.coinbase ? { is_coinbase: true, txid: '00'.repeat(32), vout: 0xffffffff } : {
          txid: v.txid, vout: v.vout,
          scriptsig: v.scriptSig?.hex || '',
          witness: v.txinwitness || [],
          prevout: { scriptpubkey: v.prevout?.scriptPubKey?.hex || '' },
        }),
        vout: t.vout.map((o) => ({ scriptpubkey: o.scriptPubKey.hex, value: sats(o.value) })),
      }));
      return { hash: b.hash, height: b.height, prev: b.previousblockhash || null, time: b.time, txs };
    },
  };
}

// ---------------------------------------------------------------- store

// Database: node:sqlite's DatabaseSync, or anything with its exec and prepare (a test passes better-sqlite3).
// What is served is a block's tweaks less the transactions whose taproot outputs (of minSats or more) have all been spent since: most are within days, and a wallet has
// nothing to gain from finding them. `live` holds that text, made when it is first asked for and dropped when a later block spends from it.
export function openStore(file, Database, { minSats = MIN_SATS } = {}) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS blocks (
      height INTEGER PRIMARY KEY, hash TEXT NOT NULL, prev TEXT, time INTEGER, tweaks TEXT NOT NULL, live TEXT);
    CREATE TABLE IF NOT EXISTS outs (op TEXT PRIMARY KEY, height INTEGER NOT NULL, spent INTEGER) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS outs_height ON outs (height);
    CREATE INDEX IF NOT EXISTS outs_spent ON outs (spent) WHERE spent IS NOT NULL;
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `);
  const q = {
    top: db.prepare('SELECT height, hash, time FROM blocks ORDER BY height DESC LIMIT 1'),
    get: db.prepare('SELECT * FROM blocks WHERE height = ?'),
    range: db.prepare('SELECT * FROM blocks WHERE height BETWEEN ? AND ? ORDER BY height'),
    put: db.prepare('INSERT OR REPLACE INTO blocks (height, hash, prev, time, tweaks) VALUES (?, ?, ?, ?, ?)'),
    del: db.prepare('DELETE FROM blocks WHERE height >= ?'),
    addOut: db.prepare('INSERT OR REPLACE INTO outs (op, height, spent) VALUES (?, ?, NULL)'),
    outAt: db.prepare('SELECT height FROM outs WHERE op = ?'),
    spend: db.prepare('UPDATE outs SET spent = ? WHERE op = ?'),
    spentIn: db.prepare('SELECT op FROM outs WHERE height = ? AND spent IS NOT NULL'),
    stale: db.prepare('UPDATE blocks SET live = NULL WHERE height = ?'),
    setLive: db.prepare('UPDATE blocks SET live = ? WHERE height = ?'),
    unspendStale: db.prepare('UPDATE blocks SET live = NULL WHERE height IN (SELECT DISTINCT height FROM outs WHERE spent >= ?)'),
    unspend: db.prepare('UPDATE outs SET spent = NULL WHERE spent >= ?'),
    delOuts: db.prepare('DELETE FROM outs WHERE height >= ?'),
    getMeta: db.prepare('SELECT v FROM meta WHERE k = ?'),
    setMeta: db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)'),
  };
  const all = (fn) => { db.exec('BEGIN'); try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const live = (r) => {
    if (r.live != null) return r.live;
    const spent = new Set(q.spentIn.all(r.height).map((o) => o.op));
    const text = JSON.stringify(JSON.parse(r.tweaks).filter((e) => e.outputs.some((o) => o.value >= minSats && !spent.has(`${e.txid}:${o.vout}`))));
    q.setLive.run(text, r.height);
    return text;
  };
  const row = (r) => r && { height: r.height, hash: r.hash, time: r.time, tweaks: JSON.parse(r.tweaks) };
  return {
    db,
    top: () => q.top.get() || null,
    get: (h) => row(q.get.get(h)),
    range: (a, b) => q.range.all(a, b).map(row),
    // as JSON text, straight from the stored column, without what has been spent
    rangeJson: (a, b) => `[${q.range.all(a, b).map((r) => `{"height":${r.height},"hash":${JSON.stringify(r.hash)},"time":${r.time ?? null},"tweaks":${live(r)}}`).join(',')}]`,
    put: (b) => all(() => {
      q.put.run(b.height, b.hash, b.prev, b.time, JSON.stringify(b.tweaks));
      for (const e of b.tweaks) for (const o of e.outputs) q.addOut.run(`${e.txid}:${o.vout}`, b.height);
      const touched = new Set();
      for (const op of b.spends || []) { const at = q.outAt.get(op); if (at) { q.spend.run(b.height, op); touched.add(at.height); } }
      for (const at of touched) q.stale.run(at);
    }),
    rollbackFrom: (h) => all(() => { q.unspendStale.run(h); q.unspend.run(h); q.delOuts.run(h); q.del.run(h); }),
    meta: (k) => q.getMeta.get(k)?.v ?? null,
    setMeta: (k, v) => q.setMeta.run(k, String(v)),
  };
}

// ---------------------------------------------------------------- indexer

export function createIndexer({ source, store, startHeight = null, reorgDepth = 100, prefetch = 4, minSats = MIN_SATS }) {
  let halted = null;
  async function start() {
    let s = store.meta('startHeight');
    if (s === null) {
      const h = Number.isInteger(startHeight) ? startHeight : Math.max(0, (await source.tipHeight()) - 1000);
      store.setMeta('startHeight', h);
      s = h;
    }
    return Number(s);
  }
  // Roll back while the stored top no longer matches the chain.
  async function reconcile() {
    for (let depth = 0; ; depth++) {
      const top = store.top();
      if (!top) return;
      // Only "no such height" means the chain is shorter now. A node that is restarting or unreachable throws, and nothing is dropped.
      const hash = await source.blockHash(top.height).catch((e) => { if (e.missing) return null; throw e; });
      if (hash === top.hash) return;
      if (depth >= reorgDepth) { halted = `reorg deeper than ${reorgDepth} at ${top.height}`; throw new Error(halted); }
      log(`reorg: dropping ${top.height} ${top.hash.slice(0, 16)}…`);
      store.rollbackFrom(top.height);
    }
  }
  const fetchHeight = async (h) => {
    const hash = await source.blockHash(h);
    const b = await source.block(hash);
    if (b.height !== h || b.hash !== hash) throw new Error(`block ${h}: source returned ${b.height} ${b.hash}`);
    return b;
  };
  // Store one fetched block; returns false when it does not extend the stored chain.
  function commit(h, b) {
    const below = store.get(h - 1);
    if (below && b.prev !== below.hash) return false;
    store.put({ height: h, hash: b.hash, prev: b.prev, time: b.time, tweaks: b.tweaks || computeBlockTweaks(b.txs, minSats), spends: b.spends || blockSpends(b.txs) });
    return true;
  }
  // Blocks are fetched `prefetch` ahead in parallel and committed strictly in height order.
  async function step({ maxBlocks = Infinity } = {}) {
    const startH = await start();
    await reconcile();
    const tip = await source.tipHeight();
    let h = (store.top()?.height ?? startH - 1) + 1;
    let n = 0;
    const pending = new Map();
    while (h <= tip && n < maxBlocks) {
      for (let k = h; k < h + prefetch && k <= tip; k++) {
        if (!pending.has(k)) pending.set(k, fetchHeight(k).then((b) => ({ b }), (err) => ({ err })));
      }
      const r = await pending.get(h);
      pending.delete(h);
      if (r.err) throw r.err;
      if (!commit(h, r.b)) {
        pending.clear();
        await reconcile();
        h = (store.top()?.height ?? startH - 1) + 1;
        continue;
      }
      if (h % 50 === 0 || h === tip) log(`indexed ${h}/${tip}`);
      h++; n++;
    }
    return n;
  }
  return { start, step, reconcile, halted: () => halted };
}

// ---------------------------------------------------------------- http

export function createHandler({ store }) {
  const tipInfo = () => {
    const top = store.top();
    return { network: 'mainnet', height: top ? top.height : null, hash: top ? top.hash : null, time: top ? top.time : null, startHeight: Number(store.meta('startHeight') ?? 0) };
  };
  return (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': '*', 'Access-Control-Max-Age': '86400' });
      return res.end();
    }
    if (req.method !== 'GET') return send(405, { error: 'GET only' });
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { return send(400, { error: 'bad request' }); }
    const p = url.pathname.replace(/\/+$/, '') || '/';
    if (p === '/health' || p === '/') { const t = tipInfo(); return send(200, { ok: t.height !== null, height: t.height, startHeight: t.startHeight }); }
    if (p === '/sp/tip') return send(200, tipInfo());
    if (p === '/sp/tweaks') {
      const from = Number(url.searchParams.get('from'));
      const to = Number(url.searchParams.get('to'));
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) return send(400, { error: 'from and to must be integers, from <= to' });
      if (to - from + 1 > RANGE_MAX) return send(400, { error: `at most ${RANGE_MAX} blocks per request` });
      return send(200, `{"tip":${tipInfo().height},"blocks":${store.rangeJson(from, to)}}`);
    }
    return send(404, { error: 'not found' });
  };
}

// ---------------------------------------------------------------- main

export function configFromEnv(env = process.env) {
  const int = (v) => (v === undefined || v === '' ? null : Number.isInteger(Number(v)) ? Number(v) : null);
  if (!env.BTC_RPC_URL) throw new Error('BTC_RPC_URL is required');
  return {
    rpcUrl: env.BTC_RPC_URL,
    rpcUser: env.BTC_RPC_USER || null,
    rpcPass: env.BTC_RPC_PASS || null,
    db: env.SP_DB || '/data/index-v2.db',
    startHeight: int(env.START_HEIGHT),
    minSats: int(env.MIN_SATS) ?? MIN_SATS,
    reorgDepth: int(env.REORG_DEPTH) ?? 100,
    pollSecs: int(env.POLL_SECS) ?? 30,
    prefetch: Math.max(1, int(env.PREFETCH) ?? 4),
    port: int(env.PORT) ?? 10000,
  };
}

// The source, with each block read and worked out in one of n threads: a block answers with its tweaks, and its transactions stay in the thread.
function threaded(source, cfg) {
  let id = 0, turn = 0;
  const jobs = new Map();
  const threads = Array.from({ length: cfg.prefetch }, () => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: cfg });
    w.on('message', ({ id: k, block, error }) => { const j = jobs.get(k); jobs.delete(k); if (error) j.fail(new Error(error)); else j.done(block); });
    w.on('error', (e) => { console.error(e); process.exit(1); });      // the container starts again
    return w;
  });
  return { ...source, block: (hash) => new Promise((done, fail) => { jobs.set(++id, { done, fail }); threads[turn++ % threads.length].postMessage({ id, hash }); }) };
}

function thread(cfg) {
  const source = makeRpcSource({ url: cfg.rpcUrl, user: cfg.rpcUser, pass: cfg.rpcPass });
  parentPort.on('message', async ({ id, hash }) => {
    try { const { txs, ...b } = await source.block(hash); parentPort.postMessage({ id, block: { ...b, tweaks: computeBlockTweaks(txs, cfg.minSats), spends: blockSpends(txs) } }); }
    catch (e) { parentPort.postMessage({ id, error: e.message }); }
  });
}

async function main() {
  const cfg = configFromEnv();
  const { DatabaseSync } = await import('node:sqlite');
  const source = threaded(makeRpcSource({ url: cfg.rpcUrl, user: cfg.rpcUser, pass: cfg.rpcPass }), cfg);
  const store = openStore(cfg.db, DatabaseSync, { minSats: cfg.minSats });
  const ix = createIndexer({ source, store, startHeight: cfg.startHeight, reorgDepth: cfg.reorgDepth, prefetch: cfg.prefetch, minSats: cfg.minSats });
  createServer(createHandler({ store })).listen(cfg.port, () => log(`mainnet, listening on ${cfg.port}`));
  for (;;) {
    try { await ix.step(); }
    catch (e) {
      log('step failed:', e.message);
      if (ix.halted()) { log('halted:', ix.halted()); return; }
    }
    await sleep(cfg.pollSecs * 1000);
  }
}

if (!isMainThread) { if (workerData?.rpcUrl) thread(workerData); }
else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
