// The Starfish wallet's Tide Pool zap-in (`zapDeposit` / `zapInData` in dapp/starfish/wallet/starfish-v2-wallet.js): the calldata of each way in, byte for byte against
// `cast calldata`, and that a deposit with no zap, a pay of nothing or a refund that is a dead end is refused before anything is read, proved or sent.
//   node --test tests/spx-tide-zap-wallet.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
const ME = '0x' + '5a'.repeat(20), ZAP = '0x' + '2a'.repeat(20), PAIR = '0x' + '3b'.repeat(20), CHAIN = '0x' + '4c'.repeat(20);
let sent = 0, reads = 0;
T.configure({
  keccak: keccak_256, chainId: 1, owner: () => ME, noCaps: true,
  contracts: { chain: CHAIN, zaps: { 1: ZAP }, payTokens: { 1: '0x' + '6d'.repeat(20) }, deadEnds: [PAIR, ZAP, '0x' + '0'.repeat(40)] },
  read: async () => { reads++; throw new Error('a refused deposit reads nothing'); }, readEach: async () => { reads++; return []; },
  sendTx: async () => { sent++; return '0x' + '11'.repeat(32); },
});
const spent = { depositShares: () => 1000n, depositAmount: () => 4985n, body: () => Uint8Array.from({ length: 32 }, () => 0x22) };
const AS = '0x' + '00'.repeat(31) + '04';

test('zapInEth calldata is the deposit tuple behind the right selector (cast calldata)', () => {
  assert.equal(T.zapInData(4, spent, ME, { kind: 'eth' }),
    '0x0566cdd3000000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000137922222222222222222222222222222222222222222222222222222222222222220000000000000000000000005a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a');
});
test('zapInToken adds the amount; zapInTokenPermit2 adds the amount, nonce, deadline and the signature as bytes (cast calldata)', () => {
  assert.equal(T.zapInData(4, spent, ME, { kind: 'token', via: 'allowance', amount: 100_050_000_000n }),
    '0x69efe931000000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000137922222222222222222222222222222222222222222222222222222222222222220000000000000000000000005a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a000000000000000000000000000000000000000000000000000000174b71d880');
  assert.equal(T.zapInData(4, spent, ME, { kind: 'token', via: 'permit2', amount: 100_050_000_000n, nonce: 77n, deadline: 1_800_000_000n, signature: '0xaabbcc' }),
    '0x1d22d6c3000000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000003e8000000000000000000000000000000000000000000000000000000000000137922222222222222222222222222222222222222222222222222222222222222220000000000000000000000005a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a000000000000000000000000000000000000000000000000000000174b71d880000000000000000000000000000000000000000000000000000000000000004d000000000000000000000000000000000000000000000000000000006b49d20000000000000000000000000000000000000000000000000000000000000001200000000000000000000000000000000000000000000000000000000000000003aabbcc0000000000000000000000000000000000000000000000000000000000');
});
test('a deposit with no zap for the slot, no pay, no token set or a dead-end account is refused before any read or send', async () => {
  const w = {};
  await assert.rejects(T.zapDeposit(w, 2, 10n, { pay: { kind: 'eth', amount: 1n } }), /no zap here/);
  await assert.rejects(T.zapDeposit(w, 1, 10n, { pay: { kind: 'gold', amount: 1n } }), /ETH or the token/);
  await assert.rejects(T.zapDeposit(w, 1, 10n, { pay: { kind: 'eth', amount: 0n } }), /Enter an amount/);
  await assert.rejects(T.zapDeposit(w, 1, 0n, { pay: { kind: 'eth', amount: 1n } }), /buys too little/);
  await assert.rejects(T.zapDeposit(w, 1, 1n << 64n, { pay: { kind: 'eth', amount: 1n } }), /too large/);
  for (const bad of [PAIR, ZAP, CHAIN, '0x' + '0'.repeat(40)]) {
    T.configure({ owner: () => bad });
    await assert.rejects(T.zapDeposit(w, 1, 10n, { pay: { kind: 'eth', amount: 1n } }), /cannot take the change/, bad);
  }
  assert.equal(reads, 0); assert.equal(sent, 0);
});
test('an exit to a Tide Pool token or any dead end is refused by the wallet, and one to a payout box is not', async () => {
  const tok = '0x' + '77'.repeat(20), box = '0x' + '88'.repeat(20);
  T.configure({ owner: () => ME, contracts: { chain: CHAIN, tokens: [tok], zaps: { 1: ZAP }, deadEnds: [PAIR], noCaps: true } });
  for (const bad of [tok, PAIR, CHAIN]) await assert.rejects(T.assertPayable(bad), /can never be taken out/, bad);
  await T.assertPayable(box);
  assert.equal(reads, 0, 'a Tide Pool chain has none of Starfish\'s TAC, DAI or wstETH getters to read');
});
