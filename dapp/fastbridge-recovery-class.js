export const isRecoveryClass = (kind) => ['clean', 'long', 'pool-exit', 'mixed'].includes(kind);

// The fast lock and the provider's take add two transfers to a traced history.
// Summing traced lengths can overcount shared history, conservatively pricing
// a near-limit lock as long. A tracked input has no traced length to sum.
export function recoveryClassOf(verdicts) {
  if (!verdicts.length) return null;
  let tracked = false, traced = false, hops = 2, long = false, exit = false;
  for (const verdict of verdicts) {
    switch (verdict?.state) {
      case 'tracked': tracked = true; break;
      case 'traced':
        if (!Number.isSafeInteger(verdict.hops) || verdict.hops < 0) return null;
        traced = true;
        hops += verdict.hops;
        break;
      case 'long': long = true; break;
      case 'unprovable':
        if (verdict.through !== 'shielded') return null;
        exit = true;
        break;
      default: return null;
    }
  }
  if (tracked && (traced || long || exit)) return null;
  if (hops > 255) long = true;
  if (long && exit) return 'mixed';
  if (exit) return 'pool-exit';
  return long ? 'long' : 'clean';
}
