// The board keeps the records of finished jobs in memory for PROVER_BOARD.doneMs after it reads them: a pass over the pending list (every community ask that the last look does not
// answer) read every job on it, and an hour of proofs leaves dozens of finished ones there. Only a job that is over is kept, a write or a delete of it forgets it, a read gives a copy,
// and what the board answers is the same with the cache as without.   node --test tests/prover-board-done-cache.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeProverBoard, newBoardMemory, PROVER_BOARD, proverBoardConfig } from '../worker/src/prover-board.js';

const store = () => {
  const m = new Map(), days = new Map(); let pend = [], ws = {}, trouble = {}; const calls = { getJob: 0, ids: [] };
  return { calls, raw: m,
    getDay: async (d) => (days.has(d) ? JSON.parse(days.get(d)) : null), putDay: async (d, r) => { days.set(d, JSON.stringify(r)); },
    getPending: async () => pend.slice(), putPending: async (ids) => { pend = ids.slice(); },
    getJob: async (id) => { calls.getJob++; calls.ids.push(id); return m.has(id) ? JSON.parse(m.get(id)) : null; }, putJob: async (id, j) => { m.set(id, JSON.stringify(j)); }, deleteJob: async (id) => { m.delete(id); },
    getWorkers: async () => JSON.parse(JSON.stringify(ws)), putWorkers: async (w) => { ws = JSON.parse(JSON.stringify(w)); },
    getTrouble: async () => ({ ...trouble }), putTrouble: async (x) => { trouble = { ...x }; } };
};
const stdin = (n) => Buffer.from('program input ' + n).toString('base64');
const guest = { name: 'alice', classes: ['public'] }, tacit = { name: 'tacit-a5000', classes: ['private', 'public'] };
let t = 5_000_000;
const now = () => t;
const post = (b, n, o = {}) => b.post({ class: 'public', stdin: stdin(n), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 3600, ...o });
const prove = async (b, jobId) => { const c = await b.claim({ worker: tacit, classes: ['public'] }); assert.equal(c.jobId, jobId); return b.result({ worker: tacit, jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) }); };

test('finished jobs are read from storage once, then from memory until doneMs; open jobs are read every time', async () => {
  const st = store(), mem = newBoardMemory();
  const b = () => makeProverBoard({ storage: st, now, memory: mem });
  const ids = [];
  for (let i = 0; i < 5; i++) { const { jobId } = await post(b(), i); ids.push(jobId); await prove(b(), jobId); }
  const open = (await post(b(), 99)).jobId;
  mem.done.clear(); st.calls.getJob = 0; st.calls.ids = [];
  await b().status(ids[0]);
  assert.equal(st.calls.getJob, 1, 'the first read of a finished job goes to storage');
  await b().status(ids[0]); await b().status(ids[0]);
  assert.equal(st.calls.getJob, 1, 'the next reads do not');
  st.calls.getJob = 0;
  for (let i = 0; i < 20; i++) await b().status(open);
  assert.equal(st.calls.getJob, 20, 'a queued job is read every time');
  const s = await b().summary();                       // a pass over the whole list
  st.calls.getJob = 0;
  await b().summary(); await b().summary();
  const perSummary = st.calls.getJob / 2;
  assert.ok(perSummary <= 1 + 1, `a summary reads about the open jobs only (${perSummary} reads for 5 finished and 1 queued)`);
  assert.equal(s.proved, 5);
  t += PROVER_BOARD.doneMs + 1;
  st.calls.getJob = 0;
  await b().status(ids[0]);
  assert.equal(st.calls.getJob, 1, 'past doneMs it is read again');
  assert.ok(mem.doneStats.hits > 0 && mem.done.size > 0, 'and the board says it holds some');
});

test('a write or a delete of a job forgets the record, and a copy handed out cannot change the held one', async () => {
  const st = store(), mem = newBoardMemory();
  const b = () => makeProverBoard({ storage: st, now, memory: mem });
  const { jobId } = await post(b(), 1); await prove(b(), jobId);
  await b().status(jobId);
  const held = mem.done.get(jobId);
  assert.ok(held, 'kept once it is over');
  // the same input posted again after it finished is a new job under the same id: the held record must not answer for it
  const again = await post(b(), 1);
  assert.equal(again.jobId, jobId); assert.equal(again.status, 'queued');
  assert.equal((await b().status(jobId)).status, 'queued', 'the write forgot the finished record');
  await prove(b(), jobId);
  assert.equal((await b().status(jobId)).status, 'proved');
  // a copy: changing what a read gave does not change the next read
  const board = b(), j = await board.status(jobId);
  j.status = 'tampered'; j.worker = 'nobody';
  assert.equal((await b().status(jobId)).status, 'proved');
  assert.equal((await b().status(jobId)).worker, 'tacit-a5000');
});

