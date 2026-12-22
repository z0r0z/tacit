// Box deposits earn for who bound the box before it was funded, or who sent it the funds (a claim by transaction, or the explorer's list).
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from '../worker-relay/node_modules/better-sqlite3/lib/index.js';
import { privateKeyToAccount } from '../worker-relay/node_modules/viem/_esm/accounts/index.js';
import { createStarfish, loadExcluded, bindMessage } from '../worker-relay/src/lib/points-starfish-service.js';
import { parseParams } from '../worker-relay/src/lib/points-starfish.js';

const p = parseParams('{}');
const box = '0x00000000000000000000000000000000000000b1', other = '0x00000000000000000000000000000000000000b2';
const alice = privateKeyToAccount('0x' + '11'.repeat(32)), mallory = privateKeyToAccount('0x' + '22'.repeat(32));
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const funded = new Set(), txs = new Map(), codes = new Map();
const client = {
  getCode: async ({ address }) => codes.get(address.toLowerCase()) ?? '0x',
  getBalance: async ({ address }) => (funded.has(address.toLowerCase()) ? 1n : 0n),
  getTransaction: async ({ hash }) => { const t = txs.get(hash); if (!t) throw new Error('none'); return t.tx; },
  getTransactionReceipt: async ({ hash }) => { const t = txs.get(hash); if (!t) throw new Error('none'); return t.receipt; },
  readContract: async () => 10n ** 18n,
  getBlock: async () => ({ timestamp: 1n }),
  getBlockNumber: async () => 100n,
};
const dir = mkdtempSync(join(tmpdir(), 'sfbox-'));
const db = new Database(join(dir, 'x.db'));
const sf = createStarfish({ db, client, params: p, excluded: loadExcluded({ inline: '0x00000000000000000000000000000000000000ee' }) });
const deposit = (b, refund, logIndex) => db.prepare(`INSERT INTO sf_deposits VALUES (?, ?, 1, '0xaa', ?, 1, '1', '1', ?, NULL, 'box', '0')`).run(b, logIndex, '0x' + String(logIndex).padStart(64, '0'), refund);
const payerOf = (refund) => db.prepare('SELECT payer, why FROM sf_deposits WHERE refund = ?').get(refund);

// a bind before funding counts, signed by that address only
let sig = await alice.signMessage({ message: bindMessage(box, alice.address) });
assert.equal((await sf.bind({ box, address: alice.address, signature: sig })).status, 200);
assert.equal((await sf.bind({ box, address: alice.address, signature: sig })).status, 200, 'the same bind again is fine');
const forged = await mallory.signMessage({ message: bindMessage(box, alice.address) });
assert.equal((await sf.bind({ box: other, address: alice.address, signature: forged })).status, 400, 'a signature from another address is refused');
sig = await mallory.signMessage({ message: bindMessage(box, mallory.address) });
assert.equal((await sf.bind({ box, address: mallory.address, signature: sig })).status, 409, 'a bound box is not bound again');
deposit(5, box, 1);
await sf.resolveBoxes();
assert.deepEqual(payerOf(box), { payer: alice.address.toLowerCase(), why: 'box-bind' });

// a funded box cannot be bound: its address is public
funded.add(other);
sig = await mallory.signMessage({ message: bindMessage(other, mallory.address) });
assert.equal((await sf.bind({ box: other, address: mallory.address, signature: sig })).status, 409);

// a claim by transaction: the sender of a direct send is credited, whoever submits it
deposit(6, other, 2);
txs.set('0x' + 'c1'.repeat(32), { tx: { from: mallory.address, to: other, value: 5n }, receipt: { status: 'success', logs: [] } });
const r = await sf.claim({ tx: '0x' + 'c1'.repeat(32) });
assert.equal(r.status, 200);
assert.deepEqual(payerOf(other), { payer: mallory.address.toLowerCase(), why: 'box-claim' });
// a contract cannot claim, a transaction that funded nothing cannot, and an excluded address earns nothing
codes.set('0x00000000000000000000000000000000000000c0', '0x60');
txs.set('0x' + 'c2'.repeat(32), { tx: { from: '0x00000000000000000000000000000000000000c0', to: other, value: 5n }, receipt: { status: 'success', logs: [] } });
assert.equal((await sf.claim({ tx: '0x' + 'c2'.repeat(32) })).status, 403);
txs.set('0x' + 'c3'.repeat(32), { tx: { from: alice.address, to: '0x00000000000000000000000000000000000000dd', value: 5n }, receipt: { status: 'success', logs: [] } });
assert.equal((await sf.claim({ tx: '0x' + 'c3'.repeat(32) })).status, 404);
txs.set('0x' + 'c4'.repeat(32), { tx: { from: '0x00000000000000000000000000000000000000ee', to: other, value: 5n }, receipt: { status: 'success', logs: [] } });
assert.equal((await sf.claim({ tx: '0x' + 'c4'.repeat(32) })).status, 403);

