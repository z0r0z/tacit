#!/usr/bin/env node
// Parity vectors for btc-pool-fold (A1) and btc-pool-scan (A2): real proofs for the canonical rules the main fixture does
// not reach, built on fixtures/a1_pool_fold.json (its notes are recovered with the same seeded wallets).
//
//   node tests/gen-a1-parity.mjs > contracts/sp1/confidential/fixtures/a1_parity.json
//
// New envelopes (real Halo2-KZG proofs, boundaries, kernels):
//   XBW     carol spends her X1 note (200): bind (the carrier must spend B0), want (vout 0 pays ≥ 546 sats to X2's exit
//           script), a pool output of 100 and an exit of 100 at vout 1. Anchored at S2.
//   SCROSS  a shield that names another asset over the long history's last note (a TAC note).
//   SB, XB  a second asset B: a shield of a B note (outpoint OB) and a spend of it with an exit.
// Carriers built from existing envelopes:
//   M1  vin 0 XBW (want vout 0), vin 1 X2 (exit vout 0): X2's exit names an output XBW's want claimed.
//   M5  vin 0 X2, vin 1 XBW: the same conflict in the other order (exit first, then want).
//   M2  vin 0 a transparent 0x22 envelope (T's), vin 1 X2: an exit in a carrier whose vin 0 is a transparent op.
//   M3  vin 0 S2's shield, vin 1 X2's spend envelope: a shield carrier is read for its shield alone.
// Every world is replayed through the canonical JS state with the same carrier logic as the indexer
// (worker-relay/src/btc-pool-indexer.js): carrierPoolEnvelopes, a shield only on vin 0, claims per block. Each
// envelope's decision and reason is recorded; the Rust tests must reach the same decisions. Public data only.

import { readFileSync } from 'node:fs';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import { ripemd160 } from '../node_modules/@noble/hashes/ripemd160.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { createHash } from 'node:crypto';
import { makeConfidentialProver } from '../dapp/evm-confidential.js';
import { makeBtcShieldedPool } from '../dapp/btc-shielded-pool.js';
import { makeHalo2System } from '../dapp/btc-pool-halo2-prover.js';
import * as W from '../worker/src/btc-shielded-pool.js';
import { parseTx, txEnvelopes } from '../worker-relay/src/lib/btc-pool-chain.js';
import { computeTxid, cat, varint } from './btc-mini.mjs';

const _cat = (a) => { const t = a.reduce((s, x) => s + x.length, 0); const o = new Uint8Array(t); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
secp.etc.hmacSha256Sync = (key, ...m) => hmac(nobleSha256, key, _cat(m));
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const prover = makeConfidentialProver({ secp, keccak256: keccak_256, sha256 });
const pool = makeBtcShieldedPool({ secp, keccak256: keccak_256, sha256, ripemd160, randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)) });
const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (h) => Uint8Array.from(Buffer.from(String(h).replace(/^0x/, ''), 'hex'));
const be = (n, len = 32) => unhex(BigInt(n).toString(16).padStart(len * 2, '0'));
const u16le = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b; };
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const display = (internal) => hex(Buffer.from(internal).reverse());
const seed = (s) => sha256(new TextEncoder().encode('a1-pool-fold ' + s));
const spk = (tag) => cat([[0x51, 0x20], sha256(new TextEncoder().encode('exit ' + tag))]);
const say = (...a) => console.error(' ', ...a);

const F = JSON.parse(readFileSync(new URL('../contracts/sp1/confidential/fixtures/a1_pool_fold.json', import.meta.url), 'utf8'));
const blk = (n) => F.blocks.find((b) => b.name === n);
const asset = F.asset;
const D = new URL('../dapp/btc-pool/', import.meta.url).pathname;
const pin = JSON.parse(readFileSync(D + 'pin.json', 'utf8'));
const sys = makeHalo2System({ wasm: readFileSync(D + pin.wasm), params: readFileSync(D + pin.params), vk: readFileSync(D + pin.vk), pinnedVkHash: pin.vk_hash, worker: null });
const net = 'mainnet';
const [alice, bob, carol, dave, erin, frank, gina] = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'gina'].map((n) => pool.walletFromSeed(seed(n), net));

