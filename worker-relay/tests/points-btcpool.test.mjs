// Points for tETH put in the Bitcoin tETH pool (src/lib/points-btcpool.js): a holder registers their adds, signed by the key that holds each share note; one
// counts only once the pool has taken it, only while the share note stays unspent, and as the tETH that share can take out, never more than went in.
//   node --test tests/points-btcpool.test.mjs      (Node 20: better-sqlite3)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/lib/points-store.js';
import { parseLpSchedule, WAD } from '../src/lib/points-lp.js';
import { createMine } from '../src/lib/points-mine-service.js';
import { createBtcPool, btcPoolReaders, btcPoolText, parsePoolRegistration, poolSignatureHolds, lpAddOf, tethIn, addOutcome, countedTeth, BTCPOOL_TAG, BTCPOOL_MAX } from '../src/lib/points-btcpool.js';
import { TETH_ASSET } from '../src/lib/points-btchold.js';
import * as dapp from '../../dapp/btchold-claim.js';
import { signSchnorr } from '../../dapp/bulletproofs.js';
import { secp, sha256, ripemd160, bytesToHex, hexToBytes } from '../../dapp/vendor/tacit-deps.min.js';

const DAY = 86400, D0 = 20800, T = (day, hour = 0) => day * DAY + hour * 3600;
const tac = (n) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
const A = '0x1111111111111111111111111111111111111111', B = '0x2222222222222222222222222222222222222222';
const KEY = (n) => new Uint8Array(32).fill(n);
const pubOf = (k) => bytesToHex(secp.getPublicKey(k, true));
const p2wpkh = (pub) => '0014' + bytesToHex(ripemd160(sha256(hexToBytes(pub))));
const txid = (n) => n.toString(16).padStart(2, '0').repeat(32);
const POOL = 'aa3eab26215844c32ba27ed51413c48f881b4c605a233a5ccd169517bf33eb79';
const TAC_ASSET = '0xf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';

function signed(key, address, deposits) {
  const sig = signSchnorr(sha256(new TextEncoder().encode(btcPoolText({ address, deposits }))), key);
  return { address, pubkey: pubOf(key), sig: bytesToHex(sig), deposits };
}

// an add's envelope as the first input's witness carries it: the opcode, variant, the two assets, the two amounts and the shares declared
function addWitness({ assetA = TETH_ASSET, assetB = TAC_ASSET, deltaA, deltaB = 1000n, shares }) {
  const p = new Uint8Array(130);
  p[0] = 0x2d; p[1] = 0;
  p.set(hexToBytes(assetA.slice(2)), 2); p.set(hexToBytes(assetB.slice(2)), 34);
  [[66, deltaA], [74, deltaB], [82, shares]].forEach(([at, v]) => { for (let i = 0; i < 8; i++) p[at + i] = Number((BigInt(v) >> BigInt(8 * i)) & 0xffn); });
  return ['00'.repeat(64), bytesToHex(Uint8Array.of(32, ...new Uint8Array(32), 0xac, 0x00, 0x63, 5, ...new TextEncoder().encode('TACIT'), 1, 1, 0x4c, p.length, ...p, 0x68)), 'c0'];
}

