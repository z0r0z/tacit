// The pool side of the key-share swap (dapp/kss.js, DESIGN-btc-pool-native-peg.md §1.2).
// The decisive tests: the joint secret really signs for the joint spend key in BOTH y-parities, and a
// share revealed by completing a MuSig2 adaptor signature is the same scalar the sweep needs.
import { randomBytes } from 'node:crypto';
import {
  shareKeypair, pokMessage, provePok, verifyPok, jointKey, jointSecret, checkShares, POK_TAG,
} from '../dapp/kss.js';
import { signSchnorr, verifySchnorr, SECP_N, G, modN, bigintToBytes32, bytes32ToBigint } from '../dapp/bulletproofs.js';
import * as musig from '../dapp/musig2.js';
import { secp, sha256, concatBytes } from '../dapp/vendor/tacit-deps.min.js';

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('  ok  ', name); } else { fail++; console.log('  FAIL', name); } };
const throws = (name, fn, match) => {
  try { fn(); fail++; console.log('  FAIL', name, '(did not throw)'); }
  catch (e) { const good = !match || String(e.message).includes(match); if (good) { pass++; console.log('  ok  ', name); } else { fail++; console.log('  FAIL', name, '- wrong error:', e.message); } }
};
const cbytes = (P) => P.toRawBytes(true);
const seed = () => new Uint8Array(randomBytes(32));

// a share pair whose sum has the wanted y-parity, so both branches of the parity rule are really run
function pairWithParity(wantOdd) {
  for (let i = 0; i < 200; i++) {
    const N = shareKeypair(seed()), B = shareKeypair(seed());
    if (jointKey(N.pub, B.pub).odd === wantOdd) return { N, B };
  }
  throw new Error('could not find a pair of that parity');
}

console.log('\nkey shares and the proof of knowledge');
{
  const N = shareKeypair(seed()), B = shareKeypair(seed());
  const K = [shareKeypair(seed()), shareKeypair(seed())];
  const msg = pokMessage({ XN: N.pub, XB: B.pub, KN: K[0].pub, KB: K[1].pub });
  ok('the proof message is 32 bytes', msg.length === 32);
  ok('it is the tagged hash of all four keys',
    Buffer.from(msg).equals(Buffer.from(sha256(concatBytes(new TextEncoder().encode(POK_TAG), N.pub, B.pub, K[0].pub, K[1].pub)))));

  const pokN = provePok(N.x, msg);
  ok('a party proves its own share', verifyPok(N.pub, msg, pokN));
  ok('that proof does not pass for the other share', !verifyPok(B.pub, msg, pokN));

  // the proof names all four keys, so it cannot be carried to another pairing
  const other = shareKeypair(seed());
  const msg2 = pokMessage({ XN: N.pub, XB: other.pub, KN: K[0].pub, KB: K[1].pub });
  ok('a proof does not carry to a pairing with a different counterparty', !verifyPok(N.pub, msg2, pokN));
  const msg3 = pokMessage({ XN: N.pub, XB: B.pub, KN: other.pub, KB: K[1].pub });
  ok('a proof does not carry to a pairing with different Bitcoin keys', !verifyPok(N.pub, msg3, pokN));
}

console.log('\nthe rogue share the proof exists to stop');
{
  // N waits for X_B, then publishes X_N = X' - X_B so that X_N + X_B = X', which N alone can spend
  const B = shareKeypair(seed()), target = shareKeypair(seed());
  const rogue = target.X.add(B.X.negate());
  const K = [shareKeypair(seed()), shareKeypair(seed())];
  const joint = jointKey(cbytes(rogue), B.pub);
  ok('the rogue share does give N the joint key it wanted',
    Buffer.from(joint.xonly).equals(Buffer.from(target.xonly)));
  const msg = pokMessage({ XN: cbytes(rogue), XB: B.pub, KN: K[0].pub, KB: K[1].pub });
  // N cannot sign for the rogue share: it does not know its discrete log
  ok('but N cannot prove knowledge of it, so checkShares refuses', (() => {
    try { checkShares({ XN: cbytes(rogue), XB: B.pub, KN: K[0].pub, KB: K[1].pub, pokN: provePok(target.x, msg), pokB: provePok(B.x, msg) }); return false; }
    catch { return true; }
  })());
}

