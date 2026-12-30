// node tests/chat.test.mjs — real signatures and worker routes, no RPCs or external storage.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as secp from '@noble/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import worker, { CANONICAL_TAC_ASSET_ID_HEX } from '../worker/src/index.js';
import { bpRangeAggProve } from './bulletproofs.mjs';
import { signSchnorr } from './composition.mjs';
import { actionMessage, modMessage, revokeMessage, sessionMessage, CHAT_GATE_DOMAIN, CHAT_LIMIT, CHAT_IMAGE_MAX, CHAT_SESSION_MS } from '../dapp/chat/message.js';

const db = new Map();
// who holds what is read from the chain in production; here it is a list
const holders = { has: () => true };
const env = {
  CHAT_ELIGIBLE: async (_env, account) => holders.has(account),
  REGISTRY_KV: {
    async get(k) { return db.get(k); },
    async delete(k) { db.delete(k); },
    async put(k, value, options) {
      // Posts and pictures expire after a day; the block list is kept.
      assert.equal(options?.expirationTtl, k === 'chat:public:mod:v1' || k === 'chat:nonce-secret' ? undefined : k.startsWith('chat:revoked:') ? 8 * 86400 : k.startsWith('chat:link') ? 30 * 86400 : 86400);
      db.set(k, value);
    },
  },
};
const call = (path = '', init) => worker.fetch(new Request('https://api.tacit.finance/chat' + path, init), env, {});
const read = async (q = '') => (await call(q)).json();
const send = (body, path = '') => call(path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });

const addr = (k) => '0x' + Buffer.from(keccak_256(secp.getPublicKey(k, false).slice(1)).slice(-20)).toString('hex');
async function sign(k, message) {
  const s = await secp.signAsync(keccak_256(Buffer.from('\x19Ethereum Signed Message:\n' + Buffer.byteLength(message) + message)), k);
  return '0x' + s.toCompactHex() + (s.recovery + 27).toString(16);
}
// a wallet (key n) with a chat key (n + 1000) it signed in
async function user(n, lasts = CHAT_SESSION_MS, given) {
  const account = addr(n), priv = n + 1000n, key = addr(priv);
  const { nonce, issuedAt } = given || await (await call('/nonce')).json();
  const expires = issuedAt + lasts;
  const auth = await sign(n, sessionMessage({ account, key, nonce, issuedAt, expires }, keccak_256));
  return { account, priv, key, nonce, expires, auth };
}
async function action(u, type, fields = {}, image = null, signedAt = Date.now()) {
  const signed = { type, account: u.account, signedAt, ...fields };
  const hash = image ? createHash('sha256').update(image).digest('hex') : '';
  return { ...signed, ...(image && { image: image.toString('base64') }), key: u.key, nonce: u.nonce, expires: u.expires, auth: u.auth,
    sig: await sign(u.priv, actionMessage({ ...signed, image: hash })) };
}
const status = async (body, path) => (await send(body, path)).status;
let clock = Date.now() - 60000;
const post = async (u, text, extra = {}, image = null) => status(await action(u, 'post', { text, ...extra }, image, clock += 3000), '');

assert.equal((await call('', { method: 'OPTIONS' })).status, 204);
assert.equal((await call('', { method: 'DELETE' })).status, 405);
assert.deepEqual((await read()).posts, []);
assert.equal((await send('{')).status, 400);
assert.equal((await send('x'.repeat(6e6))).status, 413);

