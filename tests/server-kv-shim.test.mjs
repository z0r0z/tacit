// Conformance suite for the Node KV shim (server/kv-store.mjs) against the
// Cloudflare KV contract the worker depends on: get text/json/arrayBuffer,
// getWithMetadata, put with expirationTtl, byte-lex list ordering, prefix
// isolation, and cursor pagination. Runs against the mem driver always and
// the Postgres driver when TEST_DATABASE_URL is set, so both backends stay
// pinned to the same semantics.
//
// Run: `node tests/server-kv-shim.test.mjs`

import { createKVNamespace, ttlExpiry, TTL_STEP_MAX_MS } from '../server/kv-store.mjs';
import { createMemDriver } from '../server/driver-mem.mjs';

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.error(`FAIL  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ttlExpiry: never before the TTL, at most a tenth (and at most 5 minutes) after it.
{
  const t0 = 1_765_000_123_456;
  const cases = [[1, 0.1], [60, 6], [120, 12], [3600, 300], [86400, 300], [604800, 300]];
  let good = true;
  for (const [ttl, stepS] of cases) {
    for (const dt of [0, 1, 999, 4321, 59_999, 123_457]) {
      const now = t0 + dt, at = ttlExpiry(ttl, now), want = now + ttl * 1000;
      if (!(at >= want && at - want < stepS * 1000 && at % (stepS * 1000) === 0)) { good = false; console.error('ttlExpiry', ttl, dt, at, want); }
    }
  }
  ok('ttlExpiry rounds up within a tenth of the TTL, 5 minutes at most', good);
  ok('ttlExpiry: two writes in one step agree', ttlExpiry(3600, t0) === ttlExpiry(3600, t0 + 1000));
}

async function runSuite(label, driver) {
  console.log(`\n[${label}]`);
  const kv = createKVNamespace(driver, 'REGISTRY_KV');
  const other = createKVNamespace(driver, 'UPLOAD_KV');

  // text + missing
  await kv.put('t:plain', 'hello');
  ok('text roundtrip', (await kv.get('t:plain')) === 'hello');
  ok('missing key is null', (await kv.get('t:absent')) === null);

  // json (the worker's dominant form: .get(key, 'json'))
  await kv.put('t:json', JSON.stringify({ a: 1, b: [2, 3] }));
  const j = await kv.get('t:json', 'json');
  ok('json type parses', j && j.a === 1 && j.b[1] === 3);

  // arrayBuffer with binary bytes (dapp bundle path)
  const bytes = new Uint8Array(256).map((_, i) => i);
  await kv.put('t:bin', bytes, { metadata: { cb: 'deadbeef' } });
  const buf = await kv.get('t:bin', { type: 'arrayBuffer' });
  ok('arrayBuffer roundtrip', buf instanceof ArrayBuffer
    && buf.byteLength === 256 && new Uint8Array(buf)[255] === 255);
  const { value: mv, metadata } = await kv.getWithMetadata('t:bin', { type: 'arrayBuffer' });
  ok('getWithMetadata value+metadata', mv?.byteLength === 256 && metadata?.cb === 'deadbeef');
  const { value: nv, metadata: nm } = await kv.getWithMetadata('t:absent');
  ok('getWithMetadata missing', nv === null && nm === null);

  // namespace isolation
  await other.put('t:plain', 'other-ns');
  ok('namespaces isolated', (await kv.get('t:plain')) === 'hello'
    && (await other.get('t:plain')) === 'other-ns');

  // putMany (driver-level): batched upsert, intra-batch duplicate (ns,key)
  // resolves last-write-wins, returned count is post-dedup
  const pmN = await driver.putMany([
    { ns: 'REGISTRY_KV', key: 't:pm-batch-a', value: Buffer.from('one'), metadata: null, expiresAt: null },
    { ns: 'REGISTRY_KV', key: 't:pm-batch-b', value: Buffer.from('two'), metadata: { m: 1 }, expiresAt: null },
    { ns: 'REGISTRY_KV', key: 't:pm-batch-a', value: Buffer.from('three'), metadata: null, expiresAt: null },
  ]);
  ok('putMany returns deduped count', pmN === 2, pmN);
  ok('putMany intra-batch last write wins', (await kv.get('t:pm-batch-a')) === 'three');
  ok('putMany upserts all rows', (await kv.get('t:pm-batch-b')) === 'two'
    && (await kv.getWithMetadata('t:pm-batch-b')).metadata?.m === 1);

  // expirationTtl: present before, null after, excluded from list
  await kv.put('ttl:short', 'ephemeral', { expirationTtl: 1 });
  ok('ttl key live before expiry', (await kv.get('ttl:short')) === 'ephemeral');
  await sleep(1100);
  ok('ttl key null after expiry', (await kv.get('ttl:short')) === null);
  const ttlList = await kv.list({ prefix: 'ttl:' });
  ok('expired key excluded from list', ttlList.keys.length === 0, ttlList.keys);

  // lex ordering with zero-padded heights — the pmint canonical-order contract
  const heights = [9, 100, 23, 1, 999999];
  for (const h of heights) {
    await kv.put(`pm:${String(h).padStart(10, '0')}:x`, String(h));
  }
  const lex = await kv.list({ prefix: 'pm:' });
  ok('lex order matches numeric order of zero-padded keys',
    lex.keys.map((k) => k.name).join() ===
    [...heights].sort((a, b) => a - b).map((h) => `pm:${String(h).padStart(10, '0')}:x`).join(),
    lex.keys.map((k) => k.name));
  ok('list_complete true on full fetch', lex.list_complete === true && lex.cursor === null);

  // prefix isolation: pm: must not leak into pmx:
  await kv.put('pmx:intruder', '1');
  const iso = await kv.list({ prefix: 'pm:' });
  ok('prefix does not match sibling prefix', iso.keys.every((k) => k.name.startsWith('pm:')));

  // cursor pagination: walk in pages of 2, no dups, no skips
  const seen = [];
  let cursor = null;
  let guard = 0;
  do {
    const page = await kv.list({ prefix: 'pm:', limit: 2, cursor });
    seen.push(...page.keys.map((k) => k.name));
    ok(`page ${guard} sized ≤ limit`, page.keys.length <= 2);
    cursor = page.cursor;
    if (page.list_complete) ok(`final page ${guard} has null cursor`, cursor === null);
    if (++guard > 10) break;
  } while (cursor);
  ok('pagination visits every key exactly once',
    seen.join() === lex.keys.map((k) => k.name).join(), seen);

  // keyset cursor survives interleaved writes: a key inserted behind the
  // cursor never reappears, one inserted ahead is picked up
  const p1 = await kv.list({ prefix: 'pm:', limit: 2 });
  await kv.put('pm:0000000000:behind', 'b');   // sorts before page 1's keys
  await kv.put('pm:9999999999:ahead', 'a');    // sorts after everything
  const rest = [];
  cursor = p1.cursor;
  while (cursor) {
    const page = await kv.list({ prefix: 'pm:', limit: 2, cursor });
    rest.push(...page.keys.map((k) => k.name));
    cursor = page.cursor;
  }
  ok('no duplicates across interleaved insert', !rest.includes(p1.keys[0].name) && !rest.includes(p1.keys[1].name));
  ok('key inserted ahead of cursor is reached', rest.includes('pm:9999999999:ahead'));

  // foreign cursors (Cloudflare's opaque blobs imported with a KV snapshot)
  // restart the list instead of throwing or poisoning the query
  const head = (await kv.list({ prefix: 'pm:', limit: 2 })).keys[0].name;
  for (const foreign of [
    'AAAAANuIf9XEF7sjk_q7Z2ho3eRRJzCi1oajZJXKuQyIvWDXX5gb7NQ', // CF-style opaque
    Buffer.from([0, 1, 2, 254, 255]).toString('base64url'),     // binary w/ NUL
    'not base64url!!',
  ]) {
    const fresh = await kv.list({ prefix: 'pm:', limit: 2, cursor: foreign });
    ok(`foreign cursor restarts list (${foreign.slice(0, 12)}…)`,
      fresh.keys.length === 2 && fresh.keys[0].name === head, fresh.keys.map((k) => k.name));
  }

  // delete
  await kv.delete('t:plain');
  ok('deleted key is null', (await kv.get('t:plain')) === null);

  // list keys carry expiration when set
  await kv.put('exp:carry', 'v', { expirationTtl: 3600 });
  const expList = await kv.list({ prefix: 'exp:' });
  const nowSec = Math.floor(Date.now() / 1000);
  ok('list exposes expiration epoch-seconds',
    expList.keys[0]?.expiration > nowSec && expList.keys[0].expiration <= nowSec + 3601 + TTL_STEP_MAX_MS / 1000,
    expList.keys[0]);

  // A TTL'd key rewritten within one step keeps the same expires_at (what lets postgres update it in place).
  const tBefore = Date.now();
  await kv.put('exp:again', '1', { expirationTtl: 3600 });
  const firstAt = (await driver.get('REGISTRY_KV', 'exp:again'))?.expiresAt;
  await sleep(20);
  await kv.put('exp:again', '2', { expirationTtl: 3600 });
  const again = await driver.get('REGISTRY_KV', 'exp:again');
  ok('rewrite within a step keeps expires_at', again?.expiresAt === firstAt && (await kv.get('exp:again')) === '2', [firstAt, again?.expiresAt]);
  ok('a TTL never expires early', firstAt >= tBefore + 3600_000 && firstAt < Date.now() + 3600_000 + TTL_STEP_MAX_MS, [tBefore, firstAt]);
  await kv.put('exp:abs', 'v', { expiration: 2_000_000_000 });
  ok('an absolute expiration is kept exactly', (await driver.get('REGISTRY_KV', 'exp:abs'))?.expiresAt === 2_000_000_000_000);

  // count(prefix) — the non-Workers extension used by counter reconciliation.
  // Deliberately exceeds the 1000 list cap: the point of count is that it
  // reports the true total rather than a page.
  for (let i = 0; i < 1200; i++) await kv.put(`cnt:many:${String(i).padStart(5, '0')}`, 'v');
  await kv.put('cnt:other:0', 'v');
  ok('count returns true total past the list cap', await kv.count({ prefix: 'cnt:many:' }) === 1200,
    await kv.count({ prefix: 'cnt:many:' }));
  ok('list still caps at a page', (await kv.list({ prefix: 'cnt:many:', limit: 1000 })).keys.length === 1000);
  ok('count isolates by prefix', await kv.count({ prefix: 'cnt:other:' }) === 1);
  ok('count of absent prefix is 0', await kv.count({ prefix: 'cnt:none:' }) === 0);
  await kv.put('cnt:exp:0', 'v', { expirationTtl: 1 });
  await sleep(1100);
  ok('count excludes expired rows', await kv.count({ prefix: 'cnt:exp:' }) === 0,
    await kv.count({ prefix: 'cnt:exp:' }));

  // sweep reclaims expired rows
  await kv.put('sweep:gone', 'v', { expirationTtl: 1 });
  await sleep(1100);
  const swept = await driver.sweepExpired();
  ok('sweepExpired reclaims rows', swept >= 1, swept);

  // withJsonLock: basic read-modify-write semantics
  await kv.delete('lock:list');
  const v1 = await kv.withJsonLock('lock:list', [], (cur) => [...cur, 'a']);
  ok('withJsonLock uses init when the key is absent', JSON.stringify(v1) === JSON.stringify(['a']), v1);
  const v2 = await kv.withJsonLock('lock:list', [], (cur) => [...cur, 'b']);
  ok('withJsonLock\'s return is stored and handed to the next call', JSON.stringify(v2) === JSON.stringify(['a', 'b']), v2);
  ok('withJsonLock\'s result round-trips through get', JSON.stringify(await kv.get('lock:list', 'json')) === JSON.stringify(['a', 'b']));

  // withJsonLock under real concurrency: N callers each appending their own id must all survive — the
  // property a plain get()-then-put() does not have, and the one the Q-Day boards needed (see
  // worker/src/qday-board.js). Each call goes through createKVNamespace independently, so on the pg driver
  // this exercises N separate pool connections racing on one row, not just N promises in one queue.
  await kv.delete('lock:race');
  const N = 24;
  await Promise.all(Array.from({ length: N }, (_, i) => kv.withJsonLock('lock:race', [], (cur) => [...cur, i])));
  const raced = await kv.get('lock:race', 'json');
  ok('withJsonLock loses nothing under concurrent callers', raced.length === N && new Set(raced).size === N, raced);
}

await runSuite('mem driver', createMemDriver());

if (process.env.TEST_DATABASE_URL) {
  const { createPgDriver } = await import('../server/driver-pg.mjs');
  const pgDriver = await createPgDriver(process.env.TEST_DATABASE_URL);
  // isolate runs: clear both namespaces' test keys
  for (const ns of ['REGISTRY_KV', 'UPLOAD_KV']) {
    for (const prefix of ['t:', 'ttl:', 'pm:', 'pmx:', 'exp:', 'sweep:', 'lock:']) {
      let cur = null;
      do {
        const page = await createKVNamespace(pgDriver, ns).list({ prefix, cursor: cur });
        for (const k of page.keys) await pgDriver.delete(ns, k.name);
        cur = page.cursor;
      } while (cur);
    }
  }
  await runSuite('pg driver', pgDriver);
  await pgDriver.close();
} else {
  console.log('\n[pg driver] skipped — set TEST_DATABASE_URL to run');
}

console.log(`\n${pass} passed, ${fail} failed`);
// Exit on the computed verdict rather than only on failure: imported browser modules can leave the
// event loop alive, and a run that passes every assertion then never exits reads as a hang.
process.exit(fail > 0 ? 1 : 0);
