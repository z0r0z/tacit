// lib/board-prover.js: the relay's board lane, with the API and the chain stood in for.
// Run: node --test worker-relay/tests/board-prover.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBoardProver } from '../src/lib/board-prover.js';

function fakeBoard({ script = [], verifyOk = true, postOk = true } = {}) {
  const calls = { post: [], cancel: [], verify: [] };
  let i = 0;
  let t = 0;
  const api = {
    post: async (b) => { calls.post.push(b); return postOk ? { ok: true, jobId: '0xjob1234567890', status: 'queued' } : { ok: false, error: 'the board is full' }; },
    status: async () => script[Math.min(i++, script.length - 1)] || { status: 'queued' },
    cancel: async (jobId, reason) => { calls.cancel.push({ jobId, reason }); return { ok: true }; },
    verify: async (a) => { calls.verify.push(a); return verifyOk; },
    now: () => t,
    sleep: async (ms) => { t += ms; },
    waitMs: 30_000, pollMs: 1000,
  };
  return { api, calls };
}
const stdin = new Uint8Array([1, 2, 3, 4]);
const PV = '0x' + 'aa'.repeat(64), PROOF = '0x' + 'bb'.repeat(260);

test('posts the input with its class and limits, follows the job, verifies the proof and returns it', async () => {
  const { api, calls } = fakeBoard({ script: [{ status: 'queued' }, { status: 'claimed', worker: 'gpu1' }, { status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }] });
  const lane = makeBoardProver(api);
  const r = await lane.prove({ stdin, cycleLimit: 256_000_000n, gasLimit: 1_000_000_000n, cls: 'private', label: 'wrap', memos: ['0x01'] });
  assert.deepEqual(r, { publicValues: PV, proof: PROOF, worker: 'gpu1', jobId: '0xjob1234567890' });
  assert.equal(calls.post.length, 1);
  assert.equal(calls.post[0].class, 'private'); assert.equal(calls.post[0].stdin, Buffer.from(stdin).toString('base64'));
  assert.equal(calls.post[0].cycleLimit, 256_000_000); assert.equal(calls.post[0].gasLimit, 1_000_000_000);
  assert.equal(calls.post[0].deadline, 30 + 60, 'the deadline is a minute past the wait');
  assert.deepEqual(calls.verify, [{ publicValues: PV, proof: PROOF, memos: ['0x01'] }]);
  assert.equal(calls.cancel.length, 0);
});

test('a sealed input is posted as it came, with no stdin, and proved like any other', async () => {
  const { api, calls } = fakeBoard({ script: [{ status: 'claimed', worker: 'tacit-a5000' }, { status: 'proved', worker: 'tacit-a5000', publicValues: PV, proof: PROOF }] });
  const sealed = { worker: 'tacit-a5000', epk: '0x02' + 'ab'.repeat(32), iv: 'AAAAAAAAAAAAAAAA', ct: 'QUJD'.repeat(10) };
  const r = await makeBoardProver(api).prove({ sealed, cycleLimit: 1n, gasLimit: 1n, label: 'sealed transfer', memos: ['0x01'] });
  assert.equal(r.worker, 'tacit-a5000'); assert.equal(r.publicValues, PV);
  assert.equal(calls.post.length, 1);
  assert.deepEqual(calls.post[0].sealed, sealed); assert.equal(calls.post[0].stdin, undefined);
  await assert.rejects(makeBoardProver(api).prove({ sealed: { worker: 'x' }, cycleLimit: 1n, gasLimit: 1n }), /sealed must be/);
  await assert.rejects(makeBoardProver(api).prove({ cycleLimit: 1n, gasLimit: 1n }), /stdin must be/);
});

