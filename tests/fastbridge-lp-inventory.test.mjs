// tools/fastbridge-lp-inventory.mjs classes each note by its own trace(): the bridge's trace service, asked as the page asks it,
// with the reflection's tracked set read once beforehand (burndep-ux.js noteTracking). The tool needs a key and the network, so
// trace(), its constants and the line that decides `tracked` are cut from the file and run here against stubs, as
// tests/admin-pages-wait.test.mjs runs waitMined. The trace stub answers as worker/src/burndep-live-tracer.js does: it refuses a
// history of more distinct transfers than maxDepth, and answers ok (with the count) otherwise.
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const SRC = readFileSync(new URL('../tools/fastbridge-lp-inventory.mjs', import.meta.url), 'utf8');
const cut = () => { const a = SRC.indexOf('async function trace(n, '), b = SRC.indexOf('\n}\n', a); assert.ok(a > 0 && b > a, 'trace() is in the tool'); return SRC.slice(a, b + 3); };
const constant = (name, re) => { const m = re.exec(SRC); assert.ok(m, `${name} is in the tool`); return m[1]; };
const API = constant('API', /const API = '([^']+)'/);
const TAC = constant('TAC', /const TAC = '([0-9a-f]{64})'/);
const MAX = Number(constant('MAX_HOPS_SOURCE', /const MAX_HOPS_SOURCE = (\d+);/));
const traceWith = (fetchStub) => new Function('fetch', 'API', 'TAC', 'MAX_HOPS_SOURCE', `${cut()}\nreturn trace;`)(fetchStub, API, TAC, MAX);
const NOTE = { txid: 'ab'.repeat(32), vout: 1 };

const reply = (status, body) => ({ status, headers: { get: () => null }, json: async () => body });
const service = (hops) => async (_url, opts) => {
  const { maxDepth } = JSON.parse(opts.body);
  return hops <= maxDepth ? reply(200, { ok: true, hops, bundle: {} }) : reply(502, { ok: false, error: `trace failed: burn-deposit trace: provenance exceeded maxDepth (${maxDepth})` });
};

test('the limit is the page\'s: the guest\'s 256 less the move', () => {
  const ux = readFileSync(new URL('../dapp/burndep-ux.js', import.meta.url), 'utf8');
  assert.match(ux, /const MAX_HOPS_BURN_HOME = 256;/);
  assert.match(ux, /const MAX_HOPS_SOURCE = MAX_HOPS_BURN_HOME - 1;/);
  assert.equal(MAX, 255);
});

test('the trace is still asked for 256 transfers, for this note and asset', async () => {
  let body, url;
  await traceWith(async (u, o) => { url = u; body = JSON.parse(o.body); return service(3)(u, o); })(NOTE);
  assert.equal(url, API + '/reflection/burndep/trace');
  assert.deepEqual(body, { note: { txid: NOTE.txid, vout: NOTE.vout }, assetId: TAC, maxDepth: 256 });
});

test('untracked, 255 transfers of history: bridgeable', async () => {
  assert.deepEqual(await traceWith(service(255))(NOTE, { tracked: false }), { cls: 'bridgeable', hops: 255 });
});

test('untracked, 256 transfers of history: too long (the trace answers ok, but the move would make 257)', async () => {
  const r = await traceWith(service(256))(NOTE, { tracked: false });
  assert.equal(r.cls, 'too long');
  assert.equal(r.hops, 256);
  assert.match(r.why, /at most 255/);
});

test('untracked, 257 transfers of history: too long, as before (the trace refuses it)', async () => {
  assert.equal((await traceWith(service(257))(NOTE, { tracked: false })).cls, 'too long');
});

test('untracked is the default: an ok answer past 255 is too long', async () => {
  const r = await traceWith(async () => reply(200, { ok: true, hops: 300 }))(NOTE);
  assert.equal(r.cls, 'too long');
  assert.equal(r.hops, 300);
});

// A tracked note is burned in one step with no trace (burndep-ux.js preflight), so its history's length does not matter.
test('tracked, 255 / 256 / 257 transfers of history: bridgeable', async () => {
  assert.deepEqual(await traceWith(service(255))(NOTE, { tracked: true }), { cls: 'bridgeable', hops: 255 });
  assert.deepEqual(await traceWith(service(256))(NOTE, { tracked: true }), { cls: 'bridgeable', hops: 256 });
  const r = await traceWith(service(257))(NOTE, { tracked: true });
  assert.equal(r.cls, 'bridgeable');
  assert.equal(r.hops, null);
  assert.match(r.why, /tracked by the reflection/);
});

test('tracked: any refusal other than length is classed as before', async () => {
  const exit = reply(502, { ok: false, error: 'trace failed: burndep-live-tracer: 742d…:0 carries an envelope this module does not recognize as a resolvable leaf (opcode 0x6d)' });
  assert.equal((await traceWith(async () => exit)(NOTE, { tracked: true })).cls, 'shielded-pool exit');
  assert.equal((await traceWith(async () => reply(502, { ok: false, error: "trace failed: input classified as 'swap_var'" }))(NOTE, { tracked: true })).cls, 'pool/farm trade');
  assert.equal((await traceWith(async () => { throw new Error('offline'); })(NOTE, { tracked: true })).cls, 'unknown');
});

