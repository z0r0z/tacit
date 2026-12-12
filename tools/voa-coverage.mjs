#!/usr/bin/env node
// What verified-outpoint anchors and provenance checkpoints (docs/STUCK-TAC-VOA.md) would recover, measured on the
// TAC transfer graph that tools/tac-history-index.mjs writes. Offline and read-only: it reads that file and nothing else.
//
//   node tools/tac-history-index.mjs --out tac-index.json      # walks public mirrors; read-only, can take hours cold
//   node tools/voa-coverage.mjs --index tac-index.json [--budget 512] [--json voa-coverage.json]
//   node tools/voa-coverage.mjs --index tac-index.json --inventory fastbridge-lp-inventory.json   # one provider's notes
//
// For every unspent TAC note the reflection does not track (the index's `untracked` rows) it reports:
//   - today: bridgeable (history reaches the etch by transfers, at most 255 of them) or not, and why;
//   - with checkpoints: every history that reaches the etch by transfers becomes bridgeable once its transfers are
//     ingested, whatever its length; a history through a pool, farm, shielded-pool or cross-out output still does not
//     (such a history may still be recovered if that output was tracked when it was spent, through the frontier hook:
//     the index cannot see historical tracking, so that upside is not counted here);
//   - the one-time catch-up: the distinct transfers behind all recoverable notes (each ingested once, shared ancestry
//     counted once), and the batches that takes at --budget transfers per batch.
// Counts are of notes. Amounts are hidden on Bitcoin, so no value share is computed.
//
// --inventory reads the file tools/fastbridge-lp-inventory.mjs writes ($TMPDIR/fastbridge-lp-inventory.json: an array of
// { txid, vout, amount, cls, ... }) and adds a `provider` section for that provider's notes. It does not classify notes again:
// that file's `cls` (the live trace's answer) stands, and a cls that tool does not write is refused. It looks only at the notes
// classed 'too long' and asks the index which of them a successor generation's checkpoints could recover (a history that reaches
// the etch by transfers, over the limit, with no generation-bound note or transfer) and what that would take.
// Privacy: the provider section is aggregate only (counts, sums, workload), and no outpoint from the inventory is printed or
// written. The summed amount is the operator's own figure, as that file holds it, never inferred; it is still sensitive, so treat
// the output as the operator's private data. The population-wide --json file still lists the index's public recoverable
// outpoints, as it always has: the complete output is not anonymous.
// Snapshot: candidates are judged against the index as of its timestamp and attested height, not against live, verified unspent
// inventory. Nothing here is possible today: it is a projection for a successor generation that wires docs/STUCK-TAC-VOA.md §6.

import { readFileSync, writeFileSync, statSync } from 'node:fs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const INDEX = arg('--index', 'tac-index.json');
const BUDGET = Number(arg('--budget', '512'));
const OUT = arg('--json', null);
const INVENTORY = arg('--inventory', null);
const MAX_INVENTORY = 100000; // notes; a provider's file is in the hundreds
const MAX_INVENTORY_BYTES = 32 * 1024 * 1024; // checked before the file is read
// Every cls tools/fastbridge-lp-inventory.mjs writes; anything else is refused.
const INVENTORY_CLASSES = new Set(['bridgeable', 'shielded-pool exit', 'arrived from Ethereum', 'pool/farm trade', 'other', 'too long', 'unknown']);
const OP_BOUND = 0x39; // a generation-bound transfer: never a VOA entry, and not one the DAG parser reads
// SP1 execution cycles, millions, per operation (docs/STUCK-TAC-VOA.md §11.2): a projection, not a proving cost.
const CYCLES = { transfer: 2.4764, insert: 0.9857, anchor: 0.5021 };
const ETCH = 'e2d10be19c2b73b86e14be99dc237a3d999ba3dfbe6f3e3714590acee2ca481e';
const LIMIT = 255; // the bridge's source-history limit today (the guest's 256, less the move)

const idx = JSON.parse(readFileSync(INDEX, 'utf8'));
if (!idx || !Array.isArray(idx.untracked) || !idx.transfers) throw new Error(`${INDEX} is not a tac-history-index output`);
const transfers = idx.transfers;

