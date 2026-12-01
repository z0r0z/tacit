#!/usr/bin/env node
// What a listing asks of the balance in sats (btc-book.js listSatsNeeded): nothing for a whole note, one commit and reveal to cut an exact lot, a second pair to fan it out in
// pieces. The sizes it uses are held here to tacit.js's own estimators, so they cannot drift from what the listing then spends.
//   node tests/btc-list-fee.test.mjs        (Node 22; JSDOM_ROOT=<dir with node_modules/jsdom> picks a jsdom)
import assert from 'node:assert/strict';
import { JSDOM } from './_jsdom.mjs';
import { listSatsNeeded, LIST_SATS_FLAT_CUT, LIST_SATS_FLAT_FAN, DUST } from '../dapp/btc-book.js';

const T8 = 10n ** 8n;
const need = (o) => listSatsNeeded({ feeRate: 5, ...o });

assert.equal(listSatsNeeded({ notes: null, amountBase: 5n * T8 }), null, 'notes not known: nothing to say');
assert.equal(listSatsNeeded({ notes: [5n * T8], amountBase: 0n }), null);
assert.equal(listSatsNeeded({ notes: [5n * T8], amountBase: 'x' }), null);
assert.deepEqual(need({ notes: [100n * T8], amountBase: 100n * T8 }), { sats: 0, cut: false }, 'a whole note is a signature');
assert.deepEqual(need({ notes: [40n * T8, 100n * T8], amountBase: 40n * T8 }), { sats: 0, cut: false }, 'any note of exactly the amount will do');
assert.equal(need({ notes: [100n * T8], amountBase: 40n * T8 }).cut, true);
assert.equal(listSatsNeeded({ notes: [100n * T8], amountBase: 40n * T8 }).sats, LIST_SATS_FLAT_CUT, 'no fee rate: the flat sum');
assert.equal(listSatsNeeded({ notes: [100n * T8], amountBase: 100n * T8, k: 3 }).sats, LIST_SATS_FLAT_FAN);
assert.equal(listSatsNeeded({ notes: [100n * T8], amountBase: 40n * T8, k: 2 }).sats, LIST_SATS_FLAT_CUT + LIST_SATS_FLAT_FAN);
assert.equal(need({ notes: [100n * T8], amountBase: 40n * T8 }).sats, 7000, 'a cut at 5 sat/vB: 546 + 3,690 + 1,148 + 546 + 1,000, up to 500s');
let last = 0;
for (const r of [0.3, 1, 2, 5, 10, 25, 50]) {
  const n = listSatsNeeded({ notes: [100n * T8], amountBase: 40n * T8, feeRate: r }).sats;
  assert.ok(n >= last && n % 500 === 0, `rounded up to 500s and never falling as the rate rises (${r}: ${n})`); last = n;
}
const cutOnly = need({ notes: [100n * T8], amountBase: 40n * T8 }).sats, fanOnly = need({ notes: [100n * T8], amountBase: 100n * T8, k: 3 }).sats, both = need({ notes: [100n * T8], amountBase: 40n * T8, k: 3 }).sats;
assert.ok(fanOnly > 0 && both > cutOnly && both > fanOnly && both <= cutOnly + fanOnly, `a cut then a fan-out asks more than either, less than their sum (${cutOnly}, ${fanOnly}, ${both})`);
assert.ok(need({ notes: [10n * T8, 10n * T8, 10n * T8], amountBase: 25n * T8 }).sats > cutOnly, 'a cut that spends three notes has a larger reveal');
assert.ok(need({ notes: [100n * T8], amountBase: 100n * T8, k: 5 }).sats > fanOnly, 'more pieces, a larger fan-out');

// the sizes are tacit.js's
const dom = new JSDOM('', { url: 'http://localhost/' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, location: dom.window.location, __TACIT_NO_INIT__: true });
if (!globalThis.navigator) globalThis.navigator = dom.window.navigator;
const T = await import('../dapp/tacit.js');
const rate = 5, fee = (vb) => Math.max(rate * 1.5 < 1 ? 150 : 500, Math.ceil(vb * rate * 1.5));
assert.equal(DUST, 546);
const commit = T.estCommitVb(1), r2 = T.estCXferRevealVb({ m: 2, numAssetIn: 1, hasSatsChange: true }), r4 = T.estCXferRevealVb({ m: 4, numAssetIn: 1, hasSatsChange: true }), r8 = T.estCXferRevealVb({ m: 8, numAssetIn: 1, hasSatsChange: true });
const cutExpect = Math.ceil((DUST + fee(r2) + fee(commit) + DUST + 1000) / 500) * 500;
assert.equal(need({ notes: [100n * T8], amountBase: 40n * T8 }).sats, cutExpect, `the cut is sized by estCommitVb (${commit}) and estCXferRevealVb (${r2})`);
const fan = (m) => Math.ceil((DUST * m - DUST + fee({ 2: r2, 4: r4, 8: r8 }[m]) + fee(commit)) / 500) * 500;
assert.equal(need({ notes: [100n * T8], amountBase: 100n * T8, k: 2 }).sats, fan(4), 'two pieces and a change note: four outputs');
assert.equal(need({ notes: [100n * T8], amountBase: 100n * T8, k: 3 }).sats, fan(4));
assert.equal(need({ notes: [100n * T8], amountBase: 100n * T8, k: 5 }).sats, fan(8));
console.log('btc-list-fee: ok');
process.exit(0);
