import assert from 'node:assert/strict';
import { sfPointsApr } from '../dapp/trade/lp-campaign.js';
// What a Starfish deposit earns in points a year (season 2's bucket), as the landing's Starfish chips quote it.
const bucket = (cap) => ({ enabled: true, endSec: 4e9, terms: { dailyWei: '444440000000000000000', capWeiPerPoint: cap } });
const ledger = { terms: { unlockDays: 30, pointsPerEth: 1000, boost: { now: 1.8354 } }, totals: { unlocking: 719679 } };
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.05, `${a} vs ${b}`);
// 24,000 points unlock a day: the whole 444 TAC pot is paid (0.0185 a point, under the 0.02 cap), so an ETH (61.2 points a day) earns 1.13 TAC a day, at 1.22 USD a TAC.
near(sfPointsApr({ bucket: bucket('20000000000000000'), ledger }, 1451, 1.22), 34.8);
// at the old 0.0125 cap the day left a third of the pot unpaid
near(sfPointsApr({ bucket: bucket('12500000000000000'), ledger }, 1451, 1.22), 23.5);
// more points a day than the pot covers: the pot is shared, so the rate falls with them
assert.ok(sfPointsApr({ bucket: bucket('20000000000000000'), ledger: { ...ledger, totals: { unlocking: 2e6 } } }, 1451, 1.22) < 34.8);
// nothing quoted when any piece is missing or the program is over
assert.equal(sfPointsApr({ bucket: null, ledger }, 1451, 1.22), null);
assert.equal(sfPointsApr({ bucket: bucket('20000000000000000'), ledger: null }, 1451, 1.22), null);
assert.equal(sfPointsApr({ bucket: { ...bucket('20000000000000000'), endSec: 1 }, ledger }, 1451, 1.22), null);
assert.equal(sfPointsApr({ bucket: bucket('20000000000000000'), ledger }, 0, 1.22), null);
console.log('4 passed, 0 failed');
