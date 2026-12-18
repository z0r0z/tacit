const BPS = 10_000n;
const STUCK = new Set(['long-history', 'pool-exit']);
const validAmount = (value) => typeof value === 'bigint' && value >= 0n;
const validBps = (value) => Number.isInteger(value) && value >= 0 && value <= 10_000;

function ceilBps(amount, rate) {
  return (amount * BigInt(rate) + BPS - 1n) / BPS;
}

// Amounts share one smallest unit. "bid" is an executable recovery bid
// supplied by the caller, net of venue charges except for fixedCost.
export function priceStuckTac({
  amount, classes, exposure, exposureCap, bids = {}, now, fixedCost = 0n,
  reserveBps = 0, maxFeeBps = 0,
}) {
  if (!validAmount(amount) || amount === 0n || !Array.isArray(classes) || !classes.length ||
      !classes.every((kind) => kind === 'clean' || STUCK.has(kind))) {
    return { accepted: false, reason: 'invalid or unverified lineage' };
  }

  const stuckClasses = [...new Set(classes.filter((kind) => STUCK.has(kind)))];
  if (!stuckClasses.length) return { accepted: true, extraFee: 0n, reservation: 0n };

  if (!validAmount(exposure) || !validAmount(exposureCap) || exposure + amount > exposureCap) {
    return { accepted: false, reason: 'stuck inventory cap' };
  }
  if (!validAmount(fixedCost) || !validBps(reserveBps) || !validBps(maxFeeBps) ||
      maxFeeBps === 0 || !Number.isSafeInteger(now)) {
    return { accepted: false, reason: 'invalid recovery policy' };
  }

  let worstHaircutBps = 0;
  for (const kind of stuckClasses) {
    const bid = bids[kind];
    if (!bid || !validBps(bid.haircutBps) || !validAmount(bid.capacity) ||
        bid.capacity < exposure + amount || !Number.isSafeInteger(bid.expiresAt) || bid.expiresAt <= now) {
      return { accepted: false, reason: 'recovery bid missing, expired or too small' };
    }
    worstHaircutBps = Math.max(worstHaircutBps, bid.haircutBps);
  }

  const extraFee = ceilBps(amount, worstHaircutBps + reserveBps) + fixedCost;
  if (extraFee >= amount || extraFee * BPS > amount * BigInt(maxFeeBps)) {
    return { accepted: false, reason: 'recovery exceeds fee ceiling' };
  }
  return { accepted: true, extraFee, reservation: amount };
}

// An accepted swap consumes the budget until it refunds before delivering TAC,
// or the operator reconciles its recovered inventory.
export function stuckTacExposure(records, reconciled) {
  return records.reduce((sum, record) => {
    if (record.stuckTacExposure == null || reconciled.has(record.id) || record.phase === 'refunded') return sum;
    return sum + BigInt(record.stuckTacExposure);
  }, 0n);
}

export function makeStuckTacPolicy(config, { vet, now }) {
  const bids = Object.fromEntries([...STUCK].filter((kind) => config.bids?.[kind]).map((kind) => {
    const bid = config.bids[kind];
    return [kind, { ...bid, capacity: BigInt(bid.capacity) }];
  }));
  const common = {
    bids, exposureCap: BigInt(config.exposureCap), maxFeeBps: config.maxFeeBps,
    fixedCost: BigInt(config.fixedCost ?? 0), reserveBps: config.reserveBps ?? 0,
  };
  const existing = BigInt(config.existingExposure ?? 0);
  if (!validAmount(existing) || !validAmount(common.exposureCap) ||
      !validBps(common.maxFeeBps) || common.maxFeeBps === 0 || !Object.keys(bids).length) {
    throw new Error('configure a positive fee ceiling, an exposure cap and at least one TAC recovery bid');
  }

  return {
    maxFeeBps: common.maxFeeBps,
    reconciled: new Set(config.reconciledSwapIds ?? []),
    quote: (amount) => priceStuckTac({
      ...common, amount, classes: Object.keys(bids), exposure: existing, now: now(),
    }),
    async screen(inputs, quote, exposure) {
      const verdicts = await vet(inputs);
      const classes = inputs.map(({ txid, vout }) => {
        const verdict = verdicts.get(`${txid}:${vout}`);
        if (verdict?.state === 'traced' || verdict?.state === 'tracked') return 'clean';
        if (verdict?.state === 'long') return 'long-history';
        if (verdict?.state === 'unprovable' && verdict.through === 'shielded') return 'pool-exit';
        return verdict?.state === 'unprovable' ? 'unknown' : 'unread';
      });
      if (classes.includes('unread')) return { why: 'the history of a note could not be read just now', retry: true };
      const amount = BigInt(quote.btcValue);
      // A surcharged quote consumes its full reservation even if the actual
      // inputs are clean. This keeps accounting conservative across restarts.
      if (quote.stuckTacFee != null && existing + exposure + amount > common.exposureCap) {
        return { why: 'stuck inventory cap' };
      }
      const result = priceStuckTac({ ...common, amount, classes, exposure: existing + exposure, now: now() });
      if (!result.accepted) return { why: result.reason };
      if (result.reservation && (quote.stuckTacFee == null || BigInt(quote.stuckTacFee) < result.extraFee)) {
        return { why: 'the quote does not cover recovery for these notes' };
      }
      return null;
    },
  };
}
