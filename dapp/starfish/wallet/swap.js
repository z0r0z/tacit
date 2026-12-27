// A private swap between two of the pool's coins, from the page's side (the wallet's side is `swapPrivate` in starfish-v2-wallet.js, the relay's server/starfish-swap.mjs).
//
// One press starts it and nothing else is pressed. The coin held exits to a one-time swap address; the relay runs the swap for a bounty the swap itself pays;
// the bought coin lands at a one-time deposit address of this wallet's own keys; and the runner here brings it into the pool from that address, through the
// relay that completes deposit boxes, so no Ethereum account of the person's sends or signs anything. A swap that cannot run (the price went past its floor
// until its time ran out) comes back the same way, as the coin that left. Everything is found again from what the wallet keeps and from Ethereum, so a page
// that was closed picks each swap up where it stands.
import { relayFetch, relayQuote, relaySubmit } from '/starfish/wallet/move.js?cb=8fb3b41b';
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
  return { relay: lc(j.relay), bounty: BigInt(j.bounty) };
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
const HELD = new Set(['ready', 'arrived', 'returned', 'refundable', 'short']);   // Ethereum holds the swap's coin: it did leave the pool

/// The runner. `env`:
///   wallet()            the open wallet (the adapter of starfish-v2-wallet.js), or null
///   rowOf(id)           the wallet's own activity row for a spend or deposit id (its `state`), or null
///   depositNear(a, t)   the id of a deposit of asset `a` the wallet made after time `t` that has not landed, or null (a completion this page did not note)
///   feeWei(asset)       what the leader takes of a deposit of that coin, in wei (0 when unread)
///   idle()              false while the person is in the middle of something: nothing is proven then
///   onChange()          the rows changed
/// `tick()` moves every kept swap one step on (one run at a time); `rows()` is what the card shows; `finish(escrow, 'run' | 'refund')` is the last resort, from the
/// connected wallet, when the relay cannot; `scan()` finds swaps and coins of this wallet's that nothing kept here accounts for.
export function makeSwapRunner(env) {
  const now = env.now || (() => Date.now());
  const quote = env.quote || relayQuote, submit = env.submit || relaySubmit, ask = env.ask || swapAsk, hand = env.hand || swapHand, complete = env.complete || completeEthBox, lock = env.lock || withLock;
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
    const exit = m.exitId ? env.rowOf(m.exitId) : null;
    const dead = exit ? ['refused', 'failed', 'superseded'].includes(exit.state) : !m.exitId && m.unsent === true;   // (`unsent`: no leader took it when it was made)
    // the deposit that brings it back in is out: the wallet's own row says when its block has landed
    const dep = m.inId || m.backId;
    if (dep) {
      const d = env.rowOf(dep);
      if (d?.state === 'landed') { await mark(w, row, { end: m.inId ? 'swapped' : 'returned', endAt: now() }); v.phase = m.inId ? 'done' : 'back'; return; }
      if (d && OVER.has(d.state)) await mark(w, row, m.inId ? { inId: '', tryAt: 0 } : { backId: '', tryAt: 0 });   // it did not land: what Ethereum holds says what is next
      else if (d || now() - Number(m.inAt || m.backAt || 0) < 3600e3) {
        v.phase = m.inId ? 'landing' : 'back-landing';
        // a deposit no block has taken: the wallet's own row for it is shown beside this one (see `covered`), with what can be done
        v.note = d && NEEDS.has(d.state) ? 'The deposit that brings it in is held up. Its own row here says what can be done.' : '';
        return;
      }
    }
    // Ethereum is asked: often while the swap can move, seldom while it waits for its block (the wallet's own row says when that has landed)
    const waiting = v.phase === 'leaving' && !dead && !(exit && exit.state === 'landed');
    if (now() - v.readAt < (waiting ? READ_WAITING_MS : READ_MOVING_MS)) return;
    const st = await w.swapStatus(row);
    v.readAt = now();
    const index = w.swapBase + m.n;
    if (st.stage === 'arrived') { v.phase = 'arriving'; v.got = st.got; if (await bring(w, row, v, { asset: m.to, box: m.toBox, held: st.got, index })) v.phase = 'landing'; return; }
    if (st.stage === 'returned') { v.phase = 'back-arriving'; if (await bring(w, row, v, { asset: m.from, box: m.fromBox, held: st.back, index, back: true })) v.phase = 'back-landing'; return; }
    if (st.stage === 'leaving') { if (dead) return fail(w, row, v); v.phase = 'leaving'; await relayLook(w, row, v); return; }
    if (st.stage === 'ready') {
      v.phase = 'swapping'; v.readyAt ||= now();
      const r = await relayLook(w, row, v, true);
      v.why = r?.state === 'waiting' ? String(r.why || '') : '';
      if (forOwner(row, v, v.readyAt, 'run')) v.ask = 'run';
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
    if (used(m.to)) {
      // (a deposit of the bought coin still on its way is the completion this page did not get to note)
      const near = env.depositNear?.(m.to, madeAt(row)) ?? null;
      if (near != null) { await mark(w, row, { inId: String(near), inAt: now() }); v.phase = 'landing'; return; }
      await mark(w, row, { end: 'swapped', endAt: now() });
      v.phase = 'done';
      return;
    }
    if (used(m.from)) {
      const near = env.depositNear?.(m.from, madeAt(row)) ?? null;
      if (near != null) { await mark(w, row, { backId: String(near), backAt: now() }); v.phase = 'back-landing'; return; }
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

  /// What the card shows of each kept swap, oldest first. `phase`: leaving, swapping, arriving, landing, done; returning, back-arriving, back-landing, back (a swap
  /// that did not run and came back as the coin that left); failed (it never left). `ask`: 'run' or 'refund' when the person's own wallet is offered as the last resort.
  function rows() {
    return kept.map((row) => {
      const m = row.swap, v = viewOf(row);
      return {
        escrow: row.escrow, at: madeAt(row), from: m.from, to: m.to,
        units: m.units != null ? BigInt(m.units) : BigInt(row.intent.amount) / UNIT, est: m.est != null ? BigInt(m.est) : null, quoted: BigInt(m.quoted || 0), floor: BigInt(m.floor || 0),
        landed: /^\d+$/.test(String(m.inUnits || '')) ? BigInt(m.inUnits) : null, backLanded: /^\d+$/.test(String(m.backUnits || '')) ? BigInt(m.backUnits) : null,
        phase: v.phase, why: v.why, note: v.note, ask: v.ask, busy: v.busy, deadline: Number(row.intent.deadline), inId: m.inId || null, backId: m.backId || null, exitId: m.exitId || null,
        inAt: Number(m.inAt || m.backAt || 0), endAt: Number(m.endAt || 0), shown: m.shown !== false,
      };
    }).filter((r) => r.shown).sort((a, b) => a.at - b.at);
  }
  /// The ids of the wallet's own rows that a swap's row stands for (its exit, the deposit that brings it back in): the card shows the swap's row in their place.
  /// (A deposit of its own that is held up keeps its row: that row has the buttons for it.)
  const covered = () => new Set(kept.flatMap((r) => [r.swap.exitId, r.swap.inId, r.swap.backId].filter(Boolean).map(String)).filter((id) => !NEEDS.has(env.rowOf(id)?.state)));
  /// Whether any kept swap is still on its way: the card looks more often while one is.
  const active = () => kept.some((r) => !r.swap.end);

  /// The last resort, from the connected wallet (which pays the gas and shows on Ethereum as the sender): runs a swap the relay has not, or takes back one whose
  /// time ran out. The card asks first.
  async function finish(escrow, how, onSent) {
    const w = env.wallet(), row = kept.find((r) => r.escrow === escrow);
    if (!w || !row) throw said('This swap is not kept in this browser. Nothing was sent.');
    const r = how === 'refund' ? await w.refundIntent(row.intent, SWAP_TOKEN[row.swap.from], onSent) : await w.executeIntent(row.intent, onSent);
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