// signing in: only the wallet can name a key, only that key can act, and it runs out
const alice = await user(1n), bob = await user(2n), carol = await user(3n);
const good = await action(alice, 'post', { text: 'hello 🌘' });
// the nonce is the server's: one it did not give, or one moved to a later time, is refused
assert.match((await (await call('/nonce')).json()).nonce, /^[0-9]{13}[0-9a-f]{32}$/);
for (const given of [{ nonce: (Date.now() + 86400000) + alice.nonce.slice(13), issuedAt: Date.now() + 86400000 }, { nonce: Date.now() + 'a'.repeat(32), issuedAt: Date.now() }]) {
  assert.equal(await status(await action(await user(1n, CHAT_SESSION_MS, given), 'post', { text: 'made up' })), 401);
}
assert.equal(await status({ ...good, account: bob.account }), 401);
assert.equal(await status({ ...good, key: bob.key }), 401);
assert.equal(await status({ ...good, expires: good.expires + 1 }), 401);
assert.equal(await status(await action(await user(1n, -1), 'post', { text: 'late' })), 401);
assert.equal(await status(await action(await user(1n, CHAT_SESSION_MS * 2), 'post', { text: 'forever' })), 401);
assert.equal(await status({ ...good, text: 'edited' }), 403);
assert.equal(await status(await action(alice, 'post', { text: 'old' }, null, Date.now() - 121000)), 400);
for (const text of ['', ' ', 'x'.repeat(CHAT_LIMIT + 1), 'a\n'.repeat(12) + 'a', 'bad\u202etext', '\u200b']) {
  assert.equal(await status(await action(alice, 'post', { text })), 400, JSON.stringify(text));
}
assert.equal(await status(good), 201);
assert.equal(await status(good), 409);

// pictures: known kinds only, kept by their hash, served as a picture and nothing else
const png = Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex');
assert.equal(await post(bob, '', {}, Buffer.from('<svg onload=alert(1)></svg>')), 400);
assert.equal(await post(bob, '', {}, Buffer.from('89504e470d0a1a0a0000000d494844520000ea600000ea60', 'hex')), 400);
assert.equal(await post(bob, '', {}, Buffer.concat([png, Buffer.alloc(CHAT_IMAGE_MAX)])), 413);
assert.equal(await post(bob, '', {}, png), 201);
let { posts, version } = await read();
assert.ok(posts.every((p) => !('auth' in p) && !('sig' in p)));
const shot = posts.at(-1);
assert.deepEqual([shot.img.w, shot.img.h], [16, 16]);
const got = await call('/img/' + shot.img.id);
assert.equal(got.headers.get('content-type'), 'image/png');
assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
assert.deepEqual(Buffer.from(await got.arrayBuffer()), png);
assert.equal((await call('/img/' + '0'.repeat(64))).status, 404);
assert.equal((await call('/img/../x')).status, 405);

// replies, reactions, deleting one's own
assert.equal(await post(carol, 'reply', { reply: posts[0].at }), 201);
const react = async (u, id, emoji, on) => status(await action(u, 'react', { id, emoji, on }));
assert.equal(await react(bob, posts[0].at, '🔥', true), 200);
assert.equal(await react(carol, posts[0].at, '🔥', true), 200);
assert.equal(await react(carol, posts[0].at, '🔥', true), 200);
assert.equal(await react(bob, posts[0].at, '<b>', true), 400);
assert.equal(await react(bob, 1, '🔥', true), 404);
assert.deepEqual((await read()).posts[0].re, { '🔥': [bob.account, carol.account] });
assert.equal(await react(bob, posts[0].at, '🔥', false), 200);
assert.deepEqual((await read()).posts[0].re, { '🔥': [carol.account] });
assert.notEqual((await read('?v=' + version)).version, version);
assert.equal(await status(await action(carol, 'delete', { id: shot.at })), 403);
assert.equal(await status(await action(bob, 'delete', { id: shot.at })), 200);
assert.equal((await call('/img/' + shot.img.id)).status, 404);
({ version } = await read());
assert.deepEqual(await read('?v=' + version), { version });

// the moderator signs with the wallet itself
env.CHAT_MODERATOR = addr(9n);
const act = async (k, a, target, signedAt = Date.now()) => {
  const f = { action: a, target, signedAt };
  return status({ ...f, signature: await sign(k, modMessage(f)) }, '/mod');
};
const t = Date.now() - 100;
assert.equal(await post(bob, '', {}, png), 201);
assert.equal(await act(1n, 'remove', String(posts[0].at), t), 403);
assert.equal(await act(9n, 'block', addr(9n), t), 400);
assert.equal(await act(9n, 'block', bob.account, t + 1), 200);
assert.equal(await act(9n, 'remove', String(posts[0].at), t + 1), 409);
let after = await read();
assert.deepEqual([after.posts.map((p) => p.text), after.blocked], [['hello 🌘', 'reply'], [bob.account]]);
assert.equal((await call('/img/' + shot.img.id)).status, 404);
assert.equal(await post(bob, 'again'), 403);
assert.equal(await react(bob, posts[0].at, '🔥', true), 403);
assert.equal(await act(9n, 'unblock', bob.account, t + 2), 200);
assert.equal(await post(bob, 'back'), 201);
assert.equal(await act(9n, 'remove', String(posts[0].at), t + 3), 200);
assert.deepEqual((await read()).posts.map((p) => p.text), ['reply', 'back']);

