// A block the leader has proven and not landed yet, kept on disk so that a restart does not lose it.
//
// Proving a block takes most of its window (about 40 of 60 minutes). The proof, the block's lists and the settlement of the hash leg are all
// fixed once it is proven, so they are written when it is, and the settlement's progress (what each call returned, how many are mined) as it
// moves: a call's result is what the next streaming step is built from, and a settlement started again from nothing sends every call again.
// A block loaded after a restart is held to everything a held block always is (the state it was built on, its time, its deposits, a leg that
// accepts its proof), so a file that is stale or wrong costs a rebuilt block, never a landing.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { join } from 'node:path';
import { bytesOf, hexOf } from './abi.mjs';

const VERSION = 1;
const isHex = (x) => typeof x === 'string' && /^0x[0-9a-fA-F]*$/.test(x);
const isCall = (c) => c && typeof c === 'object' && (typeof c.data === 'string' || (typeof c.selector === 'string' && c.context === true) || (Number.isSafeInteger(c.step) && c.step >= 0 && typeof c.chunk === 'string'));

/// What the file holds for `h` (the leader's held block): its outputs as hex, a call not run as null.
export function heldToJson(h) {
  const outs = Array.from({ length: h.progress.outs.length }, (_, i) => (h.progress.outs[i] == null ? null : hexOf(h.progress.outs[i])));
  return { v: VERSION, height: h.height, pv: h.pv, lists: h.built.lists, includes: h.built.includes, proofs: h.proofs, passedOver: h.passedOver, now: h.now, calls: h.calls, progress: { outs, mined: h.progress.mined, ...(h.progress.pending ? { pending: { index: h.progress.pending.index, hashes: [...h.progress.pending.hashes] } } : {}) } };
}

/// The held block a file's text describes, or null when it describes none this leader could land (another version, a missing or malformed field).
export function heldFromJson(text) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || j.v !== VERSION || !Number.isSafeInteger(j.height) || j.height < 1 || !isHex(j.pv) || !j.lists || typeof j.lists !== 'object') return null;
  if (!Array.isArray(j.includes) || !Array.isArray(j.proofs) || j.proofs.length !== 2 || !j.proofs.every(isHex)) return null;
  if (!Array.isArray(j.passedOver) || !j.passedOver.every((p) => typeof p === 'string') || !Number.isFinite(j.now)) return null;
  if (j.calls != null && !(Array.isArray(j.calls) && j.calls.every(isCall))) return null;
  const p = j.progress;
  if (!p || !Array.isArray(p.outs) || !p.outs.every((o) => o === null || isHex(o)) || !Number.isSafeInteger(p.mined) || p.mined < 0 || p.mined > (j.calls ? j.calls.length : 0)) return null;
  if (p.pending != null && (!Number.isSafeInteger(p.pending.index) || p.pending.index < p.mined
    || p.pending.index >= (j.calls?.length ?? 0) || !isHex(p.outs[p.pending.index])
    || !Array.isArray(p.pending.hashes) || !p.pending.hashes.length
    || !p.pending.hashes.every((h) => typeof h === 'string' && /^0x[0-9a-fA-F]{64}$/.test(h)))) return null;
  const outs = [];
  p.outs.forEach((o, i) => { if (o !== null) outs[i] = bytesOf(o); });
  return { height: j.height, pv: j.pv, built: { publicValues: j.pv, lists: j.lists, includes: j.includes }, proofs: j.proofs, passedOver: j.passedOver, now: j.now, calls: j.calls ?? null, progress: { outs, mined: p.mined, ...(p.pending ? { pending: { index: p.pending.index, hashes: [...p.pending.hashes] } } : {}) }, failed: 0 };
}

export function heldStore(dir) {
  const file = join(dir, 'held.json');
  return {
    save(h, { durable = false } = {}) {
      mkdirSync(dir, { recursive: true });
      const fd = openSync(`${file}.tmp`, 'w', 0o600);
      try { writeFileSync(fd, JSON.stringify(heldToJson(h))); if (durable) fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(`${file}.tmp`, file);
      if (durable) {
        const fd = openSync(dir, 'r');
        try { fsyncSync(fd); } finally { closeSync(fd); }
      }
    },
    load() { try { return heldFromJson(readFileSync(file, 'utf8')); } catch { return null; } },
    clear() { rmSync(file, { force: true }); rmSync(`${file}.tmp`, { force: true }); },
  };
}
