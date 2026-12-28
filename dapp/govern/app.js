import { makeConnect } from '/trade/connect.js?cb=80d09761';
import { declinedWords } from '/wallet-prompts.js';
import { addrView } from '/address-view.js?cb=58dd4914';
import { esc } from '/trade/sheet.js?cb=dc9667e1';
import { API, $, fmtUnits, rpc } from '/trade/util.js?cb=d4b2bf29';
import { TAC as TAC_ERC20 } from '/trade/farm-read.js?cb=e6c499d7';
import { makeKeySession, signInSheet } from '/trade/key.js?cb=a719d4d2';
import { openBtcWallet } from '/trade/btc-session.js?cb=1cfd7196';
import { makeTacitSession } from '/tacit-session.js?cb=4636e436';
import { isPasskeyAvailable } from '/prf-wallet.js';
import { secp, keccak_256, bytesToHex, hexToBytes } from '/vendor/tacit-deps.min.js';
import { GOV_NETWORK, PROPOSE_FLOOR_TAC, CATEGORIES, voteMessage, proposeMessage, proposeBindId, delegateMessage } from '/govern/message.js?cb=a81f3d7c';
import { invaderSvg } from '/prove/invader.js?cb=e8a5ec59';
import { watchPfps } from '/pfp.js?cb=2d28dd31';
import { keepOpen, markSeen, openOf } from '/gov-open.js?cb=d0a8b85f';
import { weiTag, watchWeiNames } from '/wei-names.js?cb=5c01b5fc';
import '/relay-route.js?cb=77837441';   // the relay API's private-route fetch (globalThis.__tacitRelayFetch), for the writes that carry a proof
watchPfps();      // the chosen pictures of the addresses drawn here (pfp.js)
watchWeiNames();  // and the .wei names of the proposer, voters and delegates (wei-names.js)

// TAC holders signal on proposals here, from either chain or both at once.
//   Ethereum: the holder's wallet signs a message (nothing is sent on chain) and the API reads the TAC it held at the proposal's snapshot block.
//   Bitcoin: the holder opens their Tacit wallet (an Ethereum wallet's signature, a passkey or a Bitcoin wallet, the site's usual sign-in) and tacit.js,
//   loaded only then, proves the TAC they held clears a tier without showing the exact amount: the same proof the classic app makes.
//   Tacit chain: the same Tacit wallet also holds TAC on the Tacit chain; chain.js (loaded only for that) proves, with the chain's own spend proof that
//   is never landed, that the notes held at the proposal's snapshot clear a tier. The amount stays private; the vote itself (choice, tier, the nullifier of each note it used) is public.
//   Opening a proposal from an Ethereum wallet that holds under the floor takes the same kind of proof for the rest: the API records the tier, not the notes.
// Each chain's vote is its own, counted in one tally; this page shows the sides apart.
const TACIT_URL = '/tacit.js?cb=a8bac903';
const CHAIN_URL = '/govern/chain.js?cb=39f090ee';
const TAC_BASE = 10n ** 8n;
const q = (p) => `${API}/governance${p}${p.includes('?') ? '&' : '?'}network=${GOV_NETWORK}`;
const S = {
  filter: 'active', list: null, loadErr: '', p: null, route: { name: 'list' }, draft: null, choice: undefined, busy: false, tip: false, note: '', bad: false,
  chainOpen: undefined,                                           // whether the API counts Tacit chain TAC toward opening a proposal
  bal: null, weight: undefined,                                   // Ethereum: TAC now, and at the open proposal's snapshot (18 decimals)
  btc: null, btcReading: false, btcErr: '',                       // Bitcoin: TAC held by the open Tacit wallet (8 decimals)
  coins: null,                                                    // and how it is held: { coins, provable, maxCoins }, a proof combines at most maxCoins of them
  use: { eth: true, btc: true, chain: true }, tier: null, tierOwn: false, own: '', from: null, ctier: 'all',   // the ballot's sources, the Bitcoin tier, which chain opens a proposal, the Tacit chain tier (a cap, or 'all')
  steps: {},                                                      // per source, what happened on the last cast
  dg: { avail: undefined, me: null, toYou: null, on: null, to: '', rights: 'vote', res: null },   // delegation: whether the API has it, who this wallet points at, who points at it, what it does on the open proposal, the form
};
const say = (text, bad = false) => {
  S.note = text; S.bad = bad;
  const el = $('#note'); if (!el) return;
  el.className = `status${bad ? ' err' : ''}`; el.textContent = text;
  const box = text && el.closest('#vote-slot');      // the ballot's card scrolls in a short window, and its button stays at the foot: the message is under it
  if (box && box.scrollHeight > box.clientHeight) box.scrollTop = box.scrollHeight;
};

// ── the two ways in ──
const conn = makeConnect({
  describe: 'tacit gov: vote on TAC proposals', name: 'tacit gov', rewards: false,
  say: (t, b) => say(t, b), busy: () => S.busy, onChange: () => { S.bal = null; S.weight = undefined; S.dg.me = null; S.dg.toYou = null; S.dg.on = null; render(); readBalance(); readWeight(); readDelegation(); readCarry(); },
});
const W = conn.W;
$('#wallet-chip').hidden = false;
let TS = null;
const keyS = makeKeySession({
  moved: (why) => { keyS.lock(); S.btc = null; S.coins = null; say(why, true); render(); }, busy: () => S.busy,
  ways: { btc: (k) => TS.turn(() => openBtcWallet(TS.T, { k, tPriv: TS.tPriv, passkey: isPasskeyAvailable() })), btcSeen: () => !!(window.btc_providers?.length || window.XverseProviders?.BitcoinProvider || window.LeatherProvider || window.unisat) },
});
TS = makeTacitSession({ url: TACIT_URL, key: () => (keyS.unlocked ? { pubHex: keyS.key.pubHex, priv: bytesToHex(keyS.priv()) } : null), secp, bytesToHex, hexToBytes });
const tacitOn = () => keyS.unlocked;
const gov = (fn) => TS.withKey((T) => fn(T.governanceApi()));
keyS.onChange(() => { S.btc = null; S.coins = null; S.btcErr = ''; S.tier = null; S.tierOwn = false; S.own = ''; S.tip = false; chainReset(); render(); if (tacitOn()) { readBtc(); if (S.route.name === 'detail' ? chainCap(S.p) : chainOpenList()) readChain(S.route.name === 'detail' ? S.p : null); } });
const signIn = () => signInSheet(keyS, { why: 'Open your Tacit wallet to vote with the TAC it holds on Bitcoin or the Tacit chain. Your exact balance stays private.' }).catch(() => {});

// ── data ──
// a vote or a proposal that carries proofs goes through the private route (dapp/private-route.js apiFetch), so the API sees a forwarder and not the voter
const routed = (u, i) => (globalThis.__tacitRelayFetch || fetch)(u, i);
async function getJson(path, init, f = fetch) {
  const r = await f(q(path), { signal: AbortSignal.timeout(30e3), ...init });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `The server answered ${r.status}.`), { status: r.status, body: j });
  return j;
}
// a quiet refresh keeps the last good data on screen when a read fails; the error shows only when nothing has loaded
async function loadList({ quiet = false } = {}) {
  if (!quiet) { S.loadErr = ''; render(); }
  let read = false;
  try { const j = await getJson('/proposals'); S.list = j.proposals || []; S.chainOpen = j.chain_open === true; S.loadErr = ''; read = true; } catch { if (!quiet || !S.list) S.loadErr = 'Could not load proposals. Try again in a moment.'; }
  // the dot on $TAC is for an open vote this browser has not shown: the list read here is what is open, and listing it is showing it
  if (read) { keepOpen(S.list); if (S.route.name === 'list') markSeen(openOf(S.list).map((p) => p.id)); }
  if (S.route.name === 'list') { render(); if (chainOpenList()) readChain(null); }
}
const sameTally = (a, b) => a?.status === b?.status && JSON.stringify(a?.tally) === JSON.stringify(b?.tally);
async function loadProposal(id, { quiet = false } = {}) {
  if (!quiet) { S.p = null; S.loadErr = ''; render(); }
  const had = S.p?.id === id ? S.p : null;
  let moved = false;
  try {
    // a refresh reads the proposal alone first; the vote list is fetched again only when the tally moved
    let p = had?.votes ? (await getJson(`/proposal/${id}`)).proposal : null;
    if (p && sameTally(p, had)) p.votes = had.votes;
    else p = (await getJson(`/proposal/${id}?votes=1`)).proposal;
    if (S.route.id !== id) return;
    moved = !!had && !sameTally(p, had);      // a vote came in: who is counted for whom may have changed with it
    S.p = p; S.loadErr = ''; markSeen([id]);
  } catch (e) {
    if (S.route.id !== id) return;
    if (!had) S.loadErr = e.status === 404 ? 'No such proposal.' : 'Could not load this proposal. Try again in a moment.';
  }
  render(); readWeight(); readCarry(moved); if (chainCap(S.p)) readChain(S.p);
}
const balanceCall = (who, block) => rpc('eth_call', [{ to: TAC_ERC20, data: `0x70a08231${'0'.repeat(24)}${who.slice(2).toLowerCase()}` }, block]);
async function readBalance() {
  const who = W.account; if (!who) return;
  try {
    const raw = await balanceCall(who, 'latest');
    if (who === W.account && /^0x[0-9a-fA-F]{64}$/.test(raw || '')) { S.bal = BigInt(raw); render(); }
  } catch { /* the balance line stays empty */ }
}
// the holder's Ethereum weight on this proposal: the TAC held at its snapshot block (an archive answer; left out when the nodes cannot give one)
async function readWeight() {
  const who = W.account, p = S.p;
  if (!who || !p || p.status !== 'active' || !Number.isInteger(p.eth_snapshot_block) || S.weight !== undefined) return;
  try {
    const raw = await balanceCall(who, `0x${p.eth_snapshot_block.toString(16)}`);
    if (S.p?.id === p.id && who === W.account && /^0x[0-9a-fA-F]{64}$/.test(raw || '')) { S.weight = BigInt(raw); render(); }
  } catch { /* no archive answer */ }
}
// who this wallet hands its TAC to, and who hands theirs to it. An API without delegation answers 404: the page then leaves delegation out.
async function readDelegation() {
  const who = W.account; if (!who) return;
  try {
    const j = await getJson(`/delegation?address=${who.toLowerCase()}`);
    if (who === W.account) { S.dg.avail = true; S.dg.me = j.delegate || null; S.dg.toYou = j.delegated_to_you || null; render(); }
  } catch (e) { if (e.status === 404 || e.status === 405) { S.dg.avail = false; render(); } }
}
// what delegation does on the open proposal, as the API reads it (a vote there reads it the same way): the TAC held now by those who delegate
// to this wallet says nothing of that, since only what was signed before the proposal opened counts on it
let carryTries = 0;     // how many times in a row a count still under way has been asked again
let carryFor = null, carryTimer = 0;   // the read in flight (wallet and proposal), and the wait before the next one
async function readCarry(again = false) {
  const who = W.account, p = S.p, got = S.dg.on;
  if (!who || !p || p.status !== 'active' || (!again && got?.id === p.id && got.who === who && !got.unread)) return;
  const key = `${who}:${p.id}`;
  if (carryFor === key) return;          // that read is already out: a second one would only double the pace of the asking again
  clearTimeout(carryTimer); carryFor = key;
  try {
    const j = await getJson(`/delegation?address=${who.toLowerCase()}&proposal=${p.id}`);
    if (who === W.account && S.p?.id === p.id && j.on_proposal) {
      S.dg.on = { ...j.on_proposal, who }; render();
      // each read moves the count on by one page: ask again until it is whole
      if (j.on_proposal.counting && carryTries++ < 60) carryTimer = setTimeout(() => { if (W.account === who && S.p?.id === p.id) readCarry(true); }, 3000);
      else carryTries = 0;
    }
  } catch { /* the ballot says nothing of delegated TAC */ }
  finally { if (carryFor === key) carryFor = null; }
}
// whether the API has delegation at all, asked once on load so the page offers it only where it works (a wallet is not needed for that)
async function probeDelegation() {
  try { await getJson('/delegation?address=0x0000000000000000000000000000000000000001'); S.dg.avail = true; }
  catch (e) { if (e.status === 404 || e.status === 405) S.dg.avail = false; }
  render();
}
// asked once when the new-proposal form is the first thing opened (otherwise the list has said it)
async function probeChainOpen() {
  if (S.chainOpen !== undefined) return;
  try { S.chainOpen = (await getJson('/proposals')).chain_open === true; render(); } catch { /* asked again with the next list */ }
}
// the TAC the open Tacit wallet holds on Bitcoin (a scan of its coins, done by tacit.js)
let btcSeq = 0;
async function readBtc() {
  if (!tacitOn()) return;
  const seq = ++btcSeq, pub = keyS.key.pubHex;
  S.btcReading = true; S.btcErr = ''; render();
  try {
    const r = await gov(async (g) => ({ v: await g.readTacBalance({ rescan: true }), c: g.tacCoins ? g.tacCoins() : null }));
    if (seq === btcSeq && keyS.key?.pubHex === pub) { S.btc = BigInt(r.v || 0); S.coins = r.c; }
  } catch { if (seq === btcSeq) S.btcErr = 'Could not read your Bitcoin TAC. Try again in a moment.'; }
  finally { if (seq === btcSeq) { S.btcReading = false; render(); } }
}

