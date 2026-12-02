// A bridge that needs a note of its exact size first is two steps: a split or a combine, then the burn, which the page sends itself. A page closed or stopped in between
// (a phone's screen locking) left "The first part went through (combine notes), but the rest did not start", after a line that read as if the bridge had been sent.
// Now the hand-off says it is not finished, leaving asks first, and a bridge that stopped there offers one press that fills its form again with that amount.
//   node --test tests/bridge-resume.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ended } from '../dapp/activity.js';
import { frontPage } from './lib/front-page.mjs';

const page = frontPage(new URL('../dapp/index.html', import.meta.url));
const sheets = readFileSync(new URL('../dapp/front/sheets.js', import.meta.url), 'utf8');
const cut = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, `cannot find ${from}`); return src.slice(a, b); };

const combine = { id: 'job:combine', step: 'Combine notes', status: 'settled' };
const again = { link: 'private/bitcoin/out', mode: 'xo', amt: '0.003', seg: 'teth', word: 'Finish bridging', unsent: 'the bridge itself was never sent: nothing was burned, and your notes are ready for it.' };

function opAfter(steps, extra = {}) {
  const items = new Map(), RUN_OF = new Map();
  const actGet = (id) => items.get(id);
  const actPut = (id, patch) => { const x = items.get(id) || {}; Object.assign(x, patch); items.set(id, x); return x; };
  const source = `${page.match(/^const okStatus = .*$/m)[0]}\n${cut(page, 'function opSync(id) {', '\nfunction actWrite()')}\nreturn opSync;`;
  const opSync = new Function('actGet', 'actPut', 'RUN_OF', 'failText', 'noRetry', 'ended', source)(actGet, actPut, RUN_OF, (it) => it.err || '', (t) => t, ended);
  actPut('op:1', { kind: 'op', label: 'Bridge 0.003 tETH to Bitcoin', status: 'pending', steps: steps.map((s) => ({ id: s.id, main: !!s.main, step: s.step || null })), ...extra });
  for (const s of steps) actPut(s.id, { kind: 'job', status: s.status });
  RUN_OF.set('op:1', { live: false });
  opSync('op:1');
  return actGet('op:1');
}

test('a bridge that stopped after its first step says the bridge was never sent', () => {
  const r = opAfter([combine], { again });
  assert.equal(r.status, 'failed');
  assert.equal(r.err, 'The first part went through (combine notes), but the bridge itself was never sent: nothing was burned, and your notes are ready for it.');
  assert.match(opAfter([combine]).err, /but the rest did not start\. What it made is in your balance: start it again\.$/, 'other two-step actions read as before');
});

const againLine = (it) => {
  const src = cut(sheets, 'function againLine(it) {', '\nconst ethLine');
  const html = (s, ...v) => s.reduce((t, x, i) => t + x + (i < v.length ? v[i] : ''), '');
  return String(new Function('html', 'otherKey', 'LEGACY_SHEET', '$', 'farmLinkOf', 'keptLine', 'failText', `${src}\nreturn againLine;`)(html, () => false, [], () => null, () => null, () => '', (x) => x.err || '')(it));
};

test('its row offers one press to finish it; a bridge whose burn was sent does not', () => {
  const op = { id: 'op:1', kind: 'op', status: 'failed', err: 'x', again, steps: [{ id: 'job:combine', main: false }] };
  assert.match(againLine(op), /data-act-resume="op:1">Finish bridging<\/button>/);
  assert.doesNotMatch(againLine({ ...op, steps: [...op.steps, { id: 'job:burn', main: true }] }), /data-act-resume/);
});

test('the bridge records how to be finished, and counts the cut it needs as a step of its own', () => {
  const fn = cut(page, 'async function xoBurnNow(', '\nfunction xoOut(');
  assert.match(fn, /const cut = !!P\.scan\?\.\[a\.k\]\?\.notes && !freeNotes\(P\.scan\[a\.k\]\.notes\)\.some\(\(n\) => BigInt\(n\.value\) === x\.units\);/);
  assert.match(fn, /steps: 2, doing: 'Burning it on Ethereum for Bitcoin'/);
  assert.match(fn, /again: \{ link: xoLink\(a\), mode: a\.pre, amt: plain\(x\.units, xdec\(a\)\)/);
  assert.match(page, /again: to\.again \|\| undefined/, 'kept on the Activity entry');
});

test('a first step is never said to be sent when it is only a first step, and leaving then asks', () => {
  const handoff = cut(page, 'function handoff(run, main = true, step = null) {', '\nfunction runFail(');
  const first = handoff.slice(handoff.indexOf('say(el, !main ?'), handoff.indexOf(': run.to.one ?'));
  assert.doesNotMatch(first, /Sent to the relay/);
  assert.match(first, /Not finished yet: keep this page open, and the rest is sent by itself\./);
  assert.match(handoff, /if \(!main\) \{ run\.midway = true; keepAwake\(\); \}/);
  assert.match(page, /addEventListener\('beforeunload', \(e\) => \{ if \(ZAP_LIVE \|\| midway\(\)\)/);
});

test('a step the page lost sight of is watched for by the note it makes, and the action carries on', () => {
  const fn = cut(page, 'async function noteFor(', 'const inUse =');
  assert.match(fn, /if \(!\(waitRanOut\(e\) && run\.away\)\) throw e;\s+for \(let i = 0; i < 90; i\+\+\) \{ await sleep\(10e3\); await scanIfNew\(\)\.catch\(\(\) => \{\}\); if \(\(n = take\(\)\)\) return n; \}\s+throw e;/);
});

test('the portfolio does not list a token held on Bitcoin as something that needs you', () => {
  const needs = cut(page, 'const needs = [];', 'const positions =');
  assert.doesNotMatch(needs, /ready to bring back|Bring back/);
  assert.match(needs, /Claim/);
});
