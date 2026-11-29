// The desk's pre-signed KEY-PATH refund (dapp/btcswap-desk.js presigning, dapp/btcswap.js checkRefundAsk) against the simulated
// Bitcoin of tests/btcswap-sim.test.mjs: a holder that goes silent after the desk has locked now leaves the desk a refund that
// binds its outputs (so the proof keeps following that TAC: tests/btcswap-keypath-refund-reflect.test.mjs), timelocked by
// nSequence the way consensus does it. Older holders and older desks run the swap as before.
//   node tests/btcswap-keypath-refund.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import * as S from '../dapp/btcswap.js';
import { hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { world } from './lib/btcswap-world.mjs';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('the holder goes silent once the desk has locked: the desk\'s refund is the pre-signed key-path one, timelocked by nSequence, and a valid note', async () => {
  const w = world();
  await w.start();
  await w.run(async () => (await w.d())?.phase === 'offered');
  const d0 = await w.d();
  assert.ok(d0.preRefund && d0.preRefund.revealHex && d0.preRefund.sec === null, 'the desk locked holding the whole signed refund, its nonce wiped');
  assert.ok((await w.h()).refundSigned.sent, 'the holder sent its half');
  w.holderOnline = false;
  await w.run(async () => (await w.d())?.phase === 'refunded');
  const d = await w.d();
  assert.equal(d.refundedBy, 'key-path');
  assert.equal(d.refund.txid, d.preRefund.txid);
  const tx = w.btc.txs.get(d.refund.txid).esplora;
  const lin = tx.vin.find((i) => i.txid === d.lock.txid && i.vout === d.lock.vout);
  assert.equal(lin.sequence, 144, 'the lock input carries the timelock');
  assert.equal(lin.witness.length, 1, 'one 64-byte signature: a key-path spend');
  assert.ok(S.bindsAllOutputs(lin.witness), 'it binds every output (the guest\'s rule)');
  const h = w.btc.txs.get(d.refund.txid).height, lockH = w.btc.txs.get(d.lock.txid).height;
  assert.ok(h - lockH >= 144, `confirmed no sooner than the timelock allows (${h - lockH} blocks)`);
  assert.ok(await w.noteOf(d.refund.txid, 0), 'the refunded TAC is a valid note');
  assert.ok(tx.vout.some((o, i) => i >= 2 && o.value === 10_000), 'it pays the anchor a child can bump it from');
  w.holderOnline = true;
  await w.run(async () => (await w.h())?.phase === 'refunded');
  assert.ok(!(await w.h()).claim?.sent, 'the holder never claimed');
});

test('the whole swap with the key-path refund signed: the holder claims, and the pre-signed refund is never sent', async () => {
  const w = world();
  await w.start();
  await w.run(async () => (await w.h())?.phase === 'done' && (await w.d())?.phase === 'done');
  const d = await w.d();
  assert.ok(d.preRefund.revealHex);
  assert.ok(!w.btc.txs.has(d.preRefund.txid), 'the refund was never broadcast');
  assert.ok(!w.btc.broadcasts.includes(d.preRefund.txid));
});

test('the coins funding the pre-signed refund\'s commit are its own, apart from the lock\'s', async () => {
  const w = world();
  await w.start();
  await w.run(async () => (await w.d())?.phase === 'offered');
  const d = await w.d();
  const k = (c) => `${c.txid}:${c.vout}`;
  const lockCoins = new Set(d.lockPair.commitInputs.map(k));
  assert.ok(d.preRefund.commitInputs.length > 0 && d.preRefund.commitInputs.every((c) => !lockCoins.has(k(c))));
});

test('an older holder (no key-path offer): the desk asks nothing, and a silent holder leaves the script-path refund as today', async () => {
  const w = world({ holder: { keyPathRefund: false } });
  await w.start();
  await w.run(async () => (await w.d())?.phase === 'offered');
  assert.equal((await w.d()).preRefund, undefined);
  w.holderOnline = false;
  await w.run(async () => (await w.d())?.phase === 'refunded');
  const d = await w.d();
  assert.equal(d.refundedBy, 'script-path');
  const lin = w.btc.txs.get(d.refund.txid).esplora.vin.find((i) => i.txid === d.lock.txid);
  assert.equal(lin.witness.length, 3, 'the refund leaf\'s script path');
  assert.equal(S.bindsAllOutputs(lin.witness), false);
});

test('an older desk (no key-path refund): a new holder\'s offer runs the swap as before', async () => {
  const w = world({ desk: { keyPathRefund: false } });
  await w.start();
  await w.run(async () => (await w.h())?.phase === 'done' && (await w.d())?.phase === 'done');
  assert.equal((await w.d()).preRefund, undefined);
  assert.equal((await w.h()).refundSigned, undefined);
});

test('a holder that never signs the refund: the desk locks nothing and gives up; the holder takes its note back', async () => {
  const w = world({ desk: { presignWaitSecs: 1800 } });
  await w.start();
  await w.run(async () => (await w.d())?.phase === 'presigning');
  w.holderOnline = false;
  await w.run(async () => (await w.d())?.phase === 'aborted');
  const d = await w.d();
  assert.match(d.why, /did not sign the refund/);
  assert.ok(!w.btc.txs.has(d.lockPair.txid), 'the desk\'s lock was never broadcast');
  w.holderOnline = true;
  await w.run(async () => (await w.h())?.phase === 'refunded');
});

test('refund-sign: only the holder\'s key, one half only, and a tampered ask is refused by the holder\'s check', async () => {
  const w = world();
  await w.start();
  let st;
  await w.run(async () => { const d = await w.d(); if (d?.phase !== 'presigning') return false; st = await w.desk.status(d.id); return true; });
  const d = await w.d();
  const ask = st.refundAsk;
  assert.ok(ask, 'the desk\'s status carries the refund it asks to have signed');
  const good = S.checkRefundAsk(ask, { prims: w.hW.prims, holderPub: w.hW.prims.wallet.pub });
  assert.ok(good.ok, good.reasons.join('; '));
  const tampered = JSON.parse(JSON.stringify(ask));
  tampered.revealJson.inputs[1].sequence = 0xfffffffd;
  assert.match(S.checkRefundAsk(tampered, { prims: w.hW.prims, holderPub: w.hW.prims.wallet.pub }).reasons.join(), /timelock/);
  const other = JSON.parse(JSON.stringify(ask)); other.prevouts[1].script = '5120' + '11'.repeat(32);
  assert.match(S.checkRefundAsk(other, { prims: w.hW.prims, holderPub: w.hW.prims.wallet.pub }).reasons.join(), /not the joint lock/);
  const forged = { pubnonce: '02'.repeat(66), psig: '11'.repeat(32), auth: S.signRequest(hexToBytes('22'.repeat(32)), d.id, 'refund-sign', { pubnonce: '02'.repeat(66), psig: '11'.repeat(32) }) };
  assert.equal((await w.desk.handle({ method: 'POST', path: `/swap/${d.id}/refund-sign`, body: forged })).status, 403);
  await w.run(async () => (await w.d())?.preRefund?.revealHex);
  const h = await w.h();
  const again = { pubnonce: h.refundSigned.pub, psig: '33'.repeat(32) };
  const r = await w.desk.handle({ method: 'POST', path: `/swap/${d.id}/refund-sign`, body: { ...again, auth: S.signRequest(w.hW.prims.wallet.priv, d.id, 'refund-sign', again) } });
  assert.equal(r.status, 409, 'a second, different half is refused');
});

test('a pre-signed refund no explorer takes gives way to the script-path refund after the grace blocks, with an alert', async () => {
  const w = world();
  await w.start();
  await w.run(async () => (await w.d())?.phase === 'offered');
  const pre = (await w.d()).preRefund.txid;
  const send = w.dBtc.broadcast;
  w.dBtc.broadcast = async (p) => { if ((p.revealTxid || p.txid) === pre) throw new Error('min relay fee not met'); return send(p); };
  w.holderOnline = false;
  await w.run(async () => (await w.d())?.phase === 'refunded');
  const d = await w.d();
  assert.equal(d.refundedBy, 'script-path');
  assert.match(d.keyPathRefundFailed, /min relay fee/);
  assert.ok(w.alerts.some((a) => /script path/.test(a.msg)));
});

let failed = 0;
for (const [name, fn] of tests) {
  const t0 = Date.now();
  try { await fn(); console.log(`ok - ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); } catch (e) { failed++; console.log(`FAIL - ${name}\n  ${e.stack}`); }
}
console.log(failed ? `${failed} of ${tests.length} failed` : `all ${tests.length} passed`);
process.exit(failed ? 1 : 0);
