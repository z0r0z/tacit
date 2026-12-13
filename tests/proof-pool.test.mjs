// The proof pool (worker/src/proof-pool.js) and its routes: a wrap's program input is read back and names its own deposit, leaf,
// chain binding and memo root; a page's request is deduped and capped; a miner leases the oldest job, one at a time, and a lease
// that runs out puts it back; a proof whose public values are not its job's, or that the verifier refuses, is a strike and the job
// goes back; a good proof is kept for the page without its input and credits its miner once, up to the day's cap; results, stats
// and the day's tally read what happened. The verifier is stubbed; the public values check runs on a real mainnet wrap's.
// Run: node --test tests/proof-pool.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as secp from '@noble/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { makeConfidentialLp } from '../dapp/confidential-lp.js';
import { makeConfidentialPoolUx } from '../dapp/confidential-pool-ux.js';
import { knownAssets, makeProofPool, buildProofPool, payFactor, payFor, drawOf, readWrapStdin, wrapExpect, wrapOpens, proofFits, verifyCalldata, proofPoolConfig, clientOf, PROOF_POOL, parseMinLand, DEFAULT_MIN_LAND } from '../worker/src/proof-pool.js';
import { CONFIDENTIAL_DEPLOYMENTS } from '../dapp/confidential-deployments.js';
import { stdinFor } from '../dapp/sp1-stdin.js';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import worker, { ethCallVerdict, simulateSettle, poolChain, encodeStatusCalls, decodeStatusResults } from '../worker/src/index.js';

const FIX = new URL('./fixtures/sp1-stdin/', import.meta.url);
const WRAP_OP = JSON.parse(readFileSync(new URL('wrap.op.json', FIX), 'utf8'));
const WRAP_BIN = new Uint8Array(readFileSync(new URL('wrap.bin', FIX)));
const MAINNET = JSON.parse(readFileSync(new URL('./fixtures/proof-pool/mainnet-wrap.json', import.meta.url), 'utf8'));
const hx = (b) => '0x' + bytesToHex(b);

// A wrap's input and what its proof must commit to; `i` makes a different deposit (the value), `memo` a different memo only. Each
// is signed as a page signs it, so it opens.
const KIT = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
function wrapJob(i = 0, memo = null, nonce = 0x77n + BigInt(i), asset = WRAP_OP.asset) {
  const value = 1500n + BigInt(i), r = 0x1234n + BigInt(i);
  const { cx, cy } = KIT.commitXY(value, r);
  const dep = KIT.depositId(asset, value, cx, cy, WRAP_OP.owner);
  const sig = KIT.openingSigma(value, r, KIT.intentContext('tacit-wrap-intent-v1', WRAP_OP.chainBinding, asset, dep, [[cx, cy, WRAP_OP.owner]], [value]), nonce);
  const op = { ...WRAP_OP, asset, value: String(value), cx, cy, sigR: sig.R, sigZ: sig.z, ...(memo ? { memoHashes: [memo] } : {}) };
  const bytes = stdinFor('wrap', op);
  return { stdin: hx(bytes), bytes, expect: wrapExpect(readWrapStdin(bytes)), id: bytesToHex(sha256(bytes)).slice(0, 32) };
}
// abi.encode(PublicValues): the tuple's 31 fields (field k in word 1 + k), the chain binding, the memo root, `leaves` and
// `depositsConsumed`, every other list empty and every other word zero unless `fields` names it (field 2 is spendRoot, 11 bitcoinSpentRoot).
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const PV_LISTS = new Set([3, 4, 5, 6, 7, 8, 9, 10, 13, 14, 17, 18, 19, 22, 23, 24, 25, 26, 28, 29, 30]);
function pvFor(e, { leaves = [e.leaf], deposits = [e.depositId], chainBinding = e.chainBinding, memoRoot = e.memoRoot, fields = {} } = {}) {
  const head = [], tail = [];
  for (let f = 0; f < 31; f++) {
    if (!PV_LISTS.has(f)) { head.push(word(fields[f] ?? (f === 0 ? 1 : f === 1 ? chainBinding : f === 27 ? memoRoot : 0))); continue; }
    const items = f === 4 ? leaves : f === 5 ? deposits : [];
    head.push(word(32 * (31 + tail.length))); tail.push(word(items.length), ...items.map(word));
  }
  return '0x' + word(32) + head.join('') + tail.join('');
}
const PROOF = '0x' + 'ab'.repeat(260);
const MINER = '0x' + '11'.repeat(20), MINER2 = '0x' + '22'.repeat(20), MINER3 = '0x' + '33'.repeat(20);
const kv = () => { const m = new Map(); return { m, async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, String(v)); }, async delete(k) { m.delete(k); } }; };
const T0 = Date.UTC(2026, 9, 26, 1), DAY0 = Math.floor(T0 / 86_400_000);

// A pool on a fake KV and clock, with a verifier that answers `verdict` (default: takes every proof) and counts its calls. The pool's own
// split of a proof's points (a share for the work, the rest at the landing, a budget, a back pay) is off unless a test sets it: the landing
// tests below are about the pure landing rule, and the work share has its own section.
function harness({ cfg = {}, verdict = () => ({ ok: true }), chain, store } = {}) {
  const h = { t: T0, calls: 0, store: store || kv(), verdict };
  let n = 0;
  h.pool = makeProofPool({ kv: h.store, cfg: { ...PROOF_POOL, turnMs: 0, workPct: 0, workBudget: 0, backpay: false, ...cfg }, now: () => h.t, random: () => `lease-${++n}`, verify: async (p) => { h.calls++; return h.verdict(p); }, chain });
  return h;
}

test('the input: a wrap\'s program input is read back from its bytes, and names the deposit and leaf the pool computes for it', () => {
  const w = readWrapStdin(WRAP_BIN);
  assert.equal(w.value, 1500n);
  assert.equal(hx(w.asset), WRAP_OP.asset); assert.equal(hx(w.cx), WRAP_OP.cx); assert.equal(hx(w.owner), WRAP_OP.owner);
  const kit = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
  const e = wrapExpect(w);
  assert.equal(e.leaf, kit.leaf(WRAP_OP.asset, WRAP_OP.cx, WRAP_OP.cy, WRAP_OP.owner).toLowerCase());
  assert.equal(e.depositId, kit.depositId(WRAP_OP.asset, 1500n, WRAP_OP.cx, WRAP_OP.cy, WRAP_OP.owner).toLowerCase());
  assert.equal(e.chainBinding, WRAP_OP.chainBinding);
  assert.equal(e.memoRoot, hx(keccak_256(concatBytes(new Uint8Array(32), hexToBytes(WRAP_OP.memoHashes[0].slice(2))))));
  // Anything else is refused: another op, a root that is not zero, two memo hashes, a byte more or less.
  const bad = (bytes, re) => assert.throws(() => readWrapStdin(bytes), re);
  bad(new Uint8Array(readFileSync(new URL('transfer.bin', FIX))), /sixteen entries|wrap|zero|bytes/);
  const rooted = WRAP_BIN.slice(); rooted[8 + 8 + 40 + 8 + 8] = 1; bad(rooted, /no root/);
  bad(stdinFor('wrap', { ...WRAP_OP, memoHashes: [WRAP_OP.memoHashes[0], WRAP_OP.memoHashes[0]] }), /sixteen entries/);
  bad(concatBytes(WRAP_BIN, new Uint8Array(1)), /nothing after/);
  bad(WRAP_BIN.subarray(0, WRAP_BIN.length - 1), /ends early|nothing after/);
  const opType = WRAP_BIN.slice(); const at = 8 + 6 * 48 + 12 + 8; assert.equal(opType[at], 0); opType[at] = 1; bad(opType, /OP_WRAP/);
});

test('the proof: public values fit only their own wrap (read on a real mainnet wrap\'s); the verifier call is encoded as cast encodes it', () => {
  const e = MAINNET.expect;
  assert.equal(proofFits(MAINNET.publicValues, e), true);
  for (const k of ['leaf', 'depositId', 'chainBinding', 'memoRoot']) assert.equal(proofFits(MAINNET.publicValues, { ...e, [k]: '0x' + '00'.repeat(31) + '01' }), false, `another ${k}`);
  assert.equal(proofFits(MAINNET.publicValues.slice(0, 2 + 64 * 30), e), false, 'cut short');
  assert.equal(proofFits('0x1234', e), false);
  assert.equal(proofFits(null, e), false);
  // Its memo root is the running keccak over the one memo's hash, as the guest and the pool compute it.
  const memoHash = keccak_256(hexToBytes(MAINNET.memo.slice(2)));
  assert.equal(wrapExpect({ ...readWrapStdin(WRAP_BIN), memoHash }).memoRoot, e.memoRoot);
  // A synthetic proof of a test wrap fits it and no other: not one with another value, nor one with the same note and another memo.
  const a = wrapJob(0), b = wrapJob(1), c = wrapJob(0, '0x' + '77'.repeat(32));
  assert.equal(proofFits(pvFor(a.expect), a.expect), true);
  assert.equal(proofFits(pvFor(a.expect), b.expect), false);
  assert.equal(a.expect.depositId, c.expect.depositId); assert.equal(a.expect.leaf, c.expect.leaf);
  assert.equal(proofFits(pvFor(a.expect), c.expect), false, 'same deposit and leaf, another memo');
  assert.equal(proofFits(pvFor(a.expect, { leaves: [a.expect.leaf, a.expect.leaf] }), a.expect), false, 'a second leaf');
  assert.equal(proofFits(pvFor(a.expect, { deposits: [] }), a.expect), false, 'no deposit');
  // The same wrap proved against a root (each one the settle checks against the pool's own), or with a deadline, is not this job's:
  // spendRoot, bitcoinSpentRoot, bitcoinBurnRoot, deadline, lockSetRoot, refundNotBefore, cdpPositionRoot, and the version.
  assert.equal(pvFor(MAINNET.expect), MAINNET.publicValues.toLowerCase(), 'the full encoding is the mainnet proof\'s, word for word');
  for (const f of [2, 11, 12, 15, 16, 20, 21]) assert.equal(proofFits(pvFor(a.expect, { fields: { [f]: '0x' + 'de'.repeat(32) } }), a.expect), false, `field ${f} set`);
  assert.equal(proofFits(pvFor(a.expect, { fields: { 0: 2 } }), a.expect), false, 'another version');
  for (const f of [2, 11, 12, 16, 21]) {
    const pv = MAINNET.publicValues.slice(0, 2 + 64 * (f + 1)) + 'de'.repeat(32) + MAINNET.publicValues.slice(2 + 64 * (f + 2));
    assert.equal(proofFits(pv, e), false, `the mainnet proof's public values with field ${f} changed`);
  }
  // cast calldata "verifyProof(bytes32,bytes,bytes)" 0x006c…e3 0x0102…35 0xabcdef
  assert.equal(verifyCalldata({ vkey: '0x006cd47fd23937a6d247696cace28c22d2c6a8280447e6ac45a3571de232d6e3', publicValues: '0x0102030405060708091011121314151617181920212223242526272829303132333435', proof: '0xabcdef' }),
    '0x41493c60006cd47fd23937a6d247696cace28c22d2c6a8280447e6ac45a3571de232d6e3000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000c00000000000000000000000000000000000000000000000000000000000000023010203040506070809101112131415161718192021222324252627282930313233343500000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000003abcdef0000000000000000000000000000000000000000000000000000000000');
});

test('bounds: a job nobody proves expires and frees its place, a day takes only so many new jobs from all askers together, and an input is small', async () => {
  assert.ok(PROOF_POOL.maxStdinBytes <= 8 * 1024 && WRAP_BIN.length < PROOF_POOL.maxStdinBytes / 2, 'a real wrap\'s input is far under the limit');
  assert.equal(proofPoolConfig({ POOL_OPEN_MS: '7200000', POOL_MAX_NEW_DAY: '5' }).openMs, 7_200_000);
  assert.equal(proofPoolConfig({ POOL_OPEN_MS: '1000' }).openMs, PROOF_POOL.openMs, 'under an hour is refused'); assert.equal(proofPoolConfig({ POOL_MAX_NEW_DAY: '0' }).maxNewPerDay, PROOF_POOL.maxNewPerDay);
  // every open job's record carries an expiry a little past openMs
  const ttls = new Map(), base = kv(), store = { ...base, async put(k, v, o) { if (o && o.expirationTtl) ttls.set(k, o.expirationTtl); return base.put(k, v, o); } };
  const h = harness({ cfg: { openMs: 3_600_000, maxPending: 10, reqPerClientDay: 50 }, store });
  const a = wrapJob(0);
  assert.equal((await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'c1' })).status, 200);
  assert.equal(ttls.get(`pp:job:${a.id}`), 3600 + 3600, 'the open job expires with its place in the queue (an hour of grace past openMs)');
  // a job that is older than openMs is let go from the queue the next time anyone posts, so it no longer holds one of the places
  h.t += 3_600_001;
  const b = wrapJob(1);
  assert.equal((await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'c2' })).status, 200);
  const q = JSON.parse(h.store.m.get('pp:queue'));
  assert.deepEqual(q.map((e) => e.id), [b.id], 'only the new job holds a place');
  // all askers together: the day's new jobs stop at maxNewPerDay, a job already open is still deduped, and the next day starts again
  const g = harness({ cfg: { maxNewPerDay: 3, maxPending: 100, reqPerClientDay: 50 } });
  for (let i = 0; i < 3; i++) { const j = wrapJob(10 + i); assert.equal((await g.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: `x${i}` })).status, 200); }
  const over = wrapJob(20), r = await g.pool.request({ type: 'wrap', stdin: over.stdin, expect: over.expect, client: 'x9' });
  assert.deepEqual([r.status, r.body.code], [429, 'pool_full'], 'the fourth new job of the day is turned away whoever asks');
  const again = wrapJob(10); assert.equal((await g.pool.request({ type: 'wrap', stdin: again.stdin, expect: again.expect, client: 'x5' })).body.deduped, true, 'a job already open is not a new one');
  g.t += 86_400_000;
  assert.equal((await g.pool.request({ type: 'wrap', stdin: over.stdin, expect: over.expect, client: 'x9' })).status, 200, 'the next day takes new jobs again');
});

test('config: the environment sets each number within its bounds, and a bad value keeps the default', () => {
  const c = proofPoolConfig({ POOL_REQ_IP_DAILY: '4', POOL_MAX_PENDING: '10', POOL_LEASE_MS: '600000', POOL_KEEP_MS: 'soon', POINTS_MINE_PER_PROOF: '25', POINTS_MINE_DAILY_CAP: '-1' });
  assert.equal(c.reqPerClientDay, 4); assert.equal(c.maxPending, 10); assert.equal(c.leaseMs, 600_000);
  assert.equal(c.keepMs, PROOF_POOL.keepMs); assert.equal(c.pointsPerProof, 25); assert.equal(c.proofsPerMinerDay, PROOF_POOL.proofsPerMinerDay);
  assert.deepEqual({ ...proofPoolConfig({}), minLand: 0, minLandView: 0, assetGuard: 0 }, { ...PROOF_POOL, minLand: 0, minLandView: 0, assetGuard: 0 }, 'an empty environment is the pool\'s own numbers, but for the floors and the asset guard');
  assert.ok(Object.keys(proofPoolConfig({}).minLand).length >= 4, 'which come with defaults');
  assert.equal(proofPoolConfig({ POOL_TURN_MS: '0' }).turnMs, 0, 'POOL_TURN_MS=0 puts first-to-ask back');
  assert.equal(proofPoolConfig({ POOL_TURN_MS: '45000' }).turnMs, 45_000);
  assert.equal(proofPoolConfig({ POOL_TURN_MS: '-5' }).turnMs, PROOF_POOL.turnMs);
  assert.equal(proofPoolConfig({ POOL_HOUSE_TAKEOVER_MS: '0' }).houseTakeoverMs, 0, 'POOL_HOUSE_TAKEOVER_MS=0 turns the takeover off');
  assert.equal(proofPoolConfig({ POOL_HOUSE_TAKEOVER_MS: '900000' }).houseTakeoverMs, 900_000);
  assert.equal(proofPoolConfig({ POOL_HOUSE_TAKEOVER_MS: 'soon' }).houseTakeoverMs, PROOF_POOL.houseTakeoverMs);
  assert.equal(proofPoolConfig({ POOL_TICKETS_PER_ADDRESS: '5' }).ticketsPerAddress, 5);
  assert.equal(proofPoolConfig({ POOL_TICKETS_PER_ADDRESS: '0' }).ticketsPerAddress, PROOF_POOL.ticketsPerAddress, 'at least one ticket');
});

test('stats: who posts is counts only: the jobs taken, the urgent ones, the places by how many each posted, and the sizes against the floor', async () => {
  const h = harness({ cfg: { minLand: { [TEST_ASSET]: 1600n }, reqPerClientDay: 50, maxNewPerDay: 100, maxPending: 100 } });
  const post = (job, client, urgent = false) => h.pool.request({ type: 'wrap', stdin: job.stdin, expect: job.expect, client, urgent });
  assert.deepEqual((await h.pool.stats()).body.posted, { today: 0, cap: 100, perPlace: 50, urgent: 0, places: {}, sizes: {}, open: NO_OPEN }, 'a day with no posts');
  // c1 posts three (under the floor, up to ten times it, more), c2 one under the floor and marked urgent, c3 one under it
  for (const [job, client, urgent] of [[wrapJob(0), 'c1'], [wrapJob(100), 'c1'], [wrapJob(14500), 'c1'], [wrapJob(1), 'c2', true], [wrapJob(2), 'c3']]) assert.equal((await post(job, client, urgent)).status, 200);
  assert.equal((await post(wrapJob(0), 'c1')).body.deduped, true, 'the same input again');
  assert.equal((await post(wrapJob(3), 'c3', true)).status, 200);
  const s = (await h.pool.stats()).body.posted;
  assert.deepEqual(s, { today: 6, cap: 100, perPlace: 50, urgent: 2, places: { '1': 1, '2-3': 2 }, sizes: { dust: 4, small: 1, large: 1 }, open: NO_OPEN }, 'a repeat is no new job; a place moves up a band as it posts');
  assert.ok(!/c1|c2|c3/.test(JSON.stringify(s)), 'nothing in it names a place');
  // a place that has posted many is counted in the top band, and a new day starts again
  const g = harness({ cfg: { reqPerClientDay: 50, maxNewPerDay: 100, maxPending: 100 } });
  for (let i = 0; i < 26; i++) await g.pool.request({ type: 'wrap', stdin: wrapJob(i).stdin, expect: wrapJob(i).expect, client: 'busy' });
  assert.deepEqual((await g.pool.stats()).body.posted.places, { '1': 0, '2-3': 0, '4-9': 0, '10-24': 0, '25+': 1 });
  g.t += 86_400_000;
  assert.deepEqual((await g.pool.stats()).body.posted, { today: 0, cap: 100, perPlace: 50, urgent: 0, places: {}, sizes: {}, open: NO_OPEN }, 'a new day');
});

const NO_OPEN = { assets: 0, more: 0, top: [], digits: {} };

test('knownAssets: the pool\'s own table, the share asset of each farm pool and standalone farm (the app\'s own derivation of it), and the extras named; nothing else', () => {
  const dep = CONFIDENTIAL_DEPLOYMENTS.mainnet, k = knownAssets();
  for (const a of dep.assets) assert.ok(k.has(a.assetId.toLowerCase()), `${a.ticker || a.assetId} is known`);
  const farms = [...dep.farm.pools, ...dep.farm.standalone];
  assert.ok(dep.farm.pools.length > 0 && dep.farm.standalone.length > 0);
  // the share asset id the config lists is the app's own derivation (dapp/confidential-lp.js) of the pool id, so neither is a second copy that could drift
  const lp = makeConfidentialLp({ keccak256: keccak_256, pool: {}, kernelSign: () => {}, rangeProve: () => {} });
  for (const p of farms) { assert.equal(p.lpAsset.toLowerCase(), lp.lpShareId(p.poolId).toLowerCase(), `${p.pair}: the listed share asset is the derived one`); assert.ok(k.has(p.lpAsset.toLowerCase()), `${p.pair} is known`); }
  assert.equal(k.size, new Set(dep.assets.map((a) => a.assetId.toLowerCase())).size + farms.length, 'those and no more');
  assert.equal(k.has(TEST_ASSET), false, 'the test wrap\'s asset is in no table');
  const x = '0x' + 'ab'.repeat(32);
  assert.equal(knownAssets(` ${x.toUpperCase().replace('0X', '0x')} , 0x1234, nonsense,,`).has(x), true, 'an extra, trimmed and lower-cased');
  assert.equal(knownAssets('0x1234, nonsense, ').size, k.size, 'a malformed extra is ignored');
  assert.equal(knownAssets('', null).size, 0, 'no deployment, no assets');
  // a farm that lists no share asset has it derived from its pool id; one with neither adds nothing
  const pid = farms[0].poolId;
  assert.deepEqual([...knownAssets('', { farm: { pools: [{ poolId: pid }, { pair: 'none' }] } })], [lp.lpShareId(pid).toLowerCase()]);
  assert.deepEqual([...proofPoolConfig({ POOL_EXTRA_ASSETS: x }).known].filter((a) => !k.has(a)), [x], 'the config reads POOL_EXTRA_ASSETS');
  assert.equal(proofPoolConfig({}).known.size, k.size);
});

