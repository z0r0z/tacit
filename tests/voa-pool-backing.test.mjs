// tools/voa-pool-backing.mjs: the classification, ordering, completeness and verdict core, offline. Synthetic producers, a
// synthetic index and synthetic feed reads stand in for the explorers, the replay service and the reflection dump; the
// network adapter is the tool's run(). Run: node --test tests/voa-pool-backing.test.mjs
import { test } from 'node:test';
import assert from 'node:assert';
import { makeInputClassifier, analyze, assess, checkFeeds, transferInputs, ETCH, ETCH_VOUT, TAC, LIMIT } from '../tools/voa-pool-backing.mjs';

const tx = (n) => n.toString(16).padStart(64, '0');
const op = (n, v = 0) => `${tx(n)}:${v}`;
const opKey = (txid, vout) => `key-${txid}-${vout}`;
const none = () => new Map();

// index: the etch (outs [0]) and t1..t300, a chain of TAC transfers from it, each with outputs 0 and 1
function makeIndex(extra = {}) {
  const transfers = { [ETCH]: { kind: 'etch', op: null, ins: [], outs: [ETCH_VOUT] } };
  transfers[tx(1)] = { kind: 'cxfer', op: 0x23, ins: [`${ETCH}:0`], outs: [0, 1] };
  for (let n = 2; n <= 300; n++) transfers[tx(n)] = { kind: 'cxfer', op: 0x23, ins: [op(n - 1)], outs: [0, 1] };
  transfers[tx(900)] = { kind: 'unknown-envelope', ins: [], outs: [] };
  return { transfers: { ...transfers, ...extra } };
}
const cx = (inputs, vouts = [0, 1], o = {}) => ({ kind: 'cxfer', opcode: 0x23, asset: TAC, tacVouts: new Set(vouts), inputs, exitVouts: new Set(), ...o });
function makeProducers() {
  return {
    [ETCH]: { kind: 'etch', asset: TAC, tacVouts: new Set([0]), inputs: [], exitVouts: new Set() },
    [tx(500)]: { kind: 'crossout_mint', asset: TAC, tacVouts: new Set([0]), inputs: [], exitVouts: new Set() },
    [tx(501)]: { kind: 'swap_var', opcode: 0x37, asset: TAC, tacVouts: new Set([0]), inputs: [], exitVouts: new Set() },
    [tx(502)]: { kind: 'none', tacVouts: new Set(), inputs: [], exitVouts: new Set() },
    [tx(503)]: cx([], [0], { asset: 'aa'.repeat(32) }),
    [tx(504)]: { kind: 'cxfer_bound', opcode: 0x39, asset: TAC, tacVouts: new Set([0]), inputs: [], exitVouts: new Set() },
    [tx(505)]: { kind: 'pool_spend', asset: null, tacVouts: new Set(), inputs: [], exitVouts: new Set([2]) },
    [tx(506)]: { kind: 'pool_shield', asset: null, tacVouts: new Set(), inputs: [], exitVouts: new Set() },
    [tx(507)]: { kind: 'lp_remove', asset: TAC, tacVouts: new Set([0]), inputs: [], exitVouts: new Set() },
    [tx(508)]: cx([op(10)], [0], { asset: null }), // a transfer whose asset was not read
    [tx(600)]: cx([op(10), op(502)]), // off-index transfer: one TAC input in the index (10 transfers), one funding input
    [tx(601)]: cx([op(299)]), // off-index transfer onto the 299-long chain: 300 transfers, over the limit
    [tx(602)]: cx([op(603)]), [tx(603)]: cx([op(602)]), // a cycle
    [tx(604)]: cx([op(501)]), // off-index transfer over an unfolded source
    [tx(605)]: cx([op(505, 2)]), // off-index transfer spending a pool exit
    [tx(606)]: cx([op(502)]), // a transfer with only funding inputs
  };
}
const classifier = (over = {}) => {
  const P = { ...makeProducers(), ...(over.producers || {}) };
  return makeInputClassifier({
    index: over.index || makeIndex(over.indexExtra), liveKeys: new Set(over.live || []), opKey, budget: over.budget ?? 20000,
    getProducer: async (t) => { if (over.fail && over.fail.includes(t)) throw new Error('read failed'); if (!P[t]) throw new Error('no such tx'); return P[t]; },
  });
};
const cls = async (outpoint, opts = {}, exits = none()) => (await classifier(opts).note(outpoint, { exits }));
const ok = { failed: [], unresolved: [] };

