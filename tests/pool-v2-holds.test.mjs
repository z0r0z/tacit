// Session holds on real wallet scans with synthetic logs, a stub proof and no network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPoolV2Wallet } from '../dapp/pool-v2/wallet.js';
import { makeRelay } from '../dapp/pool-v2/relay.js';
import { poolKeys } from '../dapp/pool-v2/keys.js';
import { TOPIC } from '../dapp/pool-v2/abi.js';
import { ASSET, Tree, leafOf } from '../dapp/pool-v2/model.js';
import { WIDE_GAP } from '../dapp/pool-v2/scan.js';

const root = new Uint8Array(32).fill(3), chainId = 11155111n, pool = '0x' + '77'.repeat(20);
const from = '0x' + '55'.repeat(20), hash = '0x' + 'ab'.repeat(32), asset = ASSET.ETH;
const word = n => n.toString(16).padStart(64, '0');
const inner = poolKeys(root, { chainId, pool }).depositInner(0);
const leaf = leafOf(asset, 100n, inner), tree = new Tree();
tree.insertPair(leaf, 0n);

function fixture(scanStore = null) {
  const f = { head: 10n, proofs: 0, submissions: 0, status: { state: 'queued' }, receipt: null };
  const logs = [{
    topics: [TOPIC.Shielded, '0x' + word(asset), '0x' + word(1n)], blockNumber: '0x5', logIndex: '0x0',
    data: '0x' + [leaf, 0n, 100n, inner, 160n, 0n].map(word).join(''),
  }];
  f.spendOnChain = nf => {
    f.head++;
    logs.push({
      topics: [TOPIC.Transacted, '0x' + word(asset)], blockNumber: '0x' + f.head.toString(16), logIndex: '0x0',
      data: '0x' + [nf, 0n, 0n, 0n, 2n, 224n, 256n, 0n, 0n].map(word).join(''),
    });
  };
  const rpc = async (method, params) => {
    if (method === 'eth_blockNumber') return '0x' + f.head.toString(16);
    if (method === 'eth_getBlockByNumber') return { baseFeePerGas: '0x1' };
    if (method === 'eth_call') return '0x' + word(f.badRoot ? 1n : tree.root());
    if (method === 'eth_getLogs') {
      if (f.lag) throw new Error('header not found');
      const { fromBlock, toBlock } = params[0];
      return logs.filter(l => BigInt(l.blockNumber) >= BigInt(fromBlock) && BigInt(l.blockNumber) <= BigInt(toBlock));
    }
    throw new Error(method);
  };
  const prove = async i => {
    f.proofs++;
    return { proof: { pi_a: [0, 0, 0], pi_b: [0, 0, 0], pi_c: [0, 0, 0] },
      publicSignals: [i.root, i.asset, ...i.nf, ...i.out, i.publicOut, i.extHash] };
  };
  const relay = makeRelay({ api: 'https://relay.test', chainId: Number(chainId), fetchImpl: async url => {
    if (url.endsWith('/quote')) return Response.json({ relayer: from, fee: '3', fees: ['1', '2', '3'] });
    if (url.endsWith('/submit')) {
      f.submissions++;
      if (f.lost) throw new Error('lost reply');
      return Response.json({ id: 'job', state: 'queued' });
    }
    assert.match(url, /status.*id=job/);
    return Response.json(f.status, { status: f.http ?? 200 });
  } });
  const w = f.w = createPoolV2Wallet({ root, chainId, pool, deployBlock: 3n, rpc, relay, prove, scanStore });
  f.pay = (direct, send = false) => {
    const args = { asset, units: 90n, self: direct ? { from } : null };
    return send ? w.send({ ...args, to: w.address }) : w.withdraw({ ...args, recipient: from });
  };
  f.read = async () => {
    if (f.receipt instanceof Error) throw f.receipt;
    return f.receipt;
  };
  return f;
}

