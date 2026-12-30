// The plain header feeder (src/header-relay.js with HEADER_PLAIN=1, rules in src/lib/header-plain.js): one relay fed to Bitcoin's tip.
// First the rules on their own, then the whole cycle against a stand-in for the relay, the explorer and the alert webhook
// (helpers/header-world.mjs): a backlog goes out batch after batch up to the tip, an idle cycle sends nothing, a tip on an abandoned
// branch is restored, a wallet that cannot pay waits and alerts, and fed time under an hour or a running quarantine raises the alert.
//
//   node --test tests/header-plain.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { planPlainAdvance, fedHealth, plainTips, FED_LOW_MIN } from '../src/lib/header-plain.js';
import { raised } from '../src/lib/patient-send.js';
import { startWorld, logged, RELAY } from './helpers/header-world.mjs';

const GWEI = 1_000_000_000n;

// ── the rules ──
test('plan: every header up to Bitcoin\'s tip itself, a batch at a time', () => {
  assert.deepEqual(planPlainAdvance({ base: 1000, btcTip: 1000, maxBatch: 16 }), { action: 'idle' });
  assert.deepEqual(planPlainAdvance({ base: 1000, btcTip: 998, maxBatch: 16 }), { action: 'idle' });
  assert.deepEqual(planPlainAdvance({ base: 1000, btcTip: 1001, maxBatch: 16 }), { action: 'advance', from: 1001, to: 1001 }, 'one new block goes at once');
  assert.deepEqual(planPlainAdvance({ base: 1000, btcTip: 1005, maxBatch: 16 }), { action: 'advance', from: 1001, to: 1005 }, 'to the tip, none held back');
  assert.deepEqual(planPlainAdvance({ base: 1000, btcTip: 1200, maxBatch: 16 }), { action: 'advance', from: 1001, to: 1016 }, 'a backlog is cut to the batch');
  assert.deepEqual(planPlainAdvance({ base: 1016, btcTip: 1200, maxBatch: 16 }), { action: 'advance', from: 1017, to: 1032 }, 'and carries on from where it stopped');
  assert.deepEqual(planPlainAdvance({ base: 1000, btcTip: 1003, maxBatch: 0 }), { action: 'advance', from: 1001, to: 1001 }, 'a batch is never empty');
});

test('plan: nothing waits for a batch, for gas or for staleness', () => {
  // the inputs that make the V1 plan wait are not inputs here
  const p = planPlainAdvance({ base: 1000, btcTip: 1001, maxBatch: 16, minBatch: 16, gasDear: true, maxStale: 144 });
  assert.deepEqual(p, { action: 'advance', from: 1001, to: 1001 });
});

test('plan: a held batch goes when it is full, or when fed time gets low', () => {
  const at = (pending, fedMinutes, extra = {}) => planPlainAdvance({ base: 1000, btcTip: 1000 + pending, maxBatch: 16, holdBatch: 6, fedMinutes, ...extra });
  assert.deepEqual(at(1, 180), { action: 'hold', pending: 1, want: 6 });
  assert.deepEqual(at(5, 91), { action: 'hold', pending: 5, want: 6 });
  assert.deepEqual(at(6, 180), { action: 'advance', from: 1001, to: 1006 });
  assert.deepEqual(at(1, 90), { action: 'advance', from: 1001, to: 1001 }, 'at the floor nothing is held');
  assert.deepEqual(at(2, -5), { action: 'advance', from: 1001, to: 1002 }, 'nor after it has run out');
  assert.deepEqual(at(1, undefined), { action: 'advance', from: 1001, to: 1001 }, 'nor when fed time is unknown');
  assert.equal(at(1, 61, { floorMin: 0 }).action, 'hold');
  assert.equal(at(1, 60, { floorMin: 0 }).action, 'advance', 'the floor is never under the alert');
  assert.equal(at(3, 180, { maxBatch: 3 }).action, 'advance', 'a batch is never larger than one transaction takes');
  assert.deepEqual(at(0, 10), { action: 'idle' });
});

test('fed time: fine at an hour or more, an alert under it, another once it has run out', () => {
  const at = (minutes, q = 0) => fedHealth({ fedUntil: 1_000_000n + BigInt(Math.round(minutes * 60)), quarantineEnd: q ? 5_000n + BigInt(q) : 0n, blockTime: 1_000_000n, blockNumber: 5_000n });
  assert.equal(FED_LOW_MIN, 60);
  assert.deepEqual(at(180), { minutes: 180, quarantine: 0, note: 'fed for 180 more min', alert: null });
  assert.equal(at(60).alert, null, 'exactly an hour is not under an hour');
  const low = at(59.5);
  assert.equal(low.minutes, 59);
  assert.equal(low.alert.key, 'low');
  assert.match(low.alert.text, /fed time is down to 59 min, under 60/);
  const out = at(-12);
  assert.equal(out.minutes, -12);
  assert.equal(out.alert.key, 'out');
  assert.match(out.alert.text, /fed time ran out 12 min ago: the next tip change starts a quarantine of 7,200 Ethereum blocks/);
  assert.equal(out.note, 'fed time ran out 12 min ago');
  assert.equal(at(0).alert.key, 'out', 'at zero it has run out');
});

