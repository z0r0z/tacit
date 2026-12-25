// Public Starfish pages summarize the main Lean package. Privacy has its own inventory.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM } from './_jsdom.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const fv = 'contracts/starfish/fv/';
const audit = JSON.parse(read(fv + 'lean/validation/theorems.json'));
const total = audit.theorems.length;
const formatted = total.toLocaleString('en-US');
const page = path => new JSDOM(read('dapp/starfish/' + path + 'index.html')).window.document;
const docs = page('docs/');

test('Starfish pages report the audited Lean total', () => {
  assert.equal(audit.theorem_count, total);
  for (const [path, document] of [['/', page('')], ['/docs/', docs]]) {
    const labels = [...document.querySelectorAll('dt')].filter(dt => dt.textContent.trim() === 'Lean theorems');
    assert.ok(labels.length, path + ' missing Lean tally');
    for (const label of labels) {
      assert.equal(label.nextElementSibling.textContent.trim().match(/^[\d,]*\d/)?.[0], formatted, path);
    }
  }
  const intro = page('docs/how-it-works/').body.textContent;
  assert.equal(intro.match(/([\d,]+) machine-checked Lean theorems/)?.[1], formatted);
  const caption = docs.querySelector('td[data-k="theorems"]').closest('table').caption;
  assert.equal(caption.textContent.match(/([\d,]+) Lean theorems/)?.[1], formatted);
  const links = docs.querySelectorAll('a[href$="/fv/lean/README.md"]');
  assert.ok(links.length, 'missing theorem index');
  for (const link of links) assert.equal(link.textContent.match(/([\d,]+) theorems/)?.[1], formatted);
});

test('the public area breakdown matches the Lean overview and sums to the audit', () => {
  const areas = new Map();
  for (const [, name, count] of read(fv + 'OVERVIEW.md').matchAll(/^\| ([^|]+) \| `[^|]+ \| (\d+) \|/gm)) {
    areas.set(name, Number(count));
  }
  // The public table shortens one label and combines the last two areas.
  areas.set('Parameter arithmetic', areas.get('Security-parameter arithmetic'));
  areas.delete('Security-parameter arithmetic');
  areas.set('Memos and bookkeeping', areas.get('Memos') + areas.get('Bookkeeping'));
  areas.delete('Memos');
  areas.delete('Bookkeeping');

  const cells = docs.querySelectorAll('td[data-k="theorems"]');
  assert.equal(cells.length, areas.size);
  let sum = 0;
  for (const cell of cells) {
    const name = cell.parentElement.querySelector('th').textContent.trim();
    const count = Number(cell.textContent.trim());
    assert.equal(count, areas.get(name), name);
    areas.delete(name);
    sum += count;
  }
  assert.equal(sum, total);
});
