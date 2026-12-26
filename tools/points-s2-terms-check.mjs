#!/usr/bin/env node
// What the second points program's day-keyed settings resolve to on its first days, by the service's own parsers and resolvers (worker-relay/src/lib), and how its
// program terms compare with what tacit-points publishes.
//
//   node tools/points-s2-terms-check.mjs [--extra <settings.md>] [--env NAME=value ...] [--s1-pockets <settings.md>] [--live <leaderboard.json>] [--days 20808,20809,20810]
//
// The environment is the tacit-points-s2 block of worker-relay/render.yaml (every setting it gives a value), with the values of --extra's section A laid over it (a list
// that holds a value the blueprint leaves to the dashboard, such as POINTS_BUDGETS) and any --env. The real worker-relay/src/lib/config.js reads it; each schedule is parsed
// by its own parser and read for each day by its own resolver (the entry in force is the last whose day is not after it; excluded addresses add up instead).
//   - a schedule that resolves differently on 20809 than on 20808, or that has an entry keyed on or after 20809, is listed;
//   - --s1-pockets reads the bonus-pocket schedules out of section B of the settings list (tacit-points' own) and says what each resolves to on those days, and which would
//     pay nothing, or pay days before 20809, if carried unchanged;
//   - --live is a saved GET /leaderboard?day=today of tacit-points: its `program` is compared with the program terms this environment gives (programTerms, the same function).
// Exit code 1 if a complete schedule changes between 20808 and 20809 or has an entry keyed on or after 20809, or if --live shows a difference nobody expected.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, readBlueprint, blueprintEnv, iso } from './points-s2-lib.mjs';
import { parseSettings } from './points-s2-env-from-settings.mjs';

const LIB = (f) => pathToFileURL(join(ROOT, 'worker-relay/src/lib', f)).href;
const FIRST = 20809;

const show = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? `${x}n` : x instanceof Set ? [...x].sort() : x));

// The real config for an environment: process.env is replaced for the import (config.js reads it once, at import).
export async function loadConfig(env) {
  // nothing the caller's shell set may leak into the config: every name is dropped except the process's own plumbing
  for (const k of Object.keys(process.env)) if (!/^(PATH|HOME|TMPDIR|TERM|SHELL|USER|LANG|LC_\w+|NODE_\w+|npm_\w+)$/.test(k)) delete process.env[k];
  Object.assign(process.env, { RPC_URL: 'http://127.0.0.1:1' }, env);
  return import(`${LIB('config.js')}?terms=${Math.random().toString(36).slice(2)}`);
}

export async function schedulesOf(CFG, log = () => {}) {
  const E = await import(LIB('points-engagement.js')), R = await import(LIB('points-rate-cap.js')), B = await import(LIB('points-budgets.js'));
  return [
    { name: 'POINTS_RATE_CAP_SCHEDULE', raw: CFG.pointsRateCapSchedule, parsed: R.parseRateCapSchedule(CFG.pointsRateCapSchedule, log), at: R.rateCapForDay },
    { name: 'POINTS_CATEGORY_WEIGHTS', raw: CFG.pointsCategoryWeights, parsed: E.parseCategoryWeights(CFG.pointsCategoryWeights, log), at: E.categoryWeightsForDay },
    { name: 'POINTS_ENGAGEMENT', raw: CFG.pointsEngagement, parsed: E.parseEngagementSchedule(CFG.pointsEngagement, log), at: E.engagementForDay },
    { name: 'POINTS_ADDRESS_DAY_CAPS', raw: CFG.pointsAddressDayCaps, parsed: E.parseAddressDayCaps(CFG.pointsAddressDayCaps, log), at: E.addressDayCapsForDay },
    { name: 'POINTS_CATEGORY_SHARE_CAPS', raw: CFG.pointsCategoryShareCaps, parsed: E.parseCategoryShareCaps(CFG.pointsCategoryShareCaps, log), at: E.categoryShareCapsForDay },
    { name: 'POINTS_NET_OF_PAYOUTS', raw: CFG.pointsNetOfPayouts, parsed: E.parseNetOfPayouts(CFG.pointsNetOfPayouts, log), at: E.netOfPayoutsForDay },
    { name: 'POINTS_SWAP_FEE_WEIGHT', raw: CFG.pointsSwapFeeWeight, parsed: E.parseSwapFeeWeight(CFG.pointsSwapFeeWeight, log), at: E.swapFeeRefForDay },
    { name: 'POINTS_EXCLUDE_ADDRESSES', raw: CFG.pointsExcludeAddresses, parsed: E.parseExcludedAddresses(CFG.pointsExcludeAddresses, log), at: E.excludedAddressesForDay, cumulative: true },
    { name: 'POINTS_BUDGETS', raw: CFG.pointsBudgets, parsed: B.parseBudgets(CFG.pointsBudgets, log), at: B.budgetsForDay },
  ];
}

