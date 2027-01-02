#!/usr/bin/env node
// A payment from the Ethereum pool whose answer is lost, and the same one pressed again, on a mainnet fork: the REAL relay process (worker-relay/src/evm-pool-keepers.js) on the live pool and router, this
// repository's wallet with real proofs, and a network between the two that goes down once the relay has the payment. What the payee holds is read from the chain after each press.
//
//   node tests/evm-pool-send-once-fork.mjs        (FORK=<rpc url>; WALLET=<path> makes the same presses with another build of the wallet; ONLY=<parts of cases' names, with | between>; Node 20)
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../worker-relay/package.json', import.meta.url));
const snarkjs = require('snarkjs'), { privateKeyToAccount } = require('viem/accounts'), { poseidon2, poseidon3, poseidon4, poseidon5, poseidon7 } = require('poseidon-lite');
const { proveTransact } = await import('../dapp/evm-pool-zk-prover.js');
const M = await import(process.env.WALLET ? pathToFileURL(process.env.WALLET).href : '../dapp/evm-pool-wallet.js'), { evmPoolKeys, makeEvmPoolWallet, jsonRpc, lastPress = () => '' } = M;
const { makeEvmPoolZk } = await import('../dapp/evm-pool-zk.js');
const { calldata } = await import('../dapp/evm-pool-gateway.js');

// The wallet's waits (a minute for an answer on the chain, two for a payment on its way) pass six times as fast; the relay, the chain and the proofs keep their own time.
const K = 6, realSet = globalThis.setTimeout, realNow = Date.now, T0 = realNow();
globalThis.setTimeout = (f, ms = 0, ...a) => realSet(f, ms / K, ...a);
Date.now = () => T0 + (realNow() - T0) * K;
const sleep = (ms) => new Promise((r) => realSet(r, ms));

