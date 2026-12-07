// What a provider holds after N bridges, with and without class pricing.
//
// Pure arithmetic on expected counts, no chain, no network. Run:
//   node simulate-provider.mjs [bridges] [sizeTac] [capacityTac]
//
// Model. A provider starts with `capacity` TAC in pool notes it can lend and
// no Bitcoin TAC. Each bridge of `size` TAC: the provider lends the amount
// less its fee in pool TAC and takes the same amount in Bitcoin TAC. Clean
// Bitcoin TAC is bridged home and lent again, so it does not pile up. Stuck
// Bitcoin TAC stays on Bitcoin: the provider either holds it or exits it
// through the swap desk, which charges its published fee (30 bps + 1 TAC
// flat per conversion, `btcswap-desk/config.example.json`).
//
// Shares. The bounty brief counts 230 of 4,546 unspent TAC notes (5.06%)
// over the 255-transfer limit on 2026-11-22; pool exits were not counted in
// that number. The other classes have no published count, so they are
// assumptions, stated here and easy to change: shielded 2%, pool 1%,
// arrived 0.5%, other 0.5%. Total stuck 9.06% of bridges. A second run with
// only the counted long-history share (5.06%) is printed as the floor.
//
// Fees. Base fee 30 bps on every bridge, as in the example config. With the
// rule, a stuck bridge also pays the class fee, defaulting to the desk fee
// (30 bps + 1 TAC flat). Without the rule, a stuck bridge pays the base fee
// only, and a long-history bridge pays nothing extra at all: today it
// passes the screen as if clean.
//
// The desk is built, not running, so a second valuation prices held stuck
// TAC at a 5% order-book discount (an assumption) to show what the rule
// does and does not cover when the desk is not the exit.
import { priceLock, DESK_SCHEDULE } from './lineage-classes.mjs';

const TAC = 100000000n;
const BASE_BPS = 30n;
const DESK_FLAT_TAC = 1; // TAC, per desk conversion
const DESK_BPS = 30;

// Class shares per bridge. `long` is the brief's count; the rest are stated
// assumptions (see header).
const SHARES = { clean: 0.9094, long: 0.0506, shielded: 0.02, pool: 0.01, arrived: 0.005, other: 0.005 };
const STUCK = ['long', 'shielded', 'pool', 'arrived', 'other'];

const tac = (baseUnits) => Number(baseUnits) / 1e8;
const fmt = (n, dp = 2) => n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });

function run({ bridges, sizeTac, capacityTac, withRule, shares }) {
  const size = BigInt(sizeTac) * TAC;
  let btcStuck = 0; // TAC units of stuck Bitcoin TAC held
  let feesKept = 0; // TAC units kept as fees (the provider lends less than it takes)
  let stuckBridges = 0;
  const byClass = {};
  for (const cls of STUCK) {
    const count = Math.round(bridges * shares[cls]);
    if (!count) continue;
    byClass[cls] = count;
    stuckBridges += count;
    const verdicts = [{ state: cls === 'long' ? 'long' : 'unprovable', ...(cls === 'long' ? {} : { through: cls }) }];
    const priced = withRule
      ? priceLock(size, verdicts, DESK_SCHEDULE)
      : { fee: (size * BASE_BPS) / 10000n, cls };
    // Without the rule the provider still takes its base fee on every
    // bridge; with it, the class fee is added on stuck bridges. The
    // `priceLock` fee above is the class extra only, so add the base fee.
    const totalFee = withRule ? (size * BASE_BPS) / 10000n + (priced.fee ?? 0n) : (size * BASE_BPS) / 10000n;
    feesKept += tac(totalFee) * count;
    btcStuck += sizeTac * count;
  }
  const cleanCount = bridges - stuckBridges;
  const cleanFee = (size * BASE_BPS) / 10000n;
  feesKept += tac(cleanFee) * cleanCount;

  // Clean TAC comes home and is lent again, so the provider's live EVM
  // position is the capacity less what is out on stuck bridges only: the
  // clean bridges cycle. What is really gone is the stuck TAC's value.
  const evmOutOnStuck = Object.entries(byClass).reduce((s, [cls, n]) => {
    const verdicts = [{ state: cls === 'long' ? 'long' : 'unprovable', ...(cls === 'long' ? {} : { through: cls }) }];
    const priced = withRule ? priceLock(size, verdicts, DESK_SCHEDULE) : { fee: 0n };
    return s + tac(size - ((size * BASE_BPS) / 10000n + (withRule ? priced.fee ?? 0n : 0n))) * n;
  }, 0);
  // Exiting all stuck TAC through the desk, one conversion per stuck bridge.
  const deskExitCost = stuckBridges * (sizeTac * DESK_BPS / 10000 + DESK_FLAT_TAC);
  const deskValue = btcStuck - deskExitCost;
  // The same TAC sold on the order book at a 5% discount (assumption).
  const bookValue = btcStuck * 0.95;
  return {
    bridges, sizeTac, capacityTac, withRule, stuckBridges, byClass,
    evmOutOnStuck, btcStuck, feesKept, deskExitCost, deskValue, bookValue,
    netDesk: capacityTac - evmOutOnStuck + deskValue,
    netBook: capacityTac - evmOutOnStuck + bookValue,
  };
}

