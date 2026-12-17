// Shielded-TAC (private-eth) votes count once per holder: the holder_pubkey prefix byte must be 0x02/0x03, a vote is keyed on
// the x-only key (the part the signature and the note owner bind), and two vote records that share a note count once.
// Same harness as tests/governance-evm.test.mjs: real pool primitives, real BP+ proof, real BIP-340 signature.

import test from 'node:test';
import assert from 'node:assert/strict';

import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { hexToBytes, bytesToHex, concatBytes } from '@noble/hashes/utils';

import { H as PEDERSEN_H, ZERO as PEDERSEN_ZERO, bpRangeAggProve, bpRangeAggVerify, modN } from './bulletproofs.mjs';
import { signSchnorr, verifySchnorr } from './composition.mjs';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { decodeCeremonyEligibilityEnvelope, CANONICAL_TAC_ASSET_ID_HEX } from '../worker/src/index.js';
import { buildGovernance, GOV_TIERS, govVoteScopeId } from '../worker/src/governance.js';

const TAC = 100_000_000n;
const enc = (s) => new TextEncoder().encode(s);
const GOV_EVM_DOMAIN = enc('tacit-governance-evm-weight-v1');
const u64LE = (n) => { const b = new Uint8Array(8); let v = BigInt(n); for (let i = 0; i < 8; i++) { b[i] = Number(v & 0xffn); v >>= 8n; } return b; };
const u32LE = (n) => { const b = new Uint8Array(4); let v = (n | 0) >>> 0; for (let i = 0; i < 4; i++) { b[i] = v & 0xff; v >>>= 8; } return b; };
const u16LE = (n) => new Uint8Array([n & 0xff, (n >> 8) & 0xff]);

const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
const POOL_ADDR = '0x00000000000000000000000000000000000c0ffe';
const SEL_ROOT = bytesToHex(keccak_256(enc('currentRoot()'))).slice(0, 8);
const SEL_NULL = bytesToHex(keccak_256(enc('nullifierSpent(bytes32)'))).slice(0, 8);

const holderPriv = sha256(enc('gov-evm-holder'));
const holderPub = secp.ProjectivePoint.BASE.multiply(BigInt('0x' + bytesToHex(holderPriv))).toRawBytes(true);
const ownerHex = bytesToHex(holderPub.slice(1)); // x-only = the note owner

// Build a one-note cTAC tree and the EVM weight envelope over it.
function buildEvmEnv({ value, scopeId, tier, asset = CANONICAL_TAC_ASSET_ID_HEX, badOwner = false, spent = false, prefix = null }) {
  const blinding = modN(BigInt('0x' + bytesToHex(sha256(enc('blind' + value)))));
  const { cx, cy } = pool.commitXY(value, blinding);
  const owner = badOwner ? '0x' + 'ab'.repeat(32) : '0x' + ownerHex;
  const leaf = pool.leaf('0x' + asset, cx, cy, owner);
  const T = new pool.Tree();
  const idx = T.insert(leaf);
  const { root, path } = T.rootAndPath(idx);

  const { proof } = bpRangeAggProve([value - tier], [blinding]);
  const attestation = concatBytes(new Uint8Array([0x00]), u64LE(tier), u16LE(proof.length), proof);
  const noteBytes = concatBytes(
    hexToBytes(cx.replace(/^0x/, '')), hexToBytes(cy.replace(/^0x/, '')),
    hexToBytes(owner.replace(/^0x/, '')), u32LE(idx),
    ...path.map((p) => hexToBytes(p.replace(/^0x/, ''))),
  );
  const preceding = concatBytes(
    scopeId, hexToBytes(asset), prefix === null ? holderPub : concatBytes(new Uint8Array([prefix]), holderPub.slice(1)), hexToBytes(root.replace(/^0x/, '')),
    new Uint8Array([1]), noteBytes, u16LE(attestation.length), attestation,
  );
  const sig = signSchnorr(sha256(concatBytes(GOV_EVM_DOMAIN, preceding)), holderPriv);
  return { hex: bytesToHex(concatBytes(preceding, sig)), root, nul: pool.nullifier(cx, cy), spent };
}

