// The leader's book of ERC-5564 announcements for stealth exits (tacit-leader/announce.mjs) outlives a restart, names each landed exit's own amount,
// and still announces an exit that someone else paid out: before this, the book lived in memory, so a restart between a landing and its payout paid
// the one-time address with no announcement (the recipient could not find it), and an exit paid by another leader or by the holder was never announced.
// Offline.
//   node tests/tacit-leader-announce.test.mjs
import assert from 'node:assert/strict';
import { secp } from '../dapp/vendor/tacit-deps.min.js';
import * as SW from '../dapp/stealth-withdraw.js';
import { makeAnnounceBook, withAnnounce, announceLeft, announceCalldata, cleanAnnounce } from '../tacit-leader/announce.mjs';
import { hexOf } from '../tacit-leader/abi.mjs';
import { makeExitLedger, payExits } from '../tacit-leader/exits.mjs';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log('ok', name); };
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const meta = () => '0x' + hex(secp.getPublicKey(secp.utils.randomPrivateKey(), true)) + hex(secp.getPublicKey(secp.utils.randomPrivateKey(), true));
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const exitList = (...xs) => '0x' + xs.map(([units, to]) => word(1) + word(units) + word(BigInt(to))).join('');
const disk = () => { const d = { text: null, writes: 0 }; return { d, read: () => d.text, write: (x) => { d.text = x; d.writes++; } }; };
const UNIT = 10n ** 10n;

await t('the book is written on each change and read back by the next start: entries, sent marks and landed amounts', () => {
  const f = disk(), x = SW.stealthExit(meta()), y = SW.stealthExit(meta());
  const a = makeAnnounceBook({ store: f });
  assert.equal(a.take([{ exitTo: x.to, announce: x.announce }, { exitTo: y.to, announce: y.announce }]), 2);
  assert.equal(f.d.writes, 1);
  assert.equal(a.landed(exitList([250_000_000n, x.to])), 1);
  a.sent(y.to);
  const b = makeAnnounceBook({ store: f });
  assert.equal(b.size(), 2);
  assert.equal(b.get(x.to).amount, String(250_000_000n * UNIT));
  assert.equal(b.get(x.to).sent, false);
  assert.equal(b.get(y.to).sent, true);
  assert.deepEqual(b.dump().map((e) => e.exitTo).sort(), [x.to.toLowerCase(), y.to.toLowerCase()].sort());
  assert.ok(b.dump().every((e) => !('sent' in e) && !('amount' in e)), 'dump stays the /pending shape');
});

await t('a file that does not read, or holds entries that do not, starts clean; scheme 3 ones read back only with pq on', () => {
  assert.equal(makeAnnounceBook({ store: { read: () => '{not json', write: () => {} } }).size(), 0);
  assert.equal(makeAnnounceBook({ store: { read: () => { throw new Error('EIO'); }, write: () => {} } }).size(), 0);
  const bad = JSON.stringify([{ exitTo: '0x12', announce: { ephemeralPublicKey: '0x02' + '11'.repeat(32), viewTag: '0x01' } }, { exitTo: '0x' + 'aa'.repeat(20), announce: { ephemeralPublicKey: '0x05', viewTag: '0x01' } }]);
  assert.equal(makeAnnounceBook({ store: { read: () => bad, write: () => {} } }).size(), 0);
  const pq = JSON.stringify([{ exitTo: '0x' + 'bb'.repeat(20), announce: { scheme: 3, ephemeralPublicKey: '0x02' + '11'.repeat(1120), viewTag: '0x01' } }]);
  assert.equal(makeAnnounceBook({ store: { read: () => pq, write: () => {} } }).size(), 0);
  assert.equal(makeAnnounceBook({ store: { read: () => pq, write: () => {} }, pq: true }).size(), 1);
  assert.ok(cleanAnnounce(JSON.parse(pq)[0].announce, { pq: true }));
});

await t('a restart after the announcement and before the payout pays without announcing twice', async () => {
  const f = disk(), x = SW.stealthExit(meta()), seen = [];
  const a = makeAnnounceBook({ store: f });
  a.take([{ exitTo: x.to, announce: x.announce }]);
  const first = withAnnounce({ book: a, owed: async () => 7n, announce: async () => { seen.push('a'); return '0xa'; }, pay: async () => { seen.push('w'); throw new Error('killed'); } });
  await assert.rejects(first(x.to));
  const b = makeAnnounceBook({ store: f });
  const again = withAnnounce({ book: b, owed: async () => 7n, announce: async () => { seen.push('a'); return '0xa'; }, pay: async () => { seen.push('w'); return '0xw'; } });
  assert.equal(await again(x.to), '0xw');
  assert.deepEqual(seen, ['a', 'w', 'w']);
  assert.equal(makeAnnounceBook({ store: { read: f.read, write: () => {} } }).size(), 0, 'paid: gone from the file too');
});

