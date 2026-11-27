#!/usr/bin/env node
// Holds every copy of a flow's states to the one list in tests/flow-states.mjs, by reading the source. Nothing is run and
// nothing is fetched, so it cannot break a flow; it only says when two places have stopped agreeing.
//
//   owner   every state the owner module writes is in the list, and every state in the list is still in the owner
//   over    a list of the states that are over holds exactly those
//   words   a table of words, or of steps, has an entry for every state
//   same    lists that repeat each other hold the same entries
//   keys    a storage key written out in several files is the same key in each
// A difference a copy keeps on purpose is named in the list with its reason; a reason that no longer applies fails here too.
//
//   node tests/flow-states.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FLOWS, KEYS } from './flow-states.mjs';

const ROOT = new URL('../', import.meta.url);
const cache = new Map();
const read = (file) => { if (!cache.has(file)) cache.set(file, readFileSync(new URL(file, ROOT), 'utf8')); return cache.get(file); };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const quoted = (text) => [...text.matchAll(/'([^'\\]+)'|"([^"\\]+)"/g)].map((m) => m[1] ?? m[2]);

// The entries of `NAME = [...]`, `NAME = new Set([...])` or the keys of `NAME = {...}`, wherever it is declared in the file.
export function entriesOf(src, name) {
  const m = new RegExp(`(?:^|[\\s,;(])${esc(name)}\\s*=\\s*(new Set\\(\\s*)?([\\[{])`, 'm').exec(src);
  if (!m) return null;
  const open = m.index + m[0].length - 1, body = block(src, open);
  if (body == null) return null;
  return m[2] === '[' ? quoted(body) : keysOf(body);
}
// the text between the bracket at `open` and the one that closes it, strings and comments stepped over
function block(src, open) {
  const pair = { '[': ']', '{': '}', '(': ')' };
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '\'' || c === '"' || c === '`') { i = endOfString(src, i); continue; }
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) return null; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; if (i < 1) return null; continue; }
    if (pair[c]) depth++;
    else if (c === ']' || c === '}' || c === ')') { depth--; if (!depth) return src.slice(open + 1, i); }
  }
  return null;
}
function endOfString(src, i) {
  const q = src[i];
  for (let j = i + 1; j < src.length; j++) { if (src[j] === '\\') j++; else if (src[j] === q) return j; }
  return src.length;
}
// the keys of an object literal's own entries (not of the objects inside it)
function keysOf(body) {
  const keys = [];
  let depth = 0, expect = true;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '/' && body[i + 1] === '/') { i = body.indexOf('\n', i); if (i < 0) break; continue; }
    if (c === '/' && body[i + 1] === '*') { i = body.indexOf('*/', i) + 1; if (i < 1) break; continue; }
    if (depth === 0 && expect && /\S/.test(c)) {
      const m = /^(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:/.exec(body.slice(i));
      if (m) { keys.push(m[1] ?? m[2] ?? m[3]); i += m[0].length - 1; }
      expect = false;
      if (m) continue;
    }
    if (c === '\'' || c === '"' || c === '`') { i = endOfString(body, i); continue; }
    if (c === '[' || c === '{' || c === '(') depth++;
    else if (c === ']' || c === '}' || c === ')') depth--;
    else if (c === ',' && depth === 0) expect = true;
  }
  return keys;
}
const copyEntries = (c) => {
  const src = read(c.file);
  if (c.at) { const m = c.at.exec(src); return m ? quoted(m[1]) : null; }
  return entriesOf(src, c.name);
};
const where = (c) => `${c.file} ${c.name || 'the list at ' + c.at}`;

let failed = 0, checked = 0;
const check = (name, fn) => {
  checked++;
  try { fn(); console.log(`  ok - ${name}`); } catch (e) { failed++; console.log(`  FAIL - ${name}\n         ${String(e.message).split('\n').join('\n         ')}`); }
};
// what a copy is missing and what it has besides, against what it should hold, with the differences it names as its own
const hold = (c, got, want) => {
  const not = c.not || {}, also = c.also || {};
  const missing = want.filter((s) => !got.includes(s)), extra = got.filter((s) => !want.includes(s));
  const said = [];
  for (const s of missing) if (!not[s]) said.push(`it does not know '${s}'. Teach it the state, or name it under \`not\` in tests/flow-states.mjs with the reason.`);
  for (const s of extra) if (!also[s]) said.push(`it has '${s}', which the flow does not. Take it out, add the state to the flow, or name it under \`also\` with the reason.`);
  for (const s of Object.keys(not)) if (!missing.includes(s)) said.push(`it is said to do without '${s}' but has it now: take that line out of tests/flow-states.mjs.`);
  for (const s of Object.keys(also)) if (!extra.includes(s)) said.push(`it is said to have '${s}' besides, and has not: take that line out of tests/flow-states.mjs.`);
  assert.equal(said.length, 0, said.join('\n'));
};

