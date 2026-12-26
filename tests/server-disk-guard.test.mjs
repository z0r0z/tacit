// The disk guard (server/disk-guard.mjs, wired in server/harness.mjs): which requests are growth, which must keep working and which are reads; the levels, with room to
// leave one; an authorised caller is never refused; a size that cannot be read changes nothing; and the whole of it through the real server.
//   node tests/server-disk-guard.test.mjs        (Node 22)
import assert from 'node:assert/strict';
import { classify, makeDiskGuard, GROWTH, KEEP } from '../server/disk-guard.mjs';
import { createMemDriver } from '../server/driver-mem.mjs';
import { createCacheStorage } from '../server/cache-mem.mjs';

let ran = 0, passed = 0;
async function test(name, fn) { ran++; try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; } }
const GB = 1e9;

await test('classification: the open writers are growth, funds and proofs and operator routes are kept, reads are reads, and an unknown write is other', () => {
  const growth = [['POST', '/prover/salt/share'], ['POST', '/prover/pool/request'], ['POST', '/zombi/support'], ['POST', '/assets/hint'], ['POST', '/amm/swap-hint'], ['POST', '/drops-hint'], ['POST', '/ceremony/init'], ['POST', '/ceremony/' + 'a'.repeat(64) + '/contribute'],
    ['POST', '/pin'], ['POST', '/pin-json'], ['POST', '/pin-airdrop-snapshot'], ['POST', '/drip'], ['POST', '/assets/' + 'ab'.repeat(32) + '/listings'], ['POST', '/assets/' + 'ab'.repeat(32) + '/preauth-sales'], ['POST', '/assets/' + 'ab'.repeat(32) + '/atomic-intents/x/claim'],
    ['POST', '/shop/order'], ['POST', '/gas/order'], ['POST', '/profile/pfp'], ['POST', '/governance/vote'], ['POST', '/watchtower/bids'], ['POST', '/crossout/relay'], ['POST', '/take-presig'], ['POST', '/metrics/event'], ['POST', '/bugs/report'], ['POST', '/drops/announce']];
  for (const [m, u] of growth) assert.equal(classify(m, u), 'growth', `${m} ${u}`);
  const keep = [['POST', '/bridge/recover'], ['POST', '/bridge/recover/mark'], ['POST', '/confidential/cancel'], ['POST', '/confidential/submit'], ['POST', '/reflection/landed'], ['POST', '/prover/pool/result'], ['POST', '/prover/community/result'], ['POST', '/prover/result'], ['POST', '/prover/pool/lease'],
    ['POST', '/prover-heartbeat'], ['POST', '/chain/txs/batch'], ['POST', '/holdings'], ['POST', '/gas/done'], ['POST', '/discord/verify'], ['POST', '/admin/verify'], ['DELETE', '/admin/verify']];
  for (const [m, u] of keep) assert.equal(classify(m, u), 'keep', `${m} ${u}`);
  for (const [m, u] of [['GET', '/prover/salt/share'], ['GET', '/zombi/support'], ['GET', '/assets/x/listings'], ['HEAD', '/pin'], ['OPTIONS', '/drip'], ['GET', '/anything']]) assert.equal(classify(m, u), 'read', `${m} ${u}`);
  for (const [m, u] of [['POST', '/something/new'], ['PUT', '/other'], ['DELETE', '/x/y']]) assert.equal(classify(m, u), 'other', `${m} ${u}`);
  assert.equal(classify('post', '/zombi/support?x=1'), 'growth', 'a query and a lower-case verb change nothing');
  assert.ok(GROWTH.length > 15 && KEEP.length > 10);
});

await test('classification follows the path the worker routes on: dot segments and encoded dots change nothing', () => {
  // the worker builds its Request from the raw url, and the URL parser resolves `..` and `%2e%2e` before it routes
  for (const u of ['/chain/../prover/salt/share', '/chain/%2e%2e/prover/salt/share', '/chain/%2E%2E/prover/salt/share', '/x/../prover/salt/share', '/a/./../prover/salt/share'])
    assert.equal(classify('POST', u), 'growth', u);
  assert.equal(classify('POST', '/confidential/../governance/vote'), 'growth', 'a kept prefix does not carry a growth route past the guard');
  assert.equal(classify('POST', '/prover/salt/../../chain/txs/batch'), 'keep', 'and a kept route reached through dots is still kept');
  assert.equal(classify('POST', '/prover/salt/share/..'), 'other', 'a path that resolves elsewhere is classified where it lands');
  assert.equal(classify('POST', '/zombi/support?next=/../x#f'), 'growth', 'the query and fragment are still ignored');
  assert.equal(classify('POST', '/chain\\..\\prover\\salt\\share'), 'growth', 'a backslash is a slash to the parser too');
});

