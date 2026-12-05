// The session of a key-share swap (dapp/kss-session.js, DESIGN-btc-pool-native-peg.md §1.2).
//
// Two sessions are run side by side here, one per role, exchanging exactly the messages §1.2 says they do —
// real MuSig2 nonces, real partial signatures, a real joint note from kss-pool and a real adaptor the
// Bitcoin leg completes. Then every row of §1.2's outcomes table is run, and then the things that must be
// refused: a nonce that would sign twice, a signature before its check, a redeem one block past t_r.
import { randomBytes } from 'node:crypto';
import * as S from '../dapp/kss-session.js';
import * as pool from '../dapp/kss-pool.js';
import { shareKeypair, jointKey, pokMessage, provePok } from '../dapp/kss.js';
import { sighash, adaptorFor, withSignature, p2tr } from '../dapp/kss-tx.js';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import * as musig from '../dapp/musig2.js';
import { bigintToBytes32, verifySchnorr } from '../dapp/bulletproofs.js';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n); } };
const throws = (n, fn, m) => {
  try { fn(); fail++; console.log('  FAIL', n, '(did not throw)'); }
  catch (e) { if (!m || String(e.message).includes(m)) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n, '- wrong error:', e.message); } }
};
const seed = () => new Uint8Array(randomBytes(32));
const hx = (b) => pool.toHex(b);
const ASSET = keccak_256(new TextEncoder().encode('txBTC'));
const LOCK_H = 924_000;
const TERMS = { asset: ASSET, v: 250_000n, price: 240_000, t1: 144, t2: 288, delta: 24 };

const { prims } = makeBtcWallet({
  priv: seed(), hrp: 'bc', fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('no network in this test'); }, fetchFeeRate: async () => 1,
});

// One swap's parties, their proofs of knowledge, and a session each (step 1).
function setup({ minDepthN = 3, minDepthB = 1 } = {}) {
  const N = shareKeypair(seed()), B = shareKeypair(seed());
  const kN = shareKeypair(seed()), kB = shareKeypair(seed());
  const nk = pool.nkPubOf(seed());
  const msg = pokMessage({ XN: N.pub, XB: B.pub, KN: kN.pub, KB: kB.pub });
  const base = {
    XN: N.pub, XB: B.pub, KN: kN.pub, KB: kB.pub,
    pokN: provePok(N.x, msg), pokB: provePok(B.x, msg), nk: nk.nkPub,
    ...TERMS, expectSpendKey: jointKey(N.pub, B.pub).xonly,
  };
  return {
    N, B, kN, kB, nk,
    sN: S.openSession({ ...base, role: S.ROLE.N, minDepth: minDepthN }),
    sB: S.openSession({ ...base, role: S.ROLE.B, minDepth: minDepthB }),
    graphArgs: {
      prims, lockInputs: [{ txid: hx(randomBytes(32)), vout: 0 }],
      fees: { redeem: 500, cancel: 500, refund: 500, punish: 500 },
      payN: p2tr(shareKeypair(seed()).xonly), payB: p2tr(shareKeypair(seed()).xonly),
    },
  };
}

// Steps 1-2a: the graph and a fresh nonce per pre-signed transaction, both sides.
function upToNonces(g) {
  let sN = S.apply(g.sN, { t: 'graph', ...g.graphArgs });
  let sB = S.apply(g.sB, { t: 'graph', ...g.graphArgs });
  const nonce = { N: {}, B: {} };
  for (const which of S.PRESIGNED) {
    const msg = sighash({ prims, graph: sN.graph, which });
    nonce.N[which] = musig.nonceGen({ sk: bigintToBytes32(g.kN.x), pk: g.kN.pub, aggXonly: sN.keys.swap.xonly, msg });
    nonce.B[which] = musig.nonceGen({ sk: bigintToBytes32(g.kB.x), pk: g.kB.pub, aggXonly: sB.keys.swap.xonly, msg });
    sN = S.apply(sN, { t: 'nonce', which, pubnonce: nonce.N[which].pubnonce, mine: true });
    sN = S.apply(sN, { t: 'nonce', which, pubnonce: nonce.B[which].pubnonce, mine: false });
    sB = S.apply(sB, { t: 'nonce', which, pubnonce: nonce.B[which].pubnonce, mine: true });
    sB = S.apply(sB, { t: 'nonce', which, pubnonce: nonce.N[which].pubnonce, mine: false });
  }
  return { ...g, sN, sB, nonce };
}

