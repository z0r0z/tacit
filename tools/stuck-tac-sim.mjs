// What a fast bridge provider holds after N bridges, with and without the stuck TAC pricing and policy rule
// (dapp/fastbridge-lineage-policy.js) — the numbers the stuck TAC bounty asks for (docs/STUCK-TAC-BOUNTY.md, section 4).
//   node tools/stuck-tac-sim.mjs        (any recent Node; no dependencies, no network)
//
// The model is deliberately small, and every number in it is an assumption stated here, not a measurement:
//   - The provider starts with 10,000 TAC of lendable inventory on Ethereum and bridges 100 TAC at a time, at par.
//   - 5% of the TAC it takes on Bitcoin is stuck: the brief's count of 2026-11-22, 230 of 4,546 unspent notes (5.06%)
//     over the history limit, pool exits not counted. The split used here — 4% long history over the limit, 1% pool
//     exits — is an assumption; pool exits were not in the count, so 1% is a placeholder, and the table is a lower
//     bound on the drain if pool exits are rarer than that and an understatement if they are commoner.
//   - A clean note goes home over the regular bridge and is lent again. A stuck note does not, until it is sold on
//     Bitcoin (the brief, section 1: stuck TAC "can be held, listed on the Bitcoin order book, or swapped").
//   - Without the rule the provider takes any TAC at its ordinary fee (30 bps, the example config's feeBps), keeps the
//     stuck notes, and does not sell them: nothing in its pricing assumed it would have to. Its fees are spent on its
//     costs and are not counted as inventory either way, so the comparison is about inventory, not profit.
//   - With the rule the provider takes a stuck note only at its class fee (long-stuck 2000 bps, pool-exit 3000 bps,
//     over expected haircuts of 1500 and 2500 bps), sells it on Bitcoin at the haircut (85% / 75% of face), and brings
//     the proceeds home as the brief's option B describes. The incoming shares (4% / 1%) are inside the rule's share
//     caps (10% / 5% of the book), so no bridge is refused in this run; a busier stuck market would refuse at the caps
//     instead of draining, which the tests cover (tests/fastbridge-lineage-policy.test.mjs).
// Fees and haircuts are taken from the rule itself, so the table cannot drift from the code it describes.
import { DEFAULT_LINEAGE_POLICY as P } from '../dapp/fastbridge-lineage-policy.js';

const START = 10000, SIZE = 100;                       // TAC
const SHARE = { 'long-stuck': 0.04, 'pool-exit': 0.01 };
const stuckPerBridge = SIZE * (SHARE['long-stuck'] + SHARE['pool-exit']);

function run(n, withRule) {
  let lendable = START, stuckFace = 0, stuckValue = 0, fees = 0, haircuts = 0;
  for (let i = 0; i < n; i++) {
    if (!withRule) {
      // the stuck share of this bridge never comes back to be lent again
      lendable -= stuckPerBridge;
      stuckFace += stuckPerBridge;
      stuckValue += SIZE * (SHARE['long-stuck'] * (1 - P.classes['long-stuck'].haircutBps / 10000)
        + SHARE['pool-exit'] * (1 - P.classes['pool-exit'].haircutBps / 10000));
      continue;
    }
    for (const cls of Object.keys(SHARE)) {
      const a = SIZE * SHARE[cls], e = P.classes[cls];
      const fee = (a * e.feeBps) / 10000, loss = (a * e.haircutBps) / 10000;
      fees += fee; haircuts += loss;
      lendable += fee - loss;                            // sold at the haircut and brought home: the fee over it is kept
    }
  }
  return { lendable, stuckFace, stuckValue, fees, haircuts };
}

const fmt = (x) => x.toLocaleString('en-US', { maximumFractionDigits: 2 });
console.log('Stuck TAC: a provider of 10,000 TAC bridging 100 TAC at a time, 5% of what it takes stuck (4% long history, 1% pool exits)');
console.log('Assumptions and sources: tools/stuck-tac-sim.mjs. Fees/haircuts: dapp/fastbridge-lineage-policy.js defaults.\n');
console.log('bridges | without the rule: lendable | stuck held (face) | stuck worth | with the rule: lendable | fees kept on stuck | haircuts borne | stuck held');
for (const n of [100, 1000, 2000]) {
  const no = run(n, false), yes = run(n, true);
  console.log(`${String(n).padStart(7)} | ${fmt(no.lendable).padStart(22)} | ${fmt(no.stuckFace).padStart(17)} | ${fmt(no.stuckValue).padStart(11)} | ${fmt(yes.lendable).padStart(20)} | ${fmt(yes.fees).padStart(18)} | ${fmt(yes.haircuts).padStart(14)} | ${fmt(yes.stuckFace)}`);
}
console.log(`\nWithout the rule the lendable inventory reaches zero after ${Math.floor(START / stuckPerBridge)} bridges; with the rule it does not drain.`);
