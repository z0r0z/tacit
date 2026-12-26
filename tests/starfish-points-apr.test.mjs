import assert from 'node:assert/strict';
import { sfPointsApr, sfPointsRate, sfWalletPerDay } from '../dapp/trade/lp-campaign.js';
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
// The same, as a whole: a deposit's points unlock over 30 days and stop, so what comes back is the pace for 30 days of a year, and the TAC price is taken in ETH (ETH's dollar price cancels).
const r = sfPointsRate({ bucket: bucket('20000000000000000'), ledger }, 1.22 / 1451);
near(r.apr, 34.8); near(r.total, 34.8 * 30 / 365); assert.equal(r.days, 30);
assert.equal(sfPointsRate({ bucket: null, ledger }, 0.0008), null);
// A wallet's unlocking points, paid a day: 25,544 of 721,333 unlocking (30 days) shares the day's 666 TAC pot at 0.0277 a point, under the 0.03 cap.
const sf = { bucket: { enabled: true, endSec: 4e9, terms: { dailyWei: '666000000000000000000', capWeiPerPoint: '30000000000000000' } }, ledger: { terms: { unlockDays: 30 }, totals: { unlocking: 721333.2 } } };
near(sfWalletPerDay(sf, 25544.09), 25544.09 / 30 * (666 / (721333.2 / 30)));
// a thin ledger would pay more than the cap a point: the cap holds
near(sfWalletPerDay({ ...sf, ledger: { ...sf.ledger, totals: { unlocking: 300000 } } }, 30000), 30000 / 30 * 0.03);
assert.equal(sfWalletPerDay(sf, 0), null); assert.equal(sfWalletPerDay({ bucket: null, ledger: sf.ledger }, 100), null);
