#!/usr/bin/env node
// What the front page's head asks of the host, read from dapp/index.html alone (no browser, no chain). The host sends the document first and everything the
// head names after it, so the first paint and the tile (the Swap card, which TAC is traded in) are only as early as the head lets them be:
//   1. nothing in the head holds the first paint: no stylesheet without a media query that keeps it back, no script that is not deferred, async or a module, but the small routing script, which blocks
//      so that a redirect leaves before the rest of the head is fetched;
//   2. every module the page's own script imports statically is named in the head as a modulepreload (the script cannot start until they have all arrived, and
//      one the head leaves out is asked for only when the whole document has been read), and so is the swap card with the modules it imports, which the
//      script loads as soon as it has run;
//   3. the card's stylesheet, held back in the head, is let in by the script before it draws the tile;
//   4. the tile is a quiet skeleton from the first paint, in the height the card settles at, which the script's first draw replaces.
//
//   node tests/front-head.mjs
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { frontPage } from './lib/front-page.mjs';

const DAPP = join(new URL('../', import.meta.url).pathname, 'dapp');
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const page = frontPage(join(DAPP, 'index.html'));
const head = /<head>([\s\S]*?)<\/head>/.exec(page)[1], mod = /<script type="module">([\s\S]*?)<\/script>/.exec(page)[1];
const STATIC_IMPORT = /(?:^|[\n;}])\s*(?:import|export)\s*(?:[^'"();]*?\sfrom\s*)?(['"])([^'"]+)\1/g;

