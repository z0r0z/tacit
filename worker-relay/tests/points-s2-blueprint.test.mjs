// The second points service (`tacit-points-s2` in worker-relay/render.yaml): what its block holds and what it must never hold, the settings generated into it from a list of
// tacit-points' live settings (tools/points-s2-env-from-settings.mjs), the day-keyed rules read by the service's own parsers on the program's first day, and the rule a bonus
// campaign starts by (the later of the day it first ran and its schedule's first entry), checked on the real campaign code with a clock of the test's own.
//   node worker-relay/tests/points-s2-blueprint.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLpTides } from '../src/lib/points-tide.js';
import { readBlueprint, blueprintEnv, serviceRange, spliceRegion, readRegion } from '../../tools/points-s2-lib.mjs';
import { parseSettings, generate, SERVICE, REGION } from '../../tools/points-s2-env-from-settings.mjs';
import { loadConfig, schedulesOf, resolveAll, pocketRows } from '../../tools/points-s2-terms-check.mjs';
import { openStore } from '../src/lib/points-store.js';
import { parseLpSchedule, parseLpPools, dayId, WAD } from '../src/lib/points-lp.js';
import { createLp } from '../src/lib/points-lp-service.js';
import { createMine } from '../src/lib/points-mine-service.js';
import { parseRateCapSchedule, rateCapForDay } from '../src/lib/points-rate-cap.js';
import { parseCategoryWeights, categoryWeightsForDay, parseEngagementSchedule, engagementFactor } from '../src/lib/points-engagement.js';
import { asTac, BUY_MAX, LIST_DAY, HOLD_DAYS } from '../../dapp/shop/points-rules.js';

const text = readBlueprint();
const S2 = blueprintEnv(text, 'tacit-points-s2'), S1 = blueprintEnv(text, 'tacit-points');
const block = (() => { const [a, b] = serviceRange(text, 'tacit-points-s2'); return text.slice(a, b); })();
const src = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const FIRST_DAY = 20809;

test('the block is its own service: its own disk and database, no shared secrets group, every name once', () => {
  assert.ok(/^ {4}disk:\n {6}name: points-s2-db\n {6}mountPath: \/var\/lib\/tacit-points-s2\n {6}sizeGB: 1$/m.test(block));
  assert.equal(S2.env.POINTS_DB_PATH, '/var/lib/tacit-points-s2/points.db');
  assert.notEqual(S2.env.POINTS_DB_PATH, S1.env.POINTS_DB_PATH ?? '/var/lib/tacit-points/points.db');
  assert.ok(!/^\s*- fromGroup:/m.test(block), 'a group of the relay\'s secrets is not mounted on a public service');
  assert.ok(/^ {4}plan: standard$/m.test(text.slice(...serviceRange(text, 'tacit-points'))), 'season 1 runs on the larger plan: a sync must not take it back');
  assert.ok(/autoDeploy: false/.test(block) && /plan: starter/.test(block) && /dockerCommand: node src\/points-indexer\.js/.test(block));
  assert.equal(new Set(S2.keys).size, S2.keys.length, 'a name is declared twice');
});

test('no secret has a value in the blueprint, and none of tacit-points\' own corrections is copied', () => {
  const secretLike = /(KEY|SECRET)$|^RPC_URL|_RPC_|^POINTS_(STARFISH_ETHERSCAN_KEY|TASKS_ADMIN_SECRET)$/;
  const withValue = Object.keys(S2.env).filter((k) => secretLike.test(k));
  assert.deepEqual(withValue, [], `these have a value: ${withValue}`);
  for (const k of ['RPC_URL', 'BASE_RPC_URL', 'ROBINHOOD_RPC_URL', 'RPC_URLS_FALLBACK', 'HOLDING_RPC_1', 'HOLDING_RPC_8453', 'POINTS_ROOT_SETTER_KEY', 'POINTS_STARFISH_ETHERSCAN_KEY', 'POINTS_TASKS_ADMIN_SECRET']) {
    assert.ok(S2.dashboard.includes(k), `${k} is declared sync: false`);
  }
  for (const k of ['POINTS_LEDGER_ADJUSTMENTS', 'POINTS_VOID_TXS', 'POINTS_TETHBTC_BACK']) assert.ok(!S2.keys.includes(k), `${k} belongs to tacit-points' own days and is not carried`);
  assert.ok(!/0x[0-9a-fA-F]{64}\b/.test(block), 'no 32-byte 0x value (a key) in the block');
});