// ── classification ──

test('provable: the exact etch output, indexed transfers within the limit, a backed exit', async () => {
  assert.equal((await cls(`${ETCH}:0`)).cls, 'provable');
  const r = await cls(op(255));
  assert.equal(r.cls, 'provable');
  assert.equal(r.hops, 255);
  assert.equal((await cls(op(505, 2), {}, new Map([[op(505, 2), 'backed']]))).cls, 'provable');
});

test('finding 3: only the etch\'s exact TAC output is eligible, not any output of the etch transaction', async () => {
  const r = await cls(`${ETCH}:1`);
  assert.equal(r.cls, 'invalid');
  assert.match(r.why, /etch output that carries no TAC/);
  // an indexed transfer claiming to spend the etch's other output: the index is not trusted, the frontier decides
  const idx = makeIndex({ [tx(700)]: { kind: 'cxfer', op: 0x23, ins: [`${ETCH}:1`], outs: [0] } });
  assert.equal((await cls(op(700), { index: idx })).cls, 'invalid');
});

test('checkpoint: over the limit, in the index or through an off-index transfer', async () => {
  const r = await cls(op(256));
  assert.equal(r.cls, 'checkpoint');
  assert.equal(r.hops, LIMIT + 1);
  const off = await cls(op(601));
  assert.equal(off.cls, 'checkpoint');
  assert.equal(off.hops, 300);
});

test('an off-index transfer is walked: its funding input is skipped and its TAC input decides', async () => {
  const r = await cls(op(600));
  assert.equal(r.cls, 'provable');
  assert.equal(r.hops, 11);
  assert.equal((await cls(op(606))).cls, 'invalid', 'a transfer with no TAC input');
});

test('finding 4: an indexed input must be an indexed output of its producer, by exact outpoint', async () => {
  // t800 claims to spend t5:7, which is not an output of t5: the index is not trusted, the decoded producer decides
  const idx = makeIndex({ [tx(800)]: { kind: 'cxfer', op: 0x23, ins: [op(5, 7)], outs: [0] } });
  const r = await cls(op(800), { index: idx, producers: { [tx(5)]: cx([op(4)], [0, 1]) } });
  assert.equal(r.cls, 'invalid');
  assert.match(r.why, /not a TAC output/);
  // the shield input itself names a vout the index does not list: decided by the producer, not the index
  assert.equal((await cls(op(5, 9), { producers: { [tx(5)]: cx([op(4)], [0, 1]) } })).cls, 'invalid');
  // an indexed input whose producer is outside the index and has no envelope: the index is inconsistent, not a funding input
  const idx2 = makeIndex({ [tx(801)]: { kind: 'cxfer', op: 0x23, ins: [op(502)], outs: [0] } });
  const r2 = await cls(op(801), { index: idx2 });
  assert.equal(r2.cls, 'unknown');
  assert.match(r2.why, /index is inconsistent/);
});

test('finding 4: a generation-bound transfer (0x39) in the indexed ancestry, or as the producer, is refused', async () => {
  const idx = makeIndex({ [tx(810)]: { kind: 'cxfer', op: 0x39, ins: [op(3)], outs: [0] }, [tx(811)]: { kind: 'cxfer', op: 0x23, ins: [op(810)], outs: [0] } });
  const r = await cls(op(811), { index: idx });
  assert.equal(r.cls, 'invalid');
  assert.match(r.why, /0x39/);
  assert.equal((await cls(op(504))).cls, 'invalid');
});

