// The site's download of the one-file Starfish wallet (dapp/starfish/app/) is the built file, with its own hash, and the pages that point at it resolve.
//   node --test tests/starfish-app-download.test.mjs
// After a new build (node build/tacit-v2-dapp/build.mjs) run `npm run build`, or node build/tacit-v2-dapp/publish.mjs, to copy it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expected, differs, ipfsRecord, DIST, OUT } from '../build/tacit-v2-dapp/publish.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const sha = (b) => createHash('sha256').update(b).digest('hex');

test('the download folder holds exactly what dist/ built, and its hash file matches the file', () => {
  const want = expected();
  assert.deepEqual(differs(want), [], 'dapp/starfish/app/ is out of date: run npm run build');
  const file = readFileSync(join(OUT, 'tacit-v2.html'));
  assert.equal(readFileSync(join(OUT, 'SHA256SUMS'), 'utf8'), `${sha(file)}  tacit-v2.html\n`);
  assert.equal(sha(file), sha(readFileSync(join(DIST, 'tacit-v2.html'))));
});

test('the download page states the file\'s hash and commit, loads nothing and links only what exists', () => {
  const page = readFileSync(join(OUT, 'index.html'), 'utf8');
  const hash = sha(readFileSync(join(OUT, 'tacit-v2.html')));
  assert.ok(page.includes(hash), 'the page shows the hash');
  const commit = /git checkout ([0-9a-f]{40})/.exec(readFileSync(join(OUT, 'tacit-v2.html'), 'latin1'))[1];
  assert.ok(page.includes(commit), 'the page names the commit the file names');
  assert.ok(!/<script|<img|<iframe|<link rel="stylesheet"|@import|url\(/i.test(page), 'no loads');
  for (const m of page.matchAll(/href="([^"]+)"/g)) {
    const h = m[1];
    if (/^https:\/\/(github\.com\/z0r0z\/tacit|tacit\.finance)(\/|$)/.test(h)) continue;
    if (h === ipfsRecord(readFileSync(join(DIST, 'IPFS'), 'utf8'), hash).url) continue;   // the pin's gateway link: the record is held to this file below
    if (h.startsWith('/')) { assert.ok(existsSync(join(ROOT, 'dapp', h.split('#')[0])), `${h} is a folder or file of the site`); continue; }
    assert.ok(existsSync(join(OUT, h)), `${h} is in the folder`);
  }
});

test('the docs page links the download and the guides it names exist', () => {
  const docs = read('dapp/starfish/docs/index.html');
  assert.ok(docs.includes('id="run-it-yourself"') && docs.includes('href="#run-it-yourself"'));
  for (const h of ['/starfish/app/', '/starfish/app/tacit-v2.html', '/starfish/app/SHA256SUMS']) {
    assert.ok(docs.includes(`href="${h}"`), h);
    assert.ok(existsSync(join(ROOT, 'dapp', h.slice(1), h.endsWith('/') ? 'index.html' : '')), `${h} exists`);
  }
  for (const m of docs.matchAll(/href="https:\/\/github\.com\/z0r0z\/tacit\/blob\/main\/((?:docs|build)\/[^"#]+)/g)) assert.ok(existsSync(join(ROOT, m[1])), `${m[1]} exists in the repository`);
  assert.ok(existsSync(join(ROOT, 'docs/STARFISH-SELF-HOST.md')));
  assert.ok(!/is deployed on Ethereum|is live on Ethereum as an ERC-8244/.test(docs), 'the on-chain copy is not claimed');
});

test('the bare address of the folder redirects to its page', () => {
  assert.match(read('dapp/_redirects'), /^\/starfish\/app\s+\/starfish\/app\/\s+301$/m);
  assert.ok(read('dapp/front-route.js').includes("'starfish/app'"));
});

test('the pin record is for this very file, and the download page and the docs page name the same hash, commit and CID', () => {
  const file = readFileSync(join(DIST, 'tacit-v2.html')), hash = sha(file), text = readFileSync(join(DIST, 'IPFS'), 'utf8');
  const rec = ipfsRecord(text, hash);
  assert.match(rec.cid, /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/);
  assert.equal(rec.url, `https://ipfs.filebase.io/ipfs/${rec.cid}`);
  assert.throws(() => ipfsRecord(text, '0'.repeat(64)), /pin of another build/, 'a record of another build is refused, not shown');
  assert.throws(() => ipfsRecord(`sha256 ${hash}\ncid nope\nurl x`, hash), /no CID/);
  assert.equal(ipfsRecord('', hash), null, 'no record: the pages say nothing of IPFS');
  const commit = /git checkout ([0-9a-f]{40})/.exec(file.toString('latin1'))[1];
  const page = readFileSync(join(OUT, 'index.html'), 'utf8'), docs = read('dapp/starfish/docs/index.html');
  for (const x of [rec.cid, rec.url]) assert.ok(page.includes(x), `the download page names ${x}`);
  // the docs page is written by hand: this holds it to the build it describes (a new build means new lines there, in the same commit)
  for (const x of [rec.cid, rec.url, hash, commit]) assert.ok(docs.includes(x), `the docs page names ${x}: update it with the build`);
});
