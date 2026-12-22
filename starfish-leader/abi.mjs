// TacitBlocksV2's ABI as the leader uses it: the interfaces forge builds (abi.json holds TacitBlocksV2, IBlockVerifier, ITurns,
// ZirenBlockVerifier and IZirenProofVerifier from contracts/starfish/out), the slice of Solidity's encoding those calls take, the block program's list hashes, what
// `land` refuses for whose turn it is, a block's time and the queue it reaches (and that it lands nothing once frozen), and a landed block read
// from what the contract itself received.
import { readFileSync } from 'node:fs';
import { keccak_256, sha256, concatBytes } from '../dapp/vendor/tacit-deps.min.js';

const te = new TextEncoder();
export const hexOf = (b) => '0x' + Buffer.from(b).toString('hex');
export const bytesOf = (h) => (h instanceof Uint8Array ? h : Uint8Array.from(Buffer.from(String(h).replace(/^0x/, ''), 'hex')));
export const ABI = JSON.parse(readFileSync(new URL('./abi.json', import.meta.url), 'utf8'));

export const WORDS = 18, MEMO_LEN = 1152, DEPOSIT_LEN = 128, EXIT_LEN = 96, MIGRATION_LEN = 52, MIGRATION_TOTAL_LEN = 96;

// An encoder type: 'uint256' (every static integer and bool), 'bytes32', 'address', 'bytes', 'bytes32[]', 'uint256[]', 'address[]', 'bytes[]' or
// { tuple: [types] }.
const word = (x) => { let v = BigInt(x); const o = new Uint8Array(32); for (let i = 31; i >= 0; i--) { o[i] = Number(v & 0xffn); v >>= 8n; } return o; };
const pad32 = (n) => Math.ceil(n / 32) * 32;
const dynamic = (t) => (typeof t === 'object' ? t.tuple.some(dynamic) : t === 'bytes' || t.endsWith('[]'));

export function encode(types, values) {
  const heads = [], tails = [];
  const headSize = 32 * types.length;
  let tailSize = 0;
  types.forEach((t, i) => {
    const v = values[i];
    if (!dynamic(t)) {
      if (typeof t === 'object') { heads.push(encode(t.tuple, v)); return; }
      heads.push(t === 'bytes32' ? (() => { const b = bytesOf(v); if (b.length !== 32) throw new Error('abi: bytes32'); return b; })() : word(BigInt(v)));
      return;
    }
    let body;
    if (t === 'bytes') { const b = bytesOf(v); body = concatBytes(word(b.length), b, new Uint8Array(pad32(b.length) - b.length)); }
    else if (t === 'bytes32[]') body = concatBytes(word(v.length), ...v.map((x) => bytesOf(x)));
    else if (t === 'uint256[]' || t === 'address[]') body = concatBytes(word(v.length), ...v.map((x) => word(BigInt(x))));
    else if (t === 'bytes[]') body = concatBytes(word(v.length), encode(v.map(() => 'bytes'), v));
    else body = encode(t.tuple, v);
    heads.push(word(headSize + tailSize));
    tails.push(body);
    tailSize += body.length;
  });
  return concatBytes(...heads, ...tails);
}

const w32 = (data, off) => { const w = data.subarray(off, off + 32); if (w.length !== 32) throw new Error('abi: short data'); return w; };
const at = (data, off) => BigInt(hexOf(w32(data, off)));
const small = (v) => { if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('abi: offset'); return Number(v); };

export function decode(types, data) {
  const out = [];
  let head = 0;
  for (const t of types) {
    if (!dynamic(t)) {
      if (typeof t === 'object') { out.push(decode(t.tuple, data.subarray(head))); head += 32 * t.tuple.length; continue; }
      const w = data.subarray(head, head + 32);
      if (w.length !== 32) throw new Error('abi: short data');
      out.push(t === 'uint256' ? BigInt(hexOf(w)) : t === 'address' ? hexOf(w.subarray(12)) : hexOf(w));
      head += 32;
      continue;
    }
    const off = small(at(data, head));
    head += 32;
    const len = () => small(at(data, off));
    if (t === 'bytes') { const n = len(); const b = data.slice(off + 32, off + 32 + n); if (b.length !== n) throw new Error('abi: short bytes'); out.push(b); }
    else if (t === 'bytes32[]') { const n = len(); out.push(Array.from({ length: n }, (_, k) => hexOf(w32(data, off + 32 + 32 * k)))); }
    else if (t === 'uint256[]') { const n = len(); out.push(Array.from({ length: n }, (_, k) => at(data, off + 32 + 32 * k))); }
    else if (t === 'address[]') { const n = len(); out.push(Array.from({ length: n }, (_, k) => hexOf(w32(data, off + 32 + 32 * k).subarray(12)))); }
    else if (t === 'bytes[]') { const n = len(); out.push(decode(Array(n).fill('bytes'), data.subarray(off + 32))); }
    else out.push(decode(t.tuple, data.subarray(off)));
  }
  return out;
}

