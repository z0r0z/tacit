#!/usr/bin/env node
// /swap/ has its card in the first paint: the build writes what a visitor with no wallet and nothing remembered is shown (build/swap-first.html, recorded by tools/swap-first.mjs) into the
// page, and the card itself takes its place once its scripts are in. In a real browser, with no other host answering:
//   - what is recorded says and measures what the card draws (when it does not: run `node tools/swap-first.mjs`, then `npm run build`);
//   - it is on screen while no script has come, and nothing moves when the card takes over;
//   - an amount typed and a button pressed before then are the card's afterwards;
//   - a link that names a pair, or a browser that remembers another card, is not shown it.
//
//   [PLAYWRIGHT=<path to playwright-core>] node tests/swap-first.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { serveDapp, newVisitor, drawn, FIRST_FILE } from '../tools/swap-first.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SAY = 'run `node tools/swap-first.mjs`, then `npm run build`';

// what is on screen in the card: its words, and where its parts are
const seen = (page) => page.evaluate(() => {
  const box = document.getElementById('hx-body'), shown = (e) => e.checkVisibility({ visibilityProperty: true }) && e.getClientRects().length > 0, top = box.getBoundingClientRect().top;
  const words = [], walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  for (let t; (t = walk.nextNode());) if (t.data.trim() && shown(t.parentElement)) words.push(t.data.replace(/\s+/g, ' ').trim());
  const at = {};
  for (const s of ['.hx-h', '#hx-lead', '#f-pay', '#pay-coin', '#f-get', '#get-coin', '#hop', '#go', '#slip']) { const r = box.querySelector(s)?.getBoundingClientRect(); at[s] = r && r.height ? [r.left, r.top - top, r.width, r.height].map((v) => Math.round(v)) : null; }
  return { words: words.join(' | '), at, height: Math.round(box.getBoundingClientRect().height), card: !document.querySelector('#hx-swap[data-first]') && !!document.querySelector('#hx-swap #go'), skeleton: !!box.querySelector(':scope > .hx-sk') && shown(box.querySelector(':scope > .hx-sk')), first: shown(box.querySelector('#hx-swap[data-first]') || document.createElement('i')) };
});
const near = (a, b) => Object.keys(a).filter((k) => !a[k] !== !b[k] || (a[k] && a[k].some((v, i) => Math.abs(v - b[k][i]) > 2)));

