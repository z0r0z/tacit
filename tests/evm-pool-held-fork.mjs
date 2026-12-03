#!/usr/bin/env node
// A relayed withdrawal into a call escrow or a wrap box, on a mainnet fork with the live pool and router, this repository's wallet and a real proof
// made here. The relay in this test sends the proof to pool.transact alone, so the box is paid and the router never runs it; the wallet must say so,
// keep what opens the box, and finish it later from the signer, from a wallet made anew over the same store.
//
//   node tests/evm-pool-held-fork.mjs        (FORK=<rpc url>)
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire, register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) { if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx); return next(spec, ctx); }`));
const require = createRequire(new URL('../worker-relay/package.json', import.meta.url));
const snarkjs = require('snarkjs');

const { makeEvmPoolWallet, evmPoolKeys, jsonRpc } = await import('../dapp/evm-pool-wallet.js');
const { makeEvmPoolZk } = await import('../dapp/evm-pool-zk.js');
const { proveTransact } = await import('../dapp/evm-pool-zk-prover.js');
const { poseidon1, poseidon2, poseidon3, poseidon4, poseidon5, poseidon6, poseidon7 } = require('poseidon-lite');
const { callIntent, calldata } = await import('../dapp/evm-pool-gateway.js');
const { POOL, ROUTER, CHAIN } = await import('../dapp/swap/later.js');

const ROOT = new URL('../', import.meta.url).pathname, ART = ROOT + 'dapp/evm-pool/';
const FORK = process.env.FORK || 'https://ethereum-rpc.publicnode.com';
const PORT = 25300 + Math.floor(Math.random() * 300), RPC = `http://127.0.0.1:${PORT}`;
const ZERO = '0x0000000000000000000000000000000000000000';
const FROM = '0x00000000000000000000000000000000000dE911', RELAYER = '0x00000000000000000000000000000000000De1a7', DEST = '0x00000000000000000000000000000000000dE5a1';
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rpcA = async (method, params = []) => {
  const j = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (j.error) throw Object.assign(new Error(j.error.message), { data: j.error.data, rpc: true });
  return j.result;
};
const hex = (v) => '0x' + BigInt(v).toString(16);
const bal = async (a) => BigInt(await rpcA('eth_getBalance', [a, 'latest']));
const send = (from, to, data, value = 0n) => rpcA('eth_sendTransaction', [{ from, to, data, value: hex(value), gas: hex(3_000_000) }]);

const anvil = spawn('anvil', ['--port', String(PORT), '--fork-url', FORK, '--chain-id', '1', '--silent', '--no-rate-limit'], { stdio: 'ignore' });
process.on('exit', () => anvil.kill('SIGKILL'));
for (let i = 0; ; i++) { try { await rpcA('eth_chainId'); break; } catch { if (i > 150) throw new Error('anvil did not start'); await sleep(200); } }
for (const a of [FROM, RELAYER]) { await rpcA('anvil_setBalance', [a, hex(10n ** 19n)]); await rpcA('anvil_impersonateAccount', [a]); }
await rpcA('anvil_setCode', [DEST, '0x']);

const PO = { 1: poseidon1, 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5, 6: poseidon6, 7: poseidon7 };
const zk = makeEvmPoolZk({ poseidon: (xs) => PO[xs.length](xs) });
const wasm = readFileSync(ART + 'transact.wasm'), zkey = readFileSync(ART + 'transact_final.zkey');
const keys = evmPoolKeys(zk, crypto.getRandomValues(new Uint8Array(32)));
const kept = new Map(), store = { get: (k) => kept.get(k) ?? null, set: (k, v) => kept.set(k, v) };
const prove = (input) => proveTransact(input, { wasm, zkey, snarkjs });

// The relay: `mode` is 'direct' (pool.transact alone, then its hash), 'refuse' (the same, but answers that it refused) or 'honest' (the router).
let mode = 'direct', sentDirect = null;
const TX = '(uint256[2],uint256[2][2],uint256[2],uint256[11],address,int256,address,uint256,bytes,bytes)';
const TXT = [{ tuple: ['uint256', 'uint256'] }, { tuple: [{ tuple: ['uint256', 'uint256'] }, { tuple: ['uint256', 'uint256'] }] }, { tuple: ['uint256', 'uint256'] }, { tuple: Array(11).fill('uint256') }, 'address', 'uint256', 'address', 'uint256', 'bytes', 'bytes'];
const txArgs = (t) => [t.pA, t.pB, t.pC, t.publicInputs, t.recipient, BigInt.asUintN(256, BigInt(t.extAmount)), t.relayer, BigInt(t.fee), t.memo0, t.memo1];
const reply = (status, body) => ({ ok: status === 200, status, headers: { get: () => null }, json: async () => body });
let honestSend = null;
const fetchImpl = async (url, init) => {
  const at = new URL(url), path = at.pathname;
  if (path.startsWith('/events')) return fetch(CHAIN.keeper + path + at.search, { signal: init?.signal });
  if (path.endsWith('/quote')) return reply(200, { chainId: 1, pool: POOL, relayer: RELAYER, fee: '1000000000000' });
  if (path.endsWith('/receive')) return reply(200, {});
  if (path.endsWith('/relay')) {
    const body = JSON.parse(init.body);
    if (mode === 'honest') return reply(200, { txHash: await honestSend(body) });
    sentDirect = await send(RELAYER, POOL, calldata(`transact${TX}`, TXT, txArgs(body.tx)));
    return mode === 'refuse' ? reply(400, { error: 'not today' }) : reply(200, { txHash: sentDirect });
  }
  return reply(404, { error: 'no' });
};
const signer = { address: FROM, send: ({ to, data, value }) => send(FROM, to, data, BigInt(value || 0)) };
const make = () => makeEvmPoolWallet({
  zk, keys, keeper: 'https://k.test', fetchImpl, feed: true, store, signer, prove,
  chain: { chainId: 1, pool: POOL, router: ROUTER, rpc: jsonRpc(RPC), deployBlock: CHAIN.deployBlock, confirmations: 0, relayer: RELAYER, logChunk: 40000, maxRelayFee: 10n ** 16n },
});