test('a proof the pool refuses is cancelled as bad and misses; a failed, expired or unposted job misses', async () => {
  let f = fakeBoard({ script: [{ status: 'proved', worker: 'eve', publicValues: PV, proof: PROOF }], verifyOk: false });
  await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1 }), (e) => e.code === 'board_miss' && /did not pass/.test(e.message) && e.worker === 'eve');
  assert.deepEqual(f.calls.cancel, [{ jobId: '0xjob1234567890', reason: 'bad' }]);
  f = fakeBoard({ script: [{ status: 'failed', worker: 'gpu1', error: 'CUDA died' }] });
  await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1 }), (e) => e.code === 'board_miss' && /CUDA died/.test(e.message));
  f = fakeBoard({ script: [{ status: 'expired' }] });
  await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1 }), (e) => e.code === 'board_miss' && /expired/.test(e.message));
  f = fakeBoard({ postOk: false });
  await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1 }), (e) => e.code === 'board_miss' && /the board is full/.test(e.message));
  await assert.rejects(makeBoardProver(f.api).prove({ stdin: 'nope', cycleLimit: 1, gasLimit: 1 }), /input bytes/);
});

test('a proof for roots the pool has moved past is cancelled as stale, not held against the worker', async () => {
  const f = fakeBoard({ script: [{ status: 'proved', worker: 'tacit-a5000', publicValues: PV, proof: PROOF }] });
  f.api.verify = async () => 'stale';
  await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1n, gasLimit: 1n }), (e) => e.code === 'board_miss' && e.stale === true && /moved past/.test(e.message));
  assert.deepEqual(f.calls.cancel, [{ jobId: '0xjob1234567890', reason: 'stale' }]);
});

test('nobody in time: the job is cancelled and the miss says who had claimed it; a shorter job timeout bounds the wait', async () => {
  const f = fakeBoard({ script: [{ status: 'claimed', worker: 'gpu1' }] });
  await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, timeoutMs: 10_000 }), (e) => e.code === 'board_miss' && /within 10 s/.test(e.message) && /gpu1 had claimed it/.test(e.message));
  assert.deepEqual(f.calls.cancel, [{ jobId: '0xjob1234567890', reason: 'timeout' }]);
  assert.equal(f.calls.post[0].deadline, 10 + 60);
});

test('with no worker seen lately the job is not posted at all', async () => {
  const f = fakeBoard({ script: [{ status: 'queued' }] });
  await assert.rejects(makeBoardProver({ ...f.api, alive: async () => false }).prove({ stdin, cycleLimit: 1, gasLimit: 1 }), (e) => e.code === 'board_miss' && /no worker/.test(e.message));
  assert.equal(f.calls.post.length, 0);
  const g = fakeBoard({ script: [{ status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }] });
  const r = await makeBoardProver({ ...g.api, alive: async () => { throw new Error('unreadable'); } }).prove({ stdin, cycleLimit: 1, gasLimit: 1 });
  assert.equal(r.worker, 'gpu1', 'an unreadable liveness read does not hold the job back');
});

test('the liveness check is told the job\'s class and program, so a public job can count the community machines that race it', async () => {
  const f = fakeBoard({ script: [{ status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }] });
  const asked = [];
  await makeBoardProver({ ...f.api, alive: async (cls, program) => { asked.push([cls, program]); return true; } }).prove({ stdin, cycleLimit: 1, gasLimit: 1, cls: 'public' });
  assert.deepEqual(asked, [['public', 'confidential']]);
});

test('another program: posted with its program and mode, and checked by the caller\'s check instead of the settle check', async () => {
  const f = fakeBoard({ script: [{ status: 'proved', worker: 'tacit-a5000', publicValues: PV, proof: 'QUJD' }], verifyOk: false });
  const seen = [];
  const r = await makeBoardProver(f.api).prove({ stdin, cycleLimit: 3e9, gasLimit: 3e9, cls: 'eth-state', program: 'eth-state', mode: 'compressed', check: async (a) => { seen.push(a); return true; } });
  assert.equal(r.proof, 'QUJD');
  assert.equal(f.calls.post[0].program, 'eth-state'); assert.equal(f.calls.post[0].mode, 'compressed'); assert.equal(f.calls.post[0].class, 'eth-state');
  assert.equal(f.calls.verify.length, 0, 'the settle check is not run for it');
  assert.deepEqual(seen, [{ publicValues: PV, proof: 'QUJD', memos: [] }]);
  const g = fakeBoard({ script: [{ status: 'proved', worker: 'tacit-a5000', publicValues: PV, proof: PROOF }] });
  await makeBoardProver(g.api).prove({ stdin, cycleLimit: 1, gasLimit: 1 });
  assert.equal(g.calls.post[0].program, 'confidential'); assert.equal('mode' in g.calls.post[0], false, 'a settle job is posted as before');
});