let hold = null;      // while set, no script of the page is sent
const site = await serveDapp((path) => (hold && /\.js$/.test(path) && path !== '/front/tile.js' ? hold.until : null));
const held = () => { let go; const until = new Promise((r) => { go = r; }); hold = { until, go: () => { hold = null; go(); } }; return hold; };
const browser = await chromium.launch();
try {
  const open = async (path, { size = {}, before = null } = {}) => {
    const ctx = await newVisitor(browser, size), page = await ctx.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await page.addInitScript(() => { window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput && e.sources.some((x) => x.node?.parentElement?.closest('.hero'))) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
    if (before) await page.addInitScript(before);
    await page.goto(site.base + path, { waitUntil: 'commit' });
    for (let i = 0; i < 200 && !(await page.evaluate(() => !!document.querySelector('#hx-body')?.children.length).catch(() => false)); i++) await sleep(25);
    return { ctx, page, errors };
  };

  for (const [name, size] of [['a phone', {}], ['a narrow phone', { width: 340, height: 720 }], ['a wide screen', { width: 1280, height: 850, phone: false }]]) {
    const gate = held(), { ctx, page, errors } = await open('/swap/', { size });
    await sleep(300);
    const first = await seen(page);
    ok(first.first && !first.skeleton && !first.card, `${name}: the card is on screen before any script of it has come`);
    gate.go();
    await drawn(page);
    const then = await seen(page), off = near(first.at, then.at), cls = await page.evaluate(() => window.__cls);
    ok(first.words === then.words, `${name}: it says what the card says${first.words === then.words ? '' : ` (${SAY}):\n         recorded: ${first.words}\n         drawn:    ${then.words}`}`);
    ok(!off.length && Math.abs(first.height - then.height) <= 2, `${name}: and its parts are where the card's are${off.length ? ` (${off.map((k) => `${k} ${first.at[k]} -> ${then.at[k]}`).join('; ')}: ${SAY})` : ''}`);
    ok(cls < 0.02, `${name}: nothing in the card moves when it takes over (${cls.toFixed(4)})`);
    ok(!errors.length, `${name}: no page errors${errors.length ? ': ' + errors.slice(0, 2).join(' | ') : ''}`);
    await ctx.close();
  }

  {
    const gate = held(), { ctx, page } = await open('/swap/');
    for (let i = 0; i < 80 && !(await page.evaluate(() => performance.getEntriesByType('resource').some((r) => /front\/tile\.js/.test(r.name)))); i++) await sleep(25);
    await sleep(150);
    await page.fill('#amt', '0.25');
    await page.click('#hop-on');
    gate.go();
    await drawn(page);
    const got = await page.evaluate(() => ({ amt: document.querySelector('#amt').value, on: document.querySelector('#hop-on')?.getAttribute('aria-checked') }));
    ok(got.amt === '0.25', `an amount typed before the card was there is in it (${got.amt})`);
    ok(got.on === 'true', `and a switch pressed then is on (${got.on})`);
    await ctx.close();
  }
  {
    const gate = held(), { ctx, page } = await open('/swap/');
    await sleep(300);
    await page.click('[data-quick="0.5"]');
    ok((await page.inputValue('#amt')) === '0.5', 'a round amount pressed is in the field at once');
    await page.focus('#amt'); await page.keyboard.press('End'); await page.keyboard.type('5');
    gate.go();
    await drawn(page);
    const got = await page.evaluate(() => ({ amt: document.querySelector('#amt').value, on: document.activeElement?.id, at: document.activeElement?.selectionStart }));
    ok(got.amt === '0.55' && got.on === 'amt' && got.at === 4, `someone typing when the card takes over is still typing in it (${JSON.stringify(got)})`);
    await ctx.close();
  }
  {
    const gate = held(), { ctx, page } = await open('/swap/');
    await sleep(300);
    await page.click('[data-hxm="send"]');
    gate.go();
    for (let i = 0; i < 400 && !(await page.evaluate(() => document.querySelector('#hx-tab-send')?.getAttribute('aria-selected') === 'true').catch(() => false)); i++) await sleep(25);
    ok(await page.evaluate(() => document.querySelector('#hx-tab-send')?.getAttribute('aria-selected') === 'true'), 'a tab pressed before the card was there is the one it opens');
    await ctx.close();
  }

  const KEPT = (v) => `localStorage.setItem('tacit-hx-card-v1', JSON.stringify(${JSON.stringify(v)}))`;
  for (const [name, path, before, want] of [
    ['a link that names a coin', '/swap/?to=TAC', null, false],
    ['a link to a private swap', '/swap/?private=swap', null, false],
    ['a browser that remembers another pair', '/swap/', KEPT({ tab: 'swap', swq: 'from=TAC&to=ETH' }), false],
    ['an amount kept from before a reload', '/swap/', `sessionStorage.setItem('tacit-hx-amt-v1', JSON.stringify({ sig: 'swap', amt: '2' }))`, false],
    ['a browser that remembers this very card', '/swap/', KEPT({ tab: 'swap', swq: 'to=USDC' }), true],
    ['a browser that last had the Deposit card open', '/swap/', KEPT({ tab: 'starfish', flow: 'shield', swq: 'to=USDC' }), true],
  ]) {
    const gate = held(), { ctx, page, errors } = await open(path, { before });
    await sleep(200);
    const s = await seen(page);
    ok(s.first === want && s.skeleton === !want, `${name} ${want ? 'is shown it' : 'is shown the stand-in, not a card that would change'} (${JSON.stringify({ first: s.first, skeleton: s.skeleton })})`);
    gate.go();
    await drawn(page);
    const then = await seen(page);
    if (want) ok(s.words === then.words, `and the card then says the same${s.words === then.words ? '' : `:\n         first: ${s.words}\n         then:  ${then.words}`}`);
    ok(!then.skeleton && then.card && !errors.length, `and the card comes${errors.length ? ': ' + errors[0] : ''}`);
    await ctx.close();
  }
  ok(!/\$\s?\d|≈/.test(readFileSync(FIRST_FILE, 'utf8')), 'the recording names no price');
} finally { hold?.go(); await browser.close(); site.close(); }
console.log(`\n${fails ? `${fails} FAILED, ${n} ok` : `${n} swap-first checks passed`}`);
process.exit(fails ? 1 : 0);
