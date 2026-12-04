// A note the reflection onboards from a pool, swap or farm op must keep its coordinates, or the assembler cannot build the batch that first spends it
// ("live spend has no known coords") and the reflection stops there.  node tests/reflection-folded-coords.test.mjs
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let fails = 0;
const ok = (c, m, d = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || !d ? '' : ` — ${d}`)); if (!c) fails++; };

for (const file of ['../dapp/confidential-pool.js', '../dapp/confidential-swapbatch.js']) {
  const calls = readFileSync(new URL(file, import.meta.url), 'utf8').split('\n').filter((l) => /(?<![\w.])(state\.)?foldOutput\(/.test(l) && !/function foldOutput|state\.foldOutput\(o\.noteLeaf/.test(l));
  const bare = calls.filter((l) => !/\{ cx/.test(l));
  ok(calls.length > 0 && bare.length === 0, `every fold in ${file.split('/').pop()} hands its note's coordinates on (${calls.length})`, bare.map((l) => l.trim().slice(0, 90)).join(' | '));
}

const gen = fileURLToPath(new URL('./gen-reflection-swapvar-synth.mjs', import.meta.url));
for (const [name, env] of [['a filled swap', {}], ['one with change', { SWAPVAR_CHANGE: '5' }], ['one with a settler tip', { SWAPVAR_TIP: '5' }], ['a swap handed back', { SWAPVAR_SCENARIO: 'overslip' }], ['an expired one', { SWAPVAR_SCENARIO: 'expired' }]]) {
  let err = '';
  try { execFileSync(process.execPath, [gen], { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] }); } catch (e) { err = String(e.stderr || e.message).split('\n').filter(Boolean).slice(-2).join(' '); }
  ok(!err, `${name}: its outputs keep their coordinates and the next block can spend them`, err.slice(0, 200));
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
