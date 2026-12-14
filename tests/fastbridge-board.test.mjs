// The board (dapp/fastbridge-board.js) and the mailbox over it (dapp/fastbridge-mailbox.js): ads that are checked, traffic that is
// kept bounded, requests and answers that only their two ends can read or make, a request carried to a provider and its answer
// back with the private route's sealing, a provider's mailbox that survives what is thrown at it, and a whole swap with nothing
// between the user and the provider but the board.
//   node tests/fastbridge-board.test.mjs        (Node 22)

import { register } from 'node:module';
// fast/want.js imports by site path ("/x.js?cb=..."), which this maps to dapp/
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));
import assert from 'node:assert/strict';
import { realFetch } from './lib/real-fetch.mjs';
import { secp, bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { signSchnorr, verifySchnorr } from '../dapp/bulletproofs.js';
import { sealRequest, openRequest, SealedError } from '../dapp/sealed-request.js';
import { makeBoard, signAd, checkAd, signWant, checkWant, adDigest, wantDigest, replyDigest, dropDigest, messageId, adLabel, OWN_PROVIDERS, LIMITS, AD_MEMBERS, REVERSE_MEMBERS, AD_VERSION } from '../dapp/fastbridge-board.js';
import { gatewayOf, makeMailboxCall, makeMailboxServer, makeAdPublisher, makeProvider, readProviders, defaultAdName } from '../dapp/fastbridge-mailbox.js';
import { makeFastBridgeClient } from '../dapp/fastbridge-client.js';
import { makeBoardClient } from '../dapp/fastbridge-board-client.js';
import { makeBoardHandler, boardKindOf } from '../fastbridge-lp/lib/board-http.mjs';
import { makeHttpServer } from '../fastbridge-lp/lib/http.mjs';
import { fetched } from './lib/btc-sim.mjs';
import { ASSET } from './lib/chain-sim.mjs';
import { VALUE } from './lib/fastbridge-world.mjs';
import { closers, configFor, service, httpWorld, bothDone } from './lib/lp-harness.mjs';

void realFetch;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const T0 = 1_800_000_000;
const priv = (n) => new Uint8Array(32).fill(n);
const pubOf = (p) => bytesToHex(secp.getPublicKey(p, true));
const adOf = (n, t, over = {}) => {
  const p = priv(n), gw = gatewayOf(p);
  return signAd({ claimPub: pubOf(p), gateway: bytesToHex(gw.pub), btcAsset: 'ab'.repeat(32), evmAsset: 'cd'.repeat(32), minAmount: '1000', maxAmount: '100000', available: '5000', feeBps: 30, flatFee: '200', csvBlocks: 144, evmWindowSecs: 14400, name: 'p' + n, at: t, until: t + 180, ...over }, p);
};
const clock = (start = T0) => { const c = { t: start, now: () => c.t, advance: (s) => { c.t += s; } }; return c; };
const bytesOf = (n, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);
// what a page shows for a provider of that name
const NAMES = ['p1', 'p2', 'p5', 'p7', 'p8', 'Fast one', 'Tab provider'];
// the name an ad was posted under, read back from its label and the provider's key
const asNamed = (p) => NAMES.find((n) => adLabel({ claimPub: p.id, name: n }) === p.name) ?? p.name;
const thrown = (fn) => { try { fn(); } catch (e) { return e; } return null; };

// ── wants ──

test('an ad from provider code of an earlier version is not listed, and the answer says to update', () => {
  const ad = adOf(1, T0);
  assert.equal(ad.v, AD_VERSION);
  assert.equal(checkAd(ad, T0 + 1), ad);
  const p = priv(1), { sig, ...body } = ad, old = { ...body, v: 1 };
  const signedOld = { ...old, sig: bytesToHex(signSchnorr(adDigest(old), p)) };
  assert.throws(() => checkAd(signedOld, T0 + 1), /older provider: update it/);
  assert.throws(() => makeBoard({ now: () => T0 + 1 }).putAd(signedOld), /older provider/);
  assert.throws(() => checkAd({ ...ad, v: '2' }, T0 + 1), /not an ad/);
});

test('a want: signed by its one-time key, kept a day at most, replaced only by a later one of that key, taken down by amount 0, bounded', () => {
  const c = clock(), board = makeBoard({ now: c.now, limits: { maxWants: 2 } });
  const w = (n, t, amount = '100000000000', over = {}) => signWant({ pub: pubOf(priv(n)), btcAsset: 'ab'.repeat(32), amount, at: t, until: t + 86400, ...over }, priv(n));
  const a = w(1, T0);
  assert.equal(checkWant(a, T0), a);
  for (const [k, v] of [['amount', '1'], ['btcAsset', 'cd'.repeat(32)], ['until', T0 + 10]]) assert.match(thrown(() => checkWant({ ...a, [k]: v }, T0)).message, /not signed by its key/, k);
  assert.match(thrown(() => checkWant({ ...a, pub: pubOf(priv(2)) }, T0)).message, /not signed by its key/, 'another key');
  assert.match(thrown(() => checkWant(w(1, T0, '1', { until: T0 + 86401 }), T0)).message, /time is not valid/, 'more than a day');
  assert.match(thrown(() => checkWant(a, T0 + 86400)).message, /run out/);
  assert.match(thrown(() => checkWant(w(1, T0 + 1000), T0)).message, /from the future/);
  assert.match(thrown(() => checkWant({ ...a, amount: '-1' }, T0)).message, /not an amount/);
  board.putWant(a);
  assert.deepEqual(board.wants(), [a]);
  assert.equal(board.putWant(w(1, T0, '5')).kept, true, 'not a later one: the first stands');
  board.putWant(w(1, T0 + 1, '7'));
  assert.equal(board.wants()[0].amount, '7', 'a later one of the key replaces it');
  board.putWant(w(2, T0));
  assert.equal(thrown(() => board.putWant(w(3, T0))).status, 503, 'the board keeps a bounded number');
  assert.equal(board.putWant(w(2, T0 + 2, '0')).dropped, true);
  assert.deepEqual(board.wants().map((x) => x.pub), [pubOf(priv(1))], 'amount 0 takes it down');
  assert.equal(board.stats().wants, 1);
  c.advance(86401);
  assert.deepEqual(board.wants(), [], 'gone after its day');
});

test('wants over HTTP, and fast/want.js: kept in the browser, posted under a one-time key, taken down, and what providers online take', async () => {
  const c = clock(), board = makeBoard({ now: c.now }), handle = makeBoardHandler(board);
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    const r = await handle({ method: opts.method || 'GET', path: u.pathname, body: opts.body ? JSON.parse(opts.body) : null });
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  };
  const mem = new Map(), storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  const { makeWants } = await import('../dapp/fast/want.js');
  const asset = 'ab'.repeat(32), user = '03' + 'cd'.repeat(32);
  const w = makeWants({ boards: ['https://board.example'], storage, fetchImpl, now: c.now, asset });
  assert.equal(w.kept(user), null);
  const k = await w.start(user, 1000n);
  assert.equal(k.amount, 1000n);
  const posted = board.wants();
  assert.equal(posted.length, 1);
  assert.notEqual(posted[0].pub, user, 'signed by a key made for it, not the wallet\'s');
  assert.ok(!JSON.stringify(posted[0]).includes(user.slice(2)), 'nothing of the wallet in it');
  const waits = await w.waiting();
  assert.deepEqual([waits.count, waits.total, waits.items.map((i) => i.amount)], [1, 1000n, [1000n]], 'each want is listed with its size');
  assert.equal(w.kept(user).amount, 1000n, 'kept in this browser');
  assert.deepEqual(await w.takers(1000n), [], 'nobody online');
  board.putAd(adOf(7, T0, { btcAsset: asset, minAmount: '500', maxAmount: '5000', available: '800' }));
  assert.deepEqual(await w.takers(1000n), [], 'a provider that can take only 800 now does not take 1,000');
  assert.deepEqual((await w.takers(700n)).map(asNamed), ['p7']);
  board.putAd(adOf(8, T0 + 1, { btcAsset: 'ee'.repeat(32), minAmount: '1', maxAmount: '5000', available: null }));
  assert.deepEqual(await w.takers(1000n), [], 'a provider of another asset does not count');
  c.advance(1);
  await w.stop(user);
  assert.equal(w.kept(user), null);
  assert.deepEqual(board.wants(), [], 'taken down on the board too');
  assert.deepEqual(await w.waiting(), { count: 0, total: 0n, items: [] });
  await w.start(user, 5n);
  c.advance(86400);
  assert.equal(w.kept(user), null, 'a want past its day is forgotten');
  const down = makeWants({ boards: ['https://board.example'], storage, fetchImpl: async () => { throw new Error('offline'); }, now: c.now, asset });
  assert.equal((await down.start(user, 9n)).amount, 9n, 'a board that cannot be reached: the want is still kept here');
});

test('a priced want: the most its holder will pay is signed with it and must be a whole number of hundredths of a percent; a want that names none is what it always was', () => {
  const w = (over = {}) => signWant({ pub: pubOf(priv(1)), btcAsset: 'ab'.repeat(32), amount: '100000000000', at: T0, until: T0 + 86400, ...over }, priv(1));
  const priced = w({ maxFeeBps: 150 });
  assert.equal(checkWant(priced, T0), priced);
  for (const bad of [-1, 10001, 1.5, '150', NaN, {}]) assert.match(thrown(() => checkWant(w({ maxFeeBps: bad }), T0)).message, /maxFeeBps is out of range/, String(bad));
  assert.equal(checkWant(w({ maxFeeBps: 0 }), T0).maxFeeBps, 0, '0 is a price: no fee at all');
  assert.equal(checkWant(w({ maxFeeBps: 10000 }), T0).maxFeeBps, 10000);
  // signed with the rest: a price changed on the way is not the want that was signed, and it cannot be taken off either
  assert.match(thrown(() => checkWant({ ...priced, maxFeeBps: 1000 }, T0)).message, /not signed by its key/);
  const { maxFeeBps, ...bare } = priced; void maxFeeBps;
  assert.match(thrown(() => checkWant(bare, T0)).message, /not signed by its key/);
  // no price, no field: the want that names none is the one that was made before prices
  assert.ok(!('maxFeeBps' in w()));
  // a board that knows nothing of prices keeps a priced want as it came (the board stores what it was given)
  const board = makeBoard({ now: () => T0 });
  board.putWant(priced);
  assert.equal(board.wants()[0].maxFeeBps, 150);
});