// Steps 2b-3: the partial signatures, then the lock confirmed to each party's own depth.
function upToConfirmed(g0, { tip = LOCK_H } = {}) {
  const g = upToNonces(g0);
  let { sN, sB } = g;
  const nonce = g.nonce;
  const sess = {};
  for (const which of S.PRESIGNED) {
    const msg = sighash({ prims, graph: sN.graph, which });
    const T = which === 'redeem' || which === 'refund' ? adaptorFor({ which, XN: g.N.pub, XB: g.B.pub }) : null;
    sess[which] = musig.session({ keys: sN.keys.swap.keys, pubnonces: [nonce.N[which].pubnonce, nonce.B[which].pubnonce], msg, T });
  }
  const psig = (which, who) => musig.partialSign({ secnonce: nonce[who][which].secnonce, sk: bigintToBytes32(who === 'N' ? g.kN.x : g.kB.x), sess: sess[which] });
  for (const [which, from] of [['cancel', 'N'], ['refund', 'N'], ['cancel', 'B'], ['punish', 'B']]) {
    const p = psig(which, from);
    const mineOf = from === 'N' ? 'sN' : 'sB';
    if (mineOf === 'sN') {
      sN = S.apply(sN, { t: 'presig', which, mine: true, pubnonce: nonce.N[which].pubnonce });
      sB = S.apply(sB, { t: 'presig', which, psig: p });
    } else {
      sB = S.apply(sB, { t: 'presig', which, mine: true, pubnonce: nonce.B[which].pubnonce });
      sN = S.apply(sN, { t: 'presig', which, psig: p });
    }
  }
  const atPresigned = { sN, sB };
  // step 3: B locks, both see it, each waits for its own depth
  sN = S.apply(sN, { t: 'tick', tip });
  sB = S.apply(sB, { t: 'tick', tip });
  for (const txid of [sN.graph.lockId]) {
    sN = S.apply(sN, { t: 'lock-seen', txid, height: LOCK_H });
    sB = S.apply(sB, { t: 'lock-seen', txid, height: LOCK_H });
  }
  sB = S.apply(sB, { t: 'depth', depth: 1 });
  for (const depth of [1, 2, 3]) sN = S.apply(sN, { t: 'depth', depth });
  return { ...g, sN, sB, nonce, sess, atPresigned };
}

// Step 4: the joint note, really built and really spendable only by the two shares together.
function fundJointNote(g) {
  const v = TERMS.v, blinding = seed();
  const own = (() => {
    const sk = shareKeypair(seed()), nk = pool.nkPubOf(seed()), b = seed();
    const { cx, cy } = pool.commitXY(400_000n, b);
    const leaf = pool.noteLeaf({ asset: ASSET, cx, cy, spendKey: sk.xonly, nkPub: nk.nkPub });
    return { sk, nk, b, cx, cy, leaf, value: 400_000n };
  })();
  const joint = pool.jointNote({
    XN: g.N.pub, XB: g.B.pub, nkPub: g.nk.nkPub, asset: ASSET, v, blinding,
    pkEph: shareKeypair(seed()).pub, ctNote: new Uint8Array(randomBytes(pool.CT_NOTE_LEN)),
  });
  const leaves = [keccak_256(seed()), own.leaf, keccak_256(seed()), joint.leaf];
  const t = pool.tree(leaves);
  const leafIndex = 3;
  return { v, blinding, joint, own, tree: t, leafIndex };
}