test('stats: the jobs of assets with no floor are counted by asset (the first bytes of the id), and by digits, split into the ones the pool knows and the ones it does not', async () => {
  const other = (n) => '0x' + n.toString(16).padStart(2, '0') + 'cd'.repeat(31);   // a different asset per n
  const h = harness({ cfg: { known: new Set([TEST_ASSET, other(2)]), minLand: { [other(9)]: 1600n }, reqPerClientDay: 100, maxNewPerDay: 400, maxPending: 400 } });
  const post = (job, client) => h.pool.request({ type: 'wrap', stdin: job.stdin, expect: job.expect, client });
  const nonce = (i) => 0x77n + BigInt(i);
  let i = 0;
  const jobOf = (asset, at = i++) => wrapJob(at, null, nonce(at), asset);
  for (let n = 0; n < 3; n++) assert.equal((await post(jobOf(TEST_ASSET), `c${n}`)).status, 200);        // known, no floor: open
  assert.equal((await post(jobOf(other(2)), 'c1')).status, 200);                                        // known, no floor: open
  assert.equal((await post(jobOf(other(3)), 'c2')).status, 200);                                        // in no table: unknown
  assert.equal((await post(jobOf(other(3)), 'c2')).status, 200);
  assert.equal((await post(jobOf(other(9)), 'c3')).status, 200);                                        // floored (1500 + i is under 1600): dust, not in `open`
  let s = (await h.pool.stats()).body.posted;
  assert.deepEqual(s.sizes, { open: 4, unknown: 2, dust: 1 });
  assert.deepEqual(s.open.top, [[TEST_ASSET.slice(2, 14), 3], [other(3).slice(2, 14), 2], [other(2).slice(2, 14), 1]]);
  assert.deepEqual([s.open.assets, s.open.more], [3, 0], 'three different assets with no floor; the floored one is not one');
  assert.deepEqual(s.open.digits, { '<=6': 6 }, 'the values are 1500 and a little over: four digits');
  assert.ok(!JSON.stringify(s).includes(TEST_ASSET), 'only the first six bytes of an id, never the id');

  // only so many different assets are kept; the jobs of the others are counted in `more`, and an asset already kept goes on counting
  const g = harness({ cfg: { reqPerClientDay: 1000, maxNewPerDay: 1000, maxPending: 1000 } });
  for (let n = 0; n < 45; n++) { const j = wrapJob(n, null, nonce(n), other(10 + n)); assert.equal((await g.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: `d${n}` })).status, 200); }
  const j2 = wrapJob(100, null, nonce(100), other(10)); await g.pool.request({ type: 'wrap', stdin: j2.stdin, expect: j2.expect, client: 'd0' });
  const j3 = wrapJob(101, null, nonce(101), other(50)); await g.pool.request({ type: 'wrap', stdin: j3.stdin, expect: j3.expect, client: 'd1' });
  s = (await g.pool.stats()).body.posted;
  assert.deepEqual([s.open.assets, s.open.more, s.sizes.unknown], [40, 6, 47], 'forty kept, six jobs of others, forty-seven jobs in all');
  assert.deepEqual(s.open.top[0], [other(10).slice(2, 14), 2], 'a kept asset keeps counting');
  assert.equal(s.open.top.length, 5);
  g.t += 86_400_000;
  assert.deepEqual((await g.pool.stats()).body.posted.open, NO_OPEN, 'a new day');
});

test('stats: a failure keeping the post counts never costs a page its job', async () => {
  const h = harness({ cfg: { maxNewPerDay: 100, maxPending: 100 } });
  const put = h.store.put.bind(h.store);
  h.store.put = (k, v, o) => (String(k).startsWith('pp:posts:') ? Promise.reject(new Error('kv down')) : put(k, v, o));
  const a = wrapJob(0);
  assert.deepEqual(await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'c1' }), { status: 200, body: { ok: true, id: a.id } });
  assert.equal((await h.pool.stats()).body.posted.today, 1, 'the jobs taken are counted by their own key');
});

test('request: the input names the job, the same input is one job, expect must be what the input proves; a client\'s day and the pool\'s size are capped', async () => {
  const h = harness({ cfg: { reqPerClientDay: 2, maxPending: 3 } });
  const a = wrapJob(0);
  let r = await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'c1' });
  assert.deepEqual(r, { status: 200, body: { ok: true, id: a.id } });
  assert.equal(a.id, bytesToHex(sha256(a.bytes)).slice(0, 32), 'the id tacit-prover gives the same input');
  r = await h.pool.request({ type: 'wrap', stdin: a.stdin.toUpperCase().replace('0X', '0x'), expect: { depositId: a.expect.depositId, leaf: a.expect.leaf }, client: 'c1' });
  assert.deepEqual(r.body, { ok: true, id: a.id, deduped: true }, 'the same input again is the same job, and costs nothing');
  const b = wrapJob(1);
  assert.equal((await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: a.expect, client: 'c1' })).body.code, 'bad_expect', 'a deposit the input does not prove');
  assert.equal((await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: { depositId: b.expect.depositId }, client: 'c1' })).body.code, 'bad_expect');
  assert.equal((await h.pool.request({ type: 'transfer', stdin: b.stdin, expect: b.expect, client: 'c1' })).body.code, 'bad_type');
  assert.equal((await h.pool.request({ type: 'wrap', stdin: '0x1234', expect: b.expect, client: 'c1' })).body.code, 'bad_stdin');
  assert.equal((await h.pool.request({ type: 'wrap', stdin: '0x' + '00'.repeat(PROOF_POOL.maxStdinBytes + 1), expect: b.expect, client: 'c1' })).body.code, 'bad_stdin');
  assert.equal((await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'c1' })).status, 200);
  r = await h.pool.request({ type: 'wrap', stdin: wrapJob(2).stdin, expect: wrapJob(2).expect, client: 'c1' });
  assert.deepEqual([r.status, r.body.code], [429, 'pool_cap'], 'two a day from one client');
  assert.equal((await h.pool.request({ type: 'wrap', stdin: wrapJob(2).stdin, expect: wrapJob(2).expect, client: 'c2' })).status, 200);
  r = await h.pool.request({ type: 'wrap', stdin: wrapJob(3).stdin, expect: wrapJob(3).expect, client: 'c3' });
  assert.deepEqual([r.status, r.body.code], [429, 'pool_full'], 'three waiting is full');
  h.t += 86_400_000;
  assert.equal((await h.pool.request({ type: 'wrap', stdin: wrapJob(4).stdin, expect: wrapJob(4).expect, client: 'c1' })).body.code, 'pool_full', 'a new day resets the client, not the queue');
});

test('opening: an input opens only as the program checks it; one that does not is refused at the door, and an unmarked queued one is dropped when it comes up', async () => {
  assert.equal(wrapOpens(readWrapStdin(WRAP_BIN)), true, 'a page\'s own wrap opens');
  assert.equal(wrapOpens(readWrapStdin(wrapJob(3).bytes)), true);
  const changed = (patch) => readWrapStdin(stdinFor('wrap', { ...WRAP_OP, ...patch }));
  const plus1 = (x) => '0x' + (BigInt(x) + 1n).toString(16).padStart(64, '0');
  for (const [patch, why] of [
    [{ value: '1501' }, 'another value'], [{ chainBinding: '0x' + '01'.repeat(32) }, 'another chain'], [{ asset: '0x' + '02'.repeat(32) }, 'another asset'],
    [{ owner: '0x' + '03'.repeat(32) }, 'another owner'], [{ sigZ: plus1(WRAP_OP.sigZ) }, 'another z'], [{ sigR: '0x02' + 'ff'.repeat(32) }, 'an R that is no point'],
    [{ cy: plus1(WRAP_OP.cy) }, 'a commitment off the curve'], [{ cx: '0x' + '00'.repeat(32), cy: '0x' + '00'.repeat(32) }, 'no commitment'],
  ]) assert.equal(wrapOpens(changed(patch)), false, why);

  const h = harness();
  const bad = stdinFor('wrap', { ...WRAP_OP, value: '1501' }), badE = wrapExpect(readWrapStdin(bad)), badId = bytesToHex(sha256(bad)).slice(0, 32);
  const r = await h.pool.request({ type: 'wrap', stdin: hx(bad), expect: { depositId: badE.depositId, leaf: badE.leaf }, client: 'c1' });
  assert.deepEqual([r.status, r.body.code], [400, 'bad_opening']);
  assert.equal(await h.store.get(`pp:job:${badId}`), null, 'nothing kept');
  assert.equal((await h.pool.lease({ miner: MINER, client: 'm1' })).status, 204, 'nothing queued');

  // Jobs in the queue without the mark are checked as they come up: one that does not open is dropped and the next leased.
  const old = wrapJob(5);
  await h.store.put(`pp:job:${badId}`, JSON.stringify({ id: badId, type: 'wrap', stdin: hx(bad), expect: badE, status: 'open', postedAt: h.t }));
  await h.store.put(`pp:job:${old.id}`, JSON.stringify({ id: old.id, type: 'wrap', stdin: old.stdin, expect: old.expect, status: 'open', postedAt: h.t }));
  await h.store.put('pp:queue', JSON.stringify([{ id: badId, at: h.t, tries: 0, skip: [] }, { id: old.id, at: h.t + 1, tries: 0, skip: [] }]));
  h.t += 1001;   // written straight into the store, as another process would: the empty-pool snapshot of the ask above has run out by the time it is read
  const l = await h.pool.lease({ miner: MINER, client: 'm1' });
  assert.deepEqual([l.status, l.body.id], [200, old.id], 'the old job that opens is leased');
  assert.equal(await h.store.get(`pp:job:${badId}`), null, 'the one that does not is dropped');
  assert.deepEqual((await h.pool.results([badId])).body.results[badId], { status: 'gone' });
  assert.equal((await h.pool.lease({ miner: MINER2, client: 'm2' })).status, 204, 'and nothing else waits');
  // A job posted through the door is marked, so it is not checked again when it comes up.
  const fresh = wrapJob(6);
  assert.equal((await h.pool.request({ type: 'wrap', stdin: fresh.stdin, expect: fresh.expect, client: 'c2' })).status, 200);
  assert.equal(JSON.parse(await h.store.get(`pp:job:${fresh.id}`)).opens, true);
});

test('turns: a new job is held for the place whose turn it is, however often or under how many addresses the others ask; a holder that is gone stops holding it; Tacit\'s own prover is not held', async () => {
  const T = 30_000, h = harness({ cfg: { turnMs: T } });
  const addr = (i) => '0x' + i.toString(16).padStart(40, '0'), place = (i) => 'place' + i;
  const ask = (i, client = place(i)) => h.pool.lease({ miner: addr(i), client });
  const a = wrapJob(0);
  const turn = (id, i) => drawOf(id, place(i));                                                   // a turn belongs to the place
  const ids = Array.from({ length: 60 }, (_, i) => i + 1);
  const X = ids.slice().sort((p, q) => turn(a.id, p) - turn(a.id, q))[0];                       // the earliest turn for this job
  const Y = ids.slice().sort((p, q) => turn(a.id, q) - turn(a.id, p))[0];                       // a place whose turn is later than X's by a wide margin
  assert.ok(turn(a.id, Y) > turn(a.id, X) + 0.2);
  assert.equal(drawOf(a.id, addr(X)), drawOf(a.id, addr(X).toUpperCase().replace('0X', '0x')), 'an address is the same address in any case');

  await ask(X); await ask(Y);                                    // both are asking before the job comes
  h.t += 1000;
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  for (let s = 0; s < 20; s++) {                                 // Y asks every second, under five different addresses, and is offered nothing
    h.t += 1000;
    const r = await h.pool.lease({ miner: addr(Y + 100 + (s % 5)), client: place(Y) });
    assert.equal(r.status, 204, `second ${s}: it is not Y's place's turn however often or under whatever address Y asks`);
  }
  const got = await ask(X);                                      // X, asking only now, takes it
  assert.deepEqual([got.status, got.body.id], [200, a.id]);

  // a holder that asked once and is gone holds a job only until it stops counting as asking
  const b = wrapJob(1);
  const Z = ids.slice().sort((p, q) => turn(b.id, p) - turn(b.id, q))[0];
  const W = ids.filter((i) => i !== Z && i !== X && i !== Y).sort((p, q) => turn(b.id, q) - turn(b.id, p))[0];
  await ask(Z); await ask(W);
  const asked = h.t;
  h.t += 1000;
  await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'page2' });
  let took = null;
  for (let s = 1; s <= 40 && !took; s++) { h.t += 1000; const r = await ask(W); if (r.status === 200) took = (h.t - asked) / 1000; }
  assert.ok(took > 20 && took <= 32, `W took it ${took} s after Z last asked: held for Z while Z counted, then free`);

  // Tacit's own prover is not held for anyone
  const c = wrapJob(2);
  await ask(Z); await ask(W);
  await h.pool.request({ type: 'wrap', stdin: c.stdin, expect: c.expect, client: 'page3' });
  assert.equal((await h.pool.lease({ house: 'box', client: 'house:box' })).status, 200);

  // a client that handed a job back is not the one it is held for next
  h.t += 2 * T;                                                  // the earlier askers have stopped counting
  const d = wrapJob(3);
  const P = ids.slice().sort((p, q) => turn(d.id, p) - turn(d.id, q))[0];
  const Q = ids.filter((i) => i !== P).sort((p, q) => turn(d.id, q) - turn(d.id, p))[0];
  await ask(P); await ask(Q);
  await h.pool.request({ type: 'wrap', stdin: d.stdin, expect: d.expect, client: 'page4' });
  const first = (await ask(P)).body;
  assert.equal(first.id, d.id);
  assert.equal((await h.pool.submit({ id: d.id, lease: first.lease, error: 'could not prove it' })).status, 200);
  h.t += 1000;
  assert.equal((await ask(P)).status, 204, 'handed back: P is not offered it again');
  assert.equal((await ask(Q)).status, 200, 'and it is held for the next, not for P');

  // a miner that took a job is proving, not asking: the next job is not held for it
  let f = null;
  for (let k = 10; k < 80 && !f; k++) { const w = wrapJob(k); if (turn(w.id, Q) < turn(w.id, P) - 0.1) f = w; }
  assert.ok(f, 'a job Q would be first for');
  await h.pool.request({ type: 'wrap', stdin: f.stdin, expect: f.expect, client: 'page6' });
  assert.equal((await ask(P)).status, 200, 'Q is busy with its job, so P is the one asking');

  // stats say how long the oldest job has waited and the longest a lease has been out
  const e = wrapJob(4);
  await h.pool.request({ type: 'wrap', stdin: e.stdin, expect: e.expect, client: 'page5' });
  h.t += 90_000;
  const s = (await h.pool.stats()).body;
  assert.equal(s.oldestQueuedSecs, 90);
  assert.ok(s.oldestLeaseSecs >= 90, `a lease taken a minute and a half ago (${s.oldestLeaseSecs})`);
});

// Twenty addresses ask for 200 jobs. One asks every second from three places, the others every 5, 10, 20 and 30 seconds, and fifteen every 4.
// Whoever is offered a job proves it at once. First to ask takes everything; with turns each takes about its share and no job waits past turnMs.
async function race(turnMs, jobs = 200) {
  const h = harness({ cfg: { turnMs } });
  const miners = Array.from({ length: 20 }, (_, i) => '0x' + (i + 1).toString(16).padStart(2, '0').repeat(20));
  const cad = (i) => [1, 5, 10, 20, 30][i] ?? 4;
  const asks = async (i, s) => {
    if (s % cad(i)) return null;
    for (const c of i ? [`c${i}`] : ['f1', 'f2', 'f3']) { const r = await h.pool.lease({ miner: miners[i], client: c }); if (r.status === 200) return r.body; }
    return null;
  };
  for (let s = 0; s < 40; s++) { h.t += 1000; for (let i = 0; i < 20; i++) await asks(i, s); }   // everyone has been asking a while
  const wins = new Array(20).fill(0), waited = [];
  for (let j = 0; j < jobs; j++) {
    const w = wrapJob(100 + j);
    await h.pool.request({ type: 'wrap', stdin: w.stdin, expect: w.expect, client: `page${j}` });
    const posted = h.t; let won = null;
    for (let s = 1; s <= 80 && !won; s++) {
      h.t += 1000;
      for (let i = 0; i < 20 && !won; i++) { const body = await asks(i, s + j * 7 + i); if (body) won = { i, body }; }
    }
    assert.ok(won, 'every job is taken');
    waited.push((h.t - posted) / 1000);
    await h.pool.submit({ id: won.body.id, lease: won.body.lease, publicValues: pvFor(w.expect), proof: PROOF });
    wins[won.i]++;
  }
  waited.sort((x, y) => x - y);
  return { wins, share: (i) => wins[i] / jobs, median: waited[waited.length >> 1], max: waited[waited.length - 1] };
}
test('turns: asking fast does not win jobs, a place has the same chance however it asks, and a miner asking every 10 s gets close to its share; no job waits past turnMs', async () => {
  const plain = await race(0), turns = await race(PROOF_POOL.turnMs);
  const pct = (x) => (100 * x).toFixed(1) + '%', rest = turns.wins.slice(5);
  console.log(`# first to ask: the fast asker takes ${pct(plain.share(0))}. With turns (fair share 5%): fast asker from three places ${pct(turns.share(0))}, every 5 s ${pct(turns.share(1))}, 10 s ${pct(turns.share(2))}, 20 s ${pct(turns.share(3))}, 30 s ${pct(turns.share(4))}, the fifteen at 4 s average ${pct(rest.reduce((x, y) => x + y, 0) / 15 / 200)}; a job waits ${turns.median} s at the median and ${turns.max} s at most`);
  assert.ok(plain.share(0) > 0.9, 'first to ask takes nearly everything');
  assert.ok(turns.share(0) < 0.22, `the fast asker, with three places and so three draws, takes ${pct(turns.share(0))} (three places in twenty-two, about 14%)`);
  assert.ok(turns.share(2) > 0.025 && turns.share(1) > 0.035, 'a miner asking every 5 or 10 s gets at least half its share');
  assert.ok(turns.wins.every((n) => n > 0), 'every address wins some');
  assert.ok(rest.every((n) => n / 200 > 0.02 && n / 200 < 0.09), 'the fifteen alike take alike');
  assert.ok(turns.median <= 5 && turns.max <= 31, `jobs wait ${turns.median} s at the median, ${turns.max} s at most`);
});

