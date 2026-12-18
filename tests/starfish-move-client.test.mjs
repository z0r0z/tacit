// What the page of the V1 move signs and reads (dapp/starfish/wallet/move.js): a relay's tip nobody agreed to, and the roads its reads take.
//   node tests/starfish-move-client.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const calls = { sensitive: null, own: [] };
globalThis.__moveStubs = {
  keccak_256: () => new Uint8Array(32), bytesToHex: () => '', hexToBytes: () => new Uint8Array(),
  apiFetch: () => () => Promise.reject(new Error('unused')),
  walletRpcFetch: (chainId, opts = {}) => { calls.sensitive = opts.sensitive; return 'held'; },
  jsonRpc: (urls, f) => async (method) => { calls.own.push([f, method]); return method === 'eth_getCode' ? '0x' : '0x' + '0'.repeat(64); },
  V2_CONTRACTS: { chain: '0x' + '1a'.repeat(20), boxes: '0x' + '4a'.repeat(20) }, feeShown: () => globalThis.__moveFee ?? 0n, formatValue: String, parseUnits: BigInt, readV2Fee: async () => null,
  rememberBox: () => {},
  tacRoom: async () => ({ room: 10n ** 30n }),
};
const names = Object.keys(globalThis.__moveStubs).join(', ');
const src = readFileSync(new URL('../dapp/starfish/wallet/move.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '');
const M = await import('data:text/javascript;base64,' + Buffer.from(`const { ${names} } = globalThis.__moveStubs;\n` + src).toString('base64'));
let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const E18 = 10n ** 18n, held = 500n * E18, box = { n: 0, address: '0x' + '22'.repeat(20) };
const word = (x) => '0x' + BigInt(x).toString(16).padStart(64, '0');
const env = {
  rpc: async () => '0x',
  read: async (to, data) => word(data.startsWith('0x70a08231') ? held : 0),
};
const relay = (tip) => { globalThis.__tacitV2 = { moveFetch: async () => ({ ok: true, json: async () => ({ ready: true, relay: '0x' + '66'.repeat(20), tip: String(tip) }) }) }; };
const signed = [];
const w = { completeBox: async (...a) => { signed.push(a); return {}; } };

await check('a box with no agreed tip is not signed for until the tip is shown and accepted', async () => {
  relay(held - E18);
  const asked = [];
  await assert.rejects(M.completeMove(env, w, box, { confirm: (t) => { asked.push(t); return false; } }), /stays in your box/);
  assert.equal(asked.length, 1);
  assert.equal(signed.length, 0);
  await assert.rejects(M.completeMove(env, w, box, {}), /stays in your box/);
  assert.equal(signed.length, 0);
  relay(E18);
  await M.completeMove(env, w, box, { confirm: () => true });
  assert.equal(signed.length, 1);
});
await check('a tip within what was agreed is signed without asking, one above it is asked about', async () => {
  relay(E18); signed.length = 0;
  await M.completeMove(env, w, box, { maxTip: 2n * E18, confirm: () => { throw new Error('asked'); } });
  assert.equal(signed.length, 1);
  relay(3n * E18);
  await assert.rejects(M.completeMove(env, w, box, { maxTip: 2n * E18, confirm: () => false }), /stays in your box/);
  assert.equal(signed.length, 1);
});
await check('a fee past the usual share is signed for only once shown or agreed', async () => {
  relay(E18); signed.length = 0;
  globalThis.__moveFee = 5_000_000_000n;
  await assert.rejects(M.completeMove(env, w, box, { maxTip: 2n * E18, confirm: () => false }), /stays in your box/);
  assert.equal(signed.length, 0);
  await M.completeMove(env, w, box, { maxTip: 2n * E18, maxFee: 6_000_000_000n, confirm: () => { throw new Error('asked'); } });
  assert.equal(signed[0][3].maxTip, 6_000_000_000n);
  globalThis.__moveFee = 0n; signed.length = 0;
  await M.completeMove(env, w, box, { maxTip: 2n * E18 });
  assert.equal(signed[0][3].maxTip, undefined);
});
await check('reads that name a box go only by a road with no direct fallback', async () => {
  globalThis.__tacitV2 = undefined;
  const open = { rpc: async () => { throw new Error('open road'); }, read: async () => { throw new Error('open road'); } };
  await M.boxState(open, box.address);
  assert.equal(calls.sensitive?.('anything'), true);
  assert.ok(calls.own.length >= 3 && calls.own.every(([f]) => f === 'held'));
  calls.own.length = 0;
  await M.pendingDeposits(open, [{ ...box, created: true }]).catch((e) => assert.doesNotMatch(String(e), /open road/));
  assert.ok(calls.own.some(([f, m]) => f === 'held' && m === 'eth_getLogs' || m === 'eth_blockNumber'));
});
console.log(`${n} checks passed`);
