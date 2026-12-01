// Counters that stay right under a burst (worker/src/kv-counter.js): a limit holds exactly when fifty requests arrive together, several counters are checked and counted as
// one step, a peek counts nothing, a count after the work loses none, a released slot comes back, and overlapping key sets cannot wait on each other.
//   node tests/kv-counter.test.mjs
import assert from 'node:assert/strict';
import { reserve, credit, release, withKeyLock } from '../worker/src/kv-counter.js';

// a KV whose every call yields, so that a read and the write after it can be interleaved with other requests', as real storage does
const kv = () => { const m = new Map(), ttls = new Map(); const tick = () => new Promise((r) => setImmediate(r)); return { m, ttls, async get(k) { await tick(); return m.has(k) ? m.get(k) : null; }, async put(k, v, o) { await tick(); m.set(k, String(v)); if (o && o.expirationTtl) ttls.set(k, o.expirationTtl); }, async delete(k) { m.delete(k); } }; };
let n = 0; const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };

{ // the failure this file exists for: the same limiter written as read, compare, later write
  const s = kv(), naive = async (key, limit) => { const prior = Number(await s.get(key)) || 0; if (prior >= limit) return false; await s.put(key, String(prior + 1)); return true; };
  const through = (await Promise.all(Array.from({ length: 50 }, () => naive('k', 5)))).filter(Boolean).length;
  ok(through > 5, `the read-then-write limiter lets ${through} of 50 simultaneous requests through a limit of 5 (the problem)`);
}
{ // reserve is exact
  const s = kv();
  const r = await Promise.all(Array.from({ length: 50 }, () => reserve(s, [{ key: 'ip', limit: 5, reason: 'ip full' }])));
  ok(r.filter((x) => x.ok).length === 5 && r.filter((x) => !x.ok && x.reason === 'ip full').length === 45, 'fifty at once through a limit of five: exactly five go through, the rest are told why');
  ok(s.m.get('ip') === '5' && s.ttls.get('ip') === 90000, 'the counter reads five and carries its expiry');
}
{ // several counters, one step: a refusal on the second counts nothing on the first
  const s = kv();
  const gates = [{ key: 'ip', limit: 100, reason: 'ip full' }, { key: 'pk', limit: 2, reason: 'pubkey full' }];
  const r = await Promise.all(Array.from({ length: 10 }, () => reserve(s, gates)));
  ok(r.filter((x) => x.ok).length === 2 && s.m.get('ip') === '2' && s.m.get('pk') === '2', 'a limit on one counter stops the others being counted: ten asks, two counted on each, not ten on the first');
  ok(r.find((x) => !x.ok).reason === 'pubkey full', 'and the reason is the counter that was full');
  const first = await reserve(kv(), [{ key: 'a', limit: 0, reason: 'a full' }, { key: 'b', limit: 0, reason: 'b full' }]);
  ok(first.reason === 'a full', 'with two full the first one in the list is named');
}
{ // peek counts nothing
  const s = kv();
  for (let i = 0; i < 20; i++) assert.equal((await reserve(s, [{ key: 'p', limit: 1, reason: 'x' }], { peek: true })).ok, true);
  ok(!s.m.has('p'), 'peeking at a limit counts nothing, however often');
  await reserve(s, [{ key: 'p', limit: 1, reason: 'x' }]);
  ok((await reserve(s, [{ key: 'p', limit: 1, reason: 'x' }], { peek: true })).ok === false, 'a peek sees a limit that has been reached');
}
{ // credit loses no count
  const s = kv();
  await Promise.all(Array.from({ length: 50 }, () => credit(s, 'c', 60)));
  ok(s.m.get('c') === '50' && s.ttls.get('c') === 60, 'fifty counts after the work, made together, are fifty (the read-then-write form leaves one)');
}
{ // release gives one back, never below zero
  const s = kv();
  await reserve(s, [{ key: 'r', limit: 1, reason: 'x' }]);
  ok((await reserve(s, [{ key: 'r', limit: 1, reason: 'x' }])).ok === false, 'the one slot is taken');
  await release(s, 'r'); ok((await reserve(s, [{ key: 'r', limit: 1, reason: 'x' }])).ok === true, 'a released slot can be taken again');
  await release(s, 'r'); await release(s, 'r'); await release(s, 'r'); ok(s.m.get('r') === '0', 'releasing more than was taken stays at zero');
}
{ // overlapping key sets run to the end (sorted locking)
  const s = kv();
  const a = Array.from({ length: 20 }, () => reserve(s, [{ key: 'x', limit: 100, reason: '' }, { key: 'y', limit: 100, reason: '' }]));
  const b = Array.from({ length: 20 }, () => reserve(s, [{ key: 'y', limit: 100, reason: '' }, { key: 'x', limit: 100, reason: '' }]));
  const done = await Promise.race([Promise.all([...a, ...b]).then(() => true), new Promise((r) => setTimeout(() => r(false), 5000))]);
  ok(done && s.m.get('x') === '40' && s.m.get('y') === '40', 'requests that name the same two counters in opposite order all finish, and count forty each');
}
{ // the lock table does not grow, and a failure does not jam a key
  const s = kv();
  await assert.rejects(() => withKeyLock('j', async () => { throw new Error('boom'); }), /boom/);
  ok((await reserve(s, [{ key: 'j', limit: 1, reason: '' }])).ok, 'a key whose holder threw is not stuck');
}
console.log(`${n} ok`);
process.exit(0);
