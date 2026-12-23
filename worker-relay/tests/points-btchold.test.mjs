// Points for tETH held on Bitcoin (src/lib/points-btchold.js, points-btchold-service.js): a holder registers notes, signed by their key, with their openings; a
// note counts only while the reflection holds it live as tETH with that opening and only for whole days it stays unspent; a day's tally is paid by the feed
// campaign (points-mine-service.js) from the campaign's own pocket, pro rata under the cap.
//   node --test tests/points-btchold.test.mjs      (Node 20: better-sqlite3)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/lib/points-store.js';
import { parseLpSchedule, WAD } from '../src/lib/points-lp.js';
import { createMine } from '../src/lib/points-mine-service.js';
import { createBtcHold, btcHoldReaders, backPayCfg } from '../src/lib/points-btchold-service.js';
import { TETH_ASSET, UNIT, boundNullifier, boundTarget, chainBinding, outpointKey, commitmentHash, parseRegistration, signatureHolds, noteRefusal, lockedByKey, heldThroughDay, unitsOf, commitPoint, verifyBip340, btcHoldText as serverText, BTCHOLD_MAX_NOTES as serverMax } from '../src/lib/points-btchold.js';
import { btcHoldText, BTCHOLD_MAX_NOTES } from '../../dapp/btchold-claim.js';
import { signSchnorr, verifySchnorr, pedersenCommit } from '../../dapp/bulletproofs.js';
import { secp, sha256, ripemd160, bytesToHex, hexToBytes, keccak_256 } from '../../dapp/vendor/tacit-deps.min.js';
import { makeConfidentialPool } from '../../dapp/confidential-pool.js';
import { getConfidentialDeployment } from '../../dapp/confidential-deployments.js';

const DAY = 86400, D0 = 20800, T = (day, hour = 0) => day * DAY + hour * 3600;
const tac = (n) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
const A = '0x1111111111111111111111111111111111111111', B = '0x2222222222222222222222222222222222222222';
const KEY = (n) => new Uint8Array(32).fill(n);
const pubOf = (k) => bytesToHex(secp.getPublicKey(k, true));
const p2wpkh = (pub) => '0014' + bytesToHex(ripemd160(sha256(hexToBytes(pub))));
const p2tr = (pub) => '5120' + pub.slice(2);
const txid = (n) => n.toString(16).padStart(2, '0').repeat(32);

// a note: outpoint, amount (8 decimals), blinding; and its live triple as the reflection holds it
const note = (n, amount, blindingN = n + 1) => ({ txid: txid(n), vout: 0, amount: BigInt(amount), blinding: blindingN.toString(16).padStart(64, '0') });
const triple = (nt, asset = TETH_ASSET, authKey = '0x' + '00'.repeat(32), bound = 0) => [outpointKey(nt.txid, nt.vout), commitmentHash(nt.amount, nt.blinding), asset, authKey, bound];

function signed(key, address, notes) {
  const sig = signSchnorr(sha256(new TextEncoder().encode(btcHoldText({ address, notes }))), key);
  return { address, pubkey: pubOf(key), sig: bytesToHex(sig), notes: notes.map((x) => ({ txid: x.txid, vout: x.vout, amount: String(x.amount), blinding: x.blinding })) };
}

const BINDING = '0x' + '5a'.repeat(32), OTHER = '0x' + '6b'.repeat(32);
// the envelope of a bound transfer to `binding`, as the first input's witness carries it (tests/fastbridge-bound-wire.test.mjs reads a real one with the same reader)
const boundWitness = (binding) => {
  const payload = Uint8Array.of(0x39, ...hexToBytes(binding.slice(2)), ...new Uint8Array(40));
  return ['00'.repeat(64), bytesToHex(Uint8Array.of(32, ...new Uint8Array(32), 0xac, 0x00, 0x63, 5, ...new TextEncoder().encode('TACIT'), 1, 1, payload.length, ...payload, 0x68)), 'c0'];
};