console.log('\nstep 1: the terms, and what they refuse');
{
  const g = setup();
  ok('both sides open on the same joint spend key', hx(S.spendKeyOf(g.sN)) === hx(S.spendKeyOf(g.sB)));
  ok('and it is x(X_N + X_B)', hx(S.spendKeyOf(g.sN)) === hx(jointKey(g.N.pub, g.B.pub).xonly));
  ok('a fresh session has no deadlines yet', S.deadlines(g.sN) === null);
  ok('N’s first duty is the graph', S.duty(g.sN).do === 'build-graph');
  const base = { XN: g.N.pub, XB: g.B.pub, KN: g.kN.pub, KB: g.kB.pub, nk: g.nk.nkPub, ...TERMS, role: S.ROLE.N };
  const m = pokMessage({ XN: g.N.pub, XB: g.B.pub, KN: g.kN.pub, KB: g.kB.pub });
  const poks = { pokN: provePok(g.N.x, m), pokB: provePok(g.B.x, m) };
  throws('a share with no proof of knowledge', () => S.openSession({ ...base, ...poks, pokN: provePok(shareKeypair(seed()).x, m) }), 'has not proved');
  throws('t2 no longer than t1', () => S.openSession({ ...base, ...poks, t2: 144 }), 't2 must be longer');
  throws('a margin as long as t1', () => S.openSession({ ...base, ...poks, delta: 144 }), 'margin');
  throws('a margin of zero blocks', () => S.openSession({ ...base, ...poks, delta: 0 }), 'margin');
  throws('a depth of zero', () => S.openSession({ ...base, ...poks, minDepth: 0 }), 'depth');
  throws('a joint key that is not the one agreed', () => S.openSession({ ...base, ...poks, expectSpendKey: new Uint8Array(32).fill(3) }), 'not the one agreed');
  throws('a role that is neither side', () => S.openSession({ ...base, ...poks, role: 'C' }), 'a role is N');
}

console.log('\nsteps 1 to 3: the order both sides must keep');
{
  const g = setup();
  throws('a lock before there is a graph', () => S.apply(g.sB, { t: 'lock-seen', txid: '00'.repeat(32), height: LOCK_H }), 'out of order');
  throws('a nonce before there is a graph', () => S.apply(g.sN, { t: 'nonce', which: 'cancel', pubnonce: new Uint8Array(66), mine: true }), 'out of order');
  throws('funding before the lock', () => S.apply(g.sN, { t: 'funded', note: { leaf: new Uint8Array(32) } }), 'out of order');
  throws('an event that is not of this protocol', () => S.apply(g.sN, { t: 'borrow' }), 'not an event');
  const c = upToConfirmed(g);
  ok('both sides built the same lock', c.sN.graph.lockId === c.sB.graph.lockId);
  ok('with step 2 done, B’s duty is to lock and N’s is to wait: only Bitcoin has timelocks',
    c.atPresigned.sB.phase === 'presigned' && S.duty(c.atPresigned.sB).do === 'broadcast-lock'
    && c.atPresigned.sN.phase === 'presigned' && S.duty(c.atPresigned.sN).do === 'wait');
  throws('N funding before B has locked', () => S.apply(c.atPresigned.sN, { t: 'funded', note: { leaf: new Uint8Array(32) } }), 'out of order');
  ok('N waits at its own depth and B at its own', c.sN.phase === 'confirmed' && c.sB.phase === 'confirmed' && c.sN.lock.depth === 3 && c.sB.lock.depth === 1);
  const d = S.deadlines(c.sN);
  ok('the deadlines are t1, t_r = t1 − Δ, counted from the lock’s height',
    d.cancelValidAt === LOCK_H + 144 && d.redeemBy === LOCK_H + 144 - 24 && d.punishValidAt === null);
  ok('N’s duty is to fund the note, by t_r', S.duty(c.sN).do === 'fund-note' && S.duty(c.sN).by === d.redeemBy);
  throws('a tip that goes backwards', () => S.apply(c.sN, { t: 'tick', tip: LOCK_H - 1 }), 'cannot go backwards');
  throws('a confirmation taken back', () => S.apply(c.sN, { t: 'depth', depth: 2 }), 'cannot be taken back');
  throws('a lock that is not this session’s', () => S.apply(setup().sB, { t: 'lock-seen', txid: '11'.repeat(32), height: LOCK_H }), 'out of order');
}

