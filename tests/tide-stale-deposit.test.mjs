// A Tide deposit the pool's rate has outrun can never be taken in and goes back at once (TidePool.reclaim; the relay sends it). The wallet, with
// `staleReclaim` set as the Tide pages set it, asks the chain (`stale`) and offers the send-back at once; the Starfish beta, without it, is unchanged.
// And the words a reader sees for it. No network; no key.
//   node --test tests/tide-stale-deposit.test.mjs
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
let receipt = null;
(globalThis.__tacitV2 ||= {}).routeFetch = async (url) => (String(url).includes('/receipt/') && receipt ? { ok: true, status: 200, json: async () => receipt } : { ok: false, status: 404, json: async () => ({}) });
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const { waitText } = await import('../dapp/spx/tide-lp.js');
const T = wm.__test;
const w = (hex) => hex.padStart(64, '0');
const OUTRUN = 'the deposit’s amount is missing, of nothing, or less than its value';

let held = true, stale = true;
const asked = [];
const MADE = 1_766_000_000;
const answer = (to, data) => {
  const d = String(data);
  asked.push(d.slice(0, 10));
  if (d.startsWith('0x4e03f8ed')) return '0x' + w(stale ? '1' : '0');                                                   // stale(asset, shares, amount)
  if (d.startsWith('0x0aea3f4f')) return '0x' + 'ee'.repeat(32);                                                           // depositKey(...)
  if (d.startsWith('0x1808eeb8')) return '0x' + (held ? w('bb'.repeat(20)) + w(MADE.toString(16)) : w('') + w('')) + w('');   // pending(key)
  return '0x' + w('');
};
const configure = (staleReclaim) => wm.configureV2Wallet({ chainId: 1, staleReclaim, read: async (to, data) => answer(to, data), readEach: async (to, data) => [answer(to, data), answer(to, data)], contracts: { chain: '0x' + 'aa'.repeat(20) } });
const wallet = { shortAddress: () => 'beef' };
const rows = () => JSON.parse(store.get('tacit-v2-pending:beef') || '[]');
let body = 0;   // each case its own deposit: what the chain says of one is kept a minute
const seed = () => { const b = (++body).toString(16).padStart(2, '0'); store = new Map([['tacit-v2-pending:beef', JSON.stringify([{ id: 'd' + b, kind: 'deposit', payload: '0x' + 'cd'.repeat(400), acceptedAt: Date.now() - 5000, status: 'queued', reclaim: { asset: '0x' + w('1'), shares: '175848', amount: '181032', body: '0x' + b.repeat(32), refund: '0x' + 'bb'.repeat(20) } }])]]); return 'd' + b; };
const pass = async () => { const said = []; const out = await T.reconcilePending(wallet, { onStage: (stage, info) => { if (stage === 'dropped') said.push(info.message); } }); return { out, said }; };

test('an outrun deposit still held can be sent back at once, whatever the leader has said', async () => {
  configure(true); held = true; stale = true;
  const id = seed(); receipt = { id, status: 'refused', error: OUTRUN };
  const { out } = await pass();
  assert.equal(out[0].reclaimNow, true);
  assert.equal(rows()[0].pastTaking, true);
});
test('one the rate still allows waits, as before, and is not asked to go back', async () => {
  configure(true); held = true; stale = false;
  const id = seed(); receipt = { id, status: 'queued' };
  const { out } = await pass();
  assert.equal(out[0].reclaimNow, false);
  assert.equal(out[0].reclaimAt, MADE + 7 * 24 * 3600);
});
test('sent back (held before, past taking or refused for it, held no more): the row goes, and it is said', async () => {
  configure(true); held = false; stale = true;
  for (const prior of [{ onChain: true, pastTaking: true }, { onChain: true }]) {
    const id = seed(), list = rows(); Object.assign(list[0], prior); store.set('tacit-v2-pending:beef', JSON.stringify(list));
    receipt = { id, status: 'refused', error: OUTRUN };
    const { out, said } = await pass();
    assert.equal(rows().length, 0, JSON.stringify(prior)); assert.equal(out.length, 0);
    assert.deepEqual(said, ['The pool’s price moved past this deposit before its block, so it was sent back to its refund address.']);
  }
});
test('never held and refused for it: nothing is claimed sent back', async () => {
  configure(true); held = false; stale = true;
  const id = seed(); receipt = { id, status: 'refused', error: OUTRUN };
  const { said } = await pass();
  assert.deepEqual(said, []); assert.equal(rows().length, 1);
});
test('without `staleReclaim` (the Starfish beta) `stale` is never asked and nothing changes', async () => {
  configure(false); held = true; stale = true; asked.length = 0;
  const id = seed(); receipt = { id, status: 'refused', error: OUTRUN };
  const { out } = await pass();
  assert.ok(!asked.includes('0x4e03f8ed'));
  assert.equal(out[0].reclaimNow, false);
});
test('the words: a price move says it comes back shortly; another refusal keeps the seven days; a send or exit changes nothing', () => {
  assert.equal(waitText('refused', { kind: 'join', error: OUTRUN, back: 'your receiving address' }),
    'The pool’s price moved before its block, so the leader did not take it. Nothing is lost: it is sent back to your receiving address, usually within a few minutes.');
  assert.match(waitText('refused', { kind: 'join', error: 'the queue is full' }), /can be sent back to your wallet after 7 days\./);
  assert.match(waitText('refused', { kind: 'send', error: OUTRUN }), /Your balance is unchanged\./);
  assert.match(waitText('waiting', { kind: 'join', missing: true }), /goes back to your wallet: at once if the pool’s price has moved past it, otherwise from 7 days on\./);
});
