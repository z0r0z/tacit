// Box deposits earn for who bound the box before it was funded, or who paid for the deposit (a claim by transaction, or the explorer's list).
// A transfer pays for a deposit only if it moved the deposit's own asset, no later than the deposit, and (nearly) all of its amount.
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from '../worker-relay/node_modules/better-sqlite3/lib/index.js';
import { privateKeyToAccount } from '../worker-relay/node_modules/viem/_esm/accounts/index.js';
import { createStarfish, loadExcluded, bindMessage, boxProofData } from '../worker-relay/src/lib/points-starfish-service.js';
import { parseParams } from '../worker-relay/src/lib/points-starfish.js';

const p = parseParams('{}');
const TAC = p.tokens[2];
const ETH = 10n ** 18n;
const addr = (n) => '0x' + n.toString(16).padStart(40, '0');
const alice = privateKeyToAccount('0x' + '11'.repeat(32)), mallory = privateKeyToAccount('0x' + '22'.repeat(32));
const A = alice.address.toLowerCase(), M = mallory.address.toLowerCase();
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const hex32 = (n) => '0x' + n.toString(16).padStart(64, '0');
const funded = new Set(), tokenHeld = new Map(), txs = new Map(), codes = new Map(), boxes = new Map();
// a box of ETH with a key of its own, and what a bind sends for it
let keys = 0;
const boxKey = (box) => { const k = privateKeyToAccount(hex32(0x5000 + ++keys)); boxes.set(`1:${k.address.toLowerCase()}`, box); return k; };
const proof = async (key, to, asset = 1) => ({ asset, boxSignature: await key.signTypedData(boxProofData(p.boxes, asset, to)) });
const client = {
  getCode: async ({ address }) => codes.get(address.toLowerCase()) ?? '0x',
  getBalance: async ({ address }) => (funded.has(address.toLowerCase()) ? 1n : 0n),
  getTransaction: async ({ hash }) => { const t = txs.get(hash); if (!t) throw new Error('none'); return t.tx; },
  getTransactionReceipt: async ({ hash }) => { const t = txs.get(hash); if (!t) throw new Error('none'); return t.receipt; },
  readContract: async ({ functionName, args, address }) => (functionName === 'boxOf' ? boxes.get(`${BigInt(args[0])}:${args[1].toLowerCase()}`) ?? addr(0x99) : functionName === 'balanceOf' ? (tokenHeld.get(`${address.toLowerCase()}:${args[0].toLowerCase()}`) ?? 0n) : 10n ** 18n),
  getBlock: async () => ({ timestamp: 1n }),
  getBlockNumber: async () => 100n,
};
const dir = mkdtempSync(join(tmpdir(), 'sfbox-'));
const db = new Database(join(dir, 'x.db'));
const sf = createStarfish({ db, client, params: p, excluded: loadExcluded({ inline: addr(0xee) }) });
// A box deposit at `block`: `amount` is in the event's units (1e10 base units each), so 1e8 units is 1 ETH.
let li = 0;
const deposit = (block, refund, { asset = 1, amount = 100000000n } = {}) => db.prepare(`INSERT INTO sf_deposits VALUES (?, ?, 1, '0xaa', ?, ?, '1', ?, ?, NULL, 'box', '0')`).run(block, ++li, hex32(li), asset, amount.toString(), refund);
const payerOf = (refund) => db.prepare('SELECT payer, why FROM sf_deposits WHERE refund = ?').get(refund);
let h = 0;
const ethTx = (from, to, value, block) => { const hash = hex32(0xc000 + ++h); txs.set(hash, { tx: { from, to, value }, receipt: { status: 'success', blockNumber: BigInt(block), logs: [] } }); return hash; };
const tokTx = (from, to, token, value, block, signer = from) => {
  const hash = hex32(0xd000 + ++h);
  txs.set(hash, { tx: { from: signer, to: token, value: 0n }, receipt: { status: 'success', blockNumber: BigInt(block), logs: [{ address: token, topics: [TRANSFER, pad(from), pad(to)], data: hex32(value) }] } });
  return hash;
};

