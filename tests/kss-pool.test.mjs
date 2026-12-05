// The pool leg of the key-share swap (dapp/kss-pool.js, DESIGN-btc-pool-native-peg.md §1.2).
//
// Two things are proved here. First, that this module is the guest: every codec and hash is pinned against
// tests/vectors/btc-pool-vectors.json, which contracts/sp1/confidential/btc-pool-core writes from the Rust
// the btc-pool-prover ELF is built from, and the six committed spends replay through `verifySpend` to the
// same public values the guest commits. Second, that §1.2 closes: a share published by completing the
// Bitcoin pre-signature is the share that spends the joint note, and nothing less does.
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import * as pool from '../dapp/kss-pool.js';
import { shareKeypair, jointKey, jointSecret } from '../dapp/kss.js';
import { swapKey, buildGraph, sighash, adaptorFor, p2tr } from '../dapp/kss-tx.js';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import * as musig from '../dapp/musig2.js';
import { G, SECP_N, bigintToBytes32, verifySchnorr } from '../dapp/bulletproofs.js';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n); } };
const throws = (n, fn, m) => {
  try { fn(); fail++; console.log('  FAIL', n, '(did not throw)'); }
  catch (e) { if (!m || String(e.message).includes(m)) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n, '- wrong error:', e.message); } }
};
const hx = (b) => '0x' + pool.toHex(b);
const fh = pool.fromHex;
const seed = () => new Uint8Array(randomBytes(32));
const V = JSON.parse(readFileSync(new URL('./vectors/btc-pool-vectors.json', import.meta.url), 'utf8'));

console.log('\nthe domains and the leaf/nullifier formulas are the guest’s');
{
  ok('note domain', new TextDecoder().decode(pool.NOTE_DOMAIN) === V.domains.note);
  ok('nullifier domain', new TextDecoder().decode(pool.NF_DOMAIN) === V.domains.nullifier);
  ok('spend domain', new TextDecoder().decode(pool.SPEND_DOMAIN) === V.domains.spend);
  let n = 0;
  for (const c of V.leaf_and_nullifier) {
    const { cx, cy } = pool.commitXY(BigInt(c.value ?? 0), fh(c.blinding));
    if (hx(cx) !== c.cx || hx(cy) !== c.cy) { fail++; console.log('  FAIL commitment', c.leaf); continue; }
    const leaf = pool.noteLeaf({ asset: fh(c.asset), cx, cy, spendKey: fh(c.spend_key), nkPub: fh(c.nk_pub) });
    if (hx(leaf) !== c.leaf) { fail++; console.log('  FAIL leaf', c.leaf); continue; }
    const nf = pool.nullifier({ leaf, nkNote: fh(c.nk_note), leafIndex: c.leaf_index });
    if (hx(nf) !== c.nullifier) { fail++; console.log('  FAIL nullifier', c.leaf); continue; }
    n++;
  }
  ok(`every committed commitment, leaf and nullifier (${n}/${V.leaf_and_nullifier.length})`, n === V.leaf_and_nullifier.length);
  ok('and the nullifier key really opens its nk_pub',
    V.leaf_and_nullifier.every((c) => hx(G.multiply(BigInt(c.nk_note)).toRawBytes(true)) === c.nk_pub));
  ok('every committed spend message', V.spend_msg.every((c) => hx(pool.spendMsg(fh(c.body))) === c.spend_msg));
}

