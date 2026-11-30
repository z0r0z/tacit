// opSync (dapp/index.html) reads an action's steps to say how it went.
// When the deposit step is confirmed but the main step is bad, the status
// should be 'proving' (waiting for Finish), not 'failed'.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ended } from '../dapp/activity.js';
import { frontPage } from './lib/front-page.mjs';

const html = frontPage(new URL('../dapp/index.html', import.meta.url));
const okStatusLine = html.match(/^const okStatus = .*$/m)?.[0];
const start = html.indexOf('function opSync(id) {'), end = html.indexOf('\nfunction actWrite()', start);
assert.ok(okStatusLine && start > 0 && end > start, 'opSync is where this test expects it');
const source = `${okStatusLine}\n${html.slice(start, end)}\nreturn opSync;`;

function world({ live = false } = {}) {
  const items = new Map(), RUN_OF = new Map();
  const actGet = (id) => items.get(id);
  const actPut = (id, patch) => { const x = items.get(id) || {}; Object.assign(x, patch); items.set(id, x); return x; };
  const failText = (it) => it.err || 'It did not go through.';
  const noRetry = (t) => t;
  const opSync = new Function('actGet', 'actPut', 'RUN_OF', 'failText', 'noRetry', 'ended', source)(actGet, actPut, RUN_OF, failText, noRetry, ended);
  const op = (steps, extra = {}) => {
    actPut('op:1', { kind: 'op', label: 'Move 21 TAC to the Tacit chain', status: 'pending', steps: steps.map((s) => ({ id: s.id, main: !!s.main, step: s.step || null })), ...extra });
    for (const s of steps) actPut(s.id, { kind: 'job', status: s.status, err: s.err, ...(s.left ? { left: true } : {}) });
    RUN_OF.set('op:1', { live });
    opSync('op:1');
    return actGet('op:1');
  };
  return { op };
}

test('a confirmed deposit with a bad main step shows proving, not failed', () => {
  const r = world().op([
    { id: 'tx:deposit', step: 'Deposit', status: 'confirmed' },
    { id: 'job:main', main: true, step: 'Prove', status: 'failed', err: 'prove failed' }
  ]);
  assert.equal(r.status, 'proving', 'status should be proving when deposit is confirmed');
  assert.ok(r.err.includes('press Finish'), 'error should mention Finish');
  assert.ok(!r.err.includes('send it again'), 'should not tell user to resend');
});

test('a confirmed deposit with an unknown main step shows proving, not unknown', () => {
  const r = world().op([
    { id: 'tx:deposit', step: 'Deposit', status: 'confirmed' },
    { id: 'job:main', main: true, step: 'Prove', status: 'unknown' }
  ]);
  assert.equal(r.status, 'proving', 'status should be proving when deposit is confirmed');
  assert.ok(r.err.includes('press Finish'), 'error should mention Finish');
});

test('an unconfirmed deposit with a bad main step still shows failed', () => {
  const r = world().op([
    { id: 'tx:deposit', step: 'Deposit', status: 'pending' },
    { id: 'job:main', main: true, step: 'Prove', status: 'failed', err: 'deposit not on chain' }
  ]);
  assert.equal(r.status, 'failed', 'status should be failed when deposit is not confirmed');
  assert.ok(r.err.includes('not reached the chain'), `error should mention chain, got: ${r.err}`);
});

test('a confirmed deposit with a non-main bad step shows failed (kept requires bad.main)', () => {
  const r = world().op([
    { id: 'tx:deposit', step: 'Deposit', status: 'confirmed' },
    { id: 'job:main', main: true, step: 'Prove', status: 'proving' },
    { id: 'job:aux', step: 'Aux', status: 'failed', err: 'aux error' }
  ]);
  assert.equal(r.status, 'failed', 'status is failed when a non-main step fails');
});