// the room the first version kept (posts alone) still reads; the oldest goes past a thousand
const old = Array.from({ length: 1000 }, (_, i) => ({ account: alice.account, text: 'n' + i, signedAt: i, at: Date.now() - 10000 + i }));
db.set('chat:public:v1', JSON.stringify(old));
assert.equal((await read()).posts.length, 100);
assert.equal(await post(carol, 'next'), 201);
assert.equal(JSON.parse(db.get('chat:public:v1')).posts.length, 1000);
// a page is the newest hundred; a reader scrolling back asks from the oldest one held for a hundred more
{
  const first = await read(), older = await read(`?from=${first.posts[0].at}&more=1`);
  assert.deepEqual([first.posts.length, first.earlier, older.posts.length, older.posts.at(-1).text], [100, true, 200, 'next']);
  assert.equal((await read(`?from=${older.posts[0].at}`)).posts[0].at, older.posts[0].at);
  const all = await read(`?from=${old[1].at}&more=1`);
  assert.deepEqual([all.posts.length, all.earlier], [1000, false]);
  // a reply to a post further back brings that post's words with it
  const room = JSON.parse(db.get('chat:public:v1'));
  room.posts.at(-1).reply = room.posts[0].at;
  db.set('chat:public:v1', JSON.stringify(room));
  assert.deepEqual((await read()).quoted.map((p) => p.at), [room.posts[0].at]);
}
db.set('chat:public:v1', JSON.stringify([{ ...old[0], at: Date.now() - 86400001 }, old[1]]));
assert.deepEqual((await read()).posts, [old[1]]);

// one wallet: ten posts in five minutes, and two hundred of the room, its own oldest going first
db.set('chat:public:v1', JSON.stringify([{ account: bob.account, text: 'kept', signedAt: 1, at: Date.now() - 900000 },
  ...Array.from({ length: 200 }, (_, i) => ({ account: carol.account, text: 'c' + i, signedAt: i, at: Date.now() - 600000 + i }))]));
assert.equal(await post(carol, 'c200'), 201);
let mine = JSON.parse(db.get('chat:public:v1')).posts;
assert.deepEqual([mine.length, mine[0].text, mine[1].text], [201, 'kept', 'c1']);
for (let i = 0; i < 9; i++) { db.set('chat:public:v1', JSON.stringify({ ...JSON.parse(db.get('chat:public:v1')), posts: [] })); assert.equal(await post(carol, 'burst' + i), 201); }
assert.equal(await post(carol, 'one too many'), 429);
// a post deleted by its author cannot be sent again
const once = await action(bob, 'post', { text: 'once' });
assert.equal(await status(once), 201);
assert.equal(await status(await action(bob, 'delete', { id: (await read()).posts.at(-1).at })), 200);
assert.equal(await status(once), 409);

// a wallet ends every sign-in it made; the moderator's lasts as long as any
const erin = await user(6n);
assert.equal(await post(erin, 'here'), 201);
const end = { account: erin.account, signedAt: Date.now() };
assert.equal(await status({ ...end, signature: await sign(2n, revokeMessage(end)) }, '/revoke'), 403);
assert.equal(await status({ ...end, signature: await sign(6n, revokeMessage(end)) }, '/revoke'), 200);
assert.equal(await post(erin, 'gone'), 401);
// signed after the wallet ended them, over a nonce asked for before: ended too
assert.equal(await post(await user(6n, CHAT_SESSION_MS, { nonce: erin.nonce, issuedAt: Number(erin.nonce.slice(0, 13)) }), 'saved up'), 401);
await new Promise((r) => setTimeout(r, 5));
db.set('chat:public:v1', JSON.stringify({ ...JSON.parse(db.get('chat:public:v1')), posts: [] }));   // not two posts inside two seconds
assert.equal(await post(await user(6n), 'back'), 201);
db.set('chat:public:v1', JSON.stringify({ ...JSON.parse(db.get('chat:public:v1')), posts: [] }));
assert.equal(await post(await user(9n), 'week'), 201);
assert.equal(await post(await user(9n, 9 * 86400000), 'too long'), 401);

