// Multi-spend Bitcoin shielded pool carriers (several T_BTC_SPEND inputs in one transaction, as the pool relayer
// batches them, or a T_BTC_SPEND riding a later input behind a plain funding input): holdings scan, sats protection,
// exit opening recovery, parent commitment resolution, child validation, sale-key discovery/reading, pool history,
// and worker commitmentForUtxo.
//   node --require ./tools/noweb.cjs tests/btc-pool-multi-spend-carrier.test.mjs

import { JSDOM } from './_jsdom.mjs';
import assert from 'node:assert/strict';

const dom = new JSDOM('', { url: 'http://localhost/' });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  localStorage: dom.window.localStorage,
  location: dom.window.location,
  __TACIT_NO_INIT__: true,
});
if (!globalThis.navigator) globalThis.navigator = dom.window.navigator;
localStorage.setItem('tacit-network-v1', 'mainnet');

const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
let fetchHandler = async (url) => { throw new Error('unexpected fetch: ' + url); };
globalThis.fetch = async (input) => fetchHandler(String(input?.url ?? input));

const T = await import('../dapp/tacit.js');
const S = await import('../dapp/sats/secret.js');
const { bppRangeProve, bigintToBytes32 } = await import('../dapp/bulletproofs-plus.js');
const { makeNoteResolver } = await import('../dapp/btc-pool-zap.js');
const worker = await import('../worker/src/index.js');
const { secp, bytesToHex } = await import('../dapp/vendor/tacit-deps.min.js');

const hex = (b) => Buffer.from(b).toString('hex');
const jsonResp = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});
const makePriv = (seedByte) => new Uint8Array(32).fill(seedByte);
const makeKey = (seedByte) => {
  const priv = makePriv(seedByte);
  const pub = secp.getPublicKey(priv, true);
  return { priv, pub, xonly: pub.slice(1), spk: T.p2wpkhScript(pub), pw: S.poolWalletFor(priv, 'mainnet') };
};

const alice = makeKey(0x11);
const bob = makeKey(0x22);
const relay = makeKey(0x33);
const pool = S.pool;

T.wallet.priv = bob.priv;
T.wallet.pub = bob.pub;
const bobAddr = T.wallet.address();
const bobSpkHex = hex(bob.spk);
const aliceSpkHex = hex(alice.spk);
const RELAY_FUND = 'bc1qrelayfundaddress0000000000000000000000';

const wrapEnvInput = (xonly, payload, txidByte) => {
  const script = T.encodeEnvelopeScript(xonly, payload);
  return {
    txid: txidByte.repeat(32),
    vout: 0,
    witness: ['00'.repeat(64), hex(script), 'c0' + '11'.repeat(32)],
    prevout: { scriptpubkey_type: 'v1_p2tr', value: 2000 },
  };
};
const plainFundingInput = (txidByte, addr = RELAY_FUND) => ({
  txid: txidByte.repeat(32),
  vout: 0,
  witness: ['30'.repeat(36), '02' + '22'.repeat(32)],
  prevout: { scriptpubkey_type: 'v0_p2wpkh', scriptpubkey_address: addr, value: 50000 },
});
const makeSpendPayload = (built) => pool.assembleSpendEnvelope(built.body, new Uint8Array(64).fill(7));

// Initial notes for Alice (1000) and Bob (800).
const aliceInit = pool.createNote(alice.pw.addressString, '0x' + TAC, 1000n, { network: 'mainnet' });
const bobInit = pool.createNote(bob.pw.addressString, '0x' + TAC, 800n, { network: 'mainnet' });
const initFeed = [
  { leafIndex: 0, txid: 'a0'.repeat(32), height: 899000, leaf: aliceInit.leaf, asset: '0x' + TAC, pkEph: aliceInit.pkEph, ctNote: aliceInit.ctNote },
  { leafIndex: 1, txid: 'b0'.repeat(32), height: 899000, leaf: bobInit.leaf, asset: '0x' + TAC, pkEph: bobInit.pkEph, ctNote: bobInit.ctNote },
];
const aliceMine = pool.scan(alice.pw, initFeed);
const bobMine = pool.scan(bob.pw, initFeed);
assert.equal(aliceMine.length, 1);
assert.equal(bobMine.length, 1);

const aliceSelf = { address: alice.pw.internalAddress, network: 'mainnet' };
const bobSelf = { address: bob.pw.internalAddress, network: 'mainnet' };
const confirmedAt = Math.floor(Date.now() / 1000) - 6 * 3600;

