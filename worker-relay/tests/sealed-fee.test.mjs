import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeFunctionData, encodeAbiParameters, parseAbi, parseAbiParameters } from 'viem';
import { ETH, makeLedger } from '../src/lib/income-ledger.js';
import { sanitizeBooks, sanitizeLedger } from '../../worker/src/relay-economics.js';
import { makeAbandonedSettles } from '../src/lib/abandoned-settles.js';
import { receiptDecision } from '../src/lib/settle-receipts.js';

const native = '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
const tac = '0x' + 'ab'.repeat(32), other = '0x' + 'cd'.repeat(32);
Object.assign(process.env, { RPC_URL: 'http://127.0.0.1:9', ETH_ASSET_ID: native.toUpperCase(), ETH_UNIT_SCALE: '10000000000' });
const { sealedFee, bookSettled, restoreSettlements } = await import('../src/settle-relay.js');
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
const ours = { transactionHash: hash, blockNumber: 700n, status: 'success', from: sender.toUpperCase(), to: POOL.toLowerCase(), gasUsed: 100000n, effectiveGasPrice: 1000000000n };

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

const noWait = async () => {};
const batch = [1, 2].map((feeUsd) => ({ jobId: 'private-' + feeUsd, feeUsd, feeToken: ETH, op: { neverKeep: true } }));
const checkpoint = (books) => JSON.parse(JSON.stringify(sanitizeBooks(books.snapshot())));

test('one gas cost and one credit per whole transaction, even across a buyback and restart', async () => {
  let cases = 0;
  for (const jobs of [batch.slice(0, 1), batch]) for (const taken of [false, true]) {
    for (const replay of ['overlap', 'again', 'restart']) {
      let books = makeLedger(), reads = 0;
      const client = { getTransactionReceipt: async () => { reads++; return ours; } };
      const run = (h) => bookSettled(jobs, h, { books, sender, client });
      if (replay === 'overlap') await Promise.all([run(hash), run(hash.toUpperCase())]);
      else await run(hash);
      const expected = jobs.length === 1 ? 1 : 3;
      if (taken) assert.equal(books.takeBuybackBase(), expected);
      if (replay === 'restart') {
        const saved = checkpoint(books);
        books = makeLedger();
        assert.equal(books.restore(saved), true);
      }
      await run(hash.toUpperCase());
      assert.equal(books.peekBuybackBase(), taken ? 0 : expected);
      const [d] = Object.values(books.snapshot().days);
      assert.deepEqual([d.settled, d.feeUsd.eth, d.gasEth, reads], [jobs.length, expected, 0.0001, 1]);
      cases++;
    }
  }
  assert.equal(cases, 12);
});

test('a receipt already read at inclusion needs no second RPC', async () => {
  const books = makeLedger();
  let calls = 0;
  const client = { getTransactionReceipt: async () => { calls++; throw Error('offline'); } };
  await bookSettled(batch, hash, { books, sender, client, receipt: ours, sleep: noWait });
  assert.deepEqual([calls, books.peekBuybackBase()], [0, 3]);
});

test('missing receipts survive the private heartbeat and recover once, without another submission', async () => {
  for (const restart of [false, true]) for (const missing of ['null', 'error']) {
    let books = makeLedger(), online = false, reads = 0, later;
    const client = { getTransactionReceipt: async () => {
      reads++;
      if (online) return ours;
      if (missing === 'null') return null;
      throw Error('down');
    } };
    const options = { client, sender, sleep: noWait, schedule: (fn) => { later = fn; } };
    await bookSettled(batch, hash, { ...options, books });
    assert.equal(reads, 2);
    assert.equal(books.peekBuybackBase(), 0);
    const saved = checkpoint(books);
    assert.doesNotMatch(JSON.stringify(saved), /private-|neverKeep/);
    assert.equal(JSON.stringify(sanitizeLedger(books.snapshot())).includes(hash), false);
    assert.equal(saved.receipts.pending.length, 1);
    if (restart) {
      books = makeLedger();
      later = null;
      await restoreSettlements({ ...options, books, fetchBooks: async () => ({ ledger: saved }) }).start();
    }
    online = true;
    await later();
    assert.equal(books.peekBuybackBase(), 3);
    assert.equal(checkpoint(books).receipts.pending.length, 0);
    await bookSettled(batch, hash, { ...options, books });
    assert.equal(books.peekBuybackBase(), 3);
  }
});

const hashFor = (n) => '0x' + n.toString(16).padStart(64, '0');
const offline = { client: { getTransactionReceipt: async () => null }, sleep: noWait, log() {}, schedule() {}, sender };

