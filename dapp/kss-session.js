// The session of a key-share swap: the ORDER and the DEADLINES of DESIGN-btc-pool-native-peg.md §1.2.
//
// The other three modules each do one thing and hold no state: dapp/kss.js the key shares, dapp/kss-tx.js
// the five Bitcoin transactions, dapp/kss-pool.js the joint note. What is left is the part a swap actually
// goes wrong in — doing something in the wrong order, or one block too late — and that is all this is:
//
//   `apply(state, event)`   the only way the state moves. An event the protocol does not allow at that
//                           point throws, because every one of them is a counterparty misbehaving.
//   `duty(state)`           what this party must do NOW, and why. A caller drives the swap by doing it.
//
// Pure: no network, no clock of its own, no key material. The tip height comes in as an event, so a test
// can run a whole swap, and both roles, in a few microseconds.
//
// THE THREE RULES WORTH A MODULE.
//
// 1. NOBODY SIGNS BEFORE IT HAS CHECKED. `B` cannot reach the state that emits the `redeem` pre-signature
//    before `accept` has carried a note that passed kss-pool's `checkJointNote` against B's OWN root at
//    B's OWN depth. `N` cannot fund the joint note before the lock has the depth N chose. Each is enforced
//    as a missing transition, not as advice.
//
// 2. ONE NONCE SIGNS ONCE. A MuSig2 secnonce that signs two messages hands its key away. The session
//    tracks every nonce by its pubnonce (the public name of a secnonce), binds it to one transaction and
//    one sighash, and refuses to let it sign twice or sign a message it was not generated for. Re-making
//    the graph voids every nonce under it, because the sighashes changed.
//
// 3. REDEEM IS A RACE N MUST NOT ENTER LATE. `redeem` and `cancel` spend the same output, and a BROADCAST
//    redeem publishes x_N even when cancel wins. So N's deadline is t_r = t1 − Δ, counted from the height
//    the lock confirmed at: before it, N broadcasts and fee-bumps; at or after it, `broadcast-redeem` is
//    refused for good and the duty becomes abort. Δ is the margin N wants for confirmation.
//
// Heights are Bitcoin heights and every lock in §1.2 is RELATIVE (BIP-68), so the deadlines are
//   cancel valid at   lock.height + t1
//   N redeems by      lock.height + t1 − Δ
//   punish valid at   cancel.height + t2
// and B's refund has no lock of its own: it is valid the moment cancel confirms, and B wants it in before
// punish does, or N takes the BTC and keeps the note.

import { checkShares, jointKey } from './kss.js';
import { swapKey, buildGraph, sighash, adaptorFor, seqBlocks } from './kss-tx.js';

export const ROLE = Object.freeze({ N: 'N', B: 'B' });
/** The pre-signed transactions a session carries nonces and signatures for. */
export const PRESIGNED = Object.freeze(['cancel', 'refund', 'punish', 'redeem']);
export const PHASE = Object.freeze({
  terms: 'terms', graph: 'graph', nonces: 'nonces', presigned: 'presigned',
  locked: 'locked', confirmed: 'confirmed', funded: 'funded', accepted: 'accepted',
  redeemed: 'redeemed', swept: 'swept',
  aborted: 'aborted', cancelled: 'cancelled', refunded: 'refunded', recovered: 'recovered', punished: 'punished',
});
/** Nothing moves out of these. */
export const FINAL = Object.freeze(['swept', 'recovered', 'punished']);

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const asBytes = (b) => (b instanceof Uint8Array ? b : Uint8Array.from(b));
const frozen = (s) => Object.freeze({ ...s, log: Object.freeze([...s.log]) });
const fault = (m) => { throw new Error(`kss-session: ${m}`); };
const u32 = (x, name) => (Number.isInteger(x) && x >= 0 && x <= 0xffffffff ? x : fault(`${name} must be a block height`));

/**
 * Opens a session from the agreed terms, which is step 1 of §1.2 and already a checkpoint: the proofs of
 * knowledge are verified here, so a rogue share never reaches a later step. `minDepth` is how deep THIS
 * party wants the lock before it moves (N's choice matters; B's is its own business).
 */
