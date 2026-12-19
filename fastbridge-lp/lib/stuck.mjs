// Puts Bitcoin TAC the regular bridge cannot carry back to work: sells it on the order book at or above a floor, pools what the sales bring, buys TAC
// the bridge's own check says it can carry, and brings that home to the pool. When that is dearer than the pool's own market, or there is none, the sats go
// home as ETH instead (lib/stuck-eth.mjs). No chain, key or network in here: everything outside goes through `io`.
//
// What holds, whatever the book, the chain or a crash does:
//   - no price is ever signed under `floor`. A signed price does not lapse (SIGHASH_SINGLE|ANYONECANPAY, locktime 0), so a note's price only goes down and
//     the lowest one signed is kept, written before the signature leaves
//   - buys are paid from confirmed sales only, each charged with its fee reserve before it is sent
//   - both ways home are held to one `ceiling`, every fee counted, and only one is under way at a time
//   - nothing is bought until the trace has said the bridge can carry it, with room for the transfer the purchase adds
//   - sats held and sats on offer together stay under `maxHeldSats`: with nothing clean to buy, selling stops
//   - every send is written down first, and what became of it is read from the chain, so a restart at any point carries on by itself
//
// io: notes(bought) confirmed, unspent, opened [{ txid, vout, amount }], those of the transactions named among them      busy(key) is the note in use by a swap
//     own({ txid, vout }) -> of a note held: { cls: 'clean' | 'pool' | 'untracked' | 'other', hops } or null while it cannot say. Told without naming the note to the bridge
//     trace({ txid, vout }) -> of a lot for sale: { cls: 'clean' | 'long' | 'pool' | 'other', hops } or null while it cannot say
//     asks() [{ id, txid, vout, amount, sats, expiry, mine }]          list({ note, sats, expiry })      unlist({ txid, vout })
//     spend(txid, vout) -> null | { txid, confirmed, vin: [{ txid, vout }], vout: [{ script, sats }] }   (throws when it cannot be read)
//     swap (optional): quote(sats) -> { sats, cost, tac } | null      start(quote) -> id      find(since) -> id | null, of a start cut short
//         step(entry, keep) -> { state: 'working' | 'held' | 'home' | 'back' | 'unsent' | 'lost', tac, lock, why }
//     take(ask), which marks an error `unsent` when nothing was signed or sent      home(note) -> { done, held, stage }: starts the note's bridge, or carries on the one it has

const TAC = 10n ** 8n, DAY = 86400, DUST = 546;
export const DEFAULTS = Object.freeze({
  mode: 'off', floor: null, ceiling: null,          // sats for one TAC: the least it sells at, the most it buys at
  start: null,                                      // the first price when no other ask shows a market (the ceiling unless set)
  stepBps: 300, stepSecs: 21600, expirySecs: 604800, minNoteTac: 1, minRefTac: 50,
  maxListedTac: 2000, maxOfferedPerDayTac: 2000, maxHeldSats: 2_000_000, maxBuySats: 1_500_000, maxBuyPerDaySats: 3_000_000,
  feeReserveSats: 10_000, maxHops: 250, tracesPerLook: 2, viaEth: true, minEthSats: 100_000, saveSecs: 259200, saveBps: 1000, buyWaitSecs: 7200, everySecs: 600,
  sellUntracked: false,                             // sell a held note the bridge's list does not have, when it is not known to be stuck
});
export function stuckConfig(raw = {}, env = {}) {
  const c = { ...DEFAULTS, ...raw };
  for (const k of Object.keys(raw)) if (!(k in DEFAULTS)) throw new Error(`stuck.${k} is not a setting`);
  if (env.FB_LP_STUCK) c.mode = String(env.FB_LP_STUCK).trim().toLowerCase();
  if (!['off', 'dry', 'on'].includes(c.mode)) throw new Error(`stuck.mode must be off, dry or on (got "${c.mode}")`);
  if (c.mode === 'off') return c;
  const int = (k, lo, hi) => { if (!Number.isInteger(c[k]) || c[k] < lo || c[k] > hi) throw new Error(`stuck.${k} must be a whole number from ${lo} to ${hi} (got "${c[k]}")`); };
  int('floor', 1, 1e8); int('ceiling', 1, 1e8);
  c.start ??= Math.max(c.floor, c.ceiling);
  int('start', c.floor, 1e8); int('stepBps', 1, 5000); int('stepSecs', 600, 30 * DAY); int('expirySecs', 3600, 30 * DAY);
  for (const k of ['minNoteTac', 'minRefTac', 'maxListedTac', 'maxOfferedPerDayTac']) int(k, 1, 1e8);
  int('maxHeldSats', DUST, 1e10); int('maxBuySats', DUST, 1e10); int('maxBuyPerDaySats', DUST, 1e10); int('feeReserveSats', 1000, 1e6);
  for (const k of ['viaEth', 'sellUntracked']) if (typeof c[k] !== 'boolean') throw new Error(`stuck.${k} must be true or false`);
  int('minEthSats', 20_000, 1e10); int('saveSecs', 0, 30 * DAY); int('saveBps', 0, 9000); int('maxHops', 1, 254); int('tracesPerLook', 1, 5); int('buyWaitSecs', 3600, 7 * DAY); int('everySecs', 60, DAY);
  return c;
}
// the least TAC, in basis points, that a note sold at the floor buys back at the ceiling, before fees
export const worstBps = (c) => Math.min(10000, Math.floor((c.floor * 10000) / c.ceiling));

