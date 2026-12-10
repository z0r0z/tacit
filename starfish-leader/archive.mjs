// The blocks the leader has seen land, kept on its disk (ARCHIVE_DIR/<height>.json: the block's public values and the lists its calldata carried),
// so a restart rebuilds the node from them and not from the chain's logs. Pure, so tested: tests/starfish-leader-units.test.mjs.
import { bytesOf, hexOf, wordOf, WORDS } from './abi.mjs';

const LISTS = ['leaves', 'memos', 'deposits', 'exits', 'migrations', 'migrationTotals'];

/// A block's file, from its public values and the lists it published (bytes or hex, as the call carried them). `ethBlock`: where it landed, when
/// known; `includes`: the ids of the spends of this leader's that it held.
export function archiveEntry(pv, lists, { ethBlock = null, includes = [] } = {}) {
  const l = { nullifiers: [...lists.nullifiers].map((n) => hexOf(bytesOf(n))), anchors: [...lists.anchors].map((n) => hexOf(bytesOf(n))), refunds: [...(lists.refunds || [])].map((a) => String(a).toLowerCase()) };
  for (const k of LISTS) l[k] = hexOf(bytesOf(lists[k]));
  return { publicValues: hexOf(bytesOf(pv)), lists: l, includes, ...(ethBlock != null ? { ethBlock } : {}) };
}

/// Blocks 1..`upTo` from the archive, each read and checked to start where the one before ended. → { ok: true, blocks: [{ height, pv, lists }],
/// first (the state block 1 starts from), last (the state the last ends at) } or { ok: false, why }. `read(height)` gives a block's file as text, or null.
export function loadArchive(upTo, read) {
  const blocks = [];
  let prev = null, first = null;
  for (let h = 1; h <= upTo; h++) {
    const text = read(h);
    if (text == null) return { ok: false, why: `no file for block ${h}` };
    let a, pv;
    try {
      a = JSON.parse(text);
      pv = bytesOf(a.publicValues);
      if (pv.length !== 32 * WORDS) throw new Error('public values');
      if (LISTS.some((k) => typeof a.lists?.[k] !== 'string') || !Array.isArray(a.lists?.nullifiers) || !Array.isArray(a.lists?.anchors)) throw new Error('lists');
    } catch (e) { return { ok: false, why: `block ${h}'s file does not read (${e.message})` }; }
    if (prev !== null && wordOf(pv, 0) !== prev) return { ok: false, why: `block ${h} does not start where block ${h - 1} ended` };
    if (first === null) first = wordOf(pv, 0);
    prev = wordOf(pv, 1);
    blocks.push({ height: h, pv, lists: a.lists });
  }
  return { ok: true, blocks, first, last: prev };
}
