// The hash-only Bitcoin pool generation (dapp/btc-pool-pq.js) against the Rust relation the guest is built
// from (contracts/sp1/confidential/btc-pool-pq/core, vectors in tests/vectors/btc-pool-pq-vectors.json).
// The decisive tests: JS re-derives every vector byte for byte, re-signs every committed spend to the same
// signature bytes, replays every committed witness to the guest's public values, and a spend built from
// scratch in JS verifies under the same relation.
import { readFileSync } from 'node:fs';
import {
  OPCODE, PV_VERSION, TAGS, WOTS_LEN, WOTS_SIG_LEN, MAX_MEMO, ZEROS, TREE_DEPTH, NO_BIND,
  valueCommitment, nkTag, authWots, authJoint, hashLock, inputAuth, noteLeaf, nullifier, spendMsg,
  wotsDigits, wotsKeygen, wotsSign, wotsPkFromSig, noteKeys, note, tree, rootFromPath,
  encodeBody, decodeBody, verifySpend, buildSpend, publicValues, toHex, fromHex,
} from '../dapp/btc-pool-pq.js';
import { commitXY } from '../dapp/kss-pool.js';
import { sha256 } from '../dapp/vendor/tacit-deps.min.js';

let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n); } };
const throws = (n, fn, m) => {
  try { fn(); fail++; console.log('  FAIL', n, '(did not throw)'); }
  catch (e) { if (!m || String(e.message).includes(m)) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n, '- wrong error:', e.message); } }
};
const H = toHex;
const clone = (o) => JSON.parse(JSON.stringify(o));
const flipHex = (s, k) => { const a = s.split(''); const i = 2 + k; a[i] = a[i] === '0' ? '1' : '0'; return a.join(''); };

const V = JSON.parse(readFileSync(new URL('./vectors/btc-pool-pq-vectors.json', import.meta.url), 'utf8'));
const ASSET = new Uint8Array(32).fill(0xa5);

console.log('\nthe constants and tags are the guest\'s');
{
  ok('opcode', V.params.opcode === OPCODE);
  ok('public-values version', V.params.pv_version === PV_VERSION);
  ok('W-OTS length', V.params.wots_len === WOTS_LEN);
  ok('memo cap', V.params.max_memo === MAX_MEMO);
  ok('every tag', Object.entries(V.tags).every(([k, v]) => TAGS[k] === v));
  ok('empty root', H(ZEROS[TREE_DEPTH]) === V.empty_root);
}

console.log('\nW-OTS: the same key, the same signature, byte for byte');
{
  const w = V.wots, sk = fromHex(w.sk_seed), ps = fromHex(w.pub_seed), m = fromHex(w.msg);
  ok('key root', H(wotsKeygen(sk, ps)) === w.pk_root);
  ok('authority', H(authWots(ps, fromHex(w.pk_root))) === w.auth);
  const sig = wotsSign(sk, ps, m);
  ok(`signature is ${WOTS_SIG_LEN} bytes`, sig.length === WOTS_SIG_LEN);
  ok('signature bytes match the Rust signer', H(sig) === w.sig);
  ok('it implies the key root', H(wotsPkFromSig(ps, m, sig)) === w.pk_root);
  ok('not for another message', H(wotsPkFromSig(ps, sha256(m), sig)) !== w.pk_root);
  const bad = sig.slice(); bad[40 * 32 + 3] ^= 1;
  ok('not with one byte flipped', H(wotsPkFromSig(ps, m, bad)) !== w.pk_root);
  ok('a short signature implies nothing', wotsPkFromSig(ps, m, sig.subarray(32)) === null);
  ok('signing is deterministic', H(wotsSign(sk, ps, m)) === H(sig));
  const d0 = wotsDigits(new Uint8Array(32));
  ok('checksum of the all-zero message is 0x3c0', d0.slice(64).join() === '3,12,0');
  ok('checksum of the all-0xff message is 0', wotsDigits(new Uint8Array(32).fill(0xff)).slice(64).join() === '0,0,0');
}

console.log('\nevery note piece matches the vectors');
for (const n of V.notes) {
  const vc = valueCommitment(n.value, fromHex(n.blinding));
  const auth = authWots(fromHex(n.pub_seed), wotsKeygen(fromHex(n.sk_seed), fromHex(n.pub_seed)));
  const nkt = nkTag(fromHex(n.nk));
  const leaf = noteLeaf(ASSET, vc, auth, nkt);
  ok(`note ${n.index}: vc, auth, nk_tag, leaf, nullifier`,
    H(vc) === n.vc && H(auth) === n.auth && H(nkt) === n.nk_tag && H(leaf) === n.leaf && H(nullifier(leaf, fromHex(n.nk), n.index)) === n.nullifier);
}