test('finding 4: a cycle in the index, and incomplete indexed ancestry, never resolve as provable', async () => {
  const idx = makeIndex({
    [tx(820)]: { kind: 'cxfer', op: 0x23, ins: [op(821)], outs: [0] }, [tx(821)]: { kind: 'cxfer', op: 0x23, ins: [op(820)], outs: [0] },
    [tx(822)]: { kind: 'cxfer', op: 0x23, ins: [op(4), op(830)], outs: [0] }, // t830 is in neither the index nor the producers
  });
  const c = await cls(op(820), { index: idx });
  assert.equal(c.cls, 'unknown');
  assert.match(c.why, /cycle/);
  const inc = await cls(op(822), { index: idx });
  assert.equal(inc.cls, 'unknown');
  assert.match(inc.why, /read failed/);
  assert.equal((await cls(op(602))).cls, 'unknown', 'a cycle among producers read from the network');
});

test('a cross-out mint or AMM output is unknown, never assumed unprovable', async () => {
  const x = await cls(op(500));
  assert.equal(x.cls, 'unknown');
  assert.match(x.why, /historical tracked set/);
  assert.equal((await cls(op(507))).cls, 'unknown');
});

test('finding 5: the current dump gives tracked-now, candidate evidence, never provable', async () => {
  const live = [opKey(tx(500), 0), opKey(tx(503), 0), opKey(tx(501), 0)];
  const r = await cls(op(500), { live });
  assert.equal(r.cls, 'tracked-now');
  assert.match(r.why, /candidate/);
  assert.equal((await cls(op(503), { live })).cls, 'invalid', 'tracking does not turn another asset into TAC');
  assert.equal((await cls(op(501), { live })).cls, 'unprovable', 'nor an unfolded source into a provable one');
});

test('unprovable only where the reflection\'s rules say so, and it propagates through a walk', async () => {
  assert.equal((await cls(op(501))).cls, 'unprovable');
  assert.equal((await cls(op(604))).cls, 'unprovable');
});

test('invalid: no envelope, another asset, a shield output, a non-exit pool output, a non-TAC vout', async () => {
  for (const o of [op(502), op(503), op(506), op(505, 0), op(600, 5)]) assert.equal((await cls(o)).cls, 'invalid', o);
});

test('unknown, not invalid: a failed read, a walk over budget, an unread asset, an exit not accepted first', async () => {
  assert.equal((await cls(op(500), { fail: [tx(500)] })).cls, 'unknown');
  assert.equal((await cls(op(600), { budget: 0 })).cls, 'unknown');
  assert.equal((await cls(op(508))).cls, 'unknown');
  assert.match((await cls(op(505, 2))).why, /not accepted earlier/);
});

// ── atomic settlements: the canonical TAC input range (A0 forensics on the two mainnet "invalid" inputs) ──

const vin = (...ops) => ops.map((o) => { const [txid, vout] = o.split(':'); return { txid, vout: Number(vout) }; });
// an atomic settlement (0x26): vin0 its envelope's funding, vin[1..1+count] its TAC inputs, the taker's inputs after those
const ax = (count, vins, vouts = [0], o = {}) => ({ kind: 'cxfer', opcode: 0x26, asset: TAC, tacVouts: new Set(vouts), exitVouts: new Set(), ...transferInputs(count, vins), ...o });
// indexed atomic settlements whose TAC output is 0 only: their other outputs carry the counter-asset
const idxAtomic = { [tx(900 + 1)]: { kind: 'cxfer', op: 0x26, ins: [op(20)], outs: [0] } };

test('transferInputs: an atomic settlement covers vin[1..1+count]; a plain transfer every input; a count past the inputs is refused', () => {
  const v = vin(op(502), op(10), op(11), op(901, 2));
  assert.deepEqual(transferInputs(2, v), { inputs: [op(10), op(11)], atomic: true, malformed: false });
  assert.deepEqual(transferInputs(null, v).inputs, [op(502), op(10), op(11), op(901, 2)]);
  for (const c of [4, 8, 0, -1, 1.5]) assert.equal(transferInputs(c, v).malformed, true, String(c));
  assert.equal(transferInputs(3, v).malformed, false, 'exactly vin[1..4]');
});

