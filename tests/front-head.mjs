#!/usr/bin/env node
// What the front page's head asks of the host, read from dapp/index.html alone (no browser, no chain). The host sends the document first and everything the
// head names after it, so the first paint and the tile (the Swap card, which TAC is traded in) are only as early as the head lets them be:
//   1. nothing the head names holds the first paint: no stylesheet without a media query that keeps it back, no script file that is not deferred, async or a module. The small routing script (it says what
//      the first paint looks like, or sends the address on) stands in the page itself, the one inline script the page's policy lets run, after the page's first styles and before the sheets it lets in;
//   2. every module the page's own script imports statically is named in the head as a modulepreload (the script cannot start until they have all arrived, and
//      one the head leaves out is asked for only when the whole document has been read). The swap card and the modules it imports wait in the page's #warm template, which asks for
//      nothing: they are asked for together when something reaches for the card (front/main.js swcLoad), and by the routing script for a link to it;
//   3. the sheets held back in the head are let in as each arrives, by the routing script, which waits for no other (tests/front-route-pages.test.mjs runs it);
//   4. the tile is in the page (front/tile.js, by the build), beside a quiet stand-in for the visits where the card opens on something else, in the height the card settles at.
//
//   node tests/front-head.mjs
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { frontPage } from './lib/front-page.mjs';

const DAPP = join(new URL('../', import.meta.url).pathname, 'dapp');
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const page = frontPage(join(DAPP, 'index.html'));
const whole = /<head>([\s\S]*?)<\/head>/.exec(page)[1], warm = /<template id="warm">([\s\S]*?)<\/template>/.exec(whole)?.[1] || '', head = whole.replace(warm, ''), mod = /<script type="module">([\s\S]*?)<\/script>/.exec(page)[1];
const STATIC_IMPORT = /(?:^|[\n;}])\s*(?:import|export)\s*(?:[^'"();]*?\sfrom\s*)?(['"])([^'"]+)\1/g;

// 1. nothing holds the first paint
const sheets = [...head.replace(/<script>[\s\S]*?<\/script>/g, '').matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/g)].map((m) => m[0]);
ok(sheets.length > 0 && sheets.every((l) => /\bmedia="print"/.test(l)), `a stylesheet in the head is kept back with media="print" (${sheets.length} of them)`);
const scripts = [...head.matchAll(/<script\b[^>]*\bsrc="[^"]+"[^>]*>/g)].map((m) => m[0]);
ok(scripts.length > 0 && scripts.every((t) => /\b(defer|async)\b|type="module"/.test(t)), `every script file the head loads is deferred, async or a module (${scripts.length})`);
{
  const inline = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]), pins = [.../\bscript-src ([^;"]*)/.exec(head)[1].matchAll(/'sha256-([^']+)'/g)].map((m) => m[1]);
  ok(inline.length === 1 && head.includes(`<!-- route:begin -->\n<script>${inline[0]}</script>\n<!-- route:end -->`), `the routing script stands in the page, its one inline script (${inline.length})`);
  const sha = (t) => createHash('sha256').update(t || '').digest('base64'), map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(head)?.[1];
  ok(map && pins.length === 2 && pins.includes(sha(inline[0])) && pins.includes(sha(map)) && !/'unsafe-inline'/.test(/\bscript-src ([^;"]*)/.exec(head)[1]), 'and the page\'s policy lets that one and the import map stand, each by its hash, and no other');
  const run = head.indexOf('<!-- route:begin -->');
  ok(run > head.indexOf('</style>') && run < head.search(/<link rel="stylesheet"[^>]*media="print"/), 'after the page\'s first styles and before the sheets it lets in');
  const font = head.indexOf('as="font"'), sheet = head.search(/<link rel="preload"[^>]*as="style"/), sheetTags = [...head.matchAll(/<link rel="preload"[^>]*as="style"[^>]*>/g)].map((m) => m[0]).filter((t) => !/media=/.test(t));
  ok(font > 0 && font < sheet && sheetTags.length === 3 && sheetTags.every((t) => /fetchpriority="low"/.test(t)), 'the fonts the first paint is set in are asked for before the sheets it does not wait for');
}

// 2. the head names what the script imports, and the card
const named = new Set([...head.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1].split('?')[0]));
const statics = [...new Set([...mod.matchAll(STATIC_IMPORT)].map((m) => m[2]).filter((u) => u.startsWith('/')).map((u) => u.split('?')[0]))];
const missing = statics.filter((u) => !named.has(u) && !new RegExp(`<script[^>]*src="${u.replace(/\./g, '\\.')}`).test(head));
ok(statics.length > 20 && missing.length === 0, `the head names every module the page's script imports statically (${statics.length}; not named: ${missing.join(', ') || 'none'})`);
const card = readFileSync(join(DAPP, 'swap/card.js'), 'utf8');
const cardImports = [...new Set([...card.matchAll(STATIC_IMPORT)].map((m) => m[2]).filter((u) => u.startsWith('/')).map((u) => u.split('?')[0]))];
const waits = new Set([...warm.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1].split('?')[0]));
const cardMissing = ['/swap/card.js', ...cardImports].filter((u) => !named.has(u) && !waits.has(u));
ok(waits.has('/swap/card.js') && !named.has('/swap/card.js') && cardMissing.length === 0, `the swap card waits in #warm with the modules it imports that the page has not asked for (${waits.size} in all; named nowhere: ${cardMissing.join(', ') || 'none'})`);
ok([...waits].every((u) => !named.has(u)), 'and nothing is named in both');
ok(/const swcWarm = [^\n]*'#warm'[^\n]*append\(t\.content\)/.test(mod) && /const swcLoad = [^\n]*swcWarm\(\), import\('\/swap\/card\.js/.test(mod), 'the page\'s script asks for them together when it loads the card');

// 3. the sheets kept back: the page's own, whole, then the two it opens later
ok(sheets.map((l) => /href="([^"?]+)/.exec(l)[1]).join(' ') === '/front/page.css /front/wallet.css /swap/card.css' && /\bid="page-css"/.test(sheets[0]), 'the page\'s own sheet comes first, by the name the routing script knows it by, then the wallet\'s and the card\'s');

// 4. the skeleton
ok(/<div id="hx-body"><!-- tile:begin --><div class="hx-b swc hxd-b" id="hx-panel"[\s\S]*?id="hxd"[\s\S]*?<button class="go" type="button" id="sf-go">[^<]+<\/button>[\s\S]*?<!-- tile:end --><div class="hx-sk" aria-hidden="true">/.test(page), 'the tile is in the page, its coins, amount and button, with the stand-in after it, hidden from a screen reader');
const held = [...page.matchAll(/(?:@media \(max-width: (\d+)px\) \{ )?\.hx:has\(#hx-body:empty\), \.hx:has\(#hx-body > \.hx-sk\) \{ min-height: (\d+)px; \}/g)].map((m) => `${m[1] || 'any'}:${m[2]}`);
ok(held.join(' ') === 'any:535 640:529 399:544 337:553', `and holds the height the card settles at, at each width (${held.join(' ')}; tests/front-tile-height.mjs measures it in a browser)`);
ok(/<i class="f"><\/i><i class="f"><\/i><i class="p"><\/i><i class="g"><\/i>/.test(page), 'and the stand-in has a place for each block of the card: two fields, the block under them, the button');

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
