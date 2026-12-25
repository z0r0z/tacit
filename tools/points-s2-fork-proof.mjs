#!/usr/bin/env node
// Fork proof for the second points service (`tacit-points-s2` in worker-relay/render.yaml): the real indexer code, started with that blueprint block's own
// values, publishes a reward root to the real second PointsDistributor on a local fork of mainnet, and the root pays out through the UI's own claim calldata.
//
//   node tools/points-s2-fork-proof.mjs [--rpc <url>] [--only claim,start-env,season-start,backfill,unfunded,wrong-contract,race] [--keep]      (5 to 10 minutes for all, mostly the public RPC's speed)
//
// Needs: anvil (foundry: on PATH or at ~/.foundry/bin/anvil), node 20+, and worker-relay/node_modules. --rpc is read through anvil's fork only, for state
// (default: https://ethereum-rpc.publicnode.com, then https://rpc.mevblocker.io). Nothing is sent to mainnet: every transaction goes to the local anvil.
// Exit code 0 only when every check passed. --keep leaves the temporary directory (the databases and each service's log) in place.
//
// What it does, on the fork only:
//   - impersonates the distributors' guardian (the ops multisig) to fund the second distributor with TAC and to make a key generated at run time their root setter;
//   - starts `node src/points-indexer.js` (unmodified) as a child process, env = the blueprint block's non-secret values, with the fork's RPC, a temporary
//     database, a program start in the past (the real one is still ahead) and the run-time key. The database is seeded with the store's own applyAdjustment;
//   - reads the service's /claim answer, builds the claim calldata with the UI's own encClaim and revert decoding (read out of dapp/points-tab.js), simulates
//     it with eth_call from the claimant as the UI does, sends it, and checks the TAC that moved.
// Scenarios: claim (publish, claim, publish again, claim the difference, bad proofs), season-start (the blueprint's own program and six bonus pockets, a service
// running from before the program: wraps and feed days on the two days before it earn nothing, the first program day is paid in full, the root pays out through the
// UI's calldata and the worker's /s2/claim answer has the shape of the first season's /claim), backfill (a real wrap is made on the fork before the service starts: the
// wrap scan reads back to it, the zRouter scans begin after it), unfunded (a root the distributor cannot cover by one wei is held, nothing sent; funded to the
// wei it goes), wrong-contract (a fresh store pointed at the first season's distributor is held by the root guard; the same store with that root accepted
// publishes), race-same-instant and race-staggered (two services share one key and publish to the first and the second distributor, the loser's nonce error
// made certain by the preload; `--only race` runs both).
//
// What is not the real thing: the children run with a small preload (this same file, POINTS_S2_PROOF_SHIM=1) that wraps fetch: the explorer (Blockscout)
// answers an empty page, any host but the fork is refused, in the race scenario each child waits at a barrier in the RPC layer so that both read the same
// nonce and send together, and in season-start the preload also moves the child's clock (Date) by an offset the proof writes to a file, and answers the proof-mining
// and ceremony feeds with tallies the proof makes up (one address a day). The indexer's own code is not touched. No private key is printed or written: keys are generated here and live in this process
// and its children's environment.

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync, mkdirSync, appendFileSync, existsSync, openSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';

const SELF = fileURLToPath(import.meta.url);
const ROOT = join(dirname(SELF), '..');