let w = make();
console.log('depositing');
await w.deposit({ amount: 10n ** 17n });
ok(w.summary().balance === 10n ** 17n, 'a note is in the live pool');

const intentOf = async (value, deadline) => callIntent({
  calls: [{ target: DEST, value }], refund: await w.refundBox(), deadline, nonce: BigInt('0x' + Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex')),
});
const chainTime = async () => BigInt((await rpcA('eth_getBlockByNumber', ['latest', false])).timestamp);
const AMT = 10n ** 16n;

for (const m of ['direct', 'refuse']) {
  mode = m;
  const before = await bal(DEST);
  const intent = await intentOf(AMT, (await chainTime()) + 3600n);
  const e = await w.withdrawAndCall({ intent, amount: AMT }).then(() => null, (x) => x);
  ok(!!e?.escrow && /Do not send it again/.test(e.message), `relay ${m}: the wallet says the funds are held, not sent (${e?.message?.slice(0, 40)})`);
  ok(e?.escrow && (await bal(e.escrow)) === AMT && (await bal(DEST)) === before, `relay ${m}: the escrow was paid and the call did not run`);
  w = make();                                                          // a reload: nothing but the store carries over
  await w.sync();
  const held = await w.held();
  ok(held.length === 1 && held[0].box.toLowerCase() === e.escrow.toLowerCase() && held[0].amount === AMT && !held[0].late, `relay ${m}: a new wallet over the store lists it`);
  const r = await w.finishHeld(held[0].box);
  ok(!r.refunded && (await bal(DEST)) === before + AMT && (await bal(held[0].box)) === 0n, `relay ${m}: finished from the signer, the call ran`);
  ok((await w.held()).length === 0, `relay ${m}: nothing is held after`);
}

// the wrap box of a move into V1
mode = 'direct';
{
  const commit = '0x' + '1'.repeat(1) + Buffer.from(crypto.getRandomValues(new Uint8Array(31))).toString('hex') + '0';
  const e = await w.toV1({ amount: AMT, commit, via: 'relay' }).then(() => null, (x) => x);
  ok(!!e?.escrow && (await bal(e.escrow)) === AMT, 'a move into V1 sent past the router: said held, the box was paid');
  w = make(); await w.sync();
  const held = await w.held();
  ok(held.length === 1 && held[0].kind === 'wrap', 'the wrap box is listed');
  await w.finishHeld(held[0].box);
  ok((await bal(held[0].box)) === 0n && (await w.held()).length === 0, 'the wrap was completed from the signer');
}

// after the deadline the escrow goes back to its refund box
{
  const intent = await intentOf(AMT, (await chainTime()) + 3600n);
  const e = await w.withdrawAndCall({ intent, amount: AMT }).then(() => null, (x) => x);
  await rpcA('evm_increaseTime', [7200]); await rpcA('evm_mine', []);
  const held = await w.held();
  ok(held.length === 1 && held[0].late, 'past its deadline it is listed as late');
  const r = await w.finishHeld(e.escrow);
  ok(r.refunded && (await bal(intent.refund)) === AMT, 'it was returned to the wallet’s own refund box');
}

// the relay doing its job: the router runs the call and nothing is said
{
  mode = 'honest';
  const intent = await intentOf(AMT, (await chainTime()) + 3600n);
  const { callIntentAbi, CALL_INTENT_SIG } = await import('../dapp/evm-pool-gateway.js');
  const a = callIntentAbi(intent);
  honestSend = (body) => send(RELAYER, ROUTER, calldata(`withdrawAndCall(${TX},${CALL_INTENT_SIG})`, [{ tuple: TXT }, a.type], [txArgs(body.tx), a.value]));
  const before = await bal(DEST);
  const h = await w.withdrawAndCall({ intent, amount: AMT });
  ok(/^0x[0-9a-f]{64}$/i.test(h) && (await bal(DEST)) === before + AMT, 'an honest relay: the hash is answered and the call ran');
  ok((await w.held()).length === 0, 'and nothing is held');
}

// a browser that will not keep the record sends nothing
{
  const full = makeEvmPoolWallet({
    zk, keys, keeper: 'https://k.test', fetchImpl, feed: true, signer, prove, store: { get: () => null, set: () => {} },
    chain: { chainId: 1, pool: POOL, router: ROUTER, rpc: jsonRpc(RPC), deployBlock: CHAIN.deployBlock, confirmations: 0, relayer: RELAYER, logChunk: 40000, maxRelayFee: 10n ** 16n },
  });
  mode = 'direct'; sentDirect = null;
  const e = await full.withdrawAndCall({ intent: await intentOf(AMT, (await chainTime()) + 3600n), amount: AMT }).then(() => null, (x) => x);
  ok(!!e && /nothing was sent/.test(e.message) && sentDirect === null, 'with no room to keep the record, the relay is never given the proof');
}

console.log(`\n${n} ok, ${fails} failed`);
anvil.kill('SIGKILL');
process.exit(fails ? 1 : 0);