console.log('\nevery committed spend: codec, re-signing, relation');
for (const s of V.spends) {
  const body = fromHex(s.witness.body);
  ok(`${s.name}: decode then encode is the identity`, H(encodeBody(decodeBody(body))) === s.witness.body);
  const msg = spendMsg(body);
  ok(`${s.name}: re-signing with the wallet's secrets gives the committed signatures`,
    s.secrets.every((sec, k) => H(wotsSign(fromHex(sec.sk_seed), fromHex(s.witness.inputs[k].pub_seed), msg)) === s.witness.inputs[k].sig));
  ok(`${s.name}: the relation gives the guest's public values`, H(verifySpend(s.witness)) === s.public_values);
}

console.log('\nwhat the relation refuses');
{
  const base = V.spends[0].witness;
  const t = (name, mut, m) => { const w = clone(base); mut(w); throws(name, () => verifySpend(w), m); };
  t('one signature byte', (w) => { w.inputs[0].sig = flipHex(w.inputs[0].sig, 1001); }, 'membership or signature');
  t('a signature for another body', (w) => { w.inputs[0].sig = V.spends[2].witness.inputs[0].sig; }, 'membership or signature');
  t('a wrong root', (w) => { w.root = flipHex(w.root, 5); }, 'membership');
  t('an output worth one more', (w) => { w.outputs[0].value = String(BigInt(w.outputs[0].value) + 1n); }, 'output opening');
  t('an input worth one more', (w) => { w.inputs[0].value = String(BigInt(w.inputs[0].value) + 1n); }, 'membership');
  t('a wrong nullifier key', (w) => { w.inputs[0].nk = flipHex(w.inputs[0].nk, 0); }, 'membership');
  t('a leaf index past 2^32', (w) => { w.inputs[0].leaf_index = String(BigInt(w.inputs[0].leaf_index) + (1n << 32n)); }, 'membership');
  t('a short path', (w) => { w.inputs[0].path.pop(); }, 'membership');
  t('a missing opening', (w) => { w.outputs.pop(); }, 'output count');
  t('trailing bytes', (w) => { w.body += '00'; }, 'trailing');
  t('the old generation\'s opcode', (w) => { w.body = '0x6d' + w.body.slice(4); }, 'opcode');
  const e = clone(V.spends[2].witness);
  e.outputs[0].blinding = flipHex(e.outputs[0].blinding, 3);
  throws('an exit opening that does not open', () => verifySpend(e), 'exit opening');
}

console.log('\nthe joint note (kind 2) of the hash-lock swap');
{
  const J = V.joint;
  const kb = J.key_b, kn = J.key_n;
  ok('each key\'s own authority', H(authWots(fromHex(kb.pub_seed), wotsKeygen(fromHex(kb.sk_seed), fromHex(kb.pub_seed)))) === kb.auth
    && H(authWots(fromHex(kn.pub_seed), wotsKeygen(fromHex(kn.sk_seed), fromHex(kn.pub_seed)))) === kn.auth);
  ok('a lock is plain SHA-256 of its preimage', H(hashLock(fromHex(J.x_n))) === J.lock_n && H(sha256(fromHex(J.x_b))) === J.lock_b);
  const auth = authJoint(fromHex(kb.auth), fromHex(J.lock_n), fromHex(kn.auth), fromHex(J.lock_b));
  ok('the joint authority: B\'s key with N\'s lock, then N\'s key with B\'s lock', H(auth) === J.auth);
  ok('the joint leaf', H(noteLeaf(ASSET, valueCommitment(BigInt(J.value), fromHex(J.blinding)), auth, nkTag(fromHex(J.nk)))) === J.leaf);
  ok('B\'s slot and N\'s slot open the same authority',
    H(inputAuth(fromHex(kb.auth), { slot: 0, preimage: fromHex(J.x_n), otherAuth: fromHex(kn.auth), otherLock: fromHex(J.lock_b) })) === J.auth
    && H(inputAuth(fromHex(kn.auth), { slot: 1, preimage: fromHex(J.x_b), otherAuth: fromHex(kb.auth), otherLock: fromHex(J.lock_n) })) === J.auth);

  const sweep = V.spends.find((s) => s.name === 'joint_sweep_slot0').witness;
  const recover = V.spends.find((s) => s.name === 'joint_recover_slot1').witness;
  ok('sweep and recovery spend one nullifier, so only one can land',
    H(decodeBody(fromHex(sweep.body)).nullifiers[0]) === H(decodeBody(fromHex(recover.body)).nullifiers[0]));
  const t = (name, base, mut, m) => { const w = clone(base); mut(w); throws(name, () => verifySpend(w), m); };
  t('B with its own preimage in its slot', sweep, (w) => { w.inputs[0].joint.preimage = J.x_b; }, 'membership');
  t('a preimage one bit off', sweep, (w) => { w.inputs[0].joint.preimage = flipHex(J.x_n, 63); }, 'membership');
  t('N\'s key with x_N in B\'s slot', recover, (w) => { w.inputs[0].joint = { slot: 0, preimage: J.x_n, other_auth: kn.auth, other_lock: J.lock_b }; }, 'membership');
  t('a slot that does not exist', sweep, (w) => { w.inputs[0].joint.slot = 2; }, 'joint slot');
  t('a joint note spent as kind 1', sweep, (w) => { delete w.inputs[0].joint; }, 'membership');
  t('a kind-1 note spent as joint', V.spends[0].witness, (w) => { w.inputs[0].joint = { slot: 0, preimage: J.x_n, other_auth: kn.auth, other_lock: J.lock_b }; }, 'membership');
}

