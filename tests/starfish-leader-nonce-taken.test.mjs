// A payout (or announcement) whose nonce the V1 leader took must not hold the V2 leader's sending lock: the call can never be mined, and a wait for it
// that runs its bump loop holds every settlement queued behind the lock for minutes. With `giveUpWhenNonceTaken` it throws `nonceTaken` within seconds,
// the lock is released at once, and the exit ledger tries the payout again soon at the next nonce (a failure that is not counted).
//   node tests/starfish-leader-nonce-taken.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { send } from '../tacit-leader/rpc.mjs';
import { makeExitLedger, payExits } from '../tacit-leader/exits.mjs';

const src = readFileSync(fileURLToPath(new URL('../starfish-leader/leader.mjs', import.meta.url)), 'utf8');
// every call of the leader that waits for a receipt under its sending lock gives up when its nonce is taken
const under = src.split('\n').filter((l) => /withTxLock\(\(\) => sendTx\(/.test(l) && !/wait: false/.test(l));
assert.ok(under.length >= 2, 'the payout and the announcement sends are found');
for (const l of under) assert.match(l, /giveUpWhenNonceTaken: true/, `a send under the lock that cannot be given up: ${l.trim().slice(0, 90)}`);
const sendJournaledLine = src.split('\n').find((l) => l.startsWith('const sendJournaled'));
assert.match(sendJournaledLine, /giveUpWhenNonceTaken: true/);

// the lock as the leader has it, and a V1 transaction that takes the nonce right after the V2 landing's
let txLock = Promise.resolve();
const withTxLock = (fn) => { const r = txLock.then(fn); txLock = r.catch(() => {}); return r; };
const key = `0x${'11'.repeat(32)}`, to = `0x${'22'.repeat(20)}`;
let counts = 0;
const rpc = { urls: ['u'], call: async (m) => {
  if (m === 'eth_getTransactionCount') return ++counts === 1 ? '0x4603' : '0x4604';   // 4603 is free when signed, taken by the time it is looked at again
  if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
  if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
  if (m === 'eth_sendRawTransaction') return '0xhash';
  if (m === 'eth_getTransactionReceipt') return null;
  throw new Error(`unexpected ${m}`);
} };
const t0 = Date.now();
let laterRanAt = null;
const payout = withTxLock(() => send(rpc, key, to, new Uint8Array([1]), { chainId: 1, gas: 120_000, giveUpWhenNonceTaken: true, keepPolling: true, onStall: () => {} }));
const later = withTxLock(async () => { laterRanAt = Date.now() - t0; return 'settlement'; });
await assert.rejects(payout, (e) => e.nonceTaken === true && !e.timedOut);
assert.equal(await later, 'settlement', 'the next send in the lock ran');
assert.ok(laterRanAt < 20_000, `released within seconds (${laterRanAt} ms), not after the bump loop`);

// the ledger: such a failure is tried again after seconds, not the 30 s a failure rests, and counts no failure
{
  const ledger = makeExitLedger();
  ledger.owe(['0xa'], { now: 0, fresh: false });
  const log = [];
  let calls = 0;
  await payExits({ ledger, owed: async () => 5n, pay: async () => { calls++; throw Object.assign(new Error('nonce 4603 of 0x.. was taken by another transaction'), { nonceTaken: true }); }, now: () => 1_000, log: (o) => log.push(o) });
  assert.equal(calls, 1);
  assert.ok(log.some((o) => o.payOutFailed === '0xa' && o.nonceTaken === true && o.tries === 0));
  assert.deepEqual(ledger.due(1_000 + 4_000), [], 'not before 5 s');
  assert.deepEqual(ledger.due(1_000 + 5_000), ['0xa'], 'due again after 5 s');
  // an ordinary failure still rests 30 s
  ledger.owe(['0xb'], { now: 0, fresh: false });
  await payExits({ ledger, owed: async () => 5n, pay: async () => { throw new Error('reverted'); }, now: () => 1_000 });
  assert.ok(!ledger.due(1_000 + 29_000).includes('0xb') && ledger.due(1_000 + 30_000).includes('0xb'));
  // taken over and over (20 in a row) counts as a failure after all
  for (let i = 0; i < 20; i++) ledger.taken('0xa', 10_000 + i);
  const r = ledger.taken('0xa', 20_000);
  assert.equal(r.tries, 1, 'the 21st in a row counts as a failure');
  // the payout that does get through is let go as before
  await payExits({ ledger, owed: async () => 5n, pay: async () => '0xtx', now: () => 1_000_000, log: () => {} });
  assert.equal(ledger.has('0xa'), false);
}
// the V1 leader's call at the same nonce with a higher fee drops this one from the pool: it is not waited on until that call is mined (a block, and a look every
// 5 s after it): when the node has not known the call for 3 looks, it is sent again as it was, and "replacement transaction underpriced" says another call holds the nonce
{
  const mk = ({ known, resend }) => { const st = { sends: 0, lookups: 0, receiptAfter: null }; st.rpc = { urls: ['u'], call: async (m) => {
    if (m === 'eth_getTransactionCount') return '0x30';                      // the chain's count never passes the nonce: V1's call is not mined yet
    if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
    if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
    if (m === 'eth_sendRawTransaction') { if (++st.sends >= 2 && resend === 'underpriced') throw new Error('eth_sendRawTransaction: replacement transaction underpriced'); return '0xhash'; }
    if (m === 'eth_getTransactionByHash') { st.lookups++; return known ? { hash: '0xhash' } : null; }
    if (m === 'eth_getTransactionReceipt') return st.receiptAfter && Date.now() > st.receiptAfter ? { status: '0x1', transactionHash: '0xhash', blockNumber: '0x1', gasUsed: '0x5208' } : null;
    throw new Error(`unexpected ${m}`);
  } }; return st; };
  // 1: not known, and the node holds another call at the nonce: given up in seconds, long before the 5 s look after a block
  { const st = mk({ known: false, resend: 'underpriced' }); const t = Date.now();
    await assert.rejects(send(st.rpc, key, to, new Uint8Array([1]), { chainId: 1, gas: 120_000, giveUpWhenNonceTaken: true, keepPolling: true }), (e) => e.nonceTaken === true && /pool holds another call/.test(e.message));
    assert.ok(Date.now() - t < 8_000, `given up in ${Date.now() - t} ms`); assert.equal(st.sends, 2, 'sent again once, as it was'); }
  // 2: not known, and the node takes it again (it was evicted): no give-up, the call is mined in the end
  { const st = mk({ known: false, resend: 'accepted' }); st.receiptAfter = Date.now() + 6_000;
    const r = await send(st.rpc, key, to, new Uint8Array([1]), { chainId: 1, gas: 120_000, giveUpWhenNonceTaken: true, keepPolling: true });
    assert.equal(r.status, '0x1'); assert.ok(st.sends >= 2, 'it was sent again'); }
  // 3: known to the node: never sent again, never given up (before a count that passes the nonce)
  { const st = mk({ known: true, resend: 'underpriced' }); st.receiptAfter = Date.now() + 5_000;
    await send(st.rpc, key, to, new Uint8Array([1]), { chainId: 1, gas: 120_000, giveUpWhenNonceTaken: true, keepPolling: true });
    assert.equal(st.sends, 1, 'a call the node knows is not sent again'); }
  // 4: without the setting (the V1 leader's sends) nothing of this is done
  { const st = mk({ known: false, resend: 'underpriced' }); st.receiptAfter = Date.now() + 5_000;
    await send(st.rpc, key, to, new Uint8Array([1]), { chainId: 1, gas: 120_000 });
    assert.equal(st.lookups, 0, 'no lookups'); assert.equal(st.sends, 1); }
}
// the other process's call is in the pool first: this one is refused as underpriced, and goes at the next nonce at once (and only with the setting)
{
  const mk = () => { const st = { raws: [] }; st.rpc = { urls: ['u'], call: async (m) => {
    if (m === 'eth_getTransactionCount') return '0x30';
    if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
    if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
    if (m === 'eth_sendRawTransaction') { st.raws.push(p0); if (st.raws.length === 1) throw new Error('eth_sendRawTransaction: replacement transaction underpriced'); return '0xhash'; }
    if (m === 'eth_getTransactionReceipt') return { status: '0x1', transactionHash: '0xhash', blockNumber: '0x1', gasUsed: '0x5208' };
    throw new Error(`unexpected ${m}`);
  } }; return st; };
  const p0 = 1;
  const a = mk();
  const r = await send(a.rpc, key, to, new Uint8Array([1]), { chainId: 1, gas: 120_000, giveUpWhenNonceTaken: true, keepPolling: true });
  assert.equal(r.status, '0x1'); assert.equal(a.raws.length, 2, 'signed again at once');
  const b = mk();
  await assert.rejects(send(b.rpc, key, to, new Uint8Array([1]), { chainId: 1, gas: 120_000 }), /underpriced/, 'without the setting the refusal is the caller\'s, as before');
}

// `settle`: a nonce the other process took is no failure of the call: it is sent again at the next nonce, and the three tries are not used up
{
  const { settle } = await import('../starfish-leader/ziren.mjs');
  const { encode, hexOf } = await import('../starfish-leader/abi.mjs');
  const run = async (takenTimes) => {
    let taken = 0, sent = 0;
    const rpc = { call: async (m) => { if (m === 'eth_call') return hexOf(encode(['bytes'], ['0x'])); if (m === 'eth_blockNumber') return '0x10'; throw new Error('unexpected ' + m); } };
    const send = async () => {
      if (taken < takenTimes) { taken++; throw Object.assign(new Error('nonce 4603 of 0xme was taken by another transaction'), { nonceTaken: true }); }
      sent++; return { transactionHash: '0x1', gasUsed: '0x1', blockNumber: '0x10' };
    };
    await settle({ rpc, send, from: '0xme', verifier: '0x' + 'ab'.repeat(20), calls: [{ data: '0x12345678' }], log: () => {}, verified: async () => sent > 0 });
    return sent;
  };
  assert.equal(await run(7), 1, 'taken 7 times in a row (more than the 3 tries), and the call is sent once in the end');
  await assert.rejects(run(40), /failed 3 times|no call/, 'a key that is always taken does not hold the settlement for ever');
}
console.log('starfish leader nonce taken: ok');
