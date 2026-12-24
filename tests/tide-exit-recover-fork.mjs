// Finding an LP exit again from the key alone, in an EMPTY browser, on a mainnet FORK (a local anvil forked from our own node): the dapp's real code
// (dapp/spx/tide-lp.js: planLeave, recoverExits) with the real wallet (dapp/starfish/wallet: its wasm, `exitSalt`, `exitTrim`) against the real LpZap and
// LpExitBoxes on the fork, with reads of OLD blocks (the reference block an exit names is up to about 4.5 days behind its landing).
//   1. a wallet plans two exits (paid as ETH and as LP) at a reference block, as the page does: terms, box address, trimmed payout.
//   2. blocks pass; each exit's block "lands": the chain's own `Published` event (same ABI) and the credit `owed` it leaves are made by a stand-in at one address
//      (the stub verifier cannot land a real block on a fork; this is the one thing not real, see tests/tide-exit-recover-fork/TideExitRecoverFork.s.sol).
//   3. a NEW wallet from the same root, with an empty localStorage and no record of the exits, runs recoverExits and must find both, with the same boxes and terms.
//   4. it must NOT find them with another key, or without the account they paid, and must find a typed account's exit once the account is typed.
//   5. (HISTORIC_PROBE=1) how far back our node and public nodes answer an `eth_call`: recovery needs the zap's price at the reference block, and says so when a node cannot.
//   TIDE_CONTRACTS=<contracts/starfish of branch tidepool-live> node tests/tide-exit-recover-fork.mjs
// Needs: anvil and forge (foundry), network to our node, Node 22 (the vendored wallet loads as ESM). Throwaway keys only; nothing touches mainnet. Kills only the anvil it started.
// Not covered: the wallet finding the block HEIGHTS from its own scanned notes (`heights` is given here: that is the wallet's scan of real landed blocks, tested in
// the wallet's own suites), and a real landed block (the verifier is a stub). Both are said again at the end.
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';

const CONTRACTS = process.env.TIDE_CONTRACTS;
if (!CONTRACTS) { console.error('Set TIDE_CONTRACTS to the contracts/starfish folder of branch tidepool-live.'); process.exit(2); }
const PORT = Number(process.env.FORK_PORT || 18962);
const FORK_URL = process.env.FORK_URL || 'https://node.tacit.finance/eth';
const LOCAL = `http://127.0.0.1:${PORT}`;
const DEPLOYER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';   // anvil's first account
const DEPLOYER = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const ME = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8', OTHER = '0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc';   // anvil's 2nd and 3rd
const PAIR = '0x52c77b0cb827afbad022e6d6caf2c44452edbc39', WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const PEPE_PAIR = '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f', BOLD = '0x6440f144b7e50d6a8439336510312d2f54beb01d';
const DAPP = new URL('../dapp/', import.meta.url).href;
const SCRIPT_SRC = fileURLToPath(new URL('./tide-exit-recover-fork/TideExitRecoverFork.s.sol', import.meta.url));
const SCRIPT_DST = `${CONTRACTS}/script/TideExitRecoverFork.s.sol`;

register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
// an EMPTY browser: a storage with nothing in it, swapped for a new one at step 3
const fresh = () => { const store = new Map(); return { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } }; };
globalThis.localStorage = fresh();

