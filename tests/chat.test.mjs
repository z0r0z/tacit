// node tests/chat.test.mjs — real signatures and worker routes, no RPCs or external storage.
import assert from 'node:assert/strict';
import * as secp from '@noble/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import worker from '../worker/src/index.js';
import { chatMessage, modMessage, CHAT_LIMIT } from '../dapp/chat/message.js';

const db = new Map();
const env = {
  REGISTRY_KV: {
    async get(k) { return db.get(k); },
    async put(k, value, options) {
      // Posts expire after a day; the block list is kept.
      assert.equal(options?.expirationTtl, k === 'chat:public:mod:v1' ? undefined : 86400);
      db.set(k, value);
    },
  },
};
const url = 'https://api.tacit.finance/chat';
const request = (method = 'GET', body, query = '', headers) =>
  worker.fetch(new Request(url + query, { method, body, headers }), env, {});
const post = data => request('POST', JSON.stringify(data));
async function signed(key, text, signedAt = Date.now()) {
  const pub = secp.getPublicKey(key, false).slice(1);
  const account = '0x' + Buffer.from(keccak_256(pub).slice(-20)).toString('hex');
  const fields = { account, text, signedAt };
  const message = chatMessage(fields);
  const digest = keccak_256(Buffer.from('\x19Ethereum Signed Message:\n' + Buffer.byteLength(message) + message));
  const sig = await secp.signAsync(digest, key);
  return { ...fields, signature: '0x' + sig.toCompactHex() + (sig.recovery + 27).toString(16) };
}

assert.equal((await request('OPTIONS')).status, 204);
assert.equal((await request('DELETE')).status, 405);
assert.deepEqual((await (await request()).json()).posts, []);
assert.equal((await request('POST', '{')).status, 400);
assert.equal((await request('POST', 'x'.repeat(4097))).status, 413);

const a = await signed(1n, 'hello 🌘'), b = await signed(2n, 'hi\n<em>everyone</em>'), c = await signed(3n, 'gm');
for (const text of ['', ' ', 'x'.repeat(CHAT_LIMIT + 1), 'a\n'.repeat(6) + 'a', 'bad\u202etext']) {
  assert.equal((await post({ ...a, text })).status, 400);
}
assert.equal((await post({ ...a, text: 'edited' })).status, 403);
assert.equal((await post({ ...a, account: b.account })).status, 403);
assert.equal((await post({ ...a, signedAt: a.signedAt - 1 })).status, 403);
assert.equal((await post({ ...a, signature: '0x00' })).status, 403);
assert.equal((await post(await signed(1n, 'old', Date.now() - 121000))).status, 400);
assert.equal((await post(await signed(1n, 'future', Date.now() + 60000))).status, 400);

const sent = await Promise.all([a, b, c, a].map(post));
assert.deepEqual(sent.map(r => r.status).sort(), [201, 201, 201, 409]);
assert.equal((await post(await signed(1n, 'too fast', a.signedAt + 1))).status, 429);
const feed = await request();
assert.equal(feed.headers.get('cache-control'), 'no-store');
const { version, posts } = await feed.json();
assert.equal(posts.length, 3);
for (const { account, text } of [a, b, c]) assert.equal(posts.find(p => p.account === account).text, text);
assert.ok(posts.every((p, i) => !('signature' in p) && (!i || p.at > posts[i - 1].at)));
assert.deepEqual(await (await request('GET', undefined, '?v=' + version)).json(), { version });

// Seed a full room, then let its oldest entry age out of the signature window.
const key = [...db.keys()][0];
const full = Array.from({ length: 100 }, (_, i) => ({ ...posts[0], at: Date.now() - 10000 + i }));
db.set(key, JSON.stringify(full));
const next = await signed(4n, 'next');
assert.equal((await post(next)).status, 429);
full[0].at -= 200000;
db.set(key, JSON.stringify(full));
assert.equal((await post(next)).status, 201);
assert.equal((await (await request()).json()).posts.length, 100);
db.set(key, JSON.stringify([{ ...posts[0], at: Date.now() - 86400001 }, posts[1]]));
assert.deepEqual((await (await request()).json()).posts, [posts[1]]);

db.clear();
const boss = await signed(9n, 'boss');
env.CHAT_MODERATOR = boss.account;
async function act(key, action, target, signedAt) {
  const { account, signature } = await signed(key, 'x'); void account; void signature;
  const fields = { action, target, signedAt };
  const message = modMessage(fields);
  const sig = await secp.signAsync(keccak_256(Buffer.from('\x19Ethereum Signed Message:\n' + Buffer.byteLength(message) + message)), key);
  return request('POST', JSON.stringify({ ...fields, signature: '0x' + sig.toCompactHex() + (sig.recovery + 27).toString(16) }), '/mod');
}
const read = async (q = '') => (await request('GET', undefined, q)).json();
for (const p of [await signed(1n, 'one'), await signed(2n, 'two'), await signed(3n, 'three')]) assert.equal((await post(p)).status, 201);
let room = await read();
const t = Date.now();
assert.equal((await act(1n, 'remove', String(room.posts[1].at), t)).status, 403);
assert.equal((await act(9n, 'remove', String(room.posts[1].at), t)).status, 200);
let after = await read('?v=' + room.version);
assert.deepEqual(after.posts.map(p => p.text), ['one', 'three']);
assert.equal((await act(9n, 'remove', String(room.posts[0].at), t)).status, 409);
assert.equal((await act(9n, 'block', boss.account, t + 1)).status, 400);
assert.equal((await act(9n, 'block', a.account, t + 2)).status, 200);
after = await read();
assert.deepEqual([after.posts.map(p => p.text), after.blocked], [['three'], [a.account]]);
assert.equal((await post(await signed(1n, 'again', Date.now() + 1))).status, 403);
assert.equal((await act(9n, 'unblock', a.account, t + 3)).status, 200);
assert.equal((await post(await signed(1n, 'back', Date.now() + 2))).status, 201);
delete env.CHAT_MODERATOR;
assert.equal((await act(9n, 'block', b.account, t + 4)).status, 403);

const limited = () => request('POST', '{}', '', { 'CF-Connecting-IP': '192.0.2.1' });
for (let i = 0; i < 6; i++) assert.equal((await limited()).status, 400);
assert.equal((await limited()).status, 429);
console.log('chat: public reads, three signers, replay, validation, limits, expiry and moderation passed');
