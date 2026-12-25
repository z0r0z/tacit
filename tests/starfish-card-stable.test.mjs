// The Starfish card's stablecoin choice (USDC, USDT, USDS paid into DAI): the dropdown entries and their logos, the exact-DAI / exact-pay
// toggle, the swap quote with the node fee on top, and the lines under the form. Real card.js and real card markup in jsdom, chain reads stubbed.
//   node --test tests/starfish-card-stable.test.mjs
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
for (const k of ['document', 'location', 'history', 'localStorage', 'Event', 'CustomEvent', 'HTMLElement', 'URL']) {
  try { Object.defineProperty(globalThis, k, { value: window[k] ?? globalThis[k], configurable: true, writable: true }); } catch { /* already there */ }
}
globalThis.window = window;
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.IntersectionObserver = class { observe() {} disconnect() {} };

// DAI paid 1:1 less 0.014% for USDC, as the zap's own view would say; the node's state and fee as a quiet beta
const quotes = [];
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const fee = (id) => ({ asset: id, pool: '250000000000', shares: '250000000000', depositFee: '10010011', least: '1000', tip: '10000000', fee: '10000000', cap: '1000000000000000', depositRoom: '1' });
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const json = (v) => ({ ok: true, status: 200, headers: new Map(), json: async () => v, text: async () => JSON.stringify(v) });
  if (u.endsWith('/fee')) return json({ assets: [1, 2, 3, 4].map(fee), height: 1, feeTo: '0x' + '11'.repeat(20) });
  if (u.endsWith('/state')) return json({ height: 1, pools: [1, 2, 3, 4].map((a) => ({ asset: a, cap: '1000000000000000', pool: '250000000000', shares: '250000000000' })) });
  if (init.body) {
    const b = JSON.parse(init.body), calls = Array.isArray(b) ? b : [b];
    const out = calls.map((c) => {
      if (c.method === 'eth_call') {
        const d = c.params[0].data;
        if (d.startsWith('0x8f79306e')) { const amt = BigInt('0x' + d.slice(-64)); quotes.push(amt); return { jsonrpc: '2.0', id: c.id, result: word(amt * 10n ** 12n * 99_986n / 100_000n) }; }
        if (d.startsWith('0x70a08231')) return { jsonrpc: '2.0', id: c.id, result: word(65n * 10n ** 18n) };   // the DAI the one DAI/USDS pool holds
        return { jsonrpc: '2.0', id: c.id, result: word(0) };
      }
      return { jsonrpc: '2.0', id: c.id, result: '0x1' };
    });
    return json(Array.isArray(b) ? out : out[0]);
  }
  return json({});
};

