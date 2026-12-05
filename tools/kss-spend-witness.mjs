#!/usr/bin/env node
// Builds the two pool spends of a key-share swap (DESIGN-btc-pool-native-peg.md §1.2) and prints one of
// them in the shape contracts/sp1/confidential/btc-pool-host reads on stdin, so the committed
// btc-pool-prover ELF can be run over a real swap:
//
//   node tools/kss-spend-witness.mjs --which funding | \
//     (cd contracts/sp1/confidential/btc-pool-host && PROVE_MODE=execute cargo run --release -q)
//
//   --which funding   N spends its note into the joint note, with change to itself   (§1.2 step 4)
//   --which sweep     the joint note is spent with both shares                        (§1.2 step 7)
//   --seed <hex>      every key, blinding and filler leaf comes from this seed; the default is fixed, so
//                     the bodies, roots and public values below are reproducible byte for byte
//   --expect          print what dapp/kss-pool.js says the guest must commit, and nothing else
//
// Nothing here is a wallet: the keys are derived from the seed for a reproducible run, never for custody.
import { sha256, concatBytes, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import * as pool from '../dapp/kss-pool.js';
import { shareKeypair, jointKey } from '../dapp/kss.js';

const arg = (name, dflt = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : dflt;
};
const which = arg('which', 'funding');
if (which !== 'funding' && which !== 'sweep') {
  console.error('kss-spend-witness: --which is funding or sweep');
  process.exit(2);
}
const SEED = pool.fromHex(arg('seed', '7ac17ecc01d2b7f3a9e5cf0b1d4a6e82f0b3c5d7e9a1b3c5d7e9f1a3b5c7d9e1'));
const te = new TextEncoder();
const kdf = (label, n = 0) => sha256(concatBytes(SEED, te.encode(label), Uint8Array.of(n)));
// A seeded scalar, redrawn if it falls outside (0, n) — which no label here ever does.
const scalar = (label) => { for (let n = 0; n < 8; n++) { try { return shareKeypair(kdf(label, n)); } catch {} } throw new Error('no scalar'); };

const ASSET = keccak_256(te.encode('txBTC'));
const H_ANCHOR = 924_000;
const IN_VALUE = 400_000n;         // the note N already holds
const V = 250_000n;                // the joint note, what B is buying
const CHANGE = IN_VALUE - V;

// §1.2 step 1: the four keys, and the nullifier key N picks for the joint note and shares with B
const N = scalar('pool-share-N'), B = scalar('pool-share-B');
const nk = pool.nkPubOf(kdf('joint-nk'));
const joint = jointKey(N.pub, B.pub);

// N's own note, sitting in a tree with other people's leaves around it
const own = (() => {
  const sk = scalar('note-in-sk'), onk = pool.nkPubOf(kdf('note-in-nk')), blinding = kdf('note-in-blind');
  const { cx, cy } = pool.commitXY(IN_VALUE, blinding);
  const leaf = pool.noteLeaf({ asset: ASSET, cx, cy, spendKey: sk.xonly, nkPub: onk.nkPub });
  return { sk, nk: onk, blinding, cx, cy, leaf, value: IN_VALUE };
})();
const filler = [0, 1, 2].map((i) => keccak_256(kdf('other-leaf', i)));
const leavesBefore = [filler[0], filler[1], own.leaf, filler[2]];
const OWN_INDEX = 2;
const treeBefore = pool.tree(leavesBefore);

// step 4: the joint note, paid to x(X_N + X_B), with change back to N
const jointNote = pool.jointNote({
  XN: N.pub, XB: B.pub, nkPub: nk.nkPub, asset: ASSET, v: V, blinding: kdf('joint-blind'),
  pkEph: scalar('joint-eph').pub, ctNote: concatBytes(kdf('joint-ct', 0), kdf('joint-ct', 1)).slice(0, pool.CT_NOTE_LEN),
});
const change = (() => {
  const sk = scalar('change-sk'), cnk = pool.nkPubOf(kdf('change-nk')), blinding = kdf('change-blind');
  const { cx, cy } = pool.commitXY(CHANGE, blinding);
  return { blinding, output: pool.output({ cx, cy, spendKey: sk.xonly, nkPub: cnk.nkPub, pkEph: scalar('change-eph').pub, ctNote: concatBytes(kdf('change-ct', 0), kdf('change-ct', 1)).slice(0, pool.CT_NOTE_LEN) }) };
})();
const fundingBody = pool.encodeBody({
  asset: ASSET, hAnchor: H_ANCHOR,
  nullifiers: [pool.nullifier({ leaf: own.leaf, nkNote: own.nk.nkNote, leafIndex: OWN_INDEX })],
  outputs: [jointNote.output, change.output],
});
const funding = {
  body: fundingBody, root: treeBefore.root,
  inputs: [{
    cx: own.cx, cy: own.cy, value: own.value, blinding: own.blinding, spendKey: own.sk.xonly,
    nkPub: own.nk.nkPub, nkNote: own.nk.nkNote, leafIndex: OWN_INDEX, path: treeBefore.path(OWN_INDEX),
    sig: pool.signSpend(fundingBody, own.sk.x),
  }],
  outputs: [{ value: V, blinding: kdf('joint-blind') }, { value: CHANGE, blinding: change.blinding }],
};

// the two leaves the funding spend appended, and the tree every later membership proof is against
const changeLeaf = pool.noteLeaf({ asset: ASSET, ...change.output });
const leavesAfter = [...leavesBefore, jointNote.leaf, changeLeaf];
const JOINT_INDEX = leavesBefore.length;
const treeAfter = pool.tree(leavesAfter);

// step 5: what B checks before it parts with the redeem pre-signature, against ITS OWN replay
const held = pool.checkJointNote({
  XN: N.pub, XB: B.pub, nkNote: nk.nkNote, asset: ASSET, v: V, blinding: kdf('joint-blind'),
  root: treeAfter.root, leafIndex: JOINT_INDEX, path: treeAfter.path(JOINT_INDEX), output: jointNote.output,
});

// step 7: whoever holds both shares sweeps it into a note of their own
const mine = (() => {
  const sk = scalar('sweep-sk'), snk = pool.nkPubOf(kdf('sweep-nk')), blinding = kdf('sweep-blind');
  const { cx, cy } = pool.commitXY(V, blinding);
  return { blinding, output: pool.output({ cx, cy, spendKey: sk.xonly, nkPub: snk.nkPub, pkEph: scalar('sweep-eph').pub, ctNote: concatBytes(kdf('sweep-ct', 0), kdf('sweep-ct', 1)).slice(0, pool.CT_NOTE_LEN) }) };
})();
const sweptSpend = pool.sweepJointNote({
  note: held, xN: N.x, xB: B.x, XN: N.pub, XB: B.pub, asset: ASSET, hAnchor: H_ANCHOR,
  outputs: [mine.output], openings: [{ value: V, blinding: mine.blinding }],
});
const sweep = { ...sweptSpend.witness, outputs: [{ value: V, blinding: mine.blinding }] };

// Both are replayed through the relation here, so this tool never emits a witness the guest would refuse.
const chosen = which === 'funding' ? funding : sweep;
const statement = pool.verifySpend(chosen);

const hx = (b) => '0x' + pool.toHex(b);
if (process.argv.includes('--expect')) {
  console.log(JSON.stringify({
    which, public_values: hx(statement.publicValues), root: hx(statement.root), body_hash: hx(statement.bodyHash),
    joint_spend_key: hx(joint.xonly), joint_leaf: hx(jointNote.leaf), joint_nullifier: hx(held.nf),
    root_before: hx(treeBefore.root), root_after: hx(treeAfter.root),
  }, null, 2));
  process.exit(0);
}
console.log(JSON.stringify({
  body: hx(chosen.body), root: hx(chosen.root),
  inputs: chosen.inputs.map((i) => ({
    cx: hx(i.cx), cy: hx(i.cy), value: String(i.value), blinding: hx(i.blinding), spend_key: hx(i.spendKey),
    nk_pub: hx(i.nkPub), nk_note: hx(i.nkNote), leaf_index: Number(i.leafIndex), path: i.path.map(hx), sig: hx(i.sig),
  })),
  outputs: chosen.outputs.map((o) => ({ value: String(o.value), blinding: hx(o.blinding) })),
}));
