// A rush on the Starfish relay (server/starfish-move.mjs) on a mainnet FORK: 45 ETH deposit boxes of the real wallet (its wasm keys, proofs and signatures), all handed to the real
// relay at the same moment, against the live boxes and chain contracts. Forty are taken and five are told it is busy, and those go in when asked again, as the page does by itself.
// The private endpoints the relay sends through are played here, since none of them can see a fork, in the two ways one could treat many transactions of one sender:
//   queue   keeps them all and puts in what it can each block, but never one that would revert: a box emptied under its completion then holds up every nonce behind it
//   strict  takes only the sender's next nonce and forgets the rest, the worst an endpoint could do
// Once all are handed in the clock runs SPEED times faster than a wall clock (blocks of 12 s). What this cannot show is which of the two the real endpoints do.
// SWAP=good (20 boxes, four of them handed in after it) puts a private swap (ETH to DAI, the live router and Uniswap pool, its escrow paid here as the block that lands its exit would) on the same relay once the first sixteen are in
// flight: it goes out behind them and runs. SWAP=bad empties its escrow the moment it is sent, so it can never land: the deposits behind it must still all go in.
//   FORK_RPC=https://eth.drpc.org MODE=queue|strict [SWAP=good|bad] node tests/starfish-move-burst-fork.mjs        Needs anvil. Stops only the anvil it started.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { Readable } from 'node:stream';
import { makeStarfishMove } from '../server/starfish-move.mjs';
import { withStarfishSwaps, memSwapStore, CALLS, SWAP_ROUTER02, SWAP_TOKENS, SEL } from '../server/starfish-swap.mjs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && !s.startsWith('//')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); }, key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };

