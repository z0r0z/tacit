// tools/voa-coverage.mjs --inventory: one provider's notes, read from the file tools/fastbridge-lp-inventory.mjs writes, against a
// tac-history-index output. Synthetic data only: a 300-transfer chain from the etch with two branches, and an inventory that
// names notes of every kind the section must tell apart. Run: node --test tests/voa-coverage-inventory.test.mjs
import { test } from 'node:test';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOOL = new URL('../tools/voa-coverage.mjs', import.meta.url).pathname;
const ETCH = 'e2d10be19c2b73b86e14be99dc237a3d999ba3dfbe6f3e3714590acee2ca481e';
const tx = (n) => n.toString(16).padStart(64, '0');
const dir = mkdtempSync(join(tmpdir(), 'voa-inv-'));

// t1..t300 chain from the etch; t301 spends t250's second output (251 transfers), t302 spends t299's (300 transfers, sharing 299)
function makeIndex() {
  const transfers = {};
  const add = (n, prev) => { transfers[tx(n)] = { h: 900000 + n, kind: 'cxfer', op: 34, ins: [prev], outs: [`${tx(n)}:0`, `${tx(n)}:1`] }; };
  add(1, `${ETCH}:0`);
  for (let n = 2; n <= 300; n++) add(n, `${tx(n - 1)}:0`);
  add(301, `${tx(250)}:1`);
  add(302, `${tx(299)}:1`);
  const untracked = [
    { id: `${tx(300)}:0`, h: 900300, sats: 546, hops: 300, provable: true, why: null, bound: false }, // over the limit
    { id: `${tx(301)}:0`, h: 900301, sats: 546, hops: 251, provable: true, why: null, bound: false }, // within the limit
    { id: `${tx(302)}:0`, h: 900302, sats: 546, hops: 300, provable: true, why: null, bound: false }, // over, shares 299
    { id: `${tx(400)}:0`, h: 900400, sats: 546, hops: 0, provable: false, why: 'through a cxfer-off-graph output', bound: false },
  ];
  return { summary: { at: '2026-12-03T00:00:00Z', attestedHeight: 978544 }, untracked, transfers };
}
const INDEX = join(dir, 'index.json');
writeFileSync(INDEX, JSON.stringify(makeIndex()));

const INVENTORY = [
  { txid: tx(300), vout: 0, amount: '1000000000', cls: 'too long', why: 'provenance exceeded maxDepth (256)' },
  { txid: tx(302), vout: 0, amount: '250000000', cls: 'too long', why: 'provenance exceeded maxDepth (256)' },
  { txid: tx(301), vout: 0, amount: '70000000', cls: 'too long', why: 'provenance exceeded maxDepth (256)' }, // index disagrees
  { txid: tx(400), vout: 0, amount: '5', cls: 'too long', why: 'x' }, // leaves the graph in the index
  { txid: tx(999), vout: 1, amount: '7', cls: 'too long', why: 'x' }, // not in the index
  { txid: tx(500), vout: 0, amount: '123', cls: 'bridgeable', hops: 12 },
  { txid: tx(501), vout: 2, amount: '456', cls: 'shielded-pool exit', why: 'opcode 0x6d' },
];
const write = (name, v) => { const p = join(dir, name); writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); return p; };
const run = (args) => spawnSync(process.execPath, [TOOL, '--index', INDEX, ...args], { encoding: 'utf8' });
const ok = (args) => { const r = run(args); assert.equal(r.status, 0, r.stderr); return { out: r.stdout, json: JSON.parse(r.stdout) }; };

test('the provider section counts only over-limit notes whose history reaches the etch by transfers', () => {
  const { json } = ok(['--inventory', write('inv.json', INVENTORY)]);
  const p = json.provider;
  assert.equal(p.voaCandidates.notes, 2);
  assert.equal(p.voaCandidates.operatorAmount.baseUnits, '1250000000', 'only the two candidates are summed');
  assert.equal(p.voaCandidates.operatorAmount.notesWithAmount, 2);
  const nc = p.voaCandidates.notCandidates;
  assert.equal(Object.values(nc).reduce((a, b) => a + b, 0), 3);
  assert.equal(nc['history leaves the transfer graph in this index'], 1);
  assert.equal(nc['index counts at most 255 transfers (the trace and the index disagree; recheck the note)'], 1);
  assert.equal(nc['not an unspent untracked note in this index (spent, tracked, newer than the index, or unknown)'], 1);
});

