// A leader that is starting answers 503 {"error":"starting","retryAfter":10} (the proxy drops the Retry-After header, so the body carries it).
// The page sends the same bytes again after that wait, for up to about 5 minutes, shows the leader as restarting, and only gives up after that;
// a held deposit a leader could not take yet ("not takeable now") offers "Resend now".
//   node --test tests/starfish-leader-starting.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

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
const STARTING = () => reply(503, { error: 'starting', retryAfter: 10 });
let leader = { receipt: () => reply(404, {}), spend: () => reply(200, { id: 's1', status: 'queued' }) }, bodies = [];
(globalThis.__tacitV2 ||= {}).routeFetch = async (url, init = {}) => {
  if (String(url).includes('/receipt/')) return leader.receipt();
  if (String(url).endsWith('/spend')) { bodies.push(init.body); return leader.spend(); }
  return reply(404, {});
};
const v2 = await import('../dapp/starfish/wallet/starfish-v2.js');
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const T = wm.__test;
wm.configureV2Wallet({ chainId: 1 });
const rows = () => JSON.parse(store.get('tacit-v2-pending:cafe') || '[]');
const spent = { payload: () => new Uint8Array(400).fill(0xab) };

test('a 503 "starting" answer carries retryAfter from its body', async () => {
  leader.spend = STARTING;
  const e = await v2.postV2Spend('0xab').then(() => null, (x) => x);
  assert.equal(e.status, 503);
  assert.equal(e.retryAfter, 10);
  assert.equal(e.nodeReason, 'starting');
});
test('a deposit spend is sent again (same bytes) while the leader is starting, then taken', async () => {
  store = new Map(); bodies = [];
  let n = 0;
  leader.spend = () => (++n <= 2 ? STARTING() : reply(200, { id: 'dep1', status: 'queued' }));
  const stages = [];
  const r = await T.announce(spent, { short: 'cafe', pending: { kind: 'deposit' }, postDelayMs: 1, onStage: (s, i) => stages.push([s, i]) }, false);
  assert.equal(r.id, 'dep1');
  assert.equal(bodies.length, 3);
  assert.ok(bodies.every((b) => b === bodies[0]), 'the same bytes each time');
  assert.equal(stages.filter(([s, i]) => s === 'restarting' && i.before).length, 2, 'shown as restarting while it waits');
  assert.deepEqual(rows().map((x) => x.id), ['dep1']);
});
test('the wait is the leader\'s retryAfter', async () => {
  store = new Map(); bodies = [];
  let n = 0;
  leader.spend = () => (++n === 1 ? reply(503, { error: 'starting', retryAfter: 1 }) : reply(200, { id: 'w1', status: 'queued' }));
  const stages = [], t0 = Date.now();
  await T.announce(spent, { short: 'cafe', pending: { kind: 'send' }, onStage: (s, i) => stages.push([s, i]) }, false);
  assert.ok(Date.now() - t0 >= 950, 'waited about 1 s');
  assert.equal(stages.find(([s]) => s === 'restarting')[1].waitMs, 1000);
});
test('it gives up only after the window, and a deposit then says nothing was sent', async () => {
  store = new Map(); bodies = [];
  leader.spend = STARTING;
  const e = await T.announce(spent, { short: 'cafe', pending: { kind: 'deposit' }, postDelayMs: 5, postWindowMs: 60 }, false).then(() => null, (x) => x);
  assert.ok(e, 'rejected');
  assert.ok(bodies.length >= 3, `kept trying (${bodies.length} sends)`);
  assert.match(String(e.message), /restarting and did not answer in time\. Nothing was sent and nothing was taken/);
  assert.equal(rows().length, 0, 'a deposit keeps no row before its Ethereum transaction');
});
// A leader that refuses a deposit's spend (400) is asked before the Ethereum transaction: nothing was paid, and the card must say so in words a
// reader can act on, with the leader's reason, not "The Starfish node returned 400."
test('a deposit the leader refuses says what the leader said and that nothing was sent, and keeps no row', async () => {
  store = new Map(); bodies = [];
  leader.spend = () => reply(400, { error: 'fee below\n the  floor' });
  const e = await T.announce(spent, { short: 'cafe', pending: { kind: 'deposit' } }, false).then(() => null, (x) => x);
  assert.equal(bodies.length, 1, 'a refusal is not asked again');
  assert.equal(e.message, 'The leader did not take this deposit (it said: "fee below the floor"). Nothing was sent and nothing was taken. Press Deposit again for a fresh one.');
  assert.equal(e.status, 400);
  assert.equal(e.nodeReason, 'fee below\n the  floor');
  assert.equal(rows().length, 0, 'a deposit keeps no row before its Ethereum transaction');
  // a refusal with no reason, or one that is not text, still says nothing was sent
  leader.spend = () => reply(400, { error: { code: 7 } });
  const bare = await T.announce(spent, { short: 'cafe', pending: { kind: 'deposit' } }, false).then(() => null, (x) => x);
  assert.equal(bare.message, 'The leader did not take this deposit. Nothing was sent and nothing was taken. Press Deposit again for a fresh one.');
  // a send says the same, and keeps its row (what "Send it yourself" uses)
  leader.spend = () => reply(400, { error: 'bad proof' });
  const send = await T.announce(spent, { short: 'cafe', pending: { kind: 'send' } }, false).then(() => null, (x) => x);
  assert.equal(send.message, 'The leader did not take this (it said: "bad proof"). Nothing was sent, and nothing left your balance.');
  assert.equal(send.nodeReason, 'bad proof');
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].status, 'refused');
  assert.equal(rows()[0].error, 'bad proof');
  leader.spend = () => reply(200, { id: 's1', status: 'queued' });
});
// A deposit reads the leader's fee and state before it proves anything. With the leader restarting or unreachable at the press, the card must say
// that nothing was started, not "The Starfish node returned 503."
test('a deposit pressed while the leader does not answer says it was not started and nothing was sent', async () => {
  const NO = 'The leader is not answering just now, so this deposit was not started. Nothing was sent and nothing was taken: try again in a minute.';
  for (const status of [502, 503, 504, 429]) {
    const e = await T.leaderRead(Promise.reject(Object.assign(new Error(`The Starfish node returned ${status}.`), { status }))).then(() => null, (x) => x);
    assert.equal(e.message, NO, String(status));
    assert.equal(e.said, true);
    assert.equal(e.status, status);
  }
  // a request the network dropped
  assert.equal((await T.leaderRead(Promise.reject(new TypeError('Failed to fetch'))).then(() => null, (x) => x)).message, NO);
  // anything else is the leader's or the page's own answer, kept as it is
  assert.equal((await T.leaderRead(Promise.reject(Object.assign(new Error('The Starfish node returned 400.'), { status: 400 }))).then(() => null, (x) => x)).message, 'The Starfish node returned 400.');
  assert.equal((await T.leaderRead(Promise.reject(new Error('The private route is not ready for the Starfish node.'))).then(() => null, (x) => x)).message, 'The private route is not ready for the Starfish node.');
  assert.deepEqual(await T.leaderRead(Promise.resolve({ fee: 1 })), { fee: 1 });
  // and through the deposit itself: the leader's fee read is refused with 503 while the chain's own read is still out
  const routeWas = globalThis.__tacitV2.routeFetch;
  globalThis.__tacitV2.routeFetch = async () => STARTING();
  wm.configureV2Wallet({ chainId: 1, owner: '0x' + '12'.repeat(20), read: () => new Promise(() => {}) });
  try {
    const e = await T.deposit({ shortAddress: () => 'cafe' }, 1, 2_000_000n, {}).then(() => null, (x) => x);
    assert.equal(e?.message, NO);
  } finally { globalThis.__tacitV2.routeFetch = routeWas; wm.configureV2Wallet({ chainId: 1, owner: undefined, read: undefined }); }
});
test('a kept row resends on the leader\'s retryAfter, not the 15 s backoff', async () => {
  store = new Map(); bodies = [];
  store.set('tacit-v2-pending:cafe', JSON.stringify([{ id: 'k1', kind: 'deposit', payload: '0x' + 'cd'.repeat(400), acceptedAt: Date.now() - 60_000, status: 'queued', txHash: '0x' + '11'.repeat(32) }]));
  leader = { receipt: () => reply(404, {}), spend: STARTING };
  await T.reconcilePending({ shortAddress: () => 'cafe' });
  const r = rows()[0];
  assert.equal(r.leader, 'restarting');
  assert.ok(r.retryAt > Date.now() + 8_000 && r.retryAt <= Date.now() + 10_000, 'next try in about 10 s');
});
test('a held deposit a leader could not take yet offers "Resend now"', () => {
  const p = { onChain: true, reclaimAt: Math.floor(Date.now() / 1000) + 86_400, receipt: { status: 'refused', error: 'its deposit is not takeable now' } };
  const s = T.standing({ kind: 'deposit', state: 'refused' }, p);
  assert.equal(s.state, 'held');
  assert.equal(s.resendable, true);
  assert.equal(T.standing({ kind: 'deposit', state: 'refused' }, { ...p, receipt: { status: 'refused', error: 'bad proof' } }).resendable, false);
  const prog = { payload: '0x' + 'ab'.repeat(10), kind: 'deposit', reclaim: { asset: 1 }, onChain: true, receipt: p.receipt };
  assert.match(v2.__uiTest.forceButtons(prog), /data-v2-resend/);
  assert.doesNotMatch(v2.__uiTest.forceButtons({ ...prog, receipt: { error: 'bad proof' } }), /data-v2-resend/);
});
