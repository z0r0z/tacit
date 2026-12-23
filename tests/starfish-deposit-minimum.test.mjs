// Offline replay of the public beta /fee at height 193 (2026-12-19), numeric fields only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from './_jsdom.mjs';
import { VIRTUAL } from '../dapp/starfish/tracker-core.js';
import { directAvailable, feeShown, formatValue, V2_ALPHA, V2_ASSETS } from '../dapp/starfish/wallet/starfish-v2.js';
import { initSync, AssetTerms } from '../dapp/starfish/wallet/tacit_wallet_v2.js';

const assets = [
  { asset: 1, pool: '6113617363', shares: '6070104696', tip: '21243', depositFee: '21113' },
  { asset: 2, pool: '35503837841820', shares: '35499369521564', tip: '20221212', depositFee: '20238906' },
  { asset: 3, pool: '5744768853341', shares: '5743147057369', tip: '31106125', depositFee: '31128473' },
  { asset: 4, pool: '1684248067', shares: '1669569808', tip: '16979', depositFee: '16848' },
];
initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const src = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
const part = (from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
const { window } = new JSDOM('<form id="sfc-form"><button id="sfc-go"></button><button type="button" id="sfc-direct"></button></form>');
const $ = id => window.document.getElementById(id);
const S = { root: {}, tab: 'deposit', fee: { assets } };
let amount, calls = 0, cap = null;
const V2_CONTRACTS = { swapZap: true };
const { paint, depositEstimate } = runInNewContext(
  part('function depositEstimate(', '// TAC from Tacit V1') +
  part('const stableOutPick =', 'const outKey =') + part('function directOn()', 'async function go(') +
  'function paint() { const t = S.tab, b = null;\n' + part("const go = $('sfc-go')", "const bal = $('sfc-bal')") + '}\n' +
  part("$('sfc-form').addEventListener('submit'", "window.addEventListener('tacit:evm-accounts'") +
  ';({ paint, depositEstimate })', { V2_CONTRACTS, V2_ALPHA, directAvailable,
    $, S, VIRTUAL, feeShown, formatValue, capStop: () => cap, go: () => calls++,
    typed: () => amount, zapping: () => S.yield, swapping: () => S.swap,
    landing: () => S.yield ? V2_ASSETS[3] : S.asset,
  });

function check(n, disabled) {
  amount = n;
  paint();
  assert.equal($('sfc-go').disabled, disabled, String(n));
  assert.equal($('sfc-direct').hidden, !S.root || !['send', 'withdraw'].includes(S.tab), S.tab);
  const before = calls;
  // Dispatch directly too, since disabled buttons suppress normal clicks.
  const event = new window.Event('submit', { cancelable: true });
  $('sfc-form').dispatchEvent(event);
  assert.ok(event.defaultPrevented);
  assert.equal(calls - before, disabled ? 0 : 1);
}
for (const f of assets) {
  S.asset = V2_ASSETS[f.asset - 1];
  const terms = new AssetTerms(f.asset, BigInt(f.pool), BigInt(f.shares));
  const fee = terms.feeForTip(BigInt(f.tip), false);
  assert.equal(fee, BigInt(f.depositFee));
  const value = n => {
    const bought = terms.bought(n, 25n);
    return bought > fee ? terms.paidOut(bought - fee) : 0n;
  };
  let lo = BigInt(f.tip), hi = 50000000000n;
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if (value(mid) > 0n) hi = mid;
    else lo = mid;
  }
  assert.equal(value(lo), 0n);
  assert.ok(value(hi) > 0n);
  for (const n of [lo, hi, 50000000000n]) assert.equal(depositEstimate(n, f), value(n));
  check(lo, true);
  assert.equal($('sfc-go').textContent, 'Increase deposit amount');
  check(hi, false);
  if (f.asset === 4) {
    S.asset = V2_ASSETS[0]; S.yield = true; S.rate = 2n * 10n ** 18n;
    // Compare the card with the wallet sizing loop using real WASM terms.
    const tip = BigInt(f.tip);
    function stakeValue(gross) {
      const want = gross - tip;
      if (want <= 0n) return 0n;
      if (!V2_CONTRACTS.swapZap) return value(want);
      let funded = want + terms.paidOut(fee);
      for (let k = 0; k < 8 && value(funded) < want; k++) funded += want - value(funded) + 1n;
      return value(funded);
    }
    for (const swapZap of [false, true]) {
      V2_CONTRACTS.swapZap = swapZap;
      for (let n = tip; n <= tip + 128n; n++) {
        assert.equal(depositEstimate(n, f, true), stakeValue(n));
      }
      const first = swapZap ? 16985n : hi + tip;
      assert.equal(stakeValue(first - 1n), 0n);
      assert.ok(stakeValue(first) > 0n);
      check(2n * first - 1n, true);
      check(2n * first, false);
      check(2n * 17039n, !swapZap);
      assert.equal(depositEstimate(400000000n, f, true), stakeValue(400000000n));
    }
    check(1n, true); // less than one wstETH unit after conversion
    assert.equal($('sfc-go').textContent, 'Increase deposit amount');
    S.fee = { assets: [{ asset: 4, tip: '100' }] };
    check(100n, true);
    assert.equal($('sfc-go').textContent, 'Minimum 0.0000021 ETH');
    S.rate = null;
    check(100n, false);
    S.fee = { assets };
    S.yield = false;
  }
  terms.free();
}
S.asset = V2_ASSETS[1];
const small = BigInt(assets[1].tip) + 1n;
S.root = null;
check(small, false);
S.root = {};
S.swap = true;
check(small, false);
S.swap = false;
for (S.tab of ['receive', 'send', 'withdraw']) check(small, false);
S.tab = 'deposit';
S.fee = { assets: [{ asset: 2, tip: '1' }] };
check(small, false);
check(1n, true);
S.fee = null;
// A fresh quote can arrive after the last paint. Block and repaint on submit.
check(small, false);
S.fee = { assets };
const before = calls;
$('sfc-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
assert.equal(calls, before);
assert.equal($('sfc-go').disabled, true);
assert.equal($('sfc-go').textContent, 'Increase deposit amount');
check(small, true);
cap = 'Pool full';
paint();
assert.equal($('sfc-go').textContent, cap);