test('shared ancestry is counted once, with inserts from real output counts', () => {
  const w = ok(['--inventory', write('inv.json', INVENTORY)]).json.provider.workload;
  assert.equal(w.transfersSummedPerNote, 600);
  assert.equal(w.distinctTransfers, 301);
  assert.equal(w.sharedAncestryReduction, 0.4983);
  assert.equal(w.voaInserts, 602);
  assert.equal(w.checkpointsAtLeast, 2);
  assert.equal(w.batchesAtLeast, 1);
  assert.equal(w.projectedExecutionCyclesB, Number(((301 * 2.4764 + 602 * 0.9857) / 1e3).toFixed(2)));
  assert.match(w.note, /not a proving cost/);
});

test('the inventory classes stand as the inventory wrote them, and nothing claims recovery today', () => {
  const p = ok(['--inventory', write('inv.json', INVENTORY)]).json.provider;
  assert.deepEqual(p.inventory.byClass, { 'too long': 5, bridgeable: 1, 'shielded-pool exit': 1 });
  assert.match(p.availability, /^none today/);
});

test('no outpoint from the inventory is printed or written', () => {
  const jsonOut = join(dir, 'cov.json');
  const { out } = ok(['--inventory', write('inv.json', INVENTORY), '--json', jsonOut]);
  const written = readFileSync(jsonOut, 'utf8');
  const provider = JSON.stringify(JSON.parse(written).summary.provider);
  for (const n of INVENTORY) {
    assert.ok(!out.includes(n.txid), 'stdout names no inventory note');
    assert.ok(!provider.includes(n.txid), 'the provider section names no note');
  }
  // the --json file's population list (the index's own recoverable rows) is unchanged; no inventory-only note reaches the file
  for (const n of [tx(500), tx(501), tx(999)]) assert.ok(!written.includes(n));
});

test('the output is deterministic', () => {
  const inv = write('inv.json', INVENTORY);
  assert.equal(run(['--inventory', inv]).stdout, run(['--inventory', inv]).stdout);
});

test('an empty inventory gives an empty section', () => {
  const p = ok(['--inventory', write('empty.json', [])]).json.provider;
  assert.equal(p.voaCandidates.notes, 0);
  assert.equal(p.workload.distinctTransfers, 0);
  assert.equal(p.workload.sharedAncestryReduction, 0);
});

test('without --inventory there is no provider section', () => {
  assert.equal(ok([]).json.provider, undefined);
});

test('malformed, repeated or oversized inventories are refused', () => {
  const bad = {
    'not an array': { a: 1 },
    'a repeated note': [INVENTORY[0], { ...INVENTORY[0] }],
    'a short txid': [{ ...INVENTORY[0], txid: 'ab' }],
    'an uppercase txid': [{ ...INVENTORY[0], txid: tx(300).toUpperCase() }],
    'a negative vout': [{ ...INVENTORY[0], vout: -1 }],
    'a fractional vout': [{ ...INVENTORY[0], vout: 1.5 }],
    'a numeric amount': [{ ...INVENTORY[0], amount: 10 }],
    'a signed amount': [{ ...INVENTORY[0], amount: '-10' }],
    'no class': [{ txid: tx(300), vout: 0, amount: '1' }],
    'a class the inventory tool never writes': [{ ...INVENTORY[0], cls: 'stuck' }],
    'a class in the wrong case': [{ ...INVENTORY[0], cls: 'Too Long' }],
    'a prototype key as class': [{ ...INVENTORY[0], cls: '__proto__' }],
    'a non-string class': [{ ...INVENTORY[0], cls: 7 }],
    'a null entry': [null],
  };
  for (const [what, v] of Object.entries(bad)) {
    const r = run(['--inventory', write('bad.json', v)]);
    assert.notEqual(r.status, 0, `${what} is refused`);
  }
  const r = run(['--inventory', write('bad.json', 'not json')]);
  assert.notEqual(r.status, 0, 'a file that is not JSON is refused');
  const huge = run(['--inventory', write('huge.json', '[]' + ' '.repeat(33 * 1024 * 1024))]);
  assert.notEqual(huge.status, 0, 'a file over the byte limit is refused before it is parsed');
  assert.match(huge.stderr, /bytes is over/);
  const big = Array.from({ length: 100001 }, (_, i) => ({ txid: tx(i + 1), vout: 0, cls: 'bridgeable' }));
  const rb = run(['--inventory', write('big.json', big)]);
  assert.notEqual(rb.status, 0);
  assert.match(rb.stderr, /over the 100000/);
});

