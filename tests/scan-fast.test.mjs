// The WebAssembly half of finding one's own notes (dapp/scan-fast.js) must say exactly what the script says: a note it ruled out by mistake would be money its owner cannot see.
// So, for the module with vectors (build/scan-simd) and for the older one that browsers without them get (build/scan-wasm): the same shared points, the same reading of whole memos,
// the same verdict on every one (one's own, another's, a malformed one), and a module that answers wrongly, or cannot run, changes nothing.
//   node --test tests/scan-fast.test.mjs
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { secp, sha256, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { ml_kem768 } from '../dapp/vendor/tacit-pq.min.js';
import { WASM as VECTORS } from '../dapp/vendor/tacit-scan-simd.js';
import { WASM as OLDER } from '../dapp/vendor/tacit-scan.js';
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
const MODULES = { vectors: VECTORS, older: OLDER };
const load = async (which = 'vectors') => (await WebAssembly.instantiate(Buffer.from(MODULES[which], 'base64'), {})).instance.exports;
// a test of both modules: `f` gets the loader of one, and its name
const each = (name, f) => { for (const which of Object.keys(MODULES)) test(`${name} [${which}]`, () => f(() => load(which), which)); };
const inScript = (k, p) => Pt.fromHex(p).multiply(k).toRawBytes(true);
const pointOf = (k) => Pt.BASE.multiply(k).toRawBytes(true);
const plain = (x) => JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? `${v}n` : v instanceof Uint8Array ? hex(v) : v === undefined ? 'undefined' : v));

test('the modules in the page are the ones their headers name', () => {
  for (const [file, code] of [['tacit-scan-simd.js', VECTORS], ['tacit-scan.js', OLDER]]) {
    const head = readFileSync(new URL(`../dapp/vendor/${file}`, import.meta.url), 'utf8').split('\n')[0];
    assert.ok(head.includes(createHash('sha256').update(Buffer.from(code, 'base64')).digest('hex')), file);
  }
});

each('shared points are the script\'s, for random and for edge keys, for any number of them', async (load) => {
  const fast = makeScanFast(await load(), memoChecks);
  const points = Array.from({ length: 70 }, () => pointOf(rand()));
  for (const k of [rand(), 1n, 2n, N - 1n, 1n << 255n]) {
    const got = fast.shared(k, points);
    assert.strictEqual(got.length, 70);
    for (const i of [0, 1, 33, 63, 64, 69]) assert.strictEqual(hex(got[i]), hex(inScript(k, points[i])), `key ${k} point ${i}`);
    for (const n of [1, 2, 3, 15, 16, 17, 31, 63, 64, 65]) assert.deepStrictEqual(fast.shared(k, points.slice(0, n)).map(hex), got.slice(0, n).map(hex), `${n} points`);
  }
  assert.strictEqual(fast.off, false);
});

each('a point that is not one is left to the script, and its neighbours are still right', async (load) => {
  const fast = makeScanFast(await load(), memoChecks), k = rand(), good = pointOf(rand());
  const bad = [new Uint8Array(33), Uint8Array.of(5, ...good.slice(1)), Uint8Array.of(2, ...new Uint8Array(32).fill(255)), good.slice(1), null];
  const got = fast.shared(k, [...bad, good, ...bad]);
  bad.forEach((_, i) => { assert.strictEqual(got[i], null); assert.strictEqual(got[i + 6], null); });
  assert.strictEqual(hex(got[5]), hex(inScript(k, good)));
});

each('a key the curve does not take gets no answer at all', async (load) => {
  const fast = makeScanFast(await load(), memoChecks), p = [pointOf(rand())];
  for (const k of [0n, N, N + 1n, 1n << 256n, -1n, '5', null]) assert.strictEqual(fast.shared(k, p), null, String(k));
});