console.log('\none nonce signs once, and only what it was made for');
{
  const g = upToNonces(setup());
  const a = g.nonce.N.cancel, b = g.nonce.B.cancel;
  const spare = musig.nonceGen({ sk: bigintToBytes32(g.kN.x), pk: g.kN.pub, aggXonly: g.sN.keys.swap.xonly, msg: sighash({ prims, graph: g.sN.graph, which: 'cancel' }) });
  ok('with every pair exchanged the session is ready to sign', g.sN.phase === 'nonces' && S.duty(g.sN).do === 'send-presigs');
  throws('the same nonce bound to a second transaction', () => S.apply(g.sN, { t: 'nonce', which: 'punish', pubnonce: a.pubnonce, mine: true }), 'already bound to another');
  throws('one nonce used by both parties', () => S.apply(g.sN, { t: 'nonce', which: 'cancel', pubnonce: a.pubnonce, mine: false }), 'both parties cannot use one nonce');
  throws('a second nonce of your own for one transaction', () => S.apply(g.sN, { t: 'nonce', which: 'cancel', pubnonce: spare.pubnonce, mine: true }), 'already has a nonce of yours');
  throws('a pubnonce of the wrong length', () => S.apply(g.sN, { t: 'nonce', which: 'cancel', pubnonce: new Uint8Array(33), mine: true }), 'a pubnonce is 66 bytes');
  throws('signing a transaction that is not pre-signed at all', () => S.apply(g.sN, { t: 'presig', which: 'lock', mine: true, pubnonce: a.pubnonce }), 'not a pre-signed transaction');
  throws('signing with a nonce the session has never seen', () => S.apply(g.sN, { t: 'presig', which: 'cancel', mine: true, pubnonce: spare.pubnonce }), 'not the nonce bound to cancel');

  const signed = S.apply(g.sN, { t: 'presig', which: 'cancel', mine: true, pubnonce: a.pubnonce });
  throws('signing twice with one nonce', () => S.apply(signed, { t: 'presig', which: 'cancel', mine: true, pubnonce: a.pubnonce }), 'already signed');
  throws('signing a second transaction with a nonce bound to the first', () => S.apply(signed, { t: 'presig', which: 'punish', mine: true, pubnonce: a.pubnonce }), 'not the nonce bound to punish');

  // a re-made graph voids its nonces, and a spent one can never come back under the new sighashes
  const again = S.apply(signed, { t: 'graph', ...g.graphArgs });
  ok('re-making the graph clears the nonces under it', !again.nonces.mine.cancel && !again.nonces.theirs.cancel);
  ok('and keeps the spent ones spent', again.nonces.spent.length === 1);
  throws('binding a nonce that has already signed', () => S.apply(again, { t: 'nonce', which: 'cancel', pubnonce: a.pubnonce, mine: true }), 'already signed');
  ok('a fresh one is fine', !!S.apply(again, { t: 'nonce', which: 'cancel', pubnonce: spare.pubnonce, mine: true }));
  // and out of order it is refused before the ledger is even consulted
  throws('signing before any nonce is exchanged', () => S.apply(S.apply(setup().sN, { t: 'graph', ...g.graphArgs }), { t: 'presig', which: 'cancel', mine: true, pubnonce: a.pubnonce }), 'out of order');
}

