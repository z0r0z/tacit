pragma circom 2.1.6;

// Pool v2 spend relation over BLS12-381 Fr (compile with --prime bls12381): private transfer and exit, 2 inputs and
// 2 outputs. Design: /Users/z/praxis-notes/designs/confidential-pool-v2.md §3-§4. Deposits do not use this circuit:
// the contract builds a deposit's leaf itself (`shield`).
//
// Note model (tags in the hash's last lane, poseidon2.circom):
//
//   npk   = H2(NPK;   nk, 0)                 the owner key in an address; nk never leaves the wallet
//   inner = H2(INNER; npk, rho)              opaque on chain: shield takes it as given
//   leaf  = H3(LEAF;  asset, v, inner)       v < 2^64 units
//   nf    = H3(NF;    nk, leaf, index)       index = the leaf's position, < 2^32
//   node  = H2(NODE;  left, right)           depth-32 tree, empty leaf 0
//
// The owner part (npk, inner) is not frozen: it sits in OwnerInner below so it can change without touching the rest.
//
// Public inputs, in order: root, asset, nf[2], out[2], publicOut, extHash.
//   Σ in.v = Σ out.v + publicOut, every value < 2^64 and publicOut < 2^65 (the contract sets it to exit + fee, both
//   uint64, and binds both through extHash).
//   Input slot i is empty iff nf[i] = 0, and then carries value 0. A non-empty input with v = 0 skips membership
//   (a dummy that only publishes a nullifier). Output slot k is empty iff out[k] = 0, and then carries value 0.
//   The same note in both slots gives equal nullifiers: the circuit refuses it (two non-empty inputs must have
//   different nullifiers), and the contract refuses it too.
//   An output's inner is a private input: the sender computes it from the recipient's npk; a wrong one only burns
//   the sender's own value.
//   extHash (keccak of the transaction's public fields, mod R, computed by the contract) is only carried: squaring
//   it keeps it in the constraint system.
//
// BN254-specific circomlib gadgets (AliasCheck, Num2Bits_strict, CompConstant, Sign) must not be used here: their
// modulus is hard-coded. The few gadgets needed are written below for any field.

include "poseidon2.circom";

function TAG_NODE() { return 0; }
function TAG_NPK() { return 1; }
function TAG_INNER() { return 2; }
function TAG_LEAF() { return 3; }
function TAG_NF() { return 4; }

template Num2BitsAny(n) {
    signal input in;
    signal output out[n];
    var acc = 0;
    var e = 1;
    for (var i = 0; i < n; i++) {
        out[i] <-- (in >> i) & 1;
        out[i] * (out[i] - 1) === 0;
        acc += out[i] * e;
        e = e + e;
    }
    acc === in;
}

template IsZeroAny() {
    signal input in;
    signal output out;
    signal inv;
    inv <-- in != 0 ? 1 / in : 0;
    out <== -in * inv + 1;
    in * out === 0;
}

// Depth-`depth` membership: the root reached from `leaf` at `index` with siblings `path`.
template MerkleRootP2(depth) {
    signal input leaf;
    signal input index;
    signal input path[depth];
    signal output root;

    component bits = Num2BitsAny(depth);
    bits.in <== index;
    component h[depth];
    signal aux[depth];
    for (var i = 0; i < depth; i++) {
        var cur = i == 0 ? leaf : h[i - 1].out;
        // left = sel ? path : cur, right = sel ? cur : path
        aux[i] <== (path[i] - cur) * bits.out[i];
        h[i] = H2(TAG_NODE());
        h[i].a <== cur + aux[i];
        h[i].b <== path[i] - aux[i];
    }
    root <== h[depth - 1].out;
}

// The owner part of a note: npk from nk, then inner from npk and rho.
template OwnerInner() {
    signal input nk;
    signal input rho;
    signal output inner;
    component npk = H2(TAG_NPK());
    npk.a <== nk;
    npk.b <== 0;
    component inn = H2(TAG_INNER());
    inn.a <== npk.out;
    inn.b <== rho;
    inner <== inn.out;
}

template PoolV2Transact(depth, nIn, nOut) {
    // public
    signal input root;
    signal input asset;
    signal input nf[nIn];
    signal input out[nOut];
    signal input publicOut;
    signal input extHash;

    // private
    signal input inV[nIn];
    signal input inNk[nIn];
    signal input inRho[nIn];
    signal input inIndex[nIn];
    signal input inPath[nIn][depth];
    signal input outV[nOut];
    signal input outInner[nOut];

    component inEmpty[nIn];
    component inRange[nIn];
    component owner[nIn];
    component leaf[nIn];
    component tree[nIn];
    component vZero[nIn];
    component nfh[nIn];

    var sumIn = 0;
    for (var i = 0; i < nIn; i++) {
        inEmpty[i] = IsZeroAny();
        inEmpty[i].in <== nf[i];

        inRange[i] = Num2BitsAny(64);
        inRange[i].in <== inV[i];
        inV[i] * inEmpty[i].out === 0;

        owner[i] = OwnerInner();
        owner[i].nk <== inNk[i];
        owner[i].rho <== inRho[i];

        leaf[i] = H3(TAG_LEAF());
        leaf[i].a <== asset;
        leaf[i].b <== inV[i];
        leaf[i].c <== owner[i].inner;

        tree[i] = MerkleRootP2(depth);
        tree[i].leaf <== leaf[i].out;
        tree[i].index <== inIndex[i];
        for (var j = 0; j < depth; j++) tree[i].path[j] <== inPath[i][j];
        vZero[i] = IsZeroAny();
        vZero[i].in <== inV[i];
        (tree[i].root - root) * (1 - vZero[i].out) === 0;

        nfh[i] = H3(TAG_NF());
        nfh[i].a <== inNk[i];
        nfh[i].b <== leaf[i].out;
        nfh[i].c <== inIndex[i];
        (nfh[i].out - nf[i]) * (1 - inEmpty[i].out) === 0;

        sumIn += inV[i];
    }

    // Two non-empty inputs must have different nullifiers: one note cannot fill both slots (it would be counted
    // twice in the sum). A slot-0 nullifier of 0 is an empty slot, so nothing is required of the pair then.
    component nfSame[nIn][nIn];
    for (var i = 0; i < nIn; i++) {
        for (var j = i + 1; j < nIn; j++) {
            nfSame[i][j] = IsZeroAny();
            nfSame[i][j].in <== nf[i] - nf[j];
            nfSame[i][j].out * (1 - inEmpty[i].out) === 0;
        }
    }

    component outEmpty[nOut];
    component outRange[nOut];
    component outLeaf[nOut];
    var sumOut = 0;
    for (var k = 0; k < nOut; k++) {
        outEmpty[k] = IsZeroAny();
        outEmpty[k].in <== out[k];

        outRange[k] = Num2BitsAny(64);
        outRange[k].in <== outV[k];
        outV[k] * outEmpty[k].out === 0;

        outLeaf[k] = H3(TAG_LEAF());
        outLeaf[k].a <== asset;
        outLeaf[k].b <== outV[k];
        outLeaf[k].c <== outInner[k];
        (outLeaf[k].out - out[k]) * (1 - outEmpty[k].out) === 0;

        sumOut += outV[k];
    }

    component pubRange = Num2BitsAny(65);
    pubRange.in <== publicOut;

    sumIn === sumOut + publicOut;

    signal extHashSq;
    extHashSq <== extHash * extHash;
}

component main {public [root, asset, nf, out, publicOut, extHash]} = PoolV2Transact(32, 2, 2);