function kv() {
  const m = new Map();
  return {
    _m: m,
    async get(k, t) { const v = m.get(k); if (v === undefined) return null; return t === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : String(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix, limit } = {}) { return { keys: [...m.keys()].filter((k) => !prefix || k.startsWith(prefix)).slice(0, limit || 1000).map((name) => ({ name })), list_complete: true }; },
  };
}

let _spentNow = false;
let _leafAt = 1; const leafReads = [];
let _spentAtSnap = false; // null = the archive read fails
const storageReads = [];
const env = { REGISTRY_KV: kv(), UPLOAD_KV: kv(), PINATA_JWT: 'x', DAILY_LIMIT: '100' };
const gov = buildGovernance({
  jsonResponse: (obj, status = 200) => ({ status, body: obj }),
  safeInt: (v, fb) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : fb; },
  sha256, concatBytes, bytesToHex, hexToBytes,
  secp, PEDERSEN_H, PEDERSEN_ZERO,
  verifySchnorr, decodeCeremonyEligibilityEnvelope, bpRangeAggVerify,
  commitmentForUtxo: async () => { throw new Error('btc path not used'); },
  apiJson: async () => ({}), chainOutspendProbe: async () => ({ spent: false }),
  fetchTipHeight: async () => 1000, hash160: (b) => b,
  ethCall: async (_net, _to, data) => {
    const sel = data.replace(/^0x/, '').slice(0, 8);
    if (sel === SEL_ROOT) return '0x' + _curRoot;
    return null;
  },
  // nullifierSpent's getter was internalized → read by storage slot (keccak256(ν ‖ uint256(70))).
  // A block tag asks for the state AT the snapshot (the archive read): `_spentAtSnap` there, `_spentNow` at latest.
  ethGetStorageAt: async (_net, _to, _slot, tag) => {
    storageReads.push(tag || 'latest');
    const spent = tag && tag !== 'latest' ? _spentAtSnap : _spentNow;
    return spent === null ? null : (spent ? '0x' + '0'.repeat(63) + '1' : '0x' + '0'.repeat(64));
  },
  // nextLeafIndex() at a block tag: `_leafAt` (null = no archive answer)
  ethCallAt: async (_env, _net, _to, data, tag) => { leafReads.push(tag); return _leafAt === null ? null : '0x' + BigInt(_leafAt).toString(16).padStart(64, '0'); },
  keccak256: keccak_256,
  pinFileToIpfs: async () => ({ cid: 'bafyfake' }), filebaseConfigured: () => true,
  CANONICAL_TAC_ASSET_ID_HEX,
  evmPool: pool,
  confidentialPoolAddrFor: () => POOL_ADDR,
});

let _curRoot = '00'.repeat(32);
const NET = 'mainnet';
const mkReq = (body) => ({ method: 'POST', headers: { get: () => null }, json: async () => body });
const mkUrl = (p) => new URL('https://w' + p);

// Seed a proposal directly in KV (the BTC create path is covered elsewhere).
const idHex = bytesToHex(sha256(enc('evm-proposal')));
function seedProposal(extra = {}) {
  env.REGISTRY_KV._m.set(`gov:p:${NET}:${idHex}`, JSON.stringify({
    schema: 'tacit-governance-proposal-v1', id: idHex, network: NET, title: 'EVM probe',
    body: '', choices: ['Yes', 'No'], category: 'general', snapshot_height: 0,
    voting_ends_at: Math.floor(Date.now() / 1000) + 86400, quorum: '0', proposer_pubkey: bytesToHex(holderPub),
    created_at: Math.floor(Date.now() / 1000), tally: { totals: ['0', '0'], voters: 0, total_weight: '0', public_voters: 0, private_voters: 0 }, finalized: false,
    ...extra,
  }));
}


