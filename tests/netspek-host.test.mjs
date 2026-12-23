// server/netspek-host.mjs: the API host loads the team's private translator from secret files, if they are there, and says so in its log. These tests use a stand-in translator in a temp folder:
// the real one is never in this repository. The text that uses it is in worker/src/pr-agent.js (speak, netspekText), tested in pr-agent-api.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNetspek } from '../server/netspek-host.mjs';

const dirWith = (files) => { const d = mkdtempSync(join(tmpdir(), 'nk-')); for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), c); return d; };
const logs = []; const log = (l) => logs.push(l);
const GOOD = `export const toNetspek = (t) => String(t).toUpperCase();\nexport const nonAscii = (t) => [...String(t)].filter((c) => c.charCodeAt(0) > 126).map((char, at) => ({ at, char }));\n`;

test('no files: off, and it says why', async () => {
  const d = dirWith({}); logs.length = 0;
  assert.equal(await loadNetspek(d, log), null); assert.match(logs.join('\n'), /off \(no files\)/);
  const only = dirWith({ 'netspek.mjs': GOOD }); assert.equal(await loadNetspek(only, log), null);          // the glossary file is missing too
  assert.equal(await loadNetspek(join(tmpdir(), 'nk-does-not-exist'), log), null);
  [d, only].forEach((x) => rmSync(x, { recursive: true, force: true }));
});
test('both files: on, and encode writes through the translator', async () => {
  const d = dirWith({ 'netspek.mjs': GOOD, 'glossary.json': '{}' }); logs.length = 0;
  const nk = await loadNetspek(d, log);
  assert.equal(typeof nk?.encode, 'function'); assert.match(logs.join('\n'), /netspek: on/);
  assert.equal(nk.encode('a b'), 'A B');
  assert.equal(nk.encode('see @\u200bname and #\u200b12'), 'SEE @NAME AND #12', 'the zero-width marks are taken out before the translator sees them');
  rmSync(d, { recursive: true, force: true });
});
test('what is not plain ASCII, or empty, is not written (the caller keeps its own text)', async () => {
  const d = dirWith({ 'netspek.mjs': `export const toNetspek = (t) => (String(t).includes('odd') ? 'café' : String(t).includes('blank') ? '  ' : String(t));\nexport const nonAscii = (t) => [...String(t)].filter((c) => c.charCodeAt(0) > 126).map((char, at) => ({ at, char }));\n`, 'glossary.json': '{}' });
  const nk = await loadNetspek(d, log);
  assert.equal(nk.encode('odd one'), null); assert.equal(nk.encode('blank'), null); assert.equal(nk.encode('fine'), 'fine');
  rmSync(d, { recursive: true, force: true });
});
test('a broken translator never takes the host down: off, with the kind of failure and no text', async () => {
  for (const [what, src, re] of [['no translator in the module', 'export const x = 1;', /no translator/], ['a module that throws on load', 'throw new Error("boom with a secret word");', /off \(Error\)/], ['a self-check that fails', 'export const toNetspek = () => "";', /self-check/], ['a translator that throws', 'export const toNetspek = () => { throw new Error("x"); };', /off \(Error\)/]]) {
    const d = dirWith({ 'netspek.mjs': src, 'glossary.json': '{}' }); logs.length = 0;
    assert.equal(await loadNetspek(d, log), null, what); assert.match(logs.join('\n'), re, what); assert.doesNotMatch(logs.join('\n'), /secret word/, 'no message of the failure is logged');
    rmSync(d, { recursive: true, force: true });
  }
});
