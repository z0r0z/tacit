// Copies the built one-file wallet to the site's download folder, dapp/starfish/app/, so that
//   https://tacit.finance/starfish/app/tacit-v2.html   is the file,
//   https://tacit.finance/starfish/app/SHA256SUMS      is its hash (`shasum -a 256 -c SHA256SUMS` next to the file),
//   https://tacit.finance/starfish/app/                says how to check and open it.
// It writes no hash of its own: the hash is read from dist/SHA256SUMS (made by build.mjs) after it is checked against the file, and the page
// is made from that and from the commit the file names inside itself.
//   node build/tacit-v2-dapp/publish.mjs            copy dist/ to the folder (run by `npm run build` when dist/ exists)
//   node build/tacit-v2-dapp/publish.mjs --check    change nothing; exit 1 if the folder is not what the copy would write
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
export const DIST = join(HERE, 'dist');
export const OUT = join(ROOT, 'dapp', 'starfish', 'app');
const NAME = 'tacit-v2.html';

const readme = (ipfs) => `# Tacit V2 (Starfish beta) wallet, one file

\`${NAME}\` is the whole wallet in one page: its code, its proof program and its fonts are inside it, and it loads no other script.

    shasum -a 256 -c SHA256SUMS      # in this folder; prints "${NAME}: OK"

\`SHA256SUMS\` here is the file's hash as built. Compare it with the same hash from a second place (a rebuild, the release notes, the page in IPFS),
because a hash served beside the file by one host proves nothing about that host.

Open the file from disk, or serve this folder on your own computer:

    python3 -m http.server 8000 --bind 127.0.0.1

and open http://localhost:8000/${NAME}.

Rebuild it from source: the file names the git commit it was built from (the box "Verify this file" in the page). In a clone of
https://github.com/z0r0z/tacit: \`git checkout <that commit> && npm ci && node build/tacit-v2-dapp/build.mjs\`, then compare \`build/tacit-v2-dapp/dist/SHA256SUMS\`.

${ipfs ? `
The same file is pinned on IPFS: CID ${ipfs.cid} (${ipfs.url}). Fetch it from any gateway, or add it yourself and compare:

    ipfs add --only-hash ${NAME}      # prints that CID, with the default settings