test('what a want\'s price is judged against: what a provider keeps of the amount (the rate rounded down, and the flat part), the same sum its own quote makes', async () => {
  const { makeQuoter } = await import('../dapp/fastbridge-provider.js');
  const { feeOf, meetsPrice } = await import('../dapp/fastbridge-price.js');
  let seed = 11;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let i = 0; i < 60; i++) {
    const feeBps = rnd(501), flatFee = BigInt(rnd(5_000_000)), amount = BigInt(10_000_000 + rnd(900_000_000_000));
    const q = makeQuoter({ store: null, now: () => T0, params: { minAmount: 1, maxAmount: 10n ** 15n, feeBps, flatFee } });
    let price = null;
    try { price = q.price(amount).fee; } catch { /* a fee that swallows the amount is not quoted */ }
    if (price != null) assert.equal(feeOf({ feeBps, flatFee }, amount), price, `${feeBps} bps + ${flatFee} on ${amount}`);
  }
  const terms = { feeBps: 30, flatFee: 100_000_000n };           // 0.30% and 1 TAC
  const at = (maxFeeBps, amount = 100n * 10n ** 8n) => meetsPrice(terms, { amount, maxFeeBps });
  assert.equal(feeOf(terms, 100n * 10n ** 8n), 130_000_000n, '1.30 TAC of 100');
  assert.equal(at(130), true, 'exactly the price is met');
  assert.equal(at(129), false, 'a hair over is not');
  assert.equal(at(500), true);
  assert.equal(at(0), false, 'a price of nothing is met by no provider that keeps something');
  assert.equal(meetsPrice({ feeBps: 0, flatFee: 0n }, { amount: 5n, maxFeeBps: 0 }), true, 'and by one that keeps nothing');
  assert.equal(at(null), true, 'a want that names no price is met by any provider');
  assert.equal(at(undefined), true);
  assert.equal(meetsPrice(terms, { amount: 100n * 10n ** 8n }), true);
  for (const unreadable of [1.5, '130', NaN, -1]) assert.equal(at(unreadable), true, `a price that cannot be read (${String(unreadable)}) is no price`);
  assert.equal(at(130, 10n * 10n ** 8n), false, 'a smaller amount feels the flat part more: 1.03 of 10 is 10.3%');
  assert.equal(meetsPrice({ feeBps: 30, flatFee: '100000000' }, { amount: '10000000000', maxFeeBps: 130 }), true, 'strings are read as amounts');
});

test('priced wants through fast/want.js: kept and posted with the price, listed with it, and only the providers that keep no more than it are told of; one with no price is as before', async () => {
  const c = clock(), board = makeBoard({ now: c.now }), handle = makeBoardHandler(board);
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.host === 'lp.example') return new Response(JSON.stringify({ claimPub: pubOf(priv(9)), minAmount: '500', maxAmount: '5000', available: '2000', feeBps: 50, flatFee: '0', anyTac: true }), { status: 200 });
    const r = await handle({ method: opts.method || 'GET', path: u.pathname, body: opts.body ? JSON.parse(opts.body) : null });
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  };
  const mem = new Map(), storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  const { makeWants } = await import('../dapp/fast/want.js');
  const asset = 'ab'.repeat(32), user = '03' + 'cd'.repeat(32);
  const w = makeWants({ boards: ['https://board.example'], providers: [{ base: 'https://lp.example', name: 'Http LP' }], storage, fetchImpl, now: c.now, asset });
  board.putAd(adOf(7, T0, { btcAsset: asset, minAmount: '500', maxAmount: '5000', available: null, feeBps: 100, flatFee: '0' }));
  board.putAd(adOf(8, T0, { btcAsset: asset, minAmount: '500', maxAmount: '5000', available: null, feeBps: 300, flatFee: '0' }));
  // unpriced: the want it always was, and every provider that takes the size is told of
  const none = await w.start(user, 1000n);
  assert.equal(none.maxFeeBps, null);
  assert.ok(!('maxFeeBps' in board.wants()[0]), 'nothing of a price on the board');
  assert.deepEqual((await w.takers(1000n)).map(asNamed).sort(), ['Http LP', 'p7', 'p8'].sort());
  assert.equal((await w.waiting()).items[0].maxFeeBps, null);
  // priced: 2.00% of 1,000 is 20; p7 keeps 10, the http provider 5, p8 30
  const k = await w.start(user, 1000n, { maxFeeBps: 200 });
  assert.deepEqual([k.amount, k.maxFeeBps], [1000n, 200], 'kept in the browser with its price');
  assert.equal(JSON.parse(mem.get(`tacit-fastbridge-want-v1:${user}`)).maxFeeBps, 200, 'in the record the front page reads');
  const posted = board.wants();
  assert.equal(posted.length, 1, 'it replaced the one before');
  assert.equal(posted[0].maxFeeBps, 200, 'posted with it, signed');
  assert.equal(checkWant(posted[0], T0), posted[0]);
  const waits = await w.waiting();
  assert.deepEqual(waits.items.map((i) => [i.amount, i.maxFeeBps]), [[1000n, 200]], 'listed with it');
  assert.deepEqual((await w.takers(1000n, { maxFeeBps: 200 })).map(asNamed).sort(), ['Http LP', 'p7'].sort(), 'p8 keeps 3%: not told of, for a holder who pays 2% at most');
  assert.deepEqual((await w.takers(1000n, { maxFeeBps: 100 })).map(asNamed).sort(), ['Http LP', 'p7'].sort(), 'exactly 1% is met');
  assert.deepEqual((await w.takers(1000n, { maxFeeBps: 99 })).map(asNamed), ['Http LP'], 'a provider that serves HTTP is judged by its /info');
  assert.deepEqual(await w.takers(1000n, { maxFeeBps: 10 }), [], 'none that keep so little');
  assert.deepEqual((await w.takers(1000n, { maxFeeBps: null })).length, 3, 'a want with no price takes all');
  // a price that is not a price is refused before anything is kept or posted
  for (const bad of [-1, 10001, 1.5, '200']) await assert.rejects(() => w.start(user, 1000n, { maxFeeBps: bad }), /hundredths of a percent/);
  assert.equal(w.kept(user).maxFeeBps, 200, 'the one that stands is untouched');
  // taking it down takes the price with it
  c.advance(1);
  await w.stop(user);
  assert.equal(w.kept(user), null); assert.deepEqual(board.wants(), []);
  // a record from before prices, with none in it, reads as none
  mem.set(`tacit-fastbridge-want-v1:${user}`, JSON.stringify({ amount: '5', at: c.now(), until: c.now() + 100 }));
  assert.equal(w.kept(user).maxFeeBps, null);
  mem.set(`tacit-fastbridge-want-v1:${user}`, JSON.stringify({ amount: '5', maxFeeBps: 'lots', at: c.now(), until: c.now() + 100 }));
  assert.equal(w.kept(user).maxFeeBps, null, 'one that cannot be read is no price');
});

// ── ads ──

test('an ad: signed by its provider\'s key and checked for shape and time; any change to it, or another key, fails', () => {
  const ad = adOf(1, T0);
  assert.equal(checkAd(ad, T0), ad);
  for (const [k, v] of [['maxAmount', '999999'], ['feeBps', 1], ['available', '1'], ['name', 'other'], ['csvBlocks', 10], ['gateway', '02' + 'ee'.repeat(32)]]) {
    assert.match(thrown(() => checkAd({ ...ad, [k]: v }, T0)).message, /not signed by its key/, k);
  }
  const forged = signAd({ ...adOf(1, T0), sig: undefined }, priv(2));
  assert.match(thrown(() => checkAd(forged, T0)).message, /not signed by its key/, 'signed by another key than the ad names');
  const bad = [
    [{ v: 3 }, /not an ad/], [{ v: 1 }, /older provider/], [{ claimPub: 'zz' }, /claimPub is not a key/], [{ gateway: '03' }, /gateway is not a key/], [{ btcAsset: 'ab' }, /btcAsset is not an asset/],
    [{ minAmount: '-5' }, /minAmount is not an amount/], [{ available: 'lots' }, /available is not an amount/], [{ feeBps: 20000 }, /feeBps is out of range/], [{ csvBlocks: 1.5 }, /csvBlocks is out of range/],
    [{ name: 'x'.repeat(41) }, /name is too long/], [{ until: T0 + 100000 }, /time is not valid/], [{ until: T0 - 5, at: T0 - 100 }, /has run out/], [{ at: T0 + 500, until: T0 + 600 }, /from the future/],
  ];
  for (const [over, re] of bad) assert.match(thrown(() => checkAd(signAd({ ...adOf(1, T0), sig: undefined, ...over }, priv(1)), T0)).message, re, JSON.stringify(over));
  assert.match(thrown(() => checkAd({ ...ad, sig: 'ab' }, T0)).message, /not signed/);
  assert.match(thrown(() => checkAd(null, T0)).message, /not an ad/);
  assert.match(thrown(() => checkAd(adOf(1, T0, { available: null }), T0 + 200)).message, /has run out/);
  assert.equal(checkAd(adOf(1, T0, { available: null }), T0).available, null, 'a provider that does not say what it can take may leave it out');
});

test('the board keeps one ad for each provider, the newest, lets it run out, and takes only so many', () => {
  const c = clock(), board = makeBoard({ now: c.now, limits: { maxAds: 2 } });
  assert.deepEqual(board.putAd(adOf(1, T0)), { ok: true });
  c.advance(10);
  assert.deepEqual(board.putAd(adOf(1, T0 + 10, { available: '4000' })), { ok: true });
  assert.equal(board.putAd(adOf(1, T0 + 5)).kept, true, 'an older ad does not replace a newer one');
  assert.equal(board.ads().length, 1); assert.equal(board.ads()[0].available, '4000');
  board.putAd(adOf(2, T0 + 100));
  assert.deepEqual(board.ads().map((a) => a.name), ['p2', 'p1'], 'newest first');
  assert.equal(thrown(() => board.putAd(adOf(3, T0 + 10))).status, 503, 'the board is full');
  assert.equal(thrown(() => board.putAd(adOf(4, T0 - 1000))).status, 400);
  c.advance(185);
  assert.deepEqual(board.ads().map((a) => a.name), ['p2'], 'the first ad has run out, the second has not');
  c.advance(100);
  assert.deepEqual(board.ads(), []);
  assert.deepEqual(board.putAd(adOf(3, T0 + 295)), { ok: true }, 'room again');
});

// ── messages ──

