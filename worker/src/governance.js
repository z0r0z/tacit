// ============================================================================
// Off-chain TAC governance (Snapshot-style, advisory → multisig)
// ----------------------------------------------------------------------------
// Day-1 v1 governance for tacit.finance. TAC holders create proposals and vote
// until a deadline; results are advisory inputs the admin/multisig acts on
// (Collateral Engine admin/ownership, spec amendments, parameters, treasury).
//
// HYBRID weight model — a voter proves their TAC stake one of two ways:
//
//   • PRIVATE (Bitcoin / confidential holders) — a Bulletproofs+ threshold
//     attestation: the voter proves the SUM of their TAC UTXOs clears a tier
//     (≥1 / ≥10 / ≥100 / … TAC) WITHOUT revealing the exact balance. This is
//     the same primitive as the AMM-ceremony eligibility gate
//     (decodeCeremonyEligibilityEnvelope + bpRangeAggVerify), generalized with
//     a per-vote scope_id binding (proposal_id, choice) and a configurable
//     threshold X. Weight counted = the proven tier floor X. X is one of
//     GOV_TIERS, or on a proposal opened with a step (tier_step) any whole
//     multiple of it, which the holder picks (govTierOk). Residual leak:
//     the holder pubkey + which UTXOs back the vote (needed for the on-chain
//     ownership/liveness checks); the EXACT amount stays hidden.
//
//   • PUBLIC (Ethereum holders) — a transparent canonical-TAC-ERC20
//     balanceOf() read, authorised by an EIP-191 personal_sign. ERC20 balances
//     are already public on-chain, so nothing extra is leaked; weight counted =
//     the exact balance. Gated on a configured ERC20 address (returns 501
//     until env GOV_TAC_ERC20_<NET> is set).
//
// Anti-double-vote nullifier: one vote per identity per proposal (keyed by the
// holder pubkey on the private path, the recovered ETH address on the public
// path). Proposal + final result/votes snapshot are pinned to IPFS; live state
// + running tally live in REGISTRY_KV.
//
// The factory takes its crypto/chain helpers from index.js (same pattern as
// buildCrossoutConsumer) so the worker shares ONE secp instance + NUMS H and
// never re-derives generators.
// ============================================================================

import { sha256 } from '@noble/hashes/sha256';
import { ipBucket } from './ip-bucket.js';
import { hexToBytes, bytesToHex, concatBytes } from '@noble/hashes/utils';
import { TAC as PRECISION_TAC, FARM, POOL } from '../../dapp/trade/farm-read.js';
import { readPrecisionTacStake } from '../../dapp/discord/holdings.js';
import { buildGovChain, govChainProposeId } from './gov-chain.js';

const enc = (s) => new TextEncoder().encode(s);

// ---- pure derivation helpers (exported so tests + the dapp mirror can pin
// byte-for-byte parity; no injected deps, only pure hashing) ----------------
export const GOV_TAC_BASE = 100_000_000n;                      // 1 TAC @ 8 decimals
export const GOV_TIERS = [1n, 10n, 100n, 1000n, 10000n, 100000n].map((t) => t * GOV_TAC_BASE);
// The yes / no / abstain rule for the choices of a new proposal. Every choice is on a side: "Yes" or "Yes: …" is a Yes, "No" or "No: …" a No,
// and "Abstain" is there exactly once. A side may hold several choices (Yes: 10%, Yes: 15%), and it is the sides that decide (govSideResult).
// A proposal opened before the rule has no `choice_rule` and keeps the plain count: the choice with the most TAC, whatever it says.
export const GOV_CHOICE_RULE = 'yes-no-abstain-1';
// What a choice may not hold, because a reader cannot see it or it changes how the line is drawn: controls and line breaks, lone surrogates and
// private-use characters, the marks that override the direction of text, the blank braille cell, every space but the plain one, and two spaces
// in a row (a page folds them). The joiners and variation selectors that ordinary words and emoji are spelled with (Sinhala and Persian need
// them, and so does "✔️") are allowed: they are left out when two choices are told apart, and they do not count as words.
const GOV_CHOICE_REFUSED = /[\p{Cc}\p{Cs}\p{Co}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069\u2800]|[^\P{Zs} ]| {2}/u;
const GOV_CHOICE_IGNORED = /\p{Default_Ignorable_Code_Point}/gu;
// how a choice reads, for telling two apart: what a renderer leaves out removed, compatibility forms folded (full-width letters, composed and
// decomposed accents) and case dropped
export const govChoiceReads = (c) => String(c ?? '').replace(GOV_CHOICE_IGNORED, '').normalize('NFKC').toLowerCase();
export function govChoiceSide(c) {
  const s = String(c ?? '');
  if (GOV_CHOICE_REFUSED.test(s)) return null;
  if (s === 'Abstain') return 'abstain';
  // an option's words begin with something that can be seen
  const words = (l) => s.startsWith(`${l}: `) && /^\S/.test(s.slice(l.length + 2).replace(GOV_CHOICE_IGNORED, ''));
  if (s === 'Yes' || words('Yes')) return 'yes';
  if (s === 'No' || words('No')) return 'no';
  return null;
}
// why a list of choices does not fit the rule, or null when it does
export function govChoicesError(choices) {
  if ((choices || []).some((c) => GOV_CHOICE_REFUSED.test(String(c ?? '')))) return 'a choice holds a character that cannot be seen or told apart (a line break, a tab, an unusual space, two spaces in a row, a direction mark)';
  const sides = (choices || []).map(govChoiceSide);
  if (sides.includes(null)) return 'each choice is "Yes" or "Yes: …", "No" or "No: …", or "Abstain"';
  if (!sides.includes('yes') || !sides.includes('no')) return 'at least one Yes and one No';
  if (sides.filter((x) => x === 'abstain').length !== 1) return '"Abstain" once';
  if (new Set(choices.map(govChoiceReads)).size !== choices.length) return 'two choices that read the same';
  return null;
}
// What the TAC behind each choice says under the rule. A side's TAC is the sum of its choices; Abstain counts toward the quorum and nowhere
// else. `winner` is the choice that carries the result: the Yes choice with the most TAC when Yes holds more than No, the No choice with the
// most when No holds more (the first listed, on a tie within a side), and -1 when the sides are level or neither has a vote.
export function govSideResult(choices, totals) {
  const side = { yes: 0n, no: 0n, abstain: 0n }, top = { yes: -1, no: -1 };
  (choices || []).forEach((c, i) => {
    const k = govChoiceSide(c), w = BigInt(totals[i] ?? 0);
    if (!k) return;
    side[k] += w;
    if (k !== 'abstain' && (top[k] < 0 || w > BigInt(totals[top[k]] ?? 0))) top[k] = i;
  });
  return { ...side, winner: side.yes > side.no ? top.yes : side.no > side.yes ? top.no : -1 };
}
// Between two tiers a holder's vote counts as the lower one: 45,000 TAC counts as 10,000, while an Ethereum balance counts in full. A proposal
// opened with a step (`tier_step`, fixed when it opens and pinned with it) also takes any whole multiple of the step as a threshold, so a Bitcoin
// vote can count for what its notes hold, to the TAC. The proof is the same one (PRED_GE over the same notes); only the threshold is finer, and
// the holder still picks it: the page starts on a round mark, and an exact amount is typed. A proposal opened before the step existed has none
// and keeps the six tiers.
export const GOV_TIER_STEP = 1n * GOV_TAC_BASE;
export function govTierOk(X, step = null) {
  if (GOV_TIERS.some((t) => t === X)) return true;
  // the step as it is stored (decimal digits) or as the constant; anything else a record might hold is no step
  const s = typeof step === 'bigint' ? step : (typeof step === 'string' && /^[1-9][0-9]{0,30}$/.test(step) ? BigInt(step) : 0n);
  return s > 0n && X >= s && X % s === 0n;
}
export const GOV_PROPOSE_DOMAIN = enc('tacit-governance-propose-v1');
export const GOV_VOTE_DOMAIN = enc('tacit-governance-vote-v1');
export const GOV_PROPOSAL_ID_DOMAIN = enc('tacit-governance-proposal-id-v1');
export const GOV_PROPOSE_SCOPE_PREFIX = enc('tacit-gov-propose-scope-v1');
export const GOV_VOTE_SCOPE_PREFIX = enc('tacit-gov-vote-scope-v1');

export function govVoteScopeId(idHex, choice) {
  return sha256(concatBytes(GOV_VOTE_SCOPE_PREFIX, hexToBytes(idHex), new Uint8Array([choice & 0xff])));
}
export function govProposeScopeId(contentHash32) {
  return sha256(concatBytes(GOV_PROPOSE_SCOPE_PREFIX, contentHash32));
}
// MUST serialize identically to the dapp mirror _govProposalContentBytes().
export function govProposalContentBytes(c) {
  return enc(JSON.stringify([
    'tacit-governance-proposal-v1', c.network, c.title, c.body, c.choices, c.category,
    c.snapshot_height | 0, c.voting_ends_at | 0, c.quorum || '0', c.proposer_pubkey,
    c.exec_target || '', c.exec_note || '',
  ]));
}
export function govDeriveProposalId(c) {
  const contentHash = sha256(govProposalContentBytes(c));
  return { contentHash, idHex: bytesToHex(sha256(concatBytes(GOV_PROPOSAL_ID_DOMAIN, contentHash))) };
}

// What an Ethereum holder signs to open a proposal: names the whole content (through its hash), so the signature
// cannot be reused for different text. MUST match the page's copy in dapp/govern/message.js.
export function govEthProposeMessage(c) {
  const h = bytesToHex(sha256(enc(JSON.stringify([
    'tacit-governance-eth-proposal-v1', c.network, c.title, c.body, c.choices, c.category,
    c.voting_ends_at | 0, c.quorum || '0', c.exec_target || '', c.exec_note || '',
  ]))));
  return `Tacit governance proposal\nNetwork: ${c.network}\nTitle: ${c.title}\nVoting ends: ${c.voting_ends_at | 0}\nContent: ${h}\nThis opens a signalling proposal for TAC holders. No funds move.`;
}

// What an Ethereum wallet signs to hand its TAC voting power to another address, or to take it back (an empty delegate). Mirrored in
// dapp/govern/message.js. `rights` is 'vote' or 'all' (vote and open proposals).
export const GOV_DELEGATE_RIGHTS = ['vote', 'all'];
export function govDelegateMessage(c) {
  const to = c.delegate ? String(c.delegate).toLowerCase() : '';
  if (!to) return `Tacit governance delegation\nNetwork: ${c.network}\nDelegate: none\nIssued: ${c.issued | 0}\nThis takes your delegation back. No funds move.`;
  const all = c.rights === 'all';
  return `Tacit governance delegation\nNetwork: ${c.network}\nDelegate: ${to}\nRights: ${all ? 'vote and propose' : 'vote'}\nIssued: ${c.issued | 0}\nThis lets the delegate vote${all ? ' and open proposals' : ''} with your TAC. You can vote yourself on any proposal, or take it back, at any time. No funds move.`;
}