// ──────────────────── the contracts' functions, events and errors, from abi.json ────────────────────

/// The encoder type of an ABI parameter.
function kind(p) {
  if (p.type === 'tuple') return { tuple: p.components.map(kind) };
  if (/^u?int\d*$/.test(p.type) || p.type === 'bool') return 'uint256';
  if (['address', 'bytes32', 'bytes', 'bytes32[]', 'uint256[]', 'address[]', 'bytes[]'].includes(p.type)) return p.type;
  throw new Error(`abi: a ${p.type} parameter`);
}
const canonical = (p) => (p.type.startsWith('tuple') ? `(${p.components.map(canonical).join(',')})${p.type.slice(5)}` : p.type);
const signature = (x) => `${x.name}(${x.inputs.map(canonical).join(',')})`;

function item(contract, type, name) {
  const x = (ABI[contract] || []).find((y) => y.type === type && y.name === name);
  if (!x) throw new Error(`abi: no ${type} ${contract}.${name}`);
  return x;
}

/// A function: its signature, selector and the encoder types of its inputs and outputs.
export function fn(contract, name) {
  const f = item(contract, 'function', name);
  return { signature: signature(f), selector: keccak_256(te.encode(signature(f))).slice(0, 4), inputs: f.inputs.map(kind), outputs: f.outputs.map(kind) };
}

/// Calldata for `contract.name(args)`.
export const calldata = (contract, name, args = []) => { const f = fn(contract, name); return concatBytes(f.selector, encode(f.inputs, args)); };

/// Calldata for a function named by its signature, its arguments of the encoder `types` (for a contract outside abi.json).
export const calldataOf = (sig, types, args) => concatBytes(keccak_256(te.encode(sig)).slice(0, 4), encode(types, args));

/// What `contract.name` returned, decoded.
export const returned = (contract, name, data) => decode(fn(contract, name).outputs, bytesOf(data));

/// An event's first topic.
export const topic = (contract, name) => hexOf(keccak_256(te.encode(signature(item(contract, 'event', name)))));

/// An event's arguments by name: the indexed ones from its topics, the rest from its data.
export function eventArgs(contract, name, log) {
  const e = item(contract, 'event', name);
  const rest = decode(e.inputs.filter((p) => !p.indexed).map(kind), bytesOf(log.data || '0x'));
  const out = {};
  let t = 1, r = 0;
  for (const p of e.inputs) {
    if (p.indexed) { const w = bytesOf(log.topics[t++]); out[p.name] = kind(p) === 'uint256' ? BigInt(hexOf(w)) : kind(p) === 'address' ? hexOf(w.subarray(12)) : hexOf(w); }
    else out[p.name] = rest[r++];
  }
  return out;
}

/// A contract's constructor as `cast abi-encode` takes it, from the ABI file: 'constructor(address[],address,...)'. The deploy tools and the anvil test build their constructor
/// arguments by hand, and take the types from here so a new constructor argument is found by a failing length check, not by a deploy that reverts.
export function constructorSignature(contract = 'TacitBlocksV2') {
  const c = ABI[contract]?.find((x) => x.type === 'constructor');
  if (!c) throw new Error(`abi: ${contract} has no constructor`);
  return `constructor(${c.inputs.map(canonical).join(',')})`;
}

/// The name of the custom error a revert's data carries, from any of the contracts' ABIs (null when it is none of theirs).
export function errorName(data) {
  const sel = String(data || '').toLowerCase().slice(0, 10);
  for (const list of Object.values(ABI)) {
    for (const x of list) if (x.type === 'error' && hexOf(keccak_256(te.encode(signature(x))).slice(0, 4)) === sel) return x.name;
  }
  return null;
}

// ──────────────────── a block's lists, as the block program commits them ────────────────────

