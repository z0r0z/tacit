// A swap that does not fill is handed back by the reflection at its output 3: exactly what went in, under the swap's own refund key. The key lists it while the
// checked set holds it, opens it from the key and the chain alone, and moves it to its trading address with a real signed transfer. The cut and the swap
// here are built by the dapp's own builders; the chain, the pool's record and the checked set are answered here.
//
// Run: node tests/swap-refund-note.test.mjs

import './_no-route.mjs';   // these stand in for the public explorers: a page that names no API gateway (see _no-route.mjs)
const store = new Map();
const el = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : el()), apply: () => el(), set: () => true });
globalThis.window = globalThis;
globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => el(), addEventListener() {}, body: el(), head: el(), documentElement: el(), cookie: '' };
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear(), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
globalThis.location = { href: 'http://localhost/', origin: 'http://localhost', hash: '', search: '', pathname: '/', protocol: 'http:', host: 'localhost', hostname: 'localhost' };
try { Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', onLine: true, language: 'en' }, configurable: true }); } catch {}
globalThis.addEventListener = () => {};
globalThis.prompt = () => null; globalThis.alert = () => {}; globalThis.confirm = () => true;
globalThis.__TACIT_NO_INIT__ = true;
store.set('tacit-network-v1', 'mainnet');

const secp = await import('@noble/secp256k1');
const { hexToBytes, bytesToHex } = await import('@noble/hashes/utils');
const { keccak_256 } = await import('@noble/hashes/sha3');
const dapp = await import('../dapp/tacit.js');
const bp = await import('../dapp/bulletproofs.js');
const { parseTx } = await import('../worker-relay/src/lib/btc-pool-chain.js');
const { bech32m } = await import('@scure/base');

let fails = 0;
const ok = (c, m, d = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || !d ? '' : ` — ${d}`)); if (!c) fails++; };

const SK = hexToBytes('0d'.repeat(32));
dapp.wallet.priv = SK; dapp.wallet.pub = secp.getPublicKey(SK, true); dapp.wallet.mode = 'passkey';
const PUB = dapp.wallet.pub;
const ADDR = dapp.wallet.address();
const TAPROOT = bech32m.encode('bc', [1, ...bech32m.toWords(PUB.slice(1))]);
const TETH = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34', TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const POOL = { pool_id: 'aa'.repeat(32), asset_a: TETH, asset_b: TAC, lp_asset_id: 'bb'.repeat(32), fee_bps: 30, reserve_a: '100000000', reserve_b: '100000000', validation: 'verified' };
const hex = (b) => bytesToHex(b);

const chain = new Map();       // txid -> esplora view
const view = (rawHex, height) => {
  const tx = parseTx(hexToBytes(rawHex)).tx;
  return { txid: tx.txid, status: { confirmed: true, block_height: height }, vin: tx.vin.map((i) => ({ txid: i.txid, vout: i.vout, witness: i.witness.map(hex) })), vout: tx.vout.map((o) => ({ scriptpubkey: hex(o.scriptPubKey), value: Number(o.value) })) };
};
let broadcasts = [];
let swapView = null;
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url), method = (opts.method || 'GET').toUpperCase();
  if (method === 'POST' && opts.body && String(opts.body).includes('"jsonrpc"')) {
    const rpc = JSON.parse(opts.body);
    if (rpc.method === 'eth_getStorageAt') return json({ jsonrpc: '2.0', id: rpc.id, result: '0x' + '00'.repeat(32) });
    return json({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'mock' } });
  }
  if (u.includes('/amm/pools')) return json({ pools: [POOL], cursor: null });
  if (u.includes('/amm/swap-accepted')) {
    const d = swapView && dapp.decodeTSwapVarPayload(dapp.txOutputEnvelope(swapView).payload);
    return json(d ? { accepted: true, outcome: 'passthrough', refund_amount: String(d.deltaIn + d.tipAmount), receipt: { asset_id: TAC, commitment: hex(d.cInSecp) }, change: null, scanned_height: 978700 } : { accepted: false, scanned_height: 978700 });
  }
  if (u.includes('/scripthash/')) return json([]);
  if (u.endsWith('/v1/fees/recommended')) return json({ fastestFee: 3, halfHourFee: 2, hourFee: 1, economyFee: 1, minimumFee: 1 });
  if (u.includes(`/address/${TAPROOT}/utxo`)) return json(swapView ? [{ txid: swapView.txid, vout: 1, value: 546, status: swapView.status }] : []);
  if (u.includes(`/address/${TAPROOT}/txs`)) return json(swapView ? [swapView] : []);
  if (u.includes(`/address/${ADDR}/utxo`)) { dapp._testClearRecentSpends(); return json([{ txid: 'ee'.repeat(32), vout: 0, value: 5_000_000, status: { confirmed: true } }]); }
  if (method === 'POST' && u.endsWith('/tx')) { if (!broadcasts.includes(opts.body)) broadcasts.push(opts.body); return new Response('0'.repeat(64), { status: 200 }); }
  if (/\/outspend\/\d+$/.test(u)) return json({ spent: false });
  const m = u.match(/\/tx\/([0-9a-f]{64})$/);
  if (m && chain.has(m[1])) return json(chain.get(m[1]));
  if (u.endsWith(`/tx/${'ee'.repeat(32)}`)) return json({ txid: 'ee'.repeat(32), status: { confirmed: true, block_height: 900000 }, vin: [{ txid: 'ff'.repeat(32), vout: 0, witness: ['00', '00'] }], vout: [{ value: 5_000_000, scriptpubkey: hex(dapp.p2wpkhScript(PUB)) }] });
  if (u.includes('/assets/hint')) return json({ ok: true });
  if (u.includes('/crossout/')) return json({ minted: [], items: [] });
  return json({ error: 'mock: no handler' }, 404);
};

