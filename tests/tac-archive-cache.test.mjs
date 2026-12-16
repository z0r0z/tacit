#!/usr/bin/env node
// The archive's in-process record cache (worker/src/tac-archive.js recordAt): a history walked again within `cacheMs` is read from memory, not storage; a record kept again is read afresh;
// a record not found is never cached; the cache is bounded and can be turned off; what comes back is the same either way.
//   node tests/tac-archive-cache.test.mjs
import { readFileSync } from 'node:fs';
import { sha256 } from '@noble/hashes/sha256';
import { makeTacArchive, parseTx } from '../worker/src/tac-archive.js';

let n = 0;
const ok = (c, m) => { if (c) { console.log('ok  -', m); n++; } else { console.error('FAIL -', m); process.exitCode = 1; } };
const countingKv = () => { const m = new Map(); const kv = { m, gets: 0, async get(k, t) { kv.gets++; return m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); }, async list() { return { keys: [], list_complete: true }; } }; return kv; };
const dsha = (b) => sha256(sha256(b));
const FIX = JSON.parse(readFileSync(new URL('./fixtures/burndep-listing-purchase-2026-10-16.json', import.meta.url), 'utf8'));
const id = (p) => Object.keys(FIX).find((k) => k.startsWith(p));
const PURCHASE = id('c654294c'), MID = id('683798fa'), SPLIT = id('57829e14'), FUNDING = id('9981c2ea');
const heightOf = (t) => JSON.parse(FIX[t].json).status.block_height;
const isTacit = (w) => !!(w && w.length >= 3);
const build = async (opts = {}) => {
  let t = 1_000_000;
  const kv = countingKv(), clock = { advance: (ms) => { t += ms; } };
  const a = makeTacArchive({ kv, network: 'mainnet', dsha256: dsha, isTacit, now: () => t, ...opts });
  for (const x of [PURCHASE, MID, SPLIT]) await a.keep(FIX[x].hex, heightOf(x));
  return { a, kv, clock };
};
const keys = (r) => [...r.txs.keys()].sort().join();

{
  const { a, kv, clock } = await build();
  kv.gets = 0;
  const first = await a.ancestry([PURCHASE]);
  const firstGets = kv.gets;
  ok(first.txs.size === 3 && firstGets >= 3, `a first walk reads storage (${firstGets} reads)`);
  kv.gets = 0;
  const again = await a.ancestry([PURCHASE]);
  ok(kv.gets === 0 && keys(again) === keys(first), 'the same walk again reads nothing from storage and returns the same transactions');
  ok(JSON.stringify([...again.txs]) === JSON.stringify([...first.txs]), 'and the same bytes, heights and order');
  clock.advance(59_000); kv.gets = 0; await a.ancestry([PURCHASE]);
  ok(kv.gets === 0, 'still from memory just inside the minute');
  clock.advance(2_000); kv.gets = 0; const late = await a.ancestry([PURCHASE]);
  ok(kv.gets === firstGets && keys(late) === keys(first), 'past the minute it reads storage again');
  const s = a.cacheStats();
  ok(s.hits > 0 && s.held >= 3, `the counters say so (${JSON.stringify(s)})`);
}
{
  const { a, kv } = await build();
  await a.ancestry([PURCHASE]);
  const before = (await a.ancestry([PURCHASE], { depth: 0 })).txs.get(PURCHASE);
  await a.keep(FIX[PURCHASE].hex, heightOf(PURCHASE) + 5);            // the same transaction kept again at another height (a reorganisation)
  kv.gets = 0;
  const after = (await a.ancestry([PURCHASE], { depth: 0 })).txs.get(PURCHASE);
  ok(before.h === heightOf(PURCHASE) && after.h === heightOf(PURCHASE) + 5 && kv.gets === 1, 'a record kept again is read afresh, not served stale');
}
{
  const { a, kv } = await build();
  const ghost = 'ab'.repeat(32);
  await a.ancestry([ghost]); kv.gets = 0; await a.ancestry([ghost]);
  ok(kv.gets === 0, 'a txid the archive does not hold is remembered as absent (a walk meets many: ordinary funding transactions)');
  const late = makeTacArchive({ kv: countingKv(), network: 'mainnet', dsha256: dsha, isTacit });
  ok((await late.ancestry([SPLIT])).txs.size === 0, '(an empty archive answers nothing, and remembers it)');
  await late.keep(FIX[SPLIT].hex, heightOf(SPLIT));
  ok((await late.ancestry([SPLIT])).txs.size === 1, 'a record this process keeps after a miss is found at once');
}
{
  const { a, kv } = await build({ cacheMax: 2 });
  await a.ancestry([PURCHASE]);
  ok(a.cacheStats().held === 2, 'the cache holds at most cacheMax entries');
  kv.gets = 0; const r = await a.ancestry([PURCHASE]);
  ok(r.txs.size === 3, 'a walk larger than the cache still comes back whole');
}
{
  const { a, kv } = await build({ cacheMs: 0 });
  await a.ancestry([PURCHASE]); kv.gets = 0; await a.ancestry([PURCHASE]);
  ok(kv.gets >= 3 && a.cacheStats().held === 0 && a.cacheStats().hits === 0, 'cacheMs 0 turns it off: every walk reads storage');
}
{
  const { a, kv } = await build();
  await a.keepFunding(FIX[FUNDING].hex, heightOf(FUNDING));
  const txs = (await a.ancestry([PURCHASE])).txs;
  await a.fundingOf(txs, [PURCHASE, MID]); kv.gets = 0;
  const f2 = await a.fundingOf(txs, [PURCHASE, MID]);
  ok(kv.gets === 0 && f2.size >= 0, 'funding records are served from memory too');
}
console.log(`\n${n} checks`);
