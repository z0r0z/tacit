// What a block is held to before it is proven, and so before anything is paid for on chain.
//
// 1. The key cap. `land` refuses a block that publishes more than MAX_KEYS nullifier keys (the contract's MAX_SPENDS counts keys, one to three
//    a spend), while the node's own limit counts spends. A block over it would be proven and its hash leg settled, and then not land.
//    BLOCK_KEYS (unset: none) is a lower cap of the operator's, for how long a block takes to prove. It trims only what a block need not
//    carry: its own spends, and queue entries after those it must read. The entries `land` may oblige a block to read (MAX_FORCED of at
//    most three keys each) are read whatever it says, under MAX_KEYS alone.
//
// 2. The guests. The node's `/build` runs the block program natively, which is not the program that is proven: another target, another
//    allocator, the guest's memory and input limits, its own checks. With GUEST_EXEC_ZIREN and GUEST_EXEC_SP1 set (command templates with
//    {input}, {out} and {publicValues}, like the provers'), the block's input is first executed in each active leg's executor on the pinned
//    ELF. A command answers in one of three ways:
//      exit 0, {out} holding the words the guest committed (0x hex): the guest ran; words other than the block's are a refusal
//      exit 42 (EXEC_REFUSED): the guest ran and refused this input (a panic, a trap, a limit)
//      anything else, a timeout included: no verdict (a machine, a connection, a setting). No verdict never holds a block back: it is
//      logged and the block goes on to the provers, as it did before there was a gate.
//    A refused block is narrowed: fewer of its own spends, or fewer of the queue's entries. The queue's entries are read in order and none
//    that the leader must read may be left out, so an entry refused among those holds the leader until `land` allows it to be passed over.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bytesOf } from './abi.mjs';
import { fill, runCommand } from './provers.mjs';

/// TacitBlocksV2.MAX_SPENDS (internal, so not to be read from the contract).
export const MAX_KEYS = 45;
export const EXEC_REFUSED = 42;

/// BLOCK_KEYS as set: null when unset (no cap but the contract's). At least 3, so that any one spend or entry fits.
export function blockKeys(v) {
  if (v == null || String(v).trim() === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 3 || n > MAX_KEYS) throw new Error(`BLOCK_KEYS must be a whole number from 3 to ${MAX_KEYS} (got ${v})`);
  return n;
}

/// Both active legs' executors on one input: { verdict: 'ok' | 'refused' | 'unknown', leg?, why? }. One leg's refusal is the block's.
export function makeExec({ commands, dir, timeoutMs, env, active = [true, true], log = () => {}, run = runCommand }) {
  const legs = ['ziren', 'sp1'].map((leg, i) => ({ leg, command: commands[i], on: active[i] && Boolean(commands[i]) })).filter((l) => l.on);
  return async (built) => {
    if (!legs.length) return { verdict: 'ok' };
    const inputFile = join(dir, 'gate.in');
    writeFileSync(inputFile, bytesOf(built.input));
    const pv = String(built.publicValues).toLowerCase();
    const results = await Promise.all(legs.map(async ({ leg, command }) => {
      const out = `${inputFile}.${leg}`;
      rmSync(out, { force: true });
      try {
        await run(fill(command, { input: inputFile, out, publicValues: built.publicValues }), { timeoutMs, env });
      } catch (e) {
        if (e?.code === EXEC_REFUSED) return { verdict: 'refused', leg, why: 'the guest refused the input' };
        return { verdict: 'unknown', leg, why: String(e?.message || e).slice(0, 200) };
      }
      let got;
      try { got = readFileSync(out, 'utf8').trim().split('\n')[0].trim().toLowerCase(); } catch { return { verdict: 'unknown', leg, why: 'the executor wrote no answer' }; }
      if (!/^0x([0-9a-f]{2})*$/.test(got)) return { verdict: 'unknown', leg, why: 'the executor\'s answer is not hex' };
      return got === pv ? { verdict: 'ok', leg } : { verdict: 'refused', leg, why: 'the guest committed other public values than the block' };
    }));
    for (const r of results) if (r.verdict === 'unknown') log({ guestGateNoVerdict: r.leg, why: r.why });
    return results.find((r) => r.verdict === 'refused') || results.find((r) => r.verdict === 'unknown') || { verdict: 'ok' };
  };
}

const STOPS = /the queue's entry (\d+) stops the block program/;

