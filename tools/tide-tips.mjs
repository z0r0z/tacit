#!/usr/bin/env node
// What the Tide Pool fee policy (server/tide-move.mjs, FEE_SLOTS: SPX and TAC kept, PEPE and BOLD sold) would do now with an account's tips, without
// sending anything: for each slot, what the account holds, what that is worth by this block's reads, and the next step. The relay sends its own steps,
// in its own nonce order; this never signs or sends.
//
//   node tools/tide-tips.mjs (--relay 0x... | TIDE_MOVE_RELAY_KEY in the environment) [--rpc https://...] [--min-wei N]
import { secp, keccak_256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { planFees, readLpWei, readTacLpWei, readBoldWei, PEPE_PAIR } from '../server/tide-move.mjs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const bytesOf = (h) => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));

let relay = String(opt('relay') || '').toLowerCase();
const key = String(process.env.TIDE_MOVE_RELAY_KEY || '').replace(/^0x/, '');
if (!relay && /^[0-9a-fA-F]{64}$/.test(key)) relay = '0x' + bytesToHex(keccak_256(secp.getPublicKey(bytesOf(key), false).slice(1)).slice(12));
if (!/^0x[0-9a-f]{40}$/.test(relay)) {
  console.error('usage: node tools/tide-tips.mjs (--relay 0x... | TIDE_MOVE_RELAY_KEY set) [--rpc URL] [--min-wei N]');
  process.exit(2);
}
const rpcUrl = opt('rpc') || String(process.env.TIDE_MOVE_RPC_URLS || 'https://ethereum-rpc.publicnode.com').split(',')[0].trim();
const rpc = async (method, params) => {
  const r = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'rpc error');
  return j.result;
};
const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const gas = async () => {
  const [b, p] = await Promise.all([rpc('eth_getBlockByNumber', ['latest', false]), rpc('eth_maxPriorityFeePerGas', []).then(BigInt, () => 100_000_000n)]);
  return { base: BigInt(b.baseFeePerGas || 0), prio: p < 10_000_000n ? 10_000_000n : p };
};
const eth = (w) => (Number(w) / 1e18).toFixed(6);

const readers = { 1: () => readLpWei(call), 2: () => readLpWei(call, { pair: PEPE_PAIR, scale: 1n }), 3: () => readBoldWei(call), 4: () => readTacLpWei(call) };
const plans = await planFees({ call, relay, gas, fair: (asset) => readers[asset](), ...(opt('min-wei') ? { minWei: BigInt(opt('min-wei')) } : {}) });
console.log(`account ${relay}  (${eth(BigInt(await rpc('eth_getBalance', [relay, 'latest'])))} ETH for gas)`);
for (const p of plans) console.log(`${p.sym.padEnd(5)} ${p.amount ? `${p.step} ${p.amount}, worth ${eth(p.worth)} ETH: ` : ''}${p.go ? 'would send' : p.why}`);