for (const direct of [false, true]) {
  const path = direct ? 'direct wallet' : 'relay';
  for (const send of [false, true]) {
    test(path + (send ? ' send' : ' withdrawal') + ' survives a wide rescan and blocks reuse before proving', async () => {
      const f = fixture(), { w } = f;
      const payment = await f.pay(direct, send);
      if (direct) payment.submitted(hash, f.read);
      else assert.equal(payment.fee, send ? 3n : 2n);
      await w.sync();
      assert.equal(w.balance(asset), 0n);
      await w.rescan({ gap: WIDE_GAP });
      assert.equal(w.balance(asset), 0n);
      assert.equal(w.holds(asset)[0].units, 100n);
      assert.equal(w.notes(asset)[0].pending, true);
      for (const via of [direct, !direct]) await assert.rejects(f.pay(via, send), /pending payment/);
      assert.equal(f.proofs, 1);
      assert.equal(f.submissions, direct ? 0 : 1);
    });
  }
  test(path + ' keeps landed inputs until the scan observes the spend', async () => {
    const f = fixture(), { w } = f;
    const payment = await f.pay(direct);
    if (direct) {
      payment.submitted(hash, f.read);
      f.receipt = { transactionHash: hash, status: '0x1' };
    } else f.status = { state: 'landed' };
    await w.checkPending();
    assert.equal(w.holds(asset)[0].landed, true);
    assert.equal(w.balance(asset), 0n);
    f.spendOnChain(payment.tx.nf[0]);
    await w.sync();
    assert.deepEqual(w.holds(asset), []);
    assert.equal(w.balance(asset), 0n);
  });
  test(path + ' lost acknowledgement needs a current scan and explicit release', async () => {
    const f = fixture(), { w } = f;
    if (direct) (await f.pay(true)).unknown();
    else { f.lost = true; await assert.rejects(f.pay(false), /lost reply/); }
    const { release } = w.holds(asset)[0];
    f.head = 9n;
    await assert.rejects(release(), /Hold kept|behind/);
    await assert.rejects(w.rescan({ gap: WIDE_GAP }), /behind/);
    assert.equal(w.block, 10n);
    f.head = 11n;
    f.lag = true;
    await assert.rejects(release(), /Hold kept/);
    f.lag = false;
    f.badRoot = true;
    await assert.rejects(w.rescan({ gap: WIDE_GAP }), /do not match/);
    assert.equal(w.balance(asset), 0n);
    f.badRoot = false;
    assert.equal(await release(), true);
    assert.equal(w.balance(asset), 100n);
    await f.pay(true);
    assert.equal(await release(), false);
    assert.equal(w.balance(asset), 0n);
  });
}

test('direct wallet releases a refusal or matching revert, never an uncertain receipt', async () => {
  const f = fixture(), { w } = f;
  const first = await f.pay(true);
  first.release();
  assert.equal(w.balance(asset), 100n);
  const second = await f.pay(true);
  first.release();
  const read = second.submitted(hash, f.read);
  assert.equal(await read(), null);
  for (const receipt of [new Error('timeout'), { transactionHash: '0x123', status: '0x0' }, { transactionHash: hash }]) {
    f.receipt = receipt;
    await assert.rejects(read());
    await w.checkPending();
    assert.equal(w.balance(asset), 0n);
    assert.equal(w.holds(asset)[0].release, null);
  }
  f.receipt = { transactionHash: hash, status: '0x0' };
  await w.checkPending();
  assert.equal(w.balance(asset), 100n);
});

test('only two consecutive relay misses offer release, and confirmation checks again', async () => {
  const f = fixture(), { w } = f;
  const payment = await f.pay(false);
  f.http = 404;
  f.status = { error: 'no such job' };
  await assert.rejects(payment.settled({ timeoutMs: 0 }), e => e.missingJob && e.rejected);
  for (const error of ['no such job', 'gateway unavailable', 'no such job']) {
    f.status = { error };
    await w.checkPending();
    assert.equal(w.holds(asset)[0].release, null);
  }
  await w.checkPending();
  const { release } = w.holds(asset)[0];
  f.http = 200;
  f.status = { state: 'sent' };
  await assert.rejects(release(), /remain held/);
  assert.equal(w.holds(asset)[0].release, null);
  f.status = { state: 'refused' };
  await w.checkPending();
  assert.equal(w.balance(asset), 100n);
});

test('a relay revert keeps the hold during polling and Refresh, an ordinary failure frees it', async () => {
  for (const poll of [true, false]) {
    for (const reverted of [true, false]) {
      const f = fixture(), payment = await f.pay(false);
      f.status = { state: 'failed', error: reverted ? 'reverted on chain' : 'gave up' };
      if (poll) await payment.settled();
      else await f.w.checkPending();
      assert.equal(f.w.balance(asset), reverted ? 0n : 100n);
      if (reverted) assert.equal(f.w.holds(asset)[0].reverted, true);
    }
  }
});

test('a wide scan updates the sealed cache at the same height without persisting payment holds', async () => {
  const writes = [];
  const store = { get: async () => writes.at(-1), set: async (_, bytes) => writes.push(bytes) };
  const f = fixture(store);
  await f.pay(false);
  assert.equal(writes.length, 1);
  await f.w.rescan({ gap: WIDE_GAP });
  assert.equal(writes.length, 2);
  assert.equal(f.w.balance(asset), 0n);
  const next = fixture(store);
  await next.w.sync();
  assert.equal(next.w.balance(asset), 100n);
  assert.deepEqual(next.w.holds(asset), []);
  assert.equal(writes.length, 2);
});