// ── 1. Multi-spend carrier: vin[0] = Alice (no exit), vin[1] = Bob (exit 300 to Bob at vout 0) ──
const alicePrivate = pool.buildSpendBody({
  asset: '0x' + TAC, hAnchor: 899000, inputs: aliceMine, network: 'mainnet',
  outputs: [{ ...aliceSelf, value: 1000n }, { ...aliceSelf, value: 0n }, { ...aliceSelf, value: 0n }],
});
const bobExitHome = pool.buildSpendBody({
  asset: '0x' + TAC, hAnchor: 899000, inputs: bobMine, network: 'mainnet',
  outputs: [{ ...bobSelf, value: 500n }, { ...bobSelf, value: 0n }, { ...bobSelf, value: 0n }],
  exit: { exitVout: 0, scriptPubKey: '0x' + bobSpkHex, value: 300n },
});
const TX_BATCH = 'c1'.repeat(32);
const txBatch = {
  txid: TX_BATCH, version: 2, locktime: 0,
  vin: [
    wrapEnvInput(alice.xonly, makeSpendPayload(alicePrivate), '11'),
    wrapEnvInput(bob.xonly, makeSpendPayload(bobExitHome), '22'),
    plainFundingInput('33'),
  ],
  vout: [
    { scriptpubkey: bobSpkHex, scriptpubkey_type: 'v0_p2wpkh', scriptpubkey_address: bobAddr, value: 546 },
    { scriptpubkey: aliceSpkHex, scriptpubkey_type: 'v0_p2wpkh', value: 5000 },
  ],
  status: { confirmed: true, block_height: 900000, block_time: confirmedAt },
};
const utxoBatch = { txid: TX_BATCH, vout: 0, value: 546, status: txBatch.status };

const routes = new Map();
fetchHandler = async (url) => {
  for (const [k, f] of routes) if (url.includes(k)) return jsonResp(f(url));
  throw new Error('offline: ' + url);
};
routes.set(`/address/${bobAddr}/utxo`, () => [utxoBatch]);
routes.set(`/tx/${TX_BATCH}/outspend`, () => ({ spent: false }));
routes.set(`/tx/${TX_BATCH}`, () => txBatch);
let batchExitRec = { exists: false, height: 899999 };
routes.set(`/btc-pool/exit/${TX_BATCH}/0`, () => batchExitRec);

const scanTac = async () => {
  T.invalidateHoldingsCache();
  T.clearBtcPoolExitCache();
  T.clearValidatorCaches();
  return (await T.scanHoldings(true)).get(TAC);
};

// 1a. Replay behind: unverified, never spendable as plain sats.
let h = await scanTac();
assert.ok(h, 'vin[1] exit appears in holdings even before replay reaches it');
assert.equal(h.balance, 0n);
assert.equal(h.unverified.length, 1);
assert.equal(T.selectSatsUtxosSafe([utxoBatch], new Map([[TAC, h]])).length, 0, 'vin[1] exit is never spendable as sats');
console.log('ok 1a - unconfirmed/behind vin[1] exit is unverified and protected from sats selection');

// 1b. Replay accepts: ghost before recovery, credited after recoverExitOpenings.
batchExitRec = {
  exists: true, txid: TX_BATCH, vout: 0, height: 900010,
  asset: '0x' + TAC, Cx: bobExitHome.exit.cx, Cy: bobExitHome.exit.cy,
};
h = await scanTac();
assert.equal(h.balance, 0n);
assert.deepEqual(h.ghosts.map((g) => `${g.utxo.txid}:${g.utxo.vout}`), [`${TX_BATCH}:0`]);
assert.equal(T.selectSatsUtxosSafe([utxoBatch], new Map([[TAC, h]])).length, 0, 'vin[1] ghost is never spendable as sats');

const recovered = await S.recoverExitOpenings(T, {
  poolWallet: bob.pw, asset: TAC, utxos: h.ghosts.map((g) => g.utxo),
  notes: bobMine.map((x) => ({ ...x, spent: true })),
});
assert.equal(recovered, 1, 'recoverExitOpenings recovers opening from vin[1]');
h = await scanTac();
assert.equal(h.balance, 300n, 'scanHoldings credits vin[1] exit after recovery');
assert.equal(h.ghosts.length, 0);
console.log('ok 1b - vin[1] exit ghosts, recovers via recoverExitOpenings, and credits 300');

// 1c. Cold-cache getParentEnvelopeData, makeNoteResolver, and child CXFER validation.
T.clearBtcPoolExitCache();
T.clearValidatorCaches();
const envFor0 = T.txOutputEnvelope(txBatch, 0);
assert.equal(envFor0.opcode, 0x6d);
const pdCold = await T.getParentEnvelopeData(envFor0, 0, TX_BATCH);
assert.ok(pdCold, 'getParentEnvelopeData resolves vin[1] exit on cold cache');
assert.equal(pdCold.assetIdHex, TAC);
const resolved = await makeNoteResolver({
  validateOutpoint: (a, b, s, f) => T.validateOutpoint(a, b, s, f),
  txOutputEnvelope: T.txOutputEnvelope,
  getParentEnvelopeData: T.getParentEnvelopeData,
  fetchTx: async (id) => (id === TX_BATCH ? txBatch : null),
})(TX_BATCH, 0);
assert.ok(resolved && resolved.assetIdHex === TAC, 'makeNoteResolver resolves vin[1] exit');

