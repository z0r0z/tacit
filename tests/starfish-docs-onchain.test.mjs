// The on-chain snapshot of the Starfish docs (build/starfish-docs-onchain): one self-contained HTML document that is reproducible, carries the
// For researchers section, and loads nothing. Its manifest describes exactly the bytes, and the chunk plan reassembles to them.
//   node --test tests/starfish-docs-onchain.test.mjs
// The wrapper contract has its own forge tests: see build/starfish-docs-onchain/README.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from './_jsdom.mjs';
import { keccak_256 } from '@noble/hashes/sha3';
import { build, PARTS, MAX_PAYLOAD, EIP170, stub } from '../build/starfish-docs-onchain/build.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'build/starfish-docs-onchain/dist');
const sha = (b) => createHash('sha256').update(b).digest('hex');

const first = build(JSDOM);
const doc = new JSDOM(first.html.toString('utf8')).window.document;

test('building twice gives identical bytes and an identical manifest', () => {
  const again = build(JSDOM);
  assert.ok(first.html.equals(again.html));
  assert.equal(JSON.stringify(first.manifest), JSON.stringify(again.manifest));
});

test('the document is self-contained: no script, no load, no relative link', () => {
  const text = first.html.toString('utf8');
  assert.ok(text.startsWith('<!doctype html>'));
  for (const sel of ['script', 'link', 'img', 'iframe', 'object', 'embed', 'source', 'video', 'audio', 'form', 'input', 'svg', 'use', 'base', 'meta[http-equiv="refresh"]']) assert.equal(doc.querySelectorAll(sel).length, 0, sel);
  assert.ok(!/\bsrc\s*=|srcset|@import|url\(|\bon[a-z]+\s*=|javascript:/i.test(text), 'nothing that loads or runs');
  const csp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]').content;
  assert.match(csp, /^default-src 'none'; style-src 'unsafe-inline'/);
  assert.ok(!/script-src|connect-src|img-src|font-src/.test(csp));
  const ids = [...doc.querySelectorAll('[id]')].map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const a of doc.querySelectorAll('a[href]')) {
    const h = a.getAttribute('href');
    if (h.startsWith('#')) assert.ok(ids.includes(h.slice(1)), `${h} has its target in the document`);
    else assert.match(h, /^https:\/\/[^\s/]+/, `${h} is an absolute https link`);
  }
  for (const el of doc.querySelectorAll('[aria-labelledby],[aria-controls],[for]')) for (const a of ['aria-labelledby', 'aria-controls', 'for']) for (const t of (el.getAttribute(a) || '').split(/\s+/).filter(Boolean)) assert.ok(ids.includes(t), `${a}=${t}`);
  assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text), 'no control characters');
});

test('it carries the docs, the researchers section and the two companion pages, each named by its source hash', () => {
  for (const id of ['part-docs', 'part-how', 'part-privacy', 'researchers', 'h-researchers', 'run-it-yourself']) assert.ok(doc.getElementById(id), id);
  const researchers = doc.getElementById('researchers').textContent;
  assert.match(researchers, /Rebuild what runs on chain/);
  // the figures quoted in the section are the live page's own
  const live = new JSDOM(readFileSync(join(ROOT, PARTS[0].file), 'utf8')).window.document.getElementById('researchers').textContent;
  assert.equal(researchers, live);
  for (const p of PARTS) assert.ok(first.html.toString('utf8').includes(sha(readFileSync(join(ROOT, p.file)))), `${p.file}'s hash is in the page`);
  // the proofs and reviews it links are plain https links in the snapshot (the privacy page is a part of it)
  assert.ok([...doc.querySelectorAll('#researchers a[href]')].every((a) => /^(https:\/\/|#)/.test(a.getAttribute('href'))));
  // the snapshot does not claim to be deployed
  assert.ok(!/is deployed|deployed at 0x/.test(doc.querySelector('.snap').textContent));
});

test('the manifest describes the bytes, and the chunk plan reassembles to them', () => {
  const m = first.manifest;
  assert.equal(m.bytes, first.html.length);
  assert.equal(m.sha256, sha(first.html));
  assert.equal(m.keccak256, '0x' + Buffer.from(keccak_256(first.html)).toString('hex'));
  assert.equal(m.chunks.count, Math.ceil(first.html.length / MAX_PAYLOAD));
  assert.equal(m.chunks.plan.length, m.chunks.count);
  const parts = first.plan.map((c) => c.initcode);
  let at = 0;
  for (const [i, c] of first.plan.entries()) {
    const runtime = c.initcode.subarray(stub(0).length);
    assert.ok(c.initcode.subarray(0, stub(0).length).equals(stub(runtime.length)), 'stub carries the runtime length');
    assert.equal(runtime[0], 0, 'a chunk starts with STOP');
    assert.ok(runtime.length <= EIP170, 'under EIP-170');
    const payload = runtime.subarray(1);
    assert.ok(payload.equals(first.html.subarray(at, at + payload.length)), `chunk ${i + 1} is the next slice of the page`);
    assert.equal(sha(payload), m.chunks.plan[i].payloadSha256);
    assert.equal(m.chunks.plan[i].runtimeCodehash, '0x' + Buffer.from(keccak_256(runtime)).toString('hex'));
    assert.equal(m.chunks.plan[i].runtimeBytes, runtime.length);
    at += payload.length;
  }
  assert.equal(at, first.html.length);
  assert.equal(new Set(first.plan.map((c) => c.initcode.toString('hex'))).size, parts.length, 'no two chunks are the same');
  assert.equal(m.deployment, null, 'nothing is deployed');
});

test('dist/ holds this build (a warning, not a failure, when the docs pages changed since)', (t) => {
  assert.ok(existsSync(join(DIST, 'starfish-docs.html')) && existsSync(join(DIST, 'manifest.json')), 'run node build/starfish-docs-onchain/build.mjs');
  const onDisk = readFileSync(join(DIST, 'starfish-docs.html'));
  const disk = JSON.parse(readFileSync(join(DIST, 'manifest.json'), 'utf8'));
  assert.equal(disk.sha256, sha(onDisk), 'the manifest on disk names the page on disk');
  if (!onDisk.equals(first.html)) t.diagnostic('STALE: the docs pages changed since dist/ was built; run node build/starfish-docs-onchain/build.mjs before deploying');
});
