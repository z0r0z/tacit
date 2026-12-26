// The SPX page's Tide Pool box steps with the real wallet (dapp/starfish/wallet: its wasm keys, proofs and signatures) against TideBoxes on a
// mainnet FORK (a local anvil forked from our own node): dapp/spx/tide.js completes a box filled with real SPX and ETH into a TidePool
// deposit through a stand-in relay, then takes what the completion left out of the box. What it proves is that what the wallet signs is what
// TideBoxes checks: the EIP-712 domain, the Complete and Reclaim messages with the box's epoch, the box's address and its owner key.
//   TIDE_CONTRACTS=<contracts/starfish of branch tidepool-live> node tests/tide-boxes-wallet-fork.mjs
// Needs: anvil and forge (foundry), network to our node. Throwaway keys only; nothing touches mainnet. Kills only the anvil it started.
// The chain's verifier is a stub that accepts any block and no leader runs: a deposit is made, never landed.
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';

const CONTRACTS = process.env.TIDE_CONTRACTS;
if (!CONTRACTS) { console.error('Set TIDE_CONTRACTS to the contracts/starfish folder of branch tidepool-live.'); process.exit(2); }
const PORT = Number(process.env.FORK_PORT || 18961);
const FORK_URL = process.env.FORK_URL || 'https://node.tacit.finance/eth';
const LOCAL = `http://127.0.0.1:${PORT}`;
const DEPLOYER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';   // anvil's first account
const DEPLOYER = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const READER = '0x' + 'a1'.repeat(20), RELAY = '0x' + 'b2'.repeat(20);
const ROUTER = '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D', SPX = '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c';
const PAIR = '0x52c77b0cb827afbad022e6d6caf2c44452edbc39', WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const DAPP = new URL('../dapp/', import.meta.url).href;

// the dapp's absolute imports ('/x.js?cb=...') load from dapp/
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };

