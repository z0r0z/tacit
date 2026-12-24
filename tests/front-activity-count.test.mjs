// Exercise the actual front page counter and cache with no live leaders or storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = (path) => readFileSync(new URL('../dapp/' + path, import.meta.url), 'utf8');
const main = read('front/main.js');
const code = main.slice(main.indexOf('const NUMS_KEY ='), main.indexOf('const refreshNums ='));

function page() {
  const store = new Map([['tacit-front-nums-v2', { at: 1, v: { tx: '99,999', txp: { beta: 704, alpha: 300 } } }]]);
  const b = { dataset: { num: 'tx' } }, seen = [], requests = [];
  let stats, spends;
  const load = runInNewContext(code + `
    if (store.get(NUMS_KEY)) paintNums(store.get(NUMS_KEY));
    loadNums;`, {
    store, readStats: async () => stats, chainOn: () => true, TACIT_CHAIN_PAGE: { leader: 'https://v1/' },
    within: () => null, window: { requestIdleCallback() {} }, $$: (q) => q === '[data-num]' ? [b] : [],
    countUp: (el) => seen.push(el.textContent), Date: { now: () => stats.at },
    fetch: async (url) => {
      requests.push(url);
      if (spends === 'offline') throw Error('offline');
      return { ok: true, json: async () => ({ spends, nullifiers: 704, deposits: 9 }) };
    },
  });
  return { seen, requests, async update(settles, n) {
    stats = { at: (stats?.at ?? 0) + 30000, link: settles == null ? null : { settles } };
    spends = n;
    await load();
    return b.textContent;
  } };
}

test('all home variants name the two sources and never paint the old Starfish-inclusive total', async () => {
  for (const file of ['index.html', 'spx/index.html', 'tac/index.html', 'tac/tide/index.html', 'pepe/index.html', 'bold/index.html']) {
    assert.match(read(file), /data-num="tx".*?<\/b>pool settlements \+ Tacit chain transactions<\/span>/);
  }
  const p = page();
  assert.equal(await p.update(1100, '20'), '1,120');
  assert.deepEqual(p.seen, ['1,120']);
  assert.deepEqual(p.requests, ['https://v1/state']);
});

test('independent source failures and lower readings preserve only valid last counts', async () => {
  const p = page();
  assert.equal(await p.update(10, 'offline'), '—');
  assert.equal(await p.update(null, 4), '14');
  assert.equal(await p.update(11, 'offline'), '15');
  assert.equal(await p.update(2, 3), '15');
  assert.equal(await p.update('bad', 8), '19');
});

test('missing and malformed values differ from an observed zero', async () => {
  const p = page();
  for (const n of [null, undefined, '', true, -1, 1.2, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(await p.update(0, n), '—');
  }
  assert.equal(await p.update('0', 0), '0');
});
