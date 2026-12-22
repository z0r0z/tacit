// The real points service (src/points-indexer.js) with the Starfish bucket on, off, and on without the Starfish points it reads; and, for `ab`, the service as it was before
// the bucket (git archive of BASE_REV, default a65f8eca3) against this one with the bucket's settings unset, on copies of one seeded database: /rewards, /claim, /leaderboard
// and the Starfish read routes must answer the same, and so must every table. Not part of the automatic tests (it starts the service); run it after changing how the bucket
// is wired:
//   node worker-relay/tests/points-sfbucket-http.mjs [on|off|nostarfish|ab]
// Every chain RPC points at a dead local port, so nothing reaches the network, and the main loop never gets as far as the bucket's cycle (tests/points-sfbucket.test.mjs runs
// that over the real Starfish rules; tools/points-s2-sfbucket-proof.mjs runs it on a fork, to a claim): what is checked is that it starts, and what it shows.
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, symlinkSync, existsSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { openStore } from '../src/lib/points-store.js';
import { build as buildMerkleTree, rewardEntries } from '../src/lib/points-merkle.js';

const mode = process.argv[2] || 'on', BASE_REV = process.env.BASE_REV || 'a65f8eca3';
const repo = new URL('../..', import.meta.url).pathname.replace(/\/$/, ''), relay = join(repo, 'worker-relay');
const today = Math.floor(Date.now() / 86400e3), DAY = 86400, TAC = 10n ** 18n;
const A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20), C = '0x' + 'c3'.repeat(20), BOT = '0x' + 'ee'.repeat(20);
const root = mkdtempSync(join(tmpdir(), 'points-sfbucket-'));
const children = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (...x) => console.log('ok -', ...x);

// What season 1 holds at some moment: points rows, adjustments of other campaigns, a settled day and the tree that was published, with its proofs.
function seed(path) {
  const store = openStore(path), t0 = (today - 5) * DAY;
  for (const [i, who, points] of [[1, A, 120.5], [2, B, 44.25], [3, A, 7]]) {
    store.recordDeposit({ txHash: '0x' + String(i).repeat(64), blockNumber: 100 + i, blockTime: t0 + i, depositor: who, amountWei: String(TAC), priorDepositCount: 0, points, activity: 'wrap' });
  }
  store.applyAdjustment({ id: `lp:day:${today - 6}:${A}`, address: A, wei: 5n * TAC });
  store.applyAdjustment({ id: `pm:day:${today - 6}:${C}`, address: C, wei: 2n * TAC });
  const tree = buildMerkleTree(rewardEntries(store.allRewards()));
  store.savePublishedClaims(tree.claims);
  store.saveSettleState({ lastSettledDay: today - 6, publishedRoot: tree.root, publishedTotalWei: tree.totalWei });
  store.db.pragma('wal_checkpoint(TRUNCATE)');
  store.db.close();
  return tree;
}

// The service as it was before the bucket, from git, beside this checkout's worker/ and dapp/ (which the bucket does not touch) and its node_modules.
function baseline(dir) {
  mkdirSync(dir, { recursive: true });
  execSync(`git -C ${repo} archive ${BASE_REV} worker-relay/src worker-relay/package.json | tar -x -C ${dir}`);
  for (const d of ['worker', 'dapp', 'node_modules']) if (existsSync(join(repo, d))) symlinkSync(join(repo, d), join(dir, d));
  symlinkSync(join(relay, 'node_modules'), join(dir, 'worker-relay', 'node_modules'));
  return join(dir, 'worker-relay');
}

