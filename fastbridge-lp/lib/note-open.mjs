// Opening a note the provider's key holds, from its transaction alone: what tools/fastbridge-lp-inventory.mjs, tools/fastbridge-lp-bridge-home.mjs and
// tools/fastbridge-lp-stuck-sell.mjs share.
//
// A transfer to the key (T_CXFER 0x23, T_CXFER_BPP 0x22) and a purchase from the order book (a take of a preauth sale, T_AXFER 0x26 or T_AXFER_BPP 0x3c) are
// opened the same way: the sender's key is the one named by input 1's witness, the anchor is input 1's outpoint, and openTransferOutput derives the amount's
// keystream and the blinding from the key, the sender and the anchor (tacit.js _takePreauthSale derives the buyer's output with deriveBlinding(priv,
// sellerPub, anchor, 0), the same derivation). Before this, a note the provider bought on the book was not opened at all ("envelope opcode 0x26").
//
//   openHeldNote(T, { priv, pub, tx, vout }) -> { amount, blinding, kind } | { why }

const hexB = (h) => Uint8Array.from(String(h).match(/../g).map((x) => parseInt(x, 16)));

export function decodeHeld(T, env) {
  if (!env) return null;
  if (env.opcode === 0x22) return T.decodeCXferBppPayload(env.payload);
  if (env.opcode === 0x23) return T.decodeCXferPayload(env.payload);
  if (env.opcode === 0x26) return T.decodeAxferPayload(env.payload);
  if (env.opcode === 0x3c) return T.decodeAxferBppPayload(env.payload);
  return null;
}

export function openHeldNote(T, { priv, pub, tx, vout }) {
  let env;
  try { env = T.txOutputEnvelope(tx); } catch (e) { return { why: 'error ' + String((e && e.message) || e).slice(0, 40) }; }
  const dec = decodeHeld(T, env);
  if (!dec) return { why: 'envelope opcode 0x' + (env ? env.opcode.toString(16) : '??') };
  if (!Array.isArray(tx.vin) || tx.vin.length < 2) return { why: 'no second input' };
  const out = dec.outputs[vout];
  if (!out) return { why: 'no such output' };
  const f = tx.vin[1], le = new Uint8Array(4); new DataView(le.buffer).setUint32(0, f.vout >>> 0, true);
  const anchorBytes = new Uint8Array(36); anchorBytes.set(hexB(f.txid).reverse(), 0); anchorBytes.set(le, 32);
  let o = null;
  try { o = T.openTransferOutput({ priv, pub, senderPubHex: T.firstInputSenderKey(f), anchorBytes, vout, ct: out.encryptedAmount, commitment: out.commitment }); }
  catch (e) { return { why: 'error ' + String((e && e.message) || e).slice(0, 40) }; }
  if (!o) return { why: 'this key cannot open the note' };
  return { amount: BigInt(o.amount), blinding: BigInt(o.blinding), kind: env.opcode === 0x26 || env.opcode === 0x3c ? 'axfer' : 'cxfer' };
}
