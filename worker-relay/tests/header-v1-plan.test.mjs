// The V1 header feeder (src/header-relay.js with HEADER_PLAIN unset) decides what it always decided. Each case gives the whole cycle
// the same inputs (the relay's tip, Bitcoin's tip, the reflection's height, gas, the wallet) through a stand-in for everything it
// talks to (helpers/header-world.mjs), under the live lane's settings, and checks what it said and what it sent, to the fee.
//
// The figures below were recorded from the file as it stood before plain mode was added. To check any other copy against them:
//   git show <commit>:worker-relay/src/header-relay.js > src/header-relay.orig.js
//   FEEDER_FILE=../src/header-relay.orig.js node --test tests/header-v1-plan.test.mjs
//
//   node --test tests/header-v1-plan.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorld, logged } from './helpers/header-world.mjs';

const w = await startWorld();
delete process.env.HEADER_PLAIN;
Object.assign(process.env, w.env, {
  WORKER_BASE: w.base, BOX_TOKEN: 'x', HEADER_TIP_WAIT_MS: '300',
  // the lane's header settings (render.yaml, tacit-eth-state)
  HEADER_RELAY_LEAD: '110', HEADER_RELAY_MAX_BATCH: '16', HEADER_RELAY_MIN_BATCH: '16', HEADER_RELAY_MAX_STALE_BLOCKS: '144', HEADER_MAX_GAS_GWEI: '0.3',
});
const { headerCycle } = await import(process.env.FEEDER_FILE || '../src/header-relay.js');
after(() => w.close());

const GWEI = 1_000_000_000n;
// One cycle from the state `set` describes → what it returned, what it logged (the explorer stand-in's own notes left out, transaction
// hashes blanked) and the transactions it sent.
async function cycle(set) {
  w.set(set);
  const { result, lines } = await logged(() => headerCycle());
  return {
    worked: result,
    lines: lines.filter((l) => !l.startsWith('block page')).map((l) => l.replace(/tx=0x[0-9a-f]{64}/, 'tx=…')),
    sent: w.sent.map((s) => ({ from: s.from, to: s.to, tip: s.tip, feeCap: s.feeCap, gas: s.gas })),
  };
}
// the cheap offer (the 10th-percentile tip) under a fee cap of 1.5 x the base fee, and the estimate padded by a quarter
const sent = (from, to) => ({ from, to, tip: 1_000_000n, feeCap: 76_000_000n, gas: ((150_000n + BigInt(to - from + 1) * 111_000n) * 125n) / 100n });

test('the target is the reflection height plus the lead, not Bitcoin\'s tip', async () => {
  assert.deepEqual(await cycle({ btcTip: 1300, reflection: 900 }), {
    worked: true,
    lines: [
      'base fee 0.050 gwei (waited long enough; recent norm 0.050 gwei)',
      'advancing relay 1001..1010 (btc=1300 refl=900 lead-cap=1010)',
      'relay advanced to 1010 tx=…',
    ],
    sent: [sent(1001, 1010)],
  });
});

test('a relay already at its lead over the reflection sends nothing', async () => {
  assert.deepEqual(await cycle({ btcTip: 1300, reflection: 880 }), { worked: false, lines: ['relay current (tip=1000 btc=1300 refl=880)'], sent: [] });
});

test('dear gas: a short batch waits for the minimum batch', async () => {
  assert.deepEqual(await cycle({ btcTip: 1300, reflection: 900, baseFee: 2n * GWEI, historyBaseFee: 50_000_000n }), {
    worked: false, lines: ['batching: 10 of 16 headers pending — waiting (tip=1000 btc=1300)'], sent: [],
  });
});

test('dear gas: a full batch holds for a cheaper block', async () => {
  assert.deepEqual(await cycle({ btcTip: 1300, reflection: 906, baseFee: 2n * GWEI, historyBaseFee: 50_000_000n }), {
    worked: false,
    lines: ['gas 2.00 gwei is over the 0.300 gwei bar (HEADER_MAX_GAS_GWEI) — holding 16 headers for a cheaper block and go within 5 h at the latest (the 8 h bound); the relay wallet holds 1.0000 ETH and sending them costs about 0.0058 ETH (tip=1000 btc=1300)'],
    sent: [],
  });
});

test('reflection height unknown: follows the explorer tip less two, one batch at a time', async () => {
  assert.deepEqual(await cycle({ btcTip: 1300, reflection: null }), {
    worked: true,
    lines: [
      'reflection height unavailable (/reflection/state) — following the explorer tip. relay tip=1000',
      'advancing relay 1001..1016 (btc=1300 refl=? lead-cap=1298)',
      'relay advanced to 1016 tx=…',
    ],
    sent: [sent(1001, 1016)],
  });
});

test('a thin wallet keeps its reserve for settles and attests and sends what is left', async () => {
  assert.deepEqual(await cycle({ btcTip: 1300, reflection: 900, balance: 200_000_000_000_000n }), {
    worked: true,
    lines: [
      'relay wallet holds 0.0002 ETH (0.0002 kept for settles and attests), enough for 2 of 10 headers at today\'s gas',
      'base fee 0.050 gwei (waited long enough; recent norm 0.050 gwei)',
      'advancing relay 1001..1002 (btc=1300 refl=900 lead-cap=1010)',
      'relay advanced to 1002 tx=…',
    ],
    sent: [sent(1001, 1002)],
  });
});

test('a wallet under its reserve waits for a top-up', async () => {
  assert.deepEqual(await cycle({ btcTip: 1300, reflection: 900, balance: GWEI }), {
    worked: false,
    lines: ['relay wallet holds 0.0000 ETH and keeps 0.0002 for settles and attests; one header costs about 0.0000 ETH at today\'s gas — waiting for a top-up (tip=1000 btc=1300)'],
    sent: [],
  });
});

test('a tip on an abandoned branch is restored past the lead', async () => {
  const r = await cycle({ btcTip: 1300, reflection: 880, branch: { fork: 995, tip: 1000 } });
  assert.deepEqual(r, {
    worked: true,
    lines: [
      'relay tip is on an abandoned branch (5 blocks past 995) — continuing the canonical chain from 995',
      'advancing relay 996..1001 (btc=1300 refl=880 lead-cap=990)',
      'relay advanced to 1001 tx=…',
    ],
    sent: [sent(996, 1001)],
  });
  assert.equal(w.relayTip().height, 1001);
});

test('it read the V1 state it paces against and never the plain mode\'s reads', () => {
  // the last case's requests: the reflection height and the pool's demand are asked, fedUntil and quarantineEnd are not
  assert.ok(w.asked.includes('GET /reflection/state') && w.asked.includes('eth_getLogs'));
  assert.ok(!w.asked.some((a) => /fedUntil|quarantineEnd/.test(a)));
});
