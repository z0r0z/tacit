// The WebAssembly half of finding one's own notes (dapp/scan-fast.js, dapp/vendor/tacit-scan.js, build/scan-wasm) must say exactly what the script says: a note it ruled
// out by mistake would be money its owner cannot see. So: the same shared points and the same ML-KEM secrets, the same verdict on every memo (one's own, another's, a
// malformed one), and a module that answers wrongly, or cannot run, changes nothing.
//   node --test tests/scan-fast.test.mjs
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { secp, sha256, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { ml_kem768 } from '../dapp/vendor/tacit-pq.min.js';
import { WASM } from '../dapp/vendor/tacit-scan.js';
import { makeScanFast, scanFast } from '../dapp/scan-fast.js';
import { makeMemoProbe } from '../dapp/confidential-memo-probe.js';
import { makeConfidentialMemo } from '../dapp/confidential-memo.js';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { memoKeys, sealMemo, openMemo, openMemos, memoChecks, KEM_CT } from '../dapp/tacit-chain-memo.js';
import { bppH, G } from '../dapp/bulletproofs-plus.js';
import { gridBytes, valuePoints, walkNullifiers } from '../dapp/confidential-bridge-walk.js';
import { makeConfidentialStealth } from '../dapp/confidential-stealth.js';
import { makeConfidentialAirdrop } from '../dapp/confidential-airdrop.js';
import { makeBtcShieldedPool } from '../dapp/btc-shielded-pool.js';
import { ripemd160 } from '../dapp/vendor/tacit-deps.min.js';

const N = secp.CURVE.n, Pt = secp.ProjectivePoint;
const rand = () => (BigInt('0x' + randomBytes(32).toString('hex')) % (N - 1n)) + 1n;
const hex = (b) => Buffer.from(b).toString('hex');
const load = async () => (await WebAssembly.instantiate(Buffer.from(WASM, 'base64'), {})).instance.exports;
const inScript = (k, p) => Pt.fromHex(p).multiply(k).toRawBytes(true);
const pointOf = (k) => Pt.BASE.multiply(k).toRawBytes(true);
const plain = (x) => JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? `${v}n` : v instanceof Uint8Array ? hex(v) : v === undefined ? 'undefined' : v));

test('the module in the page is the one its header names', () => {
  const head = readFileSync(new URL('../dapp/vendor/tacit-scan.js', import.meta.url), 'utf8').split('\n')[0];
  assert.ok(head.includes(createHash('sha256').update(Buffer.from(WASM, 'base64')).digest('hex')));
});

test('shared points are the script\'s, for random and for edge keys, over more than one batch', async () => {
  const fast = makeScanFast(await load(), memoChecks);
  const points = Array.from({ length: 70 }, () => pointOf(rand()));
  for (const k of [rand(), 1n, 2n, N - 1n, 1n << 255n]) {
    const got = fast.shared(k, points);
    assert.strictEqual(got.length, 70);
    for (const i of [0, 1, 33, 63, 64, 69]) assert.strictEqual(hex(got[i]), hex(inScript(k, points[i])), `key ${k} point ${i}`);
  }
  assert.strictEqual(fast.off, false);
});

test('a point that is not one is left to the script, and its neighbours are still right', async () => {
  const fast = makeScanFast(await load(), memoChecks), k = rand(), good = pointOf(rand());
  const bad = [new Uint8Array(33), Uint8Array.of(5, ...good.slice(1)), Uint8Array.of(2, ...new Uint8Array(32).fill(255)), good.slice(1), null];
  const got = fast.shared(k, [...bad, good, ...bad]);
  bad.forEach((_, i) => { assert.strictEqual(got[i], null); assert.strictEqual(got[i + 6], null); });
  assert.strictEqual(hex(got[5]), hex(inScript(k, good)));
});

test('a key the curve does not take gets no answer at all', async () => {
  const fast = makeScanFast(await load(), memoChecks), p = [pointOf(rand())];
  for (const k of [0n, N, N + 1n, 1n << 256n, -1n, '5', null]) assert.strictEqual(fast.shared(k, p), null, String(k));
});

