// RECEIVE on the SPX page, with the real wallet (its wasm keys, proofs and signatures) and the DEPLOYED Tide Pool contracts, on a mainnet FORK (a local anvil): an address the page
// shows is paid by plain transfers from someone else (SPX alone, ETH alone, SPX/ETH LP alone, all three), and one sweep makes each a private deposit. The PEPE, TAC and BOLD slots are paid and swept too. Then a payment is taken out
// instead, and a send sized in SPX (tide-lp.js unitsForToken) is held against the deployed zap's own quote.
//   node tests/tide-inbox-fork.mjs          (FORK_URL, FORK_PORT to change the node and the port)
// Needs anvil. Throwaway keys only; nothing touches mainnet. Stops only the anvil it started. The relay is a stand-in at the real relay's address, and no leader runs: a
// deposit is made in the chain's queue, never taken into a block.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';

const PORT = Number(process.env.FORK_PORT || 18973), FORK_URL = process.env.FORK_URL || 'https://ethereum-rpc.publicnode.com';
const LOCAL = `http://127.0.0.1:${PORT}`, DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.split('?')[0].endsWith('.js')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
let fail = 0, id = 1;
const check = (what, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} - ${what}${extra ? ` (${extra})` : ''}`); if (!ok) fail++; };
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const rpc = async (method, params = []) => {
  const j = await (await fetch(LOCAL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) })).json();
  if (j.error) throw Object.assign(new Error(j.error.message), { data: j.error.data });
  return j.result;
};
const read = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const w32 = (a) => BigInt(a).toString(16).padStart(64, '0'), hexv = (v) => '0x' + BigInt(v).toString(16);
const bal = async (t, a) => BigInt(await read(t, '0x70a08231' + w32(a)));
const receipt = async (hash) => { for (let i = 0; i < 200; i++) { const r = await rpc('eth_getTransactionReceipt', [hash]); if (r) return r; await pause(100); } return null; };
const send = async (from, to, data = '0x', value = 0n, gas = 2_500_000) => { const hash = await rpc('eth_sendTransaction', [{ from, to, data, value: hexv(value), gas: hexv(gas) }]); const r = await receipt(hash); if (r?.status !== '0x1') throw new Error(`reverted: ${hash}`); return hash; };

const anvil = spawn('anvil', ['--fork-url', FORK_URL, '--port', String(PORT), '--silent'], { stdio: ['ignore', 'ignore', 'inherit'] });
process.on('exit', () => { try { anvil.kill('SIGTERM'); } catch { /* gone */ } });
for (let i = 0; ; i++) { try { await rpc('eth_blockNumber'); break; } catch { if (i > 60) { console.error('anvil did not start'); process.exit(1); } await pause(500); } }

const PAYER = '0x' + 'c3'.repeat(20), READER = '0x' + 'a1'.repeat(20), ROUTER = '0x7a250d5630b4cf539739df2c5dacb4c659f2488d';
let relayUp = true;
const relayed = [], spends = [], job = {}, TIP = 154070000000000n;   // the live relay's tip on 24 December
const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
globalThis.__tacitTide = {
  chain: { rpc, read },
  nodeFetch: async () => ok({}),
  relayFetch: async (url, init = {}) => {
    if (!relayUp) throw new Error('down');
    const path = new URL(url).pathname;
    if (/\/quote(-[234])?$/.test(path)) return ok({ ready: true, relay: T.TIDE.relayAddress, tip: String(TIP) });
    if (path.endsWith('/complete')) {
      const { data } = JSON.parse(init.body); relayed.push(data);
      const hash = await rpc('eth_sendTransaction', [{ from: T.TIDE.relayAddress, to: T.TIDE.boxes, data, gas: hexv(2_500_000) }]), r = await receipt(hash);
      Object.assign(job, { id: 'ab'.repeat(32), state: r?.status === '0x1' ? 'mined' : 'reverted', txHash: hash, gas: Number(r?.gasUsed) });
    }
    return ok(job);
  },
};
globalThis.__tacitV2 = { routeFetch: async (url, init = {}) => {
  const path = new URL(url).pathname;
  if (path.endsWith('/fee')) return ok({ assets: [1, 2, 3, 4].map((a) => ({ asset: a, depositFee: '0', tip: '0' })) });
  if (path.endsWith('/spend') && init.method === 'POST') { spends.push(1); return ok({ id: 'cd'.repeat(32), status: 'queued' }); }
  if (path.includes('/receipt/')) return ok({ status: 'queued' });
  return { ok: false, status: 404, json: async () => ({}), text: async () => '{}' };
} };
const { default: initWasm } = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
await initWasm({ module_or_path: readFileSync(fileURLToPath(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url))) });
const T = await import('../dapp/spx/tide.js'), L = await import('../dapp/spx/tide-lp.js'), wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const D = T.TIDE, c = { rpc, read };
globalThis.__tacitV2.nodeUrl = D.node;
const head = BigInt(await rpc('eth_blockNumber'));
wm.configureV2Wallet({
  chainId: 1, storeTag: 'tide', assets: T.TIDE_ASSETS, pollMs: 50, contracts: { chain: D.chain, boxes: D.boxes, zap: D.zap, registry: null, tokens: D.tokens, noCaps: true },
  owner: () => READER, read, readEach: async (to, data) => [await read(to, data), await read(to, data)], readAt: (to, data, b = 'latest') => rpc('eth_call', [{ to, data }, b]),
  getBlock: (b = 'latest') => rpc('eth_getBlockByNumber', [b, false]), getLogs: (f) => rpc('eth_getLogs', [{ ...f, fromBlock: hexv(head) }]),
  txStatus: async (h) => { const r = await rpc('eth_getTransactionReceipt', [h]); return r ? (r.status === '0x1' ? 'mined' : 'reverted') : null; },
  sendTx: async ({ to, data, value = 0n }) => rpc('eth_sendTransaction', [{ from: READER, to, data, value: hexv(value), gas: hexv(2_500_000) }]),
});
const w = wm.default.forRoot(new Uint8Array(32).fill(0x5d));
for (const a of [PAYER, READER, D.relayAddress]) { await rpc('anvil_setBalance', [a, hexv(20n * 10n ** 18n)]); await rpc('anvil_impersonateAccount', [a]); }

// the payer buys SPX and makes LP on Uniswap V2
const dl = w32(BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp) + 36000n);
await send(PAYER, ROUTER, '0xb6f9de95' + w32(0) + w32(0x80) + w32(PAYER) + dl + w32(2) + w32(D.weth) + w32(D.spx), 2n * 10n ** 18n);
const got = await bal(D.spx, PAYER);
await send(PAYER, D.spx, '0x095ea7b3' + w32(ROUTER) + 'f'.repeat(64));
await send(PAYER, ROUTER, '0xf305d719' + w32(D.spx) + w32(got / 2n) + w32(0) + w32(0) + w32(PAYER) + dl, 10n ** 18n);
const lpHad = await bal(D.pair, PAYER), pay = (t, to, amt) => send(PAYER, t, '0xa9059cbb' + w32(to) + w32(amt));

const first = await T.readInbox(w, c);
check('a new key has an address and nothing at it', /^0x[0-9a-f]{40}$/.test(first.next.address) && first.next.n === T.INBOX && !first.arrived.length, first.next.address);
const cases = [
  ['SPX alone', async (to) => { await pay(D.spx, to, got / 8n); }],
  ['ETH alone', async (to) => { await send(PAYER, to, '0x', 2n * 10n ** 17n); }],
  ['SPX/ETH LP alone', async (to) => { await pay(D.pair, to, lpHad / 4n); }],
  ['SPX, ETH and LP together', async (to) => { await pay(D.spx, to, got / 16n); await send(PAYER, to, '0x', 10n ** 17n); await pay(D.pair, to, lpHad / 8n); }],
];
const seen = [];
let sweptUnits = 0n;
for (const [name, fund] of cases) {
  const at = (await T.readInbox(w, c)).next;
  seen.push(at.address);
  await fund(at.address);
  const box = await T.readInbox(w, c), b = box.arrived.find((x) => x.address === at.address);
  check(`${name}: it shows as arrived, and a fresh address takes its place`, !!b && !b.small && b.made > 0n && box.next.address !== at.address);
  const chain0 = await bal(D.wrapper, D.chain), relay0 = await bal(D.wrapper, D.relayAddress), n0 = relayed.length;
  let units = 0n;
  try { units = BigInt(await T.completeInto({ host: { address: () => READER }, wallet: w, n: b.n, box: b.address, b, c, confirm: async (x) => { throw new Error(`asked: ${x.kind}`); } })); } catch (e) { console.log('   ', e?.message); }
  sweptUnits = units || sweptUnits;
  const taken = (await bal(D.wrapper, D.chain)) - chain0;
  check(`${name}: one sweep, one transaction, the whole deposit in the pool`, units > 0n && relayed.length === n0 + 1 && job.state === 'mined' && taken === units * T.UNIT, `${units} units, ${job.gas} gas`);
  check(`${name}: the relay got its tip and no more`, (await bal(D.wrapper, D.relayAddress)) - relay0 === TIP);
  const after = await T.boxHolds(b.address, c), rest = await T.boxMakes(after, c).catch(() => after.wrapped + after.lp * D.scale);
  check(`${name}: what stays at the address is under 0.3% of what arrived`, rest * 1000n <= b.made * 3n, `${Number(rest * 1000000n / b.made) / 10000}%`);
}
check('every payment had an address of its own', new Set(seen).size === cases.length);
check('the move from V1 lists none of them as its own', (await T.boxesHeld(w, c)).length === 0);
const again = wm.default.forRoot(new Uint8Array(32).fill(0x5d));
store.clear();
check('the key alone finds the same next address with nothing kept in the browser', (await T.readInbox(again, c)).next.address === (await T.readInbox(w, c)).next.address);

// an old address paid again, taken out instead; and with the relay down, the reader's own wallet sweeps once told so
await pay(D.spx, seen[0], got / 16n);
let b = (await T.readInbox(w, c)).arrived.find((x) => x.address === seen[0]);
const spx0 = await bal(D.spx, READER);
await T.takeOutBox({ wallet: w, b, to: READER, c, pollMs: 50 });
check('an address already used still takes a payment, and it can be taken out whole', (await bal(D.spx, READER)) - spx0 === b.spx && b.spx >= got / 16n);
const dust = (await T.readInbox(w, c)).next; await send(PAYER, dust.address, '0x', 10n ** 9n);
check('a payment under the cost of a sweep is said to be small', (await T.readInbox(w, c)).arrived.find((x) => x.address === dust.address)?.small === true);
relayUp = false;
const own = (await T.readInbox(w, c)).next; await pay(D.spx, own.address, got / 16n);
b = (await T.readInbox(w, c)).arrived.find((x) => x.address === own.address);
const asked = [], c1 = await bal(D.wrapper, D.chain);
let ownUnits = 0n;
try { ownUnits = BigInt(await T.completeInto({ host: { address: () => READER }, wallet: w, n: b.n, box: b.address, b, c, confirm: async (x) => { asked.push(x.kind); return true; } })); } catch (e) { console.log('   ', e?.message); }
for (let i = 0; i < 50 && (await bal(D.wrapper, D.chain)) === c1; i++) await pause(100);
check('with the relay down the reader is asked, then their own wallet sweeps', asked.join() === 'self' && ownUnits > 0n && (await bal(D.wrapper, D.chain)) - c1 === ownUnits * T.UNIT);

// the other slots: PEPE/ETH and TAC/ETH take ETH, their token and their pool's LP; BOLD takes BOLD, and gives back the ETH sent to it by mistake
relayUp = true;
await rpc('anvil_setBalance', [PAYER, hexv(20n * 10n ** 18n)]);
await send(PAYER, ROUTER, '0xb6f9de95' + w32(0) + w32(0x80) + w32(PAYER) + dl + w32(2) + w32(D.weth) + w32(D.slots[2].token), 10n ** 17n);
await send(PAYER, D.slots[4].pool, '0xa6220b66' + w32(0) + w32(10n ** 17n) + w32(0) + w32(PAYER), 10n ** 17n);   // swapExactIn(address,uint256,uint256,address)
for (const slot of [2, 4]) {
  const p = T.boxParts(slot), E = 10n ** 17n;
  check(`${p.lpName}: a unit is the zap's own count of LP`, BigInt(await read(p.zap, '0x33586de9')) === p.per);
  for (const [name, fund] of [
    [`${p.sym} alone`, async (to) => { await pay(p.token, to, await bal(p.token, PAYER)); }],
    ['ETH alone', async (to) => { await send(PAYER, to, '0x', E); }],
  ]) {
    const at = (await T.readInbox(w, c, slot)).next; await fund(at.address);
    const b2 = (await T.readInbox(w, c, slot)).arrived.find((x) => x.address === at.address);
    const c0 = await bal(p.wrapper, D.chain); let u = 0n;
    try { u = BigInt(await T.completeInto({ host: { address: () => READER }, wallet: w, n: b2.n, box: b2.address, b: b2, c, slot, confirm: async (x) => { throw new Error(`asked: ${x.kind}`); } })); } catch (e) { console.log('   ', e?.message); }
    check(`${p.lpName}, ${name}: one sweep puts it in the pool`, u > 0n && (await bal(p.wrapper, D.chain)) - c0 === u * T.UNIT, `${u} units, ${job.gas} gas`);
  }
}
{
  const p = T.boxParts(3), at = (await T.readInbox(w, c, 3)).next;
  // some BOLD from an account that holds plenty of it
  const HOLDER = '0x5721cbbd64fc7ae3ef44a0a3f9a790a9264cf9bf';
  await rpc('anvil_impersonateAccount', [HOLDER]); await rpc('anvil_setBalance', [HOLDER, hexv(10n ** 18n)]); await send(HOLDER, p.wrapper, '0xa9059cbb' + w32(at.address) + w32(50n * 10n ** 18n)); await send(PAYER, at.address, '0x', 10n ** 16n);
  let b3 = (await T.readInbox(w, c, 3)).arrived.find((x) => x.address === at.address);
  const c0 = await bal(p.wrapper, D.chain), r0 = await bal(p.wrapper, READER); let u = 0n;
  try { u = BigInt(await T.completeInto({ host: { address: () => READER }, wallet: w, n: b3.n, box: b3.address, b: b3, c, slot: 3, confirm: async (x) => { throw new Error(`asked: ${x.kind}`); } })); } catch (e) { console.log('   ', e?.message); }
  check('BOLD: one sweep puts it in the pool', u > 0n && (await bal(p.wrapper, D.chain)) - c0 === u * T.UNIT, `${u} units, ${job.gas} gas`);
  b3 = (await T.readInbox(w, c, 3)).arrived.find((x) => x.address === at.address);
  await T.takeOutBox({ wallet: w, b: b3, to: READER, c, pollMs: 50, slot: 3 });
  const end = await T.boxHolds(at.address, c, 3);
  check('BOLD: ETH sent there by mistake is taken out again, with the change', end.eth === 0n && end.wrapped === 0n && (await bal(p.wrapper, READER)) > r0);
}
// a send sized in SPX
const sel = await T.selectors(), slot = L.slotsOf(D)[1], max = sweptUnits;
for (const part of [2n, 10n, 1000n]) {
  const most = (await L.unitsForToken({ c, slot, want: 1n, max, sel })).most, want = most / part, q = await L.unitsForToken({ c, slot, want, max, sel });
  check(`a send of 1/${part} of the balance in SPX meets the figure, within 0.1%`, q.units != null && q.gets >= want && (q.gets - want) * 1000n <= want + 1000n, `${want} asked, ${q.gets} quoted`);
}
const over = await L.unitsForToken({ c, slot, want: 10n ** 20n, max, sel });
check('a send of more SPX than the balance pays is refused with the most it can be', over.units === null && over.most > 0n);
console.log(fail ? `${fail} FAILED` : 'all passed');
process.exit(fail ? 1 : 0);
