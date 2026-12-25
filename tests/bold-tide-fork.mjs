#!/usr/bin/env node
// The BOLD page's Enter, end to end on a fork of mainnet: the real `enter()` (dapp/bold/bold.js) driving the shared wallet's real `deposit` (asset 3), against the live Tide Pool
// and BOLD contracts' own bytecode. The account is a made-up address given BOLD by a storage write and sent from by impersonation (no key exists); the leader is a stand-in that
// posts nothing anywhere; the deposit's body is a stand-in (the chain checks no proof at deposit time: the block that takes it in does). What is checked:
//   - the approval is exactly the deposit and names the Tide Pool; the deposit goes to the Tide Pool contract; Ethereum takes both
//   - exactly the deposit's BOLD moves from the account to the Tide Pool, and no allowance is left standing
//   - a Permit2 allowance the account holds changes nothing: the deposit still goes to the chain, and nothing is signed
//   - the deposit goes back through the wallet's own reclaim: refused before the chain's 7 days, paid back in full after them
// Needs a fork, which this does not start (no file is written: anvil keeps it in memory):
//   anvil --fork-url https://ethereum-rpc.publicnode.com --chain-id 1 --port 8547 --no-storage-caching
//   FORK_RPC=http://127.0.0.1:8547 node tests/bold-tide-fork.mjs
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

const RPC = process.env.FORK_RPC;
if (!RPC) { console.log('skipped: set FORK_RPC to an anvil fork of mainnet (see the head of this file)'); process.exit(0); }
const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
const tw = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
tw.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const B = await import('../dapp/bold/bold.js');
const { TIDE } = await import('../dapp/spx/tide.js');

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const lc = (x) => String(x).toLowerCase();
const hx = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
let id = 0;
async function rpc(method, params = []) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message || 'rpc error'), { data: j.error.data, revert: /revert/i.test(j.error.message || '') });
  return j.result;
}
const BOLD = B.BOLD, CHAIN = B.CHAIN, PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const ME = '0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a';
ok(Number(await rpc('eth_chainId')) === 1 && lc(await rpc('eth_getCode', [CHAIN, 'latest'])).length > 1000, `a fork of mainnet with the Tide Pool's code (block ${Number(await rpc('eth_blockNumber'))})`);
ok(lc('0x' + (await rpc('eth_call', [{ to: CHAIN, data: '0xbae667bc' + word(3) }, 'latest'])).slice(26)) === BOLD, 'the Tide Pool names BOLD for slot 3 (tokenOf(3))');

// the account: BOLD by a storage write (BoldToken keeps balances at slot 1), ETH for gas, sent from by impersonation
const balSlot = '0x' + hx(keccak_256(Uint8Array.from(Buffer.from(ME.slice(2).padStart(64, '0') + word(1), 'hex'))));
await rpc('anvil_setStorageAt', [BOLD, balSlot, '0x' + word(1_000n * 10n ** 18n)]);
await rpc('anvil_setBalance', [ME, '0x' + (10n ** 19n).toString(16)]);
await rpc('anvil_impersonateAccount', [ME]);
for (const spender of ['0x0000000042f1e6b752c846853c337fa0d767004d', '0x000000000022d473030f116ddee9f6b43ac78ba3']) await rpc('eth_sendTransaction', [{ from: ME, to: '0x6440f144b7e50d6a8439336510312d2f54beb01d', data: '0x095ea7b3' + spender.slice(2).padStart(64, '0') + '0'.repeat(64) }]);   // a fresh start on a reused fork
const read = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const balOf = async (who) => BigInt(await read(BOLD, '0x70a08231' + word(who)));
const allowance = async (spender) => BigInt(await read(BOLD, '0xdd62ed3e' + word(ME) + word(spender)));
ok(await balOf(ME) === 1_000n * 10n ** 18n, 'the made-up account holds 1,000 BOLD on the fork');