test('ML-KEM secrets are the script\'s, for ciphertexts made for the key, for another key, and broken ones', async () => {
  const fast = makeScanFast(await load(), memoChecks), mine = ml_kem768.keygen(randomBytes(64)), other = ml_kem768.keygen(randomBytes(64));
  const cts = Array.from({ length: 67 }, (_, i) => { const { cipherText } = ml_kem768.encapsulate(i % 3 ? other.publicKey : mine.publicKey); if (i % 5 === 4) cipherText[i * 7] ^= 1; return cipherText; });
  const got = fast.decapsulate(mine.secretKey, cts);
  cts.forEach((c, i) => assert.strictEqual(hex(got[i]), hex(ml_kem768.decapsulate(c, mine.secretKey)), `ciphertext ${i}`));
  assert.strictEqual(fast.decapsulate(mine.secretKey, [cts[0].slice(1)]), null);
  assert.strictEqual(fast.decapsulate(mine.secretKey.slice(1), cts), null);
});

// ── the pool's memos ──
const probe = makeMemoProbe({ secp, sha256, keccak256: keccak_256 });
const memo = makeConfidentialMemo({ secp, sha256, keccak256: keccak_256 }), pool = makeConfidentialPool({ secp, sha256, keccak256: keccak_256 });
const me = rand(), them = rand(), pub = (k) => '0x' + hex(pointOf(k));
const nk = (i) => '0x' + BigInt(i + 7).toString(16).padStart(64, '0');
const sealed = (to, i) => memo.encodeMemo(memo.sealMemo(to, { value: BigInt(i + 1), blinding: rand(), secret: nk(i), asset: '0x' + 'a5'.repeat(32), owner: pool.nkToOwner(nk(i)) }, rand));
const poolMemos = Array.from({ length: 75 }, (_, i) => sealed(pub(i % 11 === 3 ? me : them), i));
poolMemos.push('0x', '', 'not hex', '0x' + '00'.repeat(169), '0x05' + poolMemos[3].slice(4), poolMemos[3].slice(0, -2), poolMemos[3] + '00', null, undefined, 7, {});
const verdicts = poolMemos.map((m) => probe.maybeMine(me, m));

test('the pool\'s memos: the same verdict on every one, with the module and without it', async () => {
  assert.strictEqual(verdicts.filter(Boolean).length, 7);
  const fast = makeScanFast(await load(), { checkShared: probe.sharedInScript });
  assert.deepStrictEqual(probe.maybeMany(me, poolMemos, fast), verdicts);
  assert.strictEqual(fast.off, false);
  assert.deepStrictEqual(probe.maybeMany(me, poolMemos, null), verdicts);
  assert.deepStrictEqual(probe.maybeMany('0x' + me.toString(16).padStart(64, '0'), poolMemos, fast), verdicts);
});

// ── the Tacit chain's memos ──
const alice = memoKeys(new Uint8Array(32).fill(0xa1)), bob = memoKeys(new Uint8Array(32).fill(0xb2));
const chainMemos = Array.from({ length: 30 }, (_, i) => sealMemo((i % 7 === 2 ? alice : bob).address, BigInt(i + 1) * 10n ** 8n).memo);
{ const broken = [chainMemos[2].slice(), chainMemos[9].slice(), chainMemos[16].slice()]; broken[0][5] ^= 1; broken[1][KEM_CT + 2] ^= 1; broken[2][KEM_CT + 45] ^= 1; chainMemos.push(...broken, chainMemos[2].slice(1), new Uint8Array(1152), new Uint8Array(0), null); }
const opened = chainMemos.map((m) => openMemo(m, alice.secret));

