// Synthetic direct CETCH:0 shield fixture. Uses the long-history generator's etch opening,
// the pinned local Halo2 artifacts, and the canonical pool verifier. The raw carrier and proof
// are saved; no private mainnet material or trusted acceptance decision is used.
// Run: node tests/gen-m15-direct-issuance.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import { ripemd160 } from '../node_modules/@noble/hashes/ripemd160.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { makeConfidentialProver } from '../dapp/evm-confidential.js';
import { makeBtcShieldedPool } from '../dapp/btc-shielded-pool.js';
import { makeHalo2System } from '../dapp/btc-pool-halo2-prover.js';
import * as W from '../worker/src/btc-shielded-pool.js';
import { computeTxid, cat, varint } from './btc-mini.mjs';

const repo = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const join = xs => { const o = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of xs) { o.set(x, p); p += x.length; } return o; };
secp.etc.hmacSha256Sync = (key, ...m) => hmac(nobleSha256, key, join(m));
const sha256 = b => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const hex = b => Buffer.from(b).toString('hex');
const unhex = h => Uint8Array.from(Buffer.from(h, 'hex'));
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const display = b => hex(Buffer.from(b).reverse());
const prover = makeConfidentialProver({ secp, keccak256: keccak_256, sha256 });
const pool = makeBtcShieldedPool({ secp, keccak256: keccak_256, sha256, ripemd160, randomBytes: n => crypto.getRandomValues(new Uint8Array(n)) });
const fixture = readFileSync(`${repo}/contracts/sp1/confidential/fixtures/voa_long_history.txt`, 'utf8').trim().split('\n');
function revealTx(payload, prevTxid, prevVout) {
  const tapscript = cat([[0x20], Buffer.alloc(32), [0xac], [0x00, 0x63], [0x05], Buffer.from('TACIT'), [0x01, 0x01], [0x4d], u16(payload.length), payload, [0x68]]);
  const wit0 = cat([[0x03], [0x40], Buffer.alloc(0x40), varint(tapscript.length), tapscript, [0x21], Buffer.alloc(0x21, 0xc0)]);
  return cat([[0x02, 0, 0, 0], [0, 1], [1], prevTxid, u32(prevVout), [0], [0xfd, 0xff, 0xff, 0xff], [1], Buffer.alloc(8), [0], wit0, Buffer.alloc(4)]);
}
function carrierTx(payload, etchTxid) {
  const pushes = [];
  for (let p = 0; p < payload.length; p += 520) { const c = payload.subarray(p, p + 520); pushes.push([0x4d], u16(c.length), c); }
  const tapscript = cat([[0x20], Buffer.alloc(32, 1), [0xac], [0, 0x63], [0x05], Buffer.from('TACIT'), [1, 1], ...pushes, [0x68]]);
  const ins = [{ txid: sha256(new TextEncoder().encode('m154 commitment')), vout: 0 }, { txid: etchTxid, vout: 0 }];
  const wits = [cat([[3], [0x40], Buffer.alloc(0x40, 2), varint(tapscript.length), tapscript, [0x21], Buffer.alloc(0x21, 0xc0)]), cat([[1], [0x40], Buffer.alloc(0x40, 3)])];
  return cat([[2, 0, 0, 0], [0, 1], varint(ins.length), ...ins.map(i => cat([i.txid, u32(i.vout), [0], [0xfd, 0xff, 0xff, 0xff]])), [1], u64(546n), [1, 0x51], ...wits, Buffer.alloc(4)]);
}
const etchTx = revealTx(unhex(fixture[1]), Buffer.alloc(32), 0);
const etchTxid = computeTxid(etchTx);
const asset = sha256(cat([etchTxid, u32(0)]));
const c0 = prover.commit(1000n, 0x5151n);
const c0bytes = c0.toRawBytes(true);
if (!hex(unhex(fixture[1])).includes(hex(c0bytes))) throw new Error('etch commitment opening mismatch');
const pinDir = `${repo}/dapp/btc-pool/`;
const pin = JSON.parse(readFileSync(`${pinDir}pin.json`, 'utf8'));
const sys = makeHalo2System({ wasm: readFileSync(pinDir + pin.wasm), params: readFileSync(pinDir + pin.params), vk: readFileSync(pinDir + pin.vk), pinnedVkHash: pin.vk_hash, worker: null });
const wallet = pool.walletFromSeed(sha256(new TextEncoder().encode('m154 recipient')), 'mainnet');
const affine = c0.toAffine();
const built = pool.buildShieldEnvelope({ asset: hex(asset), inputs: [{ txid: display(etchTxid), vout: 0, value: 1000n, blinding: 0x5151n, Cx: affine.x.toString(16).padStart(64, '0'), Cy: affine.y.toString(16).padStart(64, '0') }], network: 'mainnet', recipientAddress: wallet.addressString, rPool: 0x7777n, rBjj: 0x5151n, e: 0x4141n, seedKey: sha256(new TextEncoder().encode('m154 boundary')), aux: sha256(new TextEncoder().encode('m154 kernel')) });
const start = performance.now();
const { payload } = await pool.prove(built, sys);
const provingSeconds = (performance.now() - start) / 1000;
const parsed = W.parseShield(payload);
const publics = pool.payloadPublics(payload).publics;
if (!sys.verify(publics, parsed.proof)) throw new Error('pinned Halo2 verifier refused generated proof');
const shieldTx = carrierTx(payload, etchTxid);
const shieldTxid = computeTxid(shieldTx);
const st = new W.BtcPoolState();
st.beginBlock(900258); st.endBlock();
st.beginBlock(900259);
const r = await st.acceptShield(parsed, { txid: display(shieldTxid), inputs: [{ txid: display(sha256(new TextEncoder().encode('m154 commitment'))), vout: 0 }, { txid: display(etchTxid), vout: 0 }], resolveInput: async (op, a) => op.txid === display(etchTxid) && op.vout === 0 && a === hex(asset) ? { cx: affine.x.toString(16).padStart(64, '0'), cy: affine.y.toString(16).padStart(64, '0') } : null, verifyProof: ({ proof, publics }) => sys.verify(publics, proof) });
if (!r.accepted) throw new Error(`canonical pool refused: ${r.reason}`);
st.endBlock();
const out = { kind: 'synthetic-direct-issuance-v1', etchTx: hex(etchTx), etchTxid: hex(etchTxid), asset: hex(asset), c0: hex(c0bytes), shieldTx: hex(shieldTx), shieldTxid: hex(shieldTxid), proofSha256: hex(sha256(parsed.proof)), canonical: { height: 900259, root: hex(st.tree.root()), leaves: st.tree.size, nullifiers: st.nullifiers.size, exits: st.exits.size } };
writeFileSync(`${repo}/contracts/sp1/confidential/fixtures/m15_direct_issuance.json`, JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify({ provingSeconds, pinnedProofVerified: true, canonical: out.canonical, asset: out.asset, etchTxid: out.etchTxid, proofSha256: out.proofSha256 }));
