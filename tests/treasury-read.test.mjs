// The treasury page's arithmetic (dapp/treasury/read.js), against figures read from mainnet on 2026-12-29.
//   node --test tests/treasury-read.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';
import * as R from '../dapp/treasury/read.js';

const w = (x) => BigInt(x).toString(16).padStart(64, '0'), wei = (n) => String(BigInt(Math.round(n * 1e6)) * 10n ** 12n);

test('the treasury’s name is hashed as the name service hashes it', () => {
  let n = new Uint8Array(32);
  for (const l of R.OPS_NAME.split('.').reverse()) n = keccak_256(new Uint8Array([...n, ...keccak_256(new TextEncoder().encode(l))]));
  assert.equal(R.OPS_NODE, bytesToHex(n));
});

test('the fast bridge’s TAC is counted from the block each transfer was made', () => {
  assert.equal(R.bridgeAt(26375229), 0); assert.equal(R.bridgeAt(26375230), 10000); assert.equal(R.bridgeAt(26415554), 100000); assert.equal(R.bridgeAt(Infinity), 132500);
});

test('amounts and words', () => {
  assert.equal(R.units('1026274270956880300000000'), 1026274.27095688); assert.equal(R.units('0'), 0); assert.equal(R.units('150', 2), 1.5);
  assert.equal(R.wordAt('0x' + w(7) + w(9), 1), 9n);
});

test('the price is the trade page’s, and an old dollar feed is not used', () => {
  const root = '0x' + w(BigInt(Math.round(Math.sqrt(1500) * 1e9)) * 10n ** 9n);
  assert.ok(Math.abs(R.tacPerEth(root) - 1500) < 1e-3); assert.equal(R.tacPerEth('0x' + w(0)), null);
  const feed = (at, p = 154887040000n) => '0x' + w(1) + w(p) + w(at) + w(at) + w(1);
  assert.equal(R.feedUsd(feed(1000), 1000), 1548.8704); assert.equal(R.feedUsd(feed(1000), 1000 + 6 * 3600 + 1), null); assert.equal(R.feedUsd(feed(1000, 0n), 1000), null); assert.equal(R.feedUsd(null, 1000), null);
});

test('other tokens: largest value first, none it does not hold, and one with no price last', () => {
  const held = [{ symbol: 'ETH', amount: 0.01169194, unit: 'eth' }, { symbol: 'tacUSD', amount: 89.1, unit: 'usd' }, { symbol: 'TACD', amount: 13.4849, unit: 'usd' }, { symbol: 'TACE', amount: 0.00378156, unit: 'eth' }, { symbol: 'tacBTC', amount: 0.0014716, unit: 'btc' }, { symbol: 'NONE', amount: 0, unit: 'usd' }, { symbol: 'UNREAD', amount: null, unit: 'usd' }];
  const p = { ethUsd: 1548.87, btcUsd: 48338.93 };
  assert.deepEqual(R.tokenRows(held, p).map((t) => t.symbol), ['tacUSD', 'tacBTC', 'ETH', 'TACD', 'TACE']);
  const noBtc = R.tokenRows(held, { ...p, btcUsd: null }); assert.equal(noBtc.at(-1).symbol, 'tacBTC'); assert.equal(noBtc.at(-1).usd, null);
});

test('the signers are read out of the contract’s answer', () => {
  const a = '0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20', b = '0x0578944c0cf5f70f360b8b6c5527669f7b804547';
  assert.deepEqual(R.ownersIn('0x' + w(32) + w(2) + w(a) + w(b)), [a, b]); assert.deepEqual(R.ownersIn('0x' + w(32) + w(0)), []);
});

test('the chart keeps to its number of points however long it runs, and starts on 1 October', () => {
  const day = 86400, f = R.HISTORY_FROM;
  assert.equal(new Date(f * 1000).toISOString(), '2026-10-01T00:00:00.000Z');
  assert.equal(R.historyTimes(f, f + 89.6 * day).length, 45);
  for (const d of [100, 365, 1500]) { const t = R.historyTimes(f, f + d * day); assert.ok(t.length <= R.POINTS_MAX, `${d} days`); assert.equal(t[0], f); }
  const a = { number: 100, time: 0 }, b = { number: 200, time: 1300 };
  assert.equal(R.blockAt(650, a, b), 150); assert.equal(R.timeAt(150, a, b), 650);
});

test('a chart is drawn from what the nodes have, and not over a long gap', () => {
  const day = 86400, f = R.HISTORY_FROM, times = R.historyTimes(f, f + 400 * day), old = times.flatMap((t, i) => (t < f + 310 * day ? [i] : []));
  assert.deepEqual(R.spread([4, 5, 6], 25), [4, 5, 6]);
  const ask = R.spread(old, 25); assert.equal(ask.length, 25); assert.equal(ask[0], 0); assert.equal(ask.at(-1), old.at(-1));
  const pts = times.flatMap((t, i) => (!old.includes(i) || ask.includes(i) ? [{ t }] : []));
  assert.ok(R.drawable(pts, times), 'a year on, with the old part from the archive nodes');
  assert.ok(!R.drawable(pts.slice(1), times), 'no first point'); assert.ok(!R.drawable(pts.slice(0, 20), times), 'no recent points'); assert.ok(!R.drawable([], times));
});