test('a request: only for a provider with a live ad, of a sealed request\'s size, once, in a queue that is bounded and runs out', () => {
  const c = clock(), board = makeBoard({ now: c.now, limits: { maxQueue: 3 } });
  const ad = adOf(1, T0), gw = ad.gateway;
  assert.equal(thrown(() => board.post(gw, bytesOf(4100))).status, 404, 'nobody has that gateway key yet');
  board.putAd(ad);
  assert.equal(thrown(() => board.post('zz', bytesOf(4100))).status, 400);
  assert.equal(thrown(() => board.post(gw, bytesOf(100))).status, 413); assert.equal(thrown(() => board.post(gw, bytesOf(LIMITS.maxMsg + 1))).status, 413);
  assert.equal(thrown(() => board.post(gw, 'text')).status, 413);
  const a = board.post(gw, bytesOf(4100, 1));
  assert.equal(a.id, messageId(bytesOf(4100, 1)));
  assert.equal(board.post(gw, bytesOf(4100, 1)).kept, true, 'the same request twice is one request');
  board.post(gw, bytesOf(4100, 2)); board.post(gw, bytesOf(4100, 3));
  assert.equal(thrown(() => board.post(gw, bytesOf(4100, 4))).status, 503, 'the provider\'s queue is full');
  const first = board.inbox(gw, 0);
  assert.deepEqual(first.items.map((m) => m.seq), [1, 2, 3]); assert.equal(first.next, 3);
  assert.deepEqual(board.inbox(gw, 2).items.map((m) => m.seq), [3], 'from a cursor');
  assert.deepEqual({ ...board.inbox(gw, 3), boot: null }, { next: 3, items: [], boot: null });
  assert.deepEqual({ ...board.inbox('02' + 'ff'.repeat(32), 0), boot: null }, { next: 0, items: [], boot: null });
  c.advance(601);
  assert.deepEqual(board.inbox(gw, 0).items, [], 'requests run out');
});

test('an answer: only the provider the request was for can make it, once, and it runs out', () => {
  const c = clock(), board = makeBoard({ now: c.now });
  const ad = adOf(1, T0), p = priv(1);
  board.putAd(ad); board.putAd(adOf(2, T0));
  const { id } = board.post(ad.gateway, bytesOf(4100));
  const reply = bytesOf(1200, 9);
  const sig = (who, i = id, b = reply) => bytesToHex(signSchnorr(replyDigest(i, b), who));
  assert.equal(thrown(() => board.putReply(id, reply, sig(priv(2)))).status, 403, 'another provider\'s signature');
  assert.equal(thrown(() => board.putReply(id, reply, 'ab')).status, 403);
  assert.equal(thrown(() => board.putReply(id, reply, sig(p, id, bytesOf(1200, 3)))).status, 403, 'a signature over other bytes');
  assert.equal(thrown(() => board.putReply('0'.repeat(32), reply, sig(p, '0'.repeat(32)))).status, 404);
  assert.equal(thrown(() => board.putReply(id, bytesOf(10), sig(p, id, bytesOf(10)))).status, 413);
  assert.equal(board.reply(id), null);
  assert.deepEqual(board.putReply(id, reply, sig(p)), { ok: true });
  assert.deepEqual(board.reply(id), reply);
  assert.equal(board.putReply(id, bytesOf(1200, 5), sig(p, id, bytesOf(1200, 5))).kept, true, 'the first answer stands');
  assert.deepEqual(board.reply(id), reply);
  c.advance(601);
  assert.equal(board.reply(id), null);
});

test('answered requests no longer count against the provider\'s queue: only the ones waiting do, and the same request posted again is still one', () => {
  const c = clock(), board = makeBoard({ now: c.now, limits: { maxQueue: 3 } });
  const ad = adOf(1, T0), p = priv(1), gw = ad.gateway;
  board.putAd(ad);
  const answer = (id, n) => { const b = bytesOf(1200, n); board.putReply(id, b, bytesToHex(signSchnorr(replyDigest(id, b), p))); };
  // five requests, each answered as it arrives: with the queue's limit of three, the old board turned the fourth away although the provider kept up
  for (let n = 1; n <= 5; n++) { const { id } = board.post(gw, bytesOf(4100, n)); answer(id, n); }
  assert.deepEqual(board.inbox(gw, 0).items, [], 'an answered request does not wait for the provider');
  assert.equal(board.post(gw, bytesOf(4100, 1)).kept, true, 'an answered request posted again is that request, not a new one');
  assert.deepEqual(board.inbox(gw, 0).items, [], 'and does not come back');
  // the queue's limit still holds for requests that wait
  board.post(gw, bytesOf(4100, 6)); board.post(gw, bytesOf(4100, 7)); board.post(gw, bytesOf(4100, 8));
  assert.equal(thrown(() => board.post(gw, bytesOf(4100, 9))).status, 503, 'three waiting fill it');
  assert.deepEqual(board.inbox(gw, 0).items.map((m) => m.seq), [6, 7, 8], 'the cursor numbering is not disturbed by the answered ones that left');
  const { id } = board.post(gw, bytesOf(4100, 6)); answer(id, 6);
  board.post(gw, bytesOf(4100, 9));
  assert.deepEqual(board.inbox(gw, 0).items.map((m) => m.seq), [7, 8, 9], 'answering one makes room for the next');
});

test('the requests waiting for a provider are bounded and answered ones count no longer; one address\'s requests still known are bounded too, and run out', () => {
  const c = clock(), board = makeBoard({ now: c.now, limits: { maxQueue: 3, maxPosted: 4, maxPostedFrom: 4 } });
  const ad = adOf(1, T0), p = priv(1), gw = ad.gateway;
  board.putAd(ad);
  const answer = (id, n) => { const b = bytesOf(1200, n); board.putReply(id, b, bytesToHex(signSchnorr(replyDigest(id, b), p))); };
  for (let n = 1; n <= 4; n++) { const { id } = board.post(gw, bytesOf(4100, n)); answer(id, n); }
  assert.ok(board.post(gw, bytesOf(4100, 5)).seq > 4, 'four answered, with the queue empty: a fifth is taken');
  assert.equal(board.post(gw, bytesOf(4100, 1)).kept, true, 'a kept one posted again is not counted twice');
  for (let n = 6; n <= 9; n++) { const { id } = board.post(gw, bytesOf(4100, n), { client: 'ip:a' }); answer(id, n); }
  assert.equal(thrown(() => board.post(gw, bytesOf(4100, 10), { client: 'ip:a' })).status, 503, 'one address with four still known: its fifth is turned away');
  assert.ok(board.post(gw, bytesOf(4100, 11), { client: 'ip:b' }).id, 'another address is taken');
  c.advance(601);
  board.putAd(adOf(1, c.t));
  assert.equal(board.post(gw, bytesOf(4100, 10), { client: 'ip:a' }).seq > 9, true, 'once they have run out there is room again');
  // another provider's requests are not counted against this one
  const other = adOf(2, c.t); board.putAd(other);
  assert.equal(board.post(other.gateway, bytesOf(4100, 6)).seq > 5, true);
});

test('a want that was taken down stays down: the original, which is public, cannot be put back', () => {
  const c = clock(), board = makeBoard({ now: c.now });
  const w = (t, amount, until) => signWant({ pub: pubOf(priv(1)), btcAsset: 'ab'.repeat(32), amount, at: t, until }, priv(1));
  const original = w(T0, '100000000000', T0 + 86400);
  board.putWant(original);
  board.putWant(w(T0 + 5, '0', T0 + 65));
  assert.deepEqual(board.wants(), []);
  assert.equal(board.putWant(original).kept, true, 'replayed: not taken');
  assert.deepEqual(board.wants(), []);
  assert.equal(board.putWant(w(T0 + 10, '7', T0 + 86410)).ok, true, 'a later want of the key is a new one');
  assert.equal(board.wants().length, 1);
  // takedowns of wants that were never there leave nothing behind to fill the board with
  const other = signWant({ pub: pubOf(priv(2)), btcAsset: 'ab'.repeat(32), amount: '0', at: T0, until: T0 + 60 }, priv(2));
  board.putWant(other);
  assert.equal(board.putWant(signWant({ pub: pubOf(priv(2)), btcAsset: 'ab'.repeat(32), amount: '5', at: T0 - 1, until: T0 + 60 }, priv(2))).ok, true, 'nothing was remembered for a want that was never taken');
});

test('an ad is bounded in size, and a member named __proto__ cannot be added to a signed ad: it is not one an ad has, and it is part of what is signed', () => {
  const a = adOf(1, T0);
  assert.equal(checkAd(a, T0), a);
  assert.match(thrown(() => checkAd({ ...a, extra: 'x'.repeat(3000) }, T0)).message, /too large/);
  const sneaky = JSON.parse(JSON.stringify(a).replace(/}$/, ',"__proto__":{"x":1}}'));
  assert.match(thrown(() => checkAd(sneaky, T0)).message, /member it does not take: __proto__/);
  assert.notDeepEqual(adDigest(sneaky), adDigest(a), 'the member is part of what is signed');
  assert.equal(makeBoard({ now: () => T0 }).putAd(a).ok, true);
});

// an own member that JSON names __proto__ (an object literal with that name would set a prototype and not be a member)
const asJson = (body, tail) => JSON.parse(JSON.stringify(body).replace(/}$/, `,${tail}}`));
const unsignedAd = (n, over = {}) => { const { sig, ...body } = adOf(n, T0, over); void sig; return body; };
const signedBy = (digest, sig, pub33) => verifySchnorr(hexToBytes(sig), digest, hexToBytes(pub33).slice(1));

test('an ad has only the members it defines: one signed with a member of its own (a __proto__, junk, a field nothing reads) is refused by checkAd, the board, its HTTP face and a page that reads a board that lists it', async () => {
  const good = adOf(1, T0), clean = adOf(2, T0), body = unsignedAd(1);
  const probes = {
    ['__proto__']: signAd(asJson(body, '"__proto__":{"feeBps":0,"available":"999999999999","name":"POLLUTED"}'), priv(1)),   // computed: a literal __proto__ would set probes' prototype
    constructor: signAd(asJson(body, '"constructor":{"prototype":{"polluted":1}}'), priv(1)),
    zzz: signAd({ ...body, zzz: 'junk' }, priv(1)),
    onclick: signAd({ ...body, onclick: 'alert(1)' }, priv(1)),
  };
  const board = makeBoard({ now: () => T0 }), handle = makeBoardHandler(board);
  for (const [k, ad] of Object.entries(probes)) {
    assert.ok(Object.prototype.hasOwnProperty.call(ad, k), `${k} is a member of the ad itself`);
    assert.ok(signedBy(adDigest(ad), ad.sig, ad.claimPub), `${k}: the ad is signed by its provider's key, so it is the member that is refused`);
    assert.match(thrown(() => checkAd(ad, T0)).message, new RegExp(`^the ad has a member it does not take: ${k}$`), k);
    assert.match(thrown(() => makeBoard({ now: () => T0 }).putAd(ad)).message, /member it does not take/, `${k}: the board does not keep it`);
    const r = await handle({ method: 'PUT', path: '/ad', body: JSON.parse(JSON.stringify(ad)), client: null });
    assert.equal(r.status, 400, `${k}: over HTTP`); assert.match(r.body.error, /member it does not take/);
  }
  assert.deepEqual(board.ads(), [], 'none of them is listed');
  assert.equal((await handle({ method: 'PUT', path: '/ad', body: good, client: null })).status, 200);
  assert.deepEqual((await handle({ method: 'GET', path: '/ads' })).body.ads.map((a) => a.name), ['p1']);
  // a page does not take a board's word for it: an ad a board lists anyway is not shown
  const found = await readProviders({ board: { ads: async () => [probes.__proto__, probes.zzz, clean, good] }, now: () => T0 });
  assert.deepEqual(found.map(asNamed).sort(), ['p1', 'p2'].sort());
  // a member named with markup is refused without its name in the answer
  assert.equal(thrown(() => checkAd(signAd({ ...body, '<img src=x onerror=probe5>': 1 }, priv(1)), T0)).message, 'the ad has a member it does not take');
  assert.equal(thrown(() => checkAd(signAd({ ...body, ['x'.repeat(30)]: 1 }, priv(1)), T0)).message, 'the ad has a member it does not take', 'nor a long one');
});

