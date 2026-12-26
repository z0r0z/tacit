// The Tide Pool relay's send-back (server/tide-move.mjs), the real code against the DEPLOYED contracts, on a mainnet FORK from the block just before the
// two deposits the rate had outrun on 2026-12-24 were sent back by hand: both were pending and stale there. Needs anvil and a node that serves that block's
// state; the deposit events are read from the node the relay reads them from. A throwaway relay key funded on the fork; nothing touches mainnet. Stops only the anvil it started.
//   node tests/tide-reclaim-fork.mjs          (FORK_URL, FORK_PORT to change the node and the port)
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { makeTideMove, logReader } from '../server/tide-move.mjs';

const PORT = Number(process.env.FORK_PORT || 18975), FORK_URL = process.env.FORK_URL || 'https://eth.drpc.org', LOG_URL = process.env.LOG_URL || 'https://rpc.mevblocker.io', AT = 26702017;
const BOXES = '0xb71780e9333b7777b4eba3b0f1ae5af29e58057c', ZAP = '0x000000cedfcb50ffff83c49061a90233f0f18128';
const OURS = '0xf26dcf38c5848ce420123af52643a57125240b20';   // the canary's receive address: one of the two
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const rpc = async (method, params = []) => {
  const r = await (await fetch(`http://127.0.0.1:${PORT}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (r.error) throw Object.assign(new Error(r.error.message), { revert: r.error.code === 3 || /revert/i.test(r.error.message) });
  return r.result;
};
const anvil = spawn('anvil', ['--fork-url', FORK_URL, '--fork-block-number', String(AT), '--port', String(PORT), '--silent'], { stdio: ['ignore', 'ignore', 'inherit'] });
process.on('exit', () => { try { anvil.kill('SIGTERM'); } catch { /* gone */ } });
for (let i = 0; ; i++) { try { await rpc('eth_blockNumber'); break; } catch { if (i > 120) { console.error('anvil did not start'); process.exit(1); } await pause(500); } }

const key = randomBytes(32).toString('hex'), lines = [];
const h = makeTideMove({ env: { TIDE_MOVE_RELAY_KEY: key, TIDE_MOVE_BOXES: BOXES, TIDE_MOVE_RECLAIM_MS: '3600000' }, rpc, logs: logReader([LOG_URL]), pollMs: 200, log: (m) => { lines.push(m); console.log('  relay:', m); }, send: (raw) => rpc('eth_sendRawTransaction', [raw]) });
h.stopReclaim();
await rpc('anvil_setBalance', [h.relay, '0x' + (10n ** 18n).toString(16)]);
const wrapper = '0x' + (await rpc('eth_call', [{ to: ZAP, data: '0xe1eb13c1' }, 'latest'])).slice(26);
const held = async (who, at = 'latest') => BigInt(await rpc('eth_call', [{ to: wrapper, data: '0x70a08231' + who.slice(2).padStart(64, '0') }, at]));
const back = [];
for (let i = 0; i < 12 && back.length < 2; i++) {
  const r = await h.reclaim();
  if (r.sent) { back.push(r.sent); for (let j = 0; j < 100 && h.own.open(); j++) await pause(200); } else { console.log('  pass:', r.why); await pause(400); }
}
assert.equal(back.length, 2, 'both stranded deposits are sent back');
assert.ok(back.some((x) => x.refund === OURS), 'ours among them');
for (const x of back) {
  const [before, after] = [await held(x.refund, '0x' + AT.toString(16)), await held(x.refund)];
  console.log(`  ${x.refund.slice(0, 8)}…: ${before} -> ${after} wrapper units`);
  assert.ok(after > before, 'its refund address holds the deposit again');
}
assert.equal((await h.reclaim()).sent, null, 'and there is nothing left to send back');
console.log('ok - both stranded deposits of 2026-12-24 go back to their refund addresses by the relay alone');
process.exit(0);
