// dapp/community-prove.js: the command the keeper page's mining card shows, and what it says mining pays, from the answers the pool and the points
// service give (here the live ones of 2026-10-31, and the shapes they take when mining is off).
//
// Run: node --test tests/community-prove.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { PROVE_URL, cleanAddress, proveCommand, tacText, utcDay, mineTerms, mineLines, perPoint, paidAtProof } from '../dapp/community-prove.js';

const ADDR = '0x1234567890abcdef1234567890abcdef12345678';
const OTHER = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd';
const POOL = { queued: 0, leased: 0, doneToday: 23, minersToday: 0, top: [], terms: { pointsPerProof: 20, proofsPerMinerDay: 30, leaseMs: 2700000 } };
const MINE = {
  enabled: true, endSec: 1795478400, feed: 'https://api.tacit.finance/prover/pool/credits',
  pocket: { totalWei: '1500000000000000000000', creditedWei: '0', remainingWei: '1500000000000000000000' },
  terms: { fromDay: 20751, dailyWei: '50000000000000000000', capWeiPerPoint: '10000000000000000' },
  next: { fromDay: 20781, off: true }, lastPaidDay: 20756,
};
const NOW = Date.UTC(2026, 9, 31) / 1000;

test('an address is what tacit-prover takes: 0x and 40 hex digits, trimmed', () => {
  assert.equal(cleanAddress(ADDR), ADDR);
  assert.equal(cleanAddress(`  ${ADDR}\n`), ADDR);
  assert.equal(cleanAddress(ADDR.toUpperCase().replace('0X', '0x')), ADDR.toUpperCase().replace('0X', '0x'));
  for (const bad of ['', null, undefined, '0xYourAddress', '0x' + 'a'.repeat(39), '0x' + 'a'.repeat(41), '0x' + 'g'.repeat(40), 'vitalik.eth', ADDR.slice(2), '0X' + ADDR.slice(2)]) assert.equal(cleanAddress(bad), null, String(bad));
});

test('the command is the script piped into sh with the address, a placeholder until there is one', () => {
  assert.equal(PROVE_URL, 'https://tacit.finance/prove.sh');
  assert.equal(proveCommand(ADDR), `curl -fsSL https://tacit.finance/prove.sh | sh -s -- ${ADDR}`);
  assert.equal(proveCommand(''), 'curl -fsSL https://tacit.finance/prove.sh | sh -s -- 0xYourAddress');
  assert.equal(proveCommand('not an address'), 'curl -fsSL https://tacit.finance/prove.sh | sh -s -- 0xYourAddress');
  assert.equal(proveCommand(ADDR, 'status'), 'curl -fsSL https://tacit.finance/prove.sh | sh -s -- --status');
  assert.equal(proveCommand(ADDR, 'uninstall'), 'curl -fsSL https://tacit.finance/prove.sh | sh -s -- --uninstall');
});

test('TAC is written to two places without trailing zeros, truncated and never rounded up', () => {
  assert.equal(tacText('0'), '0');
  assert.equal(tacText('200000000000000000'), '0.2');
  assert.equal(tacText('6000000000000000000'), '6');
  assert.equal(tacText('6200000000000000000'), '6.2');
  assert.equal(tacText('10000000000000000'), '0.01');
  assert.equal(tacText('1999999999999999999'), '1.99');
  assert.equal(tacText('1500000000000000000000'), '1500');
  assert.equal(tacText('1234567890123456789', 4), '1.2345');
});

test('a proof pays its points times the cap, and the daily limit is the pool\'s', () => {
  const t = mineTerms(POOL, MINE, NOW);
  assert.equal(t.pointsPerProof, 20);
  assert.equal(t.proofsPerDay, 30);
  assert.equal(t.perProofWei, 200000000000000000n);      // 20 points × 0.01 TAC
  assert.equal(t.perDayWei, 6000000000000000000n);       // × 30 proofs
  assert.equal(t.until, undefined, 'no end date: what is left in the pocket is the only limit');
});