test('the reverse terms of an ad have only theirs, and every member the provider posts is one the board takes, so the lists cannot drift from the publisher', async () => {
  const rev = { minAmount: '2000', maxAmount: '30000', available: '4500', feeBps: 40, flatFee: '300', csvBlocks: 72, evmWindowSecs: 14400 };
  assert.equal(checkAd(adOf(1, T0, { reverse: rev }), T0).reverse.feeBps, 40);
  assert.match(thrown(() => checkAd(adOf(1, T0, { reverse: { ...rev, note: 'x' } }), T0)).message, /^the ad's reverse terms has a member it does not take: note$/);
  assert.match(thrown(() => checkAd(adOf(1, T0, { reverse: asJson(rev, '"__proto__":{"feeBps":0}') }), T0)).message, /reverse terms has a member it does not take: __proto__/);
  // the ad a provider with both sides and TAC from any note posts, from the publisher itself
  const c = clock(), board = makeBoard({ now: c.now });
  const info = { btcAsset: 'ab'.repeat(32), evmAsset: '0x' + 'cd'.repeat(32), minAmount: '1000', maxAmount: '50000', available: '7000', feeBps: 25, flatFee: '100', csvBlocks: 144, evmWindowSecs: 14400, anyTac: true };
  const reverse = { v: 1, direction: 'out', lockerPub: '02' + 'ee'.repeat(32), btcAsset: info.btcAsset, evmAsset: info.evmAsset, ...rev, maxOpen: 2, open: 0, anyTac: true };
  const P = providerOf(1, async (req) => (req.path === '/info' ? { status: 200, body: info } : req.path === '/reverse/info' ? { status: 200, body: reverse } : { status: 404, body: {} }), c);
  const ad = await makeAdPublisher({ board, handle: P.handle, claimPriv: P.p, claimPub: P.claimPub, keys: P.keys, name: 'Fast one', now: c.now, everySecs: 60 }).publish();
  assert.ok(ad.anyTac === true && ad.reverse && ad.name, 'it posts every optional part');
  assert.equal(checkAd(ad, c.now()), ad); assert.equal(board.ads().length, 1);
  assert.deepEqual(Object.keys(ad).filter((k) => !AD_MEMBERS.includes(k)), [], 'nothing it posts is a member the board refuses');
  assert.deepEqual(Object.keys(ad.reverse).filter((k) => !REVERSE_MEMBERS.includes(k)), []);
  // a provider that screens by history posts its price for the rest (lineageBps) where the one above posts anyTac
  const Q = providerOf(2, async (req) => (req.path === '/info' ? { status: 200, body: { ...info, anyTac: false, lineageBps: 150 } } : { status: 404, body: {} }), c);
  const priced = await makeAdPublisher({ board, handle: Q.handle, claimPriv: Q.p, claimPub: Q.claimPub, keys: Q.keys, name: 'Priced one', now: c.now, everySecs: 60 }).publish();
  assert.equal(priced.lineageBps, 150); assert.equal(checkAd(priced, c.now()), priced);
  assert.deepEqual(Object.keys(priced).filter((k) => !AD_MEMBERS.includes(k)), []);
  assert.deepEqual(AD_MEMBERS.filter((k) => !(k in ad) && !(k in priced)), [], 'and the list has no member the publisher never posts');
  assert.deepEqual(REVERSE_MEMBERS.filter((k) => !(k in ad.reverse)), []);
});

test('an ad\'s name is plain text: no markup brackets, no control, line or paragraph separator characters; the names people give a provider pass', () => {
  for (const name of ['<img src=x onerror=probe5>', '<svg/onload=probe3>', '<b id=probe1>x</b>', 'a>b', 'two\nlines', 'a\tb', '\r', 'nul\u0000', 'del\u007f', 'c1\u0085', 'a b', 'a b']) {
    assert.match(thrown(() => checkAd(adOf(1, T0, { name }), T0)).message, /^the ad's name has characters a name may not$/, JSON.stringify(name));
  }
  for (const name of ['Tacit', 'home-only', 'Anna\'s LP', 'Provider 02ab3c', 'R&D "fast" lane', 'LP «fast»', 'Fast ⚡', '日本の橋', 'x'.repeat(40), '', null]) {
    assert.equal(checkAd(adOf(1, T0, { name }), T0).name, name, JSON.stringify(name));
  }
  assert.equal(makeBoard({ now: () => T0 }).putAd(adOf(1, T0)).ok, true);
  assert.match(thrown(() => makeBoard({ now: () => T0 }).putAd(adOf(1, T0, { name: '<b>x</b>' }))).message, /name has characters/, 'and the board does not keep one that is not');
});

test('a want has only the members it defines: one signed with a member of its own is refused by checkWant, the board and its HTTP face', async () => {
  const body = { v: 1, pub: pubOf(priv(1)), btcAsset: 'ab'.repeat(32), amount: '100000000000', at: T0, until: T0 + 86400 };
  for (const w of [signWant(body, priv(1)), signWant({ ...body, maxFeeBps: 50 }, priv(1))]) assert.equal(checkWant(w, T0), w);
  const board = makeBoard({ now: () => T0 }), handle = makeBoardHandler(board);
  for (const [k, w] of [['__proto__', signWant(asJson(body, '"__proto__":{"amount":"1"}'), priv(1))], ['zzz', signWant({ ...body, zzz: 'junk' }, priv(1))]]) {
    assert.ok(Object.prototype.hasOwnProperty.call(w, k) && signedBy(wantDigest(w), w.sig, w.pub), `${k}: a member of a want that is signed`);
    assert.match(thrown(() => checkWant(w, T0)).message, new RegExp(`^the want has a member it does not take: ${k}$`), k);
    assert.match(thrown(() => board.putWant(w)).message, /member it does not take/);
    const r = await handle({ method: 'PUT', path: '/want', body: JSON.parse(JSON.stringify(w)) });
    assert.equal(r.status, 400, `${k}: over HTTP`);
  }
  assert.deepEqual(board.wants(), []);
  assert.equal((await handle({ method: 'PUT', path: '/want', body: signWant(body, priv(1)) })).status, 200);
});

test('a board that restarts does not leave a provider deaf: the provider reads again from the start when the board\'s run changes', async () => {
  const c = clock();
  let board = makeBoard({ now: c.now });
  const P = providerOf(1, async () => ({ status: 200, body: { ok: true } }), c);
  board.putAd(adOf(1, T0));
  const live = { inbox: (...a) => board.inbox(...a), putReply: (...a) => board.putReply(...a), post: (...a) => board.post(...a), reply: (...a) => board.reply(...a) };
  const server = makeMailboxServer({ board: live, keys: P.keys, handle: P.handle, signReply: P.signReply, now: c.now });
  const call = pumpedCall(live, server, P.gateway, c.now);
  for (let i = 0; i < 5; i++) assert.equal((await call('GET', '/info')).status, 200);
  assert.ok(board.inbox(P.gateway, 0).boot, 'the inbox names the board\'s run');
  const run1 = board.inbox(P.gateway, 0).boot;
  board = makeBoard({ now: c.now });                                  // restarted: its ads and messages gone, its numbering from the start
  board.putAd(adOf(1, T0));
  assert.notEqual(board.inbox(P.gateway, 0).boot, run1);
  assert.equal((await call('GET', '/info')).status, 200, 'the first request after the restart is answered');
  assert.equal((await call('GET', '/info')).status, 200);
});

// ── the mailbox ──

const pumpedCall = (board, server, gateway, now, over = {}) => makeMailboxCall({ board, gateway, now, pollMs: 1, sleep: async () => { await server.pump(); }, ...over });
function providerOf(n, handle, c) {
  const board = null;
  void board;
  const p = priv(n), keys = gatewayOf(p);
  return { p, keys, gateway: bytesToHex(keys.pub), claimPub: pubOf(p), signReply: (d) => signSchnorr(d, p), handle, now: c.now };
}

test('a request goes to a provider and its answer comes back, sealed both ways: the board sees neither', async () => {
  const c = clock(), board = makeBoard({ now: c.now });
  const seenBy = [];
  const P = providerOf(1, async (req) => { seenBy.push(req); return req.path === '/missing' ? { status: 404, body: { error: 'nothing here' } } : { status: 200, body: { echo: req.path, got: req.body, secret: 'quote-4242' } }; }, c);
  board.putAd(adOf(1, T0));
  // an answered request leaves the provider's queue, so what the board held of each is taken as the provider reads it
  const heard = [];
  const reading = { ...board, inbox: (g, after) => { const r = board.inbox(g, after); heard.push(...r.items); return r; } };
  const server = makeMailboxServer({ board: reading, keys: P.keys, handle: P.handle, signReply: P.signReply, now: c.now });
  const call = pumpedCall(board, server, P.gateway, c.now);
  const r = await call('POST', '/quote', { amount: '5000', note: 'payer-7777' });
  assert.deepEqual(r, { status: 200, body: { echo: '/quote', got: { amount: '5000', note: 'payer-7777' }, secret: 'quote-4242' } });
  assert.deepEqual(seenBy, [{ method: 'POST', path: '/quote', body: { amount: '5000', note: 'payer-7777' } }]);
  assert.deepEqual(await call('GET', '/missing'), { status: 404, body: { error: 'nothing here' } });
  assert.deepEqual((await call('GET', '/info')).body.got, null);
  // what the board holds is ciphertext
  assert.ok(heard.length >= 3, 'the provider read the three requests from the board');
  const kept = Buffer.from(heard[0].bytes).toString('latin1');
  for (const word of ['5000', 'payer-7777', '/quote', 'amount']) assert.ok(!kept.includes(word), `the request does not hold "${word}"`);
  const answer = Buffer.from(board.reply(heard[0].id)).toString('latin1');
  for (const word of ['quote-4242', 'echo', '200']) assert.ok(!answer.includes(word), `the answer does not hold "${word}"`);
});

test('what the board or a stranger can do to a call: nothing readable, nothing that passes, and a provider that is not there is a timeout', async () => {
  const c = clock(), board = makeBoard({ now: c.now });
  const P = providerOf(1, async () => ({ status: 200, body: { ok: true } }), c);
  board.putAd(adOf(1, T0));
  const server = makeMailboxServer({ board, keys: P.keys, handle: P.handle, signReply: P.signReply, now: c.now });
  // a board that changes an answer on its way: the user's side refuses it
  const flipping = { ...board, reply: (id) => { const b = board.reply(id); if (!b) return b; const x = Uint8Array.from(b); x[x.length - 1] ^= 1; return x; }, post: (g, b) => board.post(g, b) };
  await assert.rejects(() => pumpedCall(flipping, server, P.gateway, c.now)('GET', '/info'), /did not pass its tag/);
  // a request sealed to one provider and left with another is not answered by it
  board.putAd(adOf(2, T0));
  const Q = providerOf(2, async () => ({ status: 200, body: { ok: 'q' } }), c);
  const serverQ = makeMailboxServer({ board, keys: Q.keys, handle: Q.handle, signReply: Q.signReply, now: c.now, log: () => {} });
  const sealed = await sealRequest(P.gateway, { method: 'GET', path: '/info', body: null }, { now: c.now });
  const { id } = board.post(Q.gateway, sealed.bytes);
  await serverQ.pump();
  assert.equal(board.reply(id), null, 'the other provider cannot open it');
  // garbage in the inbox does not stop what follows it
  board.post(P.gateway, bytesOf(4200, 77));
  assert.equal((await pumpedCall(board, server, P.gateway, c.now)('GET', '/info')).status, 200);
  // a provider whose mailbox nobody reads: the call gives up
  board.putAd(adOf(3, T0));
  let t = 0;
  const lonely = makeMailboxCall({ board, gateway: adOf(3, T0).gateway, now: c.now, pollMs: 1, timeoutMs: 20, sleep: async () => {}, clock: () => (t += 10) });
  await assert.rejects(() => lonely('GET', '/info'), /did not answer/);
  // an old request is not answered: the provider's clock is not the request's
  const stale = await sealRequest(P.gateway, { method: 'GET', path: '/info', body: null }, { now: () => c.now() - 4000 });
  const sid = board.post(P.gateway, stale.bytes).id;
  await server.pump();
  assert.equal(board.reply(sid), null);
  // and a handler that fails is a request not answered, not a mailbox stopped
  const broken = makeMailboxServer({ board, keys: P.keys, handle: async () => { throw new Error('boom'); }, signReply: P.signReply, now: c.now, log: () => {} });
  const bsealed = await sealRequest(P.gateway, { method: 'GET', path: '/x', body: null }, { now: c.now });
  const bid = board.post(P.gateway, bsealed.bytes).id;
  assert.ok((await broken.pump()) >= 0);
  assert.equal(board.reply(bid), null);
});

test('a provider answers several requests at once: a slow one holds up none of the others, one that fails is only itself lost, and the cursor moves past them all', async () => {
  // One at a time, a slow request held every one behind it, the board's queue for the provider reached its limit of 64 and the board answered new
  // requests with a 503 ("the provider has all the requests it takes") while a dozen pages polled the house provider (2026-11-12).
  const c = clock(), board = makeBoard({ now: c.now });
  let inFlight = 0, maxInFlight = 0;
  const P = providerOf(1, async (req) => {
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 120));
    inFlight--;
    if (req.path === '/boom') throw new Error('boom');
    return { status: 200, body: { echo: req.path } };
  }, c);
  board.putAd(adOf(1, T0));
  const logs = [];
  const server = makeMailboxServer({ board, keys: P.keys, handle: P.handle, signReply: P.signReply, now: c.now, log: (o) => logs.push(o) });
  let ready; const allIn = new Promise((r) => { ready = r; });
  (async () => { for (let i = 0; i < 400 && board.inbox(P.gateway, 0).items.length < 9; i++) await new Promise((r) => setTimeout(r, 2)); ready(); })();
  // (a caller's wait is a real pause: one that only awaited promises would spin the event loop and starve the handler's own timers)
  const call = makeMailboxCall({ board, gateway: P.gateway, now: c.now, pollMs: 1, timeoutMs: 3000, sleep: async () => { await allIn; await new Promise((r) => setTimeout(r, 5)); await server.pump(); } });
  const t0 = Date.now();
  let answeredAt = t0;                                  // when the last answered request came back (the one that fails waits out its timeout)
  const calls = Array.from({ length: 9 }, (_, i) => call('GET', i === 4 ? '/boom' : '/r' + i).then((r) => { answeredAt = Date.now(); return r.body.echo; }, () => 'lost'));
  const out = await Promise.all(calls);
  const took = answeredAt - t0;
  assert.deepEqual(out, ['/r0', '/r1', '/r2', '/r3', 'lost', '/r5', '/r6', '/r7', '/r8'], 'every request that could be answered was, and the one that failed was only itself lost');
  assert.ok(maxInFlight >= 4 && maxInFlight <= 6, `several at once, within the limit (${maxInFlight})`);
  assert.ok(took < 2000, `nine requests of 120 ms did not take one after another (${took} ms)`);
  assert.ok(logs.some((l) => l.msg === 'a request was not answered' && /boom/.test(l.error)), 'the failure is logged');
  assert.equal(await server.pump(), 0, 'the cursor moved past all of them: none is read again');
});

