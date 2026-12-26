// Builds the one-file Starfish beta wallet: build/tacit-v2-dapp/dist/tacit-v2.html
//   node build/tacit-v2-dapp/build.mjs
// Everything the page runs is bundled from this repository's own wallet modules (dapp/starfish/wallet/*, dapp/evm-wallet.js and friends), the
// wallet's WebAssembly (dapp/starfish/wallet/tacit_wallet_v2_bg.wasm, carried as the committed vendor/wallet-wasm.lzma) and four font files (three of them
// the cut ones in fonts/). The output is byte-for-byte reproducible from the same sources and the same esbuild version (the repository root's
// package-lock.json).
import { build, transform, version as ESBUILD_VERSION } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execSync, execFileSync } from 'node:child_process';
import { pruneCss } from './prune-css.mjs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
// `npm ci` at the root installs the esbuild this file is made with. build/ has its own lockfile and a different esbuild, and `import 'esbuild'` takes build/node_modules first when it is installed.
const LOCKED_ESBUILD = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')).packages['node_modules/esbuild'].version;
if (ESBUILD_VERSION !== LOCKED_ESBUILD) {
  throw new Error(`build: esbuild ${ESBUILD_VERSION} is loaded but the root package-lock.json pins ${LOCKED_ESBUILD}: run \`npm ci\` at the repository root and build without build/node_modules (it carries the other esbuild)`);
}
const DAPP = join(ROOT, 'dapp');
const WALLET = join(DAPP, 'starfish', 'wallet');