const MODE = process.env.MODE || 'queue', SWAP = process.env.SWAP || '', N = Number(process.env.N || (SWAP ? 20 : 45)), LATE = SWAP ? 4 : 0, SPEED = 12, PORT = 27000 + Math.floor(Math.random() * 900), URL_ = `http://127.0.0.1:${PORT}`;
const CHAIN = '0x000000000000001a8f86d612db457d7c0252a282', BOXES = '0x0000000000004a589ba6e2eda4b4f4909bba600c', LANDED = '0x6d416aa11f7b944874fb73a05959b85779562f9bec1bcfe93dfa8ad5ad743c37';
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms)), hx = (x) => '0x' + BigInt(x).toString(16), ok = (m) => console.log(`ok - ${m}`);
const rpc = async (method, params = []) => {
  const t = Date.now(), slow = process.env.LOG && setTimeout(() => console.log(`  slow: ${method} ${JSON.stringify(params).slice(0, 60)}`), 5000);
  try { return await asked(method, params); } finally { clearTimeout(slow); if (process.env.LOG && Date.now() - t > 5000) console.log(`  slow: ${method} took ${Date.now() - t} ms`); }
};
const asked = async (method, params) => {
  const j = await (await fetch(URL_, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (j.error) throw Object.assign(new Error(j.error.message), { revert: j.error.code === 3 || /revert/i.test(j.error.message || '') });
  return j.result;
};
const anvil = spawn('anvil', ['--fork-url', process.env.FORK_RPC || 'https://eth.drpc.org', '--port', String(PORT), '--chain-id', '1', '--silent', '--no-storage-caching', '--no-mining', '--retries', '10'], { stdio: 'ignore' });
process.on('exit', () => { anvil.kill(); });
for (let i = 0; ; i++) { try { await rpc('eth_chainId'); break; } catch (e) { if (i > 60) throw e; await pause(500); } }

const born = BigInt(await rpc('eth_blockNumber')), start = Date.now(), epoch0 = Number((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp) * 1000;
let fastFrom = null;   // the clock is a wall clock until everything is handed in, and fast from then on
const now = () => epoch0 + (fastFrom == null ? Date.now() - start : fastFrom - start + (Date.now() - fastFrom) * SPEED);
const BASE = 100_000_000n;   // 0.1 gwei, about what mainnet is as this is written
await rpc('anvil_setNextBlockBaseFeePerGas', [hx(BASE)]); await rpc('evm_mine', []);

const waiting = new Map(), kept = new Map();   // nonce -> { raw, open }: what the relay has sent and is not mined; hash -> nonce
let relayAddr = null, blocks = 0, reads = 0, publicSends = 0;
const nonceOf = (raw) => { const b = Buffer.from(raw.slice(4), 'hex'); let i = b[0] - 0xf7 + 1; i += 1; const t = b[i]; if (t < 0x80) return BigInt(t); const n = t - 0x80; return n ? BigInt('0x' + b.subarray(i + 1, i + 1 + n).toString('hex')) : 0n; };   // 02 || rlp([chainId 1, nonce, …])
const mined = async () => BigInt(await rpc('eth_getTransactionCount', [relayAddr, 'latest']));
const take = async (raw) => {   // a private endpoint
  const n = nonceOf(raw);
  if (MODE === 'strict' && n !== await mined()) throw new Error('nonce too high');
  if (!waiting.get(n)?.open) waiting.set(n, { raw, open: false });
};
const h = withStarfishSwaps(makeStarfishMove({
  env: { STARFISH_MOVE_RELAY_KEY: randomBytes(32).toString('hex'), STARFISH_MOVE_DAILY_WEI: String(2n * 10n ** 17n) }, now, pollMs: 4000 / SPEED, log: (m) => { if (process.env.LOG) console.log('  relay:', m); },
  send: take,
  rpc: async (m, p) => {
    reads++;
    if (m === 'eth_maxPriorityFeePerGas') return '0x989680';
    if (m === 'eth_sendRawTransaction') { publicSends++; waiting.set(nonceOf(p[0]), { raw: p[0], open: true }); return '0x'; }   // the public mempool
    return rpc(m, p);
  },
}), { env: { STARFISH_LIVE_ONCHAIN: '0' }, store: memSwapStore(), now, passMs: 0, node: null, log: (m) => { if (process.env.LOG) console.log('  swaps:', m); } });
relayAddr = h.relay;
await rpc('anvil_setBalance', [relayAddr, hx(45n * 10n ** 15n)]);   // what the live one held on the day
async function block() {
  if (process.env.LOG) console.log(`  block ${blocks} at ${at()}: ${await mined()} mined, waiting ${[...waiting.keys()].join()}`);
  for (let n = await mined(); waiting.has(n); n++) {
    const { raw, open } = waiting.get(n);
    const hash = await rpc('eth_sendRawTransaction', [raw]);
    if (!open) {   // a private endpoint leaves out what would revert
      const t = await rpc('eth_getTransactionByHash', [hash]);
      const good = await rpc('eth_estimateGas', [{ from: t.from, to: t.to, data: t.input }, 'latest']).then(() => true, () => false);
      if (!good) { await rpc('anvil_dropTransaction', [hash]); break; }
    }
    waiting.delete(n);
  }
  await rpc('evm_setNextBlockTimestamp', [Math.floor(now() / 1000)]).catch(() => {});
  await rpc('anvil_setNextBlockBaseFeePerGas', [hx(BASE)]);
  await rpc('evm_mine', []); blocks++;
}

const { default: initWasm } = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
await initWasm({ module_or_path: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
globalThis.__tacitV2 = { routeFetch: async (url) => {
  const body = new URL(url).pathname.endsWith('/fee') ? { assets: [1, 2, 3, 4].map((asset) => ({ asset, tip: asset === 1 ? '87209' : '10000000' })) } : {};
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
} };
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const ethCall = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
wm.configureV2Wallet({ chainId: 1, owner: () => '0x' + 'a1'.repeat(20), read: ethCall, readEach: async (to, data) => { const r = await ethCall(to, data); return [r, r]; },
  readAt: (to, data, at = 'latest') => rpc('eth_call', [{ to, data }, at]), getBlock: (at = 'latest') => rpc('eth_getBlockByNumber', [at, false]), getLogs: async () => [] });
const w = wm.default.forRoot(new Uint8Array(randomBytes(32)));
await w.ready;

const ask = async (method, url, body, ip) => {
  const req = Readable.from(body == null ? [] : [Buffer.from(JSON.stringify(body))]); Object.assign(req, { method, url, headers: {}, socket: { remoteAddress: ip } });
  let status = 0, text = ''; await h(req, { writeHead: (s) => { status = s; }, end: (x) => { text = x || ''; } });
  return { status, body: text ? JSON.parse(text) : null };
};
const q = (await ask('GET', '/starfish-move/quote-eth', null, '10.0.0.1')).body;
assert.ok(q.ready);
const HELD = 10n ** 17n, UNIT = 10n ** 10n, tip = BigInt(q.tip), boxes = [];
const tp = Date.now();
for (let i = 0; i < N; i++) {
  const box = String(await w.boxAt(i, 1)).toLowerCase();
  await rpc('anvil_setBalance', [box, hx(HELD)]);
  const p = await w.prepareBox(i, 1, (HELD - tip) / UNIT, { refund: box, tip, tipTo: q.relay, validUntil: Math.floor(now() / 1000) + 3000 });
  boxes.push({ box, data: p.data, ip: `10.1.${i >> 3}.${i}` });
}
console.log(`  ${N} real completions signed in ${((Date.now() - tp) / 1000).toFixed(0)} s; the relay's tip is ${Number(tip) / 1e18} ETH`);

const t0 = now(), at = () => ((now() - t0) / 1000).toFixed(0) + ' s';
reads = 0;
const first = await Promise.all(boxes.slice(0, N - LATE).map((b) => ask('POST', '/starfish-move/complete', { data: b.data }, b.ip)));
const took = first.filter((r) => r.status === 200).length, busy = first.filter((r) => r.status === 429).length;
console.log(`  ${N - LATE} asked at once: ${took} taken, ${busy} told it is busy, answered after ${at()} of its clock`);
assert.deepEqual([took, busy], [Math.min(40, N - LATE), Math.max(0, N - LATE - 40)], JSON.stringify(first.find((r) => ![200, 429].includes(r.status))));
first.forEach((r, i) => { boxes[i].id = r.body?.id; boxes[i].again = r.status === 429 ? now() + 30e3 : 0; });
fastFrom = Date.now();
for (const b of boxes.slice(N - LATE)) b.again = 1;   // (handed in once the swap is out: they go behind it)
let swap = null, passAt = 0;
if (SWAP) {
  const word = (x) => BigInt(x).toString(16).padStart(64, '0'), DAI = SWAP_TOKENS[3], WETH = 'c02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', to = '0x' + randomBytes(20).toString('hex'), refund = '0x' + randomBytes(20).toString('hex');
  const amount = 10n ** 18n, bounty = 5n * 10n ** 15n, path = `${WETH}000bb8${DAI.slice(2)}`;
  const data = `0x${SEL.exactInput}${word(32)}${word(128)}${word(to)}${word(amount - bounty)}${word(10n ** 18n)}${word(43)}${path.padEnd(128, '0')}`;
  const intent = { asset: '0x' + word(1), amount: String(amount), bounty: String(bounty), calls: [{ target: SWAP_ROUTER02, value: String(amount - bounty), token: '0x' + '00'.repeat(20), amount: '0', push: false, data }],
    outTokens: [], minOuts: [], to, refund, deadline: String(Math.floor(now() / 1000) + 7000), nonce: String(BigInt('0x' + randomBytes(12).toString('hex'))), canceller: relayAddr };
  swap = await h.swaps.submit({ intent }, 'c');
  await rpc('anvil_setBalance', [swap.escrow, hx(amount)]);
  await h.swaps.pass();
  assert.equal(swap.state, 'sending', swap.why);
  const sent = h.own.job(swap.sendId);
  console.log(`  a swap of 1 ETH went out behind ${sent.behind} deposits in flight`);
  assert.equal(sent.behind, took);
  if (SWAP === 'bad') await rpc('anvil_setBalance', [swap.escrow, '0x0']);
  Object.assign(swap, { dai: async () => BigInt(await rpc('eth_call', [{ to: DAI, data: '0x70a08231' + word(to) }, 'latest'])), ranAt: async () => BigInt(await rpc('eth_call', [{ to: CALLS, data: `0x${SEL.ran}${word(swap.escrow)}` }, 'latest'])) !== 0n });
}
let ranAt = null;
const bad = MODE === 'queue' && SWAP !== 'bad' ? boxes.find((b, i) => i >= 5 && b.id) : null;
if (bad) await rpc('anvil_setBalance', [bad.box, '0x0']);   // its ETH was taken out by its owner after the completion was sent
const landed = async () => (await rpc('eth_getLogs', [{ address: CHAIN, fromBlock: hx(born), topics: [LANDED] }])).length;
let halfAt = null, count = 0; const want = N - (bad ? 1 : 0);
for (; count < want; count = await landed()) {
  assert.ok(now() - t0 < 25 * 60e3, `${count} of ${want} in Starfish after 25 minutes of the relay's clock`);
  await pause(12_000 / SPEED);
  await block();
  if (swap && now() > passAt) { passAt = now() + 20e3; await h.swaps.pass(); }
  for (const b of boxes) if (b.again && now() > b.again) { const r = await ask('POST', '/starfish-move/complete', { data: b.data }, b.ip); if (r.status === 200) { b.id = r.body.id; b.again = 0; } else { assert.equal(r.status, 429, JSON.stringify(r.body)); b.again = now() + 90e3; } }
  if (swap && ranAt == null && await swap.ranAt()) ranAt = at();
  if (halfAt == null && await landed() >= want / 2) halfAt = at();
}
console.log(`  half in Starfish after ${halfAt}, all ${count} after ${at()} (${blocks} blocks); ${reads} calls to the nodes, ${publicSends} public sends`);
for (let i = 0; i < 40 && h.own.open(); i++) { await pause(300); await block(); }
if (SWAP === 'good') {
  for (let i = 0; i < 200 && !(await swap.ranAt()); i++) { await pause(12_000 / SPEED); await block(); if (now() > passAt) { passAt = now() + 20e3; await h.swaps.pass(); } }
  ranAt ??= at();
  assert.ok(await swap.ranAt() && await swap.dai() > 10n ** 18n, `the swap: ${swap.state} ${swap.why}`);
  ok(`the swap ran after ${ranAt} and paid ${(Number(await swap.dai()) / 1e18).toFixed(2)} DAI, ${swap.sends} tr${swap.sends === 1 ? 'y' : 'ies'} counted`);
} else if (swap) { assert.equal(await swap.ranAt(), false); ok('the swap that could not land held up none of the deposits for good'); }
for (const b of boxes) assert.equal((await ask('GET', `/starfish-move/status/${b.id}`)).body.state, b === bad ? 'dropped' : 'mined', b === bad ? 'the emptied box' : 'a good one');
assert.ok(h.own.ready(), 'the relay goes on taking completions');
for (let i = 0; i < 40 && h.own.open(); i++) { await pause(300); await block(); }
const left = BigInt(await rpc('eth_getBalance', [relayAddr, 'latest']));
assert.ok(left > 45n * 10n ** 15n, `the relay ends with ${left}`);
ok(`${MODE}: every good box of ${N} is a Starfish deposit${bad ? ', though one was emptied in the middle of the queue' : ''}, and the relay is ${(Number(left - 45n * 10n ** 15n) / 1e18).toFixed(5)} ETH up`);
process.exit(0);
