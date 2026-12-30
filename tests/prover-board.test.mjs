// The prover board (worker/src/prover-board.js) and its routes: the relay posts and reads jobs with the box token, a worker
// claims and answers with its own token for its classes, a lease that lapses re-opens the job, a cancelled job ignores a
// late result, the summary carries no inputs; the Ethereum-state program goes only to a trusted worker that says it proves
// it, and its compressed proof is kept apart from the job. Run: node --test tests/prover-board.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { makeProverBoard, parseWorkerTokens, workerOf, proverBoardConfig, goesByRecord, goesByDraw, drawWinner, PROVER_BOARD } from '../worker/src/prover-board.js';
import worker from '../worker/src/index.js';

const store = () => {
  const m = new Map(), days = new Map(); let pend = [], ws = {}, trouble = {};
  return { getDay: async (d) => (days.has(d) ? JSON.parse(days.get(d)) : null), putDay: async (d, r) => { days.set(d, JSON.stringify(r)); }, getPending: async () => pend.slice(), putPending: async (ids) => { pend = ids.slice(); }, getJob: async (id) => (m.has(id) ? JSON.parse(m.get(id)) : null), putJob: async (id, j) => { m.set(id, JSON.stringify(j)); }, getWorkers: async () => JSON.parse(JSON.stringify(ws)), putWorkers: async (w) => { ws = JSON.parse(JSON.stringify(w)); },
    getTrouble: async () => ({ ...trouble }), putTrouble: async (x) => { trouble = { ...x }; } };
};
const stdin = Buffer.from('program input bytes').toString('base64');
let t = 1_000_000;
const now = () => t;
const tacit = { name: 'tacit-a5000', classes: ['private', 'public'] };
const guest = { name: 'alice', classes: ['public'] };

test('tokens: name:token[:classes]; short tokens are ignored; a bearer names its worker', () => {
  const raw = 'tacit-a5000:aaaaaaaaaaaaaaaaaaaa:private+public, alice:bbbbbbbbbbbbbbbbbbbb, bad:short, eve:cccccccccccccccccccc:secret';
  assert.deepEqual(parseWorkerTokens(raw), [{ name: 'tacit-a5000', token: 'aaaaaaaaaaaaaaaaaaaa', classes: ['private', 'public', 'eth-state'] }, { name: 'alice', token: 'bbbbbbbbbbbbbbbbbbbb', classes: ['public'] }, { name: 'eve', token: 'cccccccccccccccccccc', classes: ['public'] }], 'a token trusted with private work may prove the Ethereum-state input');
  assert.deepEqual(workerOf('Bearer bbbbbbbbbbbbbbbbbbbb', raw), { name: 'alice', classes: ['public'] });
  assert.equal(workerOf('Bearer bbbbbbbbbbbbbbbbbbbc', raw), null);
  assert.equal(workerOf('', raw), null);
  assert.equal(workerOf('Bearer aaaaaaaaaaaaaaaaaaaa', ''), null);
});

test('post, claim by class, result, status; the same input is one job; a worker without the class never sees it', async () => {
  const b = makeProverBoard({ storage: store(), now });
  const { jobId, status } = await b.post({ class: 'private', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600, label: 'wrap' });
  assert.equal(status, 'queued');
  assert.deepEqual(await b.post({ class: 'private', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 }), { jobId, status: 'queued', deduped: true });
  assert.equal(await b.claim({ worker: guest, classes: ['public'] }), null, 'a public-only worker is not offered a private job');
  assert.equal(await b.claim({ worker: guest, classes: ['private'] }), null, 'nor can it ask for the class');
  const job = await b.claim({ worker: tacit, classes: ['private', 'public'] });
  assert.equal(job.jobId, jobId); assert.equal(job.stdin, stdin); assert.equal(job.label, 'wrap'); assert.equal(job.leaseUntil, now() + PROVER_BOARD.leaseMs);
  assert.equal((await b.status(jobId)).status, 'claimed');
  assert.equal(await b.claim({ worker: tacit, classes: ['private'] }), null, 'nothing else is queued');
  const r = await b.result({ worker: guest, jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) });
  assert.equal(r.ok, false, 'another worker cannot answer for it');
  assert.deepEqual(await b.result({ worker: tacit, jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) }), { ok: true, status: 'proved' });
  const st = await b.status(jobId);
  assert.equal(st.status, 'proved'); assert.equal(st.worker, 'tacit-a5000'); assert.equal(st.proof, '0x' + '22'.repeat(260)); assert.equal(st.stdin, undefined, 'the status never carries the input');
  const sum = await b.summary();
  assert.equal(sum.proved, 1); assert.equal(sum.workers[0].name, 'tacit-a5000'); assert.equal(sum.workers[0].proved, 1);
  assert.equal(JSON.stringify(sum).includes(stdin), false);
  assert.deepEqual(await b.post({ class: 'private', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 }), { jobId, status: 'queued' }, 'once finished, the same input can be posted again');
});

test('a lapsed lease re-opens the job for the next claim; a cancelled job takes no late result; a bad proof counts against its worker', async () => {
  const b = makeProverBoard({ storage: store(), now });
  const { jobId } = await b.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 3600 });
  assert.equal((await b.claim({ worker: guest, classes: ['public'] })).jobId, jobId);
  t += PROVER_BOARD.leaseMs + 1;
  assert.equal((await b.status(jobId)).status, 'queued', 'read as queued once the lease lapsed');
  const again = await b.claim({ worker: tacit, classes: ['public'] });
  assert.equal(again.jobId, jobId);
  assert.equal((await b.result({ worker: guest, jobId, error: 'late' })).ok, false, 'the worker that lost the lease cannot answer');
  assert.deepEqual(await b.cancel({ jobId, reason: 'bad' }), { ok: true, status: 'cancelled' });
  assert.equal((await b.result({ worker: tacit, jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(100) })).ok, false);
  const sum = await b.summary();
  assert.equal(sum.workers.find((w) => w.name === 'tacit-a5000').bad, 1);
  assert.equal(sum.workers.find((w) => w.name === 'tacit-a5000').lastBadSeconds, 0, 'when the last refusal was, so the monitor warns on a new one, not the lifetime count');
  assert.equal(sum.workers.find((w) => w.name === 'alice').lastBadSeconds, null);
  t += 90_000;
  assert.equal((await b.summary()).workers.find((w) => w.name === 'tacit-a5000').lastBadSeconds, 90);
  assert.equal((await b.status(jobId)).lapsed, 1);
  // A job past its deadline is expired, not offered.
  const late = await b.post({ class: 'public', stdin: Buffer.from('other').toString('base64'), cycleLimit: 1, gasLimit: 1, deadline: now() / 1000 + 1 });
  t += 2000;
  assert.equal(await b.claim({ worker: guest, classes: ['public'] }), null);
  assert.equal((await b.status(late.jobId)).status, 'expired');
  await assert.rejects(b.post({ class: 'secret', stdin, cycleLimit: 1, gasLimit: 1, deadline: now() / 1000 + 10 }), /class must be/);
  await assert.rejects(b.post({ class: 'public', stdin: 'not base64!', cycleLimit: 1, gasLimit: 1, deadline: now() / 1000 + 10 }), /base64/);
  await assert.rejects(b.post({ class: 'public', stdin, cycleLimit: 1, gasLimit: 1, deadline: now() / 1000 - 10 }), /deadline/);
});

test('the input leaves the record the moment a job ends, and the record leaves storage once it leaves the list', async () => {
  const st = store();
  const deleted = [];
  st.deleteJob = async (id) => { deleted.push(id); };
  const b = makeProverBoard({ storage: st, now });
  const { jobId } = await b.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  await b.claim({ worker: guest, classes: ['public'] });
  assert.equal((await st.getJob(jobId)).stdin, stdin, 'claimed: the worker still needs it');
  await b.result({ worker: guest, jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(100) });
  assert.equal((await st.getJob(jobId)).stdin, null, 'proved: dropped');
  const c = await b.post({ class: 'public', stdin: Buffer.from('two').toString('base64'), cycleLimit: 1, gasLimit: 1, deadline: now() / 1000 + 600 });
  await b.cancel({ jobId: c.jobId });
  assert.equal((await st.getJob(c.jobId)).stdin, null, 'cancelled: dropped');
  t += PROVER_BOARD.keepMs + 1;
  await b.summary(); await b.post({ class: 'public', stdin: Buffer.from('three').toString('base64'), cycleLimit: 1, gasLimit: 1, deadline: now() / 1000 + 600 });
  assert.ok(deleted.includes(jobId) && deleted.includes(c.jobId), 'kept long enough, then deleted from storage');
});

test('a sealed job is offered only to the worker it is sealed to; keys ride on the summary; the sealed input leaves the record when the job ends', async () => {
  const st = store();
  const b = makeProverBoard({ storage: st, now });
  const pub = '0x02' + 'ab'.repeat(32);
  await b.claim({ worker: tacit, classes: ['private'], pubkey: pub });            // nothing queued, but the key is now known
  assert.equal((await b.summary()).workers.find((w) => w.name === 'tacit-a5000').pubkey, pub);
  const sealed = { worker: 'tacit-a5000', epk: '0x03' + 'cd'.repeat(32), iv: Buffer.alloc(12, 1).toString('base64'), ct: Buffer.alloc(40, 2).toString('base64') };
  const { jobId } = await b.post({ class: 'private', sealed, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  assert.equal((await b.status(jobId)).sealedTo, 'tacit-a5000');
  assert.equal(await b.claim({ worker: { name: 'other', classes: ['private'] }, classes: ['private'] }), null, 'another private worker is not offered it');
  const job = await b.claim({ worker: tacit, classes: ['private'] });
  assert.equal(job.jobId, jobId); assert.equal(job.stdin, null); assert.deepEqual(job.sealed, { epk: sealed.epk, iv: sealed.iv, ct: sealed.ct }, 'the worker gets the ciphertext, not the name');
  await b.result({ worker: tacit, jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(100) });
  assert.equal((await st.getJob(jobId)).sealed, null, 'dropped once proved');
  await assert.rejects(b.post({ class: 'private', sealed: { ...sealed, epk: '0x04' + 'cd'.repeat(32) }, cycleLimit: 1, gasLimit: 1, deadline: now() / 1000 + 600 }), /sealed must be/);
  await assert.rejects(b.post({ class: 'private', cycleLimit: 1, gasLimit: 1, deadline: now() / 1000 + 600 }), /stdin must be/);
});

test('a warming worker is counted as seen and takes nothing; its first real claim takes the job waiting for it', async () => {
  const b = makeProverBoard({ storage: store(), now });
  const { jobId } = await b.post({ class: 'private', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600, label: 'wrap' });
  assert.equal(await b.claim({ worker: tacit, classes: ['private'], warming: true }), null, 'a warming ping claims nothing');
  assert.equal((await b.status(jobId)).status, 'queued');
  const w = (await b.summary()).workers.find((x) => x.name === tacit.name);
  assert.ok(w && w.lastSeenSeconds <= 1, 'but the worker reads as seen, so the relay keeps posting here');
  assert.equal((await b.claim({ worker: tacit, classes: ['private'] })).jobId, jobId);
});

test('routes: box token for posting and reading, worker tokens for claiming and answering, the summary open to any page', async () => {
  const kv = () => { const m = new Map(); return { async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, String(v)); }, async delete(k) { m.delete(k); } }; };
  const env = { REGISTRY_KV: kv(), CONFIDENTIAL_BOX_TOKEN: 'box-token-box-token-box', PROVER_WORKER_TOKENS: 'gpu1:worker-token-worker-tok:private+public,alice:alice-token-alice-token' };
  const call = (path, init = {}) => worker.fetch(new Request(`https://api.tacit.finance${path}`, { ...init, headers: { Origin: 'https://some-page.example', ...(init.headers || {}) } }), env, { waitUntil() {} });
  const json = (o) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) });
  const box = { Authorization: 'Bearer box-token-box-token-box' };
  let r = await call('/prover/jobs', json({ class: 'private', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: Math.floor(Date.now() / 1000) + 600 }));
  assert.equal(r.status, 404, 'posting needs the box token');
  r = await call('/prover/jobs', { ...json({ class: 'private', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: Math.floor(Date.now() / 1000) + 600, label: 'wrap' }), headers: { 'content-type': 'application/json', ...box } });
  const posted = await r.json();
  assert.equal(r.status, 200); assert.equal(posted.ok, true); assert.equal(posted.status, 'queued');
  r = await call('/prover/claim', json({ classes: ['private'] }));
  assert.equal(r.status, 404, 'claiming needs a worker token');
  r = await call('/prover/claim', { ...json({ classes: ['private', 'public'] }), headers: { 'content-type': 'application/json', Authorization: 'Bearer alice-token-alice-token' } });
  assert.deepEqual(await r.json(), {}, 'a public-only worker gets nothing for a private job');
  r = await call('/prover/claim', { ...json({ classes: ['private', 'public'] }), headers: { 'content-type': 'application/json', Authorization: 'Bearer worker-token-worker-tok' } });
  const { job } = await r.json();
  assert.equal(job.jobId, posted.jobId); assert.equal(job.stdin, stdin);
  r = await call(`/prover/jobs?id=${posted.jobId}`, { headers: box });
  assert.equal((await r.json()).status, 'claimed');
  r = await call('/prover/result', { ...json({ jobId: job.jobId, publicValues: '0x' + 'ab'.repeat(64), proof: '0x' + 'cd'.repeat(260) }), headers: { 'content-type': 'application/json', Authorization: 'Bearer worker-token-worker-tok' } });
  assert.deepEqual(await r.json(), { ok: true, status: 'proved' });
  r = await call(`/prover/jobs?id=${posted.jobId}`, { headers: box });
  const st = await r.json();
  assert.equal(st.status, 'proved'); assert.equal(st.proof, '0x' + 'cd'.repeat(260)); assert.equal(st.worker, 'gpu1'); assert.equal('stdin' in st, false);
  r = await call('/prover/board');
  assert.equal(r.status, 200); assert.equal(r.headers.get('access-control-allow-origin'), '*'); assert.equal(r.headers.get('cache-control'), 'max-age=10');
  const sum = await r.json();
  assert.equal(sum.proved, 1); assert.equal(sum.workers[0].name, 'gpu1');
  r = await call('/prover/jobs/cancel', { ...json({ jobId: posted.jobId }), headers: { 'content-type': 'application/json', ...box } });
  assert.deepEqual(await r.json(), { ok: true, status: 'cancelled' });
  r = await call('/prover/jobs?id=nope', { headers: box });
  assert.equal(r.status, 404);
});

// ── The Ethereum-state program (eth_prove's input, proved compressed) ──
const ethJob = (over = {}) => ({ class: 'eth-state', program: 'eth-state', mode: 'compressed', stdin, cycleLimit: 3e9, gasLimit: 3e9, deadline: now() / 1000 + 600, label: 'eth-state', ...over });
const tacitEth = { name: 'tacit-a5000', classes: ['private', 'public', 'eth-state'] };
const bigProof = Buffer.alloc(1_300_000, 7).toString('base64');
const ETH_PV = '0x' + '5a'.repeat(448);

test('eth-state: the program fixes its class and mode; it cannot be sealed', async () => {
  const b = makeProverBoard({ storage: store(), now });
  await assert.rejects(b.post(ethJob({ class: 'public' })), /class is eth-state/);
  await assert.rejects(b.post(ethJob({ class: 'private' })), /class is eth-state/);
  await assert.rejects(b.post({ ...ethJob(), program: 'confidential' }), /class is private or public/);
  await assert.rejects(b.post(ethJob({ mode: 'groth16' })), /proved compressed/);
  await assert.rejects(b.post(ethJob({ program: 'other' })), /program must be one of/);
  await assert.rejects(b.post(ethJob({ stdin: undefined, sealed: { worker: 'tacit-a5000', epk: '0x02' + '11'.repeat(32), iv: Buffer.alloc(12).toString('base64'), ct: Buffer.alloc(40).toString('base64') } })), /only a confidential job can be sealed/);
  const cold = Buffer.alloc(2_022_672, 1).toString('base64'); // a cold start's input (34 sync-committee periods)
  assert.equal((await b.post(ethJob({ stdin: cold }))).status, 'queued', 'an eth-state input may run to 4 MiB');
  await assert.rejects(b.post({ class: 'private', stdin: cold, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 }), /at most 1048576 bytes/, 'a settle input keeps the 1 MiB cap');
  const { jobId } = await b.post(ethJob({ mode: undefined }));
  const st = await b.status(jobId);
  assert.equal(st.program, 'eth-state'); assert.equal(st.mode, 'compressed'); assert.equal(st.class, 'eth-state');
});

test('eth-state: offered only to a trusted token that says it proves the program; an older worker never sees it', async () => {
  const b = makeProverBoard({ storage: store(), now });
  const { jobId } = await b.post(ethJob());
  assert.equal(await b.claim({ worker: guest, classes: ['public', 'eth-state'], programs: ['confidential', 'eth-state'] }), null, 'a public-only token is not offered it');
  assert.equal(await b.claim({ worker: tacitEth, classes: ['private', 'public', 'eth-state'] }), null, 'a worker that names no programs proves the pool guest only');
  assert.equal(await b.claim({ worker: tacitEth, classes: ['private', 'public'], programs: ['confidential', 'eth-state'] }), null, 'nor one that does not ask for the class');
  const job = await b.claim({ worker: tacitEth, classes: ['private', 'public', 'eth-state'], programs: ['confidential', 'eth-state'] });
  assert.equal(job.jobId, jobId); assert.equal(job.program, 'eth-state'); assert.equal(job.mode, 'compressed'); assert.equal(job.stdin, stdin);
  const w = (await b.summary()).workers.find((x) => x.name === tacitEth.name);
  assert.deepEqual(w.programs, ['confidential', 'eth-state'], 'the summary says what the worker proves, for the relay to read');
});

