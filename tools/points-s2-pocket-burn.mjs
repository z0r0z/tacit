#!/usr/bin/env node
// The bonus pockets of the second program as z decided them, beside what tacit-points' pockets actually spend each day.
//
//   node tools/points-s2-pocket-burn.mjs --rewards <rewards.json> --views <dir> [--splice]
//
// The sizes, schedules and the end come from tools/points-s2-pockets.mjs. --rewards is a saved GET /rewards of tacit-points (its public ledger adjustments carry
// every pocket credit as `<prefix>:day:<day>:<address>`); --views holds the saved public answers of GET /mine, /ceremony, /tethbtc, /tethbtc/pool, /tokpool and /lp
// as mine.json, ceremony.json, tethbtc.json, tethbtc_pool.json, tokpool.json and lp.json. Read-only: it fetches nothing itself. Without --splice it prints the
// table; --splice writes it between the `# >>> pocket table` and `# <<< pocket table` lines of the tacit-points-s2 block of worker-relay/render.yaml.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RENDER_YAML, readBlueprint, writeBlueprint, spliceRegion, iso } from './points-s2-lib.mjs';
import { POCKETS, FIRST_DAY, DAYS, LAST_DAY, END_SEC, WAD, BASE_POT_TAC, dailyTac, firstDailyTac, scheduleOf, pocketWeiOf, settingsOf, endSecOf, hoursText, totalTac, dailyTotalCents, baseDayCents, fullProgramCents } from './points-s2-pockets.mjs';

export { POCKETS, FIRST_DAY, DAYS, END_SEC };
export const PROGRAM_FIRST_DAY = FIRST_DAY;
// TAC with thousands separators, rounded to `dp` places (trailing zeros dropped)
const tacText = (wei, dp = 2) => {
  const unit = 10n ** BigInt(18 - dp), r = (BigInt(wei) + unit / 2n) / unit, whole = r / 10n ** BigInt(dp), frac = r % 10n ** BigInt(dp);
  return `${whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${dp && frac ? '.' + String(frac).padStart(dp, '0').replace(/0+$/, '') : ''}`;
};
const exact = (wei) => { const w = BigInt(wei); const frac = String(w % WAD).padStart(18, '0').replace(/0+$/, ''); return `${w / WAD}${frac ? '.' + frac : ''}`; };
const thousands = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const cents = (c) => `${thousands(c / 100n)}.${String(c % 100n).padStart(2, '0')}`;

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
const capKey = { lp: 'capWeiPerUsdDay', tokpool: 'capWeiPerUsd' };

// tacit-points' side of each pocket: what it was sized at, what it paid, what is left, its end and what it pays now.
export function analyse({ rewards, views }) {
  const burn = dailyBurn(rewards.adjustments), last = rewards.lastSettledDay;
  return POCKETS.map((p) => {
    const v = views[p.view] ?? {}, days = burn[p.prefix] ?? {};
    const terms = v.terms && !v.terms.off && v.terms.dailyWei ? v.terms : null;
    const cap = terms?.[capKey[p.id] ?? 'capWeiPerPoint'];
    return {
      ...p, lastSettled: last, avg7: average(days, last, 7), avg14: average(days, last, 14), paidDays14: paidDays(days, last, 14),
      s1: { totalWei: v.pocket?.totalWei, creditedWei: v.pocket?.creditedWei, remainingWei: v.pocket?.remainingWei, endSec: v.endSec, lastPaidDay: v.lastPaidDay, terms: terms ? { daily: exact(terms.dailyWei), cap: exact(cap) } : null, nextOff: v.next?.off ? v.next.fromDay : null },
    };
  });
}

