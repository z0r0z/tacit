// Offline regressions for #90. Execute the actual worker handlers and the
// daemon's startup check with fake KV/fetch; no wallet, keys or broadcasts.
// Run: node --test tests/airdrop-announcement-availability.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import test from 'node:test';

const workerSource = readFileSync(new URL('../worker/src/index.js', import.meta.url), 'utf8');
const daemonSource = readFileSync(new URL('../fulfiller/auto-fulfil.mjs', import.meta.url), 'utf8');
const NOW = 1_800_000_000;
const ROOT = 'a'.repeat(64), TIP = 'b'.repeat(64), NEXT_TIP = 'c'.repeat(64);
const PUB = '02' + '11'.repeat(32);
const claim = { leaf_index: 7, tacit_pubkey: PUB, eth_sig: '22'.repeat(65) };
const announcement = { merkle_root: ROOT, issuer_pubkey: PUB, expires_at: NOW + 60 };

// These top-level functions end at an unindented brace. Extract their real
// bodies, rather than reproducing their checks in the test. Unrelated worker
// crypto/imports and the daemon's wallet boot are deliberately not executed.
function sourceFunction(name) {
  const match = workerSource.match(new RegExp('^(?:async )?function ' + name + '\\([^]*?^}', 'm'));
  assert.ok(match, 'missing worker function: ' + name);
  return match[0];
}
const names = ['handleAirdropClaimPost', 'handleAirdropClaimList', 'airdropClaimKey',
  'airdropClaimPrefix', 'airdropFundingKey', 'dropAnnounceKey', 'jsonResponse'];
const constants = ['AIRDROP_LEAF_INDEX_MAX', 'AIRDROP_CLAIM_TTL_SECONDS', 'AIRDROP_LIST_PAGE', 'AIRDROP_LIST_HARD_CAP']
  .map(name => {
    const match = workerSource.match(new RegExp('^const ' + name + ' = [^;]+;', 'm'));
    assert.ok(match, 'missing worker constant: ' + name);
    return match[0];
  }).join('\n');
function harness() {
  const values = new Map(), writes = [], reads = [];
  let rateCalls = 0, rateAllowed = true;
  const context = vm.createContext({ Response, Date: class extends Date { static now() { return NOW * 1000; } },
    _airdropRateLimit: async () => { rateCalls++; return { ok: rateAllowed, reason: 'test limit' }; },
    // what is checked about the claim itself (leaf under the root, signature by its address) is tests/airdrop-claim-verify.test.mjs; this file is about the queue
    _airdropCheckClaim: async () => ({ ok: true }),
  });
  vm.runInContext(constants + '\n' + names.map(sourceFunction).join('\n'), context);
  const kv = {
    async get(key, type) { reads.push(key); const value = values.get(key); return value == null ? null : type === 'json' ? JSON.parse(value) : value; },
    async put(key, value, opts) { writes.push({ key, value, opts }); values.set(key, value); },
    async delete(key) { writes.push({ key, deleted: true }); values.delete(key); },
    async list({ prefix }) { return { keys: [...values.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name })), list_complete: true }; },
  };
  return { context, values, writes, reads, kv,
    rateCalls: () => rateCalls,
    denyRate: () => { rateAllowed = false; },
    seedAnnouncement: (network, value = announcement) => values.set(context.dropAnnounceKey(network, ROOT), JSON.stringify(value)),
    post: (network, body = claim) => context.handleAirdropClaimPost(ROOT,
      new Request('https://worker.invalid/airdrops/' + ROOT + '/claims?network=' + network,
        { method: 'POST', body: JSON.stringify(body) }), { REGISTRY_KV: kv }, network, { 'Access-Control-Allow-Origin': '*' }),
    list: network => context.handleAirdropClaimList(ROOT, { REGISTRY_KV: kv }, network, {}),
  };
}