await test('levels: ok below soft, soft from soft, hard from hard, and a level is left only 3% below its line', async () => {
  let b = 10 * GB; const log = [];
  const g = makeDiskGuard({ env: { DISK_SOFT_BYTES: String(20 * GB), DISK_HARD_BYTES: String(23.5 * GB), DISK_CHECK_MS: '0' }, size: async () => b, log: (m) => log.push(m) });
  const at = async (x) => { b = x; return g.look(); };
  assert.equal(await at(10 * GB), 'ok'); assert.equal(await at(19.99 * GB), 'ok'); assert.equal(await at(20 * GB), 'soft');
  assert.equal(await at(19.5 * GB), 'soft', 'just under the line it is still soft'); assert.equal(await at(19.3 * GB), 'ok', '3% under it is left');
  assert.equal(await at(23.5 * GB), 'hard'); assert.equal(await at(23 * GB), 'hard', 'just under hard it stays hard'); assert.equal(await at(22.7 * GB), 'soft', 'well under hard it is soft, not ok');
  assert.equal(await at(5 * GB), 'ok');
  assert.ok(log.some((l) => /ok -> soft/.test(l)) && log.some((l) => /ok -> hard/.test(l)), 'each change is said once');
  assert.equal(g.snapshot().gb, 5);
});

await test('requests: growth is refused from soft, other writes from hard, kept routes and reads never, and an authorised caller never', async () => {
  let b = 0;
  const g = makeDiskGuard({ env: { DISK_SOFT_BYTES: String(20 * GB), DISK_HARD_BYTES: String(23.5 * GB), DISK_CHECK_MS: '0' }, size: async () => b });
  const ask = (m, u, o) => g.check(m, u, o);
  assert.equal(ask('POST', '/zombi/support'), null, 'nothing is refused while ok');
  b = 21 * GB; await g.look();
  assert.deepEqual([ask('POST', '/zombi/support').status, ask('POST', '/zombi/support').retryAfter], [503, 300]);
  assert.equal(ask('POST', '/something/new'), null, 'an unknown write is still taken at soft');
  assert.equal(ask('POST', '/bridge/recover'), null); assert.equal(ask('GET', '/zombi/support'), null);
  assert.equal(ask('POST', '/zombi/support', { authed: true }), null, 'an authorised caller is not refused');
  b = 24 * GB; await g.look();
  assert.equal(ask('POST', '/something/new').state, 'hard'); assert.equal(ask('POST', '/zombi/support').status, 503);
  assert.equal(ask('POST', '/bridge/recover'), null, 'funds in flight keep working at hard'); assert.equal(ask('POST', '/confidential/cancel'), null); assert.equal(ask('POST', '/prover/community/result'), null); assert.equal(ask('GET', '/assets/x'), null);
  assert.equal(ask('POST', '/something/new', { authed: true }), null);
});

await test('expired rows are swept at once when the size is over soft, and not otherwise; a size that cannot be read changes nothing', async () => {
  let b = 5 * GB, swept = 0, fail = false;
  const g = makeDiskGuard({ env: { DISK_SOFT_BYTES: String(20 * GB), DISK_CHECK_MS: '0' }, size: async () => { if (fail) throw new Error('db down'); return b; }, sweep: async () => { swept++; return 3; }, log: () => {} });
  await g.look(); assert.equal(swept, 0);
  b = 21 * GB; await g.look(); assert.equal(g.state, 'soft'); assert.equal(swept, 1);
  fail = true; await g.look(); assert.equal(g.state, 'soft', 'a size that fails to read leaves the state as it was');
  const none = makeDiskGuard({ env: { DISK_CHECK_MS: '0' }, size: async () => null }); await none.look(); assert.equal(none.state, 'ok', 'no size (memory storage) is ok');
  const nan = makeDiskGuard({ env: { DISK_CHECK_MS: '0' }, size: async () => NaN }); await nan.look(); assert.equal(nan.state, 'ok');
});

await test('configuration: the lines come from the environment, hard is never under soft, a bad value keeps the default, and DISK_GUARD=off turns it off', async () => {
  const mk = (env, b) => { const g = makeDiskGuard({ env: { DISK_CHECK_MS: '0', ...env }, size: async () => b }); return g.look().then(() => g); };
  assert.equal((await mk({ DISK_SOFT_BYTES: '1000', DISK_HARD_BYTES: '2000' }, 1500)).state, 'soft');
  assert.equal((await mk({ DISK_SOFT_BYTES: '1000', DISK_HARD_BYTES: '500' }, 1500)).state, 'hard', 'a hard line under soft is raised to soft: one line, so it is hard');
  assert.equal((await mk({ DISK_SOFT_BYTES: 'lots' }, 19 * GB)).state, 'ok', 'a bad value keeps the default (20 GB)');
  const off = await mk({ DISK_GUARD: 'off', DISK_SOFT_BYTES: '1' }, 99 * GB); assert.equal(off.state, 'ok'); assert.equal(off.check('POST', '/zombi/support'), null);
});

