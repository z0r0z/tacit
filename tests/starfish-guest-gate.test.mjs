// The v2 leader's gate before proving (starfish-leader/guest-gate.mjs): a block stays under the contract's key cap, and one the guests refuse is
// narrowed (fewer spends, fewer queue entries) or held, never proven; an executor that gives no verdict holds nothing back.
//   node tests/starfish-guest-gate.test.mjs
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fitBlock, makeExec, blockKeys, MAX_KEYS } from '../starfish-leader/guest-gate.mjs';

// A node that builds what it is asked: `spends` waiting (best first, each with `keys`), queue entries from `done` on, each with its keys.
// `stops`: queue indices the native block program panics on.
function world({ spends = [], entries = [], done = 0, stops = [] } = {}) {
  const asks = [];
  const build = async (a) => {
    asks.push(a);
    const read = entries.slice(a.skip, a.take);
    for (let k = 0; k < read.length; k++) if (stops.includes(done + a.skip + k)) throw new Error(`/build: the queue's entry ${done + a.skip + k} stops the block program (a panic): no block that reads it can be proven`);
    const own = spends.filter((s) => !(a.exclude || []).includes(s.id)).slice(0, a.max);
    if (!own.length && !a.take) throw new Error('/build: an empty block');
    const keys = own.reduce((n, s) => n + s.keys, 0) + read.reduce((n, e) => n + e.keys, 0);
    return { includes: own.map((s) => s.id), read: read.map((e) => e.id), lists: { nullifiers: Array(keys).fill('0x') } };
  };
  return { build, asks };
}
const refuses = (...bad) => {
  const seen = [];
  const exec = async (b) => { seen.push(b); return [...b.includes, ...b.read].some((id) => bad.includes(id)) ? { verdict: 'refused', leg: 'ziren', why: 'panic' } : { verdict: 'ok' }; };
  return { exec, seen };
};
const sp = (n, keys = 1) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, keys }));
const en = (n, keys = 1) => Array.from({ length: n }, (_, i) => ({ id: `q${i}`, keys }));
async function fit({ spends, entries = [], done = 0, stops, bad = [], take = entries.length, skip = 0, overdue = 0, late = false, exec, softKeys = null }) {
  const w = world({ spends, entries, done, stops });
  const ask = { take, skip, max: 45 };
  const built = await w.build(ask);
  const r = refuses(...bad);
  return { ...(await fitBlock({ built, ask, done, skip, overdue, late, build: w.build, softKeys, exec: exec || r.exec })), asks: w.asks, seen: r.seen };
}
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };

await test('a block that passes is proven as built, after one execution', async () => {
  const r = await fit({ spends: sp(3), entries: en(2) });
  assert.deepEqual(r.built.includes, ['s0', 's1', 's2']);
  assert.equal(r.ask.take, 2);
  assert.equal(r.seen.length, 1);
  assert.equal(r.asks.length, 1);
});

await test('23 two-note spends publish 46 keys: cut to what land takes', async () => {
  const r = await fit({ spends: sp(23, 2) });
  assert.equal(r.built.lists.nullifiers.length, 44);
  assert.equal(r.built.includes.length, 22);
});

await test('45 three-key spends are cut to 15', async () => {
  const r = await fit({ spends: sp(45, 3) });
  assert.equal(r.built.lists.nullifiers.length, 45);
  assert.equal(r.ask.max, 15);
});

await test('the key cap counts the queue entries read, and they are never what is cut', async () => {
  const r = await fit({ spends: sp(45), entries: en(4, 3), overdue: 4 });
  assert.equal(r.ask.take, 4);
  assert.deepEqual(r.built.read, ['q0', 'q1', 'q2', 'q3']);
  assert.equal(r.built.lists.nullifiers.length, MAX_KEYS);
});

await test('the key cap holds with no executor configured', async () => {
  const exec = makeExec({ commands: ['', ''], dir: '/nonexistent', timeoutMs: 1, env: {} });
  const r = await fit({ spends: sp(30, 2), exec });
  assert.ok(r.built.lists.nullifiers.length <= MAX_KEYS);
});