console.log('\na hash-lock swap\'s joint note built from scratch in JS');
{
  const wallet = (s) => sha256(new TextEncoder().encode(s));
  const N = noteKeys(wallet('N'), 0), Nkey = noteKeys(wallet('N'), 1), Bkey = noteKeys(wallet('B'), 0), Bx = noteKeys(wallet('B'), 1);
  const lockN = hashLock(N.preimage), lockB = hashLock(Bx.preimage);
  // N funds: its plain note pays into the joint note; value, blinding and nk of the joint note are N's to pick and share
  const share = { value: 250_000n, blinding: noteKeys(wallet('N'), 2).blinding, nk: noteKeys(wallet('N'), 2).nk };
  const jointAuth = authJoint(Bkey.auth, lockN, Nkey.auth, lockB);
  const mine = note({ asset: ASSET, value: 250_000n, keys: N });
  const t0 = tree([sha256(Uint8Array.of(1)), mine.leaf]);
  const fund = buildSpend({ asset: ASSET, hAnchor: 930_001, tree: t0, inputs: [{ keys: N, value: 250_000n, index: 1 }],
    outputs: [{ value: share.value, blinding: share.blinding, auth: jointAuth, nkTag: nkTag(share.nk) }] });
  ok('N\'s funding spend verifies', H(verifySpend(fund.witness)) === H(publicValues(t0.root, fund.body)));
  // the joint note lands at index 2
  const jleaf = noteLeaf(ASSET, valueCommitment(share.value, share.blinding), jointAuth, nkTag(share.nk));
  { const o = decodeBody(fund.body).outputs[0]; ok('the funded output carries the joint authority, and B rebuilds its leaf from the shared opening and its own terms', H(o.auth) === H(jointAuth) && H(o.vc) === H(valueCommitment(share.value, share.blinding)) && H(jleaf) === H(noteLeaf(ASSET, o.vc, o.auth, o.nkTag))); }
  const t1 = tree([sha256(Uint8Array.of(1)), mine.leaf, jleaf]);
  const bOut = noteKeys(wallet('B'), 7), nOut = noteKeys(wallet('N'), 7);
  const sweep = buildSpend({ asset: ASSET, hAnchor: 930_010, tree: t1,
    inputs: [{ keys: { ...Bkey, blinding: share.blinding, nk: share.nk }, value: share.value, index: 2, joint: { slot: 0, preimage: N.preimage, otherAuth: Nkey.auth, otherLock: lockB } }],
    outputs: [{ value: share.value, blinding: bOut.blinding, auth: bOut.auth, nkTag: nkTag(bOut.nk) }] });
  ok('B sweeps with x_N once the redeem published it', H(verifySpend(sweep.witness)) === H(publicValues(t1.root, sweep.body)));
  const recover = buildSpend({ asset: ASSET, hAnchor: 930_020, tree: t1,
    inputs: [{ keys: { ...Nkey, blinding: share.blinding, nk: share.nk }, value: share.value, index: 2, joint: { slot: 1, preimage: Bx.preimage, otherAuth: Bkey.auth, otherLock: lockN } }],
    outputs: [{ value: share.value, blinding: nOut.blinding, auth: nOut.auth, nkTag: nkTag(nOut.nk) }] });
  ok('N recovers with x_B once the refund published it', H(verifySpend(recover.witness)) === H(publicValues(t1.root, recover.body)));
  ok('and the two are one nullifier', H(sweep.nullifiers[0]) === H(recover.nullifiers[0]));
  throws('B cannot sweep without x_N (using its own x_B)', () => verifySpend(buildSpend({ asset: ASSET, hAnchor: 930_010, tree: t1,
    inputs: [{ keys: { ...Bkey, blinding: share.blinding, nk: share.nk }, value: share.value, index: 2, joint: { slot: 0, preimage: Bx.preimage, otherAuth: Nkey.auth, otherLock: lockB } }],
    outputs: [{ value: share.value, blinding: bOut.blinding, auth: bOut.auth, nkTag: nkTag(bOut.nk) }] }).witness), 'membership');
  ok('preimages are recoverable from the wallet root', H(noteKeys(wallet('N'), 0).preimage) === H(N.preimage));
  if (process.env.PQ_POOL_WRITE_JS_JOINT) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(process.env.PQ_POOL_WRITE_JS_JOINT, JSON.stringify({ sweep: sweep.witness, recover: recover.witness,
      pv_sweep: H(publicValues(t1.root, sweep.body)), pv_recover: H(publicValues(t1.root, recover.body)) }));
  }
}