// a token transfer from the signer to a box counts too
const tokenBox = '0x00000000000000000000000000000000000000b3';
deposit(7, tokenBox, 3);
txs.set('0x' + 'c5'.repeat(32), { tx: { from: alice.address, to: '0x00000000000000000000000000000000000a1313', value: 0n }, receipt: { status: 'success', logs: [{ topics: [TRANSFER, pad(alice.address), pad(tokenBox)] }] } });
assert.equal((await sf.claim({ tx: '0x' + 'c5'.repeat(32) })).status, 200);
assert.equal(payerOf(tokenBox).payer, alice.address.toLowerCase());
// ... but not a transfer somebody else sent
const tokenBox2 = '0x00000000000000000000000000000000000000b4';
deposit(8, tokenBox2, 4);
txs.set('0x' + 'c6'.repeat(32), { tx: { from: alice.address, to: '0x00000000000000000000000000000000000a1313', value: 0n }, receipt: { status: 'success', logs: [{ topics: [TRANSFER, pad('0x00000000000000000000000000000000000000f0'), pad(tokenBox2)] }] } });
assert.equal((await sf.claim({ tx: '0x' + 'c6'.repeat(32) })).status, 404);

// the explorer: one sender of plain ETH is credited, two senders are left alone, a contract's transfer is not in its list
const eBox = '0x00000000000000000000000000000000000000b5', twoBox = '0x00000000000000000000000000000000000000b6';
deposit(9, eBox, 5); deposit(10, twoBox, 6);
const fetchImpl = async (url) => ({ json: async () => ({ result: url.includes(eBox)
  ? [{ hash: '0x' + 'e1'.repeat(32), from: alice.address, to: eBox, value: '5', isError: '0' }]
  : [{ hash: '0x' + 'e2'.repeat(32), from: alice.address, to: twoBox, value: '5', isError: '0' }, { hash: '0x' + 'e3'.repeat(32), from: mallory.address, to: twoBox, value: '5', isError: '0' }] }) });
await sf.fromExplorer('KEY', fetchImpl);
await sf.resolveBoxes();
assert.equal(payerOf(eBox).payer, alice.address.toLowerCase());
assert.equal(payerOf(twoBox).payer, null);

// the explorer, a box funded with a token: one ordinary account that sent the transfers and signed them is credited; a contract's
// transfer, or one in a transaction somebody else signed, is not
const TAC = p.tokens[2], router = '0x00000000000000000000000000000000000000c7';
const tBox = '0x00000000000000000000000000000000000000b7', rBox = '0x00000000000000000000000000000000000000b8', sBox = '0x00000000000000000000000000000000000000b9';
deposit(11, tBox, 7); deposit(12, rBox, 8); deposit(13, sBox, 9);
codes.set(router, '0x60');
txs.set('0x' + 'f1'.repeat(32), { tx: { from: alice.address, to: TAC, value: 0n } });
txs.set('0x' + 'f2'.repeat(32), { tx: { from: alice.address, to: router, value: 0n } });
txs.set('0x' + 'f3'.repeat(32), { tx: { from: mallory.address, to: TAC, value: 0n } });
const tok = { [tBox]: [{ hash: '0x' + 'f1'.repeat(32), from: alice.address, to: tBox, contractAddress: TAC, value: '7' }],
  [rBox]: [{ hash: '0x' + 'f2'.repeat(32), from: router, to: rBox, contractAddress: TAC, value: '7' }],
  [sBox]: [{ hash: '0x' + 'f3'.repeat(32), from: alice.address, to: sBox, contractAddress: TAC, value: '7' }] };
const fetchTok = async (url) => ({ json: async () => {
  const at = Object.keys(tok).find((b) => url.includes(b));
  return { result: url.includes('action=tokentx') && at ? tok[at] : [] };
} });
await sf.fromExplorer('KEY', fetchTok);
await sf.resolveBoxes();
assert.equal(payerOf(tBox).payer, alice.address.toLowerCase(), 'a token box sent by one signing account is credited');
assert.equal(payerOf(rBox).payer, null, 'a contract transfer is not credited');
assert.equal(payerOf(sBox).payer, null, 'a transfer in a transaction somebody else signed is not credited');
rmSync(dir, { recursive: true, force: true });
console.log('points-starfish-boxes: ok');
