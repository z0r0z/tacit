// Pure arithmetic for an opt-in policy. This module does not authenticate a class
// or authorize an offer; callers must independently verify every input.
const BPS = 10000n;
const MAX_AMOUNT = (1n << 64n) - 1n;
// The sealed quote encodes btcValue in 16 hex digits and evmAmount in 32.
const MAX_PAYOUT = (1n << 128n) - 1n;
const CLASSES = ['clean', 'long', 'poolExit'];

function whole(value, name, max = MAX_AMOUNT) {
  if (!(typeof value === 'bigint' || (typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value)) || (Number.isSafeInteger(value) && value >= 0))) throw new Error(`${name}: expected a non-negative integer`);
  const n = BigInt(value);
  if (n < 0n || n > max) throw new Error(`${name}: out of range`);
  return n;
}

export function validateStuckPricing(config) {
  if (!config || typeof config !== 'object' || !config.classes) throw new Error('missing class pricing');
  const classes = {};
  for (const name of CLASSES) {
    const c = config.classes[name];
    if (!c || c.haircutBps == null || c.riskBps == null || c.cost == null) throw new Error(`missing ${name} pricing`);
    const haircutBps = whole(c.haircutBps, `${name}.haircutBps`, BPS);
    const riskBps = whole(c.riskBps, `${name}.riskBps`, BPS);
    if (haircutBps + riskBps > BPS) throw new Error(`${name}: combined rate exceeds 10000 bps`);
    classes[name] = { haircutBps, riskBps, cost: whole(c.cost, `${name}.cost`) };
  }
  return { classes };
}

export function priceStuck({ amount, feeBps, flatFee, num, den, classification, config }) {
  if (!CLASSES.includes(classification)) throw new Error('unknown classification');
  const c = validateStuckPricing(config).classes[classification];
  const a = whole(amount, 'amount'), b = whole(feeBps, 'feeBps', BPS), f = whole(flatFee, 'flatFee');
  const n = whole(num, 'num', MAX_PAYOUT), d = whole(den, 'den', MAX_PAYOUT);
  if (!a || !n || !d) throw new Error('amount and rate must be positive');
  const base = a * b / BPS + f;
  const extra = (a * (c.haircutBps + c.riskBps) + BPS - 1n) / BPS + c.cost;
  const fee = base + extra;
  if (fee >= a) throw new Error('amount does not cover fee');
  const payout = (a - fee) * n / d;
  if (!payout || payout > MAX_PAYOUT) throw new Error('payout out of range');
  return { base, extra, fee, payout };
}