// ---- bind: before funding, signed by the box's key and by that address
const box = addr(0xb1), other = addr(0xb2);
const k1 = boxKey(box), k2 = boxKey(other);
const link = async (b, key, who, extra = {}) => sf.bind({ box: b, address: who.address, signature: await who.signMessage({ message: bindMessage(b, who.address) }), ...(await proof(key, who.address)), ...extra });
assert.equal((await link(box, k2, mallory)).status, 403, 'another box\'s key is not this box\'s');
assert.equal((await link(box, k1, mallory, await proof(k1, alice.address))).status, 403, 'a box signature names one address');
assert.equal((await sf.bind({ box, address: alice.address, signature: await alice.signMessage({ message: bindMessage(box, alice.address) }) })).status, 400, 'the box signature is needed');
assert.equal((await link(box, k1, alice)).status, 200);
assert.equal((await link(box, k1, alice)).status, 200, 'the same bind again is fine');
const forged = await mallory.signMessage({ message: bindMessage(other, alice.address) });
assert.equal((await link(other, k2, alice, { signature: forged })).status, 400, 'a signature from another address is refused');
assert.equal((await link(box, k1, mallory)).status, 200, 'the box\'s keys may name another address before it is funded');
assert.equal((await link(box, k1, alice)).status, 200);
deposit(5, box);
await sf.resolveBoxes();
assert.deepEqual(payerOf(box), { payer: A, why: 'box-bind' });
assert.equal((await link(box, k1, mallory)).status, 409, 'not once it has deposited');

// a box holding ETH cannot be bound, nor one holding any of the chain's tokens
funded.add(other);
assert.equal((await link(other, k2, mallory)).status, 409, 'ETH held');
for (const [i, token] of Object.values(p.tokens).entries()) {
  const tb = addr(0xb30 + i);
  tokenHeld.set(`${token}:${tb}`, 500n * ETH);
  assert.equal((await link(tb, boxKey(tb), mallory)).status, 409, `a box holding token ${i + 2} cannot be bound`);
}
const fresh = addr(0xb40);
assert.equal((await link(fresh, boxKey(fresh), alice)).status, 200, 'an empty box can be bound');

// ---- claim: Alice funds a box with 1 ETH at block 10, the box deposits it at block 20.
const vBox = addr(0xc1);
deposit(20, vBox);
// a 1 wei send after the deposit, claimed first: refused
assert.equal((await sf.claim({ tx: ethTx(M, vBox, 1n, 21) })).status, 404, 'a send of 1 wei after the deposit does not count');
// 1 wei before the deposit: still not the deposit's amount
assert.equal((await sf.claim({ tx: ethTx(M, vBox, 1n, 12) })).status, 404, '1 wei is not the deposit');
// a worthless token moved to the box
const junk = addr(0xaaaa);
assert.equal((await sf.claim({ tx: tokTx(M, vBox, junk, 10n ** 30n, 15) })).status, 404, 'a token the chain does not take pays for nothing');
// a full send AFTER the deposit landed does not pay for it either
assert.equal((await sf.claim({ tx: ethTx(M, vBox, ETH, 25) })).status, 404, 'a send after the deposit does not count');
// the wrong asset: TAC for an ETH deposit
assert.equal((await sf.claim({ tx: tokTx(M, vBox, TAC, 10n ** 30n, 15) })).status, 404, 'another asset than the deposit pays for nothing');
assert.equal(payerOf(vBox).payer, null);
// Alice's real send, claimed by her later, is credited to her
const r = await sf.claim({ tx: ethTx(A, vBox, ETH, 10) });
assert.equal(r.status, 200);
assert.deepEqual(payerOf(vBox), { payer: A, why: 'box-claim' });
// a small extra send that rode along into the deposit does not stop her: 1 ETH sent, 1 ETH + 0.5% deposited
const dBox = addr(0xc2);
deposit(30, dBox, { amount: 100500000n });
assert.equal((await sf.claim({ tx: ethTx(A, dBox, ETH, 28) })).status, 200, 'a send covering 99% of the deposit counts');
// claims count in the order their funds arrived, not the order they were submitted
const oBox = addr(0xc3);
deposit(40, oBox);
assert.equal((await sf.claim({ tx: ethTx(M, oBox, ETH, 38) })).status, 200);
assert.equal((await sf.claim({ tx: ethTx(A, oBox, ETH, 35) })).status, 200);
await sf.resolveBoxes();
assert.equal(db.prepare('SELECT payer FROM sf_claims WHERE box = ? ORDER BY block LIMIT 1').get(oBox).payer, A);
assert.equal(payerOf(oBox).payer, M, 'a deposit already credited is not moved by a later claim (the review does that)');

// a contract cannot claim, a transaction that funded nothing cannot, and an excluded address earns nothing
const cBox = addr(0xc4);
deposit(50, cBox);
codes.set(addr(0xc0), '0x60');
assert.equal((await sf.claim({ tx: ethTx(addr(0xc0), cBox, ETH, 45) })).status, 403);
assert.equal((await sf.claim({ tx: ethTx(A, addr(0xdd), ETH, 45) })).status, 404);
assert.equal((await sf.claim({ tx: ethTx(addr(0xee), cBox, ETH, 45) })).status, 403);