console.log('\nthe body codec is byte-for-byte the guest’s');
for (const s of V.spends) {
  const f = s.fields;
  const body = fh(f.body);
  const d = pool.decodeBody(body);
  const same = hx(pool.encodeBody({
    asset: d.asset, hAnchor: d.hAnchor, bind: d.bind, nullifiers: d.nullifiers, outputs: d.outputs,
    exit: d.exit, want: d.want,
  })) === f.body;
  ok(`${s.name}: decode then encode is the same bytes`, same);
  ok(`${s.name}: every field parses to what the guest read`,
    hx(d.asset) === f.asset && d.hAnchor === f.h_anchor && hx(d.bind) === f.bind
    && d.nullifiers.length === f.nullifiers.length && d.nullifiers.every((n, i) => hx(n) === f.nullifiers[i])
    && d.outputs.length === f.outputs.length
    && d.outputs.every((o, i) => hx(o.cx) === f.outputs[i].cx && hx(o.cy) === f.outputs[i].cy
      && hx(o.spendKey) === f.outputs[i].spend_key && hx(o.nkPub) === f.outputs[i].nk_pub
      && hx(o.pkEph) === f.outputs[i].pk_eph && hx(o.ctNote) === f.outputs[i].ct_note)
    && (!!d.exit === !!f.has_exit) && (!!d.want === !!f.has_want)
    && (!d.exit || (d.exit.exitVout === f.exit.exit_vout && hx(d.exit.cx) === f.exit.cx && hx(d.exit.destSpkHash) === f.exit.dest_spk_hash))
    && (!d.want || (d.want.vout === f.want.vout && d.want.value === BigInt(f.want.value) && hx(d.want.spkHash) === f.want.spk_hash)));
  ok(`${s.name}: the leaf of every output`,
    d.outputs.every((o, i) => hx(pool.noteLeaf({ asset: d.asset, ...o })) === f.outputs[i].leaf));
  ok(`${s.name}: body hash and spend message`, hx(keccak_256(body)) === f.body_hash && hx(pool.spendMsg(body)) === f.spend_msg);
}

console.log('\nthe relation: the guest’s own witnesses replay to the guest’s public values');
for (const s of V.spends) {
  const w = s.witness;
  const witness = {
    body: fh(w.body), root: fh(w.root),
    inputs: w.inputs.map((i) => ({
      cx: fh(i.cx), cy: fh(i.cy), value: BigInt(i.value), blinding: fh(i.blinding), spendKey: fh(i.spend_key),
      nkPub: fh(i.nk_pub), nkNote: fh(i.nk_note), leafIndex: i.leaf_index, path: i.path.map(fh), sig: fh(i.sig),
    })),
    outputs: w.outputs.map((o) => ({ value: BigInt(o.value), blinding: fh(o.blinding) })),
  };
  let st = null, err = null;
  try { st = pool.verifySpend(witness); } catch (e) { err = e; }
  ok(`${s.name}: accepted`, !!st && !err);
  ok(`${s.name}: the public values the guest commits`, !!st && hx(st.publicValues) === s.public_values);
  if (s.notes_spent) {
    ok(`${s.name}: the spent notes' nullifiers are the body's`,
      s.notes_spent.every((n, i) => hx(pool.nullifier({ leaf: fh(n.leaf), nkNote: fh(w.inputs[i].nk_note), leafIndex: n.leaf_index })) === n.nullifier));
  }
  // one byte of the signature, and the guest refuses it
  const bad = { ...witness, inputs: witness.inputs.map((i, k) => (k === 0 ? { ...i, sig: Uint8Array.from(i.sig).map((b, j) => (j === 63 ? b ^ 1 : b)) } : i)) };
  throws(`${s.name}: a tampered signature`, () => pool.verifySpend(bad), 'spend signature');
  const wrongRoot = { ...witness, root: new Uint8Array(32).fill(9) };
  throws(`${s.name}: a root the leaf is not under`, () => pool.verifySpend(wrongRoot), 'input membership');
  const inflated = { ...witness, outputs: witness.outputs.map((o, k) => (k === 0 ? { ...o, value: o.value + 1n } : o)) };
  throws(`${s.name}: an output that does not open`, () => pool.verifySpend(inflated), 'output opening');
}

