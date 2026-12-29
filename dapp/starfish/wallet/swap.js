// A private swap between two of the pool's coins, from the page's side (the wallet's side is `swapPrivate` in starfish-v2-wallet.js, the relay's server/starfish-swap.mjs).
//
// One press starts it and nothing else is pressed. The coin held exits to a one-time swap address; the relay runs the swap for a bounty the swap itself pays;
// the bought coin lands at a one-time deposit address of this wallet's own keys; and the runner here brings it into the pool from that address, through the
// relay that completes deposit boxes, so no Ethereum account of the person's sends or signs anything. A swap that cannot run (the price went past its floor
// until its time ran out) comes back the same way, as the coin that left. Everything is found again from what the wallet keeps and from Ethereum, so a page
// that was closed picks each swap up where it stands.
//
// The page need not stay open. Where the relay takes them (its quote says `arrive`), the runner prepares deposits of the one-time address ahead, right after
// the swap starts: each is the box's signed `complete` call and its proven spend, for one amount around the quote, and one more for the coin that left. The
// relay sends the one that fits once the swap has run. When the coin arrives the runner leaves it to the relay for a few minutes, and brings it in itself
// when the relay has not.
import { relayFetch, relayQuote, relaySubmit } from '/starfish/wallet/move.js?cb=57114f38';
import { completeEthBox } from '/starfish/wallet/box-complete.js?cb=5a5626cb';

export const SWAP_COINS = Object.freeze([1, 3, 4]);
export const SWAP_SYM = Object.freeze({ 1: 'ETH', 3: 'DAI', 4: 'wstETH' });
export const SWAP_TOKEN = Object.freeze({ 1: '0x' + '00'.repeat(20), 3: '0x6B175474E89094C44Da98b954EedeAC495271d0F', 4: '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0' });
// the relay's tip for completing a deposit box, by the coin in it
export const TIP_PATH = Object.freeze({ 1: '/starfish-move/quote-eth', 3: '/starfish-move/quote-dai', 4: '/starfish-move/quote-wsteth' });
const UNIT = 10n ** 10n;
const said = (message, extra = {}) => Object.assign(new Error(message), { said: true }, extra);
const lc = (a) => String(a || '').toLowerCase();
const json = (i) => JSON.parse(JSON.stringify(i, (_, v) => (typeof v === 'bigint' ? String(v) : v)));

/// The relay's terms for running a swap of coin `from` into coin `to`: { relay, bounty } (the bounty in base units of `from`). Throws when it is not running swaps.
export async function swapQuote(from, to) {
  let r, j;
  try { r = await relayFetch(`/starfish-move/swap-quote-${Number(from)}-${Number(to)}`); j = await r.json(); } catch { throw said('The swap relay is not answering right now. Try again in a minute. Nothing was sent.'); }
  if (!r.ok || !j?.ready || !/^0x[0-9a-f]{40}$/i.test(String(j.relay)) || !/^\d+$/.test(String(j.bounty))) throw said('The swap relay is not taking swaps right now. Try again in a little while. Nothing was sent.');
  return { relay: lc(j.relay), bounty: BigInt(j.bounty), arrive: j.arrive === true };
}
/// The relay's terms for a swap out to another token: what it asks to run it, and the helper it runs it through.
export async function swapQuoteAny(from) {
  let r, j;
  try { r = await relayFetch(`/starfish-move/swap-quote-any-${Number(from)}`); j = await r.json(); } catch { throw said('The swap relay is not answering right now. Try again in a minute. Nothing was sent.'); }
  if (!r.ok || !j?.ready || !/^0x[0-9a-f]{40}$/i.test(String(j.relay)) || !/^\d+$/.test(String(j.bounty))) throw said('The swap relay is not taking swaps to other tokens right now. Try again in a little while. Nothing was sent.');
  return { relay: lc(j.relay), bounty: BigInt(j.bounty), helper: lc(j.helper) };
}
/// Hands a swap's intent to the relay, with its owner's sealed copy (`seal`: { tag, data }, the wallet's `swapSeal`): the relay runs the intent and publishes only the
/// sealed copy, which the owner's keys alone open. The wallet calls it once the exit is proven and before it is sent: a refusal throws, and the wallet then sends nothing.
export async function swapHand(intent, seal = null) {
  let r, j;
  try {
    r = await relayFetch('/starfish-move/swap', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ intent: json(intent), ...(seal ? { seal: { tag: String(seal.tag), data: String(seal.data) } } : {}) }) });
    j = await r.json().catch(() => null);
  } catch { throw said('The swap relay did not answer, so the swap was not started. Nothing was sent: try again in a minute.'); }
  if (!r.ok || !j?.state) throw said(r.status === 402 ? 'Gas moved while this was being prepared, so the swap was not started. Nothing was sent: press Swap again.' : `The swap relay did not take this swap${j?.error ? ` (${j.error})` : ''}. Nothing was sent.`);
  return j;
}
/// Where the relay has a swap: { state, why?, txHash? }; null when it holds none for that address; undefined when it could not be asked.
export async function swapAsk(escrow) {
  try {
    const r = await relayFetch(`/starfish-move/swap/${lc(escrow)}`);
    if (r.status === 404) return null;
    return r.ok ? await r.json() : undefined;
  } catch { return undefined; }
}

