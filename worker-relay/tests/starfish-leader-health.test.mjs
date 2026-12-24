// The leader watch's verdicts for a Starfish leader: a stuck leader (a deposit waiting with spends ready and no landing), its node behind the contract.
import assert from 'node:assert/strict';
import { starfishLeaderVerdict, STALL_WARN_S, STALL_CRIT_S } from '../src/lib/starfish-leader-health.js';

const now = 1_800_000_000;
const name = 'Tide Pool';
const leader = (o = {}) => ({ height: 9, starting: false, pending: 0, ready: 0, ...o });
const chain = (o = {}) => ({ height: 9, lastLanded: now - 3 * 3600, ...o });
const dep = (age) => ({ at: now - age, tx: '0xabc' });
const levels = (v) => v.map((x) => x.level);
const run = (o) => starfishLeaderVerdict({ name, leader: leader(), chain: chain(), waiting: [], now, ...o });

// all well, and nothing read: nothing said (the runner alerts on a leader that does not answer)
assert.deepEqual(run({}), []);
assert.deepEqual(starfishLeaderVerdict({ name, leader: null, chain: null, now }), []);

// a quiet pool that gets a deposit: no alert until it has waited past the thresholds, however long ago the last block landed
assert.deepEqual(run({ leader: leader({ ready: 1 }), waiting: [dep(60)] }), []);
assert.deepEqual(run({ leader: leader({ ready: 1 }), waiting: [dep(20 * 60)] }), []);
assert.deepEqual(levels(run({ leader: leader({ ready: 1 }), waiting: [dep(STALL_WARN_S + 60)] })), ['warning']);
const stuck = run({ leader: leader({ ready: 2 }), waiting: [dep(STALL_CRIT_S + 60), dep(10 * 60)] });
assert.deepEqual(levels(stuck), ['critical']);
assert.match(stuck[0].msg, /^Tide Pool: 2 deposits have waited up to 51 min with 2 spends ready, and no block has landed for 180 min \(height 9\): the leader is stuck/);
assert.match(stuck[0].msg, /Permission denied \(publickey\)/);
assert.equal(stuck[0].extra.oldestTx, '0xabc');

// a deposit whose spend never came (nothing ready): no page, the leader has nothing to take
assert.deepEqual(run({ leader: leader({ ready: 0, pending: 1 }), waiting: [dep(STALL_CRIT_S + 600)] }), []);
// /mempool unread: the count of spends held stands in for the ready ones
assert.deepEqual(levels(run({ leader: leader({ ready: null, pending: 1 }), waiting: [dep(STALL_CRIT_S + 60)] })), ['critical']);
assert.deepEqual(run({ leader: leader({ ready: null, pending: 0 }), waiting: [dep(STALL_CRIT_S + 60)] }), []);
// the contract unread: no stall verdict (the deposits come from it)
assert.deepEqual(run({ chain: null, leader: leader({ ready: 3 }), waiting: [dep(STALL_CRIT_S + 60)] }), []);

// its node behind the contract: critical, a warning while it reads the chain again after a restart
const behind = run({ leader: leader({ height: 8 }) });
assert.deepEqual(levels(behind), ['critical']);
assert.match(behind[0].msg, /at block 8, the contract at 9/);
assert.deepEqual(levels(run({ leader: leader({ height: 3, starting: true }) })), ['warning']);

console.log('starfish-leader-health: ok');
