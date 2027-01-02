// A send whose answer never comes back is paid once. The leader took it, the road lost the answer: it shows as unanswered, locks the next send, is asked about by the name a
// leader gives it (the SHA-256 of its bytes), and goes on from what the leader says. One the leader does not have goes again by itself only while it is fresh.
//   node --test tests/starfish-lost-answer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createHash } from 'node:crypto';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
let store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
const lostOnTheRoad = () => { throw Object.assign(new Error('The private request may still have reached the relay.'), { routeDown: true }); };
let leader, posts;
(globalThis.__tacitV2 ||= {}).routeFetch = async (url, init) => {
  if (String(url).includes('/receipt/')) return leader.receipt(String(url).split('/receipt/')[1]);
  if (String(url).endsWith('/spend')) { posts.push(JSON.parse(init.body).payload); return leader.spend(); }
  return reply(404, {});
};
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const T = wm.__test;
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
wm.configureV2Wallet({ chainId: 1, read: async () => '0x' + word(0), readEach: async () => ['0x' + word(0), '0x' + word(0)], txStatus: async () => null });
const wallet = { shortAddress: () => 'feed' };
const rows = () => JSON.parse(store.get('tacit-v2-pending:feed') || '[]');
const acts = () => JSON.parse(store.get('tacit-v2-activity:feed') || '[]');
// the posted bytes of a spend: no deposit, one note in, one note out (what the activity list tells it by)
const made = (() => { const p = new Uint8Array(900); p.fill(3, 65 + 3 * 32, 65 + 4 * 32); p.fill(5, 65 + 5 * 32, 65 + 6 * 32); return p; })();
const payload = '0x' + Buffer.from(made).toString('hex'), name = createHash('sha256').update(made).digest('hex');
const post = () => T.announce({ payload: () => made }, { short: 'feed', pending: { asset: 1, amount: '100', recipient: '0x' + 'dd'.repeat(20), kind: 'send' }, activity: { kind: 'withdraw', asset: 1, units: '100' }, postDelayMs: 1, postWindowMs: 20 }, false);
const shown = () => acts().map((r) => [r.id, T.standing({ ...r, state: 'waiting' }, rows().find((p) => p.id === r.id)).state]);
const later = (ms) => ({ now: Date.now() + ms });
const fresh = () => { store = new Map(); posts = []; leader = { receipt: () => reply(404, {}), spend: lostOnTheRoad }; };

test('the answer is lost: it is said that it may have gone, it has a row, and the next send is turned away', async () => {
  fresh();
  const e = await post().then(() => null, (x) => x);
  assert.equal(e.unanswered, true);
  assert.equal(e.id, name, 'the page is given the name it goes by');
  assert.match(e.message, /may or may not have gone out/);
  assert.deepEqual(rows().map((r) => [r.id, r.status, r.unanswered, r.posting, r.payload]), [[name, 'unsent', true, false, payload]]);
  assert.deepEqual(shown(), [[name, 'unanswered']]);
  leader.receipt = lostOnTheRoad;
  await assert.rejects(T.clearToSpend(wallet), /no answer from the leader yet/);
  assert.equal(posts.length, 1, 'nothing more was posted');
  await T.clearToSpend(wallet, { direct: true });   // ("Skip leaders" sees to it itself: it posts that very spend)
});

test('the leader had taken it: the row goes on as any waiting one, under the same name, and the lock stays until its block', async () => {
  fresh();
  await post().catch(() => {});
  const asked = [];
  leader = { receipt: (id) => { asked.push(id); return reply(200, { id, status: 'queued' }); }, spend: () => assert.fail('not posted again') };
  await assert.rejects(T.clearToSpend(wallet), /still landing/);
  assert.deepEqual(asked, [name]);
  assert.deepEqual(rows().map((r) => [r.id, r.status, r.unanswered]), [[name, 'queued', false]]);
  assert.deepEqual(shown(), [[name, 'waiting']]);
});

