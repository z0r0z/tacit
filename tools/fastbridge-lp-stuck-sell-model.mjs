#!/usr/bin/env node
// What a fast bridge provider can lend on Ethereum after N bridges, with and without tools/fastbridge-lp-stuck-sell.mjs: a model, not a measurement. Every input
// is printed with the table, so a different guess is one flag away. Reads nothing, sends nothing.
//
//   node tools/fastbridge-lp-stuck-sell-model.mjs [--start 10000] [--size 100] [--fee-bps 30] [--stuck-pct 5.06] [--market 1600] [--fill-pct 100] [--markdown]
//
// The model, per bridge of `size` TAC: the provider lends `size` on Ethereum and takes `size` plus its fee on Bitcoin. Of that, `stuck-pct` cannot go home
// (5.06% of unspent TAC notes were over the history limit on 2026-11-22, pool exits not counted); the rest goes home over the regular bridge (its Bitcoin fees
// are paid in sats and left out here, as they are the same with or without this tool). Without the tool the stuck part stays on Bitcoin. With it, the
// stuck part is sold at a price a ladder reaches (the market, or lower down to the floor), `fill-pct` of it within the run, and the proceeds buy TAC the
// bridge can carry at the market plus the spread, less the sats of each take; what is bought goes home like the rest.

const args = process.argv.slice(2);
const num = (n, d) => { const i = args.indexOf(n); const v = i >= 0 ? Number(args[i + 1]) : d; if (!Number.isFinite(v) || v < 0) { console.log(`${n} must be a number`); process.exit(1); } return v; };
export const DEFAULTS = Object.freeze({ start: 10_000, size: 100, feeBps: 30, stuckPct: 5.06, market: 1600, takeSats: 3000, buyLotTac: 300, spreadPct: 1 });

// One run: what is lendable on Ethereum and what sits on Bitcoin after `n` bridges. `sellAt` is sats for one TAC the stuck notes go for (null: not sold).
export function model({ n, start, size, feeBps, stuckPct, market, takeSats, buyLotTac, spreadPct, sellAt = null, fillPct = 100 }) {
  const taken = n * size * (1 + feeBps / 10_000);              // TAC the provider took on Bitcoin
  const stuck = taken * stuckPct / 100;
  let home = taken - stuck, held = stuck, recovered = 0;
  if (sellAt != null) {
    const sold = stuck * fillPct / 100;
    const sats = sold * sellAt;
    const buyPrice = market * (1 + spreadPct / 100);
    const lots = Math.ceil(sats / (buyLotTac * buyPrice)) || 0;
    const spend = Math.max(0, sats - lots * takeSats);           // each take pays its commit and reveal out of the proceeds
    recovered = spend / buyPrice;
    held = stuck - sold;
    home += recovered;
  }
  return { lendable: start - n * size + home, heldStuck: held, recovered, lostToHaircut: sellAt == null ? 0 : (stuck - held) - recovered };
}

function main() {
  const p = { start: num('--start', DEFAULTS.start), size: num('--size', DEFAULTS.size), feeBps: num('--fee-bps', DEFAULTS.feeBps), stuckPct: num('--stuck-pct', DEFAULTS.stuckPct), market: num('--market', DEFAULTS.market), takeSats: num('--take-sats', DEFAULTS.takeSats), buyLotTac: num('--buy-lot', DEFAULTS.buyLotTac), spreadPct: num('--spread-pct', DEFAULTS.spreadPct) };
  const fill = num('--fill-pct', 100), floor = num('--floor', 1000);
  const rows = [];
  for (const n of [100, 500, 1000]) {
    const base = model({ ...p, n });
    for (const [label, sellAt, f] of [['without the tool', null, 100], ['sold at the market', p.market, fill], ['sold 5% under it', Math.round(p.market * 0.95), fill], [`sold at the floor (${floor})`, floor, fill], ['half sold, at the market', p.market, 50]]) {
      const m = model({ ...p, n, sellAt, fillPct: f });
      rows.push([n, label, m.lendable, m.lendable - base.lendable, m.heldStuck, m.recovered, m.lostToHaircut]);
    }
  }
  const md = args.includes('--markdown');
  const fmt = (v, i) => (i === 0 ? v.toLocaleString('en-US') : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) : String(v));
  console.log(`start ${p.start} TAC lendable; bridges of ${p.size} TAC; fee ${p.feeBps} bps; ${p.stuckPct}% stuck; market ${p.market} sats/TAC; take ${p.takeSats} sats; buys of ${p.buyLotTac} TAC at the market +${p.spreadPct}%`);
  const head = ['bridges', 'case', 'lendable on Ethereum', 'vs without', 'stuck TAC still held', 'TAC bought back', 'TAC lost to the haircut'];
  if (md) { console.log(`| ${head.join(' | ')} |`); console.log(`|${head.map((_, i) => (i < 2 ? '---' : '---:')).join('|')}|`); }
  for (const r of rows) console.log(md ? `| ${r.map(fmt).join(' | ')} |` : r.map((v, i) => (i === 1 ? String(v).padEnd(26) : fmt(v, i).padStart(10))).join(' '));
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) main();