test('lease: the oldest job first, one lease per address on a client and a few on a client, 204 when nothing waits; a lease that runs out puts its job back at its age; three tries and it is dropped', async () => {
  const h = harness({ cfg: { leaseMs: 60_000 } });
  const a = wrapJob(0), b = wrapJob(1);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  h.t += 1000;
  await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'page' });
  assert.equal((await h.pool.lease({ miner: 'nobody', client: 'm1' })).body.code, 'bad_miner');
  let r = await h.pool.lease({ miner: MINER, client: 'm1' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, id: a.id, type: 'wrap', stdin: a.stdin, lease: 'lease-1', leaseMs: 60_000, points: 20 });
  r = await h.pool.lease({ miner: MINER, client: 'm1' });
  assert.deepEqual([r.status, r.body.code, r.body.id], [429, 'lease_open', a.id], 'one per address on a client');
  h.t += 30_000;
  // Another client may lease under the same address: an address only says where the points go, so it never holds anyone back.
  assert.equal((await h.pool.lease({ miner: MINER, client: 'm2' })).body.id, b.id);
  assert.equal((await h.pool.lease({ miner: MINER3, client: 'm3' })).status, 204, 'nothing left');
  assert.deepEqual((await h.pool.results([a.id, b.id])).body.results, { [a.id]: { status: 'leased' }, [b.id]: { status: 'leased' } });
  // The first lease runs out: its job is queued again, ahead of anything newer, and not offered to the miner that let it lapse.
  h.t += 30_000;
  assert.deepEqual((await h.pool.results([a.id, b.id])).body.results, { [a.id]: { status: 'queued' }, [b.id]: { status: 'leased' } });
  assert.equal((await h.pool.lease({ miner: MINER2, client: 'm1' })).status, 204, 'the client that let it lapse is not offered it again, under any address');
  const c = wrapJob(2);
  await h.pool.request({ type: 'wrap', stdin: c.stdin, expect: c.expect, client: 'page' });
  assert.equal((await h.pool.lease({ miner: MINER3, client: 'm3' })).body.id, a.id, 'oldest first');
  // Two more lapses (three tries) and the job is dropped: an input that never proves does not go round forever.
  h.t += 60_000;
  const fourth = '0x' + '44'.repeat(20);
  assert.equal((await h.pool.lease({ miner: fourth, client: 'm4' })).body.id, a.id, 'still ahead of b, whose lease has run out too');
  h.t += 60_000;
  assert.equal((await h.pool.results([a.id])).body.results[a.id].status, 'queued', 'read as queued until the lapse is seen');
  const r2 = await h.pool.lease({ miner: '0x' + '55'.repeat(20), client: 'm5' });
  assert.equal(r2.body.id, b.id);
  assert.equal((await h.pool.results([a.id])).body.results[a.id].status, 'gone');
  assert.deepEqual({ ...(await h.pool.stats()).body, top: undefined, terms: undefined, askers: undefined, posted: undefined }, { queued: 1, leased: 1, doneToday: 0, minersToday: 0, done24h: 0, miners24h: 0, oldestQueuedSecs: 120, oldestLeaseSecs: 0, lapsedToday: 4, lapsedPlacesToday: 4, houseToday: 0, takeoversToday: 0, top: undefined, terms: undefined, askers: undefined, posted: undefined });
});

test('submit: public values that are not the job\'s are refused before the verifier is asked; ones the verifier refuses are refused after; either is a strike and the job goes back', async () => {
  const h = harness({ verdict: () => ({ ok: false, reverted: true, definite: true }) });
  const a = wrapJob(0), b = wrapJob(1);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'page' });
  let l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  assert.equal(l.id, a.id);
  // Another job's proof (a valid one, say) is not this job's.
  let r = await h.pool.submit({ id: a.id, lease: l.lease, publicValues: pvFor(b.expect), proof: PROOF });
  assert.deepEqual([r.status, r.body.code], [400, 'bad_proof']);
  assert.equal(h.calls, 0, 'the verifier was not asked');
  assert.equal((await h.pool.submit({ id: a.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF })).body.code, 'no_lease', 'the lease is gone with it');
  assert.equal((await h.pool.results([a.id])).body.results[a.id].status, 'queued', 'back in the queue');
  // The right public values with a proof the verifier refuses.
  l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  assert.equal(l.id, b.id, 'the job it failed is not offered to it again');
  r = await h.pool.submit({ id: b.id, lease: l.lease, publicValues: pvFor(b.expect), proof: PROOF });
  assert.deepEqual([r.status, r.body.code], [400, 'bad_proof']);
  assert.equal(h.calls, 1);
  // A node that only says "reverted" in words refuses the proof but strikes nobody.
  h.verdict = () => ({ ok: false, reverted: true, definite: false });
  l = (await h.pool.lease({ miner: MINER2, client: 'm2' })).body;
  assert.equal((await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(l.id === a.id ? a.expect : b.expect), proof: PROOF })).body.code, 'bad_proof');
  const day = JSON.parse(h.store.m.get(`pp:day:${DAY0}`));
  assert.equal(day.clients.m1, 2); assert.equal(day.clients.m2 ?? 0, 0, 'no strike on an unsure answer');
  assert.equal(day.miners[MINER]?.strikes, undefined, 'an address is never struck');
  // A third strike and the client is offered nothing more today, under any address; the address may still mine from elsewhere.
  const c = wrapJob(2);
  await h.pool.request({ type: 'wrap', stdin: c.stdin, expect: c.expect, client: 'page' });
  l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  assert.equal(l.id, c.id);
  await h.pool.submit({ id: c.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF });
  assert.deepEqual([(await h.pool.lease({ miner: MINER3, client: 'm1' })).status, (await h.pool.lease({ miner: MINER, client: 'm1' })).body.code], [403, 'struck_out']);
  assert.notEqual((await h.pool.lease({ miner: MINER, client: 'm9' })).status, 403, 'another client is not struck by it');
  h.t += 86_400_000;
  const d = wrapJob(3);
  await h.pool.request({ type: 'wrap', stdin: d.stdin, expect: d.expect, client: 'page' });
  assert.equal((await h.pool.lease({ miner: MINER, client: 'm1' })).body.id, d.id, 'a new day; the jobs it failed are still not its');
});

test('submit: a verifier that cannot be asked leaves the lease held for another try; a good proof is kept without its input and credits its miner once', async () => {
  const h = harness({ verdict: () => ({ ok: false }) });
  const a = wrapJob(0);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  const l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  let r = await h.pool.submit({ id: a.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF });
  assert.deepEqual([r.status, r.body.code], [503, 'chain_unreadable']);
  assert.equal((await h.pool.results([a.id])).body.results[a.id].status, 'leased');
  assert.equal((await h.pool.submit({ id: a.id, lease: 'lease-x', publicValues: pvFor(a.expect), proof: PROOF })).body.code, 'no_lease', 'another token is no lease');
  assert.equal((await h.pool.submit({ id: a.id, lease: l.lease, publicValues: 'zz', proof: PROOF })).body.code, 'bad_request');
  h.verdict = () => ({ ok: true });
  r = await h.pool.submit({ id: a.id, lease: l.lease, publicValues: pvFor(a.expect).toUpperCase().replace('0X', '0x'), proof: PROOF });
  assert.deepEqual(r, { status: 200, body: { ok: true, points: 20 } });
  assert.deepEqual((await h.pool.results([a.id])).body.results[a.id], { status: 'done', publicValues: pvFor(a.expect), proof: PROOF });
  const kept = JSON.parse(h.store.m.get(`pp:job:${a.id}`));
  assert.equal('stdin' in kept, false, 'the input is dropped once proved');
  assert.equal((await h.pool.submit({ id: a.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF })).body.code, 'no_lease', 'credited once');
  assert.deepEqual((await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' })).body, { ok: true, id: a.id, deduped: true }, 'asking again finds the proof');
  // Kept for its time, then gone.
  h.t += PROOF_POOL.keepMs;
  assert.deepEqual((await h.pool.results([a.id, 'f'.repeat(32), 'nonsense'])).body.results, { [a.id]: { status: 'gone' }, ['f'.repeat(32)]: { status: 'gone' }, nonsense: { status: 'gone' } });
});

test('points: disabled pool rewards are explicit even before the miner has earned any credit', async () => {
  const h = harness({ cfg: { pointsPerProof: 0 } });
  const j = wrapJob();
  await h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: 'page' });
  const { status, body } = await h.pool.lease({ miner: MINER, client: 'm1' });
  assert.equal(status, 200);
  assert.deepEqual([body.id, body.points, body.rewardsDisabled, body.dailyCapReached], [j.id, 0, true, undefined]);
});

test('points: each passing proof earns its address the day\'s points up to the cap, after which proofs are still kept for nothing; stats and the day\'s tally', async () => {
  const h = harness({ cfg: { proofsPerMinerDay: 2, pointsPerProof: 20 } });
  const jobs = [0, 1, 2, 3].map((i) => wrapJob(i));
  for (const j of jobs) await h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: `page${j.id}` });
  const prove = async (miner, client) => {
    const l = (await h.pool.lease({ miner, client })).body;
    const j = jobs.find((x) => x.id === l.id);
    return { lease: l, r: await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(j.expect), proof: PROOF }) };
  };
  assert.equal((await prove(MINER, 'm1')).r.body.points, 20);
  assert.equal((await prove(MINER, 'm1')).r.body.points, 20);
  const third = await prove(MINER, 'm1');
  assert.equal(third.lease.dailyCapReached, true);
  assert.equal(third.lease.points, 0, 'the lease says it would earn nothing');
  assert.deepEqual(third.r.body, { ok: true, points: 0 }, 'past the cap: kept, not credited');
  assert.equal((await prove(MINER2, 'm2')).r.body.points, 20);
  const s = (await h.pool.stats()).body;
  assert.deepEqual({ ...s, terms: undefined, askers: undefined, posted: undefined }, { queued: 0, leased: 0, doneToday: 4, minersToday: 2, done24h: 4, miners24h: 2, oldestQueuedSecs: 0, oldestLeaseSecs: 0, lapsedToday: 0, lapsedPlacesToday: 0, houseToday: 0, takeoversToday: 0, top: [{ miner: MINER, proofs: 3 }, { miner: MINER2, proofs: 1 }], terms: undefined, askers: undefined, posted: undefined });
  assert.deepEqual(s.posted, { today: 4, cap: PROOF_POOL.maxNewPerDay, perPlace: PROOF_POOL.reqPerClientDay, urgent: 0, places: { '1': 4 }, sizes: { unknown: 4 }, open: { assets: 1, more: 0, top: [[TEST_ASSET.slice(2, 14), 4]], digits: { '<=6': 4 } } }, 'four jobs from four places, of an asset with no floor that the pool does not know');
  assert.deepEqual(s.terms, { pointsPerProof: 20, proofsPerMinerDay: 2, leaseMs: PROOF_POOL.leaseMs, pay: { fullSecs: 60, floorSecs: 600, floorPct: 50 }, takeoverSecs: PROOF_POOL.houseTakeoverMs / 1000, ticketsPerAddress: PROOF_POOL.ticketsPerAddress });
  assert.equal(JSON.stringify(s).includes(jobs[0].stdin.slice(2, 40)), false, 'no inputs');
  let c = (await h.pool.credits(DAY0)).body;
  assert.deepEqual(c, { day: DAY0, over: false, pointsPerProof: 20, miners: [{ miner: MINER, proofs: 3, points: 40 }, { miner: MINER2, proofs: 1, points: 20 }] });
  assert.equal((await h.pool.credits(DAY0 + 1)).status, 400, 'not a day yet');
  h.t += 86_400_000;
  c = (await h.pool.credits(DAY0)).body;
  assert.equal(c.over, true);
  assert.deepEqual((await h.pool.credits(DAY0 + 1)).body.miners, []);
  assert.equal((await h.pool.stats()).body.doneToday, 0, 'a new day');
  assert.equal((await h.pool.stats()).body.done24h, 0, 'and a day after, nothing in the last 24 hours either');
  h.t -= 30 * 60_000; // 00:30 the next day: the proofs were made at 01:00 the day before
  const s2 = (await h.pool.stats()).body;
  assert.ok(s2.doneToday === 0 && s2.done24h === 4 && s2.miners24h === 2, `past midnight the day is new, the last 24 hours still hold the proofs (${s2.doneToday} ${s2.done24h})`);
});

test('a miner hands back a job it cannot prove: it goes back for someone else, counted as a try', async () => {
  const h = harness();
  const a = wrapJob(0);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  const l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  assert.equal((await h.pool.submit({ id: a.id, lease: 'nope', error: 'execution failed' })).body.code, 'no_lease');
  assert.deepEqual((await h.pool.submit({ id: a.id, lease: l.lease, error: 'execution failed' })).body, { ok: true, released: true });
  assert.equal((await h.pool.lease({ miner: MINER, client: 'm1' })).status, 204, 'not offered to it again');
  const l2 = (await h.pool.lease({ miner: MINER2, client: 'm2' })).body;
  assert.equal(l2.id, a.id);
  await h.pool.submit({ id: a.id, lease: l2.lease, error: 'execution failed' });
  const l3 = (await h.pool.lease({ miner: MINER3, client: 'm3' })).body;
  await h.pool.submit({ id: a.id, lease: l3.lease, error: 'execution failed' });
  assert.equal((await h.pool.results([a.id])).body.results[a.id].status, 'gone', 'three tries');
  assert.equal(h.calls, 0);
});

test('house: while miners are about, a job younger than minAgeMs is left for them; Tacit\'s own prover takes what has waited, and its proof is kept but earns nothing and is in no tally', async () => {
  const h = harness({ cfg: { minerIdleMs: 60 * 60_000 } });
  const a = wrapJob(0), b = wrapJob(1);
  assert.equal((await h.pool.lease({ client: 'm1', miner: MINER })).status, 204, 'a miner asks, with nothing queued yet');
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  h.t += 10 * 60_000;
  await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'page' });
  assert.equal((await h.pool.lease({ client: 'house:a5000', house: 'a5000', minAgeMs: 15 * 60_000 })).status, 204, 'nothing has waited 15 minutes');
  h.t += 5 * 60_000;
  let l = (await h.pool.lease({ client: 'house:a5000', house: 'a5000', minAgeMs: 15 * 60_000 })).body;
  assert.deepEqual([l.id, l.points], [a.id, 0], 'the job that has waited 15 minutes, for no points');
  assert.equal((await h.pool.lease({ client: 'm1', miner: MINER, minAgeMs: 15 * 60_000 })).status, 204, 'the younger one is not old enough for anyone asking for age');
  assert.equal((await h.pool.lease({ client: 'm1', miner: MINER })).body.id, b.id, 'a miner takes it at once');
  assert.deepEqual((await h.pool.submit({ id: a.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF })).body, { ok: true, points: 0 });
  assert.equal((await h.pool.results([a.id])).body.results[a.id].status, 'done', 'kept for the page');
  const day = JSON.parse(h.store.m.get(`pp:day:${DAY0}`));
  assert.deepEqual([day.done, day.house, day.points, Object.keys(day.miners)], [1, 1, 0, []]);
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [], 'no house row for the campaign to pay');
  assert.equal((await h.pool.stats()).body.minersToday, 0);
});

test('house: with no miner asking for work lately, Tacit\'s own prover takes a page\'s job at once; one asking again brings the wait back', async () => {
  const h = harness();
  const a = wrapJob(0), b = wrapJob(1);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  const l = (await h.pool.lease({ client: 'house:a5000', house: 'a5000', minAgeMs: 10 * 60_000 })).body;
  assert.equal(l.id, a.id, 'nobody mining: the new job is proved at once');
  assert.equal((await h.pool.lease({ client: 'm1', miner: MINER })).status, 204, 'a miner turns up');
  await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'page' });
  h.t += 60_000;
  assert.equal((await h.pool.lease({ client: 'house:b', house: 'b', minAgeMs: 10 * 60_000 })).status, 204, 'with a miner about, the house waits for the job to age');
  h.t += 6 * 60_000;
  assert.equal((await h.pool.lease({ client: 'house:b', house: 'b', minAgeMs: 10 * 60_000 })).body.id, b.id, 'the miner gone quiet for over five minutes: the house takes it');
});

test('hold: while a page is about to ask for a proof, Tacit\'s own provers lease nothing (miners still do); holds that run on unbroken past the cap are not extended', async () => {
  const h = harness({ cfg: { holdMs: 45_000, holdMaxMs: 120_000 } });
  const a = wrapJob(0), b = wrapJob(1);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'page' });
  assert.equal((await h.pool.hold()).body.until, T0 + 45_000);
  assert.equal((await h.pool.lease({ client: 'house:a5000', house: 'a5000' })).status, 204, 'held: the GPU stays free for the page');
  assert.equal((await h.pool.lease({ client: 'm1', miner: MINER })).body.id, a.id, 'a miner still leases');
  h.t += 46_000;
  assert.equal((await h.pool.lease({ client: 'house:a5000', house: 'a5000' })).body.id, b.id, 'the hold lapsed: the house takes work again');
  // a page asking without end: extended while the run is under the cap, then left to lapse
  h.t += 60_000;
  const start = h.t;
  for (let i = 0; i < 4; i++) { await h.pool.hold(); h.t += 30_000; }
  assert.equal(h.t - start, 120_000);
  assert.equal((await h.pool.hold()).body.until, start + 90_000 + 45_000, 'past the cap the hold is not extended');
  h.t = start + 90_000 + 45_000 + 1;
  assert.equal((await h.pool.hold()).body.until, start + 90_000 + 45_000, 'right after a long run lapses, a new run waits out its rest');
  h.t = start + 90_000 + 45_000 + 90_000 + 1;
  assert.equal((await h.pool.hold()).body.until, h.t + 45_000, 'once the rest is over, a new run starts');
  // a single short hold leaves no rest behind it
  h.t += 45_000 + 1;
  assert.equal((await h.pool.hold()).body.until, h.t + 45_000, 'a run of one hold is followed at once by another');
  const off = harness({ cfg: { holdMs: 0 } });
  assert.equal((await off.pool.hold()).body.until, 0, 'POOL_HOLD_MS=0 turns holds off');
});

test('urgent: the size a page expects to press first is taken by Tacit\'s own prover at once, even with a miner about and older jobs waiting; past the daily cap it is asked as any other', async () => {
  const h = harness();
  const old = wrapJob(0), hot = wrapJob(1), more = Array.from({ length: 7 }, (_, i) => wrapJob(10 + i));
  await h.pool.request({ type: 'wrap', stdin: old.stdin, expect: old.expect, client: 'page' });
  assert.equal((await h.pool.lease({ client: 'm1', miner: MINER })).body.id, old.id, 'a miner is about (and takes the old job)');
  const wait = { client: 'house:u', house: 'u', minAgeMs: 10 * 60_000 };
  await h.pool.request({ type: 'wrap', stdin: more[0].stdin, expect: more[0].expect, client: 'other' });
  h.t += 30_000;
  await h.pool.request({ type: 'wrap', stdin: hot.stdin, expect: hot.expect, client: 'page', urgent: true });
  assert.equal((await h.pool.lease(wait)).body.id, hot.id, 'the urgent job is leased at once; the ordinary one older than it still waits for the miners');
  // the cap: six a day from one place
  const c = harness();
  const ids = [];
  for (const j of more.slice(0, 7)) { await c.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: 'busy', urgent: true }); ids.push(j.id); }
  await c.pool.lease({ client: 'm2', miner: MINER2 });                 // a miner is about
  c.t += 60_000;
  const got = [];
  for (let i = 0; i < 4; i++) { const r = await c.pool.lease({ client: `house:c${i}`, house: `c${i}`, minAgeMs: 10 * 60_000 }); if (r.status === 200) got.push(r.body.id); }
  assert.equal(got.length, 4, 'four house provers each take one of the urgent ones (the first was the miner\'s)');
  assert.ok(!got.includes(ids[6]), 'the seventh, past the cap of six, was not urgent and waits');
});

