// The provider's refill (fastbridge-lp/lib/refill.mjs): it shields what has reached its address at any level of what is free, and when its free
// private TAC runs under a mark with nothing there it pulls a chunk from a treasury that approved it for a limited amount and shields that; it
// stays inside the allowance, the treasury's balance, a chunk and the day's limit, and it does nothing it cannot finish safely.
//   node tests/fastbridge-refill.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeRefill } from '../fastbridge-lp/lib/refill.mjs';

const TAC = 10n ** 18n, POOL = 10n ** 8n;                   // a TAC in token units and in pool units
const tac = (n) => BigInt(n) * TAC;
const T0 = 1_800_000_000;

// A world with a clock and an address, a treasury and a pool; each call the refill makes is recorded.
function world(over = {}) {
  const w = { t: T0, free: 1000n * POOL, pub: 0n, allow: tac(50000), treasury: tac(1000000), eth: true, quiet: true, state: {}, calls: [], alerts: [], logs: [], pullFails: false, shieldFails: null, resumeFails: null, resumed: [], resumeAnswer: { did: 'settled' }, stuck: 0n, ...over };
  const cfg = { lowWater: tac(3000), chunk: tac(5000), minShield: tac(100), maxPerDay: tac(20000), minIntervalSecs: 1800, ...(over.config || {}) };
  const make = () => makeRefill({
    free: async () => w.free, publicTac: async () => w.pub, allowance: async () => w.allow, treasuryTac: async () => w.treasury, ethOk: async () => w.eth, quiet: async () => w.quiet,
    pull: async (v) => { w.calls.push(['pull', v]); if (w.pullFails) throw new Error('the pull reverted'); w.allow -= v; w.treasury -= v; w.pub += v; },
    // a deposit that was made is kept (record) once it is mined, then the settle fails; the TAC has left the address and is not free until the settle is done
    shield: async (v, record) => {
      w.calls.push(['shield', v]);
      if (w.shieldHang) { w.pub -= v; await record({ tx: '0xdef', index: 3 }); await new Promise(() => {}); }
      if (w.shieldFails) {
        const f = w.shieldFails, e = new Error(f.msg);
        if (f.deposited) { w.pub -= v; w.stuck += v; e.deposited = f.deposited; if (f.index !== null) e.index = f.index ?? 7; if (!f.skipRecord) { try { await record({ tx: f.deposited, index: f.index === null ? null : f.index ?? 7 }); } catch (x) { x.deposited = f.deposited; throw x; } } }
        throw e;
      }
      if (w.recordOnSuccess) await record({ tx: '0xok', index: 1 });
      w.pub -= v; w.free += v / 10n ** 10n;
    },
    resume: over.noResume ? null : async (a) => { w.resumed.push(a); if (w.resumeFails) throw new Error(w.resumeFails); w.free += w.stuck / 10n ** 10n; w.stuck = 0n; return w.resumeAnswer; },
    load: async () => w.state, save: async (s) => { if (w.saveFails && s.pending) throw new Error('disk full'); w.state = s; }, now: () => w.t, config: cfg, log: (o) => w.logs.push(o), alert: (o) => w.alerts.push(o), address: '0xPOOLACCOUNT',
  });
  w.r = make(); w.restart = () => { w.r = make(); return w.r; }; w.advance = (s) => { w.t += s; };
  return w;
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('with enough free and nothing at the address it does nothing', async () => {
  const w = world({ free: 3000n * POOL });
  assert.equal((await w.r.step()).did, 'enough');
  assert.deepEqual(w.calls, []);
  assert.equal((await world({ free: 2999n * POOL }).r.step()).did, 'refilled', 'one TAC under the mark is under it');
});

test('while the free amount cannot be read it does nothing', async () => {
  const w = world({ free: null });
  assert.equal((await w.r.step()).did, 'unread');
  assert.deepEqual(w.calls, []);
});

test('TAC at its address is shielded in preference to a pull, up to a chunk, and nothing is pulled', async () => {
  const w = world({ pub: tac(2000) });
  const r = await w.r.step();
  assert.deepEqual([r.did, r.amount], ['refilled', tac(2000)]);
  assert.deepEqual(w.calls, [['shield', tac(2000)]]);
  const big = world({ pub: tac(12000) });
  await big.r.step();
  assert.deepEqual(big.calls, [['shield', tac(5000)]], 'a chunk at a time');
});

test('dust at its address is left, and a chunk is pulled from the treasury and shielded', async () => {
  const w = world({ pub: tac(6) });
  const r = await w.r.step();
  assert.deepEqual([r.did, r.pulled], ['refilled', tac(5000)]);
  assert.deepEqual(w.calls, [['pull', tac(5000)], ['shield', tac(5000)]], 'what was pulled is shielded, and the dust stays where it is');
});

test('it pulls no more than the allowance, the treasury holds or the day allows, in whole pool units', async () => {
  let w = world({ allow: tac(1200) });
  await w.r.step();
  assert.deepEqual(w.calls[0], ['pull', tac(1200)], 'the allowance is less than a chunk');
  w = world({ treasury: tac(700) });
  await w.r.step();
  assert.deepEqual(w.calls[0], ['pull', tac(700)], 'the treasury holds less');
  w = world({ allow: 1234567890123456789012n });
  await w.r.step();
  assert.equal(w.calls[0][1] % 10n ** 10n, 0n, 'whole pool units: the pool cannot take the remainder');
  assert.equal(w.calls[0][1], 1234567890120000000000n);
});

test('without an allowance, or one under the least worth shielding, nothing is pulled, and the operator is told once', async () => {
  const w = world({ allow: 0n });
  assert.equal((await w.r.step()).did, 'none');
  assert.deepEqual(w.calls, []);
  assert.equal(w.alerts.length, 1);
  assert.match(w.alerts[0].msg, /none can be pulled/);
  w.advance(1900); await w.r.step(); w.advance(1900); await w.r.step();
  assert.equal(w.alerts.length, 1, 'said again only after six hours');
  w.advance(21600); await w.r.step();
  assert.equal(w.alerts.length, 2);
  const small = world({ allow: tac(99) });
  assert.equal((await small.r.step()).did, 'none', 'under the least worth shielding');
});

test('the day has a limit on what it pulls, kept across a restart, and the next day starts again', async () => {
  const w = world({ config: { maxPerDay: tac(8000) }, free: 0n });
  await w.r.step();                                            // pulls 5,000
  assert.deepEqual(w.state, { day: '2027-01-15', pulled: String(tac(5000)) });
  w.free = 0n; w.advance(1900); await w.r.step();              // 3,000 are left of the day
  assert.deepEqual(w.calls.filter((c) => c[0] === 'pull').map((c) => c[1]), [tac(5000), tac(3000)]);
  w.free = 0n; w.advance(1900);
  assert.equal((await w.r.step()).did, 'none', 'the day is used');
  const again = world({ config: { maxPerDay: tac(8000) }, free: 0n, state: w.state, t: w.t });
  assert.equal((await again.r.step()).did, 'none', 'a restart on the same day remembers it');
  again.advance(86400); again.free = 0n;
  assert.equal((await again.r.step()).did, 'refilled', 'the next day');
});

test('it does nothing when the address is low on ETH, or another send from it may be under way, and says so once for ETH', async () => {
  const w = world({ eth: false });
  assert.equal((await w.r.step()).did, 'eth');
  assert.deepEqual(w.calls, []);
  w.advance(1900); await w.r.step();
  assert.equal(w.alerts.length, 1);
  const busy = world({ quiet: false });
  assert.equal((await busy.r.step()).did, 'quiet');
  assert.deepEqual(busy.calls, []);
  busy.quiet = true;
  assert.equal((await busy.r.step()).did, 'refilled', 'asked again, it goes on: waiting for quiet is not an attempt');
});

test('attempts are spaced: a short pause after one that shielded, a long one after one that failed or found nothing to bring in', async () => {
  const w = world({ free: 0n });
  assert.equal((await w.r.step()).did, 'refilled');
  w.free = 0n;
  assert.equal((await w.r.step()).did, 'wait');
  w.advance(59); assert.equal((await w.r.step()).did, 'wait');
  w.advance(2); assert.equal((await w.r.step()).did, 'refilled', 'after the short pause it goes on');
  const none = world({ free: 0n, allow: 0n });
  assert.equal((await none.r.step()).did, 'none');
  none.advance(1799); assert.equal((await none.r.step()).did, 'wait', 'after one that found nothing to bring in, the long pause');
  none.advance(2); assert.equal((await none.r.step()).did, 'none');
});

test('TAC that reaches the address is shielded at any level of what is free, a chunk at a time with the short pause between, until it is all in', async () => {
  const w = world({ free: 50000n * POOL, pub: tac(12000) });
  assert.equal((await w.r.step()).did, 'refilled');
  assert.deepEqual(w.calls, [['shield', tac(5000)]], 'plenty is free, and it is shielded all the same: idle TAC at the address lends nothing');
  assert.equal((await w.r.step()).did, 'wait');
  w.advance(61); await w.r.step();
  w.advance(61); await w.r.step();
  assert.deepEqual(w.calls, [['shield', tac(5000)], ['shield', tac(5000)], ['shield', tac(2000)]], 'all of it, in chunks');
  w.advance(61);
  assert.equal((await w.r.step()).did, 'enough', 'and with it all in and plenty free, nothing more');
  assert.equal(w.pub, 0n);
});

test('TAC at the address waits for ETH and for a quiet address, as a pull does', async () => {
  const w = world({ free: 50000n * POOL, pub: tac(2000), eth: false });
  assert.equal((await w.r.step()).did, 'eth');
  w.eth = true; w.quiet = false;
  assert.equal((await w.r.step()).did, 'quiet');
  w.quiet = true;
  assert.equal((await w.r.step()).did, 'refilled');
  assert.deepEqual(w.calls, [['shield', tac(2000)]]);
});

test('a pull that fails shields nothing and is not repeated at once; the next attempt works', async () => {
  const w = world({ pullFails: true });
  assert.equal((await w.r.step()).did, 'failed');
  assert.deepEqual(w.calls, [['pull', tac(5000)]]);
  assert.match(w.alerts[0].error, /reverted/);
  assert.equal((await w.r.step()).did, 'wait');
  w.pullFails = false; w.advance(1900);
  assert.equal((await w.r.step()).did, 'refilled');
});

test('TAC pulled but not shielded is at the address, and the next attempt shields it without pulling again', async () => {
  const w = world({ shieldFails: { msg: 'the deposit did not go' } });
  assert.equal((await w.r.step()).did, 'failed');
  assert.deepEqual(w.calls, [['pull', tac(5000)], ['shield', tac(5000)]]);
  w.shieldFails = null; w.advance(1900);
  assert.equal((await w.r.step()).did, 'refilled');
  assert.deepEqual(w.calls.slice(2), [['shield', tac(5000)]], 'the pulled TAC is shielded, and no second pull');
  assert.equal(w.allow, tac(45000), 'one pull in all');
});

test('a deposit whose settle did not go through is kept, named in the alert, and not made again: its settle is asked again every few minutes, and nothing else is deposited meanwhile', async () => {
  const w = world({ shieldFails: { msg: 'the relay refused', deposited: '0xabc', index: 7 }, resumeFails: 'settle timed out' });
  const r = await w.r.step();
  assert.equal(r.did, 'stuck');
  assert.equal(w.alerts.length, 1);
  assert.equal(w.alerts[0].level, 'error');
  assert.equal(w.alerts[0].deposit, '0xabc');
  assert.match(w.alerts[0].msg, /asked again/);
  assert.deepEqual(w.state.pending, { tx: '0xabc', index: 7, amount: String(tac(5000)), at: T0 }, 'kept, with the wrap number and the amount');
  assert.equal(w.state.day, '2027-01-15', 'the day\'s total is kept beside it'); assert.equal(w.state.pulled, String(tac(5000)));
  assert.equal(w.r.pending().tx, '0xabc');
  assert.equal((await w.r.step()).did, 'wait', 'not asked again at once'); assert.equal(w.resumed.length, 0);
  w.advance(300);
  assert.equal((await w.r.step()).did, 'stuck'); assert.equal(w.resumed.length, 1);
  assert.deepEqual(w.resumed[0], { tx: '0xabc', index: 7, amount: tac(5000) });
  assert.equal(w.alerts.length, 1, 'a failure that goes on is not alerted every few minutes');
  assert.equal((await w.r.step()).did, 'wait', 'and it is not asked again at once either'); assert.equal(w.resumed.length, 1);
  w.free = 0n; w.pub = tac(900); w.advance(86400 * 3);          // the day, TAC at the address and a low free amount: all would call for another deposit
  for (let i = 0; i < 3; i++) { await w.r.step(); w.advance(300); }
  assert.equal(w.calls.filter((c) => c[0] === 'shield').length, 1, 'one deposit in all, and no second one');
  assert.equal(w.calls.filter((c) => c[0] === 'pull').length, 1, 'and no second pull');
  assert.ok(w.alerts.length >= 2 && w.alerts.every((x) => x.level === 'error' && x.deposit === '0xabc'), 'a failure that goes on is said again after hours');
  w.resumeFails = null; w.advance(300);
  const done = await w.r.step();
  assert.deepEqual([done.did, done.amount], ['resumed', tac(5000)]);
  assert.equal(w.state.pending, null, 'struck from what is kept'); assert.equal(w.r.pending(), null);
  assert.equal(w.state.day, '2027-01-15', 'the rest of what is kept stays');
  const last = w.alerts[w.alerts.length - 1];
  assert.deepEqual([last.level, last.deposit], ['info', '0xabc']); assert.match(last.msg, /settled; refilling goes on/);
  assert.equal(w.calls.filter((c) => c[0] === 'shield').length, 1, 'and the settle was not another deposit');
  assert.equal(w.free, 5000n * POOL, 'the settled TAC is free to lend now');
  w.shieldFails = null; w.advance(60);
  const next = await w.r.step();
  assert.deepEqual([next.did, next.amount], ['refilled', tac(900)], 'refilling goes on as before: the TAC at the address is shielded');
  assert.equal(w.calls.filter((c) => c[0] === 'shield').length, 2);
});

test('a deposit that is not settled is found again after a restart, and its settle is asked at once, with no second deposit', async () => {
  const w = world({ shieldFails: { msg: 'the relay refused', deposited: '0xabc', index: 7 }, resumeFails: 'settle timed out' });
  assert.equal((await w.r.step()).did, 'stuck');
  const again = world({ state: JSON.parse(JSON.stringify(w.state)), t: w.t + 30, free: 0n, pub: tac(900) });
  const r = await again.r.step();
  assert.equal(r.did, 'resumed', 'asked at once, not after the few minutes');
  assert.deepEqual(again.resumed, [{ tx: '0xabc', index: 7, amount: tac(5000) }]);
  assert.deepEqual(again.calls, [], 'nothing was pulled or deposited by the new run');
  assert.equal(again.state.pending, null);
  // a restart whose settle still fails stays stopped, and alerts at once: it is a new run, and the operator has not heard from it
  const third = world({ state: JSON.parse(JSON.stringify(w.state)), t: w.t + 30, free: 0n, pub: tac(900), resumeFails: 'settle timed out' });
  assert.equal((await third.r.step()).did, 'stuck');
  assert.equal(third.alerts.length, 1); assert.equal(third.alerts[0].deposit, '0xabc'); assert.deepEqual(third.calls, []);
});

test('the deposit is kept the moment it is mined, before the settle is asked: a restart while the relay settles finds it', async () => {
  const w = world({ pub: tac(2000), shieldHang: true });
  w.r.step();                                                    // the shield never returns: the run is killed there
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(w.state.pending, { tx: '0xdef', index: 3, amount: String(tac(2000)), at: T0 }, 'kept while the settle is still being asked');
  const again = world({ state: JSON.parse(JSON.stringify(w.state)), t: w.t + 60, free: 0n });
  assert.equal((await again.r.step()).did, 'resumed');
  assert.deepEqual(again.resumed, [{ tx: '0xdef', index: 3, amount: tac(2000) }]);
  assert.deepEqual(again.calls, []);
});

test('a deposit that settles at once is not left kept: the record made when it was mined is struck when the settle is done', async () => {
  const plain = world({ pub: tac(2000) });
  assert.equal((await plain.r.step()).did, 'refilled');
  assert.equal(plain.state.pending, undefined, 'nothing is kept by a shield that keeps nothing');
  const w = world({ pub: tac(2000), recordOnSuccess: true });
  assert.equal((await w.r.step()).did, 'refilled');
  assert.equal(w.state.pending, null, 'kept at the deposit, struck at the settle');
  assert.equal(w.r.pending(), null);
  assert.deepEqual(w.resumed, [], 'and nothing was asked again');
  w.advance(86400 * 2); w.free = 0n; w.pub = 0n;                // nothing left at the address, low: it goes to the treasury as before, not stopped on a settled deposit
  assert.equal((await w.r.step()).did, 'refilled');
});

test('a shield that names a deposit it did not keep still has it kept, from the error', async () => {
  const w = world({ shieldFails: { msg: 'x', deposited: '0xabc', index: 7, skipRecord: true } });
  assert.equal((await w.r.step()).did, 'stuck');
  assert.deepEqual(w.state.pending, { tx: '0xabc', index: 7, amount: String(tac(5000)), at: T0 });
  w.advance(300); w.resumeFails = null;
  assert.equal((await w.r.step()).did, 'resumed');
});

test('a deposit the pool shows as settled already is struck from what is kept, and said so', async () => {
  const w = world({ shieldFails: { msg: 'the relay refused', deposited: '0xabc', index: 7 }, resumeAnswer: { did: 'settled-already' } });
  await w.r.step(); w.advance(300);
  assert.equal((await w.r.step()).did, 'resumed');
  assert.equal(w.state.pending, null);
  assert.match(w.alerts[w.alerts.length - 1].msg, /settled already/);
});

test('a deposit with no wrap number known (an old record) is asked for by its transaction alone: the index is searched', async () => {
  const w = world({ shieldFails: { msg: 'x', deposited: '0xabc', index: null } });
  await w.r.step(); w.advance(300);
  await w.r.step();
  assert.deepEqual(w.resumed, [{ tx: '0xabc', index: null, amount: tac(5000) }]);
});

test('a state that cannot be written does not let a second deposit be made: the deposit is held in memory too', async () => {
  const w = world({ shieldFails: { msg: 'x', deposited: '0xabc', index: 7 }, saveFails: true, resumeFails: 'no' });
  assert.equal((await w.r.step()).did, 'stuck');
  assert.equal(w.state.pending, undefined, 'it could not be written');
  assert.equal(w.r.pending().tx, '0xabc', 'it is held in memory');
  assert.equal(w.alerts[0].deposit, '0xabc');
  w.free = 0n; w.pub = tac(900); w.advance(86400);
  await w.r.step();
  assert.equal(w.calls.filter((c) => c[0] === 'shield').length, 1);
});

test('with no way to settle again it keeps the deposit and stays stopped, alerting about it, and sends nothing more', async () => {
  const w = world({ noResume: true, shieldFails: { msg: 'the relay refused', deposited: '0xabc', index: 7 } });
  assert.equal((await w.r.step()).did, 'stuck');
  assert.match(w.alerts[0].msg, /stopped until this is looked at/);
  assert.equal(w.state.pending.tx, '0xabc');
  w.shieldFails = null; w.free = 0n; w.advance(86400 * 3);
  assert.equal((await w.r.step()).did, 'stuck');
  assert.equal(w.calls.length, 2, 'the pull and the one deposit, and no more');
  assert.ok(w.alerts.every((x) => x.level === 'error' && x.deposit === '0xabc'));
});

test('two steps at once are one: the second does not start while the first is under way', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = world({ pub: tac(2000) });
  const slow = makeRefill({
    free: async () => w.free, publicTac: async () => w.pub, allowance: async () => w.allow, treasuryTac: async () => w.treasury, ethOk: async () => true,
    pull: async () => {}, shield: async (v) => { w.calls.push(['shield', v]); await gate; }, now: () => w.t, config: { lowWater: tac(3000), chunk: tac(5000), minShield: tac(100), maxPerDay: tac(20000) },
  });
  const first = slow.step();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await slow.step()).did, 'busy');
  release(); await first;
  assert.deepEqual(w.calls, [['shield', tac(2000)]]);
});