test('fed time: a running quarantine is an alert of its own, and is said beside the fed time', () => {
  const h = fedHealth({ fedUntil: 1_010_800n, quarantineEnd: 8_000n, blockTime: 1_000_000n, blockNumber: 5_000n });
  assert.equal(h.quarantine, 3000);
  assert.equal(h.alert.key, 'quarantine');
  assert.match(h.alert.text, /a quarantine runs for 3000 more Ethereum blocks \(about 10\.0 h\): blocks made canonical until it ends are dated to its end/);
  assert.equal(h.note, 'fed for 180 more min, a quarantine runs for 3000 more Ethereum blocks (about 10.0 h)');
  // a quarantine that has ended is not one
  assert.equal(fedHealth({ fedUntil: 1_010_800n, quarantineEnd: 4_999n, blockTime: 1_000_000n, blockNumber: 5_000n }).alert, null);
  // both at once: one alert that names both, under a key of its own
  const both = fedHealth({ fedUntil: 1_000_600n, quarantineEnd: 8_000n, blockTime: 1_000_000n, blockNumber: 5_000n });
  assert.equal(both.alert.key, 'quarantine low');
  assert.match(both.alert.text, /a quarantine runs .*; fed time is down to 10 min/);
});

test('tips: the market offer first, doubled up to the cap, each a raise a node accepts', () => {
  const t = plainTips({ market: 20_000_000n, capWei: 2n * GWEI });
  assert.deepEqual(t, [20_000_000n, 40_000_000n, 80_000_000n, 160_000_000n, 320_000_000n, 640_000_000n, 1_280_000_000n, 2n * GWEI]);
  for (let i = 1; i < t.length; i++) assert.ok(t[i] >= raised(t[i - 1]));
  assert.deepEqual(plainTips({ market: 5n * GWEI, capWei: 2n * GWEI }), [2n * GWEI], 'a market over the cap offers the cap');
  assert.deepEqual(plainTips({ market: 1_900_000_000n, capWei: 2n * GWEI }), [1_900_000_000n], 'no last step too small to replace the one before');
  assert.equal(plainTips({ market: 1_000_000n, capWei: 2n * GWEI }).at(-1), 2n * GWEI, 'from the floor rate it still reaches the cap');
  assert.equal(plainTips({ market: 1_000_000n, capWei: 0n }).length, 12, 'with no cap, twelve offers');
  assert.deepEqual(plainTips({ market: 0n, capWei: 4n }), [1n, 2n, 4n], 'never a zero offer');
});

// ── the cycle ──
const w = await startWorld();
for (const k of ['WORKER_BASE', 'BOX_TOKEN']) delete process.env[k];      // plain mode must not need the control plane
Object.assign(process.env, w.env, { HEADER_PLAIN: '1', HEADER_TIP_WAIT_MS: '300', HEADER_RELAY_MAX_BATCH: '16' });
const { headerCycle } = await import('../src/header-relay.js');
after(() => w.close());

const everAsked = new Set();
// One cycle in the world as it stands → what it returned, logged, sent and alerted in that cycle.
async function cycle() {
  const s0 = w.sent.length, a0 = w.alerts.length;
  const { result, lines } = await logged(() => headerCycle());
  for (const a of w.asked) everAsked.add(a.replace(/[0-9a-f]{64}|\d+$/, '…'));
  return { worked: result, lines, sent: w.sent.slice(s0), alerts: w.alerts.slice(a0).map((a) => a.text) };
}
const ranges = (sent) => sent.map((s) => `${s.from}..${s.to}`);
const plain = (o) => w.set({ plain: true, ...o });