// the page's private route is the stub: the node's fee and state come straight back
(globalThis.__tacitV2 ||= {}).routeFetch = globalThis.fetch;
await import('../dapp/starfish/card.js');
await new Promise((r) => setTimeout(r, 1200));   // the card's first reads
// a failed check says what it saw before the process ends
const t = (name, fn) => test(name, async () => { try { await fn(); } catch (e) { console.error(`FAIL ${name}\n${String(e.message).split('\n').slice(0, 8).join('\n')}`); throw e; } });
const $ = (id) => document.getElementById(id);
const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const type = (v) => { const el = $('sfc-amt'); el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
// A fixed sleep is too short when the machine is busy (a CI runner, parallel runs, a loaded laptop): the card is still on "Getting the swap price…".
// So the checks that follow an action are retried until they hold, up to 20 s, and fail with the last assertion if they never do.
const eventually = async (check, ms = 20000) => {
  const end = Date.now() + ms;
  for (;;) {
    try { return check(); } catch (e) { if (Date.now() >= end) throw e; await new Promise((r) => setTimeout(r, 50)); }
  }
};

t('"Pay with" offers USDC, USDT and USDS with their logos, for DAI alone', () => {
  for (const k of ['usdc', 'usdt', 'usds']) {
    const b = document.querySelector(`[data-asset="${k}"]`);
    assert.ok(b, `${k} entry`);
    assert.equal(b.querySelector('use').getAttribute('href'), `#tk-${k}`);
    assert.ok(document.getElementById(`tk-${k}`), `${k} logo symbol exists in the page`);
    assert.match(b.textContent, /Zapped into DAI/);
    assert.equal(b.hidden, true, 'the card opens on ETH, which no stablecoin pays for');
  }
  click(document.querySelector('[data-asset="dai"]'));
  assert.equal($('sfc-pay-name').textContent, 'DAI', 'a coin is paid for with itself until another way is picked');
  for (const k of ['usdc', 'usdt', 'usds']) assert.equal(document.querySelector(`[data-asset="${k}"]`).hidden, false, k);
});

t('choosing USDC lands DAI, shows the coin, the toggle and the swap quote with the fee on top', async () => {
  click(document.querySelector('[data-asset="usdc"]'));
  assert.equal($('sfc-pay-name').textContent, 'USDC');
  assert.equal($('sfc-pay-use').getAttribute('href'), '#tk-usdc');
  assert.equal(document.querySelector('#sfc-coins [aria-checked="true"]').dataset.asset, 'dai', 'the tray still says what is held: DAI');
  assert.equal($('sfc-stable-mode').hidden, false);
  // what is typed is what is paid, and its coin says so; "You get" turns it round
  assert.deepEqual([$('sfc-amt-label').textContent, $('sfc-unit').textContent, $('sfc-coin-use').getAttribute('href')], ['You pay', 'USDC', '#tk-usdc']);
  click(document.querySelector('[data-smode="out"]'));
  assert.deepEqual([$('sfc-amt-label').textContent, $('sfc-unit').textContent, $('sfc-coin-use').getAttribute('href')], ['You get', 'DAI', '#tk-dai']);
  type('100');
  await eventually(() => {
    const text = $('sfc-line')?.textContent ?? document.body.textContent;
    assert.match(text, /You pay\s*≈ 10\d(\.\d+)? USDC/);
    assert.match(text, /100 DAI lands private/);
    assert.match(text, /Fee .* DAI, added on top/);
    assert.match(text, /Price 1 USDC ≈ 0\.99\d+ DAI/);
    assert.match(text, /0\.5% cushion/);
    assert.ok(quotes.length > 0, 'the zap\'s own view was asked');
  });
});

t('exact pay: the typed amount is what is paid, and the DAI that lands is read off the quote', async () => {
  click(document.querySelector('[data-smode="in"]'));
  assert.equal($('sfc-amt-label').textContent, 'You pay');
  assert.equal($('sfc-unit').textContent, 'USDC');
  type('100');
  await eventually(() => {
    const text = document.body.textContent;
    assert.match(text, /You pay exactly 100 USDC/);
    assert.match(text, /You get ≈ 99\.\d+ DAI private/);
    assert.match(text, /What lands is after the node fee and the 0\.1% exit fee/);
    assert.ok(quotes.includes(100_000_000n), 'the whole payment was quoted');
  });
});

t('USDS has no view: it is taken at par; paying with DAI itself, or another coin, drops the stablecoin', async () => {
  click(document.querySelector('[data-asset="usds"]'));
  assert.equal($('sfc-unit').textContent, 'USDS');
  type('40');
  await eventually(() => assert.match(document.body.textContent, /You pay exactly 40 USDS/));
  click(document.querySelector('[data-pay="token"]'));
  assert.equal($('sfc-unit').textContent, 'DAI');
  assert.equal($('sfc-amt').value, '', 'an amount typed in USDS is not read as DAI');
  assert.equal($('sfc-stable-mode').hidden, true);
  click(document.querySelector('[data-asset="usds"]'));
  click(document.querySelector('[data-asset="tac"]'));
  assert.equal($('sfc-unit').textContent, 'TAC');
  assert.equal($('sfc-stable-mode').hidden, true);
  click(document.querySelector('[data-asset="dai"]'));
  assert.equal($('sfc-pay-name').textContent, 'DAI');
  click(document.querySelector('[data-tab="send"]'));
  assert.equal($('sfc-pay').hidden, true, 'and there is nothing to pay with outside Deposit');
  click(document.querySelector('[data-tab="deposit"]'));
});

t('TAC from V1 and a Tornado Cash note are ways of paying too: each has its own panel, and the coin itself, pressed in the tray, leaves it', () => {
  const at = () => [$('sf-card').hasAttribute('data-move'), document.querySelector('#sfc-coins [aria-checked="true"]').dataset.asset, $('sfc-pay').hidden];
  for (const [way, coin] of [['tac-v1', 'tac'], ['eth-tornado', 'eth']]) {
    click(document.querySelector(`#sfc-coins [data-asset="${coin}"]`));
    if (document.querySelector(`[data-asset="${way}"]`).hidden) continue;   // (not open in this build)
    click(document.querySelector(`[data-asset="${way}"]`));
    assert.deepEqual(at(), [true, coin, false], way);
    click(document.querySelector(`#sfc-coins [data-asset="${coin}"]`));
    assert.deepEqual(at(), [false, coin, false], `out of ${way}`);
    assert.equal($('sfc-pay-name').textContent, coin.toUpperCase());
  }
});

// the card keeps its own timers (balance and fee polling): end the process once the tests are done
t('USDS beyond the one thin pool is refused with the way out', async () => {
  click(document.querySelector('[data-tab="deposit"]'));
  click(document.querySelector('[data-asset="usds"]'));
  type('60');
  await eventually(() => {
    assert.match(document.body.textContent, /The USDS pool holds little DAI right now: about 48\.75 DAI at most at once/);
    assert.match(document.body.textContent, /Use USDC or USDT for more/);
  });
});

after(() => { setTimeout(() => process.exit(process.exitCode || 0), 2500).unref?.(); });