console.log('\nthe joint key and the parity rule');
for (const wantOdd of [false, true]) {
  const { N, B } = pairWithParity(wantOdd);
  const joint = jointKey(N.pub, B.pub);
  ok(`the sum's parity is as set up (odd=${wantOdd})`, joint.odd === wantOdd);

  const { d, xonly } = jointSecret({ xN: N.x, xB: B.x, XN: N.pub, XB: B.pub });
  ok(`the joint secret signs for the joint spend key (odd=${wantOdd})`,
    verifySchnorr(signSchnorr(sha256(new TextEncoder().encode('a note spend')), bigintToBytes32(d)), sha256(new TextEncoder().encode('a note spend')), xonly));

  // what the canonical form actually buys: d is usable RAW, by code that does not normalise parity
  ok(`d is canonical: d·G has even y and is the joint key (odd=${wantOdd})`,
    (() => { const P = G.multiply(d); return P.toRawBytes(true)[0] === 0x02 && Buffer.from(P.toRawBytes(true).slice(1)).equals(Buffer.from(xonly)); })());
  const naive = modN(N.x + B.x);
  ok(`d is the negated sum exactly when y is odd (odd=${wantOdd})`, wantOdd ? d === modN(SECP_N - naive) : d === naive);
  // and the measured scope of the rule: signSchnorr normalises, so the raw sum also verifies through it
  const m = sha256(new TextEncoder().encode('a note spend'));
  ok(`signSchnorr normalises, so the raw sum signs through it too (odd=${wantOdd})`,
    verifySchnorr(signSchnorr(m, bigintToBytes32(naive)), m, xonly));
  // the real trap: used raw, where nothing normalises, the sum is the odd-y point and signs for nothing
  if (wantOdd) {
    ok('used raw, sum·G has odd y, so it is not the key the relation checks',
      G.multiply(naive).toRawBytes(true)[0] === 0x03);
  }
}

console.log('\nwhat the two sides refuse');
{
  const N = shareKeypair(seed());
  throws('a share of zero', () => shareKeypair(new Uint8Array(32)), 'not a scalar');
  throws('a share that is not on the curve', () => jointKey(new Uint8Array(33).fill(7), N.pub));
  throws('the same key from both sides', () => jointKey(N.pub, N.pub), 'the same key');
  throws('shares that cancel', () => jointKey(N.pub, cbytes(N.X.negate())), 'cancel');
  throws('a secret that does not open its share', () => jointSecret({ xN: N.x, xB: 2n, XN: N.pub, XB: cbytes(G.multiply(3n)) }), 'does not open');
  const B = shareKeypair(seed()), K = [shareKeypair(seed()), shareKeypair(seed())];
  const msg = pokMessage({ XN: N.pub, XB: B.pub, KN: K[0].pub, KB: K[1].pub });
  throws('a joint key that is not the one agreed', () => checkShares({
    XN: N.pub, XB: B.pub, KN: K[0].pub, KB: K[1].pub, pokN: provePok(N.x, msg), pokB: provePok(B.x, msg),
    expectXonly: new Uint8Array(32).fill(9),
  }), 'not the one agreed');
  ok('and accepts the honest case', !!checkShares({
    XN: N.pub, XB: B.pub, KN: K[0].pub, KB: K[1].pub, pokN: provePok(N.x, msg), pokB: provePok(B.x, msg),
    expectXonly: jointKey(N.pub, B.pub).xonly,
  }));
}

