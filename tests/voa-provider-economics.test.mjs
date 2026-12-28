import test from 'node:test';
import assert from 'node:assert/strict';

import {
  simulate,
  format,
  UNIT,
  COUNTS,
} from '../tools/voa-provider-economics.mjs';

test('population counts reconcile', () => {
  assert.equal(
    Object.values(COUNTS).reduce((a, b) => a + b, 0n),
    3922n
  );
});

test('zero bridges preserve initial capital', () => {
  const r = simulate({ bridges: 0 });
  assert.equal(r.btc, 0n);
  assert.equal(r.eth, r.initial);
  assert.equal(r.received, 0n);
  assert.equal(r.returned, 0n);
});

test('capital conservation across all baseline scenarios', () => {
  for (const bridges of [10, 100, 500]) {
    for (const strandedWeight of [1n, 2n, 5n]) {
      for (const successor of [false, true]) {
        const r = simulate({
          bridges, strandedWeight, successor,
        });

        assert.equal(r.completed, bridges);
        assert.equal(r.btc + r.eth, r.initial);
        assert.equal(r.received, r.returned + r.btc);
        assert.equal(r.eth, r.initial - r.paid + r.returned);
      }
    }
  }
});

test('successor restores liquidity without creating TAC', () => {
  for (const strandedWeight of [1n, 2n, 5n]) {
    const a = simulate({
      bridges: 500, strandedWeight,
    });
    const b = simulate({
      bridges: 500, strandedWeight, successor: true,
    });

    assert.ok(b.btc < a.btc);
    assert.equal(b.eth - a.eth, a.btc - b.btc);
    assert.equal(a.total, b.total);
  }
});

test('baseline reproduces historical note-share projection', () => {
  const r = simulate({ bridges: 500 });
  assert.equal(format(r.btc), '4691.48393675');

  const s = simulate({
    bridges: 500, successor: true,
  });
  assert.equal(format(s.btc), '3046.91483936');
});

test('unequal note values remain bounded by receipts', () => {
  for (const strandedWeight of [2n, 5n, 1000000n]) {
    const r = simulate({
      bridges: 500, strandedWeight,
    });
    assert.ok(r.btc <= r.received);
    assert.ok(r.eth >= 0n);
    assert.equal(r.total, r.initial);
  }
});

test('insufficient initial liquidity prevents settlement', () => {
  const r = simulate({
    bridges: 10,
    initial: 99n * UNIT,
  });

  assert.equal(r.completed, 0);
  assert.equal(r.received, 0n);
  assert.equal(r.eth, r.initial);
});

test('liquidity exhaustion never creates negative balances', () => {
  const r = simulate({
    bridges: 500,
    initial: 200n * UNIT,
  });

  assert.ok(r.completed > 0);
  assert.ok(r.completed < 500);
  assert.ok(r.eth >= 0n);
  assert.equal(r.total, r.initial);
});

test('successor improves settlement capacity under scarcity', () => {
  const args = {
    bridges: 500,
    initial: 200n * UNIT,
  };

  const a = simulate(args);
  const b = simulate({ ...args, successor: true });

  assert.ok(b.completed > a.completed);
});

test('fees reconcile with provider capital', () => {
  for (const feeBps of [25n, 100n, 500n]) {
    for (const successor of [false, true]) {
      const r = simulate({
        bridges: 500, feeBps, successor,
      });

      assert.equal(r.received - r.paid, r.fees);
      assert.equal(r.total, r.initial + r.fees);
      assert.equal(r.received, r.returned + r.btc);
    }
  }
});

test('invalid simulation parameters are rejected', () => {
  for (const args of [
    { bridges: -1 },
    { bridges: 1.5 },
    { amount: 0n },
    { initial: -1n },
    { feeBps: -1n },
    { feeBps: 10001n },
    { strandedWeight: 0n },
  ]) {
    assert.throws(() =>
      simulate({ bridges: 10, ...args })
    );
  }
});

test('rounding preserves exact base-unit conservation', () => {
  const r = simulate({
    bridges: 500,
    amount: UNIT + 1n,
    feeBps: 37n,
    strandedWeight: 3n,
  });

  assert.equal(r.total, r.initial + r.fees);
  assert.equal(r.received, r.returned + r.btc);
});