test('a backlog goes out batch after batch to Bitcoin\'s tip, then nothing more is sent', async () => {
  plain({ btcTip: 1040, fedMinutes: 170 });
  const fed0 = w.fedUntil;
  const a = await cycle(), b = await cycle(), c = await cycle();
  assert.deepEqual([a.worked, b.worked, c.worked], [true, true, true]);
  assert.deepEqual(ranges([...a.sent, ...b.sent, ...c.sent]), ['1001..1016', '1017..1032', '1033..1040']);
  assert.equal(w.relayTip().height, 1040, 'the relay is at the tip itself, not two under it');
  assert.ok(a.lines.includes('advancing relay 1001..1016 (tip=1000 btc=1040; fed for 170 more min)'));
  // the market tip from the first offer, under a cap of four times the base fee; the limit is the estimate and a quarter
  assert.deepEqual({ tip: a.sent[0].tip, feeCap: a.sent[0].feeCap, gas: a.sent[0].gas }, { tip: 20_000_000n, feeCap: 220_000_000n, gas: 2_407_500n });
  assert.ok(w.fedUntil > fed0, 'the relay counted the feeding');
  const idle = await cycle();
  assert.deepEqual({ worked: idle.worked, sent: idle.sent, alerts: idle.alerts }, { worked: false, sent: [], alerts: [] });
  assert.deepEqual(idle.lines, ['relay current (tip=1040 btc=1040; fed for 180 more min)']);
  assert.equal((await cycle()).sent.length, 0, 'and an idle cycle after it sends nothing either');
});

test('a relay ahead of the explorers waits for them', async () => {
  plain({ relayTip: 1005, btcTip: 1003 });
  const r = await cycle();
  assert.deepEqual({ worked: r.worked, sent: r.sent }, { worked: false, sent: [] });
  assert.match(r.lines[0], /^relay is ahead of the explorers \(tip=1005 btc=1003; fed for \d+ more min\)/);
});

test('dear gas holds nothing back', async () => {
  plain({ btcTip: 1001, baseFee: 50n * GWEI, historyBaseFee: 50_000_000n });
  const r = await cycle();
  assert.deepEqual(ranges(r.sent), ['1001..1001']);
  assert.equal(r.sent[0].feeCap, 200n * GWEI + 20_000_000n);
});

test('a wallet with little in it keeps nothing back: all of it is for headers', async () => {
  plain({ btcTip: 1010, balance: 100_000_000_000_000n });      // half the wallet from which the V1 feeder sends 2 of 10, under its reserve
  const r = await cycle();
  assert.ok(r.lines.includes('relay wallet holds 0.0001 ETH, enough for 1 of 10 headers at today\'s gas'));
  assert.deepEqual(ranges(r.sent), ['1001..1001']);
});

test('a batch near the gas one transaction may use is halved', async () => {
  plain({ btcTip: 1016, gasPerHeader: 1_200_000n });           // 16 headers would estimate 19.35M gas
  const a = await cycle(), b = await cycle();
  assert.deepEqual(ranges([...a.sent, ...b.sent]), ['1001..1008', '1009..1016']);
  for (const s of [...a.sent, ...b.sent]) assert.ok(s.gas <= 16_777_216n);
});

test('an offer nobody takes is doubled at the same nonce until the batch lands', async () => {
  plain({ btcTip: 1001, leavePending: 1 });
  const r = await cycle();
  assert.equal(r.worked, true);
  assert.equal(r.sent.length, 2);
  assert.deepEqual([r.sent[0].pending, r.sent[0].tip, r.sent[1].tip], [true, 20_000_000n, 40_000_000n]);
  assert.equal(r.sent[1].nonce, r.sent[0].nonce);
  assert.ok(r.sent[1].feeCap >= raised(r.sent[0].feeCap));
  assert.equal(w.relayTip().height, 1001);
});

test('fed time under an hour raises the alert, once, and again after it has been well', async () => {
  plain({ fedMinutes: 45 });
  const a = await cycle();
  assert.equal(a.alerts.length, 1);
  assert.match(a.alerts[0], new RegExp(`^\\[tacit-relay critical\\] header relay ${RELAY}: fed time is down to 45 min, under 60`, 'i'));
  assert.deepEqual(a.lines.at(-1), 'relay current (tip=1000 btc=1000; fed for 45 more min)');
  assert.equal((await cycle()).alerts.length, 0, 'the same state a cycle later is not alerted again');
  plain({ fedMinutes: 60 });
  assert.equal((await cycle()).alerts.length, 0, 'an hour left is no alert');
  plain({ fedMinutes: 59 });
  assert.equal((await cycle()).alerts.length, 1, 'under the hour again, alerted again');
});

test('a running quarantine raises the alert', async () => {
  plain({ quarantineBlocks: 3000 });
  const r = await cycle();
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0], /a quarantine runs for 3000 more Ethereum blocks \(about 10\.0 h\)/);
  assert.equal((await cycle()).alerts.length, 0);
});

