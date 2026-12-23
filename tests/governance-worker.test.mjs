// End-to-end test for the worker governance module (worker/src/governance.js).
//
// Exercises the full lifecycle — createProposal → votePrivate → re-vote dedupe
// → finalize — against the REAL audited threshold-attestation primitive (real
// Bulletproofs+ range proof, real BIP-340 holder sig, real Pedersen homomorphic
// sum). Only the chain/KV/IPFS I/O is stubbed; all crypto is genuine, so this
// pins both the worker lifecycle AND the proposal-id / scope-id derivation that
// the dapp mirror (_gov* in tacit.js) must match byte-for-byte.

import test from 'node:test';
import assert from 'node:assert/strict';

import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { keccak_256 } from '@noble/hashes/sha3';
import { hexToBytes, bytesToHex, concatBytes } from '@noble/hashes/utils';

import {
  H as PEDERSEN_H, ZERO as PEDERSEN_ZERO,
  pedersenCommit, pointToBytes, bpRangeAggProve, bpRangeAggVerify, modN,
} from './bulletproofs.mjs';
import { signSchnorr, verifySchnorr } from './composition.mjs';

import {
  decodeCeremonyEligibilityEnvelope, CANONICAL_TAC_ASSET_ID_HEX,
} from '../worker/src/index.js';
import {
  buildGovernance, GOV_TIERS, GOV_TIER_STEP, govTierOk, GOV_VOTE_DOMAIN, GOV_PROPOSE_DOMAIN, GOV_CHOICE_RULE, govChoiceSide, govChoicesError, govSideResult,
  govDeriveProposalId, govProposeScopeId, govVoteScopeId, govEthProposeMessage,
} from '../worker/src/governance.js';

const hash160 = (b) => ripemd160(sha256(b));
const u64LE = (n) => { const b = new Uint8Array(8); let v = BigInt(n); for (let i = 0; i < 8; i++) { b[i] = Number(v & 0xffn); v >>= 8n; } return b; };
const u32LE = (n) => { const b = new Uint8Array(4); let v = (n | 0) >>> 0; for (let i = 0; i < 4; i++) { b[i] = v & 0xff; v >>>= 8; } return b; };
const u16LE = (n) => new Uint8Array([n & 0xff, (n >> 8) & 0xff]);

// ---- a holder + their TAC UTXO set; chain stubs resolve against this map ----
const TAC = 100_000_000n;
const holderPriv = sha256(new TextEncoder().encode('gov-test-holder-seed'));
const holderPub = secp.ProjectivePoint.BASE.multiply(BigInt('0x' + bytesToHex(holderPriv))).toRawBytes(true);
const holderPubHex = bytesToHex(holderPub);
const utxoDB = new Map(); // "txid:vout" -> { amount, blinding }
const txHeight = new Map(); // txid -> confirmation height (default 900, before the snapshot)
const outspends = new Map(); // "txid:vout" -> probe result (default unspent)
function makeUtxo(txidHex, vout, amount, height = 900) {
  const blinding = modN(BigInt('0x' + bytesToHex(sha256(new TextEncoder().encode(txidHex + vout)))));
  utxoDB.set(`${txidHex}:${vout}`, { amount, blinding });
  txHeight.set(txidHex, height);
  return { txid: hexToBytes(txidHex), txidHex, vout, amount, blinding };
}
const bigUtxo = makeUtxo('aa'.repeat(32), 0, 500n * TAC); // covers the 100-TAC propose floor

// proveValue: what the range proof is made for, when it is not the honest (sum − tier): a forged claim, which the honest prover refuses to make
function buildEnvelope({ utxos, scopeId, tier, sigDomain, expiryHeight = 2000, pub = holderPub, priv = holderPriv, proveValue = null }) {
  let aggAmount = 0n, aggBlinding = 0n;
  for (const u of utxos) { aggAmount += u.amount; aggBlinding = modN(aggBlinding + modN(u.blinding)); }
  const { proof } = bpRangeAggProve([proveValue ?? (aggAmount - tier)], [aggBlinding]);
  const attestation = concatBytes(new Uint8Array([0x00]), u64LE(tier), u16LE(proof.length), proof);
  const outpoints = new Uint8Array(36 * utxos.length);
  utxos.forEach((u, i) => { outpoints.set(u.txid, i * 36); outpoints.set(u32LE(u.vout), i * 36 + 32); });
  const preceding = concatBytes(
    scopeId, hexToBytes(CANONICAL_TAC_ASSET_ID_HEX), u32LE(expiryHeight),
    new Uint8Array([utxos.length]), outpoints, u16LE(attestation.length), attestation, pub,
  );
  const sig = signSchnorr(sha256(concatBytes(sigDomain, preceding)), priv);
  return bytesToHex(concatBytes(preceding, sig));
}

// ---- stubs ----------------------------------------------------------------
function kv() {
  const m = new Map();
  return {
    _m: m,
    async get(k, type) { const v = m.get(k); if (v === undefined) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : String(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix, limit } = {}) {
      const keys = [...m.keys()].filter((k) => !prefix || k.startsWith(prefix)).slice(0, limit || 1000).map((name) => ({ name }));
      return { keys };
    },
  };
}
const env = { REGISTRY_KV: kv(), UPLOAD_KV: kv(), PINATA_JWT: 'x', DAILY_LIMIT: '100' };
const TIP = 1000;
const ownerOf = new Map(); // txid -> pubkey that owns its outputs (default: the holder)
let ethHead = 5000;
const ethCalls = [];
let ethBalanceAt = () => null;
let rpcStub = () => null;
let btcBlockTs = null; // timestamp the Bitcoin block API reports for a snapshot block (null: unreadable)
let onTipRead = null;   // runs while a vote's weight is being checked
let walkOutOfTime = false;   // the custody walk stops at its deadline (a history too long for one request)
const walkOpts = [];         // what each walk was asked with
let chainReads = 0;          // how many times a vote's check asked the chain about a note (its transaction, its spend, its commitment, its history)
let lastPin = null;          // the bytes last pinned

const gov = buildGovernance({
  jsonResponse: (obj, status = 200) => ({ status, body: obj }),
  safeInt: (v, fb, { min = -Infinity, max = Infinity } = {}) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fb; },
  secp, PEDERSEN_H, PEDERSEN_ZERO,
  verifySchnorr, decodeCeremonyEligibilityEnvelope, bpRangeAggVerify,
  async commitmentForUtxo(_e, txid, vout) {
    chainReads++;
    const u = utxoDB.get(`${txid}:${vout}`); if (!u) throw new Error('unknown utxo');
    return { asset_id: CANONICAL_TAC_ASSET_ID_HEX, commitment: bytesToHex(pointToBytes(pedersenCommit(u.amount, u.blinding))) };
  },
  // The chain-of-custody walk the worker runs (tac-ancestry.js), answered from the fixture's own outputs.
  async verifyTacAncestry(_e, txid, vout, _n, opts) {
    chainReads++;
    walkOpts.push(opts);
    if (walkOutOfTime) return { ok: false, reason: `input ${'ee'.repeat(32)}:0: ancestry walk ran out of time — the hops verified so far are kept, ask again` };
    const u = utxoDB.get(`${txid}:${vout}`); if (!u) return { ok: false, reason: 'unknown utxo' };
    return { ok: true, assetIdHex: CANONICAL_TAC_ASSET_ID_HEX, commitment: pointToBytes(pedersenCommit(u.amount, u.blinding)) };
  },
  ancestryOutOfTime: (r) => !!r && !r.ok && /ancestry walk ran out of time/.test(r.reason),
  async apiJson(_e, path) {
    const bb = path.match(/^\/blocks\/(\d+)$/);
    if (bb) { if (btcBlockTs === null) throw new Error('no block time'); return [{ height: Number(bb[1]), timestamp: btcBlockTs }]; }
    chainReads++;
    const m = path.match(/\/tx\/([0-9a-f]{64})/); const vouts = [];
    const owner = ownerOf.get(m && m[1]) || holderPub;
    for (let i = 0; i < 4; i++) vouts.push({ scriptpubkey: '0014' + bytesToHex(hash160(owner)) });
    return { vout: vouts, _txid: m && m[1], status: { confirmed: true, block_height: txHeight.get(m && m[1]) ?? 900 } };
  },
  async chainOutspendProbe(_e, _n, txid, vout) { chainReads++; return outspends.get(`${txid}:${vout}`) || { spent: false }; },
  async fetchTipHeight() { if (onTipRead) onTipRead(); return TIP; },
  hash160,
  ethCall: async () => null, keccak256: keccak_256,
  ethBlockNumber: async () => ethHead,
  ethRpc: async (_n, method, params) => rpcStub(method, params),
  ethCallAt: async (_env, _net, to, data, blockTag) => { ethCalls.push({ to, data, blockTag }); return ethBalanceAt(blockTag); },
  pinFileToIpfs: async (_e, bytes) => { lastPin = bytes; return { cid: 'bafyfake' }; }, filebaseConfigured: () => true,
  CANONICAL_TAC_ASSET_ID_HEX,
});

const NET = 'mainnet';
const mkReq = (method, body) => ({ method, headers: { get: () => null }, json: async () => body });
const mkUrl = (p) => new URL('https://w' + p);

