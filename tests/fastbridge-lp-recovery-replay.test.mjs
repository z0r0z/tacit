// Run with Node 22: node --test tests/fastbridge-lp-recovery-replay.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeQuoter } from '../fastbridge-lp/lib/pricing.mjs';
import { recoveryPricing, recoveryTerms } from '../fastbridge-lp/lib/recovery-pricing.mjs';

const TAC = 100_000_000n;
const START = 1_800_000_000;
const LOT = 100n * TAC;
const policy = { maxAgeSecs: 3600, minReceipts: 2, marginBps: 50, maxBps: 450 };
const requests = ['clean', 'long', 'pool-exit', 'pool-exit', 'long', 'clean', 'pool-exit', 'long', 'pool-exit', 'long'];
const recoveredTac = { clean: 100, long: 99, 'pool-exit': 97 };

function closedLot(id, kind, recoveredTac, closedAt) {
  return { id, kind, originalUnits: String(LOT), netRecoveredUnits: String(BigInt(recoveredTac) * TAC), closedAt };
}

const seed = [
  closedLot('seed-1', 'long', 100, START - 240), closedLot('seed-2', 'long', 99, START - 180),
  closedLot('seed-3', 'pool-exit', 98, START - 120), closedLot('seed-4', 'pool-exit', 97, START - 60),
];

// One 100-TAC request each minute, settling 150 seconds after acceptance. A
// pending lot is held at face on Bitcoin; its proceeds enter lendable inventory
// and the calibration sample together, at the scheduled time of settlement.
function replay({ calibrated, writeOffFourth = false, initialReceipts = seed }) {
  let lendable = 10_000n * TAC;
  let accepted = 0;
  const receipts = [...initialReceipts], pending = [], history = [];
  function settleThrough(at) {
    while (pending.length && pending[0].closedAt <= at) {
      const receipt = pending.shift();
      lendable += BigInt(receipt.netRecoveredUnits);
      if (receipt.kind !== 'clean') receipts.push(receipt);
    }
  }
  for (const [index, kind] of requests.entries()) {
    const n = index + 1, at = START + index * 60;
    settleThrough(at);
    const terms = calibrated ? recoveryTerms(recoveryPricing({ policy, receipts }, String(LOT), at), kind) : { bps: 0 };
    const surcharge = terms?.bps ?? null;
    if (surcharge !== null) {
      const quoter = makeQuoter({ now: () => at, params: { minAmount: LOT, maxAmount: LOT, feeBps: 30, lineageBps: surcharge } });
      const { evmAmount } = quoter.price(LOT, { lineage: surcharge > 0 });
      assert.ok(lendable >= evmAmount);
      lendable -= evmAmount;
      accepted++;
      const recovered = writeOffFourth && n === 4 ? 0 : recoveredTac[kind];
      pending.push(closedLot('lot-' + n, kind, recovered, at + 150));
    }
    history.push({ n, accepted, surcharge, lendable, pendingFace: BigInt(pending.length) * LOT });
  }
  settleThrough(Infinity);
  return { history, accepted, endLendable: lendable };
}

for (const writeOffFourth of [false, true]) {
  test(writeOffFourth ? 'a closed write-off halts later offers' : 'stable recoveries fund ten accepted swaps', () => {
    const plain = replay({ calibrated: false, writeOffFourth });
    const priced = replay({ calibrated: true, writeOffFourth });
    for (const [mode, result] of [['base', plain], ['calibrated', priced]]) {
      const last = result.history.at(-1);
      console.log(mode, JSON.stringify({
        requests: last.n, accepted: last.accepted, declined: last.n - last.accepted,
        lendableAtLastQuoteTac: Number(last.lendable) / Number(TAC), pendingFaceTac: Number(last.pendingFace) / Number(TAC),
        lendableAfterSettlementTac: Number(result.endLendable) / Number(TAC),
      }));
    }
    assert.equal(plain.accepted, 10);
    assert.equal(plain.history.at(-1).pendingFace, 300n * TAC);
    assert.equal(plain.history.at(-1).lendable, (writeOffFourth ? 9595n : 9692n) * TAC);
    assert.equal(plain.endLendable, (writeOffFourth ? 9890n : 9987n) * TAC);
    if (writeOffFourth) {
      assert.deepEqual(priced.history.map((h) => h.surcharge), [0, 150, 350, 350, 150, 0, null, 150, null, 150]);
      assert.equal(priced.accepted, 8);
      assert.equal(priced.history.at(-1).pendingFace, 200n * TAC);
      assert.equal(priced.endLendable, 99084n * TAC / 10n);
      assert.equal(priced.history.at(-1).lendable, 97104n * TAC / 10n);
    } else {
      assert.equal(priced.accepted, 10);
      assert.equal(priced.history.at(-1).pendingFace, 300n * TAC);
      assert.equal(priced.history.at(-1).lendable, 9712n * TAC);
      assert.equal(priced.endLendable, 10007n * TAC);
    }
  });
}

test('a cold start can accept clean TAC but cannot learn from the risky requests it declined', () => {
  const priced = replay({ calibrated: true, initialReceipts: [] });
  assert.equal(priced.accepted, 2);
  assert.equal(priced.endLendable, 100006n * TAC / 10n);
});
