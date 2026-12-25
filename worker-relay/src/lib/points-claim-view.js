// What /claim answers for an address: its proof for the last root published on the distributor, and what the distributor shows it has claimed, so a
// client can say "earned so far / already claimed / claimable now" without a chain read of its own. The chain read is the slow part (a call to the
// node the scanners share, 0.1 to 1.5 s when it is not already in memory), so it is made only when it can say something:
//   - an address with nothing published has claimed nothing (the distributor pays only against a proof of a published amount, and a published amount
//     never goes down), so no read is made for it: most addresses that ask have earned nothing;
//   - a client that reads the distributor itself asks with `chain: false` (the route's ?chain=0) and is given the proof alone, with the two amounts
//     that need the read as null;
//   - a read is shared by everyone who asks within `ttlMs`, as before.
// When the node does not answer, the last amount read for the address is given in place of the 0 it was before: a claimed amount only grows, so the
// last one read is at or below the true one and far nearer to it than 0, which called everything unclaimed again.
//   claimFor(address) -> { cumulativeAmount, proof } | null      readClaimed(address) -> bigint (the distributor's claimed(address))
import { makeTtlCache } from './ttl-cache.js';

export function makeClaimView({ claimFor, readClaimed, distributor = null, ttlMs = 10_000, max = 2000, now, log = () => {} }) {
  const fresh = makeTtlCache({ ttlMs, max, now });
  const last = new Map();                  // address -> the last amount read, the one read longest ago going first past `max`
  const remember = (key, wei) => {
    last.delete(key);
    last.set(key, wei);
    while (last.size > max) last.delete(last.keys().next().value);
  };
  return async function claimView(address, { chain = true } = {}) {
    const claim = claimFor(address);
    const cumulativeAmount = claim?.cumulativeAmount ?? '0';
    const head = { address, distributor: distributor || null, cumulativeAmount };
    const proof = claim?.proof ?? null;
    if (!chain) return { ...head, claimedWei: null, unclaimedWei: null, proof };
    let claimedWei = '0';
    if (distributor && BigInt(cumulativeAmount) > 0n) {
      const key = address.toLowerCase();
      try {
        claimedWei = (await fresh.get(key, () => readClaimed(address))).toString();
        remember(key, claimedWei);
      } catch (err) {
        const known = last.get(key);
        if (known !== undefined) claimedWei = known;
        log(`/claim: the distributor could not be read (${err?.shortMessage || err?.message || err}); answered with ${known !== undefined ? 'the last amount read' : '0 claimed'}`);
      }
    }
    const unclaimedWei = (BigInt(cumulativeAmount) > BigInt(claimedWei) ? BigInt(cumulativeAmount) - BigInt(claimedWei) : 0n).toString();
    return { ...head, claimedWei, unclaimedWei, proof };
  };
}
