// The API's guard against polling floods (server/guard.mjs, wired in server/harness.mjs): which routes may be shed and which never, the lag with hysteresis and
// the cap on polls in flight, the short shared cache with one read in flight, and the whole of it through the real server.
//   node tests/server-guard.test.mjs        (Node 22)
import assert from 'node:assert/strict';
import { makeGuard, isShed, isMicro, snapshot, replay, replayConditional } from '../server/guard.mjs';
import { createMemDriver } from '../server/driver-mem.mjs';
import { createCacheStorage } from '../server/cache-mem.mjs';

let ran = 0, passed = 0;
async function test(name, fn) { ran++; try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; } }

await test('only the polls are sheddable: a result, a claim by token, an upload, a vote and a wallet request never are', () => {
  for (const [m, u] of [['GET', '/prover/board'], ['GET', '/prover/board?address=0xab'], ['GET', '/prover/blocks'], ['GET', '/prover/salt'], ['GET', '/prover/pool'], ['POST', '/prover/pool/lease'], ['POST', '/prover/community/claim'], ['POST', '/prover/community/beat'], ['POST', '/prover/salt/share']]) assert.equal(isShed(m, u), true, `${m} ${u}`);
  for (const [m, u] of [['POST', '/prover/community/result'], ['POST', '/prover/result'], ['POST', '/prover/claim'], ['POST', '/prover/upload'], ['POST', '/prover/jobs'], ['POST', '/prover/pool/result'], ['GET', '/prover/pool/lease'], ['POST', '/prover/board'], ['GET', '/healthz'], ['POST', '/governance/vote'], ['GET', '/assets/x'], ['OPTIONS', '/prover/board'], ['POST', '/bridge/recover']]) assert.equal(isShed(m, u), false, `${m} ${u}`);
  assert.equal(isMicro('GET', '/prover/board?address=0x1'), true); assert.equal(isMicro('POST', '/prover/board'), false); assert.equal(isMicro('GET', '/prover/community/claim'), false);
});

await test('shedding starts when the loop is late, answers with a Retry-After of 10 to 40 s, and stops only when it is well below that (hysteresis)', () => {
  let l = 0;
  const g = makeGuard({ env: {}, lag: () => l, random: () => 0.5 });
  assert.equal(g.admit('GET', '/prover/board').ok, true);
  l = 401; const r = g.admit('GET', '/prover/board');
  assert.deepEqual([r.ok, r.status, r.retryAfter], [false, 503, 25]);
  l = 300; assert.equal(g.admit('POST', '/prover/pool/lease').ok, false, 'still shedding: 300 ms is not yet calm');
  l = 149; assert.equal(g.admit('POST', '/prover/pool/lease').ok, true, 'calm again');
  assert.equal(g.admit('GET', '/prover/board').ok, true);
  for (const x of [0, 0.999]) { const h = makeGuard({ env: {}, lag: () => 999, random: () => x }).admit('GET', '/prover/board'); assert.ok(h.retryAfter >= 10 && h.retryAfter <= 40, String(h.retryAfter)); }
  assert.equal(g.state.shed >= 2, true);
});

await test('while overloaded, a page reading the board is not shed: its read is shared (up to 8 at once), only the fleet\'s POSTs and an unshared flood are', async () => {
  const g = makeGuard({ env: {}, lag: () => 5000, random: () => 0.5 });
  const key = (n) => `GET|/prover/board?x=${n}|https://tacit.finance`;
  assert.equal(g.admit('GET', '/prover/board', key(0)).ok, true, 'a cold read is let through to be made and shared');
  let release; const gate = new Promise((r) => { release = r; });
  const reads = []; for (let n = 0; n < 8; n++) reads.push(g.micro(key(n), async () => { await gate; return { status: 200, headers: [], body: new Uint8Array(1) }; }));
  assert.equal(g.admit('GET', '/prover/board', key(3)).ok, true, 'a read already in flight is joined');
  assert.equal(g.admit('GET', '/prover/board', key(99)).ok, false, 'a ninth different read is shed: a flood of different addresses is not shared');
  assert.equal(g.admit('GET', '/prover/board').ok, false, 'no key, no sharing');
  assert.equal(g.admit('POST', '/prover/pool/lease', key(0)).ok, false, 'the fleet\'s POST is shed');
  release(); await Promise.all(reads);
  assert.equal(g.admit('GET', '/prover/board', key(5)).ok, true, 'a kept read is answered while overloaded');
  assert.equal(g.admit('GET', '/prover/board', key(98)).ok, true, 'and with the flights done a new read is let through');
});

await test('a route that is not a poll is never shed, however late the loop is', () => {
  const g = makeGuard({ env: {}, lag: () => 5000 });
  for (const [m, u] of [['POST', '/prover/community/result'], ['POST', '/governance/vote'], ['GET', '/assets/x'], ['OPTIONS', '/prover/board'], ['POST', '/bridge/recover']]) assert.equal(g.admit(m, u).ok, true, `${m} ${u}`);
});