// Child T_CXFER_BPP spending TX_BATCH:0 with pre-populated validatedSet (cold _btcPoolExitMatched).
T.clearBtcPoolExitCache();
T.clearValidatorCaches();
const rIn = BigInt(bobExitHome.exit.blinding);
const rOut = 0x123456n;
const COut = T.pedersenCommit(300n, rOut).toRawBytes(true);
const rp = bppRangeProve([300n], [rOut]).proof;
const diff = T.modN(rOut - rIn);
const kMsg = T.computeKernelMsg(T.hexToBytes(TAC), [{ txid: TX_BATCH, vout: 0 }], [COut], 0n);
const kSig = T.signSchnorr(kMsg, bigintToBytes32(diff));
const cxPayload = T.encodeCXferBppPayload({
  assetId: T.hexToBytes(TAC),
  kernelSig: kSig,
  outputs: [{ commitment: COut, encryptedAmount: new Uint8Array(8) }],
  rangeproof: rp,
});
const TX_CHILD = 'c2'.repeat(32);
const txChild = {
  txid: TX_CHILD, version: 2, locktime: 0,
  vin: [
    wrapEnvInput(bob.xonly, cxPayload, '44'),
    { txid: TX_BATCH, vout: 0, prevout: { scriptpubkey: bobSpkHex, value: 546 }, witness: [] },
  ],
  vout: [{ scriptpubkey: bobSpkHex, value: 546 }],
  status: { confirmed: true, block_height: 900005, block_time: confirmedAt },
};
const preValidated = new Map([[`${TX_BATCH}:0`, true]]);
const childOk = await T.validateOutpoint(
  TX_CHILD, 0, preValidated,
  async (id) => (id === TX_CHILD ? txChild : id === TX_BATCH ? txBatch : null),
);
assert.equal(childOk, true, 'child T_CXFER spending vin[1] exit validates on cold exit-match cache');
console.log('ok 1c - getParentEnvelopeData, makeNoteResolver, and child validation work for vin[1] exit');

// 1d. isPlainSats fails closed for vin[1] exit even above dust, while allowing plain change at vout 1.
const txBatchHigh = {
  ...txBatch,
  vout: [
    { ...txBatch.vout[0], value: 5000 },
    { ...txBatch.vout[1], value: 5000 },
  ],
};
assert.equal(await S.isPlainSats(T, txBatchHigh, 0), false, 'vin[1] exit above dust is never plain sats');
assert.equal(await S.isPlainSats(T, txBatchHigh, 1), true, 'non-exit change above dust stays plain sats');
console.log('ok 1d - isPlainSats protects vin[1] exit above dust');

// ── 2. Colliding rejected vin[0] exit + accepted vin[1] exit at the same vout & scriptPubKey ──
const aliceBogusExit = pool.buildSpendBody({
  asset: '0x' + TAC, hAnchor: 899000, inputs: aliceMine, network: 'mainnet',
  outputs: [{ ...aliceSelf, value: 900n }, { ...aliceSelf, value: 0n }, { ...aliceSelf, value: 0n }],
  exit: { exitVout: 0, scriptPubKey: '0x' + bobSpkHex, value: 100n },
});
const TX_COLLIDE = 'c3'.repeat(32);
const txCollide = {
  txid: TX_COLLIDE, version: 2, locktime: 0,
  vin: [
    wrapEnvInput(alice.xonly, makeSpendPayload(aliceBogusExit), '55'),
    wrapEnvInput(bob.xonly, makeSpendPayload(bobExitHome), '66'),
  ],
  vout: [{ scriptpubkey: bobSpkHex, scriptpubkey_type: 'v0_p2wpkh', scriptpubkey_address: bobAddr, value: 546 }],
  status: { confirmed: true, block_height: 900001, block_time: confirmedAt },
};
const utxoCollide = { txid: TX_COLLIDE, vout: 0, value: 546, status: txCollide.status };
routes.set(`/address/${bobAddr}/utxo`, () => [utxoCollide]);
routes.set(`/tx/${TX_COLLIDE}/outspend`, () => ({ spent: false }));
routes.set(`/tx/${TX_COLLIDE}`, () => txCollide);
routes.set(`/btc-pool/exit/${TX_COLLIDE}/0`, () => ({
  exists: true, txid: TX_COLLIDE, vout: 0, height: 900010,
  asset: '0x' + TAC, Cx: bobExitHome.exit.cx, Cy: bobExitHome.exit.cy,
}));
const compressedOf = (cx, cy) => {
  const x = cx.replace(/^0x/, '').toLowerCase();
  const y = cy.replace(/^0x/, '').toLowerCase();
  return ((parseInt(y.slice(-2), 16) & 1) ? '03' : '02') + x;
};

T.recordOpening(TX_COLLIDE, 0, TAC, 300n, BigInt(bobExitHome.exit.blinding));
h = await scanTac();
assert.equal(h.balance, 300n, 'replay-accepted vin[1] exit credits even when rejected vin[0] targets same vout');
T.clearBtcPoolExitCache();
T.clearValidatorCaches();
const pdCollide = await T.getParentEnvelopeData(T.txOutputEnvelope(txCollide, 0), 0, TX_COLLIDE, null, txCollide);
assert.ok(pdCollide && pdCollide.assetIdHex === TAC, 'getParentEnvelopeData with parentTx resolves accepted vin[1] over rejected vin[0]');
assert.equal(bytesToHex(pdCollide.commitment), compressedOf(bobExitHome.exit.cx, bobExitHome.exit.cy), 'resolved commitment is Bob’s accepted vin[1], not Alice’s rejected vin[0]');

