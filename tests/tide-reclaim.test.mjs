// The Tide Pool relay's send-back of stranded deposits (server/tide-move.mjs, makeReclaimer): which pending deposits it sends `TidePool.reclaim` for, and
// with what. The log is our own canary's deposit on mainnet (a receive-address sweep the rate outran, 2026-12-24); the key and calldata are what `cast` makes of it.
//   node tests/tide-reclaim.test.mjs
import assert from 'node:assert/strict';
import { makeReclaimer, depositOf, DEPOSITED_TOPIC, makeTideMove } from '../server/tide-move.mjs';
import { Refusal } from '../server/starfish-move.mjs';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const LOG = {"topics": ["0x6d416aa11f7b944874fb73a05959b85779562f9bec1bcfe93dfa8ad5ad743c37", "0x0000000000000000000000000000000000000000000000000000000000000001", "0x000000000000000000000000b71780e9333b7777b4eba3b0f1ae5af29e58057c"], "data": "0x000000000000000000000000000000000000000000000000000000000002aee8000000000000000000000000000000000000000000000000000000000002c32823b70af318dbc7991b1085c23a67017017a8e7220dabca1a1e24c65f1679e448000000000000000000000000f26dcf38c5848ce420123af52643a57125240b20"};
const KEY = 'f90e320155136c3aec924984b3a84a473a0f3feb89e19ef63b849871b9581bf9';
const RECLAIM = '0x1daa57fb0000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000002aee8000000000000000000000000000000000000000000000000000000000002c32823b70af318dbc7991b1085c23a67017017a8e7220dabca1a1e24c65f1679e448000000000000000000000000f26dcf38c5848ce420123af52643a57125240b20';
const CHAIN = '0x0000000042f1e6b752c846853c337fa0d767004d', BOXES = '0x' + 'b0'.repeat(20), REFUND = '0xf26dcf38c5848ce420123af52643a57125240b20';
const NOW = 1_800_000_000_000, SECS = NOW / 1000, DAY = 86_400;
const w = (x) => BigInt(x).toString(16).padStart(64, '0');

// a chain holding the one deposit: `st` says whether it is pending, stale, frozen, and how old
function fake(st = {}, { send = null, open = 0 } = {}) {
  const s = { pending: true, stale: true, frozen: false, age: 60, logs: [LOG], head: 1_000n, ...st };
  const asked = [], sent = [];
  const own = {
    open: () => open,
    rpc: async (method, params) => {
      if (method === 'eth_blockNumber') return '0x' + s.head.toString(16);
      if (method === 'eth_getLogs') { asked.push(params[0]); return s.logs; }
      throw new Error(method);
    },
    call: async (to, data) => {
      if (to === BOXES) return '0x' + CHAIN.slice(2).padStart(64, '0');                                    // CHAIN()
      assert.equal(to, CHAIN);
      const sel = data.slice(0, 10);
      if (sel === SELS.frozen) return '0x' + w(s.frozen ? 1 : 0);
      if (sel === SELS.pending) { assert.equal(data.slice(10), KEY); return '0x' + (s.pending ? REFUND.slice(2).padStart(64, '0') : w(0)) + w(s.pending ? SECS - s.age : 0) + w(0); }
      if (sel === SELS.stale) { assert.equal(data.slice(10), RECLAIM.slice(10, 10 + 3 * 64)); return '0x' + w(s.stale ? 1 : 0); }
      throw new Error('unexpected read ' + sel);
    },
    send: send || (async (tx) => { sent.push(tx); return { txHash: '0x' + 'ab'.repeat(32) }; }),
  };
  return { s, own, asked, sent };
}
// cast sig of each, so a mistyped signature in the relay shows here
const SELS = { frozen: '0x054f7d9c', pending: '0x1808eeb8', stale: '0x4e03f8ed' };
const run = (f, more = {}) => makeReclaimer({ own: f.own, boxes: BOXES, now: () => NOW, lookback: 500n, ...more })();