// the service on a temp store, with a chain it reads: the reflection's live set, transactions (output scripts) and spends
function world({ endSec = T(D0 + 60), limits, binding = BINDING } = {}) {
  const clock = { t: T(D0, 1) }, dir = mkdtempSync(join(tmpdir(), 'btchold-'));
  const chain = { live: Object.assign(new Map(), { height: 900 }), txs: new Map(), spends: new Map(), down: false, reads: 0, taken: new Set() };
  const hold = (nt, script, asset) => { chain.live.set(outpointKey(nt.txid, nt.vout), triple(nt, asset)); chain.txs.set(nt.txid, { vout: [{ scriptpubkey: script }] }); };
  const spend = (nt, atSec, confirmed = true) => chain.spends.set(`${nt.txid}:${nt.vout}`, { spent: true, status: confirmed ? { confirmed: true, block_time: atSec } : { confirmed: false } });
  const readers = {
    liveSet: async () => { if (chain.down) throw new Error('down'); return chain.live; },
    getTx: async (id) => { chain.reads++; const hook = chain.during; if (hook) { chain.during = null; await hook(); } const t = chain.txs.get(id); if (!t) throw new Error('404'); return t; },
    outspend: async (id, v) => { if (chain.down) throw new Error('down'); return chain.spends.get(`${id}:${v}`) || { spent: false }; },
    laneSpent: async (nu) => { if (chain.down) throw new Error('down'); return chain.taken.has(nu); },
  };
  // a note's transaction, mined in `block` (the proof is through block 900) or still unconfirmed; and the proof reaching it
  const mined = (nt, script, block, at = T(D0, 1)) => chain.txs.set(nt.txid, { vout: [{ scriptpubkey: script }], status: block ? { confirmed: true, block_height: block, block_time: at } : { confirmed: false } });
  const prove = (nt, { amount = nt.amount, authKey, bound = 0, asset } = {}) => chain.live.set(outpointKey(nt.txid, nt.vout), triple({ ...nt, amount }, asset, authKey, bound));
  const store = openStore(join(dir, 'points.db'));
  const service = createBtcHold({ store, readers, binding, endSec, nowSec: () => clock.t, limits });
  const said = [];
  const campaign = createMine({
    store, fetchJson: async (u) => service.tally(Number(new URL(u).searchParams.get('day'))), budgetFor: () => 1111n * WAD, graceSecs: 1800, nowSec: () => clock.t, log: (...x) => said.push(x.join(' ')),
    fundingInputs: async () => ({ heldWei: 100_000n * WAD, claimedWei: 0n, nextDay: D0 + 1 }),
    cfg: { schedule: parseLpSchedule(`${D0}:daily=10,cap=0.005`), feedUrl: 'btchold://tally', pocketWei: 3000n * WAD, endSec, campaign: { name: 'tethbtc', prefix: 'tb:', table: 'tb', label: 'tETH on Bitcoin' } },
  });
  const credits = () => store.listAdjustments().filter((a) => a.id.startsWith('tb:')).map((a) => ({ id: a.id, address: a.address, wei: BigInt(a.wei) }));
  // back pay for the days before the campaign's first earning day (D0+1), joined by `day`, as points-indexer.js sets it up
  const backPay = (schedule) => createMine({
    store, fetchJson: async (u) => service.backTally(Number(new URL(u).searchParams.get('day')), D0 + 1), budgetFor: () => 1111n * WAD, graceSecs: 1800, nowSec: () => clock.t,
    log: (...x) => said.push(x.join(' ')), fundingInputs: async () => ({ heldWei: 100_000n * WAD, claimedWei: 0n, nextDay: D0 + 1 }), cfg: backPayCfg(parseLpSchedule(schedule)[0]),
  });
  const born = (nt, atSec) => { chain.txs.get(nt.txid).status = { confirmed: true, block_time: atSec }; };
  const backCredits = () => store.listAdjustments().filter((a) => a.id.startsWith('tbr:')).map((a) => ({ id: a.id, address: a.address, wei: BigInt(a.wei) }));
  return { clock, chain, hold, spend, born, mined, prove, store, service, campaign, backPay, backCredits, credits, said, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('the reflection\'s names for a note are the pool\'s own, and the asset is the pool\'s tETH', () => {
  const cp = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
  const id = 'ab'.repeat(31) + 'cd', rev = id.match(/../g).reverse().join('');
  assert.equal(outpointKey(id, 3), cp.outpointKey('0x' + rev, 3));
  const C = pedersenCommit(12345n, 77n).toAffine(), w = (v) => '0x' + v.toString(16).padStart(64, '0');
  assert.equal(commitmentHash(12345n, (77).toString(16).padStart(64, '0')), cp.commitmentHash(w(C.x), w(C.y)));
  const teth = getConfidentialDeployment('mainnet').assets.find((a) => a.ticker === 'cETH');
  assert.equal(TETH_ASSET, teth.bitcoinLink.toLowerCase());
  assert.equal(UNIT, 100_000n, '0.001 tETH at 8 decimals');
});

test('the service\'s own copy of the signed text, the commitment and the signature check agree with the dapp\'s', () => {
  const claim = { address: '0xAbCdef0123456789abcdef0123456789ABCDEF01', notes: [{ txid: 'AB'.repeat(32), vout: 1, amount: '280000', blinding: '0x' + '0f'.repeat(32) }, { txid: 'cd'.repeat(32), vout: 0, amount: 5n, blinding: '01'.repeat(32) }] };
  assert.equal(serverText(claim), btcHoldText(claim));
  assert.equal(serverMax, BTCHOLD_MAX_NOTES);
  for (const [a, r] of [[1n, 0n], [0n, 5n], [280_000n, 0x1234567890abcdefn], [(1n << 64n) - 1n, 7n]]) {
    assert.equal(commitPoint(a, r).toHex(true), pedersenCommit(a, r).toHex(true), `commit(${a}, ${r})`);
  }
  for (let i = 1; i <= 8; i++) {
    const k = KEY(20 + i), msg = sha256(new TextEncoder().encode('m' + i)), sig = signSchnorr(msg, k), x = secp.getPublicKey(k, true).slice(1);
    assert.ok(verifyBip340(sig, msg, x) && verifySchnorr(sig, msg, x), `signature ${i}`);
    const bad = sig.slice(); bad[40] ^= 1;
    assert.equal(verifyBip340(bad, msg, x), false);
    assert.equal(verifyBip340(sig, sha256(new TextEncoder().encode('other')), x), false);
  }
});

test('a registration is well formed and signed by the key it names, over the address and every opening', () => {
  const n = note(1, 250_000), good = signed(KEY(7), A, [n]);
  const reg = parseRegistration(good);
  assert.equal(reg.notes[0].outpoint, `${n.txid}:0`);
  assert.ok(signatureHolds(reg));
  assert.ok(!signatureHolds({ ...reg, address: B }), 'the address is signed');
  assert.ok(!signatureHolds({ ...reg, notes: [{ ...reg.notes[0], amount: 999_999n }] }), 'the amount is signed');
  assert.ok(!signatureHolds({ ...reg, pubkey: pubOf(KEY(8)) }), 'by that key');
  for (const [bad, why] of [[{ ...good, address: 'me' }, /address/], [{ ...good, pubkey: '04ab' }, /pubkey/], [{ ...good, sig: 'ab' }, /sig/],
    [{ ...good, notes: [] }, /1 to/], [{ ...good, notes: Array.from({ length: 21 }, (_, i) => ({ ...good.notes[0], vout: i })) }, /1 to/],
    [{ ...good, notes: [good.notes[0], good.notes[0]] }, /twice/], [{ ...good, notes: [{ ...good.notes[0], amount: '-1' }] }, /amount/],
    [{ ...good, notes: [{ ...good.notes[0], blinding: 'zz' }] }, /blinding/], [null, /registration/]]) assert.throws(() => parseRegistration(bad), why);
});

test('a note counts only if the proof holds it live as tETH with that opening, and only for the key that locks it', () => {
  const n = note(2, 500_000), live = new Map([[outpointKey(n.txid, 0), triple(n)]]);
  assert.equal(noteRefusal(n, live), null);
  assert.equal(noteRefusal({ ...n, amount: 600_000n }, live), 'wrong-opening', 'an inflated amount does not open the commitment');
  assert.equal(noteRefusal({ ...n, vout: 1 }, live), 'not-proven');
  assert.equal(noteRefusal(n, new Map([[outpointKey(n.txid, 0), triple(n, '0x' + 'f0'.repeat(32))]])), 'not-teth');
  const at = (t) => new Map([[outpointKey(n.txid, 0), t]]), key = '0x' + 'ab'.repeat(32), zero = '0x' + '00'.repeat(32);
  assert.equal(noteRefusal(n, at(triple(n, TETH_ASSET, key, 1))), 'can-leave', 'bound with an owner key: the pool can take it with no Bitcoin spend');
  assert.equal(noteRefusal(n, at(triple(n, TETH_ASSET, zero, 1))), null, 'bound with no key (what a transfer makes): only a Bitcoin spend moves it');
  assert.equal(noteRefusal(n, at(triple(n, TETH_ASSET, key, 0))), null, 'unbound (what a bridge mints): not spendable in the pool');
  const pub = pubOf(KEY(9));
  assert.ok(lockedByKey(p2wpkh(pub), pub), 'the P2WPKH address');
  assert.ok(lockedByKey(p2tr(pub), pub), 'the untweaked Taproot output a bridged mint pays');
  assert.ok(!lockedByKey(p2wpkh(pubOf(KEY(10))), pub), 'another key\'s');
});

test('a note is held through a day unless it was spent before the day ended; an unconfirmed spend counts as spent', () => {
  const end = (D0 + 1) * DAY;
  assert.ok(heldThroughDay({ spent: false }, D0));
  assert.ok(heldThroughDay({ spent: true, status: { confirmed: true, block_time: end } }, D0));
  assert.ok(!heldThroughDay({ spent: true, status: { confirmed: true, block_time: end - 1 } }, D0));
  assert.ok(!heldThroughDay({ spent: true, status: { confirmed: false } }, D0));
  assert.throws(() => heldThroughDay(null, D0));
  assert.equal(unitsOf(280_000n), 2);
  assert.equal(unitsOf(99_999n), 0);
});

test('register: the proven, owned notes are kept from the next day; the same note again keeps its day; a new address starts over', async () => {
  const w = world();
  try {
    const k = KEY(11), pub = pubOf(k);
    const addr = note(3, 150_000), tr = note(4, 200_000), theirs = note(5, 300_000), unproven = note(6, 100_000);
    w.hold(addr, p2wpkh(pub)); w.hold(tr, p2tr(pub)); w.hold(theirs, p2wpkh(pubOf(KEY(12)))); w.mined(unproven, p2wpkh(pub), 800);
    const r = await w.service.register(signed(k, A, [addr, tr, theirs, unproven]));
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.accepted, [{ outpoint: `${addr.txid}:0`, fromDay: D0 + 1 }, { outpoint: `${tr.txid}:0`, fromDay: D0 + 1 }]);
    assert.deepEqual(r.body.rejected, [{ outpoint: `${theirs.txid}:0`, why: 'not-yours' }, { outpoint: `${unproven.txid}:0`, why: 'not-proven' }]);
    w.clock.t = T(D0 + 3, 5);
    assert.deepEqual((await w.service.register(signed(k, A, [addr]))).body.accepted, [{ outpoint: `${addr.txid}:0`, fromDay: D0 + 1 }], 'a page registers on every visit: the day stays');
    assert.deepEqual((await w.service.register(signed(k, B, [addr]))).body.accepted, [{ outpoint: `${addr.txid}:0`, fromDay: D0 + 4 }], 'a new address earns from the next day');
    assert.equal((await w.service.register({ ...signed(k, A, [addr]), sig: '00'.repeat(64) })).status, 403);
    assert.equal((await w.service.register({ nonsense: 1 })).status, 400);
    assert.deepEqual(w.service.view({ address: B }), { unit: '100000', notes: 2, holders: 2, totalUnits: 3, units: 1, pending: 0, pendingUnits: 0 });
  } finally { w.done(); }
});

test('a day is paid pro rata under the cap, to those who held through it, from the campaign\'s own pocket', async () => {
  const w = world();
  try {
    const ka = KEY(13), kb = KEY(14);
    const a1 = note(7, 150_000), a2 = note(8, 150_000), b1 = note(9, 400_000), late = note(10, 900_000);
    w.hold(a1, p2wpkh(pubOf(ka))); w.hold(a2, p2tr(pubOf(ka))); w.hold(b1, p2wpkh(pubOf(kb))); w.hold(late, p2wpkh(pubOf(kb)));
    await w.service.register(signed(ka, A, [a1, a2]));
    await w.service.register(signed(kb, B, [b1]));
    await w.campaign.cycle();                                   // switched on: day D0 has no one registered before it began
    w.clock.t = T(D0 + 1, 2);
    await w.service.register(signed(kb, B, [late]));            // registered during D0+1: earns from D0+2
    w.clock.t = T(D0 + 2) + 1800;
    await w.campaign.cycle();
    // D0+1: A holds 0.003 tETH (3 points), B 0.004 (4 points); the cap 0.005 TAC a point binds (10 TAC a day covers 2,000)
    assert.deepEqual(w.credits().filter((c) => c.id.includes(`:day:${D0 + 1}:`)), [
      { id: `tb:day:${D0 + 1}:${A}`, address: A, wei: tac(0.015) }, { id: `tb:day:${D0 + 1}:${B}`, address: B, wei: tac(0.02) }]);
    // A moves a1 during D0+2: it counts for no one that day; B's late note now counts
    w.spend(a1, T(D0 + 2, 10));
    w.clock.t = T(D0 + 3) + 1800;
    await w.campaign.cycle();
    assert.deepEqual(w.credits().filter((c) => c.id.includes(`:day:${D0 + 2}:`)).map((c) => [c.address, c.wei]), [[A, tac(0.005)], [B, tac(0.065)]]);
    // a read that fails holds the day; it is paid once the chain can be read
    w.chain.down = true;
    w.clock.t = T(D0 + 4) + 1800;
    await w.campaign.cycle();
    assert.equal(w.credits().filter((c) => c.id.includes(`:day:${D0 + 3}:`)).length, 0);
    assert.ok(w.said.some((x) => x.startsWith('tETH on Bitcoin credits wait')), w.said.join(' | '));
    w.chain.down = false;
    await w.campaign.cycle();
    assert.equal(w.credits().filter((c) => c.id.includes(`:day:${D0 + 3}:`)).length, 2);
    // spent after the day ended still counted for it
    w.spend(b1, T(D0 + 5, 1));
    w.clock.t = T(D0 + 5) + 7200;
    await w.campaign.cycle();
    assert.equal(w.credits().find((c) => c.id === `tb:day:${D0 + 4}:${B}`).wei, tac(0.065), 'b1 was spent an hour after the day ended: held through it');
    const kept = w.campaign.dayRecord(D0 + 1);
    assert.deepEqual(kept.record.tally.map((x) => [x.miner, x.points, x.proofs]), [[A, 3, 2], [B, 4, 1]]);
  } finally { w.done(); }
});

test('a note the pool retired while its output stays unspent earns nothing; one spent after the day still counts, retired or not', async () => {
  const w = world();
  try {
    const k = KEY(16), gone = note(12, 200_000), late = note(13, 300_000);
    w.hold(gone, p2wpkh(pubOf(k))); w.hold(late, p2wpkh(pubOf(k)));
    await w.service.register(signed(k, A, [gone, late]));
    w.chain.live.delete(outpointKey(gone.txid, 0));
    w.chain.live.delete(outpointKey(late.txid, 0)); w.spend(late, T(D0 + 2, 1));
    w.clock.t = T(D0 + 2) + 1800;
    assert.deepEqual((await w.service.tally(D0 + 1)).miners, [{ miner: A, proofs: 1, points: 3 }]);
  } finally { w.done(); }
});

test('back pay: the whole days a note was held before the campaign began, for those who joined by the day and still hold, paid once', async () => {
  const w = world();
  try {
    const ka = KEY(17), kb = KEY(18), kc = KEY(19), C = '0x3333333333333333333333333333333333333333';
    // A: one note held since 10 days before the first earning day, one that arrived on the last day before it (no whole day)
    const old = note(20, 150_000), fresh = note(21, 900_000);
    // B: one note held since D0-2 but moved on D0+3, one since D0-1 and kept
    const moved = note(22, 400_000), kept = note(23, 300_000);
    const lateJoin = note(24, 500_000);                           // C: held for ages, joins after the join-by day
    for (const [n, k, at] of [[old, ka, T(D0 - 10, 9)], [fresh, ka, T(D0, 9)], [moved, kb, T(D0 - 2, 9)], [kept, kb, T(D0 - 1, 9)], [lateJoin, kc, T(D0 - 99, 9)]]) { w.hold(n, p2tr(pubOf(k))); w.born(n, at); }
    const pay = w.backPay(`${D0 + 5}:daily=500,cap=0.005`);
    await w.service.register(signed(ka, A, [old, fresh]));
    await w.service.register(signed(kb, B, [moved]));
    await pay.cycle();
    w.spend(moved, T(D0 + 3, 12));
    w.clock.t = T(D0 + 5, 23);
    await w.service.register(signed(kb, B, [kept]));              // on the join-by day itself
    await pay.cycle();
    assert.equal(w.backCredits().length, 0, 'nothing before the day is over');
    w.clock.t = T(D0 + 6, 1);
    await w.service.register(signed(kc, C, [lateJoin]));
    w.clock.t = T(D0 + 6) + 1800;
    await pay.cycle();
    // A: 0.0015 tETH for 10 days = 15 points; B: 0.003 for 1 day = 3 points; the cap pays 0.005 TAC a point
    assert.deepEqual(w.backCredits(), [{ id: `tbr:day:${D0 + 5}:${A}`, address: A, wei: tac(0.075) }, { id: `tbr:day:${D0 + 5}:${B}`, address: B, wei: tac(0.015) }]);
    assert.deepEqual(pay.dayRecord(D0 + 5).record.tally.map((x) => [x.miner, x.points]), [[A, 15], [B, 3]]);
    assert.equal(pay.view({ address: A }).account.creditedWei, String(tac(0.075)));
    assert.equal(w.credits().length, 0, 'the daily credits are a separate set');
    w.clock.t = T(D0 + 9);
    await pay.cycle();
    assert.equal(w.backCredits().length, 2, 'once');
  } finally { w.done(); }
});

test('back pay: a budget too small for everyone at the cap is shared pro rata, and a note whose age cannot be read holds it rather than paying a guess', async () => {
  const w = world();
  try {
    const ka = KEY(25), kb = KEY(26), a = note(30, 1_000_000), b = note(31, 3_000_000);
    w.hold(a, p2tr(pubOf(ka))); w.hold(b, p2wpkh(pubOf(kb))); w.born(a, T(D0 - 4, 5));
    const pay = w.backPay(`${D0 + 2}:daily=0.4,cap=0.005`);
    await w.service.register(signed(ka, A, [a]));
    await w.service.register(signed(kb, B, [b]));
    await pay.cycle();
    w.clock.t = T(D0 + 3) + 1800;
    await pay.cycle();
    assert.equal(w.backCredits().length, 0, 'b has no confirmation time yet');
    assert.ok(w.said.some((x) => x.startsWith('tETH on Bitcoin back pay credits wait')), w.said.join(' | '));
    w.born(b, T(D0 - 4, 5));
    w.clock.t = T(D0 + 20);                                       // weeks later it is still tried
    await pay.cycle();
    // a: 10 points x 4 days = 40; b: 30 x 4 = 120. At the cap that is 0.8 TAC: 0.4 is shared 1 to 3
    assert.deepEqual(w.backCredits().map((c) => c.wei), [tac(0.1), tac(0.3)]);
  } finally { w.done(); }
});

test('a note the proof has not reached waits, counts for nothing meanwhile, and joins when the proof holds it as registered', async () => {
  const w = world();
  try {
    const k = KEY(41), n = note(40, 300_000), fresh = note(41, 200_000);
    w.mined(n, p2tr(pubOf(k)), 950); w.mined(fresh, p2wpkh(pubOf(k)), 0);          // above the proof, and still unconfirmed
    const r = await w.service.register(signed(k, A, [n, fresh]));
    assert.deepEqual(r.body.accepted, [{ outpoint: `${n.txid}:0`, fromDay: D0 + 1, pending: true }, { outpoint: `${fresh.txid}:0`, fromDay: D0 + 1, pending: true }]);
    assert.deepEqual(w.service.view({ address: A }), { unit: '100000', notes: 0, holders: 0, totalUnits: 0, units: 0, pending: 2, pendingUnits: 5 });
    const reads = w.chain.reads;
    assert.equal((await w.service.register(signed(k, A, [n]))).body.accepted[0].pending, true);
    assert.equal(w.chain.reads, reads, 'registered again just so: nothing read');
    w.clock.t = T(D0 + 2) + 1800;
    assert.deepEqual((await w.service.tally(D0 + 1)).miners, [], 'not proven by the day\'s tally: it earns nothing that day');
    w.mined(fresh, p2wpkh(pubOf(k)), 951); w.prove(n); w.prove(fresh);
    assert.deepEqual(await w.service.verifyPending(), { verified: 2, dropped: 0 });
    assert.deepEqual(w.service.view({ address: A }), { unit: '100000', notes: 2, holders: 1, totalUnits: 5, units: 5, pending: 0, pendingUnits: 0 });
    assert.deepEqual((await w.service.tally(D0 + 1)).miners, [{ miner: A, proofs: 2, points: 5 }]);
    assert.deepEqual((await w.service.register(signed(k, A, [n]))).body.accepted, [{ outpoint: `${n.txid}:0`, fromDay: D0 + 1 }], 'proven now: the day stays');
  } finally { w.done(); }
});

test('a note that confirmed after it was registered earns no earlier than the day after it confirmed', async () => {
  const w = world();
  try {
    const k = KEY(42), n = note(42, 100_000);
    w.mined(n, p2tr(pubOf(k)), 0);
    await w.service.register(signed(k, A, [n]));
    w.mined(n, p2tr(pubOf(k)), 960, T(D0 + 2, 15)); w.prove(n);
    w.clock.t = T(D0 + 3) + 1800;
    assert.deepEqual((await w.service.tally(D0 + 2)).miners, [], 'it confirmed during D0+2');
    w.clock.t = T(D0 + 4) + 1800;
    assert.deepEqual((await w.service.tally(D0 + 3)).miners, [{ miner: A, proofs: 1, points: 1 }]);
  } finally { w.done(); }
});

test('a waiting note the proof holds otherwise, or that can leave, or that was spent first, never counts', async () => {
  const w = world();
  try {
    const k = KEY(43), x = '0x' + 'ab'.repeat(32);
    const inflated = note(43, 900_000_000), leaves = note(44, 100_000), spentFirst = note(45, 100_000), silent = note(46, 100_000);
    for (const n of [inflated, leaves, spentFirst, silent]) w.mined(n, p2wpkh(pubOf(k)), 950);
    await w.service.register(signed(k, A, [inflated, leaves, spentFirst, silent]));
    assert.equal(w.service.view({ address: A }).pending, 4);
    w.prove(inflated, { amount: 100_000n });                    // the proof holds a smaller amount than was claimed
    w.prove(leaves, { authKey: x, bound: 1 });
    w.spend(spentFirst, T(D0 + 2, 1));                          // moved before the proof ever held it
    assert.deepEqual(await w.service.verifyPending(), { verified: 0, dropped: 2 });
    w.clock.t = T(D0 + 2) + 1800;
    assert.deepEqual((await w.service.tally(D0 + 1)).miners, [], 'spent after the day ended, but never proven: nothing');
    w.clock.t = T(D0 + 7, 13);
    assert.deepEqual(await w.service.verifyPending(), { verified: 0, dropped: 2 }, 'after a week the rest go too');
    assert.equal(w.service.view({ address: A }).pending, 0);
  } finally { w.done(); }
});

test('only a note the proof has yet to reach may wait: not one it passed, one spent, another key\'s, or when it cannot say how far it is', async () => {
  const w = world();
  try {
    const k = KEY(47), passed = note(47, 100_000), gone = note(48, 100_000), theirs = note(49, 100_000), later = note(50, 100_000);
    w.mined(passed, p2wpkh(pubOf(k)), 900); w.mined(gone, p2wpkh(pubOf(k)), 950); w.mined(theirs, p2wpkh(pubOf(KEY(48))), 950); w.mined(later, p2wpkh(pubOf(k)), 950);
    w.spend(gone, T(D0, 1));
    const r = await w.service.register(signed(k, A, [passed, gone, theirs]));
    assert.deepEqual(r.body.accepted, []);
    assert.deepEqual(r.body.rejected.map((x) => x.why), ['not-proven', 'not-proven', 'not-yours']);
    delete w.chain.live.height;
    assert.deepEqual((await w.service.register(signed(k, A, [later]))).body.rejected, [{ outpoint: `${later.txid}:0`, why: 'not-proven' }]);
  } finally { w.done(); }
});

test('waiting notes are capped per address and in all, and their chain reads are limited', async () => {
  const w = world({ limits: { pendingPerAddress: 2, maxPending: 3, maxChecks: 8 } });
  try {
    const k = KEY(51), ns = [51, 52, 53, 54].map((i) => note(i, 100_000));
    for (const n of ns) w.mined(n, p2wpkh(pubOf(k)), 950);
    const r = await w.service.register(signed(k, A, ns.slice(0, 3)));
    assert.deepEqual([r.body.accepted.length, r.body.rejected.map((x) => x.why)], [2, ['full']]);
    const r2 = await w.service.register(signed(k, B, ns.slice(2)));
    assert.deepEqual([r2.body.accepted.length, r2.body.rejected.map((x) => x.why)], [1, ['full']], 'three waiting in all');
    await w.service.register(signed(k, B, [ns[3]])); await w.service.register(signed(k, B, [ns[3]])); await w.service.register(signed(k, B, [ns[3]]));
    assert.deepEqual((await w.service.register(signed(k, B, [ns[3]]))).body.rejected, [{ outpoint: `${ns[3].txid}:0`, why: 'unread' }], 'past the reads allowed: asked again later');
  } finally { w.done(); }
});

test('a note claimed anew while it is being checked is not counted on the check of the old claim', async () => {
  const w = world();
  try {
    const k = KEY(61), n = note(61, 100_000);
    w.mined(n, p2wpkh(pubOf(k)), 950);
    await w.service.register(signed(k, A, [n]));
    w.prove(n);
    // while the check reads the note's confirmation, a larger claim for the same output arrives, from a reading of the proof that lacks it
    w.chain.during = async () => {
      const t = w.chain.live.get(outpointKey(n.txid, 0));
      w.chain.live.delete(outpointKey(n.txid, 0));
      assert.equal((await w.service.register(signed(k, A, [{ ...n, amount: 900_000_000n }]))).body.accepted[0].pending, true);
      w.chain.live.set(outpointKey(n.txid, 0), t);
    };
    assert.deepEqual(await w.service.verifyPending(), { verified: 0, dropped: 0 });
    assert.equal(w.service.view({ address: A }).units, 0);
    assert.deepEqual(await w.service.verifyPending(), { verified: 0, dropped: 1 }, 'its own check: the proof holds another amount');
  } finally { w.done(); }
});

test('the pool\'s own names for a bound note: the nullifier its fast lane records, and its binding', () => {
  const cp = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
  const pool = '0x000000000Ed1eabD231Be41d93b719056F7febFC', authKey = '0x' + 'ab'.repeat(32);
  const cb = chainBinding(1, pool);
  assert.equal(cb, '0x' + bytesToHex(keccak_256(hexToBytes((1n).toString(16).padStart(64, '0') + pool.slice(2).toLowerCase()))), 'chainBindingHex');
  const amount = 123_456n, blinding = '0f'.repeat(32);
  const { cx, cy } = cp.commitXY(amount, '0x' + blinding);
  assert.equal(boundNullifier({ amount, blinding, authKey, binding: cb }), cp.nullifier(cp.btcNoteLeafBound(TETH_ASSET, cx, cy, authKey, cb)));
  assert.equal(boundTarget({ vin: [{ witness: boundWitness(cb) }] }), cb);
  assert.equal(boundTarget({ vin: [{ witness: ['aa'] }] }), null);
  assert.equal(boundTarget({}), null);
});

test('a bound note made ready to come back fast counts while the pool has not taken it, and never once it has', async () => {
  const w = world();
  try {
    const k = KEY(71), pub = pubOf(k), x = '0x' + pub.slice(2), key = (n) => triple(n, TETH_ASSET, x, 1);
    const ready = note(70, 300_000), elsewhere = note(71, 200_000), gone = note(72, 500_000), waiting = note(73, 100_000);
    for (const n of [ready, gone, waiting]) { w.mined(n, p2tr(pub), 950); w.chain.txs.get(n.txid).vin = [{ witness: boundWitness(BINDING) }]; }
    w.mined(elsewhere, p2tr(pub), 950); w.chain.txs.get(elsewhere.txid).vin = [{ witness: boundWitness(OTHER) }];
    for (const n of [ready, elsewhere, gone]) w.chain.live.set(outpointKey(n.txid, 0), key(n));
    const nu = (n) => boundNullifier({ amount: n.amount, blinding: n.blinding, authKey: x, binding: BINDING });
    w.chain.taken.add(nu(gone));
    const r = await w.service.register(signed(k, A, [ready, elsewhere, gone, waiting]));
    assert.deepEqual(r.body.accepted.map((a) => [a.outpoint.slice(0, 4), !!a.pending]), [[ready.txid.slice(0, 4), false], [waiting.txid.slice(0, 4), true]]);
    assert.deepEqual(r.body.rejected, [{ outpoint: `${elsewhere.txid}:0`, why: 'can-leave' }, { outpoint: `${gone.txid}:0`, why: 'can-leave' }]);
    w.chain.live.set(outpointKey(waiting.txid, 0), key(waiting));
    assert.deepEqual(await w.service.verifyPending(), { verified: 1, dropped: 0 });
    w.clock.t = T(D0 + 2) + 1800;
    assert.deepEqual((await w.service.tally(D0 + 1)).miners, [{ miner: A, proofs: 2, points: 4 }]);
    w.chain.taken.add(nu(ready));                                  // moved to Ethereum by the fast lane: its Bitcoin output stays unspent
    assert.deepEqual((await w.service.tally(D0 + 1)).miners, [{ miner: A, proofs: 1, points: 1 }]);
    w.chain.down = true;
    await assert.rejects(w.service.tally(D0 + 1), 'what the pool records cannot be read: the day waits');
  } finally { w.done(); }
});

test('with no binding known no bound note counts, and one whose record cannot be read is asked again', async () => {
  const w = world({ binding: null });
  try {
    const k = KEY(72), pub = pubOf(k), n = note(74, 100_000);
    w.mined(n, p2tr(pub), 800); w.chain.txs.get(n.txid).vin = [{ witness: boundWitness(BINDING) }];
    w.chain.live.set(outpointKey(n.txid, 0), triple(n, TETH_ASSET, '0x' + pub.slice(2), 1));
    assert.deepEqual((await w.service.register(signed(k, A, [n]))).body.rejected, [{ outpoint: `${n.txid}:0`, why: 'can-leave' }]);
    const v = createBtcHold({ store: w.store, readers: { liveSet: async () => w.chain.live, getTx: async () => w.chain.txs.get(n.txid), outspend: async () => ({ spent: false }), laneSpent: async () => { throw new Error('rpc'); } }, binding: BINDING, nowSec: () => w.clock.t });
    assert.deepEqual((await v.register(signed(k, A, [n]))).body.rejected, [{ outpoint: `${n.txid}:0`, why: 'unread' }]);
  } finally { w.done(); }
});

test('the pool is asked at storage slot 70 for a spent nullifier', async () => {
  const asked = [];
  const r = btcHoldReaders({ api: 'https://api.example', client: { getStorageAt: async (q) => { asked.push(q); return '0x' + '00'.repeat(31) + '01'; } }, pool: '0xpool' });
  assert.equal(await r.laneSpent('0x' + '11'.repeat(32)), true);
  assert.equal(asked[0].slot, '0x' + bytesToHex(keccak_256(hexToBytes('11'.repeat(32) + (70n).toString(16).padStart(64, '0')))));
  await assert.rejects(btcHoldReaders({ api: 'https://api.example' }).laneSpent('0x' + '11'.repeat(32)));
});

test('a padding output that holds nothing is refused on its own: the rest of the list registers', async () => {
  const w = world();
  try {
    const k = KEY(75), held = note(75, 200_000), empty = note(76, 0);
    w.hold(held, p2wpkh(pubOf(k))); w.hold(empty, p2wpkh(pubOf(k)));
    const r = await w.service.register(signed(k, A, [empty, held]));
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.accepted.map((a) => a.outpoint), r.body.rejected], [[`${held.txid}:0`], [{ outpoint: `${empty.txid}:0`, why: 'empty' }]]);
  } finally { w.done(); }
});

