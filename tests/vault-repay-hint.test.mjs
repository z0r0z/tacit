// The hint under a repay that would leave less than the smallest debt (dapp/vault/math.js minDebtHint): a member who holds LESS than the debt was told "Repay all 0.004" with only 0.0035 in the wallet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../dapp/vault/math.js';

const T = (x) => BigInt(x) * 10n ** 14n;   // an amount in ten-thousandths of a token: T(35) is 0.0035
const base = { minDebt: T(40), dp: 4, sym: 'TACE' };   // 0.004

test('holding less than the debt: it says how much more it takes to close, not "repay all"', () => {
  const h = M.minDebtHint({ ...base, debt: T(40), balance: T(35) });
  assert.match(h, /You hold 0\.0035 of the 0\.004 TACE you owe/);
  assert.match(h, /closing it takes 0\.0005 more/);
  assert.doesNotMatch(h, /Repay all|all 0\.004/);
});
test('the amount still needed is rounded up, so buying exactly that is enough', () => {
  const h = M.minDebtHint({ ...base, debt: T(40) + 1n, balance: T(35) });
  assert.match(h, /takes 0\.0006 more/);
});
test('a part that keeps the rest above the smallest debt is offered only when the wallet holds it', () => {
  const rich = M.minDebtHint({ ...base, debt: T(90), balance: T(60) });
  assert.match(rich, /Or repay up to 0\.005 now/);                        // debt 0.009 - min 0.004
  const poor = M.minDebtHint({ ...base, debt: T(90), balance: T(20) });
  assert.match(poor, /Or repay up to 0\.002 now/);                        // the wallet holds less than 0.005
  assert.doesNotMatch(M.minDebtHint({ ...base, debt: T(40), balance: T(35) }), /Or repay up to/);
});
test('holding enough: the old advice (part, or all) is kept', () => {
  assert.equal(M.minDebtHint({ ...base, debt: T(90), balance: T(90) }), 'Debt left must be zero or at least 0.004 TACE. Repay up to 0.005, or all 0.009.');
  assert.equal(M.minDebtHint({ ...base, debt: T(40), balance: T(40) }), 'Debt left must be zero or at least 0.004 TACE. Repay all 0.004.');
});