test('eth-state: the compressed proof is base64 (hex and oversized are refused), kept apart from its job and dropped with it', async () => {
  const st = store();
  const proofs = new Map();
  Object.assign(st, { putProof: async (id, p) => { proofs.set(id, p); }, getProof: async (id) => proofs.get(id) ?? null, deleteProof: async (id) => { proofs.delete(id); }, deleteJob: async () => {} });
  const b = makeProverBoard({ storage: st, now });
  const { jobId } = await b.post(ethJob());
  await b.claim({ worker: tacitEth, classes: ['eth-state'], programs: ['eth-state'] });
  assert.equal((await b.result({ worker: tacitEth, jobId, publicValues: ETH_PV, proof: '0x' + 'cd'.repeat(260) })).ok, false, 'a groth16-style hex proof is not a compressed proof');
  assert.equal((await b.result({ worker: tacitEth, jobId, publicValues: ETH_PV, proof: Buffer.alloc(PROVER_BOARD.maxCompressedProofBytes + 1).toString('base64') })).ok, false, 'over the cap');
  assert.deepEqual(await b.result({ worker: tacitEth, jobId, publicValues: ETH_PV, proof: bigProof }), { ok: true, status: 'proved' });
  assert.equal(proofs.get(jobId), bigProof, 'stored under its own key');
  const raw = JSON.parse(JSON.stringify(await st.getJob(jobId)));
  assert.equal(raw.proof, null, 'the record every claim reads stays small');
  const s1 = await b.status(jobId);
  assert.equal(s1.status, 'proved'); assert.equal(s1.proof, bigProof); assert.equal(s1.publicValues, ETH_PV);
  t += PROVER_BOARD.keepMs + 1;
  await b.claim({ worker: tacitEth, classes: ['eth-state'], programs: ['eth-state'] });
  assert.equal(proofs.has(jobId), false, 'the proof leaves storage with its job');
});

test('eth-state: without separate proof storage the proof rides on the record', async () => {
  const b = makeProverBoard({ storage: store(), now });
  const { jobId } = await b.post(ethJob());
  await b.claim({ worker: tacitEth, classes: ['eth-state'], programs: ['eth-state'] });
  await b.result({ worker: tacitEth, jobId, publicValues: ETH_PV, proof: bigProof });
  assert.equal((await b.status(jobId)).proof, bigProof);
});

test('routes: an eth-state claim and its 1.7 MB answer through the API and its KV; the server lets the answer through', async () => {
  const kv = () => { const m = new Map(); return { m, async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, String(v)); }, async delete(k) { m.delete(k); } }; };
  const KV = kv();
  const env = { REGISTRY_KV: KV, CONFIDENTIAL_BOX_TOKEN: 'box-token-box-token-box', PROVER_WORKER_TOKENS: 'gpu1:worker-token-worker-tok:private+public,alice:alice-token-alice-token:public' };
  const call = (path, init = {}) => worker.fetch(new Request(`https://api.tacit.finance${path}`, { ...init, headers: { Origin: 'https://some-page.example', ...(init.headers || {}) } }), env, { waitUntil() {} });
  const json = (o, h = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(o) });
  const box = { Authorization: 'Bearer box-token-box-token-box' };
  let r = await call('/prover/jobs', json({ class: 'eth-state', program: 'eth-state', mode: 'compressed', stdin, cycleLimit: 3e9, gasLimit: 3e9, deadline: Math.floor(Date.now() / 1000) + 600, label: 'eth-state' }, box));
  const posted = await r.json();
  assert.equal(posted.ok, true);
  r = await call('/prover/claim', json({ classes: ['public', 'eth-state'], programs: ['eth-state'] }, { Authorization: 'Bearer alice-token-alice-token' }));
  assert.deepEqual(await r.json(), {}, 'a public-only token gets nothing');
  r = await call('/prover/claim', json({ classes: ['private', 'public'] }, { Authorization: 'Bearer worker-token-worker-tok' }));
  assert.deepEqual(await r.json(), {}, 'an older worker (no programs, no eth-state class) gets nothing');
  r = await call('/prover/claim', json({ classes: ['private', 'public', 'eth-state'], programs: ['confidential', 'eth-state'] }, { Authorization: 'Bearer worker-token-worker-tok' }));
  const { job } = await r.json();
  assert.equal(job.jobId, posted.jobId); assert.equal(job.program, 'eth-state'); assert.equal(job.mode, 'compressed');
  r = await call('/prover/result', json({ jobId: job.jobId, publicValues: ETH_PV, proof: bigProof }, { Authorization: 'Bearer worker-token-worker-tok' }));
  assert.deepEqual(await r.json(), { ok: true, status: 'proved' });
  assert.equal(KV.m.get('pb:proof:' + job.jobId), bigProof);
  r = await call(`/prover/jobs?id=${posted.jobId}`, { headers: box });
  const st = await r.json();
  assert.equal(st.status, 'proved'); assert.equal(st.proof, bigProof); assert.equal(st.mode, 'compressed');
  const sum = await (await call('/prover/board')).json();
  assert.deepEqual(sum.workers.find((w) => w.name === 'gpu1').programs, ['confidential', 'eth-state']);
  const { maxRequestBytes, PROVER_RESULT_MAX_BYTES, DEFAULT_MAX_ANON_REQUEST_BYTES } = await import('../server/harness.mjs');
  const req = (url) => ({ url, headers: { authorization: 'Bearer worker-token-worker-tok' } });
  assert.equal(maxRequestBytes({}, req('/prover/result')), PROVER_RESULT_MAX_BYTES);
  assert.ok(PROVER_RESULT_MAX_BYTES > bigProof.length + 4096, 'room for the base64 proof and the JSON around it');
  assert.equal(maxRequestBytes({}, req('/prover/claim')), DEFAULT_MAX_ANON_REQUEST_BYTES);
});

test('the summary says how long the last hour\'s finished jobs waited for a claim and took to prove', async () => {
  const b = makeProverBoard({ storage: store(), now });
  assert.deepEqual((await b.summary()).recent, { n: 0, waitP50: null, waitP90: null, proveP50: null, proveP90: null }, 'an empty board has no figures');
  const run = async (tag, waitMs, proveMs) => {
    const { jobId } = await b.post({ class: 'public', stdin: Buffer.from(tag).toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 3600 });
    t += waitMs; await b.claim({ worker: tacit, classes: ['public'] });
    t += proveMs; await b.result({ worker: tacit, jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) });
  };
  await run('a', 1000, 34000); await run('b', 2000, 36000); await run('c', 30000, 40000); await run('d', 1000, 35000);
  const r = (await b.summary()).recent;
  assert.deepEqual(r, { n: 4, waitP50: 2, waitP90: 30, proveP50: 36, proveP90: 40 });
  // a job still waiting, or failed, is not in the figures
  await b.post({ class: 'public', stdin: Buffer.from('queued').toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 3600 });
  assert.equal((await b.summary()).recent.n, 4);
});

test('community: anyone races a public job without taking it; a candidate is the job\'s proof only once the relay takes it, a bad one marks its maker', async () => {
  t = 2_000_000;
  const b = makeProverBoard({ storage: store(), now });
  const c1 = { name: 'c-0x' + '11'.repeat(20), classes: ['public'], community: true }, c2 = { name: 'c-0x' + '22'.repeat(20), classes: ['public'], community: true };
  const priv = await b.post({ class: 'private', stdin: Buffer.from('a witness').toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  const pub = await b.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600, label: 'wrapswap' });
  const j1 = await b.claim({ worker: c1, classes: ['public'] });
  assert.equal(j1.jobId, pub.jobId, 'a community machine is offered the public job, never the private one');
  assert.equal(j1.race, true);
  assert.equal(await b.claim({ worker: c1, classes: ['public'] }), null, 'one race at a time per machine');
  assert.equal((await b.status(pub.jobId)).status, 'queued', 'the claim took the job from no one');
  const house = await b.claim({ worker: tacit, classes: ['private', 'public'] });
  assert.equal(house.jobId, priv.jobId, 'Tacit\'s worker takes the oldest, the private job');
  assert.equal(await b.claim({ worker: tacit, classes: ['private', 'public'] }), null, 'the public job a community machine races waits its window: first pick is the community\'s');
  t += PROVER_BOARD.communityFirstMs.confidential;
  const house2 = await b.claim({ worker: tacit, classes: ['private', 'public'] });
  assert.equal(house2.jobId, pub.jobId, 'once the window has passed Tacit\'s worker takes it too, so a press is never left to one machine');
  assert.equal((await b.claim({ worker: c2, classes: ['public'] })).jobId, pub.jobId, 'a second machine joins the race');
  // a bad candidate: dropped, marked, the job goes on
  assert.deepEqual(await b.result({ worker: c2, jobId: pub.jobId, publicValues: '0x' + '33'.repeat(64), proof: '0x' + '44'.repeat(260) }), { ok: true, status: 'candidate' });
  let st = await b.status(pub.jobId);
  assert.equal(st.status, 'claimed'); assert.equal(st.race.length, 1, 'the relay sees the candidate');
  assert.deepEqual(await b.raceVerdict({ jobId: pub.jobId, worker: c2.name, ok: false }), { ok: true, status: 'claimed' });
  assert.equal((await b.status(pub.jobId)).race.length, 0);
  // a good candidate wins over the house worker still proving
  await b.result({ worker: c1, jobId: pub.jobId, publicValues: '0x' + '55'.repeat(64), proof: '0x' + '66'.repeat(260) });
  assert.deepEqual(await b.raceVerdict({ jobId: pub.jobId, worker: c1.name, ok: true }), { ok: true, status: 'proved' });
  st = await b.status(pub.jobId);
  assert.equal(st.status, 'proved'); assert.equal(st.worker, c1.name); assert.equal(st.proof, '0x' + '66'.repeat(260)); assert.deepEqual(st.race, []);
  assert.equal((await b.result({ worker: tacit, jobId: pub.jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) })).ok, false, 'the house worker\'s late answer is not taken');
  const s = await b.summary();
  const row = (n) => s.workers.find((w) => w.name === n);
  assert.equal(row(c1.name).proved, 1); assert.equal(row(c1.name).community, true);
  assert.equal(row(c2.name).bad, 1);
  assert.equal(row('tacit-a5000').community, undefined);
});

test('community: a sealed public job, or a racer that drops out, are handled; a machine not racing cannot answer', async () => {
  t = 3_000_000;
  const b = makeProverBoard({ storage: store(), now });
  const c = { name: 'c-0x' + '77'.repeat(20), classes: ['public'], community: true };
  const pub = await b.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  assert.equal((await b.result({ worker: c, jobId: pub.jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) })).ok, false, 'not racing it');
  await b.claim({ worker: c, classes: ['public'] });
  assert.deepEqual(await b.result({ worker: c, jobId: pub.jobId, error: 'out of memory' }), { ok: true, status: 'dropped' });
  assert.equal((await b.status(pub.jobId)).status, 'queued', 'a racer that could not prove it fails nothing');
  assert.equal((await b.claim({ worker: c, classes: ['public'] })), null, 'nor is it offered the job again');
});

test('tokens: a token trusted with private work takes public work too', () => {
  assert.deepEqual(parseWorkerTokens('box:aaaaaaaaaaaaaaaaaaaa:private')[0].classes, ['private', 'eth-state', 'public']);
});

test('routes: a community machine claims and answers with only an address; the relay judges its candidate with the box token; PROVER_BOARD_COMMUNITY=0 closes it', async () => {
  const kv = () => { const m = new Map(); return { async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, String(v)); }, async delete(k) { m.delete(k); } }; };
  const env = { REGISTRY_KV: kv(), CONFIDENTIAL_BOX_TOKEN: 'box-token-box-token-box', PROVER_WORKER_TOKENS: 'gpu1:worker-token-worker-tok:private' };
  const call = (path, init = {}, e = env) => worker.fetch(new Request(`https://api.tacit.finance${path}`, { ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } }), e, { waitUntil() {} });
  const post = (o, headers = {}) => ({ method: 'POST', body: JSON.stringify(o), headers });
  const box = { Authorization: 'Bearer box-token-box-token-box' };
  const MINER = '0x' + 'ab'.repeat(20);
  const pub = await (await call('/prover/jobs', post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: Math.floor(Date.now() / 1000) + 600, label: 'wrapswap' }, box))).json();
  assert.equal((await call('/prover/community/claim', post({ miner: 'nobody' }))).status, 400, 'a claim names the address its points go to');
  const { job } = await (await call('/prover/community/claim', post({ miner: MINER }))).json();
  assert.equal(job.jobId, pub.jobId); assert.equal(job.stdin, stdin); assert.equal(job.race, true);
  assert.deepEqual(await (await call('/prover/community/result', post({ miner: MINER, jobId: job.jobId, publicValues: '0x' + 'ab'.repeat(64), proof: '0x' + 'cd'.repeat(260) }))).json(), { ok: true, status: 'candidate' });
  let st = await (await call(`/prover/jobs?id=${pub.jobId}`, { headers: box })).json();
  assert.equal(st.race.length, 1); assert.equal(st.race[0].worker, `c-${MINER}`);
  assert.equal((await call('/prover/jobs/race', post({ jobId: pub.jobId, worker: `c-${MINER}`, ok: true }))).status, 404, 'only the relay judges a candidate');
  assert.deepEqual(await (await call('/prover/jobs/race', post({ jobId: pub.jobId, worker: `c-${MINER}`, ok: true }, box))).json(), { ok: true, status: 'proved' });
  st = await (await call(`/prover/jobs?id=${pub.jobId}`, { headers: box })).json();
  assert.equal(st.status, 'proved'); assert.equal(st.worker, `c-${MINER}`);
  const sum = await (await call('/prover/board')).json();
  assert.equal(sum.workers.find((w) => w.name === `c-${MINER}`).community, true);
  assert.equal((await call('/prover/community/claim', post({ miner: MINER }), { ...env, PROVER_BOARD_COMMUNITY: '0' })).status, 404);
  // a race is answered from the place that claimed it (its /24): the same address from elsewhere is not racing it
  const from = (ip) => ({ 'CF-Connecting-IP': ip });
  const pub2 = await (await call('/prover/jobs', post({ class: 'public', stdin: Buffer.from('another public input').toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: Math.floor(Date.now() / 1000) + 600 }, box))).json();
  const two = (await (await call('/prover/community/claim', post({ miner: MINER }, from('203.0.113.5')))).json()).job;
  assert.equal(two.jobId, pub2.jobId);
  const cand = { miner: MINER, jobId: pub2.jobId, publicValues: '0x' + 'ab'.repeat(64), proof: '0x' + 'cd'.repeat(260) };
  assert.deepEqual(await (await call('/prover/community/result', post(cand, from('198.51.100.9')))).json(), { ok: false, code: 'other_place', error: 'this job was claimed from a different network address than this answer came from: answer from the connection that claimed it (a changed IP, a VPN or a line that switches between IPv4 and IPv6 does this)' }, 'the same address from another network is told why, not "not racing"');
  assert.deepEqual(await (await call('/prover/community/result', post(cand, from('203.0.113.77')))).json(), { ok: true, status: 'candidate' });
  // the taken proof is credited to the address for today, open to any page
  const today = Math.floor(Date.now() / 86400e3);
  const cr = await call(`/prover/board/credits?day=${today}`, { headers: { Origin: 'https://some-page.example' } });
  assert.equal(cr.status, 200); assert.equal(cr.headers.get('Access-Control-Allow-Origin'), '*');
  assert.deepEqual(await cr.json(), { day: today, over: false, pointsPerProof: 20, miners: [{ miner: MINER, proofs: 1, points: 20 }] });
  assert.ok(env.REGISTRY_KV && JSON.parse(await env.REGISTRY_KV.get(`pb:day:${today}`)).miners[MINER].credited === 1, 'kept under pb:day:<day>');
  assert.equal((await call(`/prover/board/credits?day=${today + 1}`)).status, 400, 'not a day in the future');
  assert.equal((await call('/prover/board/credits?day=x')).status, 400);
  assert.deepEqual((await (await call(`/prover/board/credits?day=${today}`, {}, { ...env, POINTS_BOARD_PER_PROOF: '0' })).json()).pointsPerProof, 0);
});

