import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ISOLATION_RULES } from '../tools/site-isolation-rules.mjs';

const dapp = fileURLToPath(new URL('../dapp/', import.meta.url));
const pages = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path);
    else if (entry.name === 'index.html') pages.push(path);
  }
}
await walk(dapp);

const secondary = /\/(?:[^"']*400i|ibm-plex-mono-500|orbitron|space-mono)[^"']*\.woff2/i;
let low = 0;
for (const file of pages) {
  const html = await readFile(file, 'utf8');
  for (const match of html.matchAll(/<link\b[^>]*\brel="preload"[^>]*\bas="font"[^>]*>/gi)) {
    if (!secondary.test(match[0])) continue;
    // the Starfish page's line under its name and its card's tabs are set in it, so there it is the first paint
    if (file.endsWith('/starfish/index.html') && /400i/.test(match[0]) && /\.tag \{[^}]*font: italic 400/.test(html) && /\.sfc-tabs button \{[^}]*font: italic 400/.test(html)) continue;
    low++;
    assert.match(match[0], /\bfetchpriority="low"/i, `${file}: secondary font competes with the first paint`);
  }
}
assert.ok(low >= 10, 'expected secondary font preloads to inspect');

const headers = await readFile(join(dapp, '_headers'), 'utf8');
assert.match(headers, /\/fonts\/\*[\s\S]*?Cache-Control: public, max-age=31536000, immutable/, 'fonts need a shared immutable cache policy');
assert.ok(ISOLATION_RULES.some(([path, name, value]) => path === '/fonts/*' && name === 'Cache-Control' && /immutable/.test(value)), 'the live Render header set needs the font cache policy');

const chrome = await readFile(join(dapp, 'chrome.js'), 'utf8');
assert.match(chrome, /requestIdleCallback\(idle, \{ timeout: 2000 \}\)/, 'activity code should wait for idle time');
assert.match(chrome, /requestIdleCallback\(start, \{ timeout: 2500 \}\)/, 'help code should wait for idle time');

// A rule that styles what is inside the page by what <html> or <body> holds (`body:has(.x) .y`) makes a browser style the whole page again whenever an element is put anywhere in
// it: every figure a script writes, every key pressed in the card. Such a rule waits behind an attribute only the page that needs it has, or a mark on <html> says it instead.
const sheets = [join(dapp, 'chrome.css'), join(dapp, 'swap/card.css'), join(dapp, 'front/wallet.css'), join(dapp, 'front/page.css'), join(dapp, 'index.html')], wide = [];
const bare = (sel) => { let was; do { was = sel; sel = sel.replace(/\((?!\))[^()]*\)/g, '()').replace(/\(\(\)[^()]*\)|\([^()]*\(\)[^()]*\)/g, '()'); } while (sel !== was); return sel; };      // what stands in brackets taken out
for (const file of sheets) {
  const text = await readFile(file, 'utf8'), css = (file.endsWith('.html') ? [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n') : text).replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, list] of css.matchAll(/([^{};]+)\{/g)) for (const sel of list.split(/,(?![^()]*\))/)) if (/^\s*(?:html|body|:root):(?:has|not\(:has)\(/.test(sel) && /^\S+\s*[\s>~+]\s*\S/.test(bare(sel).trim())) wide.push(`${file.slice(dapp.length)}: ${sel.trim()}`);
}
assert.deepEqual(wide, [], 'a rule restyles the whole page at every element put in it');

console.log(`ok - ${low} secondary font preloads yield to critical page assets`);
console.log(`ok - no rule in ${sheets.length} shared sheets styles the page by what the page holds`);
console.log('ok - optional shared chrome work waits until the first load is idle');
console.log('ok - fonts persist across modern page navigation');