let fail = 0;
const check = (what, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} - ${what}${extra ? ` (${extra})` : ''}`); if (!ok) fail++; };
let id = 1;
const rpc = async (method, params = []) => {
  const j = await (await fetch(LOCAL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) })).json();
  if (j.error) throw Object.assign(new Error(j.error.message), { revert: /revert/i.test(j.error.message || ''), data: j.error.data });
  return j.result;
};
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const addrWord = (a) => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const num = async (to, data) => BigInt(await call(to, data));
const bal = (token, who) => num(token, '0x70a08231' + addrWord(who));
const epochOf = (owner) => num(D.boxes, '0x4397f764' + addrWord(owner) + word(1));   // epoch(address,bytes32)
const receipt = async (hash) => { for (let i = 0; i < 100; i++) { const r = await rpc('eth_getTransactionReceipt', [hash]); if (r) return r; await new Promise((ok) => setTimeout(ok, 100)); } return null; };

const anvil = spawn('anvil', ['--fork-url', FORK_URL, '--port', String(PORT), '--silent', '--no-rate-limit'], { stdio: ['ignore', 'ignore', 'inherit'] });
const finish = (code) => { try { anvil.kill('SIGTERM'); } catch {} process.exit(code); };
process.on('exit', () => { try { anvil.kill('SIGTERM'); } catch {} });
for (let i = 0; ; i++) { try { await rpc('eth_blockNumber'); break; } catch { if (i > 120) { console.error('anvil did not start'); finish(1); } await new Promise((ok) => setTimeout(ok, 500)); } }
const born = BigInt(await rpc('eth_blockNumber'));

// the Tide Pool's SPX slot and its boxes, deployed by the contracts branch's own script
const out = execFileSync('forge', ['script', 'script/TideBoxesFork.s.sol', '--rpc-url', LOCAL, '--broadcast', '--private-key', DEPLOYER_KEY, '--slow'], { cwd: CONTRACTS, encoding: 'utf8', maxBuffer: 1 << 26 });
const at = (k) => (out.match(new RegExp(`${k} (0x[0-9a-fA-F]{40})`)) || [])[1]?.toLowerCase();
const D = { chain: at('CHAIN'), boxes: at('BOXES'), zap: at('ZAP'), wrapper: at('WRAPPER') };
D.tokens = [D.wrapper, at('TOKEN2'), at('TOKEN3'), at('TOKEN4')];
if (!D.chain || !D.boxes || !D.zap || !D.wrapper) { console.error(out.slice(-2000)); finish(1); }
console.log('deployed', JSON.stringify(D));
for (const a of [READER, RELAY]) { await rpc('anvil_setBalance', [a, '0x' + (10n ** 19n).toString(16)]); await rpc('anvil_impersonateAccount', [a]); }

// the relay as tide.js asks it: a quote, then the completion it sends from its own account and is paid its tip by
const TIP = 2n * 10n ** 16n;   // slot-token base units: 2e12 LP base, far over the gas here, a fixed figure for the check
const relayed = [];
const job = {};
globalThis.__tacitTide = {
  deployment: { ...D, born: Number(born), relayAddress: RELAY },
  chain: { rpc, read: call },
  relayFetch: async (url, init = {}) => {
    const path = new URL(url).pathname;
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (path.endsWith('/quote')) return ok({ ready: true, relay: RELAY, tip: String(TIP) });
    if (path.endsWith('/complete')) {
      const { data } = JSON.parse(init.body);
      relayed.push(data);
      const hash = await rpc('eth_sendTransaction', [{ from: RELAY, to: D.boxes, data, gas: '0x' + (2_000_000).toString(16) }]);
      const r = await receipt(hash);
      Object.assign(job, { id: 'ab'.repeat(32), state: r?.status === '0x1' ? 'mined' : 'reverted', txHash: hash });
      return ok(job);
    }
    return ok(job);
  },
};
// the Tide Pool node: GET /fee and receipts, POST /spend taken (no leader runs on a fork; nothing is landed)
const spends = [];
globalThis.__tacitV2 = {
  routeFetch: async (url, init = {}) => {
    const path = new URL(url).pathname;
    const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
    if (path.endsWith('/fee')) return ok({ assets: [1, 2, 3, 4].map((a) => ({ asset: a, depositFee: '0', tip: '0' })) });
    if (path.endsWith('/spend') && init.method === 'POST') { spends.push(JSON.parse(init.body).payload); return ok({ id: 'cd'.repeat(32), status: 'queued' }); }
    if (path.includes('/receipt/')) return ok({ status: 'queued' });
    return { ok: false, status: 404, json: async () => ({}), text: async () => '{}' };
  },
};

// the real wallet and its wasm, set up as tide.js's loadWallet sets it up, reading the fork
const { default: initWasm } = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
await initWasm({ module_or_path: readFileSync(fileURLToPath(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url))) });
const T = await import('../dapp/spx/tide.js');
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
globalThis.__tacitV2.nodeUrl = T.TIDE.node;
wm.configureV2Wallet({
  chainId: 1, storeTag: 'tide', assets: T.TIDE_ASSETS, pollMs: 50,
  contracts: { chain: D.chain, boxes: D.boxes, zap: D.zap, registry: null, tokens: D.tokens, noCaps: true },
  owner: () => READER,
  read: call,
  readEach: async (to, data) => [await call(to, data), await call(to, data)],
  readAt: (to, data, block = 'latest') => rpc('eth_call', [{ to, data }, block]),
  getBlock: (block = 'latest') => rpc('eth_getBlockByNumber', [block, false]),
  getLogs: (filter) => rpc('eth_getLogs', [{ ...filter, fromBlock: '0x' + born.toString(16) }]),
  txStatus: async (hash) => { const r = await rpc('eth_getTransactionReceipt', [hash]); return r ? (r.status === '0x1' ? 'mined' : 'reverted') : null; },
  sendTx: async ({ to, data, value = 0n }) => rpc('eth_sendTransaction', [{ from: READER, to, data, value: '0x' + BigInt(value).toString(16), gas: '0x' + (1_500_000).toString(16) }]),
});
const w = wm.default.forRoot(new Uint8Array(32).fill(0x5d));
const c = { rpc, read: call };

// box 0 of the move, filled as V1's withdrawals fill it: SPX bought on the pair, and ETH
const box = (await w.boxAt(T.MOVE_BASE, 1)).toLowerCase();
check('the wallet derives the box from TideBoxes\' own address and box code', /^0x[0-9a-f]{40}$/.test(box), box);
const deadline = Math.floor(Date.now() / 1000) + 3600;
execFileSync('cast', ['send', '--rpc-url', LOCAL, '--private-key', DEPLOYER_KEY, '--value', '0.5ether', ROUTER, 'swapExactETHForTokensSupportingFeeOnTransferTokens(uint256,address[],address,uint256)', '0', `[${WETH},${SPX}]`, box, String(deadline)], { encoding: 'utf8' });
await rpc('anvil_setBalance', [box, '0x' + (5n * 10n ** 17n).toString(16)]);
const b0 = await T.boxHolds(box, c);
check('the box holds SPX and ETH', b0.spx > 0n && b0.eth === 5n * 10n ** 17n, `${b0.spx} SPX base, ${b0.eth} wei`);

// 1. the completion: tide.js's completeInto with the real wallet, signed by the box's owner key, sent by the relay
const chainWrap0 = await bal(D.wrapper, D.chain);
const said = [];
let units;
try {
  units = await T.completeInto({ host: { address: () => READER }, wallet: w, n: 0, box, b: b0, c, say: (t) => said.push(t), confirm: async (x) => { throw new Error(`asked: ${x.kind}`); } });
} catch (e) { console.log('completeInto threw:', e?.message, said.slice(-3)); }
check('the wallet proved the deposit and handed the node its spend', spends.length === 1, `${spends.length} spends`);
check('TideBoxes took the wallet\'s Complete signature: the completion was mined', job.state === 'mined', job.txHash);
const data = relayed[0] || '';
const owner = '0x' + data.slice(10 + 64 + 24, 10 + 128);
check('the box\'s epoch moved to 1', (await epochOf(owner)) === 1n);
check('the chain holds the deposit in the slot\'s token', (await bal(D.wrapper, D.chain)) - chainWrap0 === BigInt(units || 0) * T.UNIT, `${units} units`);
check('the relay was paid the tip the owner signed', (await bal(D.wrapper, RELAY)) === TIP);
const b1 = await T.boxHolds(box, c);
check('what the completion did not take is back in the box', b1.wrapped + b1.lp + b1.spx + b1.eth > 0n, `wrapped ${b1.wrapped} lp ${b1.lp} spx ${b1.spx} eth ${b1.eth}`);
// the same signed completion cannot be sent again
let again = null;
try { await rpc('eth_call', [{ from: RELAY, to: D.boxes, data }, 'latest']); again = 'went through'; } catch (e) { again = e.message; }
check('the same completion sent again is refused', again !== 'went through', String(again).slice(0, 80));

// 2. what is left: the panel lists the box, and takes it out with the wallet's own Reclaim signatures, one at a time as the epoch moves
const held = await T.boxesHeld(w, c);
check('the panel lists the box with what it still makes', held.length === 1 && held[0].address === box && held[0].made > 0n, held.map((x) => `${x.n}:${x.made}`).join(','));
const before = { wrapped: await bal(D.wrapper, READER), lp: await bal(PAIR, READER), spx: await bal(SPX, READER) };
let hashes = [];
try { hashes = await T.takeOutBox({ wallet: w, b: held[0], to: READER, c, pollMs: 100 }); } catch (e) { console.log('takeOutBox threw:', e?.message); }
const b2 = await T.boxHolds(box, c);
const count = [b1.wrapped, b1.lp, b1.spx, b1.eth].filter((x) => x > 0n).length;
check('one reclaim per thing the box held, each mined', hashes.length === count && (await Promise.all(hashes.map(receipt))).every((r) => r?.status === '0x1'), `${hashes.length} of ${count}`);
check('the box is empty', b2.wrapped === 0n && b2.lp === 0n && b2.spx === 0n && b2.eth === 0n);
check('the reader got it all', (await bal(D.wrapper, READER)) - before.wrapped === b1.wrapped && (await bal(PAIR, READER)) - before.lp === b1.lp && (await bal(SPX, READER)) - before.spx === b1.spx);
check('the epoch counts the completion and every reclaim', (await epochOf(owner)) === 1n + BigInt(count));
check('with nothing left the panel lists no box', (await T.boxesHeld(w, c)).length === 0);

console.log(fail ? `${fail} FAILED` : 'all passed');
finish(fail ? 1 : 0);