// z's decision of 2026-12-19: the six pockets at tacit-points' original sizes (27,500 TAC), each over the program's 90 days, ended with it, except that the liquidity campaign's end is six
// hours later (it asks its end of the time a day is paid: see the real-code test below). The literals are written out here on purpose: the blueprint is checked against them, not against
// the code that wrote it.
const END = '1805673600', LP_END = '1805695200';
const DECIDED = {
  POINTS_MINE_SCHEDULE: '20809:daily=133.33,cap=0.004', POINTS_MINE_POCKET_WEI: '12000000000000000000000', POINTS_MINE_END_SEC: END,
  POINTS_CEREMONY_SCHEDULE: '20809:daily=17.22,cap=0.0333', POINTS_CEREMONY_POCKET_WEI: '1550000000000000000000', POINTS_CEREMONY_END_SEC: END,
  POINTS_LP_SCHEDULE: '20809:daily=333,create=0,cap=0.005;20839:daily=166,create=0,cap=0.005', POINTS_LP_POCKET_WEI: '19950000000000000000000', POINTS_LP_END_SEC: LP_END,
};
test('the three bonus pockets are the ones z decided on 2026-12-22 (V1 pool pockets cut): proof mining 12,000, ceremony 1,550, TAC/ETH pool liquidity 19,950 TAC (front-loaded: 333 a day for 30 days, then 166), each paid over 90 days from day 20809, none able to overspend', () => {
  for (const [k, v] of Object.entries(DECIDED)) assert.equal(S2.env[k], v, k);
  const pocketKeys = S2.keys.filter((k) => /^POINTS_(MINE|CEREMONY|TETHBTC|TETHBTC_LP|TOKPOOL|LP)_(POCKET_WEI|END_SEC|SCHEDULE)$/.test(k));
  assert.deepEqual(pocketKeys.sort(), Object.keys(DECIDED).sort(), 'no other pocket setting: the tETH and token-pool pockets are gone');
  let total = 0n, dailies = 0n;
  for (const prefix of ['MINE', 'CEREMONY', 'LP']) {
    const wei = BigInt(S2.env[`POINTS_${prefix}_POCKET_WEI`]), warn = [], sched = parseLpSchedule(S2.env[`POINTS_${prefix}_SCHEDULE`], (m) => warn.push(m));
    assert.deepEqual(warn, [], prefix);
    assert.equal(sched.length, prefix === 'LP' ? 2 : 1, `${prefix}: one entry, the liquidity campaign two (333 TAC a day for 30 days, then 166)`);
    assert.equal(sched[0].fromDay, FIRST_DAY, `${prefix}: keyed from the program's first day`);
    if (prefix === 'LP') assert.equal(sched[1].fromDay, FIRST_DAY + 30, 'LP: the second step starts 30 days in');
    const paid90 = sched.reduce((sum, e, i) => sum + e.dailyWei * BigInt((i + 1 < sched.length ? sched[i + 1].fromDay : FIRST_DAY + 90) - e.fromDay), 0n);
    assert.ok(paid90 <= wei, `${prefix}: 90 days of its daily amounts never pass the pocket`);
    assert.ok(wei - paid90 < 90n * 10n ** 16n, `${prefix}: and fall short of it by under a cent a day`);
    total += wei; dailies += sched[0].dailyWei;
  }
  assert.equal(total, 33_500n * WAD);
  assert.equal(dailies, 48355n * 10n ** 16n, 'the three first-day dailies add up to 483.55 TAC');
  assert.equal(parseLpSchedule(S2.env.POINTS_LP_SCHEDULE)[0].createWei, 0n, 'the liquidity campaign pays no opening bonus');
  // every end is the program's, the start of the day after its last day (2027-03-22T00:00:00Z), but the liquidity campaign's: six hours later
  assert.equal(Number(END), (FIRST_DAY + 90) * 86400);
  assert.equal(Number(LP_END), Number(END) + 6 * 3600);
  assert.deepEqual(Object.entries(S2.env).filter(([k]) => /^POINTS_.*_END_SEC$/.test(k) && !/TASKS/.test(k)).filter(([, v]) => v !== END).map(([k]) => k), ['POINTS_SHOP_END_SEC', 'POINTS_LP_END_SEC'], 'the liquidity campaign is the only pocket whose end is not the program\'s');
  assert.ok(!('POINTS_TETHBTC_BACK' in S2.env) && !S2.dashboard.includes('POINTS_TETHBTC_BACK'), 'the back payment is not carried');
  // tacit-points' own schedules keyed before the program are not here, and the pool and scan settings tacit-points keeps in its dashboard are asked for
  assert.ok(!/20751:|20781:|20789:|20754:|20782:daily|20799:daily/.test(Object.values(DECIDED).join(';')));
  for (const k of ['POINTS_LP_POOLS', 'POINTS_LP_FROM_BLOCK']) assert.ok(S2.dashboard.includes(k), `${k} is copied from tacit-points' dashboard`);
  assert.ok(S2.env.POINTS_MINE_FEED.split(',').length === 4 && S2.env.POINTS_CEREMONY_FEED.split(',').length === 3, 'the feeds are carried');
  assert.deepEqual(S2.env.POINTS_LP_EXCLUDE.split(','), ['0x0000003bF4BA0B21f5e0d35119b337F4d4CF82E0', '0x0000000Ca78696Ca0B994dB9DeF34da83b3a5DF0'], 'the old farm and the Tide Pool\'s wrapper hold shares for others and are not paid as holders');
  const tides = parseLpTides(S2.env.POINTS_LP_TIDE, ['0x0155358241411dB868BA714aE7c83A27087e3D6E'], (m) => assert.fail(m));
  assert.deepEqual(tides.map((t) => [t.asset, t.wrapper, t.perUnit, t.fromDay]), [[4, '0x0000000ca78696ca0b994db9def34da83b3a5df0', '100000000000', 20813]], 'the Tide Pool\'s TAC/ETH slot is counted for those who put into it');
  // every TODO(z) marks a setting that has no value here
  const lines = block.split('\n');
  lines.forEach((l, i) => {
    if (!/TODO\(z\)/.test(l)) return;
    const next = lines.slice(i + 1).find((x) => /^ {6}- key: /.test(x));
    const name = /key: (\w+)/.exec(next)[1];
    assert.ok(S2.dashboard.includes(name), `TODO(z) is followed by ${name}, which has a value`);
  });
});
test('Starfish: this service runs its own ledger with the rule tacit-points has live (rounds included), and the exclusion list and the Etherscan key are secrets', () => {
  const names = S2.keys.filter((k) => /^POINTS_STARFISH/.test(k));
  assert.deepEqual(names.sort(), ['POINTS_STARFISH', 'POINTS_STARFISH_ETHERSCAN_KEY', 'POINTS_STARFISH_EXCLUDE_FILE', 'POINTS_STARFISH_PARAMS', 'POINTS_STARFISH_SWAP_ZAPS']);
  assert.ok(S2.dashboard.includes('POINTS_STARFISH_ETHERSCAN_KEY') && !('POINTS_STARFISH_ETHERSCAN_KEY' in S2.env), 'the Etherscan key is sync: false');
  assert.equal(S2.env.POINTS_STARFISH, '1');
  assert.equal(S2.env.POINTS_STARFISH_EXCLUDE_FILE, '/etc/secrets/points-starfish-exclude.txt');
  assert.equal(S2.env.POINTS_STARFISH_SWAP_ZAPS.split(',').length, 2);
  // The value tacit-points had live on 2026-12-19 after the cap-rounds deploy (a65f8eca3). This service replays the ledger from the chain from day 20803, so it needs the same
  // value to give the same rows: a change to one is a change to both, and this test is where that is said.
  assert.deepEqual(JSON.parse(S2.env.POINTS_STARFISH_PARAMS), { minEth: 0.001, bonusScale: 4, bonusHalfEth: 50, rounds: { day: 20807, ladder: [2, 1.75, 1.6, 1.5] } });
  assert.ok(!S2.dashboard.includes('POINTS_STARFISH_PARAMS'), 'it is written in the blueprint, not left to the dashboard');
});