export function openSession({
  role, XN, XB, KN, KB, pokN, pokB, nk,
  asset, v, price, t1, t2, delta, minDepth = 1, expectSpendKey = null,
}) {
  if (role !== ROLE.N && role !== ROLE.B) fault('a role is N (the note) or B (the BTC)');
  if (!(t2 > t1)) fault('t2 must be longer than t1, or B has no window to refund');
  seqBlocks(t1); seqBlocks(t2);
  if (!Number.isInteger(delta) || delta < 1 || delta >= t1) fault('the margin must be at least one block and shorter than t1');
  if (!Number.isInteger(minDepth) || minDepth < 1) fault('a depth of at least one block, or there is nothing to wait for');
  if (typeof v !== 'bigint' || v <= 0n) fault('the note amount is a positive bigint');
  if (!Number.isInteger(price) || price <= 0) fault('the price is a positive number of sats');
  const shares = checkShares({ XN, XB, KN, KB, pokN, pokB, expectXonly: expectSpendKey });
  const swap = swapKey({ KN, KB });
  return frozen({
    role, phase: PHASE.terms,
    terms: { asset: asBytes(asset), v, price, t1, t2, delta, minDepth },
    keys: { XN: asBytes(XN), XB: asBytes(XB), KN: asBytes(KN), KB: asBytes(KB), nk: asBytes(nk), spendKey: shares.xonly, swap },
    graph: null, msgs: null,
    nonces: { mine: {}, theirs: {}, spent: [] },
    presigs: {}, partials: {},
    lock: null, note: null, held: null, cancel: null, learned: null, tip: null,
    log: [{ at: null, what: 'terms', role }],
  });
}

/** The heights that matter, once the lock has confirmed. Null until then. */
export function deadlines(s) {
  if (!s.lock || s.lock.height === null) return null;
  const { t1, t2, delta } = s.terms;
  return {
    cancelValidAt: s.lock.height + t1,
    redeemBy: s.lock.height + t1 - delta,
    punishValidAt: s.cancel && s.cancel.height !== null ? s.cancel.height + t2 : null,
  };
}

/** True while N may still broadcast `redeem`: it has the pre-signature and the tip is under t_r. */
export function redeemOpen(s) {
  const d = deadlines(s);
  return !!(d && s.presigs.redeem && s.tip !== null && s.tip < d.redeemBy);
}

// ── what to do now ───────────────────────────────────────────────────────────────────────────────────

const WAIT = (why) => ({ do: 'wait', why });

/**
 * The one duty this party has at this point. `do` is the action, `why` says what it is waiting on or what
 * it would gain, and `by` is the height it must be done by when there is one.
 */
