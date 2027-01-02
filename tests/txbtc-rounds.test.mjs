// The makers' rounds of txBTC: the coordinator (txbtc-rounds/server.mjs) against a chain in memory and a bucket that checks signed links as
// S3 does, and the page's reader (dapp/prove/txbtc-chain.js).   node --test tests/txbtc-rounds.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { keccak_256, secp } from '../dapp/vendor/tacit-deps.min.js';
import { CFG, SEL, word, seedFor, payEach, readSeats, readRounds, makerStep, roundStatus, tac, span, workMinutes } from '../dapp/prove/txbtc-chain.js';
import { makeApp, keyOf, shapeOf, filesHash, message } from '../txbtc-rounds/server.mjs';
import { makeStore } from '../txbtc-rounds/store.mjs';
import { fakeStore } from './txbtc-rounds-store.mjs';

secp.etc.hmacSha256Sync = (k, ...m) => { const h = createHmac('sha256', k); for (const x of m) h.update(x); return new Uint8Array(h.digest()); };   // for signing, in the tests only
const hex = (b) => Buffer.from(b).toString('hex'), sha = (b) => createHash('sha256').update(b).digest('hex'), TAC = 10n ** 18n;
const account = (n) => { const key = word(n); return { key, address: `0x${hex(keccak_256(secp.getPublicKey(key, false).slice(1)).slice(-20))}` }; };
const sign = (key, text) => { const b = Buffer.from(text), s = secp.sign(keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${b.length}`), b])), key); return `0x${s.toCompactHex()}${(27 + s.recovery).toString(16)}`; };
const [house, second, third, stranger] = [11, 12, 13, 99].map(account);

// a chain of one epoch of draws: one lock, three makers
const EPOCH = 1000, SPAN = 800, RAND = `0x${'ab'.repeat(32)}`, DRAWN_AT = EPOCH * SPAN + 70;
const SEED = seedFor(keccak_256, CFG, EPOCH - 1, 0, RAND);
function model() {
  const c = { head: DRAWN_AT + 10, state: 1, notes: [0n, 0n, 0n], vouches: [0n, 0n, 0n], reads: 0, down: false }, makers = [house, second, third].map((a) => a.address);
  const list = (xs) => word(xs.length) + xs.map(word).join(''), arrays = (...xs) => { let at = xs.length * 32, h = '', t = ''; for (const x of xs) { h += word(at); const e = list(x); t += e; at += e.length / 2; } return h + t; };
  const answer = (data) => {
    const name = Object.keys(SEL).find((k) => SEL[k] === data.slice(0, 10)), a = (data.slice(10).match(/.{64}/g) || []).map((w) => BigInt(`0x${w}`)), mine = a[0] === BigInt(SEED);
    switch (name) {
      case 'SPAN': return word(SPAN); case 'DRAWN': return word(5); case 'SHARE_BLOCKS': return word(3600); case 'LIST_BLOCKS': return word(14400);
      case 'askDeposit': return word(25n * TAC); case 'fee': return word(10n * TAC); case 'CHECK_VKEY': return word(7); case 'PER_EPOCH': case 'OPEN': return word(4);
      case 'seats': return word(3); case 'SEAT': return word(1000n * TAC); case 'house': return word(house.address);
      case 'seatAt': return word(makers[Number(a[0])]); case 'makerOf': return word(a[0]);
      case 'armed': return word(2) + word(1) + word(1); case 'queueOf': return arrays([]);
      case 'cursor': return word(a[0] === BigInt(EPOCH - 1) ? 1 : 0); case 'randOf': return a[0] === BigInt(EPOCH) ? RAND.slice(2) : word(0);
      case 'lockOf': return mine ? [c.state, EPOCH - 1, DRAWN_AT, stranger.address, 5].map(word).join('') : word(0).repeat(5);
      case 'membersOf': return arrays(makers, makers, [1, 2, 3]);
      case 'noteOf': return word(c.notes[Number(a[1])]); case 'vouchesOf': return word(c.vouches[Number(a[1])]);
      default: return word(0);
    }
  };
  c.chain = { head: async () => { if (c.down) throw new Error('down'); return c.head; }, rpc: async () => [], manyAt: () => async (calls) => { c.reads++; return calls.map((x) => `0x${answer(x.data)}`); } };
  return c;
}

const PART = 1000, files = { 'checked.bin': Buffer.alloc(1041, 1), 'proof.bin': Buffer.alloc(512, 2), 'share.lock': Buffer.from(Array.from({ length: 2500 }, (_, i) => i % 251)) };
const body = (p) => (p.part === '-' ? files[p.file] : files[p.file].subarray(Number(p.part) * PART, Number(p.part) * PART + p.size));
const PARTS = shapeOf(2500, PART).map((p) => ({ ...p, sha256: sha(body(p)) }));
async function rig(t, { bind = true, uploads = true } = {}) {
  const c = model(), bucket = fakeStore(), clock = { ms: Date.now() }, config = { ...CFG, share: { bytes: 2500, partBytes: PART } };
  await new Promise((r) => bucket.server.listen(0, '127.0.0.1', r));
  const store = uploads ? makeStore({ endpoint: `http://127.0.0.1:${bucket.server.address().port}`, bucket: 'b', key: 'test-key', secret: 'test-secret', bind }) : null;
  const app = makeApp({ config, chain: c.chain, store, origins: ['https://tacit.finance'], now: () => clock.ms, ttlMs: 0 });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  t.after(() => { app.closeAllConnections(); app.close(); bucket.server.closeAllConnections(); bucket.server.close(); });
  const base = `http://127.0.0.1:${app.address().port}`; let last = 0;
  const req = (who, action, o = {}) => {
    const parts = o.parts || PARTS, at = o.at ?? (last = Math.max(last + 1, Math.floor(clock.ms / 1000))), seed = o.seed || SEED, slot = o.slot ?? 1;
    return { seed, slot, at, parts, sig: sign(who.key, message({ action: o.signedAs || action, gate: o.gate || CFG.gate, chainId: 1, seed, slot, files: filesHash(parts), at })) };
  };
  const post = async (action, b) => { const r = await fetch(`${base}/${action}`, { method: 'POST', body: typeof b === 'string' ? b : JSON.stringify(b) }); return { code: r.status, ...(await r.json()) }; };
  const put = (l, b) => fetch(l.url, { method: 'PUT', headers: Object.fromEntries(Object.entries(l.headers).filter(([k]) => k !== 'content-length')), body: b });
  return { c, bucket, clock, base, req, post, put, ask: (who, action, o) => post(action, req(who, action, o)) };
}

test('a maker puts its share up, and the manifest names every part', async (t) => {
  const { bucket, base, ask, put, c } = await rig(t), { code, links } = await ask(second, 'links');
  assert.equal(code, 200); assert.equal(links.length, 5);
  assert.deepEqual((await ask(second, 'done')).missing.length, 5);
  for (const [i, l] of links.entries()) assert.equal((await put(l, body(PARTS[i]))).status, 200);
  const d = await ask(second, 'done');
  assert.match(d.uri, /^ipfs:\/\/Qm/);
  const lines = d.manifest.trim().split('\n'); assert.equal(lines.length, 5); assert.ok(lines.every((l, i) => l.startsWith(`1 ${PARTS[i].file} ${PARTS[i].part} ${PARTS[i].size} ${PARTS[i].sha256} `)));
  assert.equal(await (await fetch(`${base}/m/${SEED}/1`)).text(), d.manifest);
  assert.ok([...bucket.objects.keys()].every((k) => k.startsWith(`/b/txbtc-locks/${SEED.slice(2)}/slot1/`)));
  const pub = await (await fetch(`${base}/round.json`)).json();
  assert.equal(pub.rounds[0].seed, SEED); assert.equal(pub.rounds[0].members[1].manifest, `/m/${SEED}/1`); assert.equal(pub.rounds[0].shareBy, DRAWN_AT + 3600); assert.equal(pub.payEachByMakers[3], String(10n * TAC - 1n));
  assert.ok(!JSON.stringify(pub).includes('test-'));
  c.state = 2; assert.equal((await ask(second, 'links')).code, 410);
});

test('only the slot\'s own maker is given links', async (t) => {
  const { ask, post, req, bucket } = await rig(t);
  assert.equal((await ask(stranger, 'links')).code, 403);
  assert.equal((await ask(third, 'links')).code, 403);                                    // a maker of the lock, another slot
  assert.equal((await ask(second, 'links', { slot: 7 })).code, 403);
  assert.equal((await ask(second, 'links', { seed: `0x${'12'.repeat(32)}` })).code, 403);
  assert.equal((await ask(second, 'links', { signedAs: 'done' })).code, 403);              // signed for something else: recovers to another account
  assert.equal((await ask(second, 'links', { gate: `0x${'11'.repeat(20)}` })).code, 403);
  assert.equal((await post('links', { ...req(second, 'links'), slot: 0 })).code, 403);     // changed after signing
  assert.equal((await post('links', { ...req(second, 'links'), sig: '0x00' })).code, 401);
  const r = req(second, 'links'), n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  assert.equal((await post('links', { ...r, sig: `0x${r.sig.slice(2, 66)}${word(n - BigInt(`0x${r.sig.slice(66, 130)}`))}${r.sig.endsWith('1b') ? '1c' : '1b'}` })).code, 401);
  assert.equal(bucket.puts.length, 0);
});

test('a request is taken once, and only while it is fresh', async (t) => {
  const { ask, post, req, clock } = await rig(t), r = req(second, 'links');
  assert.equal((await post('links', r)).code, 200); assert.equal((await post('links', r)).code, 409);
  const s = Math.floor(clock.ms / 1000);
  assert.equal((await ask(second, 'links', { at: s - 700 })).code, 409); assert.equal((await ask(second, 'links', { at: s + 700 })).code, 409);
  let last; for (let i = 0; i < 12; i++) last = await ask(second, 'links', { at: s + 10 + i });
  assert.equal(last.code, 429);
});

test('sizes: another shape, a long body and a swapped part are refused', async (t) => {
  const { ask, post, put, bucket } = await rig(t), big = PARTS.map((p, i) => (i === 2 ? { ...p, size: 5_000_000_000 } : p));
  assert.equal((await ask(second, 'links', { parts: big })).code, 400); assert.equal((await ask(second, 'links', { parts: [...PARTS, PARTS[4]] })).code, 400);
  assert.equal((await ask(second, 'links', { parts: PARTS.map((p, i) => (i ? p : { ...p, file: '../x' })) })).code, 400);
  assert.equal((await post('links', 'x'.repeat(40_000)).catch(() => ({ code: 413 }))).code, 413); assert.equal((await post('links', '{')).code, 400);
  const { links } = await ask(second, 'links');
  assert.notEqual((await put(links[2], Buffer.alloc(5000))).status, 200); assert.notEqual((await put(links[2], Buffer.alloc(1000))).status, 200);
  assert.notEqual((await put({ ...links[2], url: links[2].url.replace('slot1', 'slot2') }, body(PARTS[2]))).status, 200);
  assert.equal(bucket.objects.size, 0);
});

test('with plain links an object of another size is removed and never listed', async (t) => {
  const { ask, put, bucket } = await rig(t, { bind: false }), { links } = await ask(second, 'links');
  for (const [i, l] of links.entries()) await put(l, i === 2 ? Buffer.alloc(9000) : body(PARTS[i]));
  const d = await ask(second, 'done'); assert.deepEqual(d.missing, [{ file: 'share.lock', part: '0' }]); assert.ok(!bucket.objects.has(`/b/${keyOf(SEED, 1, 'share.lock', 0)}`));
});

test('no links once the share is on chain or its time is over', async (t) => {
  const { ask, c } = await rig(t);
  c.notes[1] = 5n; assert.equal((await ask(second, 'links')).code, 410);
  c.notes[1] = 0n; c.head = DRAWN_AT + 3601; assert.equal((await ask(second, 'links')).code, 410);
  c.head = DRAWN_AT + 3600; assert.equal((await ask(second, 'links')).code, 200);
});

test('the site may read it, other origins may not; no keys, no uploads', async (t) => {
  const { base, ask, c, clock } = await rig(t, { uploads: false });
  const from = async (o) => (await fetch(`${base}/round.json`, { headers: { origin: o } })).headers.get('access-control-allow-origin');
  assert.equal(await from('https://tacit.finance'), 'https://tacit.finance'); assert.equal(await from('https://example.com'), null);
  assert.equal((await ask(second, 'links')).code, 503); assert.equal((await fetch(`${base}/m/${SEED}/1`)).status, 404); assert.equal((await fetch(`${base}/m/0x${'0'.repeat(64)}/1`)).status, 404);
  c.down = true; clock.ms += 1000; assert.equal((await fetch(`${base}/round.json`)).status, 200);      // the last reading, for ten minutes
  clock.ms += 700_000; assert.equal((await fetch(`${base}/round.json`)).status, 502);
});

test('the reader: seeds, pay, seats and steps', async () => {
  // lock 1 of mainnet: asked for in epoch 33436, drawn in 33437 with this randomness
  assert.equal(seedFor(keccak_256, CFG, 33436, 0, '0x0e53b29c29933b60684de1760534592dfb9369db2873e1171c69742c71d2d874'), '0x3595496aae2fbeaac1e7086250481f7bdd434f9280f4375b01ff56e829478282');
  assert.equal(payEach(25n * TAC, 10n * TAC, 2), 15n * TAC); assert.equal(tac(payEach(25n * TAC, 10n * TAC, 6)), '5'); assert.equal(tac(75n * 10n ** 17n), '7.5');
  assert.equal(workMinutes(3), 307); assert.equal(span(3600), '12 h');
  const c = model(), many = c.chain.manyAt(), terms = await readSeats({ many, block: c.head });
  assert.equal(terms.epoch, EPOCH); assert.equal(terms.holders.length, 3); assert.equal(terms.holders[0].house, true); assert.ok(terms.holders.every((h) => h.state === 'ready'));
  const read = async () => (await readRounds({ many, keccak: keccak_256, terms }))[0];
  let r = await read(); assert.equal(r.seed, SEED); assert.equal(roundStatus(r, c.head).text, 'Shares'); assert.equal(makerStep(r, r.members[1]).text, 'Making its share');
  assert.equal(roundStatus(r, r.shareBy + 1).text, 'Out of time');
  c.notes = [1n, 2n, 3n]; c.vouches = [0b110n, 0b001n, 0b001n]; r = await read();
  assert.equal(r.vouches, 4); assert.equal(roundStatus(r, c.head).text, 'Checks'); assert.equal(makerStep(r, r.members[0]).state, 'done'); assert.equal(makerStep(r, r.members[1]).text, 'Share sent, 1 of 2 others vouched');
  c.vouches = [0b110n, 0b101n, 0b011n]; assert.equal(roundStatus(await read(), c.head).text, 'Complete');
  c.state = 3; assert.equal(roundStatus(await read(), c.head).text, 'Dropped');
});