test('regression (mainnet "not a TAC output"): a counter-asset input of an atomic settlement is not part of its TAC history', async () => {
  // a plain transfer spends an off-index atomic settlement; that settlement's taker spent a counter-asset output (vout 2) of
  // an indexed atomic settlement, after its TAC inputs
  const producers = {
    [tx(910)]: ax(2, vin(op(502), op(10), op(11), op(901, 2))),
    [tx(911)]: cx([op(910)], [0, 1], { inputs: [op(502), op(910)] }),
    [tx(901)]: ax(1, vin(op(502), op(20))),
  };
  const r = await cls(op(911), { producers, indexExtra: idxAtomic });
  assert.equal(r.cls, 'provable', r.why);
  // the old reading, every input a candidate, gets it wrong
  const old = { ...producers, [tx(910)]: { ...producers[tx(910)], atomic: false, inputs: [op(502), op(10), op(11), op(901, 2)] } };
  assert.equal((await cls(op(911), { producers: old, indexExtra: idxAtomic })).cls, 'invalid');
});

test('regression (mainnet "no TAC input"): a malformed settlement spent as a taker input does not taint the settlement', async () => {
  const producers = {
    [tx(920)]: ax(8, vin(op(502))), // a settlement claiming 8 asset inputs with one input: refused canonically
    [tx(921)]: ax(2, vin(op(502), op(10), op(11), op(920), op(502))),
  };
  assert.equal((await cls(op(921), { producers })).cls, 'provable');
  const bad = await cls(op(920), { producers });
  assert.equal(bad.cls, 'invalid', 'the malformed settlement itself is still refused');
  assert.match(bad.why, /asset input count runs past/);
});

test('not weakened: an atomic settlement\'s asset inputs must all be TAC notes', async () => {
  const producers = {
    [tx(930)]: ax(2, vin(op(502), op(10), op(502, 1))), // an asset input with no envelope: not skipped as funding
    [tx(931)]: ax(2, vin(op(502), op(10), op(901, 2))), // an asset input that is a counter-asset output
    [tx(932)]: ax(2, vin(op(502), op(10), op(500))), // an asset input from a cross-out mint: still unknown
    [tx(901)]: ax(1, vin(op(502), op(20))),
  };
  const a = await cls(op(930), { producers, indexExtra: idxAtomic });
  assert.equal(a.cls, 'invalid');
  assert.match(a.why, /carries no note/);
  assert.equal((await cls(op(931), { producers, indexExtra: idxAtomic })).cls, 'invalid');
  assert.equal((await cls(op(932), { producers, indexExtra: idxAtomic })).cls, 'unknown');
  assert.equal((await cls(op(930, 1), { producers })).cls, 'invalid', 'its non-TAC output is not a note');
});

// ── ordering and propagation ──

test('envelopes are put in canonical order, whatever order the feed gave', async () => {
  const ev = [{ key: [10, 5, 0], type: 'shield', inputs: [op(505, 2)] }, { key: [10, 2, 1], type: 'spend', exits: [op(505, 2)] }];
  const r = await analyze(ev, classifier());
  assert.equal(r.inputsByClass.provable, 1, 'the exit was accepted before the shield that spends it');
  const rev = await analyze([{ key: [10, 2, 1], type: 'shield', inputs: [op(505, 2)] }, { key: [10, 5, 0], type: 'spend', exits: [op(505, 2)] }], classifier());
  assert.equal(rev.inputsByClass.unknown, 1, 'an exit later in canonical order does not back an earlier shield');
});

test('finding 1: exits after the boundary stay unresolved, and so do reshields of them, directly or through a transfer', async () => {
  const ev = [
    { key: [1, 0, 0], type: 'shield', inputs: [op(10)] },
    { key: [2, 0, 0], type: 'spend', exits: [op(700, 1)] }, // before the boundary: backed
    { key: [3, 0, 0], type: 'shield', inputs: [op(500)] }, // unknown: the boundary
    { key: [4, 0, 0], type: 'spend', exits: [op(505, 2)] }, // after it: unresolved
    { key: [5, 0, 0], type: 'shield', inputs: [op(505, 2)] }, // reshields the unresolved exit
    { key: [6, 0, 0], type: 'shield', inputs: [op(605)] }, // a transfer of the unresolved exit, then shielded
    { key: [7, 0, 0], type: 'shield', inputs: [op(700, 1)] }, // reshields the backed exit
  ];
  const r = await analyze(ev, classifier());
  assert.equal(r.boundary.height, 3);
  assert.equal(r.exitsBeforeBoundary, 1);
  assert.equal(r.exitsFromBoundaryOn, 1);
  assert.equal(r.inputsByReason['unknown: a pool exit accepted after the backing boundary'], 2);
  assert.equal(r.inputsByClass.provable, 2, 'the pre-boundary exit is still provable when reshielded');
});

