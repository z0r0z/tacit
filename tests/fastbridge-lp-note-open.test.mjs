// Opening a note the provider holds (fastbridge-lp/lib/note-open.mjs), with the dapp's own crypto: a transfer to the key, and a purchase of an ask on the
// order book, built here the way tacit.js _takePreauthSale builds the buyer's output (deriveBlinding and deriveAmountKeystreamECDH from the buyer's key,
// the seller's key and the listed note's outpoint, output 0). The inventory and bridge-home tools could not open the second before.
//   node tests/fastbridge-lp-note-open.test.mjs        (Node 22)

const store = new Map();
const el = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : el()), apply: () => el(), set: () => true });
globalThis.window = globalThis;
globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => el(), addEventListener() {}, body: el(), head: el(), documentElement: el(), cookie: '' };
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear(), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
globalThis.location = { href: 'http://localhost/', origin: 'http://localhost', hash: '', search: '', pathname: '/', protocol: 'http:', host: 'localhost', hostname: 'localhost' };
try { Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', onLine: true, language: 'en' }, configurable: true }); } catch {}
globalThis.addEventListener = () => {};
globalThis.prompt = () => null; globalThis.alert = () => {}; globalThis.confirm = () => false;
globalThis.__TACIT_NO_INIT__ = true;
store.set('tacit-network-v1', 'mainnet');

const assert = (await import('node:assert/strict')).default;
const secp = await import('@noble/secp256k1');
const { hexToBytes, bytesToHex } = await import('@noble/hashes/utils');
const T = await import('../dapp/tacit.js');
const { openHeldNote } = await import('../fastbridge-lp/lib/note-open.mjs');

let fails = 0;
const ok = (c, m, d = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c || !d ? '' : ` — ${d}`)); if (!c) fails++; };

const key = (b) => { const priv = hexToBytes(b.repeat(32)); return { priv, pub: secp.getPublicKey(priv, true) }; };
const SELLER = key('1a'), BUYER = key('2b'), STRANGER = key('3c');
const ASSET = hexToBytes('f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b');
const LISTED = { txid: '7e'.repeat(32), vout: 3 };                                 // the note the seller listed
const anchorOf = (o) => { const a = new Uint8Array(36); a.set(hexToBytes(o.txid).reverse(), 0); new DataView(a.buffer).setUint32(32, o.vout, true); return a; };

// One output to `to` from `from`, keyed on the outpoint `from` spends as input 1, in an envelope of the given kind, as a transaction an explorer returns.
function transfer({ kind, from, to, spent, amount }) {
  const anchor = anchorOf(spent);
  const r = T.deriveBlinding(to.priv, from.pub, anchor, 0);
  const commitment = T.pointToBytes(T.pedersenCommit(amount, r));
  const encryptedAmount = T.encryptAmount(amount, T.deriveAmountKeystreamECDH(to.priv, from.pub, anchor, 0));
  const parts = { assetId: ASSET, kernelSig: new Uint8Array(64), outputs: [{ commitment, encryptedAmount }], rangeproof: new Uint8Array(0) };
  const payload = kind === 'axfer' ? T.encodeAxferPayload({ ...parts, assetInputCount: 1 }) : kind === 'axfer_bpp' ? T.encodeAxferBppPayload({ ...parts, assetInputCount: 1 }) : kind === 'cxfer_bpp' ? T.encodeCXferBppPayload(parts) : T.encodeCXferPayload(parts);
  const script = T.encodeEnvelopeScript(from.pub.slice(1), payload);
  return {
    r,
    tx: {
      txid: 'ee'.repeat(32), status: { confirmed: true },
      vin: [
        { txid: 'c0'.repeat(32), vout: 0, witness: ['11'.repeat(64), bytesToHex(script), 'c1' + '50'.repeat(32)] },          // the commit, spent by its script
        { txid: spent.txid, vout: spent.vout, witness: ['30'.repeat(71), bytesToHex(from.pub)] },                            // the note, spent by its owner's key
      ],
      vout: [{ value: 546, scriptpubkey: '0014' + '00'.repeat(20) }, { value: 100_000, scriptpubkey: '0014' + '01'.repeat(20) }],
    },
  };
}