test('points: each proof the relay takes from a community machine counts for its address on its UTC day, up to the day\'s cap; bad ones, house workers and unchecked ones earn nothing', async () => {
  const DAY = 86_400_000, D = 20_800;
  t = D * DAY + 3600_000;
  const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, pointsPerProof: 20, proofsPerMinerDay: 2, communityFirstMs: { confidential: 0, 'tacit-block': 0 } } });
  const A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20);
  const ca = { name: `c-${A}`, classes: ['public'], community: true }, cb = { name: `c-${B}`, classes: ['public'], community: true };
  let n = 0;
  // a public job raced by `c`, answered, and judged `ok`
  const race = async (c, ok) => {
    const p = await b.post({ class: 'public', stdin: Buffer.from(`input ${++n}`).toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
    assert.equal((await b.claim({ worker: c, classes: ['public'] })).jobId, p.jobId);
    await b.result({ worker: c, jobId: p.jobId, publicValues: '0x' + '55'.repeat(64), proof: '0x' + '66'.repeat(260) });
    if (ok !== undefined) await b.raceVerdict({ jobId: p.jobId, worker: c.name, ok });
    return p.jobId;
  };
  await race(ca, true); await race(ca, true); await race(ca, true);
  await race(cb, false);
  const unchecked = await race(cb);
  await b.raceVerdict({ jobId: unchecked, worker: cb.name, ok: null });
  // a house worker's proof of a public job (the oldest still open: the one the bad candidate raced)
  const h = await b.claim({ worker: tacit, classes: ['public'] });
  assert.equal((await b.result({ worker: tacit, jobId: h.jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) })).status, 'proved');
  assert.deepEqual((await b.credits(D)).body, { day: D, over: false, pointsPerProof: 20, miners: [{ miner: A, proofs: 3, points: 40 }] }, 'past the cap a proof is counted, not credited');
  await race(cb, true);
  t = (D + 1) * DAY + 1;
  await race(ca, true);
  assert.deepEqual((await b.credits(D)).body, { day: D, over: true, pointsPerProof: 20, miners: [{ miner: A, proofs: 3, points: 40 }, { miner: B, proofs: 1, points: 20 }] });
  assert.deepEqual((await b.credits(D + 1)).body.miners, [{ miner: A, proofs: 1, points: 20 }], 'a new day, a new cap');
  assert.equal((await b.credits(D + 2)).status, 400);
  assert.equal((await b.credits(1.5)).status, 400);
  assert.equal((await b.credits(-1)).status, 400);
  // switched off: proofs counted, nothing listed
  const off = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, pointsPerProof: 0 } });
  const p = await off.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  await off.claim({ worker: ca, classes: ['public'] });
  await off.result({ worker: ca, jobId: p.jobId, publicValues: '0x' + '55'.repeat(64), proof: '0x' + '66'.repeat(260) });
  await off.raceVerdict({ jobId: p.jobId, worker: ca.name, ok: true });
  assert.deepEqual((await off.credits(D + 1)).body, { day: D + 1, over: false, pointsPerProof: 0, miners: [] });
});

test('points config: env sets the points and a count a day, 0 points pays nothing, no count or 0 is no count, nonsense keeps the default', () => {
  const btc = (n, k = 100, f = 20_000, fb = 120_000) => ({ pointsByProgram: { 'btc-state': n, 'tacit-block': k }, communityFirstMs: { confidential: f, 'tacit-block': fb }, bestPct: 50, bestOf: 3, drawPct: 0, drawNew: 15, drawSeats: 3, drawFreshMs: 6000, communityFast: 1, turnLate: 1, turnHardCapMs: 6 * 3600_000, communityViewMs: 1000, doneMs: 60_000 });
  assert.deepEqual(proverBoardConfig({}),{ pointsPerProof: 20, proofsPerMinerDay: Infinity, ...btc(1000) });
  assert.deepEqual(proverBoardConfig({ POINTS_BOARD_PER_PROOF: '50', POINTS_BOARD_DAILY_CAP: '10', POINTS_BOARD_BTC_PER_PROOF: '800' }), { pointsPerProof: 50, proofsPerMinerDay: 10, ...btc(800) });
  assert.deepEqual(proverBoardConfig({ POINTS_BOARD_PER_PROOF: '0', POINTS_BOARD_DAILY_CAP: '0', POINTS_BOARD_BTC_PER_PROOF: '0' }), { pointsPerProof: 0, proofsPerMinerDay: Infinity, ...btc(0) });
  assert.deepEqual(proverBoardConfig({ POINTS_BOARD_PER_PROOF: 'lots', POINTS_BOARD_DAILY_CAP: '-1' }), { pointsPerProof: 20, proofsPerMinerDay: Infinity, ...btc(1000) });
  assert.deepEqual(proverBoardConfig({ POINTS_BOARD_BLOCK_PER_PROOF: '250' }), { pointsPerProof: 20, proofsPerMinerDay: Infinity, ...btc(1000, 250) });
  assert.deepEqual(proverBoardConfig({ PROVER_BOARD_FIRST_MS: '0', PROVER_BOARD_BLOCK_FIRST_MS: '60000' }).communityFirstMs, { confidential: 0, 'tacit-block': 60_000 }, 'the first-pick windows: 0 is no wait');
  assert.deepEqual(proverBoardConfig({ PROVER_BOARD_FIRST_MS: 'soon' }).communityFirstMs, { confidential: 20_000, 'tacit-block': 120_000 }, 'nonsense keeps the default');
  assert.deepEqual([proverBoardConfig({ PROVER_BOARD_BEST_PCT: '0' }).bestPct, proverBoardConfig({ PROVER_BOARD_BEST_PCT: '100' }).bestPct, proverBoardConfig({ PROVER_BOARD_BEST_PCT: '101' }).bestPct], [0, 100, 50], 'batches by record: 0 to 100, past it the default');
  assert.deepEqual([proverBoardConfig({ PROVER_BOARD_BEST_OF: '1' }).bestOf, proverBoardConfig({ PROVER_BOARD_BEST_OF: '0' }).bestOf], [1, 3], 'at least one machine');
  assert.deepEqual(['5', '0', 'few', '500'].map((v) => proverBoardConfig({ PROVER_BOARD_BLOCK_DRAW_SEATS: v }).drawSeats), [5, 3, 3, 50], 'the newcomers\' seats: at least one, nonsense keeps the default, no more than fifty');
  assert.deepEqual(['3000', '0', '500', 'soon', '40000', '999999'].map((v) => proverBoardConfig({ PROVER_BOARD_BLOCK_DRAW_FRESH_MS: v }).drawFreshMs), [3000, 6000, 6000, 6000, 30_000, 6000], 'how recently a machine must have asked to be drawn: a second at least, nonsense or out of range keeps the default, never past the seen window');
  assert.deepEqual(['0', '1', '', 'off', '7'].map((v) => proverBoardConfig({ PROVER_BOARD_COMMUNITY_FAST: v }).communityFast), [0, 1, 1, 1, 1], 'only 0 turns the fast ask off');
  assert.deepEqual(['0', '1', '', 'off', '7'].map((v) => proverBoardConfig({ PROVER_BOARD_TURN_LATE: v }).turnLate), [0, 1, 1, 1, 1], 'only 0 turns the late answer of a handed-on turn off');
  assert.deepEqual(['250', '0', 'long', '999999'].map((v) => proverBoardConfig({ PROVER_BOARD_VIEW_MS: v }).communityViewMs), [250, 0, 1000, 1000], 'how long a look at the open jobs answers asks: 0 is none, nonsense or out of range keeps the default');
});

test('community first pick: a fresh public job waits for a ready community machine before Tacit\'s worker takes it, private work never waits', async () => {
  t = 7_000_000;
  const b = makeProverBoard({ storage: store(), now });
  const g = { name: 'c-0x' + '9a'.repeat(20), classes: ['public'], community: true }, h = { name: 'c-0x' + '9b'.repeat(20), classes: ['public'], community: true };
  const house = () => b.claim({ worker: tacit, classes: ['private', 'public'] });
  const pub = (k) => b.post({ class: 'public', stdin: Buffer.from(`press ${k} ${t}`).toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  // nobody from the community has asked: Tacit's worker takes a public job at once
  const p0 = await pub(0);
  assert.equal((await house()).jobId, p0.jobId, 'with no community machine about, nothing waits');
  assert.equal((await b.result({ worker: tacit, jobId: p0.jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) })).status, 'proved');
  // a machine asks (nothing to race yet), so it is ready: the next press waits for it
  assert.equal(await b.claim({ worker: g, classes: ['public'] }), null);
  const p1 = await pub(1);
  assert.equal(await house(), null, 'a ready community machine has first pick of a fresh press');
  const priv0 = await b.post({ class: 'private', stdin: Buffer.from(`a first witness ${t}`).toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  assert.equal((await house()).jobId, priv0.jobId, 'private work is not held for it, even with a machine ready: only Tacit proves it');
  assert.equal((await b.result({ worker: tacit, jobId: priv0.jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) })).status, 'proved');
  assert.equal((await b.claim({ worker: g, classes: ['public'] })).jobId, p1.jobId, 'and takes it');
  assert.equal(await house(), null, 'while it races, inside the window, Tacit\'s worker leaves it');
  // private work is Tacit's alone and never waits
  const priv = await b.post({ class: 'private', stdin: Buffer.from(`a witness ${t}`).toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  assert.equal((await house()).jobId, priv.jobId, 'a private job is taken at once');
  // the only community machine is busy racing p1: a new press has nobody ready, so Tacit's worker takes it at once
  const p2 = await pub(2);
  assert.equal((await house()).jobId, p2.jobId, 'a press nobody ready can take is not held');
  // past the window Tacit's worker joins the race for p1
  t += PROVER_BOARD.communityFirstMs.confidential;
  assert.equal(await house(), null, 'two open already: Tacit\'s worker holds at most two');
  // a machine seen longer ago than turnSeenMs is not waited for
  const quiet = makeProverBoard({ storage: store(), now });
  assert.equal(await quiet.claim({ worker: h, classes: ['public'] }), null);
  t += PROVER_BOARD.turnSeenMs + 1;
  const q = await quiet.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  assert.equal((await quiet.claim({ worker: tacit, classes: ['private', 'public'] })).jobId, q.jobId, 'a machine that has stopped asking is not waited for');
  // a machine that proves only Bitcoin batches is not waited for on a press
  const batches = makeProverBoard({ storage: store(), now });
  assert.equal(await batches.claim({ worker: h, classes: ['public'], programs: ['btc-state'] }), null);
  const bp = await batches.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  assert.equal((await batches.claim({ worker: tacit, classes: ['private', 'public'] })).jobId, bp.jobId, 'a machine that does not prove presses is not waited for');
  // a tacit chain block waits longer for a community machine that proves blocks, and with the window set to 0 nothing waits
  const blocks = makeProverBoard({ storage: store(), now });
  const bw = { ...tacit, name: 'tacit-blocks' };
  assert.equal(await blocks.claim({ worker: h, classes: ['public'], programs: ['tacit-block'] }), null);
  const blk = await blocks.post({ class: 'public', program: 'tacit-block', stdin: Buffer.from(`block ${t}`).toString('base64'), cycleLimit: 1e8, gasLimit: 1e9, deadline: now() / 1000 + 900 });
  const bclaim = () => blocks.claim({ worker: bw, classes: ['public'], programs: ['confidential', 'tacit-block'] });
  assert.equal(await bclaim(), null, 'a block waits for the community machine that proves blocks');
  t += PROVER_BOARD.communityFirstMs.confidential;
  assert.equal(await blocks.claim({ worker: h, classes: ['public'], programs: ['tacit-block'] }) !== null, true, 'which races it');
  assert.equal(await bclaim(), null, 'still inside the block window');
  t += PROVER_BOARD.communityFirstMs['tacit-block'];
  assert.equal((await bclaim()).jobId, blk.jobId, 'past it, Tacit\'s worker takes the block too');
  const open = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, communityFirstMs: { confidential: 0, 'tacit-block': 0 } } });
  assert.equal(await open.claim({ worker: g, classes: ['public'] }), null);
  const o = await open.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  assert.equal((await open.claim({ worker: tacit, classes: ['private', 'public'] })).jobId, o.jobId, 'windows of 0: nothing waits');
});

test('the tacit chain\'s block program: public groth16 work any community machine that proves it may race', async () => {
  const b = makeProverBoard({ storage: store(), now });
  const stdin = Buffer.alloc(64 * 1024, 3).toString('base64');
  await assert.rejects(b.post({ class: 'private', program: 'tacit-block', stdin, cycleLimit: 1e9, gasLimit: 1e9, deadline: now() / 1000 + 900 }), /class is public/);
  await assert.rejects(b.post({ class: 'public', program: 'tacit-block', mode: 'compressed', stdin, cycleLimit: 1e9, gasLimit: 1e9, deadline: now() / 1000 + 900 }), /proved groth16/);
  const { jobId } = await b.post({ class: 'public', program: 'tacit-block', stdin, cycleLimit: 1e9, gasLimit: 1e9, deadline: now() / 1000 + 900, label: 'tacit-block' });
  const st = await b.status(jobId);
  assert.equal(st.program, 'tacit-block');
  assert.equal(st.mode, 'groth16');
  assert.ok(PROVER_BOARD.communityPrograms.includes('tacit-block'));
  assert.ok(!PROVER_BOARD.turnPrograms.includes('tacit-block'), 'raced, not taken in turns: a block is minutes of work');
});

test('the Bitcoin-state program: public groth16 work, its input kept apart and deleted with the job, leased for hours, raced only by machines that prove it', async () => {
  const s = store(), kept = new Map();
  const notes = new Map();
  Object.assign(s, { putStdin: async (id, v) => { kept.set(id, v); }, getStdin: async (id) => kept.get(id) ?? null, deleteStdin: async (id) => { kept.delete(id); }, putNote: async (k, v) => { notes.set(k, v); } });
  const b = makeProverBoard({ storage: s, now });
  const big = Buffer.alloc(3 * 1024 * 1024, 7).toString('base64');
  await assert.rejects(b.post({ class: 'private', program: 'btc-state', stdin: big, cycleLimit: 1e11, gasLimit: 1e11, deadline: now() / 1000 + 7200 }), /class is public/);
  await assert.rejects(b.post({ class: 'public', program: 'btc-state', mode: 'compressed', stdin: big, cycleLimit: 1e11, gasLimit: 1e11, deadline: now() / 1000 + 7200 }), /proved groth16/);
  await assert.rejects(b.post({ class: 'public', program: 'btc-state', stdin: Buffer.alloc(17 * 1024 * 1024).toString('base64'), cycleLimit: 1e11, gasLimit: 1e11, deadline: now() / 1000 + 7200 }), /at most 16777216 bytes/);
  const { jobId } = await b.post({ class: 'public', program: 'btc-state', mode: 'groth16', stdin: big, cycleLimit: 1e11, gasLimit: 1e11, deadline: now() / 1000 + 7200, label: 'btc-state' });
  assert.equal(kept.get(jobId), big, 'the input is under its own key');
  assert.equal(JSON.parse(JSON.stringify(await s.getJob(jobId))).stdin, null, 'and not on the record every read loads');
  assert.equal(await b.claim({ worker: tacit, classes: ['private', 'public'] }), null, 'a worker that does not say it proves btc-state is not offered it');
  assert.equal(await b.claim({ worker: { name: 'c-0x' + '11'.repeat(20), classes: ['public'], community: true }, classes: ['public'] }), null, 'nor is a community machine that names no programs');
  const raced = await b.claim({ worker: { name: 'c-0x' + '22'.repeat(20), classes: ['public'], community: true }, classes: ['public'], programs: ['btc-state'] });
  assert.deepEqual([raced.jobId, raced.program, raced.mode, raced.stdin === big, raced.race], [jobId, 'btc-state', 'groth16', true, true], 'a community machine that proves it races it, with the input');
  const job = await b.claim({ worker: tacit, classes: ['private', 'public'], programs: ['confidential', 'eth-state', 'btc-state'] });
  assert.deepEqual([job.jobId, job.program, job.mode, job.stdin === big, job.leaseUntil], [jobId, 'btc-state', 'groth16', true, now() + 2 * 3600_000]);
  t += PROVER_BOARD.leaseMs + 1;
  assert.equal((await b.status(jobId)).status, 'claimed', 'five minutes in, the claim still holds');
  assert.deepEqual(await b.result({ worker: tacit, jobId, publicValues: '0x' + '11'.repeat(64 * 8), proof: '0x' + '22'.repeat(260) }), { ok: true, status: 'proved' });
  assert.equal(kept.has(jobId), false, 'the input goes when the job is over');
  assert.equal((await b.status(jobId)).proof, '0x' + '22'.repeat(260));
  assert.equal(notes.get('btc:0x' + '11'.repeat(32)).worker, tacit.name, 'who proved the batch is noted under its new digest (word 6), for the cross-chain block it lands as');
});

test('a community racer that never answers gives its place up after the job\'s lease, and a candidate\'s public values are capped', async () => {
  const b = makeProverBoard({ storage: store(), now });
  const { jobId } = await b.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 7200 });
  const racers = Array.from({ length: PROVER_BOARD.communityRacers }, (_, i) => ({ name: `c-0x${String(i + 1).padStart(40, '0')}`, classes: ['public'], community: true }));
  for (const r of racers) assert.equal((await b.claim({ worker: r, classes: ['public'] })).jobId, jobId);
  const late = { name: 'c-0x' + 'ee'.repeat(20), classes: ['public'], community: true };
  assert.equal(await b.claim({ worker: late, classes: ['public'] }), null, 'every place taken');
  t += PROVER_BOARD.leaseMs + 1;
  assert.equal((await b.claim({ worker: late, classes: ['public'] })).jobId, jobId, 'silent racers give their places up');
  const big = '0x' + '11'.repeat(PROVER_BOARD.maxCandidatePvBytes + 1);
  assert.match((await b.result({ worker: late, jobId, publicValues: big, proof: '0x' + '22'.repeat(260) })).error, /public values/);
  const { jobId: second } = await b.post({ class: 'public', stdin: Buffer.from('another input').toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 7200 });
  assert.equal((await b.claim({ worker: racers[0], classes: ['public'] })).jobId, second, 'a racer whose old place lapsed may race again');
});