// posting and reacting take a holding; deleting one's own post does not, and the moderator needs none
const dan = await user(4n);
holders.has = (a) => a !== dan.account;
assert.equal(await post(dan, 'let me in'), 403);
assert.equal(await react(dan, (await read()).posts[0].at, '🔥', true), 403);
assert.equal(await status(await action(dan, 'delete', { id: 1 })), 200);
assert.deepEqual(await read('/eligible?account=' + dan.account), { eligible: false });
holders.has = () => null;
assert.equal(await post(await user(5n), 'unread'), 503);
db.set('chat:public:v1', JSON.stringify({ ...JSON.parse(db.get('chat:public:v1')), posts: [] }));
assert.equal(await post(await user(9n, 3600000), 'mod'), 201);
// a Bitcoin proof is signed for one account: unsigned or made-up bytes are refused before anything is read
assert.equal((await send({ account: dan.account, envelope_hex: '00'.repeat(120) }, '/link')).status, 400);
assert.equal((await send({ account: dan.account, envelope_hex: 'zz' }, '/link')).status, 400);

// the proof the classic app builds, signed for `account` (the wire format of tacit.js _buildCeremonyEligibilityEnvelope)
{
  const le = (n, len) => Buffer.from(Array.from({ length: len }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn)));
  const priv = Buffer.alloc(32, 7), pub = Buffer.from(secp.getPublicKey(priv, true));
  const { proof } = bpRangeAggProve([0n], [5n]);
  const attestation = Buffer.concat([Buffer.from([0]), le(100000000n, 8), le(proof.length, 2), Buffer.from(proof)]);
  const body = Buffer.concat([createHash('sha256').update(CHAT_GATE_DOMAIN).digest(), Buffer.from(CANONICAL_TAC_ASSET_ID_HEX, 'hex'), le(0xffffffffn, 4), Buffer.from([1]),
    Buffer.alloc(32, 1), le(0, 4), le(attestation.length, 2), attestation, pub]);
  const signedFor = createHash('sha256').update(Buffer.concat([Buffer.from(CHAT_GATE_DOMAIN + dan.account), body])).digest();
  const envelope = Buffer.concat([body, Buffer.from(signSchnorr(signedFor, priv))]).toString('hex');
  const link = async (account) => (await (await send({ account, envelope_hex: envelope }, '/link')).json()).error;
  assert.match(await link(carol.account), /invalid holder_sig/);
  assert.doesNotMatch(await link(dan.account), /holder_sig|scope_id|threshold/);   // past the signature: the notes are read next, and this one is made up
}

const limited = () => call('', { method: 'POST', body: '{}', headers: { 'CF-Connecting-IP': '192.0.2.1' } });
for (let i = 0; i < 30; i++) assert.equal((await limited()).status, 400);
assert.equal((await limited()).status, 429);
// who is here: said by the chat key, counted by page, forgotten when turned off
holders.has = () => true;
const frank = await user(8n);
const sayHere = async (u, on, priv = u.priv, signedAt = Date.now()) => status({ account: u.account, signedAt, on, key: u.key, nonce: u.nonce, expires: u.expires, auth: u.auth,
  sig: await sign(priv, actionMessage({ type: 'here', account: u.account, signedAt, on })) }, '/here');
assert.equal(await sayHere(frank, true, 2n), 403);
assert.equal(await sayHere(frank, true), 200);
assert.deepEqual(await (await send({ account: frank.account, signedAt: clock += 1, on: true, key: frank.key, nonce: frank.nonce, expires: frank.expires, auth: frank.auth,
  sig: await sign(frank.priv, actionMessage({ type: 'here', account: frank.account, signedAt: clock, on: true })) }, '/here')).json(), { ok: true, listed: true });
