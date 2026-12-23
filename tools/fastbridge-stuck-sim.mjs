// What a provider holds after N bridges: as today, with a price and a limit for stuck TAC, and with the reverse side selling it (fastbridge-lp/lib/stuck.mjs). Offline: the bridges are drawn from a
// seeded generator, the fees are the provider's own (dapp/fastbridge-price.js) and the limit is kept by the daemon's own module.
//   node tools/fastbridge-stuck-sim.mjs [--start 10000] [--fee 400] [--max 1000] [--long 5] [--exit 5] [--haircut 40] [--back 25] [--seed 1]
// `long`, `exit`: the share of bridges that bring each kind, in percent. 5% of unspent notes were over the history limit on 2026-11-22 (docs/STUCK-TAC-BOUNTY.md);
// nobody has counted exits, so theirs is a guess. `haircut`: what stuck TAC loses when it is sold on Bitcoin, in percent, a guess
// too. `back`: the sends the other way, Ethereum to Bitcoin, for every 100 bridges: a guess, and what decides how much is sold. Try 0.
// The model: bridges of 10 to 1,000 TAC one after another; clean TAC comes home and is lent again at once; every holder takes the price. A send the other way is of
// 10 to 1,000 TAC, and is served only from stuck TAC on the shelf that covers it; it is sold at face value and the reverse fee is not counted.
import { feeOf } from '../dapp/fastbridge-price.js';
import { makeStuck, stuckConfig } from '../fastbridge-lp/lib/stuck.mjs';
import { makeMemoryStore } from '../fastbridge-lp/lib/store.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); if (i < 0) return d; const v = Number(process.argv[i + 1]); if (!Number.isFinite(v) || v < 0) { console.error(`--${k} must be a number`); process.exit(1); } return v; };
const TAC = 10n ** 8n, N = [50, 100, 200, 400];
const start = arg('start', 10000), fee = arg('fee', 400), max = arg('max', 1000), long = arg('long', 5), exit = arg('exit', 5), haircut = arg('haircut', 40), back = arg('back', 25), seed = arg('seed', 1);
const cfg = stuckConfig({ stuck: { feeBps: fee, maxTac: max } }), terms = { feeBps: 30, flatFee: TAC / 10n, lineageBps: fee };
const random = (s) => () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

async function run(on, sell = false) {
  const rnd = random(seed), other = random(seed + 1000), swaps = makeMemoryStore(), rows = [];
  let kind = 'clean', shelf = 0n, sold = 0n;
  const state = { clean: 'tracked', long: 'long', exit: 'unprovable' };
  const stuck = makeStuck({ cfg, swaps, store: makeMemoryStore(), btc: { outspend: async () => null }, now: () => 1, shelved: sell, shelfSecs: 0, vet: async (ns) => new Map(ns.map((n) => [`${n.txid}:${n.vout}`, { state: state[kind] }])) });
  stuck.bind({ reservations: new Map(), quoter: { get: async () => null } });
  const ids = new Set();
  stuck.shelf(async () => ({ ids, total: shelf }));
  let lend = BigInt(start) * TAC, held = 0n, away = 0, dry = 0;
  for (let i = 1; i <= N.at(-1); i++) {
    const p = rnd() * 100, amount = BigInt(Math.round(10 ** (1 + 2 * rnd()))) * TAC;
    kind = p < long ? 'long' : p < long + exit ? 'exit' : 'clean';
    const lineage = on && kind !== 'clean', pays = amount - feeOf(terms, amount, { lineage }), txid = i.toString(16).padStart(64, '0');
    if (pays > lend) dry++;
    else if (on && (await stuck.screen([{ txid: 'n' + i, vout: 0 }], { lineage, tx: { txid }, vout: 0, value: amount }))) away++;
    else {
      lend -= pays;
      if (kind === 'clean') lend += amount; else { held += amount; if (sell) { shelf += amount; ids.add(`${txid}:0`); } }
      if (on) await swaps.put({ id: 's' + i, lockTxid: txid, lockVout: 0, phase: 'done', take: { txid } });
    }
    if (other() * 100 < back) { const want = BigInt(Math.round(10 ** (1 + 2 * other()))) * TAC; if (sell && want <= shelf) { shelf -= want; held -= want; lend += want; sold += want; } }
    if (N.includes(i)) rows.push({ n: i, lend, held, sold, away, dry, worth: lend + (held * BigInt(Math.round((100 - haircut) * 100))) / 10000n });
  }
  return rows;
}
const f = (u) => Number(u / TAC).toLocaleString('en-US').padStart(8);
console.log(`start ${start} TAC, ${long}% long and ${exit}% exits, price ${fee / 100}% on top, limit ${max} TAC, ${back} sends the other way per 100 bridges, stuck TAC worth ${100 - haircut}% on the book, seed ${seed}\n`);
console.log('                      can still lend   stuck TAC held   sold at face value   worth in all   turned away for room   no TAC left to lend');
const all = [['today', await run(false)], ['price and limit', await run(true)], ['and sold by reverse', await run(true, true)]];
for (let i = 0; i < N.length; i++) for (const [name, rows] of all) { const r = rows[i]; console.log(`${String(r.n).padStart(4)} ${name.padEnd(20)} ${f(r.lend)}         ${f(r.held)}             ${f(r.sold)}       ${f(r.worth)}                 ${String(r.away).padStart(4)}                  ${String(r.dry).padStart(4)}`); }
