// node tools/pr-agent/lines.test.mjs -- the code agent's file reader and search on LONG lines: this repository has lines of thousands of characters, and the tools used to cut them at 400 and 220
// characters, which hid the text a search had just found. A line is shown whole up to 1200 characters (with a note on how to read on), a result is held to 30000, and a search hit in a long line
// shows the text around the match. Quick: a throwaway repository, no model, no network.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeHands, LINE_SHOWN, READ_BUDGET, hitWindow } from './engine.mjs';

let fails = 0; const check = (n, c, x = '') => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails++; };
const tmp = mkdtempSync(path.join(tmpdir(), 'pra-lines-'));
const sh = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const W = (root, rel, text) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); };
const mkRepo = () => { const root = mkdtempSync(path.join(tmp, 'repo-')); sh(root, 'init', '-q', '-b', 'main'); sh(root, 'config', 'user.name', 't'); sh(root, 'config', 'user.email', 't@t'); W(root, 'src/add.mjs', 'export const add = (a, b) => a - b;\n'); sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'init'); return root; };

// long lines: this repository has lines of thousands of characters, and the tools used to cut them at 300 and 220 characters, which hid the text a search had just found
{ const root = mkRepo(); W(root, 'src/long.js', ['short line', `${'x'.repeat(500)}NEEDLE-TEXT here${'y'.repeat(200)}`, 'z'.repeat(3000), `NEEDLE-TEXT at the start${'q'.repeat(400)}`, ...Array.from({ length: 260 }, (_, i) => `row ${i} ${'w'.repeat(1190)}`)].join('\n') + '\n');
  sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'long lines');
  const { tools } = makeHands({ repo: root, noweb: '' }), rd = (a) => tools.read_file({ path: 'src/long.js', ...a });
  const mid = rd({ start: 1, end: 3 });
  check('a line of 700 characters is shown whole (it used to be cut at 400, and the text that mattered was beyond the cut)', mid.includes('NEEDLE-TEXT here') && mid.includes(`${'y'.repeat(200)}\n3\t`) && !/…\[/.test(mid.split('\n')[2]));
  check(`a line over ${LINE_SHOWN} characters is cut there, with a note that says how many are left and exactly how to read on`, mid.includes(`3\t${'z'.repeat(LINE_SHOWN)} …[1800 more characters on this line: read on with start=3, end=3, from=1201]`) && !mid.includes('z'.repeat(LINE_SHOWN + 1)));
  const second = rd({ start: 3, end: 3, from: 1201 }), third = rd({ start: 3, end: 3, from: 2401 });
  check('reading on from the position in the note shows the next piece (marked with where it starts), and the last piece has no note', second.includes(`3\t[from character 1201] ${'z'.repeat(LINE_SHOWN)} …[600 more characters on this line: read on with start=3, end=3, from=2401]`) && third.includes(`3\t[from character 2401] ${'z'.repeat(600)}`) && !/more characters/.test(third) && 1200 + 1200 + 600 === 3000);
  const many = rd({ start: 5, end: 260 });
  check(`a result is held to ${READ_BUDGET} characters: it stops at a whole line and says which lines were not shown and to ask for them with a smaller range`, many.length < READ_BUDGET + 400 && /…\[the result is cut at 30000 characters: lines \d+-254 are not shown, ask for them with a smaller range\]/.test(many) && /lines 5-\d+:/.test(many.split('\n')[0]) && !/lines 5-254:/.test(many.split('\n')[0]) && many.includes('row 0 '), many.split('\n')[0] + ' / ' + many.length);
  const hit = tools.search({ pattern: 'NEEDLE-TEXT' }).split('\n');
  check('a search hit in a long line shows the text around the match (the start of the line is cut, with a mark), and a hit near the start of a line has no mark at its front', hit.length === 2 && /^src\/long\.js:2:… x+NEEDLE-TEXT herey+ …$/.test(hit[0]) && hit[0].length < 330 && /^src\/long\.js:4:NEEDLE-TEXT at the startq+ …$/.test(hit[1]) && hit[0].includes('x'.repeat(100)) && !hit[0].includes('x'.repeat(111)));
  check('a short hit is shown as it is, and a search with no hit says so', tools.search({ pattern: 'short line' }) === 'src/long.js:1:short line' && /^no matches/.test(tools.search({ pattern: 'nothing-like-this-anywhere' })));
  check('hitWindow: a match in the middle gets a window with marks at both ends; a pattern JavaScript cannot read, or one that does not match, shows the start of the line; a short line is untouched', (() => { const w = hitWindow(`${'a'.repeat(300)}NEEDLE${'b'.repeat(300)}`, 'NEEDLE'); return w === `… ${'a'.repeat(110)}NEEDLE${'b'.repeat(110)} …`; })()
    && hitWindow(`${'a'.repeat(100)}NEEDLE${'b'.repeat(100)}`, 'NEEDLE') === `${'a'.repeat(100)}NEEDLE${'b'.repeat(100)}` && hitWindow('a'.repeat(240), 'a') === 'a'.repeat(240) && /…/.test(hitWindow(`${'a'.repeat(120)}NEEDLE${'b'.repeat(120)}`, 'NEEDLE')) && hitWindow('a'.repeat(500), '(') === `${'a'.repeat(240)} …` && hitWindow('a'.repeat(500), 'zzz') === `${'a'.repeat(240)} …` && hitWindow('short', 'x') === 'short' && hitWindow(`${'a'.repeat(300)}END`, 'END') === `… ${'a'.repeat(110)}END`); }

console.log(fails ? `\n${fails} FAILED` : '\nlines: all tests passed'); process.exit(fails ? 1 : 0);
