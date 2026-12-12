// The hash-lock swap end to end in JS (dapp/pq-swap-session.js, pq-swap-btc.js, btc-pool-pq.js): the session
// rules, then two whole swaps (redeem path and refund path) where the preimage that decides the pool note is
// read OUT OF the Bitcoin transaction's witness. The Bitcoin script is validated in tests/pq-swap-btc.test.mjs.
import { randomBytes } from 'node:crypto';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import {
  noteKeys, note, tree, buildSpend, verifySpend, publicValues, valueCommitment, nkTag, noteLeaf, authJoint, hashLock, toHex, decodeBody,
} from '../dapp/btc-pool-pq.js';
import { buildGraph, sighash, withWitness, preimageFrom } from '../dapp/pq-swap-btc.js';
import { openSession, apply, replay, duty, deadlines, checkJointNote, PHASE } from '../dapp/pq-swap-session.js';
import { secp, sha256 } from '../dapp/vendor/tacit-deps.min.js';

let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n); } };
const throws = (n, fn, m) => {
  try { fn(); fail++; console.log('  FAIL', n, '(did not throw)'); }
  catch (e) { if (!m || String(e.message).includes(m)) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n, '- wrong error:', e.message); } }
};
const seed = () => new Uint8Array(randomBytes(32));
const hex = (b) => Buffer.from(b).toString('hex');
const xonly = (priv) => secp.ProjectivePoint.BASE.multiply(BigInt('0x' + hex(priv))).toRawBytes(true).slice(1);
const ASSET = new Uint8Array(32).fill(0xa5);
const { prims } = makeBtcWallet({ priv: seed(), hrp: 'bc', fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('no network'); }, fetchFeeRate: async () => 1 });
const wallet = (s) => sha256(new TextEncoder().encode(s));

// ---- one swap's parties and terms --------------------------------------------------------------------------
const btcN = seed(), btcB = seed(), KN = xonly(btcN), KB = xonly(btcB);
const Nw = (i) => noteKeys(wallet('N-wallet'), i), Bw = (i) => noteKeys(wallet('B-wallet'), i);
const NfundKey = Nw(0), Nkey = Nw(1), Nshare = Nw(2), Nout = Nw(3);      // N's: plain note, its slot key, the joint note's blinding/nk, its payout
const Bkey = Bw(0), Bout = Bw(1);                                          // B's slot key and payout
const xN = Nw(4).preimage, xB = Bw(2).preimage, hN = hashLock(xN), hB = hashLock(xB);
const V = 250_000n, T1 = 144, DELTA = 12;
const terms = { asset: ASSET, v: V, price: 500_000, t1: T1, delta: DELTA, minDepth: 3, hN, hB, KN, KB };

console.log('\nsession rules');
{
  throws('the two locks must differ', () => openSession({ role: 'N', ...terms, hB: hN }), 'must differ');
  throws('delta must be shorter than t1', () => openSession({ role: 'N', ...terms, delta: T1 }), 'margin');
  let n = openSession({ role: 'N', ...terms });
  ok('N waits for B\'s lock', duty(n).do === 'wait');
  throws('N cannot fund before the lock', () => apply(n, { t: 'funded', leaf: seed() }), 'out of order');
  n = apply(n, { t: 'lock-seen', txid: 'aa', height: 1000 });
  n = apply(n, { t: 'tick', tip: 1000 });
  n = apply(n, { t: 'depth', depth: 2 });
  throws('N cannot fund at depth 2 when it asked for 3', () => apply(n, { t: 'funded', leaf: seed() }), 'out of order');
  n = apply(n, { t: 'depth', depth: 3 });
  ok('then N\'s duty is to fund, by t_r', duty(n).do === 'fund-note' && duty(n).by === 1000 + T1 - DELTA);
  ok('deadlines', JSON.stringify(deadlines(n)) === JSON.stringify({ refundValidAt: 1144, redeemBy: 1132 }));
  throws('a confirmation cannot be taken back', () => apply(n, { t: 'depth', depth: 2 }), 'taken back');
  throws('the tip cannot go backwards', () => apply(n, { t: 'tick', tip: 999 }), 'backwards');
  const late = apply(n, { t: 'tick', tip: 1132 });
  throws('N cannot fund at t_r: no time left to redeem', () => apply(late, { t: 'funded', leaf: seed() }), 't_r has passed');
  ok('N aborts rather than fund late', duty(late).do === 'abort');
  throws('B cannot fund', () => apply(apply(openSession({ role: 'B', ...terms }), { t: 'lock-seen', txid: 'aa', height: 1 }), { t: 'funded', leaf: seed() }), 'out of order');
}

