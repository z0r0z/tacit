// One direct pool transaction pays one whole batch. Keep only the fee totals needed for a
// delayed receipt. No job ids, witnesses or user addresses go in the private checkpoint.
const MAX_SEEN = 256, MAX_PENDING = 256, MAX_CANDIDATES = 32;
const BROADCAST_WAIT_MS = 2 * 3600_000;
const hashOk = (h) => typeof h === 'string' && /^0x[0-9a-f]{64}$/.test(h);
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER;
const usd = (n) => Number.isFinite(n) && n >= 0 && n < 1e12;
const lower = (s) => typeof s === 'string' ? s.toLowerCase() : '';

// Shared by the worker's private books and the relay. Reject a partial checkpoint rather
// than restoring its income without its replay protection. Never spread untrusted rows.
export function sanitizeReceipts({ receipts: s, pendingUsd, owedWei, days, since }) {
  if (!usd(pendingUsd) || typeof owedWei !== 'string' || !/^\d{1,30}$/.test(owedWei) ||
      !days || typeof days !== 'object' || Array.isArray(days) || typeof since !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(since) || !Number.isFinite(Date.parse(since))) return null;
  if (!s || !hashOk(s.scope) || !uint(s.through) || !uint(s.seq) ||
      !Array.isArray(s.seen) || s.seen.length > MAX_SEEN ||
      !Array.isArray(s.pending) || s.pending.length > MAX_PENDING) return null;
  const keys = new Set(), seen = [], pending = [];
  for (const pair of s.seen) {
    if (!Array.isArray(pair)) return null;
    const [hash, block] = pair;
    if (!hashOk(hash) || keys.has(hash) || !uint(block) || block <= s.through) return null;
    keys.add(hash);
    seen.push([hash, block]);
  }
  for (const p of s.pending) {
    const { hash, after, at, settled, priced, feeUsd } = p || {};
    const { eth, converted, tac, other } = feeUsd || {};
    if (!hashOk(hash) || keys.has(hash) || !uint(after) || after > s.through ||
        !uint(at) || at > 253402300799999 || !uint(settled) || !settled || settled > 32 ||
        !uint(priced) || priced > settled || ![eth, converted, tac, other].every(usd) ||
        (!priced && eth + converted + tac + other > 0)) return null;
    keys.add(hash);
    const row = { hash, after, at, settled, priced, feeUsd: { eth, converted, tac, other } };
    if (p.replacements !== undefined) {
      if (!Array.isArray(p.replacements) || p.replacements.length >= MAX_CANDIDATES) return null;
      for (const h of p.replacements) {
        if (!hashOk(h) || keys.has(h)) return null;
        keys.add(h);
      }
      row.replacements = p.replacements.slice();
    }
    if (p.postedWei !== undefined) {
      if (!row.replacements || settled !== 1 || priced || typeof p.postedWei !== 'string' || !/^[1-9]\d{0,77}$/.test(p.postedWei)) return null;
      row.postedWei = p.postedWei;
    }
    pending.push(row);
  }
  return { scope: s.scope, seq: s.seq, through: s.through, seen, pending };
}