const vote = (e, choice = 0) => gov.handle(mkReq({ kind: 'private-eth', choice, weight_envelope: e.hex }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
const voteKeys = () => [...env.REGISTRY_KV._m.keys()].filter((k) => k.startsWith(`gov:v:${NET}:${idHex}:`));
const clearVotes = () => { for (const k of voteKeys()) env.REGISTRY_KV._m.delete(k); };
const realPrefix = holderPub[0], otherPrefix = holderPub[0] === 2 ? 3 : 2;

test('a holder_pubkey prefix other than 0x02/0x03 is refused', async () => {
  seedProposal(); clearVotes(); _spentNow = false;
  for (const prefix of [0x00, 0x04, 0x05, 0xff]) {
    const e = buildEvmEnv({ value: 500n * TAC, scopeId: govVoteScopeId(idHex, 0), tier: GOV_TIERS[1], prefix });
    _curRoot = e.root.replace(/^0x/, '');
    const res = await vote(e);
    assert.equal(res.status, 400, `prefix ${prefix}: ${JSON.stringify(res.body)}`);
    assert.match(res.body.error, /compressed key/);
  }
  assert.equal(voteKeys().length, 0);
});

test('the same holder with the other prefix byte replaces its vote instead of adding one', async () => {
  seedProposal(); clearVotes(); _spentNow = false;
  const a = buildEvmEnv({ value: 500n * TAC, scopeId: govVoteScopeId(idHex, 0), tier: GOV_TIERS[1], prefix: realPrefix });
  _curRoot = a.root.replace(/^0x/, '');
  assert.equal((await vote(a)).status, 200);
  const b = buildEvmEnv({ value: 500n * TAC, scopeId: govVoteScopeId(idHex, 0), tier: GOV_TIERS[1], prefix: otherPrefix });
  const res = await vote(b);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.revote, true);
  assert.equal(res.body.tally.voters, 1);
  assert.equal(res.body.tally.totals[0], GOV_TIERS[1].toString());
  assert.equal(voteKeys().length, 1);
});

test('a vote stored under the earlier full-key name is replaced, and old prefix variants count once', async () => {
  seedProposal(); clearVotes(); _spentNow = false;
  const full = (p) => p.toString(16).padStart(2, '0') + ownerHex;
  const legacyKey = (p) => `gov:v:${NET}:${idHex}:ceth-` + bytesToHex(sha256(enc(full(p)))).slice(0, 32);
  const t = Math.floor(Date.now() / 1000) - 100;
  // two records written before this change: the same holder under two prefixes, both on choice 1
  [realPrefix, 0x07].forEach((p, i) => {
    env.REGISTRY_KV._m.set(legacyKey(p), JSON.stringify({ proposal_id: idHex, network: NET, kind: 'private-eth', choice: 1, weight: GOV_TIERS[1].toString(), tier: GOV_TIERS[1].toString(), voter: full(p), voted_at: t + i }));
  });
  const e = buildEvmEnv({ value: 500n * TAC, scopeId: govVoteScopeId(idHex, 0), tier: GOV_TIERS[1], prefix: realPrefix });
  _curRoot = e.root.replace(/^0x/, '');
  const res = await vote(e);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.revote, true);
  assert.equal(res.body.tally.voters, 1, 'one holder');
  assert.equal(res.body.tally.totals[0], GOV_TIERS[1].toString());
  assert.equal(res.body.tally.totals[1], '0');
  assert.equal(env.REGISTRY_KV._m.has(legacyKey(realPrefix)), false, 'the earlier record of this exact key is gone');
});

test('two vote records citing the same note count once (the newest)', async () => {
  seedProposal(); clearVotes(); _spentNow = false;
  const e = buildEvmEnv({ value: 500n * TAC, scopeId: govVoteScopeId(idHex, 0), tier: GOV_TIERS[1] });
  _curRoot = e.root.replace(/^0x/, '');
  const nul = e.nul.replace(/^0x/, '').padStart(64, '0').toLowerCase();
  env.REGISTRY_KV._m.set(`gov:v:${NET}:${idHex}:ceth-other`, JSON.stringify({ proposal_id: idHex, network: NET, kind: 'private-eth', choice: 1, weight: GOV_TIERS[1].toString(), tier: GOV_TIERS[1].toString(), voter: '02' + 'cd'.repeat(32), nuls: [nul], voted_at: Math.floor(Date.now() / 1000) - 50 }));
  const res = await vote(e);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const mine = JSON.parse(env.REGISTRY_KV._m.get(voteKeys().find((k) => !k.endsWith('ceth-other'))));
  assert.deepEqual(mine.nuls, [nul]);
  assert.equal(res.body.tally.voters, 1);
  assert.equal(res.body.tally.totals[0], GOV_TIERS[1].toString());
  assert.equal(res.body.tally.totals[1], '0');
});
