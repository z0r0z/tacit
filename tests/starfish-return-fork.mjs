// The relay's send-back on the Starfish chain (server/tide-move.mjs, reclaimStarfish), the real code against the DEPLOYED contracts, on a mainnet FORK from
// a block before six deposits of our own canary were sent back by hand (2026-12-25): all six were pending and stale there. Needs anvil and a node that serves
// that block's state. A throwaway relay key funded on the fork; nothing touches mainnet. Stops only the anvil it started.
//   node tests/starfish-return-fork.mjs          (FORK_URL, LOG_URL, FORK_PORT to change the nodes and the port)
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { makeTideMove, logReader } from '../server/tide-move.mjs';

const PORT = Number(process.env.FORK_PORT || 18976), FORK_URL = process.env.FORK_URL || 'https://rpc.mevblocker.io', LOG_URL = process.env.LOG_URL || 'https://rpc.mevblocker.io', AT = 26708740;
const TIDE_BOXES = '0xb71780e9333b7777b4eba3b0f1ae5af29e58057c', CANARY = '0x719d4368c477b6fd619e89237edaea55f4e799ae', DAI = '0x6b175474e89094c44da98b954eedeac495271d0f';
const SIX = 757_219_171n * 10n ** 10n;   // the six together, 7.57219171 DAI
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const rpc = async (method, params = []) => {
  const r = await (await fetch(`http://127.0.0.1:${PORT}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (r.error) throw Object.assign(new Error(r.error.message), { revert: r.error.code === 3 || /revert/i.test(r.error.message) });
  return r.result;
};
const anvil = spawn('anvil', ['--fork-url', FORK_URL, '--fork-block-number', String(AT), '--port', String(PORT), '--silent'], { stdio: ['ignore', 'ignore', 'inherit'] });
process.on('exit', () => { try { anvil.kill('SIGTERM'); } catch { /* gone */ } });
for (let i = 0; ; i++) { try { await rpc('eth_blockNumber'); break; } catch { if (i > 120) { console.error('anvil did not start'); process.exit(1); } await pause(500); } }

const key = randomBytes(32).toString('hex');
const h = makeTideMove({ env: { TIDE_MOVE_RELAY_KEY: key, TIDE_MOVE_BOXES: TIDE_BOXES, TIDE_MOVE_RECLAIM_MS: '3600000', TIDE_MOVE_FREE_PER_DAY: '0' }, rpc, logs: logReader([LOG_URL]), pollMs: 200, log: (m) => console.log('  ' + m) });
h.stopReclaim();
await rpc('anvil_setBalance', [h.relay, '0x' + (10n ** 18n).toString(16)]);
const dai = async () => BigInt(await rpc('eth_call', [{ to: DAI, data: '0x70a08231' + CANARY.slice(2).padStart(64, '0') }, 'latest']));
const before = await dai(), back = [];
for (let i = 0; i < 30 && back.length < 6; i++) {
  const r = await h.reclaimStarfish();
  if (r.sent) { back.push(r.sent); for (let j = 0; j < 200 && h.own.open(); j++) await pause(200); } else { console.log('  pass:', r.why); await pause(1000); }
}
assert.equal(back.length, 6, 'all six stranded deposits are sent back');
assert.ok(back.every((x) => x.refund === CANARY), 'each to the address it names');
assert.equal(await dai() - before, SIX, 'the canary holds all of it again');
assert.equal((await h.reclaimStarfish()).sent, null, 'and there is nothing left to send back');
console.log('ok - the six stranded Starfish deposits of 2026-12-21 go back to their refund address by the relay alone');
process.exit(0);
