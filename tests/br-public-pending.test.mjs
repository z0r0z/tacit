// brPublicPending checks whether any bridge plan for a pub has a pending public or chain leg.
// A plan's public leg is pending when publicTo is set, publicDone is not set, and publicTries < 3.
// A plan's chain leg is pending when chain is set, chainDone is not set, and chainTries < 3.
// The function returns true if any plan has either leg pending.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const brPublicPendingLine = src.indexOf('const brPublicPending = ');
ok(brPublicPendingLine > 0, 'brPublicPending is found');

// Extract just the brPublicPending line
const bpLine = src.slice(brPublicPendingLine).split('\n')[0];
ok(bpLine.startsWith('const brPublicPending'), 'brPublicPending line starts correctly');

// The function: brPublicPending(pub) checks plans from brPlans(pub)
// brPlans(pub) returns store.get(BR_PLAN)?.[pub] || {}
// We inline the logic: for each plan, check public or chain leg pending
const store = { data: {}, get: (k) => store.data[k], set: (k, v) => { store.data[k] = v; } };
const BR_PLAN = 'tacit-lite-bridge-plan-v1';

// Build the function from the extracted line, providing brPlans as a dependency
const brPlans = (pub) => (pub ? store.get(BR_PLAN)?.[pub] || {} : {});
const fn = new Function('brPlans', bpLine + '\nreturn brPublicPending;')(brPlans);

// No plans → false
ok(fn('pub1') === false, 'no plans returns false');

// Plan with publicTo set, not done, 0 tries → true
store.data[BR_PLAN] = { pub1: { id1: { publicTo: 'abc', publicTries: 0 } } };
ok(fn('pub1') === true, 'public leg pending with 0 tries returns true');

// Plan with publicTo set, not done, 2 tries → true
store.data[BR_PLAN] = { pub1: { id1: { publicTo: 'abc', publicTries: 2 } } };
ok(fn('pub1') === true, 'public leg pending with 2 tries returns true');

// Plan with publicTo set, not done, 3 tries → false
store.data[BR_PLAN] = { pub1: { id1: { publicTo: 'abc', publicTries: 3 } } };
ok(fn('pub1') === false, 'public leg exhausted at 3 tries returns false');

// Plan with publicTo set, done → false
store.data[BR_PLAN] = { pub1: { id1: { publicTo: 'abc', publicDone: Date.now() } } };
ok(fn('pub1') === false, 'public leg done returns false');

// Plan with chain set, not done, 0 tries → true
store.data[BR_PLAN] = { pub1: { id1: { chain: 'btc', chainTries: 0 } } };
ok(fn('pub1') === true, 'chain leg pending with 0 tries returns true');

// Plan with chain set, not done, 2 tries → true
store.data[BR_PLAN] = { pub1: { id1: { chain: 'btc', chainTries: 2 } } };
ok(fn('pub1') === true, 'chain leg pending with 2 tries returns true');

// Plan with chain set, not done, 3 tries → false
store.data[BR_PLAN] = { pub1: { id1: { chain: 'btc', chainTries: 3 } } };
ok(fn('pub1') === false, 'chain leg exhausted at 3 tries returns false');

// Plan with chain set, done → false
store.data[BR_PLAN] = { pub1: { id1: { chain: 'btc', chainDone: Date.now() } } };
ok(fn('pub1') === false, 'chain leg done returns false');

// Plan with neither publicTo nor chain → false
store.data[BR_PLAN] = { pub1: { id1: { someOther: 'x' } } };
ok(fn('pub1') === false, 'plan with neither publicTo nor chain returns false');

// Multiple plans: one pending public, one done → true
store.data[BR_PLAN] = { pub1: { id1: { publicTo: 'abc', publicTries: 0 }, id2: { publicTo: 'def', publicDone: Date.now() } } };
ok(fn('pub1') === true, 'one pending public among multiple plans returns true');

// Multiple plans: one pending chain, one done → true
store.data[BR_PLAN] = { pub1: { id1: { chain: 'btc', chainTries: 1 }, id2: { chain: 'btc', chainDone: Date.now() } } };
ok(fn('pub1') === true, 'one pending chain among multiple plans returns true');

// Multiple plans: all exhausted → false
store.data[BR_PLAN] = { pub1: { id1: { publicTo: 'abc', publicTries: 3 }, id2: { chain: 'btc', chainTries: 3 } } };
ok(fn('pub1') === false, 'all plans exhausted returns false');

// pub with no plans in store → false
store.data[BR_PLAN] = { pub2: { id1: { publicTo: 'abc' } } };
ok(fn('pub1') === false, 'pub with no plans returns false');

// null pub → false
ok(fn(null) === false, 'null pub returns false');

// undefined pub → false
ok(fn(undefined) === false, 'undefined pub returns false');

// publicTries missing defaults to 0 → pending
store.data[BR_PLAN] = { pub1: { id1: { publicTo: 'abc' } } };
ok(fn('pub1') === true, 'missing publicTries defaults to 0, returns true');

// chainTries missing defaults to 0 → pending
store.data[BR_PLAN] = { pub1: { id1: { chain: 'btc' } } };
ok(fn('pub1') === true, 'missing chainTries defaults to 0, returns true');

// publicTo falsy, chain set and pending → true
store.data[BR_PLAN] = { pub1: { id1: { publicTo: null, chain: 'btc', chainTries: 0 } } };
ok(fn('pub1') === true, 'publicTo falsy but chain pending returns true');

// chain falsy, publicTo set and pending → true
store.data[BR_PLAN] = { pub1: { id1: { publicTo: 'abc', publicTries: 0, chain: null } } };
ok(fn('pub1') === true, 'chain falsy but public pending returns true');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
