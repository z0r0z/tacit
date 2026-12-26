// The one-file wallet carries three of its four fonts cut down to what it draws with them (build/tacit-v2-dapp/fonts/, made from dapp/fonts/ by
// subset-fonts.sh); IBM Plex Mono is carried whole, because its licence reserves its name for unmodified copies.
// Checked here: the page embeds those files; every character the page's own text and styles hold is one the fonts were cut to keep; nothing but the
// wordmark is set in italics (the one face cut down to a single word); and, in a real Chrome, a cut font draws all of that exactly as the full font does:
// the same pixels, the same widths for every pair of characters (kerning, ligatures), the same tabular figures, at each weight the page uses.
//   node build/tacit-v2-dapp/build.mjs && node --test tests/tacit-v2-dapp-fonts.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const html = readFileSync(at('../build/tacit-v2-dapp/dist/tacit-v2.html'), 'utf8');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// family and style -> the full font the cut one was made from, and the weights the page's styles ask of it
const FULL = {
  'Schibsted Grotesk normal': { file: 'schibsted-grotesk-latin.woff2', weights: [400, 500, 600] },
  'IBM Plex Mono normal': { file: 'ibm-plex-mono-400-latin.woff2', weights: [400] },
  'Instrument Serif normal': { file: 'instrument-serif-400-latin.woff2', weights: [400] },
  'Instrument Serif italic': { file: 'instrument-serif-400i-latin.woff2', weights: [400] },
};
// what the page embeds for each: a cut file, or for IBM Plex Mono the full one
const CUT = { 'Schibsted Grotesk normal': '../build/tacit-v2-dapp/fonts/schibsted-grotesk.woff2', 'IBM Plex Mono normal': '../dapp/fonts/ibm-plex-mono-400-latin.woff2', 'Instrument Serif normal': '../build/tacit-v2-dapp/fonts/instrument-serif-400.woff2', 'Instrument Serif italic': '../build/tacit-v2-dapp/fonts/instrument-serif-400i.woff2' };
// characters the page shows that none of its fonts ever held: the system's font draws them, before the cut and after
const NEVER_HELD = '\u2192\u2197\u2248';

const style = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
const faces = [...style.matchAll(/@font-face \{ font-family: '([^']+)'; font-weight: ([^;]+); font-style: ([^;]+); src: url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\) format\('woff2'\); \}/g)]
  .map(([, family, weight, look, data]) => ({ family, weight, look, data, key: `${family} ${look}` }));
const css = style.replace(/@font-face \{[^}]*\}/g, '');
const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n').replace(/`[^`\\]{20000,}`/g, '``');   // (without the packed WebAssembly's text)
const markup = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
const wordmark = markup.match(/<span class="bt"><b>([^<]*)<\/b>/)?.[1] || '';

// every character past ASCII that the page can draw: written out in its markup, escaped in its script (the bundle is ASCII), or put in by a style's `content`
const shown = (c) => c > 0x9f && !(c >= 0x202a && c <= 0x202e) && !(c >= 0x2066 && c <= 0x2069) && c !== 0x2028 && c !== 0x2029 && c !== 0xfeff && c < 0xd800;
function pageChars() {
  const set = new Set();
  const add = (c) => { if (shown(c)) set.add(String.fromCodePoint(c)); };
  for (const ch of markup) add(ch.codePointAt(0));
  for (const ch of script) add(ch.codePointAt(0));
  for (const m of script.matchAll(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g)) add(parseInt(m[1] || m[2] || m[3], 16));
  for (const m of css.matchAll(/content:"([^"]*)"/g)) {
    for (const e of m[1].matchAll(/\\([0-9a-fA-F]{1,6}) ?/g)) add(parseInt(e[1], 16));
    for (const ch of m[1].replace(/\\[0-9a-fA-F]{1,6} ?/g, '')) add(ch.codePointAt(0));
  }
  return [...set].sort();
}
const ASCII = Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i));
const extra = pageChars();
const hexOf = (ch) => 'U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');

test('the page embeds the three cut fonts and the whole mono one, together a fraction of the full ones', () => {
  assert.deepEqual(faces.map((f) => f.key).sort(), Object.keys(CUT).sort());
  let full = 0, cut = 0;
  for (const f of faces) {
    const file = readFileSync(at(CUT[f.key]));
    assert.equal(f.data, file.toString('base64'), `${f.key}: the page embeds the committed file`);
    cut += file.length; full += readFileSync(at(`../dapp/fonts/${FULL[f.key].file}`)).length;
  }
  assert.ok(cut < full * 0.6, `the embedded fonts (${cut} bytes) are well under the full ones (${full})`);
  assert.match(readFileSync(at('../dapp/fonts/IBM-Plex-Mono-OFL.txt'), 'utf8'), /Reserved Font Name "Plex"/);   // (why that one is not cut)
  assert.equal(faces.find((f) => f.family === 'Schibsted Grotesk').weight, '400 600');
});

