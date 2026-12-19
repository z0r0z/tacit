#!/usr/bin/env node
// Writes the settings of `tacit-points-s2` (worker-relay/render.yaml) that tacit-points carries in its dashboard only, from a list of its live settings.
//
//   node tools/points-s2-env-from-settings.mjs <settings.md> [--views <dir>] [--extra <settings.md>] [--write | --check]
//
// <settings.md> lists the live service's settings, one per line, "- `NAME` = `value`" under "## A." (scoring settings to carry over unchanged) and
// "## B." (program settings: not carried by this tool; the bonus pockets' sizes, schedules and end come from tools/points-s2-pockets.mjs), names only under
// "## C." (season 1's own corrections: never carried), "## D." (secrets and endpoints: written as `sync: false`, never with a value) and "## E.". A value the
// list cut short ("...[N chars total]") is never written: its entry is `sync: false` with a note, until a file with the whole value is given with --extra (the
// same format; its values replace the first file's). POINTS_STARFISH_PARAMS is never written with a value (the Starfish rounds change is not deployed yet): see LIVE_AT_CREATE.
// --views <dir> holds the saved public answers of tacit-points' GET /mine and GET /ceremony (mine.json, ceremony.json): their `feed` lists become
// POINTS_MINE_FEED and POINTS_CEREMONY_FEED (the list file only names a host for them).
//
// Without --write it prints the region; --write puts it between the `# >>> generated settings` and `# <<< generated settings` lines of the
// tacit-points-s2 block; --check exits 1 if the file's region differs from what this would write. Nothing here reads a secret: the input has none.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RENDER_YAML, readBlueprint, writeBlueprint, spliceRegion, readRegion, blueprintEnv } from './points-s2-lib.mjs';
import { POCKETS as DECIDED, settingsOf, endSecOf, hoursText, END_SEC } from './points-s2-pockets.mjs';

export const SERVICE = 'tacit-points-s2';
export const REGION = 'generated settings';

// ── reading the list ──
export function parseSettings(text) {
  const out = { A: new Map(), B: new Map(), C: new Set(), D: new Set(), E: new Set() };
  let sec = null;
  for (const line of String(text).split('\n')) {
    const h = /^## ([A-E])\./.exec(line);
    if (h) { sec = h[1]; continue; }
    if (!sec) continue;
    if (sec === 'E') { for (const m of line.matchAll(/`([A-Z][A-Z0-9_]*)`/g)) out.E.add(m[1]); continue; }
    const v = /^- `([A-Z][A-Z0-9_]*)` = `(.*)`\s*$/.exec(line);
    if (v && (sec === 'A' || sec === 'B')) {
      const cut = /\s*\.\.\.\[(\d+) chars total\]$/.exec(v[2]);
      out[sec].set(v[1], cut ? { truncated: true, total: Number(cut[1]), shown: v[2].slice(0, cut.index).length } : /^url host:/.test(v[2]) ? { hostOnly: v[2] } : { value: v[2] });
      continue;
    }
    const n = /^- `([A-Z][A-Z0-9_]*)`:/.exec(line);
    if (n && (sec === 'C' || sec === 'D')) out[sec].add(n[1]);
  }
  return out;
}