test('the leader never had it: the same bytes go again by themselves while it is fresh, and are taken', async () => {
  fresh();
  await post().catch(() => {});
  leader.spend = () => reply(200, { id: name, status: 'queued' });
  await T.reconcilePending(wallet);
  assert.deepEqual(posts, [payload, payload], 'the same spend, never another');
  assert.deepEqual(shown(), [[name, 'waiting']]);
});

test('the leader never had it and it is old: it does not go by itself, its row says it did not go, and the next send is free', async () => {
  fresh();
  await post().catch(() => {});
  const told = (x) => rows().map((r) => r.unanswered).join() === String(x);
  // (what was signed for it stays good for five minutes: until those are over it may still land)
  await T.reconcilePending(wallet, later(5 * 60_000 + 1_000));
  assert.ok(told(true));
  await T.reconcilePending(wallet, later(5 * 60_000 + 31_000));
  assert.ok(told(false));
  assert.equal(posts.length, 1);
  assert.deepEqual(shown(), [[name, 'unsent']]);
  await T.clearToSpend(wallet);
  for (const h of [1, 24]) await T.reconcilePending(wallet, later(h * 3_600_000));
  assert.equal(posts.length, 1, 'never by itself from here');
  // asked for by its owner: no answer again is not known again
  await T.resendNow(wallet, name);
  assert.equal(posts.length, 2);
  assert.deepEqual(shown(), [[name, 'unanswered']]);
  leader.spend = () => reply(200, { id: name, status: 'queued' });
  await T.resendNow(wallet, name);
  assert.deepEqual(shown(), [[name, 'waiting']]);
});

test('a post that may still be on the road is given the time its envelope is good for before "the leader does not have it" counts', async () => {
  fresh();
  await post().catch(() => {});
  const key = 'tacit-v2-pending:feed';
  store.set(key, JSON.stringify(rows().map((r) => ({ ...r, acceptedAt: Date.now() - 6 * 60_000, lostAt: Date.now() - 20_000 }))));
  await T.reconcilePending(wallet);
  assert.deepEqual(shown(), [[name, 'unanswered']]);
  await T.reconcilePending(wallet, later(300_000));
  assert.deepEqual(shown(), [[name, 'unanswered']]);
  await T.reconcilePending(wallet, later(311_000));
  assert.deepEqual(shown(), [[name, 'unsent']]);
  assert.equal(posts.length, 1);
});

test('the leader refuses it when it goes again: said as refused, and the next send is free', async () => {
  fresh();
  await post().catch(() => {});
  leader.spend = () => reply(400, { error: 'a note it spends, or its deposit, is spent' });
  await T.reconcilePending(wallet);
  assert.deepEqual(shown(), [[name, 'refused']]);
  await T.clearToSpend(wallet);
});

test('a page closed while it was sending: the next one shows the spend and asks about it', async () => {
  fresh();
  const cut = { id: 'local:cut', kind: 'send', payload, short: 'feed', status: 'unsent', posting: true, unanswered: true, act: { kind: 'send', asset: 1, units: '100' } };
  store.set('tacit-v2-pending:feed', JSON.stringify([{ ...cut, acceptedAt: Date.now() - 30 * 60_000 }]));
  leader.receipt = lostOnTheRoad;
  await T.reconcilePending(wallet);
  assert.deepEqual(shown(), [[name, 'unanswered']], 'the leader cannot be asked yet');
  leader.receipt = (id) => reply(200, { id, status: 'queued' });
  await T.reconcilePending(wallet);
  assert.deepEqual(shown(), [[name, 'waiting']]);
  assert.equal(posts.length, 0);
});

test('a send posted to Ethereum waits for a block, whatever its leader says of it', () => {
  const posted = { kind: 'send', forcedTx: '0x12', forcedAt: Date.now() };
  for (const p of [{ ...posted, status: 'refused', refusedAt: 1 }, { ...posted, status: 'unsent', unanswered: true }, { ...posted, status: 'queued', leader: 'restarting' }]) assert.equal(T.standing({ kind: 'send', state: 'waiting' }, p).state, 'waiting');
  assert.equal(T.standing({ kind: 'send', state: 'waiting' }, { ...posted, forcedOutcome: 'reverted', status: 'refused', refusedAt: 1 }).state, 'refused');
});
