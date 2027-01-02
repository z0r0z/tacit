// What a page that reads a key's money again (each visit, and each minute it is open) does not do over: a lock's memo that is not the key's is opened once, the leaves below a
// checkpoint are digested once, and the hash is the browser's own where it has one. Each is the same answer as before, so a record an older page kept is still read.
//   node --test tests/pool-visit-cost.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import { makeConfidentialPoolUx, forgetKeys } from '../dapp/confidential-pool-ux.js';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { makeConfidentialTransfer } from '../dapp/confidential-transfer.js';
import { makeConfidentialStealth } from '../dapp/confidential-stealth.js';
import { makeConfidentialAirdrop } from '../dapp/confidential-airdrop.js';
import { signSchnorr, SECP_N } from '../dapp/bulletproofs.js';

const cat = (arrs) => { const t = arrs.reduce((s, a) => s + a.length, 0); const o = new Uint8Array(t); let p = 0; for (const a of arrs) { o.set(a, p); p += a.length; } return o; };
secp.etc.hmacSha256Sync = (key, ...m) => hmac(nobleSha256, key, cat(m));
let scriptHashes = 0;
const sha256 = (b) => { scriptHashes += b.length; return new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest()); };
const deps = { secp, keccak256: keccak_256, sha256, network: 'mainnet', logStore: null };
const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
const transfer = makeConfidentialTransfer({ keccak256: keccak_256 });
const stealth = makeConfidentialStealth({ keccak256: keccak_256, secp, signSchnorr, curveOrder: SECP_N, pool, transfer });
const airdrop = makeConfidentialAirdrop({ stealth, secp, sha256, keccak256: keccak_256, curveOrder: SECP_N, pool, transfer });

const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
const b32 = (h) => String(h).replace(/^0x/, '').padStart(64, '0');
const topic = (sig) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(sig))).toString('hex');
const store = new Map();
globalThis.localStorage = {
  get length() { return store.size; }, key: (i) => [...store.keys()][i] ?? null,
  getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); },
};

const encBytes = (hex) => { const b = String(hex).replace(/^0x/, ''); return w32(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };
const encWords = (xs) => w32(xs.length) + xs.map(b32).join('');
const encBytesArray = (xs) => { const e = xs.map(encBytes); let off = xs.length * 32, head = ''; for (const x of e) { head += w32(off); off += x.length / 2; } return w32(xs.length) + head + e.join(''); };
// a settle that appends these locks and nothing else, as the pool's transaction carries it
function settleInput(lockLeaves, memos) {
  const zero = b32('0x0'), none = encWords([]), F = [w32(1), zero, zero, [none], [none], [none], [none], [none], [none], [none], [none], zero, zero, [none], [none], zero, zero, [encWords(lockLeaves)]];
  let head = '', tail = '';
  for (const f of F) { if (typeof f === 'string') head += f; else { head += w32(F.length * 32 + tail.length / 2); tail += f[0]; } }
  const pv = encBytes(w32(32) + head + tail), proof = encBytes('0x' + 'aa'.repeat(32)), m = encBytesArray(memos);
  return topic('settle(bytes,bytes,bytes[])').slice(0, 10) + w32(96) + w32(96 + pv.length / 2) + w32(96 + (pv.length + proof.length) / 2) + pv + proof + m;
}

const ME = '0x' + '5a'.repeat(32), PAYER = '0x' + '6b'.repeat(32);
const N = 12, MINE = [1, 4, 5, 8, 10];
let _chain = null;
function chain() {
  if (_chain) return _chain;
  const boot = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => { throw new Error('no network'); } });
  const me = boot.identity(ME).pubHex, asset = boot.assetByTicker.cETH.assetId, deadline = 1_900_000_000n;
  const leaves = [], memos = [];
  for (let i = 0; i < N; i++) {
    const to = MINE.includes(i) ? me : '0x' + secp.ProjectivePoint.BASE.multiply(BigInt(i + 77)).toHex(true);
    const ephemeralPriv = BigInt(1000 + i), amount = BigInt(50_000 + i), lBlinding = '0x' + w32(900 + i), refundPub = '0x' + secp.ProjectivePoint.BASE.multiply(BigInt(i + 5)).toHex(true).slice(2);
    const { ownerPub } = stealth.oneTimeAddress({ recipientSpendPub: to, ephemeralPriv });
    const { cx, cy } = pool.commitXY(amount, lBlinding);
    leaves.push(stealth.stealthLockLeafBlind(asset, cx, cy, ownerPub, deadline, refundPub));
    memos.push(airdrop.sealStealthMemo({ recipientSpendPub: to, ephemeralPriv, asset, amount, lBlinding, deadline, refundPub }));
  }
  const tree = new pool.Tree(); for (const l of leaves) tree.insert(l);
  const hash = '0x' + 'cd'.repeat(32), log = { address: boot.cfg.pool, topics: [topic('LockLeavesInserted(uint256,bytes32[])'), '0x' + w32(0)], data: '0x' + w32(32) + encWords(leaves), blockNumber: '0x' + (boot.cfg.deployBlock + 1).toString(16), transactionHash: hash, logIndex: '0x0' };
  return (_chain = { leaves, root: tree.root(), log, input: settleInput(leaves, memos), to: boot.cfg.pool, head: boot.cfg.deployBlock + 200 });
}
let flagsAtOnce = 0, flagsMost = 0;
function page({ flag }) {
  const c = chain(), at = { head: c.head };
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async (url, o) => {
    const q = o && o.body ? JSON.parse(o.body) : null, answer = async (b) => {
      if (b.method === 'eth_blockNumber') return '0x' + at.head.toString(16);
      if (b.method === 'eth_getLogs') return [c.log];
      if (b.method === 'eth_getTransactionByHash') return { input: c.input, to: c.to, hash: b.params[0] };
      if (b.method === 'eth_getStorageAt') {
        if (b.params[1] === '0x54') return '0x' + w32(N);
        if (b.params[1] === '0x55') return c.root;
        flagsAtOnce++; flagsMost = Math.max(flagsMost, flagsAtOnce);
        try { return await flag(b.params[1]); } finally { flagsAtOnce--; }
      }
      return '0x0';
    };
    if (!q) throw new Error('not a node call');
    const one = async (b) => { try { return { jsonrpc: '2.0', id: b.id, result: await answer(b) }; } catch (e) { return { jsonrpc: '2.0', id: b.id, error: { message: e.message } }; } };
    const obj = Array.isArray(q) ? await Promise.all(q.map(one)) : await one(q);
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  } });
  return { ux, at };
}
// how many points are multiplied while `f` runs: what opening memos costs
async function work(f) {
  const P = secp.ProjectivePoint.prototype, was = P.multiply; let n = 0;
  P.multiply = function (...a) { n++; return was.apply(this, a); };
  try { return { value: await f(), n }; } finally { P.multiply = was; }
}

