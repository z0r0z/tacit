// The argument checks of `praxis-gate.mjs pool-deploy`, against PraxisPool's own source so they cannot drift from it.
//
//   node tests/praxis-pool-checks.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkPoolDates, checkEtchSymbol, checkHrp, minHorizonGap, POOL_DATES, POOL_SYMBOL } from '../tools/praxis-pool-checks.mjs';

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

console.log(`${passed} checks passed`);
