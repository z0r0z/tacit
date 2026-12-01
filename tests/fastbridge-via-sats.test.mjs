// The way round for TAC the fast bridge cannot carry (dapp/fast/via-sats.js): three steps, in order, each a page that exists.
import assert from 'node:assert/strict';
import { viaSats } from '../dapp/fast/via-sats.js';

const steps = viaSats({ tac: '1,038.0364' });
assert.deepEqual(steps.map((s) => s.n), [1, 2, 3]);
assert.match(steps[0].text, /Sell 1,038\.0364 TAC for sats/);
assert.deepEqual(steps.map((s) => s.href), ['/trade/tac/?lane=btc', '/?from=BTC&to=ETH&from-at=btc', '/trade/tac/?lane=eth']);
assert.match(viaSats()[0].text, /Sell your TAC for sats/, 'with no amount it still reads');
assert.match(viaSats({ tac: '  ' })[0].text, /Sell your TAC/);
assert.ok(steps.every((s) => s.href.startsWith('/') && !s.href.startsWith('//')), 'every link stays on the site');
console.log('fast via-sats: all checks passed');
