// What a bought Bitcoin proof reaches, against what its job expects. A proof is sent only when the two agree: the API holds the state
// the job names, so the pool must land on that one.
import { PV_WORD } from './btc-board.js';

const bare = (h) => String(h || '').toLowerCase().replace(/^0x/, '');

// The newDigest the proof's public values carry, as 0x hex; null when they are too short to hold it.
export function pvNewDigest(publicValues) {
  const at = PV_WORD.newDigest * 64, w = bare(publicValues).slice(at, at + 64);
  return w.length === 64 ? '0x' + w : null;
}

export function reachesJob(publicValues, newDigest) {
  const got = pvNewDigest(publicValues);
  return !newDigest || (!!got && bare(got) === bare(newDigest).padStart(64, '0'));
}

// After a proof that did not reach its job, nothing more is bought on the same prior state for `holdMs`, so such a batch is not paid
// for again every cycle. Memory only: a restarted lane, as after a fix, tries at once.
export function makeBuyHold({ holdMs = 6 * 3600 * 1000, now = Date.now } = {}) {
  let held = null;
  return {
    note(priorDigest) { held = { prior: bare(priorDigest), at: now() }; },
    holds(priorDigest) { return !!held && held.prior === bare(priorDigest) && now() - held.at < holdMs; },
  };
}