// The distinct transfers behind a note, back to the etch, exactly as tac-history-index's history() walks them.
function closure(id) {
  const seen = new Set(), stack = [id.split(':')[0]];
  while (stack.length) {
    const txid = stack.pop();
    if (txid === ETCH || seen.has(txid)) continue;
    const t = transfers[txid];
    if (!t || t.kind !== 'cxfer') continue; // the index already marks such a history unprovable
    seen.add(txid);
    for (const i of t.ins || []) stack.push(i.split(':')[0]);
  }
  return seen;
}

const rows = idx.untracked;
const today = { bridgeable: 0, overLimit: 0, unprovable: 0 };
const why = {};
const union = new Set();
let maxHops = 0;
const recoverable = [];
for (const r of rows) {
  if (!r.provable) { today.unprovable++; why[r.why || 'unknown'] = (why[r.why || 'unknown'] || 0) + 1; continue; }
  if (r.hops <= LIMIT) today.bridgeable++; else today.overLimit++;
  const c = closure(r.id);
  if (c.size !== r.hops) throw new Error(`closure mismatch for ${r.id}: ${c.size} vs index ${r.hops}`);
  for (const x of c) union.add(x);
  maxHops = Math.max(maxHops, r.hops);
  recoverable.push(r.id);
}
const summary = {
  index: INDEX,
  indexedAt: idx.summary && idx.summary.at,
  attestedHeight: idx.summary && idx.summary.attestedHeight,
  untrackedNotes: rows.length,
  today: { ...today, note: `bridgeable = reaches the etch by transfers in at most ${LIMIT}` },
  withCheckpoints: {
    bridgeable: today.bridgeable + today.overLimit,
    stillUnprovable: today.unprovable,
    unprovableBy: why,
  },
  oneTimeCatchUp: {
    distinctTransfers: union.size,
    batchesAtBudget: Math.ceil(union.size / BUDGET),
    batchesNote: 'a lower bound: ceil(distinct transfers / budget); checkpoints must follow the ancestry\'s dependency order, so a real schedule may need more',
    budgetPerBatch: BUDGET,
    deepestHistory: maxHops,
  },
  afterCatchUp: 'every recoverable note, once its history is ingested, is itself in the VOA: its burn is one anchor (the note) plus the move',
  notMeasured: [
    'value share (amounts are hidden on Bitcoin)',
    'recovery of unprovable histories through the frontier hook (needs historical tracking, which the index does not hold)',
    'population-wide pool-exit recovery (Appendix A implements native research, but successor integration and current unspent coverage remain unmeasured)',
  ],
};
if (INVENTORY) summary.provider = providerSection(INVENTORY);
console.log(JSON.stringify(summary, null, 2));
if (OUT) writeFileSync(OUT, JSON.stringify({ summary, recoverable }, null, 1));