// What each schedule gives on each day: the entry in force (its day), what the resolver returns, whether the days agree.
export function resolveAll(schedules, days) {
  return schedules.map((s) => {
    if (!String(s.raw || '').trim()) return { name: s.name, set: false };
    const dayOfEntry = (day) => { const hit = s.cumulative ? s.parsed.filter((e) => e.fromDay <= day) : s.parsed.filter((e) => e.fromDay <= day).slice(-1); return hit.length ? (s.cumulative ? hit.map((e) => e.fromDay) : hit[0].fromDay) : null; };
    const at = Object.fromEntries(days.map((d) => [d, { entry: dayOfEntry(d), value: show(s.at(s.parsed, d)) }]));
    const last = days[0], first = days.find((d) => d >= FIRST) ?? days[1];
    return {
      name: s.name, set: true, entries: s.parsed.map((e) => e.fromDay), at,
      keyedFromFirstDay: s.parsed.filter((e) => e.fromDay >= FIRST).map((e) => e.fromDay),
      sameAsLastDay: at[first]?.value === at[last]?.value,
    };
  });
}

// The pocket campaigns' schedules (lib/points-lp.js): what each gives on a day, and what a fresh campaign's first paid day is.
export async function pocketRows(strings, days, enabledDay) {
  const P = await import(LIB('points-lp.js'));
  const out = [];
  for (const [name, raw] of Object.entries(strings)) {
    const parsed = P.parseLpSchedule(raw);
    const at = Object.fromEntries(days.map((d) => { const t = P.lpTermsForDay(parsed, d); return [d, t ? `daily=${Number(t.dailyWei) / 1e18},cap=${Number(t.capWeiPerUsdDay) / 1e18}${t.createWei ? `,create=${Number(t.createWei) / 1e18}` : ''}` : 'off']; }));
    out.push({ name, raw, entries: parsed.map((e) => e.fromDay), at, firstPaidDay: parsed.length ? Math.max(enabledDay, parsed[0].fromDay) : null, firstEntry: parsed[0]?.fromDay ?? null });
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const all = (n) => args.flatMap((a, i) => (a === n ? [args[i + 1]] : []));
  const opt = (n) => all(n)[0] ?? null;
  const days = (opt('--days') ?? '20808,20809,20810').split(',').map(Number);
  const text = readBlueprint();
  const env = { ...blueprintEnv(text, 'tacit-points-s2').env };
  const extra = opt('--extra') ? parseSettings(readFileSync(opt('--extra'), 'utf8')) : null;
  if (extra) for (const [k, v] of extra.A) if (v.value !== undefined) env[k] ??= v.value;           // fills what the blueprint leaves to the dashboard; never overrides a blueprint value
  for (const kv of all('--env')) { const i = kv.indexOf('='); env[kv.slice(0, i)] = kv.slice(i + 1); }
  const { CFG } = await loadConfig(env);
  const warnings = [];
  const schedules = await schedulesOf(CFG, (m) => warnings.push(m));
  const rows = resolveAll(schedules, days);
  let bad = 0;
  console.log(`program: day ${Math.floor(CFG.pointsProgramStartSec / 86400)} (${iso(CFG.pointsProgramStartSec)}) for ${CFG.pointsProgramDays} days, ${CFG.pointsProgramTotalWei / 10n ** 18n} TAC; days compared: ${days.join(', ')}`);
  for (const r of rows) {
    if (!r.set) { console.log(`- ${r.name}: not set in this environment (the blueprint leaves it to the dashboard, or it is empty)`); continue; }
    const same = r.sameAsLastDay, keyed = r.keyedFromFirstDay;
    if (!same || keyed.length) bad++;
    console.log(`- ${r.name}: entries keyed ${r.entries.join(', ') || '(none)'}; in force on ${days.map((d) => `${d}: ${JSON.stringify(r.at[d].entry)}`).join(', ')}; ${same ? 'the same on 20809 as on 20808' : 'DIFFERENT on 20809 than on 20808'}${keyed.length ? `; ENTRY KEYED FROM ${keyed.join(', ')}` : ''}`);
    console.log(`    on ${days[days.length - 1]}: ${r.at[days[days.length - 1]].value.slice(0, 220)}`);
  }
  if (warnings.length) { bad++; console.log(`parse warnings (an entry the service would skip): ${warnings.join(' | ')}`); }

  if (opt('--s1-pockets')) {
    const B = parseSettings(readFileSync(opt('--s1-pockets'), 'utf8')).B;
    const strings = {};
    for (const [k, v] of B) if (/_SCHEDULE$|_BACK$/.test(k) && v.value !== undefined) strings[k] = v.value;
    const enabledDay = Math.min(...days) - 1;                      // a service first run the day before the first day compared
    console.log(`\nbonus-pocket schedules, tacit-points' own (a campaign started on day ${enabledDay} would first pay day max(${enabledDay}, its first entry)):`);
    for (const r of await pocketRows(strings, days, enabledDay)) {
      const first = r.firstPaidDay, pre = first != null && first < FIRST;
      console.log(`- ${r.name}: keyed ${r.entries.join(', ')}; ${days.map((d) => `${d}: ${r.at[d]}`).join(' | ')}; first paid day if run from ${enabledDay}: ${first}${pre ? ` (BEFORE ${FIRST}: re-key the first entry to ${FIRST})` : ''}${Object.values(r.at).every((v) => v === 'off') ? ' (pays nothing on these days: needs a new schedule)' : ''}`);
    }
  }

  {
    const strings = {};
    for (const [k, v] of Object.entries(env)) if (/^POINTS_(MINE|CEREMONY|TETHBTC|TETHBTC_LP|TOKPOOL|LP)_SCHEDULE$/.test(k)) strings[k] = v;
    const enabledDay = Math.min(...days) - 1;
    console.log(`\nbonus-pocket schedules of this blueprint (a campaign started on day ${enabledDay}):`);
    for (const r of await pocketRows(strings, days, enabledDay)) {
      const bad1 = r.firstPaidDay == null || r.firstPaidDay < FIRST || days.filter((d) => d >= FIRST).some((d) => r.at[d] === 'off') || days.filter((d) => d < FIRST).some((d) => r.at[d] !== 'off');
      if (bad1) bad++;
      console.log(`- ${r.name}: keyed ${r.entries.join(', ')}; ${days.map((d) => `${d}: ${r.at[d]}`).join(' | ')}; first paid day ${r.firstPaidDay}${bad1 ? ' (WRONG: pays before the program, or nothing in it)' : ''}`);
    }
  }

  if (opt('--live')) {
    const live = JSON.parse(readFileSync(opt('--live'), 'utf8')).program;
    const P = await import(LIB('points-program.js')), T = await import(LIB('tac-holder-boost.js')), by = Object.fromEntries(schedules.map((s) => [s.name, s.parsed]));
    const total = CFG.pointsProgramTotalWei, n = BigInt(CFG.pointsProgramDays), cum = (d) => (total * BigInt(d)) / n;
    const mine = P.programTerms({
      cfg: CFG, dayBudgetWei: (i) => cum(i + 1) - cum(i), rateCapSchedule: by.POINTS_RATE_CAP_SCHEDULE, tiers: CFG.tacBoostTiers ? T.parseBoostTiers(CFG.tacBoostTiers) : [],
      weights: by.POINTS_CATEGORY_WEIGHTS, engagement: by.POINTS_ENGAGEMENT, addressDayCaps: by.POINTS_ADDRESS_DAY_CAPS, categoryShareCaps: by.POINTS_CATEGORY_SHARE_CAPS, budgets: by.POINTS_BUDGETS,
    });
    console.log('\nprogram terms against tacit-points\' live /leaderboard program:');
    const expected = new Set(['startDay', 'lastDay']);
    for (const k of Object.keys({ ...live, ...mine })) {
      const a = JSON.stringify(live[k]), b = JSON.stringify(mine[k]);
      if (a === b) { console.log(`  same      ${k}`); continue; }
      const note = expected.has(k) ? 'expected: this program\'s own window' : 'DIFFERENT';
      if (!expected.has(k)) bad++;
      console.log(`  ${expected.has(k) ? 'differs   ' : 'DIFFERENT '}${k}: live ${String(a).slice(0, 160)} | here ${String(b).slice(0, 160)}  (${note})`);
    }
  }
  process.exit(bad ? 1 : 0);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
