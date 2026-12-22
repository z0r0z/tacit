import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(root, 'dapp/front/main.js'), 'utf8');

assert.match(app, /const dashId = \(\) => \(S\.key \|\| S\.wallet \?/,
  'the dashboard must be available to either an unlocked Tacit key or a connected wallet');
assert.match(app, /const worth = dashWorth\(items\)/,
  'the portfolio total must be computed whenever the dashboard is available');
assert.doesNotMatch(app, /const worth = (k|S\.key[^ ]*) \? dashWorth\(items\)/,
  'the total must not be restricted to private-key sessions');
assert.match(app, /const masked = !!summary && HMH\.balanceHidden;\s*button\.hidden = !summary && !\(worth\?\.all > 0\)/,
  'the header can show a positive public-wallet total without a signed-in mobile summary');

console.log('portfolio total gate: public-wallet aggregate enabled');