// ── the cut: a transfer of part of an etched note to this key ──
const etchBlinding = 12345n;
const PRIOR = 'cc'.repeat(32);
const cut = await dapp.buildAndBroadcastCXferMulti({ assetIdHex: TAC, recipients: [{ pubHex: hex(PUB), amount: 3000n }], forceUtxos: [{ utxo: { txid: PRIOR, vout: 0, value: 546 }, amount: 5000n, blinding: etchBlinding }] });
const cutView = view(broadcasts[1], 978590);
chain.set(cutView.txid, cutView);
ok(cut.revealTxid === cutView.txid, 'the cut is built');

// ── the swap of the cut note, built by the dapp's own builder ──
const built = await dapp.buildSwapVarEnvelopeSelfFulfill({
  poolReserves: { pool_id_hex: POOL.pool_id, reserve_a: POOL.reserve_a, reserve_b: POOL.reserve_b, fee_bps: 30 },
  assetInputUtxo: { txid: cutView.txid, vout: 0, amount: '3000', blinding: cut.recipients[0].blinding.toString(16).padStart(64, '0'), asset_id_hex: TAC },
  direction: 1, deltaIn: 3000n, minOut: 1n, expiryHeight: 999999, receiveAssetIdHex: TETH,
});
const makeSwap = (txid, height) => ({
  txid, status: { confirmed: true, block_height: height },
  vin: [
    { txid: 'dd'.repeat(32), vout: 0, witness: ['00'.repeat(64), hex(dapp.encodeEnvelopeScript(dapp.wallet.xonly(), built.payload)), '00'.repeat(33)] },
    { txid: cutView.txid, vout: 0, witness: ['00'.repeat(71), hex(PUB)] },
  ],
  vout: [
    { scriptpubkey: '6a', value: 0 }, { scriptpubkey: hex(dapp.p2trScript(PUB.slice(1))), value: 546 },
    { scriptpubkey: hex(dapp.p2trScript(PUB.slice(1))), value: 546 }, { scriptpubkey: hex(built.refundScriptPubKey), value: 546 },
  ],
});
const SWAP = 'ab'.repeat(32);
swapView = makeSwap(SWAP, 978600);
chain.set(SWAP, swapView);
chain.set(PRIOR, { txid: PRIOR, status: { confirmed: true, block_height: 900000 }, vin: [{ txid: 'ff'.repeat(32), vout: 0, witness: ['00', '00'] }], vout: [{ value: 546, scriptpubkey: hex(dapp.p2wpkhScript(PUB)) }] });
const fetchTx = async (id) => chain.get(id) || null;

const cIn = dapp.decodeTSwapVarPayload(built.payload).cInSecp;
const a = secp.ProjectivePoint.fromHex(cIn).toAffine();
const be = (n) => n.toString(16).padStart(64, '0');
const refundX = hex(built.refundScriptPubKey).slice(4);
const heldNote = { commitmentHash: bytesToHex(keccak_256(hexToBytes(be(a.x) + be(a.y)))), asset: TAC, authKey: refundX, bound: false };
const setHolding = (...txids) => dapp._testSetTrackedNotes({ height: 978700, size: txids.length, get: (t, v) => (v === 3 && txids.includes(t) ? heldNote : null), ammPool: () => null });

setHolding();
let notes = await dapp.swapReceiptNotes();
ok(notes.length === 0, 'a swap the checked set holds nothing of at output 3 lists nothing', JSON.stringify(notes.map((n) => n.vout)));

setHolding(SWAP);
notes = await dapp.swapReceiptNotes();
ok(notes.length === 1 && notes[0].vout === 3 && notes[0].amount === 3000n && notes[0].assetIdHex === TAC && notes[0].source === 'swap-refund',
  'handed back: output 3 is listed, opened from the key and the chain, and nothing at output 1', JSON.stringify(notes.map((n) => [n.vout, String(n.amount), n.source])));
