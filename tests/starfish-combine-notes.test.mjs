// "Combine notes" on the Starfish card: one spend merges the two largest notes of an asset into one (the notes' worth less the leader's fee, no change),
// the control shows only for more than two notes, the "no two notes cover this" error carries the fix, and the refusals stop before anything is proven.
// The proof, the leader and the chain are not in this file: tests/starfish-combine-fork.browser.mjs runs the real page on a fork.
//   node --test tests/starfish-combine-notes.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));

const html = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
const dom = new JSDOM(html, { url: 'https://tacit.finance/starfish/', pretendToBeVisual: true });
const { window } = dom;
for (const k of ['document', 'location', 'history', 'localStorage', 'Event', 'HTMLElement', 'URL']) {
  try { Object.defineProperty(globalThis, k, { value: window[k] ?? globalThis[k], configurable: true, writable: true }); } catch { /* already there */ }
}
globalThis.window = window;
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.IntersectionObserver = class { observe() {} disconnect() {} };

// the node: a fee quote, or nothing at all (a leader that is down)
let leader = 'up', quoteFee = '1000';
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
globalThis.fetch = async (url) => {
  if (String(url).endsWith('/fee')) return leader === 'up' ? reply(200, { assets: [1, 2, 3, 4].map((asset) => ({ asset, pool: '250000000000', shares: '250000000000', least: '1000', tip: quoteFee, fee: quoteFee, cap: '1000000000000000' })), height: 1 }) : reply(503, { error: 'starting' });
  return reply(404, {});
};
(globalThis.__tacitV2 ||= {}).routeFetch = globalThis.fetch;
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const card = await import('../dapp/starfish/card.js');

// a wallet that holds these notes (shares) of asset 1, plus one spent and one empty note that must never count
const walletOf = (values, short = 'cafe') => ({
  shortAddress: () => short, address: () => `tacit2:${'ab'.repeat(40)}`,
  notes: () => JSON.stringify([...values.map((v, i) => ({ asset: 1, value: String(v), spent: null, position: i })), { asset: 1, value: '999999', spent: 5 }, { asset: 1, value: '0', spent: null }, { asset: 2, value: '5000000', spent: null }]),
});
T.setScanner(async () => ({ incoming: [] }));
const refused = async (values, re) => { localStorage.clear(); await assert.rejects(() => T.combine(walletOf(values), 1, { confirm: () => { throw new Error('asked to confirm'); } }), re); };

test('the two largest notes are the pair, spent and empty notes and other assets never count', () => {
  assert.deepEqual(T.notesOf(walletOf([30, 500, 70, 20]), 1), [500n, 70n, 30n, 20n]);
  assert.deepEqual(T.notesOf(walletOf([30, 500, 70, 20]), 2), [5000000n]);
});

test('the merged note is the pair\'s worth less the fee, so the spend leaves no change', () => {
  const p = T.combinePlan([500n, 70n, 30n, 20n], 12n);
  assert.equal(p.shares, 558n);
  assert.equal(p.shares + p.fee, 500n + 70n, 'what the spend takes in is exactly what it pays out and as fee');
  assert.equal(p.count, 4);
  // two notes only: the same arithmetic
  assert.equal(T.combinePlan([100n, 100n], 1n).shares, 199n);
});

test('the pair is always the two largest, and no single note covers their sum (so the wallet picks both)', () => {
  const v = [500n, 70n, 30n], fee = 12n, need = T.combinePlan(v, fee).shares + fee;
  assert.ok(v.every((n) => n < need), 'select() takes one note only when it alone covers the need');
});

test('fewer than two notes: nothing to combine', async () => {
  await refused([], /at least two notes/);
  await refused([400], /at least two notes/);
});

test('a fee that is not under the pair\'s worth is refused', async () => {
  quoteFee = '1000';
  await refused([600, 400, 5], /worth less than the fee.*Nothing was sent/s);
  assert.equal(T.combinePlan([600n, 401n], 1000n).shares, 1n, 'one share over the fee is still a merge');
});

test('a leader that does not answer stops it before anything is proven', async () => {
  leader = 'down';
  await refused([600, 500, 400], /leader is not answering, so nothing was sent/);
  leader = 'up';
});

test('a spend still landing blocks the next one', async () => {
  localStorage.clear();
  localStorage.setItem('tacit-v2-pending:cafe', JSON.stringify([{ id: 'aa11', kind: 'send', payload: '0x' + 'ab'.repeat(40), acceptedAt: Date.now(), status: 'queued' }]));
  await assert.rejects(() => T.combine(walletOf([600, 500, 400]), 1, {}), /still landing/);
  localStorage.clear();
});

test('the control shows for more than two notes and not for two, one or none', () => {
  assert.equal(card.offersCombine({ 1: 3 }, 1), true);
  assert.equal(card.offersCombine({ 1: 9 }, 1), true);
  assert.equal(card.offersCombine({ 1: 2 }, 1), false);
  assert.equal(card.offersCombine({ 1: 1 }, 1), false);
  assert.equal(card.offersCombine({}, 1), false);
  assert.equal(card.offersCombine(undefined, 1), false);
  assert.equal(card.offersCombine({ 1: 5 }, 2), false, 'another asset\'s notes do not count');
});

test('the "no two notes cover this" error carries the fix only when more than two notes are held', () => {
  const err = new Error('not enough in two notes of the asset');
  assert.equal(card.errorOffersCombine(err, { 1: 3 }, 1), true);
  assert.equal(card.errorOffersCombine(err, { 1: 2 }, 1), false, 'two notes cannot be combined into more');
  assert.equal(card.errorOffersCombine(new Error('Enter an amount.'), { 1: 3 }, 1), false);
});

test('the split lists the largest three, largest first, then "+ N smaller"', () => {
  const e = (n) => String(BigInt(Math.round(n * 1e8)));
  assert.deepEqual(card.notesSplit([e(0.3), e(0.2), e(0.1)]), { count: '3 notes', split: '0.3, 0.2, 0.1' });
  assert.deepEqual(card.notesSplit([e(0.3), e(0.2), e(0.1), e(0.05), e(0.01)]), { count: '5 notes', split: '0.3, 0.2, 0.1 + 2 smaller' });
  assert.deepEqual(card.notesSplit([e(0.3), e(0.2), e(0.1), e(0.05)]), { count: '4 notes', split: '0.3, 0.2, 0.1 + 1 smaller' });
});

test('one note, two notes and none', () => {
  assert.deepEqual(card.notesSplit(['50000000']), { count: '1 note', split: '0.5' });
  assert.equal(card.notesSplit(['50000000', '10000000']).count, '2 notes');
  assert.deepEqual(card.notesSplit([]), { count: '', split: '' });
  assert.deepEqual(card.notesSplit(undefined), { count: '', split: '' });
});

test('the cover error names how many notes are held', () => {
  assert.equal(card.coverError(5), 'You hold 5 notes; one payment uses up to two, and no two cover this amount and its fee. Try a smaller amount.');
});

test('the page has the quiet control, hidden at first, and the card says its words', () => {
  const el = document.getElementById('sfc-combine');
  assert.ok(el && el.hidden, 'hidden until a wallet holds more than two notes');
  assert.equal(el.querySelector('button[data-combine]').textContent, 'Combine notes');
  const src = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  assert.match(src, /COMBINE_FIRST = 'Combine your notes first'/);
  assert.match(src, /no two cover this amount and its fee\. Try a smaller amount\./);
});

after(() => { setTimeout(() => process.exit(process.exitCode || 0), 1500).unref?.(); });