let fail = 0;
const check = (what, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} - ${what}${extra ? ` (${extra})` : ''}`); if (!ok) fail++; };
let id = 1;
const rpcAt = (url) => async (method, params = []) => {
  const j = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) })).json();
  if (j.error) throw Object.assign(new Error(j.error.message), { revert: /revert/i.test(j.error.message || ''), data: j.error.data });
  return j.result;
};
const rpc = rpcAt(LOCAL);
const hexn = (n) => '0x' + BigInt(n).toString(16);
const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const receipt = async (hash) => { for (let i = 0; i < 100; i++) { const r = await rpc('eth_getTransactionReceipt', [hash]); if (r) return r; await new Promise((ok) => setTimeout(ok, 100)); } return null; };
const cast = (...args) => execFileSync('cast', args, { encoding: 'utf8', maxBuffer: 1 << 24 }).trim();

const anvil = spawn('anvil', ['--fork-url', FORK_URL, '--port', String(PORT), '--silent', '--no-rate-limit'], { stdio: ['ignore', 'ignore', 'inherit'] });
const cleanup = () => { try { anvil.kill('SIGTERM'); } catch {} try { if (existsSync(SCRIPT_DST)) rmSync(SCRIPT_DST); } catch {} };
const finish = (code) => { cleanup(); process.exit(code); };
process.on('exit', cleanup);
for (let i = 0; ; i++) { try { await rpc('eth_blockNumber'); break; } catch { if (i > 120) { console.error('anvil did not start'); finish(1); } await new Promise((ok) => setTimeout(ok, 500)); } }
const born = BigInt(await rpc('eth_blockNumber'));

// the Tide Pool's SPX slot: the chain, its LpZap and LpExitBoxes on the fork, with the stand-in that publishes a block's record
copyFileSync(SCRIPT_SRC, SCRIPT_DST);
const out = execFileSync('forge', ['script', 'script/TideExitRecoverFork.s.sol', '--tc', 'TideExitRecoverFork', '--rpc-url', LOCAL, '--broadcast', '--private-key', DEPLOYER_KEY, '--slow'], { cwd: CONTRACTS, encoding: 'utf8', maxBuffer: 1 << 26 });
const at = (k) => (out.match(new RegExp(`${k} (0x[0-9a-fA-F]{40})`)) || [])[1]?.toLowerCase();
const D = { chain: at('CHAIN'), zap: at('ZAP'), wrapper: at('WRAPPER'), exitBoxes: at('EXITBOXES'), emitter: at('EMITTER') };
if (Object.values(D).some((x) => !x)) { console.error(out.slice(-2000)); finish(1); }
console.log('deployed', JSON.stringify(D));
await rpc('anvil_impersonateAccount', [ME]); await rpc('anvil_setBalance', [ME, hexn(10n ** 19n)]);
// the reference block is the head rounded DOWN to a multiple of 8: let the contracts be older than that
await rpc('anvil_mine', [hexn(40), hexn(12)]);

// what the wallet needs of the chain and the node (the wallet reads the pool; no leader runs here, nothing is landed)
globalThis.__tacitV2 = {
  routeFetch: async (url) => {
    const path = new URL(url).pathname;
    const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
    if (path.endsWith('/fee')) return ok({ assets: [1, 2, 3, 4].map((a) => ({ asset: a, depositFee: '0', tip: '0' })) });
    if (path.includes('/receipt/')) return ok({ status: 'queued' });
    return { ok: false, status: 404, json: async () => ({}), text: async () => '{}' };
  },
};
const { default: initWasm } = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
await initWasm({ module_or_path: readFileSync(fileURLToPath(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url))) });
const T = await import('../dapp/spx/tide.js');
const L = await import('../dapp/spx/tide-lp.js');
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const deps = await import('../dapp/vendor/tacit-deps.min.js');
const sel = L.selectorsWith(deps.keccak_256);
globalThis.__tacitV2.nodeUrl = T.TIDE.node;
const token4 = '0x' + BigInt(await call(D.chain, '0x' + Buffer.from(deps.keccak_256(new TextEncoder().encode('tokenOf(bytes32)'))).toString('hex').slice(0, 8) + (4).toString(16).padStart(64, '0'))).toString(16).padStart(40, '0');
wm.configureV2Wallet({
  chainId: 1, storeTag: 'tide', assets: T.TIDE_ASSETS, pollMs: 50,
  contracts: { chain: D.chain, boxes: D.exitBoxes, zap: D.zap, registry: null, tokens: [D.wrapper, PEPE_PAIR, BOLD, token4], noCaps: true },
  owner: () => ME,
  read: call,
  readEach: async (to, data) => [await call(to, data), await call(to, data)],
  readAt: (to, data, block = 'latest') => rpc('eth_call', [{ to, data }, block]),
  getBlock: (block = 'latest') => rpc('eth_getBlockByNumber', [block, false]),
  getLogs: (filter) => rpc('eth_getLogs', [{ ...filter, fromBlock: hexn(born) }]),
  txStatus: async (hash) => { const r = await rpc('eth_getTransactionReceipt', [hash]); return r ? (r.status === '0x1' ? 'mined' : 'reverted') : null; },
  sendTx: async ({ to, data, value = 0n }) => rpc('eth_sendTransaction', [{ from: ME, to, data, value: hexn(value), gas: hexn(1_500_000) }]),
});

// the recovery's view of the deployment: its chain address is the stand-in (the log and `owed` are read from it), the wallet's own chain is the real TidePool
const dep = { chain: D.emitter, born: Number(born), weth: WETH, slots: { 1: { zap: D.zap, wrapper: D.wrapper, exitBoxes: D.exitBoxes, pair: PAIR, advertised: true } } };
const slots = L.slotsOf(dep), slot = slots[1];
const c = { rpc, read: call };
const ROOT = new Uint8Array(32).fill(0x5d), OTHER_ROOT = new Uint8Array(32).fill(0x6e);
const w1 = wm.default.forRoot(ROOT);

// 1. the plans, at a reference block that will be OLD by the time the exits land
const plans = [];
for (const [kind, units, k] of [['eth', 5_000_000n, 0], ['lp', 3_000_000n, 1]]) {
  try {
    const plan = await L.planLeave({ c, dep, slot, units, kind, recipient: ME, settler: ME, trim: (u, mod, r) => w1.exitTrim(1, u, mod, r), saltOf: (i) => w1.exitSalt(i), k, keccak: deps.keccak_256, sel });
    plans.push(plan);
    check(`planned a ${kind} exit at reference block ${plan.ref}: the box is the zap's own answer and the payout carries the reference block`, /^0x[0-9a-f]{40}$/.test(plan.box) && plan.paid > 0n && L.refResidue(plan.ref) === plan.paid % L.REF_MOD, `box ${plan.box.slice(0, 10)}…, paid ${plan.paid}, k ${plan.k}`);
  } catch (e) { check(`planned a ${kind} exit`, false, String(e?.message || e).slice(0, 200)); }
}
if (plans.length !== 2) { console.log('cannot go on without both plans'); finish(1); }
check('the two exits have two boxes', plans[0].box !== plans[1].box);

