#!/usr/bin/env node
// What tacit-points' bonus pockets actually spend each day, and a size for each pocket of the second program (90 days from UTC day 20809).
//
//   node tools/points-s2-pocket-burn.mjs --rewards <rewards.json> --views <dir> [--splice]
//
// --rewards is a saved GET /rewards of tacit-points (its public ledger adjustments carry every pocket credit as `<prefix>:day:<day>:<address>`); --views holds
// the saved public answers of GET /mine, /ceremony, /tethbtc, /tethbtc/pool, /tokpool and /lp as mine.json, ceremony.json, tethbtc.json, tethbtc_pool.json,
// tokpool.json and lp.json. Read-only: it fetches nothing itself. Without --splice it prints the table; --splice writes it between the `# >>> pocket table`
// and `# <<< pocket table` lines of the tacit-points-s2 block of worker-relay/render.yaml.
//
// The rule for a proposed size: the average spent in the last 7 settled days times the program's 90 days, rounded up to the next 100 TAC, and never more
// than the schedule's daily amount times 90 (the most the pocket could pay). It is a proposal; every row is z's to decide.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RENDER_YAML, readBlueprint, writeBlueprint, spliceRegion, iso } from './points-s2-lib.mjs';

export const PROGRAM_FIRST_DAY = 20809, PROGRAM_DAYS = 90, PROGRAM_END_SEC = (PROGRAM_FIRST_DAY + PROGRAM_DAYS) * 86400;
const WAD = 10n ** 18n;
// TAC with thousands separators, rounded to `dp` places (trailing zeros dropped)
const tacText = (wei, dp = 2) => {
  const unit = 10n ** BigInt(18 - dp), r = (BigInt(wei) + unit / 2n) / unit, whole = r / 10n ** BigInt(dp), frac = r % 10n ** BigInt(dp);
  return `${whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${dp && frac ? '.' + String(frac).padStart(dp, '0').replace(/0+$/, '') : ''}`;
};
const exact = (wei) => { const w = BigInt(wei); const frac = String(w % WAD).padStart(18, '0').replace(/0+$/, ''); return `${w / WAD}${frac ? '.' + frac : ''}`; };

// pocket name, credit prefix, env prefix, view file, where the cap sits in the view's terms
export const POCKETS = [
  { name: 'proof mining', env: 'POINTS_MINE', prefix: 'pm', view: 'mine', cap: 'capWeiPerPoint' },
  { name: 'ceremony points', env: 'POINTS_CEREMONY', prefix: 'pc', view: 'ceremony', cap: 'capWeiPerPoint' },
  { name: 'tETH held on Bitcoin', env: 'POINTS_TETHBTC', prefix: 'tb', view: 'tethbtc', cap: 'capWeiPerPoint' },
  { name: 'tETH in the Bitcoin pool', env: 'POINTS_TETHBTC_LP', prefix: 'tbl', view: 'tethbtc_pool', cap: 'capWeiPerPoint' },
  { name: 'token pools', env: 'POINTS_TOKPOOL', prefix: 'tp', view: 'tokpool', cap: 'capWeiPerUsd' },
  { name: 'liquidity campaign (unnamed in /rewards)', env: 'POINTS_LP', prefix: 'lp', view: 'lp', cap: 'capWeiPerUsdDay' },
];

// Per-day totals of the credits whose id is `<prefix>:day:<day>:<address>`.
export function dailyBurn(adjustments) {
  const by = {};
  for (const a of adjustments) {
    const m = /^([a-z]+):day:(\d+):0x[0-9a-fA-F]{40}$/.exec(a.id);
    if (!m) continue;
    (by[m[1]] ??= {})[m[2]] = ((by[m[1]] ??= {})[m[2]] ?? 0n) + BigInt(a.wei);
  }
  return by;
}
const average = (days, last, n) => { let s = 0n; for (let d = last - n + 1; d <= last; d++) s += days?.[d] ?? 0n; return s / BigInt(n); };
const paidDays = (days, last, n) => { let c = 0; for (let d = last - n + 1; d <= last; d++) if ((days?.[d] ?? 0n) > 0n) c++; return c; };

export function analyse({ rewards, views }) {
  const burn = dailyBurn(rewards.adjustments), last = rewards.lastSettledDay;
  return POCKETS.map((p) => {
    const v = views[p.view] ?? {}, days = burn[p.prefix] ?? {};
    const terms = v.terms && !v.terms.off && v.terms.dailyWei ? v.terms : null;
    const avg7 = average(days, last, 7), avg14 = average(days, last, 14);
    const dailyMax = terms ? BigInt(terms.dailyWei) : 0n;
    let size = ((avg7 * BigInt(PROGRAM_DAYS) + 100n * WAD - 1n) / (100n * WAD)) * (100n * WAD);
    if (dailyMax && size > dailyMax * BigInt(PROGRAM_DAYS)) size = dailyMax * BigInt(PROGRAM_DAYS);
    const create = terms?.createWei && BigInt(terms.createWei) > 0n ? `,create=${exact(terms.createWei)}` : '';
    const schedule = terms ? `${PROGRAM_FIRST_DAY}:daily=${exact(terms.dailyWei)}${p.env === 'POINTS_LP' ? create || ',create=0' : ''},cap=${exact(terms[p.cap])}` : null;
    return {
      ...p, lastSettled: last, avg7, avg14, paidDays14: paidDays(days, last, 14), dailyMax, size, schedule,
      s1: { totalWei: v.pocket?.totalWei, creditedWei: v.pocket?.creditedWei, remainingWei: v.pocket?.remainingWei, endSec: v.endSec, lastPaidDay: v.lastPaidDay, terms: terms ? { daily: exact(terms.dailyWei), cap: exact(terms[p.cap]) } : null, nextOff: v.next?.off ? v.next.fromDay : null },
    };
  });
}

