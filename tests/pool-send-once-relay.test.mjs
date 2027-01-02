// A payment from the Bitcoin pool whose answer is lost, and the same one pressed again, with the pool's own services: the relay (worker-relay/src/lib/btc-pool-relayer.js) and the replay of the pool
// (worker-relay/src/btc-pool-indexer.js) behind their HTTP handlers, the page's client to them (dapp/btc-pool-client.js) and what the pages call (dapp/sats/secret.js). Bitcoin is a small one whose
// blocks are read like any other's, and no proof is made: a stand-in is taken for one. What somebody holds is what their own wallet finds in the pool.
//
// Run: `node tests/pool-send-once-relay.test.mjs`        (POOL_MODULE=<path> makes the same presses with another build of dapp/sats/secret.js)

import './_no-route.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, request } from 'node:http';

// A wait costs a thousandth of its time, and the clock moves on by the whole of it. A block takes ten minutes.
const realTimer = globalThis.setTimeout, realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;
globalThis.setTimeout = (f, ms = 0, ...a) => realTimer(() => { skew += Number(ms) || 0; f(...a); }, ms / 1000);
const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => mem.delete(k) };

const secret = await import(process.env.POOL_MODULE || '../dapp/sats/secret.js');
const { makePoolClient } = await import('../dapp/btc-pool-client.js'), { HALO2_PROOF_LEN } = await import('../dapp/btc-pool-halo2-prover.js'), { makeBtcWallet } = await import('../dapp/bitcoin-taproot-wallet.js');
const { createRelayer, poolViewFromIndexer, spendsOfTx } = await import('../worker-relay/src/lib/btc-pool-relayer.js'), { createIndexer, createHandler } = await import('../worker-relay/src/btc-pool-indexer.js');
const { openBtcPoolStore } = await import('../worker-relay/src/lib/btc-pool-store.js'), { parseTx } = await import('../worker-relay/src/lib/btc-pool-chain.js');
const { sha256, hexToBytes, bytesToHex, concatBytes } = await import('../dapp/vendor/tacit-deps.min.js');
const { pool, TAC_ASSET_MAINNET: ASSET } = secret, client = secret.poolClientFor('mainnet'), A = '0x' + ASSET, FEE = 1000n;
const seed = (n) => new Uint8Array(32).fill(n), rnd = (n) => crypto.getRandomValues(new Uint8Array(n)), strip = (x) => String(x).replace(/^0x/, '').toLowerCase();
const me = secret.poolWalletFor(seed(7), 'mainnet'), ann = secret.poolWalletFor(seed(8), 'mainnet'), bob = secret.poolWalletFor(seed(9), 'mainnet');
const { prims } = makeBtcWallet({ priv: seed(5), hrp: 'bc' });

// ---- no proof is made ----
secret.poolClient.artifactBytes = async () => 0;
secret.poolClient.system = async () => ({});
pool.prove = async (built) => {
  const wire = new Uint8Array(HALO2_PROOF_LEN).fill(7), payload = built.kernelSig ? pool.assembleShield(built, wire) : pool.assembleSpendEnvelope(built.body, wire);
  return { payload, payloadHex: '0x' + bytesToHex(payload), proof: wire };
};