console.log('\nend to end: the Bitcoin leg publishes the pool share');
{
  // B pre-signs `redeem` under the adaptor point X_N. N completes it to take the BTC, which publishes
  // x_N; B then holds both shares and sweeps the joint note. This is the whole point of §1.2.
  const { N, B } = pairWithParity(true);           // the harder parity
  const kN = shareKeypair(seed()), kB = shareKeypair(seed());   // the Bitcoin keys K_N, K_B
  const keys = musig.keyAgg([kN.pub, kB.pub]);
  const msg = sha256(new TextEncoder().encode('redeem tx sighash'));

  const secN = musig.nonceGen({ sk: bigintToBytes32(kN.x), pk: kN.pub, aggXonly: keys.xonly, msg });
  const secB = musig.nonceGen({ sk: bigintToBytes32(kB.x), pk: kB.pub, aggXonly: keys.xonly, msg });
  const sess = musig.session({ keys, pubnonces: [secN.pubnonce, secB.pubnonce], msg, T: N.X });

  const pN = musig.partialSign({ secnonce: secN.secnonce, sk: bigintToBytes32(kN.x), sess });
  const pB = musig.partialSign({ secnonce: secB.secnonce, sk: bigintToBytes32(kB.x), sess });
  const sPre = musig.partialAgg({ psigs: [pN, pB], sess });
  ok('the pre-signature checks against the adaptor point', musig.preVerify({ sPre, sess }));

  const sig = musig.adapt({ sPre, t: N.x, sess });
  ok('completing it gives a valid BIP-340 signature on the redeem', verifySchnorr(sig, msg, keys.xonly));

  const got = musig.extract({ sig, sPre, sess });
  ok('and publishes exactly N’s raw pool share', got === N.x);

  // B now sweeps the joint note with both shares
  const swept = jointSecret({ xN: got, xB: B.x, XN: N.pub, XB: B.pub });
  const note = sha256(new TextEncoder().encode('sweep the joint note'));
  ok('B can sign for the joint note once it has that share',
    verifySchnorr(signSchnorr(note, bigintToBytes32(swept.d)), note, jointKey(N.pub, B.pub).xonly));
  ok('N alone cannot: its own share does not sign for the joint key',
    !verifySchnorr(signSchnorr(note, bigintToBytes32(N.x)), note, jointKey(N.pub, B.pub).xonly));
}

console.log('\nthe adaptor hands back the RAW share, every time');
{
  // The sweep adds the two shares and negates once. If musig2's `extract` ever handed back n - x instead
  // of x, B would compute a key that signs for nothing and the trade would hang with the BTC gone. The
  // parity of the aggregate nonce and of the aggregate key both vary run to run, so this is a loop.
  let exact = 0, swept = 0;
  const RUNS = 50;
  for (let i = 0; i < RUNS; i++) {
    const N = shareKeypair(seed()), B = shareKeypair(seed());
    const kN = shareKeypair(seed()), kB = shareKeypair(seed());
    const keys = musig.keyAgg([kN.pub, kB.pub]);
    const msg = sha256(seed());
    const sN = musig.nonceGen({ sk: bigintToBytes32(kN.x), pk: kN.pub, aggXonly: keys.xonly, msg });
    const sB = musig.nonceGen({ sk: bigintToBytes32(kB.x), pk: kB.pub, aggXonly: keys.xonly, msg });
    const sess = musig.session({ keys, pubnonces: [sN.pubnonce, sB.pubnonce], msg, T: N.X });
    const sPre = musig.partialAgg({ psigs: [
      musig.partialSign({ secnonce: sN.secnonce, sk: bigintToBytes32(kN.x), sess }),
      musig.partialSign({ secnonce: sB.secnonce, sk: bigintToBytes32(kB.x), sess }),
    ], sess });
    const sig = musig.adapt({ sPre, t: N.x, sess });
    if (!verifySchnorr(sig, msg, keys.xonly)) continue;
    const got = musig.extract({ sig, sPre, sess });
    if (got !== N.x) continue;
    exact++;
    const note = sha256(seed());
    const d = jointSecret({ xN: got, xB: B.x, XN: N.pub, XB: B.pub });
    if (verifySchnorr(signSchnorr(note, bigintToBytes32(d.d)), note, jointKey(N.pub, B.pub).xonly)) swept++;
  }
  ok(`extract returns x and never n - x (${exact}/${RUNS})`, exact === RUNS);
  ok(`and the share it returns sweeps the joint note every time (${swept}/${RUNS})`, swept === RUNS);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