test('a community Bitcoin batch earns its own points, and the summary says what each program pays', async () => {
  const s = store(), kept = new Map();
  Object.assign(s, { putStdin: async (id, v) => { kept.set(id, v); }, getStdin: async (id) => kept.get(id) ?? null, deleteStdin: async (id) => { kept.delete(id); } });
  const b = makeProverBoard({ storage: s, now, cfg: { ...PROVER_BOARD, pointsByProgram: { 'btc-state': 500 } } });
  const { jobId } = await b.post({ class: 'public', program: 'btc-state', stdin: Buffer.from('batch').toString('base64'), cycleLimit: 1e11, gasLimit: 1e11, deadline: now() / 1000 + 7200 });
  const miner = '0x' + '42'.repeat(20), w = { name: `c-${miner}`, classes: ['public'], community: true };
  assert.equal((await b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] })).jobId, jobId);
  assert.equal((await b.result({ worker: w, jobId, publicValues: '0x' + '11'.repeat(64 * 8), proof: '0x' + '22'.repeat(260) })).status, 'candidate');
  assert.deepEqual(await b.raceVerdict({ jobId, worker: w.name, ok: true }), { ok: true, status: 'proved' });
  const day = Math.floor(now() / 86400000);
  assert.deepEqual((await b.credits(day)).body.miners, [{ miner, proofs: 1, points: 500 }]);
  assert.deepEqual((await b.summary()).pay, { pointsPerProof: 20, pointsByProgram: { 'btc-state': 500 } });
});

// a community machine named by its address, asking from a place of its own (`at`: another place, under the same address)
const gpu = (h, at = `place-${h}`) => ({ name: 'c-0x' + h.repeat(20), classes: ['public'], community: true, client: at });
const batchOn = (b) => { let k = 0; return () => b.post({ class: 'public', program: 'btc-state', stdin: Buffer.from(`batch ${++k} ${t}`).toString('base64'), cycleLimit: 1e11, gasLimit: 1e11, deadline: now() / 1000 + 7200 }); };
const answer = async (b, w, jobId, ok = true) => {
  await b.result({ worker: w, jobId, publicValues: '0x' + '11'.repeat(64 * 8), proof: '0x' + '22'.repeat(260) });
  return b.raceVerdict({ jobId, worker: w.name, ok });
};

test('community: Bitcoin batches go to one machine at a time, in turn, the one longest since its last turn first', async () => {
  t = 5_000_000;
  const b = makeProverBoard({ storage: store(), now }), batch = batchOn(b);
  const a = gpu('a1'), c = gpu('c3');
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  assert.equal(await ask(a), null); assert.equal(await ask(c), null);
  const b1 = await batch();
  assert.equal(await ask(c), null, 'not c\'s turn: a has waited as long and its name comes first');
  assert.equal((await ask(a)).jobId, b1.jobId, 'a\'s turn');
  assert.equal(await ask(c), null, 'one machine to a batch');
  let row = async (w) => (await b.summary()).workers.find((x) => x.name === w.name);
  assert.equal((await row(a)).racing, 'btc-state', 'the summary says a is proving');
  assert.equal((await row(c)).racing, null);
  t += 1000;
  const b2 = await batch();
  assert.equal(await ask(a), null, 'a is proving');
  assert.equal((await ask(c)).jobId, b2.jobId, 'so the next batch is c\'s');
  assert.deepEqual(await answer(b, a, b1.jobId), { ok: true, status: 'proved' });
  assert.deepEqual(await answer(b, c, b2.jobId), { ok: true, status: 'proved' });
  t += 1000;
  assert.equal(await ask(c), null); assert.equal(await ask(a), null);
  const b3 = await batch();
  assert.equal(await ask(c), null, 'a had its last turn longer ago');
  assert.equal((await ask(a)).jobId, b3.jobId);
  assert.deepEqual([(await row(a)).turns, (await row(c)).turns], [2, 1]);
  const day = Math.floor(now() / 86400000);
  assert.deepEqual((await b.credits(day)).body.miners.map((m) => m.points), [1000, 1000], 'each batch taken pays its machine');
  // a public settle job is still raced by any machine that proves it
  const pub = await b.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  const both = [gpu('e5'), gpu('f6')];
  for (const w of both) assert.equal((await b.claim({ worker: w, classes: ['public'] })).jobId, pub.jobId);
});

test('community batch: a claim whose answer was lost is handed again to the same machine from the same place, on the same lease', async () => {
  t = 5_200_000;
  const st = store(), b = makeProverBoard({ storage: st, now }), batch = batchOn(b);
  const a = gpu('a1'), c = gpu('c3');
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  assert.equal(await ask(a), null); assert.equal(await ask(c), null);
  const j = await batch();
  const first = await ask(a);                                              // assigned; say the gateway answered 503 and this never arrived
  assert.equal(first.jobId, j.jobId);
  const took = (await st.getJob(j.jobId)).racedAt[a.name];
  t += PROVER_BOARD.rehandGapMs - 1;
  assert.equal(await ask(a), null, 'not at once');
  t += 2000;
  assert.equal(await ask(c), null, 'not to another machine');
  assert.equal(await ask(gpu('a1', 'elsewhere')), null, 'not to the same address from another place');
  assert.equal(await ask({ ...a, client: undefined }), null, 'nor from no place');
  assert.equal(await b.claim({ worker: a, classes: ['public'], programs: ['confidential'] }), null, 'nor to an ask that no longer names the program');
  t += PROVER_BOARD.turnSeenMs;
  await ask(c);
  const again = await ask(a);
  assert.deepEqual(again, first, 'the same job, input, lease end and check-in interval');
  const rec = await st.getJob(j.jobId), ws = await st.getWorkers();
  assert.equal(rec.racedAt[a.name], took, 'the turn still runs from the first claim');
  assert.deepEqual(rec.racers, [a.name]);
  assert.equal(ws[a.name].turns, 1, 'one turn');
  assert.deepEqual(await answer(b, a, j.jobId), { ok: true, status: 'proved' });
  assert.deepEqual(await st.getTrouble(), {}, 'no lapse, no trouble');
});

test('community batch: handing a claim again is bounded, stops at the first check-in, and going silent is still a lapse at the first deadline', async () => {
  t = 5_300_000;
  const st = store(), b = makeProverBoard({ storage: st, now });
  const a = gpu('a1'), c = gpu('c3');
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  assert.equal(await ask(a), null); assert.equal(await ask(c), null);
  const j = await b.post({ class: 'public', program: 'btc-state', stdin, cycleLimit: 1e11, gasLimit: 1e11, deadline: now() / 1000 + 5 * 3600 });
  const first = await ask(a);
  assert.equal(first.leaseUntil, t + PROVER_BOARD.leaseMsByProgram['btc-state']);
  for (let i = 0; i < PROVER_BOARD.rehandMax; i++) {
    t += PROVER_BOARD.rehandGapMs;
    assert.equal((await ask(a)).leaseUntil, first.leaseUntil, 'asking again does not move the deadline');
  }
  t += PROVER_BOARD.rehandGapMs;
  assert.equal(await ask(a), null, 'no more than rehandMax times');
  t = first.leaseUntil - 1000;
  assert.equal(await ask(c), null, 'still the first machine\'s turn');
  t = first.leaseUntil + 1;
  assert.equal((await ask(c))?.jobId, j.jobId, 'the batch goes on at the first deadline');
  assert.equal((await st.getWorkers())[a.name].lapsed, 1, 'silent past its turn: a lapse');
  assert.ok((await st.getTrouble())[a.client] != null, 'and its place waits behind the others');
  t += PROVER_BOARD.rehandGapMs;
  assert.equal(await ask(a), null, 'and it is not handed to the first machine again');

  // long after the claim it is not handed again: an answer that was lost is asked for again within seconds
  t = 5_330_000;
  const st3 = store(), b3 = makeProverBoard({ storage: st3, now }), batch3 = batchOn(b3);
  const ask3 = (w) => b3.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  assert.equal(await ask3(a), null);
  assert.equal((await batch3()).jobId, (await ask3(a)).jobId);
  t += PROVER_BOARD.rehandWindowMs + 1;
  assert.equal(await ask3(a), null);

  // a machine that has checked in has the job: it is not handed again
  t = 5_350_000;
  const st2 = store(), b2 = makeProverBoard({ storage: st2, now }), batch2 = batchOn(b2);
  const ask2 = (w) => b2.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  assert.equal(await ask2(a), null);
  const k = await batch2();
  assert.equal((await ask2(a)).jobId, k.jobId);
  assert.equal((await b2.beat({ worker: a, jobId: k.jobId, progress: 1 })).ok, true);
  t += 3 * PROVER_BOARD.rehandGapMs;
  assert.equal(await ask2(a), null);
});

test('community batch: while a machine\'s answer waits on the relay\'s check the batch is no other machine\'s turn, and a refused answer frees it', async () => {
  t = 5_500_000;
  const b = makeProverBoard({ storage: store(), now }), batch = batchOn(b);
  const a = gpu('a1'), c = gpu('c3'), d = gpu('d4');
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  const row = async (w) => (await b.summary()).workers.find((x) => x.name === w.name);
  for (const w of [a, c, d]) assert.equal(await ask(w), null);
  const b1 = await batch();
  assert.equal((await ask(a)).jobId, b1.jobId, 'a\'s turn');
  assert.deepEqual(await b.result({ worker: a, jobId: b1.jobId, publicValues: '0x' + '11'.repeat(64 * 8), proof: '0x' + '22'.repeat(260) }), { ok: true, status: 'candidate' });
  // a's answer is held for the relay's check: asks that come before it are not given the batch, and no turn is counted for them
  const before = (await b.summary()).asks;
  for (let i = 0; i < 4; i++) { t += 500; for (const w of [c, d]) assert.equal(await ask(w), null, 'not offered while a\'s answer waits'); }
  assert.deepEqual([(await row(c)).turns, (await row(d)).turns], [0, 0], 'no turn counted for a machine that was not given one');
  const after = (await b.summary()).asks;
  assert.ok(after.fast > before.fast, 'the look of the open jobs rules the asks out without a pass over them');
  assert.equal(after.maybe.turn, before.maybe.turn, 'and does not leave the held batch undecided');
  // the relay refuses the answer: the batch is the next machine's, in turn
  assert.deepEqual(await b.raceVerdict({ jobId: b1.jobId, worker: a.name, ok: false }), { ok: true, status: 'queued' });
  assert.equal(await ask(a), null, 'a has had this batch');
  assert.equal((await ask(c)).jobId, b1.jobId, 'free again: c, the first of those waiting');
  assert.equal((await row(c)).turns, 1);
  // one the relay takes ends the batch for everyone
  assert.deepEqual(await answer(b, c, b1.jobId), { ok: true, status: 'proved' });
  assert.equal(await ask(d), null);
  assert.equal((await row(d)).turns, 0);
});

test('community: machines that have never had a turn go in the order the board first saw them, not by name', async () => {
  t = 5_700_000;
  const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: 0 } }), batch = batchOn(b);
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  const row = async (w) => (await b.summary()).workers.find((x) => x.name === w.name);
  // z9 is the first the board sees and a1 the last; all keep asking, so all are waiting at each batch
  const order = ['z9', 'm5', 'c3', 'a1'].map((h) => gpu(h));
  for (const w of order) { assert.equal(await ask(w), null); t += 1000; }
  const taken = [];
  for (let i = 0; i < order.length; i++) {
    const job = await batch();
    let got = null;
    for (const w of order) { const r = await ask(w); if (r) { assert.equal(r.jobId, job.jobId); got = w; } }
    taken.push(got.name.slice(4, 6));
    assert.deepEqual(await answer(b, got, job.jobId), { ok: true, status: 'proved' });
    t += 1000;
  }
  assert.deepEqual(taken, ['z9', 'm5', 'c3', 'a1'], 'each machine\'s first turn in the order it was first seen');
  assert.deepEqual(await Promise.all(order.map(async (w) => (await row(w)).turns)), [1, 1, 1, 1]);
  // a name that sorts first does not move a machine ahead of one seen earlier
  const b2 = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: 0 } }), batch2 = batchOn(b2);
  const ask2 = (w) => b2.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  const early = gpu('f6'), later = gpu('0a');
  assert.equal(await ask2(early), null); t += 1000; assert.equal(await ask2(later), null);
  const job2 = await batch2();
  assert.equal(await ask2(later), null, 'the first-seen machine\'s turn although the other\'s name sorts first');
  assert.equal((await ask2(early)).jobId, job2.jobId);
});

test('community: a machine that has stopped asking is not waited for, and one that gave a turn back or let it lapse goes after the others', async () => {
  t = 6_000_000;
  const b = makeProverBoard({ storage: store(), now }), batch = batchOn(b);
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  const x = gpu('a7'), y = gpu('b8');
  assert.equal(await ask(x), null);
  t += PROVER_BOARD.turnSeenMs + 1;
  assert.equal(await ask(y), null);
  const b1 = await batch();
  assert.equal((await ask(y)).jobId, b1.jobId, 'x has not asked in half a minute: y\'s turn');
  assert.deepEqual(await answer(b, y, b1.jobId), { ok: true, status: 'proved' });
  // p gives its turn back: the batch is q's, and p waits behind q next time though its last turn is older (x and y have gone quiet)
  const p = gpu('c9'), q = gpu('da');
  t += PROVER_BOARD.turnSeenMs + 1;
  assert.equal(await ask(p), null); assert.equal(await ask(q), null);
  const b2 = await batch();
  assert.equal((await ask(p)).jobId, b2.jobId);
  assert.deepEqual(await b.result({ worker: p, jobId: b2.jobId, error: 'out of memory' }), { ok: true, status: 'dropped' });
  assert.equal(await ask(p), null, 'a batch is offered to a machine once');
  assert.equal((await ask(q)).jobId, b2.jobId, 'the batch p gave back is q\'s turn');
  assert.deepEqual(await answer(b, q, b2.jobId), { ok: true, status: 'proved' });
  t += 1000;
  assert.equal(await ask(p), null); assert.equal(await ask(q), null);
  const b3 = await batch();
  assert.equal(await ask(p), null, 'p gave its last turn back: q first');
  assert.equal((await ask(q)).jobId, b3.jobId);
  // q's turn lapses (the relay stops waiting and the network proves it): q goes behind p for a while
  assert.deepEqual(await b.cancel({ jobId: b3.jobId }), { ok: true, status: 'cancelled' });
  const s = await b.summary();
  assert.deepEqual([s.workers.find((w) => w.name === p.name).lapsed, s.workers.find((w) => w.name === q.name).lapsed], [1, 1]);
  t += PROVER_BOARD.turnTroubleMs + 1;
  assert.equal(await ask(q), null); assert.equal(await ask(p), null);
  const b4 = await batch();
  assert.equal(await ask(q), null, 'both troubles are old now: p, whose last turn is older, first');
  assert.equal((await ask(p)).jobId, b4.jobId);
});

test('community: a place whose turn went unanswered goes after the others under any address it names, and an address it names is not held to it', async () => {
  t = 7_000_000;
  const b = makeProverBoard({ storage: store(), now }), batch = batchOn(b);
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  const p = gpu('f1');
  assert.equal(await ask(p), null);
  const b1 = await batch();
  assert.equal((await ask(p)).jobId, b1.jobId);
  assert.deepEqual(await answer(b, p, b1.jobId), { ok: true, status: 'proved' });
  // a machine that has had no turn is next, ahead of p
  t += 1000;
  const x1 = gpu('e1', 'place-x');
  assert.equal(await ask(x1), null); assert.equal(await ask(p), null);
  const b2 = await batch();
  assert.equal(await ask(p), null);
  assert.equal((await ask(x1)).jobId, b2.jobId);
  assert.deepEqual(await b.cancel({ jobId: b2.jobId }), { ok: true, status: 'cancelled' });
  // its turn lapsed: another address from the same place goes after p
  t += 1000;
  const x2 = gpu('e2', 'place-x');
  assert.equal(await ask(x2), null); assert.equal(await ask(p), null);
  const b3 = await batch();
  assert.equal(await ask(x2), null, 'its place let its last turn lapse: p first, whatever address it names');
  assert.equal((await ask(p)).jobId, b3.jobId);
  assert.deepEqual(await answer(b, p, b3.jobId), { ok: true, status: 'proved' });
  // p's address named from another place: a turn that lapses there counts against that place, and p, back at its own, is first again
  t += 1000;
  const elsewhere = gpu('f1', 'place-y');
  assert.equal(await ask(elsewhere), null);
  const b4 = await batch();
  assert.equal((await ask(elsewhere)).jobId, b4.jobId);
  assert.deepEqual(await b.cancel({ jobId: b4.jobId }), { ok: true, status: 'cancelled' });
  t += 1000;
  assert.equal(await ask(x2), null); assert.equal(await ask(p), null);
  const b5 = await batch();
  assert.equal(await ask(x2), null);
  assert.equal((await ask(p)).jobId, b5.jobId, 'the lapse stayed with place-y');
});

