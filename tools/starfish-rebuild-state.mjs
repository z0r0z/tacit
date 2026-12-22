#!/usr/bin/env node
// Rebuilds the Starfish beta chain's state from Ethereum's own block records, with no leader asked, and holds it to the landing contract's
// `state()`: the same bytes `freeze` takes and the same nullifier tree an emergency exit reads its witnesses from. The page does this when no
// leader answers (dapp/starfish/wallet/exodus-local.js); this is the same code run from a terminal.
//
//   node tools/starfish-rebuild-state.mjs [--rpc URL] [--core 0x…] [--chain-id 1] [--from BLOCK] [--out state.hex] [--witness 0x<nullifier>]…
//
// --rpc      an Ethereum endpoint that serves eth_getLogs over ranges of 9,500 blocks (default: Tacit's own node)
// --core     the landing contract (default: the beta's)
// --from     the block to read logs from (default: the beta's deployment block)
// --out      writes the state bytes (0x…, 2,264 bytes) to this file
// --witness  prints the absence witness an exit takes for this nullifier (or says it is spent); repeatable
// Exits 0 when the rebuilt state hashes to the contract's, 1 when it does not or a record is missing.
import { writeFileSync } from 'node:fs';
import { replayFromEthereum, stateDigest, PUBLISHED_TOPIC } from '../dapp/starfish/wallet/exodus-local.js';

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const all = (name) => process.argv.flatMap((a, i) => (a === name ? [process.argv[i + 1]] : []));
const RPC = arg('--rpc', 'https://node.tacit.finance/eth');
const CORE = arg('--core', '0x000000000000001a8f86d612db457d7c0252a282').toLowerCase();
const CHAIN_ID = Number(arg('--chain-id', 1));
const FROM = Number(arg('--from', 26645808));
const WINDOW = 9500;
const hex = (u) => '0x' + Buffer.from(u).toString('hex');
const unhex = (s) => Uint8Array.from(Buffer.from(String(s).replace(/^0x/, ''), 'hex'));

let id = 0;
async function rpc(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(60_000) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message || JSON.stringify(j.error)}`);
  return j.result;
}
const call = (data) => rpc('eth_call', [{ to: CORE, data }, 'latest']);

const t0 = Date.now();
const [height, want] = [Number(BigInt(await call('0x0ef26743'))), (await call('0xc19d93fb')).toLowerCase()];
const head = Number(BigInt(await rpc('eth_blockNumber', [])));
console.log(`core ${CORE}: height ${height}, state ${want}`);

// every Published log once, in windows the endpoint will serve, then handed to the replay by height
const logs = new Map();
for (let a = FROM; a <= head; a += WINDOW) {
  const got = await rpc('eth_getLogs', [{ address: CORE, topics: [PUBLISHED_TOPIC], fromBlock: '0x' + a.toString(16), toBlock: '0x' + Math.min(head, a + WINDOW - 1).toString(16) }]);
  for (const l of got) logs.set(Number(BigInt(l.topics[1])), l);
}
console.log(`read ${logs.size} Published logs from block ${FROM} to ${head} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

const t1 = Date.now();
let rp;
try {
  rp = await replayFromEthereum({
    landing: CORE, chainId: CHAIN_ID, height, chunk: 1000,
    getLogs: async (f) => f.topics[1].map((h) => logs.get(Number(BigInt(h)))).filter(Boolean),
    onProgress: ({ done, of }) => { if (done === of || done % 100 === 0) process.stderr.write(`\r  replayed ${done} of ${of}`); },
  });
  process.stderr.write('\n');
} catch (e) {
  process.stderr.write('\n');
  console.error(`FAILED: ${e.message}`);
  process.exit(1);
}
const state = rp.stateBytes(), digest = hex(stateDigest(state));
console.log(`replayed ${rp.height} blocks in ${((Date.now() - t1) / 1000).toFixed(1)} s: ${rp.notes.len} notes, ${rp.nf.size} nullifier records`);
console.log(`rebuilt state digest ${digest}`);
console.log(`contract state        ${want}`);
const ok = digest === want;
console.log(ok ? 'MATCH: the rebuilt state is the one the contract holds.' : 'MISMATCH: the rebuilt state is not the contract\'s.');
if (arg('--out')) { writeFileSync(arg('--out'), hex(state) + '\n'); console.log(`state bytes written to ${arg('--out')}`); }
for (const n of all('--witness')) {
  const w = rp.witness(unhex(n));
  console.log(w ? `witness for ${n}:\n${hex(w)}` : `${n} is spent (it is in the nullifier tree) or zero: no witness`);
}
process.exit(ok ? 0 : 1);