// ── what is written ──
const Q = (v) => JSON.stringify(String(v));
// setting names the list gives under A that are not copied as plain values, and why
const DASHBOARD_ONLY = {
  POINTS_EXCLUDE_ADDRESSES: 'a list of wallets that earn nothing: dashboard only, as on tacit-points. Copy tacit-points\' whole list; unset, none of them is excluded here',
};
// start blocks: this program scans from near its own start, not from tacit-points' blocks; the value is the chain's head at the first deploy
const START_BLOCKS = {
  EVM_POOL_POINTS_START_BLOCK_1: 'mainnet',
  EVM_POOL_POINTS_START_BLOCK_8453: 'Base',
  EVM_POOL_POINTS_START_BLOCK_4663: 'Robinhood Chain',
};
// POINTS_STARFISH_PARAMS is the one Starfish setting that is not written: the Starfish rounds change (a `rounds` key in this value, the deposit caps read from the chain) is
// not deployed yet, so today's value would be a different rule from the one that runs after it. z copies it from tacit-points once that is deployed there.
const LIVE_AT_CREATE = {
  POINTS_STARFISH_PARAMS: 'TODO(z): copy the whole value from tacit-points AFTER the Starfish rounds change is deployed there (it adds a `rounds` key), never the value it has before: this service must run a worker-relay build that includes that change, and it replays the ledger from the chain from day 20803, so it needs the same value as tacit-points to give the same rows. Unset, the code\'s defaults apply (minEth 0.01, bonusScale 1), which are not tacit-points\' rule',
};
const NOTES = {
  POINTS_STARFISH_EXCLUDE_FILE: 'the path of a Secret File on THIS service: upload the same list there (the service reads it at start; Starfish scoring does not start without a private list)',
  TAC_BOOST_START_BLOCK: 'must stay tacit-points\' block: a holder\'s balance is the sum of the transfers read from here, so a later block would undercount it',
  POINTS_HOLDING_RATE: 'unset, the holding category scores nothing (the default is 0)',
};
// the secrets and endpoints (section D): the list gives names only
const SECRET_NOTES = {
  RPC_URL: 'mainnet read endpoint. May be the same provider as tacit-points; one of its own keeps the two services\' reads from sharing a quota',
  BASE_RPC_URL: 'Base read endpoint (zRouter swaps, EVM pool deposits on chain 8453)',
  ROBINHOOD_RPC_URL: 'Robinhood Chain read endpoint (chain 4663)',
  HOLDING_RPC_1: 'the holding scan\'s mainnet endpoint',
  HOLDING_RPC_8453: 'the holding scan\'s Base endpoint',
  RPC_URLS_FALLBACK: 'extra mainnet endpoints tried when RPC_URL refuses or fails a call; unset, lib/config.js\'s four public endpoints are used instead',
  POINTS_ROOT_SETTER_KEY: 'secret, never in this file. The root setter of the second distributor is the same hot wallet as tacit-points\' (0x5c1aBec44465f305f2F1AE492eEd191327EbdF3f): the same key, so the two services share one nonce, and a publish that loses a race retries (lib/nonce-retry.js)',
  POINTS_STARFISH_ETHERSCAN_KEY: 'Etherscan key for the Starfish scan',
};
const GROUPS = [
  { title: 'Endpoints and keys: secrets, set in the dashboard', names: ['RPC_URL', 'BASE_RPC_URL', 'ROBINHOOD_RPC_URL', 'RPC_URLS_FALLBACK', 'HOLDING_RPC_1', 'HOLDING_RPC_8453', 'POINTS_ROOT_SETTER_KEY', 'POINTS_STARFISH_ETHERSCAN_KEY'] },
  { title: 'Day-keyed scoring rules, as tacit-points has them. Each entry names a UTC day from which it holds, and the one in force on a day is the last whose day is not after it\n# (excluded addresses add up instead: every entry whose day has come applies). tools/points-s2-terms-check.mjs shows what is in force on this program\'s first day, 20809.', names: ['POINTS_BUDGETS', 'POINTS_CATEGORY_SHARE_CAPS', 'POINTS_ADDRESS_DAY_CAPS', 'POINTS_SWAP_FEE_WEIGHT', 'POINTS_NET_OF_PAYOUTS', 'POINTS_EXCLUDE_ADDRESSES'] },
  { title: 'Rates and the TAC holder boost', names: ['POINTS_HOLDING_RATE', 'TAC_BOOST_TIERS', 'TAC_BOOST_START_BLOCK'] },
  { title: 'Starfish: a ledger of its own beside the points program (it neither reads nor writes this service\'s store, so its settings do not change this program\'s root)', names: ['POINTS_STARFISH', 'POINTS_STARFISH_PARAMS', 'POINTS_STARFISH_SWAP_ZAPS', 'POINTS_STARFISH_EXCLUDE_FILE'] },
  { title: 'EVM pool deposits. A deposit counts on the day it is made, net of what the pool paid the same address that day, so each chain\'s scan needs only blocks from before this program\'s\n# first day: set each start block, in the dashboard, to the chain\'s head at the first deploy (reading back from tacit-points\' blocks, 26069692, 51866806 and 74046345, takes far longer and\n# counts nothing before UTC day 20809). Unset, deposits on that chain earn nothing here.', names: ['EVM_POOL_POINTS_EXCLUDE', 'EVM_POOL_POINTS_START_BLOCK_1', 'EVM_POOL_POINTS_START_BLOCK_8453', 'EVM_POOL_POINTS_START_BLOCK_4663'] },
  { title: 'Holding (proven notes)', names: ['HOLDING_ENABLED', 'HOLDING_SPAN_1', 'HOLDING_SPAN_8453', 'HOLDING_VKEY_FILE', 'HOLDING_VKEY_SHA256'] },
  { title: 'Other scans', names: ['WEINAME_ENABLED', 'ZROUTER_BLOCK_SCAN_CHUNK', 'ZROUTER_LOG_SCAN_CHUNK'] },
];
// each bonus pocket: a pot of its own beside the daily pot. Its size, schedule and end are z's decision (tools/points-s2-pockets.mjs); its feeds and scan settings are
// tacit-points' own, carried. A schedule's FIRST entry is this program's first day: a campaign pays from the later of the day the service first ran it and that entry.
const POCKET_ENTRIES = {
  mine: { feed: 'POINTS_MINE_FEED', view: 'mine' },
  ceremony: { feed: 'POINTS_CEREMONY_FEED', view: 'ceremony' },
  tethbtc: {},
  tethbtc_pool: {},
  tokpool: { carried: ['POINTS_TOKPOOL_POOLS', 'POINTS_TOKPOOL_ADDRESS_USD', 'POINTS_TOKPOOL_MIN_USD', 'POINTS_TOKPOOL_FROM_BLOCK'] },
  lp: { dashboard: ['POINTS_LP_POOLS', 'POINTS_LP_FROM_BLOCK'] },
};
const POCKET_NOTES = {
  POINTS_TOKPOOL_FROM_BLOCK: 'tacit-points\' block, carried: it is before 2026-12-21T00:00Z (a deposit does not count when the pool paid its sender in the day before it, so a block one day before the first paid day is enough; a later block is safe up to the block of 2026-12-21T00:00Z)',
  POINTS_LP_FROM_BLOCK: 'TODO(z): tacit-points\' block, copied, never a recent one: it must be before any of the pools was opened (a pool whose share transfers do not add up to its supply is not counted)',
  POINTS_LP_POOLS: 'TODO(z): copy tacit-points\' (pool, weight and /spot flag as it has them). Its public /lp lists four pools, with weights 1, 0.5, 1 and 0.5: this service\'s /lp must list the same four',
};