test('finding 1: once unresolved, the pool stays unresolved even if later shields are all provable', async () => {
  const ev = [{ key: [1, 0, 0], type: 'shield', inputs: [op(500)] }, { key: [2, 0, 0], type: 'shield', inputs: [op(10)] }, { key: [3, 0, 0], type: 'spend', exits: [op(700, 1)] }];
  const r = await analyze(ev, classifier());
  assert.equal(r.exitsBeforeBoundary, 0);
  assert.equal(r.exitsFromBoundaryOn, 1);
});

test('finding 2: an accepted envelope that could not be read is a boundary at its position', async () => {
  const ev = [{ key: [1, 0, 0], type: 'spend', exits: [op(700, 1)] }, { key: [2, -1, 0], type: 'unresolved', why: 'unreadable' }, { key: [3, 0, 0], type: 'shield', inputs: [op(10)] }, { key: [4, 0, 0], type: 'spend', exits: [op(701, 1)] }];
  const r = await analyze(ev, classifier());
  assert.equal(r.boundary.height, 2);
  assert.match(r.boundary.cause, /could not read/);
  assert.equal(r.exitsBeforeBoundary, 1);
  assert.equal(r.exitsFromBoundaryOn, 1);
});

test('the earliest shield of each class and the checkpoint need are reported; checkpoint does not set the boundary', async () => {
  const ev = [
    { key: [1, 0, 0], type: 'shield', inputs: [op(10)] },
    { key: [2, 0, 0], type: 'spend', exits: [op(700, 1)] },
    { key: [3, 0, 0], type: 'shield', inputs: [op(256)] },
    { key: [4, 0, 0], type: 'spend', exits: [op(701, 1)] },
    { key: [5, 0, 0], type: 'shield', inputs: [op(500)] },
    { key: [7, 0, 0], type: 'shield', inputs: [op(501)] },
  ];
  const r = await analyze(ev, classifier());
  assert.deepEqual(r.inputsByClass, { checkpoint: 1, provable: 1, unknown: 1, unprovable: 1 });
  assert.equal(r.earliestShieldByClass.checkpoint.shieldOrdinal, 2);
  assert.equal(r.boundary.shieldOrdinal, 3);
  assert.equal(r.exitsBeforeBoundary, 2);
  assert.equal(r.checkpointNeeded, true);
});

// ── assessments and verdicts ──

test('finding 5 and 7: strict and candidate differ only on tracked-now, each with conditional wording', async () => {
  const ev = [{ key: [1, 0, 0], type: 'shield', inputs: [op(500)] }, { key: [2, 0, 0], type: 'spend', exits: [op(700, 1)] }];
  const r = await assess({ events: ev, completeness: ok }, classifier({ live: [opKey(tx(500), 0)] }));
  assert.equal(r.strict.verdict.status, 'boundary-found');
  assert.equal(r.strict.exitsFromBoundaryOn, 1);
  assert.equal(r.candidate.verdict.status, 'no-boundary-under-assumptions');
  assert.equal(r.candidate.exitsBeforeBoundary, 1);
  for (const m of ['strict', 'candidate']) {
    assert.match(r[m].verdict.statement, /conditional on the data sources and assumptions/);
    assert.match(r[m].verdict.statement, /not a proof/);
    assert.doesNotMatch(r[m].verdict.statement, /whole history is backed/);
  }
  assert.ok(r.assumptions.some((a) => /no Halo2 proof is re-verified/.test(a)));
});