// 2. time passes (about 2 days of blocks, so the reference block is well behind), then each exit's block lands
await rpc('anvil_mine', [hexn(14_000), hexn(12)]);
const heights = [];
for (const [i, p] of plans.entries()) {
  const height = 1000 + i;
  const hash = cast('send', '--rpc-url', LOCAL, '--unlocked', '--from', ME, D.emitter, 'emitExit(uint256,uint256,uint256,address)', String(height), '1', String(p.paid), p.box, '--json');
  const r = await receipt(JSON.parse(hash).transactionHash);
  check(`exit ${i} landed in block ${BigInt(r?.blockNumber || 0)}, ${BigInt(r?.blockNumber || 0) - p.ref} blocks after its reference block`, r?.status === '0x1' && BigInt(r.blockNumber) - p.ref < L.REF_STEP * L.REF_MOD);
  heights.push(height);
}

// 3. a NEW wallet from the same root, an empty browser: nothing kept, no record of either exit
globalThis.localStorage = fresh();
check('the new browser holds no exit records', L.readExits('00'.repeat(16)).length === 0);
const w2 = wm.default.forRoot(ROOT);
const recover = (wallet, accounts, known = []) => L.recoverExits({ c, dep, slots, saltOf: (i) => wallet.exitSalt(i), accounts, heights, keccak: deps.keccak_256, sel, known });
let r1;
try { r1 = await recover(w2, [ME]); } catch (e) { console.log('recoverExits threw:', e?.message); r1 = { found: [], unmatched: [], unread: [], paid: 0 }; }
check('both exits are found from the key and Ethereum alone', r1.found.length === 2, `${r1.found.length} found, ${r1.unmatched.length} unmatched, ${r1.unread.length} unread`);
for (const p of plans) {
  const hit = r1.found.find((x) => x.box === p.box);
  check(`the ${p.kind === 'eth' ? 'ETH' : 'LP'} exit comes back with its box, its salt index ${p.k}, its reference block and its terms`,
    !!hit && hit.k === p.k && hit.ref === String(p.ref) && JSON.stringify(hit.terms) === JSON.stringify({ kind: p.terms.kind, recipient: p.terms.recipient, minOut: String(p.terms.minOut), deadline: String(p.terms.deadline), salt: p.terms.salt, tip: String(p.terms.tip), settler: p.terms.settler }),
    hit ? `k ${hit.k}, ref ${hit.ref}` : 'not found');
}
const known = await recover(w2, [ME], [plans[0].box, { box: plans[1].box, k: 1 }]);
check('boxes this browser already has records of are left out', known.found.length === 0);

// 4. what must not be found
const other = await recover(wm.default.forRoot(OTHER_ROOT), [ME]);
check('another key finds neither', other.found.length === 0 && other.unmatched.length === 2, `${other.found.length} found, ${other.unmatched.length} unmatched`);
const noAccount = await recover(w2, [OTHER]);
check('without the account the exits paid, neither is found', noAccount.found.length === 0 && noAccount.unmatched.length === 2, `${noAccount.found.length} found`);
const typed = await recover(w2, [OTHER, ME]);
check('with the paid account typed beside another one, both are found', typed.found.length === 2);

// 5. how old a block our node and public nodes still answer: recovery needs the zap's price at the reference block (up to REF_STEP * REF_MOD = 32,744 blocks back)
if (process.env.HISTORIC_PROBE) {
  const back = L.REF_STEP * L.REF_MOD;
  const hosts = (process.env.PROBE_RPCS || `${FORK_URL},https://ethereum-rpc.publicnode.com`).split(',').map((x) => x.trim()).filter(Boolean);
  for (const url of hosts) {
    try {
      const r = rpcAt(url), head = BigInt(await r('eth_blockNumber'));
      for (const d of [back / 4n, back / 2n, back - 8n]) {
        const blk = head - d;
        const ans = await r('eth_call', [{ to: PAIR, data: '0x' + sel.getReserves }, hexn(blk)]).then((x) => (BigInt(x) > 0n ? 'answers' : 'empty'), (e) => `refuses: ${String(e.message).slice(0, 60)}`);
        console.log(`probe ${new URL(url).host}: eth_call at head-${d} (${(Number(d) * 12 / 86400).toFixed(1)} days) ${ans}`);
      }
    } catch (e) { console.log(`probe ${url}: ${String(e.message).slice(0, 80)}`); }
  }
}

console.log('not covered: heights from the wallet\'s own scan of real landed blocks, and a real landed block (the verifier is a stub, a stand-in publishes the record)');
console.log(fail ? `${fail} FAILED` : 'all passed');
finish(fail ? 1 : 0);
