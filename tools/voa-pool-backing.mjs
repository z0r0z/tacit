#!/usr/bin/env node
// Could a successor reflection vouch for TAC leaving Bitcoin's shielded pool? (docs/STUCK-TAC-VOA.md, pool exits.)
// A measurement tool, not a verifier: it reads public data, re-verifies no proof and proves nothing. Its answer is a
// structural assessment, conditional on the data sources and assumptions it prints with every result. Read-only: no key,
// no transaction, no write anywhere but its cache and the optional --json file. Prints aggregates only.
//
//   node tools/voa-pool-backing.mjs --index tac-index.json [--json pool-backing.json]
//
// The pool hides amounts, so an exit can be vouched for only pool-wide: every shield before it, in canonical order (block
// height, position in the block, input), must have spent notes the reflection can prove. The first shield input that
// cannot be resolved, or the first accepted envelope this tool cannot read, is the backing boundary. From there on the
// pool is unresolved: every later exit is unresolved, and so is any note that comes from one (a reshield included).
//
// Classes of a shield input, best to worst:
//   provable     the etch's TAC output (exact outpoint); TAC transfers reached from it, checked outpoint by outpoint, within
//                the limit; or a pool exit accepted while the pool was still backed (that one needs the pool fold, A1)
//   checkpoint   the same, over the limit: provable once checkpointed (VOA)
//   tracked-now  nothing above resolves it, but the reflection's CURRENT dump tracks it. Candidate evidence only: it says
//                nothing certain about what the reflection tracked when the shield was made
//   unknown      needs data this tool does not have (the reflection's historical tracked set, a read that failed, a walk
//                over its budget, an inconsistent index, an exit after the boundary)
//   unprovable   a source the reflection cannot prove under its own rules (named)
//   invalid      not a TAC note, a bound note or an output that carries no TAC: a shield the pool should have refused
// Unknown is never counted as invalid, and a cross-out mint is not assumed unprovable.
//
// Two assessments are run on the same data: strict (tracked-now is unresolved) and candidate (tracked-now is accepted).
// Completeness is checked separately (feed pagination, duplicates, a consistent cut, replay health, coverage against the
// index). A failed check, or an accepted transaction this tool cannot place, makes the verdict "incomplete": no positive
// whole-pool conclusion is drawn from incomplete data.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';

export const ETCH = 'e2d10be19c2b73b86e14be99dc237a3d999ba3dfbe6f3e3714590acee2ca481e';
export const ETCH_VOUT = 0; // the etch's one TAC output (tools/tac-history-index.mjs records the etch as outs [0])
export const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
export const LIMIT = 255;
export const CLASSES = ['provable', 'checkpoint', 'tracked-now', 'unknown', 'unprovable', 'invalid'];
const RANK = Object.fromEntries(CLASSES.map((c, i) => [c, i]));
const T_CXFER_BOUND = 0x39; // dapp/burn-deposit-bitcoin.js: a generation-bound transfer
const NOT_FOLDED = new Set([0x37, 0x3d]); // SPEC: variable atomic trades, which the reflection does not fold
const strip = (h) => String(h || '').replace(/^0x/, '').toLowerCase();
const worse = (a, b) => (RANK[b.cls] > RANK[a.cls] ? b : a);
export const resolved = (cls, mode) => cls === 'provable' || cls === 'checkpoint' || (mode === 'candidate' && cls === 'tracked-now');
export const ASSUMPTIONS = [
  'acceptance of every pool envelope is the replay service\'s word; no Halo2 proof is re-verified here',
  'the replay feeds are complete up to the cut height, apart from what the completeness checks catch',
  'transactions come from public explorers, each checked against its txid; envelopes are decoded by the dapp\'s own parsers',
  'the transfer index is TAC-only by construction (tools/tac-history-index.mjs) and is used as a cache: any inconsistency falls back to the decoded transaction',
  'tracked-now uses the reflection\'s current dump, not its state at each shield',
  'not an atomic snapshot: feeds, explorers, index and dump are read at different moments; the pool data is cut at the replay height read first',
  'a funding input (a producer with no Tacit envelope) of a transfer outside the index is taken to carry no TAC',
];