const sent = [], signed = [];
const node = async (url, init = {}) => {
  const path = String(url).replace(/^https:\/\/node\.test\/tide/, '');
  const okj = (j) => ({ ok: true, status: 200, json: async () => j });
  const pool = await read(CHAIN, '0xb5217bb4' + word(3));
  if (path === '/fee') return okj({ feeTo: '0x' + '9'.repeat(40), height: 5, estimateSeconds: 300, assets: [{ asset: 3, name: 'BOLD', least: '2000000', leastFee: '2000000', tip: '17235167', fee: '19252420', depositFee: '17252420', floor: '2', pool: String(BigInt('0x' + pool.slice(2, 66))), shares: String(BigInt('0x' + pool.slice(66, 130))), cap: '18446744073709551615' }] });
  if (path === '/state') return okj({ height: 5, deposits: 0, pending: 0, pools: [] });
  if (path === '/spend' && init.method === 'POST') return okj({ id: hx(keccak_256(Uint8Array.from(Buffer.from(String(init.body || '') + Math.random())))), status: 'queued' });   // posted nowhere; each spend its own id
  if (path.startsWith('/receipt/')) return okj({ id: path.slice(9), status: 'queued' });
  return { ok: false, status: 404, json: async () => ({}) };
};
(globalThis.__tacitV2 ||= {}).routeFetch = node;
globalThis.__tacitV2.nodeUrl = 'https://node.test/tide';
const provider = { request: async ({ method, params }) => {
  if (method === 'eth_chainId') return rpc('eth_chainId');
  if (method === 'eth_sendTransaction') { sent.push(params[0]); return rpc('eth_sendTransaction', params); }
  throw new Error('unexpected wallet call ' + method);
} };
const host = { address: () => ME, provider: () => provider };
T.configure({
  keccak: keccak_256, chainId: 1, pollMs: 20, owner: () => ME, read, readEach: async (to, data) => { const x = await read(to, data); return [x, x]; },
  contracts: { chain: CHAIN, boxes: lc(TIDE.boxes), zap: lc(TIDE.zap), registry: lc(TIDE.registry), tokens: TIDE.tokens.map(lc), noCaps: true, deadEnds: [lc(TIDE.zap), PERMIT2, '0x' + '0'.repeat(40)] },
  sendTx: async ({ to, data, value = 0n }) => provider.request({ method: 'eth_sendTransaction', params: [{ from: ME, to, data, value: '0x' + BigInt(value).toString(16) }] }),
  txStatus: async (h) => { const r = await rpc('eth_getTransactionReceipt', [h]); return r ? (r.status === '0x1' ? 'mined' : 'reverted') : null; },
  signTypedData: async (typed) => { signed.push(typed); throw new Error('nothing is signed on this path'); },
});
// a body as the block program makes one: eight field elements, each 32-bit limb under 2^30 (the chain's BODY_TOP_BITS), or the chain refuses it (BadBody)
const fieldBody = () => { const b = Uint8Array.from(keccak_256(Uint8Array.from(Buffer.from(`bold-fork-${Date.now()}-${Math.random()}`)))); for (let i = 0; i < 32; i += 4) b[i] &= 0x3f; return b; };
const wasmWallet = { shortAddress: () => 'beef', counters: () => [0n, 0], deposit: (terms, shares, value) => { const body = fieldBody(); return { depositShares: () => shares, depositAmount: () => value, body: () => body, payload: () => Uint8Array.from({ length: 600 }, (_, i) => (i === 64 ? 1 : 7)) }; } };
const w = { deposit: (a, amt, o) => T.deposit(wasmWallet, Number(a), BigInt(amt), o) };
const c = { read, rpc };
const receipt = (h) => rpc('eth_getTransactionReceipt', [h]);

