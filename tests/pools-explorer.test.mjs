import assert from 'node:assert/strict';
import { discover, privateStats, ranked, loadPools } from '../dapp/farm/pools.js';

const rows = [{ name: 'A', tvl: 1 }, { name: 'B', tvl: null }, { name: 'C', tvl: 5 }];
assert.deepEqual(ranked(rows, 'tvl', -1).map(r => r.name), ['C', 'A', 'B']);
assert.deepEqual(ranked(rows, 'tvl', 1).map(r => r.name), ['A', 'C', 'B']);
const base = { assetA: 'a', assetB: 'b', reserveA: 1000n, reserveB: 1000n, totalShares: 1000n, feeBps: 30 };
assert.deepEqual(privateStats(base, null, 2000), {});
assert.deepEqual(privateStats({ ...base, reserveA: 2000n, reserveB: 2000n, totalShares: 2000n }, base, 4000), { apr: 0, volume: 0 });
const growth = privateStats({ ...base, reserveA: 1001n, reserveB: 1001n }, base, 3000);
assert.ok(Math.abs(growth.apr - 36.5) < 1e-8);
assert.ok(Math.abs(growth.volume - 1000) < 1e-8);

const t = { cfg: { pool: 'pool' }, assets: [{ assetId: 'a', ticker: 'AAA' }, { assetId: 'b', ticker: 'BBB' }],
  registeredTokens: async () => [], routePoolId: (a, b, fee) => a + b + fee };
const read = async (_, __, id) => id === 'ab1' ? null : id === 'ab100' ? { ...base, reserveA: 0n } : base;
const found = await discover(t, null, [{ poolId: 'ab30', pid: 3, pair: 'AAA/BBB' }, { poolId: null }], assert.fail, read);
assert.deepEqual(found.map(r => r.id).sort(), ['ab30', 'ab5']);
assert.ok(found.every(r => r.kind === 'Private'));
const saved = globalThis.fetch;
try {
  globalThis.fetch = async () => ({ json: async () => ({ pools: [] }) });
  const word = n => BigInt(n).toString(16).padStart(64, '0');
  const call = async ({ data }) => '0x' + word(data.startsWith('0xef66de32') ? 3000 : data.startsWith('0x0') ? 0 : 10n ** 18n);
  const rpc = async (method, [arg]) => {
    if (method === 'eth_getLogs') return Number(arg.toBlock) === 10000 ?
      [{ address: arg.address, topics: ['', '0x0'], data: '0x' + word(10n ** 17n) + word(5) }] : [];
    const n = arg === 'latest' ? 10000 : Number(arg);
    return { number: '0x' + n.toString(16), timestamp: n * 12 };
  };
  let result;
  await loadPools({ getUx: async () => t, rpc, call, state: { px: { ethUsd: 2000 } },
    render: list => { result = list; }, readReserves: async () => null });
  assert.equal(result.length, 1);
  assert.equal(result[0].volume, 200);
  assert.equal(result[0].apr, 5.475);
} finally { globalThis.fetch = saved; }
console.log('Pool discovery, sorting, TVL, volume and APR checks passed');
assert.ok(found.every(r => r.href === "#pool-" + r.id));
