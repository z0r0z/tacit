// Finding a wallet's notes in pool v2 from its keys and the pool's public events alone, and rebuilding the tree a spend proves against.
//
// A scan reads every Shielded and Transacted log of the pool (one eth_getLogs filter on the pool's address and the two topics: it names
// nothing of the wallet's own) and replays them in chain order:
//   - Shielded(asset, from, leaf, index, units, inner, memo) inserts (leaf, 0). The note is the wallet's when `inner` is one of its numbered
//     deposits (keys.js; deposits 0 .. highest found + GAP are tried) or when the memo opens for its keys to a rho whose inner is `inner`.
//     Its value is the event's units (a shield memo carries none).
//   - Transacted(asset, nf0, nf1, out0, out1, index, memo0, memo1) marks the wallet's notes whose nullifier it names as spent, and inserts
//     (out0, out1) unless both are 0. An output is the wallet's when its memo opens for its keys and h3(LEAF; asset, value, h2(INNER; npk, rho))
//     is the output: a memo that opens to anything else is ignored.
// Spent notes are found from Transacted events only, never by asking the pool's `spent(nf)`, which would name a note to whoever answers.
//
// A sync applies the logs it read whole or not at all: their insertion indices are checked against the tree before any is applied, and logs
// that do not follow on (a chain reorganised under the scan, a node that skipped blocks) throw `diverged` and change nothing. A scanner that
// failed part way through a batch for any other reason is marked broken and every later sync throws `diverged` too: the wallet then starts a
// fresh scan (wallet.js also checks the rebuilt root against the pool's own at the block the scan reached).
//
// A block's logs are settled only once they were read when the block was REORG_DEPTH old. Every sync reads again from the first block that is
// not settled, so what a node that was a few blocks behind left out of one answer is in the next, and a log read before is checked against the
// tree and not applied twice. `block` is the last block applied (the tree is the pool's there); `settled` is where the next read starts.
import { Tree, innerOf, leafOf, nullifierOf } from './model.js';
import { open } from './memo.js';
import { TOPIC, decodeLog } from './abi.js';

// Deposit numbers tried past the highest one found. A wallet hands out a number for each shield and each side of an escrow it may be paid on, and
// only some are used (a shield abandoned before it was sent, the side of an escrow that did not pay out); a deposit more than GAP numbers past
// the highest used one is not found by a scan from keys alone. The browser that handed the numbers out keeps the next one and never needs the
// scan for it; a new device does. `rescan({ gap: WIDE_GAP })` ("Look further for deposits" on the card) tries WIDE_GAP past instead: a wallet
// that left more than WIDE_GAP numbers unused in a row asks for more (the cost is one hash pair per number tried, and a scan from the first block).
export const GAP = 20;
export const WIDE_GAP = 500;
export const REORG_DEPTH = 64n; // blocks (two epochs, the finality horizon): the logs of a block younger than this are read again at every sync
export const LOG_STEP = 5_000n; // blocks per eth_getLogs (the keeper's route carries 5,000; a pool v2 scan through it may ask for more: logStep)
const HEAD_SLACK = 32n; // blocks: a node that has not reached the height the scan was given is asked for this many fewer, once

/** A JSON-RPC caller over a fetch (the page passes a fetch on the private route; tests a plain one). */
export function makeRpc(url, fetchImpl) {
  let id = 0;
  return async (method, params = []) => {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const j = await r.json();
    if (j.error) throw Object.assign(new Error(j.error.message || 'rpc error'), { rpc: j.error });
    return j.result;
  };
}

// A public node answers from several machines, and the one asked for logs may be a block or two behind the one that gave the height.
const HEAD_LAG = /beyond current head|exceeds? (the )?(current )?head|after last accepted|header not found|unknown block|block not found/i;
// What a node says when asking for fewer blocks changes nothing: it no longer has that history, or it is counting requests.
const NOT_BY_WIDTH = /pruned|unavailable|rate.?limit|too many requests|quota|unauthori[sz]ed|forbidden|not (supported|allowed)|method not found/i;

/**
 * The pool's Shielded and Transacted logs in [from, to], in chain order, `step` blocks a read. A step wider than LOG_STEP that a route or node
 * will not take falls back to LOG_STEP for the rest of the scan. A read the node answers with an error of its own after that (`rpc` on the
 * error, as makeRpc sets it: more logs or blocks than it gives in one answer) is asked again for half as many blocks, down to one block, and
 * the scan goes on at that width; an error for one block, a node without that history, a rate limit and a request that failed are thrown.
 * A read the node refuses because it has not reached those blocks yet is asked once more for HEAD_SLACK blocks fewer and the scan ends
 * there: `upTo` on the result is the last block read, from which the next scan goes on (Scanner.sync throws when that is far from the head).
 */
