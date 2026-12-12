#!/usr/bin/env node
// The community lane has the wallet sign one fixed text. The page refuses any other text the queue sends back, most of all the
// text that derives a Tacit wallet from a signature.
import assert from 'node:assert/strict';
import { communityMessageOk, proveCommunity } from '../dapp/praxis/community.js';
import { identityMessage } from '../dapp/identity-message.js';

const good = ['Tacit Praxis community lane', 'This signature proves community participation only. It cannot move funds.', 'Queue: 7', 'Nonce: abc123', 'Expires: 2026-12-12T20:00:00.000Z'].join('\n');
let n = 0; const ok = (m) => { n++; console.log('  ok', m); };

assert.equal(communityMessageOk(good), true); ok('the lane\'s own text passes');
assert.equal(communityMessageOk(identityMessage({ netName: 'mainnet' })), false); ok('the wallet-derivation text is refused');
assert.equal(communityMessageOk(good + '\nsign me'), false); ok('extra lines are refused');
assert.equal(communityMessageOk(good.replace('only.', 'only. Also')), false); ok('changed wording is refused');
assert.equal(communityMessageOk('x'.repeat(20) + good), false); ok('a prefix before the text is refused');
assert.equal(communityMessageOk(null), false); assert.equal(communityMessageOk({ toString: () => good }), false); ok('a non-string is refused');

// End to end: a queue that answers with the identity text is never put to the wallet.
let signed = false, posts = 0;
globalThis.fetch = async () => { posts++; return { ok: true, json: async () => ({ message: identityMessage({ netName: 'mainnet' }) }) }; };
globalThis.ethereum = { request: async () => { signed = true; return '0x'; } };
await assert.rejects(() => proveCommunity('tok', '0x' + '11'.repeat(20)), /nothing was signed/);
assert.equal(signed, false); assert.equal(posts, 1); ok('the wallet is never asked, and nothing is posted back');

console.log(`praxis-community-message: all ${n} checks passed`);