/// The block to prove in place of `built` (what `/build` answered for `ask`): { built, ask }, or { blocked: { entry, why } } when no block this
/// leader may build passes. `done` is the contract's queueDone, `skip` how many entries are passed over unread, `overdue` how many after them
/// the block must read, `late` whether the queue is backlogged (a landing must then reach an entry). `build` is `/build`, `exec` makeExec's.
export async function fitBlock({ built, ask, done, skip, overdue, late = false, build, exec, log = () => {}, maxKeys = MAX_KEYS, softKeys = null, maxExecs = 24 }) {
  let execs = 0;
  // the cap on a block's keys as asked: the contract's always, and `softKeys` while there is a spend to leave out (one stays in a block that reads no entry)
  const capFor = (b, a) => (softKeys != null && b.lists.nullifiers.length > softKeys && b.includes.length > (a.take > a.skip ? 0 : 1) ? Math.min(softKeys, maxKeys) : maxKeys);
  const underCap = async (b, a) => {
    for (let cap; b.lists.nullifiers.length > (cap = capFor(b, a));) {
      const n = b.includes.length, over = b.lists.nullifiers.length - cap;
      if (!n) throw new Error(`the block's queue entries alone publish ${b.lists.nullifiers.length} keys, over the ${maxKeys} land takes`);
      let max = Math.max(0, n - Math.max(1, Math.ceil(over / 3)));
      if (max === 0 && a.take === 0) { if (n === 1) throw new Error('one spend alone publishes more keys than land takes'); max = 1; }
      log({ guestGateKeys: b.lists.nullifiers.length, spends: n, retryWith: max });
      a = { ...a, max };
      b = await build(a);
    }
    return { b, a };
  };
  // one candidate: built, within the key cap, and executed. A native stop (the node's) is a refusal like a guest's.
  const probe = async (a, b = null) => {
    let r;
    try { r = await underCap(b || (await build(a)), a); } catch (e) {
      const m = STOPS.exec(String(e?.message || ''));
      if (m) return { verdict: 'refused', why: m[0], ask: a };
      throw e;
    }
    if (++execs > maxExecs) throw new Error(`the guest gate took more than ${maxExecs} executions on one block`);
    return { ...(await exec(r.b)), built: r.b, ask: r.a };
  };

  let cur = { ...ask };
  // still over BLOCK_KEYS with every spend that can be left out left out: the queue entries the block need not read wait for a later block, last first
  if (softKeys != null) {
    const floor = Math.max(skip + overdue, late ? Math.max(skip, 1) : 0);
    let fitted = null;
    try { fitted = await underCap(built, cur); } catch (e) { if (!STOPS.test(String(e?.message || ''))) throw e; }
    while (fitted && fitted.b.lists.nullifiers.length > softKeys && cur.take > floor) {
      const next = { ...cur, take: cur.take - 1 };
      try { fitted = await underCap(await build(next), next); } catch (e) {
        if (/an empty block/.test(String(e?.message || '')) || STOPS.test(String(e?.message || ''))) break;
        throw e;
      }
      cur = next;
      built = fitted.b;
      log({ blockKeys: built.lists.nullifiers.length, cap: softKeys, queueTake: cur.take });
    }
  }
  let all = await probe(cur, built);
  // (each turn of this loop lowers `take` or excludes a spend)
  for (;;) {
    if (all.verdict !== 'refused') return { built: all.built, ask: all.ask };
    const take = cur.take;
    log({ guestGateRefused: all.leg ?? 'native', why: all.why, take, skip, spends: all.built?.includes.length ?? null });
    const spends = all.built ? all.built.includes.length : (cur.max ?? 0);
    const bare = take > 0 ? (spends === 0 ? all : await probe({ ...cur, max: 0 })) : null;
    if (!bare || bare.verdict !== 'refused') {
      // the block's own spends: the most of them, best first, that pass
      let lo = 0, hi = all.ask.max != null ? Math.min(all.ask.max, spends) : spends, best = bare;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        const p = await probe({ ...cur, max: mid });
        if (p.verdict === 'refused') hi = mid; else { lo = mid; best = p; }
      }
      if (best && best.verdict !== 'refused') return { built: best.built, ask: best.ask };
      // not even the best spend alone, with no entry to read: it is left out and the rest are tried
      const id = all.built?.includes[0];
      if (!id || (cur.exclude || []).includes(id)) return { blocked: { entry: null, why: 'no spend of the block passes the guests' } };
      log({ guestGateExcluded: id });
      cur = { ...cur, exclude: [...(cur.exclude || []), id] };
      let next;
      try { next = await build(cur); } catch (e) {
        if (/an empty block/.test(String(e?.message || ''))) return { blocked: { entry: null, why: 'no spend that waits passes the guests' } };
        throw e;
      }
      all = await probe(cur, next);
      continue;
    }
    // the queue's: the first prefix of the entries read that is refused on its own
    let cut = take - 1;
    for (let c = skip > 0 ? skip : skip + 1; c < take; c++) {
      if ((await probe({ ...cur, take: c, max: 0 })).verdict === 'refused') { cut = c - 1; break; }
    }
    if (skip > 0 && cut < skip) return { blocked: { entry: null, why: 'the block that passes the entries over, reading none, is refused by the guests' } };
    const entry = done + cut;
    if (cut < skip + overdue || (late && cut === 0)) return { blocked: { entry, why: all.why } };
    cur = { ...cur, take: cut };
    let next;
    try { next = await build(cur); } catch (e) {
      if (/an empty block/.test(String(e?.message || ''))) return { blocked: { entry, why: all.why } };
      throw e;
    }
    all = await probe(cur, next);
  }
}