export async function readLogs(rpc, pool, from, to, step = LOG_STEP) {
  const out = [];
  let upTo = BigInt(from) - 1n;
  step = BigInt(step);
  let top = BigInt(to), lowered = false;
  for (let a = BigInt(from); a <= top;) {
    const b = a + step - 1n < top ? a + step - 1n : top;
    let logs;
    try {
      logs = await rpc('eth_getLogs', [{ address: pool, fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16), topics: [[TOPIC.Shielded, TOPIC.Transacted]] }]);
    } catch (e) {
      if (step > LOG_STEP) { step = LOG_STEP; continue; }
      if (HEAD_LAG.test(String(e?.message))) {
        if (lowered) break;
        lowered = true; top -= HEAD_SLACK;
        continue;
      }
      if (b > a && e?.rpc && !NOT_BY_WIDTH.test(String(e?.message))) { step = (b - a + 1n) / 2n; continue; }
      throw e;
    }
    if (!Array.isArray(logs)) throw new Error('pool-v2 scan: the node gave no list of logs');
    for (const l of logs) { const e = decodeLog(l); if (e) out.push(e); }
    upTo = b;
    a = b + 1n;
  }
  out.sort((x, y) => (x.block === y.block ? Number(x.logIndex - y.logIndex) : x.block < y.block ? -1 : 1));
  return Object.assign(out, { upTo });
}

const diverged = (why) => Object.assign(new Error(`pool-v2 scan: ${why}: scan again`), { diverged: true });

/** A wallet's view of one pool: the whole tree, its own notes, the next deposit number. */
export class Scanner {
  constructor(keys, { fromBlock = 0n, gap = GAP, logStep = LOG_STEP } = {}) {
    this.keys = keys;
    this.gap = Math.max(GAP, Number(gap) || GAP);
    this.logStep = BigInt(logStep);
    this.tree = new Tree();
    this.notes = []; // { asset, v, rho, index, leaf, nf, spent, how: 'deposit' | 'memo', deposit? }
    this.byNf = new Map();
    this.nextDeposit = 0; // highest deposit number found, plus one
    this.window = new Map(); // inner -> deposit number, for 0 .. nextDeposit + gap - 1, or up to a widen()'s floor when that is further
    this.block = BigInt(fromBlock) - 1n; // last block applied
    this.settled = this.block; // last block whose logs are settled: the next read starts after it
    this.broken = false;
    // nf -> { block, miss }: notes marked spent by a spend that inserted nothing (no tree root or index would show it reorganised away), until
    // its block is settled
    this.recent = new Map();
    // leaf index -> { block, miss }: insertions read in a block that is not settled, to be seen there once more before it is (a block
    // reorganised away and mined empty changes no later index, so nothing else in the logs shows it)
    this.young = new Map();
    this.widen();
  }
  /** The deposit numbers tried: `gap` past the highest one found, and every one below `floor`, the count this browser has handed out. */
  widen(floor = 0) { for (let k = this.window.size; k < Math.max(this.nextDeposit + this.gap, floor); k++) this.window.set(this.keys.depositInner(k), k); }

  add(note) {
    note.nf = nullifierOf(this.keys.nk, note.leaf, note.index);
    note.spent = false;
    this.notes.push(note);
    this.byNf.set(note.nf, note);
  }

  /** Whether the tree already holds (left, right) at `index`: an insertion read before, which is not applied twice. */
  has(index, left, right) { return index < this.tree.next && this.tree.levels[0].get(index) === left && this.tree.levels[0].get(index + 1n) === right; }