const wholeValue = (A, extra, name) => (extra.get(name) && extra.get(name).value !== undefined ? extra.get(name) : A.get(name));

export function generate(settings, { views = {}, extra = new Map() } = {}) {
  const { A, D } = settings;
  const lines = [];
  const say = (s) => lines.push(s);
  // a note longer than a line is wrapped at a space, so the file stays readable
  const wrap = (text, width = 175) => { const out = []; let cur = ''; for (const w of String(text).split(' ')) { if (cur && cur.length + 1 + w.length > width) { out.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w; } if (cur) out.push(cur); return out; };
  const entry = (key, value, note) => { if (note) for (const l of wrap(note)) say(`      # ${l}`); say(`      - key: ${key}`); say(value === null ? '        sync: false' : `        value: ${Q(value)}`); };
  const done = new Set();
  const comment = (text) => { for (const l of String(text).split('\n')) say(l.startsWith('#') ? `      ${l}` : `      # ${l}`); };
  const aValue = (name) => wholeValue(A, extra, name);
  const emitA = (name) => {
    done.add(name);
    if (D.has(name)) return entry(name, null, SECRET_NOTES[name]);
    const s = aValue(name);
    if (name in LIVE_AT_CREATE) return entry(name, null, LIVE_AT_CREATE[name]);
    if (name in DASHBOARD_ONLY) return entry(name, null, DASHBOARD_ONLY[name]);
    if (name in START_BLOCKS) return entry(name, null, `TODO(z): the head of ${START_BLOCKS[name]} at the first deploy${s?.value ? ` (tacit-points: ${s.value})` : ''}`);
    if (!s) return entry(name, null, 'TODO(z): not in the list this was generated from; copy it from tacit-points if it is set there');
    if (s.truncated) return entry(name, null, `TODO(z): copy tacit-points' value (${s.total} characters; only the first ${s.shown} were available when this was written, and a cut-off value would be a different rule). Unset, the rule is off here`);
    if (s.hostOnly) return entry(name, null, 'TODO(z): copy tacit-points\' value');
    entry(name, s.value, NOTES[name]);
  };
  for (const g of GROUPS) {
    comment(g.title);
    for (const n of g.names) {
      if (D.has(n) || A.has(n) || n in START_BLOCKS || n in SECRET_NOTES || n in LIVE_AT_CREATE) emitA(n);
    }
  }
  // anything else the list carries under A that is not named above: written plainly, so nothing is silently left out (except the pocket settings, below)
  const pocketNames = new Set(DECIDED.flatMap((p) => { const e = POCKET_ENTRIES[p.id] ?? {}; return [...(e.carried ?? []), ...(e.dashboard ?? []), ...(e.feed ? [e.feed] : []), ...settingsOf(p).map(([k]) => k)]; }));
  const rest = [...A.keys()].filter((n) => !done.has(n) && !pocketNames.has(n));
  if (rest.length) { comment('Other settings tacit-points carries'); for (const n of rest) emitA(n); }
  // section D names not placed in a group
  const lostSecrets = [...D].filter((n) => !done.has(n));
  if (lostSecrets.length) { comment('More secrets'); for (const n of lostSecrets) emitA(n); }

  comment('Bonus pockets: a pot of its own beside the daily pot, paid as ledger adjustments (`pm:` mining, `pc:` ceremony, `tb:`/`tbl:` tETH, `tp:` token pools, `lp:` liquidity). Each is off unless its\n# schedule, pocket and end are all set. Size, schedule and end are decided by z (see the table above); every schedule starts at UTC day 20809, so no day before the program is credited whenever\n# the service is first started. The feeds and scan settings below are tacit-points\'.');
  const endWritten = new Set();
  for (const p of DECIDED) {
    const e = POCKET_ENTRIES[p.id] ?? {};
    comment(p.name);
    if (e.feed) {
      const feed = views[e.view]?.feed;
      if (Array.isArray(feed) && feed.length) entry(e.feed, feed.join(','), `${feed.length} feed(s), as tacit-points' public /${e.view} lists them (their points are summed)`);
      else entry(e.feed, null, `TODO(z): copy tacit-points' ${e.feed} (a list of feed URLs, comma separated)`);
    }
    for (const n of e.carried ?? []) { done.add(n); const s = aValue(n); if (s?.value !== undefined) entry(n, s.value, POCKET_NOTES[n]); else entry(n, null, 'TODO(z): copy tacit-points\' value'); }
    for (const n of e.dashboard ?? []) entry(n, null, POCKET_NOTES[n]);
    for (const [k, v] of settingsOf(p)) {
      if (endWritten.has(k)) continue;
      if (k === p.endEnv) endWritten.add(k);
      const later = k === p.endEnv && endSecOf(p) !== END_SEC;      // a pocket whose end is not the program's says so
      entry(k, v, k === settingsOf(p)[0][0] ? 'decided by z (see the table)' : later ? `the program's end (${END_SEC}) plus ${hoursText(endSecOf(p) - END_SEC)}: this campaign asks its end of the time a day is paid, and its last day is paid about 30 minutes after it ends (see the table)` : undefined);
    }
  }
  return `${lines.join('\n')}\n`;
}

// ── command line ──
function main() {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  const file = args.find((a, i) => !a.startsWith('--') && (i === 0 || !['--views', '--extra'].includes(args[i - 1])));
  if (!file) { console.error('usage: node tools/points-s2-env-from-settings.mjs <settings.md> [--views <dir>] [--extra <settings.md>] [--write | --check]'); process.exit(2); }
  const settings = parseSettings(readFileSync(file, 'utf8'));
  const extra = opt('--extra') ? parseSettings(readFileSync(opt('--extra'), 'utf8')).A : new Map();
  const views = {};
  if (opt('--views')) for (const v of ['mine', 'ceremony']) { try { views[v] = JSON.parse(readFileSync(join(opt('--views'), `${v}.json`), 'utf8')); } catch { /* absent: the feed is left to z */ } }
  const body = generate(settings, { views, extra });
  const text = readBlueprint();
  // a name written here must not also be written by hand elsewhere in the block
  const mine = new Set([...body.matchAll(/^ {6}- key: (\w+)/gm)].map((m) => m[1]));
  const before = new Set(blueprintEnv(spliceRegion(text, SERVICE, REGION, ''), SERVICE).keys);
  const clash = [...mine].filter((k) => before.has(k));
  if (clash.length) { console.error(`${clash.join(', ')} is written in the block outside the generated region too`); process.exit(1); }
  if (args.includes('--check')) {
    const now = readRegion(text, SERVICE, REGION);
    if (now === body.replace(/\n$/, '')) { console.log('the generated region is up to date'); return; }
    console.error('the generated region differs from what would be written (run with --write)'); process.exit(1);
  }
  if (args.includes('--write')) { writeBlueprint(spliceRegion(text, SERVICE, REGION, body), RENDER_YAML); console.log(`wrote ${body.split('\n').length - 1} lines into the "${REGION}" region of ${SERVICE}`); return; }
  process.stdout.write(body);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