test('every character the page holds is one the fonts were cut to keep, or one no font of the page ever held', () => {
  const sh = readFileSync(at('../build/tacit-v2-dapp/subset-fonts.sh'), 'utf8');
  const kept = new Set();
  for (const part of sh.match(/^TEXT='([^']+)'/m)[1].split(',')) {
    const [a, b] = part.replace('U+', '').split('-').map((x) => parseInt(x, 16));
    for (let c = a; c <= (b ?? a); c++) kept.add(String.fromCodePoint(c));
  }
  for (const ch of ASCII) assert.ok(kept.has(ch), `${hexOf(ch)} is kept`);
  const out = extra.filter((ch) => !kept.has(ch) && !NEVER_HELD.includes(ch));
  assert.deepEqual(out.map(hexOf), [], 'a character of the page is outside the cut fonts: add it to TEXT in subset-fonts.sh and run it again');
  assert.ok(extra.includes('\u2026') && extra.includes('\u00b7') && extra.includes('\u203a'), 'the reading finds the page\u2019s escaped, written and styled characters');
  // the wordmark's letters are the italic face's whole list
  const mark = sh.match(/^WORDMARK='([^']+)'/m)[1].split(',').map((x) => String.fromCodePoint(parseInt(x.replace('U+', ''), 16))).sort().join('');
  assert.equal(mark, [...new Set(wordmark)].sort().join(''));
});

test('nothing but the wordmark is set in italics', () => {
  assert.equal(wordmark, 'tacit');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /italic|oblique/.test(body)).map(([, sel]) => sel.trim());
  assert.ok(rules.length >= 1);
  for (const sel of rules) assert.equal(sel, '.brand b', `an italic style on ${sel}`);
  assert.equal(script.match(/italic|oblique/g), null, 'the script sets no italic style');
  // elements a browser draws in italics unless a style says otherwise
  for (const text of [markup, script]) {
    assert.equal(text.match(/<(em|cite|dfn|var|address)[\s>]/), null);
    for (const [, inside] of text.matchAll(/<i(?:\s[^>]*)?>([^<]*)/g)) if (inside.trim()) assert.equal(inside, 'V2 Starfish');
  }
  // (the one <i> with text is the header's small label, which its own style sets upright)
  assert.match(css, /\.brand i[^{}]*\{[^{}]*font:400 [^;}]*var\(--code\)/);
});

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
after(() => browser.close());