test('the card says what pays in a line, what the address made today, and what it has been credited', () => {
  const tally = { day: 20757, over: false, pointsPerProof: 20, miners: [{ miner: ADDR.toLowerCase(), proofs: 2, points: 40 }, { miner: OTHER, proofs: 1, points: 20 }] };
  const l = mineLines(POOL, { ...MINE, account: { address: ADDR, creditedWei: '6200000000000000000' } }, { tally, address: ADDR, nowSec: NOW });
  assert.equal(l.pays, 'Up to 0.2 TAC a proof, up to 30 a day');
  assert.equal(mineLines({ ...POOL, terms: { pointsPerProof: 20, proofsPerMinerDay: null } }, MINE, { tally, address: ADDR, nowSec: NOW }).pays, 'Up to 0.2 TAC a proof', 'no count a day, none said');
  assert.equal(l.today, '2 proofs, 40 points today');
  assert.equal(l.credited, '6.2 TAC credited');
  // the tally lists addresses in lower case; the field takes them as a wallet shows them
  assert.equal(mineLines(POOL, MINE, { tally, address: ADDR.replace('abcdef', 'ABCDEF'), nowSec: NOW }).today, '2 proofs, 40 points today');
  assert.equal(mineLines(POOL, MINE, { tally, address: OTHER, nowSec: NOW }).today, '1 proof, 20 points today');
  assert.equal(mineLines(POOL, MINE, { tally, address: '0x' + '9'.repeat(40), nowSec: NOW }).today, 'No proofs yet today');
  // nothing is said about an address when none is given, or the tally could not be read
  assert.equal(mineLines(POOL, MINE, { tally, nowSec: NOW }).today, null);
  assert.equal(mineLines(POOL, MINE, { tally: null, address: ADDR, nowSec: NOW }).today, null);
  assert.equal(mineLines(POOL, MINE, { tally: { miners: 'x' }, address: ADDR, nowSec: NOW }).today, null);
  assert.equal(mineLines(POOL, MINE, { address: ADDR, nowSec: NOW }).credited, null, 'no account in the answer, nothing credited is said');
  assert.equal(mineLines(POOL, { ...MINE, account: { address: ADDR, creditedWei: '0' } }, { nowSec: NOW }).credited, '0 TAC credited');
});

// The points service's rule (worker-relay allocateMineDay): the day's amount shared by the day's points, no point paid more than the cap.
test('a point earned today is paid the cap while the day\'s points fit the amount, the amount over the points once they do not', () => {
  const CAP = 10000000000000000n;                                     // MINE: 50 TAC a day at 0.01 a point covers 5,000 points
  assert.equal(perPoint(MINE, 0, NOW), CAP, 'no points yet: the cap');
  assert.equal(perPoint(MINE, 4000, NOW), CAP);
  assert.equal(perPoint(MINE, 5000, NOW), CAP, 'exactly covered: still the cap');
  assert.equal(perPoint(MINE, 10000, NOW), CAP / 2n, 'twice what the amount covers: half the cap');
  assert.ok(perPoint(MINE, 5001, NOW) < CAP, 'one point over: under the cap');
  // the live day of 2026-11-12: 300 TAC a day and 57,900 proof points, so a point was paid about half the cap
  const live = { ...MINE, terms: { ...MINE.terms, dailyWei: '300000000000000000000' } };
  assert.equal(perPoint(live, 57900, NOW), 300000000000000000000n / 57900n);
  assert.equal(tacText(20n * perPoint(live, 57900, NOW)), '0.1', 'a 20-point proof paid 0.1 TAC, not 0.2');
  for (const pts of [null, undefined, -1, NaN, 1.5]) assert.equal(perPoint(MINE, pts, NOW), null, `the day's points unknown (${pts}): nothing said`);
  assert.equal(perPoint({ ...MINE, terms: { capWeiPerPoint: MINE.terms.capWeiPerPoint } }, 10000, NOW), CAP, 'a service that does not say its daily amount: the cap');
  for (const mine of [null, { ...MINE, enabled: false }, { ...MINE, endSec: NOW - 1 }, { ...MINE, terms: { fromDay: 20781, off: true } }]) assert.equal(perPoint(mine, 100, NOW), null, JSON.stringify(mine));
});

test('once the day\'s points pass what the amount covers, the card says what a proof pays today', () => {
  assert.equal(mineLines(POOL, MINE, { dayPoints: 10000, nowSec: NOW }).pays, '0.1 TAC a proof today (up to 0.2), up to 30 a day');
  assert.equal(mineLines({ terms: { pointsPerProof: 20 } }, MINE, { dayPoints: 10000, nowSec: NOW }).pays, '0.1 TAC a proof today (up to 0.2)');
  assert.equal(mineLines(POOL, MINE, { dayPoints: 4000, nowSec: NOW }).pays, 'Up to 0.2 TAC a proof, up to 30 a day', 'covered: the most a proof pays');
  assert.equal(mineLines(POOL, MINE, { nowSec: NOW }).pays, 'Up to 0.2 TAC a proof, up to 30 a day', 'the day\'s points not read: the most');
});