ok(!JSON.stringify(notes, (k, v) => (typeof v === 'bigint' ? String(v) : v)).includes(hex(built.refundPriv)), 'what is listed carries no key');

const verdict = async (txid, vout) => { dapp.clearValidatorCaches(); return dapp.validateOutpoint(txid, vout, new Map(), fetchTx); };
ok((await verdict(SWAP, 3)) === true, 'the validator credits it while the checked set holds it');
const OLD = 'ac'.repeat(32);
chain.set(OLD, makeSwap(OLD, 978000));
setHolding(OLD);
ok((await verdict(OLD, 3)) === true, 'and one confirmed up to block 978512 the same');
setHolding();
ok((await verdict(SWAP, 3)) === false && (await verdict(OLD, 3)) === false, 'without it in the set, neither');
setHolding(SWAP, OLD);
const failures = [];
dapp.setStrictValidation({ failures, exits: new Map() });
const strictOld = await dapp.validateOutpoint(OLD, 3, new Map(), fetchTx).catch(() => false);
dapp.setStrictValidation(null);
ok(strictOld === false, 'the shielded pool\'s replay takes no output 3, as before');

await dapp.requireShieldInput(cutView.txid, 0, { fetchTx }).catch(() => {});
for (const id of [SWAP, OLD]) {
  let e = null;
  await dapp.requireShieldInput(id, 3, { fetchTx }).catch((x) => { e = x; });
  ok(e?.barred === 'pool', `a wallet refuses to shield it before anything is sent (${id === OLD ? 'older' : 'newer'})`, String(e?.message || 'passed'));
}

broadcasts = [];
setHolding();
let refused = null;
await dapp.moveBridgedNote({ txid: SWAP, vout: 3, assetIdHex: TAC, swap: true }).catch((e) => { refused = e; });
ok(!!refused && broadcasts.length === 0, 'not held: the move is refused and nothing is sent', refused ? String(refused.message) : `${broadcasts.length} sent`);

setHolding(SWAP);
let err = null;
await dapp.moveBridgedNote({ txid: SWAP, vout: 3, assetIdHex: TAC, swap: true }).catch((e) => { err = e; });
ok(!err && broadcasts.length === 2, 'held: the move sends its two transactions', err ? String(err.message) : `${broadcasts.length} sent`);
if (!err && broadcasts.length === 2) {
  const commit = view(broadcasts[0], 978610), moved = view(broadcasts[1], 978610);
  chain.set(moved.txid, moved);
  ok(moved.vin[1].txid === SWAP && moved.vin[1].vout === 3 && moved.vin[1].witness.length === 1, 'it spends output 3 by its key');
  const asTx = { version: 2, locktime: 0, inputs: parseTx(hexToBytes(broadcasts[1])).tx.vin.map((i) => ({ txid: i.txid, vout: i.vout, sequence: 0xfffffffd, witness: [] })), outputs: moved.vout.map((o) => ({ value: o.value, script: hexToBytes(o.scriptpubkey) })) };
  const prevouts = [{ value: commit.vout[0].value, script: hexToBytes(commit.vout[0].scriptpubkey) }, { value: 546, script: built.refundScriptPubKey }];
  ok(dapp.verifySchnorr(hexToBytes(moved.vin[1].witness[0]), dapp.tapSighashKeyPath(asTx, 1, prevouts, 0x00), hexToBytes(refundX)), 'the signature verifies under output 3\'s own key');
  ok(moved.vout[0].scriptpubkey === hex(dapp.p2wpkhScript(PUB)), 'to this key\'s trading address');
  const env = dapp.txOutputEnvelope(moved);
  const pd = await dapp.getParentEnvelopeData(env, 0, moved.txid);
  const out = dapp.decodeCXferBppPayload(env.payload) || dapp.decodeCXferPayload(env.payload);
  const anchor = new Uint8Array([...hexToBytes(SWAP).reverse(), 3, 0, 0, 0]);
  const found = dapp.openTransferOutput({ priv: SK, pub: PUB, senderPubHex: '02' + refundX, anchorBytes: anchor, vout: 0, ct: out.outputs[0].encryptedAmount, commitment: pd.commitment });
  ok(found?.amount === 3000n, 'a holdings scan opens what arrived from the key alone', String(found?.amount));
  setHolding(SWAP);
  ok((await verdict(moved.txid, 0)) === true, 'and the validator takes it, down to the swap\'s output 3');
  let e = null;
  await dapp.requireShieldInput(moved.txid, 0, { fetchTx }).catch((x) => { e = x; });
  ok(e?.barred === 'pool', 'nor is what came from it shielded', String(e?.message || 'passed'));
}

setHolding(SWAP);
ok((await dapp.swapReceiptNotes()).length === 0, 'once moved it is listed no more');

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