// One provider's notes (tools/fastbridge-lp-inventory.mjs output). Fails closed on anything malformed or repeated.
function providerSection(file) {
  const bytes = statSync(file).size;
  if (bytes > MAX_INVENTORY_BYTES) throw new Error(`${file}: ${bytes} bytes is over the ${MAX_INVENTORY_BYTES} this reads`);
  const inv = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(inv)) throw new Error(`${file}: expected the array tools/fastbridge-lp-inventory.mjs writes`);
  if (inv.length > MAX_INVENTORY) throw new Error(`${file}: ${inv.length} notes is over the ${MAX_INVENTORY} this reads`);
  const ids = new Set(), byClass = new Map();
  for (const [i, n] of inv.entries()) {
    const where = `${file}: entry ${i}`;
    if (!n || typeof n !== 'object') throw new Error(`${where} is not an object`);
    if (typeof n.txid !== 'string' || !/^[0-9a-f]{64}$/.test(n.txid)) throw new Error(`${where}: txid is not 64 lowercase hex`);
    if (!Number.isInteger(n.vout) || n.vout < 0 || n.vout > 0xffffffff) throw new Error(`${where}: vout is not an output index`);
    if (n.amount != null && !(typeof n.amount === 'string' && /^\d{1,30}$/.test(n.amount))) throw new Error(`${where}: amount is not a whole number of base units`);
    if (typeof n.cls !== 'string' || !INVENTORY_CLASSES.has(n.cls)) throw new Error(`${where}: cls is not one tools/fastbridge-lp-inventory.mjs writes`);
    const id = `${n.txid}:${n.vout}`;
    if (ids.has(id)) throw new Error(`${where}: the same note appears twice`);
    ids.add(id);
    byClass.set(n.cls, (byClass.get(n.cls) || 0) + 1);
  }
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  const out = { candidates: 0, notCandidates: new Map() };
  const skip = (k) => out.notCandidates.set(k, (out.notCandidates.get(k) || 0) + 1);
  const own = new Set();
  let sumHops = 0, amount = 0n, withAmount = 0;
  for (const n of inv) {
    if (n.cls !== 'too long') continue;
    const r = rowOf.get(`${n.txid}:${n.vout}`);
    if (!r) { skip('not an unspent untracked note in this index (spent, tracked, newer than the index, or unknown)'); continue; }
    if (!r.provable) { skip('history leaves the transfer graph in this index'); continue; }
    if (r.hops <= LIMIT) { skip(`index counts at most ${LIMIT} transfers (the trace and the index disagree; recheck the note)`); continue; }
    if (r.bound) { skip('generation-bound note: never a VOA entry'); continue; }
    const c = closure(r.id);
    if ([...c].some((x) => transfers[x].op === OP_BOUND)) { skip('history includes a generation-bound transfer'); continue; }
    out.candidates++;
    sumHops += r.hops;
    for (const x of c) own.add(x);
    if (n.amount != null) { amount += BigInt(n.amount); withAmount++; }
  }
  let outputs = 0;
  for (const x of own) outputs += (transfers[x].outs || []).length;
  const mc = (own.size * CYCLES.transfer + outputs * CYCLES.insert) / 1e3;
  const sorted = (m) => Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : 1)));
  return {
    snapshot: {
      indexedAt: (idx.summary && idx.summary.at) ?? null,
      attestedHeight: (idx.summary && idx.summary.attestedHeight) ?? null,
      note: 'candidates are judged against this index snapshot, not against live, verified unspent inventory: recheck before relying on them',
    },
    privacy: 'aggregate only: no outpoint from the inventory is printed or written. The summed amount is the operator\'s own and sensitive. The --json file\'s population list still holds the index\'s public outpoints.',
    inventory: { notes: inv.length, byClass: sorted(byClass), note: 'cls as tools/fastbridge-lp-inventory.mjs wrote it (the live trace); not re-classified here' },
    voaCandidates: {
      notes: out.candidates,
      operatorAmount: { baseUnits: amount.toString(), notesWithAmount: withAmount, note: 'summed from the inventory file as the operator supplied it; never inferred' },
      notCandidates: sorted(out.notCandidates),
    },
    workload: {
      transfersSummedPerNote: sumHops,
      distinctTransfers: own.size,
      sharedAncestryReduction: sumHops ? Number((1 - own.size / sumHops).toFixed(4)) : 0,
      voaInserts: outputs,
      checkpointsAtLeast: Math.ceil(own.size / 256),
      batchesAtLeast: Math.ceil(own.size / BUDGET),
      projectedExecutionCyclesB: Number(mc.toFixed(2)),
      marginalBurnCyclesM: Number((CYCLES.anchor + CYCLES.transfer).toFixed(2)),
      marginalBurnNote: 'the marginal execution cycles of one burn once its history is ingested (one anchor plus the move); excludes per-execution setup (about 15M, shared by a batch), header verification and other unmeasured overhead',
      note: 'a projection from per-operation SP1 execution cycles (docs/STUCK-TAC-VOA.md §11.2): not a measured aggregate, not a proving cost, and the verify part is a lower bound (multi-input, multi-output transfers unmeasured). Checkpoints and batches are lower bounds (256 transfers per checkpoint; the batch budget is an estimate, not a proven bound). Anchors at chunk boundaries and header chains are left out.',
    },
    availability: 'none today: recovery needs a successor generation that wires docs/STUCK-TAC-VOA.md §6; until then these notes stay on Bitcoin',
  };
}
