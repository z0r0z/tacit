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
import { Tree, innerOf, leafOf, nullifierOf } from './model.js';
import { open, rhoOf } from './memo.js';
import { TOPIC, decodeLog } from './abi.js';

// Deposit numbers tried past the highest one found. A wallet hands out a number for each shield and each side of an escrow it may be paid on, and
// only some are used (a shield abandoned before it was sent, the side of an escrow that did not pay out); a deposit more than GAP numbers past
// the highest used one is not found by a scan from keys alone. The browser that handed the numbers out keeps the next one and never needs the
// scan for it; a new device does. `rescan({ gap: WIDE_GAP })` ("Look further for deposits" on the card) tries WIDE_GAP past instead: a wallet
// that left more than WIDE_GAP numbers unused in a row asks for more (the cost is one hash pair per number tried, and a scan from the first block).
export const GAP = 20;
export const WIDE_GAP = 500;
export const REORG_DEPTH = 64n; // blocks (two epochs, the finality horizon): a spend that leaves the tree as it is is read again until it is this old
export const LOG_STEP = 5_000n; // blocks per eth_getLogs (the keeper's route carries 5,000; a pool v2 scan through it may ask for more: logStep)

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

/**
 * The pool's Shielded and Transacted logs in [from, to], in chain order, `step` blocks a read. A step wider than LOG_STEP that a route or node
 * will not take falls back to LOG_STEP for the rest of the scan. A read the node refuses because it has not reached those blocks yet ends
 * the scan early: `upTo` on the result is the last block read, from which the next scan goes on.
 */
