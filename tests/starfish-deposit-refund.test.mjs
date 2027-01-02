// Exercise the card quote, verified activity and full wallet without a provider.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from './_jsdom.mjs';
import { VIRTUAL } from '../dapp/starfish/tracker-core.js';
import { createV2Ui, feeShown, formatValue, V2_ASSETS } from '../dapp/starfish/wallet/starfish-v2.js';

const src = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
const part = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
const { document } = new JSDOM('<ul id="sfc-acts"></ul><main></main>').window;
const fee = { assets: V2_ASSETS.map(a => ({ asset: a.id, pool: '250000000000', shares: '250000000000', depositFee: '10010011', least: '1000', tip: '10000000', fee: '10000000' })) };
const S = { tab: 'deposit', root: {}, fee, asset: V2_ASSETS[1], rate: 10n ** 18n };
let amount = 50000000000n;
// the rows under the amount, as the page writes them: a name, its figure and the words behind the name, a row to a line
const { rows, paintActs } = runInNewContext(part('const KINDS =', 'function balanceRow(') +
  part('const lands =', 'const no =') + part('const pct =', 'function gainOf(') + part('const fmt =', 'function feeStop(') + ';({ rows: line, paintActs })', {
  S, VIRTUAL, V2_ASSETS, V2_CONTRACTS: { swapZap: true }, feeShown, formatValue, document, $: id => document.getElementById(id),
  setInterval() {}, WAIT: 'usual wait', yld: null, gainOf: () => null, typed: () => amount, available: () => null,
  zapping: () => S.yield, swapping: () => S.swap, swapLine: () => 'ETH quote', stablePay: () => null, stableOutPick: () => null, anyPick: () => null, boxTip: () => null,
  landing: () => S.yield ? V2_ASSETS[3] : S.asset, box: () => ({ units: amount }),
  psRows: () => [], psOn: () => null,   // no private swap is under way in this picture
});
const line = () => { const got = rows(); return typeof got === 'string' ? got : got.map((r) => (typeof r === 'string' ? r : r.filter(Boolean).join(' | '))).join('\n'); };
const root = document.querySelector('main');
const ui = createV2Ui();
ui.state.fee = fee;
for (const asset of V2_ASSETS) {
  S.asset = ui.state.asset = asset;
  assert.ok(line().startsWith(`You get | ≈ 498.1512 ${asset.symbol} private | Value shown after the 0.1% exit fee.\n`), line());
  assert.ok(line().includes(`\nFee | 0.1 ${asset.symbol}\n`));
  assert.ok(line().includes(`unused ${asset.symbol} goes back to your Ethereum address as a refund or credit`));
  S.tab = 'receive';
  assert.ok(line().startsWith(`You get | ≈ 498.1512 ${asset.symbol} private | Value shown after the 0.1% exit fee, before any relay tip.`), line());
  assert.match(line(), /\nFee \| 0\.1 /);
  S.tab = 'deposit';
  ui.render({ root });
  const text = root.querySelector('.v2-fee').textContent;
  // the row keeps one short line (the fee is added on top of what lands private); the full refund wording sits behind the fee's (i)
  assert.ok(text.includes('added on top'), text);
}
const tac = fee.assets[1];
// Round only the displayed fee, keeping the wait on a separate line.
S.asset = V2_ASSETS[1];
fee.assets[1] = { ...tac, tip: '20221212', depositFee: undefined };
for (S.tab of ['deposit', 'receive']) {
  assert.match(line(), /\nFee \| 0\.202 TAC\nLands in \| usual wait \| A block takes it in, usually within 40 minutes\./);
}
fee.assets[1] = tac;
for (S.tab of ['deposit', 'receive']) {
  amount = 10035099n; // one share remains, but its exit value rounds down to zero
  assert.match(line(), /^You get \| too small to show/);
  amount = 10035100n;
  assert.match(line(), /^You get \| ≈ 0\.00000001 TAC private/);
  amount = 10000000000n;
  assert.match(line(), /^You get \| ≈ 99\.5502 TAC/);
  fee.assets[1] = { ...tac, shares: undefined };
  assert.match(line(), /^You get \| estimate unavailable/);
  fee.assets[1] = tac;
}
S.tab = 'receive';
amount = 0n;
assert.equal(line(), 'Fee | 0.1 TAC\nLands in | usual wait | A block takes it in, usually within 40 minutes.');
S.tab = 'deposit';
amount = 500000000n;
S.rate = 125n * 10n ** 16n; // 5 ETH buys 4 wstETH before fees
S.asset = V2_ASSETS[0];
S.yield = true;
assert.match(line(), /^You get \| ≈ 3\.9 wstETH private/);
assert.match(line(), /unused wstETH/);
S.yield = false;
amount = 50000000000n;
S.asset = V2_ASSETS[1];
S.swap = true;
assert.match(line(), /^You pay \| ETH quote\nAny change \| back to your wallet \| .*unused TAC goes back.*\nFee \| 0\.1 TAC, added on top\nLands in \| usual wait \| A block takes it in, usually within 40 minutes\. 500 TAC lands private\. If never picked up, it is returned in TAC after 7 days\./);
S.swap = false;
amount = 1n;
assert.doesNotMatch(line(), /refund/);
amount = 50000000000n;
for (S.tab of ['receive', 'send', 'withdraw']) assert.doesNotMatch(line(), /refund/);
ui.state.mode = 'send';
ui.state.asset = V2_ASSETS[1];
ui.render();
assert.match(root.querySelector('.v2-fee b').textContent, /0\.1 TAC/);
assert.doesNotMatch(root.textContent, /refund/);

const list = document.getElementById('sfc-acts');
for (const [kind, state] of [['deposit', 'landed'], ['deposit', 'waiting'], ['deposit', 'reclaimable'], ['send', 'landed']]) {
  S.view = { rows: [{ id: 'x', asset: 2, units: '1', kind, state }] };
  paintActs();
  if (kind === 'deposit' && state === 'landed') {
    assert.match(list.textContent, /Done.*Anything unused goes back to the refund address, or is kept there as a credit/);
    assert.doesNotMatch(list.textContent, /your Ethereum address/);
  } else assert.doesNotMatch(list.textContent, /refund address/);
}

// Several deposits of one coin at the same point are one row; one at another point, or of another coin, keeps its own. The row stays in its element as they land.
const dep = (id, state, units, asset = 1) => ({ id, asset, units, kind: 'deposit', state, at: 1, txHash: '0x' + id.repeat(64) });
S.view = { rows: [dep('a', 'waiting', '9900000'), dep('b', 'waiting', '9950000'), dep('c', 'sent', '9950000'), dep('d', 'waiting', '100000000', 2)] };
paintActs();
assert.equal(list.children.length, 3);
const joined = list.children[0];
assert.match(joined.textContent, /2 deposits\+0\.1985 ETH/);
assert.equal(joined.querySelectorAll('.sfc-more a').length, 2);
assert.equal(joined.querySelector('[data-dismiss]'), null);
S.view = { rows: ['a', 'b', 'c'].map((id) => dep(id, 'landed', '9900000')) };
paintActs();
assert.equal(list.children.length, 1);
assert.equal(list.children[0], joined);
assert.match(joined.textContent, /3 deposits\+0\.297 ETH.*Done/);
assert.equal(joined.textContent.match(/Anything unused/g).length, 1);
assert.equal(joined.querySelector('[data-dismiss]').dataset.dismiss, 'a b c');