const settled = () => new Promise((r) => setTimeout(r, 60));      // (the record is kept just after the answer)
const newDevice = async () => { await settled(); store.clear(); forgetKeys(); };
// the module the memos are tried with (scan-fast.js) has its first answer for a key checked in script, one multiplication more: done here, so that what is counted below is memos opened
await page({ flag: () => '0x' + w32(0) }).ux.scanStealthLocks({ walletPriv: ME });
await newDevice();

test('a payment\'s memo that is not the key\'s is opened once while the key is open, and again only after the key is forgotten', async () => {
  const { ux, at } = page({ flag: () => '0x' + w32(0) });
  const first = await work(() => ux.scanStealthLocks({ walletPriv: ME }));
  assert.deepEqual(first.value.mine.map((l) => l.lIndex), MINE, 'the key\'s own, in their order');
  at.head += 1;                                                                    // a minute on: a new block, nothing new sent
  const again = await work(() => ux.scanStealthLocks({ walletPriv: ME }));
  assert.deepEqual(again.value.mine, first.value.mine, 'the same payments, whole');
  const each = (first.n - again.n) / (N - MINE.length);
  assert.ok(each >= 1, `the ${N - MINE.length} that are another's are not opened again (${first.n} multiplications, then ${again.n})`);
  const sent = await work(() => ux.scanSentLocks({ walletPriv: ME }));
  assert.equal(sent.value.sent.length, 0);
  const other = await ux.scanStealthLocks({ walletPriv: PAYER });
  assert.equal(other.mine.length, 0, 'another key tries them for itself');
  assert.deepEqual((await ux.scanStealthLocks({ walletPriv: ME })).mine.map((l) => l.lIndex), MINE);
  store.clear(); forgetKeys();
  const after = await work(() => ux.scanStealthLocks({ walletPriv: ME }));
  assert.equal(after.n, first.n, 'forgetting the key forgets what was not its');
});

