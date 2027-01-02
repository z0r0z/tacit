// What a link opens the Starfish card on (dapp/starfish/card.js): the amount typed on the front page's Deposit card, which comes after the #, the part of an address a browser
// does not send; a link made before that, with the amount in the query; a stablecoin; and what is no amount. Real card.js and card markup in jsdom (tests/lib/starfish-card.mjs), a process for each address.
//   node --test tests/starfish-card-link.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url), at = process.argv.indexOf('--open');
if (at > 0) {
  const { open } = await import('./lib/starfish-card.mjs');
  const { $, coin, window } = await open({ query: process.argv[at + 1] });
  console.log('\n@@' + JSON.stringify({ tab: document.querySelector('#sfc-tabs [aria-selected="true"]')?.dataset.tab, coin: coin(), amount: $('sfc-amt').value, address: window.location.search + window.location.hash }));
  process.exit(0);
}
const opened = (query) => new Promise((done, fail) => execFile(process.execPath, [SELF, '--open', query], { timeout: 240_000, maxBuffer: 1 << 24 },
  (err, out, why) => { const line = out.split('\n').find((l) => l.startsWith('@@')); if (line) done(JSON.parse(line.slice(2))); else fail(err || new Error(why || 'nothing came back')); }));

const SECRET = 'A'.repeat(43);
for (const [query, want, name] of [
  ['?asset=eth#amt=0.5', { tab: 'deposit', coin: 'eth', amount: '0.5' }, 'an amount after the # is typed in Deposit'],
  ['?asset=eth&amt=0.5', { tab: 'deposit', coin: 'eth', amount: '0.5' }, 'a link made before, with it in the query, still is'],
  ['?asset=wsteth#amt=1.25', { tab: 'deposit', coin: 'wsteth', amount: '1.25' }, 'on the coin the link names'],
  ['?pay=usdc#amt=25.5', { tab: 'deposit', amount: '25.5' }, 'with a stablecoin to pay in'],
  ['?asset=tac&tab=send#amt=3', { tab: 'deposit', coin: 'tac', amount: '3' }, 'an amount is for Deposit, whatever tab is asked for, as in the query'],
  ['?asset=eth#amt=1e5', { tab: 'deposit', amount: '' }, 'what is no amount is left out'],
  [`?asset=eth#gift=g1.${SECRET}.0&amt=4`, { amount: '' }, 'a gift link\u2019s own part is not read for one'],
]) test(`${query}: ${name}`, { concurrency: true }, async () => {
  const got = await opened(query);
  for (const [k, v] of Object.entries(want)) assert.equal(got[k], v, `${k}: ${JSON.stringify(got)}`);
  if (!query.includes('gift')) assert.equal(got.address, query, 'the address is left as it came, so a reload opens the same');
});
test('the move from V1 takes its amount from the same place', () => {
  const card = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  assert.match(card, /S\.move = true; S\.asset = assetOf\('tac'\);\s*moveAmount = askedAmt;/);
});