// ---- Bitcoin ----
const START = 900000, le32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; }, dsha = (b) => sha256(sha256(b)), le = (txid) => hexToBytes(txid).reverse();
const merkle = (l) => { while (l.length > 1) { const n = []; for (let i = 0; i < l.length; i += 2) n.push(dsha(concatBytes(l[i], l[i + 1] || l[i]))); l = n; } return l[0]; };
let W;
function block(hexes) {
  const txs = hexes.map(hexToBytes), parsed = txs.map((b) => parseTx(b).tx), reserved = new Uint8Array(32), n = W.blocks.length;
  const commit = dsha(concatBytes(merkle([new Uint8Array(32), ...parsed.map((t) => t.wtxid || le(t.txid))]), reserved));
  const cb = prims.serializeTx({ version: 2, locktime: 0, inputs: [{ txid: '00'.repeat(32), vout: 0xffffffff, sequence: 0xffffffff, scriptSig: concatBytes(Uint8Array.of(4), le32(n)), witness: [reserved] }], outputs: [{ value: 0, script: concatBytes(Uint8Array.of(0x6a, 0x24, 0xaa, 0x21, 0xa9, 0xed), commit) }] });
  const root = merkle([parseTx(cb).tx, ...parsed].map((t) => le(t.txid))), prev = n ? le(W.blocks[n - 1].hash) : new Uint8Array(32);
  for (let nonce = 0; ; nonce++) {
    const header = concatBytes(le32(2), prev, root, le32(1_700_000_000 + n * 600), le32(0x207fffff), le32(nonce)), hash = bytesToHex(dsha(header).reverse());
    if (parseInt(hash.slice(0, 2), 16) < 0x7f) return { hash, raw: concatBytes(header, Uint8Array.of(1 + txs.length), cb, ...txs), txids: parsed.map((t) => t.txid) };
  }
}
// A transaction is taken unless another has one of its coins.
function accept(hex) {
  const { tx } = parseTx(hexToBytes(hex)), ins = tx.vin.map((i) => `${i.txid}:${i.vout}`);
  if (ins.some((at) => W.spent.has(at) && W.spent.get(at) !== tx.txid)) throw new Error('sendrawtransaction: txn-mempool-conflict');
  ins.forEach((at) => W.spent.set(at, tx.txid));
  if (!W.txs.has(tx.txid)) { W.txs.set(tx.txid, { tx, hex }); W.mempool.push(hex); }
  return tx.txid;
}
// `n` blocks, the first with everything that waits; then the pool has read them, and the relay has looked at its own.
async function mine(n = 1) {
  for (let i = 0; i < n; i++) { const b = block(W.mempool.splice(0)); W.blocks.push(b); for (const id of b.txids) W.txs.get(id).height = START + W.blocks.length - 1; skew += 600e3; }
  await W.ix.syncOnce();
  await W.relayer.tick();
}
const settle = () => mine(15);                                         // (three to count, and the anchor of a spend is a dozen behind)

// ---- the pool's services ----
const esplora = { tipHeight: async () => START + W.blocks.length - 1, blockHash: async (h) => W.blocks[h - START].hash, rawBlock: async (hash) => W.blocks.find((b) => b.hash === hash).raw };
const chain = {
  utxos: async () => W.coins.filter((c) => !W.spent.has(`${c.txid}:${c.vout}`)).map((c) => ({ ...c, status: { confirmed: true } })), feeRate: async () => 2,
  broadcast: async (hex) => { if (W.down) throw new Error('connect ECONNREFUSED'); return accept(hex); },
  txStatus: async (id) => { const t = W.txs.get(id); return t ? (t.height ? { confirmed: true, block_height: t.height } : { confirmed: false }) : null; },
};
const startRelay = () => { W.relayer = createRelayer({ network: 'mainnet', btcKey: seed(3), poolSeed: seed(4), fees: { [A]: FEE }, pool: poolViewFromIndexer(W.ix), verifier: { enabled: true, verify: async () => true }, chain }); };
// (an explorer, as the page asks one about a transaction)
const explorer = (req, res) => { const t = W.txs.get(req.url.split('/').pop()); res.writeHead(t ? 200 : 404); res.end(JSON.stringify(t ? { txid: t.tx.txid, vout: t.tx.vout.map((o) => ({ value: Number(o.value), scriptpubkey: bytesToHex(o.scriptPubKey) })), status: { confirmed: !!t.height } } : {})); };
const server = createServer((req, res) => (req.url.startsWith('/explorer/') ? explorer(req, res) : req.url.startsWith('/btc-pool/relay') ? W.relayer.handle(req, res) : W.replay(req, res)));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
test.after(() => { server.close(); server.closeAllConnections?.(); });
// (Node's own fetch counts its timeouts on the clock that is moved on here)
const get = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, no) => {
  const r = request(url, { method, headers, agent: false }, (res) => { const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => { const text = Buffer.concat(parts).toString(); ok({ ok: res.statusCode < 300, status: res.statusCode, headers: { get: (k) => res.headers[k.toLowerCase()] ?? null }, text: async () => text, json: async () => JSON.parse(text) }); }); });
  r.on('error', no); r.end(body);
});
const BASE = `http://127.0.0.1:${server.address().port}`, gone = () => new TypeError('Failed to fetch');
let own;
globalThis.fetch = get;
// The page's client, with a network that can lose what goes to the relay ('never') or what it answers ('lost'). `auto`: the relay works by itself while it is asked about a payment.
const connect = () => Object.assign(client, own = makePoolClient({ api: BASE, base: '/btc-pool/', relayApi: BASE, fetchImpl: get }), {
  submit: async (b) => {
    const how = W.lose.shift();
    if (how === 'never') throw gone();
    const r = await own.submit(b).then((x) => { W.taken.push(x.id); return x; }, (e) => { W.said.push(e.message); if (how !== 'lost') throw e; });
    if (how === 'lost') throw gone();
    return r;
  },
  relayStatus: async (id) => { if (W.auto) await W.relayer.tick(); return own.relayStatus(id); },
});