  apply(e) {
    if (e.kind === 'Shielded') {
      if (this.has(e.index, e.leaf, 0n)) return;
      if (e.index !== this.tree.next) throw new Error(`pool-v2 scan: a shield at ${e.index}, expected ${this.tree.next}`);
      this.tree.placePair(e.leaf, 0n);
      if (e.block !== undefined) this.young.set(e.index, { block: e.block, miss: 0 });
      let rho = null, how = null, deposit;
      const k = this.window.get(e.inner);
      if (k !== undefined) {
        rho = this.keys.depositRho(k); how = 'deposit'; deposit = k;
        if (k >= this.nextDeposit) { this.nextDeposit = k + 1; this.widen(); }
      } else if (e.memo.length) {
        const o = open(this.keys, e.memo);
        const r = o && this.keys.memoRho(o.s);
        if (o && innerOf(this.keys.npk, r) === e.inner) { rho = r; how = 'memo'; }
      }
      if (rho !== null && leafOf(e.asset, e.units, e.inner) === e.leaf) this.add({ asset: e.asset, v: e.units, rho, index: e.index, leaf: e.leaf, how, deposit });
      return;
    }
    if (e.kind === 'Transacted') {
      const noOut = e.out[0] === 0n && e.out[1] === 0n;
      for (const nf of e.nf) {
        const n = nf && this.byNf.get(nf);
        if (!n) continue;
        n.spent = true;
        n.spentAt = e.block;
        // a spend that inserts is in the tree, and the tree answers for it from here on
        if (noOut && e.block !== undefined) this.recent.set(nf, { block: e.block, miss: 0 }); else this.recent.delete(nf);
      }
      if (noOut || this.has(e.index, e.out[0], e.out[1])) return;
      if (e.index !== this.tree.next) throw new Error(`pool-v2 scan: outputs at ${e.index}, expected ${this.tree.next}`);
      this.tree.placePair(e.out[0], e.out[1]);
      if (e.block !== undefined) this.young.set(e.index, { block: e.block, miss: 0 });
      for (let i = 0; i < 2; i++) {
        if (!e.out[i] || !e.memos[i].length) continue;
        const o = open(this.keys, e.memos[i]);
        if (!o || o.value === 0n) continue; // a note of nothing is not one to hold or spend
        const rho = this.keys.memoRho(o.s);
        if (leafOf(e.asset, o.value, innerOf(this.keys.npk, rho)) !== e.out[i]) continue;
        this.add({ asset: e.asset, v: o.value, rho, index: e.index + BigInt(i), leaf: e.out[i], how: 'memo' });
      }
    }
  }

  /**
   * Whether `logs` (in chain order) follow on from this tree: an insertion read before is the pair the tree holds at its index, and each new
   * one is at the index the tree is at. Changes nothing.
   */
  follows(logs) {
    let next = this.tree.next;
    for (const e of logs) {
      const pair = e.kind === 'Shielded' ? [e.leaf, 0n] : e.kind === 'Transacted' && (e.out[0] !== 0n || e.out[1] !== 0n) ? e.out : null;
      if (!pair || this.has(e.index, pair[0], pair[1])) continue;
      if (e.index !== next) return false;
      next += 2n;
    }
    return true;
  }

  /**
   * Reads and applies the pool's logs from the first block that is not settled up to `to` (default: the latest block): all of them, or none
   * and a `diverged` error. A node that leaves the scan more than REORG_DEPTH blocks short of `to` is an error too (`behind` on it): what
   * was read is kept, and the wallet does not take a scan that old for the pool as it is now.
   */
  async sync(rpc, pool, to = null) {
    if (this.broken) throw diverged('an earlier batch failed part way');
    const head = to ?? BigInt(await rpc('eth_blockNumber'));
    if (head <= this.block) return this;
    const logs = await readLogs(rpc, pool, this.settled + 1n, head, this.logStep);
    if (!this.follows(logs)) throw diverged(`the logs after block ${this.settled} do not follow the tree (${this.tree.next} leaves)`);
    try {
      for (const e of logs) this.apply(e);
    } catch (e) {
      this.broken = true;
      throw Object.assign(e, { diverged: true });
    }
    if (logs.upTo > this.block) this.block = logs.upTo;
    this.settle(logs, head);
    if (head - this.block > REORG_DEPTH) {
      throw Object.assign(new Error(`This node is ${head - this.block} blocks behind the chain, so what it shows is out of date. Try again in a minute.`), { behind: head - this.block });
    }
    return this;
  }

  /**
   * Moves `settled` up to the last block this read covered at REORG_DEPTH or older.
   *
   * A spend that makes no note changes neither the tree's root nor its size, so the index check and the root check have nothing to see when
   * the block it was read in is reorganised away and it is not mined again. Its note stays marked spent while that block is young (an answer
   * without it may come from a node that is behind), and the block is read again at each sync. Once the block is REORG_DEPTH old a read
   * that has the spend settles it, and a note whose spend two reads in a row do not have is unspent again; until one or the other, nothing
   * from that block on is settled. An insertion is held to the same: one that two reads of a block that old do not have is not on the chain,
   * and the scan has diverged.
   */
  settle(logs, head) {
    const deep = head - REORG_DEPTH < logs.upTo ? head - REORG_DEPTH : logs.upTo;
    const there = new Set();
    for (const e of logs) if (e.kind === 'Transacted' && e.out[0] === 0n && e.out[1] === 0n) for (const nf of e.nf) if (nf) there.add(nf);
    let to = deep;
    const inserted = new Set();
    for (const e of logs) if (e.kind === 'Shielded' || (e.kind === 'Transacted' && (e.out[0] !== 0n || e.out[1] !== 0n))) inserted.add(e.index);
    for (const [index, y] of this.young) {
      if (y.block > deep) continue;
      if (inserted.has(index)) { this.young.delete(index); continue; }
      if (++y.miss >= 2) { this.broken = true; throw diverged(`the leaves at ${index} are not on the chain any more`); }
      if (y.block <= to) to = y.block - 1n;
    }
    for (const [nf, z] of this.recent) {
      if (z.block > deep) continue;
      if (there.has(nf)) { this.recent.delete(nf); continue; }
      if (++z.miss >= 2) {
        const n = this.byNf.get(nf);
        if (n) { n.spent = false; delete n.spentAt; }
        this.recent.delete(nf);
      } else if (z.block <= to) to = z.block - 1n;
    }
    if (to > this.settled) this.settled = to;
  }

