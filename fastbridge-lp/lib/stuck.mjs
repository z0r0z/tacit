// A price and a limit for stuck TAC: TAC on Bitcoin that the regular bridge cannot carry home (docs/STUCK-TAC-BOUNTY.md). Off unless the config has `stuck`; the
// daemon then takes any TAC and says so (`anyTac: true`), as it always did.
//
// The kinds, read from the bridge's own trace of each note a lock spends, and of the lock itself:
//   clean   the bridge tracks it or its proof can follow it, with room for the transfer the provider's take adds
//   long    more transfers behind it than the proof can fold
//   exit    a history the proof does not follow: an exit from Bitcoin's shielded pool, a pool or farm trade
// Both stuck kinds leave by the same door (sold on Bitcoin, or sold by the reverse side), so they have one price, `feeBps`, on top of the ordinary fee.
//
// What it promises:
//   - the stuck TAC held, on its way and promised never passes `maxTac`. The room is checked before a price is quoted and before a payout is held, so a page is
//     turned away while nothing is locked yet
//   - a lock for a quote whose payout is held here is not refused for want of room: the hold sets the room aside
//   - it sells nothing itself. With the reverse side on (lib/reverse.mjs), which sells Bitcoin TAC for TAC in the pool, a take of stuck TAC pays the reverse
//     address in place of the main one (takeToReverse). A user going to Bitcoin has no use for a history, so the TAC is sold at face value less the reverse fee,
//     and the provider can lend it again. It is the take the provider makes anyway: no other transaction, coin or key. With the reverse side off, TAC counts
//     until its note is spent from the main address
//
//   const stuck = makeStuck({ cfg, vet, store, swaps, btc, log, alert })
//   config.policy.screen = stuck.screen; const service = makeLpService(...); stuck.bind(service); handle = stuck.wrap(service.handle)

import { makeSerial } from './serial.mjs';

const UNITS = 10n ** 8n;
// The proof folds a note with up to 255 transfers behind it (MAX_HOPS_SOURCE, dapp/burndep-ux.js). The take adds one to the lock's, the lock one to its notes'.
export const MAX_LOCK_HOPS = 254;
export const MAX_NOTE_HOPS = MAX_LOCK_HOPS - 1;
const ENDED = new Set(['refunded', 'rejected', 'aborted', 'lost']);
const idOf = (n) => `${n.txid}:${n.vout}`;
const keyOf = (n) => `${n.txid}-${n.vout}`;
const tac = (u) => { const f = String(u % UNITS).padStart(8, '0').replace(/0+$/, ''); return `${u / UNITS}${f ? '.' + f : ''}`; };

// `stuck` in the config: { feeBps, maxTac, long }. Null when there is none. A value that is not valid stops the process: a provider never prices on a guess.
export function stuckConfig(C) {
  const s = C.stuck;
  if (s == null || s === false) return null;
  if (typeof s !== 'object' || Array.isArray(s)) throw new Error('stuck must be { feeBps, maxTac }');
  if (!Number.isInteger(s.feeBps) || s.feeBps < 1 || s.feeBps > 5000) throw new Error(`stuck.feeBps must be 1 to 5000 (got "${s.feeBps}")`);
  const t = String(s.maxTac ?? '').trim();
  if (!/^\d{1,12}(\.\d{1,8})?$/.test(t) || Number(t) <= 0) throw new Error(`stuck.maxTac must be a positive amount of TAC (got "${t.slice(0, 20)}")`);
  const long = s.long ?? 'take';
  if (long !== 'take' && long !== 'refuse') throw new Error(`stuck.long must be take or refuse (got "${String(long).slice(0, 20)}")`);
  const [w, f = ''] = t.split('.');
  return { feeBps: s.feeBps, max: BigInt(w) * UNITS + BigInt(f.padEnd(8, '0')), long };
}

// The kind of TAC the provider would hold after a lock: { kind, seen }, or null when a history could not be read. `seen`: the page could tell from the notes
// themselves. A merge can make a long history out of notes that were each fine, which only the lock's own trace shows.
//   vet(notes) -> Map "txid:vout" -> { state: 'tracked' | 'traced' | 'long' | 'unprovable' | 'unread', hops? }   (dapp/burndep-ux.js lineage)
export async function kindOf({ inputs, lock, vet }) {
  const of = async (ns) => { const m = await vet(ns); return ns.map((n) => m.get(idOf(n)) || { state: 'unread' }); };
  const vs = await of(inputs);
  if (vs.some((v) => v.state === 'unprovable')) return { kind: 'exit', seen: true };
  if (!vs.length || vs.some((v) => v.state === 'unread')) return null;
  if (vs.some((v) => v.state === 'long' || (v.state === 'traced' && v.hops > MAX_NOTE_HOPS))) return { kind: 'long', seen: true };
  if (vs.every((v) => v.state === 'tracked')) return { kind: 'clean', seen: true };
  const [l] = await of([lock]);
  if (l.state === 'unread') return null;
  if (l.state === 'unprovable') return { kind: 'exit', seen: false };
  if (l.state === 'long' || (l.state === 'traced' && l.hops > MAX_LOCK_HOPS)) return { kind: 'long', seen: false };
  return { kind: 'clean', seen: true };
}