async function world(...values) {
  mem.clear(); connect();
  W = { blocks: [], mempool: [], txs: new Map(), spent: new Map(), notes: new Map(), lose: [], taken: [], said: [], auto: true, down: false, coins: Array.from({ length: 12 }, () => ({ txid: bytesToHex(rnd(32)), vout: 0, value: 100000 })) };
  const store = openBtcPoolStore(':memory:');
  W.ix = createIndexer({ store, esplora, network: 'mainnet', startHeight: START, confirmations: 3, log: () => {}, verifier: { enabled: true, verify: async () => true }, chain: { powLimitBits: 0x207fffff },
    resolveShieldInput: async (txid, vout) => W.notes.get(`${txid}:${vout}`) ?? null });
  W.ix.trackAhead = spendsOfTx;
  W.replay = createHandler(W.ix, store);
  startRelay();
  for (const [i, v] of values.entries()) { const s = await (SHIELDS[i] ||= shield(v)); assert.equal(s.v, v); W.notes.set(s.at, s.note); accept(s.hex); }
  await settle();
  assert.equal(await holds(me), values.reduce((a, b) => a + b, 0n), 'the pool holds what was put in');
}
// A value shielded from a note on Bitcoin, in a transaction of its own; the same ones in every world.
const SHIELDS = [];
async function shield(v) {
  const at = { txid: bytesToHex(rnd(32)), vout: 0 }, blinding = BigInt('0x' + bytesToHex(rnd(31))), c = pool.commitXY(v, '0x' + blinding.toString(16).padStart(64, '0'));
  const sh = pool.buildShieldEnvelope({ asset: A, inputs: [{ ...at, value: v, blinding, Cx: c.cx, Cy: c.cy }], recipientAddress: me.addressString, network: 'mainnet' }), { payload } = await pool.prove(sh);
  const script = prims.encodeEnvelopeScript(prims.wallet.xonly(), payload), { parity } = prims.tweakedOutputKey(prims.TAP_NUMS, prims.tapLeafHash(script));
  return { v, at: `${at.txid}:0`, note: { asset: ASSET, Cx: c.cx, Cy: c.cy }, hex: bytesToHex(prims.serializeTx({ version: 2, locktime: 0, outputs: [{ value: 546, script: prims.p2wpkhScript(prims.wallet.pub) }],
    inputs: [{ txid: bytesToHex(rnd(32)), vout: 0, sequence: 0xfffffffd, witness: [rnd(64), script, prims.controlBlock(prims.TAP_NUMS, parity)] }, { ...at, sequence: 0xfffffffd, witness: [rnd(64)] }] })) };
}
const holds = async (w) => (await own.walletNotes(pool, w)).filter((n) => !n.spent).reduce((t, n) => t + BigInt(n.value), 0n);
const posts = async () => { for (let i = 0; i < 2; i++) { skew += 601e3; await W.relayer.tick(); } };                 // (a batch waits for a quote that was given and not used, ten minutes at most)

// ---- the person ----
const tacit = { NET: { name: 'mainnet', api: BASE + '/explorer', api2: BASE + '/explorer' }, DUST: 546, wallet: { pub: prims.wallet.pub, xonly: () => prims.wallet.xonly(), address: () => prims.wallet.address() }, recordOpening: () => {}, scanHoldings: async () => new Map() };
const pay = (o = {}) => secret.payPrivately(tacit, { poolWallet: me, to: ann.addressString, amount: 5000n, asset: ASSET, maxFee: 2000n, askSelf: async () => false, ...o });
// Pressed until it is said to be out.
const press = async (go) => { for (let i = 0; i < 4; i++) { try { return await go(); } catch (e) { if (!/may still/.test(e.message)) throw e; } } throw new Error('never said to be out'); };
const mayStill = (p) => assert.rejects(p, (e) => e.relayDeclined && e.said && /may still/.test(e.message));
const isOpen = () => !!secret.isKept?.(me, 'pay', ASSET, ann.addressString, 5000n);

