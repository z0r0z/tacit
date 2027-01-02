#!/usr/bin/env node
// What the stuck TAC loop reads and refuses to start with (fastbridge-lp/lib/stuck-live.mjs), offline (lib/stuck-daemon.mjs).
// Run: node tests/fastbridge-lp-stuck-live.test.mjs   (needs jsdom, as the other wallet tests; the wallet is loaded by worker-relay/src/lib/btc-pool-transparent.js)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { secp } from '../dapp/vendor/tacit-deps.min.js';
import { sim, hex, chain, pool, bridge, follow, book } from './lib/stuck-chain.mjs';
import { ASSET, tacit, person, note, fund, sell, settings, provider, mySales, turn, test, startStuck, makeNodeBtcChain, makeMemoryStore, done } from './lib/stuck-daemon.mjs';

await test('dry: the same look, and nothing is signed, listed or sent', async () => {
  const p = await provider('dry', { stuck: [100, 100], cfg: { mode: 'dry' } }), sent = chain.sent.length, listed = book.size, before = sim.cancels;
  for (let i = 0; i < 3; i++) await turn(p);
  assert.equal(chain.sent.length, sent); assert.equal(book.size, listed); assert.equal(sim.cancels, before); assert.equal(p.bridges().length, 0);
  assert.ok(p.logs.some((o) => /dry, nothing sent/.test(o.msg) && o.did.some((d) => d.offer)), 'it says what it would offer');
});
await test('a note a swap still uses is not offered, and a note gone from the address is forgotten', async () => {
  const p = await provider('busy', { stuck: [100, 100, 100] }), [a, b, c] = p.took;
  await p.swaps.put({ id: 'open', phase: 'locked', input: { txid: a.txid, vout: 0 } });
  chain.spends.set(`${b.txid}:0`, fund(person('else'), 1000));
  for (let i = 0; i < 4; i++) await turn(p);
  assert.deepEqual(mySales(p).map((s) => s.asset_outpoint.txid), [c.txid]);
});
await test('whether the bridge carries a lot is the bridge\'s own answer, asked only of what others have for sale', async () => {
  const { makeStuckIo } = await import('../fastbridge-lp/lib/stuck-live.mjs');
  const seller = person('asked-seller'), GONE = 'burndep-live-tracer: ' + 'cd'.repeat(32) + ' has no resolvable leaf (opcode 0x6d)', says = (t) => 'burndep-live-tracer: ' + 'cd'.repeat(32) + ` classified as '${t}', which is not a cxfer`;
  const lots = { followed: note(seller, 10), short: note(seller, 10), edge: note(seller, 10), over: note(seller, 10), deep: note(seller, 10), exit: note(seller, 10), trade: note(seller, 10), unread: note(seller, 10), old: note(seller, 10) };
  const set = { short: 3, edge: 255, over: 256, deep: 'burndep-live-tracer: provenance exceeded maxDepth (255)', exit: GONE, trade: says('swap_var'), unread: 'the service is busy' };
  for (const [k, v] of Object.entries(set)) bridge.verdict.set(`${lots[k].txid}:0`, v);
  follow(lots.old); bridge.followed.get(`${lots.old.txid}:0`).leaf = '0x' + '77'.repeat(32);
  follow(lots.followed); bridge.verdict.set(`${lots.followed.txid}:0`, GONE);   // followed wins over its history
  for (const n of Object.values(lots)) await sell(seller, n, 1900);
  const p = await provider('asked', { stuck: [100] }), btc = makeNodeBtcChain({ bases: ['https://mempool.space/api'], tacit, prims: p.who.prims, builder: {}, pool, secp, log: () => {} });
  const io = makeStuckIo({ cfg: {}, asset: ASSET, tacit, key: p.who.priv, pub: p.who.pub, script: hex(p.who.script), btc, swaps: p.swaps, kv: makeMemoryStore(), api: 'https://api.tacit.finance', network: 'mainnet', storage: globalThis.localStorage });
  const at = (n) => ({ txid: n.txid, vout: n.vout }), [mine0] = p.took;
  // a note neither held nor for sale (a trader's) is not asked about at all
  let before = bridge.traces; assert.equal(await io.trace(at(mine0)), null); assert.equal(await io.trace(at(lots.short)), null); assert.equal(bridge.traces, before, 'it asked about a note that is not its business');
  await io.notes(); await io.asks();
  const got = {}; for (const [k, n] of Object.entries(lots)) if (k !== 'old') got[k] = await io.trace(at(n));
  assert.deepEqual(got, { followed: { cls: 'clean', hops: 0 }, short: { cls: 'clean', hops: 3 }, edge: { cls: 'clean', hops: 255 }, over: { cls: 'long', hops: 256 }, deep: { cls: 'long', hops: 255 }, exit: { cls: 'pool', hops: null }, trade: { cls: 'other', hops: null }, unread: null });
  // one bound to another deployment is followed, and still not taken; a chain that cannot be read is an error, not an answer
  assert.deepEqual(await io.trace(at(lots.old)), { cls: 'clean', hops: 0 }, 'an older form: the purchase renews it');
  sim.noLeaves = true; tacit.bridgeUx(); const noForm = await io.trace(at(lots.followed)); sim.noLeaves = false; assert.equal(noForm, null, 'bound or not cannot be told');
  const tied = bridge.followed.get(`${lots.followed.txid}:0`).triple; tied[4] = 1; assert.deepEqual(await io.trace(at(lots.followed)), { cls: 'other', hops: null }, 'bound'); tied[4] = 0;
  const tx = chain.txs.get(lots.over.txid); chain.txs.delete(lots.over.txid); await assert.rejects(io.trace(at(lots.over))); chain.txs.set(lots.over.txid, tx);
  sim.noPool = true; await assert.rejects(io.trace(at(lots.over)), /reflection|not found|no persisted/i, 'a proof that cannot be read'); sim.noPool = false;
  before = bridge.traces; const h = tx.height; tx.height = null; assert.equal(await io.trace(at(lots.over)), null, 'unconfirmed'); tx.height = chain.tip + 5; assert.equal(await io.trace(at(lots.over)), null, 'newer than the proof'); tx.height = h; assert.equal(bridge.traces, before);
  // more than one bridge carries: an answer, so it is not asked again at every look
  const big = [...book.values()].find((s) => s.asset_outpoint.txid === lots.over.txid), amt = big.asset_opening.amount; big.asset_opening.amount = String(10n ** 18n + 1n); await io.asks();
  assert.deepEqual(await io.trace(at(lots.over)), { cls: 'other', hops: null }); big.asset_opening.amount = amt; await io.asks();
  // a note this holds is never asked about, listed or not
  before = bridge.traces; assert.equal(await io.trace(at(mine0)), null); await io.list({ note: mine0, sats: 190_000, expiry: Math.floor(Date.now() / 1000) + 86400 }); await io.asks(); assert.equal(await io.trace(at(mine0)), null);
  const again = makeStuckIo({ cfg: {}, asset: ASSET, tacit, key: p.who.priv, pub: p.who.pub, script: hex(p.who.script), btc, swaps: makeMemoryStore(), kv: makeMemoryStore(), api: 'https://api.tacit.finance', network: 'mainnet', storage: globalThis.localStorage });
  await again.asks(); assert.equal(await again.trace(at(mine0)), null, 'its own listing, before its notes are read'); assert.equal(bridge.traces, before);
  assert.equal(await io.own(at(lots.short)), null, 'a lot is not a held note');
  // a sale that names a key the note does not pay: no answer, no trace, and not offered to the loop again
  const bad = [...book.values()].find((s) => s.asset_outpoint.txid === lots.short.txid), key = bad.seller_pubkey;
  bad.seller_pubkey = hex(person('asked-liar').pub); await io.asks(); before = bridge.traces;
  assert.equal(await io.trace(at(lots.short)), null); assert.equal(bridge.traces, before); assert.ok(!(await io.asks()).some((a) => a.txid === lots.short.txid)); bad.seller_pubkey = key;
  // a listing without what the check needs is passed over, and the rest are still read
  const gap = [...book.values()].find((s) => s.asset_outpoint.txid === lots.edge.txid), b = gap.asset_opening.blinding; gap.asset_opening.blinding = null;
  const left = await io.asks().catch((e) => assert.fail('one bad listing stopped them all: ' + e.message)); assert.ok(!left.some((a) => a.txid === lots.edge.txid) && left.some((a) => a.txid === lots.over.txid)); gap.asset_opening.blinding = b;
  for (const n of Object.values(lots)) for (const [id, s] of book) if (s.asset_outpoint.txid === n.txid) book.delete(id);
});
await test('what a held note is, is told without naming it to the service', async () => {
  const kinds = [['exit'], ['plain', 'exit'], ['plain'], ['plain'], ['exit'], ['plain']], p = await provider('own', { stuck: kinds.map(() => 100), behind: (i) => kinds[i] }), [exit, mixed, plain, followed, both, tied] = p.took;
  for (const n of [followed, both, tied]) follow(n); bridge.followed.get(`${tied.txid}:0`).triple[4] = 1;
  const { makeStuckIo } = await import('../fastbridge-lp/lib/stuck-live.mjs'), btc = makeNodeBtcChain({ bases: ['https://mempool.space/api'], tacit, prims: p.who.prims, builder: {}, pool, secp, log: () => {} });
  const io = makeStuckIo({ cfg: {}, asset: ASSET, tacit, key: p.who.priv, pub: p.who.pub, script: hex(p.who.script), btc, swaps: p.swaps, kv: makeMemoryStore(), api: 'https://api.tacit.finance', network: 'mainnet', storage: globalThis.localStorage });
  assert.equal(await io.own(exit), null, 'not read yet'); await io.notes(); tacit.bridgeUx(); sim.skew += 61_000;   // (the list is kept a minute)
  const said = sim.api.length, traces = bridge.traces, POOL = { cls: 'pool', hops: null }, CLEAN = { cls: 'clean', hops: 0 };
  assert.deepEqual(await Promise.all([exit, mixed, plain, followed, both, tied].map((n) => io.own(n))), [POOL, POOL, { cls: 'untracked', hops: null }, CLEAN, CLEAN, { cls: 'other', hops: null }]);
  const told = sim.api.slice(said); assert.ok(told.some((x) => x.startsWith('GET /reflection/dump')), 'the list was read'); assert.equal(bridge.traces, traces);
  for (const n of p.took) assert.ok(!told.some((x) => x.includes(n.txid)), 'the service was told which note is held');
  // newer than the proof: no answer yet. The list, or a transaction behind the note, not to be had: an error, not an answer
  // (each with a reader of its own: a confirmed transaction is read once)
  const anew = async () => { const x = makeStuckIo({ cfg: {}, asset: ASSET, tacit, key: p.who.priv, pub: p.who.pub, script: hex(p.who.script), btc: makeNodeBtcChain({ bases: ['https://mempool.space/api'], tacit, prims: p.who.prims, builder: {}, pool, secp, log: () => {} }), swaps: p.swaps, kv: makeMemoryStore(), api: 'https://api.tacit.finance', network: 'mainnet', storage: globalThis.localStorage }); await x.notes(); return x; };
  const t = chain.txs.get(plain.txid), h = t.height; t.height = chain.tip + 5; assert.equal(await (await anew()).own(plain), null, 'newer than the proof'); t.height = h;
  sim.skew += 61_000; sim.noPool = true; await assert.rejects(io.own(exit)); sim.noPool = false;
  const lock = chain.txs.get(exit.txid).vin[1].txid, kept = chain.txs.get(lock), cold = await anew(); chain.txs.delete(lock); await assert.rejects(cold.own(exit)); chain.txs.set(lock, kept); assert.deepEqual(await cold.own(exit), POOL);
});
await test('the daemon looks at what it holds, offers the stuck ones and keeps the rest: the service hears only of what is listed', async () => {
  const p = await provider('quiet', { stuck: [100, 100, 100], behind: (i) => [['exit'], ['plain'], ['plain']][i] }), [exit, plain, followed] = p.took; follow(followed);
  const said = sim.api.length, traces = bridge.traces; for (let i = 0; i < 6; i++) await turn(p);
  assert.deepEqual(mySales(p).map((s) => s.asset_outpoint.txid), [exit.txid]); assert.equal(bridge.traces, traces);
  const told = sim.api.slice(said); for (const n of [plain, followed]) assert.ok(!told.some((x) => x.includes(n.txid)), 'told of a note that is not for sale: ' + told.find((x) => x.includes(n.txid))?.slice(0, 200));
  assert.deepEqual([...new Set(told.filter((x) => x.includes(exit.txid)).map((x) => x.split(' ').slice(0, 2).join(' ').split('?')[0].replace(/[0-9a-f]{64}/g, '<h>')))], ['POST /assets/<h>/preauth-sales'], 'a listed note is named only by its listing');
  assert.equal(p.alerts.filter((a) => /kept, not sold/.test(a.msg) && a.note === `${plain.txid}:0`).length, 1);
});
await test('settings the daemon must not start with, and what it loads before the wallet', async () => {
  const src = readFileSync(new URL('../fastbridge-lp/server.mjs', import.meta.url), 'utf8'), at = src.indexOf("if (STUCK) await import('./lib/page-imports.mjs')"); assert.ok(at > 0 && at < src.indexOf('await loadTacit('), 'without it every purchase is refused');
  const go = (stuck, o = {}) => startStuck({ C: { btcAsset: ASSET, stuck }, env: {}, data: tmpdir(), log: () => {}, alert: () => {}, ...o });
  assert.equal(go(undefined), null); assert.equal(go({ mode: 'off' }), null);
  assert.throws(() => go({ mode: 'on' })); assert.throws(() => go({ ...settings, flor: 1 })); assert.throws(() => go({ ...settings, maxFee: 0 })); assert.throws(() => go(settings, { reverseOn: true }), /reverse side/);
});
done();