function print(r) {
  console.log(`\n${r.withRule ? 'WITH' : 'WITHOUT'} class pricing — ${r.bridges} bridges of ${r.sizeTac} TAC, capacity ${r.capacityTac} TAC`);
  console.log(`  stuck bridges: ${r.stuckBridges} (${Object.entries(r.byClass).map(([c, n]) => `${c} ${n}`).join(', ')})`);
  console.log(`  pool TAC out on stuck bridges: ${fmt(r.evmOutOnStuck)} TAC`);
  console.log(`  stuck Bitcoin TAC held: ${fmt(r.btcStuck)} TAC`);
  console.log(`  fees kept across all bridges: ${fmt(r.feesKept)} TAC`);
  console.log(`  exit through the desk costs: ${fmt(r.deskExitCost)} TAC -> stuck TAC worth ${fmt(r.deskValue)} TAC after exit`);
  console.log(`  same TAC on the order book at -5%: worth ${fmt(r.bookValue)} TAC`);
  console.log(`  provider net (capacity - out + stuck value), desk exit: ${fmt(r.netDesk)} TAC`);
  console.log(`  provider net (capacity - out + stuck value), book exit: ${fmt(r.netBook)} TAC`);
}

const bridges = Number(process.argv[2] || 100);
const sizeTac = Number(process.argv[3] || 100);
const capacityTac = Number(process.argv[4] || 10000);

const without = run({ bridges, sizeTac, capacityTac, withRule: false, shares: SHARES });
const withRule = run({ bridges, sizeTac, capacityTac, withRule: true, shares: SHARES });
print(without);
print(withRule);
console.log(`\nRule gains (desk exit): ${fmt(withRule.netDesk - without.netDesk)} TAC over ${bridges} bridges.`);
console.log(`Rule gains (book exit at -5%): ${fmt(withRule.netBook - without.netBook)} TAC over ${bridges} bridges.`);

// Floor: only the counted long-history share is stuck, the rest clean.
const floorShares = { clean: 1 - SHARES.long, long: SHARES.long, shielded: 0, pool: 0, arrived: 0, other: 0 };
const fWithout = run({ bridges, sizeTac, capacityTac, withRule: false, shares: floorShares });
const fWith = run({ bridges, sizeTac, capacityTac, withRule: true, shares: floorShares });
console.log(`\n--- floor case: only long-history TAC stuck (${(SHARES.long * 100).toFixed(2)}% of bridges) ---`);
print(fWithout);
print(fWith);
console.log(`\nRule gains, floor case (desk exit): ${fmt(fWith.netDesk - fWithout.netDesk)} TAC.`);
