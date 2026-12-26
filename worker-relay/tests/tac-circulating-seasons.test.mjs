// TAC's circulating supply (GET /supply, lib/tac-circulating.js) with two points services, each with its own PointsDistributor. Each service subtracts its own
// distributor (POINTS_DISTRIBUTOR_ADDR) and reads the rest from POINTS_SUPPLY_EXCLUDED, so the first service's list names the second distributor and the second
// service's names the first. This runs the real config for each service's settings (ADDR is what the indexer reads), the indexer's own wiring text, the real
// uncirculatedWallets, parseExcluded and makeCirculating, with a stand-in chain holding a balance in each distributor.
//   node worker-relay/tests/tac-circulating-seasons.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getAddress } from 'viem';
import { makeCirculating, uncirculatedWallets, parseExcluded, OPS_MULTISIG, TAC_AIRDROP } from '../src/lib/tac-circulating.js';
import { TAC_ETCH_SUPPLY } from '../src/lib/tac-supply.js';

const TAC = 10n ** 18n;
const TOKEN = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
const S1 = '0x000000C918e44A3a443937fA7594eA4f7C95D6b9';        // the first service's distributor
const S2 = '0x6B310f010041d0865DC9b1bAbF83F8Cf6bA6eAe0';        // the second's
const TEAM = '0x1111111111111111111111111111111111111111';
const lc = (a) => a.toLowerCase();
let n = 0;
const ok = (msg) => { n++; console.log(`ok - ${msg}`); };
const src = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

// What each wallet holds, in wei. (The distributors' amounts are the ones to follow through: the others are the same for both services.)
const held = {
  [lc(OPS_MULTISIG)]: 1_132_079n * TAC + 98n * TAC / 100n,
  [lc(TAC_AIRDROP)]: 334_374n * TAC + 9n * TAC / 10n,
  [lc(S1)]: 28_254n * TAC + 2n * TAC / 10n,
  [lc(S2)]: 32_746n * TAC + 7n * TAC / 10n,
  [lc(TEAM)]: 100_000n * TAC,
};
const chain = (balances = held) => ({ readContract: async ({ address, functionName, args }) => { assert.equal(lc(address), lc(TOKEN)); assert.equal(functionName, 'balanceOf'); return balances[lc(args[0])] ?? 0n; } });
const sum = (...ws) => ws.reduce((s, w) => s + held[lc(w)], 0n);
const tokens = (wei) => Number(wei / 10n ** 10n) / 1e8;