await t('the metadata names the landed exit\'s own amount (all its exits to that address), not what else the address is owed', async () => {
  const x = SW.stealthExit(meta()), book = makeAnnounceBook(), calls = [];
  book.take([{ exitTo: x.to, announce: x.announce }]);
  book.landed(exitList([100n, x.to], [5n, '0x' + '01'.repeat(20)], [23n, x.to]));
  const pay = withAnnounce({ book, owed: async () => 999n * UNIT, announce: async (d) => { calls.push(hexOf(d)); return '0xa'; }, pay: async () => '0xw' });
  await pay(x.to);
  assert.deepEqual(calls, [hexOf(announceCalldata(x.to, x.announce, 123n * UNIT))]);
  book.take([{ exitTo: x.to, announce: x.announce }]);
  book.landed(exitList([100n, x.to]));
  book.landed(exitList([1n, x.to]));
  assert.equal(book.get(x.to).amount, String(100n * UNIT), 'a later block does not overwrite the first landing');
});

await t('announceLeft: an exit paid out by someone else is announced with its landed amount after the grace, once', async () => {
  const clock = { t: 1_000_000 }, x = SW.stealthExit(meta()), sent = [];
  const book = makeAnnounceBook({ now: () => clock.t });
  book.take([{ exitTo: x.to, announce: x.announce }]);
  const ledger = new Set([x.to.toLowerCase()]);
  const go = () => announceLeft({ book, pending: (to) => ledger.has(to), announce: async (d) => { sent.push(hexOf(d)); return '0xa'; }, now: () => clock.t, graceMs: 120_000 });
  assert.equal(await go(), 0, 'not landed yet');
  book.landed(exitList([42n, x.to]));
  assert.equal(await go(), 0, 'still in this leader\'s exit ledger');
  ledger.clear();
  assert.equal(await go(), 0, 'inside the grace');
  clock.t += 120_001;
  assert.equal(await go(), 1);
  assert.deepEqual(sent, [hexOf(announceCalldata(x.to, x.announce, 42n * UNIT))]);
  assert.equal(book.size(), 0);
  assert.equal(await go(), 0, 'not twice');
});

await t('announceLeft: a failed send stays for the next pass; at most `max` a pass; an entry already sent and no longer pending is let go', async () => {
  const clock = { t: 0 }, book = makeAnnounceBook({ now: () => clock.t }), xs = [1, 2, 3, 4].map(() => SW.stealthExit(meta()));
  book.take(xs.map((x) => ({ exitTo: x.to, announce: x.announce })));
  book.landed(exitList(...xs.map((x) => [1n, x.to])));
  book.sent(xs[3].to);
  clock.t = 200_000;
  let fail = 1;
  const r1 = await announceLeft({ book, announce: async () => { if (fail-- > 0) throw new Error('rpc'); return '0xa'; }, now: () => clock.t, max: 2, log: () => {} });
  assert.equal(r1, 2);
  assert.equal(book.size(), 1, 'one failed and stays, two sent, the one sent earlier let go');
  assert.equal(await announceLeft({ book, announce: async () => '0xa', now: () => clock.t }), 1);
  assert.equal(book.size(), 0);
});

await t('expire lets go of a spend that never landed', () => {
  const clock = { t: 0 }, book = makeAnnounceBook({ now: () => clock.t }), x = SW.stealthExit(meta());
  book.take([{ exitTo: x.to, announce: x.announce }]);
  clock.t = 168 * 3600e3;
  assert.equal(book.expire(168 * 3600e3), 0);
  clock.t += 1;
  assert.equal(book.expire(168 * 3600e3), 1);
  assert.equal(book.size(), 0);
});

await t('the leader\'s pass: its own payout announces first; an exit another leader paid is announced late; nothing is announced twice', async () => {
  const clock = { t: 10_000_000 }, mine = SW.stealthExit(meta()), theirs = SW.stealthExit(meta()), calls = [];
  const book = makeAnnounceBook({ now: () => clock.t }), ledger = makeExitLedger({ rest: 0 });
  const owed = new Map([[mine.to.toLowerCase(), 9n * UNIT]]);
  book.take([{ exitTo: mine.to, announce: mine.announce }, { exitTo: theirs.to, announce: theirs.announce }]);
  book.landed(exitList([9n, mine.to], [4n, theirs.to]));
  ledger.owe([mine.to.toLowerCase(), theirs.to.toLowerCase()], { now: clock.t, fresh: false });
  const announce = async (d) => { calls.push(['announce', hexOf(d)]); return '0xa'; };
  const pass = async () => {
    await payExits({ ledger, owed: async (to) => owed.get(to) || 0n, pay: withAnnounce({ book, owed: async (to) => owed.get(to) || 0n, announce, pay: async (to) => { calls.push(['withdraw', to]); owed.delete(to); return '0xw'; } }), now: () => clock.t });
    await announceLeft({ book, pending: (to) => ledger.has(to), announce, now: () => clock.t, graceMs: 120_000 });
  };
  await pass();
  assert.deepEqual(calls, [['announce', hexOf(announceCalldata(mine.to, mine.announce, 9n * UNIT))], ['withdraw', mine.to.toLowerCase()]]);
  clock.t += 120_001;
  await pass();
  assert.deepEqual(calls.slice(2), [['announce', hexOf(announceCalldata(theirs.to, theirs.announce, 4n * UNIT))]]);
  await pass();
  assert.equal(calls.length, 3);
  assert.equal(book.size(), 0);
});

console.log(`${n} passed`);
