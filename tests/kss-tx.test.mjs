// The Bitcoin leg of the key-share swap (dapp/kss-tx.js, DESIGN-btc-pool-native-peg.md §1.2).
// The decisive test is the last one: a pre-signature made under the adaptor point X_N, completed by N,
// gives a signature Bitcoin would accept for the tweaked aggregate key AND publishes x_N, which is the
// single fact the whole no-custody trade rests on.
import { randomBytes } from 'node:crypto';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import * as musig from '../dapp/musig2.js';
import { shareKeypair, jointKey, jointSecret } from '../dapp/kss.js';
import {
  swapKey, buildGraph, sighash, withSignature, adaptorFor, seqBlocks, p2tr,
  VERSION, ANCHOR_SCRIPT, ANCHOR_VALUE,
} from '../dapp/kss-tx.js';
import { verifySchnorr, bigintToBytes32, signSchnorr } from '../dapp/bulletproofs.js';
import { sha256 } from '../dapp/vendor/tacit-deps.min.js';

let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n); } };
const throws = (n, fn, m) => {
  try { fn(); fail++; console.log('  FAIL', n, '(did not throw)'); }
  catch (e) { if (!m || String(e.message).includes(m)) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n, '- wrong error:', e.message); } }
};
const seed = () => new Uint8Array(randomBytes(32));
const hex = (b) => Buffer.from(b).toString('hex');

const { prims } = makeBtcWallet({
  priv: seed(), hrp: 'bc',
  fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('no network in this test'); }, fetchFeeRate: async () => 1,
});

// one swap's worth of keys and a graph over them
function setup({ price = 1_000_000, t1 = 144, t2 = 288 } = {}) {
  const N = shareKeypair(seed()), B = shareKeypair(seed());          // pool shares
  const kN = shareKeypair(seed()), kB = shareKeypair(seed());        // Bitcoin keys
  const swap = swapKey({ KN: kN.pub, KB: kB.pub });
  const payN = p2tr(shareKeypair(seed()).xonly), payB = p2tr(shareKeypair(seed()).xonly);
  const graph = buildGraph({
    prims, swap, price, t1, t2,
    lockInputs: [{ txid: hex(randomBytes(32)), vout: 0 }],
    fees: { redeem: 500, cancel: 500, refund: 500, punish: 500 },
    payN, payB,
  });
  return { N, B, kN, kB, swap, graph, price, t1, t2, payN, payB };
}

console.log('\nthe aggregate key is a tweaked, key-path-only output');
{
  const { kN, kB, swap } = setup();
  const plain = musig.keyAgg([kN.pub, kB.pub]);
  ok('the output key is not the bare aggregate', hex(swap.xonly) !== hex(plain.xonly));
  ok('it is the BIP-341 tweak of it with an empty merkle root',
    hex(swap.xonly) === hex(musig.keyAgg([kN.pub, kB.pub], [musig.tapTweak(plain.xonly, new Uint8Array(0))]).xonly));
  ok('and the script is a bare P2TR', hex(swap.script) === '5120' + hex(swap.xonly));
}

console.log('\nthe shape of the graph');
{
  const { graph, price, t1, t2 } = setup({ price: 1_000_000, t1: 144, t2: 288 });
  ok('the lock pays the price to the joint key', graph.lock.outputs[0].value === price && hex(graph.lock.outputs[0].script) === hex(graph.prevouts.redeem[0].script));
  ok('redeem spends the lock', graph.redeem.inputs[0].txid === graph.lockId && graph.redeem.inputs[0].vout === 0);
  ok('cancel spends the SAME output as redeem, which is what makes the trade atomic',
    graph.cancel.inputs[0].txid === graph.redeem.inputs[0].txid && graph.cancel.inputs[0].vout === graph.redeem.inputs[0].vout);
  ok('refund spends cancel', graph.refund.inputs[0].txid === graph.cancelId);
  ok('punish spends cancel', graph.punish.inputs[0].txid === graph.cancelId);
  ok('cancel pays back to the joint key', hex(graph.cancel.outputs[0].script) === hex(graph.prevouts.refund[0].script));

  ok('every transaction is version 2, so BIP-68 applies', [graph.lock, graph.redeem, graph.cancel, graph.refund, graph.punish].every((t) => t.version === VERSION));
  ok('cancel waits t1 blocks', graph.cancel.inputs[0].sequence === seqBlocks(t1));
  ok('punish waits t2 blocks', graph.punish.inputs[0].sequence === seqBlocks(t2));
  ok('redeem and refund have no relative lock', graph.redeem.inputs[0].sequence === 0xfffffffe && graph.refund.inputs[0].sequence === 0xfffffffe);

  for (const w of ['redeem', 'cancel', 'refund']) {
    const last = graph[w].outputs[graph[w].outputs.length - 1];
    ok(`${w} carries a CPFP anchor`, last.value === ANCHOR_VALUE && hex(last.script) === hex(ANCHOR_SCRIPT));
  }
  ok('value never grows: redeem pays out less than the lock', graph.redeem.outputs.reduce((a, o) => a + o.value, 0) < price);
}

