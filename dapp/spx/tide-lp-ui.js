// The Tide Pool's Join and Leave panel on the SPX page (dapp/spx/tide-lp.js holds the logic; dapp/spx/tide.js the deployment, the wallet and the move from V1).
// Opened by front/main.js only once the Tide Pool is on chain. Every read that names the reader's account or amounts goes through the private route (tide.js `chainOf`).
// A page shows one slot, SPX/ETH unless it names another (`slot`): the others are built the same way and have pages of their own.
import { TIDE, TIDE_ASSETS, depositRoom, chainOf, loadWallet, ensureStyle, selectors, deployed, sigText, amountText, plainError, askYes, el, mountWait, followSpend, readPoolState, lunaShow, refundsOf, openMove, moveState, lunaStop, readInbox, isInbox, completeInto, takeOutBox, unitsFor, nodePreflight, nodeGet, unitWorth, exitQuote, exitSubmit, exitStatus, txUrl } from '/spx/tide.js?cb=6e0af452';
import { slotsOf, shown, onceReader, quoteJoin, join, joinLp, swapFeeApr, ruleApr, poolTotal, lpWorth, sendPrivate, unitsForToken, quoteAt, refBlock, screenPoolAddress, lpZapLive, lpHolding, planLeave, leave, exitRecord, REF_MOD, readExits, writeExits, exitTerms, canSettle, settle, recoverExits, logsOf, fromKey, nextSaltIndex, positions, lpPerUnitOf, joinWarnings, parseUnits, shareOf, askText, stateText, ensureMainnet, KIND, UNIT, PERMIT2, EXIT_RELAYS, creditOf } from '/spx/tide-lp.js?cb=699770c1';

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
.tide.tide-lp .tl-pct button[aria-pressed="true"] { box-shadow: inset 0 0 0 1px currentColor; }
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
.tide.tide-lp .tl-pos .tl-more > summary { color: inherit; }
.tide.tide-lp .tl-more[open] > summary { margin-bottom: 8px; }
@media (max-width: 480px) { .tide.tide-lp .tl-tabs button { padding: 10px 4px; letter-spacing: .06em; } }
@media (max-width: 480px) { .tide.tide-lp fieldset { gap: 8px 10px; } }      /* the three choices on one row at 390px with a four-letter token too (PEPE's third went to a row of its own) */
/* A box with nothing in it takes no room. Each empty one still took the panel's gap: 28px of blank between the amount and the button, as much under the button, 14px over the tabs. */
.tide.tide-lp .td-in > div:not([class]):empty, .tide.tide-lp .tl-pane > div:not([class]):empty, .tide.tide-lp .tl-pane > .tl-hold:empty { display: none; }
/* On a phone the page's own heading and first line stand right over the panel and say what its strip says, so the strip is kept for a screen reader's outline and not drawn:
   the amount field comes up into the first screen. */
