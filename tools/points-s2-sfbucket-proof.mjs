#!/usr/bin/env node
// Fork proof for the Starfish bucket (worker-relay/src/lib/points-sfbucket.js): the real indexer code, with the bucket switched on by its three settings, credits the
// Starfish depositors of the days its schedule pays, publishes the root to the real second PointsDistributor on a local fork of mainnet, and the depositors claim through the
// UI's own claim calldata.
//
//   node tools/points-s2-sfbucket-proof.mjs [--rpc <url>] [--only claim,unfunded,off] [--keep]      (a few minutes, mostly the public RPC's speed)
//
// Needs: anvil (foundry: on PATH or at ~/.foundry/bin/anvil), node 20+, and worker-relay/node_modules. --rpc is read through anvil's fork only, for state (default:
// https://ethereum-rpc.publicnode.com, then https://rpc.mevblocker.io). Nothing is sent to mainnet: every transaction goes to the local anvil.
// Exit code 0 only when every check passed. --keep leaves the temporary directory (the databases and each service's log) in place.
//
// What it does, on the fork only:
//   - impersonates the distributors' guardian (the ops multisig) to make a key generated at run time the second distributor's root setter and to fund it with TAC;
//   - builds a Starfish ledger with the real Starfish service (createStarfish, lib/points-starfish-service.js) over a made-up chain that serves its deposit, publish and cap
//     logs, up to the fork's head, so the ledger's rows are what the real rules (lib/points-starfish.js dayRows) make of those deposits. One of the depositors is on the
//     private exclusion list. The proof works out what each address should be paid, by its own integer arithmetic, from those rows;
//   - starts `node src/points-indexer.js` (unmodified) as a child process with POINTS_STARFISH=1 on that ledger, the first season's blueprint values, the fork's RPC, a
//     temporary database, a program start in the past (the real one, 2026-12-22, is still ahead), the run-time key and the bucket's settings. The child goes on reading
//     the fork from where the ledger stops, and the bucket credits each day of the schedule once it is over, from the ledger's rows;
//   - reads the service's /sfbucket, /rewards and /claim answers, checks the root on chain is the root of a tree built here from the expected credits, builds the claim
//     calldata with the UI's own encClaim and revert decoding (read out of dapp/points-tab.js), simulates it with eth_call from the claimant as the UI does, sends it,
//     and checks the TAC that moved.
// Scenarios: claim (credits, record per day, pocket and funding report, root on chain, claims, bad proofs, a restart that credits nothing twice), unfunded (a distributor
// that cannot cover the days still to settle holds the bucket's days whole; funded, they are paid), off (the same ledger and no settings: no credit, no pocket, no route,
// and the root is the one the ledger alone makes).
//
// What is not the real thing: the Starfish deposits. They are not made on the real Starfish chain: a made-up chain serves their logs to the real ledger code, which is
// then continued by the child against the fork (the fork's Starfish contract has no new events in those blocks). Nor are the days real: the schedule's days are the three
// that have just ended, not the season's own (2026-12-22 on). And the children run with a small preload (this same file, SFB_PROOF_SHIM=1) that wraps fetch: any host but the
// fork is refused and the explorer (Blockscout) answers an empty page. The indexer's own code is not touched. No private key is printed or written: keys are generated here and
// live in this process and its children's environment.

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, readFileSync, appendFileSync, existsSync, openSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';

const SELF = fileURLToPath(import.meta.url);
const ROOT = join(dirname(SELF), '..');

