// The session of a hash-lock swap: the ORDER and the DEADLINES (contracts/sp1/confidential/DESIGN-btc-pool-pq.md
// §6), as one pure state machine. `apply(state, event)` is the only way it moves and throws on anything the
// protocol does not allow at that point; `duty(state)` says what this party must do now.
//
//   1  B locks the BTC first (only Bitcoin has timelocks).
//   2  N waits for the lock to be `minDepth` deep, then funds the joint note (pool authority kind 2).
//   3  B checks the joint note against its OWN tree root, and only then gives its signature on `redeem`.
//   4  N redeems before t_r = lockHeight + t1 - delta. The redeem witness publishes x_N, so B sweeps the note.
//   5  Or t1 passes: B refunds, which publishes x_B, so N recovers the note.
//
// THE TWO RULES WORTH A MODULE.
// 1. B SIGNS ONLY AFTER IT HAS CHECKED. `accept` is the only event that lets B hand over its redeem signature,
//    and it needs a note that `checkJointNote` rebuilt from the shared opening and B's own terms. N can fund
//    the note any time after the lock is deep, so B's signature is the only gate B has.
// 2. REDEEM IS A RACE N MUST NOT ENTER LATE. A redeem that loses to the refund has published x_N for nothing:
//    B would hold the BTC and x_N. So N stops at t_r and `redeem-broadcast` is refused from then on.
//
// Pure: no network, no clock of its own (the tip is an event), no key material.

import { noteLeaf, valueCommitment, nkTag, authJoint, hashLock, rootFromPath, toHex } from './btc-pool-pq.js';
import { seqBlocks } from './pq-swap-btc.js';

export const ROLE = Object.freeze({ N: 'N', B: 'B' });
export const PHASE = Object.freeze({
  terms: 'terms', locked: 'locked', confirmed: 'confirmed', funded: 'funded', accepted: 'accepted',
  redeemed: 'redeemed', swept: 'swept', refunded: 'refunded', recovered: 'recovered', aborted: 'aborted',
});
export const FINAL = Object.freeze(['swept', 'recovered']);

const asBytes = (b) => (b instanceof Uint8Array ? b : Uint8Array.from(b));
const fault = (m) => { throw new Error(`pq-swap-session: ${m}`); };
const u32 = (x, name) => (Number.isInteger(x) && x >= 0 && x <= 0xffffffff ? x : fault(`${name} must be a block height`));
const frozen = (s) => Object.freeze({ ...s, log: Object.freeze([...s.log]) });

/**
 * B's check of the joint note N funded. Everything is rebuilt from the shared opening and B's OWN terms (its
 * key's authority, N's key's authority, both locks), then the leaf must be in B's own tree at B's own root.
 * Returns the leaf; throws on any mismatch. `path` and `root` come from B's own scan of the pool.
 */
export function checkJointNote({ asset, value, blinding, nk, authB, authN, hN, hB, leafIndex, path, root }) {
  const auth = authJoint(authB, hN, authN, hB);   // slot 0: B's key with N's lock; slot 1: N's key with B's lock
  const leaf = noteLeaf(asset, valueCommitment(value, blinding), auth, nkTag(nk));
  const reached = rootFromPath(leaf, leafIndex, path);
  if (toHex(reached) !== toHex(root)) fault('the joint note is not in your tree under these terms');
  return leaf;
}

/** Opens a session from the agreed terms. `hN`/`hB` are the hash-locks, so the preimages never enter here. */
export function openSession({ role, asset, v, price, t1, delta, minDepth = 1, hN, hB, KN, KB }) {
  if (role !== ROLE.N && role !== ROLE.B) fault('a role is N (the note) or B (the BTC)');
  seqBlocks(t1);
  if (!Number.isInteger(delta) || delta < 1 || delta >= t1) fault('the margin must be at least one block and shorter than t1');
  if (!Number.isInteger(minDepth) || minDepth < 1) fault('a depth of at least one block');
  if (typeof v !== 'bigint' || v <= 0n) fault('the note amount is a positive bigint');
  if (!Number.isInteger(price) || price <= 0) fault('the price is a positive number of sats');
  if (toHex(asBytes(hN)) === toHex(asBytes(hB))) fault('the two locks must differ, or one preimage opens both');
  return frozen({
    role, phase: PHASE.terms, terms: { asset: asBytes(asset), v, price, t1, delta, minDepth, hN: asBytes(hN), hB: asBytes(hB), KN: asBytes(KN), KB: asBytes(KB) },
    lock: null, note: null, sigB: null, redeemBroadcast: false, learned: null, tip: null, log: [{ at: null, what: 'terms', role }],
  });
}