export const keyOf = (n) => `${String(n.txid).toLowerCase()}:${Number(n.vout)}`;
const ceilDiv = (a, b) => (a + b - 1n) / b;
export const saleSats = (amount, unit) => Math.max(DUST, Number(ceilDiv(BigInt(amount) * BigInt(unit), TAC)));
export const unitUp = (a) => Number(ceilDiv(BigInt(a.sats) * TAC, BigInt(a.amount)));
const unitDown = (a) => Number((BigInt(a.sats) * TAC) / BigInt(a.amount));
const isStuck = (c, cfg) => c.cls === 'pool' || c.cls === 'long' || (c.cls === 'untracked' && cfg.sellUntracked);

export const newState = () => ({ v: 1, notes: {}, cls: {}, wait: {}, buy: null, eth: null, ethAt: 0, saving: null, paid: [], late: [], home: {}, proceeds: 0, spent: 0, day: null, offered: '0', bought: 0,
  totals: { soldTac: '0', soldSats: 0, boughtTac: '0', homeTac: '0' } });
const add = (o, k, v) => { o[k] = String(BigInt(o[k]) + BigInt(v)); };
export const heldSats = (st) => st.proceeds - st.spent;
export const offerSats = (st) => Object.values(st.notes).reduce((s, e) => s + saleSats(e.amount, e.low), 0);
export const listedTac = (st) => Object.values(st.notes).reduce((s, e) => s + BigInt(e.amount), 0n);

// The lowest ask of another seller that is big enough to be a market, for one TAC
export function market(asks, cfg, now) {
  const u = asks.filter((a) => !a.mine && a.expiry > now && BigInt(a.amount) >= BigInt(cfg.minRefTac) * TAC).map(unitDown);
  return u.length ? Math.min(...u) : null;
}
// A note's next price: its first, one step lower, or null to leave it
export function nextPrice({ entry, ref, cfg, now }) {
  if (!entry) return Math.max(cfg.floor, ref ?? cfg.start);
  if (ref == null || ref >= entry.low || entry.low <= cfg.floor || now - entry.at < cfg.stepSecs) return null;
  const p = Math.max(cfg.floor, ref, Math.ceil((entry.low * (10000 - cfg.stepBps)) / 10000));
  return p < entry.low ? p : null;
}
// What to offer now, the biggest notes first
export function planOffers({ st, notes, asks, cfg, now }) {
  const ref = market(asks, cfg, now), live = new Set(asks.filter((a) => a.mine && a.expiry > now).map(keyOf)), out = [];
  let day = BigInt(st.offered), listed = listedTac(st), sats = heldSats(st) + offerSats(st) + (st.buy ? st.buy.sats : 0) + (st.eth ? st.eth.sats : 0);      // (a purchase under way may yet come back)
  for (const n of [...notes].sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0))) {
    const k = keyOf(n), entry = st.notes[k], amount = BigInt(n.amount);
    if (!entry && (live.has(k) || amount < BigInt(cfg.minNoteTac) * TAC)) continue;       // (listed by this key, but not by this loop: left alone)
    const p = nextPrice({ entry, ref, cfg, now });
    if (p == null) { if (!live.has(k) && entry.low >= cfg.floor) out.push({ note: n, unit: entry.low, again: true }); continue; }
    if (day + amount > BigInt(cfg.maxOfferedPerDayTac) * TAC) continue;
    if (!entry) {
      if (listed + amount > BigInt(cfg.maxListedTac) * TAC || sats + saleSats(amount, p) > cfg.maxHeldSats) continue;
      listed += amount; sats += saleSats(amount, p);
    }
    day += amount; out.push({ note: n, unit: p, again: false, relist: live.has(k) });
  }
  return out;
}
// The asks it could pay for now, the cheapest for one TAC first
export const mostNow = (st, cfg) => (st.buy || st.eth ? 0 : Math.max(0, Math.min(cfg.maxBuySats, cfg.maxBuyPerDaySats - st.bought, heldSats(st) - cfg.feeReserveSats)));
export function planBuys({ st, asks, cfg, now, under = Infinity, most = mostNow(st, cfg) }) {
  if (!most) return [];
  return asks.filter((a) => !a.mine && a.expiry > now + 900 && BigInt(a.amount) > 0n && a.sats >= DUST && a.sats <= most && unitUp(a) <= Math.min(cfg.ceiling, under) && !st.late.some((b) => keyOf(b) === keyOf(a) && b.tries >= 2))
    .sort((a, b) => unitUp(a) - unitUp(b) || b.sats - a.sats);
}
// The asks it could pay for in one purchase if it had the cash, at least `saveBps` cheaper than the way through ETH: worth waiting for more sales
export const planSaving = ({ st, asks, cfg, now, under }) => planBuys({ st, asks, cfg, now, under: (under * (10000 - cfg.saveBps)) / 10000,
  most: st.buy || st.eth ? 0 : Math.max(0, Math.min(cfg.maxBuySats, cfg.maxBuyPerDaySats, cfg.maxHeldSats - cfg.feeReserveSats)) });