const lockCks = () => [...store.keys()].filter((k) => k.startsWith('tacit-lock-ck-v1:'));
test('the next visit opens the key\'s own payments and none of the others, and finds the same ones; a payment that came since is opened', async () => {
  await newDevice();
  const day1 = page({ flag: () => '0x' + w32(0) }), first = await work(() => day1.ux.scanStealthLocks({ walletPriv: ME }));
  await day1.ux.scanSentLocks({ walletPriv: ME });
  await settled();
  assert.equal(lockCks().length, 2, 'one record for what was sent to the key and one for what it sent');
  for (const k of lockCks()) { assert.ok(!k.includes(day1.ux.identity(ME).pubHex.slice(2, 20)), 'kept under a hash of the key'); assert.equal(JSON.parse(store.get(k)).upTo, N); }
  forgetKeys();
  const day2 = page({ flag: () => '0x' + w32(0) }), again = await work(() => day2.ux.scanStealthLocks({ walletPriv: ME }));
  assert.deepEqual(again.value.mine, first.value.mine, 'the same payments, whole');
  assert.ok(again.n < first.n * 0.75, `those that are another's are not opened again (${first.n} multiplications, then ${again.n})`);
  assert.equal((await day2.ux.scanSentLocks({ walletPriv: ME })).sent.length, 0);
  assert.equal((await day2.ux.scanStealthLocks({ walletPriv: PAYER })).mine.length, 0, 'another key does not take this one\'s record');
});

test('a record of other payments or other memos is not trusted: every one is opened again', async () => {
  await newDevice();
  const first = await work(() => page({ flag: () => '0x' + w32(0) }).ux.scanStealthLocks({ walletPriv: ME }));
  await settled();
  const [k] = lockCks(), good = JSON.parse(store.get(k));
  for (const bad of [{ ...good, digest: '00'.repeat(32), again: [] }, { ...good, upTo: N + 1, again: [] }, { ...good, v: 2, again: [] }, 'not a record']) {
    store.set(k, typeof bad === 'string' ? bad : JSON.stringify(bad)); forgetKeys();
    const r = await work(() => page({ flag: () => '0x' + w32(0) }).ux.scanStealthLocks({ walletPriv: ME }));
    assert.deepEqual(r.value.mine.map((l) => l.lIndex), MINE); assert.equal(r.n, first.n);
    await settled();
  }
});

test('a record made when there were fewer payments is carried on from: only those that came since are opened', async () => {
  const visit = () => { forgetKeys(); return work(() => page({ flag: () => '0x' + w32(0) }).ux.scanStealthLocks({ walletPriv: ME })); };
  await newDevice();
  const first = await visit(); await settled();
  const again = await visit(), each = (first.n - again.n) / (N - MINE.length);
  const [k] = lockCks(), set = await page({ flag: () => '0x' + w32(0) }).ux.scanLockSet(), memosAt = (i) => (set.lockMemoCandidates?.[i]?.length ? set.lockMemoCandidates[i] : [set.lockMemos[i]]);
  const ten = set.lockLeaves.slice(0, 10).map((l, i) => `${l.toLowerCase()}|${memosAt(i).join(',')};`).join('');
  store.set(k, JSON.stringify({ v: 1, upTo: 10, digest: createHash('sha256').update(ten).digest('hex'), again: MINE.filter((i) => i < 10) }));
  const since = await visit();
  assert.deepEqual(since.value.mine, first.value.mine);
  assert.equal(since.n, again.n + each, 'of the two that came since, one is the key\'s and the other is opened once');
  for (let i = 0; i < 100 && JSON.parse(store.get(k)).upTo !== N; i++) await settled();
  assert.equal(JSON.parse(store.get(k)).upTo, N, 'and the record now covers them');
});

test('whether each was claimed is asked a few at a time and answered beside its own payment; one that could not be read says so', async () => {
  const { ux: u0 } = page({ flag: () => '0x' + w32(0) });
  const order = (await u0.scanStealthLocks({ walletPriv: ME })).mine.map((l) => l.leaf);
  const asked = [];
  const { ux } = page({ flag: async (slot) => { const i = asked.push(slot) - 1; await new Promise((r) => setTimeout(r, 40 - 8 * i)); if (i === 2) return null; return '0x' + w32(i % 2); } });
  flagsMost = 0;
  const mine = (await ux.scanStealthLocks({ walletPriv: ME })).mine;
  assert.deepEqual(mine.map((l) => l.leaf), order, 'the payments stay in their order, whichever answer came first');
  assert.ok(flagsMost > 1 && flagsMost <= 4, `several at a time, and not all (${flagsMost})`);
  assert.equal(mine[0].spent, false); assert.equal(mine[1].spent, true); assert.equal(mine[3].spent, true); assert.equal(mine[4].spent, false);
  assert.equal(mine[2].spent, null, 'no answer is not "unclaimed"');
});

