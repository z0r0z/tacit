// node --test ceremony-phase2/proxy/mirror.test.mjs: the mirror copies only files of the pinned, signed chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trustedFiles } from './mirror.mjs';

const t = JSON.parse(readFileSync(new URL('../../dapp/praxis/transcript.json', import.meta.url)));

test('the published transcript is trusted end to end', async () => {
  const { files, why } = await trustedFiles(t);
  assert.equal(why, null);
  assert.equal(files.length, 1 + t.receipts.length);
});

test('a receipt with a changed field, a broken link or another key stops the copy there', async () => {
  const forged = structuredClone(t);
  forged.receipts[0].name = 'Mallory';
  assert.match((await trustedFiles(forged)).why, /not signed/);
  assert.equal((await trustedFiles(forged)).files.length, 1);

  const unlinked = structuredClone(t);
  unlinked.receipts[0].prev_file_sha256 = '00'.repeat(32);
  assert.match((await trustedFiles(unlinked)).why, /does not link/);

  const other = structuredClone(t);
  other.coordinator_pubkey = '11'.repeat(32);
  assert.deepEqual((await trustedFiles(other)).files, []);
});

test('credits: one per 0x address, on its receipt day, only from signed receipts', async () => {
  const { dayTally, credited, addressOf } = await import('./credits.mjs');
  assert.equal(addressOf({ name: 'Tacit', handle: '@tacitfinance' }), null);
  assert.equal(addressOf({ name: 'x', handle: ' 0xAbCdEf0123456789abcdef0123456789ABCDEF01 ' }), '0xabcdef0123456789abcdef0123456789abcdef01');
  // the saved transcript's first receipt (name Tacit, handle @tacitfinance) has no address: it is never credited, and every credit is an address
  const real = await credited(t);
  assert.ok(real.every((c) => /^0x[0-9a-f]{40}$/.test(c.miner)) && !real.some((c) => c.index === t.receipts[0].index));
  const day = Math.floor(Date.parse(t.receipts[0].at) / 86_400_000);
  const tally = await dayTally(t, day, { nowMs: Date.now() });
  assert.ok(tally.over && tally.miners.every((m) => /^0x[0-9a-f]{40}$/.test(m.miner)));
  // a receipt whose handle was changed to an address no longer verifies, so it credits nothing
  const forged = structuredClone(t);
  forged.receipts[0].handle = '0x' + '11'.repeat(20);
  assert.deepEqual(await credited(forged), [], 'a changed receipt stops the chain there: nothing after it counts');
});

test('credits from a signed chain: the first contribution per address, its day, excluded addresses skipped', async () => {
  const { generateKeyPairSync, sign, createHash } = await import('node:crypto');
  const { signedBytes } = await import('../../dapp/praxis/receipt.js');
  const { dayTally } = await import('./credits.mjs');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
  const h = (s) => createHash('sha256').update(s).digest('hex');
  const base = { index: 17, sha256: h('base') };
  const A = '0x' + 'aa'.repeat(20), B = '0x' + 'bb'.repeat(20), HOUSE = '0x' + 'cc'.repeat(20);
  const rows = [[A, '2026-11-26T10:00:00Z'], [A, '2026-11-26T11:00:00Z'], [B, '2026-11-27T01:00:00Z'], [HOUSE, '2026-11-27T02:00:00Z']];
  let prev = base.sha256;
  const receipts = rows.map(([addr, at], i) => {
    const r = { index: 18 + i, name: 'someone', handle: addr, contribution_hash: h(String(i)), file_sha256: h(String(i)), prev_file_sha256: prev, at };
    r.signature = sign(null, Buffer.from(signedBytes(r)), privateKey).toString('hex');
    prev = r.file_sha256;
    return r;
  });
  const t = { base_index: 17, base_sha256: base.sha256, head_index: 21, head_sha256: prev, coordinator_pubkey: key, receipts };
  const d1 = Math.floor(Date.parse('2026-11-26T00:00:00Z') / 86_400_000);
  const opts = { key, base, exclude: [HOUSE], nowMs: Date.parse('2026-11-28T00:00:00Z') };
  assert.deepEqual(await dayTally(t, d1, opts), { day: d1, over: true, miners: [{ miner: A, proofs: 1, points: 100 }] });
  assert.deepEqual((await dayTally(t, d1 + 1, opts)).miners, [{ miner: B, proofs: 1, points: 100 }], 'B credited; HOUSE excluded; A not twice');
  assert.equal((await dayTally(t, d1 + 1, { ...opts, nowMs: Date.parse('2026-11-27T12:00:00Z') })).over, false, 'today is not over');
});

