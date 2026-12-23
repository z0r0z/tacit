#!/usr/bin/env node
// What the Tide Pool relay's tip sweep (server/tide-move.mjs) would do now, without sending anything: the tips the relay's account holds in the
// slot's token, the part that unwraps whole, what LpZap would pay for it in ETH, what the pair says it is worth this block, and the gas.
// The relay itself sends the sweep, in its own nonce order; this never signs or sends (a second sender from the relay's key would race it).
//
//   node tools/tide-tips.mjs --zap 0x... (--relay 0x... | TIDE_MOVE_RELAY_KEY in the environment) [--rpc https://...] [--min-wei N] [--max-dev-bps N]
import { secp, keccak_256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { planSweep, readLpWei } from '../server/tide-move.mjs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const bytesOf = (h) => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));

const zap = String(opt('zap') || process.env.TIDE_MOVE_ZAP || '').toLowerCase();
let relay = String(opt('relay') || '').toLowerCase();
const key = String(process.env.TIDE_MOVE_RELAY_KEY || '').replace(/^0x/, '');
if (!relay && /^[0-9a-fA-F]{64}$/.test(key)) relay = '0x' + bytesToHex(keccak_256(secp.getPublicKey(bytesOf(key), false).slice(1)).slice(12));
if (!/^0x[0-9a-f]{40}$/.test(zap) || !/^0x[0-9a-f]{40}$/.test(relay)) {
  console.error('usage: node tools/tide-tips.mjs --zap 0x... (--relay 0x... | TIDE_MOVE_RELAY_KEY set) [--rpc URL] [--min-wei N] [--max-dev-bps N]');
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

const plan = await planSweep({
  call, relay, zap, gas, fair: () => readLpWei(call),
  ...(opt('min-wei') ? { minWei: BigInt(opt('min-wei')) } : {}),
  ...(opt('max-dev-bps') ? { maxDevBps: BigInt(opt('max-dev-bps')) } : {}),
});
const [bal] = await Promise.all([rpc('eth_getBalance', [relay, 'latest'])]);
console.log(`relay        ${relay}  (${eth(BigInt(bal))} ETH for gas)`);
console.log(`wrapper      ${plan.wrapper}`);
console.log(`tips held    ${plan.held}  (sweepable ${plan.amount})`);
if (plan.amount) {
  console.log(`zap pays     ${eth(plan.quote)} ETH`);
  console.log(`pair worth   ${eth(plan.worth)} ETH  (this block only: the relay uses the median of its reads over six hours)`);
  console.log(`gas          about ${eth(plan.gasWei)} ETH`);
}
console.log(`${plan.go ? 'would sweep' : 'would wait'}: ${plan.why}`);
