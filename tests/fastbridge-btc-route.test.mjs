// A fast bridge party's Bitcoin side on a page that reaches the private route (dapp/fastbridge-btc.js makeEsploraBtcChain, `route`): a read that names the key's own transaction, output or address goes through
// the route and never to an explorer in the open, a 404 from it is an answer and any other failure is an error to ask again, and a signed transaction is sent through the route and never to an explorer
// in the open. Nothing here reaches the network: the route and the explorers are stood in for.
//   node tests/fastbridge-btc-route.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import { makeEsploraBtcChain } from '../dapp/fastbridge-btc.js';

const { prims } = makeBtcWallet({ priv: new Uint8Array(32).fill(7), hrp: 'bc', fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('not used'); }, fetchFeeRate: async () => 1 });
const tid = (n) => n.toString(16).padStart(64, '0');
const json = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const DOWN = 'Bitcoin history is not available right now. Try again in a minute.';
const CARRIED = /^\/(?:lock\/[0-9a-f]{64}|tx\/[0-9a-f]{64}(?:\/(?:status|hex|outspends|outspend\/\d+))?|address\/[a-zA-Z0-9]{14,90}(?:\/(?:utxo|txs|txs\/chain\/[0-9a-f]{64}|txs\/mempool))?)$/;

// a route and the explorers, each recording what it was asked
function world({ routeAnswer = () => json({ spent: false }), explorer = (u) => json('7', 200), broadcast = () => json('f'.repeat(64)), routed = true } = {}) {
  const viaRoute = [], opened = [], sent = [];
  const route = {
    read: (path) => { if (!CARRIED.test(path)) return null; viaRoute.push(path); return Promise.resolve().then(() => routeAnswer(path)); },
    broadcast: (hex) => { if (!routed) return null; sent.push(hex); return Promise.resolve().then(() => broadcast(hex)); },
  };
  const fetchImpl = async (url, init = {}) => { const u = new URL(url); opened.push({ method: init.method || 'GET', path: u.pathname.replace(/^\/api/, ''), host: u.hostname }); return explorer(u, init); };
  const btc = makeEsploraBtcChain({ bases: ['https://a.test/api', 'https://b.test/api'], prims, builder: null, fetchImpl, route, retryMs: 1 });
  return { btc, viaRoute, opened, sent };
}
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('a transaction, an output and the address are read through the route, and no explorer is asked in the open', async () => {
  const lock = tid(1), addr = prims.wallet.address();
  const w = world({ routeAnswer: (p) => (p.endsWith('/utxo') ? json([{ txid: lock, vout: 0, value: 5000, status: { confirmed: true } }]) : p.endsWith('/status') ? json({ confirmed: true, block_height: 90 }) : p.includes('/outspend/') ? json({ spent: true, txid: tid(9) }) : p.includes('/txs') ? json([]) : json({ txid: lock, status: { confirmed: true, block_height: 90 }, vout: [] })), explorer: (u) => (u.pathname.endsWith('/blocks/tip/height') ? json('100') : json('x', 500)) });
  assert.equal((await w.btc.fetchTx(lock)).txid, lock);
  assert.deepEqual(await w.btc.status(lock), { confirmations: 11, height: 90 }, 'the block height comes from the route, the tip from the explorers');
  assert.equal(await w.btc.outspend(lock, 0), tid(9));
  assert.equal((await w.btc.satsCoins()).coins.length, 1);
  assert.deepEqual(await w.btc.history(addr, 1), []);
  assert.ok(w.viaRoute.length >= 5, `asked the route ${w.viaRoute.length} times`);
  assert.deepEqual(w.opened.filter((o) => /\/(tx|address)\//.test(o.path)), [], 'nothing that names the key was asked of an explorer in the open');
  assert.ok(w.opened.every((o) => o.path === '/blocks/tip/height'), 'only the tip (which names no one) went to an explorer');
});

test('a 404 through the route is the answer that a transaction is not there (the route gives it only when two explorers agree)', async () => {
  const w = world({ routeAnswer: () => json('Transaction not found', 404) });
  assert.equal(await w.btc.fetchTx(tid(2)), null);
  assert.deepEqual(await w.btc.status(tid(2)), { confirmations: 0, height: 0 });
  assert.deepEqual(w.opened, [], 'and no second opinion was sought from an explorer in the open');
});

test('a road that fails is an error to ask again: never "not there", and no explorer is asked in the open', async () => {
  const w = world({ routeAnswer: () => { throw new Error(DOWN); } });
  const lock = tid(3);
  for (const [name, go] of [['fetchTx', () => w.btc.fetchTx(lock)], ['status', () => w.btc.status(lock)], ['outspend', () => w.btc.outspend(lock, 0)], ['satsCoins', () => w.btc.satsCoins()], ['history', () => w.btc.history()], ['coinsIn', () => w.btc.coinsIn(lock)], ['lockAgreed', () => w.btc.lockAgreed(lock, 0)]]) {
    await assert.rejects(go, (e) => e.message === DOWN || /not available right now|not yet seen/.test(e.message), `${name} throws, not a quiet "none"`);
  }
  assert.deepEqual(w.opened, [], 'not one request went to an explorer');
});

test('a 429 or a server error from the route is an error, not an absence', async () => {
  for (const code of [429, 502, 503]) {
    const w = world({ routeAnswer: () => json('busy', code) });
    await assert.rejects(() => w.btc.fetchTx(tid(4)), (e) => e.status === code, `${code}`);
    assert.deepEqual(w.opened, []);
  }
});

test('lockAgreed through the route: the lock is read from /lock/<txid> (the API asks two explorers), the tip from the explorers; agreed: 2 only on the API\'s 200', async () => {
  const lock = tid(5), spk = '5120' + '22'.repeat(32);
  const tx = (confirmed) => ({ txid: lock, status: { confirmed, block_height: 90, block_hash: 'ab'.repeat(32) }, vin: [], vout: [{ value: 7000, scriptpubkey: spk }] });
  const seen = (confirmed, spent = false, code = 200) => world({ routeAnswer: (p) => (p.includes('/outspend/') ? json({ spent }) : json(tx(confirmed), code)), explorer: (u) => json('100') });
  const w = seen(true);
  const a = await w.btc.lockAgreed(lock, 0);
  assert.deepEqual({ ...a }, { confirmations: 11, height: 90, value: 7000, scriptpubkey: spk, spent: false, agreed: 2 });
  assert.ok(w.viaRoute.includes(`/lock/${lock}`) && !w.viaRoute.includes(`/tx/${lock}`), 'the lock itself was read by the two-explorer path, not the single read: ' + w.viaRoute);
  assert.equal((await seen(true, true).btc.lockAgreed(lock, 0)).spent, true);
  await assert.rejects(() => seen(false).btc.lockAgreed(lock, 0), (e) => e.transient === true, 'a lock not in a block yet is asked again');
  await assert.rejects(() => seen(true).btc.lockAgreed(lock, 3), (e) => e.transient === true, 'an output that is not there is asked again');
  const none = world({ routeAnswer: () => json('nope', 404) });
  await assert.rejects(() => none.btc.lockAgreed(lock, 0), (e) => e.transient === true);
  assert.deepEqual(none.opened, []);
});

test('lockAgreed through the route: one view only (the API\'s 202) is thin, never agreed; two that differ (409), none asked (502), a 429 and a road that fails are asked again, never agreed', async () => {
  const lock = tid(8), spk = '5120' + '22'.repeat(32);
  const tx = { txid: lock, status: { confirmed: true, block_height: 90, block_hash: 'ab'.repeat(32) }, vin: [], vout: [{ value: 7000, scriptpubkey: spk }] };
  const one = world({ routeAnswer: (p) => (p.includes('/outspend/') ? json({ spent: false }) : json(tx, 202)), explorer: () => json('100') });
  const a = await one.btc.lockAgreed(lock, 0);
  assert.equal(a.thin, true, 'one view: the caller waits for a second');
  assert.equal(a.agreed, 1);
  assert.equal(a.value, 7000, 'it still says what it saw, so the caller can check the offer against it');
  for (const code of [409, 502, 429, 503, 403]) {
    const w = world({ routeAnswer: () => json({ error: 'x' }, code), explorer: () => json('100') });
    await assert.rejects(() => w.btc.lockAgreed(lock, 0), (e) => e.transient === true, `${code} is asked again`);
  }
  const down = world({ routeAnswer: () => { throw new Error(DOWN); } });
  await assert.rejects(() => down.btc.lockAgreed(lock, 0), (e) => e.transient === true);
  assert.deepEqual(down.opened, []);
});

test('a broadcast goes through the route: the commit, then the reveal, each once; no explorer is sent it', async () => {
  const w = world();
  await w.btc.broadcast({ commitHex: 'aa'.repeat(70), revealHex: 'bb'.repeat(70) });
  assert.deepEqual(w.sent, ['aa'.repeat(70), 'bb'.repeat(70)]);
  assert.deepEqual(w.opened.filter((o) => o.method === 'POST'), [], 'nothing was posted to an explorer');
  const sats = world();
  await sats.btc.broadcast({ commitHex: null, revealHex: 'cc'.repeat(70) });
  assert.deepEqual(sats.sent, ['cc'.repeat(70)]);
});

test('"already known" is taken as sent, any other refusal is a refusal with the explorer\'s words, and the road failing (or a "no") is a refusal that sent nothing', async () => {
  const known = world({ broadcast: () => json('txn-already-known', 400) });
  await known.btc.broadcast({ commitHex: null, revealHex: 'dd'.repeat(70) });
  const refused = world({ broadcast: () => json('bad-txns-inputs-missingorspent', 400) });
  await assert.rejects(() => refused.btc.broadcast({ commitHex: null, revealHex: 'ee'.repeat(70) }), /broadcast refused: bad-txns-inputs-missingorspent/);
  const no = world({ broadcast: () => { throw new Error('The private route to the relay is not answering, so nothing was sent. Try again in a minute.'); } });
  await assert.rejects(() => no.btc.broadcast({ commitHex: 'ff'.repeat(70), revealHex: '11'.repeat(70) }), /broadcast refused: The private route to the relay is not answering, so nothing was sent/);
  assert.deepEqual(no.opened, [], 'a "no" sent nothing, to anyone');
  assert.equal(no.sent.length, 1, 'and the commit is where it stopped: the reveal was not tried before it');
  const busy = world({ broadcast: () => json({ error: 'no explorer answered' }, 502) });
  await assert.rejects(() => busy.btc.broadcast({ commitHex: null, revealHex: '22'.repeat(70) }), /broadcast refused/);
});

test('a broadcast the route gives up on because the person agreed to send it to the explorers (a promise of null) goes to the explorers, as before the route', async () => {
  const w = world({ broadcast: () => null, explorer: (u, init) => (init && init.method === 'POST' ? json('f'.repeat(64)) : json({ spent: false })) });
  await w.btc.broadcast({ commitHex: null, revealHex: '44'.repeat(70) });
  assert.deepEqual(w.sent, ['44'.repeat(70)], 'the route was tried first');
  assert.equal(w.opened.filter((o) => o.method === 'POST').length, 1, 'then it was posted to an explorer');
  const refused = world({ broadcast: () => null, explorer: () => json('bad-txns-inputs-missingorspent', 400) });
  await assert.rejects(() => refused.btc.broadcast({ commitHex: null, revealHex: '55'.repeat(70) }), /broadcast refused/, 'and an explorer\'s refusal is a refusal');
});

test('a page the route does not reach (route.read and route.broadcast give null) reads and sends as it did', async () => {
  const w = world({ routed: false, routeAnswer: () => { throw new Error('never'); }, explorer: (u, init) => (init && init.method === 'POST' ? json('f'.repeat(64)) : json({ spent: false })) });
  await w.btc.broadcast({ commitHex: null, revealHex: '33'.repeat(70) });
  assert.equal(w.opened.filter((o) => o.method === 'POST').length, 1, 'posted to an explorer, as before');
  const seen = [];
  const bare = makeEsploraBtcChain({ bases: ['https://a.test/api'], prims, builder: null, fetchImpl: async (u) => { seen.push(new URL(u).pathname); return json({ spent: false }); } });
  await bare.outspend(tid(6), 0);
  assert.deepEqual(seen, [`/api/tx/${tid(6)}/outspend/0`], 'no route given: the explorer is read');
});

let passed = 0;
for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; }
}
console.log(`\n${passed}/${tests.length} route checks passed`);
process.exit(process.exitCode || 0);