await test('too many polls in flight are turned away even when the loop is fine, and finishing one makes room', () => {
  const g = makeGuard({ env: { SHED_MAX_POLLS: '3' }, lag: () => 0 });
  const held = [g.admit('GET', '/prover/board'), g.admit('GET', '/prover/board'), g.admit('POST', '/prover/pool/lease')];
  assert.ok(held.every((h) => h.ok)); assert.equal(g.admit('GET', '/prover/salt').ok, false);
  held[0].done(); held[0].done();                                    // a second done() is no second slot
  assert.equal(g.state.polls, 2); assert.equal(g.admit('GET', '/prover/salt').ok, true);
});

await test('the shared read: a hundred asks at once are one read, it is kept for its time, a 500 is not kept, and the asker\'s origin is part of the key', async () => {
  let t = 1000, reads = 0;
  const g = makeGuard({ env: { MICRO_MS: '3000' }, now: () => t, lag: () => 0 });
  const read = (status = 200) => async () => { reads++; await new Promise((r) => setTimeout(r, 5)); return await snapshot(new Response('{"ok":1}', { status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': 'https://tacit.finance' } })); };
  const all = await Promise.all(Array.from({ length: 100 }, () => g.micro('GET|/prover/board|https://tacit.finance', read())));
  assert.equal(reads, 1); assert.ok(all.every((s) => s === all[0]));
  const r = replay(all[0]); assert.equal(r.status, 200); assert.equal(await r.text(), '{"ok":1}'); assert.equal(r.headers.get('access-control-allow-origin'), 'https://tacit.finance');
  assert.equal(replay(all[0]).status, 200, 'a snapshot can be replayed for every asker');
  t += 2999; await g.micro('GET|/prover/board|https://tacit.finance', read()); assert.equal(reads, 1, 'kept for its time');
  t += 2; await g.micro('GET|/prover/board|https://tacit.finance', read()); assert.equal(reads, 2, 'read again after it');
  await g.micro('GET|/prover/board|https://other.example', read()); assert.equal(reads, 3, 'another origin is another key');
  await g.micro('GET|/prover/blocks|', read(500)); await g.micro('GET|/prover/blocks|', read(500)); assert.equal(reads, 5, 'an error is not kept');
});

await test('API_GUARD=off turns both off', async () => {
  const g = makeGuard({ env: { API_GUARD: 'off' }, lag: () => 9999 });
  assert.equal(g.admit('GET', '/prover/board').ok, true);
  let reads = 0; for (let i = 0; i < 3; i++) await g.micro('k', async () => { reads++; return { status: 200, headers: [], body: new Uint8Array() }; });
  assert.equal(reads, 3);
});

await test('through the real server: a crowd asking for the board is one read of the worker, and the health check says how the loop is', async () => {
  globalThis.caches = createCacheStorage({ maxBytes: 4 * 1024 * 1024 });
  const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
  const driver = createMemDriver(), env = buildEnv(driver);
  let reads = 0;
  const worker = { fetch: async (req) => { reads++; await new Promise((r) => setTimeout(r, 30)); return new Response(JSON.stringify({ board: 1 }), { status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': req.headers.get('origin') || '*' } }); } };
  const server = createTacitServer({ workerModule: worker, env, driver, ctxFactory: createCtxFactory() });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const rs = await Promise.all(Array.from({ length: 40 }, () => fetch(`${base}/prover/board`, { headers: { origin: 'https://tacit.finance' } })));
  assert.ok(rs.every((r) => r.status === 200)); assert.equal(reads, 1, 'forty askers, one read');
  assert.equal(rs[0].headers.get('access-control-allow-origin'), 'https://tacit.finance');
  assert.deepEqual(await rs[39].json(), { board: 1 });
  const post = await fetch(`${base}/prover/community/result`, { method: 'POST', body: '{}' }); assert.equal(post.status, 200); assert.equal(reads, 2, 'a result is not cached');
  const hz = await (await fetch(`${base}/healthz`)).json();
  assert.equal(hz.ok, true); assert.ok(hz.guard && typeof hz.guard.lagMs === 'number' && hz.guard.shedding === false);
  // how the client address was found is said without the address: the same asker has the same key, a spoofed header changes nothing unless the proxy is trusted
  assert.deepEqual(Object.keys(hz.client).sort(), ['forwardedHops', 'key', 'peer', 'trueClientIp', 'trusted']);
  assert.equal(hz.client.peer, 'loopback'); assert.equal(hz.client.trusted, false); assert.match(hz.client.key, /^[0-9a-f]{0,8}$|^\d+\.\d+\.\d+\.\d+$|^::/);
  assert.ok(!JSON.stringify(hz.client).includes('198.51.100'), 'a header\'s address is not echoed');
  assert.ok(!JSON.stringify(hz.client).includes('127.0.0.1'), 'nor the connection\'s own');
  const spoof = await (await fetch(`${base}/healthz`, { headers: { 'True-Client-IP': '198.51.100.9', 'X-Forwarded-For': '1.1.1.1, 2.2.2.2, 3.3.3.3' } })).json();
  assert.equal(spoof.client.trueClientIp, true); assert.equal(spoof.client.forwardedHops, 3); assert.equal(spoof.client.key, hz.client.key, 'with the proxy not trusted a client\'s header does not change who it is');
  await new Promise((r) => server.close(r));
});

await test('an answer the harness writes itself (shed 503, 413, 500) carries CORS headers, so the browser sees the status and Retry-After, not a CORS failure', async () => {
  const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
  const driver = createMemDriver(), env = buildEnv(driver);
  let release; const gate = new Promise((r) => { release = r; });
  const worker = { fetch: async (req) => { if (new URL(req.url).pathname === '/boom') throw new Error('boom'); await gate; return new Response('{}', { status: 200 }); } };
  const server = createTacitServer({ workerModule: worker, env: { ...env, SHED_MAX_POLLS: '1' }, driver, ctxFactory: createCtxFactory() });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const h = { origin: 'https://tacit.finance' };
  const held = fetch(`${base}/prover/pool/lease`, { method: 'POST', headers: h, body: '{}' }); // one poll in flight fills the cap
  await new Promise((r) => setTimeout(r, 50));
  const shed = await fetch(`${base}/prover/community/beat`, { method: 'POST', headers: h, body: '{}' });
  assert.equal(shed.status, 503); assert.ok(Number(shed.headers.get('retry-after')) >= 10);
  assert.equal(shed.headers.get('access-control-allow-origin'), '*'); assert.match(shed.headers.get('access-control-expose-headers'), /Retry-After/i);
  const boom = await fetch(`${base}/boom`, { headers: h }); assert.equal(boom.status, 500); assert.equal(boom.headers.get('access-control-allow-origin'), '*');
  release(); await held;
  await new Promise((r) => server.close(r));
});


await test('a kept summary carries a validator: the same bytes the same tag, If-None-Match answers 304 with no body and the headers a cache needs, another tag or none gets the whole answer', async () => {
  const snap = await snapshot(new Response('{"blocks":[1,2,3]}', { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=5', 'access-control-allow-origin': 'https://tacit.finance', vary: 'Origin' } }));
  const a = replayConditional(snap, null), tag = a.headers.get('etag');
  assert.match(tag, /^W\/"[A-Za-z0-9_-]{16}"$/); assert.equal(await a.text(), '{"blocks":[1,2,3]}');
  assert.equal(replayConditional(snap, null).headers.get('etag'), tag, 'one tag for one read');
  const other = await snapshot(new Response('{"blocks":[1,2,4]}', { status: 200 }));
  assert.notEqual(replayConditional(other, null).headers.get('etag'), tag, 'other bytes, other tag');
  for (const inm of [tag, tag.replace(/^W\//, ''), `"zzz", ${tag}`, '*']) {
    const r = replayConditional(snap, inm);
    assert.equal(r.status, 304, inm); assert.equal(await r.text(), '');
    assert.equal(r.headers.get('etag'), tag); assert.equal(r.headers.get('cache-control'), 'public, max-age=5'); assert.equal(r.headers.get('access-control-allow-origin'), 'https://tacit.finance'); assert.equal(r.headers.get('vary'), 'Origin');
    assert.equal(r.headers.get('content-type'), null, 'no body headers on a 304');
  }
  assert.equal(replayConditional(snap, 'W/"nope"').status, 200);
  const err = await snapshot(new Response('{"error":1}', { status: 500 }));
  assert.equal(replayConditional(err, '*').status, 500, 'an error is never answered 304'); assert.equal(replayConditional(err, null).headers.get('etag'), null);
});

await test('through the real server: a poller that sends back the tag it was given is told 304 until the answer changes', async () => {
  globalThis.caches = createCacheStorage({ maxBytes: 4 * 1024 * 1024 });
  const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
  const driver = createMemDriver(), env = buildEnv(driver);
  let reads = 0, version = 1;
  const worker = { fetch: async () => { reads++; return new Response(JSON.stringify({ v: version }), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=5', 'access-control-allow-origin': '*' } }); } };
  const server = createTacitServer({ workerModule: worker, env: { ...env, MICRO_MS: '0' }, driver, ctxFactory: createCtxFactory() });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const first = await fetch(`${base}/prover/blocks?limit=5`), tag = first.headers.get('etag');
  assert.equal(first.status, 200); assert.ok(tag); assert.deepEqual(await first.json(), { v: 1 });
  const again = await fetch(`${base}/prover/blocks?limit=5`, { headers: { 'if-none-match': tag } });
  assert.equal(again.status, 304); assert.equal(await again.text(), ''); assert.equal(again.headers.get('etag'), tag);
  version = 2;
  const changed = await fetch(`${base}/prover/blocks?limit=5`, { headers: { 'if-none-match': tag } });
  assert.equal(changed.status, 200); assert.deepEqual(await changed.json(), { v: 2 }); assert.notEqual(changed.headers.get('etag'), tag);
  const notPoll = await fetch(`${base}/assets/x`, { headers: { 'if-none-match': tag } });
  assert.equal(notPoll.status, 200); assert.equal(notPoll.headers.get('etag'), null, 'only the shared summaries carry a tag');
  await new Promise((r) => server.close(r));
});

console.log(`\n${passed}/${ran} server guard checks passed`);
process.exit(process.exitCode || 0);