test('routes: open to any origin; a page requests, a miner leases and submits (the verifier asked over eth_call), the page reads the proof', async () => {
  const env = { REGISTRY_KV: kv(), POOL_TURN_MS: '0', POOL_LAND_SWEEP_MS: '1000', POOL_EXTRA_ASSETS: TEST_ASSET };   // the test wrap's asset is in no list: named here, as an operator would
  const seen = [];
  const realFetch = globalThis.fetch;
  // The nodes: the verifier takes everything; the pool's depositStatus of each deposit is `eth.status` (none is 0), answered through Multicall3 as the pool asks.
  const eth = { status: {} };
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ url: String(url), call: body.params[0], method: body.method });
    let result = '0x';
    if (body.method === 'eth_call' && String(body.params[0]?.to).toLowerCase() === '0xca11bde05977b3631167028862be2a173976ca11') {
      const deps = [...String(body.params[0].data).matchAll(/7da9874f([0-9a-f]{64})/g)].map((m) => '0x' + m[1]);
      result = agg3Answer(deps.map((d) => eth.status[d] ?? 0));
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const call = (path, init = {}, ip = '203.0.113.7') => worker.fetch(new Request(`https://api.tacit.finance${path}`, { ...init, headers: { Origin: 'https://tacit.finance', 'CF-Connecting-IP': ip, ...(init.headers || {}) } }), env, { waitUntil() {} });
    const post = (o) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) });
    let r = await call('/prover/pool/request', { method: 'OPTIONS' });
    assert.equal(r.status, 204); assert.equal(r.headers.get('access-control-allow-origin'), '*');
    const a = wrapJob(0);
    r = await call('/prover/pool/request', post({ type: 'wrap', stdin: a.stdin, expect: { depositId: a.expect.depositId, leaf: a.expect.leaf } }));
    assert.equal(r.status, 200); assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(await r.json(), { ok: true, id: a.id });
    r = await call('/prover/pool/lease', post({ miner: MINER }), '198.51.100.9');
    const l = await r.json();
    assert.equal(l.id, a.id); assert.equal(l.stdin, a.stdin); assert.equal(typeof l.lease, 'string'); assert.equal(l.lease.length, 32);
    r = await call('/prover/pool/lease', post({ miner: MINER }), '198.51.100.9');
    assert.equal(r.status, 429, 'one lease per address on a client');
    r = await call('/prover/pool/lease', post({ miner: MINER2 }), '198.51.100.10');
    assert.equal(r.status, 204); assert.equal(r.headers.get('access-control-allow-origin'), '*');
    r = await call('/prover/pool/submit', post({ id: a.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF }), '198.51.100.9');
    assert.deepEqual(await r.json(), { ok: true, points: 20, pending: true, paid: 5 }, 'its deposit is not on the pool: a quarter is paid for the work and the rest waits for it');
    assert.ok(seen.some((s) => s.method === 'eth_call' && String(s.call?.to).toLowerCase() === '0xca11bde05977b3631167028862be2a173976ca11' && String(s.call?.data).includes('7da9874f' + depOf(a.expect).slice(2))), 'the pool was asked about the proof\'s deposit, through Multicall3');
    assert.equal([...env.REGISTRY_KV.m.keys()].filter((k) => k.startsWith('pp:chk:')).length, 1, 'and a look at it is waiting');
    // A board worker's token leases as Tacit's own prover; any other token is refused.
    const tok = 'w'.repeat(24);
    env.PROVER_WORKER_TOKENS = `a5000:${tok}`;
    r = await call('/prover/pool/lease', { ...post({ minAgeMs: 0 }), headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + 'x'.repeat(24) } });
    assert.equal(r.status, 401);
    r = await call('/prover/pool/lease', { ...post({ minAgeMs: 0 }), headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + tok } });
    assert.equal(r.status, 204, 'a house lease with nothing queued');
    const asked = seen.find((s) => s.call && s.call.to === '0xb69f2584CBcFf99a58C4e7002E8b89Af54a6f4e2');
    assert.ok(asked, 'the pool\'s SP1 verifier was asked');
    assert.equal(asked.call.data, verifyCalldata({ vkey: '0x006cd47fd23937a6d247696cace28c22d2c6a8280447e6ac45a3571de232d6e3', publicValues: pvFor(a.expect), proof: PROOF }));
    r = await call(`/prover/pool/result?ids=${a.id},${'0'.repeat(32)}`);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), { results: { [a.id]: { status: 'done', publicValues: pvFor(a.expect), proof: PROOF }, ['0'.repeat(32)]: { status: 'gone' } } });
    r = await call(`/prover/pool/result?ids=${Array.from({ length: 33 }, (_, i) => i.toString(16).padStart(32, '0')).join(',')}`);
    assert.equal(r.status, 400, 'at most 32 ids');
    r = await call('/prover/pool');
    assert.equal(r.headers.get('cache-control'), 'max-age=10');
    const s = await r.json();
    assert.equal(s.doneToday, 1); assert.deepEqual(s.top, [{ miner: MINER, proofs: 1 }]);
    // The deposit lands. The look for it falls due in a minute or two; to see it made without waiting, its minute is moved into the past. The next call after the
    // wait between sweeps makes the look, through the route's own chain reads, and the proof is paid.
    eth.status[depOf(a.expect)] = 2;
    const chk = [...env.REGISTRY_KV.m.keys()].find((k) => k.startsWith('pp:chk:')), past = Math.floor(Date.now() / 60_000) - 2;
    env.REGISTRY_KV.m.set(`pp:chk:${past}`, env.REGISTRY_KV.m.get(chk)); env.REGISTRY_KV.m.delete(chk); env.REGISTRY_KV.m.set('pp:chkat', String(past - 1));
    await new Promise((res) => setTimeout(res, 1100));
    r = await call(`/prover/pool/credits?day=${Math.floor(Date.now() / 86_400_000)}`);
    assert.deepEqual((await r.json()).miners, [{ miner: MINER, proofs: 1, points: 20 }]);
    assert.equal((await call('/prover/pool/lease', { method: 'GET' })).status, 404);
    assert.equal((await call('/prover/pool/nothing', post({}))).status, 404);
    // The client is kept as a hash, never the address.
    assert.equal([...env.REGISTRY_KV.m.keys()].some((k) => k.includes('203.0.113.7')), false);
    assert.ok([...env.REGISTRY_KV.m.keys()].some((k) => k.includes(clientOf('203.0.113.7'))));
  } finally { globalThis.fetch = realFetch; }
});

// Tacit's own prover is the pool's backstop. Through the real route, with a worker token as the box sends it: a job a miner leaves waiting goes to it once it has waited
// the age it asks for; a lease a miner sits on is taken over past the takeover time; with no miner about, or for a job a page marked urgent, it has the job at once.
// Real time with short settings (the route builds the pool from env on each request), so this takes about seven seconds.
test('house backstop, through the route with a worker token: a waiting job after minAge, a lease sat on after the takeover time, an idle pool or an urgent job at once', async () => {
  const tok = 'h'.repeat(24);
  const env = { REGISTRY_KV: kv(), POOL_TURN_MS: '0', POOL_MINER_IDLE_MS: '4000', POOL_HOUSE_TAKEOVER_MS: '1500', PROVER_WORKER_TOKENS: `a5000:${tok}` };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' }), { status: 200, headers: { 'content-type': 'application/json' } });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const call = (path, init = {}, ip = '203.0.113.7') => worker.fetch(new Request(`https://api.tacit.finance${path}`, { ...init, headers: { Origin: 'https://tacit.finance', 'CF-Connecting-IP': ip, ...(init.headers || {}) } }), env, { waitUntil() {} });
    const post = (o, headers = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(o) });
    const page = async (j, urgent = false) => assert.equal((await call('/prover/pool/request', post({ type: 'wrap', stdin: j.stdin, expect: { depositId: j.expect.depositId, leaf: j.expect.leaf }, ...(urgent ? { urgent: true } : {}) }), '203.0.113.' + (60 + Math.floor(Math.random() * 100)))).status, 200);
    const house = (minAgeMs) => call('/prover/pool/lease', post({ minAgeMs }, { Authorization: 'Bearer ' + tok }), '198.51.100.99');
    const miner = (addr, ip) => call('/prover/pool/lease', post({ miner: addr }), ip);
    const submit = (j, lease, ip) => call('/prover/pool/submit', post({ id: j.id, lease, publicValues: pvFor(j.expect), proof: PROOF }), ip);
    const [A, B, C, D] = [70, 71, 72, 73].map((i) => wrapJob(i));

    // a miner is about; a job nobody takes is left for the miners until it has waited minAge, then it is the house's
    assert.equal((await miner(MINER, '198.51.100.20')).status, 204, 'a miner asks, nothing waits');
    await page(A);
    assert.equal((await house(1200)).status, 204, 'a young job is left for the miners that are about');
    // a page marked this one urgent: the house has it at once, even with a miner about and an older job waiting
    await page(D, true);
    let r = await house(600_000);
    let l = await r.json();
    assert.deepEqual([r.status, l.id, l.points], [200, D.id, 0], 'urgent: at once, and it earns nothing');
    r = await submit(D, l.lease, '198.51.100.98');
    assert.deepEqual(await r.json(), { ok: true, points: 0 });
    await sleep(1300);
    r = await house(1200);
    l = await r.json();
    assert.deepEqual([r.status, l.id, l.points], [200, A.id, 0], 'the job nobody took has waited minAge: the house has it');
    assert.deepEqual(await (await submit(A, l.lease, '198.51.100.97')).json(), { ok: true, points: 0 });

    // a miner leases a job and sits on it: the house takes it over once the lease has been held the takeover time, and the miner's late proof is refused
    await page(B);
    r = await miner(MINER2, '198.51.100.21');
    const held = await r.json();
    assert.deepEqual([r.status, held.id], [200, B.id], 'the miner has it');
    assert.equal((await house(1200)).status, 204, 'a lease that is young is the miner\'s');
    await sleep(1700);
    r = await house(1200);
    l = await r.json();
    assert.deepEqual([r.status, l.id, l.points], [200, B.id, 0], 'held past the takeover time: the house has it');
    r = await submit(B, held.lease, '198.51.100.21');
    assert.deepEqual([r.status, (await r.json()).code], [409, 'no_lease'], 'the late proof is not taken');
    assert.deepEqual(await (await submit(B, l.lease, '198.51.100.96')).json(), { ok: true, points: 0 });

    // no miner has asked for a while: a page's job is the house's at once, however long it asks to wait
    await sleep(2600);
    await page(C);
    r = await house(600_000);
    l = await r.json();
    assert.deepEqual([r.status, l.id], [200, C.id], 'nobody is asking: the house does not wait for them');
    assert.deepEqual(await (await submit(C, l.lease, '198.51.100.95')).json(), { ok: true, points: 0 });

    // what the pages and the tally see
    const res = await (await call(`/prover/pool/result?ids=${[A, B, C, D].map((j) => j.id).join(',')}`)).json();
    assert.deepEqual(Object.values(res.results).map((x) => x.status), ['done', 'done', 'done', 'done'], 'all four proofs are there for the pages');
    const stats = await (await call('/prover/pool')).json();
    assert.deepEqual([stats.doneToday, stats.houseToday, stats.takeoversToday, stats.lapsedToday, stats.terms.takeoverSecs], [4, 4, 1, 1, 2], 'four proofs, all the house\'s, one of them a takeover from the miner that sat on it (its lapse), the takeover time shown');
    assert.deepEqual([stats.minersToday, stats.top], [0, []], 'none of it earned any miner anything (the credits route is cached for 15 s across tests, so this reads the stats)');
  } finally { globalThis.fetch = realFetch; }
});

test('the eth_call verdict: a return is ok; a revert with a code or data is certain, one in words only is not; nodes that fail are skipped; none answering is neither', async () => {
  const realFetch = globalThis.fetch;
  const answer = (list) => { let i = 0; globalThis.fetch = async () => { const a = list[Math.min(i++, list.length - 1)]; return typeof a === 'number' ? new Response('busy', { status: a }) : new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...a }), { status: 200 }); }; };
  const call = [{ to: '0xb69f2584CBcFf99a58C4e7002E8b89Af54a6f4e2', data: '0x' }, 'latest'];
  try {
    answer([{ result: '0x' }]);
    assert.deepEqual(await ethCallVerdict({}, call), { ok: true, result: '0x' });
    answer([429, { error: { code: 3, message: 'execution reverted', data: '0xd58aec58' } }]);
    assert.deepEqual(await ethCallVerdict({}, call), { ok: false, reverted: true, definite: true, data: '0xd58aec58' });
    answer([{ error: { code: -32000, message: 'execution reverted' } }]);
    assert.deepEqual(await ethCallVerdict({}, call), { ok: false, reverted: true, definite: false, data: null });
    answer([{ error: { code: -32005, message: 'rate limited' } }]);
    assert.deepEqual(await ethCallVerdict({}, call), { ok: false });
    // The open board's settle simulation reads the same verdict as before.
    answer([{ error: { code: 3, message: 'execution reverted', data: { data: '0x8a98f245' } } }]);
    assert.deepEqual(await simulateSettle({}, { publicValues: '0x' + '00'.repeat(64), proof: '0x00', memos: [] }), { ok: false, reverted: true, definite: true, error: 'settle reverts (0x8a98f245)' });
    answer([{ error: { message: 'Reverted' } }]);
    assert.deepEqual(await simulateSettle({}, { publicValues: '0x' + '00'.repeat(64), proof: '0x00', memos: [] }), { ok: false, reverted: true, definite: false, error: 'settle reverts' });
    answer([500]);
    assert.deepEqual(await simulateSettle({}, { publicValues: '0x' + '00'.repeat(64), proof: '0x00', memos: [] }), { ok: false, error: 'the chain could not be read just now; try again' });
    answer([{ result: '0x' }]);
    assert.deepEqual(await simulateSettle({}, { publicValues: '0x' + '00'.repeat(64), proof: '0x00', memos: [] }), { ok: true });
  } finally { globalThis.fetch = realFetch; }
});

test('a pool proof names who made the leaf it inserts and joins the recent feed: a community miner by address, Tacit\'s own GPU as the house', async () => {
  const h = harness(), HALF = PROOF_POOL.pointsPerProof / 2; // the proof comes back ten minutes after its lease: the floor of the pay
  const a = wrapJob(0), b = wrapJob(1);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'page' });
  let l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  h.t += 600_000;
  assert.equal((await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF })).status, 200);
  l = (await h.pool.lease({ house: 'gpu', client: 'h' })).body;
  assert.equal((await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(b.expect), proof: PROOF })).status, 200);
  const who = await h.pool.minedBy([a.expect.leaf.toUpperCase().replace('0X', '0x'), b.expect.leaf, '0x' + '00'.repeat(32)]);
  assert.deepEqual(who, { [a.expect.leaf.toLowerCase()]: { miner: MINER, points: HALF }, [b.expect.leaf.toLowerCase()]: { house: true } });
  const feed = (await h.pool.recent()).body.proofs;
  assert.equal(feed.length, 2);
  assert.deepEqual({ house: feed[0].house, points: feed[0].points, miner: feed[0].miner }, { house: true, points: 0, miner: undefined }, 'the house earns nothing and names no address');
  assert.deepEqual({ miner: feed[1].miner, points: feed[1].points, secs: feed[1].secs }, { miner: MINER, points: HALF, secs: 600 });
  assert.equal((await h.pool.stats()).body.top.length, 1, 'the house is never on the leaderboard');
});

test('a note is paid for once: its input posted again with another signature is a new job the same proof answers, and earns nothing', async () => {
  const h = harness();
  const a = wrapJob(0);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  let l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  assert.equal((await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF })).body.points, PROOF_POOL.pointsPerProof);
  // the same wrap signed again with another nonce: a different input, the same leaf and deposit
  const b = wrapJob(0, null, 0x99n);
  assert.notEqual(b.stdin, a.stdin);
  assert.deepEqual(b.expect, a.expect, 'the check reads the same leaf, deposit, chain and memos');
  assert.equal((await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'page2' })).status, 200);
  l = (await h.pool.lease({ miner: MINER2, client: 'm2' })).body;
  assert.notEqual(l.id, a.id, 'a new job');
  const r = await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF });
  assert.deepEqual([r.status, r.body.points], [200, 0], 'kept for the page, paid nothing');
  assert.deepEqual(await h.pool.minedBy([a.expect.leaf]), { [a.expect.leaf.toLowerCase()]: { miner: MINER, points: PROOF_POOL.pointsPerProof } }, 'the first prover stays named');
  assert.equal((await h.pool.recent()).body.proofs.length, 1, 'and the feed shows the one proof');
});

test('leases a client lets run out or hands back count against it for the day; Tacit\'s own provers are not counted', async () => {
  const h = harness({ cfg: { lapsesPerDay: 3 } });
  for (let i = 0; i < 6; i++) { const j = wrapJob(10 + i); await h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: 'page' + i }); }
  // two hand-backs and one lease left to run out, from one place under three addresses
  let l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  await h.pool.submit({ id: l.id, lease: l.lease, error: 'cannot' });
  l = (await h.pool.lease({ miner: MINER2, client: 'm1' })).body;
  await h.pool.submit({ id: l.id, lease: l.lease, error: 'cannot' });
  await h.pool.lease({ miner: MINER3, client: 'm1' });
  h.t += PROOF_POOL.leaseMs + 1;
  const r = await h.pool.lease({ miner: MINER, client: 'm1' });
  assert.deepEqual([r.status, r.body.code], [403, 'lapsed_out']);
  assert.equal((await h.pool.lease({ miner: MINER, client: 'm2' })).status, 200, 'the address leases from elsewhere: only the place is held to it');
  // the house hands back as often as it needs
  for (let i = 0; i < 4; i++) { const x = (await h.pool.lease({ house: 'gpu', client: 'h' })).body; if (!x?.lease) break; await h.pool.submit({ id: x.id, lease: x.lease, error: 'busy' }); }
  assert.notEqual((await h.pool.lease({ house: 'gpu', client: 'h' })).status, 403);
});

// A turn for a job is its place's draw. Holding a lease without proving it makes the job wait out the whole lease (45 minutes),
// and a job that old used to go to whoever asked first, in the very second the lease ran out, which the one that sat on it knows: it could then have it for itself.
const turnRig = (cfg = {}) => {
  const T = 30_000, h = harness({ cfg: { turnMs: T, ...cfg } });
  const addr = (i) => '0x' + i.toString(16).padStart(40, '0'), place = (i) => 'place' + i;
  const ask = (i, client = place(i)) => h.pool.lease({ miner: addr(i), client });
  const ids = Array.from({ length: 60 }, (_, i) => i + 1);
  const order = (job) => ids.slice().sort((p, q) => drawOf(job.id, place(p)) - drawOf(job.id, place(q)));
  return { T, h, addr, place, ask, ids, order };
};

// Thirty honest askers (one address, one place each) and a swarm that asks under every (wallet, place) pair it has. Each job is posted with everyone asking; whoever
// is offered it proves it at once. The share the swarm takes is what the turn rule gives it.
async function swarmShare(wallets, places, jobs = 120) {
  const h = harness({ cfg: { turnMs: PROOF_POOL.turnMs } });
  const hex = (n) => '0x' + n.toString(16).padStart(40, '0');
  const askers = Array.from({ length: 30 }, (_, i) => ({ miner: hex(i + 1), client: `honest${i}`, swarm: false }));
  for (let w = 0; w < wallets; w++) for (let p = 0; p < places; p++) askers.push({ miner: hex(1000 + w), client: `swarm${p}`, swarm: true });
  let won = 0;
  for (let j = 0; j < jobs; j++) {
    h.t += 2000;
    for (const a of askers) await h.pool.lease({ miner: a.miner, client: a.client });
    const w = wrapJob(300 + j);
    await h.pool.request({ type: 'wrap', stdin: w.stdin, expect: w.expect, client: `page${j}` });
    h.t += 1000;
    let took = null;
    for (const a of askers) { const r = await h.pool.lease({ miner: a.miner, client: a.client }); if (r.status === 200) { took = { a, body: r.body }; break; } }
    assert.ok(took, 'every job is taken');
    if (took.a.swarm) won++;
    await h.pool.submit({ id: took.body.id, lease: took.body.lease, publicValues: pvFor(w.expect), proof: PROOF });
  }
  return won / jobs;
}
test('turns: wallets add no turns, and one address holds at most three tickets however many IPs it leases through (a swarm that spreads over addresses still gains by places)', async () => {
  const one = await swarmShare(1, 1), wallets = await swarmShare(10, 1), three = await swarmShare(1, 3), many = await swarmShare(1, 20), grid = await swarmShare(10, 10);
  const pct = (x) => (100 * x).toFixed(0) + '%';
  console.log(`# against 30 honest places: 1 wallet at 1 place ${pct(one)} (fair 3%), 10 wallets at 1 place ${pct(wallets)}, 1 wallet at 3 places ${pct(three)}, 1 wallet at 20 places ${pct(many)} (a proxy pool under one address; three tickets, not twenty), 10 wallets x 10 places ${pct(grid)} (one wallet each three places: ten tickets)`);
  assert.equal(PROOF_POOL.ticketsPerAddress, 3);
  assert.ok(wallets < 0.12, `ten wallets at one place take ${pct(wallets)}: one place has one turn`);
  assert.ok(many < 0.2, `one address leasing through twenty IPs takes ${pct(many)}, three tickets' worth (20 tickets would be about 40%)`);
  assert.ok(Math.abs(many - three) < 0.1, `twenty places or three, the same address: ${pct(many)} against ${pct(three)}`);
  assert.ok(grid > many + 0.1, `spread over ten addresses the same IPs do count (${pct(grid)} against ${pct(many)}): the cap makes a swarm split across addresses; it cannot stop one that does`);
});


