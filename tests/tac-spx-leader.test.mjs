import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { LP, config, market, plan, proceeds, refill, tideTokens } from '../starfish-leader/tac-spx.mjs';
import { feeTerms, quote, blockCostWei, blockPays } from '../starfish-leader/fees.mjs';

const E = 10n ** 18n, gasPrice = 10n ** 9n;
const helper = '0x' + '45'.repeat(20), me = '0x' + '12'.repeat(20);
const hash = '0x' + Buffer.from(keccak_256(Uint8Array.of(1))).toString('hex');
const env = { LP_MIN_WEI: E, LP_MAX_WEI: 3n * E, MIN_BALANCE_WEI: E / 20n, REFILL_BELOW_WEI: E / 10n,
  REFILL_TO_WEI: E / 5n, REFILL_MAX_LP: E, PROOF_COST_WEI: 10n ** 15n, PAYOUT_GAS_FLOOR: 120000,
  TAC_SPX_REFILL: helper, TAC_SPX_REFILL_HASH: hash };
const cfg = config(env);
const hex = (...words) => '0x' + words.map(n => BigInt(n).toString(16).padStart(64, '0')).join('');
const rpc = { call: async (method, [tx]) => {
  if (method === 'eth_getCode') return '0x01';
  if (method === 'eth_estimateGas') return '0x493e0';
  const { data, to } = tx;
  if (data === '0x0902f1ac') return to === LP ? hex(E * 1000n, E * 1000n, 1) : hex(E * 10000n, E * 10000n, 1);
  if (data === '0x18160ddd') return hex(1000n * E);
  if (data.startsWith('0x70a08231')) return hex(E);
  if (data.startsWith('0xdd62ed3e')) return hex(0);
  if (to === helper) return hex(E);
  throw Error(data);
} };

test('only the dedicated four-token binding is accepted', async () => {
  const tokens = await tideTokens({ call: async (_, [tx]) => {
    const id = BigInt('0x' + tx.data.slice(-64));
    return hex(id === 2n ? LP : id);
  } }, helper);
  assert.equal(tokens[1], LP);
  await assert.rejects(tideTokens({ call: async () => hex(1) }, helper), /wrong/);
  assert.throws(() => config({ ...env, MIN_BALANCE_WEI: E }), /reserves/);
});

test('bounded liquidation price and proof and retry costs drive the leader floor', async () => {
  const m = await market(rpc, cfg, 'latest');
  assert.ok(m.price > E && m.price < 2n * E);
  assert.equal(proceeds(m, E), m.price);
  await assert.rejects(market(rpc, { ...cfg, ceiling: E }, 'latest'), /bounds/);
  const terms = { ...feeTerms({}), proofWei: cfg.proof, prices: [null, m.perEth, null, null], floorBps: 10000n };
  terms.spendGas += cfg.retryGas;
  const fees = { baseFee: gasPrice, tipWei: 0n };
  const q = quote(terms, fees);
  assert.equal(q.tips[1], q.floors[1]);
  assert.equal(q.weights[0], '0');
  const cost = blockCostWei(terms, { ...fees, spends: terms.batch });
  assert.equal(cost, (terms.blockGas + terms.spendGas * terms.batch) * gasPrice + cfg.proof);
  const worth = BigInt(q.tips[1]) * BigInt(q.weights[1]) * terms.batch;
  assert.ok(worth >= cost);
  assert.equal(blockPays({ worth: 0n, cost, budget: 0n }).ok, false);
  assert.equal(blockPays({ worth, cost, budget: 0n }).ok, true);
});

test('a low balance sells only earned LP, bounded by target, inventory and gas economics', async () => {
  const m = await market(rpc, cfg, 'latest');
  assert.equal(plan(cfg, m, cfg.below, E, gasPrice), null);
  assert.throws(() => plan(cfg, m, 0n, E, gasPrice), /fund leader/);
  assert.throws(() => plan(cfg, m, cfg.reserve, 0n, gasPrice), /no earned/);
  assert.throws(() => plan(cfg, m, cfg.reserve, 10n ** 12n, gasPrice), /gas or price/);
  const txs = [];
  const args = { rpc, cfg, m, me, balance: cfg.reserve, gasPrice, now: () => 1000,
    send: async (to, data) => { txs.push([to, Buffer.from(data).toString('hex')]); return { transactionHash: 'ok' }; } };
  await assert.rejects(refill({ ...args, cfg: { ...cfg, hash: 'bad' } }), /bytecode/);
  assert.equal(txs.length, 0);
  const sale = await refill(args);
  assert.deepEqual(txs.map(x => x[0]), [LP, helper]);
  assert.equal(BigInt('0x' + txs[0][1].slice(-64)), BigInt(sale.lp));
  assert.equal(BigInt('0x' + txs[1][1].slice(-64)), 1180n);
  assert.ok(BigInt(sale.lp) < E && BigInt(sale.minWei) > cfg.target - cfg.reserve);
});