// 2b. Same-wallet collision: rejected Bob vin[0] (100 TAC) + accepted Bob vin[1] (300 TAC) at same vout & script.
const bobRejectedExit = pool.buildSpendBody({
  asset: '0x' + TAC, hAnchor: 899000, inputs: bobMine, network: 'mainnet',
  outputs: [{ ...bobSelf, value: 700n }, { ...bobSelf, value: 0n }, { ...bobSelf, value: 0n }],
  exit: { exitVout: 0, scriptPubKey: '0x' + bobSpkHex, value: 100n },
});
const TX_SELF_COLLIDE = 'c9'.repeat(32);
const txSelfCollide = {
  txid: TX_SELF_COLLIDE, version: 2, locktime: 0,
  vin: [
    wrapEnvInput(bob.xonly, makeSpendPayload(bobRejectedExit), '67'),
    wrapEnvInput(bob.xonly, makeSpendPayload(bobExitHome), '68'),
  ],
  vout: [{ scriptpubkey: bobSpkHex, scriptpubkey_type: 'v0_p2wpkh', scriptpubkey_address: bobAddr, value: 546 }],
  status: { confirmed: true, block_height: 900002, block_time: confirmedAt },
};
const utxoSelfCollide = { txid: TX_SELF_COLLIDE, vout: 0, value: 546, status: txSelfCollide.status };
routes.set(`/address/${bobAddr}/utxo`, () => [utxoSelfCollide]);
routes.set(`/tx/${TX_SELF_COLLIDE}/outspend`, () => ({ spent: false }));
routes.set(`/tx/${TX_SELF_COLLIDE}`, () => txSelfCollide);
routes.set(`/btc-pool/exit/${TX_SELF_COLLIDE}/0`, () => ({
  exists: true, txid: TX_SELF_COLLIDE, vout: 0, height: 900010,
  asset: '0x' + TAC, Cx: bobExitHome.exit.cx, Cy: bobExitHome.exit.cy,
}));
const nSelf = await S.recoverExitOpenings(T, {
  poolWallet: bob.pw, asset: TAC, utxos: [utxoSelfCollide],
  notes: bobMine.map((x) => ({ ...x, spent: true })),
});
assert.equal(nSelf, 1);
h = await scanTac();
assert.equal(h.balance, 300n, 'recoverExitOpenings picks accepted vin[1] opening over same-wallet rejected vin[0]');
console.log('ok 2 - rejected vin[0] (foreign or same-wallet) colliding on exitVout does not shadow accepted vin[1] exit');

// ── 3. Relayed multi-spend carrier for sale keys (past SALE_GAP) and poolHistory ──
const FAR = 9;
const bobSaleKey = S.saleKey(bob.pw, FAR);
const bobBigInit = pool.createNote(bob.pw.addressString, '0x' + TAC, 1_000_000n, { network: 'mainnet' });
const bigInitFeed = [
  ...initFeed,
  { leafIndex: 2, txid: 'b1'.repeat(32), height: 899001, leaf: bobBigInit.leaf, asset: '0x' + TAC, pkEph: bobBigInit.pkEph, ctNote: bobBigInit.ctNote },
];
const bobBigMine = pool.scan(bob.pw, [bigInitFeed[2]]);
const aliceSaleExit = pool.buildSpendBody({
  asset: '0x' + TAC, hAnchor: 899000, inputs: aliceMine, network: 'mainnet',
  outputs: [{ address: relay.pw.addressString, value: 20n }, { ...aliceSelf, value: 780n }, { ...aliceSelf, value: 0n }],
  exit: { exitVout: 0, scriptPubKey: '0x' + aliceSpkHex, value: 200n },
});
const bobSaleExit = pool.buildSpendBody({
  asset: '0x' + TAC, hAnchor: 899000, inputs: bobBigMine, network: 'mainnet',
  outputs: [{ address: relay.pw.addressString, value: 100_000n }, { ...bobSelf, value: 650_000n }, { ...bobSelf, value: 0n }],
  exit: { exitVout: 1, scriptPubKey: '0x' + bobSaleKey.scriptPubKey, value: 250_000n },
});
const TX_SALE_BATCH = 'c4'.repeat(32);
const txSaleBatch = {
  txid: TX_SALE_BATCH, version: 2, locktime: 0,
  vin: [
    wrapEnvInput(alice.xonly, makeSpendPayload(aliceSaleExit), '77'),
    wrapEnvInput(bob.xonly, makeSpendPayload(bobSaleExit), '88'),
    plainFundingInput('99', RELAY_FUND),
  ],
  vout: [
    { scriptpubkey: aliceSpkHex, scriptpubkey_type: 'v0_p2wpkh', scriptpubkey_address: 'bc1qalice000000000000000000000000000000', value: 546 },
    { scriptpubkey: bobSaleKey.scriptPubKey, scriptpubkey_type: 'v0_p2wpkh', scriptpubkey_address: bobSaleKey.address, value: 546 },
    { scriptpubkey: aliceSpkHex, scriptpubkey_type: 'v0_p2wpkh', value: 40000 },
  ],
  status: { confirmed: true, block_height: 900020, block_time: confirmedAt + 600 },
};

const scanWithMeta = (pw, feed) => feed.map((f) => {
  const got = pool.tryReceive(pw, f);
  return got ? { ...got, txid: f.txid, height: f.height } : null;
}).filter(Boolean);

