// The points service's image is built from worker-relay alone (Dockerfile: package.json and src/), so nothing it loads may live outside worker-relay: an import that
// reaches into dapp/ works on a developer's checkout and stops the deployed service at start. This walks every static and dynamic import the service can reach.
//   node --test tests/points-image-imports.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RELAY = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IMPORT = /(?:^|\n)\s*(?:import\s[^;'"]*?from\s+|import\s+|export\s[^;'"]*?from\s+)['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]/g;

test('every setting the points service reads is one lib/config.js defines (a misspelt one reads as undefined and can switch a campaign off)', async () => {
  process.env.RPC_URL ||= 'http://127.0.0.1:9';      // config.js asks for it at import; nothing is called
  const { CFG, ADDR } = await import('../src/lib/config.js');
  const src = readFileSync(join(RELAY, 'src/points-indexer.js'), 'utf8').replace(/\/\/[^\n]*/g, '');
  for (const [name, obj] of [['CFG', CFG], ['ADDR', ADDR]]) {
    const missing = [...new Set([...src.matchAll(new RegExp(`\\b${name}\\.([A-Za-z0-9_]+)`, 'g'))].map((m) => m[1]))].filter((k) => !(k in obj));
    assert.deepEqual(missing, [], `${name} names the service reads that config.js does not define`);
  }
});

test('every file the points service imports is inside worker-relay', () => {
  const seen = new Set(), queue = [join(RELAY, 'src/points-indexer.js')], outside = [];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    assert.ok(existsSync(file), `${relative(RELAY, file)} is imported and not there`);
    seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      const spec = (m[1] || m[2]).split('?')[0];
      if (!spec.startsWith('.')) continue;
      const to = resolve(dirname(file), spec);
      if (relative(RELAY, to).startsWith('..')) outside.push(`${relative(RELAY, file)} -> ${spec}`);
      else queue.push(to);
    }
  }
  assert.deepEqual(outside, [], 'these would not exist in the deployed image');
  assert.ok(seen.size > 20, `the walk followed the service (${seen.size} files)`);
});
