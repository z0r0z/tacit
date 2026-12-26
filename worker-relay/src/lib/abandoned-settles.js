// Settles that were acked failed although a broadcast of theirs may still be included. A private endpoint keeps
// re-submitting an accepted bundle well past the window the rounds wait, so "we stopped waiting" and "it did not land"
// stay different facts after the ack too. The hashes were already named in the error so a user could check them by
// hand; these get checked for them. The fee summary can be checkpointed separately. Job corrections and exit
// recipes stay in memory. settle-relay.js supplies the chain and worker I/O; the registry is pure so it is
// unit-tested (worker-relay/tests/abandoned-settles.test.mjs).
//
// A relayed exit that settles late is finished as one that settled in time: its escrow is funded, so the exit is
// activated for the user rather than left for them to activate from a wallet that would link to it.

export const ABANDON_TTL_MS = 2 * 3600_000;
export const ABANDON_MAX = 256;

// getReceipt(hash) → the receipt or throws; ack({ jobId, txHash }) → { ok, status }; activate(job, settleTx) activates a
// settled exit that carried its recipe (it reports its own refusals).
export function makeAbandonedSettles({ getReceipt, ack, activate, onPending, onLanded, log = () => {}, now = Date.now, ttlMs = ABANDON_TTL_MS, max = ABANDON_MAX }) {
  const abandoned = [];

  // Only an exit needs the job itself. The books need just the fee, never the witness.
  function remember(job, hashes, postedWei = 0n) {
    if (!Array.isArray(hashes) || !hashes.length) return;
    const { feeToken, feeAsset, feeUsd } = job;
    const fee = { feeToken, feeAsset, feeUsd, postedWei };
    abandoned.push({ jobId: job.jobId, job: job.exit ? job : null, fee, hashes: hashes.slice(), at: now() });
    while (abandoned.length > max) abandoned.shift();
    return onPending?.(fee, hashes);
  }

  async function sweep() {
    for (let i = abandoned.length - 1; i >= 0; i--) {
      const a = abandoned[i];
      if (now() - a.at > ttlMs) { abandoned.splice(i, 1); continue; }
      for (const h of a.hashes) {
        const r = await getReceipt(h).catch(() => null);
        if (r?.status === 'reverted') {
          // A nonce refresh can leave a second broadcast that still lands.
          a.hashes = a.hashes.filter(candidate => candidate !== h);
          if (!a.hashes.length) { abandoned.splice(i, 1); break; }
          continue;
        }
        if (r?.status !== 'success') continue;
        abandoned.splice(i, 1);
        log(`job ${a.jobId}: abandoned settle LANDED as ${h} after it was acked failed — correcting the record`);
        if (onLanded) {
          try { Promise.resolve(onLanded(a.fee, h, r)).catch(() => log('late settle booking failed')); }
          catch { log('late settle booking failed'); }
        }
        const res = await ack({ jobId: a.jobId, txHash: h });
        if (!res?.ok) log(`CRITICAL: job ${a.jobId} settled as ${h} but the correction was refused (status ${res?.status}) — the worker still reports it failed`);
        if (a.job) await activate(a.job, h);
        break;
      }
    }
  }

  return { remember, sweep, size: () => abandoned.length };
}