// ── carriers: vin 0 always a commit input; any input may carry an envelope in a script-path witness ──
function tapscript(payload) {
  const pushes = [];
  for (let p = 0; p < payload.length; p += 520) { const c = payload.subarray(p, p + 520); pushes.push([0x4d], u16le(c.length), c); }
  return cat([[0x20], Buffer.alloc(32, 1), [0xac], [0x00, 0x63], [0x05], Buffer.from('TACIT'), [0x01, 0x01], ...pushes, [0x68]]);
}
// carrier(tag, vin0Env, others, outs): vin 0 spends a commit output and reveals vin0Env; `others` are later inputs
// ({ txid, vout, env? }).
function carrier(tag, vin0Env, others, outs) {
  const all = [{ txid: sha256(new TextEncoder().encode('commit ' + tag)), vout: 0, env: vin0Env }, ...others];
  const wit = (env) => env ? cat([[0x03], [0x40], Buffer.alloc(0x40, 2), varint(tapscript(env).length), tapscript(env), [0x21], Buffer.alloc(0x21, 0xc0)]) : cat([[0x01], [0x40], Buffer.alloc(0x40, 3)]);
  return cat([[0x02, 0x00, 0x00, 0x00], [0x00, 0x01], varint(all.length),
    ...all.map((i) => cat([Buffer.from(i.txid), u32le(i.vout), [0x00], [0xfd, 0xff, 0xff, 0xff]])),
    varint(outs.length), ...outs.map((o) => cat([u64le(o.value), varint(o.spk.length), o.spk])),
    ...all.map((i) => wit(i.env)), Buffer.alloc(4)]);
}
const envOf = (txHex) => W.carrierPoolEnvelopes(txEnvelopes(parseTx(unhex(txHex)).tx)).items[0].payload;
const payload = Object.fromEntries(['S1', 'X1', 'S2', 'X2', 'S3'].map((n) => [n, envOf(blk(n).tx)]));
const tEnv = (() => { const tx = parseTx(unhex(blk('T').tx)).tx; return txEnvelopes(tx)[0].payload; })();

// ── the main fixture's tree and notes ──
const leaves = []; const rootAt = new Map(); const leafStart = {};
{
  const t = new W.PoseidonTree();
  for (const b of F.blocks) { if (b.kind === 'refused-spend') continue; leafStart[b.name] = t.size; for (const l of b.leaves) t.append(unhex(l)); rootAt.set(b.height, hex(t.root())); }
}
function treeOf(names, extra = []) {
  const t = new W.PoseidonTree();
  for (const n of names) for (const l of blk(n).leaves) t.append(unhex(l));
  for (const l of extra) t.append(unhex(l));
  return t;
}
// a full envelope's outputs in the scanner's format (the dapp parsers read a body without its proof)
const notesOf = (p) => { const e = W.parseEnvelope(p); return e.outputs.map((o) => ({ leaf: '0x' + hex(o.leaf), pkEph: '0x' + hex(o.pkEph), ctNote: '0x' + hex(o.ctNote), asset: hex(e.asset) })); };
const owned = (wallet, outs, start, tree) => pool.scan(wallet, outs.map((o, j) => ({ ...o, leafIndex: start + j })))
  .map((x) => ({ ...x, path: tree.rootAndPath(x.leafIndex).path.map((p) => '0x' + hex(p)) }));

