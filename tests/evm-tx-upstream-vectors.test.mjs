// dapp/evm-tx.js against Ethereum's own EIP-1559 transaction tests (ethereum/tests TransactionTests/ttEIP1559, at the commit the fixture
// names; tests/fixtures/eth-tests-tteip1559.json holds each file whole, with the sha256 of the file as published). tests/evm-tx.mjs checks
// the signer against itself; these bytes were made by other clients.
//
// Each vector is one signed type-2 transaction. Its fields go to signEip1559 with a signer that hands back the vector's own signature and keeps
// the hash it was asked to sign. Then:
//   - canonically encoded vectors (all but the two with a leading zero): the raw bytes are the vector's byte for byte, and the id is their
//     keccak256 (the fixture's hash where a fork accepts the transaction);
//   - the vector a fork accepts: the hash the signer was handed recovers the sender the fixture names (so it is the hash a node checks);
//   - the two vectors that a node refuses for a leading zero in a fee (RLP_LEADING_ZEROS_*): the encoder writes the same values without the
//     zero, never the refused bytes.
// The other refused vectors are canonical bytes whose values a node refuses (a fee over 256 bits, a fee times the gas limit over 256 bits, a
// tip over the fee cap): the encoder writes what it is given, and bounding the values is its caller's work.
//
// Run: node --test tests/evm-tx-upstream-vectors.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { makeEvmTx } from '../dapp/evm-tx.js';

const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/eth-tests-tteip1559.json', import.meta.url), 'utf8'));
const bytes = (h) => Uint8Array.from(Buffer.from(String(h).replace(/^0x/, ''), 'hex'));
const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const big = (b) => (b.length ? BigInt(hex(b)) : 0n);

// RLP, enough for a type-2 transaction: byte strings and lists, long forms included
function decode(b, i = 0) {
  const p = b[i];
  if (p < 0x80) return [b.subarray(i, i + 1), i + 1];
  if (p < 0xb8) return [b.subarray(i + 1, i + 1 + p - 0x80), i + 1 + p - 0x80];
  if (p < 0xc0) { const ll = p - 0xb7, len = Number(big(b.subarray(i + 1, i + 1 + ll))), s = i + 1 + ll; return [b.subarray(s, s + len), s + len]; }
  const ll = p < 0xf8 ? 0 : p - 0xf7, len = p < 0xf8 ? p - 0xc0 : Number(big(b.subarray(i + 1, i + 1 + ll))), s = i + 1 + ll, items = [];
  for (let j = s; j < s + len;) { const [x, k] = decode(b, j); items.push(x); j = k; }
  return [items, s + len];
}
const fieldsOf = (raw) => {
  const b = bytes(raw);
  assert.equal(b[0], 2, 'a type-2 transaction');
  const [f, end] = decode(b, 1);
  assert.equal(end, b.length);
  assert.equal(f.length, 12, '[chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit, to, value, data, accessList, yParity, r, s]');
  return f;
};
const INTS = [0, 1, 2, 3, 4, 6, 9, 10, 11];
const canonical = (f) => INTS.every((i) => f[i].length === 0 || f[i][0] !== 0);

const vectors = Object.entries(FIXTURE.files).flatMap(([file, { vectors: v }]) => Object.entries(v).map(([name, t]) => ({ file, name, ...t })));

/// signEip1559 on a vector's fields, signed with the vector's own signature; → its answer and the hash it was asked to sign
function rebuild(f) {
  let asked = null;
  const signer = { sign: (h) => { asked = h; return { r: big(f[10]), s: big(f[11]), recovery: Number(big(f[9])) }; } };
  const tx = {
    chainId: big(f[0]), nonce: big(f[1]), maxPriorityFeePerGas: big(f[2]), maxFeePerGas: big(f[3]), gasLimit: big(f[4]),
    to: hex(f[5]), value: big(f[6]), data: hex(f[7]),
  };
  const out = makeEvmTx({ secp: signer, keccak256: keccak_256 }).signEip1559(tx, '0x' + '01'.repeat(32));
  return { out, asked };
}

test('the fixture is the nine ttEIP1559 files, each type 2 with an empty access list', () => {
  assert.equal(FIXTURE.source.commit, 'c67e485ff8b5be9abc8ad15345ec21aa22e290d9');
  assert.equal(Object.keys(FIXTURE.files).length, 9);
  assert.equal(vectors.length, 9);
  for (const v of vectors) assert.deepEqual(fieldsOf(v.txbytes)[8], [], v.file);
});

test('a canonically encoded vector is rebuilt byte for byte, and its id is the keccak256 of those bytes', () => {
  let n = 0;
  for (const v of vectors) {
    const f = fieldsOf(v.txbytes);
    if (!canonical(f)) continue;
    const { out } = rebuild(f);
    assert.equal(out.raw, v.txbytes.toLowerCase(), v.file);
    assert.equal(out.txHash, hex(keccak_256(bytes(v.txbytes))), v.file);
    for (const r of Object.values(v.result)) if (r.hash) assert.equal(out.txHash, r.hash.toLowerCase(), `${v.file}: the fixture's id`);
    n++;
  }
  assert.equal(n, 7);
});

test('the vector a fork accepts: the hash the signer is handed recovers the sender the fixture names', () => {
  const ok = vectors.filter((v) => Object.values(v.result).some((r) => r.sender));
  assert.equal(ok.length, 1);
  for (const v of ok) {
    const f = fieldsOf(v.txbytes);
    const { asked, out } = rebuild(f);
    assert.equal(hex(asked), out.hash);
    const sig = new secp.Signature(big(f[10]), big(f[11]), Number(big(f[9])));
    const pub = sig.recoverPublicKey(asked).toRawBytes(false);
    const from = hex(keccak_256(pub.subarray(1)).subarray(12));
    const senders = new Set(Object.values(v.result).filter((r) => r.sender).map((r) => r.sender.toLowerCase()));
    assert.deepEqual([...senders], [from], v.file);
    // and a node's signing hash is keccak256(0x02 ‖ rlp of the first nine fields), as the encoder's own rlp writes them
    const { rlp } = makeEvmTx({ secp, keccak256: keccak_256 });
    assert.equal(hex(asked), hex(keccak_256(Uint8Array.from([2, ...rlp(f.slice(0, 9))]))));
  }
});

test('a fee written with a leading zero, which a node refuses, comes out without it', () => {
  const zero = vectors.filter((v) => Object.values(v.result).some((r) => /RLP_LEADING_ZEROS/.test(r.exception || '')));
  assert.equal(zero.length, 2);
  for (const v of zero) {
    const f = fieldsOf(v.txbytes);
    assert.equal(canonical(f), false, v.file);
    const { out } = rebuild(f);
    assert.notEqual(out.raw, v.txbytes.toLowerCase(), v.file);
    const g = fieldsOf(out.raw);
    assert.equal(canonical(g), true, v.file);
    for (const i of INTS) assert.equal(big(g[i]), big(f[i]), `${v.file}: field ${i} keeps its value`);
  }
});