// an account that delegates by EIP-7702 (its code is the 0xef0100 pointer) is a wallet like any other
const dBox7 = addr(0xc8), w7 = addr(0xc9);
deposit(52, dBox7);
codes.set(w7, '0xef0100' + 'ab'.repeat(20));
assert.equal((await sf.claim({ tx: ethTx(w7, dBox7, ETH, 45) })).status, 200, 'a delegated account can claim');
// a token transfer from the signer to a box counts, when it is the deposit's token and covers it (100 units of TAC = 1e12 base units)
const tokenBox = addr(0xc5);
deposit(60, tokenBox, { asset: 2, amount: 100n });
assert.equal((await sf.claim({ tx: tokTx(A, tokenBox, TAC, 10n ** 12n, 55) })).status, 200);
assert.equal(payerOf(tokenBox).payer, A);
// ... but not a transfer somebody else sent, and not one that is too small
const tokenBox2 = addr(0xc6);
deposit(61, tokenBox2, { asset: 2, amount: 100n });
assert.equal((await sf.claim({ tx: tokTx(addr(0xf0), tokenBox2, TAC, 10n ** 12n, 55, A) })).status, 404, 'a transfer another account sent');
assert.equal((await sf.claim({ tx: tokTx(A, tokenBox2, TAC, 1n, 55) })).status, 404, 'one unit of the token');

// ---- the explorer: a small extra send changes nothing, and a funding in several transfers is added up
const fetchFor = (eth, tok) => async (url) => ({ json: async () => ({ result: url.includes('action=tokentx') ? tok : eth }) });
const e = (hash, from, to, value, blockNumber, extra = {}) => ({ hash, from, to, value: String(value), blockNumber: String(blockNumber), isError: '0', ...extra });
// Alice sent the ETH, Mallory sent small extras (before and after): Alice is credited
const eBox = addr(0xe1);
deposit(70, eBox);
await sf.fromExplorer('KEY', fetchFor([e(hex32(1), A, eBox, ETH, 65), e(hex32(2), M, eBox, 1, 66), e(hex32(3), M, eBox, 1, 80)], []));
await sf.resolveBoxes();
assert.equal(payerOf(eBox).payer, A, 'a small extra send does not stop the owner being credited');
// funded in two halves by one account: added up
const sBox = addr(0xe2);
deposit(71, sBox);
await sf.fromExplorer('KEY', fetchFor([e(hex32(4), A, sBox, ETH / 2n, 60), e(hex32(5), A, sBox, ETH / 2n, 61)], []));
await sf.resolveBoxes();
assert.equal(payerOf(sBox).payer, A, 'a funding in two transfers is credited');
// funded by a contract (not in the list), with a small extra send: the sender of the extra is NOT credited
const cdBox = addr(0xe3);
deposit(72, cdBox);
await sf.fromExplorer('KEY', fetchFor([e(hex32(6), M, cdBox, 1, 71)], []));
await sf.resolveBoxes();
assert.equal(payerOf(cdBox).payer, null, 'a small extra send alone is not the funding');
// two accounts each covering the deposit: left alone
const twoBox = addr(0xe4);
deposit(73, twoBox);
await sf.fromExplorer('KEY', fetchFor([e(hex32(7), A, twoBox, ETH, 60), e(hex32(8), M, twoBox, ETH, 61)], []));
await sf.resolveBoxes();
assert.equal(payerOf(twoBox).payer, null);
// a box funded with a token: ETH extras are not looked at, the deposit's token is. Signed by the sender itself, from an ordinary account.
const tBox = addr(0xe5), rBox = addr(0xe6), xBox = addr(0xe7), wBox = addr(0xe8);
deposit(74, tBox, { asset: 2, amount: 100n }); deposit(75, rBox, { asset: 2, amount: 100n }); deposit(76, xBox, { asset: 2, amount: 100n }); deposit(77, wBox, { asset: 2, amount: 100n });
const router = addr(0xc7);
codes.set(router, '0x60');
const sign = (hash, from) => txs.set(hash, { tx: { from, to: TAC, value: 0n } });
sign(hex32(0x11), A); sign(hex32(0x12), router); sign(hex32(0x13), M); sign(hex32(0x15), A);
const tk = (hash, from, to, value, blockNumber, contractAddress = TAC) => ({ hash, from, to, value: String(value), blockNumber: String(blockNumber), contractAddress });
const tokList = { [tBox]: [tk(hex32(0x11), A, tBox, 10n ** 12n, 70)], [rBox]: [tk(hex32(0x12), router, rBox, 10n ** 12n, 70)], [xBox]: [tk(hex32(0x13), A, xBox, 10n ** 12n, 70)],
  [wBox]: [tk(hex32(0x14), M, wBox, 5n, 70, junk), tk(hex32(0x15), A, wBox, 10n ** 12n, 70)] };