export function tableLines(rows) {
  const L = [];
  const last = rows[0].lastSettled;
  const dailyCents = dailyTotalCents(), baseCents = baseDayCents();
  L.push(`Bonus pockets: six, decided by z on 2026-12-19, each at the size tacit-points gave it at the start: ${thousands(totalTac())} TAC on top of the ${thousands(BASE_POT_TAC)} TAC base pot, so the distributor must in the end hold ${thousands(BASE_POT_TAC + totalTac())} TAC.`);
  L.push(`Each pays over the program's ${DAYS} days (UTC days ${FIRST_DAY} to ${LAST_DAY}): daily = size / ${DAYS}, cut (never rounded up) at cents, so no pocket can overspend and what the cut leaves stays unspent; cap is tacit-points' latest per-unit cap;`);
  const later = POCKETS.filter((p) => endSecOf(p) !== END_SEC);      // the pockets whose end is not the program's
  L.push(`every schedule starts at day ${FIRST_DAY}; END is ${END_SEC} (${iso(END_SEC)}, the start of day ${LAST_DAY + 1}) for every pocket${later.length ? ` but the ${later.map((p) => p.name).join(' and ')}, whose END is ${later.map((p) => `${endSecOf(p)} (${hoursText(endSecOf(p) - END_SEC)} later, see Rules)`).join(', ')}` : ''}. Rows, with what tacit-points' own pocket did (public /rewards, UTC days ${last - 6} to ${last} for the 7-day average):`);
  let leftover = 0n;
  for (const r of rows) {
    const s1 = r.s1, size = r.sizeTac * WAD;
    const settings = settingsOf(r).map(([k, v]) => `${k} ${v}`).join(', ');
    L.push(`- ${r.name} (${r.env}_*), decided by z: ${thousands(r.sizeTac)} TAC. ${settings}${r.id === 'tethbtc_pool' ? ' (its end is POINTS_TETHBTC_END_SEC)' : ''}.`);
    const had = s1.totalWei ? `sized ${tacText(s1.totalWei)} TAC, ${tacText(s1.creditedWei)} paid, ${tacText(s1.remainingWei)} left, ends ${iso(s1.endSec).slice(0, 10)}${s1.terms ? `, now daily=${s1.terms.daily},cap=${s1.terms.cap}` : ''}${s1.nextOff ? `, off from day ${s1.nextOff}` : ''}` : 'no figures read';
    const avg = r.avg7 > 0n ? `${tacText(r.avg7, 1)} TAC a day over its last 7 days, ${tacText(r.avg14, 1)} over 14 (${r.paidDays14} of 14 days paid)` : `nothing in its last 14 days`;
    const dailyWei = BigInt(firstDailyTac(r).replace('.', '')) * 10n ** 16n;
    const pct = r.avg7 > 0n ? `; this daily is ${dailyWei * 100n / r.avg7}% of that` : '';
    L.push(`    tacit-points: ${had}; paid ${avg}${pct}.`);
    leftover += size - fullProgramCents(r) * 10n ** 16n;
  }
  L.push(`Most the pockets credit in a day: ${cents(dailyCents)} TAC (the six dailies added); with the base pot's ${cents(baseCents)} TAC a day, ${cents(dailyCents + baseCents)} TAC a day at most. Over ${DAYS} days the pockets can pay ${tacText(totalTac() * WAD - leftover)} of their ${thousands(totalTac())} TAC.`);
  L.push(`Funding: a root is published only while what the distributor holds plus what was claimed covers everything allocated, and a pocket credit waits while the funding would cover fewer than 2 days of the base pot.`);
  L.push(`Day ${FIRST_DAY}'s first root settles on 2026-12-23 at about 00:30 UTC (the day's end plus the 30 minutes' settle grace): send the distributor TAC from the ops multisig before then, 15,000 TAC for a start, and top it up weekly.`);
  L.push(`The balance monitor reads tacit-points' /rewards only, so its low-funding warning (under 3 covered days) does not watch this service until a monitor is pointed at it (POINTS_API_BASE); GET /rewards of this service reports the same figures.`);
  L.push(`Rules. A campaign pays from the later of the day the service first ran it and its schedule's first entry, and a day before the schedule's first entry has no terms and pays nothing: with every schedule starting at day ${FIRST_DAY}, no day before it`);
  L.push(`is credited whenever the service was deployed. A day is paid once over; mining, ceremony, both tETH campaigns and token pools ask END of the day's START (a day is paid if it starts no later than END_SEC, so day ${LAST_DAY + 1}, which`);
  const lpEnd = endSecOf(POCKETS.find((p) => p.id === 'lp'));
  L.push(`starts at END, is paid too if its pocket has room left), the liquidity campaign asks it of the time of payment: its last day, ${LAST_DAY}, is paid no sooner than about 30 minutes after END (the settle grace), so its END is ${hoursText(lpEnd - END_SEC)} later,`);
  L.push(`${lpEnd} (${iso(lpEnd)}): day ${LAST_DAY} is paid if it is settled by then (the pools' transfers read through the day's end, then the credit made), which leaves ${hoursText(lpEnd - END_SEC - 1800)} after the first moment it can be; day ${LAST_DAY + 1} is paid no sooner than 30 minutes after its own end, a day later, and is held as ended.`);
  L.push(`tETH held on Bitcoin and tETH in the Bitcoin pool keep their registered notes and deposits in the service's own database, so a holder registers again on this service (POST /tethbtc/register of this service). The back payment (POINTS_TETHBTC_BACK) was a`);
  L.push(`one-off and is not carried. A pocket of tacit-points whose END is after 2026-12-22 and that still has room (ceremony and the two tETH ones; mining's left is under one of its days) keeps crediting days from ${FIRST_DAY} out of what is left of it while its distributor`);
  L.push(`takes roots: a feed day can then be paid by both services, unless tacit-points' END_SEC for it is lowered to 1797897600 (2026-12-22T00:00:00Z).`);
  return { lines: L, totalWei: totalTac() * WAD };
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
  console.log('\nper pocket: schedule / pocket wei');
  for (const r of rows) console.log(`${r.name}: ${scheduleOf(r)} / ${pocketWeiOf(r)}`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