test('community: a race is answered only from the place that claimed it, and an address racing from one place may race from another', async () => {
  t = 8_000_000;
  const b = makeProverBoard({ storage: store(), now });
  const job = (s) => b.post({ class: 'public', stdin: Buffer.from(s).toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  const j1 = await job('race one'), j2 = await job('race two');
  const home = gpu('ab'), away = gpu('ab', 'place-elsewhere');
  assert.equal((await b.claim({ worker: home, classes: ['public'] })).jobId, j1.jobId);
  const cand = { publicValues: '0x' + 'ab'.repeat(64), proof: '0x' + 'cd'.repeat(260) };
  const otherPlace = { ok: false, code: 'other_place', error: 'this job was claimed from a different network address than this answer came from: answer from the connection that claimed it (a changed IP, a VPN or a line that switches between IPv4 and IPv6 does this)' };
  assert.deepEqual(await b.result({ worker: away, jobId: j1.jobId, error: 'gave up' }), otherPlace);
  assert.deepEqual(await b.result({ worker: away, jobId: j1.jobId, ...cand }), otherPlace);
  assert.deepEqual(await b.result({ worker: gpu('cd'), jobId: j1.jobId, ...cand }), { ok: false, error: 'not racing this job' }, 'a machine the job was never given to is not racing it');
  assert.equal((await b.claim({ worker: away, classes: ['public'] })).jobId, j2.jobId, 'the same address from another place races the next job');
  assert.equal(await b.claim({ worker: home, classes: ['public'] }), null, 'one job at a time from one place');
  assert.deepEqual(await b.result({ worker: home, jobId: j1.jobId, ...cand }), { ok: true, status: 'candidate' });
  const st = await b.status(j1.jobId);
  assert.deepEqual(st.race.map((c) => Object.keys(c).sort()), [['proof', 'publicValues', 'worker']], 'the relay reads no place');
});

test('a token machine takes the pool\'s waiting jobs before a tacit chain block, and the block once none waits', async () => {
  const b = makeProverBoard({ storage: store(), now });
  const block = await b.post({ class: 'public', program: 'tacit-block', stdin: Buffer.from('a block').toString('base64'), cycleLimit: 1e9, gasLimit: 1e9, deadline: now() / 1000 + 900, label: 'tacit-block' });
  t += 1000;
  const wrap = await b.post({ class: 'private', stdin: Buffer.from('a wrap').toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600, label: 'wrap' });
  const ask = (worker) => b.claim({ worker, classes: ['private', 'public'], programs: ['confidential', 'tacit-block'] });
  assert.equal((await ask(tacit)).jobId, wrap.jobId, 'the wrap posted after the block goes first');
  const other = await ask({ name: 'tacit-4090', classes: ['private', 'public'] });
  assert.equal(other.jobId, block.jobId, 'the block, once no other job waits');
  assert.equal(other.program, 'tacit-block');
});

// Batches of a fixed size (1 MB of input unless `mb` says otherwise), so a machine's time per MB is its time.
const sizedBatches = (b) => { let k = 0; return (mb = 1) => b.post({ class: 'public', program: 'btc-state', stdin: Buffer.alloc(Math.round(mb * 1_000_000), ++k % 251).toString('base64'), cycleLimit: 1e11, gasLimit: 1e11, deadline: now() / 1000 + 7200 }); };
// A machine's record from batches it proved in `secs` each: alone on the board (the others last asked over turnSeenMs ago), it takes each
// batch and its proof is taken.
const recordOf = async (b, batch, w, secs, n = 2) => {
  for (let i = 0; i < n; i++) {
    t += PROVER_BOARD.turnSeenMs + 1;
    await b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
    const job = await batch();
    assert.equal((await b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] })).jobId, job.jobId);
    t += secs * 1000;
    assert.deepEqual(await answer(b, w, job.jobId), { ok: true, status: 'proved' });
  }
};

test('batches by record: a machine\'s record is the batches taken from it and its usual time; a refused proof or a turn given back adds nothing', async () => {
  t = 20_000_000;
  const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: 0 } }), batch = sizedBatches(b);
  const f = gpu('f1');
  await recordOf(b, batch, f, 100, 1);
  let row = (await b.summary()).workers.find((x) => x.name === f.name);
  assert.deepEqual([row.batches, row.batchSecs], [1, 100]);
  await recordOf(b, batch, f, 200, 1);
  row = (await b.summary()).workers.find((x) => x.name === f.name);
  assert.deepEqual([row.batches, row.batchSecs], [2, 130], 'a running average: 0.7 of what it was and 0.3 of the new time');
  // a refused proof and a given-back turn
  t += PROVER_BOARD.turnSeenMs + 1;
  await b.claim({ worker: f, classes: ['public'], programs: ['btc-state'] });
  const bad = await batch();
  await b.claim({ worker: f, classes: ['public'], programs: ['btc-state'] });
  t += 10_000;
  assert.deepEqual(await answer(b, f, bad.jobId, false), { ok: true, status: 'queued' });
  row = (await b.summary()).workers.find((x) => x.name === f.name);
  assert.deepEqual([row.batches, row.batchSecs], [2, 130], 'only a proof the relay took counts');
  assert.equal((await b.summary()).workers.find((x) => x.name === gpu('99').name), undefined);
  assert.equal(goesByRecord('anything', 0), false, 'at 0 no batch goes by record');
  assert.equal(goesByRecord('anything', 100), true, 'at 100 every one does');
  const ids = Array.from({ length: 2000 }, (_, i) => `pb_job_${i}`), share = ids.filter((x) => goesByRecord(x, 50)).length / ids.length;
  assert.ok(share > 0.45 && share < 0.55, `about half by record at 50 (${share})`);
  assert.equal(goesByRecord('pb_job_7', 50), goesByRecord('pb_job_7', 50), 'the same batch the same way');
});

test('batches by record: a batch that goes by record goes to the fastest machines with a record, in turn among the best few; one in turn still goes to the longest waiting', async () => {
  t = 30_000_000;
  const fast = gpu('a1'), quick = gpu('b2'), slow = gpu('c3'), fresh = gpu('d4');
  for (const [pct, label] of [[100, 'by record'], [0, 'in turn']]) {
    const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: pct, bestOf: 2 } }), batch = sizedBatches(b);
    await recordOf(b, batch, fast, 90);
    await recordOf(b, batch, quick, 120);
    await recordOf(b, batch, slow, 1500);
    const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
    const got = [];
    for (let i = 0; i < 4; i++) {
      t += 1000;
      for (const w of [fresh, slow, quick, fast]) await ask(w);          // all four waiting, none proving
      const job = await batch();
      let who = null;
      for (const w of [fresh, slow, quick, fast]) { const r = await ask(w); if (r && r.jobId === job.jobId) { who = w; break; } }
      got.push(who.name.slice(4, 6));
      t += 30_000;
      await answer(b, who, job.jobId);
    }
    if (pct === 100) assert.deepEqual(got, ['a1', 'b2', 'a1', 'b2'], `${label}: the two fastest take turns, the slow machine and the new one wait`);
    else assert.deepEqual(got, ['d4', 'a1', 'b2', 'c3'], `${label}: the machine that never had a turn first, then each by how long since its last, the slow one included`);
  }
});

test('batches by record: a lane of one is no ranking, so with fewer than two machines with a record waiting the batch goes in turn and a machine without a record takes it', async () => {
  t = 35_000_000;
  const first = gpu('a1'), second = gpu('b2'), fresh = gpu('d4');
  const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: 100, bestWithin: 100 } }), batch = sizedBatches(b);   // bestOf 3, the default; speeds apart on purpose
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  await recordOf(b, batch, first, 300);                          // the only record on the board: slow, 300 s
  const takes = async (waiting) => {
    t += PROVER_BOARD.turnSeenMs + 1;
    for (const w of waiting) await ask(w);
    const job = await batch();
    let who = null;
    for (const w of waiting) { const r = await ask(w); if (r && r.jobId === job.jobId) { who = w; break; } }
    t += 20_000;
    if (who) await answer(b, who, job.jobId);
    return who && who.name.slice(4, 6);
  };
  assert.equal(await takes([first, fresh]), 'd4', 'one record alone does not take every by-record batch: the machine that never had a turn does');
  assert.equal(await takes([first, fresh]), 'a1', 'and then the machine longest since its turn, as in turn');
  // by now two machines have a record ('a1' slow, 'd4' fresh and fast), so a batch that goes by record goes to one of them: a third with a record joins, a fourth without never takes one
  await recordOf(b, batch, second, 120);
  const rookie = gpu('e5'), by = [];
  for (let i = 0; i < 4; i++) by.push(await takes([first, second, fresh, rookie]));
  assert.ok(by.every((x) => ['a1', 'b2', 'd4'].includes(x)), `with records waiting the batch goes by record, never to the machine without one (${by})`);
  assert.ok(new Set(by).size >= 2, `and round the machines that have one (${by})`);
  const solo = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: 100, bestOf: 1 } }), soloBatch = sizedBatches(solo);
  await recordOf(solo, soloBatch, first, 300);
  t += PROVER_BOARD.turnSeenMs + 1;
  await solo.claim({ worker: first, classes: ['public'], programs: ['btc-state'] }); await solo.claim({ worker: fresh, classes: ['public'], programs: ['btc-state'] });
  const job = await soloBatch();
  assert.equal((await solo.claim({ worker: first, classes: ['public'], programs: ['btc-state'] })).jobId, job.jobId, 'with bestOf 1 a lane of one is what was asked for');
});

test('batches by record: a machine with a record has three times its usual time to answer a turn, then the batch goes on and its place waits behind the others; one without keeps the batch\'s lease', async () => {
  t = 40_000_000;
  const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: 100, bestOf: 1 } }), batch = sizedBatches(b);
  const fast = gpu('a1'), other = gpu('e5'), fresh = gpu('d4');
  await recordOf(b, batch, fast, 150);                 // 150 s: 450 s to answer
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  t += PROVER_BOARD.turnSeenMs + 1;
  await ask(other); await ask(fast);
  const job = await batch();
  const turn = await ask(fast);
  assert.equal(turn.jobId, job.jobId);
  assert.equal(turn.leaseUntil, now() + 450_000, 'it is told how long it has');
  t += 449_000;
  await ask(other); await ask(fast);
  assert.equal(await ask(other), null, 'still its turn');
  t += 2000;
  await ask(fast);
  assert.equal((await ask(other)).jobId, job.jobId, 'past three times its usual time, the batch goes to the next machine');
  const s = await b.summary();
  assert.equal(s.workers.find((x) => x.name === fast.name).lapsed, 1, 'the unanswered turn counts against it');
  const lateAnswer = { publicValues: '0x' + '11'.repeat(64 * 8), proof: '0x' + '22'.repeat(260) };
  assert.deepEqual(await b.result({ worker: fast, jobId: job.jobId, ...lateAnswer }), { ok: true, status: 'candidate' }, 'its late answer is still a sound proof of the open batch: taken as a candidate');
  assert.deepEqual(await b.result({ worker: fast, jobId: job.jobId, ...lateAnswer }), { ok: true, status: 'candidate', duplicate: true }, 'and sent again it is told the same');
  assert.equal((await b.status(job.jobId)).race.length, 1, 'once, not twice');
  assert.equal((await b.summary()).workers.find((x) => x.name === fast.name).lapsed, 1, 'the late answer does not count its lapse a second time');
  // its place now waits behind the others, under any address: a fresh machine with no record takes the next batch, and keeps it past 450 s
  t += 1000;
  await ask(fast); await ask(fresh);
  const next = await batch();
  assert.equal(await ask(fast), null, 'a place whose turn went unanswered goes after the others');
  const mine = await ask(fresh);
  assert.equal(mine.jobId, next.jobId);
  assert.equal(mine.leaseUntil, Math.min(next ? (now() / 1000 + 7200) * 1000 : 0, now() + PROVER_BOARD.leaseMsByProgram['btc-state']), 'no record: the batch\'s own lease');
  t += 30 * 60_000;
  await ask(fresh);
  assert.equal(await ask(other), null, 'half an hour on, still the new machine\'s turn');
});

// A turn that ran past its time goes on to the next machine; the first machine's proof, made late, is a sound proof of the same open batch.
const lateRig = async (cfg = {}) => {
  t = 60_000_000;
  const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: 100, bestOf: 1, ...cfg } }), batch = sizedBatches(b);
  const fast = gpu('a1'), next = gpu('e5');
  await recordOf(b, batch, fast, 150);                 // 450 s to answer a turn
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  t += PROVER_BOARD.turnSeenMs + 1;
  await ask(next); await ask(fast);
  const job = await batch();
  assert.equal((await ask(fast)).jobId, job.jobId);
  t += 451_000;
  await ask(fast);
  assert.equal((await ask(next)).jobId, job.jobId, 'past its time the batch went on');
  return { b, ask, job, fast, next };
};
const pv = '0x' + '11'.repeat(64 * 8), pf = '0x' + '22'.repeat(260);

test('community batch: a handed-on turn\'s late proof is taken while the batch is open, judged like any, and the next machine is told plainly when it was first', async () => {
  const { b, job, fast, next } = await lateRig();
  assert.deepEqual(await b.result({ worker: fast, jobId: job.jobId, publicValues: pv, proof: pf }), { ok: true, status: 'candidate' });
  assert.deepEqual(await b.raceVerdict({ jobId: job.jobId, worker: fast.name, ok: true }), { ok: true, status: 'proved' });
  assert.equal((await b.status(job.jobId)).worker, fast.name, 'the batch is its proof');
  // the answer sent again after the relay took it (the reply lost on the way): still told it was taken
  assert.deepEqual(await b.result({ worker: fast, jobId: job.jobId, publicValues: pv, proof: pf }), { ok: true, status: 'proved', duplicate: true });
  // the machine that had the batch next is told why its proof is not wanted
  assert.deepEqual(await b.result({ worker: next, jobId: job.jobId, publicValues: pv, proof: pf }), { ok: false, code: 'job_proved', error: 'job is proved' });
});

test('community batch: a late proof that does not pass counts against the machine that made it, and the next machine goes on', async () => {
  const { b, job, fast, next } = await lateRig();
  assert.equal((await b.result({ worker: fast, jobId: job.jobId, publicValues: pv, proof: pf })).status, 'candidate');
  assert.deepEqual(await b.raceVerdict({ jobId: job.jobId, worker: fast.name, ok: false }), { ok: true, status: 'queued' });
  assert.equal((await b.summary()).workers.find((x) => x.name === fast.name).bad, 1);
  assert.equal((await b.status(job.jobId)).status, 'queued', 'the batch is still open for the next machine');
  assert.deepEqual(await b.result({ worker: next, jobId: job.jobId, publicValues: pv, proof: pf }), { ok: true, status: 'candidate' });
  assert.deepEqual(await b.result({ worker: fast, jobId: job.jobId, publicValues: pv, proof: '0x' + '33'.repeat(260) }), { ok: false, code: 'answered', error: 'this machine has already answered this job' }, 'one answer a turn');
});

test('community batch: a late answer holds the batch after the turn it was handed to has dropped out, and a third machine is not given it', async () => {
  const { b, ask, job, fast, next } = await lateRig();
  const third = gpu('g7');
  assert.equal(await ask(third), null, 'c is proving it');
  assert.equal((await b.result({ worker: fast, jobId: job.jobId, publicValues: pv, proof: pf })).status, 'candidate');
  assert.equal((await b.result({ worker: next, jobId: job.jobId, error: 'out of memory' })).status, 'dropped');
  t += 1000;
  assert.equal(await ask(third), null, 'no one is proving it, and the late answer waits on the relay\'s check: not the third machine\'s');
  assert.equal((await b.summary()).workers.find((x) => x.name === third.name).turns, 0);
  assert.deepEqual(await b.raceVerdict({ jobId: job.jobId, worker: fast.name, ok: false }), { ok: true, status: 'queued' });
  assert.equal((await ask(third)).jobId, job.jobId, 'once the relay has refused it the batch is free');
});

test('community batch: a handed-on turn that gives up late drops out without a second mark, and its place keeps the one it had', async () => {
  const { b, job, fast, next } = await lateRig();
  const lapsedOf = async (w) => (await b.summary()).workers.find((x) => x.name === w.name).lapsed;
  assert.equal(await lapsedOf(fast), 1, 'counted when the turn ran out');
  assert.deepEqual(await b.result({ worker: fast, jobId: job.jobId, error: 'ran out of memory' }), { ok: true, status: 'dropped' });
  assert.equal(await lapsedOf(fast), 1, 'not counted again');
  assert.equal((await b.status(job.jobId)).status, 'queued', 'the next machine\'s turn goes on');
  assert.equal((await b.summary()).workers.find((x) => x.name === next.name).racing, 'btc-state');
});

test('community records: a machine that proves a batch while more than communityKept others keep asking keeps its record, and the next batch goes round', async () => {
  t = 90_000_000;
  const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: 0 } }), batch = batchOn(b);
  const hex = (i) => i.toString(16).padStart(40, '0');
  const crowd = Array.from({ length: PROVER_BOARD.communityKept + 40 }, (_, i) => ({ name: 'c-0x' + hex(i + 1), classes: ['public'], community: true, client: `place-${i + 1}` }));
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  const round = async (skip = null) => { let got = null; for (const w of crowd) if (w !== skip) { const r = await ask(w); if (r) got = [w, r]; } return got; };
  await round();
  // everyone asks (nothing waits), the batch is posted, everyone asks again: the turn is the board's pick among all of them
  const turn = async () => { await round(); const j = await batch(); await round(); const row = (await b.summary()).workers.find((x) => x.racing === 'btc-state'); return [j, row && crowd.find((w) => w.name === row.name)]; };
  const [j1, first] = await turn();
  assert.ok(first, 'a machine has the turn');
  // it proves for ten minutes (asking nothing) while the others go on asking every five seconds
  for (let k = 0; k < 120; k++) { t += 5000; await round(first); }
  assert.deepEqual(await answer(b, first, j1.jobId), { ok: true, status: 'proved' });
  for (let k = 0; k < 12; k++) { t += 5000; await round(); }
  const row = (await b.summary()).workers.find((x) => x.name === first.name);
  assert.deepEqual([row.proved, row.turns, row.batches], [1, 1, 1], 'its record is kept');
  assert.ok(row.lastSeenSeconds != null);
  // the next batch is another machine's turn: the one longest since its turn, not the first address again
  const [, second] = await turn();
  assert.ok(second && second.name !== first.name, 'the batch goes round');
  const kept = (await b.summary()).workers.filter((x) => x.community).length;
  assert.ok(kept <= crowd.length, 'and the rows are still bounded by who asked');
});

