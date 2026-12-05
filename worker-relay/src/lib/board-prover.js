// The relay's first lane for a settle proof: Tacit's prover board (the API's /prover/* routes, worker/src/prover-board.js),
// where a worker holding a token proves the input on its own machine. A proof that comes back is checked against the pool
// (a simulated settle with the memos the proof must commit to) before the relay uses it; a board that has no worker, a
// worker that fails or a proof the pool refuses hands the job on to the prover network, so the board can only add a lane,
// never lose a job. `post`, `status`, `cancel` and `verify` are injected (lib/worker-client.js and the chain), so this is
// tested without either.
//
// `onStage(stage)` (per prove call) says where the job stands for the holder's page, once each time it changes: 'queued' (posted, no worker has it),
// 'starting' (still unclaimed and `quiet()` says Tacit's worker has stopped polling: restarting its GPU server, about a minute, or finishing another proof) and 'claimed'. A
// word that cannot be said is dropped: it never holds the proof up.

// `claimStallMs`: how long a claimed settle proof (the pool's own program) may go without an answer before the job is handed on. Tacit's
// worker proves one in about 40 s; a claim that has said nothing for this long is not going to answer in time, and waiting out the whole
// wait holds every job behind it in the relay's queue.
// `unclaimedMs` (a default for each call, and `prove`'s own option): how long a job may sit posted with no worker having taken it before it is handed on.
// A claimed job keeps its whole wait (a batch of Bitcoin blocks is proved in minutes by a machine that has it); one nobody has claimed is not going to be
// claimed by the time the whole wait is up, which for a large batch is over an hour (2026-11-29: a 16 MB btc-state job sat 81 minutes unclaimed, then went to the
// network anyway). 0 = no such cutoff.
// `race(jobId, worker, ok)`: the relay's verdict on a community machine's candidate (a public job's racers, worker/src/prover-board.js); each
// candidate is checked as the board's own proof is, and the first that passes is the job's proof while Tacit's worker goes on with it.
// What a post that did not reach the API (or that its gateway could not pass on) says: the same post is worth trying again.
const TRANSIENT_POST = /^(HTTP (502|503|504)\b|fetch failed|This operation was aborted|The operation was aborted|aborted due to timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|network error|terminated)/i;
export function makeBoardProver({ post, status, cancel, verify, race = null, alive = null, quiet = null, waitMs = 240_000, pollMs = 1000, claimStallMs = 100_000, unclaimedMs: unclaimedDefault = 0, postRetries = 2, postRetryMs = 1500, now = Date.now, sleep, log = () => {} } = {}) {
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const miss = (reason, extra = {}) => Object.assign(new Error(`prover board: ${reason}`), { code: 'board_miss', reason, ...extra });
  // The check's word for an op the pool refuses: 'op:<name> <selector>'.
  const opWord = (ok) => (typeof ok === 'string' && ok.startsWith('op:') ? ok.slice(3) : null);
  // The words carry "refused" and "nothing was spent": the settle relay keeps a reason in the op's own words for the holder's page (proveFailureForJob),
  // and the API gives back the free settle for a failure that says nothing was spent (worker/src/confidential-settle.js NOT_THE_HOLDERS). The selector
  // stays in the message for the pages that read it (a pool that moved while the op was proved: dapp/index.html proofMoved).
  const refusal = (word, extra = {}) => Object.assign(new Error(`the pool refused this op as it stands (${word}); it was not proved again and nothing was spent`), { code: 'op_refused', effect: word, ...extra });

  // `stdin`: bincode SP1Stdin bytes, or `sealed`: { worker, epk, iv, ct } (the input encrypted to that worker; the board
  // offers it to no one else). `cls`: 'private' for a user's witness. `memos`: what the settle will carry, so the proof's
  // memo root is checked. `program` and `mode`: what the board proves ('confidential', groth16, by default; 'eth-state' is
  // proved compressed), with `check` in place of the lane's `verify` for a program the pool does not settle. A check answers
  // true (use it), 'stale' (sound, but behind the pool), 'unchecked' (it could not be checked here: no mark against the
  // worker), 'op:<name> <selector>' (the pool refuses the OP as it stands, so no prover could pass it: lib/settle-check.js
  // EFFECT_REVERTS) or false (refused: it counts against the worker). → { publicValues, proof, worker, jobId }, or an error with
  // code 'board_miss', or with code 'op_refused' (the job must fail now: the next lane would prove the same op into the same revert).
  async function prove({ stdin = null, sealed = null, cycleLimit, gasLimit, cls = 'private', label = null, memos = [], timeoutMs = waitMs, program = 'confidential', mode = null, check = null, onStage = null, unclaimedMs = null } = {}) {
    if (sealed == null && (!(stdin instanceof Uint8Array) || !stdin.length)) throw new Error('prover board: stdin must be the input bytes');
    if (sealed != null && (typeof sealed !== 'object' || typeof sealed.worker !== 'string' || typeof sealed.ct !== 'string')) throw new Error('prover board: sealed must be { worker, epk, iv, ct }');
    // No worker that could take this job has polled lately (for a public job, a community machine counts: alive(cls, program)): it would only sit out the wait, so it goes straight to the next lane.
    if (alive && !(await Promise.resolve(alive(cls, program)).catch(() => true))) throw miss('no worker has been seen lately');
    const budget = Math.min(waitMs, timeoutMs);
    const unclaimedCut = unclaimedMs ?? unclaimedDefault;
    const t0 = now();
    // The job's deadline sits a minute past this wait: a worker that answers just late is not paid for by the network too.
    const input = sealed != null ? { sealed } : { stdin: Buffer.from(stdin).toString('base64') };
    const body = { class: cls, program, ...(mode ? { mode } : {}), ...input, cycleLimit: Number(cycleLimit), gasLimit: Number(gasLimit),
      deadline: Math.floor(now() / 1000) + Math.ceil(budget / 1000) + 60, label };
    // A gateway error (HTTP 502/503/504) or a dropped connection says the API did not take the post, not that it refuses it: the post is tried again a moment later, twice at most,
    // because the next lane costs about 100 s where the board costs 3-20 s (2026-12-01: a wrap's post got a 502 and the network proved it in 100 s). An answer from the API
    // itself (a full board, a bad input) is final: it is not asked again.
    let posted = null;
    for (let tries = 0; ; tries++) {
      posted = await post(body).catch((e) => ({ ok: false, error: String(e && e.message || e) }));
      if (posted && posted.ok && posted.jobId) break;
      const err = String((posted && posted.error) || '');
      if (tries >= postRetries || !TRANSIENT_POST.test(err)) break;
      const pause = postRetryMs * (tries + 1);
      log(`prover board: the post failed (${err}); trying again in ${pause} ms (${tries + 1} of ${postRetries})`);
      await wait(pause);
    }
    if (!posted || !posted.ok || !posted.jobId) throw miss(`not posted: ${(posted && posted.error) || 'no answer from the API'}`);
    const { jobId } = posted;
    let stageNow = null;
    const stage = (v) => { if (!onStage || v === stageNow) return; stageNow = v; Promise.resolve().then(() => onStage(v)).catch(() => {}); };
    stage('queued');
    let lastSeen = null, claimedAt = 0;
    const judged = new Set();
    for (;;) {
      const st = await status(jobId).catch(() => null);
      const s = st && st.status;
      for (const c of (race && st && Array.isArray(st.race) ? st.race : [])) {
        const key = `${c.worker}|${c.proof}`;
        if (judged.has(key)) continue;
        judged.add(key);
        const ok = await Promise.resolve((check || verify)({ publicValues: c.publicValues, proof: c.proof, memos, community: true })).catch(() => (check ? 'unchecked' : false));
        log(`prover board: job ${jobId.slice(0, 10)} candidate from ${c.worker}: ${ok === true ? 'taken' : ok}`);
        await Promise.resolve(race(jobId, c.worker, ok === true ? true : ok === false ? false : null)).catch(() => {});
        if (ok === true) return { publicValues: c.publicValues, proof: c.proof, worker: c.worker, jobId };
        if (opWord(ok)) { await cancel(jobId, 'stale').catch(() => {}); throw refusal(opWord(ok), { jobId, worker: c.worker }); }
      }
      if (s === 'claimed') stage('claimed');
      else if (onStage && quiet && (!s || s === 'queued')) stage(await Promise.resolve(quiet()).catch(() => false) ? 'starting' : 'queued');
      if (s && s !== lastSeen) { lastSeen = s; log(`prover board: job ${jobId.slice(0, 10)} ${s}${st.worker ? ` (${st.worker})` : ''}`); }
      if (s === 'proved') {
        const ok = await Promise.resolve((check || verify)({ publicValues: st.publicValues, proof: st.proof, memos })).catch(() => (check ? 'unchecked' : false));
        if (ok !== true) {
          // 'op:...': the op cannot land whoever proves it, so the job is cancelled with no mark against the worker and fails here; going on to the
          // prover network would only pay to prove the same op into the same revert.
          if (opWord(ok)) { await cancel(jobId, 'stale').catch(() => {}); throw refusal(opWord(ok), { jobId, worker: st.worker }); }
          // 'stale': the op's roots are behind the pool, so the proof cannot land whoever made it; 'unchecked': the check itself could
          // not run here. Either way the job is cancelled without a mark against the worker. Anything else is a proof that was
          // refused, which counts against the worker that made it.
          const why = ok === 'stale' ? 'stale' : ok === 'unchecked' ? 'unchecked' : 'bad';
          await cancel(jobId, why).catch(() => {});
          const who = st.worker || 'a worker';
          throw miss(why === 'stale' ? `the proof from ${who} is for roots the pool has moved past` : why === 'unchecked' ? `the proof from ${who} could not be checked here`
            : `the proof from ${who} did not pass the ${check ? 'check' : 'settle check'}`, { jobId, worker: st.worker, stale: why === 'stale' });
        }
        return { publicValues: st.publicValues, proof: st.proof, worker: st.worker, jobId };
      }
      if (s === 'failed') throw miss(`${st.worker || 'the worker'} could not prove it: ${st.error || 'no reason given'}`, { jobId, worker: st.worker });
      if (s === 'expired' || s === 'cancelled') throw miss(`the job is ${s}`, { jobId });
      // timed from when this relay first saw it claimed (its own clock), and only for the pool's program: the others take longer by nature
      if (s === 'claimed' && program === 'confidential' && claimStallMs > 0) {
        if (!claimedAt) claimedAt = now();
        else if (now() - claimedAt >= claimStallMs) {
          await cancel(jobId, 'timeout').catch(() => {});
          throw miss(`${st.worker || 'a worker'} claimed it and sent nothing for ${Math.round(claimStallMs / 1000)} s`, { jobId, worker: st.worker, stalled: true });
        }
      } else if (s !== 'claimed') claimedAt = 0;
      // still posted and untaken (an unreadable status is not "untaken"): the next lane gets it now, not at the end of the whole wait
      if (s === 'queued' && unclaimedCut > 0 && unclaimedCut < budget && now() - t0 >= unclaimedCut) {
        await cancel(jobId, 'timeout').catch(() => {});
        throw miss(`nobody claimed it within ${Math.round(unclaimedCut / 1000)} s`, { jobId, unclaimed: true });
      }
      if (now() - t0 >= budget) {
        await cancel(jobId, 'timeout').catch(() => {});
        throw miss(`nobody proved it within ${Math.round(budget / 1000)} s${s === 'claimed' ? ` (${st.worker} had claimed it)` : ''}`, { jobId });
      }
      await wait(pollMs);
    }
  }
  return { prove };
}
