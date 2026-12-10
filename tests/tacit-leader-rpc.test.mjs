// The leader's RPC client with several endpoints: it moves on from one that refuses or fails, comes back to the first that answers, and does not
// try another for what is the call's own answer.
//   node tests/tacit-leader-rpc.test.mjs
import assert from 'node:assert';
import { makeRpc, seedTip, send } from '../tacit-leader/rpc.mjs';
import { sendTurnCall, TURN_GAS } from '../tacit-leader/seed.mjs';

const seen = [];
const answers = { 'https://a': (m) => ({ error: { code: -32602, message: 'Archive requests require a personal token' } }), 'https://b': (m) => ({ result: '0xb' }), 'https://c': (m) => ({ result: '0xc' }) };
const fetchImpl = async (url, o) => { const m = JSON.parse(o.body).method; seen.push(url); const a = answers[url](m); if (a instanceof Error) throw a; return { json: async () => a }; };
const rpc = makeRpc('https://a, https://b,https://c', { retries: 0, fetchImpl });
assert.equal(await rpc.call('eth_getLogs'), '0xb', 'a refuses (archive): b answers');
assert.deepEqual(seen, ['https://a', 'https://b']);
seen.length = 0;
assert.equal(await rpc.call('eth_blockNumber'), '0xb', 'b is used from then on, a is not asked first again');
assert.deepEqual(seen, ['https://b']);
// b goes down (a network error): c answers
answers['https://b'] = () => new Error('fetch failed');
seen.length = 0;
assert.equal(await rpc.call('eth_blockNumber'), '0xc');
assert.deepEqual(seen, ['https://b', 'https://c']);
// a revert is the call's own answer: thrown, no other endpoint asked
answers['https://c'] = () => ({ error: { code: 3, message: 'execution reverted' } });
seen.length = 0;
await assert.rejects(rpc.call('eth_call'), /execution reverted/);
assert.deepEqual(seen, ['https://c'], 'a revert is not tried elsewhere');
// every endpoint failing throws the last error
answers['https://c'] = () => new Error('down c');
answers['https://a'] = () => new Error('down a');
await assert.rejects(rpc.call('eth_blockNumber'), /down|fetch failed/);
// an endpoint that answers with a web page (a gateway error page) is passed over like one that is down, and said as that: its status, its
// domain, never its path (a key lives there)
{
  const page = (status) => ({ status, json: async () => { throw new SyntaxError('Unexpected token \'<\', "<!doctype "... is not valid JSON'); } });
  const urls = ['https://one.example.com/v2/KEYONE1234567890abcdef', 'https://two.example.org/KEYTWO1234567890abcdef', 'https://three.example.net/KEYTHREE1234567890abcdef'];
  const hit = [];
  const fetchPages = async (url, o) => { hit.push(url); if (url === urls[2]) return { status: 200, json: async () => ({ result: '0x3' }) }; return page(url === urls[0] ? 502 : 429); };
  const r1 = makeRpc(urls.join(','), { retries: 0, fetchImpl: fetchPages });
  assert.equal(await r1.call('eth_blockNumber'), '0x3', 'two endpoints answering with a web page: the third answers');
  assert.deepEqual(hit, urls, 'each was asked once, in order');
  const allPages = makeRpc(urls.join(','), { retries: 0, fetchImpl: async () => page(502) });
  const err = await allPages.call('eth_getLogs').then(() => null, (e) => e);
  assert.ok(err, 'every endpoint failing throws');
  assert.match(err.message, /answered eth_getLogs with a web page, not JSON \(HTTP 502\)/, 'said as a web page with its status, not as a parse error');
  assert.ok(!/Unexpected token/.test(err.message));
  assert.deepEqual(err.attempts.map((a) => a.split(':')[0]), ['example.com', 'example.org', 'example.net'], 'each endpoint named by its domain, in the order asked');
  assert.ok(!/KEY(ONE|TWO|THREE)/.test(JSON.stringify(err.attempts) + err.message), 'no path or key in what is reported');
}
assert.throws(() => makeRpc(' , '), /required/);