export function duty(s) {
  const d = deadlines(s);
  if (s.phase === PHASE.terms) return { do: 'build-graph', why: 'the lock’s inputs fix every later txid' };
  if (s.phase === PHASE.graph) return { do: 'exchange-nonces', why: 'one fresh nonce per pre-signed transaction' };
  if (s.phase === PHASE.nonces) {
    const want = s.role === ROLE.N ? ['cancel', 'punish'] : ['cancel'];
    const have = want.every((w) => s.partials[w]);
    return have ? WAIT('the counterparty’s partial signatures') : { do: 'send-presigs', why: `partial signatures on ${want.join(' and ')}${s.role === ROLE.N ? ', and the refund pre-signature under X_B' : ''}` };
  }
  if (s.phase === PHASE.presigned) {
    return s.role === ROLE.B
      ? { do: 'broadcast-lock', why: 'the BTC side always locks first: only Bitcoin has timelocks' }
      : WAIT('B to broadcast the lock');
  }
  if (s.phase === PHASE.locked) return WAIT(`the lock to reach ${s.terms.minDepth} confirmations`);
  if (s.phase === PHASE.confirmed) {
    if (s.role === ROLE.N) return { do: 'fund-note', why: 'spend the note into the joint note and send B the opening and the index', by: d.redeemBy };
    return s.tip !== null && s.tip >= d.cancelValidAt
      ? { do: 'broadcast-cancel', why: 'N never funded the joint note and t1 has passed' }
      : { do: 'wait', why: 'N to fund the joint note', by: d.cancelValidAt };
  }
  if (s.phase === PHASE.funded) {
    if (s.role === ROLE.B) {
      return s.tip !== null && s.tip >= d.cancelValidAt
        ? { do: 'broadcast-cancel', why: 'you never accepted the note and t1 has passed' }
        : { do: 'check-note', why: 'replay the leaf to your own root at your own depth before pre-signing redeem' };
    }
    return s.tip !== null && s.tip >= d.redeemBy
      ? { do: 'abort', why: 'no redeem pre-signature before t_r' }
      : { do: 'wait', why: 'B’s redeem pre-signature', by: d.redeemBy };
  }
  if (s.phase === PHASE.accepted) {
    if (s.role === ROLE.B) return WAIT('N to redeem, after which the note is yours alone');
    if (redeemOpen(s)) return { do: s.lock.redeemBroadcast ? 'bump-redeem' : 'broadcast-redeem', why: 'take the BTC; completing it publishes x_N', by: d.redeemBy };
    if (s.presigs.redeem) return { do: 'abort', why: 't_r has passed: a broadcast redeem would publish x_N into a race it can lose' };
    return s.tip !== null && s.tip >= d.redeemBy
      ? { do: 'abort', why: 'no redeem pre-signature before t_r' }
      : { do: 'wait', why: 'B’s redeem pre-signature', by: d.redeemBy };
  }
  if (s.phase === PHASE.redeemed) {
    return s.role === ROLE.B
      ? { do: 'sweep-note', why: 'x_N is public and only you hold both shares; there is no deadline' }
      : { do: 'none', why: 'you have the BTC' };
  }
  if (s.phase === PHASE.aborted) {
    return s.tip !== null && s.tip >= d.cancelValidAt
      ? { do: 'broadcast-cancel', why: 'either party may cancel once t1 has passed' }
      : { do: 'wait', why: 't1, when cancel becomes valid', by: d.cancelValidAt };
  }
  if (s.phase === PHASE.cancelled) {
    if (s.role === ROLE.B) return { do: 'broadcast-refund', why: 'take the BTC back; it publishes x_B, which is harmless to you', by: d.punishValidAt };
    return s.tip !== null && d.punishValidAt !== null && s.tip >= d.punishValidAt
      ? { do: 'broadcast-punish', why: 'B cancelled and never refunded: take the BTC and keep the note' }
      : { do: 'wait', why: 'B to refund, or t2', by: d.punishValidAt };
  }
  if (s.phase === PHASE.refunded) {
    return s.role === ROLE.N
      ? { do: 'recover-note', why: 'x_B is public: spend the joint note back to yourself' }
      : { do: 'none', why: 'you have your BTC back' };
  }
  if (FINAL.includes(s.phase)) return { do: 'none', why: 'the swap is over' };
  return WAIT('nothing: this phase has no duty');
}

// ── the nonce ledger ─────────────────────────────────────────────────────────────────────────────────

const nonceId = (pubnonce) => {
  const b = asBytes(pubnonce);
  if (b.length !== 66) fault('a pubnonce is 66 bytes');
  return hex(b);
};

function ledgerAdd(s, { which, pubnonce, mine }) {
  if (!PRESIGNED.includes(which)) fault(`${which} is not a pre-signed transaction`);
  if (!s.msgs) fault('the graph is not built, so there is no message to bind a nonce to');
  const id = nonceId(pubnonce);
  const side = mine ? 'mine' : 'theirs';
  const other = mine ? 'theirs' : 'mine';
  for (const w of PRESIGNED) {
    if (s.nonces[side][w] && s.nonces[side][w].id === id && w !== which) fault('that nonce is already bound to another transaction');
    if (s.nonces[other][w] && s.nonces[other][w].id === id) fault('both parties cannot use one nonce');
  }
  if (s.nonces[side][which] && s.nonces[side][which].id !== id) fault(`${which} already has a ${side === 'mine' ? 'nonce of yours' : 'nonce from the counterparty'}`);
  if (s.nonces.spent.includes(id)) fault('that nonce has already signed');
  return { ...s.nonces, [side]: { ...s.nonces[side], [which]: { id, msg: hex(s.msgs[which]) } } };
}

function ledgerSpend(s, { which, pubnonce }) {
  const mine = s.nonces.mine[which];
  if (!mine) fault(`no nonce of yours is bound to ${which}`);
  const id = nonceId(pubnonce);
  if (mine.id !== id) fault(`that is not the nonce bound to ${which}`);
  if (s.nonces.spent.includes(id)) fault('that nonce has already signed');
  if (!s.nonces.theirs[which]) fault(`the counterparty’s nonce for ${which} has not arrived`);
  return { ...s.nonces, spent: [...s.nonces.spent, id] };
}

// ── transitions ──────────────────────────────────────────────────────────────────────────────────────

