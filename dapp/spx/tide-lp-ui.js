// The Tide Pool's Join and Leave panel on the SPX page (dapp/spx/tide-lp.js holds the logic; dapp/spx/tide.js the deployment, the wallet and the move from V1).
// Opened by front/main.js only once the Tide Pool is on chain. Every read that names the reader's account or amounts goes through the private route (tide.js `chainOf`).
// SPX/ETH is the one slot shown; the others are built the same way and appear only where the reader has a balance in them. A page for another slot names it (`slot`).
import { TIDE, TIDE_ASSETS, chainOf, loadWallet, ensureStyle, selectors, deployed, sigText, amountText, plainError, el, mountWait, followSpend, readPoolState, lunaShow, refundsOf, openMove, moveState, lunaStop } from '/spx/tide.js?cb=a66f4823';
import { slotsOf, shown, quoteJoin, join, joinLp, swapFeeApr, ruleApr, poolTotal, lpWorth, sendPrivate, screenPoolAddress, lpZapLive, lpHolding, planLeave, leave, readExits, writeExits, exitTerms, canSettle, settle, settling, settleSent, checkSettles, recoverExits, logsOf, fromKey, nextSaltIndex, positions, lpPerUnitOf, joinWarnings, parseUnits, shareOf, askText, stateText, ensureMainnet, KIND, UNIT, PERMIT2 } from '/spx/tide-lp.js?cb=f6247f49';

const EXTRA = `
.tide.tide-lp .tl-tabs { display: flex; gap: 8px; }
.tide.tide-lp .tl-tabs button { flex: 1; min-height: 44px; padding: 10px; font: 900 13px/1.1 var(--disp); letter-spacing: .1em; color: var(--ink); background: var(--card); border: 2px solid var(--black); cursor: pointer; }
.tide.tide-lp .tl-tabs button[aria-pressed="true"] { color: #fff; background: var(--black); box-shadow: 4px 4px 0 var(--magenta); }
.tide.tide-lp .tl-addr { display: block; margin: 6px 0; padding: 8px; overflow-wrap: anywhere; user-select: all; font: 12px/1.4 var(--mono); background: var(--card); border: 2px solid var(--black); }
.tide.tide-lp fieldset { margin: 0; padding: 0; border: 0; display: flex; flex-wrap: wrap; gap: 8px 16px; }
.tide.tide-lp fieldset legend { padding: 0; margin-bottom: 6px; font: 700 10px/1.2 var(--mono); letter-spacing: .14em; color: var(--mute); }
.tide.tide-lp fieldset label { display: inline-flex; gap: 6px; align-items: center; min-height: 32px; cursor: pointer; }
.tide.tide-lp fieldset label[hidden] { display: none; }
.tide.tide-lp fieldset input { accent-color: var(--magenta); margin: 0; }
.tide.tide-lp input[type="text"] { width: 100%; box-sizing: border-box; min-height: 48px; padding: 10px 12px; font: 700 16px/1.2 var(--mono); color: var(--ink); background: var(--card); border: 2px solid var(--black); border-radius: 0; }
.tide.tide-lp .tl-pane[hidden] { display: none; }
.tide.tide-lp .tl-pane { display: grid; gap: 14px; }
.tide.tide-lp .tl-warn { padding: 10px 12px; background: #fff3c4; border-left: 4px solid #e0a800; }
.tide.tide-lp .tl-pct { display: flex; gap: 8px; flex-wrap: wrap; }
.tide.tide-lp .tl-pos { display: grid; gap: 6px; padding: 12px; background: var(--lime); border: 2px solid var(--black); }
.tide.tide-lp .tl-pos small { font: 700 10px/1.2 var(--mono); letter-spacing: .14em; }
.tide.tide-lp .tl-hold { margin: 0; font-size: 12px; color: var(--ink); }
.tide.tide-lp .tl-lead { margin: 0; font: 700 15px/1.35 var(--disp); letter-spacing: .02em; color: var(--ink); }
.tide.tide-lp .tl-pos strong { font: 900 18px/1.2 var(--disp); overflow-wrap: anywhere; }
.tide.tide-lp .tl-tag { display: inline-block; margin-left: 6px; padding: 1px 6px; font: 700 10px/1.4 var(--mono); letter-spacing: .08em; color: var(--ink); background: #fff3c4; border: 1px solid var(--black); }
.tide.tide-lp .tl-held { margin: 0; padding: 8px 10px; font-size: 12px; line-height: 1.4; color: var(--ink); background: var(--card); border: 2px dashed var(--black); }
.tide.tide-lp .tl-total { margin: 0; }
.tide.tide-lp .tl-arr { display: flex; gap: 8px; align-items: center; margin: 0; font: 700 12px/1.35 var(--mono); color: var(--ink); }
.tide.tide-lp .tl-arr i { flex: none; width: 9px; height: 9px; background: var(--magenta); animation: tl-arr 1s steps(2, jump-none) infinite; }
@keyframes tl-arr { 50% { opacity: .2; } }
@media (prefers-reduced-motion: reduce) { .tide.tide-lp .tl-arr i { animation: none; } }
.tide.tide-lp .tl-total small { font: 700 10px/1.2 var(--mono); letter-spacing: .14em; color: var(--mute); }
.tide.tide-lp .tl-more > summary { cursor: pointer; font: 700 12px/1.4 var(--mono); color: var(--ink); text-decoration: underline; text-underline-offset: 3px; list-style: none; }
.tide.tide-lp .tl-more > summary::-webkit-details-marker { display: none; }
.tide.tide-lp .tl-more[open] > summary { margin-bottom: 8px; }
.tide.tide-lp details.td-boxes:not([open]) { padding: 0; background: none; border: 0; }
`;

const READ_EVERY = 60e3;
const SAMPLE = 10n ** 12n;   // value units the worth of one unit is read for (lpWorth of a sample), so a few units still show their tokens
const slotShown = (slots) => shown(slots)[0] || null;
const say2 = (e, what = 'send') => plainError(e, what);
const shortAddr = (a) => `${String(a).slice(0, 6)}…${String(a).slice(-4)}`;
const said = (message) => Object.assign(new Error(message), { said: true });

