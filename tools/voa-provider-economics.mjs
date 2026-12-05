// Illustrative provider balance sheet, not live inventory.
// Population counts: docs/STUCK-TAC-VOA.md section 9.
// All monetary arithmetic uses integer TAC base units.

export const UNIT = 100000000n;

export const COUNTS = Object.freeze({
  bridgeable: 3554n,
  recoverable: 129n,
  stranded: 239n,
});

export function simulate({
  bridges,
  amount = 100n * UNIT,
  initial = 50000n * UNIT,
  feeBps = 0n,
  strandedWeight = 1n,
  successor = false,
}) {
  if (!Number.isSafeInteger(bridges) || bridges < 0 ||
      amount <= 0n || initial < 0n ||
      feeBps < 0n || feeBps > 10000n ||
      strandedWeight <= 0n) {
    throw new Error('invalid simulation parameters');
  }

  const totalWeight = COUNTS.bridgeable +
    (COUNTS.recoverable + COUNTS.stranded) * strandedWeight;

  let eth = initial;
  let btc = 0n;
  let received = 0n;
  let paid = 0n;
  let returned = 0n;
  let fees = 0n;
  let completed = 0;

  for (let i = 0; i < bridges; i++) {
    const fee = amount * feeBps / 10000n;
    const payout = amount - fee;

    if (eth < payout) break;

    eth -= payout;
    paid += payout;
    received += amount;
    fees += fee;

    // Expected-value allocation, not an actual UTXO split.
    const recoverable =
      received * COUNTS.recoverable *
      strandedWeight / totalWeight;

    const stranded =
      received * COUNTS.stranded *
      strandedWeight / totalWeight;

    const nextBtc =
      stranded + (successor ? 0n : recoverable);

    const rebalance = btc + amount - nextBtc;

    if (rebalance < 0n) {
      throw new Error('negative rebalance');
    }

    btc = nextBtc;
    eth += rebalance;
    returned += rebalance;
    completed++;

    if (btc + eth !== initial + fees) {
      throw new Error('capital conservation violated');
    }
  }

  return {
    requested: bridges,
    completed,
    initial,
    received,
    paid,
    returned,
    fees,
    btc,
    eth,
    total: btc + eth,
  };
}

export function format(value) {
  return `${value / UNIT}.${(
    value % UNIT
  ).toString().padStart(8, '0')}`;
}

if (process.argv[1] &&
    import.meta.url ===
      new URL(process.argv[1], 'file:').href) {
  for (const strandedWeight of [1n, 2n, 5n]) {
    for (const bridges of [10, 100, 500]) {
      for (const successor of [false, true]) {
        const result = simulate({
          bridges,
          strandedWeight,
          successor,
        });

        console.log(JSON.stringify({
          model: successor ? 'successor' : 'today',
          strandedWeight: strandedWeight.toString(),
          ...result,
        }, (_, v) =>
          typeof v === 'bigint' ? format(v) : v
        ));
      }
    }
  }
}