console.log('\nwhat the codec refuses');
{
  const body = fh(V.spends[0].fields.body);
  throws('a body that is not a T_BTC_SPEND', () => pool.decodeBody(Uint8Array.from(body).fill(0x6e, 0, 1)), 'body opcode');
  throws('trailing bytes', () => pool.decodeBody(new Uint8Array([...body, 0])), 'trailing bytes');
  throws('a truncated body', () => pool.decodeBody(body.subarray(0, body.length - 1)), 'truncated');
  throws('no inputs', () => pool.encodeBody({ asset: new Uint8Array(32), hAnchor: 1, nullifiers: [], outputs: [] }), 'n_in out of range');
  throws('three inputs', () => pool.encodeBody({ asset: new Uint8Array(32), hAnchor: 1, nullifiers: [0, 1, 2].map(() => new Uint8Array(32)), outputs: [] }), 'n_in out of range');
  const f = V.spends[0].fields, d = pool.decodeBody(body);
  throws('four outputs', () => pool.encodeBody({ ...d, outputs: [d.outputs[0], d.outputs[0], d.outputs[0], d.outputs[0]] }), 'n_out out of range');
  throws('no outputs and no exit', () => pool.encodeBody({ ...d, outputs: [], exit: null }), 'no outputs');
  throws('a commitment off the curve', () => pool.pointXY(new Uint8Array(32).fill(3), new Uint8Array(32).fill(4)), 'not a curve point');
  const xFive = new Uint8Array(32); xFive[31] = 5;            // x = 5 is not the x of any curve point
  throws('an x-only key that is not on the curve', () => pool.noteLeaf({ ...d.outputs[0], asset: d.asset, spendKey: xFive }), 'not an x-only key');
  throws('an x-only key at or above the field order', () => pool.noteLeaf({ ...d.outputs[0], asset: d.asset, spendKey: new Uint8Array(32).fill(0xff) }), 'not an x-only key');
  throws('an nk_pub that is not compressed', () => pool.noteLeaf({ ...d.outputs[0], asset: d.asset, nkPub: new Uint8Array(33).fill(4) }), 'not a compressed point');
  // has_exit is a flag, not a count
  const i = body.length - 1 - pool.WANT_LEN * (f.has_want ? 1 : 0) - 1 - (f.has_exit ? pool.EXIT_LEN : 0);
  const two = Uint8Array.from(body); two[i] = 2;
  throws('has_exit of 2', () => pool.decodeBody(two), 'bad has_exit');
}

// ── §1.2 end to end ──────────────────────────────────────────────────────────────────────────────────

const ASSET = keccak_256(new TextEncoder().encode('txBTC'));
const H_ANCHOR = 924_000;
const ephPub = () => shareKeypair(seed()).pub;
const ctNote = () => new Uint8Array(randomBytes(pool.CT_NOTE_LEN));

// a note of N's own, in a tree with other people's leaves around it
function ownNote({ value, filler = 7 }) {
  const sk = shareKeypair(seed()), nk = pool.nkPubOf(seed());
  const blinding = seed();
  const { cx, cy } = pool.commitXY(value, blinding);
  const leaf = pool.noteLeaf({ asset: ASSET, cx, cy, spendKey: sk.xonly, nkPub: nk.nkPub });
  const leaves = [...Array(filler)].map(() => keccak_256(seed()));
  const leafIndex = 3;
  leaves.splice(leafIndex, 0, leaf);
  const t = pool.tree(leaves);
  return {
    sk, nk, blinding, cx, cy, leaf, leafIndex, value: BigInt(value), leaves,
    root: t.root, path: t.path(leafIndex),
    nf: pool.nullifier({ leaf, nkNote: nk.nkNote, leafIndex }),
  };
}

