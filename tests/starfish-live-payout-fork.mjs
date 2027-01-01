// Which route a private swap to another token goes by, for real on a mainnet fork: the relay's own code (server/starfish-move.mjs, server/starfish-swap.mjs) against the live router, core and
// helper. Routes through real Uniswap pools are handed to it with quotes that are wrong on purpose, the worst pool's the best of them, beside one that cannot run at all. It must see what each
// pays, send the one that pays most, and the receiver must end up with exactly that: a token in, ETH in (the run fee comes back to the relay in the middle of the run) and ETH out. REAL=1
// adds the aggregators and the onchain quoter themselves, TAC among the coins, and prints what each named and what it paid (REAL=only: these alone).
// Needs `anvil` and a mainnet RPC. Nothing is sent anywhere but to the fork.
//   FORK_RPC=https://ethereum-rpc.publicnode.com PORT=18671 node tests/starfish-live-payout-fork.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { makeStarfishMove } from '../server/starfish-move.mjs';
import { makeStarfishSwaps, memSwapStore, parseIntent, liveExecuteData, trialData, trialSays, TRIAL_CODE, LIVE_ROUTE, LIVE_TOKENS, CORE, SEL } from '../server/starfish-swap.mjs';
import { makeLiveRoutes, quoterCall } from '../server/starfish-route.mjs';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