// ── XBW ──
const B0 = { txid: sha256(new TextEncoder().encode('bind B0')), vout: 0 };
const s2Height = blk('S2').height;
const treeS2 = treeOf(['S1', 'X1', 'S2']);
const carolNotes = owned(carol, notesOf(payload.X1), leafStart.X1, treeS2);
if (carolNotes.length !== 1) throw new Error('carol note');
const xbw = pool.buildSpendBody({ asset, hAnchor: s2Height, root: '0x' + hex(treeS2.root()), inputs: carolNotes,
  outputs: [{ address: dave.addressString, value: 100n }], exit: { exitVout: 1, scriptPubKey: hex(spk('xbw')) },
  bind: { txid: display(B0.txid), vout: 0 }, want: { vout: 0, value: 546n, scriptPubKey: hex(spk('x2')) }, network: net });
const xbwP = (await pool.prove(xbw, sys)).payload;
say('XBW proved');

// ── SCROSS: another asset named over a TAC note ──
const lh = readFileSync(new URL('../contracts/sp1/confidential/fixtures/voa_long_history.txt', import.meta.url), 'utf8').trim().split('\n');
const lastR = 0x6262n + BigInt(Number(lh[0].split('=').pop()));
const s1In0 = blk('S1').inputs[0];
const lastC = secp.ProjectivePoint.fromHex(s1In0.commitment).toAffine();
const crossAsset = hex(sha256(new TextEncoder().encode('a1 cross asset')));
const scross = pool.buildShieldEnvelope({ asset: crossAsset, inputs: [{ txid: display(unhex(s1In0.txid)), vout: 0, value: 1000n, blinding: lastR, Cx: hex(be(lastC.x)), Cy: hex(be(lastC.y)) }],
  network: net, outputs: [{ address: frank.addressString, value: 1000n }], seedKey: seed('scross boundary') });
const scrossP = (await pool.prove(scross, sys)).payload;
say('SCROSS proved');

// ── SB, XB: a second asset ──
const assetB = hex(sha256(new TextEncoder().encode('a1 asset B')));
const OB = { txid: sha256(new TextEncoder().encode('asset B note')), vout: 0 };
const rB = 0x4242n, CB = prover.commit(400n, rB), CBa = CB.toAffine();
const sb = pool.buildShieldEnvelope({ asset: assetB, inputs: [{ txid: display(OB.txid), vout: 0, value: 400n, blinding: rB, Cx: hex(be(CBa.x)), Cy: hex(be(CBa.y)) }],
  network: net, outputs: [{ address: gina.addressString, value: 400n }], seedKey: seed('sb boundary') });
const sbP = (await pool.prove(sb, sys)).payload;
const SB_H = 900_266, XB_H = 900_267;
const mainNames = ['S1', 'X1', 'S2', 'X2', 'S3'];
const treeSB = treeOf(mainNames, notesOf(sbP).map((o) => o.leaf));
const ginaNotes = owned(gina, notesOf(sbP), treeOf(mainNames).size, treeSB);
const xb = pool.buildSpendBody({ asset: assetB, hAnchor: SB_H, root: '0x' + hex(treeSB.root()), inputs: ginaNotes, outputs: [], exit: { exitVout: 0, scriptPubKey: hex(spk('xb')) }, network: net });
const xbP = (await pool.prove(xb, sys)).payload;
say('SB, XB proved');

// ── carriers ──
const tx = {};
const tid = {};
function put(name, bytes) { tx[name] = bytes; tid[name] = computeTxid(bytes); }
put('XBW', carrier('xbw', xbwP, [{ ...B0 }], [{ value: 546n, spk: spk('x2') }, { value: 546n, spk: spk('xbw') }]));
put('SCROSS', carrier('scross', scrossP, [{ txid: unhex(s1In0.txid), vout: 0 }], [{ value: 546n, spk: spk('scross change') }]));
put('SB', carrier('sb', sbP, [{ ...OB }], [{ value: 546n, spk: spk('sb change') }]));
put('XB', carrier('xb', xbP, [], [{ value: 546n, spk: spk('xb') }]));
put('M1', carrier('m1', xbwP, [{ ...B0, env: payload.X2 }], [{ value: 546n, spk: spk('x2') }, { value: 546n, spk: spk('xbw') }]));
put('M5', carrier('m5', payload.X2, [{ ...B0, env: xbwP }], [{ value: 546n, spk: spk('x2') }, { value: 546n, spk: spk('xbw') }]));
put('M2', carrier('m2', tEnv, [{ txid: sha256(new TextEncoder().encode('m2 funding')), vout: 0, env: payload.X2 }], [{ value: 546n, spk: spk('x2') }]));
const x1Txid = unhex(blk('X1').txid);
put('M3', carrier('m3', payload.S2, [{ txid: x1Txid, vout: 1, env: payload.X2 }], [{ value: 546n, spk: spk('s2 change') }]));