const OPS = '0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2';      // the ops multisig: both distributors' guardian
const TAC_TOKEN = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
const S2 = '0x6B310f010041d0865DC9b1bAbF83F8Cf6bA6eAe0';       // the second season's PointsDistributor
const TAC = 10n ** 18n, DAY = 86400, MICRO = 1_000_000n;
const lc = (s) => String(s).toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─────────────────────────────── the preload the children run with ───────────────────────────────
function installShim() {
  const realFetch = globalThis.fetch, allowHost = process.env.SHIM_ALLOW_HOST, seen = new Set();
  const said = (host, what) => { if (!seen.has(host)) { seen.add(host); console.log(`[shim] outbound ${host}: ${what}`); } };
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : (input?.url ?? String(input)));
    if (url.host === allowHost) { said(url.host, 'the local fork'); return realFetch(input, init); }
    if (/(^|\.)blockscout\.com$/.test(url.hostname)) {
      said(url.host, 'answered with an empty page');
      return new Response(JSON.stringify({ items: [], next_page_params: null }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    said(url.host, 'BLOCKED');
    throw new Error(`fork proof: a request to ${url.host} was blocked`);
  };
}

// ─────────────────────────────── the proof ───────────────────────────────
async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const only = opt('--only') ? new Set(opt('--only').split(',')) : null;
  const keep = args.includes('--keep');
  const want = (name) => !only || only.has(name);

  const require = createRequire(new URL('../worker-relay/package.json', import.meta.url));
  const V = require('viem');
  const VA = require('viem/accounts');
  const Database = require('better-sqlite3');
  const { openStore } = await import('../worker-relay/src/lib/points-store.js');
  const SF = await import('../worker-relay/src/lib/points-starfish.js');
  const SFS = await import('../worker-relay/src/lib/points-starfish-service.js');
  const { build: buildTree, rewardEntries } = await import('../worker-relay/src/lib/points-merkle.js');
  const { hashRecord } = await import('../worker-relay/src/lib/points-lp-record.js');

  let failures = 0;
  const check = (cond, msg, detail = '') => { if (!cond) failures++; console.log(`${cond ? 'ok  ' : 'FAIL'} - ${msg}${detail ? `  [${detail}]` : ''}`); return !!cond; };
  const note = (msg) => console.log(`      ${msg}`);

  // The UI's own claim code, read out of the dapp source (a change there that breaks this stops the proof rather than being worked around).
  const ui = (() => {
    const src = readFileSync(join(ROOT, 'dapp/points-tab.js'), 'utf8');
    const take = (re, what) => { const m = re.exec(src); if (!m) throw new Error(`dapp/points-tab.js: ${what} not found`); return m[0]; };
    const parts = [
      take(/const SEL_CLAIM = '[0-9a-f]{8}';/, 'SEL_CLAIM'), take(/const strip0x = [^\n]*\n/, 'strip0x'), take(/const word = [^\n]*\n/, 'word'),
      take(/const bytes32Word = [^\n]*\n/, 'bytes32Word'), take(/function encClaim\(cumulativeAmount, proof\) \{[\s\S]*?\n\}\n/, 'encClaim'),
      take(/const CLAIM_REVERTS = \{[\s\S]*?\n\};\n/, 'CLAIM_REVERTS'), take(/function decodeRevertReason\(err\) \{[\s\S]*?\n\}\n/, 'decodeRevertReason'),
    ];
    return new Function(`${parts.join('\n')}\nreturn { encClaim, decodeRevertReason, CLAIM_REVERTS, SEL_CLAIM };`)();
  })();

  // The first season's blueprint block: the scoring values the second season's service starts from (the second block is the first's with its own program and pockets).
  const blueprintEnv = (name) => {
    const text = readFileSync(join(ROOT, 'worker-relay/render.yaml'), 'utf8');
    const block = text.split('\n  - type: ').slice(1).find((b) => b.includes(`\n    name: ${name}\n`));
    if (!block) throw new Error(`${name} is not in worker-relay/render.yaml`);
    const env = {};
    for (const m of block.matchAll(/^ {6}- key: (\w+)[^\n]*\n\s+(value|sync): ([^\n]*)/gm)) {
      if (m[2] === 'sync') continue;
      const v = m[3].trim();
      env[m[1]] = v.startsWith('"') ? v.slice(1, v.indexOf('"', 1)) : v.replace(/\s+#.*$/, '').trim();
    }
    return env;
  };

  // ── the fork ──
  const work = mkdtempSync(join(tmpdir(), 'points-s2-sfbucket-proof-'));
  const procs = [];                       // every process this run started: stopped by pid at the end
  const stopAll = async () => {
    for (const p of procs.splice(0).reverse()) { try { p.kill('SIGTERM'); } catch { /* gone */ } await Promise.race([new Promise((r) => p.once('exit', r)), sleep(3000)]); if (p.exitCode === null) { try { p.kill('SIGKILL'); } catch { /* gone */ } } }
  };
  process.on('SIGINT', async () => { await stopAll(); process.exit(130); });
  const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); });
  const anvilBin = [process.env.ANVIL, ...String(process.env.PATH || '').split(':').map((d) => join(d, 'anvil')), join(homedir(), '.foundry/bin/anvil')].filter(Boolean).find((p) => existsSync(p));
  if (!anvilBin) throw new Error('anvil not found (install foundry, or set ANVIL=/path/to/anvil)');

  const upstreams = opt('--rpc') ? [opt('--rpc')] : ['https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'];
  let upstream = null;
  for (const u of upstreams) {
    try { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}', signal: AbortSignal.timeout(15000) }); if ((await r.json()).result) { upstream = u; break; } } catch { /* next */ }
  }
  if (!upstream) throw new Error(`no fork RPC answered (${upstreams.join(', ')})`);
  const anvilPort = await freePort();
  const LOCAL = `http://127.0.0.1:${anvilPort}`, LOCAL_HOST = `127.0.0.1:${anvilPort}`;
  const anvilLog = join(work, 'anvil.log');
  const anvilFd = openSync(anvilLog, 'a');
  const anvil = spawn(anvilBin, ['--fork-url', upstream, '--host', '127.0.0.1', '--port', String(anvilPort), '--no-rate-limit', '--retries', '8', '--timeout', '60000', '--silent'], { stdio: ['ignore', anvilFd, anvilFd] });
  procs.push(anvil);
  console.log(`fork of mainnet through ${new URL(upstream).host}; anvil pid ${anvil.pid} on ${LOCAL_HOST}; work dir ${work}`);

  let rpcId = 1;
  const rpc = async (method, params = []) => {
    const r = await fetch(LOCAL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }) });
    const j = await r.json();
    if (j.error) throw Object.assign(new Error(j.error.message), { data: j.error.data, code: j.error.code });
    return j.result;
  };
  for (let i = 0; i < 180; i++) { try { await rpc('eth_chainId'); break; } catch { if (anvil.exitCode !== null) throw new Error(`anvil exited (${anvil.exitCode}): ${readFileSync(anvilLog, 'utf8').slice(-400)}`); await sleep(500); } }

  try {
    const pub = V.createPublicClient({ transport: V.http(LOCAL), pollingInterval: 200 });
    const DIST_ABI = V.parseAbi([
      'function root() view returns (bytes32)', 'function totalAllocated() view returns (uint256)', 'function totalClaimed() view returns (uint256)', 'function claimed(address) view returns (uint256)',
      'function rootSetter() view returns (address)', 'function GUARDIAN() view returns (address)', 'function TOKEN() view returns (address)',
      'function verify(address,uint256,bytes32[]) view returns (bool)', 'function setRootSetter(address)',
      'event Claimed(address indexed account, uint256 amount, uint256 cumulativeAmount)',
    ]);
    const ERC20 = V.parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
    const rd = (address, functionName, ...a) => pub.readContract({ address, abi: DIST_ABI, functionName, args: a });
    const tacOf = (a) => pub.readContract({ address: TAC_TOKEN, abi: ERC20, functionName: 'balanceOf', args: [a] });
    const state = async (d) => ({ root: await rd(d, 'root'), total: await rd(d, 'totalAllocated'), claimed: await rd(d, 'totalClaimed'), held: await tacOf(d) });
    const tx = async (from, to, data) => {
      const hash = await rpc('eth_sendTransaction', [{ from, to, data, gas: '0x7a120' }]);
      for (let i = 0; i < 40; i++) { const r = await rpc('eth_getTransactionReceipt', [hash]); if (r) return r; await sleep(100); }
      throw new Error(`no receipt for ${hash}`);
    };
    const blockNo = async () => Number(BigInt(await rpc('eth_blockNumber')));
    const tac = (w) => `${V.formatUnits(w, 18)} TAC`;

    // ── accounts made now: the root setter, three depositors who will claim, and one the private list excludes ──
    const mk = () => { const pk = VA.generatePrivateKey(); return { pk, account: VA.privateKeyToAccount(pk) }; };
    const setter = mk(), accA = mk(), accB = mk(), accC = mk(), bot = mk();
    const A = lc(accA.account.address), B = lc(accB.account.address), C = lc(accC.account.address), BOT = lc(bot.account.address);
    const bigBal = '0x' + (1000n * TAC).toString(16);
    for (const a of [OPS, setter.account.address, accA.account.address, accB.account.address, accC.account.address]) await rpc('anvil_setBalance', [a, bigBal]);
    await rpc('anvil_impersonateAccount', [OPS]);

    // ── facts the proof stands on, read from the fork ──
    console.log('\n== the fork');
    check(lc(await rd(S2, 'GUARDIAN')) === lc(OPS) && lc(await rd(S2, 'TOKEN')) === lc(TAC_TOKEN), `the second distributor ${S2}: guardian is the ops multisig and the token is TAC`);
    const st2 = await state(S2);
    check(st2.root === '0x' + '0'.repeat(64) && st2.total === 0n && st2.held === 0n, 'it starts empty: root 0, nothing allocated, no TAC');
    note(`ops multisig holds ${tac(await tacOf(OPS))}`);
    {
      let r;
      const data = V.encodeFunctionData({ abi: DIST_ABI, functionName: 'setRootSetter', args: [setter.account.address] });
      try { r = await tx(OPS, S2, data); }
      catch (e) {
        if (!/code|sender/i.test(e.message)) throw e;
        await rpc('anvil_setCode', [OPS, '0x']); note('the multisig has code and the fork refused it as a sender: its code is cleared on the fork'); // EIP-3607
        r = await tx(OPS, S2, data);
      }
      check(r.status === '0x1' && lc(await rd(S2, 'rootSetter')) === lc(setter.account.address), 'fork: the second distributor\'s root setter is now the run-time key (set by the impersonated guardian)');
    }
    const fundDistributor = async (wei) => {
      const before = await tacOf(S2);
      const r = await tx(OPS, TAC_TOKEN, V.encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [S2, wei] }));
      const after = await tacOf(S2);
      if (r.status !== '0x1' || after - before !== wei) throw new Error(`funding ${S2} with ${wei} moved ${after - before}`);
    };

    // ── the Starfish ledger: the real service over a made-up chain, up to the fork's head ──
    // Days: the program (the bucket's first day, D0) is the third day back, so D0, D0+1 and D0+2 are over; the ledger began six days before D0; deposits land before and after D0.
    const todayDay = Math.floor(Date.now() / 86400e3), D0 = todayDay - 3, SFDAY = D0 - 6;
    const head = await rpc('eth_getBlockByNumber', ['latest', false]);
    const headBlock = Number(BigInt(head.number)), headTime = Number(BigInt(head.timestamp)), S = headBlock - 2000;
    const PARAMS = JSON.stringify({ minEth: 0.001, bonusScale: 4, bonusHalfEth: 50, startDay: SFDAY, rounds: { day: SFDAY + 1, ladder: [2, 1.75, 1.6, 1.5] }, startBlock: S, exitStartBlock: S });
    const P = SF.parseParams(PARAMS);
    const excluded = SFS.loadExcluded({ inline: BOT });
    const DEPOSITS = [
      { from: A, eth: 3, day: D0 - 5 }, { from: BOT, eth: 5, day: D0 - 5 }, { from: B, eth: 1, day: D0 }, { from: C, eth: 0.5, day: D0 + 1 }, { from: A, eth: 2, day: D0 + 1 },
    ];
    const w32 = (v) => BigInt(v).toString(16).padStart(64, '0');
    const topicOf = (a) => `0x${'0'.repeat(24)}${a.slice(2)}`;
    const e8 = (x) => BigInt(Math.round(x * 1e8));
    const depTopic = V.keccak256(V.toBytes('Deposited(bytes32,uint256,uint256,bytes32,address,address)'));
    const pubTopic = V.keccak256(V.toBytes('Published(uint256,bytes,(bytes,bytes,bytes32[],bytes32[],bytes,bytes,address[],bytes,bytes))'));
    const capsTopic = V.keccak256(V.toBytes('CapsSet(bytes32,uint256)'));
    const U64 = (1n << 64n) - 1n;
    const chainFor = () => {
      const blk = (day, off = 0) => S + (day - SFDAY) * 100 + off, time = (n) => (n === headBlock ? headTime : SFDAY * DAY + (n - S) * 864);
      const made = DEPOSITS.map((d, i) => ({ ...d, hash: `0x${w32(i + 1)}`, d: { asset: 1, shares: String(e8(d.eth)), amount: String(e8(d.eth)), body: `0x${w32(900 + i)}`, refund: d.from } }));
      const logs = made.map((m, i) => ({
        address: P.chain, blockNumber: `0x${blk(m.day, 1).toString(16)}`, logIndex: `0x${i.toString(16)}`, transactionHash: m.hash,
        topics: [depTopic, `0x${w32(1)}`, topicOf(m.from)], data: `0x${w32(m.d.shares)}${w32(m.d.amount)}${m.d.body.slice(2)}${w32(BigInt(m.d.refund))}`,
      }));
      const publish = (ms, day) => {
        const words = Array.from({ length: 18 }, () => w32(0));
        words[13] = w32((e8(1000) << 192n) | (e8(1000) << 128n));
        const lists = { leaves: '0x', memos: '0x', nullifiers: [], anchors: [], deposits: `0x${ms.map((m) => w32(1) + w32(m.d.shares) + m.d.body.slice(2) + w32(m.d.amount)).join('')}`, exits: '0x', refunds: ms.map((m) => m.d.refund), migrations: '0x', migrationTotals: '0x' };
        return {
          address: P.chain, blockNumber: `0x${blk(day, 2).toString(16)}`, logIndex: '0x0', topics: [pubTopic, `0x${w32(1)}`],
          data: V.encodeAbiParameters([{ type: 'bytes' }, { type: 'tuple', components: [
            { name: 'leaves', type: 'bytes' }, { name: 'memos', type: 'bytes' }, { name: 'nullifiers', type: 'bytes32[]' }, { name: 'anchors', type: 'bytes32[]' }, { name: 'deposits', type: 'bytes' },
            { name: 'exits', type: 'bytes' }, { name: 'refunds', type: 'address[]' }, { name: 'migrations', type: 'bytes' }, { name: 'migrationTotals', type: 'bytes' },
          ] }], [`0x${words.join('')}`, lists]),
        };
      };
      for (const day of [...new Set(made.map((m) => m.day))]) logs.push(publish(made.filter((m) => m.day === day), day));
      // the chain sets its first caps when it is made: 1,200 ETH of room, nothing else capped
      logs.push({ address: P.chain, blockNumber: `0x${blk(SFDAY, 0).toString(16)}`, logIndex: '0x0', topics: [capsTopic], data: `0x${w32((e8(1200) << 192n) | (U64 << 128n) | (U64 << 64n) | U64)}${w32(0)}` });
      return {
        getBlockNumber: async () => BigInt(headBlock + P.confirmations),
        getBlock: async ({ blockNumber }) => ({ timestamp: BigInt(time(Number(blockNumber))) }),
        getTransaction: async ({ hash }) => ({ from: made.find((m) => m.hash === hash).from, to: P.chain }),
        request: async ({ params: [q] }) => {
          const wanted = [].concat(q.topics?.[0] ?? []);
          return logs.filter((l) => Number(l.blockNumber) >= Number(q.fromBlock) && Number(l.blockNumber) <= Number(q.toBlock) && (!wanted.length || wanted.includes(l.topics[0])));
        },
      };
    };
    const seededStarfish = join(work, 'seed', 'points-starfish.db');
    mkdirSync(dirname(seededStarfish), { recursive: true });
    let events;
    {
      const db = new Database(seededStarfish);
      const svc = SFS.createStarfish({ db, client: chainFor(), params: P, excluded, chunk: 2000, nowSec: () => Math.floor(Date.now() / 1000) });
      await svc.cycle();
      events = svc.events();
      check(svc.cursor().block === headBlock && svc.cursor().time === headTime, 'the Starfish ledger has read to the fork\'s head', `block ${headBlock}`);
      check(events.deposits.length === DEPOSITS.length && events.blocks.length === 3 && events.caps.length === 1, 'and recorded the deposits, the publishes and the chain\'s first caps', `${events.deposits.length} deposits, ${events.blocks.length} publishes, ${events.caps.length} caps`);
      db.close();
    }
    const rowsOf = (day) => SF.dayRows({ ...events, params: P, excluded, day });
    const pointsOf = (rows, who) => rows.find((r) => r.address === who)?.points ?? 0;
    check(rowsOf(D0 - 1).length > 0 && pointsOf(rowsOf(D0 - 1), A) > 0 && pointsOf(rowsOf(D0), BOT) === 0 && pointsOf(rowsOf(D0), A) > 0, 'the ledger has rows before the season (A unlocks on D0-1) and none for the excluded address', `A ${pointsOf(rowsOf(D0), A)} points on D0`);

    // ── the bucket's terms and what they should pay: integer arithmetic of this proof's own ──
    const SCHEDULE = `${D0 - 2}:daily=222.22,cap=0.02;${D0 + 1}:daily=3,cap=0.05;${D0 + 2}:off`;
    const TERMS = (day) => (day >= D0 + 2 ? null : day >= D0 + 1 ? { daily: 3n * TAC, cap: 5n * TAC / 100n } : day >= D0 - 2 ? { daily: 22222n * TAC / 100n, cap: 2n * TAC / 100n } : null);
    const POCKET = 20_000n * TAC, END_SEC = (todayDay + 2) * DAY;
    const expectedDay = (day) => {
      const t = TERMS(day);
      if (!t || day < D0) return [];
      const rows = rowsOf(day).map((r) => ({ address: r.address, m: BigInt(Math.round(r.points * 1e6)) })).filter((r) => r.m > 0n);
      const total = rows.reduce((s, r) => s + r.m, 0n);
      return rows.map((r) => { const share = (t.daily * r.m) / total, ceil = (t.cap * r.m) / MICRO; return { address: r.address, wei: share < ceil ? share : ceil }; }).filter((c) => c.wei > 0n).sort((x, y) => (x.address < y.address ? -1 : 1));
    };
    const PAID_DAYS = [D0, D0 + 1];
    const expected = new Map();                                                    // address -> wei, over the days paid
    for (const day of PAID_DAYS) for (const c of expectedDay(day)) expected.set(c.address, (expected.get(c.address) ?? 0n) + c.wei);
    const expectedTotal = [...expected.values()].reduce((s, v) => s + v, 0n);
    const SEED_A = 7n * TAC;                                                       // what the ledger already owes A, from the same kind of adjustment the env's POINTS_LEDGER_ADJUSTMENTS makes
    const treeOf = (m) => buildTree(rewardEntries([...m].map(([address, v]) => ({ address, cumulativeWei: String(v) }))));
    const withSeed = new Map(expected); withSeed.set(A, (withSeed.get(A) ?? 0n) + SEED_A);
    console.log('\n== what the bucket should pay, worked out here from the ledger\'s rows');
    for (const day of [D0 - 1, D0, D0 + 1, D0 + 2]) {
      const t = TERMS(day), list = expectedDay(day), pts = rowsOf(day).reduce((s, r) => s + r.points, 0);
      note(`day ${day - D0 >= 0 ? `D0+${day - D0}` : `D0${day - D0}`}: ${pts.toFixed(2)} points, ${t ? `daily ${tac(t.daily)} cap ${tac(t.cap)}/point` : 'no terms'} -> ${day < D0 ? 'before the season: nothing' : list.length ? list.map((c) => `${c.address === A ? 'A' : c.address === B ? 'B' : c.address === C ? 'C' : '?'} ${V.formatUnits(c.wei, 18)}`).join(', ') : 'nothing'}`);
    }
    check(expectedDay(D0 - 1).length === 0 && rowsOf(D0 - 1).length > 0, 'the day before the season has rows and is paid nothing');
    const capBound = expectedDay(D0).length > 0 && expectedDay(D0).every((c) => c.wei === (TERMS(D0).cap * BigInt(Math.round(pointsOf(rowsOf(D0), c.address) * 1e6))) / MICRO);
    const shareBound = expectedDay(D0 + 1).length > 1 && expectedDay(D0 + 1).reduce((s, c) => s + c.wei, 0n) > TERMS(D0 + 1).daily - BigInt(expectedDay(D0 + 1).length);
    check(capBound && shareBound, 'D0 is bound by the cap (what it leaves stays in the pocket), D0+1 by the share (the whole day is paid, to within rounding)');

    // ── helpers for services ──
    await rpc('anvil_mine', ['0x50']);                                              // the ledger's scan keeps 64 blocks back: give it some to read after the head it was seeded to
    const programStart = D0 * DAY;
    const starfishEnv = { POINTS_STARFISH: '1', POINTS_STARFISH_PARAMS: PARAMS, POINTS_STARFISH_EXCLUDE: BOT };
    const bucketEnv = { POINTS_SFBUCKET_SCHEDULE: SCHEDULE, POINTS_SFBUCKET_POCKET_WEI: String(POCKET), POINTS_SFBUCKET_END_SEC: String(END_SEC) };
    const head0 = await blockNo();
    const startService = async (label, dir, { bucket = true } = {}) => {
      const port = await freePort();
      const logFile = join(work, `${label}.log`);
      const env = {
        PATH: process.env.PATH, HOME: process.env.HOME, SFB_PROOF_SHIM: '1', SHIM_ALLOW_HOST: LOCAL_HOST,
        ...blueprintEnv('tacit-points'),
        RPC_URL: LOCAL, BASE_RPC_URL: LOCAL, ROBINHOOD_RPC_URL: LOCAL,
        POINTS_DB_PATH: join(dir, 'points.db'), POINTS_STARFISH_DB_PATH: join(dir, 'points-starfish.db'), POINTS_START_BLOCK: String(head0),
        POINTS_PROGRAM_START_SEC: String(programStart), POINTS_DISTRIBUTOR_ADDR: S2, POINTS_ROOT_SETTER_KEY: setter.pk,
        POINTS_POLL_SECS: '2', POINTS_ROOT_MIN_INTERVAL_SECS: '1', POINTS_READ_CACHE_MS: '0', WEINAME_ENABLED: '0',
        ...starfishEnv, ...(bucket ? bucketEnv : {}), PORT: String(port),
      };
      const child = spawn(process.execPath, ['--import', pathToFileURL(SELF).href, 'src/points-indexer.js'], { cwd: join(ROOT, 'worker-relay'), env, stdio: ['ignore', 'pipe', 'pipe'] });
      procs.push(child);
      const lines = [];
      const onData = (d) => { for (const l of String(d).split('\n')) if (l.trim()) { lines.push(l); appendFileSync(logFile, `${l}\n`); } };
      child.stdout.on('data', onData); child.stderr.on('data', onData);
      const svc = {
        label, port, lines, child, dir,
        get: async (path) => { const r = await fetch(`http://127.0.0.1:${port}${path}`); const text = await r.text(); try { return { status: r.status, ...JSON.parse(text) }; } catch { return { status: r.status, text }; } },
        waitFor: async (re, ms = 180_000, from = 0) => {
          const t0 = Date.now();
          for (;;) {
            const hit = svc.lines.slice(from).find((l) => re.test(l));
            if (hit) return hit;
            if (child.exitCode !== null) throw new Error(`${label} exited (${child.exitCode}) while waiting for ${re}:\n${svc.lines.slice(-12).join('\n')}`);
            if (Date.now() - t0 > ms) throw new Error(`${label}: no line matching ${re} within ${ms / 1000}s; last lines:\n${svc.lines.slice(-12).join('\n')}`);
            await sleep(100);
          }
        },
        // polls a read until `ok(answer)` holds; with `soft`, a check that never holds returns the last answer, so the checks that follow say what was different
        until: async (path, ok, ms = 180_000, { soft = false } = {}) => {
          const t0 = Date.now();
          for (;;) {
            const a = await svc.get(path).catch(() => ({}));
            if (ok(a)) return a;
            if (child.exitCode !== null) throw new Error(`${label} exited (${child.exitCode}) while waiting for ${path}:\n${svc.lines.slice(-12).join('\n')}`);
            if (Date.now() - t0 > ms) {
              if (soft) { note(`${label}: ${path} did not reach what was expected within ${ms / 1000}s`); return a; }
              throw new Error(`${label}: ${path} never satisfied the check within ${ms / 1000}s: ${JSON.stringify(a).slice(0, 400)}\nlast lines:\n${svc.lines.slice(-8).join('\n')}`);
            }
            await sleep(500);
          }
        },
        stop: async () => { try { child.kill('SIGTERM'); } catch { /* gone */ } await Promise.race([new Promise((r) => child.once('exit', r)), sleep(3000)]); if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* gone */ } } },
        has: (re, from = 0) => svc.lines.slice(from).some((l) => re.test(l)),
      };
      for (let i = 0; i < 300 && !svc.has(/http listening/); i++) { if (child.exitCode !== null) throw new Error(`${label} did not start:\n${svc.lines.slice(-15).join('\n')}`); await sleep(200); }
      return svc;
    };
    // a scenario's directory: a points database holding what the ledger already owes A, and a copy of the Starfish ledger
    const prepare = (name) => {
      const dir = join(work, name);
      mkdirSync(dir, { recursive: true });
      copyFileSync(seededStarfish, join(dir, 'points-starfish.db'));
      const s = openStore(join(dir, 'points.db'));
      if (!s.applyAdjustment({ id: 'sfb-proof-seed-a', address: A, wei: SEED_A })) throw new Error('the seed adjustment was not applied');
      s.db?.close?.();
      return dir;
    };
    const snapshot = async () => rpc('evm_snapshot');
    const revert = async (id) => { if (!(await rpc('evm_revert', [id]))) throw new Error('evm_revert failed'); };
    let base = await snapshot();
    const reset = async () => { await revert(base); base = await snapshot(); };      // each scenario starts from the same fork state
    const publishedRoot = (line) => /published points root (0x[0-9a-f]{64}) \(([\d.,]+) TAC across (\d+) addresses\), tx (0x[0-9a-f]{64})/.exec(line);
    const sfAdjustments = (rw) => (rw.adjustments || []).filter((a) => a.id.startsWith('sf:')).map((a) => [a.id, a.address, BigInt(a.wei)]).sort((x, y) => (x[0] < y[0] ? -1 : 1));
    const expectedAdjustments = PAID_DAYS.flatMap((day) => expectedDay(day).map((c) => [`sf:day:${day}:${c.address}`, c.address, c.wei])).sort((x, y) => (x[0] < y[0] ? -1 : 1));
    const same = (x, y) => JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? String(v) : v)) === JSON.stringify(y, (k, v) => (typeof v === 'bigint' ? String(v) : v));

    // the UI's claim, step for step: read /claim, build the calldata with encClaim, simulate from the claimant, send
    const simulateAndSend = async (to, data, who, { send = true } = {}) => {
      let sim = { ok: true, message: null, revertData: null };
      try { await rpc('eth_call', [{ from: who.account.address, to, data }, 'latest']); }
      catch (e) { sim = { ok: false, message: ui.decodeRevertReason(e), revertData: e.data ?? null }; }
      if (!send || !sim.ok) return { sim, receipt: null };
      const wallet = V.createWalletClient({ account: who.account, transport: V.http(LOCAL) });
      const hash = await wallet.sendTransaction({ to, data, gas: 300000n });
      return { sim, receipt: await pub.waitForTransactionReceipt({ hash }) };
    };
    const uiClaim = async (svc, who) => {
      const resp = await svc.get(`/claim/${who.account.address}`);
      const data = ui.encClaim(BigInt(resp.cumulativeAmount), resp.proof);
      return { resp, data, ...(await simulateAndSend(resp.distributor, data, who)) };
    };
    // the funding report the pocket sits in: what the distributor holds and has paid, what the ledger owes, and what the bucket still has to credit
    const fundingCheck = async (svc, remainingWei) => {
      const rw = await svc.until('/rewards', (r) => r.funding && r.totalLedgerWei && BigInt(r.funding.ledgerWei ?? -1) === BigInt(r.totalLedgerWei));
      const f = rw.funding, held = await tacOf(S2), claimed = await rd(S2, 'totalClaimed'), headroom = held + claimed - BigInt(rw.totalLedgerWei);
      check(BigInt(f.heldWei) === held && BigInt(f.claimedWei) === claimed && BigInt(f.headroomWei) === headroom, '/rewards funding is what the chain says: held, claimed and the headroom over the ledger', `headroom ${tac(headroom)}`);
      check(BigInt(f.pocketsWei) === remainingWei, '/rewards funding counts the bucket\'s pocket as owed: pocketsWei is what is left of it', `${tac(BigInt(f.pocketsWei))}`);
      check(BigInt(f.headroomAfterPocketsWei) === (headroom > remainingWei ? headroom - remainingWei : 0n), '/rewards headroomAfterPocketsWei is the headroom less the pocket, as for the other pockets', `${tac(BigInt(f.headroomAfterPocketsWei))}`);
      return rw;
    };

    // ════════════════════════════════ claim ════════════════════════════════
    if (want('claim')) {
      console.log('\n== claim: the bucket credits the schedule\'s days, the root reaches the second distributor, depositors claim with the UI\'s calldata, a restart credits nothing twice');
      const dir = prepare('claim');
      await fundDistributor(3000n * TAC);
      let svc = await startService('claim', dir);
      note(`service on :${svc.port}; the second distributor holds ${tac(await tacOf(S2))}; the schedule is "${SCHEDULE}"`);
      check(svc.has(/Starfish bucket on: pocket 20000 TAC/) || Boolean(await svc.waitFor(/Starfish bucket on: pocket 20000 TAC/, 30_000)), 'the service says the bucket is on, with its 20,000 TAC pocket');
      const sfv = await svc.until('/starfish', (r) => Array.isArray(r.accounts) && r.accounts.length > 0);
      const who = (a) => sfv.accounts.find((x) => x.address === a);
      check(who(A) && who(B) && who(C) && !who(BOT), '/starfish (the ledger\'s own read route, in the child) lists the three depositors and not the excluded one', sfv.accounts.map((a) => `${a.address.slice(0, 8)}…`).join(' '));

      // the credits
      const sf = await svc.until('/sfbucket', (r) => r.enabled && r.lastPaidDay >= D0 + 1, 120_000, { soft: true });
      check(sf.lastPaidDay >= D0 + 1, 'the bucket has paid through D0+1 (the days after are off), on the service\'s own clock', `lastPaidDay ${sf.lastPaidDay} = D0+${sf.lastPaidDay - D0}`);
      const rw = await svc.until('/rewards', (r) => BigInt(r.totalLedgerWei) === expectedTotal + SEED_A, 60_000, { soft: true });
      const brief = (list) => list.map(([id, , w]) => `${id.slice(0, 12)}…${id.slice(-4)}=${V.formatUnits(w, 18)}`).join(' ');
      check(same(sfAdjustments(rw), expectedAdjustments), `/rewards lists exactly the credits worked out here: ${expectedAdjustments.length} credits, id sf:day:<day>:<address>, each to the wei`, same(sfAdjustments(rw), expectedAdjustments) ? brief(expectedAdjustments) : `expected ${brief(expectedAdjustments)}; got ${brief(sfAdjustments(rw))}`);
      check(!sfAdjustments(rw).some(([id]) => id.includes(BOT)) && !sfAdjustments(rw).some(([id]) => id.startsWith(`sf:day:${D0 - 1}:`) || id.startsWith(`sf:day:${D0 - 2}:`)), 'nothing for the excluded address, and nothing for a day before the season although the schedule starts two days earlier');
      check(BigInt(rw.totalLedgerWei) === expectedTotal + SEED_A, 'the ledger\'s total is the credits and the seeded 7 TAC, and nothing else (the daily pot has no wraps on the fork)', tac(BigInt(rw.totalLedgerWei)));
      for (const day of PAID_DAYS) {
        const rec = await svc.get(`/sfbucket/day/${day}`), want_ = expectedDay(day);
        const credits = (rec.record?.credits ?? []).map((c) => ({ address: c.address, wei: BigInt(c.wei) }));
        check(same(credits, want_) && rec.record?.terms?.dailyWei === String(TERMS(day).daily) && rec.record?.terms?.capWeiPerPoint === String(TERMS(day).cap), `/sfbucket/day/${day}: the terms in force and the credits are the ones worked out here`);
        const rowsSeen = (rec.record?.rows ?? []).map((r) => [r.address, r.points]), rowsWant = rowsOf(day).filter((r) => r.points > 0).map((r) => [r.address, r.points]);
        check(same(rowsSeen, rowsWant) && rec.sha256 === hashRecord(rec.record), `/sfbucket/day/${day}: the rows are the ledger's dayRows for the day, and the hash is the record's`, `${rowsSeen.length} address(es), ${String(rec.sha256).slice(0, 10)}…`);
      }
      check((await svc.get(`/sfbucket/day/${D0 - 1}`)).status === 404, 'a day before the season has no record');
      const after = await svc.get(`/sfbucket?address=${A}`);
      check(BigInt(after.pocket.creditedWei) === expectedTotal && BigInt(after.pocket.remainingWei) === POCKET - expectedTotal && BigInt(after.account.creditedWei) === (expected.get(A) ?? 0n), '/sfbucket: the pocket shows what was credited and what is left, and A\'s own credits', `credited ${tac(expectedTotal)}`);
      const pk = (rw.pockets || []).find((p) => p.name === 'starfish');
      check(pk && pk.endSec === END_SEC && BigInt(pk.remainingWei) === POCKET - expectedTotal, '/rewards lists the pocket as `starfish`, with its end and what is left of it', JSON.stringify(pk));
      await fundingCheck(svc, POCKET - expectedTotal);

      // the root
      const wantTree = treeOf(withSeed);
      const st = await (async () => { for (let i = 0; i < 240; i++) { const s = await state(S2); if (s.root === wantTree.root) return s; await sleep(500); } return state(S2); })();
      check(st.root === wantTree.root, 'on chain: the second distributor\'s root is the root of a tree built here from the expected credits and the seed (the ledger\'s own, by address)', st.root.slice(0, 18));
      check(st.total === expectedTotal + SEED_A && st.claimed === 0n, 'on chain: totalAllocated is the ledger\'s total, nothing claimed yet', tac(st.total));
      const rw2 = await svc.until('/rewards', (r) => r.publishedRoot === wantTree.root);
      check(rw2.publishedRoot === wantTree.root, '/rewards: the published root is that root');
      const publishedLines = svc.lines.filter((l) => publishedRoot(l)).length;

      // the claims
      const payers = [['A', accA, A], ['B', accB, B], ['C', accC, C]].filter(([, , a]) => withSeed.has(a));
      for (const [name, acc, addr] of payers) {
        const leaf = await svc.get(`/claim/${acc.account.address}`);
        check(BigInt(leaf.cumulativeAmount) === withSeed.get(addr) && lc(leaf.distributor) === lc(S2), `/claim for ${name}: the leaf is ${tac(withSeed.get(addr))} on the second distributor`);
        check(await rd(S2, 'verify', acc.account.address, BigInt(leaf.cumulativeAmount), leaf.proof), `the distributor's own verify() accepts ${name}'s leaf and proof`);
        const before = await tacOf(acc.account.address), distBefore = await tacOf(S2);
        const res = await uiClaim(svc, acc);
        const gained = (await tacOf(acc.account.address)) - before;
        check(res.sim.ok && res.receipt?.status === 'success' && gained === withSeed.get(addr) && distBefore - (await tacOf(S2)) === gained, `${name} claims with the UI's calldata: the simulation passes, the transaction succeeds, and ${tac(gained)} moves from the distributor`);
        if (name === 'A') {
          const again = await simulateAndSend(S2, res.data, acc, { send: false });
          check(!again.sim.ok && again.sim.revertData?.slice(0, 10) === V.toFunctionSelector('NothingOwed()'), 'claiming again with the same data reverts with NothingOwed', again.sim.message);
          const other = payers.find(([n]) => n === 'B');
          if (other) {
            const bLeaf = await svc.get(`/claim/${other[1].account.address}`);
            const stolen = await simulateAndSend(S2, ui.encClaim(BigInt(res.resp.cumulativeAmount), bLeaf.proof), acc, { send: false });
            check(!stolen.sim.ok && stolen.sim.revertData?.slice(0, 10) === V.toFunctionSelector('BadProof()'), 'another depositor\'s proof with A\'s amount reverts with BadProof', stolen.sim.message);
          }
        }
      }
      const botLeaf = await svc.get(`/claim/${bot.account.address}`);
      check(botLeaf.cumulativeAmount === '0' && botLeaf.proof === null, 'the excluded address has no leaf');
      const fin = await state(S2);
      check(fin.claimed === expectedTotal + SEED_A, 'every leaf is paid: totalClaimed is the total', tac(fin.claimed));

      // a restart: nothing is credited twice, nothing changes, no new root
      const before = { adj: sfAdjustments(await svc.get('/rewards')), rec: await Promise.all(PAID_DAYS.map((d) => svc.get(`/sfbucket/day/${d}`))), view: await svc.get('/sfbucket'), lines: publishedLines };
      await svc.stop();
      svc = await startService('claim-restart', dir);
      await svc.waitFor(/Starfish bucket on: pocket 20000 TAC/, 60_000);
      await sleep(15_000);                                                                   // several of its 2-second cycles, with the ledger scanning on
      const sfAfter = await svc.get('/sfbucket'), rwAfter = await svc.get('/rewards');
      check(same(sfAdjustments(rwAfter), before.adj) && BigInt(rwAfter.totalLedgerWei) === expectedTotal + SEED_A, 'after a restart the credits are the same, to the wei, and the ledger\'s total is unchanged');
      check(sfAfter.lastPaidDay === before.view.lastPaidDay && BigInt(sfAfter.pocket.creditedWei) === expectedTotal, 'and the pocket and the last day paid are unchanged', `lastPaidDay ${sfAfter.lastPaidDay}`);
      const recAfter = await Promise.all(PAID_DAYS.map((d) => svc.get(`/sfbucket/day/${d}`)));
      check(recAfter.every((r, i) => r.sha256 === before.rec[i].sha256), 'each paid day\'s record has the same hash after the restart');
      check(!svc.has(/Starfish bucket day \d+:/) && !svc.lines.some((l) => publishedRoot(l)), 'the restarted service logged no credit and published no root', `${svc.lines.filter((l) => /Starfish bucket/.test(l)).length} bucket line(s)`);
      note(`Starfish ledger in the child, after the restart: ${JSON.stringify((await svc.get('/starfish')).scannedToBlock)} blocks read (the fork's head is ${await blockNo()})`);
      const out = [...new Set(svc.lines.filter((l) => /^\[shim\] outbound /.test(l)).map((l) => l.replace('[shim] outbound ', '')))];
      note(`outbound hosts the service reached for: ${out.join(' | ')}`);
      await svc.stop();
      await reset();
    }

    // ════════════════════════════════ unfunded ════════════════════════════════
    // The bucket must never be what holds the daily pot back: while the distributor cannot cover the days still to settle after a day's credits, the day waits whole.
    if (want('unfunded')) {
      console.log('\n== unfunded: a distributor that cannot cover the days still to settle holds the bucket\'s days whole; funded, they are paid');
      const dir = prepare('unfunded');
      await fundDistributor(1500n * TAC);
      let svc = await startService('unfunded', dir);
      await svc.waitFor(/Starfish bucket on: pocket 20000 TAC/, 60_000);
      const hold = await svc.waitFor(/Starfish bucket credits wait: (funding|funding unread)|Starfish bucket day \d+:/, 90_000).catch(() => '');
      await sleep(2000);
      const rw = await svc.get('/rewards');
      check(/credits wait: funding/.test(hold) && sfAdjustments(rw).length === 0 && BigInt(rw.totalLedgerWei) === SEED_A, 'with 1,500 TAC in the distributor (less than two days of the daily pot) the bucket credits nothing and says it waits for funding', hold.replace(/^\[points [^\]]+\] /, '').slice(0, 120) || `no wait line; ${sfAdjustments(rw).length} credit(s)`);
      check(rw.funding && rw.funding.daysCovered < 2, '/rewards funding says fewer than two days are covered', `daysCovered ${rw.funding?.daysCovered}, verdict ${rw.funding?.verdict}`);
      const sf0 = await svc.get('/sfbucket');
      check(sf0.lastPaidDay === null && sf0.pocket.creditedWei === '0', '/sfbucket: no day paid, nothing credited');
      await fundDistributor(1500n * TAC);
      note(`topped up to ${tac(await tacOf(S2))}`);
      const sf1 = await svc.until('/sfbucket', (r) => r.lastPaidDay >= D0 + 1, 150_000, { soft: true });
      const rw1 = await svc.until('/rewards', (r) => BigInt(r.totalLedgerWei) === expectedTotal + SEED_A, 60_000, { soft: true });
      check(same(sfAdjustments(rw1), expectedAdjustments), 'topped up, the same days are paid in full: the same credits as with the first funding, to the wei', `lastPaidDay D0+${sf1.lastPaidDay - D0}`);
      const wantTree = treeOf(withSeed);
      const st = await (async () => { for (let i = 0; i < 240; i++) { const s = await state(S2); if (s.root === wantTree.root) return s; await sleep(500); } return state(S2); })();
      check(st.root === wantTree.root && st.total === expectedTotal + SEED_A, 'and the root on chain is the same root', st.root.slice(0, 18));
      await svc.stop();
      await reset();
    }

    // ════════════════════════════════ off ════════════════════════════════
    if (want('off')) {
      console.log('\n== off: the same ledger and the Starfish points on, with none of the bucket\'s settings');
      const dir = prepare('off');
      await fundDistributor(3000n * TAC);
      const svc = await startService('off', dir, { bucket: false });
      const line = await svc.waitFor(/published points root/, 180_000);
      const m = publishedRoot(line);
      const wantTree = treeOf(new Map([[A, SEED_A]]));
      const st = await state(S2);
      check(m && st.root === wantTree.root && st.total === SEED_A, 'the root on chain is the root of the seeded ledger alone: no bucket credit in it', st.root.slice(0, 18));
      await sleep(8000);                                                                    // cycles with the Starfish ledger scanning on: the bucket's days would have been credited by now
      const rw = await svc.get('/rewards'), r404 = await svc.get('/sfbucket');
      check(sfAdjustments(rw).length === 0 && BigInt(rw.totalLedgerWei) === SEED_A && !(rw.pockets || []).some((p) => p.name === 'starfish'), 'no credit, no pocket in /rewards', JSON.stringify(rw.pockets));
      check(r404.status === 404 && !svc.has(/Starfish bucket/), '/sfbucket is not there, and the log never mentions the bucket');
      const fa = await svc.get('/starfish');
      check(Array.isArray(fa.accounts) && fa.accounts.length === 3, 'the Starfish points themselves run as before: /starfish lists the three depositors', `${fa.accounts?.length}`);
      await svc.stop();
      await reset();
    }
  } finally {
    await stopAll();
    if (keep) console.log(`kept ${work}`); else rmSync(work, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

if (process.env.SFB_PROOF_SHIM === '1') installShim(); else await main();