  // A tip observation affects balances immediately, but cannot retire retry
  // protection until the scanner has settled the block containing the spend.
  settledSpend(nf) {
    const n = this.byNf.get(nf);
    return !!n?.spent && n.spentAt != null && n.spentAt <= this.settled;
  }

  /** What a later visit needs to go on from here (wallet.js keeps it sealed): the block reached, the leaves, the notes, the deposit numbers. */
  snapshot() {
    const leaves = [];
    for (let i = 0n; i < this.tree.next; i++) leaves.push((this.tree.levels[0].get(i) ?? 0n).toString(16));
    const notes = this.notes.map(({ asset, v, rho, index, leaf, how, deposit, spent, spentAt }) => ({
      asset: String(asset), v: String(v), rho: String(rho), index: String(index), leaf: String(leaf), how, ...(deposit !== undefined ? { deposit } : {}), spent, ...(spent && spentAt != null ? { spentAt: String(spentAt) } : {}),
    }));
    return {
      v: 3, block: String(this.block), settled: String(this.settled), gap: this.gap, nextDeposit: this.nextDeposit, leaves, notes,
      recent: [...this.recent].map(([nf, z]) => [String(nf), String(z.block), z.miss]),
      young: [...this.young].map(([i, y]) => [String(i), String(y.block), y.miss]),
    };
  }

  /**
   * A scanner that goes on from a snapshot (its tree hashed once; its notes' nullifiers worked out again from the keys). A snapshot of an
   * earlier form is not taken, and the wallet scans from the deploy block instead: v 1 says nothing of what was settled, and a v 2 scan may
   * have passed over a deposit at a number this browser handed out past its window.
   */
  static restore(keys, snap, opts = {}) {
    if (snap?.v !== 3 || !Array.isArray(snap.leaves) || snap.leaves.length % 2 || !Array.isArray(snap.notes) || !Array.isArray(snap.recent) || !Array.isArray(snap.young)
      || !/^-?\d+$/.test(String(snap.block)) || !/^-?\d+$/.test(String(snap.settled)) || BigInt(snap.settled) > BigInt(snap.block)) throw new Error('pool-v2 scan: not a snapshot');
    const s = new Scanner(keys, { ...opts, gap: snap.gap });
    for (let i = 0; i < snap.leaves.length; i += 2) s.tree.placePair(BigInt('0x' + snap.leaves[i]), BigInt('0x' + snap.leaves[i + 1]));
    s.tree.settle();
    s.nextDeposit = Number(snap.nextDeposit) || 0;
    s.widen();
    for (const n of snap.notes) {
      const note = { asset: BigInt(n.asset), v: BigInt(n.v), rho: BigInt(n.rho), index: BigInt(n.index), leaf: BigInt(n.leaf), how: n.how, ...(n.deposit !== undefined ? { deposit: n.deposit } : {}) };
      if (note.index >= s.tree.next || s.tree.levels[0].get(note.index) !== note.leaf) throw new Error('pool-v2 scan: a kept note is not in the kept tree');
      s.add(note);
      note.spent = !!n.spent;
      // Older v3 snapshots lack the spend height. Their last scanned block
      // is a conservative upper bound until the next read sees the event.
      if (note.spent) note.spentAt = BigInt(n.spentAt ?? snap.block);
    }
    s.block = BigInt(snap.block);
    s.settled = BigInt(snap.settled);
    for (const [nf, block, miss] of snap.recent) if (s.byNf.has(BigInt(nf))) s.recent.set(BigInt(nf), { block: BigInt(block), miss: Number(miss) || 0 });
    for (const [index, block, miss] of snap.young) s.young.set(BigInt(index), { block: BigInt(block), miss: Number(miss) || 0 });
    return s;
  }

  unspent(asset) { return this.notes.filter((n) => !n.spent && (asset == null || n.asset === BigInt(asset))); }
  balance(asset) { return this.unspent(asset).reduce((a, n) => a + n.v, 0n); }
}