// A decoded transfer's TAC inputs, as the canonical readers take them (tools/tac-history-index.mjs step 2, the confidential
// pool's kernel inputs, burn-deposit verifiedHops): an atomic settlement (0x26, 0x3c: assetInputCount set) covers exactly
// vin[1..1+count], and the taker's inputs after those are no part of the TAC history; every input of a plain transfer is a
// candidate, its funding inputs (no Tacit envelope) carrying no note. A count past the inputs is refused, as they refuse it.
export function transferInputs(assetInputCount, vins) {
  const all = vins.map((x) => `${x.txid}:${x.vout}`);
  if (assetInputCount === null || assetInputCount === undefined) return { inputs: all, atomic: false, malformed: false };
  if (!Number.isInteger(assetInputCount) || assetInputCount < 1 || 1 + assetInputCount > all.length) return { inputs: [], atomic: true, malformed: true };
  return { inputs: all.slice(1, 1 + assetInputCount), atomic: true, malformed: false };
}

function parseOutpoint(s) {
  const m = /^([0-9a-f]{64}):(\d+)$/.exec(String(s || ''));
  return m ? [m[1], Number(m[2])] : null;
}

// ── pure core ──

// A producer, as the classifier sees it: { kind, opcode?, asset, tacVouts:Set<number>, inputs:[`txid:vout`], exitVouts:Set<number>,
// atomic?, malformed? } (inputs, atomic and malformed from transferInputs).
// Kinds: 'cxfer', 'cxfer_bound', 'crossout_mint', 'pool_spend', 'pool_shield', 'none' (no Tacit envelope), or another type.
// index: tools/tac-history-index.mjs output, { transfers: { txid: { kind, op, ins:[`txid:vout`], outs:[vout] } } }.
export function makeInputClassifier({ index, liveKeys, opKey, getProducer, budget = 20000 }) {
  const T = (index && index.transfers) || {};
  const walkMemo = new Map(), producerMemo = new Map();
  let reads = 0, readFailures = 0;
  const indexed = (txid, vout) => { const t = T[txid]; return Boolean(t && t.kind === 'cxfer' && Array.isArray(t.outs) && t.outs.includes(vout)); };

  // The index's ancestry of one indexed transfer, exact outpoint by outpoint: { hops:Set, frontier:[outpoint], bad }.
  // An input the index cannot vouch for (its producer not indexed, or the vout not an indexed output of it, or an etch
  // output other than the TAC one) goes to the frontier, which the caller classifies from the decoded transaction.
  function indexWalk(start) {
    if (walkMemo.has(start)) return walkMemo.get(start);
    const hops = new Set(), frontier = new Set(), color = new Map([[start, 1]]), stack = [[start, 0]];
    let bad = null;
    while (stack.length && !bad) {
      const top = stack[stack.length - 1], [x, i] = top, t = T[x];
      if (i === 0) {
        if (t.op === T_CXFER_BOUND || t.bound) { bad = { cls: 'invalid', why: 'a generation-bound transfer (0x39) in the indexed ancestry' }; break; }
        hops.add(x);
      }
      const ins = Array.isArray(t.ins) ? t.ins : [];
      if (i >= ins.length) { color.set(x, 2); stack.pop(); continue; }
      top[1]++;
      const o = parseOutpoint(ins[i]);
      if (!o) { bad = { cls: 'unknown', why: 'indexed ancestry: a malformed input reference' }; break; }
      const [p, v] = o;
      if (p === ETCH && v === ETCH_VOUT) continue;
      if (!indexed(p, v)) { frontier.add(`${p}:${v}`); continue; }
      const c = color.get(p);
      if (c === 1) { bad = { cls: 'unknown', why: 'indexed ancestry: a cycle (the index is inconsistent)' }; break; }
      if (c === 2) continue;
      color.set(p, 1);
      stack.push([p, 0]);
    }
    const r = { hops, frontier: [...frontier], bad };
    walkMemo.set(start, r);
    return r;
  }

  function producer(txid) {
    if (!producerMemo.has(txid)) {
      reads++;
      producerMemo.set(txid, Promise.resolve().then(() => getProducer(txid)).catch((e) => { readFailures++; throw e; }));
    }
    return producerMemo.get(txid);
  }
  const finish = (worst, hops) => (worst.cls === 'provable' && hops.size > LIMIT
    ? { cls: 'checkpoint', why: `${worst.why}, over the limit`, hops: hops.size }
    : { ...worst, hops: hops.size });

  async function prove(txid, vout, ctx, path, hops) {
    if (txid === ETCH) return vout === ETCH_VOUT ? finish({ cls: 'provable', why: 'transfers to the etch' }, hops) : { cls: 'invalid', why: 'an etch output that carries no TAC' };
    const ok = `${txid}:${vout}`;
    if (ctx.exits.has(ok)) {
      return ctx.exits.get(ok) === 'backed'
        ? { cls: 'provable', why: 'a pool exit accepted while the pool was backed (needs the pool fold)', hops: hops.size }
        : { cls: 'unknown', why: 'a pool exit accepted after the backing boundary' };
    }
    if (indexed(txid, vout)) {
      const w = indexWalk(txid);
      if (w.bad) return w.bad;
      for (const x of w.hops) hops.add(x);
      let worst = { cls: 'provable', why: 'transfers to the etch' };
      for (const f of w.frontier) {
        let r = await note(f, ctx, path, hops);
        if (r.funding) r = { cls: 'unknown', why: 'indexed ancestry: an input with no Tacit envelope (the index is inconsistent)' };
        worst = worse(worst, r);
      }
      return finish(worst, hops);
    }
    if (path.has(txid)) return { cls: 'unknown', why: 'a cycle in the producers read' };
    if (!producerMemo.has(txid) && reads >= budget) return { cls: 'unknown', why: 'walk over its read budget' };
    let p;
    try { p = await producer(txid); } catch { return { cls: 'unknown', why: 'a producer read failed' }; }
    if (p.kind === 'none') return { cls: 'invalid', why: 'not a Tacit note (no envelope)', funding: true };
    if (p.kind === 'pool_spend') {
      if (p.exitVouts.has(vout)) return { cls: 'unknown', why: 'a pool exit not accepted earlier in canonical order' };
      return { cls: 'invalid', why: 'not an output a pool spend makes' };
    }
    if (p.kind === 'pool_shield') return { cls: 'invalid', why: 'a shield makes no transparent note' };
    if (!p.asset) return { cls: 'unknown', why: 'the producer\'s asset was not read' };
    if (strip(p.asset) !== TAC) return { cls: 'invalid', why: 'another asset' };
    if (p.kind === 'cxfer_bound' || p.opcode === T_CXFER_BOUND) return { cls: 'invalid', why: 'a bound note (the pool refuses it)' };
    if (p.kind === 'crossout_mint') return { cls: 'unknown', why: 'a cross-out mint: needs the reflection\'s historical tracked set' };
    if (p.kind !== 'cxfer') {
      if (NOT_FOLDED.has(p.opcode)) return { cls: 'unprovable', why: `the reflection does not fold ${p.kind}` };
      return { cls: 'unknown', why: `a ${p.kind} output: needs the reflection's historical tracked set` };
    }
    if (!p.tacVouts.has(vout)) return { cls: 'invalid', why: 'not a TAC output of its transfer' };
    if (p.malformed) return { cls: 'invalid', why: 'an atomic transfer whose asset input count runs past its inputs' };
    // a transfer outside the index: walk its TAC inputs. A plain transfer's funding inputs carry no note and are skipped; every
    // asset input of an atomic settlement must be a note
    hops.add(txid);
    path.add(txid);
    let worst = { cls: 'provable', why: 'transfers to the etch' }, tacInputs = 0;
    for (const i of p.inputs) {
      const r = await note(i, ctx, path, hops);
      if (r.funding && !p.atomic) continue;
      if (r.funding) { worst = worse(worst, { cls: 'invalid', why: 'an atomic transfer\'s asset input that carries no note' }); continue; }
      tacInputs++;
      worst = worse(worst, r);
    }
    path.delete(txid);
    if (!tacInputs) return { cls: 'invalid', why: 'a transfer with no TAC input' };
    return finish(worst, hops);
  }

  // classify one note; ctx = { exits: Map<outpoint, 'backed'|'unresolved'> } for the canonical position being classified
  async function note(outpoint, ctx, path = new Set(), hops = new Set()) {
    const o = parseOutpoint(outpoint);
    if (!o) return { cls: 'unknown', why: 'a malformed outpoint' };
    const r = await prove(o[0], o[1], ctx, path, hops);
    if (r.cls === 'unknown' && liveKeys.has(opKey(o[0], o[1]))) return { cls: 'tracked-now', why: 'in the reflection\'s current tracked set (candidate evidence only)', hops: r.hops };
    return r;
  }
  return { note, reads: () => reads, readFailures: () => readFailures };
}