test('a check that could not run cancels without a mark against the worker; a refusal counts as bad', async () => {
  let f = fakeBoard({ script: [{ status: 'proved', worker: 'tacit-a5000', publicValues: PV, proof: 'QUJD' }] });
  await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, program: 'eth-state', check: async () => 'unchecked' }), (e) => e.code === 'board_miss' && /could not be checked here/.test(e.message));
  assert.deepEqual(f.calls.cancel, [{ jobId: '0xjob1234567890', reason: 'unchecked' }]);
  f = fakeBoard({ script: [{ status: 'proved', worker: 'tacit-a5000', publicValues: PV, proof: 'QUJD' }] });
  await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, program: 'eth-state', check: async () => { throw new Error('spawn failed'); } }), (e) => e.code === 'board_miss' && /could not be checked/.test(e.message));
  assert.deepEqual(f.calls.cancel, [{ jobId: '0xjob1234567890', reason: 'unchecked' }], 'a check that throws is not the worker\'s fault');
  f = fakeBoard({ script: [{ status: 'proved', worker: 'eve', publicValues: PV, proof: 'QUJD' }] });
  await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, program: 'eth-state', check: async () => false }), (e) => e.code === 'board_miss' && /did not pass the check/.test(e.message));
  assert.deepEqual(f.calls.cancel, [{ jobId: '0xjob1234567890', reason: 'bad' }]);
});

test('community candidates: each is checked as a board proof is; a bad one is reported and the wait goes on, the first good one is the proof', async () => {
  const BAD = '0x' + 'cc'.repeat(260);
  const { api, calls } = fakeBoard({ script: [
    { status: 'claimed', worker: 'tacit-a5000', race: [{ worker: 'c-0x01', publicValues: PV, proof: BAD }] },
    { status: 'claimed', worker: 'tacit-a5000', race: [{ worker: 'c-0x01', publicValues: PV, proof: BAD }, { worker: 'c-0x02', publicValues: PV, proof: PROOF }] },
  ] });
  const verdicts = [];
  api.verify = async (a) => { calls.verify.push(a); return a.proof === PROOF; };
  api.race = async (jobId, worker, ok) => { verdicts.push([worker, ok]); };
  const r = await makeBoardProver(api).prove({ stdin, cycleLimit: 1n, gasLimit: 1n, cls: 'public', label: 'wrapswap', memos: [] });
  assert.deepEqual(r, { publicValues: PV, proof: PROOF, worker: 'c-0x02', jobId: '0xjob1234567890' });
  assert.deepEqual(verdicts, [['c-0x01', false], ['c-0x02', true]], 'each candidate judged once');
  assert.equal(calls.verify.length, 2);
  assert.equal(calls.post[0].class, 'public');
});

test('community candidates: with only bad ones, the house worker\'s proof is still taken', async () => {
  const BAD = '0x' + 'cc'.repeat(260);
  const { api } = fakeBoard({ script: [
    { status: 'claimed', worker: 'tacit-a5000', race: [{ worker: 'c-0x01', publicValues: PV, proof: BAD }] },
    { status: 'proved', worker: 'tacit-a5000', publicValues: PV, proof: PROOF },
  ] });
  api.verify = async (a) => a.proof === PROOF;
  const verdicts = [];
  api.race = async (jobId, worker, ok) => { verdicts.push([worker, ok]); };
  const r = await makeBoardProver(api).prove({ stdin, cycleLimit: 1n, gasLimit: 1n, cls: 'public', memos: [] });
  assert.equal(r.worker, 'tacit-a5000');
  assert.deepEqual(verdicts, [['c-0x01', false]]);
});