test('settings that could pull nothing, or without limit, are refused when it is made', async () => {
  for (const bad of [{ lowWater: 0n }, { chunk: 0n }, { minShield: 0n }, { maxPerDay: -1n }]) {
    assert.throws(() => world({ config: bad }), /refill: /);
  }
});

test('with no treasury, TAC sent to its address is shielded at once, and when it runs low it says where to send TAC and looks again a minute later, not half an hour later', async () => {
  const w = world({ free: 100n * POOL, allow: 0n, treasury: 0n });
  assert.equal((await w.r.step()).did, 'none', 'low, nothing at the address, no treasury');
  assert.match(w.alerts[0].msg, /send TAC to 0xPOOLACCOUNT/, 'the alert names the address');
  assert.doesNotMatch(w.alerts[0].msg, /pulled/);
  w.pub = tac(800); w.advance(60);
  const r = await w.r.step();
  assert.deepEqual([r.did, r.amount], ['refilled', tac(800)], 'what was sent a minute later is shielded without waiting out the long pause');
  assert.deepEqual(w.calls, [['shield', tac(800)]], 'and nothing is pulled');
  // still not told twice in a row while it stays low
  const q = world({ free: 100n * POOL, allow: 0n, treasury: 0n });
  await q.r.step(); q.advance(60); await q.r.step(); q.advance(60); await q.r.step();
  assert.equal(q.alerts.length, 1, 'said once, then again only after the quiet period');
});