const inputOf = (tx, k) => tx.vin.findIndex((i) => keyOf(i) === k);
// A listing's spend pays its seller at the output of the note's own index: what came in, or null when it was spent some other way
export function saleOf(entry, tx, script) {
  const i = inputOf(tx, keyOf(entry)), o = i >= 1 ? tx.vout[i] : null;
  return o && o.script === script && o.sats >= saleSats(entry.amount, entry.low) ? o.sats : null;
}
export const isMyBuy = (ask, tx, script) => inputOf(tx, keyOf(ask)) === 1 && tx.vout[0]?.script === script;

export function makeStuckLoop({ cfg, io, script, load, save, now = () => Math.floor(Date.now() / 1000), log = () => {}, alert = () => {} }) {
  let view = { mode: cfg.mode, loading: true };
  const said = new Map();
  const fail = (what, e) => { const t = now(), m = { level: 'warn', msg: `stuck TAC: ${what}`, error: String(e?.message || e).slice(0, 200) }; if (t - (said.get(what) ?? -DAY) >= 3600) { said.set(what, t); alert(m); } else log(m); };
  const attempt = async (what, fn) => { try { return await fn(); } catch (e) { if (e?.crash) throw e; fail(what, e); return undefined; } };

  async function settle(st, t) {
    for (const [k, e] of Object.entries(st.notes)) {
      const tx = await attempt('a listed note could not be read', () => io.spend(e.txid, e.vout));
      if (!tx?.confirmed) continue;
      const sats = saleOf(e, tx, script);
      delete st.notes[k]; delete st.cls[k];
      if (sats == null) alert({ level: 'alert', msg: 'stuck TAC: a listed note was spent, and not by its listing', note: k, tx: tx.txid });
      else { st.proceeds += sats; st.paid = [...st.paid, tx.txid].slice(-60); add(st.totals, 'soldTac', e.amount); st.totals.soldSats += sats; alert({ level: 'info', msg: 'stuck TAC: sold', note: k, sats, tx: tx.txid }); }
      await save(st);
    }
    for (const b of [...(st.buy ? [st.buy] : []), ...st.late]) {
      const open = b === st.buy, tx = await attempt('a purchase could not be read', () => io.spend(b.txid, b.vout));
      if (tx === undefined || (tx && !tx.confirmed)) continue;
      const mine = tx && isMyBuy(b, tx, script);
      if (!tx && (!open || t - b.at < cfg.buyWaitSecs)) continue;
      // not taken in time, or by someone else: the price is free again, the fee reserve stays spent. One not seen yet is still watched, and charged if it lands
      if (open) st.buy = null;
      if (open && !mine) { st.spent -= b.sats; if (!tx) st.late.push(b); alert({ level: 'warn', msg: `stuck TAC: a purchase ${tx ? 'went to another buyer' : 'did not go through'}`, ask: b.id }); }
      if (!open) { st.late = st.late.filter((x) => x !== b); if (mine) st.spent += b.sats; }
      if (mine) { st.paid = [...st.paid, tx.txid].slice(-60); st.home[`${tx.txid}:0`] = { amount: b.amount, at: t }; add(st.totals, 'boughtTac', b.amount); alert({ level: 'info', msg: 'stuck TAC: bought TAC the bridge can carry', sats: b.sats, tx: tx.txid }); }
      await save(st);
    }
  }
  async function bringHome(st, notes) {
    for (const [k, h] of Object.entries(st.home)) {
      const [txid, vout] = k.split(':'), n = notes.find((x) => keyOf(x) === k) || { txid, vout: Number(vout), amount: BigInt(h.amount), gone: true };
      const r = await attempt('a bought note could not be moved home', () => io.home(n));
      if (r?.done) { delete st.home[k]; add(st.totals, 'homeTac', h.amount); await save(st); alert({ level: 'info', msg: 'stuck TAC: home, and lent again', tac: String(h.amount) }); }
      else if (r?.held) fail(`the bridge of ${k} is held`, r.stage);
    }
  }

  // The way home through ETH: carried on until the TAC is in the pool, or the sats are back
  async function cross(st, t) {
    const e = st.eth, keep = () => save(st), end = async (o, m) => { st.eth = null; if (o.lock) st.paid = [...st.paid, o.lock].slice(-60); await keep(); alert({ level: 'info', ...m }); };
    const free = (reserve) => { st.spent -= e.sats + (reserve ? cfg.feeReserveSats : 0); };
    if (!e.id) {
      // a start that was cut short: the swap's own record says whether it was made
      const id = await attempt('a swap for ETH could not be looked for', () => io.swap.find(e.at));
      if (id === undefined) return;
      if (!id) { free(true); st.bought -= Math.min(st.bought, e.sats); st.ethAt = t + cfg.buyWaitSecs; return end({}, { level: 'warn', msg: 'stuck TAC: a swap for ETH was not begun' }); }
      e.id = id; await keep();
    }
    const r = await attempt('a swap for ETH could not be carried on; tried again next look', () => io.swap.step(e, keep));
    if (!r || r.state === 'working') return;
    if (r.state === 'held') return fail('a swap for ETH is waiting', r.why);
    if (r.state === 'home') { add(st.totals, 'boughtTac', r.tac); add(st.totals, 'homeTac', r.tac); return end(r, { msg: 'stuck TAC: home by way of ETH, and lent again', sats: e.cost, tac: String(r.tac) }); }
    if (r.state === 'lost') return end(r, { level: 'alert', msg: 'stuck TAC: the ETH of a swap was spent by something else', id: e.id });
    free(r.state === 'unsent'); st.ethAt = t + cfg.buyWaitSecs;
    return end(r, { level: 'warn', msg: `stuck TAC: a swap for ETH ${r.state === 'unsent' ? 'was never sent' : 'was not taken, and the sats came back'}`, id: e.id });
  }

  async function step() {
    if (cfg.mode === 'off') return { did: [] };
    const t = now(), st = { ...newState(), ...((await load()) || {}) }, did = [], send = cfg.mode === 'on';
    const d = Math.floor(t / DAY);
    if (st.day !== d) { st.day = d; st.offered = '0'; st.bought = 0; }
    await settle(st, t);
    const notes = await io.notes(Object.keys(st.home).map((k) => k.split(':')[0])), asks = await io.asks();
    if (send) await bringHome(st, notes);
    if (send && st.eth && io.swap) await cross(st, t);

    // what each note is: asked once, a few a look, kept when it is an answer
    let left = cfg.tracesPerLook, bought = false;
    // what the same sats are worth by way of ETH: a lot on the book has to beat it
    const most = send ? mostNow(st, cfg) : cfg.minEthSats;
    const q = io.swap && cfg.viaEth && t >= st.ethAt && most >= cfg.minEthSats ? await attempt('the price by way of ETH could not be read', () => io.swap.quote(most)) : null;
    const under = q ? unitUp({ sats: q.cost, amount: q.tac }) : Infinity;
    const trace = async (n) => { if (left-- <= 0) return null; return attempt('the bridge\'s trace could not be read', () => io.trace(n)); };
    const own = async (n) => { if (left-- <= 0) return null; return attempt('what a held note is could not be read', () => io.own(n)); };
    const stuck = [];
    // a purchase the cash is there for goes first, so a pile of unread notes does not keep it from the trace
    for (const a of planBuys({ st, asks, cfg, now: t, under })) {
      if (left <= 0) break;
      const k = keyOf(a);
      if (st.wait[k] > t) continue;
      const c = st.cls[k] || (await trace(a));
      if (!c) { st.wait[k] = t + 3600; continue; }
      st.cls[k] = c;
      if (c.cls !== 'clean' || !(c.hops + 1 <= cfg.maxHops)) continue;
      // the book keeps a sale whose note is already spent: it must not stand in front of the next one
      const by = await attempt('an ask could not be read', () => io.spend(a.txid, a.vout));
      if (by !== null) { if (by) st.cls[k] = { cls: 'gone' }; continue; }
      const say = () => did.push({ buy: a.id, sats: a.sats });
      bought = true;
      if (send) {
        const tries = (st.late.find((b) => keyOf(b) === k)?.tries || 0) + 1;
        st.late = st.late.filter((b) => keyOf(b) !== k);        // (tried once more: the chain lets one attempt spend it, and it is counted once)
        st.buy = { id: a.id, txid: a.txid, vout: a.vout, amount: String(a.amount), sats: a.sats, at: t, tries };
        st.spent += a.sats + cfg.feeReserveSats; st.bought += a.sats;
        await save(st);
        try { await io.take(a); say(); }
        catch (e) {
          if (e?.crash) throw e;
          if (e?.unsent) { st.buy = null; st.spent -= a.sats + cfg.feeReserveSats; st.bought -= a.sats; st.wait[k] = t + cfg.buyWaitSecs; await save(st); fail('a purchase was not begun', e); }
          else fail('a purchase did not finish; the chain will say what became of it', e);
        }
      } else say();
      break;
    }
    // a cheaper lot it has not the cash for yet, traced like any other: saved for, `saveSecs` at most
    let saving = false;
    if (q && !bought && under <= cfg.ceiling) for (const a of planSaving({ st, asks, cfg, now: t, under })) {
      const k = keyOf(a);
      if (st.wait[k] > t) continue;
      if (!st.cls[k] && left <= 0) break;
      const c = st.cls[k] || (await trace(a));
      if (!c) { st.wait[k] = t + 3600; continue; }
      st.cls[k] = c;
      if (c.cls !== 'clean' || !(c.hops + 1 <= cfg.maxHops) || (await attempt('an ask could not be read', () => io.spend(a.txid, a.vout))) !== null) continue;
      saving = true; break;
    }
    if (bought || !saving) st.saving = null; else st.saving ??= t;
    const wait = saving && t - st.saving < cfg.saveSecs;
    // no lot worth it, and every one that could be was looked at: the sats go home as ETH
    if (q && !bought && !wait && left > 0 && under <= cfg.ceiling) {
      if (send) {
        st.eth = { at: t, id: null, sats: q.sats, cost: q.cost }; st.spent += q.sats + cfg.feeReserveSats; st.bought += q.sats; st.saving = null;
        await save(st);
        await attempt('a swap for ETH was not answered; its record will say what became of it', async () => { st.eth.id = await io.swap.start(q); });
        await save(st);
      }
      did.push({ viaEth: q.sats, unit: under });
    }
    for (const n of notes) {
      const k = keyOf(n);
      if (st.home[k] || io.busy(k)) continue;
      const c = st.cls[k] || (await own(n));
      if (c && !st.cls[k] && c.cls === 'untracked' && !cfg.sellUntracked) alert({ level: 'warn', msg: 'stuck TAC: a held note is not in the bridge\'s list and may be stuck; it is kept, not sold (stuck.sellUntracked)', note: k });
      if (c) st.cls[k] = c;
      if (c && isStuck(c, cfg)) stuck.push(n);
    }
    const keep = new Set([...notes, ...asks].map(keyOf));
    for (const m of [st.cls, st.wait]) for (const k of Object.keys(m)) if (!keep.has(k)) delete m[k];

    for (const o of planOffers({ st, notes: stuck, asks, cfg, now: t })) {
      if (o.unit < cfg.floor) throw new Error('stuck TAC: a price under the floor was planned');
      const k = keyOf(o.note), sats = saleSats(o.note.amount, o.unit);
      did.push({ offer: k, unit: o.unit, sats });
      if (!send) continue;
      if (!o.again) { st.notes[k] = { txid: o.note.txid, vout: o.note.vout, amount: String(o.note.amount), low: o.unit, at: t }; add(st, 'offered', o.note.amount); }
      await save(st);
      await attempt('a note could not be listed; tried again next look', async () => { if (o.relist) await io.unlist(o.note); await io.list({ note: o.note, sats, expiry: t + cfg.expirySecs }); });
    }
    await save(st);
    if (did.length) log({ level: 'info', msg: `stuck TAC${send ? '' : ' (dry, nothing sent)'}`, did });
    view = { mode: cfg.mode, listed: Object.keys(st.notes).length, listedTac: String(listedTac(st)), heldSats: heldSats(st), buying: !!st.buy, saving: st.saving, viaEth: st.eth ? { sats: st.eth.sats } : null, ethUnit: Number.isFinite(under) ? under : null, goingHome: Object.keys(st.home).length, ...st.totals };
    return { did };
  }
  return { step, info: () => view };
}
