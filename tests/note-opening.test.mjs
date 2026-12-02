// dapp/note-opening.js: the opening of an output a key received or changed follows from the transaction that made it and the
// key alone, with the real derivations tacit.js uses; any other key, a changed commitment or a missing envelope opens nothing.
import { test } from 'node:test';
import assert from 'node:assert';
import { makeNoteOpener } from '../dapp/note-opening.js';
import { secp, hexToBytes, concatBytes, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';

const realFetch = globalThis.fetch, realST = globalThis.setTimeout, realCT = globalThis.clearTimeout;
await import('./_domshim.mjs');
globalThis.setTimeout = realST; globalThis.clearTimeout = realCT;
const tacit = await import('../dapp/tacit.js');
globalThis.fetch = realFetch;
const { deriveAmountKeystreamECDH, deriveAmountKeystreamSelf, decryptAmount, encryptAmount, deriveBlinding, deriveChangeBlinding, pedersenCommit, bytesToPoint, firstInputSenderKey, firstInputNeedsPrevScript } = tacit;

const reverseBytes = (b) => Uint8Array.from(b).reverse();
const u32le = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); return b; };
const SENDER = new Uint8Array(32).fill(0x41), RECIPIENT = new Uint8Array(32).fill(0x42), STRANGER = new Uint8Array(32).fill(0x43);
const pub = (k) => secp.getPublicKey(k, true);
const ASSET = new Uint8Array(32).fill(0xa5);
const INPUT = { txid: 'aa'.repeat(32), vout: 3 };
const anchor = concatBytes(reverseBytes(hexToBytes(INPUT.txid)), u32le(INPUT.vout));
const SENT = 250_000_000n, CHANGE = 7_000_000_123n;

// The transfer: output 0 sent to RECIPIENT, output 1 changed back to SENDER, built the way the sender's wallet builds them.
const out0 = { amount: SENT, blinding: deriveBlinding(SENDER, pub(RECIPIENT), anchor, 0) };
out0.encryptedAmount = encryptAmount(SENT, deriveAmountKeystreamECDH(SENDER, pub(RECIPIENT), anchor, 0));
out0.commitment = pedersenCommit(SENT, out0.blinding).toRawBytes(true);
const out1 = { amount: CHANGE, blinding: deriveChangeBlinding(SENDER, anchor, 1) };
out1.encryptedAmount = encryptAmount(CHANGE, deriveAmountKeystreamSelf(SENDER, anchor, 1));
out1.commitment = pedersenCommit(CHANGE, out1.blinding).toRawBytes(true);

const decoded = { assetId: ASSET, outputs: [out0, out1] };
const open = (over = {}) => makeNoteOpener({
  hexToBytes, concatBytes, reverseBytes, deriveAmountKeystreamECDH, deriveAmountKeystreamSelf, decryptAmount, deriveBlinding, deriveChangeBlinding, pedersenCommit, bytesToPoint,
  decodeEnvelopeScript: () => ({ opcode: 0x23, payload: new Uint8Array(1) }),
  decodePayload: () => decoded,
  firstInputSenderKey,      // what tacit.js hands in
  ...over,
});
const tx = (over = {}) => ({
  vin: [{ txid: 'bb'.repeat(32), vout: 0, witness: ['00'.repeat(64), 'cc'.repeat(40), 'dd'.repeat(33)] },
        { ...INPUT, witness: ['00'.repeat(71), bytesToHex(pub(SENDER))] }],
  ...over,
});

test('the recipient opens the output sent to it, from the transaction and its key alone', () => {
  const r = open()({ tx: tx(), vout: 0, walletPriv: RECIPIENT });
  assert.ok(r, 'opens');
  assert.strictEqual(r.amount, SENT);
  assert.strictEqual(r.blinding, out0.blinding);
  assert.deepStrictEqual(Array.from(r.assetId), Array.from(ASSET));
});

test('the sender opens the change it made to itself', () => {
  const r = open()({ tx: tx(), vout: 1, walletPriv: SENDER });
  assert.ok(r);
  assert.strictEqual(r.amount, CHANGE);
  assert.strictEqual(r.blinding, out1.blinding);
});

test('no other key opens either output, and neither key opens the other\'s', () => {
  const o = open();
  for (const vout of [0, 1]) assert.strictEqual(o({ tx: tx(), vout, walletPriv: STRANGER }), null, `a stranger, output ${vout}`);
  assert.strictEqual(o({ tx: tx(), vout: 1, walletPriv: RECIPIENT }), null, 'the recipient does not open the sender\'s change');
  assert.strictEqual(o({ tx: tx(), vout: 0, walletPriv: SENDER }), null, 'the sender does not open what it sent away');
});

test('an output whose commitment is not the one that was opened is refused', () => {
  const tampered = { ...decoded, outputs: [{ ...out0, commitment: pedersenCommit(SENT + 1n, out0.blinding).toRawBytes(true) }, out1] };
  assert.strictEqual(open({ decodePayload: () => tampered })({ tx: tx(), vout: 0, walletPriv: RECIPIENT }), null);
});