await test('nothing executed is over the key cap', async () => {
  const r = await fit({ spends: sp(40, 2) });
  assert.ok(r.seen.every((b) => b.lists.nullifiers.length <= MAX_KEYS));
});

await test('a refused entry that need not be read yet is left for later', async () => {
  const r = await fit({ spends: sp(2), entries: en(4), bad: ['q2'], overdue: 2 });
  assert.equal(r.ask.take, 2);
  assert.deepEqual(r.built.read, ['q0', 'q1']);
  assert.deepEqual(r.built.includes, ['s0', 's1']);
});

await test('a refused entry that must be read holds the leader, naming it', async () => {
  const r = await fit({ spends: sp(2), entries: en(4), done: 10, bad: ['q1'], overdue: 3 });
  assert.equal(r.blocked.entry, 11);
  assert.equal(r.built, undefined);
});

await test('the head entry refused and due: held, whatever spends wait', async () => {
  const r = await fit({ spends: sp(5), entries: en(1), done: 7, bad: ['q0'], overdue: 1 });
  assert.equal(r.blocked.entry, 7);
});

await test('the head entry refused and not due: the spends go without it', async () => {
  const r = await fit({ spends: sp(5), entries: en(1), bad: ['q0'] });
  assert.equal(r.ask.take, 0);
  assert.equal(r.built.includes.length, 5);
});

await test('the head entry refused, not due, and nothing else waits: held', async () => {
  const r = await fit({ spends: [], entries: en(1), bad: ['q0'] });
  assert.equal(r.blocked.entry, 0);
});

await test('a backlogged queue is not answered with a block that reads nothing', async () => {
  const r = await fit({ spends: sp(5), entries: en(1), bad: ['q0'], late: true });
  assert.equal(r.blocked.entry, 0);
});

await test('a pass-over block reads none of the entries it passes over', async () => {
  const r = await fit({ entries: en(3), bad: ['q0', 'q1'], skip: 2, overdue: 0, spends: [] });
  assert.equal(r.ask.take, 3);
  assert.deepEqual(r.built.read, ['q2']);
});

await test('after a pass-over, a refused entry that need not be read is left out', async () => {
  const r = await fit({ entries: en(3), bad: ['q2'], skip: 2, overdue: 0, spends: [] });
  assert.equal(r.ask.take, 2);
  assert.equal(r.ask.skip, 2);
});

await test('after a pass-over, a refused entry that will be due holds the leader, so it can be swept with the rest', async () => {
  const r = await fit({ entries: en(3), done: 100, bad: ['q2'], skip: 2, overdue: 1, spends: [] });
  assert.equal(r.blocked.entry, 102);
});

await test('a pass-over block refused on its own is held and says so', async () => {
  const exec = async () => ({ verdict: 'refused', leg: 'sp1', why: 'trap' });
  const r = await fit({ entries: en(3), skip: 2, spends: [], exec });
  assert.equal(r.blocked.entry, null);
  assert.match(r.blocked.why, /passes the entries over/);
});

await test('one bad own spend: the spends before it go', async () => {
  const r = await fit({ spends: sp(8), bad: ['s5'] });
  assert.deepEqual(r.built.includes, ['s0', 's1', 's2', 's3', 's4']);
});

await test('the best own spend is the bad one: it is excluded and the rest go', async () => {
  const r = await fit({ spends: sp(4), bad: ['s0'] });
  assert.deepEqual(r.ask.exclude, ['s0']);
  assert.deepEqual(r.built.includes, ['s1', 's2', 's3']);
});

await test('every waiting spend refused: held', async () => {
  const r = await fit({ spends: sp(2), bad: ['s0', 's1'] });
  assert.equal(r.blocked.entry, null);
});

await test('a block too heavy for the guests only as a whole is made lighter', async () => {
  const exec = async (b) => (b.includes.length + b.read.length > 6 ? { verdict: 'refused', leg: 'ziren', why: 'out of memory' } : { verdict: 'ok' });
  const r = await fit({ spends: sp(20), entries: en(4), overdue: 4, exec });
  assert.equal(r.ask.take, 4);
  assert.equal(r.built.includes.length, 2);
});

