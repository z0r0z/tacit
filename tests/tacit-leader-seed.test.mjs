// The seed keeper gets ready as an epoch ends and sends `turn()` once, on the new epoch's first block seen, within its window.
//   node tests/tacit-leader-seed.test.mjs
import assert from 'node:assert';
import { makeSeedKeeper, seedPhase } from '../tacit-leader/seed.mjs';

const LEN = 800, SEED = 4;

assert.equal(seedPhase(26552000, LEN, SEED), 'send', "the epoch's block 0");
assert.equal(seedPhase(26552003, LEN, SEED), 'send', 'its block 3: a call is mined in block 4 at the latest');
assert.equal(seedPhase(26552004, LEN, SEED), 'idle', 'its block 4: too late');
assert.equal(seedPhase(26552794, LEN, SEED), 'idle');
assert.equal(seedPhase(26552795, LEN, SEED), 'near', 'five blocks before the next epoch');
assert.equal(seedPhase(26552799, LEN, SEED), 'near');

// a chain whose head moves one block per wait; the contract keeps the seed for a call mined in the epoch's blocks 1 to SEED
function chain({ head, seats = true, lockFor = 0, keptBy = null }) {
  const c = { head, sent: [], logs: [], seeds: new Map(keptBy == null ? [] : [[keptBy, 7n]]), locked: 0 };
  let lock = Promise.resolve();
  c.k = makeSeedKeeper({
    blockNumber: async () => c.head,
    terms: async () => ({ len: LEN, seedBlocks: SEED }),
    hasSeats: async () => seats,
    seedOf: async (e) => c.seeds.get(e) ?? 0n,
    withLock: (fn) => {
      const r = lock.then(async () => { for (let i = 0; i < lockFor; i++) c.head++; c.locked++; return fn(); });
      lock = r.catch(() => {});
      return r;
    },
    sendTurn: async () => {
      const mined = ++c.head;
      c.sent.push(mined);
      const e = Math.floor(mined / LEN), at = mined % LEN;
      if (at >= 1 && at <= SEED && !c.seeds.has(e)) c.seeds.set(e, 1n);
      return { transactionHash: '0x' + mined.toString(16), blockNumber: mined };
    },
    log: (o) => c.logs.push(o),
    sleep: async () => { c.head++; },
  });
  return c;
}

// mid-epoch: nothing to do
{ const c = chain({ head: 26552400 }); await c.k.keep(); assert.deepEqual(c.sent, []); assert.equal(c.locked, 0); }

// near the end: ready, then one call on the new epoch's first block
{
  const c = chain({ head: 26552796 });
  await c.k.keep();
  assert.deepEqual(c.sent, [26552801], 'sent once, mined in block 1 of the new epoch');
  assert.ok(c.seeds.get(33191), 'the seed is kept');
  assert.ok(c.logs.some((l) => l.seedKept === 33191));
  assert.ok(c.logs.some((l) => l.seedKept === 33191 && Number.isInteger(l.sent) && Math.floor(l.sent / 800) === 33191), 'it says the block it went out at');
  await c.k.keep();
  assert.equal(c.sent.length, 1, 'not again for the same epoch');
}

// ticks that overlap send one call
{
  const c = chain({ head: 26552797 });
  await Promise.all([c.k.keep(), c.k.keep(), c.k.keep()]);
  assert.equal(c.sent.length, 1);
}

// already inside the window (a restart, a late tick): sent at once
{ const c = chain({ head: 26552002 }); await c.k.keep(); assert.deepEqual(c.sent, [26552003]); assert.ok(c.seeds.get(33190)); }

// no seats: nothing
{ const c = chain({ head: 26552797, seats: false }); await c.k.keep(); assert.deepEqual(c.sent, []); assert.equal(c.locked, 0); }

// kept already (a landing calls turn too): nothing sent
{ const c = chain({ head: 26552001, keptBy: 33190 }); await c.k.keep(); assert.deepEqual(c.sent, []); }

// the leader's sends held the turn past the window: nothing sent, said so
{
  const c = chain({ head: 26552001, lockFor: 6 });
  await c.k.keep();
  assert.deepEqual(c.sent, []);
  assert.ok(c.logs.some((l) => l.seedWindowPassed === 33190));
}

// a landing in flight as the epoch nears is waited for, and the call still goes out in time
{ const c = chain({ head: 26552795, lockFor: 2 }); await c.k.keep(); assert.equal(c.sent.length, 1); assert.ok(c.seeds.get(33191)); }

console.log('tacit-leader seed: ok');
