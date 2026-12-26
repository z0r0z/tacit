// Synthetic canonical-pool reference for a direct shield of TAC CETCH:0. The resolver supplies
// the etch commitment from the fixture; Rust independently authenticates the etch and ancestry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as W from '../worker/src/btc-shielded-pool.js';
import { parseTx, txEnvelopes } from '../worker-relay/src/lib/btc-pool-chain.js';
import { makeHalo2System } from '../dapp/btc-pool-halo2-prover.js';
import { computeTxid } from './btc-mini.mjs';

const repo = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const f = JSON.parse(readFileSync(`${repo}/contracts/sp1/confidential/fixtures/m15_direct_issuance.json`, 'utf8'));
const bytes = s => Uint8Array.from(Buffer.from(s, 'hex'));
const hex = b => Buffer.from(b).toString('hex');
const sha256 = b => createHash('sha256').update(b).digest('hex');

test('pinned proof and canonical pool accept direct CETCH shield', async () => {
  const pinDir = `${repo}/dapp/btc-pool/`;
  const pin = JSON.parse(readFileSync(`${pinDir}pin.json`, 'utf8'));
  const sys = makeHalo2System({ wasm: readFileSync(pinDir + pin.wasm), params: readFileSync(pinDir + pin.params), vk: readFileSync(pinDir + pin.vk), pinnedVkHash: pin.vk_hash, worker: null });
  const tx = parseTx(bytes(f.shieldTx)).tx;
  const etchId = bytes(f.etchTxid);
  assert.equal(hex(computeTxid(bytes(f.etchTx))), f.etchTxid);
  assert.equal(hex(computeTxid(bytes(f.shieldTx))), f.shieldTxid);
  assert.equal(f.asset, sha256(Buffer.concat([etchId, Buffer.alloc(4)])));
  assert.equal(tx.vin[1].txid, hex(Buffer.from(etchId).reverse()));
  assert.equal(tx.vin[1].vout, 0);
  const envs = txEnvelopes(tx);
  const { items } = W.carrierPoolEnvelopes(envs);
  assert.equal(items.length, 1);
  const sh = W.parseShield(items[0].payload);
  assert.ok(sh);
  assert.equal(hex(sh.asset), f.asset);
  assert.equal(sha256(sh.proof), f.proofSha256);
  const commitment = W.pointFromCompressed(bytes(f.c0));
  assert.ok(commitment);
  const xy = W.pointXY(commitment);
  const st = new W.BtcPoolState();
  st.beginBlock(900258); st.endBlock();
  st.beginBlock(900259);
  let proofChecks = 0;
  const result = await st.acceptShield(sh, {
    txid: tx.txid, inputs: tx.vin,
    resolveInput: async (op, asset) => op.txid === tx.vin[1].txid && op.vout === 0 && asset === f.asset ? xy : null,
    verifyProof: ({ proof, publics }) => { proofChecks++; return sys.verify(publics, proof); },
  });
  assert.equal(result.accepted, true, result.reason);
  st.endBlock();
  assert.equal(proofChecks, 1);
  assert.deepEqual({ height: st.tip, root: hex(st.tree.root()), leaves: st.tree.size, nullifiers: st.nullifiers.size, exits: st.exits.size }, f.canonical);
});