const LIST_DOMAIN = te.encode('tacit-v2-list'), MEMO_DOMAIN = te.encode('tacit-v2-memo');
const u64 = (n) => { const o = new Uint8Array(8); let v = BigInt(n); for (let i = 7; i >= 0; i--) { o[i] = Number(v & 0xffn); v >>= 8n; } return o; };
/// SHA-256("tacit-v2-list" ‖ tag ‖ count (u64 BE) ‖ items): `list_hash` in the block program, `_listHash` in the contract.
export const listHash = (tag, count, items) => hexOf(sha256(concatBytes(LIST_DOMAIN, new Uint8Array([tag]), u64(count), items)));
/// A memo's hash as an output's list entry carries it.
export const memoHash = (memo) => sha256(concatBytes(MEMO_DOMAIN, memo));
const cat = (xs) => concatBytes(new Uint8Array(0), ...xs.map((x) => bytesOf(x)));

/// Public word i, 0x hex.
export const wordOf = (pv, i) => hexOf(bytesOf(pv).subarray(32 * i, 32 * i + 32));

/// Whether lists are the ones public values commit (what `land` checks): the outputs (leaf ‖ memo hash), nullifiers, anchors, deposits, exits,
/// moves to successors and their totals.
export function listsMatch(publicValues, l) {
  try {
    const pv = bytesOf(publicValues);
    const leaves = bytesOf(l.leaves), memos = bytesOf(l.memos), n = leaves.length / 32;
    if (leaves.length % 32 !== 0 || memos.length !== n * MEMO_LEN) return false;
    const items = new Uint8Array(64 * n);
    for (let i = 0; i < n; i++) { items.set(leaves.subarray(32 * i, 32 * i + 32), 64 * i); items.set(memoHash(memos.subarray(MEMO_LEN * i, MEMO_LEN * (i + 1))), 64 * i + 32); }
    if (listHash(1, n, items) !== wordOf(pv, 4)) return false;
    if (listHash(2, l.nullifiers.length, cat(l.nullifiers)) !== wordOf(pv, 5)) return false;
    if (listHash(3, l.anchors.length, cat(l.anchors)) !== wordOf(pv, 6)) return false;
    const d = bytesOf(l.deposits), x = bytesOf(l.exits);
    if (d.length % DEPOSIT_LEN !== 0 || listHash(4, d.length / DEPOSIT_LEN, d) !== wordOf(pv, 7)) return false;
    if (x.length % EXIT_LEN !== 0 || listHash(5, x.length / EXIT_LEN, x) !== wordOf(pv, 8)) return false;
    const m = bytesOf(l.migrations || '0x'), t = bytesOf(l.migrationTotals || '0x');
    if (m.length % MIGRATION_LEN !== 0 || listHash(6, m.length / MIGRATION_LEN, m) !== wordOf(pv, 15)) return false;
    return t.length % MIGRATION_TOTAL_LEN === 0 && listHash(7, t.length / MIGRATION_TOTAL_LEN, t) === wordOf(pv, 16);
  } catch { return false; }
}

// ──────────────────── landing, and reading a landing back ────────────────────

const LAND = fn('TacitBlocksV2', 'land');

/// Calldata for land(publicValues, proofs, lists), lists as { leaves, memos, nullifiers, anchors, deposits, exits, refunds, migrations,
/// migrationTotals } (the last two empty when absent): `refunds` names, for
/// each deposit record in order, the refund address of the pending deposit the landing takes in (the contract keeps a deposit by its record and
/// that address; the block does not commit it).
export function landCalldata(publicValues, proofs, l) {
  return concatBytes(LAND.selector, encode(LAND.inputs, [publicValues, proofs, [l.leaves, l.memos, l.nullifiers, l.anchors, l.deposits, l.exits, l.refunds || [], l.migrations || '0x', l.migrationTotals || '0x']]));
}

