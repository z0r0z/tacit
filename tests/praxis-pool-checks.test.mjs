// The argument checks of `praxis-gate.mjs pool-deploy`, against PraxisPool's own source so they cannot drift from it.
//
//   node tests/praxis-pool-checks.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkPoolDates, checkEtchSymbol, checkHrp, lowestStaleNote, minHorizonGap, POOL_DATES, POOL_SYMBOL } from '../tools/praxis-pool-checks.mjs';

const sol = readFileSync(new URL('../praxis/sol/src/PraxisPool.sol', import.meta.url), 'utf8');
const days = (name) => {
  const m = new RegExp(`uint256 public constant ${name} = (\\d+) days;`).exec(sol);
  return m ? BigInt(m[1]) * 86400n : null;
};

let passed = 0;
const test = (name, run) => { run(); passed++; console.log('  ok  ', name); };

const NOW = 1_800_000_000_000; // ms
const listClose = BigInt(NOW / 1000 + 1000);

test('the tool and the contract constructor agree on every date constant', () => {
  assert.equal(POOL_DATES.DEPOSIT_GRACE, days('DEPOSIT_GRACE'));
  assert.equal(POOL_DATES.REDEEM_MARGIN, days('REDEEM_MARGIN'));
  // the constructor's guard names the constants it sums; the tool must leave at least that gap
  const guard = /listClose_ \+ ([A-Z_ +]+?) > horizon_/.exec(sol);
  assert.ok(guard, 'the constructor date guard is where the test looks for it');
  const names = guard[1].split('+').map((n) => n.trim());
  const gap = names.reduce((t, n) => t + days(n), 0n);
  assert.ok(minHorizonGap() >= gap, `the tool leaves ${minHorizonGap()}s, the contract needs ${gap}s`);
  if (names.includes('MIN_REDEEM_WINDOW')) {
    assert.equal(POOL_DATES.MIN_REDEEM_WINDOW, days('MIN_REDEEM_WINDOW'));
    assert.equal(minHorizonGap(), gap, 'with every constant named, the gap is exactly the contract\'s');
  }
});

test('a horizon closer to the list close than the constructor allows is refused before anything is sent', () => {
  const ok = listClose + minHorizonGap();
  checkPoolDates({ listClose, horizon: ok, perDay: 1n, nowMs: NOW });
  assert.throws(() => checkPoolDates({ listClose, horizon: ok - 1n, perDay: 1n, nowMs: NOW }), /days after --list-close/);
  // the old rule only asked horizon > listClose
  assert.throws(() => checkPoolDates({ listClose, horizon: listClose + 1n, perDay: 1n, nowMs: NOW }), /days after --list-close/);
});

test('a list close in the past and a zero daily cap are refused', () => {
  const horizon = listClose + minHorizonGap();
  assert.throws(() => checkPoolDates({ listClose: BigInt(NOW / 1000 - 1), horizon, perDay: 1n, nowMs: NOW }), /already past/);
  assert.throws(() => checkPoolDates({ listClose, horizon, perDay: 0n, nowMs: NOW }), /per-day/);
});

test('--etch-first must be the symbol the pool issues', () => {
  assert.equal(POOL_SYMBOL, /string private constant SYMBOL = "([^"]+)";/.exec(sol)[1]);
  checkEtchSymbol('');
  checkEtchSymbol(undefined);
  checkEtchSymbol(POOL_SYMBOL);
  assert.throws(() => checkEtchSymbol('txBTC'), /must be txBTC2/);
});

test('the lock history reads the signet prefix by default and names the networks it knows', () => {
  assert.equal(checkHrp('tb'), 'tb');
  assert.equal(checkHrp('bc'), 'bc');
  assert.throws(() => checkHrp('xx'), /--hrp/);
});

// the locks contract's notes against the chain's headers: a fork's header left noted after the relay went back
const hashOf = (h) => '0x' + h.toString(16).padStart(64, '0');
const forkOf = (h) => '0x' + 'f0'.repeat(30) + h.toString(16).padStart(4, '0');
const chainAt = async (h) => hashOf(h).slice(2);
const zero = '0x' + '00'.repeat(32);

const staleTest = async (name, run) => { await run(); passed++; console.log('  ok  ', name); };

await staleTest('a note that is the chain\'s own header is not stale', async () => {
  const notedAt = async (h) => (h >= 95 ? hashOf(h) : zero);
  assert.equal(await lowestStaleNote({ notedAt, hashAt: chainAt, from: 80, to: 110 }), null);
});

await staleTest('a fork\'s header left noted is found, at the lowest such height, across batches of the scan', async () => {
  const notedAt = async (h) => (h >= 100 && h <= 104 ? forkOf(h) : h > 104 ? hashOf(h) : zero);
  assert.equal(await lowestStaleNote({ notedAt, hashAt: chainAt, from: 60, to: 120 }), 100);
  // only the window asked for is read
  assert.equal(await lowestStaleNote({ notedAt, hashAt: chainAt, from: 102, to: 120 }), 102);
  assert.equal(await lowestStaleNote({ notedAt, hashAt: chainAt, from: 105, to: 120 }), null);
});

await staleTest('no note at a height is not a stale one, and the byte case does not matter', async () => {
  assert.equal(await lowestStaleNote({ notedAt: async () => zero, hashAt: chainAt, from: 1, to: 40 }), null);
  const upper = async (h) => hashOf(h).toUpperCase().replace('0X', '0x');
  assert.equal(await lowestStaleNote({ notedAt: upper, hashAt: chainAt, from: 1, to: 40 }), null);
});

console.log(`${passed} checks passed`);
