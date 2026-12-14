import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeFunctionData, encodeAbiParameters, parseAbi, parseAbiParameters } from 'viem';
import { ETH, makeLedger } from '../src/lib/income-ledger.js';

const native = '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
const tac = '0x' + 'ab'.repeat(32), other = '0x' + 'cd'.repeat(32);
Object.assign(process.env, { RPC_URL: 'http://127.0.0.1:9', ETH_ASSET_ID: native.toUpperCase(), ETH_UNIT_SCALE: '10000000000' });
const { sealedFee, bookSettled } = await import('../src/settle-relay.js');
const { POOL } = await import('../src/lib/chain.js');

test('a sealed cETH payment enters the native ETH book and buyback base', async () => {
  const data = readFileSync(new URL('../../tests/fixtures/settle-split-0xf033a9be.hex', import.meta.url), 'utf8').trim();
  const [pv] = decodeFunctionData({ abi: parseAbi(['function settle(bytes,bytes,bytes[])']), data }).args;
  const fee = await sealedFee(pv, 2000, () => ({ ticker: 'cETH', floorUnits: 41000n }));
  assert.equal(fee.ok, true);
  const ledger = makeLedger();
  ledger.settled(fee);
  const books = ledger.snapshot();
  assert.deepEqual(Object.values(books.days)[0].feeUsd, { eth: 0.82, converted: 0, tac: 0, other: 0 });
  assert.equal(books.pendingUsd, 0.82);
  assert.equal(fee.feeToken, ETH);
});

// Only the tuple head through the fees offset and the fee array are read by pvFees.
const values = (legs) => encodeAbiParameters(parseAbiParameters('(uint256[7], (bytes32,uint256)[])'), [[Array(7).fill(0n), legs]]);

test('one leg must meet its floor and only native legs contribute USD in either order', async () => {
  const quote = (id) => ({ ticker: id === tac ? 'cTAC' : id === native ? 'tETH' : 'cETH', floorUnits: 200000n });
  let cases = 0;
  for (const price of [null, 2000]) for (const units of [100000n, 200000n]) {
    const e = [native, units], t = [tac, 200000n], atFloor = units === 200000n;
    const usd = atFloor ? 4 : 2;
    for (const [legs, admitted, dollars] of [
      [[e], atFloor, usd], [[e, e], atFloor, 2 * usd], [[t, e], true, usd], [[e, t], true, usd],
      [[t], true, 0], [[[other, units]], atFloor, 0], [[e, [other, units]], atFloor, usd], [[], false, 0],
    ]) {
      const fee = await sealedFee(values(legs), price, quote);
      assert.equal(fee.ok, admitted);
      assert.equal(fee.feeUsd, price && dollars ? dollars : null);
      const ledger = makeLedger();
      if (admitted) ledger.settled(fee);
      assert.equal(ledger.peekBuybackBase(), admitted && price ? dollars : 0);
      cases++;
    }
  }
  assert.equal(cases, 32);
});

test('missing quotes or invalid prices cannot turn into income', async () => {
  for (const pv of ['0x1234', values([[native, 200000n]])]) {
    const fee = await sealedFee(pv, 2000, () => null);
    assert.equal(fee.ok, false);
    assert.equal(fee.feeUsd, null);
  }
  const mixed = values([[native, 200000n], [tac, 200000n]]);
  const fee = await sealedFee(mixed, 2000, (id) => id === tac ? { ticker: 'cTAC', floorUnits: 1n } : null);
  assert.equal(fee.ok, true);
  assert.equal(fee.feeUsd, null);
  for (const price of [0, -1, NaN, Infinity]) {
    const unpriced = await sealedFee(mixed, price, () => ({ ticker: 'cETH', floorUnits: 1n }));
    assert.equal(unpriced.ok, true);
    assert.equal(unpriced.feeUsd, null);
  }
});

const sender = '0x' + 'ab'.repeat(20), hash = '0x' + '12'.repeat(32);
const ours = { transactionHash: hash, status: 'success', from: sender.toUpperCase(), to: POOL.toLowerCase(), gasUsed: 100000n, effectiveGasPrice: 1000000000n };

test('a different sender can settle the job without earning the relay any ETH', async () => {
  const fee = await sealedFee(values([[native, 200000n]]), 2000, () => ({ ticker: 'cETH', floorUnits: 1n }));
  for (const receipt of [ours, { ...ours, from: POOL }, { ...ours, to: sender }, { ...ours, status: 'reverted' }, { ...ours, transactionHash: other }, null]) {
    const books = makeLedger();
    const client = { getTransactionReceipt: async () => receipt };
    await bookSettled([fee], hash, { client, sender, books });
    assert.equal(books.peekBuybackBase(), receipt === ours ? 4 : 0);
    const days = Object.values(books.snapshot().days);
    assert.equal(days.length, receipt === ours ? 1 : 0);
    if (receipt === ours) assert.equal(days[0].gasEth, 0.0001);
  }
});

test('a receipt retry books a batch once, and no receipt credits nothing', { timeout: 5000 }, async () => {
  const jobs = [1, 2].map((feeUsd) => ({ feeUsd, feeToken: ETH }));
  await Promise.all([true, false].map(async (recovers) => {
    const books = makeLedger();
    let reads = 0;
    const client = { getTransactionReceipt: async () => {
      if (++reads === 1 || !recovers) throw new Error('receipt unavailable');
      return ours;
    } };
    await bookSettled(jobs, hash, { client, sender, books });
    assert.equal(reads, 2);
    assert.equal(books.peekBuybackBase(), recovers ? 3 : 0);
    if (recovers) assert.equal(Object.values(books.snapshot().days)[0].gasEth, 0.0001);
  }));
});
