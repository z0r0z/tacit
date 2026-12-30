// The stuck TAC loop's settings and how it judges a note: config validation, verdict classes, the bridge preflight as the source of verdicts, the holdings model.
// Fakes only: no network, no keys, nothing sent.   node --test tests/fastbridge-lp-stuck-config.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { classOfVerdict, holdingsOver, stuckLoopConfig } from '../fastbridge-lp/lib/stuck-loop.mjs';
import { verdictFromCheck } from '../fastbridge-lp/lib/stuck-live.mjs';
import { T, cfg, live, pub, storage, prims } from './_stuck-fixtures.mjs';
import { makeStuckLive } from '../fastbridge-lp/lib/stuck-live.mjs';

const on = (extra) => ({ stuckLoop: { mode: 'on', floorUnit: 100, maxBuyUnit: 110, bookBase: 'https://book.invalid', ...extra } });

test('unset or blank FB_LP_STUCK_LOOP is off; anything but off, dry or on refuses startup', () => {
  assert.doesNotThrow(() => stuckLoopConfig({}, { FB_LP_STUCK_LOOP: '' }));
  assert.equal(stuckLoopConfig({}, { FB_LP_STUCK_LOOP: '  ' }).mode, 'off');
  assert.equal(stuckLoopConfig({}, {}).mode, 'off');
  for (const bad of ['yes', 'invalid']) assert.throws(() => stuckLoopConfig({}, { FB_LP_STUCK_LOOP: bad }), /off, dry, or on/);
});

test('enabled, the floor and the buy ceiling must each be set explicitly: the ceiling never falls back to the floor', () => {
  assert.throws(() => stuckLoopConfig({ stuckLoop: { mode: 'on' } }, {}), /floorUnit/);
  assert.throws(() => stuckLoopConfig(on({ maxBuyUnit: undefined }), {}), /maxBuyUnit is required/);
  for (const bad of [0, -1, 'abc', '', NaN, Infinity, null, {}]) assert.throws(() => stuckLoopConfig(on({ maxBuyUnit: bad }), {}), /maxBuyUnit/, String(bad));
  for (const bad of [0, 'x', Infinity]) assert.throws(() => stuckLoopConfig(on({ floorUnit: bad }), {}), /floorUnit/, String(bad));
  const c = stuckLoopConfig(on({ maxBuyUnit: '120.5' }), {});
  assert.equal(c.maxBuyUnit, 120.5); assert.equal(c.floorUnit, 100);
  assert.equal(stuckLoopConfig({ stuckLoop: { floorUnit: 100 } }, {}).maxBuyUnit, 0, 'off reads no prices');
});

test('the sale timeout and the fee retry are bounded whole seconds, with defaults', () => {
  const c = stuckLoopConfig(on({}), {});
  assert.equal(c.saleTimeoutSecs, 86400); assert.equal(c.feeRetrySecs, 1800);
  assert.throws(() => stuckLoopConfig(on({ saleTimeoutSecs: 5 }), {}), /saleTimeoutSecs/);
  assert.throws(() => stuckLoopConfig(on({ feeRetrySecs: 1.5 }), {}), /feeRetrySecs/);
  assert.throws(() => stuckLoopConfig(on({ maxPerTickTac: 300, maxPerDayTac: 200 }), {}), /maxPerTickTac/);
  assert.throws(() => stuckLoopConfig(on({ bookBase: 'http://plain.invalid' }), {}), /https/);
});

test('a verdict maps to one class; no verdict is never a long history, whatever its message', () => {
  assert.equal(classOfVerdict({ cls: 'bridgeable' }), 'clean');
  assert.equal(classOfVerdict({ cls: 'too long' }), 'long');
  assert.equal(classOfVerdict({ cls: 'other', through: 'shielded' }), 'pool-exit');
  assert.equal(classOfVerdict({ cls: 'other', why: 'opcode 0x6d' }), 'pool-exit');
  assert.equal(classOfVerdict({ cls: 'other' }), 'other-unprovable');
  assert.equal(classOfVerdict({ cls: 'unknown', why: 'network' }), 'unread');
  assert.equal(classOfVerdict({ cls: 'unknown', why: 'rate limit exceeded' }), 'unread');
  assert.equal(classOfVerdict({ cls: 'unread', why: 'too long' }), 'unread');
  assert.equal(classOfVerdict({ why: 'timeout reading the trace' }), 'unread', 'a read that failed, with no class, is no verdict');
  assert.equal(classOfVerdict({}), 'unread');
});