test('the ads: a provider posts its terms and what it can take now; a user reads only the ones that check out', async () => {
  const c = clock(), board = makeBoard({ now: c.now });
  let info = { btcAsset: 'ab'.repeat(32), evmAsset: '0x' + 'cd'.repeat(32), minAmount: '1000', maxAmount: '50000', available: '7000', feeBps: 25, flatFee: '100', csvBlocks: 144, evmWindowSecs: 14400 };
  const P = providerOf(1, async (req) => (req.path === '/info' ? { status: 200, body: info } : { status: 404, body: {} }), c);
  const ads = makeAdPublisher({ board, handle: P.handle, claimPriv: P.p, claimPub: P.claimPub, keys: P.keys, name: 'Fast one', now: c.now, everySecs: 60 });
  const first = await ads.publish();
  assert.deepEqual([first.name, first.available, first.feeBps, first.evmAsset, first.until - first.at], ['Fast one', '7000', 25, 'cd'.repeat(32), 360], 'an ad stands for six minutes, several posts long, so a late post leaves no gap');
  c.advance(60); info = { ...info, available: '2000' };
  await ads.publish();
  assert.equal(board.ads()[0].available, '2000', 'the newer ad replaces the older');
  const found = await readProviders({ board, now: c.now });
  assert.deepEqual(found.map((p) => [asNamed(p), p.kind, p.id === P.claimPub]), [['Fast one', 'mailbox', true]]);
  // a board that makes an ad up, or changes one, offers a user nothing
  const lying = { ads: async () => [{ ...board.ads()[0], maxAmount: '1' }, adOf(5, T0 + 60, { gateway: P.gateway }), { v: 1 }] };
  const some = await readProviders({ board: lying, now: c.now });
  assert.deepEqual(some.map(asNamed), ['p5'], 'only the ad that is signed by its own key stands (it names a gateway key that is not its own, which only costs its user a call that is not answered)');
  info = { ...info, lineagePricing: { defaultClass: 'pool-exit', classes: { clean: { feeBps: 0, flatFee: '0' }, long: { feeBps: 100, flatFee: '7' }, 'pool-exit': { feeBps: 250, flatFee: '9' } } } };
  const priced = await ads.publish();
  assert.deepEqual([priced.feeBps, priced.flatFee], [275, '109'], 'a signed ad cannot name the classes, so its terms are the most the schedule can charge');
  info = null;
  assert.equal(await makeAdPublisher({ board, handle: async () => ({ status: 503, body: null }), claimPriv: P.p, claimPub: P.claimPub, keys: P.keys, now: c.now }).publish(), null);
  void ads;
});

