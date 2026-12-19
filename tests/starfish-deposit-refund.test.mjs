// Exercise the card quote, verified activity and full wallet without a provider.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from './_jsdom.mjs';
import { createV2Ui, feeShown, formatValue, V2_ASSETS } from '../dapp/starfish/wallet/starfish-v2.js';

const src = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
const part = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
const { document } = new JSDOM('<ul id="sfc-acts"></ul><main></main>').window;
const fee = { assets: V2_ASSETS.map(a => ({ asset: a.id, least: '1000', tip: '10000000', fee: '10000000' })) };
const S = { tab: 'deposit', root: {}, fee, asset: V2_ASSETS[1], rate: 10n ** 18n };
let amount = 50000000000n;
const { line, paintActs } = runInNewContext(part('const KINDS =', 'function balanceRow(') +
  part('const fmt =', 'function feeStop(') + ';({ line, paintActs })', {
  S, V2_ASSETS, feeShown, formatValue, document, $: id => document.getElementById(id),
  setInterval() {}, WAIT: 'usual wait', typed: () => amount, available: () => null,
  zapping: () => S.yield, swapping: () => S.swap, swapLine: () => 'ETH quote',
  landing: () => S.yield ? V2_ASSETS[3] : S.asset, box: () => ({ units: amount }),
});
const root = document.querySelector('main');
const ui = createV2Ui();
ui.state.fee = fee;
for (const asset of V2_ASSETS) {
  S.asset = ui.state.asset = asset;
  assert.ok(line().startsWith(`≈ 499.9 ${asset.symbol} lands private\nfee 0.1 ${asset.symbol}`));
  assert.ok(line().includes(`unused ${asset.symbol} goes back to your Ethereum address as a refund or credit`));
  ui.render({ root });
  const text = root.querySelector('.v2-fee').textContent;
  assert.ok(text.includes(`refunds any unused ${asset.symbol} to your Ethereum address`));
  assert.match(text, /If the transfer fails, the contract records a credit/);
}
S.asset = V2_ASSETS[0];
S.yield = true;
assert.match(line(), /unused wstETH/);
S.yield = false;
S.asset = V2_ASSETS[1];
S.swap = true;
assert.match(line(), /500 TAC lands private\nfee 0.1 TAC, added on top.*\nETH quote\n.*unused TAC/);
S.swap = false;
amount = 1n;
assert.doesNotMatch(line(), /refund/);
amount = 50000000000n;
for (S.tab of ['receive', 'send', 'withdraw']) assert.doesNotMatch(line(), /refund/);
ui.state.mode = 'send';
ui.state.asset = V2_ASSETS[1];
ui.render();
assert.match(root.querySelector('.v2-fee b').textContent, /0\.10001 TAC/);
assert.doesNotMatch(root.textContent, /refund/);

const list = document.getElementById('sfc-acts');
for (const [kind, state] of [['deposit', 'landed'], ['deposit', 'waiting'], ['deposit', 'reclaimable'], ['send', 'landed']]) {
  S.view = { rows: [{ id: 'x', asset: 2, units: '1', kind, state }] };
  paintActs();
  if (kind === 'deposit' && state === 'landed') {
    assert.match(list.textContent, /Done.*TAC payment can be change.*refund address.*records a credit there/);
    assert.doesNotMatch(list.textContent, /your Ethereum address/);
  } else assert.doesNotMatch(list.textContent, /refund address/);
}
