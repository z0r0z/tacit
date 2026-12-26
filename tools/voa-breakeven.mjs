#!/usr/bin/env node
// When does checkpointing pay for itself? docs/STUCK-TAC-VOA.md §11.5. Offline and read-only: reads the output of
// tools/tac-history-index.mjs and prints aggregate rows only (no outpoints, no addresses).
//
//   node tools/voa-breakeven.mjs --index tac-index.json
//
// For the untracked notes bridgeable today (history reaches the etch by at most 255 transfers), burned one at a time
// in a given order, each at most once, it compares cumulative SP1 execution cycles for the same burn on both paths.
// A bridge burn-deposit burns the output of the holder's move transfer (the page's 256 = 255 of history + the move),
// so both paths verify that move:
//   today  etch + (h + 1) transfers                         per burn: the source note's whole history, then the move
//   eager  ingest the union of all histories first; per burn: one anchor (the source note, now in the VOA) + the move
//   lazy   per burn: ingest the transfers no earlier burn ingested (anchored where they meet ingested ones), then the
//          same anchor + move
// For each strategy it reports the first burn at which today's cumulative cost reaches the strategy's, and the
// sustained crossing: the first burn from which today's cumulative cost stays at or above it for every later burn.
// Costs are the per-operation measurements in §11.2; transfer and output counts come from the index. These are
// projections, not measurements.
// Setup assumptions: S1 checkpoints ride batches that are proven anyway; S2 every catch-up batch (eager) or lazy
// checkpoint is its own proof (setup + etch); S3 every burn is its own proof (setup on both sides).
// vm scales the per-transfer verify cost, for the unmeasured multi-input, multi-output overhead (§11.7).

import { readFileSync } from 'node:fs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const idx = JSON.parse(readFileSync(arg('--index', 'tac-index.json'), 'utf8'));
if (!idx || !Array.isArray(idx.untracked) || !idx.transfers) throw new Error('not a tac-history-index output');
const T = idx.transfers;
const ETCH = 'e2d10be19c2b73b86e14be99dc237a3d999ba3dfbe6f3e3714590acee2ca481e';
const BUDGET = 512;
// SP1 execution cycles, millions (contracts/sp1/confidential/provenance-voa/bench/results-2026-12-03.jsonl).
const M = { dag: 2.4415, dagv: 2.4764, fold: 0.9857, etch: 2.3428, anchor: 0.5021, setup: 15.057, header: 0.0037 };

function closure(txid) {
  const seen = new Set(), st = [txid];
  while (st.length) {
    const x = st.pop();
    if (x === ETCH || seen.has(x)) continue;
    const t = T[x];
    if (!t || t.kind !== 'cxfer') continue;
    seen.add(x);
    for (const i of t.ins || []) st.push(i.split(':')[0]);
  }
  return seen;
}
const notes = idx.untracked.filter((r) => r.provable && r.hops <= 255).map((r) => {
  const p = r.id.split(':')[0];
  return { h: r.hops, ht: r.h, S: closure(p) };
});
const U = new Set();
for (const n of notes) for (const x of n.S) U.add(x);
const outs = (x) => (T[x].outs || []).length;

function rng(seed) { let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32; }
function order(kind, seed) {
  const a = notes.slice();
  if (kind === 'random') { const r = rng(seed); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } }
  if (kind === 'oldest') a.sort((x, y) => x.ht - y.ht);
  if (kind === 'newest') a.sort((x, y) => y.ht - x.ht);
  if (kind === 'shallowest') a.sort((x, y) => x.h - y.h);
  if (kind === 'deepest') a.sort((x, y) => y.h - x.h);
  return a;
}
function run(seq, S, vm) {
  const dag = M.dag * vm, dagv = M.dagv * vm, per = S === 'S3' ? M.setup : 0;
  const ingest = (x) => dagv + outs(x) * M.fold + M.header;
  let eager = 0;
  for (const x of U) eager += ingest(x);
  if (S === 'S2') eager += Math.ceil(U.size / BUDGET) * (M.setup + M.etch);
  let today = 0, lazy = 0;
  const dE = [], dL = []; // today's cumulative minus each strategy's, after each burn
  const seen = new Set();
  seq.forEach((n) => {
    today += M.etch + (n.h + 1) * (dag + M.header) + per;
    const burn = M.anchor + dagv + M.header + per;
    eager += burn;
    let c = burn;
    const fresh = [...n.S].filter((x) => !seen.has(x));
    if (fresh.length) {
      for (const x of fresh) { c += ingest(x); for (const i of T[x].ins || []) if (seen.has(i.split(':')[0])) c += M.anchor; }
      if (S === 'S2') c += M.setup + M.etch;
      for (const x of fresh) seen.add(x);
    }
    lazy += c;
    dE.push(today - eager);
    dL.push(today - lazy);
  });
  const first = (d) => { const i = d.findIndex((x) => x >= 0); return i < 0 ? null : i + 1; };
  const sustained = (d) => { let i = d.length; while (i > 0 && d[i - 1] >= 0) i--; return i === d.length ? null : i + 1; };
  const crossings = (d) => { let c = 0; for (let i = 1; i < d.length; i++) if ((d[i - 1] >= 0) !== (d[i] >= 0)) c++; return c; };
  return {
    eagerFirst: first(dE), eagerSustained: sustained(dE), lazyFirst: first(dL), lazySustained: sustained(dL), lazySignChanges: crossings(dL),
    todayB: +(today / 1e3).toFixed(1), eagerB: +(eager / 1e3).toFixed(1), lazyB: +(lazy / 1e3).toFixed(1),
  };
}

console.log(JSON.stringify({ notes: notes.length, distinctTransfers: U.size, sumHops: notes.reduce((s, n) => s + n.h, 0) }));
for (const vm of [1, 1.5, 2]) for (const S of ['S1', 'S2', 'S3']) {
  for (const kind of ['oldest', 'newest', 'shallowest', 'deepest']) console.log(JSON.stringify({ vm, S, order: kind, ...run(order(kind), S, vm) }));
  const rs = [];
  for (let s = 1; s <= 25; s++) rs.push(run(order('random', s), S, vm));
  const q = (f) => { const v = rs.map(f).sort((a, b) => a - b); return [v[0], v[12], v[24]]; };
  console.log(JSON.stringify({ vm, S, order: 'random x25 (min/median/max)', eagerFirst: q((r) => r.eagerFirst), eagerSustained: q((r) => r.eagerSustained),
    lazyFirst: q((r) => r.lazyFirst), lazySustained: q((r) => r.lazySustained), lazySignChanges: q((r) => r.lazySignChanges), eagerB: q((r) => r.eagerB), lazyB: q((r) => r.lazyB) }));
}