const keyStr = (k) => k.join(':');
const order = (events) => [...events].sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2]);

// One assessment over ordered TAC pool events.
// events: [{ key:[height, txIndex, vin], type:'shield'|'spend'|'unresolved', inputs?:[outpoint], exits?:[outpoint], why? }]
// An 'unresolved' event is an accepted envelope this tool could not read; it is a boundary at its position.
export async function analyze(events, classifier, mode = 'strict') {
  const sorted = order(events);
  const exits = new Map(), byClass = {}, byReason = {}, first = {};
  let backed = true, boundary = null, shields = 0, spends = 0, unresolvedEvents = 0, inputs = 0, exitsBacked = 0, exitsUnresolved = 0;
  for (const [n, e] of sorted.entries()) {
    const at = { envelopeOrdinal: n + 1, height: e.key[0] };
    if (e.type === 'unresolved') {
      unresolvedEvents++;
      byReason[`unresolved event: ${e.why}`] = (byReason[`unresolved event: ${e.why}`] || 0) + 1;
      if (backed) { backed = false; boundary = { cause: 'an accepted envelope this tool could not read', why: e.why, ...at }; }
      continue;
    }
    if (e.type === 'spend') {
      spends++;
      for (const x of e.exits || []) {
        exits.set(x, backed ? 'backed' : 'unresolved');
        if (backed) exitsBacked++; else exitsUnresolved++;
      }
      continue;
    }
    shields++;
    let worst = { cls: 'provable' };
    for (const i of e.inputs || []) {
      inputs++;
      const r = await classifier.note(i, { exits });
      byClass[r.cls] = (byClass[r.cls] || 0) + 1;
      byReason[`${r.cls}: ${r.why}`] = (byReason[`${r.cls}: ${r.why}`] || 0) + 1;
      worst = worse(worst, r);
    }
    if (!(e.inputs || []).length) worst = { cls: 'invalid', why: 'a shield with no input' };
    if (worst.cls !== 'provable' && !(worst.cls in first)) first[worst.cls] = { shieldOrdinal: shields, ...at };
    if (backed && !resolved(worst.cls, mode)) { backed = false; boundary = { cause: 'a shield input that does not resolve', cls: worst.cls, why: worst.why, shieldOrdinal: shields, ...at }; }
  }
  const sortObj = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  return {
    mode, envelopes: sorted.length, shields, spends, unresolvedEvents, shieldInputs: inputs,
    exits: exitsBacked + exitsUnresolved, exitsBeforeBoundary: exitsBacked, exitsFromBoundaryOn: exitsUnresolved,
    inputsByClass: sortObj(byClass), inputsByReason: sortObj(byReason), earliestShieldByClass: sortObj(first),
    boundary, checkpointNeeded: 'checkpoint' in first,
  };
}

