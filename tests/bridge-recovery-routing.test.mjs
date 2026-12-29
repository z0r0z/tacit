// Exercise both recovery forms with the same replies, without a wallet or network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function handler(path, start, end) {
  const text = readFileSync(new URL('../dapp/' + path, import.meta.url), 'utf8');
  const from = text.indexOf(start), to = text.indexOf(end, from);
  assert.ok(from >= 0 && to > from, path);
  return text.slice(from, to);
}

const id = 'ab'.repeat(32);
let code, pending;
const ux = { async recoverFromTxid() {
  await pending;
  throw Object.assign(new Error('lookup failed'), { code });
} };
const input = () => ({ value: '', addEventListener(name, fn) { this['on' + name] = fn; } });
const tx = input(), amount = input(), find = {}, row = { hidden: true }, status = {};
const fields = { '#br-find': find, '#br-txid': tx, '#br-ramt': amount, '#br-amtrow': row, '#br-fstatus': status };
const say = (el, message) => { el.textContent = message; };
runInNewContext(handler('front/tac.js', "const find = $('#br-find')", '\n}'), {
  $: key => fields[key], busy: (_, fn) => fn({ say, fail: say }), say, brFail: e => e.message,
  brUx: () => ux, walletPriv: () => null, clearField: el => { el.value = ''; }, parseUnits: BigInt,
});
tx.value = id;
code = 'NOT_BURN_DEPOSIT';
await find.onclick();
assert.match(status.textContent, /Bitcoin → Notes/);
assert.ok(row.hidden);
// keep() replays input events after restoring the sheet's status and fields.
const restored = { detail: { restored: true } };
tx.oninput(restored);
assert.match(status.textContent, /Bitcoin → Notes/);
code = 'BURN_AMOUNT_REQUIRED';
await find.onclick();
assert.match(status.textContent, /exact TAC amount/);
assert.ok(!row.hidden);
amount.value = '10';
tx.oninput(restored);
assert.match(status.textContent, /exact TAC amount/);
assert.equal(amount.value, '10');
assert.ok(!row.hidden);
tx.value = 'cd'.repeat(32);
tx.oninput();
assert.ok(row.hidden && !amount.value && !status.textContent);
let release;
pending = new Promise(resolve => { release = resolve; });
const lookup = find.onclick();
tx.value = id;
tx.oninput();
release();
await lookup;
assert.ok(row.hidden && !status.textContent, 'a late reply cannot prompt for the previous id');

const button = input();
const classic = { btn: button, txid: tx, amount, status };
runInNewContext(handler('tacit.js', "const resumeBtn = section.querySelector('[data-burndep-resume-btn]')", '\n}'), {
  section: { querySelector: s => classic[s.slice('[data-burndep-resume-'.length, -1)] },
  ux, wallet: {}, ensurePrivkey: async () => {}, CANONICAL_TAC_ASSET_ID_HEX: '', getAssetMeta: () => null,
  parseAssetAmount: BigInt, fmtAssetAmount: String, _renderHoldingsUnifiedStrip: () => {},
  _poolUxSingleton: () => ({ addBridgeAmountHint() {}, balance: async () => ({ notes: [] }) }),
});
await button.onclick();
assert.match(status.textContent, /exact TAC amount/);
code = 'NOT_BURN_DEPOSIT';
await button.onclick();
assert.match(status.textContent, /Holdings.*Recover bid wallets/);
code = 'BURN_AMOUNT_REQUIRED';
pending = new Promise(resolve => { release = resolve; });
const classicLookup = button.onclick();
tx.value = 'ef'.repeat(32);
tx.oninput();
assert.equal(status.textContent, '');
release();
await classicLookup;
assert.equal(status.textContent, '', 'Classic ignores a late prompt for the previous id');
tx.value = '';
tx.oninput();
amount.value = '10';
await button.onclick();
assert.match(status.textContent, /No bridged note of exactly 10 TAC/);
console.log('Bridge recovery form checks passed');
