// All amounts are hundredths of TAC. A clean note comes home immediately in
// this model. A stuck note only returns value when its buyback finishes minting.
const start = 1_000_000, face = 10_000, fee = 30;
const stuckAt = new Set([6, 18, 30, 42, 54, 66, 78, 90]);
const saleSats = 18_000, tradeCostSats = 400, trackedSatsPerTac = 200;
const mintCost = 100;
const buybackMinted = Math.floor((saleSats - tradeCostSats) * 100 / trackedSatsPerTac) - mintCost;

function run(count, mintLimit) {
  let lendable = start, stuck = 0, minted = 0;
  for (let n = 1; n <= count; n++) {
    if (lendable < face - fee) throw new Error('provider is out of lendable TAC');
    lendable -= face - fee;
    if (!stuckAt.has(n)) lendable += face;
    else if (minted < mintLimit) { lendable += buybackMinted; minted++; }
    else stuck += face;
  }
  return { lendable: (lendable / 100).toFixed(2), stuck: (stuck / 100).toFixed(2), minted };
}

for (const count of [10, 50, 100]) {
  console.log(JSON.stringify({ bridges: count, baseline: run(count, 0), partial: run(count, 4), all: run(count, Infinity) }));
}