// The route builds the pool afresh for every request. A turn rule whose record of who is asking lives inside the pool then holds nothing: each request sees only its own
// asker, who is always the one whose turn it is, and the first to poll wins everything. This is the shape of production, with the real clock: one call, one pool.
test('turns hold across requests: the pool is built afresh for each one, so who is asking must outlive it', async () => {
  const env = { REGISTRY_KV: kv() };                             // default turnMs: 30 s
  const fresh = () => buildProofPool(env, { verify: async () => ({ ok: true }) });
  const addr = (i) => '0x' + i.toString(16).padStart(40, '0'), place = (i) => 'place' + i;
  const ask = (i) => fresh().lease({ miner: addr(i), client: place(i) });
  const a = wrapJob(80);
  const ids = Array.from({ length: 40 }, (_, i) => i + 1), turn = (job, i) => drawOf(job.id, place(i));
  const X = ids.slice().sort((p, q) => turn(a, p) - turn(a, q))[0], Y = ids.slice().sort((p, q) => turn(a, q) - turn(a, p))[0];
  await ask(X); await ask(Y);                                    // both are asking, each in a request of its own
  assert.equal((await fresh().request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' })).status, 200);
  for (let s = 0; s < 5; s++) assert.equal((await ask(Y)).status, 204, `ask ${s}: the job is held for X, not for the first to ask`);
  const got = await ask(X);
  assert.deepEqual([got.status, got.body.id], [200, a.id], 'X, whose turn it is, has it');
  const seen = (await fresh().stats()).body.askers;
  assert.ok(seen.places >= 1 && seen.addresses >= 1, `the registry is what every request sees: ${JSON.stringify(seen)}`);
  // another KV is another pool: its askers are its own
  const other = (await buildProofPool({ REGISTRY_KV: kv() }, { verify: async () => ({ ok: true }) }).stats()).body.askers;
  assert.deepEqual([other.places, other.addresses], [0, 0]);
});

test('stats show who is asking: places and addresses registered, the tickets they count for under the per-address cap, and the addresses with the most places', async () => {
  const h = harness({ cfg: { turnMs: 30_000 } });
  const hex = (n) => '0x' + n.toString(16).padStart(40, '0');
  for (let p = 0; p < 8; p++) await h.pool.lease({ miner: hex(1), client: `proxy${p}` });      // one address through eight places
  for (let i = 2; i < 5; i++) await h.pool.lease({ miner: hex(i), client: `home${i}` });       // three addresses, one place each
  let a = (await h.pool.stats()).body.askers;
  assert.deepEqual([a.places, a.addresses, a.tickets], [11, 4, 6], 'eleven places, four addresses, six tickets: the proxy address counts three');
  assert.deepEqual(a.top[0], { miner: hex(1).slice(0, 10), places: 8 });
  h.t += 31_000;
  a = (await h.pool.stats()).body.askers;
  assert.deepEqual([a.places, a.addresses, a.tickets, a.top.length], [0, 0, 0, 0], 'askers that have stopped asking are not counted');
});

test('turns: a lease that runs out puts its job back for a fresh turn, not for whoever asks first; the place that sat on it is not the one it is held for', async () => {
  const { T, h, ask, order } = turnRig();
  const a = wrapJob(0);
  const o = order(a), X = o[0], Z = o[1], W = o[o.length - 1];          // X sits on the lease; Z has the next best turn; W the worst
  await ask(X); await ask(Z); await ask(W);
  h.t += 1000;
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  h.t += 1000;
  const first = await ask(X);
  assert.deepEqual([first.status, first.body.id], [200, a.id], 'X, whose turn it is, takes the job and sits on it');
  h.t += PROOF_POOL.leaseMs - 5000;
  await ask(Z); await ask(W);                                           // both are asking as the lease runs out
  h.t += 5000;                                                          // the second it ends
  assert.equal((await ask(W)).status, 204, 'W, asking in that very second, is not given the job: it is old, but it goes by turn again');
  const got = await ask(Z);
  assert.deepEqual([got.status, got.body.id], [200, a.id], 'Z, whose turn it is, has it');
  assert.equal((await ask(X)).status, 204, 'and X, which sat on it, is not offered it again');
  assert.equal((await h.pool.stats()).body.lapsedToday, 1);
});

test('turns: a place that let a lease run out is last in line for the rest of the day, and picks up only what nobody else is asking for', async () => {
  const { T, h, ask, order, ids } = turnRig({ lapsesPerDay: 4 });
  const j0 = wrapJob(20), d = wrapJob(21), e = wrapJob(22);
  const o = order(d), P = o[0], Q = o[1], R = ids.filter((i) => i !== P && i !== Q)[0];    // P has the earliest turn for d, Q the next
  // P takes a job and hands it back; R takes it from there and proves it
  await ask(P);
  await h.pool.request({ type: 'wrap', stdin: j0.stdin, expect: j0.expect, client: 'pageA' });
  h.t += 1000;
  const l0 = (await ask(P)).body;
  assert.equal(l0.id, j0.id);
  await h.pool.submit({ id: l0.id, lease: l0.lease, error: 'cannot' });
  const r0 = await ask(R);
  assert.equal(r0.status, 200);
  assert.equal((await h.pool.submit({ id: r0.body.id, lease: r0.body.lease, publicValues: pvFor(j0.expect), proof: PROOF })).status, 200);
  const st = (await h.pool.stats()).body;
  assert.deepEqual([st.lapsedToday, st.lapsedPlacesToday], [1, 1], 'one lapse, from one place');
  // for d, P's own draw is the earlier, but P let a lease run out today: Q is the one it is held for
  h.t += 2 * T;
  await ask(P); await ask(Q);
  await h.pool.request({ type: 'wrap', stdin: d.stdin, expect: d.expect, client: 'pageB' });
  h.t += 1000;
  assert.equal((await ask(P)).status, 204, 'P is behind every place that has kept its leases');
  const q = await ask(Q);
  assert.deepEqual([q.status, q.body.id], [200, d.id], 'Q has it, though its draw was later');
  // with nobody else asking, P still gets what is there: it is behind the others, not shut out
  h.t += 2 * T;
  await ask(P);
  await h.pool.request({ type: 'wrap', stdin: e.stdin, expect: e.expect, client: 'pageC' });
  h.t += 1000;
  const p = await ask(P);
  assert.deepEqual([p.status, p.body.id], [200, e.id], 'alone, P takes the next job');
});

test('pay: a proof earns in full within a minute and less the longer it took, down to half at ten minutes, so a laptop still earns', () => {
  const c = { ...PROOF_POOL };
  assert.deepEqual([0, 8, 60].map((s) => payFactor(s, c)), [1, 1, 1], 'full up to payFullSecs');
  assert.equal(payFactor(330, c), 0.75, 'a straight line between');
  assert.deepEqual([600, 900, 86_400].map((s) => payFactor(s, c)), [0.5, 0.5, 0.5], 'half at the floor and beyond: a 15-minute laptop still earns');
  assert.deepEqual([8, 90, 270, 480, 900].map((s) => payFor(s, c)), [20, 19, 16, 12, 10]);
  assert.equal(payFor(500, { ...c, pointsPerProof: 1 }), 1, 'at least a point while any are paid');
  assert.equal(payFor(500, { ...c, pointsPerProof: 0 }), 0, 'nothing when nothing is paid');
  assert.equal(payFor(900, { ...c, payFloorPct: 100 }), 20, 'a floor of 100 pays every proof the same');
  assert.equal(payFor(900, { ...c, payFloorSecs: 60 }), 20, 'a floor no later than the full time is no slope');
  assert.equal(payFor(900, { ...c, payFullSecs: 700, payFloorSecs: 600 }), 20);
  assert.equal(payFor(Number.NaN, c), 20, 'an unreadable time is not held against a proof');
});

test('pay: a job that came back is paid by its age from the page\'s request, not from the lease that proved it; one on its first lease is timed from the lease', async () => {
  const h = harness({ cfg: { pointsPerProof: 20 } });
  const [a, b, c] = [50, 51, 52].map((i) => wrapJob(i));
  const post = (j, k) => h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: `pg${k}` });
  const proof = (l, j) => h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(j.expect), proof: PROOF });
  // handed back after 400 s, then proved in 8 s by another: the page has waited 408 s
  await post(a, 1);
  let l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  h.t += 400_000;
  await h.pool.submit({ id: l.id, lease: l.lease, error: 'cannot' });
  l = (await h.pool.lease({ miner: MINER2, client: 'm2' })).body;
  h.t += 8_000;
  const r1 = (await proof(l, a)).body;
  assert.equal(r1.points, payFor(408, PROOF_POOL), `408 s of the page's wait, not 8 s of the proof (${r1.points})`);
  assert.ok(r1.points < 20 && r1.points > 10);
  // a lease that ran out: the retaker of a job that waited the whole lease is paid at the floor for a proof it made in 8 s
  await post(b, 2);
  l = (await h.pool.lease({ miner: MINER, client: 'm3' })).body;
  h.t += PROOF_POOL.leaseMs + 1;
  l = (await h.pool.lease({ miner: MINER3, client: 'm4' })).body;
  assert.equal(l.id, b.id);
  h.t += 8_000;
  assert.equal((await proof(l, b)).body.points, Math.round(20 * PROOF_POOL.payFloorPct / 100), 'at the floor');
  // a job on its first lease that merely waited for someone to ask is timed from the lease
  await post(c, 3);
  h.t += 1000_000;
  l = (await h.pool.lease({ miner: MINER, client: 'm5' })).body;
  h.t += 8_000;
  assert.equal((await proof(l, c)).body.points, 20, 'nobody had come for it: no fault of the miner that did');
  const feed = (await h.pool.recent()).body.proofs;
  assert.deepEqual(feed.map((e) => [e.secs, e.points, e.waited]), [[8, 20, undefined], [8, 10, PROOF_POOL.leaseMs / 1000 + 8], [8, 14, 408]], 'the feed (newest first) keeps how long the proof took, and says how long the page had waited when that was more');
});

test('house: Tacit\'s own prover takes over a lease held past the takeover time and proves it; the miner\'s late proof is not taken, its place counts a lapse, and the house earns nothing', async () => {
  const h = harness(), TAKE = PROOF_POOL.houseTakeoverMs;
  const [a, b, c] = [60, 61, 62].map((i) => wrapJob(i));
  const post = (j, k) => h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: `pg${k}` });
  const house = () => h.pool.lease({ house: 'gpu', client: 'house:gpu' });
  const proof = (id, lease, j) => h.pool.submit({ id, lease, publicValues: pvFor(j.expect), proof: PROOF });
  await post(a, 1);
  const l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  assert.equal(l.id, a.id);
  h.t += TAKE - 1000;
  assert.equal((await house()).status, 204, 'a lease that has not been held the takeover time is the miner\'s');
  h.t += 1000;
  const x = await house();
  assert.deepEqual([x.status, x.body.id, x.body.points, x.body.stdin], [200, a.id, 0, a.stdin], 'the house takes it over');
  assert.equal((await house()).status, 429, 'one lease at a time for the house too');
  const late = await proof(a.id, l.lease, a);
  assert.deepEqual([late.status, late.body.code], [409, 'no_lease'], 'the miner\'s late proof is not taken');
  assert.equal((await h.pool.stats()).body.lapsedToday, 1, 'counted against the place that held it');
  h.t += 60_000;
  const done = await proof(a.id, x.body.lease, a);
  assert.deepEqual([done.status, done.body.points], [200, 0]);
  assert.equal((await h.pool.results([a.id])).body.results[a.id].status, 'done', 'the page has its proof');
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [], 'in no tally');
  assert.equal((await h.pool.recent()).body.proofs.at(-1).house, true);
  // a job that is waiting is taken before any takeover; the house never takes over its own lease or a miner's that is young
  await post(b, 2);
  await h.pool.lease({ miner: MINER2, client: 'm2' });
  h.t += TAKE;
  await post(c, 3);
  const y = await house();
  assert.equal(y.body.id, c.id, 'the queued job first');
  assert.equal((await proof(c.id, y.body.lease, c)).status, 200);
  const z = await house();
  assert.equal(z.body.id, b.id, 'then the miner\'s old lease');
  assert.equal((await h.pool.stats()).body.lapsedToday, 2);
  assert.deepEqual([(await h.pool.stats()).body.houseToday, (await h.pool.stats()).body.takeoversToday], [2, 2], 'two house proofs so far (the first takeover and the queued job) and two takeovers (the second is not proved yet)');
  assert.equal((await h.pool.stats()).body.terms.takeoverSecs, TAKE / 1000);
  // off at 0: the lease runs its whole time
  const off = harness({ cfg: { houseTakeoverMs: 0 } });
  await off.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'pgx' });
  await off.pool.lease({ miner: MINER, client: 'm1' });
  off.t += TAKE + 60_000;
  assert.equal((await off.pool.lease({ house: 'gpu', client: 'house:gpu' })).status, 204);
});

test('pay config: each term is read within its bounds, and a bad one keeps the default', () => {
  const c = proofPoolConfig({ POOL_PAY_FULL_SECS: '30', POOL_PAY_FLOOR_SECS: '300', POOL_PAY_FLOOR_PCT: '40' });
  assert.deepEqual([c.payFullSecs, c.payFloorSecs, c.payFloorPct], [30, 300, 40]);
  const d = proofPoolConfig({ POOL_PAY_FULL_SECS: 'fast', POOL_PAY_FLOOR_SECS: '0', POOL_PAY_FLOOR_PCT: '5' });
  assert.deepEqual([d.payFullSecs, d.payFloorSecs, d.payFloorPct], [60, 600, 50], 'a floor under 10% is not read: nobody is paid next to nothing by a typo');
  assert.equal(proofPoolConfig({ POOL_PAY_FLOOR_PCT: '100' }).payFloorPct, 100, 'flat pay is one setting away');
});

test('pay: the points a proof earns follow the time from its lease; the tally, the feed and the answer agree, and the lease still says the most', async () => {
  const h = harness({ cfg: { pointsPerProof: 20 } });
  const jobs = [0, 1, 2, 3].map((i) => wrapJob(i));
  for (const j of jobs) await h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: `page${j.id}` });
  const prove = async (miner, client, secs) => {
    const l = (await h.pool.lease({ miner, client })).body;
    h.t += secs * 1000;
    const j = jobs.find((x) => x.id === l.id);
    return { lease: l, r: (await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(j.expect), proof: PROOF })).body };
  };
  const fast = await prove(MINER, 'm1', 8);
  const mid = await prove(MINER2, 'm2', 330);
  const slow = await prove(MINER2, 'm2', 900);
  assert.deepEqual([fast.r.points, mid.r.points, slow.r.points], [20, 15, 10]);
  assert.deepEqual([fast.lease.points, mid.lease.points, slow.lease.points], [20, 20, 20], 'the lease names the most a proof can earn');
  const c = (await h.pool.credits(DAY0)).body;
  assert.deepEqual(c.miners.map((m) => [m.miner, m.proofs, m.points]).sort(), [[MINER, 1, 20], [MINER2, 2, 25]].sort());
  const feed = (await h.pool.recent()).body.proofs;
  assert.deepEqual(feed.map((e) => [e.secs, e.points]), [[900, 10], [330, 15], [8, 20]], 'the feed shows what each earned and how long it took');
});

// ── pay on landing: a proof earns its points when its deposit has landed on the pool ──

// A Multicall3 aggregate3 answer ((bool success, bytes returnData)[]) for these statuses: a number is a call that returned that word, null a call that failed.
const w32 = (n) => BigInt(n).toString(16).padStart(64, "0");
function agg3Answer(statuses) {
  const n = statuses.length;
  const els = statuses.map((s) => (s === null ? w32(0) + w32(0x40) + w32(0) : w32(1) + w32(0x40) + w32(32) + w32(s)));
  let off = n * 32;
  const offs = els.map((e) => { const o = off; off += e.length / 2; return w32(o); });
  return "0x" + w32(0x20) + w32(n) + offs.join("") + els.join("");
}

// The pool's side of Ethereum as the pool reads it: `status` maps a deposit id to its depositStatus (none is 0); `down` fails every read, `partial` names deposits whose read
// fails alone, `delay` (ms) makes a read slow; `asked` is every deposit asked about, `batches` how many each read asked about.
function fakeChain({ status = {} } = {}) {
  const c = { status, down: false, partial: new Set(), delay: 0, reads: 0, asked: [], batches: [],
    async depositStatuses(deps) {
      c.reads++; c.batches.push(deps.length); c.asked.push(...deps);
      if (c.delay) await new Promise((r) => setTimeout(r, c.delay));
      if (c.down) return null;
      return deps.map((d) => (c.partial.has(d) ? null : c.status[d] ?? 0));
    } };
  return c;
}
const depOf = (e) => e.depositId.toLowerCase();
async function proveFor(h, job, miner = MINER, client = 'm1') {
  await h.pool.request({ type: 'wrap', stdin: job.stdin, expect: job.expect, client: `page${job.id}` });
  const l = (await h.pool.lease({ miner, client })).body;
  assert.equal(l.id, job.id);
  return h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(job.expect), proof: PROOF });
}
const chkKeys = (h) => [...h.store.m.keys()].filter((k) => k.startsWith('pp:chk:'));
const pendKeys = (h) => [...h.store.m.keys()].filter((k) => k.startsWith('pp:pend:'));
// Time on by `jump`, then sweeps (each past landSweepMs) until every look that is due has been made: a look is made once its minute is over.
async function lookNow(h, jump = 0) {
  h.t += jump;
  for (let i = 0; i < 400; i++) {
    h.t += 21_000;
    await h.pool.credits(DAY0);
    const cur = h.store.m.has('pp:chkat') ? JSON.parse(h.store.m.get('pp:chkat')) : null;
    if (cur == null || cur >= Math.floor(h.t / 60_000) - 1) return;
  }
}

test('landing: a proof whose deposit is not on the pool waits; a look at the pool finds the deposit by its status alone (no event) and pays it once, on the day it is found', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const a = wrapJob(0), dep = depOf(a.expect);
  const r = await proveFor(h, a);                                        // no look has been made yet: the proof itself starts the looks
  assert.deepEqual(r, { status: 200, body: { ok: true, points: 20, pending: true } }, 'the answer still says what it will earn, and that it waits');
  assert.deepEqual(chain.asked, [dep], 'the deposit was asked about once, at the proof');
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [], 'nothing is credited to the day yet');
  let feed = (await h.pool.recent()).body.proofs;
  assert.deepEqual({ points: feed[0].points, pending: feed[0].pending }, { points: 0, pending: 20 }, 'and the feed shows no points yet');
  assert.deepEqual(await h.pool.minedBy([a.expect.leaf]), { [a.expect.leaf.toLowerCase()]: { miner: MINER, points: 20 } }, 'the note names its prover as ever');
  assert.ok(h.store.m.has(`pp:pend:${dep}`) && chkKeys(h).length === 1);
  h.t += 30_000; await h.pool.credits(DAY0);
  assert.deepEqual(chain.asked, [dep], 'no look is due inside the first minute');
  chain.status[dep] = 1;                                                 // registered by a share deposit, which emits no Wrap event
  await lookNow(h, 90_000);
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [{ miner: MINER, proofs: 1, points: 20 }]);
  assert.equal(pendKeys(h).length, 0, 'its wait is cleared');
  assert.equal(chkKeys(h).length, 0, 'and so are the looks');
  assert.ok(h.store.m.has(`pp:got:${dep}`));
  feed = (await h.pool.recent()).body.proofs;
  assert.deepEqual({ points: feed[0].points, pending: feed[0].pending }, { points: 20, pending: undefined }, 'the feed shows its points once it lands');
  assert.equal((await h.pool.stats()).body.landedToday, 1);
  const asked = chain.asked.length;
  await lookNow(h, 600_000);
  assert.equal(chain.asked.length, asked, 'nothing more is asked once it is paid');
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [{ miner: MINER, proofs: 1, points: 20 }], 'and it is not paid twice');
});

test('landing: the looks start with the first proof, not with the first sweep: a proof made long before anything looked is still looked for', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const a = wrapJob(0);
  await proveFor(h, a);                                                   // no stats, no tally, no sweep yet
  chain.status[depOf(a.expect)] = 2;
  await lookNow(h, 600_000);                                              // ten minutes on: the first sweep of all
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [{ miner: MINER, proofs: 1, points: 20 }]);
});

test('landing: a deposit that is on the pool when the proof comes pays at once, whether pending or consumed, and waits for nothing', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const a = wrapJob(0), b = wrapJob(1);
  chain.status[depOf(a.expect)] = 1; chain.status[depOf(b.expect)] = 2;
  assert.deepEqual((await proveFor(h, a)).body, { ok: true, points: 20 });
  assert.deepEqual((await proveFor(h, b, MINER2, 'm2')).body, { ok: true, points: 20 });
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners.map((m) => [m.miner, m.points]), [[MINER, 20], [MINER2, 20]]);
  assert.equal(pendKeys(h).length + chkKeys(h).length, 0, 'nothing waits');
  assert.equal((await h.pool.stats()).body.landedToday, 2);
});

