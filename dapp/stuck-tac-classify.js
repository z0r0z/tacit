// Classify independently obtained lineage verdicts for the whole lock. This is
// not a chain validator: the caller must obtain verdicts from its own trusted
// trace and verify that they correspond to every actual input.
const MAX_PROOF_HOPS = 256;
// The lock and claim are transfers; burn-home adds one more. The sum of
// independently traced DAG sizes is an upper bound on their union.
const EXTRA_HOPS = 3;

export function classifyStuckTac(verdicts) {
  if (!Array.isArray(verdicts) || verdicts.length === 0) return 'unknown';
  let total = 0, hasLong = false, hasExit = false;
  for (const v of verdicts) {
    if (!v || typeof v !== 'object') return 'unknown';
    if (v.state === 'traced') {
      if (!Number.isSafeInteger(v.hops) || v.hops < 0 || v.hops > 255) return 'unknown';
      total += v.hops;
      if (!Number.isSafeInteger(total)) return 'unknown';
    } else if (v.state === 'long') {
      // An interrupted trace may hide a pool exit further back. Only a
      // completed trace with an exact count establishes the long class.
      if (v.limit != null || !(Number.isSafeInteger(v.hops) && v.hops > 255)) return 'unknown';
      hasLong = true;
    } else if (v.state === 'unprovable' && v.through === 'shielded' && v.opcode === 0x6d) {
      hasExit = true;
    } else return 'unknown';
  }
  // Neither class is universally more expensive; leave mixed risk unresolved.
  if (hasLong && hasExit) return 'unknown';
  if (hasExit) return 'poolExit';
  if (hasLong) return 'long';
  return total + EXTRA_HOPS <= MAX_PROOF_HOPS ? 'clean' : 'unknown';
}
