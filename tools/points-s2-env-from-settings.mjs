#!/usr/bin/env node
// Writes the settings of `tacit-points-s2` (worker-relay/render.yaml) that tacit-points carries in its dashboard only, from a list of its live settings.
//
//   node tools/points-s2-env-from-settings.mjs <settings.md> [--views <dir>] [--extra <settings.md>] [--write | --check]
//
// <settings.md> lists the live service's settings, one per line, "- `NAME` = `value`" under "## A." (scoring settings to carry over unchanged) and
// "## B." (program settings: not carried by this tool), names only under "## C." (season 1's own corrections: never carried), "## D." (secrets and
// endpoints: written as `sync: false`, never with a value) and "## E.". A value the list cut short ("...[N chars total]") is never written: its entry is
// `sync: false` with a note, until a file with the whole value is given with --extra (the same format; its values replace the first file's).
// --views <dir> holds the saved public answers of tacit-points' GET /mine and GET /ceremony (mine.json, ceremony.json): their `feed` lists become
// POINTS_MINE_FEED and POINTS_CEREMONY_FEED (the list file only names a host for them).
//
// Without --write it prints the region; --write puts it between the `# >>> generated settings` and `# <<< generated settings` lines of the
// tacit-points-s2 block; --check exits 1 if the file's region differs from what this would write. Nothing here reads a secret: the input has none.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RENDER_YAML, readBlueprint, writeBlueprint, spliceRegion, readRegion, blueprintEnv } from './points-s2-lib.mjs';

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
// each bonus pocket: a pot of its own beside the daily pot. Its size, end and schedule are this program's own (set in the dashboard, never carried from tacit-points); its feeds and scan
// settings are carried. A schedule's FIRST entry must be this program's first day or later: a campaign pays from the later of the day the service first ran it and that entry.
const POCKETS = [
  { name: 'proof mining', feed: 'POINTS_MINE_FEED', view: 'mine', own: ['POINTS_MINE_SCHEDULE', 'POINTS_MINE_POCKET_WEI', 'POINTS_MINE_END_SEC'] },
  { name: 'ceremony points', feed: 'POINTS_CEREMONY_FEED', view: 'ceremony', own: ['POINTS_CEREMONY_SCHEDULE', 'POINTS_CEREMONY_POCKET_WEI', 'POINTS_CEREMONY_END_SEC'] },
  { name: 'tETH held on Bitcoin, and tETH in the Bitcoin pool (one end for both)', own: ['POINTS_TETHBTC_SCHEDULE', 'POINTS_TETHBTC_POCKET_WEI', 'POINTS_TETHBTC_END_SEC', 'POINTS_TETHBTC_LP_SCHEDULE', 'POINTS_TETHBTC_LP_POCKET_WEI'] },
  { name: 'token pools', carried: ['POINTS_TOKPOOL_POOLS', 'POINTS_TOKPOOL_ADDRESS_USD', 'POINTS_TOKPOOL_MIN_USD'], own: ['POINTS_TOKPOOL_SCHEDULE', 'POINTS_TOKPOOL_POCKET_WEI', 'POINTS_TOKPOOL_END_SEC', 'POINTS_TOKPOOL_FROM_BLOCK'] },
  { name: 'liquidity campaign (the pocket the service reports without a name)', own: ['POINTS_LP_SCHEDULE', 'POINTS_LP_POOLS', 'POINTS_LP_POCKET_WEI', 'POINTS_LP_END_SEC', 'POINTS_LP_FROM_BLOCK'] },
];
const POCKET_NOTES = {
  POINTS_TOKPOOL_FROM_BLOCK: 'a block from before 2026-12-21T00:00Z (a deposit does not count when the pool paid its sender in the day before it, so one day before the first paid day is enough); the head at the first deploy will do',
  POINTS_LP_FROM_BLOCK: 'must be before any of the pools was opened (a pool whose share transfers do not add up to its supply is not counted), so it is tacit-points\' block, not a recent one',
  POINTS_LP_POOLS: 'copy tacit-points\' (pool, weight and /spot flag as it has them)',
};

const wholeValue = (A, extra, name) => (extra.get(name) && extra.get(name).value !== undefined ? extra.get(name) : A.get(name));

export function generate(settings, { views = {}, extra = new Map() } = {}) {
  const { A, D } = settings;
  const lines = [];
  const say = (s) => lines.push(s);
  const entry = (key, value, note) => { if (note) say(`      # ${note}`); say(`      - key: ${key}`); say(value === null ? '        sync: false' : `        value: ${Q(value)}`); };
  const done = new Set();
  const comment = (text) => { for (const l of String(text).split('\n')) say(l.startsWith('#') ? `      ${l}` : `      # ${l}`); };
  const aValue = (name) => wholeValue(A, extra, name);
  const emitA = (name) => {
    done.add(name);
    if (D.has(name)) return entry(name, null, SECRET_NOTES[name]);
    const s = aValue(name);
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
      if (D.has(n) || A.has(n) || n in START_BLOCKS || n in SECRET_NOTES) emitA(n);
    }
  }
  // anything else the list carries under A that is not named above: written plainly, so nothing is silently left out (except the pocket settings, below)
  const pocketNames = new Set(POCKETS.flatMap((p) => [...(p.carried ?? []), ...p.own, ...(p.feed ? [p.feed] : [])]));
  const rest = [...A.keys()].filter((n) => !done.has(n) && !pocketNames.has(n));
  if (rest.length) { comment('Other settings tacit-points carries'); for (const n of rest) emitA(n); }
  // section D names not placed in a group
  const lostSecrets = [...D].filter((n) => !done.has(n));
  if (lostSecrets.length) { comment('More secrets'); for (const n of lostSecrets) emitA(n); }

  comment('Bonus pockets: a pot of its own beside the daily pot, paid as ledger adjustments (`pm:` mining, `pc:` ceremony, `tb:`/`tbl:` tETH, `tp:` token pools, `lp:` liquidity). Each is off unless its\n# schedule, pocket and end are all set. Size, end and schedule are this program\'s own and are NOT carried (tacit-points sized each for its own days): set them in the dashboard from the table\n# above. A campaign pays from the later of the day the service first ran it and its schedule\'s FIRST entry, so every schedule must start at UTC day 20809 or later, or a service\n# started before the program would pay the days before it. The feeds and scan settings below are tacit-points\'.');
  for (const p of POCKETS) {
    comment(p.name);
    if (p.feed) {
      const feed = views[p.view]?.feed;
      if (Array.isArray(feed) && feed.length) entry(p.feed, feed.join(','), `${feed.length} feed(s), as tacit-points' public /${p.view} lists them (their points are summed)`);
      else entry(p.feed, null, `TODO(z): copy tacit-points' ${p.feed} (a list of feed URLs, comma separated)`);
    }
    for (const n of p.carried ?? []) { done.add(n); const s = aValue(n); if (s?.value !== undefined) entry(n, s.value); else entry(n, null, 'TODO(z): copy tacit-points\' value'); }
    for (const n of p.own) entry(n, null, POCKET_NOTES[n] ?? 'z decides (see the table)');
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