// `builder` (dapp/adaptor-btc-tx.js) with the takes `isStuck` names paid to the reverse address, for the reverse key to open. Only output 0, the TAC, goes there: the
// zero-amount output beside it and the sats stay with the main key.
export function takeToReverse({ builder, make, kit, reverseKey, script, isStuck }) {
  const at = (derive) => (priv, anchor, i) => derive(i === 0 ? reverseKey : priv, anchor, i);
  const shelf = make({ kit: { ...kit, deriveChangeBlinding: at(kit.deriveChangeBlinding), deriveAmountKeystreamSelf: at(kit.deriveAmountKeystreamSelf) }, claimTo: script });
  return (a) => (isStuck(a.lockOut) ? shelf : builder).claimTransfer(a);
}

// What is at the reverse address: the notes there, and what open sends have locked out of them, which comes back if a user does not finish.
export async function shelfOf({ inventory, swaps }) {
  const notes = await inventory.notes(), ids = new Set(notes.map(idOf));
  let total = notes.reduce((s, n) => s + BigInt(n.amount), 0n);
  for (const r of await swaps.list()) if (!['done', 'refunded', 'counter-took'].includes(r.phase) && (r.noteInputs || []).some((i) => !ids.has(idOf(i)))) total += BigInt(r.amount);
  return { ids, total };
}

