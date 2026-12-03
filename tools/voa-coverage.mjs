#!/usr/bin/env node
// What verified-outpoint anchors and provenance checkpoints (docs/STUCK-TAC-VOA.md) would recover, measured on the
// TAC transfer graph that tools/tac-history-index.mjs writes. Offline and read-only: it reads that file and nothing else.
//
//   node tools/tac-history-index.mjs --out tac-index.json      # walks public mirrors; read-only, can take hours cold
//   node tools/voa-coverage.mjs --index tac-index.json [--budget 512] [--json voa-coverage.json]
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

import { readFileSync, writeFileSync } from 'node:fs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const INDEX = arg('--index', 'tac-index.json');
const BUDGET = Number(arg('--budget', '512'));
const OUT = arg('--json', null);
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
    budgetPerBatch: BUDGET,
    deepestHistory: maxHops,
  },
  afterCatchUp: 'every recoverable note burns with a DAG of its own producing transfer, anchored at that transfer\'s inputs (plus the move)',
  notMeasured: [
    'value share (amounts are hidden on Bitcoin)',
    'recovery of unprovable histories through the frontier hook (needs historical tracking, which the index does not hold)',
    'pool exits recovered by a pool fold (appendix A, not implemented)',
  ],
};
console.log(JSON.stringify(summary, null, 2));
if (OUT) writeFileSync(OUT, JSON.stringify({ summary, recoverable }, null, 1));
