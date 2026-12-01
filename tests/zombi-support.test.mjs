// Project Zombi supporter signals (worker/src/zombi-support.js), through the worker's own fetch so the routing and CORS are
// what api.tacit.finance answers. Signatures are real EIP-191 personal_sign signatures made here; the KV is the server's own
// in-memory store (server/kv-store.mjs), so listing order, cursors and count() behave as they do over Postgres.
//   node --test tests/zombi-support.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as secp from '@noble/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { sha256 } from '@noble/hashes/sha256';
import { hmac } from '@noble/hashes/hmac';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';

import worker from '../worker/src/index.js';
import { zombiStatement, zombiMintStatement, ZOMBI_ORIGINS } from '../worker/src/zombi-support.js';
import { createKVNamespace } from '../server/kv-store.mjs';
import { createMemDriver } from '../server/driver-mem.mjs';

// noble's synchronous signing needs its HMAC supplied; this suite signs with it (as the other signing suites do), and without this it only passed where some other module had set it
secp.etc.hmacSha256Sync = (key, ...m) => hmac(sha256, key, concatBytes(...m));

const enc = (s) => new TextEncoder().encode(s);
const ctx = { waitUntil() {}, passThroughOnException() {} };

function wallet(seed) {
  const priv = sha256(enc('zombi-test-' + seed));
  const pub = secp.getPublicKey(priv, false);
  const address = '0x' + bytesToHex(keccak_256(pub.slice(1)).slice(12));
  const sign = (msg) => {
    const m = enc(msg);
    const h = keccak_256(concatBytes(enc(`\x19Ethereum Signed Message:\n${m.length}`), m));
    const s = secp.sign(h, priv);
    return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16);
  };
  return { address, sign };
}
const checksum = (a) => {
  const x = a.toLowerCase().slice(2), h = bytesToHex(keccak_256(enc(x)));
  return '0x' + [...x].map((ch, i) => (parseInt(h[i], 16) >= 8 ? ch.toUpperCase() : ch)).join('');
};

