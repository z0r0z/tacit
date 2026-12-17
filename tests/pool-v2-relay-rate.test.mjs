// Pool v2's relayer quoting txBTC fees in sats from the fast-bridge BTC/ETH feed (fulfiller/pool-v2-relay.mjs btcRateFeed, rates): the real
// sender and feed, with the three sources (Chainlink's aggregator, Coinbase, Kraken) and the chain answered here. No node, no proof.
//   node tests/pool-v2-relay-rate.test.mjs
import assert from 'node:assert/strict';
import { secp, keccak_256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { makePoolV2Relay, btcRateFeed, weiPerUnitOf } from '../fulfiller/pool-v2-relay.mjs';
import { quoteOf, checkSubmit, RelayError } from '../worker/src/pool-v2-relay.js';
import { txCall, exitData } from '../dapp/pool-v2/abi.js';
import { ASSET } from '../dapp/pool-v2/model.js';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log(`ok - ${name}`); };
const POOL = '0x' + '77'.repeat(20);
const GWEI = 10n ** 9n;

// the world: a clock, the three prices (BTC per ETH, as the tickers and the aggregator give it; null = that source fails)
let secs = 1_800_000_000;
const price = { chainlink: 0.03, coinbase: 0.03, kraken: 0.03 };
const w = (x) => BigInt(x).toString(16).padStart(64, '0');
const call = async (_to, data) => {
  if (price.chainlink == null) throw new Error('node down');
  if (data === '0x313ce567') return '0x' + w(8);
  return '0x' + w(7) + w(Math.round(price.chainlink * 1e8)) + w(secs - 60) + w(secs - 60) + w(7); // roundId, answer, startedAt, updatedAt, answeredInRound
};
const fetchImpl = async (url) => {
  const which = /coinbase/.test(url) ? 'coinbase' : 'kraken', p = price[which];
  if (p == null) return { ok: false, status: 503, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => (which === 'coinbase' ? { price: String(p) } : { result: { XETHXXBT: { c: [String(p), '1'] } } }) };
};
const store = new Map();
const kv = {
  put: async (k, v) => { store.set(k, v); }, get: async (k, type) => (store.has(k) ? (type === 'json' ? JSON.parse(store.get(k)) : store.get(k)) : null),
  delete: async (k) => { store.delete(k); }, list: async ({ prefix }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
};
const rpc = async (method) => ({
  eth_getBlockByNumber: { baseFeePerGas: '0x' + GWEI.toString(16) }, eth_maxPriorityFeePerGas: '0x' + GWEI.toString(16), eth_getBalance: '0x' + (10n ** 18n).toString(16),
})[method];
const logs = [];
const feed = btcRateFeed({ call, fetchImpl, now: () => secs });
const priv = bytesToHex(secp.utils.randomPrivateKey());
const sender = makePoolV2Relay({
  kv, chainId: '1', contracts: { pool: POOL }, assets: { [ASSET.ETH]: { weiPerUnit: String(10n ** 10n) } }, rates: { 5: feed },
  priv, rpc, secp, keccak256: keccak_256, log: (m) => logs.push(m), now: () => secs * 1000,
});
const tick = async (dt = 0) => { secs += dt; await sender.tick(); return sender.terms(); };
const quote = (info, asset) => quoteOf(info, { to: POOL, asset: String(asset) }, secs * 1000);
const refusal = (f) => { try { f(); } catch (e) { assert.ok(e instanceof RelayError); return e; } assert.fail('not refused'); };

// a txBTC spend paying the relayer `fee` sats, as the wallet would submit it
const spend = (fee) => txCall('transact', {
  proof: new Uint8Array(512), root: 1n, asset: 5n, nf: [2n, 0n], out: [3n, 4n], recipient: '0x' + '00'.repeat(20), exit: 0n, relayer: sender.address,
  fee, caller: '0x' + '00'.repeat(20), memo0: new Uint8Array(1152), memo1: new Uint8Array(1152), exitData: exitData.none(),
});

await t('agreeing, fresh sources: txBTC fees quoted in sats at the feed\'s rate', async () => {
  const info = await tick();
  // 0.03 BTC per ETH: 33.33333333 ETH per BTC, so a sat is 3,333,333,333 pool units / 1e8 = 333,333,333,300 wei
  assert.equal(info.assets['5'].weiPerUnit, '333333333300');
  assert.equal(weiPerUnitOf({ num: 3_333_333_333n, den: 100_000_000n }), 333_333_333_300n);
  assert.equal(info.maxFeeWei, String(3n * GWEI)); // the most it signs with: the base fee doubled plus the tip
  assert.equal(info.gasPriceWei, String((GWEI * 729n + 511n) / 512n + GWEI)); // a quote's price: three full blocks of rise, plus the tip
  // a two-note spend: 1,150,000 gas, a 1,380,000 gas limit, at 2.423828125 gwei with the 25 % quote margin, in sats, rounded up:
  // 4.181103515625e15 wei / 333,333,333,300 wei = 12,543.3…
  const q = quote(info, 5);
  assert.equal(q.fee, String((1_380_000n * BigInt(info.gasPriceWei) * 12_500n + 333_333_333_300n * 10_000n - 1n) / (333_333_333_300n * 10_000n)));
  assert.equal(q.fee, '12544');
  assert.equal(quote(info, ASSET.ETH).fee, String((1_380_000n * BigInt(info.gasPriceWei) * 12_500n + 10n ** 14n - 1n) / (10n ** 10n * 10_000n)));
  // the API and the sender take a spend whose fee covers the gas at the rate, and refuse one under it
  assert.equal(checkSubmit(info, { chainId: '1', to: POOL, data: spend(12_544n) }).asset, '5');
  const low = refusal(() => checkSubmit(info, { chainId: '1', to: POOL, data: spend(8_000n) }));
  // the gas limit at the price a fee must pay when sent (b x 1.125^2 + t = 2.265625 gwei): 3.1265625e15 wei, rounded up
  assert.equal(low.status, 402); assert.equal(low.needFee, '9380');
});

await t('one source off by more than 1 %: dropped as an outlier while the other two agree', async () => {
  price.kraken = 0.0306;
  const info = await tick(31);
  assert.equal(info.assets['5'].weiPerUnit, '333333333300');
  price.kraken = 0.03;
});

await t('two sources more than 1 % from their median (5 % apart): no txBTC quote, and a queued txBTC spend is refused; ETH still quoted', async () => {
  price.chainlink = null; price.kraken = 0.0315;
  const info = await tick(31);
  assert.equal(info.assets['5'], undefined);
  assert.match(refusal(() => quote(info, 5)).message, /no fee in that asset/);
  assert.match(refusal(() => checkSubmit(info, { chainId: '1', to: POOL, data: spend(20_000n) })).message, /no fee in that asset/);
  assert.ok(BigInt(quote(info, ASSET.ETH).fee) > 0n);
  assert.ok(logs.some((m) => /no agreed, fresh BTC\/ETH rate/.test(m)));
  price.chainlink = 0.03; price.kraken = 0.03;
  assert.equal((await tick(31)).assets['5'].weiPerUnit, '333333333300');
  assert.ok(logs.some((m) => /priced again/.test(m)));
});

await t('only one source answers: no price', async () => {
  const lone = btcRateFeed({ call: async () => { throw new Error('down'); }, fetchImpl: async (u) => (/kraken/.test(u) ? { ok: false, status: 503 } : fetchImpl(u)), now: () => secs });
  await lone.refresh();
  assert.equal(lone.rate(), null);
});

await t('stale: a good read stands for 180 s while the sources are down, then the quote stops', async () => {
  const good = secs;
  price.chainlink = null; price.coinbase = null; price.kraken = null;
  let info = await tick(31);
  assert.equal(info.assets['5'].weiPerUnit, '333333333300'); // read at `good`, 31 s old
  secs = good + 180;
  info = await tick(0);
  assert.ok(info.assets['5']);
  info = await tick(1);
  assert.equal(info.assets['5'], undefined);
  assert.match(refusal(() => quote(info, 5)).message, /no fee in that asset/);
});

await t('the sources are asked at most every 30 s, however often the sender ticks', async () => {
  let asked = 0;
  const counting = { refresh: async () => { asked++; }, rate: () => ({ num: 3_333_333_333n, den: 100_000_000n }), current: () => ({ at: secs }) };
  const s2 = makePoolV2Relay({ kv, chainId: '2', contracts: { pool: POOL }, assets: {}, rates: { 5: counting }, priv, rpc, secp, keccak256: keccak_256, now: () => secs * 1000 });
  for (let i = 0; i < 10; i++) { await s2.tick(); secs += 5; }
  assert.equal(asked, 2);
});

console.log(`pool-v2 relay rate: ${n} checks passed`);