const ROOT = new URL('../', import.meta.url).pathname, ART = join(ROOT, 'dapp/evm-pool/'), FORK = process.env.FORK || 'https://mainnet.gateway.tenderly.co';
const PORT = 25300 + Math.floor(Math.random() * 300), RPC = `http://127.0.0.1:${PORT}`, KPORT = PORT + 400, KEEPER = `http://127.0.0.1:${KPORT}`;
const POOL = '0x000000c2A20657CE25f2Ba99737933D031AFBEE9', ROUTER = '0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5', FROM_BLOCK = 26069245;
const keyA = '0x' + 'a1'.repeat(32), RELAYER = privateKeyToAccount(keyA).address, USER = '0x00000000000000000000000000000000000de941';
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const hx = (v) => '0x' + BigInt(v).toString(16), eth = (v) => Number(v) / 1e18, HASH = /^0x[0-9a-f]{64}$/i;
const post = async (url, method, params) => { const j = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message}`), { data: j.error.data }); return j.result; };
const rpcA = (m, p = []) => post(RPC, m, p), bal = async (a) => BigInt(await rpcA('eth_getBalance', [a, 'latest']));

const head = BigInt(await post(FORK, 'eth_blockNumber', [])) - 2n;
const procs = [], tmp = mkdtempSync(join(tmpdir(), 'evm-pool-send-once-'));
process.on('exit', () => { for (const p of procs) p.kill('SIGKILL'); rmSync(tmp, { recursive: true, force: true }); });
procs.push(spawn('anvil', ['--port', String(PORT), '--fork-url', FORK, '--fork-block-number', String(head), '--chain-id', '1', '--silent', '--gas-limit', '300000000', '--no-rate-limit'], { stdio: 'ignore' }));
for (let i = 0; ; i++) { try { await rpcA('eth_chainId'); break; } catch { if (i > 150) throw new Error('anvil did not start'); await sleep(200); } }
for (const a of [USER, RELAYER]) { await rpcA('anvil_setBalance', [a, hx(10n ** 18n)]); await rpcA('anvil_impersonateAccount', [a]); }
const klog = [], keeper = spawn('node', ['src/evm-pool-keepers.js'], { cwd: join(ROOT, 'worker-relay'), stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, PORT: String(KPORT), EVM_POOL_CHAINS: '1', EVM_POOL_ADDR: POOL, EVM_POOL_ROUTER_ADDR: ROUTER, EVM_POOL_KEEPER_DB: join(tmp, 'keeper.db'),
  EVM_POOL_RPC_URL_1: RPC, EVM_POOL_KEEPER_SEND_RPC_URLS_1: RPC, EVM_POOL_KEEPER_PRIV_1: keyA, EVM_POOL_START_BLOCK_1: String(FROM_BLOCK), EVM_POOL_KEEPER_MIN_FEES_1: 'eth:1000',
  EVM_POOL_CONFIRMATIONS: '0', EVM_POOL_KEEPER_POLL_SECS: '1', EVM_POOL_LOG_CHUNK: '50000', EVM_POOL_KEEPER_FACTS: '0', EVM_POOL_KEEPER_POINTS: '0',
  EVM_POOL_WASM: ART + 'transact.wasm', EVM_POOL_ZKEY: ART + 'transact_final.zkey', EVM_POOL_VK: ART + 'transact_vk.json',
} });
procs.push(keeper);
for (const s of [keeper.stdout, keeper.stderr]) s.on('data', (d) => klog.push(String(d)));
for (let i = 0; ; i++) {
  try { if ((await fetch(`${KEEPER}/health`)).ok) break; } catch {}
  if (i > 300 || keeper.exitCode != null) { console.error(klog.join('').split('\n').slice(-30).join('\n')); throw new Error('the relay did not become ready'); }
  await sleep(500);
}

// The network the wallet is on. `relay`: what becomes of the next payments handed to the relay, one after the other:
//   lost   the relay takes it, and its answer alone is lost          cut    the relay takes it, and the network is down from then on
//   never  the network goes down before the relay has it             held   it waits somewhere on the way (`held`), and the network is down from then on
const net = { down: false, relay: [], posts: 0, held: null }, gone = () => { throw new TypeError('Failed to fetch'); };
const wire = async (url, init) => {
  if (net.down) gone();
  if (!/\/relay$/.test(new URL(url).pathname)) return fetch(url, init);
  net.posts++;
  const how = net.relay.shift() || 'ok';
  if (how === 'ok') return fetch(url, init);
  if (how === 'held') net.held = JSON.parse(init.body);
  else if (how !== 'never') await Promise.race([fetch(url, { ...init, signal: undefined }).then((r) => r.text()), sleep(8000)]);
  if (how !== 'lost') net.down = true;
  return gone();
};
const P = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5, 7: poseidon7 }, zk = makeEvmPoolZk({ poseidon: (xs) => P[xs.length](xs) });
const wasm = readFileSync(ART + 'transact.wasm'), zkey = readFileSync(ART + 'transact_final.zkey'), prove = (input) => proveTransact(input, { wasm, zkey, snarkjs });
const signer = { address: USER, rpc: jsonRpc([RPC]), send: ({ to, data, value }) => rpcA('eth_sendTransaction', [{ from: USER, to, data, value: hx(value || 0), gas: '0x7A1200' }]) };
const walletOf = (priv, store = null) => {
  const w = makeEvmPoolWallet({ zk, keys: evmPoolKeys(zk, priv), keeper: `${KEEPER}/1/evm-pool/keeper`, store, feed: true, prove, fetchImpl: wire,
    chain: { chainId: 1, pool: POOL, router: ROUTER, rpc: jsonRpc([RPC], wire), deployBlock: FROM_BLOCK, confirmations: 0, logChunk: 50000, relayer: RELAYER, maxRelayFee: 10n ** 17n } });
  w.connect(signer);
  return w;
};
const mem = new Map(), store = { get: (k) => mem.get(k) ?? null, set: (k, v) => { mem.set(k, v); } }, rnd = (k) => crypto.getRandomValues(new Uint8Array(k));
const mine = rnd(32), payee = walletOf(rnd(32)), AMT = 10n ** 16n, fresh = () => '0x' + Buffer.from(rnd(20)).toString('hex');
let me = walletOf(mine, store);
const reload = () => { me = walletOf(mine, store); return me.sync(); };
const caught = (p) => p.then(() => null, (e) => e), kept = (e) => e?.again === true && /pressing again (finishes|checks on) this same payment, which can only go out once/.test(e.message);
// The pool's own word on a payment: what its `transact`, called by the relay with the one given, would do now.
const U2 = { tuple: ['uint256', 'uint256'] }, TX = 'transact(uint256[2],uint256[2][2],uint256[2],uint256[11],address,int256,address,uint256,bytes,bytes)';
const TX_T = [U2, { tuple: [U2, U2] }, U2, { tuple: Array(11).fill('uint256') }, 'address', 'uint256', 'address', 'uint256', 'bytes', 'bytes'];
const poolWouldTake = ({ tx: t }) => rpcA('eth_call', [{ from: RELAYER, to: POOL, data: calldata(TX, TX_T, [t.pA, t.pB, t.pC, t.publicInputs, t.recipient, BigInt.asUintN(256, BigInt(t.extAmount)), t.relayer, BigInt(t.fee), t.memo0, t.memo1]) }, 'latest']).then(() => true, () => false);

for (const a of [5n, 5n]) await me.deposit({ amount: a * AMT });
ok(me.summary().notes === 2 && me.summary().balance === 10n * AMT, `two notes of ${eth(5n * AMT)} ETH are in the live pool: either covers every payment below`);

const cases = [
  ['the answer alone is lost: the payment is found on the chain by the press that made it', async (name) => {
    const to = fresh();
    net.relay = ['lost', 'lost', 'lost'];
    const h = await me.withdraw({ to, amount: AMT, once: true }).catch((e) => e.message);
    ok(HASH.test(h) && !lastPress(h) && await bal(to) === AMT, `${name} (they hold ${eth(await bal(to))} ETH)`);
  }],
  ['a withdrawal, the network down once the relay has it, pressed again after a reload', async (name) => {
    const to = fresh();
    net.relay = ['cut'];
    const e = await caught(me.withdraw({ to, amount: AMT, once: true }));
    net.down = false;
    ok(kept(e) && await bal(to) === AMT, `${name}: the first press cannot tell, and it went out`);
    await reload();
    const posts = net.posts, h = await me.withdraw({ to, amount: AMT, once: true }).catch((x) => x.message);
    ok(await bal(to) === AMT && net.posts === posts && !!lastPress(h), `${name}: it is that payment, and the relay is asked for nothing (they hold ${eth(await bal(to))} ETH)`);
  }],
  ['a private payment, the same way, pressed again on the page as it is', async (name) => {
    await payee.sync();
    const was = payee.summary().balance;
    net.relay = ['cut'];
    const e = await caught(me.send({ to: payee.address, amount: AMT, once: true }));
    net.down = false;
    const h = await me.send({ to: payee.address, amount: AMT, once: true }).catch((x) => x.message);
    await payee.sync();
    ok(kept(e) && !!lastPress(h) && payee.summary().balance - was === AMT, `${name}: they have it once (${eth(payee.summary().balance - was)} ETH)`);
  }],
  ['one that is on its way and in no block yet', async (name) => {
    const to = fresh();
    await rpcA('evm_setAutomine', [false]);
    net.relay = ['cut'];
    const e = await caught(me.withdraw({ to, amount: AMT, once: true }));
    net.down = false;
    await reload();
    let waited = false;
    const h = await me.withdraw({ to, amount: AMT, once: true, onStep: (s) => { if (/on its way already/.test(s) && !waited) { waited = true; realSet(() => rpcA('evm_setAutomine', [true]).then(() => rpcA('evm_mine')), 1500); } } }).catch((x) => x.message);
    await rpcA('evm_setAutomine', [true]); await rpcA('evm_mine');
    ok(kept(e) && waited && !!lastPress(h) && await bal(to) === AMT, `${name}: pressed again it is waited for, and is that one (they hold ${eth(await bal(to))} ETH)`);
  }],
  ['one the relay never had', async (name) => {
    const to = fresh();
    net.relay = ['never'];
    const e = await caught(me.withdraw({ to, amount: AMT, once: true }));
    net.down = false;
    ok(kept(e) && await bal(to) === 0n, `${name}: nothing went out, and the wallet says it cannot tell`);
    const h = await me.withdraw({ to, amount: AMT, once: true }).catch((x) => x.message);
    ok(HASH.test(h) && !lastPress(h) && await bal(to) === AMT, `${name}: pressed again it goes out, once`);
  }],
  ['one that waits on the way while the next press goes out', async (name) => {
    const to = fresh();
    net.relay = ['held'];
    const e = await caught(me.withdraw({ to, amount: AMT, once: true }));
    net.down = false;
    ok(kept(e) && await poolWouldTake(net.held), `${name}: the pool would still take the first`);
    await reload();
    const h = await me.withdraw({ to, amount: AMT, once: true }).catch((x) => x.message);
    ok(HASH.test(h) && await bal(to) === AMT && !(await poolWouldTake(net.held)), `${name}: the second spends a note of the first, so the pool takes that one no more`);
    const late = await fetch(`${KEEPER}/1/evm-pool/keeper/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(net.held) });
    await sleep(1500);
    ok(late.status !== 200 && await bal(to) === AMT, `${name}: handed to the relay after all, it is refused (${late.status}; they hold ${eth(await bal(to))} ETH)`);
  }],
  ['a one-time address', async (name) => {
    const meta = 'st:eth:0x' + [1, 2].map(() => Buffer.from(evmPoolKeys(zk, rnd(32)).V.toRawBytes(true)).toString('hex')).join('');
    net.relay = ['cut'];
    const go = () => me.withdrawStealth({ to: meta, amount: AMT, once: true }), from = me.summary().balance, e = await caught(go());
    net.down = false;
    await reload();
    const r = await go().catch((x) => ({ err: x.message })), spent = from - me.summary().balance;
    ok(kept(e) && !!lastPress(r.hash || '') && await bal(r.to) === AMT && spent < 2n * AMT, `${name}: pressed again it is the first one, at its own address, which holds ${r.to ? eth(await bal(r.to)) : r.err} ETH (${eth(spent)} ETH left the balance)`);
  }],
];
for (const [name, go] of cases) {
  if (process.env.ONLY && !process.env.ONLY.split('|').some((x) => name.includes(x))) continue;
  net.down = false; net.relay = [];
  try { await go(name); } catch (e) { ok(false, `${name}: ${String(e?.stack || e).slice(0, 400)}`); }
}
console.log(`\n${n} ok, ${fails} failed`);
if (fails && process.env.KLOG) console.log(klog.join('').split('\n').slice(-40).join('\n'));
process.exit(fails ? 1 : 0);