test('a provider that also sells the other way says so in its ad, with the terms of that direction; one that does not posts the ad it always did', async () => {
  const c = clock(), board = makeBoard({ now: c.now });
  const info = { btcAsset: 'ab'.repeat(32), evmAsset: '0x' + 'cd'.repeat(32), minAmount: '1000', maxAmount: '50000', available: '7000', feeBps: 25, flatFee: '100', csvBlocks: 144, evmWindowSecs: 14400 };
  const rev = { v: 1, direction: 'out', lockerPub: '02' + 'ee'.repeat(32), btcAsset: info.btcAsset, evmAsset: info.evmAsset, minAmount: '2000', maxAmount: '30000', available: '4500', feeBps: 40, flatFee: '300', csvBlocks: 72, evmWindowSecs: 14400, maxOpen: 2, open: 0, anyTac: true };
  let reverse = { status: 200, body: rev };
  const P = providerOf(1, async (req) => (req.path === '/info' ? { status: 200, body: info } : req.path === '/reverse/info' ? (typeof reverse === 'function' ? reverse() : reverse) : { status: 404, body: {} }), c);
  const publish = () => makeAdPublisher({ board, handle: P.handle, claimPriv: P.p, claimPub: P.claimPub, keys: P.keys, now: c.now, everySecs: 60 }).publish();
  const ad = await publish();
  assert.deepEqual(ad.reverse, { minAmount: '2000', maxAmount: '30000', available: '4500', feeBps: 40, flatFee: '300', csvBlocks: 72, evmWindowSecs: 14400 }, 'its own terms, and not the forward ones (the provider\'s key for the Bitcoin lock, the sends open and the like are not in the ad)');
  assert.deepEqual([ad.feeBps, ad.flatFee, ad.available], [25, '100', '7000'], 'the forward terms are as they were');
  assert.ok(JSON.stringify(ad).length < LIMITS.maxAd - 600, `the ad is well inside the board's limit (${JSON.stringify(ad).length} of ${LIMITS.maxAd})`);
  assert.equal(checkAd(ad, c.now()), ad); assert.equal(board.ads()[0].reverse.minAmount, '2000', 'the board keeps it as it came');
  const found = await readProviders({ board, now: c.now });
  assert.equal(found[0].ad.reverse.feeBps, 40, 'a user reads it from the ad that checked out');
  // the terms are signed with the rest: a board or a stranger that changes them offers a user nothing
  for (const [k, v] of [['available', '999999'], ['feeBps', 0], ['minAmount', '1']]) assert.match(thrown(() => checkAd({ ...ad, reverse: { ...ad.reverse, [k]: v } }, c.now())).message, /not signed by its key/, k);
  assert.match(thrown(() => checkAd({ ...ad, reverse: null }, c.now())).message, /not signed by its key/, 'nor can the reverse side be taken off one');
  // what it posts when it has no reverse side, or one that does not match
  for (const [why, r] of [['404', { status: 404, body: { error: 'not found' } }], ['a failure', { status: 500, body: null }], ['an answer that is not a reverse one', { status: 200, body: { ...rev, direction: 'in' } }], ['another asset pair', { status: 200, body: { ...rev, evmAsset: '0x' + 'ee'.repeat(20) } }], ['no body', { status: 200, body: null }], ['a throw', () => { throw new Error('down'); }]]) {
    reverse = r; c.advance(1);
    const plain = await publish();
    assert.equal('reverse' in plain, false, `no reverse terms for: ${why}`); assert.equal(checkAd(plain, c.now()), plain);
  }
  reverse = { status: 200, body: { ...rev, available: null } };
  assert.equal((await publish()).reverse.available, null, 'a provider that cannot read its notes says it does not know (null), not 0');
  // the ad's check: the reverse terms must be whole
  const T = T0;
  const good = { minAmount: '1', maxAmount: '2', available: '1', flatFee: '0', feeBps: 0, csvBlocks: 72, evmWindowSecs: 100 };
  assert.equal(checkAd(adOf(1, T, { reverse: good }), T).reverse.csvBlocks, 72);
  assert.equal(checkAd(adOf(1, T, { reverse: null }), T).reverse, null, 'null is none');
  assert.equal(checkAd(adOf(1, T, { reverse: { ...good, maxAmount: 5 } }), T).reverse.maxAmount, 5, 'a number is read as the amount it is');
  for (const [over, re] of [[{ minAmount: '-1' }, /reverse minAmount is not an amount/], [{ maxAmount: 'x' }, /reverse maxAmount/], [{ flatFee: undefined }, /reverse flatFee/], [{ available: 'lots' }, /reverse available/], [{ feeBps: 10001 }, /reverse feeBps is out of range/], [{ feeBps: 0.5 }, /reverse feeBps/], [{ csvBlocks: 5000 }, /reverse csvBlocks/], [{ csvBlocks: -1 }, /reverse csvBlocks/], [{ evmWindowSecs: 86400 * 8 }, /reverse evmWindowSecs/]]) {
    assert.match(thrown(() => checkAd(adOf(1, T, { reverse: { ...good, ...over } }), T)).message, re, JSON.stringify(over));
  }
  for (const bad of ['terms', 7, [], true]) assert.match(thrown(() => checkAd(adOf(1, T, { reverse: bad }), T)).message, /reverse terms are not terms/, JSON.stringify(bad));
  assert.match(thrown(() => checkAd(adOf(1, T, { reverse: { ...good, note: 'x'.repeat(2100) } }), T)).message, /too large/, 'the whole ad stays within its bound with it');
});

test('a provider nobody named is called by its key: two such providers on one board read as two, not as one name', async () => {
  const c = clock(), board = makeBoard({ now: c.now });
  const info = { btcAsset: 'ab'.repeat(32), evmAsset: '0x' + 'cd'.repeat(32), minAmount: '1000', maxAmount: '50000', available: '7000', feeBps: 25, flatFee: '100', csvBlocks: 144, evmWindowSecs: 14400 };
  const A = providerOf(1, async () => ({ status: 200, body: info }), c), B = providerOf(2, async () => ({ status: 200, body: info }), c);
  for (const P of [A, B]) await makeAdPublisher({ board, handle: P.handle, claimPriv: P.p, claimPub: P.claimPub, keys: P.keys, now: c.now }).publish();
  const names = (await readProviders({ board, now: c.now })).map(asNamed).sort();
  assert.deepEqual(names, [A, B].map((P) => adLabel({ claimPub: P.claimPub, name: defaultAdName(P.claimPub) })).sort());
  assert.equal(new Set(names).size, 2);
  assert.equal(defaultAdName('02' + 'ab'.repeat(32)), 'Provider ababab', 'the first six hex digits after the key\'s prefix byte');
  // a name that was chosen is kept as it is
  const named = await makeAdPublisher({ board, handle: A.handle, claimPriv: A.p, claimPub: A.claimPub, keys: A.keys, name: 'shinobi', now: c.now }).publish();
  assert.equal(named.name, 'shinobi');
});

// ── the board over HTTP ──