try {
  // ENTER 25 BOLD, no allowance standing
  const before = { me: await balOf(ME), pool: await balOf(CHAIN) };
  const asked = [];
  const r1 = await B.enter({ w, host, c, units: 25_00000000n, ask: async (t) => { asked.push(t); return true; } });
  const [ap, dep] = sent;
  ok(sent.length === 2 && lc(ap.to) === BOLD && ap.data === '0x095ea7b3' + word(CHAIN) + word(25n * 10n ** 18n), 'the approval sent: exactly 25 BOLD, to the Tide Pool');
  ok(lc(dep.to) === CHAIN && dep.data.startsWith('0xc86a63b1') && BigInt('0x' + dep.data.slice(10 + 128, 10 + 192)) === 25_00000000n, 'the deposit sent: to the Tide Pool contract, deposit(3, …, 25 BOLD, …, refund)');
  const depTx = r1?.txHash || r1?.tx || null;
  const blocks = await rpc('eth_getBlockByNumber', ['latest', true]);
  const depMined = blocks.transactions.find((t) => lc(t.to) === CHAIN && t.input.startsWith('0xc86a63b1'));
  const depRc = depMined ? await receipt(depMined.hash) : null;
  ok(depRc?.status === '0x1' && depRc.logs.some((l) => lc(l.address) === CHAIN), `Ethereum (the fork) takes the deposit: status 1, the Tide Pool logs it (${depMined?.hash?.slice(0, 12) || depTx}…)`);
  const after = { me: await balOf(ME), pool: await balOf(CHAIN) };
  ok(before.me - after.me === 25n * 10n ** 18n && after.pool - before.pool === 25n * 10n ** 18n, 'exactly 25 BOLD moved from the account to the Tide Pool');
  ok(await allowance(CHAIN) === 0n, 'no allowance is left standing');
  ok(signed.length === 0 && asked.length === 1, 'asked once, nothing signed');
  // ENTER 10 BOLD with a Permit2 allowance standing (as a Uniswap user has): still to the chain, nothing signed
  sent.length = 0;
  await rpc('eth_sendTransaction', [{ from: ME, to: BOLD, data: '0x095ea7b3' + word(PERMIT2) + 'f'.repeat(64) }]);
  await B.enter({ w, host, c, units: 10_00000000n, ask: async () => true });
  ok(sent.length === 2 && '0x' + sent[0].data.slice(34, 74) === CHAIN && lc(sent[1].to) === CHAIN && signed.length === 0, 'with a Permit2 allowance standing: the Tide Pool approved, the deposit to the chain, nothing signed');
  ok(await balOf(ME) === after.me - 10n * 10n ** 18n, 'and exactly 10 BOLD more moved');
  // GOING BACK, through the wallet's own reclaim of the first deposit
  const rows = T.pendingRead('beef').filter((x) => x.kind === 'deposit' && x.reclaim);
  ok(rows.length === 2, `the wallet keeps a record of both deposits to take back (${rows.length})`);
  const first = rows.find((x) => BigInt(x.reclaim.amount) === 25_00000000n);
  let early = null; try { await T.reclaim(wasmWallet, first.id); } catch (e) { early = e; }
  ok(!!early && /refuse|not yet|7 days|Nothing was sent/i.test(early.message), `before the chain's 7 days, taking it back is refused before anything is sent (${early?.message?.slice(0, 90)})`);
  await rpc('evm_increaseTime', [7 * 86400 + 3600]); await rpc('evm_mine', []);
  const meBefore = await balOf(ME);
  const back = await T.reclaim(wasmWallet, first.id);
  ok(back.outcome === 'mined' && await balOf(ME) - meBefore === 25n * 10n ** 18n, 'after them, the wallet\'s reclaim pays the 25 BOLD back in full to the account');
} catch (e) {
  fails++; console.log('FAIL   ' + (e?.stack || e));
  // what Ethereum says of the last deposit sent, asked again as a call
  const dep = sent.filter((x) => lc(x.to) === CHAIN).pop();
  if (dep) await rpc('eth_call', [{ from: ME, to: dep.to, data: dep.data }, 'latest']).then((x) => console.log('       replayed: ' + x), (x) => console.log(`       replayed: ${x.message} ${JSON.stringify(x.data)}\n       calldata: ${dep.data}`));
}
console.log(`\n${n} ok, ${fails} failed`);
process.exit(fails ? 1 : 0);
