// The BOLD page (/bold/): BOLD held in the Tide Pool's BOLD slot (slot 3), which holds the token itself: no wrapper, no zap, no swap and no price in between.
//   ENTER  the connected wallet pays the slot's deposit zap (LpDepositZap, deployed for slot 3 on 12-24, verified) exactly the deposit: by BOLD's own EIP-2612 permit (a
//          signature, no approval transaction), or by Permit2 or one exact approval when the wallet must; the zap hands it to the chain's `deposit`. A leader takes it into
//          a block; until one does it is the depositor's, and goes back after 7 days, or at once when the pool's rate has outrun it.
//   SEND   a private spend to another Tide Pool address (tacit2:), inside the pool: nothing shows on Ethereum.
//   RECEIVE  an Ethereum address of the reader's own keys (a TideBoxes box of slot 3) that anyone can send BOLD to; one press deposits what arrived, by the relay, paid from it.
//   EXIT   a private spend to an Ethereum address: the block that takes it in pays that address in BOLD as it lands. No box, nothing to settle.
//
// The deployment, the chain reader, the node and the wallet are the SPX page's own (dapp/spx/tide.js, dapp/spx/tide-lp.js), used as they are: every read that names the
// reader's account or amounts goes through the private route (tide.js `chainOf`), and the node is asked only through it. The yield shown is the pool's own: the growth of
// the BOLD pool's worth per share on Ethereum (`ruleApr`), nothing assumed.
//
// The zap is used only once Ethereum says it is slot 3's: its chain, asset, token (BOLD, which is also the slot's token), Permit2 and unit (`zapLive`). The wallet reads how
// to pay it (permit, Permit2, approval) from Ethereum and names it in the confirmation; what it signs or approves is exactly the deposit, to the zap.
import { TIDE, chainOf, loadWallet, selectors, amountText, plainError, askYes, readPoolState, readWaitState, txUrl, readInbox, isInbox, completeInto, takeOutBox, unitsFor, nodePreflight } from '/spx/tide.js?cb=046ca597';
import { ruleApr, parseUnits, ensureMainnet, stepWait, liveWaits, waitText, readWaits, patchWait, addWait, UNIT } from '/spx/tide-lp.js?cb=0e0932aa';

export const SLOT = 3;
export const BOLD = String(TIDE.slots?.[SLOT]?.token || '').toLowerCase();
export const CHAIN = String(TIDE.chain || '').toLowerCase();
export const ZAP = String(TIDE.slots?.[SLOT]?.lpZap || '').toLowerCase();
const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const SEL = Object.freeze({ balanceOf: '70a08231', zapChain: '43ee8213', zapAsset: '4800d97f', zapLp: 'b6fccf8a', zapWrapper: 'e1eb13c1', zapPermit2: '6afdd850', zapUnit: '33586de9' });
const RECLAIM_AFTER = 7 * 24 * 3600;   // the chain's wait before a deposit no block took in may go back (TidePool RECLAIM_AFTER)

const lc = (x) => String(x || '').toLowerCase();
const isAddr = (x) => /^0x[0-9a-fA-F]{40}$/.test(String(x || ''));
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const addrWord = (a) => lc(a).replace(/^0x/, '').padStart(64, '0');
const said = (message, extra = {}) => Object.assign(new Error(message), { said: true }, extra);
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const asWord = (x) => { const s = String(x || '').replace(/^0x/, ''); if (s.length < 64) throw said('Ethereum could not be read just now. Try again in a moment.'); return BigInt('0x' + s.slice(0, 64)); };
const short = (a) => `${String(a).slice(0, 6)}…${String(a).slice(-4)}`;

// ---- amounts: the pool counts value units of 1e-8 BOLD (1e10 base units) ---------------------------------------------------------------
/// What the reader typed, in value units: a plain positive decimal with at most 8 places; null for anything else.
export function unitsOf(text) {
  const u = parseUnits(text, 8);
  return u == null || u <= 0n ? null : u;
}
/// Value units as BOLD, rounded down to `places` (2 by default: BOLD is a dollar coin).
export const boldText = (units, places = 2) => amountText(BigInt(units || 0) * UNIT, 18, places);
/// Base units (18 decimals) as BOLD.
export const baseText = (base, places = 2) => amountText(BigInt(base || 0), 18, places);
/// A rate a year as a percent.
export const pctText = (x) => (x < 0.001 ? 'under 0.1%' : `${(x * 100).toFixed(x < 0.1 ? 2 : 1)}%`);

// ---- where a spend may go ------------------------------------------------------------------------------------------------------------
/// A Send goes to a Tide Pool address. An Ethereum account is an Exit.
export function screenSendTo(raw) {
  const s = String(raw || '').trim();
  if (!s) throw said('Paste the Tide Pool address to send to.');
  if (isAddr(s)) throw said('That is an Ethereum address. To pay BOLD out to it, use Exit. Nothing was sent.');
  if (!/^tacit2:[0-9a-f]{16,}$/i.test(s) || s.length > 20000) throw said('Paste a Tide Pool address: it starts with tacit2:. Nothing was sent.');
  return s;
}
/// An Exit goes to an Ethereum address (the connected account when none is typed). A Tide Pool address is a Send. The wallet refuses the pool's own contracts and tokens itself.
export function screenExitTo(raw, fallback) {
  const s = String(raw || '').trim() || String(fallback || '');
  if (!s) throw said('Connect an Ethereum wallet, or type the address to pay out to.');
  if (/^tacit2:/i.test(s)) throw said('That is a Tide Pool address. To pay it inside the pool, use Send. Nothing was sent.');
  if (!isAddr(s)) throw said('That is not an Ethereum address. Nothing was sent.');
  if (/^0x0{40}$/i.test(s) || lc(s) === CHAIN || lc(s) === BOLD) throw said('That address is the pool or the BOLD token itself: BOLD paid there is lost. Nothing was sent.');
  return s;
}

