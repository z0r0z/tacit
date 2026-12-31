// The alpha's shield limits (dapp/pool-v2/card.js): 0.25 ETH at a time, and no new shield that would take the pool past 5 ETH.
//   node tests/pool-v2-alpha-caps.test.mjs
import assert from 'node:assert/strict';
import { shieldCapReason, ALPHA_CAPS, parseUnits } from '../dapp/pool-v2/card.js';
import { ETH_UNIT } from '../dapp/pool-v2/model.js';

const wei = (s) => parseUnits(s) * ETH_UNIT;
assert.equal(ALPHA_CAPS.shieldWei, wei('0.25'));
assert.equal(ALPHA_CAPS.poolWei, wei('5'));
assert.equal(shieldCapReason(wei('0.25'), 0n), null);
assert.match(shieldCapReason(wei('0.25000001'), 0n), /0\.25 ETH at a time/);
assert.equal(shieldCapReason(wei('0.25'), wei('4.75')), null);
assert.match(shieldCapReason(wei('0.25'), wei('4.75000001')), /pause while the pool holds 5 ETH/);
assert.match(shieldCapReason(wei('0.00000001'), wei('5')), /pause/);
console.log('ok - alpha shield caps');