test('the chain\'s memos: the same note, or none, for every one, with the module and without it', async () => {
  assert.strictEqual(opened.filter(Boolean).length, 4);
  const fast = makeScanFast(await load(), memoChecks);
  assert.strictEqual(plain(openMemos(chainMemos, alice.secret, fast)), plain(opened));
  assert.strictEqual(fast.off, false);
  assert.strictEqual(plain(openMemos(chainMemos, alice.secret, null)), plain(opened));
});

// ── payment locks, and the Bitcoin pool's leaves ──
test('a payment lock opens, or does not, the same with its shared point worked out by the module', async () => {
  const fast = makeScanFast(await load(), memoChecks), b32x = (k) => '0x' + k.toString(16).padStart(64, '0'), asset = '0x' + 'a5'.repeat(32), refundPriv = b32x(rand()), deadline = 1999999999n;
  const stealth = makeConfidentialStealth({ keccak256: keccak_256, secp, curveOrder: N, pool }), air = makeConfidentialAirdrop({ stealth, secp, sha256, keccak256: keccak_256, curveOrder: N, pool });
  const refundPub = '0x' + hex(pointOf(BigInt(refundPriv)).slice(1));
  const locks = Array.from({ length: 12 }, (_, i) => {
    const ephemeralPriv = rand(), to = pub(i % 4 === 1 ? me : them), lBlinding = b32x(rand()), amount = BigInt(i + 1);
    const { ephemeralPub, ownerPub } = stealth.oneTimeAddress({ recipientSpendPub: to, ephemeralPriv }), { cx, cy } = pool.commitXY(amount, lBlinding);
    const memoHex = air.sealStealthMemo({ recipientSpendPub: to, ephemeralPriv, asset, amount, lBlinding, deadline, refundPub });
    const tailHex = air.sealStealthSenderTail({ senderPriv: b32x(i % 3 ? them : me), ephemeralPub, asset, amount, lBlinding, deadline, refundPriv, ownerPub, recipientPub: to });
    return { leaf: stealth.stealthLockLeafBlind(asset, cx, cy, ownerPub, deadline, refundPub), ephemeralPub, memoHex, tailHex };
  });
  const points = fast.shared(me, locks.map((l) => Buffer.from(l.ephemeralPub.slice(2), 'hex'))), priv = b32x(me);
  let got = 0, sent = 0;
  for (const [i, l] of locks.entries()) {
    const open = (point) => air.openStealthMemo({ recipientSpendPriv: priv, leaf: l.leaf, memoHex: l.memoHex, point }), tail = (point) => air.openStealthSenderTail({ senderPriv: priv, ephemeralPub: l.ephemeralPub, leaf: l.leaf, tailHex: l.tailHex, point });
    assert.strictEqual(plain(open(points[i])), plain(open()), `lock ${i}`);
    assert.strictEqual(plain(tail(points[i])), plain(tail()), `what was sent, ${i}`);
    assert.deepStrictEqual(stealth.recoverOneTimeKey({ recipientSpendPriv: priv, ephemeralPub: l.ephemeralPub, point: points[i] }), stealth.recoverOneTimeKey({ recipientSpendPriv: priv, ephemeralPub: l.ephemeralPub }));
    if (open()) got++; if (tail()) sent++;
  }
  assert.deepStrictEqual([got, sent], [3, 4]);
  assert.strictEqual(fast.off, false);
});