/// Hands the relay one deposit prepared ahead for a swap it holds: { escrow, data, payload }. -> where the relay has the swap, or throws with `status`.
export async function swapArrive(escrow, data, payload) {
  const r = await relayFetch('/starfish-move/swap-arrive', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ escrow: lc(escrow), data, payload }) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.state) throw Object.assign(new Error(j?.error || 'The relay did not take it.'), { status: r.status });
  return j;
}

/// The relay's tip for bringing a coin in from a one-time address, in that coin's base units.
export const swapTip = async (asset) => (await relayQuote(TIP_PATH[Number(asset)])).tip;

// One tab at a time brings a box in: two would prove the same completion twice.
const withLock = (name, run) => (globalThis.navigator?.locks ? navigator.locks.request(name, { ifAvailable: true }, (lock) => (lock ? run() : null)) : run());

const OVER = new Set(['refused', 'failed', 'superseded', 'gone', 'notmade', 'returned']);   // how the wallet says a spend or a deposit of its own ended without landing
const WORTH = 2n;   // a coin left at a one-time address is brought in when it is worth this many times what that costs
const READ_WAITING_MS = 45_000, READ_MOVING_MS = 12_000, ASK_MS = 15_000, HAND_MS = 60_000, RETRY_MS = 90_000, SLOW_MS = 10 * 60e3, TIDY_AFTER_MS = 2 * 60e3, TIDY_EVERY_MS = 5 * 60e3;
const FAILED_READ_MS = 5 * 60e3, FAILED_SLOW_MS = 3600e3, FAILED_WATCH_MS = 30 * 86_400e3;
const NEEDS = new Set(['held', 'reclaimable', 'stalled']);   // a deposit of the wallet's that is held up: its own row says what can be done, so it is shown
const RELAY_OVER = new Set(['ran', 'returned']);
// The amounts a swap's deposit is prepared for, as basis points from the quote, the likeliest first; the swap's own floor comes after them. ETH and wstETH move
// against each other far less than either does against DAI. What arrives above the amount used is change, brought in by `tidy`.
const AHEAD_STEADY = [0, -4, 4, -12, -30];
const AHEAD_MOVING = [0, -25, 25, -60, 60, -130];
const AHEAD_SIGN_SECS = 6000n;         // a prepared deposit is good this long past the swap's deadline
const AHEAD_PAUSE_MS = 250;            // between two proofs, so the page stays usable
const AHEAD_RETRY_MS = 30_000, AHEAD_TRIES = 4;
const RELAY_SENDING_MS = 10 * 60e3;   // how long a completion the relay says it is sending is left to it
// A deposit the relay made is followed on the pool itself: held until a block takes it (or it is reclaimed to the box). Gone is believed only on two reads a
// minute apart, and not in its first two minutes: a node a few blocks behind reads a deposit just made as never there.
const LAND_MS = 20_000, SETTLE_MS = 2 * 60e3, GONE_MS = 60_000, HELD_UP_MS = 3 * 3600e3, DEPS_MAX = 48;
const HELD = new Set(['ready', 'arrived', 'returned', 'refundable', 'short']);   // Ethereum holds the swap's coin: it did leave the pool

