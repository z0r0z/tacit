// The stuck TAC pricing and policy rule (dapp/fastbridge-lineage-policy.js, docs/STUCK-TAC-PRICING.md): the classes a
// note's lineage verdict puts it in, the fee each class must pay to cover its expected haircut, the refusals (a price
// under the fee, a kind nobody could classify, a kind over the provider's own limit, a resale under its floor, a policy
// that names no price), and the compatibility the brief asks for — a quote with no new fields is judged as it always
// was, and a provider with no policy keeps the old screen's answers. Offline, no network.
//   node tests/fastbridge-lineage-policy.test.mjs        (Node 22)
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  HISTORY_LIMIT, WARN_HOPS, DEFAULT_LINEAGE_POLICY, classifyVerdict, classifyNote, worstClass,
  policyFrom, requiredFee, expectedHaircut, slopeBpsFor, decide, makeLineagePolicyScreen,
} from '../dapp/fastbridge-lineage-policy.js';

let ran = 0, passed = 0;
async function test(name, fn) { ran++; try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; } }
const TAC = 10n ** 8n, A = 1000n * TAC; // a lock of 1,000 TAC
const P = DEFAULT_LINEAGE_POLICY;

await test('classification: every verdict the lineage walk gives lands in its class', () => {
  assert.equal(classifyVerdict({ state: 'tracked' }).cls, 'clean');
  assert.equal(classifyVerdict({ state: 'traced', hops: 12 }).cls, 'clean');
  assert.equal(classifyVerdict({ state: 'traced', hops: WARN_HOPS }).cls, 'long-warn');
  assert.equal(classifyVerdict({ state: 'long' }).cls, 'long-stuck');
  assert.equal(classifyVerdict({ state: 'unprovable', through: 'shielded' }).cls, 'pool-exit');
  assert.equal(classifyVerdict({ state: 'unprovable', through: 'pool' }).cls, 'unknown', 'unprovable but not a pool exit: no class prices it');
  assert.equal(classifyVerdict({ state: 'unprovable', through: 'arrived' }).cls, 'unknown');
  assert.equal(classifyVerdict({ state: 'unread' }).cls, 'unknown');
  assert.equal(classifyVerdict(null).cls, 'unknown');
  assert.equal(classifyVerdict({ state: 'something-new' }).cls, 'unknown', 'a verdict from a newer walk is not guessed at');
});

await test('classification: the boundary at 255/256 transfers, from verdicts and from raw facts alike', () => {
  assert.equal(HISTORY_LIMIT, 256);
  assert.equal(classifyVerdict({ state: 'traced', hops: 255 }).cls, 'long-warn', '255 still goes home, in the warn band');
  assert.equal(classifyVerdict({ state: 'traced', hops: 256 }).cls, 'long-stuck', '256 is over what the burn proof walks');
  assert.equal(classifyVerdict({ state: 'long', hops: 300 }).cls, 'long-stuck');
  assert.equal(classifyNote({ transfers: 255 }).cls, 'long-warn');
  assert.equal(classifyNote({ transfers: 256 }).cls, 'long-stuck');
  assert.equal(classifyNote({ hops: 3 }).cls, 'clean');
  assert.equal(classifyVerdict({ state: 'traced', hops: 256 }).stuck, true);
  assert.equal(classifyVerdict({ state: 'traced', hops: 255 }).stuck, false);
});

await test('classification: a pool exit is found by its opcode, its through, or its flag — whatever the hop count', () => {
  assert.equal(classifyVerdict({ opcode: '0x6d' }).cls, 'pool-exit');
  assert.equal(classifyVerdict({ op: '6d' }).cls, 'pool-exit');
  assert.equal(classifyVerdict({ state: 'unprovable', through: 'shielded', hops: 4 }).cls, 'pool-exit', 'a short history does not wash out a pool exit');
  assert.equal(classifyVerdict({ poolExit: true, hops: 4 }).cls, 'pool-exit');
  assert.equal(classifyVerdict({ opcode: '0x70' }).cls, 'unknown', 'another opcode is not called a pool exit');
});