// the service on a temp store, with what it reads: add transactions, share-note spends, the pool's records and the pool itself
function world({ endSec = T(D0 + 60), limits } = {}) {
  const clock = { t: T(D0, 1) }, dir = mkdtempSync(join(tmpdir(), 'btcpool-'));
  const chain = { txs: new Map(), spends: new Map(), ops: new Map(), down: false, pool: { asset_a: TETH_ASSET.slice(2), asset_b: TAC_ASSET.slice(2), reserve_a: '1000000', reserve_b: '5000000', lp_total_shares: '2000000' } };
  // an add of `deltaA` tETH minting `shares`, to `key`; taken by the pool at block 900 unless `op` says otherwise
  const add = (n, key, { deltaA = 1_000_000n, shares = 2_000_000n, op, status = { confirmed: true, block_height: 900, block_time: T(D0, 1) }, ...rest } = {}) => {
    const id = txid(n);
    chain.txs.set(id, { vin: [{ witness: addWitness({ deltaA, shares, ...rest }) }], vout: [{ scriptpubkey: p2wpkh(pubOf(key)) }], status });
    chain.ops.set(id, op ?? { accepted: true, op: 'lp_add', pool_id: POOL, outputs: [{ vout: 0, amount: String(shares) }], since_height: 800, scanned_height: 1000 });
    return id;
  };
  const spend = (id, atSec, confirmed = true) => chain.spends.set(id, { spent: true, status: confirmed ? { confirmed: true, block_time: atSec } : { confirmed: false } });
  const readers = {
    getTx: async (id) => { const t = chain.txs.get(id); if (chain.down || !t) throw new Error('404'); return t; },
    outspend: async (id) => { if (chain.down) throw new Error('down'); return chain.spends.get(id) || { spent: false }; },
    opAccepted: async (id) => { if (chain.down) throw new Error('down'); return chain.ops.get(id) || { accepted: false, since_height: 800, scanned_height: 1000 }; },
    pool: async () => { if (chain.down || chain.noPool) throw new Error('down'); return chain.pool; },
  };
  const store = openStore(join(dir, 'points.db'));
  const service = createBtcPool({ store, readers, poolId: POOL, endSec, nowSec: () => clock.t, limits });
  const said = [];
  const campaign = createMine({
    store, fetchJson: async (u) => service.tally(Number(new URL(u).searchParams.get('day'))), budgetFor: () => 1111n * WAD, graceSecs: 1800, nowSec: () => clock.t, log: (...x) => said.push(x.join(' ')),
    fundingInputs: async () => ({ heldWei: 100_000n * WAD, claimedWei: 0n, nextDay: D0 + 1 }),
    cfg: { schedule: parseLpSchedule(`${D0}:daily=40,cap=0.015`), feedUrl: 'btcpool://tally', pocketWei: 1000n * WAD, endSec, campaign: { name: 'tethbtcpool', prefix: 'tbl:', table: 'tbl', label: 'pool' } },
  });
  const credits = () => store.listAdjustments().filter((a) => a.id.startsWith('tbl:')).map((a) => ({ id: a.id, address: a.address, wei: BigInt(a.wei) }));
  return { clock, chain, add, spend, store, service, campaign, credits, said, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('the signed text and its limit are the dapp\'s own', () => {
  const claim = { address: '0xAbCdef0123456789abcdef0123456789ABCDEF01', deposits: ['AB'.repeat(32), '0x' + 'cd'.repeat(32)] };
  assert.equal(btcPoolText(claim), dapp.btcPoolText(claim));
  assert.equal(BTCPOOL_TAG, dapp.BTCPOOL_TAG);
  assert.equal(BTCPOOL_MAX, dapp.BTCPOOL_MAX);
});

test('a registration names the key it is signed by, the address that earns and each add once', () => {
  const reg = parsePoolRegistration(signed(KEY(1), A, [txid(1), txid(2)]));
  assert.ok(poolSignatureHolds(reg));
  assert.equal(poolSignatureHolds({ ...reg, address: B }), false, 'the address is signed');
  assert.equal(poolSignatureHolds({ ...reg, deposits: [txid(1)] }), false, 'and the list');
  assert.throws(() => parsePoolRegistration(signed(KEY(1), A, [])), /1 to 20/);
  assert.throws(() => parsePoolRegistration(signed(KEY(1), A, [txid(1), txid(1)])), /twice/);
  assert.throws(() => parsePoolRegistration({ ...signed(KEY(1), A, [txid(1)]), deposits: ['zz'] }), /transaction id/);
});

// A mainnet add (4ca2473d…, block 978479, taken by the pool for 8358216 shares), its envelope as it sits in the first input's witness.
const REAL = readFileSync(new URL('./fixtures/btc-lp-add-4ca2473d.witness.hex', import.meta.url), 'utf8').trim();
test('an add is read from its transaction: the assets, what went in and the shares declared', () => {
  const a = lpAddOf({ vin: [{ witness: ['00', REAL, 'c0'] }] });
  assert.equal(a.assetA, TETH_ASSET);
  assert.equal(a.assetB, TAC_ASSET);
  assert.deepEqual([a.deltaA, a.deltaB, a.shares], [200_000n, 353_030_791n, 8_358_216n]);
  assert.equal(tethIn(a), 200_000n);
  assert.equal(tethIn({ ...a, assetA: TAC_ASSET, assetB: TETH_ASSET }), 353_030_791n, 'whichever side tETH is');
  assert.equal(tethIn({ ...a, assetA: TAC_ASSET }), null);
  assert.equal(lpAddOf({ vin: [{ witness: ['00', '00', 'c0'] }] }), null);
  assert.equal(lpAddOf({ vin: [] }), null);
});

test('the pool\'s records decide an add: taken, waiting, or never', () => {
  const add = { shares: 500n }, confirmed = { status: { confirmed: true, block_height: 900 } }, op = (x) => ({ accepted: false, since_height: 800, scanned_height: 1000, ...x });
  const taken = op({ accepted: true, op: 'lp_add', pool_id: POOL, outputs: [{ vout: 0, amount: '600' }] });
  assert.deepEqual(addOutcome(taken, confirmed, add, POOL), { shares: 600n }, 'what the pool paid');
  assert.deepEqual(addOutcome({ ...taken, outputs: null }, confirmed, add, POOL), { shares: 500n }, 'a record without outputs paid what was declared');
  assert.deepEqual(addOutcome({ ...taken, pool_id: 'ff'.repeat(32) }, confirmed, add, POOL), { why: 'other-pool' });
  assert.deepEqual(addOutcome({ ...taken, op: 'pool_init' }, confirmed, add, POOL), { why: 'other-pool' });
  assert.deepEqual(addOutcome(op({ refund: { outputs: [] } }), confirmed, add, POOL), { why: 'refunded' });
  assert.deepEqual(addOutcome(op({}), { status: { confirmed: false } }, add, POOL), { waiting: true });
  assert.deepEqual(addOutcome(op({ scanned_height: 899 }), confirmed, add, POOL), { waiting: true });
  assert.deepEqual(addOutcome(op({}), confirmed, add, POOL), { why: 'not-taken' });
  assert.deepEqual(addOutcome(op({ since_height: 901 }), confirmed, add, POOL), { why: 'too-old' });
  assert.throws(() => addOutcome({}, confirmed, add, POOL), /could not be read/);
});

test('a share counts as the tETH it can take out, never more than went in', () => {
  const pool = { asset_a: TETH_ASSET.slice(2), asset_b: TAC_ASSET.slice(2), reserve_a: '3000', reserve_b: '9000', lp_total_shares: '1000' };
  assert.equal(countedTeth({ shares: '100', put: '500' }, pool), 300n);
  assert.equal(countedTeth({ shares: '100', put: '250' }, pool), 250n, 'a pool whose tETH side grew does not count more than was put in');
  assert.equal(countedTeth({ shares: '100', put: '500' }, { ...pool, asset_a: TAC_ASSET.slice(2), asset_b: TETH_ASSET.slice(2) }), 500n);
  assert.throws(() => countedTeth({ shares: '1', put: '1' }, { ...pool, lp_total_shares: '0' }), /pool/);
});

test('register: only your own adds the pool took and whose share is still in; the same again keeps its day', async () => {
  const w = world();
  const mine = w.add(1, KEY(1)), theirs = w.add(2, KEY(2)), gone = w.add(3, KEY(1)), other = w.add(4, KEY(1), { op: { accepted: true, op: 'lp_add', pool_id: 'ff'.repeat(32), since_height: 800, scanned_height: 1000 } });
  const noTeth = w.add(5, KEY(1), { assetA: TAC_ASSET }), plain = txid(6);
  w.chain.txs.set(plain, { vin: [{ witness: ['00', '00', 'c0'] }], vout: [{ scriptpubkey: p2wpkh(pubOf(KEY(1))) }], status: { confirmed: true, block_height: 900 } });
  w.spend(gone, T(D0, 0));
  assert.equal((await w.service.register({ ...signed(KEY(1), A, [mine]), sig: '0'.repeat(128) })).status, 403);
  const r = await w.service.register(signed(KEY(1), A, [mine, theirs, gone, other, noTeth, plain]));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.accepted, [{ txid: mine, fromDay: D0 + 1 }]);
  assert.deepEqual(r.body.rejected, [{ txid: theirs, why: 'not-yours' }, { txid: gone, why: 'taken-out' }, { txid: other, why: 'other-pool' }, { txid: noTeth, why: 'not-teth' }, { txid: plain, why: 'not-an-add' }]);
  w.clock.t = T(D0 + 3);
  assert.deepEqual((await w.service.register(signed(KEY(1), A, [mine]))).body.accepted, [{ txid: mine, fromDay: D0 + 1 }]);
  assert.deepEqual(w.service.view({ address: A }), { unit: '100000', pool: POOL, deposits: 1, holders: 1, totalUnits: 10, units: 10, pending: 0, pendingUnits: 0 });
  w.done();
});

test('an add the pool has not decided waits, counts nothing, and joins once taken; a refunded one is dropped', async () => {
  const w = world();
  const waiting = w.add(1, KEY(1), { status: { confirmed: false }, op: { accepted: false, since_height: 800, scanned_height: 1000 } });
  const refunded = w.add(2, KEY(1), { status: { confirmed: false }, op: { accepted: false, since_height: 800, scanned_height: 1000 } });
  const r = await w.service.register(signed(KEY(1), A, [waiting, refunded]));
  assert.deepEqual(r.body.accepted, [{ txid: waiting, fromDay: D0 + 1, pending: true }, { txid: refunded, fromDay: D0 + 1, pending: true }]);
  assert.deepEqual(w.service.view({ address: A }), { unit: '100000', pool: POOL, deposits: 0, holders: 0, totalUnits: 0, units: 0, pending: 2, pendingUnits: 20 });
  w.chain.txs.get(waiting).status = { confirmed: true, block_height: 950, block_time: T(D0 + 2, 3) };
  w.chain.ops.set(waiting, { accepted: true, op: 'lp_add', pool_id: POOL, outputs: [{ vout: 0, amount: '1500000' }], since_height: 800, scanned_height: 1000 });
  w.chain.txs.get(refunded).status = { confirmed: true, block_height: 950, block_time: T(D0, 3) };
  w.chain.ops.set(refunded, { accepted: false, refund: { outputs: [] }, since_height: 800, scanned_height: 1000 });
  assert.deepEqual(await w.service.verifyPending(), { verified: 1, dropped: 1 });
  assert.deepEqual((await w.service.register(signed(KEY(1), A, [waiting]))).body.accepted, [{ txid: waiting, fromDay: D0 + 3 }], 'from the day after it confirmed');
  w.done();
});

test('a waiting add still undecided after a week is dropped', async () => {
  const w = world();
  const id = w.add(1, KEY(1), { status: { confirmed: false }, op: { accepted: false, since_height: 800, scanned_height: 1000 } });
  await w.service.register(signed(KEY(1), A, [id]));
  w.clock.t = T(D0 + 7, 0);
  assert.deepEqual(await w.service.verifyPending(), { verified: 0, dropped: 0 });
  w.chain.down = true;
  w.clock.t = T(D0 + 8, 2);
  assert.deepEqual(await w.service.verifyPending(), { verified: 0, dropped: 1 });
  w.done();
});

test('a day is paid on what each share could take out, only while it stayed in, from the campaign\'s own pocket', async () => {
  const w = world();
  // the pool: 0.01 tETH for 2,000,000 shares. A put 0.01 tETH for all of them; B put 0.005 for half
  const a = w.add(1, KEY(1), { deltaA: 1_000_000n, shares: 2_000_000n }), b = w.add(2, KEY(2), { deltaA: 500_000n, shares: 1_000_000n });
  await w.service.register(signed(KEY(1), A, [a]));
  await w.service.register(signed(KEY(2), B, [b]));
  await w.campaign.cycle();                                  // on the day it starts, as the running service does
  w.clock.t = T(D0 + 2, 2);                                  // day D0+1 is over
  await w.campaign.cycle();
  assert.deepEqual(w.credits().map((c) => [c.address, c.wei]), [[A, tac(10 * 0.015)], [B, tac(5 * 0.015)]]);
  // day D0+2: A takes its share out during the day, B's pool share has lost half its tETH side to swaps
  w.spend(a, T(D0 + 2, 5));
  w.chain.pool = { ...w.chain.pool, reserve_a: '500000' };
  w.clock.t = T(D0 + 3, 2);
  await w.campaign.cycle();
  assert.deepEqual(w.credits().slice(2).map((c) => [c.address, c.wei]), [[B, tac(2 * 0.015)]], 'A left before the day ended; B counts 0.0025 of its 0.005');
  w.done();
});

test('an add off the pool\'s ratio counts only what its share can take out, not what it put in', async () => {
  const w = world();
  // someone who already holds the pool "puts in" 1 tETH against almost no TAC: the pool takes it all and mints next to nothing for it
  const id = w.add(1, KEY(1), { deltaA: 100_000_000n, shares: 400n });
  await w.service.register(signed(KEY(1), A, [id]));
  w.chain.pool = { ...w.chain.pool, reserve_a: '101000000', lp_total_shares: '2000400' };
  const t = await w.service.tally(D0 + 1);
  assert.deepEqual(t.miners, [], 'its 400 shares can take out about 0.0002 tETH: nothing to count');
  w.done();
});

test('a day waits while the pool\'s record is being checked, and is paid once it reads whole again', async () => {
  const w = world();
  const id = w.add(1, KEY(1));
  await w.service.register(signed(KEY(1), A, [id]));
  await w.campaign.cycle();
  w.chain.pool = { ...w.chain.pool, follow_agrees: false };
  w.clock.t = T(D0 + 2, 2);
  await w.campaign.cycle();
  assert.deepEqual(w.credits(), []);
  w.chain.pool = { ...w.chain.pool, follow_agrees: true };
  await w.campaign.cycle();
  assert.equal(w.credits().length, 1);
  w.done();
});

test('a day waits while the pool cannot be read, and a share spent after the day still counts', async () => {
  const w = world();
  const id = w.add(1, KEY(1));
  await w.service.register(signed(KEY(1), A, [id]));
  await w.campaign.cycle();
  w.spend(id, T(D0 + 2, 1));
  w.chain.noPool = true;
  w.clock.t = T(D0 + 2, 2);
  await w.campaign.cycle();
  assert.deepEqual(w.credits(), []);
  w.chain.noPool = false;
  await w.campaign.cycle();
  assert.deepEqual(w.credits().map((c) => c.wei), [tac(10 * 0.015)]);
  w.done();
});

test('waiting adds are capped per address, a client past its rate is told to wait, and an ended campaign takes nothing', async () => {
  const w = world({ limits: { pendingPerAddress: 1, perClient: 2 }, endSec: T(D0 + 5) });
  const pend = (n) => w.add(n, KEY(1), { status: { confirmed: false }, op: { accepted: false, since_height: 800, scanned_height: 1000 } });
  const r = await w.service.register(signed(KEY(1), A, [pend(1), pend(2)]), { client: 'c' });
  assert.deepEqual(r.body.rejected, [{ txid: txid(2), why: 'full' }]);
  await w.service.register(signed(KEY(1), A, [txid(1)]), { client: 'c' });
  assert.equal((await w.service.register(signed(KEY(1), A, [txid(1)]), { client: 'c' })).status, 429);
  w.clock.t = T(D0 + 5);
  assert.equal((await w.service.register(signed(KEY(1), A, [txid(1)]))).status, 409);
  w.done();
});

test('the reads: the pool\'s records and state from tacit-api, transactions and spends as the held-tETH campaign reads them', async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    if (url.includes('/amm/pool/')) return new Response(JSON.stringify({ pool: { lp_total_shares: '5' } }));
    return new Response(JSON.stringify({ ok: url }));
  };
  const r = btcPoolReaders({ api: 'https://api.example/', poolId: '0x' + POOL, fetchImpl });
  assert.deepEqual(await r.pool(), { lp_total_shares: '5' });
  await r.opAccepted(txid(1));
  await r.outspend(txid(1), 0);
  assert.deepEqual(asked, [`https://api.example/amm/pool/${POOL}?network=mainnet`, `https://api.example/amm/op-accepted?txid=${txid(1)}&network=mainnet`, `https://api.example/chain/tx/${txid(1)}/outspend/0?network=mainnet`]);
});