// ---- reads (all through the private route: `c` is tide.js chainOf()) -------------------------------------------------------------------
export async function boldHeld(c, who) { return asWord(await c.read(BOLD, `0x${SEL.balanceOf}${addrWord(who)}`)); }
/// Whether the deposit zap is slot 3's, as Ethereum has it now: code at the address, and it names this chain, asset 3, BOLD as both its token and the slot's, Permit2, and one
/// unit of 1e10. Anything else and the page takes no deposit.
export async function zapLive(c) {
  try {
    if (!isAddr(ZAP) || !CHAIN || !BOLD) return false;
    const code = await c.rpc('eth_getCode', [ZAP, 'latest']);
    if (!code || String(code).length < 4) return false;
    const [chain, asset, lp, wrapper, permit2, unit] = await Promise.all(['zapChain', 'zapAsset', 'zapLp', 'zapWrapper', 'zapPermit2', 'zapUnit'].map((k) => c.read(ZAP, `0x${SEL[k]}`).then(asWord)));
    const a = (x) => '0x' + x.toString(16).padStart(40, '0');
    return a(chain) === CHAIN && asset === BigInt(SLOT) && a(lp) === BOLD && a(wrapper) === BOLD && a(permit2) === PERMIT2 && unit === UNIT;
  } catch { return false; }
}
/// What the BOLD slot holds in all, in value units (the chain's `pools(3)`: the worth behind every note), and its shares.
export async function poolOf(c, sel) {
  const r = String(await c.read(CHAIN, `0x${sel.pools}${word(SLOT)}`)).replace(/^0x/, '');
  return { units: BigInt('0x' + (r.slice(0, 64) || '0')), shares: BigInt('0x' + (r.slice(64, 128) || '0')) };
}
/// The deposits this sign-in sent that no block has taken in yet, from the wallet's own records (BOLD only): how much, the account it goes back to, and when.
export function refundRows(rows, nowSecs = Math.floor(Date.now() / 1000)) {
  return (rows || []).filter((r) => r?.kind === 'deposit' && Number(r.asset) === SLOT && r.reclaim && r.onChain !== false).map((r) => {
    const at = Number(r.reclaimAt || 0);
    return { id: String(r.id), units: BigInt(r.reclaim.amount || r.amount || 0), refund: lc(r.reclaim.refund), at, madeAt: at ? at - RECLAIM_AFTER : 0, now: !!r.reclaimNow || (r.onChain === true && at > 0 && nowSecs >= at) };
  });
}