test('a community candidate is judged as such (community: true), Tacit\'s own worker\'s proof without it', async () => {
  const { api } = fakeBoard({ script: [
    { status: 'claimed', worker: 'tacit-a5000', race: [{ worker: 'c-0x01', publicValues: PV, proof: PROOF }] },
    { status: 'proved', worker: 'tacit-a5000', publicValues: PV, proof: PROOF },
  ] });
  const seen = [];
  api.verify = async (a) => { seen.push(!!a.community); return a.community ? 'unchecked' : true; };
  const verdicts = [];
  api.race = async (jobId, worker, ok) => { verdicts.push([worker, ok]); };
  const r = await makeBoardProver(api).prove({ stdin, cycleLimit: 1n, gasLimit: 1n, cls: 'public', memos: [] });
  assert.equal(r.worker, 'tacit-a5000', 'an unchecked candidate is not taken; the house proof is');
  assert.deepEqual(seen, [true, false]);
  assert.deepEqual(verdicts, [['c-0x01', null]], 'nor marked');
});

// A wrap proved before its deposit: the pool's settle simulation can only refuse it, so each proof is judged as board-check.js judgeNodeposit judges it.
import { judgeNodeposit, consumesJobDeposits } from '../src/lib/board-check.js';
const DEP = '0x' + 'aa'.repeat(32);
const word32 = (x) => BigInt(x).toString(16).padStart(64, '0');
const pvOf = (deposit) => {
  const head = Array.from({ length: 32 }, () => word32(0)); head[0] = word32(32); head[6] = word32(31 * 32);
  return '0x' + head.join('') + word32(1) + deposit.slice(2);
};
// the check proveSettle builds for a public job, with the verifier answering for a sound proof
const nodepositCheck = (verdicts) => (c) => (c.community && !consumesJobDeposits(c.publicValues, [DEP]) ? false : judgeNodeposit({ community: c.community, publicValues: c.publicValues, proof: c.proof, want: [DEP], expect: null, verify: async () => verdicts(c) }));

test('prove-first wrap: a community proof of the job\'s own deposit that arrives first is the job\'s proof, and Tacit\'s worker is not waited for', async () => {
  const { api } = fakeBoard({ script: [
    { status: 'claimed', worker: 'tacit-a5000', race: [{ worker: 'c-0x01', publicValues: pvOf(DEP), proof: PROOF }] },
    { status: 'proved', worker: 'tacit-a5000', publicValues: pvOf(DEP), proof: PROOF },
  ] });
  const verdicts = [];
  api.race = async (jobId, worker, ok) => { verdicts.push([worker, ok]); };
  const r = await makeBoardProver(api).prove({ stdin, cycleLimit: 1n, gasLimit: 1n, cls: 'public', memos: [], check: nodepositCheck(() => true) });
  assert.equal(r.worker, 'c-0x01');
  assert.deepEqual(verdicts, [['c-0x01', true]]);
});

test('prove-first wrap: a community proof of someone else\'s deposit is marked bad and Tacit\'s worker\'s proof is taken', async () => {
  const { api } = fakeBoard({ script: [
    { status: 'claimed', worker: 'tacit-a5000', race: [{ worker: 'c-0x01', publicValues: pvOf('0x' + 'bb'.repeat(32)), proof: PROOF }] },
    { status: 'proved', worker: 'tacit-a5000', publicValues: pvOf(DEP), proof: PROOF },
  ] });
  const verdicts = [];
  api.race = async (jobId, worker, ok) => { verdicts.push([worker, ok]); };
  const r = await makeBoardProver(api).prove({ stdin, cycleLimit: 1n, gasLimit: 1n, cls: 'public', memos: [], check: nodepositCheck(() => true) });
  assert.equal(r.worker, 'tacit-a5000');
  assert.deepEqual(verdicts, [['c-0x01', false]]);
});

