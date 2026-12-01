// The Bitcoin-state proof on the prover board (src/lib/btc-board.js): a proof is taken only when its public values carry the batch's
// prior and new digests in their places and the verifier takes it; no worker, an input that was not built or a board miss leaves the
// batch to the network; a good proof comes back as the network's would. The public values are a real groth16 proof's, made under the
// pool's BITCOIN_RELAY_VKEY (contracts/test/fixtures/reflection_burn_deposit_groth16.json).
// Run: node --test tests/btc-board.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeBtcBoard, btcCheck, btcWaitMs, PV_WORD } from '../src/lib/btc-board.js';
import { makeBoardProver } from '../src/lib/board-prover.js';

const FX = JSON.parse(readFileSync(new URL('../../contracts/test/fixtures/reflection_burn_deposit_groth16.json', import.meta.url), 'utf8'));
const pv = FX.publicValues, proof = FX.proofBytes;
const w = (i) => '0x' + pv.slice(2 + i * 64, 2 + i * 64 + 64);
const PRIOR = w(PV_WORD.priorDigest), NEW = w(PV_WORD.newDigest);

test('the fixture is under the live key, and its digests are where the check reads them', () => {
  assert.equal(FX.vkey, '0x00bb158ba04f18a100f998af0e3b074b5368771f22b8b6e4fd1d66823a074bc5');
  assert.equal(PRIOR, '0xf8ead47e32eb263bae91804dffd76efb86fa1e7e8f380d44b6dd6e8e3fa293fc');
  assert.notEqual(PRIOR, NEW);
});

test('a proof is taken only for this batch, and only when the verifier takes it', async () => {
  let asked = 0;
  const yes = btcCheck({ priorDigest: PRIOR, newDigest: NEW, verify: async () => { asked++; return true; } });
  assert.equal(await yes({ publicValues: pv, proof }), true);
  assert.equal(asked, 1);
  assert.equal(await btcCheck({ priorDigest: PRIOR, newDigest: PRIOR, verify: async () => true })({ publicValues: pv, proof }), false, 'another batch\'s new digest');
  assert.equal(await btcCheck({ priorDigest: NEW, newDigest: NEW, verify: async () => true })({ publicValues: pv, proof }), false, 'another prior');
  assert.equal(await btcCheck({ priorDigest: PRIOR, newDigest: NEW, verify: async () => true })({ publicValues: pv.slice(0, 2 + 64 * 5), proof }), false, 'cut short');
  assert.equal(await btcCheck({ priorDigest: PRIOR, newDigest: NEW, verify: async () => true })({ publicValues: pv, proof: 'nope' }), false, 'not proof bytes');
  assert.equal(await btcCheck({ priorDigest: PRIOR, newDigest: NEW, verify: async () => false })({ publicValues: pv, proof }), false, 'the verifier refuses it');
  assert.equal(await btcCheck({ priorDigest: PRIOR, newDigest: NEW, verify: async () => 'unchecked' })({ publicValues: pv, proof }), 'unchecked');
});

function rig({ capable = true, stdin = new Uint8Array([1, 2, 3]), lane } = {}) {
  const posted = [];
  const board = makeBtcBoard({
    capable: async () => capable, buildInput: async () => { if (stdin instanceof Error) throw stdin; return stdin; },
    lane: lane || { prove: async (a) => { posted.push(a); return { publicValues: pv, proof, worker: 'tacit-a5000', jobId: 'pb_1' }; } },
    verify: async () => true, cycleLimit: 1e11, gasLimit: 1e11, waitMs: 3600_000,
  });
  return { board, posted };
}

test('a worker\'s proof comes back as the network\'s would, posted as public btc-state groth16 work', async () => {
  const { board, posted } = rig();
  const r = await board.prove({ priorDigest: PRIOR, newDigest: NEW });
  assert.equal(r.ok, true);
  assert.deepEqual([r.publicValues, r.proofBytes, r.worker], [pv, proof, 'tacit-a5000']);
  assert.deepEqual([posted[0].program, posted[0].mode, posted[0].cls, posted[0].timeoutMs], ['btc-state', 'groth16', 'public', 3600_000]);
  assert.equal(typeof posted[0].check, 'function');
});

test('no worker, no input or a board miss leaves the batch to the network', async () => {
  assert.match((await rig({ capable: false }).board.prove({})).reason, /no worker/);
  assert.match((await rig({ stdin: new Error('boom') }).board.prove({})).reason, /not built: boom/);
  assert.match((await rig({ stdin: new Uint8Array(0) }).board.prove({})).reason, /not built/);
  const miss = Object.assign(new Error('prover board: nobody'), { code: 'board_miss', reason: 'nobody took it within the wait' });
  const r = await rig({ lane: { prove: async () => { throw miss; } } }).board.prove({});
  assert.deepEqual([r.ok, r.reason], [false, 'nobody took it within the wait']);
});

