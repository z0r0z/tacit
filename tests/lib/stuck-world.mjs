// A stand-in chain, order book and bridge for the stuck loop. A `crashAt` kills the process just before or just after the nth outside call.
import { keyOf } from '../../fastbridge-lp/lib/stuck.mjs';
export const TAC = 10n ** 8n, ME = '0014' + 'aa'.repeat(20);
export function world({ stuck = [], asks = [], clock = 1_797_000_000, buyers = () => true, homeLooks = 3, ethUnit = null, ethLooks = 4, ethEnd = () => 'home' } = {}) {
  let id = 0; const hex = () => (++id).toString(16).padStart(64, '0');
  const w = { t: clock, held: new Map(), cls: new Map(), book: new Map(), spends: new Map(), mempool: [], signed: [], takes: [], homes: new Map(), lent: 0n, calls: 0, crash: null, disk: null, traced: new Set() };
  const give = (amount, cls, hops = 5) => { const n = { txid: hex(), vout: 0, amount }; w.held.set(keyOf(n), n); w.cls.set(keyOf(n), { cls, hops }); return n; };
  w.give = give;
  for (const a of stuck) give(a.amount, a.cls || 'long', 256);
  w.ask = (a) => { const x = { id: 'a' + ++id, txid: hex(), vout: 0, expiry: w.t + 90 * 86400, mine: false, ...a }; w.book.set(keyOf(x), x); w.cls.set(keyOf(x), { cls: a.cls || 'clean', hops: a.hops ?? 5 }); return x; };
  asks.forEach(w.ask);
  const at = async (name, fn) => { const n = ++w.calls; if (w.crash === n - 0.5) { w.crash = null; throw Object.assign(new Error(`crash before ${name}`), { crash: true }); } const r = await fn(); if (w.crash === n) { w.crash = null; throw Object.assign(new Error(`crash after ${name}`), { crash: true }); } return r; };
  w.io = {
    busy: () => false, notes: () => at('notes', () => [...w.held.values()]), asks: () => at('asks', () => [...w.book.values()].filter((a) => a.expiry > w.t)),
    own: (n) => at('own', () => { if (!w.held.has(keyOf(n))) throw new Error('not held'); return w.cls.get(keyOf(n)) || null; }),
    trace: (n) => at('trace', () => { if (w.held.has(keyOf(n)) || w.book.get(keyOf(n))?.mine) throw new Error('a held note was named to the bridge'); w.traced.add(keyOf(n)); return w.cls.get(keyOf(n)) || null; }),
    spend: (x, v) => at('spend', () => w.spends.get(`${x}:${v}`) || null),
    list: ({ note, sats, expiry }) => at('list', () => { if (w.book.has(keyOf(note))) throw new Error('already listed'); if (!w.held.has(keyOf(note))) throw new Error('not held'); w.signed.push({ k: keyOf(note), sats, amount: note.amount }); w.book.set(keyOf(note), { id: 's' + ++id, txid: note.txid, vout: note.vout, amount: note.amount, sats, expiry, mine: true }); }),
    unlist: (n) => at('unlist', () => { w.book.delete(keyOf(n)); }),
    take: (a) => at('take', () => { if (!w.book.has(keyOf(a)) || w.spends.has(keyOf(a))) throw new Error('already spent'); w.takes.push(a); w.takeAt = w.t; w.mempool.push({ a, buyer: 'me' }); spend(a, 'me'); }),
    home: (n) => at('home', () => { const k = keyOf(n), c = w.cls.get(k); if (!w.homes.has(k)) { if (!w.held.has(k)) throw new Error('not confirmed yet'); if (c.cls !== 'clean') throw new Error('the bridge will not take it'); w.homes.set(k, homeLooks); w.held.delete(k); } const l = w.homes.get(k) - 1; w.homes.set(k, l); if (l === 0) w.lent += BigInt(n.amount); return { done: l <= 0, stage: 'folded' }; }),
  };
  // the way home through ETH, when the world has one (`ethUnit`: sats for one TAC, every fee in): a lock, then a note of ETH, then a swap of it in the pool
  w.swaps = []; w.eth = new Map();
  if (ethUnit) w.io.swap = {
    quote: (most) => at('eth quote', () => { const sats = Math.min(most, 1_000_000); return { sats, cost: sats + 900, tac: (BigInt(sats + 900) * TAC) / BigInt(typeof ethUnit === 'function' ? ethUnit(w) : ethUnit) }; }),
    start: (q) => at('eth start', () => { const s = { id: hex(), at: w.t, sats: q.sats, cost: q.cost, tac: q.tac, looks: 0, end: ethEnd(w) }; w.swaps.push(s); return s.id; }),
    find: (since) => at('eth find', () => w.swaps.filter((s) => s.at >= since).at(-1)?.id || null),
    step: async (e, keep) => {
      const s = w.swaps.find((x) => x.id === e.id);
      if (await at('eth look', () => ++s.looks < ethLooks)) return { state: 'working' };
      if (s.end !== 'home') return { state: s.end, lock: s.id };
      if (!e.note) { e.note = s.id; await keep(); }
      if (s.done) return { state: 'home', tac: e.out, lock: s.id };
      e.out = String(s.tac); await keep();
      await at('eth route', () => { if (s.done) throw new Error('the note is spent'); s.done = true; w.lent += s.tac; });
      return { state: 'home', tac: s.tac, lock: s.id };
    },
  };
  function spend(a, who) { const txid = hex(); w.spends.set(keyOf(a), { txid, confirmed: false, who, vin: [{ txid: hex(), vout: 0 }, { txid: a.txid, vout: a.vout }], vout: [{ script: who === 'me' ? ME : 'ffff', sats: 546 }, { script: a.mine ? ME : 'eeee', sats: a.sats }] }); }
  w.load = () => at('load', () => (w.disk ? JSON.parse(w.disk) : null)); w.save = (s) => at('save', () => { w.disk = JSON.stringify(s); });
  w.mine = () => { // a block: purchases confirm, and a buyer takes the cheapest of the provider's listings
    for (const [k, s] of w.spends) if (!s.confirmed) { s.confirmed = true; const a = w.book.get(k); w.book.delete(k); w.held.delete(k); if (s.who === 'me') { const n = { txid: s.txid, vout: 0, amount: a.amount }; w.held.set(keyOf(n), n); const c = w.cls.get(k); w.cls.set(keyOf(n), { ...c, hops: c.hops + 1 }); } }
    const m = [...w.book.values()].filter((a) => a.mine && !w.spends.has(keyOf(a))).sort((a, b) => Number(BigInt(a.sats) * b.amount - BigInt(b.sats) * a.amount))[0];
    if (m && buyers(m, w)) spend(m, 'other');
  };
  return w;
}