test('a transaction with no envelope, one input, or no such output opens nothing', () => {
  assert.strictEqual(open({ decodeEnvelopeScript: () => null })({ tx: tx(), vout: 0, walletPriv: RECIPIENT }), null, 'no envelope');
  assert.strictEqual(open()({ tx: { vin: [tx().vin[0]] }, vout: 0, walletPriv: RECIPIENT }), null, 'one input');
  assert.strictEqual(open()({ tx: tx({ vin: [{ txid: 'bb'.repeat(32), vout: 0, witness: [] }, tx().vin[1]] }), vout: 0, walletPriv: RECIPIENT }), null, 'no witness on the envelope input');
  assert.strictEqual(open()({ tx: tx(), vout: 5, walletPriv: RECIPIENT }), null, 'an output the transfer does not have');
  assert.strictEqual(open({ decodePayload: () => null })({ tx: tx(), vout: 0, walletPriv: RECIPIENT }), null, 'a payload that does not decode');
  assert.strictEqual(open()({ tx: null, vout: 0, walletPriv: RECIPIENT }), null, 'no transaction');
});

// A note sent from the Taproot address (where the bridge delivers a token) is spent by key path: the witness is a bare signature, and the sender's key is the output spent.
const keyOfParity = (prefix) => { for (let i = 1; i < 255; i++) { const k = new Uint8Array(32).fill(i); if (pub(k)[0] === prefix) return k; } throw new Error('no key'); };
const taprootIn = (k, over = {}) => ({ ...INPUT, witness: ['ee'.repeat(64)], prevout: { scriptpubkey: '5120' + bytesToHex(pub(k).slice(1)) }, ...over });
function sentBy(S) {
  const o0 = { amount: SENT, blinding: deriveBlinding(S, pub(RECIPIENT), anchor, 0) };
  o0.encryptedAmount = encryptAmount(SENT, deriveAmountKeystreamECDH(S, pub(RECIPIENT), anchor, 0));
  o0.commitment = pedersenCommit(SENT, o0.blinding).toRawBytes(true);
  const o1 = { amount: CHANGE, blinding: deriveChangeBlinding(S, anchor, 1) };
  o1.encryptedAmount = encryptAmount(CHANGE, deriveAmountKeystreamSelf(S, anchor, 1));
  o1.commitment = pedersenCommit(CHANGE, o1.blinding).toRawBytes(true);
  return { dec: { assetId: ASSET, outputs: [o0, o1] }, tx: (vin1) => tx({ vin: [tx().vin[0], vin1] }) };
}

for (const [name, prefix] of [['even', 2], ['odd', 3]]) {
  test(`a recipient opens what a key of ${name} parity sent from its Taproot address, and the sender its change`, () => {
    const S = keyOfParity(prefix), t = sentBy(S), o = open({ decodePayload: () => t.dec });
    const r = o({ tx: t.tx(taprootIn(S)), vout: 0, walletPriv: RECIPIENT });
    assert.ok(r, 'the recipient opens it');
    assert.strictEqual(r.amount, SENT);
    assert.strictEqual(o({ tx: t.tx(taprootIn(S)), vout: 1, walletPriv: S })?.amount, CHANGE, 'the sender opens its change');
    assert.strictEqual(o({ tx: t.tx(taprootIn(S)), vout: 0, walletPriv: STRANGER }), null, 'a stranger does not');
  });
}

test('the sender is told only by a key-path spend of a Taproot output, or a P2WPKH witness', () => {
  const S = keyOfParity(3), spk = '5120' + bytesToHex(pub(S).slice(1));
  assert.strictEqual(firstInputSenderKey(taprootIn(S)), '02' + spk.slice(4), 'the output key\'s x, taken as even (the shared secret\'s x is the same)');
  assert.strictEqual(firstInputSenderKey(taprootIn(S, { prevout: null }), spk), '02' + spk.slice(4), 'the spent script handed in for a transaction read without it');
  assert.strictEqual(firstInputSenderKey(taprootIn(S, { prevout: null })), null, 'without it, not told');
  assert.strictEqual(firstInputNeedsPrevScript(taprootIn(S, { prevout: null })), true, 'and the caller is told to read it');
  assert.strictEqual(firstInputNeedsPrevScript(taprootIn(S)), false);
  assert.strictEqual(firstInputSenderKey({ ...INPUT, witness: ['ee'.repeat(64)], prevout: { scriptpubkey: '0014' + 'ab'.repeat(20) } }), null, 'not a Taproot output');
  assert.strictEqual(firstInputSenderKey({ ...INPUT, witness: ['ee'.repeat(64), 'aa'.repeat(40), 'c0'.repeat(33)], prevout: { scriptpubkey: spk } }), null, 'a script-path spend does not name a sender');
  assert.strictEqual(firstInputSenderKey(tx().vin[1]), bytesToHex(pub(SENDER)), 'a P2WPKH spend names it in its witness, as before');
  assert.strictEqual(firstInputSenderKey(null), null);
  assert.strictEqual(firstInputNeedsPrevScript({ witness: ['00'.repeat(71), 'dd'.repeat(33)], prevout: null }), false, 'a P2WPKH spend needs no read');
});

test('without the Taproot rule handed in, it opens what a P2WPKH witness names, as before', () => {
  assert.strictEqual(open({ firstInputSenderKey: undefined })({ tx: tx(), vout: 0, walletPriv: RECIPIENT })?.amount, SENT);
  const S = keyOfParity(3), t = sentBy(S);
  assert.strictEqual(open({ decodePayload: () => t.dec, firstInputSenderKey: undefined })({ tx: t.tx(taprootIn(S)), vout: 0, walletPriv: RECIPIENT }), null);
});

test('it will not be built without the primitives it depends on', () => {
  assert.throws(() => makeNoteOpener({}), /required/);
});