console.log('\nB checks before it signs');
{
  let b = openSession({ role: 'B', ...terms });
  b = apply(b, { t: 'lock-seen', txid: 'aa', height: 1000 }); b = apply(b, { t: 'depth', depth: 3 }); b = apply(b, { t: 'tick', tip: 1010 });
  ok('B waits for the note', duty(b).do === 'wait');
  throws('B cannot accept a note that was never seen', () => apply(b, { t: 'accept', leaf: seed() }), 'out of order');
  const leaf = seed();
  const seen = apply(b, { t: 'funded', leaf });
  ok('once its scan shows the note, B\'s duty is to check it', duty(seen).do === 'check-note');
  throws('B cannot accept a different note than the one it saw', () => apply(seen, { t: 'accept', leaf: seed() }), 'not the note');
  ok('accepting the note it saw moves B on', apply(seen, { t: 'accept', leaf }).phase === PHASE.accepted);
  throws('N cannot accept', () => apply(apply(apply(apply(openSession({ role: 'N', ...terms }), { t: 'lock-seen', txid: 'aa', height: 1000 }), { t: 'depth', depth: 3 }), { t: 'funded', leaf }), { t: 'accept', leaf }), 'only B accepts');
  const stale = apply(seen, { t: 'tick', tip: 1144 });
  ok('B refunds when it never accepted and t1 passes', duty(stale).do === 'broadcast-refund');
}

// ---- the real swap -----------------------------------------------------------------------------------------
const mine = note({ asset: ASSET, value: V, keys: NfundKey });
const others = [1, 2, 3].map((i) => sha256(Uint8Array.of(i)));
const t0 = tree([others[0], mine.leaf, others[1]]);
const share = { value: V, blinding: Nshare.blinding, nk: Nshare.nk };
const jointAuth = authJoint(Bkey.auth, hN, Nkey.auth, hB);
const fund = buildSpend({ asset: ASSET, hAnchor: 930_001, tree: t0, inputs: [{ keys: NfundKey, value: V, index: 1 }],
  outputs: [{ value: V, blinding: share.blinding, auth: jointAuth, nkTag: nkTag(share.nk) }] });
const jleaf = noteLeaf(ASSET, valueCommitment(V, share.blinding), jointAuth, nkTag(share.nk));
const t1 = tree([others[0], mine.leaf, others[1], jleaf]);       // the joint note lands at index 3 once the funding spend is indexed
const graph = buildGraph({ prims, KN, KB, hN, hB, t1: T1, price: terms.price, fees: { redeem: 300, refund: 300 }, payN: prims.p2trScript(xonly(Nout.skSeed)), payB: prims.p2trScript(xonly(Bout.skSeed)), lockInputs: [{ txid: hex(seed()), vout: 0 }] });
const spendWith = (slot, key, preimage, other, otherLock, out) => buildSpend({ asset: ASSET, hAnchor: 930_010, tree: t1,
  inputs: [{ keys: { ...key, blinding: share.blinding, nk: share.nk }, value: V, index: 3, joint: { slot, preimage, otherAuth: other, otherLock } }],
  outputs: [{ value: V, blinding: out.blinding, auth: out.auth, nkTag: nkTag(out.nk) }] });

