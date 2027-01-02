#!/usr/bin/env node
// The front page's first paint is dressed by the part of its sheet that the page carries (build/first-styles.mjs); the sheet itself, dapp/front/page.css, comes in after it. This loads the page in a real
// browser, takes the sheet out and puts it back in place, and compares every box a visitor sees: where it stands and how it is drawn. A difference is a page that changes under the reader when the
// sheet lands: a rule the picker left out (is its class written by a script that EARLY does not name?), or an element of another view that LATER should name.
// Nothing leaves the machine, and the page's own module is held back: what is compared is the page before any script of its own has run.
//
//   PLAYWRIGHT=<playwright-core> node tests/front-first-styles.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };

// in the page: each box with the sheet in and with it out. Motion is stopped, since a transition would be read on its way, and every section is laid out, off screen or not: the browser decides which
// it may skip once a frame, and a skipped one reads as having no rows. It is read without the sheet, with it, and without it again: what differs between the two readings without it is the page's own doing.
async function compare() {
  const still = document.createElement('style');
  still.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;content-visibility:visible!important}';
  document.head.append(still);
  const skip = /^(SCRIPT|STYLE|LINK|META|TITLE|TEMPLATE|path|circle|rect|g|line|polygon|polyline|ellipse|defs|symbol|stop|linearGradient|radialGradient|clipPath|mask)$/;
  const els = [...document.querySelectorAll('html, body, body *')].filter((e) => !skip.test(e.tagName)), sheet = document.querySelector('#page-css').sheet,
    names = [...getComputedStyle(document.body)].filter((k) => !/^(margin|grid-template)-/.test(k));      // these two read as the last layout left them; what they do is in where the boxes stand
  const read = async (on) => {
    sheet.disabled = !on;
    for (let i = 0; i < 2; i++) { await new Promise((r) => requestAnimationFrame(r)); await document.fonts.ready; }      // the sheet names the fonts again, and a face is there a moment after its rule
    return els.map((e) => {
      if (!e.checkVisibility()) return null;
      const b = e.getBoundingClientRect(), styles = [null, '::before', '::after'].map((ps) => { const s = getComputedStyle(e, ps); return ps && /^(none|normal)$/.test(s.content) ? null : names.map((k) => s.getPropertyValue(k)); });
      return { at: [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10).join(' '), styles };
    });
  };
  const off = await read(false), on = await read(true), again = await read(false), out = [], same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  sheet.disabled = false;
  els.forEach((e, i) => {
    const a = off[i], b = on[i], say = [];
    if (!same(a, again[i])) return;
    if (!a !== !b) say.push(a ? 'seen only before the sheet' : 'seen only after it');
    else if (a) {
      if (a.at !== b.at) say.push(`at ${a.at} → ${b.at}`);
      a.styles.forEach((x, k) => { const y = b.styles[k]; if (!x !== !y) say.push(`${['', '::before', '::after'][k]} drawn in one only`); else if (x) names.forEach((p, j) => { if (x[j] !== y[j]) say.push(`${['', '::before ', '::after '][k]}${p}: ${x[j].slice(0, 40)} → ${y[j].slice(0, 40)}`); }); });
    }
    if (say.length) out.push(`${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${typeof e.className === 'string' && e.className ? `.${e.className.trim().split(/\s+/).join('.')}` : ''} ${say.slice(0, 3).join('; ')}`);
  });
  return { seen: on.filter(Boolean).length, out };
}

const browser = await chromium.launch();
try {
  for (const [width, colorScheme] of [[390, 'light'], [1280, 'dark']]) {
    const ctx = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, serviceWorkers: 'block', reducedMotion: 'reduce' });
    await ctx.route((u) => u.hostname !== '127.0.0.1' || u.pathname === '/front/main.js', (r) => r.abort());
    const page = await ctx.newPage();
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => { const l = document.querySelector('#page-css'); return l?.media === 'all' && l.sheet; }, null, { timeout: 20000 });
    await page.evaluate(() => document.fonts.ready);
    const { seen, out } = await page.evaluate(compare);
    ok(seen > 200 && out.length === 0, `${width} px, ${colorScheme}: the ${seen} boxes seen look the same before the sheet is in as after it`);
    for (const l of out.slice(0, 12)) console.log(`         ${l}`);
    await ctx.close();
  }
} finally { await browser.close(); server.close(); }
console.log(`\n${fails ? `${fails} FAILED, ${n} ok` : `${n} first-styles checks passed`}`);
process.exit(fails ? 1 : 0);
