// The temporary storage meter (server/kv-stats.mjs): counts by what asked and the key's shape, never a value, logs a summary, and is the plain driver when off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeKvStats, kvStatsFromEnv, shapeOfKey, shapeOfPath } from '../server/kv-stats.mjs';
import { createMemDriver } from '../server/driver-mem.mjs';
import { createKVNamespace } from '../server/kv-store.mjs';

test('off unless KV_STATS=1', () => {
  assert.equal(kvStatsFromEnv({}), null);
  assert.equal(kvStatsFromEnv({ KV_STATS: '0' }), null);
  assert.ok(kvStatsFromEnv({ KV_STATS: '1' }));
});

test('keys and paths are cut to their shape: addresses, hashes, ids, numbers and IPs become #', () => {
  assert.equal(shapeOfKey('cps:rl:pool-lease:45.1.2.3'), 'cps:rl:pool-lease:#');
  assert.equal(shapeOfKey(`pp:job:${'ab'.repeat(16)}`), 'pp:job:#');
  assert.equal(shapeOfKey('pp:chk:29659000'), 'pp:chk:#');
  assert.equal(shapeOfKey('cpix:v1:0x' + '11'.repeat(20) + ':state'), 'cpix:v1:#:state');
  assert.equal(shapeOfKey('meta:last_scanned:mainnet'), 'meta:last_scanned:mainnet');
  assert.equal(shapeOfPath('/assets/' + 'f0'.repeat(32) + '/bid-intents?network=mainnet&secret=1'), '/assets/#/bid-intents');
  assert.equal(shapeOfPath('/prover/pool/credits?day=20800'), '/prover/pool/credits');
});

test('reads, writes, lists and locks are counted under what asked, through the real KV shim', async () => {
  const stats = makeKvStats({ log() {} });
  const kv = createKVNamespace(stats.wrap(createMemDriver()), 'REGISTRY_KV');
  await stats.run('GET /a', async () => { await kv.put('k:1234567', 'v'); await kv.get('k:1234567'); await kv.get('k:2'); await kv.list({ prefix: 'k:' }); await kv.delete('k:2'); });
  await stats.run('cron', async () => { await kv.get('meta:x'); await kv.withJsonLock('lk:1', {}, (c) => ({ ...c, a: 1 })); });
  const by = (ctx, op) => stats.snapshot().filter((e) => e.ctx === ctx && e.op === op).reduce((n, e) => n + e.n, 0);
  assert.equal(by('GET /a', 'put'), 1);
  assert.equal(by('GET /a', 'get'), 2);
  assert.equal(by('GET /a', 'list'), 1);
  assert.equal(by('GET /a', 'delete'), 1);
  assert.equal(by('cron', 'get'), 1);
  assert.equal(by('cron', 'lock'), 1);
  assert.ok(stats.snapshot().some((e) => e.key === 'REGISTRY_KV:k:#'), 'the number in the key is masked');
  const list = stats.snapshot().find((e) => e.op === 'list');
  assert.equal(list.rows, 1, 'a list counts the rows it returned');
});

test('the label follows work that outlives the call (a waitUntil), and a call with none is "(none)"', async () => {
  const stats = makeKvStats({ log() {} });
  const kv = createKVNamespace(stats.wrap(createMemDriver()), 'REGISTRY_KV');
  let later;
  stats.run('GET /slow', () => { later = new Promise((r) => setTimeout(r, 5)).then(() => kv.get('late:key')); });
  await kv.get('free:key');
  await later;
  assert.equal(stats.snapshot().find((e) => e.key.endsWith('late:key')).ctx, 'GET /slow');
  assert.equal(stats.snapshot().find((e) => e.key.endsWith('free:key')).ctx, '(none)');
});

test('a value is never counted or logged, and the summary line carries totals, contexts and the busiest shapes', async () => {
  const lines = [], stats = makeKvStats({ log: (m) => lines.push(m), top: 2 });
  const kv = createKVNamespace(stats.wrap(createMemDriver()), 'REGISTRY_KV');
  await stats.run('GET /x', async () => { await kv.put('s:a', 'TOP-SECRET-VALUE'); for (let i = 0; i < 5; i++) await kv.get('s:a'); await kv.get('s:b'); });
  stats.flush();
  const text = lines.join('\n');
  assert.ok(!text.includes('TOP-SECRET-VALUE'));
  assert.match(lines[0], /^\[kvstats\] \d+s calls: reads=6 .* writes=1 /);
  assert.match(text, /ctx=GET \/x calls=7/);
  assert.match(text, /ctx=GET \/x op=get key=REGISTRY_KV:s:a n=5/);
  assert.equal(lines.filter((l) => / op=/.test(l)).length, 2, 'only the busiest two');
  assert.equal(stats.snapshot().length, 0, 'the counts start again');
});

test('the number of shapes is bounded', async () => {
  const stats = makeKvStats({ log() {} });
  const d = stats.wrap(createMemDriver());
  for (let i = 0; i < 4100; i++) await stats.run('r', () => d.get('NS', `word${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + ((i / 26 | 0) % 26))}${String.fromCharCode(97 + ((i / 676 | 0) % 26))}:x`));
  assert.ok(stats.snapshot().length <= 4001);
  assert.ok(stats.snapshot().some((e) => e.key === '(other)'));
});

test('the wrapped driver behaves as the driver: values, lists and expiry are unchanged', async () => {
  const stats = makeKvStats({ log() {} }), raw = createMemDriver(), wrapped = stats.wrap(raw);
  const kv = createKVNamespace(wrapped, 'REGISTRY_KV');
  await kv.put('a', '1'); await kv.put('b', '2');
  assert.equal(await kv.get('a'), '1');
  assert.deepEqual((await kv.list({ prefix: '' })).keys.map((k) => k.name).sort(), ['a', 'b']);
  assert.equal(await createKVNamespace(raw, 'REGISTRY_KV').get('b'), '2', 'the same storage underneath');
  assert.equal(typeof wrapped.sweepExpired, 'function');
});
