// The real points service (src/points-indexer.js) on a temporary database, with a node of its own to ask: what /claim answers with and without its
// chain read, when the node is down, what /points/<address>/days lists after the program has ended, and that /health reports the loop's holds.
// Not part of the automatic tests (it starts the service and waits out the ten-second claim cache); run it after changing those routes:
//   node worker-relay/tests/points-claim-http.mjs
// The service's Ethereum RPC is a local server that answers only the distributor's claimed(address) and refuses everything else, and every other
// RPC points at a dead local port, so nothing reaches the network and the loop's scanners fail at once and go to sleep.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { encodeFunctionData, getAddress } from 'viem';
import { openStore } from '../src/lib/points-store.js';

const PORT = 18300 + Math.floor(Math.random() * 300), NODE = PORT + 400;
const DAY = 86400, today = Math.floor(Date.now() / 1000 / DAY);
const A = getAddress('0x' + 'a1'.repeat(20)), NOBODY = getAddress('0x' + 'c3'.repeat(20)), DIST = getAddress('0x' + 'd4'.repeat(20));
const CLAIMED_ABI = [{ type: 'function', name: 'claimed', stateMutability: 'view', inputs: [{ name: 'account', type: 'address' }], outputs: [{ type: 'uint256' }] }];
const callFor = (a) => encodeFunctionData({ abi: CLAIMED_ABI, functionName: 'claimed', args: [a] }).toLowerCase();

// the node: claimed(A) = 300, anything else refused
const node = { reads: 0, down: false, claimed: 300n };
const rpc = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (node.down) { res.statusCode = 503; res.end('down'); return; }
    const one = (q) => {
      if (q.method === 'eth_chainId') return { jsonrpc: '2.0', id: q.id, result: '0x1' };
      if (q.method === 'eth_call' && String(q.params?.[0]?.to).toLowerCase() === DIST.toLowerCase() && String(q.params?.[0]?.data).toLowerCase() === callFor(A)) {
        node.reads += 1;
        return { jsonrpc: '2.0', id: q.id, result: `0x${node.claimed.toString(16).padStart(64, '0')}` };
      }
      return { jsonrpc: '2.0', id: q.id, error: { code: -32601, message: `not served here: ${q.method}` } };
    };
    let q; try { q = JSON.parse(body); } catch { res.statusCode = 400; res.end(); return; }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(Array.isArray(q) ? q.map(one) : one(q)));
  });
});
await new Promise((r) => rpc.listen(NODE, '127.0.0.1', r));