// the seed call's tip: twice the going rate, from 1 gwei to 5
assert.equal(seedTip(10_000_000n), 1_000_000_000n, 'a quiet network: 1 gwei');
assert.equal(seedTip(0), 1_000_000_000n);
assert.equal(seedTip(1_500_000_000n), 3_000_000_000n, 'twice the going rate');
assert.equal(seedTip(2_000_000_000n), 4_000_000_000n);
assert.equal(seedTip(9_000_000_000n), 5_000_000_000n, 'at most 5 gwei');
// a call's gas limit: the estimate padded, or the one given with no estimate asked. The seed call gives its own: sent on an epoch's first
// block, an estimate there is of a `turn` that writes nothing
{
  const asked = [];
  let raw = null;
  const node = { call: async (m, p) => {
    asked.push(m);
    if (m === 'eth_getTransactionCount') return '0x7';
    if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
    if (m === 'eth_estimateGas') return '0x6af9'; // 27385
    if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
    if (m === 'eth_sendRawTransaction') { raw = p[0]; return '0xhash'; }
    throw new Error(`unexpected ${m}`);
  } };
  // the gas limit of a signed EIP-1559 transaction: the fifth field of its list
  const limitOf = (hex) => {
    const b = Uint8Array.from(hex.slice(4).match(/../g), (x) => parseInt(x, 16));
    const read = (at) => {
      const c = b[at];
      if (c < 0x80) return { data: b.slice(at, at + 1), end: at + 1 };
      const long = c >= 0xc0 ? c > 0xf7 : c > 0xb7;
      const base = c >= 0xc0 ? (long ? 0xf7 : 0xc0) : long ? 0xb7 : 0x80;
      const head = long ? 1 + (c - base) : 1;
      const len = long ? [...b.slice(at + 1, at + head)].reduce((n, x) => n * 256 + x, 0) : c - base;
      return { data: b.slice(at + head, at + head + len), start: at + head, end: at + head + len };
    };
    let at = read(0).start;
    for (let i = 0; i < 4; i++) at = read(at).end;
    return [...read(at).data].reduce((n, x) => n * 256 + x, 0);
  };
  const key = `0x${'11'.repeat(32)}`, to = `0x${'22'.repeat(20)}`;
  await send(node, key, to, new Uint8Array([1, 2, 3, 4]), { chainId: 1, wait: false });
  assert.equal(limitOf(raw), Math.ceil(27385 * 1.25), 'the estimate, padded');
  asked.length = 0;
  await send(node, key, to, new Uint8Array([1, 2, 3, 4]), { chainId: 1, wait: false, gas: 90_000 });
  assert.equal(limitOf(raw), 90_000, 'the limit given');
  assert.ok(!asked.includes('eth_estimateGas'), 'no estimate asked');
  asked.length = 0;
  const call = node.call;
  node.call = async (m, p) => (m === 'eth_getTransactionReceipt' ? { status: '0x1', transactionHash: '0xhash' } : call(m, p));
  await sendTurnCall(node, key, to, { chainId: 1 });
  assert.equal(limitOf(raw), TURN_GAS, 'the seed call carries its own limit');
  assert.ok(!asked.includes('eth_estimateGas'));
  assert.ok(TURN_GAS >= 2 * 50_000, 'twice what a turn that writes the seed uses');
}
// a call sent everywhere goes to every endpoint at once and is taken as soon as one has it: a slow one does not hold it up, one that already has
// it counts, and it throws only once all refuse
{
  const key = `0x${'11'.repeat(32)}`, to = `0x${'22'.repeat(20)}`, urls = ['https://slow', 'https://quick', 'https://known'];
  const sent = [];
  let behave = { 'https://slow': 'hang', 'https://quick': 'ok', 'https://known': 'known' };
  const answer = (url, m, p) => {
    if (m === 'eth_sendRawTransaction') {
      sent.push(url);
      const b = behave[url];
      if (b === 'hang') return new Promise(() => {});
      if (b === 'known') return { error: { code: -32000, message: 'already known' } };
      if (b === 'refuse') return { error: { code: -32000, message: 'transaction underpriced' } };
      return { result: p[0] };
    }
    if (m === 'eth_getTransactionCount') return { result: '0x7' };
    if (m === 'eth_getBlockByNumber') return { result: { baseFeePerGas: '0x3b9aca00' } };
    if (m === 'eth_maxPriorityFeePerGas') return { result: '0x5f5e100' };
    return { error: { code: -32601, message: m } };
  };
  const fetchAll = async (url, o) => { const { method, params } = JSON.parse(o.body); const a = await answer(url, method, params); return { json: async () => a }; };
  const r = makeRpc(urls.join(','), { retries: 0, fetchImpl: fetchAll });
  const t0 = Date.now();
  const { hash } = await send(r, key, to, new Uint8Array([1]), { chainId: 1, wait: false, gas: 50_000, everywhere: true });
  assert.ok(Date.now() - t0 < 2000, 'not held up by the endpoint that does not answer');
  assert.match(hash, /^0x[0-9a-f]{64}$/);
  assert.deepEqual([...sent].sort(), [...urls].sort(), 'every endpoint was given it');
  sent.length = 0;
  behave['https://slow'] = 'ok';
  await send(r, key, to, new Uint8Array([1]), { chainId: 1, wait: false, gas: 50_000 });
  assert.equal(sent.length, 1, 'any other call goes to one endpoint, as before');
  behave = { 'https://slow': 'refuse', 'https://quick': 'refuse', 'https://known': 'refuse' };
  await assert.rejects(send(r, key, to, new Uint8Array([1]), { chainId: 1, wait: false, gas: 50_000, everywhere: true }), /underpriced/);
}
// an endpoint that hangs is passed over once the client's own time bound runs out, so a client made with a short one moves on in moments
{
  const hang = async (url, o) => {
    if (url === 'https://hang') return new Promise((_, no) => o.signal.addEventListener('abort', () => no(o.signal.reason)));
    return { json: async () => ({ result: '0x2a' }) };
  };
  const quick = makeRpc('https://hang,https://fine', { retries: 0, timeoutMs: 150, fetchImpl: hang });
  const t0 = Date.now(), alive = setTimeout(() => {}, 5000);   // (a time-bound signal does not keep the process up on its own; the leader's loop does)
  assert.equal(await quick.call('eth_blockNumber'), '0x2a');
  clearTimeout(alive);
  assert.ok(Date.now() - t0 < 1000, 'the hung endpoint cost about its time bound, not the default 45 seconds');
}
// a key another process also sends from: when the chain's count for it passes this call's nonce and no hash of the call has a receipt, the call gives
// up at once (`nonceTaken`) instead of waiting out its loop; with a receipt present at that moment it returns the receipt
{
  const key = `0x${'11'.repeat(32)}`, to = `0x${'22'.repeat(20)}`;
  const t0 = Date.now(), asked = [];
  const taken = { urls: ['u'], call: async (m) => {
    asked.push(m);
    if (m === 'eth_getTransactionCount') return asked.filter((x) => x === 'eth_getTransactionCount').length === 1 ? '0x5' : '0x6';   // pending 5 when signed, latest 6 later
    if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
    if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
    if (m === 'eth_sendRawTransaction') return '0xhash';
    if (m === 'eth_getTransactionReceipt') return null;
    throw new Error(`unexpected ${m}`);
  } };
  await assert.rejects(send(taken, key, to, new Uint8Array([1]), { chainId: 1, gas: 50_000, giveUpWhenNonceTaken: true }), (e) => e.nonceTaken === true && !e.timedOut && /taken by another transaction/.test(e.message));
  assert.ok(Date.now() - t0 < 20_000, 'it gave up within seconds, not after the 360 second loop');
  const same = { urls: ['u'], call: async (m) => {
    if (m === 'eth_getTransactionCount') return '0x5';
    if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
    if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
    if (m === 'eth_sendRawTransaction') return '0xhash';
    if (m === 'eth_getTransactionReceipt') return { status: '0x1', transactionHash: '0xhash' };
    throw new Error(`unexpected ${m}`);
  } };
  assert.equal((await send(same, key, to, new Uint8Array([1]), { chainId: 1, gas: 50_000, giveUpWhenNonceTaken: true })).status, '0x1', 'a call that mined is returned as before');
}
// a receipt that cannot be read (every endpoint failing, after their retries) is not the end of a wait for a call that was sent: with `keepPolling` the
// loop looks again and the call is returned when it is mined, sent ONCE (a caller that signed it again on the failed read paid for it twice); by
// default the failed read still throws, as for the V1 leader. `onStall` names the call that waits, with the read error.
{
  const key = `0x${'11'.repeat(32)}`, to = `0x${'22'.repeat(20)}`;
  const stub = (failReads) => {
    const st = { reads: 0, raws: [] };
    st.rpc = { urls: ['u'], call: async (m, p) => {
      if (m === 'eth_getTransactionCount') return '0x5';
      if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
      if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
      if (m === 'eth_sendRawTransaction') { st.raws.push(p[0]); return '0xhash'; }
      if (m === 'eth_getTransactionReceipt') { if (++st.reads <= failReads) throw new Error('eth_getTransactionReceipt: every endpoint failed'); return { status: '0x1', transactionHash: '0xhash' }; }
      throw new Error(`unexpected ${m}`);
    } };
    return st;
  };
  const stalls = [];
  const kept = stub(2);
  const r = await send(kept.rpc, key, to, new Uint8Array([1]), { chainId: 1, gas: 50_000, keepPolling: true, stallEvery: 1, onStall: (x) => stalls.push(x) });
  assert.equal(r.status, '0x1', 'the call is returned once it is mined');
  assert.equal(kept.raws.length, 1, 'it was sent once: a failed read is not a reason to sign it again');
  assert.ok(stalls.length >= 1 && /every endpoint failed/.test(stalls[0].readError) && stalls[0].hashes.length === 1, 'a waiting call says so, with the read error');
  const plain = stub(1);
  await assert.rejects(send(plain.rpc, key, to, new Uint8Array([1]), { chainId: 1, gas: 50_000 }), /every endpoint failed/, 'without keepPolling a failed read throws, as before');
  // a nonce the chain has passed, and a receipt that cannot be read: no verdict that another transaction took it (this call may be the one mined)
  const t0 = Date.now(), asked = { count: 0 }, rawsTaken = [];
  const unsure = { urls: ['u'], call: async (m, p) => {
    if (m === 'eth_getTransactionCount') return asked.count++ === 0 ? '0x5' : '0x6';
    if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
    if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
    if (m === 'eth_sendRawTransaction') { rawsTaken.push(p[0]); return '0xhash'; }
    if (m === 'eth_getTransactionReceipt') { if (++unsure.reads <= 7) throw new Error('receipt read failed'); return { status: '0x1', transactionHash: '0xhash' }; }
    throw new Error(`unexpected ${m}`);
  }, reads: 0 };
  const got = await send(unsure, key, to, new Uint8Array([1]), { chainId: 1, gas: 50_000, giveUpWhenNonceTaken: true, keepPolling: true });
  assert.equal(got.status, '0x1', 'the mined call is returned, not reported as taken by another transaction');
  assert.ok(Date.now() - t0 < 30_000);
}
// the fee cap is `feeCapMultiple` times the base fee plus the tip (2 by default): a call that must not be stranded by a rise of the base fee asks for more
{
  const key = `0x${'11'.repeat(32)}`, to = `0x${'22'.repeat(20)}`;
  const rawOf = async (opts) => {
    const raws = [];
    const rpc2 = { urls: ['u'], call: async (m, p) => {
      if (m === 'eth_getTransactionCount') return '0x5';
      if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
      if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
      if (m === 'eth_sendRawTransaction') { raws.push(p[0]); return '0xhash'; }
      throw new Error(`unexpected ${m}`);
    } };
    await send(rpc2, key, to, new Uint8Array([1]), { chainId: 1, gas: 50_000, wait: false, ...opts });
    return raws[0];
  };
  const base = 1_000_000_000n, tip = 100_000_000n;
  const cap = (n) => (base * BigInt(n) + tip).toString(16);
  const dflt = await rawOf({}), five = await rawOf({ feeCapMultiple: 5 });
  assert.ok(dflt.includes(cap(2)) && !dflt.includes(cap(5)), 'by default twice the base fee plus the tip');
  assert.ok(five.includes(cap(5)) && !five.includes(cap(2)), 'five times the base fee plus the tip when asked');
}
// `tend`: a call sent without waiting is still looked after: while the chain's count for the key has not passed its nonce it is sent again at the same
// nonce, 12.5% dearer each `bumpEvery` seconds, at most `maxBumps` times, and the looking stops when the nonce is used. Off by default.
{
  const key = `0x${'11'.repeat(32)}`, to = `0x${'22'.repeat(20)}`;
  const run = async ({ usedAfter, opts }) => {
    const raws = [];
    const rpc3 = { urls: ['u'], call: async (m, p) => {
      if (m === 'eth_getTransactionCount') return p[1] === 'latest' && raws.length >= usedAfter ? '0x6' : '0x5';
      if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
      if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
      if (m === 'eth_sendRawTransaction') { raws.push(p[0]); return '0xhash'; }
      throw new Error(`unexpected ${m}`);
    } };
    await send(rpc3, key, to, new Uint8Array([1]), { chainId: 1, gas: 50_000, wait: false, feeCapMultiple: 5, bumpEvery: 0.03, pollMs: 10, ...opts });
    await new Promise((r) => setTimeout(r, 400));
    return raws;
  };
  const first = 5_000_000_000n + 100_000_000n, bump = (x) => x * 1125n / 1000n + 1n;
  // a call never mined until it has been replaced twice: it is sent three times, each dearer than the last, and the looking stops when the nonce is used
  const three = await run({ usedAfter: 3, opts: { tend: true, maxBumps: 8 } });
  assert.equal(three.length, 3, 'sent again twice, then the nonce was used and it stopped');
  assert.ok(three[0].includes(first.toString(16)) && three[1].includes(bump(first).toString(16)) && three[2].includes(bump(bump(first)).toString(16)), 'each at the same nonce, 12.5% dearer');
  // a call mined at once is not sent again
  assert.equal((await run({ usedAfter: 1, opts: { tend: true, maxBumps: 8 } })).length, 1, 'mined: nothing more sent');
  // never mined: sent again at most maxBumps times
  assert.equal((await run({ usedAfter: 99, opts: { tend: true, maxBumps: 2 } })).length, 3, 'at most maxBumps replacements');
  // not asked: not looked after, as before
  assert.equal((await run({ usedAfter: 99, opts: {} })).length, 1, 'without tend a call that is not waited for is sent once');
  // a refusal of a replacement (already known, nonce too low) ends nothing badly: the next look at the count shows what happened
  {
    const raws = [];
    const flaky = { urls: ['u'], call: async (m, p) => {
      if (m === 'eth_getTransactionCount') return p[1] === 'latest' && raws.length >= 3 ? '0x6' : '0x5';
      if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
      if (m === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
      if (m === 'eth_sendRawTransaction') { raws.push(p[0]); if (raws.length === 2) throw new Error('replacement transaction underpriced'); return '0xhash'; }
      throw new Error(`unexpected ${m}`);
    } };
    await send(flaky, key, to, new Uint8Array([1]), { chainId: 1, gas: 50_000, wait: false, feeCapMultiple: 5, bumpEvery: 0.03, pollMs: 10, tend: true, maxBumps: 8 });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(raws.length, 3, 'a refused replacement does not stop the looking');
  }
}
console.log('leader rpc: all passed');