test('finding 2: a failed completeness check, an unplaceable transaction or a conflicting position forbids a positive verdict', async () => {
  const ev = [{ key: [1, 0, 0], type: 'shield', inputs: [op(10)] }, { key: [2, 0, 0], type: 'spend', exits: [op(700, 1)] }];
  const clean = await assess({ events: ev, completeness: ok }, classifier());
  assert.equal(clean.strict.verdict.status, 'no-boundary-under-assumptions');
  const a = await assess({ events: ev, completeness: { failed: ['notesContiguous'], unresolved: [] } }, classifier());
  const b = await assess({ events: ev, unpositioned: [{ why: 'unreadable' }], completeness: ok }, classifier());
  const c = await assess({ events: [...ev, { key: [2, 0, 0], type: 'spend', exits: [op(799, 1)] }], completeness: ok }, classifier());
  for (const r of [a, b, c]) for (const m of ['strict', 'candidate']) {
    assert.equal(r[m].verdict.status, 'incomplete');
    assert.match(r[m].verdict.statement, /no whole-pool backing conclusion/);
  }
  const d = await assess({ events: [...ev, { key: [1, 0, 0], type: 'shield', inputs: [op(10)] }], completeness: ok }, classifier());
  assert.equal(d.completeness.duplicateEvents, 1, 'an identical duplicate is counted and dropped');
  assert.equal(d.strict.shields, 1);
  assert.equal(d.strict.verdict.status, 'no-boundary-under-assumptions');
});

test('finding 6: unresolved completeness items are reported separately and named in the verdict', async () => {
  const r = await assess({ events: [{ key: [1, 0, 0], type: 'shield', inputs: [op(10)] }], completeness: { failed: [], unresolved: ['indexPoolEnvelopesInFeed'] } }, classifier());
  assert.equal(r.strict.verdict.status, 'no-boundary-under-assumptions');
  assert.match(r.strict.verdict.statement, /unresolved completeness item\(s\): indexPoolEnvelopesInFeed/);
  assert.deepEqual(r.completeness.unresolved, ['indexPoolEnvelopesInFeed']);
});

// ── completeness of the feeds ──

const st = (o = {}) => ({ height: 100, tip: 100, leafCount: 3, halted: false, verifierEnabled: true, shieldInputValidation: 'canonical', lastError: null, ...o });
const notes3 = [{ leafIndex: 0, height: 10 }, { leafIndex: 1, height: 20 }, { leafIndex: 2, height: 90 }];
const nfOk = { rows: 2, duplicates: 0, lookupFailures: 0, notSpent: 0 };
const cov = { indexPoolEnvelopes: 2, missingFromFeed: 0, unreadable: 0 };

test('finding 6: clean feeds pass every check', () => {
  const c = checkFeeds({ statusBefore: st(), statusAfter: st({ height: 101, tip: 101, leafCount: 4 }), notes: [...notes3, { leafIndex: 3, height: 101 }], nullifiers: nfOk, coverage: cov });
  assert.deepEqual(c.failed, []);
  assert.deepEqual(c.unresolved, []);
  assert.equal(c.cutHeight, 100);
  assert.equal(c.checks.notesMatchReplayAtCut.atCut, 3, 'a note above the cut is not counted');
  assert.equal(c.checks.tipMovedDuringRead.moved, true);
});

test('a replay height that falls during the read blocks completeness; stable and advancing heights do not', async () => {
  const run = (after) => checkFeeds({ statusBefore: st(), statusAfter: after, notes: notes3, nullifiers: nfOk, coverage: cov });
  const stable = run(st());
  assert.deepEqual([stable.failed, stable.checks.tipMovedDuringRead.moved, stable.checks.tipMovedDuringRead.fell], [[], false, false]);
  const advancing = run(st({ height: 103, tip: 103 }));
  assert.deepEqual([advancing.failed, advancing.checks.tipMovedDuringRead.moved], [[], true]);
  const fell = run(st({ height: 98, tip: 98 }));
  assert.deepEqual(fell.failed, ['tipMovedDuringRead']);
  assert.equal(fell.checks.tipMovedDuringRead.fell, true);
  assert.deepEqual(run(st({ height: null })).failed, ['tipMovedDuringRead'], 'an unreadable height after the read');
  // No successful completeness after a detected rollback, in either mode.
  const r = await assess({ events: [], completeness: fell }, () => ({ class: 'provable' }));
  for (const mode of ['strict', 'candidate']) assert.equal(r[mode].verdict.status, 'incomplete', mode);
  assert.deepEqual(r.completeness.blocking, ['tipMovedDuringRead']);
});

