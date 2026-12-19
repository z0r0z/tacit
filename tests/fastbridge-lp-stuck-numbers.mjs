// What a provider can lend after N bridges, with the loop and without it. The loop is the real one (stuck.mjs); the chain, book and bridge are the test's stand-ins.
import { world, TAC, ME } from './lib/stuck-world.mjs'; import { stuckConfig, makeStuckLoop, heldSats, saleSats } from '../fastbridge-lp/lib/stuck.mjs';
// Prices read on 2026-12-18: stuck lots from 1,799 sats, TAC by way of ETH at 2,945 sats for 1,000,000 sats, every fee but Bitcoin's counted (this adds 900 sats)
const PRICE = 2945, LOTS = { none: () => [], some: () => Array.from({ length: 40 }, (_, i) => ({ amount: 600n * TAC, sats: saleSats(600n * TAC, 2100 + (i % 4) * 50) })) };
async function run({ n, share, asks, sellPct = 1, on = true, eth = false, start = 5000, size = 100 }) {
  // two streams, so that every row sees the same bridges whatever the loop does
  const stream = (x) => () => ((x = (x * 48271) % 2147483647) / 2147483647), rnd = stream(7), takes = stream(11);
  const w = world({ asks: [{ amount: 600n * TAC, sats: saleSats(600n * TAC, 1799), cls: 'pool' }, ...LOTS[asks]()], buyers: () => rnd() < sellPct, ethUnit: eth ? PRICE : null });
  const cfg = stuckConfig({ mode: 'on', floor: 1500, ceiling: eth ? 3100 : 2400 }, {}), alerts = [];
  const loop = makeStuckLoop({ cfg, io: w.io, script: ME, load: w.load, save: w.save, now: () => w.t, alert: (a) => alerts.push(a) });
  let lend = start, stuck = 0, done = 0, refused = 0;
  for (let i = 0; i < n; i++) {                                              // one bridge every two hours: lent on Ethereum, taken on Bitcoin
    const free = lend + Number(w.lent / TAC), bad = takes() < share;
    if (free < size) refused++; else { lend -= size; done++; if (bad) { stuck += size; w.give(BigInt(size) * TAC, 'pool'); } else lend += size; }
    for (let k = 0; k < 12; k++) { if (on) await loop.step(); w.mine(); w.t += 600; }
  }
  for (let k = 0; k < 432 && on; k++) { await loop.step(); w.mine(); w.t += 600; }   // three days for what is under way to land
  const st = JSON.parse(w.disk || 'null'), sold = st ? Number(BigInt(st.totals.soldTac) / TAC) : 0;
  return { done, refused, lendable: lend + Number(w.lent / TAC), stuck: stuck - sold, sats: st ? heldSats(st) : 0, sold, home: Number(w.lent / TAC) };
}
console.log('share of takes stuck | bridges asked | book | loop | served | lendable TAC | stuck TAC | sats held | value vs start');
for (const share of [0.3, 0.6]) for (const n of [50, 100, 200]) for (const [on, asks, sellPct, eth] of [[false, 'none', 1], [true, 'none', 0.05, false], [true, 'none', 0.05, true], [true, 'none', 0.01, true], [true, 'some', 0.05, true]]) {
  const r = await run({ n, share, asks, on, sellPct, eth }), v = r.lendable + r.sats / PRICE;
  console.log([share, n, on ? (asks === 'some' ? 'has bridgeable lots' : 'only stuck lots (today)') : '-', !on ? 'off' : (eth ? 'on' : 'on, no ETH way') + (sellPct < 0.05 ? ', slow sales' : ''), r.done, r.lendable, r.stuck, r.sats, Math.round(v)].join(' | '));
}