test('an index whose hop counts do not match its graph is refused, inventory or not', () => {
  const idx = makeIndex();
  idx.untracked[0].hops = 299;
  const bad = write('bad-index.json', idx);
  const r = spawnSync(process.execPath, [TOOL, '--index', bad, '--inventory', write('inv.json', INVENTORY)], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /closure mismatch/);
});

test('a 256-transfer note the trace calls too long is a candidate; a 255-transfer one is not', () => {
  const transfers = {};
  const add = (n, prev) => { transfers[tx(n)] = { h: n, kind: 'cxfer', op: 34, ins: [prev], outs: [`${tx(n)}:0`] }; };
  add(1, `${ETCH}:0`);
  for (let n = 2; n <= 256; n++) add(n, `${tx(n - 1)}:0`);
  const idx = { summary: { at: 'x', attestedHeight: 1 }, transfers, untracked: [
    { id: `${tx(256)}:0`, hops: 256, provable: true }, { id: `${tx(255)}:0`, hops: 255, provable: true }] };
  const p = JSON.parse(execFileSync(process.execPath, [TOOL, '--index', write('edge-index.json', idx), '--inventory',
    write('edge-inv.json', [{ txid: tx(256), vout: 0, cls: 'too long' }, { txid: tx(255), vout: 0, cls: 'too long' }])], { encoding: 'utf8' })).provider;
  assert.equal(p.voaCandidates.notes, 1);
  assert.equal(p.workload.distinctTransfers, 256);
  assert.equal(p.voaCandidates.notCandidates['index counts at most 255 transfers (the trace and the index disagree; recheck the note)'], 1);
});

test('the section carries the index snapshot it was judged against, and says what it is not', () => {
  const p = ok(['--inventory', write('inv.json', INVENTORY)]).json.provider;
  assert.equal(p.snapshot.indexedAt, '2026-12-03T00:00:00Z');
  assert.equal(p.snapshot.attestedHeight, 978544);
  assert.match(p.snapshot.note, /not against live, verified unspent inventory/);
  assert.match(p.privacy, /aggregate only/);
  assert.match(p.privacy, /sensitive/);
  assert.match(p.privacy, /public outpoints/);
});

test('the per-burn figure is the marginal cost, with its exclusions stated', () => {
  const w = ok(['--inventory', write('inv.json', INVENTORY)]).json.provider.workload;
  assert.equal(w.perBurnAfterIngestM, undefined);
  assert.equal(w.marginalBurnCyclesM, 2.98);
  assert.match(w.marginalBurnNote, /excludes per-execution setup/);
  assert.match(w.marginalBurnNote, /header verification/);
});

test('a generation-bound note, or a history through a generation-bound transfer, is never a candidate', () => {
  const inv = write('inv.json', INVENTORY);
  const runIdx = (idx) => JSON.parse(execFileSync(process.execPath, [TOOL, '--index', write('gb-index.json', idx), '--inventory', inv], { encoding: 'utf8' })).provider;
  const boundNote = makeIndex();
  boundNote.untracked[2].bound = true;
  const p1 = runIdx(boundNote);
  assert.equal(p1.voaCandidates.notes, 1);
  assert.equal(p1.voaCandidates.notCandidates['generation-bound note: never a VOA entry'], 1);
  assert.equal(p1.workload.distinctTransfers, 300);
  const boundHop = makeIndex();
  boundHop.transfers[tx(302)].op = 0x39;
  const p2 = runIdx(boundHop);
  assert.equal(p2.voaCandidates.notes, 1);
  assert.equal(p2.voaCandidates.notCandidates['history includes a generation-bound transfer'], 1);
  assert.equal(p2.voaCandidates.operatorAmount.baseUnits, '1000000000');
});

test('class counts are a plain sorted object, whatever the input order', () => {
  const a = ok(['--inventory', write('inv.json', INVENTORY)]).json.provider.inventory.byClass;
  const b = ok(['--inventory', write('inv-rev.json', [...INVENTORY].reverse())]).json.provider.inventory.byClass;
  assert.deepEqual(Object.keys(a), Object.keys(a).slice().sort());
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(Object.getPrototypeOf(a), Object.prototype);
});
