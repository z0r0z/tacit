// What a want's price is judged against: what a provider keeps of an amount at its terms, and whether that is within the most a want says its holder
// will pay (`maxFeeBps` on a want: fastbridge-board.js signWant). One judgement for every reader of a want: the fast page that tells the holder, the front
// page's notice, the provider panel that counts what it could take, and the daemon's alert. No imports, so a page, a test and the daemon's image take it
// alike (it is at the top of dapp/ for that: the image copies dapp/*.js).

// What a provider keeps of an amount at its terms ({ feeBps, flatFee }): a rate on the amount, rounded down, and a flat part. The provider's own sum
// (fastbridge-provider.js `price`), so a want's price is judged as the provider's quote will be.
export const feeOf = (terms, amount, { lineage = false, lineageClass = null } = {}) => (BigInt(amount) * BigInt(terms.feeBps ?? 0)) / 10000n + BigInt(terms.flatFee ?? 0) + (lineageClass ? stuckFeeOf(terms, amount, lineageClass) : lineage ? lineageFeeOf(terms, amount) : 0n);

// A provider that screens TAC by its history can still take a note the bridge's proof cannot follow, for a price: `lineageBps` in its terms is what it keeps on top,
// as a rate on the amount. A provider with none (null, or 0) offers no such price, and a bridger is never quoted one.
export const offersLineage = (terms) => !!terms && Number.isInteger(terms.lineageBps) && terms.lineageBps > 0 && terms.lineageBps <= 10000;
export const lineageFeeOf = (terms, amount) => (offersLineage(terms) ? (BigInt(amount) * BigInt(terms.lineageBps)) / 10000n : 0n);

// Per-class add-ons (`stuckBps`, stuck-tac.js): what a screening provider keeps on top for one named class of stuck
// history. A class it does not name is not offered at another class's price, and the ordinary fee never counts toward
// the add-on: it pays for the bridge, not for the haircut the stuck TAC takes on exit.
export const stuckBpsOfTerms = (terms, cls) => { const v = terms && terms.stuckBps ? terms.stuckBps[cls] : null; return Number.isInteger(v) && v > 0 && v <= 10000 ? v : null; };
export const offersStuck = (terms, cls) => stuckBpsOfTerms(terms, cls) != null;
export const stuckFeeOf = (terms, amount, cls) => { const v = stuckBpsOfTerms(terms, cls); return v ? (BigInt(amount) * BigInt(v)) / 10000n : 0n; };

// Whether a provider with these terms meets a want's price: it keeps no more of the amount than the most the want names. A want that names none, or one
// whose price cannot be read, is met by any provider (an unreadable price is no price).
export const meetsPrice = (terms, want) => !Number.isInteger(want.maxFeeBps) || want.maxFeeBps < 0 || feeOf(terms, want.amount) * 10000n <= BigInt(want.amount) * BigInt(want.maxFeeBps);

// Whether quote `q` is no worse for the holder than quote `than`, which the holder confirmed: no less paid out, no more kept on Bitcoin (and a take that was returned on a refund still is), no longer
// a timelock, no more confirmations to wait for, and no warning that `than` did not carry. A press starts only a quote that is no worse than the one it confirmed.
export const noWorse = (q, than) => BigInt(q.evmAmount) >= BigInt(than.evmAmount) && Number(q.takeSats ?? 0) <= Number(than.takeSats ?? 0)
  && Number(q.csvBlocks ?? 0) <= Number(than.csvBlocks ?? 0)
  && (q.takeInLock === true || than.takeInLock !== true)         // a take that came back on a refund does not become one the provider keeps
  && Number(q.minConfs ?? 1) <= Number(than.minConfs ?? 1)       // nor does the wait for confirmations grow
  && ['highFee', 'highTake', 'takeAbove', 'aboveTerms', 'aboveWant'].every((k) => !q[k] || !!than[k]);