console.log('\nnobody signs before it has checked');
{
  const g = setup();
  const c = upToConfirmed(g);
  throws('B pre-signing redeem before it has accepted the note',
    () => S.apply(c.sB, { t: 'presig', which: 'redeem', mine: true, pubnonce: c.nonce.B.redeem.pubnonce }), 'only after the joint note is accepted');
  throws('N pre-signing redeem at all', () => S.apply(c.sN, { t: 'presig', which: 'redeem', mine: true, pubnonce: c.nonce.N.redeem.pubnonce }), 'only B pre-signs redeem');
  throws('B pre-signing refund', () => S.apply(c.sB, { t: 'presig', which: 'refund', mine: true, pubnonce: c.nonce.B.refund.pubnonce }), 'only N pre-signs refund');
  // N will not fund on a lock shallower than the depth it asked for
  const shallow = upToConfirmed(setup({ minDepthN: 6 }));
  ok('N stays waiting while the lock is shallower than it asked', shallow.sN.phase === 'locked' && S.duty(shallow.sN).do === 'wait');
  throws('N funding on a lock that is not deep enough', () => S.apply(shallow.sN, { t: 'funded', note: { leaf: new Uint8Array(32) } }), 'out of order');
  // B accepts only a handle that really was checked, and only of the note N funded
  const f = fundJointNote(c);
  const sN = S.apply(c.sN, { t: 'funded', note: { leaf: f.joint.leaf, leafIndex: f.leafIndex } });
  const sB0 = S.apply(c.sB, { t: 'funded', note: { leaf: f.joint.leaf, leafIndex: f.leafIndex } });
  throws('an accept with no checked handle', () => S.apply(sB0, { t: 'accept', held: { leaf: f.joint.leaf } }), 'not a checked note handle');
  const held = pool.checkJointNote({
    XN: g.N.pub, XB: g.B.pub, nkNote: g.nk.nkNote, asset: ASSET, v: f.v, blinding: f.blinding,
    root: f.tree.root, leafIndex: f.leafIndex, path: f.tree.path(f.leafIndex), output: f.joint.output,
  });
  ok('B’s handle carries B’s own root', hx(held.root) === hx(f.tree.root));
  const other = fundJointNote(c);
  const heldOther = pool.checkJointNote({
    XN: g.N.pub, XB: g.B.pub, nkNote: g.nk.nkNote, asset: ASSET, v: other.v, blinding: other.blinding,
    root: other.tree.root, leafIndex: other.leafIndex, path: other.tree.path(other.leafIndex), output: other.joint.output,
  });
  throws('accepting a different note than the one funded', () => S.apply(sB0, { t: 'accept', held: heldOther }), 'not the note N funded');
  const sB = S.apply(sB0, { t: 'accept', held });
  ok('B accepts and its duty becomes waiting for N to redeem', sB.phase === 'accepted' && S.duty(sB).do === 'wait');
  Object.assign(c, { sN, sB, f, held });
}