/// The runner. `env`:
///   wallet()            the open wallet (the adapter of starfish-v2-wallet.js), or null
///   activityRows()      current wallet activity, for exits whose receipt changed or was never saved
///   rowOf(id)           the wallet's own activity row for a spend or deposit id (its `state`), or null
///   depositNear(a, t)   the id of a deposit of asset `a` the wallet made after time `t` that has not landed, or null (a completion this page did not note)
///   feeWei(asset)       what the leader takes of a deposit of that coin, in wei (0 when unread)
///   idle()              false while the person is in the middle of something: nothing is proven then
///   arrive, pause       (optional) how a prepared deposit reaches the relay, and how two proofs are spaced
///   onChange()          the rows changed
/// `tick()` moves every kept swap one step on (one run at a time); `rows()` is what the card shows; `finish(escrow, 'run' | 'refund')` is the last resort, from the
/// connected wallet, when the relay cannot; `scan()` finds swaps and coins of this wallet's that nothing kept here accounts for.
export function makeSwapRunner(env) {
  const now = env.now || (() => Date.now());
  const quote = env.quote || relayQuote, submit = env.submit || relaySubmit, ask = env.ask || swapAsk, hand = env.hand || swapHand, complete = env.complete || completeEthBox, lock = env.lock || withLock;
  const arrive = env.arrive || swapArrive, pause = env.pause || (() => new Promise((ok) => setTimeout(ok, AHEAD_PAUSE_MS)));
  const views = new Map();   // escrow → what was last learned of it (memory only: the record itself is the wallet's)
  let scanning = false;
  let running = false, kept = [], drawn = '';
  const madeAt = (row) => { const t = Number(row.createdAt || 0); return t < 1e11 ? t * 1000 : t; };   // (the wallet keeps it in seconds)
  const viewOf = (row) => { let v = views.get(row.escrow); if (!v) { v = { escrow: row.escrow, phase: 'leaving', readAt: 0, askAt: 0, handAt: 0, why: '', note: '', ask: null, busy: false }; views.set(row.escrow, v); } return v; };
  const mark = async (w, row, patch) => { if (!row.found) await w.swapMark(row.escrow, patch); Object.assign(row.swap, patch); };

  // The relay is asked where the swap stands, and handed it again if it holds none (a restart that lost it, a hand-over that never arrived) or says it is over
  // while Ethereum holds its coin (`funded`). Only an answer about this swap counts as the relay being there for it.
  async function relayLook(w, row, v, funded = false) {
    if (!row.swap.relay || now() - v.askAt < ASK_MS) return v.relay;
    v.askAt = now();
    let r = await ask(row.escrow);
    if ((r === null || (funded && r && RELAY_OVER.has(r.state))) && now() - v.handAt > HAND_MS) {
      v.handAt = now();
      // (with its sealed copy, made again from the keys: a relay that lost the swap publishes that, never the intent)
      try { r = await hand(row.intent, typeof w.swapSeal === 'function' ? await w.swapSeal(row).catch(() => null) : null); } catch { /* refused or unreachable: what it said stands */ }
    }
    if (r !== undefined) v.relay = r;
    if (r && r.state) v.relayAt = now();
    return v.relay;
  }
  // Whether the person's own wallet is offered as the last resort: at once when no relay was named or the relay says it is its owner's to finish; otherwise once
  // Ethereum has shown the coin waiting for ten minutes (`since`) and the relay is not on it: it is not sending it now, and has not just said that the price is
  // what holds it (a run from the wallet would fail the same way).
  function forOwner(row, v, since, how) {
    if (!row.swap.relay || /its owner/.test(v.relay?.why || '')) return true;
    if (now() - since <= SLOW_MS) return false;
    const fresh = now() - (v.relayAt || 0) < SLOW_MS;
    if (fresh && ['sending', 'returning'].includes(v.relay?.state)) return false;
    return !(how === 'run' && fresh && /price is past/.test(v.relay?.why || ''));
  }

  // Brings what a one-time address holds into the pool: proven here, sent by the relay, the address its own refund address.
  async function bring(w, row, v, { asset, box, held, index, back = false, change = false }) {
    if (v.busy || !env.idle() || held <= 0n) return false;
    // tried a moment ago, here or in another tab; one that keeps failing is tried less often (a minute and a half, then twice as long each time, up to 24 minutes)
    if (now() - Number(row.swap.tryAt || 0) < RETRY_MS * 2 ** Math.min(Math.max((v.fails || 0) - 1, 0), 4) && !v.retry) return false;
    let done = false;
    await lock(`tacit-starfish-swap:${lc(box)}`, async () => {
      v.busy = true; v.retry = false; v.note = '';
      await mark(w, row, { tryAt: now() });
      env.onChange();
      try {
        const q = await quote(TIP_PATH[asset]);
        // The relay's tip is held to what the person saw when they made the swap: three times that, or a fifth of the coin, and it waits where it is until gas comes
        // down. (Change is brought in by its own rule, worth twice its cost: see `tidy`. A tip that grew past that since it was asked is left for later.)
        const seen = BigInt((back ? row.swap.tipBack : row.swap.tip) || 0);
        if (change ? q.tip * WORTH > held : q.tip * 5n > held || (seen > 0n && q.tip > 3n * seen)) {
          if (!change) v.note = `Gas is high right now, so your ${SWAP_SYM[asset]} waits at its one-time address until it comes down. Nothing is lost.`;
          return;
        }
        let dep = null;
        // (the relay's terms are in hand, so this never falls to the connected wallet; the answer stands for the person's, who agreed to the swap)
        await complete({ w, index, address: box, held, asset, sym: SWAP_SYM[asset], quote: async () => q, submit, confirm: async () => true, onStage: (stage, info = {}) => { if (stage === 'accepted') dep = info; } });
        if (!change) await mark(w, row, back ? { backId: String(dep?.id ?? ''), backAt: now(), backUnits: String(dep?.lands ?? '') } : { inId: String(dep?.id ?? ''), inAt: now(), inUnits: String(dep?.lands ?? '') });
        done = true; v.fails = 0;
      } catch (e) {
        // (a completion that may still have been sent is read again from Ethereum at the next look)
        // (what failed is kept for whoever looks; the row says only that it is tried again)
        v.err = String(e?.message || e);
        if (!e?.ambiguous) v.fails = (v.fails || 0) + 1;
        v.note = e?.ambiguous ? '' : `Bringing your ${SWAP_SYM[asset]} in did not go through just now. It is tried again by itself in a minute or two, and nothing is lost.`;
      } finally { v.busy = false; v.readAt = 0; }
    });
    return done;
  }

  // After a swap is over: the reserve its deposit did not use comes back to the one-time address when the block lands. It is brought in when it is worth
  // at least twice what bringing it in costs (the relay's tip and the leader's fee), and left where it is otherwise.
  async function tidy(w, row, v) {
    const m = row.swap;
    if (m.tidy || now() - Number(m.endAt || 0) < TIDY_AFTER_MS || now() - (v.tidyAt || 0) < TIDY_EVERY_MS || !env.idle()) return;
    v.tidyAt = now();
    const boxes = await w.swapSlot(m.n);
    let moved = false;
    for (const b of boxes) {
      if (b.held <= 0n) continue;
      const tip = await quote(TIP_PATH[b.asset]).then((q) => q.tip, () => null);
      if (tip == null) return;   // the relay could not be asked: looked at again later
      if (b.held >= WORTH * (tip + BigInt(env.feeWei?.(b.asset) || 0n))) { v.retry = true; moved = (await bring(w, row, v, { asset: b.asset, box: b.box, held: b.held, index: b.index, change: true })) || moved; }
    }
    // looked at for a day after it ended (the change comes with the deposit's block), then left where it is
    if (moved || now() - Number(m.endAt || 0) > 86_400e3) await mark(w, row, { tidy: true });
  }

  // The swap did not start: the spend that takes its coin out did not go, and Ethereum holds nothing of it.
  async function fail(w, row, v) { v.phase = 'failed'; v.note = ''; v.readAt = now(); await mark(w, row, { end: 'failed', endAt: now(), tidy: true }); }

  // ── deposits prepared ahead ──
  // the amounts (value units) to prepare for the coin bought and for the coin that left, with the tip each names; null while the relay's tip is past what
  // the person saw (nothing is prepared for a tip that high)
  async function aheadPlan(row) {
    const m = row.swap, out = { to: [], back: [] };
    for (const [side, asset, seen] of [['to', m.to, BigInt(m.tip || 0)], ['back', m.from, BigInt(m.tipBack || 0)]]) {
      const q = await quote(TIP_PATH[asset]);
      if (seen > 0n && q.tip > 3n * seen) continue;
      // (a fifth over the tip asked now: gas may rise before the swap runs)
      const tip = seen > 0n && q.tip * 6n / 5n > 3n * seen ? 3n * seen : q.tip * 6n / 5n;
      let targets;
      if (side === 'back') targets = [BigInt(row.intent.amount)];
      else {
        const quoted = BigInt(m.quoted || 0), floor = BigInt(m.floor || 0);
        if (quoted <= 0n || floor <= 0n) continue;
        const bps = (m.from === 1 && m.to === 4) || (m.from === 4 && m.to === 1) ? AHEAD_STEADY : AHEAD_MOVING;
        // (the likeliest, then the floor, which fits whatever the swap pays, then the rest)
        const [first, ...rest] = bps.map((b) => quoted * BigInt(10_000 + b) / 10_000n).filter((t) => t > floor);
        targets = first === undefined ? [floor] : [first, floor, ...rest];
      }
      const seenAmounts = new Set();
      for (const t of targets) {
        if (tip * 5n > t || t <= tip) continue;
        const amount = String((t - tip) / UNIT);
        if (amount === '0' || seenAmounts.has(amount)) continue;
        seenAmounts.add(amount);
        out[side].push({ asset, box: side === 'to' ? m.toBox : m.fromBox, amount, tip });
      }
    }
    return out;
  }
  // Prepares them and hands each to the relay, one proof at a time. What the relay holds is kept by the swap's record (the value units each would land),
  // so a page that comes back knows what to show; `done` once every one of them is there.
  async function prepare(w, row, v) {
    const m = row.swap;
    if (!m.arrive || !m.relay || typeof w.prepareBox !== 'function' || v.aheadOff || v.busy || !env.idle()) return;
    // (the relay says it holds fewer than were handed to it: it lost or let go of them, so they are made again)
    const held = v.relay?.holds;
    if (m.ahead?.done && v.relay?.state && (!held || !held.to) && now() - (v.aheadAt || 0) > HAND_MS) await mark(w, row, { ahead: null });
    if (m.ahead?.done || now() - (v.aheadAt || 0) < (v.aheadWait ? AHEAD_RETRY_MS : 0)) return;
    const until = BigInt(row.intent.deadline) + AHEAD_SIGN_SECS;
    if (BigInt(Math.floor(now() / 1000)) >= BigInt(row.intent.deadline)) return;
    // (the relay is asked first that it holds the swap: it is handed over before the exit is sent, and a relay that restarted is handed it again. One it has
    // already run, or returned, takes no more)
    if (!v.relay?.state || RELAY_OVER.has(v.relay.state) || v.relay.in) return;
    await lock(`tacit-starfish-swap-ahead:${row.escrow}`, async () => {
      v.busy = true; v.aheadAt = now(); v.aheadWait = false;
      try {
        const plan = await aheadPlan(row);
        const made = { to: { ...(row.swap.ahead?.to || {}) }, back: { ...(row.swap.ahead?.back || {}) } };
        const todo = [...plan.to, ...plan.back.map((r) => ({ ...r, back: true }))].filter((r) => !made[r.back ? 'back' : 'to'][r.amount]);
        v.aheadOf = plan.to.length + plan.back.length; v.aheadMade = v.aheadOf - todo.length;
        if (!plan.to.length) { v.aheadWait = true; return; }
        env.onChange();
        for (const r of todo) {
          if (w !== env.wallet() || !env.idle()) return;
          const dep = await w.prepareBox(w.swapBase + m.n, r.asset, r.amount, { refund: r.box, tip: r.tip, tipTo: m.relay, validUntil: until });
          // (kept before it leaves this page, however the hand-over ends: it is by these that the pool is asked what became of the coin)
          const at = (k) => String(dep.data).slice(10 + 64 * k, 74 + 64 * k);
          if (String(dep.data).length >= 10 + 64 * 5) await mark(w, row, { deps: [...(row.swap.deps || []), { side: r.back ? 'back' : 'to', shares: String(BigInt(`0x${at(2)}`)), amount: r.amount, body: `0x${at(4)}`, lands: dep.lands }].slice(-DEPS_MAX) });
          const said = await arrive(row.escrow, dep.data, dep.payload);
          v.relay = said; v.relayAt = now();
          made[r.back ? 'back' : 'to'][r.amount] = dep.lands;
          v.aheadMade++; v.aheadFails = 0;
          await mark(w, row, { ahead: { ...made, ...(v.aheadMade >= v.aheadOf ? { done: 1 } : {}) } });
          env.onChange();
          await pause();
        }
      } catch (e) {
        v.err = String(e?.message || e);
        v.aheadFails = (v.aheadFails || 0) + 1; v.aheadWait = true;
        // (the page brings the coin in itself when nothing was prepared: it says so by asking to be kept open)
        if (v.aheadFails >= AHEAD_TRIES || e?.status === 503) v.aheadOff = true;
        if (e?.status === 404) v.askAt = 0;
      } finally { v.busy = false; }
    });
  }
  // the relay's report on bringing this swap's coin in, asked no more often than it is asked about the swap (never handing the swap over)
  async function relayIn(row, v) {
    if (!row.swap.relay) return null;
    if (now() - v.askAt >= ASK_MS) {
      v.askAt = now();
      const r = await ask(row.escrow);
      if (r !== undefined) v.relay = r;
    }
    return v.relay?.in || null;
  }
  // The relay's deposit is mined: the row follows it until a block takes it. -> false for a report that does not name the deposit.
  async function adopt(w, row, v, told, back) {
    if (!/^\d+$/.test(String(told.shares || '')) || !/^0x[0-9a-f]{64}$/i.test(String(told.body || '')) || !/^\d+$/.test(String(told.amount || ''))) return false;
    const lands = String(row.swap.ahead?.[back ? 'back' : 'to']?.[told.amount] || ''), id = String(told.txHash || 'relay'), at = Math.min(Number(told.at) || now(), now());
    await mark(w, row, { ...(back ? { backId: id, backAt: at, backUnits: lands } : { inId: id, inAt: at, inUnits: lands }), byRelay: 1, dep: { side: back ? 'back' : 'to', shares: String(told.shares), amount: String(told.amount), body: told.body, lands } });
    v.note = ''; v.depAt = 0; v.goneAt = 0;
    v.phase = back ? 'back-landing' : 'landing';
    return true;
  }
  // The deposits that could have brought this side's coin in: those this page prepared, and the one the relay named.
  const depsOf = (m, side) => [...(m.dep && (m.dep.side || side) === side ? [m.dep] : []), ...(m.deps || []).filter((d) => d.side === side && d.body !== m.dep?.body)];
  // Where the coin the relay (or a page no longer here) took from its one-time address stands, asked of the pool. Neither the relay nor a node is taken for
  // it: the row is done only once the pool holds none of the deposits it could have made and the one-time address does not hold the coin again (one that
  // was sent back goes there, and this page brings it in).
  async function follow(w, row, v) {
    const m = row.swap, back = !m.inId, side = back ? 'back' : 'to', asset = back ? m.from : m.to, box = back ? m.fromBox : m.toBox;
    v.phase = back ? 'back-landing' : 'landing';
    if (v.takeBack) v.ask = 'takeback';
    if (now() - (v.depAt || 0) < LAND_MS) return;
    v.depAt = now();
    const cands = depsOf(m, side);
    let unread = false, hit = null, on = null;
    for (const d of cands) {
      const r = await w.swapDeposit({ asset, shares: d.shares, amount: d.amount, body: d.body, refund: box }).catch(() => null);
      if (!r) unread = true; else if (r.held) { hit = d; on = r; break; }
    }
    const since = now() - Number((back ? m.backAt : m.inAt) || 0);
    if (hit) {
      v.goneAt = 0; v.held = hit;
      const units = String(hit.lands || ''), key = back ? 'backUnits' : 'inUnits';
      if (units && m[key] !== units) await mark(w, row, { [key]: units });
      // one the pool can no longer take in, or has held for its seven days, can be sent back by anyone: the relay does, and this wallet may
      v.takeBack = !!(on.pastTaking || (on.reclaimAt && now() / 1000 >= on.reclaimAt));
      v.ask = v.takeBack ? 'takeback' : null;
      v.note = v.takeBack || since > HELD_UP_MS ? 'The deposit that brings it in is held up. It is safe: if no block takes it, it goes back to your one-time address (after seven days at the latest), and from there into your balance.' : '';
      return;
    }
    if (unread) return;
    v.takeBack = false; v.ask = null;
    if (since < SETTLE_MS) return;
    if (!v.goneAt) { v.goneAt = now(); return; }
    if (now() - v.goneAt < GONE_MS) return;
    const slot = (await w.swapSlot(m.n)).find((b) => Number(b.asset) === Number(asset));
    if (!slot) return;
    if (cands.some((d) => slot.held >= BigInt(d.amount) * UNIT)) {
      await mark(w, row, { ...(back ? { backId: '' } : { inId: '' }), byRelay: 0, dep: null, relayGone: 1, tryAt: 0 });
      v.note = ''; v.readAt = 0;
      return;
    }
    v.note = '';
    await mark(w, row, { end: back ? 'returned' : 'swapped', endAt: now() });
    v.phase = back ? 'back' : 'done';
  }
  // A coin is at its one-time address, with this page open: the page brings it in itself, all of it (the relay gives an open page a few minutes before it
  // does). -> true while it is left to the relay: its deposit is made, or it says it is sending one.
  async function relayBrings(w, row, v, back) {
    if (!row.swap.arrive || row.swap.relayGone) return false;
    const told = await relayIn(row, v), side = back ? 'back' : 'to';
    if (told?.state === 'in' && (told.side || 'to') === side && (await adopt(w, row, v, told, back))) return true;
    if (told?.state !== 'sending') return false;
    v.arrivedAt ||= now();
    if (now() - v.arrivedAt >= RELAY_SENDING_MS) return false;
    v.note = '';
    return true;
  }

  // A reload can interrupt saving exitId, and a retry can replace it. Only use an unambiguous match in this wallet.
  function exitOf(row) {
    const receipt = row.swap.exitId && env.rowOf(row.swap.exitId);
    if (receipt) return receipt;
    const escrow = String(row.escrow).toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(escrow)) return null;
    const matches = (env.activityRows?.() || []).filter((r) => r.kind === 'swap' && r.id != null && typeof r.swapEscrow === 'string' && r.swapEscrow.toLowerCase() === escrow);
    return matches.length === 1 ? matches[0] : null;
  }

  async function step(w, row) {
    const m = row.swap, v = viewOf(row);
    v.ask = null;
    if (m.end === 'failed') {
      v.phase = 'failed';
      // A spend the node refused is sent again by the wallet, or posted to Ethereum by the person, and can still be taken. Ethereum is asked now and then (every
      // five minutes for a day, then hourly for a month): if the coin did leave after all, the swap goes on from where it stands (and its row is shown again if it
      // was dismissed).
      const age = now() - Number(m.endAt || 0);
      if (age > FAILED_WATCH_MS || now() - v.readAt < (age > 86_400e3 ? FAILED_SLOW_MS : FAILED_READ_MS)) return;
      const st = await w.swapStatus(row);
      v.readAt = now();
      if (!HELD.has(st.stage)) return;
      await mark(w, row, { end: '', endAt: 0, tidy: false, shown: true });
      v.phase = 'leaving'; v.readAt = 0;
      return;
    }
    if (m.end) { v.phase = m.end === 'swapped' ? 'done' : 'back'; await tidy(w, row, v); return; }
    // the wallet's own row for the spend that takes the coin out. One that was refused or replaced did not go: Ethereum is still read first, and has the last word
    const exit = exitOf(row);
    const dead = exit ? ['refused', 'failed', 'superseded'].includes(exit.state) : !m.exitId && m.unsent === true;   // (`unsent`: no leader took it when it was made)
    // the deposit that brings it back in is out: the wallet's own row says when its block has landed
    const dep = m.inId || m.backId;
    if (dep && m.byRelay) return follow(w, row, v);
    if (dep) {
      const d = env.rowOf(dep), since = now() - Number(m.inAt || m.backAt || 0);
      const landed = d?.state === 'landed';
      if (landed) { await mark(w, row, { end: m.inId ? 'swapped' : 'returned', endAt: now() }); v.phase = m.inId ? 'done' : 'back'; return; }
      if (d && OVER.has(d.state)) await mark(w, row, m.inId ? { inId: '', tryAt: 0 } : { backId: '', tryAt: 0 });   // it did not land: what Ethereum holds says what is next
      else if (d || since < 3600e3) {
        v.phase = m.inId ? 'landing' : 'back-landing';
        // a deposit no block has taken: the wallet's own row for it is shown beside this one (see `covered`), with what can be done
        v.note = d && NEEDS.has(d.state) ? 'The deposit that brings it in is held up. Its own row here says what can be done.' : '';
        return;
      }
    }
    // deposits still to be prepared are taken up again at every turn, however seldom Ethereum is read
    if ((v.phase === 'leaving' || v.phase === 'swapping') && !dead && m.unsent !== true) await prepare(w, row, v);
    // Ethereum is asked: often while the swap can move, seldom while it waits for its block (the wallet's own row says when that has landed)
    const waiting = v.phase === 'leaving' && !dead && !(exit && exit.state === 'landed');
    if (now() - v.readAt < (waiting ? READ_WAITING_MS : READ_MOVING_MS)) return;
    const st = await w.swapStatus(row);
    v.readAt = now();
    const index = w.swapBase + m.n;
    if (st.stage === 'arrived') { v.phase = 'arriving'; v.got = st.got; if (await relayBrings(w, row, v, false)) return; if (await bring(w, row, v, { asset: m.to, box: m.toBox, held: st.got, index })) v.phase = 'landing'; return; }
    if (st.stage === 'returned') { v.phase = 'back-arriving'; if (await relayBrings(w, row, v, true)) return; if (await bring(w, row, v, { asset: m.from, box: m.fromBox, held: st.back, index, back: true })) v.phase = 'back-landing'; return; }
    if (st.stage === 'leaving') { if (dead) return fail(w, row, v); v.phase = 'leaving'; await relayLook(w, row, v); if (m.unsent !== true) await prepare(w, row, v); return; }
    if (st.stage === 'ready') {
      v.phase = 'swapping'; v.readyAt ||= now();
      const r = await relayLook(w, row, v, true);
      v.why = r?.state === 'waiting' ? String(r.why || '') : '';
      if (forOwner(row, v, v.readyAt, 'run')) v.ask = 'run';
      await prepare(w, row, v);
      return;
    }
    if (st.stage === 'refundable' || st.stage === 'short') {
      v.phase = 'returning'; v.lateAt ||= now();
      const r = await relayLook(w, row, v, true);
      v.why = r?.state === 'waiting' ? String(r.why || '') : '';
      if (st.stage === 'refundable' && forOwner(row, v, v.lateAt, 'refund')) v.ask = 'refund';
      return;
    }
    // Nothing of it is left on Ethereum. Its two one-time addresses say how it ended: the one that was completed is the one its coin came to (brought in here
    // before a reload, or from another browser). Neither: the coin never left.
    const boxes = await w.swapSlot(m.n), used = (asset) => boxes.some((b) => Number(b.asset) === Number(asset) && b.moved);
    // the relay brought it in: its report names the deposit, which is then followed to its block
    const told = !m.relayGone && (used(m.to) || used(m.from)) ? await relayIn(row, v) : null;
    if (told?.state === 'in' && (await adopt(w, row, v, told, told.side === 'back'))) return;
    if (told?.state === 'sending') { v.phase = told.side === 'back' ? 'back-arriving' : 'arriving'; return; }
    if (used(m.to)) {
      // (a deposit of the bought coin still on its way is the completion this page did not get to note)
      const near = env.depositNear?.(m.to, madeAt(row)) ?? null;
      if (near != null) { await mark(w, row, { inId: String(near), inAt: now() }); v.phase = 'landing'; return; }
      // (an emptied address says nothing of the block: with deposits prepared for it, the pool is asked)
      if (!m.relayGone && depsOf(m, 'to').length) { await mark(w, row, { inId: 'relay', inAt: now(), byRelay: 1 }); v.depAt = 0; v.phase = 'landing'; return; }
      await mark(w, row, { end: 'swapped', endAt: now() });
      v.phase = 'done';
      return;
    }
    if (used(m.from)) {
      const near = env.depositNear?.(m.from, madeAt(row)) ?? null;
      if (near != null) { await mark(w, row, { backId: String(near), backAt: now() }); v.phase = 'back-landing'; return; }
      if (!m.relayGone && depsOf(m, 'back').length) { await mark(w, row, { backId: 'relay', backAt: now(), byRelay: 1 }); v.depAt = 0; v.phase = 'back-landing'; return; }
      await mark(w, row, { end: 'returned', endAt: now() });
      v.phase = 'back';
      return;
    }
    if (exit && !['landed'].includes(exit.state) && !OVER.has(exit.state)) { v.phase = 'leaving'; return; }   // its escrow reads empty because its block has not landed yet
    await fail(w, row, v);
  }

  async function tick() {
    if (running) return;
    const w = env.wallet();
    if (!w || typeof w.swapStatus !== 'function') return;
    running = true;
    try {
      const held = (await w.intents()).filter((r) => r.swap);
      for (const k of [...views.keys()]) if (!held.some((r) => r.escrow === k)) views.delete(k);
      kept = held;
      changed();   // a swap started a moment ago has its row before Ethereum is asked about it
      for (const row of held) {
        if (w !== env.wallet()) return;   // another account was opened meanwhile
        try { await step(w, row); } catch (e) { viewOf(row).err = String(e?.message || e); }
      }
    } finally { running = false; changed(); }
  }
  // the card is told only when what it shows has changed
  function changed() {
    const sig = JSON.stringify(rows(), (_, x) => (typeof x === 'bigint' ? String(x) : x));
    if (sig !== drawn) { drawn = sig; env.onChange(); }
  }

  // Whether the relay holds what it needs to bring this swap's coin in as it now stands: both outcomes while the swap has not run.
  function relayHas(v) {
    const h = v.relay?.holds, told = v.relay?.in?.state;
    if (told === 'sending' || told === 'in') return true;
    if (told === 'none' || told === 'unfit') return false;
    if (v.phase === 'returning' || v.phase === 'back-arriving') return h?.back > 0;
    if (v.phase === 'arriving') return h?.to > 0;
    return h?.to > 0 && h?.back > 0;
  }

  /// What the card shows of each kept swap, oldest first. `phase`: leaving, swapping, arriving, landing, done; returning, back-arriving, back-landing, back (a swap
  /// that did not run and came back as the coin that left); failed (it never left). `ask`: 'run' or 'refund' when the person's own wallet is offered as the last resort.
  function rows() {
    return kept.map((row) => {
      const m = row.swap, v = viewOf(row);
      return {
        escrow: row.escrow, at: madeAt(row), from: m.from, to: m.to,
        units: m.units != null ? BigInt(m.units) : BigInt(row.intent.amount) / UNIT, est: m.est != null ? BigInt(m.est) : null, quoted: BigInt(m.quoted || 0), floor: BigInt(m.floor || 0),
        landed: /^\d+$/.test(String(m.inUnits || '')) ? BigInt(m.inUnits) : null, backLanded: /^\d+$/.test(String(m.backUnits || '')) ? BigInt(m.backUnits) : null,
        phase: v.phase, why: v.why, note: v.note, byRelay: !!m.byRelay, ask: v.ask, busy: v.busy, deadline: Number(row.intent.deadline), inId: m.inId || null, backId: m.backId || null, exitId: m.exitId || null,
        inAt: Number(m.inAt || m.backAt || 0), endAt: Number(m.endAt || 0), shown: m.shown !== false,
        // whether the relay can bring this one in with the page closed: 'ready' once it holds the prepared deposits, 'making' while they are made ('' where it does not)
        // ('' too while none can be made just now, or the spend that takes the coin out still has to be sent from here: the page is then to be kept open)
        away: !m.arrive || v.aheadOff || m.unsent === true ? '' : m.ahead?.done ? (relayHas(v) ? 'ready' : '') : v.aheadWait || RELAY_OVER.has(v.relay?.state) ? '' : 'making', made: v.aheadMade || 0, of: v.aheadOf || 0,
      };
    }).filter((r) => r.shown).sort((a, b) => a.at - b.at);
  }
  /// The ids of the wallet's own rows that a swap's row stands for (its exit, the deposit that brings it back in): the card shows the swap's row in their place.
  /// (A deposit of its own that is held up keeps its row: that row has the buttons for it.)
  function covered() {
    const ids = new Set();
    for (const row of kept) {
      const exit = exitOf(row);
      const exitId = exit?.id ?? row.swap.exitId;
      if (exitId && !NEEDS.has(exit?.state)) ids.add(String(exitId));
      for (const id of [row.swap.inId, row.swap.backId]) {
        if (id && !NEEDS.has(env.rowOf(id)?.state)) ids.add(String(id));
      }
    }
    return ids;
  }
  /// Whether any kept swap is still on its way: the card looks more often while one is.
  const active = () => kept.some((r) => !r.swap.end);

  /// The last resort, from the connected wallet (which pays the gas and shows on Ethereum as the sender): runs a swap the relay has not, or takes back one whose
  /// time ran out. The card asks first.
  async function finish(escrow, how, onSent) {
    const w = env.wallet(), row = kept.find((r) => r.escrow === escrow);
    if (!w || !row) throw said('This swap is not kept in this browser. Nothing was sent.');
    const v = viewOf(row), back = !row.swap.inId;
    const r = how === 'takeback' ? await w.swapTakeBack({ asset: back ? row.swap.from : row.swap.to, shares: v.held.shares, amount: v.held.amount, body: v.held.body, refund: back ? row.swap.fromBox : row.swap.toBox })
      : how === 'refund' ? await w.refundIntent(row.intent, SWAP_TOKEN[row.swap.from], onSent) : await w.executeIntent(row.intent, onSent);
    if (how === 'takeback') { v.takeBack = false; v.ask = null; v.depAt = 0; }
    viewOf(row).readAt = 0;
    return r;
  }
  /// A row the person dismissed: kept (its record is what a refund needs) and no longer shown.
  async function dismiss(escrow) {
    const w = env.wallet(), row = kept.find((r) => r.escrow === escrow);
    if (w && row && row.swap.end) { await mark(w, row, { shown: false }); env.onChange(); }
  }
  /// For a browser that lost its records. Swaps still on their way are found again from Ethereum, where the relay published each (the wallet's keys say which are
  /// its own), and go on from where they stand. Then coins at this wallet's swap addresses that nothing kept here accounts for are each brought in when worth it.
  /// -> { found: those coins, again: how many swaps were found again }
  async function scan() {
    const w = env.wallet();
    if (!w || typeof w.swapScan !== 'function') return { found: [], again: 0 };
    let again = 0;
    if (typeof w.swapRecover === 'function') {
      try { again = Number(await w.swapRecover()) || 0; } catch { /* Ethereum's records could not be read just now: the addresses are still looked at */ }
      if (again) await tick();
    }
    // (a swap still on its way is the runner's own to finish)
    const mine = new Set(kept.filter((r) => !r.swap.end).map((r) => r.swap.n));
    const out = [];
    scanning = true;
    try {
    for (const b of (await w.swapScan()).filter((x) => !mine.has(x.n))) {
      const tip = await quote(TIP_PATH[b.asset]).then((q) => q.tip, () => null);
      if (tip == null || b.held < WORTH * (tip + BigInt(env.feeWei?.(b.asset) || 0n))) { out.push({ ...b, brought: false, small: tip != null }); continue; }
      const v = { busy: false, note: '', retry: true }, row = { found: true, escrow: `found:${b.box}`, swap: {} };
      const ok = await bring(w, row, v, { asset: b.asset, box: b.box, held: b.held, index: b.index, change: true }).catch(() => false);
      out.push({ ...b, brought: ok, note: v.note });
    }
    } finally { scanning = false; }
    return { found: out, again };
  }
  /// Whether a coin is being brought in right now (a proof is being made): the card waits for it before it proves anything else.
  const busy = () => [...views.values()].some((v) => v.busy) || scanning;
  return { tick, rows, covered, active, busy, finish, dismiss, scan, nudge: (escrow) => { const v = views.get(escrow); if (v) { v.readAt = 0; v.retry = true; } } };
}
