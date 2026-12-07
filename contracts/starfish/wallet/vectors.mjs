// The wallet's fixed vectors (src/tests.rs, `fixed_vectors`) worked out again with noble's secp256k1 and ML-KEM-768, the dapp's vendored
// copies, from the derivations in src/keys.rs and src/memo.rs: the keys of seed 07…07 and a memo of 123,456,789 to them with entropy
// 09…09. The owner key and the whole address need Poseidon2 over KoalaBear, which is not here. `node contracts/starfish/wallet/vectors.mjs`
import assert from 'node:assert';

const vendor = new URL('../../../dapp/vendor/', import.meta.url);
const { secp, sha256, hmac, concatBytes, bytesToHex } = await import(new URL('tacit-deps.min.js', vendor));
const { ml_kem768 } = await import(new URL('tacit-pq.min.js', vendor));

const te = new TextEncoder();
const prf = (key, label, ...parts) => hmac(sha256, key, concatBytes(te.encode(label), ...parts));
const prf64 = (key, label) => concatBytes(prf(key, label, Uint8Array.of(0)), prf(key, label, Uint8Array.of(1)));
const big = (b) => b.reduce((a, x) => (a << 8n) | BigInt(x), 0n);
const N = secp.CURVE.n;
const P = 0x7f000001n;
const scalar = (wide) => (big(wide) % (N - 1n)) + 1n;
const felts = (b, n) => Array.from({ length: n }, (_, i) => big(b.slice(8 * i, 8 * i + 8)) % P).join(' ');
const G = secp.ProjectivePoint.BASE;

const seed = new Uint8Array(32).fill(7);
const scanPub = G.multiply(scalar(prf64(seed, 'tacit-v2-scan'))).toRawBytes(true);
const kem = ml_kem768.keygen(prf64(seed, 'tacit-v2-kem'));
assert.equal(felts(prf64(seed, 'tacit-v2-spend-key'), 8), '114972297 679666205 2062615749 445999138 541355406 880564598 908948928 1737438543');
assert.equal(felts(prf64(seed, 'tacit-v2-bind-key'), 8), '1735529567 73867338 2110205090 931777025 565864425 1108492355 1272220913 1815691032');
assert.equal(bytesToHex(scanPub), '0349aeef329bbc7c14fdc0196e7bd03e5cc7091ad57e667b7e551a41e033e0f7e0');
assert.equal(bytesToHex(sha256(kem.publicKey)), 'c8d24b2ecc93fd0d604580a1dd786ab3f2b2a2189ec587c6ab65ec93b11bf4be');

const entropy = new Uint8Array(32).fill(9);
const e = scalar(prf64(entropy, 'tacit-v2-memo-eph'));
const epk = G.multiply(e).toRawBytes(true);
const ecdh = secp.ProjectivePoint.fromHex(scanPub).multiply(e).toRawBytes(true);
const { cipherText: ct, sharedSecret: kss } = ml_kem768.encapsulate(kem.publicKey, prf(entropy, 'tacit-v2-memo-kem'));
const s = sha256(concatBytes(te.encode('tacit-v2-shared-secret'), kss, ecdh, epk, scanPub, ct));
const value = new Uint8Array(8);
new DataView(value.buffer).setBigUint64(0, 123456789n);
const pad = prf(s, 'tacit-v2-memo-value');
const vct = value.map((b, i) => b ^ pad[i]);
const tail = prf(entropy, 'tacit-v2-memo-pad').slice(0, 7);
const tag = prf(s, 'tacit-v2-memo-tag', ct, epk, vct, tail).slice(0, 16);
const memo = concatBytes(ct, epk, vct, tag, tail);
assert.equal(memo.length, 1152);
assert.equal(bytesToHex(sha256(memo)), 'ba94c79957943bc37deda2b52029fcd42af850324c1b90ca8ae4e65d0da66cb6');
assert.equal(bytesToHex(s), 'b489e3b979e4169bb799880add27c00db7b7eb95d9386156a639ea50de07481d');
assert.equal(felts(prf64(s, 'tacit-v2-rho'), 6), '1313430864 898661114 750883697 1732845639 273322 523432557');
assert.equal(bytesToHex(ml_kem768.decapsulate(ct, kem.secretKey)), bytesToHex(kss));
console.log('the wallet vectors agree with noble');
