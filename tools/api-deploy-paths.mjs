// The files the API (tacit-api on Render: rootDir `server`, start `node index.mjs`) is made of, as the paths Render's build filter should list, so a push that touches none
// of them (a page, a test, a document) does not restart the API. The API is worker/src/index.js and server/*.mjs, and everything they import by a relative path: the
// directories are listed whole, and of dapp/ (which is mostly pages) only the files that are imported.
//
//   node tools/api-deploy-paths.mjs            print the paths as the JSON Render's PATCH /v1/services/<id> takes ({ buildFilter: { paths, ignoredPaths } })
//   node tools/api-deploy-paths.mjs --write    write tools/api-deploy-paths.json (tests/api-deploy-paths.test.mjs fails when that file is out of date)
//
// To apply a changed list: PATCH it with a Render API key (see docs/DEPLOY.md if present, or the Render dashboard: tacit-api -> Settings -> Build Filters).
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WHOLE = ['server', 'worker', 'worker-relay', 'discord', 'tacit-leader'];
const IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g;

export function closure(root = ROOT) {
  const seen = new Set();
  const stack = ['worker/src/index.js', ...readdirSync(join(root, 'server')).filter((f) => /\.m?js$/.test(f)).map((f) => `server/${f}`)];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    const abs = join(root, f);
    if (!existsSync(abs) || !statSync(abs).isFile()) continue;
    seen.add(f);
    if (!/\.(c|m)?js$/.test(f)) continue;
    const src = readFileSync(abs, 'utf8');
    for (const m of src.matchAll(IMPORT)) stack.push(relative(root, normalize(join(dirname(abs), m[1].split('?')[0]))).split(sep).join('/'));
  }
  return [...seen].sort();
}

export function buildFilter(root = ROOT) {
  const files = closure(root);
  const outside = [...new Set(files.map((f) => f.split('/')[0]))].filter((d) => !WHOLE.includes(d) && d !== 'dapp');
  if (outside.length) throw new Error(`the API imports from a directory this list does not know: ${outside.join(', ')}; add it to WHOLE`);
  return { buildFilter: { paths: [...WHOLE.map((d) => `${d}/**`), ...files.filter((f) => f.startsWith('dapp/'))], ignoredPaths: [] } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = JSON.stringify(buildFilter(), null, 2) + '\n';
  if (process.argv.includes('--write')) { writeFileSync(join(ROOT, 'tools/api-deploy-paths.json'), out); console.log('wrote tools/api-deploy-paths.json'); } else process.stdout.write(out);
}
