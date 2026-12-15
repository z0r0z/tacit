// A buyback transfer still unmined when its receipt wait ends stays in flight: it is not owed again, and the next pass sends nothing
// until the chain shows it mined, its nonce taken by another transaction, or it reverted.
//   node worker-relay/tests/r2-relay-buyback-inflight.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.RPC_URL ||= 'http://127.0.0.1:9';
process.env.BUYBACK_ADDR = '0x' + 'bb'.repeat(20);
process.env.BUYBACK_INCOME_BPS = '1000';
process.env.BUYBACK_KEEP_WEI = '0';
process.env.BUYBACK_MIN_SEND_WEI = '1';

const OWNER = '0x' + '0a'.repeat(20);
const chainState = { latestNonce: 5, receipts: new Map(), waitTimesOut: true, sends: [], nextNonce: 5, pendingNonce: 6 };
class TransactionReceiptNotFoundError extends Error { constructor() { super('not found'); this.name = 'TransactionReceiptNotFoundError'; } }
const publicClient = {
  getBalance: async () => 10n ** 18n,
  getBlock: async () => ({ baseFeePerGas: 1_000_000_000n }),
  waitForTransactionReceipt: async ({ hash }) => {
    if (chainState.waitTimesOut) throw Object.assign(new Error('Timed out while waiting for transaction'), { name: 'WaitForTransactionReceiptTimeoutError' });
    return chainState.receipts.get(hash) || { status: 'success', transactionHash: hash };
  },
  getTransactionReceipt: async ({ hash }) => { const r = chainState.receipts.get(hash); if (!r) throw new TransactionReceiptNotFoundError(); return r; },
  getTransactionCount: async () => chainState.latestNonce,
};
const wallet = {
  prepareTransactionRequest: async (req) => ({ ...req, nonce: chainState.nextNonce }),
  sendTransaction: async (req) => { const hash = '0x' + String(chainState.sends.length + 1).padStart(64, '0'); chainState.sends.push({ ...req, hash }); return hash; },
  request: async ({ method }) => { assert.equal(method, 'eth_getTransactionCount'); return '0x' + chainState.pendingNonce.toString(16); },
};
// The real client's methods are replaced in place (no module mocking, which Node 20 — what CI runs — does not have). ethUsdPrice reads the feed through publicClient.call, so it answers 3000 USD from the stub.
const real = await import('../src/lib/chain.js');
Object.assign(real.publicClient, publicClient, {
  call: async () => ({ data: '0x' + '00'.repeat(32) + (3000n * 10n ** 8n).toString(16).padStart(64, '0') + '00'.repeat(64) }),
});
const { payIncomeBuyback } = await import('../src/replenish.js');
const { ledger } = await import('../src/lib/income-ledger.js');
const OWED = 10n ** 15n;

test('a timed-out receipt keeps the transfer in flight; mined later, it is counted once', async () => {
  ledger.setOwed(OWED);
  await payIncomeBuyback(OWNER, wallet);
  assert.equal(chainState.sends.length, 1);
  assert.equal(chainState.sends[0].value, OWED);
  assert.ok(chainState.sends[0].maxPriorityFeePerGas != null, 'sent with sendFees()');
  assert.equal(ledger.owed(), 0n, 'not owed again on a receipt timeout');

  // Still pending: the next pass sends nothing.
  ledger.setOwed(ledger.owed() + 7n);
  await payIncomeBuyback(OWNER, wallet);
  assert.equal(chainState.sends.length, 1);
  assert.equal(ledger.owed(), 7n);

  // Mined: counted, and the next pass pays only what is owed now.
  chainState.receipts.set(chainState.sends[0].hash, { status: 'success', transactionHash: chainState.sends[0].hash });
  chainState.latestNonce = 6; chainState.nextNonce = 6; chainState.waitTimesOut = false;
  await payIncomeBuyback(OWNER, wallet);
  assert.equal(chainState.sends.length, 2);
  assert.equal(chainState.sends[1].value, 7n);
  assert.equal(ledger.owed(), 0n);
});

test('nonce taken by another transaction: the amount is owed again and paid once', async () => {
  chainState.waitTimesOut = true;
  ledger.setOwed(OWED);
  await payIncomeBuyback(OWNER, wallet);
  assert.equal(chainState.sends.length, 3);
  assert.equal(ledger.owed(), 0n);
  chainState.latestNonce = 7; chainState.nextNonce = 7; chainState.waitTimesOut = false;
  // First pass that sees the nonce used without a receipt: kept pending, nothing sent, nothing owed again.
  await payIncomeBuyback(OWNER, wallet);
  assert.equal(chainState.sends.length, 3, 'kept pending one more pass');
  assert.equal(ledger.owed(), 0n);
  await payIncomeBuyback(OWNER, wallet);
  assert.equal(chainState.sends.length, 4, 're-sent after the nonce went to another transaction');
  assert.equal(chainState.sends[3].value, OWED);
  assert.equal(ledger.owed(), 0n);
});

test('a reverted send is owed again at once', async () => {
  chainState.waitTimesOut = false;
  chainState.nextNonce = 8;
  const hash = '0x' + String(chainState.sends.length + 1).padStart(64, '0');
  chainState.receipts.set(hash, { status: 'reverted', transactionHash: hash });
  ledger.setOwed(OWED);
  await payIncomeBuyback(OWNER, wallet);
  assert.equal(ledger.owed(), OWED);
});

test('nonce used and receipt late on one endpoint: found on the next pass, counted once, not re-sent', async () => {
  chainState.waitTimesOut = true;
  chainState.nextNonce = 9; chainState.latestNonce = 9;
  ledger.setOwed(OWED);
  await payIncomeBuyback(OWNER, wallet);
  const n = chainState.sends.length;
  const h = chainState.sends[n - 1].hash;
  assert.equal(ledger.owed(), 0n);
  chainState.latestNonce = 10; chainState.nextNonce = 10; chainState.waitTimesOut = false;
  await payIncomeBuyback(OWNER, wallet);
  assert.equal(chainState.sends.length, n);
  assert.equal(ledger.owed(), 0n);
  chainState.receipts.set(h, { status: 'success', transactionHash: h });
  await payIncomeBuyback(OWNER, wallet);
  assert.equal(chainState.sends.length, n, 'nothing owed, nothing sent');
  assert.equal(ledger.owed(), 0n);
});

test('a receipt for another transaction with the same nonce: the transfer is owed again, not counted', async () => {
  chainState.waitTimesOut = false;
  chainState.nextNonce = 11;
  const hash = '0x' + String(chainState.sends.length + 1).padStart(64, '0');
  const other = '0x' + 'cd'.repeat(32);
  chainState.receipts.set(hash, { status: 'success', transactionHash: other });
  ledger.setOwed(OWED);
  await payIncomeBuyback(OWNER, wallet);
  assert.equal(ledger.owed(), OWED);
});
