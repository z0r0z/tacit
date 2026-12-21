// The wallet's own calldata for "Withdraw as a stablecoin", run for real on a mainnet fork: the intent the wallet builds (stableExitPlan + the router's escrowOf) is funded with DAI
// in its escrow, `execute` is sent, and the coin must arrive at the typed address, for USDC and USDT (Curve, swept) and USDS (Uniswap, paid directly). No exit is proved here: only what
// follows it. Needs `anvil` and a mainnet RPC.
//   FORK_RPC=https://ethereum-rpc.publicnode.com node tests/starfish-stable-out-fork.mjs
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
const FORK = process.env.FORK_RPC || 'https://ethereum-rpc.publicnode.com', PORT = 18546, RPC_URL = `http://127.0.0.1:${PORT}`;
const anvil = spawn('anvil', ['--fork-url', FORK, '--port', String(PORT), '--silent'], { stdio: 'ignore' });
const done = (code) => { anvil.kill(); process.exit(code); };
process.on('SIGINT', () => done(1));
const rpc = async (method, params = []) => { const r = await (await fetch(RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (r.error) throw new Error(`${method}: ${r.error.message}`); return r.result; };
for (let i = 0; i < 60; i++) { try { await rpc('eth_blockNumber'); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const read = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
wm.configureV2Wallet({ chainId: 1, exitAndCall: true, read, readEach: async (to, data) => { const w = await read(to, data); return [w, w]; } });   // the page asks several endpoints and needs two to agree: the fork is both
const T = wm.__test;
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
const DAI = '0x6B175474E89094C44Da98b954EedeAC495271d0F', COIN = { usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', usdt: '0xdAC17F958D2ee523a2206206994597C13D831ec7', usds: '0xdC035D45d973E3EC169d2276DDab16f1e407384F' };
const bal = async (token, who) => BigInt(await read(token, '0x70a08231' + who.slice(2).toLowerCase().padStart(64, '0')));
const keeper = '0x' + '77'.repeat(20);
await rpc('anvil_setBalance', [keeper, '0x56bc75e2d63100000']);
await rpc('anvil_impersonateAccount', [keeper]);
let failed = 0;
for (const key of (process.env.ONLY || 'usdc,usdt,usds').split(',')) {
  try {
    const to = '0x' + (key === 'usdc' ? 'a1' : key === 'usdt' ? 'a2' : 'a3').repeat(20);
    const askedWei = BigInt(process.env.LEG_WEI || String(250n * 10n ** 18n)), plan = await wm.stableExitPlan(key, to, askedWei);
    const now = Number((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
    const intent = { asset: '0x' + '00'.repeat(31) + '03', amount: askedWei, bounty: 0n, calls: plan.calls, outTokens: plan.outTokens, minOuts: plan.minOuts, to, refund: to, deadline: BigInt(now + 6 * 3600), nonce: 12345n, canceller: '0x' + '00'.repeat(20) };
    T.checkIntent(intent, { chain: '0x000000000000001a8f86d612db457d7c0252a282', router: '0x000000000001d6c63b3b5a3013ab50215c407afb', now });
    const escrow = await T.escrowFor(intent);
    // DAI keeps balances in slot 2: put the swap's input plus 2 DAI in the escrow, as an exit paying more than it asked would
    const slot = cast('index', 'address', escrow, '2');
    await rpc('anvil_setStorageAt', [DAI, slot, '0x' + (askedWei + 2n * 10n ** 18n).toString(16).padStart(64, '0')]);
    assert.equal(await bal(DAI, escrow), askedWei + 2n * 10n ** 18n, 'escrow funded');
    const before = await bal(COIN[key], to);
    try { await rpc('eth_call', [{ from: keeper, to: '0x000000000001d6c63b3b5a3013ab50215c407afb', data: T.intentCall('execute', intent), gas: '0x7a120' }, 'latest']); } catch (e) { console.error(`  (dry run of ${key} reverts: ${e.message})`); }
    const hash = await rpc('eth_sendTransaction', [{ from: keeper, to: '0x000000000001d6c63b3b5a3013ab50215c407afb', data: T.intentCall('execute', intent), gas: '0x7a120' }]);
    let rc = null;
    for (let k = 0; k < 40 && !rc; k++) { rc = await rpc('eth_getTransactionReceipt', [hash]); if (!rc) await new Promise((r) => setTimeout(r, 250)); }
    assert.ok(rc, `no receipt for ${hash}`);
    assert.equal(rc.status, '0x1', 'execute succeeded');
    const got = (await bal(COIN[key], to)) - before, leftDai = await bal(DAI, to);
    assert.ok(got >= plan.swap.floor, `${key}: got ${got} >= floor ${plan.swap.floor}`);
    assert.equal(await bal(DAI, escrow), 0n, 'escrow emptied');
    console.log(`ok ${key}: quoted ${plan.swap.quoted}, floor ${plan.swap.floor}, received ${got} at the typed address; DAI refunded ${leftDai} (the 2 DAI left over)`);
    assert.equal(leftDai, 2n * 10n ** 18n, 'the DAI above the swap went to the refund address');
  } catch (e) { failed++; console.error(`FAIL ${key}: ${e.message}`); }
}
done(failed ? 1 : 0);