test('community batch: PROVER_BOARD_TURN_LATE=0 refuses the late proof and says its turn ended; an ended job and another network are each named', async () => {
  const off = await lateRig({ turnLate: 0 });
  assert.deepEqual(await off.b.result({ worker: off.fast, jobId: off.job.jobId, publicValues: pv, proof: pf }), { ok: false, code: 'turn_over', error: 'this machine\'s turn on the batch ended and the batch went on to another machine' });
  assert.equal((await off.b.status(off.job.jobId)).race.length, 0);
  // the late answer is placed by where the machine took the batch from, as ever
  const on = await lateRig();
  const elsewhere = { ...on.fast, client: 'place-elsewhere' };
  assert.equal((await on.b.result({ worker: elsewhere, jobId: on.job.jobId, publicValues: pv, proof: pf })).code, 'other_place');
  // the relay gave the batch up: said so, not 'not racing'
  assert.deepEqual(await on.b.cancel({ jobId: on.job.jobId }), { ok: true, status: 'cancelled' });
  assert.deepEqual(await on.b.result({ worker: on.fast, jobId: on.job.jobId, publicValues: pv, proof: pf }), { ok: false, code: 'job_cancelled', error: 'job is cancelled' });
  assert.deepEqual(await on.b.result({ worker: on.next, jobId: on.job.jobId, error: 'gave up' }), { ok: false, code: 'job_cancelled', error: 'job is cancelled' });
});

test('community batch: a proof sent again after its first reply was lost is told the same; a race\'s racer that has answered is not racing any more', async () => {
  t = 70_000_000;
  const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: 0 } }), batch = sizedBatches(b);
  const w = gpu('b2'), v = gpu('c3');
  const ask = (x) => b.claim({ worker: x, classes: ['public'], programs: ['btc-state'] });
  t += PROVER_BOARD.turnSeenMs + 1;
  await ask(w); await ask(v);
  const job = await batch();
  const turn = (await ask(w)) || (await ask(v));
  const holder = turn ? (await b.summary()).workers.find((x) => x.racing === 'btc-state').name : null;
  const mine = holder === w.name ? w : v;
  assert.equal(turn.jobId, job.jobId);
  assert.deepEqual(await b.result({ worker: mine, jobId: job.jobId, publicValues: pv, proof: pf }), { ok: true, status: 'candidate' });
  assert.deepEqual(await b.result({ worker: mine, jobId: job.jobId, publicValues: pv, proof: pf.toUpperCase().replace('0X', '0x') }), { ok: true, status: 'candidate', duplicate: true }, 'the same proof in other letters is the same proof');
  assert.equal((await b.status(job.jobId)).race.length, 1);
  // a race's racer (not a batch) that has answered is not racing it any more, as before
  const race = await b.post({ class: 'public', stdin: Buffer.from('a plain race').toString('base64'), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  const r = gpu('d4');
  assert.equal((await b.claim({ worker: r, classes: ['public'] })).jobId, race.jobId);
  assert.equal((await b.result({ worker: r, jobId: race.jobId, publicValues: pv, proof: pf })).status, 'candidate');
  assert.deepEqual(await b.result({ worker: r, jobId: race.jobId, publicValues: pv, proof: '0x' + '44'.repeat(260) }), { ok: false, error: 'not racing this job' });
});

test('batches by record: a machine is timed per MB of input, so a bigger batch gives it longer to answer and a big one proved does not make it look slow', async () => {
  t = 50_000_000;
  const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: 100 } }), batch = sizedBatches(b);
  const big = gpu('a1'), small = gpu('b2');
  // big proves 3 MB batches in 300 s (100 s per MB); small proves 1 MB batches in 150 s (150 s per MB)
  for (let i = 0; i < 2; i++) {
    t += PROVER_BOARD.turnSeenMs + 1;
    await b.claim({ worker: big, classes: ['public'], programs: ['btc-state'] });
    const job = await batch(3);
    assert.equal((await b.claim({ worker: big, classes: ['public'], programs: ['btc-state'] })).jobId, job.jobId);
    t += 300_000;
    await answer(b, big, job.jobId);
  }
  await recordOf(b, (mb) => batch(mb), small, 150);
  const rows = (await b.summary()).workers;
  assert.deepEqual(['a1', 'b2'].map((h) => rows.find((x) => x.name === gpu(h).name).batchSecs), [300, 150], 'the summary shows each machine\'s usual time');
  t += 1000;
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  await ask(small); await ask(big);
  const two = await batch(2);
  assert.equal(await ask(small), null, 'per MB, big is the faster machine though its batches took longer');
  const turn = await ask(big);
  assert.equal(turn.jobId, two.jobId);
  assert.equal(turn.leaseUntil, now() + 3 * 100 * 2 * 1000, 'three times 100 s per MB for a 2 MB batch: 600 s');
});

test('batches by record: only machines within twice the fastest\'s time per MB share them, so one far ahead takes them all, and the others stand in while it is away', async () => {
  t = 55_000_000;
  const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, bestPct: 100 } }), batch = sizedBatches(b);
  const ahead = gpu('a1'), slow = gpu('b2'), slower = gpu('c3');
  await recordOf(b, batch, ahead, 60);
  await recordOf(b, batch, slow, 300);
  await recordOf(b, batch, slower, 450);
  const takes = async (waiting) => {
    t += PROVER_BOARD.turnSeenMs + 1;
    for (const w of waiting) await b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
    const job = await batch();
    let who = null;
    for (const w of waiting) { const r = await b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] }); if (r && r.jobId === job.jobId) { who = w; break; } }
    t += who === ahead ? 60_000 : who === slow ? 300_000 : 450_000;
    await answer(b, who, job.jobId);
    return who.name.slice(4, 6);
  };
  const got = [];
  for (let i = 0; i < 3; i++) got.push(await takes([slower, slow, ahead]));
  assert.deepEqual(got, ['a1', 'a1', 'a1']);
  const away = [];
  for (let i = 0; i < 4; i++) away.push(await takes([slower, slow]));
  assert.deepEqual(away, ['b2', 'c3', 'b2', 'c3'], 'with it away, those within twice the next fastest take turns');
});

// ── Tacit chain blocks by draw ─────────────────────────────────────────────────────────────────────────────────────────────────────
// An open race gives every block to the fastest machine; the draw gives each place odds in proportion to its speed, as hashpower does.
const blockOn = (b) => { let k = 0; return () => b.post({ class: 'public', program: 'tacit-block', stdin: Buffer.from(`block ${++k} ${t}`).toString('base64'), cycleLimit: 1e8, gasLimit: 1e9, deadline: now() / 1000 + 900 }); };
const drawBoard = (extra = {}) => { const st = store(); return { st, b: makeProverBoard({ storage: st, now, cfg: { ...PROVER_BOARD, drawPct: 100, drawNew: 15, ...extra } }) }; };
const askBlock = (b, w) => b.claim({ worker: w, classes: ['public'], programs: ['tacit-block'] });
// seen by the board, each with a proof already taken from it (an address that has proved nothing holds no ticket)
const ready = async (st, b, machines) => { for (const w of machines) await askBlock(b, w); const ws = await st.getWorkers(); for (const w of machines) ws[w.name].proved = 1; await st.putWorkers(ws); };

test('draw: a ticket wins in proportion to its weight, the same winner for every reader, and a block goes by draw at the share set', () => {
  let fast = 0;
  for (let i = 0; i < 20000; i++) if (drawWinner(`job${i}`, [['a', 10], ['b', 1]]) === 'a') fast++;
  assert.ok(fast / 20000 > 0.895 && fast / 20000 < 0.925, `10 to 1 wins about 91% (${fast / 200}%)`);
  assert.equal(drawWinner('x', [['a', 1], ['b', 2]]), drawWinner('x', [['b', 2], ['a', 1]]), 'the order tickets are read in changes nothing');
  assert.equal(drawWinner('x', [['a', 0]]), null, 'no weight, no ticket');
  assert.equal(drawWinner('x', []), null);
  let n = 0;
  for (let i = 0; i < 2000; i++) if (goesByDraw(`id${i}`, 30)) n++;
  assert.ok(n > 520 && n < 680, `30% go by draw (${n} of 2000)`);
  assert.equal(goesByDraw('anything', 0), false, '0 is off');
  assert.equal(goesByDraw('anything', 100), true);
  assert.deepEqual([proverBoardConfig({}).drawPct, proverBoardConfig({ PROVER_BOARD_BLOCK_DRAW_PCT: '40' }).drawPct, proverBoardConfig({ PROVER_BOARD_BLOCK_DRAW_PCT: '400' }).drawPct, proverBoardConfig({ PROVER_BOARD_BLOCK_DRAW_NEW: '95' }).drawNew],
    [0, 40, 100, 90], 'off unless set; a share is at most all of them; new places at most 90 of the odds');
});

test('draw: off by default, a block is raced as before', async () => {
  t = 20_000_000;
  const st = store(), b = makeProverBoard({ storage: st, now }), block = blockOn(b);
  const x = gpu('d1'), y = gpu('e2');
  await ready(st, b, [x, y]);
  const j = await block();
  assert.equal((await askBlock(b, x)).jobId, j.jobId);
  assert.equal((await askBlock(b, y)).jobId, j.jobId, 'both race it');
});

test('draw: the block is held for the drawn machine, which proves it and earns a record; the summary shows it', async () => {
  t = 21_000_000;
  const { st, b } = drawBoard(), block = blockOn(b);
  const x = gpu('d1'), y = gpu('e2');
  await ready(st, b, [x, y]);
  const j = await block();
  const gx = await askBlock(b, x), gy = await askBlock(b, y);
  assert.equal([gx, gy].filter(Boolean).length, 1, 'one machine is drawn');
  const [won, other] = gx ? [x, y] : [y, x];
  assert.equal(await askBlock(b, other), null, 'held while the drawn machine proves it');
  assert.equal((gx || gy).leaseUntil, now() + PROVER_BOARD.drawNewMs, 'a machine with no record has drawNewMs');
  t += 4000;
  assert.deepEqual(await answer(b, won, j.jobId), { ok: true, status: 'proved' });
  const row = (await b.summary()).workers.find((w) => w.name === won.name);
  assert.deepEqual([row.blocks, row.blockSecs], [1, 4], 'its record: one block in 4 s');
  assert.deepEqual([row.draws, row.drawMissed], [1, 0], 'drawn once, and it came');
  assert.equal((await b.summary()).workers.find((w) => w.name === other.name).draws, undefined, 'the other was not drawn');
  const day = Math.floor(now() / 86400000);
  assert.deepEqual((await b.credits(day)).body.miners.map((m) => m.points), [PROVER_BOARD.pointsByProgram['tacit-block']], 'paid as a block always was');
});

test('draw: a drawn machine that lets the block lapse, gives it back or answers wrongly opens it to the race, and its place goes after the others', async () => {
  t = 22_000_000;
  for (const how of ['lapse', 'error', 'bad']) {
    const { st, b } = drawBoard(), block = blockOn(b);
    const x = gpu('d1'), y = gpu('e2');
    await ready(st, b, [x, y]);
    const j = await block();
    const gx = await askBlock(b, x), gy = await askBlock(b, y);
    const [won, other] = gx ? [x, y] : [y, x];
    if (how === 'lapse') t += PROVER_BOARD.drawNewMs + 1;
    if (how === 'error') await b.result({ worker: won, jobId: j.jobId, error: 'out of memory' });
    if (how === 'bad') { t += 1000; await answer(b, won, j.jobId, false); }
    if (how === 'lapse') await askBlock(b, won); // still seen: it asks again
    const g = await askBlock(b, other);
    assert.equal(g && g.jobId, j.jobId, `${how}: the race's now`);
    assert.ok(!g.leaseUntil || g.leaseUntil === j.deadline * 1000 || g.leaseUntil > now(), `${how}: raced with the block's own lease`);
    const trouble = await st.getTrouble();
    assert.ok(trouble[won.client] != null, `${how}: the drawn machine's place goes after the others`);
    t += 60_000;
  }
});

test('draw: a drawn machine that never comes for the block leaves it to the race after drawOfferMs', async () => {
  t = 23_000_000;
  const { st, b } = drawBoard(), block = blockOn(b);
  const x = gpu('d1'), y = gpu('e2');
  await ready(st, b, [x, y]);
  let j = null;
  for (let i = 0; i < 40 && !j; i++) {
    const c = await block();
    const g = await askBlock(b, y);
    if (g) { await b.cancel({ jobId: c.jobId }); continue; } // y was drawn: free it and try another block
    j = c;                                                    // x was drawn, and x is not asking
  }
  assert.ok(j, 'some block is drawn for x');
  assert.equal(await askBlock(b, y), null, 'held for x');
  t += PROVER_BOARD.drawOfferMs;
  assert.equal((await askBlock(b, y)).jobId, j.jobId, 'x never came: the race\'s');
  const xr = (await b.summary()).workers.find((w) => w.name === x.name);
  assert.ok(xr.draws >= 1 && xr.drawMissed === 1, `x is shown drawn and missed once (${JSON.stringify(xr)})`);
});

test('draw: odds follow speed, places without a record share their slice, and one place is one ticket whatever it calls itself', async () => {
  t = 24_000_000;
  // a board holds maxPending jobs (an ended one stays readable for an hour), so the blocks are drawn 40 to a fresh board
  const tally = async (machines, records, n = 300) => {
    const won = {};
    for (let done = 0; done < n; done += 40) {
      const { st, b } = drawBoard(), block = blockOn(b);
      for (const w of machines) await askBlock(b, w);
      const ws = await st.getWorkers();
      for (const w of machines) ws[w.name].proved = 1;
      for (const [name, secs] of Object.entries(records)) Object.assign(ws[name], { blocks: 3, blockSecs: secs });
      await st.putWorkers(ws);
      for (let i = 0; i < Math.min(40, n - done); i++) {
        t += 1;                                                   // a new block, a new id
        const j = await block();
        for (const w of machines) { const g = await askBlock(b, w); if (g) { won[w.client] = (won[w.client] || 0) + 1; break; } }
        await b.cancel({ jobId: j.jobId });
      }
    }
    return won;
  };
  const fast = gpu('a1'), slow = gpu('b2');
  const sp = await tally([fast, slow], { [fast.name]: 5, [slow.name]: 50 });
  assert.ok(sp[fast.client] / 300 > 0.85 && sp[fast.client] / 300 < 0.96, `5 s against 50 s wins about 91% (${JSON.stringify(sp)})`);
  assert.ok(sp[slow.client] > 0, 'and the slower machine still wins its share');
  const fresh = [gpu('c3'), gpu('d4'), gpu('e5')];
  const nw = await tally([fast, ...fresh], { [fast.name]: 5 });
  const others = fresh.reduce((s, w) => s + (nw[w.client] || 0), 0);
  assert.ok(others / 300 > 0.09 && others / 300 < 0.22, `places with no record share about 15% (${others} of 300)`);
  const p = gpu('f6', 'one-place'), q = gpu('a7', 'one-place'), r = gpu('b8', 'other-place');
  const pl = await tally([p, q, r], {});
  assert.ok(pl['one-place'] / 300 > 0.4 && pl['one-place'] / 300 < 0.6, `two addresses at one place hold one ticket: about half, not two thirds (${JSON.stringify(pl)})`);
  const slowest = gpu('c9');
  const cut = await tally([fast, slowest], { [fast.name]: 5, [slowest.name]: PROVER_BOARD.drawMaxSecs + 1 });
  assert.equal(cut[slowest.client] || 0, 0, 'a machine slower than drawMaxSecs is left to the race');
});

test('draw: an address that has proved nothing on the board holds no ticket, so the block is raced as before', async () => {
  t = 25_000_000;
  const { b } = drawBoard(), block = blockOn(b);
  const x = gpu('d1'), y = gpu('e2');
  await askBlock(b, x); await askBlock(b, y);                     // seen, never proved anything
  const j = await block();
  assert.equal((await askBlock(b, x)).jobId, j.jobId);
  assert.equal((await askBlock(b, y)).jobId, j.jobId, 'no one to draw: both race it');
});

test('draw: past 1.5 times its usual time the race joins the drawn machine, which keeps its claim, can still win, and is not marked down', async () => {
  t = 26_000_000;
  const { st, b } = drawBoard(), block = blockOn(b);
  const x = gpu('d1'), y = gpu('e2');
  await ready(st, b, [x, y]);
  const j = await block();
  const gx = await askBlock(b, x), gy = await askBlock(b, y);
  const [won, other] = gx ? [x, y] : [y, x];
  t += PROVER_BOARD.drawNewHedgeMs - 1;
  assert.equal(await askBlock(b, other), null, 'alone until its hedge time');
  t += 2;
  assert.equal((await askBlock(b, other)).jobId, j.jobId, 'then the race joins it');
  assert.deepEqual(await answer(b, won, j.jobId), { ok: true, status: 'proved' }, 'the drawn machine answers first and is paid');
  assert.equal((await st.getTrouble())[won.client], undefined, 'slow is not a lapse: its place keeps its standing');
});