// the TAC the open Tacit wallet holds on the Tacit chain, and what it counts for on the open proposal. The chain code (the chain's notes, its prover) is
// loaded only now: on a proposal that takes chain votes with a Tacit wallet open, or when the holder asks the side card to check.
const freshChain = () => ({ h: null, pub: null, reading: false, err: '', wait: '', worth: null, pq: null, snap: null, snapId: null, plan: null, planned: false });
let CH = freshChain(), chainSeq = 0;
function chainReset() { try { CH.h?.close(); } catch { /* nothing to close */ } chainSeq++; CH = freshChain(); }
const chainCap = (p) => !!p && p.chain_vote === true;
// on the list: is any open proposal one that takes chain votes (then the side card shows what the Tacit wallet holds there)
const chainOpenList = () => !!(tacitOn() && S.list && S.list.some((p) => chainCap(p) && p.status === 'active'));
async function chainOpen() {
  if (!tacitOn()) throw new Error('Open your Tacit wallet first.');
  if (CH.h && CH.pub === keyS.key.pubHex) return CH.h;
  const m = await import(CHAIN_URL);
  CH.h = m.openChain({ priv: keyS.priv(), rpc });
  CH.pub = keyS.key.pubHex;
  return CH.h;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The API counts the TAC delegated to an address a page of holders at a time and answers 503 `counting` until it has them all, recording nothing.
// The same signed request is sent again after its `retry_after`, for up to two minutes; `wait` is told how many holders have been checked.
async function whileCounting(send, wait) {
  const t0 = Date.now();
  for (;;) {
    try { return await send(); }
    catch (e) {
      if (e.status !== 503 || !e.body?.counting || Date.now() - t0 > 120e3) throw e;
      if (wait) wait(Number(e.body.progress?.read) || 0);
      await sleep(Math.min(20, Math.max(1, Number(e.body.retry_after) || 3)) * 1000);
    }
  }
}
// The API reads the chain up to the proposal's snapshot before it answers; the first holder to ask may wait for it (503 with retry_after).
async function chainSnapshot(p, seq) {
  const t0 = Date.now();
  for (;;) {
    try { return (await getJson(`/proposal/${p.id}/chain`)).snapshot; }
    catch (e) {
      if (e.status !== 503 || !e.body?.preparing || Date.now() - t0 > 120e3) throw e;
      CH.wait = 'The API is still reading the chain up to this proposal’s snapshot…'; chainPaint();
      await sleep(Math.min(20, Math.max(3, Number(e.body.retry_after) || 8)) * 1000);
      if (seq !== chainSeq) return null;
    }
  }
}
function chainWords(e) {
  const m = String(e?.message || '');
  if (e?.status === 409) return 'Tacit chain TAC cannot vote on this proposal.';
  if (e?.status === 501) return 'Tacit chain voting is not available yet.';
  if (e?.status === 503 || e?.code === 'gov-leader-behind' || /still reading the chain/.test(m)) return 'The chain could not be read just now. Try again in a minute.';
  if (e?.code === 'gov-snapshot') return 'This proposal’s snapshot does not match the Tacit chain, so it cannot count.';
  return 'Could not read your Tacit chain TAC. Try again in a moment.';
}
// A part of the page that changes while the chain is read, without rebuilding the form (the holder may be choosing)
function chainPaint() { if (S.route.name === 'detail' && S.p && !S.busy) { const el = $('#src-chain'); if (el && chainCap(S.p)) { el.outerHTML = chainRow(sources(S.p).chain, S.p); wireChain(); } } renderSide(); }
// p: the open proposal, or null to read only the balance (the side card's Check)
async function readChain(p) {
  if (!tacitOn() || CH.reading) return;
  const withPlan = chainCap(p) && p.status === 'active', seq = ++chainSeq;
  if (!withPlan && CH.worth != null) return;
  if (withPlan && CH.planned && CH.snapId === p.id) return;
  CH.reading = true; CH.err = ''; CH.wait = '';
  try {
    chainPaint();
    const h = await chainOpen();
    if (CH.worth == null) { const r = await h.read(); if (seq !== chainSeq) return; CH.worth = r.worth; CH.pq = r.pq; }
    if (withPlan) {
      const snap = await chainSnapshot(p, seq);
      if (seq !== chainSeq || !snap) return;
      CH.snap = snap; CH.snapId = p.id;
      CH.plan = await h.plan(snap);
      if (seq !== chainSeq) return;
      CH.planned = true;
    }
  } catch (e) { if (seq === chainSeq) CH.err = chainWords(e); }
  finally {
    if (seq === chainSeq) {
      CH.reading = false; CH.wait = ''; render();
      // the holder moved to another proposal while this one was read
      const q = S.p;
      if (q && q !== p && chainCap(q) && q.status === 'active' && !(CH.planned && CH.snapId === q.id)) setTimeout(() => readChain(S.p), 0);
    }
  }
}

// ── format ──
const big = (x) => { try { return BigInt(x || '0'); } catch { return 0n; } };
const fmtTac = (base) => fmtUnits(big(base), 8, 2);
const pctOf = (w, sum) => (sum > 0n ? Number((w * 1000n) / sum) / 10 : 0);
const TIERS = [1n, 10n, 100n, 1000n, 10000n, 100000n].map((t) => t * TAC_BASE);    // the balance tiers a Bitcoin vote proves (worker GOV_TIERS)
// A proposal opened with a step (`tier_step`, 1 TAC) takes any whole multiple of it as a Bitcoin vote's threshold, where one opened before takes
// the six tiers only. On offer there: these marks, and a box for an amount of the holder's own, up to what the coins reach (`mostFor`). The page
// starts on the highest mark and not on the most, so that nobody shows what they hold to the TAC without choosing to.
const MARKS = [1n, 10n, 100n, 1000n, 2500n, 5000n, 10000n, 25000n, 50000n, 75000n, 100000n].map((t) => t * TAC_BASE);
const stepOf = (p) => { try { const s = p?.tier_step ? BigInt(p.tier_step) : 0n; return s > 0n ? s : 0n; } catch { return 0n; } };
// the thresholds listed for `v` TAC on proposal `p`, ascending
const tiersFor = (v, p = null) => { const held = v ?? 0n, step = stepOf(p); return (step ? MARKS.filter((m) => m % step === 0n) : TIERS).filter((t) => t <= held); };
// the most `v` TAC can prove there: the largest whole multiple of the step, or the highest tier where there is no step
const mostFor = (v, p = null) => { const held = v ?? 0n, step = stepOf(p); return step ? (held / step) * step : (tiersFor(held, p).pop() ?? 0n); };
// What is typed in the box, read as it stands: the box is never rewritten and the amount is never changed to fit, because the amount proved is
// public. A whole number of TAC, plain (2500) or grouped in threes (2,500 or 2 500), ".00" allowed after it; full-width digits count. Anything
// else, and anything over `most`, is refused with why. { tier } when it can be proved, { why } when not.
const OWN_FORM = /^(\d+|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{0,2}(?: \d{3})+)(?:\.0{1,2})?$/;
function ownTier(text, p, most) {
  const typed = String(text ?? '').normalize('NFKC').trim(), step = stepOf(p), upTo = fmtTac(most);
  if (!typed || !step) return { why: `Type how much TAC to prove, a whole number up to ${upTo}.` };
  const m = OWN_FORM.exec(typed), v = m ? BigInt(m[1].replace(/[, ]/g, '')) * TAC_BASE : 0n;
  if (v <= 0n) return { why: `Write a whole number of TAC, like 2500 or 2,500, up to ${upTo}.` };
  if (v > most) return { why: `That is more than one vote can prove here: up to ${upTo} TAC.` };
  if (v % step !== 0n) return { why: `Write a multiple of ${fmtTac(step)} TAC.` };
  return { tier: v };
}
// what the vote button adds while the box is in use: the amount that will be proved, so it is read before it is sent
const ownTail = (tier, more) => (tier ? ` · ≥\u00a0${fmtTac(tier)}\u00a0TAC${more ? ' on Bitcoin' : ''}` : '');      // (the amount wraps as one piece)
const provableTac = () => (S.coins ? S.coins.provable : S.btc);       // the most one Bitcoin proof can show; the balance when the wallet cannot say
const floorBtc = BigInt(PROPOSE_FLOOR_TAC) * TAC_BASE, floorEth = BigInt(PROPOSE_FLOOR_TAC) * 10n ** 18n;
function left(endsAt) {
  const s = endsAt - Math.floor(Date.now() / 1000);
  if (s <= 0) return 'ended';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d ${h}h left` : h > 0 ? `${h}h ${m}m left` : `${m}m left`;
}
const pill = (p) => {
  const [cls, word] = p.status === 'active' ? ['live', 'Open'] : p.status === 'ended' ? ['wait', 'To tally'] : p.result?.passed ? ['done', 'Passed'] : ['shut', 'Closed'];
  return `<span class="pill ${cls}">${word}</span>`;
};
const when = (p) => (p.status === 'active' ? left(p.voting_ends_at) : `ended ${new Date(p.voting_ends_at * 1000).toLocaleDateString()}`);
const totals = (p) => (p.tally?.totals || []).map(big);
// The yes / no / abstain rule of a new proposal (govChoiceSide in worker/src/governance.js): every choice is on a side, "Yes" or "Yes: …",
// "No" or "No: …", and "Abstain" once. The sides decide: it passes when the quorum is met and Yes holds more TAC than No, and Abstain counts
// toward the quorum only. A proposal opened before the rule carries no `choice_rule` and is counted choice by choice, as it always was.
const CHOICE_RULE = 'yes-no-abstain-1';
const SIDES = [['yes', 'Yes'], ['no', 'No'], ['abstain', 'Abstain']];
const sideOf = (c) => (c === 'Abstain' ? 'abstain' : c === 'Yes' || /^Yes: \S/.test(c) ? 'yes' : c === 'No' || /^No: \S/.test(c) ? 'no' : null);
// the TAC on each side of a proposal opened under the rule (t: its totals), or null for one opened before it
const sidesOf = (p, t) => {
  if (p?.choice_rule !== CHOICE_RULE) return null;
  const sd = { yes: 0n, no: 0n, abstain: 0n };
  (p.choices || []).forEach((c, i) => { const k = sideOf(c); if (k) sd[k] += t[i] ?? 0n; });
  return sd;
};
// a ruled proposal's choices side by side, Yes then No then Abstain, each side's in the order listed: [{ k, l, idx }] (idx: indexes into
// p.choices), or null for a proposal opened before the rule (or one whose choices are not all on a side, which is then drawn choice by choice)
const groupsOf = (p) => {
  if (p?.choice_rule !== CHOICE_RULE || !(p.choices || []).every(sideOf)) return null;
  return SIDES.map(([k, l]) => ({ k, l, idx: p.choices.map((c, i) => (sideOf(c) === k ? i : -1)).filter((i) => i >= 0) })).filter((g) => g.idx.length);
};
// an option's own words inside its side's group: "Yes: at 10%" is "at 10%", and the plain side is itself
const wordsOf = (c, l) => (c.startsWith(`${l}: `) ? c.slice(l.length + 2) : c);
// a ruled choice as a row names it: the side in the title face, and the option's words after it when it has any
const sideName = (c) => { const k = sideOf(c), l = SIDES.find(([x]) => x === k)[1], w = wordsOf(c, l); return `<span class="gside">${l}</span>${w === c ? '' : `<span class="gwords">${esc(w)}</span>`}`; };
// the choices a draft makes: a row left empty is the plain side ("Yes"), a row with words is that side's option ("Yes: at 10%"). A row that
// repeats its own side in front ("Yes: at 10%" typed into a Yes row, or just "yes") is read as its words, so the side is not said twice;
// only a colon or a comma after it counts, so "No one objects" keeps its first word.
const rowWords = (x, l) => String(x ?? '').trim().replace(/\s+/g, ' ').replace(new RegExp(`^${l}(?:\\s*:\\s*|,\\s+|$)`, 'i'), '').trim();
const draftChoices = (d) => [...['yes', 'no'].flatMap((k) => d[k].map((x) => { const l = k === 'yes' ? 'Yes' : 'No', w = rowWords(x, l); return w ? `${l}: ${w}` : l; })), 'Abstain'];
const isAddr = (v) => /^0x[0-9a-fA-F]{40}$/.test(v || '');
const isBtc = (v) => v.kind === 'private';
const isChain = (v) => v.kind === 'private-chain';
const isTier = (v) => isBtc(v) || isChain(v);                  // a vote that proves a tier rather than reads a balance
// a face for every holder: the zOrgz invader their address (or Bitcoin key) picks, as the prover and praxis pages draw it
const faces = new Map();
function face(key, px = 28) {
  const k = isAddr(key) ? key.toLowerCase() : /^[0-9a-f]{66}$/i.test(key || '') ? `0x${key}` : '';
  if (!k) return '';
  if (!faces.has(k)) { let src = ''; try { src = `data:image/svg+xml;base64,${btoa(invaderSvg(k, 128))}`; } catch { /* no face */ } faces.set(k, src); }
  const src = faces.get(k);
  return src ? `<img class="inv" src="${src}"${isAddr(key) ? ` data-pfp="${k}"` : ''} width="${px}" height="${px}" alt="">` : '';
}
const keyLabel = (hex) => `key ${esc(String(hex || '').slice(0, 8))}…`;
const proposer = (p) => `<span class="who-f">${face(p.proposer_pubkey, 22)}${isAddr(p.proposer_pubkey) ? weiTag(p.proposer_pubkey, addrView(p.proposer_pubkey, 4), { both: true }) : `Bitcoin ${keyLabel(p.proposer_pubkey)}`}</span>`;
// per choice, the TAC from each chain, from the proposal's vote list (a Bitcoin vote counts its proven tier)
function lanes(p) {
  const n = p.choices.length, btc = new Array(n).fill(0n), eth = new Array(n).fill(0n), chain = new Array(n).fill(0n);
  for (const v of p.votes || []) { const c = v.choice | 0; if (c < 0 || c >= n) continue; (isBtc(v) ? btc : isChain(v) ? chain : eth)[c] += big(v.weight); }
  return { btc, eth, chain };
}
const ago = (t) => { const s = Math.max(0, Math.floor(Date.now() / 1000) - t); return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };
const LANES = { btc: ['b', 'Bitcoin'], eth: ['e', 'Ethereum'], chain: ['c', 'Tacit chain'] };
const chainTag = (lane) => `<span class="lane ${LANES[lane][0]}">${LANES[lane][1]}</span>`;
// this holder's own votes on a proposal, per chain
const myVotes = (p) => ({
  eth: W.account ? (p.votes || []).find((v) => v.kind === 'public' && String(v.voter || '').toLowerCase() === W.account.toLowerCase()) : null,
  btc: tacitOn() ? (p.votes || []).find((v) => isBtc(v) && String(v.voter || '').toLowerCase() === keyS.key.pubHex) : null,
  chain: myChain(p),
});
// the vote this holder's notes cast: the one that names a nullifier of theirs (a vote names all it used)
function myChain(p) {
  const mine = new Set((CH.plan?.nullifiers || []).map((x) => String(x).toLowerCase()));
  if (!mine.size || CH.snapId !== p.id) return null;
  return (p.votes || []).find((v) => isChain(v) && (v.nfs || []).some((x) => mine.has(String(x).toLowerCase()))) || null;
}
const noteLabel = (voter) => `note ${esc(String(voter || '').replace(/^note-/, '').slice(0, 8))}…`;
const noteFace = (voter) => face(`0x${(String(voter || '').replace(/^note-/, '') + '0'.repeat(40)).slice(0, 40)}`, 32);

// ── views ──
// On a wide window the ballot sits in the right column, beside the proposal, and stays in view while the proposal is read; on a narrow one
// (one column) it stays where it is drawn, under the results and above the vote list.
const NARROW = matchMedia('(max-width: 860px)'), WIDE = { get matches() { return !NARROW.matches; } };      // (the stylesheet's own question, so a width between two whole pixels is on one side in both)
function render() {
  const root = $('#app'), gov = root.closest('.gov') || root, slot = $('#vote-slot');
  // the ballot's amount menu and box are rebuilt with everything else: the one the holder is in keeps the focus, and the box its caret
  // (and so does any other control of the page the keyboard is on: a pick, a source's tick, the "i")
  const at = document.activeElement, inGov = at && at !== document.body && gov.contains(at);
  const sel = !inGov ? '' : at.id ? `#${CSS.escape(at.id)}` : at.dataset?.src ? `input[data-src="${CSS.escape(at.dataset.src)}"]` : at.name === 'c' ? `#ballot input[name="c"][value="${CSS.escape(at.value)}"]` : '';
  let caret = null; try { if (sel && typeof at.selectionStart === 'number') caret = [at.selectionStart, at.selectionEnd]; } catch { /* a control with no caret */ }
  const held = sel ? { sel, caret } : null;
  const top = slot?.scrollTop || 0;
  root.innerHTML = S.route.name === 'new' ? newView() : S.route.name === 'detail' ? detailView() : S.route.name === 'delegate' ? delegateView() : listView();
  wire(root);
  // who voted is a card of its own under the proposal's, at any width. Beside the proposal the right column comes before it, so the keyboard
  // reaches the ballot before the list; in one column the right column is drawn last, and so it is put last
  const feedSlot = $('#feed-slot'), votes = root.querySelector('.sec.votes'), rail = slot?.parentElement;
  if (rail && feedSlot && rail.parentElement === gov && feedSlot.parentElement === gov) {
    if (WIDE.matches) { if (rail.nextElementSibling !== feedSlot) gov.insertBefore(rail, feedSlot); } else if (gov.lastElementChild !== rail) gov.appendChild(rail);
  }
  if (feedSlot) { feedSlot.replaceChildren(); if (votes) feedSlot.appendChild(votes); }
  const mv = root.querySelector('.ballot.mv'), beside = !!(slot && mv && WIDE.matches);
  if (slot) { slot.replaceChildren(); if (beside) { slot.appendChild(mv); slot.scrollTop = top; } }
  gov.classList.toggle('on-proposal', S.route.name === 'detail');      // a proposal's page has the wider right column from its first paint, ballot or not
  gov.classList.toggle('voting', beside);
  if (S.tip) { const box = $('#btc-info')?.parentElement; if (box) tipPlace(box); else S.tip = false; }
  renderSide();
  const back = held && gov.querySelector(held.sel);
  if (back && !back.disabled && back !== document.activeElement) { back.focus({ preventScroll: true }); if (held.caret) { try { back.setSelectionRange(held.caret[0], held.caret[1]); } catch { /* not a text box any more */ } } }
  const note = $('#note', gov);
  if (note && S.note) { note.className = `status${S.bad ? ' err' : ''}`; note.textContent = S.note; }
}
NARROW.addEventListener('change', () => {      // a proposal's page is laid out by width; elsewhere only the right column's place follows it
  if (S.route.name === 'detail') { render(); return; }
  const gov = $('.gov'), rail = $('.rail'), feedSlot = $('#feed-slot');
  if (!gov || !rail || !feedSlot) return;
  if (WIDE.matches) { if (rail.nextElementSibling !== feedSlot) gov.insertBefore(rail, feedSlot); } else if (gov.lastElementChild !== rail) gov.appendChild(rail);
});

// The "i" beside the Bitcoin amount. Its note shows on hover and on keyboard focus (the stylesheet's), and a press pins it open (a touch screen
// has neither). A second press, Escape, a press anywhere else and the focus moving on put it away; `shut` keeps it away while the pointer or
// the focus is still on the button. It opens downward where there is no room above it (the ballot's own scroll box would cut it off).
function tipPlace(box) {
  const tip = box.querySelector('.tip'), b = box.getBoundingClientRect(), frame = box.closest('#vote-slot')?.getBoundingClientRect();
  box.classList.toggle('below', b.top - Math.max(0, frame ? frame.top : 0) < tip.offsetHeight + 18);
}
function tipSet(on, shut = false) {
  S.tip = on;
  const box = $('#btc-info')?.parentElement; if (!box) return;
  if (on) tipPlace(box);
  box.classList.toggle('open', on); box.classList.toggle('shut', shut);
}
document.addEventListener('pointerdown', (e) => { if (S.tip && !e.target.closest?.('.info')) tipSet(false); });
document.addEventListener('focusin', (e) => { if (S.tip && !e.target.closest?.('.info')) tipSet(false); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const box = $('#btc-info')?.parentElement;
  if (box && (S.tip || box.matches(':hover') || box.contains(document.activeElement))) tipSet(false, true);
});
// the side card's delegation row: who this wallet hands its TAC to, and what is handed to it, each with a link to the delegate page
function dgSide() {
  const me = S.dg.me, y = S.dg.toYou, out = [];
  if (me) out.push(`To ${nameFor(me.to) ? esc(nameFor(me.to)) : weiTag(me.to, addrView(me.to, 4))} · <a href="#delegate" data-dg="form">Change</a>`);
  if (y?.count) out.push(`${esc(fmtTac(y.weight))} TAC to you · <a href="#delegate" data-dg="yours">View</a>`);
  return out.length ? out.join('<br>') : '<a href="#delegate" data-dg="form">Delegate your vote</a>';
}
// the holder's own TAC on each chain, and the way in to each
function renderSide() {
  const side = $('#side'); if (!side) return;
  const on = !!W.account, bt = tacitOn();
  const ethB = on ? (S.bal == null ? '…' : `${esc(fmtUnits(S.bal, 18, 2))} TAC`) : '';
  const btcB = bt ? (S.btcReading && S.btc == null ? 'Reading…' : S.btc == null ? '—' : `${esc(fmtTac(S.btc))} TAC`) : '';
  side.innerHTML = `<p class="eyebrow">Your TAC</p>
    <div class="acct">
      <div class="acct-h">${on ? face(W.account, 40) : '<span class="inv ph"></span>'}<div><span class="lane e">Ethereum</span><b class="num">${on ? ethB : 'Not connected'}</b><small>${on ? addrView(W.account, 4) : 'The TAC in your wallet'}</small></div></div>
      ${on ? '' : '<button class="btn ghost" type="button" id="side-connect">Connect wallet</button>'}
    </div>
    <div class="acct">
      <div class="acct-h">${bt ? face(keyS.key.pubHex, 40) : '<span class="inv ph"></span>'}<div><span class="lane b">Bitcoin</span><b class="num">${bt ? btcB : 'Not open'}</b><small>${bt ? `Tacit ${keyLabel(keyS.key.pubHex)} · <button class="linkbtn" type="button" id="btc-lock">lock</button>` : 'The TAC in your Tacit wallet, kept private'}</small></div></div>
      ${bt ? (S.btcErr ? `<p class="status err">${esc(S.btcErr)} <button class="linkbtn" type="button" id="btc-retry">Retry</button></p>` : '') : '<button class="btn ghost" type="button" id="side-tacit">Open Tacit wallet</button>'}
    </div>
    ${bt && (CH.worth != null || CH.reading || CH.err) ? `<div class="acct">
      <div class="acct-h">${face(keyS.key.pubHex, 40)}<div><span class="lane c">Tacit chain</span><b class="num">${CH.worth != null ? `${esc(fmtTac(CH.worth))} TAC` : CH.reading ? 'Reading…' : '—'}</b><small>${CH.err ? esc(CH.err) : CH.pq?.elsewhere ? 'Your PQ ID’s notes are on another device.' : S.chainOpen ? 'Votes, and counts toward opening a proposal' : 'Counts on proposals that take chain votes'}</small></div></div>
    </div>` : ''}
    <div class="side-rule"></div>
    <div class="kv"><span>To open a proposal</span><b class="num">${PROPOSE_FLOOR_TAC} TAC</b></div>
    ${S.dg.avail === false ? '' : `<div class="kv" id="dg-side"><span>Delegation</span><b>${dgSide()}</b></div>`}
    ${S.route.name === 'detail' ? '' : `<p class="note">A vote weighs the TAC held when its proposal opened. Vote from one chain or both at once: each counts on its own.</p>
    <p class="note">A Bitcoin vote proves the TAC you hold clears a tier (1, 10, 100… TAC) without showing the amount. On newer proposals it can prove any whole amount you pick: the amount you prove is public, so typing all you hold shows it. TAC on the Tacit chain votes by tier, from your notes, and nothing is spent.</p>`}`;
  $('#side-connect', side)?.addEventListener('click', () => conn.connect());
  $('#side-tacit', side)?.addEventListener('click', signIn);
  $('#btc-lock', side)?.addEventListener('click', () => { keyS.lock(); });
  $('#btc-retry', side)?.addEventListener('click', readBtc);
  // from another view these links open the delegate page; on it, a link to the page it is on takes you to the part it names
  side.querySelectorAll('[data-dg]').forEach((a) => a.addEventListener('click', (e) => {
    if (S.route.name !== 'delegate') return;
    e.preventDefault();
    if (a.dataset.dg === 'yours') { $('#dg-yours')?.scrollIntoView({ block: 'start' }); return; }
    const f = $('#dg-to');
    if (f) { f.scrollIntoView({ block: 'center' }); f.focus(); } else conn.connect();
  }));
}

function listView() {
  const chips = [['active', 'Open'], ['ended', 'To tally'], ['closed', 'Closed'], ['', 'All']]
    .map(([k, l]) => `<button class="chip-f${S.filter === k ? ' on' : ''}" type="button" data-f="${k}" aria-pressed="${S.filter === k}">${l}</button>`).join('');
  let body;
  if (S.loadErr) body = `<p class="status err">${esc(S.loadErr)} <button class="linkbtn" type="button" id="retry">Retry</button></p>`;
  else if (S.list === null) body = '<div class="skel"></div><div class="skel"></div>';
  else {
    const rows = S.list.filter((p) => !S.filter || p.status === S.filter).sort((a, b) => b.created_at - a.created_at);
    body = rows.length ? rows.map((p) => {
      const t = totals(p), sum = t.reduce((a, b) => a + b, 0n);
      let bi = 0; t.forEach((w, i) => { if (w > t[bi]) bi = i; });
      const sd = sidesOf(p, t), sk = sd && (sd.yes > sd.no ? 'yes' : sd.no > sd.yes ? 'no' : sd.yes > 0n ? 'level' : 'abstain');
      const lead = sum <= 0n ? '<span class="lead mute">No votes yet</span>'
        : !sd ? `<span class="lead">${esc(p.choices[bi])} · ${pctOf(t[bi], sum)}%</span>`
          : `<span class="lead">${sk === 'level' ? 'Yes and No level' : sk === 'abstain' ? 'Abstain only' : `${sk === 'yes' ? 'Yes' : 'No'} · ${pctOf(sd[sk], sum)}%`}</span>`;
      const tl = p.tally || {};
      return `<a class="prop" href="#${p.id}">
        <span class="prop-top">${pill(p)}<span class="mute">${esc(when(p))}</span></span>
        <span class="prop-t">${face(p.proposer_pubkey, 36)}<b>${esc(p.title)}</b></span>
        <span class="mini"><i style="width:${sum > 0n ? pctOf(sd ? sd[sk === 'no' ? 'no' : sk === 'abstain' ? 'abstain' : 'yes'] : t[bi], sum) : 0}%"></i></span>
        <span class="prop-meta">${lead}<span class="mute">${esc(fmtTac(tl.total_weight))} TAC · ${tl.private_voters || 0} Bitcoin · ${tl.public_voters || 0} Ethereum${tl.chain_voters ? ` · ${tl.chain_voters} Tacit chain` : ''}</span></span></a>`;
    }).join('') : `<div class="blank"><p>No ${S.filter === 'active' ? 'open ' : ''}proposals${S.filter ? '' : ' yet'}.</p><a class="linkbtn" href="#new">Open one</a></div>`;
  }
  return `<div class="bar"><div class="chips" role="group" aria-label="Show">${chips}</div><span class="bar-r">${S.dg.avail === false ? '' : '<a class="btn sm ghost" href="#delegate" id="to-delegate">Delegate</a>'}<a class="btn sm" href="#new">New proposal</a></span></div>
    <div class="props">${body}</div>`;
}

// the ballot's two sources: what each would count, and whether it can vote
function sources(p) {
  const mine = myVotes(p), noEth = !Number.isInteger(p.eth_snapshot_block);
  const eth = { key: 'eth', ready: !!W.account && !noEth, mine: mine.eth };
  // what delegation does on this proposal. Nothing is said to be carried until the API has said what is.
  const dg = W.account && S.dg.on?.id === p.id && S.dg.on.who === W.account ? S.dg.on : null;
  // (while the count is not whole, or when the plain list shows only a part of a long one, the vote is offered: the API waits for the full count)
  const mayCarry = dg?.counting ? true : dg && !dg.unread ? dg.count > 0 : !!S.dg.toYou?.count || !!S.dg.toYou?.truncated;
  eth.line = !W.account ? 'Connect a wallet to vote with its TAC.'
    : noEth ? 'This proposal opened without an Ethereum snapshot.'
      : S.weight == null ? 'Counts the TAC held at the snapshot block.'
        : S.weight > 0n ? `${fmtUnits(S.weight, 18, 2)} TAC, held at block ${p.eth_snapshot_block}.`
          : mayCarry ? `Held no TAC of its own at block ${p.eth_snapshot_block}.` : `Held no TAC at block ${p.eth_snapshot_block}, so it has no vote here.`;
  const holders = (k) => `${k} holder${k === 1 ? '' : 's'}`, named = (a) => nameFor(a) || `${a.slice(0, 6)}…${a.slice(-4)}`;
  if (dg?.count) eth.line += ` Also carries ${fmtTac(dg.weight)} TAC delegated to this wallet by ${holders(dg.count)}.`;
  if (dg?.voted) eth.line += ` ${holders(dg.voted)} delegating to this wallet voted directly, so that TAC is not added again.`;
  if (dg?.later) eth.line += ` ${holders(dg.later)} delegated to this wallet after this proposal opened: that TAC is not counted here. Vote it from the wallet that holds it.`;
  if (dg?.counting) eth.line += ` Still counting the TAC delegated to this wallet (${Number(dg.progress?.read) || 0} holders checked so far). A vote sent now waits for it.`;
  else if (dg?.unread) eth.line += ' TAC delegated to this wallet could not be checked just now.';
  if (dg?.delegate) eth.line += ` You delegated to ${named(dg.delegate.to)} before this opened: they vote with your TAC here unless you vote yourself.`;
  else if (dg && S.dg.me && S.weight !== 0n) eth.line += ` You delegated to ${named(S.dg.me.to)} after this proposal opened: vote from this wallet to count your TAC here.`;
  if (S.weight === 0n && !mayCarry) eth.ready = false;
  // a proof combines at most a few coins, so the tiers on offer are the ones the largest coins reach, not the whole balance
  const opts = tiersFor(provableTac(), p), most = mostFor(provableTac(), p);
  const split = S.btc != null && most < mostFor(S.btc, p);
  const splitNote = !split ? '' : ` Your ${fmtTac(S.btc)} TAC is in ${S.coins.coins} coins and a vote combines up to ${S.coins.maxCoins}, ${opts.length ? `so it can prove up to ≥ ${fmtTac(most)}` : 'which hold under the 1 TAC a vote needs'}. Gathering it into fewer coins would raise that.`;
  // own: the box is on offer (a proposal with a step); most: the most it takes
  const btc = { key: 'btc', ready: tacitOn() && opts.length > 0, mine: mine.btc, opts, most, own: stepOf(p) > 0n && opts.length > 0 };
  btc.line = !tacitOn() ? 'Open your Tacit wallet to vote with the TAC it holds.'
    : S.btc == null ? (S.btcReading ? 'Reading your Bitcoin TAC…' : 'Your Bitcoin TAC could not be read.')
      : !opts.length ? (split ? splitNote.trim() : `Holds ${fmtTac(S.btc)} TAC, under the 1 TAC a vote needs.`) : `Proves you hold at least the ${btc.own ? 'amount' : 'tier'} you pick. ${btc.own ? 'What you hold' : 'The amount'} stays private.${!btc.own ? '' : S.tierOwn ? ` Type a whole amount of TAC, up to ${fmtTac(most)}.` : most > opts[opts.length - 1] ? ` To count more, pick “Other amount”: up to ${fmtTac(most)}.` : ''}${splitNote}`;
  return chainCap(p) ? { eth, btc, chain: chainSource(p) } : { eth, btc };
}
// The Tacit chain source: what the holder's chain notes count for at this proposal's snapshot. Its proofs take a while, so the line says how many.
function chainSource(p) {
  const plan = CH.snapId === p.id && CH.planned ? CH.plan : null, snap = CH.snapId === p.id ? CH.snap : null;
  const mine = myVotes(p).chain, c = { key: 'chain', ready: false, mine, opts: [], hot: false, retry: false, fine: '' };
  if (!tacitOn()) { c.line = 'Open your Tacit wallet to vote with the TAC it holds on the Tacit chain.'; return c; }
  if (CH.err) { c.line = CH.err; c.retry = true; return c; }
  if (CH.reading || !plan) { c.line = CH.wait || (CH.worth != null ? 'Checking which of your notes count at this proposal’s snapshot…' : 'Reading your Tacit chain notes…'); return c; }
  const block = snap.eth_block;
  if (CH.pq?.elsewhere) c.fine = ' Your PQ ID’s notes are on another device, so this one cannot count them.';
  if (!plan.eligible) {
    c.line = (CH.worth ?? 0n) > 0n ? `Your Tacit chain TAC arrived after this proposal opened (block ${block}), so it has no vote here.` : `You hold no TAC on the Tacit chain at block ${block}.`;
    c.line += c.fine; c.fine = ''; return c;
  }
  if (!plan.weight) { c.line = `Your Tacit chain notes hold under the 1 TAC a vote needs at block ${block}.${c.fine}`; c.fine = ''; return c; }
  const top = plan.proofs[0].tier, cap = S.ctier !== 'all' && BigInt(S.ctier) <= top ? BigInt(S.ctier) : null;
  c.opts = TIERS.filter((t) => t <= top).reverse();
  c.ready = true; c.hot = !mine;
  const weight = cap ?? plan.weight, proofs = cap ? 1 : plan.proofs.length, notes = cap ? 1 : plan.usedNotes;
  c.line = `Counts as at least ${fmtTac(weight)} TAC from ${notes} note${notes === 1 ? '' : 's'} held at block ${block}. Nothing is spent or moved. ${proofs === 1 ? 'One proof' : `${proofs} proofs`}, up to a minute each on this page.`;
  const left = plan.eligible - plan.usedNotes;
  if (!cap && left > 0 && plan.leftUnits >= TAC_BASE) c.line += ` ${left} more note${left === 1 ? '' : 's'} (${fmtTac(plan.leftUnits)} TAC) ${left === 1 ? 'is' : 'are'} not covered: a vote combines at most 8; merge your notes on the chain page to count them.`;
  c.line += c.fine;
  return c;
}
// the box is in use: picked, and on offer on this proposal (one without a step has no box, whatever was picked on another)
const ownOn = (s) => S.tierOwn && s.own;
// one source of the ballot: its line, what it voted before, the tier to pick, and the way in when it is closed
function srcRow(s, name, p) {
  const st = S.stepsFor === p.id ? S.steps[s.key] : undefined, on = S.use[s.key] && s.ready;      // (a vote's lines are its proposal's: one being read for minutes is not shown under another the holder has opened meanwhile)
  return `<label class="src${s.ready ? '' : ' off'}${on ? ' on' : ''}${s.hot ? ' hot' : ''}" id="src-${s.key}">
    <input type="checkbox" data-src="${s.key}" aria-label="Vote with ${esc(name.replace(/^Your /, 'your '))}" ${on ? 'checked' : ''} ${s.ready ? '' : 'disabled'}>
    <span class="src-b"><span class="tags">${chainTag(s.key)}${s.key === 'chain' ? '<i class="new">New</i>' : ''}</span><span class="src-l">${esc(name)}</span>
      <small>${esc(s.line)}${s.mine ? ` <b>Voted ${esc(p.choices[s.mine.choice] ?? '')}${isTier(s.mine) ? ` at ${esc(fmtTac(s.mine.weight))} TAC` : ''}.</b>` : ''}</small>
      ${s.key === 'chain' && s.ready ? '<small class="fine">The amount stays private. Your choice, the tier and a code for each note used (its nullifier) are public.</small>' : ''}
      ${st ? `<small class="${st.bad ? 'err' : st.ok ? 'ok' : ''}" id="step-${s.key}">${esc(st.text)}</small>` : ''}</span>
    ${s.key === 'btc' && s.ready ? `<span class="tierw"><span class="tier-r"><select class="fld tier" id="tier" aria-label="${s.own ? 'Amount' : 'Tier'} to prove"${S.busy ? ' disabled' : ''}>${s.opts.map((v) => `<option value="${v}"${!ownOn(s) && S.tier === v ? ' selected' : ''}>≥ ${fmtTac(v)}</option>`).join('')}${s.own ? `<option value="own"${ownOn(s) ? ' selected' : ''}>Other amount…</option>` : ''}</select><span class="info${S.tip ? ' open' : ''}"><button type="button" class="info-b" id="btc-info" aria-label="What a Bitcoin vote shows" aria-describedby="btc-tip">i</button><span class="tip" role="tooltip" id="btc-tip">${s.own
      ? 'A Bitcoin vote proves you hold at least the amount you pick, and nothing more: what you hold stays private. Pick a round mark, or type any whole amount. The amount you prove is public, so typing all you hold shows it.'
      : 'A Bitcoin vote proves the TAC you hold clears a tier (1, 10, 100… TAC) without showing the amount. The tier you pick is public; what you hold is not.'}</span></span></span>${ownOn(s) ? `<input class="fld tier own" id="own" type="text" inputmode="numeric" autocomplete="off" maxlength="24" value="${esc(S.own)}"${S.busy ? ' disabled' : ''} placeholder="up to ${esc(fmtTac(s.most))}" aria-label="TAC to prove, up to ${esc(fmtTac(s.most))}">` : ''}</span>` : ''}
    ${s.key === 'chain' && s.ready ? `<select class="fld tier" id="ctier" aria-label="Tier to prove">${[['all', `All, ≥ ${fmtTac(CH.plan.weight)}`], ...s.opts.map((v) => [String(v), `≥ ${fmtTac(v)}`])].map(([v, l]) => `<option value="${v}"${S.ctier === v ? ' selected' : ''}>${l}</option>`).join('')}</select>` : ''}
    ${!s.ready && s.key === 'eth' && !W.account ? '<button class="linkbtn" type="button" id="b-eth">Connect</button>' : ''}
    ${!s.ready && s.key === 'btc' && !tacitOn() ? '<button class="linkbtn" type="button" id="b-btc">Open</button>' : ''}
    ${!s.ready && s.key === 'chain' && !tacitOn() ? '<button class="linkbtn" type="button" id="b-chain">Open</button>' : ''}
    ${!s.ready && s.key === 'chain' && s.retry ? '<button class="linkbtn" type="button" id="c-retry">Retry</button>' : ''}
  </label>`;
}
const chainRow = (s, p) => srcRow(s, 'Your Tacit chain TAC', p);
function wireChain(root = document) {
  $('#ctier', root)?.addEventListener('change', (e) => { S.ctier = e.target.value; chainPaint(); });
  $('#b-chain', root)?.addEventListener('click', (e) => { e.preventDefault(); signIn(); });
  $('#c-retry', root)?.addEventListener('click', (e) => { e.preventDefault(); CH.planned = false; CH.err = ''; readChain(S.p); });
  const box = $('#src-chain input', root);
  if (box) box.onchange = () => { S.use.chain = box.checked; render(); };
}
function detailView() {
  const p = S.p;
  const back = '<p class="eyebrow"><a href="#">← All proposals</a></p>';
  if (S.loadErr) return `${back}<p class="status err">${esc(S.loadErr)} <button class="linkbtn" type="button" id="retry">Retry</button></p>`;
  if (!p) return `${back}<div class="skel tall"></div>`;
  const t = totals(p), sum = t.reduce((a, b) => a + b, 0n), L = lanes(p);
  const btcSum = L.btc.reduce((a, b) => a + b, 0n), ethSum = L.eth.reduce((a, b) => a + b, 0n), chainSum = L.chain.reduce((a, b) => a + b, 0n);
  const showChain = chainCap(p) || chainSum > 0n || (p.tally?.chain_voters || 0) > 0;
  const quorum = big(p.quorum);
  // a row: a choice (or a side) with its TAC, its share of all the TAC voted, and a bar split by chain
  const laneOf = (ix) => ({ b: ix.reduce((a, i) => a + L.btc[i], 0n), e: ix.reduce((a, i) => a + L.eth[i], 0n), c: ix.reduce((a, i) => a + L.chain[i], 0n) });
  const track = (v) => `<div class="track" title="Bitcoin ${esc(fmtTac(v.b.toString()))} TAC · Ethereum ${esc(fmtTac(v.e.toString()))} TAC${showChain ? ` · Tacit chain ${esc(fmtTac(v.c.toString()))} TAC` : ''}"><i class="b" style="width:${pctOf(v.b, sum)}%"></i><i class="e" style="width:${pctOf(v.e, sum)}%"></i>${showChain ? `<i class="c" style="width:${pctOf(v.c, sum)}%"></i>` : ''}</div>`;
  const resRow = (i, label, cls = '', attr = '', drawn = '') => {
    const win = p.result && p.result.winner === i;
    return `<div class="res${cls}${win ? ' win' : ''}"${attr}><div class="res-h"><span>${drawn || esc(label)}${win ? ' <i class="ok">✓</i>' : ''}</span><b class="num">${esc(fmtTac(t[i].toString()))} TAC · ${pctOf(t[i], sum)}%</b></div>
      ${track(laneOf([i]))}</div>`;
  };
  // under the rule the rows are grouped by side: a side with several options is one block, its total on top and its options joined beneath it
  const groups = groupsOf(p), sd = groups && sidesOf(p, t);
  const sideLine = groups ? '<p class="note" id="rule" style="margin:0 0 14px">Passes when the quorum is met and Yes holds more TAC than No. Abstain counts toward the quorum only.</p>' : '';
  const ahead = sd && !p.result && (sd.yes > sd.no ? 'yes' : sd.no > sd.yes ? 'no' : ''), aheadTag = (k) => (k === ahead ? ' <i class="pill lead-tag">Ahead</i>' : '');
  const bars = !groups ? p.choices.map((c, i) => resRow(i, c)).join('') : groups.map((g) => (g.idx.length === 1 ? resRow(g.idx[0], p.choices[g.idx[0]], ' gsd', ` data-side="${g.k}"`, sideName(p.choices[g.idx[0]]) + aheadTag(g.k))
    : `<div class="rgrp" data-side="${g.k}"><div class="res gsd"><div class="res-h"><span><span class="gside">${g.l}</span>${aheadTag(g.k)}</span><b class="num">${esc(fmtTac(sd[g.k].toString()))} TAC · ${pctOf(sd[g.k], sum)}%</b></div>
      ${track(laneOf(g.idx))}</div>${g.idx.map((i) => resRow(i, wordsOf(p.choices[i], g.l), ' sub')).join('')}</div>`)).join('');
  let act = '';
  if (p.status === 'active') {
    const src = sources(p);
    const picked = ['eth', 'btc', 'chain'].filter((k) => src[k] && S.use[k] && src[k].ready);
    const anyMine = src.eth.mine || src.btc.mine || src.chain?.mine;
    const sel = S.choice ?? (src.eth.mine ? src.eth.mine.choice : src.btc.mine ? src.btc.mine.choice : src.chain?.mine ? src.chain.mine.choice : -1);
    if (src.btc.opts.length && !src.btc.opts.includes(S.tier)) S.tier = src.btc.opts[src.btc.opts.length - 1];
    const row = (s, name) => srcRow(s, name, p);
    const label = S.busy ? (S.stepsFor && S.stepsFor !== p.id ? 'Another vote is being sent…' : 'Voting…') : !picked.length ? (W.account || tacitOn() ? 'Nothing to vote with' : 'Connect a wallet to vote') : `${anyMine ? 'Change vote' : 'Vote'} from ${picked.length === 3 ? 'all three' : picked.length === 2 ? (picked.includes('chain') ? `${picked[0] === 'eth' ? 'Ethereum' : 'Bitcoin'} and the Tacit chain` : 'both') : ({ eth: 'Ethereum', btc: 'Bitcoin', chain: 'the Tacit chain' })[picked[0]]}`;
    // (with the amount box in use for Bitcoin the button names the amount; the box repaints that part as it is typed in)
    const typing = !S.busy && picked.includes('btc') && ownOn(src.btc), more = picked.length > 1;
    const tail = typing ? ownTail(ownTier(S.own, p, src.btc.most).tier, more) : '';
    act = `<form class="ballot mv" id="ballot"><p class="eyebrow">Your vote</p>
      <div class="opts">${(() => {
        const opt = (i, label, cls = '', drawn = '') => `<label class="opt${cls}${sel === i ? ' on' : ''}"><input type="radio" name="c" value="${i}"${sel === i ? ' checked' : ''} aria-label="${esc(p.choices[i])}"><span>${drawn || esc(label)}</span></label>`;
        return !groups ? p.choices.map((c, i) => opt(i, c)).join('') : groups.map((g) => (g.idx.length === 1 ? opt(g.idx[0], p.choices[g.idx[0]], ' gsd', sideName(p.choices[g.idx[0]]))
          : `<div class="ogrp${g.idx.includes(sel) ? ' on' : ''}" data-side="${g.k}" role="group" aria-label="${g.l}"><p class="ogrp-h"><span class="gside">${g.l}</span><i>Pick one</i></p>${g.idx.map((i) => opt(i, wordsOf(p.choices[i], g.l), ' sub')).join('')}</div>`)).join('');
      })()}</div>
      <p class="eyebrow" style="margin-top:16px">Vote with</p>
      <div class="srcs">${row(src.eth, 'Your Ethereum wallet')}${row(src.btc, 'Your Tacit wallet')}${src.chain ? row(src.chain, 'Your Tacit chain TAC') : ''}</div>
      <button class="btn" type="submit" id="vote" ${typing ? `data-base="${esc(label)}"${more ? ' data-more="1"' : ''} ` : ''}${S.busy || !picked.length ? 'disabled' : ''}>${esc(label + tail)}</button>
      <p class="status" id="note" aria-live="polite"></p></form>`;
  } else if (p.status === 'ended') {
    act = `<div class="ballot mv"><p class="eyebrow">Result</p><p class="note" style="margin:0">Voting has closed. Anyone can record the final tally.</p>
      <button class="btn ghost" type="button" id="fin" ${S.busy ? 'disabled' : ''}>Record the result</button><p class="status" id="note" aria-live="polite"></p></div>`;
  } else {
    const r = p.result || {}, ruled = r.choice_rule === CHOICE_RULE;
    const outcome = !ruled ? (r.passed ? `Passed: <b>${esc(r.winner_choice)}</b> with ${esc(fmtTac(r.winner_weight))} TAC.` : 'Did not pass.')
      : r.passed ? `Passed: <b>${esc(r.winner_choice)}</b>. Yes ${esc(fmtTac(r.yes_weight))} TAC, No ${esc(fmtTac(r.no_weight))} TAC.`
        : `Did not pass: ${big(r.yes_weight) > big(r.no_weight) ? 'the quorum was not met' : big(r.yes_weight) + big(r.no_weight) === 0n ? 'no TAC voted Yes or No' : big(r.yes_weight) === big(r.no_weight) ? `Yes and No were level at ${esc(fmtTac(r.yes_weight))} TAC` : `No ${esc(fmtTac(r.no_weight))} TAC, Yes ${esc(fmtTac(r.yes_weight))} TAC`}.`;
    act = `<div class="ballot"><p class="note" id="outcome" style="margin:0">${outcome} Final tally${p.result_cid ? `, <a href="https://ipfs.filebase.io/ipfs/${esc(p.result_cid)}" target="_blank" rel="noopener">pinned to IPFS</a>` : ''}.</p></div>`;
  }
  const votes = (p.votes || []).slice(0, 50);
  const feed = votes.length ? `<div class="sec votes"><p class="eyebrow">Votes <span class="who">${p.votes.length}</span></p><div class="feed">${votes.map((v) => {
    const btc = isBtc(v), ch = isChain(v);
    return `<div class="vrow">${(ch ? noteFace(v.voter) : face(v.voter, 32)) || '<span class="inv"></span>'}<span class="vwho">${chainTag(ch ? 'chain' : btc ? 'btc' : 'eth')} ${ch ? noteLabel(v.voter) : btc ? keyLabel(v.voter) : isAddr(v.voter) ? weiTag(v.voter, addrView(v.voter, 4)) : '—'}</span>
      <span class="vch">${esc(p.choices[v.choice] ?? '')}</span><b class="num">${btc || ch ? '≥ ' : ''}${esc(fmtTac(v.weight))}</b><span class="mute vt">${esc(ago(v.voted_at || 0))}${big(v.delegated_weight) > 0n ? ` · includes ${esc(fmtTac(v.delegated_weight))} TAC delegated by ${(v.delegators || []).filter((d) => d.counted).length}` : ''}</span></div>`;
  }).join('')}</div></div>` : '';
  return `${back}<div class="prop-top">${pill(p)}<span class="mute">${esc(when(p))}</span></div>
    <h2 class="ptitle">${esc(p.title)}</h2>
    <div class="meta">
      <div class="kv"><span>Proposed by</span><b>${proposer(p)}</b></div>
      <div class="kv"><span>Snapshot</span><b>${p.snapshot_height ? `<a href="https://mempool.space/block/${p.snapshot_height}" target="_blank" rel="noopener">Bitcoin ${p.snapshot_height}</a>` : '—'}${Number.isInteger(p.eth_snapshot_block) ? ` · <a href="https://etherscan.io/block/${p.eth_snapshot_block}" target="_blank" rel="noopener">Ethereum ${p.eth_snapshot_block}</a>` : ''}</b></div>
      ${quorum > 0n ? `<div class="kv"><span>Quorum</span><b class="num">${esc(fmtTac(sum.toString()))} / ${esc(fmtTac(quorum.toString()))} TAC${sum >= quorum ? ' · met' : ''}</b></div>` : ''}
    </div>
    ${p.body ? `<div class="body">${esc(p.body)}</div>` : ''}
    <div class="sec"><div class="res-legend"><p class="eyebrow" style="margin:0">Results</p>
      <span id="lane-b"><i class="dot b"></i>Bitcoin ${esc(fmtTac(btcSum.toString()))} TAC · ${p.tally?.private_voters || 0}</span><span id="lane-e"><i class="dot e"></i>Ethereum ${esc(fmtTac(ethSum.toString()))} TAC · ${p.tally?.public_voters || 0}</span>${showChain ? `<span id="lane-c"><i class="dot c"></i>Tacit chain ${esc(fmtTac(chainSum.toString()))} TAC · ${p.tally?.chain_voters || 0}</span>` : ''}</div>
      ${sideLine}${bars}</div>
    ${act}
    ${feed}
    ${p.cid ? `<p class="note"><a href="https://ipfs.filebase.io/ipfs/${esc(p.cid)}" target="_blank" rel="noopener">The proposal on IPFS</a></p>` : ''}`;
}

// What the connected wallet counts toward the floor, in TAC units (8 dp): what it holds, and what is handed to it with the right to open proposals.
// (The API counts both at the snapshot.) null until the balance is read.
function ethCounts(wei = S.bal) {
  if (wei == null) return null;
  const y = S.dg.toYou;
  // the API gives what is handed over with the right to open proposals for the whole list it read; the rows it lists are only the first few
  const handed = y?.open_weight != null ? big(y.open_weight) : (y?.delegators || []).filter((x) => x.rights === 'all').reduce((a, x) => a + big(x.weight), 0n);
  return wei / 10n ** 10n + handed;
}
// How much short of the floor the wallet is. Not short when the list of those who delegate here is only a part of a longer one: the API counts all
// of it when the proposal is sent, and says if it is not enough.
function ethShort() {
  const has = ethCounts();
  return has == null ? null : has >= floorBtc || S.dg.toYou?.truncated ? 0n : floorBtc - has;
}
// Under the floor: how Tacit chain TAC can make up the rest, and what that shows.
function topUpNote(short) {
  if (!short || S.chainOpen !== true) return '';
  const lead = `This wallet counts ${esc(fmtTac(ethCounts()))} TAC, ${esc(fmtTac(short))} short.`;
  let rest;
  if (!tacitOn()) rest = 'Tacit chain TAC can make up the rest. <button class="linkbtn" type="button" id="f-tacit">Open Tacit wallet</button>';
  else if (CH.err) rest = `${esc(CH.err)} <button class="linkbtn" type="button" id="f-chain-retry">Retry</button>`;
  else if (CH.worth == null) rest = 'Reading your Tacit chain TAC…';
  else if (CH.worth < short) rest = `Your Tacit chain TAC (${esc(fmtTac(CH.worth))}) is not enough to make up the rest.`;
  else {
    const tier = TIERS.find((t) => t >= short);
    rest = `Your Tacit chain TAC makes up the rest. A proof made on this page shows you hold at least ${esc(fmtTac(tier ?? short))} TAC there, not the amount, and spends nothing. The proposal records that next to your address.`;
  }
  return `<p class="note" id="f-topup" style="margin:6px 0 0">${lead} ${rest}</p>`;
}

const DURATIONS = [['86400', '1d'], ['259200', '3d'], ['604800', '7d'], ['1209600', '14d'], ['2592000', '30d']];
function newView() {
  const d = S.draft || (S.draft = { title: '', body: '', category: 'general', dur: '604800', quorum: '', yes: [''], no: [''] });
  const short = ethShort(), topUp = !!short && S.chainOpen === true && tacitOn() && CH.worth != null && CH.worth >= short;
  const ethOk = !!W.account && (short === 0n || topUp), btcOk = tacitOn() && S.btc != null && provableTac() >= floorBtc;
  const from = S.from && ((S.from === 'eth' && W.account) || (S.from === 'btc' && tacitOn())) ? S.from : btcOk && !ethOk ? 'btc' : W.account ? 'eth' : tacitOn() ? 'btc' : 'eth';
  const on = from === 'eth' ? !!W.account : tacitOn();
  const known = from === 'eth' ? S.bal != null : S.btc != null;
  const enough = from === 'eth' ? ethOk : btcOk;
  const label = S.busy ? (from === 'btc' ? 'Proving your TAC…' : 'Waiting for your wallet…') : !on ? (from === 'eth' ? 'Connect wallet' : 'Open Tacit wallet') : known && !enough ? (from === 'btc' && S.btc >= floorBtc ? `Your largest ${S.coins.maxCoins} coins hold under ${PROPOSE_FLOOR_TAC} TAC` : `Needs ${PROPOSE_FLOOR_TAC} TAC to open`) : 'Sign and open';
  const fromRow = `<div class="seg two-way" role="radiogroup" aria-label="Open from">${[['eth', 'Ethereum wallet'], ['btc', 'Tacit wallet (Bitcoin)']].map(([k, l]) => `<button type="button" role="radio" aria-checked="${from === k}" class="${from === k ? 'on' : ''}" data-from="${k}">${l}</button>`).join('')}</div>`;
  return `<p class="eyebrow"><a href="#">← All proposals</a></p><h2 class="ptitle">New proposal</h2>
    <p class="lede">Put a question to TAC holders. They vote with the TAC they hold, on Bitcoin, Ethereum or the Tacit chain, for as long as you choose.</p>
    <form class="form" id="newform" data-from="${from}">
      <label class="f"><span class="lbl">Title <i class="cnt" id="f-cnt">${d.title.length}/140</i></span><input class="fld" id="f-title" maxlength="140" value="${esc(d.title)}" placeholder="A short question holders can answer" required></label>
      <label class="f"><span class="lbl">Details</span><textarea class="fld" id="f-body" rows="7" maxlength="12000" placeholder="What you propose, why, and any links">${esc(d.body)}</textarea></label>
      <label class="f"><span class="lbl">Topic</span><select class="fld" id="f-cat">${CATEGORIES.map(([k, l]) => `<option value="${k}"${d.category === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <div class="f"><span class="lbl">Choices <i class="cnt">Yes, No and Abstain</i></span>
        <div class="choices">${['yes', 'no'].map((k) => { const l = k === 'yes' ? 'Yes' : 'No', rows = d[k]; return `${rows.map((c, i) => `<div class="crow sd${rows.length > 1 ? ' x' : ''}${i === 0 ? ' first' : ''}"><span class="cn">${l}</span><input class="fld f-ch" data-g="${k}" data-i="${i}" maxlength="${80 - l.length - 2}" value="${esc(c)}" placeholder="${rows.length > 1 ? `What this ${l} means` : `Plain ${l}, or say which`}" aria-label="${l} option ${i + 1}">${rows.length > 1 ? `<button class="cx" type="button" data-del="${k}:${i}" aria-label="Remove ${l} option ${i + 1}">×</button>` : ''}</div>`).join('')}
          ${d.yes.length + d.no.length < 7 ? `<button class="add" type="button" data-add="${k}">+ Add a ${l} option</button>` : ''}`; }).join('')}
          <div class="crow sd first"><span class="cn">Abstain</span><div class="fld ro" id="f-abstain">Always there. Counts toward the quorum, not toward the result.</div></div></div>
        <p class="note" style="margin:0">It passes when the quorum is met and Yes holds more TAC than No. With several Yes options, the one with the most TAC is the outcome.</p></div>
      <div class="two">
        <div class="f"><span class="lbl">Voting open for</span><div class="seg" role="radiogroup" aria-label="Voting open for">${DURATIONS.map(([v, l]) => `<button type="button" role="radio" aria-checked="${d.dur === v}" class="${d.dur === v ? 'on' : ''}" data-dur="${v}">${l}</button>`).join('')}</div></div>
        <label class="f"><span class="lbl">Quorum <i class="cnt">optional</i></span><span class="unit"><input class="fld" id="f-quorum" inputmode="numeric" placeholder="None" value="${esc(d.quorum)}"><i>TAC</i></span></label>
      </div>
      <div class="f"><span class="lbl">Open it from <i class="cnt">${PROPOSE_FLOOR_TAC} TAC held</i></span>${fromRow}${from === 'eth' && W.account ? topUpNote(short) : ''}</div>
      <button class="btn" type="submit" id="f-go" ${S.busy || (on && known && !enough) ? 'disabled' : ''}>${esc(label)}</button>
      <p class="status" id="note" aria-live="polite"></p>
    </form>`;
}

// ── delegation ──
// A delegate can be typed as a name: alice.wei (or .gwei, .eth) is looked up on Ethereum, by the same reader the Send card uses, and the address it
// points at is what gets signed (the wallet's prompt shows that address). A name the holder used is remembered here to show beside the address.
const nameOf = (v) => (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.(wei|gwei|eth)$/i.test(v || '') ? String(v).toLowerCase() : '');
let namesApi = null;
const getNames = () => (namesApi ||= import('/confidential-names.js?cb=5a3ba07b').then((m) => m.makeConfidentialNames({ call: m.makeMainnetCall(), secp, keccak256: keccak_256 })));
async function addressOfName(name) {
  let r;
  try { r = await (await getNames()).resolveAddress(name); }
  catch (e) { throw new Error(e.name === 'NameError' ? e.message : `Could not look up ${name} just now. Try again, or paste its 0x address.`); }
  if (!r || !isAddr(r.address)) throw new Error(`${name} does not point at an address yet. Paste the 0x address instead.`);
  return r.address.toLowerCase();
}
const NAMES_KEY = 'tacit-gov-delegate-names-v1';
const savedNames = () => { try { return JSON.parse(localStorage.getItem(NAMES_KEY) || '{}') || {}; } catch { return {}; } };
const nameFor = (addr) => (addr ? savedNames()[addr.toLowerCase()] || '' : '');
const rememberName = (addr, name) => { try { const m = savedNames(); m[addr.toLowerCase()] = name; localStorage.setItem(NAMES_KEY, JSON.stringify(m)); } catch { /* the address alone shows */ } };
const resLine = (r) => (!r ? '' : r.state === 'reading' ? `Looking up ${esc(r.name)}…` : r.state === 'ok' ? `${esc(r.name)} is ${esc(r.address)}` : esc(r.text));
let peekTimer = 0;
// as a name is typed, show the address it points at without redrawing the field
function peek() {
  clearTimeout(peekTimer);
  const raw = S.dg.to, name = nameOf(raw);
  if (!name) { S.dg.res = null; paintRes(); return; }
  if (S.dg.res?.name === name && S.dg.res.state !== 'reading') { paintRes(); return; }
  S.dg.res = { name, state: 'reading' }; paintRes();
  peekTimer = setTimeout(async () => {
    try { const address = await addressOfName(name); if (S.dg.to !== raw) return; S.dg.res = { name, state: 'ok', address }; }
    catch (e) { if (S.dg.to !== raw) return; S.dg.res = { name, state: 'err', text: e.message }; }
    paintRes();
  }, 450);
}
function paintRes() {
  const el = $('#dg-res'); if (!el) return;
  const t = resLine(S.dg.res); el.innerHTML = t; el.hidden = !t; el.className = `mute${S.dg.res?.state === 'err' ? ' err' : ''}`;
  paintGo();
}
// the button says who it will sign for, so what is signed is never a surprise
const shortAddr = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
function goLabel() {
  if (S.busy) return 'Waiting for your wallet…';
  const d = S.dg, to = d.res?.state === 'ok' ? d.res.name : isAddr(d.to) ? shortAddr(d.to) : '';
  return `${d.me ? 'Sign and change' : 'Sign and delegate'}${to ? ` to ${to}` : ''}`;
}
function paintGo() { const b = $('#dg-go'); if (b && !S.busy) b.textContent = goLabel(); }
function delegateView() {
  const d = S.dg, on = !!W.account, back = '<p class="eyebrow"><a href="#">← All proposals</a></p>';
  if (d.avail === false) return `${back}<h2 class="ptitle">Delegate your vote</h2><p class="lede">Delegation is not available yet.</p>`;
  const me = d.me, yours = d.toYou;
  const rightsWord = (r) => (r === 'all' ? 'Vote and open proposals' : 'Vote');
  const current = me
    ? `<div class="kv"><span>Delegate</span><b class="who-f">${face(me.to, 22)}${nameFor(me.to) ? `${esc(nameFor(me.to))} · ${addrView(me.to, 5)}` : weiTag(me.to, addrView(me.to, 4), { both: true })}</b></div>
       <div class="kv"><span>Rights</span><b>${rightsWord(me.rights)}</b></div>
       <div class="kv"><span>Since</span><b>${esc(new Date(me.at * 1000).toLocaleDateString())}</b></div>
       <button class="btn ghost" type="button" id="dg-off" ${S.busy ? 'disabled' : ''} style="margin-top:10px">${S.busy ? 'Waiting…' : 'Take it back'}</button>`
    : '<p class="note" style="margin:0">You have not delegated. Your TAC votes only when you do.</p>';
  const list = yours?.count
    ? `<div class="feed">${yours.delegators.map((x) => `<div class="vrow">${face(x.address, 32)}<span class="vwho">${weiTag(x.address, addrView(x.address, 4))}</span><span class="vch">${rightsWord(x.rights)}</span><b class="num">${esc(fmtTac(x.weight))}</b></div>`).join('')}</div>${yours.truncated ? '<p class="note">More holders than this list shows.</p>' : ''}`
    : '<p class="note" style="margin:0">Nobody has delegated to this wallet.</p>';
  return `${back}<h2 class="ptitle">Delegate your vote</h2>
    <p class="lede">Let someone you trust vote with the TAC in your Ethereum wallet. It counts on proposals that open after you sign; on ones already open, vote from this wallet. You can vote yourself on any proposal, and that vote replaces theirs for your TAC. Take it back whenever you like.</p>
    ${on ? `<div class="sec"><p class="eyebrow">Your delegate</p>${current}</div>
    <form class="form sec" id="dgform">
      <label class="f"><span class="lbl">${me ? 'Change to' : 'Delegate to'}</span><input class="fld" id="dg-to" inputmode="text" autocomplete="off" spellcheck="false" placeholder="0x… or name.wei" value="${esc(d.to)}"><small id="dg-res" class="mute${d.res?.state === 'err' ? ' err' : ''}" aria-live="polite"${resLine(d.res) ? '' : ' hidden'}>${resLine(d.res)}</small></label>
      <div class="f"><span class="lbl">What they can do</span><div class="seg two-way" role="radiogroup" aria-label="What they can do">${[['vote', 'Vote'], ['all', 'Vote and open proposals']].map(([k, l]) => `<button type="button" role="radio" aria-checked="${d.rights === k}" class="${d.rights === k ? 'on' : ''}" data-rights="${k}">${l}</button>`).join('')}</div></div>
      <button class="btn" type="submit" id="dg-go" ${S.busy ? 'disabled' : ''}>${goLabel()}</button>
      <p class="status" id="note" aria-live="polite"></p>
    </form>
    <div class="sec" id="dg-yours"><p class="eyebrow">Delegated to you <span class="who">${yours ? yours.count : 0}${yours?.count ? ` · ${esc(fmtTac(yours.weight))} TAC` : ''}</span></p>${list}</div>`
    : `<div class="sec"><button class="btn" type="button" id="dg-connect">Connect wallet</button></div>`}
    <p class="note">This covers the TAC in your Ethereum wallet. TAC on Bitcoin, or shielded, votes from its own key and is not delegated. Your wallet asks you to sign a message that names the delegate and what they can do. Delegations are public: anyone can see who a wallet delegates to.</p>`;
}

// ── actions ──
async function setDelegate(to, rights, name = '') {
  if (!W.account) { await conn.connect(); return; }
  if (to && !isAddr(to)) { say('Enter a 0x address or a name ending in .wei.', true); return; }
  if (to && to.toLowerCase() === W.account.toLowerCase()) { say('That is your own address.', true); return; }
  if (S.busy) return;
  S.busy = true; render();
  try {
    const c = { network: GOV_NETWORK, delegate: to.toLowerCase(), rights, issued: Math.floor(Date.now() / 1000) };
    const sig = await conn.wallet.signMessage(delegateMessage(c), W.account);   // the wallet layer sends nothing if the account changes while it asks
    await getJson('/delegate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ delegate: c.delegate, rights: c.rights, issued: c.issued, eth_sig: sig }) });
    S.busy = false; S.dg.to = ''; S.dg.res = null; S.dg.on = null;
    if (to && name) rememberName(to, name);
    await readDelegation(); render();
    say(to ? `Delegated${name ? ` to ${name}` : ''}. It counts on proposals that open from now on. On ones already open, vote from this wallet.` : 'Your delegation is taken back.');
  } catch (e) {
    S.busy = false; render();
    say(e.userStopped || e.unlockCancelled ? declinedWords(e, 'Nothing was sent.') : plain(e), !e.userStopped);
  }
}
function wire(root) {
  root.querySelectorAll('[data-f]').forEach((b) => { b.onclick = () => { S.filter = b.dataset.f; render(); }; });
  $('#retry', root)?.addEventListener('click', () => (S.route.name === 'detail' ? loadProposal(S.route.id) : loadList()));
  const ballot = $('#ballot', root);
  if (ballot) {
    ballot.onsubmit = (e) => { e.preventDefault(); castVotes(); };
    ballot.querySelectorAll('input[name="c"]').forEach((i) => { i.onchange = () => { S.choice = +i.value; ballot.querySelectorAll('.ogrp').forEach((g) => g.classList.toggle('on', !!g.querySelector(`input[value="${S.choice}"]`))); ballot.querySelectorAll('.opt').forEach((o) => o.classList.toggle('on', +o.querySelector('input').value === S.choice)); }; });
    ballot.querySelectorAll('[data-src]').forEach((c) => { c.onchange = () => { S.use[c.dataset.src] = c.checked; render(); }; });
    $('#tier', ballot)?.addEventListener('change', (e) => {
      S.tierOwn = e.target.value === 'own';
      if (!S.tierOwn) S.tier = BigInt(e.target.value);
      render(); if (S.tierOwn) $('#own')?.focus();
    });
    // the menu and the box sit inside the source's label: a click on the gap between them is not a click on its checkbox
    $('.tierw', ballot)?.addEventListener('click', (e) => { if (e.target === e.currentTarget || e.target.classList?.contains('tier-r') || e.target.closest?.('.info')) e.preventDefault(); });
    // the "i" beside the amount (tipSet): a press pins its note open or puts it away
    const info = $('#btc-info', ballot);
    if (info) {
      const box = info.parentElement;
      info.onclick = (e) => { e.preventDefault(); e.stopPropagation(); if (S.tip) tipSet(false, true); else tipSet(true); };
      box.onmouseenter = () => { if (!S.tip) tipPlace(box); };
      info.onfocus = () => { if (!S.tip) tipPlace(box); };
      box.onmouseleave = () => box.classList.remove('shut');
      info.onblur = () => box.classList.remove('shut');
    }
    // the box holds what is typed, untouched (ownTier reads it); the button says the amount while it is one that can be proved
    const vote = $('#vote', ballot);      // (found now: the ballot may be moved beside the proposal after this)
    $('#own', ballot)?.addEventListener('input', (e) => {
      S.own = e.target.value;
      if (vote?.dataset.base) vote.textContent = vote.dataset.base + ownTail(ownTier(S.own, S.p, sources(S.p).btc.most).tier, !!vote.dataset.more);
      if (!S.busy && S.steps.btc?.bad) { delete S.steps.btc; $('#step-btc')?.remove(); }      // "type an amount" has been answered
    });
    $('#b-eth', ballot)?.addEventListener('click', (e) => { e.preventDefault(); conn.connect(); });
    $('#b-btc', ballot)?.addEventListener('click', (e) => { e.preventDefault(); signIn(); });
    wireChain(root);
  }
  $('#fin', root)?.addEventListener('click', finalize);
  $('#dg-connect', root)?.addEventListener('click', () => conn.connect());
  $('#dg-off', root)?.addEventListener('click', () => setDelegate('', 'vote'));
  const dgf = $('#dgform', root);
  if (dgf) {
    dgf.oninput = () => { S.dg.to = $('#dg-to').value.trim(); if (S.note) say(''); peek(); };
    dgf.querySelectorAll('[data-rights]').forEach((b) => { b.onclick = () => { S.dg.to = $('#dg-to').value.trim(); S.dg.rights = b.dataset.rights; render(); }; });
    dgf.onsubmit = async (e) => {
      e.preventDefault(); S.dg.to = $('#dg-to').value.trim();
      if (!S.dg.to) { say('Enter the address or name to delegate to.', true); return; }
      const name = isAddr(S.dg.to) ? '' : nameOf(S.dg.to);
      if (!isAddr(S.dg.to) && !name) { say('Enter a 0x address or a name ending in .wei.', true); return; }
      if (!name) { setDelegate(S.dg.to, S.dg.rights); return; }
      // a name is looked up again at the press, and signed only if it still points where the page showed
      const shown = S.dg.res?.name === name && S.dg.res.state === 'ok' ? S.dg.res.address : '';
      say(`Checking ${name}…`);
      let address;
      try { address = await addressOfName(name); } catch (err) { say(err.message, true); return; }
      if (address !== shown) {
        S.dg.res = { name, state: 'ok', address }; paintRes();
        say(shown ? `${name} now points at a different address. Check it, then press again.` : 'Check the address above, then press again.', !!shown);
        return;
      }
      say('');
      setDelegate(address, S.dg.rights, name);
    };
    peek();
  }
  const form = $('#newform', root);
  if (form) {
    const d = S.draft, keep = () => {
      d.title = $('#f-title').value; d.body = $('#f-body').value; d.category = $('#f-cat').value; d.quorum = $('#f-quorum').value;
      root.querySelectorAll('.f-ch').forEach((i) => { d[i.dataset.g][+i.dataset.i] = i.value; });
      const cnt = $('#f-cnt'); if (cnt) cnt.textContent = `${d.title.length}/140`;
    };
    form.oninput = keep;
    root.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => { keep(); const k = b.dataset.add; if (d.yes.length + d.no.length < 7) d[k].push(''); render(); $(`.f-ch[data-g="${k}"][data-i="${d[k].length - 1}"]`)?.focus(); }; });
    root.querySelectorAll('[data-del]').forEach((b) => { b.onclick = () => { keep(); const [k, i] = b.dataset.del.split(':'); if (d[k].length > 1) d[k].splice(+i, 1); render(); }; });
    root.querySelectorAll('[data-dur]').forEach((b) => { b.onclick = () => { keep(); d.dur = b.dataset.dur; render(); }; });
    root.querySelectorAll('[data-from]').forEach((b) => { if (b.tagName === 'BUTTON') b.onclick = () => { keep(); S.from = b.dataset.from; render(); }; });
    form.onsubmit = (e) => { e.preventDefault(); keep(); openProposal(form.dataset.from); };
    $('#f-tacit', root)?.addEventListener('click', () => { keep(); signIn(); });
    $('#f-chain-retry', root)?.addEventListener('click', () => { CH.err = ''; render(); });
    // the chain is read only when the form needs it to make up the floor
    if (form.dataset.from === 'eth' && S.chainOpen === true && W.account && ethShort() && tacitOn() && CH.worth == null && !CH.reading && !CH.err) setTimeout(() => readChain(null), 0);
  }
}

// One vote per chosen source, Ethereum first (its wallet asks at once), then Bitcoin (a proof made here, which takes a few seconds). Each is sent on
// its own and counted on its own; one failing leaves the other standing.
async function castVotes() {
  const p = S.p, picked = document.querySelector('#ballot input[name="c"]:checked'), c = picked ? +picked.value : -1;
  if (c < 0) { say('Pick a choice first.', true); return; }
  const src = sources(p), use = ['eth', 'btc', 'chain'].filter((k) => src[k] && S.use[k] && src[k].ready);
  if (!use.length || S.busy) return;
  S.busy = true; S.choice = c; S.steps = {}; S.stepsFor = p.id; S.note = ''; S.bad = false; render();      // (an earlier "Pick a choice first." has been answered)
  const step = (k, text, o = {}) => { S.steps[k] = { text, ...o }; render(); };
  for (const k of use) {
    try {
      if (k === 'eth') {
        step('eth', 'Waiting for your wallet…');
        const sig = await conn.wallet.signMessage(voteMessage(p.id, c, p.choices[c]), W.account);
        step('eth', 'Counting your TAC…');
        const j = await whileCounting(() => getJson(`/proposal/${p.id}/vote`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'public', choice: c, eth_sig: sig }) }),
          (n) => step('eth', `Counting the TAC delegated to you… ${n} holders checked so far.`));
        step('eth', `Voted with ${fmtTac(j.weight)} TAC${big(j.delegated_weight) > 0n ? `, ${fmtTac(j.delegated_weight)} TAC of it delegated to you` : ''}${j.revote ? ' (changed)' : ''}.`, { ok: true });
      } else if (k === 'chain') {
        // the time is signed into every proof, so it is fixed once, before the first: the client refuses a ballot that took too long
        const issued = Math.floor(Date.now() / 1000), cap = S.ctier !== 'all' && src.chain.opts.some((t) => String(t) === S.ctier) ? BigInt(S.ctier) : null;
        const total = cap ? 1 : CH.plan.proofs.length, say1 = (i) => `Proving ${i} of ${total}… up to a minute each on this page. Keep it open.`;
        step('chain', say1(1));
        const proofs = await (await chainOpen()).prove({ proposalId: p.id, choice: c, issued, snapshot: CH.snap, maxTier: cap, onProgress: (o) => { if (o.phase === 'start') step('chain', say1(o.proof)); } });
        step('chain', 'Sending your vote…');
        const j = await getJson(`/proposal/${p.id}/vote`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'private-chain', choice: c, issued, proofs }) }, routed);
        step('chain', `Voted at ${fmtTac(j.weight || 0)} TAC${j.revote ? ' (changed)' : ''}.`, { ok: true });
      } else {
        const read = ownOn(src.btc) ? ownTier(S.own, p, src.btc.most) : { tier: S.tier ?? src.btc.opts[src.btc.opts.length - 1] };
        if (read.why) { step('btc', read.why, { bad: true }); continue; }
        const { tier } = read;
        step('btc', `Proving at least ${fmtTac(tier)} TAC…`);
        // a long history takes the API more than one request to verify (it keeps what it read): say so while the wallet asks again
        const reading = (asks) => step('btc', `Reading the history of your notes${asks > 1 ? `, asked ${asks} times` : ''}. A long one can take many minutes the first time, and is quick ever after…`);
        const j = await gov(async (g) => { await g.readTacBalance(); return g.votePrivate(p.id, c, tier, { onWait: reading }); });
        step('btc', `Voted at ${fmtTac(j.weight || tier)} TAC${j.revote ? ' (changed)' : ''}.`, { ok: true });
      }
    } catch (e) {
      step(k, e.userStopped || e.unlockCancelled ? declinedWords(e, 'Nothing was sent.') : plain(e, k), { bad: !e.userStopped });
    }
  }
  S.busy = false;
  await loadProposal(p.id, { quiet: true });
  if (S.route.id !== p.id) render();      // the holder went elsewhere while it was read: what is on show there is no longer held
}
async function openProposal(from) {
  if (from === 'eth' && !W.account) { await conn.connect(); return; }
  if (from === 'btc' && !tacitOn()) { await signIn(); return; }
  const d = S.draft;
  const choices = draftChoices(d), title = d.title.trim();
  if (!title) { say('Add a title.', true); return; }
  // two rows of a side cannot both be the plain one, and no two may say the same
  for (const [k, l] of [['yes', 'Yes'], ['no', 'No']]) {
    if (d[k].length > 1 && d[k].some((x) => !rowWords(x, l))) { say(`Say what each ${l} option means, or remove the empty one.`, true); return; }
  }
  // (told apart as the server tells them: letter case and the form a letter is typed in do not make two options)
  if (new Set(choices.map((c) => c.replace(/\p{Default_Ignorable_Code_Point}/gu, '').normalize('NFKC').toLowerCase())).size !== choices.length) { say('Two options say the same thing. Give each its own words.', true); return; }
  if (d.quorum.trim() && !/^\d+$/.test(d.quorum.trim())) { say('Quorum is a whole number of TAC.', true); return; }
  const c = { network: GOV_NETWORK, title, body: d.body.trim(), choices, category: d.category, voting_ends_at: Math.floor(Date.now() / 1000) + +d.dur,
    quorum: d.quorum.trim() ? (BigInt(d.quorum.trim()) * TAC_BASE).toString() : '0', exec_target: '', exec_note: '' };
  if (S.busy) return;
  S.busy = true; render();
  try {
    let j;
    if (from === 'eth') {
      j = ethShort() && S.chainOpen === true && tacitOn() ? await openWithChain(c) : await openFromEth(c);
    } else {
      say(`Proving you hold ${PROPOSE_FLOOR_TAC} TAC…`);
      const reading = (asks) => { if (S.route.name === 'new') say(`Reading the history of your notes${asks > 1 ? `, asked ${asks} times` : ''}. A long one can take many minutes the first time, and is quick ever after…`); };
      j = await gov(async (g) => { await g.readTacBalance(); return g.createProposal({ ...c, snapshot_height: 0 }, { onWait: reading }); });
    }
    S.busy = false; S.draft = null; S.list = null; location.hash = j.id;
  } catch (e) {
    S.busy = false; render();
    say(e.userStopped || e.unlockCancelled ? declinedWords(e, 'Nothing was sent.') : plain(e, from === 'eth' ? 'open' : ''), !e.userStopped);
  }
}
const postProposal = (body) => getJson('/proposals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, routed);
async function openFromEth(c) {
  const sig = await conn.wallet.signMessage(await proposeMessage(c), W.account);
  say('Opening your proposal…');
  return whileCounting(() => postProposal({ ...c, kind: 'public', eth_sig: sig }), (n) => say(`Counting the TAC delegated to you… ${n} holders checked so far.`));
}
// the snapshot to prove chain TAC against; the first to ask may wait while the API reads the chain up to it
async function proposeSnapshot() {
  const t0 = Date.now();
  for (;;) {
    try { return await getJson('/propose-snapshot'); }
    catch (e) {
      if (e.status !== 503 || !e.body?.preparing || Date.now() - t0 > 120e3) throw e;
      say('The API is still reading the chain up to the snapshot…');
      await sleep(Math.min(20, Math.max(3, Number(e.body.retry_after) || 8)) * 1000);
    }
  }
}
// Open from the Ethereum wallet with Tacit chain TAC making up the floor: the wallet signs the proposal, the chain notes prove the rest.
async function openWithChain(c) {
  const who = W.account;
  say('Reading your TAC at the snapshot…');
  const s = await proposeSnapshot();
  let wei = S.bal;
  try { const raw = await balanceCall(who, `0x${s.eth_snapshot_block.toString(16)}`); if (/^0x[0-9a-fA-F]{64}$/.test(raw || '')) wei = BigInt(raw); } catch { /* the balance now stands in */ }
  const need = big(s.floor) - (ethCounts(wei) ?? 0n);
  if (need <= 0n) return openFromEth(c);
  const h = await chainOpen();
  const plan = await h.openPlan({ snapshot: s.snapshot, need });
  if (!plan.enough) {
    throw new Error(!plan.eligible ? 'None of your Tacit chain TAC counts at the snapshot yet. TAC that just arrived counts after a few minutes.'
      : `Your Tacit chain notes can show ${fmtTac(plan.weight)} TAC at the snapshot and ${fmtTac(need)} more is needed. Merging your notes on the chain page can raise what they show.`);
  }
  say('Waiting for your wallet…');
  const message = await proposeMessage(c);
  const sig = await conn.wallet.signMessage(message, who);
  // the time is signed into every proof, so it is fixed once, before the first
  const issued = Math.floor(Date.now() / 1000);
  const bindId = await proposeBindId({ message, proposer: who, snapshotHeight: s.snapshot_height, ethBlock: s.eth_snapshot_block });
  const total = plan.maxTier ? 1 : plan.proofs.length, say1 = (i) => say(`Proving your Tacit chain TAC, ${i} of ${total}… up to a minute each on this page. Keep it open.`);
  say1(1);
  const proofs = await h.openProve({ bindId, issued, snapshot: s.snapshot, maxTier: plan.maxTier, onProgress: (o) => { if (o.phase === 'start') say1(o.proof); } });
  say('Opening your proposal…');
  // the proofs are made and signed once: if the API is still counting the TAC delegated to this wallet, the same request is sent again, not proved again
  return whileCounting(() => postProposal({ ...c, kind: 'public', eth_sig: sig, chain_weight: { snapshot_height: s.snapshot_height, eth_snapshot_block: s.eth_snapshot_block, issued, proofs } }),
    (n) => say(`Counting the TAC delegated to you… ${n} holders checked so far.`));
}
async function finalize() {
  const id = S.p.id;
  S.busy = true; render();
  try { await getJson(`/proposal/${id}/finalize`, { method: 'POST' }); S.busy = false; if (S.p?.id === id) await loadProposal(id, { quiet: true }); else render(); }
  catch (e) { S.busy = false; render(); say(plain(e), true); }
}
// the API's words, said plainly
function plain(e, lane = '') {
  const m = String(e.message || 'Something went wrong.');
  // opening with chain TAC: the API's sentences about proofs and their time are about the opening, not a vote
  if (lane === 'open' && /too far from now|snapshot went stale/.test(m)) return 'That took too long and went stale. Press again to start it fresh.';
  if (lane === 'open' && /a note was spent by the snapshot/.test(m)) return 'The API sees one of these notes as spent at the snapshot. Reload and try again.';
  // a Tacit chain ballot's own words come first: the same API sentence means another thing for a Bitcoin vote
  if (lane === 'chain' && /a note was spent by the snapshot/.test(m)) return 'The API sees one of these notes as spent when the proposal opened, so it cannot count. Reload and try again.';
  if (e.code === 'gov-too-many-coins') return `Your TAC is in ${e.coins} coins and one vote combines up to ${e.maxCoins}, so it cannot show that much at once. Pick a lower amount, or gather your TAC into fewer coins.`;
  if (e.code === 'gov-no-coins') return 'Your Bitcoin TAC could not be read. Try again in a moment.';
  if (/wait \d+ more minute/.test(m)) return `${m.charAt(0).toUpperCase()}${m.slice(1)}.`;
  if (/less than 1 TAC, so there is nothing to delegate/.test(m)) return 'This wallet holds no TAC to delegate.';
  if (/newer delegation/.test(m)) return 'A newer delegation from this wallet is already recorded. Reload and check.';
  if (/still counting the TAC delegated/.test(m)) return 'The TAC delegated to this wallet is still being counted. Nothing was recorded. Try again in a moment.';
  if (/delegator's TAC balance/.test(m)) return 'A balance could not be read just now. Try again in a minute.';
  if (/needs \d+ TAC held at the snapshot/.test(m)) return `Opening a proposal needs ${PROPOSE_FLOOR_TAC} TAC held a few blocks ago, or handed to you with the right to open proposals. TAC that just arrived counts after a few minutes.`;
  if (/held no TAC at the snapshot/.test(m)) return 'This account held no TAC when the proposal opened, so it has no vote here.';
  if (/not confirmed by the snapshot|spent by the snapshot/.test(m)) return 'Your Bitcoin TAC moved after this proposal opened, so it votes as it stood then. Pick a lower amount, or it has no vote here.';
  if (/could not cover tier/.test(m)) return 'Your Tacit wallet holds less than that. Pick a lower amount.';
  if (e.code === 'gov-stale') return m;
  if (e.code === 'gov-none') return 'No Tacit chain TAC counts at this proposal’s snapshot.';
  if (e.code === 'gov-leader-behind' || e.code === 'gov-snapshot') return chainWords(e);
  if (/newer vote/.test(m)) return 'A newer vote from these notes is already recorded. Reload and check.';
  if (/still reading the chain/.test(m)) return 'The API is still reading the chain. Try again in a minute.';
  if (/ballot time|too far from now|ten minutes/.test(m)) return 'This vote took too long to make. Vote again to start it fresh.';
  if (/daily limit/.test(m)) return 'Too many proposals from here today. Try again tomorrow.';
  if (/snapshot_height must be the current/.test(m)) return 'That took too long and its snapshot went stale. Press again: the history is already read, so it will be quick.';
  if (/archive RPC|snapshot unavailable|retry shortly|tip/.test(m)) return 'A balance could not be read just now. Try again in a minute.';
  return m;
}

// ── routing ──
function route() {
  const h = location.hash.replace(/^#/, '');
  S.choice = undefined; S.weight = undefined; S.dg.on = null; S.note = ''; S.steps = {}; S.tierOwn = false; S.own = ''; S.tip = false;
  if (/^[0-9a-f]{64}$/.test(h)) { S.route = { name: 'detail', id: h }; loadProposal(h); }
  else if (h === 'new') { S.route = { name: 'new' }; render(); probeChainOpen(); }
  else if (h === 'delegate') { S.route = { name: 'delegate' }; render(); readDelegation(); }
  else { S.route = { name: 'list' }; loadList(); }
  if (S.bal == null) readBalance();
  window.scrollTo(0, 0);
}
addEventListener('hashchange', route);
// open proposals keep their tallies fresh while the page is in view (not while a wallet is asked to sign)
setInterval(() => {
  if (S.busy || document.visibilityState !== 'visible') return;
  if (document.activeElement?.id === 'own') return;      // an amount is being typed: rebuilding the ballot would close a phone's keyboard
  if (S.route.name === 'list' && S.list) loadList({ quiet: true });
  else if (S.route.name === 'detail' && S.p?.status === 'active') loadProposal(S.route.id, { quiet: true });
}, 60e3);
route();
probeDelegation();
if (tacitOn()) readBtc();      // a Tacit wallet this tab already opened on another page of the site