test('the older module\'s ML-KEM secrets are the script\'s, for ciphertexts made for the key, for another key, and broken ones', async () => {
  const fast = makeScanFast(await load('older'), memoChecks), mine = ml_kem768.keygen(randomBytes(64)), other = ml_kem768.keygen(randomBytes(64));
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
// a memo that says where the secret comes from, one that names no owner, and one whose owner is not its secret's
const odd = (to, over) => memo.encodeMemo(memo.sealMemo(to, { value: 5n, blinding: rand(), secret: nk(3), asset: '0x' + 'a5'.repeat(32), owner: pool.nkToOwner(nk(3)), ...over }, rand));
for (const to of [pub(me), pub(them)]) poolMemos.push(odd(to, { secret: '0x' + hex(probe.RECEIVE_TAG) + '0000000000000007' }), odd(to, { owner: '0x' + '00'.repeat(32) }), odd(to, { owner: pool.nkToOwner(nk(4)) }));
const wholeMemos = poolMemos.length;
poolMemos.push('0x', '', 'not hex', '0x' + '00'.repeat(169), '0x05' + poolMemos[3].slice(4), poolMemos[3].slice(0, -2), poolMemos[3] + '00', null, undefined, 7, {});
const verdicts = poolMemos.map((m) => probe.maybeMine(me, m));

each('the pool\'s memos: the same verdict on every one, with the module and without it', async (load) => {
  assert.strictEqual(verdicts.filter(Boolean).length, 9);
  const fast = makeScanFast(await load(), probe.checks);
  assert.deepStrictEqual(probe.maybeMany(me, poolMemos, fast), verdicts);
  assert.strictEqual(fast.off, false);
  assert.deepStrictEqual(probe.maybeMany(me, poolMemos, null), verdicts);
  assert.deepStrictEqual(probe.maybeMany('0x' + me.toString(16).padStart(64, '0'), poolMemos, fast), verdicts);
});

// the answer for one memo in script, null where its key is not a point
const inFull = (read) => (key, m) => { try { return hex(read(key, m)); } catch { return null; } };
const answered = (got) => got.map((a) => a && hex(a));

test('whole memos of the pool are read as the script reads them, whoever they are for, for any number of them', async () => {
  const fast = makeScanFast(await load(), probe.checks), want = inFull(probe.checks.checkPool);
  const memos = poolMemos.slice(0, wholeMemos).map((m) => new Uint8Array(Buffer.from(m.slice(2), 'hex')));
  memos.splice(5, 0, new Uint8Array(169), Uint8Array.of(5, ...memos[3].slice(1)), Uint8Array.of(2, ...new Uint8Array(168).fill(255)));
  const all = memos.map((m) => want(me, m));
  assert.deepStrictEqual([all.filter((x) => !x).length, memos.length], [3, 84]);
  assert.deepStrictEqual(answered(fast.pool(me, memos)), all);
  for (const n of [1, 2, 9, 63, 64, 65]) assert.deepStrictEqual(answered(fast.pool(me, memos.slice(0, n))), all.slice(0, n), `${n} memos`);
  for (const k of [1n, N - 1n]) assert.deepStrictEqual(answered(fast.pool(k, memos.slice(0, 20))), memos.slice(0, 20).map((m) => want(k, m)), `key ${k}`);
  for (const [k, ms] of [[0n, memos], [N, memos], [me, []], [me, [memos[0], memos[1].slice(1)]], [me, [null]]]) assert.strictEqual(fast.pool(k, ms), null);
  assert.strictEqual(fast.off, false);
  assert.strictEqual(makeScanFast(await load('older'), probe.checks).pool(me, memos), null, 'the older module has no whole memos');
});

// ── the Tacit chain's memos ──
const alice = memoKeys(new Uint8Array(32).fill(0xa1)), bob = memoKeys(new Uint8Array(32).fill(0xb2));
const chainMemos = Array.from({ length: 30 }, (_, i) => sealMemo((i % 7 === 2 ? alice : bob).address, BigInt(i + 1) * 10n ** 8n).memo);
{ const broken = [chainMemos[2].slice(), chainMemos[9].slice(), chainMemos[16].slice()]; broken[0][5] ^= 1; broken[1][KEM_CT + 2] ^= 1; broken[2][KEM_CT + 45] ^= 1; chainMemos.push(...broken, chainMemos[2].slice(1), new Uint8Array(1152), new Uint8Array(0), null); }
const opened = chainMemos.map((m) => openMemo(m, alice.secret));

test('whole memos of the chain are read as the script reads them: the key\'s own, another\'s, broken ones, any bytes at all, for any number of them', async () => {
  const fast = makeScanFast(await load(), memoChecks), want = inFull(memoChecks.checkChain);
  const memos = chainMemos.filter((m) => m?.length === 1152);
  for (let i = 0; i < 40; i++) { const m = new Uint8Array(randomBytes(1152)); if (i % 8) m.set(pointOf(rand()), KEM_CT); if (i === 9) m.fill(0, 0, KEM_CT); if (i === 10) m.fill(255, 0, KEM_CT); memos.push(m); }
  const all = memos.map((m) => want(alice.secret, m));
  assert.ok(memos.length === 74 && all.filter(Boolean).length > 60);
  assert.deepStrictEqual(answered(fast.chain(alice.secret, memos)), all);
  for (const n of [1, 2, 7, 8, 9, 63, 64, 65]) assert.deepStrictEqual(answered(fast.chain(alice.secret, memos.slice(0, n))), all.slice(0, n), `${n} memos`);
  assert.deepStrictEqual(answered(fast.chain(bob.secret, memos.slice(0, 12))), memos.slice(0, 12).map((m) => want(bob.secret, m)), 'another key');
  for (const [key, ms] of [[{ ...alice.secret, scan: 0n }, memos], [{ ...alice.secret, kem: alice.secret.kem.slice(1) }, memos], [{ scan: alice.secret.scan }, memos], [alice.secret, []], [alice.secret, [memos[0], memos[1].slice(1)]]]) assert.strictEqual(fast.chain(key, ms), null);
  assert.strictEqual(fast.off, false);
  assert.strictEqual(makeScanFast(await load('older'), memoChecks).chain(alice.secret, memos), null, 'the older module has no whole memos');
});

each('the chain\'s memos: the same note, or none, for every one, with the module and without it', async (load) => {
  assert.strictEqual(opened.filter(Boolean).length, 4);
  const fast = makeScanFast(await load(), memoChecks);
  assert.strictEqual(plain(openMemos(chainMemos, alice.secret, fast)), plain(opened));
  assert.strictEqual(fast.off, false);
  assert.strictEqual(plain(openMemos(chainMemos, alice.secret, null)), plain(opened));
});

// ── payment locks, and the Bitcoin pool's leaves ──
each('a payment lock opens, or does not, the same with its shared point worked out by the module', async (load) => {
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

each('a leaf of the Bitcoin pool is received the same with its shared points worked out by the module', async (load) => {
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

each('a module that answers wrongly is found out by its first answer, and nothing is lost', async (load, which) => {
  const real = await load(), steps = which === 'older' ? { pool: ['ecdh'], chain: ['ecdh', 'decapsulate'] } : { pool: ['pool'], chain: ['chain'] };
  const lying = (name) => ({ ...real, [name]: (n) => { const r = real[name](n); new Uint8Array(real.memory.buffer, real.buf(), 64)[20] ^= 1; return r; } });
  const broken = (name) => ({ ...real, [name]: () => { throw new WebAssembly.RuntimeError('unreachable'); } });
  for (const made of [lying, broken]) {
    for (const name of steps.pool) { const a = makeScanFast(made(name), probe.checks); assert.deepStrictEqual(probe.maybeMany(me, poolMemos, a), verdicts, name); assert.strictEqual(a.off, true, name); }
    for (const name of steps.chain) { const b = makeScanFast(made(name), memoChecks); assert.strictEqual(plain(openMemos(chainMemos, alice.secret, b)), plain(opened), name); assert.strictEqual(b.off, true, name); }
    const c = makeScanFast(made('ecdh'), memoChecks);
    assert.strictEqual(c.shared(me, [pointOf(rand())]), null);
    assert.strictEqual(c.off, true);
  }
  const deaf = makeScanFast({ ...real, ecdh: (n) => { new Uint8Array(real.memory.buffer, real.buf(), n * 33).fill(0); return 1; }, ...(real.pool && { pool: (n) => { new Uint8Array(real.memory.buffer, real.buf(), n * 169).fill(0); return 1; }, chain: (n) => { new Uint8Array(real.memory.buffer, real.buf(), n * 49).fill(0); return 1; } }) }, { ...memoChecks, ...probe.checks });
  assert.deepStrictEqual(probe.maybeMany(me, poolMemos, deaf), verdicts, 'a memo it says nothing of is read in script');
  assert.strictEqual(plain(openMemos(chainMemos, alice.secret, deaf)), plain(opened));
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

each('the walk over bridge mints finds the script\'s notes, in its order, and tries as many candidates', async (load) => {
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

each('a walk the module cannot do is done in script, and the module goes on', async (load) => {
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

each('a module that misses a note of the walk, or names one that is not there, loses and invents nothing', async (load) => {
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

each('the last search of a call answers for all of them: a module that goes wrong in the middle, or cannot do the last, has every one done in script', async (load) => {
  const real = await load();
  for (const wrongFrom of [1, 4, nulls.length - 1]) {
    let n = 0;
    const fast = makeScanFast({ ...real, walk: (o, w) => { const k = real.walk(o, w); return n++ >= wrongFrom ? 0 : k; } });
    assert.strictEqual(plain(await walk(fast)), plain(walked), `wrong from search ${wrongFrom}`);
    assert.strictEqual(fast.off, true);
  }
  // the last of them has the blinding's own point in its grid, which the module leaves to the script: what it said of the others is then not proved, and they are done again
  const ours = [...pts.slice(0, 5), [9n, G.multiply(deriveBlinding(null, nulls.at(-1).n))]], fast = makeScanFast(await load());
  let asked = 0;
  assert.strictEqual(plain(await walk({ walk: (job) => { asked++; return fast.walk(job); } }, { pts: ours })), plain(await walk(null, { pts: ours })));
  assert.strictEqual(asked, nulls.length, 'each was asked of the module once');
  // a transaction with no leaf to look for, before one with some
  const bare = [{ n: word(), want: new Set() }, ...nulls];
  assert.strictEqual(plain(await walk(fast, { nulls: bare })), plain(await walk(null, { nulls: bare })));
  assert.strictEqual(fast.off, false);
});

test('no round amount above all there is of the asset is tried, and an amount that was given always is', async () => {
  const H = bppH(), all = await valuePoints({ H, maxExp: 4 }), some = await valuePoints({ H, maxExp: 4, most: 21000n, values: [99999n] });
  assert.deepStrictEqual(some.map(([v]) => v).slice(1), all.map(([v]) => v).filter((v) => v <= 21000n));
  assert.strictEqual(some[0][0], 99999n);
  const at = new Map(all.map(([v, P]) => [v, P]));
  for (const [v, P] of some.slice(1)) assert.ok(P.equals(at.get(v)));
  assert.strictEqual((await valuePoints({ H, maxExp: 15, most: 2_100_000_000_000_000n })).length, 1281);
  assert.strictEqual((await valuePoints({ H, maxExp: 15 })).length, 1449);
});

// ── the walk over one's own deposits ──
const worthOf = (ps) => Uint8Array.from(ps.flatMap(([v]) => [...b32(v).subarray(24)]));
const b0x = (x) => '0x' + hex(b32(x));
const job = (ps, over = {}) => ({ grid: gridBytes(ps), worth: worthOf(ps), blinding: rand(), owner: b32(rand()), asset: b32(rand()), check: () => true, ...over });
const idsOf = (ps, { blinding, owner, asset }) => ps.map(([v, P]) => { const { x, y } = P.add(G.multiply(blinding)).toAffine(); return pool.depositId('0x' + hex(asset), v, b0x(x), b0x(y), '0x' + hex(owner)).slice(2, 18); }).join('');

each('the ids of the deposits a key could have made are the pool\'s own, for every amount, blinding, owner and asset', async (load) => {
  const fast = makeScanFast(await load()), many = [...pts.slice(0, 40), [(1n << 64n) - 1n, pts[40][1]], [1n, pts[41][1]], [1n << 63n, pts[42][1]]], few = pts.slice(7, 24);
  const first = job(many), jobs = [[many, first], [many, { ...first, blinding: rand() }], [many, { ...first, owner: b32(rand()) }], [many, { ...first, asset: b32(rand()) }], [few, job(few)], [many, first]];
  for (const [ps, j] of jobs) { let seen = null; const got = fast.deposits({ ...j, check: (b) => { seen = hex(b); return true; } }); assert.strictEqual(hex(got), idsOf(ps, j)); assert.strictEqual(seen, hex(got)); }
  assert.strictEqual(plain(await walk(fast)), plain(walked), 'the other search gives its own points');
  assert.strictEqual(hex(fast.deposits(first)), idsOf(many, first), 'and this one its own again');
  assert.strictEqual(fast.off, false);
});

each('deposits the module cannot work out are left to the script, and an answer that is not believed is its last', async (load) => {
  const fast = makeScanFast(await load()), few = pts.slice(0, 20), j = job(few), mine = G.multiply(j.blinding);
  for (const P of [mine, mine.negate()]) assert.strictEqual(fast.deposits(job([...few, [5n, P]], { blinding: j.blinding })), null);
  for (const over of [{ blinding: 0n }, { blinding: 1n << 256n }, { owner: new Uint8Array(31) }, { asset: new Uint8Array(33) }, { worth: worthOf(few.slice(1)) }, { grid: new Uint8Array(0), worth: new Uint8Array(0) }, { grid: new Uint8Array(64 * 20).fill(255) }]) assert.strictEqual(fast.deposits({ ...j, ...over }), null);
  assert.strictEqual(hex(fast.deposits(j)), idsOf(few, j));
  assert.strictEqual(fast.off, false);
  assert.strictEqual(fast.deposits({ ...j, check: () => false }), null);
  assert.strictEqual(fast.off, true);
  assert.strictEqual(fast.deposits(j), null);
});

each('no key is left in the module after a call', async (load, which) => {
  const x = await load(), fast = makeScanFast(x, { ...memoChecks, ...probe.checks });
  fast.shared(alice.secret.scan, [pointOf(rand())]);
  if (which === 'older') fast.decapsulate(alice.secret.kem, [chainMemos[0].subarray(0, KEM_CT)]);
  else { assert.ok(fast.chain(alice.secret, chainMemos.slice(0, 9))); assert.ok(fast.pool(alice.secret.scan, [new Uint8Array(Buffer.from(poolMemos[0].slice(2), 'hex'))])); }
  await walk(fast, { nulls: nulls.slice(0, 1) });
  const own = job(pts.slice(0, 20));
  fast.deposits(own);
  assert.strictEqual(fast.off, false);
  const all = Buffer.from(x.memory.buffer), scan = Buffer.from(alice.secret.scan.toString(16).padStart(64, '0'), 'hex');
  assert.strictEqual(new Uint8Array(x.memory.buffer, x.buf(), 64 * (which === 'older' ? KEM_CT : 1152)).every((b) => b === 0), true);
  for (const [name, k] of Object.entries({ scan, blinding: b32(deriveBlinding(null, nulls[0].n)), owner: Buffer.from(owners[0].notes[0].ownerBytes), 'a deposit\'s blinding': b32(own.blinding), 'a deposit\'s owner': own.owner })) {
    assert.strictEqual(all.includes(k), false, name);
    assert.strictEqual(all.includes(Buffer.from(k).reverse()), false, `${name}, as the curve's arithmetic holds a number`);
  }
  assert.strictEqual(all.includes(Buffer.from(alice.secret.kem.slice(0, 64))), false);
});

// Stronger than looking for the key itself: everything worked out from it is gone too, since another key, with other memos, leaves the very same bytes.
test('two keys leave the same memory behind them', async () => {
  const few = pts.slice(0, 20), g = gridBytes(few), worth = worthOf(few), left = async (secret, kind) => {
    const x = await load(), fast = makeScanFast(x, { ...memoChecks, ...probe.checks }), fresh = (n) => Array.from({ length: n }, () => { const m = new Uint8Array(randomBytes(1152)); m.set(pointOf(rand()), KEM_CT); return m; });
    const does = {
      shared: () => fast.shared(secret.scan, Array.from({ length: 64 }, () => pointOf(rand()))),
      pool: () => fast.pool(secret.scan, fresh(64).map((m) => m.slice(KEM_CT, KEM_CT + 33)).map((p) => Uint8Array.of(...p, ...randomBytes(136)))),
      chain: () => fast.chain(secret, fresh(64)),
      walk: () => fast.walk({ grid: g, pairs: new Uint8Array(randomBytes(64 * 5)), blinding: rand(), leaves: new Uint8Array(randomBytes(32 * 7)), check: () => true }),
      deposits: () => fast.deposits({ grid: g, worth, blinding: rand(), owner: new Uint8Array(randomBytes(32)), asset: new Uint8Array(randomBytes(32)), check: () => true }),
    };
    assert.ok(does[kind](), kind);
    return new Uint8Array(x.memory.buffer.slice(0));
  };
  for (const kind of ['shared', 'pool', 'chain', 'walk', 'deposits']) {
    const a = await left(alice.secret, kind), b = await left(bob.secret, kind);
    assert.strictEqual(a.findIndex((v, i) => v !== b[i]), -1, kind);
  }
});

test('a browser without vectors gets the older module, and one with them the other', async () => {
  const fresh = async (n) => (await import(`../dapp/scan-fast.js?fresh=${n}`)).scanFast(memoChecks), m = chainMemos.slice(2, 3);
  const now = await fresh(1);
  assert.ok(now.chain(alice.secret, m));
  const was = WebAssembly.validate; let asked = null, old = null;
  WebAssembly.validate = (b) => { asked = b; return false; };
  try { old = await fresh(2); } finally { WebAssembly.validate = was; }
  assert.strictEqual(old.chain(alice.secret, m), null);
  assert.strictEqual(hex(old.decapsulate(alice.secret.kem, [m[0].subarray(0, KEM_CT)])[0]), hex(ml_kem768.decapsulate(m[0].subarray(0, KEM_CT), alice.secret.kem)));
  assert.strictEqual(WebAssembly.validate(asked), true, 'what it asks about is a module that a browser with vectors takes');
});

test('where WebAssembly cannot run there is no module, and the script does the work', async () => {
  const was = WebAssembly.instantiate;
  WebAssembly.instantiate = async () => { throw new Error('refused by the page\'s policy'); };
  try { assert.strictEqual(await scanFast(memoChecks), null); } finally { WebAssembly.instantiate = was; }
});