// Completeness of the replay data, from what the adapter read. Pure; every count is an aggregate.
// notes: [{ leafIndex, height }] as read; status{Before,After}: /btc-pool/status; pages: anomalies seen while paging;
// nullifiers: { rows, duplicates, lookupFailures, notSpent }; coverage: { indexPoolEnvelopes, missingFromFeed, unreadable }.
export function checkFeeds({ statusBefore, statusAfter, notes, pages = {}, nullifiers = {}, coverage = null }) {
  const failed = [], unresolvedItems = [], checks = {};
  const cut = statusBefore && Number.isInteger(statusBefore.height) ? statusBefore.height : null;
  const put = (name, ok, detail, blocking = true) => { checks[name] = { ok, ...detail }; if (ok === false) (blocking ? failed : unresolvedItems).push(name); };
  // the replay itself
  put('replayStatusRead', Boolean(statusBefore && statusAfter) && cut !== null, {});
  if (statusBefore && statusAfter) {
    put('replayNotHalted', !statusBefore.halted && !statusAfter.halted, {});
    put('replayVerifierEnabled', Boolean(statusBefore.verifierEnabled && statusAfter.verifierEnabled), {});
    put('replayCanonicalShieldValidation', statusBefore.shieldInputValidation === 'canonical', {});
    put('replayNoLastError', !statusBefore.lastError && !statusAfter.lastError, {}, false);
    put('replayCaughtUp', statusBefore.tip !== null && statusBefore.tip !== undefined && statusBefore.height === statusBefore.tip, { behind: (statusBefore.tip ?? 0) - (statusBefore.height ?? 0) }, false);
    // Advancing is fine (data above the first height read is cut). Falling means the replay rolled back under the read:
    // what was read may include blocks that are no longer canonical, so it blocks; so does a height that cannot be read.
    const hb = statusBefore.height, ha = statusAfter.height;
    const readable = Number.isInteger(hb) && Number.isInteger(ha);
    put('tipMovedDuringRead', readable && ha >= hb, { moved: readable ? ha !== hb : null, fell: readable ? ha < hb : null, note: 'data above the first height read is cut; a fall means a rollback during the read' });
  }
  // the note feed: contiguous, no duplicates, as long as the replay says at the cut
  const seen = new Map();
  let duplicates = 0, conflicting = 0;
  for (const n of notes || []) {
    if (seen.has(n.leafIndex)) { duplicates++; if (seen.get(n.leafIndex) !== n.height) conflicting++; } else seen.set(n.leafIndex, n.height);
  }
  const idx = [...seen.keys()].sort((a, b) => a - b);
  let gaps = 0;
  for (let i = 0; i < idx.length; i++) if (idx[i] !== i) { gaps = (idx[idx.length - 1] + 1) - idx.length; break; }
  put('notesContiguous', gaps === 0 && idx.every(Number.isInteger), { leaves: idx.length, gaps });
  put('notesNoConflictingDuplicates', conflicting === 0, { duplicates, conflicting });
  let atCut = null;
  if (cut !== null) {
    atCut = [...seen.values()].filter((h) => h <= cut).length;
    const heightsOrdered = idx.every((l, i) => i === 0 || seen.get(l) >= seen.get(idx[i - 1]));
    put('notesMatchReplayAtCut', atCut === statusBefore.leafCount && heightsOrdered, { atCut, replayLeafCount: statusBefore.leafCount, heightsOrdered });
  }
  put('notesPagination', !pages.notes, { anomaly: pages.notes || null });
  // the nullifier set
  put('nullifiersPagination', !pages.nullifiers, { anomaly: pages.nullifiers || null });
  put('nullifiersNoDuplicates', !nullifiers.duplicates, { rows: nullifiers.rows ?? null, duplicates: nullifiers.duplicates || 0 });
  put('nullifierLookups', !nullifiers.lookupFailures && !nullifiers.notSpent, { failures: nullifiers.lookupFailures || 0, notSpent: nullifiers.notSpent || 0 });
  // coverage: pool envelopes in the index that the feed does not list (rejected envelopes, or a gap: not decidable here)
  if (coverage) {
    put('indexPoolEnvelopesInFeed', !coverage.missingFromFeed, { indexPoolEnvelopes: coverage.indexPoolEnvelopes, missingFromFeed: coverage.missingFromFeed }, false);
    put('indexEnvelopesReadable', !coverage.unreadable, { unreadable: coverage.unreadable }, false);
  } else put('indexCoverage', false, { note: 'not checked' }, false);
  return { cutHeight: cut, checks, failed, unresolved: unresolvedItems };
}