test('finding 6: a pagination gap, a conflicting duplicate, a count mismatch, a stuck cursor all fail', () => {
  const base = { statusBefore: st(), statusAfter: st(), nullifiers: nfOk, coverage: cov };
  assert.ok(checkFeeds({ ...base, notes: [notes3[0], notes3[2]] }).failed.includes('notesContiguous'));
  assert.ok(checkFeeds({ ...base, notes: [...notes3, { leafIndex: 1, height: 21 }] }).failed.includes('notesNoConflictingDuplicates'));
  const same = checkFeeds({ ...base, notes: [...notes3, { leafIndex: 1, height: 20 }] });
  assert.ok(!same.failed.includes('notesNoConflictingDuplicates'), 'an identical repeat is counted, not fatal');
  assert.equal(same.checks.notesNoConflictingDuplicates.duplicates, 1);
  assert.ok(checkFeeds({ ...base, statusBefore: st({ leafCount: 4 }), notes: notes3 }).failed.includes('notesMatchReplayAtCut'));
  assert.ok(checkFeeds({ ...base, notes: notes3, pages: { notes: 'a cursor that did not advance' } }).failed.includes('notesPagination'));
  assert.ok(checkFeeds({ ...base, notes: notes3, pages: { nullifiers: 'x' } }).failed.includes('nullifiersPagination'));
});

test('finding 6: nullifier duplicates and failed lookups fail; an unhealthy replay fails', () => {
  const base = { statusBefore: st(), statusAfter: st(), notes: notes3, coverage: cov };
  assert.ok(checkFeeds({ ...base, nullifiers: { ...nfOk, duplicates: 1 } }).failed.includes('nullifiersNoDuplicates'));
  assert.ok(checkFeeds({ ...base, nullifiers: { ...nfOk, lookupFailures: 1 } }).failed.includes('nullifierLookups'));
  assert.ok(checkFeeds({ ...base, nullifiers: { ...nfOk, notSpent: 1 } }).failed.includes('nullifierLookups'));
  assert.ok(checkFeeds({ ...base, nullifiers: nfOk, statusAfter: st({ halted: true }) }).failed.includes('replayNotHalted'));
  assert.ok(checkFeeds({ ...base, nullifiers: nfOk, statusBefore: st({ verifierEnabled: false }) }).failed.includes('replayVerifierEnabled'));
  assert.ok(checkFeeds({ ...base, nullifiers: nfOk, statusBefore: null }).failed.includes('replayStatusRead'));
});

test('finding 6: coverage gaps and a lagging replay are unresolved, reported apart from failures', () => {
  const c = checkFeeds({ statusBefore: st({ tip: 105 }), statusAfter: st(), notes: notes3, nullifiers: nfOk, coverage: { indexPoolEnvelopes: 3, missingFromFeed: 1, unreadable: 1 } });
  assert.deepEqual(c.failed, []);
  assert.deepEqual(c.unresolved.sort(), ['indexEnvelopesReadable', 'indexPoolEnvelopesInFeed', 'replayCaughtUp']);
  assert.ok(checkFeeds({ statusBefore: st(), statusAfter: st(), notes: notes3, nullifiers: nfOk }).unresolved.includes('indexCoverage'));
});

// ── output ──

test('the result holds aggregates only', async () => {
  const ev = [{ key: [1, 0, 0], type: 'shield', inputs: [op(10), op(500)] }, { key: [2, 0, 0], type: 'spend', exits: [op(700, 1)] }, { key: [3, -1, 0], type: 'unresolved', why: 'unreadable' }];
  const r = await assess({ events: ev, completeness: checkFeeds({ statusBefore: st(), statusAfter: st(), notes: notes3, nullifiers: nfOk, coverage: cov }) }, classifier());
  assert.ok(!/[0-9a-f]{64}/.test(JSON.stringify(r)), 'no txid or outpoint in the output');
});
