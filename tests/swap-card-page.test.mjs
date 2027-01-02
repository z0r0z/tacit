// The swap card (dapp/swap/card.js) as a person uses it: an amount typed while the page is still reading stays, Max with "Swap privately" leaves what the button asks for, a name two
// tokens share opens neither, and a private swap leaves no amount in the address bar. The real card in jsdom over a stand-in chain (tests/lib/swap-card.mjs).
//   node --test tests/swap-card-page.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openCard, sleep, until, word } from './lib/swap-card.mjs';

const ROUTE = '0x00000065e3e51af95d330fb6932ca3e87912c554', AMM = '0x00000000e36c7ec997cc59dcda9e03673b448119', ZROUTER = '0x000000000000fb114709235f1ccbffb925f600e4', ONE = 10n ** 18n;
let late = 1500, balance = 10n * ONE;
const p = await openCard({ url: 'https://tacit.finance/swap?from=ETH&to=cUSD&amt=0.1', balance: () => balance, call: async (to, data) => {
  // (the route contract is read late, as on a slow line)
  if (to === ROUTE) { await sleep(late); return '0x' + word(BigInt(AMM)); }
  if (to === AMM) return '0x' + word(BigInt('0x' + data.slice(10 + 64 * 3, 10 + 64 * 4)) * 3000n);
  if (to === ZROUTER) return '0x' + word(32) + word(1) + word(32) + word(32) + word(3000n * ONE);
  if (data.startsWith('0x70a08231')) return '0x' + word(0);
  return null;
} });
after(() => { setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref?.(); });
const { $, card, type, go } = p;

test('an amount typed while the page still reads is the one on the card, and the one sent', async () => {
  card.load(new URLSearchParams('from=ETH&to=cUSD&amt=0.1'));
  assert.ok(await until(() => $('#amt').value === '0.1'), 'the link fills in its amount');
  await sleep(300);
  type('#amt', '1');
  await sleep(late + 400);   // (the late read has come in)
  $('#get-where').click(); await sleep(60);
  assert.equal($('#amt').value, '1');
  assert.ok(await until(() => !go().disabled), go().textContent);
  go().click();
  assert.ok(await until(() => p.sent.length), p.said());
  assert.equal(p.sent[0].value, ONE);
  late = 0;
  assert.ok(await until(() => !/Working/.test(go().textContent)));
});

test('Max with "Swap privately" on leaves the network fee its button asks for', async () => {
  balance = ONE;
  card.load(new URLSearchParams('from=ETH&to=USDC'));
  await sleep(500);
  $('#max').click(); await sleep(100);
  const plain = Number($('#amt').value);
  type('#amt', ''); $('#hop-on').click(); await sleep(100);
  $('#max').click(); await sleep(200);
  const priv = Number($('#amt').value);
  assert.ok(priv > 0.99 && priv < plain, `${priv} of 1 ETH, and ${plain} in public`);
  assert.doesNotMatch(go().textContent, /Not enough ETH/);
});

test('a private swap leaves no amount in the address bar', async () => {
  type('#amt', '0.1234'); await sleep(200);
  assert.match(p.bar(), /private=swap/);
  assert.doesNotMatch(p.bar(), /amt=/);
  $('#hop-on').click(); await sleep(200);
  assert.match(p.bar(), /amt=0\.1234/, 'a public one still does');
  type('#amt', '');
});

test('the address typed for a private swap goes with the switch: nothing public is paid to it from this wallet', async () => {
  const FRESH = '0x' + '22'.repeat(20);
  $('#hop-on').click(); await sleep(50);
  type('#to-in', FRESH); await sleep(100);
  assert.equal($('#to-in').value, FRESH);
  $('#hop-on').click(); await sleep(100);
  assert.equal($('#to-in').value, '');
  type('#amt', '0.5'); await sleep(300);
  assert.doesNotMatch(go().textContent, /0x2222/);
  type('#amt', '');
});

test('a link to a name two listed tokens share opens neither and says why; a name of one token opens it', async () => {
  for (const [to, sym] of [['USDC', 'USDC'], ['usdt', 'USDT'], ['DAI', 'DAI'], ['PEPE', 'PEPE']]) {
    card.load(new URLSearchParams(`from=ETH&to=${to}&amt=0.1`));
    assert.ok(await until(() => $('#get-coin').textContent.startsWith(sym), 4000), `${to}: ${$('#get-coin').textContent}`);
  }
  for (const to of ['LIT', 'LCX', 'U']) {
    card.load(new URLSearchParams(`from=ETH&to=${to}&amt=0.1`));
    assert.ok(await until(() => /More than one token goes by that name/.test($('.act').textContent), 4000), `${to}: ${$('.act').textContent.slice(0, 160)}`);
    assert.equal($('#amt').value, '', 'and no amount is filled in for it');
  }
});