test('an input over the board\'s limit is not posted, and says how big it was so a smaller batch can be asked for', async () => {
  const sized = (bytes, maxBytes) => {
    const posted = [];
    const board = makeBtcBoard({
      capable: async () => true, buildInput: async () => new Uint8Array(bytes), maxBytes,
      lane: { prove: async (a) => { posted.push(a); return { publicValues: pv, proof, worker: 'tacit-a5000', jobId: 'pb_1' }; } },
      verify: async () => true, cycleLimit: 1e11, gasLimit: 1e11, waitMs: 3600_000,
    });
    return { board, posted };
  };
  const big = sized(1001, 1000);
  const r = await big.board.prove({ priorDigest: PRIOR, newDigest: NEW });
  assert.deepEqual([r.ok, r.tooBig, big.posted.length], [false, { bytes: 1001, maxBytes: 1000 }, 0]);
  assert.match(r.reason, /over the board's 1000-byte limit/);
  const fits = sized(1000, 1000);
  assert.equal((await fits.board.prove({ priorDigest: PRIOR, newDigest: NEW })).ok, true);
  assert.equal(fits.posted.length, 1);
  const off = sized(5000, 0);
  assert.equal((await off.board.prove({ priorDigest: PRIOR, newDigest: NEW })).ok, true, 'no limit: posted as before');
  assert.equal((await rig().board.prove({})).tooBig, undefined);
});

test('the board\'s wait grows with the batch: a megabyte is given its seconds, never under the flat wait nor over the board\'s lease', () => {
  const o = { minMs: 3600_000, maxMs: 7200_000, perMBSecs: 300 };
  assert.equal(btcWaitMs({ ...o, bytes: 2e6 }), 3600_000, 'a small batch keeps the flat hour');
  assert.equal(btcWaitMs({ ...o, bytes: 12e6 }), 3600_000, 'twelve MB at 300 s each is exactly the hour');
  assert.equal(btcWaitMs({ ...o, bytes: 16e6 }), 4800_000, 'the largest the board takes gets 80 minutes');
  assert.equal(btcWaitMs({ ...o, bytes: 40e6 }), 7200_000, 'never past the two-hour lease');
  assert.equal(btcWaitMs({ ...o, perMBSecs: 0, bytes: 16e6 }), 3600_000, '0 s a MB is the flat wait');
  assert.equal(btcWaitMs({ minMs: 3600_000, bytes: 16e6, perMBSecs: 300 }), 3600_000, 'no ceiling past the floor is the flat wait');
  assert.equal(btcWaitMs({ ...o, bytes: 0 }), 3600_000);
});

test('a large batch is posted with its longer wait, and the lane gives it that long before it goes to the network', async () => {
  let clock = 1_700_000_000_000;
  const posts = [], cancels = [];
  const lane = makeBoardProver({
    post: async (j) => { posts.push(j); return { ok: true, jobId: 'pb_big' }; },
    status: async () => ({ status: 'queued', race: [] }), cancel: async (id, why) => { cancels.push([id, why, clock]); },
    verify: () => false, waitMs: 7200_000, pollMs: 60_000, now: () => clock, sleep: async (ms) => { clock += ms; },
  });
  const board = makeBtcBoard({ capable: async () => true, buildInput: async () => new Uint8Array(16e6), lane, verify: async () => true, cycleLimit: 1e11, gasLimit: 1e11,
    waitMs: 3600_000, maxWaitMs: 7200_000, perMBSecs: 300 });
  const t0 = clock;
  const r = await board.prove({ priorDigest: PRIOR, newDigest: NEW });
  assert.equal(r.ok, false);
  assert.equal(posts[0].deadline, Math.floor(t0 / 1000) + 4800 + 60, 'the job\'s deadline sits a minute past the longer wait');
  assert.deepEqual([cancels[0][0], cancels[0][1], cancels[0][2] - t0], ['pb_big', 'timeout', 4800_000], 'it gave up at 80 minutes, not at the flat hour');
  assert.match(r.reason, /within 4800 s/);
});

test('a large batch nobody claims goes to the network after unclaimedMs, not after its long wait; a claimed one is not cut', async () => {
  let clock = 1_700_000_000_000;
  const cancels = [], logs = [];
  let claimed = false;
  const lane = makeBoardProver({
    post: async () => ({ ok: true, jobId: 'pb_idle' }),
    status: async () => (claimed ? { status: 'claimed', worker: 'c-0x01', race: [] } : { status: 'queued', race: [] }), cancel: async (id, why) => { cancels.push([id, why, clock]); },
    verify: () => false, waitMs: 7200_000, pollMs: 60_000, now: () => clock, sleep: async (ms) => { clock += ms; },
  });
  const mk = () => makeBtcBoard({ capable: async () => true, buildInput: async () => new Uint8Array(16e6), lane, verify: async () => true, cycleLimit: 1e11, gasLimit: 1e11,
    waitMs: 3600_000, maxWaitMs: 7200_000, perMBSecs: 300, unclaimedMs: 600_000, now: () => clock, log: (m) => logs.push(m) });
  const t0 = clock;
  const r = await mk().prove({ priorDigest: PRIOR, newDigest: NEW });
  assert.equal(r.ok, false);
  assert.match(r.reason, /nobody claimed it within 600 s/);
  assert.deepEqual([cancels[0][1], cancels[0][2] - t0], ['timeout', 600_000], 'it gave up at 10 minutes, not at 80');
  assert.match(logs[0], /up to 80 min for it \(10 min if nobody has claimed it\)/);
  // the same batch, claimed: the whole 80 minutes
  claimed = true; cancels.length = 0;
  const t1 = clock;
  const r2 = await mk().prove({ priorDigest: PRIOR, newDigest: NEW });
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /within 4800 s/);
  assert.equal(cancels[0][2] - t1, 4800_000);
});
