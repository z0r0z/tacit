// Exercise the homepage's real counter, cache and hero with offline sources.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../dapp/' + path, import.meta.url), 'utf8');
const main = read('front/main.js');
const part = (a, b) => main.slice(main.indexOf(a), main.indexOf(b, main.indexOf(a)));
const code = part('const NUMS_KEY =', 'const refreshNums =') +
  part('const plSum =', 'function sfPaint') + part('function plHero()', 'const HFARM =') +
  part('async function tideYieldLoad()', 'function tideYieldKick()')
    .replace(/const \[t, l\] = await Promise.all.*?;/, 'const [t, l] = tideModules;');

function page(store = new Map()) {
  const hero = { __all: true }, count = { dataset: { num: 'tx' } }, detail = {};
  const TIDEY = { slots: [] }, requests = [];
  let input, now = Date.UTC(2026, 11, 24, 12);
  const api = runInNewContext(code + '\n({ loadNums, plHero, paintNums, poolActivity, NUMS_KEY, lateActivity, tideYieldLoad, tideYieldShow })', {
    store, TIDEY, API: 'https://api.test', chainOn: () => true, TACIT_CHAIN_PAGE: { leader: 'https://chain.test/' },
    Date: class extends Date { static now() { return now; } }, within: () => null, fmt: String,
    document: { querySelectorAll: () => [] }, fmsPaint() {}, sfPaint: () => api.plHero(),
    tideModules: [{ tideLive: async () => true, chainOf: () => ({}), selectors: async () => ({}),
      nodeGet: async () => ({ json: { nullifiers: 9 } }) }, { slotsOf: () => ({}) }],
    $: q => q === '#hero-pl-n' ? hero : null,
    $$: q => q === '[data-activity]' ? [detail] : [count],
    plStats: () => ({ all: 0, activity: api.poolActivity() }),
    readStats: async () => {
      if (input.offline) throw Error('offline');
      return { at: now, eth: input.eth, btc: input.btc, link: input.link == null ? null : { settles: input.link },
        dev: [{ chain: 10, moves: 999 }, { chain: 1, bal: input.bal, moves: input.evm }] };
    },
    fetch: async url => {
      requests.push(url);
      const key = url.includes('chain.test') ? 'chain' : url.includes('beta') ? 'beta' : 'alpha';
      if (input[key] == null) throw Error('offline');
      return { ok: true, json: async () => ({ spends: input[key], nullifiers: input[key] }) };
    },
  });
  api.paintNums(store.get(api.NUMS_KEY));
  return { count, detail, hero, requests, failedYield: api.tideYieldLoad, async update(values) {
    now += 30000;
    input = values;
    TIDEY.v = { spends: values.tide, at: now };
    await api.loadNums();
    return count.textContent;
  }, late(beta, tide) {
    api.lateActivity('beta', beta, now);
    api.tideYieldShow({ spends: tide, at: now, apr: {} });
  } };
}

test('six homepage variants and stats describe mixed units', () => {
  for (const file of ['index.html', 'spx/index.html', 'tac/index.html', 'tac/tide/index.html', 'pepe/index.html', 'bold/index.html']) {
    assert.match(read(file), /data-num="tx".*?<\/b>pool and chain activity\s*<small data-activity>/);
  }
  assert.match(read('stats/index.html'), /deposit keys and spent note inputs/);
  assert.doesNotMatch(main, /private transactions/);
});

const six = { link: 1, evm: 2, chain: 3, beta: 4, alpha: 5, tide: 6 };
test('six counts, with late readings replacing the same source on both displays', async () => {
  const p = page();
  assert.equal(await p.update(six), '21');
  assert.equal(p.requests.length, 3);
  assert.match(p.detail.textContent, /Starfish alpha 5 · Starfish beta 4 · Tide 6/);
  assert.match(p.detail.textContent, /One payment can use several notes/);
  assert.doesNotMatch(p.detail.textContent, /Partial/);
  p.late(6, 7);
  assert.equal(p.count.textContent, '24');
  assert.equal(p.hero.textContent, 'Pool and chain activity · 24');
  p.late(4, 6);
  assert.equal(p.count.textContent, '24');
});

test('missing settlements and failed stats requests leave independent sources available', async () => {
  const p = page();
  assert.equal(await p.update({ ...six, link: null }), '20');
  assert.match(p.detail.textContent, /Partial .*V1 settlements —/);
  assert.match(p.hero.textContent, /20 \(partial\)/);
  assert.equal(await p.update({ offline: true, chain: 8, alpha: 7 }), '27');
  assert.equal(await p.update({ link: 1 }), '28');
});

test('legacy totals, foreign fields, malformed counts and unsafe sums are never displayed', async () => {
  const store = new Map(['v2', 'v3'].map(v => ['tacit-front-nums-' + v, { v: { tx: '99,999', txp: six } }]));
  const p = page(store);
  assert.equal(p.count.textContent, '—');
  for (const n of [null, undefined, '', true, -1, 1.2, '2e3', ' ', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(await p.update({ link: n, evm: n, chain: n, beta: n, alpha: n, tide: n }), '—');
  }
  assert.equal(await p.update({ link: '0', tide: 0 }), '0');
  assert.equal(await p.update(six), '21');
  store.get('tacit-front-nums-v4').v.txp.unrelated = 5000;
  assert.equal(page(store).count.textContent, '21');
  assert.equal(await p.update({ link: Number.MAX_SAFE_INTEGER }), '—');
});

test('invalid balances do not suppress counts or replace valid balances', async () => {
  const store = new Map(), p = page(store);
  assert.equal(await p.update({ ...six, eth: { held: 'junk' }, bal: 1.5, btc: { borrowed: 'bad' } }), '21');
  await p.update({ eth: { held: '123' }, bal: 456n });
  await p.update({ eth: { held: false }, bal: '789' });
  const held = store.get('tacit-front-nums-v4').v.held;
  assert.equal(held.v1, '123');
  assert.equal(held.evm, '789');
});

test('offline reload and partial refresh preserve the oldest source time', async () => {
  const store = new Map(), first = page(store);
  await first.update(six);
  const reload = page(store);
  await reload.update({ offline: true });
  await reload.update({ chain: 10 });
  assert.match(reload.detail.textContent, /Oldest reading 2026-12-24 12:00 UTC/);
  await reload.update({ ...six, chain: 10 });
  assert.match(reload.detail.textContent, /Oldest reading 2026-12-24 12:01 UTC/);
});

test('a refresh merges higher counts saved by another tab', async () => {
  const store = new Map(), a = page(store), b = page(store);
  await a.update(six);
  await b.update({ ...six, alpha: 50 });
  assert.equal(await a.update({ ...six, chain: 10 }), '73');
  assert.equal(page(store).count.textContent, '73');
});

test('late replies survive reload, including Tide with no yield figures', async () => {
  const store = new Map(), p = page(store);
  await p.update(six);
  p.late(6, 7);
  assert.equal(page(store).count.textContent, '24');
  assert.equal(await p.failedYield(), null);
  assert.equal(p.count.textContent, '26');
  assert.equal(page(store).count.textContent, '26');
});