/// Why `land` would refuse a block mined at `at` (seconds) and sent by `from`, for whose turn it is, its time (word 12) or the queue it reaches
/// (word 10), and the entries it passes over unread (word 12's first four bytes), as the contract judges them; null when none of these would. `c`
/// is what the contract holds and reads then: { lastLanded, lastTime, queueDone, queued, queuedAt(i), lead (TURNS.turn()), window, forceDelay,
/// maxForced, overdueSlack, timeWindow, skipAfter, openUntil }, times in seconds. No entry is owed before `openUntil` (a day after the last pass-over;
/// absent or 0, every one is).
export function landRefusal(publicValues, c, at, from) {
  // a frozen chain (its exodus, `freeze`) lands nothing ever again
  if (c.frozen) return 'the chain is frozen for its exodus';
  const w12 = BigInt(wordOf(publicValues, 12)), t = Number(w12 & 0xffffffffffffffffn), done = Number(BigInt(wordOf(publicValues, 10)));
  // in the leader's window, anyone may land while the oldest queued entry has waited FORCE_DELAY + WINDOW, and only a block that reaches past it
  const inWindow = at < c.lastLanded + c.window;
  const owed = at >= (c.openUntil || 0);
  const backlog = inWindow && owed && c.queueDone < c.queued && at >= c.queuedAt(c.queueDone) + c.forceDelay + c.window;
  if (inWindow && !backlog && BigInt(c.lead) !== 0n && String(c.lead).toLowerCase() !== String(from).toLowerCase()) return 'another leader\'s turn';
  if (at < t || at > t + c.timeWindow || t < c.lastTime) return 'its time, which must lie within TIME_WINDOW before the landing and not before the last block\'s';
  if (done < c.queueDone || done > c.queued) return 'where it leaves the queue';
  // the entries passed over are the first it reaches, and only once the chain is stuck by the block's time: nothing landed for SKIP_AFTER, the
  // first entry no block reached overdue for all of it, and the last one passed over overdue
  const skip = Number(w12 >> 224n);
  if (skip !== 0 && (skip > done - c.queueDone || t < c.lastLanded + c.skipAfter || t < c.queuedAt(c.queueDone) + c.forceDelay + c.skipAfter
    || t < c.queuedAt(c.queueDone + skip - 1) + c.forceDelay)) return 'the entries it passes over, which a block may pass over only once the chain is stuck';
  // the caps it took deposits in under (word 17) are those the contract holds in force at its time (`capsAt`, which governance's `setCaps` moves)
  if (wordOf(publicValues, 17) !== String(c.caps).toLowerCase()) return 'the caps it names, which must be those in force at its time';
  // an entry is overdue once it has waited FORCE_DELAY by the block's time or by the clock less OVERDUE_SLACK
  const judged = at > t + c.overdueSlack ? at - c.overdueSlack : t;
  const overdue = owed && done < c.queued && judged >= c.queuedAt(done) + c.forceDelay && done - c.queueDone - skip < c.maxForced;
  if (overdue || (backlog && done === c.queueDone)) return 'a queue entry overdue by then that it does not reach';
  return null;
}

/// Each asset's cap in value units, as decimal strings in asset order, from the contract's packed caps (word 17, `capsAt`, `caps`).
export function capsOf(word) {
  const w = BigInt(word);
  return [0, 1, 2, 3].map((a) => String((w >> BigInt(64 * (3 - a))) & 0xffffffffffffffffn));
}

/// Whether `land` lets a block of time `now` pass over queue entries unread: the queue holds an entry no block reached, nothing landed for
/// SKIP_AFTER, and that entry waited overdue (FORCE_DELAY old) for all of SKIP_AFTER. A block may then pass over any of the first entries overdue
/// by its time.
export function stuckAt({ done, queued, queuedAt, lastLanded, now, forceDelay, skipAfter }) {
  return done < queued && now >= lastLanded + skipAfter && now >= queuedAt(done) + forceDelay + skipAfter;
}

/// The arguments of a land call from its input: null for an input that is not one.
// `expect` ({ state, noteRoot, words }, what the contract put in its Landed event): the public values must hash (SHA-256) to `words` and carry
// `state` and `noteRoot` as words 1 and 3, and the lists must be the ones those public values commit, so every list, memos included, is
// what the contract checked the proofs against.
export function decodeLand(input, expect = null) {
  const b = bytesOf(input);
  if (b.length < 4 || hexOf(b.subarray(0, 4)) !== hexOf(LAND.selector)) return null;
  let call;
  try {
    const [publicValues, proofs, lists] = decode(LAND.inputs, b.subarray(4));
    if (publicValues.length !== 32 * WORDS) return null;
    const [leaves, memos, nullifiers, anchors, deposits, exits, refunds, migrations, migrationTotals] = lists;
    if (refunds.length * DEPOSIT_LEN !== deposits.length) return null;
    call = { publicValues, proofs, lists: { leaves, memos, nullifiers, anchors, deposits, exits, refunds, migrations, migrationTotals } };
  } catch { return null; }
  if (!expect) return call;
  const fits = (expect.words == null || hexOf(sha256(call.publicValues)) === hexOf(bytesOf(expect.words)))
    && wordOf(call.publicValues, 1) === hexOf(bytesOf(expect.state)) && wordOf(call.publicValues, 3) === hexOf(bytesOf(expect.noteRoot)) && listsMatch(call.publicValues, call.lists);
  return fits ? call : null;
}

