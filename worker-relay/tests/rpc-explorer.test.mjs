// The node-backed stand-in for the explorer reads (src/lib/rpc-explorer.js): pages in the shape the scans read, windows walked newest first, a refused
// window size halved, empty windows walked past, the floor respected, and the call trace turned into internal transfers.
//   node --test tests/rpc-explorer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAbiParameters, encodeEventTopics, parseAbi, pad, toHex } from 'viem';
import { makeRpcAddressLogs, makeRpcTxLogs, internalFromCallTrace, makeRpcInternalTxs } from '../src/lib/rpc-explorer.js';

const EV = ['event WithdrawalRelayed(address indexed _relayer, address indexed _recipient, address indexed _asset, uint256 _amount, uint256 _feeAmount)'];
const abi = parseAbi(EV);
const A = '0x6818809EefCe719E480a7526D76bD3e561526b46';
const R = '0x1111111111111111111111111111111111111111', RCP = '0x2222222222222222222222222222222222222222', ETH = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
const relayed = (block, logIndex, amount) => ({
  address: A, blockNumber: BigInt(block), logIndex, transactionHash: '0x' + String(block).padStart(64, '0'),
  topics: encodeEventTopics({ abi, eventName: 'WithdrawalRelayed', args: { _relayer: R, _recipient: RCP, _asset: ETH } }),
  data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [BigInt(amount), 5n]),
});
const fake = (logs, { maxSpan = Infinity, tip = 1000n } = {}) => {
  const calls = [];
  return {
    calls,
    getBlockNumber: async () => tip,
    getBlock: async ({ blockNumber }) => ({ timestamp: 1_700_000_000n + blockNumber }),
    getLogs: async ({ fromBlock, toBlock }) => {
      calls.push([fromBlock, toBlock]);
      if (toBlock - fromBlock + 1n > maxSpan) throw new Error('block range too large');
      return logs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock);
    },
  };
};