// ---- the three flows (each takes the wallet `w` of the sign-in's Tide Pool keys) -------------------------------------------------------------
/// What the reader is asked before anything is proved or sent, from the wallet's own figures (value units).
export function confirmText(kind, info = {}, { to = '' } = {}) {
  const fee = info.fee != null ? boldText(info.fee, 4) : null;
  if (kind === 'enter') return [
    `Enter the Tide Pool with ${boldText(info.amount, 8)} BOLD, plus network gas.`,
    info.lands != null ? `In the pool: ${boldText(info.lands, 4)} BOLD${fee ? ` (the leader's fee of ${fee} BOLD comes out of it)` : ''}. What the pool's rate does not use comes back to your wallet when the block lands.` : '',
    payText(info),
    'The deposit shows on Ethereum. Who you pay inside the pool after it, and how much, does not.',
  ].filter(Boolean).join('\n\n');
  if (kind === 'send') return [
    `Send ${boldText(info.amount, 8)} BOLD inside the Tide Pool to ${to || info.recipient}.`,
    fee ? `Fee: ${fee} BOLD, from your private balance.` : '',
    'No Ethereum transaction from you: a leader takes it into a block, and who sent what to whom does not show on Ethereum.',
  ].filter(Boolean).join('\n\n');
  return [
    `Exit ${boldText(info.amount, 8)} BOLD to ${info.recipient || to}.`,
    info.exitProceeds != null ? `Paid to that address: ${boldText(info.exitProceeds, 4)} BOLD, as the block that takes it lands.` : '',
    fee ? `Fee: ${fee} BOLD, from your private balance.` : '',
    'The payout shows on Ethereum as a transfer from the Tide Pool to that address.',
  ].filter(Boolean).join('\n\n');
}
/// How the wallet pays the zap, as it will ask: from the confirmation's `via` (the wallet's reading of Ethereum) and the exact amount.
function payText(info = {}) {
  const amt = `${baseText(info.payAmount ?? BigInt(info.amount || 0) * UNIT, 8)} BOLD`;
  if (info.via === 'permit') return `Your wallet asks for one signature, then the deposit: a permit for exactly ${amt} to the deposit zap, once. Signing sends nothing and costs no gas. The deposit is one Ethereum transaction.`;
  if (info.via === 'permit2') return `Your wallet asks for one signature, then the deposit: a Permit2 transfer of exactly ${amt} to the deposit zap, once. Signing sends nothing and costs no gas. The deposit is one Ethereum transaction.`;
  if (info.via === 'allowance') return `Your wallet asks twice: an approval of exactly ${amt} for the deposit zap, then the deposit. Both are Ethereum transactions.`;
  return 'Your wallet asks once: the deposit, an Ethereum transaction.';
}
/// ENTER: `units` (value units) of BOLD from the connected account, through the slot's deposit zap (`zapLive` first). The wallet proves the deposit, then signs or approves
/// exactly it for the zap and sends the zap's deposit. `ask(text)` answers the confirmation (the browser's confirm).
export async function enter({ w, host, c, units, ask, say = () => {}, onStage = () => {} }) {
  const from = host.address(), p = host.provider();
  if (!from || !p) throw said('Connect an Ethereum wallet to pay from.');
  const u = BigInt(units || 0);
  if (u <= 0n) throw said('Enter an amount.');
  const base = u * UNIT;
  await ensureMainnet(p);
  const held = await boldHeld(c, from);
  if (held < base) throw said(held === 0n ? 'Your wallet has no BOLD. Nothing was sent.' : `Your wallet has ${baseText(held, 4)} BOLD: less than that. Nothing was sent.`);
  if (!(await zapLive(c))) throw said('BOLD deposits are not open just now. Nothing was sent.');
  const confirm = async (info) => {
    if (String(info?.amount) !== String(u) || String(info?.payAmount) !== String(base)) throw said('The deposit the wallet built is not the amount you typed. Nothing was sent.');
    if (lc(info?.spender) !== ZAP || lc(info?.token) !== BOLD) throw said('The wallet built a deposit to another contract than the BOLD zap. Nothing was sent.');
    if (!(await ask(confirmText('enter', info)))) return false;
    say('Proving your deposit on this device…');
    return true;
  };
  const stage = (st, info = {}) => { if (st === 'sign' || st === 'approve') say(payText({ ...info, payAmount: base })); onStage(st, info); };
  return w.zapDeposit(SLOT, u, { pay: { kind: 'lp', amount: base, via: 'auto' }, payText: 'BOLD, plus network gas', confirm, onStage: stage, timeoutMs: 1 });
}
/// SEND: `units` of the private balance to a Tide Pool address.
export async function send({ w, to, units, ask, say = () => {}, onStage = () => {} }) {
  const dest = screenSendTo(to), u = BigInt(units || 0);
  if (u <= 0n) throw said('Enter an amount.');
  const confirm = async (info) => { if (!(await ask(confirmText('send', info, { to: dest.length > 40 ? `${dest.slice(0, 20)}…${dest.slice(-8)}` : dest })))) return false; say('Proving your send on this device…'); return true; };
  return w.send(SLOT, u, dest, { confirm, onStage, timeoutMs: 1 });
}
/// EXIT: `units` of the private balance paid in BOLD to an Ethereum address, by the block that takes the spend in.
export async function exit({ w, host, to, units, ask, say = () => {}, onStage = () => {} }) {
  const dest = screenExitTo(to, host.address()), u = BigInt(units || 0);
  if (u <= 0n) throw said('Enter an amount.');
  const confirm = async (info) => { if (!(await ask(confirmText('exit', info, { to: dest })))) return false; say('Proving your exit on this device…'); return true; };
  return { ...(await w.send(SLOT, u, dest, { confirm, onStage, timeoutMs: 1 })), to: dest };
}

// ---- what is in flight: kept in this browser by sign-in, apart from the SPX page's list ---------------------------------------------------------
const own = (k) => `bold:${k}`;
export const WAIT_STORE = Object.freeze({
  getItem: (k) => { try { return globalThis.localStorage?.getItem(own(k)) ?? null; } catch { return null; } },
  setItem: (k, v) => { try { globalThis.localStorage?.setItem(own(k), v); } catch { /* the page shows what it knows */ } },
  removeItem: (k) => { try { globalThis.localStorage?.removeItem(own(k)); } catch { /* the page shows what it knows */ } },
});
export const STEPS = Object.freeze({ join: ['sent', 'waiting', 'proving', 'landing', 'done'], send: ['waiting', 'proving', 'landing', 'done'], exit: ['waiting', 'proving', 'landing', 'done'] });
const STEP_LABEL = { sent: 'Sent', waiting: 'Queued', proving: 'Proving', landing: 'Landing', done: 'Landed' };
const KIND_LABEL = { join: 'Enter', send: 'Send', exit: 'Exit' };
/// The words for where a spend is: the shared stage text, with an exit's end said as what it is here (paid out, nothing to settle).
export function stageText(item) {
  if (item.kind === 'exit' && item.stage === 'done') return `Landed on Ethereum. The BOLD is paid to ${item.box ? short(item.box) : 'that address'}.`;
  return waitText(item.stage || (item.tx ? 'sent' : 'waiting'), { kind: item.kind, error: item.error, stale: !!item.stale, missing: !!item.missing, ...(item.back ? { back: item.back } : {}) });
}

// ---- the panel ---------------------------------------------------------------------------------------------------------------------------
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else e.setAttribute(k, v === true ? '' : v); }
  e.append(...kids.filter((x) => x != null && x !== false));
  return e;
};
const READ_EVERY = 60e3, WAIT_EVERY = 15e3;

/// Draws the BOLD panel into `root`. `host`: the page's sign-in (pub, root, canResign, resign, signIn, address, provider). Called again it repaints.
export function mountBold(root, host) {
  if (root.__bold) { root.__bold.host = host; root.__bold.look(); return root.__bold; }
  const S = { tab: 'enter', amt: { enter: '', send: '', exit: '' }, to: '', sendTo: '', busy: false, msg: '', sel: null, live: null, height: null, deposits: null, pool: null, rule: null, ruleAt: 0,
    held: null, mine: null, max: 0n, refunds: [], refundsAt: 0, addr: '', readFail: false, waits: [], seen: '', inbox: null, inboxAt: 0, inErr: '' };
  const m = { host, look: () => look(), state: S };
  root.__bold = m;
  const h = () => m.host;
  const seen = () => `${h().pub() || ''}|${h().address() || ''}`;
  const ask = (text) => Promise.resolve(askYes(`${text}\n\nContinue?`));
  const say = (t) => { S.msg = t || ''; sayP.textContent = S.msg; };

  async function wallet() {
    let r = h().root();
    if (!r && h().canResign?.()) { say('Sign once to open your Tide Pool keys.'); await h().resign({ onStep: say }); r = h().root(); }
    if (!r) throw said('This sign-in gives no Tide Pool keys. Sign in with an Ethereum wallet or a passkey.');
    return (await loadWallet(h())).forRoot(r);
  }
  const act = async (fn) => {
    if (S.busy) return;
    S.busy = true; say(''); paint();
    try { await fn(); } catch (e) { say(plainError(e)); }
    S.busy = false; look();
  };

  // ---- reads ----
  // One look at the pool: its parts are read side by side, and each is drawn as it lands, so what the pool holds and what the reader holds never wait on the yield's week of history.
  // what is on the panel belongs to one sign-in and account: when either changes, nothing of the last one is left on it
  function switched() {
    const k = seen();
    if (k === S.seen) return false;
    if (S.seen) Object.assign(S, { addr: '', held: null, mine: null, max: 0n, refunds: [], refundsAt: 0, inbox: null, inboxAt: 0, inErr: '' });
    S.seen = k;
    return true;
  }
  async function look() {
    if (S.busy) return paint();
    switched();
    try {
      S.sel ||= await selectors();
      const c = chainOf(), parts = await Promise.allSettled([lookPool(c), lookYield(c), lookHeld(c), lookMine(c)]);
      S.readFail = parts.some((x) => x.status === 'rejected');
    } catch { S.readFail = true; }
    paint();
  }
  async function lookPool(c) {
    const [state, pool] = await Promise.all([readPoolState({ sel: S.sel }).catch(() => ({})), poolOf(c, S.sel)]);
    S.height = state.height ?? null; S.deposits = state.deposits ?? null; S.pool = pool;
    paint();
  }
  async function lookYield(c) {
    if (Date.now() - S.ruleAt <= 600e3) return;
    S.ruleAt = Date.now();
    S.rule = await ruleApr({ c, dep: TIDE, slot: { id: SLOT }, sel: S.sel }).catch(() => null);
    paint();
  }
  // a look's answers belong to the sign-in and account that asked: one that was locked or changed meanwhile gets nothing of them, whichever part of the look is drawn next
  const stillHere = () => { const who = seen(); return () => seen() === who; };
  async function lookHeld(c) {
    const same = stillHere(), held = h().address() ? await boldHeld(c, h().address()).catch(() => null) : null;
    if (!same()) return;
    S.held = held; paint();
  }
  async function lookMine(c) {
    const same = stillHere();
    if (!(h().pub() && h().root())) { S.mine = null; S.max = 0n; S.refunds = []; S.inbox = null; S.inboxAt = 0; return; }
    const w = await wallet();
    const [b, s] = await Promise.all([w.balances(), w.sendable(SLOT).catch(() => ({ send: 0n }))]);
    if (!same()) return;
    S.mine = BigInt(b?.[SLOT] || 0); S.max = BigInt(s?.send || 0n); paint();
    // what has been paid to the reader's receiving addresses: each look while Receive is open, every five minutes otherwise
    if (TIDE.boxes && w.boxAt && (S.tab === 'receive' || Date.now() - S.inboxAt > 300e3)) {
      S.inboxAt = Date.now();
      const inbox = await readInbox(w, c, SLOT).catch(() => null);
      if (!same()) return;
      if (inbox) { S.inbox = inbox; S.inErr = ''; } else { S.inboxAt = 0; S.inErr = 'Your receiving address could not be read just now. This page keeps trying.'; }
    }
    if (Date.now() - S.refundsAt > 60e3) {
      S.refundsAt = Date.now();
      const refunds = await w.pending().then((rows) => refundRows(rows).filter((r) => isInbox(r.refund) || (!!h().address() && r.refund === lc(h().address())))).catch(() => S.refunds);
      if (same()) S.refunds = refunds;
    }
  }

  // ---- what is in flight ----
  let waitTimer = null;
  const loadWaits = () => { const pub = h().pub(); S.waits = pub ? liveWaits(readWaits(pub, WAIT_STORE)).filter((x) => Number(x.slot) === SLOT) : []; };
  const follow = (kind, info, extra = {}) => {
    const pub = h().pub(), id = String(info?.id || '').replace(/^0x/, '');
    if (!pub || !/^[0-9a-f]{8,128}$/i.test(id)) return;
    addWait(pub, { id, kind, slot: SLOT, tx: info.txHash ? String(info.txHash) : null, ...extra }, WAIT_STORE);
    loadWaits(); paint(); tickWaits();
  };
  async function tickWaits() {
    clearTimeout(waitTimer);
    loadWaits();
    const open = S.waits.filter((x) => !x.endedAt);
    if (!open.length) return paint();
    if (!document.hidden) {
      S.sel ||= await selectors().catch(() => null);
      for (const it of open) {
        const read = await readWaitState(it, { sel: S.sel }).catch(() => ({ down: true }));
        const next = stepWait(it, read);
        if (next.stage !== it.stage || !!next.stale !== !!it.stale || (next.endedAt ?? null) !== (it.endedAt ?? null)) {
          patchWait(h().pub(), it.id, { stage: next.stage, stale: next.stale, missing: next.missing, endedAt: next.endedAt ?? null, height: next.height, error: next.error }, WAIT_STORE);
          if (next.stage === 'done') S.ruleAt = 0;   // what landed may have moved the pool: its yield is read again
        }
      }
      loadWaits(); paint();
      if (S.waits.some((x) => x.stage === 'done')) look();
    }
    if (S.waits.some((x) => !x.endedAt)) { waitTimer = setTimeout(tickWaits, WAIT_EVERY); waitTimer.unref?.(); }
  }

  // ---- actions ----
  const amountOf = (tab) => {
    const t = S.amt[tab].trim(), u = t ? unitsOf(t) : null;
    if (!t) throw said('Enter an amount.');
    if (u == null) throw said('Enter an amount like 100 or 12.5, with at most 8 decimals.');
    return u;
  };
  const doEnter = () => act(async () => {
    if (!h().address()) throw said('Connect an Ethereum wallet to pay from.');
    const units = amountOf('enter'), w = await wallet();
    await enter({ w, host: h(), c: chainOf(), units, ask, say, onStage: (st, info = {}) => {
      if (st === 'wallet') say('Confirm the deposit in your wallet.');
      else if (st === 'sent') { follow('join', info, { units: String(units) }); say('Deposit sent. Waiting for Ethereum to confirm it…'); }
    } });
    S.amt.enter = ''; inEnter.value = '';
    say('');
  });
  const doSend = () => act(async () => {
    const units = amountOf('send'), w = await wallet();
    await send({ w, to: S.sendTo, units, ask, say, onStage: (st, info = {}) => { if (st === 'accepted') { follow('send', info, { units: String(units) }); say(''); } } });
    S.amt.send = ''; inSend.value = ''; S.sendTo = ''; toSend.value = '';
    say('Sent inside the pool. It reaches that address once a block takes it in.');
  });
  const doExit = () => act(async () => {
    const units = amountOf('exit'), w = await wallet();
    const dest = screenExitTo(S.to, h().address());
    await exit({ w, host: h(), to: dest, units, ask, say, onStage: (st, info = {}) => { if (st === 'accepted') { follow('exit', info, { units: String(units), box: dest }); say(''); } } });
    S.amt.exit = ''; inExit.value = '';
    say(`Exit sent. The BOLD is paid to ${short(dest)} when its block lands.`);
  });
  const holdsText = (b) => [b.wrapped > 0n ? `${baseText(b.wrapped, 2)} BOLD` : '', b.eth > 0n ? `${baseText(b.eth, 6)} ETH` : ''].filter(Boolean).join(' + ');
  const freshBox = async (w, b) => { const x = (await readInbox(w, chainOf(), SLOT)).arrived.find((y) => y.address === b.address); if (!x) throw said('That address holds nothing now. Nothing was sent.'); return x; };
  const askSweep = (x) => ask(x.kind === 'tip' ? `The relay's fee is ${(Number(x.tip * 10_000n / (x.made || 1n)) / 100).toFixed(2)}% of what arrived, more than a twentieth of it.`
    : `${x.relayDown ? 'The relay is not answering right now. ' : ''}Your connected wallet can send the sweep and pay its gas.\n\nThat transaction is public: it ties ${x.from || 'your account'} to this address (${x.box}). To keep them apart, cancel and try again once the relay answers.`);
  const doSweep = (b) => act(async () => {
    const w = await wallet();
    say('Reading what arrived…');
    const x = await freshBox(w, b);
    await nodePreflight();
    try {
      await completeInto({ host: h(), wallet: w, n: x.n, box: x.address, b: x, say, confirm: askSweep, c: chainOf(), slot: SLOT, onAccepted: (info) => follow('join', info, { units: String(unitsFor(x.made, S.inbox?.tip ?? 0n)), back: 'your receiving address' }) });
    } finally { S.inboxAt = 0; }
    say('Swept into the pool. It is yours privately once the next block takes it in.');
  });
  const doTakeOut = (b) => act(async () => {
    const to = h().address();
    if (!to) throw said('Connect an Ethereum wallet to take it out.');
    await ensureMainnet(h().provider());
    if (!(await ask(`Take out ${holdsText(b)} to ${to}?\n\nThis is public: it ties your account to this address. Your wallet sends the transaction and pays the gas.`))) throw said('Cancelled. Nothing was sent.');
    const w = await wallet();
    try { await takeOutBox({ wallet: w, b: await freshBox(w, b), to, say, c: chainOf(), slot: SLOT }); } finally { S.inboxAt = 0; }
    say('Taken out to your wallet.');
  });
  const copyIt = (text) => async (e) => { const b = e.currentTarget; try { await globalThis.navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch { b.textContent = 'Select it above to copy'; } };
  const showAddress = () => act(async () => { const w = await wallet(); const r = await w.register(); S.addr = String(r?.short || await w.shortAddress()); });
  const doReclaim = (r) => act(async () => {
    if (!h().address()) throw said('Connect an Ethereum wallet to send it back.');
    await ensureMainnet(h().provider());
    if (!(await ask('Your connected wallet sends this deposit back to ' + (isInbox(r.refund) ? 'the receiving address it came from, where you can sweep it again,' : 'your account') + ' and pays the gas. That transaction is public: it shows your account with this deposit.'))) throw said('Cancelled. Nothing was sent.');
    const out = await (await wallet()).reclaim(r.id);
    S.refundsAt = 0; S.inboxAt = 0;
    const at = isInbox(r.refund) ? 'at your receiving address' : 'in your wallet';
    say(out?.outcome === 'mined' ? `Back ${at}.` : `Sent. It is ${at} once Ethereum confirms it.`);
  });
  const fillMax = (tab) => {
    const v = tab === 'enter' ? (S.held != null ? S.held / UNIT : 0n) : S.max;
    if (v <= 0n) return;
    S.amt[tab] = boldText(v, 8).replace(/,/g, ''); inputs[tab].value = S.amt[tab]; paint();
  };

  // ---- the page ----
  root.classList.add('bd-panel');
  const statPool = el('strong'), statYield = el('strong'), yieldNote = el('small'), stateP = el('p', { class: 'bd-state' }), readP = el('p', { class: 'bd-warn', role: 'status' });
  const mineBox = el('div', { class: 'bd-mine' });
  const tabs = el('div', { class: 'bd-tabs', role: 'tablist', 'aria-label': 'What to do' });
  const sayP = el('p', { class: 'bd-say', role: 'status', 'aria-live': 'polite' });
  const waitBox = el('div', { class: 'bd-waits', role: 'status', 'aria-live': 'polite' }), refundBox = el('div');
  const input = (label, ph, onIn) => { const i = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', 'aria-label': label, placeholder: ph }); i.addEventListener('input', () => onIn(i.value)); return i; };
  const inEnter = input('BOLD to deposit', '0.00', (v) => { S.amt.enter = v; paint(); });
  const inSend = input('BOLD to send', '0.00', (v) => { S.amt.send = v; paint(); });
  const inExit = input('BOLD to take out', '0.00', (v) => { S.amt.exit = v; paint(); });
  const inputs = { enter: inEnter, send: inSend, exit: inExit };
  const toSend = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Tide Pool address to send to', placeholder: 'tacit2:…' });
  toSend.addEventListener('input', () => { S.sendTo = toSend.value; paint(); });
  const toExit = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Ethereum address to pay out to', placeholder: 'Your connected account' });
  toExit.addEventListener('input', () => { S.to = toExit.value; paint(); });
  const maxBtn = (tab) => el('button', { type: 'button', class: 'bd-max', onclick: () => fillMax(tab) }, 'Max');
  const amountRow = (tab, i) => el('label', { class: 'bd-amt' }, el('span', { class: 'bd-lab' }, 'Amount'), el('span', { class: 'bd-field' }, i, el('span', { class: 'bd-unit', 'aria-hidden': 'true' }, 'BOLD'), maxBtn(tab)));
  const heldP = el('p', { class: 'bd-hint' }), sendHint = el('p', { class: 'bd-hint' }), exitHint = el('p', { class: 'bd-hint' }), amtWarn = el('p', { class: 'bd-warn' });
  const goEnter = el('button', { type: 'button', class: 'bd-go' }), goSend = el('button', { type: 'button', class: 'bd-go' }), goExit = el('button', { type: 'button', class: 'bd-go' });
  goEnter.addEventListener('click', () => (h().pub() ? doEnter() : h().signIn()));
  goSend.addEventListener('click', () => (h().pub() ? doSend() : h().signIn()));
  goExit.addEventListener('click', () => (h().pub() ? doExit() : h().signIn()));
  const addrBox = el('div'), addrBtn = el('button', { type: 'button', class: 'bd-link', onclick: () => (h().pub() ? showAddress() : h().signIn()) }, 'Show my Tide Pool address');
  const panes = {
    enter: el('div', { class: 'bd-pane', role: 'tabpanel' }, amountRow('enter', inEnter), heldP, goEnter,
      el('p', { class: 'bd-fine' }, 'One signature for exactly this amount, then the deposit. A leader takes it into a block.')),
    send: el('div', { class: 'bd-pane', role: 'tabpanel' }, el('label', { class: 'bd-amt' }, el('span', { class: 'bd-lab' }, 'To'), el('span', { class: 'bd-field' }, toSend)), amountRow('send', inSend), sendHint, goSend,
      el('p', { class: 'bd-fine' }, 'Stays inside the pool: who sent what to whom does not show on Ethereum.'), addrBox, addrBtn),
    exit: el('div', { class: 'bd-pane', role: 'tabpanel' }, amountRow('exit', inExit), el('label', { class: 'bd-amt' }, el('span', { class: 'bd-lab' }, 'Pay out to'), el('span', { class: 'bd-field' }, toExit)), exitHint, goExit,
      el('p', { class: 'bd-fine' }, 'Paid in BOLD to that address as the block lands. Nothing to claim.')),
    receive: el('div', { class: 'bd-pane', role: 'tabpanel' }),
  };
  const tabBtn = (id, label) => { const b = el('button', { type: 'button', role: 'tab', id: `bd-tab-${id}` }, label); b.addEventListener('click', () => { S.tab = id; if (id === 'receive') { S.inboxAt = 0; look(); } paint(); }); return b; };
  const tabBtns = { enter: tabBtn('enter', 'Enter'), send: tabBtn('send', 'Send'), exit: tabBtn('exit', 'Exit'), receive: tabBtn('receive', 'Receive') };
  tabs.append(tabBtns.enter, tabBtns.exit, tabBtns.send, ...(TIDE.boxes ? [tabBtns.receive] : []));
  root.replaceChildren(
    el('div', { class: 'bd-head' }, el('h2', { id: 'bd-h' }, 'BOLD in the Tide Pool'), stateP),
    el('dl', { class: 'bd-stats' },
      el('div', {}, el('dt', {}, 'In the pool'), el('dd', {}, statPool)),
      el('div', {}, el('dt', {}, 'Yield'), el('dd', {}, statYield, yieldNote))),
    readP, mineBox, tabs, panes.enter, panes.exit, panes.send, panes.receive, waitBox, refundBox, sayP);
  root.setAttribute('aria-labelledby', 'bd-h');

  function paintReceive(signed) {
    const got = S.inbox?.arrived || [], big = got.filter((b) => !b.small), small = got.filter((b) => b.small), addr = S.inbox?.next.address, open = signed && S.mine != null;
    if (big.length) { tabBtns.receive.dataset.new = big.length; tabBtns.receive.setAttribute('aria-label', `Receive, ${big.length} arrived`); } else { delete tabBtns.receive.dataset.new; tabBtns.receive.removeAttribute('aria-label'); }
    if (S.tab !== 'receive') return;
    const row = (b) => el('div', { class: 'bd-refund' }, el('span', {}, el('b', {}, holdsText(b)), ` at ${short(b.address)}. `, b.small ? (b.wrapped > 0n ? 'Too little to cover a sweep. More BOLD sent to the same address adds to it.' : 'This address turns only BOLD into a deposit.') : S.inbox.tip != null ? `The relay's fee: ${baseText(S.inbox.tip, 4)} BOLD.` : ''),
      b.small ? null : el('button', { type: 'button', class: 'bd-go', disabled: S.busy, onclick: () => doSweep(b) }, S.busy ? 'Working…' : 'Sweep into the pool'), el('button', { type: 'button', class: 'bd-link', disabled: S.busy, onclick: () => doTakeOut(b) }, 'Take out'));
    panes.receive.replaceChildren(...(!open ? [
      el('p', { class: 'bd-hint' }, 'Get an Ethereum address anyone can send BOLD to. You sweep what arrives into the pool.'),
      el('button', { type: 'button', class: 'bd-go', disabled: S.busy, onclick: () => (signed ? act(async () => { await wallet(); }) : h().signIn()) }, S.busy ? 'Working…' : signed ? 'Show my address' : 'Sign in to receive')]
      : [big.length ? el('div', { class: 'bd-refunds' }, el('p', { class: 'bd-lab' }, 'Arrived'), ...big.map(row)) : null,
        addr ? el('div', {}, el('p', { class: 'bd-lab' }, 'Your receiving address'), el('code', { class: 'bd-addr bd-inbox' }, addr), el('button', { type: 'button', class: 'bd-link', onclick: copyIt(addr) }, 'Copy the address')) : el('p', { class: 'bd-hint' }, S.inErr || 'Reading your address…'),
        addr ? el('p', { class: 'bd-hint' }, 'Send BOLD to it, and only BOLD, on Ethereum. One press then puts what arrived into the pool, in one transaction.') : null,
        addr ? el('p', { class: 'bd-fine' }, 'Payments to it are public, and so is the sweep. What you do in the pool afterwards does not show on Ethereum. A new address shows here after each one is used, so give each payer their own. Old ones keep working.') : null,
        addr && S.inErr ? el('p', { class: 'bd-warn' }, S.inErr) : null,
        small.length ? el('div', { class: 'bd-refunds' }, el('p', { class: 'bd-lab' }, 'Small change in used addresses'), ...small.map(row)) : null]).filter(Boolean));
  }
  function paint() {
    const signed = !!h().pub();
    stateP.textContent = S.height == null ? '' : `Block ${S.height} landed${S.deposits ? ` · ${S.deposits} deposit${S.deposits === 1 ? '' : 's'} waiting` : ''}`;
    readP.textContent = S.readFail ? 'The pool could not be reached just now. This page keeps trying.' : ''; readP.hidden = !S.readFail;
    statPool.textContent = S.pool == null ? '…' : `${boldText(S.pool.units, 2)} BOLD`;
    statYield.textContent = S.rule ? `${pctText(S.rule.apr)} APR` : '—';
    yieldNote.textContent = S.rule ? `From the pool's own fees, over the last ${S.rule.days >= 1.5 ? `${Math.round(S.rule.days)} days` : 'day'}.` : 'From the pool\'s own fees, once it has held BOLD a day.';
    mineBox.replaceChildren(...(!signed ? []
      : S.mine == null ? [el('button', { type: 'button', class: 'bd-link', disabled: S.busy, onclick: () => act(async () => { await wallet(); }) }, 'Show my BOLD in the pool')]
      : [el('span', {}, 'Yours, privately'), el('strong', {}, `${boldText(S.mine, 2)} BOLD`)]));
    for (const [id, b] of Object.entries(tabBtns)) { b.setAttribute('aria-selected', String(S.tab === id)); b.tabIndex = S.tab === id ? 0 : -1; panes[id].hidden = S.tab !== id; panes[id].setAttribute('aria-labelledby', b.id); }
    const typed = (S.amt[S.tab] || '').trim(), u = typed ? unitsOf(typed) : null;
    const bad = typed && u == null ? 'Enter an amount like 100 or 12.5, with at most 8 decimals.' : '';
    const over = !bad && u != null && (S.tab === 'enter' ? S.held != null && u * UNIT > S.held : signed && S.mine != null && u > S.max) ? (S.tab === 'enter' ? 'That is more BOLD than your wallet holds.' : `One spend can move up to ${boldText(S.max, 2)} BOLD now.`) : '';
    amtWarn.textContent = bad || over; amtWarn.hidden = !(bad || over);
    if (S.tab !== 'receive') panes[S.tab].insertBefore(amtWarn, panes[S.tab].querySelector('.bd-go'));
    paintReceive(signed);
    heldP.textContent = !h().address() ? 'Connect an Ethereum wallet to pay from.' : S.held == null ? '' : `In your wallet: ${baseText(S.held, 2)} BOLD`;
    sendHint.textContent = signed && S.mine != null ? `You can send up to ${boldText(S.max, 2)} BOLD in one spend. A small fee in BOLD comes from your private balance.` : '';
    exitHint.textContent = signed && S.mine != null ? `You can take out up to ${boldText(S.max, 2)} BOLD in one spend. A small fee in BOLD comes from your private balance.` : '';
    const label = { enter: 'Enter with BOLD', send: 'Send privately', exit: 'Exit to Ethereum' };
    const cant = (tab) => S.busy || (signed && (!S.amt[tab].trim() || !!bad || !!over || (tab === 'send' && !S.sendTo.trim()) || (tab !== 'enter' && S.mine != null && S.max <= 0n) || (tab === 'enter' && !h().address())));
    for (const [tab, b] of [['enter', goEnter], ['send', goSend], ['exit', goExit]]) { b.disabled = tab === S.tab ? cant(tab) : S.busy; b.textContent = S.busy ? 'Working…' : !signed ? `Sign in to ${tab}` : label[tab]; }
    addrBox.replaceChildren(...(S.addr ? [el('p', { class: 'bd-lab' }, 'Your Tide Pool address'), el('code', { class: 'bd-addr' }, S.addr), el('p', { class: 'bd-fine' }, 'Share it so others can send you BOLD inside the pool.')] : []));
    addrBtn.hidden = !!S.addr || !signed; addrBtn.disabled = S.busy;
    // what is in flight
    waitBox.hidden = !S.waits.length;
    waitBox.replaceChildren(...S.waits.map((x) => {
      const steps = STEPS[x.kind] || STEPS.send, stage = x.stage || (x.tx ? 'sent' : 'waiting'), at = steps.indexOf(stage), failed = stage === 'refused' || stage === 'reverted';
      return el('div', { class: 'bd-wait', 'data-stage': stage },
        el('div', { class: 'bd-wait-h' }, el('b', {}, `${KIND_LABEL[x.kind] || 'Spend'}${x.units ? ` · ${boldText(x.units, 2)} BOLD` : ''}`), txUrl(x.tx) ? el('a', { href: txUrl(x.tx), target: '_blank', rel: 'noopener noreferrer' }, 'Transaction ↗') : null),
        failed ? null : el('ol', { class: 'bd-steps', 'aria-hidden': 'true' }, ...steps.map((s, i) => el('li', { 'data-s': i < at || stage === 'done' ? 'done' : i === at ? 'now' : 'next' }, STEP_LABEL[s]))),
        el('p', {}, stageText(x)));
    }));
    // deposits no block has taken in: shown after an hour, with a way back once the chain allows it
    const nowSecs = Math.floor(Date.now() / 1000), waiting = S.refunds.filter((r) => r.now || (r.madeAt && nowSecs - r.madeAt > 3600));
    refundBox.replaceChildren(...(waiting.length ? [el('div', { class: 'bd-refunds' }, el('p', { class: 'bd-lab' }, 'Deposits waiting for a block'), ...waiting.map((r) => el('div', { class: 'bd-refund' },
      el('span', {}, `${boldText(r.units, 2)} BOLD ${r.now ? `was not taken in by a block. It goes back to your ${isInbox(r.refund) ? 'receiving address' : 'wallet'}, usually on its own within a few minutes. You can also send it back now.` : `is waiting for a block. If none takes it, it can go back to your ${isInbox(r.refund) ? 'receiving address' : 'wallet'} from ${new Date(r.at * 1000).toLocaleDateString()}.`}`),
      r.now ? el('button', { type: 'button', class: 'bd-link', disabled: S.busy, onclick: () => doReclaim(r) }, isInbox(r.refund) ? 'Send it back' : 'Send it back to my wallet') : null)))] : []));
    sayP.textContent = S.msg;
  }
  // an amount handed over by the front page's Deposit card (`#enter=<amount>`, after the #, which a browser keeps to itself; an older link has it in the query):
  // the Enter form opens with it typed. Nothing is signed or sent by it; it is read once, then taken off the address so a reload starts empty.
  try {
    const loc = globalThis.location, q = new URLSearchParams(loc?.search || ''), own = /^#enter=/.test(loc?.hash || ''), ask = own ? new URLSearchParams(loc.hash.slice(1)) : q, a = ask.get('enter') || '';
    if (ask.has('enter')) {
      if (/^\d{1,12}(\.\d{1,8})?$/.test(a) && Number(a) > 0) { S.amt.enter = a; inEnter.value = a; }
      q.delete('enter'); q.delete('with');
      const rest = q.toString();
      globalThis.history?.replaceState?.(globalThis.history.state, '', `${loc.pathname}${rest ? `?${rest}` : ''}${own ? '' : loc.hash || ''}`);
    }
  } catch { /* an address that cannot be read: the form opens empty */ }
  S.seen = seen();
  paint(); look(); tickWaits();
  // the sign-in and the connected account are the page's: a change of either is drawn without waiting for the next read
  setInterval(() => { if (document.hidden) return; if (switched()) { look(); tickWaits(); } }, 1500);
  setInterval(() => { if (!document.hidden && !S.busy) look(); }, READ_EVERY);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { look(); tickWaits(); } });
  return m;
}