// null: no reliable answer yet. false: this transaction earned the relay nothing.
export function receiptDecision(r, hash, { sender, pool }) {
  if (!r || lower(r.transactionHash) !== hash || !r.from || !r.to) return null;
  if (r.status === 'reverted' || lower(r.from) !== lower(sender) || lower(r.to) !== lower(pool)) return false;
  const block = typeof r.blockNumber === 'bigint' ? Number(r.blockNumber) : r.blockNumber;
  if (r.status !== 'success' || !uint(block) || !block || typeof r.gasUsed !== 'bigint' ||
      typeof r.effectiveGasPrice !== 'bigint' || r.gasUsed <= 0n || r.effectiveGasPrice < 0n) return null;
  return { hash, block, gas: r.gasUsed * r.effectiveGasPrice };
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const scheduleLater = (fn, ms) => setTimeout(fn, ms).unref?.();

export function makeReceiptBook({ summarize, apply, now = Date.now }) {
  const seen = new Map(), pending = new Map(), busy = new Set();
  let through = 0, seq = 0, scope, held, scheduled = false;

  // Synchronous with the ledger update. Compact whole blocks so an old replay cannot
  // re-enter after eviction. A receipt already pending keeps its original lower bound.
  function finish(row, result) {
    if (result && result.block > row.after) {
      apply(row, result.gas);
      if (result.block > through) seen.set(result.hash, result.block);
      if (seen.size > MAX_SEEN) {
        through = Math.min(...seen.values());
        for (const [h, block] of seen) if (block <= through) seen.delete(h);
      }
    }
    pending.delete(row.hash);
  }

  // A single, bounded retry loop per book, independent of idle cycles. Failed reads go
  // to the back so an unavailable transaction cannot starve the rest.
  function schedule(opts) {
    if (held || scheduled || !pending.size) return;
    scheduled = true;
    (opts.schedule || scheduleLater)(async () => {
      try { await sweep(opts); }
      finally { scheduled = false; schedule(opts); }
    }, 15_000);
  }

  async function sweep(opts) {
    const rows = [...pending.values()].filter((p) => !busy.has(p.hash)).slice(0, 4);
    await Promise.all(rows.map((p) => check(p, opts)));
  }

  async function check(row, opts, retry = false) {
    const { hash } = row;
    if (busy.has(hash) || pending.get(hash) !== row) return;
    if (row.replacements && now() - row.at > BROADCAST_WAIT_MS) {
      pending.delete(hash);
      opts.log?.('unconfirmed broadcast expired, check relay books');
      return;
    }
    busy.add(hash);
    try {
      const read = async () => {
        try { return receiptDecision(await opts.client.getTransactionReceipt({ hash }), hash, opts); }
        catch { return null; }
      };
      let result = await read();
      if (result === null && retry) {
        await (opts.sleep || delay)(1000);
        result = await read();
      }
      if (pending.get(hash) !== row) return; // a second caller supplied the missing receipt
      if (result === null || (!result && row.replacements?.length)) {
        pending.delete(hash);
        // A nonce refresh can leave a reverted transaction ahead of a successful
        // one. Rotate missing candidates and drop only a confirmed failure.
        if (row.replacements?.length) {
          row.hash = row.replacements.shift();
          if (result === null) row.replacements.push(hash);
        }
        pending.set(row.hash, row);
        if (retry) opts.log?.('settle receipt pending, retrying in background');
        return;
      }
      if (result && row.postedWei) {
        const amount = Number(row.postedWei) / 1e18 * await opts.price();
        if (pending.get(hash) !== row) return;
        if (usd(amount) && amount > 0) { row.feeUsd.eth = amount; row.priced = 1; }
      }
      finish(row, result);
    } catch {
      opts.log?.('settle receipt check failed, keeping it pending');
    } finally {
      busy.delete(hash);
      schedule(opts);
    }
  }

  // An individual fallback can discover the original batch by one of its other hashes.
  function find(queue, hash) {
    if (queue.has(hash)) return queue.get(hash);
    for (const p of queue.values()) if (p.replacements?.includes(hash)) return p;
  }

  // The job watcher can return a price with the receipt during either restore or a background read.
  function takePrice(prior, row) {
    if (!prior?.postedWei || !row.priced) return;
    prior.feeUsd = row.feeUsd;
    prior.priced = row.priced;
    delete prior.postedWei;
  }

  function accept(row, result, opts, defer = false) {
    const { hash } = row;
    if (seen.has(hash) || row.replacements?.some((h) => seen.has(h))) return;
    const prior = find(pending, hash);
    if (result) takePrice(prior, row);
    if (result === false && prior?.replacements?.length) return; // the sweep checks each candidate
    if (result !== null) return finish(prior || row, result);
    if (prior) return;
    if (row.replacements?.some((h) => find(pending, h))) return;
    if (pending.size >= MAX_PENDING) { opts.log?.('settle receipt backlog full, check relay books'); return; }
    pending.set(hash, row);
    if (defer) return;
    if (row.replacements) return schedule(opts);
    return check(row, opts, true);
  }

  return {
    hold(opts) { held = new Map(); scope = opts.scope; },
    resume(opts) {
      const early = held;
      held = null;
      for (const { result, ...row } of early.values()) accept({ ...row, after: through }, result, opts, true);
      if (opts.cron) return sweep(opts);
      schedule(opts);
    },
    book(jobs, txHash, opts, receipt) {
      const candidates = Array.isArray(txHash) ? [...new Set(txHash.map(lower))] : [lower(txHash)];
      const [hash, ...others] = candidates;
      if (!hash || candidates.length > MAX_CANDIDATES || candidates.some((h) => !hashOk(h) || seen.has(h)) ||
          !jobs.length || jobs.length > 32 || !opts.sender || (scope && scope !== opts.scope)) return;
      scope = opts.scope;
      const row = { hash, after: through, ...summarize(jobs) };
      if (Array.isArray(txHash)) row.replacements = others;
      const wei = jobs.length === 1 && jobs[0]?.postedWei;
      if (row.replacements && !row.priced && typeof wei === 'bigint' && wei > 0n) row.postedWei = String(wei);
      const result = receiptDecision(receipt, hash, opts);
      if (!held) return accept(row, result, opts);
      const prior = find(held, hash);
      if (result) takePrice(prior, row);
      if (prior) { if (result || (result === false && !prior.replacements?.length && !prior.result)) prior.result = result; }
      else if (held.size < MAX_PENDING) held.set(hash, { ...row, result });
      else opts.log?.('settle receipt backlog full during restore, check relay books');
    },
    snapshot() {
      if (!scope || held) return undefined;
      return { scope, seq: ++seq, through, seen: [...seen], pending: [...pending.values()].map((p) => ({
        ...p, feeUsd: { ...p.feeUsd }, ...(p.replacements ? { replacements: p.replacements.slice() } : {}),
      })) };
    },
    restore(raw) {
      const s = sanitizeReceipts(raw);
      if (!s || (scope && scope !== s.scope) || pending.size || seen.size) return false;
      ({ scope, seq, through } = s);
      for (const [h, block] of s.seen) seen.set(h, block);
      for (const p of s.pending) pending.set(p.hash, p);
      return true;
    },
  };
}