// the database: A has 1000 published and a proof; a program of 21 days that began 30 days ago, A active on its day 5 and again three days ago
const dir = mkdtempSync(join(tmpdir(), 'points-claim-'));
const db = join(dir, 'p.db');
const startDay = today - 30, programDays = 21, lastDay = startDay + programDays - 1;
{
  const store = openStore(db);
  store.savePublishedClaims({ [A.toLowerCase()]: { address: A, cumulativeAmount: '1000', proof: ['0x' + '11'.repeat(32), '0x' + '22'.repeat(32)] } });
  let n = 0;
  const dep = (day, points) => ({ txHash: '0x' + (++n).toString(16).padStart(64, '0'), blockNumber: n, blockTime: day * DAY + 100 + n, depositor: A, amountWei: '10000000000000000', priorDepositCount: 0, points, activity: 'evmpooldeposit', chainId: 8453 });
  store.recordDeposit(dep(startDay + 4, 300));
  store.recordDeposit(dep(lastDay, 120));
  store.recordDeposit(dep(today - 3, 50));
  store.recordDeposit(dep(today, 70));
  store.saveSettleState({ lastSettledDay: lastDay });
}
const DEAD = 'http://127.0.0.1:9';
const env = {
  ...process.env, PORT: String(PORT), POINTS_DB_PATH: db, RPC_URL: `http://127.0.0.1:${NODE}`, RPC_URLS_FALLBACK: DEAD, BASE_RPC_URL: DEAD, ROBINHOOD_RPC_URL: DEAD,
  POINTS_START_BLOCK: '99999999', POINTS_POLL_SECS: '3600', POINTS_READ_CACHE_MS: '0', POINTS_DISTRIBUTOR_ADDR: DIST,
  POINTS_PROGRAM_START_SEC: String(startDay * DAY), POINTS_PROGRAM_DAYS: String(programDays),
};
for (const k of ['POINTS_ROOT_SETTER_KEY', 'POINTS_HOLDING', 'POINTS_TASKS_BUDGET_WEI', 'POINTS_MINE_FEED', 'POINTS_CEREMONY_FEED', 'POINTS_STARFISH_RPC_URL']) delete env[k];
const child = spawn(process.execPath, ['src/points-indexer.js'], { cwd: new URL('..', import.meta.url).pathname, env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (x) => { out += x; }); child.stderr.on('data', (x) => { out += x; });
const timed = async (p) => { const t = performance.now(); const r = await fetch(`http://127.0.0.1:${PORT}${p}`); const j = await r.json(); return { j, ms: performance.now() - t, status: r.status }; };
const get = async (p) => (await timed(p)).j;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const ok = (m) => { n += 1; console.log(`ok - ${m}`); };
try {
  let up = false;
  for (let i = 0; i < 80 && !up && child.exitCode === null; i++) { await sleep(500); up = /http listening/.test(out); }
  assert.ok(up, `the service did not start:\n${out.slice(-1500)}`);

  const proof = ['0x' + '11'.repeat(32), '0x' + '22'.repeat(32)];
  const full = await get(`/claim/${A}`);
  assert.deepEqual(full, { address: A, distributor: DIST, cumulativeAmount: '1000', claimedWei: '300', unclaimedWei: '700', proof });
  assert.equal(node.reads, 1, 'one call to the node, for the distributor\'s claimed(address)');
  await get(`/claim/${A}`); await get(`/claim/${A.toLowerCase()}`);
  assert.equal(node.reads, 1, 'asked again within ten seconds, in any letter case: no second call');
  ok('/claim for an address with a published amount: proof, claimed as the distributor has it, and what is left');

  const bare = await get(`/claim/${A}?chain=0`);
  assert.deepEqual(bare, { address: A, distributor: DIST, cumulativeAmount: '1000', claimedWei: null, unclaimedWei: null, proof });
  assert.deepEqual(await get(`/claim/${A}?chain=1`), full, 'only chain=0 leaves the read out');
  ok('/claim?chain=0: the proof alone, the two amounts that need the chain null');

  const none = await timed(`/claim/${NOBODY}`);
  assert.deepEqual(none.j, { address: NOBODY, distributor: DIST, cumulativeAmount: '0', claimedWei: '0', unclaimedWei: '0', proof: null });
  const before = out.length;
  for (let i = 0; i < 20; i++) await get(`/claim/0x${String(i + 1).padStart(40, '0')}`);
  assert.equal(node.reads, 1, 'no call to the node for an address with nothing published');
  assert.doesNotMatch(out.slice(before), /\/claim/, 'and nothing logged about them');
  ok(`/claim for an address with nothing published: answered without the node (${none.ms.toFixed(0)} ms)`);

  const days = await get(`/points/${A}/days`);
  assert.equal(days.today, today);
  assert.equal(days.startDay, startDay);
  assert.equal(days.programDays, programDays);
  assert.equal(days.lastSettledDay, lastDay);
  assert.deepEqual(days.days.map((d) => d.day), [lastDay, startDay + 4], 'the program\'s days, newest first');
  assert.ok(days.days.every((d) => d.settled && d.day <= lastDay), 'nothing after the program\'s last day is listed');
  assert.deepEqual(days.days.map((d) => d.points), [120, 300]);
  assert.match(out, /points by day: 21 settled day\(s\) split in \d+ s/, 'the settled days were split when the service started, not by this request');
  ok('/points/<address>/days lists the program\'s days and stops at its last one, from days split when the service started');

  const h = await get('/health');
  assert.equal(h.ok, true);
  assert.deepEqual(Object.keys(h.loop), ['sinceSec', 'minMs', 'holds', 'worstMs', 'recent']);
  assert.equal(h.loop.minMs, 500);
  assert.ok(Array.isArray(h.loop.recent) && h.loop.recent.every((r) => typeof r.ms === 'number' && Array.isArray(r.routes)));
  assert.doesNotMatch(JSON.stringify(h.loop), /0x[0-9a-fA-F]{8}/, 'no address in it');
  ok(`/health reports the loop's holds (${h.loop.holds} since the start, the longest ${h.loop.worstMs} ms)`);

  // the node goes down: after the ten seconds, the last amount read stands in
  node.down = true;
  await sleep(10_500);
  const mark = out.length;
  const stale = await get(`/claim/${A}`);
  assert.deepEqual(stale, full, 'the last amount read, not 0 claimed');
  assert.match(out.slice(mark), /\/claim: the distributor could not be read \(.*\); answered with the last amount read/);
  assert.doesNotMatch(out.slice(mark).split('\n').filter((l) => /\/claim:/.test(l)).join('\n'), new RegExp(A.slice(2, 12), 'i'), 'the log line does not carry the address');
  node.down = false; node.claimed = 1000n;
  await sleep(10_500);
  assert.deepEqual(await get(`/claim/${A}`), { ...full, claimedWei: '1000', unclaimedWei: '0' }, 'and it follows the distributor again once the node is back');
  ok('with the node down /claim answers with the last amount read, and with the true one once it is back');

  console.log(`\n${n} points-claim-http checks passed`);
} catch (err) {
  console.error(err);
  console.error('--- service log (tail) ---\n' + out.slice(-2500));
  process.exitCode = 1;
} finally {
  child.kill('SIGKILL');
  rpc.close();
  rmSync(dir, { recursive: true, force: true });
}