// ── canonical replay ──
const mainTx = Object.fromEntries(F.blocks.map((b) => [b.name, unhex(b.tx)]));
const startH = F.poolStartHeight;
async function replay(world) {
  const st = new W.BtcPoolState();
  st.beginBlock(startH - 1); st.endBlock();
  const decisions = [];
  const byH = new Map(world.map(([n, h]) => [h, n]));
  const last = Math.max(...world.map(([, h]) => h));
  for (let h = startH; h <= last; h++) {
    st.beginBlock(h);
    const name = byH.get(h);
    if (name) {
      const raw = tx[name] ?? mainTx[name];
      const t = parseTx(raw).tx;
      const { vin0TacitOp, items } = W.carrierPoolEnvelopes(txEnvelopes(t));
      for (const env of items) {
        const parsed = W.parseEnvelope(env.payload);
        let res;
        if (!parsed) res = { accepted: false, reason: 'non-canonical envelope' };
        else if (parsed.kind === 'shield') {
          if (env.vin !== 0) res = { accepted: false, reason: 'T_BTC_SHIELD must ride vin[0]' };
          else res = await st.acceptShield(parsed, { txid: t.txid, inputs: t.vin, verifyProof: async ({ proof, publics }) => sys.verify(publics, proof instanceof Uint8Array ? proof : unhex(proof)),
            resolveInput: async (op, assetHex) => {
              const x = st.exits.get(`${op.txid}:${op.vout}`);
              if (x) return hex(x.asset) === assetHex ? { cx: x.cx, cy: x.cy } : null;
              // the indexer's resolver: a transparent note of exactly this asset, else null (refused)
              if (op.txid === display(unhex(s1In0.txid)) && op.vout === 0) return assetHex === asset ? { cx: be(lastC.x), cy: be(lastC.y) } : null;
              if (op.txid === display(OB.txid) && op.vout === 0) return assetHex === assetB ? { cx: be(CBa.x), cy: be(CBa.y) } : null;
              if (op.txid === display(unhex(blk('T').txid)) && op.vout === 0) { const c = secp.ProjectivePoint.fromHex(blk('T').outCommitment).toAffine(); return assetHex === asset ? { cx: be(c.x), cy: be(c.y) } : null; }
              return null;
            } });
        } else res = await st.acceptSpend(parsed, { txid: t.txid, inputs: t.vin, outputs: t.vout, vin0TacitOp, verifyProof: async ({ proof, publics }) => sys.verify(publics, proof instanceof Uint8Array ? proof : unhex(proof)) });
        decisions.push({ carrier: name, height: h, vin: env.vin, opcode: env.opcode, accepted: res.accepted, reason: res.reason ?? null });
      }
    }
    st.endBlock();
  }
  return { decisions, rootAfter: hex(st.tree.root()), leaves: st.tree.size };
}