function makeEnv({ withCount = true } = {}) {
  const driver = createMemDriver();
  const reg = createKVNamespace(driver, 'REGISTRY_KV');
  if (!withCount) delete reg.count;
  return { REGISTRY_KV: reg, UPLOAD_KV: createKVNamespace(driver, 'UPLOAD_KV'), ALLOWED_ORIGINS: '*' };
}
let ipN = 0;
async function call(env, method, path, body, { origin = 'https://tacit.finance', ip } = {}) {
  const headers = { Origin: origin, 'CF-Connecting-IP': ip || `198.51.100.${(ipN++ % 250) + 1}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await worker.fetch(new Request('https://api.tacit.finance' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
  const text = await r.text();
  return { status: r.status, headers: r.headers, body: text ? JSON.parse(text) : null };
}
function signed(w, { issued = new Date().toISOString(), msgAddress = w.address, handle } = {}) {
  const message = zombiStatement(msgAddress, issued);
  const out = { chain: 'eth', address: w.address, message, signature: w.sign(message) };
  if (handle !== undefined) out.handle = handle;
  return out;
}

test('the statement is the contract text', () => {
  assert.equal(zombiStatement('0xabc', '2026-11-29T12:00:00.000Z'),
    'Tacit Zombi Chain: statement of support\n\nI support Project Zombi: a united recovery and migration path for Bitcoin and Ethereum, with post-quantum signatures, recovery for owners who prepared or can prove their seed, and, if keys break, locking exposed coins and accounts until their owners can prove them.\n\nAddress: 0xabc\nIssued: 2026-11-29T12:00:00.000Z\nDomain: tacit.finance/zombi');
});

test('a valid Ethereum signature is accepted, stored checksummed and listed', async () => {
  const env = makeEnv(), w = wallet('a');
  const r = await call(env, 'POST', '/zombi/support', signed(w, { handle: '@Zombi_Fan1' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.count, 1);
  assert.deepEqual(Object.keys(r.body.supporter).sort(), ['address', 'at', 'chain', 'handle']);
  assert.equal(r.body.supporter.address, checksum(w.address));
  assert.equal(r.body.supporter.handle, 'Zombi_Fan1');
  assert.equal(r.body.supporter.chain, 'eth');
  assert.ok(Number.isFinite(Date.parse(r.body.supporter.at)));

  const list = await call(env, 'GET', '/zombi/supporters');
  assert.equal(list.status, 200);
  assert.equal(list.body.count, 1);
  assert.deepEqual(list.body.supporters, [r.body.supporter]);
  assert.equal(list.body.cursor, null);

  const one = await call(env, 'GET', `/zombi/supporters/${w.address.toUpperCase().replace('0X', '0x')}`);
  assert.equal(one.status, 200);
  assert.deepEqual(one.body, r.body.supporter);
  assert.equal((await call(env, 'GET', `/zombi/supporters/${wallet('nobody').address}`)).status, 404);

  // only the record is kept: no IP, no user agent
  const keys = (await env.REGISTRY_KV.list({ prefix: 'zombi:s:' })).keys;
  assert.equal(keys.length, 1);
  assert.deepEqual(await env.REGISTRY_KV.get(keys[0].name, 'json'), r.body.supporter);
});

test('an address given in a different case from the message is the same address', async () => {
  const env = makeEnv(), w = wallet('case');
  const r = await call(env, 'POST', '/zombi/support', signed(w, { msgAddress: checksum(w.address) }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test('each bad request is refused with a 400 and a plain reason', async () => {
  const env = makeEnv(), w = wallet('b'), other = wallet('c');
  const cases = {
    'wrong address': { ...signed(w), address: other.address },
    'message names another address': signed(w, { msgAddress: other.address }),
    'tampered message': (() => { const s = signed(w); return { ...s, message: s.message.replace('I support', 'I oppose') }; })(),
    'stale Issued': signed(w, { issued: new Date(Date.now() - 16 * 60_000).toISOString() }),
    'future Issued': signed(w, { issued: new Date(Date.now() + 16 * 60_000).toISOString() }),
    'non-UTC Issued': signed(w, { issued: new Date().toISOString().replace('Z', '+00:00') }),
    'handle too long': signed(w, { handle: 'a'.repeat(16) }),
    'handle bad chars': signed(w, { handle: 'bad-handle' }),
    'handle not a string': signed(w, { handle: 42 }),
    'wrong signature': { ...signed(w), signature: other.sign(signed(w).message) },
    'garbage signature': { ...signed(w), signature: '0x1234' },
    'unknown chain': { ...signed(w), chain: 'sol' },
    'bitcoin not yet': { ...signed(w), chain: 'btc' },
  };
  for (const [name, body] of Object.entries(cases)) {
    const r = await call(env, 'POST', '/zombi/support', body);
    assert.equal(r.status, 400, `${name}: ${JSON.stringify(r.body)}`);
    assert.equal(typeof r.body.error, 'string', name);
  }
  assert.equal((await call(env, 'GET', '/zombi/supporters')).body.count, 0);
});

test('the mint form (no Issued line, lowercase address) is the contract text and is accepted', async () => {
  assert.equal(zombiMintStatement('0xabc'),
    'Tacit Zombi Chain: statement of support\n\nI support Project Zombi: a united recovery and migration path for Bitcoin and Ethereum, with post-quantum signatures, recovery for owners who prepared or can prove their seed, and, if keys break, locking exposed coins and accounts until their owners can prove them.\n\nAddress: 0xabc\nDomain: tacit.finance/zombi');
  const env = makeEnv(), w = wallet('mint');
  const message = zombiMintStatement(w.address.toLowerCase());
  const body = { chain: 'eth', address: checksum(w.address), message, signature: w.sign(message), handle: 'minter' };
  const r = await call(env, 'POST', '/zombi/support', body);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.count, 1);
  assert.deepEqual(r.body.supporter, { chain: 'eth', address: checksum(w.address), handle: 'minter', at: r.body.supporter.at });
  // sent again (it has no time) it is the same one record
  const again = await call(env, 'POST', '/zombi/support', body);
  assert.equal(again.status, 200);
  assert.equal(again.body.count, 1);
  // and the Issued form still works for the same address
  assert.equal((await call(env, 'POST', '/zombi/support', signed(w))).body.count, 1);
});

test('a replayed mint signature adds a supporter once and never rewrites one (no handle swap, no bump to the top)', async () => {
  const { zombiMintStatement } = await import('../worker/src/zombi-support.js');
  const env = makeEnv(), w = wallet('replay'), x = wallet('later');
  const message = zombiMintStatement(w.address.toLowerCase());
  const sig = w.sign(message);
  const first = await call(env, 'POST', '/zombi/support', { chain: 'eth', address: checksum(w.address), message, signature: sig, handle: 'realowner' });
  assert.equal(first.status, 200);
  await call(env, 'POST', '/zombi/support', signed(x));
  const replay = await call(env, 'POST', '/zombi/support', { chain: 'eth', address: checksum(w.address), message, signature: sig, handle: 'attacker' });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.supporter.handle, 'realowner');
  assert.equal(replay.body.supporter.at, first.body.supporter.at);
  const wipe = await call(env, 'POST', '/zombi/support', { chain: 'eth', address: checksum(w.address), message, signature: sig });
  assert.equal(wipe.body.supporter.handle, 'realowner');
  const list = await call(env, 'GET', '/zombi/supporters?limit=10');
  assert.equal(list.body.supporters[0].address, checksum(x.address), 'the replay did not move it to the top');
  assert.equal(list.body.supporters.find((r) => r.address === checksum(w.address)).handle, 'realowner');
});

test('one daily cap for everyone stops throwaway keys from growing the list without end', async () => {
  const env = { ...makeEnv(), ZOMBI_GLOBAL_DAILY_LIMIT: '2' };
  const r = [];
  for (const k of ['g1', 'g2', 'g3']) r.push((await call(env, 'POST', '/zombi/support', signed(wallet(k)), { ip: '198.51.100.' + r.length })).status);
  assert.deepEqual(r, [200, 200, 429]);
});

test('the mint form is refused with a mixed-case address, when tampered, or signed by another wallet', async () => {
  const env = makeEnv(), w = wallet('mint2'), other = wallet('mint3');
  const mixed = zombiMintStatement(checksum(w.address));
  assert.notEqual(mixed, zombiMintStatement(w.address.toLowerCase()), 'the test address has letters to case');
  const good = zombiMintStatement(w.address.toLowerCase());
  const tampered = good.replace('locking exposed coins', 'seizing exposed coins');
  const cases = {
    'mixed-case address': { chain: 'eth', address: w.address, message: mixed, signature: w.sign(mixed) },
    'tampered': { chain: 'eth', address: w.address, message: tampered, signature: w.sign(tampered) },
    'another address in the message': { chain: 'eth', address: w.address, message: zombiMintStatement(other.address.toLowerCase()), signature: w.sign(zombiMintStatement(other.address.toLowerCase())) },
    'wrong signer': { chain: 'eth', address: w.address, message: good, signature: other.sign(good) },
  };
  for (const [name, body] of Object.entries(cases)) {
    const r = await call(env, 'POST', '/zombi/support', body);
    assert.equal(r.status, 400, `${name}: ${JSON.stringify(r.body)}`);
  }
  assert.equal((await call(env, 'GET', '/zombi/supporters')).body.count, 0);
});

test('signing again updates the record instead of adding one', async () => {
  const env = makeEnv(), w = wallet('d');
  const a = await call(env, 'POST', '/zombi/support', signed(w, { handle: 'first' }));
  await new Promise((r) => setTimeout(r, 5));
  const b = await call(env, 'POST', '/zombi/support', signed(w, { handle: 'second' }));
  assert.equal(b.status, 200);
  assert.equal(b.body.count, 1);
  assert.equal(b.body.supporter.handle, 'second');
  assert.ok(b.body.supporter.at > a.body.supporter.at);
  const list = await call(env, 'GET', '/zombi/supporters');
  assert.equal(list.body.supporters.length, 1);
  assert.equal(list.body.supporters[0].handle, 'second');
  assert.equal((await env.REGISTRY_KV.list({ prefix: 'zombi:t:' })).keys.length, 1, 'the old index entry is gone');
  const c = await call(env, 'POST', '/zombi/support', signed(w));
  assert.equal(c.body.supporter.handle, null, 'signing without a handle clears it');
});

for (const withCount of [true, false]) {
  test(`pagination is newest first and the count is right (${withCount ? 'KV count()' : 'kept counter'})`, async () => {
    const env = makeEnv({ withCount }), ws = Array.from({ length: 7 }, (_, i) => wallet('p' + i));
    for (const w of ws) { assert.equal((await call(env, 'POST', '/zombi/support', signed(w))).status, 200); await new Promise((r) => setTimeout(r, 3)); }
    // the first one signs again and moves to the top
    await call(env, 'POST', '/zombi/support', signed(ws[0], { handle: 'again' }));
    const want = [ws[0], ...ws.slice(1).reverse()].map((w) => checksum(w.address));
    const got = [];
    let cursor = null, pages = 0;
    do {
      const r = await call(env, 'GET', `/zombi/supporters?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      assert.equal(r.status, 200);
      assert.equal(r.body.count, 7);
      assert.ok(r.body.supporters.length <= 3);
      got.push(...r.body.supporters.map((s) => s.address));
      cursor = r.body.cursor; pages++;
    } while (cursor && pages < 10);
    assert.deepEqual(got, want);
    assert.equal(pages, 3);
    for (const bad of ['0', '201', 'x', '1.5']) assert.equal((await call(env, 'GET', `/zombi/supporters?limit=${bad}`)).status, 400, bad);
    assert.equal((await call(env, 'GET', '/zombi/supporters?limit=200')).body.supporters.length, 7);
  });
}

