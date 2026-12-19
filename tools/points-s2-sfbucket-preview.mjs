#!/usr/bin/env node
// What the Starfish bucket would pay, from the live Starfish read route's totals: an estimate, labelled as one.
//
//   node tools/points-s2-sfbucket-preview.mjs [--url https://tacit-points.onrender.com/starfish | --file starfish.json] [--daily 222.22] [--cap 0.02]
//                                              [--tac-usd 1.32] [--eth-usd 1561] [--top 10]
//
// GET /starfish gives each address's points already unlocked and still unlocking, not one day at a time (a day's rows need the chain read at old blocks: an archive
// node, which this tool does not use and needs none of). So a day's rows are estimated here as (points + unlocking) / unlockDays for each address: every deposit
// unlocks evenly over unlockDays days from the day after it lands, so while every deposit is younger than that this is the day's unlock for all deposits that have begun
// to unlock, and a day or two high or low for the newest. The share-out below is the bucket's own (lib/points-sfbucket.js readRows and allocateSfDay), run on those
// estimated rows. Nothing is sent anywhere and no key is needed: it reads one public page.
import { readFileSync, statSync } from 'node:fs';
import { readRows, allocateSfDay } from '../worker-relay/src/lib/points-sfbucket.js';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const daily = opt('--daily', '222.22'), cap = opt('--cap', '0.02'), tacUsd = Number(opt('--tac-usd', '1.32')), ethUsd = Number(opt('--eth-usd', '1561')), top = Number(opt('--top', '10'));
const WAD = 10n ** 18n;
const tacWei = (text) => { const [w, f = ''] = String(text).split('.'); return BigInt(w) * WAD + BigInt((f + '0'.repeat(18)).slice(0, 18)); };
const fmt = (wei, d = 4) => (Number(wei) / 1e18).toFixed(d);

const file = opt('--file', null);
const snap = file ? JSON.parse(readFileSync(file, 'utf8')) : await (await fetch(opt('--url', 'https://tacit-points.onrender.com/starfish'), { signal: AbortSignal.timeout(30000) })).json();
if (!Array.isArray(snap.accounts)) throw new Error(`no accounts in the answer: ${JSON.stringify(snap).slice(0, 200)}`);
const { terms, totals } = snap, unlockDays = terms.unlockDays;
const bonusNow = terms.boost.now, pointsPerEth = terms.pointsPerEth;

// the answer carries no clock of its own: a fetch is stamped with now, a saved file with the time it was saved
const when = file ? `file saved ${statSync(file).mtime.toISOString()}` : `fetched ${new Date().toISOString()}`;
console.log(`Starfish ledger, ${when}, scanned to block ${snap.scannedToBlock}: through UTC day ${snap.day}, ${totals.addresses} addresses, ${totals.deposits} deposits, ${totals.eth} ETH deposited, ${terms.boost.counted} ETH counted`);
console.log(`terms: ${pointsPerEth} points per ETH, bonus now x${bonusNow}, unlock over ${unlockDays} days from the day after a deposit lands`);

// one day's rows, estimated
const rowsAll = snap.accounts.map((a) => ({ address: a.address, points: Math.round(((a.points + a.unlocking) / unlockDays) * 1e6) / 1e6, ethWei: '0' }));
const rows = readRows(rowsAll);
const P = rows.reduce((s, r) => s + r.points, 0);
const credits = allocateSfDay({ rows, dailyWei: tacWei(daily), capWeiPerPoint: tacWei(cap) });
const paid = credits.reduce((s, c) => s + c.wei, 0n), budget = tacWei(daily);
console.log(`\nOne day at daily=${daily} TAC, cap=${cap} TAC per point, on rows estimated as (points + unlocking) / ${unlockDays}  [APPROXIMATE]`);
console.log(`  points unlocking a day, all addresses: ${P.toFixed(0)}  ->  ${(Number(budget) / 1e18 / P).toFixed(5)} TAC per point uncapped; the cap ${Number(cap) < Number(daily) / P ? 'BINDS' : 'does not bind'} (it binds below ${(Number(daily) / Number(cap)).toFixed(0)} points a day)`);
console.log(`  paid ${fmt(paid, 2)} of ${daily} TAC (${(Number(paid) / Number(budget) * 100).toFixed(1)}%), ${fmt(budget - paid, 2)} TAC stays in the pocket; ${credits.length} addresses`);
console.log(`  top ${top}:`);
for (const c of [...credits].sort((a, b) => (b.wei > a.wei ? 1 : -1)).slice(0, top)) {
  const r = rows.find((x) => x.address === c.address);
  console.log(`    ${c.address}  ~${r.points.toFixed(1)} points a day  ->  ${fmt(c.wei, 3)} TAC  ($${(Number(c.wei) / 1e18 * tacUsd).toFixed(2)})`);
}
const wei = credits.map((c) => c.wei).sort((a, b) => (a < b ? -1 : 1)), median = wei[Math.floor(wei.length / 2)];
console.log(`  median ${fmt(median, 3)} TAC, smallest ${fmt(wei[0], 4)} TAC`);