const H = (n) => blk(n).height;
const worlds = {
  bindWant: [['S1', H('S1')], ['X1', H('X1')], ['S2', H('S2')], ['XBW', H('X2')]],
  wantThenExit: [['S1', H('S1')], ['X1', H('X1')], ['S2', H('S2')], ['M1', H('X2')]],
  exitThenWant: [['S1', H('S1')], ['X1', H('X1')], ['S2', H('S2')], ['M5', H('X2')]],
  vin0Transparent: [['S1', H('S1')], ['X1', H('X1')], ['S2', H('S2')], ['M2', H('X2')]],
  shieldCarrier: [['S1', H('S1')], ['X1', H('X1')], ['M3', H('S2')]],
  crossAsset: [['SCROSS', H('S1')]],
  secondAsset: [['S1', H('S1')], ['X1', H('X1')], ['S2', H('S2')], ['X2', H('X2')], ['T', H('T')], ['S3', H('S3')], ['SB', SB_H], ['XB', XB_H]],
};
const results = {};
for (const [k, wl] of Object.entries(worlds)) { results[k] = await replay(wl); say(k, results[k].decisions.filter((d) => !mainTx[d.carrier]).map((d) => `${d.carrier}/vin${d.vin}:${d.accepted ? 'accepted' : 'refused (' + d.reason + ')'}`).join(', ')); }

// The decisions this generator exists to pin down; a change in the canonical rules must show up here.
const want = {
  bindWant: [['XBW', 0, true]], wantThenExit: [['M1', 0, true], ['M1', 1, false]], exitThenWant: [['M5', 0, true], ['M5', 1, false]],
  vin0Transparent: [['M2', 1, false]], shieldCarrier: [['M3', 0, true]], crossAsset: [['SCROSS', 0, false]], secondAsset: [['SB', 0, true], ['XB', 0, true]],
};
for (const [k, list] of Object.entries(want)) for (const [c, vin, ok] of list) {
  const d = results[k].decisions.find((x) => x.carrier === c && x.vin === vin);
  if (!d || d.accepted !== ok) throw new Error(`${k}: ${c} vin ${vin} expected ${ok ? 'accepted' : 'refused'}, got ${JSON.stringify(d)}`);
}
if (results.shieldCarrier.decisions.some((d) => d.carrier === 'M3' && d.vin === 1)) throw new Error('M3: the spend on vin 1 must not be read');

const pub = (p, root) => pool.payloadPublics(p, root ? { root: '0x' + root } : undefined).publics;
process.stdout.write(JSON.stringify({
  note: 'A1/A2 parity fixture: tests/gen-a1-parity.mjs over fixtures/a1_pool_fold.json. Real proofs; canonical JS replay decisions per world. Public data only.',
  asset, assetB, crossAsset,
  b0: { txid: hex(B0.txid), vout: 0 }, ob: { txid: hex(OB.txid), vout: 0, commitment: hex(CB.toRawBytes(true)) },
  carriers: Object.fromEntries(Object.keys(tx).map((n) => [n, { tx: hex(tx[n]), txid: hex(tid[n]) }])),
  envelopes: {
    XBW: { hAnchor: s2Height, nullifiers: xbw.nullifiers.map((x) => x.replace(/^0x/, '')), exit: { vout: 1, commitment: xbw.exit.cSecp.replace(/^0x/, '') }, publics: pub(xbwP, hex(treeS2.root())) },
    SCROSS: { inputs: [{ txid: s1In0.txid, vout: 0, commitment: s1In0.commitment }] },
    SB: { inputs: [{ txid: hex(OB.txid), vout: 0, commitment: hex(CB.toRawBytes(true)) }], leaves: notesOf(sbP).map((o) => o.leaf.replace(/^0x/, '')), publics: pub(sbP) },
    XB: { hAnchor: SB_H, nullifiers: xb.nullifiers.map((x) => x.replace(/^0x/, '')), exit: { vout: 0, commitment: xb.exit.cSecp.replace(/^0x/, '') }, publics: pub(xbP, hex(treeSB.root())) },
  },
  heights: { SB: SB_H, XB: XB_H },
  worlds: Object.fromEntries(Object.entries(worlds).map(([k, wl]) => [k, { blocks: wl, ...results[k] }])),
}, null, 1) + '\n');