let seen = await read('?c=0123456789abcdef');
assert.deepEqual([seen.online, seen.watching], [[frank.account], 1]);
assert.equal((await read('?c=fedcba9876543210')).watching, 2);
assert.equal(await sayHere(frank, false), 200);
// a wallet holding nothing is not listed
const gina = await user(10n);
holders.has = (a) => a !== gina.account;
assert.equal(await sayHere(gina, true), 200);
assert.deepEqual((await read('?c=0123456789abcdef')).online, []);
assert.equal((await read()).online, undefined);
// tipping: the amount typed, in base units, and the token call that pays exactly that to exactly that account
{
  const { parseTac, transferData } = await import('../dapp/chat/tip.js');
  assert.deepEqual([parseTac('10'), parseTac(' 0.5 '), parseTac('1.000000000000000001')], [10n ** 19n, 5n * 10n ** 17n, 10n ** 18n + 1n]);
  for (const bad of ['', '0', '-1', '1e3', '1,000', '.5', '1.0000000000000000001', '10 TAC']) assert.equal(parseTac(bad), null, bad);
  assert.equal(transferData('0x' + 'Ab'.repeat(20), 10n ** 19n), '0xa9059cbb' + '0'.repeat(24) + 'ab'.repeat(20) + (10n ** 19n).toString(16).padStart(64, '0'));
}
// X links: only the post's number leaves this server, and only plain words come back
{
  const { embedsOf } = await import('../dapp/chat/text.js');
  assert.deepEqual(embedsOf('look https://x.com/tacitfi/status/2138333464416174125?Ki=9&s=20'), [{ type: 'x', id: '2138333464416174125' }]);
  assert.deepEqual(embedsOf('https://twitter.com/i/web/status/1234567/photo/1'), [{ type: 'x', id: '1234567' }]);
  for (const no of ['https://x.com/tacitfi', 'https://x.com.evil.example/a/status/1234567', 'https://notx.com/a/status/1234567']) assert.deepEqual(embedsOf(no), [], no);
  const { xPost } = await import('../worker/src/chat.js');
  const answer = { author_name: 'tacit', author_url: 'https://x.com/tacitfi', html: '<blockquote><p lang="en">a &amp; b<br>&lt;img src=x onerror=1&gt; <a href="https://t.co/1">pic.twitter.com/63iB</a></p>&mdash; tacit (@tacitfi) <a href="https://x.com/tacitfi/status/1">December 30, 2026</a></blockquote>\n' };
  assert.deepEqual(xPost(answer), { name: 'tacit', handle: 'tacitfi', text: 'a & b\n<img src=x onerror=1>', media: true, date: 'December 30, 2026' });
  assert.equal(xPost({ html: '<script>' }), null);
  // the short link X puts at the end points at an attachment; one inside the sentence stays
  assert.equal(xPost({ ...answer, html: '<blockquote><p>see https://t.co/mid now <a href="https://t.co/end">https://t.co/end</a></p></blockquote>' }).text, 'see https://t.co/mid now');
  const asked = [];
  env.CHAT_FETCH = async (u) => { asked.push(u); return { ok: true, status: 200, json: async () => answer }; };
  assert.equal((await (await call('/x/2138333464416174125')).json()).handle, 'tacitfi');
  await call('/x/2138333464416174125');
  assert.equal(asked.length, 1, 'kept, not asked twice');
  assert.match(asked[0], /^https:\/\/publish\.x\.com\/oembed\?url=https%3A%2F%2Ftwitter\.com%2Fi%2Fstatus%2F2138333464416174125&/);
  assert.equal((await call('/x/abc')).status, 404);
  delete env.CHAT_FETCH;
}
// every emoji the picker offers can be posted as a reaction, our own mark among them
{
  const { EMOJI } = await import('../dapp/chat/emoji.js');
  const { validEmoji } = await import('../dapp/chat/message.js');
  const bad = EMOJI.flatMap(([, l]) => l).filter((e) => !validEmoji(e.glyph)).map((e) => e.glyph + ' ' + e.names[0]);
  assert.deepEqual(bad, []);
  assert.equal(validEmoji(':other:'), false);
}
// GIF links: two hosts, fixed shapes, and only a picture comes back
{
  const { embedsOf } = await import('../dapp/chat/text.js');
  for (const [link, id] of [['https://giphy.com/gifs/cat-funny-3oriO0OEd9QIDdllqo', 'g/3oriO0OEd9QIDdllqo'], ['https://media1.giphy.com/media/v1.Y2lk/abcDE12345/giphy.gif?cid=1', 'g/abcDE12345'],
    ['https://media.tenor.com/AbC123xyz_AAAAC/gm-coffee.gif', 't/AbC123xyz_AAAAC/gm-coffee.gif']]) assert.deepEqual(embedsOf(link), [{ type: 'gif', id }], link);
  for (const no of ['https://giphy.com.evil.example/gifs/abcde', 'https://evil.example/a.gif', 'https://media.tenor.com/a/b.mp4']) assert.deepEqual(embedsOf(no), [], no);
  const asked = [];
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20)]);
  env.CHAT_FETCH = async (u) => { asked.push(u); return new Response(u.includes('nope') ? '<html>' : gif); };
  const got = await call('/gif/g/abcDE12345');
  assert.deepEqual([got.status, got.headers.get('content-type'), asked[0]], [200, 'image/gif', 'https://i.giphy.com/media/abcDE12345/giphy.gif']);
  assert.equal((await call('/gif/g/nopenope')).status, 502);
  for (const no of ['/gif/g/a', '/gif/x/abcde', '/gif/t/abcdef/..%2F..%2Fx.html']) assert.equal((await call(no)).status, 404, no);
  delete env.CHAT_FETCH;
}
console.log('chat: sign-in, posts, pictures, reactions, deletes, moderation, limits, the holding gate and expiry passed');

