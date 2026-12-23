// Asking for another NFT collection to be sold in the shop (dapp/shop/collection-requests.js): the calls against `cast calldata`, decoding a request's state, and
// what the contract says when it refuses.
//   node --test tests/collection-requests.test.mjs
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { COLLECTION_REQUESTS, REVIEW_WINDOW, MAX_MEMO, memoBytes, memoTooLong, requestData, requestWithPermitData, reclaimData, feeData, requestsData, shopAllowedData, shopOpenData,
  supportsErc721Data, decodeRequest, decodeBool, decodeWord, reclaimableIn, requestRefusal, isAddress, sameAddress } from '../dapp/shop/collection-requests.js';

const G = Object.fromEntries(readFileSync(new URL('./fixtures/collection-requests-calldata.txt', import.meta.url), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(' ')));
const COLL = '0x3333333333333333333333333333333333333333';
const MEMO = memoBytes('hello');

test('calldata matches cast for every call', () => {
  assert.equal(requestData(COLL, MEMO), G.request);
  assert.equal(requestWithPermitData(COLL, MEMO, { deadline: 1800003600, v: 28, r: '0x' + '11'.repeat(32), s: '0x' + '22'.repeat(32) }), G.requestWithPermit);
  assert.equal(reclaimData(COLL), G.reclaim);
  assert.equal(feeData(), G.fee);
  assert.equal(requestsData(COLL), G.requests);
  assert.equal(shopAllowedData(COLL), G.allowed);
  assert.equal(shopOpenData(), G.open);
  assert.equal(supportsErc721Data(), G.supportsInterface);
});

test('a memo is UTF-8 bytes, and the 512-byte cap is checked the way the contract checks it', () => {
  assert.equal(memoBytes('hello'), '68656c6c6f');
  assert.equal(memoBytes(''), '');
  assert.equal(memoTooLong('a'.repeat(MAX_MEMO)), false);
  assert.equal(memoTooLong('a'.repeat(MAX_MEMO + 1)), true);
  assert.equal(memoTooLong('\u{1F600}'.repeat(129)), true, '129 emoji (4 bytes each) is over 512 bytes, even though it is 129 characters');
});

test('decodeRequest reads the four plain words requests(address) returns', () => {
  const requester = '0x4444444444444444444444444444444444444444';
  const w = (hex) => hex.replace(/^0x/, '').padStart(64, '0');
  const hex = '0x' + w(requester) + w('5'.repeat(1)) + w('1') + w((1000n * 10n ** 18n).toString(16));
  assert.deepEqual(decodeRequest(hex), { requester, at: 5, state: 'pending', paid: 1000n * 10n ** 18n });
  assert.equal(decodeRequest('0x' + '0'.repeat(256)).state, 'none');
  assert.equal(decodeRequest('0x'), null, 'a return too short to hold four words is not guessed at');
});

test('decodeBool and decodeWord read the first word a plain view call returns', () => {
  assert.equal(decodeBool('0x' + '0'.repeat(63) + '1'), true);
  assert.equal(decodeBool('0x' + '0'.repeat(64)), false);
  assert.equal(decodeWord('0x' + '3e8'.padStart(64, '0')), 1000n);
});

test('reclaimableIn counts down the 90-day review window, 0 once it has passed', () => {
  const now = 1_800_000_000;
  assert.equal(reclaimableIn(now - REVIEW_WINDOW, now), 0);
  assert.equal(reclaimableIn(now - REVIEW_WINDOW + 10, now), 10);
  assert.equal(reclaimableIn(now, now), REVIEW_WINDOW);
});

test('requestRefusal reads the contract\'s own errors', () => {
  assert.equal(requestRefusal('0x6a4648d7'), 'The shop already sells that collection.');
  assert.equal(requestRefusal('0x965f8d94' + '00'.repeat(32)), 'A request for that collection is already open.');
  assert.equal(requestRefusal('0xdeadbeef'), null);
  assert.equal(requestRefusal(undefined), null);
});

test('address helpers', () => {
  assert.ok(isAddress(COLLECTION_REQUESTS));
  assert.ok(sameAddress(COLL, COLL.toUpperCase().replace('0X', '0x')));
  assert.ok(!sameAddress(COLL, COLLECTION_REQUESTS));
  assert.ok(!isAddress('not-an-address'));
});
