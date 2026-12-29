// A private send to the wallet's own address moves nothing out, and a name can be that address without looking like it: both confirm texts say so.
//   node --test tests/starfish-self-send.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../dapp/starfish/${p}`, import.meta.url), 'utf8');

test('the wallet marks a send to its own address, from the address the recipient resolved to', () => {
  const src = read('wallet/starfish-v2-wallet.js');
  assert.match(src, /const self = !typed && shortAddressMatches\(wallet\.shortAddress\(\), resolved \|\| raw\);/);
  assert.match(src, /\.\.\.\(self \? \{ self: true \} : \{\}\),/);
});

test('the card and the wallet page both say so before anything is proven', () => {
  assert.match(read('card.js'), /if \(info\.self\) lines\.push\('', `This is your own private address\..*use Withdraw\.`\);/);
  assert.match(read('wallet/starfish-v2.js'), /if \(i\.self\) lines\.push\('', `This is your own private address\..*your 0x address instead\.`\);/);
});