console.log('\nwhat the builder refuses');
{
  throws('a relative lock of zero blocks', () => seqBlocks(0), '1..65535');
  throws('a relative lock that does not fit 16 bits', () => seqBlocks(70000), '1..65535');
  throws('t2 no longer than t1, which would leave B no window to refund',
    () => setup({ t1: 288, t2: 288 }), 't2 must be longer');
  const { swap } = setup();
  throws('a fee that eats the whole output', () => buildGraph({
    prims, swap, price: 600, t1: 10, t2: 20, lockInputs: [{ txid: hex(randomBytes(32)), vout: 0 }],
    fees: { redeem: 500, cancel: 500, refund: 500, punish: 500 }, payN: p2tr(seed()), payB: p2tr(seed()),
  }), 'nothing to');
}

console.log('\nthe transactions serialize and their ids are stable');
{
  const { graph } = setup();
  const raw = prims.serializeTx(graph.lock, false);
  ok('the lock serializes', raw.length > 60);
  ok('its id is what the graph wired into redeem', prims.txid(graph.lock) === graph.lockId);
  const signed = withSignature(graph.redeem, new Uint8Array(64).fill(7));
  ok('a signed redeem carries one 64-byte witness item', signed.inputs[0].witness.length === 1 && signed.inputs[0].witness[0].length === 64);
  ok('and it serializes with the witness', prims.serializeTx(signed, true).length > prims.serializeTx(signed, false).length);
  throws('a witness that is not 64 bytes', () => withSignature(graph.redeem, new Uint8Array(65)), '64-byte');
}

console.log('\nthe whole point: completing redeem pays N and publishes N’s pool share');
{
  const { N, B, kN, kB, swap, graph } = setup();
  const msg = sighash({ prims, graph, which: 'redeem' });
  ok('the sighash is 32 bytes', msg.length === 32);

  const T = adaptorFor({ which: 'redeem', XN: N.pub, XB: B.pub });
  ok('redeem is locked to N’s pool share', T.equals(N.X));

  const sN = musig.nonceGen({ sk: bigintToBytes32(kN.x), pk: kN.pub, aggXonly: swap.xonly, msg });
  const sB = musig.nonceGen({ sk: bigintToBytes32(kB.x), pk: kB.pub, aggXonly: swap.xonly, msg });
  const sess = musig.session({ keys: swap.keys, pubnonces: [sN.pubnonce, sB.pubnonce], msg, T });
  const pre = musig.partialAgg({
    psigs: [
      musig.partialSign({ secnonce: sN.secnonce, sk: bigintToBytes32(kN.x), sess }),
      musig.partialSign({ secnonce: sB.secnonce, sk: bigintToBytes32(kB.x), sess }),
    ], sess,
  });
  ok('B can check the pre-signature before parting with anything', musig.preVerify({ sPre: pre, sess }));

  const sig = musig.adapt({ sPre: pre, t: N.x, sess });
  ok('completed, it is a BIP-340 signature Bitcoin accepts for the TWEAKED output key',
    verifySchnorr(sig, msg, swap.xonly));
  ok('the witness goes into the transaction', withSignature(graph.redeem, sig).inputs[0].witness[0].length === 64);

  const got = musig.extract({ sig, sPre: pre, sess });
  ok('and broadcasting it publishes x_N', got === N.x);

  // which is exactly what lets B sweep the joint note, and N no longer can
  const note = sha256(new TextEncoder().encode('sweep'));
  const swept = jointSecret({ xN: got, xB: B.x, XN: N.pub, XB: B.pub });
  ok('B sweeps the joint note with the published share',
    verifySchnorr(signSchnorr(note, bigintToBytes32(swept.d)), note, jointKey(N.pub, B.pub).xonly));

  // the other direction, so only one share is ever published
  const rmsg = sighash({ prims, graph, which: 'refund' });
  ok('refund is locked to B’s share instead', adaptorFor({ which: 'refund', XN: N.pub, XB: B.pub }).equals(B.X));
  ok('and its sighash is a different message', hex(rmsg) !== hex(msg));
  throws('no other transaction carries an adaptor', () => adaptorFor({ which: 'cancel', XN: N.pub, XB: B.pub }), 'only redeem and refund');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