const must = (text, find, to, what) => {
  if (!text.includes(find)) throw new Error(`build: the anchor for "${what}" is not in the source any more`);
  return text.replace(find, to);
};
// the few places the site's own modules assume the site: the beta only, the wasm from memory, the stylesheet inlined
const TRANSFORMS = {
  [join(WALLET, 'starfish-v2.js')]: (t) => {
    t = must(t, "export const V2_ALPHA = (() => { try { return new URL(globalThis.location.href).searchParams.get('net') === 'alpha'; } catch { return false; } })();", 'export const V2_ALPHA = false;', 'beta only');
    // the alpha is not in this file: its flag reads as the constant false where it is used (the bundler then drops the alpha's branches and texts), and its deployment is not carried
    t = t.replace(/(?<!const )\bV2_ALPHA\b/g, 'false');
    t = must(t, /\n  alpha: Object\.freeze\(\{[^}]*\}\),/.exec(t)?.[0] ?? '<no alpha deployment>', '', 'no alpha deployment');
    return must(t, "let styled = typeof document === 'undefined';", 'let styled = true;', 'inline stylesheet');
  },
  [join(DAPP, 'vendor', 'bip39-english.js')]: packWords,
  // the private route carries the house leader and the deposit-address relay here: the addresses of the services this file never calls are not carried
  [join(DAPP, 'private-route.js')]: (t) => {
    t = must(t, "keeper: 'https://tacit-evm-pool-keepers.onrender.com',", "keeper: '',", 'no keeper address');
    t = must(t, "rpc: { url: 'https://tacit-evm-pool-rpc.onrender.com',", "rpc: { url: '',", 'no read gateway address');
    return must(t, "btcPool: { url: 'https://tacit-btc-pool-relay-mainnet.onrender.com',", "btcPool: { url: '',", 'no Bitcoin relay address');
  },
  [join(WALLET, 'starfish-v2-wallet.js')]: (t) => {
    t = must(t, 'initWasm().then(', 'initWasm({ module_or_path: globalThis.__tacitWasm }).then(', 'wasm from memory');
    t = must(t, '  V2_ALPHA, V2_ASSETS,', '  V2_ASSETS,', 'alpha flag import');
    return t.replace(/(?<!const )\bV2_ALPHA\b/g, 'false');
  },
};
// the BIP-39 list (2,048 sorted words) is carried with each word's shared start given as a digit ("3ility" = the first 3 letters of the word before, then "ility"):
// the build checks it reads back as the very list in the file, whose SHA-256 the file names
function packWords(t) {
  const m = /^(export const WORDS = ')([a-z ]+)('\.split\(' '\);)\s*$/m.exec(t.split('\n').filter((l) => !l.startsWith('//')).join('\n'));
  if (!m) throw new Error('build: the word list is not in the shape the build knows');
  const words = m[2].split(' ');
  if (words.length !== 2048 || createHash('sha256').update(words.join('\n') + '\n').digest('hex') !== '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda') throw new Error('build: the word list is not the BIP-39 English list');
  let p = '', enc = '';
  for (const w of words) { let i = 0; while (i < 9 && i < p.length && i < w.length && p[i] === w[i]) i++; enc += i + w.slice(i); p = w; }
  let q = ''; if (enc.match(/\d\D+/g).map((x) => (q = q.slice(0, +x[0]) + x.slice(1))).join(' ') !== m[2]) throw new Error('build: the packed word list does not read back');
  return `export const WORDS = (() => { let p = ''; return '${enc}'.match(/\\d\\D+/g).map((x) => (p = p.slice(0, +x[0]) + x.slice(1))); })();`;
}
const plugin = {
  name: 'wasm-inline',
  setup(b) {
    // the site's absolute imports ('/starfish/wallet/x.js?cb=…') are files under dapp/
    b.onResolve({ filter: /^\// }, (a) => (a.importer ? { path: join(DAPP, a.path.split('?')[0]) } : null));
    b.onLoad({ filter: /\.js$/ }, (a) => {
      const f = TRANSFORMS[a.path];
      if (!f) return null;
      return { contents: f(readFileSync(a.path, 'utf8')), loader: 'js', resolveDir: dirname(a.path) };
    });
  },
};

const out = await build({
  entryPoints: [join(HERE, 'src', 'entry.js')],
  bundle: true, write: false, format: 'iife', target: 'es2022', platform: 'browser',
  legalComments: 'none', charset: 'ascii', logLevel: 'warning', plugins: [plugin],
  define: { 'import.meta.url': '"about:blank"' }, minify: true,
});
let code = out.outputFiles[0].text;
const scriptText = code;   // (before the wasm text goes in front of it)
if (/\bfetch\(\s*['"`]\//.test(code)) throw new Error('build: a relative fetch is in the bundle');
const wasmFile = readFileSync(join(WALLET, 'tacit_wallet_v2_bg.wasm'));
// The wasm's custom sections go (the function-name table for stack traces is 44% of the file; producers and target_features are notes): the code,
// data, imports and exports stay byte for byte, so anyone can strip the site's file the same way and compare.
const wasm = stripCustom(wasmFile);
function stripCustom(b) {
  if (b.readUInt32BE(0) !== 0x0061736d) throw new Error('build: the wallet wasm is not WebAssembly');
  const keep = [b.subarray(0, 8)];
  for (let p = 8; p < b.length;) {
    const start = p, id = b[p++]; let n = 0, s = 0, x;
    do { x = b[p++]; n |= (x & 0x7f) << s; s += 7; } while (x & 0x80);
    if (id !== 0) keep.push(b.subarray(start, p + n));
    p += n >>> 0;
  }
  return Buffer.concat(keep);
}
if (!WebAssembly.validate(wasm)) throw new Error('build: the stripped wasm does not validate');
{ const a = new WebAssembly.Module(wasmFile), z = new WebAssembly.Module(wasm), sig = (m) => JSON.stringify([WebAssembly.Module.imports(m), WebAssembly.Module.exports(m)]);
  if (sig(a) !== sig(z)) throw new Error('build: stripping changed the wasm\'s imports or exports'); }
// carried as raw LZMA1 (xz's encoder, `pack-wasm.mjs`; about 30% smaller than deflate on this file) under basE91 text, unpacked by the page's own small
// decoder (src/unpack.js). The packed bytes are a committed input; the build checks that they unpack to exactly the stripped wasm above.
const packed = readFileSync(join(HERE, 'vendor', 'wallet-wasm.lzma'));
// written in a template literal with 91 symbols (printable ASCII but ` \\ $ <), 13 or 14 bits per two symbols (basE91): 8% smaller than base64
const B91 = [...Array(95)].map((_, i) => String.fromCharCode(32 + i)).filter((c) => !'`\\$<'.includes(c)).join('');
if (B91.length !== 91) throw new Error('build: the text alphabet is not 91 symbols');
function b91(buf) {
  let out = '', b = 0, n = 0;
  for (const byte of buf) {
    b |= byte << n; n += 8;
    if (n > 13) {
      let v = b & 8191;
      if (v > 88) { b >>= 13; n -= 13; } else { v = b & 16383; b >>= 14; n -= 14; }
      out += B91[v % 91] + B91[(v / 91) | 0];
    }
  }
  if (n) { out += B91[b % 91]; if (n > 7 || b > 90) out += B91[(b / 91) | 0]; }
  return out;
}
// the page's unpacker, also run here on the text it gets
const unpackSrc = (await transform('unpack=' + readFileSync(join(HERE, 'src', 'unpack.js'), 'utf8'), { minify: true, charset: 'ascii', target: 'es2022', logLevel: 'warning' })).code.trim().replace(/^unpack=/, '').replace(/;$/, '');
const text = b91(packed);
if (/`|\\|\$\{|<\/script/i.test(text)) throw new Error('build: the wasm text holds a character a template literal cannot');
// the light or dark switch goes first in the script, ahead of the unpacking, so a chosen look does not flash the other
const theme = (await transform(readFileSync(join(HERE, 'src', 'theme.js'), 'utf8'), { minify: true, charset: 'ascii', target: 'es2022', logLevel: 'warning' })).code.trim();
const back = Buffer.from(await eval(unpackSrc)(text, wasm.length));
if (Buffer.compare(back, wasm) !== 0) throw new Error('build: the wasm text does not unpack to the stripped wasm (run node build/tacit-v2-dapp/pack-wasm.mjs)');
// PACK_JS=1 writes dist/tacit-v2-packed.html instead: the page's own program is carried LZMA-packed too, and a small first script unpacks it and runs it as a
// second inline script whose SHA-256 the page's policy also names (the policy still has no 'unsafe-eval' and no host). It needs `xz` at build time.
const PACK_JS = process.env.PACK_JS === '1';
let jsHash = '';
if (PACK_JS) {
  const js = scriptText.replace(/<\/script/gi, '<\\/script');
  const rawJs = execFileSync('xz', ['--format=raw', '--lzma1=preset=9e,lc=3,lp=0,pb=0,nice=273', '-c'], { input: Buffer.from(js, 'utf8'), maxBuffer: 1 << 28 });
  const jsText = b91(rawJs);
  if (/`|\\|\$\{|<\/script/i.test(jsText)) throw new Error('build: the script text holds a character a template literal cannot');
  if (Buffer.from(await eval(unpackSrc)(jsText, Buffer.byteLength(js))).toString('utf8') !== js) throw new Error('build: the packed script does not unpack to itself');
  jsHash = createHash('sha256').update(js, 'utf8').digest('base64');
  code = `${theme}const U=${unpackSrc};globalThis.__tacitWasm=U(\`${text}\`,${wasm.length});U(\`${jsText}\`,${Buffer.byteLength(js)}).then((b)=>{const s=document.createElement('script');s.textContent=new TextDecoder().decode(b);document.body.append(s)});`;
} else {
  code = `${theme}\nglobalThis.__tacitWasm=(${unpackSrc})(\`${text}\`,${wasm.length});\n` + code;
  code = code.replace(/<\/script/gi, '<\\/script');
}

// the page's fonts, three of them cut down to what the page draws with them (fonts/, made from dapp/fonts/ by subset-fonts.sh, which says what stays and why
// the fourth is whole): a character outside them is drawn by the system's font. The italic face holds only the wordmark's letters.
const WORDMARK = 'tacit';
const font = (family, weight, style, file) => `@font-face { font-family: '${family}'; font-weight: ${weight}; font-style: ${style}; src: url(data:font/woff2;base64,${readFileSync(file).toString('base64')}) format('woff2'); }`;
const cutFont = (name) => join(HERE, 'fonts', name);
const fonts = [font('Schibsted Grotesk', '400 600', 'normal', cutFont('schibsted-grotesk.woff2')), font('IBM Plex Mono', 400, 'normal', join(DAPP, 'fonts', 'ibm-plex-mono-400-latin.woff2')), font('Instrument Serif', 400, 'normal', cutFont('instrument-serif-400.woff2')), font('Instrument Serif', 400, 'italic', cutFont('instrument-serif-400i.woff2'))].join('\n');
const walletPage = readFileSync(join(WALLET, 'index.html'), 'utf8');
const css = walletPage.match(/<style>([\s\S]*?)<\/style>/)[1].split('\n').filter((l) => !l.startsWith('@font-face')).join('\n');
const symbols = walletPage.match(/<svg width="0"[\s\S]*?<\/svg>/)[0];
if (/https?:\/\//.test(symbols.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, ''))) throw new Error('build: the logos link to another site');

const hash = createHash('sha256').update(code, 'utf8').digest('base64');
let html = readFileSync(join(HERE, 'template.html'), 'utf8');
if (!html.includes(`<span class="bt"><b>${WORDMARK}</b>`)) throw new Error('build: the wordmark is not the word the italic font was cut for (see subset-fonts.sh)');
const fill = (k, v) => { html = html.split(`@@${k}@@`).join(''); html = html.replace(`@@${k}`, v); };   // (placeholders are filled by index below)
const put = (k, v) => { const at = html.indexOf(`@@${k}@@`); if (at < 0) throw new Error(`build: no ${k} slot`); html = html.slice(0, at) + v + html.slice(at + k.length + 4); };
let commit = 'main'; try { commit = execSync('git rev-parse HEAD', { cwd: ROOT }).toString().trim(); } catch { /* a copy without git */ }
// a style rule whose class, id or attribute names are nowhere in the page's markup or script cannot match anything the page ever has, so it is not carried
const haystack = scriptText + theme + html.replace(/@@[A-Z_0-9]+@@/g, '') + symbols;
const dropped = [];
const mincss = async (t) => { const r = pruneCss((await transform(t, { loader: 'css', minify: true, charset: 'ascii', logLevel: 'warning' })).code.trim(), haystack); dropped.push(...r.dropped); return r.css; };
put('COMMIT', commit); put('SCRIPT_HASH', PACK_JS ? `${hash}' 'sha256-${jsHash}` : hash); put('FONTS', fonts); put('BASE_CSS', await mincss(css)); put('V2_CSS', await mincss(readFileSync(join(WALLET, 'v2.css'), 'utf8'))); put('DAPP_CSS', await mincss(readFileSync(join(HERE, 'dapp.css'), 'utf8'))); put('SYMBOLS', symbols);
if (process.env.CSS_DROPPED) console.log(dropped.join('\n'));
if (html.replace('@@SCRIPT@@', '').includes('@@')) throw new Error('build: a slot was not filled');   // checked before the script goes in: its wasm text may hold @@
put('SCRIPT', code);
mkdirSync(join(HERE, 'dist'), { recursive: true });
const file = join(HERE, 'dist', PACK_JS ? 'tacit-v2-packed.html' : 'tacit-v2.html');
writeFileSync(file, html);
const sha = createHash('sha256').update(html).digest('hex');
// (the file's size in bytes: the page holds a few characters that take more than one)
const size = Buffer.byteLength(html);
if (PACK_JS) { console.log(`${file}\n${size} bytes\nsha256 ${sha}`); process.exit(0); }
const named = `tacit-v2-${sha.slice(0, 12)}.html`;
for (const f of readdirSync(join(HERE, 'dist'))) if (/^tacit-v2-[0-9a-f]{12}\.html$/.test(f)) rmSync(join(HERE, 'dist', f));   // only this build's fingerprint copy stays
writeFileSync(join(HERE, 'dist', named), html);
writeFileSync(join(HERE, 'dist', 'SHA256SUMS'), `${sha}  tacit-v2.html\n${sha}  ${named}\n`);
console.log(`${file}\n${size} bytes\nsha256 ${sha}\nscript sha256 (base64, the CSP hash) ${hash}`);
