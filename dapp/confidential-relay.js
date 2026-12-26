
export const EXPIRY_TYPES = ['unwrap', 'sendunwrap', 'swap', 'swap_var', 'swap_route', 'route', 'wrapswap', 'wraplp',
  'lpadd', 'lp_add', 'lpbond', 'lp_bond', 'lpremove', 'lp_remove', 'stealthclaim', 'adaptorlock', 'adaptorclaim'];
export function opExpiry(type, op) {
  if (!EXPIRY_TYPES.includes(String(type))) return 0;
  const v = Number(op && (op.opDeadline ?? op.deadline) || 0);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

export function relayCanProve(st) {
  return !(st && (st.state === 'paused' || st.state === 'down'));
}

// `others`: relays besides `base` that run the same API (confidential-deployments.js `relays`). The pool pays a settle's fees to whoever
// sends it, so any of them can take a job. A new job goes to `base` while it proves and sends, else to the first other one that does;
// a job taken by another relay carries its address (`<id>@<relay>`), so what follows it (its status, its landing) goes back there.
export const RELAY_AT = '@';
export function makeConfidentialRelay({ base, others = [], fetchImpl, guard, checkEmittedMemos, saveMismatchedMemos } = {}) {
  // A page may name a fetch for the relay's API (the private route's, dapp/relay-route.js); with none, the plain fetch.
  const f = fetchImpl || (typeof fetch !== 'undefined' ? (u, i) => (globalThis.__tacitRelayFetch || fetch)(u, i) : null);
  if (!f) throw new Error('confidential-relay: no fetch available');
  const trim = (b) => String(b || '').replace(/\/$/, '');
  const root = trim(base);
  const alts = [...new Set([].concat(others || []).map(trim).filter((b) => /^https:\/\/[^/@]+$/.test(b) && b !== root))];
  // where a job lives: the relay its id names, or `base`; and the id that relay knows it by
  const jobRoot = (jobId) => { const s = String(jobId), i = s.lastIndexOf(RELAY_AT); return i > 0 && alts.includes(s.slice(i + 1)) ? s.slice(i + 1) : root; };
  const bareId = (jobId) => { const s = String(jobId), i = s.lastIndexOf(RELAY_AT); return i > 0 && alts.includes(s.slice(i + 1)) ? s.slice(0, i) : s; };
  const tagId = (id, at) => (at === root ? id : `${id}${RELAY_AT}${at}`);
  let pick = root;

  const jobTypes = new Map();
  const jobBy = new Map();
  // each relayed job is sent with the hash of a secret kept here, so the page can drop it while it still waits unclaimed (a swap the pool moved under,
  // built again: confidential-settle.js cancelJob); a page without WebCrypto sends none and its jobs run as before
  const cancelKeys = new Map();
  const hex = (u8) => '0x' + [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
  async function cancelPair() {
    const c = globalThis.crypto;
    if (!c?.getRandomValues || !c?.subtle) return null;
    const secret = hex(c.getRandomValues(new Uint8Array(32)));
    return { secret, hash: hex(new Uint8Array(await c.subtle.digest('SHA-256', new TextEncoder().encode(secret)))) };
  }
  // best effort and quick: a job that cannot be dropped is refused by the relay once taken, as before
  async function cancel(jobId) {
    const secret = cancelKeys.get(jobId);
    if (!secret) return false;
    try {
      const res = await f(`${jobRoot(jobId)}/confidential/cancel`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: bareId(jobId), secret }), ...within(5000) });
      const r = await res.text().then((x) => JSON.parse(x), () => null).catch(() => null);
      if (r?.ok) cancelKeys.delete(jobId);
      return !!r?.ok;
    } catch { return false; }
  }
  function announce(st) {
    try {
      if (!st || !st.jobId || typeof globalThis.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
      const detail = { jobId: st.jobId, type: st.type || jobTypes.get(st.jobId) || null, status: st.status || 'unknown',
        txHash: st.txHash || null, error: st.error || null, lane: st.lane || null, sealed: !!st.sealed, at: Date.now(), ...(jobBy.get(st.jobId) ? { by: jobBy.get(st.jobId) } : {}),
        ...(st.proveOnly ? { proveOnly: true } : {}), ...(st.early ? { early: true } : {}), ...(st.stage ? { stage: st.stage } : {}) };
      globalThis.dispatchEvent(new CustomEvent('tacit:job', { detail }));
    } catch { }
  }

  async function asJson(res) {
    const text = await res.text();
    let body; try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
    if (!res.ok) {
      const e = new Error(`relay ${res.status}: ${body.error || text || res.statusText}`);
      e.httpStatus = res.status;
      if (body.code) e.code = body.code;
      if (body.class) e.class = body.class;
      if (body.hint) e.hint = body.hint;
      if (body.retryAfter != null) e.retryAfter = body.retryAfter;
      throw e;
    }
    return body;
  }

  let stateAt = 0, stateLast = null, stateReading = null;
  // (a read the relay never answers is given up, so one hung request does not hold every later read or a wait past its own limit)
  const within = (ms) => (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(ms) } : undefined);
  async function state() {
    if (stateReading) return stateReading;
    if (stateAt && Date.now() - stateAt < 15_000) return stateLast;
    const read = async (at) => {
      try {
        const res = await f(`${at}/confidential/relay`, within(10e3));
        if (!res.ok) return null;
        const b = JSON.parse(await res.text());
        if (!b || typeof b.state !== 'string') return null;
        return { state: b.state, proving: !!b.proving, settling: !!b.settling, board: !!b.board };
      } catch { return null; }
    };
    // `base` while it proves and sends; else the first other relay that does, which new jobs then go to (its state is the one said)
    const works = (st) => !!st && st.state !== 'paused' && st.state !== 'down' && st.state !== 'held';
    stateReading = (async () => {
      const home = await read(root);
      if (works(home) || !alts.length) { pick = root; return home; }
      for (const at of alts) { const st = await read(at); if (works(st)) { pick = at; return { ...st, relay: at }; } }
      pick = root;
      return home;
    })();
    try {
      stateLast = await stateReading;
      stateAt = Date.now();
      return stateLast;
    } finally { stateReading = null; }
  }

  // Tacit's own provers stay off the proof pool's stock wraps for a little while (worker/src/proof-pool.js hold), so a proof about to be
  // asked of them does not wait out a stock wrap begun just before it (a proof cannot be stopped once it starts). A page asks it as soon
  // as an amount is typed that no kept proof covers, seconds before it asks for the proof. At most once in 20 s, never waited on.
  let heldAt = 0;
  function hold() {
    if (Date.now() - heldAt < 20_000) return;
    heldAt = Date.now();
    try { Promise.resolve(f(`${root}/prover/pool/hold`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).catch(() => {}); } catch { }
  }

  // A submit the relay did not answer (none in half a minute, or a 5xx from its edge with no word of the relay's own) may have been taken all the
  // same: the error says so in the words of a wait that ran out, which a page does not send again. The relay's refusals (a 4xx, or an answer
  // that names its code) come back as they are.
  const SUBMIT_MS = 30e3;
  async function postSubmit(at, body, kind) {
    const unanswered = (cause) => Object.assign(new Error(`${kind} timed out: the relay did not answer the request, which it may have taken all the same`), { unanswered: true, cause });
    let res;
    try { res = await f(`${at}/confidential/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, ...within(SUBMIT_MS) }); }
    catch (e) { throw unanswered(e); }
    try { return await asJson(res); }
    catch (e) { if (!e || e.httpStatus == null || (e.httpStatus >= 500 && !e.code)) throw unanswered(e); throw e; }
  }

  // `exit`: a relayed unwrap's ConfidentialRouter ExitRecipe, which the relay activates once the settle has paid its escrow (never sealed).
  // `ahead`: a prove-only job asked for before its press, which the API takes only while the prover board is up (it costs no credit)
  async function submitOp({ type, op, leaves = [], outputs = null, ephRand, memos = null, mode, feeAsset = null, lockMemos = null, depositTx = null, exit = null, ahead = false } = {}, waitOpts) {
    const onJob = waitOpts && waitOpts.onJob;
    if (alts.length) await state();                                   // (which relay takes it, read at most every 15 s)
    const sealedMemos = sealFor({ leaves, outputs, ephRand, memos, lockMemos });
    const bigintSafe = (_, v) => typeof v === 'bigint' ? v.toString() : v;
    // (sealed inputs open only on Tacit's prover machine, so one sent to another relay goes as it is)
    const at = pick, sealing = sealer && at === root && !mode && !depositTx && !exit && !(waitOpts && waitOpts.viaRelay);
    const opKey = sealing ? JSON.stringify({ type, op }, bigintSafe) : null;
    if (opKey && sealedJobs.has(opKey)) {
      const jobId = sealedJobs.get(opKey);
      let st = null;
      try { st = await status(jobId); } catch { st = null; }
      if (st && st.status && st.status !== 'failed' && st.status !== 'unknown') {
        if (onJob) { try { onJob(jobId, type); } catch { } }
        return { ok: true, jobId, status: st.status, deduped: true, sealedMemos };
      }
      sealedJobs.delete(opKey);
    }
    const sealedIn = sealing ? await sealer({ type, op, memos: sealedMemos }) : null;
    const cp = mode === 'prove' ? null : await cancelPair().catch(() => null);
    const body = await postSubmit(at, JSON.stringify(sealedIn
      ? { type, mode: 'sealed', sealed: sealedIn, memos: sealedMemos, ...(feeAsset ? { feeAsset } : {}), ...(cp ? { cancel: cp.hash } : {}) }
      : { type, op, memos: sealedMemos, ...(mode ? { mode } : {}), ...(cp ? { cancel: cp.hash } : {}), ...(feeAsset ? { feeAsset } : {}), ...(depositTx ? { depositTx } : {}), ...(exit ? { exit } : {}), ...(ahead ? { ahead: true } : {}) }, bigintSafe),
    mode === 'prove' ? 'prove' : 'settle');
    if (body && body.jobId) body.jobId = tagId(body.jobId, at);
    if (body && body.jobId) {
      if (opKey) sealedJobs.set(opKey, body.jobId);
      if (cp && body.status === 'pending' && !body.deduped) cancelKeys.set(body.jobId, cp.secret);
      jobTypes.set(body.jobId, type);
      const by = opExpiry(type, op) * 1000; if (by) jobBy.set(body.jobId, by);
      if (onJob) { try { onJob(body.jobId, type); } catch { } }
      // `proveOnly`: a proof alone, which the holder (or a voucher) sends; `early`: one asked for ahead of any press: a page lists neither as a relayed action
      announce({ ...body, type, status: body.status || 'pending', ...(mode === 'prove' ? { proveOnly: true } : {}), ...(ahead ? { early: true } : {}) });
    }
    return { ...body, sealedMemos };
  }

  function sealFor({ leaves = [], outputs = null, ephRand, memos = null, lockMemos = null } = {}) {
    let sealedMemos;
    if (lockMemos != null) {
      sealedMemos = lockMemos;
    } else if (outputs != null) {
      if (!guard) throw new Error('confidential-relay: `outputs` given but no recovery guard wired (pass `guard` to makeConfidentialRelay)');
      if (memos) {
        sealedMemos = memos;
      } else {
        if (typeof ephRand !== 'function') throw new Error('confidential-relay: an op with `outputs` needs an `ephRand` scalar source for the memo seal');
        sealedMemos = guard.sealMemosForOutputs({ outputs, ephRand });
      }
      guard.assertOutputsRecoverable({ leaves, outputs, memos: sealedMemos });
    } else {
      sealedMemos = memos || [];
      if (guard && sealedMemos.length) {
        throw new Error('confidential-relay: pass `outputs` (recovery descriptors) for any op that creates leaves — raw memos bypass the recovery guard');
      }
    }
    return sealedMemos;
  }

  async function verifyEmittedMemos(st, leaves, memos) {
    if (typeof checkEmittedMemos !== 'function' || !st || !leaves || !leaves.length) return st;
    if (!st.txHash) return { ...st, memoCheck: { ok: null, reason: 'no settle tx hash — emitted memos were never checked' } };
    let memoCheck;
    try {
      memoCheck = await checkEmittedMemos({ txHash: st.txHash, leaves, memos: memos || [] });
    } catch {
      // A decoding error after settlement must never look like a rejected payment.
      memoCheck = { ok: null, reason: 'memo verification failed' };
      try { await saveMismatchedMemos?.({ txHash: st.txHash, leaves, memos, memoCheck }); } catch { }
      throw Object.assign(new Error("Payment settled but memos could not be verified. Keep the note's opening."), {
        settleResult: st, memoCheck, sealedMemos: memos,
      });
    }
    if (memoCheck && memoCheck.ok === null && typeof saveMismatchedMemos === 'function') {
      try { await saveMismatchedMemos({ txHash: st.txHash, leaves, memos, memoCheck }); } catch { }
    }
    if (memoCheck && memoCheck.ok === false) {
      const e = new Error(`settled in ${st.txHash}, but the emitted memos differ from the sealed ones for leaf ${memoCheck.mismatched.map((m) => m.index).join(', ')}: keep this note's opening, the chain cannot recover it`);
      e.settleResult = st; e.memoCheck = memoCheck; e.sealedMemos = memos;
      if (typeof saveMismatchedMemos === 'function') {
        try { await saveMismatchedMemos({ txHash: st.txHash, leaves, memos, memoCheck }); } catch { }
      }
      throw e;
    }
    return { ...st, memoCheck };
  }

  async function status(jobId) {
    if (OWN_ID.test(String(jobId))) return ownJobs.get(jobId) || { jobId, status: 'unknown' };
    const res = await f(`${jobRoot(jobId)}/confidential/status?id=${encodeURIComponent(bareId(jobId))}`, within(15e3));
    if (res.status === 404) return { jobId, status: 'unknown' };
    const body = await asJson(res);
    return body && body.jobId != null ? { ...body, jobId } : body;
  }

  async function pollStatus(jobId, state, { wait, intervalMs, maxErrors = 8 } = {}) {
    for (;;) {
      try { const st = await status(jobId); state.errors = 0; return st; }
      catch (e) {
        state.errors = (state.errors || 0) + 1;
        if (state.errors >= maxErrors) throw Object.assign(new Error(`status polling for job ${jobId} failed ${state.errors} times in a row (${e && e.message || e}); the job may still be running`), { unreachable: true });
        await wait(intervalMs);
      }
    }
  }

  // A job the relay's fee check turned down after taking it is the same thing as a fee under the floor at submit: the
  // pages ask again at a higher fee, or offer to send it from the account, on that wording.
  function failedError(kind, st) {
    const said = String(st.error || 'unknown'), gate = /^feeGate:\s*/i.exec(said);
    const error = new Error(gate ? `${kind} failed: relay fee below the current floor (${said.slice(gate[0].length)})` : `${kind} failed: ${said}`);
    // A failed job can still land after broadcast.
    if (kind === 'settle' && Array.isArray(st.broadcastHashes) && st.broadcastHashes.length) error.broadcastHashes = st.broadcastHashes;
    return error;
  }

  function openError(st) {
    const e = new Error(`settle held: proved and waiting for a sender (job ${st.jobId}); it can be sent from any account now`);
    e.code = 'open';
    e.open = { jobId: st.jobId, type: st.type || jobTypes.get(st.jobId) || null, publicValues: st.publicValues, proof: st.proof, memos: Array.isArray(st.memos) ? st.memos : null };
    return e;
  }

  // `whileQueued` (optional): asked every `queuedCheckMs` while the job still waits unclaimed in the relay's queue ('pending'), never once the relay has it. It answers whether what the job was built on has gone
  // stale (a swap's pinned reserves: the pool moved); if so the wait ends with `staleQueued`, so the caller can build it again now instead of after the relay has taken it, refused it, and the holder has learned of it.
  async function waitForSettle(jobId, { intervalMs = 2000, timeoutMs = 5 * 60 * 1000, openGraceMs = 20_000, onUpdate, sleep, whileQueued = null, queuedCheckMs = 6000, onLeft = null } = {}) {
    const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const deadline = Date.now() + timeoutMs;
    let last = null, lastStage, openAt = 0, nearAt = 0, queuedAt = Date.now();
    const pollState = {};
    for (;;) {
      const st = await pollStatus(jobId, pollState, { wait, intervalMs });
      // a change of the board's word for the job ('queued', 'starting', 'claimed': st.stage) is passed on too, without announcing the status again
      const staged = st.stage !== lastStage; lastStage = st.stage;
      if (st.status !== last) { last = st.status; announce(st); if (onUpdate) onUpdate(st); } else if (staged && onUpdate) onUpdate(st);
      if (st.status === 'settled') return st;
      if (st.status === 'failed') throw failedError('settle', st);
      if (st.status === 'unknown') throw new Error('relay lost the job (worker restart / KV miss)');
      if (st.status === 'pending' && whileQueued && Date.now() - queuedAt >= queuedCheckMs) {
        queuedAt = Date.now();
        let stale = false;
        try { stale = !!(await whileQueued(st)); } catch { stale = false; }                       // a check that cannot be made never ends the wait
        // the job is dropped from the relay's queue (cancel; one already taken is refused there, its reserves gone), and `onLeft` lets the page stop holding its notes for it
        if (stale) { await cancel(jobId); try { onLeft?.(jobId); } catch { } }
        if (stale) throw Object.assign(new Error('not proved: the pool moved while this waited for the relay to take it, so nothing was spent (0x29b3c833)'), { staleQueued: true, jobId });
      }
      if (st.status === 'open' && st.publicValues && st.proof) {
        if (!openAt) openAt = Date.now();
        if (Date.now() - openAt >= openGraceMs) throw openError(st);
      } else openAt = 0;
      if (Date.now() > deadline) {
        const e = new Error('settle timed out (box offline or backlogged)');
        if (st.status === 'open' && st.publicValues && st.proof) { e.code = 'open'; e.open = openError(st).open; }
        throw e;
      }
      // proved and on its way to the chain (a proof posted at a press is here from the start): looked at every second for up to a minute,
      // so the settle is seen as it lands; while it waits or proves, at the caller's pace
      const near = st.status !== 'pending' && st.status !== 'proving' && st.status !== 'claimed';
      if (near && !nearAt) nearAt = Date.now();
      await wait(near && Date.now() - nearAt < 60e3 ? Math.min(intervalMs, 1000) : intervalMs);
    }
  }

  async function settle(opSpec, waitOpts) {
    const { sealedMemos, ...sub } = await submitOp(opSpec, waitOpts);
    const { jobId, status: s } = sub;
    let st;
    try { st = s === 'settled' ? { ...sub, jobId, status: 'settled' } : await waitForSettle(jobId, waitOpts); }
    catch (e) {
      if (e && e.open) {
        const m = e.open.memos;
        if (!(Array.isArray(m) && m.length === sealedMemos.length && m.every((x, i) => String(x).toLowerCase() === String(sealedMemos[i]).toLowerCase()))) {
          e.open = null; e.code = undefined;
        } else e.open.memos = sealedMemos;
        if (e.open) e.open.leaves = opSpec.leaves || [];
      }
      throw e;
    }
    // A settled answer without its transaction is read again for any op, not only one that makes notes: a bridge burn makes none, and its record is
    // found and its claim checked from that transaction.
    if (!st.txHash && st.status === 'settled') {
      try { const rs = await status(jobId); if (rs && rs.txHash) st = { ...st, txHash: rs.txHash }; } catch { }
    }
    return verifyEmittedMemos(st, opSpec.leaves, sealedMemos);
  }

  // `queuedTimeoutMs` (opt-in): a job still waiting its turn in the relay's queue ('pending') may wait this long, and the `timeoutMs` clock starts
  // only once the relay takes it. For a caller with nothing that goes stale (a note's way home): giving up on a queued job and asking again only
  // queues a second job behind the first. Without it, `timeoutMs` counts from the start, as it always did.
  async function waitForProof(jobId, { intervalMs = 1500, timeoutMs = 15 * 60 * 1000, queuedTimeoutMs = null, onUpdate, sleep } = {}) {
    const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const queued = queuedTimeoutMs != null;
    let deadline = Date.now() + (queued ? queuedTimeoutMs : timeoutMs);
    let taken = !queued;
    let last = null, lastStage;
    const pollState = {};
    for (;;) {
      const st = await pollStatus(jobId, pollState, { wait, intervalMs });
      // a change of the board's word for the job ('queued', 'starting', 'claimed': st.stage) is passed on too, without announcing the status again
      const staged = st.stage !== lastStage; lastStage = st.stage;
      if (st.status !== last) { last = st.status; announce(st); if (onUpdate) onUpdate(st); } else if (staged && onUpdate) onUpdate(st);
      if (st.status === 'proven') return st;
      if (st.status === 'settled') return st;
      if (st.status === 'failed') throw failedError('prove', st);
      if (st.status === 'unknown') throw new Error('relay lost the job (worker restart / KV miss)');
      if (!taken && st.status !== 'pending') { taken = true; deadline = Date.now() + timeoutMs; }
      if (Date.now() > deadline) throw new Error(taken ? 'prove timed out (box offline or backlogged)' : `prove timed out: still waiting its turn in the relay's queue (job ${jobId})`);
      await wait(intervalMs);
    }
  }

  async function prove(opSpec, waitOpts = {}) {
    // A prover that declines this op type (a device prover takes only ops whose proofs pin no moving state) leaves it to the relay.
    // `waitOpts.prover`: this call's own prover, for one proof made with it though none is set (a fallback), not the one set for every call
    const own = waitOpts && waitOpts.viaRelay ? null : (waitOpts && waitOpts.prover) || ownProver;
    if (own && (typeof own.supports !== 'function' || own.supports(opSpec.type))) return proveOwn(own, opSpec, waitOpts);
    const r = await submitOp({ ...opSpec, mode: 'prove' }, waitOpts);
    const st = r.status === 'proven' || r.status === 'settled' ? { jobId: r.jobId, ...(await status(r.jobId)) } : await waitForProof(r.jobId, waitOpts);
    return st.status === 'proven' ? { ...st, memos: provenMemos(st, opSpec, r.sealedMemos) } : st;
  }

  function provenMemos(st, { leaves = [], outputs = null } = {}, sealed = []) {
    const m = Array.isArray(st.memos) ? st.memos : null;
    if (!m || (m.length === sealed.length && m.every((x, i) => String(x).toLowerCase() === String(sealed[i]).toLowerCase()))) return sealed;
    if (!guard || outputs == null) throw new Error('confidential-relay: the proof carries memos other than the ones sealed here, and there is nothing to check them against');
    guard.assertOutputsRecoverable({ leaves, outputs, memos: m });
    return m;
  }

  async function landed(jobId, txHash) {
    if (OWN_ID.test(String(jobId))) {
      const j = ownJobs.get(jobId);
      if (j) { ownJobs.set(jobId, { ...j, status: 'settled', txHash }); announce({ ...j, status: 'settled', txHash }); }
      return { ok: true, status: 'settled', txHash };
    }
    try {
      const res = await f(`${jobRoot(jobId)}/confidential/landed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: bareId(jobId), txHash }) });
      const body = await asJson(res);
      if (body && body.status) announce({ jobId, status: body.status, txHash: body.txHash || txHash });
      return body;
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  }

  async function openJobs({ limit } = {}) {
    const res = await f(`${root}/confidential/open${limit ? `?limit=${Number(limit)}` : ''}`);
    return asJson(res);
  }

  // `exit`: an unwrap's ConfidentialRouter ExitRecipe, which the relay that sends the proof activates once the settle has paid its escrow.
  async function postProof({ type, publicValues, proof, memos = [], exit = null }) {
    if (alts.length) await state();
    const at = pick;
    const body = await postSubmit(at, JSON.stringify({ type, mode: 'preproven', publicValues, proof, memos, ...(exit ? { exit } : {}) }), 'settle');
    if (body && body.jobId) { body.jobId = tagId(body.jobId, at); jobTypes.set(body.jobId, type); announce({ ...body, type }); }
    return body;
  }

  let ownProver = null;
  let sealer = null;
  const sealedJobs = new Map();
  function useSealer(fn) { sealer = typeof fn === 'function' ? fn : null; }
  const OWN_ID = /^spn:/;
  const ownJobs = new Map();
  function useProver(fn) { ownProver = typeof fn === 'function' ? fn : null; }
  async function proveOwn(own, { type, op, ...spec }, waitOpts = {}) {
    const sealedMemos = sealFor(spec);
    let jobId = null;
    const onUpdate = (u = {}) => {
      if (!jobId && u.requestId) {
        jobId = 'spn:' + u.requestId;
        jobTypes.set(jobId, type);
        if (waitOpts.onJob) { try { waitOpts.onJob(jobId, type); } catch { } }
      }
      if (!jobId) {
        if (waitOpts.onUpdate) { try { waitOpts.onUpdate({ jobId: null, type, status: u.status || 'proving', stage: u.stage || null, ...(u.public ? { inputPublic: true } : {}) }); } catch { } }
        return;
      }
      // a prover on this machine says its stage (core, shrink, wrap, groth16) and how long it has run, besides its estimate of the rest
      const st = { jobId, type, status: u.status || 'proving', stage: u.stage || null, error: u.error || null, ...(u.public ? { inputPublic: true } : {}), ...(u.eta != null ? { eta: u.eta } : {}),
        ...(u.phase ? { phase: u.phase } : {}), ...(u.secs != null ? { secs: u.secs } : {}) };
      ownJobs.set(jobId, st);
      announce(st);
      if (waitOpts.onUpdate) { try { waitOpts.onUpdate(st); } catch { } }
    };
    try {
      const r = await own({ type, op, memos: sealedMemos, onUpdate });
      if (!jobId) onUpdate({ requestId: r.requestId });
      const st = { jobId, type, status: 'proven', publicValues: r.publicValues, proof: r.proof, memos: sealedMemos, own: true, ...(r.private === false ? { inputPublic: true } : {}) };
      ownJobs.set(jobId, st);
      announce(st);
      return st;
    } catch (e) {
      if (jobId) { const st = { jobId, type, status: 'failed', error: String(e && e.message || e) }; ownJobs.set(jobId, st); announce(st); }
      throw e;
    }
  }

  return { relays: () => [root, ...alts], relayNow: () => pick, submitOp, cancel, hold, sealFor, status, state, waitForSettle, settle, waitForProof, prove, provenMemos, verifyEmittedMemos, landed, openJobs, postProof, useProver, ownProving: () => !!ownProver, useSealer, sealing: () => !!sealer };
}