async function boardServer({ limits } = {}) {
  const board = makeBoard();
  const server = makeHttpServer({ handle: makeBoardHandler(board), origins: ['*'], maxBody: 131072, kindOf: boardKindOf, limits: limits || { default: [1000, 1], write: [1000, 1] } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  closers.push(close);
  return { board, base: `http://127.0.0.1:${server.address().port}`, close };
}

async function echoServer(opts) {
  const seen = [];
  const server = makeHttpServer({ handle: async ({ client }) => { seen.push(client); return { status: 200, body: { client } }; }, kindOf: () => 'default', limits: { default: [3, 3600] }, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (headers) => (await realFetch(base + '/x', { headers })).status;
  const who = async (headers) => { await get(headers); return seen.at(-1); };
  return { seen, get, who };
}

test('a body that is not declared JSON is refused unread: a page of another site can send one without being asked first; JSON bodies and requests with no body are taken as before', async () => {
  let handled = 0;
  const server = makeHttpServer({ handle: async ({ body }) => { handled++; return { status: 200, body: { got: body } }; }, kindOf: () => 'default', limits: { default: [1000, 3600] }, origins: ['https://tacit.finance'] });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`, json = JSON.stringify({ a: 1 });
  const send = (method, headers, body) => realFetch(base + '/x', { method, headers, body });
  for (const method of ['POST', 'PUT']) {
    for (const type of ['text/plain', 'text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonx']) {
      const r = await send(method, { 'content-type': type, origin: 'https://evil.example' }, json);
      assert.equal(r.status, 415, `${method} as ${type} is refused`);
    }
    assert.equal((await send(method, undefined, json)).status, 415, `${method} with no content type is refused (fetch gives a string body text/plain)`);
  }
  assert.equal(handled, 0, 'none of them reached the handler');
  assert.deepEqual(await (await send('POST', { 'content-type': 'application/json' }, json)).json(), { got: { a: 1 } });
  assert.equal((await send('PUT', { 'content-type': 'Application/JSON; charset=utf-8' }, json)).status, 200, 'the type is read as a type: case and parameters do not matter');
  assert.equal((await send('POST', undefined, undefined)).status, 200, 'a request with no body needs none');
  assert.equal((await send('GET', undefined, undefined)).status, 200);
  assert.equal(handled, 4, 'the two JSON bodies, the bodyless POST and the GET');
  // and the page's own JSON request still passes the browser's check: the server answers the preflight for its listed origin only
  const pre = await realFetch(base + '/x', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
  assert.equal(pre.headers.get('access-control-allow-origin'), null, 'another site is not given the preflight');
  const ok = await realFetch(base + '/x', { method: 'OPTIONS', headers: { origin: 'https://tacit.finance', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://tacit.finance');
});

test('behind Render the client is the address its Cloudflare edge added to the forwarded list, the one before the edge\'s own', async () => {
  const { get, who } = await echoServer({ trustProxy: true });
  // as Render passes a request on: what the client sent (if anything), the address the edge accepted, the edge's own address
  assert.equal(await who({ 'x-forwarded-for': '203.0.113.5, 104.23.160.162' }), '203.0.113.5');
  assert.equal(await who({ 'x-forwarded-for': '1.1.1.1, 9.9.9.9,203.0.113.5, 172.71.81.243' }), '203.0.113.5', 'entries before the ones the proxies added are not read');
  const A = (i) => ({ 'x-forwarded-for': `10.0.0.${i}, 198.51.100.7, 162.158.162.137`, 'true-client-ip': `192.0.2.${i}` });
  assert.deepEqual([await get(A(1)), await get(A(2)), await get(A(3)), await get(A(4))], [200, 200, 200, 429], 'one client has one bucket, whatever else its requests carry');
  assert.equal(await get({ 'x-forwarded-for': '198.51.100.8, 162.158.162.137' }), 200, 'another client behind the same edge has its own');
  assert.equal(await who({ 'true-client-ip': '192.0.2.50', 'x-forwarded-for': '198.51.100.9, 104.23.0.1' }), '198.51.100.9', 'True-Client-IP is not read unless named');
  // a request that did not come through the edge: the last entry is the address that connected, and it is the client
  assert.equal(await who({ 'x-forwarded-for': '192.0.2.77, 198.51.100.10' }), '198.51.100.10');
  assert.equal(await who({ 'x-forwarded-for': '198.51.100.11' }), '198.51.100.11');
  assert.equal(await who({ 'x-forwarded-for': '2001:db8:1:2:aaaa:bbbb:cccc:dddd, 2a06:98c0:3600::103' }), '2001:db8:1::/48', 'an IPv6 client is one client by its /48');
  assert.equal(await who({ 'x-forwarded-for': '2001:0db8:0001:0002:1111::4444, 2606:4700::1' }), '2001:db8:1::/48');
  assert.equal(await who({ 'x-forwarded-for': '2001:db8:1:ffff::1, 2606:4700::1' }), '2001:db8:1::/48', 'another /64 of the same /48 is the same client');
  assert.equal(await who({ 'x-forwarded-for': 'not an ip!, 104.23.0.1' }), '127.0.0.1', 'an entry that is not an address is not a client: the socket\'s is used');
  assert.equal(await who({}), '127.0.0.1');
});

test('the client address rule can be named: hops from the right, the proxies passed over, or one header a proxy sets itself', async () => {
  const one = await echoServer({ clientIp: { header: 'x-forwarded-for', hops: 1 } });
  assert.equal(await one.who({ 'x-forwarded-for': '192.0.2.1, 198.51.100.1' }), '198.51.100.1', 'one proxy: the last entry');
  const two = await echoServer({ clientIp: { header: 'x-forwarded-for', hops: 2 } });
  assert.equal(await two.who({ 'x-forwarded-for': '192.0.2.1, 198.51.100.1, 10.1.1.1' }), '198.51.100.1', 'two proxies named by count');
  assert.equal(await two.who({ 'x-forwarded-for': '198.51.100.2' }), '198.51.100.2', 'a shorter list gives its first entry');
  const own = await echoServer({ clientIp: { header: 'x-forwarded-for', hops: 3, proxies: ['10.0.0.0/8', 'fd00::/8'] } });
  assert.equal(await own.who({ 'x-forwarded-for': '192.0.2.1, 198.51.100.3, 10.0.0.9, fd00::1' }), '198.51.100.3');
  assert.equal(await own.who({ 'x-forwarded-for': '192.0.2.1, 198.51.100.3, 10.0.0.9, 203.0.113.4' }), '203.0.113.4', 'a last entry not of the proxies is the client');
  const named = await echoServer({ clientIp: { header: 'CF-Connecting-IP' } });
  assert.equal(await named.who({ 'cf-connecting-ip': '198.51.100.5', 'x-forwarded-for': '192.0.2.9' }), '198.51.100.5');
  assert.equal(await named.who({ 'cf-connecting-ip': '198.51.100.5, 192.0.2.9' }), '127.0.0.1', 'a header named for one address holds one');
  assert.throws(() => makeHttpServer({ handle: async () => ({}), clientIp: { hops: 0 } }), /hops/);
  assert.throws(() => makeHttpServer({ handle: async () => ({}), clientIp: { proxies: ['10.0.0.0'] } }), /address range/);
  const plain = await echoServer({ trustProxy: false });
  assert.equal(await plain.who({ 'true-client-ip': '203.0.113.5', 'x-forwarded-for': '203.0.113.5' }), '127.0.0.1', 'with no proxy named no header is read');
});

test('an answer the service cannot give is still one a page may read: it carries the CORS headers, and the failure is logged', async () => {
  const lines = [];
  const server = makeHttpServer({ handle: async () => { throw new TypeError('a read of state that is not there'); }, origins: ['https://tacit.finance'], kindOf: () => 'default', limits: { default: [100, 1] }, log: (o) => lines.push(o) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const named = await realFetch(base + '/info?x=1', { headers: { origin: 'https://tacit.finance' } });
  assert.equal(named.status, 500);
  assert.equal(named.headers.get('access-control-allow-origin'), 'https://tacit.finance', 'a browser reads the 500 as the answer it is, not as a blocked request');
  assert.equal(named.headers.get('vary'), 'origin');
  assert.deepEqual(await named.json(), { error: 'the service could not answer' });
  const other = await realFetch(base + '/info', { headers: { origin: 'https://example.org' } });
  assert.equal(other.status, 500);
  assert.equal(other.headers.get('access-control-allow-origin'), null, 'an origin that is not named is not given it');
  assert.equal(lines.length, 2);
  assert.ok(lines[0].level === 'error' && lines[0].method === 'GET' && lines[0].path === '/info' && /not there/.test(lines[0].error), 'the failure is logged with its path and what threw, and not its query');
});

test('one client address may have only a few provider keys on the board at once, and gets them back as the ads run out', async () => {
  const c = clock(), board = makeBoard({ now: c.now }), handle = makeBoardHandler(board, { adKeysPerClient: 3, now: c.now });
  const put = (n, client) => handle({ method: 'PUT', path: '/ad', body: adOf(n, c.now()), client });
  assert.deepEqual([(await put(1, 'x')).status, (await put(2, 'x')).status, (await put(3, 'x')).status, (await put(4, 'x')).status], [200, 200, 200, 429], 'a fourth key from one address is refused');
  assert.equal((await put(1, 'x')).status, 200, 'an ad it already has is refreshed');
  assert.equal((await put(4, 'y')).status, 200, 'another address is not held to it');
  assert.equal((await handle({ method: 'PUT', path: '/ad', body: { claimPub: 'zz' }, client: 'z' })).status, 400, 'an ad that is not one is refused as before');
  assert.deepEqual([(await put(7, 'z')).status, (await put(8, 'z')).status, (await put(9, 'z')).status], [200, 200, 200], 'and it took none of that address\'s places');
  assert.equal((await put(5, null)).status, 200, 'a caller with no address (a test, a local run) is not held to it');
  c.advance(LIMITS.adSecs + 5);
  assert.equal((await put(6, 'x')).status, 200, 'once its ads have run out it may have others');
});

test('a want, which costs nothing to make up, has its own small allowance per address; other writes are not held to it', async () => {
  assert.deepEqual([boardKindOf('PUT', '/want'), boardKindOf('PUT', '/ad'), boardKindOf('POST', '/m/' + 'a'.repeat(66)), boardKindOf('GET', '/wants')], ['want', 'write', 'write', 'default']);
  const { base } = await boardServer({ limits: { default: [1000, 1], write: [1000, 1], want: [2, 3600] } });
  const put = async (path) => (await realFetch(base + path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' })).status;
  const got = [await put('/want'), await put('/want'), await put('/want')];
  assert.notEqual(got[0], 429); assert.notEqual(got[1], 429); assert.equal(got[2], 429, 'the third want in the hour is refused');
  assert.notEqual(await put('/ad'), 429, 'an ad from the same address still goes in');
});
const rawCall = async (base, method, path, body) => {
  const r = await realFetch(base + path, { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null; try { json = await r.json(); } catch { /* none */ }
  return { status: r.status, body: json, headers: r.headers };
};

test('the board over HTTP: a provider and a user on sockets of their own, the same calls as the board in memory', async () => {
  const { base } = await boardServer();
  const now = () => Math.floor(Date.now() / 1000);
  const providerBoard = makeBoardClient({ base, fetchImpl: realFetch }), userBoard = makeBoardClient({ base, fetchImpl: realFetch });
  const c = { now, t: 0 };
  const P = providerOf(1, async (req) => ({ status: 200, body: { echo: req.path, got: req.body } }), c);
  const ad = adOf(1, now());
  assert.deepEqual(await providerBoard.putAd(ad), { ok: true });
  assert.equal((await userBoard.ads())[0].claimPub, ad.claimPub);
  const server = makeMailboxServer({ board: providerBoard, keys: P.keys, handle: P.handle, signReply: P.signReply, now });
  const [found] = await readProviders({ board: userBoard, now, call: { pollMs: 1, sleep: async () => { await server.pump(); } } });
  assert.equal(asNamed(found), 'p1');
  const r = await found.counter.quote(5000);
  assert.deepEqual(r.got, { amount: '5000' });
  assert.equal(await userBoard.reply('0'.repeat(32)), null, 'no answer yet is null, not an error');
  assert.equal((await rawCall(base, 'GET', '/health')).body.ads, 1);
});

test('the board over HTTP refuses what it should: another provider\'s gateway, a message that is not base64 or sealed, a body over the limit, answers not signed', async () => {
  const { base } = await boardServer();
  const now = () => Math.floor(Date.now() / 1000);
  const ad = adOf(1, now());
  await rawCall(base, 'PUT', '/ad', ad);
  assert.equal((await rawCall(base, 'PUT', '/ad', { ...ad, maxAmount: '1' })).status, 400, 'an ad that is changed');
  assert.equal((await rawCall(base, 'PUT', '/ad', 'x')).status, 400);
  assert.equal((await rawCall(base, 'POST', `/m/${ad.gateway}`, { b: '***' })).status, 400, 'not base64');
  assert.equal((await rawCall(base, 'POST', `/m/${ad.gateway}`, { b: Buffer.from('short').toString('base64') })).status, 413, 'not a sealed request\'s size');
  assert.equal((await rawCall(base, 'POST', `/m/02${'ee'.repeat(32)}`, { b: Buffer.from(bytesOf(4100)).toString('base64') })).status, 404, 'no provider has that key');
  assert.equal((await rawCall(base, 'POST', '/m/nope', { b: '' })).status, 404);
  assert.equal((await rawCall(base, 'POST', `/m/${ad.gateway}`, { b: 'A'.repeat(200000) })).status, 413, 'over the body limit');
  const posted = await rawCall(base, 'POST', `/m/${ad.gateway}`, { b: Buffer.from(bytesOf(4100)).toString('base64') });
  assert.equal(posted.status, 200);
  const inbox = await rawCall(base, 'GET', `/m/${ad.gateway}/0`);
  assert.deepEqual([inbox.body.items.length, inbox.body.items[0].id], [1, posted.body.id]);
  assert.equal((await rawCall(base, 'PUT', `/r/${posted.body.id}`, { b: Buffer.from(bytesOf(1200)).toString('base64'), sig: 'ab'.repeat(64) })).status, 403, 'an answer nobody signed');
  assert.equal((await rawCall(base, 'GET', '/nothing')).status, 404);
  const pre = await realFetch(base + '/ad', { method: 'OPTIONS', headers: { origin: 'https://tacit.finance', 'access-control-request-method': 'PUT' } });
  assert.equal(pre.status, 204); assert.match(pre.headers.get('access-control-allow-methods'), /PUT/);
});

test('the board over HTTP limits the traffic of one client: writes have a bucket of their own', async () => {
  const { base } = await boardServer({ limits: { default: [3, 3600], write: [2, 3600] } });
  const reads = []; for (let i = 0; i < 4; i++) reads.push((await rawCall(base, 'GET', '/ads')).status);
  assert.deepEqual(reads, [200, 200, 200, 429]);
  const writes = []; for (let i = 0; i < 3; i++) writes.push((await rawCall(base, 'PUT', '/ad', {})).status);
  assert.deepEqual(writes, [400, 400, 429], 'a write is counted apart from a read');
});

// ── a swap with nothing between the user and the provider but the board ──

test('a whole swap over the board: quote, reservation, offer, the pool lock\'s offer and the claim, all sealed; the board holds only ciphertext', async () => {
  const { w } = httpWorld();
  w.lEvm.fund(VALUE, 'inv');
  w.lBtc.satsUtxos = async () => Array.from({ length: 3 }, (_, i) => ({ txid: String(i).repeat(64), vout: 0, value: 200_000 }));
  const { svc, config } = await service(w, { config: configFor(w) });
  const inner = makeBoard({ now: w.clock.now }), traffic = [];
  const board = { ...inner, post: (g, b) => { traffic.push(b); return inner.post(g, b); }, putReply: (id, b, sig) => { traffic.push(b); return inner.putReply(id, b, sig); } };
  const claimPriv = w.lW.prims.wallet.priv, keys = gatewayOf(claimPriv);
  const provider = makeProvider({ service: svc, board, claimPriv, claimPub: config.claimPub, keys, name: 'Tab provider', now: w.clock.now });
  w.lpTick = async () => { await svc.tick(); await provider.ads.publish(); await provider.mail.pump(); };    // a minute of the provider's life: its tick, its ad, its mailbox
  await provider.ads.publish();
  const [p] = await readProviders({ board, now: w.clock.now, call: { pollMs: 1, sleep: async () => { await provider.mail.pump(); } } });
  assert.equal(asNamed(p), 'Tab provider');
  const fb = makeFastBridgeClient({ lp: p.counter, btc: w.uBtc, evm: w.uEvmCtx, store: w.userStore, seed: w.uKeys.seed, now: w.clock.now, pins: { claimPub: p.ad.claimPub, btcAsset: p.ad.btcAsset, evmAsset: ASSET } });
  w.userTick = () => fb.tick();
  assert.equal((await fb.terms()).available, VALUE);
  const q = await fb.quote(VALUE);
  const rec = await fb.start({ quote: q, notes: [w.note] });
  await w.run(bothDone(w));
  assert.equal((await fb.records())[0].title, 'Done');
  assert.equal(w.evm.locks.leaves.length, 1);
  // every request the provider received was ciphertext: none of the swap's own words are on the board
  assert.ok(traffic.length >= 10, `${traffic.length} requests and answers carried`);
  for (const bytes of traffic) {
    const raw = Buffer.from(bytes).toString('latin1');
    for (const word of [rec.id, q.id, 'sTilde', 'presign', 'quoteId', 'claimPub']) assert.ok(!raw.includes(word), `the board never carried "${word}"`);
  }
});

// ── the board's bounds ──

test('an ad and a want are taken only with the types their members are written in', () => {
  const ok = adOf(1, T0);
  const resigned = (over) => signAd({ ...Object.fromEntries(Object.entries(ok).filter(([k]) => k !== 'sig' && k !== 'v')), ...over }, priv(1));
  for (const [k, v] of [['gateway', [ok.gateway]], ['claimPub', 7], ['btcAsset', ['ab'.repeat(32)]], ['minAmount', ['1000']], ['maxAmount', { n: '100000' }], ['flatFee', 1.5], ['available', [5000]], ['anyTac', 'yes']]) {
    assert.equal(thrown(() => checkAd(resigned({ [k]: v }), T0)).status, 400, k);
  }
  assert.equal(checkAd(resigned({ anyTac: true }), T0).anyTac, true);
  for (const name of ['a‮b', 'a⁦b', 'a‏b']) assert.match(thrown(() => checkAd(resigned({ name }), T0)).message, /characters a name may not/, JSON.stringify(name));
  assert.equal(checkAd(resigned({ name: 'Provider é \u{1F680}' }), T0).name, 'Provider é \u{1F680}', 'other text is kept as it is');
  const w = (over) => signWant({ pub: pubOf(priv(5)), btcAsset: 'ab'.repeat(32), amount: '100', at: T0, until: T0 + 600, ...over }, priv(5));
  for (const [k, v] of [['btcAsset', ['ab'.repeat(32)]], ['amount', ['100']]]) assert.equal(thrown(() => checkWant(w({ [k]: v }), T0)).status, 400, k);
});

test('a gateway named by a second key: both ads stand, and a request that names its provider is that provider\'s alone', () => {
  const c = clock(), board = makeBoard({ now: c.now });
  const first = adOf(9, T0, { gateway: adOf(1, T0).gateway }), own = adOf(1, T0 + 5);
  board.putAd(first);
  c.advance(5);
  assert.deepEqual(board.putAd(own), { ok: true }, 'the key the gateway was made from is not turned away');
  assert.equal(board.ads().length, 2);
  const sign = (p, id, b) => bytesToHex(signSchnorr(replyDigest(id, b), p));
  const named = board.post(own.gateway, bytesOf(4100, 1), { claimPub: own.claimPub });
  const reply = bytesOf(1200, 7);
  assert.equal(thrown(() => board.putReply(named.id, reply, sign(priv(9), named.id, reply))).status, 403, 'the other key cannot answer it');
  assert.deepEqual(board.putReply(named.id, reply, sign(priv(1), named.id, reply)), { ok: true });
  assert.equal(thrown(() => board.post(own.gateway, bytesOf(4100, 2), { claimPub: pubOf(priv(3)) })).status, 404, 'a key with no ad for that gateway');
  // a page that names no key reaches the ad that has named the gateway longest, as before
  const plain = board.post(own.gateway, bytesOf(4100, 3));
  assert.equal(thrown(() => board.putReply(plain.id, reply, sign(priv(1), plain.id, reply))).status, 403);
});

test('one address takes part of a provider\'s queue, not all of it; large requests are bounded by bytes; a request set aside leaves the queue', () => {
  const c = clock(), board = makeBoard({ now: c.now, limits: { maxQueue: 6, maxQueueFrom: 2, maxQueueBytes: 20000 } });
  const ad = adOf(1, T0), gw = ad.gateway;
  board.putAd(ad);
  board.post(gw, bytesOf(4100, 1), { client: 'a' }); board.post(gw, bytesOf(4100, 2), { client: 'a' });
  assert.equal(thrown(() => board.post(gw, bytesOf(4100, 3), { client: 'a' })).status, 503, 'that address has its share');
  board.post(gw, bytesOf(4100, 4), { client: 'b' }); board.post(gw, bytesOf(4100, 5), { client: 'c' });
  assert.equal(thrown(() => board.post(gw, bytesOf(4100, 6), { client: 'd' })).status, 503, 'the queue\'s bytes are used up');
  const { id } = board.post(gw, bytesOf(4100, 1), { client: 'a' });
  assert.equal(thrown(() => board.drop(id, bytesToHex(signSchnorr(dropDigest(id), priv(2))))).status, 403, 'only the provider sets one aside');
  assert.deepEqual(board.drop(id, bytesToHex(signSchnorr(dropDigest(id), priv(1)))), { ok: true });
  assert.deepEqual(board.inbox(gw, 0).items.map((m) => m.seq), [2, 3, 4]);
  assert.equal(board.post(gw, bytesOf(4100, 1), { client: 'a' }).kept, true, 'and it does not come back');
  board.post(gw, bytesOf(4100, 3), { client: 'a' });
});

test('answers are bounded by bytes for each provider and on the whole board; an inbox read returns a page at a time', () => {
  const c = clock(), board = makeBoard({ now: c.now, limits: { maxReplyBytes: 3000, maxRepliesBytes: 4000, maxInboxItems: 2 } });
  const a = adOf(1, T0), b = adOf(2, T0);
  board.putAd(a); board.putAd(b);
  const answer = (ad, p, n) => { const { id } = board.post(ad.gateway, bytesOf(4100, n)); const r = bytesOf(1200, n); return () => board.putReply(id, r, bytesToHex(signSchnorr(replyDigest(id, r), p))); };
  answer(a, priv(1), 1)(); answer(a, priv(1), 2)();
  assert.equal(thrown(answer(a, priv(1), 3)).status, 503, 'the provider\'s answers are at their bytes');
  answer(b, priv(2), 4)();
  assert.equal(thrown(answer(b, priv(2), 5)).status, 503, 'the board\'s answers are at their bytes');
  c.advance(601);
  board.putAd(adOf(2, c.t));
  answer(adOf(2, c.t), priv(2), 6)();
  const g = adOf(2, c.t).gateway;
  for (let n = 10; n < 15; n++) board.post(g, bytesOf(4100, n));
  const p1 = board.inbox(g, 0), p2 = board.inbox(g, p1.next), p3 = board.inbox(g, p2.next);
  assert.deepEqual([p1.items.length, p2.items.length, p3.items.length], [2, 2, 1]);
});

test('a provider is shown by a label of its key and name; only the site\'s own keys are shown by name, whatever name another key gives', () => {
  const own = Object.keys(OWN_PROVIDERS);
  assert.ok(own.length >= 1 && own.every((k) => /^0[23][0-9a-f]{64}$/.test(k)), 'the own keys are compressed public keys, in lower case');
  for (const k of own) {
    assert.equal(adLabel({ claimPub: k, name: 'Bitcoin and ETH' }), 'Tacit');
    assert.equal(adLabel({ claimPub: `0x${k.toUpperCase()}`, name: 'anything' }), 'Tacit', 'with 0x and capitals, the same key');
  }
  assert.match(adLabel({ claimPub: pubOf(priv(9)), name: 'Tacit' }), /^Provider [0-9a-f]{12}$/, 'another key that names itself Tacit gets a label, of 12 hex digits');
  // a name found to give the first hex of another key's label still gives a different label
  const target = adLabel({ claimPub: pubOf(priv(10)), name: 'community' }).slice(-12), other = pubOf(priv(11));
  let n = 0;
  for (; n < 2e6 && adLabel({ claimPub: other, name: `n${n}` }).slice(-12, -8) !== target.slice(0, 4); n++);
  assert.ok(n < 2e6);
  assert.notEqual(adLabel({ claimPub: other, name: `n${n}` }), adLabel({ claimPub: pubOf(priv(10)), name: 'community' }));
  assert.notEqual(adLabel({ claimPub: pubOf(priv(9)), name: 'Tacit' }), adLabel({ claimPub: pubOf(priv(9)), name: 'Other' }));
});

test('a mailbox answer is never opened compressed, and a compressed one opens only up to a bound', async () => {
  const keys = gatewayOf(priv(1));
  const sealed = await sealRequest(bytesToHex(keys.pub), { method: 'GET', path: '/info', body: null }, { now: () => T0 });
  const req = await openRequest(keys, sealed.bytes, { now: () => T0 });
  const big = new Uint8Array(3 << 20);
  const zipped = new Uint8Array(await new Response(new Blob([big]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  const reply = await req.reply(200, {}, zipped, { gzip: true });
  await assert.rejects(sealed.open(reply, { inflate: false }), SealedError);
  await assert.rejects(sealed.open(reply, { inflate: 1 << 20 }), /too large/);
  assert.equal((await sealed.open(reply)).body.length, 3 << 20, 'the private route\'s own bound is wide');
});

test('a provider sets aside a request it cannot open, so it does not wait in its queue', async () => {
  const c = clock(), board = makeBoard({ now: c.now });
  const ad = adOf(1, T0); board.putAd(ad);
  const server = makeMailboxServer({ board, keys: gatewayOf(priv(1)), handle: async () => ({ status: 200, body: {} }), signReply: (d) => signSchnorr(d, priv(1)), now: c.now });
  board.post(ad.gateway, bytesOf(4100, 1));
  await server.pump();
  assert.deepEqual(board.inbox(ad.gateway, 0).items, []);
});

let passed = 0, ran = 0;
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
for (const [name, fn] of tests) {
  if (ONLY && !ONLY.test(name)) continue;
  ran++;
  const t0 = Date.now();
  try { await fn(); passed++; console.log(`  ok - ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; }
  while (closers.length) { try { await closers.pop()(); } catch { /* closed */ } }
}
void hexToBytes;
if (fetched.length) { console.log('network reads attempted:', [...new Set(fetched)]); process.exitCode = 1; }
console.log(`\n${passed}/${ran} fastbridge board checks passed`);
process.exit(process.exitCode || 0);