// Both assessments plus completeness and a conditional verdict.
// data: { events, unpositioned:[{why}], completeness (checkFeeds) }.
export async function assess({ events, unpositioned = [], completeness = { failed: [], unresolved: [] } }, classifier) {
  const byKey = new Map();
  let duplicateEvents = 0, conflictingEvents = 0;
  for (const e of events) {
    const k = keyStr(e.key), s = JSON.stringify(e);
    if (!byKey.has(k)) byKey.set(k, s);
    else if (byKey.get(k) === s) duplicateEvents++;
    else conflictingEvents++;
  }
  const unique = [...byKey.values()].map((s) => JSON.parse(s));
  const blocking = [...completeness.failed];
  if (unpositioned.length) blocking.push(`${unpositioned.length} accepted transaction(s) that could not be placed in canonical order`);
  if (conflictingEvents) blocking.push(`${conflictingEvents} canonical position(s) with conflicting envelopes`);
  const out = { completeness: { ...completeness, duplicateEvents, conflictingEvents, unpositioned: unpositioned.length, blocking } };
  for (const mode of ['strict', 'candidate']) {
    const a = await analyze(unique, classifier, mode);
    out[mode] = { ...a, verdict: verdict(a, blocking, completeness.unresolved) };
  }
  out.assumptions = ASSUMPTIONS;
  return out;
}