const bobSaleFeed = [
  ...bigInitFeed,
  ...aliceSaleExit.outputs.map((o, j) => ({ leafIndex: 3 + j, txid: TX_SALE_BATCH, height: 900020, leaf: o.leaf, asset: '0x' + TAC, pkEph: o.pkEph, ctNote: o.ctNote })),
  ...bobSaleExit.outputs.map((o, j) => ({ leafIndex: 6 + j, txid: TX_SALE_BATCH, height: 900020, leaf: o.leaf, asset: '0x' + TAC, pkEph: o.pkEph, ctNote: o.ctNote })),
];
const bobNotesSale = scanWithMeta(bob.pw, bobSaleFeed).map((n) => (n.txid === 'b1'.repeat(32) ? { ...n, spent: true } : n));

routes.clear();
routes.set(`/tx/${TX_SALE_BATCH}`, () => txSaleBatch);
routes.set(`/address/${bobSaleKey.address}/utxo`, () => [{ txid: TX_SALE_BATCH, vout: 1, value: 546, status: txSaleBatch.status }]);
routes.set(`/address/${bobSaleKey.address}`, () => ({ chain_stats: { tx_count: 1 }, mempool_stats: { tx_count: 0 } }));
routes.set('/address/', () => ({ chain_stats: { tx_count: 0 }, mempool_stats: { tx_count: 0 } }));

const skFromSpends = await S.saleKeysFromSpends(T, bob.pw, bobNotesSale, TAC, { addresses: [relay.pw.addressString] });
assert.equal(skFromSpends.keys.length, 1, 'spentToSaleKeys finds far sale key from vin[1]');
assert.equal(skFromSpends.keys[0].counter, FAR);
assert.equal(skFromSpends.keys[0].notes.length, 1);
assert.equal(skFromSpends.keys[0].notes[0].value, 250_000n);
assert.equal(skFromSpends.keys[0].notes[0].vout, 1);
assert.deepEqual(skFromSpends.unread, []);

const skFull = await S.saleKeys(T, bob.pw, bobNotesSale, TAC, { addresses: [relay.pw.addressString] });
assert.ok(skFull.keys.some((k) => k.counter === FAR && k.notes.length === 1 && k.notes[0].value === 250_000n), 'saleKeys finds and recovers far vin[1] take-out');
assert.deepEqual(skFull.unread, []);

// Missing relay address (fee > maxSearch): must report vin[1] exit as unread, not silently drop it.
const skNoRelay = await S.saleKeysFromSpends(T, bob.pw, bobNotesSale, TAC, { addresses: [] });
assert.equal(skNoRelay.keys[0].notes.length, 0);
assert.deepEqual(skNoRelay.unread, [{ txid: TX_SALE_BATCH, vout: 1 }], 'unreadable vin[1] take-out is reported as unread');
console.log('ok 3a - saleKeys and saleKeysFromSpends find, recover, and report unread for vin[1] take-outs');

// poolHistory on TX_SALE_BATCH attributes Bob's vin[1] spend, not Alice's vin[0].
const histSale = await S.poolHistory(T, bob.pw, bobNotesSale, { relayFund: RELAY_FUND });
const saleRow = histSale.find((r) => r.txid === TX_SALE_BATCH);
assert.ok(saleRow);
assert.equal(saleRow.kind, 'for-sale');
assert.equal(saleRow.delta, 650_000n - 1_000_000n);
assert.equal(saleRow.to, bobSaleKey.address);
console.log('ok 3b - poolHistory reads Bob’s vin[1] spend instead of Alice’s vin[0]');

// ── 4. Multi-spend carrier where Alice pays Bob (vin[0]) and Bob combines/spends (vin[1]) ──
const alicePaysBob = pool.buildSpendBody({
  asset: '0x' + TAC, hAnchor: 899000, inputs: aliceMine, network: 'mainnet',
  outputs: [{ address: relay.pw.addressString, value: 20n }, { address: bob.pw.addressString, value: 120n }, { ...aliceSelf, value: 860n }],
});
const bobRelayedCombine = pool.buildSpendBody({
  asset: '0x' + TAC, hAnchor: 899000, inputs: bobMine, network: 'mainnet',
  outputs: [{ address: relay.pw.addressString, value: 20n }, { ...bobSelf, value: 780n }, { ...bobSelf, value: 0n }],
});
const TX_MIXED = 'c5'.repeat(32);
const txMixed = {
  txid: TX_MIXED, version: 2, locktime: 0,
  vin: [
    wrapEnvInput(alice.xonly, makeSpendPayload(alicePaysBob), 'a1'),
    wrapEnvInput(bob.xonly, makeSpendPayload(bobRelayedCombine), 'b1'),
    plainFundingInput('c1', RELAY_FUND),
  ],
  vout: [{ scriptpubkey: aliceSpkHex, value: 40000 }],
  status: { confirmed: true, block_height: 900030, block_time: confirmedAt + 1200 },
};
const mixedFeed = [
  ...initFeed,
  ...alicePaysBob.outputs.map((o, j) => ({ leafIndex: 2 + j, txid: TX_MIXED, height: 900030, leaf: o.leaf, asset: '0x' + TAC, pkEph: o.pkEph, ctNote: o.ctNote })),
  ...bobRelayedCombine.outputs.map((o, j) => ({ leafIndex: 5 + j, txid: TX_MIXED, height: 900030, leaf: o.leaf, asset: '0x' + TAC, pkEph: o.pkEph, ctNote: o.ctNote })),
];
const bobNotesMixed = scanWithMeta(bob.pw, mixedFeed).map((n) => (n.txid === 'b0'.repeat(32) ? { ...n, spent: true } : n));
routes.set(`/tx/${TX_MIXED}`, () => txMixed);

