#!/usr/bin/env node
// Writes dapp/shop/shelf-snapshot.json: the vanity shop's shelf folded up to a settled block, so the shop page starts from it and reads only the blocks after it (see the snapshot
// section of dapp/shop/shelf.js). It reads the shop's events (Listed, Unlisted, Sold, Kept) from the block after the last snapshot (or the shop's first block), folds them with the
// page's own code, and with --check asks the shop for each listing at the snapshot's block and fails when one differs. Run it after a listing batch lands, or now and then: a
// snapshot that is behind only makes the page read more blocks, it never makes the page wrong. The API's cron keeps the same snapshot current (worker/src/shop-shelf.js, GET /shop/shelf)
// and the page prefers whichever is newer, so this file is only the fallback for when the API does not answer: it needs refreshing rarely.
//
//   node tools/vanity-shop-snapshot.mjs [--rpc https://rpc.mevblocker.io] [--out dapp/shop/shelf-snapshot.json] [--lag 64] [--chunk 9999] [--check] [--fresh]
//
// --rpc must serve old logs in ranges of --chunk blocks (a node that refuses a range is asked for half of it). --fresh ignores the existing file and reads from the shop's first block.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SHOP, FROM_BLOCK, TOPICS, shelfSnapshot, validSnapshot, logsFromSnapshot, listingsData, decodeListing } from '../dapp/shop/shelf.js';

const hex = (n) => '0x' + n.toString(16);

// A reply that is not JSON (a rate limit page, a gateway error) is tried again after a wait; only a JSON-RPC error is the node's answer, and the caller may split a range on it.
export const makeRpc = (url, fetchImpl = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms))) => async (method, params) => {
  let last = null;
  for (let i = 0; i < 5; i++) {
    try {
      const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const j = await r.json();
      if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message}`), { rpcError: true });
      return j.result;
    } catch (e) {
      if (e.rpcError) throw e;
      last = e; await wait(1500 * (i + 1));
    }
  }
  throw new Error(`${method}: no usable reply from the node (${last?.message})`);
};

// The shop's logs from `from` to `to`, in ranges of `chunk` blocks; a range the node refuses is split, down to 50 blocks.
export async function readLogs(rpc, from, to, chunk = 9999) {
  const out = [];
  const range = async (a, b) => {
    try { out.push(...await rpc('eth_getLogs', [{ address: SHOP, fromBlock: hex(a), toBlock: hex(b), topics: [Object.values(TOPICS)] }])); }
    catch (e) {
      if (!e.rpcError || b - a < 50) throw e;       // only the node's own refusal of a range is answered by a shorter one
      const mid = Math.floor((a + b) / 2);
      await range(a, mid); await range(mid + 1, b);
    }
  };
  for (let a = from; a <= to; a += chunk) await range(a, Math.min(a + chunk - 1, to));
  return out;
}

// prev: the last snapshot (or null). -> the new snapshot, to `head - lag`.
export async function buildSnapshot({ rpc, prev = null, lag = 64, chunk = 9999, head = null }) {
  const tip = head ?? Number(BigInt(await rpc('eth_blockNumber', [])));
  const to = tip - lag;
  if (prev && prev.to >= to) return prev;
  const from = prev ? prev.to + 1 : FROM_BLOCK;
  const logs = [...(prev ? logsFromSnapshot(prev) : []), ...await readLogs(rpc, from, to, chunk)];
  return shelfSnapshot(logs, to);
}

// Each listing in the snapshot, asked of the shop at the snapshot's own block: -> the ids whose price or nonce differs
export async function checkSnapshot(rpc, snap) {
  const bad = [];
  for (const x of snap.listed) {
    const h = await rpc('eth_call', [{ to: SHOP, data: listingsData(x.id) }, hex(snap.to)]);
    const l = decodeListing(h);
    if (!l || l.price !== BigInt(x.price) || l.nonce !== x.nonce) bad.push(x.id);
  }
  return bad;
}

export async function main(argv, out = console.log) {
  const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
  const file = opt('out', fileURLToPath(new URL('../dapp/shop/shelf-snapshot.json', import.meta.url)));
  const rpc = makeRpc(opt('rpc', 'https://rpc.mevblocker.io'));
  const prev = !argv.includes('--fresh') && existsSync(file) ? validSnapshot(JSON.parse(readFileSync(file, 'utf8'))) : null;
  const snap = await buildSnapshot({ rpc, prev, lag: Number(opt('lag', 64)), chunk: Number(opt('chunk', 9999)) });
  if (!validSnapshot(snap)) throw new Error('the snapshot built is not one the page would take');
  if (argv.includes('--check')) {
    const bad = await checkSnapshot(rpc, snap);
    if (bad.length) { out(`${bad.length} listing(s) differ from the shop at block ${snap.to}: ${bad.slice(0, 5).join(' ')}`); process.exitCode = 1; return snap; }
    out(`checked: all ${snap.listed.length} listings equal the shop's at block ${snap.to}`);
  }
  writeFileSync(file, JSON.stringify(snap) + '\n');
  out(`${file}: block ${snap.to}${prev ? ` (was ${prev.to})` : ''}, ${snap.listed.length} on the shelf, ${snap.sold.length} sold`);
  return snap;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
}