test('a page is newest first, in the explorer shape, with the event decoded', async () => {
  const c = fake([relayed(100, 0, 7), relayed(300, 1, 9), relayed(300, 4, 11)], { tip: 400n });
  const page = makeRpcAddressLogs({ client: c, confirmations: 0 });
  const r = await page({ address: A, events: EV, floor: 0n });
  assert.deepEqual(r.items.map((i) => [i.block_number, i.index]), [[300, 4], [300, 1], [100, 0]]);
  const it = r.items[0];
  assert.ok(it.decoded.method_call.startsWith('WithdrawalRelayed('));
  const p = Object.fromEntries(it.decoded.parameters.map((x) => [x.name, x.value]));
  assert.equal(p._amount, '11'); assert.equal(p._recipient.toLowerCase(), RCP); assert.equal(p._asset.toLowerCase(), ETH.toLowerCase());
  assert.equal(new Date(it.block_timestamp).getTime() / 1000, 1_700_000_300);
  assert.equal(r.next_page_params, null);
});
test('the walk stops at the floor and never reads below it', async () => {
  const c = fake([relayed(100, 0, 7), relayed(300, 0, 9)], { tip: 400n });
  const r = await makeRpcAddressLogs({ client: c, confirmations: 0 })({ address: A, events: EV, floor: 200n });
  assert.deepEqual(r.items.map((i) => i.block_number), [300]);
  assert.ok(c.calls.every(([f]) => f >= 200n));
});
test('windows with nothing in them are walked past, and a cursor continues the walk', async () => {
  const c = fake([relayed(50, 0, 1), relayed(950, 0, 2)], { tip: 1000n });
  const page = makeRpcAddressLogs({ client: c, confirmations: 0, startSpan: 100n });
  const a = await page({ address: A, events: EV, floor: 0n });
  assert.deepEqual(a.items.map((i) => i.block_number), [950]);
  assert.ok(a.next_page_params && /^\d+$/.test(a.next_page_params.rpc_to));
  const b = await page({ address: A, events: EV, cursor: '?' + new URLSearchParams(a.next_page_params), floor: 0n });
  assert.deepEqual(b.items.map((i) => i.block_number), [50]);
  const done = await page({ address: A, events: EV, cursor: '?' + new URLSearchParams(b.next_page_params || { rpc_to: '-1' }).toString().replace('-1', '0'), floor: 1n });
  assert.deepEqual(done.items, []);
});
test('a window size the node refuses is halved until it is accepted', async () => {
  const c = fake([relayed(990, 0, 3)], { tip: 1000n, maxSpan: 25 });
  const r = await makeRpcAddressLogs({ client: c, confirmations: 0, startSpan: 400n })({ address: A, events: EV, floor: 900n });
  assert.deepEqual(r.items.map((i) => i.block_number), [990]);
  assert.ok(c.calls.some(([f, t]) => t - f + 1n <= 25n));
});
test('a node that refuses even the smallest window fails the read', async () => {
  const c = fake([], { tip: 1000n, maxSpan: 1 });
  await assert.rejects(makeRpcAddressLogs({ client: c, confirmations: 0, startSpan: 40n })({ address: A, events: EV, floor: 0n }), /too large/);
});
test('a log of an event the scan does not read is returned undecoded; a bad cursor is refused', async () => {
  const other = { ...relayed(500, 0, 1), topics: [pad(toHex(1234), { size: 32 })] };
  const r = await makeRpcAddressLogs({ client: fake([other], { tip: 600n }), confirmations: 0 })({ address: A, events: EV, floor: 0n });
  assert.equal(r.items[0].decoded, null);
  await assert.rejects(makeRpcAddressLogs({ client: fake([]) })({ address: A, events: EV, cursor: '?x=1', floor: 0n }), /bad cursor/);
});
test('the confirmation depth is kept below the head', async () => {
  const c = fake([relayed(995, 0, 1), relayed(980, 0, 2)], { tip: 1000n });
  const r = await makeRpcAddressLogs({ client: c, confirmations: 12 })({ address: A, events: EV, floor: 0n });
  assert.deepEqual(r.items.map((i) => i.block_number), [980]);
});
test("a transaction's receipt becomes its logs", async () => {
  const l = relayed(10, 2, 1);
  const r = await makeRpcTxLogs({ client: { getTransactionReceipt: async () => ({ logs: [l] }) } })({ txHash: l.transactionHash });
  assert.equal(r.items.length, 1); assert.equal(r.items[0].index, 2); assert.equal(r.items[0].decoded, null);
});
test('a call trace lists the nested value transfers, not the top-level call, and marks failed ones', () => {
  const trace = { from: '0xaa', to: '0xbb', value: '0x10', calls: [
    { from: '0xbb', to: '0xcc', value: '0x5', calls: [{ from: '0xcc', to: '0xdd', value: '0x2' }] },
    { from: '0xbb', to: '0xee', value: '0x0' },
    { from: '0xbb', to: '0xff', value: '0x7', error: 'execution reverted', calls: [{ from: '0xff', to: '0x99', value: '0x1' }] },
  ] };
  assert.deepEqual(internalFromCallTrace(trace), [
    { success: true, from: { hash: '0xbb' }, to: { hash: '0xcc' }, value: '5' },
    { success: true, from: { hash: '0xcc' }, to: { hash: '0xdd' }, value: '2' },
    { success: false, from: { hash: '0xbb' }, to: { hash: '0xff' }, value: '7' },
    { success: false, from: { hash: '0xff' }, to: { hash: '0x99' }, value: '1' },
  ]);
  assert.deepEqual(internalFromCallTrace({ from: '0xaa', to: '0xbb' }), []);
});
test('the trace read asks the node for a call trace and refuses a missing one', async () => {
  const seen = [];
  const ok = makeRpcInternalTxs({ client: { request: async (r) => { seen.push(r); return { from: '0xaa', to: '0xbb', calls: [] }; } } });
  assert.deepEqual(await ok({ txHash: '0x01' }), []);
  assert.equal(seen[0].method, 'debug_traceTransaction'); assert.equal(seen[0].params[1].tracer, 'callTracer');
  await assert.rejects(makeRpcInternalTxs({ client: { request: async () => null } })({ txHash: '0x01' }), /no call trace/);
});
