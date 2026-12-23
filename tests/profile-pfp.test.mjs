// A wallet's profile picture (worker/src/profile-pfp.js): who may set one, what the chain must show, replays, the token that spares a second signature, and what is shown.
//   node --test tests/profile-pfp.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as secp from '@noble/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { makePfpStore, pfpMessage } from '../worker/src/profile-pfp.js';
import { NFT_SETS } from '../worker/src/nft-holdings.js';

secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
const enc = (s) => new TextEncoder().encode(s);
const addrOf = (priv) => '0x' + bytesToHex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(12));
const sign = (priv, message) => {
  const m = enc(message), d = keccak_256(concatBytes(enc(`\x19Ethereum Signed Message:\n${m.length}`), m));
  const s = secp.sign(d, priv);
  return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16);
};
const recover = (message, sigHex) => {
  const sig = sigHex.replace(/^0x/, ''), m = enc(message), d = keccak_256(concatBytes(enc(`\x19Ethereum Signed Message:\n${m.length}`), m));
  let v = parseInt(sig.slice(128, 130), 16); if (v >= 27) v -= 27;
  const pub = secp.Signature.fromCompact(sig.slice(0, 128)).addRecoveryBit(v).recoverPublicKey(d).toRawBytes(false).slice(1);
  return '0x' + bytesToHex(keccak_256(pub).slice(12));
};

const ZOMBI = NFT_SETS[0].address, ZORGZ = NFT_SETS[1].address;
const priv = hexToBytes('11'.repeat(32)), me = addrOf(priv), other = addrOf(hexToBytes('22'.repeat(32)));
const T0 = 1_800_000_000;

function setup({ holders = {}, index = {} } = {}) {
  const kv = new Map(), clock = { t: T0 };
  const deps = {
    kv: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } },
    sets: NFT_SETS, recover,
    ownerOf: async (c, id) => holders[`${c}:${id}`] ?? null,
    heldBy: async (c, id, who) => (index.down ? null : (index[`${c}:${id}`] ?? holders[`${c}:${id}`]) === who),
    sha256hex: async (t) => bytesToHex(sha256(enc(t))), randomToken: (() => { let n = 0; return () => (n++).toString(16).padStart(64, 'a'); })(),
    now: () => clock.t,
  };
  return { store: makePfpStore(deps), kv, clock, holders, index };
}
const req = (pic, at, extra = {}) => ({ owner: me, collection: pic?.c ?? null, tokenId: pic?.id ?? null, at, ...extra });
const signed = (pic, at) => req(pic, at, { sig: sign(priv, pfpMessage(me, pic, at)) });

test('a wallet that holds the card sets it with one signature, and is shown', async () => {
  const { store, holders } = setup(); holders[`${ZOMBI}:266`] = me;
  const r = await store.set(signed({ c: ZOMBI, id: '266' }, T0));
  assert.equal(r.ok, true); assert.match(r.token, /^[0-9a]{64}$/);
  assert.deepEqual(await store.get([me]), { [me]: { c: ZOMBI, id: '266' } });
});

test('a card the wallet does not hold, a signature from another key, and a card outside the collections are refused', async () => {
  const { store, holders } = setup(); holders[`${ZOMBI}:5`] = other; holders[`${ZOMBI}:6`] = me;
  assert.match((await store.set(signed({ c: ZOMBI, id: '5' }, T0))).error, /not in this wallet/);
  const stolen = { ...req({ c: ZOMBI, id: '6' }, T0), sig: sign(hexToBytes('22'.repeat(32)), pfpMessage(me, { c: ZOMBI, id: '6' }, T0)) };
  assert.match((await store.set(stolen)).error, /another address/);
  assert.match((await store.set(signed({ c: '0x' + '9'.repeat(40), id: '1' }, T0))).error, /not a card this site shows/);
  assert.match((await store.set(signed({ c: ZOMBI, id: '99999' }, T0))).error, /not a card this site shows/);
  assert.match((await store.set(signed({ c: ZORGZ, id: '10000' }, T0))).error, /not a card this site shows/);
  assert.match((await store.set(req({ c: ZOMBI, id: '6' }, T0))).error, /signature is needed/);
  assert.match((await store.set(req({ c: ZOMBI, id: '6' }, T0, { sig: '0x12' }))).error, /could not be read/);
  assert.deepEqual(await store.get([me]), {}, 'nothing was set');
});

test('a message cannot be sent again, nor one with the wrong time', async () => {
  const { store, holders, clock } = setup(); holders[`${ZORGZ}:7`] = me;
  const first = signed({ c: ZORGZ, id: '7' }, T0);
  assert.equal((await store.set(first)).ok, true);
  clock.t += 5;
  assert.match((await store.set(first)).error, /older request/, 'the same signed message again');
  assert.match((await store.set(signed({ c: ZORGZ, id: '7' }, T0 + 5000))).error, /time is off/);
  assert.match((await store.set(signed({ c: ZORGZ, id: '7' }, T0 - 5000))).error, /time is off/);
});

test('the signature is over the card named: another card cannot ride on it', async () => {
  const { store, holders } = setup(); holders[`${ZOMBI}:1`] = me; holders[`${ZOMBI}:2`] = me;
  const s = sign(priv, pfpMessage(me, { c: ZOMBI, id: '1' }, T0));
  assert.match((await store.set({ ...req({ c: ZOMBI, id: '2' }, T0), sig: s })).error, /another address/);
  assert.match((await store.set({ ...req({ c: ZOMBI, id: '1' }, T0 + 1), sig: s })).error, /another address/, 'nor a later time');
});