export function deadlines(s) {
  if (!s.lock) return null;
  const { t1, delta } = s.terms;
  return { refundValidAt: s.lock.height + t1, redeemBy: s.lock.height + t1 - delta };
}

const WAIT = (why, by) => ({ do: 'wait', why, ...(by === undefined ? {} : { by }) });

export function duty(s) {
  const d = deadlines(s);
  const late = d && s.tip !== null && s.tip >= d.redeemBy;
  switch (s.phase) {
    case PHASE.terms: return s.role === ROLE.B ? { do: 'broadcast-lock', why: 'the BTC side always locks first' } : WAIT('B to broadcast the lock');
    case PHASE.locked: return WAIT(`the lock to reach ${s.terms.minDepth} confirmations`);
    case PHASE.confirmed:
      if (s.role === ROLE.N) return late ? { do: 'abort', why: 't_r has passed before the note was funded' } : { do: 'fund-note', why: 'spend into the joint note and send B the opening and the index', by: d.redeemBy };
      return s.tip !== null && s.tip >= d.refundValidAt ? { do: 'broadcast-refund', why: 'N never funded and t1 has passed' } : WAIT('N to fund the joint note', d.refundValidAt);
    case PHASE.funded:
      if (s.role === ROLE.B) return s.tip !== null && s.tip >= d.refundValidAt ? { do: 'broadcast-refund', why: 'you never accepted and t1 has passed' } : { do: 'check-note', why: 'rebuild the leaf against your own root before signing redeem' };
      return late ? { do: 'abort', why: 'no signature from B before t_r' } : WAIT('B’s redeem signature', d.redeemBy);
    case PHASE.accepted:
      if (s.role === ROLE.B) return s.tip !== null && s.tip >= d.refundValidAt && !s.redeemSeen ? { do: 'broadcast-refund', why: 'N did not redeem in time' } : WAIT('N to redeem, after which x_N is yours to sweep with');
      if (!late) return { do: s.redeemBroadcast ? 'bump-redeem' : 'broadcast-redeem', why: 'take the BTC; it publishes x_N', by: d.redeemBy };
      return { do: 'abort', why: 't_r has passed: a redeem now could lose to the refund after publishing x_N' };
    case PHASE.redeemed: return s.role === ROLE.B ? { do: 'sweep-note', why: 'x_N is public; there is no deadline on the sweep' } : { do: 'none', why: 'you have the BTC' };
    case PHASE.refunded: return s.role === ROLE.N ? { do: 'recover-note', why: 'x_B is public: spend the joint note back to yourself' } : { do: 'none', why: 'you have your BTC back' };
    case PHASE.aborted: return s.role === ROLE.B && s.tip !== null && s.tip >= d.refundValidAt ? { do: 'broadcast-refund', why: 't1 has passed' } : WAIT('t1, when the refund becomes valid', d && d.refundValidAt);
    default: return { do: 'none', why: 'the swap is over' };
  }
}

const ALLOWED = Object.freeze({
  'lock-seen': [PHASE.terms],
  depth: [PHASE.locked, PHASE.confirmed],
  funded: [PHASE.confirmed],
  accept: [PHASE.funded],
  'sig-from-b': [PHASE.funded],
  'redeem-broadcast': [PHASE.accepted],
  'redeem-confirmed': [PHASE.accepted],
  'refund-confirmed': [PHASE.confirmed, PHASE.funded, PHASE.accepted, PHASE.aborted],
  swept: [PHASE.redeemed],
  recovered: [PHASE.refunded],
  abort: [PHASE.confirmed, PHASE.funded, PHASE.accepted],
  tick: null,
});