test('the NFT shop\'s pocket: up to 150 TAC a day and 4,000 TAC in all, a point worth what the shop\'s page says, open until the last day\'s buys are paid', () => {
  const [on, off, ...rest] = parseLpSchedule(S2.env.POINTS_SHOP_SCHEDULE), last = FIRST_DAY + 89, end = Number(S2.env.POINTS_SHOP_END_SEC);
  assert.deepEqual([on.fromDay, on.dailyWei, off.fromDay, off.off, rest.length], [20817, 150n * WAD, last + HOLD_DAYS + 1, true, 0]);
  assert.equal(on.capWeiPerUsdDay * BigInt(BUY_MAX), BigInt(asTac(BUY_MAX)) * WAD, 'the most a point is paid is what the page counts it as');
  assert.ok(BigInt(LIST_DAY) * on.capWeiPerUsdDay * 10n === on.dailyWei, 'listings take a tenth of a full day, buyers the rest');
  assert.equal(BigInt(S2.env.POINTS_SHOP_POCKET_WEI), 4000n * WAD);
  assert.equal(end, off.fromDay * 86400);
  assert.ok(end < Date.UTC(2027, 3, 5) / 1000, 'before the distributor stops taking roots');
  assert.equal(S2.env.POINTS_SHOP_FEED, 'https://api.tacit.finance/shop/points/credits');
  for (const k of Object.keys(S2.env).filter((n) => n.startsWith('POINTS_SHOP_'))) assert.ok(!S1.keys.includes(k), `${k} is not set on tacit-points`);
});

test('the Starfish bucket: 59,940 TAC over the 90 days, 666 TAC a day, ends with the program, read by the service\'s own parser', () => {
  const sched = parseLpSchedule(S2.env.POINTS_SFBUCKET_SCHEDULE);
  assert.equal(sched.length, 2);
  assert.equal(sched[0].fromDay, FIRST_DAY);
  assert.equal(sched[0].dailyWei, 666n * WAD, '666 TAC a day');
  assert.equal(sched[0].capWeiPerUsdDay, 30n * WAD / 1000n, 'no point is paid more than 0.03 TAC');
  assert.equal(sched[0].createWei ?? 0n, 0n, 'create= pays nothing in the bucket');
  assert.ok(sched[1].off && sched[1].fromDay === FIRST_DAY + 90, 'off from the day after the last program day');
  const pocket = BigInt(S2.env.POINTS_SFBUCKET_POCKET_WEI);
  assert.equal(pocket, 59_940n * WAD);
  assert.ok(90n * sched[0].dailyWei <= pocket, 'the 90 days cannot overdraw the pocket');
  assert.ok(pocket - 90n * sched[0].dailyWei < 1n * WAD, 'and the pocket is not left with more than a TAC over');
  assert.equal(S2.env.POINTS_SFBUCKET_END_SEC, String(Number(S2.env.POINTS_PROGRAM_START_SEC) + 90 * 86400), 'it ends with the program');
  for (const k of ['POINTS_SFBUCKET_SCHEDULE', 'POINTS_SFBUCKET_POCKET_WEI', 'POINTS_SFBUCKET_END_SEC']) assert.ok(!(k in S1.env) && !S1.keys.includes(k), `${k} is not set on tacit-points: season 1 has no bucket`);
});

test('the program: 90 days from 2026-12-22T00:00:00Z (UTC day 20809), a base pot of 9,000 TAC for the `.wei` names (every other base activity is weighted 0), the second distributor', () => {
  assert.equal(S2.env.POINTS_PROGRAM_START_SEC, '1797897600');
  assert.equal(Number(S2.env.POINTS_PROGRAM_START_SEC) % 86400, 0);
  assert.equal(Number(S2.env.POINTS_PROGRAM_START_SEC) / 86400, FIRST_DAY);
  assert.equal(S2.env.POINTS_PROGRAM_DAYS, '90');
  assert.equal(S2.env.POINTS_PROGRAM_TOTAL_WEI, String(9_000n * WAD));
  assert.equal(S2.env.POINTS_DISTRIBUTOR_ADDR, '0x6B310f010041d0865DC9b1bAbF83F8Cf6bA6eAe0');
  assert.notEqual(S1.env.POINTS_DISTRIBUTOR_ADDR.toLowerCase(), S2.env.POINTS_DISTRIBUTOR_ADDR.toLowerCase());
  assert.equal(S2.env.POINTS_START_BLOCK, '26039038', 'the early-adopter count carries on from tacit-points\' start block (the default; z has not decided otherwise)');
  assert.equal(S2.env.POINTS_START_BLOCK, S1.env.POINTS_START_BLOCK);
});