// the economics: what a point-day earns under each cap as the day's points move, and what that is per ETH
const perNewEth = (pointsPerEth * bonusNow) / unlockDays;                      // points a day, for 30 days, from one ETH deposited now
const perBookEth = P / totals.eth;                                              // the same, averaged over what is deposited
console.log(`\nA new ETH earns ${pointsPerEth * bonusNow} points at today's bonus, ${perNewEth.toFixed(2)} a day for ${unlockDays} days; the book so far averages ${perBookEth.toFixed(2)} a day for each ETH deposited (earlier deposits had a higher bonus).`);
console.log(`Rate = the lower of ${daily} / (points a day) and the cap, in TAC per point. Returns at TAC $${tacUsd}, ETH $${ethUsd}; %/day is for the ETH while its points are unlocking (${unlockDays} days), APR is that x365.`);
const pct = (tacPerDay) => ((tacPerDay * tacUsd) / ethUsd) * 100;
const levels = [10_000, Math.round(P / 100) * 100, 30_000, 50_000, 100_000];
const caps = [0.005, 0.0075, 0.01, 0.0125, 0.015, 0.02, 0.03, Infinity];
const pad = (s, n) => String(s).padStart(n);
console.log(`\n  TAC per point (new ETH earns that x ${perNewEth.toFixed(1)} a day) | points a day in all:`);
console.log(`  ${pad('cap', 8)} ${pad('binds <', 8)} ${levels.map((p) => pad(`${p}${p === levels[1] ? ' now' : ''}`, 14)).join(' ')}`);
for (const c of caps) {
  const cells = levels.map((p) => { const r = Math.min(Number(daily) / p, c); return `${r.toFixed(4)}/${(r * perNewEth).toFixed(2)}/${pct(r * perNewEth).toFixed(3)}%`; });
  console.log(`  ${pad(c === Infinity ? 'none' : c, 8)} ${pad(c === Infinity ? '-' : Math.round(Number(daily) / c), 8)} ${cells.map((x) => pad(x, 14)).join(' ')}`);
}
console.log(`  each cell: TAC per point / TAC per ETH-day (a new ETH) / % of the ETH's value a day`);
console.log(`\n  APR (x365) for a new ETH, same grid:`);
console.log(`  ${pad('cap', 8)} ${levels.map((p) => pad(`${p}`, 10)).join(' ')}`);
for (const c of caps) console.log(`  ${pad(c === Infinity ? 'none' : c, 8)} ${levels.map((p) => pad(`${(pct(Math.min(Number(daily) / p, c) * perNewEth) * 365).toFixed(1)}%`, 10)).join(' ')}`);
const now = Number(daily) / P;
console.log(`\n  now (${P.toFixed(0)} points a day): ${now.toFixed(5)} TAC per point; a new ETH earns ${(now * perNewEth).toFixed(3)} TAC a day = ${pct(now * perNewEth).toFixed(4)}%/day = ${(pct(now * perNewEth) * 365).toFixed(1)}% APR; the book's average ETH earns ${(now * perBookEth).toFixed(3)} TAC a day.`);
const perCounted = Number(daily) / terms.boost.counted;
console.log(`  spread over the ETH counted alone (${terms.boost.counted}), ignoring who holds the higher bonus: ${perCounted.toFixed(4)} TAC per ETH-day = ${pct(perCounted).toFixed(4)}%/day = ${(pct(perCounted) * 365).toFixed(1)}% APR.`);
console.log(`  over the ${unlockDays} days a new ETH earns, ${(now * perNewEth * unlockDays).toFixed(2)} TAC ($${(now * perNewEth * unlockDays * tacUsd).toFixed(2)}) if the rate holds; the pocket pays ${(Number(daily) * 90).toFixed(0)} TAC over 90 days at most.`);