test('a leaf of the Bitcoin pool is received the same with its shared points worked out by the module', async () => {
  const fast = makeScanFast(await load(), memoChecks), bp = makeBtcShieldedPool({ secp, keccak256: keccak_256, sha256, ripemd160 }), asset = '0x' + 'ab'.repeat(32);
  const mine = bp.walletFromSeed(new Uint8Array(32).fill(7), 'signet'), other = bp.walletFromSeed(new Uint8Array(32).fill(9), 'signet');
  const feed = Array.from({ length: 9 }, (_, i) => { const o = bp.createNote(i === 2 ? mine.address : i === 5 ? mine.internalAddress : other.address, asset, BigInt(i + 1), { network: 'signet', e: BigInt(i + 50) }); return { leafIndex: i, leaf: o.leaf, asset, pkEph: o.pkEph, ctNote: o.ctNote }; });
  feed.push({ ...feed[2], pkEph: '0x04' + feed[2].pkEph.slice(4) }, { ...feed[2], pkEph: feed[2].pkEph.slice(0, 40) }, { ...feed[2], pkEph: undefined });
  for (const w of [mine, bp.viewWallet(mine), bp.viewWallet(mine, { internal: true })]) {
    const points = bp.sharedPoints(w, feed, fast), want = feed.map((f) => bp.tryReceive(w, f));
    assert.ok(points[2].v?.length === 33 && !points[9].v && !points[10].v, 'a leaf whose key is no point is left to the script');
    assert.ok(want[2], 'the fixture holds a note of the wallet');
    assert.strictEqual(plain(feed.map((f, i) => bp.tryReceive(w, f, points[i]))), plain(want));
  }
  assert.strictEqual(fast.off, false);
  assert.ok(bp.sharedPoints(mine, feed, { shared: () => null }).every((p) => !p.v && !p.vInt), 'no answer from the module: the script works them out');
});

test('a module that answers wrongly is found out by its first answer, and nothing is lost', async () => {
  const real = await load();
  const lying = (name) => ({ ...real, [name]: (n) => { const r = real[name](n); new Uint8Array(real.memory.buffer, real.buf(), 64)[20] ^= 1; return r; } });
  const a = makeScanFast(lying('ecdh'), { checkShared: probe.sharedInScript });
  assert.deepStrictEqual(probe.maybeMany(me, poolMemos, a), verdicts);
  assert.strictEqual(a.off, true);
  for (const name of ['ecdh', 'decapsulate']) {
    const b = makeScanFast(lying(name), memoChecks);
    assert.strictEqual(plain(openMemos(chainMemos, alice.secret, b)), plain(opened), name);
    assert.strictEqual(b.off, true, name);
  }
  const c = makeScanFast({ ...real, ecdh: () => { throw new WebAssembly.RuntimeError('unreachable'); } }, memoChecks);
  assert.strictEqual(plain(openMemos(chainMemos, alice.secret, c)), plain(opened));
  assert.strictEqual(c.off, true);
});

// ── the walk over bridge mints ──
const b32 = (x) => Buffer.from(x.toString(16).padStart(64, '0'), 'hex');
const word = () => '0x' + hex(randomBytes(32));
const owners = Array.from({ length: 3 }, () => { const id = word(); return { asset: { assetId: id }, idBytes: b32(BigInt(id)), notes: [0, 1].map((i) => { const o = word(); return { i, secret: word(), owner: o, ownerBytes: b32(BigInt(o)) }; }) }; });
const pts = await valuePoints({ H: bppH(), values: [1234567n], maxExp: 2 });
const blindings = new Map(), deriveBlinding = (_, n) => blindings.get(n) || blindings.set(n, rand()).get(n);
// the leaf of one candidate: the note of `owners[a].notes[i]` worth the grid's value `k`, minted against burn `n`
const leafOf = (n, a, i, k) => { const { x, y } = pts[k][1].add(G.multiply(deriveBlinding(null, n))).toAffine(); return '0x' + hex(keccak_256(Buffer.concat([owners[a].idBytes, b32(x), b32(y), owners[a].notes[i].ownerBytes]))); };
const nulls = Array.from({ length: 9 }, () => ({ n: word(), want: new Set([word(), word()]) }));
for (const [j, a, i, k] of [[1, 0, 0, 0], [1, 2, 1, pts.length - 1], [4, 1, 1, 77], [4, 1, 0, 200], [8, 0, 1, 5]]) nulls[j].want.add(leafOf(nulls[j].n, a, i, k));
const walk = (fast, over = {}) => walkNullifiers({ G, keccak256: keccak_256, deriveBlinding, p: null, owners, pts, nulls, grid: over.pts ? gridBytes(over.pts) : grid, fast, ...over });
const grid = gridBytes(pts), walked = await walk(null);