test('prove-first wrap: when Tacit\'s worker is first, its proof is taken after the verifier, and a later community proof is never needed', async () => {
  const { api } = fakeBoard({ script: [{ status: 'proved', worker: 'tacit-a5000', publicValues: pvOf(DEP), proof: PROOF }] });
  api.race = async () => { throw new Error('no candidate was offered'); };
  const r = await makeBoardProver(api).prove({ stdin, cycleLimit: 1n, gasLimit: 1n, cls: 'public', memos: [], check: nodepositCheck(() => true) });
  assert.equal(r.worker, 'tacit-a5000');
});

test('a claim that sends nothing is handed on after claimStallMs, not after the whole wait', async () => {
  const { api, calls } = fakeBoard({ script: [{ status: 'queued' }, { status: 'claimed', worker: 'gpu1' }] });
  const lane = makeBoardProver({ ...api, waitMs: 240_000, claimStallMs: 100_000 });
  const t0 = api.now();
  await assert.rejects(lane.prove({ stdin, cycleLimit: 1n, gasLimit: 1n, cls: 'private', memos: [] }),
    (e) => e.code === 'board_miss' && e.stalled === true && /gpu1 claimed it and sent nothing for 100 s/.test(e.message));
  const spent = api.now() - t0;
  assert.ok(spent >= 100_000 && spent < 110_000, `handed on after the stall, not the 240 s wait (${spent} ms)`);
  assert.deepEqual(calls.cancel, [{ jobId: '0xjob1234567890', reason: 'timeout' }], 'the claim is cancelled');
});

test('a claim that answers within claimStallMs is taken; the stall clock is only for the pool’s own program', async () => {
  const proved = { status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF };
  const late = Array.from({ length: 90 }, () => ({ status: 'claimed', worker: 'gpu1' }));
  const a = fakeBoard({ script: [{ status: 'claimed', worker: 'gpu1' }, ...late, proved] });
  const r = await makeBoardProver({ ...a.api, waitMs: 240_000, claimStallMs: 100_000 }).prove({ stdin, cycleLimit: 1n, gasLimit: 1n, memos: [] });
  assert.equal(r.proof, PROOF, 'answered at about 91 s: taken');
  const long = Array.from({ length: 150 }, () => ({ status: 'claimed', worker: 'gpu1' }));
  const b = fakeBoard({ script: [...long, { ...proved }] });
  const r2 = await makeBoardProver({ ...b.api, waitMs: 240_000, claimStallMs: 100_000, check: null }).prove({ stdin, cycleLimit: 1n, gasLimit: 1n, memos: [], program: 'eth-state', check: async () => true });
  assert.equal(r2.proof, PROOF, 'another program waits its whole wait');
  const c = fakeBoard({ script: [...long, { ...proved }] });
  const r3 = await makeBoardProver({ ...c.api, waitMs: 240_000, claimStallMs: 0 }).prove({ stdin, cycleLimit: 1n, gasLimit: 1n, memos: [] });
  assert.equal(r3.proof, PROOF, 'claimStallMs 0 turns it off');
});

test('a proof of an op the pool refuses as it stands fails the job at once: cancelled as stale (no mark), not a board miss, so the network is never asked', async () => {
  const f = fakeBoard({ script: [{ status: 'claimed', worker: 'tacit-a5000' }, { status: 'proved', worker: 'tacit-a5000', publicValues: PV, proof: PROOF }], verifyOk: 'op:PoolReserveMismatch 0x29b3c833' });
  await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, memos: [] }), (e) => {
    assert.equal(e.code, 'op_refused', 'not board_miss: lib/prover.js viaBoard rethrows it');
    assert.equal(e.effect, 'PoolReserveMismatch 0x29b3c833'); assert.equal(e.worker, 'tacit-a5000');
    assert.match(e.message, /refused/, 'the relay keeps a reason carrying "refused" in the op\'s own words (proveFailureForJob)');
    assert.match(e.message, /nothing was spent/, 'and the API gives the free settle back for it');
    assert.match(e.message, /0x29b3c833/, 'the selector is in the text the pages read for a pool that moved');
    return true;
  });
  assert.deepEqual(f.calls.cancel, [{ jobId: '0xjob1234567890', reason: 'stale' }]);
});