// a pool of `n` note leaves, none of them the key's, whose memos are so much text (opening one fails at once: what is under test is the digest)
function notesPage(n) {
  const boot = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => { throw new Error('no network'); } });
  const leaves = Array.from({ length: n }, (_, i) => w32(7_000_000 + i)), memos = leaves.map((_, i) => '0x' + w32(i).repeat(3));
  const log = { address: boot.cfg.pool, topics: [topic('LeavesInserted(uint256,bytes32[],bytes[])'), '0x' + w32(0)], data: '0x' + w32(64) + w32(64 + 32 + 32 * n) + encWords(leaves) + encBytesArray(memos), blockNumber: '0x' + (boot.cfg.deployBlock + 1).toString(16), transactionHash: '0x' + 'ab'.repeat(32), logIndex: '0x0' };
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async (url, o) => {
    const q = o && o.body ? JSON.parse(o.body) : null;
    const answer = (b) => (b.method === 'eth_blockNumber' ? '0x' + (boot.cfg.deployBlock + 200).toString(16) : b.method === 'eth_getLogs' ? [log] : '0x0');
    const obj = Array.isArray(q) ? q.map((b) => ({ id: b.id, result: answer(b) })) : { result: q ? answer(q) : null };
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  } });
  return ux;
}
const kept = () => [...store.entries()].filter(([k]) => k.startsWith('tacit-memo-ck-v1:')).map(([, v]) => JSON.parse(v));
// runs `f` with the browser's hash in place of Node's, counted; `off`: a page with none (http://, an old browser)
async function withBrowserHash(how, f) {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'crypto'), real = globalThis.crypto; let n = 0;
  const subtle = how === 'off' ? undefined : { digest: async (name, b) => { n++; if (how === 'broken') throw new Error('not here'); return real.subtle.digest(name, b); } };
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: (a) => real.getRandomValues(a), subtle } });
  try { return { value: await f(), n }; } finally { Object.defineProperty(globalThis, 'crypto', was); }
}

test('the checkpoint an older page kept is read, whichever hash made it, and the leaves below it are digested once in a visit', async () => {
  // what the page before this one wrote: the same fold, all of it in script
  const N = 700, fold = (h, b) => createHash('sha256').update(h).update(b).digest();
  const text = (i) => `0x${w32(7_000_000 + i)}|0x${w32(i).repeat(3)};`;
  const old = (n) => { let h = Buffer.alloc(32); for (let i = 0; i < n; i += 256) h = fold(h, Buffer.from(Array.from({ length: Math.min(256, n - i) }, (_, k) => text(i + k)).join(''))); return h.toString('hex'); };
  const digests = [];
  for (const how of ['on', 'off', 'broken']) {
    store.clear();
    await withBrowserHash(how, () => notesPage(N).balance(ME, { cbtc: false, bridge: false }));
    assert.equal(kept().length, 1, `${how}: the scan kept a checkpoint`);
    digests.push(kept()[0].digest);
    assert.equal(kept()[0].upTo, N);
  }
  assert.deepEqual(new Set(digests.map((d) => d.replace(/^0x/, ''))), new Set([old(N)]), 'one digest, with the browser\'s hash, without it, and as the older page made it');
  // a visit later, over the record the older page kept: trusted, and only its last, part-filled block is hashed in script
  const [rec] = kept(), key = [...store.keys()].find((k) => k.startsWith('tacit-memo-ck-v1:'));
  store.set(key, JSON.stringify({ ...rec, digest: (rec.digest.startsWith('0x') ? '0x' : '') + old(N) }));
  const ux = notesPage(N), scan = ux.indexer._memo.scanSliced; let covered;
  ux.indexer._memo.scanSliced = (a, b, c, d, o) => { covered = o && o.covered; return scan(a, b, c, d, o); };
  const r = await withBrowserHash('on', () => ux.balance(ME, { cbtc: false, bridge: false }));
  assert.equal(covered?.upTo, N, 'the older page\'s checkpoint is trusted');
  assert.equal(r.n, Math.floor(N / 256), 'each whole block went through the browser\'s hash once: the check and the checkpoint written after it share them');
});

test('the chain wallet reads hex as it did before, whole, odd, prefixed or not hex at all', () => {
  const src = readFileSync(new URL('../dapp/tacit-chain-wallet.js', import.meta.url), 'utf8');
  const from = src.indexOf('const NIB = '), to = src.indexOf('const bytes = (h, n, what)', from);
  assert.ok(from > 0 && to > from);
  const unhex = new Function(`${src.slice(from, to)}\nreturn unhex;`)();
  const was = (h) => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));
  const any = (n) => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n))).toString('hex');
  const cases = ['', '0x', '0', '0x0', 'f', '0xABCDEF', 'abCDef01', '0xabc', 'abc', '0x0x12', 'zz', '0xzz11', '11zz', '1', '0x1g', 'é1', '12é3', '0X12', ' 12', '12 ', '-1', '+1', '0x-1ff', 'ff\n11', '\n\n', 255, 12345n, null, undefined, '0x' + any(1152), any(1152), '0x' + any(33).toUpperCase(), any(32) + '0'];
  for (const c of cases) assert.deepEqual(unhex(c), was(c), JSON.stringify(typeof c === 'bigint' ? String(c) : c));
});