// 1. nothing holds the first paint
const sheets = [...head.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/g)].map((m) => m[0]);
ok(sheets.length > 0 && sheets.every((l) => /\bmedia="print"/.test(l)), `a stylesheet in the head is kept back with media="print" (${sheets.length} of them)`);
const scripts = [...head.matchAll(/<script\b[^>]*\bsrc="[^"]+"[^>]*>/g)].map((m) => m[0]);
ok(scripts.length > 0 && scripts.every((t) => /\b(defer|async)\b|type="module"/.test(t) || /src="\/front-route\.js/.test(t)), `every script the head loads is deferred, async or a module, but the routing script (${scripts.length})`);
ok(/<script src="\/front-route\.js/.test(head) && head.indexOf('/front-route.js') < head.indexOf('/px-strip.js') && head.indexOf('/front-route.js') < head.indexOf('rel="modulepreload"'), 'the routing script blocks, before px-strip and the preloads, so a redirect leaves before they are fetched');

// 2. the head names what the script imports, and the card
const named = new Set([...head.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1].split('?')[0]));
const statics = [...new Set([...mod.matchAll(STATIC_IMPORT)].map((m) => m[2]).filter((u) => u.startsWith('/')).map((u) => u.split('?')[0]))];
const missing = statics.filter((u) => !named.has(u) && !new RegExp(`<script[^>]*src="${u.replace(/\./g, '\\.')}`).test(head));
ok(statics.length > 20 && missing.length === 0, `the head names every module the page's script imports statically (${statics.length}; not named: ${missing.join(', ') || 'none'})`);
const card = readFileSync(join(DAPP, 'swap/card.js'), 'utf8');
const cardImports = [...new Set([...card.matchAll(STATIC_IMPORT)].map((m) => m[2]).filter((u) => u.startsWith('/')).map((u) => u.split('?')[0]))];
const cardMissing = ['/swap/card.js', ...cardImports].filter((u) => !named.has(u));
ok(named.has('/swap/card.js') && cardMissing.length === 0, `and the swap card with the modules it imports (${cardImports.length + 1}; not named: ${cardMissing.join(', ') || 'none'})`);
ok(/import\('\/swap\/card\.js/.test(mod), 'which the page\'s script loads as its first tab (a card file that moved would leave a stale head)');

// 3. the card's stylesheet comes in before the tile is drawn: the routing script lets each held sheet in as it arrives (it runs ahead of their links), the page's script the rest
const first = mod.search(/\bfunction paintHx\b|\bpaintHx\(\)/);
const flip = mod.search(/querySelectorAll\('link\[rel="stylesheet"\]\[media="print"\]'\)\) l\.media = 'all'/);
ok(flip > 0 && flip < first, 'the script lets every held stylesheet in before its first draw of the tile');
const route = readFileSync(join(DAPP, 'front-route.js'), 'utf8');
ok(/addEventListener\('load',[^\n]*l\.media === 'print'\) l\.media = 'all'; \}, true\)/.test(route) && head.indexOf('/front-route.js') < head.indexOf('media="print"'), 'and the routing script, ahead of their links, lets each in as it arrives');

// 4. the card from the first paint: its Deposit side built into the page, and after it a skeleton for the sides the script draws
ok(/<div id="hx-body">\s*<!-- tile:begin -->[\s\S]*?id="hxd"[\s\S]*?<!-- tile:end -->\s*<div class="hx-sk" aria-hidden="true">/.test(page), 'the Deposit card is in the page from the first paint, with a skeleton after it, hidden from a screen reader, for its other sides');
const held = [...page.matchAll(/(?:@media \(max-width: (\d+)px\) \{ )?\.hx:has\(#hx-body:empty\), \.hx:has\(#hx-body > \.hx-sk\) \{ min-height: (\d+)px; \}/g)].map((m) => `${m[1] || 'any'}:${m[2]}`);
ok(held.join(' ') === 'any:571 640:562 370:560 356:585 334:604',`and holds the height the card settles at, at each width (${held.join(' ')}; tests/front-tile-height.mjs measures it in a browser)`);
ok(/<i class="f"><\/i><i class="f"><\/i><i class="p"><\/i><i class="g"><\/i>/.test(page), 'and has a place for each block of the card: two fields, the block under them, the button');

// 5. what the script does before it draws the tile leaves out what it can: the airdrop's closing day is written by hand, since the first toLocaleDateString of a locale
//    takes tens of milliseconds there (84 on a throttled phone, the most of any one thing the script does before the tile)
{
  const src = /const DAY_MONTHS = \[[^\]]*\];\nconst dayFmt = [^\n]*/.exec(mod)?.[0];
  ok(!!src && !/toLocaleDateString|Intl\./.test(src), 'the page writes a day by hand: dayFmt takes no Intl');
  if (src && Intl.DateTimeFormat.supportedLocalesOf('en-GB').length) {
    const dayFmt = new Function(`${src}; return dayFmt;`)();
    let bad = 0, count = 0;
    for (let sec = 1.5e9; sec < 2.2e9; sec += 86400 * 7 + 3600 * 5 + 17) { count++; if (dayFmt(sec) !== new Date(sec * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })) bad++; }
    ok(bad === 0 && dayFmt(NaN) === 'Invalid Date', `and writes a day as en-GB does, in this zone (${count} days, ${bad} written differently)`);
  }
}

// 6. the skeleton does not stay for good: a guard watches from the head (it must run before the document is read to its end, so async and first), the page's script imports the
//    stand-in for refused storage before anything else that reads storage, and the line the guard writes has its place in the card's styles (tests/front-boot.mjs loads the page
//    with storage refused, a file dropped and a file that never answers)
{
  const guardSrc = existsSync(join(DAPP, 'front-guard.js')) ? readFileSync(join(DAPP, 'front-guard.js'), 'utf8') : '';
  const guards = [...head.matchAll(/<script\b[^>]*\bsrc="\/front-guard\.js[^"]*"[^>]*>/g)].map((m) => m[0]);
  ok(guards.length === 1 && /\basync\b/.test(guards[0]) && !/type="module"/.test(guards[0]), 'the head loads the guard as a classic async script');
  const firstScript = /<script\b[^>]*\bsrc="([^"]+)"/.exec(head)?.[1] || '';
  ok(firstScript.startsWith('/front-guard.js'), `and it is the first script the head names, so it is watching before the rest (the first is ${firstScript.split('?')[0]})`);
  const imports = [...mod.matchAll(/^import\b[^\n]*$/gm)].map((m) => m[0]);
  ok(imports[0] === "import '/storage-fallback.js';", `the page's script imports the stand-in for refused storage first (the first import is ${imports[0]})`);
  ok(/\.hx-say \{/.test(page) && /\.hx-say button \{/.test(page), 'and the guard\'s line and its button are styled with the card');
  ok(guardSrc.includes("'#hx-body > .hx-sk'"), 'and the guard looks for the skeleton this page draws');
}

console.log(`\n${fails ? `${fails} FAILED, ${n} ok` : `${n} front-head checks passed`}`);
process.exit(fails ? 1 : 0);