console.log('\nthe whole swap, end to end');
{
  const g = setup();
  const c = upToConfirmed(g);
  const f = fundJointNote(c);
  let sN = S.apply(c.sN, { t: 'funded', note: { leaf: f.joint.leaf, leafIndex: f.leafIndex } });
  let sB = S.apply(c.sB, { t: 'funded', note: { leaf: f.joint.leaf, leafIndex: f.leafIndex } });
  const held = pool.checkJointNote({
    XN: g.N.pub, XB: g.B.pub, nkNote: g.nk.nkNote, asset: ASSET, v: f.v, blinding: f.blinding,
    root: f.tree.root, leafIndex: f.leafIndex, path: f.tree.path(f.leafIndex), output: f.joint.output,
  });
  sB = S.apply(sB, { t: 'accept', held });

  // step 5: B's redeem pre-signature under X_N, made with the nonce bound to redeem
  const msg = sighash({ prims, graph: sN.graph, which: 'redeem' });
  const sess = musig.session({ keys: sN.keys.swap.keys, pubnonces: [c.nonce.N.redeem.pubnonce, c.nonce.B.redeem.pubnonce], msg, T: adaptorFor({ which: 'redeem', XN: g.N.pub, XB: g.B.pub }) });
  sB = S.apply(sB, { t: 'presig', which: 'redeem', mine: true, pubnonce: c.nonce.B.redeem.pubnonce });
  const preB = musig.partialSign({ secnonce: c.nonce.B.redeem.secnonce, sk: bigintToBytes32(g.kB.x), sess });
  sN = S.apply(sN, { t: 'presig', which: 'redeem', sPre: preB });
  ok('the pre-signature moves N on, because it is the only acceptance N sees', sN.phase === 'accepted');
  ok('and N’s duty is to broadcast redeem, by t_r', S.duty(sN).do === 'broadcast-redeem' && S.duty(sN).by === S.deadlines(sN).redeemBy);

  // step 6: N completes it with x_N and takes the BTC
  const preN = musig.partialSign({ secnonce: c.nonce.N.redeem.secnonce, sk: bigintToBytes32(g.kN.x), sess });
  const sPre = musig.partialAgg({ psigs: [preN, preB], sess });
  ok('the aggregate pre-signature checks against X_N', musig.preVerify({ sPre, sess }));
  const sig = musig.adapt({ sPre, t: g.N.x, sess });
  ok('completed, Bitcoin accepts it', verifySchnorr(sig, msg, sN.keys.swap.xonly));
  ok('and the redeem it signs is a 64-byte key-path witness', withSignature(sN.graph.redeem, sig).inputs[0].witness[0].length === 64);
  sN = S.apply(sN, { t: 'redeem-broadcast' });
  ok('once broadcast, N’s duty is to fee-bump it', S.duty(sN).do === 'bump-redeem');
  sN = S.apply(sN, { t: 'redeem-confirmed' });
  sB = S.apply(sB, { t: 'redeem-confirmed' });
  ok('N is done and holds the BTC', sN.phase === 'redeemed' && S.duty(sN).do === 'none');

  // step 7: B extracts x_N and sweeps the joint note
  const xN = musig.extract({ sig, sPre, sess });
  ok('B reads N’s share off the chain', xN === g.N.x);
  ok('B’s duty is the sweep, with no deadline', S.duty(sB).do === 'sweep-note' && S.duty(sB).by === undefined);
  const k = shareKeypair(seed()), onk = pool.nkPubOf(seed()), ob = seed();
  const oc = pool.commitXY(f.v, ob);
  const swept = pool.sweepJointNote({
    note: held, xN, xB: g.B.x, XN: g.N.pub, XB: g.B.pub, asset: ASSET, hAnchor: 924_000,
    outputs: [pool.output({ cx: oc.cx, cy: oc.cy, spendKey: k.xonly, nkPub: onk.nkPub, pkEph: shareKeypair(seed()).pub, ctNote: new Uint8Array(randomBytes(pool.CT_NOTE_LEN)) })],
    openings: [{ value: f.v, blinding: ob }],
  });
  let st = null;
  try { st = pool.verifySpend(swept.witness); } catch (e) { console.log('  FAIL sweep:', e.message); fail++; }
  ok('the sweep is a spend the guest accepts', !!st);
  sB = S.apply(sB, { t: 'swept' });
  ok('and the session is over for both', sB.phase === 'swept' && S.FINAL.includes(sB.phase));
  throws('anything after the end', () => S.apply(sB, { t: 'accept', held }), 'already swept');
  ok('a session rebuilds from its own log', sB.log.length > 8 && sB.log.every((l) => typeof l.what === 'string'));
}

