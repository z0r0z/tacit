// The fee limit is a share of the amount (5%, or the coin's floor) with no fixed ceiling: a fixed one would lock every spend out when gas is dear.
// So a fee that is a large part of what moves must be SAID as such where the reader confirms it: the confirm sheet of the one-file page and the
// confirm text of the Starfish card give it as a share of the amount once it is 1% or more.   node --test tests/starfish-fee-share.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { feeShare } = await import('../dapp/starfish/wallet/starfish-v2.js');
const { spendRows } = await import('../build/tacit-v2-dapp/src/review.js');

const E = 100_000_000n;   // one coin, in value units (8 decimals)
const row = (out, name) => out.rows.find((r) => r[0] === name)?.[1];

test('a fee under 1% of the amount has no share; from 1% it is given to a tenth of a percent', () => {
  assert.equal(feeShare(99n, 10_000n), '');
  assert.equal(feeShare(100n, 10_000n), '1%');
  assert.equal(feeShare(350n, 10_000n), '3.5%');
  assert.equal(feeShare(5n * E, 100n * E), '5%');
  assert.equal(feeShare(25n, 10n), '250%');            // a fee larger than a small amount (under the coin's floor): said, not hidden
  assert.equal(feeShare(String(350n), String(10_000n)), '3.5%');
  for (const [f, a] of [[0n, 10n], [10n, 0n], [-1n, 10n], ['x', 10n], [null, 10n], [10n, undefined]]) assert.equal(feeShare(f, a), '');
});

test('the confirm sheet says a large fee as a share: 5 ETH on a 100 ETH deposit reads "5% of what lands"', () => {
  const dep = spendRows({ kind: 'deposit', asset: 'ETH', lands: String(100n * E), fee: String(5n * E), amount: String(105n * E) });
  assert.equal(row(dep, 'Fee'), '5 ETH, added on top (5% of what lands)');
  // an ordinary fee on an ordinary amount: the figure alone
  const small = spendRows({ kind: 'deposit', asset: 'ETH', lands: String(2n * E), fee: '70000', amount: String(2n * E + 70000n) });
  assert.equal(row(small, 'Fee'), '0.0007 ETH, added on top');
  // Max (the fee is part of what is sent)
  assert.match(row(spendRows({ kind: 'deposit', asset: 'TAC', amount: String(600n * E), fee: String(24n * E) }), 'Fee'), /^24 TAC, part of what you send \(4% of it\)$/);
});

test('a private send, a withdrawal and a deposit address moved in say it too', () => {
  const TO = '0x' + 'ab'.repeat(20);
  assert.equal(row(spendRows({ kind: 'send', asset: 'DAI', amount: String(40n * E), fee: String(2n * E), recipient: 'tacit2:x' }), 'Fee'), '2 DAI (5% of the amount)');
  assert.equal(row(spendRows({ kind: 'send', asset: 'DAI', amount: String(4000n * E), fee: String(2n * E), recipient: 'tacit2:x' }), 'Fee'), '2 DAI');
  assert.equal(row(spendRows({ kind: 'send', exit: true, asset: 'ETH', amount: String(E), fee: String(E / 40n), recipient: TO }), 'Fee'), '0.025 ETH from your private balance (2.5% of the amount)');
  assert.equal(row(spendRows({ kind: 'complete-box', asset: 'ETH', amount: String(3n * E / 100n), fee: '94200' }), 'Fee'), '0.000942 ETH, part of it (3.1% of it)');
});

test('the Starfish card\'s confirm text gives the share beside its fee line', () => {
  const src = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  assert.match(src, /import \{[^}]*\bfeeShare\b[^}]*\} from '\/starfish\/wallet\/starfish-v2\.js/);
  assert.match(src, /const part = info\.fee != null && info\.amount != null \? feeShare\(info\.fee, info\.amount\) : '';\n\s*lines\.push\(`Fee: \$\{v\(info\.fee\)\}\$\{part \? ` \(\$\{part\} of the amount\)` : ''\}`\);/);
});