export function tableLines(rows) {
  const L = [];
  const last = rows[0].lastSettled;
  L.push(`Bonus pockets: one row each, z decides every row. Sized from what tacit-points' pockets spent in its last settled days (its public /rewards; UTC days ${last - 6} to ${last} for the 7-day average).`);
  L.push('tacit-points sized each pocket for its own 90 days; none of those sizes, ends or schedules is carried here (they are `sync: false` below): a fresh database would pay them all out again.');
  let total = 0n;
  for (const r of rows) {
    const s1 = r.s1;
    const spent = `${tacText(r.avg7, 1)} TAC a day over 7 days, ${tacText(r.avg14, 1)} over 14 (${r.paidDays14} of 14 days paid)`;
    const had = s1.totalWei ? `sized ${tacText(s1.totalWei)} TAC, ${tacText(s1.creditedWei)} paid, ${tacText(s1.remainingWei)} left, ends ${iso(s1.endSec).slice(0, 10)}${s1.terms ? `, now daily=${s1.terms.daily},cap=${s1.terms.cap}` : ''}${s1.nextOff ? `, off from day ${s1.nextOff}` : ''}` : 'no figures read';
    L.push(`- ${r.name} (${r.env}_*): tacit-points ${had}; ${spent}.`);
    if (r.schedule && r.size === 0n) {
      L.push(`    proposed: left out (nothing was paid in the last 14 days); to carry it set ${r.env}_POCKET_WEI, ${r.env}_SCHEDULE ${r.schedule}${r.env === 'POINTS_TETHBTC_LP' ? '' : `, ${r.env}_END_SEC`} yourself.`);
    } else if (r.schedule) {
      L.push(`    proposed: ${r.env}_POCKET_WEI ${tacText(r.size, 0)} TAC (${r.size.toString()}), ${r.env}_SCHEDULE ${r.schedule}, ${r.env === 'POINTS_TETHBTC_LP' ? 'its end is POINTS_TETHBTC_END_SEC' : `${r.env}_END_SEC ${PROGRAM_END_SEC}`} (${iso(PROGRAM_END_SEC)}).`);
      total += r.size;
    } else L.push('    proposed: nothing read for it.');
  }
  L.push(`Proposed pockets add up to ${tacText(total, 0)} TAC on top of the 100,000 TAC base pot (credited a day at a time, so the distributor can be funded as it goes; a pocket credit waits while the funding would cover fewer than 2 days of the base pot).`);
  L.push(`Rules. A campaign pays from the later of the day the service first ran it and its schedule's first entry, so every schedule here starts at day ${PROGRAM_FIRST_DAY}, not at tacit-points' day (a service started`);
  L.push('before the program would otherwise pay the days before it). A day is paid only if it starts no later than END_SEC: before 2026-12-22 nothing is paid; the proposals end with the program, before the distributor\'s root deadline.');
  L.push('tETH held on Bitcoin and tETH in the Bitcoin pool keep their registered notes and deposits in the service\'s own database, so a holder registers again on this service. A pocket of tacit-points whose END is');
  L.push('after 2026-12-22 (mining, ceremony, the two tETH ones) keeps crediting days from 20809 out of what is left of it while its distributor takes roots: a feed day can then be paid by both services, unless');
  L.push('tacit-points\' END_SEC is lowered. The back payment (POINTS_TETHBTC_BACK) was a one-off and is not carried.');
  return { lines: L, totalWei: total };
}
const asComment = (lines) => `${lines.map((l) => `      # ${l}`).join('\n')}\n`;

function main() {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  if (!opt('--rewards') || !opt('--views')) { console.error('usage: node tools/points-s2-pocket-burn.mjs --rewards <rewards.json> --views <dir> [--splice]'); process.exit(2); }
  const rewards = JSON.parse(readFileSync(opt('--rewards'), 'utf8'));
  const views = {};
  for (const p of POCKETS) { try { views[p.view] = JSON.parse(readFileSync(join(opt('--views'), `${p.view}.json`), 'utf8')); } catch { /* no view: the row says so */ } }
  const rows = analyse({ rewards, views });
  const { lines } = tableLines(rows);
  if (args.includes('--splice')) { writeBlueprint(spliceRegion(readBlueprint(), 'tacit-points-s2', 'pocket table', asComment(lines)), RENDER_YAML); console.log(`wrote ${lines.length} lines into the pocket table of tacit-points-s2`); return; }
  console.log(lines.join('\n'));
  console.log('\nper pocket (TAC): avg7 / avg14 / proposed size');
  for (const r of rows) console.log(`${r.name}: ${tacText(r.avg7)} / ${tacText(r.avg14)} / ${tacText(r.size, 0)}  (schedule ${r.schedule})`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
