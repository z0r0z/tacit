#!/usr/bin/env node
// Rebuilds the Starfish beta chain's state from Ethereum's own block records, with no leader asked, and holds it to the landing contract's
// `state()`: the same bytes `freeze` takes and the same nullifier tree an emergency exit reads its witnesses from. The page does this when no
// leader answers (dapp/starfish/wallet/exodus-local.js); this is the same code run from a terminal. It only reads: nothing is ever sent.
//
//   node tools/starfish-rebuild-state.mjs [--rpc URL] [--core 0x…] [--chain-id 1] [--from BLOCK] [--read windows|heights] [--window N]
//                                          [--timeout SECONDS] [--skip-landed] [--out state.hex] [--witness 0x<nullifier>]…
//
// --rpc      an Ethereum endpoint that serves eth_getLogs (default: Tacit's own node)
// --core     the landing contract (default: the beta's)
// --from     the block to read logs from (default: the beta's deployment block)
// --read     windows (default): the Published logs in ranges of --window blocks (9,500 by default); heights: the page's own request, a list of
//            100 block heights per call, over the whole range at first. Either way, a window the endpoint refuses by size or range, or leaves
//            unanswered twice, is cut (to the cap the endpoint names, or in half) and asked again from where it began; the smaller window is kept
//            for the rest of the run, and what was read is never read again. A rate limit is waited out (up to 20 times); a timeout, a dropped
//            connection or a server error is asked again (up to 4 times, a little later each time).
// --timeout  seconds an endpoint has to answer one call before it counts as a timeout (default 45)
// --skip-landed  do not check every height against the contract's own `Landed` events (by default each rebuilt block's state digest must be
//            the one the contract recorded when it took that block)
// --out      writes the state bytes (0x…, 2,264 bytes) to this file
// --witness  prints the absence witness an exit takes for this nullifier (or says it is spent); repeatable
// Every read is made at one block (the head when it starts), so a block landing meanwhile cannot make a good rebuild look wrong.
// Exits 0 when the rebuilt state hashes to the contract's (and, unless skipped, every height matches its Landed event), 1 otherwise.
import { writeFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3';
import { Replay, decodePublished, replayFromEthereum, stateDigest, PUBLISHED_TOPIC } from '../dapp/starfish/wallet/exodus-local.js';
import { makeReader } from './starfish-log-reader.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const all = (name) => process.argv.flatMap((a, i) => (a === name ? [process.argv[i + 1]] : []));
const RPC = arg('--rpc', 'https://node.tacit.finance/eth');
const CORE = arg('--core', '0x000000000000001a8f86d612db457d7c0252a282').toLowerCase();
const CHAIN_ID = Number(arg('--chain-id', 1));
const FROM = Number(arg('--from', 26645808));
const READ = arg('--read', 'windows');
const WINDOW = Number(arg('--window', 9500));
const TIMEOUT = Number(arg('--timeout', 45));
const SKIP_LANDED = process.argv.includes('--skip-landed');
if (!['windows', 'heights'].includes(READ)) { console.error('--read is windows or heights'); process.exit(2); }
const hex = (u) => '0x' + Buffer.from(u).toString('hex');
const unhex = (s) => Uint8Array.from(Buffer.from(String(s).replace(/^0x/, ''), 'hex'));
const n16 = (n) => '0x' + n.toString(16);
const LANDED_TOPIC = hex(keccak_256(new TextEncoder().encode('Landed(uint256,bytes32,bytes32,address,bytes32)')));
// An endpoint that will not serve the question at all (an archive-only refusal, a plan limit, a gateway error page, no answer after every try) ends the
// run with one plain line and no stack: the read needs an endpoint that serves eth_getLogs from the deployment block on. Nothing is ever sent from here.
const stop = (e) => {
  const said = String(e?.message || e).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
  console.error(`\nstopped: ${RPC} would not answer (${said}).\n  The rebuild needs an endpoint that serves eth_getLogs from block ${FROM} on: your own node, or a provider's archive plan. Nothing was sent.`);
  process.exit(1);
};
process.on('uncaughtException', stop);
process.on('unhandledRejection', stop);

const { rpc, scan, stats } = makeReader({ url: RPC, timeoutMs: TIMEOUT * 1000 });
const call = (data, tag) => rpc('eth_call', [{ to: CORE, data }, tag]);
const heightOf = (l) => Number(BigInt(l.topics[1]));
const topicOfHeight = (h) => '0x' + h.toString(16).padStart(64, '0');

const t0 = Date.now();
const head = Number(BigInt(await rpc('eth_blockNumber', []))), tag = n16(head);
const [height, want] = [Number(BigInt(await call('0x0ef26743', tag))), (await call('0xc19d93fb', tag)).toLowerCase()];
console.log(`core ${CORE} at block ${head}: height ${height}, state ${want}`);

// every Published log once, then handed to the replay by height
const logs = new Map(), tp = Date.now();
const keep = (got) => { for (const l of got) logs.set(heightOf(l), l); };
if (READ === 'windows') {
  await scan('published', { address: CORE, topics: [PUBLISHED_TOPIC], from: FROM, to: head, span: WINDOW, onLogs: keep });
} else {
  for (let h = 1; h <= height; h += 100) {
    const heights = Array.from({ length: Math.min(100, height - h + 1) }, (_, i) => h + i);
    await scan('heights', { address: CORE, topics: [PUBLISHED_TOPIC, heights.map(topicOfHeight)], from: FROM, to: head, span: Infinity, onLogs: keep });
  }
}
const readPublished = (Date.now() - tp) / 1000;
console.log(`read ${logs.size} Published logs (${READ === 'windows' ? `blocks ${FROM} to ${head}, ranges of ${WINDOW}` : `heights 1 to ${height}, 100 per call, from block ${FROM}`}) in ${readPublished.toFixed(1)} s`);

// the contract's own record of the state after each block it took (the Landed event), over the same blocks
const landed = new Map();
if (!SKIP_LANDED) {
  const tl = Date.now();
  await scan('landed', { address: CORE, topics: [LANDED_TOPIC], from: FROM, to: head, span: WINDOW, onLogs: (got) => { for (const l of got) landed.set(heightOf(l), String(l.data).slice(0, 66).toLowerCase()); } });
  console.log(`read ${landed.size} Landed events in ${((Date.now() - tl) / 1000).toFixed(1)} s`);
}
const readSecs = (Date.now() - t0) / 1000;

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
const replaySecs = (Date.now() - t1) / 1000;
console.log(`replayed ${rp.height} blocks in ${replaySecs.toFixed(1)} s: ${rp.notes.len} notes, ${rp.nf.size} nullifier records`);
console.log(`rebuilt state digest ${digest}`);
console.log(`contract state        ${want}   (at block ${head})`);
let ok = digest === want;

// every height: the digest after the block must be the one the contract recorded when it took it
let checked = 0, firstBad = null;
if (!SKIP_LANDED) {
  const step = new Replay({ chainId: CHAIN_ID, landing: CORE });
  for (let h = 1; h <= height; h++) {
    step.apply(decodePublished(logs.get(h)));
    const rec = landed.get(h);
    if (rec === undefined) { firstBad ??= `height ${h} has no Landed event`; continue; }
    if (hex(step.last) === rec) checked++; else firstBad ??= `height ${h}: rebuilt ${hex(step.last)}, the contract recorded ${rec}`;
  }
  console.log(`per-height check: ${checked} of ${height} heights rebuild to the state the contract recorded in its Landed event${firstBad ? `; FIRST DIFFERENCE: ${firstBad}` : ''}`);
  if (checked !== height) ok = false;
}
console.log(ok ? 'MATCH: the rebuilt state is the one the contract holds.' : 'MISMATCH: the rebuilt state is not the contract\'s.');
const calls = Object.entries(stats.calls).map(([m, n]) => `${m} x${n}`).join(', ');
console.log(`endpoint ${RPC}: ${calls}; ${(stats.bytes / 1e6).toFixed(2)} MB received; read ${readSecs.toFixed(1)} s, replay ${replaySecs.toFixed(1)} s, total ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(stats.refusals.length
  ? `the endpoint held the read up ${stats.refusals.length} time(s): ${stats.waits} rate-limit waits, ${stats.retries} retries after a timeout, a dropped connection or a server error, ${stats.halved} windows cut:\n  ${[...new Set(stats.refusals)].join('\n  ')}`
  : 'the endpoint turned away nothing');
if (arg('--out')) { writeFileSync(arg('--out'), hex(state) + '\n'); console.log(`state bytes written to ${arg('--out')}`); }
for (const n of all('--witness')) {
  const w = rp.witness(unhex(n));
  console.log(w ? `witness for ${n}:\n${hex(w)}` : `${n} is spent (it is in the nullifier tree) or zero: no witness`);
}
process.exit(ok ? 0 : 1);