const OPS = '0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2';      // the ops multisig: both distributors' guardian
const TAC_TOKEN = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
const S1 = '0x000000C918e44A3a443937fA7594eA4f7C95D6b9';       // first season's PointsDistributor
const S2 = '0x6B310f010041d0865DC9b1bAbF83F8Cf6bA6eAe0';       // second season's
const TAC = 10n ** 18n;
const lc = (s) => String(s).toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─────────────────────────────── the preload the children run with ───────────────────────────────
function installShim() {
  const realFetch = globalThis.fetch;
  // a clock of the proof's own: Date reads the real clock plus an offset (ms) that the proof keeps in a file, so a service can be moved to another day while it runs
  if (process.env.SHIM_CLOCK_FILE) {
    const RealDate = Date, file = process.env.SHIM_CLOCK_FILE;
    let off = 0, readAt = 0;
    const offset = () => { const t = RealDate.now(); if (t - readAt > 50) { readAt = t; try { off = Number(readFileSync(file, 'utf8')) || 0; } catch { /* keep the last */ } } return off; };
    globalThis.Date = class extends RealDate {
      constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset()); }
      static now() { return RealDate.now() + offset(); }
    };
  }
  // the proof-mining and ceremony feeds: { mine: { <day>: <address> }, ceremony: { <day>: <address> } }, one address a day with 100 points, from the first feed of each only
  const feedMap = process.env.SHIM_FEED_MAP ? JSON.parse(process.env.SHIM_FEED_MAP) : null;
  const allowHost = process.env.SHIM_ALLOW_HOST;
  const dir = process.env.SHIM_BARRIER_DIR, need = Number(process.env.SHIM_BARRIER_N || 0), who = lc(process.env.SHIM_BARRIER_ADDR || '');
  const phases = new Set(String(process.env.SHIM_BARRIER_PHASES || 'nonce,send').split(',')), sendDelayMs = Number(process.env.SHIM_SEND_DELAY_MS || 0);
  const seen = new Set(), done = { nonce: false, send: false };
  const said = (host, what) => { if (!seen.has(host)) { seen.add(host); console.log(`[shim] outbound ${host}: ${what}`); } };
  const meet = async (phase) => {
    writeFileSync(join(dir, `${phase}-${process.pid}`), '');
    const t0 = Date.now();
    for (;;) {
      if (readdirSync(dir).filter((f) => f.startsWith(`${phase}-`)).length >= need) { console.log(`[shim] barrier ${phase}: all ${need} publishers are here`); return; }
      if (Date.now() - t0 > 150_000) { console.log(`[shim] barrier ${phase}: gave up after 150 s`); return; }
      await sleep(20);
    }
  };
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : (input?.url ?? String(input)));
    if (url.host === allowHost) {
      said(url.host, 'the local fork');
      if (dir && who && typeof init?.body === 'string') {
        if (!done.nonce && init.body.includes('eth_getTransactionCount') && lc(init.body).includes(who)) { done.nonce = true; if (phases.has('nonce')) await meet('nonce'); }
        else if (!done.send && init.body.includes('eth_sendRawTransaction')) {
          done.send = true;
          if (phases.has('send')) await meet('send');
          if (sendDelayMs) { console.log(`[shim] this service's first send waits ${sendDelayMs} ms`); await sleep(sendDelayMs); }
        }
      }
      const res = await realFetch(input, init);
      if (typeof init?.body === 'string') {            // a call the fork refused is said once, with its method: it is what the service's fallbacks are asked about
        try {
          const method = JSON.parse(init.body)?.method, j = await res.clone().json();
          if (j?.error && !seen.has(`${method}|${j.error.message}`)) { seen.add(`${method}|${j.error.message}`); console.log(`[shim] the fork refused ${method}: ${String(j.error.message).slice(0, 120)}`); }
        } catch { /* not JSON-RPC */ }
      }
      return res;
    }
    if (feedMap && /\/credits$/.test(url.pathname) && url.searchParams.has('day')) {
      const kind = /ceremony|p2-pool|p2-wrap/.test(url.host) ? 'ceremony' : 'mine';
      const primary = kind === 'ceremony' ? url.host === 'tacit-p1-ceremony.onrender.com' : url.host === 'api.tacit.finance' && url.pathname === '/prover/pool/credits';
      const day = Number(url.searchParams.get('day')), who = primary ? feedMap[kind]?.[day] : null;
      if (primary && !seen.has(`feed|${kind}|${day}`)) { seen.add(`feed|${kind}|${day}`); console.log(`[shim] feed ${kind} day=${day}${who ? ` -> ${who}` : ' -> nobody'}`); }
      return new Response(JSON.stringify({ day, over: true, miners: who ? [{ miner: who, proofs: 1, points: 100 }] : [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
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
  const { openStore } = await import('../worker-relay/src/lib/points-store.js');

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

  // The blueprint block's own values: what the dashboard-less part of the real service's environment is.
  const blueprintEnv = (name) => {
    const text = readFileSync(join(ROOT, 'worker-relay/render.yaml'), 'utf8');
    const block = text.split('\n  - type: ').slice(1).find((b) => b.includes(`\n    name: ${name}\n`));
    if (!block) throw new Error(`${name} is not in worker-relay/render.yaml`);
    const env = {}, dashboard = [];
    for (const m of block.matchAll(/^ {6}- key: (\w+)[^\n]*\n\s+(value|sync): ([^\n]*)/gm)) {
      if (m[2] === 'sync') { dashboard.push(m[1]); continue; }
      let v = m[3].trim();
      v = v.startsWith('"') ? v.slice(1, v.indexOf('"', 1)) : v.replace(/\s+#.*$/, '').trim();
      env[m[1]] = v;
    }
    return { env, dashboard };
  };

  // ── the fork ──
  const work = mkdtempSync(join(tmpdir(), 'points-s2-proof-'));
  const procs = [];                       // every process this run started: stopped by pid at the end
  const stopAll = async () => {
    for (const p of procs.splice(0).reverse()) { try { p.kill('SIGTERM'); } catch { /* gone */ } await Promise.race([new Promise((r) => p.once('exit', r)), sleep(3000)]); if (p.exitCode === null) { try { p.kill('SIGKILL'); } catch { /* gone */ } } }
  };
  process.on('SIGINT', async () => { await stopAll(); process.exit(130); });
  const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); });
  const anvilBin = [process.env.ANVIL, ...String(process.env.PATH || '').split(':').map((d) => join(d, 'anvil')), join(homedir(), '.foundry/bin/anvil')].filter(Boolean).find((p) => existsSync(p));
  if (!anvilBin) throw new Error('anvil not found (install foundry, or set ANVIL=/path/to/anvil)');

  // The fork's upstream is only read for state at the fork block (publicnode serves that near the head; rpc.mevblocker.io answered the head read but anvil
  // would not start its fork on it in testing, so it is only the second choice).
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
      'function rootSetter() view returns (address)', 'function GUARDIAN() view returns (address)', 'function TOKEN() view returns (address)', 'function ROOT_UPDATE_DEADLINE() view returns (uint64)',
      'function verify(address,uint256,bytes32[]) view returns (bool)', 'function setRootSetter(address)',
      'event Claimed(address indexed account, uint256 amount, uint256 cumulativeAmount)', 'event RootUpdated(bytes32 root, uint256 totalAllocated)',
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
    const nonceOf = async (a) => Number(BigInt(await rpc('eth_getTransactionCount', [a, 'latest'])));
    const blockNo = async () => Number(BigInt(await rpc('eth_blockNumber')));
    const tac = (w) => `${V.formatUnits(w, 18)} TAC`;
    const fmtTotal = (w) => Number(V.formatUnits(w, 18));

    // ── accounts made now: the root setter, and three holders of leaves ──
    const mk = () => { const pk = VA.generatePrivateKey(); return { pk, account: VA.privateKeyToAccount(pk) }; };
    const setter = mk(), accA = mk(), accB = mk(), accC = mk();
    const A = lc(accA.account.address), B = lc(accB.account.address), C = lc(accC.account.address);
    const bigBal = '0x' + (1000n * TAC).toString(16);
    for (const a of [OPS, setter.account.address, accA.account.address, accB.account.address, accC.account.address]) await rpc('anvil_setBalance', [a, bigBal]);
    await rpc('anvil_impersonateAccount', [OPS]);

    // ── facts the proof stands on, read from the fork ──
    console.log('\n== the fork');
    const code = await rpc('eth_getCode', [OPS, 'latest']);
    note(`ops multisig ${OPS}: ${(code.length - 2) / 2} bytes of code, ${tac(await tacOf(OPS))}`);
    for (const [name, d] of [['season 1', S1], ['season 2', S2]]) {
      check(lc(await rd(d, 'GUARDIAN')) === lc(OPS) && lc(await rd(d, 'TOKEN')) === lc(TAC_TOKEN), `${name} distributor ${d}: guardian is the ops multisig and the token is TAC`);
      const st = await state(d);
      note(`${name}: root ${st.root.slice(0, 18)}…, totalAllocated ${tac(st.total)}, totalClaimed ${tac(st.claimed)}, holds ${tac(st.held)}, rootSetter ${await rd(d, 'rootSetter')}, root deadline ${await rd(d, 'ROOT_UPDATE_DEADLINE')}`);
    }
    // The second distributor was empty when this proof was written. Season 2 began on 2026-12-22 and it now holds a root, an allocation and TAC, so on the fork (and only
    // there) it is put back as it was deployed: its root, its allocation and its claimed total are zeroed in storage, each word checked first against the contract's own
    // getter so that a layout other than the one assumed stops the proof, and the TAC it holds goes to the multisig. The accounts the scenarios pay are made at run
    // time, so nothing was ever claimed for them.
    {
      const live2 = await state(S2);
      if (BigInt(live2.root) !== 0n || live2.total !== 0n || live2.claimed !== 0n || live2.held !== 0n) {
        const word = async (slot) => BigInt(await rpc('eth_getStorageAt', [S2, V.toHex(slot), 'latest']));
        const slots = [[1, BigInt(live2.root), 'root'], [2, live2.total, 'totalAllocated'], [3, live2.claimed, 'totalClaimed']];
        for (const [slot, want, name] of slots) if ((await word(slot)) !== want) throw new Error(`season 2 distributor: storage word ${slot} is not ${name}: the layout is not the one this proof assumes`);
        for (const [slot] of slots) await rpc('anvil_setStorageAt', [S2, V.toHex(slot), '0x' + '0'.repeat(64)]);
        if (live2.held > 0n) {
          await rpc('anvil_setBalance', [S2, V.toHex(10n ** 18n)]);                       // gas for the one transfer below, on the fork
          await rpc('anvil_impersonateAccount', [S2]);
          const out = V.encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [OPS, live2.held] });
          let r;
          try { r = await tx(S2, TAC_TOKEN, out); }
          catch (e) {
            if (!/code|sender/i.test(e.message)) throw e;                                  // EIP-3607: a sender with code is refused; its code is set aside for the one transfer
            const code2 = await rpc('eth_getCode', [S2, 'latest']);
            await rpc('anvil_setCode', [S2, '0x']);
            try { r = await tx(S2, TAC_TOKEN, out); } finally { await rpc('anvil_setCode', [S2, code2]); }
          }
          await rpc('anvil_stopImpersonatingAccount', [S2]);
          if (r.status !== '0x1') throw new Error('season 2 distributor: its TAC could not be moved out on the fork');
        }
        note(`season 2 has begun since this proof was written: on the fork its distributor is put back as deployed (root ${live2.root.slice(0, 18)}…, ${tac(live2.total)} allocated and ${tac(live2.claimed)} claimed zeroed, ${tac(live2.held)} sent to the multisig)`);
      }
    }
    const st2 = await state(S2);
    check(st2.root === '0x' + '0'.repeat(64) && st2.total === 0n && st2.claimed === 0n && st2.held === 0n, 'the second distributor starts empty: root 0, nothing allocated, nothing claimed, no TAC');
    const liveS1 = await state(S1);

    // ── the fork's own changes, made as the guardian: the run-time key becomes both distributors' root setter ──
    for (const d of [S1, S2]) {
      let r;
      try { r = await tx(OPS, d, V.encodeFunctionData({ abi: DIST_ABI, functionName: 'setRootSetter', args: [setter.account.address] })); }
      catch (e) {
        if (!/code|sender/i.test(e.message)) throw e;
        await rpc('anvil_setCode', [OPS, '0x']); note('the multisig has code and the fork refused it as a sender: its code is cleared on the fork'); // EIP-3607
        r = await tx(OPS, d, V.encodeFunctionData({ abi: DIST_ABI, functionName: 'setRootSetter', args: [setter.account.address] }));
      }
      check(r.status === '0x1' && lc(await rd(d, 'rootSetter')) === lc(setter.account.address), `fork: ${d === S1 ? 'season 1' : 'season 2'} distributor's root setter is now the run-time key (set by the impersonated guardian)`);
    }
    const fundDistributor = async (d, wei) => {
      const before = await tacOf(d);
      const r = await tx(OPS, TAC_TOKEN, V.encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [d, wei] }));
      const after = await tacOf(d);
      if (r.status !== '0x1' || after - before !== wei) throw new Error(`funding ${d} with ${wei} moved ${after - before}`);
    };

    // ── helpers for services ──
    const head0 = await blockNo();
    const todayDay = Math.floor(Date.now() / 86400e3);
    const programStartPast = (todayDay - 3) * 86400;                // three finished days before today
    const startService = async (label, env, { barrier = null, phases = 'nonce,send', sendDelayMs = 0 } = {}) => {
      const port = await freePort();
      const logFile = join(work, `${label}.log`);
      const full = {
        PATH: process.env.PATH, HOME: process.env.HOME, POINTS_S2_PROOF_SHIM: '1', SHIM_ALLOW_HOST: LOCAL_HOST,
        ...(barrier ? { SHIM_BARRIER_DIR: barrier, SHIM_BARRIER_N: '2', SHIM_BARRIER_ADDR: setter.account.address, SHIM_BARRIER_PHASES: phases, SHIM_SEND_DELAY_MS: String(sendDelayMs) } : {}),
        ...env, PORT: String(port),
      };
      const child = spawn(process.execPath, ['--import', pathToFileURL(SELF).href, 'src/points-indexer.js'], { cwd: join(ROOT, 'worker-relay'), env: full, stdio: ['ignore', 'pipe', 'pipe'] });
      procs.push(child);
      const lines = [];
      const onData = (d) => { for (const l of String(d).split('\n')) if (l.trim()) { lines.push(l); appendFileSync(logFile, `${l}\n`); } };
      child.stdout.on('data', onData); child.stderr.on('data', onData);
      const svc = {
        label, port, lines, child,
        get: async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json(),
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
        stop: async () => { try { child.kill('SIGTERM'); } catch { /* gone */ } await Promise.race([new Promise((r) => child.once('exit', r)), sleep(3000)]); if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* gone */ } } },
        has: (re, from = 0) => svc.lines.slice(from).some((l) => re.test(l)),
      };
      for (let i = 0; i < 300 && !svc.has(/http listening/); i++) { if (child.exitCode !== null) throw new Error(`${label} did not start:\n${svc.lines.slice(-15).join('\n')}`); await sleep(200); }
      return svc;
    };
    const serviceEnv = (blueprint, { db, startBlock, programStartSec, distributor, key = setter.pk, extra = {} }) => ({
      ...blueprintEnv(blueprint).env,
      RPC_URL: LOCAL, BASE_RPC_URL: LOCAL, ROBINHOOD_RPC_URL: LOCAL,
      POINTS_DB_PATH: db, POINTS_START_BLOCK: String(startBlock),
      ...(programStartSec != null ? { POINTS_PROGRAM_START_SEC: String(programStartSec) } : {}),
      ...(distributor ? { POINTS_DISTRIBUTOR_ADDR: distributor } : {}),
      ...(key ? { POINTS_ROOT_SETTER_KEY: key } : {}),
      POINTS_POLL_SECS: '2', POINTS_ROOT_MIN_INTERVAL_SECS: '1', POINTS_READ_CACHE_MS: '0', WEINAME_ENABLED: '0',
      ...extra,
    });
    const seed = (db, list) => {                                     // through the store's own adjustment API, as the env's POINTS_LEDGER_ADJUSTMENTS does
      const s = openStore(db);
      for (const [id, address, wei] of list) if (!s.applyAdjustment({ id, address: lc(address), wei })) throw new Error(`adjustment ${id} was not applied`);
      s.db?.close?.();
    };
    const publishedRoot = (line) => /published points root (0x[0-9a-f]{64}) \(([\d.,]+) TAC across (\d+) addresses\), tx (0x[0-9a-f]{64})/.exec(line);
    const snapshot = async () => rpc('evm_snapshot');
    const revert = async (id) => { if (!(await rpc('evm_revert', [id]))) throw new Error('evm_revert failed'); };
    let base = await snapshot();
    const reset = async () => { await revert(base); base = await snapshot(); };      // each scenario starts from the same fork state

    // the worker's /s2/ read proxy (worker/src/index.js) in front of a service, as the page will reach it
    const makeViaWorker = async (svc) => {
      const worker = (await import('../worker/src/index.js')).default;
      const kv = new Map();
      const env = { POINTS_S2_API_BASE: `http://127.0.0.1:${svc.port}`, ALLOWED_ORIGINS: 'https://tacit.finance', REGISTRY_KV: { get: async (k) => kv.get(k) ?? null, put: async (k, val) => { kv.set(k, val); }, delete: async (k) => { kv.delete(k); }, list: async () => ({ keys: [], list_complete: true }) } };
      return async (path) => { const r = await worker.fetch(new Request(`https://api.test${path}`, { headers: { 'CF-Connecting-IP': '203.0.113.9', Origin: 'https://outsider.example' } }), env, { waitUntil() {}, passThroughOnException() {} }); if (r.status !== 200) throw new Error(`worker ${path} -> ${r.status}`); return r.json(); };
    };
    // the UI's claim, step for step: read /claim, build the calldata with encClaim, simulate from the claimant, send
    const uiClaim = async (svc, who, { viaWorker = null } = {}) => {
      const resp = viaWorker ? await viaWorker(`/s2/claim/${who.account.address}`) : await svc.get(`/claim/${who.account.address}`);
      const data = ui.encClaim(BigInt(resp.cumulativeAmount), resp.proof);
      return { resp, data, ...(await simulateAndSend(resp.distributor, data, who)) };
    };
    const simulateAndSend = async (to, data, who, { send = true } = {}) => {
      let sim = { ok: true, message: null, revertData: null };
      try { await rpc('eth_call', [{ from: who.account.address, to, data }, 'latest']); }
      catch (e) { sim = { ok: false, message: ui.decodeRevertReason(e), revertData: e.data ?? null }; }
      if (!send || !sim.ok) return { sim, receipt: null };
      const wallet = V.createWalletClient({ account: who.account, transport: V.http(LOCAL) });
      const hash = await wallet.sendTransaction({ to, data, gas: 300000n });
      return { sim, receipt: await pub.waitForTransactionReceipt({ hash }) };
    };

    // ════════════════════════════════ claim ════════════════════════════════
    if (want('claim')) {
      console.log('\n== claim: season 2 service publishes to the real season 2 distributor, a holder claims with the UI\'s calldata');
      const db = join(work, 'claim', 'points.db');
      const a1 = 1000n * TAC + TAC / 2n, b1 = 250n * TAC, total1 = a1 + b1;
      seed(db, [['s2-proof-a1', A, a1], ['s2-proof-b1', B, b1]]);
      await fundDistributor(S2, total1);
      const svc = await startService('claim', serviceEnv('tacit-points-s2', { db, startBlock: head0, programStartSec: programStartPast, distributor: undefined }));
      note(`service on :${svc.port}, ledger seeded with ${tac(a1)} for the first holder and ${tac(b1)} for the second, ${tac(total1)} held by the distributor`);
      const line1 = await svc.waitFor(/published points root/);
      const m1 = publishedRoot(line1);
      check(Boolean(m1), `the service logged its publish: ${line1.replace(/^\[points [^\]]+\] /, '').slice(0, 150)}`);
      const s = await state(S2);
      const rewards = await svc.get('/rewards');
      check(s.root === m1[1] && rewards.publishedRoot === m1[1], 'on chain: the distributor\'s root is the root the service published', s.root.slice(0, 18));
      check(s.total === total1 && s.claimed === 0n, 'on chain: totalAllocated is the ledger\'s total, nothing claimed yet', `${tac(s.total)}`);
      check(rewards.lastSettledDay >= todayDay - 2 && rewards.lastSettledDay <= todayDay - 1, 'the service settled the program days that are over, on its own clock (not today)', `lastSettledDay ${rewards.lastSettledDay}, today ${todayDay}`);
      check(rewards.programStartDay === Math.floor(programStartPast / 86400) && rewards.publishingConfigured === true, '/rewards: program, publishing configured');
      const health = await svc.get('/health');
      note(`/health: zRouter cursors ${JSON.stringify(health.zrouterLastScannedBlockByChain)}, pagedScanOkAt ${JSON.stringify(health.pagedScanOkAt)}`);

      // through the worker's /s2/ proxy to the real service, as the page will read it
      let viaWorker = null;
      try {
        const worker = (await import('../worker/src/index.js')).default;
        const store = new Map();
        const env = { POINTS_S2_API_BASE: `http://127.0.0.1:${svc.port}`, ALLOWED_ORIGINS: 'https://tacit.finance', REGISTRY_KV: { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); }, delete: async (k) => { store.delete(k); }, list: async () => ({ keys: [], list_complete: true }) } };
        viaWorker = async (path) => { const r = await worker.fetch(new Request(`https://api.test${path}`, { headers: { 'CF-Connecting-IP': '203.0.113.9', Origin: 'https://outsider.example' } }), env, { waitUntil() {}, passThroughOnException() {} }); if (r.status !== 200) throw new Error(`worker ${path} -> ${r.status}`); return r.json(); };
        const direct = await svc.get(`/claim/${accA.account.address}`), proxied = await viaWorker(`/s2/claim/${accA.account.address}`);
        check(JSON.stringify(direct) === JSON.stringify(proxied) && lc(proxied.distributor) === lc(S2), 'the worker\'s /s2/claim/<address> returns exactly what the second service returns, with the second distributor named');
      } catch (e) { check(false, `worker proxy end to end: ${e.message.split('\n')[0]}`); viaWorker = null; }

      // the claim
      const selector = V.toFunctionSelector('claim(uint256,bytes32[])').slice(2);
      check(ui.SEL_CLAIM === '2f52ebb7' && selector === '2f52ebb7', 'the UI\'s claim selector is 2f52ebb7 and is the selector of claim(uint256,bytes32[])');
      check(ui.CLAIM_REVERTS[V.toFunctionSelector('BadProof()').slice(2)] && ui.CLAIM_REVERTS[V.toFunctionSelector('NothingOwed()').slice(2)], 'the UI decodes the distributor\'s BadProof and NothingOwed errors');
      const balA0 = await tacOf(accA.account.address), distBal0 = await tacOf(S2);
      const first = await uiClaim(svc, accA, { viaWorker });
      const viem = V.encodeFunctionData({ abi: V.parseAbi(['function claim(uint256,bytes32[])']), functionName: 'claim', args: [BigInt(first.resp.cumulativeAmount), first.resp.proof] });
      check(first.data.toLowerCase() === viem.toLowerCase(), 'the calldata the UI builds equals viem\'s encoding of claim(cumulativeAmount, proof)', `${first.data.slice(0, 10)}…, ${first.resp.proof.length} proof word(s)`);
      check(await rd(S2, 'verify', accA.account.address, BigInt(first.resp.cumulativeAmount), first.resp.proof), 'the distributor\'s own verify() accepts the service\'s leaf and proof');
      check(first.sim.ok && first.receipt?.status === 'success', 'the first holder\'s claim: the UI\'s eth_call simulation passes and the transaction succeeds');
      const balA1 = await tacOf(accA.account.address), distBal1 = await tacOf(S2);
      check(balA1 - balA0 === a1 && distBal0 - distBal1 === a1, 'TAC moved: the holder gained exactly the leaf, the distributor lost the same', tac(balA1 - balA0));
      const ev = V.parseEventLogs({ abi: DIST_ABI, logs: first.receipt.logs, eventName: 'Claimed' })[0];
      check(ev && ev.args.amount === a1 && ev.args.cumulativeAmount === a1 && lc(ev.args.account) === A, 'the Claimed event names the holder, the amount and the cumulative amount');
      check((await rd(S2, 'claimed', accA.account.address)) === a1 && (await rd(S2, 'totalClaimed')) === a1, 'claimed(holder) and totalClaimed are the amount');

      // repeating it, and the proofs that must not work
      const repeat = await simulateAndSend(S2, first.data, accA, { send: false });
      check(!repeat.sim.ok && repeat.sim.revertData?.slice(0, 10) === V.toFunctionSelector('NothingOwed()'), 'claiming again with the same data reverts with NothingOwed', repeat.sim.message);
      const bResp = await svc.get(`/claim/${accB.account.address}`);
      const tampered = bResp.proof.map((w, i) => (i === 0 ? `0x${(BigInt(w) ^ 1n).toString(16).padStart(64, '0')}` : w));
      const bad = {
        'another holder\'s proof with the first holder\'s amount': ui.encClaim(BigInt(first.resp.cumulativeAmount), bResp.proof),
        'the right proof with one wei more': ui.encClaim(BigInt(first.resp.cumulativeAmount) + 1n, first.resp.proof),
        'the second holder\'s own data with one proof word changed': ui.encClaim(BigInt(bResp.cumulativeAmount), tampered),
        'an empty proof': ui.encClaim(BigInt(bResp.cumulativeAmount), []),
      };
      for (const [what, data] of Object.entries(bad)) {
        const from = what.startsWith('the second holder') || what === 'an empty proof' ? accB : accA;
        const before = await tacOf(from.account.address);
        const r = await simulateAndSend(S2, data, from, { send: false });
        check(!r.sim.ok && r.sim.revertData?.slice(0, 10) === V.toFunctionSelector('BadProof()'), `simulation reverts with BadProof: ${what}`, r.sim.message);
        // and if it is sent anyway (explicit gas, so nothing simulates first) it reverts on chain and moves nothing
        const wallet = V.createWalletClient({ account: from.account, transport: V.http(LOCAL) });
        const hash = await wallet.sendTransaction({ to: S2, data, gas: 300000n });
        const rc = await pub.waitForTransactionReceipt({ hash });
        check(rc.status === 'reverted' && (await tacOf(from.account.address)) === before, `sent anyway it reverts on chain and no TAC moves: ${what}`);
      }
      const notTheirs = await simulateAndSend(S2, first.data, accC, { send: false });
      check(!notTheirs.sim.ok && notTheirs.sim.revertData?.slice(0, 10) === V.toFunctionSelector('BadProof()'), 'the first holder\'s own data, sent by a third account, reverts with BadProof (the leaf names the sender)');

      // a second publish: more credit for the first holder and a new holder, funded first; the holder claims only the difference
      const a2 = 300n * TAC, c1 = 100n * TAC, total2 = total1 + a2 + c1;
      await fundDistributor(S2, a2 + c1);
      const mark = svc.lines.length;
      const store2 = openStore(db);
      for (const [id, addr, wei] of [['s2-proof-a2', A, a2], ['s2-proof-c1', C, c1]]) store2.applyAdjustment({ id, address: addr, wei });
      store2.db?.close?.();
      const line2 = await svc.waitFor(/published points root/, 120_000, mark);
      const m2 = publishedRoot(line2);
      const s2b = await state(S2);
      check(m2 && m2[1] !== m1[1] && s2b.root === m2[1] && s2b.total === total2, 'a second root is published and on chain: new root, totalAllocated = the new total', tac(s2b.total));
      // the page's old data is now stale; the answer for the first holder has moved
      let fresh = null;
      for (let i = 0; i < 60 && !(fresh && BigInt(fresh.cumulativeAmount) === a1 + a2); i++) { fresh = await svc.get(`/claim/${accA.account.address}`); if (BigInt(fresh.cumulativeAmount) !== a1 + a2) await sleep(500); }
      check(BigInt(fresh.cumulativeAmount) === a1 + a2, '/claim now shows the first holder\'s new cumulative amount', tac(BigInt(fresh.cumulativeAmount)));
      const stale = await simulateAndSend(S2, first.data, accA, { send: false });
      check(!stale.sim.ok && stale.sim.revertData?.slice(0, 10) === V.toFunctionSelector('BadProof()') && /no longer matches/.test(stale.sim.message || ''), 'the old calldata no longer works: BadProof, and the UI says to refresh', stale.sim.message);
      const balA2 = await tacOf(accA.account.address);
      const second = await uiClaim(svc, accA, { viaWorker });
      check(second.sim.ok && second.receipt?.status === 'success', 'the first holder claims again with fresh data: simulation passes, transaction succeeds');
      check((await tacOf(accA.account.address)) - balA2 === a2, 'only the difference is paid: the holder gained exactly the new credit', tac((await tacOf(accA.account.address)) - balA2));
      check((await rd(S2, 'claimed', accA.account.address)) === a1 + a2, 'claimed(holder) is the new cumulative amount');
      let after = null;
      for (let i = 0; i < 40; i++) { after = await svc.get(`/claim/${accA.account.address}`); if (BigInt(after.unclaimedWei) === 0n) break; await sleep(500); }
      check(BigInt(after.unclaimedWei) === 0n && BigInt(after.claimedWei) === a1 + a2, '/claim reads it back from the chain: claimed is the cumulative amount, unclaimed is 0');
      const claimB = await uiClaim(svc, accB), claimC = await uiClaim(svc, accC);
      check(claimB.receipt?.status === 'success' && claimC.receipt?.status === 'success' && (await tacOf(accB.account.address)) === b1 && (await tacOf(accC.account.address)) === c1, 'the other two holders claim their leaves in full');
      const fin = await state(S2);
      check(fin.claimed === total2 && fin.held === 0n, 'in the end every leaf is paid and the distributor is empty', `totalClaimed ${tac(fin.claimed)}`);
      await svc.stop();
      await reset();
    }

    // ════════════════════════════════ backfill ════════════════════════════════
    // What a service started late can still read: a real wrap is made on the fork, 40 blocks are mined over it, and the service is started with its start block
    // just before the wrap. The wrap scan reads back to it; each zRouter scan begins at the head of the first cycle and so begins after it.
    if (want('backfill')) {
      console.log('\n== backfill: a service started after a wrap, with its start block before it');
      const bp = blueprintEnv('tacit-points-s2').env;
      const ETH_ASSET = '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';     // lib/config.js's ETH_ASSET_ID default
      const amount = TAC / 10n;                                                                       // 0.1 ETH
      const wrapData = V.encodeFunctionData({ abi: V.parseAbi(['function wrap(bytes32,uint256,bytes32) payable']), functionName: 'wrap', args: [ETH_ASSET, amount, V.keccak256('0x01')] });
      const wallet = V.createWalletClient({ account: accA.account, transport: V.http(LOCAL) });
      const wrapHash = await wallet.sendTransaction({ to: bp.POOL_ADDR, data: wrapData, value: amount, gas: 400000n });
      const wrapRc = await pub.waitForTransactionReceipt({ hash: wrapHash });
      check(wrapRc.status === 'success', 'a real wrap of 0.1 ETH is made on the fork, through the pool\'s wrap()', `block ${wrapRc.blockNumber}`);
      await rpc('anvil_mine', ['0x28']);
      const wrapBlock = Number(wrapRc.blockNumber), tip = await blockNo();
      const db = join(work, 'backfill', 'points.db');
      const tomorrow = (todayDay + 1) * 86400;
      const svc = await startService('backfill', serviceEnv('tacit-points-s2', { db, startBlock: wrapBlock - 1, programStartSec: tomorrow, key: null }));
      let h = null, me = null;
      const t0 = Date.now();
      for (;;) {
        h = await svc.get('/health');
        me = await svc.get(`/points/${accA.account.address}`);
        const ok = h.lastScannedBlock && Number(h.lastScannedBlock) >= tip - 13 && Object.values(h.zrouterLastScannedBlockByChain).every((v) => v) && Object.values(h.pagedScanOkAt).every((v) => v);
        if (ok || Date.now() - t0 > 120_000) break;
        await sleep(1000);
      }
      const z = h.zrouterLastScannedBlockByChain;
      check(Number(h.lastScannedBlock) === tip - 12 && h.ethDepositCount === 1, 'the wrap scan read from the start block to the confirmed tip and found the wrap made before the service started', `start ${wrapBlock - 1}, reached ${h.lastScannedBlock}, tip ${tip}, ${h.ethDepositCount} wrap`);
      const boost = Number(bp.TETH_WRAP_BOOST_MULTIPLIER ?? 1.25);                                     // lib/config.js's default when the blueprint does not set it
      check(Math.round(Number(me.points)) === 500 * boost && (me.deposits || []).some((d) => d.block_number === wrapBlock && d.activity === 'wrap' && d.tx_hash === wrapHash.toLowerCase()), `it scored it: 0.1 ETH x 1000 x (1 + 4) x ${boost} (the tETH wrap boost, a default) = ${500 * boost} points, listed under the wrapper`, `${me.points} points`);
      check(Object.values(z).every((v) => Number(v) === tip - 12) && Object.values(z).every((v) => Number(v) > wrapBlock), 'each zRouter scan began at the head of its first cycle (tip minus 12), after the wrap\'s block: what happened before is never read', `${JSON.stringify(z)}, wrap at ${wrapBlock}`);
      check(Object.values(h.pagedScanOkAt).every(Boolean), 'the explorer-paged scanners (Privacy Pools, collateral engine, PM) each finished a cycle', JSON.stringify(h.pagedScanOkAt));
      check(Object.values(h.evmPoolByChain).every((c) => c.lastScannedBlock === null), 'the EVM pool scans did not start (their start blocks are not set)');
      const outbound = svc.lines.filter((l) => l.startsWith('[shim]')).map((l) => l.replace('[shim] outbound ', ''));
      note(`outbound hosts in the first minutes: ${outbound.filter((l) => !/refused/.test(l)).join(' | ')}`);
      const asked = [...new Set(outbound.filter((l) => /BLOCKED/.test(l)).map((l) => l.split(':')[0]))];
      const fallbacks = ['rpc.mevblocker.io', 'mainnet.rpc.buidlguidl.com', 'eth.drpc.org', '1rpc.io'];      // lib/config.js's default RPC_URLS_FALLBACK
      check(asked.every((h2) => fallbacks.includes(h2)), 'the only other hosts it reached for are config.js\'s default RPC fallbacks (asked only when the fork refused a call; the preload refused them)', asked.join(', ') || 'none');
      await svc.stop();
      await reset();
    }

    // ════════════════════════════════ unfunded ════════════════════════════════
    if (want('unfunded')) {
      console.log('\n== unfunded: the distributor holds one wei less than the new total');
      const db = join(work, 'unfunded', 'points.db');
      const total = 1234n * TAC + 5n;
      seed(db, [['s2-proof-u1', A, total - 100n * TAC], ['s2-proof-u2', B, 100n * TAC]]);
      await fundDistributor(S2, total - 1n);
      const block0 = await blockNo(), nonce0 = await nonceOf(setter.account.address);
      const svc = await startService('unfunded', serviceEnv('tacit-points-s2', { db, startBlock: head0, programStartSec: programStartPast }));
      const alert = await svc.waitFor(/ALERT: PointsDistributor needs/);
      note(alert.replace(/^\[points [^\]]+\] /, '').slice(0, 200));
      await sleep(6000);                                   // a few more cycles
      const st = await state(S2);
      check(st.root === '0x' + '0'.repeat(64) && st.total === 0n, 'one wei short: the root on chain is untouched');
      check((await nonceOf(setter.account.address)) === nonce0 && (await blockNo()) === block0 && !svc.has(/published points root/), 'and nothing was sent: the key\'s nonce and the fork\'s block number have not moved', `block ${block0}, nonce ${nonce0}`);
      const rw = await svc.get('/rewards');
      check(rw.publishedRoot === null && BigInt(rw.totalLedgerWei) === total, '/rewards: the ledger holds the new total, the published root is still null');
      await fundDistributor(S2, 1n);
      const done = await svc.waitFor(/published points root/, 120_000);
      const st2 = await state(S2);
      check(publishedRoot(done) && st2.total === total && st2.root !== '0x' + '0'.repeat(64), 'funded to the wei, the next cycle publishes', tac(st2.total));
      await svc.stop();
      await reset();
    }

    // ════════════════════════════════ wrong contract ════════════════════════════════
    if (want('wrong-contract')) {
      console.log('\n== wrong-contract: a fresh store pointed at the first season\'s distributor');
      const db = join(work, 'wrong', 'points.db');
      const pieces = Math.ceil(Number((liveS1.total / TAC) / 5000n)) + 1;       // 5,000 TAC an entry, as the env's limit allows
      const list = Array.from({ length: pieces }, (_, i) => [`s2-proof-w${i}`, `0x${(0x100 + i).toString(16).padStart(40, '0')}`, 5000n * TAC]);
      const total = BigInt(pieces) * 5000n * TAC;
      check(total >= liveS1.total && total <= liveS1.held + liveS1.claimed, 'the seeded total is above the live total and within what the first distributor holds, so only the guard stands in the way', `${tac(total)} vs allocated ${tac(liveS1.total)}, funded ${tac(liveS1.held + liveS1.claimed)}`);
      seed(db, list);
      const nonce0 = await nonceOf(setter.account.address), block0 = await blockNo();
      const wrongEnv = serviceEnv('tacit-points-s2', { db, startBlock: head0, programStartSec: programStartPast, distributor: S1 });
      const svc = await startService('wrong', wrongEnv);
      const hold = await svc.waitFor(/ALERT: points root not published/);
      note(hold.replace(/^\[points [^\]]+\] /, '').slice(0, 220));
      await sleep(6000);
      const st = await state(S1);
      check(st.root === liveS1.root && st.total === liveS1.total, 'the first season\'s distributor is untouched: same root, same totalAllocated');
      check((await nonceOf(setter.account.address)) === nonce0 && (await blockNo()) === block0 && !svc.has(/published points root/), 'and nothing was sent: no transaction from the key, no new block', `block ${block0}`);
      await svc.stop();
      // the control: the very same store and key, with that root accepted as the operator's setting allows, publishes: so it was the guard that held it
      const svc2 = await startService('wrong-accepted', { ...wrongEnv, POINTS_ROOT_ACCEPT: liveS1.root });
      const line = await svc2.waitFor(/published points root/, 120_000);
      const st2 = await state(S1);
      check(publishedRoot(line) && st2.root !== liveS1.root && st2.total === total, 'control: with POINTS_ROOT_ACCEPT naming the live root the same store publishes, so the guard alone had held it', `totalAllocated now ${tac(st2.total)}`);
      await svc2.stop();
      await reset();
    }

    // ════════════════════════════════ race ════════════════════════════════
    // Two services, one key: the second season's service (S2 distributor) and the first season's (S1), each as blueprinted. The first season's store is fresh here, so
    // it is started with the live root accepted (otherwise the root guard holds it, see wrong-contract). Two ways to lose the race, both made certain by the preload:
    //   same-instant: both read the same nonce and both send in the same instant: the node holds one and answers the other "replacement transaction underpriced"
    //   staggered:    both read the same nonce, then the first season's service sends 2.5 s after the other: the node answers it "nonce too low"
    for (const mode of ['same-instant', 'staggered']) {
      if (!want('race') && !want(`race-${mode}`)) continue;
      console.log(`\n== race (${mode}): two services share the key and publish at once, to the second and the first distributor`);
      const barrier = join(work, `barrier-${mode}`); mkdirSync(barrier, { recursive: true });
      const dbA = join(work, `race-${mode}-s2`, 'points.db'), dbB = join(work, `race-${mode}-s1`, 'points.db');
      const totalA = 700n * TAC;
      seed(dbA, [['s2-proof-r1', A, 500n * TAC], ['s2-proof-r2', B, 200n * TAC]]);
      await fundDistributor(S2, totalA);
      const pieces = Math.ceil(Number((liveS1.total / TAC) / 5000n)) + 1;
      seed(dbB, Array.from({ length: pieces }, (_, i) => [`s1-proof-r${i}`, `0x${(0x200 + i).toString(16).padStart(40, '0')}`, 5000n * TAC]));
      const totalB = BigInt(pieces) * 5000n * TAC;
      const nonce0 = await nonceOf(setter.account.address);
      const envA = serviceEnv('tacit-points-s2', { db: dbA, startBlock: head0, programStartSec: programStartPast });
      const envB = serviceEnv('tacit-points', { db: dbB, startBlock: head0, extra: { POINTS_ROOT_ACCEPT: liveS1.root } });
      check(lc(envA.POINTS_DISTRIBUTOR_ADDR) === lc(S2) && lc(envB.POINTS_DISTRIBUTOR_ADDR) === lc(S1), 'the two services\' blueprints name the second and the first distributor');
      const phases = 'nonce,send';              // both have read the nonce before either sends
      const [svcA, svcB] = await Promise.all([
        startService(`race-${mode}-s2`, envA, { barrier, phases }),
        startService(`race-${mode}-s1`, envB, { barrier, phases, sendDelayMs: mode === 'staggered' ? 2500 : 0 }),
      ]);
      const t0 = Date.now();
      const [la, lb] = await Promise.all([svcA.waitFor(/published points root/, 240_000), svcB.waitFor(/published points root/, 240_000)]);
      const stA = await state(S2), stB = await state(S1);
      check(publishedRoot(la) && stA.root === publishedRoot(la)[1] && stA.total === totalA, 'the second season\'s root landed on the second distributor', tac(stA.total));
      check(publishedRoot(lb) && stB.root === publishedRoot(lb)[1] && stB.total === totalB, 'the first season\'s root landed on the first distributor', tac(stB.total));
      check((await nonceOf(setter.account.address)) === nonce0 + 2, 'the shared key sent exactly two transactions that landed', `nonce ${nonce0} -> ${await nonceOf(setter.account.address)}`);
      const barrierLines = [...svcA.lines, ...svcB.lines].filter((l) => l.startsWith('[shim] barrier'));
      check(barrierLines.filter((l) => /all 2 publishers are here/.test(l)).length === 4 && !barrierLines.some((l) => /gave up/.test(l)), 'the preload held both services at the nonce read and again at the send, so both signed the same nonce');
      const how = (svc) => {
        const retried = svc.lines.find((l) => /nonce race with another service on this key/.test(l));
        const failed = svc.lines.findIndex((l) => /settle cycle failed/.test(l));
        const detail = failed >= 0 ? (svc.lines.slice(failed).find((l) => /^Details: /.test(l)) || svc.lines[failed]).trim() : null;
        return { retried: Boolean(retried), failedCycle: failed >= 0, detail };
      };
      const hA = how(svcA), hB = how(svcB);
      const losers = [[hA, 'second season'], [hB, 'first season']].filter(([h]) => h.retried || h.failedCycle);
      check(losers.length === 1, 'exactly one of the two lost the race', losers.map(([, n]) => n).join(', ') || 'neither');
      for (const [h, n] of losers) note(`${n}'s service lost it: ${h.retried ? 'withNonceRetry retried the send and it landed' : `withNonceRetry did not retry: the cycle failed (${h.detail}) and the next cycle published`}`);
      if (mode === 'staggered') check(hB.retried && !hB.failedCycle, '"nonce too low" is what withNonceRetry retries: the late sender retried at once and landed without a failed cycle');
      note(`both published ${Math.round((Date.now() - t0) / 1000)} s after start`);
      await svcA.stop(); await svcB.stop();
      await reset();
    }
    // ════════════════════════════════ start-env ════════════════════════════════
    // The blueprint's own environment (every value it gives, the dashboard-only ones left out) starts the real service, with the holding reward, the six bonus campaigns,
    // the explorer scans and the Starfish ledger configured as they will be. Stopped as soon as it has said what it started: the holding scan's first read goes back to the pool's
    // first block, which the fork's upstream refuses.
    if (want('start-env')) {
      console.log('\n== start-env: the service starts on the blueprint\'s own environment');
      const bp = blueprintEnv('tacit-points-s2');
      const db = join(work, 'start-env', 'points.db');
      const svc = await startService('start-env', serviceEnv('tacit-points-s2', { db, startBlock: head0, programStartSec: Number(bp.env.POINTS_PROGRAM_START_SEC), extra: { WEINAME_ENABLED: bp.env.WEINAME_ENABLED, TAC_BOOST_START_BLOCK: String(head0), POINTS_TOKPOOL_FROM_BLOCK: String(head0), POINTS_LP_FROM_BLOCK: String(head0) } }));
      const sawLines = async (re, ms = 30_000) => { try { return await svc.waitFor(re, ms); } catch { return null; } };
      const holdingOn = await sawLines(/holding reward on: 1, 8453, 4663/);
      check(Boolean(holdingOn), 'holding reward on, for chains 1, 8453 and 4663, from the blueprint\'s HOLDING_ENABLED, key file (src/data/holding_vk.json) and its pinned SHA-256', holdingOn?.replace(/^\[points [^\]]+\] /, '') ?? 'not seen');
      const holdingView = await svc.get('/holding');
      check(holdingView.enabled === true, '/holding reports it enabled');
      const tethOn = await sawLines(/tETH on Bitcoin campaign on: pocket 1250 TAC/), poolOn = await sawLines(/tETH in the Bitcoin pool campaign on: pocket 1000 TAC/);
      check(Boolean(tethOn) && Boolean(poolOn), 'both tETH campaigns are on, with their pockets of 1250 and 1000 TAC', `${tethOn?.replace(/^\[points [^\]]+\] /, '') ?? 'not seen'} | ${poolOn?.replace(/^\[points [^\]]+\] /, '') ?? 'not seen'}`);
      await sleep(4000);
      const interesting = svc.lines.filter((l) => /\bon\b|not started|disabled|private list|exclusion|starfish|weiname|tac boost|boost on/i.test(l) && !/\[shim\] the fork refused|holding scan chain/.test(l)).map((l) => l.replace(/^\[points [^\]]+\] /, '').slice(0, 170));
      for (const l of interesting.slice(0, 24)) note(l);
      const health = await svc.get('/health');
      check(health.ok !== false && health.ethDepositCount === 0, '/health answers and the wrap count starts at 0 on a fresh database from the start block', `ethDepositCount ${health.ethDepositCount}, evmPool ${JSON.stringify(health.evmPoolByChain)}`);
      await svc.stop();
      await reset();
    }

    // ════════════════════════════════ season-start ════════════════════════════════
    // The program's first days with the blueprint's own six bonus pockets on. The service is started two days before the program's first day and runs through: a wrap and a
    // mining feed day on each of the two days before the program (tacit-points' last two) are read, and must earn nothing here; the first program day is paid in full (the wrap,
    // mining and ceremony credits); the first root pays out through the UI's calldata; the worker's /s2/claim answer has the shape of the first season's /claim. The chain's block
    // times (anvil) and the service's own clock (the preload's offset) are moved together, a day at a time. Not the real thing: the three scan start blocks that the blueprint
    // points far back (TAC boost, token pools, liquidity) are the fork's head here, because the fork's upstream refuses old logs.
    if (want('season-start')) {
      console.log('\n== season-start: the program\'s first days with the six pockets on, a service running from before the program');
      const bp = blueprintEnv('tacit-points-s2').env;
      const ETH_ASSET = '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';     // lib/config.js's ETH_ASSET_ID default
      const amount = TAC / 10n;                                                                       // each wrap: 0.1 ETH
      const POCKETS = [      // what z decided: size in TAC, the daily amount and the per-unit cap as the service's views state them in wei
        { id: 'mine', env: 'MINE', path: '/mine', tac: 14200n, daily: '157770000000000000000', cap: '4000000000000000' },
        { id: 'ceremony', env: 'CEREMONY', path: '/ceremony', tac: 1550n, daily: '17220000000000000000', cap: '33300000000000000' },
        { id: 'tethbtc', env: 'TETHBTC', path: '/tethbtc', tac: 1250n, daily: '13880000000000000000', cap: '10000000000000000' },
        { id: 'tethbtc_pool', env: 'TETHBTC_LP', path: '/tethbtc/pool', tac: 1000n, daily: '11110000000000000000', cap: '15000000000000000' },
        { id: 'tokpool', env: 'TOKPOOL', path: '/tokpool', tac: 3500n, daily: '38880000000000000000', cap: '6000000000000000' },
        { id: 'lp', env: 'LP', path: '/lp', tac: 6000n, daily: '66660000000000000000', cap: '50000000000000000' },
      ];
      const D0real = Number(bp.POINTS_PROGRAM_START_SEC) / 86400;
      const headTs = Number(BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp));
      const shift = headTs < (D0real - 2) * 86400 + 7 * 3600 ? 0 : Math.floor(headTs / 86400) + 3 - (D0real - 2);
      const D0 = D0real + shift, END = shift ? (D0 + 90) * 86400 : Number(bp.POINTS_MINE_END_SEC);
      const LP_LATER = Number(bp.POINTS_LP_END_SEC) - Number(bp.POINTS_MINE_END_SEC);      // the liquidity campaign's end is later than the others': it asks it of the time a day is paid
      const endOf = (p) => END + (p.id === 'lp' ? LP_LATER : 0);
      if (shift) note(`the fork's head (${new Date(headTs * 1000).toISOString()}) is already past the program's eve: the whole scenario is moved ${shift} days later (program from day ${D0}); the checks are the same, the dates are not the real ones`);
      const at = (day, h = 0, m = 0) => day * 86400 + h * 3600 + m * 60;
      const clockFile = join(work, 'season-start.clock');
      const setClock = (ts) => writeFileSync(clockFile, String(ts * 1000 - Date.now()));
      const mineBlocks = (n = 20) => rpc('anvil_mine', ['0x' + n.toString(16), '0x1']);
      const jumpTo = async (ts, n = 20) => { setClock(ts); await rpc('evm_setNextBlockTimestamp', [ts]); await mineBlocks(n); };
      const R = {};
      for (const r of ['w1', 'w2', 'w3', 'm7', 'm8', 'm9', 'c8', 'c9']) { R[r] = mk(); await rpc('anvil_setBalance', [R[r].account.address, bigBal]); }
      const addr = (r) => lc(R[r].account.address);
      let wrapN = 0;
      const wrapAt = async (who, ts) => {
        setClock(ts);
        await rpc('evm_setNextBlockTimestamp', [ts]);
        const data = V.encodeFunctionData({ abi: V.parseAbi(['function wrap(bytes32,uint256,bytes32) payable']), functionName: 'wrap', args: [ETH_ASSET, amount, V.keccak256(V.toHex(`s2-season-start-${++wrapN}`))] });
        const wallet = V.createWalletClient({ account: who.account, transport: V.http(LOCAL) });
        const hash = await wallet.sendTransaction({ to: bp.POOL_ADDR, data, value: amount, gas: 400000n });
        const rc = await pub.waitForTransactionReceipt({ hash });
        await mineBlocks(20);
        return { rc, hash };
      };

      await fundDistributor(S2, 15_000n * TAC);
      const feeds = { mine: { [D0 - 2]: addr('m7'), [D0 - 1]: addr('m8'), [D0]: addr('m9') }, ceremony: { [D0 - 1]: addr('c8'), [D0]: addr('c9') } };
      const headBlock = await blockNo();
      const LP_POOLS = '0xdfee03499f65e56d54aceeedc6f41a09fbeb94b3=1,0x867918fd7b6d4f13a20048485147867b9a597534=0.5,0x386627b60cd2a11365e653f0382d92421fddf7a1=1,0xe1e317700589f3eafca20ac9408c97fe700fc1c1=0.5';   // tacit-points' four public pools
      const shifted = shift ? {
        ...Object.fromEntries(POCKETS.map((p) => [`POINTS_${p.env}_SCHEDULE`, bp[`POINTS_${p.env}_SCHEDULE`].replace(/^20809:/, `${D0}:`)])),
        ...Object.fromEntries(['MINE', 'CEREMONY', 'TETHBTC', 'TOKPOOL', 'LP'].map((n) => [`POINTS_${n}_END_SEC`, String(END + (n === 'LP' ? LP_LATER : 0))])),
      } : {};
      const db = join(work, 'season-start', 'points.db');
      await jumpTo(at(D0 - 2, 8));
      const svc = await startService('season-start', serviceEnv('tacit-points-s2', { db, startBlock: headBlock, programStartSec: D0 * 86400, extra: {
        SHIM_CLOCK_FILE: clockFile, SHIM_FEED_MAP: JSON.stringify(feeds), WEINAME_ENABLED: bp.WEINAME_ENABLED,
        TAC_BOOST_START_BLOCK: String(headBlock), POINTS_TOKPOOL_FROM_BLOCK: String(headBlock), POINTS_LP_POOLS: LP_POOLS, POINTS_LP_FROM_BLOCK: String(headBlock), ...shifted,
        HOLDING_ENABLED: '0',      // its first read goes back to the pool's first block, which the fork's upstream refuses; the refused reads would hold up the fork (start-env checks it starts on)
      } }));
      const waitHealth = async (pred, what, ms = 150_000) => {
        const t0 = Date.now();
        for (;;) { const h = await svc.get('/health'); if (pred(h)) return h; if (Date.now() - t0 > ms) throw new Error(`season-start: ${what} not reached; /health ${JSON.stringify(h).slice(0, 400)}`); await sleep(500); }
      };
      const tip0 = await blockNo();
      const h0 = await waitHealth((h) => Number(h.lastScannedBlock) >= tip0 - 12 && Object.values(h.zrouterLastScannedBlockByChain).every(Boolean) && Object.values(h.pagedScanOkAt).every(Boolean), 'the first scans');
      note(`started at the fake clock ${new Date(at(D0 - 2, 8) * 1000).toISOString()}: wrap scan at ${h0.lastScannedBlock}, zRouter ${JSON.stringify(h0.zrouterLastScannedBlockByChain)}, paged ${JSON.stringify(h0.pagedScanOkAt)}`);
      const readViews = async () => Object.fromEntries(await Promise.all(POCKETS.map(async (p) => [p.id, await svc.get(p.path)])));
      const dailyOf = (w) => (w == null ? 'none' : `${Number(BigInt(w) / 10n ** 16n) / 100}`);
      const sameTerms = (x, p) => Boolean(x.terms) && String(x.terms.dailyWei) === p.daily && x.terms.fromDay === D0 && Object.entries(x.terms).some(([k, val]) => /^capWei/.test(k) && String(val) === p.cap);
      let v = await readViews();
      check(POCKETS.every((p) => v[p.id].enabled === true), 'all six campaigns are on in the service', POCKETS.map((p) => `${p.id}:${v[p.id].enabled}`).join(' '));
      check(POCKETS.every((p) => v[p.id].pocket?.totalWei === String(p.tac * TAC)), 'each pocket is the size z decided', POCKETS.map((p) => `${p.id}:${v[p.id].pocket ? Number(BigInt(v[p.id].pocket.totalWei) / TAC) : 'none'}`).join(' '));
      check(LP_LATER === 6 * 3600 && POCKETS.every((p) => Number(v[p.id].endSec) === endOf(p)), `each ends with the program (${END}), the liquidity campaign ${LP_LATER / 3600} hours later (${END + LP_LATER}), as the blueprint has them`, POCKETS.map((p) => v[p.id].endSec).join(' '));
      check(POCKETS.every((p) => v[p.id].terms === null && v[p.id].next?.fromDay === D0 && String(v[p.id].next?.dailyWei) === p.daily), `on day ${D0 - 2} none of them pays: no terms in force, the first entry is day ${D0} with the decided daily amount`, POCKETS.map((p) => `${p.id}:${dailyOf(v[p.id].next?.dailyWei)}`).join(' '));

      // tacit-points' second last day: a wrap and a mining feed day are read and earn nothing
      const w1 = await wrapAt(R.w1, at(D0 - 2, 12));
      await waitHealth((h) => h.ethDepositCount >= 1 && Number(h.lastScannedBlock) >= Number(w1.rc.blockNumber), 'the first wrap read');
      // its last day
      const w2 = await wrapAt(R.w2, at(D0 - 1, 12));
      await waitHealth((h) => h.ethDepositCount >= 2 && Number(h.lastScannedBlock) >= Number(w2.rc.blockNumber), 'the second wrap read');
      v = await readViews();
      check(POCKETS.every((p) => v[p.id].terms === null), `on day ${D0 - 1} (tacit-points' last) still no campaign has terms in force`, POCKETS.map((p) => `${p.id}:${v[p.id].terms}`).join(' '));
      // the program's first day
      const w3 = await wrapAt(R.w3, at(D0, 12));
      await waitHealth((h) => h.ethDepositCount >= 3 && Number(h.lastScannedBlock) >= Number(w3.rc.blockNumber), 'the third wrap read');
      v = await readViews();
      check(POCKETS.every((p) => sameTerms(v[p.id], p)), `on day ${D0} each campaign's terms in force are the decided ones (daily amount, cap, from day ${D0})`, POCKETS.map((p) => `${p.id}:${dailyOf(v[p.id].terms?.dailyWei)}`).join(' '));
      const pts = (await svc.get(`/points/${R.w3.account.address}`)).points, pts1 = (await svc.get(`/points/${R.w1.account.address}`)).points;
      note(`/points: the wrap on day ${D0} has ${pts} points, the one on day ${D0 - 2} has ${pts1} (read and recorded; the second is not rewarded)`);
      check(Math.abs(Number(pts) - 100 * (1 + 4 / (1 + 2 / 200)) * 1.25) < 0.01, 'the early-adopter count carried on from the start block: the third wrap counts as the third, 0.1 ETH x 1000 x (1 + 4 / (1 + 2 / 200)) x 1.25', `${pts} points`);

      // the first roots: day D0 is over. The wrap's day settles once the scanners have read past its end; the mining and ceremony credits of the same day need only their feeds. Either can reach a
      // root first (a run on a loaded machine had the two credits first, the wrap a moment later; others the reverse), so what is asked is that every root is a part of the final one (the wrap,
      // the mining credit, the ceremony credit), each larger than the one before, and that the last holds all three.
      const mark = svc.lines.length;
      await jumpTo(at(D0 + 1, 0, 45));
      const roots = [];
      for (let from = mark; ;) {
        const l = await svc.waitFor(/published points root/, roots.length ? 120_000 : 300_000, from);
        const r = publishedRoot(l);
        roots.push({ line: l, tac: r?.[2], n: r?.[3] });
        from = svc.lines.indexOf(l) + 1;
        if (!r || r[3] === '3' || roots.length >= 4) break;
      }
      const PARTS = new Set(['18.60148515/1', '0.4/1', '3.33/1', '19.00148515/2', '21.93148515/2', '3.73/2', '22.33148515/3']);      // the parts of {the wrap, the mining credit, the ceremony credit}
      check(roots.every((r) => PARTS.has(`${r.tac}/${r.n}`)) && roots.every((r, i) => i === 0 || Number(r.tac) > Number(roots[i - 1].tac)), `every root published after day ${D0} is a part of the final one, each larger than the one before: ${roots.map((r) => `${r.tac} TAC across ${r.n}`).join(', then ')}`);
      const lastLine = roots[roots.length - 1].line, m2 = publishedRoot(lastLine);
      check(Boolean(m2) && m2[3] === '3' && m2[2] === '22.33148515', `the last of them holds the three leaves of day ${D0} (the wrapper's, the miner's, the ceremony address's): ${lastLine.replace(/^\[points [^\]]+\] /, '').slice(0, 130)}`);
      const rewards = await svc.get('/rewards');
      check(rewards.programStartDay === D0 && rewards.lastSettledDay === D0, `/rewards: the program starts on day ${D0} and the last settled day is ${D0}, no day before it`, `programStartDay ${rewards.programStartDay}, lastSettledDay ${rewards.lastSettledDay}`);
      const claimOf = (r) => svc.get(`/claim/${R[r].account.address}`);
      const leaf = {}; for (const r of Object.keys(R)) leaf[r] = await claimOf(r);
      const eligible = ['w3', 'm9', 'c9'], earlier = ['w1', 'w2', 'm7', 'm8', 'c8'];
      check(eligible.every((r) => BigInt(leaf[r].cumulativeAmount) > 0n && Array.isArray(leaf[r].proof)), 'the wrapper, the miner and the ceremony address of the first program day each have a leaf', eligible.map((r) => `${r}:${Number(BigInt(leaf[r].cumulativeAmount) / 10n ** 12n) / 1e6}`).join(' '));
      check(earlier.every((r) => leaf[r].cumulativeAmount === '0' && leaf[r].proof === null), 'the two wrappers, the two miners and the ceremony address of the days before the program have no leaf: nothing is credited for a day before the program', earlier.join(' '));
      check(BigInt(leaf.m9.cumulativeAmount) === 4n * 10n ** 17n, 'mining: day D0\'s feed gave the miner 100 points x cap 0.004 = 0.4 TAC exactly (the 157.77 TAC a day was not what limited it)', leaf.m9.cumulativeAmount);
      check(BigInt(leaf.c9.cumulativeAmount) === 333n * 10n ** 16n, 'ceremony: 100 points x cap 0.0333 = 3.33 TAC exactly', leaf.c9.cumulativeAmount);
      const wrapPoints = Number((await svc.get(`/points/${R.w3.account.address}`)).points);
      check(BigInt(leaf.w3.cumulativeAmount) > 0n && Number(BigInt(leaf.w3.cumulativeAmount)) / 1e18 <= wrapPoints * 0.03 * 1.0001, 'the wrap is paid at most the rate cap (0.03 TAC a point) of its points', `${Number(BigInt(leaf.w3.cumulativeAmount)) / 1e18} TAC for ${wrapPoints} points`);
      const askedDays = (kind) => [...new Set(svc.lines.filter((l) => l.startsWith(`[shim] feed ${kind} day=`)).map((l) => Number(/day=(\d+)/.exec(l)[1])))].sort();
      check(askedDays('mine').length > 0 && askedDays('ceremony').length > 0 && [...askedDays('mine'), ...askedDays('ceremony')].every((d) => d >= D0), 'the mining and ceremony feeds were asked only for program days: never for a day before the first', `mine ${askedDays('mine')}, ceremony ${askedDays('ceremony')}`);
      const sum = eligible.reduce((a, r) => a + BigInt(leaf[r].cumulativeAmount), 0n);
      const st = await state(S2);
      check(st.root === m2[1] && st.root === rewards.publishedRoot && st.total === sum && st.total === BigInt(rewards.totalLedgerWei), 'on chain: the second distributor\'s root is the published root and totalAllocated is exactly the three leaves added', tac(st.total));
      for (const r of eligible) check(await rd(S2, 'verify', R[r].account.address, BigInt(leaf[r].cumulativeAmount), leaf[r].proof), `the distributor's own verify() accepts ${r}'s leaf`);
      check(BigInt(rewards.funding?.heldWei ?? 0) === 15_000n * TAC && lc(rewards.funding?.distributor ?? '') === lc(S2), '/rewards funding reads the second distributor: it holds the 15,000 TAC the first root was funded with', `${rewards.funding?.daysCovered} day(s) covered, verdict ${rewards.funding?.verdict}`);
      v = await readViews();
      check(POCKETS.every((p) => sameTerms(v[p.id], p)), `on day ${D0 + 1} the same terms are in force`, POCKETS.map((p) => `${p.id}:${dailyOf(v[p.id].terms?.dailyWei)}`).join(' '));
      check(v.mine.lastPaidDay === D0 && BigInt(v.mine.pocket.creditedWei) === BigInt(leaf.m9.cumulativeAmount) && v.ceremony.lastPaidDay === D0 && BigInt(v.ceremony.pocket.creditedWei) === BigInt(leaf.c9.cumulativeAmount), 'mining and ceremony paid day D0 and nothing else: their pockets show exactly those credits', `mine ${v.mine.pocket.creditedWei}, ceremony ${v.ceremony.pocket.creditedWei}`);
      note(`the other four campaigns, last paid day and credited: ${POCKETS.filter((p) => !['mine', 'ceremony'].includes(p.id)).map((p) => `${p.id} ${v[p.id].lastPaidDay ?? 'none'} / ${v[p.id].pocket.creditedWei}`).join(', ')}`);

      // the worker's /s2 route against this service, and the shape of the first season's /claim
      const viaWorker = await makeViaWorker(svc);
      const proxied = await viaWorker(`/s2/claim/${R.w3.account.address}`);
      check(JSON.stringify(Object.keys(proxied)) === JSON.stringify(['address', 'distributor', 'cumulativeAmount', 'claimedWei', 'unclaimedWei', 'proof']) && lc(proxied.distributor) === lc(S2) && proxied.cumulativeAmount === leaf.w3.cumulativeAmount && Array.isArray(proxied.proof), 'the worker\'s /s2/claim/<address> answers with the first season\'s /claim fields (address, distributor, cumulativeAmount, claimedWei, unclaimedWei, proof), the distributor being the second one');
      check(JSON.stringify(await viaWorker(`/s2/claim/${R.w1.account.address}`)) === JSON.stringify(await claimOf('w1')), 'and the same for an address with no leaf: cumulativeAmount 0, proof null');

      // the claims, with the UI's own calldata
      for (const r of eligible) {
        const before = await tacOf(R[r].account.address);
        const res = await uiClaim(svc, R[r], { viaWorker });
        const after = await tacOf(R[r].account.address);
        check(res.sim.ok && res.receipt?.status === 'success' && after - before === BigInt(leaf[r].cumulativeAmount), `${r} claims with the UI's calldata: the simulation passes, the transaction succeeds and the TAC moves`, `${Number(after - before) / 1e18} TAC`);
      }
      const noLeaf = await simulateAndSend(S2, ui.encClaim(BigInt(leaf.w3.cumulativeAmount), leaf.w3.proof), R.w1, { send: false });
      check(!noLeaf.sim.ok && noLeaf.sim.revertData?.slice(0, 10) === V.toFunctionSelector('BadProof()'), 'an address that wrapped before the program cannot claim with another\'s data: BadProof');
      const fin = await state(S2);
      check(fin.claimed === sum && fin.held === 15_000n * TAC - sum, 'the distributor paid exactly the three leaves and keeps the rest of the 15,000 TAC', `totalClaimed ${tac(fin.claimed)}, holds ${tac(fin.held)}`);
      const out = [...new Set(svc.lines.filter((l) => /^\[shim\] outbound /.test(l)).map((l) => l.replace('[shim] outbound ', '')))];
      note(`outbound hosts the service reached for: ${out.join(' | ')}`);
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

if (process.env.POINTS_S2_PROOF_SHIM === '1') installShim(); else await main();
