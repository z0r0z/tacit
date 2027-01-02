// The relay that completes Starfish TAC deposit boxes (server/starfish-move.mjs): what it sends, what it refuses and what that can cost it.
//   node tests/starfish-move-relay.test.mjs
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { makeStarfishMove, decodeComplete, idOf, BOXES, SEL_COMPLETE } from '../server/starfish-move.mjs';
import { API_CARRIED } from '../server/sealed-api.mjs';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const KEY = '11'.repeat(32);   // a test key, holding nothing
const w = (x) => BigInt(x).toString(16).padStart(64, '0');
const NOW = 1_800_000_000_000, SECS = NOW / 1000;
const GWEI = 10n ** 9n, TAC = 10n ** 18n;
let relay;
const call = ({ asset = 2, owner = '0x' + '22'.repeat(20), tip = 100n * TAC, tipTo = relay, validUntil = SECS + 1800, body = 7 } = {}) =>
  `0x${SEL_COMPLETE}${w(asset)}${w(owner)}${w(5)}${w(5)}${w(body)}${w('0x' + '33'.repeat(20))}${w(tip)}${w(tipTo)}${w(validUntil)}${w(320)}${w(65)}${'ab'.repeat(65)}${'00'.repeat(31)}`;

function setup({ env = {}, pollMs = 3600e3, estimate = 400_000n, revert = false, base = GWEI / 2n, sendFails = false, balance = 10n ** 18n, ownSends = false } = {}) {
  const sent = [], asked = [], open = [];
  let t = NOW;
  const s = { revert: false };
  const rpc = async (method, params) => {
    asked.push(method);
    if (method === 'eth_estimateGas') { if (revert || s.revert || s.bad?.(params[0].data)) throw Object.assign(new Error('execution reverted'), { revert: true }); if (!ownSends) assert.equal(params[0].to, BOXES); return '0x' + estimate.toString(16); }
    if (method === 'eth_getBlockByNumber') return { baseFeePerGas: '0x' + (s.base ?? base).toString(16) };
    if (method === 'eth_maxPriorityFeePerGas') return '0x' + (GWEI / 10n).toString(16);
    if (method === 'eth_getTransactionCount') return params[1] !== 'latest' ? '0x0' : s.used != null ? '0x' + s.used.toString(16) : s.receipt || s.receiptFor ? '0xffff' : '0x0';   // (a chain that has a receipt has counted its transaction)
    if (method === 'eth_getBalance') return '0x' + balance.toString(16);
    if (method === 'eth_sendRawTransaction') { if (sendFails) throw new Error('timeout'); open.push(params[0]); if (s.refuse) throw new Error('timeout'); return '0x'; }
    if (method === 'eth_getTransactionReceipt') return s.receiptFor ? s.receiptFor(params[0]) : s.receipt || null;
    if (method === 'eth_call') { const r = s.reads?.[params[0].to.toLowerCase()]; if (r) return r; throw new Error('no read'); }
    throw new Error(method);
  };
  // 1 TAC = 0.00001 ETH
  const h = makeStarfishMove({ env: { STARFISH_MOVE_RELAY_KEY: KEY, ...env }, rpc, now: () => t, pollMs, log: () => {}, send: async (raw) => { if (sendFails) throw new Error('timeout'); sent.push(raw); }, price: async () => [10n ** 8n, 10n ** 13n] });
  relay = h.relay;
  const ask = async (method, url, body, ip = '10.0.0.1') => {
    const req = Readable.from(body == null ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
    Object.assign(req, { method, url, headers: {}, socket: { remoteAddress: ip } });
    let status = 0, text = '';
    await h(req, { writeHead: (s) => { status = s; }, end: (x) => { text = x || ''; } });
    return { status, body: text ? JSON.parse(text) : null };
  };
  return Object.assign(s, { ask, sent, open, asked, own: h.own, post: (data, ip) => ask('POST', '/starfish-move/complete', { data }, ip), tick: (ms) => { t += ms; } });
}

await check('off without a key', () => {
  assert.equal(makeStarfishMove({ env: {} }), null);
  assert.equal(makeStarfishMove({ env: { STARFISH_MOVE_RELAY_KEY: 'nope' }, log: () => {} }), null);
});
await check('a quote names the relay and a tip in whole value units', async () => {
  const s = setup(), r = await s.ask('GET', '/starfish-move/quote');
  assert.equal(r.status, 200);
  assert.match(r.body.relay, /^0x[0-9a-f]{40}$/);
  assert.equal(BigInt(r.body.tip) % 10n ** 10n, 0n);
  assert.ok(BigInt(r.body.tip) > 30n * TAC && BigInt(r.body.tip) < 100n * TAC, r.body.tip);
});
await check('only the canonical encoding of a completion is read', () => {
  setup();
  const good = call();
  assert.equal(decodeComplete(good).asset, 2n);
  for (const bad of [good + '00', good.slice(0, -2), '0x4c66168c' + good.slice(10), good.slice(0, -2) + '01', good.replace(w(320), w(352)), '0x' + SEL_COMPLETE, good.slice(0, 10 + 64) + 'f'.repeat(64) + good.slice(10 + 128)]) {
    assert.throws(() => decodeComplete(bad), /not a box completion/);
  }
});
await check('a valid completion is simulated, sent once, and the same data again is the same job', async () => {
  const s = setup(), data = call();
  const r = await s.post(data);
  assert.equal(r.status, 200);
  assert.equal(r.body.state, 'sent');
  assert.equal(r.body.id, idOf(data));
  assert.equal(s.sent.length, 1);
  assert.equal((await s.post(data)).body.txHash, r.body.txHash);
  assert.equal(s.sent.length, 1);
  assert.equal((await s.ask('GET', `/starfish-move/status/${r.body.id}`)).body.state, 'sent');
});
await check('refused: another asset, another tip address, a signature about to expire or good for too long', async () => {
  const s = setup();
  for (const o of [{ asset: 5 }, { asset: 0 }, { tipTo: '0x' + '44'.repeat(20) }, { tipTo: '0x' + '00'.repeat(20) }, { validUntil: SECS + 60 }, { validUntil: SECS + 7200 }]) assert.equal((await s.post(call(o))).status, 400, JSON.stringify(o));
  assert.equal(s.sent.length, 0);
  assert.ok(!s.asked.includes('eth_estimateGas'));
});
await check('refused: a tip that does not cover the gas, with the tip that would', async () => {
  const s = setup(), r = await s.post(call({ tip: TAC }));
  assert.equal(r.status, 402);
  assert.ok(BigInt(r.body.needTip) > TAC);
  assert.equal(s.sent.length, 0);
});
await check('refused: a completion that does not simulate, or that takes too much gas', async () => {
  const a = setup({ revert: true });
  assert.equal((await a.post(call())).status, 400);
  const b = setup({ estimate: 3_000_000n });
  assert.equal((await b.post(call({ tip: 10_000n * TAC }))).status, 400);
  assert.equal(a.sent.length + b.sent.length, 0);
});
await check('what it signs can cost no more than the tip is worth', async () => {
  const { makeEvmTx } = await import('../dapp/evm-tx.js');
  assert.ok(makeEvmTx);
  const tip = 40n * TAC, s = setup({ estimate: 400_000n, base: GWEI / 2n });
  assert.equal((await s.post(call({ tip }))).status, 200);
  // RLP of an EIP-1559 transaction: [chainId, nonce, prio, maxFee, gas, ...]
  const b = Buffer.from(s.sent[0].slice(4), 'hex');
  let at = 1 + (b[0] > 0xf7 ? b[0] - 0xf7 : 0);
  const next = () => { const c = b[at++]; if (c < 0x80) return BigInt(c); const len = c - 0x80; const v = len ? BigInt('0x' + b.subarray(at, at + len).toString('hex')) : 0n; at += len; return v; };
  const [chainId, , , maxFee, gas] = [next(), next(), next(), next(), next()];
  assert.equal(chainId, 1n);
  assert.ok(maxFee * gas <= tip * 10n ** 13n / TAC, `${maxFee} x ${gas}`);
});
await check('a completion goes out privately, and the next one takes the next nonce though no node has seen the first', async () => {
  const s = setup();
  assert.equal((await s.post(call({ owner: '0x' + '51'.repeat(20) }))).status, 200);
  assert.equal((await s.post(call({ owner: '0x' + '52'.repeat(20) }))).status, 200);
  assert.equal(s.open.length, 0);
  assert.equal(s.sent.length, 2);
});
await check('a completion whose box was taken from under it never reaches the public mempool: only its nonce is taken back', async () => {
  const s = setup({ pollMs: 5 }), wait = () => new Promise((ok) => setTimeout(ok, 120));
  assert.equal((await s.post(call())).status, 200);
  s.revert = true;
  await wait();
  assert.equal(s.open.length, 0);
  s.tick(80e3);
  await wait();
  assert.equal(s.open.length, 1);
  assert.notEqual(s.open[0], s.sent[0]);
  assert.ok(s.open[0].length < 300);
  s.revert = false;
  s.tick(200e3);
  await wait();
  assert.ok(!s.open.includes(s.sent[0]));
});
await check('a completion that stalls but still simulates is offered publicly after a while', async () => {
  const s = setup({ pollMs: 5 }), wait = () => new Promise((ok) => setTimeout(ok, 120));
  assert.equal((await s.post(call())).status, 200);
  s.tick(200e3);
  await wait();
  assert.ok(s.open.length >= 1 && s.open.every((r) => r === s.sent[0]));
});
await check('an ETH box is quoted in wei and completed when its tip covers the gas', async () => {
  const s = setup(), q = await s.ask('GET', '/starfish-move/quote-eth');
  assert.equal(q.status, 200);
  assert.ok(BigInt(q.body.tip) > 10n ** 14n && BigInt(q.body.tip) < 10n ** 15n, q.body.tip);
  assert.equal((await s.post(call({ asset: 1, tip: 10n ** 12n }))).status, 402);
  assert.equal((await s.post(call({ asset: 1, tip: BigInt(q.body.tip) }))).status, 200);
  assert.equal(s.sent.length, 1);
});
const word = (n) => BigInt.asUintN(256, BigInt(n)).toString(16).padStart(64, '0');
const feed = (answer, at) => '0x' + word(1) + word(answer) + word(at) + word(at) + word(1);
await check('a DAI box is priced from Chainlink ETH/USD and a stale or broken feed prices nothing', async () => {
  const s = setup(), CL = '0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419';
  s.reads = { [CL]: feed(250_000_000_000n, Math.floor(NOW / 1000)) };            // 2,500 USD per ETH
  const q = await s.ask('GET', '/starfish-move/quote-dai');
  assert.equal(q.status, 200);
  const dai = BigInt(q.body.tip), eth = BigInt((await s.ask('GET', '/starfish-move/quote-eth')).body.tip);
  assert.ok(dai > eth * 2400n && dai < eth * 2600n, `${dai} vs ${eth}`);        // the same gas costs about 2,500 DAI per ETH
  assert.equal((await s.post(call({ asset: 3, tip: dai / 10n }))).status, 402);
  assert.equal((await s.post(call({ asset: 3, tip: dai }))).status, 200);
  const old = setup(); old.reads = { [CL]: feed(250_000_000_000n, Math.floor(NOW / 1000) - 4 * 3600) };
  assert.equal((await old.ask('GET', '/starfish-move/quote-dai')).status, 503);
  const neg = setup(); neg.reads = { [CL]: feed(-5n, Math.floor(NOW / 1000)) };
  assert.equal((await neg.ask('GET', '/starfish-move/quote-dai')).status, 503);
  assert.equal((await setup().ask('GET', '/starfish-move/quote-dai')).status, 503);
});
await check('a wstETH box is priced from its own stETH rate and an odd rate prices nothing', async () => {
  const s = setup(), W = '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0';
  s.reads = { [W]: '0x' + word(12n * 10n ** 17n) };                              // 1.2 stETH per wstETH
  const q = await s.ask('GET', '/starfish-move/quote-wsteth');
  assert.equal(q.status, 200);
  const eth = BigInt((await s.ask('GET', '/starfish-move/quote-eth')).body.tip), ws = BigInt(q.body.tip);
  assert.ok(ws < eth && ws > eth * 80n / 100n, `${ws} vs ${eth}`);               // a wstETH is worth more than an ETH, so its tip is smaller
  assert.equal((await s.post(call({ asset: 4, tip: ws }))).status, 200);
  for (const bad of [0n, 10n ** 17n, 10n ** 20n]) { const x = setup(); x.reads = { [W]: '0x' + word(bad) }; assert.equal((await x.ask('GET', '/starfish-move/quote-wsteth')).status, 503); }
});
await check('one open completion per box owner', async () => {
  const s = setup();
  assert.equal((await s.post(call({ body: 1 }))).status, 200);
  assert.equal((await s.post(call({ body: 2 }))).status, 409);
});
await check('a day’s gas is capped, and an empty key sends nothing', async () => {
  const a = setup({ env: { STARFISH_MOVE_DAILY_WEI: '1000' } });
  assert.equal((await a.post(call())).status, 503);
  const b = setup({ balance: 0n });
  assert.equal((await b.post(call())).status, 503);
  assert.equal(a.sent.length + b.sent.length, 0);
});
await check('an ETH completion that landed gives its reservation back to the day; one that reverted, or paid in TAC, does not', async () => {
  const wait = () => new Promise((ok) => setTimeout(ok, 40)), env = { STARFISH_MOVE_DAILY_WEI: String(10n ** 15n) };   // room for one or two at a time
  const many = async (receipt, over) => {
    const s = setup({ pollMs: 5, env }); s.receipt = receipt;
    let took = 0;
    for (let i = 0; i < 6; i++) { if ((await s.post(call({ body: i + 1, owner: '0x' + w(i + 1).slice(24), ...over }))).status === 200) took++; await wait(); }
    return took;
  };
  assert.equal(await many({ status: '0x1' }, { asset: 1, tip: 10n ** 15n }), 6);
  assert.ok(await many({ status: '0x0' }, { asset: 1, tip: 10n ** 15n }) < 6);
  assert.ok(await many({ status: '0x1' }, { asset: 2, tip: 100n * TAC }) < 6);
  assert.ok(await many(null, { asset: 1, tip: 10n ** 15n }) < 6);
});
await check('a configured ceiling on TAC’s price holds against a pumped read', async () => {
  const s = setup({ env: { STARFISH_MOVE_MAX_WEI_PER_TAC: '1000000' } });
  assert.equal((await s.post(call({ tip: 100n * TAC }))).status, 402);
});
await check('a client that keeps failing is stopped, and so is one that keeps sending', async () => {
  const a = setup({ revert: true });
  for (let i = 0; i < 8; i++) assert.equal((await a.post(call({ body: i + 1 }))).status, 400);
  assert.equal((await a.post(call({ body: 99 }))).status, 429);
  a.tick(11 * 60e3);
  const b = setup({ env: { STARFISH_MOVE_DAILY_WEI: String(10n ** 18n) } });
  for (let i = 0; i < 30; i++) assert.equal((await b.post(call({ body: i + 1, owner: '0x' + w(i + 1).slice(24) }))).status, 200);
  assert.equal((await b.post(call({ body: 99, owner: '0x' + '55'.repeat(20) }))).status, 429);
});
await check('forty completions may be in flight at once and no more, and one read of the chain a round answers for all of them', async () => {
  const s = setup({ pollMs: 100, env: { STARFISH_MOVE_DAILY_WEI: String(10n ** 18n) } }), one = (i) => s.post(call({ body: i + 1, owner: '0x' + w(i + 1).slice(24) }), `10.0.1.${i}`);
  const got = await Promise.all(Array.from({ length: 41 }, (_, i) => one(i)));
  assert.deepEqual([got.filter((r) => r.status === 200).length, got.filter((r) => r.status === 429 && /busy/.test(r.body.error)).length], [40, 1]);
  assert.equal(new Set(got.filter((r) => r.status === 200).map((r) => r.body.txHash)).size, 40, 'a nonce each');
  s.asked.length = 0;
  await new Promise((ok) => setTimeout(ok, 450));
  const counts = s.asked.filter((m) => m === 'eth_getTransactionCount').length;
  assert.ok(counts >= 2 && counts <= 10, `${counts} reads for forty jobs`);
  assert.ok(!s.asked.includes('eth_getTransactionReceipt'), 'no receipt is asked for while no nonce is used');
});
await check('a send of the relay’s own goes behind completions in flight when its caller says so: one at a time, never behind one that is stuck, and not after one that did not land', async () => {
  const OTHER = '0x' + '77'.repeat(20), box = (i) => call({ body: i, owner: '0x' + w(i).slice(24) }), wait = () => new Promise((ok) => setTimeout(ok, 60));
  const own = (s, data, over = {}) => s.own.send({ to: OTHER, data, until: BigInt(SECS + 100), label: 'swap', aside: true, sealed: true, beside: true, ...over });
  const s = setup({ ownSends: true });
  for (let i = 1; i <= 3; i++) assert.equal((await s.post(box(i))).status, 200);
  await assert.rejects(own(s, '0x10', { beside: false }), (e) => e.status === 409);
  const j = await own(s, '0x11');
  assert.deepEqual([j.state, j.nonce, j.behind], ['sent', 3n, 3]);
  await assert.rejects(own(s, '0x12'), (e) => e.status === 409, 'one at a time');
  assert.equal((await s.post(box(4))).status, 200, 'completions go on behind it');
  // two asked for at the same moment: one goes
  const t = setup({ ownSends: true }); await t.post(box(1));
  assert.deepEqual((await Promise.allSettled([own(t, '0x11'), own(t, '0x12')])).map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  const u = setup({ ownSends: true }); await u.post(box(1)); u.tick(76e3);
  await assert.rejects(own(u, '0x11'), (e) => e.status === 409, 'behind one that is stuck it would run out of its own time');
  // one that went out behind others and was taken back: the next waits for an empty relay, for half an hour
  const v = setup({ ownSends: true, pollMs: 5 }); await v.post(box(1));
  const lost = await own(v, '0x11');
  v.tick(131e3); await wait();
  assert.ok(v.open.length >= 1, 'its nonce is taken back');
  const cancels = new Set(lost.hashes.slice(1)); v.receiptFor = (h) => (h === lost.txHash ? null : { status: '0x1', cancel: cancels.has(h) });
  await wait();
  assert.equal(lost.state, 'dropped');
  v.receiptFor = () => null;
  await v.post(box(2));
  await assert.rejects(own(v, '0x12'), (e) => e.status === 409);
  v.tick(31 * 60e3); await v.post(box(3)).catch(() => {});
  v.receiptFor = () => ({ status: '0x1' }); await wait(); v.receiptFor = () => null;
  assert.equal((await v.post(box(4))).status, 400, 'its signature is over by now');
  assert.equal((await v.post(call({ body: 5, validUntil: SECS + 31 * 60 + 1000 }))).status, 200);
  assert.equal((await own(v, '0x13', { until: BigInt(SECS + 4000) })).behind, 1, 'and after that it may again');
});
await check('a send whose answer is lost stays a sent job', async () => {
  const s = setup({ sendFails: true }), r = await s.post(call());
  assert.equal(r.status, 200);
  assert.equal(r.body.state, 'sent');
  assert.match(r.body.txHash, /^0x[0-9a-f]{64}$/);
});
await check('a send whose nonce another transaction took ends as dropped, and frees its box', async () => {
  let latest = 0;
  const rpc = async (method, params) => {
    if (method === 'eth_estimateGas') return '0x61a80';
    if (method === 'eth_getBlockByNumber') return { baseFeePerGas: '0x1dcd6500' };
    if (method === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
    if (method === 'eth_getTransactionCount') return '0x' + (params[1] === 'latest' ? latest : 0).toString(16);
    if (method === 'eth_getBalance') return '0xde0b6b3a7640000';
    if (method === 'eth_sendRawTransaction') throw new Error('timeout');
    if (method === 'eth_getTransactionReceipt') return null;
    throw new Error(method);
  };
  const h = makeStarfishMove({ env: { STARFISH_MOVE_RELAY_KEY: KEY }, rpc, now: () => NOW, pollMs: 5, log: () => {}, price: async () => [10n ** 8n, 10n ** 13n] });
  const ask = async (method, url, body) => {
    const req = Readable.from(body == null ? [] : [Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method, url, headers: {}, socket: { remoteAddress: '10.0.0.1' } });
    let status = 0, text = '';
    await h(req, { writeHead: (x) => { status = x; }, end: (x) => { text = x || ''; } });
    return { status, body: JSON.parse(text) };
  };
  const r = await ask('POST', '/starfish-move/complete', { data: call({ body: 1 }) });
  assert.equal(r.body.state, 'sent');
  await new Promise((ok) => setTimeout(ok, 120));
  assert.equal((await ask('GET', `/starfish-move/status/${r.body.id}`)).body.state, 'sent', 'an unused nonce keeps it open');
  latest = 1;
  let s;
  for (let i = 0; i < 100; i++) { s = (await ask('GET', `/starfish-move/status/${r.body.id}`)).body.state; if (s !== 'sent') break; await new Promise((ok) => setTimeout(ok, 20)); }
  assert.equal(s, 'dropped');
  assert.equal((await ask('POST', '/starfish-move/complete', { data: call({ body: 2 }) })).status, 200);
});
await check('a send of the relay’s own marked sealed goes only to the endpoints that show its contents to no searcher', async () => {
  const real = globalThis.fetch, got = [];
  const answer = (result) => ({ json: async () => ({ jsonrpc: '2.0', id: 1, result }) });
  globalThis.fetch = async (u, o) => {
    const b = JSON.parse(o.body);
    if (b.method === 'eth_sendRawTransaction') { got.push(String(u)); return answer('0x' + '00'.repeat(32)); }
    if (b.method === 'eth_estimateGas') return answer('0x' + (50_000).toString(16));
    if (b.method === 'eth_getBlockByNumber') return answer({ baseFeePerGas: '0x' + (GWEI / 2n).toString(16) });
    if (b.method === 'eth_maxPriorityFeePerGas') return answer('0x' + (GWEI / 10n).toString(16));
    if (b.method === 'eth_getTransactionCount') return answer('0x0');
    if (b.method === 'eth_getBalance') return answer('0x' + (10n ** 18n).toString(16));
    if (b.method === 'eth_getTransactionReceipt') return answer(null);
    throw new Error(b.method);
  };
  const OTHER = '0x' + '77'.repeat(20), until = BigInt(SECS + 600);
  const make = (env = {}) => makeStarfishMove({ env: { STARFISH_MOVE_RELAY_KEY: KEY, ...env }, now: () => NOW, pollMs: 3600e3, log: () => {}, price: async () => [10n ** 8n, 10n ** 13n] });
  try {
    // (each relay here is its own: one of the relay's own sends goes at a time)
    await make().own.send({ to: OTHER, data: '0x11', until, label: 'swap', quiet: true, aside: true, sealed: true });
    assert.deepEqual(got.splice(0).sort(), ['https://rpc.flashbots.net?hint=hash&builder=Titan&builder=Quasar', 'https://rpc.mevblocker.io/fullprivacy']);
    await make().own.send({ to: OTHER, data: '0x22', until, label: 'own' });
    assert.deepEqual(got.splice(0).sort(), ['https://rpc.flashbots.net', 'https://rpc.mevblocker.io/noreverts']);
    await make({ STARFISH_MOVE_SEALED_SEND_URLS: 'https://a.example/x , https://b.example/y', STARFISH_MOVE_SEND_URLS: 'https://c.example/z' }).own.send({ to: OTHER, data: '0x33', until, label: 'swap', quiet: true, aside: true, sealed: true });
    assert.deepEqual(got.splice(0).sort(), ['https://a.example/x', 'https://b.example/y']);
  } finally { globalThis.fetch = real; }
});
await check('a sealed send of the relay’s own is never offered publicly, however long it stalls; a plain one is', async () => {
  const wait = () => new Promise((ok) => setTimeout(ok, 120)), OTHER = '0x' + '77'.repeat(20), until = BigInt(SECS + 3600);
  // (marked sealed only: sealed is enough to keep it out of the public mempool)
  const a = setup({ pollMs: 5, ownSends: true });
  await a.own.send({ to: OTHER, data: '0x11', until, label: 'swap', aside: true, sealed: true });
  assert.equal(a.sent.length, 1);
  a.tick(200e3); await wait();
  a.tick(400e3); await wait();
  assert.equal(a.open.length, 0, 'never in the public mempool');
  const b = setup({ pollMs: 5, ownSends: true });
  await b.own.send({ to: OTHER, data: '0x22', until, label: 'own' });
  b.tick(200e3); await wait();
  assert.ok(b.open.length >= 1 && b.open.every((r) => r === b.sent[0]), 'a plain send of its own is offered publicly once it stalls');
});
await check('a send of the relay’s own may be allowed more gas than a completion, only when its caller says so', async () => {
  const OTHER = '0x' + '77'.repeat(20), until = BigInt(SECS + 3600);
  const s = setup({ ownSends: true, estimate: 1_500_000n }), call = { to: OTHER, data: '0x11', until, label: 'swap', aside: true, sealed: true };
  await assert.rejects(s.own.send(call), /more gas/);
  assert.equal(s.sent.length, 0);
  await s.own.send({ ...call, gasCap: 2_500_000n });
  assert.equal(s.sent.length, 1);
});
await check('a sealed send is simulated only by the endpoints it is sent through', async () => {
  const real = globalThis.fetch, sims = [];
  const answer = (result) => ({ json: async () => ({ jsonrpc: '2.0', id: 1, result }) });
  globalThis.fetch = async (u, o) => {
    const b = JSON.parse(o.body);
    if (b.method === 'eth_estimateGas') { sims.push(String(u)); return answer('0x' + (50_000).toString(16)); }
    if (b.method === 'eth_sendRawTransaction') return answer('0x' + '00'.repeat(32));
    if (b.method === 'eth_getBlockByNumber') return answer({ baseFeePerGas: '0x' + (GWEI / 2n).toString(16) });
    if (b.method === 'eth_maxPriorityFeePerGas') return answer('0x' + (GWEI / 10n).toString(16));
    if (b.method === 'eth_getTransactionCount') return answer('0x0');
    if (b.method === 'eth_getBalance') return answer('0x' + (10n ** 18n).toString(16));
    if (b.method === 'eth_getTransactionReceipt') return answer(null);
    throw new Error(b.method);
  };
  const OTHER = '0x' + '77'.repeat(20), until = BigInt(SECS + 600);
  const make = () => makeStarfishMove({ env: { STARFISH_MOVE_RELAY_KEY: KEY }, now: () => NOW, pollMs: 3600e3, log: () => {}, price: async () => [10n ** 8n, 10n ** 13n] });
  try {
    const h = make();
    await h.own.send({ to: OTHER, data: '0x11', until, label: 'swap', aside: true, sealed: true });
    assert.deepEqual(sims.splice(0), ['https://rpc.flashbots.net?hint=hash&builder=Titan&builder=Quasar'], 'the first sealed endpoint that answers, and no ordinary node');
    assert.equal(BigInt(await h.own.rpcSealed('eth_estimateGas', [{ from: h.relay, to: OTHER, data: '0x11' }])), 50_000n);
    assert.deepEqual(sims.splice(0), ['https://rpc.flashbots.net?hint=hash&builder=Titan&builder=Quasar']);
    await make().own.send({ to: OTHER, data: '0x22', until, label: 'own' });
    assert.ok(sims.length === 1 && !/flashbots|mevblocker/.test(sims[0]), 'a plain send is simulated by an ordinary node');
  } finally { globalThis.fetch = real; }
});
await check('a send one endpoint missed is handed to both again while it is unmined, and no more once its nonce is taken back', async () => {
  const real = globalThis.fetch, sends = [], said = [];
  let t = NOW, miss = true;
  const answer = (result) => ({ json: async () => ({ jsonrpc: '2.0', id: 1, result }) });
  globalThis.fetch = async (u, o) => {
    const b = JSON.parse(o.body);
    if (b.method === 'eth_sendRawTransaction') {
      sends.push([String(u), b.params[0]]);
      // (the endpoint has not yet seen the block the call needs: it leaves the call out as one that reverts)
      if (miss && /mevblocker/.test(String(u))) return { json: async () => ({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'execution reverted' } }) };
      return answer('0x' + '00'.repeat(32));
    }
    if (b.method === 'eth_estimateGas') return answer('0x' + (50_000).toString(16));
    if (b.method === 'eth_getBlockByNumber') return answer({ baseFeePerGas: '0x' + (GWEI / 2n).toString(16) });
    if (b.method === 'eth_maxPriorityFeePerGas') return answer('0x' + (GWEI / 10n).toString(16));
    if (b.method === 'eth_getTransactionCount') return answer('0x0');
    if (b.method === 'eth_getBalance') return answer('0x' + (10n ** 18n).toString(16));
    if (b.method === 'eth_getTransactionReceipt') return answer(null);
    throw new Error(b.method);
  };
  const OTHER = '0x' + '77'.repeat(20), until = BigInt(SECS + 180), wait = () => new Promise((ok) => setTimeout(ok, 120));
  const BOTH = ['https://rpc.flashbots.net?hint=hash&builder=Titan&builder=Quasar', 'https://rpc.mevblocker.io/fullprivacy'];
  try {
    const h = makeStarfishMove({ env: { STARFISH_MOVE_RELAY_KEY: KEY }, now: () => t, pollMs: 5, log: (m) => said.push(m), price: async () => [10n ** 8n, 10n ** 13n] });
    await h.own.send({ to: OTHER, data: '0x11', until, label: 'swap', aside: true, sealed: true });
    const raw = sends[0][1];
    assert.deepEqual(sends.map(([u]) => u).sort(), BOTH);
    assert.ok(BOTH[0].split('?')[1].split('&').every((q) => q === 'hint=hash' || /^builder=\w+$/.test(q)), 'Flashbots shares the hash alone with searchers, and names builders');
    assert.ok(said.includes('send via rpc.mevblocker.io/fullprivacy: execution reverted'), `the endpoint that did not take it is named, without its query: ${JSON.stringify(said)}`);
    await wait();
    assert.equal(sends.length, 2, 'not before twenty seconds');
    miss = false; t += 21e3; await wait();
    assert.equal(sends.length, 4, 'handed to both again, once');
    assert.deepEqual(sends.slice(2).map(([u]) => u).sort(), BOTH);
    assert.ok(sends.every(([, r]) => r === raw), 'the same signed bytes');
    t += 21e3; await wait();
    assert.equal(sends.length, 6, 'and again while it is unmined');
    // past its time the nonce is taken back by a transfer of nothing, on an ordinary node: the run is offered to no one after that
    t += 200e3; await wait();
    const later = sends.slice(6);
    assert.equal(later.length, 1, JSON.stringify(later.map(([u]) => u)));
    assert.ok(!/flashbots|mevblocker/.test(later[0][0]) && later[0][1] !== raw, 'only the cancel went out');
    t += 61e3; await wait();
    assert.ok(sends.slice(6).every(([, r]) => r !== raw), 'the run is not offered again');
    assert.equal(said.filter((m) => /^send via/.test(m)).length, 1, 'a refusal is said once, when the send is made');
  } finally { globalThis.fetch = real; }
});
await check('made-up completions cost their caller and nobody else: they take none of the places or checks everyone shares', async () => {
  const s = setup(); s.bad = (data) => data.includes('de'.repeat(20));
  const made = (k) => call({ owner: '0x' + 'de'.repeat(20), body: 1000 + k });
  for (let ip = 1; ip <= 8; ip++) {
    const rs = await Promise.all(Array.from({ length: 40 }, (_, k) => s.post(made(ip * 100 + k), `10.1.0.${ip}`)));
    assert.deepEqual([rs.filter((r) => r.status === 400).length, rs.filter((r) => r.status === 429).length], [8, 32], 'eight are looked at, the rest refused unseen');
  }
  assert.equal(s.asked.filter((m) => m === 'eth_estimateGas').length, 64);
  const flood = Promise.all(Array.from({ length: 40 }, (_, k) => s.post(made(5000 + k), '10.1.0.99')));
  assert.equal((await s.post(call(), '10.2.0.1')).body.state, 'sent', 'while more of them are being looked at, another caller\'s goes');
  await flood;
  assert.equal((await s.post(call({ owner: '0x' + '53'.repeat(20) }), '10.1.0.1')).status, 429, 'the caller that made them up waits');
});
await check('ready is said only when a completion that pays the quoted tip would go out now', async () => {
  const ready = async (s) => (await s.ask('GET', '/starfish-move/quote-eth')).body.ready;
  assert.equal(await ready(setup()), true);
  const poor = setup({ balance: 10n ** 13n });
  assert.equal(await ready(poor), false, 'no ETH for its gas');
  assert.equal((await poor.post(call())).status, 503);
  const full = setup({ env: { STARFISH_MOVE_DAILY_WEI: String(6n * 10n ** 14n) } });
  assert.equal(await ready(full), true);
  assert.equal((await full.post(call())).status, 200);
  assert.equal(await ready(full), false, 'no room left in the day for one more');
  assert.equal((await full.post(call({ owner: '0x' + '54'.repeat(20) }))).status, 503);
  const waits = setup();
  assert.equal((await waits.post(call())).status, 200);
  waits.tick(170e3); assert.equal(await ready(waits), true);
  waits.tick(20e3); assert.equal(await ready(waits), false, 'one sent three minutes ago is not mined: the next would wait behind it');
  assert.equal(waits.own.ready(), false, 'nor is the swap desk told it can send');
});
await check('what was mined counts against the day for what it cost, not for the most it could have', async () => {
  const s = setup({ pollMs: 5, env: { STARFISH_MOVE_DAILY_WEI: String(2n * 10n ** 15n) } }), owner = (k) => '0x' + (0x60 + k).toString(16).repeat(20);
  for (const k of [0, 1, 2]) assert.equal((await s.post(call({ owner: owner(k) }))).status, 200);
  assert.equal((await s.post(call({ owner: owner(3) }))).status, 503, 'three in flight, each at the most it can cost');
  s.receipt = { status: '0x1', gasUsed: '0x' + (400_000).toString(16), effectiveGasPrice: '0x' + (6n * GWEI / 10n).toString(16) };
  await new Promise((ok) => setTimeout(ok, 120));
  s.receipt = null;
  for (const k of [4, 5]) assert.equal((await s.post(call({ owner: owner(k) }))).status, 200, 'mined, they cost under half of that');
});
await check('a completion that waits its turn is not given up while the sends before it go in one by one, and is once the line stands still', async () => {
  const { keccak_256, bytesToHex } = await import('../dapp/vendor/tacit-deps.min.js');
  const s = setup({ pollMs: 5 }), wait = () => new Promise((ok) => setTimeout(ok, 60));
  for (let k = 0; k < 6; k++) assert.equal((await s.post(call({ owner: '0x' + (0x70 + k).toString(16).repeat(20) }), `10.3.0.${k}`)).body.state, 'sent');
  const raws = s.sent.slice(0, 6), hashes = raws.map((r) => '0x' + bytesToHex(keccak_256(Uint8Array.from(Buffer.from(r.slice(2), 'hex'))))), backs = () => new Set(s.open.filter((r) => !raws.includes(r))).size;
  s.used = 0;
  s.receiptFor = (h) => (hashes.indexOf(h) >= 0 && hashes.indexOf(h) < s.used ? { status: '0x1', gasUsed: '0x61a80', effectiveGasPrice: '0x' + GWEI.toString(16) } : null);
  for (let k = 1; k <= 4; k++) { s.tick(100e3); s.used = k; await wait(); }
  assert.equal(backs(), 0, 'one goes in every 100 seconds: the last two wait on, close to seven minutes after they were sent');
  s.tick(110e3); await wait();
  assert.equal(backs(), 0);
  s.tick(20e3); await wait();
  assert.equal(backs(), 2, 'none has gone in for two minutes: both are taken back');
});
await check('a completion no block takes is taken back after five minutes, at the price of gas then, by a transfer that is offered until it is mined', async () => {
  const { keccak_256, bytesToHex } = await import('../dapp/vendor/tacit-deps.min.js');
  const feeOf = (raw) => {       // [chainId, nonce, prio, maxFee, ...]
    const b = Buffer.from(raw.slice(4), 'hex'); let at = 1 + (b[0] > 0xf7 ? b[0] - 0xf7 : 0);
    const next = () => { const c = b[at++]; if (c < 0x80) return BigInt(c); const len = c - 0x80, v = len ? BigInt('0x' + b.subarray(at, at + len).toString('hex')) : 0n; at += len; return v; };
    next(); next(); next(); return next();
  };
  const s = setup({ pollMs: 5 }), wait = () => new Promise((ok) => setTimeout(ok, 60)), backs = () => s.open.filter((r) => r !== s.sent[0]);
  const { body: { id } } = await s.post(call());
  s.base = 8n * GWEI;                                   // gas goes up sixteen-fold before it is mined
  s.tick(295e3); await wait();
  assert.equal(backs().length, 0);
  s.refuse = true;                                      // and no node takes a send for a while
  s.tick(10e3); await wait();
  assert.deepEqual(backs().map(feeOf), [161n * GWEI / 10n], 'priced from gas now, not from what the completion paid');
  for (let k = 0; k < 9; k++) { s.tick(61e3); await wait(); }
  assert.ok(backs().length >= 9 && new Set(backs()).size === 1, `the same transfer, offered again each minute (${backs().length})`);
  s.refuse = false; s.base = 40n * GWEI;
  s.tick(61e3); await wait();
  const last = backs().at(-1);
  assert.equal(feeOf(last), 801n * GWEI / 10n, 'a dearer one once gas has gone past the last');
  const hash = '0x' + bytesToHex(keccak_256(Uint8Array.from(Buffer.from(last.slice(2), 'hex'))));
  s.receiptFor = (h) => (h === hash ? { status: '0x1', gasUsed: '0x5208', effectiveGasPrice: '0x' + (40n * GWEI).toString(16) } : null);
  await wait();
  assert.equal((await s.ask('GET', `/starfish-move/status/${id}`)).body.state, 'dropped');
  s.base = undefined; s.receiptFor = null;
  s.tick(20e3);
  assert.equal((await s.ask('GET', '/starfish-move/quote')).body.ready, true, 'and the relay is ready again');
});
await check('nothing else is served', async () => {
  const s = setup();
  for (const [m, u] of [['GET', '/starfish-move/'], ['GET', '/starfish-move/complete'], ['POST', '/starfish-move/quote'], ['GET', '/starfish-move/status/..'], ['DELETE', '/starfish-move/complete']]) assert.equal((await s.ask(m, u)).status, 404, `${m} ${u}`);
  assert.equal((await s.ask('POST', '/starfish-move/complete', 'x'.repeat(5000))).status, 413);
  assert.equal((await s.ask('GET', `/starfish-move/status/${'a'.repeat(64)}`)).status, 404);
});
await check('the private route carries it', () => {
  for (const [m, p] of [['GET', '/starfish-move/quote'], ['POST', '/starfish-move/complete'], ['GET', `/starfish-move/status/${'a'.repeat(64)}`]]) assert.ok(API_CARRIED.some(([mm, re]) => mm === m && re.test(p)), `${m} ${p}`);
});
console.log(`${n} checks passed`);