test('landing: a deposit that lands later is found at a later look: the looks come at growing ages, and a deposit found at the third is paid then', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const a = wrapJob(0), dep = depOf(a.expect);
  await proveFor(h, a);
  h.t = T0 + 70_000; await lookNow(h);
  assert.equal(chain.asked.filter((d) => d === dep).length, 2, 'the first look comes after 45 s');
  h.t = T0 + 150_000; await lookNow(h);
  assert.equal(chain.asked.filter((d) => d === dep).length, 2, 'the second is not due until three minutes');
  h.t = T0 + 250_000; await lookNow(h);
  assert.equal(chain.asked.filter((d) => d === dep).length, 3);
  chain.status[dep] = 2;
  h.t = T0 + 700_000; await lookNow(h);
  assert.equal(chain.asked.filter((d) => d === dep).length, 4, 'the third, at ten minutes, finds it');
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [{ miner: MINER, proofs: 1, points: 20 }]);
});

test('landing: the day a landing is found is the day it pays: a day that is over never changes', async () => {
  const chain = fakeChain(), h = harness({ chain });
  h.t = (DAY0 + 1) * 86_400_000 - 30_000;
  const a = wrapJob(0);
  await proveFor(h, a);
  chain.status[depOf(a.expect)] = 2;
  await lookNow(h, 120_000);
  const [d0, d1] = [(await h.pool.credits(DAY0)).body, (await h.pool.credits(DAY0 + 1)).body];
  assert.deepEqual([d0.over, d0.miners], [true, []], 'the proof\'s own day is over and stays as it was');
  assert.deepEqual(d1.miners, [{ miner: MINER, proofs: 0, points: 20 }], 'the day it was found pays it');
});

test('landing: a proof whose deposit is never found earns nothing, and the looks for it stop after the last age', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const a = wrapJob(0), dep = depOf(a.expect);
  await proveFor(h, a);
  for (const age of PROOF_POOL.landChecks) { h.t = T0 + age + 70_000; await lookNow(h); }
  assert.equal(chain.asked.filter((d) => d === dep).length, 1 + PROOF_POOL.landChecks.length, 'the proof\'s own read and one look at each age');
  assert.equal(chkKeys(h).length, 0, 'and no look is left');
  const asked = chain.asked.length;
  chain.status[dep] = 2;                                                  // a deposit that lands after the last look is not paid
  await lookNow(h, 8 * 86_400_000);
  assert.equal(chain.asked.length, asked);
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, []);
  assert.equal(JSON.parse(h.store.m.get(`pp:day:${DAY0}`)).done, 1, 'the proof still counts as work done on its day');
});

test('landing: the proof within landMs is all that pays: a shorter window drops the looks past it', async () => {
  const chain = fakeChain(), h = harness({ chain, cfg: { landMs: 400_000 } });
  const a = wrapJob(0), dep = depOf(a.expect);
  await proveFor(h, a);
  chain.status[dep] = 2;
  await lookNow(h, 1_000_000);
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [], 'found only after its time: not paid');
  assert.equal(pendKeys(h).length, 0, 'and its wait is cleared');
});

test('landing: a chain that cannot be read changes nothing and the looks wait; a deposit that cannot be read alone is looked for again in two minutes', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const a = wrapJob(0), b = wrapJob(1), c = wrapJob(2);
  chain.down = true;
  assert.deepEqual((await proveFor(h, a)).body, { ok: true, points: 20, pending: true }, 'a deposit that cannot be asked about waits');
  h.t += 120_000;
  const at0 = h.store.m.get('pp:chkat');
  assert.equal((await h.pool.credits(DAY0)).status, 200, 'a failing read does not fail the call');
  assert.equal(h.store.m.get('pp:chkat'), at0, 'the looks did not move on');
  assert.equal(chkKeys(h).length, 1, 'and the look is still there');
  chain.down = false; chain.status[depOf(a.expect)] = 1;
  h.t += 25_000;
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [{ miner: MINER, proofs: 1, points: 20 }], 'the next look pays it');
  // two deposits together, one of which cannot be read: the other is paid, that one is looked for again soon
  await proveFor(h, b, MINER2, 'm2'); await proveFor(h, c, MINER3, 'm3');
  chain.status[depOf(b.expect)] = 2; chain.partial.add(depOf(c.expect));
  h.t += 120_000; await h.pool.credits(DAY0);
  let paid = (await h.pool.credits(DAY0)).body.miners.map((m) => m.miner).sort();
  assert.deepEqual(paid, [MINER, MINER2].sort(), 'the one that read is paid');
  assert.equal(pendKeys(h).length, 1, 'the other still waits');
  chain.partial.clear(); chain.status[depOf(c.expect)] = 1;
  await lookNow(h, 180_000);
  paid = (await h.pool.credits(DAY0)).body.miners.map((m) => m.miner).sort();
  assert.deepEqual(paid, [MINER, MINER2, MINER3].sort(), 'and is paid when it reads');
});

test('landing: a deposit is paid for once: the second proof of it waits for nothing and the first prover is paid', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const a = wrapJob(0), b = wrapJob(0, null, 0x99n);
  assert.deepEqual((await proveFor(h, a)).body, { ok: true, points: 20, pending: true });
  assert.deepEqual((await proveFor(h, b, MINER2, 'm2')).body, { ok: true, points: 0 }, 'the same deposit again is kept for the page, not waited on');
  chain.status[depOf(a.expect)] = 2;
  await lookNow(h, 90_000);
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners.map((m) => [m.miner, m.points]), [[MINER, 20]]);
});

test('landing: the daily cap holds at the landing: an address is paid for the proofs it lands up to it', async () => {
  const chain = fakeChain(), h = harness({ chain, cfg: { proofsPerMinerDay: 1 } });
  const a = wrapJob(0), b = wrapJob(1);
  assert.equal((await proveFor(h, a)).body.pending, true);
  assert.equal((await proveFor(h, b)).body.pending, true, 'both wait: neither has landed to count against the cap');
  chain.status[depOf(a.expect)] = 2; chain.status[depOf(b.expect)] = 2;
  await lookNow(h, 90_000);
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners.map((m) => [m.miner, m.points]), [[MINER, 20]], 'one of the two is paid');
  assert.equal(pendKeys(h).length, 0, 'and neither is left waiting');
});

test('landing: a write that fails part-way loses nothing: the waiting record stays, and the retry pays the proof once', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const a = wrapJob(0), dep = depOf(a.expect);
  await proveFor(h, a);
  chain.status[dep] = 2;
  const put = h.store.put;
  let fail = true;
  h.store.put = async (k, v, o) => { if (fail && k.startsWith('pp:day:')) { fail = false; throw new Error('the store is down'); } return put.call(h.store, k, v, o); };
  h.t += 120_000;
  assert.equal((await h.pool.credits(DAY0)).status, 200, 'the failure is not the caller\'s');
  assert.ok(h.store.m.has(`pp:pend:${dep}`), 'the waiting record was not cleared before the credit was written');
  assert.equal(chkKeys(h).length, 1, 'nor was the look');
  h.t += 25_000;
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [{ miner: MINER, proofs: 1, points: 20 }], 'the retry pays it');
  await lookNow(h, 600_000);
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [{ miner: MINER, proofs: 1, points: 20 }], 'once');
});

test('landing: a retry after the credit was written but the record was not cleared does not pay twice', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const a = wrapJob(0), dep = depOf(a.expect);
  await proveFor(h, a);
  chain.status[dep] = 2;
  const del = h.store.delete;
  let fail = true;
  h.store.delete = async (k) => { if (fail && k === `pp:pend:${dep}`) { fail = false; throw new Error('the store is down'); } return del.call(h.store, k); };
  h.t += 120_000;
  await h.pool.credits(DAY0);
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [{ miner: MINER, proofs: 1, points: 20 }], 'it was paid');
  assert.ok(h.store.m.has(`pp:pend:${dep}`), 'but its record is still there');
  h.t += 25_000;
  await h.pool.credits(DAY0);
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [{ miner: MINER, proofs: 1, points: 20 }], 'the retry sees it is paid and only clears it');
  assert.equal(pendKeys(h).length, 0);
});

test('landing: Tacit\'s own prover is never paid and never asks the chain about a deposit', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const a = wrapJob(0);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  const l = (await h.pool.lease({ house: 'gpu', client: 'h' })).body;
  assert.deepEqual((await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF })).body, { ok: true, points: 0 });
  assert.equal(chain.reads, 0);
  assert.equal(pendKeys(h).length + chkKeys(h).length, 0);
});

test('landing: the looks that are due are one batched read, however many proofs wait', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const jobs = [wrapJob(0), wrapJob(1), wrapJob(2)];
  for (const j of jobs) await proveFor(h, j);
  const before = chain.reads;
  await lookNow(h, 90_000);
  assert.equal(chain.reads, before + 1, 'one read');
  assert.equal(chain.batches[chain.batches.length - 1], 3, 'for all three');
});

test('landing: a chain that hangs holds neither a proof, nor the stats, nor the tally past the wait the pool allows', async () => {
  const chain = fakeChain(), h = harness({ chain, cfg: { landWaitMs: 500 } });
  chain.delay = 1500;
  const a = wrapJob(0);
  let t0 = Date.now();
  const r = await proveFor(h, a);
  assert.deepEqual(r.body, { ok: true, points: 20, pending: true }, 'a deposit that cannot be read in time waits');
  assert.ok(Date.now() - t0 < 1200, `the proof was not held for the chain (${Date.now() - t0} ms)`);
  h.t += 120_000;
  t0 = Date.now();
  assert.equal((await h.pool.stats()).status, 200);
  assert.ok(Date.now() - t0 < 1200, `stats were not held for the chain (${Date.now() - t0} ms)`);
  await new Promise((res) => setTimeout(res, 1500));
});

test('landing: with landMs 0, or no chain, a proof pays at the proof and the chain is never asked', async () => {
  const chain = fakeChain(), h = harness({ chain, cfg: { landMs: 0 } });
  assert.deepEqual((await proveFor(h, wrapJob(0))).body, { ok: true, points: 20 });
  await h.pool.stats(); await h.pool.credits(DAY0);
  assert.equal(chain.reads, 0);
  const s = (await h.pool.stats()).body;
  assert.equal('landedToday' in s || 'landing' in s.terms, false, 'and the answers say nothing of landing');
  const h2 = harness();
  assert.deepEqual((await proveFor(h2, wrapJob(0))).body, { ok: true, points: 20 });
});

test('landing: the looks are made at most every landSweepMs, and the stats say landing is on', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const a = wrapJob(0);
  await proveFor(h, a);
  h.t += 120_000; await h.pool.stats();
  const r0 = chain.reads;
  h.t += 1000; await h.pool.stats(); await h.pool.credits(DAY0); await h.pool.stats();
  assert.equal(chain.reads, r0, 'calls inside the wait make no look');
  const s = (await h.pool.stats()).body;
  assert.deepEqual([s.landedToday, s.terms.landing], [0, { windowSecs: 259_200 }], 'the window is the last look\'s age');
});

test('landing, the pool\'s chain read: statuses go through Multicall3 a hundred to a call, an answer that is not well formed is skipped for the next node, and what cannot be read is null', async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  const answer = (list) => { let i = 0; seen.length = 0; globalThis.fetch = async (url, init) => { seen.push(JSON.parse(init.body)); const a = list[Math.min(i++, list.length - 1)]; return typeof a === 'number' ? new Response('busy', { status: a }) : new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...a }), { status: 200, headers: { 'content-type': 'application/json' } }); }; };
  const chain = poolChain({});
  const dep = (i) => '0x' + (i + 1).toString(16).padStart(2, '0').repeat(32);
  try {
    // the calldata: aggregate3 of depositStatus(dep) calls to the pool, each allowed to fail; and an answer built the way Multicall3 answers
    const pool = '0x000000000Ed1eabD231Be41d93b719056F7febFC';
    const data = encodeStatusCalls(pool, [dep(0), dep(1)]);
    assert.equal(data.slice(0, 10), '0x82ad56cb');
    assert.equal((data.match(/7da9874f/g) || []).length, 2, 'one depositStatus call each');
    assert.ok(data.includes(dep(0).slice(2)) && data.includes(dep(1).slice(2)));
    assert.equal((data.length - 10) / 2, 32 + 32 + 2 * 32 + 2 * 192, 'head, length, two offsets, two calls of 192 bytes');
    assert.deepEqual(decodeStatusResults(agg3Answer([2, 0, null]), 3), [2, 0, null], 'a failed call is null');
    assert.equal(decodeStatusResults(agg3Answer([2, 0]), 3), null, 'an answer for another number of calls is none');
    for (const junk of ['0x', '0x12', '0xzz', 'nope', '0x' + '00'.repeat(40)]) assert.equal(decodeStatusResults(junk, 1), null, `junk ${junk.slice(0, 8)}`);
    // through the nodes
    answer([500, { result: agg3Answer([2, 0]) }]);
    assert.deepEqual(await chain.depositStatuses([dep(0), dep(1)]), [2, 0], 'a node that fails is skipped');
    assert.equal(seen[0].method, 'eth_call');
    assert.equal(seen[0].params[0].to.toLowerCase(), '0xca11bde05977b3631167028862be2a173976ca11', 'Multicall3');
    assert.equal(seen[0].params[0].data, data, 'the calldata is exactly the encoding');
    answer([{ result: '0x' }, { result: agg3Answer([1]) }]);
    assert.deepEqual(await chain.depositStatuses([dep(2)]), [1], 'a node that answers with nothing usable is skipped for one that does');
    answer([{ error: { code: -32005, message: 'rate limited' } }]);
    assert.deepEqual(await chain.depositStatuses([dep(0), dep(1)]), [null, null], 'none answering: all null');
    answer([{ result: agg3Answer([1, 1]) }]);
    assert.deepEqual(await chain.depositStatuses([dep(0), '0x12']), [null, null], 'an id that is not an id spoils its read, and nothing is asked');
    assert.equal(seen.length, 0);
    assert.deepEqual(await chain.depositStatuses([]), []);
    // past a hundred it takes two reads, and a read that fails leaves only its own deposits null
    const many = Array.from({ length: 130 }, (_, i) => dep(i));
    answer([{ result: agg3Answer(Array(100).fill(2)) }, { error: { code: -32000, message: 'busy' } }]);
    const out = await chain.depositStatuses(many);
    assert.equal(seen.length > 2, true, 'two reads, the second tried on every node');
    assert.deepEqual([out.slice(0, 100).every((x) => x === 2), out.slice(100).every((x) => x === null)], [true, true]);
    assert.equal(seen[0].params[0].data.split('7da9874f').length - 1, 100);
  } finally { globalThis.fetch = realFetch; }
});

test('landing config: each term is read within its bounds, and a bad one keeps the default', () => {
  assert.equal(proofPoolConfig({}).landMs, PROOF_POOL.landMs);
  assert.equal(proofPoolConfig({ POOL_LAND_MS: '0' }).landMs, 0, '0 is the way back to paying at the proof');
  assert.equal(proofPoolConfig({ POOL_LAND_MS: 'soon' }).landMs, PROOF_POOL.landMs);
  assert.equal(proofPoolConfig({ POOL_LAND_MS: String(31 * 86_400_000) }).landMs, PROOF_POOL.landMs);
  assert.equal(proofPoolConfig({ POOL_LAND_SWEEP_MS: '5000' }).landSweepMs, 5000);
  assert.equal(proofPoolConfig({ POOL_LAND_SWEEP_MS: '10' }).landSweepMs, PROOF_POOL.landSweepMs);
  assert.equal(proofPoolConfig({ POOL_LAND_WAIT_MS: '2000' }).landWaitMs, 2000);
  assert.equal(proofPoolConfig({ POOL_LAND_WAIT_MS: '5' }).landWaitMs, PROOF_POOL.landWaitMs);
  assert.deepEqual([...PROOF_POOL.landChecks], [...PROOF_POOL.landChecks].sort((a, b) => a - b), 'the looks come at growing ages');
});

// ── a least size for the wraps that earn points: per asset, in the units a wrap's input holds its value in ──

const TEST_ASSET = WRAP_OP.asset.toLowerCase();   // wrapJob(i) wraps 1500 + i of this asset

test('minimum: a wrap below its asset\'s floor earns nothing, one at the floor earns in full, and an asset with no floor is not held to one', async () => {
  const h = harness({ cfg: { minLand: { [TEST_ASSET]: 1600n } } });
  const small = wrapJob(0), atFloor = wrapJob(100), big = wrapJob(500);        // 1500, 1600, 2000
  assert.deepEqual((await proveFor(h, small)).body, { ok: true, points: 0, belowMinimum: true }, 'below: proved, kept for the page, paid nothing');
  assert.deepEqual((await proveFor(h, atFloor)).body, { ok: true, points: 20 }, 'at the floor: paid');
  assert.deepEqual((await proveFor(h, big)).body, { ok: true, points: 20 });
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [{ miner: MINER, proofs: 3, points: 40 }], 'all three count as work, two are paid');
  assert.equal((await h.pool.results([small.id])).body.results[small.id].status, 'done', 'and the small one\'s proof is there for its page');
  const other = harness({ cfg: { minLand: { ['0x' + 'bb'.repeat(32)]: 10n ** 12n } } });   // a floor on some other asset
  assert.deepEqual((await proveFor(other, small)).body, { ok: true, points: 20 }, 'a wrap of an asset with no floor is paid as before');
});

test('minimum: the lease says a wrap below the floor would earn nothing, and the request keeps each wrap\'s asset and value', async () => {
  const h = harness({ cfg: { minLand: { [TEST_ASSET]: 1600n } } });
  const small = wrapJob(0), big = wrapJob(500);
  await h.pool.request({ type: 'wrap', stdin: small.stdin, expect: small.expect, client: 'p1' });
  await h.pool.request({ type: 'wrap', stdin: big.stdin, expect: big.expect, client: 'p2' });
  const kept = JSON.parse(h.store.m.get(`pp:job:${small.id}`));
  assert.deepEqual([kept.asset, kept.value], [TEST_ASSET, '1500']);
  let l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  assert.equal(l.dailyCapReached, undefined);
  assert.equal(l.rewardsDisabled, undefined);
  assert.deepEqual([l.id, l.points], [small.id, 0], 'the oldest job is the small one: it would earn nothing');
  await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(small.expect), proof: PROOF });
  l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  assert.deepEqual([l.id, l.points], [big.id, 20]);
});

test('minimum: a job posted before requests kept the asset and value is sized from its input', async () => {
  const h = harness({ cfg: { minLand: { [TEST_ASSET]: 1600n } } });
  const small = wrapJob(0);
  await h.pool.request({ type: 'wrap', stdin: small.stdin, expect: small.expect, client: 'p1' });
  const rec = JSON.parse(h.store.m.get(`pp:job:${small.id}`));
  delete rec.asset; delete rec.value;
  h.store.m.set(`pp:job:${small.id}`, JSON.stringify(rec));
  const l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  assert.equal(l.points, 0);
  assert.deepEqual((await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(small.expect), proof: PROOF })).body, { ok: true, points: 0, belowMinimum: true });
});

test('minimum: a wrap below the floor is not waited on or asked about, with landing on; Tacit\'s own prover is unchanged', async () => {
  const chain = fakeChain(), h = harness({ chain, cfg: { minLand: { [TEST_ASSET]: 1600n } } });
  assert.deepEqual((await proveFor(h, wrapJob(0))).body, { ok: true, points: 0, belowMinimum: true });
  assert.equal(chain.reads, 0, 'no read of the chain for a proof that earns nothing');
  assert.equal(pendKeys(h).length + chkKeys(h).length, 0, 'and nothing waits');
  assert.equal((await proveFor(h, wrapJob(500))).body.pending, true, 'a wrap above it waits as any other');
  const hs = harness({ cfg: { minLand: { [TEST_ASSET]: 1600n } } });
  const a = wrapJob(0);
  await hs.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  const l = (await hs.pool.lease({ house: 'gpu', client: 'h' })).body;
  assert.deepEqual((await hs.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF })).body, { ok: true, points: 0 }, 'the house earns nothing either way, and says nothing of a floor');
});

test('minimum: the stats name the floors only when there are some', async () => {
  const view = { cETH: '0.01' };
  const h = harness({ cfg: { minLand: { [TEST_ASSET]: 1600n }, minLandView: view } });
  assert.deepEqual((await h.pool.stats()).body.terms.minLand, view);
  assert.equal('minLand' in (await harness().pool.stats()).body.terms, false);
});