await check('a deposit log reads as `reclaim` takes it, under the key the chain keeps it by', () => {
  assert.equal(DEPOSITED_TOPIC, LOG.topics[0]);
  const d = depositOf(LOG);
  assert.equal(d.key, KEY);
  assert.equal('0x1daa57fb' + d.asset + d.shares + d.amount + d.body + d.refund, RECLAIM);
  assert.equal(depositOf({ topics: [DEPOSITED_TOPIC], data: '0x' }), null);
});
await check('a deposit the rate has outrun is sent back at once, to the refund address it names', async () => {
  const f = fake(), r = await run(f);
  assert.equal(r.sent.refund, REFUND);
  assert.deepEqual(f.sent.map((t) => [t.to, t.data, t.label]), [[CHAIN, RECLAIM, 'reclaim']]);
  assert.deepEqual(f.asked.map((q) => [q.address, q.topics[0], BigInt(q.fromBlock), BigInt(q.toBlock)]), [[CHAIN, DEPOSITED_TOPIC, 500n, 1_000n]]);
});
await check('one a block can still take is left alone until it is seven days old, or the chain is frozen', async () => {
  for (const st of [{ stale: false, age: 60 }, { stale: false, age: 7 * DAY - 1 }]) assert.equal((await run(fake(st))).sent, null);
  for (const st of [{ stale: false, age: 7 * DAY }, { stale: false, frozen: true }]) assert.equal((await run(fake(st))).sent?.refund, REFUND, JSON.stringify(st, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
});
await check('one already taken in or sent back is forgotten, and only new blocks are read after the first pass', async () => {
  const f = fake({ pending: false }), pass = makeReclaimer({ own: f.own, boxes: BOXES, now: () => NOW, lookback: 500n });
  assert.equal((await pass()).sent, null);
  f.s.logs = []; f.s.head = 1_010n;
  assert.equal((await pass()).sent, null);
  assert.equal(BigInt(f.asked.at(-1).fromBlock), 988n, 'the last blocks again, for a reorg');
  f.s.pending = true;
  assert.equal((await pass()).sent, null, 'gone from its list once seen gone');
  assert.equal(f.sent.length, 0);
});
await check('a long look back is read in chunks the endpoints answer', async () => {
  const f = fake({ head: 30_000n, logs: [] });
  await run(f, { lookback: 12_000n });
  assert.deepEqual(f.asked.map((q) => [Number(q.fromBlock), Number(q.toBlock)]), [[18_000, 22_999], [23_000, 27_999], [28_000, 30_000]]);
});
await check('an endpoint that answers only short ranges is asked for less, and one that fails leaves the blocks for the next pass', async () => {
  const f = fake({ head: 2_000n }), seen = [];
  const short = async (q) => { const n = Number(q.toBlock) - Number(q.fromBlock) + 1; if (n > 500) throw new Error('ranges over 500 blocks are not supported'); seen.push([Number(q.fromBlock), Number(q.toBlock)]); return []; };
  await makeReclaimer({ own: f.own, boxes: BOXES, now: () => NOW, lookback: 1_000n, logs: short })();
  assert.deepEqual(seen.at(-1)[1], 2_000); assert.equal(seen[0][0], 1_000);
  assert.ok(seen.every(([a, b]) => b - a < 500));
  let down = true;
  const flaky = async () => { if (down) throw new Error('rate limited'); return [LOG]; };
  const g = fake({ head: 2_000n }), pass = makeReclaimer({ own: g.own, boxes: BOXES, now: () => NOW, lookback: 1_000n, logs: flaky });
  assert.equal((await pass()).sent, null);
  down = false;
  assert.equal((await pass()).sent?.refund, REFUND, 'the same blocks are read on the next pass');
});
await check('nothing is sent while another send is in flight, past the day\'s count, or when the contract would refuse it', async () => {
  assert.equal((await run(fake({}, { open: 1 }))).why, 'other sends are in flight');
  assert.equal((await run(fake(), { perDay: 0 })).sent, null);
  const refused = fake({}, { send: async () => { throw new Refusal(400, 'the call would not go through now'); } });
  assert.deepEqual(await run(refused), { sent: null, why: 'nothing to send back' });
  const broke = fake({}, { send: async () => { throw new Refusal(503, 'the relay is out of ETH'); } });
  assert.equal((await run(broke)).why, 'the relay is out of ETH');
});
await check('the relay runs it unless TIDE_MOVE_RECLAIM_MS is 0', () => {
  const env = { TIDE_MOVE_RELAY_KEY: '12'.repeat(32), TIDE_MOVE_BOXES: BOXES };
  const on = makeTideMove({ env, rpc: async () => '0x0', log: () => {} });
  assert.equal(typeof on.reclaim, 'function'); on.stopReclaim();
  const off = makeTideMove({ env: { ...env, TIDE_MOVE_RECLAIM_MS: '0' }, rpc: async () => '0x0', log: () => {} });
  assert.equal(off.reclaim, undefined);
});
await check('the Starfish chain is watched by the same relay, through its own boxes contract, unless that is turned off', async () => {
  const env = { TIDE_MOVE_RELAY_KEY: '12'.repeat(32), TIDE_MOVE_BOXES: BOXES, TIDE_MOVE_FREE_PER_DAY: '0' }, STARFISH = '0x000000000000001a8f86d612db457d7c0252a282';
  const boxesAsked = [], logsFrom = [];
  const rpc = async (method, params) => {
    if (method === 'eth_blockNumber') return '0x3e8';
    if (method !== 'eth_call') return '0x0';
    boxesAsked.push(params[0].to.toLowerCase());
    return '0x' + (params[0].to.toLowerCase() === BOXES ? CHAIN : STARFISH).slice(2).padStart(64, '0');
  };
  const on = makeTideMove({ env, rpc, logs: async (q) => { logsFrom.push(q.address); return []; }, log: () => {} });
  assert.deepEqual([(await on.reclaim()).why, (await on.reclaimStarfish()).why], ['nothing to send back', 'nothing to send back']);
  assert.deepEqual(boxesAsked, [BOXES, '0x0000000000004a589ba6e2eda4b4f4909bba600c']);
  assert.deepEqual([...new Set(logsFrom)], [CHAIN, STARFISH]);
  on.stopReclaim();
  const off = makeTideMove({ env: { ...env, TIDE_MOVE_STARFISH_BOXES: '0' }, rpc, log: () => {} });
  assert.equal(typeof off.reclaim, 'function');
  assert.equal(off.reclaimStarfish, undefined);
  off.stopReclaim();
});
console.log(`\n${n} checks`);