test('CORS: only the Tacit origins are named, and preflight is answered', async () => {
  const env = makeEnv();
  for (const o of ZOMBI_ORIGINS) {
    const r = await call(env, 'GET', '/zombi/supporters', undefined, { origin: o });
    assert.equal(r.headers.get('Access-Control-Allow-Origin'), o);
    assert.equal(r.headers.get('Vary'), 'Origin');
  }
  assert.deepEqual(ZOMBI_ORIGINS, ['https://tacit.finance', 'https://www.tacit.finance', 'https://tacit-ioq0.onrender.com']);
  // ALLOWED_ORIGINS is '*' in this env, and still another origin is not allowed here
  const evil = await call(env, 'GET', '/zombi/supporters', undefined, { origin: 'https://evil.example' });
  assert.equal(evil.headers.get('Access-Control-Allow-Origin'), 'https://tacit.finance');
  const pre = await worker.fetch(new Request('https://api.tacit.finance/zombi/support', { method: 'OPTIONS', headers: { Origin: 'https://www.tacit.finance', 'Access-Control-Request-Method': 'POST' } }), env, ctx);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), 'https://www.tacit.finance');
  assert.match(pre.headers.get('Access-Control-Allow-Methods'), /POST/);
  assert.match(pre.headers.get('Access-Control-Allow-Headers'), /Content-Type/);
  const err = await call(env, 'POST', '/zombi/support', { chain: 'eth' }, { origin: 'https://tacit-ioq0.onrender.com' });
  assert.equal(err.status, 400);
  assert.equal(err.headers.get('Access-Control-Allow-Origin'), 'https://tacit-ioq0.onrender.com');
});