` : ''}
Guides: docs/STARFISH-SELF-HOST.md and build/tacit-v2-dapp/README.md in the repository.
`;

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function page({ sha, bytes, commit, ipfs }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Run Starfish yourself</title>
<link rel="canonical" href="https://tacit.finance/starfish/app/">
<style>
:root { --paper: #E6E6E4; --card: #F1F1EF; --ink: #17181B; --mute: #55565B; --hair: rgba(23,24,27,.18); --kem: #3F6B5A; color-scheme: light; }
@media (prefers-color-scheme: dark) { :root { --paper: #131417; --card: #1b1c20; --ink: #E8E8E6; --mute: #9a9ba1; --hair: rgba(232,232,230,.2); --kem: #7fb59f; color-scheme: dark; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 16px/1.55 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; }
main { max-width: 44rem; margin: 0 auto; padding: 32px 16px 56px; }
h1 { font: 400 2rem/1.15 Georgia, serif; margin: 0 0 8px; }
h2 { font-size: 1rem; margin: 28px 0 6px; }
p, li { color: var(--mute); }
a { color: var(--kem); }
code, pre { font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
pre { background: var(--card); border: 1px solid var(--hair); border-radius: 8px; padding: 10px 12px; overflow-x: auto; }
.dl { display: inline-block; margin: 8px 0; padding: 10px 16px; border-radius: 8px; background: var(--ink); color: var(--paper); text-decoration: none; font-weight: 600; }
.hash { word-break: break-all; color: var(--ink); }
</style>
</head>
<body>
<main>
<p><a href="/starfish/docs/">Starfish docs</a></p>
<h1>Run Starfish yourself.</h1>
<p>The Starfish beta wallet is one file. Download it, check its hash, and open it from your own disk or your own server instead of trusting a site to serve it each time.</p>
<p><a class="dl" href="${NAME}" download>Download ${NAME}</a><br><span>${(bytes / 1024).toFixed(0)} KB. <a href="SHA256SUMS">SHA256SUMS</a></span></p>
<h2>Check it</h2>
<p>SHA-256 of this file as built:</p>
<p class="hash"><code>${esc(sha)}</code></p>
<pre>shasum -a 256 ${NAME}
shasum -a 256 -c SHA256SUMS</pre>
<p>Compare the result with a second source: a rebuild (below), or the release notes. A hash served beside a file by the same host only shows the download was complete.</p>
<h2>Open it</h2>
<p>Double-click the file, or serve its folder on your computer and open it on <code>localhost</code>:</p>
<pre>python3 -m http.server 8000 --bind 127.0.0.1
# then open http://localhost:8000/${NAME}</pre>
<p>The file asks Ethereum endpoints for blocks and a leader to take your spends; both lists are under Settings, and you can use your own node and your own leader.</p>
<h2>Rebuild it</h2>
<p>The file was built from git commit <code>${esc(commit)}</code> of <a href="https://github.com/z0r0z/tacit">z0r0z/tacit</a>:</p>
<pre>git clone https://github.com/z0r0z/tacit
cd tacit &amp;&amp; git checkout ${esc(commit)}
npm ci &amp;&amp; node build/tacit-v2-dapp/build.mjs
cat build/tacit-v2-dapp/dist/SHA256SUMS</pre>
<p>The same sources, the same esbuild version and the same Node version give the same bytes. Step by step, with every address the file contacts and how to replace it: <a href="https://github.com/z0r0z/tacit/blob/main/docs/STARFISH-SELF-HOST.md">the self-host guide</a> and <a href="/starfish/docs/#run-it-yourself">the docs page</a>.</p>
${ipfs ? `<h2>In IPFS</h2>
<p>The same file is pinned on IPFS. Its CID is <code class="hash">${esc(ipfs.cid)}</code> (as a subdomain-safe CID: <code class="hash">${esc(ipfs['cid-base32'] || '')}</code>). Fetch it from <a href="${esc(ipfs.url)}">a gateway</a> and hash it, or work the CID out from the file yourself:</p>
<pre>ipfs add --only-hash ${NAME}
# prints ${esc(ipfs.cid)}</pre>
<p>A gateway is one more host to trust for the bytes: the hash above is what tells you they are the right ones.</p>
` : ''}<p>This is a beta. What it covers, and what it leaves out, is in the docs under <a href="/starfish/docs/#researchers">For researchers</a>.</p>
</main>
</body>
</html>
`;
}

// The record of this build's pin (dist/IPFS, written by pin.sh): lines of `name value`. It is used only when it is for this very file: a record of another
// build is an error, not something to show next to the wrong bytes.
export function ipfsRecord(text, sha) {
  if (!text) return null;
  const rec = Object.fromEntries(String(text).split('\n').filter(Boolean).map((l) => { const i = l.indexOf(' '); return [l.slice(0, i), l.slice(i + 1).trim()]; }));
  if (rec.sha256 !== sha) throw new Error('publish: dist/IPFS is the pin of another build: run build/tacit-v2-dapp/pin.sh again');
  if (!/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(rec.cid || '')) throw new Error('publish: dist/IPFS has no CID');
  if (!/^https:\/\/[a-z0-9.-]+\/ipfs\/Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(rec.url || '') || !rec.url.endsWith(rec.cid)) throw new Error('publish: dist/IPFS has no gateway link for its CID');
  return rec;
}

// what the folder must hold, from dist/ (throws when dist/ is missing or its hash file does not match the file)
export function expected() {
  const file = join(DIST, NAME), sums = join(DIST, 'SHA256SUMS');
  if (!existsSync(file) || !existsSync(sums)) throw new Error(`publish: ${DIST} has no ${NAME} and SHA256SUMS: run node build/tacit-v2-dapp/build.mjs first`);
  const html = readFileSync(file);
  const sha = createHash('sha256').update(html).digest('hex');
  const line = readFileSync(sums, 'utf8').split('\n').find((l) => l.endsWith(`  ${NAME}`));
  if (!line || line.split('  ')[0] !== sha) throw new Error(`publish: dist/SHA256SUMS does not match dist/${NAME}: build again`);
  const commit = /git checkout ([0-9a-f]{40})/.exec(html.toString('latin1'))?.[1];
  if (!commit) throw new Error('publish: the file names no commit');
  const ipfs = ipfsRecord(existsSync(join(DIST, 'IPFS')) ? readFileSync(join(DIST, 'IPFS'), 'utf8') : '', sha);
  return { [NAME]: html, SHA256SUMS: `${sha}  ${NAME}\n`, 'README.md': readme(ipfs), 'index.html': page({ sha, bytes: html.length, commit, ipfs }) };
}

export function differs(want = expected()) {
  const bad = [];
  for (const [n, v] of Object.entries(want)) {
    const f = join(OUT, n);
    if (!existsSync(f) || !readFileSync(f).equals(Buffer.from(v))) bad.push(n);
  }
  return bad;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const want = expected();
  if (process.argv.includes('--check')) {
    const bad = differs(want);
    if (bad.length) { console.error(`publish: ${OUT} is out of date (${bad.join(', ')}): run npm run build`); process.exit(1); }
    console.log(`publish: ${OUT} matches dist/`);
  } else {
    mkdirSync(OUT, { recursive: true });
    const bad = differs(want);
    for (const [n, v] of Object.entries(want)) writeFileSync(join(OUT, n), v);
    console.log(`• starfish app download: ${bad.length ? `${bad.join(', ')} written` : 'unchanged'}  (${OUT})`);
  }
}