console.log('\nstep 4: N funds the joint note');
const swap = (() => {
  const N = shareKeypair(seed()), B = shareKeypair(seed());
  const nk = pool.nkPubOf(seed());                       // chosen by N, shared with B (§1.2 step 1)
  const v = 250_000n, note = ownNote({ value: 400_000n });
  const jointBlinding = seed(), changeBlinding = seed();
  const joint = pool.jointNote({ XN: N.pub, XB: B.pub, nkPub: nk.nkPub, asset: ASSET, v, blinding: jointBlinding, pkEph: ephPub(), ctNote: ctNote() });
  const changeKey = shareKeypair(seed()), changeNk = pool.nkPubOf(seed());
  const changeV = note.value - v;
  const ch = pool.commitXY(changeV, changeBlinding);
  const change = pool.output({ cx: ch.cx, cy: ch.cy, spendKey: changeKey.xonly, nkPub: changeNk.nkPub, pkEph: ephPub(), ctNote: ctNote() });
  const body = pool.encodeBody({ asset: ASSET, hAnchor: H_ANCHOR, nullifiers: [note.nf], outputs: [joint.output, change] });
  const witness = {
    body, root: note.root,
    inputs: [{
      cx: note.cx, cy: note.cy, value: note.value, blinding: note.blinding, spendKey: note.sk.xonly,
      nkPub: note.nk.nkPub, nkNote: note.nk.nkNote, leafIndex: note.leafIndex, path: note.path,
      sig: pool.signSpend(body, note.sk.x),
    }],
    outputs: [{ value: v, blinding: jointBlinding }, { value: changeV, blinding: changeBlinding }],
  };
  return { N, B, nk, v, note, joint, jointBlinding, body, witness, change, changeV, changeBlinding };
})();
{
  const { witness, joint, N, B, v } = swap;
  let st = null;
  try { st = pool.verifySpend(witness); } catch (e) { console.log('  FAIL funding spend:', e.message); fail++; }
  ok('the funding spend is one the guest accepts', !!st);
  ok('it is an ordinary T_BTC_SPEND: one input, two notes out, no exit and no want',
    (() => { const d = pool.decodeBody(swap.body); return d.nullifiers.length === 1 && d.outputs.length === 2 && !d.exit && !d.want; })());
  ok('the joint note carries x(X_N + X_B) as its spend key', hx(joint.output.spendKey) === hx(jointKey(N.pub, B.pub).xonly));
  ok('and nothing on the wire says which note is the joint one',
    joint.output.cx.length === 32 && joint.output.ctNote.length === pool.CT_NOTE_LEN && joint.output.pkEph.length === 33
    && pool.decodeBody(swap.body).outputs.every((o) => o.ctNote.length === pool.CT_NOTE_LEN));
  // N cannot spend what it just created
  const tOut = pool.tree([...swap.note.leaves, joint.leaf]);
  const idx = swap.note.leaves.length;
  const solo = pool.encodeBody({ asset: ASSET, hAnchor: H_ANCHOR, nullifiers: [pool.nullifier({ leaf: joint.leaf, nkNote: swap.nk.nkNote, leafIndex: idx })], outputs: [swap.change] });
  throws('N alone cannot sign for the joint note', () => pool.verifySpend({
    body: solo, root: tOut.root,
    inputs: [{ cx: joint.output.cx, cy: joint.output.cy, value: v, blinding: swap.jointBlinding, spendKey: joint.output.spendKey, nkPub: swap.nk.nkPub, nkNote: swap.nk.nkNote, leafIndex: idx, path: tOut.path(idx), sig: pool.signSpend(solo, N.x) }],
    outputs: [{ value: v, blinding: swap.jointBlinding }],
  }), 'spend signature');
  swap.tOut = tOut; swap.idx = idx;
}

console.log('\nstep 5: B accepts the note only on its own replay');
{
  const { N, B, nk, v, joint, jointBlinding, tOut, idx } = swap;
  const args = { XN: N.pub, XB: B.pub, nkNote: nk.nkNote, asset: ASSET, v, blinding: jointBlinding, root: tOut.root, leafIndex: idx, path: tOut.path(idx), output: joint.output };
  const held = pool.checkJointNote(args);
  ok('B accepts the honest note and gets the handle it will sweep', hx(held.leaf) === hx(joint.leaf) && hx(held.spendKey) === hx(joint.output.spendKey));
  ok('the handle carries B’s own root, not one N supplied', hx(held.root) === hx(tOut.root));
  throws('a note paid to a different key', () => pool.checkJointNote({ ...args, output: { ...joint.output, spendKey: shareKeypair(seed()).xonly } }), 'agreed spend key');
  throws('a note with another nullifier key', () => pool.checkJointNote({ ...args, output: { ...joint.output, nkPub: pool.nkPubOf(seed()).nkPub } }), 'agreed nullifier key');
  throws('a note for less than the agreed amount', () => pool.checkJointNote({ ...args, v: v - 1n }), 'agreed amount');
  throws('an opening that is not the one N sent', () => pool.checkJointNote({ ...args, blinding: seed() }), 'agreed amount');
  throws('a leaf that is not in the tree B replayed', () => pool.checkJointNote({ ...args, root: new Uint8Array(32).fill(1) }), 'not in the tree');
  throws('a note at the wrong index', () => pool.checkJointNote({ ...args, leafIndex: idx + 1 }), 'not in the tree');
  throws('a note whose nullifier B has already seen', () => pool.checkJointNote({ ...args, spentNullifiers: [held.nf] }), 'already spent');
  swap.held = held;
}

