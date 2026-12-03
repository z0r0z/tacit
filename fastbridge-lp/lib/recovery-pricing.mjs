const CLASSES = ['long', 'pool-exit'];
const BPS = 10_000n;

function integer(value, field, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${field} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function units(value, field, signed = false) {
  const format = signed ? /^(?:0|-?[1-9]\d{0,29})$/ : /^[1-9]\d{0,29}$/;
  if (typeof value !== 'string' || !format.test(value)) {
    throw new Error(`${field} must be a decimal string in pool units`);
  }
  return BigInt(value);
}

// Use closed lots of the same or larger size. Charging against the whole loss
// from a larger lot avoids scaling away its fixed execution costs.
export function recoveryPricing(input, quoteUnits, now = Math.floor(Date.now() / 1000)) {
  const amount = units(quoteUnits, 'quoteUnits');
  integer(now, 'now', 1, Number.MAX_SAFE_INTEGER - 1);
  if (!Array.isArray(input?.receipts)) throw new Error('receipts must be an array');
  const { receipts, policy } = input;
  const maxAgeSecs = integer(policy?.maxAgeSecs, 'maxAgeSecs', 1, Number.MAX_SAFE_INTEGER - now);
  const minReceipts = integer(policy?.minReceipts, 'minReceipts', 2, Number.MAX_SAFE_INTEGER);
  const marginBps = integer(policy?.marginBps, 'marginBps', 0, 9999);
  const maxBps = integer(policy?.maxBps, 'maxBps', 1, 9999);
  const ids = new Set();
  const samples = Object.fromEntries(CLASSES.map((kind) => [kind, { count: 0, worstLoss: 0n, oldest: now }]));

  for (const [index, receipt] of receipts.entries()) {
    const row = `receipts[${index}]`;
    const { id, closedAt, kind, originalUnits, netRecoveredUnits } = receipt ?? {};
    if (typeof id !== 'string' || !id || id.trim() !== id || ids.has(id)) throw new Error(`${row}.id must be unique and nonempty without surrounding whitespace`);
    if (!CLASSES.includes(kind)) throw new Error(`${row}.kind must be long or pool-exit`);
    ids.add(id);
    const face = units(originalUnits, `${row}.originalUnits`);
    const recovered = units(netRecoveredUnits, `${row}.netRecoveredUnits`, true);
    integer(closedAt, `${row}.closedAt`, 1, Number.MAX_SAFE_INTEGER);
    if (closedAt > now || now - closedAt >= maxAgeSecs || face < amount || face > 2n * amount) continue;
    const sample = samples[kind], loss = face - recovered;
    sample.count++;
    if (loss > sample.worstLoss) sample.worstLoss = loss;
    sample.oldest = Math.min(sample.oldest, closedAt);
  }

  const byClass = Object.fromEntries(CLASSES.map((kind) => {
    const { count, worstLoss, oldest } = samples[kind];
    if (count < minReceipts) return [kind, { status: 'insufficient-evidence', receipts: count }];
    const required = (worstLoss * BPS + amount - 1n) / amount + BigInt(marginBps);
    const details = { receipts: count, worstLossUnits: String(worstLoss), requiredBps: String(required) };
    if (required > BigInt(maxBps)) return [kind, { status: 'above-cap', ...details }];
    // Expiring at the first sample keeps the recommendation valid for the full
    // evidence set used here. A fresh run can recommend a different rate.
    const expiresAt = oldest + maxAgeSecs;
    return [kind, { status: 'ready', ...details, expiresAt }];
  }));

  const classes = Object.values(byClass);
  const ready = classes.every((entry) => entry.status === 'ready');
  return {
    quoteUnits,
    byClass,
    // Existing clients support one surcharge for both stuck classes.
    lineageBps: ready ? Math.max(1, ...classes.map((entry) => Number(entry.requiredBps))) : null,
    expiresAt: ready ? Math.min(...classes.map((entry) => entry.expiresAt)) : null,
  };
}

// A mixed lock needs supporting evidence for both stuck classes.
export function recoveryTerms(report, kind) {
  if (kind === 'clean') return { bps: 0, expiresAt: null };
  if (kind === 'mixed') {
    return report.lineageBps === null ? null : { bps: report.lineageBps, expiresAt: report.expiresAt };
  }
  if (!CLASSES.includes(kind)) return null;
  const entry = report.byClass[kind];
  return entry.status === 'ready' ? { bps: Math.max(1, Number(entry.requiredBps)), expiresAt: entry.expiresAt } : null;
}