const ALLOWED = Object.freeze({
  graph: [PHASE.terms, PHASE.graph, PHASE.nonces],
  nonce: [PHASE.graph, PHASE.nonces],
  presig: [PHASE.nonces, PHASE.presigned, PHASE.confirmed, PHASE.funded, PHASE.accepted],
  'lock-seen': [PHASE.presigned],
  depth: [PHASE.locked, PHASE.confirmed],
  funded: [PHASE.confirmed],
  accept: [PHASE.funded],
  'redeem-broadcast': [PHASE.accepted],
  'redeem-confirmed': [PHASE.accepted],
  'cancel-confirmed': [PHASE.aborted, PHASE.accepted, PHASE.confirmed, PHASE.funded, PHASE.presigned, PHASE.locked],
  'refund-confirmed': [PHASE.cancelled],
  'punish-confirmed': [PHASE.cancelled],
  swept: [PHASE.redeemed],
  recovered: [PHASE.refunded],
  tick: null,     // always legal: it is only the clock
  abort: [PHASE.accepted, PHASE.confirmed, PHASE.funded],
});

/**
 * The one way the state moves. Returns a new frozen state; throws on anything §1.2 does not allow at that
 * point, naming what was wrong, because a session that keeps going after a protocol breach is how value is
 * lost. The caller keeps the returned state: nothing here mutates.
 */