export function buildGovernance(deps) {
  const {
    jsonResponse, safeInt,
    secp, PEDERSEN_H, PEDERSEN_ZERO,
    verifySchnorr, decodeCeremonyEligibilityEnvelope, bpRangeAggVerify,
    commitmentForUtxo, verifyTacAncestry, apiJson, chainOutspendProbe, fetchTipHeight, hash160,
    ancestryOutOfTime = () => false,     // whether a walk's verdict is "stopped at its deadline" (tac-ancestry.js)
    ethCall, ethGetStorageAt, keccak256,
    ethCallAt, ethBlockNumber,          // snapshot reads (optional; public/cTAC snapshot voting needs them)
    ethRpc,                             // generic Ethereum JSON-RPC read, for checking an execution tx
    pinFileToIpfs, filebaseConfigured,
    CANONICAL_TAC_ASSET_ID_HEX,
    evmPool, confidentialPoolAddrFor,   // EVM-lane (cTAC) resolver — optional
    chainLane,                          // TAC held on the Tacit chain (worker/src/gov-chain.js) — optional
  } = deps;

  // ---- domains / scopes (distinct from ceremony so no cross-surface replay) ----
  const GOV_PRED_GE = 0x00;            // matches CER_ELIGIBILITY_PRED_GE
  const TAC = GOV_TAC_BASE;            // 1 TAC @ 8 decimals (base units)
  const GOV_PROPOSE_MIN_DEFAULT = 100n * TAC;   // anti-spam floor to open a proposal
  // How long one request spends on the histories of the notes a weight proof cites, and when the holder's page should ask again.
  const ANCESTRY_BUDGET_MS = 20_000, ANCESTRY_RETRY_S = 2;
  const GOV_EVM_DOMAIN = enc('tacit-governance-evm-weight-v1');
  const GOV_MAX_EVM_NOTES = 8;
  // Contract selectors (computed, not hardcoded, to avoid typos).
  const _SEL_CURRENT_ROOT = keccak256 ? bytesToHex(keccak256(enc('currentRoot()'))).slice(0, 8) : '4b9f2d36';
  // ConfidentialPool.nullifierSpent mapping declaration slot (the public auto-getter was internalized to fit
  // EIP-170, so read the slot directly): nullifierSpent[ν] @ keccak256(ν ‖ uint256(70)).
  // Pinned against the compiled storage layout by contracts/sp1/confidential/verify-storage-slots.sh; re-run
  // that script after any change to the pool's storage.
  const _NULLIFIER_SPENT_SLOT = '00'.repeat(31) + '46'; // uint256(70)
  const _nullifierSpentSlot = (nul) =>
    keccak256 ? '0x' + bytesToHex(keccak256(hexToBytes(nul + _NULLIFIER_SPENT_SLOT))) : null;
  // The Tacit-chain lane: absent unless index.js wires a chain and a Halo2 verifier (the API runs on plain Node, where the wasm loads).
  const chain = chainLane ? buildGovChain({ tiers: GOV_TIERS, keccak256, ...chainLane }) : null;
  const GOV_CATEGORIES = ['collateral-engine', 'spec-amendment', 'parameter', 'treasury', 'general'];
  const GOV_MIN_CHOICES = 2;
  const GOV_MAX_CHOICES = 8;
  const GOV_MAX_TITLE = 140;
  const GOV_MAX_BODY = 12000;
  const GOV_MAX_DURATION_S = 60 * 24 * 3600;    // 60 days
  const GOV_MIN_DURATION_S = 60 * 60;           // 1 hour (test/quorum-fast)
  const GOV_MAX_VOTES_SNAPSHOT = 10000;         // bound the finalize snapshot
  // A proposal's Bitcoin snapshot must be the tip it was created at, give or take one block (the dapp reads
  // the tip, then builds a proof before submitting). A looser bound lets a proposer pick a snapshot hours
  // old, which opens a window to count the same TAC on Bitcoin and again on Ethereum after bridging it.
  const GOV_SNAPSHOT_MAX_AGE = 1;
  // Opening with Tacit chain TAC: the proof is made against a snapshot the API handed out, before the proposal is sent. It may be this many Bitcoin
  // blocks behind the tip when it arrives, since making a proof can take minutes.
  const GOV_CHAIN_OPEN_MAX_AGE = 2;
  const GOV_CHAIN_OPEN_TTL_S = 3 * 3600;         // how long a handed-out snapshot is remembered (the block bound above is the real limit)
  const GOV_ERC20_TO_BASE = 10n ** 10n;          // TAC ERC-20 wei (18 dp) per base unit (8 dp)
  // The multisig that carries out passed proposals; an execution link must be a transaction to it.
  const GOV_EXEC_MULTISIG_DEFAULT = '0x006cd14f36f65ecbb29b2519ccbe63a0dc8549f2';
  // Ethereum snapshot block: this many blocks behind head at creation, so it is settled before anyone votes.
  const GOV_ETH_SNAPSHOT_LAG = 12;
  // Delegation. One hop (a delegate's own delegation is not followed), fixed at the moment a proposal opened, and a delegator who votes
  // takes their TAC back from the delegate on that proposal.
  const GOV_DELEG_MAX_HISTORY = 64;             // changes kept per delegator
  const GOV_DELEG_MIN_GAP_S = 300;              // between one delegator's changes
  const GOV_DELEG_SKEW_S = 600;                 // how far a signed issue time may be from now
  const GOV_DELEG_MIN_BASE = TAC;               // TAC held now to point at someone (1 TAC)
  const GOV_DELEG_SCAN = 250;                   // index entries read for one delegate in one request
  const GOV_DELEG_RETRY_S = 3;                  // what a count still under way tells the caller to wait
  const GOV_DELEG_OPEN_TTL_S = 6 * 3600;        // how long the count made for opening a proposal at one snapshot block is kept
  const GOV_DELEG_VIEW_TTL_MS = 60_000;         // how long GET /governance/delegation keeps one address's delegators
  const GOV_DELEG_VIEW_MAX = 500;               // addresses kept in that cache
  const GOV_MAX_DELEGATORS = 100;               // the largest of those that one vote counts
  const _SEL_NEXT_LEAF_INDEX = keccak256 ? bytesToHex(keccak256(enc('nextLeafIndex()'))).slice(0, 8) : null;

  // ---- KV key helpers (network-scoped) ----
  const pKey = (net, id) => `gov:p:${net}:${id}`;
  const pPrefix = (net) => `gov:p:${net}:`;
  const vKey = (net, id, voterKey) => `gov:v:${net}:${id}:${voterKey}`;
  const vPrefix = (net, id) => `gov:v:${net}:${id}:`;
  // delegation: the delegator's own record (its whole history, newest last), an index from a delegate to everyone who ever pointed at
  // it, and a proposal's cache of what each delegator held at its snapshot block (that never changes once read)
  const dKey = (net, a) => `gov:d:${net}:${a}`;
  const drPrefix = (net, to) => `gov:dr:${net}:${to}:`;
  const dbKey = (net, id, a) => `gov:db:${net}:${id}:${a}`;
  // where the count of one delegate's delegators has got to on one proposal (or at one snapshot block, when opening), and what it found
  const dcKey = (net, scope, delegate, rights) => `gov:dc:${net}:${scope}:${delegate}:${rights}`;
  // a mark that changes whenever anyone starts or stops pointing at a delegate: a count made for opening a proposal is read at the present time,
  // so it is only kept while nothing has changed
  const dvKey = (net, delegate) => `gov:dv:${net}:${delegate}`;
  // the snapshots handed out for opening with chain TAC: the newest, and each by its Bitcoin height and Ethereum block
  const plKey = (net) => `gov:pl:${net}`;
  const ptKey = (net, h, b) => `gov:pt:${net}:${h}:${b}`;

  function nowS() { return Math.floor(Date.now() / 1000); }
  const proposeFloor = (env) => { try { const t = BigInt(env.GOV_PROPOSE_MIN_BASE || '0'); return t > 0n ? t : GOV_PROPOSE_MIN_DEFAULT; } catch { return GOV_PROPOSE_MIN_DEFAULT; } };

  // Cloudflare KV.list returns at most 1000 keys per call. Walk the cursor so
  // tallies/snapshots never silently truncate a popular proposal. Bounded by
  // `cap` so a pathological key count can't blow the subrequest/CPU budget.
  async function listAllKeys(kvNs, prefix, cap) {
    const out = [];
    let cursor;
    do {
      const page = await kvNs.list({ prefix, limit: 1000, cursor });
      out.push(...page.keys);
      cursor = page.list_complete ? null : page.cursor;
    } while (cursor && out.length < cap);
    return out.slice(0, cap);
  }

  // The values under these keys, in key order, read eight at a time; a key whose value is gone is left out.
  async function getAll(kvNs, keys) {
    const out = [];
    for (let i = 0; i < keys.length; i += 8) {
      for (const v of await Promise.all(keys.slice(i, i + 8).map((k) => kvNs.get(k.name, 'json')))) if (v) out.push(v);
    }
    return out;
  }

  function u32le(n) { const b = new Uint8Array(4); let v = (n >>> 0); for (let i = 0; i < 4; i++) { b[i] = v & 0xff; v >>>= 8; } return b; }

  const voteScopeId = govVoteScopeId;
  const proposeScopeId = govProposeScopeId;
  const deriveProposalId = govDeriveProposalId;

  // ----------------------------------------------------------------------------
  // Generalized threshold-attestation verifier (private path).
  // Mirrors verifyCeremonyEligibilityProof but:
  //   • scope_id is supplied by the caller (binds proposal/choice or content),
  //   • domain is supplied by the caller (propose vs vote),
  //   • threshold X is READ FROM the attestation (the tier claimed) and only
  //     checked to be a recognised tier ≥ minTier — returned as the weight.
  // Returns { ok, status?, reason?, tier, holderPubkeyHex, outpoints }.
  // ----------------------------------------------------------------------------
  // snapshotHeight: when set (votes), every outpoint must have been confirmed at or before it and not spent by
  // it; a later spend is fine, since the owner at the snapshot is who votes it. Null (proposing) keeps the
  // plain "unspent now" rule.
  // tierStep: the proposal's `tier_step` (votes on a proposal opened with one); null keeps the six tiers (proposing, older proposals).
  async function verifyThresholdAttestation(env, envelopeBytes, sigDomain, expectedScope32, minTier, network, snapshotHeight = null, tierStep = null) {
    const dec = decodeCeremonyEligibilityEnvelope(envelopeBytes);
    if (!dec.ok) return { ok: false, status: 400, reason: `weight_proof: ${dec.reason}` };

    // (1) holder_sig over SHA256(domain || preceding)
    const sigMsg = sha256(concatBytes(sigDomain, dec.preceding));
    if (!verifySchnorr(dec.holderSig, sigMsg, dec.holderPubkey.slice(1))) {
      return { ok: false, status: 403, reason: 'weight_proof: invalid holder_sig' };
    }
    // (2) scope binds to this exact proposal/choice (or content) — no replay.
    if (bytesToHex(dec.scopeId) !== bytesToHex(expectedScope32)) {
      return { ok: false, status: 403, reason: 'weight_proof: scope_id mismatch (proof bound to a different proposal/choice)' };
    }
    // (3) asset_id == canonical TAC.
    if (bytesToHex(dec.assetId).toLowerCase() !== CANONICAL_TAC_ASSET_ID_HEX) {
      return { ok: false, status: 403, reason: 'weight_proof: asset_id is not canonical TAC' };
    }
    // (4) freshness — fail closed on tip-fetch failure (a stale envelope from
    //     when the holder had stake would otherwise replay while UTXOs live).
    let tip = null;
    for (let i = 0; i < 2 && tip === null; i++) { try { tip = await fetchTipHeight(env, network); } catch { tip = null; } }
    if (tip === null) return { ok: false, status: 502, reason: 'weight_proof: chain tip unavailable, retry shortly' };
    if (dec.expiryHeight < tip) return { ok: false, status: 403, reason: `weight_proof: expired (expiry=${dec.expiryHeight}, tip=${tip})` };

    // (5) the attestation's own header: a recognised tier ≥ minTier. It needs nothing from the chain, so it is read before
    //     anything is asked of it: a proof that is refused for its tier is refused at once, not after its notes' histories.
    if (dec.attestation.length < 11) return { ok: false, status: 400, reason: 'weight_proof: attestation truncated' };
    if (dec.attestation[0] !== GOV_PRED_GE) return { ok: false, status: 403, reason: 'weight_proof: predicate is not PRED_GE' };
    let X = 0n;
    for (let i = 0; i < 8; i++) X |= BigInt(dec.attestation[1 + i]) << (8n * BigInt(i));
    if (!govTierOk(X, tierStep)) return { ok: false, status: 403, reason: `weight_proof: threshold ${X} is not a recognised tier` };
    if (X < minTier) return { ok: false, status: 403, reason: `weight_proof: tier ${X} below minimum ${minTier}` };
    const proofLen = dec.attestation[9] | (dec.attestation[10] << 8);
    if (dec.attestation.length !== 11 + proofLen) return { ok: false, status: 400, reason: 'weight_proof: proof_len mismatch' };
    const proof = dec.attestation.slice(11, 11 + proofLen);

    // (6) each cited note is the holder's, confirmed by the snapshot and unspent at it: two reads a note. Before the histories
    //     for the same reason: a note that cannot count is refused now, not after minutes of "still reading".
    const holderHash160Hex = bytesToHex(hash160(dec.holderPubkey));
    for (const op of dec.outpoints) {
      let tx;
      try { tx = await apiJson(env, `/tx/${op.txid}`, {}, network); }
      catch (e) { return { ok: false, status: 502, reason: `weight_proof: failed to fetch ${op.txid}: ${e.message || 'unknown'}` }; }
      if (snapshotHeight !== null) {
        const h = tx?.status?.block_height;
        if (tx?.status?.confirmed !== true || !Number.isInteger(h) || h > snapshotHeight) {
          return { ok: false, status: 403, reason: `weight_proof: ${op.txid}:${op.vout} was not confirmed by the snapshot (height ${snapshotHeight})` };
        }
      }
      const voutObj = tx?.vout?.[op.vout];
      const spk = voutObj?.scriptpubkey ? hexToBytes(voutObj.scriptpubkey) : null;
      if (!spk || spk.length !== 22 || spk[0] !== 0x00 || spk[1] !== 0x14) {
        return { ok: false, status: 403, reason: `weight_proof: ${op.txid}:${op.vout} is not P2WPKH` };
      }
      if (bytesToHex(spk.slice(2, 22)) !== holderHash160Hex) {
        return { ok: false, status: 403, reason: `weight_proof: holder does not own ${op.txid}:${op.vout}` };
      }
      const probe = await chainOutspendProbe(env, network, op.txid, op.vout, tip);
      if (!probe) return { ok: false, status: 502, reason: `weight_proof: outspend probe failed for ${op.txid}:${op.vout}` };
      if (probe.spent) {
        if (snapshotHeight === null) return { ok: false, status: 403, reason: `weight_proof: ${op.txid}:${op.vout} is spent` };
        // A mempool spend (depth 0) is after the snapshot by definition. A confirmed one needs a known height.
        if (probe.depth !== 0 && !(Number.isInteger(probe.spent_at_height) && probe.spent_at_height > snapshotHeight)) {
          return { ok: false, status: 403, reason: `weight_proof: ${op.txid}:${op.vout} was spent by the snapshot` };
        }
      }
    }

    // (7) each note's history: TAC, with the commitment the chain gives it; sum the commitments.
    let sumC = PEDERSEN_ZERO;
    // Shared across every outpoint in this attestation — cited UTXOs routinely share ancestry (e.g. one
    // note split into several), so this turns what would be redundant re-walks of the same shared hops
    // into memo hits.
    const ancestryMemo = new Map();
    // One time budget for the histories of all the cited notes together. A history that does not fit is not refused: the walk
    // keeps what it verified and where it stopped, so the holder's next ask goes on from there, and the answer says to ask again
    // (as the Tacit chain vote does while the chain is being read).
    const walkUntil = Date.now() + ANCESTRY_BUDGET_MS;
    for (const op of dec.outpoints) {
      // Full chain-of-custody proof (kernel signature + rangeproof at every hop back to a CETCH root), not
      // just a decode of this one envelope — commitmentForUtxo alone would trust a self-declared asset_id
      // and commitment with nothing backing them (see worker/src/tac-ancestry.js for why).
      const resolved = await verifyTacAncestry(env, op.txid, op.vout, network, { memo: ancestryMemo, deadline: walkUntil });
      if (!resolved.ok) {
        if (ancestryOutOfTime(resolved)) {
          return { ok: false, status: 503, reason: 'weight_proof: still reading the history of your notes, try again shortly', preparing: true, retry_after: ANCESTRY_RETRY_S };
        }
        return { ok: false, status: 403, reason: `weight_proof: ${op.txid}:${op.vout} ${resolved.reason}` };
      }
      if (resolved.assetIdHex !== CANONICAL_TAC_ASSET_ID_HEX) {
        return { ok: false, status: 403, reason: `weight_proof: ${op.txid}:${op.vout} is not TAC` };
      }
      try { sumC = sumC.add(secp.ProjectivePoint.fromHex(bytesToHex(resolved.commitment))); }
      catch (e) { return { ok: false, status: 500, reason: `weight_proof: commitment decode failed: ${e.message || 'unknown'}` }; }
    }

    // (8) PRED_GE: bpRangeAggVerify against (C_sum − X·H) ⇒ sum ≥ X.
    const shifted = X === 0n ? sumC : sumC.add(PEDERSEN_H.multiply(X).negate());
    let verified;
    try { verified = bpRangeAggVerify([shifted], proof); }
    catch (e) { return { ok: false, status: 500, reason: `weight_proof: bulletproof threw: ${e.message || 'unknown'}` }; }
    if (!verified) return { ok: false, status: 403, reason: 'weight_proof: bulletproof verify failed' };

    return {
      ok: true,
      tier: X,
      holderPubkeyHex: bytesToHex(dec.holderPubkey).toLowerCase(),
      outpoints: dec.outpoints.map((o) => `${o.txid}:${o.vout}`),
    };
  }

  // ----------------------------------------------------------------------------
  // Ethereum-side (cTAC) threshold attestation.
  // Same homomorphic threshold idea as the Bitcoin path — EVM notes commit
  // value with the BYTE-IDENTICAL secp Pedersen H, so cTAC commitments sum into
  // the same BP+ range proof. Per note the worker re-derives the leaf
  // (keccak(asset‖cx‖cy‖owner)), verifies membership against the live on-chain
  // currentRoot() (the pool keeps only one root, so the path must be fresh),
  // checks the nullifier (keccak(cx‖cy‖"spent")) is unspent, and binds
  // ownership by owner == holder_pubkey[1:33] (the x-coord — exactly what the
  // Schnorr verify uses). Wire format (all big-endian 32-byte words unless noted):
  //   scope_id(32) ‖ asset_id(32) ‖ holder_pubkey(33) ‖ pool_root(32) ‖
  //   note_count(1) ‖ [ cx(32) cy(32) owner(32) leafIndex_LE(4) path(32*32) ]*N ‖
  //   attestation_len_LE(2) ‖ attestation ‖ holder_sig(64)
  // attestation = PRED_GE(1) ‖ X_LE(8) ‖ proofLen_LE(2) ‖ proof.
  const _EVM_NOTE_LEN = 32 + 32 + 32 + 4 + 32 * 32;   // 1124
  function decodeGovEvmEnvelope(bytes) {
    if (!(bytes instanceof Uint8Array)) return { ok: false, reason: 'not bytes' };
    const HEAD = 32 + 32 + 33 + 32 + 1;
    if (bytes.length < HEAD + _EVM_NOTE_LEN + 2 + 11 + 64) return { ok: false, reason: 'truncated' };
    let off = 0;
    const scopeId = bytes.slice(off, off += 32);
    const assetId = bytes.slice(off, off += 32);
    const holderPubkey = bytes.slice(off, off += 33);
    if (holderPubkey[0] !== 0x02 && holderPubkey[0] !== 0x03) return { ok: false, reason: 'holder_pubkey must be a compressed key (0x02/0x03)' };
    const poolRoot = bytes.slice(off, off += 32);
    const count = bytes[off]; off += 1;
    if (count < 1 || count > GOV_MAX_EVM_NOTES) return { ok: false, reason: `note_count out of range [1,${GOV_MAX_EVM_NOTES}]` };
    if (bytes.length < off + count * _EVM_NOTE_LEN + 2 + 11 + 64) return { ok: false, reason: 'truncated at notes' };
    const notes = [];
    for (let i = 0; i < count; i++) {
      const cx = bytes.slice(off, off += 32);
      const cy = bytes.slice(off, off += 32);
      const owner = bytes.slice(off, off += 32);
      const leafIndex = (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0; off += 4;
      const path = [];
      for (let j = 0; j < 32; j++) { path.push('0x' + bytesToHex(bytes.slice(off, off += 32))); }
      notes.push({ cx, cy, owner, leafIndex, path });
    }
    const attLen = bytes[off] | (bytes[off + 1] << 8); off += 2;
    if (bytes.length !== off + attLen + 64) return { ok: false, reason: 'length mismatch' };
    const attestation = bytes.slice(off, off += attLen);
    const holderSig = bytes.slice(off, off += 64);
    const preceding = bytes.slice(0, bytes.length - 64);
    return { ok: true, scopeId, assetId, holderPubkey, poolRoot, count, notes, attestation, holderSig, preceding };
  }

  // snapshotLeafCount: when set, only notes that existed at the snapshot (leafIndex below the pool's
  // nextLeafIndex then) count. A note moved to a new owner afterwards is a new, later leaf.
  // snapshotBlock: with a leaf count, a note spent AFTER that block still counts for the holder who owned it
  // then (as on Bitcoin); one spent by it does not. A spend after the snapshot cannot double-count: the TAC
  // it became is a later note, or a later ERC-20 balance, or a later Bitcoin output. Without a block
  // (a proposal that recorded none) a note must be unspent now.
  async function verifyGovEvmAttestation(env, envelopeBytes, expectedScope32, minTier, network, snapshotLeafCount = null, snapshotBlock = null) {
    if (!evmPool || !confidentialPoolAddrFor) return { ok: false, status: 501, reason: 'evm shielded voting not wired' };
    const poolAddr = confidentialPoolAddrFor(network);
    if (!poolAddr) return { ok: false, status: 501, reason: 'evm shielded voting not enabled (no confidential pool on this network)' };

    const dec = decodeGovEvmEnvelope(envelopeBytes);
    if (!dec.ok) return { ok: false, status: 400, reason: `evm_weight: ${dec.reason}` };
    // (1) holder_sig
    const sigMsg = sha256(concatBytes(GOV_EVM_DOMAIN, dec.preceding));
    if (!verifySchnorr(dec.holderSig, sigMsg, dec.holderPubkey.slice(1))) {
      return { ok: false, status: 403, reason: 'evm_weight: invalid holder_sig' };
    }
    // (2) scope, (3) asset
    if (bytesToHex(dec.scopeId) !== bytesToHex(expectedScope32)) return { ok: false, status: 403, reason: 'evm_weight: scope_id mismatch' };
    if (bytesToHex(dec.assetId).toLowerCase() !== CANONICAL_TAC_ASSET_ID_HEX) return { ok: false, status: 403, reason: 'evm_weight: asset_id is not canonical TAC' };

    // (4) freshness — the supplied pool_root must equal the live on-chain root
    // (the pool keeps a single currentRoot; a stale path won't match).
    const rootRes = await ethCall(network, poolAddr, '0x' + _SEL_CURRENT_ROOT);
    if (rootRes === null) return { ok: false, status: 502, reason: 'evm_weight: currentRoot() read failed' };
    const onchainRoot = rootRes.replace(/^0x/, '').toLowerCase().padStart(64, '0');
    if (onchainRoot !== bytesToHex(dec.poolRoot)) return { ok: false, status: 403, reason: 'evm_weight: pool_root is stale (rescan and rebuild paths)' };
    const poolRootHex = '0x' + bytesToHex(dec.poolRoot);

    // (5) per note: ownership, membership, unspent; accumulate commitment.
    const holderXonlyHex = bytesToHex(dec.holderPubkey.slice(1));
    const assetHex = '0x' + bytesToHex(dec.assetId);
    let sumC = PEDERSEN_ZERO;
    const seen = new Set();
    const nuls = [];
    for (const n of dec.notes) {
      const cxHex = '0x' + bytesToHex(n.cx), cyHex = '0x' + bytesToHex(n.cy), ownerHex = '0x' + bytesToHex(n.owner);
      const key = cxHex + cyHex;
      if (seen.has(key)) return { ok: false, status: 400, reason: 'evm_weight: duplicate note' };
      seen.add(key);
      if (bytesToHex(n.owner) !== holderXonlyHex) return { ok: false, status: 403, reason: 'evm_weight: note owner != holder' };
      if (snapshotLeafCount !== null && !(n.leafIndex < snapshotLeafCount)) {
        return { ok: false, status: 403, reason: `evm_weight: note ${n.leafIndex} did not exist at the snapshot` };
      }
      const leafHex = evmPool.leaf(assetHex, cxHex, cyHex, ownerHex);
      if (!evmPool.verifyPath(leafHex, n.leafIndex, n.path, poolRootHex)) {
        return { ok: false, status: 403, reason: `evm_weight: note ${n.leafIndex} not in pool tree` };
      }
      const nul = evmPool.nullifier(cxHex, cyHex).replace(/^0x/, '').padStart(64, '0').toLowerCase();
      nuls.push(nul);
      const spentRes = await ethGetStorageAt(network, poolAddr, _nullifierSpentSlot(nul));
      if (spentRes === null) return { ok: false, status: 502, reason: `evm_weight: nullifierSpent read failed for note ${n.leafIndex}` };
      let spent = false; try { spent = BigInt(spentRes) === 1n; } catch {}
      if (spent) {
        if (snapshotLeafCount === null || !Number.isInteger(snapshotBlock)) {
          return { ok: false, status: 403, reason: `evm_weight: note ${n.leafIndex} is spent` };
        }
        // Spent now: was it already spent at the snapshot block? Unspent-now notes never need this archive read.
        const atSnap = await ethGetStorageAt(network, poolAddr, _nullifierSpentSlot(nul), '0x' + snapshotBlock.toString(16), env);
        if (atSnap === null) return { ok: false, status: 502, reason: `evm_weight: nullifierSpent read at the snapshot block failed for note ${n.leafIndex} (needs an archive RPC: GOV_ETH_ARCHIVE_RPC)` };
        let spentAtSnap = true; try { spentAtSnap = BigInt(atSnap) === 1n; } catch {}
        if (spentAtSnap) return { ok: false, status: 403, reason: `evm_weight: note ${n.leafIndex} was spent by the snapshot` };
      }
      try { sumC = sumC.add(secp.ProjectivePoint.fromHex('04' + bytesToHex(n.cx) + bytesToHex(n.cy))); }
      catch (e) { return { ok: false, status: 400, reason: `evm_weight: bad commitment point at note ${n.leafIndex}` }; }
    }

    // (6) PRED_GE range proof over (C_sum − X·H).
    if (dec.attestation.length < 11) return { ok: false, status: 400, reason: 'evm_weight: attestation truncated' };
    if (dec.attestation[0] !== GOV_PRED_GE) return { ok: false, status: 403, reason: 'evm_weight: predicate is not PRED_GE' };
    let X = 0n;
    for (let i = 0; i < 8; i++) X |= BigInt(dec.attestation[1 + i]) << (8n * BigInt(i));
    if (!GOV_TIERS.some((t) => t === X)) return { ok: false, status: 403, reason: `evm_weight: threshold ${X} is not a recognised tier` };
    if (X < minTier) return { ok: false, status: 403, reason: `evm_weight: tier ${X} below minimum ${minTier}` };
    const proofLen = dec.attestation[9] | (dec.attestation[10] << 8);
    if (dec.attestation.length !== 11 + proofLen) return { ok: false, status: 400, reason: 'evm_weight: proof_len mismatch' };
    const proof = dec.attestation.slice(11, 11 + proofLen);
    const shifted = X === 0n ? sumC : sumC.add(PEDERSEN_H.multiply(X).negate());
    let verified;
    try { verified = bpRangeAggVerify([shifted], proof); }
    catch (e) { return { ok: false, status: 500, reason: `evm_weight: bulletproof threw: ${e.message || 'unknown'}` }; }
    if (!verified) return { ok: false, status: 403, reason: 'evm_weight: bulletproof verify failed' };

    return { ok: true, tier: X, holderPubkeyHex: bytesToHex(dec.holderPubkey).toLowerCase(), holderXonlyHex: holderXonlyHex.toLowerCase(), nuls };
  }

  // ---- PUBLIC path: EIP-191 recover + ERC20 balanceOf -----------------------
  function ethVoteMessage(idHex, choice, choiceLabel) {
    return `Tacit governance vote\nProposal: ${idHex}\nChoice: ${choice} — ${choiceLabel}\nThis casts a vote weighted by your public TAC balance. No funds move.`;
  }
  function eip191Hash(msg) {
    const m = enc(msg);
    return keccak256(concatBytes(enc(`\x19Ethereum Signed Message:\n${m.length}`), m));
  }
  function recoverEthAddr(msg, sigHex) {
    const sig = sigHex.replace(/^0x/, '').toLowerCase();
    if (sig.length !== 130) throw new Error('eth sig must be 65 bytes');
    const r = sig.slice(0, 64), s = sig.slice(64, 128);
    let v = parseInt(sig.slice(128, 130), 16);
    if (v >= 27) v -= 27;
    if (v !== 0 && v !== 1) throw new Error('bad recovery id');
    const sigObj = secp.Signature.fromCompact(r + s).addRecoveryBit(v);
    const pub = sigObj.recoverPublicKey(eip191Hash(msg));
    const xy = pub.toRawBytes(false).slice(1);
    return '0x' + bytesToHex(keccak256(xy).slice(12));
  }
  function govTacErc20(env, network) {
    const raw = network === 'mainnet' ? env.GOV_TAC_ERC20_MAINNET : env.GOV_TAC_ERC20_SIGNET;
    if (!raw || !/^0x[0-9a-fA-F]{40}$/.test(raw)) return null;
    return raw.toLowerCase();
  }
  // At `blockNumber` when given (a proposal's snapshot, needs an archive-capable read), else latest.
  async function readErc20Balance(env, network, token, addr, blockNumber = null) {
    // balanceOf(address) selector 0x70a08231
    const data = '0x70a08231' + '0'.repeat(24) + addr.replace(/^0x/, '').toLowerCase();
    let res;
    if (blockNumber !== null) {
      if (!ethCallAt) return null;
      res = await ethCallAt(env, network, token, data, '0x' + blockNumber.toString(16));
    } else {
      res = await ethCall(network, token, data);
    }
    if (!res || !/^0x[0-9a-fA-F]+$/.test(res)) return null;
    try { return BigInt(res); } catch { return null; }
  }

  // Whether the address that signed `message` (EIP-191) holds at least `minBase` TAC, in base units, in the canonical TAC ERC-20 at the latest block.
  // Discord can also opt in to the latest mainnet Precision farm stake; votes use separate snapshot reads.
  async function publicTacHolder(env, network, message, sigHex, minBase, opts) {
    if (!govTacErc20(env, network)) return { ok: false, status: 501, reason: 'the TAC ERC-20 is not configured on this network' };
    let addr;
    try { addr = recoverEthAddr(message, sigHex); }
    catch (e) { return { ok: false, status: 400, reason: `eth sig recover failed: ${e.message || 'unknown'}` }; }
    return publicTacHolding(env, network, addr, minBase, opts);
  }
  // The holdings half of that, for an address the caller has already shown to be the asker's (the Discord gate does, by ERC-1271, for a smart account).
  async function publicTacHolding(env, network, addr, minBase, { includePrecisionFarm = false } = {}) {
    const token = govTacErc20(env, network);
    if (!token) return { ok: false, status: 501, reason: 'the TAC ERC-20 is not configured on this network' };
    const bal = await readErc20Balance(env, network, token, addr);
    const weight = bal === null ? null : bal / GOV_ERC20_TO_BASE;
    if (weight !== null && weight >= minBase) return { ok: true, address: addr, weight };
    // Discord opts in to the deployed mainnet farm. Governance remains wallet-only.
    if (includePrecisionFarm && network === 'mainnet' && token === PRECISION_TAC.toLowerCase()) {
      try {
        const block = await ethBlockNumber(network);
        if (!Number.isSafeInteger(block) || block <= 0) throw new Error('block unavailable');
        const stake = await readPrecisionTacStake(({ to, data }) => ethCallAt(env, network, to, data, `0x${block.toString(16)}`), addr, { farm: FARM, pool: POOL });
        if (stake / GOV_ERC20_TO_BASE >= minBase) return { ok: true, address: addr, weight: stake / GOV_ERC20_TO_BASE };
      } catch {
        return { ok: false, status: 502, reason: 'the Precision farm balance could not be read, try again' };
      }
    }
    if (weight === null) return { ok: false, status: 502, reason: 'the TAC balance could not be read, try again' };
    return { ok: false, status: 403, reason: `${addr} holds less than the TAC required in its wallet or eligible farm` };
  }

  // ---- delegation ------------------------------------------------------------
  const big = (x) => { try { return BigInt(x || '0'); } catch { return 0n; } };
  const ZERO_ADDR = '0x' + '0'.repeat(40);
  // the delegation a holder had in force at `t` (seconds): the last change made by then, none when it was a take-back
  function delegationAt(rec, t) {
    let eff = null;
    for (const h of (rec && rec.history) || []) { if (h.at <= t) eff = h; else break; }
    return eff && eff.to ? eff : null;
  }
  // Who had pointed their TAC at `delegate` at time `t`, and what each held at the proposal's Ethereum snapshot block. `rights` 'all' counts
  // only those who also handed over the right to open proposals.
  //
  // The delegate's index (every address that ever pointed at it) is read in order, one KV page of GOV_DELEG_SCAN keys per request, and the
  // position reached and what was counted so far are kept per (scope, delegate) in KV (`dcKey`). The scope is the proposal id for a vote, or the
  // Ethereum snapshot block when a proposal is being opened. An entry that cannot count (no delegation in force at `t`, other rights, nothing held
  // at the snapshot block) is passed once and is not read again. Until the whole index has been passed the answer is `counting` (503, retry): a
  // part of the list is never returned as if it were the whole. A request that finds the count finished reads one key. A count for opening is read at the present time, so it is dropped when a delegation to or from the delegate has been made since (`dvKey`).
  // The state at a position depends only on what the index and the records say, so two requests counting at once reach the same state and the
  // later write of an earlier position is skipped. `stopAt` returns early once that much is already counted (the floor to open a proposal).
  // A balance that cannot be read fails the page: counting some of a delegate's holders and not others would be a wrong answer.
  async function delegatorsOf(env, network, snap, delegate, t, rights, { id = null, stopAt = null } = {}) {
    const token = govTacErc20(env, network);
    const none = { ok: true, list: [], total: 0n, sum: 0n, truncated: false };
    if (!token || !Number.isInteger(snap.eth_snapshot_block)) return none;
    const scope = id || `o${snap.eth_snapshot_block}`, ttl = id ? undefined : { expirationTtl: GOV_DELEG_OPEN_TTL_S };
    const sKey = dcKey(network, scope, delegate, rights);
    const stamp = id ? null : await env.REGISTRY_KV.get(dvKey(network, delegate));
    let st = await env.REGISTRY_KV.get(sKey, 'json');
    if (!st || st.v !== 1 || st.rights !== rights || !Array.isArray(st.found) || (st.stamp || null) !== stamp) st = { v: 1, t, rights, stamp, lc: null, read: 0, done: false, qualified: 0, sum: '0', found: [] };
    const result = (s) => {
      const list = s.found.map((d) => ({ a: d.a, w: BigInt(d.w) }));
      // `total` is what a vote carries (the largest GOV_MAX_DELEGATORS); `sum` is every holder who counts, which is what goes toward a floor
      return { ok: true, list, total: list.reduce((x, d) => x + d.w, 0n), sum: BigInt(s.sum), truncated: s.qualified > list.length, done: s.done };
    };
    const enough = (s) => stopAt !== null && BigInt(s.sum) >= stopAt;
    if (st.done || enough(st)) return result(st);
    const pre = drPrefix(network, delegate);
    const page = await env.REGISTRY_KV.list({ prefix: pre, limit: GOV_DELEG_SCAN, cursor: st.lc || undefined });
    const cands = page.keys.map((k) => k.name.slice(pre.length));
    const got = [];
    for (let i = 0; i < cands.length; i += 8) {
      const part = await Promise.all(cands.slice(i, i + 8).map(async (a) => {
        const eff = delegationAt(await env.REGISTRY_KV.get(dKey(network, a), 'json'), st.t);
        if (!eff || eff.to !== delegate || (rights === 'all' && eff.rights !== 'all')) return null;
        let w = null;
        const c = await env.REGISTRY_KV.get(dbKey(network, scope, a));
        if (c !== null) { try { w = BigInt(c); } catch { w = null; } }
        if (w === null) {
          const bal = await readErc20Balance(env, network, token, a, snap.eth_snapshot_block);
          if (bal === null) return { fail: true };
          w = bal / GOV_ERC20_TO_BASE;
          await env.REGISTRY_KV.put(dbKey(network, scope, a), w.toString(), ttl);
        }
        return w > 0n ? { a, w } : null;
      }));
      if (part.some((g) => g && g.fail)) return { ok: false, status: 502, reason: "a delegator's TAC balance at the snapshot could not be read, try again" };
      for (const g of part) if (g) got.push(g);
    }
    // the largest first, equal weights in the order the index gives them
    const merged = [...st.found.map((d) => ({ a: d.a, w: BigInt(d.w) })), ...got];
    merged.sort((x, y) => (y.w > x.w ? 1 : y.w < x.w ? -1 : 0));
    const next = {
      v: 1, t: st.t, rights, stamp, lc: page.cursor || null, read: st.read + cands.length,
      done: !!page.list_complete || !page.cursor,
      qualified: st.qualified + got.length,
      sum: (BigInt(st.sum) + got.reduce((x, d) => x + d.w, 0n)).toString(),
      found: merged.slice(0, GOV_MAX_DELEGATORS).map((d) => ({ a: d.a, w: d.w.toString() })),
    };
    // keep the furthest position: a request that read an earlier one does not set the count back
    if (next.read > 0) {
      const cur = await env.REGISTRY_KV.get(sKey, 'json');
      if (!cur || (cur.stamp || null) !== stamp || !(cur.read >= next.read)) await env.REGISTRY_KV.put(sKey, JSON.stringify(next), ttl);
    }
    if (next.done || enough(next)) return result(next);
    return {
      ok: false, status: 503, counting: true, retry_after: GOV_DELEG_RETRY_S, progress: { read: next.read },
      reason: `still counting the TAC delegated to this address (${next.read} holders checked so far), try again in a moment`,
    };
  }
  // the answer a route gives when a delegation count could not be finished: the page waits on `preparing` and `retry_after` for the chain reads
  const delegFail = (dres) => ({ error: dres.reason, ...(dres.counting ? { counting: true, preparing: true, retry_after: dres.retry_after, progress: dres.progress } : {}) });
  // A vote record holds the holder's own weight and the delegators its delegate was counting; a delegator who has voted on the proposal
  // since is left out, so the same TAC is never counted twice. The weight of the result is own plus the delegators still counted.
  function dedupeChain(records) {
    const mine = records.filter((r) => r.kind === 'private-chain').sort((a, b) => (b.issued || 0) - (a.issued || 0) || (b.voted_at || 0) - (a.voted_at || 0));
    if (mine.length < 2) return records;
    const taken = new Set(), drop = new Set();
    for (const r of mine) {
      const nfs = r.nfs || [];
      if (nfs.some((x) => taken.has(x))) { drop.add(r); continue; }
      for (const x of nfs) taken.add(x);
    }
    return drop.size ? records.filter((r) => !drop.has(r)) : records;
  }
  // Shielded-TAC (private-eth) votes: one per x-only holder key and one per note, the newest kept.
  function dedupeEth(records) {
    const mine = records.filter((r) => r.kind === 'private-eth').sort((a, b) => (b.voted_at || 0) - (a.voted_at || 0));
    if (mine.length < 2) return records;
    const holders = new Set(), taken = new Set(), drop = new Set();
    for (const r of mine) {
      const v = String(r.voter || '').toLowerCase();
      const holder = v.length === 66 ? v.slice(2) : v;
      const nuls = r.nuls || [];
      if (holders.has(holder) || nuls.some((x) => taken.has(x))) { drop.add(r); continue; }
      holders.add(holder);
      for (const x of nuls) taken.add(x);
    }
    return drop.size ? records.filter((r) => !drop.has(r)) : records;
  }
  function effectiveVotes(records) {
    records = dedupeEth(dedupeChain(records));
    const voted = new Set(records.filter((r) => r.kind === 'public').map((r) => String(r.voter || '').toLowerCase()));
    return records.map((r) => {
      if (!r.delegators || !r.delegators.length) return r;
      const ds = r.delegators.map((d) => ({ a: d.a, w: d.w, counted: !voted.has(d.a) }));
      const dw = ds.reduce((a, d) => (d.counted ? a + big(d.w) : a), 0n);
      return { ...r, own_weight: r.weight, delegated_weight: dw.toString(), delegators: ds, weight: (big(r.weight) + dw).toString() };
    });
  }

  // ---- tally / proposal lifecycle helpers -----------------------------------
  function emptyTally(n) { return { totals: new Array(n).fill('0'), voters: 0, total_weight: '0', public_voters: 0, private_voters: 0, chain_voters: 0, delegated_weight: '0' }; }
  // (a ruled proposal whose stored result was made without its rule, by a server that did not know it, has not been counted yet)
  const unruledResult = (p) => !!p.finalized && p.choice_rule === GOV_CHOICE_RULE && p.result?.choice_rule !== GOV_CHOICE_RULE;
  function statusOf(p) { return p.finalized && !unruledResult(p) ? 'closed' : (nowS() >= p.voting_ends_at ? 'ended' : 'active'); }

  // a chain vote's proofs stay in the stored record (and the pinned result); the live list shows how many
  const slimVote = (v) => { if (v.kind !== 'private-chain' || !v.proofs) return v; const { proofs, ...rest } = v; return { ...rest, proofs_n: proofs.length }; };
  function proposalPublicView(p, includeVotes, votes, env = null) {
    const v = {
      id: p.id, network: p.network, schema: p.schema,
      title: p.title, body: p.body, choices: p.choices, category: p.category,
      proposer_pubkey: p.proposer_pubkey,
      snapshot_height: p.snapshot_height, eth_snapshot_block: p.eth_snapshot_block ?? null,
      snapshot_leaf_count: p.snapshot_leaf_count ?? null,
      created_at: p.created_at, voting_ends_at: p.voting_ends_at,
      quorum: p.quorum, cid: p.cid || null, choice_rule: p.choice_rule || null,
      exec_target: p.exec_target || '', exec_note: p.exec_note || '',
      tally: p.tally, status: statusOf(p),
      finalized: !!p.finalized && !unruledResult(p), result: unruledResult(p) ? null : (p.result || null), result_cid: unruledResult(p) ? null : (p.result_cid || null),
      execution: p.execution || null,
      chain_vote: !!(chain && env && chain.enabled(env, p.network)),
      tier_step: p.tier_step || null,
    };
    if (includeVotes) v.votes = (votes || []).map(slimVote);
    return v;
  }

  // ---- the Ethereum snapshot, aligned to the Bitcoin one ---------------------
  // TAC can be bridged between the chains, so the two snapshots should be one moment: the Ethereum block is
  // the latest settled block (head minus the lag) whose timestamp is not after the Bitcoin snapshot block's.
  // Any step that cannot be read falls back to head minus the lag, the plain rule.
  const GOV_ETH_ALIGN_MAX_BLOCKS = 600;         // look back at most ~2 h of 12 s blocks
  const GOV_ETH_BLOCK_S = 12;

  async function btcBlockTime(env, network, height) {
    try {
      const a = await apiJson(env, `/blocks/${height}`, {}, network);   // Esplora: up to 10 blocks from `height` down
      const b = Array.isArray(a) ? a[0] : null;
      if (b && b.height === height && Number.isInteger(b.timestamp)) return b.timestamp;
    } catch {}
    return null;
  }
  async function ethBlockTime(network, n) {
    if (!ethRpc) return null;
    try {
      const b = await ethRpc(network, 'eth_getBlockByNumber', ['0x' + n.toString(16), false]);
      const t = b && /^0x[0-9a-fA-F]+$/.test(b.timestamp || '') ? Number(BigInt(b.timestamp)) : null;
      return Number.isSafeInteger(t) ? t : null;
    } catch { return null; }
  }
  // Largest block n <= ceiling with timestamp(n) <= ts, or null when it cannot be found within bounds.
  async function ethBlockAtOrBefore(network, ts, ceiling) {
    const floor = ceiling - GOV_ETH_ALIGN_MAX_BLOCKS;
    const tc = await ethBlockTime(network, ceiling);
    if (tc === null) return null;
    if (tc <= ts) return ceiling;                          // the settled head is not newer than the Bitcoin block
    let hi = ceiling, tHi = tc, lo = null;                 // hi: after ts; lo: at or before ts
    for (let i = 0; i < 16; i++) {
      let probe;
      if (lo === null) probe = Math.max(floor, hi - Math.max(1, Math.ceil((tHi - ts) / GOV_ETH_BLOCK_S)));
      else probe = (lo + hi) >> 1;
      const t = await ethBlockTime(network, probe);
      if (t === null) return null;
      if (t <= ts) lo = probe; else { hi = probe; tHi = t; }
      if (lo !== null && hi - lo === 1) return lo;
      if (lo === null && probe === floor) return null;     // even the oldest block we allow is after ts
    }
    return null;
  }

  // nextLeafIndex() of the confidential pool as it stood at an Ethereum block; null when unreadable.
  async function leafCountAt(env, network, block) {
    try {
      const poolAddr = confidentialPoolAddrFor ? confidentialPoolAddrFor(network) : null;
      if (!poolAddr || !_SEL_NEXT_LEAF_INDEX || !ethCallAt || !Number.isInteger(block)) return null;
      const r = await ethCallAt(env, network, poolAddr, '0x' + _SEL_NEXT_LEAF_INDEX, '0x' + block.toString(16));
      return r && /^0x[0-9a-fA-F]+$/.test(r) ? Number(BigInt(r)) : null;
    } catch { return null; }
  }

  // btcTs: the timestamp of the Bitcoin snapshot block, when known (see above).
  async function ethSnapshot(env, network, btcTs = null) {
    const out = { eth_snapshot_block: null, snapshot_leaf_count: null, snapshot_leaf_block: null };
    try {
      const head = ethBlockNumber ? await ethBlockNumber(network) : null;
      if (Number.isInteger(head) && head > GOV_ETH_SNAPSHOT_LAG) {
        const settled = head - GOV_ETH_SNAPSHOT_LAG;
        let block = settled;
        if (Number.isInteger(btcTs)) {
          const aligned = await ethBlockAtOrBefore(network, btcTs, settled);
          if (Number.isInteger(aligned) && aligned > 0) block = aligned;
        }
        out.eth_snapshot_block = block;
      }
    } catch {}
    // The note count is read at the SAME block as the ERC-20 balances. Read at head instead, TAC shielded
    // in the lag window would count twice: as an ERC-20 balance at the snapshot and as a note below the count.
    // When that block is unreadable (no archive answer) the count stays null and shielded voting is refused.
    const count = await leafCountAt(env, network, out.eth_snapshot_block);
    if (count !== null) { out.snapshot_leaf_count = count; out.snapshot_leaf_block = out.eth_snapshot_block; }
    return out;
  }

  // ====================== route handlers ======================================
  async function listProposals(env, network, url, cors) {
    const list = await env.REGISTRY_KV.list({ prefix: pPrefix(network), limit: 1000 });
    const out = (await getAll(env.REGISTRY_KV, list.keys)).map((p) => proposalPublicView(p, false, null, env));
    out.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
    const status = url.searchParams.get('status');
    const filtered = status ? out.filter((p) => p.status === status) : out;
    return jsonResponse({ proposals: filtered, chain_open: !!(chain && govTacErc20(env, network) && chain.enabled(env, network)) }, 200, cors);
  }

  async function getProposal(env, network, idHex, url, cors) {
    if (!/^[0-9a-f]{64}$/.test(idHex)) return jsonResponse({ error: 'bad proposal id' }, 400, cors);
    const p = await env.REGISTRY_KV.get(pKey(network, idHex), 'json');
    if (!p) return jsonResponse({ error: 'proposal not found' }, 404, cors);
    let votes = null;
    if (url.searchParams.get('votes') === '1') {
      const vl = await env.REGISTRY_KV.list({ prefix: vPrefix(network, idHex), limit: 1000 });
      votes = effectiveVotes(await getAll(env.REGISTRY_KV, vl.keys));
      votes.sort((a, b) => (b.voted_at || 0) - (a.voted_at || 0));
    }
    return jsonResponse({ proposal: proposalPublicView(p, votes !== null, votes, env) }, 200, cors);
  }

  async function createProposal(req, env, network, cors) {
    if (!filebaseConfigured(env)) return jsonResponse({ error: 'no pin provider configured' }, 500, cors);
    // per-IP daily cap (reuses the pin counter shape)
    const ip = req.headers.get('CF-Connecting-IP') || 'anon';
    const day = new Date().toISOString().slice(0, 10);
    const kvKey = `pin:${day}:${ipBucket(env, ip)}`;
    const dailyLimit = safeInt(env.DAILY_LIMIT, 20, { min: 0 });
    const prior = safeInt(await env.UPLOAD_KV.get(kvKey), 0, { min: 0 });
    if (prior >= dailyLimit) return jsonResponse({ error: 'daily limit reached' }, 429, cors);

    let body;
    try { body = await req.json(); } catch { return jsonResponse({ error: 'expected JSON body' }, 400, cors); }

    const title = String(body.title || '').trim();
    const text = String(body.body || '').trim();
    const choices = Array.isArray(body.choices) ? body.choices.map((c) => String(c).trim()) : null;
    const category = String(body.category || 'general');
    const endsAt = body.voting_ends_at | 0;
    const snapshotHeight = body.snapshot_height | 0;
    const quorum = String(body.quorum || '0');
    const proposerPub = String(body.proposer_pubkey || '').toLowerCase();
    const execTarget = String(body.exec_target || '').slice(0, 80);
    const execNote = String(body.exec_note || '').slice(0, 400);
    const envelopeHex = String(body.propose_envelope || '').toLowerCase();
    const ethProposal = body.kind === 'public';

    if (!title || title.length > GOV_MAX_TITLE) return jsonResponse({ error: `title required (1..${GOV_MAX_TITLE} chars)` }, 400, cors);
    if (text.length > GOV_MAX_BODY) return jsonResponse({ error: `body exceeds ${GOV_MAX_BODY} chars` }, 400, cors);
    if (!choices || choices.length < GOV_MIN_CHOICES || choices.length > GOV_MAX_CHOICES) {
      return jsonResponse({ error: `choices: ${GOV_MIN_CHOICES}..${GOV_MAX_CHOICES} options` }, 400, cors);
    }
    if (choices.some((c) => !c || c.length > 80)) return jsonResponse({ error: 'each choice 1..80 chars' }, 400, cors);
    if (new Set(choices).size !== choices.length) return jsonResponse({ error: 'choices must be distinct' }, 400, cors);
    const choicesErr = govChoicesError(choices);
    if (choicesErr) return jsonResponse({ error: `choices: ${choicesErr}` }, 400, cors);
    if (!GOV_CATEGORIES.includes(category)) return jsonResponse({ error: `category must be one of ${GOV_CATEGORIES.join(', ')}` }, 400, cors);
    if (!ethProposal && (!/^[0-9a-f]{66}$/.test(proposerPub) || !/^0[23]/.test(proposerPub))) return jsonResponse({ error: 'proposer_pubkey must be 33-byte compressed hex' }, 400, cors);
    const dur = endsAt - nowS();
    if (dur < GOV_MIN_DURATION_S || dur > GOV_MAX_DURATION_S) {
      return jsonResponse({ error: `voting window must be ${GOV_MIN_DURATION_S / 3600}h..${GOV_MAX_DURATION_S / 86400}d from now` }, 400, cors);
    }
    if (!ethProposal && !/^[0-9a-f]+$/.test(envelopeHex)) return jsonResponse({ error: 'propose_envelope (hex) required' }, 400, cors);

    // An Ethereum holder opens a proposal with a wallet signature: the signer must have held the floor of
    // public TAC at the Ethereum snapshot. The Bitcoin snapshot is the server's own current tip.
    // `chain_weight` { snapshot_height, eth_snapshot_block, issued, proofs }: Tacit chain TAC counted with it, proven against a snapshot this API
    // handed out (GET /governance/propose-snapshot).
    let ethSnapEarly = null, ethProposer = null, tipEarly = null, chainTier = null;
    const chainWeight = ethProposal && body.chain_weight && typeof body.chain_weight === 'object' ? body.chain_weight : null;
    if (ethProposal) {
      const token = govTacErc20(env, network);
      if (!token) return jsonResponse({ error: 'public ETH proposals not enabled (TAC ERC20 not live on this network yet)' }, 501, cors);
      const ethSig = String(body.eth_sig || '');
      if (!/^0x[0-9a-fA-F]{130}$/.test(ethSig)) return jsonResponse({ error: 'eth_sig (65-byte hex) required' }, 400, cors);
      try { ethProposer = recoverEthAddr(govEthProposeMessage({ network, title, body: text, choices, category, voting_ends_at: endsAt, quorum, exec_target: execTarget, exec_note: execNote }), ethSig); }
      catch (e) { return jsonResponse({ error: 'eth sig recover failed: ' + (e.message || 'unknown') }, 400, cors); }
      // The Bitcoin snapshot is this tip, so the Ethereum one is aligned to its block time. With chain TAC, both are the ones the proof was made against.
      for (let i = 0; i < 2 && tipEarly === null; i++) { try { tipEarly = await fetchTipHeight(env, network); } catch { tipEarly = null; } }
      if (chainWeight) {
        if (!chain || !chain.enabled(env, network)) return jsonResponse({ error: 'Tacit chain TAC cannot count here' }, 501, cors);
        if (tipEarly === null) return jsonResponse({ error: 'chain tip unavailable, retry shortly' }, 502, cors);
        const h = chainWeight.snapshot_height, b = chainWeight.eth_snapshot_block;
        const handed = Number.isSafeInteger(h) && Number.isSafeInteger(b) ? await env.REGISTRY_KV.get(ptKey(network, h, b), 'json') : null;
        if (!handed || h > tipEarly || h < tipEarly - GOV_CHAIN_OPEN_MAX_AGE) return jsonResponse({ error: 'that took too long and its snapshot went stale, try again' }, 409, cors);
        ethSnapEarly = { eth_snapshot_block: handed.eth_snapshot_block, snapshot_leaf_count: handed.snapshot_leaf_count, snapshot_leaf_block: handed.snapshot_leaf_block };
        if (ethSnapEarly.snapshot_leaf_count === null) {
          const count = await leafCountAt(env, network, ethSnapEarly.eth_snapshot_block);
          if (count !== null) { ethSnapEarly.snapshot_leaf_count = count; ethSnapEarly.snapshot_leaf_block = ethSnapEarly.eth_snapshot_block; }
        }
        tipEarly = h;      // the snapshot's own height from here on: its age against the tip was held above
      } else {
        ethSnapEarly = await ethSnapshot(env, network, tipEarly === null ? null : await btcBlockTime(env, network, tipEarly));
      }
      if (!Number.isInteger(ethSnapEarly.eth_snapshot_block)) return jsonResponse({ error: 'Ethereum snapshot unavailable, retry shortly' }, 502, cors);
      const bal = await readErc20Balance(env, network, token, ethProposer, ethSnapEarly.eth_snapshot_block);
      if (bal === null) return jsonResponse({ error: 'balance read at the snapshot block failed (needs an archive RPC: GOV_ETH_ARCHIVE_RPC)' }, 502, cors);
      const floorBase = proposeFloor(env);
      // TAC that holders have handed over together with the right to open proposals counts toward the floor
      let held = bal / GOV_ERC20_TO_BASE;
      if (held < floorBase) {
        const dres = await delegatorsOf(env, network, ethSnapEarly, ethProposer, nowS(), 'all', { stopAt: floorBase - held });
        if (!dres.ok) return jsonResponse(delegFail(dres), dres.status, cors);
        held += dres.sum;
      }
      // Still short: what the opener proves from the Tacit chain at the same Ethereum block. TAC there is in the chain's contract, in no wallet.
      if (held < floorBase && chainWeight) {
        const message = govEthProposeMessage({ network, title, body: text, choices, category, voting_ends_at: endsAt, quorum, exec_target: execTarget, exec_note: execNote });
        const bindId = govChainProposeId({ message, proposer: ethProposer, snapshotHeight: tipEarly, ethBlock: ethSnapEarly.eth_snapshot_block });
        const v = await chain.verifyOpening(env, network, ethSnapEarly.eth_snapshot_block, bindId, { issued: chainWeight.issued, proofs: chainWeight.proofs });
        if (!v.ok) return jsonResponse({ error: v.reason, ...(v.preparing ? { preparing: true, retry_after: v.retry_after } : {}) }, v.status || 403, cors);
        chainTier = v.weight;
        held += v.weight;
      }
      if (held < floorBase) return jsonResponse({ error: `opening a proposal needs ${floorBase / TAC} TAC held at the snapshot, or handed to you with the right to open proposals` }, 403, cors);
    }

    // Weight is judged at the snapshot, so it must be now: a proposal cannot pick a past height where some
    // holder had more, or a future one nobody can prove against yet.
    let tip = tipEarly;
    for (let i = 0; i < 2 && tip === null; i++) { try { tip = await fetchTipHeight(env, network); } catch { tip = null; } }
    if (tip === null) return jsonResponse({ error: 'chain tip unavailable, retry shortly' }, 502, cors);
    const snapshotHeightUsed = ethProposal ? tip : snapshotHeight;
    if (!(snapshotHeightUsed <= tip && snapshotHeightUsed >= tip - GOV_SNAPSHOT_MAX_AGE)) {
      return jsonResponse({ error: `snapshot_height must be the current Bitcoin tip (${tip}, within ${GOV_SNAPSHOT_MAX_AGE} blocks)` }, 400, cors);
    }

    const content = {
      network, title, body: text, choices, category,
      snapshot_height: snapshotHeightUsed, voting_ends_at: endsAt, quorum,
      proposer_pubkey: ethProposal ? ethProposer : proposerPub, exec_target: execTarget, exec_note: execNote,
    };
    const { contentHash, idHex } = deriveProposalId(content);

    // proposer must clear the propose floor AND authorise this exact content
    let proposerTier = null;
    if (!ethProposal) {
      const minPropose = proposeFloor(env);
      let envBytes;
      try { envBytes = hexToBytes(envelopeHex); } catch { return jsonResponse({ error: 'bad envelope hex' }, 400, cors); }
      const v = await verifyThresholdAttestation(env, envBytes, GOV_PROPOSE_DOMAIN, proposeScopeId(contentHash), minPropose, network);
      if (!v.ok) return jsonResponse({ error: v.reason, ...(v.preparing ? { preparing: true, retry_after: v.retry_after } : {}) }, v.status || 403, cors);
      if (v.holderPubkeyHex !== proposerPub) return jsonResponse({ error: 'envelope holder != proposer_pubkey' }, 403, cors);
      proposerTier = v.tier;
    }

    const existing = await env.REGISTRY_KV.get(pKey(network, idHex), 'json');
    if (existing) return jsonResponse({ error: 'identical proposal already exists', id: idHex }, 409, cors);

    // Ethereum-side snapshot, fixed at creation: the block public TAC balances are read at, and how many
    // pool notes existed (cTAC votes count only those). Best-effort: when unreadable, those vote kinds are
    // refused for this proposal rather than weighed without a snapshot.
    const ethSnap = ethSnapEarly || await ethSnapshot(env, network, await btcBlockTime(env, network, snapshotHeightUsed));

    // pin the canonical proposal blob to IPFS
    // the step its Bitcoin votes may prove in, fixed here so that it is the same for every voter from the first vote to the last
    const steps = { tier_step: GOV_TIER_STEP.toString() };
    // what the opener showed from the Tacit chain, when it was needed: the tier, not the notes
    const shown = chainTier !== null ? { proposer_chain_tier: chainTier.toString() } : {};
    const blob = { schema: 'tacit-governance-proposal-v1', id: idHex, ...content, ...ethSnap, ...steps, choice_rule: GOV_CHOICE_RULE, created_at: nowS(), proposer_tier: proposerTier !== null ? proposerTier.toString() : null, ...shown };
    let pinned;
    try { pinned = await pinFileToIpfs(env, enc(JSON.stringify(blob)), 'application/json', 'tacit-gov-proposal'); }
    catch (e) { return jsonResponse({ error: e.msg || 'pin failed' }, e.status || 502, cors); }

    const record = {
      schema: 'tacit-governance-proposal-v1', id: idHex, ...content, ...ethSnap, ...steps, choice_rule: GOV_CHOICE_RULE,
      created_at: nowS(), cid: pinned.cid, proposer_tier: proposerTier !== null ? proposerTier.toString() : null,
      ...shown, tally: emptyTally(choices.length), finalized: false,
    };
    await env.REGISTRY_KV.put(pKey(network, idHex), JSON.stringify(record));
    await env.UPLOAD_KV.put(kvKey, String(prior + 1), { expirationTtl: 90000 });
    return jsonResponse({ ok: true, id: idHex, cid: pinned.cid, proposal: proposalPublicView(record, false, null, env) }, 200, cors);
  }

  async function castVote(req, env, network, idHex, cors) {
    if (!/^[0-9a-f]{64}$/.test(idHex)) return jsonResponse({ error: 'bad proposal id' }, 400, cors);
    const p = await env.REGISTRY_KV.get(pKey(network, idHex), 'json');
    if (!p) return jsonResponse({ error: 'proposal not found' }, 404, cors);
    if (p.finalized) return jsonResponse({ error: 'proposal is closed' }, 409, cors);
    if (nowS() >= p.voting_ends_at) return jsonResponse({ error: 'voting window has ended' }, 409, cors);

    let body;
    try { body = await req.json(); } catch { return jsonResponse({ error: 'expected JSON body' }, 400, cors); }
    const choice = body.choice | 0;
    if (choice < 0 || choice >= p.choices.length) return jsonResponse({ error: 'choice out of range' }, 400, cors);
    const kind = body.kind === 'public' ? 'public' : (body.kind === 'private-eth' ? 'private-eth' : (body.kind === 'private-chain' ? 'private-chain' : 'private'));

    let leafFix = null;
    let proofId = null;
    let voterKey, voterId, weight, tier = null, outpoints = null, delegators = null, delegTruncated = false, ballot = null, legacyKey = null, ethNuls = null;

    if (kind === 'private-chain') {
      if (!chain) return jsonResponse({ error: 'chain voting is not enabled here' }, 501, cors);
      const v = await chain.verifyBallot(env, network, p, idHex, { ...body, choice });
      if (!v.ok) return jsonResponse({ error: v.reason, ...(v.preparing ? { preparing: true, retry_after: v.retry_after } : {}) }, v.status || 403, cors);
      ballot = v;
      voterId = chain.voterLabel(v.nfs);
      voterKey = 'chain-' + bytesToHex(sha256(enc(v.nfs[0]))).slice(0, 32);
      weight = v.weight; tier = v.tier;
    } else if (kind === 'private-eth') {
      const envelopeHex = String(body.weight_envelope || '').toLowerCase();
      if (!/^[0-9a-f]+$/.test(envelopeHex)) return jsonResponse({ error: 'weight_envelope (hex) required' }, 400, cors);
      let envBytes;
      try { envBytes = hexToBytes(envelopeHex); } catch { return jsonResponse({ error: 'bad envelope hex' }, 400, cors); }
      // A proposal with a snapshot must have its note count; one created before snapshots existed has neither.
      if (p.snapshot_height > 0 && !Number.isInteger(p.snapshot_leaf_count)) {
        return jsonResponse({ error: 'shielded-TAC voting is unavailable for this proposal (no note snapshot was recorded)' }, 409, cors);
      }
      // A proposal opened before the count was read at the Ethereum snapshot block has one read at head
      // (no `snapshot_leaf_block`): TAC shielded in that gap would count twice. Re-read it at the block once,
      // keep the lower figure, and store it with the vote.
      if (Number.isInteger(p.snapshot_leaf_count) && Number.isInteger(p.eth_snapshot_block) && p.snapshot_leaf_block !== p.eth_snapshot_block) {
        const fixed = await leafCountAt(env, network, p.eth_snapshot_block);
        if (fixed === null) return jsonResponse({ error: 'the note count at the snapshot block could not be read (needs an archive RPC: GOV_ETH_ARCHIVE_RPC); retry shortly' }, 502, cors);
        p.snapshot_leaf_count = Math.min(p.snapshot_leaf_count, fixed);
        p.snapshot_leaf_block = p.eth_snapshot_block;
        leafFix = { count: p.snapshot_leaf_count, block: p.snapshot_leaf_block };
      }
      const v = await verifyGovEvmAttestation(env, envBytes, voteScopeId(idHex, choice), GOV_TIERS[0], network,
        Number.isInteger(p.snapshot_leaf_count) ? p.snapshot_leaf_count : null,
        Number.isInteger(p.eth_snapshot_block) ? p.eth_snapshot_block : null);
      if (!v.ok) return jsonResponse({ error: v.reason }, v.status || 403, cors);
      voterId = v.holderPubkeyHex;
      // keyed on the x-only key: the prefix byte is not covered by the signature or the note owner
      voterKey = 'ceth-' + bytesToHex(sha256(enc(v.holderXonlyHex))).slice(0, 32);
      legacyKey = 'ceth-' + bytesToHex(sha256(enc(voterId))).slice(0, 32);
      ethNuls = v.nuls;
      proofId = bytesToHex(sha256(envBytes));
      weight = v.tier; tier = v.tier;
    } else if (kind === 'private') {
      const envelopeHex = String(body.weight_envelope || '').toLowerCase();
      if (!/^[0-9a-f]+$/.test(envelopeHex)) return jsonResponse({ error: 'weight_envelope (hex) required' }, 400, cors);
      let envBytes;
      try { envBytes = hexToBytes(envelopeHex); } catch { return jsonResponse({ error: 'bad envelope hex' }, 400, cors); }
      const v = await verifyThresholdAttestation(env, envBytes, GOV_VOTE_DOMAIN, voteScopeId(idHex, choice), GOV_TIERS[0], network,
        p.snapshot_height > 0 ? p.snapshot_height : null, p.tier_step || null);
      if (!v.ok) return jsonResponse({ error: v.reason, ...(v.preparing ? { preparing: true, retry_after: v.retry_after } : {}) }, v.status || 403, cors);
      voterId = v.holderPubkeyHex;
      voterKey = 'btc-' + bytesToHex(sha256(enc(voterId))).slice(0, 32);
      weight = v.tier; tier = v.tier; outpoints = v.outpoints;
      proofId = bytesToHex(sha256(envBytes));
    } else {
      const token = govTacErc20(env, network);
      if (!token) return jsonResponse({ error: 'public ETH voting not enabled (TAC ERC20 not live on this network yet)' }, 501, cors);
      const ethSig = String(body.eth_sig || '');
      if (!/^0x?[0-9a-fA-F]{130}$/.test(ethSig.replace(/^0x/, '0x'))) return jsonResponse({ error: 'eth_sig (65-byte hex) required' }, 400, cors);
      let addr;
      try { addr = recoverEthAddr(ethVoteMessage(idHex, choice, p.choices[choice]), ethSig); }
      catch (e) { return jsonResponse({ error: 'eth sig recover failed: ' + (e.message || 'unknown') }, 400, cors); }
      if (!Number.isInteger(p.eth_snapshot_block)) {
        return jsonResponse({ error: 'public voting is unavailable for this proposal (no Ethereum snapshot was recorded)' }, 409, cors);
      }
      const bal = await readErc20Balance(env, network, token, addr, p.eth_snapshot_block);
      if (bal === null) return jsonResponse({ error: 'balance read at the snapshot block failed (needs an archive RPC: GOV_ETH_ARCHIVE_RPC)' }, 502, cors);
      // The ERC-20 has 18 decimals; weights are in TAC base units (8 decimals), the same as the private tiers.
      const w = bal / GOV_ERC20_TO_BASE;
      // TAC that holders pointed at this address when the proposal opened votes with it
      const dres = await delegatorsOf(env, network, p, addr, p.created_at || 0, 'vote', { id: idHex });
      if (!dres.ok) return jsonResponse(delegFail(dres), dres.status, cors);
      if (w <= 0n && dres.list.length === 0) return jsonResponse({ error: 'address held no TAC at the snapshot' }, 403, cors);
      delegators = dres.list.map((d) => ({ a: d.a, w: d.w.toString() }));
      delegTruncated = !!dres.truncated;
      voterId = addr;
      voterKey = 'eth-' + addr.replace(/^0x/, '');
      weight = w;
    }

    // The weight checks above can run past the deadline; a vote is stored only while the window is open.
    if (nowS() >= p.voting_ends_at) return jsonResponse({ error: 'voting window has ended' }, 409, cors);
    let existing = await env.REGISTRY_KV.get(vKey(network, idHex, voterKey), 'json');
    // a vote stored under the earlier key (the full 33-byte key) is replaced by this one
    const legacy = legacyKey && legacyKey !== voterKey ? await env.REGISTRY_KV.get(vKey(network, idHex, legacyKey), 'json') : null;
    if (legacy) existing = existing || legacy;
    const replaced = [];
    if (ballot) {
      // a ballot replaces the earlier ones it shares a note with, and only when its signed time is newer: an old one posted again cannot undo it
      const keys = await listAllKeys(env.REGISTRY_KV, vKey(network, idHex, 'chain-'), 500);
      const mine = new Set(ballot.nfs);
      for (const rec of await Promise.all(keys.map(async (k) => ({ k: k.name, r: await env.REGISTRY_KV.get(k.name, 'json') })))) {
        if (!rec.r || !(rec.r.nfs || []).some((x) => mine.has(x))) continue;
        const same = rec.r.choice === choice && rec.r.issued === body.issued && JSON.stringify(rec.r.nfs) === JSON.stringify(ballot.nfs);
        if (same) return jsonResponse({ ok: true, unchanged: true, weight: String(rec.r.weight), tier: rec.r.tier, revote: false, tally: p.tally, chain: { proofs: (rec.r.proofs || []).length, notes: rec.r.nfs.length } }, 200, cors);
        if ((rec.r.issued || 0) >= body.issued) return jsonResponse({ error: 'a newer vote from these notes is recorded' }, 409, cors);
        replaced.push(rec.k);
        existing = existing || rec.r;
      }
    }
    // each proof is counted once
    const proofKey = proofId ? `govu:${network}:${idHex}:${proofId}` : null;
    if (proofKey && existing && existing.proof_id !== proofId && await env.REGISTRY_KV.get(proofKey)) {
      return jsonResponse({ error: 'a later vote is recorded; make a new proof to change it' }, 409, cors);
    }
    const record = {
      proposal_id: idHex, network, kind, choice, weight: weight.toString(),
      tier: tier !== null ? tier.toString() : null, voter: voterId, outpoints,
      voted_at: nowS(), revote: !!existing,
    };
    if (delegators && delegators.length) record.delegators = delegators;
    if (ethNuls) record.nuls = ethNuls;
    if (ballot) {
      Object.assign(record, { nfs: ballot.nfs, issued: body.issued, proofs: ballot.proofs });
      for (const k of replaced) if (k !== vKey(network, idHex, voterKey)) await env.REGISTRY_KV.delete(k);
    }
    if (proofKey) { record.proof_id = proofId; await env.REGISTRY_KV.put(proofKey, '1'); }
    await env.REGISTRY_KV.put(vKey(network, idHex, voterKey), JSON.stringify(record));
    if (legacy) await env.REGISTRY_KV.delete(vKey(network, idHex, legacyKey));

    // running tally — recompute from the live vote set (authoritative, immune
    // to lost read-modify-write races; bounded by GOV_MAX_VOTES_SNAPSHOT).
    const { tally, votes } = await tallyOf(env, network, idHex, p.choices.length);
    // The record is read again so a close or an execution link written while this vote was checked is not written over.
    const cur = await env.REGISTRY_KV.get(pKey(network, idHex), 'json');
    if (cur && !cur.finalized) {
      cur.tally = tally;
      // the note count re-read at the snapshot block is kept on the record, so later votes do not read it again
      if (leafFix && cur.snapshot_leaf_block !== leafFix.block) {
        cur.snapshot_leaf_count = Number.isInteger(cur.snapshot_leaf_count) ? Math.min(cur.snapshot_leaf_count, leafFix.count) : leafFix.count;
        cur.snapshot_leaf_block = leafFix.block;
      }
      await env.REGISTRY_KV.put(pKey(network, idHex), JSON.stringify(cur));
    }

    // what this vote counts for now: its own TAC and the delegators it carries who have not voted themselves
    const mine = votes.find((v) => v.voter === voterId && v.kind === record.kind);
    const counted = mine ? big(mine.weight) : weight;
    const extra = mine && mine.delegators ? { own_weight: weight.toString(), delegated_weight: mine.delegated_weight, delegators: mine.delegators.length } : {};
    if (ballot) extra.chain = { proofs: ballot.proofs.length, notes: ballot.nfs.length };
    if (delegTruncated) extra.delegators_truncated = true;
    return jsonResponse({ ok: true, weight: counted.toString(), tier: tier !== null ? tier.toString() : null, revote: !!existing, tally, ...extra }, 200, cors);
  }

  // The tally and the votes it came from (a delegate's carrying the TAC pointed at it that has not voted on its own).
  async function tallyOf(env, network, idHex, nChoices) {
    const t = emptyTally(nChoices);
    const totals = new Array(nChoices).fill(0n);
    let total = 0n, pub = 0, priv = 0, chn = 0, voters = 0, deleg = 0n;
    const keys = await listAllKeys(env.REGISTRY_KV, vPrefix(network, idHex), GOV_MAX_VOTES_SNAPSHOT);
    const votes = effectiveVotes(await getAll(env.REGISTRY_KV, keys));
    for (const rec of votes) {
      const w = big(rec.weight);
      const ci = rec.choice | 0;
      if (ci < 0 || ci >= nChoices) continue;
      totals[ci] += w; total += w; voters += 1;
      if (rec.delegated_weight) deleg += big(rec.delegated_weight);
      if (rec.kind === 'public') pub += 1; else if (rec.kind === 'private-chain') chn += 1; else priv += 1;
    }
    t.totals = totals.map((x) => x.toString());
    t.total_weight = total.toString();
    t.voters = voters; t.public_voters = pub; t.private_voters = priv; t.chain_voters = chn; t.delegated_weight = deleg.toString();
    return { tally: t, votes };
  }
  const recomputeTally = async (env, network, idHex, nChoices) => (await tallyOf(env, network, idHex, nChoices)).tally;

  async function finalize(env, network, idHex, cors) {
    if (!/^[0-9a-f]{64}$/.test(idHex)) return jsonResponse({ error: 'bad proposal id' }, 400, cors);
    const p = await env.REGISTRY_KV.get(pKey(network, idHex), 'json');
    if (!p) return jsonResponse({ error: 'proposal not found' }, 404, cors);
    if (nowS() < p.voting_ends_at) return jsonResponse({ error: 'voting window still open' }, 409, cors);
    // A proposal is counted by the rule it opened under, and by no other. One whose rule this code does not know is left open for code that
    // does; one whose stored choices do not fit its rule is not counted at all. A result recorded for a ruled proposal by code that did not
    // know the rule (a server rolled back for a time) is not that proposal's result: it is counted again here.
    if (p.choice_rule && p.choice_rule !== GOV_CHOICE_RULE) return jsonResponse({ error: `this proposal opened under a rule this server does not know (${String(p.choice_rule).slice(0, 40)})` }, 409, cors);
    if (p.choice_rule && govChoicesError(p.choices)) return jsonResponse({ error: 'the stored choices do not fit the rule this proposal opened under' }, 409, cors);
    const unruled = unruledResult(p);
    if (p.finalized && !unruled) return jsonResponse({ ok: true, already: true, result: p.result, result_cid: p.result_cid }, 200, cors);

    // the votes for the permanent snapshot are the ones the tally counted, a delegate's with the holders it carried
    const { tally, votes } = await tallyOf(env, network, idHex, p.choices.length);

    const totals = tally.totals.map((x) => BigInt(x));
    let winner = -1, winnerW = -1n;
    totals.forEach((w, i) => { if (w > winnerW) { winnerW = w; winner = i; } });
    // under the yes / no / abstain rule the sides decide: Abstain cannot win, and a proposal No leads has not passed
    const sides = p.choice_rule === GOV_CHOICE_RULE ? govSideResult(p.choices, totals) : null;
    if (sides) { winner = sides.winner; winnerW = winner >= 0 ? totals[winner] : 0n; }
    const totalW = BigInt(tally.total_weight);
    const quorum = (() => { try { return BigInt(p.quorum || '0'); } catch { return 0n; } })();
    const quorumMet = totalW >= quorum;
    const result = {
      winner, winner_choice: winner >= 0 ? p.choices[winner] : null,
      winner_weight: winnerW < 0n ? '0' : winnerW.toString(),
      total_weight: totalW.toString(), quorum: quorum.toString(), quorum_met: quorumMet,
      passed: sides ? quorumMet && sides.yes > sides.no : quorumMet && winner >= 0 && winnerW > 0n,
      ...(sides ? { choice_rule: p.choice_rule, yes_weight: sides.yes.toString(), no_weight: sides.no.toString(), abstain_weight: sides.abstain.toString() } : {}),
      finalized_at: nowS(),
    };

    let resultCid = null;
    if (filebaseConfigured(env)) {
      const snapshot = {
        schema: 'tacit-governance-result-v1', id: idHex, network,
        title: p.title, choices: p.choices, category: p.category, cid: p.cid || null,
        voting_ends_at: p.voting_ends_at, tally, result, votes,
      };
      try { const pinned = await pinFileToIpfs(env, enc(JSON.stringify(snapshot)), 'application/json', 'tacit-gov-result'); resultCid = pinned.cid; }
      catch { resultCid = null; }   // pin failure shouldn't block finalization
    }

    if (unruled && !result.passed) delete p.execution;      // a link made on the strength of the result this replaces
    p.tally = tally; p.finalized = true; p.result = result; p.result_cid = resultCid;
    await env.REGISTRY_KV.put(pKey(network, idHex), JSON.stringify(p));
    return jsonResponse({ ok: true, result, result_cid: resultCid, tally }, 200, cors);
  }

  // Record the multisig transaction that carried out a passed proposal. Only the operator links it (bearer
  // GOV_EXEC_TOKEN), and only a transaction the chain confirms: successful, sent to the ops multisig, mined
  // after voting ended. So a proposal page can show "executed in <tx>" and nobody can attach an unrelated one.
  function tokenOk(req, env) {
    const want = env.GOV_EXEC_TOKEN;
    if (!want || want.length < 16) return false;
    const m = (req.headers.get('Authorization') || '').match(/^Bearer (.+)$/);
    if (!m || m[1].length !== want.length) return false;
    let diff = 0;
    for (let i = 0; i < want.length; i++) diff |= m[1].charCodeAt(i) ^ want.charCodeAt(i);
    return diff === 0;
  }
  async function recordExecution(req, env, network, idHex, cors) {
    if (!tokenOk(req, env)) return jsonResponse({ error: 'unauthorized' }, 401, cors);
    if (!ethRpc) return jsonResponse({ error: 'execution checks are not wired' }, 501, cors);
    const p = await env.REGISTRY_KV.get(pKey(network, idHex), 'json');
    if (!p) return jsonResponse({ error: 'proposal not found' }, 404, cors);
    if (!p.finalized || !p.result?.passed) return jsonResponse({ error: 'only a finalized, passed proposal has an execution' }, 409, cors);
    // (a result recorded for a ruled proposal without its rule is not its result: finalize counts it again)
    if (p.choice_rule && p.result?.choice_rule !== p.choice_rule) return jsonResponse({ error: 'this proposal has to be finalized again under the rule it opened under' }, 409, cors);
    let body;
    try { body = await req.json(); } catch { return jsonResponse({ error: 'expected JSON body' }, 400, cors); }
    const txHash = String(body.tx_hash || '').toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(txHash)) return jsonResponse({ error: 'tx_hash must be a 32-byte hex hash' }, 400, cors);

    const multisig = String(env.GOV_EXEC_MULTISIG || GOV_EXEC_MULTISIG_DEFAULT).toLowerCase();
    const [tx, receipt] = await Promise.all([
      ethRpc(network, 'eth_getTransactionByHash', [txHash]),
      ethRpc(network, 'eth_getTransactionReceipt', [txHash]),
    ]);
    if (!tx || !receipt) return jsonResponse({ error: 'transaction not found (or not mined yet)' }, 404, cors);
    if (receipt.status !== '0x1') return jsonResponse({ error: 'transaction reverted' }, 403, cors);
    if (String(tx.to || '').toLowerCase() !== multisig) return jsonResponse({ error: 'transaction was not sent to the ops multisig' }, 403, cors);
    const block = await ethRpc(network, 'eth_getBlockByNumber', [receipt.blockNumber, false]);
    const ts = block && block.timestamp ? parseInt(block.timestamp, 16) : null;
    if (!Number.isInteger(ts)) return jsonResponse({ error: 'block lookup failed, retry shortly' }, 502, cors);
    if (ts < p.voting_ends_at) return jsonResponse({ error: 'transaction predates the end of voting' }, 403, cors);

    p.execution = { tx_hash: txHash, block: parseInt(receipt.blockNumber, 16), timestamp: ts, recorded_at: nowS() };
    await env.REGISTRY_KV.put(pKey(network, idHex), JSON.stringify(p));
    return jsonResponse({ ok: true, execution: p.execution }, 200, cors);
  }

  // GET /governance/proposal/:id/chain: the Tacit chain as it stood at the proposal's Ethereum snapshot (what a holder proves against)
  async function getChain(env, network, idHex, cors) {
    if (!chain) return jsonResponse({ error: 'chain voting is not enabled here' }, 501, cors);
    const p = await env.REGISTRY_KV.get(pKey(network, idHex), 'json');
    if (!p) return jsonResponse({ error: 'proposal not found' }, 404, cors);
    const r = await chain.snapshotFor(env, network, p);
    if (!r.ok) return jsonResponse({ error: r.reason, ...(r.preparing ? { preparing: true, retry_after: r.retry_after } : {}) }, r.status || 502, cors);
    return jsonResponse({ ok: true, snapshot: r.snapshot, tiers: GOV_TIERS.map(String) }, 200, cors);
  }
  // GET /governance/propose-snapshot: what to prove Tacit chain TAC against when opening a proposal. One is picked per Bitcoin block, the same two
  // snapshots an opening without chain TAC would get, and remembered so that the proposal can be checked against it.
  async function proposeSnapshot(env, network, cors) {
    if (!chain || !govTacErc20(env, network) || !chain.enabled(env, network)) return jsonResponse({ error: 'Tacit chain TAC cannot count here' }, 501, cors);
    let tip = null;
    for (let i = 0; i < 2 && tip === null; i++) { try { tip = await fetchTipHeight(env, network); } catch { tip = null; } }
    if (tip === null) return jsonResponse({ error: 'chain tip unavailable, retry shortly' }, 502, cors);
    let pick = await env.REGISTRY_KV.get(plKey(network), 'json');
    if (!pick || pick.snapshot_height !== tip) {
      const ts = await btcBlockTime(env, network, tip);
      if (ts === null) return jsonResponse({ error: 'the Bitcoin block time could not be read, retry shortly' }, 502, cors);
      const snap = await ethSnapshot(env, network, ts);
      if (!Number.isInteger(snap.eth_snapshot_block)) return jsonResponse({ error: 'Ethereum snapshot unavailable, retry shortly' }, 502, cors);
      pick = { snapshot_height: tip, ...snap };
      // by its own key first: whoever reads it as the newest must find it there
      await env.REGISTRY_KV.put(ptKey(network, tip, pick.eth_snapshot_block), JSON.stringify(pick), { expirationTtl: GOV_CHAIN_OPEN_TTL_S });
      await env.REGISTRY_KV.put(plKey(network), JSON.stringify(pick), { expirationTtl: GOV_CHAIN_OPEN_TTL_S });
    }
    const r = await chain.snapshotFor(env, network, pick);
    if (!r.ok) return jsonResponse({ error: r.reason, ...(r.preparing ? { preparing: true, retry_after: r.retry_after } : {}) }, r.status || 502, cors);
    return jsonResponse({ ok: true, snapshot_height: pick.snapshot_height, eth_snapshot_block: pick.eth_snapshot_block, snapshot: r.snapshot, floor: proposeFloor(env).toString(), tiers: GOV_TIERS.map(String) }, 200, cors);
  }
  // the cron tick: keep the chain index current and the open proposals' snapshots built, so a first vote does not wait for either
  async function chainWarm(env, network = 'mainnet') {
    if (!chain || !chain.enabled(env, network)) return;
    await chain.advance(env, network, { budgetMs: 90_000 });
    const list = await env.REGISTRY_KV.list({ prefix: pPrefix(network), limit: 1000 });
    for (const p of await getAll(env.REGISTRY_KV, list.keys)) if (!p.finalized && nowS() < p.voting_ends_at && Number.isInteger(p.eth_snapshot_block)) await chain.snapshotFor(env, network, p);
  }

  // ---- delegation routes -------------------------------------------------------
  // POST /governance/delegate  { delegate: '0x…' | '', rights: 'vote' | 'all', issued, eth_sig }
  // The signer hands the TAC in its wallet to `delegate`, or takes it back (an empty delegate). It counts on proposals that open after it.
  async function setDelegation(req, env, network, cors) {
    if (!govTacErc20(env, network)) return jsonResponse({ error: 'delegation is not enabled (TAC ERC20 not live on this network yet)' }, 501, cors);
    let body;
    try { body = await req.json(); } catch { return jsonResponse({ error: 'expected JSON body' }, 400, cors); }
    const delegate = String(body.delegate || '').toLowerCase();
    const revoke = delegate === '';
    if (!revoke && (!/^0x[0-9a-f]{40}$/.test(delegate) || delegate === ZERO_ADDR)) return jsonResponse({ error: 'delegate must be an Ethereum address' }, 400, cors);
    const rights = revoke ? 'vote' : body.rights;
    if (!GOV_DELEGATE_RIGHTS.includes(rights)) return jsonResponse({ error: `rights must be one of ${GOV_DELEGATE_RIGHTS.join(', ')}` }, 400, cors);
    const issued = body.issued | 0, now = nowS();
    if (Math.abs(now - issued) > GOV_DELEG_SKEW_S) return jsonResponse({ error: 'the signed time is too far from now, check your clock and sign again' }, 400, cors);
    const ethSig = String(body.eth_sig || '');
    if (!/^0x[0-9a-fA-F]{130}$/.test(ethSig)) return jsonResponse({ error: 'eth_sig (65-byte hex) required' }, 400, cors);
    let addr;
    try { addr = recoverEthAddr(govDelegateMessage({ network, delegate, rights, issued }), ethSig); }
    catch (e) { return jsonResponse({ error: 'eth sig recover failed: ' + (e.message || 'unknown') }, 400, cors); }
    if (addr === delegate) return jsonResponse({ error: 'you cannot delegate to your own address' }, 400, cors);

    const rec = (await env.REGISTRY_KV.get(dKey(network, addr), 'json')) || { history: [] };
    const last = rec.history[rec.history.length - 1] || null;
    // a signature is good once: an older one cannot undo a newer choice
    if (last && issued <= last.issued) return jsonResponse({ error: 'a newer delegation from this address is already recorded' }, 409, cors);
    if (revoke && !(last && last.to)) return jsonResponse({ ok: true, delegation: null, unchanged: true }, 200, cors);
    if (!revoke && last && last.to === delegate && last.rights === rights) return jsonResponse({ ok: true, delegation: { to: last.to, rights: last.rights, at: last.at }, unchanged: true }, 200, cors);
    if (last && now - last.at < GOV_DELEG_MIN_GAP_S) {
      return jsonResponse({ error: `wait ${Math.ceil((GOV_DELEG_MIN_GAP_S - (now - last.at)) / 60)} more minute(s) before changing your delegation again` }, 429, cors);
    }
    if (!revoke) {
      // pointing at someone takes TAC held now, so an address with none cannot fill a delegate's list
      const bal = await readErc20Balance(env, network, govTacErc20(env, network), addr);
      if (bal === null) return jsonResponse({ error: 'the TAC balance could not be read, try again' }, 502, cors);
      if (bal / GOV_ERC20_TO_BASE < GOV_DELEG_MIN_BASE) return jsonResponse({ error: `${addr} holds less than 1 TAC, so there is nothing to delegate` }, 403, cors);
    }
    // The change takes effect from the moment it is written, not from when the request began: a proposal that opened while the balance was
    // being read is judged without it. (The wait between two changes was checked against the earlier time, so two stored changes are never closer than the wait.)
    const at = nowS();
    rec.history.push({ to: revoke ? null : delegate, rights, at, issued });
    if (rec.history.length > GOV_DELEG_MAX_HISTORY) rec.history.splice(0, rec.history.length - GOV_DELEG_MAX_HISTORY);
    // the change mark is written on both sides of the record, so a count made for opening a proposal while this ran is dropped, even if a write fails between
    const marked = [...new Set([last && last.to, revoke ? null : delegate])].filter(Boolean);
    const mark = () => `${at}.${Math.random().toString(36).slice(2, 10)}`;
    for (const to of marked) await env.REGISTRY_KV.put(dvKey(network, to), mark());
    if (!revoke) await env.REGISTRY_KV.put(drPrefix(network, delegate) + addr, '1');
    await env.REGISTRY_KV.put(dKey(network, addr), JSON.stringify(rec));
    for (const to of marked) await env.REGISTRY_KV.put(dvKey(network, to), mark());
    // dropped after the writes, so a read running alongside cannot keep the earlier list
    forgetDelegView(network, last && last.to); forgetDelegView(network, revoke ? null : delegate);
    return jsonResponse({ ok: true, delegation: revoke ? null : { to: delegate, rights, at } }, 200, cors);
  }

  // What delegation does on one proposal, read the way a vote there reads it: whom this address's TAC follows (`delegate`), what a vote from
  // this address adds (`count`, `weight`), whom it leaves out for voting themselves (`voted`), and who points here now but did not when the
  // proposal opened (`later`: that TAC is not carried there). `unread` when a balance at the snapshot could not be read.
  async function delegationOn(env, network, p, address, mine, pointing) {
    const t = p.created_at || 0;
    const hasVoted = async (a) => (await env.REGISTRY_KV.get(vKey(network, p.id, 'eth-' + a.slice(2)))) != null;
    const eff = delegationAt(mine, t);
    const since = pointing.filter((d) => delegationAt(d.rec, t)?.to !== address);
    const later = (await Promise.all(since.map((d) => hasVoted(d.address)))).filter((v) => !v).length;
    const out = { id: p.id, delegate: eff ? { to: eff.to, rights: eff.rights } : null, later };
    const dres = await delegatorsOf(env, network, p, address, t, 'vote', { id: p.id });
    if (!dres.ok) return { ...out, unread: true, ...(dres.counting ? { counting: true, progress: dres.progress } : {}) };
    const voted = await Promise.all(dres.list.map((d) => hasVoted(d.a)));
    const counted = dres.list.filter((_, i) => !voted[i]);
    // (`truncated`, only when it is so: more holders delegate here than the largest GOV_MAX_DELEGATORS a vote counts)
    return { ...out, count: counted.length, weight: counted.reduce((a, d) => a + d.w, 0n).toString(), voted: dres.list.length - counted.length, ...(dres.truncated ? { truncated: true } : {}) };
  }

  // GET /governance/delegation?address=0x…[&proposal=<id>]  who this address points at now, and who points at it (with what they hold now);
  // with an open proposal's id, also what delegation does there (`on_proposal`)
  const delegView = new Map();   // `${network}:${address}` -> { at, found, truncated }
  const forgetDelegView = (network, a) => { if (a) delegView.delete(`${network}:${a}`); };
  async function getDelegation(env, network, url, cors) {
    const address = String(url.searchParams.get('address') || '').toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(address)) return jsonResponse({ error: 'address must be an Ethereum address' }, 400, cors);
    const mine = await env.REGISTRY_KV.get(dKey(network, address), 'json');
    const last = mine && mine.history[mine.history.length - 1];
    const out = { address, delegate: last && last.to ? { to: last.to, rights: last.rights, at: last.at } : null, delegated_to_you: { count: 0, weight: '0', delegators: [], truncated: false } };
    const token = govTacErc20(env, network);
    const id = String(url.searchParams.get('proposal') || '').toLowerCase();
    const p = /^[0-9a-f]{64}$/.test(id) ? await env.REGISTRY_KV.get(pKey(network, id), 'json') : null;
    const onProposal = !!(p && statusOf(p) === 'active');
    let found = [];
    if (token) {
      // The plain view of an address is kept for a minute in this isolate (compact rows only). A read with an open proposal
      // needs each delegator's record, so it always scans; the scan is the same bounded one as before.
      const ck = `${network}:${address}`;
      const hit = onProposal ? null : delegView.get(ck);
      let truncated;
      if (hit && Date.now() - hit.at < GOV_DELEG_VIEW_TTL_MS) { found = hit.found; truncated = hit.truncated; }
      else {
        const pre = drPrefix(network, address);
        const keys = await listAllKeys(env.REGISTRY_KV, pre, GOV_DELEG_SCAN + 1);
        const cands = keys.slice(0, GOV_DELEG_SCAN).map((k) => k.name.slice(pre.length));
        truncated = keys.length > GOV_DELEG_SCAN;
        let unread = false;
        for (let i = 0; i < cands.length; i += 8) {
          const got = await Promise.all(cands.slice(i, i + 8).map(async (a) => {
            const rec = await env.REGISTRY_KV.get(dKey(network, a), 'json');
            const cur = rec && rec.history[rec.history.length - 1];
            if (!cur || cur.to !== address) return null;
            const bal = await readErc20Balance(env, network, token, a);
            if (bal === null) unread = true;
            const w = bal === null ? 0n : bal / GOV_ERC20_TO_BASE;
            return w > 0n ? { address: a, rights: cur.rights, weight: w, rec } : null;
          }));
          for (const g of got) if (g) found.push(g);
        }
        found.sort((x, y) => (y.weight > x.weight ? 1 : y.weight < x.weight ? -1 : 0));
        delegView.delete(ck);
        if (!unread) {
          if (delegView.size >= GOV_DELEG_VIEW_MAX) delegView.delete(delegView.keys().next().value);
          delegView.set(ck, { at: Date.now(), found: found.map((d) => ({ address: d.address, rights: d.rights, weight: d.weight })), truncated });
        }
      }
      out.delegated_to_you = {
        count: found.length, weight: found.reduce((a, d) => a + d.weight, 0n).toString(), truncated,
        // what those listed here hold who also handed over the right to open proposals: the part of `weight` that goes toward the floor
        open_weight: found.filter((d) => d.rights === 'all').reduce((a, d) => a + d.weight, 0n).toString(),
        delegators: found.slice(0, 25).map((d) => ({ address: d.address, rights: d.rights, weight: d.weight.toString() })),
      };
    }
    if (onProposal) out.on_proposal = await delegationOn(env, network, p, address, mine, found);
    return jsonResponse(out, 200, cors);
  }

  // ---- public router ---------------------------------------------------------
  async function handle(req, env, url, network, cors, ctx) {
    const path = url.pathname;
    if (path === '/governance/proposals' && req.method === 'GET') return listProposals(env, network, url, cors);
    if (path === '/governance/proposals' && req.method === 'POST') return createProposal(req, env, network, cors);
    if (path === '/governance/propose-snapshot' && req.method === 'GET') return proposeSnapshot(env, network, cors);
    if (path === '/governance/delegate' && req.method === 'POST') return setDelegation(req, env, network, cors);
    if (path === '/governance/delegation' && req.method === 'GET') return getDelegation(env, network, url, cors);
    let m = path.match(/^\/governance\/proposal\/([0-9a-f]{64})$/);
    if (m && req.method === 'GET') return getProposal(env, network, m[1], url, cors);
    m = path.match(/^\/governance\/proposal\/([0-9a-f]{64})\/vote$/);
    if (m && req.method === 'POST') return castVote(req, env, network, m[1], cors);
    m = path.match(/^\/governance\/proposal\/([0-9a-f]{64})\/chain$/);
    if (m && req.method === 'GET') return getChain(env, network, m[1], cors);
    m = path.match(/^\/governance\/proposal\/([0-9a-f]{64})\/finalize$/);
    if (m && req.method === 'POST') return finalize(env, network, m[1], cors);
    m = path.match(/^\/governance\/proposal\/([0-9a-f]{64})\/execution$/);
    if (m && req.method === 'POST') return recordExecution(req, env, network, m[1], cors);
    return null;   // not a governance route — let index.js fall through
  }

  // every proposal of a network as the public list shows it, newest first (the same view GET /governance/proposals gives): for the Discord feed (govern-feed.js)
  async function listPublic(env, network) {
    const list = await env.REGISTRY_KV.list({ prefix: pPrefix(network), limit: 1000 });
    return (await getAll(env.REGISTRY_KV, list.keys)).map((p) => proposalPublicView(p, false, null, env)).sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  }

  return { handle, listPublic, publicTacHolder, publicTacHolding, chainWarm, GOV_TIERS, GOV_TIER_STEP, GOV_CATEGORIES, GOV_PROPOSE_MIN_DEFAULT, GOV_CHOICE_RULE };
}