test('the walk over bridge mints finds the script\'s notes, in its order, and tries as many candidates', async () => {
  assert.strictEqual(walked.found.length, 5);
  const fast = makeScanFast(await load());
  let asked = 0;
  const counted = { walk: (job) => { const r = fast.walk(job); if (r) asked++; return r; } };
  for (let again = 0; again < 2; again++) assert.strictEqual(plain(await walk(counted)), plain(walked));
  assert.strictEqual(asked, 2 * nulls.length, 'every burn was looked through by the module');
  const few = pts.slice(0, 20);
  assert.strictEqual(plain(await walk(counted, { pts: few })), plain(await walk(null, { pts: few })), 'another grid takes the place of the first');
  assert.strictEqual(plain(await walk(counted)), plain(walked));
  assert.strictEqual(fast.off, false);
});

test('a walk the module cannot do is done in script, and the module goes on', async () => {
  const fast = makeScanFast(await load()), n = nulls[1].n, mine = G.multiply(deriveBlinding(null, n));
  for (const P of [mine, mine.negate()]) {                                    // the grid holds the blinding's own point: that addition is another formula
    const odd = [...pts.slice(0, 5), [9n, P]];
    assert.strictEqual(plain(await walk(fast, { pts: odd })), plain(await walk(null, { pts: odd })));
  }
  const many = [{ n, want: new Set([...nulls[1].want, ...Array.from({ length: 2200 }, word)]) }];
  assert.strictEqual(plain(await walk(fast, { nulls: many })), plain(await walk(null, { nulls: many })), 'more leaves than the module\'s buffer holds');
  for (const over of [{ owners: [] }, { pts: [] }, { nulls: [{ n, want: new Set() }] }, { nulls: [{ n, want: ['0x12', ...nulls[1].want] }] }]) assert.strictEqual(plain(await walk(fast, over)), plain(await walk(null, over)));
  assert.strictEqual(fast.off, false);
  const broken = gridBytes(pts); broken.fill(255, 64, 96);
  assert.strictEqual(plain(await walk(fast, { grid: broken })), plain(walked), 'a grid that is not one');
});

test('a module that misses a note of the walk, or names one that is not there, loses and invents nothing', async () => {
  const real = await load(), out = () => new DataView(real.memory.buffer, real.buf(), 4096);
  const says = (f) => makeScanFast({ ...real, walk: (o, w) => f(real.walk(o, w)) });
  const none = says(() => 0), last = says((n) => n - 1), shifted = says((n) => { for (let i = 0; i < n; i++) out().setUint32(i * 8 + 4, (out().getUint32(i * 8 + 4, true) + 1) % pts.length, true); return n; });
  const wild = says((n) => { out().setUint32(n * 8, 99, true); out().setUint32(n * 8 + 4, 1e6, true); return n + 1; }), thrown = says(() => { throw new WebAssembly.RuntimeError('unreachable'); });
  for (const [name, fast] of Object.entries({ none, last, shifted, wild, thrown })) {
    assert.strictEqual(plain(await walk(fast)), plain(walked), name);
    assert.strictEqual(fast.off, true, name);
  }
  const extra = says((n) => { out().setUint32(n * 8, 1, true); out().setUint32(n * 8 + 4, 3, true); return n + 1; });
  assert.strictEqual(plain(await walk(extra)), plain(walked), 'a match that is not one does not count');
});

// ── the walk over one's own deposits ──
const worthOf = (ps) => Uint8Array.from(ps.flatMap(([v]) => [...b32(v).subarray(24)]));
const b0x = (x) => '0x' + hex(b32(x));
const job = (ps, over = {}) => ({ grid: gridBytes(ps), worth: worthOf(ps), blinding: rand(), owner: b32(rand()), asset: b32(rand()), check: () => true, ...over });
const idsOf = (ps, { blinding, owner, asset }) => ps.map(([v, P]) => { const { x, y } = P.add(G.multiply(blinding)).toAffine(); return pool.depositId('0x' + hex(asset), v, b0x(x), b0x(y), '0x' + hex(owner)).slice(2, 18); }).join('');