test('.wei names: the limit a point is paid rises on 30 December, for the names alone, and nobody is paid more than a name costs', () => {
  const limits = parseRateCapSchedule(S2.env.POINTS_RATE_CAP_SCHEDULE, (m) => assert.fail(m)), on = (d) => rateCapForDay(limits, d);
  assert.deepEqual([on(FIRST_DAY), on(20816), on(20817), on(FIRST_DAY + 89)], [30n, 30n, 150n, 150n].map((m) => (m * WAD) / 1000n));
  const day = 20817, weights = categoryWeightsForDay(parseCategoryWeights(S2.env.POINTS_CATEGORY_WEIGHTS), day), names = 1000;   // points an ETH of fee, before the bonuses
  for (const other of ['wrap', 'evmpooldeposit', 'btcpool', 'holding', 'zswapeth', 'cbtcmint', 'cbtchold', 'cusdmint', 'pmbet', 'pmcreate']) assert.equal(weights[other], 0, `${other} takes nothing from the names' pot`);
  assert.ok(!('weiname' in weights), 'the names count in full');
  // the most a name can bring back: the early bonus where it stood when this was set (124 registrations), the top holder boost and a second active day, at 0.000609 ETH a TAC
  const spec = parseEngagementSchedule(S2.env.POINTS_ENGAGEMENT).at(-1).spec, boost = Math.max(...S2.env.TAC_BOOST_TIERS.split(',').map((t) => Number(t.split(':')[1])));
  const back = (h, days) => (Number(on(day)) / 1e18) * names * (1 + 4 / (1 + 124 / 200)) * h * engagementFactor(spec, { kinds: 1, activeDays: days }) * 0.000609;
  assert.ok(back(1, 1) > 0.3 && back(1, 1) < 0.35, `a name brings back about a third of its fee (${back(1, 1)})`);
  assert.ok(back(boost, 2) < 0.8, `and well under its fee with every bonus (${back(boost, 2)})`);
});

test('what the blueprint gives tacit-points is given here unless it must differ, and what tacit-points leaves to the dashboard is left to it here too', () => {
  // season 2 pays Starfish, proving, TAC/ETH liquidity and .wei names: the base pot is the names' alone (every other base activity is weighted 0 from day 20809), with a per-point limit of its own
  const mustDiffer = new Set(['POINTS_DB_PATH', 'POINTS_PROGRAM_START_SEC', 'POINTS_DISTRIBUTOR_ADDR', 'POINTS_PROGRAM_TOTAL_WEI', 'POINTS_CATEGORY_WEIGHTS', 'POINTS_RATE_CAP_SCHEDULE', 'POINTS_MINE_SCHEDULE', 'POINTS_MINE_POCKET_WEI', 'POINTS_LP_SCHEDULE', 'POINTS_LP_POCKET_WEI']);
  for (const [k, v] of Object.entries(S1.env)) {
    if (mustDiffer.has(k)) { assert.notEqual(S2.env[k], v, `${k} must differ`); continue; }
    assert.equal(S2.env[k], v, `${k} is the same as tacit-points'`);
  }
  for (const k of S1.dashboard) assert.ok(S2.keys.includes(k), `${k} (dashboard only on tacit-points) is declared here too`);
});

test('the generated region sits between its markers and holds no name the block writes elsewhere', () => {
  const body = readRegion(text, SERVICE, REGION);
  assert.ok(body && body.length > 500, 'the region is filled');
  const mine = [...body.matchAll(/^ {6}- key: (\w+)/gm)].map((m) => m[1]);
  const outside = blueprintEnv(spliceRegion(text, SERVICE, REGION, ''), SERVICE).keys;
  assert.deepEqual(mine.filter((k) => outside.includes(k)), []);
  assert.equal(new Set(mine).size, mine.length);
  const i = block.indexOf('# >>> pocket table'), j = block.indexOf('# >>> generated settings');
  assert.ok(i > 0 && j > i, 'the pocket table comes before the settings that refer to it');
});

