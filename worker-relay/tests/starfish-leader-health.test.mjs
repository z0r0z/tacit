// The leader watch's verdicts for a Starfish leader: a stuck leader (a deposit waiting with spends ready and no landing), its node behind the contract.
import assert from 'node:assert/strict';
import { starfishLeaderVerdict, turnsVerdict, STALL_WARN_S, STALL_CRIT_S } from '../src/lib/starfish-leader-health.js';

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


// the turns: nothing said while the house, its seats and the draw are as this deployment knows them, or when they were not read
const HOUSE = '0xE23F398702A3B90138a31e7057869939fB891e5D', OTHER = '0x' + '11'.repeat(20), NONE = '0x' + '00'.repeat(20);
const turns = (o = {}) => ({ house: HOUSE, proposed: NONE, goneFrom: 0, seats: 0, ...o });
const said = (o, expect = { house: HOUSE, seats: 0 }) => turnsVerdict({ name, turns: o, expect });
assert.deepEqual(said(turns()), []);
assert.deepEqual(said(null), []);
assert.deepEqual(said(turns({ house: HOUSE.toLowerCase() })), [], 'an address is the same in either case');
assert.deepEqual(said(turns({ seats: 2 }), { house: HOUSE, seats: 2 }), [], 'seats this deployment knows of');
// each difference is a page of its own
const moved = said(turns({ house: OTHER }));
assert.deepEqual(levels(moved), ['critical']);
assert.match(moved[0].msg, /^Tide Pool: the house of its turns is 0x1111/);
assert.deepEqual(levels(said(turns({ proposed: OTHER }))), ['critical']);
assert.match(said(turns({ proposed: OTHER }))[0].msg, /has proposed 0x1111/);
assert.deepEqual(levels(said(turns({ goneFrom: 33384 }))), ['critical']);
assert.match(said(turns({ goneFrom: 33384 }))[0].msg, /end from epoch 33384/);
const joined = said(turns({ seats: 3 }));
assert.deepEqual(levels(joined), ['critical']);
assert.match(joined[0].msg, /3 seats are in its draw besides the house's, 0 known/);
assert.equal(joined[0].extra.seats, 3);
assert.deepEqual(levels(said(turns({ house: OTHER, proposed: OTHER, goneFrom: 5, seats: 9 }))), ['critical', 'critical', 'critical', 'critical']);

console.log('starfish-leader-health: ok');
