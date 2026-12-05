// The keepers' wallets the monitor watches (src/lib/keeper-wallets.js): what each one's next send needs and how long it lasts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keeperList, keeperVerdict, KEEPERS_MAINNET } from '../src/lib/keeper-wallets.js';

const gwei = (n) => BigInt(Math.round(n * 1e9));
const eth = (n) => BigInt(Math.round(n * 1e18));
const recorder = KEEPERS_MAINNET.find((k) => /oracle/.test(k.name));

test('the recorder the night it ran dry: it could not pay its next send', () => {
  // 0.000076 ETH, a 1.73 gwei base fee
  const v = keeperVerdict(recorder, { balance: eth(0.000076), baseFee: gwei(1.73), tip: gwei(0.01) });
  assert.equal(v.level, 'critical');
  assert.match(v.msg, /next send/);
});

test('the recorder just topped up a little: a few hours left is critical, a day or so is a warning, more is fine', () => {
  const at = { baseFee: gwei(1.44), tip: gwei(0.01) };
  assert.equal(keeperVerdict(recorder, { balance: eth(0.0044), ...at }).level, 'critical', 'about 1.5 hours');
  assert.equal(keeperVerdict(recorder, { balance: eth(0.05), ...at }).level, 'warning', 'about 17 hours');
  const ok = keeperVerdict(recorder, { balance: eth(0.5), ...at });
  assert.equal(ok.level, 'ok');
  assert.ok(ok.hours > 24 * 5 && ok.hours < 24 * 8, `${ok.hours} hours`);
});

test('KEEPER_WALLETS adds, replaces, ignores what does not read, and can turn the check off', () => {
  const a = '0x' + '11'.repeat(20);
  assert.equal(keeperList('off').length, 0);
  const l = keeperList(`scanner:${a}:250000:5, junk, x:0x12:1:1`);
  assert.equal(l.length, KEEPERS_MAINNET.length + 1);
  assert.deepEqual(l.at(-1), { name: 'scanner', address: a, gas: 250000, perDay: 5 });
  const r = keeperList(`recorder:${recorder.address.toLowerCase()}:300000:100`);
  assert.equal(r.length, KEEPERS_MAINNET.length);
  assert.equal(r.find((k) => k.address.toLowerCase() === recorder.address.toLowerCase()).perDay, 100);
});