test('the daemon makes it unless the config says refill is false, never in a dry run; a treasury is optional, and the pull is the standard transferFrom from the treasury to its own address', async () => {
  const src = readFileSync(new URL('../fastbridge-lp/server.mjs', import.meta.url), 'utf8');
  assert.match(src, /if \(C\.refill !== false && !DRY\)/, 'on unless switched off, and never in a dry run');
  assert.match(src, /allowance: async \(\) => \(treasury \?/, 'with no treasury there is nothing to read or pull');
  assert.match(src, /0x23b872dd/, 'transferFrom(address,address,uint256)');
  assert.match(src, /'0x23b872dd' \+ word\(treasury\) \+ word\(acct\.address\) \+ word\(amount\)/, 'from the treasury to its own address, and no other recipient');
  assert.match(src, /ux\.warmWrapLogs\(\{ ticker: 'TAC' \}\)/, 'the wrap logs are read a little after start, so the first real shield is not the slow one');
  // every send from the provider's address takes its turn: the provider's own settles, the pull and the deposit, so two never read one nonce
  assert.match(src, /const turn = makeSerial\(\)/);
  assert.match(src, /const selfSettle = \(x\) => turn\(/, 'the settles the provider sends itself take turns');
  assert.match(src, /pull: \(amount\) => turn\(/, 'the pull takes its turn');
  assert.match(src, /await turn\(\(\) => ux\.routerWrap\(/, 'and the deposit takes its own, outside the settle that follows it, which takes another');
  // the deposit is kept once mined and before the relay is asked, and a kept one is settled again by the shared code, which never sends a deposit
  assert.match(src, /shield: async \(amount, record\) =>/, 'the shield is given the way to keep the deposit');
  const sh = src.slice(src.indexOf('shield: async (amount, record)'), src.indexOf('resume: ({ tx, index })'));
  assert.ok(sh.indexOf('waitReceipt') < sh.indexOf('await record(') && sh.indexOf('await record(') < sh.indexOf('submitWrapSettle'), 'mined, then kept, then the relay is asked');
  assert.match(sh, /e\.deposited = sent\.txHash; e\.index = sent\.index/, 'a deposit that was made is named with its wrap number when the settle fails');
  assert.match(src, /resume: \(\{ tx, index \}\) => runSettle\(\{[\s\S]*send: true[\s\S]*settleDeposit\(/, 'a kept deposit is settled again from the chain, with the settle that the provider\'s own settles use');
  assert.doesNotMatch(src.slice(src.indexOf('resume: ({ tx, index })'), src.indexOf('resume: ({ tx, index })') + 400), /routerWrap|sendDeposit/, 'and never deposited again');
  assert.doesNotMatch(src, /quiet:/, 'a refill does not wait for an hour in which no swap is locking or refunding: in a busy hour there is none');
});

let passed = 0;
for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; }
}
console.log(`\n${passed}/${tests.length} refill checks passed`);
process.exit(process.exitCode || 0);