// a stranger's Bitcoin proof never pushes another out; a spent one makes room. And one asker cannot make the server read the chain without end.
{
  const { makeChat, imageSize } = await import('../worker/src/chat.js');
  const kv = new Map(), dead = new Set();
  let asked = 0, spendable = 0;
  const chat = makeChat({
    recover: () => null, limit: (_e, _ip, bucket, burst) => ({ ok: bucket !== 'chat-holds' || ++spendable <= burst, retryAfter: 1 }), lock: (_k, fn) => fn(),
    read: (req) => req.text(), json: (body, status) => new Response(JSON.stringify(body), { status }), sha256hex: async () => '0'.repeat(64),
    eligible: async () => { asked++; return true; }, verifyLink: async (_e, pub) => ({ ok: true, pub, outpoints: [] }), linkAlive: async (_e, l) => !dead.has(l.pub), keccak: keccak_256,
  });
  const env2 = { REGISTRY_KV: { get: async (k) => kv.get(k), put: async (k, v) => kv.set(k, v), delete: async (k) => kv.delete(k) } };
  const url = new URL('https://x/chat/link'), victim = addr(20n);
  const link = async (pub) => (await chat(new Request(url, { method: 'POST', body: JSON.stringify({ account: victim, envelope_hex: pub }) }), env2, url, {})).status;
  const proof = (i) => i.toString(16).padStart(2, '0').repeat(100);
  for (let i = 1; i <= 8; i++) assert.equal(await link(proof(i)), 200);
  assert.equal(await link(proof(9)), 409);
  assert.equal(JSON.parse(kv.get('chat:link:' + victim))[0].pub, proof(1));
  dead.add(proof(1));
  assert.equal(await link(proof(9)), 200);
  assert.deepEqual(JSON.parse(kv.get('chat:link:' + victim)).map((l) => l.pub), [2, 3, 4, 5, 6, 7, 8, 9].map(proof));
  for (let i = 100; i < 140; i++) {
    const u = new URL('https://x/chat/eligible?account=' + addr(BigInt(i)));
    await chat(new Request(u), env2, u, {});
  }
  assert.equal(asked, 20);
  // strangers empty the shared allowance: someone already let in is still read again
  {
    let strangers = false, reads = 0;
    const two = makeChat({ recover: () => null, limit: (_e, _ip, bucket) => ({ ok: !(strangers && bucket === 'chat-gate-all'), retryAfter: 1 }), lock: (_k, fn) => fn(),
      read: (req) => req.text(), json: (body, status) => new Response(JSON.stringify(body), { status }), sha256hex: async () => '0'.repeat(64),
      eligible: async () => { reads++; return true; }, verifyLink: async () => ({ ok: false }), linkAlive: async () => true, keccak: keccak_256 });
    const ask = async (who) => { const u = new URL('https://x/chat/eligible?account=' + who); return (await (await two(new Request(u), env2, u, {})).json()).eligible; };
    assert.equal(await ask(addr(30n)), true);
    strangers = true;
    const real = Date.now; Date.now = () => real() + 180000;
    try { assert.deepEqual([await ask(addr(30n)), await ask(addr(31n))], [true, null]); } finally { Date.now = real; }
    assert.equal(reads, 2);
  }
  assert.equal(imageSize(Buffer.from('ffd8ff000010ffc0001108012c019003012200021101031101', 'hex'), 'image/jpeg'), null);
  // a JPEG whose size sits behind a marker that has no length of its own
  const jpeg = Buffer.from('ffd8ff01ffc0001108ea60ea600301220002110103110100', 'hex');
  assert.deepEqual(imageSize(jpeg, 'image/jpeg'), [60000, 60000]);
}