// one seeded file, copied for each service, so what differs between them is the code and the settings and never a timestamp
const seeded = join(root, 'seed.db');
seed(seeded);
let port = 18500 + Math.floor(Math.random() * 400);
function start(name, { cwd = relay, env: extra = {} }) {
  const PORT = port++, dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'p.db');
  copyFileSync(seeded, path);
  const env = {
    ...process.env, PORT: String(PORT), POINTS_DB_PATH: path, RPC_URL: 'http://127.0.0.1:9', RPC_URLS_FALLBACK: 'http://127.0.0.1:9', POINTS_START_BLOCK: '99999999', POINTS_POLL_SECS: '3600',
    POINTS_PROGRAM_START_SEC: String((today - 24) * DAY),
    ...extra,
  };
  const child = spawn('node', ['src/points-indexer.js'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const run = { name, PORT, path, child, out: '' };
  child.stdout.on('data', (x) => { run.out += x; }); child.stderr.on('data', (x) => { run.out += x; });
  children.push(child);
  return run;
}
async function up(run) {
  for (let i = 0; i < 120 && run.child.exitCode === null && !/http listening/.test(run.out); i++) await sleep(500);
  assert.ok(/http listening/.test(run.out), `${run.name} did not start:\n${run.out.slice(-1500)}`);
}
const get = async (run, p) => { const r = await fetch(`http://127.0.0.1:${run.PORT}${p}`); const text = await r.text(); let body; try { body = JSON.parse(text); } catch { body = text; } return { status: r.status, text, body }; };
const stop = async (run) => { run.child.kill('SIGKILL'); await sleep(300); };
// Every table's rows, whatever the file, to compare what two services wrote.
function tables(path) {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const names = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all().map((r) => r.name);
    return Object.fromEntries(names.map((n) => [n, db.prepare(`SELECT * FROM "${n}"`).all().map((r) => JSON.stringify(r, (k, v) => (typeof v === 'bigint' ? String(v) : v))).sort()]));
  } finally { db.close(); }
}
const schedule = `${today}:daily=222.22,cap=0.02;${today + 90}:off`;
const bucketEnv = { POINTS_SFBUCKET_SCHEDULE: schedule, POINTS_SFBUCKET_POCKET_WEI: String(20_000n * TAC), POINTS_SFBUCKET_END_SEC: String((today + 93) * DAY) };
const starfishEnv = { POINTS_STARFISH: '1', POINTS_STARFISH_EXCLUDE: BOT, POINTS_STARFISH_RPC_URL: 'http://127.0.0.1:9' };
const PROBES = [`/rewards`, `/claim/${A}`, `/claim/${B}`, `/claim/${C}`, `/claim/0x${'00'.repeat(19)}01`, `/leaderboard?limit=10`, `/starfish`, `/sfbucket`, `/sfbucket/day/1`, `/mine`];
const probe = async (run) => Object.fromEntries(await Promise.all(PROBES.map(async (p) => [p, await get(run, p)])));