test('draw: made once per block and kept on it, so a machine that turns up after the draw cannot move it', async () => {
  t = 27_000_000;
  let tested = 0;
  for (let k = 0; k < 40; k++) {
    t += 1;                                                       // a new block id each time, so a new draw
    const { st, b } = drawBoard(), block = blockOn(b);
    const a = gpu('a1'), c = gpu('c3'), late = gpu('f6');
    await ready(st, b, [a, c]);
    const j = await block();
    if (await askBlock(b, a)) continue;                           // a was drawn: nothing to test on this block
    // c was drawn. Before c asks, another machine turns up and becomes eligible (it has proved something).
    await askBlock(b, late);
    const ws = await st.getWorkers(); ws[late.name].proved = 1; await st.putWorkers(ws);
    assert.equal(await askBlock(b, late), null, 'a machine that turned up after the draw cannot take the block');
    assert.equal((await askBlock(b, c)).jobId, j.jobId, 'the drawn machine still can');
    tested++;
  }
  assert.ok(tested >= 8, `enough blocks were drawn for the other machine to test it (${tested})`);
});

test('draw: a drawn block whose claim answer was lost is handed again inside its time, and not to another machine', async () => {
  t = 27_500_000;
  let tested = 0;
  for (let k = 0; k < 40 && tested < 5; k++) {
    t += 1;
    const { st, b } = drawBoard(), block = blockOn(b);
    const a = gpu('a1'), c = gpu('c3');
    await ready(st, b, [a, c]);
    const j = await block();
    const first = await askBlock(b, a);
    if (!first) continue;
    t += PROVER_BOARD.rehandGapMs + 1000;
    assert.equal(await askBlock(b, c), null);
    assert.deepEqual(await askBlock(b, a), first);
    t = first.leaseUntil + 1;
    const after = await askBlock(b, a);
    assert.equal(after, null, 'not once its time has run out');
    assert.equal((await st.getJob(j.jobId)).racers.filter((x) => x === a.name).length, 1);
    tested++;
  }
  assert.ok(tested >= 3);
});

test('draw: a drawn machine that answered with the public values that landed is not counted as having missed the block, unless its proof was refused', async () => {
  for (const [verdict, counted] of [[null, false], ['pending', false], [false, true], ['other values', true], ['late', true]]) {
    t = 27_800_000;
    let ran = false;
    for (let k = 0; k < 60 && !ran; k++) {
      t += 1;
      const { st, b } = drawBoard(), block = blockOn(b);
      const a = gpu('a1'), c = gpu('c3');
      await ready(st, b, [a, c]);
      const ws = await st.getWorkers();
      Object.assign(ws[a.name], { blocks: 3, blockSecs: 5, blockFelt: 6 }); await st.putWorkers(ws);
      const j = await block();
      if (!(await askBlock(b, a))) continue;
      ran = true;
      t += PROVER_BOARD.drawHedgeMinMs + 1;
      assert.equal((await askBlock(b, c))?.jobId, j.jobId, 'the race has joined, the drawn machine still in its time');
      const say = (w, pv = '11') => b.result({ worker: w, jobId: j.jobId, publicValues: '0x' + pv.repeat(64 * 8), proof: '0x' + '22'.repeat(260) });
      if (verdict === 'late') { await say(c); t += 1000; await say(a); }
      else {
        await say(a, verdict === 'other values' ? '33' : '11');
        if (verdict !== 'pending') await b.raceVerdict({ jobId: j.jobId, worker: a.name, ok: verdict === false ? false : null });
        t += 1000;
        await say(c);
      }
      assert.deepEqual(await b.raceVerdict({ jobId: j.jobId, worker: c.name, ok: true }), { ok: true, status: 'proved' });
      assert.equal((await st.getWorkers())[a.name].blockFelt !== 6, counted, String(verdict));
    }
    assert.ok(ran, `drawn for a (${verdict})`);
  }
});

// ── a machine's standing, for its owner ──────────────────────────────────────────────────────────────────────────────────────────────
const addrOf = (w) => w.name.slice(2);

test('standing: an address the board has not seen says so, and a malformed one is refused', async () => {
  t = 28_000_000;
  const { b } = drawBoard();
  const s = await b.standing('0x' + 'ab'.repeat(20));
  assert.deepEqual([s.ok, s.found], [true, false]);
  assert.match(s.text, /has not seen 0xabab\.\.\.abab yet/);
  for (const bad of ['', 'nope', '0x12', '0x' + 'zz'.repeat(20)]) assert.equal((await b.standing(bad)).ok, false, `refused: ${bad}`);
});

test('standing: each reason a machine is not in the block draw is said, in the order it can be fixed', async () => {
  t = 29_000_000;
  const { st, b } = drawBoard();
  const x = gpu('d1'), y = gpu('e2');
  await askBlock(b, x); await askBlock(b, y);
  const say = async (w) => b.standing(addrOf(w));
  // seen, but nothing proved yet
  let s = await say(x);
  assert.equal(s.inDraw, false); assert.match(s.why, /needs one accepted proof of any kind first/);
  // it has proved something and holds a ticket: its odds are its slice
  const ws = await st.getWorkers(); ws[x.name].proved = 1; ws[y.name].proved = 1; await st.putWorkers(ws);
  s = await say(x);
  assert.equal(s.inDraw, true); assert.equal(s.why, null);
  assert.ok(s.oddsPct > 0 && s.oddsPct <= 100, `odds are a share (${s.oddsPct})`);
  assert.match(s.text, /In the block draw now/);
  // a record sets its odds by speed; two machines' odds add up to the whole
  const w2 = await st.getWorkers(); Object.assign(w2[x.name], { blocks: 5, blockSecs: 5 }); Object.assign(w2[y.name], { blocks: 5, blockSecs: 20 }); await st.putWorkers(w2);
  const [sx, sy] = [await say(x), await say(y)];
  assert.ok(Math.abs(sx.oddsPct + sy.oddsPct - 100) < 0.2, `the two add up to the whole (${sx.oddsPct} + ${sy.oddsPct})`);
  assert.ok(Math.abs(sx.oddsPct - 80) < 0.2, '5 s against 20 s: four in five');
  assert.deepEqual([sx.blocks, sx.blockSecs], [5, 5]);
  // it stops asking
  t += PROVER_BOARD.turnSeenMs + 1000;
  s = await say(x); assert.equal(s.inDraw, false); assert.match(s.why, /not asking for work right now/);
  // too slow for the draw
  await askBlock(b, x);
  const w3 = await st.getWorkers(); w3[x.name].blockSecs = PROVER_BOARD.drawMaxSecs + 5; await st.putWorkers(w3);
  s = await say(x); assert.match(s.why, /over 60 s, so blocks stay with faster machines/);
  // not offering blocks: it keeps asking, but its claims name no blocks for over a minute (one that offered them a few seconds ago still holds its ticket)
  await b.claim({ worker: y, classes: ['public'], programs: ['confidential'] });
  s = await say(y); assert.doesNotMatch(s.why || '', /has not offered Tacit chain blocks/, 'a claim that names fewer programs does not take the ticket away');
  for (let i = 0; i < 4; i++) { t += 20_000; await b.claim({ worker: y, classes: ['public'], programs: ['confidential'] }); }
  s = await say(y); assert.match(s.why, /has not offered Tacit chain blocks in the last minute/);
});

test('standing: the odds it quotes are the odds the draw uses, and a drawn machine shows its draws', async () => {
  t = 30_000_000;
  const { st, b } = drawBoard(), block = blockOn(b);
  const x = gpu('d1'), y = gpu('e2'), z = gpu('f3');
  await ready(st, b, [x, y, z]);
  const ws = await st.getWorkers();
  Object.assign(ws[x.name], { blocks: 3, blockSecs: 4 }); Object.assign(ws[y.name], { blocks: 3, blockSecs: 12 }); Object.assign(ws[z.name], { blocks: 3, blockSecs: 36 });
  await st.putWorkers(ws);
  const quoted = {}; for (const w of [x, y, z]) quoted[w.client] = (await b.standing(addrOf(w))).oddsPct / 100;
  assert.ok(Math.abs(Object.values(quoted).reduce((s, v) => s + v, 0) - 1) < 0.01, 'the three quoted shares make one');
  const won = {};
  for (let done = 0; done < 600; done += 40) {
    const fresh = drawBoard(), blk = blockOn(fresh.b);
    for (const w of [x, y, z]) await askBlock(fresh.b, w);
    const w2 = await fresh.st.getWorkers();
    for (const [w, secs] of [[x, 4], [y, 12], [z, 36]]) Object.assign(w2[w.name], { proved: 1, blocks: 3, blockSecs: secs });
    await fresh.st.putWorkers(w2);
    for (let i = 0; i < 40; i++) {
      t += 1; const j = await blk();
      for (const w of [x, y, z]) { const g = await askBlock(fresh.b, w); if (g) { won[w.client] = (won[w.client] || 0) + 1; break; } }
      await fresh.b.cancel({ jobId: j.jobId });
    }
  }
  for (const w of [x, y, z]) assert.ok(Math.abs((won[w.client] || 0) / 600 - quoted[w.client]) < 0.07, `${w.client}: quoted ${quoted[w.client].toFixed(2)}, drawn ${((won[w.client] || 0) / 600).toFixed(2)}`);
  const j = await block();
  const g = await askBlock(b, x) || await askBlock(b, y) || await askBlock(b, z);
  assert.ok(g, 'one of them is drawn');
  const drawn = [x, y, z].find((w) => w.name !== undefined && g);
  const rows = await Promise.all([x, y, z].map((w) => b.standing(addrOf(w))));
  assert.equal(rows.reduce((s, r) => s + r.draws, 0), 1, 'one draw is on one machine\'s record');
  assert.match(rows.find((r) => r.draws).text, /Drawn for 1 block, all taken/);
  void drawn; void j;
});


test('draw: a machine whose latest claim names fewer programs still holds its ticket for a minute, and loses it after', async () => {
  t = 31_000_000;
  const { st, b } = drawBoard(), block = blockOn(b);
  const x = gpu('d1');
  await ready(st, b, [x]);
  assert.equal((await b.standing(addrOf(x))).inDraw, true, 'offering blocks');
  // its latest claim names only Bitcoin batches (a second worker under the address, say): the blocks it offered a moment ago still stand
  await b.claim({ worker: x, classes: ['public'], programs: ['btc-state'] });
  t += 5000;
  assert.equal((await b.standing(addrOf(x))).inDraw, true, 'still in the draw');
  const j = await block();
  assert.equal((await askBlock(b, x)).jobId, j.jobId, 'and it can take the block it is drawn for');
  // a minute with no claim naming blocks, though it keeps asking
  for (let i = 0; i < 4; i++) { t += 20_000; await b.claim({ worker: x, classes: ['public'], programs: ['btc-state'] }); }
  const s = await b.standing(addrOf(x));
  assert.equal(s.inDraw, false); assert.match(s.why, /has not offered Tacit chain blocks in the last minute/);
});

test('standing: odds under one in a hundred are said as less than one, not rounded up to one', async () => {
  t = 32_000_000;
  const { st, b } = drawBoard({ drawSeats: 30 });                // a seat for each of the thirty, as before turns
  const fast = gpu('a1');
  const fresh = Array.from({ length: 30 }, (_, i) => gpu(i.toString(16).padStart(2, '0'), `place-n${i}`));   // thirty distinct machines at thirty places
  await ready(st, b, [fast, ...fresh]);
  const ws = await st.getWorkers(); Object.assign(ws[fast.name], { blocks: 5, blockSecs: 4 }); await st.putWorkers(ws);
  const s = await b.standing(addrOf(fresh[0]));
  assert.ok(s.inDraw && s.oddsPct < 1, `a newcomer among thirty holds under one in a hundred (${s.oddsPct}%)`);
  assert.match(s.text, /less than 1 in 100 of the blocks/);
  assert.doesNotMatch(s.text, /about 1 in 100|about less/);
  assert.match((await b.standing(addrOf(fast))).text, /about \d+ in 100 of the blocks drawn this minute/, 'a whole number of hundredths keeps its "about"');
});

test('draw: places with no record take turns: only the longest waiting hold a ticket, a drawn one goes to the back of the line, and one that stops asking gives its seat on', async () => {
  t = 33_000_000;
  const { st, b } = drawBoard({ drawNew: 90, drawSeats: 3 }), block = blockOn(b);
  const fast = gpu('a0'), news = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'].map((h) => gpu(h));
  for (const w of [fast, ...news]) { await askBlock(b, w); t += 1000; }          // the board sees them in this order
  for (const w of [fast, ...news]) await askBlock(b, w);                          // and all are asking now
  const ws = await st.getWorkers();
  for (const w of [fast, ...news]) ws[w.name].proved = 1;
  Object.assign(ws[fast.name], { blocks: 5, blockSecs: 4 });
  await st.putWorkers(ws);
  const row = (w) => b.standing(addrOf(w));
  let rows = await Promise.all(news.map(row));
  assert.deepEqual(rows.map((r) => r.inDraw), [true, true, true, false, false, false], 'the three that waited longest hold the tickets');
  assert.deepEqual(rows.slice(3).map((r) => [r.line.position, r.line.ahead, r.line.of]), [[4, 1, 6], [5, 2, 6], [6, 3, 6]], 'the rest are told their place in line');
  assert.match(rows[3].why, /number 4 in line, so 1 machine must be drawn before it holds a ticket/);
  assert.match(rows[5].why, /number 6 in line, so 3 machines must be drawn/);
  assert.ok(rows.slice(0, 3).every((r) => Math.abs(r.oddsPct - 30) < 0.5), `each seat holds a third of 90 in 100 (${rows.slice(0, 3).map((r) => r.oddsPct)})`);
  assert.deepEqual([rows[0].line.position, rows[0].line.ahead], [1, 0], 'a machine holding a ticket is at the front of the line');
  assert.equal((await row(fast)).line, null, 'a machine with a record is in no line');
  // each block drawn for a newcomer sends that newcomer to the back, and the next in line takes a seat
  const drawn = Object.fromEntries(news.map((w) => [w.name, 0]));
  let backs = 0;
  for (let i = 0; i < 30; i++) {
    t += 1000; const j = await block();
    let got = null;
    for (const w of [fast, ...news]) { if (await askBlock(b, w) && !got) got = w; }
    assert.ok(got, 'a block is drawn for someone');
    await b.cancel({ jobId: j.jobId });
    if (got === fast) continue;
    drawn[got.name]++;
    const r = await row(got);
    if (r.line && r.line.position === r.line.of) backs++;
    // the machines holding tickets are, again, the first three in the line
    const now3 = await Promise.all(news.map(row));
    assert.equal(now3.filter((x) => x.inDraw).length, 3, 'three seats');
    assert.deepEqual(now3.filter((x) => !x.inDraw).map((x) => x.line.position).sort(), [4, 5, 6], 'the other three queue behind them, in order');
  }
  const counts = Object.values(drawn), total = counts.reduce((s, v) => s + v, 0);
  assert.ok(total >= 20, `most of the thirty went to newcomers (${total})`);
  assert.equal(backs, total, 'every drawn newcomer went to the back of the line');
  assert.ok(Math.min(...counts) >= 2 && Math.max(...counts) - Math.min(...counts) <= 3, `the turns went round all six, in order (${counts})`);
  // a seated machine that stops asking gives its seat to the next in line
  rows = await Promise.all(news.map(row));
  const gone = news[rows.findIndex((r) => r.inDraw)];
  t += PROVER_BOARD.turnSeenMs + 1000;
  for (const w of [fast, ...news.filter((w) => w !== gone)]) await askBlock(b, w);
  const after = await Promise.all(news.map(row));
  assert.equal(after[news.indexOf(gone)].inDraw, false); assert.match(after[news.indexOf(gone)].why, /not asking for work right now/);
  assert.equal(after.filter((r) => r.inDraw).length, 3, 'its seat went to the next in line');
});

test('draw: with no place holding a record the newcomers in their seats share every block, and the rest wait their turn', async () => {
  t = 34_000_000;
  const { st, b } = drawBoard({ drawSeats: 2 });
  const news = ['a1', 'b2', 'c3', 'd4'].map((h) => gpu(h));
  for (const w of news) { await askBlock(b, w); t += 1000; }
  await ready(st, b, news);
  const rows = await Promise.all(news.map((w) => b.standing(addrOf(w))));
  assert.deepEqual(rows.map((r) => r.inDraw), [true, true, false, false]);
  assert.ok(rows.slice(0, 2).every((r) => Math.abs(r.oddsPct - 50) < 0.5), 'two seats share the whole draw');
});