test('a table from before notes could wait keeps its rows counting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'btchold-old-'));
  try {
    const store = openStore(join(dir, 'points.db'));
    store.db.exec(`CREATE TABLE btchold_notes (outpoint TEXT PRIMARY KEY, txid TEXT NOT NULL, vout INTEGER NOT NULL, address TEXT NOT NULL, amount TEXT NOT NULL,
      from_day INTEGER NOT NULL, registered_at INTEGER NOT NULL, spent_time INTEGER)`);
    store.db.prepare('INSERT INTO btchold_notes VALUES (?, ?, 0, ?, ?, ?, ?, NULL)').run(`${txid(60)}:0`, txid(60), A, '250000', D0, T(D0 - 1, 5));
    const service = createBtcHold({ store, readers: {}, nowSec: () => T(D0, 1) });
    assert.deepEqual(service.view({ address: A }), { unit: '100000', notes: 1, holders: 1, totalUnits: 2, units: 2, pending: 0, pendingUnits: 0 });
    createBtcHold({ store, readers: {}, nowSec: () => T(D0, 1) });          // started again: nothing to change
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a client past its rate is told to wait, and a campaign that has ended takes nothing', async () => {
  const w = world({ limits: { perClient: 2, windowSecs: 600 } });
  try {
    const k = KEY(15), n = note(11, 100_000);
    w.hold(n, p2wpkh(pubOf(k)));
    for (let i = 0; i < 2; i++) assert.equal((await w.service.register(signed(k, A, [n]), { client: 'x' })).status, 200);
    assert.equal((await w.service.register(signed(k, A, [n]), { client: 'x' })).status, 429);
    assert.equal((await w.service.register(signed(k, A, [n]), { client: 'y' })).status, 200);
    w.clock.t = T(D0 + 60);
    assert.equal((await w.service.register(signed(k, A, [n]), { client: 'z' })).status, 409);
  } finally { w.done(); }
});

test('the reads: the live set from tacit-api (kept a minute), transactions and spends from its proxy, then the mirror', async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    if (url.startsWith('https://api.example/reflection/live')) return new Response(JSON.stringify({ height: 978_000, liveTriples: [['0xAB', '0x1', TETH_ASSET, '0x0', 0]] }));
    if (url.startsWith('https://api.example/chain/')) return new Response('no', { status: 503 });
    return new Response(JSON.stringify({ spent: false }));
  };
  const r = btcHoldReaders({ api: 'https://api.example/', fetchImpl, mirrors: ['https://mirror.example/api'] });
  assert.ok((await r.liveSet()).has('0xab'));
  assert.equal((await r.liveSet()).height, 978_000, 'how far the proof is');
  await r.liveSet();
  assert.equal(asked.filter((u) => u.includes('/reflection/live')).length, 1);
  assert.deepEqual(await r.outspend('cd'.repeat(32), 1), { spent: false });
  assert.deepEqual(asked.slice(-2), [`https://api.example/chain/tx/${'cd'.repeat(32)}/outspend/1?network=mainnet`, `https://mirror.example/api/tx/${'cd'.repeat(32)}/outspend/1`]);
});
