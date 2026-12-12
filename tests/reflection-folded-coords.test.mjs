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

// Each generator folds one op and then spends, in the next block, the outputs it paid (tests/_reflection-spendable.mjs).
const CASES = [
  ['swapvar', 'a filled swap'], ['swapvar', 'a swap with change', { SWAPVAR_CHANGE: '5' }], ['swapvar', 'a swap with a settler tip', { SWAPVAR_TIP: '5' }],
  ['swapvar', 'a swap handed back', { SWAPVAR_SCENARIO: 'overslip' }], ['swapvar', 'an expired swap', { SWAPVAR_SCENARIO: 'expired' }],
  ['swapvar', 'a swap written with compact points', { SWAPVAR_COMPACT: '1', SWAPVAR_CHANGE: '5' }], ['swapvar', 'one of those handed back', { SWAPVAR_COMPACT: '1', SWAPVAR_SCENARIO: 'overslip' }],
  ['swaproute', 'a two-pool swap'], ['swaproute', 'a two-pool swap handed back', { SWAPROUTE_SCENARIO: 'overslip' }],
  ['lp-poolinit', 'a pool founding'], ['lp-add', 'an add'], ['lp-add-refund', 'an add handed back'],
  ['lpremove', 'a remove'], ['lpremove', 'a remove paid to P2WPKH outputs, as the app sends it', { LPREMOVE_SCENARIO: 'wpkh-recv' }],
  ['lpremove', 'a remove too small to pay both tokens', { LPREMOVE_SCENARIO: 'dust' }],
  ['protofee', 'a protocol fee claim'],
];
for (const [gen, name, env = {}] of CASES) {
  let err = '';
  try { execFileSync(process.execPath, [fileURLToPath(new URL(`./gen-reflection-${gen}-synth.mjs`, import.meta.url))], { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] }); }
  catch (e) { const lines = String(e.stderr || e.message).split('\n').filter(Boolean); err = lines.find((l) => /FATAL|Error/.test(l)) || lines.at(-1) || 'failed'; }
  ok(!err, `${name}: what it pays keeps its coordinates and the next block can spend it`, err.slice(0, 200));
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
