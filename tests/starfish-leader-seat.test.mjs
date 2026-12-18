// The leader's own seat (starfish-leader/seat.mjs): off unless LEADER_SEATS asks for one, read from the contract so it never takes one twice, waits
// without spending while the wallet lacks the TAC or the ETH, sends the approval and `join()` in that order from the leader's sending turn, one
// seat at a time, and starts over after a call that failed.
//   node tests/starfish-leader-seat.test.mjs
import assert from 'node:assert';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { makeSeatTaker, SEAT_GAS_MARGIN_WEI } from '../starfish-leader/seat.mjs';
import { hexOf } from '../starfish-leader/abi.mjs';

const SEATS = '0x000000000001d9435df37952cec1fa0745303698', TOKEN = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', ME = '0x841d93ae315e3d9af5fd98c09299ca62148ff65d';
const STAKE = 1000n * 10n ** 18n;
const sel = (sig) => hexOf(keccak_256(new TextEncoder().encode(sig)).slice(0, 4));

// a world the taker reads and sends into: seats held, TAC, allowance, ETH; `join` takes a seat for the stake, `approve` sets the allowance
function world({ held = 0, tokens = 5n * STAKE, allowed = 0n, eth = 10n ** 18n, failApprove = false, failJoin = false } = {}) {
  const w = { held, tokens, allowed, eth, failApprove, failJoin, sent: [], logs: [], calls: 0, locked: 0, inLock: false };
  w.call = async (to, sig, _ret, args = []) => {
    w.calls++;
    if (sig === 'seatsOf(address)') { assert.equal(to, SEATS); assert.equal(args[0], ME); return [BigInt(w.held)]; }
    if (sig === 'SEAT()') return [STAKE];
    if (sig === 'stakeToken()') return [TOKEN];
    if (sig === 'balanceOf(address)') { assert.equal(to, TOKEN); return [w.tokens]; }
    if (sig === 'allowance(address,address)') { assert.equal(to, TOKEN); assert.deepEqual(args, [ME, SEATS]); return [w.allowed]; }
    throw new Error(`unexpected read ${sig}`);
  };
  w.send = async (to, data) => {
    assert.ok(w.inLock, 'a call is sent from the leader\'s sending turn only');
    const d = hexOf(data);
    w.sent.push({ to, sel: d.slice(0, 10), data: d });
    if (d.startsWith(sel('approve(address,uint256)'))) { if (w.failApprove) throw new Error('reverted'); w.allowed = STAKE; return { transactionHash: '0xaa' }; }
    if (d === sel('join()')) { if (w.failJoin) throw new Error('reverted'); w.held++; w.tokens -= STAKE; w.allowed -= STAKE; return { transactionHash: '0xbb' }; }
    throw new Error('unexpected send');
  };
  w.withLock = async (fn) => { w.locked++; w.inLock = true; try { return await fn(); } finally { w.inLock = false; } };
  w.ethBalance = async () => w.eth;
  w.log = (o) => w.logs.push(o);
  return w;
}
const taker = (w, over = {}) => makeSeatTaker({ want: 1, me: ME, seats: SEATS, call: w.call, send: w.send, ethBalance: w.ethBalance, withLock: w.withLock, log: w.log, ...over });

// 1. off: LEADER_SEATS 0 reads and sends nothing
{
  const w = world();
  const t = taker(w, { want: 0 });
  assert.equal(await t.tick(), true);
  assert.equal(w.calls, 0); assert.equal(w.sent.length, 0);
}

// 2. a seat already held (taken before a restart, or some other way): done, nothing sent
{
  const w = world({ held: 1 });
  const t = taker(w);
  assert.equal(await t.tick(), true);
  assert.equal(w.sent.length, 0); assert.deepEqual(w.logs, [{ seatsHeld: 1, wanted: 1 }]);
  assert.equal(w.calls, 1); assert.equal(await t.tick(), true); assert.equal(w.calls, 1, 'once done it reads no more');
}

