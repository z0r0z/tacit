// The Tide Pool relay's fee policy (server/tide-move.mjs), the real code against the DEPLOYED contracts, on a mainnet FORK: tips of all four slots go in,
// and what comes out is SPX and TAC kept, their ETH sides and the PEPE and BOLD proceeds as ETH. Needs anvil. A throwaway relay key funded on the fork;
// nothing touches mainnet. Stops only the anvil it started.
//   node tests/tide-fees-fork.mjs          (FORK_URL, FORK_PORT to change the node and the port)
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { makeTideMove, FEE_SLOTS, BOLD } from '../server/tide-move.mjs';

const PORT = Number(process.env.FORK_PORT || 18976), FORK_URL = process.env.FORK_URL || 'https://ethereum-rpc.publicnode.com';
const BOXES = '0xb71780e9333b7777b4eba3b0f1ae5af29e58057c';
const SPX = '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c', TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
const ZAPS = { SPX: '0x000000cedfcb50ffff83c49061a90233f0f18128', PEPE: '0x00000021bd2c6a18c53d3eeeaded21cecf08cbc1', TAC: '0x00000015260cf6bca2af92b72ea04275a2a1502d' };
const BOLD_HOLDER = '0xefc6516323fbd28e80b85a497b65a86243a54b3e';   // Curve's BOLD/USDC pool, to hand the test account BOLD
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const rpc = async (method, params = []) => {
  const r = await (await fetch(`http://127.0.0.1:${PORT}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (r.error) throw Object.assign(new Error(r.error.message), { revert: r.error.code === 3 || /revert/i.test(r.error.message) });
  return r.result;
};
const anvil = spawn('anvil', ['--fork-url', FORK_URL, '--port', String(PORT), '--silent'], { stdio: ['ignore', 'ignore', 'inherit'] });
process.on('exit', () => { try { anvil.kill('SIGTERM'); } catch { /* gone */ } });
for (let i = 0; ; i++) { try { await rpc('eth_blockNumber'); break; } catch { if (i > 120) { console.error('anvil did not start'); process.exit(1); } await pause(500); } }

const key = randomBytes(32).toString('hex'), lines = [];
const h = makeTideMove({ env: { TIDE_MOVE_RELAY_KEY: key, TIDE_MOVE_BOXES: BOXES, TIDE_MOVE_RECLAIM_MS: '0', TIDE_MOVE_ZAP: ZAPS.PEPE, TIDE_MOVE_SWEEP_MS: '0' }, rpc, pollMs: 200, log: (m) => { lines.push(m); console.log('  relay:', m); } });
const me = h.relay, p = (x) => String(x).replace(/^0x/, '').padStart(64, '0'), n = (v) => p(BigInt(v).toString(16));
const read = async (to, data) => BigInt(await rpc('eth_call', [{ to, data }, 'latest']));
const bal = (token, who = me) => read(token, '0x70a08231' + p(who));
const send = async (from, to, data, value = 0n) => {
  const tx = await rpc('eth_sendTransaction', [{ from, to, data, value: '0x' + value.toString(16), gas: '0x' + (3_000_000).toString(16) }]);
  for (let i = 0; i < 100; i++) { const r = await rpc('eth_getTransactionReceipt', [tx]); if (r) { assert.equal(r.status, '0x1', `${to} ${data.slice(0, 10)}`); return; } await pause(100); }
  throw new Error('no receipt');
};
for (const who of [me, BOLD_HOLDER]) await rpc('anvil_setBalance', [who, '0x' + (10n ** 19n).toString(16)]);
await rpc('anvil_impersonateAccount', [me]);
await rpc('anvil_impersonateAccount', [BOLD_HOLDER]);
// tips worth about 0.05 ETH a slot: LP minted by each slot's own zap with ETH, wrapped as the chain holds it
const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
const sel = (s) => Buffer.from(keccak_256(new TextEncoder().encode(s))).toString('hex').slice(0, 8);
for (const s of FEE_SLOTS) {
  if (s.sym === 'BOLD') { await send(BOLD_HOLDER, BOLD, '0xa9059cbb' + p(me) + n(100n * 10n ** 18n)); continue; }
  await send(me, ZAPS[s.sym], '0x' + sel('mintLp(uint256,address,uint256)') + n(0) + p(me) + n(0), 5n * 10n ** 16n);
  if (s.keep) {
    let lp = await bal(s.lp); if (s.sym === 'TAC') lp -= lp % 10n;
    await send(me, s.lp, '0x095ea7b3' + p(s.wrapper) + n(lp));
    await send(me, s.wrapper, '0x' + sel('wrap(uint256,address)') + n(lp) + p(me));
  }
}
await rpc('anvil_stopImpersonatingAccount', [me]);
const tips = async () => Object.fromEntries(await Promise.all(FEE_SLOTS.map(async (s) => [s.sym, await bal(s.sym === 'BOLD' ? BOLD : s.sym === 'PEPE' ? '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f' : s.wrapper)])));
console.log('  tips in:', await tips());
const before = { eth: BigInt(await rpc('eth_getBalance', [me, 'latest'])), spx: await bal(SPX), tac: await bal(TAC) };

const done = [];
for (let i = 0; i < 16; i++) {
  const r = await h.sweep();
  if (r.job) { done.push(`${r.sym} ${r.step}`); for (let j = 0; j < 150 && h.own.open(); j++) await pause(200); assert.ok(['mined', 'confirmed'].includes(h.own.job(r.job.id).state), `${r.sym} ${r.step}: ${h.own.job(r.job.id).state}`); }
  else if (done.length >= 6) break;
  else console.log('  pass:', String(r.why).slice(0, 160));
}
console.log('  steps:', done.join(', '));
const after = { eth: BigInt(await rpc('eth_getBalance', [me, 'latest'])), spx: await bal(SPX), tac: await bal(TAC) };
console.log('  tips left:', await tips());
console.log(`  SPX kept ${after.spx - before.spx}, TAC kept ${after.tac - before.tac}, ETH gained ${after.eth - before.eth} wei (gas paid out of it)`);
assert.deepEqual([...done].sort(), ['BOLD sell', 'PEPE sell', 'SPX unwrap', 'SPX withdraw', 'TAC unwrap', 'TAC withdraw'], 'one send for each sale, two for each pull');
assert.ok(after.spx > before.spx, 'SPX is kept'); assert.ok(after.tac > before.tac, 'TAC is kept');
assert.ok(after.eth > before.eth + 10n ** 17n, 'the ETH sides and the sales arrive as ETH');
const left = await tips();
assert.ok(left.SPX < 10_000n && left.TAC === 0n && left.PEPE === 0n && left.BOLD === 0n, 'no tips are left behind');
console.log('ok - SPX and TAC are kept, PEPE and BOLD are sold, all against the deployed contracts');
process.exit(0);