test('the bridge preflight is the verdict: only its history refusals make a note stuck', () => {
  const pf = (...steps) => ({ ok: false, pf: { steps } });
  assert.equal(verdictFromCheck({ ok: true, pf: { path: 'reflected', steps: [] } }).cls, 'bridgeable');
  assert.equal(classOfVerdict(verdictFromCheck(pf({ name: 'cap', ok: true }, { name: 'trace', ok: false, detail: 'over 256 hop(s) to the etch (max 256)', tooLong: true }))), 'long');
  assert.equal(classOfVerdict(verdictFromCheck(pf({ name: 'trace', ok: false, unprovable: true, through: 'shielded' }))), 'pool-exit');
  assert.equal(classOfVerdict(verdictFromCheck(pf({ name: 'trace', ok: false, unprovable: true, through: 'pool' }))), 'other-unprovable');
  for (const name of ['source-lookup', 'source-ownership', 'reflection', 'not-tracked', 'old-leaf', 'bound', 'fee-estimate', 'mara-rates']) {
    assert.equal(classOfVerdict(verdictFromCheck(pf({ name, ok: false, detail: 'provenance exceeded maxDepth (256)' }))), 'unread', `${name}: a refusal that is not about the note's history is no verdict`);
  }
  assert.equal(classOfVerdict(verdictFromCheck(pf({ name: 'trace', ok: false, reading: true }))), 'unread', 'a history still being read is no verdict');
});

test('the loop learns which of its own notes are stuck from the regular bridge\'s preflight, with its own key, and reads no trace of its own', async () => {
  const asked = [];
  const tacit = { wallet: { pub }, bridgeUx: () => ({ preflight: async ({ note, walletPub }) => { asked.push({ note: `${note.txid}:${note.vout}`, walletPub });
    return { ok: false, steps: [{ name: 'trace', ok: false, tooLong: true, detail: 'over 256 hop(s) to the etch (max 256)' }] }; } }) };
  const l = makeStuckLive({ cfg, C: { btcAsset: 'aa' }, tacit, key: new Uint8Array(32), prims, btc: {}, inventory: { notes: async () => [] }, storage: storage(),
    fetchImpl: async (u) => { throw new Error(`the loop read ${u}`); } });
  const n = { txid: 'a'.repeat(64), vout: 0, amount: 100n * T };
  assert.equal((await l.verdicts([n]))[`${n.txid}:0`].cls, 'too long');
  assert.deepEqual(asked, [{ note: `${n.txid}:0`, walletPub: pub }]);
});

test('a note the bridge could not judge (a read that failed) is asked again, not kept as its verdict', async () => {
  let calls = 0;
  const l = live({ check: async () => (++calls === 1 ? { ok: false, pf: { steps: [{ name: 'source-lookup', ok: false, detail: 'esplora 503' }] } } : { ok: true, pf: { path: 'reflected', steps: [] } }) });
  const n = { txid: 'a'.repeat(64), vout: 0 };
  await l.verdicts([n]);
  assert.equal((await l.verdicts([n]))[`${n.txid}:0`].cls, 'bridgeable');
  await l.verdicts([n]);
  assert.equal(calls, 2, 'a settled verdict is kept');
});

test('the holdings model: what 100 bridges leave lendable with and without the loop', () => {
  const lag = holdingsOver({ loop: true, homeSuccess: 0 }), ok = holdingsOver({ loop: true, homeSuccess: 1 });
  assert.ok(Math.abs(lag.ethereumLendable - 9272.1) < 1e-9); assert.ok(Math.abs(lag.cleanBitcoinAwaitingHome - 697.9) < 1e-9);
  assert.ok(Math.abs(ok.ethereumLendable - 9970) < 1e-9); assert.ok(Math.abs(ok.boughtAndMintedHome - 697.9) < 1e-9);
  assert.ok(Math.abs(holdingsOver({ loop: false }).stuckBitcoin - 697.9) < 1e-9);
});
