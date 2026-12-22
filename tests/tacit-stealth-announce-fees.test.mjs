// Stealth exits: the leader's announcement book survives a restart (an exit paid after one is still announced first), a full book refuses new
// entries instead of dropping waiting ones, and a spend that carries an announcement pays the quote's announceFee on top of the fee.
import { test } from 'node:test';
import assert from 'node:assert';
import { makeAnnounceBook, withAnnounce } from '../tacit-leader/announce.mjs';
import { feeTerms, announceFeeOf, feeOf, makeFeeDesk } from '../tacit-leader/fees.mjs';
import { assetField } from '../dapp/tacit-chain-wallet.js';

const A = { ephemeralPublicKey: '0x02' + '11'.repeat(32), viewTag: '0xab' };
const TO = '0x' + '12'.repeat(20), TO2 = '0x' + '34'.repeat(20);
const memStore = () => { let t = null; return { read: () => t, write: (x) => { t = x; }, get text() { return t; } }; };

test('the book is kept across a restart, and the payout after it is announced first', async () => {
  const store = memStore();
  makeAnnounceBook({ store }).take([{ exitTo: TO, announce: A }]);
  const book = makeAnnounceBook({ store });            // the leader restarted
  assert.strictEqual(book.size(), 1);
  const calls = [];
  const pay = withAnnounce({ book, owed: async () => 5n, announce: async () => { calls.push('announce'); return '0xa'; }, pay: async () => { calls.push('pay'); return '0xp'; } });
  await pay(TO);
  assert.deepStrictEqual(calls, ['announce', 'pay']);
  assert.strictEqual(makeAnnounceBook({ store }).size(), 0, 'paid and announced: gone from the kept book too');
});

test('announced but not yet paid: a restart does not announce again', async () => {
  const store = memStore();
  const book = makeAnnounceBook({ store });
  book.take([{ exitTo: TO, announce: A }]);
  const calls = [];
  const failPay = withAnnounce({ book, owed: async () => 5n, announce: async () => { calls.push('announce'); return '0xa'; }, pay: async () => { throw new Error('rpc'); } });
  await assert.rejects(failPay(TO));
  const again = makeAnnounceBook({ store });
  await withAnnounce({ book: again, owed: async () => 5n, announce: async () => { calls.push('announce'); return '0xa'; }, pay: async () => { calls.push('pay'); } })(TO);
  assert.deepStrictEqual(calls, ['announce', 'pay']);
});

test('a full book refuses a new announcement and keeps the waiting ones; a bad kept file is ignored', () => {
  const logs = [];
  const book = makeAnnounceBook({ max: 1, log: (x) => logs.push(x) });
  book.take([{ exitTo: TO, announce: A }, { exitTo: TO2, announce: A }]);
  assert.ok(book.get(TO) && !book.get(TO2));
  assert.ok(logs.some((l) => l.announceBookFull));
  const bad = makeAnnounceBook({ store: { read: () => '{not json', write: () => {} }, log: (x) => logs.push(x) });
  assert.strictEqual(bad.size(), 0);
});

test('a spend with an announcement pays the announce fee on top', () => {
  const terms = feeTerms({});
  const price = [10n ** 8n, 10n ** 15n];
  assert.ok(announceFeeOf(terms, 10n ** 9n, price) > 0n);
  const desk = makeFeeDesk({ seed: '07'.repeat(32), chain: '0x' + '0c'.repeat(32), asset: assetField(new Uint8Array(32).fill(1)), terms });
  const q = desk.quote({ now: 1000, baseFee: 10n ** 9n, price });
  const fee = BigInt(q.fee), extra = BigInt(q.announceFee);
  assert.strictEqual(fee, feeOf(terms, 10n ** 9n, price));
  assert.ok(extra > 0n);
  assert.strictEqual(desk.judge(fee, 1000).ok, true);
  assert.strictEqual(desk.judge(fee, 1000, { announce: true }).ok, false);
  assert.strictEqual(desk.judge(fee + extra, 1000, { announce: true }).ok, true);
});

test('a scheme 3 announcement pays the larger announcePqFee', () => {
  const terms = feeTerms({});
  const price = [10n ** 8n, 10n ** 15n];
  const desk = makeFeeDesk({ seed: '07'.repeat(32), chain: '0x' + '0c'.repeat(32), asset: assetField(new Uint8Array(32).fill(1)), terms });
  const q = desk.quote({ now: 1000, baseFee: 10n ** 9n, price });
  const fee = BigInt(q.fee), one = BigInt(q.announceFee), three = BigInt(q.announcePqFee);
  assert.ok(three > one);
  assert.strictEqual(desk.judge(fee + one, 1000, { announce: 3 }).ok, false);
  assert.strictEqual(desk.judge(fee + three, 1000, { announce: 3 }).ok, true);
});

test('a kept scheme 3 announcement keeps its scheme across a restart (with the pq flag)', () => {
  const store = memStore();
  const A3 = { scheme: 3, ephemeralPublicKey: '0x02' + '22'.repeat(1120), viewTag: '0x01' };
  makeAnnounceBook({ store, pq: true }).take([{ exitTo: TO, announce: A3 }]);
  assert.strictEqual(makeAnnounceBook({ store, pq: true }).get(TO).scheme, 3);
});