function verdict(a, blocking, unresolvedItems) {
  const cond = 'A structural assessment conditional on the data sources and assumptions listed, not a proof of backing';
  const extra = unresolvedItems.length ? `; also conditional on ${unresolvedItems.length} unresolved completeness item(s): ${unresolvedItems.join(', ')}` : '';
  const tracked = a.mode === 'strict' ? 'tracked-now inputs count as unresolved' : 'tracked-now inputs (the reflection\'s current dump) are accepted as candidate evidence';
  if (blocking.length) {
    return { status: 'incomplete', statement: `${cond}${extra}. The data read is incomplete (${blocking.join('; ')}), so no whole-pool backing conclusion is drawn.${a.boundary ? ` In the data read, backing is first unresolved at height ${a.boundary.height}; the true boundary is there or earlier.` : ''} (${tracked}.)` };
  }
  if (a.boundary) {
    return { status: 'boundary-found', statement: `${cond}${extra}. Backing is first unresolved at height ${a.boundary.height} (envelope ${a.boundary.envelopeOrdinal}: ${a.boundary.cause}). ${a.exitsBeforeBoundary} exit(s) before it are backed under these assumptions; ${a.exitsFromBoundaryOn} from it on are unresolved, and so are notes reshielded from them. (${tracked}.)` };
  }
  return { status: 'no-boundary-under-assumptions', statement: `${cond}${extra}. Within the data read, every shield input resolved as provable or checkpoint-resolvable${a.mode === 'candidate' ? ' or tracked-now' : ''}, and every accepted envelope was read. (${tracked}.)` };
}

// ── network adapter (run on a machine that can reach the explorers and the Tacit services) ──