test('a write that comes in while a record is being read keeps it out of memory', async () => {
  const st = store(), mem = newBoardMemory();
  const b = () => makeProverBoard({ storage: st, now, memory: mem });
  const { jobId } = await post(b(), 1); await prove(b(), jobId);
  mem.done.clear();
  const real = st.getJob; let release;
  const gate = new Promise((r) => { release = r; });
  st.getJob = async (id) => { const j = await real(id); await gate; return j; };
  const slow = b().status(jobId);
  await new Promise((r) => setTimeout(r, 5));
  mem.epoch++;                                          // a write to some job, as another request's would
  release();
  await slow;
  assert.equal(mem.done.has(jobId), false, 'not kept: it may be older than that write');
});

test('doneMs 0 turns the cache off, the config reads PROVER_BOARD_DONE_MS, and the memory is bounded', async () => {
  const st = store(), mem = newBoardMemory();
  const b = makeProverBoard({ storage: st, now, memory: mem, cfg: { ...PROVER_BOARD, doneMs: 0 } });
  const { jobId } = await post(b, 1); await prove(b, jobId);
  st.calls.getJob = 0;
  for (let i = 0; i < 5; i++) await b.status(jobId);
  assert.equal(st.calls.getJob, 5); assert.equal(mem.done.size, 0);
  assert.equal(proverBoardConfig({}).doneMs, 60_000);
  assert.deepEqual(['0', '5000', 'x', '-3'].map((v) => proverBoardConfig({ PROVER_BOARD_DONE_MS: v }).doneMs), [0, 5000, 60_000, 60_000]);
  const raw = store(), m2 = newBoardMemory();
  const big = makeProverBoard({ storage: raw, now, memory: m2 });
  for (let i = 0; i < 40; i++) { raw.raw.set('pb_x' + i, JSON.stringify({ id: 'pb_x' + i, status: 'proved', endedAt: t })); await big.status('pb_x' + i); }
  assert.equal(m2.done.size, 40);
});

test('the same answers with the cache and without, over a mixed history of posts, claims, results, lapsed leases and cancels', async () => {
  const mk = (doneMs) => { const st = store(), mem = newBoardMemory(); return { st, mem, b: () => makeProverBoard({ storage: st, now, memory: mem, cfg: { ...PROVER_BOARD, doneMs } }) }; };
  const A = mk(PROVER_BOARD.doneMs), B = mk(0);
  const both = async (f) => { const a = await f(A.b()), b = await f(B.b()); assert.deepEqual(a, b); return a; };
  const ids = [];
  let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  for (let step = 0; step < 120; step++) {
    t += Math.floor(rnd() * 90_000);
    const k = rnd(), n = Math.floor(rnd() * 12), who = rnd() < 0.5 ? tacit : guest, id = ids.length ? ids[Math.floor(rnd() * ids.length)] : null;     // drawn once: both boards get the same step
    if (k < 0.3) { const r = await both((b) => post(b, n)); if (!ids.includes(r.jobId)) ids.push(r.jobId); }
    else if (k < 0.55) await both((b) => b.claim({ worker: who, classes: ['public'] }).catch((e) => String(e.message)));
    else if (k < 0.7 && id) await both((b) => b.result({ worker: tacit, jobId: id, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) }).catch((e) => String(e.message)));
    else if (k < 0.8 && id) await both((b) => (b.cancel ? b.cancel(id) : null));
    for (const id of ids.slice(-6)) await both((b) => b.status(id));
    const sa = await A.b().summary(), sb = await B.b().summary();
    for (const x of [sa, sb]) { delete x.asks; delete x.done; }
    assert.deepEqual(sa, sb, `summary at step ${step}`);
  }
  assert.ok(A.mem.doneStats.hits > 0, 'the cache did serve reads in this history');
  assert.ok(A.st.calls.getJob < B.st.calls.getJob, `and read storage less (${A.st.calls.getJob} against ${B.st.calls.getJob})`);
});