console.log('\nsteps 6 and 7: the Bitcoin signature publishes the share, and the share spends the note');
{
  const { N, B, v, held } = swap;
  const { prims } = makeBtcWallet({ priv: seed(), hrp: 'bc', fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('no network'); }, fetchFeeRate: async () => 1 });
  const kN = shareKeypair(seed()), kB = shareKeypair(seed());
  const sk = swapKey({ KN: kN.pub, KB: kB.pub });
  const graph = buildGraph({
    prims, swap: sk, price: 300_000, t1: 144, t2: 288,
    lockInputs: [{ txid: pool.toHex(randomBytes(32)), vout: 0 }],
    fees: { redeem: 500, cancel: 500, refund: 500, punish: 500 },
    payN: p2tr(shareKeypair(seed()).xonly), payB: p2tr(shareKeypair(seed()).xonly),
  });

  // B pre-signs `redeem` under X_N; N completes it and takes the BTC
  const msg = sighash({ prims, graph, which: 'redeem' });
  const T = adaptorFor({ which: 'redeem', XN: N.pub, XB: B.pub });
  const sN = musig.nonceGen({ sk: bigintToBytes32(kN.x), pk: kN.pub, aggXonly: sk.xonly, msg });
  const sB = musig.nonceGen({ sk: bigintToBytes32(kB.x), pk: kB.pub, aggXonly: sk.xonly, msg });
  const sess = musig.session({ keys: sk.keys, pubnonces: [sN.pubnonce, sB.pubnonce], msg, T });
  const pre = musig.partialAgg({ psigs: [
    musig.partialSign({ secnonce: sN.secnonce, sk: bigintToBytes32(kN.x), sess }),
    musig.partialSign({ secnonce: sB.secnonce, sk: bigintToBytes32(kB.x), sess }),
  ], sess });
  ok('B can check the pre-signature before funding anything', musig.preVerify({ sPre: pre, sess }));
  const sig = musig.adapt({ sPre: pre, t: N.x, sess });
  ok('completed, Bitcoin accepts it for the tweaked output key', verifySchnorr(sig, msg, sk.xonly));
  const xN = musig.extract({ sig, sPre: pre, sess });
  ok('and broadcasting it publishes N’s pool share', xN === N.x);

  // B sweeps the joint note into a note of its own with the two shares
  const outKey = shareKeypair(seed()), outNk = pool.nkPubOf(seed());
  const outBlind = seed();
  const oc = pool.commitXY(v, outBlind);
  const mine = pool.output({ cx: oc.cx, cy: oc.cy, spendKey: outKey.xonly, nkPub: outNk.nkPub, pkEph: ephPub(), ctNote: ctNote() });
  const swept = pool.sweepJointNote({
    note: held, xN, xB: B.x, XN: N.pub, XB: B.pub, asset: ASSET, hAnchor: H_ANCHOR,
    outputs: [mine], openings: [{ value: v, blinding: outBlind }],
  });
  let st = null;
  try { st = pool.verifySpend(swept.witness); } catch (e) { console.log('  FAIL sweep:', e.message); fail++; }
  ok('the sweep is a spend the guest accepts', !!st);
  ok('it nullifies exactly the joint note', hx(pool.decodeBody(swept.body).nullifiers[0]) === hx(held.nf));
  ok('the sweep’s public values name B’s own root and body', !!st && hx(st.publicValues) === hx(pool.publicValues({ root: held.root, bodyHash: swept.bodyHash })));
  ok('the key it signed with is the joint spend key', hx(bigintToBytes32(swept.secret.d)).length === 66 && hx(swept.secret.xonly) === hx(held.spendKey));

  throws('a sweep with only N’s share', () => pool.sweepJointNote({
    note: held, xN, xB: xN, XN: N.pub, XB: G.multiply(xN).toRawBytes(true), asset: ASSET, hAnchor: H_ANCHOR,
    outputs: [mine], openings: [{ value: v, blinding: outBlind }],
  }), 'the same key');
  throws('a sweep with a share that is not the counterparty’s', () => pool.sweepJointNote({
    note: held, xN, xB: shareKeypair(seed()).x, XN: N.pub, XB: B.pub, asset: ASSET, hAnchor: H_ANCHOR,
    outputs: [mine], openings: [{ value: v, blinding: outBlind }],
  }), 'does not open');
  throws('a sweep that mints value', () => pool.verifySpend({
    ...pool.sweepJointNote({
      note: held, xN, xB: B.x, XN: N.pub, XB: B.pub, asset: ASSET, hAnchor: H_ANCHOR,
      outputs: [mine], openings: [{ value: v + 1n, blinding: outBlind }],
    }).witness,
  }), 'output opening');

  // the other branch: B refunds, publishing x_B, and N takes its own note back
  const rmsg = sighash({ prims, graph, which: 'refund' });
  const rN = musig.nonceGen({ sk: bigintToBytes32(kN.x), pk: kN.pub, aggXonly: sk.xonly, msg: rmsg });
  const rB = musig.nonceGen({ sk: bigintToBytes32(kB.x), pk: kB.pub, aggXonly: sk.xonly, msg: rmsg });
  const rsess = musig.session({ keys: sk.keys, pubnonces: [rN.pubnonce, rB.pubnonce], msg: rmsg, T: adaptorFor({ which: 'refund', XN: N.pub, XB: B.pub }) });
  const rpre = musig.partialAgg({ psigs: [
    musig.partialSign({ secnonce: rN.secnonce, sk: bigintToBytes32(kN.x), sess: rsess }),
    musig.partialSign({ secnonce: rB.secnonce, sk: bigintToBytes32(kB.x), sess: rsess }),
  ], sess: rsess });
  const rsig = musig.adapt({ sPre: rpre, t: B.x, sess: rsess });
  const xB = musig.extract({ sig: rsig, sPre: rpre, sess: rsess });
  ok('a refund publishes B’s share instead', xB === B.x && verifySchnorr(rsig, rmsg, sk.xonly));
  const back = pool.sweepJointNote({
    note: held, xN: N.x, xB, XN: N.pub, XB: B.pub, asset: ASSET, hAnchor: H_ANCHOR,
    outputs: [mine], openings: [{ value: v, blinding: outBlind }],
  });
  let st2 = null;
  try { st2 = pool.verifySpend(back.witness); } catch (e) { console.log('  FAIL recovery:', e.message); fail++; }
  ok('with it N spends the joint note back, so a failed trade loses nothing', !!st2);
  ok('either branch signs with the same joint key, only one share is ever published', hx(back.secret.xonly) === hx(swept.secret.xonly));
}