@media (max-width: 759px) { .tide.tide-lp .td-sea { position: absolute; width: 1px; height: 1px; min-height: 0; overflow: hidden; clip-path: inset(50%); border: 0; } }
.tide.tide-lp .tl-tabs button { position: relative; }
.tide.tide-lp .tl-tabs button[data-new]::after { content: ''; position: absolute; top: 4px; right: 4px; width: 6px; height: 6px; border-radius: 50%; background: var(--magenta); }
.tide.tide-lp details.td-boxes:not([open]) { padding: 0; background: none; border: 0; }
`;

const READ_EVERY = 60e3, LP_AGAIN = 1500;
const SLIVER_WEI = 10n ** 15n;   // the token rate is quoted for the units whose ETH side is this much
const SAMPLE = 10n ** 12n;   // value units the worth of one unit is read for (lpWorth of a sample), so a few units still show their tokens
const slotShown = (slots) => shown(slots)[0] || null;
const say2 = (e, what = 'send') => plainError(e, what);
const shortAddr = (a) => `${String(a).slice(0, 6)}…${String(a).slice(-4)}`;
const said = (message) => Object.assign(new Error(message), { said: true });
const roundUp = (x) => { const d = String(x).length; if (d <= 2) return x; const s = 10n ** BigInt(d - 2); return (x + s - 1n) / s * s; };   // two figures, never down
// the leader's fee for a deposit and for a spend of a slot, in value units, as its node's `/fee` says it: shown before anything is signed (the confirmation gives the
// figure that is signed). A pool nothing is in yet has no rate: a share is a unit.
const feesOf = (r, id) => {
  const a = r?.ok ? (r.json?.assets || []).find((x) => Number(x.asset) === Number(id)) : null;
  if (!a) return null;
  try {
    const pool = BigInt(a.pool || 0), shares = BigInt(a.shares || 0), units = (n) => (n == null ? null : shares > 0n && pool > 0n ? BigInt(n) * pool / shares : BigInt(n));
    return { pool, deposit: units(a.depositFee), spend: units(a.fee ?? a.leastFee) };
  } catch { return null; }
};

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
  // a reader thinks in the slot's token, so both forms open on it wherever the zap can take it in and pay it out
  const byToken = !!main?.zap && !!main?.token;
  const S = { tab: 'join', pay: byToken ? 'token' : 'eth', amount: '', pct: 100, leaveShare: true, relayAt: null, relaySays: {}, payPct: null, wal: null, kind: byToken ? 'token' : 'eth', leaveAmt: '', tk: null, heldOpen: false, to: '', quote: null, qErr: '', plan: null, pErr: '', planning: false, pos: null, exits: [], busy: false, msg: '', max: 0n, sel: null, d: null, chip: '', lpLive: null, hold: null, holdErr: false, acct: '', sendTo: '', addr: '', unmatched: [], findTo: '', refunds: [], refundsAt: 0, yld: null, rule: null, yAt: 0, total: null, uw: null, sendPct: null, sendAmt: '', sq: null, sErr: '', tokPos: null, exitLink: '', inbox: null, inboxAt: 0, inErr: '', fees: null, lastFee: null, minIn: null, yErr: false, reading: false, who: null };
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
  // value units as the slot's token alone, what a holder thinks in: the zap's exit price, as if the ETH side of a share were swapped into the token too (S.tk, read for a sliver of the
  // pool in lookTotal). The pair's two sides stand in until that is read, and the LP figure until the reserves are.
  const inTok1 = (units) => (S.tk?.units > 0n ? BigInt(units || 0) * S.tk.base / S.tk.units : null);
  // a token figure to read: the slot's usual places, and "under 0.01" where those would round a real amount to nothing
  const approx = (base) => {
    const t = tokenText(base, main), places = main.tokenPlaces ?? (main.tokenDecimals > 8 ? 0 : 2);
    return t === '0' && base > 0n ? `under ${places ? `0.${'0'.repeat(places - 1)}1` : '1'} ${main.tokenSymbol}` : `≈ ${t} ${main.tokenSymbol}`;
  };
  // `early`: for what the page draws as it opens (the position, what is arriving): the kept rate stands in, and '' is said while no rate is in yet
  const valText = (units, { early = false } = {}) => {
    const u = BigInt(units || 0), t = main ? (early ? drawnTok(u) : inTok1(u)) : null;
    if (t != null) return approx(t);
    if (early && rateComing()) return '';
    if (!S.uw || !main) return `≈ ${lpText(u)} LP`;
    return `≈ ${tokenText(u * S.uw.token / SAMPLE, main)} ${main.tokenSymbol} + ${sigText(u * S.uw.eth / SAMPLE, 18, 3)} ETH`;
  };
  // the keys are opened (one signature) before an exit or a send can be sized: the button that needs them opens them
  const opened = () => S.pos != null;
  // the receiving address: a TideBoxes box of the slot, which its zap turns into the pool's LP
  const canReceive = !!main?.zap && !!main.token && !!TIDE.boxes;
  const lpToken = `${main?.name} ${main?.kindOfPair === 'precision' ? 'Precision pool' : 'Uniswap V2'} LP`;
  const canSize = !!main?.zap && !!main?.token;   // the zap can say what an exit to the token pays, so a send can be sized in it
  // What a figure is drawn in before this visit's rate is read: the rate this browser read last (a public number, kept by pool and slot for RATE_KEEP), so the page opens on the
  // token figure and not on LP shares or the pair's two sides that turn into it a moment later. For drawing only: what is typed, sized or confirmed is read at this visit's rate (inTok1).
  const RATE_KEEP = 6 * 3600e3, rateKey = main ? `tacit-tide-rate:${String(dep.chain || '').toLowerCase()}:${main.id}` : '';
  const keptRate = (() => {
    try {
      const k = JSON.parse(globalThis.localStorage.getItem(rateKey) || 'null'), age = Date.now() - Number(k?.at);
      if (!(age >= 0 && age < RATE_KEEP) || !/^\d+$/.test(String(k.units)) || !/^\d+$/.test(String(k.base))) return null;
      const r = { units: BigInt(k.units), base: BigInt(k.base) };
      return r.units > 0n && r.base > 0n ? r : null;
    } catch { return null; }   // no storage here, or not ours: it is read
  })();
  const keepRate = () => { try { if (S.tk) globalThis.localStorage.setItem(rateKey, JSON.stringify({ units: String(S.tk.units), base: String(S.tk.base), at: Date.now() })); } catch { /* no storage here */ } };
  const drawnTok = (units) => { const r = S.tk || (S.tkRead ? null : keptRate); return r?.units > 0n ? BigInt(units || 0) * r.base / r.units : null; };
  // this visit's rate is still on its way (not read yet, and not failed): a figure in LP or as the pair would be replaced a moment later, so none is drawn until it is in
  const rateComing = () => canSize && !S.tk && !S.tkRead;
  const openPos = () => act(async () => { await walletNow(); }).then(() => { if (S.tab === 'leave') replan(); });

  async function walletNow() {
    let r = h().root();
    if (!r && h().canResign()) { say('Sign once to open your Tide Pool keys.'); try { await h().resign({ onStep: (t) => say(/v2 wallet/i.test(t) ? `${t} The Tide Pool uses the Tacit v2 wallet, so your wallet may name it.` : t) }); } finally { say(''); } r = h().root(); }
    if (!r) throw said('This sign-in gives no Tide Pool keys. Sign in with an Ethereum wallet or a passkey.');
    return (await loadWallet(h())).forRoot(r);
  }
  // what the reader is asked before anything is proved or signed: the action, the exact amount, the bound, and (for a token) what the wallet will ask next
  const confirmSpend = (x) => { if (x.kind === 'unstake') return askYes(unstakeText(BigInt(x.amount)), { ok: 'Take it out' }); if (x.kind === 'deposit' && x.lands != null) S.lastLands = String(x.lands); S.lastFee = x.fee != null ? String(x.fee) : null; return askYes([
    x.send ? 'Send inside the Tide Pool. No Ethereum transaction: the leader takes it into a block.' : x.kind === 'send' ? 'Exit the Tide Pool. Your private balance goes to the payout box below.' : x.via ? 'Enter the Tide Pool with your LP.' : 'Enter the Tide Pool.',
    x.pay ? `You pay: ${S.payLine || x.pay}.` : '',
    x.kind === 'deposit' && BigInt(x.fee || 0) > 0n ? `The leader\u2019s fee, ${valText(x.fee)}, comes out of it${x.lands != null ? `: ${valText(x.lands)} lands in the pool` : ''}.` : '',
    x.note || '', x.more || '',
    x.via ? farmPays() : '',
    x.via && x.payAmount ? askText(x.via, sigText(BigInt(x.payAmount), 18), lpName()) : '',
    x.recipient ? `${x.send ? 'To' : 'Payout box'}: ${x.recipient}` : '',
  ].filter(Boolean).join('\n\n') + '\n\nContinue?'); };
  // LP staked in the old farm: only the staker's own account can take it out, so entering with it is two transactions, said before the first is asked for
  const unstakeText = (amount) => `Your LP is staked in the old ${main.name} farm, so entering takes two transactions.\n\n1. Take ${sigText(amount, 18)} LP out of the farm, into your wallet.\n2. Deposit it in the Tide Pool.\n\nWhat the farm owes you stays there for you to claim.\n\n${farmPays()}\n\nContinue?`;
  // LP in a wallet or in that farm is paid TAC every day (dapp/trade/lp-campaign.js), and LP put into the Tide Pool is too, for the account that put it in
  // (worker-relay/src/lib/points-tide.js): whoever is about to move some is told, and what ends it
  const farmPays = () => (main?.farm ? `It keeps earning the daily ${main.tokenSymbol} that LP in your wallet earns, for the account that deposits it, until it is paid out to that account. Claim on the Rewards page.` : '');
  const act = async (fn) => {
    if (S.busy) return;
    S.busy = true; say(''); paint();
    try { await fn(); } catch (e) { say(say2(e)); if (!waits.items().some((x) => !x.endedAt)) lunaStop(); }
    S.busy = false; S.payLine = ''; paint(); await look();
  };

  // ---- reads --------------------------------------------------------------------------------------------------------------------------------
  // what is on the panel belongs to one sign-in: a lock, a sign-out or another wallet clears it, so nothing of the last one is shown or acted on
  function switched() {
    const who = h().pub() || '';
    if (S.hold && S.hold.who !== (h().address() || '')) { S.hold = null; S.holdErr = false; }
    if (S.who && who !== S.who) {
      Object.assign(S, { wal: null, payPct: null, pos: null, max: 0n, parts: 0, tokPos: null, plan: null, pErr: '', planning: false, sq: null, sErr: '', sendAmt: '', sendPct: null, leaveAmt: '', leaveShare: true, relayAt: null, relaySays: {}, sendTo: '', to: '', addr: '', exits: [], exitLink: '', unmatched: [], findTo: '', findOpen: false, smallOpen: false, refunds: [], refundsAt: 0, inbox: null, inboxAt: 0, inErr: '', minIn: null, msg: '' });
      for (const i of [toSend, sendAmtIn, leaveAmtIn, toIn, findIn]) i.value = '';
      sSeq++; pSeq++; clearTimeout(sTimer);
    }
    S.who = who;
    // a plan names the account it pays: another account connected means another plan
    const acct = h().address() || '';
    if (S.planFor != null && S.planFor !== acct) { S.plan = null; S.planning = false; pSeq++; }
    S.planFor = acct;
  }
  // the least a payment to a receiving address should be: a sweep insists the relay's fee is under a tenth of it. In what a payer sends, with a tenth of room.
  const leastIn = async (tip) => {
    const units = (10n * tip + UNIT - 1n) / UNIT, { ref } = await refBlock(chainOf());
    const [token, eth] = await Promise.all([KIND.token, KIND.eth].map((kind) => quoteAt(chainOf(), main, units * UNIT, kind, ref, S.sel)));
    return { units, token: roundUp(token * 11n / 10n), eth: roundUp(eth * 11n / 10n) };
  };
  // the yield is a week of the pair's own history, read again every ten minutes. A page opened again within those ten minutes starts from the figure this browser read last (a public number,
  // kept under the pool's address and slot), as a page left open does. Only a whole reading is kept (both its parts; an empty pool has no rule part, kept as null): one that lost a part is read again on the next visit
  const YIELD_EVERY = 600e3, yieldKey = main ? `tacit-tide-apr:${String(dep.chain || '').toLowerCase()}:${main.id}` : '';
  const rate = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  function keptYield() {
    try {
      const k = JSON.parse(globalThis.localStorage.getItem(yieldKey) || 'null'), age = Date.now() - Number(k?.at);
      if (!(age >= 0 && age < YIELD_EVERY) || ![k.apr, k.days].every(rate) || !(k.rule === null || rate(k.rule))) return;
      S.yld = { apr: k.apr, days: k.days }; S.rule = k.rule === null ? null : { apr: k.rule }; S.yAt = Number(k.at);
    } catch { /* no storage here, or not ours: it is read */ }
  }
  const keepYield = () => { try { globalThis.localStorage.setItem(yieldKey, JSON.stringify({ apr: S.yld.apr, days: S.yld.days, rule: S.rule?.apr ?? null, at: S.yAt })); } catch { /* no storage here */ } };
  // the hero's own yield figure, written as soon as it is known
  const heroYield = () => { const hero = aprId && document.getElementById(aprId), apr = S.yld ? S.yld.apr + (S.rule?.apr || 0) : null; if (hero && apr != null) hero.textContent = apr < 0.001 ? '<0.1' : (apr * 100).toFixed(apr < 0.1 ? 1 : 0); };
  // what the whole pool holds, in the token, under the hero's yield: how much company a note has in there
  const heldId = aprId && aprId.replace(/-apr$/, '-held');
  const heroHeld = () => {
    const at = heldId && document.getElementById(heldId), units = S.total?.units;
    if (!at || units == null) return;
    const t = units > 0n ? inTok1(units) : 0n;
    if (t != null) at.textContent = t > 0n ? `≈${tokenText(t, main)}` : '0';
  };
  // for the page's own headline (the yield and total): the same numbers, once per look, when all of them are in, as a bubbling `tide-yield` event and as globalThis.__tideYield
  function headline() {
    try {
      const detail = { apr: S.yld ? S.yld.apr + (S.rule?.apr || 0) : null, swapApr: S.yld?.apr ?? null, ruleApr: S.rule?.apr ?? null, days: S.yld?.days ?? null, token: S.total?.worth.token ?? null, eth: S.total?.worth.eth ?? null, units: S.total?.units ?? null };
      globalThis.__tideYield = detail; document.dispatchEvent(new (document.defaultView?.CustomEvent || globalThis.CustomEvent)('tide-yield', { detail }));
    } catch { /* a headline that is not listening */ }
  }
  // One look at the pool: its parts are read side by side through one reader (nothing is asked twice), and each is drawn as it lands, so what the pool holds and what the reader holds never
  // wait on a week of history.
  async function look() {
    if (S.busy) return paint();
    switched();
    const who = h().pub() || '', acct = h().address() || '';
    S.acct = acct;
    try {
      S.sel ||= await selectors();
      S.d ||= await import('/vendor/tacit-deps.min.js');
      const c = onceReader(chainOf());
      if (main) nodeGet('/fee').then((r) => { const f = feesOf(r, main.id); if (f) { S.fees = f; paint(); } });   // not waited for: the reads below never wait on the node
      const parts = await Promise.allSettled([...(main ? [Promise.all([lookTotal(c), lookYield(c)]).then(headline)] : []), ...(main?.lpZap ? [lookLp(c)] : []), lookMine(), lookWallet(c), ...(h().pub() ? [tendExits(stillHere()).catch(() => {})] : [])]);
      S.readFail = parts.some((x) => x.status === 'rejected');
    } catch { S.readFail = true; }   // the pool (Ethereum or its node) did not answer: said under the state line, and gone once it does
    S.reading = false; S.tkRead = true;
    if ((h().pub() || '') !== who || (h().address() || '') !== acct) { switched(); return look(); }
    if (S.qErr && S.amount && S.pay !== 'lp') requote(true);   // a quote that could not be read is asked for again
    // an exit asked for before the balance or the account was here is planned now
    if (S.tab === 'leave' && !S.plan && !S.pErr && !S.planning && S.max > 0n && h().address() && (leaveTyped() ? leaveWant() > 0n : S.leaveShare)) replan();
    paint();
  }
  async function lookTotal(c) {
    // the unit's price and the pair's reserves, which both figures need: asked with the pool's own balance, not after it
    lpPerUnitOf(c, main, S.sel).catch(() => {}); lpWorth(c, dep, main, 1n, S.sel).catch(() => {});
    [S.total, S.uw] = await Promise.all([poolTotal({ c, dep, slot: main, sel: S.sel }).catch(() => null),
      lpPerUnitOf(c, main, S.sel).then((per) => lpWorth(c, dep, main, per * SAMPLE, S.sel)).catch(() => S.uw)]);
    if (S.uw?.eth > 0n) unitWorth[main.id] = { sample: SAMPLE, wei: 2n * S.uw.eth };   // for the wallet's cap on the fee (tide.js feeCap)
    // what the zap pays in the token for a sliver of the pool, its ETH side swapped too: the rate every amount here is read in. 0.001 ETH a side is small enough to move no price
    const sliver = canSize && S.uw?.eth > 0n ? SAMPLE * SLIVER_WEI / S.uw.eth : 0n;
    if (sliver > 0n) S.tk = await refBlock(c).then(({ ref }) => quoteAt(c, main, sliver * UNIT, KIND.token, ref, S.sel)).then((base) => (base > 0n ? { units: sliver, base } : S.tk)).catch(() => S.tk);
    S.tkRead = true; keepRate();
    heroHeld();
    paint();
  }
  async function lookYield(c) {
    if (Date.now() - S.yAt <= YIELD_EVERY) return;
    S.yAt = Date.now();
    const [y, r] = await Promise.all([swapFeeApr({ c, slot: main, sel: S.sel }).catch(() => null), ruleApr({ c, dep, slot: main, sel: S.sel }).catch(() => null)]);
    if (y) { S.yld = y; S.rule = r; if (r || S.total?.units === 0n) keepYield(); } else S.yAt = 0;   // not read: asked again on the next look
    S.yErr = !S.yld;
    heroYield(); paint();
  }
  // The LP the connected account can enter with. The deposit zap's wiring is fixed in its code, so once Ethereum has confirmed it a later read that fails does not take the choice away
  // (joinLp checks it again before anything is signed). A balance that cannot be read is asked for again a few times before the panel says so, and a figure is only ever the account's own.
  let lpSeq = 0, lpTimer = null;
  async function lookLp(c, left = 2) {
    const who = h().address() || '', seq = ++lpSeq;
    clearTimeout(lpTimer);
    S.lpLive ||= await lpZapLive(c, dep, main, S.sel);
    const got = S.lpLive && who ? await lpHolding(c, main, who, S.lpLive.per, S.sel).catch(() => null) : null;
    if (seq !== lpSeq || (h().address() || '') !== who) return;
    if (got) S.hold = { who, ...got };
    const missed = !S.lpLive || (!!who && !got);
    if (missed && left > 0) lpTimer = setTimeout(() => lookLp(onceReader(chainOf()), left - 1), LP_AGAIN);
    S.holdErr = missed && left <= 0 && !!S.lpLive && !S.hold;
    paint();
  }
  const relook = () => { S.holdErr = false; paint(); return lookLp(onceReader(chainOf())); };
  // the connected account's own balances, so nothing has to be looked up elsewhere before an amount is typed (read through the page's private route like the rest).
  // The gas price is for what a percent button keeps back of ETH.
  async function lookWallet(c) {
    const who = h().address();
    if (!who || !main?.zap) { S.wal = null; return; }
    const read = (p) => p.then((x) => (x == null || x === '0x' ? null : BigInt(x))).catch(() => null);
    const [eth, token, price] = await Promise.all([
      read(Promise.resolve().then(() => c.rpc('eth_getBalance', [who, 'latest']))),
      main.token ? read(Promise.resolve().then(() => c.read(main.token, `0x${S.sel.balanceOf}${who.slice(2).toLowerCase().padStart(64, '0')}`))) : null,
      read(Promise.resolve().then(() => c.rpc('eth_gasPrice', []))),
    ]);
    if (h().address() !== who) return;
    S.wal = { who, eth, token, price };
    paint();
  }
  // a look's answers belong to the sign-in that asked: one that was locked or changed meanwhile (switched() above) gets nothing of them, whichever part of the look is drawn next
  const stillHere = () => { const who = h().pub() || ''; return () => (h().pub() || '') === who; };
  // what the reader holds: its own reads, always asked afresh
  async function lookMine() {
    const same = stillHere();
    if (h().pub()) S.exits = readExits(h().pub()).filter((x) => !main || Number(x.slot) === main.id);
    if (h().pub() && h().root()) {
      const w = (await loadWallet(h())).forRoot(h().root());
      if (!same()) return;
      const posStart = Date.now();
      if (S.pos == null) { S.reading = true; paint(); }
      const b = await w.balances();
      const pos = await positions({ c: chainOf(), dep, slots: main ? { [main.id]: main } : slots, balances: b, sel: S.sel });   // a page shows its own slot's position alone
      const can = main ? await w.sendable(main.id).catch(() => ({ send: 0n })) : { send: 0n }, max = BigInt(can.send || 0n), parts = can.partial ? Number(can.count) || 3 : 0;
      // the whole position as the slot's token alone: what the zap would pay for it, its ETH side swapped too
      const held = main ? pos.find((p) => p.slot.id === main.id)?.units || 0n : 0n;
      const tokPos = held > 0n ? await refBlock(chainOf()).then(({ ref }) => quoteAt(chainOf(), main, held * UNIT, KIND.token, ref, S.sel)).catch(() => null) : null;
      // the other slots a page of every slot shows, each as its own token alone too (the same quote, of that slot's zap)
      const others = pos.filter((p) => p.slot.id !== main?.id && p.units > 0n && p.slot.zap && p.slot.token), tokOf = {};
      if (others.length) { const { ref } = await refBlock(chainOf()).catch(() => ({})); if (ref != null) await Promise.all(others.map((p) => quoteAt(chainOf(), p.slot, p.units * UNIT, KIND.token, ref, S.sel).then((q) => { if (q > 0n) tokOf[p.slot.id] = q; }, () => {}))); }
      if (!same()) return;
      Object.assign(S, { pos, posAt: posStart, max, parts, tokPos, tokOf, reading: false });
      paint();
      // what has been paid to the reader's receiving addresses: each look while RECEIVE is open, every five minutes otherwise
      if (canReceive && w.boxAt && (S.tab === 'receive' || Date.now() - S.inboxAt > 300e3)) {
        S.inboxAt = Date.now();
        const inbox = await readInbox(w, chainOf(), main.id).catch(() => null);
        if (!same()) return;
        if (inbox) { S.inbox = inbox; S.inErr = ''; } else { S.inboxAt = 0; S.inErr = 'Your receiving address could not be read just now. This page keeps trying.'; }
      }
      if (canReceive && S.tab === 'receive' && S.inbox?.tip > 0n) { const least = await leastIn(S.inbox.tip).catch(() => S.minIn); if (!same()) return; S.minIn = least; }
      if (Date.now() - S.refundsAt > 60e3) {
        S.refundsAt = Date.now();
        const refunds = await refundsOf(w, undefined, main?.id ?? TIDE.asset).then((rows) => rows.filter(ownRefund)).catch(() => S.refunds);
        if (same()) S.refunds = refunds;
      }
    } else { S.pos = null; S.refunds = []; S.inbox = null; S.inboxAt = 0; S.tokPos = null; S.tokOf = {}; }
  }
  // a landed deposit is still counted while the position's figures are older than it (they would dip otherwise), never while the keys are closed: there are no figures to add it
  // to, and its own row says it landed. `pending`: only what no block has taken in yet, which alone is said to be arriving
  const arriving = ({ pending = false } = {}) => {
    let u = 0n;
    for (const x of waits.items()) {
      if (x.stage === 'done' && (pending || S.pos == null)) continue;
      if ((x.kind !== 'join' && x.kind !== 'move') || x.units == null || x.stage === 'refused' || x.stage === 'reverted') continue;
      if (x.endedAt && !(x.stage === 'done' && !((S.posAt || 0) > Number(x.endedAt) + 2000))) continue;
      try { u += BigInt(x.units); } catch { /* a kept figure that is not a number */ }
    }
    return u;
  };
  // what is on its way out of the position (a send or an exit no block has taken in yet) with the leader's fee: shown as gone at once, and not counted a second time
  // once a read shows it (a block can be read before the wait hears of it)
  const outgoing = () => waits.items().filter((x) => (x.kind === 'send' || x.kind === 'exit') && x.stage !== 'refused' && x.stage !== 'reverted' && !x.missing && !(x.endedAt && !(x.stage === 'done' && !((S.posAt || 0) > Number(x.endedAt) + 2000))));
  const goneFrom = (held, { pending = false } = {}) => {
    let g = 0n;
    for (const x of outgoing()) {
      if (pending && x.stage === 'done') continue;
      try { const o = BigInt(x.units || 0) + BigInt(x.fee || 0); if (x.before == null || held >= BigInt(x.before) - o / 2n) g += o; } catch { /* a kept figure that is not a number */ }
    }
    return g > held ? held : g;
  };
  const mineUnits = () => S.pos?.find((p) => p.slot.id === main?.id)?.units ?? null;
  // a deposit pays for a little more than it buys, for the pool's price to move before its block (tide.js depositRoom): what of `u` units lands in the pool
  const inPool = (u) => u - u * BigInt(depositRoom(main?.id ?? 1, { pool: S.fees?.pool ?? 0n })) / 10_000n;
  // what a sweep leaves in the pool: what the box makes, less the relay's tip, that extra (it comes back to the box) and the leader's fee
  const netOf = (b) => { const u = inPool(unitsFor(b.made, S.inbox?.tip ?? 0n)) - (S.fees?.deposit ?? 0n); return u > 0n ? u : 0n; };
  const ownRefund = (r) => isInbox(r.refund) || (!!h().address() && r.refund === String(h().address()).toLowerCase());
  // a send sized in the slot's token: the units whose exit to it pays that much now
  let sTimer = null, sSeq = 0;
  const sendWant = () => (canSize && S.sendAmt.trim() ? parseUnits(S.sendAmt, main.tokenDecimals) : null);
  const sizeSend = async () => { S.sel ||= await selectors(); return unitsForToken({ c: chainOf(), slot: main, want: sendWant(), max: S.max, sel: S.sel }); };
  function resize() {
    S.sq = null; S.sErr = ''; clearTimeout(sTimer);
    const seq = ++sSeq, want = sendWant();
    if (want && want > 0n && S.max > 0n) sTimer = setTimeout(async () => {
      try { const q = await sizeSend(); if (seq !== sSeq) return; S.sq = q; } catch (e) { if (seq !== sSeq) return; S.sErr = say2(e, 'read'); }
      paint();
    }, 350);
    paint();
  }
  // what the form's shares are shares of, said in the token where the amount is chosen: the position as its card says it, and the most one spend moves where that is less
  // (a spend takes two of the wallet's notes and pays the leader's fee from them: the wallet's own `sendable`)
  const holdLine = (verb) => {
    if (!main || !S.pos) return '';
    const held = S.pos.find((x) => x.slot.id === main.id)?.units || 0n;
    if (!(held > 0n) || !(S.max > 0n)) return '';
    const wholeB = S.tokPos > 0n ? S.tokPos : drawnTok(held), mostB = inTok1(S.max) ?? drawnTok(S.max);
    const whole = wholeB != null ? approx(wholeB) : valText(held), most = mostB != null ? approx(mostB) : valText(S.max);
    if (S.max >= held || whole === most || (wholeB != null && mostB != null && mostB >= wholeB)) return `You hold ${whole}.`;
    return `You hold ${whole}. Up to ${most} can go in one ${verb}: ${S.parts > 2 ? `it takes the two largest of the ${S.parts} pieces your balance is in, less the leader\u2019s fee` : 'the leader\u2019s fee comes out of your balance too'}.`;
  };
  const mostText = (q, verb = 'send') => (q.most > 0n ? `The most you can ${verb} is ≈ ${tokenText(q.most, main)} ${main.tokenSymbol}.` : `You have nothing to ${verb} yet.`);
  const leaveTyped = () => canSize && !!S.leaveAmt.trim(), leaveWant = () => (leaveTyped() ? parseUnits(S.leaveAmt, main.tokenDecimals) : null);
  let qTimer = null, qSeq = 0;
  function requote(again = false) {   // `again`: the same amount asked once more, so what was said stays until there is an answer
    S.quote = null; if (!again) S.qErr = '';
    clearTimeout(qTimer);
    const slot = main, dec = S.pay === 'eth' ? 18 : slot?.tokenDecimals, amt = slot && S.pay !== 'lp' ? parseUnits(S.amount, dec) : null;
    const seq = ++qSeq;
    if (!slot || !amt || amt <= 0n) { paint(); return; }
    qTimer = setTimeout(async () => {
      try {
        S.sel ||= await selectors();
        const q = await quoteJoin({ c: chainOf(), dep, slot, pay: S.pay, amount: amt, sel: S.sel });
        if (seq !== qSeq) return;
        q.worth = await lpWorth(chainOf(), dep, slot, q.receive, S.sel).catch(() => null);
        S.quote = q; S.qErr = '';
      } catch (e) { if (seq !== qSeq) return; S.qErr = say2(e, 'read'); }
      paint();
    }, 350);
    paint();
  }
  // the relay and the tip it asks now to settle an exit of this slot, or null when it takes none: read at most every 30 s
  const relayFor = async (slot) => {
    const k = S.relayAt;
    if (k && k.slot === slot.id && Date.now() - k.at < 30_000) return k.relay;
    const q = await exitQuote(slot.id).catch(() => null);
    const relay = q && EXIT_RELAYS.includes(q.relay) ? { address: q.relay, need: q.tip } : null;
    S.relayAt = { slot: slot.id, at: Date.now(), relay };
    return relay;
  };
  const isRelayed = (rec) => EXIT_RELAYS.includes(String(rec?.terms?.settler || '').toLowerCase());
  // hands an exit's terms to the relay and keeps what it answers for the exit's row
  const handOver = async (rec) => {
    let says;
    try { says = await exitSubmit(rec.slot, rec.terms); } catch (e) { says = { state: 'unheard', why: String(e?.message || '') }; }
    S.relaySays[String(rec.box).toLowerCase()] = { ...says, at: Date.now() };
  };
  // exits the relay settles: asked of it on each look (and handed to it again when it holds none), and marked paid once Ethereum shows the box emptied
  async function tendExits(same) {
    // the ones settled from this page: paid once their box is empty
    for (const rec of S.exits.filter((x) => x.settleTx && x.state !== 'paid')) {
      const slot = slots[rec.slot], left = slot ? await creditOf(chainOf(), dep, slot, rec.box, S.sel).catch(() => null) : null;
      const rc = left === 0n ? await Promise.resolve().then(() => chainOf().rpc('eth_getTransactionReceipt', [rec.settleTx])).catch(() => null) : null;
      if (!same()) return;
      if (left !== 0n || rc?.status !== '0x1') continue;
      writeExits(h().pub(), readExits(h().pub()).map((x) => (x.box === rec.box ? { ...x, state: 'paid', paidTx: rec.settleTx } : x)));
      S.exits = readExits(h().pub()).filter((x) => !main || Number(x.slot) === main.id);
      paint();
    }
    for (const rec of S.exits.filter((x) => isRelayed(x) && x.state !== 'paid')) {
      const box = String(rec.box).toLowerCase(), last = S.relaySays[box];
      if (last && Date.now() - last.at < 20_000) continue;
      let says;
      try { says = (await exitStatus(box)) || (await exitSubmit(rec.slot, rec.terms)); }
      catch (e) { says = { state: 'unheard', why: String(e?.message || '') }; }
      if (!same()) return;
      S.relaySays[box] = { ...says, at: Date.now() };
      const slot = slots[rec.slot];
      const left = says.state === 'settled' && slot ? await creditOf(chainOf(), dep, slot, rec.box, S.sel) : null;
      if (!same()) return;
      if (left === 0n) {
        writeExits(h().pub(), readExits(h().pub()).map((x) => (x.box === rec.box ? { ...x, state: 'paid', ...(says.txHash ? { paidTx: says.txHash } : {}) } : x)));
        S.exits = readExits(h().pub()).filter((x) => !main || Number(x.slot) === main.id);
      } else if (left > 0n) await handOver(rec);   // it holds money again (paid into twice, or the relay read a node that was behind): the relay looks again
      paint();
    }
  }
  // what the relay's tip comes to in what the exit pays, and as a share of it
  const tipText = (p) => {
    const x = p.amount > 0n ? (p.quote * p.tip) / p.amount : 0n, share = Number((p.tip * 1_000_000n) / p.amount) / 10_000;
    const what = p.kind === 'lp' ? `${sigText(x, 18)} LP` : p.kind === 'eth' ? `${sigText(x, 18, 4)} ETH` : approx(x);
    return `${what} (${share}%)`;
  };
  // who settles a planned exit, said before anything is confirmed
  const settledBy = (p) => {
    const by = new Date(Number(p.terms.deadline) * 1000).toLocaleTimeString();
    if (p.relayed) return `The relay settles it once its block lands, for ${tipText(p)} of it: your account sends nothing more.${p.kind === 'lp' ? '' : ` If it cannot be paid by ${by}, it pays as LP.`}`;
    const mine = String(p.terms.recipient) === String(h().address() || '').toLowerCase();
    const when = p.kind === 'lp' ? '' : `Settle before ${by}; after that it pays as LP.`;
    if (mine) return when;
    return `${when}${when ? ' ' : ''}You settle it from your connected account, which anyone can then see paid this address: ${p.small ? 'it is too small for the relay at today\u2019s gas' : 'the relay is not taking exits just now'}.`;
  };

  let pSeq = 0;
  async function replan() {
    S.plan = null; S.pErr = '';
    const slot = main, seq = ++pSeq, typed = leaveTyped(), want = leaveWant();
    if (!slot || !(S.max > 0n) || !h().address() || (typed && !(want > 0n))) { S.planning = false; paint(); return; }
    // an exit is planned against the chain (a reference block, the zap's quote, the key's search, its box), which takes seconds: the pane says so and shows an estimate meanwhile
    S.planning = true; paint();
    try {
      S.sel ||= await selectors();
      S.d ||= await import('/vendor/tacit-deps.min.js');
      // an amount typed in the token is sized into units as a send is: what an exit to the token pays for them now
      let units = shareOf(S.max, S.pct), least = 0n;
      if (typed) {
        const q = await unitsForToken({ c: chainOf(), slot, want, max: S.max, sel: S.sel });
        if (q.units == null) { if (seq === pSeq) { S.pErr = mostText(q, 'take out'); S.planning = false; paint(); } return; }
        // an exit holds back under REF_MOD units so the key can find it again (planLeave), so that many more are asked for and the payout is what was typed, not short of it
        least = q.units; units = least + REF_MOD > S.max ? S.max : least + REF_MOD;
      }
      if (seq !== pSeq) return;
      if (units <= 0n) { S.planning = false; paint(); return; }
      const w = await walletNow();
      const to = (S.to || h().address()).trim();
      // a relay that takes it settles the exit, so this account sends nothing; else this account is named to settle it
      const relay = await relayFor(slot);
      if (seq !== pSeq) return;
      // an exit the key can find again: the wallet's salt `k` and the shares whose payout carries the plan's reference block (tide-lp.js planLeave)
      const ask = (n) => planLeave({ c: chainOf(), dep, slot, units: n, kind: S.kind, recipient: to, settler: h().address(), relay, trim: (u, mod, r) => w.exitTrim(slot.id, u, mod, r), saltOf: (k) => w.exitSalt(k), k: nextSaltIndex(h().pub()), keccak: S.d.keccak_256, sel: S.sel });
      let plan = await ask(units);
      // the pool's own exit fee comes out of what is paid too: an exit still short of what was typed is asked once more for the difference
      if (plan.paid < least && units < S.max) { const more = 2n * units - plan.paid - plan.held.units + REF_MOD; plan = await ask(more > S.max ? S.max : more); }
      if (seq === pSeq) S.plan = plan;
    } catch (e) { if (seq === pSeq) S.pErr = say2(e, 'read'); }
    if (seq === pSeq) S.planning = false;
    paint();
  }
  // ETH for a deposit keeps back its own gas: up to 1.6M of it at twice the price read, and never less than 0.001 ETH
  const spareEth = () => {
    const w = S.wal;
    if (w?.eth == null) return null;
    const need = (w.price ?? 0n) * 3_200_000n, keep = need > 10n ** 15n ? need : 10n ** 15n;
    return w.eth > keep ? w.eth - keep : 0n;
  };
  // a whole figure as it is typed: no grouping, cut (never rounded up) after `places` decimals
  const typedText = (x, dec, places = dec) => { const d = 10n ** BigInt(dec), f = String(x % d).padStart(dec, '0').slice(0, places).replace(/0+$/, ''); return f ? `${x / d}.${f}` : String(x / d); };
  // a share chosen by its button is written into the amount field, so what goes is read there and can be changed there (never while the reader is in the field)
  const showShare = (input, units) => {
    const t = inTok1(units) ?? drawnTok(units), dec = main.tokenDecimals;
    if (!(t > 0n) || input.ownerDocument.activeElement === input) return;
    const short = typedText(t, dec, main.tokenPlaces ?? (dec > 8 ? 0 : 2));
    input.value = short === '0' ? typedText(t, dec) : short;
  };
  const pickShare = (p) => {
    let text = null;
    if (S.pay === 'lp') { if (S.hold?.balance > 0n) text = p === 100 ? '' : typedText(S.hold.balance * BigInt(p) / 100n, 18); }   // all of it: the empty field already says that
    else if (S.pay === 'eth') { const free = spareEth(); if (free != null) { const part = S.wal.eth * BigInt(p) / 100n; text = typedText(part < free ? part : free, 18, 6); } }
    else if (S.wal?.token != null) text = typedText(S.wal.token * BigInt(p) / 100n, main.tokenDecimals, p === 100 ? main.tokenDecimals : 8);
    if (text == null) return;
    S.payPct = p; S.amount = text; amtIn.value = text; requote();
  };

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
    // Ethereum's receipt of the deposit is read by the wait too, and can reach it before the wallet's own word that it is mined: a deposit whose block is already followed
    // (the leader has it, or is proving it) is not put back to "Ethereum has your deposit", where the steps would then stay until the block lands
    const past = st === 'accepted' ? waits.items().find((x) => !x.endedAt && x.kind === 'join' && (x.stage === 'waiting' || x.stage === 'proving' || x.stage === 'landing')) : null;
    lunaShow(past ? past.stage : st === 'unstake' ? 'approve' : st, { kind: 'join', ...(past ? { since: past.at } : {}) });
    const lp = S.pay === 'lp', what = lp ? lpName() : main.tokenSymbol, amt = (x) => (lp ? sigText(BigInt(x), 18) : amountText(x, main.tokenDecimals, main.tokenDecimals));
    if (st === 'sending') say('Proving your deposit on this device…');
    else if (st === 'unstake') say(info.step === 'mining' ? 'Taking your LP out of the farm: waiting for Ethereum…' : `Confirm in your wallet: take ${sigText(BigInt(info.amount), 18)} LP out of the farm.`);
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
      let out = false, depositRequested = false, hasHash = false;
      const onStage = (st, info) => {
        if (st === 'unstake' && info?.step === 'done') { out = true; return; }
        // The wallet can broadcast before returning a hash. A lost reply is not a cancellation.
        if (st === 'wallet' || st === 'sent' || st === 'accepted') depositRequested = true;
        if (st === 'sent' || st === 'accepted') {
          const hash = info?.txHash;
          if (/^0x[0-9a-f]{64}$/i.test(typeof hash === 'string' ? hash : hash?.hash || hash?.txHash || hash?.transactionHash || '')) hasHash = true;
        }
        joinStage(st, info);
      };
      try { await joinLp({ ...common, wallet: w, units, host: h(), onStage }); }
      catch (e) {
        if (!out) throw e;
        if (hasHash && !e?.reverted) {
          throw said('Your LP left the farm. Your wallet returned a transaction hash for the deposit. Check its status in your wallet before trying again. The deposit shows here once Ethereum has it.');
        }
        if (depositRequested && !e?.dropped) {
          throw said('Your LP left the farm. The deposit may already have been sent. Check your wallet’s activity and the pool before trying again. If it was sent, it shows here once Ethereum has it.');
        }
        const reason = say2(e).replace(/ ?Nothing was sent\.$/, '');
        if (/\b(?:press|try|retry)\b/i.test(reason)) throw said(`Your LP is out of the farm. ${reason}`);
        throw said(`${reason} Your LP is out of the farm and in your wallet: press again to enter.`.trim());
      }
    } else {
      const amt = parseUnits(S.amount, S.pay === 'eth' ? 18 : slot.tokenDecimals);
      if (!amt) throw said('Enter an amount.');
      S.lastUnits = S.quote ? String(S.quote.units) : null; S.payLine = `${S.amount.trim()} ${S.pay === 'eth' ? 'ETH' : slot.tokenSymbol}, plus network gas`;
      const w = await walletNow();
      await join({ ...common, wallet: w, pay: S.pay, amount: amt, room: depositRoom(main.id, { pool: S.fees?.pool ?? 0n }), fmt: { lp: (x) => sigText(x, 18), token: (x) => amountText(x, slot.tokenDecimals, slot.tokenDecimals), change: (lp, quote) => { const t = inTok1(quote.per > 0n ? lp / quote.per : 0n); return t > 0n ? `${approx(t)}, as pool tokens` : `${sigText(lp, 18)} LP`; } } });
    }
    S.amount = ''; S.payPct = null; amtIn.value = ''; S.quote = null; S.qErr = ''; qSeq++;
    say('');
  });
  const doLeave = () => act(async () => {
    const slot = needSlot();
    if (!S.plan) throw said(S.pErr || 'Nothing to take out yet.');
    // a plan more than a minute old is made again first: its quote is from its reference block
    if (Date.now() - (S.plan.made || 0) > 60_000) { await replan(); if (!S.plan) throw said(S.pErr || 'Plan the exit again.'); }
    const w = await walletNow(), plan = S.plan;
    S.payLine = '';
    let rec, handed = false;
    // the relay gets the terms as soon as the leader has the spend, so a page closed right after is still settled
    const hand = () => { if (plan.relayed && !handed) { handed = true; handOver(exitRecord(slot, plan)); } };
    try {
      rec = await leave({ wallet: w, slot, plan, pub: h().pub(), timeoutMs: 1,
      confirm: (x) => confirmSpend({ ...x, recipient: plan.box, note: `You get, at least: ${planAmount(plan)}. ${BigInt(x.fee || 0) > 0n ? `The leader\u2019s fee, ${valText(x.fee)}, comes out of your private balance too. ` : ''}Price limit ${Number(plan.bps) / 100}%. It is paid to ${shortAddr(plan.terms.recipient)}.${plan.relayed || String(plan.terms.recipient) !== String(h().address() || '').toLowerCase() ? ` ${settledBy(plan)}` : ''}${heldText(plan) ? ` ${heldText(plan)}` : ''}` }),
      onStage: (st, info = {}) => { lunaShow(st, { kind: 'exit' }); if (st === 'sending') say('Proving your exit on this device…'); else if (st === 'accepted') { hand(); followSpend(h().pub(), 'exit', info, { box: plan.box, units: String(plan.units - (plan.held?.units || 0n)), fee: S.lastFee, before: mineUnits(), slot: slot.id }); say(''); paint(); } } });
    } catch (e) {
      if (e?.rateMoved) { await replan(); throw said('The pool\u2019s rate moved while you were confirming, so the exit was planned again. Check it and press EXIT again. Nothing was sent.'); }
      throw e;
    }
    hand();
    S.plan = null; S.leaveAmt = ''; S.leaveShare = false; leaveAmtIn.value = '';
    say(plan.relayed ? `Exit sent. The relay settles it to ${shortAddr(plan.terms.recipient)} once its block lands: you send nothing more.` : `Exit sent to its payout box (${shortAddr(rec.box)}). Press SETTLE below once it has landed.`);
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
    if (!heights.length) { S.unmatched = []; say('You have no exits yet.'); return; }
    say('Looking for your exits on Ethereum…');
    const kept = readExits(h().pub());
    const r = await recoverExits({ c: chainOf(), dep, slots, saltOf: (k) => w.exitSalt(k), accounts: [h().address(), ...typed].filter(Boolean), heights, getLogs: (f) => logsOf(chainOf(), dep, f), keccak: S.d.keccak_256, sel: S.sel, known: kept });
    if (r.found.length) writeExits(h().pub(), [...kept, ...r.found]);
    S.exits = readExits(h().pub()).filter((x) => !main || Number(x.slot) === main.id);
    S.unmatched = r.unmatched;
    if (r.unread.length && !r.found.length) throw said(`The node could not read the pool\u2019s price at block ${r.unread[0].ref}, which finding an exit needs: ${r.unread[0].error}. Nothing changed. Try again in a minute.`);
    say(r.unread.length ? `Found ${r.found.length}. ${r.unread.length} more could not be checked: the node could not read the pool\u2019s price at block ${r.unread[0].ref}. Search again in a minute.` : r.found.length ? `Found ${r.found.length === 1 ? 'one exit' : `${r.found.length} exits`} from your key. ${r.found.every(isRelayed) ? `The relay settles ${r.found.length === 1 ? 'it' : 'each'}.` : `SETTLE pays ${r.found.length === 1 ? 'it' : 'each'} out.`}` : r.unmatched.length ? 'No unpaid exit matched your key with these addresses.' : r.paid ? 'Every exit of this key is already paid out.' : 'No unpaid exit of this key was found.');
  });
  const doSend = () => act(async () => {
    const slot = needSlot(), to = screenPoolAddress(S.sendTo), byAmount = !!S.sendAmt.trim();
    let units = S.max > 0n && S.sendPct ? shareOf(S.max, S.sendPct) : 0n, what = '';
    if (byAmount) {
      if (!sendWant()) throw said('Enter an amount.');
      const q = await sizeSend();   // sized again now: the price may have moved since it was typed
      if (q.units == null) throw said(`${mostText(q)} Nothing was sent.`);
      units = q.units; what = `≈ ${tokenText(q.gets, slot)} ${slot.tokenSymbol}`;
    }
    if (units <= 0n) throw said(S.max > 0n ? 'Choose how much to send.' : 'You have nothing to send yet.');
    const w = await walletNow();
    await sendPrivate({ wallet: w, slot, units, to, timeoutMs: 1,
      confirm: (x) => confirmSpend({ ...x, send: true, note: `You send: ${what || valText(units)}, privately. Fee: ${valText(x.fee || 0)}, taken from your private balance. It reaches them as private ${slot.tokenSymbol}: the figure is what an exit to ${slot.tokenSymbol} pays now, before the exit's own costs. It moves with the price until they exit.` }),
      onStage: (st, info = {}) => { lunaShow(st, { kind: 'send' }); if (st === 'sending') say('Proving your send on this device…'); else if (st === 'accepted') { followSpend(h().pub(), 'send', info, { units: String(units), fee: S.lastFee, before: mineUnits(), slot: slot.id }); say(''); paint(); } } });
    S.sendTo = ''; toSend.value = ''; S.sendAmt = ''; sendAmtIn.value = ''; S.sendPct = null; S.sq = null; sSeq++;
    S.exitLink = canSize && main.exitBoxes ? `${globalThis.location?.origin || ''}${globalThis.location?.pathname || ''}?exit=token` : '';
    say('Sent inside the pool. It reaches that address once a block takes it in.');
  });
  // ---- receiving
  const holdsText = (b) => [b.spx > 0n ? `${tokenText(b.spx, main)} ${main.tokenSymbol}` : '', b.eth > 0n ? `${sigText(b.eth, 18, 4)} ETH` : '', b.lp > 0n ? `${sigText(b.lp, 18)} ${main.name} LP` : '', b.wrapped > 0n ? (inTok1(b.wrapped / UNIT) > 0n ? `${approx(inTok1(b.wrapped / UNIT))} in pool tokens` : `${sigText(b.wrapped, vDec)} ${rawLp ? main.name : 'Tide Pool'} LP`) : ''].filter(Boolean).join(' + ');
  const askSweep = (x) => askYes(x.kind === 'tip'
    ? `The relay's fee is ${(Number(x.tip * 10_000n / (x.made || 1n)) / 100).toFixed(2)}% of what arrived, more than a twentieth of it.${S.fees?.deposit != null ? ` The leader\u2019s fee, ${valText(S.fees.deposit)}, comes out of it too.` : ''} Continue?`
    : `${x.relayDown ? 'The relay is not answering right now. ' : ''}Your connected wallet can send the sweep and pay its gas.\n\nThat transaction is public: it ties ${x.from || 'your account'} to this address (${x.box}). To keep them apart, cancel and try again once the relay answers.\n\nContinue?`);
  const freshBox = async (w, b) => { const x = (await readInbox(w, chainOf(), main.id)).arrived.find((y) => y.address === b.address); if (!x) throw said('That address holds nothing now. Nothing was sent.'); return x; };
  const doSweep = (b) => act(async () => {
    const w = await walletNow();
    say('Reading what arrived…');
    const x = await freshBox(w, b);
    await nodePreflight();
    try {
      await completeInto({ host: h(), wallet: w, n: x.n, box: x.address, b: x, say, confirm: askSweep, c: chainOf(), slot: main.id,
        onAccepted: (info) => { followSpend(h().pub(), 'join', info, { units: String(netOf(x)), back: 'your receiving address', slot: main.id }); paint(); } });
    } finally { S.inboxAt = 0; }
    say('Swept into the pool. It is in your position once the next block takes it in.');
  });
  const doTakeOut = (b) => act(async () => {
    const to = h().address();
    if (!to) throw said('Connect an Ethereum wallet to take it out.');
    if (h().provider()) await ensureMainnet(h().provider());
    if (!(await askYes(`Take out ${holdsText(b)} to ${to}?\n\nThis is public: it ties your account to this address. Your wallet sends one transaction for each token and pays the gas.\n\nContinue?`))) throw said('Nothing was sent.');
    const w = await walletNow();
    try { await takeOutBox({ wallet: w, b: await freshBox(w, b), to, say, c: chainOf(), slot: main.id }); } finally { S.inboxAt = 0; }
    say('Taken out to your wallet.');
  });
  const copy = (text) => async (e) => { const b = e.currentTarget; try { await globalThis.navigator.clipboard.writeText(text); b.textContent = 'COPIED'; } catch { b.textContent = 'SELECT IT ABOVE TO COPY'; } };
  const showAddress = () => act(async () => { const w = await walletNow(); const r = await w.register(); S.addr = String(r?.short || await w.shortAddress()); });
  const doReclaim = (r) => act(async () => {
    if (!h().address()) throw said('Connect an Ethereum wallet to send it back.');
    if (h().provider()) await ensureMainnet(h().provider());
    if (!(await askYes(`Your connected wallet sends the deposit back to ${isInbox(r.refund) ? 'the receiving address it came from, where you can sweep it again,' : 'your account'} and pays the gas.\n\nThat transaction is public: it shows your account with this deposit. ${rawLp ? `It comes back as ${main.name} LP tokens.` : `It comes back as Tide Pool LP tokens, which unwrap to ${main?.name || 'SPX/ETH'} LP on their own contract.`}\n\nContinue?`))) throw said('Nothing was sent.');
    const out = await (await walletNow()).reclaim(r.id);
    S.refundsAt = 0; S.inboxAt = 0;
    if (isInbox(r.refund)) { say(out?.outcome === 'mined' ? 'Back at your receiving address: open RECEIVE to sweep it again.' : 'Sent. It is back at your receiving address once Ethereum confirms it.'); return; }
    say(out?.outcome === 'mined' ? 'Back in your wallet.' : 'Sent. It is in your wallet once Ethereum confirms it.');
  });
  const doSettle = (rec) => act(async () => {
    const slot = slots[rec.slot]; S.sel ||= await selectors();
    if (!slot?.exitBoxes) throw said('This exit belongs to a slot this page does not open. Nothing was sent.');
    if (!h().address()) throw said('Connect an Ethereum wallet to settle this.');
    const can = await canSettle({ c: chainOf(), dep, slot, rec, from: h().address(), sel: S.sel });
    if (!can.ok) throw said(can.why);
    const paysTo = exitTerms(rec).recipient;
    if (String(paysTo).toLowerCase() !== h().address().toLowerCase()
      && !(await askYes(`Settling this yourself is a public transaction from ${shortAddr(h().address())}: anyone can then see that account finished the payout to ${shortAddr(paysTo)}.${isRelayed(rec) ? ' The relay settles it on its own if you wait.' : ''}\n\nSettle it from this account?`, { ok: 'Settle it' }))) return;
    const pub = h().pub(), hash = await settle({ c: chainOf(), slot, rec, host: h(), sel: S.sel });
    // its terms stay here until the box is seen emptied (tendExits): a settle that reverts or is dropped is pressed again
    writeExits(pub, readExits(pub).map((x) => (x.box === rec.box ? { ...x, settleTx: String(hash || ''), settleAt: Date.now() } : x)));
    say('Settle sent. Your payout arrives once Ethereum confirms it.');
  });
  const dropExit = async (rec) => { if (!(await askYes('Forget this exit here? Only do this once it has been paid. The box and its funds are not touched.', { ok: 'Forget it' }))) return; writeExits(h().pub(), readExits(h().pub()).filter((x) => x.box !== rec.box)); look(); };
  // what an exit keeps back in the change note so its payout carries the block it was planned at (tide-lp.js planLeave), in the slot's own terms
  const heldText = (p) => (p?.held?.units > 0n ? `${valText(p.held.units)} stays in your pool balance, so your key alone can find this exit again on any device.` : '');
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
  amtIn.addEventListener('input', () => { S.amount = amtIn.value; S.payPct = null; requote(); });
  const amtLabel = el('small', { class: 'td-small' }, 'AMOUNT');
  const toIn = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Pay out to (leave empty for your connected account)', placeholder: 'your connected account' });
  toIn.addEventListener('input', () => { S.to = toIn.value; clearTimeout(toIn.__t); toIn.__t = setTimeout(replan, 400); });
  const toSend = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Tide Pool address to send to', placeholder: 'tacit2:…' });
  const findIn = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Addresses your exits may have paid out to', placeholder: '0x…' });
  findIn.addEventListener('input', () => { S.findTo = findIn.value; });
  toSend.addEventListener('input', () => { S.sendTo = toSend.value; paint(); });
  const sendPane = el('div', { class: 'tl-pane' }), sendBox = el('div'), recvPane = el('div', { class: 'tl-pane' }), addrBox = el('div'), refundBox = el('div');
  const quoteBox = el('div'), planBox = el('div'), joinBtn = el('button', { type: 'button', class: 'td-go' }, 'ENTER THE POOL'), leaveBtn = el('button', { type: 'button', class: 'td-go' }, 'EXIT THE POOL');
  const connectWallet = () => act(async () => { await (h().connect || h().signIn)(); });
  joinBtn.addEventListener('click', () => (!h().pub() ? h().signIn() : !h().address() ? connectWallet() : S.pay === 'lp' && S.holdErr ? relook() : doJoin())); leaveBtn.addEventListener('click', () => (!h().pub() ? h().signIn() : !opened() ? openPos() : doLeave()));
  // the move from V1 is the migration panel's (tide.js): this link opens it, and shows only while it has something to move or to finish
  migBtn.addEventListener('click', () => { if (!openMove()) say('There is nothing to move from V1.'); });
  document.addEventListener('tide-move', () => paint());
  document.addEventListener('tide-wait', (e) => { if (e.detail?.stage === 'done' && !S.busy) S.msg = ''; paint(); if (e.detail?.stage === 'done') { look(); setTimeout(() => look(), 6000); } });
  const radio = (name, value, label, get, set) => { const i = el('input', { type: 'radio', name: `tl-${name}`, value }); i.addEventListener('change', () => { set(value); }); i.checked = get() === value; return el('label', {}, i, el('span', {}, label)); };
  const tabBtn = (id, t, n = 0) => { const b = el('button', { type: 'button', role: 'tab', 'data-new': n || null, 'aria-label': n ? `${t}, ${n} arrived` : null, 'aria-pressed': String(S.tab === id) }, t); b.addEventListener('click', () => { S.tab = id; S.exitLink = ''; if (!S.busy) S.msg = ''; if (id === 'leave') replan(); if (id === 'receive') { S.inboxAt = 0; look(); } paint(); }); return b; };
  const payName = main ? main.tokenSymbol : 'SPX';
  const pickPay = (v) => { S.pay = v; S.amount = ''; S.payPct = null; amtIn.value = ''; requote(); if (v === 'lp' && S.sel) relook(); };
  const lpRadio = radio('pay', 'lp', `I already have ${main?.name || 'SPX/ETH'} LP`, () => S.pay, pickPay);
  const ethRadio = radio('pay', 'eth', 'ETH', () => S.pay, pickPay), tokRadio = radio('pay', 'token', payName, () => S.pay, pickPay);
  const payFs = el('fieldset', {}, el('legend', {}, 'PAY WITH'), tokRadio, ethRadio, lpRadio);
  const kindFs = el('fieldset', {}, el('legend', {}, 'GET PAID IN'), radio('kind', 'token', payName, () => S.kind, (v) => { S.kind = v; replan(); }), radio('kind', 'eth', 'ETH', () => S.kind, (v) => { S.kind = v; replan(); }), radio('kind', 'lp', `as ${main?.name || 'SPX/ETH'} LP`, () => S.kind, (v) => { S.kind = v; replan(); }));
  const leaveAmtIn = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': `Amount to take out, in ${payName}`, placeholder: '0' });
  leaveAmtIn.addEventListener('input', () => { S.leaveShare = false; S.leaveAmt = leaveAmtIn.value; S.plan = null; S.pErr = ''; S.planning = S.max > 0n && leaveWant() > 0n; pSeq++; clearTimeout(leaveAmtIn.__t); leaveAmtIn.__t = setTimeout(replan, 400); paint(); });
  const pctRow = el('div', { class: 'tl-pct' }, ...[25, 50, 100].map((p) => { const b = el('button', { type: 'button', class: 'td-btn alt' }, `${p}%`); b.dataset.p = p; b.addEventListener('click', () => { S.pct = p; S.leaveShare = true; S.leaveAmt = ''; leaveAmtIn.value = ''; replan(); paint(); }); return b; }));
  const balP = el('p', { class: 'td-small tl-have', hidden: '' });
  const pctRow0 = el('div', { class: 'tl-pct', hidden: '', role: 'group', 'aria-label': 'A share of what your wallet holds' }, ...[25, 50, 100].map((p) => { const b = el('button', { type: 'button', class: 'td-btn alt' }, `${p}%`); b.dataset.p = p; b.addEventListener('click', () => pickShare(p)); return b; }));
  const holdP = el('p', { class: 'tl-hold' }), sendHold = el('p', { class: 'td-small tl-have', hidden: '' }), leaveHold = el('p', { class: 'td-small tl-have', hidden: '' });
  const sendAmtIn = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': `Amount to send, in ${payName}`, placeholder: '0' });
  sendAmtIn.addEventListener('input', () => { S.sendAmt = sendAmtIn.value; S.sendPct = null; resize(); });
  const pctRow2 = el('div', { class: 'tl-pct' }, ...[25, 50, 100].map((p) => { const b = el('button', { type: 'button', class: 'td-btn alt' }, `${p}%`); b.dataset.p = p; b.addEventListener('click', () => { S.sendPct = p; S.sendAmt = ''; sendAmtIn.value = ''; resize(); }); return b; }));
  const sendBtn = el('button', { type: 'button', class: 'td-go' }, 'SEND PRIVATELY'), addrBtn = el('button', { type: 'button', class: 'td-btn alt' }, 'SHOW MY POOL ADDRESS');
  sendBtn.addEventListener('click', () => (!h().pub() ? h().signIn() : !opened() ? openPos() : doSend())); addrBtn.addEventListener('click', () => (h().pub() ? showAddress() : h().signIn()));
  sendPane.append(el('label', {}, el('small', { class: 'td-small' }, 'SEND TO'), toSend), sendHold, ...(canSize ? [el('label', {}, el('small', { class: 'td-small' }, `HOW MUCH, IN ${payName}`), sendAmtIn)] : []), el('div', {}, el('small', { class: 'td-small' }, canSize ? 'OR A SHARE OF WHAT YOU HOLD' : 'HOW MUCH'), pctRow2), sendBox, sendBtn,
    el('p', { class: 'td-small' }, 'A send stays inside the pool: who and how much stay hidden on chain. It needs the other person\'s Tide Pool address.'), addrBox, addrBtn);
  const stepsP = el('p', { class: 'td-small' });
  joinPane.append(payFs, el('label', {}, amtLabel, amtIn), balP, pctRow0, holdP, quoteBox, joinBtn);
  leavePane.append(kindFs, leaveHold, ...(canSize ? [el('label', {}, el('small', { class: 'td-small' }, `HOW MUCH, IN ${payName}`), leaveAmtIn)] : []), el('div', {}, el('small', { class: 'td-small' }, canSize ? 'OR A SHARE OF WHAT YOU HOLD' : 'HOW MUCH'), pctRow), el('details', { class: 'tl-more' }, el('summary', {}, 'Pay out to another address'), el('label', {}, el('small', { class: 'td-small' }, 'PAY OUT TO'), toIn),
      el('p', { class: 'td-small' }, 'Use an address that can hold LP tokens, not an exchange deposit address: an exit collected after its deadline is paid as LP.')), planBox, leaveBtn,
    stepsP);
  body.append(el('p', { class: 'tl-lead' }, lead || 'Private liquidity that pays you on every spend and exit.'), migBtn, readP, statsBox, posBox, lunaBox, waitBox, tabs, joinPane, leavePane, sendPane, recvPane, exitsBox, refundBox, sayP,
    el('p', { class: 'td-small' }, 'Deposits and exits show on Ethereum between ordinary accounts. What happens in between is hidden on chain.'));

  function paint() {
    switched();
    const signed = !!h().pub();
    waits.setPub(h().pub());
    readP.textContent = S.readFail ? 'The pool could not be reached just now. This page keeps trying.' : ''; readP.hidden = !S.readFail;
    const inbound = signed && main ? arriving() : 0n;
    const inTok = inbound > 0n && S.uw ? inbound * S.uw.token / SAMPLE : 0n, inEth = inbound > 0n && S.uw ? inbound * S.uw.eth / SAMPLE : 0n;
    const due = signed && main ? arriving({ pending: true }) : 0n;
    const arrivingLine = () => { const v = valText(due, { early: true }); return el('p', { class: 'tl-arr' }, el('i', { 'aria-hidden': 'true' }), v ? `${v} arriving with the next block.` : 'Arriving with the next block.'); };
    const mainPos = S.pos?.find((p) => p.slot.id === main?.id) || null;
    // the position's headline is one figure in the token, as if its ETH side were swapped to it too; the pair it is really held as is there to open, under it
    const pairOf = (sl) => (sl.kindOfPair === 'precision' ? `the ${sl.name} Precision pool` : `the Uniswap ${sl.name} pool`);
    // `lpSaid`: the LP it is held as, in words ready to say (a position's own LP, or what a deposit on its way comes to); `coming`: its token figure is still being read, so no
    // figure in LP or as the pair is put in its place meanwhile; `only`: all that is known is a deposit on its way (the keys that read the balance are not open)
    const cardOf = (sl, { tok, eth, all, lp = null, add, lpSaid = lp == null ? null : `≈ ${sigText(lp, 18)} LP${add ? ' now' : ''}`, leaving = 0n, coming = false, only = false }) => el('div', { class: `tl-pos${add ? ' tl-pos-in' : ''}` },
      el('small', {}, only ? 'YOUR DEPOSIT, ON ITS WAY' : all > 0n || coming ? `YOUR PRIVATE ${sl.tokenSymbol}` : `YOUR ${sl.name.toUpperCase()} POSITION`),
      el('strong', {}, all > 0n ? `≈ ${tokenText(all, sl)} ${sl.tokenSymbol}` : coming ? `≈ … ${sl.tokenSymbol}` : tok == null ? (lp == null ? valText(inbound) : `≈ ${sigText(lp, 18)} LP`) : `≈ ${tokenText(tok, sl)} ${sl.tokenSymbol} + ${sigText(eth, 18, 3)} ETH`),
      only ? el('em', {}, 'This deposit alone. What you already hold in the pool is encrypted: it shows once your keys are open, below.')
        : all > 0n ? el('em', {}, `If you took it all out as ${sl.tokenSymbol}, before exit fees. It moves with the price.`) : null,
      add && due > 0n ? arrivingLine() : null,
      leaving > 0n ? el('p', { class: 'tl-arr' }, el('i', { 'aria-hidden': 'true' }), `${valText(leaving)} leaving with the next block.`) : null,
      all > 0n && tok != null ? el('details', { class: 'tl-more', open: !!S.heldOpen, ontoggle: (e) => { S.heldOpen = e.currentTarget.open; } }, el('summary', {}, 'What it is held as'),
        el('em', {}, `≈ ${tokenText(tok, sl)} ${sl.tokenSymbol} + ${sigText(eth, 18, 3)} ETH in ${pairOf(sl)}${lpSaid == null ? '' : `, as ${lpSaid}`}.`)) : null,
      all > 0n || coming || lp == null ? null : el('em', {}, 'Moves with the price.'));
    const posCard = (p) => {
      const mine = p.slot.id === main?.id, add = mine && inbound > 0n, gone = mine && p.units > 0n ? goneFrom(p.units) : 0n;
      const left = (x) => (gone > 0n ? x * (p.units - gone) / p.units : x);
      // a deposit on its way is priced at the position's own rate
      // the whole holding as the slot's token: the zap's quote of it, or (that quote not read) the rate every other figure here is read in
      const whole = p.units > 0n ? (mine ? (S.tokPos > 0n ? S.tokPos : drawnTok(p.units)) : S.tokOf?.[p.slot.id]) || 0n : 0n;
      const all = whole > 0n ? left(whole) + (add ? whole * inbound / p.units : 0n) : 0n;
      return cardOf(p.slot, { tok: p.worth ? left(p.worth.token) + (add ? inTok : 0n) : null, eth: left(p.worth?.eth || 0n) + (add ? inEth : 0n), all, lp: p.lp == null ? p.lp : left(p.lp), add, leaving: gone > 0n ? goneFrom(p.units, { pending: true }) : 0n, coming: mine && !(all > 0n) && rateComing() });
    };
    const arrivingCard = () => cardOf(main, { tok: S.uw ? inTok : null, eth: inEth, all: drawnTok(inbound) ?? 0n, lpSaid: `≈ ${lpText(inbound)} LP once it lands`, add: true, coming: rateComing(), only: S.pos == null && !S.reading });
    posBox.replaceChildren(...(!signed ? []
      : S.pos == null ? [inbound > 0n ? arrivingCard() : null, S.reading ? el('p', { class: 'td-small' }, 'Reading your position…') : el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: () => act(async () => { await walletNow(); }) }, 'SHOW MY POSITION')].filter(Boolean)
      : S.pos.length || inbound > 0n ? [...S.pos.map(posCard), ...(inbound > 0n && !mainPos ? [arrivingCard()] : [])]
      : [el('p', { class: 'td-small' }, 'You hold nothing in the pool yet.')]));
    const pct = (x) => (x < 0.001 ? '<0.1%' : `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`);
    const lastText = (d) => (d >= 1.5 ? `${Math.round(d)} days` : d >= 0.75 ? 'day' : `${Math.max(1, Math.round(d * 24))} hours`);
    statsBox.replaceChildren(
      el('div', { class: 'tl-stat tl-apr' }, el('small', {}, 'YIELD'), el('strong', {}, S.yld ? `≈ ${pct(S.yld.apr + (S.rule?.apr || 0))} APR` : S.yErr ? 'Not readable just now' : 'Reading the yield…'),
        // (the same sentence while it is read, so nothing under it moves when the figure lands)
        el('em', {}, S.yld ? `${venue[0].toUpperCase()}${venue.slice(1)}'s swap fees over the last ${lastText(S.yld.days)}${S.rule ? `, plus ${pct(S.rule.apr)} from the pool's rules` : ''}.` : `${venue[0].toUpperCase()}${venue.slice(1)}'s swap fees over the last 7 days, plus what the pool's rules add.`)),
      el('p', { class: 'td-small tl-total' }, el('small', {}, 'IN THE POOL'), ' ', el('b', {}, !main || !S.total ? '…' : S.total.units <= 0n ? 'Nothing yet' : drawnTok(S.total.units) != null ? approx(drawnTok(S.total.units)) : rateComing() ? '…' : `≈ ${tokenText(S.total.worth.token, main)} ${main.tokenSymbol} + ${sigText(S.total.worth.eth, 18, 3)} ETH`), S.total?.units > 0n && drawnTok(1n) != null ? ', its ETH side counted too' : ''));
    const mv = moveState();
    migBtn.hidden = !(mv && (mv.sources > 0 || mv.left > 0 || mv.started));
    const canLeave = !!main?.exitBoxes, canZap = !!main?.zap;   // a flow whose contract is not set for the slot is not offered
    if (S.tab === 'leave' && !canLeave) S.tab = 'join';
    const big = (S.inbox?.arrived || []).filter((b) => !b.small);
    tabs.replaceChildren(tabBtn('join', 'ENTER'), ...(canLeave ? [tabBtn('leave', 'EXIT')] : []), tabBtn('send', 'SEND'), ...(canReceive ? [tabBtn('receive', 'RECEIVE', big.length)] : []));
    joinPane.hidden = S.tab !== 'join'; leavePane.hidden = S.tab !== 'leave'; sendPane.hidden = S.tab !== 'send'; recvPane.hidden = S.tab !== 'receive';
    ethRadio.hidden = !canZap; tokRadio.hidden = !canZap || !main?.token;
    if (!canZap && S.lpLive && S.pay !== 'lp') S.pay = 'lp';
    // join
    const lpMode = S.pay === 'lp';
    lpRadio.hidden = !S.lpLive;
    amtLabel.textContent = lpMode ? 'LIQUIDITY TOKENS TO DEPOSIT' : `AMOUNT, IN ${S.pay === 'eth' ? 'ETH' : payName}`;
    amtIn.placeholder = lpMode && S.hold ? sigText(S.hold.take, 18) : '0.0';
    amtIn.setAttribute('aria-label', lpMode ? 'Liquidity tokens to deposit' : 'Amount to pay');
    const amt = main && !lpMode ? parseUnits(S.amount, S.pay === 'eth' ? 18 : main.tokenDecimals) : null, q = S.quote;
    // a deposit paid in the token is weighed in ETH at the pool's reserves now (S.uw, the worth of a sample), so the thin pool's warning covers either side
    const ethWorth = (a) => (S.pay === 'eth' ? a : S.uw && S.uw.token > 0n ? a * S.uw.eth / S.uw.token : 0n);
    const warns = main && amt ? joinWarnings(main, ethWorth(amt), S.pay) : [];
    const units = lpMode ? lpUnits() : 0n, take = lpMode && S.lpLive ? units * S.lpLive.per : 0n;
    const typedLp = lpMode && S.amount.trim() ? parseUnits(S.amount, 18) : null;
    // what a deposit leaves in the pool: what it buys less the leader's fee, which is the same whatever the size
    const feeD = S.fees?.deposit ?? null, bought = lpMode ? units : q?.units || 0n;
    const tooSmall = feeD != null && bought > 0n && inPool(bought) <= feeD;
    const net = (x) => { const kept = inPool(q.units) - (feeD ?? 0n); return x * (kept > 0n ? kept : 0n) / q.units; };
    const ofIt = () => { const p = Number(feeD * 1000n / bought) / 10; return p < 10 ? p.toFixed(1) : String(Math.round(p)); };
    // in the token: what lands, and the price margin the deposit pays on top (quoteJoin's change and the headroom), which comes back where no block uses it
    const kept = q ? (inPool(q.units) > (feeD ?? 0n) ? inPool(q.units) - (feeD ?? 0n) : 0n) : 0n;
    const lands = q ? inTok1(kept) : null;
    const back = q?.per > 0n ? inTok1((q.change + q.receive * BigInt(depositRoom(main.id, { pool: S.fees?.pool ?? 0n })) / 10_000n) / q.per) : null;
    const acct = h().address() || '', farmed = lpMode && S.hold?.staked > 0n, farmName = `the old ${main?.name} farm`;
    holdP.textContent = !lpMode ? '' : !signed ? 'Sign in to see the liquidity tokens you hold.'
      : !acct ? `Connect the Ethereum wallet that holds your ${main.name} LP.`
        : S.holdErr ? 'Your LP could not be read just now.'
          : !S.hold ? 'Reading your LP…'
            : S.hold.balance === 0n ? `${shortAddr(acct)} has no ${main.name} LP${main.farm ? `, in its wallet or in ${farmName}` : ''}. Switch to the account that has it, or pay with ${main.token ? `${main.tokenSymbol} or ` : ''}ETH.`
              : farmed ? (S.hold.wallet > 0n ? `You hold ${sigText(S.hold.balance, 18)} LP: ${sigText(S.hold.wallet, 18)} in your wallet and ${sigText(S.hold.staked, 18)} staked in ${farmName}.` : `You hold ${sigText(S.hold.balance, 18)} LP, staked in ${farmName}.`)
                : `You hold ${sigText(S.hold.balance, 18)} LP: ${S.hold.units} whole unit${S.hold.units === 1n ? '' : 's'}.`;
    // the wallet's own balance of what is paid, the shares of it, and a warning before a deposit it cannot cover
    const who = h().address(), wal = who && S.wal?.who === who ? S.wal : null;
    const have = lpMode ? S.hold?.balance ?? null : !wal ? null : S.pay === 'eth' ? wal.eth : wal.token;
    const dec = S.pay === 'eth' || lpMode ? 18 : main?.tokenDecimals ?? 8, free = !lpMode && S.pay === 'eth' && wal ? spareEth() : null;
    balP.hidden = lpMode || !signed || !who || !main?.zap;
    balP.textContent = balP.hidden ? '' : have == null ? 'In your wallet: \u2026' : `In your wallet: ${have < 10n ** BigInt(dec) ? sigText(have, dec) : amountText(have, dec, S.pay === 'eth' ? 4 : main?.tokenPlaces ?? 2)} ${S.pay === 'eth' ? 'ETH' : payName}`;
    pctRow0.hidden = !signed || !who || !main?.zap || (lpMode && !(have > 0n));
    for (const b of pctRow0.children) { b.disabled = S.busy || !(have > 0n); b.setAttribute('aria-pressed', String(Number(b.dataset.p) === S.payPct)); }
    const short = !lpMode && amt != null && have != null && amt > have;
    quoteBox.replaceChildren(...[
      !lpMode && q ? el('div', { class: 'td-side to' }, el('small', {}, 'YOU GET, AT LEAST'), el('strong', {}, lands != null ? `${approx(lands)} in the pool` : q.worth ? `≈ ${tokenText(net(q.worth.token), main)} ${main.tokenSymbol} + ${sigText(net(q.worth.eth), 18, 3)} ETH in the pool` : `≈ ${sigText(net(q.receive), 18)} LP`),
        el('em', {}, `${feeD != null ? `After the leader\u2019s fee, ${valText(feeD)}. ` : ''}Price limit ${Number(q.bps) / 100}%: past it, nothing is deposited and only gas is spent. ${back > 0n ? `Change of up to ${approx(back)} comes back to your wallet, as pool tokens.` : 'Change comes back to your wallet.'}`)) : null,
      lpMode && take > 0n && !lpOver() ? el('div', { class: 'td-side to' }, el('small', {}, 'YOU DEPOSIT, EXACTLY'), el('strong', {}, `${sigText(take, 18)} LP`),
        el('em', {}, `No swap and no price. ${feeD != null ? `The leader\u2019s fee, ${valText(feeD)}, comes out of it. ` : ''}${S.hold && S.hold.balance > take && !S.amount.trim() ? `${sigText(S.hold.balance - take, 18)} LP, under one unit, stays ${farmed ? 'in the farm' : 'in your wallet'}.` : ''}`.trim()),
        farmed && take > S.hold.wallet ? el('em', {}, `Two transactions: the first takes ${sigText(take - S.hold.wallet, 18)} LP out of the farm, the second enters the pool. What the farm owes you stays there for you to claim.`) : null) : null,
      tooSmall ? el('p', { class: 'tl-warn' }, `This is no more than the leader\u2019s fee right now, ${valText(feeD)}. Enter more, or try when Ethereum gas is cheaper.`)
        : feeD != null && bought > 0n && feeD * 10n > bought ? el('p', { class: 'tl-warn' }, `The leader\u2019s fee is the same whatever the size: ${ofIt()}% of this deposit. A larger one loses less to it, and the fee falls when Ethereum gas does.`) : null,
      lpMode && signed && S.hold && S.hold.balance > 0n && S.hold.units === 0n ? el('p', { class: 'tl-warn' }, 'You hold less than one unit of the pool, so there is nothing to deposit.') : null,
      lpMode && lpOver() ? el('p', { class: 'tl-warn' }, `You hold less than that. The most you can deposit is ${sigText(S.hold.take, 18)} LP.`) : null,
      S.amount.trim() && (lpMode ? typedLp == null : amt == null) ? el('p', { class: 'tl-warn' }, `Enter a number like 0.1, with at most ${lpMode ? 18 : S.pay === 'eth' ? 18 : main?.tokenDecimals ?? 8} decimals.`) : null,
      short ? el('p', { class: 'tl-warn' }, 'Your wallet holds less than that.') : free != null && ((amt != null && amt > free) || (free === 0n && S.payPct != null)) ? el('p', { class: 'tl-warn' }, 'Keep a little ETH back for the gas of the deposit.') : null,
      S.qErr ? el('p', { class: 'tl-warn' }, S.qErr) : null,
      ...warns.map((t) => el('p', { class: 'tl-warn' }, t)),
    ].filter(Boolean));
    const canJoin = canZap || !!S.lpLive;
    const again = lpMode && S.holdErr;
    joinBtn.disabled = S.busy || !canJoin || (signed && !!acct && !again && (tooSmall || (lpMode ? units <= 0n || lpOver() : !q || short)));
    joinBtn.textContent = !canJoin ? 'ENTRY OPENS SOON' : S.busy ? 'WORKING…' : !signed ? 'SIGN IN TO ENTER' : !acct ? 'CONNECT YOUR WALLET' : again ? 'READ MY LP AGAIN' : lpMode ? 'ENTER WITH MY LP' : 'ENTER THE POOL';
    // send
    const typed = canSize && !!S.sendAmt.trim(), want = typed ? sendWant() : null, sq = typed ? S.sq : null;
    const sUnits = typed ? sq?.units || 0n : S.max > 0n && S.sendPct ? shareOf(S.max, S.sendPct) : 0n;
    for (const b of pctRow2.children) b.setAttribute('aria-pressed', String(Number(b.dataset.p) === S.sendPct));
    if (canSize && !typed && S.sendPct && S.max > 0n) showShare(sendAmtIn, sUnits);
    // the wallet holds the next send or exit until the last one is in a block
    const landing = signed && opened() && outgoing().some((x) => !x.endedAt);
    const landingNote = () => el('p', { class: 'td-small' }, 'Your last send or exit is waiting for a block. The next one can go once it lands.');
    const feeNote = S.fees?.spend != null ? `The leader\u2019s fee, ${valText(S.fees.spend)}, comes out of your private balance too.` : 'The leader takes a small fee from your private balance.';
    const dearer = (units, what) => (S.fees?.spend != null && units > 0n && S.fees.spend >= units ? el('p', { class: 'tl-warn' }, `The leader\u2019s fee is more than what you are ${what}. It is the same whatever the size, and falls when Ethereum gas does.`) : null);
    for (const [node, verb] of [[sendHold, 'send'], [leaveHold, 'exit']]) { const t = signed && opened() ? holdLine(verb) : ''; node.textContent = t; node.hidden = !t; }
    sendBox.replaceChildren(...[
      signed && !opened() ? el('p', { class: 'td-small' }, 'Open your position first: one signature shows what you hold, then choose how much to send.') : null,
      signed && sUnits > 0n ? el('div', { class: 'td-side to' }, el('small', {}, 'YOU SEND'), el('strong', {}, typed ? `≈ ${tokenText(sq.gets, main)} ${main.tokenSymbol}` : valText(sUnits)),
        el('em', {}, `It reaches them as private ${main.tokenSymbol}, and moves with the price until they exit. ${feeNote}`)) : null,
      signed ? dearer(sUnits, 'sending') : null,
      landing ? landingNote() : null,
      typed && want == null ? el('p', { class: 'tl-warn' }, `Enter a number like 100, with at most ${main.tokenDecimals} decimals.`) : null,
      sq && sq.units == null ? el('p', { class: 'tl-warn' }, mostText(sq)) : null,
      typed && S.sErr ? el('p', { class: 'tl-warn' }, S.sErr) : null,
      signed && S.pos && S.max <= 0n ? el('p', { class: 'td-small' }, 'You have nothing to send yet.') : null,
      S.exitLink ? el('div', {}, el('p', { class: 'td-small' }, `Give them this link: it opens the exit with ${main.tokenSymbol} chosen.`), el('code', { class: 'tl-addr' }, S.exitLink), el('button', { type: 'button', class: 'td-btn alt', onclick: copy(S.exitLink) }, 'COPY THE LINK')) : null,
    ].filter(Boolean));
    sendBtn.disabled = S.busy || landing || (signed && opened() && (sUnits <= 0n || !S.sendTo.trim()));
    sendBtn.textContent = S.busy ? 'WORKING…' : !signed ? 'SIGN IN TO SEND' : !opened() ? 'OPEN MY POSITION' : landing ? 'WAITING FOR THE BLOCK' : typed && sUnits > 0n ? `SEND ≈ ${tokenText(sq.gets, main)} ${main.tokenSymbol}` : 'SEND PRIVATELY';
    // receive: a fresh address to be paid at, and what has arrived at the ones given out
    if (canReceive && S.tab === 'receive') {
      const thin = (b) => main.kindOfPair === 'precision' && b.eth + (S.uw?.token > 0n ? b.spx * S.uw.eth / S.uw.token : 0n) > 10n ** 18n;
      const tipU = S.inbox?.tip != null ? S.inbox.tip / UNIT : null, feeIn = S.fees?.deposit ?? null, min = S.minIn;
      // a payment under a sweep's least waits at its address; what is under the relay's fee itself is what earlier sweeps left
      const waiting = (b) => b.small && tipU != null && b.made / UNIT > tipU;
      const more = (b) => {
        const left = min ? min.units - b.made / UNIT : 0n;
        if (left <= 0n) return '';
        return b.eth > 0n && b.spx === 0n ? `${sigText(roundUp(min.eth * left / min.units), 18, 2)} ETH` : `${tokenText(roundUp(min.token * left / min.units), main)} ${main.tokenSymbol}`;
      };
      const feesOfSweep = () => `the relay\u2019s fee (${tipU != null ? valText(tipU) : 'a few cents'}) and the leader\u2019s${feeIn != null ? ` (${valText(feeIn)})` : ''}`;
      const box = (b) => {
        const left = netOf(b), sweep = !b.small && !(feeIn != null && left <= 0n);
        const note = b.small ? (waiting(b) ? `Not enough for a sweep yet.${more(b) ? ` Send about ${more(b)} more to this address` : ' Send more to this address'}, or take it out.` : 'Too little to cover a sweep. More sent to the same address adds to it.')
          : sweep ? `Makes ${valText(left)} in the pool, after ${feesOfSweep()}.` : `The fees, ${feesOfSweep()}, would take all of it. Send more to this address, or take it out.`;
        return el('li', {}, el('div', {}, el('b', {}, holdsText(b)), ` at ${shortAddr(b.address)}`, el('em', {}, note), thin(b) ? el('em', {}, 'This pool is thin: a sweep this large moves its price, so it makes less than it is worth. Taking it out costs only gas.') : null),
          el('div', { class: 'td-acts' }, sweep ? el('button', { type: 'button', class: 'td-btn', disabled: S.busy, onclick: () => doSweep(b) }, 'SWEEP INTO THE POOL') : waiting(b) ? el('button', { type: 'button', class: 'td-btn alt', onclick: copy(b.address) }, 'COPY THIS ADDRESS') : null, el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: () => doTakeOut(b) }, 'TAKE OUT')));
      };
      const arrived = S.inbox?.arrived || [], listed = arrived.filter((b) => !b.small || waiting(b));
      const small = arrived.filter((b) => b.small && !waiting(b)), addr = S.inbox?.next.address;
      recvPane.replaceChildren(...[
        !signed || !opened() ? el('p', { class: 'td-small' }, `Get an Ethereum address anyone can send ${main.tokenSymbol} to. You sweep what arrives into the pool, as private ${main.tokenSymbol}.`) : null,
        !signed || !opened() ? el('button', { type: 'button', class: 'td-go', disabled: S.busy, onclick: () => (!signed ? h().signIn() : openPos()) }, S.busy ? 'WORKING…' : signed ? 'SHOW MY ADDRESS' : 'SIGN IN TO RECEIVE') : null,
        listed.length ? el('div', { class: 'td-boxes' }, el('small', {}, 'ARRIVED'), el('ul', {}, ...listed.map(box))) : null,
        signed && opened() && !addr ? el('p', { class: 'td-small' }, S.inErr || 'Reading your address…') : null,
        addr ? el('div', {}, el('small', { class: 'td-small' }, 'YOUR RECEIVING ADDRESS'), el('code', { class: 'tl-addr tl-inbox' }, addr), el('button', { type: 'button', class: 'td-btn alt', onclick: copy(addr) }, 'COPY THE ADDRESS')) : null,
        addr ? el('p', { class: 'td-small' }, `Send ${main.tokenSymbol} to it, on Ethereum only (ETH or ${lpToken} work too). One press then turns whatever arrived into private ${main.tokenSymbol}, in one transaction.`) : null,
        addr && min ? el('p', { class: 'td-small' }, `Send at least about ${tokenText(min.token, main)} ${main.tokenSymbol} or ${sigText(min.eth, 18, 2)} ETH at a time. A sweep\u2019s fees are flat, so anything smaller waits at the address until more arrives, or you take it out.`) : null,
        addr ? el('p', { class: 'td-small' }, 'Payments to it are public, and so is the sweep. What you do in the pool afterwards is hidden on chain. A new address shows here after each one is used, so give each payer their own. Old ones keep working.') : null,
        addr && S.inErr ? el('p', { class: 'tl-warn' }, S.inErr) : null,
        // the other way to be paid: from inside the pool, privately, at the wallet's pool address (the one SEND takes)
        signed && opened() ? el('div', {}, el('small', { class: 'td-small' }, 'YOUR POOL ADDRESS, FOR PRIVATE SENDS'), ...(S.addr
          ? [el('code', { class: 'tl-addr tl-pool' }, S.addr), el('button', { type: 'button', class: 'td-btn alt', onclick: copy(S.addr) }, 'COPY THE POOL ADDRESS')]
          : [el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: () => showAddress() }, 'SHOW MY POOL ADDRESS')])) : null,
        signed && opened() ? el('p', { class: 'td-small' }, `Someone already in the pool can send to it from their SEND tab: who and how much stay hidden on chain.${S.addr ? '' : ' Showing it tells the pool\u2019s node this address.'}`) : null,
        small.length ? el('details', { class: 'td-boxes tl-more', open: !!S.smallOpen, ontoggle: (e) => { S.smallOpen = e.currentTarget.open; } }, el('summary', {}, 'Small change in used addresses'), el('ul', {}, ...small.map(box))) : null,
      ].filter(Boolean));
    } else if (recvPane.firstChild) recvPane.replaceChildren();   // a closed pane keeps nothing: its addresses are one wallet's, and the next wallet's page must not carry them
    addrBox.replaceChildren(...(S.addr ? [el('p', { class: 'td-small' }, 'YOUR POOL ADDRESS'), el('code', { class: 'tl-addr tl-pool' }, S.addr), el('button', { type: 'button', class: 'td-btn alt', onclick: copy(S.addr) }, 'COPY THE POOL ADDRESS'), el('p', { class: 'td-small' }, 'Share it so others can send to you inside the pool. Showing it tells the pool\'s node this address.')] : []));
    addrBtn.hidden = !!S.addr || !signed; addrBtn.disabled = S.busy;
    // deposits sent from this account that no block has taken in yet: once one is an hour old it is shown, and once it may go back it can
    const nowSecs = Math.floor(Date.now() / 1000);
    const waiting = S.refunds.filter((r) => r.now || (r.madeAt && nowSecs - r.madeAt > 3600));
    refundBox.replaceChildren(...(waiting.length ? [el('div', { class: 'td-boxes' }, el('small', {}, 'YOUR DEPOSITS WAITING'), el('ul', {}, ...waiting.map((r) => el('li', {},
      el('div', {}, el('b', {}, valText(r.units)), r.now ? ` was not taken in by a block. It goes back to your ${isInbox(r.refund) ? 'receiving address' : 'wallet'}, usually on its own within a few minutes. You can also send it back now.` : ` is waiting for a block. If none takes it, it can go back to your ${isInbox(r.refund) ? 'receiving address' : 'wallet'} from ${new Date(r.at * 1000).toLocaleDateString()}.`),
      r.now ? el('div', { class: 'td-acts' }, el('button', { type: 'button', class: 'td-btn', disabled: S.busy, onclick: () => doReclaim(r) }, isInbox(r.refund) ? 'SEND IT BACK' : 'SEND IT BACK TO MY WALLET')) : null))))] : []));
    // leave
    const p = S.plan, planning = signed && opened() && !p && !S.pErr && S.planning && S.max > 0n;
    // what the exit comes to, roughly, before its plan is in: the share (or what was typed) at the rate the page already holds
    const guess = (() => {
      if (!planning) return '';
      const tok = leaveTyped() ? (leaveWant() > 0n ? leaveWant() : null) : inTok1(shareOf(S.max, S.pct));
      if (tok == null) return leaveTyped() ? '' : S.kind === 'lp' ? `≈ ${lpText(shareOf(S.max, S.pct))} LP` : valText(shareOf(S.max, S.pct));
      return S.kind === 'token' ? approx(tok) : `${approx(tok)} worth of ${S.kind === 'eth' ? 'ETH' : 'LP'}`;
    })();
    for (const b of pctRow.children) b.setAttribute('aria-pressed', String(!leaveTyped() && Number(b.dataset.p) === S.pct));
    stepsP.textContent = S.relayAt && !S.relayAt.relay ? 'Two steps: a private exit, then one transaction to collect it.' : 'A private exit, then the relay settles it for you: your account sends nothing on Ethereum.';
    if (canSize && S.leaveShare && !leaveTyped() && S.max > 0n) showShare(leaveAmtIn, shareOf(S.max, S.pct));
    planBox.replaceChildren(...[
      signed && !opened() ? el('p', { class: 'td-small' }, 'Open your position first: one signature shows what you hold, then choose how much to take out.') : null,
      S.max <= 0n && signed && S.pos ? el('p', { class: 'td-small' }, 'Nothing to take out yet.') : null,
      p ? dearer(p.units - (p.held?.units || 0n), 'taking out') : null,
      planning && guess ? el('div', { class: 'td-side to tl-guess', 'aria-busy': 'true' }, el('small', {}, 'YOU GET, ABOUT'), el('strong', {}, guess),
        el('em', {}, 'Working out the exact amount, a few seconds: it follows the price now and the pool\u2019s exit fee, and an exit is set up so your key can find it again.')) : null,
      planning && !guess ? el('p', { class: 'td-small', 'aria-busy': 'true' }, 'Working out the amount…') : null,
      landing ? landingNote() : null,
      p ? el('div', { class: 'td-side to' }, el('small', {}, 'YOU GET, AT LEAST'), el('strong', {}, planAmount(p)),
        el('em', {}, `${S.fees?.spend != null ? `The leader\u2019s fee, ${valText(S.fees.spend)}, comes out of your private balance too. ` : ''}Price limit ${Number(p.bps) / 100}%. Paid to ${shortAddr(p.terms.recipient)}.${settledBy(p) ? ` ${settledBy(p)}` : ''}`)) : null,
      p && heldText(p) ? el('p', { class: 'tl-held' }, heldText(p)) : null,
      leaveTyped() && leaveWant() == null ? el('p', { class: 'tl-warn' }, `Enter a number like 100, with at most ${main.tokenDecimals} decimals.`) : null,
      S.pErr ? el('p', { class: 'tl-warn' }, S.pErr) : null,
    ].filter(Boolean));
    leaveBtn.disabled = S.busy || landing || (signed && opened() && !p);
    leaveBtn.textContent = S.busy ? 'WORKING…' : !signed ? 'SIGN IN TO EXIT' : !opened() ? 'OPEN MY POSITION' : landing ? 'WAITING FOR THE BLOCK' : planning ? 'WORKING OUT THE AMOUNT…' : 'EXIT THE POOL';
    // exits in flight: one whose block has not landed cannot be settled yet, and says so
    const landingBoxes = new Set(waits.items().filter((x) => x.kind === 'exit' && !x.endedAt && !x.missing && x.box).map((x) => x.box));
    const rows = S.exits.map((rec) => {
      const t = exitTerms(rec), late = BigInt(Math.floor(Date.now() / 1000)) > t.deadline, box = String(rec.box).toLowerCase(), landing = landingBoxes.has(box);
      const slot = slots[rec.slot] || main, pays = t.kind === KIND.eth ? `at least ${sigText(t.minOut, 18, 4)} ETH` : t.kind === KIND.token ? `at least ${tokenText(t.minOut, slot)} ${slot.tokenSymbol}` : `${valText(rec.paid)} as LP`;
      const relayed = isRelayed(rec), paid = rec.state === 'paid', says = S.relaySays[box];
      // whose transaction a settle is matters only when it is not the payee's own
      const mine = String(t.recipient).toLowerCase() === String(h().address() || '').toLowerCase();
      const settling = !paid && rec.settleTx && Date.now() - Number(rec.settleAt || 0) < 10 * 60e3;
      const status = paid ? 'Paid.' : settling ? 'Your settle is sent: it is paid once Ethereum confirms it. If it did not go through, settle it again.' : !relayed ? null
        : says?.state === 'sending' ? 'The relay is settling it now.'
          : says?.state === 'unheard' ? 'The relay is not answering just now: this page hands it the exit again.'
            : says?.why && says.why !== 'waiting for its block' ? `The relay is waiting: ${says.why}.`
              : 'The relay settles it once its block lands.';
      const settleBtn = paid ? null : relayed
        ? ((mine || late) && !landing ? el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: () => doSettle(rec) }, 'SETTLE IT MYSELF') : null)
        : el('button', { type: 'button', class: 'td-btn', disabled: S.busy || landing, onclick: () => doSettle(rec) }, landing ? 'SETTLE ONCE IT LANDS' : 'SETTLE');
      const tx = txUrl(rec.paidTx) ? el('a', { href: txUrl(rec.paidTx), target: '_blank', rel: 'noopener noreferrer' }, ' View it') : null;
      return el('li', {}, el('div', {}, el('b', {}, `Exit: ${late && t.kind !== KIND.lp && !paid ? `${valText(rec.paid)} as LP` : pays}`), ` to ${shortAddr(t.recipient)}${late && t.kind !== KIND.lp && !paid ? ' (past its deadline, it now pays as LP)' : ''}`, fromKey(rec) ? null : el('span', { class: 'tl-tag', title: 'Made before exits could be found from the key: its terms are only in this browser. Settle it here.' }, 'kept only in this browser'), el('em', {}, `box ${shortAddr(rec.box)}`), status ? el('em', {}, status, tx) : null),
        el('div', { class: 'td-acts' }, settleBtn, el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: () => dropExit(rec) }, 'FORGET')));
    });
    const old = S.exits.filter((x) => !fromKey(x)).length;
    findIn.value !== S.findTo && (findIn.value = S.findTo);
    exitsBox.replaceChildren(...[
      rows.length ? el('div', { class: 'td-boxes' }, el('small', {}, 'YOUR EXITS'), el('ul', {}, ...rows),
        S.exits.some((x) => !isRelayed(x) && x.state !== 'paid') ? el('p', { class: 'td-small' }, 'SETTLE pays an exit out once its block has landed.') : null,
        old ? el('p', { class: 'td-small' }, `${old === 1 ? 'One exit is' : `${old} exits are`} kept only in this browser: made before exits could be found from your key. Settle ${old === 1 ? 'it' : 'them'} from this browser.`) : null) : null,
      signed && opened() ? el('details', { class: 'td-boxes tl-more', open: !!(S.findOpen || S.unmatched.length), ontoggle: (e) => { S.findOpen = e.currentTarget.open; } }, el('summary', {}, 'Exits made on another device?'),
        el('p', { class: 'td-small' }, 'Your exits are found again from your key and Ethereum alone, with nothing kept here.'),
        S.unmatched.length ? el('p', { class: 'td-small' }, `${S.unmatched.length === 1 ? 'One unpaid exit' : `${S.unmatched.length} unpaid exits`} in the blocks you spent in did not match your connected account. If you paid an exit to an address you typed, enter it and search again. Other people's exits in the same blocks show up here too.`) : null,
        S.unmatched.length ? el('label', {}, el('small', { class: 'td-small' }, 'PAID OUT TO (ONE OR MORE ADDRESSES)'), findIn) : null,
        el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: doFind }, S.unmatched.length ? 'SEARCH AGAIN' : 'FIND MY EXITS')) : null,
    ].filter(Boolean));
    sayP.textContent = S.msg;
  }
  // an amount handed over by the front page's Deposit card (`#enter=<amount>&with=eth|token`, after the #, which a browser keeps to itself; an older link has
  // them in the query): the Enter form opens with it typed and quoted. Nothing is signed or sent by it; it is read once, then taken off the address so a reload
  // starts empty.
  // `?exit=token` (the link a sender passes on) opens EXIT with the slot's token chosen, the same way.
  try {
    const loc = globalThis.location, q = new URLSearchParams(loc?.search || ''), own = /^#enter=/.test(loc?.hash || ''), ask = own ? new URLSearchParams(loc.hash.slice(1)) : q, a = ask.get('enter') || '';
    const takeOff = (...names) => {
      for (const n of names) q.delete(n);
      const rest = q.toString();
      globalThis.history?.replaceState?.(globalThis.history.state, '', `${loc.pathname}${rest ? `?${rest}` : ''}${own ? '' : loc.hash || ''}`);
    };
    if (q.has('exit')) {
      if (q.get('exit') === 'token' && canSize && main.exitBoxes) { S.tab = 'leave'; S.kind = 'token'; for (const i of kindFs.querySelectorAll('input')) i.checked = i.value === 'token'; }
      takeOff('exit');
    }
    if (ask.has('enter')) {
      if (main?.zap && /^\d{1,12}(\.\d{1,18})?$/.test(a) && Number(a) > 0) {
        S.pay = ask.get('with') === 'token' && main.token ? 'token' : 'eth';
        for (const l of [ethRadio, tokRadio, lpRadio]) { const i = l.querySelector('input'); i.checked = i.value === S.pay; }
        S.amount = a; amtIn.value = a; requote();
      }
      takeOff('enter', 'with');
    }
  } catch { /* an address that cannot be read: the form opens empty */ }
  if (main) keptYield();
  heroYield(); heroHeld();
  paint(); look();
  setInterval(() => { if (!document.hidden && !S.busy) look(); }, READ_EVERY).unref?.();
  setInterval(() => { if (!S.busy && ((h().pub() || '') !== S.who || (h().address() || '') !== S.acct)) { paint(); look(); } }, 1000).unref?.();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !S.busy && S.pay === 'lp' && S.sel) relook(); });
  return m;
}