test('one connection is limited per day with a 429', async () => {
  const env = { ...makeEnv(), ZOMBI_DAILY_LIMIT: '3' }, w = wallet('rl');
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await call(env, 'POST', '/zombi/support', signed(w), { ip: '203.0.113.9' })).status);
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  assert.equal((await call(env, 'POST', '/zombi/support', signed(w), { ip: '203.0.113.10' })).status, 200, 'another connection is not limited');
});

// Counters under a burst (worker/src/kv-counter.js): the connection's own limit holds exactly when requests arrive together, and the day's places are taken by
// signatures that verify, not by junk.
test('a burst from one connection cannot all pass the limit: exactly the limit reaches validation, the rest get 429', async () => {
  const env = { ...makeEnv(), ZOMBI_DAILY_LIMIT: '3' };
  const codes = await Promise.all(Array.from({ length: 20 }, () => call(env, 'POST', '/zombi/support', { chain: 'eth' }, { ip: '203.0.113.50' }).then((r) => r.status)));
  assert.equal(codes.filter((c) => c === 429).length, 17, JSON.stringify(codes));
  assert.equal(codes.filter((c) => c === 400).length, 3, 'three get as far as being read, and refused as malformed');
});

test('the day\'s places are taken by signatures that verify: junk from many connections does not use them up', async () => {
  const env = { ...makeEnv(), ZOMBI_GLOBAL_DAILY_LIMIT: '2' };
  // fifty junk requests from fifty connections, each refused for what it is
  const junk = await Promise.all(Array.from({ length: 50 }, (_, i) => call(env, 'POST', '/zombi/support', { chain: 'eth', address: '0x' + '11'.repeat(20), message: 'x', signature: '0x00' }, { ip: `203.0.113.${i + 1}` }).then((r) => r.status)));
  assert.ok(junk.every((c) => c === 400), JSON.stringify([...new Set(junk)]));
  // and the two places are still there for real signatures
  const r = [];
  for (const seed of ['p1', 'p2', 'p3']) r.push((await call(env, 'POST', '/zombi/support', signed(wallet(seed)), { ip: '198.51.100.201' })).status);
  assert.deepEqual(r, [200, 200, 429], 'two verified signatures fit, the third is told the roll call is full');
  const full = await call(env, 'POST', '/zombi/support', signed(wallet('p4')), { ip: '198.51.100.202' });
  assert.match(full.body.error, /roll call is full/);
});

test('verified signatures arriving together take no more places than the day has', async () => {
  const env = { ...makeEnv(), ZOMBI_GLOBAL_DAILY_LIMIT: '4', ZOMBI_DAILY_LIMIT: '100' };
  const codes = await Promise.all(Array.from({ length: 12 }, (_, i) => call(env, 'POST', '/zombi/support', signed(wallet('b' + i)), { ip: `192.0.2.${i + 1}` }).then((r) => r.status)));
  assert.equal(codes.filter((c) => c === 200).length, 4, JSON.stringify(codes));
  const list = await call(env, 'GET', '/zombi/supporters', undefined);
  assert.equal(list.body.count, 4, 'and the list has four, with a count that agrees');
});
