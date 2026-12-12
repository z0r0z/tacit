import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Run the unchanged CLI in a fixture. Its first wallet/DOM dependency is a sentinel:
// invalid options must exit before importing it; valid options may reach it.
// No real wallet, key, network, signing or transaction is used.
function run(t, args) {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'tools')); mkdirSync(join(dir, 'tests'));
  copyFileSync(new URL('../tools/fastbridge-lp-bridge-home.mjs', import.meta.url), join(dir, 'tools/run.mjs'));
  writeFileSync(join(dir, 'tests/_jsdom.mjs'), "console.log('DEPENDENCY_REACHED'); process.exit(0); export class JSDOM {}\n");
  const r = spawnSync(process.execPath, [join(dir, 'tools/run.mjs'), ...args], {
    encoding: 'utf8', timeout: 5000,
    env: { ...process.env, FB_LP_KEY: '00'.repeat(32) },
  });
  assert.equal(r.error, undefined);
  return r;
}

for (const [flag, values, message] of [
  ['--max-fee', [undefined, 'oops', 'NaN', 'Infinity', '-Infinity', '-1', '', ' ', '--send'], /--max-fee must be a finite non-negative number/],
  ['--count', [undefined, 'oops', 'NaN', 'Infinity', '0', '-1', '1.5', '40.5', '41', '', '--send'], /--count must be an integer from 1 to 40/],
]) for (const value of values) test(`${flag} rejects ${JSON.stringify(value)} before dependencies load`, t => {
  const r = run(t, ['start', '--send', flag, ...(value === undefined ? [] : [value])]);
  assert.equal(r.status, 1, r.stderr || r.stdout);
  assert.match(r.stdout + r.stderr, message);
  assert.doesNotMatch(r.stdout, /DEPENDENCY_REACHED/);
});

for (const args of [[], ['plan'], ['start'], ['tick'], ['status'],
  ['plan', '--count', '1', '--max-fee', '0'],
  ['start', '--send', '--count', '40', '--max-fee', '1.5'],
  ['plan', '--max-fee', '20', '--count', '2'],
]) test(`valid options reach dependencies: ${JSON.stringify(args)}`, t => {
  const r = run(t, args);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /DEPENDENCY_REACHED/);
});