const histMixed = await S.poolHistory(T, bob.pw, bobNotesMixed, { relayFund: RELAY_FUND });
const mixedRows = histMixed.filter((r) => r.txid === TX_MIXED);
assert.equal(mixedRows.length, 2, 'separate rows for own spend and incoming payment in the same carrier');
assert.ok(mixedRows.some((r) => r.kind === 'combined' && r.delta === -20n), 'own vin[1] spend has exact delta (-20)');
assert.ok(mixedRows.some((r) => r.kind === 'received' && r.delta === 120n), 'incoming payment from vin[0] is recorded separately (+120)');
console.log('ok 4 - poolHistory separates own spend and incoming payment in the same multi-spend carrier');

// ── 5. worker.commitmentForUtxo accepts T_BTC_SPEND on vin[1] when vin[0] has no envelope ──
const TX_LATER_VIN = 'c6'.repeat(32);
const txLaterVin = {
  txid: TX_LATER_VIN, version: 2, locktime: 0,
  vin: [
    plainFundingInput('d1'),
    wrapEnvInput(bob.xonly, makeSpendPayload(bobExitHome), 'e1'),
  ],
  vout: [{ scriptpubkey: bobSpkHex, value: 546 }],
  status: { confirmed: true, block_height: 900040, block_time: confirmedAt + 1800 },
};
const TX_VIN0_TRANSPARENT = 'c7'.repeat(32);
const txVin0Transparent = {
  txid: TX_VIN0_TRANSPARENT, version: 2, locktime: 0,
  vin: [
    wrapEnvInput(bob.xonly, cxPayload, 'f1'),
    wrapEnvInput(bob.xonly, makeSpendPayload(bobExitHome), 'f2'),
  ],
  vout: [{ scriptpubkey: bobSpkHex, value: 546 }],
};
const TX_PLAIN = 'c8'.repeat(32);
const txPlain = { txid: TX_PLAIN, vin: [plainFundingInput('f3')], vout: [{ scriptpubkey: bobSpkHex, value: 546 }] };

const workerEnv = { REGISTRY_KV: { get: async () => null, put: async () => {}, delete: async () => {} } };
routes.clear();
routes.set(`/tx/${TX_LATER_VIN}`, () => txLaterVin);
routes.set(`/tx/${TX_VIN0_TRANSPARENT}`, () => txVin0Transparent);
routes.set(`/tx/${TX_PLAIN}`, () => txPlain);
routes.set(`/btc-pool/exit/${TX_LATER_VIN}/0`, () => ({
  exists: true, txid: TX_LATER_VIN, vout: 0, height: 900045,
  asset: '0x' + TAC, Cx: bobExitHome.exit.cx, Cy: bobExitHome.exit.cy,
}));

const wRes = await worker.commitmentForUtxo(workerEnv, TX_LATER_VIN, 0, 'mainnet');
assert.equal(wRes.asset_id, TAC);
const cyHex = bobExitHome.exit.cy.replace(/^0x/, '').toLowerCase();
const cxHex = bobExitHome.exit.cx.replace(/^0x/, '').toLowerCase();
assert.equal(wRes.commitment, ((parseInt(cyHex.slice(-2), 16) & 1) ? '03' : '02') + cxHex);

// When vin[0] carries a transparent Tacit op (T_CXFER), vin[0] still governs and vin[1]'s T_BTC_SPEND is not used.
const wTrans = await worker.commitmentForUtxo(workerEnv, TX_VIN0_TRANSPARENT, 0, 'mainnet');
assert.equal(wTrans.commitment, bytesToHex(COut));

// When no input carries a Tacit envelope, error message stays unchanged.
await assert.rejects(
  worker.commitmentForUtxo(workerEnv, TX_PLAIN, 0, 'mainnet'),
  /parent tx has no taproot script-path witness/,
);
// Ordinary non-Tacit Taproot script-path witness on vin[0] + T_BTC_SPEND on vin[1] is accepted (carrierPoolEnvelopes).
const TX_NON_TACIT_TR = 'ca'.repeat(32);
const txNonTacitTr = {
  txid: TX_NON_TACIT_TR, version: 2, locktime: 0,
  vin: [
    { txid: 'e2'.repeat(32), vout: 0, witness: ['00'.repeat(64), '51', 'c0' + '11'.repeat(32)] },
    wrapEnvInput(bob.xonly, makeSpendPayload(bobExitHome), 'e3'),
  ],
  vout: [{ scriptpubkey: bobSpkHex, value: 546 }],
};
routes.set(`/tx/${TX_NON_TACIT_TR}`, () => txNonTacitTr);
routes.set(`/btc-pool/exit/${TX_NON_TACIT_TR}/0`, () => ({
  exists: true, txid: TX_NON_TACIT_TR, vout: 0, height: 900045,
  asset: '0x' + TAC, Cx: bobExitHome.exit.cx, Cy: bobExitHome.exit.cy,
}));
const wNonTacit = await worker.commitmentForUtxo(workerEnv, TX_NON_TACIT_TR, 0, 'mainnet');
assert.equal(wNonTacit.commitment, compressedOf(bobExitHome.exit.cx, bobExitHome.exit.cy));
assert.equal(T.txOutputEnvelope(txNonTacitTr, 0)?.opcode, 0x6d);