const FORK = process.env.FORK_RPC || 'https://ethereum-rpc.publicnode.com', PORT = Number(process.env.PORT || 18671), RPC = `http://127.0.0.1:${PORT}`;
const anvil = spawn('anvil', ['--fork-url', FORK, '--port', String(PORT), '--silent'], { stdio: 'ignore' });
process.on('exit', () => anvil.kill()); process.on('SIGINT', () => process.exit(1));
const ask = async (url, method, params) => { const r = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (r.error) throw Object.assign(new Error(`${method}: ${r.error.message}`), { revert: r.error.code === 3 }); return r.result; };
const rpc = (method, params = []) => ask(RPC, method, params);
for (let i = 0; i < 240; i++) { try { await rpc('eth_blockNumber'); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const AT = await rpc('eth_blockNumber');   // (the block the fork stands on: the onchain quoter's scan, too heavy for a fork, is asked of a real node there)
const scan = quoterCall((method, [tx, , ...state]) => ask(process.env.SCAN_RPC || 'https://ethereum-rpc.publicnode.com', method, [tx, AT, ...state]));

const ZERO = '0x' + '00'.repeat(20), word = (x) => BigInt(x).toString(16).padStart(64, '0'), pad = (a) => String(a).replace(/^0x/, '').toLowerCase().padStart(64, '0'), hex = (n) => '0x' + BigInt(n).toString(16);
const DAI = LIVE_TOKENS[3], TAC = LIVE_TOKENS[2], WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', ROUTER = '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45', QUOTER = '0x61ffe014ba17989e743c5f6cb21bf9697530b21e';
const E18 = 10n ** 18n, call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const holds = async (token, who) => (token === ZERO ? BigInt(await rpc('eth_getBalance', [who, 'latest'])) : BigInt(await call(token, '0x70a08231' + pad(who))));
const keyed = (who, slot) => '0x' + Buffer.from(keccak_256(Uint8Array.from(Buffer.from(pad(who) + word(slot), 'hex')))).toString('hex');
const fund = async (token, who, amount) => {
  if (token === ZERO) return rpc('anvil_setBalance', [who, hex(amount)]);
  if (token === DAI) return rpc('anvil_setStorageAt', [DAI, keyed(who, 2), '0x' + word(amount)]);
  await rpc('anvil_impersonateAccount', [CORE]); await rpc('anvil_setBalance', [CORE, hex(E18)]);
  await rpc('eth_sendTransaction', [{ from: CORE, to: token, data: '0xa9059cbb' + pad(who) + word(amount) }]);
};

const KEY = randomBytes(32).toString('hex'), env = { STARFISH_MOVE_RELAY_KEY: KEY, STARFISH_MOVE_RPC_URLS: RPC, STARFISH_MOVE_SEND_URLS: RPC, STARFISH_MOVE_SEALED_SEND_URLS: RPC };
const move = makeStarfishMove({ env, pollMs: 300, log: () => {} }), RELAY = move.relay.toLowerCase();
await rpc('anvil_setBalance', [RELAY, hex(5n * E18)]);
assert.equal(await rpc('eth_getCode', [RELAY, 'latest']), '0x');

// a route through one pool, as an aggregator would hand it over: made out to the executor, with the quote it is given here
const single = (i, o, fee, to, amount) => '04e45aaf' + pad(i) + pad(o) + word(fee) + pad(to) + word(amount) + word(0) + word(0);
const swapOf = (q, fee) => {
  if (q.tokenOut !== ZERO) return '0x' + single(q.tokenIn === ZERO ? WETH : q.tokenIn, q.tokenOut, fee, q.taker, q.amountIn);
  const a = single(q.tokenIn, WETH, fee, '0x' + word(2).slice(24), q.amountIn), b = '49404b7c' + word(0) + pad(q.taker), bytes = (h) => word(h.length / 2) + h.padEnd(Math.ceil(h.length / 64) * 64, '0');
  return '0xac9650d8' + word(32) + word(2) + word(64) + word(64 + bytes(a).length / 2) + bytes(a) + bytes(b);
};
const truth = async (q, fee) => { const wrap = (t) => (t === ZERO ? WETH : t); return BigInt((await call(QUOTER, '0xc6a5026a' + pad(wrap(q.tokenIn)) + pad(wrap(q.tokenOut)) + word(q.amountIn) + word(fee) + word(0))).slice(0, 66)); };

let n = 0, told = null;
const ok = (m) => { n++; console.log(`ok - ${m}`); };
async function swap({ name, asset, tokenOut, amount, floorOf, routes, most = true }) {
  const d = makeStarfishSwaps({ own: move.own, relay: RELAY, env, store: memSwapStore(), passMs: 0, log: (m) => console.log(`  relay: ${m}`), routes: async (q) => { told = { q, list: await routes(q) }; return told.list; } });
  const coin = LIVE_TOKENS[asset], to = '0x' + randomBytes(20).toString('hex'), terms = await d.quote(asset, 'any'), bounty = BigInt(terms.bounty), spend = amount - bounty;
  assert.equal(terms.helper, LIVE_ROUTE); assert.equal(terms.ready, true);
  const block = BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
  const intent = { asset: '0x' + word(asset), amount: String(amount), bounty: String(bounty), calls: [{ target: LIVE_ROUTE, value: coin === ZERO ? String(spend) : '0', token: coin, amount: coin === ZERO ? '0' : String(spend), push: false, data: `0x${SEL.liveSwap}${pad(RELAY)}` }],
    outTokens: [tokenOut], minOuts: [String(await floorOf({ tokenIn: coin, tokenOut, amountIn: spend }))], to, refund: to, deadline: String(block + 7000n), nonce: String(BigInt('0x' + randomBytes(8).toString('hex'))), canceller: RELAY };
  const { escrow } = await d.submit({ intent }, 'a');
  await fund(coin, escrow, amount);
  const fee0 = await holds(coin, RELAY); let trials = [];
  // what each route pays, by the relay's own trial, with the state the run will meet
  const own = move.own.rpcSealed, t0 = Date.now(), notes = [], since = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
  move.own.rpcSealed = async (m, p) => own(m, p).then((g) => { notes.push(`run ${BigInt(g)} gas at ${since()}`); return g; }, (e) => { if (p[0].to === RELAY) { trials.push(trialSays(e)); notes.push(`trial ${trialSays(e)} at ${since()}`); } else notes.push(`run refused (${String(e.message).slice(0, 60)}) at ${since()}`); throw e; });
  // (a read the fork's own node dropped is made again on the next pass, as it is live)
  for (let k = 0; k < 6 && d.jobs.get(escrow).state === 'waiting'; k++) { if (k) await new Promise((r) => setTimeout(r, 1500)); trials = []; await d.pass(); }
  move.own.rpcSealed = own;
  const job = d.jobs.get(escrow); assert.equal(job.state, 'sending', `${name}: ${job.why}`);
  for (let i = 0; i < 200 && d.jobs.get(escrow).state !== 'ran'; i++) { await new Promise((r) => setTimeout(r, 300)); await d.pass(); }
  assert.equal(d.jobs.get(escrow).state, 'ran', `${name}: ${JSON.stringify(d.jobs.get(escrow), (k, v) => (k === 'intent' ? undefined : v))} ${JSON.stringify(move.own.job(job.sendId) ?? null, (k, v) => (typeof v === 'bigint' ? String(v) : k === 'data' ? undefined : v))}`);
  const got = await holds(tokenOut, to), fee = (await holds(coin, RELAY)) - fee0;
  if (coin !== ZERO) assert.equal(fee, bounty, `${name}: the run fee is the relay's`);
  const rc = await rpc('eth_getTransactionReceipt', [d.jobs.get(escrow).txHash]); if (coin === ZERO) assert.equal(fee, bounty - BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice), `${name}: the run fee is the relay's`);
  // (a pool that prices by the clock pays a hair differently a block later)
  assert.ok(trials.some((x) => x != null && (most ? x === got : (x > got ? x - got : got - x) * 2000n < got)), `${name}: what arrived (${got}) is what a trial said (${trials})`);
  // (live routes: one may cost more gas than the fee covers, or be in too late to be waited for)
  if (most) assert.equal(got, trials.reduce((a, b) => (b > a ? b : a), 0n), `${name}: and the most any of them said`);
  return { got, trials, gas: Number(rc.gasUsed), notes };
}

// pools named the wrong way round: the worst pays least and says it pays most; and one route that cannot run says more than any
const wrongly = (fees) => async (q) => {
  const real = (await Promise.all(fees.map(async (fee) => ({ fee, out: await truth(q, fee).catch(() => 0n) })))).filter((x) => x.out).sort((a, b) => (a.out < b.out ? -1 : 1)), top = real[real.length - 1].out;
  const say = (k) => (top * BigInt(1020 - k)) / 1000n;
  told = { real };
  return [{ id: 'cannot run', out: say(0), firm: async () => ({ target: USDC, spender: USDC, data: '0xdeadbeef' }) }, ...real.map((x, k) => ({ id: `pool ${x.fee}`, out: say(k + 1), firm: async () => ({ target: ROUTER, spender: ROUTER, data: swapOf(q, x.fee) }) }))];
};
const under = (fees, pct) => async (q) => { const all = (await Promise.all(fees.map((f) => truth(q, f).catch(() => 0n)))).filter(Boolean); return (all.reduce((a, b) => (b < a ? b : a)) * BigInt(pct)) / 100n; };
if (process.env.REAL !== 'only') for (const c of [
  { name: 'DAI to USDC', asset: 3, tokenOut: USDC, amount: 20_000n * E18, fees: [100, 500, 3000] },
  { name: 'ETH to USDC', asset: 1, tokenOut: USDC, amount: 3n * E18, fees: [500, 3000, 10000] },
  { name: 'DAI to ETH', asset: 3, tokenOut: ZERO, amount: 9_000n * E18, fees: [500, 3000, 100] },
]) {
  const r = await swap({ ...c, floorOf: under(c.fees, 97), routes: wrongly(c.fees) }), best = Math.max(...told.list.map((x) => Number(x.out)));
  assert.equal(r.trials.filter((x) => x === 0n).length, 1, `${c.name}: the one that cannot run is seen not to`);
  ok(`${c.name}: ${r.trials.length} routes run, the one that pays most sent; ${r.got} arrived, exactly as its trial said (the best quote, ${best}, could not run) (${r.gas} gas)`);
}
// (a fork names a tip of its own, many times the chain's: what a run costs is read from the chain itself)
if (process.env.REAL) move.own.gas = async () => { const real = process.env.SCAN_RPC || 'https://ethereum-rpc.publicnode.com', [b, t] = await Promise.all([ask(real, 'eth_getBlockByNumber', ['latest', false]), ask(real, 'eth_maxPriorityFeePerGas', [])]), base = BigInt(b.baseFeePerGas), prio = BigInt(t) < 10n ** 7n ? 10n ** 7n : BigInt(t); return { base, prio, least: base * 9n / 8n + prio, most: 2n * base + prio }; };
if (process.env.REAL) for (const [name, asset, tokenOut, amount] of [['DAI to USDC', 3, USDC, 5_000n * E18], ['ETH to PEPE', 1, '0x6982508145454ce325ddbe47a25d4ec3d2311933', E18], ['TAC to USDC', 2, USDC, 3_000n * E18]]) {
  const r = await swap({ name, asset, tokenOut, amount, floorOf: async () => 1n, routes: makeLiveRoutes({ ethCall: scan }), most: false }).catch((e) => ({ why: e.message }));
  if (!r.why) ok(`${name}: by a real route`);
  console.log(`  ${name}, the aggregators: named ${told.list.map((x) => `${x.id} ${x.out}`).join(', ')}; ${r.notes?.join(', ') ?? r.why}; arrived ${r.got}`);
}
console.log(`${n} checks passed`);
process.exit(0);
