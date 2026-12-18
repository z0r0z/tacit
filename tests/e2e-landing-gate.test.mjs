// contracts/starfish/e2e/assert-landing.sh (what land-both.sh and e2e-v2.sh end with): a failed landing must exit non-zero. A good landing
// exits 0; a failed receipt, a missing receipt and a final state that is not the block's each exit non-zero.
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const script = new URL('../contracts/starfish/e2e/assert-landing.sh', import.meta.url).pathname;
const t = mkdtempSync(join(tmpdir(), 'e2e-landing-gate-'));
mkdirSync(join(t, 'bin'));
const WANT = '0x' + 'ab'.repeat(32), OTHER = '0x' + 'cd'.repeat(32);
// a `cast` that answers state() with what STATE says
writeFileSync(join(t, 'bin/cast'), '#!/bin/sh\necho "$STATE"\n'); chmodSync(join(t, 'bin/cast'), 0o755);
const tx = { transaction: { input: '0x' + '00'.repeat(10) } };
const rc = (status) => ({ status, transactionHash: '0x' + '11'.repeat(32), gasUsed: '0x5208' });
const run = (name, d, state) => {
  const f = join(t, `${name}.json`); writeFileSync(f, JSON.stringify(d));
  return spawnSync('bash', [script, f, 'http://x', '0x' + '22'.repeat(20), WANT], { env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}`, STATE: state }, encoding: 'utf8' });
};
assert.equal(run('good', { transactions: [tx], receipts: [rc('0x1')] }, WANT).status, 0, 'a landing that succeeded and reached the state');
const failed = run('failed', { transactions: [tx], receipts: [rc('0x0')] }, WANT);
assert.notEqual(failed.status, 0, 'a reverted landing exits non-zero even when the state reads as wanted');
assert.match(failed.stderr + failed.stdout, /failed \(status 0\)/);
assert.notEqual(run('missing', { transactions: [tx], receipts: [] }, WANT).status, 0, 'a landing with no receipt');
assert.notEqual(run('none', { transactions: [], receipts: [] }, WANT).status, 0, 'a broadcast of nothing');
const wrong = run('state', { transactions: [tx], receipts: [rc('0x1')] }, OTHER);
assert.notEqual(wrong.status, 0, 'a state that is not the block\'s');
assert.match(wrong.stderr, /the block names/);
console.log('e2e landing gate: a failed landing exits non-zero, a good one zero: ok');