console.log('\nthe parity rule holds through the pool leg');
{
  // The note's spend_key is x-only, so a joint sum with odd y must be negated once. Run the harder parity
  // through the whole relation rather than trusting that it signs.
  let odd = null;
  for (let i = 0; i < 200 && !odd; i++) {
    const N = shareKeypair(seed()), B = shareKeypair(seed());
    if (jointKey(N.pub, B.pub).odd) odd = { N, B };
  }
  const { N, B } = odd;
  const nk = pool.nkPubOf(seed()), v = 1234n, blinding = seed();
  const joint = pool.jointNote({ XN: N.pub, XB: B.pub, nkPub: nk.nkPub, asset: ASSET, v, blinding, pkEph: ephPub(), ctNote: ctNote() });
  const t = pool.tree([joint.leaf]);
  const held = pool.checkJointNote({ XN: N.pub, XB: B.pub, nkNote: nk.nkNote, asset: ASSET, v, blinding, root: t.root, leafIndex: 0, path: t.path(0), output: joint.output });
  const k = shareKeypair(seed()), onk = pool.nkPubOf(seed()), ob = seed();
  const c = pool.commitXY(v, ob);
  const swept = pool.sweepJointNote({
    note: held, xN: N.x, xB: B.x, XN: N.pub, XB: B.pub, asset: ASSET, hAnchor: H_ANCHOR,
    outputs: [pool.output({ cx: c.cx, cy: c.cy, spendKey: k.xonly, nkPub: onk.nkPub, pkEph: ephPub(), ctNote: ctNote() })],
    openings: [{ value: v, blinding: ob }],
  });
  ok('the sum had odd y', jointKey(N.pub, B.pub).odd && swept.secret.odd);
  ok('the negated sum is the key the relation checks', swept.secret.d === (SECP_N - swept.secret.sum) % SECP_N);
  let st = null;
  try { st = pool.verifySpend(swept.witness); } catch (e) { console.log('  FAIL odd-parity sweep:', e.message); fail++; }
  ok('and the spend verifies', !!st);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