test('a late receipt preserves the original day, even after compaction and a restart', async () => {
  let t = Date.UTC(2026, 9, 15, 23, 59, 59);
  const books = makeLedger({ now: () => t });
  await bookSettled(batch, hash, { ...offline, books });
  t += 60000;
  for (let n = 1; n <= 260; n++) {
    const receipt = { ...ours, transactionHash: hashFor(n), blockNumber: 700n + BigInt(n) };
    await bookSettled(batch, hashFor(n), { books, sender, receipt });
  }
  assert.equal(books.takeBuybackBase(), 780);
  const saved = checkpoint(books);
  assert.ok(saved.receipts.through >= 701);
  const next = makeLedger({ now: () => t });
  let later;
  const client = { getTransactionReceipt: async () => ours };
  await restoreSettlements({ books: next, sender, client, schedule: (fn) => { later = fn; }, fetchBooks: async () => ({ ledger: saved }) }).start();
  await later();
  const first = { ...ours, transactionHash: hashFor(1), blockNumber: 701n };
  await bookSettled(batch, hashFor(1), { sender, books: next, receipt: first });
  await bookSettled(batch, hash, { sender, books: next, receipt: ours });
  assert.equal(next.peekBuybackBase(), 3);
  assert.equal(next.snapshot().days['2026-10-15'].settled, 2);
  assert.equal(next.snapshot().days['2026-10-16'].settled, 520);
});

test('a full retry queue does not stop confirmed settlements or a late restore', async () => {
  const books = makeLedger();
  for (let n = 1; n <= 256; n++) await bookSettled(batch, hashFor(n), { books, ...offline });
  await bookSettled(batch, hash, { books, sender, receipt: ours });
  assert.equal(books.takeBuybackBase(), 3);
  const saved = checkpoint(books);
  assert.equal(saved.receipts.pending.length, 256);
  const next = makeLedger();
  const restore = restoreSettlements({ ...offline, books: next, fetchBooks: async () => ({ ledger: saved }) });
  await bookSettled(batch, hash, { books: next, sender, receipt: ours });
  await bookSettled(batch, other, { books: next, sender, receipt: { ...ours, transactionHash: other } });
  assert.equal(next.peekBuybackBase(), 0);
  assert.equal(await restore.start(), true);
  assert.equal(next.peekBuybackBase(), 3);
  assert.equal(checkpoint(next).receipts.pending.length, 256);
});

test('reject incomplete checkpoints and malformed receipt fields before posting', async () => {
  const books = makeLedger();
  await bookSettled(batch, hash, { books, sender, receipt: ours });
  const saved = checkpoint(books);
  assert.deepEqual(sanitizeBooks(JSON.parse(JSON.stringify(saved))), saved);
  for (const bad of [{ pendingUsd: undefined }, { owedWei: null }, { days: null },
    { since: '2026-10-15' }, { since: '2026-10-15T00:00:00+00:00' }, { since: ['2026-10-15'] },
    { receipts: { ...saved.receipts, seen: [[hash, 1], [hash, 2]] } },
    { receipts: { ...saved.receipts, pending: [{ hash, op: 'not a fee' }] } }]) {
    const copy = { ...saved, ...bad };
    assert.equal(sanitizeBooks(copy), null);
    const after = makeLedger();
    assert.equal(after.restore(copy), false);
    assert.equal(after.peekBuybackBase(), 0);
    assert.equal(after.restore(saved), true);
  }
  for (const field of [{ blockNumber: true }, { blockNumber: 0n }, { gasUsed: -1n }, { effectiveGasPrice: null }]) {
    assert.equal(receiptDecision({ ...ours, ...field }, hash, { sender, pool: POOL }), null);
  }
});

test('a receipt arriving during a failed read and an abandoned settle correction both post once', async () => {
  const books = makeLedger();
  let unblock, acked = 0;
  const job = batch[0];
  const waiting = bookSettled([job], hash, { ...offline, books, client: { getTransactionReceipt: () => new Promise((resolve) => { unblock = resolve; }) } });
  const late = makeAbandonedSettles({
    getReceipt: async () => ours,
    ack: async () => { acked++; return { ok: true }; },
    onLanded: (fee, h, receipt) => bookSettled([fee], h, { books, sender, receipt }),
  });
  late.remember(job, [hash]);
  await late.sweep();
  assert.equal(books.peekBuybackBase(), 1);
  unblock(ours);
  await waiting;
  await bookSettled([job], hash, { books, sender, receipt: ours });
  assert.deepEqual([acked, books.peekBuybackBase(), Object.values(books.snapshot().days)[0].gasEth], [1, 1, 0.0001]);
});