// vin[0] = T_BTC_SHIELD (0x6c) + vin[1] = T_BTC_SPEND (0x6d): shield on vin[0] suppresses later spends.
const TX_SHIELD_WIN = 'cb'.repeat(32);
const txShieldWin = {
  txid: TX_SHIELD_WIN, version: 2, locktime: 0,
  vin: [
    wrapEnvInput(alice.xonly, new Uint8Array([0x6c, ...new Uint8Array(40)]), 'e4'),
    wrapEnvInput(bob.xonly, makeSpendPayload(bobExitHome), 'e5'),
  ],
  vout: [{ scriptpubkey: bobSpkHex, value: 546 }],
};
routes.set(`/tx/${TX_SHIELD_WIN}`, () => txShieldWin);
assert.equal(T.txOutputEnvelope(txShieldWin, 0)?.opcode, 0x6c);
assert.deepEqual(T.carrierSpendEnvelopes(txShieldWin), []);
await assert.rejects(worker.commitmentForUtxo(workerEnv, TX_SHIELD_WIN, 0, 'mainnet'), /unsupported envelope opcode/);
console.log('ok 5 - worker commitmentForUtxo handles later-input T_BTC_SPEND and preserves vin[0] precedence');

// ── 6. Edge cases: aggregated carrier, cross-asset sale key, multi-want / malformed spk, rejected/replayed history ──
// 6a. Aggregated carrier: proofless spends (proof_len = 0) on vin[0..1] + T_BTC_AGG (0x6e) on vin[2].
const aggPayload0 = new Uint8Array([...alicePrivate.body, 0, 0]);
const aggPayload1 = new Uint8Array([...bobExitHome.body, 0, 0]);
const aggMarker = new Uint8Array([0x6e, 0x01, 0x02, 0x00, 0x04, 0xaa, 0xbb, 0xcc, 0xdd]);
const TX_AGG = 'cc'.repeat(32);
const txAgg = {
  txid: TX_AGG, version: 2, locktime: 0,
  vin: [
    wrapEnvInput(alice.xonly, aggPayload0, 'a2'),
    wrapEnvInput(bob.xonly, aggPayload1, 'b2'),
    wrapEnvInput(relay.xonly, aggMarker, 'c2'),
    plainFundingInput('d2'),
  ],
  vout: [{ scriptpubkey: bobSpkHex, value: 5000 }],
  status: { confirmed: true, block_height: 900050, block_time: confirmedAt + 2400 },
};
assert.equal(T.carrierSpendEnvelopes(txAgg).length, 2, 'T_BTC_AGG on vin[2] is ignored by carrierSpendEnvelopes');
assert.equal(T.txOutputEnvelope(txAgg, 0)?.opcode, 0x6d);
assert.equal(await S.isPlainSats(T, txAgg, 0), false, 'aggregated proofless vin[1] exit is protected by isPlainSats');

// 6b. isPlainSats: rejected want + accepted want on same vout -> true; malformed scriptpubkey -> false (no crash).
const wantRejected = pool.buildSpendBody({
  asset: '0x' + TAC, hAnchor: 899000, inputs: aliceMine, network: 'mainnet',
  outputs: [{ ...aliceSelf, value: 1000n }, { ...aliceSelf, value: 0n }, { ...aliceSelf, value: 0n }],
  want: { vout: 0, value: 380n, scriptPubKey: '0x' + aliceSpkHex },
});
const wantAccepted = pool.buildSpendBody({
  asset: '0x' + TAC, hAnchor: 899000, inputs: bobMine, network: 'mainnet',
  outputs: [{ ...bobSelf, value: 800n }, { ...bobSelf, value: 0n }, { ...bobSelf, value: 0n }],
  want: { vout: 0, value: 380n, scriptPubKey: '0x' + bobSpkHex },
});
const txMultiWant = {
  txid: 'cd'.repeat(32),
  vin: [
    wrapEnvInput(alice.xonly, makeSpendPayload(wantRejected), 'a3'),
    wrapEnvInput(bob.xonly, makeSpendPayload(wantAccepted), 'b3'),
  ],
  vout: [{ scriptpubkey: bobSpkHex, value: 380 }],
};
assert.equal(await S.isPlainSats(T, txMultiWant, 0), true, 'accepted vin[1] want is not blocked by mismatched vin[0] want');
const txBadSpk = { ...txMultiWant, vout: [{ scriptpubkey: 'not-hex!', value: 380 }] };
assert.equal(await S.isPlainSats(T, txBadSpk, 0), false, 'malformed scriptpubkey fails closed without throwing');

