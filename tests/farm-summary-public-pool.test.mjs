// The farm summary (renderFarmNotes in dapp/front/sheets.js) counts the private farm positions through
// farmTotals(), but the public TAC / ETH stake is read separately into FARM.precision and never joined
// FARM.positions — so the summary said "3 positions" while four were listed below it, and a public-only
// staker saw no summary block at all (#290). Pinned against the source, in the style of the other
// front-page suites, since the renderer lives inside the page bundle.
//   node --test tests/farm-summary-public-pool.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.join(here, '..', 'dapp', 'front', 'sheets.js'), 'utf8');
const notes = src.slice(src.indexOf('function renderFarmNotes(el)'), src.indexOf('function renderPrecision('));

test('the summary renderer is where these tests look', () => {
  assert.ok(notes.length > 2000, 'renderFarmNotes was found');
  assert.ok(notes.includes('farmTotals(wtac)'), 'it still totals the private positions');
});

test('a public-pool stake opens the summary even with no private position', () => {
  assert.match(notes, /const pub = FARM\.precision\?\.staked > 0n \? FARM\.precision : null;/);
  assert.match(notes, /if \(!tot\.n && !pub && !inNotes && !inAccount && !lps\.length\)/);
});

test('the private row is named for what it covers, and the public stake gets its own row', () => {
  assert.match(notes, /<span>In the private farms<\/span>/);
  assert.doesNotMatch(notes, /<span>In the farms<\/span>/);
  assert.match(notes, /pub \? html`<div class="kv"><span>In the public pool<\/span><b>\$\{fmt\(pub\.mine\.eth, 18, 4\)\} ETH \+ \$\{fmt\(pub\.mine\.tac, 18, 2\)\} TAC · 1 position<\/b><\/div>`/);
});
