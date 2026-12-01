// The API's deploy paths (tools/api-deploy-paths.json, what Render's build filter for tacit-api lists) cover every file the API imports. A push that touches none of them does not
// restart the API, so a file the API imports that is missing from the list would change without the API ever picking it up. When this fails: node tools/api-deploy-paths.mjs --write,
// then PATCH the printed buildFilter onto the service.
//   node tests/api-deploy-paths.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildFilter, closure } from '../tools/api-deploy-paths.mjs';

const kept = JSON.parse(readFileSync(new URL('../tools/api-deploy-paths.json', import.meta.url), 'utf8'));
const now = buildFilter();
assert.deepEqual(kept, now, 'tools/api-deploy-paths.json is out of date: run node tools/api-deploy-paths.mjs --write and PATCH the new buildFilter onto tacit-api');
const covered = (f) => kept.buildFilter.paths.some((p) => (p.endsWith('/**') ? f.startsWith(p.slice(0, -2)) : p === f));
const missing = closure().filter((f) => !covered(f));
assert.deepEqual(missing, [], `the API imports files its deploy paths do not cover: ${missing.join(', ')}`);
assert.ok(kept.buildFilter.paths.includes('server/**') && kept.buildFilter.paths.includes('worker/**'), 'the API\'s own directories are listed whole');
assert.ok(!kept.buildFilter.paths.some((p) => /^(tests|docs|assets|helpdesk)\//.test(p)), 'tests, documents and assets do not restart the API');
assert.ok(kept.buildFilter.paths.filter((p) => p.startsWith('dapp/')).length < 120 && !kept.buildFilter.paths.includes('dapp/**'), 'of dapp/ only the imported files are listed, not the whole directory');
assert.ok(!kept.buildFilter.paths.some((p) => /^(worker-relay|discord|tacit-leader)\/\*\*$/.test(p)), 'the other services\' directories are listed by the files the API imports, not whole');
assert.ok(!covered('worker-relay/src/btc-pool-indexer.js') && !covered('worker-relay/src/lib/rate-limit.js') && !covered('dapp/tacit.js') && !covered('dapp/index.html'), 'a change to another service or to a page does not restart the API');
assert.ok(covered('worker-relay/src/lib/token-bucket.js') && covered('worker/src/index.js') && covered('server/harness.mjs'), 'a file the API is made of does restart it');
console.log(`ok - ${kept.buildFilter.paths.length} deploy paths cover the ${closure().length} files the API is made of`);