// 6c. Cross-asset exit at sale key: cBTC exit at Bob's sale key is ignored when scanning TAC (no misattribution, no unread).
const CBTC = S.MAINNET_POOL_ASSETS[1].id;
const bobCbtcInit = pool.createNote(bob.pw.addressString, '0x' + CBTC, 500_000n, { network: 'mainnet' });
const bobCbtcMine = pool.scan(bob.pw, [{ leafIndex: 0, leaf: bobCbtcInit.leaf, asset: '0x' + CBTC, pkEph: bobCbtcInit.pkEph, ctNote: bobCbtcInit.ctNote }]);
const bobSaleKey0 = S.saleKey(bob.pw, 0);
const bobCbtcExit = pool.buildSpendBody({
  asset: '0x' + CBTC, hAnchor: 899000, inputs: bobCbtcMine, network: 'mainnet',
  outputs: [{ address: relay.pw.addressString, value: 100_000n }, { ...bobSelf, value: 200_000n }, { ...bobSelf, value: 0n }],
  exit: { exitVout: 0, scriptPubKey: '0x' + bobSaleKey0.scriptPubKey, value: 200_000n },
});
const TX_CBTC_EXIT = 'ce'.repeat(32);
const txCbtcExit = {
  txid: TX_CBTC_EXIT, version: 2, locktime: 0,
  vin: [wrapEnvInput(bob.xonly, makeSpendPayload(bobCbtcExit), 'a4')],
  vout: [{ scriptpubkey: bobSaleKey0.scriptPubKey, value: 546 }],
  status: { confirmed: true, block_height: 900055, block_time: confirmedAt + 2600 },
};
routes.clear();
routes.set(`/tx/${TX_CBTC_EXIT}`, () => txCbtcExit);
routes.set(`/tx/${TX_SALE_BATCH}`, () => txSaleBatch);
routes.set(`/address/${bobSaleKey0.address}/utxo`, () => [{ txid: TX_CBTC_EXIT, vout: 0, value: 546, status: txCbtcExit.status }]);
routes.set(`/address/${bobSaleKey0.address}`, () => ({ chain_stats: { tx_count: 1 }, mempool_stats: { tx_count: 0 } }));
routes.set('/utxo', () => []);
routes.set('/address/', () => ({ chain_stats: { tx_count: 0 }, mempool_stats: { tx_count: 0 } }));
const skCrossAsset = await S.saleKeys(T, bob.pw, bobNotesSale, TAC, { addresses: [relay.pw.addressString] });
assert.deepEqual(skCrossAsset.keys.find((k) => k.counter === 0)?.notes || [], [], 'cBTC exit is not misattributed as TAC');
assert.deepEqual(skCrossAsset.unread, [], 'cBTC exit does not pollute TAC unread list');

// 6d. poolHistory: rejected/replayed spend of Bob in the same carrier produces NO phantom debit/withdrawal.
const bobUnspentInit = pool.createNote(bob.pw.addressString, '0x' + TAC, 999n, { network: 'mainnet' });
const bobUnspentFeed = { leafIndex: 9, txid: 'b9'.repeat(32), height: 899002, leaf: bobUnspentInit.leaf, asset: '0x' + TAC, pkEph: bobUnspentInit.pkEph, ctNote: bobUnspentInit.ctNote };
const bobUnspentMine = pool.scan(bob.pw, [bobUnspentFeed]);
const bobRejectedGhostSpend = pool.buildSpendBody({
  asset: '0x' + TAC, hAnchor: 899000, inputs: bobUnspentMine, network: 'mainnet',
  outputs: [{ ...bobSelf, value: 100n }, { ...bobSelf, value: 0n }, { ...bobSelf, value: 0n }],
  exit: { exitVout: 0, scriptPubKey: '0x' + bobSpkHex, value: 899n },
});
const TX_REPLAY_GUARD = 'cf'.repeat(32);
const txReplayGuard = {
  txid: TX_REPLAY_GUARD, version: 2, locktime: 0,
  vin: [
    wrapEnvInput(bob.xonly, makeSpendPayload(bobRejectedGhostSpend), 'a5'), // rejected: zero leaves in feed
    wrapEnvInput(bob.xonly, makeSpendPayload(bobRelayedCombine), 'b5'),     // accepted: leaves in feed
    plainFundingInput('c5', RELAY_FUND),
  ],
  vout: [{ scriptpubkey: bobSpkHex, value: 546 }],
  status: { confirmed: true, block_height: 900060, block_time: confirmedAt + 3000 },
};
const replayGuardFeed = [
  ...initFeed,
  bobUnspentFeed,
  ...bobRelayedCombine.outputs.map((o, j) => ({ leafIndex: 10 + j, txid: TX_REPLAY_GUARD, height: 900060, leaf: o.leaf, asset: '0x' + TAC, pkEph: o.pkEph, ctNote: o.ctNote })),
];
const bobNotesReplayGuard = scanWithMeta(bob.pw, replayGuardFeed).map((n) => ({ ...n, spent: n.txid === 'b0'.repeat(32) }));
routes.set(`/tx/${TX_REPLAY_GUARD}`, () => txReplayGuard);
const histGuard = (await S.poolHistory(T, bob.pw, bobNotesReplayGuard, { relayFund: RELAY_FUND })).filter((r) => r.txid === TX_REPLAY_GUARD);
assert.equal(histGuard.length, 1, 'rejected spend in same carrier does not create a phantom history row');
assert.equal(histGuard[0].kind, 'combined');
assert.equal(histGuard[0].delta, -20n);
console.log('ok 6 - aggregated carriers, multi-want, malformed spk, cross-asset sale keys, and rejected history spends handled cleanly');

console.log('btc-pool-multi-spend-carrier: all checks passed');
process.exit(0);