try {
  if (mode === 'on') {
    const run = start('on', { env: { ...starfishEnv, ...bucketEnv } });
    await up(run);
    const v = (await get(run, `/sfbucket?address=${A}`)).body;
    assert.equal(v.enabled, true, JSON.stringify(v));
    assert.deepEqual(v.pocket, { totalWei: String(20_000n * TAC), creditedWei: '0', remainingWei: String(20_000n * TAC) });
    assert.deepEqual(v.terms, { fromDay: today, dailyWei: String(222_220n * TAC / 1000n), capWeiPerPoint: String(2n * TAC / 100n) });
    assert.deepEqual(v.next, { fromDay: today + 90, off: true }, 'it says when it ends');
    assert.equal(v.endSec, (today + 93) * DAY);
    assert.deepEqual(v.account, { address: A, creditedWei: '0' });
    assert.equal(v.lastPaidDay, null);
    assert.match(run.out, /Starfish bucket on: pocket 20000 TAC/, 'it says it started');
    assert.equal((await get(run, '/sfbucket/day/1')).body.error, 'no record for that day');
    ok('/sfbucket with the bucket on:', JSON.stringify({ pocket: v.pocket, terms: v.terms }));
    const rw = (await get(run, '/rewards')).body;
    const pk = (rw.pockets || []).find((p) => p.name === 'starfish');
    assert.deepEqual(pk, { name: 'starfish', endSec: (today + 93) * DAY, remainingWei: String(20_000n * TAC) }, `the funding report lists the pocket: ${JSON.stringify(rw.pockets)}`);
    ok('/rewards lists the pocket:', JSON.stringify(pk));
    const tb = tables(run.path);
    assert.deepEqual(tb.sfb_days, [], 'its table is there, and empty');
    assert.ok(!tb.reward_adjustments.some((r) => r.includes('"sf:')), 'nothing credited');
    ok('its table exists and nothing is credited while the ledger has read nothing');
  } else if (mode === 'nostarfish') {
    const run = start('nostarfish', { env: { ...bucketEnv } });
    await up(run);
    assert.match(run.out, /Starfish bucket not started: it pays from the Starfish points, which are off/);
    assert.doesNotMatch(run.out, /Starfish bucket on/);
    assert.equal((await get(run, '/sfbucket')).status, 404, 'no such route');
    assert.ok(!((await get(run, '/rewards')).body.pockets || []).some((p) => p.name === 'starfish'));
    assert.ok(!('sfb_days' in tables(run.path)), 'no table');
    ok('the bucket stays off, and says why, when the Starfish points are off');
  } else if (mode === 'off') {
    const run = start('off', { env: { ...starfishEnv } });
    await up(run);
    assert.equal((await get(run, '/sfbucket')).status, 404, 'no such route');
    assert.ok(!((await get(run, '/rewards')).body.pockets || []).some((p) => p.name === 'starfish'));
    assert.doesNotMatch(run.out, /Starfish bucket/);
    assert.ok(!('sfb_days' in tables(run.path)), 'no table');
    ok('with the bucket unset: no route, no pocket, no table, no line in the log');
  } else if (mode === 'ab') {
    // the same seeded database three times: the service before the bucket, this one with the bucket unset (both with the Starfish points on, as season 1 runs), and this one with it set
    const oldRelay = baseline(join(root, 'base'));
    assert.doesNotMatch(readFileSync(join(oldRelay, 'src', 'points-indexer.js'), 'utf8'), /sfbucket/i, `${BASE_REV} is from before the bucket`);
    assert.ok(!existsSync(join(oldRelay, 'src', 'lib', 'points-sfbucket.js')));
    const before = start('before', { cwd: oldRelay, env: { ...starfishEnv } });
    const off = start('off', { env: { ...starfishEnv } });
    const on = start('on', { env: { ...starfishEnv, ...bucketEnv } });
    await Promise.all([up(before), up(off), up(on)]);
    const [pb, po, pn] = [await probe(before), await probe(off), await probe(on)];
    // the answers say something: the seeded tree, its proofs and the adjustments are all there
    assert.equal(pb['/rewards'].status, 200); assert.equal(pb[`/claim/${A}`].status, 200);
    assert.equal(pb['/rewards'].body.adjustments.length, 2); assert.match(pb['/rewards'].body.publishedRoot, /^0x[0-9a-f]{64}$/);
    assert.equal(pb[`/claim/${A}`].body.cumulativeAmount, String(5n * TAC)); assert.ok(pb[`/claim/${A}`].body.proof.length > 0, 'the seeded tree answers claims with a proof');
    assert.equal(pb[`/claim/${B}`].body.cumulativeAmount, '0');
    for (const p of PROBES) { assert.equal(po[p].status, pb[p].status, p); assert.equal(po[p].text, pb[p].text, `${p}: bucket unset answers as the service did before the bucket existed`); }
    ok(`bucket unset == before the bucket: ${PROBES.length} routes (/rewards, /claim x4, /leaderboard, /starfish, /sfbucket, /sfbucket/day, /mine) answer byte for byte alike`);
    // with the bucket on, /rewards differs by its pocket and nothing else; every claim is the same
    const { pockets: pOn, ...rwOn } = pn['/rewards'].body, { pockets: pOff, ...rwOff } = po['/rewards'].body;
    assert.deepEqual(rwOn, rwOff);
    assert.deepEqual(pOn, [...pOff, { name: 'starfish', endSec: (today + 93) * DAY, remainingWei: String(20_000n * TAC) }]);
    for (const p of PROBES.filter((x) => x.startsWith('/claim') || x.startsWith('/leaderboard'))) assert.equal(pn[p].text, po[p].text, p);
    assert.equal(pn['/sfbucket'].status, 200); assert.equal(po['/sfbucket'].status, 404);
    ok('bucket set: /rewards differs by its pocket alone; claims and the leaderboard are the same');
    await Promise.all([stop(before), stop(off), stop(on)]);
    const [tb, to, tn] = [tables(before.path), tables(off.path), tables(on.path)];
    assert.deepEqual(to, tb, 'bucket unset: every table holds what it held before the bucket');
    const { sfb_days, ...rest } = tn;
    assert.deepEqual(sfb_days, []);
    assert.deepEqual(rest, to, 'bucket set: the same tables and rows, and its own empty one');
    // the tree built from each ledger
    const root_ = (path) => { const s = openStore(path); try { return buildMerkleTree(rewardEntries(s.allRewards())).root; } finally { s.db.close(); } };
    assert.equal(root_(off.path), root_(before.path)); assert.equal(root_(on.path), root_(before.path));
    ok('every table is the same, and so is the merkle root built from the ledger:', root_(off.path));
  } else throw new Error(`unknown mode ${mode}`);
} finally {
  for (const c of children) c.kill('SIGKILL');
  rmSync(root, { recursive: true, force: true });
}