// --- phase 1 (ceremony-phase1/, BLS12-381 powers of tau): the same feed, from its own pins (CEREMONY=phase1 on the window)
// the live chain at its opening (GET /api/transcript, 12 Dec 2026, beacon plan left out): Tacit's own first contribution, no address
const P1 = { label: 'Tacit phase 1 (BLS12-381 powers of tau, 2^25)', base_index: 0, base_sha256: 'd38be0d2dd0fd23561fbd44c2e89e2a581f25e748250f0e3699ca7d47d5dae3f', head_index: 1, head_sha256: '009e790001be5f5055c677c4afedfb4a28bbfe9246dd5fc5d957c095e15d576c', coordinator_pubkey: '109b804e1e20c7800965130016dcb1550e0de087f6e032057ad822588ee621ab', receipts: [{ index: 1, name: 'Tacit (opening)', handle: '', contribution_hash: '009e790001be5f5055c677c4afedfb4a28bbfe9246dd5fc5d957c095e15d576c', file_sha256: '009e790001be5f5055c677c4afedfb4a28bbfe9246dd5fc5d957c095e15d576c', prev_file_sha256: 'd38be0d2dd0fd23561fbd44c2e89e2a581f25e748250f0e3699ca7d47d5dae3f', at: '2026-12-12T20:14:57Z', signature: '859ec9f1c8dd4d4d918625d01a4185015100ff5153a2573663fb0fd5c5f6a908393cf1a0a65794fec5e8ca53b83b5dac4916a519874e662696468e2bcd14a60b' }], closed: false };

test('phase 1: the live chain is trusted under its own pins, and not under the Praxis ones', async () => {
  const { CEREMONIES } = await import('./credits.mjs');
  const { PHASE1_KEY } = await import('../../dapp/prove/phase1.js');
  assert.equal(CEREMONIES.phase1.key, PHASE1_KEY);
  const { files, why } = await trustedFiles(P1, CEREMONIES.phase1.key, CEREMONIES.phase1.base);
  assert.equal(why, null);
  assert.equal(files.length, 2, 'the base and the signed opening receipt');
  assert.deepEqual((await trustedFiles(P1)).files, [], 'with the Praxis pins (the default) the phase-1 chain is no chain at all');
  const moved = structuredClone(P1);
  moved.base_sha256 = '00'.repeat(32);
  assert.deepEqual((await trustedFiles(moved, CEREMONIES.phase1.key, CEREMONIES.phase1.base)).files, [], 'a chain from another base is not the pinned one');
  const { dayTally } = await import('./credits.mjs');
  assert.deepEqual(await dayTally(P1, 20799, { ...CEREMONIES.phase1, nowMs: Date.parse('2026-12-13T01:00:00Z') }), { day: 20799, over: true, miners: [] }, 'the opening has no address: nobody is credited');
});

test('phase 1: a signed chain from phase1-0 credits the first contribution per address, on its day, excluded addresses skipped', async () => {
  const { generateKeyPairSync, sign, createHash } = await import('node:crypto');
  const { signedBytes } = await import('../../dapp/praxis/receipt.js');
  const { dayTally, credited } = await import('./credits.mjs');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
  const h = (s) => createHash('sha256').update(s).digest('hex');
  const base = { index: 0, sha256: h('phase1-0') };
  const A = '0x' + 'aa'.repeat(20), B = '0x' + 'bB'.repeat(20), HOUSE = '0x' + 'cc'.repeat(20);
  // the opening (no address), A by handle, A again, tacit-prover for B (its mining address as the handle), Tacit's own machine, a name that is an address
  const rows = [['Tacit (opening)', '', '2026-12-12T20:14:57Z'], ['alice', A, '2026-12-13T02:00:00Z'], ['alice again', A, '2026-12-13T05:00:00Z'],
    ['tacit-prover', B, '2026-12-13T09:00:00Z'], ['tacit-prover', HOUSE, '2026-12-13T10:00:00Z'], ['0x' + 'dd'.repeat(20), '@d', '2026-12-14T01:00:00Z']];
  let prev = base.sha256;
  const receipts = rows.map(([name, handle, at], i) => {
    const r = { index: 1 + i, name, handle, contribution_hash: h(`c${i}`), file_sha256: h(`f${i}`), prev_file_sha256: prev, at };
    r.signature = sign(null, Buffer.from(signedBytes(r)), privateKey).toString('hex');
    prev = r.file_sha256;
    return r;
  });
  const t = { base_index: 0, base_sha256: base.sha256, head_index: rows.length, head_sha256: prev, coordinator_pubkey: key, receipts };
  const opts = { key, base, exclude: [HOUSE.toUpperCase().replace('0X', '0x')], nowMs: Date.parse('2026-12-15T00:00:00Z') };
  assert.deepEqual((await credited(t, opts)).map((c) => c.index), [2, 4, 6], 'A once, B, and the address given as a name; the opening and HOUSE not');
  assert.deepEqual(await dayTally(t, 20800, opts), { day: 20800, over: true, miners: [{ miner: A, proofs: 1, points: 100 }, { miner: B.toLowerCase(), proofs: 1, points: 100 }] });
  assert.deepEqual((await dayTally(t, 20801, opts)).miners, [{ miner: '0x' + 'dd'.repeat(20), proofs: 1, points: 100 }]);
  assert.deepEqual((await dayTally(t, 20799, opts)).miners, []);
  // under the Praxis pins the same chain credits nobody: the window must run with CEREMONY=phase1
  assert.deepEqual(await credited(t, { exclude: [] }), []);
});