test('in Chrome, each cut font draws the page\u2019s characters exactly as the full font does', { timeout: 600_000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const list = faces.map((f, i) => ({ i, key: f.key, weight: f.weight, look: f.look, weights: FULL[f.key].weights, cut: f.data, full: readFileSync(at(`../dapp/fonts/${FULL[f.key].file}`)).toString('base64') }));
  const rule = (name, f, data) => `@font-face { font-family: '${name}'; font-weight: ${f.weight}; font-style: ${f.look}; src: url(data:font/woff2;base64,${data}) format('woff2'); }`;
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>${list.map((f) => rule(`full-${f.i}`, f, f.full) + rule(`cut-${f.i}`, f, f.cut)).join('\n')}</style><body></body>`);
  // real lines of the page's own text, for the pairs and ligatures its words hold
  const lines = [...new Set(markup.replace(/<[^>]+>/g, '\n').split('\n').map((s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim()).filter((s) => s.length > 12 && s.length < 80))].slice(0, 60);
  assert.ok(lines.length > 20, 'the page\u2019s text was read');
  const got = await page.evaluate(async ({ list, chars, lines, wordmark }) => {
    const out = [];
    const canvas = document.createElement('canvas'); canvas.width = 1500; canvas.height = 64;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const draw = (font, text) => {
      ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.font = font; ctx.fillStyle = '#000'; ctx.textBaseline = 'alphabetic'; ctx.fillText(text, 6, 46);
      const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let h = 2166136261, ink = 0;
      for (let k = 3; k < d.length; k += 4) { if (d[k]) ink++; h = Math.imul(h ^ d[k], 16777619); }
      return { h: h >>> 0, ink, w: ctx.measureText(text).width };
    };
    for (const f of list) {
      const italic = f.look === 'italic';
      for (const weight of f.weights) {
        const spec = (name, px) => `${f.look} ${weight} ${px}px "${name}"`;
        await Promise.all([document.fonts.load(spec(`full-${f.i}`, 20), 'tacit'), document.fonts.load(spec(`cut-${f.i}`, 20), 'tacit')]);
        const r = { key: f.key, weight, loaded: document.fonts.check(spec(`full-${f.i}`, 20), 'tacit') && document.fonts.check(spec(`cut-${f.i}`, 20), 'tacit'), differ: [], rows: 0, pairs: 0, ink: 0 };
        // what this face draws: the wordmark alone for the italic one; every character, and the page's lines, for the others. The sizes are the page's
        // own range (whole sizes of 8 to 18 px are where macOS fits small text to the pixel grid, and where a font cut without care draws differently)
        const rows = italic ? [wordmark, ...wordmark] : [...lines, 'fi fl ff ffi ffl AV To Wa 0123456789 1,111.11'];
        if (!italic) for (let k = 0; k < chars.length; k += 24) rows.push(chars.slice(k, k + 24).join(''));
        const sized = italic ? [[31, rows], [32, rows]] : [...[10.5, 11, 12, 13, 14, 15, 16, 18, 26, 34].map((px) => [px, rows]), [14, chars], [34, chars]];
        for (const [px, texts] of sized) for (const text of texts) {
          const a = draw(spec(`full-${f.i}`, px), text), b = draw(spec(`cut-${f.i}`, px), text);
          r.rows++; r.ink += b.ink;
          if (a.h !== b.h || a.w !== b.w || a.ink !== b.ink) r.differ.push(`${px}px ${JSON.stringify(text)}`);
        }
        // each pair of characters takes the same room (kerning and ligatures)
        const pairOf = italic ? [...new Set(wordmark)] : chars;
        ctx.font = spec(`full-${f.i}`, 32); const wide = new Map();
        for (const x of pairOf) for (const y of pairOf) wide.set(x + y, ctx.measureText(x + y).width);
        ctx.font = spec(`cut-${f.i}`, 32);
        for (const x of pairOf) for (const y of pairOf) { r.pairs++; if (ctx.measureText(x + y).width !== wide.get(x + y)) r.differ.push(`pair ${JSON.stringify(x + y)}`); }
        // the cut font is really the one drawing: a made-up family's fallback draws the wordmark differently
        r.own = draw(spec(`cut-${f.i}`, 32), wordmark).h !== draw(`${f.look} ${weight} 32px "no-such-family"`, wordmark).h;
        out.push(r);
      }
    }
    // tabular figures, through the page's own style property
    const width = (family, figures, tabular) => {
      const s = document.createElement('span'); s.textContent = figures;
      s.style.cssText = `font: 500 14px "${family}"; position: absolute; white-space: pre; font-variant-numeric: ${tabular ? 'tabular-nums' : 'normal'}`;
      document.body.append(s); const w = s.getBoundingClientRect().width; s.remove(); return w;
    };
    const sans = list.find((f) => f.key === 'Schibsted Grotesk normal').i;
    const figs = {};
    for (const who of ['full', 'cut']) for (const t of [true, false]) for (const d of ['1111111111', '0000000000', '1,234.50']) figs[`${who} ${t} ${d}`] = width(`${who}-${sans}`, d, t);
    return { out, figs };
  }, { list, chars: [...ASCII, ...extra], lines, wordmark });
  await page.close();
  assert.equal(got.out.length, 6);
  for (const r of got.out) {
    assert.ok(r.loaded, `${r.key} ${r.weight}: both fonts loaded`);
    assert.ok(r.own, `${r.key} ${r.weight}: the cut font, not a fallback, draws the wordmark`);
    assert.ok(r.ink > 1000, `${r.key} ${r.weight}: something was drawn`);
    assert.deepEqual(r.differ.slice(0, 12), [], `${r.key} ${r.weight}: ${r.differ.length} of ${r.rows} drawings and ${r.pairs} pairs differ`);
  }
  const f = got.figs;
  for (const d of ['1111111111', '0000000000', '1,234.50']) for (const t of [true, false]) assert.equal(f[`cut ${t} ${d}`], f[`full ${t} ${d}`], `figures ${d}, tabular ${t}`);
  assert.equal(f['cut true 1111111111'], f['cut true 0000000000'], 'tabular figures are one width');
  assert.notEqual(f['cut false 1111111111'], f['cut true 1111111111'], 'and the font\u2019s own figures are not, so the style really switches them');
});
