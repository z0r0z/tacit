// What a provider holds after N bridges, with and without the stuck-TAC price (option C).
// Offline, deterministic, no chain. Run: node scripts/stuck-price-sim.mjs
//
// Model, stated plainly so the numbers can be argued with:
//   - inventory 50,000 TAC on Ethereum, every bridge 1,000 TAC, ordinary fee 30 bps + 1 TAC flat;
//   - mix per 20 bridges: 18 clean, 1 long history, 1 pool exit. The brief counted about 5% of
//     unspent notes over the history limit with pool exits not counted, so 5% + 5% is an
//     assumption, not a measurement;
//   - a clean note bridges home and replenishes Ethereum inventory by its full amount;
//   - a stuck note is resold on Bitcoin after a 20-bridge lag at its assumed haircut + resale fee
//     (long 350 bps, pool exit 550 bps: the same numbers the default policy prices from), and the
//     proceeds come home then. Bridge-home and resale transaction costs are not modelled;
//   - policies: screen (refuse stuck), anyTac (take stuck at the ordinary fee only),
//     priced (this module, defaults: 20% stuck cap, rate rising as the book fills).
import { priceStuckLock, DEFAULT_STUCK_POLICY } from '../dapp/fastbridge-stuck-price.js';

const TAC = 10n ** 8n;
const toTac = (x) => Number(x) / 1e8;
const verdicts = { clean: { state: 'tracked' }, long: { state: 'long', hops: 300, max: 255 }, poolExit: { state: 'unprovable', through: 'shielded' } };
const resaleBps = { long: 350n, poolExit: 550n }; // haircut + resale fee actually realised
const pattern = [...Array(18).fill('clean'), 'long', 'poolExit'];

function run(policyName, bridges, lag = 20) {
  let eth = 50000n * TAC;          // lendable Ethereum-side inventory
  let stuckHeld = 0n;              // stuck TAC on Bitcoin not yet resold
  let served = 0, refused = 0, extraKept = 0n, resaleLoss = 0n;
  const pending = [];              // { atBridge, amount, cls }
  for (let i = 0; i < bridges; i++) {
    for (let j = pending.length - 1; j >= 0; j--) {
      if (pending[j].atBridge <= i) {
        const p = pending.splice(j, 1)[0];
        const proceeds = p.amount - (p.amount * resaleBps[p.cls]) / 10000n;
        resaleLoss += p.amount - proceeds;
        eth += proceeds; stuckHeld -= p.amount;
      }
    }
    const cls = pattern[i % pattern.length], amount = 1000n * TAC;
    if (cls !== 'clean' && policyName === 'screen') { refused++; continue; }
    const priced = policyName === 'priced'
      ? priceStuckLock({ amount, notes: [{ amount, verdict: verdicts[cls] }], policy: DEFAULT_STUCK_POLICY, inventory: 50000n * TAC, stuckHeld, feeBps: 30, flatFee: TAC })
      : priceStuckLock({ amount, notes: [{ amount, verdict: verdicts.clean }], policy: null, feeBps: 30, flatFee: TAC });
    if (!priced.ok) { refused++; continue; }
    if (eth < priced.evmAmount) { refused++; continue; } // cannot lend what it does not hold
    served++;
    eth -= priced.evmAmount;
    extraKept += priced.extraFee;
    if (cls === 'clean') eth += amount; // bridges home
    else { stuckHeld += amount; pending.push({ atBridge: i + lag, amount, cls }); }
  }
  if (lag === Infinity) return { served, refused, eth, stuckHeld, extraKept, resaleLoss };
  // settle the tail: everything still held is resold at the same haircut, so policies compare on
  // realised value, not on who is left holding stuck TAC at the end
  for (const p of pending) {
    const proceeds = p.amount - (p.amount * resaleBps[p.cls]) / 10000n;
    resaleLoss += p.amount - proceeds;
    eth += proceeds; stuckHeld -= p.amount;
  }
  return { served, refused, eth, stuckHeld, extraKept, resaleLoss };
}

for (const bridges of [100, 500]) {
  console.log(`\nAfter ${bridges} bridges of 1,000 TAC (start: 50,000 TAC Ethereum inventory)`);
  console.log('policy   served refused   Eth inventory   change   extra kept   resale loss   stuck left');
  for (const name of ['screen', 'anyTac', 'priced']) {
    const r = run(name, bridges);
    const f = (x) => toTac(x).toFixed(1).padStart(12);
    console.log(`${name.padEnd(8)} ${String(r.served).padStart(6)} ${String(r.refused).padStart(7)} ${f(r.eth)} ${f(r.eth - 50000n * TAC)} ${f(r.extraKept)} ${f(r.resaleLoss)} ${f(r.stuckHeld)}`);
  }
}

console.log('\nStress: resale never happens (the Bitcoin book is shut), 500 bridges');
console.log('policy   served refused   Eth inventory   change   extra kept   resale loss   stuck left');
for (const name of ['screen', 'anyTac', 'priced']) {
  const r = run(name, 500, Infinity);
  const f = (x) => toTac(x).toFixed(1).padStart(12);
  console.log(`${name.padEnd(8)} ${String(r.served).padStart(6)} ${String(r.refused).padStart(7)} ${f(r.eth)} ${f(r.eth - 50000n * TAC)} ${f(r.extraKept)} ${f(r.resaleLoss)} ${f(r.stuckHeld)}`);
}
