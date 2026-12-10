// The leader's reads of Ethereum when an endpoint refuses a range or lags, the logs it never gives up on, the reset that needs every endpoint, and the
// settlement that waits for a call it sent instead of signing it again.
//   node tests/starfish-leader-reads.test.mjs
import assert from 'node:assert';
import { readLogs, mayGiveUp, allBehind, MAX_SPAN, GROW_AFTER } from '../starfish-leader/reads.mjs';
import { settle } from '../starfish-leader/ziren.mjs';

// ── an endpoint that refuses a range over 100 blocks (a free plan's limit): the read asks for fewer blocks, and keeps the width that went through ──
{
  const asked = [];
  const call = async (m, [f]) => {
    const a = Number(f.fromBlock), b = Number(f.toBlock);
    asked.push([a, b]);
    if (b - a + 1 > 100) throw new Error('eth_getLogs: query exceeds max block range 100');
    return Array.from({ length: b - a + 1 }, (_, i) => ({ blockNumber: a + i }));
  };
  const hexed = (fn) => (m, [f]) => fn(m, [{ ...f, fromBlock: parseInt(f.fromBlock, 16), toBlock: parseInt(f.toBlock, 16) }]);
  const span = { n: MAX_SPAN, good: 0 }, said = [];
  const got = await readLogs(hexed(call), { address: '0xa' }, 1000, 1433, { span, log: (o) => said.push(o) });
  assert.deepEqual(got.map((x) => x.blockNumber), Array.from({ length: 434 }, (_, i) => 1000 + i), 'every block, in order, once');
  assert.equal(span.n, 54, 'the width that went through (434, 217, 108, then 54) is kept for the next read');
  assert.equal(said.length, 1);
  assert.ok(said[0].logsRefused && said[0].askingFewer, 'the refusal is said, not silent');
  asked.length = 0;
  await readLogs(hexed(call), { address: '0xa' }, 2000, 2107, { span });
  assert.ok(asked.every(([a, b]) => b - a + 1 <= 54), 'the next read does not ask for more than went through');
  // the width grows back after enough requests in a row, probing toward the endpoint's own limit (100) and settling there: it does not keep asking for
  // more, so the refusals stop
  let refusals = 0, late = 0;
  const counted = hexed(async (m, [f]) => { const wide = f.toBlock - f.fromBlock + 1 > 100; if (wide) { refusals++; if (reads > 200) late++; } return call(m, [{ ...f, fromBlock: String(f.fromBlock), toBlock: String(f.toBlock) }]); });
  let reads = 0;
  for (; reads < 300; reads++) await readLogs(counted, { address: '0xa' }, 10_000 + reads * 400, 10_399 + reads * 400, { span });
  assert.equal(span.n, 100, 'it settled on the largest width the endpoint takes');
  assert.ok(refusals <= 8, `a few probes above the limit, not one every pass (${refusals})`);
  assert.equal(late, 0, 'none after it had settled');
}
// ── an answer too big for the endpoint, or one that timed out, is a reason to ask for fewer blocks too ──
for (const message of ['eth_getLogs: response size exceeded', 'The operation was aborted due to timeout', 'eth_getLogs: query returned more than 10000 results']) {
  let n = 0;
  const call = async (m, [f]) => { n++; if (parseInt(f.toBlock, 16) - parseInt(f.fromBlock, 16) + 1 > 8) throw new Error(message); return []; };
  assert.deepEqual(await readLogs(call, {}, 1, 100, { span: { n: MAX_SPAN, good: 0 } }), []);
  assert.ok(n > 1 && n < 40, `${message}: read in a few smaller requests (${n})`);
}
// ── what asking for fewer blocks does not help is thrown at once, for the caller to handle ──
{
  for (const message of ['block range extends beyond current head block', 'fetch failed', 'answered eth_getLogs with a web page, not JSON (HTTP 502)', 'eth_getLogs: rate limit exceeded', 'daily request limit reached for this key', 'eth_getLogs: too many requests']) {
    let n = 0;
    const span = { n: MAX_SPAN, good: 0 };
    await assert.rejects(readLogs(async () => { n++; throw new Error(message); }, {}, 1, 500, { span }), new RegExp(message.slice(0, 12)));
    assert.equal(n, 1, `${message}: one request, no halving`);
    assert.equal(span.n, MAX_SPAN, 'and the width is left as it was');
  }
  // a refusal no width gets past ends at one block, within a few requests, and teaches the width nothing
  let n = 0;
  const span = { n: MAX_SPAN, good: 0 };
  await assert.rejects(readLogs(async () => { n++; throw new Error('block range too large'); }, {}, 1, 5000, { span }), /too large/);
  assert.ok(n <= 14, `${n} requests down to one block`);
  assert.equal(span.n, MAX_SPAN);
  assert.equal(span.hi, undefined, 'and leaves no limit behind: nothing smaller went through');
}

// ── a landing is never given up on; anything else is, after the limit ──
assert.equal(mayGiveUp(true, 5, 200), false);
assert.equal(mayGiveUp(true, 200, 200), false, 'a landing the leader cannot take in after 200 passes is still tried, and said');
assert.equal(mayGiveUp(true, 100_000, 200), false);
assert.equal(mayGiveUp(false, 199, 200), false);
assert.equal(mayGiveUp(false, 200, 200), true, 'a malformed forced entry or deposit does not hold the cursor for good');

// ── a reset is for a chain every endpoint reads behind the node ──
{
  const node = { height: 5, state: '0xaa' };
  assert.equal(allBehind([], node), false, 'no endpoint answered: no reset');
  assert.equal(allBehind([{ height: 4, state: '0x99' }], node), true);
  assert.equal(allBehind([{ height: 4, state: '0x99' }, { height: 3, state: '0x98' }], node), true, 'both read it lower');
  assert.equal(allBehind([{ height: 4, state: '0x99' }, { height: 5, state: '0xaa' }], node), false, 'one that agrees with the node: the other lags');
  assert.equal(allBehind([{ height: 5, state: '0xbb' }, { height: 5, state: '0xcc' }], node), true, 'the same height with another state, on both');
  assert.equal(allBehind([{ height: 5, state: '0xbb' }, { height: 6, state: '0xdd' }], node), false, 'one reads the chain ahead of the node: no reset');
}

// ── the settlement waits for a call it sent: a failed read of its receipt is not a reason to sign it again ──
{
  const VER = '0x' + '5e'.repeat(20);
  let reads = 0, failing = 2;
  const rpc = { call: async (m) => {
    if (m === 'eth_call') return '0x';
    if (m === 'eth_getTransactionReceipt') { reads++; if (failing-- > 0) throw new Error('every endpoint failed'); return { status: '0x1', transactionHash: '0xh1', gasUsed: '0x10' }; }
    throw new Error(`unexpected ${m}`);
  } };
  const sent = [];
  // the call was sent and not mined in time (its hash known): the settlement waits for it, over the failed reads
  const send = async (to, data) => { sent.push(data); throw Object.assign(new Error('tx 0xh1 not mined in time'), { timedOut: true, hashes: ['0xh1'] }); };
  const t0 = Date.now();
  await settle({ rpc, send, from: '0xme', verifier: VER, calls: [{ data: '0xaaaaaaaa01' }] });
  assert.equal(sent.length, 1, 'the call was sent once');
  assert.ok(reads >= 3, `the receipt was asked for again after the reads that failed (${reads})`);
  assert.ok(Date.now() - t0 < 30_000);
}
console.log('leader reads: all passed');
