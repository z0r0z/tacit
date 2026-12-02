// The way round for TAC the fast bridge cannot carry (dapp/fast/via-sats.js): three steps, in order, each a page that exists, and the last follows where the TAC should arrive.
import assert from 'node:assert/strict';
import { viaSats, DESTS, destOf } from '../dapp/fast/via-sats.js';

const steps = viaSats({ tac: '1,038.0364' });
assert.deepEqual(steps.map((s) => s.n), [1, 2, 3]);
assert.match(steps[0].text, /Sell 1,038\.0364 TAC for sats/);
assert.deepEqual(steps.map((s) => s.href), ['/trade/tac/?lane=btc', '/?from=BTC&to=ETH&from-at=btc', '/?from=tETH&to=TAC&private=to'], 'private is the default');
assert.equal(viaSats({ tac: '5', dest: 'wallet' })[2].href, '/?from=ETH&to=TAC&private=from', 'public TAC in the wallet');
assert.match(viaSats({ dest: 'wallet' })[2].text, /public TAC in your Ethereum wallet/);
assert.match(viaSats({ dest: 'private' })[2].text, /confidential pool/);
assert.equal(destOf('chain'), 'private', 'a place with no verified link falls back to the default'); assert.equal(destOf(null), 'private'); assert.equal(destOf('wallet'), 'wallet');
assert.deepEqual(DESTS.map((d) => d.id), ['private', 'wallet']);
assert.match(viaSats()[0].text, /Sell your TAC for sats/, 'with no amount it still reads');
assert.match(viaSats({ tac: '  ' })[0].text, /Sell your TAC/);
assert.ok(steps.every((s) => s.href.startsWith('/') && !s.href.startsWith('//')), 'every link stays on the site');
console.log('fast via-sats: all checks passed');
