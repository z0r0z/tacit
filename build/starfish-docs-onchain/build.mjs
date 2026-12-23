// Builds the on-chain snapshot of the Starfish docs: ONE self-contained HTML document (inline CSS, no script, no font, no image, no relative link)
// made from the site's docs pages, with the "For researchers" section and its static companions:
//   dapp/starfish/docs/index.html               the docs page, #researchers included          -> part "docs"
//   dapp/starfish/docs/how-it-works/index.html  the plain-words guide                         -> part "how"
//   dapp/starfish/docs/privacy/index.html       what is hidden, public and checked            -> part "privacy"
// The proofs the researchers section links to (Lean files, reviews, pins) live on GitHub and IPFS and are linked, not copied: a link in the
// snapshot is a plain https address, so reading the snapshot loads nothing.
//
//   node build/starfish-docs-onchain/build.mjs            write dist/starfish-docs.html and dist/manifest.json
//   node build/starfish-docs-onchain/build.mjs --chunks   also write out/chunkNN.initcode.hex (the data-contract creation code, git-ignored)
//   node build/starfish-docs-onchain/build.mjs --check    change nothing; exit 1 if dist/ is not what the docs pages now build to
//
// The same three source files give the same bytes under either jsdom below: nothing here reads the clock, the git commit or
// the network. The sources' SHA-256 are written into the page, so the snapshot says which version of the docs it is.
import { keccak_256 } from '@noble/hashes/sha3';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// jsdom: the repo root lists jsdom 30 (Node 22+) as a dev dependency, which a CI run on Node 20 (`npm ci --omit=dev`) does not install; tests/ lists
// jsdom 24 (Node 18+), which it does. The first that loads is used: both give the same bytes (`node build/starfish-docs-onchain/build.mjs --check` passes under each).
const { JSDOM } = await (async () => {
  try { const m = await import('jsdom'); return m.JSDOM ? m : m.default; } catch { return createRequire(new URL('../../tests/', import.meta.url))('jsdom'); }
})();

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const SITE = 'https://tacit.finance';
export const EIP170 = 24576;
export const MAX_PAYLOAD = EIP170 - 1;      // each chunk is `00` (STOP) + a slice of the page
export const PARTS = [
  { id: 'docs', file: 'dapp/starfish/docs/index.html', route: '/starfish/docs/', prefix: '', title: 'Docs and For researchers' },
  { id: 'how', file: 'dapp/starfish/docs/how-it-works/index.html', route: '/starfish/docs/how-it-works/', prefix: 'hiw-', title: 'How it works' },
  { id: 'privacy', file: 'dapp/starfish/docs/privacy/index.html', route: '/starfish/docs/privacy/', prefix: 'prv-', title: 'Privacy' },
];

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const keccak = (b) => Buffer.from(keccak_256(b)).toString('hex');
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// the style the pages share: the first page's, plus the rules only another page has (its <pre> blocks), without the web fonts
function styles(sheets) {
  const lines = [];
  const seen = new Set();
  const skip = /^(\.toc ol |\.toc a::before |\.shelf \{|  \.tally \{)/;
  const art = /^\s*(\.hero-art|\.star\b|@keyframes sf-)/;   // the page's animated drawing is not in the snapshot
  sheets.forEach((css, i) => {
    for (let l of css.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')) {
      if (/^@font-face/.test(l)) continue;
      if (art.test(l) || (i > 0 && skip.test(l))) continue;
      const t = l.replace(/\s+$/, '');
      if (!t.trim() || seen.has(t)) continue;
      seen.add(t);
      lines.push(t);
    }
  });
  return lines.join('\n');
}

const ROUTES = Object.fromEntries(PARTS.map((p) => [p.route, `#part-${p.id}`]));

// one page's <main> as a part of the snapshot
function part(p, source) {
  const doc = new JSDOM(source).window.document;
  const main = doc.querySelector('main');
  if (!main) throw new Error(`${p.file}: no <main>`);
  for (const el of main.querySelectorAll('.hero-art, script, style, link, iframe, img, object, embed, video, audio, form, input, button')) el.remove();
  const ids = new Set([...main.querySelectorAll('[id]')].map((e) => e.id));
  const pre = (v) => (ids.has(v) ? p.prefix + v : v);
  for (const el of main.querySelectorAll('[id]')) el.id = pre(el.id);
  for (const el of main.querySelectorAll('[aria-labelledby],[aria-controls],[aria-describedby],[for]')) {
    for (const a of ['aria-labelledby', 'aria-controls', 'aria-describedby', 'for']) if (el.hasAttribute(a)) el.setAttribute(a, el.getAttribute(a).split(/\s+/).map(pre).join(' '));
  }
  for (const a of main.querySelectorAll('a[href]')) {
    const h = a.getAttribute('href');
    if (h.startsWith('#')) { a.setAttribute('href', '#' + pre(h.slice(1))); continue; }
    if (/^https:\/\//.test(h)) continue;
    if (!h.startsWith('/') || h.startsWith('//')) throw new Error(`${p.file}: a link the snapshot cannot place: ${h}`);
    const [path, frag] = [h.split('#')[0], h.includes('#') ? h.slice(h.indexOf('#') + 1) : ''];
    const bare = path.split('?')[0];
    if (ROUTES[bare] && !path.includes('?')) {
      // a link to another part of the snapshot; a link to a place in it keeps its place (the part that owns it prefixes its ids)
      const to = PARTS.find((q) => q.route === bare);
      a.setAttribute('href', frag ? `#${to.prefix}${frag}` : ROUTES[bare]);
    } else a.setAttribute('href', SITE + h);
    a.removeAttribute('download');
  }
  const inner = main.innerHTML.replace(/<!--[\s\S]*?-->/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n');
  return { css: doc.querySelector('style').textContent, html: `<section class="part" id="part-${p.id}" aria-label="${esc(p.title)}">\n${inner}\n</section>` };
}

export function build() {
  const sources = PARTS.map((p) => { const b = readFileSync(join(ROOT, p.file)); return { ...p, sha256: sha256(b), text: b.toString('utf8') }; });
  const parts = sources.map((s) => part(s, s.text));
  const css = styles(parts.map((p) => p.css));
  const body = `<style>
.snap { margin: 0 auto; max-width: 1180px; padding: 20px 20px 0; }
.snap .box { border: 1px solid var(--hair-2); border-radius: 14px; background: var(--card); padding: 16px 20px; color: var(--mute); font-size: 13px; }
.snap h1 { font: 400 28px/1.15 var(--serif); margin: 0 0 8px; color: var(--ink); max-width: none; }
.snap p { margin: 6px 0; }
.snap ul { margin: 8px 0 0; padding-left: 18px; }
.snap code { word-break: break-all; }
.part { max-width: 1180px; margin: 0 auto; padding: 0 20px; }
.part + .part { border-top: 2px solid var(--hair-2); margin-top: 40px; padding-top: 24px; }
</style>`;
  const banner = `<aside class="snap"><div class="box">
<h1>Tacit V2 Starfish docs: a copy stored on Ethereum</h1>
<p>This page is a snapshot of the Starfish beta docs, including the section For researchers, kept as an ERC-8244 page so it can be read without tacit.finance. It has three parts: <a href="#part-docs">the docs</a> (<a href="#researchers">For researchers</a> is in it), <a href="#part-how">how it works</a> and <a href="#part-privacy">privacy</a>.</p>
<p>It loads nothing: no script, no font, no image. Its links go to tacit.finance, GitHub and IPFS; they are plain links to pages that may have changed since. The numbers, hashes and addresses written on this page are those of the snapshot. If this page and the code disagree, the code is right.</p>
<p>The pages it was made from, by SHA-256 of each file in the repository <code>z0r0z/tacit</code>:</p>
<ul>${sources.map((s) => `<li><code>${esc(s.file)}</code> <code>${s.sha256}</code></li>`).join('')}</ul>
<p>The tooling that built it, and how to check it against the contract that stores it, is in <code>build/starfish-docs-onchain/README.md</code> of the same repository.</p>
</div></aside>`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>Tacit V2 docs: Starfish (snapshot)</title>
<style>
${css}
</style>
${body}
</head>
<body>
<div class="shell">
${banner}
<main id="main">
${parts.map((p) => p.html).join('\n')}
</main>
</div>
</body>
</html>
`;
  const bytes = Buffer.from(html, 'utf8');
  const plan = [];
  for (let at = 0, n = 1; at < bytes.length; at += MAX_PAYLOAD, n++) {
    const payload = bytes.subarray(at, Math.min(at + MAX_PAYLOAD, bytes.length));
    const runtime = Buffer.concat([Buffer.from([0]), payload]);
    const initcode = Buffer.concat([stub(runtime.length), runtime]);
    plan.push({ n, payloadBytes: payload.length, runtimeBytes: runtime.length, payloadSha256: sha256(payload), runtimeCodehash: '0x' + keccak(runtime), initcodeKeccak256: '0x' + keccak(initcode), initcode });
  }
  const manifest = {
    name: 'starfish-docs',
    title: 'Tacit V2 docs: Starfish (snapshot)',
    description: 'The Starfish beta docs page with its For researchers section, how it works and privacy, as one self-contained HTML document.',
    page: 'starfish-docs.html',
    bytes: bytes.length,
    sha256: sha256(bytes),
    keccak256: '0x' + keccak(bytes),
    sources: sources.map((s) => ({ path: s.file, sha256: s.sha256 })),
    chunks: {
      artifact: 'StarfishDocs8244', maxPayload: MAX_PAYLOAD, prefix: '00', count: plan.length,
      plan: plan.map(({ initcode, ...rest }) => rest),
    },
    deployment: null,
  };
  return { html: bytes, manifest, plan };
}

// PUSH2 <len> DUP1 PUSH1 0x0a PUSH0 CODECOPY PUSH0 RETURN, then the runtime: the stub the other ERC-8244 pages use for their data contracts
export const stub = (len) => Buffer.from(`61${len.toString(16).padStart(4, '0')}80600a5f395ff3`, 'hex');

const json = (m) => JSON.stringify(m, null, 2) + '\n';

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { html, manifest, plan } = build();
  const DIST = join(HERE, 'dist');
  if (process.argv.includes('--check')) {
    const same = existsSync(join(DIST, 'starfish-docs.html')) && readFileSync(join(DIST, 'starfish-docs.html')).equals(html) && readFileSync(join(DIST, 'manifest.json'), 'utf8') === json(manifest);
    if (!same) { console.error('starfish-docs-onchain: dist/ is not what the docs pages build to now: run node build/starfish-docs-onchain/build.mjs'); process.exit(1); }
    console.log('starfish-docs-onchain: dist/ is current');
  } else {
    mkdirSync(DIST, { recursive: true });
    writeFileSync(join(DIST, 'starfish-docs.html'), html);
    writeFileSync(join(DIST, 'manifest.json'), json(manifest));
    if (process.argv.includes('--chunks')) {
      const out = join(HERE, 'out'); mkdirSync(out, { recursive: true });
      for (const c of plan) writeFileSync(join(out, `chunk${String(c.n).padStart(2, '0')}.initcode.hex`), '0x' + c.initcode.toString('hex'));
    }
    console.log(`${join(DIST, 'starfish-docs.html')}\n${manifest.bytes} bytes, sha256 ${manifest.sha256}\nkeccak256 ${manifest.keccak256}\n${manifest.chunks.count} chunks of at most ${MAX_PAYLOAD} bytes`);
  }
}