test('governance lifecycle: create → vote → dedupe → finalize', async () => {
  // ---- create ----
  const content = {
    network: NET, title: 'Transfer Collateral Engine admin to 3/5 multisig',
    body: 'Rationale here.', choices: ['Yes', 'No', 'Abstain'], category: 'collateral-engine',
    snapshot_height: TIP, voting_ends_at: Math.floor(Date.now() / 1000) + 7 * 86400, quorum: '0',
    proposer_pubkey: holderPubHex, exec_target: '', exec_note: '',
  };
  const { idHex, contentHash } = govDeriveProposalId(content);
  const proposeEnv = buildEnvelope({ utxos: [bigUtxo], scopeId: govProposeScopeId(contentHash), tier: GOV_TIERS[2], sigDomain: GOV_PROPOSE_DOMAIN });

  const createBody = { ...content, propose_envelope: proposeEnv };
  delete createBody.proposer_pubkey; createBody.proposer_pubkey = holderPubHex;
  const created = await gov.handle(mkReq('POST', createBody), env, mkUrl('/governance/proposals'), NET, {});
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.id, idHex);
  assert.equal(created.body.cid, 'bafyfake');

  // ---- vote private (10-TAC tier) on choice 0 ----
  const voteEnv0 = buildEnvelope({ utxos: [bigUtxo], scopeId: govVoteScopeId(idHex, 0), tier: GOV_TIERS[1], sigDomain: GOV_VOTE_DOMAIN });
  const voted = await gov.handle(mkReq('POST', { kind: 'private', choice: 0, weight_envelope: voteEnv0 }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
  assert.equal(voted.status, 200, JSON.stringify(voted.body));
  assert.equal(voted.body.weight, (GOV_TIERS[1]).toString());
  assert.equal(voted.body.tally.voters, 1);
  assert.equal(voted.body.tally.totals[0], (GOV_TIERS[1]).toString());

  // ---- scope binding: a proof minted for choice 0 must NOT verify for choice 1 ----
  const bad = await gov.handle(mkReq('POST', { kind: 'private', choice: 1, weight_envelope: voteEnv0 }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
  assert.equal(bad.status, 403);
  assert.match(bad.body.error, /scope_id mismatch/);

  // ---- re-vote (same identity, choice 1, fresh proof) → dedupes to one voter ----
  const voteEnv1 = buildEnvelope({ utxos: [bigUtxo], scopeId: govVoteScopeId(idHex, 1), tier: GOV_TIERS[1], sigDomain: GOV_VOTE_DOMAIN });
  const revote = await gov.handle(mkReq('POST', { kind: 'private', choice: 1, weight_envelope: voteEnv1 }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
  assert.equal(revote.status, 200, JSON.stringify(revote.body));
  assert.equal(revote.body.revote, true);
  assert.equal(revote.body.tally.voters, 1);                       // still one voter
  assert.equal(revote.body.tally.totals[0], '0');                  // moved off choice 0
  assert.equal(revote.body.tally.totals[1], (GOV_TIERS[1]).toString());

  // ---- finalize before deadline is refused ----
  const early = await gov.handle(mkReq('POST', {}), env, mkUrl(`/governance/proposal/${idHex}/finalize`), NET, {});
  assert.equal(early.status, 409);

  // ---- fast-forward the deadline in KV, then finalize ----
  const rec = JSON.parse(env.REGISTRY_KV._m.get(`gov:p:${NET}:${idHex}`));
  rec.voting_ends_at = Math.floor(Date.now() / 1000) - 10;
  env.REGISTRY_KV._m.set(`gov:p:${NET}:${idHex}`, JSON.stringify(rec));
  const fin = await gov.handle(mkReq('POST', {}), env, mkUrl(`/governance/proposal/${idHex}/finalize`), NET, {});
  assert.equal(fin.status, 200, JSON.stringify(fin.body));
  assert.equal(fin.body.result.winner, 1);
  assert.equal(fin.body.result.winner_choice, 'No');
  assert.equal(fin.body.result.passed, false, 'No holds all the TAC: the quorum is met and it has not passed');
  assert.equal(fin.body.result.quorum_met, true);
  assert.deepEqual([fin.body.result.yes_weight, fin.body.result.no_weight, fin.body.result.abstain_weight], ['0', (GOV_TIERS[1]).toString(), '0']);
  assert.equal(fin.body.result_cid, 'bafyfake');

  // ---- voting after close is refused ----
  const late = await gov.handle(mkReq('POST', { kind: 'private', choice: 0, weight_envelope: voteEnv0 }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
  assert.equal(late.status, 409);
});

test('forged threshold (tier above actual holdings) is rejected by the bulletproof', async () => {
  // Claim the 1000-TAC tier while only holding 500 → (agg − X) underflows the
  // range; bpRangeAggProve produces a proof for a wrapped value the verifier rejects.
  const content = {
    network: NET, title: 'Forgery probe', body: '', choices: ['Yes', 'No', 'Abstain'], category: 'general',
    snapshot_height: TIP, voting_ends_at: Math.floor(Date.now() / 1000) + 86400, quorum: '0',
    proposer_pubkey: holderPubHex, exec_target: '', exec_note: '',
  };
  const { idHex, contentHash } = govDeriveProposalId(content);
  const proposeEnv = buildEnvelope({ utxos: [bigUtxo], scopeId: govProposeScopeId(contentHash), tier: GOV_TIERS[2], sigDomain: GOV_PROPOSE_DOMAIN });
  await gov.handle(mkReq('POST', { ...content, propose_envelope: proposeEnv }), env, mkUrl('/governance/proposals'), NET, {});

  let threw = false;
  let voteEnv;
  try { voteEnv = buildEnvelope({ utxos: [bigUtxo], scopeId: govVoteScopeId(idHex, 0), tier: GOV_TIERS[3] /* 1000 TAC */, sigDomain: GOV_VOTE_DOMAIN }); }
  catch { threw = true; } // prover may itself refuse the out-of-range value
  if (!threw) {
    const res = await gov.handle(mkReq('POST', { kind: 'private', choice: 0, weight_envelope: voteEnv }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
    assert.equal(res.status, 403);
    assert.match(res.body.error, /bulletproof verify failed/);
  }
});

// ---- snapshots -------------------------------------------------------------
async function createAt(title, extra = {}) {
  const content = {
    network: NET, title, body: '', choices: ['Yes', 'No', 'Abstain'], category: 'general',
    snapshot_height: TIP, voting_ends_at: Math.floor(Date.now() / 1000) + 86400, quorum: '0',
    proposer_pubkey: holderPubHex, exec_target: '', exec_note: '', ...extra,
  };
  const { idHex, contentHash } = govDeriveProposalId(content);
  const proposeEnv = buildEnvelope({ utxos: [bigUtxo], scopeId: govProposeScopeId(contentHash), tier: GOV_TIERS[2], sigDomain: GOV_PROPOSE_DOMAIN });
  const res = await gov.handle(mkReq('POST', { ...content, propose_envelope: proposeEnv }), env, mkUrl('/governance/proposals'), NET, {});
  return { res, idHex };
}
const castPrivate = (idHex, utxos, extra = {}) => gov.handle(mkReq('POST', {
  kind: 'private', choice: 0,
  weight_envelope: buildEnvelope({ utxos, scopeId: govVoteScopeId(idHex, 0), tier: GOV_TIERS[1], sigDomain: GOV_VOTE_DOMAIN, ...extra }),
}), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});

test('snapshot: a proposal must snapshot the current tip', async () => {
  for (const h of [TIP - 2, TIP - 12, TIP + 1, 0]) {
    const { res } = await createAt(`stale ${h}`, { snapshot_height: h });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.match(res.body.error, /current Bitcoin tip/);
  }
  const { res } = await createAt('fresh', { snapshot_height: TIP - 1 }); // one block of slack: tip read, proof built, a block lands
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.proposal.eth_snapshot_block, ethHead - 12);
});

test('snapshot: the Ethereum block is aligned to the Bitcoin snapshot block time, so a bridge cannot be counted on both sides', async () => {
  // Ethereum block n has timestamp T0 + (n - head) * 12 s, with a little jitter; head = 5000, settled head = 4988.
  const T0 = 1_800_000_000;
  const blockTs = (n) => T0 + (n - 5000) * 12 + (n % 3);
  rpcStub = (method, params) => {
    if (method !== 'eth_getBlockByNumber') return null;
    const n = parseInt(params[0], 16);
    return n > 5000 || n < 1 ? null : { number: params[0], timestamp: '0x' + blockTs(n).toString(16) };
  };
  const snap = async (title) => { const { res } = await createAt(title); assert.equal(res.status, 200, JSON.stringify(res.body)); return res.body.proposal.eth_snapshot_block; };
  try {
    btcBlockTs = T0 - 600; // the Bitcoin block was found ~10 min before the Ethereum head
    const b = await snap('aligned 10 min back');
    assert.ok(blockTs(b) <= btcBlockTs && blockTs(b + 1) > btcBlockTs, `block ${b} is the last one at or before the Bitcoin block time`);
    assert.ok(b < 4988 && b >= 4988 - 60, `about 50 blocks behind the settled head, got ${b}`);

    btcBlockTs = T0 - 5; // newer than the settled head (head - 12 is ~2.4 min back): nothing to align, the plain rule
    assert.equal(await snap('bitcoin block is fresh'), 4988);

    btcBlockTs = T0 - 12 * 700; // older than the look-back bound: fall back rather than read ancient state
    assert.equal(await snap('bitcoin block too old'), 4988);

    btcBlockTs = null; // block time unreadable: the plain rule
    assert.equal(await snap('bitcoin block time unreadable'), 4988);

    btcBlockTs = T0 - 600; rpcStub = () => null; // no Ethereum block times: the plain rule
    assert.equal(await snap('ethereum block times unreadable'), 4988);
  } finally { btcBlockTs = null; rpcStub = () => null; }
});

test('snapshot: the shielded note count is read at the Ethereum snapshot block, not at head', async () => {
  const POOL = '0x' + '11'.repeat(20);
  const calls = [];
  let answer = (tag) => '0x' + (7).toString(16).padStart(64, '0');
  const gov2 = buildGovernance({
    jsonResponse: (obj, status = 200) => ({ status, body: obj }),
    safeInt: (v, fb) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : fb; },
    secp, PEDERSEN_H, PEDERSEN_ZERO, verifySchnorr, decodeCeremonyEligibilityEnvelope, bpRangeAggVerify,
    verifyTacAncestry: async (_e, txid, vout) => {
      const u = utxoDB.get(`${txid}:${vout}`); if (!u) return { ok: false, reason: 'unknown utxo' };
      return { ok: true, assetIdHex: CANONICAL_TAC_ASSET_ID_HEX, commitment: pointToBytes(pedersenCommit(u.amount, u.blinding)) };
    },
    async commitmentForUtxo(_e, txid, vout) {
      const u = utxoDB.get(`${txid}:${vout}`);
      return { asset_id: CANONICAL_TAC_ASSET_ID_HEX, commitment: bytesToHex(pointToBytes(pedersenCommit(u.amount, u.blinding))) };
    },
    async apiJson(_e, path) {
      const m = path.match(/\/tx\/([0-9a-f]{64})/);
      return { vout: [0, 1, 2, 3].map(() => ({ scriptpubkey: '0014' + bytesToHex(hash160(holderPub)) })), status: { confirmed: true, block_height: txHeight.get(m && m[1]) ?? 900 } };
    },
    async chainOutspendProbe() { return { spent: false }; },
    async fetchTipHeight() { return TIP; },
    hash160, keccak256: keccak_256,
    // head-read would answer 99 here: a wrong answer this test must never see in the proposal
    ethCall: async () => '0x' + (99).toString(16).padStart(64, '0'),
    ethBlockNumber: async () => ethHead,
    ethRpc: async () => null,
    ethCallAt: async (_e, _n, to, data, blockTag) => { calls.push({ to, data, blockTag }); return answer(blockTag); },
    confidentialPoolAddrFor: () => POOL,
    pinFileToIpfs: async () => ({ cid: 'bafyfake' }), filebaseConfigured: () => true,
    CANONICAL_TAC_ASSET_ID_HEX,
  });
  const create = async (title) => {
    const content = {
      network: NET, title, body: '', choices: ['Yes', 'No', 'Abstain'], category: 'general',
      snapshot_height: TIP, voting_ends_at: Math.floor(Date.now() / 1000) + 86400, quorum: '0',
      proposer_pubkey: holderPubHex, exec_target: '', exec_note: '',
    };
    const { contentHash } = govDeriveProposalId(content);
    const proposeEnv = buildEnvelope({ utxos: [bigUtxo], scopeId: govProposeScopeId(contentHash), tier: GOV_TIERS[2], sigDomain: GOV_PROPOSE_DOMAIN });
    return gov2.handle(mkReq('POST', { ...content, propose_envelope: proposeEnv }), env, mkUrl('/governance/proposals'), NET, {});
  };
  const ok = await create('leaf count at snapshot block');
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const snapTag = '0x' + (ethHead - 12).toString(16);
  assert.equal(ok.body.proposal.eth_snapshot_block, ethHead - 12);
  assert.equal(ok.body.proposal.snapshot_leaf_count, 7);
  assert.equal(calls.at(-1).blockTag, snapTag, 'nextLeafIndex() is read at the ERC-20 snapshot block');
  assert.equal(calls.at(-1).to, POOL);

  answer = () => null; // no answer at that block: no count, so shielded voting is refused rather than weighed at head
  const noCount = await create('leaf count unreadable');
  assert.equal(noCount.status, 200, JSON.stringify(noCount.body));
  assert.equal(noCount.body.proposal.snapshot_leaf_count, null);
});

test('snapshot: an order maker whose TAC is filled after the snapshot still counts on Bitcoin', async () => {
  // A listing leaves the seller's TAC in their own wallet output; a fill spends it. The maker held it at
  // the snapshot, so a fill that confirms later (or is still in the mempool) must not cost them the vote.
  const { idHex } = await createAt('order fill probe');
  const fill = makeUtxo('cc'.repeat(32), 0, 500n * TAC);
  const key = `${'cc'.repeat(32)}:0`;
  outspends.set(key, { spent: true, depth: 0, spending_txid: 'dd'.repeat(32) });
  assert.equal((await castPrivate(idHex, [fill])).status, 200, 'fill still in the mempool');
  outspends.set(key, { spent: true, depth: 3, spending_txid: 'dd'.repeat(32), spent_at_height: TIP + 2 });
  assert.equal((await castPrivate(idHex, [fill])).status, 200, 'fill confirmed after the snapshot');
  outspends.set(key, { spent: true, depth: 3, spending_txid: 'dd'.repeat(32), spent_at_height: TIP - 1 });
  assert.equal((await castPrivate(idHex, [fill])).status, 403, 'a fill confirmed before the snapshot moved the TAC to the buyer');
  outspends.delete(key);
});

test('snapshot: coins confirmed after it do not vote, so moving TAC to a new key cannot vote twice', async () => {
  const { idHex } = await createAt('double vote probe');
  // The holder votes with coins held at the snapshot…
  const first = await castPrivate(idHex, [bigUtxo]);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  // …then moves them to a second key. The new output is confirmed after the snapshot.
  const priv2 = sha256(new TextEncoder().encode('gov-test-second-key'));
  const pub2 = secp.ProjectivePoint.BASE.multiply(BigInt('0x' + bytesToHex(priv2))).toRawBytes(true);
  const moved = makeUtxo('bb'.repeat(32), 0, 500n * TAC, TIP + 3);
  ownerOf.set('bb'.repeat(32), pub2);
  const second = await castPrivate(idHex, [moved], { pub: pub2, priv: priv2 });
  assert.equal(second.status, 403, JSON.stringify(second.body));
  assert.match(second.body.error, /not confirmed by the snapshot/);
  // The same coins spent before the snapshot never counted; spent after it, the owner at the snapshot votes.
  outspends.set(`${'aa'.repeat(32)}:0`, { spent: true, depth: 5, spent_at_height: TIP - 1 });
  const spentBefore = await castPrivate(idHex, [bigUtxo]);
  assert.equal(spentBefore.status, 403, JSON.stringify(spentBefore.body));
  assert.match(spentBefore.body.error, /spent by the snapshot/);
  outspends.set(`${'aa'.repeat(32)}:0`, { spent: true, depth: 2, spent_at_height: TIP + 3 });
  assert.equal((await castPrivate(idHex, [bigUtxo])).status, 200);
  outspends.set(`${'aa'.repeat(32)}:0`, { spent: true, depth: 0 });
  assert.equal((await castPrivate(idHex, [bigUtxo])).status, 200, 'a mempool spend is after the snapshot');
  outspends.set(`${'aa'.repeat(32)}:0`, { spent: true, depth: 1 });
  assert.equal((await castPrivate(idHex, [bigUtxo])).status, 403, 'a confirmed spend of unknown height fails closed');
  outspends.delete(`${'aa'.repeat(32)}:0`);
});

test('public votes: balance at the snapshot block, in the same units as private tiers', async () => {
  env.GOV_TAC_ERC20_MAINNET = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
  const { idHex } = await createAt('public probe');
  const ethPriv = sha256(new TextEncoder().encode('gov-test-eth-voter'));
  const ethPub = secp.getPublicKey(ethPriv, false);
  const addr = '0x' + bytesToHex(keccak_256(ethPub.slice(1)).slice(12));
  const msg = `Tacit governance vote\nProposal: ${idHex}\nChoice: 0 — Yes\nThis casts a vote weighted by your public TAC balance. No funds move.`;
  const m = new TextEncoder().encode(msg);
  const digest = keccak_256(concatBytes(new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), m));
  const sig = await secp.signAsync(digest, ethPriv);
  const ethSig = '0x' + sig.toCompactHex() + (27 + sig.recovery).toString(16);
  const snapTag = '0x' + (ethHead - 12).toString(16);
  ethBalanceAt = (tag) => (tag === snapTag ? '0x' + (2500n * 10n ** 18n).toString(16).padStart(64, '0') : null);

  const res = await gov.handle(mkReq('POST', { kind: 'public', choice: 0, eth_sig: ethSig }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.weight, (2500n * TAC).toString(), '2,500 TAC counts as 2,500 TAC, not 2,500 × 10^10');
  assert.equal(ethCalls.at(-1).blockTag, snapTag);
  assert.ok(ethCalls.at(-1).data.endsWith(addr.slice(2)));

  ethBalanceAt = () => null; // no archive answer: fail closed
  const noArchive = await gov.handle(mkReq('POST', { kind: 'public', choice: 0, eth_sig: ethSig }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
  assert.equal(noArchive.status, 502, JSON.stringify(noArchive.body));

  ethHead = null; // no Ethereum snapshot recorded: public voting is refused for that proposal
  const { idHex: id2 } = await createAt('public probe, no eth snapshot');
  const refused = await gov.handle(mkReq('POST', { kind: 'public', choice: 0, eth_sig: ethSig }), env, mkUrl(`/governance/proposal/${id2}/vote`), NET, {});
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  ethHead = 5000;
  delete env.GOV_TAC_ERC20_MAINNET;
});

test('Ethereum holders open proposals with a signature: floor read at the snapshot block, tip taken by the server', async () => {
  env.GOV_TAC_ERC20_MAINNET = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
  const ethPriv = sha256(new TextEncoder().encode('gov-test-eth-proposer'));
  const addr = '0x' + bytesToHex(keccak_256(secp.getPublicKey(ethPriv, false).slice(1)).slice(12));
  const sign = async (msg) => {
    const m = new TextEncoder().encode(msg);
    const digest = keccak_256(concatBytes(new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), m));
    const sig = await secp.signAsync(digest, ethPriv);
    return '0x' + sig.toCompactHex() + (27 + sig.recovery).toString(16);
  };
  const c = { network: NET, title: 'Signal: list TAC on a venue', body: 'Do holders want it?', choices: ['Yes', 'No', 'Abstain'], category: 'general',
    voting_ends_at: Math.floor(Date.now() / 1000) + 3 * 86400, quorum: '0', exec_target: '', exec_note: '' };
  const snapTag = '0x' + (ethHead - 12).toString(16);
  ethBalanceAt = (tag) => (tag === snapTag ? '0x' + (150n * 10n ** 18n).toString(16).padStart(64, '0') : null);
  const post = async (body) => gov.handle(mkReq('POST', body), env, mkUrl('/governance/proposals'), NET, {});

  const ok = await post({ ...c, kind: 'public', eth_sig: await sign(govEthProposeMessage(c)) });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.proposal.proposer_pubkey, addr);
  assert.equal(ok.body.proposal.snapshot_height, TIP, 'the server fills the Bitcoin snapshot');
  assert.equal(ok.body.proposal.choice_rule, GOV_CHOICE_RULE, 'opened under the yes / no / abstain rule');
  // the rule is the same for a proposal opened with a signature: one without Abstain is refused, whoever signs it
  const cNoAbstain = { ...c, title: 'Signal: no abstain', choices: ['Yes', 'No'] };
  const unruled = await post({ ...cNoAbstain, kind: 'public', eth_sig: await sign(govEthProposeMessage(cNoAbstain)) });
  assert.equal(unruled.status, 400, JSON.stringify(unruled.body));
  assert.match(unruled.body.error, /^choices: .*Abstain/);
  assert.equal(ethCalls.at(-1).blockTag, snapTag);
  // the proposal takes votes like any other
  const vmsg = `Tacit governance vote\nProposal: ${ok.body.id}\nChoice: 0 — Yes\nThis casts a vote weighted by your public TAC balance. No funds move.`;
  const v = await gov.handle(mkReq('POST', { kind: 'public', choice: 0, eth_sig: await sign(vmsg) }), env, mkUrl(`/governance/proposal/${ok.body.id}/vote`), NET, {});
  assert.equal(v.status, 200, JSON.stringify(v.body));

  // a signature for other text does not open this one
  const swapped = await post({ ...c, title: 'Something else', kind: 'public', eth_sig: await sign(govEthProposeMessage(c)) });
  assert.notEqual(swapped.body.proposal?.proposer_pubkey, addr);
  // under the floor at the snapshot
  ethBalanceAt = (tag) => (tag === snapTag ? '0x' + (99n * 10n ** 18n).toString(16).padStart(64, '0') : null);
  const c2 = { ...c, title: 'Under the floor' };
  const low = await post({ ...c2, kind: 'public', eth_sig: await sign(govEthProposeMessage(c2)) });
  assert.equal(low.status, 403, JSON.stringify(low.body));
  // no archive answer fails closed
  ethBalanceAt = () => null;
  const c3 = { ...c, title: 'No archive' };
  assert.equal((await post({ ...c3, kind: 'public', eth_sig: await sign(govEthProposeMessage(c3)) })).status, 502);
  // the token not live: refused
  delete env.GOV_TAC_ERC20_MAINNET;
  assert.equal((await post({ ...c, kind: 'public', eth_sig: await sign(govEthProposeMessage(c)) })).status, 501);
});

test('execution: only a verified multisig transaction after the vote can be linked, and only by the operator', async () => {
  env.GOV_EXEC_TOKEN = 'x'.repeat(32);
  const OPS = '0x006cd14f36f65ecbb29b2519ccbe63a0dc8549f2';
  const { idHex } = await createAt('execution probe');
  const auth = (token) => ({ method: 'POST', headers: { get: (h) => (h === 'Authorization' ? `Bearer ${token}` : null) }, json: async () => ({ tx_hash: '0x' + 'ab'.repeat(32) }) });
  const exec = (token = env.GOV_EXEC_TOKEN) => gov.handle(auth(token), env, mkUrl(`/governance/proposal/${idHex}/execution`), NET, {});

  assert.equal((await exec('y'.repeat(32))).status, 401, 'a wrong token is refused');
  assert.equal((await exec()).status, 409, 'an open proposal has no execution');

  // Pass and finalize it.
  await castPrivate(idHex, [bigUtxo]);
  const rec = JSON.parse(env.REGISTRY_KV._m.get(`gov:p:${NET}:${idHex}`));
  const endsAt = Math.floor(Date.now() / 1000) - 100;
  rec.voting_ends_at = endsAt;
  env.REGISTRY_KV._m.set(`gov:p:${NET}:${idHex}`, JSON.stringify(rec));
  const fin = await gov.handle(mkReq('POST', {}), env, mkUrl(`/governance/proposal/${idHex}/finalize`), NET, {});
  assert.equal(fin.body.result.passed, true);

  const chain = { to: OPS, status: '0x1', ts: endsAt + 50 };
  rpcStub = (method) => {
    if (method === 'eth_getTransactionByHash') return { to: chain.to };
    if (method === 'eth_getTransactionReceipt') return { status: chain.status, blockNumber: '0x10' };
    if (method === 'eth_getBlockByNumber') return { timestamp: '0x' + chain.ts.toString(16) };
    return null;
  };
  chain.status = '0x0'; assert.equal((await exec()).status, 403, 'a reverted transaction is refused');
  chain.status = '0x1'; chain.to = '0x' + '11'.repeat(20);
  assert.match((await exec()).body.error, /ops multisig/);
  chain.to = OPS; chain.ts = endsAt - 1;
  assert.match((await exec()).body.error, /predates/);
  chain.ts = endsAt + 50;
  const ok = await exec();
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.execution.tx_hash, '0x' + 'ab'.repeat(32));
  const view = await gov.handle({ method: 'GET', headers: { get: () => null } }, env, mkUrl(`/governance/proposal/${idHex}`), NET, {});
  assert.equal(view.body.proposal.execution.block, 16);
  rpcStub = () => null;
  delete env.GOV_EXEC_TOKEN;
});

test('a vote that was being checked when the proposal closed does not reopen it', async () => {
  const { idHex } = await createAt('close during a vote');
  const key = `gov:p:${NET}:${idHex}`;
  // the proposal is closed (as finalize writes it) between the vote's weight check and its write
  const realPut = env.REGISTRY_KV.put;
  env.REGISTRY_KV.put = async function (k, v, o) {
    await realPut.call(this, k, v, o);
    if (k.startsWith(`gov:v:${NET}:${idHex}:`)) {
      const rec = JSON.parse(env.REGISTRY_KV._m.get(key));
      env.REGISTRY_KV._m.set(key, JSON.stringify({ ...rec, finalized: true, result: { winner: -1 }, tally: { closed: true } }));
    }
  };
  try {
    const voted = await castPrivate(idHex, [bigUtxo]);
    assert.equal(voted.status, 200, JSON.stringify(voted.body));
  } finally { env.REGISTRY_KV.put = realPut; }
  const rec = JSON.parse(env.REGISTRY_KV._m.get(key));
  assert.equal(rec.finalized, true, 'the close stands');
  assert.deepEqual(rec.tally, { closed: true }, 'the closed tally is left as it was');
});

test('a history too long for one request is "ask again", for a vote and for a proposal, and nothing is stored', async () => {
  const { idHex } = await createAt('a long history');
  walkOutOfTime = true; walkOpts.length = 0;
  try {
    const before = Date.now();
    const waiting = await castPrivate(idHex, [bigUtxo]);
    assert.equal(waiting.status, 503, JSON.stringify(waiting.body));
    assert.equal(waiting.body.preparing, true, 'said the way the Tacit chain vote says "still reading"');
    assert.ok(waiting.body.retry_after >= 1 && waiting.body.retry_after <= 30, `retry_after ${waiting.body.retry_after}`);
    assert.match(waiting.body.error, /still reading the history of your notes/);
    assert.equal([...env.REGISTRY_KV._m.keys()].some((k) => k.startsWith(`gov:v:${NET}:${idHex}:`)), false, 'no vote is stored');
    const d = walkOpts[0]?.deadline;
    assert.ok(Number.isFinite(d) && d > before && d <= Date.now() + 20_000, 'the walk is given a deadline of at most 20 s');
    // a proposal's weight proof waits the same way, and no proposal is opened
    const content = {
      network: NET, title: 'opened on a long history', body: 'b', choices: ['Yes', 'No', 'Abstain'], category: 'general',
      snapshot_height: TIP, voting_ends_at: Math.floor(Date.now() / 1000) + 7 * 86400, quorum: '0',
      proposer_pubkey: holderPubHex, exec_target: '', exec_note: '',
    };
    const { idHex: pid, contentHash } = govDeriveProposalId(content);
    const envelope = buildEnvelope({ utxos: [bigUtxo], scopeId: govProposeScopeId(contentHash), tier: GOV_TIERS[2], sigDomain: GOV_PROPOSE_DOMAIN });
    const opened = await gov.handle(mkReq('POST', { ...content, propose_envelope: envelope }), env, mkUrl('/governance/proposals'), NET, {});
    assert.equal(opened.status, 503, JSON.stringify(opened.body));
    assert.equal(opened.body.preparing, true);
    assert.equal(env.REGISTRY_KV._m.has(`gov:p:${NET}:${pid}`), false, 'no proposal is opened');
  } finally { walkOutOfTime = false; }
  // the same vote asked again, once the walk gets through, counts
  const voted = await castPrivate(idHex, [bigUtxo]);
  assert.equal(voted.status, 200, JSON.stringify(voted.body));
});

test('a vote whose weight check runs past the deadline is not stored', async () => {
  const { idHex } = await createAt('deadline during a vote');
  const key = `gov:p:${NET}:${idHex}`;
  const rec = JSON.parse(env.REGISTRY_KV._m.get(key));
  rec.voting_ends_at = Math.floor(Date.now() / 1000) + 2;
  env.REGISTRY_KV._m.set(key, JSON.stringify(rec));
  const realNow = Date.now;
  onTipRead = () => { Date.now = () => realNow() + 5000; };
  try {
    const voted = await castPrivate(idHex, [bigUtxo]);
    assert.equal(voted.status, 409, JSON.stringify(voted.body));
  } finally { onTipRead = null; Date.now = realNow; }
  assert.equal([...env.REGISTRY_KV._m.keys()].some((k) => k.startsWith(`gov:v:${NET}:${idHex}:`)), false);
});

// ---- the yes / no / abstain rule ----
test('choices: every one is on a side, with at least one Yes, at least one No and Abstain once', () => {
  assert.deepEqual(['Yes', 'Yes: at 10%', 'No', 'No: not this year', 'Abstain'].map(govChoiceSide), ['yes', 'yes', 'no', 'no', 'abstain']);
  for (const c of ['yes', 'YES', 'Yes:', 'Yes: ', 'Yes:at 10%', 'Yes at 10%', 'Yesterday', 'No way', 'Nope', 'no', 'abstain', 'Abstain: because', 'Later', '', null]) {
    assert.equal(govChoiceSide(c), null, `"${c}" is on no side`);
  }
  assert.equal(govChoicesError(['Yes', 'No', 'Abstain']), null);
  assert.equal(govChoicesError(['Abstain', 'No', 'Yes']), null, 'in any order');
  assert.equal(govChoicesError(['Yes: at 10%', 'Yes: at 15%', 'Yes: at 20%', 'No', 'Abstain']), null, 'a side may hold several');
  assert.match(govChoicesError(['Yes', 'No']), /Abstain/);
  assert.match(govChoicesError(['Yes', 'No', 'Abstain', 'Abstain']), /Abstain/);
  assert.match(govChoicesError(['Yes', 'Abstain']), /one Yes and one No/);
  assert.match(govChoicesError(['No', 'No: never', 'Abstain']), /one Yes and one No/);
  assert.match(govChoicesError(['Yes', 'No', 'Later', 'Abstain']), /each choice is/);
  assert.match(govChoicesError(['Logo A', 'Logo B', 'Logo C']), /each choice is/);
  // letters that only look like the words, and characters nobody can see, are on no side
  assert.equal(govChoiceSide('Y\u0435s'), null, 'a Cyrillic e');
  for (const c of ['Yes: \u200b', 'Yes: a\nb', 'Yes: a\tb', 'No: a\u202eb', 'No: a\u2066b', 'Abstain\ufeff']) assert.equal(govChoiceSide(c), null, JSON.stringify(c));
  assert.match(govChoicesError(['Yes: a', 'Yes: a\nb', 'No', 'Abstain']), /cannot be seen or told apart/, 'and the answer says so, not that the choice is on no side');
  assert.match(govChoicesError(['Yes: a', 'Yes: a\u200b', 'No', 'Abstain']), /read the same/, 'and two options cannot differ only by a character nobody sees');
  assert.equal(govChoiceSide('Yes: caf\u00e9, 10 \u2192 20%'), 'yes', 'accents and symbols are words like any other');
  // two options that would draw as one: a second space, a space that is not the plain one, a filler nobody sees, a variation selector, a tag
  for (const c of ['Yes: fund  it', 'Yes: fund\u00a0it', 'Yes: fund\u2003it', 'Yes: fund\u3000it', 'Yes: fund it\u2800', 'Yes: fund it\ud800', 'Yes: fund it\ue000', 'Yes: \u3164', 'Yes: \u200d\ufe0f', 'No:\u00a0never']) assert.equal(govChoiceSide(c), null, JSON.stringify(c));
  // what a renderer leaves out does not make a second option: a filler, a joiner, a variation selector, a soft hyphen, a tag
  for (const twin of ['Yes: fund it\u3164', 'Yes: fund it\uffa0', 'Yes: fund it\u115f', 'Yes: fund\u034f it', 'Yes: fund it\ufe0f', 'Yes: fund it\u{e0061}', 'Yes: fu\u00adnd it', 'Yes: fund it\u200d']) {
    assert.match(govChoicesError(['Yes: fund it', twin, 'No', 'Abstain']), /read the same/, JSON.stringify(twin));
  }
  // but the joiners that words and emoji are spelled with are words like any other: Sinhala, Persian, an emoji with its style mark, a joined emoji
  for (const c of ['Yes: \u0dc1\u0dca\u200d\u0dbb\u0dd3 \u0dbd\u0d82\u0d9a\u0dcf\u0dc0', 'Yes: \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645', 'Yes: \u2714\ufe0f approve', 'No: \u26a0\ufe0f', 'Yes: \u{1f468}\u200d\u{1f469}\u200d\u{1f467}']) {
    assert.notEqual(govChoiceSide(c), null, `${JSON.stringify(c)} is words like any other`);
  }
  assert.equal(govChoicesError(['Yes: \u0dc1\u0dca\u200d\u0dbb\u0dd3 \u0dbd\u0d82\u0d9a\u0dcf\u0dc0', 'No', 'Abstain']), null);
  for (const c of ['Yes: at 10%', 'No: keep it \u2014 as is', 'Yes: \u8cc7\u91d1\u3092\u51fa\u3059', 'Yes: \u05d0\u05d1\u05d2', 'Yes: fund it \u{1f642}', 'No: 0xAbC\u2026123']) assert.notEqual(govChoiceSide(c), null, `${JSON.stringify(c)} is words like any other`);
  // and two that read the same though their characters differ: the case of a letter, a composed accent and a decomposed one, a full-width letter
  assert.match(govChoicesError(['Yes: Fund it', 'Yes: fund it', 'No', 'Abstain']), /read the same/);
  assert.match(govChoicesError(['Yes: caf\u00e9', 'Yes: cafe\u0301', 'No', 'Abstain']), /read the same/);
  assert.match(govChoicesError(['Yes: at 10%', 'Yes: \uff41\uff54 10%', 'No', 'Abstain']), /read the same/);
  assert.equal(govChoicesError(['Yes: at 10%', 'Yes: at 15%', 'No: never', 'No: not yet', 'Abstain']), null);
});

test('choices: a proposal that does not fit the rule is not opened, and one that does says which rule it opened under', async () => {
  for (const [choices, why] of [
    [['Yes', 'No'], /Abstain/],
    [['Yes', 'Abstain'], /one Yes and one No/],
    [['Yes', 'No', 'Later', 'Abstain'], /each choice is/],
    [['Logo A', 'Logo B', 'Logo C'], /each choice is/],
    [['Yes', 'No', 'Abstain', 'abstain'], /each choice is/],
  ]) {
    const { res, idHex } = await createAt(`rule refuses ${choices.join(' / ')}`, { choices });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.match(res.body.error, /^choices: /);
    assert.match(res.body.error, why);
    assert.equal(env.REGISTRY_KV._m.has(`gov:p:${NET}:${idHex}`), false, 'and nothing is stored');
  }
  const { res, idHex } = await createAt('rule takes options on a side', { choices: ['Yes: at 10%', 'Yes: at 15%', 'No', 'Abstain'] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.proposal.choice_rule, GOV_CHOICE_RULE, 'the public view names the rule');
  assert.equal(JSON.parse(env.REGISTRY_KV._m.get(`gov:p:${NET}:${idHex}`)).choice_rule, GOV_CHOICE_RULE, 'and so does the record');
  assert.equal(gov.GOV_CHOICE_RULE, GOV_CHOICE_RULE);
});

// a proposal with these votes on its choices, closed and counted (votes: TAC per choice; `rule: false` stores it as one opened before the rule)
let ruleSeq = 0;
async function closedWith(choices, votes, { quorum = '0', rule = true } = {}) {
  const idHex = (0xa000 + ruleSeq++).toString(16).padStart(64, '0');
  const now = Math.floor(Date.now() / 1000);
  env.REGISTRY_KV._m.set(`gov:p:${NET}:${idHex}`, JSON.stringify({
    schema: 'tacit-governance-proposal-v1', id: idHex, network: NET, title: `closed ${idHex.slice(-4)}`, body: '', choices, category: 'general',
    snapshot_height: TIP, voting_ends_at: now - 10, quorum, proposer_pubkey: holderPubHex, exec_target: '', exec_note: '',
    ...(rule ? { choice_rule: GOV_CHOICE_RULE } : {}), created_at: now - 3600, cid: 'bafyfake',
    tally: { totals: choices.map(() => '0'), voters: 0, total_weight: '0' }, finalized: false,
  }));
  votes.forEach((w, i) => {
    if (!w) return;
    const voter = '0x' + (i + 1).toString(16).padStart(40, '0');
    env.REGISTRY_KV._m.set(`gov:v:${NET}:${idHex}:eth-${voter}`, JSON.stringify({ proposal_id: idHex, network: NET, kind: 'public', choice: i, weight: (BigInt(w) * TAC).toString(), voter, voted_at: now - 60 }));
  });
  const fin = await gov.handle(mkReq('POST', {}), env, mkUrl(`/governance/proposal/${idHex}/finalize`), NET, {});
  assert.equal(fin.status, 200, JSON.stringify(fin.body));
  return fin.body.result;
}
const T = (n) => (BigInt(n) * TAC).toString();

test('result under the rule: the sides decide, Abstain counts toward the quorum only, and the Yes choice with the most TAC is the outcome', async () => {
  assert.deepEqual(govSideResult(['Yes: a', 'Yes: b', 'No', 'Abstain'], [30n, 25n, 40n, 99n]), { yes: 55n, no: 40n, abstain: 99n, winner: 0 });
  assert.deepEqual(govSideResult(['Yes', 'No: x', 'No: y', 'Abstain'], [5n, 3n, 4n, 0n]), { yes: 5n, no: 7n, abstain: 0n, winner: 2 });
  assert.deepEqual(govSideResult(['Yes', 'No', 'Abstain'], [5n, 5n, 100n]), { yes: 5n, no: 5n, abstain: 100n, winner: -1 });
  assert.deepEqual(govSideResult(['Abstain', 'No', 'Yes: a', 'Yes: b'], [0n, 1n, 7n, 7n]), { yes: 14n, no: 1n, abstain: 0n, winner: 2 }, 'two options level within a side: the first listed');

  // Yes 55 in two options against No 40, with Abstain the largest single choice: it passes as the larger Yes, and Abstain has not won
  let r = await closedWith(['Yes: at 10%', 'Yes: at 20%', 'No', 'Abstain'], [30, 25, 40, 99]);
  assert.equal(r.passed, true);
  assert.equal(r.winner, 0); assert.equal(r.winner_choice, 'Yes: at 10%'); assert.equal(r.winner_weight, T(30));
  assert.deepEqual([r.yes_weight, r.no_weight, r.abstain_weight, r.total_weight], [T(55), T(40), T(99), T(194)]);
  assert.equal(r.choice_rule, GOV_CHOICE_RULE);

  // No ahead: not passed, though the quorum is met
  r = await closedWith(['Yes', 'No', 'Abstain'], [40, 60, 0], { quorum: T(50) });
  assert.equal(r.passed, false); assert.equal(r.quorum_met, true); assert.equal(r.winner_choice, 'No');

  // No ahead in two options: the sides are summed before they are compared
  r = await closedWith(['Yes', 'No: too early', 'No: never', 'Abstain'], [50, 30, 30, 0]);
  assert.equal(r.passed, false); assert.equal(r.winner, 1); assert.deepEqual([r.yes_weight, r.no_weight], [T(50), T(60)]);

  // the quorum: Abstain's TAC counts toward it (10 + 5 + 90 reaches 100) ...
  r = await closedWith(['Yes', 'No', 'Abstain'], [10, 5, 90], { quorum: T(100) });
  assert.equal(r.quorum_met, true); assert.equal(r.passed, true); assert.equal(r.winner_choice, 'Yes');
  // ... and a proposal Yes leads does not pass without it
  r = await closedWith(['Yes', 'No', 'Abstain'], [10, 5, 0], { quorum: T(100) });
  assert.equal(r.quorum_met, false); assert.equal(r.passed, false); assert.equal(r.winner_choice, 'Yes');

  // level sides, and Abstain alone: nothing passes and no choice is the outcome
  r = await closedWith(['Yes', 'No', 'Abstain'], [20, 20, 5]);
  assert.equal(r.passed, false); assert.equal(r.winner, -1); assert.equal(r.winner_choice, null); assert.equal(r.winner_weight, '0');
  r = await closedWith(['Yes', 'No', 'Abstain'], [0, 0, 500]);
  assert.equal(r.passed, false); assert.equal(r.winner, -1); assert.equal(r.abstain_weight, T(500));
});

test('result of a proposal opened before the rule: counted choice by choice, as it was', async () => {
  // the same words, no rule stored: the largest choice is the result, even Abstain, and No ahead still reads as passed
  let r = await closedWith(['Yes', 'No', 'Abstain'], [10, 5, 90], { rule: false });
  assert.equal(r.passed, true); assert.equal(r.winner_choice, 'Abstain'); assert.equal(r.winner_weight, T(90));
  assert.equal('choice_rule' in r, false); assert.equal('yes_weight' in r, false);
  r = await closedWith(['Yes', 'No'], [40, 60], { rule: false });
  assert.equal(r.passed, true); assert.equal(r.winner_choice, 'No');
  r = await closedWith(['Logo A', 'Logo B', 'Logo C'], [1, 3, 2], { rule: false });
  assert.equal(r.passed, true); assert.equal(r.winner_choice, 'Logo B');
});

// ---- a vote for what the notes hold ----------------------------------------
// Between two tiers a vote counted as the lower one: 45,300 TAC as 10,000. A proposal now records a step when it opens (1 TAC), and a Bitcoin
// vote on it may prove any whole multiple of the step. A proposal opened before has no step and keeps the six tiers; so does opening one.
const E3 = 1000n * TAC;
test('govTierOk: the six tiers always, whole multiples of the step only where there is one', () => {
  assert.equal(GOV_TIER_STEP, TAC, 'the step is 1 TAC');
  for (const t of GOV_TIERS) { assert.equal(govTierOk(t), true); assert.equal(govTierOk(t, GOV_TIER_STEP), true); }
  for (const x of [2n * TAC, 2500n * TAC, 7n * E3, 45_300n * TAC, 250n * E3]) { assert.equal(govTierOk(x, GOV_TIER_STEP), true, `${x} with the step`); assert.equal(govTierOk(x), false, `${x} without`); }
  for (const x of [0n, 1n, TAC / 2n, TAC + 1n, 45n * E3 + 1n, 45n * E3 - 1n, -TAC]) assert.equal(govTierOk(x, GOV_TIER_STEP), false, `${x} is not a whole TAC`);
  // any other step works the same way: whole multiples of it, from the step up
  assert.equal(govTierOk(45n * E3, E3), true); assert.equal(govTierOk(45_300n * TAC, E3), false); assert.equal(govTierOk(500n * TAC, E3), false);
  // a step that is missing, empty, zero, negative or unreadable is no step
  for (const bad of [null, undefined, '', '0', 0n, '-100000000', 'abc', {}, true, 1, 100000000, [100000000], '0x5f5e100', ' 100000000 ', '1e8', '0100000000']) assert.equal(govTierOk(45n * E3, bad), false, `step ${typeof bad === 'bigint' ? String(bad) : JSON.stringify(bad)}`);
  assert.equal(govTierOk(45n * E3, GOV_TIER_STEP.toString()), true, 'the step as it is stored (a string)');
});

test('a proposal opened now takes any whole TAC amount; its tally counts the vote in full', async () => {
  const whale = makeUtxo('c1'.repeat(32), 0, 45_300n * TAC);
  const { res, idHex } = await createAt('for what the notes hold');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.proposal.tier_step, GOV_TIER_STEP.toString(), 'the step is in its public view');
  const rec = JSON.parse(env.REGISTRY_KV._m.get(`gov:p:${NET}:${idHex}`));
  assert.equal(rec.tier_step, GOV_TIER_STEP.toString(), 'and stored with it');
  assert.equal(JSON.parse(new TextDecoder().decode(lastPin)).tier_step, GOV_TIER_STEP.toString(), 'and pinned with it');
  assert.equal(govDeriveProposalId(rec).idHex, idHex, 'the step is not part of what the id is derived from');

  // a mark between two tiers
  const mark = await castPrivate(idHex, [whale], { tier: 25n * E3 });
  assert.equal(mark.status, 200, JSON.stringify(mark.body));
  assert.equal(mark.body.weight, (25n * E3).toString());
  // all of it, to the TAC: replaces the vote
  const voted = await castPrivate(idHex, [whale], { tier: 45_300n * TAC });
  assert.equal(voted.status, 200, JSON.stringify(voted.body));
  assert.equal(voted.body.weight, (45_300n * TAC).toString());
  assert.equal(voted.body.tier, (45_300n * TAC).toString());
  assert.equal(voted.body.revote, true);
  assert.equal(voted.body.tally.totals[0], (45_300n * TAC).toString());
  assert.equal(voted.body.tally.voters, 1);

  // not a whole TAC: refused for the threshold, before anything is asked of the chain
  for (const x of [45n * E3 + TAC / 2n, TAC + 1n, 1n]) {
    const before = chainReads;
    const no = await castPrivate(idHex, [whale], { tier: x });
    assert.equal(no.status, 403, JSON.stringify(no.body));
    assert.match(no.body.error, /not a recognised tier/);
    assert.equal(chainReads, before, 'nothing was asked of the chain');
  }
  // More than the notes hold. The honest prover will not make this proof, so each claim is forged: a proof that is sound for some other value,
  // under the notes' real blinding, with the threshold set to what is claimed. The worker checks the proof against the notes and refuses it.
  assert.throws(() => buildEnvelope({ utxos: [whale], scopeId: govVoteScopeId(idHex, 0), tier: 45_301n * TAC, sigDomain: GOV_VOTE_DOMAIN }), 'the honest prover refuses one TAC too many');
  const U64 = (1n << 64n) - 1n;
  for (const [claim, proveValue] of [[45_301n * TAC, 0n], [45_301n * TAC, TAC], [100n * E3, 0n], [250n * E3, 45_300n * TAC], [(U64 / TAC) * TAC, 0n], [(U64 / TAC) * TAC, U64]]) {
    const forged = buildEnvelope({ utxos: [whale], scopeId: govVoteScopeId(idHex, 0), tier: claim, sigDomain: GOV_VOTE_DOMAIN, proveValue });
    const r = await gov.handle(mkReq('POST', { kind: 'private', choice: 0, weight_envelope: forged }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
    assert.equal(r.status, 403, `${claim} claimed with a proof for ${proveValue}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, /bulletproof verify failed/);
  }
  // an honest proof for 25,000 with its threshold rewritten to all of it
  const rewritten = buildEnvelope({ utxos: [whale], scopeId: govVoteScopeId(idHex, 0), tier: 45_300n * TAC, sigDomain: GOV_VOTE_DOMAIN, proveValue: 45_300n * TAC - 25n * E3 });
  const rw = await gov.handle(mkReq('POST', { kind: 'private', choice: 0, weight_envelope: rewritten }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
  assert.equal(rw.status, 403, JSON.stringify(rw.body));
  const after = JSON.parse(env.REGISTRY_KV._m.get(`gov:p:${NET}:${idHex}`));
  assert.equal(after.tally.totals[0], (45_300n * TAC).toString(), 'none of them moved the tally');
  assert.equal(after.tally.voters, 1);
  // the holder may show less: a tier still goes through
  const less = await castPrivate(idHex, [whale], { tier: GOV_TIERS[4] });
  assert.equal(less.status, 200, JSON.stringify(less.body));
  assert.equal(less.body.tally.totals[0], GOV_TIERS[4].toString());
  assert.equal(less.body.tally.voters, 1);
});

test('a proposal opened before the step keeps the six tiers', async () => {
  const whale = makeUtxo('c2'.repeat(32), 0, 45_300n * TAC);
  const { res, idHex } = await createAt('opened before the step');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const key = `gov:p:${NET}:${idHex}`, rec = JSON.parse(env.REGISTRY_KV._m.get(key));
  delete rec.tier_step;                                    // as every proposal opened before this was stored
  env.REGISTRY_KV._m.set(key, JSON.stringify(rec));

  const got = await gov.handle(mkReq('GET'), env, mkUrl(`/governance/proposal/${idHex}`), NET, {});
  assert.equal(got.body.proposal.tier_step, null, 'its public view has no step');
  for (const x of [45n * E3, 2500n * TAC, 45_300n * TAC]) {
    const no = await castPrivate(idHex, [whale], { tier: x });
    assert.equal(no.status, 403, JSON.stringify(no.body));
    assert.match(no.body.error, /not a recognised tier/);
  }
  assert.equal([...env.REGISTRY_KV._m.keys()].some((k) => k.startsWith(`gov:v:${NET}:${idHex}:`)), false, 'no vote is stored');
  const tier = await castPrivate(idHex, [whale], { tier: GOV_TIERS[4] });
  assert.equal(tier.status, 200, JSON.stringify(tier.body));
  assert.equal(tier.body.weight, GOV_TIERS[4].toString());
});

test('the step is the server\'s: nothing a caller sends sets it, on a new proposal or an old one', async () => {
  const whale = makeUtxo('c4'.repeat(32), 0, 45_300n * TAC);
  const { res, idHex } = await createAt('to be made an old proposal');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  // a create body that carries its own step is stored and pinned with the server's
  const content = {
    network: NET, title: 'a caller with its own step', body: '', choices: ['Yes', 'No', 'Abstain'], category: 'general',
    snapshot_height: TIP, voting_ends_at: Math.floor(Date.now() / 1000) + 86400, quorum: '0',
    proposer_pubkey: holderPubHex, exec_target: '', exec_note: '',
  };
  const d = govDeriveProposalId(content);
  const made = await gov.handle(mkReq('POST', { ...content, tier_step: '1', steps: { tier_step: '1' }, propose_envelope: buildEnvelope({ utxos: [bigUtxo], scopeId: govProposeScopeId(d.contentHash), tier: GOV_TIERS[2], sigDomain: GOV_PROPOSE_DOMAIN }) }), env, mkUrl('/governance/proposals'), NET, {});
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal(made.body.id, d.idHex, 'the id is the content\'s');
  assert.equal(JSON.parse(env.REGISTRY_KV._m.get(`gov:p:${NET}:${d.idHex}`)).tier_step, GOV_TIER_STEP.toString());
  assert.equal(JSON.parse(new TextDecoder().decode(lastPin)).tier_step, GOV_TIER_STEP.toString());

  // a vote body that carries a step does not give an old proposal one
  const key = `gov:p:${NET}:${idHex}`, rec = JSON.parse(env.REGISTRY_KV._m.get(key));
  delete rec.tier_step;
  env.REGISTRY_KV._m.set(key, JSON.stringify(rec));
  const sneaky = await gov.handle(mkReq('POST', {
    kind: 'private', choice: 0, tier_step: GOV_TIER_STEP.toString(), step: GOV_TIER_STEP.toString(),
    weight_envelope: buildEnvelope({ utxos: [whale], scopeId: govVoteScopeId(idHex, 0), tier: 2500n * TAC, sigDomain: GOV_VOTE_DOMAIN }),
  }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
  assert.equal(sneaky.status, 403, JSON.stringify(sneaky.body));
  assert.match(sneaky.body.error, /not a recognised tier/);
  const ok = await castPrivate(idHex, [whale], { tier: GOV_TIERS[4] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal('tier_step' in JSON.parse(env.REGISTRY_KV._m.get(key)), false, 'and a vote\'s write-back leaves it without one');
});

test('opening a proposal still takes a tier', async () => {
  const whale = makeUtxo('c3'.repeat(32), 0, 45_300n * TAC);
  const content = {
    network: NET, title: 'opened at an amount between tiers', body: '', choices: ['Yes', 'No', 'Abstain'], category: 'general',
    snapshot_height: TIP, voting_ends_at: Math.floor(Date.now() / 1000) + 86400, quorum: '0',
    proposer_pubkey: holderPubHex, exec_target: '', exec_note: '',
  };
  const { idHex, contentHash } = govDeriveProposalId(content);
  const at = (tier) => gov.handle(mkReq('POST', { ...content, propose_envelope: buildEnvelope({ utxos: [whale], scopeId: govProposeScopeId(contentHash), tier, sigDomain: GOV_PROPOSE_DOMAIN }) }), env, mkUrl('/governance/proposals'), NET, {});
  const no = await at(2n * E3);
  assert.equal(no.status, 403, JSON.stringify(no.body));
  assert.match(no.body.error, /not a recognised tier/);
  assert.equal(env.REGISTRY_KV._m.has(`gov:p:${NET}:${idHex}`), false);
  assert.equal((await at(GOV_TIERS[3])).status, 200);
});

// ---- both together: options on a side, voted at amounts between the tiers, decided by the sides ----
test('a proposal with options on a side takes votes at whole amounts and is decided by its sides', async () => {
  const { res, idHex } = await createAt('both: fee for the desk', { choices: ['Yes: at 10%', 'Yes: at 20%', 'No', 'Abstain'], quorum: T(15_700) });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const stored = JSON.parse(env.REGISTRY_KV._m.get(`gov:p:${NET}:${idHex}`)), pinned = JSON.parse(new TextDecoder().decode(lastPin));
  for (const [what, r] of [['the public view', res.body.proposal], ['the record', stored], ['the pinned blob', pinned]]) {
    assert.equal(r.tier_step, GOV_TIER_STEP.toString(), `${what} carries the step`);
    assert.equal(r.choice_rule, GOV_CHOICE_RULE, `${what} carries the rule`);
  }
  // three holders, each with one coin, each at an amount no tier matches
  const holder = (seed, txByte, amount) => {
    const priv = sha256(new TextEncoder().encode(seed)), pub = secp.ProjectivePoint.BASE.multiply(BigInt('0x' + bytesToHex(priv))).toRawBytes(true);
    const txid = txByte.repeat(32); ownerOf.set(txid, pub);
    return { priv, pub, utxo: makeUtxo(txid, 0, amount * TAC) };
  };
  const cast = (h, choice, amount) => gov.handle(mkReq('POST', {
    kind: 'private', choice,
    weight_envelope: buildEnvelope({ utxos: [h.utxo], scopeId: govVoteScopeId(idHex, choice), tier: amount * TAC, sigDomain: GOV_VOTE_DOMAIN, pub: h.pub, priv: h.priv }),
  }), env, mkUrl(`/governance/proposal/${idHex}/vote`), NET, {});
  for (const [seed, tx, holds, choice, amount] of [['both-a', 'c1', 10_000n, 1, 9_999n], ['both-b', 'c2', 5_000n, 2, 5_000n], ['both-c', 'c3', 800n, 3, 777n]]) {
    const v = await cast(holder(seed, tx, holds), choice, amount);
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.equal(v.body.weight, T(amount), `${amount} TAC counts as ${amount}`);
  }
  const rec = JSON.parse(env.REGISTRY_KV._m.get(`gov:p:${NET}:${idHex}`));
  rec.voting_ends_at = Math.floor(Date.now() / 1000) - 10;
  env.REGISTRY_KV._m.set(`gov:p:${NET}:${idHex}`, JSON.stringify(rec));
  const fin = await gov.handle(mkReq('POST', {}), env, mkUrl(`/governance/proposal/${idHex}/finalize`), NET, {});
  assert.equal(fin.status, 200, JSON.stringify(fin.body));
  const r = fin.body.result;
  // with tiers alone Yes and No would both count 1,000 and be level; without Abstain's 777 the 15,700 quorum would be missed
  assert.deepEqual([r.yes_weight, r.no_weight, r.abstain_weight, r.total_weight], [T(9_999), T(5_000), T(777), T(15_776)]);
  assert.equal(r.quorum_met, true); assert.equal(r.passed, true);
  assert.equal(r.winner, 1); assert.equal(r.winner_choice, 'Yes: at 20%'); assert.equal(r.winner_weight, T(9_999));
});

// ---- a proposal is counted by the rule it opened under, and by no other ----
test('finalize: an unknown rule is left alone, choices that do not fit are not counted, and a result made without the rule is made again', async () => {
  const mk = async (over, votes) => {
    const idHex = (0xb000 + ruleSeq++).toString(16).padStart(64, '0'), now = Math.floor(Date.now() / 1000);
    const rec = { schema: 'tacit-governance-proposal-v1', id: idHex, network: NET, title: `ruled ${idHex.slice(-4)}`, body: '', choices: ['Yes: at 10%', 'Yes: at 15%', 'No', 'Abstain'], category: 'general',
      snapshot_height: TIP, voting_ends_at: now - 10, quorum: '0', proposer_pubkey: holderPubHex, exec_target: '', exec_note: '', choice_rule: GOV_CHOICE_RULE, created_at: now - 3600, cid: 'bafyfake',
      tally: { totals: ['0', '0', '0', '0'], voters: 0, total_weight: '0' }, finalized: false, ...over };
    env.REGISTRY_KV._m.set(`gov:p:${NET}:${idHex}`, JSON.stringify(rec));
    votes.forEach((w, i) => { if (w) env.REGISTRY_KV._m.set(`gov:v:${NET}:${idHex}:eth-0x${(i + 1).toString(16).padStart(40, '0')}`, JSON.stringify({ proposal_id: idHex, network: NET, kind: 'public', choice: i, weight: T(w), voter: '0x' + (i + 1).toString(16).padStart(40, '0'), voted_at: now - 60 })); });
    return idHex;
  };
  const fin = (idHex) => gov.handle(mkReq('POST', {}), env, mkUrl(`/governance/proposal/${idHex}/finalize`), NET, {});
  const stored = (idHex) => JSON.parse(env.REGISTRY_KV._m.get(`gov:p:${NET}:${idHex}`));

  // a rule from a later version of this code: not counted by this one's plain count, and not closed
  let id = await mk({ choice_rule: 'yes-no-abstain-2' }, [30, 30, 40, 0]);
  let r = await fin(id);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.match(r.body.error, /rule this server does not know/);
  assert.equal(stored(id).finalized, false, 'and it stays open for a server that knows the rule');

  // the rule's marker on choices that do not fit it (a record changed by hand): the 900 TAC on no side must not carry the quorum
  id = await mk({ choices: ['Yes', 'No', 'Abstain', 'Burn it all'], quorum: T(500) }, [10, 5, 0, 900]);
  r = await fin(id);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.match(r.body.error, /do not fit the rule/);
  assert.equal(stored(id).finalized, false);

  // closed by a server that did not know the rule (rolled back for a time): "No" with the most TAC, called passed. It is not this proposal's
  // result: no execution can be linked to it, and finalize counts it again, by its sides
  id = await mk({ finalized: true, result: { winner: 2, winner_choice: 'No', winner_weight: T(40), total_weight: T(100), quorum: '0', quorum_met: true, passed: true, finalized_at: 1 }, result_cid: 'bafyold',
    execution: { tx: '0x' + '11'.repeat(32) } }, [30, 30, 40, 0]);
  env.GOV_EXEC_TOKEN = 'x'.repeat(32);
  const linkReq = { method: 'POST', headers: { get: (h) => (h === 'Authorization' ? `Bearer ${env.GOV_EXEC_TOKEN}` : null) }, json: async () => ({ tx_hash: '0x' + '22'.repeat(32) }) };
  const link = await gov.handle(linkReq, env, mkUrl(`/governance/proposal/${id}/execution`), NET, {});
  assert.equal(link.status, 409, JSON.stringify(link.body));
  assert.match(link.body.error, /finalized again under the rule|only a finalized, passed proposal/);
  // and it reads as still to be counted, so that a page offers to count it
  const seen = await gov.handle(mkReq('GET', null), env, mkUrl(`/governance/proposal/${id}`), NET, {});
  assert.equal(seen.body.proposal.status, 'ended'); assert.equal(seen.body.proposal.finalized, false); assert.equal(seen.body.proposal.result, null);
  r = await fin(id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.already, undefined, 'it is counted again, not answered from the old result');
  assert.equal(r.body.result.choice_rule, GOV_CHOICE_RULE);
  assert.equal(r.body.result.passed, true); assert.equal(r.body.result.winner_choice, 'Yes: at 10%');
  assert.deepEqual([r.body.result.yes_weight, r.body.result.no_weight], [T(60), T(40)]);
  assert.ok(stored(id).execution, 'a link made while it read as passed stands, since it has passed');
  r = await fin(id);
  assert.equal(r.body.already, true, 'and once counted by its rule it is final');
  const after = await gov.handle(mkReq('GET', null), env, mkUrl(`/governance/proposal/${id}`), NET, {});
  assert.equal(after.body.proposal.status, 'closed'); assert.equal(after.body.proposal.result.winner_choice, 'Yes: at 10%');

  // the same, where the old count called it passed and the sides say it has not: the link made on that result goes with it
  id = await mk({ finalized: true, result: { winner: 3, winner_choice: 'Abstain', winner_weight: T(500), total_weight: T(530), quorum: '0', quorum_met: true, passed: true, finalized_at: 1 }, result_cid: 'bafyold',
    execution: { tx: '0x' + '11'.repeat(32) } }, [5, 5, 20, 500]);
  r = await fin(id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.result.passed, false); assert.equal(r.body.result.winner_choice, 'No');
  assert.equal(stored(id).execution, undefined);

  // a proposal opened before the rule and closed is final, as ever
  id = await mk({ choice_rule: undefined, choices: ['Yes', 'No'], finalized: true, result: { winner: 1, winner_choice: 'No', winner_weight: T(60), total_weight: T(100), quorum: '0', quorum_met: true, passed: true, finalized_at: 1 }, result_cid: 'bafyold' }, [40, 60]);
  r = await fin(id);
  assert.equal(r.body.already, true); assert.equal(r.body.result.winner_choice, 'No');
});