test('the pool tallies by UTC day', () => {
  assert.equal(utcDay(Date.UTC(2026, 9, 31, 12)), 20757);
  assert.equal(utcDay(Date.UTC(2026, 9, 31, 23, 59, 59)), 20757);
  assert.equal(utcDay(Date.UTC(2026, 10, 1)), 20758);
});

test('a change of terms on the service changes the card', () => {
  const l = mineLines({ ...POOL, terms: { pointsPerProof: 10, proofsPerMinerDay: 12 } }, { ...MINE, terms: { ...MINE.terms, capWeiPerPoint: '50000000000000000' } }, { nowSec: NOW });
  assert.equal(l.pays, 'Up to 0.5 TAC a proof, up to 12 a day');       // 10 × 0.05
});

test('nothing is promised when mining does not pay: off, ended, no terms today, or unreadable', () => {
  for (const mine of [
    null, undefined, {}, { enabled: false },
    { ...MINE, enabled: false },
    { ...MINE, terms: null },
    { ...MINE, terms: { fromDay: 20781, off: true } },
    { ...MINE, terms: { ...MINE.terms, capWeiPerPoint: '0' } },
    { ...MINE, endSec: NOW - 1 },
  ]) {
    assert.equal(mineTerms(POOL, mine, NOW), null, JSON.stringify(mine));
    assert.equal(mineLines(POOL, mine, { nowSec: NOW }).pays, null);
  }
  assert.equal(mineTerms(null, MINE, NOW), null, 'the pool\'s terms are what says how many points a proof earns');
  assert.equal(mineTerms({ terms: { pointsPerProof: 0 } }, MINE, NOW), null);
  // A pool that does not say the daily limit still gets the per-proof line.
  const l = mineLines({ terms: { pointsPerProof: 20 } }, MINE, { nowSec: NOW });
  assert.equal(l.pays, 'Up to 0.2 TAC a proof');
});

// The pool's two-part pay (terms.landing, terms.work), as the live pool sent it on 2026-12-06: a quarter of a proof's points at the proof, the rest when its deposit lands.
const LAND = { landing: { windowSecs: 259200 }, work: { pct: 25, budget: 25000 } };
test('what is paid at the proof follows the pool\'s own sum', () => {
  assert.equal(paidAtProof(20, { ...POOL.terms, ...LAND }), 5);
  assert.equal(paidAtProof(15, { ...POOL.terms, ...LAND }), 4, 'rounded as the pool rounds it');
  assert.equal(paidAtProof(1, { ...POOL.terms, ...LAND }), 1, 'a work share is at least a point');
  assert.equal(paidAtProof(20, POOL.terms), 20, 'no landing rule: every point at the proof');
  assert.equal(paidAtProof(20, { landing: { windowSecs: 259200 } }), 0, 'a landing rule with no work share: nothing until it lands');
  assert.equal(paidAtProof(20, { landing: { windowSecs: 259200 }, work: { pct: 100 } }), 20);
  assert.equal(paidAtProof(0, { ...POOL.terms, ...LAND }), 0);
  assert.equal(paidAtProof(20, { landing: { windowSecs: null }, work: { pct: null } }), 20, 'the page\'s own cleaned terms of a pool with no landing');
});

test('with a landing rule the card says both: what the proof pays, and the most once the deposit lands', () => {
  const pool = { ...POOL, terms: { pointsPerProof: 20, proofsPerMinerDay: null, ...LAND } };
  assert.equal(mineLines(pool, MINE, { nowSec: NOW }).pays, '0.05 TAC a proof, up to 0.2 once its deposit lands');
  assert.equal(mineLines(pool, MINE, { dayPoints: 10000, nowSec: NOW }).pays, '0.02 TAC a proof today, up to 0.1 once its deposit lands', 'at the day\'s own rate (0.005 a point: 5 points are 0.025, said as 0.02), once the points outgrow the amount');
  assert.equal(mineLines({ ...pool, terms: { ...pool.terms, work: { pct: 0 } } }, MINE, { nowSec: NOW }).pays, 'Up to 0.2 TAC a proof, paid when its deposit lands');
  assert.equal(mineTerms(pool, MINE, NOW).atProofPoints, 5);
  assert.equal(mineLines(POOL, MINE, { nowSec: NOW }).pays, 'Up to 0.2 TAC a proof, up to 30 a day', 'no landing rule: the old line');
});