test('an op refusal is not a stale proof or a bad one: those still miss, so the network gets them', async () => {
  for (const [verifyOk, why] of [['stale', 'stale'], ['unchecked', 'unchecked'], [false, 'bad']]) {
    const f = fakeBoard({ script: [{ status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }], verifyOk });
    await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, memos: [] }), (e) => e.code === 'board_miss', String(verifyOk));
    assert.equal(f.calls.cancel[0].reason, why);
  }
});

test('a community candidate for an op the pool refuses: reported with no verdict against the machine, the job fails at once', async () => {
  const { api, calls } = fakeBoard({ script: [{ status: 'claimed', worker: 'tacit-a5000', race: [{ worker: 'c-0xabc', proof: PROOF, publicValues: PV }] }] });
  const raced = [];
  api.race = async (jobId, worker, ok) => { raced.push({ jobId, worker, ok }); };
  api.verify = async () => 'op:NullifierAlreadySpent 0xb115d857';
  await assert.rejects(makeBoardProver(api).prove({ stdin, cycleLimit: 1n, gasLimit: 1n, cls: 'public', memos: [] }), (e) => e.code === 'op_refused' && /NullifierAlreadySpent/.test(e.message));
  assert.deepEqual(raced, [{ jobId: '0xjob1234567890', worker: 'c-0xabc', ok: null }], 'null: neither taken nor marked bad');
  assert.deepEqual(calls.cancel, [{ jobId: '0xjob1234567890', reason: 'stale' }]);
});

test('a check that answers true is still taken as before, and a program\'s own check may answer op too', async () => {
  const a = fakeBoard({ script: [{ status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }], verifyOk: true });
  assert.equal((await makeBoardProver(a.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, memos: [] })).worker, 'gpu1');
  const b = fakeBoard({ script: [{ status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }] });
  await assert.rejects(makeBoardProver(b.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, memos: [], check: async () => 'op:OverClaim 0x508ece93' }), (e) => e.code === 'op_refused');
});

// What the page is told while the board has the job (onStage; settle-relay.js stageReport -> POST /confidential/stage).
const flush = () => new Promise((r) => setImmediate(r));
const stageRun = async ({ script, quiet = null, onStageThrows = false }) => {
  const { api } = fakeBoard({ script });
  const said = [];
  const lane = makeBoardProver({ ...api, ...(quiet ? { quiet } : {}) });
  const r = await lane.prove({ stdin, cycleLimit: 1, gasLimit: 1, memos: [], onStage: (s) => { said.push(s); if (onStageThrows) throw new Error('api down'); } });
  await flush();
  return { said, r };
};

test('a job is said to be queued when it is posted, then claimed when a worker has it', async () => {
  const { said, r } = await stageRun({ script: [{ status: 'queued' }, { status: 'queued' }, { status: 'claimed', worker: 'gpu1' }, { status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }] });
  assert.deepEqual(said, ['queued', 'claimed']);
  assert.equal(r.worker, 'gpu1');
});

test('a worker that has gone quiet while the job waits is said to be starting, and back to queued when it polls again', async () => {
  const quiet = (() => { const answers = [false, true, true, false]; let i = 0; return async () => answers[Math.min(i++, answers.length - 1)]; })();
  const { said } = await stageRun({ quiet, script: [{ status: 'queued' }, { status: 'queued' }, { status: 'queued' }, { status: 'queued' }, { status: 'claimed', worker: 'gpu1' }, { status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }] });
  assert.deepEqual(said, ['queued', 'starting', 'queued', 'claimed'], 'each change once, none repeated');
});