export function apply(state, event) {
  const s = state, e = event || fault('an event'), t = e.t;
  if (!(t in ALLOWED)) fault(`${t} is not an event of a hash-lock swap`);
  if (FINAL.includes(s.phase) && t !== 'tick') fault(`the swap is already ${s.phase}`);
  if (ALLOWED[t] && !ALLOWED[t].includes(s.phase)) fault(`${t} is out of order: the session is at ${s.phase}`);
  const log = [...s.log, { at: s.tip, what: t }];
  const out = (patch) => frozen({ ...s, ...patch, log });
  switch (t) {
    case 'tick': {
      const tip = u32(e.tip, 'tip');
      if (s.tip !== null && tip < s.tip) fault('the tip cannot go backwards');
      return frozen({ ...s, tip, log: s.log });
    }
    case 'lock-seen': return out({ phase: PHASE.locked, lock: { txid: String(e.txid), height: u32(e.height, 'height'), depth: 1 } });
    case 'depth': {
      const depth = Number(e.depth);
      if (!Number.isInteger(depth) || depth < 1) fault('a depth of at least one');
      if (depth < s.lock.depth) fault('a confirmation cannot be taken back; a reorg ends the session');
      return out({ lock: { ...s.lock, depth }, phase: depth >= s.terms.minDepth ? PHASE.confirmed : PHASE.locked });
    }
    case 'funded': {
      // N raises it when it funds; B raises it when ITS OWN scan of the pool shows the note, with that leaf.
      const d = deadlines(s);
      if (s.role === ROLE.N && s.tip !== null && s.tip >= d.redeemBy) fault('t_r has passed: funding now leaves no time to redeem');
      if (!e.leaf) fault('the funded leaf');
      return out({ phase: PHASE.funded, note: { leaf: asBytes(e.leaf), index: e.index ?? null } });
    }
    case 'accept': {
      if (s.role !== ROLE.B) fault('only B accepts the note');
      // B passes what checkJointNote returned: a leaf rebuilt from B's own terms and found in B's own tree.
      if (!e.leaf) fault('the leaf checkJointNote returned');
      if (toHex(asBytes(e.leaf)) !== toHex(s.note.leaf)) fault('that is not the note N funded');
      return out({ phase: PHASE.accepted, sigB: 'given' });
    }
    case 'sig-from-b': {
      if (s.role !== ROLE.N) fault('N receives B’s signature');
      const sig = asBytes(e.sig ?? fault('the signature'));
      if (sig.length !== 64) fault('a signature is 64 bytes');
      return out({ phase: PHASE.accepted, sigB: sig });
    }
    case 'redeem-broadcast': {
      if (s.role !== ROLE.N) fault('redeem is N’s to broadcast');
      const d = deadlines(s);
      if (s.tip === null) fault('the tip is unknown, so t_r cannot be checked');
      if (s.tip >= d.redeemBy) fault(`t_r has passed (${s.tip} ≥ ${d.redeemBy}): a redeem now could lose to the refund after publishing x_N`);
      return out({ redeemBroadcast: true });
    }
    case 'redeem-confirmed': {
      if (s.role === ROLE.N && !s.redeemBroadcast) fault('a redeem that was never broadcast cannot confirm');
      return out({ phase: PHASE.redeemed, learned: s.role === ROLE.B ? 'xN' : null });
    }
    case 'refund-confirmed': {
      if (!s.lock) fault('no lock has been seen');
      const height = u32(e.height, 'height');
      const d = deadlines(s);
      if (height < d.refundValidAt) fault(`refund cannot confirm before t1 (${height} < ${d.refundValidAt})`);
      return out({ phase: PHASE.refunded, learned: s.role === ROLE.N ? 'xB' : null });
    }
    case 'abort': return out({ phase: PHASE.aborted });
    case 'swept': if (s.role !== ROLE.B) fault('the sweep is B’s'); return out({ phase: PHASE.swept });
    case 'recovered': if (s.role !== ROLE.N) fault('the recovery is N’s'); return out({ phase: PHASE.recovered });
    default: return fault(`${t} has no transition`);
  }
}

export const replay = (state, events) => events.reduce(apply, state);
export { hashLock };