await test('through the real server: at soft a growth write is a 503 with Retry-After and never reaches the worker, a kept route and an authorised write do, and /healthz says where it is', async () => {
  globalThis.caches = createCacheStorage({ maxBytes: 4 * 1024 * 1024 });
  const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
  const driver = createMemDriver(); let size = 1 * GB; driver.databaseSize = async () => size;
  const BOX = 'box-token-0123456789abcdef', PROVER = 'prover-token-0123456789abcdef', GOV = 'gov-exec-token-0123456789';
  const env = { ...buildEnv(driver), DISK_SOFT_BYTES: String(20 * GB), DISK_HARD_BYTES: String(23.5 * GB), DISK_CHECK_MS: '0',
    CONFIDENTIAL_BOX_TOKEN: BOX, GOV_EXEC_TOKEN: GOV, PROVER_WORKER_TOKENS: `house:${PROVER}:public`, NUDGER_SECRET: 'short' };
  const seen = [];
  const worker = { fetch: async (req) => { seen.push(`${req.method} ${new URL(req.url).pathname}`); return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }); } };
  const server = createTacitServer({ workerModule: worker, env, driver, ctxFactory: createCtxFactory() });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
  assert.equal((await post('/zombi/support')).status, 200, 'with room, the write goes through');
  size = 21 * GB; await server.diskGuard.look();
  const refused = await post('/zombi/support');
  assert.equal(refused.status, 503); assert.equal(refused.headers.get('retry-after'), '300'); assert.match((await refused.json()).error, /not taking new writes/);
  assert.equal((await post('/bridge/recover')).status, 200, 'a recovery still goes through');
  // a header is not a credential: anything that is not one of our secrets is anonymous, whatever it says
  for (const junk of ['Bearer box', 'x', 'Basic YTpi', 'Bearer ', 'Bearer ' + 'a'.repeat(BOX.length), 'Bearer ' + BOX.slice(0, -1) + 'X', 'Bearer ' + BOX + 'x', BOX, 'bearer ' + BOX, 'Bearer short']) {
    assert.equal((await post('/zombi/support', { authorization: junk })).status, 503, `'${junk.slice(0, 30)}' is not a credential`);
  }
  // a secret shorter than the worker accepts (16) never counts, even when the caller shows it exactly
  assert.equal((await post('/zombi/support', { authorization: 'Bearer short' })).status, 503);
  // ours: the box token, a prover worker's token, the proposal executor's
  for (const [who, tok] of [['the box', BOX], ['a prover worker', PROVER], ['the proposal executor', GOV]]) {
    assert.equal((await post('/zombi/support', { authorization: 'Bearer ' + tok })).status, 200, `${who} goes through`);
  }
  assert.equal((await fetch(base + '/zombi/supporters')).status, 200, 'a read goes through');
  assert.equal(seen.filter((s) => s === 'POST /zombi/support').length, 4, 'the refused ones never reached the worker (one before, three with a credential)');
  // fetch() resolves dot segments before it sends, so a raw request line is the only way to put them on the wire
  const { request } = await import('node:http');
  const raw = (path) => new Promise((res, rej) => { const r = request({ port: server.address().port, host: '127.0.0.1', method: 'POST', path, headers: { 'content-type': 'application/json' } }, (resp) => { resp.resume(); resp.on('end', () => res(resp.statusCode)); }); r.on('error', rej); r.end('{}'); });
  for (const p of ['/x/../zombi/support', '/chain/../zombi/support', '/chain/%2e%2e/zombi/support']) assert.equal(await raw(p), 503, `${p} is the growth route the worker would serve, so it is refused`);
  assert.equal(seen.filter((s) => s === 'POST /zombi/support').length, 4, 'and none of them reached the worker');
  const hz = await (await fetch(base + '/healthz')).json();
  assert.equal(hz.disk.state, 'soft'); assert.equal(hz.disk.gb, 21); assert.equal(hz.disk.softGb, 20);
  size = 24 * GB; await server.diskGuard.look();
  assert.equal((await post('/something/new')).status, 503, 'at hard any other write is refused'); assert.equal((await post('/confidential/cancel')).status, 200);
  assert.equal((await post('/something/new', { authorization: 'Bearer junk' })).status, 503, 'and a header that is not a credential does not lift it');
  assert.equal((await post('/something/new', { authorization: 'Bearer ' + BOX })).status, 200, 'a credential does');
  size = 2 * GB; await server.diskGuard.look();
  assert.equal((await post('/zombi/support')).status, 200, 'and it recovers when the size goes down');
  server.diskGuard.stop();
  await new Promise((r) => server.close(r));
});

console.log(`\n${passed}/${ran} disk guard checks passed`);
process.exit(process.exitCode || 0);