test('the token spares the second signature, moves only between cards held, and takes the picture down', async () => {
  const { store, holders, clock } = setup(); holders[`${ZOMBI}:1`] = me; holders[`${ZOMBI}:2`] = me; holders[`${ZOMBI}:3`] = other;
  const { token } = await store.set(signed({ c: ZOMBI, id: '1' }, T0));
  clock.t += 10;
  assert.equal((await store.set(req({ c: ZOMBI, id: '2' }, T0 + 10, { token }))).ok, true, 'a change with the token');
  assert.deepEqual((await store.get([me]))[me], { c: ZOMBI, id: '2' });
  assert.match((await store.set(req({ c: ZOMBI, id: '3' }, T0 + 11, { token }))).error, /not in this wallet/, 'a token does not name a card the chain does not show in the wallet');
  assert.match((await store.set(req({ c: ZOMBI, id: '1' }, T0 + 12, { token: 'b'.repeat(64) }))).error, /not this wallet/, 'a wrong token');
  assert.match((await store.set({ ...req({ c: ZOMBI, id: '1' }, T0 + 13), token })).error ?? '', /^$/, 'a right token again');
  assert.equal((await store.set(req(null, T0 + 14, { token }))).ok, true, 'taking it down');
  assert.deepEqual(await store.get([me]), {});
  assert.equal((await store.set(req({ c: ZOMBI, id: '2' }, T0 + 15, { token }))).ok, true, 'and setting one again');
});

test('a new signature ends the old token', async () => {
  const { store, holders, clock } = setup(); holders[`${ZOMBI}:1`] = me;
  const { token } = await store.set(signed({ c: ZOMBI, id: '1' }, T0));
  clock.t += 10;
  const second = await store.set(signed({ c: ZOMBI, id: '1' }, T0 + 10));
  assert.notEqual(second.token, token);
  assert.match((await store.set(req({ c: ZOMBI, id: '1' }, T0 + 11, { token }))).error, /not this wallet/);
});

test('a card sold or moved away is no longer shown; an index that cannot answer shows nothing', async () => {
  const { store, holders, index } = setup(); holders[`${ZOMBI}:1`] = me;
  await store.set(signed({ c: ZOMBI, id: '1' }, T0));
  assert.deepEqual(Object.keys(await store.get([me])), [me]);
  index[`${ZOMBI}:1`] = other;
  assert.deepEqual(await store.get([me]), {}, 'moved to another wallet');
  delete index[`${ZOMBI}:1`]; index.down = true;
  assert.deepEqual(await store.get([me]), {}, 'the index is not read yet');
});

test('a lookup takes at most sixty distinct addresses, lowercased, and ignores what is not an address', async () => {
  const { store } = setup();
  const many = Array.from({ length: 80 }, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'));
  const calls = [];
  const s2 = makePfpStore({ kv: { get: async (k) => { calls.push(k); return null; }, put: async () => {} }, sets: NFT_SETS, recover, ownerOf: async () => null, heldBy: async () => null, sha256hex: async () => '', randomToken: () => '' });
  assert.deepEqual(await s2.get([...many, 'nope', ME_UPPER()]), {});
  assert.equal(calls.length, 60);
  void store;
  function ME_UPPER() { return me.toUpperCase().replace('0X', '0x'); }
});

import { readFileSync } from 'node:fs';
import { cardMeta } from '../worker/src/nft-meta.js';
test('the page builds the very text the server checks the signature against', () => {
  const src = readFileSync(new URL('../dapp/pfp.js', import.meta.url), 'utf8');
  const body = /export function pfpMessage\(owner, pic, at\) \{([\s\S]*?)\n\}/.exec(src)[1];
  const page = new Function('lc', `return function (owner, pic, at) {${body}\n}`)((s) => String(s || '').toLowerCase());
  for (const pic of [{ c: ZOMBI, id: '266' }, { c: ZORGZ.toUpperCase().replace('0X', '0x'), id: '0' }, { c: ZOMBI, id: '1000411' }, null]) {
    assert.equal(page(me.toUpperCase().replace('0X', '0x'), pic, 1800000123), pfpMessage(me, pic, 1800000123));
  }
});

test('card metadata: a data: image and bounded text are kept; a fetched image, bad json or a non-data uri are not', () => {
  const uri = (o) => 'data:application/json;base64,' + Buffer.from(JSON.stringify(o)).toString('base64');
  const m = cardMeta(uri({ name: 'Zombi #1', description: 'x'.repeat(5000), image: 'data:image/svg+xml;base64,PHN2Zy8+', attributes: [{ trait_type: 'Era', value: 'Genesis' }, { trait_type: 'Tier', value: 3 }, { trait_type: 'Bad', value: { a: 1 } }, null] }));
  assert.equal(m.name, 'Zombi #1'); assert.equal(m.description.length, 1000);
  assert.deepEqual(m.attributes, [{ trait_type: 'Era', value: 'Genesis' }, { trait_type: 'Tier', value: 3 }]);
  assert.equal(cardMeta(uri({ image: 'https://evil.example/x.png' })), null);
  assert.equal(cardMeta(uri({ image: 'data:text/html;base64,PHNjcmlwdD4=' })), null);
  assert.equal(cardMeta('https://example.com/1.json'), null); assert.equal(cardMeta('data:application/json;base64,!!!'), null);
});