test('a payment goes through the relay and the pool counts it', async () => {
  await world(20000n, 20000n);
  const r = await pay();
  assert.ok(W.txs.has(r.revealTxid)); assert.equal(r.relayed, true); assert.equal(r.fee, FEE);
  await settle();
  assert.equal(await holds(ann), 5000n); assert.equal(await holds(me), 40000n - 5000n - FEE);
});

test('the relay has it and its answer is lost: pressed again, before and after it is posted, the payee is paid once', async () => {
  await world(20000n, 20000n, 20000n, 20000n);
  W.auto = false; W.lose = ['lost'];
  await mayStill(pay());
  assert.deepEqual(W.said, ['quote already used'], 'what the relay says to the same spend again');
  assert.equal(isOpen(), true);
  await mayStill(pay());
  assert.match(W.said.at(-1), /nullifier held by another pending payload/, 'the next press is built from the same notes');
  assert.equal(W.taken.length, 1);
  await posts(); await settle();
  const r = await pay();
  assert.equal(r.resent, true); assert.ok(W.txs.get(r.revealTxid).height); assert.equal(W.taken.length, 1);
  assert.equal(await holds(ann), 5000n); assert.equal(await holds(me), 80000n - 5000n - FEE); assert.equal(isOpen(), false);
  W.auto = true;
  assert.equal((await pay()).resent, undefined); await settle();
  assert.equal(await holds(ann), 10000n, 'asked for once more it is another payment');
});

test('it never reached the relay: pressed again it goes out, once', async () => {
  await world(20000n, 20000n, 20000n);
  W.lose = ['never', 'never', 'never'];
  await mayStill(pay());
  assert.equal(W.taken.length, 0);
  const r = await press(pay); await settle();
  assert.equal(r.relayed, true); assert.equal(W.taken.length, 1); assert.equal(await holds(ann), 5000n); assert.equal(isOpen(), false);
});

test('not posted in five minutes: pressed again it is waited for under its id', async () => {
  await world(20000n, 20000n, 20000n);
  W.auto = false;
  await mayStill(pay());
  W.auto = true;
  const r = await pay();
  assert.equal(r.resent, true); assert.equal(W.taken.length, 1);
  await settle(); assert.equal(await holds(ann), 5000n);
});

test('a relay that cannot reach Bitcoin hands it back: pressed again it is made anew from the same notes', async () => {
  await world(20000n, 20000n, 20000n);
  W.auto = false;
  await mayStill(pay());
  W.down = true;
  for (let i = 0; i < 8; i++) await posts();
  assert.equal((await own.relayStatus(W.taken[0])).state, 'dropped');
  W.down = false; W.auto = true;
  const r = await pay(); await settle();
  assert.equal(r.resent, undefined); assert.equal(W.taken.length, 2); assert.equal(await holds(ann), 5000n); assert.equal(await holds(me), 60000n - 5000n - FEE);
});

test('a relay that starts again with nothing kept: pressed again it goes out, once', async () => {
  await world(20000n, 20000n, 20000n);
  W.auto = false; W.lose = ['lost', 'never', 'never'];
  await mayStill(pay());
  startRelay(); W.auto = true;
  await press(pay); await settle();
  assert.equal(await holds(ann), 5000n);
});

test('two payments of one amount to two people, the first unanswered: each is paid once', async () => {
  await world(20000n, 20000n, 20000n);
  W.auto = false; W.lose = ['lost'];
  await mayStill(pay());
  W.auto = true;
  await press(() => pay({ to: bob.addressString })); await settle();
  assert.equal((await pay()).resent, true); await settle();
  assert.equal(await holds(ann), 5000n); assert.equal(await holds(bob), 5000n); assert.equal(await holds(me), 60000n - 2n * (5000n + FEE));
});

test('TAC taken out to a sale key: a lost answer, and the same key again, and it comes out once', async () => {
  await world(20000n, 20000n, 20000n);
  const key = secret.saleKey(me, 0), told = [], out = () => secret.exitToSaleKey(tacit, { poolWallet: me, amount: 6000n, asset: ASSET, key, maxFee: 2000n, told: (x) => told.push(x) });
  const paid = () => [...W.txs.values()].filter((t) => t.height).flatMap((t) => t.tx.vout).filter((o) => bytesToHex(o.scriptPubKey) === strip(key.scriptPubKey)).length;
  W.auto = false; W.lose = ['lost'];
  await mayStill(out());
  await mayStill(out());
  await posts(); await settle();
  const r = await out();
  assert.equal(r.resent, true); await settle();
  assert.equal(paid(), 1); assert.equal(await holds(me), 60000n - 6000n - FEE);
});