await test('a native stop while narrowing is a refusal', async () => {
  const w = world({ spends: sp(2), entries: en(3), stops: [1] });
  const ask = { take: 3, skip: 0, max: 45 };
  let first = true;
  const built = { includes: ['s0', 's1'], read: [], lists: { nullifiers: [] } };
  const exec = async () => { if (first) { first = false; return { verdict: 'refused', leg: 'sp1', why: 'trap' }; } return { verdict: 'ok' }; };
  const r = await fitBlock({ built, ask, done: 0, skip: 0, overdue: 1, build: w.build, exec });
  assert.equal(r.ask.take, 1);
});

await test('any other build error is thrown, never read as a refusal', async () => {
  const ask = { take: 1, skip: 0, max: 45 };
  const built = { includes: ['s0'], lists: { nullifiers: [] } };
  const build = async () => { throw new Error('fetch failed'); };
  await assert.rejects(fitBlock({ built, ask, done: 0, skip: 0, overdue: 1, build, exec: async () => ({ verdict: 'refused', why: 'x' }) }), /fetch failed/);
});

// ──────────────────── BLOCK_KEYS ────────────────────

await test('BLOCK_KEYS unset is no cap but the contract\'s', async () => {
  assert.equal(blockKeys(undefined), null);
  assert.equal(blockKeys(''), null);
  const r = await fit({ spends: sp(45) });
  assert.equal(r.built.lists.nullifiers.length, 45);
  assert.equal(r.asks.length, 1);
});

await test('BLOCK_KEYS is a whole number from 3 to 45', async () => {
  assert.equal(blockKeys('6'), 6);
  for (const v of ['2', '46', '6.5', 'six', '0']) assert.throws(() => blockKeys(v), /BLOCK_KEYS/, v);
});

await test('own spends are trimmed to BLOCK_KEYS', async () => {
  for (const keys of [1, 2, 3]) {
    const r = await fit({ spends: sp(20, keys), softKeys: 6 });
    assert.ok(r.built.lists.nullifiers.length <= 6 && r.built.includes.length >= 1);
    assert.ok(r.seen.every((b) => b.lists.nullifiers.length <= 6));
  }
});

await test('BLOCK_KEYS never leaves out an obligated entry: 4 overdue of 3 keys are read, without spends', async () => {
  const r = await fit({ spends: sp(10), entries: en(4, 3), overdue: 4, softKeys: 6 });
  assert.equal(r.ask.take, 4);
  assert.deepEqual(r.built.read, ['q0', 'q1', 'q2', 'q3']);
  assert.deepEqual(r.built.includes, []);
  assert.equal(r.built.lists.nullifiers.length, 12);
});

await test('BLOCK_KEYS below what one obligated entry set takes still reads it, at every cap', async () => {
  for (let cap = 3; cap <= 16; cap++) for (let due = 1; due <= 4; due++) {
    const r = await fit({ spends: sp(20, 2), entries: en(4, 3), overdue: due, softKeys: cap });
    assert.ok(r.ask.take >= due, `cap ${cap}, ${due} due`);
    assert.ok(r.built.lists.nullifiers.length <= Math.max(cap, 3 * due), `cap ${cap}, ${due} due: ${r.built.lists.nullifiers.length}`);
  }
});

await test('entries that need not be read yet wait when they are over BLOCK_KEYS', async () => {
  const r = await fit({ spends: [], entries: en(4, 3), overdue: 1, softKeys: 6 });
  assert.equal(r.ask.take, 2);
  assert.deepEqual(r.built.read, ['q0', 'q1']);
});

await test('BLOCK_KEYS keeps the entry a backlogged landing must reach', async () => {
  const r = await fit({ spends: sp(5), entries: en(2, 3), late: true, softKeys: 3 });
  assert.equal(r.ask.take, 1);
});