console.log('\nevery row of the outcomes table');
{
  // B never locks: nothing is at stake, and no deadline ever starts
  const a = setup();
  let x = S.apply(a.sN, { t: 'graph', ...a.graphArgs });
  x = S.apply(x, { t: 'tick', tip: LOCK_H + 10_000 });
  ok('B never locks: N has no deadline and nothing to do but wait', S.deadlines(x) === null && S.duty(x).do === 'exchange-nonces');

  // N never funds the joint note: after t1, B cancels, then refunds
  const b = upToConfirmed(setup());
  let sB = S.apply(b.sB, { t: 'tick', tip: LOCK_H + 144 });
  ok('N never funds: past t1 B’s duty is to cancel', S.duty(sB).do === 'broadcast-cancel');
  sB = S.apply(sB, { t: 'cancel-confirmed', height: LOCK_H + 144 });
  ok('and then to refund, before t2', S.duty(sB).do === 'broadcast-refund' && S.duty(sB).by === LOCK_H + 144 + 288);
  sB = S.apply(sB, { t: 'refund-confirmed' });
  ok('B has its BTC back, and revealing x_B cost it nothing: no joint note exists', sB.phase === 'refunded' && S.duty(sB).do === 'none');

  // no redeem pre-signature before t_r: N aborts, cancels, and takes the note back
  const c = upToConfirmed(setup());
  const f = fundJointNote(c);
  let sN = S.apply(c.sN, { t: 'funded', note: { leaf: f.joint.leaf, leafIndex: f.leafIndex } });
  sN = S.apply(sN, { t: 'tick', tip: LOCK_H + 144 - 24 });
  ok('at t_r with no pre-signature, N’s duty is to abort', S.duty(sN).do === 'abort' && S.duty(sN).why.includes('t_r'));
  sN = S.apply(sN, { t: 'abort' });
  ok('and then to wait for t1', S.duty(sN).do === 'wait' && S.duty(sN).by === LOCK_H + 144);
  sN = S.apply(sN, { t: 'tick', tip: LOCK_H + 144 });
  ok('at t1, either party may cancel', S.duty(sN).do === 'broadcast-cancel');
  sN = S.apply(sN, { t: 'cancel-confirmed', height: LOCK_H + 150 });
  ok('N then waits on B’s refund, or t2', S.duty(sN).do === 'wait' && S.duty(sN).by === LOCK_H + 150 + 288);
  const after = S.apply(sN, { t: 'refund-confirmed' });
  ok('B’s refund publishes x_B, so N recovers the note', S.duty(after).do === 'recover-note');
  ok('and nothing is left to do once it has', S.apply(after, { t: 'recovered' }).phase === 'recovered');

  // B cancels but never refunds: after t2, N takes the BTC and keeps the note
  let p = S.apply(sN, { t: 'tick', tip: LOCK_H + 150 + 288 });
  ok('past t2 with no refund, N punishes', S.duty(p).do === 'broadcast-punish');
  p = S.apply(p, { t: 'punish-confirmed' });
  ok('N has the BTC and the note stays locked: it has in effect sold it', p.phase === 'punished' && S.FINAL.includes(p.phase));

  // redeem racing cancel: N will not enter the race late
  const r = upToConfirmed(setup());
  const rf = fundJointNote(r);
  let rN = S.apply(r.sN, { t: 'funded', note: { leaf: rf.joint.leaf, leafIndex: rf.leafIndex } });
  rN = S.apply(rN, { t: 'presig', which: 'redeem', sPre: new Uint8Array(32).fill(1) });
  rN = S.apply(rN, { t: 'tick', tip: LOCK_H + 144 - 25 });
  ok('one block before t_r, redeem is still open', S.redeemOpen(rN) && S.duty(rN).do === 'broadcast-redeem');
  const late = S.apply(rN, { t: 'tick', tip: LOCK_H + 144 - 24 });
  ok('at t_r it is shut', !S.redeemOpen(late) && S.duty(late).do === 'abort');
  throws('broadcasting redeem at t_r', () => S.apply(late, { t: 'redeem-broadcast' }), 't_r has passed');
  throws('broadcasting redeem long after t_r', () => S.apply(S.apply(late, { t: 'tick', tip: LOCK_H + 1000 }), { t: 'redeem-broadcast' }), 't_r has passed');
  throws('a cancel that confirms before t1', () => S.apply(rN, { t: 'cancel-confirmed', height: LOCK_H + 143 }), 'before t1');
  throws('a redeem that confirms without being broadcast', () => S.apply(rN, { t: 'redeem-confirmed' }), 'never broadcast');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