/// Draws the panel into `root`. `host` is the page's (pub, root, canResign, resign, address, provider). Called again it repaints.
/// A page for another slot names it: `slot` (its id), `aprId` (the element its headline yield is written to), `head` ({ tag, before, nb, after }: the heading) and `lead` (the line under it).
export function mountTideLp(root, host, { dep = TIDE, slot = null, aprId = 'spx-apr', head = null, lead = null } = {}) {
  if (root.__tlp) { root.__tlp.host = host; root.__tlp.refresh(); return root.__tlp; }
  ensureStyle();
  if (!document.getElementById('tide-lp-css')) document.head.append(el('style', { id: 'tide-lp-css' }, EXTRA));
  root.classList.add('tide', 'tide-lp');
  const slots = slotsOf(dep), main = slot != null ? slots[slot] || null : slotShown(slots);
  // the slot's token in value units: its decimals (22 for SPX/ETH's tSPXLP, 18 for a pair's own LP), so an amount reads as LP
  const vDec = TIDE_ASSETS.find((a) => a.id === main?.id)?.decimals ?? 22, lpText = (units) => sigText(BigInt(units) * UNIT, vDec);
  const S = { tab: 'join', pay: 'eth', amount: '', pct: 100, kind: 'eth', to: '', quote: null, qErr: '', plan: null, pErr: '', pos: null, exits: [], busy: false, msg: '', max: 0n, sel: null, d: null, chip: '', lpLive: null, hold: null, sendTo: '', addr: '', unmatched: [], findTo: '', refunds: [], refundsAt: 0, yld: null, rule: null, yAt: 0, total: null, uw: null };
  const m = { host, refresh: () => look(), state: S };
  root.__tlp = m;
  const h = () => m.host;
  const say = (t) => { S.msg = t || ''; const p = root.querySelector('.td-say'); if (p) p.textContent = S.msg; };
  const needSlot = () => { if (!main) throw said('The Tide Pool has no open slot here.'); return main; };
  // a token's places: the slot's own (`tokenPlaces`, for a token worth enough that a fraction matters, as TAC is), else none past 8 decimals (PEPE) and 2 below (SPX)
  const tokenText = (base, slot) => amountText(base, slot.tokenDecimals, slot.tokenPlaces ?? (slot.tokenDecimals > 8 ? 0 : 2));
  const lpName = () => `${main?.name || 'SPX/ETH'} liquidity tokens`;
  const rawLp = !!main && String(main.wrapper || '').toLowerCase() === String(main.lp || '').toLowerCase();   // the slot holds the pool's LP itself: nothing to unwrap
  // what the slot's LP is a share of, in the panel's sentences: a V2 pair, or (slot 4) Tacit's TAC/ETH Precision pool
  const venue = main?.kindOfPair === 'precision' ? 'the Precision pool' : 'the pair';
  // value units as the pair's two tokens at its reserves now: what a holder reads (the LP figure is the fallback until the reserves are read)
  const valText = (units) => {
    const u = BigInt(units || 0);
    if (!S.uw || !main) return `≈ ${lpText(u)} LP`;
    return `≈ ${tokenText(u * S.uw.token / SAMPLE, main)} ${main.tokenSymbol} + ${sigText(u * S.uw.eth / SAMPLE, 18, 3)} ETH`;
  };
  // the keys are opened (one signature) before an exit or a send can be sized: the button that needs them opens them
  const opened = () => S.pos != null;
  const openPos = () => act(async () => { await walletNow(); }).then(() => { if (S.tab === 'leave') replan(); });

  async function walletNow() {
    let r = h().root();
    if (!r && h().canResign()) { say('Sign once to open your Tide Pool keys.'); await h().resign({ onStep: say }); r = h().root(); }
    if (!r) throw said('This sign-in gives no Tide Pool keys. Sign in with an Ethereum wallet or a passkey.');
    return (await loadWallet(h())).forRoot(r);
  }
  // what the reader is asked before anything is proved or signed: the action, the exact amount, the bound, and (for a token) what the wallet will ask next
  const confirmSpend = (x) => { if (x.kind === 'deposit' && x.lands != null) S.lastLands = String(x.lands); return globalThis.confirm([
    x.send ? 'Send inside the Tide Pool. No Ethereum transaction: the leader takes it into a block.' : x.kind === 'send' ? 'Exit the Tide Pool. Your private balance goes to the payout box below.' : x.via ? 'Enter the Tide Pool with your LP.' : 'Enter the Tide Pool.',
    x.pay ? `You pay: ${S.payLine || x.pay}.` : '', x.note || '', x.more || '',
    x.via && x.payAmount ? askText(x.via, sigText(BigInt(x.payAmount), 18), lpName()) : '',
    x.recipient ? `${x.send ? 'To' : 'Payout box'}: ${x.recipient}` : '',
  ].filter(Boolean).join('\n\n') + '\n\nContinue?'); };
  const act = async (fn) => {
    if (S.busy) return;
    S.busy = true; say(''); paint();
    try { await fn(); } catch (e) { say(say2(e)); if (!waits.items().some((x) => !x.endedAt)) lunaStop(); }
    S.busy = false; S.payLine = ''; await look();
  };

  // ---- reads --------------------------------------------------------------------------------------------------------------------------------
  async function look() {
    if (S.busy) return paint();
    try {
      S.sel ||= await selectors();
      S.d ||= await import('/vendor/tacit-deps.min.js');
      if (main) {
        // the yield is a week of the pair's own history (read from Ethereum, every ten minutes); what the pool holds is read each time
        if (Date.now() - S.yAt > 600e3) { S.yAt = Date.now(); [S.yld, S.rule] = await Promise.all([swapFeeApr({ c: chainOf(), slot: main, sel: S.sel }).catch(() => null), ruleApr({ c: chainOf(), dep, slot: main, sel: S.sel }).catch(() => null)]); }
        S.total = await poolTotal({ c: chainOf(), dep, slot: main, sel: S.sel }).catch(() => null);
        S.uw = await lpPerUnitOf(chainOf(), main, S.sel).then((per) => lpWorth(chainOf(), dep, main, per * SAMPLE, S.sel)).catch(() => S.uw);
        // for the page's own headline (the hero's yield and total): the same numbers, once per read, as a bubbling `tide-yield` event and as globalThis.__tideYield
        try {
          const detail = { apr: S.yld ? S.yld.apr + (S.rule?.apr || 0) : null, swapApr: S.yld?.apr ?? null, ruleApr: S.rule?.apr ?? null, days: S.yld?.days ?? null, token: S.total?.worth.token ?? null, eth: S.total?.worth.eth ?? null, units: S.total?.units ?? null };
          globalThis.__tideYield = detail; { const hero = aprId && document.getElementById(aprId); if (hero && detail.apr != null) hero.textContent = detail.apr < 0.001 ? '<0.1' : (detail.apr * 100).toFixed(detail.apr < 0.1 ? 1 : 0); } document.dispatchEvent(new (document.defaultView?.CustomEvent || globalThis.CustomEvent)('tide-yield', { detail }));
        } catch { /* a headline that is not listening */ }
      }
      if (main?.lpZap) {
        S.lpLive = await lpZapLive(chainOf(), dep, main, S.sel);
        if (!S.lpLive && S.pay === 'lp') S.pay = 'eth';
        S.hold = S.lpLive && h().address() ? await lpHolding(chainOf(), main, h().address(), S.lpLive.per, S.sel).catch(() => null) : null;
      }
      if (h().pub()) {
        await checkSettles({ c: chainOf(), dep, slots, pub: h().pub(), sel: S.sel });
        S.exits = readExits(h().pub()).filter((x) => !main || Number(x.slot) === main.id);
      }
      if (h().pub() && h().root()) {
        const w = (await loadWallet(h())).forRoot(h().root());
        const posStart = Date.now();
        const b = await w.balances();
        S.pos = await positions({ c: chainOf(), dep, slots: slot != null && main ? { [main.id]: main } : slots, balances: b, sel: S.sel });   // a page for one slot shows that slot's position
        S.posAt = posStart;
        S.max = main ? BigInt((await w.sendable(main.id).catch(() => ({ send: 0n }))).send || 0n) : 0n;
        if (Date.now() - S.refundsAt > 60e3) { S.refundsAt = Date.now(); S.refunds = await refundsOf(w, undefined, main?.id ?? TIDE.asset).then((rows) => rows.filter(ownRefund)).catch(() => S.refunds); }
      } else { S.pos = null; S.refunds = []; }
      S.readFail = false;
    } catch { S.readFail = true; }   // the pool (Ethereum or its node) did not answer: said under the state line, and gone once it does
    paint();
  }
  const arriving = () => {
    let u = 0n;
    for (const x of waits.items()) {
      if ((x.kind !== 'join' && x.kind !== 'move') || x.units == null || x.stage === 'refused' || x.stage === 'reverted') continue;
      if (x.endedAt && !(x.stage === 'done' && !((S.posAt || 0) > Number(x.endedAt) + 2000))) continue;
      try { u += BigInt(x.units); } catch { /* a kept figure that is not a number */ }
    }
    return u;
  };
  const ownRefund = (r) => !!h().address() && r.refund === String(h().address()).toLowerCase();
  let qTimer = null, qSeq = 0;
  function requote() {
    S.quote = null; S.qErr = '';
    clearTimeout(qTimer);
    const slot = main, dec = S.pay === 'eth' ? 18 : slot?.tokenDecimals, amt = slot && S.pay !== 'lp' ? parseUnits(S.amount, dec) : null;
    if (!slot || !amt || amt <= 0n) { paint(); return; }
    const seq = ++qSeq;
    qTimer = setTimeout(async () => {
      try {
        S.sel ||= await selectors();
        const q = await quoteJoin({ c: chainOf(), dep, slot, pay: S.pay, amount: amt, sel: S.sel });
        if (seq !== qSeq) return;
        q.worth = await lpWorth(chainOf(), dep, slot, q.receive, S.sel).catch(() => null);
        S.quote = q;
      } catch (e) { if (seq !== qSeq) return; S.qErr = say2(e, 'read'); }
      paint();
    }, 350);
    paint();
  }
  let pSeq = 0;
  async function replan() {
    S.plan = null; S.pErr = '';
    const slot = main, seq = ++pSeq;
    const units = slot && S.max > 0n ? shareOf(S.max, S.pct) : 0n;
    if (!slot || units <= 0n || !h().address()) { paint(); return; }
    try {
      S.sel ||= await selectors();
      S.d ||= await import('/vendor/tacit-deps.min.js');
      const w = await walletNow();
      const to = (S.to || h().address()).trim();
      // an exit the key can find again: the wallet's salt `k` and the shares whose payout carries the plan's reference block (tide-lp.js planLeave)
      const plan = await planLeave({ c: chainOf(), dep, slot, units, kind: S.kind, recipient: to, settler: h().address(), trim: (u, mod, r) => w.exitTrim(slot.id, u, mod, r), saltOf: (k) => w.exitSalt(k), k: nextSaltIndex(h().pub()), keccak: S.d.keccak_256, sel: S.sel });
      if (seq === pSeq) S.plan = plan;
    } catch (e) { if (seq === pSeq) S.pErr = say2(e, 'read'); }
    paint();
  }
  // the whole units of LP tokens a deposit takes: what is typed (all of what is held when nothing is), never more than is held
  const lpOver = () => { const typed = S.amount.trim() ? parseUnits(S.amount, 18) : null; return !!(typed != null && S.hold && S.lpLive && typed / S.lpLive.per > S.hold.units); };
  const lpUnits = () => {
    if (!S.lpLive || !S.hold) return 0n;
    if (!S.amount.trim()) return S.hold.units;
    const typed = parseUnits(S.amount, 18);
    return typed == null ? 0n : (typed / S.lpLive.per > S.hold.units ? S.hold.units : typed / S.lpLive.per);
  };

  // ---- actions ------------------------------------------------------------------------------------------------------------------------------
  // each step the wallet reports, in plain words with the exact amount (the same words the confirmation gave); the deposit is followed from the moment it is sent
  const joinStage = (st, info = {}) => {
    lunaShow(st, { kind: 'join' });
    const lp = S.pay === 'lp', what = lp ? lpName() : main.tokenSymbol, amt = (x) => (lp ? sigText(BigInt(x), 18) : amountText(x, main.tokenDecimals, main.tokenDecimals));
    if (st === 'sending') say('Proving your deposit on this device…');
    else if (st === 'approve') say(info.step === 'mining' ? 'Waiting for the approval to confirm…' : askText(String(info.spender || '').toLowerCase() === PERMIT2 ? 'approve-permit2' : 'allowance', amt(info.amount), what));
    else if (st === 'sign') say(askText(info.via || 'permit2', amt(info.amount), what));
    else if (st === 'wallet') say('Confirm the deposit in your wallet.');
    else if (st === 'sent') { followSpend(h().pub(), 'join', info, { units: S.lastLands ?? S.lastUnits, slot: main.id }); say(''); paint(); }
    else if (st === 'accepted') waits.refresh();   // Ethereum has mined it: the wait moves on now, not at its next read
  };
  const doJoin = () => act(async () => {
    const slot = needSlot();
    S.lastLands = null; say('Getting a fresh quote…');
    if (!h().address()) throw said('Connect an Ethereum wallet to pay from.');
    // the wallet is on Ethereum before a deposit is confirmed, proved or posted to the leader (a proof is minutes of work, and a spend posted for a deposit that is never sent is left standing)
    if (h().provider()) await ensureMainnet(h().provider());
    S.sel ||= await selectors();
    const common = { c: chainOf(), dep, slot, sel: S.sel, confirm: confirmSpend, address: h().address(), onStage: joinStage, timeoutMs: 1 };
    if (S.pay === 'lp') {
      const units = lpUnits();
      if (lpOver()) throw said('You hold less than that. Nothing was sent.');
      if (units <= 0n) throw said(S.hold ? 'You hold less than one unit of these liquidity tokens. Nothing was sent.' : 'Enter an amount.');
      S.lastUnits = String(units); S.payLine = `${sigText(units * S.lpLive.per, 18)} ${lpName()}, plus network gas`;
      const w = await walletNow();
      await joinLp({ ...common, wallet: w, units });
    } else {
      const amt = parseUnits(S.amount, S.pay === 'eth' ? 18 : slot.tokenDecimals);
      if (!amt) throw said('Enter an amount.');
      S.lastUnits = S.quote ? String(S.quote.units) : null; S.payLine = `${S.amount.trim()} ${S.pay === 'eth' ? 'ETH' : slot.tokenSymbol}, plus network gas`;
      const w = await walletNow();
      await join({ ...common, wallet: w, pay: S.pay, amount: amt, fmt: { lp: (x) => sigText(x, 18), token: (x) => amountText(x, slot.tokenDecimals, slot.tokenDecimals) } });
    }
    S.amount = ''; amtIn.value = '';
    say('');
  });
  const doLeave = () => act(async () => {
    const slot = needSlot();
    if (!S.plan) throw said(S.pErr || 'Nothing to take out yet.');
    // a plan more than a minute old is made again first: its quote is from its reference block
    if (Date.now() - (S.plan.made || 0) > 60_000) { await replan(); if (!S.plan) throw said(S.pErr || 'Plan the exit again.'); }
    const w = await walletNow(), plan = S.plan;
    S.payLine = '';
    let rec;
    try {
      rec = await leave({ wallet: w, slot, plan, pub: h().pub(), timeoutMs: 1,
      confirm: (x) => confirmSpend({ ...x, recipient: plan.box, note: `You get, at least: ${planAmount(plan)}. Price limit ${Number(plan.bps) / 100}%. It is paid to ${shortAddr(plan.terms.recipient)}.${heldText(plan) ? ` ${heldText(plan)}` : ''}` }),
      onStage: (st, info = {}) => { lunaShow(st, { kind: 'exit' }); if (st === 'sending') say('Proving your exit on this device…'); else if (st === 'accepted') { followSpend(h().pub(), 'exit', info, { box: plan.box, units: String(plan.units), slot: slot.id }); say(''); } } });
    } catch (e) {
      if (e?.rateMoved) { await replan(); throw said('The pool\u2019s rate moved while you were confirming, so the exit was planned again. Check it and press EXIT again. Nothing was sent.'); }
      throw e;
    }
    S.plan = null;
    say(`Exit sent to its payout box (${shortAddr(rec.box)}). Press SETTLE below once it has landed.`);
  });
  // finds this key's exits again from Ethereum alone (tide-lp.js recoverExits): the blocks its notes were spent in, the connected account and any address typed
  const doFind = () => act(async () => {
    const typed = S.findTo.split(/[\s,]+/).filter(Boolean);
    for (const a of typed) if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw said(`${a.slice(0, 20)} is not an Ethereum address.`);
    if (!h().address() && !typed.length) throw said('Connect the Ethereum account your exits paid out to, or type the address they paid.');
    S.sel ||= await selectors(); S.d ||= await import('/vendor/tacit-deps.min.js');
    const w = await walletNow();
    say('Reading your spends from the chain…');
    await w.balances();
    const ids = new Set(Object.values(slots).filter((x) => x.exitBoxes).map((x) => x.id));
    const heights = [...new Set((await w.notes()).filter((n) => n.spent != null && ids.has(Number(n.asset))).map((n) => Number(n.spent)))];
    if (!heights.length) { S.unmatched = []; say('This key has made no exit yet.'); return; }
    say('Looking for your exits on Ethereum…');
    const kept = readExits(h().pub());
    const r = await recoverExits({ c: chainOf(), dep, slots, saltOf: (k) => w.exitSalt(k), accounts: [h().address(), ...typed].filter(Boolean), heights, getLogs: (f) => logsOf(chainOf(), dep, f), keccak: S.d.keccak_256, sel: S.sel, known: kept });
    if (r.found.length) writeExits(h().pub(), [...kept, ...r.found]);
    S.exits = readExits(h().pub()).filter((x) => !main || Number(x.slot) === main.id);
    S.unmatched = r.unmatched;
    if (r.unread.length && !r.found.length) throw said(`The node could not read the pool\u2019s price at block ${r.unread[0].ref}, which finding an exit needs: ${r.unread[0].error}. Nothing changed. Try again in a minute.`);
    say(r.unread.length ? `Found ${r.found.length}. ${r.unread.length} more could not be checked: the node could not read the pool\u2019s price at block ${r.unread[0].ref}. Search again in a minute.` : r.found.length ? `Found ${r.found.length === 1 ? 'one exit' : `${r.found.length} exits`} from your key. SETTLE pays ${r.found.length === 1 ? 'it' : 'each'} out.` : r.unmatched.length ? 'No unpaid exit matched your key with these addresses.' : r.paid ? 'Every exit of this key is already paid out.' : 'No unpaid exit of this key was found.');
  });
  const doSend = () => act(async () => {
    const slot = needSlot(), to = screenPoolAddress(S.sendTo), units = S.max > 0n ? shareOf(S.max, S.pct) : 0n;
    if (units <= 0n) throw said('You have nothing to send yet.');
    const w = await walletNow();
    await sendPrivate({ wallet: w, slot, units, to, timeoutMs: 1,
      confirm: (x) => confirmSpend({ ...x, send: true, note: `You send: ${valText(units)}. Fee: ${valText(x.fee || 0)}, taken from your private balance.` }),
      onStage: (st, info = {}) => { lunaShow(st, { kind: 'send' }); if (st === 'sending') say('Proving your send on this device…'); else if (st === 'accepted') { followSpend(h().pub(), 'send', info, { units: String(units), slot: slot.id }); say(''); } } });
    S.sendTo = ''; toSend.value = '';
    say('Sent inside the pool. It reaches that address once a block takes it in.');
  });
  const showAddress = () => act(async () => { const w = await walletNow(); const r = await w.register(); S.addr = String(r?.short || await w.shortAddress()); });
  const doReclaim = (r) => act(async () => {
    if (!h().address()) throw said('Connect an Ethereum wallet to send it back.');
    if (h().provider()) await ensureMainnet(h().provider());
    if (!globalThis.confirm(`Your connected wallet sends the deposit back to your account and pays the gas.\n\nThat transaction is public: it shows your account with this deposit. ${rawLp ? `It comes back as ${main.name} LP tokens.` : `It comes back as Tide Pool LP tokens, which unwrap to ${main?.name || 'SPX/ETH'} LP on their own contract.`}\n\nContinue?`)) throw said('Nothing was sent.');
    const out = await (await walletNow()).reclaim(r.id);
    S.refundsAt = 0;
    say(out?.outcome === 'mined' ? 'Back in your wallet.' : 'Sent. It is in your wallet once Ethereum confirms it.');
  });
  const doSettle = (rec) => act(async () => {
    const slot = slots[rec.slot], pub = h().pub(); S.sel ||= await selectors();
    if (!slot?.exitBoxes) throw said('This exit belongs to a slot this page does not open. Nothing was sent.');
    if (!h().address()) throw said('Connect an Ethereum wallet to settle this.');
    const can = await canSettle({ c: chainOf(), dep, slot, rec, from: h().address(), sel: S.sel });
    if (!can.ok) throw said(can.why);
    settleSent(pub, rec.box, await settle({ c: chainOf(), slot, rec, host: h(), sel: S.sel }));   // the exit stays listed until its payout is seen to be out (checkSettles)
    say('');
  });
  const settleText = (rec) => (settling(rec) ? 'Settle sent. Waiting for Ethereum to confirm it.' : rec.settle.failed ? 'The last settle did not go through. This exit is kept: SETTLE tries it again.'
    : 'The settle has not confirmed yet. If your wallet no longer shows it, SETTLE sends it again.');
  const dropExit = (rec) => { if (!globalThis.confirm('Forget this exit here? Only do this once it has been paid. The box and its funds are not touched.')) return; writeExits(h().pub(), readExits(h().pub()).filter((x) => x.box !== rec.box)); look(); };
  // what an exit keeps back in the change note so its payout carries the block it was planned at (tide-lp.js planLeave), in the slot's own terms
  const heldText = (p) => (p?.held?.units > 0n ? `${valText(p.held.units)} stays in your pool balance (${p.held.units} units), so your key alone can find this exit again on any device.` : '');
  const planAmount = (p) => (p.kind === 'lp' ? `${sigText(p.minOut, 18)} LP` : p.kind === 'eth' ? `${sigText(p.minOut, 18, 4)} ETH` : `${amountText(p.minOut, main?.tokenDecimals ?? 8, 2)} ${main?.tokenSymbol || ''}`);

  // ---- the page -----------------------------------------------------------------------------------------------------------------------------
  const sea = el('div', { class: 'td-sea' });
  sea.innerHTML = '<svg class="td-wave" viewBox="0 0 1200 46" preserveAspectRatio="none" aria-hidden="true"><path d="M0 22 C100 6 200 38 300 22 S500 6 600 22 S800 38 900 22 S1100 6 1200 22 V46 H0 Z" fill="#fff" stroke="#0a0a0a" stroke-width="2"/></svg>'.repeat(2);
  const hd = { tag: '// FILE.007 :: TIDE POOL', before: 'THE ', nb: 'QUANTUM-RESISTANT', after: ' PRIVACY POOL FOR LPs.', ...(head || {}) };
  sea.prepend(el('h2', {}, el('span', {}, hd.tag), hd.before, el('b', { class: 'td-nb' }, hd.nb), hd.after));
  const body = el('div', { class: 'td-in' });
  root.replaceChildren(sea, body);
  const posBox = el('div'), tabs = el('div', { class: 'tl-tabs', role: 'tablist' }), joinPane = el('div', { class: 'tl-pane' }), leavePane = el('div', { class: 'tl-pane' }), exitsBox = el('div'), sayP = el('p', { class: 'td-say', role: 'status' });
  const statsBox = el('div', { class: 'tl-stats' }), migBtn = el('button', { type: 'button', class: 'tl-mig td-btn alt' }, 'Coming from the V1 pool or farm? Move in one click'), readP = el('p', { class: 'tl-warn', role: 'status' }), lunaBox = el('div', { class: 'tl-luna', 'data-luna-wait': '' }), waitBox = el('div'), waits = mountWait(waitBox, { kinds: ['join', 'exit', 'send'], slot: main?.id ?? null });
  const amtIn = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': 'Amount to pay', placeholder: '0.0' });
  amtIn.addEventListener('input', () => { S.amount = amtIn.value; requote(); });
  const amtLabel = el('small', { class: 'td-small' }, 'AMOUNT');
  const toIn = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Pay out to (leave empty for your connected account)', placeholder: 'your connected account' });
  toIn.addEventListener('input', () => { S.to = toIn.value; clearTimeout(toIn.__t); toIn.__t = setTimeout(replan, 400); });
  const toSend = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Tide Pool address to send to', placeholder: 'tacit2:…' });
  const findIn = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Addresses your exits may have paid out to', placeholder: '0x…' });
  findIn.addEventListener('input', () => { S.findTo = findIn.value; });
  toSend.addEventListener('input', () => { S.sendTo = toSend.value; paint(); });
  const sendPane = el('div', { class: 'tl-pane' }), sendBox = el('div'), addrBox = el('div'), refundBox = el('div');
  const quoteBox = el('div'), planBox = el('div'), joinBtn = el('button', { type: 'button', class: 'td-go' }, 'ENTER THE POOL'), leaveBtn = el('button', { type: 'button', class: 'td-go' }, 'EXIT THE POOL');
  joinBtn.addEventListener('click', () => (h().pub() ? doJoin() : h().signIn())); leaveBtn.addEventListener('click', () => (!h().pub() ? h().signIn() : !opened() ? openPos() : doLeave()));
  // the move from V1 is the migration panel's (tide.js): this link opens it, and shows only while it has something to move or to finish
  migBtn.addEventListener('click', () => { if (!openMove()) say('There is nothing to move from V1.'); });
  document.addEventListener('tide-move', () => paint());
  document.addEventListener('tide-wait', (e) => { paint(); if (e.detail?.stage === 'done') { look(); setTimeout(() => look(), 6000); } });
  const radio = (name, value, label, get, set) => { const i = el('input', { type: 'radio', name: `tl-${name}`, value }); i.addEventListener('change', () => { set(value); }); i.checked = get() === value; return el('label', {}, i, el('span', {}, label)); };
  const tabBtn = (id, t) => { const b = el('button', { type: 'button', role: 'tab', 'aria-pressed': String(S.tab === id) }, t); b.addEventListener('click', () => { S.tab = id; if (id === 'leave') replan(); paint(); }); return b; };
  const payName = main ? main.tokenSymbol : 'SPX';
  const pickPay = (v) => { S.pay = v; S.amount = ''; amtIn.value = ''; requote(); };
  const lpRadio = radio('pay', 'lp', `I already have ${main?.name || 'SPX/ETH'} LP`, () => S.pay, pickPay);
  const ethRadio = radio('pay', 'eth', 'ETH', () => S.pay, pickPay), tokRadio = radio('pay', 'token', payName, () => S.pay, pickPay);
  const payFs = el('fieldset', {}, el('legend', {}, 'PAY WITH'), ethRadio, tokRadio, lpRadio);
  const kindFs = el('fieldset', {}, el('legend', {}, 'GET PAID IN'), radio('kind', 'eth', 'ETH', () => S.kind, (v) => { S.kind = v; replan(); }), radio('kind', 'token', payName, () => S.kind, (v) => { S.kind = v; replan(); }), radio('kind', 'lp', `as ${main?.name || 'SPX/ETH'} LP`, () => S.kind, (v) => { S.kind = v; replan(); }));
  const pctRow = el('div', { class: 'tl-pct' }, ...[25, 50, 100].map((p) => { const b = el('button', { type: 'button', class: 'td-btn alt' }, `${p}%`); b.addEventListener('click', () => { S.pct = p; replan(); paint(); }); return b; }));
  const holdP = el('p', { class: 'tl-hold' });
  const pctRow2 = el('div', { class: 'tl-pct' }, ...[25, 50, 100].map((p) => { const b = el('button', { type: 'button', class: 'td-btn alt' }, `${p}%`); b.addEventListener('click', () => { S.pct = p; paint(); }); return b; }));
  const sendBtn = el('button', { type: 'button', class: 'td-go' }, 'SEND PRIVATELY'), addrBtn = el('button', { type: 'button', class: 'td-btn alt' }, 'SHOW MY POOL ADDRESS');
  sendBtn.addEventListener('click', () => (!h().pub() ? h().signIn() : !opened() ? openPos() : doSend())); addrBtn.addEventListener('click', () => (h().pub() ? showAddress() : h().signIn()));
  sendPane.append(el('label', {}, el('small', { class: 'td-small' }, 'SEND TO'), toSend), el('div', {}, el('small', { class: 'td-small' }, 'HOW MUCH'), pctRow2), sendBox, sendBtn,
    el('p', { class: 'td-small' }, 'A send stays inside the pool: nothing in between shows on Ethereum. It needs the other person\'s Tide Pool address.'), addrBox, addrBtn);
  joinPane.append(payFs, el('label', {}, amtLabel, amtIn), holdP, quoteBox, joinBtn);
  leavePane.append(kindFs, el('div', {}, el('small', { class: 'td-small' }, 'HOW MUCH'), pctRow), el('details', { class: 'tl-more' }, el('summary', {}, 'Pay out to another address'), el('label', {}, el('small', { class: 'td-small' }, 'PAY OUT TO'), toIn)), planBox, leaveBtn,
    el('p', { class: 'td-small' }, 'Two steps: a private exit, then one transaction to collect it.'));
  body.append(el('p', { class: 'tl-lead' }, lead || 'Private liquidity that pays you on every spend and exit.'), migBtn, readP, statsBox, posBox, lunaBox, waitBox, tabs, joinPane, leavePane, sendPane, exitsBox, refundBox, sayP,
    el('p', { class: 'td-small' }, 'Deposits and exits show on Ethereum between ordinary accounts. What happens in between is hidden on chain.'));

  function paint() {
    const signed = !!h().pub();
    waits.setPub(h().pub());
    readP.textContent = S.readFail ? 'The pool could not be reached just now. This page keeps trying.' : ''; readP.hidden = !S.readFail;
    const inbound = signed && main ? arriving() : 0n;
    const inTok = inbound > 0n && S.uw ? inbound * S.uw.token / SAMPLE : 0n, inEth = inbound > 0n && S.uw ? inbound * S.uw.eth / SAMPLE : 0n;
    const arrivingLine = () => el('p', { class: 'tl-arr' }, el('i', { 'aria-hidden': 'true' }), `${S.uw ? `≈ ${tokenText(inTok, main)} ${main.tokenSymbol} + ${sigText(inEth, 18, 3)} ETH` : valText(inbound)} arriving with the next block.`);
    const mainPos = S.pos?.find((p) => p.slot.id === main?.id) || null;
    const posCard = (p) => {
      const add = p.slot.id === main?.id && inbound > 0n, tok = (p.worth?.token || 0n) + (add ? inTok : 0n), eth = (p.worth?.eth || 0n) + (add ? inEth : 0n);
      return el('div', { class: `tl-pos${add ? ' tl-pos-in' : ''}` }, el('small', {}, `YOUR ${p.slot.name.toUpperCase()} POSITION`),
        el('strong', {}, p.worth ? `≈ ${tokenText(tok, p.slot)} ${p.slot.tokenSymbol} + ${sigText(eth, 18, 3)} ETH` : `≈ ${sigText(p.lp, 18)} LP`),
        add ? arrivingLine() : null,
        el('em', {}, `${p.worth ? `≈ ${sigText(p.lp, 18)} LP underneath${add ? ' now' : ''}. ` : ''}Moves with the price.`));
    };
    const arrivingCard = () => el('div', { class: 'tl-pos tl-pos-in' }, el('small', {}, `YOUR ${main.name.toUpperCase()} POSITION`),
      el('strong', {}, S.uw ? `≈ ${tokenText(inTok, main)} ${main.tokenSymbol} + ${sigText(inEth, 18, 3)} ETH` : valText(inbound)), arrivingLine());
    posBox.replaceChildren(...(!signed ? []
      : S.pos == null ? [inbound > 0n ? arrivingCard() : null, el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: () => act(async () => { await walletNow(); }) }, 'SHOW MY POSITION')].filter(Boolean)
      : S.pos.length || inbound > 0n ? [...S.pos.map(posCard), ...(inbound > 0n && !mainPos ? [arrivingCard()] : [])]
      : [el('p', { class: 'td-small' }, 'You hold nothing in the pool yet.')]));
    const pct = (x) => (x < 0.001 ? '<0.1%' : `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`);
    const lastText = (d) => (d >= 1.5 ? `${Math.round(d)} days` : d >= 0.75 ? 'day' : `${Math.max(1, Math.round(d * 24))} hours`);
    statsBox.replaceChildren(
      el('div', { class: 'tl-stat tl-apr' }, el('small', {}, 'YIELD, A YEAR'), el('strong', {}, S.yld ? `≈ ${pct(S.yld.apr + (S.rule?.apr || 0))} APR` : 'Reading the yield…'),
        S.yld ? el('em', {}, `${venue[0].toUpperCase()}${venue.slice(1)}'s swap fees over the last ${lastText(S.yld.days)}${S.rule ? `, plus ${pct(S.rule.apr)} from the pool's rules` : ''}.`) : ''),
      el('p', { class: 'td-small tl-total' }, el('small', {}, 'IN THE POOL'), ' ', el('b', {}, !main || !S.total ? '…' : S.total.units > 0n ? `≈ ${tokenText(S.total.worth.token, main)} ${main.tokenSymbol} + ${sigText(S.total.worth.eth, 18, 3)} ETH` : 'Nothing yet')));
    const mv = moveState();
    migBtn.hidden = !(mv && (mv.sources > 0 || mv.left > 0 || mv.started));
    const canLeave = !!main?.exitBoxes, canZap = !!main?.zap;   // a flow whose contract is not set for the slot is not offered
    if (S.tab === 'leave' && !canLeave) S.tab = 'join';
    tabs.replaceChildren(tabBtn('join', 'ENTER'), ...(canLeave ? [tabBtn('leave', 'EXIT')] : []), tabBtn('send', 'SEND'));
    joinPane.hidden = S.tab !== 'join'; leavePane.hidden = S.tab !== 'leave'; sendPane.hidden = S.tab !== 'send';
    ethRadio.hidden = !canZap; tokRadio.hidden = !canZap || !main?.token;
    if (!canZap && S.lpLive && S.pay !== 'lp') S.pay = 'lp';
    // join
    const lpMode = S.pay === 'lp';
    lpRadio.hidden = !S.lpLive;
    amtLabel.textContent = lpMode ? 'LIQUIDITY TOKENS TO DEPOSIT' : 'AMOUNT';
    amtIn.placeholder = lpMode && S.hold ? sigText(S.hold.take, 18) : '0.0';
    amtIn.setAttribute('aria-label', lpMode ? 'Liquidity tokens to deposit' : 'Amount to pay');
    const amt = main && !lpMode ? parseUnits(S.amount, S.pay === 'eth' ? 18 : main.tokenDecimals) : null, q = S.quote;
    // a deposit paid in the token is weighed in ETH at the pool's reserves now (S.uw, the worth of a sample), so the thin pool's warning covers either side
    const ethWorth = (a) => (S.pay === 'eth' ? a : S.uw && S.uw.token > 0n ? a * S.uw.eth / S.uw.token : 0n);
    const warns = main && amt ? joinWarnings(main, ethWorth(amt), S.pay) : [];
    const units = lpMode ? lpUnits() : 0n, take = lpMode && S.lpLive ? units * S.lpLive.per : 0n;
    const typedLp = lpMode && S.amount.trim() ? parseUnits(S.amount, 18) : null;
    holdP.textContent = lpMode ? (!signed ? 'Sign in to see the liquidity tokens you hold.' : S.hold ? `You hold ${sigText(S.hold.balance, 18)} LP: ${S.hold.units} whole unit${S.hold.units === 1n ? '' : 's'}.` : '') : '';
    quoteBox.replaceChildren(...[
      !lpMode && q ? el('div', { class: 'td-side to' }, el('small', {}, 'YOU GET, AT LEAST'), el('strong', {}, q.worth ? `≈ ${tokenText(q.worth.token, main)} ${main.tokenSymbol} + ${sigText(q.worth.eth, 18, 3)} ETH in the pool` : `≈ ${sigText(q.receive, 18)} LP`),
        el('em', {}, `${q.worth ? `≈ ${sigText(q.receive, 18)} LP. ` : ''}Price limit ${Number(q.bps) / 100}%: past it, nothing is deposited and only gas is spent. Change comes back to your wallet.`)) : null,
      lpMode && take > 0n && !lpOver() ? el('div', { class: 'td-side to' }, el('small', {}, 'YOU DEPOSIT, EXACTLY'), el('strong', {}, `${sigText(take, 18)} LP`),
        el('em', {}, `No swap and no price. ${S.hold && S.hold.balance > take && !S.amount.trim() ? `${sigText(S.hold.balance - take, 18)} LP, under one unit, stays in your wallet.` : ''}`.trim())) : null,
      lpMode && signed && S.hold && S.hold.units === 0n ? el('p', { class: 'tl-warn' }, 'You hold less than one unit of the pool, so there is nothing to deposit.') : null,
      lpMode && lpOver() ? el('p', { class: 'tl-warn' }, `You hold less than that. The most you can deposit is ${sigText(S.hold.take, 18)} LP.`) : null,
      S.amount.trim() && (lpMode ? typedLp == null : amt == null) ? el('p', { class: 'tl-warn' }, `Enter a number like 0.1, with at most ${lpMode ? 18 : S.pay === 'eth' ? 18 : main?.tokenDecimals ?? 8} decimals.`) : null,
      S.qErr ? el('p', { class: 'tl-warn' }, S.qErr) : null,
      ...warns.map((t) => el('p', { class: 'tl-warn' }, t)),
    ].filter(Boolean));
    const canJoin = canZap || !!S.lpLive;
    joinBtn.disabled = S.busy || !canJoin || (signed && (lpMode ? units <= 0n || lpOver() : !q));
    joinBtn.textContent = !canJoin ? 'ENTRY OPENS SOON' : S.busy ? 'WORKING…' : !signed ? 'SIGN IN TO ENTER' : lpMode ? 'ENTER WITH MY LP' : 'ENTER THE POOL';
    // send
    const sUnits = S.max > 0n ? shareOf(S.max, S.pct) : 0n;
    sendBox.replaceChildren(...[
      signed && !opened() ? el('p', { class: 'td-small' }, 'Open your position first: one signature shows what you hold, then choose how much to send.') : null,
      signed && S.max > 0n ? el('div', { class: 'td-side to' }, el('small', {}, 'YOU SEND'), el('strong', {}, valText(sUnits)), el('em', {}, `${S.uw ? `≈ ${lpText(sUnits)} LP. ` : ''}The leader takes a small fee from your private balance.`)) : null,
      signed && S.pos && S.max <= 0n ? el('p', { class: 'td-small' }, 'You have nothing to send yet.') : null,
    ].filter(Boolean));
    sendBtn.disabled = S.busy || (signed && opened() && (sUnits <= 0n || !S.sendTo.trim()));
    sendBtn.textContent = S.busy ? 'WORKING…' : !signed ? 'SIGN IN TO SEND' : !opened() ? 'OPEN MY POSITION' : 'SEND PRIVATELY';
    addrBox.replaceChildren(...(S.addr ? [el('p', { class: 'td-small' }, 'YOUR POOL ADDRESS'), el('code', { class: 'tl-addr' }, S.addr), el('p', { class: 'td-small' }, 'Share it so others can send to you inside the pool. Showing it tells the pool\'s node this address.')] : []));
    addrBtn.hidden = !!S.addr || !signed; addrBtn.disabled = S.busy;
    // deposits sent from this account that no block has taken in yet: once one is an hour old it is shown, and once it may go back it can
    const nowSecs = Math.floor(Date.now() / 1000);
    const waiting = S.refunds.filter((r) => r.now || (r.madeAt && nowSecs - r.madeAt > 3600));
    refundBox.replaceChildren(...(waiting.length ? [el('div', { class: 'td-boxes' }, el('small', {}, 'YOUR DEPOSITS WAITING'), el('ul', {}, ...waiting.map((r) => el('li', {},
      el('div', {}, el('b', {}, valText(r.units)), r.now ? ' was not taken in by a block. Send it back to your wallet.' : ` is waiting for a block. If none takes it, it can go back to your wallet from ${new Date(r.at * 1000).toLocaleDateString()}.`),
      r.now ? el('div', { class: 'td-acts' }, el('button', { type: 'button', class: 'td-btn', disabled: S.busy, onclick: () => doReclaim(r) }, 'SEND IT BACK TO MY WALLET')) : null))))] : []));
    // leave
    const p = S.plan;
    planBox.replaceChildren(...[
      signed && !opened() ? el('p', { class: 'td-small' }, 'Open your position first: one signature shows what you hold, then choose how much to take out.') : null,
      S.max <= 0n && signed && S.pos ? el('p', { class: 'td-small' }, 'Nothing to take out yet.') : null,
      p ? el('div', { class: 'td-side to' }, el('small', {}, 'YOU GET, AT LEAST'), el('strong', {}, planAmount(p)),
        el('em', {}, `Price limit ${Number(p.bps) / 100}%. Paid to ${shortAddr(p.terms.recipient)}${p.kind === 'lp' ? '.' : `. Settle before ${new Date(Number(p.terms.deadline) * 1000).toLocaleTimeString()}; after that it pays as LP.`}`)) : null,
      p && heldText(p) ? el('p', { class: 'tl-held' }, heldText(p)) : null,
      S.pErr ? el('p', { class: 'tl-warn' }, S.pErr) : null,
    ].filter(Boolean));
    leaveBtn.disabled = S.busy || (signed && opened() && !p);
    leaveBtn.textContent = S.busy ? 'WORKING…' : !signed ? 'SIGN IN TO EXIT' : !opened() ? 'OPEN MY POSITION' : 'EXIT THE POOL';
    // exits in flight
    const rows = S.exits.map((rec) => {
      const t = exitTerms(rec), late = BigInt(Math.floor(Date.now() / 1000)) > t.deadline;
      const slot = slots[rec.slot] || main, pays = t.kind === KIND.eth ? `at least ${sigText(t.minOut, 18, 4)} ETH` : t.kind === KIND.token ? `at least ${tokenText(t.minOut, slot)} ${slot.tokenSymbol}` : `${valText(rec.paid)} as LP`;
      return el('li', {}, el('div', {}, el('b', {}, `Exit: ${late && t.kind !== KIND.lp ? `${valText(rec.paid)} as LP` : pays}`), ` to ${shortAddr(t.recipient)}${late && t.kind !== KIND.lp ? ' (past its deadline, it now pays as LP)' : ''}`, fromKey(rec) ? null : el('span', { class: 'tl-tag', title: 'Made before exits could be found from the key: its terms are only in this browser. Settle it here.' }, 'kept only in this browser'), el('em', {}, `box ${shortAddr(rec.box)}`), rec.settle ? el('p', { class: 'td-small' }, settleText(rec)) : null),
        el('div', { class: 'td-acts' }, el('button', { type: 'button', class: 'td-btn', disabled: S.busy || settling(rec), onclick: () => doSettle(rec) }, 'SETTLE'), el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: () => dropExit(rec) }, 'FORGET')));
    });
    const old = S.exits.filter((x) => !fromKey(x)).length;
    findIn.value !== S.findTo && (findIn.value = S.findTo);
    exitsBox.replaceChildren(...[
      rows.length ? el('div', { class: 'td-boxes' }, el('small', {}, 'YOUR EXITS'), el('ul', {}, ...rows),
        el('p', { class: 'td-small' }, 'SETTLE pays an exit out once its block has landed.'),
        old ? el('p', { class: 'td-small' }, `${old === 1 ? 'One exit is' : `${old} exits are`} kept only in this browser: made before exits could be found from your key. Settle ${old === 1 ? 'it' : 'them'} from this browser.`) : null) : null,
      signed && opened() ? el('details', { class: 'td-boxes tl-more', open: !!(S.findOpen || S.unmatched.length), ontoggle: (e) => { S.findOpen = e.currentTarget.open; } }, el('summary', {}, 'Exits made on another device?'),
        el('p', { class: 'td-small' }, 'Your exits are found again from your key and Ethereum alone, with nothing kept here.'),
        S.unmatched.length ? el('p', { class: 'td-small' }, `${S.unmatched.length === 1 ? 'One unpaid exit' : `${S.unmatched.length} unpaid exits`} in the blocks you spent in did not match your connected account. If you paid an exit to an address you typed, enter it and search again. Other people's exits in the same blocks show up here too.`) : null,
        S.unmatched.length ? el('label', {}, el('small', { class: 'td-small' }, 'PAID OUT TO (ONE OR MORE ADDRESSES)'), findIn) : null,
        el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: doFind }, S.unmatched.length ? 'SEARCH AGAIN' : 'FIND MY EXITS')) : null,
    ].filter(Boolean));
    sayP.textContent = S.msg;
  }
  // an amount handed over by the front page's Deposit card (`?enter=<amount>&with=eth|token`): the Enter form opens with it typed and quoted. Nothing is
  // signed or sent by it; it is read once, then taken off the address so a reload starts empty.
  try {
    const loc = globalThis.location, q = new URLSearchParams(loc?.search || ''), a = q.get('enter') || '';
    if (q.has('enter')) {
      if (main?.zap && /^\d{1,12}(\.\d{1,18})?$/.test(a) && Number(a) > 0) {
        S.pay = q.get('with') === 'token' && main.token ? 'token' : 'eth';
        for (const l of [ethRadio, tokRadio, lpRadio]) { const i = l.querySelector('input'); i.checked = i.value === S.pay; }
        S.amount = a; amtIn.value = a; requote();
      }
      q.delete('enter'); q.delete('with');
      const rest = q.toString();
      globalThis.history?.replaceState?.(globalThis.history.state, '', `${loc.pathname}${rest ? `?${rest}` : ''}${loc.hash || ''}`);
    }
  } catch { /* an address that cannot be read: the form opens empty */ }
  paint(); look();
  setInterval(() => { if (!document.hidden && !S.busy) look(); }, READ_EVERY).unref?.();
  return m;
}
