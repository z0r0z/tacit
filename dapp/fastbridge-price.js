// What a want's price is judged against: what a provider keeps of an amount at its terms, and whether that is within the most a want says its holder
// will pay (`maxFeeBps` on a want: fastbridge-board.js signWant). One judgement for every reader of a want: the fast page that tells the holder, the front
// page's notice, the provider panel that counts what it could take, and the daemon's alert. No imports, so a page, a test and the daemon's image take it
// alike (it is at the top of dapp/ for that: the image copies dapp/*.js).

// What a provider keeps of an amount at its terms ({ feeBps, flatFee }): a rate on the amount, rounded down, and a flat part. The provider's own sum
// (fastbridge-provider.js `price`), so a want's price is judged as the provider's quote will be.
export const feeOf = (terms, amount, { lineage = false, class: noteClass = null } = {}) => (BigInt(amount) * BigInt(terms.feeBps ?? 0)) / 10000n + BigInt(terms.flatFee ?? 0) + (lineage ? lineageFeeOf(terms, amount, noteClass) : 0n);

// A provider that screens TAC by its history can still take a note the bridge's proof cannot follow, for a price: `lineageBps` in its terms is what it keeps on top,
// as a rate on the amount. Optional `longHistoryBps` / `poolExitBps` price distinct stuck classes; each falls back to `lineageBps`.
// A provider with none (null, or 0) offers no such price, and a bridger is never quoted one.
const bpsOk = (n) => Number.isInteger(n) && n > 0 && n <= 10000;
// True when the provider can price at least one stuck class (generic lineageBps and/or a class rate).
// Callers that only send { lineage: true } with no class still need lineageBps (or a fallback); the UI derives class from refused notes.
export const offersLineage = (terms) => !!terms && (bpsOk(terms.lineageBps) || bpsOk(terms.longHistoryBps) || bpsOk(terms.poolExitBps));
export const lineageRateOf = (terms, noteClass = null) => {
  if (!terms) return 0;
  if (noteClass === 'long') return bpsOk(terms.longHistoryBps) ? terms.longHistoryBps : (bpsOk(terms.lineageBps) ? terms.lineageBps : 0);
  if (noteClass === 'pool' || noteClass === 'shielded') return bpsOk(terms.poolExitBps) ? terms.poolExitBps : (bpsOk(terms.lineageBps) ? terms.lineageBps : 0);
  return bpsOk(terms.lineageBps) ? terms.lineageBps : (bpsOk(terms.longHistoryBps) ? terms.longHistoryBps : (bpsOk(terms.poolExitBps) ? terms.poolExitBps : 0));
};
export const lineageFeeOf = (terms, amount, noteClass = null) => {
  const rate = lineageRateOf(terms, noteClass);
  return rate ? (BigInt(amount) * BigInt(rate)) / 10000n : 0n;
};

// Whether a provider with these terms meets a want's price: it keeps no more of the amount than the most the want names. A want that names none, or one
// whose price cannot be read, is met by any provider (an unreadable price is no price).
export const meetsPrice = (terms, want) => !Number.isInteger(want.maxFeeBps) || want.maxFeeBps < 0 || feeOf(terms, want.amount) * 10000n <= BigInt(want.amount) * BigInt(want.maxFeeBps);

// Whether quote `q` is no worse for the holder than quote `than`, which the holder confirmed: no less paid out, no more kept on Bitcoin (and a take that was returned on a refund still is), no longer
// a timelock, no more confirmations to wait for, and no warning that `than` did not carry. A press starts only a quote that is no worse than the one it confirmed.
export const noWorse = (q, than) => BigInt(q.evmAmount) >= BigInt(than.evmAmount) && Number(q.takeSats ?? 0) <= Number(than.takeSats ?? 0)
  && Number(q.csvBlocks ?? 0) <= Number(than.csvBlocks ?? 0)
  && (q.takeInLock === true || than.takeInLock !== true)         // a take that came back on a refund does not become one the provider keeps
  && Number(q.minConfs ?? 1) <= Number(than.minConfs ?? 1)       // nor does the wait for confirmations grow
  && ['highFee', 'highTake', 'takeAbove', 'aboveTerms', 'aboveWant', 'takeUnjudged'].every((k) => !q[k] || !!than[k]);