console.log('\nswap, redeem path');
{
  let n = openSession({ role: 'N', ...terms }), b = openSession({ role: 'B', ...terms });
  for (const ev of [{ t: 'lock-seen', txid: graph.lockId, height: 1000 }, { t: 'depth', depth: 3 }, { t: 'tick', tip: 1003 }]) { n = apply(n, ev); b = apply(b, ev); }
  // N funds; the funding spend is a real relation-checked spend
  ok('N\'s funding spend verifies', toHex(verifySpend(fund.witness)) === toHex(publicValues(t0.root, fund.body)));
  n = apply(n, { t: 'funded', leaf: jleaf, index: 3 });
  // B sees the note only through its own scan of the pool, then checks it against its OWN root and terms
  const checked = checkJointNote({ asset: ASSET, value: V, blinding: share.blinding, nk: share.nk, authB: Bkey.auth, authN: Nkey.auth, hN, hB, leafIndex: 3, path: t1.path(3), root: t1.root });
  ok('B rebuilds the joint leaf from the shared opening and its own terms', toHex(checked) === toHex(jleaf));
  throws('a different value is not in B\'s tree', () => checkJointNote({ asset: ASSET, value: V + 1n, blinding: share.blinding, nk: share.nk, authB: Bkey.auth, authN: Nkey.auth, hN, hB, leafIndex: 3, path: t1.path(3), root: t1.root }), 'not in your tree');
  throws('swapped locks are not in B\'s tree', () => checkJointNote({ asset: ASSET, value: V, blinding: share.blinding, nk: share.nk, authB: Bkey.auth, authN: Nkey.auth, hN: hB, hB: hN, leafIndex: 3, path: t1.path(3), root: t1.root }), 'not in your tree');
  throws('a wrong key for N is not in B\'s tree', () => checkJointNote({ asset: ASSET, value: V, blinding: share.blinding, nk: share.nk, authB: Bkey.auth, authN: Bkey.auth, hN, hB, leafIndex: 3, path: t1.path(3), root: t1.root }), 'not in your tree');
  throws('a wrong root is refused', () => checkJointNote({ asset: ASSET, value: V, blinding: share.blinding, nk: share.nk, authB: Bkey.auth, authN: Nkey.auth, hN, hB, leafIndex: 3, path: t1.path(3), root: t0.root }), 'not in your tree');
  // B's session: it must have the note first
  b = apply(b, { t: 'funded', leaf: checked });
  b = apply(b, { t: 'accept', leaf: checked });
  ok('B, having checked, may now give its redeem signature', b.phase === PHASE.accepted);
  // B signs redeem, N completes it with x_N
  const sigB = prims.signSchnorr(sighash({ prims, graph, which: 'redeem' }), btcB);
  n = apply(n, { t: 'sig-from-b', sig: sigB });
  ok('N now has the duty to redeem, by t_r', duty(n).do === 'broadcast-redeem' && duty(n).by === 1132);
  const redeem = withWitness({ graph, which: 'redeem', sigs: { N: prims.signSchnorr(sighash({ prims, graph, which: 'redeem' }), btcN), B: sigB }, preimage: xN });
  n = apply(n, { t: 'redeem-broadcast' });
  throws('a second late redeem is refused after t_r', () => apply(apply(n, { t: 'tick', tip: 1132 }), { t: 'redeem-broadcast' }), 't_r has passed');
  // B learns x_N from the chain and sweeps
  const learned = preimageFrom(redeem, hN);
  ok('B reads x_N out of the redeem witness', learned && toHex(learned) === toHex(xN));
  const sweep = spendWith(0, Bkey, learned, Nkey.auth, hB, Bout);
  ok('B\'s sweep of the joint note verifies under the relation', toHex(verifySpend(sweep.witness)) === toHex(publicValues(t1.root, sweep.body)));
  const recover = spendWith(1, Nkey, xB, Bkey.auth, hN, Nout);
  ok('while N\'s recovery (needs x_B) is the same note, so the same nullifier', toHex(sweep.nullifiers[0]) === toHex(recover.nullifiers[0]));
  throws('N cannot sweep the note it just sold: it does not hold x_B... only B does', () => verifySpend(spendWith(1, Nkey, xN, Bkey.auth, hN, Nout).witness), 'membership');
  if (process.env.PQ_POOL_WRITE_JS_SWAP) {
    { const { writeFileSync } = await import('node:fs'); writeFileSync(process.env.PQ_POOL_WRITE_JS_SWAP, JSON.stringify({ sweep: sweep.witness, recover: recover.witness, fund: fund.witness,
      pv_sweep: toHex(publicValues(t1.root, sweep.body)), pv_recover: toHex(publicValues(t1.root, recover.body)), pv_fund: toHex(publicValues(t0.root, fund.body)) })); }
  }
}

console.log('\nswap, refund path');
{
  let n = openSession({ role: 'N', ...terms }), b = openSession({ role: 'B', ...terms });
  for (const ev of [{ t: 'lock-seen', txid: graph.lockId, height: 1000 }, { t: 'depth', depth: 3 }, { t: 'tick', tip: 1003 }]) { n = apply(n, ev); b = apply(b, ev); }
  n = apply(n, { t: 'funded', leaf: jleaf, index: 3 });
  n = apply(n, { t: 'tick', tip: 1132 });
  ok('B never signed: N aborts at t_r', duty(n).do === 'abort');
  n = apply(n, { t: 'abort' });
  ok('and waits for t1', duty(n).do === 'wait' && duty(n).by === 1144);
  throws('a refund cannot confirm before t1', () => apply(n, { t: 'refund-confirmed', height: 1143 }), 'before t1');
  const refund = withWitness({ graph, which: 'refund', sigs: { B: prims.signSchnorr(sighash({ prims, graph, which: 'refund' }), btcB) }, preimage: xB });
  n = apply(n, { t: 'refund-confirmed', height: 1144 });
  ok('N\'s duty is to recover the note', duty(n).do === 'recover-note' && n.learned === 'xB');
  const learned = preimageFrom(refund, hB);
  ok('N reads x_B out of the refund witness', learned && toHex(learned) === toHex(xB));
  const recover = spendWith(1, Nkey, learned, Bkey.auth, hN, Nout);
  ok('N\'s recovery verifies under the relation', toHex(verifySpend(recover.witness)) === toHex(publicValues(t1.root, recover.body)));
  throws('B cannot sweep after refunding: x_N never reached the chain', () => verifySpend(spendWith(0, Bkey, xB, Nkey.auth, hB, Bout).witness), 'membership');
  n = apply(n, { t: 'recovered' });
  throws('nothing moves after the end', () => apply(n, { t: 'abort' }), 'already recovered');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
