// Opt-in TAC-only recovery pricing. Amounts are pool units (1e-8 TAC), never floats.
// A haircut is an operator assumption about liquidation, NOT a promise that stuck notes bridge home.
const BPS = 10000n;
const CLASSES = ['clean', 'long', 'pool'];
const integer = (x, name) => {
  if (!(typeof x === 'bigint' || (typeof x === 'number' && Number.isSafeInteger(x)) || (typeof x === 'string' && /^(0|[1-9][0-9]*)$/.test(x)))) throw new Error('lineage pricing: invalid ' + name);
  const n = BigInt(x);
  if (n < 0n) throw new Error('lineage pricing: negative ' + name);
  return n;
};
const ceilBps = (a, b) => (a * b + BPS - 1n) / BPS;

// Classify the CONFIRMED LOCK OUTPUT, not client hints or only its parents. Taking it and burning it add two transfers.
export function recoveryClass(v) {
  if (!v || v.state === 'unread') return null;
  if (v.state === 'tracked') return 'clean';
  if (v.state === 'traced') return Number.isSafeInteger(v.hops) && v.hops >= 0 ? (v.hops + 2 <= 256 ? 'clean' : 'long') : null;
  if (v.state === 'long') return 'long';
  // The existing reader's "shielded" includes 0x6c/0x6d, and "pool" includes AMM/farm leaves. Price both as pool-origin risk.
  if (v.state === 'unprovable' && (v.through === 'shielded' || v.through === 'pool')) return 'pool';
  return null; // arrived, other and future classifications must not be mistaken for proven pool exits
}

export function makeLineagePricing(config, vet) {
  if (!config || typeof config !== 'object' || typeof vet !== 'function') throw new Error('lineage pricing: config and lineage reader required');
  const haircut = {};
  for (const key of Object.keys(config.haircutBps || {})) if (!CLASSES.includes(key)) throw new Error('lineage pricing: unknown class ' + key);
  for (const c of CLASSES) {
    const x = config.haircutBps?.[c];
    if (x == null) continue; // no configured recovery floor => do not take this class
    const n = integer(x, c + ' haircut');
    if (n > BPS) throw new Error('lineage pricing: haircut above 10000 bps');
    haircut[c] = n;
  }
  const allowed = Object.keys(haircut);
  if (!allowed.length) throw new Error('lineage pricing: no enabled classes');
  const cost = integer(config.costUnits, 'costUnits');
  const margin = integer(config.marginBps, 'marginBps');
  if (margin >= BPS) throw new Error('lineage pricing: invalid margin');
  const worst = allowed.reduce((m, c) => haircut[c] > m ? haircut[c] : m, 0n);
  for (const c of allowed) if (haircut[c] + margin > BPS) throw new Error('lineage pricing: haircut plus margin exceeds 10000 bps');
  // An aggregate ceiling plus one guard unit covers BOTH individual ceilings while keeping payout monotone for capacity search.
  const limit = (amount, h) => { const a = integer(amount, 'amount'); return a - ceilBps(a, h + margin) - cost - (h > 0n && margin > 0n ? 1n : 0n); };
  const maxPayout = (amount, requestedClass) => {
    if (requestedClass != null && (!CLASSES.includes(requestedClass) || haircut[requestedClass] == null)) throw Object.assign(new Error('lineage pricing: class not enabled'), { status: 400 });
    return limit(amount, requestedClass == null ? worst : haircut[requestedClass]);
  };
  async function admit({ offer }) {
    let point, value, payout;
    try {
      point = { txid: offer.btc.txid, vout: offer.btc.vout };
      value = integer(offer.btc.value, 'value'); payout = integer(offer.evm.amount, 'payout');
      if (!/^[0-9a-f]{64}$/.test(point.txid) || !Number.isInteger(point.vout) || point.vout < 0) throw new Error('point');
    } catch { return { why: 'lineage pricing: malformed TAC lock' }; }
    let verdict;
    try { const m = await vet([point]); verdict = m.get(point.txid + ':' + point.vout); }
    catch { return { why: 'lineage pricing: cannot read the lock history now', retry: true }; }
    const kind = recoveryClass(verdict);
    if (!kind) return { why: 'lineage pricing: unknown or unsupported lock history', retry: !verdict || verdict.state === 'unread' };
    if (haircut[kind] == null) return { why: 'lineage pricing: no recovery floor configured for ' + kind };
    // A budget-capped walk can hide a pool ancestor. Do not give it the cheaper long-history rate.
    let h = haircut[kind];
    if (verdict.state === 'long') {
      if (haircut.pool == null) return { why: 'lineage pricing: capped history needs a pool-origin recovery floor too' };
      if (h < haircut.pool) h = haircut.pool;
    }
    if (payout <= 0n || payout > limit(value, h)) return { why: 'lineage pricing: payout exceeds the ' + kind + ' recovery floor after cost and margin' };
    return null;
  }
  const advertised = (baseBps, baseFlat) => {
    const b = integer(baseBps ?? 0, 'base fee'), f = integer(baseFlat ?? 0, 'base flat fee');
    return { feeBps: Number(b > worst + margin ? b : worst + margin), flatFee: String((f > cost ? f : cost) + 2n) };
  };
  return { maxPayout, admit, advertised, anyTac: CLASSES.every(c => haircut[c] != null),
    view: () => ({ haircutBps: Object.fromEntries(allowed.map(c => [c, Number(haircut[c])])), costUnits: String(cost), marginBps: Number(margin), quoteHaircutBps: Number(worst) }) };
}