test('a timed-out single resumes accounting after restart without the job or its exit recipe', async () => {
  let cases = 0;
  for (const posted of [false, true]) for (const replaced of [false, true]) for (const oursPaid of [false, true]) {
    const books = makeLedger(), next = makeLedger();
    const late = makeAbandonedSettles({
      onPending: (fee, hashes) => bookSettled([fee], hashes, { ...offline, books }),
    });
    const job = { ...batch[0], feeUsd: posted ? null : 1, exit: { privateExit: true } };
    await late.remember(job, replaced ? [other, hash] : [hash], posted ? 10n ** 15n : 0n);
    const saved = checkpoint(books);
    assert.equal(saved.pendingUsd, 0);
    assert.equal(saved.receipts.pending.length, 1);
    assert.doesNotMatch(JSON.stringify(saved), /private-|privateExit|neverKeep/);
    assert.ok(!JSON.stringify(sanitizeLedger(books.snapshot())).includes(hash));
    let later;
    const final = { ...ours, from: oursPaid ? sender : tac };
    const client = { getTransactionReceipt: async ({ hash: h }) => h === hash ? final : { ...ours, transactionHash: other, status: 'reverted' } };
    const opts = { books: next, client, sender, price: async () => 2000, schedule: fn => { later = fn; } };
    await restoreSettlements({ ...opts, fetchBooks: async () => ({ ledger: saved }) }).start();
    await later();
    if (replaced) await later();
    assert.equal(checkpoint(next).receipts.pending.length, 0);
    assert.equal(next.takeBuybackBase(), oursPaid ? (posted ? 2 : 1) : 0);
    await bookSettled([job], hash, { ...opts, receipt: final });
    assert.equal(next.peekBuybackBase(), 0);
    assert.equal(Object.values(next.snapshot().days)[0]?.settled ?? 0, oursPaid ? 1 : 0);
    cases++;
  }
  assert.equal(cases, 8);
});

test('a late posted fee priced during restore is kept once and an invalid pending amount is rejected', async () => {
  const books = makeLedger(), opts = { ...offline, books };
  const posted = { postedWei: 10n ** 15n };
  const previous = makeLedger();
  await bookSettled([posted], [hash], { ...offline, books: previous });
  const restore = restoreSettlements({ ...opts, fetchBooks: async () => ({ ledger: checkpoint(previous) }) });
  await bookSettled([posted], [hash], opts);
  await bookSettled([{ feeToken: ETH, feeUsd: 2 }], hash, { ...opts, receipt: ours });
  await restore.start();
  assert.equal(books.takeBuybackBase(), 2);
  await bookSettled([posted], [other], opts);
  const saved = checkpoint(books);
  for (const bad of [0, '-1', '1e18', '1'.repeat(79)]) {
    saved.receipts.pending[0].postedWei = bad;
    assert.equal(sanitizeBooks(saved), null);
  }
});

test('a timed-out batch keeps one fee total across replacements and single-job fallback', async () => {
  let cases = 0;
  for (const second of [{ type: 'transfer' }, { type: 'swap' }]) for (const fallback of [false, true]) for (const reverted of [false, true]) {
    const jobs = [{ ...batch[0], type: 'transfer' }, { ...batch[1], ...second }];
    const books = makeLedger();
    await bookSettled(jobs, [other, hash, hash], { books, ...offline });
    const saved = checkpoint(books);
    assert.equal(saved.pendingUsd, 0);
    assert.equal(saved.receipts.pending.length, 1);
    assert.doesNotMatch(JSON.stringify(saved), /private-|neverKeep/);
    const next = makeLedger();
    let later;
    const failed = { ...ours, transactionHash: other, status: 'reverted' };
    const client = { getTransactionReceipt: async ({ hash: h }) => h === hash ? ours : reverted ? failed : null };
    const opts = { books: next, client, sender, schedule: (fn) => { later = fn; } };
    await restoreSettlements({ ...opts, fetchBooks: async () => ({ ledger: saved }) }).start();
    if (fallback) {
      if (reverted) await bookSettled(jobs.slice(0, 1), other, { ...opts, receipt: failed });
      await bookSettled(jobs.slice(0, 1), hash, { ...opts, receipt: ours });
    }
    for (let n = 0; n < 2 && !next.peekBuybackBase(); n++) await later();
    assert.equal(next.takeBuybackBase(), 3);
    await bookSettled(jobs, hash, { ...opts, receipt: ours });
    const snap = checkpoint(next);
    assert.deepEqual([snap.pendingUsd, snap.receipts.pending.length, snap.receipts.seen], [0, 0, [[hash, 700]]]);
    const [day] = Object.values(snap.days);
    assert.deepEqual([day.gasEth, day.settled], [0.0001, 2]);
    cases++;
  }
  assert.equal(cases, 8);
});

test('a background sweep skips an in-flight read and a timed-out batch expires without credit', async () => {
  let t = Date.now(), later, release, calls = 0;
  const books = makeLedger({ now: () => t });
  const opts = { ...offline, books, schedule: (fn) => { later = fn; }, client: {
    getTransactionReceipt: async ({ hash: h }) => {
      if (h !== hash) return null;
      calls++;
      if (calls === 1) return new Promise((resolve) => { release = resolve; });
      return ours;
    },
  } };
  await bookSettled(batch, [other], opts);
  const active = bookSettled(batch, hash, opts);
  t += 2 * 3600_000 + 1;
  await later();
  assert.deepEqual([calls, books.peekBuybackBase(), checkpoint(books).receipts.pending.length], [1, 0, 1]);
  release(ours);
  await active;
  assert.equal(books.peekBuybackBase(), 3);
});