async function run() {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
  const INDEX = arg('--index', 'tac-index.json'), OUT = arg('--json', null);
  const API = arg('--api', 'https://api.tacit.finance'), POOL = arg('--pool', 'https://tacit-btc-pool-mainnet.onrender.com');
  const HOSTS = arg('--esplora', 'https://mempool.bitaroo.net/api,https://blockstream.info/api,https://mempool.emzy.de/api').split(',');
  const CACHE = arg('--cache', join(homedir(), '.cache', 'tacit-pool-backing'));
  const { parseTx, txEnvelopes, makeEsplora } = await import('../worker-relay/src/lib/btc-pool-chain.js');
  const { classifyConfidentialTx } = await import('../dapp/burn-deposit-bitcoin.js');
  const { makeBtcShieldedPool } = await import('../dapp/btc-shielded-pool.js');
  const { makeConfidentialPool } = await import('../dapp/confidential-pool.js');
  const { keccak_256 } = await import('@noble/hashes/sha3');
  const secp = await import('@noble/secp256k1');
  const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
  const bp = makeBtcShieldedPool({ secp, keccak256: keccak_256, sha256 });
  const cpool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
  const rev = (h) => strip(h).match(/../g).reverse().join('');
  const opKey = (txid, vout) => strip(cpool.outpointKey('0x' + rev(txid), vout));
  const log = (...a) => console.error(new Date().toISOString().slice(11, 19), ...a);

  mkdirSync(CACHE, { recursive: true });
  const keep = { get: (k, key) => { const f = join(CACHE, `${k}-${key}`); return existsSync(f) ? readFileSync(f, 'utf8') : null; }, put: (k, key, v) => { try { writeFileSync(join(CACHE, `${k}-${key}`), v); } catch {} } };
  const es = makeEsplora(HOSTS, { keep, log });
  const getJson = async (url) => { for (let a = 0; ; a++) { try { const r = await fetch(url, { signal: AbortSignal.timeout(60000) }); if (r.ok) return r.json(); if (a > 5) throw new Error(`${r.status}`); } catch (e) { if (a > 5) throw e; } await new Promise((x) => setTimeout(x, 3000 * (a + 1))); } };

  const index = JSON.parse(readFileSync(INDEX, 'utf8'));
  const etchRec = index.transfers && index.transfers[ETCH];
  if (etchRec && !(Array.isArray(etchRec.outs) && etchRec.outs.length === 1 && etchRec.outs[0] === ETCH_VOUT)) throw new Error('the index records the etch with outputs other than its one TAC output');

  // the pool data, cut at the replay height read first
  log('reading the pool replay');
  const statusBefore = await getJson(`${POOL}/btc-pool/status`);
  const cut = statusBefore.height;
  const notes = [], pages = {}, feedTx = new Map(); // txid -> height
  for (let from = 0, guard = 0; ; guard++) {
    const r = await getJson(`${POOL}/btc-pool/notes?from=${from}&limit=1000`);
    const rows = Array.isArray(r.notes) ? r.notes : null;
    if (!rows) { pages.notes = 'a page without a notes array'; break; }
    if (Number.isInteger(r.height) && r.height < cut) { pages.notes = 'the replay went below the cut height while paging'; break; }
    for (const n of rows) { notes.push({ leafIndex: n.leafIndex, height: n.height }); if (n.height <= cut) feedTx.set(strip(n.txid), n.height); }
    if (!rows.length) break;
    if (!Number.isInteger(r.next) || r.next <= from) { pages.notes = 'a cursor that did not advance'; break; }
    if (guard > 1e6) { pages.notes = 'too many pages'; break; }
    from = r.next;
  }
  const nfSeen = new Set();
  let nfRows = 0, nfDup = 0;
  for (let q = '', last = null; ;) {
    const r = await getJson(`${POOL}/btc-pool/nullifiers?limit=5000${q}`);
    if (!Array.isArray(r.nullifiers)) { pages.nullifiers = 'a page without a nullifiers array'; break; }
    if (Number.isInteger(r.height) && r.height < cut) { pages.nullifiers = 'the replay went below the cut height while paging'; break; }
    for (const x of r.nullifiers) { const nf = strip(x[0]); nfRows++; if (nfSeen.has(nf)) nfDup++; else nfSeen.add(nf); }
    if (!r.next) break;
    const cur = `${r.next.from}:${strip(r.next.after)}`;
    if (cur === last) { pages.nullifiers = 'a cursor that did not advance'; break; }
    last = cur;
    q = `&from=${r.next.from}&after=${strip(r.next.after)}`;
  }
  let lookupFailures = 0, notSpent = 0;
  for (const nf of nfSeen) {
    try { const r = await getJson(`${POOL}/btc-pool/nullifier/${nf}`); if (!r.spent || !r.txid) notSpent++; else if (r.height <= cut) feedTx.set(strip(r.txid), r.height); } catch { lookupFailures++; }
  }
  const statusAfter = await getJson(`${POOL}/btc-pool/status`);
  log(`${feedTx.size} accepted pool transactions up to height ${cut}`);

  const blockTxids = new Map();
  async function position(txid) {
    const s = await es.txStatus(txid);
    if (!s || !s.confirmed) throw new Error('unconfirmed');
    const h = s.block_height, hash = s.block_hash;
    if (!blockTxids.has(hash)) {
      let list = null;
      for (const host of HOSTS) { try { const r = await fetch(`${host.replace(/\/$/, '')}/block/${hash}/txids`, { signal: AbortSignal.timeout(60000) }); if (r.ok) { list = await r.json(); break; } } catch {} }
      if (!list) throw new Error('block txids unavailable');
      blockTxids.set(hash, list.map(strip));
    }
    const i = blockTxids.get(hash).indexOf(txid);
    if (i < 0) throw new Error('tx not in its block');
    return [h, i];
  }
  const decoded = new Map();
  async function txOf(txid) { if (!decoded.has(txid)) { const raw = await es.rawTx(txid); const { tx } = parseTx(raw); if (tx.txid !== txid) throw new Error('txid mismatch'); decoded.set(txid, { tx, raw }); } return decoded.get(txid); }
  async function getProducer(txid) {
    const { tx, raw } = await txOf(txid);
    const spendExits = new Set();
    let pool = null;
    for (const e of txEnvelopes(tx)) {
      if (!e) continue;
      if (e.opcode === 0x6d) { pool = 'pool_spend'; try { const s = bp.parseSpend(e.payload, { full: true }); if (s.exit) spendExits.add(s.exit.exitVout); } catch {} }
      if (e.opcode === 0x6c) pool = pool || 'pool_shield';
    }
    if (pool) return { kind: pool, asset: null, tacVouts: new Set(), inputs: [], exitVouts: spendExits };
    const d = classifyConfidentialTx('0x' + Buffer.from(raw).toString('hex'));
    if (!d) return { kind: 'none', tacVouts: new Set(), inputs: [], exitVouts: new Set() };
    return { kind: d.type, opcode: d.opcode, asset: d.assetId || d.asset || null, tacVouts: new Set(d.vouts || []), exitVouts: new Set(), ...transferInputs(d.assetInputCount ?? null, tx.vin) };
  }

  // events: accepted envelopes in canonical order; one this tool cannot read is an unresolved event at its position
  // (at the start of its block if only its height is known), or unpositioned if not even that is known
  const events = [], unpositioned = [], skipped = { otherAsset: 0 };
  for (const [txid, h] of feedTx) {
    let tx, key;
    try { ({ tx } = await txOf(txid)); key = await position(txid); } catch (e) {
      if (Number.isInteger(h)) events.push({ key: [h, -1, events.length], type: 'unresolved', why: 'an accepted transaction that could not be read or placed' });
      else unpositioned.push({ why: 'unreadable' });
      continue;
    }
    if (key[0] !== h) { events.push({ key: [Math.min(key[0], h), -1, events.length], type: 'unresolved', why: 'the feed and the explorers disagree on its height' }); continue; }
    let pooled = 0;
    for (const [vin, e] of txEnvelopes(tx).entries()) {
      if (!e || (e.opcode !== 0x6c && e.opcode !== 0x6d)) continue;
      pooled++;
      const k = [key[0], key[1], vin];
      try {
        if (e.opcode === 0x6c) {
          if (vin !== 0) throw new Error('a shield outside vin 0');
          const s = bp.parseShield(e.payload);
          if (strip(s.asset) !== TAC) { skipped.otherAsset++; continue; }
          events.push({ key: k, type: 'shield', inputs: tx.vin.slice(1, 1 + s.nIn).map((x) => `${x.txid}:${x.vout}`) });
        } else {
          const s = bp.parseSpend(e.payload, { full: true });
          if (strip(s.asset) !== TAC) { skipped.otherAsset++; continue; }
          events.push({ key: k, type: 'spend', exits: s.exit ? [`${txid}:${s.exit.exitVout}`] : [] });
        }
      } catch { events.push({ key: k, type: 'unresolved', why: 'a malformed pool envelope in an accepted transaction' }); }
    }
    if (!pooled) events.push({ key: [key[0], key[1], 0], type: 'unresolved', why: 'an accepted transaction with no pool envelope decoded' });
  }

  // coverage: pool envelopes the index saw up to the cut that the feed does not list
  let indexPoolEnvelopes = 0, missingFromFeed = 0, unreadable = 0;
  for (const [txid, t] of Object.entries(index.transfers || {})) {
    if (t.kind !== 'unknown-envelope' || !(t.h <= cut)) continue;
    try {
      const { tx } = await txOf(txid);
      if (!txEnvelopes(tx).some((e) => e && (e.opcode === 0x6c || e.opcode === 0x6d))) continue;
      indexPoolEnvelopes++;
      if (!feedTx.has(txid)) missingFromFeed++;
    } catch { unreadable++; }
  }
  const completeness = checkFeeds({ statusBefore, statusAfter, notes, pages, nullifiers: { rows: nfRows, duplicates: nfDup, lookupFailures, notSpent }, coverage: { indexPoolEnvelopes, missingFromFeed, unreadable } });

  log('reading the reflection dump');
  const dump = await getJson(`${API}/reflection/dump?network=mainnet`);
  const liveKeys = new Set((dump.snapshot.liveTriples || []).map((t) => strip(t[0])));
  const classifier = makeInputClassifier({ index, liveKeys, opKey, getProducer });
  const result = await assess({ events, unpositioned, completeness }, classifier);
  const out = {
    mode: 'read-only measurement; aggregates only; not a verifier',
    cutHeight: cut, replayHeightAfter: statusAfter.height ?? null, reflectionDumpHeight: Number(dump.snapshot.height ?? dump.attestedHeight),
    indexedAt: index.summary && index.summary.at, acceptedPoolTransactions: feedTx.size, nullifiers: nfSeen.size,
    skippedEnvelopes: skipped, producerReads: classifier.reads(), producerReadFailures: classifier.readFailures(),
    ...result,
  };
  console.log(JSON.stringify(out, null, 2));
  if (OUT) writeFileSync(OUT, JSON.stringify(out, null, 2));
  process.exit(0);
}

if (import.meta.url === `file://${process.argv[1]}`) run().catch((e) => { console.error(e); process.exit(1); });