await test('BLOCK_KEYS keeps a pass-over\'s entries', async () => {
  const r = await fit({ spends: [], entries: en(5, 3), skip: 2, softKeys: 3 });
  assert.equal(r.ask.skip, 2);
  assert.equal(r.ask.take, 3);
});

await test('under BLOCK_KEYS a refused obligated entry still holds the leader, naming it', async () => {
  const r = await fit({ spends: sp(8), entries: en(4, 3), done: 10, bad: ['q3'], overdue: 4, softKeys: 6 });
  assert.equal(r.blocked.entry, 13);
});

await test('spends over BLOCK_KEYS wait for later blocks: none is excluded or dropped, and all are taken in order', async () => {
  let waiting = [1, 3, 2, 2, 1, 1, 3, 1, 2].map((keys, i) => ({ id: `s${i}`, keys }));
  const all = waiting.map((s) => s.id), taken = [];
  let blocks = 0;
  while (waiting.length) {
    assert.ok(++blocks < 20);
    const r = await fit({ spends: waiting, softKeys: 6 });
    assert.ok(r.built.lists.nullifiers.length <= 6);
    assert.ok(r.asks.every((a) => !a.exclude), 'a spend was excluded');
    assert.deepEqual(r.built.includes, waiting.slice(0, r.built.includes.length).map((s) => s.id));
    taken.push(...r.built.includes);
    waiting = waiting.filter((s) => !r.built.includes.includes(s.id));
  }
  assert.deepEqual(taken, all);
  assert.ok(blocks > 1);
});

await test('BLOCK_KEYS counts nullifier keys, not spends', async () => {
  for (const [keys, spends] of [[1, 6], [2, 3], [3, 2]]) {
    const r = await fit({ spends: sp(20, keys), softKeys: 6 });
    assert.equal(r.built.includes.length, spends, `${keys}-key spends`);
    assert.equal(r.built.lists.nullifiers.length, 6);
  }
});

await test('keys of entries read count toward BLOCK_KEYS: spends get what is left', async () => {
  const r = await fit({ spends: sp(20), entries: en(1, 3), overdue: 1, softKeys: 6 });
  assert.equal(r.ask.take, 1);
  assert.equal(r.built.includes.length, 3);
});

// ──────────────────── the executors' answers ────────────────────

const dir = mkdtempSync(join(tmpdir(), 'guest-gate-'));
const pv = '0xaabb';
const built = { input: '0x0102', publicValues: pv };
const run = (z, s, o = {}) => makeExec({ commands: [z, s], dir, timeoutMs: o.ms || 5000, env: { PATH: process.env.PATH }, active: o.active })(built);
const ok = 'printf "%s\\n" {publicValues} > {out}';
try {
  await test('both guests commit the block\'s words', async () => assert.equal((await run(ok, ok)).verdict, 'ok'));
  await test('exit 42 is a refusal, of either leg', async () => {
    assert.deepEqual(await run('exit 42', ok), { verdict: 'refused', leg: 'ziren', why: 'the guest refused the input' });
    assert.equal((await run(ok, 'exit 42')).leg, 'sp1');
  });
  await test('other words than the block\'s are a refusal', async () => assert.equal((await run(ok, 'echo 0xcc > {out}')).verdict, 'refused'));
  await test('a refusal outranks the other leg giving no verdict', async () => assert.equal((await run('exit 255', 'exit 42')).verdict, 'refused'));
  await test('a dead connection, a crash, a timeout and an empty answer are no verdict', async () => {
    for (const c of ['exit 255', 'exit 1', 'kill -9 $$', 'true', 'echo nope > {out}']) assert.equal((await run(c, ok)).verdict, 'unknown', c);
    assert.equal((await run('sleep 5', ok, { ms: 200 })).verdict, 'unknown');
  });
  await test('an earlier answer on disk is not read as this block\'s', async () => {
    assert.equal((await run(ok, ok)).verdict, 'ok');
    assert.equal((await run('true', 'true')).verdict, 'unknown');
  });
  await test('a dropped leg is not executed', async () => assert.equal((await run('exit 42', ok, { active: [false, true] })).verdict, 'ok'));
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(`${n} tests passed`);