test('asset guard: a wrap of an asset with no floor that the pool does not know earns nothing; a known asset with no floor, and a wrap above a floor, are paid as before', async () => {
  const other = '0x' + 'ee'.repeat(32), mk = (i, asset) => wrapJob(i, null, 0x77n + BigInt(i), asset);
  const cfg = { known: new Set([TEST_ASSET]), minLand: { ['0x' + 'bb'.repeat(32)]: 10n ** 12n }, assetGuard: true };
  const h = harness({ cfg });
  assert.deepEqual((await proveFor(h, mk(0))).body, { ok: true, points: 20 }, 'known, no floor: paid');
  assert.deepEqual((await proveFor(h, mk(1, other))).body, { ok: true, points: 0, belowMinimum: true }, 'unknown, no floor: proved and kept for its page, paid nothing');
  assert.deepEqual((await h.pool.credits(DAY0)).body.miners, [{ miner: MINER, proofs: 2, points: 20 }], 'both count as work, one is paid');
  assert.equal((await h.pool.results([mk(1, other).id])).body.results[mk(1, other).id].status, 'done', 'the unknown one\'s proof is there for its page');
  // a floor on the asset prices it, known or not: above it is paid, below it is not
  const f = harness({ cfg: { ...cfg, minLand: { [other]: 1600n } } });
  assert.deepEqual((await proveFor(f, mk(0, other))).body, { ok: true, points: 0, belowMinimum: true }, 'floored, below');
  assert.deepEqual((await proveFor(f, mk(500, other))).body, { ok: true, points: 20 }, 'floored, above: paid though in no list');
  // with the guard off, or nothing known to hold it to, an asset with no floor is paid as before
  for (const c of [{ ...cfg, assetGuard: false }, { ...cfg, known: new Set() }, { ...cfg, known: undefined }]) assert.deepEqual((await proveFor(harness({ cfg: c }), mk(1, other))).body, { ok: true, points: 20 });
});

for (const withFloors of [false, true]) test(`asset guard: an unlisted zero-point lease leaves paid work available that day (floors: ${withFloors})`, async () => {
  const other = '0x' + 'ee'.repeat(32);
  const h = harness({ cfg: { assetGuard: true, known: new Set([TEST_ASSET]), proofsPerMinerDay: 1,
    minLand: withFloors ? { [TEST_ASSET]: 1000n } : {} } });
  const jobs = [wrapJob(0, null, 0x77n, other), wrapJob(1), wrapJob(2, null, 0x79n, other)];
  for (const j of jobs) {
    const r = await h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: 'page' });
    assert.equal(r.status, 200);
  }
  for (const [i, points] of [0, 20].entries()) {
    const { status, body: l } = await h.pool.lease({ miner: MINER, client: 'm1' });
    assert.equal(status, 200);
    assert.deepEqual([l.id, l.points, l.dailyCapReached, l.rewardsDisabled], [jobs[i].id, points, undefined, undefined]);
    const r = await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(jobs[i].expect), proof: PROOF });
    assert.equal(r.status, 200);
    assert.equal(r.body.points, points);
  }
  assert.equal(h.t, T0, 'both proofs finish on the same UTC day');
  assert.equal((await h.pool.results([jobs[0].id])).body.results[jobs[0].id].status, 'done', 'the unlisted proof is still kept');
  const { body: capped } = await h.pool.lease({ miner: MINER, client: 'm1' });
  assert.deepEqual([capped.id, capped.points, capped.dailyCapReached, capped.rewardsDisabled], [jobs[2].id, 0, true, undefined],
    'after the paid proof, the real daily cap is explicit even on another unlisted job');
});

test('asset guard: every wrap the front page keeps ready (cETH and TAC, and the shares of each farm and standalone pool), built by the app\'s own module, is an asset the pool knows', () => {
  const ux = makeConfidentialPoolUx({ secp, keccak256: keccak_256, sha256, network: 'mainnet', fetchImpl: async () => { throw new Error('unused'); } });
  const priv = '0x' + '44'.repeat(32), known = proofPoolConfig({}).known, farm = CONFIDENTIAL_DEPLOYMENTS.mainnet.farm;
  const built = [['cETH', ux.buildWrap({ walletPriv: priv, amountWei: 10n ** 15n, ticker: 'cETH' })], ['TAC', ux.buildWrap({ walletPriv: priv, amountWei: 100n * 10n ** 18n, ticker: 'TAC' })],
    ...[...farm.pools, ...farm.standalone].map((p) => [p.pair, ux.buildShareWrap({ walletPriv: priv, poolId: p.poolId, shares: 1000n })])];
  assert.equal(built.length, 2 + farm.pools.length + farm.standalone.length);
  for (const [what, b] of built) assert.ok(known.has(String(b.wrapOp.asset).toLowerCase()), `a ${what} wrap is of a known asset`);
  assert.equal(new Set(built.map(([, b]) => String(b.wrapOp.asset).toLowerCase())).size, built.length, 'each of a different asset');
});

test('asset guard: the lease says what a proof would earn, and a job posted before requests kept its asset is read from its input; no floors at all is no reason to skip it', async () => {
  const other = '0x' + 'ee'.repeat(32), cfg = { known: new Set([TEST_ASSET]), minLand: {}, assetGuard: true };
  const h = harness({ cfg });
  const a = wrapJob(0, null, 0x77n, other), b = wrapJob(1);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'p1' });
  await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'p2' });
  const rec = JSON.parse(h.store.m.get(`pp:job:${a.id}`));
  delete rec.asset; delete rec.value;
  h.store.m.set(`pp:job:${a.id}`, JSON.stringify(rec));
  let l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  assert.deepEqual([l.id, l.points], [a.id, 0], 'the oldest is the unknown one, read from its input: it would earn nothing');
  assert.deepEqual((await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF })).body, { ok: true, points: 0, belowMinimum: true });
  l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  assert.deepEqual([l.id, l.points], [b.id, 20]);
});

test('asset guard: an unknown asset is not waited on with landing on, and Tacit\'s own prover is unchanged', async () => {
  const other = '0x' + 'ee'.repeat(32), cfg = { known: new Set([TEST_ASSET]), minLand: {}, assetGuard: true };
  const chain = fakeChain(), h = harness({ chain, cfg });
  assert.deepEqual((await proveFor(h, wrapJob(0, null, 0x77n, other))).body, { ok: true, points: 0, belowMinimum: true });
  assert.equal(chain.reads, 0, 'no read of the chain for a proof that earns nothing');
  assert.equal(pendKeys(h).length + chkKeys(h).length, 0, 'and nothing waits');
  assert.equal((await proveFor(h, wrapJob(5))).body.pending, true, 'a known asset waits as any other');
  const hs = harness({ cfg });
  const u = wrapJob(0, null, 0x77n, other);
  await hs.pool.request({ type: 'wrap', stdin: u.stdin, expect: u.expect, client: 'page' });
  const l = (await hs.pool.lease({ house: 'gpu', client: 'h' })).body;
  assert.deepEqual((await hs.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(u.expect), proof: PROOF })).body, { ok: true, points: 0 }, 'the house earns nothing either way, and says nothing of an asset');
});

test('asset guard: the stats name it only when it holds, and the environment turns it off', async () => {
  assert.equal('listedAssetsOnly' in (await harness().pool.stats()).body.terms, false, 'off in the pool\'s own numbers');
  assert.equal((await harness({ cfg: { known: new Set([TEST_ASSET]), assetGuard: true } }).pool.stats()).body.terms.listedAssetsOnly, true);
  assert.equal('listedAssetsOnly' in (await harness({ cfg: { known: new Set(), assetGuard: true } }).pool.stats()).body.terms, false, 'nothing known, nothing held to');
  assert.equal(PROOF_POOL.assetGuard, false);
  assert.equal(proofPoolConfig({}).assetGuard, true, 'on from the environment by default');
  for (const off of ['0', 'off', 'OFF', 'false', ' False ']) assert.equal(proofPoolConfig({ POOL_ASSET_GUARD: off }).assetGuard, false, off);
  for (const on of ['1', 'on', 'true', '', undefined, null, 'nonsense']) assert.equal(proofPoolConfig({ POOL_ASSET_GUARD: on }).assetGuard, true, String(on));
});

test('minimum config: floors are named by ticker in whole tokens, or by asset id in the input\'s units, and converted by each asset\'s decimals; a bad entry is dropped; none turns them off', () => {
  const id = (t) => CONFIDENTIAL_DEPLOYMENTS.mainnet.assets.find((a) => a.ticker === t).assetId.toLowerCase();
  const { floors, view } = parseMinLand('cETH=0.01,cUSDT=10,cTAC=10,cBTC=0.0001,cUSD=2.5');
  assert.equal(floors[id('cETH')], 1_000_000n, '0.01 ETH in 8-decimal units');
  assert.equal(floors[id('cUSDT')], 10_000_000n, '10 USDT in 6-decimal units');
  assert.equal(floors[id('cTAC')], 1_000_000_000n);
  assert.equal(floors[id('cBTC')], 10_000n);
  assert.equal(floors[id('cUSD')], 250_000_000n);
  assert.deepEqual(view, { cETH: '0.01', cUSDT: '10', cTAC: '10', cBTC: '0.0001', cUSD: '2.5' });
  const X = '0x' + 'ab'.repeat(32);
  assert.deepEqual(parseMinLand(`${X.toUpperCase().replace('0X', '0x')}=5000`).floors, { [X]: 5000n }, 'by asset id, in the input\'s units');
  assert.deepEqual(parseMinLand(`${X}=1.5,cNOPE=3,cETH=0.123456789,cETH,=4,cUSDT=abc,garbage`).floors, {}, 'a fraction of a unit, an unknown ticker, no amount, no name: all dropped');
  assert.deepEqual(Object.keys(parseMinLand(`cNOPE=3,cETH=1,garbage`).floors), [id('cETH')], 'and the good entries beside them stay');
  for (const none of ['none', 'NONE', 'off', '', '  ', undefined, null]) assert.deepEqual(parseMinLand(none).floors, {}, `${none}`);
  // through the environment
  assert.equal(Object.keys(proofPoolConfig({}).minLand).length, 5, 'the defaults name the five assets of the pool\'s table');
  assert.deepEqual(proofPoolConfig({}).minLandView, parseMinLand(DEFAULT_MIN_LAND).view);
  assert.deepEqual(Object.keys(proofPoolConfig({ POOL_MIN_LAND: 'cETH=1' }).minLand), [id('cETH')]);
  assert.equal(proofPoolConfig({ POOL_MIN_LAND: 'cETH=1' }).minLand[id('cETH')], 100_000_000n);
  assert.deepEqual(proofPoolConfig({ POOL_MIN_LAND: 'none' }).minLand, {});
  assert.equal(Object.keys(proofPoolConfig({ POOL_MIN_LAND: '' }).minLand).length, 5, 'an empty value is the default');
});

// ── landing health: stats say whether the check is looking, so a day with nothing landed can be told from a check that does not run ──

test('landing health: stats count the proofs that waited, the deposits looked for and the proofs with no look left, and say when the check last swept and looked', async () => {
  const chain = fakeChain(), h = harness({ chain });
  const sumDays = (f) => [...h.store.m.entries()].filter(([k]) => k.startsWith('pp:day:')).reduce((s, [, v]) => s + (JSON.parse(v)[f] || 0), 0);
  let s = (await h.pool.stats()).body;
  assert.deepEqual([s.pendedToday, s.lookedToday, s.lapsedLandToday, s.lastLook], [0, 0, 0, null], 'nothing has waited and no look has been made');
  assert.equal(s.lastSweep, h.t, 'but the sweep has run, and says when');
  const a = wrapJob(0), b = wrapJob(1), depA = depOf(a.expect);
  await proveFor(h, a); await proveFor(h, b);
  assert.equal((await h.pool.stats()).body.pendedToday, 2, 'two proofs waited for their deposits');
  chain.down = true;                                                     // the chain does not answer: the check is seen to try, and nothing counts as looked at
  h.t += 111_000; await h.pool.credits(DAY0);
  s = (await h.pool.stats()).body;
  assert.deepEqual([s.lastLook.how, s.lastLook.n, s.lastLook.at, s.lookedToday, s.landedToday], ['failed', 2, h.t, 0, 0]);
  chain.down = false; chain.status[depA] = 1; chain.partial.add(depOf(b.expect));
  await lookNow(h);                                                      // one of the two cannot be read alone
  s = (await h.pool.stats()).body;
  assert.deepEqual([s.lastLook.how, s.lastLook.n, s.lookedToday, s.landedToday], ['partial', 2, 1, 1], 'a look that read some of them says so, and counts those');
  chain.partial.clear();
  for (const age of PROOF_POOL.landChecks.slice(1)) { h.t = T0 + age + 70_000; await lookNow(h); }
  assert.equal(sumDays('looked'), 1 + PROOF_POOL.landChecks.length, 'every look that read the chain counts: one for A, one at each age for B, none for the failed read');
  assert.equal(sumDays('lapsedLand'), 1, 'B has no look left once the last age has passed');
  assert.equal(sumDays('landed'), 1);
  assert.equal(sumDays('pended'), 2);
  s = (await h.pool.stats()).body;
  assert.equal(s.lastLook.how, 'ok');
  assert.equal(typeof s.lastSweep, 'number');
  // with landing off the answers say nothing of it
  const off = (await harness().pool.stats()).body;
  assert.deepEqual(['pendedToday', 'lookedToday', 'lapsedLandToday', 'lastSweep', 'lastLook'].filter((k) => k in off), [], 'no landing, none of these');
});

// ── the work share: a share of a proof's points is paid when it is proved, the rest when its deposit lands ──

const credited = async (h, day = DAY0) => (await h.pool.credits(day)).body;

test('work share: a proof pays its work share at once and the rest when its deposit lands; the tally, the feed, the answer and the stats agree, and nothing is paid twice', async () => {
  const chain = fakeChain(), h = harness({ chain, cfg: { workPct: 25 } });
  const a = wrapJob(0), dep = depOf(a.expect);
  const r = await proveFor(h, a);
  assert.deepEqual(r, { status: 200, body: { ok: true, points: 20, pending: true, paid: 5 } }, 'the answer says the most it earns, that the rest waits, and what is paid now');
  assert.deepEqual((await credited(h)).miners, [{ miner: MINER, proofs: 1, points: 5 }], 'a quarter is in the day\'s tally at once');
  let feed = (await h.pool.recent()).body.proofs;
  assert.deepEqual({ points: feed[0].points, pending: feed[0].pending }, { points: 5, pending: 15 }, 'the feed shows what is paid and what waits');
  assert.deepEqual(await h.pool.minedBy([a.expect.leaf]), { [a.expect.leaf.toLowerCase()]: { miner: MINER, points: 20 } }, 'the note names its prover and what the proof can earn');
  assert.equal(JSON.parse(h.store.m.get(`pp:pend:${dep}`)).work, 5, 'the waiting record says what was paid');
  let st = (await h.pool.stats()).body;
  assert.deepEqual([st.landedToday, st.workToday, st.terms.work], [0, 5, { pct: 25 }], 'the stats count the work and say the terms (no budget set here)');
  chain.status[dep] = 2;
  await lookNow(h, 90_000);
  assert.deepEqual((await credited(h)).miners, [{ miner: MINER, proofs: 1, points: 20 }], 'the landing pays the other three quarters: the whole is what the proof earns');
  feed = (await h.pool.recent()).body.proofs;
  assert.deepEqual({ points: feed[0].points, pending: feed[0].pending }, { points: 20, pending: undefined });
  st = (await h.pool.stats()).body;
  assert.deepEqual([st.landedToday, st.workToday], [1, 5]);
  assert.equal(pendKeys(h).length + chkKeys(h).length, 0);
  await lookNow(h, 600_000);
  assert.deepEqual((await credited(h)).miners, [{ miner: MINER, proofs: 1, points: 20 }], 'and not twice');
});

test('work share: a proof that earned less for being slow is paid its share of that; one whose deposit is there already, or a work share of all of it, waits for nothing', async () => {
  const chain = fakeChain(), h = harness({ chain, cfg: { workPct: 25 } });
  const a = wrapJob(0), b = wrapJob(1), c = wrapJob(2);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'pa' });
  const l = (await h.pool.lease({ miner: MINER, client: 'm1' })).body;
  h.t += 900_000;                                                          // fifteen minutes: half pay, ten points
  const slow = await h.pool.submit({ id: l.id, lease: l.lease, publicValues: pvFor(a.expect), proof: PROOF });
  assert.deepEqual(slow.body, { ok: true, points: 10, pending: true, paid: 3 }, 'a quarter of ten, rounded: three now, seven when it lands');
  chain.status[depOf(b.expect)] = 2;
  assert.deepEqual((await proveFor(h, b, MINER2, 'm2')).body, { ok: true, points: 20 }, 'a deposit that is there pays in full at once');
  assert.deepEqual((await credited(h)).miners.map((m) => [m.miner, m.points]), [[MINER, 3], [MINER2, 20]]);
  const all = harness({ chain: fakeChain(), cfg: { workPct: 100 } });
  assert.deepEqual((await proveFor(all, c)).body, { ok: true, points: 20 }, 'a work share of all of it is paid at the proof as before');
  assert.equal(pendKeys(all).length + chkKeys(all).length, 0, 'and nothing waits');
  assert.equal((await all.pool.stats()).body.landedToday, 0, 'nor counts as landed');
  assert.deepEqual((await credited(all)).miners, [{ miner: MINER, proofs: 1, points: 20 }]);
});

test('work share: a day\'s work shares are bounded by its budget and scaled pro rata when it is read; the landed shares are not scaled', async () => {
  const chain = fakeChain(), h = harness({ chain, cfg: { workPct: 25, workBudget: 8 } });
  const jobs = [wrapJob(0), wrapJob(1), wrapJob(2)], who = [MINER, MINER2, MINER3];
  for (let i = 0; i < 3; i++) await proveFor(h, jobs[i], who[i], `m${i}`);
  let c = await credited(h);
  assert.equal(c.workScale, 0.533, 'fifteen points of work against a budget of eight');
  assert.deepEqual(c.miners.map((m) => m.points), [2, 2, 2], 'each is scaled and rounded down: never more than the budget in all');
  assert.ok(c.miners.reduce((s, m) => s + m.points, 0) <= 8);
  assert.equal((await h.pool.stats()).body.workToday, 15, 'the stats count the work as it was paid, before the scale');
  assert.deepEqual((await h.pool.stats()).body.terms.work, { pct: 25, budget: 8 });
  chain.status[depOf(jobs[0].expect)] = 2;
  await lookNow(h, 90_000);
  c = await credited(h);
  assert.deepEqual(c.miners.map((m) => [m.miner, m.points]), [[MINER, 2 + 15], [MINER2, 2], [MINER3, 2]], 'the three quarters that landed are paid whole on top of the scaled work');
  const under = harness({ chain: fakeChain(), cfg: { workPct: 25, workBudget: 8 } });
  await proveFor(under, wrapJob(3));
  const u = await credited(under);
  assert.equal(u.workScale, undefined, 'a day inside its budget is not scaled');
  assert.deepEqual(u.miners, [{ miner: MINER, proofs: 1, points: 5 }]);
});

test('work share: the day\'s cap on proofs counts a proof once, at its work share, and does not hold back its landing', async () => {
  const chain = fakeChain(), h = harness({ chain, cfg: { workPct: 25, proofsPerMinerDay: 2 } });
  const jobs = [wrapJob(0), wrapJob(1), wrapJob(2)];
  assert.equal((await proveFor(h, jobs[0], MINER, 'a1')).body.paid, 5);
  assert.equal((await proveFor(h, jobs[1], MINER, 'a2')).body.paid, 5);
  assert.deepEqual((await proveFor(h, jobs[2], MINER, 'a3')).body, { ok: true, points: 0 }, 'the third is past the cap: kept, and earns nothing');
  chain.status[depOf(jobs[0].expect)] = 2; chain.status[depOf(jobs[1].expect)] = 1;
  await lookNow(h, 90_000);
  assert.deepEqual((await credited(h)).miners, [{ miner: MINER, proofs: 3, points: 40 }], 'both landings are paid in full: their place under the cap was taken at their work');
});

test('work share: a day that is over stays as it was; the rest is paid on the day the deposit lands', async () => {
  const chain = fakeChain(), h = harness({ chain, cfg: { workPct: 25 } });
  h.t = (DAY0 + 1) * 86_400_000 - 30_000;
  const a = wrapJob(0);
  await proveFor(h, a);
  chain.status[depOf(a.expect)] = 2;
  await lookNow(h, 120_000);
  const [d0, d1] = [await credited(h, DAY0), await credited(h, DAY0 + 1)];
  assert.deepEqual([d0.over, d0.miners], [true, [{ miner: MINER, proofs: 1, points: 5 }]], 'the work stays on the day it was done');
  assert.deepEqual(d1.miners, [{ miner: MINER, proofs: 0, points: 15 }], 'the rest is the day the landing was found');
});