//   store   one record per stuck lock taken (makeFileStore), so a restart forgets none
//   swaps   the service's swap records: what became of each lock
//   btc     outspend(txid, vout): whether a note taken has left the provider's address
//   shelved the takes go to the reverse address, and all the TAC there counts (stuck.shelf(read) gives how to read it: shelfOf)
export function makeStuck({ cfg, vet, store, swaps, btc, now = () => Math.floor(Date.now() / 1000), log = () => {}, alert = () => {}, lookSecs = 600, orphanSecs = 900, alertSecs = 3600, shelved = false, shelfSecs = 60 }) {
  const turn = makeSerial(), looked = new Map(), known = new Set();
  let readShelf = null, shelfAt = -Infinity, shelf = null;
  let service = null, fullSaid = -Infinity;
  const isPriced = (id) => /^02/.test(String(id)) && String(id).length > 32;       // a quote sealed with the price (dapp/fastbridge-provider.js)

  const takesOf = (rec) => [...new Set([...(rec.takes || []), rec.take && rec.take.txid].filter(Boolean))];
  // the last good read stands in for one that fails; with none, nobody knows the room, and what asks for it is told to ask again
  async function shelfNow() {
    if (!shelved) return { ids: new Set(), total: 0n };
    if (now() - shelfAt >= shelfSecs && readShelf) { try { shelf = await readShelf(); shelfAt = now(); } catch { /* the last one stands */ } }
    if (!shelf) throw Object.assign(new Error('the TAC at the reverse address could not be read just now'), { status: 503, retry: true });
    return shelf;
  }

  // whether the note a finished swap took is still here. One that cannot be read counts as here
  async function here(rec) {
    const ids = takesOf(rec);
    if (!ids.length) return false;
    const at = looked.get(rec.id);
    if (at != null && now() - at < lookSecs) return true;
    looked.set(rec.id, now());
    for (const id of ids) { try { if (await btc.outspend(id, 0)) return false; } catch { /* a take that was replaced, or an explorer that is down */ } }
    return true;
  }

  // the stuck TAC held and on its way, by kind; what has left is dropped from the store
  async function holds({ except = null } = {}) {
    const at = await shelfNow(), out = { long: 0n, exit: 0n, shelf: at.total, total: at.total, quotes: new Set() }, mine = await store.list();
    if (!mine.length) return out;
    const recs = new Map((await swaps.list()).map((r) => [`${r.lockTxid}-${r.lockVout}`, r]));
    for (const e of mine) {
      const rec = recs.get(e.id);
      const gone = rec ? ENDED.has(rec.phase) || (rec.phase === 'done' && (takesOf(rec).some((t) => at.ids.has(`${t}:0`)) || !(await here(rec)))) : now() - e.at > orphanSecs;
      if (gone) { await store.del(e.id); if (rec) looked.delete(rec.id); continue; }
      if (e.id === except) continue;
      if (e.quoteId) out.quotes.add(e.quoteId);
      out[e.kind] += BigInt(e.value); out.total += BigInt(e.value);
    }
    return out;
  }
  // the stuck TAC that payouts held for priced quotes will bring. `taken`: quotes whose lock is in the store already, which their hold outlives by a moment
  async function promised({ except = null, taken = new Set() } = {}) {
    let sum = 0n;
    for (const [id, r] of (service && service.reservations) || []) {
      if (id === except || taken.has(id) || !isPriced(id) || r.until <= now()) continue;
      const q = await service.quoter.get(id);
      if (q) sum += BigInt(q.btcValue);
    }
    return sum;
  }
  async function room({ lock = null, quoteId = null } = {}) {
    const h = await holds({ except: lock });
    const left = cfg.max - h.total - (await promised({ except: quoteId, taken: h.quotes }));
    return left > 0n ? left : 0n;
  }
  const roomNow = async (o) => { try { return await room(o); } catch (e) { if (e.retry) return null; throw e; } };
  const UNREAD = 'the provider could not read what it holds just now';
  const FULL = 'the provider holds as much TAC with a history the bridge does not follow as it may just now';
  function sayFull() {
    if (now() - fullSaid < alertSecs) return;
    fullSaid = now();
    alert({ level: 'warn', msg: 'the provider has no room for more stuck TAC: sell some, or raise stuck.maxTac', maxTac: tac(cfg.max) });
  }

  // The provider machine's `policy.screen` (dapp/fastbridge-el.js): { why, retry } to refuse a lock, null to go on. The lock is on Bitcoin by now and one refused
  // waits out its timelock, so for its price a lock is refused only when the page could have known, and otherwise only when there is no room.
  async function screen(inputs, { lineage = false, tx, vout, value, quoteId = null }) {
    const lock = { txid: tx.txid, vout }, id = keyOf(lock);
    const k = await kindOf({ inputs, lock, vet });
    if (!k) return { why: 'the history of a note could not be read just now', retry: true };
    if (k.kind === 'clean') return null;
    if (!lineage && k.seen && (k.kind === 'exit' || cfg.long === 'refuse')) return { why: 'a note this lock spends has a history the bridge\'s proof does not follow, which this provider takes only at its price for it' };
    return turn(async () => {
      const left = await roomNow({ lock: id, quoteId });
      if (left === null) return { why: UNREAD, retry: true };
      if (BigInt(value) > left) { sayFull(); return { why: FULL }; }
      known.add(id);
      await store.put({ id, kind: k.kind, value: String(value), priced: lineage, quoteId, at: now() });
      const h = await holds();
      log({ level: 'info', msg: 'stuck TAC taken', kind: k.kind, tac: tac(BigInt(value)), priced: lineage, held: tac(h.total), maxTac: tac(cfg.max) });
      return null;
    });
  }

  // In front of the service's handler: the price is offered only while there is room for it, a payout is held at that price only when there is, and a plain quote
  // says that a long history has a price here (`longPriced`, a member an older page does not read).
  const wrap = (handle) => async (req) => {
    const { method, path, body } = req || {};
    if (method === 'GET' && path === '/info') {
      const r = await handle(req);
      if (!r || r.status !== 200 || !r.body || r.body.lineageBps == null || ((await roomNow()) ?? 0n) >= BigInt(r.body.minAmount)) return r;
      const { lineageBps, ...rest } = r.body;
      return { ...r, body: rest };
    }
    if (method === 'POST' && path === '/quote' && body) {
      if (body.lineage === true) {
        const left = await roomNow();
        if (left === null) return { status: 503, body: { error: UNREAD } };
        if (/^\d{1,30}$/.test(String(body.amount)) && BigInt(body.amount) > left) { sayFull(); return { status: 400, body: { error: FULL } }; }
        return handle(req);
      }
      const r = await handle(req);
      return r && r.status === 200 && r.body && r.body.id ? { ...r, body: { ...r.body, longPriced: true } } : r;
    }
    if (method === 'POST' && (path === '/reserve' || path === '/extend') && body && isPriced(body.quoteId)) {
      const live = () => { const h = service.reservations.get(body.quoteId); return !!h && h.until > now(); };
      if (live()) return handle(req);
      return turn(async () => {
        const q = await service.quoter.get(body.quoteId), left = await roomNow({ quoteId: body.quoteId });
        if (left === null) return { status: 200, body: { ok: false, retry: true, why: UNREAD } };
        if (q && !live() && BigInt(q.btcValue) > left) { sayFull(); return { status: 200, body: { ok: false, retry: false, why: FULL } }; }
        return handle(req);
      });
    }
    return handle(req);
  };

  // the locks taken as stuck, by outpoint: what the take's address follows. Read from the store at start, so a take built again after a restart is the same take
  const load = async () => { for (const e of await store.list()) known.add(e.id); };
  return { screen, wrap, holds, promised, room, load, isStuck: (lock) => known.has(keyOf(lock)), shelf: (read) => { readShelf = read; }, bind: (s) => { service = s; } };
}
