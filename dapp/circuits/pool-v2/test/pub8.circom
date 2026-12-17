pragma circom 2.1.6;
// Test-only circuit with the pool's public-input count (8), for the EIP-2537 verifier tests (dev setup only).
template Pub8() {
    signal input x[8];
    signal input w;
    signal sq[8];
    var acc = 0;
    for (var i = 0; i < 8; i++) {
        sq[i] <== x[i] * x[i];
        acc += sq[i];
    }
    w * w === acc;
}
component main {public [x]} = Pub8();
