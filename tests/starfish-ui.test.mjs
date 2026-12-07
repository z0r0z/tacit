import assert from 'node:assert/strict';
import {
  V2_ASSETS, V2_CONTRACTS, classifyRecipient, formatUnits, isWholeV2Address, parseUnits, shortV2Address,
} from '../dapp/starfish-v2.js';

assert.deepEqual(V2_ASSETS.map((a) => a.symbol), ['ETH', 'TAC', 'DAI', 'wstETH']);
assert.equal(V2_CONTRACTS.chain, '0x0000000000000c9e1d42cbd694a1dd3715e22d83');
assert.equal(formatUnits(parseUnits('1.234567', 18), 18, 6), '1.234567');
assert.equal(formatUnits(parseUnits('0.000010', 18), 18, 6), '0.00001');
assert.throws(() => parseUnits('1.0000000000000000001', 18), /decimal places/);

const short = `tacit2:${'ab'.repeat(32)}`;
const whole = `tacit2:${'cd'.repeat(1254)}`;
assert.equal(shortV2Address(short), short);
assert.equal(isWholeV2Address(whole), true);
assert.equal(classifyRecipient(short).kind, 'v2-short');
assert.equal(classifyRecipient(whole).kind, 'v2-whole');
assert.equal(classifyRecipient('tacit1abc').kind, 'tacit1');
assert.equal(classifyRecipient('st:eth:0xabc').kind, 'stealth');
assert.equal(classifyRecipient('0x0000000000000000000000000000000000000001').kind, 'ethereum');
assert.equal(classifyRecipient('alice.wei').kind, 'name');
assert.equal(classifyRecipient('not a recipient').kind, 'unknown');

console.log('starfish UI: all passed');