// The line in the tool that decides `tracked` for each note, cut and run: only 'tracked' counts; a note bound to a deployment,
// one the reflection does not hold, and every note when the tracked set could not be read (tracking = null) keep the limit.
test('only a note the tracked set calls tracked is exempt; an unread set exempts none', () => {
  const m = /await trace\(n, \{ tracked: (.+?) \}\);/.exec(SRC);
  assert.ok(m, 'the call site is in the tool');
  const decide = new Function('tracking', 'n', `return ${m[1]};`);
  const n = { txid: NOTE.txid, vout: NOTE.vout }, id = `${n.txid}:${n.vout}`;
  assert.equal(decide(null, n), false);
  assert.equal(decide(new Map([[id, 'tracked']]), n), true);
  for (const v of ['bound', 'untracked', 'new', undefined]) assert.equal(decide(new Map(v ? [[id, v]] : []), n), false, String(v));
  assert.match(SRC, /let tracking = null;\ntry \{ tracking = await T\.bridgeUx\(\)\.noteTracking\(notes\);/, 'read once, before the loop, and left null on failure');
});

// The tracked set the tool reads is the page's own: T.bridgeUx().noteTracking, one /reflection/dump for every note. Run in a child
// process (dapp/tacit.js keeps handles open) against a stubbed dump.
test('the tracked set is read once, with the page\'s own lookup, and a read that fails throws', () => {
  const script = `
    const REPO = ${JSON.stringify(new URL('..', import.meta.url).pathname)};
    const { JSDOM } = await import(REPO + 'tests/_jsdom.mjs');
    const dom = new JSDOM('', { url: 'http://localhost/' });
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, location: dom.window.location, __TACIT_NO_INIT__: true });
    if (!globalThis.navigator) globalThis.navigator = dom.window.navigator;
    localStorage.setItem('tacit-network-v1', 'mainnet');
    const { keccak_256 } = await import(REPO + 'node_modules/@noble/hashes/sha3.js');
    const { sha256 } = await import(REPO + 'node_modules/@noble/hashes/sha2.js');
    const secp = await import(REPO + 'node_modules/@noble/secp256k1/index.js');
    const { makeConfidentialPool } = await import(REPO + 'dapp/confidential-pool.js');
    const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
    const rev = (h) => h.match(/../g).reverse().join('');
    const key = (t, v) => String(pool.outpointKey('0x' + rev(t), v)).toLowerCase();
    const A = 'a1'.repeat(32), B = 'b2'.repeat(32), C = 'c3'.repeat(32);
    let dumps = 0;
    const fail = process.env.DUMP_FAILS === '1';
    globalThis.fetch = async (url) => {
      if (new URL(url).pathname !== '/reflection/dump') throw new Error('unexpected request ' + url);
      dumps++;
      if (fail) return { ok: false, status: 503, headers: { get: () => null }, json: async () => ({ error: 'busy' }) };
      return { ok: true, status: 200, json: async () => ({ snapshot: { height: 978544, liveTriples: [[key(A, 0), 0, 0, 0, 0], [key(B, 1), 0, 0, 0, 1]], burnNodes: [] } }) };
    };
    const T = await import(REPO + 'dapp/tacit.js');
    let t = null, threw = false;
    try { t = [...(await T.bridgeUx().noteTracking([{ txid: A, vout: 0 }, { txid: B, vout: 1 }, { txid: C, vout: 0 }]))]; } catch { threw = true; }
    console.log(JSON.stringify({ t, dumps, threw }));
    process.exit(0);`;
  const run = (fails) => {
    // Node 20 has no global navigator to disable; newer Node versions need the
    // flag so the test can install the jsdom navigator consistently.
    const navigatorFlag = Number(process.versions.node.split('.')[0]) >= 21 ? ['--no-experimental-global-navigator'] : [];
    const r = spawnSync(process.execPath, [...navigatorFlag, '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 240000, env: { ...process.env, DUMP_FAILS: fails ? '1' : '0' } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').pop());
  };
  const A = 'a1'.repeat(32), B = 'b2'.repeat(32), C = 'c3'.repeat(32);
  const ok = run(false);
  assert.deepEqual(ok.t, [[`${A}:0`, 'tracked'], [`${B}:1`, 'bound'], [`${C}:0`, 'new']]);
  assert.equal(ok.dumps, 1, 'one read of the live set for every note');
  const bad = run(true);
  assert.equal(bad.threw, true, 'a dump that cannot be read throws, and the tool then holds every note to the limit');
});

// For an untracked note (the default), every answer other than ok-past-255 is classed exactly as before. Tracked notes are
// covered above.
test('every other answer is classed as before', async () => {
  const cases = [
    [reply(200, { ok: true, hops: 1 }), { cls: 'bridgeable', hops: 1 }],
    [reply(200, { ok: true, hops: 64 }), { cls: 'bridgeable', hops: 64 }],
    [reply(502, { ok: false, error: 'trace failed: burndep-live-tracer: 742d…:0 carries an envelope this module does not recognize as a resolvable leaf (opcode 0x6d)' }), 'shielded-pool exit'],
    [reply(502, { ok: false, error: "trace failed: input classified as 'crossout_mint'" }), 'arrived from Ethereum'],
    [reply(502, { ok: false, error: "trace failed: input classified as 'swap_var'" }), 'pool/farm trade'],
    [reply(502, { ok: false, error: "trace failed: input classified as 'cetch'" }), 'other'],
    [reply(502, { ok: false, error: 'trace failed: provenance exceeded maxDepth (256)' }), 'too long'],
    [reply(502, { ok: false, error: 'something else entirely' }), 'other'],
  ];
  for (const [answer, want] of cases) {
    const r = await traceWith(async () => answer)(NOTE);
    if (typeof want === 'string') assert.equal(r.cls, want, JSON.stringify(answer));
    else assert.deepEqual(r, want);
  }
  const offline = await traceWith(async () => { throw new Error('getaddrinfo ENOTFOUND'); })(NOTE);
  assert.equal(offline.cls, 'unknown');
});
