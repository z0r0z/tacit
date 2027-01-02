// Which files may be kept for good (tools/immutable-headers.mjs): only those every reference to which names their current ?cb= hash; a bare reference anywhere, a relative bare
// import, a stale hash, or a directory other sites load by plain path keeps a file out.
//   node --test tests/immutable-headers.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { immutablePaths, IMMUTABLE } from '../tools/immutable-headers.mjs';

const h = (s) => createHash('sha256').update(s).digest('hex').slice(0, 8);
function site(files) {
  const root = mkdtempSync(join(tmpdir(), 'imm-'));
  for (const [p, body] of Object.entries(files)) { mkdirSync(join(root, p, '..'), { recursive: true }); writeFileSync(join(root, p), body); }
  return root;
}
const A = 'export const a = 1;', B = 'export const b = 2;', C = 'export const c = 3;', D = 'export const d = 4;';

test('a file named only by its current ?cb= hash is kept; one that is also named bare anywhere is not', () => {
  const root = site({
    'index.html': `<script src="/a.js?cb=${h(A)}"></script><script src="/b.js?cb=${h(B)}"></script><script src="/legacy.js"></script>`,
    'other.js': "import { b } from '/b.js';",            // b is also named without a hash here
    'a.js': A, 'b.js': B, 'legacy.js': D,
  });
  try {
    const r = immutablePaths(root);
    assert.deepEqual(r.paths, ['/a.js']);
    assert.deepEqual(r.stale, []);
  } finally { rmSync(root, { recursive: true }); }
});

test('the real shape: hashes that match, one file safe, one with a bare importer and one in a left-out directory not', () => {
  const app = 'export const x = 1;';
  const root = site({
    'index.html': `<script type="module" src="/app.js?cb=${h(app)}"></script>`,
    'app.js': app,
    'shop/lib.js': B, 'shop/page.html': `<script src="/shop/lib.js?cb=${h(B)}"></script>`,
    'dep.js': C, 'user1.js': `import '/dep.js?cb=${h(C)}';`, 'user2.js': `import './dep.js';`,
    'weld/app.js': D, 'weld/index.html': `<script src="/weld/app.js?cb=${h(D)}"></script>`,
    'vendor/v.js': A, 'v.html': `<script src="/vendor/v.js?cb=${h(A)}"></script>`,
  });
  try {
    const r = immutablePaths(root);
    assert.deepEqual(r.paths, ['/app.js', '/shop/lib.js'].sort());
    assert.deepEqual(r.stale, []);
    assert.ok(!r.paths.includes('/dep.js'), 'a relative bare import keeps it out');
    assert.ok(!r.paths.includes('/weld/app.js') && !r.paths.includes('/vendor/v.js'), 'directories other sites load by plain path are left out');
  } finally { rmSync(root, { recursive: true }); }
});

test('a selector that names a file\'s path does not load it, so it does not keep the file out', () => {
  const css = '.a{color:red}';
  const root = site({
    'index.html': `<link rel="preload" href="/front/page.css?cb=${h(css)}" as="style"><script>document.querySelector('link[rel="preload"][href^="/front/page.css"]')</script>`,
    'front/page.css': css,
  });
  try { assert.deepEqual(immutablePaths(root).paths, ['/front/page.css']); } finally { rmSync(root, { recursive: true }); }
});

test('a stale or placeholder hash keeps the file it names out and is reported', () => {
  const root = site({ 'index.html': '<script src="/a.js?cb=00000000"></script><script src="/b.js?cb=' + h(B) + '"></script>', 'a.js': A, 'b.js': B });
  try {
    const r = immutablePaths(root);
    assert.deepEqual(r.paths, ['/b.js']);
    assert.equal(r.stale.length, 1); assert.match(r.stale[0], /a\.js\?cb=00000000 but its hash is/);
  } finally { rmSync(root, { recursive: true }); }
});

test('references that are not files, and the rule value', () => {
  const root = site({ 'index.html': `<script src="/missing.js?cb=12345678"></script><script src="/b.js?cb=${h(B)}"></script>`, 'b.js': B });
  try { assert.deepEqual(immutablePaths(root).paths, ['/b.js']); } finally { rmSync(root, { recursive: true }); }
  assert.equal(IMMUTABLE, 'public, max-age=31536000, immutable');
});