test('fed time that has run out: alerted, the headers still go, and the quarantine that starts is alerted', async () => {
  plain({ btcTip: 1003, fedMinutes: -30 });
  const a = await cycle();
  assert.match(a.alerts[0], /fed time ran out 30 min ago: the next tip change starts a quarantine/);
  assert.deepEqual(ranges(a.sent), ['1001..1003']);
  const b = await cycle();
  assert.equal(b.sent.length, 0);
  assert.match(b.alerts[0], /a quarantine runs for 7200 more Ethereum blocks/);
  assert.deepEqual(b.lines.at(-1), 'relay current (tip=1003 btc=1003; fed for 180 more min, a quarantine runs for 7200 more Ethereum blocks (about 24.0 h))');
});

test('fork recovery: a tip on a branch Bitcoin abandoned is restored, over as many batches as it takes', async () => {
  plain({ branch: { fork: 960, tip: 1000 }, btcTip: 1001 });   // 40 blocks deep: 41 headers outweigh it
  const a = await cycle(), b = await cycle();
  assert.deepEqual(ranges([...a.sent, ...b.sent]), ['961..976', '977..992'], 'each cycle carries on past what the relay already stores');
  assert.equal(w.relayTip().id.slice(54, 56), 'bb', 'the branch still has more work');
  assert.ok(a.lines.includes('relay tip is on an abandoned branch (40 blocks past 960) — continuing the canonical chain from 960'));
  assert.ok(a.alerts.some((t) => /was on a 40-block branch the explorer chain abandoned/.test(t)), 'a fork this deep is alerted');
  const c = await cycle();
  assert.deepEqual(ranges(c.sent), ['993..1001']);
  assert.deepEqual([w.relayTip().id.slice(54, 56), w.relayTip().height], ['cc', 1001], 'the relay is back on Bitcoin\'s chain, at its tip');
  assert.deepEqual((await cycle()).sent, []);
});

test('fork recovery: a stale tip block is replaced as soon as Bitcoin\'s chain has more work', async () => {
  plain({ branch: { fork: 999, tip: 1000 }, btcTip: 1000 });
  const a = await cycle();
  assert.deepEqual(ranges(a.sent), ['1000..1000'], 'the block Bitcoin kept is stored');
  assert.equal(w.relayTip().id.slice(54, 56), 'bb', 'equal work does not move the tip');
  assert.deepEqual((await cycle()).sent, [], 'and it is not sent twice');
  w.btcTip = 1001;
  const c = await cycle();
  assert.deepEqual(ranges(c.sent), ['1001..1001']);
  assert.deepEqual([w.relayTip().id.slice(54, 56), w.relayTip().height], ['cc', 1001]);
});

test('a wallet that cannot pay for one header waits and alerts, and carries on after a top-up', async () => {
  plain({ btcTip: 1002, balance: GWEI });
  const a = await cycle();
  assert.deepEqual({ worked: a.worked, sent: a.sent }, { worked: false, sent: [] });
  assert.equal(a.alerts.length, 1);
  assert.match(a.alerts[0], /relay wallet holds 0\.0000 ETH; one header costs about .* — waiting for a top-up/);
  assert.ok(a.lines.some((l) => /^relay wallet holds 0\.0000 ETH; .* waiting for a top-up \(tip=1000 btc=1002; fed for/.test(l)));
  const b = await cycle();
  assert.deepEqual({ worked: b.worked, sent: b.sent, alerts: b.alerts }, { worked: false, sent: [], alerts: [] }, 'said once, not every cycle');
  w.balance = 10n ** 18n;
  assert.deepEqual(ranges((await cycle()).sent), ['1001..1002']);
});

test('it read nothing of the V1 feeder\'s: no reflection, no pool, no note waits, no base fee history', () => {
  const v1 = [...everAsked].filter((a) => /reflection|eth_getLogs|eth_call 0x|eth_feeHistory 1024/.test(a));
  assert.deepEqual(v1, []);
  assert.ok(everAsked.has('eth_call fedUntil') && everAsked.has('eth_call quarantineEnd'));
});

test('a relay without fedUntil and quarantineEnd is refused before anything is sent', async () => {
  w.set({ plain: false, btcTip: 1010 });
  await assert.rejects(headerCycle(), /fedUntil\(\) could not be read on .* HEADER_PLAIN feeds only a relay that has it; nothing sent/);
  assert.deepEqual(w.sent, []);
});

// Last: an explorer that answered 503 is rested for a minute, which would hold up any case after this one.
test('explorers that do not answer are a wait, and do not hide fed time running out', async () => {
  plain({ btcTip: 1005, fedMinutes: 30, explorerDown: true });
  const r = await cycle();
  assert.deepEqual({ worked: r.worked, sent: r.sent }, { worked: false, sent: [] });
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0], /fed time is down to 30 min/);
  assert.ok(r.lines.some((l) => /the Bitcoin explorers did not answer/.test(l)));
});