const AMOUNT = 123_456_789_012n;
for (const kind of ['axfer', 'axfer_bpp', 'cxfer', 'cxfer_bpp']) {
  const { tx, r } = transfer({ kind, from: SELLER, to: BUYER, spent: LISTED, amount: AMOUNT });
  const got = openHeldNote(T, { priv: BUYER.priv, pub: BUYER.pub, tx, vout: 0 });
  ok(!got.why && got.amount === AMOUNT && got.blinding === r, `${kind}: the buyer's key opens its output to the amount and the blinding the take made`, JSON.stringify(got, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
  ok(got.kind === (kind.startsWith('axfer') ? 'axfer' : 'cxfer'), `${kind}: said to be ${kind.startsWith('axfer') ? 'a purchase' : 'a transfer'}`);
  const other = openHeldNote(T, { priv: STRANGER.priv, pub: STRANGER.pub, tx, vout: 0 });
  ok(!!other.why && other.amount === undefined, `${kind}: another key cannot open it`, JSON.stringify(other));
  ok(/no such output/.test(openHeldNote(T, { priv: BUYER.priv, pub: BUYER.pub, tx, vout: 1 }).why || ''), `${kind}: an output the envelope does not carry is not a note`);
}

// The derivation is the take's own: read it from tacit.js, so a change there that this test does not follow fails here
{
  const src = (await import('node:fs')).readFileSync(new URL('../dapp/tacit.js', import.meta.url), 'utf8');
  const take = src.slice(src.indexOf('async function _takePreauthSale('), src.indexOf('async function takePreauthSaleBatch('));
  ok(/deriveBlinding\(wallet\.priv, sellerPub, anchorBytes, 0\)/.test(take), 'the take derives the buyer\'s blinding from (buyer, seller, the listed outpoint, 0)');
  ok(/deriveAmountKeystreamECDH\(wallet\.priv, sellerPub, anchorBytes, 0\)/.test(take), 'and the amount\'s keystream the same way');
  ok(/txid: sale\.asset_outpoint\.txid, vout: sale\.asset_outpoint\.vout,/.test(take) && /\{ value: DUST, script: p2wpkhScript\(wallet\.pub\) \}/.test(take), 'the listed note is the reveal\'s input 1, and output 0 is the buyer\'s');
  const batch = src.slice(src.indexOf('async function _takePreauthSaleBatch('));
  ok(/const anchor = expanded\[0\];/.test(batch) && /deriveBlinding\(wallet\.priv, anchor\.sellerPub, anchorBytes, 0\)/.test(batch) && /revealTx\.inputs\[1 \+ i\]\.witness = \[sellerSigBytes, expanded\[i\]\.sellerPub\]/.test(batch), 'a batch take derives from its first lot, which is input 1 with its seller\'s key in the witness: opened the same way');
}

// What the old opener of the inventory and bridge-home tools did with a purchase: it stopped at the envelope
{
  const { tx } = transfer({ kind: 'axfer', from: SELLER, to: BUYER, spent: LISTED, amount: AMOUNT });
  const env = T.txOutputEnvelope(tx);
  ok(env.opcode === 0x26 && !(env.opcode === 0x22 || env.opcode === 0x23), 'a purchase is opcode 0x26, which the CXFER-only opener left as "envelope opcode 0x26"');
  const bad = { ...tx, vin: [tx.vin[0]] };
  ok(/second input/.test(openHeldNote(T, { priv: BUYER.priv, pub: BUYER.pub, tx: bad, vout: 0 }).why || ''), 'a transaction with no input 1 is not opened');
  ok(/envelope opcode/.test(openHeldNote(T, { priv: BUYER.priv, pub: BUYER.pub, tx: { vin: [{ witness: [] }, {}], vout: [] }, vout: 0 }).why || ''), 'nor one with no envelope');
}

// Real purchases from mainnet (tests/fixtures/fastbridge-axfer-takes-2026-12-10.json): the CXFER-only opener stopped at their envelope; this one decodes
// them, reads the seller's key and its listing signature (0x83) from input 1, and reaches the key check. A key that did not buy them does not open them.
{
  const { readFileSync } = await import('node:fs');
  const fx = JSON.parse(readFileSync(new URL('./fixtures/fastbridge-axfer-takes-2026-12-10.json', import.meta.url), 'utf8'));
  ok(fx.txs.length === 3, 'three real takes in the fixture');
  for (const tx of fx.txs) {
    const id = tx.txid.slice(0, 12);
    const env = T.txOutputEnvelope(tx);
    const dec = env && env.opcode === 0x26 ? T.decodeAxferPayload(env.payload) : null;
    ok(!!dec && dec.assetInputCount === 1 && dec.outputs.length === 1, `${id}: a T_AXFER of one listed note to one output`);
    ok(!(env.opcode === 0x22 || env.opcode === 0x23), `${id}: an envelope the CXFER-only opener did not decode`);
    const w = tx.vin[1].witness;
    ok(w.length === 2 && /83$/.test(w[0]) && T.firstInputSenderKey(tx.vin[1]) === w[1], `${id}: input 1 is the listed note, spent by its seller's SIGHASH_SINGLE|ANYONECANPAY signature, whose key is read`);
    const got = openHeldNote(T, { priv: STRANGER.priv, pub: STRANGER.pub, tx, vout: 0 });
    ok(got.why === 'this key cannot open the note', `${id}: decoded through to the key check (a key that did not buy it cannot open it)`, got.why);
  }
}

console.log(fails ? `\n${fails} note-open check(s) FAILED` : '\nnote-open: all checks passed');
process.exit(fails ? 1 : 0);