/// The land call a `Published` log carries (the contract's own record of block `height`: its public values and lists), checked as
/// `decodeLand` checks a call; null when it is not one or does not match `expect`. Only a log the contract itself emitted is read.
export function publishedLand(log, expect = null) {
  let call;
  try {
    const { publicValues, lists } = eventArgs('TacitBlocksV2', 'Published', log);
    if (publicValues.length !== 32 * WORDS) return null;
    const [leaves, memos, nullifiers, anchors, deposits, exits, refunds, migrations, migrationTotals] = lists;
    if (refunds.length * DEPOSIT_LEN !== deposits.length) return null;
    call = { publicValues, lists: { leaves, memos, nullifiers, anchors, deposits, exits, refunds, migrations, migrationTotals } };
  } catch { return null; }
  if (!expect) return call;
  const fits = (expect.words == null || hexOf(sha256(call.publicValues)) === hexOf(bytesOf(expect.words)))
    && wordOf(call.publicValues, 1) === hexOf(bytesOf(expect.state)) && wordOf(call.publicValues, 3) === hexOf(bytesOf(expect.noteRoot)) && listsMatch(call.publicValues, call.lists);
  return fits ? call : null;
}

/// A callTracer trace from trace_transaction's flat list (each item { type, action: { callType, to, input }, error?, traceAddress }), for an
/// endpoint that serves only that: each frame under its parent by its trace address, with its type (CALL, DELEGATECALL, STATICCALL, CALLCODE,
/// CREATE) and its error, so a frame under one that failed is under it here too. null for a list that holds no top frame.
export function callTraceFromParity(list) {
  if (!Array.isArray(list)) return null;
  const at = new Map();
  const frames = list.filter((t) => t && typeof t === 'object' && Array.isArray(t.traceAddress)).map((t) => {
    const type = String(t.type === 'call' ? t.action?.callType || 'call' : t.type || '').toUpperCase();
    const f = { type, to: t.action?.to, input: t.action?.input, ...(t.error ? { error: String(t.error) } : {}), calls: [] };
    at.set(t.traceAddress.join(','), f);
    return [t.traceAddress, f];
  });
  for (const [path, f] of frames) if (path.length) at.get(path.slice(0, -1).join(','))?.calls.push(f);
  return at.get('') ?? null;
}

/// The inputs of the calls to `blocks` that took effect in a callTracer trace (debug_traceTransaction with { tracer: 'callTracer' }): CALL frames
/// to the contract with the land selector, none under a frame that failed.
export function landInputFromTrace(trace, blocks) {
  const sel = hexOf(LAND.selector), to = String(blocks).toLowerCase(), found = [];
  const walk = (c, depth) => {
    if (!c || typeof c !== 'object' || c.error || depth > 1024) return;
    if (c.type === 'CALL' && String(c.to || '').toLowerCase() === to && String(c.input || '').toLowerCase().startsWith(sel)) found.push(c.input);
    for (const k of Array.isArray(c.calls) ? c.calls : []) walk(k, depth + 1);
  };
  walk(trace, 0);
  return found;
}

/// The land call a transaction made (`tx`: { to, input }): its own calldata only when it was sent to `blocks`, else the call its trace shows
/// (`traceOf()` → the callTracer trace); calldata another contract was sent is never read, since that contract decides what it passes on.
/// → the call, or null for a direct call that cannot be read; throws when a trace does not show it, to be asked again.
export async function readLand(tx, expect, { blocks, traceOf }) {
  if (String(tx.to || '').toLowerCase() === String(blocks).toLowerCase()) return decodeLand(tx.input, expect);
  for (const input of landInputFromTrace(await traceOf(), blocks)) {
    const call = decodeLand(input, expect);
    if (call) return call;
  }
  throw new Error('the trace does not show the land call');
}