export function apply(state, event) {
  const s = state;
  const e = event || fault('an event');
  const t = e.t;
  if (!(t in ALLOWED)) fault(`${t} is not an event of a key-share swap`);
  if (FINAL.includes(s.phase) && t !== 'tick') fault(`the swap is already ${s.phase}`);
  if (ALLOWED[t] && !ALLOWED[t].includes(s.phase)) fault(`${t} is out of order: the session is at ${s.phase}`);
  const log = [...s.log, { at: s.tip, what: t }];
  const out = (patch) => frozen({ ...s, ...patch, log });

  switch (t) {
    case 'tick': {
      const tip = u32(e.tip, 'tip');
      if (s.tip !== null && tip < s.tip) fault('the tip cannot go backwards');
      return frozen({ ...s, tip, log: s.log });            // the clock alone is not worth a log line
    }
    case 'graph': {
      const graph = buildGraph({
        prims: e.prims, swap: s.keys.swap, price: s.terms.price, t1: s.terms.t1, t2: s.terms.t2,
        lockInputs: e.lockInputs, fees: e.fees, payN: e.payN, payB: e.payB,
        changeScript: e.changeScript ?? null, change: e.change ?? 0,
      });
      const msgs = {};
      for (const w of PRESIGNED) msgs[w] = sighash({ prims: e.prims, graph, which: w });
      // The adaptor points are fixed by role here, so no later step can pick the wrong one.
      const adaptors = { redeem: adaptorFor({ which: 'redeem', ...s.keys }), refund: adaptorFor({ which: 'refund', ...s.keys }) };
      // Every nonce under the old graph is void: its sighashes are gone. `spent` is NOT cleared — a
      // secnonce that has signed once must never sign again, whatever graph it signed under.
      return out({ phase: PHASE.graph, graph, msgs, adaptors, nonces: { mine: {}, theirs: {}, spent: s.nonces.spent }, presigs: {}, partials: {} });
    }
    case 'nonce': {
      const nonces = ledgerAdd(s, { which: e.which, pubnonce: e.pubnonce, mine: !!e.mine });
      const ready = PRESIGNED.every((w) => nonces.mine[w] && nonces.theirs[w]);
      return out({ nonces, phase: ready ? PHASE.nonces : (s.phase === PHASE.nonces ? PHASE.nonces : PHASE.graph) });
    }
    case 'presig': {
      const which = e.which;
      if (!PRESIGNED.includes(which)) fault(`${which} is not a pre-signed transaction`);
      if (e.mine) {
        // Signing with a nonce spends it. `redeem` is B's to pre-sign, and only once B has accepted.
        if (which === 'redeem') {
          if (s.role !== ROLE.B) fault('only B pre-signs redeem');
          if (s.phase !== PHASE.accepted) fault('B pre-signs redeem only after the joint note is accepted');
        }
        if (which === 'refund' && s.role !== ROLE.N) fault('only N pre-signs refund');
        const nonces = ledgerSpend(s, { which, pubnonce: e.pubnonce });
        return out({ nonces, partials: { ...s.partials, [`mine:${which}`]: true } });
      }
      const partials = { ...s.partials, [which]: asBytes(e.psig ?? e.sPre ?? fault('a partial or pre-signature')) };
      const presigs = which === 'redeem' || which === 'refund'
        ? { ...s.presigs, [which]: asBytes(e.sPre ?? e.psig) }
        : s.presigs;
      const want = s.role === ROLE.N ? ['cancel', 'punish'] : ['cancel', 'refund'];
      const ready = want.every((w) => partials[w]);
      // B's redeem pre-signature is the only acceptance N ever sees, so arriving it moves N on.
      const phase = which === 'redeem' && s.role === ROLE.N ? PHASE.accepted
        : ready && s.phase === PHASE.nonces ? PHASE.presigned : s.phase;
      return out({ partials, presigs, phase });
    }
    case 'lock-seen': {
      if (!s.graph) fault('no graph, so no lock to recognise');
      if (String(e.txid) !== s.graph.lockId) fault('that transaction is not the lock of this session');
      return out({ phase: PHASE.locked, lock: { txid: s.graph.lockId, height: u32(e.height, 'height'), depth: 1, redeemBroadcast: false } });
    }
    case 'depth': {
      const depth = Number(e.depth);
      if (!Number.isInteger(depth) || depth < 1) fault('a depth of at least one');
      if (depth < s.lock.depth) fault('a confirmation cannot be taken back; a reorg ends the session');
      const enough = depth >= s.terms.minDepth;
      return out({ lock: { ...s.lock, depth }, phase: enough ? PHASE.confirmed : PHASE.locked });
    }
    case 'funded': {
      if (s.role === ROLE.N && s.lock.depth < s.terms.minDepth) fault('the lock is not as deep as you asked for');
      if (!e.note || !e.note.leaf) fault('the funded note, as kss-pool built it');
      return out({ phase: PHASE.funded, note: { leaf: asBytes(e.note.leaf), leafIndex: e.note.leafIndex ?? null } });
    }
    case 'accept': {
      // B passes what checkJointNote returned. The handle carries B's own root, so a session cannot be
      // talked into accepting against a root N supplied.
      const held = e.held || fault('the handle kss-pool checkJointNote returned');
      if (!held.root || !held.nf || !held.spendKey) fault('that is not a checked note handle');
      if (hex(asBytes(held.spendKey)) !== hex(s.keys.spendKey)) fault('the accepted note does not carry the agreed spend key');
      if (s.note && hex(asBytes(held.leaf)) !== hex(s.note.leaf)) fault('that is not the note N funded');
      return out({ phase: PHASE.accepted, held });
    }
    case 'redeem-broadcast': {
      if (s.role !== ROLE.N) fault('redeem is N’s to broadcast');
      if (!s.presigs.redeem) fault('no redeem pre-signature');
      const d = deadlines(s);
      if (s.tip === null) fault('the tip is unknown, so t_r cannot be checked');
      if (s.tip >= d.redeemBy) fault(`t_r has passed (${s.tip} ≥ ${d.redeemBy}): broadcasting redeem now would publish x_N into a race it can lose`);
      return out({ lock: { ...s.lock, redeemBroadcast: true } });
    }
    case 'redeem-confirmed': {
      if (s.role === ROLE.N && !s.lock.redeemBroadcast) fault('a redeem that was never broadcast cannot confirm');
      return out({ phase: PHASE.redeemed, learned: s.role === ROLE.B ? 'xN' : null });
    }
    case 'abort':
      return out({ phase: PHASE.aborted });
    case 'cancel-confirmed': {
      if (!s.lock) fault('cancel spends the lock, and no lock has been seen');
      const height = u32(e.height, 'height');
      const d = deadlines(s);
      if (height < d.cancelValidAt) fault(`cancel cannot confirm before t1 (${height} < ${d.cancelValidAt})`);
      return out({ phase: PHASE.cancelled, cancel: { height } });
    }
    case 'refund-confirmed':
      return out({ phase: PHASE.refunded, learned: s.role === ROLE.N ? 'xB' : null });
    case 'punish-confirmed':
      return out({ phase: PHASE.punished });
    case 'swept': {
      if (s.role !== ROLE.B) fault('the sweep is B’s');
      return out({ phase: PHASE.swept });
    }
    case 'recovered': {
      if (s.role !== ROLE.N) fault('the recovery is N’s');
      return out({ phase: PHASE.recovered });
    }
    default:
      return fault(`${t} has no transition`);
  }
}

/** Replays a list of events, so a caller can rebuild a session from its log. */
export const replay = (state, events) => events.reduce(apply, state);

/** The agreed joint spend key, for a caller that wants it without reaching into the state. */
export const spendKeyOf = (s) => s.keys.spendKey;
export { jointKey };