// 3. short of TAC: waits, says so once, sends nothing; then takes the seat when the TAC arrives
{
  const w = world({ tokens: STAKE - 1n });
  const t = taker(w);
  assert.equal(await t.tick(), false); assert.equal(await t.tick(), false);
  assert.equal(w.sent.length, 0);
  assert.equal(w.logs.filter((l) => l.seatWaiting).length, 1, 'it says it waits once');
  w.tokens = 11n * STAKE;
  assert.equal(await t.tick(), true);
  assert.deepEqual(w.sent.map((s) => s.sel), [sel('approve(address,uint256)'), sel('join()')]);
}

// 4. short of ETH (the wallet's floor and the gas): waits, sends nothing
{
  const floor = 5n * 10n ** 16n;
  const w = world({ eth: floor + SEAT_GAS_MARGIN_WEI - 1n });
  const t = taker(w, { minEth: floor });
  assert.equal(await t.tick(), false);
  assert.equal(w.sent.length, 0);
  w.eth = floor + SEAT_GAS_MARGIN_WEI;
  assert.equal(await t.tick(), true);
  assert.equal(w.sent.length, 2);
}

// 5. the usual: approve one seat's stake to the seats, then join(), both from the sending turn, and the seat is read back
{
  const w = world();
  const t = taker(w);
  assert.equal(await t.tick(), true);
  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[0].to, TOKEN);
  assert.equal(w.sent[0].data, sel('approve(address,uint256)') + SEATS.slice(2).padStart(64, '0') + STAKE.toString(16).padStart(64, '0'), 'it approves the seats for exactly one seat\'s stake');
  assert.equal(w.sent[1].to, SEATS); assert.equal(w.sent[1].data, sel('join()'));
  assert.equal(w.locked, 1);
  assert.ok(w.logs.some((l) => l.seatJoined) && w.logs.some((l) => l.seatsHeld === 1));
  assert.equal(await t.tick(), true); assert.equal(w.sent.length, 2, 'done: no second seat');
}

// 6. an allowance that already covers a seat: no approval
{
  const w = world({ allowed: STAKE });
  assert.equal(await taker(w).tick(), true);
  assert.deepEqual(w.sent.map((s) => s.sel), [sel('join()')]);
}

// 7. a failed approval: join() is not sent, the failure is thrown, and the next attempt starts over; a failed join() leaves the approval and no seat
{
  const w = world({ failApprove: true });
  const t = taker(w);
  await assert.rejects(() => t.tick(), /reverted/);
  assert.deepEqual(w.sent.map((s) => s.sel), [sel('approve(address,uint256)')]);
  w.failApprove = false; w.failJoin = true;
  await assert.rejects(() => t.tick(), /reverted/);
  assert.equal(w.held, 0); assert.equal(w.allowed, STAKE, 'the approval stands');
  w.failJoin = false;
  assert.equal(await t.tick(), true);
  assert.equal(w.held, 1);
  assert.deepEqual(w.sent.map((s) => s.sel), [sel('approve(address,uint256)'), sel('approve(address,uint256)'), sel('join()'), sel('join()')]);
}

// 8. two attempts at once send one seat (the second finds the first running)
{
  const w = world();
  const t = taker(w);
  const [a, b] = await Promise.all([t.tick(), t.tick()]);
  assert.equal(w.held, 1); assert.equal(w.sent.filter((s) => s.sel === sel('join()')).length, 1);
  assert.ok(a === true || b === true);
}

// 9. two seats wanted: one per attempt
{
  const w = world();
  const t = taker(w, { want: 2 });
  assert.equal(await t.tick(), false); assert.equal(w.held, 1);
  assert.equal(await t.tick(), true); assert.equal(w.held, 2);
  assert.equal(w.sent.filter((s) => s.sel === sel('join()')).length, 2);
}

// 10. a setting that is not a whole number of seats from 0 to 10 refuses to start
for (const bad of [1.5, -1, 11, NaN]) assert.throws(() => taker(world(), { want: bad }), /whole number/);

console.log('starfish leader seat: all passed');