console.log('\na spend built from scratch in JS');
{
  const root = sha256(new TextEncoder().encode('a test wallet root'));
  const k = [0, 1, 2].map((i) => noteKeys(root, i));
  ok('note keys are deterministic from the root (recovery from keys only)', H(noteKeys(root, 1).skSeed) === H(k[1].skSeed) && H(noteKeys(root, 1).auth) === H(k[1].auth));
  ok('and distinct per counter', new Set(k.map((x) => H(x.pubSeed))).size === 3);
  const mine = [note({ asset: ASSET, value: 600_000n, keys: k[0] }), note({ asset: ASSET, value: 1_000n, keys: k[1] })];
  const others = Array.from({ length: 5 }, (_, i) => sha256(Uint8Array.of(i)));
  const leaves = [others[0], others[1], mine[0].leaf, others[2], mine[1].leaf, others[3], others[4]];
  const t = tree(leaves);
  ok('every path reaches the root', leaves.every((l, i) => H(rootFromPath(l, i, t.path(i))) === H(t.root)));
  const payee = noteKeys(sha256(new TextEncoder().encode('someone else')), 0);
  const exitBlind = sha256(new TextEncoder().encode('exit blinding'));
  const { cx, cy } = commitXY(200_000n, exitBlind);
  const built = buildSpend({
    asset: ASSET, hAnchor: 930_000, tree: t,
    inputs: [{ keys: k[0], value: 600_000n, index: 2 }, { keys: k[1], value: 1_000n, index: 4 }],
    outputs: [
      { value: 300_000n, blinding: payee.blinding, auth: payee.auth, nkTag: nkTag(payee.nk), memo: new Uint8Array(1153).fill(7) },
      { value: 101_000n, blinding: k[2].blinding, auth: k[2].auth, nkTag: nkTag(k[2].nk) },
    ],
    exit: { exitVout: 1, cx, cy, destSpkHash: sha256(Uint8Array.of(9)), value: 200_000n, blinding: exitBlind },
  });
  ok('a 2-in, 2-out spend with an exit and a hybrid-sized memo verifies', H(verifySpend(built.witness)) === H(publicValues(t.root, built.body)));
  ok('its body carries a 1,153-byte memo', decodeBody(built.body).outputs[0].memo.length === 1153);
  const short = clone(built.witness);
  short.outputs[1].value = '100999';
  throws('and the same spend one sat short of balance is refused', () => verifySpend(short), 'output opening');
  throws('a memo over the cap is refused by the encoder', () => encodeBody({
    asset: ASSET, hAnchor: 1, bind: NO_BIND, nullifiers: [new Uint8Array(32)],
    outputs: [{ vc: new Uint8Array(32), auth: new Uint8Array(32), nkTag: new Uint8Array(32), memo: new Uint8Array(MAX_MEMO + 1) }],
  }), 'memo too long');
  // the witness this test builds is written for the guest replay below
  if (process.env.PQ_POOL_WRITE_JS_WITNESS) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(process.env.PQ_POOL_WRITE_JS_WITNESS, JSON.stringify({ witness: built.witness, public_values: H(publicValues(t.root, built.body)) }));
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
