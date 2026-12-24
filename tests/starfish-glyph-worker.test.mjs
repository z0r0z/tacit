// The Starfish page's glyph pictures start without waiting for the rest of the page:
//   - glyphs.js is an `async` module, so it runs when its own three files are in, not after the tracker's and the card's whole graphs;
//   - the worker it starts names every module its player reaches, so they are asked for at once: a worker finds its modules one layer of imports at a time,
//     a round trip for each layer, and the starfish at the top of the page waited for four of them;
//   - the starfish plays on a clock of 30 moments a second, each traced once and kept, and is not timed before it starts.
//   node --test tests/starfish-glyph-worker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const DAPP = new URL('../dapp/', import.meta.url);
const read = (path) => readFileSync(new URL('.' + path, DAPP), 'utf8');
const STATIC = /(?:^|[\n;}])\s*(?:import|export)\s*(?:[^'"();]*?\sfrom\s*)?(['"])(\/[^'"]+)\1/g;
const importsOf = (path) => [...read(path).matchAll(STATIC)].map((m) => m[2].split('?')[0]);

test('the worker names every module the player reaches, each under its cache token', () => {
  const reached = new Set(), walk = (path) => { for (const p of importsOf(path)) if (!reached.has(p)) { reached.add(p); walk(p); } };
  walk('/starfish/glyph/player.js');
  assert.ok(reached.size >= 9, `the player reaches the engine, the clips and their parts (${[...reached].join(' ')})`);
  const worker = read('/starfish/glyph/worker.js'), named = new Set(importsOf('/starfish/glyph/worker.js'));
  assert.ok(named.has('/starfish/glyph/player.js'));
  for (const p of reached) {
    assert.ok(named.has(p), `worker.js imports ${p} itself`);
    assert.match(worker, new RegExp(`"${p.replace(/[.]/g, '\\.')}\\?cb=[0-9a-f]{8}"`), `${p} carries its token`);
  }
  for (const p of named) assert.ok(p === '/starfish/glyph/player.js' || reached.has(p), `${p} is something the player uses`);
});

test('glyphs.js runs as soon as it is in, ahead of the tracker and the card', () => {
  const html = read('/starfish/index.html');
  const scripts = [...html.matchAll(/<script type="module" src="(\/starfish\/[\w.-]+)\?cb=[0-9a-f]{8}"( async)?><\/script>/g)].map((m) => [m[1], !!m[2]]);
  assert.deepEqual(scripts, [['/starfish/glyphs.js', true], ['/starfish/tracker.js', false], ['/starfish/card.js', false]]);
  // what it needs before it can run is small and preloaded from the head: itself and two files
  assert.deepEqual(importsOf('/starfish/glyphs.js').sort(), ['/starfish/glyph/chapters.js', '/starfish/tracker-core.js']);
  for (const p of ['/starfish/glyphs.js', '/starfish/glyph/chapters.js', '/starfish/tracker-core.js']) assert.match(html, new RegExp(`<link rel="modulepreload" href="${p.replace(/[.]/g, '\\.')}\\?cb=[0-9a-f]{8}">`));
});

test('the starfish plays on a clock of 30 moments a second and is not timed before it starts', () => {
  const player = read('/starfish/glyph/player.js');
  assert.match(player, /\nconst TICK = 30;\n/);
  const auto = player.slice(player.indexOf('if (p.auto && !still) {'), player.indexOf('if (!still && !known[p.name].timed'));
  assert.match(auto, /known\[p\.name\]\.timed = true;/);
  assert.doesNotMatch(auto, /time\(p\)/);
});

test('the live strip shows no note count standing at an ellipsis before the tracker is near', () => {
  // glyphs.js draws the strip from the tracker's element: on a first visit the height and the last landing come at once (tracker.js, headline), the note count only
  // with the whole history, which waits until the tracker is near the screen (`sft-near`)
  const glyphs = read('/starfish/glyphs.js');
  assert.match(glyphs, /\$\('sfl-notes'\)\.parentElement\.hidden = !!height && !d\.notes && !tracker\.classList\.contains\('sft-near'\);/);
  const tracker = read('/starfish/tracker.js');
  assert.match(tracker, /\.then\(\(\) => root\.classList\.add\('sft-near'\)\);/);
  assert.doesNotMatch(tracker, /getElementById\('sf-live'\)/);      // the strip coming on the screen starts no read
});
