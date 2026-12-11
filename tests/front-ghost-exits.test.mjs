// A Bitcoin-pool exit to the key's own address whose opening this browser does not hold is a ghost (tests/btc-pool-exit-holdings.test.mjs):
// the scan counts it nowhere, so the home page's TAC balance read 0 for it (#92). Only the pool panel recovered it from the pool seed, and only
// when it was opened. The home read now asks the panel once per key and set of ghosts. The page's own function is cut out of front/main.js.
//   node tests/front-ghost-exits.test.mjs
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const at = src.indexOf('const GHOSTS_ASKED'), end = src.indexOf('function loadBtc(', at);
ok(at > 0 && end > at, 'recoverGhostExits is found before loadBtc');

const log = { pool: 0, refresh: 0 };
let poolFails = false;
const S = { key: { pubHex: 'aa' } };
const api = { refresh: () => { log.refresh++; return Promise.resolve(); } };
const env = {
  S,
  tacPool: () => { log.pool++; return poolFails ? Promise.reject(new Error('offline')) : Promise.resolve(api); },
};
const names = Object.keys(env);
const make = () => new Function(...names, `${src.slice(at, end)}; return recoverGhostExits;`)(...names.map((n) => env[n]));
const settle = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
const ghost = (txid, vout = 0) => ({ utxo: { txid, vout }, commitment: new Uint8Array(33) });

let recoverGhostExits = make();

// 1. No TAC holding, or one with no ghosts: the panel is not opened.
ok(recoverGhostExits(null, 'aa') === null, 'no holding: nothing is asked');
ok(recoverGhostExits({ ghosts: [] }, 'aa') === null, 'no ghosts: nothing is asked');
ok(log.pool === 0, 'and the pool panel is not loaded');

// 2. A ghost exit: the pool panel is loaded and refreshed, which runs its recovery from the pool seed.
await recoverGhostExits({ ghosts: [ghost('cd'.repeat(32))] }, 'aa');
await settle();
ok(log.pool === 1 && log.refresh === 1, 'a ghost exit asks the pool panel to refresh (and recover) once');

// 3. The same ghosts again (the next balance read, or the one the recovery itself starts): not asked again, so a ghost the seed cannot
//    open does not loop.
ok(recoverGhostExits({ ghosts: [ghost('cd'.repeat(32))] }, 'aa') === null, 'the same ghost is not asked about twice');
ok(log.refresh === 1, 'the panel is refreshed only once for it');

// 4. A new ghost is a new set: asked once more.
await recoverGhostExits({ ghosts: [ghost('cd'.repeat(32)), ghost('ce'.repeat(32), 1)] }, 'aa');
await settle();
ok(log.refresh === 2, 'a new ghost asks again');

// 5. The key changed while the panel loaded: nothing is refreshed for the old key.
recoverGhostExits = make();
const p = recoverGhostExits({ ghosts: [ghost('cf'.repeat(32))] }, 'aa');
S.key = { pubHex: 'bb' };
await p; await settle();
ok(log.refresh === 2, 'a key that changed meanwhile is not refreshed');
S.key = { pubHex: 'aa' };

// 6. The panel cannot load (offline): the balance read is not broken by it.
recoverGhostExits = make(); poolFails = true;
let threw = false;
try { await recoverGhostExits({ ghosts: [ghost('d0'.repeat(32))] }, 'aa'); } catch { threw = true; }
ok(!threw, 'a panel that cannot load is swallowed');
poolFails = false;

// 7. loadBtc asks it with the TAC holding and the key it read for, after the held list is drawn.
const load = src.slice(src.indexOf('function loadBtc('), src.indexOf('\n}\n', src.indexOf('function loadBtc(')));
ok(/drawn\(true\);\s*recoverGhostExits\(tacH, pub\);/.test(load), 'loadBtc asks for ghost recovery after drawing the held list');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