// "/swap" and the like link to the site's own parts; other paths, and paths inside addresses, stay text
const { tokens, sectionHref } = await import('../dapp/chat/text.js');
const paths = (text) => tokens(text).filter(([k]) => k === 'path').map(([, v]) => sectionHref(v));
assert.deepEqual(paths('try /swap and /shop/, or /trade/tac.'), ['/swap/', '/shop/', '/trade/tac/']);
assert.deepEqual(paths('a/swap and/or /etc/passwd /bridge 1/2 https://x.y/swap //swap /../swap'), ['/#/chains']);

// vaults and NFTs: by a short path or the shop's own address, and only those
{
  const { embedsOf, sectionHref: href } = await import('../dapp/chat/text.js');
  const got = (text) => embedsOf(text).map((e) => href(e.type === 'vault' ? '/vault/' + e.kind : `/${e.kind}/${e.id}`));
  assert.deepEqual([embedsOf(' $tac '), embedsOf('price https://tacit.finance/trade/tac/'), embedsOf('/trade/tac')].map((e) => e.map((x) => x.type)), [['tac'], ['tac'], ['tac']]);
  assert.deepEqual(embedsOf('$TAC to $100, see https://tacit.finance/trade/tac/?x=1'), []);
  assert.deepEqual(got('look /vault/zombi and https://tacit.finance/shop/#habit/12'), ['/shop/#zombi/vault', '/shop/#habit/12']);
  assert.deepEqual(got('/vault/zombi https://tacit.finance/shop/#zombi/vault /vault/aeon /vault/habit'), ['/shop/#zombi/vault', '/shop/#aeon/vault']);
  assert.deepEqual(got('/vault /vault/face /swap/1 https://evil.example/shop/#zombi/vault https://tacit.finance/shop/?x=1#zombi/vault http://tacit.finance/shop/#zombi/1 https://tacit.finance/shop/#zombi/vault/buy/1'), []);
}

// ">" lines are words being quoted
const { quoted } = await import('../dapp/chat/text.js');
assert.deepEqual(quoted('> only 20 mins\n>two\nlaughs\na > b'), [[true, 'only 20 mins\ntwo'], [false, 'laughs\na > b']]);

// English and Chinese: which a post is in, and links that stop where Chinese begins
const { languageOf } = await import('../dapp/chat/lang.js');
assert.deepEqual(['天哪。这里可以聊天了', 'My God? We can chat here', 'gm', '/swap https://x.io 0xabc $TAC', 'これは日本語です', '看 https://x.io'].map(languageOf), ['zh', 'en', '', '', '', 'zh']);
assert.deepEqual(tokens('看https://tacit.finance/shop/，很好').filter(([k]) => k === 'url').map(([, v]) => v), ['https://tacit.finance/shop/']);
