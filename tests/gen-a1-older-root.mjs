#!/usr/bin/env node
// A separate, valid spend of Bob's S1 note. It appends a pool note before the existing X1 spends
// Alice's note. X1 remains anchored at S1's older root, so the fold must use R[h_anchor].
// The output fixture contains public transaction and proof data only.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import { ripemd160 } from '../node_modules/@noble/hashes/ripemd160.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { makeBtcShieldedPool } from '../dapp/btc-shielded-pool.js';
import { makeHalo2System } from '../dapp/btc-pool-halo2-prover.js';
import { parseTx, txEnvelope } from '../worker-relay/src/lib/btc-pool-chain.js';
import * as W from '../worker/src/btc-shielded-pool.js';
import { computeTxid, cat, varint } from './btc-mini.mjs';

const join = (a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
secp.etc.hmacSha256Sync = (key, ...m) => hmac(nobleSha256, key, join(m));
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (h) => Uint8Array.from(Buffer.from(String(h).replace(/^0x/, ''), 'hex'));
const seed = (s) => sha256(new TextEncoder().encode('a1-pool-fold ' + s));
const u16le = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const spk = (tag) => cat([[0x51, 0x20], sha256(new TextEncoder().encode('exit ' + tag))]);

function carrierTx(payload, tag, outputs) {
  const pushes = [];
  for (let p = 0; p < payload.length; p += 520) {
    const c = payload.subarray(p, p + 520);
    pushes.push([0x4d], u16le(c.length), c);
  }
  const script = cat([[0x20], Buffer.alloc(32, 1), [0xac], [0x00, 0x63], [0x05], Buffer.from('TACIT'), [0x01, 0x01], ...pushes, [0x68]]);
  const prev = sha256(new TextEncoder().encode('commit ' + tag));
  const witness = cat([[0x03], [0x40], Buffer.alloc(0x40, 2), varint(script.length), script, [0x21], Buffer.alloc(0x21, 0xc0)]);
  return cat([[0x02, 0x00, 0x00, 0x00], [0x00, 0x01], [0x01], prev, u32le(0), [0x00], [0xfd, 0xff, 0xff, 0xff],
    varint(outputs.length), ...outputs.map((o) => cat([u64le(o.value), varint(o.spk.length), o.spk])), witness, Buffer.alloc(4)]);
}

const fixture = JSON.parse(readFileSync(new URL('../contracts/sp1/confidential/fixtures/a1_pool_fold.json', import.meta.url), 'utf8'));
const s1 = fixture.blocks.find((b) => b.name === 'S1');
const env = txEnvelope(parseTx(unhex(s1.tx)).tx)?.payload;
const parsed = W.parseShield(env);
if (!parsed) throw new Error('S1 shield envelope');
const tree = new W.PoseidonTree();
for (const l of s1.leaves) tree.append(unhex(l));
if (hex(tree.root()) !== s1.rootAfter) throw new Error('S1 root mismatch');

const pool = makeBtcShieldedPool({ secp, keccak256: keccak_256, sha256, ripemd160, randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)) });
const bob = pool.walletFromSeed(seed('bob'), 'mainnet');
const erin = pool.walletFromSeed(seed('erin'), 'mainnet');
const owned = pool.scan(bob, parsed.outputs.map((n, leafIndex) => ({ ...n, asset: fixture.asset, leafIndex })));
if (owned.length !== 1) throw new Error(`Bob owns ${owned.length} S1 notes, expected 1`);
const note = { ...owned[0], path: tree.rootAndPath(owned[0].leafIndex).path.map((p) => '0x' + hex(p)) };
const body = pool.buildSpendBody({ asset: fixture.asset, hAnchor: s1.height, root: '0x' + s1.rootAfter,
  inputs: [note], outputs: [{ address: erin.addressString, value: 100n }],
  exit: { exitVout: 0, scriptPubKey: hex(spk('xearly')) }, network: 'mainnet' });

const dapp = new URL('../dapp/btc-pool/', import.meta.url).pathname;
const pin = JSON.parse(readFileSync(dapp + 'pin.json', 'utf8'));
const sys = makeHalo2System({ wasm: readFileSync(dapp + pin.wasm), params: readFileSync(dapp + pin.params),
  vk: readFileSync(dapp + pin.vk), pinnedVkHash: pin.vk_hash, worker: null });
const payload = (await pool.prove(body, sys)).payload;
const publics = pool.payloadPublics(payload, { root: '0x' + s1.rootAfter }).publics;
const x = W.parseSpend(payload);
if (!x || !await sys.verify(publics, x.proof)) throw new Error('early spend proof does not verify');
const tx = carrierTx(payload, 'xearly', [{ value: 546n, spk: spk('xearly') }]);
if (!x || x.hAnchor !== s1.height || x.outputs.length !== 1) throw new Error('early spend shape');
process.stdout.write(JSON.stringify({ name: 'Xearly', kind: 'alternate-valid-spend', height: s1.height + 1,
  hAnchor: s1.height, tx: hex(tx), txid: hex(computeTxid(tx)), nullifiers: body.nullifiers.map((n) => n.replace(/^0x/, '')),
  exit: { vout: 0, commitment: body.exit.cSecp.replace(/^0x/, '') }, rootBefore: s1.rootAfter,
  note: 'Bob spends an S1 note independently of X1; the one pool output changes the root before X1.' }, null, 1) + '\n');
