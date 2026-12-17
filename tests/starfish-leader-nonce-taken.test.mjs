// A payout whose nonce the V1 leader took must not hold the V2 leader's sending lock: the call can never be mined, and a wait for it
// that runs its bump loop holds every settlement queued behind the lock for minutes. With `giveUpWhenNonceTaken` it throws `nonceTaken` within seconds,
// the lock is released at once, and the exit ledger tries the payout again soon at the next nonce (a failure that is not counted).
//   node tests/starfish-leader-nonce-taken.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { send } from '../tacit-leader/rpc.mjs';
import { makeExitLedger, payExits } from '../tacit-leader/exits.mjs';

const src = readFileSync(fileURLToPath(new URL('../starfish-leader/leader.mjs', import.meta.url)), 'utf8');
// every call of the leader that waits for a receipt under its sending lock gives up when its nonce is taken
const under = src.split('\n').filter((l) => /withTxLock\(\(\) => sendTx\(/.test(l) && !/wait: false/.test(l));
assert.ok(under.length >= 2, 'the payout and generic waiting sends are found');
for (const l of under) assert.match(l, /giveUpWhenNonceTaken: true/, `a send under the lock that cannot be given up: ${l.trim().slice(0, 90)}`);
const sendJournaledLine = src.split('\n').find((l) => l.startsWith('const sendJournaled'));
assert.match(sendJournaledLine, /giveUpWhenNonceTaken: true/);

// the lock as the leader has it, and a V1 transaction that takes the nonce right after the V2 landing's
let txLock = Promise.resolve();
const withTxLock = (fn) => { const r = txLock.then(fn); txLock = r.catch(() => {}); return r; };
const key = `0x${'11'.repeat(32)}`, to = `0x${'22'.repeat(20)}`;
let counts = 0;
const rpc = { urls: ['u'], call: async (m) => {
  if (m === 'eth_getTransactionCount') return ++counts === 1 ? '0x4603' : '0x4604';   // 4603 is free when signed, taken by the time it is looked at again
  if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
  if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
  if (m === 'eth_sendRawTransaction') return '0xhash';
  if (m === 'eth_getTransactionReceipt') return null;
  throw new Error(`unexpected ${m}`);
} };
const t0 = Date.now();
let laterRanAt = null;
const payout = withTxLock(() => send(rpc, key, to, new Uint8Array([1]), { chainId: 1, gas: 120_000, giveUpWhenNonceTaken: true, keepPolling: true, onStall: () => {} }));
const later = withTxLock(async () => { laterRanAt = Date.now() - t0; return 'settlement'; });
await assert.rejects(payout, (e) => e.nonceTaken === true && !e.timedOut);
assert.equal(await later, 'settlement', 'the next send in the lock ran');
assert.ok(laterRanAt < 20_000, `released within seconds (${laterRanAt} ms), not after the bump loop`);

// the ledger: such a failure is tried again after seconds, not the 30 s a failure rests, and counts no failure
{
  const ledger = makeExitLedger();
  ledger.owe(['0xa'], { now: 0, fresh: false });
  const log = [];
  let calls = 0;
  await payExits({ ledger, owed: async () => 5n, pay: async () => { calls++; throw Object.assign(new Error('nonce 4603 of 0x.. was taken by another transaction'), { nonceTaken: true }); }, now: () => 1_000, log: (o) => log.push(o) });
  assert.equal(calls, 1);
  assert.ok(log.some((o) => o.payOutFailed === '0xa' && o.nonceTaken === true && o.tries === 0));
  assert.deepEqual(ledger.due(1_000 + 4_000), [], 'not before 5 s');
  assert.deepEqual(ledger.due(1_000 + 5_000), ['0xa'], 'due again after 5 s');
  // an ordinary failure still rests 30 s
  ledger.owe(['0xb'], { now: 0, fresh: false });
  await payExits({ ledger, owed: async () => 5n, pay: async () => { throw new Error('reverted'); }, now: () => 1_000 });
  assert.ok(!ledger.due(1_000 + 29_000).includes('0xb') && ledger.due(1_000 + 30_000).includes('0xb'));
  // taken over and over (20 in a row) counts as a failure after all
  for (let i = 0; i < 20; i++) ledger.taken('0xa', 10_000 + i);
  const r = ledger.taken('0xa', 20_000);
  assert.equal(r.tries, 1, 'the 21st in a row counts as a failure');
  // the payout that does get through is let go as before
  await payExits({ ledger, owed: async () => 5n, pay: async () => '0xtx', now: () => 1_000_000, log: () => {} });
  assert.equal(ledger.has('0xa'), false);
}
// Unlike a taken nonce, a blocked lock must never use the failure budget.
for (const flag of ['transactionPending', 'transactionJournal']) {
  const ledger = makeExitLedger();
  ledger.owe(['0xc'], { now: 0 });
  let t = 0, deferred = 0, paid = 0;
  const opts = { ledger, owed: async () => 5n, now: () => t, log: e => { if (e.payOutDeferred) deferred++; } };
  for (let i = 0; i < 300; i++) {
    await payExits({ ...opts, pay: async () => { throw Object.assign(new Error('blocked'), { [flag]: true }); } });
    assert.deepEqual(ledger.due(t + 29_999), []);
    t += 30_000;
    assert.deepEqual(ledger.due(t), ['0xc']);
  }
  assert.equal(deferred, 300);
  await payExits({ ...opts, pay: async () => { paid++; return '0xtx'; } });
  assert.equal(paid, 1);
  assert.equal(ledger.size(), 0);
}
console.log('starfish leader nonce taken: ok');