await test('a lock is its worst note', () => {
  const cls = (vs) => worstClass(vs.map((v) => classifyVerdict(v)));
  assert.equal(cls([{ state: 'tracked' }, { state: 'traced', hops: 9 }]), 'clean');
  assert.equal(cls([{ state: 'tracked' }, { state: 'traced', hops: 250 }]), 'long-warn');
  assert.equal(cls([{ state: 'traced', hops: 250 }, { state: 'long' }]), 'long-stuck');
  assert.equal(cls([{ state: 'long' }, { state: 'unprovable', through: 'shielded' }]), 'pool-exit');
  assert.equal(cls([{ state: 'long' }, { state: 'unread' }]), 'unknown', 'one note nobody read prices the whole lock as unknown');
});

await test('the price: each class fee covers its expected haircut, and the fee is the haircut plus the stated margin', () => {
  for (const cls of ['clean', 'long-warn', 'long-stuck', 'pool-exit']) {
    const e = P.classes[cls];
    assert.ok(e.feeBps >= e.haircutBps, cls);
    assert.ok(requiredFee(A, cls, P) >= expectedHaircut(A, cls, P), cls);
  }
  assert.equal(requiredFee(A, 'long-stuck', P), 200n * TAC, '20% of 1,000');
  assert.equal(expectedHaircut(A, 'long-stuck', P), 150n * TAC, '15% of 1,000');
  assert.equal(requiredFee(A, 'pool-exit', P), 300n * TAC);
  assert.equal(requiredFee(A, 'clean', P), 0n);
  assert.equal(requiredFee(A, 'unknown', P), null, 'no price for a note nobody could classify');
  assert.equal(requiredFee(1n, 'long-warn', P), 1n, 'rounded up: a 1-unit lock never rounds under its fee');
  // determinism: the same inputs give the same answer, twice
  const d = { verdicts: [{ state: 'long' }], amount: A, lineageFee: 200n * TAC, policy: P };
  assert.deepEqual(decide(d), decide(d));
});

await test('decide: a stuck note is taken only at a fee that covers its class', () => {
  const at = (cls, fee) => decide({ verdicts: [cls === 'pool-exit' ? { state: 'unprovable', through: 'shielded' } : { state: 'long' }], amount: A, lineageFee: fee, policy: P });
  assert.equal(at('long-stuck', 200n * TAC).ok, true, 'at the class fee');
  assert.equal(at('long-stuck', 200n * TAC - 1n).ok, false, 'one unit under it');
  assert.match(at('long-stuck', 150n * TAC).why, /covers the expected/, 'the haircut alone is not the fee: the margin is part of the price');
  assert.equal(at('pool-exit', 300n * TAC).ok, true);
  assert.equal(at('pool-exit', 200n * TAC).ok, false, 'a pool exit is not taken at the long-history price');
  const clean = decide({ verdicts: [{ state: 'tracked' }], amount: A, lineageFee: null, policy: P });
  assert.equal(clean.ok, true, 'a clean lock needs no lineage price at all');
  const warn = decide({ verdicts: [{ state: 'traced', hops: 250 }], amount: A, lineageFee: 10n * TAC, policy: P });
  assert.equal(warn.ok, true, 'the warn band at its 1% fee');
  assert.equal(decide({ verdicts: [{ state: 'traced', hops: 250 }], amount: A, lineageFee: 0n, policy: P }).ok, false, 'and not at the clean price: that is the gap this rule closes');
});