test('quiet is only asked of a job nobody has claimed, and a claimed job stays claimed', async () => {
  let asked = 0;
  const { said } = await stageRun({ quiet: async () => { asked++; return true; }, script: [{ status: 'claimed', worker: 'gpu1' }, { status: 'claimed', worker: 'gpu1' }, { status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }] });
  assert.deepEqual(said, ['queued', 'claimed']);
  assert.equal(asked, 0, 'asked about a worker while one had the job');
});

test('a stage that cannot be said, or a quiet that fails, never holds the proof up or changes it', async () => {
  const a = await stageRun({ onStageThrows: true, script: [{ status: 'queued' }, { status: 'claimed', worker: 'gpu1' }, { status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }] });
  assert.equal(a.r.worker, 'gpu1');
  const b = await stageRun({ quiet: async () => { throw new Error('summary unreadable'); }, script: [{ status: 'queued' }, { status: 'queued' }, { status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }] });
  assert.deepEqual(b.said, ['queued']);
  assert.equal(b.r.worker, 'gpu1');
});

test('without an onStage, or without quiet, the lane behaves as it did', async () => {
  const f = fakeBoard({ script: [{ status: 'queued' }, { status: 'claimed', worker: 'gpu1' }, { status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }] });
  const r = await makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, memos: [] });
  assert.equal(r.worker, 'gpu1');
});

// ── unclaimedMs: a job nobody has taken is handed on early; a claimed one keeps its whole wait ──
function clocked(statusAt, { waitMs = 3_600_000 } = {}) {
  let clock = 0;
  const cancels = [];
  const api = {
    post: async () => ({ ok: true, jobId: '0xjob1234567890' }),
    status: async () => { const s = statusAt(clock); if (s instanceof Error) throw s; return s; },
    cancel: async (id, why) => { cancels.push([id, why, clock]); return { ok: true }; },
    verify: async () => true, now: () => clock, sleep: async (ms) => { clock += ms; }, waitMs, pollMs: 5000,
  };
  return { api, cancels };
}

test('unclaimedMs: a job still queued at that time goes to the next lane then, not at the end of the whole wait', async () => {
  const f = clocked(() => ({ status: 'queued' }));
  await assert.rejects(makeBoardProver(f.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, unclaimedMs: 600_000 }),
    (e) => e.code === 'board_miss' && e.unclaimed === true && /nobody claimed it within 600 s/.test(e.message));
  assert.deepEqual(f.cancels, [['0xjob1234567890', 'timeout', 600_000]]);
  // the factory's default applies when the call says nothing
  const g = clocked(() => ({ status: 'queued' }));
  await assert.rejects(makeBoardProver({ ...g.api, unclaimedMs: 120_000 }).prove({ stdin, cycleLimit: 1, gasLimit: 1 }), (e) => e.unclaimed === true && /within 120 s/.test(e.message));
  assert.equal(g.cancels[0][2], 120_000);
});

test('unclaimedMs: a claimed job keeps the whole wait, and one claimed late and then proved is not cut', async () => {
  const stuck = clocked((t) => (t < 100_000 ? { status: 'queued' } : { status: 'claimed', worker: 'c-0x01' }));
  await assert.rejects(makeBoardProver(stuck.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, program: 'btc-state', unclaimedMs: 600_000 }),
    (e) => e.code === 'board_miss' && !e.unclaimed && /within 3600 s/.test(e.message) && /c-0x01 had claimed it/.test(e.message));
  assert.equal(stuck.cancels[0][2], 3_600_000, 'it waited the whole hour for the claimed job');
  const late = clocked((t) => (t < 500_000 ? { status: 'queued' } : t < 800_000 ? { status: 'claimed', worker: 'c-0x01' } : { status: 'proved', worker: 'c-0x01', publicValues: PV, proof: PROOF }));
  const r = await makeBoardProver(late.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, program: 'btc-state', unclaimedMs: 600_000 });
  assert.equal(r.worker, 'c-0x01');
  assert.equal(late.cancels.length, 0);
});