test('the window picks the ceremony\'s pins with CEREMONY, and refuses one it does not know', async (t) => {
  const { createServer } = await import('node:http');
  const { spawn } = await import('node:child_process');
  // a coordinator that serves the live phase-1 chain
  const coord = createServer((req, res) => {
    const body = req.url === '/api/transcript' ? P1 : req.url === '/api/head' ? { closed: false, index: 1, queue: 0, sha256: P1.head_sha256, size: 9663676793, url: '/f/phase1-1' } : null;
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }); res.end(JSON.stringify(body || { error: 'not found' }));
  });
  await new Promise((r) => coord.listen(0, '127.0.0.1', r));
  t.after(() => coord.close());
  const up = `http://127.0.0.1:${coord.address().port}`;
  const start = (env) => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const p = spawn(process.execPath, [new URL('./server.mjs', import.meta.url).pathname], { env: { PATH: process.env.PATH, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    const ready = new Promise((resolve) => { p.stdout.once('data', () => resolve('up')); p.once('exit', (c) => resolve(`exit ${c}`)); });
    t.after(() => p.kill());
    // stderr and stdout are two pipes: a line written before the server listens may be read after it says so
    const said = async (re) => { for (let i = 0; i < 40 && !re.test(err); i++) await new Promise((r) => setTimeout(r, 25)); return re.test(err); };
    return { port, ready, err: () => err, said };
  };
  const bad = start({ COORDINATOR_URL: up, CEREMONY: 'phase2' });
  assert.equal(await bad.ready, 'exit 1');
  assert.ok(await bad.said(/CEREMONY must be one of: praxis, phase1/));
  assert.equal(await start({ COORDINATOR_URL: 'final', CEREMONY: 'phase1' }).ready, 'up', 'the closed phase-1 record is served from ../final/phase1/ (final-bls.test.mjs)');
  const w = start({ COORDINATOR_URL: up, CEREMONY: 'phase1', COORDINATOR_KEY: P1.coordinator_pubkey, MIRROR_BUCKET: 'x' });
  assert.equal(await w.ready, 'up');
  const day = Math.floor(Date.now() / 86_400_000);
  const r = await fetch(`http://127.0.0.1:${w.port}/api/credits?day=${day}`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { day, over: false, miners: [] });
  assert.ok(await w.said(/MIRROR_BUCKET is ignored/));
  assert.doesNotMatch(w.err(), /pinned key/, 'the key it serves is the one it credits by');
  const c = await (await fetch(`http://127.0.0.1:${w.port}/api/coordinator`)).json();
  assert.equal(c.key, P1.coordinator_pubkey);
  const off = start({ COORDINATOR_URL: up, CEREMONY: 'phase1', COORDINATOR_KEY: 'ab'.repeat(32) });
  assert.equal(await off.ready, 'up');
  assert.ok(await off.said(/COORDINATOR_KEY is not the phase1 ceremony's pinned key/));
});

test('phase 2: the lock-key and pool-key windows have their own pins, empty until each chain starts, and an empty pin credits nobody', async () => {
  const { CEREMONIES, dayTally } = await import('./credits.mjs');
  const { WRAP_KEY, POOL_KEY } = await import('../../dapp/prove/phase1.js');
  assert.equal(CEREMONIES.wrap.key, WRAP_KEY);
  assert.equal(CEREMONIES.pool.key, POOL_KEY);
  for (const id of ['wrap', 'pool']) {
    const c = CEREMONIES[id];
    assert.equal(c.base.index, 0);
    assert.ok(c.base.sha256 === '' || /^[0-9a-f]{64}$/.test(c.base.sha256));
    if (c.key && c.base.sha256) continue;   // pinned: the live chain's own test belongs here then
    assert.deepEqual((await trustedFiles(P1, c.key, c.base)).files, [], `${id}: not pinned yet, no chain is trusted`);
    assert.deepEqual(await dayTally(P1, 20799, { ...c, nowMs: Date.parse('2026-12-13T01:00:00Z') }), { day: 20799, over: true, miners: [] });
  }
});