test('draw: a machine\'s usual time is the whole wait, so one slow to ask records more than its proving time and the standing says so', async () => {
  t = 35_000_000;
  const { st, b } = drawBoard(), block = blockOn(b);
  const x = gpu('d1');
  await ready(st, b, [x]);
  const j = await block();
  t += 8000;                                                     // x asks for the block 8 s after it was posted...
  assert.ok(await askBlock(b, x));
  t += 10_000;                                                   // ...and proves it in 10 s
  await answer(b, x, j.jobId);
  const row = (await b.summary()).workers.find((w) => w.name === x.name);
  assert.deepEqual([row.blocks, row.blockSecs, row.blockFelt], [1, 10, 18], 'ten seconds of proving, eighteen of waiting');
  const s = await b.standing(addrOf(x));
  assert.equal(s.blockFelt, 18);
  assert.match(s.text, /usually 18 s from the block being posted to this machine's proof arriving \(10 s of that proving it\)/);
  assert.match(s.text, /About 8 s of that is the block waiting/);
  assert.doesNotMatch(s.text, /none taken yet/, 'a machine with a record is not told it has taken none');
  assert.equal(((s.text.match(/Tacit chain blocks:/g)) || []).length, 1, 'and its block line is said once');
});

test('draw: a racer is counted from when the block was open to it, and a machine drawn but not there has the wait counted against it', async () => {
  t = 36_000_000;
  const { st, b } = drawBoard(), block = blockOn(b);
  const x = gpu('d1'), y = gpu('e2');
  await ready(st, b, [x, y]);
  const ws = await st.getWorkers();
  for (const w of [x, y]) Object.assign(ws[w.name], { blocks: 3, blockSecs: 10, blockFelt: 10 });
  await st.putWorkers(ws);
  const t0 = t, j = await block();
  const gx = await askBlock(b, x), gy = await askBlock(b, y);
  const [drawn, other] = gx ? [x, y] : [y, x];
  t += PROVER_BOARD.drawMinMs * 3 + 1;                           // the drawn machine lets its lease run out
  await askBlock(b, drawn);
  assert.ok(await askBlock(b, other), 'the race opens to the other');
  t += 4000;
  await answer(b, other, j.jobId);
  const rows = Object.fromEntries((await b.summary()).workers.map((w) => [w.name, w]));
  const waited = (t - t0) / 1000;
  assert.ok(Math.abs(rows[other.name].blockFelt - (0.7 * 10 + 0.3 * 4)) < 0.2, `the racer is counted from the opening: 4 s, not ${waited} s (${rows[other.name].blockFelt})`);
  assert.ok(Math.abs(rows[drawn.name].blockFelt - (0.7 * 10 + 0.3 * waited)) < 0.2, `the machine drawn first has the whole ${waited} s counted (${rows[drawn.name].blockFelt})`);
  assert.equal(rows[drawn.name].blockSecs, 10, 'its proving time is untouched: only the wait');
});

test('draw: odds follow the whole wait, and a record from before it was kept weighs by its proving time', async () => {
  t = 37_000_000;
  const { st, b } = drawBoard();
  const x = gpu('d1'), y = gpu('e2'), z = gpu('f3');
  await ready(st, b, [x, y, z]);
  const ws = await st.getWorkers();
  Object.assign(ws[x.name], { blocks: 3, blockSecs: 10, blockFelt: 10 });
  Object.assign(ws[y.name], { blocks: 3, blockSecs: 10, blockFelt: 30 });   // the same GPU, slow to ask
  Object.assign(ws[z.name], { blocks: 3, blockSecs: 10 });                  // an older record: no wait kept
  await st.putWorkers(ws);
  const [sx, sy, sz] = await Promise.all([x, y, z].map((w) => b.standing(addrOf(w))));
  assert.ok(Math.abs(sx.oddsPct - sz.oddsPct) < 0.2, 'an older record weighs as its proving time');
  assert.match(sz.text, /Tacit chain blocks: 3 taken, usually 10 s each\./, 'an older record is said as before');
  assert.doesNotMatch(sz.text, /none taken yet/);
  assert.ok(Math.abs(sx.oddsPct / sy.oddsPct - 3) < 0.1, `10 s of waiting against 30 s: three to one (${sx.oddsPct} / ${sy.oddsPct})`);
});

test('draw: only a machine that asked for work a moment ago is drawn, so the block is not held for one busy elsewhere or between slow asks', async () => {
  t = 39_000_000;
  const { st, b } = drawBoard(), block = blockOn(b);
  const near = gpu('d1'), far = gpu('e2');
  await ready(st, b, [near, far]);
  const ws = await st.getWorkers();
  for (const w of [near, far]) Object.assign(ws[w.name], { blocks: 3, blockSecs: 10, blockFelt: 10 });
  await st.putWorkers(ws);
  assert.ok(Math.abs((await b.standing(addrOf(far))).oddsPct - 50) < 0.5, 'asking together, they share the draw');
  t += 7000;                                                      // far has not asked for 7 s (a proof under way, or a slow ask); near asks again
  await askBlock(b, near);
  const sf = await b.standing(addrOf(far)), sn = await b.standing(addrOf(near));
  assert.equal(sf.inDraw, false);
  assert.match(sf.why, /last asked for work 7 s ago.*only among machines that asked in the last 6 s/);
  assert.deepEqual([sn.inDraw, sn.oddsPct], [true, 100], 'near holds the whole draw');
  for (let i = 0; i < 30; i++) {                                  // thirty blocks, and far, silent for those seconds, is drawn for none of them
    t += 1;
    const j = await block();
    assert.equal((await askBlock(b, near))?.jobId, j.jobId, `block ${i}: drawn for the machine that is asking`);
    await b.cancel({ jobId: j.jobId });
  }
});

test('draw: the freshness the draw asks for follows the setting, and when no one is fresh the asker is, so a block is never left undrawn', async () => {
  t = 40_000_000;
  const { st, b } = drawBoard({ drawFreshMs: 20_000 });
  const x = gpu('d1'), y = gpu('e2');
  await ready(st, b, [x, y]);
  t += 7000; await askBlock(b, x);
  assert.equal((await b.standing(addrOf(y))).inDraw, true, 'asked 7 s ago, inside a 20 s setting');
  t += 25_000; await askBlock(b, x);
  assert.equal((await b.standing(addrOf(y))).inDraw, false, 'asked 25 s ago, outside it');
  const blk = blockOn(b), j = await blk();
  assert.equal((await askBlock(b, x)).jobId, j.jobId, 'the machine that asks is fresh by asking, so it can be drawn');
});

// A proof that pins the pool's reserves (a swap, a wrapped swap, an add or removal of liquidity, a `mixed(n)` batch) goes to a GPU before the older prove-only wraps and free relays, and keeps room on a full board:
// the public AMM moves those reserves every minute or so, so every minute such a proof waits is a likelier refusal at the settle.
const input = (n) => Buffer.from(`program input ${n}`).toString('base64');
const postOf = (b, n, label, cls = 'private') => b.post({ class: cls, stdin: input(n), cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600, label });

test('a swap or liquidity proof is claimed before older jobs, each kind first in, first out', async () => {
  const b = makeProverBoard({ storage: store(), now });
  const ids = {};
  for (const [n, label] of [[1, 'wrap'], [2, 'unwrap'], [3, 'route'], [4, 'farmharvest'], [5, 'wrapswap'], [6, 'adaptorclaim'], [7, 'lpremove'], [8, 'mixed(3)'], [9, 'market route']]) ids[label] = (await postOf(b, 100 + n, label)).jobId;
  const order = [];
  for (let i = 0; i < 9; i++) { const j = await b.claim({ worker: tacit, classes: ['private', 'public'] }); order.push(j.label); await b.result({ worker: tacit, jobId: j.jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) }); }
  assert.deepEqual(order, ['route', 'wrapswap', 'lpremove', 'mixed(3)', 'wrap', 'unwrap', 'farmharvest', 'adaptorclaim', 'market route'],
    'the five that pin reserves first in the order they came, then the rest in the order they came ("market route" is not one of them)');
});

test('a full board still takes a swap or liquidity proof, up to its reserve, and nothing else', async () => {
  const b = makeProverBoard({ storage: store(), now });
  for (let i = 0; i < PROVER_BOARD.maxPending; i++) await postOf(b, 1000 + i, 'wrap');
  await assert.rejects(postOf(b, 5000, 'wrap'), (e) => e.code === 'full', 'a wrap past the limit is refused');
  await assert.rejects(postOf(b, 5001, 'adaptorclaim'), (e) => e.code === 'full');
  await assert.rejects(postOf(b, 5002, null), (e) => e.code === 'full', 'a job with no label is an ordinary one');
  for (let i = 0; i < PROVER_BOARD.urgentReserve; i++) assert.equal((await postOf(b, 6000 + i, ['route', 'wrapswap', 'lp', 'lpbond'][i % 4])).status, 'queued', `reserved place ${i + 1}`);
  await assert.rejects(postOf(b, 7000, 'route'), (e) => e.code === 'full', 'the reserve is used up');
  await assert.rejects(postOf(b, 7001, 'mixed(2)'), (e) => e.code === 'full');
});

test('a mixed batch counts as urgent, a look-alike label does not', async () => {
  const b = makeProverBoard({ storage: store(), now });
  for (let i = 0; i < PROVER_BOARD.maxPending; i++) await postOf(b, 2000 + i, 'unwrap');
  assert.equal((await postOf(b, 8000, 'mixed(2)')).status, 'queued');
  for (const label of ['mixed()', 'mixed(x)', 'routes', 'route ', 'Route', 'swap2', 'lpremove2']) await assert.rejects(postOf(b, 8100 + label.length + label.charCodeAt(0), label), (e) => e.code === 'full', label);
});

// Jobs that have finished stay on the board's list for an hour (keepMs), and the list used to be counted whole against maxPending: a board with nothing waiting read as full once
// an hour's proofs reached the limit, and every proof after that went to the prover network, minutes slower.
const finish = async (b, n, label = 'unwrap') => {
  await postOf(b, n, label);
  const j = await b.claim({ worker: tacit, classes: ['private', 'public'] });
  await b.result({ worker: tacit, jobId: j.jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) });
};

test('finished jobs do not make a board full: only jobs waiting or being proved count toward the limit', async () => {
  const b = makeProverBoard({ storage: store(), now });
  for (let i = 0; i < PROVER_BOARD.maxPending + 20; i++) await finish(b, 40_000 + i);
  assert.equal((await postOf(b, 49_000, 'unwrap')).status, 'queued', 'more than maxPending proofs finished within the hour, and the next is still taken');
  for (let i = 1; i < PROVER_BOARD.maxPending; i++) await postOf(b, 49_000 + i, 'unwrap');
  await assert.rejects(postOf(b, 49_900, 'unwrap'), (e) => e.code === 'full', 'maxPending waiting is still full');
  await assert.rejects(postOf(b, 49_901, 'adaptorclaim'), (e) => e.code === 'full');
  assert.equal((await postOf(b, 49_902, 'route')).status, 'queued', 'the reserve for a swap is still there');
});

test('a claimed job counts as live, and a finished one stops counting the moment it finishes', async () => {
  const b = makeProverBoard({ storage: store(), now });
  for (let i = 0; i < PROVER_BOARD.maxPending; i++) await postOf(b, 50_000 + i, 'unwrap');
  const j = await b.claim({ worker: tacit, classes: ['private', 'public'] });
  await assert.rejects(postOf(b, 50_900, 'unwrap'), (e) => e.code === 'full', 'one of them claimed: still maxPending live');
  await b.result({ worker: tacit, jobId: j.jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) });
  assert.equal((await postOf(b, 50_901, 'unwrap')).status, 'queued', 'one finished: a place is free');
});

test('the list of kept jobs has a ceiling, and it clears as the jobs age out', async () => {
  const b = makeProverBoard({ storage: store(), now });
  for (let i = 0; i < PROVER_BOARD.maxRetained; i++) await finish(b, 60_000 + i);
  await assert.rejects(postOf(b, 69_000, 'unwrap'), (e) => e.code === 'full', 'maxRetained finished jobs kept: the list is at its ceiling');
  t += PROVER_BOARD.keepMs + 1;
  assert.equal((await postOf(b, 69_001, 'unwrap')).status, 'queued', 'an hour on they are gone from the list');
});

test('a worker that cannot take the urgent job (it is in a class the worker does not serve) still gets the others', async () => {
  const b = makeProverBoard({ storage: store(), now });
  await postOf(b, 301, 'wrap');
  await postOf(b, 302, 'route', 'public');                  // a public job: a private-only worker is not offered it
  const j = await b.claim({ worker: { name: 'tacit-b5000', classes: ['private'] }, classes: ['private'] });
  assert.equal(j.label, 'wrap', 'the private worker takes the private job though a swap waits in a class it does not serve');
});


test('community: a Bitcoin batch turn is renewed by check-ins that show progress, and goes on when they stop or at the hard cap', async () => {
  t = 40_000_000;
  const b = makeProverBoard({ storage: store(), now, cfg: { ...PROVER_BOARD, turnHardCapMs: 5 * 3600_000 } });
  const a = gpu('a1'), c = gpu('c3');
  const ask = (w) => b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] });
  assert.equal(await ask(a), null); assert.equal(await ask(c), null);
  const j = await b.post({ class: 'public', program: 'btc-state', stdin: Buffer.from('slow batch').toString('base64'), cycleLimit: 1e11, gasLimit: 1e11, deadline: now() / 1000 + 12 * 3600 });
  const turn = await ask(a);
  assert.equal(turn.jobId, j.jobId);
  const lease = 2 * 3600_000;                       // a machine with no record has the batch's lease
  assert.equal(turn.beatMs, lease / 3, 'the worker is told how often to check in');
  // without check-ins the turn lapses at the lease, as before
  t += lease - 1; assert.equal(await ask(c), null, 'still a\'s turn');
  // each check-in that shows more starts the lease afresh
  assert.equal((await b.beat({ worker: a, jobId: j.jobId, progress: 1 })).ok, true);
  t += lease - 1; assert.equal(await ask(c), null, 'renewed: a keeps its turn past the first lease');
  assert.equal((await b.beat({ worker: a, jobId: j.jobId, progress: 1 })).code, 'no_progress', 'a count that does not rise is refused');
  assert.equal((await b.beat({ worker: c, jobId: j.jobId, progress: 1 })).code, 'not_your_turn');
  assert.equal((await b.beat({ worker: gpu('a1', 'elsewhere'), jobId: j.jobId, progress: 2 })).code, 'other_place');
  assert.equal((await b.beat({ worker: a, jobId: j.jobId, progress: -1 })).code, 'bad_progress');
  assert.equal((await b.beat({ worker: a, jobId: j.jobId, progress: 2 })).ok, true);
  // the hard cap: five hours from the turn's start, check-ins no longer renew
  t = 40_000_000 + 5 * 3600_000 + 1;
  assert.equal((await b.beat({ worker: a, jobId: j.jobId, progress: 3 })).code, 'hard_cap');
  // and check-ins that stop hand the batch on once the last one's lease runs out
  t += lease;
  assert.equal((await ask(c)).jobId, j.jobId, 'c takes the turn');
  assert.equal((await b.beat({ worker: a, jobId: j.jobId, progress: 4 })).code, 'not_your_turn', 'a no longer holds it');
  assert.equal((await b.beat({ worker: c, jobId: j.jobId, progress: 1 })).ok, true, 'c\'s counter starts from nothing');
});

test('community: a job that is not a Bitcoin batch has no renewable turn', async () => {
  t = 50_000_000;
  const b = makeProverBoard({ storage: store(), now });
  const pub = await b.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e8, deadline: now() / 1000 + 600 });
  const w = gpu('e5');
  assert.equal((await b.claim({ worker: w, classes: ['public'] })).jobId, pub.jobId);
  assert.equal((await b.beat({ worker: w, jobId: pub.jobId, progress: 1 })).code, 'no_beat');
});

test('community: a candidate the relay took is paid though Tacit\'s own worker finished the job while it was being checked, and only one is', async () => {
  t = 95_000_000;
  const days = new Map(), b = makeProverBoard({ storage: { ...store(), getDay: async (d) => days.get(d) || null, putDay: async (d, r) => { days.set(d, r); } }, now }), c1 = { name: 'c-0x' + '1'.repeat(40), classes: ['public'], community: true, client: 'p1' }, c2 = { name: 'c-0x' + '2'.repeat(40), classes: ['public'], community: true, client: 'p2' };
  const { jobId } = await b.post({ class: 'public', stdin, cycleLimit: 1e6, gasLimit: 1e6, deadline: now() / 1000 + 600 });
  const give = (w) => b.result({ worker: w, jobId, publicValues: '0x' + '11'.repeat(64), proof: '0x' + '22'.repeat(260) });
  const claim = (w) => b.claim({ worker: w, classes: ['public'], programs: ['confidential'] });
  assert.ok(await claim(c1)); assert.ok(await claim(c2));
  for (const w of [c1, c2]) assert.deepEqual(await give(w), { ok: true, status: 'candidate' });
  t += PROVER_BOARD.communityFirstMs.confidential + 1000;
  assert.ok(await claim(tacit), 'Tacit\'s worker takes it on');
  assert.deepEqual(await give(tacit), { ok: true, status: 'proved' });
  assert.deepEqual(await b.raceVerdict({ jobId, worker: c1.name, ok: true }), { ok: true, status: 'proved' });
  await b.raceVerdict({ jobId, worker: c2.name, ok: true });
  assert.equal((await b.status(jobId)).worker, c1.name);
  const { miners } = (await b.credits(Math.floor(t / 86_400_000))).body;
  assert.deepEqual(miners.map((m) => [m.miner, m.proofs]), [['0x' + '1'.repeat(40), 1]]);
});

test('community: with 600 machines asking, each reads as seen, and 300 with a batch record all keep it', async () => {
  t = 97_000_000;
  const s = store(), b = makeProverBoard({ storage: s, now });
  const crowd = Array.from({ length: 600 }, (_, i) => ({ name: 'c-0x' + (i + 1).toString(16).padStart(40, '0'), classes: ['public'], community: true, client: `place-${i}` }));
  const ws = {};
  for (const w of crowd.slice(0, 300)) ws[w.name] = { community: true, proved: 1, batches: 1, batchRate: 30, batchSecs: 300, turns: 1, lastSeen: t, firstSeen: 1, programs: ['btc-state'] };
  await s.putWorkers(ws);
  for (let k = 0; k < 10; k++) for (const w of crowd) { t += 7; await b.claim({ worker: w, classes: ['public'], programs: ['btc-state'] }); }
  const rows = (await b.summary()).workers.filter((w) => w.community);
  assert.equal(rows.length, 600);
  assert.equal(rows.filter((w) => w.batches).length, 300);
  assert.ok(rows.every((w) => w.lastSeenSeconds < PROVER_BOARD.turnSeenMs / 1000), 'every asking machine counts as waiting');
});