await sf.fromExplorer('KEY', async (url) => ({ json: async () => ({ result: url.includes('action=tokentx') ? (tokList[Object.keys(tokList).find((b) => url.includes(b))] ?? []) : [e(hex32(9), M, Object.keys(tokList).find((b) => url.includes(b)) ?? tBox, 1, 70)] }) }));
await sf.resolveBoxes();
assert.equal(payerOf(tBox).payer, A, 'a token box sent by one signing account is credited');
assert.equal(payerOf(rBox).payer, null, 'a contract transfer is not credited');
assert.equal(payerOf(xBox).payer, null, 'a transfer in a transaction somebody else signed is not credited');
assert.equal(payerOf(wBox).payer, A, 'a worthless token and ETH extras change nothing');

// ---- review: rows made before the rule (a claim row with no block) count for nothing, and a deposit they credited is looked at again
const lBox = addr(0xf1), l2Box = addr(0xf2), l3Box = addr(0xf3);
deposit(90, lBox); deposit(91, l2Box); deposit(92, l3Box);
const small = ethTx(M, lBox, 1n, 95), real = ethTx(A, lBox, ETH, 85), small2 = ethTx(M, l2Box, 1n, 95), real3 = ethTx(A, l3Box, ETH, 85);
const legacy = db.prepare(`INSERT INTO sf_claims (tx_hash, box, payer, source, time, block) VALUES (?, ?, ?, ?, ?, NULL)`);
legacy.run(small, lBox, M, 'claim', 10); legacy.run(real, lBox, A, 'claim', 20);
legacy.run(small2, l2Box, M, 'claim', 10);
legacy.run(real3, l3Box, A, 'claim', 20);
legacy.run(hex32(0x99), l3Box, A, 'explorer', 5);
const cred = db.prepare(`UPDATE sf_deposits SET payer = ?, why = 'box-claim' WHERE refund = ?`);
cred.run(M, lBox); cred.run(M, l2Box); cred.run(A, l3Box);
assert.equal(boxPayerOf(lBox), null, 'an unchecked claim does not count');
function boxPayerOf(b) { return db.prepare('SELECT payer FROM sf_claims WHERE box = ? AND block IS NOT NULL ORDER BY block, time LIMIT 1').get(b)?.payer ?? null; }
let rep = await sf.reviewBoxes();
const verdicts = Object.fromEntries(rep.claims.filter((c) => [small, real, small2, real3, hex32(0x99)].includes(c.tx)).map((c) => [c.tx, c.verdict]));
assert.deepEqual(verdicts, { [small]: 'invalid', [real]: 'ok', [small2]: 'invalid', [real3]: 'ok', [hex32(0x99)]: 'rederive' });
assert.deepEqual(rep.deposits.filter((d) => [lBox, l2Box, l3Box].includes(d.box)).map((d) => [d.box, d.from, d.to]).sort(), [[lBox, M, A], [l2Box, M, null]].sort());
assert.equal(payerOf(lBox).payer, M, 'a report only reports');
rep = await sf.reviewBoxes({ apply: true });
assert.deepEqual(payerOf(lBox), { payer: A, why: 'box-claim' });
assert.deepEqual(payerOf(l2Box), { payer: null, why: 'box' });
assert.deepEqual(payerOf(l3Box), { payer: A, why: 'box-claim' });
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sf_claims WHERE tx_hash IN (?, ?, ?)').get(small, small2, hex32(0x99)).n, 0, 'the claims that did not pay are dropped');
assert.equal((await sf.reviewBoxes()).deposits.length, 0, 'and a second look finds nothing more');
// the binds that have deposited are listed for a person to look at
assert.ok((await sf.reviewBoxes()).binds.some((b) => b.box === box && b.address === A));

// ---- a database from before the rule gets its block column
const old = new Database(':memory:');
old.exec('CREATE TABLE sf_claims (tx_hash TEXT PRIMARY KEY, box TEXT NOT NULL, payer TEXT NOT NULL, source TEXT NOT NULL, time INTEGER NOT NULL)');
createStarfish({ db: old, client, params: p, excluded: loadExcluded({ inline: addr(0xee) }) });
assert.ok(old.prepare('PRAGMA table_info(sf_claims)').all().some((c) => c.name === 'block'));

assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('sf_deposits_refund', 'sf_claims_box') ORDER BY name").all().map((r) => r.name), ['sf_claims_box', 'sf_deposits_refund'], 'the box lookups are indexed');

rmSync(dir, { recursive: true, force: true });
console.log('points-starfish-boxes: ok');