await test('decide: the refusals — unknown, unread, unpriced, over the limit, under the floor', () => {
  const long = [{ state: 'long' }];
  assert.equal(decide({ verdicts: [{ state: 'unread' }], amount: A, lineageFee: 999n * TAC, policy: P }).retry, true, 'unread asks again');
  assert.equal(decide({ verdicts: [], amount: A, lineageFee: 0n, policy: P }).retry, true, 'no verdicts at all asks again');
  assert.equal(decide({ verdicts: [{ state: 'unprovable', through: 'pool' }], amount: A, lineageFee: 999n * TAC, policy: P }).ok, false, 'no fee buys a kind with no class');
  assert.equal(decide({ verdicts: long, amount: A, lineageFee: null, policy: P }).ok, false, 'a price that cannot be read cannot be checked');
  assert.equal(decide({ verdicts: long, amount: A, lineageFee: 200n * TAC, policy: null }).ok, false, 'no policy: clean only');
  assert.equal(decide({ verdicts: [{ state: 'tracked' }], amount: A, lineageFee: null, policy: null }).ok, true, 'and clean still goes through with no policy');
  const noPool = policyFrom({ classes: { 'long-stuck': { feeBps: 2000, haircutBps: 1500, maxShareBps: 1000 } } });
  assert.equal(decide({ verdicts: [{ state: 'unprovable', through: 'shielded' }], amount: A, lineageFee: 900n * TAC, policy: noPool }).ok, false, 'a config that names no pool-exit price does not take pool exits');
  // the share cap: a book of 9,000 TAC that already holds 900 of long-stuck may not take 1,000 more (10% cap)
  const held = { total: 9000n * TAC, byClass: { 'long-stuck': 900n * TAC } };
  const over = decide({ verdicts: long, amount: A, lineageFee: 200n * TAC, policy: P, held });
  assert.equal(over.ok, false); assert.match(over.why, /more of this provider's book/);
  const within = decide({ verdicts: long, amount: 100n * TAC, lineageFee: 20n * TAC, policy: P, held: { total: 9000n * TAC, byClass: { 'long-stuck': 0n } } });
  assert.equal(within.ok, true, 'under the cap it goes through');
  // the resale floor: what this kind fetches now is under the floor in the policy
  assert.equal(decide({ verdicts: long, amount: A, lineageFee: 200n * TAC, policy: P, resaleBps: 6500 }).ok, false, 'under the 70% floor');
  assert.equal(decide({ verdicts: long, amount: A, lineageFee: 200n * TAC, policy: P, resaleBps: 7000 }).ok, true, 'at the floor');
});

await test('policyFrom: a provider config is checked, an enabling one must price over its haircut, unknown fields are ignored', () => {
  assert.equal(policyFrom(null), null);
  assert.equal(policyFrom('yes'), null);
  const p = policyFrom({ classes: { 'pool-exit': { feeBps: 3000, haircutBps: 2500, maxShareBps: 500 } }, futureField: 1 });
  assert.equal(p.classes['pool-exit'].feeBps, 3000);
  assert.equal(p.classes['long-stuck'], null, 'a class the config does not name is not taken');
  assert.equal(p.classes.clean.feeBps, 0, 'clean needs no naming');
  const cheap = policyFrom({ classes: { 'long-stuck': { feeBps: 1000, haircutBps: 1500, maxShareBps: 1000 } } });
  assert.equal(cheap.classes['long-stuck'], null, 'a fee under its own haircut enables nothing');
  const dflt = policyFrom(JSON.parse(JSON.stringify({ warnHops: P.warnHops, historyLimit: P.historyLimit, classes: P.classes, resaleFloorBps: P.resaleFloorBps })));
  assert.equal(requiredFee(A, 'pool-exit', dflt), 300n * TAC, 'the defaults, read back from a config, price as the defaults do');
});

await test('the screen: as policy.screen it takes priced stuck locks, refuses the rest, and an old caller is none the worse', async () => {
  const n = (c) => ({ txid: c.repeat(64), vout: 0 });
  const vet = (table) => async (ns) => new Map(ns.map((x) => [`${x.txid}:${x.vout}`, table[x.txid[0]]]).filter(([, v]) => v));
  const quote = { btcValue: String(A), evmAmount: String(A - 200n * TAC) }; // a quote that keeps 20%: the long-stuck fee, over a zero base fee here
  const priceOf = (_inputs, { quote: q } = {}) => (q ? { amount: BigInt(q.btcValue), lineageFee: BigInt(q.btcValue) - BigInt(q.evmAmount) } : null);
  const screen = makeLineagePolicyScreen({ vet: vet({ 1: { state: 'tracked' }, 2: { state: 'long' }, 3: { state: 'unprovable', through: 'shielded' } }), policy: P, priceOf });
  assert.equal(await screen([n('1')], { lineage: false }), null, 'clean, as before');
  assert.equal(await screen([n('1'), n('2')], { lineage: true, quote }), null, 'a long-history lock priced for its class');
  assert.match((await screen([n('1'), n('2')], { lineage: false, quote })).why, /priced under the long-stuck fee/, 'the same lock on a quote that was not priced for lineage');
  assert.match((await screen([n('1'), n('3')], { lineage: true, quote })).why, /priced under the pool-exit fee/, '20% does not buy a pool exit');
  // backward compatibility: a caller that passes no quote (a locker from before this rule) — clean locks pass, stuck ones are refused, none crash
  assert.equal(await screen([n('1')], {}), null);
  assert.ok(await screen([n('1'), n('2')], {}), 'an unpriced stuck lock is refused, not let through on a guess');
  const unread = await screen([n('1'), n('9')], { lineage: true, quote });
  assert.equal(unread.retry, true, 'a note with no verdict asks again, as the old screen did');
});

await test('the utilization slope: the fee rises as the class fills toward its cap, and only then', () => {
  const long = [{ state: 'long' }];
  const sloped = policyFrom({ classes: { 'long-stuck': { feeBps: 2000, haircutBps: 1500, maxShareBps: 1000, utilizationSlopeBps: 200 } } });
  assert.equal(sloped.classes['long-stuck'].utilizationSlopeBps, 200);
  // at the cap: held 9,000 with none of it long-stuck, a 1,000 lock fills the class's 10% share exactly — the whole slope
  const atCap = { total: 9000n * TAC, byClass: { 'long-stuck': 0n } };
  assert.equal(slopeBpsFor({ cls: 'long-stuck', policy: sloped, held: atCap, amount: A }), 200);
  assert.equal(decide({ verdicts: long, amount: A, lineageFee: 200n * TAC, policy: sloped, held: atCap }).ok, false, 'the base fee no longer buys it at the cap');
  const full = decide({ verdicts: long, amount: A, lineageFee: 220n * TAC, policy: sloped, held: atCap });
  assert.equal(full.ok, true); assert.equal(full.requiredFee, 220n * TAC); assert.equal(full.slopeBps, 200);
  // half full: held 19,000, the same lock leaves the class at half its 10% share — half the slope, a 21% fee
  const half = { total: 19000n * TAC, byClass: { 'long-stuck': 0n } };
  assert.equal(slopeBpsFor({ cls: 'long-stuck', policy: sloped, held: half, amount: A }), 100);
  assert.equal(decide({ verdicts: long, amount: A, lineageFee: 210n * TAC, policy: sloped, held: half }).requiredFee, 210n * TAC);
  assert.equal(decide({ verdicts: long, amount: A, lineageFee: 209n * TAC, policy: sloped, held: half }).ok, false);
  // the surcharge never lowers the price: with a slope the fee is never under the base fee, nor under the haircut
  assert.ok(full.requiredFee >= requiredFee(A, 'long-stuck', sloped) && full.requiredFee >= expectedHaircut(A, 'long-stuck', sloped));
  // no slope named, a slope of zero, and no word of what is held: the price is the class fee alone, as before
  assert.equal(policyFrom({ classes: { 'long-stuck': { feeBps: 2000, haircutBps: 1500, maxShareBps: 1000 } } }).classes['long-stuck'].utilizationSlopeBps, 0, 'absent: no slope');
  assert.equal(decide({ verdicts: long, amount: A, lineageFee: 200n * TAC, policy: P, held: atCap }).requiredFee, 200n * TAC, 'the defaults name no slope');
  assert.equal(decide({ verdicts: long, amount: A, lineageFee: 220n * TAC, policy: sloped }).slopeBps, 0, 'held not said: no utilization is charged on a guess');
  assert.equal(slopeBpsFor({ cls: 'unknown', policy: sloped, held: atCap, amount: A }), null, 'no price, no slope');
  // a slope that does not read disables the class, like any other bad field: it is not taken at any price
  for (const bad of [-1, 1.5, '200', 10001]) {
    const p = policyFrom({ classes: { 'long-stuck': { feeBps: 2000, haircutBps: 1500, maxShareBps: 1000, utilizationSlopeBps: bad } } });
    assert.equal(p.classes['long-stuck'], null, `slope ${JSON.stringify(bad)}`);
    assert.equal(decide({ verdicts: long, amount: A, lineageFee: 900n * TAC, policy: p, held: atCap }).ok, false);
  }
});

await test('compatibility in the wiring: the locker passes its quote to the screen, and the page provider takes a policy only from settings that name one', () => {
  const el = readFileSync(new URL('../dapp/fastbridge-el.js', import.meta.url), 'utf8');
  assert.match(el, /policy\.screen\(tx\.vin\.slice\(1\)\.map\(\(i\) => \(\{ txid: i\.txid, vout: i\.vout \}\)\), \{ lineage: quote\.lineage === true, quote, tx, vout: offer\.btc\.vout \}\)/, 'the quote is one more optional field: a screen written before it reads the call as it always did');
  const wire = readFileSync(new URL('../dapp/fast/wire.js', import.meta.url), 'utf8');
  assert.match(wire, /s\.lineagePolicy \? policyFrom\(s\.lineagePolicy\) : null/, 'no policy in the settings: the screen the provider has today');
  assert.match(wire, /makeLineagePolicyScreen\(\{/);
  // the share caps and the slope are fed, not left to the library: the screen is given what the provider already holds,
  // read from its own Bitcoin notes and its pool balance
  assert.match(wire, /held: opts\.held \?\? \(await heldOf\(\)\)/, 'the page provider supplies held to the policy screen');
  assert.match(wire, /notesOf\(t, asset\.btcAsset\)/, 'held is read from the provider\'s own notes');
  assert.match(wire, /evm\.available\(\)/, 'and its pool balance counts in the book');
});

await test('hardening: malformed inputs refuse or read as no price, never throw and never pass as clean', () => {
  const long = [{ state: 'long' }];
  // a holdings read that does not parse, or reads negative, refuses the stuck lock with a retry — it does not crash
  // the screen, and it does not judge the share caps on numbers nobody can trust
  for (const held of [{ total: 'x', byClass: {} }, { total: -1n, byClass: {} }, { total: 9000n * TAC, byClass: { 'long-stuck': -1n } }, { total: 100n * TAC, byClass: { 'long-stuck': 200n * TAC } }]) {
    const d = decide({ verdicts: long, amount: A, lineageFee: 200n * TAC, policy: P, held });
    assert.equal(d.ok, false); assert.equal(d.retry, true);
  }
  assert.equal(slopeBpsFor({ cls: 'long-stuck', policy: { classes: { 'long-stuck': { feeBps: 2000, haircutBps: 1500, maxShareBps: 0, utilizationSlopeBps: 200 } } }, held: { total: 0n, byClass: {} }, amount: 0n }), 0, 'no division by a zero cap or an empty book');
  assert.equal(classifyVerdict({ state: 'tracked', hops: 300 }).cls, 'long-stuck', 'a tracked verdict carrying an over-limit hop count is priced by its hops');
  assert.equal(classifyVerdict({ state: 'tracked', hops: 250 }).cls, 'long-warn');
  assert.equal(worstClass([]), 'unknown', 'no notes is not a clean lock');
  assert.equal(requiredFee(-1000n, 'long-stuck', P), null);
  assert.equal(requiredFee(0n, 'long-stuck', P), null);
  assert.equal(expectedHaircut('x', 'long-stuck', P), null);
  const cleanFee = policyFrom({ classes: { clean: { feeBps: 500, haircutBps: 100, maxShareBps: 10000 } } });
  assert.equal(cleanFee.classes.clean.feeBps, 0, 'clean is never priced by this rule: a named clean fee reads as the default, not half-applied');
  assert.equal(decide({ verdicts: long, amount: A, lineageFee: 200n * TAC, policy: P, resaleBps: 20000 }).ok, false, 'a resale reading over face is not a reading');
});

console.log(`\n${passed}/${ran} lineage policy checks passed`);
process.exit(process.exitCode || 0);
