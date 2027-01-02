// A spend's saved bytes are the only copy a forced send can be built from: a leader saying "landed" or "refused" must not delete them, only the
// wallet's own scan of checked blocks may; and a spend is saved before any leader is asked, so a leader that refuses or never answers leaves it forceable.
//   node --test tests/starfish-pending-keep.test.mjs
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
// the leader: answers set per test
let answer = { receipt: null, spend: null };
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
(globalThis.__tacitV2 ||= {}).routeFetch = async (url) => {
  if (String(url).includes('/receipt/')) return answer.receipt ? reply(200, answer.receipt) : reply(404, {});
  if (String(url).endsWith('/spend')) return answer.spend();
  return reply(404, {});
};
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const wallet = { shortAddress: () => 'cafe' };   // never scanned: the wallet has seen no block that spends anything
const rows = () => JSON.parse(store.get('tacit-v2-pending:cafe') || '[]');
const payload = '0x' + 'ab'.repeat(400);

test('a leader saying "landed" keeps the row (as landed) until a scan sees the spend', async () => {
  store = new Map();
  store.set('tacit-v2-pending:cafe', JSON.stringify([{ id: 'aa11', kind: 'send', payload, acceptedAt: Date.now(), status: 'queued' }]));
  answer = { receipt: { status: 'landed', id: 'aa11', height: 9 } };
  await T.waitReceipt({ id: 'aa11', payload, short: 'cafe', kind: 'send' }, { timeoutMs: 2000 });
  assert.equal(rows().length, 1, 'kept after waitReceipt');
  assert.equal(rows()[0].status, 'landed');
  await T.reconcilePending(wallet);
  assert.equal(rows().length, 1, 'kept after reconcilePending');
  assert.equal(rows()[0].payload, payload, 'with its bytes');
});
test('a leader refusing a send keeps it for a forced send', async () => {
  store = new Map();
  store.set('tacit-v2-pending:cafe', JSON.stringify([{ id: 'bb22', kind: 'send', payload, acceptedAt: Date.now(), status: 'queued' }]));
  answer = { receipt: { status: 'refused', id: 'bb22', error: 'no' } };
  await T.waitReceipt({ id: 'bb22', payload, short: 'cafe', kind: 'send' }, { timeoutMs: 2000 });
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].status, 'refused');
  await T.reconcilePending(wallet);
  assert.equal(rows().length, 1, 'still kept');
});
test('a spend no leader takes is saved first, and stays saved as refused or unsent', async () => {
  for (const [spend, status] of [[() => reply(400, { error: 'refused by this leader' }), 'refused'], [() => { throw new Error('no answer'); }, 'unsent']]) {
    store = new Map();
    answer = { spend };
    const spent = { payload: () => new Uint8Array(400).fill(0xab) };
    await assert.rejects(T.announce(spent, { short: 'cafe', pending: { kind: 'send' }, postDelayMs: 1, postWindowMs: 50 }, false));
    assert.equal(rows().length, 1, `${status}: saved`);
    assert.equal(rows()[0].status, status);
    assert.equal(rows()[0].payload, payload, `${status}: with the bytes a forced send needs`);
    // one no leader answered for goes by the name a leader would give it (the SHA-256 of its bytes), so that it can be asked about
    if (status === 'unsent') assert.deepEqual([rows()[0].id, rows()[0].unanswered], [createHash('sha256').update(Buffer.from(payload.slice(2), 'hex')).digest('hex'), true]);
    else assert.ok(String(rows()[0].id).startsWith('local:'));
    await T.reconcilePending(wallet);
    assert.equal(rows().length, 1, `${status}: reconcile keeps it`);
  }
});
test('a leader that accepts replaces the early copy with its own id', async () => {
  store = new Map();
  answer = { spend: () => reply(200, { id: 'cc33', status: 'queued' }), receipt: null };
  const spent = { payload: () => new Uint8Array(400).fill(0xab) };
  await T.announce(spent, { short: 'cafe', pending: { kind: 'send' } }, false);
  assert.deepEqual(rows().map((r) => r.id), ['cc33']);
});
test('a send cut off by a reload goes again with the same bytes while fresh, never once old, never if it was to skip leaders', async () => {
  let sent = [];
  answer = { spend: () => reply(200, { id: 'dd44', status: 'queued' }), receipt: null };
  const real = globalThis.__tacitV2.routeFetch;
  globalThis.__tacitV2.routeFetch = (url, init) => { if (String(url).endsWith('/spend')) sent.push(init.body); return real(url, init); };
  const cut = (over) => { store = new Map(); sent = []; store.set('tacit-v2-pending:cafe', JSON.stringify([{ id: 'local:cut', kind: 'send', payload, short: 'cafe', status: 'unsent', posting: true, unanswered: true, acceptedAt: Date.now() - 1_000, ...over }])); };
  cut({});
  await T.reconcilePending(wallet);
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0]).payload, payload);
  assert.deepEqual(rows().map((r) => [r.id, r.posting, r.unanswered]), [['dd44', false, false]]);
  for (const over of [{ acceptedAt: Date.now() - 3_600_000 }, { posting: false, direct: true, unanswered: false }]) {
    cut(over);
    await T.reconcilePending(wallet);
    assert.equal(sent.length, 0, 'not sent');
    // (the old one was asked about, and the leader does not have it: said so, and its owner decides)
    assert.deepEqual(rows().map((r) => [r.payload, r.status, r.unanswered]), [[payload, 'unsent', false]], 'and kept');
  }
  globalThis.__tacitV2.routeFetch = real;
});