test('back pay: proofs waiting under the pure landing rule are paid their work share once, on the day it runs; their rest still waits for the deposit', async () => {
  const store = kv(), chain = fakeChain();
  const old = harness({ chain, store, cfg: {} });                         // the pure rule: nothing paid for the work
  const a = wrapJob(0), b = wrapJob(1), c = wrapJob(2);
  await proveFor(old, a, MINER, 'm1'); await proveFor(old, b, MINER2, 'm2');
  assert.deepEqual((await credited(old)).miners, [], 'nothing is credited');
  const next = harness({ chain, store, cfg: { workPct: 25, backpay: true } });
  next.t = T0 + 86_400_000 + 3_600_000;                                   // the next day, an hour in
  await proveFor(next, c, MINER3, 'm3');                                  // made under the new rule: paid at the proof, not paid again
  let st = (await next.pool.stats()).body;                                // the first sweep
  assert.deepEqual(st.backpaid && [st.backpaid.proofs, st.backpaid.points], [2, 10], 'two proofs, five points each');
  assert.deepEqual((await credited(next, DAY0 + 1)).miners.map((m) => [m.miner, m.points]), [[MINER, 5], [MINER2, 5], [MINER3, 5]], 'on the day it ran; the proof made under the new rule is not paid twice');
  assert.deepEqual((await credited(next, DAY0)).miners, [], 'the day they were made on is over and untouched');
  assert.equal(JSON.parse(store.m.get(`pp:pend:${depOf(a.expect)}`)).work, 5, 'the waiting record says what was paid');
  const feed = (await next.pool.recent()).body.proofs.find((x) => x.miner === MINER);
  assert.deepEqual({ points: feed.points, pending: feed.pending }, { points: 5, pending: 15 }, 'and so does the feed');
  next.t += 600_000; await next.pool.stats(); await next.pool.credits(DAY0 + 1);
  assert.deepEqual((await credited(next, DAY0 + 1)).miners.map((m) => m.points), [5, 5, 5], 'it is made once');
  chain.status[depOf(a.expect)] = 2;
  await lookNow(next, 600_000);
  assert.deepEqual((await credited(next, DAY0 + 1)).miners.map((m) => [m.miner, m.points]), [[MINER, 20], [MINER2, 5], [MINER3, 5]], 'a deposit that lands pays the rest, on that day');
});

test('back pay: off, it pays nothing, and a waiting proof from before still pays all its points when its deposit lands', async () => {
  const store = kv(), chain = fakeChain();
  const old = harness({ chain, store });
  const a = wrapJob(0);
  await proveFor(old, a);
  const next = harness({ chain, store, cfg: { workPct: 25, backpay: false } });
  next.t = T0 + 600_000;
  await next.pool.stats();
  assert.deepEqual((await credited(next)).miners, [], 'no back pay');
  assert.equal((await next.pool.stats()).body.backpaid, undefined);
  chain.status[depOf(a.expect)] = 2;
  await lookNow(next, 600_000);
  assert.deepEqual((await credited(next)).miners, [{ miner: MINER, proofs: 1, points: 20 }], 'the whole, as the pure rule paid it');
});

test('back pay: a failure part-way pays too little and never twice; it is made again, and the stamped proofs are skipped', async () => {
  const store = kv(), chain = fakeChain();
  const old = harness({ chain, store });
  const jobs = [wrapJob(0), wrapJob(1), wrapJob(2)];
  for (let i = 0; i < 3; i++) await proveFor(old, jobs[i], MINER, `m${i}`);
  const next = harness({ chain, store, cfg: { workPct: 25, backpay: true } });
  next.t = T0 + 600_000;
  const put = store.put; let fail = true;
  store.put = async (k, v, o) => { if (fail && k === 'pp:backpay') { throw new Error('store down'); } return put.call(store, k, v, o); };
  await next.pool.stats();                                                // the batch is paid, the mark that it is done cannot be written
  assert.equal((await credited(next)).miners[0].points, 15);
  fail = false;
  next.t += 60_000; await next.pool.stats();
  assert.equal((await credited(next)).miners[0].points, 15, 'made again: every record was stamped, so none is paid twice');
  const mark = JSON.parse(store.m.get('pp:backpay'));
  assert.deepEqual([mark.proofs, mark.points], [0, 0], 'the second run paid nothing and wrote the mark that it is done');
  assert.equal((await next.pool.stats()).body.backpaid, undefined, 'and the stats say nothing of a back pay that paid nothing');
});

test('work share config: each term is read within its bounds and the defaults are a quarter, a budget and a back pay', () => {
  const d = proofPoolConfig({});
  assert.deepEqual([d.workPct, d.workBudget, d.backpay], [25, 25_000, true]);
  assert.deepEqual([PROOF_POOL.workPct, PROOF_POOL.workBudget, PROOF_POOL.backpay], [25, 25_000, true]);
  assert.equal(proofPoolConfig({ POOL_WORK_PCT: '0' }).workPct, 0, '0 is the pure landing rule');
  assert.equal(proofPoolConfig({ POOL_WORK_PCT: '100' }).workPct, 100, '100 pays all at the proof');
  assert.equal(proofPoolConfig({ POOL_WORK_PCT: '101' }).workPct, 25);
  assert.equal(proofPoolConfig({ POOL_WORK_PCT: 'half' }).workPct, 25);
  assert.equal(proofPoolConfig({ POOL_WORK_BUDGET: '0' }).workBudget, 0, '0 is no bound');
  assert.equal(proofPoolConfig({ POOL_WORK_BUDGET: '40000' }).workBudget, 40_000);
  assert.equal(proofPoolConfig({ POOL_WORK_BUDGET: '-1' }).workBudget, 25_000);
  for (const off of ['off', '0', 'no', 'false', 'OFF']) assert.equal(proofPoolConfig({ POOL_BACKPAY: off }).backpay, false, off);
  assert.equal(proofPoolConfig({ POOL_BACKPAY: 'on' }).backpay, true);
});

test('work share: with no landing rule or no chain, the work share changes nothing: a proof pays all at the proof', async () => {
  const h = harness({ cfg: { workPct: 25 } });                            // no chain
  const a = wrapJob(0);
  assert.deepEqual((await proveFor(h, a)).body, { ok: true, points: 20 });
  assert.deepEqual((await credited(h)).miners, [{ miner: MINER, proofs: 1, points: 20 }]);
  const off = harness({ chain: fakeChain(), cfg: { workPct: 25, landMs: 0 } });
  assert.deepEqual((await proveFor(off, wrapJob(1))).body, { ok: true, points: 20 });
  assert.equal((await off.pool.stats()).body.terms.work, undefined, 'and the stats do not name terms that are not in force');
});

test('work share: a landing does not use up a second place under the day\'s cap: the proofs after it are still paid', async () => {
  const chain = fakeChain(), h = harness({ chain, cfg: { workPct: 25, proofsPerMinerDay: 3 } });
  const jobs = [wrapJob(0), wrapJob(1), wrapJob(2), wrapJob(3)];
  await proveFor(h, jobs[0], MINER, 'a1'); await proveFor(h, jobs[1], MINER, 'a2');
  chain.status[depOf(jobs[0].expect)] = 2;
  await lookNow(h, 90_000);                                               // the first lands: its place was taken at its work, two of three are used
  assert.equal((await proveFor(h, jobs[2], MINER, 'a3')).body.paid, 5, 'the third proof is paid');
  assert.deepEqual((await proveFor(h, jobs[3], MINER, 'a4')).body, { ok: true, points: 0 }, 'the fourth is past the cap of three');
  assert.deepEqual((await credited(h)).miners, [{ miner: MINER, proofs: 4, points: 20 + 5 + 5 }]);
});

test('back pay: once it has been made, a sweep does not scan the looks to come again', async () => {
  const store = kv(), chain = fakeChain();
  const old = harness({ chain, store });
  await proveFor(old, wrapJob(0));
  const next = harness({ chain, store, cfg: { workPct: 25, backpay: true } });
  next.t = T0 + 600_000;
  await next.pool.stats();                                                // the back pay
  assert.ok(store.m.has('pp:backpay'));
  const get = store.get; let chkReads = 0;
  store.get = async (k) => { if (String(k).startsWith('pp:chk:')) chkReads++; return get.call(store, k); };
  next.t += 60_000; await next.pool.stats();
  assert.ok(chkReads < 100, `only the looks that are due are read (${chkReads})`);
});

test('back pay: it is not part of the day\'s work budget, so it neither is scaled nor scales the day\'s own proofs', async () => {
  const store = kv(), chain = fakeChain();
  const old = harness({ chain, store });
  await proveFor(old, wrapJob(0), MINER, 'm1'); await proveFor(old, wrapJob(1), MINER2, 'm2');
  const next = harness({ chain, store, cfg: { workPct: 25, workBudget: 6, backpay: true } });
  next.t = T0 + 600_000;
  const put = store.put, marks = [];
  store.put = async (k, v, o) => { if (k === 'pp:backpay') marks.push(o); return put.call(store, k, v, o); };
  await next.pool.stats();
  assert.deepEqual(marks, [undefined], 'the mark that it was made is written once, with no expiry: it must not lapse and run again');
  let c = await credited(next);
  assert.equal(c.workScale, undefined, 'ten points paid back against a budget of six: not scaled');
  assert.deepEqual(c.miners.map((m) => m.points), [5, 5]);
  assert.equal((await next.pool.stats()).body.workToday, undefined, 'and not counted as the day\'s work');
  await proveFor(next, wrapJob(2), MINER3, 'm3');
  c = await credited(next);
  assert.deepEqual([c.workScale, c.miners.map((m) => m.points)], [undefined, [5, 5, 5]], 'the day\'s own proof is within its budget of six whatever was paid back');
});

// ---- the empty-pool snapshot: a miner's ask while the pool was just seen empty is answered without reading it again (proof-pool.js idleAnswer)
const countingKv = () => {
  const k = kv(), c = { get: 0, put: 0, del: 0, putKeys: [] };
  return { m: k.m, c, reset() { c.get = c.put = c.del = 0; c.putKeys = []; },
    async get(x) { c.get++; return k.get(x); }, async put(x, v, o) { c.put++; c.putKeys.push(x); return k.put(x, v, o); }, async delete(x) { c.del++; return k.delete(x); } };
};
const reads = (s) => s.c.get + s.c.put + s.c.del;

test('idle pool: an ask within a second of one that saw nothing waiting is answered without reading the pool, and the asker is still counted', async () => {
  const store = countingKv();
  const h = harness({ store, cfg: { turnMs: 30_000 } });
  assert.equal((await h.pool.lease({ miner: MINER, client: 'c1' })).status, 204);        // the full ask
  assert.ok(reads(store) > 0);
  store.reset();
  h.t += 400;
  assert.equal((await h.pool.lease({ miner: MINER2, client: 'c2' })).status, 204);
  assert.equal(reads(store), 0, 'no read and no write');
  assert.equal((await h.pool.stats()).body.askers.places, 2, 'both places are asking, as they would be after a full ask');
});

test('idle pool: a job posted since is offered at the very next ask, not after the snapshot ends', async () => {
  const store = countingKv();
  const h = harness({ store });
  await h.pool.lease({ miner: MINER, client: 'c1' });
  h.t += 100;
  const j = wrapJob(41);
  assert.equal((await h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: 'page' })).status, 200);
  const r = await h.pool.lease({ miner: MINER2, client: 'c2' });
  assert.equal(r.status, 200);
  assert.equal(r.body.id, j.id);
  assert.equal((await h.pool.lease({ miner: MINER, client: 'c1' })).status, 204, 'the job is leased: the next ask finds nothing waiting');
});

test('idle pool: a lease taken is seen at once: the same place asking again is told it has one open, not answered as idle', async () => {
  const h = harness({ cfg: { turnMs: 0 } });
  const j = wrapJob(42);
  await h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: 'page' });
  assert.equal((await h.pool.lease({ miner: MINER, client: 'c1' })).status, 200);
  h.t += 50;
  const again = await h.pool.lease({ miner: MINER, client: 'c1' });
  assert.equal(again.status, 429); assert.equal(again.body.code, 'lease_open');
  assert.equal((await h.pool.lease({ miner: MINER2, client: 'c2' })).status, 204);       // nothing else waits; the second ask is the one that sees it
});

test('idle pool: the snapshot ends after idleMs, and idleMs 0 reads the pool at every ask', async () => {
  const a = countingKv(), h = harness({ store: a });
  await h.pool.lease({ miner: MINER, client: 'c1' });
  h.t += 999; a.reset(); await h.pool.lease({ miner: MINER, client: 'c1' });
  assert.equal(reads(a), 0, 'inside the second');
  h.t += 2; a.reset(); await h.pool.lease({ miner: MINER, client: 'c1' });
  assert.ok(reads(a) > 0, 'a second on: the full ask');
  const b = countingKv(), g = harness({ store: b, cfg: { idleMs: 0 } });
  await g.pool.lease({ miner: MINER, client: 'c1' });
  g.t += 10; b.reset(); await g.pool.lease({ miner: MINER, client: 'c1' });
  assert.ok(reads(b) > 0);
});

test('idle pool: a place turned away today is still turned away (a strike, a lapse), and the next day is read afresh', async () => {
  const store = countingKv();
  await store.put(`pp:day:${DAY0}`, JSON.stringify({ clients: { struck: 3 }, lapses: { lapsed: 4, fine: 1 } }));
  const h = harness({ store });
  await h.pool.lease({ miner: MINER, client: 'c1' });                                  // sees the pool empty
  h.t += 100;
  const s = await h.pool.lease({ miner: MINER2, client: 'struck' });
  assert.equal(s.status, 403); assert.equal(s.body.code, 'struck_out');
  const l = await h.pool.lease({ miner: MINER2, client: 'lapsed' });
  assert.equal(l.status, 403); assert.equal(l.body.code, 'lapsed_out');
  store.reset();
  assert.equal((await h.pool.lease({ miner: MINER2, client: 'fine' })).status, 204);
  assert.equal(reads(store), 0, 'a place with a lapse or two is not turned away, and is answered from the snapshot');
  h.t = (DAY0 + 1) * 86_400_000 + 1; await h.pool.lease({ miner: MINER, client: 'c1' });   // the next day, long after the snapshot
  h.t -= 600; store.reset();                                                            // (the clock back inside the new snapshot's day)
  h.t = (DAY0 + 2) * 86_400_000 - 500; await h.pool.lease({ miner: MINER, client: 'c1' }); h.t += 600; store.reset();
  await h.pool.lease({ miner: MINER, client: 'c1' });
  assert.ok(reads(store) > 0, 'across midnight inside a second the full ask runs');
});

test('idle pool: the miner\'s time is still written once a minute, and Tacit\'s own provers are not answered from the snapshot', async () => {
  const store = countingKv(), h = harness({ store, cfg: { idleMs: 1000 } });
  const writes = () => store.c.putKeys.filter((k) => k === 'pp:miner-seen').length;
  for (let i = 0; i < 6; i++) { await h.pool.lease({ miner: MINER, client: 'c1' }); h.t += 9_000; }       // 54 s of asks every 9 s
  assert.equal(writes(), 1, 'written at the first ask, not again inside the minute');
  h.t += 10_000;
  await h.pool.lease({ miner: MINER, client: 'c1' });
  assert.equal(writes(), 2, 'written again after the minute');
  store.reset();
  await h.pool.lease({ miner: MINER2, client: 'c2' });
  assert.equal(reads(store), 0, 'a miner inside the second: from the snapshot');
  await h.pool.lease({ house: 'h1', client: 'house:h1', minAgeMs: 0 });
  assert.ok(reads(store) > 0, 'a house prover reads the pool, as it also takes over stale leases');
});

// ---- the empty-queue snapshot while a job is out on a lease (a proof being made: minutes in which every poll used to read the pool)
test('leased pool: with a job out and nothing waiting, other places\' asks are answered without reading the pool', async () => {
  const store = countingKv(), h = harness({ store, cfg: { turnMs: 30_000 } });
  const j = wrapJob(51);
  await h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: 'page' });
  assert.equal((await h.pool.lease({ miner: MINER, client: 'c1' })).status, 200);
  h.t += 50;
  assert.equal((await h.pool.lease({ miner: MINER2, client: 'c2' })).status, 204);       // the full ask: sees a lease out and nothing waiting
  assert.ok(reads(store) > 0);
  store.reset(); h.t += 400;
  assert.equal((await h.pool.lease({ miner: MINER3, client: 'c3' })).status, 204);
  assert.equal(reads(store), 0, 'no read and no write while the job is being proved');
  assert.equal((await h.pool.stats()).body.askers.places, 2, 'the asker is still counted for its turn (c1 took the lease, so it is not asking)');
});

test('leased pool: the place holding the lease is never answered from the snapshot: it is told its lease is open', async () => {
  const store = countingKv(), h = harness({ store, cfg: { turnMs: 0 } });
  const j = wrapJob(52);
  await h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: 'page' });
  assert.equal((await h.pool.lease({ miner: MINER, client: 'c1' })).status, 200);
  h.t += 20; assert.equal((await h.pool.lease({ miner: MINER2, client: 'c2' })).status, 204);   // snapshot taken, c1 holding
  h.t += 20;
  const again = await h.pool.lease({ miner: MINER, client: 'c1' });
  assert.equal(again.status, 429); assert.equal(again.body.code, 'lease_open');
  store.reset();
  await h.pool.lease({ miner: MINER3, client: 'c1' });                                      // another address behind the same place: the full ask, as ever
  assert.ok(reads(store) > 0, 'a place with a lease out is not answered from the snapshot');
});

test('leased pool: the snapshot ends when the first lease runs out, and the job goes back to the next asker at once', async () => {
  const store = countingKv(), h = harness({ store, cfg: { leaseMs: 800 } });
  const j = wrapJob(53);
  await h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: 'page' });
  assert.equal((await h.pool.lease({ miner: MINER, client: 'c1' })).status, 200);          // lease runs to T+800
  h.t += 100; assert.equal((await h.pool.lease({ miner: MINER2, client: 'c2' })).status, 204);   // snapshot, good for idleMs 1000 but only until T+800
  h.t += 600; store.reset();
  assert.equal((await h.pool.lease({ miner: MINER3, client: 'c3' })).status, 204);
  assert.equal(reads(store), 0, 'still inside the lease: from the snapshot');
  h.t += 120;                                                                               // T+820: the lease is over, the snapshot is not 1000 ms old
  const r = await h.pool.lease({ miner: MINER3, client: 'c3' });
  assert.equal(r.status, 200, 'the lapsed job is offered, not hidden by the snapshot');
  assert.equal(r.body.id, j.id);
});

test('leased pool: a proof handed in ends the lease and the snapshot; a job posted behind the lease is offered at once', async () => {
  const h = harness({ cfg: { turnMs: 0 } });
  const a = wrapJob(54), b = wrapJob(55);
  await h.pool.request({ type: 'wrap', stdin: a.stdin, expect: a.expect, client: 'page' });
  assert.equal((await h.pool.lease({ miner: MINER, client: 'c1' })).status, 200);
  h.t += 20; assert.equal((await h.pool.lease({ miner: MINER2, client: 'c2' })).status, 204);   // snapshot with a lease out
  h.t += 20;
  assert.equal((await h.pool.request({ type: 'wrap', stdin: b.stdin, expect: b.expect, client: 'page' })).status, 200);
  const r = await h.pool.lease({ miner: MINER2, client: 'c2' });
  assert.equal(r.status, 200); assert.equal(r.body.id, b.id);
});

test('leased pool: a place turned away today is still turned away, and the day changing reads afresh, with a lease out', async () => {
  const store = countingKv();
  await store.put(`pp:day:${DAY0}`, JSON.stringify({ clients: { struck: 3 }, lapses: {} }));
  const h = harness({ store });
  const j = wrapJob(56);
  await h.pool.request({ type: 'wrap', stdin: j.stdin, expect: j.expect, client: 'page' });
  assert.equal((await h.pool.lease({ miner: MINER, client: 'c1' })).status, 200);
  h.t += 20; assert.equal((await h.pool.lease({ miner: MINER2, client: 'c2' })).status, 204);
  h.t += 20; const s = await h.pool.lease({ miner: MINER3, client: 'struck' });
  assert.equal(s.status, 403); assert.equal(s.body.code, 'struck_out');
});