for (const [id, flow] of Object.entries(FLOWS)) {
  console.log(`${id}: ${flow.what}`);
  const all = Object.keys(flow.states), over = all.filter((s) => flow.states[s] === 'end');
  const owner = read(flow.owner);
  check(`every ${flow.field} ${flow.owner} writes is in the list`, () => {
    const written = [...new Set([...owner.matchAll(new RegExp(`\\b${flow.field}: '([a-z][a-z-]*)'`, 'g'))].map((m) => m[1]))];
    assert.ok(written.length >= 3, 'no states were found in the owner: has the way it writes them changed?');
    const unknown = written.filter((s) => !all.includes(s));
    assert.equal(unknown.length, 0, `${unknown.map((s) => `'${s}'`).join(', ')} is written by ${flow.owner} and is not in tests/flow-states.mjs. Add it there (open, held or end); the copies that do not know it are named next.`);
  });
  check(`every state in the list is still in ${flow.owner}`, () => {
    const gone = all.filter((s) => !new RegExp(`['"]${esc(s)}['"]`).test(owner));
    assert.equal(gone.length, 0, `${gone.map((s) => `'${s}'`).join(', ')} is in tests/flow-states.mjs and nowhere in ${flow.owner}: take it out of the list and of the copies.`);
  });
  const groups = new Map();
  for (const c of flow.copies) {
    const got = copyEntries(c);
    if (c.kind === 'same') { if (!groups.has(c.as)) groups.set(c.as, []); groups.get(c.as).push([c, got]); }
    if (c.kind === 'over') check(`${where(c)} holds the states that are over`, () => { assert.ok(got, 'not found: was it renamed or moved? Point tests/flow-states.mjs at it.'); hold(c, got, over); });
    if (c.kind === 'words') check(`${where(c)} has an entry for every state`, () => {
      assert.ok(got, 'not found: was it renamed or moved? Point tests/flow-states.mjs at it.');
      hold(c, got, all);
    });
  }
  for (const [as, members] of groups) {
    // a group of one is held to the states of the class it is named for; a group of several to its first member
    if (members.length === 1) {
      const [c, got] = members[0];
      check(`${where(c)} holds the states that are ${as}`, () => { assert.ok(got, 'not found: was it renamed or moved?'); hold(c, got, all.filter((s) => flow.states[s] === as)); });
      continue;
    }
    const [first, base] = members[0];
    for (const [c, got] of members.slice(1)) check(`${where(c)} holds what ${where(first)} holds`, () => {
      assert.ok(base, `${where(first)} was not found: was it renamed or moved?`);
      assert.ok(got, 'not found: was it renamed or moved?');
      hold(c, got, base);
    });
    check(`${where(first)} names only states of the flow`, () => {
      const unknown = (base || []).filter((s) => !all.includes(s));
      assert.equal(unknown.length, 0, `${unknown.map((s) => `'${s}'`).join(', ')}: not a state of ${id}`);
    });
  }
}

console.log('keys: a storage key written out in several files');
for (const k of KEYS) check(`${k.key} (${k.what}) is in each of ${k.files.length} files`, () => {
  const without = k.files.filter((f) => !read(f).includes(k.key));
  assert.equal(without.length, 0, `${without.join(', ')} no longer has the key '${k.key}'. If the key was renamed, rename it in ${k.files.filter((f) => !without.includes(f)).join(', ')} too; if the file stopped using it, take the file out of KEYS in tests/flow-states.mjs.`);
});

// the reader itself, on shapes the app uses
console.log('the reader');
check('lists, sets and tables are read as written', () => {
  const src = `const A = ['x', 'y-z'];\n  const B = new Set(['p', "q"]);\nexport const C = ['m'], D = ['n', 'o'];\nconst T = { a: [0, 'A, {b}: c'], 'b-c': { d: 1 }, // e: 2\n  f: 3 };\nconst U = { g: 0, 'h-i': 1 };`;
  assert.deepEqual(entriesOf(src, 'A'), ['x', 'y-z']);
  assert.deepEqual(entriesOf(src, 'B'), ['p', 'q']);
  assert.deepEqual(entriesOf(src, 'D'), ['n', 'o']);
  assert.deepEqual(entriesOf(src, 'T'), ['a', 'b-c', 'f']);
  assert.deepEqual(entriesOf(src, 'U'), ['g', 'h-i']);
  assert.equal(entriesOf(src, 'Z'), null);
});

console.log(failed ? `\n${failed} of ${checked} flow-state checks FAILED` : `\n${checked} flow-state checks passed`);
process.exit(failed ? 1 : 0);