test('unclaimedMs: an unreadable status is not "unclaimed", 0 turns it off, and a cutoff past the wait changes nothing', async () => {
  const blind = clocked(() => new Error('the API did not answer'), { waitMs: 1_800_000 });
  await assert.rejects(makeBoardProver(blind.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, unclaimedMs: 600_000 }), (e) => !e.unclaimed && /within 1800 s/.test(e.message));
  const off = clocked(() => ({ status: 'queued' }));
  await assert.rejects(makeBoardProver(off.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, unclaimedMs: 0 }), (e) => !e.unclaimed && /within 3600 s/.test(e.message));
  const past = clocked(() => ({ status: 'queued' }), { waitMs: 300_000 });
  await assert.rejects(makeBoardProver(past.api).prove({ stdin, cycleLimit: 1, gasLimit: 1, unclaimedMs: 600_000 }), (e) => !e.unclaimed && /within 300 s/.test(e.message));
});

// A post the gateway could not pass on (HTTP 502) is tried again before the job is handed to the prover network (about 100 s instead of 3-20 s on the board).
function postScript(answers) {
  const { api, calls } = fakeBoard({ script: [{ status: 'proved', worker: 'gpu1', publicValues: PV, proof: PROOF }] });
  let n = 0;
  api.post = async (b) => { calls.post.push(b); const a = answers[Math.min(n++, answers.length - 1)]; if (a instanceof Error) throw a; return a; };
  return { api, calls };
}
const GOOD = { ok: true, jobId: '0xjob1234567890', status: 'queued' };

test('a post that gets HTTP 502 is posted again and the proof comes from the board', async () => {
  const { api, calls } = postScript([{ ok: false, error: 'HTTP 502' }, GOOD]);
  const logs = [];
  const r = await makeBoardProver({ ...api, log: (m) => logs.push(m) }).prove({ stdin, cycleLimit: 1n, gasLimit: 1n, cls: 'private', label: 'wrap' });
  assert.equal(r.worker, 'gpu1');
  assert.equal(calls.post.length, 2);
  assert.ok(logs.some((m) => /the post failed \(HTTP 502\); trying again in 1500 ms \(1 of 2\)/.test(m)), logs.join('\n'));
});

test('a dropped connection is posted again too, and the pause grows', async () => {
  const { api, calls } = postScript([new Error('fetch failed'), { ok: false, error: 'HTTP 503' }, GOOD]);
  const logs = [];
  const r = await makeBoardProver({ ...api, log: (m) => logs.push(m) }).prove({ stdin, cycleLimit: 1n, gasLimit: 1n });
  assert.equal(r.worker, 'gpu1');
  assert.equal(calls.post.length, 3);
  assert.ok(logs.some((m) => /trying again in 3000 ms \(2 of 2\)/.test(m)), logs.join('\n'));
});

test('after two more tries a 502 still hands the job on, as it did before', async () => {
  const { api, calls } = postScript([{ ok: false, error: 'HTTP 502' }]);
  await assert.rejects(() => makeBoardProver(api).prove({ stdin, cycleLimit: 1n, gasLimit: 1n }), (e) => e.code === 'board_miss' && /not posted: HTTP 502/.test(e.message));
  assert.equal(calls.post.length, 3);
});

test('an answer from the API itself is final: a full board or a bad input is not posted again', async () => {
  for (const error of ['the board is full', 'HTTP 400', 'HTTP 413', 'stdin too large']) {
    const { api, calls } = postScript([{ ok: false, error }]);
    await assert.rejects(() => makeBoardProver(api).prove({ stdin, cycleLimit: 1n, gasLimit: 1n }), (e) => e.code === 'board_miss' && e.message.includes(error));
    assert.equal(calls.post.length, 1, error);
  }
});

test('postRetries: 0 turns the retry off', async () => {
  const { api, calls } = postScript([{ ok: false, error: 'HTTP 502' }]);
  await assert.rejects(() => makeBoardProver({ ...api, postRetries: 0 }).prove({ stdin, cycleLimit: 1n, gasLimit: 1n }), (e) => e.code === 'board_miss');
  assert.equal(calls.post.length, 1);
});