for (const network of ['mainnet', 'signet']) {
  for (const state of ['missing', 'expired', 'at-expiry']) {
    test(network + ': ' + state + ' announcement rejects the claim without writes or rate charges', async () => {
      const h = harness();
      if (state !== 'missing') h.seedAnnouncement(network, { ...announcement, expires_at: NOW - (state === 'expired' ? 1 : 0) });
      const before = [...h.values];
      const response = await h.post(network, { ...claim, funding_txids: [TIP] });
      assert.equal(response.status, state === 'missing' ? 404 : 410);
      const body = await response.json();
      assert.equal(body.code, state === 'missing' ? 'drop_unavailable' : 'drop_expired');
      assert.match(body.error, /issuer/i);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
      assert.deepEqual([...h.values], before);
      assert.equal(h.writes.length, 0, 'no claim, funding marker or announcement is changed');
      assert.equal(h.rateCalls(), 0);
    });
  }
  test(network + ': an active announcement accepts claims and preserves cumulative tips', async () => {
    const h = harness(); h.seedAnnouncement(network);
    assert.equal((await h.post(network, { ...claim, funding_txid: TIP })).status, 200);
    const response = await h.post(network, { ...claim, funding_txids: [TIP, NEXT_TIP] });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.claim.funding_txids, [TIP, NEXT_TIP]);
    assert.equal(body.claim.funding_txid, TIP);
    assert.equal(body.claim.network, network);
    assert.equal(h.rateCalls(), 2);
  });
  test(network + ': an unavailable drop keeps its old queue and tips, then resumes after re-announcement', async () => {
    const h = harness(); h.seedAnnouncement(network);
    await h.post(network, { ...claim, funding_txids: [TIP] });
    h.values.delete(h.context.dropAnnounceKey(network, ROOT)); // simulate native KV expiry
    const before = [...h.values];
    assert.equal((await h.post(network, { ...claim, funding_txids: [NEXT_TIP] })).status, 404);
    assert.deepEqual([...h.values], before);
    const listed = await (await h.list(network)).json();
    assert.equal(listed.count, 1);
    assert.deepEqual(listed.claims[0].funding_txids, [TIP]);
    h.seedAnnouncement(network);
    const resumed = await (await h.post(network, { ...claim, funding_txids: [NEXT_TIP] })).json();
    assert.equal(resumed.ok, true);
    assert.deepEqual(resumed.claim.funding_txids, [TIP, NEXT_TIP]);
  });
}

test('an announcement on the other network does not enable this queue', async () => {
  for (const network of ['mainnet', 'signet']) {
    const h = harness(); h.seedAnnouncement(network === 'mainnet' ? 'signet' : 'mainnet');
    assert.equal((await h.post(network)).status, 404);
    assert.equal(h.writes.length, 0);
  }
});

test('malformed claim bodies still fail validation before reading announcement state', async () => {
  const h = harness();
  assert.equal((await h.post('mainnet', { ...claim, eth_sig: 'bad' })).status, 400);
  assert.equal(h.reads.length, 0);
  assert.equal(h.rateCalls(), 0);
});

test('a failed announcement lookup cannot accept a claim or bind a tip', async () => {
  const h = harness();
  h.kv.get = async () => { throw new Error('KV unavailable'); };
  await assert.rejects(h.post('mainnet', { ...claim, funding_txids: [TIP] }), /KV unavailable/);
  assert.equal(h.writes.length, 0);
  assert.equal(h.rateCalls(), 0);
});

test('active drops retain rate limits and cross-leaf tip conflict checks', async () => {
  const h = harness(); h.seedAnnouncement('mainnet');
  assert.equal((await h.post('mainnet', { ...claim, funding_txids: [TIP] })).status, 200);
  assert.equal((await h.post('mainnet', { ...claim, leaf_index: 8, funding_txids: [TIP] })).status, 409);
  h.denyRate();
  const before = [...h.values];
  assert.equal((await h.post('mainnet')).status, 429);
  assert.deepEqual([...h.values], before);
});

// Run the real startup block in a child so process.exit(1) really terminates
// execution and cannot accidentally be swallowed by the block's catch clause.
const start = daemonSource.indexOf('// Treasury-pubkey ↔ announcement-issuer parity check.');
const end = daemonSource.indexOf('// ---- Load fulfilment state ----', start);
assert.ok(start >= 0 && end > start, 'daemon startup block moved');
function startup(status, issuer = PUB) {
  const script = `
    const WORKER_BASE = 'https://worker.invalid', NETWORK_NAME = 'mainnet';
    const drop = { merkle_root_hex: ${JSON.stringify(ROOT)} };
    const m = { wallet: { pub: ${JSON.stringify(PUB)} } };
    const bytesToHex = value => value;
    const log = (level, msg, extra = {}) => console.log(JSON.stringify({ level, msg, ...extra }));
    const fetch = async () => new Response(JSON.stringify({ drop: { issuer_pubkey: ${JSON.stringify(issuer)} } }), { status: ${status} });
    ${daemonSource.slice(start, end)}
    console.log('STARTUP_ACCEPTED');
  `;
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 5000 });
}
for (const status of [404, 410]) {
  test('fulfiller: HTTP ' + status + ' exits before processing the queue', () => {
    const result = startup(status);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.doesNotMatch(result.stdout, /STARTUP_ACCEPTED/);
    assert.match(result.stdout, status === 410 ? /expired/i : /no announcement/i);
    assert.match(result.stdout, /publish|announce/i);
  });
}
test('fulfiller: a matching active issuer passes, a mismatched issuer still stops', () => {
  const good = startup(200);
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /STARTUP_ACCEPTED/);
  const bad = startup(200, '03' + '33'.repeat(32));
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stdout, /STARTUP_ACCEPTED/);
});