test('a kept range is used only if this page wrote it', () => {
  const c = { from: 10, to: 20 }, row = [15, '0x' + 'a'.repeat(40), '5', '0x' + 'b'.repeat(64)];
  assert.ok(R.keptOk([row], c)); assert.ok(R.keptOk([], c));
  for (const bad of [undefined, {}, [null], [[25, ...row.slice(1)]], [[15, 'x', '5', row[3]]], [[15, row[1], 'zz', row[3]]]]) assert.ok(!R.keptOk(bad, c));
});

test('log ranges cover the span once, and only an ended range is marked whole', () => {
  const c = R.chunksOf(26518750, 26734790);
  assert.ok(c[0].from <= 26518750); assert.equal(c.at(-1).to, 26734790); assert.equal(c.at(-1).whole, false); assert.ok(c.slice(0, -1).every((x) => x.whole));
  c.slice(1).forEach((x, i) => assert.equal(x.from, c[i].to + 1)); assert.ok(c.every((x) => x.to - x.from < R.CHUNK));
});

test('flows: totals, large ones newest first, the rest by source, and nothing from before the window', () => {
  const settle = '0x7a0f0511e1dcf399c2f7bbe8414b6a0d1abc4331', shop1 = '0x0000000000013c24454e1172517f8aea9856711f', shop2 = '0x0000000049db6f5269312ebd5f6c0eb7589fd1ef', x = '0x00000000000000000000000000000000000000a1', y = '0x00000000000000000000000000000000000000a2';
  const r = (out, other, n, block, time = 1000) => ({ out, other, wei: wei(n), block, time, tx: '0x' + block });
  const f = R.flows([r(true, R.POINTS_2, 10000, 5), r(true, R.POINTS_1, 18000, 2), r(false, settle, 195.6, 4), r(false, settle, 115.31, 3), r(false, shop1, 1, 3), r(false, shop2, 2, 3), r(false, x, 5, 3), r(false, y, 6, 3), r(true, x, 999999, 1, 10)], 100);
  assert.equal(f.out, 28000); assert.equal(f.in, 324.91); assert.equal(Math.round(f.net), -27675); assert.equal(f.countOut, 2); assert.equal(f.countIn, 6);
  assert.deepEqual(f.big.map((b) => b.block), [5, 2]);
  assert.deepEqual(f.small.map((g) => [g.label, g.count, g.addresses]), [['Tacit’s settle wallet', 2, 1], ['', 2, 2], ['Tacit shop', 2, 2]]);
  assert.equal(R.labelOf(R.POINTS_2.toLowerCase()), 'Points rewards, season 2'); assert.equal(R.labelOf(x), '');
});

test('votes: a No that won is Rejected though the API calls it passed; several kinds of Yes are added', () => {
  const e8 = (n) => String(n * 1e8), p = (o) => ({ category: 'treasury', finalized: true, quorum: '0', result: { quorum_met: true, passed: true }, ...o });
  const v = R.voteRows([
    p({ title: 'policy', voting_ends_at: 1, choices: ['Yes, adopt the policy', 'No', 'Abstain'], tally: { totals: [e8(274704), '0', e8(1000)] } }),
    p({ title: 'bridge', voting_ends_at: 2, quorum: e8(100000), choices: ['Yes, at a 10% fee', 'Yes, at a 15% fee', 'Yes, at a 20% fee', 'No'], tally: { totals: [e8(19708), '0', e8(359), e8(138764)] } }),
    p({ title: 'short', voting_ends_at: 3, quorum: e8(100), choices: ['Yes', 'No'], tally: { totals: [e8(5), '0'] }, result: { quorum_met: false, passed: false } }),
    p({ title: 'open', voting_ends_at: 4, finalized: false, result: null, choices: ['Yes', 'No'], tally: { totals: [e8(5), '0'] } }),
    p({ title: 'ended', voting_ends_at: 4.5, finalized: false, status: 'ended', result: null, choices: ['Yes', 'No'], tally: { totals: [e8(5), '0'] } }),
    p({ title: 'other', category: 'general', voting_ends_at: 5, choices: ['Yes', 'No'] }),
  ]);
  assert.deepEqual(v.map((x) => [x.title, x.result]), [['ended', 'Awaiting tally'], ['open', 'Open'], ['short', 'No quorum'], ['bridge', 'Rejected'], ['policy', 'Passed']]);
  assert.deepEqual([v[3].yes, v[3].no, v[3].abstain, v[3].quorum], [20067, 138764, null, 100000]); assert.equal(v[4].abstain, 1000);
  assert.equal(R.voteRows([...Array(9)].map((_, i) => p({ title: i, voting_ends_at: i, choices: [] }))).length, 5); assert.deepEqual(R.voteRows(null), []);
});