test('the ids of the deposits a key could have made are the pool\'s own, for every amount, blinding, owner and asset', async () => {
  const fast = makeScanFast(await load()), many = [...pts.slice(0, 40), [(1n << 64n) - 1n, pts[40][1]], [1n, pts[41][1]], [1n << 63n, pts[42][1]]], few = pts.slice(7, 24);
  const first = job(many), jobs = [[many, first], [many, { ...first, blinding: rand() }], [many, { ...first, owner: b32(rand()) }], [many, { ...first, asset: b32(rand()) }], [few, job(few)], [many, first]];
  for (const [ps, j] of jobs) { let seen = null; const got = fast.deposits({ ...j, check: (b) => { seen = hex(b); return true; } }); assert.strictEqual(hex(got), idsOf(ps, j)); assert.strictEqual(seen, hex(got)); }
  assert.strictEqual(plain(await walk(fast)), plain(walked), 'the other search gives its own points');
  assert.strictEqual(hex(fast.deposits(first)), idsOf(many, first), 'and this one its own again');
  assert.strictEqual(fast.off, false);
});

test('deposits the module cannot work out are left to the script, and an answer that is not believed is its last', async () => {
  const fast = makeScanFast(await load()), few = pts.slice(0, 20), j = job(few), mine = G.multiply(j.blinding);
  for (const P of [mine, mine.negate()]) assert.strictEqual(fast.deposits(job([...few, [5n, P]], { blinding: j.blinding })), null);
  for (const over of [{ blinding: 0n }, { blinding: 1n << 256n }, { owner: new Uint8Array(31) }, { asset: new Uint8Array(33) }, { worth: worthOf(few.slice(1)) }, { grid: new Uint8Array(0), worth: new Uint8Array(0) }, { grid: new Uint8Array(64 * 20).fill(255) }]) assert.strictEqual(fast.deposits({ ...j, ...over }), null);
  assert.strictEqual(hex(fast.deposits(j)), idsOf(few, j));
  assert.strictEqual(fast.off, false);
  assert.strictEqual(fast.deposits({ ...j, check: () => false }), null);
  assert.strictEqual(fast.off, true);
  assert.strictEqual(fast.deposits(j), null);
});

test('no key is left in the module after a call', async () => {
  const x = await load(), fast = makeScanFast(x, memoChecks);
  fast.shared(alice.secret.scan, [pointOf(rand())]); fast.decapsulate(alice.secret.kem, [chainMemos[0].subarray(0, KEM_CT)]);
  await walk(fast, { nulls: nulls.slice(0, 1) });
  const own = job(pts.slice(0, 20));
  fast.deposits(own);
  const all = Buffer.from(x.memory.buffer), scan = Buffer.from(alice.secret.scan.toString(16).padStart(64, '0'), 'hex');
  assert.strictEqual(new Uint8Array(x.memory.buffer, x.buf(), 64 * KEM_CT).every((b) => b === 0), true);
  for (const [name, k] of Object.entries({ scan, blinding: b32(deriveBlinding(null, nulls[0].n)), owner: Buffer.from(owners[0].notes[0].ownerBytes), 'a deposit\'s blinding': b32(own.blinding), 'a deposit\'s owner': own.owner })) {
    assert.strictEqual(all.includes(k), false, name);
    assert.strictEqual(all.includes(Buffer.from(k).reverse()), false, `${name}, as the curve's arithmetic holds a number`);
  }
  assert.strictEqual(all.includes(Buffer.from(alice.secret.kem.slice(0, 64))), false);
});

test('where WebAssembly cannot run there is no module, and the script does the work', async () => {
  const was = WebAssembly.instantiate;
  WebAssembly.instantiate = async () => { throw new Error('refused by the page\'s policy'); };
  try { assert.strictEqual(await scanFast(memoChecks), null); } finally { WebAssembly.instantiate = was; }
});