// The two services' settings, as the dashboard would have them: POINTS_DISTRIBUTOR_ADDR is each one's own, POINTS_SUPPLY_EXCLUDED the shared list plus the other's.
const SETTINGS = {
  s1: { POINTS_DISTRIBUTOR_ADDR: S1, POINTS_SUPPLY_EXCLUDED: `${TEAM},${S2}` },
  s2: { POINTS_DISTRIBUTOR_ADDR: S2, POINTS_SUPPLY_EXCLUDED: `${TEAM},${S1}` },
};
// The real config, evaluated once for each service's environment (a query on the module's address makes a separate copy of it).
process.env.RPC_URL ??= 'http://127.0.0.1:8545';          // the config insists on a node; nothing here connects to it
const configFor = async (name, settings) => {
  const saved = { ...process.env };
  Object.assign(process.env, settings);
  try { return (await import(`../src/lib/config.js?service=${name}`)).ADDR; } finally { for (const k of Object.keys(settings)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
};
// The indexer's own wiring of those two settings into the wallet list.
const wiring = /const excludedExtra = parseExcluded\(ADDR\.pointsSupplyExcluded\);[\s\S]*?uncirculatedWallets\(\{ distributor: ADDR\.pointsDistributor, extra: excludedExtra\.ok \}\)/.exec(src('../src/points-indexer.js'));
assert.ok(wiring, 'the indexer builds its wallet list from ADDR.pointsSupplyExcluded and ADDR.pointsDistributor');
ok('the indexer builds its wallet list from the two settings, through parseExcluded and uncirculatedWallets');
const walletsFrom = (ADDR) => uncirculatedWallets({ distributor: ADDR.pointsDistributor, extra: parseExcluded(ADDR.pointsSupplyExcluded).ok });
const supplyFor = async (ADDR, balances) => (await makeCirculating({ client: chain(balances), token: TOKEN, wallets: walletsFrom(ADDR), nowMs: () => 0 })()).body;

// Each service, with the settings above, subtracts both distributors, once each, and the two publish the same figure.
{
  const a1 = await configFor('s1', SETTINGS.s1), a2 = await configFor('s2', SETTINGS.s2);
  assert.equal(getAddress(a1.pointsDistributor), S1); assert.equal(getAddress(a2.pointsDistributor), S2);
  const expected = TAC_ETCH_SUPPLY - sum(OPS_MULTISIG, TAC_AIRDROP, S1, S2, TEAM);
  const [b1, b2] = [await supplyFor(a1), await supplyFor(a2)];
  for (const [name, b] of [['first', b1], ['second', b2]]) {
    assert.equal(b.circulating_supply, tokens(expected), `the ${name} service's circulating supply is the total less the ops multisig, the airdrop, both distributors and the team wallet`);
    const listed = b.excluded.map((e) => lc(e.address));
    assert.equal(new Set(listed).size, listed.length, `the ${name} service lists no wallet twice`);
    for (const w of [OPS_MULTISIG, TAC_AIRDROP, S1, S2, TEAM]) assert.ok(listed.includes(lc(w)), `the ${name} service lists ${w}`);
    assert.equal(b.excluded.find((e) => lc(e.address) === lc(S1)).balance, tokens(held[lc(S1)]), `and reads the first distributor's own balance (${name})`);
    assert.equal(b.excluded.find((e) => lc(e.address) === lc(S2)).balance, tokens(held[lc(S2)]), `and the second's (${name})`);
  }
  assert.equal(b1.circulating_supply, b2.circulating_supply, 'the two services publish the same circulating supply');
  assert.deepEqual(b1.excluded.map((e) => lc(e.address)).sort(), b2.excluded.map((e) => lc(e.address)).sort(), 'from the same set of wallets');
  assert.equal(b1.excluded.find((e) => e.address === S1).label, 'points distributor, unclaimed rewards', 'a service labels its own distributor as it always has');
  assert.equal(b1.excluded.find((e) => e.address === S2).label, 'project wallet', 'and the other season\'s as a listed wallet');
  ok('with each service\'s settings both distributors are subtracted, once each, and the two services publish one figure');
}

// What the other season's balance does to the figure follows the balance: a claim lowers it, and the supply rises by what leaves it.
{
  const a1 = await configFor('s1', SETTINGS.s1), a2 = await configFor('s2', SETTINGS.s2);
  const claimed = 1_000n * TAC;
  const after = { ...held, [lc(S2)]: held[lc(S2)] - claimed };
  const [b1, b2, before] = [await supplyFor(a1, after), await supplyFor(a2, after), await supplyFor(a1)];
  assert.equal(b1.circulating_supply, b2.circulating_supply);
  assert.equal(Math.round((b1.circulating_supply - before.circulating_supply) * 1e8), Math.round(tokens(claimed) * 1e8), 'TAC claimed out of the second distributor becomes circulating, in both services\' figure');
  ok('TAC claimed out of either distributor is circulating from then on, in both services\' figures');
}

// The mistake the settings guard against: a list that leaves the other season's distributor out counts its unclaimed TAC as circulating.
{
  const alone = await configFor('s1-alone', { POINTS_DISTRIBUTOR_ADDR: S1, POINTS_SUPPLY_EXCLUDED: TEAM });
  const full = await configFor('s1-full', SETTINGS.s1);
  const [short, right] = [await supplyFor(alone), await supplyFor(full)];
  assert.equal(Math.round((short.circulating_supply - right.circulating_supply) * 1e8), Math.round(tokens(held[lc(S2)]) * 1e8), 'without the second distributor in the list the figure is too high by exactly its balance');
  assert.ok(!short.excluded.some((e) => lc(e.address) === lc(S2)), 'and the second distributor is not listed');
  ok('a first-service list without the second distributor overstates the supply by its balance (the setting is needed)');
}

// A distributor named in its own service's list as well is not subtracted twice, in any spelling.
{
  for (const spelling of [S1, lc(S1), S1.toUpperCase().replace('0X', '0x')]) {
    const a = await configFor(`dup-${spelling.length}-${spelling.slice(-4)}`, { POINTS_DISTRIBUTOR_ADDR: S1, POINTS_SUPPLY_EXCLUDED: `${TEAM},${S2},${spelling}` });
    const b = await supplyFor(a);
    assert.equal(b.circulating_supply, tokens(TAC_ETCH_SUPPLY - sum(OPS_MULTISIG, TAC_AIRDROP, S1, S2, TEAM)), `a service that lists its own distributor too (${spelling.slice(0, 10)}…) subtracts it once`);
    assert.equal(b.excluded.filter((e) => lc(e.address) === lc(S1)).length, 1);
  }
  const p = parseExcluded(` ${lc(S2)} , ${S1},nope`);
  assert.deepEqual(p, { ok: [S2, S1], bad: ['nope'] }, 'parseExcluded checksums what it reads and names a bad entry');
  ok('a distributor listed in its own service\'s list too is subtracted once, whatever its spelling');
}

// The blueprint: the second service runs with the second distributor, and both services keep the list in the dashboard where a blueprint sync cannot clear it.
{
  const services = src('../render.yaml').split('\n  - type: ').slice(1);
  const block = (name) => { const hit = services.filter((b) => b.includes(`\n    name: ${name}\n`)); assert.equal(hit.length, 1, `${name} is in the blueprint once`); return hit[0]; };
  const s1 = block('tacit-points'), s2 = block('tacit-points-s2');
  const distributor = (b) => /key: POINTS_DISTRIBUTOR_ADDR\n\s+value: "(0x[0-9a-fA-F]{40})"/.exec(b)?.[1];
  assert.equal(distributor(s1), S1, 'the first service runs with the first distributor');
  assert.equal(distributor(s2), S2, 'the second service runs with the second distributor');
  assert.ok(!s2.includes(`value: "${S1}"`) && !s1.includes(`value: "${S2}"`), 'and neither is given the other\'s');
  for (const [name, b] of [['first', s1], ['second', s2]]) assert.ok(/key: POINTS_SUPPLY_EXCLUDED\n\s+sync: false/.test(b), `the ${name} service's extra wallets are dashboard only`);
  assert.ok(src('../../worker/src/governance-oversight.js').includes(`pointsDistributorS2: '${S2}'`), 'and the governance view reads the same second distributor');
  ok('the blueprint gives each service its own distributor, with the extra wallets set in the dashboard');
}

console.log(`\n${n} tac-circulating-seasons checks passed`);