export async function readLogs(rpc, pool, from, to, step = LOG_STEP) {
  const out = [];
  let upTo = BigInt(from) - 1n;
  step = BigInt(step);
  for (let a = BigInt(from); a <= BigInt(to);) {
    const b = a + step - 1n < BigInt(to) ? a + step - 1n : BigInt(to);
    let logs;
    try {
      logs = await rpc('eth_getLogs', [{ address: pool, fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16), topics: [[TOPIC.Shielded, TOPIC.Transacted]] }]);
    } catch (e) {
      if (step > LOG_STEP) { step = LOG_STEP; continue; }
      if (HEAD_LAG.test(String(e?.message))) break;
      throw e;
    }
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
    this.window = new Map(); // inner -> deposit number, for 0 .. nextDeposit + gap - 1
    this.block = BigInt(fromBlock) - 1n; // last block applied
    this.broken = false;
    this.zero = []; // { nf, block }: notes marked spent by a spend that inserted nothing (no tree root or index would show it reorganised away)
    this.widen();
  }
  widen() { for (let k = this.window.size; k < this.nextDeposit + this.gap; k++) this.window.set(this.keys.depositInner(k), k); }

  add(note) {
    note.nf = nullifierOf(this.keys.nk, note.leaf, note.index);
    note.spent = false;
    this.notes.push(note);
    this.byNf.set(note.nf, note);
  }

  apply(e) {
    if (e.kind === 'Shielded') {
      if (e.index !== this.tree.next) throw new Error(`pool-v2 scan: a shield at ${e.index}, expected ${this.tree.next}`);
      this.tree.placePair(e.leaf, 0n);
      let rho = null, how = null, deposit;
      const k = this.window.get(e.inner);
      if (k !== undefined) {
        rho = this.keys.depositRho(k); how = 'deposit'; deposit = k;
        if (k >= this.nextDeposit) { this.nextDeposit = k + 1; this.widen(); }
      } else if (e.memo.length) {
        const o = open(this.keys, e.memo);
        if (o && innerOf(this.keys.npk, rhoOf(o.s)) === e.inner) { rho = rhoOf(o.s); how = 'memo'; }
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
        if (noOut && e.block !== undefined) this.zero.push({ nf, block: e.block });
      }
      if (noOut) return;
      if (e.index !== this.tree.next) throw new Error(`pool-v2 scan: outputs at ${e.index}, expected ${this.tree.next}`);
      this.tree.placePair(e.out[0], e.out[1]);
      for (let i = 0; i < 2; i++) {
        if (!e.out[i] || !e.memos[i].length) continue;
        const o = open(this.keys, e.memos[i]);
        if (!o) continue;
        const rho = rhoOf(o.s);
        if (leafOf(e.asset, o.value, innerOf(this.keys.npk, rho)) !== e.out[i]) continue;
        this.add({ asset: e.asset, v: o.value, rho, index: e.index + BigInt(i), leaf: e.out[i], how: 'memo' });
      }
    }
  }

  /** Whether `logs` (in chain order) follow on from this tree: each insertion at the index the tree is at. Changes nothing. */
  follows(logs) {
    let next = this.tree.next;
    for (const e of logs) {
      if (e.kind === 'Transacted' && e.out[0] === 0n && e.out[1] === 0n) continue;
      if (e.kind !== 'Shielded' && e.kind !== 'Transacted') continue;
      if (e.index !== next) return false;
      next += 2n;
    }
    return true;
  }

  /** Reads and applies the pool's logs up to `to` (default: the latest block): all of them, or none and a `diverged` error. */
  async sync(rpc, pool, to = null) {
    if (this.broken) throw diverged('an earlier batch failed part way');
    const head = to ?? BigInt(await rpc('eth_blockNumber'));
    await this.recheck(rpc, pool, head);
    if (head <= this.block) return this;
    const logs = await readLogs(rpc, pool, this.block + 1n, head, this.logStep);
    if (!this.follows(logs)) throw diverged(`the logs after block ${this.block} do not follow the tree (${this.tree.next} leaves)`);
    try {
      for (const e of logs) this.apply(e);
    } catch (e) {
      this.broken = true;
      throw Object.assign(e, { diverged: true });
    }
    this.block = logs.upTo;
    return this;
  }

  /**
   * A spend that makes no note changes neither the tree's root nor its size, so a scan that read it in a block that was then reorganised away
   * (and not mined again) would keep its notes marked spent for ever: the index check and the root check have nothing to see. Until such a
   * spend is REORG_DEPTH blocks old its block range is read again, and a note whose spend is no longer there is unspent again.
   */
  async recheck(rpc, pool, head) {
    this.zero = this.zero.filter((z) => z.block + REORG_DEPTH > head);
    if (!this.zero.length) return;
    const from = this.zero.reduce((m, z) => (z.block < m ? z.block : m), this.zero[0].block);
    if (this.block < from) return;
    const logs = await readLogs(rpc, pool, from, this.block, this.logStep);
    const at = new Map();
    for (const e of logs) if (e.kind === 'Transacted') for (const nf of e.nf) if (nf) at.set(nf, e.block);
    this.zero = this.zero.filter((z) => {
      if (z.block > logs.upTo) return true; // the node has not got that far: asked again at the next sync
      if (at.has(z.nf)) { z.block = at.get(z.nf); return true; }
      const n = this.byNf.get(z.nf);
      if (n) n.spent = false;
      return false;
    });
  }

  /** What a later visit needs to go on from here (wallet.js keeps it sealed): the block reached, the leaves, the notes, the deposit numbers. */
  snapshot() {
    const leaves = [];
    for (let i = 0n; i < this.tree.next; i++) leaves.push((this.tree.levels[0].get(i) ?? 0n).toString(16));
    const notes = this.notes.map(({ asset, v, rho, index, leaf, how, deposit, spent }) => ({
      asset: String(asset), v: String(v), rho: String(rho), index: String(index), leaf: String(leaf), how, ...(deposit !== undefined ? { deposit } : {}), spent,
    }));
    return { v: 1, block: String(this.block), gap: this.gap, nextDeposit: this.nextDeposit, leaves, notes, zero: this.zero.map((z) => [String(z.nf), String(z.block)]) };
  }

  /** A scanner that goes on from a snapshot (its tree hashed once; its notes' nullifiers worked out again from the keys). */
  static restore(keys, snap, opts = {}) {
    if (snap?.v !== 1 || !Array.isArray(snap.leaves) || snap.leaves.length % 2 || !Array.isArray(snap.notes)) throw new Error('pool-v2 scan: not a snapshot');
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
    }
    s.block = BigInt(snap.block);
    if (Array.isArray(snap.zero)) s.zero = snap.zero.map(([nf, block]) => ({ nf: BigInt(nf), block: BigInt(block) })).filter((z) => s.byNf.has(z.nf));
    return s;
  }

  unspent(asset) { return this.notes.filter((n) => !n.spent && (asset == null || n.asset === BigInt(asset))); }
  balance(asset) { return this.unspent(asset).reduce((a, n) => a + n.v, 0n); }
}