// ── the generator, on a list of its own ──
const LIST = `# list
## A. Scoring settings
- \`POINTS_BUDGETS\` = \`20747:stay=holding@0.25/0.02;20750:stay=holding@0.25/0.03,loop=wrap@0.6!/0.03 ...[500 chars total]\`
- \`POINTS_ADDRESS_DAY_CAPS\` = \`20741:off;20796:wrap=2\`
- \`POINTS_EXCLUDE_ADDRESSES\` = \`20785:0x9cbd4bfa7dbd659bd4c442a951e4ff749642d1f1\`
- \`POINTS_STARFISH_PARAMS\` = \`{"minEth":0.001,"bonusScale":4}\`
- \`POINTS_STARFISH\` = \`1\`
- \`POINTS_STARFISH_EXCLUDE_FILE\` = \`/etc/secrets/x.txt\`
- \`SOME_JSON_SETTING\` = \`{"a":1,"b":"x y"}\`
- \`EVM_POOL_POINTS_START_BLOCK_1\` = \`26069692\`
- \`TAC_BOOST_START_BLOCK\` = \`26061220\`
- \`POINTS_TOKPOOL_POOLS\` = \`0x6C0be904750Fe1b50cd7207cc94731642d99e908/0xe77D82b9A7B686ADc5F31F4cb83286981AC55FE4=usd\`
- \`POINTS_TOKPOOL_FROM_BLOCK\` = \`26264000\`
- \`SOME_NEW_SETTING\` = \`7\`
## B. Program settings
- \`POINTS_PROGRAM_START_SEC\` = \`1790121600\`
- \`POINTS_MINE_POCKET_WEI\` = \`99\`
- \`POINTS_MINE_SCHEDULE\` = \`20751:daily=400,cap=0.01\`
- \`POINTS_MINE_FEED\` = \`url host: api.tacit.finance\`
## C. Season 1 only
- \`POINTS_LEDGER_ADJUSTMENTS\`: 4194 characters; season 1 only
- \`POINTS_VOID_TXS\`: 20032 characters; season 1 only
## D. Secrets
- \`RPC_URL\`: set live (value not read)
- \`POINTS_ROOT_SETTER_KEY\`: set live (value not read)
## E. Other
\`POINTS_START_BLOCK\`, \`POOL_ADDR\`
`;
test('generator: a value cut short is never written, secrets and the exclusion list have no value, the corrections are never copied', () => {
  const out = generate(parseSettings(LIST), { views: { mine: { feed: ['https://a.example/credits', 'https://b.example/credits'] } } });
  const env = (() => { const t = spliceRegion(text, SERVICE, REGION, out); return blueprintEnv(t, SERVICE); })();
  assert.ok(env.dashboard.includes('POINTS_BUDGETS') && !('POINTS_BUDGETS' in env.env), 'the cut-off POINTS_BUDGETS is not written as a value');
  assert.ok(/TODO\(z\): copy tacit-points' value \(500 characters; only the first \d+ were available/.test(out));
  assert.ok(!out.includes('stay=holding@0.25/0.02'), 'no part of the cut-off value appears');
  assert.equal(env.env.POINTS_ADDRESS_DAY_CAPS, '20741:off;20796:wrap=2');
  assert.equal(env.env.SOME_JSON_SETTING, '{"a":1,"b":"x y"}', 'JSON survives the quoting');
  for (const k of ['POINTS_EXCLUDE_ADDRESSES', 'RPC_URL', 'POINTS_ROOT_SETTER_KEY', 'EVM_POOL_POINTS_START_BLOCK_1']) assert.ok(env.dashboard.includes(k) && !(k in env.env), `${k} is left to the dashboard`);
  assert.equal(env.env.POINTS_STARFISH_PARAMS, '{"minEth":0.001,"bonusScale":4}', 'the Starfish rule is written from the list, as the live service has it (the rounds change is deployed)');
  assert.equal(env.env.POINTS_STARFISH, '1'); assert.equal(env.env.POINTS_STARFISH_EXCLUDE_FILE, '/etc/secrets/x.txt');
  assert.ok(/the Starfish rule, the same as tacit-points has live/.test(out) && !/AFTER the Starfish rounds change is deployed/.test(out), 'its note says to keep the two the same');
  assert.equal(env.env.POINTS_TOKPOOL_FROM_BLOCK, '26264000', 'the token pool scan starts where tacit-points\' does');
  assert.ok(!out.includes('0x9cbd4bfa'), 'the exclusion list is not copied');
  assert.equal(env.env.TAC_BOOST_START_BLOCK, '26061220', 'the TAC boost start block stays tacit-points\'');
  assert.equal(env.env.POINTS_MINE_FEED, 'https://a.example/credits,https://b.example/credits', 'the feeds come from the public view');
  assert.equal(env.env.POINTS_MINE_POCKET_WEI, '12000000000000000000000', 'a pocket\'s size and schedule are z\'s decision, whatever the list says');
  assert.equal(env.env.POINTS_MINE_SCHEDULE, '20809:daily=133.33,cap=0.004');
  assert.ok(!out.includes('20751:daily=400'), 'tacit-points\' schedule is not carried');
  assert.ok(!/POINTS_PROGRAM_START_SEC|POINTS_LEDGER_ADJUSTMENTS|POINTS_VOID_TXS/.test(out), 'program settings and corrections are not this tool\'s');
  assert.equal(env.env.SOME_NEW_SETTING, '7', 'a setting nobody planned for is written, not dropped');
  assert.equal(generate(parseSettings(LIST), { views: {} }).includes('TODO(z): copy tacit-points\' POINTS_MINE_FEED'), true, 'without the public view the feed is left to the dashboard');
});
test('generator: a second list with the whole value completes a cut-off one, and the same input writes the same text', () => {
  const full = parseSettings('## A. x\n- `POINTS_BUDGETS` = `20747:stay=holding@0.25/0.02`\n').A;
  const out = generate(parseSettings(LIST), { extra: full });
  assert.ok(/- key: POINTS_BUDGETS\n {8}value: "20747:stay=holding@0\.25\/0\.02"/.test(out));
  assert.equal(generate(parseSettings(LIST)), generate(parseSettings(LIST)));
});

// ── the day-keyed rules, on the program's first day ──
test('the blueprint\'s own day-keyed rules, read by the service\'s parsers: what is in force on day 20809 is what was in force on 20808, and none is keyed from 20809 on except the weights that cut the V1 activities and the .wei names\' limit', async () => {
  const { CFG } = await loadConfig({ ...S2.env });
  const warnings = [];
  const rows = resolveAll(await schedulesOf(CFG, (m) => warnings.push(m)), [20808, 20809, 20810]).filter((r) => r.set);
  assert.deepEqual(warnings, []);
  assert.ok(rows.length >= 7, `the rules that are set (${rows.map((r) => r.name)})`);
  for (const r of rows) {
    if (r.name === 'POINTS_CATEGORY_WEIGHTS') { assert.deepEqual(r.keyedFromFirstDay, [20809], 'the weights that cut the V1 activities start on the first day, on purpose'); continue; }
    assert.equal(r.at[20809].value, r.at[20808].value, `${r.name}: the same on 20809 as on 20808`);
    assert.deepEqual(r.keyedFromFirstDay, r.name === 'POINTS_RATE_CAP_SCHEDULE' ? [20817] : [], `${r.name}: no entry keyed from 20809 on but the names' limit, from 30 December`);
  }
});
test('the same on a full list of tacit-points\' rules (budgets and exclusions included): a rule keyed from 20809 or later is found', async () => {
  const env = { ...S2.env, POINTS_BUDGETS: '20747:stay=holding+cbtchold@0.25/0.02;20781:stay=holding+cbtchold@0.25/0.03,loop=wrap+evmpooldeposit@0.3!/0.03', POINTS_EXCLUDE_ADDRESSES: '20785:0x9cbd4bfa7dbd659bd4c442a951e4ff749642d1f1' };
  const read = async (e) => resolveAll(await schedulesOf((await loadConfig(e)).CFG), [20808, 20809, 20810]).filter((r) => r.set);
  const rows = await read(env);
  for (const n of ['POINTS_BUDGETS', 'POINTS_EXCLUDE_ADDRESSES']) { const r = rows.find((x) => x.name === n); assert.ok(r && r.sameAsLastDay && !r.keyedFromFirstDay.length, n); }
  assert.deepEqual(rows.find((x) => x.name === 'POINTS_BUDGETS').at[20809].entry, 20781, 'the last entry that has started is in force');
  // a rule that starts on the first day, or a day later, is not the same on 20809 and is reported as keyed from it
  const later = await read({ ...env, POINTS_ADDRESS_DAY_CAPS: '20741:off;20796:wrap=2;20809:wrap=9', POINTS_SWAP_FEE_WEIGHT: '20787:500;20810:off' });
  const caps = later.find((r) => r.name === 'POINTS_ADDRESS_DAY_CAPS'), fee = later.find((r) => r.name === 'POINTS_SWAP_FEE_WEIGHT');
  assert.equal(caps.sameAsLastDay, false); assert.deepEqual(caps.keyedFromFirstDay, [20809]);
  assert.equal(fee.sameAsLastDay, true, 'a change from 20810 does not touch 20809'); assert.deepEqual(fee.keyedFromFirstDay, [20810]);
});

// ── the bonus campaigns' first day ──
test('a bonus campaign pays from the later of the day it first ran and its schedule\'s first entry: tacit-points\' schedule would pay days before the program, a re-keyed one does not', async () => {
  const DAY = 86400, t = (day, h = 0, m = 0) => day * DAY + h * 3600 + m * 60;
  const run = async (scheduleText) => {
    const dir = mkdtempSync(join(tmpdir(), 'pocket-start-')), store = openStore(join(dir, 'p.db'));
    const clock = { now: t(20807, 12) }, asked = [], said = [];
    const miners = { 20807: '0x' + '07'.repeat(20), 20808: '0x' + '08'.repeat(20), 20809: '0x' + '09'.repeat(20), 20810: '0x' + 'aa'.repeat(20) };
    const mine = createMine({
      store, nowSec: () => clock.now, graceSecs: 1800, log: (m) => said.push(m),
      cfg: { schedule: parseLpSchedule(scheduleText), feedUrl: ['https://feed.example/credits'], pocketWei: 5_000n * WAD, endSec: 1805673600 },
      fetchJson: async (url) => { const day = Number(/day=(\d+)/.exec(url)[1]); asked.push(day); return { day, over: true, miners: [{ miner: miners[day], proofs: 1, points: 100 }] }; },
      fundingInputs: async () => ({ heldWei: 10n ** 30n, claimedWei: 0n, nextDay: 20809 }), budgetFor: () => 1111n * WAD,
    });
    await mine.cycle();                                    // deployed on day 20807, before the program
    clock.now = t(20810, 0, 40);                           // the first root is due after day 20809 settles
    await mine.cycle();
    const paid = store.db.prepare("SELECT address FROM reward_adjustments WHERE id LIKE 'pm:%'").all().map((r) => r.address).sort();
    return { asked, paid, miners, record: [20807, 20808, 20809, 20810].filter((d) => mine.dayRecord(d)) };
  };
  const s1Keyed = await run('20751:daily=400,cap=0.004;20781:daily=400,cap=0.004');
  assert.deepEqual(s1Keyed.record, [20807, 20808, 20809], 'tacit-points\' schedule pays the days before the program too');
  assert.deepEqual(s1Keyed.paid, [20807, 20808, 20809].map((d) => s1Keyed.miners[d]).sort());
  const reKeyed = await run('20809:daily=400,cap=0.004');
  assert.deepEqual(reKeyed.record, [20809], 'a schedule that starts on day 20809 pays only from it');
  assert.deepEqual(reKeyed.asked, [20809], 'and the feed is not even asked about the days before');
  assert.deepEqual(reKeyed.paid, [reKeyed.miners[20809]]);
  const decided = await run(S2.env.POINTS_MINE_SCHEDULE);
  assert.deepEqual(decided.record, [20809], 'the blueprint\'s own mining schedule, on a service first run on day 20807, pays from day 20809 only');
  assert.deepEqual(decided.paid, [decided.miners[20809]]);
});
test('the pockets\' end, 1805673600, with the real campaign code: mining is paid through day 20899 (a day is asked of its start) and day 20900 is held as ended', async () => {
  const DAY = 86400, t = (day, h = 0, m = 0) => day * DAY + h * 3600 + m * 60;
  const dir = mkdtempSync(join(tmpdir(), 'pocket-end-')), store = openStore(join(dir, 'p.db'));
  const clock = { now: t(20897, 12) }, said = [];
  const mine = createMine({
    store, nowSec: () => clock.now, graceSecs: 1800, log: (m) => said.push(m),
    cfg: { schedule: parseLpSchedule(S2.env.POINTS_MINE_SCHEDULE), feedUrl: ['https://feed.example/credits'], pocketWei: BigInt(S2.env.POINTS_MINE_POCKET_WEI), endSec: Number(S2.env.POINTS_MINE_END_SEC) },
    fetchJson: async (url) => { const day = Number(/day=(\d+)/.exec(url)[1]); return { day, over: true, miners: [{ miner: '0x' + (day % 200 + 16).toString(16).repeat(20), proofs: 1, points: 100 }] }; },
    fundingInputs: async () => ({ heldWei: 10n ** 30n, claimedWei: 0n, nextDay: 20897 }), budgetFor: () => 1111n * WAD,
  });
  await mine.cycle();
  clock.now = t(20901, 0, 40);                             // days 20897 to 20900 are all over
  await mine.cycle();
  assert.deepEqual([20896, 20897, 20898, 20899, 20900].filter((d) => mine.dayRecord(d)), [20897, 20898, 20899]);
  assert.ok(said.some((m) => /ended/.test(m)), `day 20900 is held for the campaign having ended: ${said.join(' | ')}`);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM reward_adjustments WHERE id LIKE 'pm:day:20900:%'").get().n, 0);
});
// The liquidity campaign asks its end of the TIME a day is paid (lib/points-lp-service.js: holdFor(total, t) with t the clock when the day is settled), not of the day's start like the others,
// and the program's last day is paid no sooner than about 30 minutes after it ends. At the program's own end that day would be held as ended; at the blueprint's end, six hours later, it is paid
// (settled up to 6 hours after the day ends), and the day after it, paid a day later at the soonest, is not. The real service on a real store, a fake chain of one pool (the same shape as
// tests/points-lp-service.test.mjs's), the blueprint's own schedule, pocket and end.
test('the liquidity campaign\'s end, 1805695200: its last day, 20898, is paid (even settled 5.5 hours late) and day 20899 is held as ended; at the program\'s end, 1805673600, day 20898 would be lost', async () => {
  const HOUR = 3600, DAY = 86400, EPOCH = 1_790_000_000, T = (day, h = 0, m = 0) => day * DAY + h * HOUR + m * 60, LAST = FIRST_DAY + 89;
  const ZERO = '0x0000000000000000000000000000000000000000', DEAD = '0x000000000000000000000000000000000000dEaD';
  const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', FEED = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419';
  const POOL = '0xaaaa000000000000000000000000000000000001', SYN = '0xcccc000000000000000000000000000000000003', HOLDER = '0x1111111111111111111111111111111111111111';
  // `settleAt`: when the service first runs after day 20898 ends (the earliest it can pay the day is 1800 s after its end)
  const run = async (endSec, settleAt = T(LAST + 1) + 1900) => {
    const dir = mkdtempSync(join(tmpdir(), 'lp-end-')), store = openStore(join(dir, 'p.db'));
    const clock = { t: T(LAST) - 2 * HOUR }, said = [];
    // the pool's shares, all minted before day 20898 begins: a thousand units to the dead address, then 600 shares to the holder
    const events = [{ block: T(LAST) - 5400 - EPOCH, from: ZERO, to: DEAD, value: 1000n }, { block: T(LAST) - 5300 - EPOCH, from: ZERO, to: HOLDER, value: 600n * WAD }].map((e, idx) => ({ ...e, idx }));
    const client = {
      getBlockNumber: async () => BigInt(clock.t - EPOCH),
      getBlock: async ({ blockNumber }) => ({ timestamp: BigInt(Number(blockNumber) + EPOCH), hash: '0x' + Number(blockNumber).toString(16).padStart(64, '0') }),
      getCode: async () => '0x6001',
      getLogs: async ({ address, fromBlock, toBlock }) => events.filter((e) => address.toLowerCase() === POOL && BigInt(e.block) >= fromBlock && BigInt(e.block) <= toBlock && e.block + EPOCH <= clock.t)
        .map((e) => ({ address: POOL, blockNumber: BigInt(e.block), logIndex: e.idx, args: { from: e.from, to: e.to, value: e.value } })),
      readContract: async ({ address, functionName, args, blockNumber }) => {
        const a = address.toLowerCase(), at = blockNumber == null ? clock.t - EPOCH : Number(blockNumber);
        if (a === FEED.toLowerCase()) return [1n, 2500n * 10n ** 8n, 0n, BigInt(at + EPOCH), 1n];
        if (a !== POOL) throw new Error('no such contract');
        if (functionName === 'token0') return USDC;
        if (functionName === 'token1') return SYN;
        if (functionName === 'reserve0') return 1000n * 10n ** 6n;
        if (functionName === 'reserve1') return 1000n * WAD;
        if (functionName === 'sqrtPriceCurrent') return 10n ** 24n;
        if (functionName === 'totalSupply') return events.filter((e) => e.block <= at).reduce((sum, e) => sum + e.value, 0n);
        if (functionName === 'balanceOf' && args[0] === ZERO) return 0n;
        throw new Error(`unexpected ${functionName}`);
      },
    };
    const lp = createLp({
      store, client, graceSecs: 1800, nowSec: () => clock.t, log: (...m) => said.push(m.join(' ')), budgetFor: () => 1111n * WAD,
      fundingInputs: async () => ({ heldWei: 100_000n * WAD, claimedWei: 0n, nextDay: LAST }),
      cfg: {
        schedule: parseLpSchedule(S2.env.POINTS_LP_SCHEDULE), pools: parseLpPools(POOL), pocketWei: BigInt(S2.env.POINTS_LP_POCKET_WEI), endSec,
        reserveDays: 2, minUsdWei: 20n * WAD, minSamples: 12, exclude: [], fromBlock: T(LAST) - 2 * HOUR - EPOCH, usdc: USDC, ethUsdFeed: FEED, confirmations: 12, chunk: 2000,
      },
    });
    const paid = (day) => store.db.prepare('SELECT wei FROM reward_adjustments WHERE id = ?').get(dayId(day, HOLDER))?.wei;
    const hours = async (from, to) => { for (let t = from; t < to; t += HOUR) { clock.t = t; await lp.cycle(); } };
    await hours(T(LAST) - 2 * HOUR, T(LAST + 1));              // day 20898, an hourly reading each
    clock.t = settleAt; await lp.cycle();                      // the day is over and its grace (1800 s) has passed: it is paid now, or held
    const lastDay = paid(LAST);
    await hours(Math.ceil((settleAt + 1) / HOUR) * HOUR, T(LAST + 2));      // day 20899, an hourly reading each
    clock.t = T(LAST + 2) + 1900; await lp.cycle();
    return { lastDay, after: paid(LAST + 1), said };
  };
  const end = Number(S2.env.POINTS_LP_END_SEC);
  assert.equal(end, Number(S2.env.POINTS_MINE_END_SEC) + 6 * HOUR, 'the blueprint\'s end is the others\' plus six hours');
  const asBlueprint = await run(end);
  assert.ok(asBlueprint.lastDay && BigInt(asBlueprint.lastDay) > 0n, `the program's last day is paid at the blueprint's end (${asBlueprint.lastDay}): ${asBlueprint.said.join(' | ')}`);
  assert.equal(BigInt(asBlueprint.lastDay), 9999999999999999981n, 'it pays the holder what the cap allows: 0.005 TAC per dollar of the 2,000 dollar pool, a day (10 TAC less rounding), well under the schedule\'s 166');
  assert.equal(asBlueprint.after, undefined, 'the day after it is not paid');
  assert.ok(asBlueprint.said.some((m) => /lp credits wait: ended \(day 20899/.test(m)), `day 20899 is held for the campaign having ended: ${asBlueprint.said.join(' | ')}`);
  // the margin: settled five and a half hours after the day ended it is still paid; one second after the end it is held
  const late = await run(end, T(LAST + 1) + 5.5 * HOUR);
  assert.equal(BigInt(late.lastDay ?? 0), 9999999999999999981n, `day 20898, first settled 5.5 hours after it ended, is paid: ${late.said.join(' | ')}`);
  const tooLate = await run(end, end + 1);
  assert.equal(tooLate.lastDay, undefined, 'settled one second after the campaign\'s end it is not');
  assert.ok(tooLate.said.some((m) => /lp credits wait: ended \(day 20898/.test(m)), `it is held for the campaign having ended: ${tooLate.said.join(' | ')}`);
  const atProgramEnd = await run(end - 6 * HOUR);
  assert.equal(atProgramEnd.lastDay, undefined, 'at the program\'s own end the last day would not be paid');
  assert.ok(atProgramEnd.said.some((m) => /lp credits wait: ended \(day 20898/.test(m)), `it is held for the campaign having ended: ${atProgramEnd.said.join(' | ')}`);
});
test('the terms check names every tacit-points pocket schedule that would pay before the program or nothing at all', async () => {
  const rows = await pocketRows({
    POINTS_MINE_SCHEDULE: '20751:daily=50,cap=0.01;20781:daily=400,cap=0.004', POINTS_TOKPOOL_SCHEDULE: '20754:daily=60,cap=0.006;20808:off', POINTS_TETHBTC_SCHEDULE: '20789:daily=50,cap=0.01;20815:off',
    POINTS_RE_KEYED: '20809:daily=400,cap=0.004',
  }, [20808, 20809, 20810], 20807);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.deepEqual(by.POINTS_MINE_SCHEDULE.at, { 20808: 'daily=400,cap=0.004', 20809: 'daily=400,cap=0.004', 20810: 'daily=400,cap=0.004' });
  assert.deepEqual(by.POINTS_TOKPOOL_SCHEDULE.at, { 20808: 'off', 20809: 'off', 20810: 'off' });
  assert.equal(by.POINTS_TETHBTC_SCHEDULE.at[20810], 'daily=50,cap=0.01');
  assert.equal(by.POINTS_MINE_SCHEDULE.firstPaidDay, 20807);
  assert.equal(by.POINTS_RE_KEYED.firstPaidDay, 20809);
});
test('every bonus campaign the indexer wires starts by that rule', () => {
  const idx = src('../src/points-indexer.js');
  for (const f of ['points-mine-service.js', 'points-lp-service.js', 'points-tokpool-service.js']) {
    assert.ok(/Math\.max\([^;]*cfg\.schedule\[0\]\.fromDay\)/.test(src(`../src/lib/${f}`)), `${f}: starts at the later of the day it first ran and its first schedule entry`);
  }
  // ceremony, tETH held on Bitcoin and tETH in the Bitcoin pool are createMine campaigns too
  assert.ok((idx.match(/createMine\(/g) || []).length >= 3);
});
