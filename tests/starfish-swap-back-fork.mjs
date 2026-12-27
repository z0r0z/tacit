// The wallet's own calldata for a private swap, run for real on a mainnet fork: the intent the wallet builds (swapPlan + the router's escrowOf) is funded in its escrow with the coin
// that leaves, `execute` is sent by a keeper, and the bought coin must arrive in the box named, with the keeper's bounty paid and what the swap left of the exit's coin in the refund box,
// for all six pairs of ETH, DAI and wstETH. No exit is proved here and no box is completed: only the swap between them (the completion is contracts/starfish/test/
// TacitV2CallsSwapBackFork.t.sol, against the live boxes). Needs `anvil`, `cast` and a mainnet RPC. PAIRS=3>1,4>1 picks what runs; PORT picks anvil's port.
//   FORK_RPC=https://ethereum-rpc.publicnode.com node tests/starfish-swap-back-fork.mjs
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { register } from 'node:module';
const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const FORK = process.env.FORK_RPC || 'https://ethereum-rpc.publicnode.com', PORT = Number(process.env.PORT || 18653), RPC_URL = `http://127.0.0.1:${PORT}`;
const anvil = spawn('anvil', ['--fork-url', FORK, '--port', String(PORT), '--silent'], { stdio: 'ignore' });
const done = (code) => { anvil.kill(); process.exit(code); };
process.on('SIGINT', () => done(1));
const rpc = async (method, params = []) => { const r = await (await fetch(RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (r.error) throw new Error(`${method}: ${r.error.message}`); return r.result; };
for (let i = 0; i < 60; i++) { try { await rpc('eth_blockNumber'); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const read = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
// (`keccak`, as the page gives it: with it the wallet computes each escrow itself and asks the router only about an intent that is nobody's)
const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
wm.configureV2Wallet({ chainId: 1, exitAndCall: true, keccak: keccak_256, read, readEach: async (to, data) => { const w = await read(to, data); return [w, w]; } });   // the page asks several endpoints and needs two to agree: the fork is both
const T = wm.__test;
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
const ROUTER = '0x000000000001d6c63b3b5a3013ab50215c407afb', CHAIN = '0x000000000000001a8f86d612db457d7c0252a282';
const TOKEN = { 1: null, 3: '0x6B175474E89094C44Da98b954EedeAC495271d0F', 4: '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0' }, SLOT = { 3: '2', 4: '0' }, NAME = { 1: 'ETH', 3: 'DAI', 4: 'wstETH' };
const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', SWAP_ROUTER02 = '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45';
const hex = (n) => '0x' + BigInt(n).toString(16);
const bal = async (asset, who) => (TOKEN[asset] ? BigInt(await read(TOKEN[asset], '0x70a08231' + who.slice(2).toLowerCase().padStart(64, '0'))) : BigInt(await rpc('eth_getBalance', [who, 'latest'])));
const erc = async (token, who) => BigInt(await read(token, '0x70a08231' + who.slice(2).toLowerCase().padStart(64, '0')));
// puts `wei` of the asset at `who`, as an exit would have: a token by its balance slot, ETH by the node
const fund = async (asset, who, wei) => {
  if (!TOKEN[asset]) return rpc('anvil_setBalance', [who, hex(wei)]);
  await rpc('anvil_setStorageAt', [TOKEN[asset], cast('index', 'address', who, SLOT[asset]), '0x' + wei.toString(16).padStart(64, '0')]);
};
const keeper = '0x' + '77'.repeat(20);
await rpc('anvil_setBalance', [keeper, '0x56bc75e2d63100000']);
await rpc('anvil_impersonateAccount', [keeper]);
// what leaves, per pair: about 2,000 dollars' worth, and a bounty of about a dollar
const SIZE = { 1: 10n ** 18n, 3: 2000n * 10n ** 18n, 4: 10n ** 18n }, BOUNTY = { 1: 6n * 10n ** 14n, 3: 10n ** 18n, 4: 5n * 10n ** 14n }, SPARE = 4n * 10n ** 10n;
let failed = 0, nonce = 777n, k = 0;
for (const pair of (process.env.PAIRS || '3>1,4>1,1>3,1>4,3>4,4>3').split(',')) {
  const [from, to] = pair.split('>').map(Number);
  try {
    k++;
    const toBox = '0x' + (0xb0 + k).toString(16).repeat(20), fromBox = '0x' + (0xc0 + k).toString(16).repeat(20);
    const amount = SIZE[from], bounty = BOUNTY[from], dx = amount - bounty;
    const plan = await T.swapPlan(from, to, toBox, dx);
    assert.equal(plan.calls.length, 1, 'one call');
    assert.equal(plan.calls[0].target.toLowerCase(), SWAP_ROUTER02.toLowerCase(), 'to SwapRouter02');
    assert.equal(plan.calls[0].value, from === 1 ? dx : 0n, 'the call carries ETH only when ETH leaves');
    assert.equal(plan.calls[0].amount, from === 1 ? 0n : dx, 'the escrow approves exactly what is swapped');
    assert.ok(plan.swap.floor > 0n && plan.swap.floor < plan.swap.quoted, 'a floor under the quote');
    const now = Number((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
    const intent = { asset: '0x' + from.toString(16).padStart(64, '0'), amount, bounty, calls: plan.calls.map((c) => ({ ...c })), outTokens: plan.outTokens, minOuts: plan.minOuts, to: toBox, refund: fromBox, deadline: BigInt(now + 6 * 3600), nonce: ++nonce, canceller: keeper };
    T.checkIntent(intent, { chain: CHAIN, router: ROUTER, now });
    const escrow = await T.escrowFor(intent);
    // the address the wallet computed is the live router's own for this intent (asked of the fork here; the page never asks)
    assert.equal(escrow, '0x' + (await read(ROUTER, '0xf4c04d8f' + (32).toString(16).padStart(64, '0') + T.encodeIntent(intent))).slice(-40).toLowerCase(), 'the computed escrow is the router\'s');
    // the exit pays a few units more than the intent asks for, as it does when the pool's rate rose a little
    await fund(from, escrow, amount + SPARE);
    assert.equal(await bal(from, escrow), amount + SPARE, 'escrow funded');
    const [gotBefore, backBefore, paidBefore] = await Promise.all([bal(to, toBox), bal(from, fromBox), bal(from, keeper)]);
    const tx = { from: keeper, to: ROUTER, data: T.intentCall('execute', intent), gas: '0xf4240' };
    const gasUsedGuess = BigInt(await rpc('eth_estimateGas', [tx]));
    const hash = await rpc('eth_sendTransaction', [tx]);
    let rc = null;
    for (let i = 0; i < 40 && !rc; i++) { rc = await rpc('eth_getTransactionReceipt', [hash]); if (!rc) await new Promise((r) => setTimeout(r, 250)); }
    assert.ok(rc, `no receipt for ${hash}`);
    assert.equal(rc.status, '0x1', 'execute succeeded');
    const gasCost = from === 1 ? BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice) : 0n;
    const got = (await bal(to, toBox)) - gotBefore, back = (await bal(from, fromBox)) - backBefore, paid = (await bal(from, keeper)) - paidBefore + gasCost;
    assert.ok(got >= plan.swap.floor, `the box holds ${got}, at least the floor ${plan.swap.floor}`);
    assert.equal(got, plan.swap.quoted, 'exactly the quote (nothing else moved the pools)');
    assert.equal(paid, bounty, 'the keeper was paid the bounty');
    assert.equal(back, SPARE, 'what the swap left of the exit is in the refund box');
    assert.equal(await bal(from, escrow), 0n, 'nothing of the exit left in the escrow');
    assert.equal(await bal(to, escrow), 0n, 'nothing of the bought coin left in the escrow');
    assert.equal(await erc(WETH, escrow), 0n, 'no WETH left in the escrow');
    assert.equal(await erc(WETH, SWAP_ROUTER02), 0n, 'no WETH left in SwapRouter02');
    assert.equal(BigInt(await rpc('eth_getBalance', [SWAP_ROUTER02, 'latest'])), 0n, 'no ETH left in SwapRouter02');
    console.log(`ok ${NAME[from]} -> ${NAME[to]}: ${Number(dx) / 1e18} ${NAME[from]} bought ${Number(got) / 1e18} ${NAME[to]} (floor ${Number(plan.swap.floor) / 1e18}); bounty ${Number(bounty) / 1e18} ${NAME[from]}; ${rc.gasUsed ? BigInt(rc.gasUsed) : gasUsedGuess} gas`);
  } catch (e) { failed++; console.error(`FAIL ${pair}: ${e.message}`); }
}
done(failed ? 1 : 0);
