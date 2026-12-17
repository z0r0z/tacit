pragma circom 2.1.6;

// Poseidon2 over the BLS12-381 scalar field, the HorizenLabs reference instances t = 3 and t = 4
// (S-box x^5, 4 full rounds, 56 partial rounds, 4 full rounds), following the reference's poseidon2.rs step for
// step. Compile with --prime bls12381. Constants: poseidon2_constants.circom (generated, tools/pool-v2/gen-poseidon2.mjs).
//
// The state lives in vars as linear combinations of signals; only S-box outputs are signals, so each S-box costs
// three constraints and the linear layers cost none: t = 3 is 240 constraints, t = 4 is 264.
//
//   H2(tag)(a, b)    = Poseidon2_t3([a, b, tag])[0]
//   H3(tag)(a, b, c) = Poseidon2_t4([a, b, c, tag])[0]

include "poseidon2_constants.circom";

template Poseidon2Perm3() {
    signal input in[3];
    signal output out[3];

    var RC[64][3] = P2_RC3();
    var s[3];
    for (var j = 0; j < 3; j++) s[j] = in[j];

    var NS = 8 * 3 + 56;
    signal x2[NS];
    signal x4[NS];
    signal x5[NS];
    var k = 0;
    var sum;

    // initial external layer: circ(2, 1, 1)
    sum = s[0] + s[1] + s[2];
    for (var j = 0; j < 3; j++) s[j] = s[j] + sum;

    for (var r = 0; r < 64; r++) {
        if (r < 4 || r >= 60) {
            for (var j = 0; j < 3; j++) {
                var a = s[j] + RC[r][j];
                x2[k] <== a * a;
                x4[k] <== x2[k] * x2[k];
                x5[k] <== x4[k] * a;
                s[j] = x5[k];
                k++;
            }
            sum = s[0] + s[1] + s[2];
            for (var j = 0; j < 3; j++) s[j] = s[j] + sum;
        } else {
            var a = s[0] + RC[r][0];
            x2[k] <== a * a;
            x4[k] <== x2[k] * x2[k];
            x5[k] <== x4[k] * a;
            s[0] = x5[k];
            k++;
            // internal: diag (2, 2, 3) + ones
            sum = s[0] + s[1] + s[2];
            s[0] = s[0] + sum;
            s[1] = s[1] + sum;
            s[2] = 2 * s[2] + sum;
        }
    }
    for (var j = 0; j < 3; j++) out[j] <== s[j];
}

template Poseidon2Perm4() {
    signal input in[4];
    signal output out[4];

    var RC[64][4] = P2_RC4();
    var D[4] = P2_DIAG4_M_1();
    var s[4];
    for (var j = 0; j < 4; j++) s[j] = in[j];

    var NS = 8 * 4 + 56;
    signal x2[NS];
    signal x4[NS];
    signal x5[NS];
    var k = 0;
    var sum;

    // initial external layer: the reference's matmul_m4
    {
        var t0 = s[0] + s[1];
        var t1 = s[2] + s[3];
        var t2 = 2 * s[1] + t1;
        var t3 = 2 * s[3] + t0;
        var t4 = 4 * t1 + t3;
        var t5 = 4 * t0 + t2;
        s[0] = t3 + t5;
        s[1] = t5;
        s[2] = t2 + t4;
        s[3] = t4;
    }
    for (var r = 0; r < 64; r++) {
        if (r < 4 || r >= 60) {
            for (var j = 0; j < 4; j++) {
                var a = s[j] + RC[r][j];
                x2[k] <== a * a;
                x4[k] <== x2[k] * x2[k];
                x5[k] <== x4[k] * a;
                s[j] = x5[k];
                k++;
            }
            {
                var t0 = s[0] + s[1];
                var t1 = s[2] + s[3];
                var t2 = 2 * s[1] + t1;
                var t3 = 2 * s[3] + t0;
                var t4 = 4 * t1 + t3;
                var t5 = 4 * t0 + t2;
                s[0] = t3 + t5;
                s[1] = t5;
                s[2] = t2 + t4;
                s[3] = t4;
            }
        } else {
            var a = s[0] + RC[r][0];
            x2[k] <== a * a;
            x4[k] <== x2[k] * x2[k];
            x5[k] <== x4[k] * a;
            s[0] = x5[k];
            k++;
            sum = s[0] + s[1] + s[2] + s[3];
            for (var j = 0; j < 4; j++) s[j] = s[j] * D[j] + sum;
        }
    }
    for (var j = 0; j < 4; j++) out[j] <== s[j];
}

template H2(tag) {
    signal input a;
    signal input b;
    signal output out;
    component p = Poseidon2Perm3();
    p.in[0] <== a;
    p.in[1] <== b;
    p.in[2] <== tag;
    out <== p.out[0];
}

template H3(tag) {
    signal input a;
    signal input b;
    signal input c;
    signal output out;
    component p = Poseidon2Perm4();
    p.in[0] <== a;
    p.in[1] <== b;
    p.in[2] <== c;
    p.in[3] <== tag;
    out <== p.out[0];
}
