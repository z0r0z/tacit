// TAC from Tacit V1 (the Tacit chain) into Starfish beta, drawn by the /starfish/ card and by /starfish/wallet/. The TAC leaves V1 by an
// ordinary private withdrawal to a deposit box of the Starfish keys, and the box is completed into a Starfish deposit by a relay
// (server/starfish-move.mjs) that pays the gas and is paid from the box. The connected account sends nothing on Ethereum for it.
//
// Box n of this flow is the wallet's box at index MOVE_BASE + n, and a new move takes the first n never used, so the keys alone find every box
// again. A box is its own deposit's refund address: a deposit no block takes in comes back to it. Nothing here uses the Tacit chain's migrate
// operation or a move between Starfish deployments.
import { keccak_256, bytesToHex, hexToBytes } from '/vendor/tacit-deps.min.js';
import { apiFetch, walletRpcFetch } from '/private-route.js?cb=10220310';
import { jsonRpc } from '/json-rpc.js?cb=03f17406';
import { V2_CONTRACTS, feeShown, formatValue, parseUnits, readV2Fee } from '/starfish/wallet/starfish-v2.js?cb=5e334625';
import { rememberBox, tacRoom } from '/starfish/wallet/move-guard.js?cb=933eedef';
import { earnControl } from '/starfish/wallet/points-link.js?cb=65fe3a01';
// A yes or no in the page's own sheet (/ask.js), in place of the browser's "tacit.finance says" box. A `confirm` that is not the browser's own (a test's) or a
// place with no page is asked as before and answers at once; in a page the answer is a promise, so callers await it (`whenYes` for a handler that cannot).
const askYes = (text, opts) => {
  const c = globalThis.confirm, native = () => (typeof c === 'function' ? !!c(text) : false);
  if (!globalThis.document?.body || typeof c !== 'function' || !/\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(c))) return native();
  return import('/ask.js?cb=34b00aa3').then((m) => m.ask(text, opts), native);
};

export const MOVE_BASE = 0x4d560000;
export const TAC = 2, UNIT = 10n ** 10n;
const NO_CAP = (1n << 64n) - 1n;   // a pool without a cap has this for one: there is no room to speak of
export const TAC_TOKEN = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
export const LIVE = '0x00000000000a9147ffd8d41d152d730ca5f84e6c';
const SEL = { balanceOf: '70a08231', owed: 'df18e047', pending: '1808eeb8', reclaim: '1daa57fb' };
const DEPOSITED = '0x6d416aa11f7b944874fb73a05959b85779562f9bec1bcfe93dfa8ad5ad743c37';
const BORN = 26645808n;
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const lc = (x) => String(x).toLowerCase();
const show = (units) => formatValue(BigInt(units), 4);
const said = (message, extra = {}) => Object.assign(new Error(message), extra);
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const MISSES = 3, MAX_BOXES = 512;
// a completion leaves its rounding in the box: less than this is not a move waiting to be made
export const DUST = 5n * 10n ** 16n;

const recKey = (short) => `tacit-starfish-move-v1:${short}`;
export function readRec(short, storage = globalThis.localStorage) {
  try {
    const r = JSON.parse(storage.getItem(recKey(short)) || 'null');
    return r && Number.isSafeInteger(r.n) && r.n >= 0 && /^\d+$/.test(r.units) ? r : null;
  } catch { return null; }
}
function writeRec(short, rec, storage = globalThis.localStorage) {
  try { if (rec) storage.setItem(recKey(short), JSON.stringify(rec)); else storage.removeItem(recKey(short)); } catch { /* the keys still find the box */ }
}
// The last completed move, per Starfish account: what its box held when it was completed. A deposit pays back what it paid above its shares to its
// refund address (the box), so a box that later holds a small balance after a move holds that refund, not a new move.
const lastKey = (short) => `tacit-starfish-move-last-v1:${short}`;
export function readLast(short, storage = globalThis.localStorage) {
  try { const r = JSON.parse(storage.getItem(lastKey(short)) || 'null'); return r && Number.isSafeInteger(r.n) && /^\d+$/.test(r.held) ? r : null; } catch { return null; }
}
export function writeLast(short, last, storage = globalThis.localStorage) { try { storage.setItem(lastKey(short), JSON.stringify(last)); } catch { /* only the wording depends on it */ } }
/// Whether `held` in box `n` is the refund of the last completed move: about 0.3% of what that move held, or no more than the relay's tip and the fee.
export function isMoveRefund(last, n, held, costWei = 0n) {
  if (!last || last.n !== n || held <= 0n) return false;
  const bound = BigInt(last.held) * 3n / 1000n;
  return held <= (bound > costWei ? bound : costWei);
}
// Where the TAC is paid from: the Tacit chain's wallet (the default, and what a record without a source means) or the V1 DeFi pool.
// Both end the same way, with TAC in a box of these keys; only the first step differs.
export const srcOf = (rec) => (rec && rec.src === 'pool' ? 'pool' : 'chain');
const SRC_KEY = 'tacit-starfish-move-src';
export function readSrc(storage = globalThis.localStorage) {
  try { return storage.getItem(SRC_KEY) === 'pool' ? 'pool' : 'chain'; } catch { return 'chain'; }
}
function writeSrc(src, storage = globalThis.localStorage) {
  try { storage.setItem(SRC_KEY, src === 'pool' ? 'pool' : 'chain'); } catch { /* the choice is not kept */ }
}

// Reads that name a box, and the log reads made for them, go through the private route or not at all: a node asked in the open would learn which boxes are this person's.
let held = null;
function own(env) {
  if (globalThis.__tacitV2?.moveFetch) return env;
  if (!held) {
    const rpc = jsonRpc(['https://tacit-node-gw.onrender.com/eth', 'https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'], walletRpcFetch(1, { sensitive: () => true }));
    held = { rpc, read: (to, data) => rpc('eth_call', [{ to, data }, 'latest']) };
  }
  return held;
}

/// What box `address` holds of TAC in base units, with what the Tacit chain owes it (a completion collects that first), and whether it was ever used.
export async function boxState(env, address) {
  const node = own(env);
  const [code, bal, owed] = await Promise.all([
    node.rpc('eth_getCode', [address, 'latest']),
    node.read(TAC_TOKEN, `0x${SEL.balanceOf}${word(address)}`),
    node.read(LIVE, `0x${SEL.owed}${word(address)}`),
  ]);
  if (typeof code !== 'string' || !/^0x[0-9a-f]{64}$/i.test(String(bal)) || !/^0x[0-9a-f]{64}$/i.test(String(owed))) throw said('Ethereum could not be read just now. Try again in a moment.');
  const held = BigInt(bal) + BigInt(owed);
  return { address: lc(address), held, created: code !== '0x', used: code !== '0x' || held > 0n };
}
/// Every box of the move these keys have used, oldest first, and the first index never used.
export async function scanBoxes(env, w) {
  const used = [];
  let next = null;
  for (let n = 0, misses = 0; misses < MISSES && n < MAX_BOXES;) {
    const ns = [n, n + 1, n + 2];
    const states = await Promise.all(ns.map(async (k) => ({ n: k, ...await boxState(env, await w.boxAt(MOVE_BASE + k, TAC)) })));
    for (const s of states) {
      if (s.used) { used.push(s); misses = 0; } else { if (next == null) next = s; misses++; }
    }
    n += 3;
  }
  if (next == null) throw said('No unused deposit box was found. Try again in a moment.');
  return { used, next };
}
/// Deposits from these boxes that no block has taken in yet. The box is each one's refund address.
export async function pendingDeposits(env, boxes) {
  const mine = new Map(boxes.filter((b) => b.created).map((b) => [b.address, b.n]));
  if (!mine.size) return [];
  const logs = await (env.getLogs || defaultLogs)({ address: V2_CONTRACTS.chain, topics: [DEPOSITED, '0x' + word(TAC), '0x' + word(V2_CONTRACTS.boxes)] });
  const out = [];
  for (const l of logs || []) {
    const d = String(l.data).replace(/^0x/, '');
    if (d.length < 256) continue;
    const at = (i) => d.slice(i * 64, i * 64 + 64);
    const refund = '0x' + at(3).slice(24);
    if (!mine.has(lc(refund))) continue;
    const key = bytesToHex(keccak_256(hexToBytes(word(TAC) + at(0) + at(2) + at(1) + at(3))));
    const p = String(await own(env).read(V2_CONTRACTS.chain, `0x${SEL.pending}${key}`)).replace(/^0x/, '');
    if (p.length < 64 || BigInt('0x' + p.slice(0, 64)) === 0n) continue;
    const data = `0x${SEL.reclaim}${word(TAC)}${at(0)}${at(1)}${at(2)}${at(3)}`;
    const ready = await own(env).read(V2_CONTRACTS.chain, data).then(() => true, () => false);
    out.push({ n: mine.get(lc(refund)), units: BigInt('0x' + at(1)), data, ready });
  }
  return out;
}

let routed = null;
const relayFetch = (path, init) => {
  const url = `https://api.tacit.finance${path}`;
  if (globalThis.__tacitV2?.moveFetch) return globalThis.__tacitV2.moveFetch(url, init);
  // through the private route or not at all
  routed ||= apiFetch({ fetchImpl: () => Promise.reject(Object.assign(new Error('The private route is not answering. Try again in a minute.'), { routeDown: true })), ask: () => false });
  return routed(url, init);
};
export async function relayQuote(path = '/starfish-move/quote') {
  let r, j;
  try { r = await relayFetch(path); j = await r.json(); } catch { throw said('The relay is not answering right now. Try again in a minute.'); }
  if (!r.ok || !j?.ready || !/^0x[0-9a-f]{40}$/i.test(String(j.relay)) || !/^\d+$/.test(String(j.tip))) throw said('The relay is not taking moves right now. Try again in a little while.');
  return { relay: lc(j.relay), tip: BigInt(j.tip) };
}
/// Hands a signed completion to the relay and waits for it on Ethereum: its transaction hash. An error marked `ambiguous` may still have been sent.
export async function relaySubmit(data, { onSent = () => {}, pollMs = 4000, waitMs = 12 * 60e3 } = {}) {
  const id = bytesToHex(keccak_256(hexToBytes(data.replace(/^0x/, ''))));
  let job = null;
  try {
    const r = await relayFetch('/starfish-move/complete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data }) });
    const j = await r.json().catch(() => null);
    if (r.ok && j?.state) job = j;
    else if ([400, 402, 409, 413, 429, 503].includes(r.status) && j?.error) {
      throw said(r.status === 402 ? 'Gas moved while this was being prepared. Your funds are in your box; press again.' : `The relay answered: ${j.error}. Your funds are in your box; press again in a minute.`, { definite: true });
    }
  } catch (e) {
    if (e?.definite) throw e;
  }
  const until = Date.now() + waitMs;
  let told = false;
  for (;;) {
    if (job?.txHash && !told) { told = true; onSent(job.txHash); }
    if (job?.state === 'mined') return job.txHash;
    if (job && ['reverted', 'refused', 'dropped'].includes(job.state)) throw said('Ethereum did not take that completion. Your funds are in your box; press again.');
    if (Date.now() >= until) throw said('The completion has not confirmed yet. Come back in a few minutes: this picks up where it left off.', { ambiguous: true });
    await pause(pollMs);
    try {
      const r = await relayFetch(`/starfish-move/status/${id}`);
      if (r.ok) job = await r.json();
    } catch { /* asked again */ }
  }
}

/// Completes box `b` into Starfish with everything it holds, less the relay's tip.
export async function completeMove(env, w, b, { say = () => {}, maxTip = null, maxFee = null, confirm = () => false, pollMs = 4000 } = {}) {
  const [q, s, room, quoted] = await Promise.all([relayQuote(), boxState(env, b.address), tacRoom(env.read), readV2Fee().catch(() => null)]);
  const units = (s.held - q.tip) / UNIT;
  if (s.held <= q.tip || units <= 0n) throw said(`The box holds ${show(s.held / UNIT)} TAC and the relay takes ${show(q.tip / UNIT)}. Send a little more TAC to it.`);
  if (units > room.room) throw said(`Starfish has room for ${show(room.room)} TAC right now. Your TAC waits in your box until there is room.`);
  // the tip is the relay's word: it is signed for only within what was agreed when the move began, or once it has been shown here
  if ((maxTip == null || q.tip > maxTip) && !(await confirm(maxTip == null
    ? `Move ${show(units)} TAC into Starfish\n\nThe relay takes ${show(q.tip / UNIT)} of the ${show(s.held / UNIT)} TAC in your box. Continue?`
    : `Gas has risen: the relay now takes ${show(q.tip / UNIT)} TAC. Continue?`))) throw said('Your TAC stays in your box. Press again whenever you like.');
  // Starfish's fee is near flat, so on a small move it is past the wallet's share-of-amount limit: it is paid within what was shown, or asked about
  const fee = tacFee(quoted);
  let feeCap = null;
  if (fee > 0n && fee * 20n > units) {
    if ((maxFee == null || fee > maxFee) && !(await confirm(`Move ${show(units)} TAC into Starfish\n\nThe Starfish fee is about ${show(fee)} TAC of it. Continue?`))) throw said('Your TAC stays in your box. Press again whenever you like.');
    feeCap = (maxFee != null && fee <= maxFee ? maxFee : fee * 5n / 4n);
    if (feeCap >= units) throw said(`The Starfish fee is about ${show(fee)} TAC right now. Send a little more TAC to your box.`);
  }
  say('Proving on this device…');
  await pause(30);
  const onStage = (stage, info = {}) => {
    if (stage === 'warning') say(info.message);
    else if (stage === 'proof' && info.fits !== false) say('Proved. Handing it to the relay…');
  };
  return w.completeBox(MOVE_BASE + b.n, TAC, units, {
    refund: b.address, tip: q.tip, tipTo: q.relay, onStage, timeoutMs: 1, read: own(env).read, ...(feeCap == null ? {} : { maxTip: feeCap }),
    submit: (data) => relaySubmit(data, { pollMs, onSent: () => say('Sent. Waiting for Ethereum to confirm…') }),
  });
}

const tacFee = (quote) => BigInt(feeShown(quote?.assets?.find((x) => Number(x.asset) === TAC), 'deposit') ?? 0);
const CSS = `
.sfm { display: grid; gap: 10px; margin: 10px 0 0; font-size: 12.5px; text-align: left; min-width: 0; }
.sfm[hidden] { display: none; }
.sfm p { margin: 0; color: var(--mute); text-wrap: pretty; line-height: 1.55; }
.sfm .sfm-earn { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; line-height: 1.45; color: var(--mute); cursor: pointer; }
.sfm .sfm-earn input { margin: 3px 0 0; flex: none; width: auto; min-width: 0; padding: 0; }
.sfm .sfm-earn span { min-width: 0; }
.sfm .sfm-tile { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; min-width: 0; padding: 12px 14px; background: var(--field, color-mix(in srgb, var(--ink) 4%, transparent)); border: 1px solid color-mix(in srgb, var(--ink) 6%, transparent); border-radius: 16px; }
.sfm b { font-weight: 500; color: var(--ink); }
.sfm label { display: grid; gap: 4px; font-size: 12px; color: var(--mute); }
.sfm input { width: 100%; min-width: 0; padding: 8px 0 4px; font: inherit; font-size: 16px; color: var(--ink); background: none; border: 0; border-bottom: 1px solid var(--hair-2); border-radius: 0; outline: none; }
.sfm input.sfm-amt { font-size: 26px; }
.sfm input:focus-visible { outline: none; border-bottom-color: var(--kem); }
.sfm button, .sfm a.sfm-btn { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 46px; padding: 10px 14px; font: inherit; font-size: 13px; line-height: 1.3; color: var(--ink); background: none; border: 1px solid var(--hair-2); border-radius: 14px; cursor: pointer; text-decoration: none; text-align: center; }
.sfm button.sfm-go, .sfm a.sfm-btn.sfm-go { color: var(--card); background: var(--kem); border-color: var(--kem); font-weight: 500; }
.sfm button:disabled { opacity: .5; cursor: default; }
.sfm button.sfm-link { width: fit-content; min-height: 32px; padding: 4px 0; font-size: 12px; border: 0; border-radius: 0; text-decoration: underline; text-underline-offset: 3px; justify-self: start; }
.sfm ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.sfm li { display: flex; align-items: baseline; gap: 9px; color: var(--mute); min-width: 0; }
.sfm li i { flex: none; display: inline-grid; place-items: center; width: 19px; height: 19px; border: 1px solid var(--hair-2); border-radius: 50%; font-style: normal; font-size: 11px; }
.sfm li[data-now] { color: var(--ink); }
.sfm li[data-now] i { border-color: var(--kem); color: var(--kem); }
.sfm li[data-done] i { background: var(--kem); border-color: var(--kem); color: var(--card); }
.sfm code { display: block; font: inherit; font-size: 11.5px; color: var(--mute); overflow-wrap: anywhere; }
.sfm .sfm-say { padding: 10px 12px; color: var(--ink); background: color-mix(in srgb, var(--ink) 4%, transparent); border-left: 2px solid var(--kem); overflow-wrap: anywhere; }
.sfm .sfm-say:empty { display: none; }
.sfm details summary { min-height: 28px; font-size: 12px; color: var(--mute); cursor: pointer; }
.sfm details[open] { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.sfm .sfm-src { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; }
.sfm .sfm-src button { min-height: 38px; padding: 8px 10px; font-size: 12.5px; }
.sfm .sfm-src button[aria-checked="true"] { color: var(--ink); border-color: var(--kem); background: color-mix(in srgb, var(--kem) 10%, transparent); }
`;
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else e.setAttribute(k, v === true ? '' : v); }
  e.append(...kids.filter((x) => x != null && x !== false));
  return e;
};
const amountText = (units) => { const f = String(units % 100_000_000n).padStart(8, '0').replace(/0+$/, ''); return `${units / 100_000_000n}${f ? `.${f}` : ''}`; };
const rememberQuiet = (a) => { try { rememberBox(a); } catch { /* the room check before the V1 withdrawal is a courtesy */ } };
const mounted = new WeakMap();
export function injectCss() { if (!document.getElementById('sfm-css')) document.head.append(el('style', { id: 'sfm-css' }, CSS)); }

/// Draws the move into `root`. env: { wallet(): the Starfish wallet or null, connect(), read(to, data), rpc(method, params), address(), sendTx(tx), amount? }.
/// Called again it repaints; while `root.hidden` it reads nothing.
export function mountMove(root, env) {
  let m = mounted.get(root);
  if (m) { m.env = env; if (!root.hidden && !m.state.busy) m.look(); return m; }
  if (!document.getElementById('sfm-css')) document.head.append(el('style', { id: 'sfm-css' }, CSS));
  const S = { short: null, rec: null, used: [], next: null, deposits: [], fee: null, busy: false, looking: false, msg: '', amount: env.amount || '', scanned: false, autoAt: 0, room: null, done: false, painted: null, quote: null, src: readSrc() };
  root.classList.add('sfm');
  const say = (t) => { S.msg = t || ''; const p = root.querySelector('.sfm-say'); if (p) p.textContent = S.msg; };
  const act = async (f) => {
    if (S.busy) return;
    S.busy = true; say(''); paint();
    const w = m.env.wallet(), from = m.env.address();
    const checkSession = () => {
      if (!w || w !== m.env.wallet() || from !== m.env.address()) throw said('Wallet changed. Check the original wallet before continuing.');
    };
    const confirm = async (...args) => {
      checkSession();
      const yes = await askYes(...args);
      if (yes) checkSession();
      return yes;
    };
    try { checkSession(); await f(w, confirm, checkSession); } catch (e) { say(e?.code === 4001 ? 'Cancelled. Nothing was sent.' : e?.message || String(e)); }
    S.busy = false; paint(); look();
  };
  async function look() {
    const w = m.env.wallet();
    if (!w) { paint(); return; }
    if (root.hidden || S.looking || document.hidden) return;
    S.looking = true;
    try {
      const short = await w.shortAddress();
      if (short !== S.short) Object.assign(S, { short, scanned: false, used: [], deposits: [], next: null, done: false });
      S.rec = readRec(short);
      if (!S.scanned) {
        const r = await scanBoxes(m.env, w);
        Object.assign(S, { used: r.used, next: r.next, scanned: true });
      } else {
        const known = [...S.used];
        if (S.rec && !known.some((b) => b.n === S.rec.n)) known.push({ n: S.rec.n, address: lc(await w.boxAt(MOVE_BASE + S.rec.n, TAC)) });
        const fresh = await Promise.all(known.filter((b) => b.held !== 0n || b.n === S.rec?.n).map(async (b) => ({ n: b.n, ...await boxState(m.env, b.address) })));
        S.used = known.map((b) => fresh.find((x) => x.n === b.n) || b).filter((b) => b.used);
      }
      S.deposits = await pendingDeposits(m.env, S.used);
      const [fee, room, quote] = await Promise.all([readV2Fee().catch(() => null), tacRoom(m.env.read).catch(() => null), relayQuote().catch(() => null)]);
      S.fee = fee; S.quote = quote;
      if (room) S.room = room.cap === NO_CAP ? null : room.room;
      const mine = S.rec && S.used.find((b) => b.n === S.rec.n);
      if (mine && !(mine.held >= DUST) && mine.created) { writeLast(short, { n: mine.n, held: String(BigInt(S.rec.units) * UNIT), at: Date.now() }); writeRec(short, null); S.rec = null; S.done = true; }
      if (S.msg.startsWith('Having trouble')) S.msg = '';
      paint();
      // the TAC of a confirmed move has arrived: it goes on without another press
      if (mine?.held >= DUST && S.rec?.auto && !S.busy && Date.now() - S.autoAt > 90e3) { S.autoAt = Date.now(); finish(mine); }
    } catch {
      if (!S.msg) S.msg = 'Having trouble reading your move right now. Your TAC is safe, and this keeps retrying.';
      paint();
    } finally { S.looking = false; }
  }
  function finish(b) {
    const run = () => act(async (w, confirm) => {
      const maxTip = S.rec?.n === b.n && S.rec.tip ? BigInt(S.rec.tip) * 3n / 2n : null;
      const maxFee = S.rec?.n === b.n && S.rec.fee ? BigInt(S.rec.fee) * 3n / 2n : null;
      await completeMove(m.env, w, b, { say, maxTip, maxFee, confirm, pollMs: Number(globalThis.__tacitV2?.movePollMs || 4000) });
      writeLast(S.short, { n: b.n, held: String(b.held), at: Date.now() });
      writeRec(S.short, null);
      Object.assign(S, { rec: null, done: true, scanned: false });
      say('');
    });
    // one tab finishes a move
    if (globalThis.navigator?.locks) navigator.locks.request(`tacit-starfish-move:${S.short}`, { ifAvailable: true }, (lock) => (lock ? run() : null));
    else run();
  }
  const feeUnits = () => feeShown(S.fee?.assets?.find((x) => Number(x.asset) === TAC), 'deposit') ?? 0n;
  // what a move of the typed amount comes to, shown under the field as it is typed
  const costs = () => {
    let units = null;
    try { units = parseUnits(S.amount, 8); } catch { /* nothing to show yet */ }
    const fee = feeUnits();
    const onTop = S.src === 'pool' ? ' The V1 pool adds its own relay fee on top, from your pool balance. You see it before you pay.' : '';
    if (!S.quote || !fee) return `No ETH needed.${onTop}`;
    const tip = S.quote.tip / UNIT, take = tip + fee;
    if (!units) return `No ETH needed. Fees are about ${show(take)} TAC, whatever the amount.${onTop}`;
    if (units <= take) return `Move more than ${show(take)} TAC: that is about what the fees come to.`;
    return `You get about ${show(units - take)} TAC, private. Relay ${show(tip)}, Starfish ${show(fee)}. No ETH needed.${onTop}`;
  };
  const start = () => act(async (w, confirm, checkSession) => {
    let units = null;
    try { units = parseUnits(S.amount, 8); } catch { /* said below */ }
    if (!units) throw said('Enter how much TAC to move.');
    const [q, r, room] = await Promise.all([relayQuote(), scanBoxes(m.env, w), tacRoom(m.env.read)]);
    const tip = q.tip / UNIT, fee = feeUnits();
    if (units <= tip + fee) throw said(`Move more than ${show(tip + fee)} TAC: that is what the relay and Starfish take.`);
    if (units > room.room) throw said(`Starfish has room for ${show(room.room)} TAC right now. Move that much or less.`);
    const lines = [`Move ${show(units)} TAC to Starfish`, '', `Relay: about ${show(tip)} TAC`, ...(fee ? [`Starfish fee: about ${show(fee)} TAC`] : []), `You get about ${show(units - tip - fee)} TAC, private.`, '', S.src === 'pool' ? 'Next, pay it from the V1 DeFi pool. No ETH needed.' : 'Next, send the TAC from your Tacit wallet. No ETH needed.'];
    // the figures were under the field already unless they could not be read then, or have risen by a fifth since
    if ((!S.quote || q.tip > S.quote.tip * 6n / 5n) && !(await confirm(lines.join('\n'), { ok: 'Continue' }))) throw said('');
    checkSession();
    writeRec(S.short, { n: r.next.n, units: String(units), tip: String(q.tip), fee: String(fee), auto: true, src: S.src, at: Date.now() });
    rememberQuiet(r.next.address);
    Object.assign(S, { rec: { n: r.next.n, units: String(units), tip: String(q.tip), fee: String(fee), auto: true, src: S.src }, used: r.used, next: r.next, scanned: true, done: false });
  });
  function sendBack(d) {
    act(async (_, confirm, checkSession) => {
      if (!m.env.address() || !m.env.sendTx) throw said('Connect an Ethereum wallet to send this.');
      if (!(await confirm(`Your connected wallet sends this and pays the gas.\n\nThat is public: it shows ${m.env.address()} with this Starfish deposit and its box. Continue?`))) throw said('');
      await m.env.sendTx({ to: V2_CONTRACTS.chain, data: d.data, onWalletPhase: checkSession });
      say('Sent. The TAC comes back to your box once Ethereum confirms it.');
      S.scanned = false;
    });
  }
  function takeOut(b, to) {
    act(async (w, confirm, checkSession) => {
      if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw said('Enter the Ethereum address to send it to.');
      if (!(await confirm(`Send ${show(b.held / UNIT)} TAC from your box to\n${to}\n\nThis is a public transfer, and your connected wallet pays the gas.`, { ok: 'Send' }))) throw said('');
      await w.reclaimBox(MOVE_BASE + b.n, TAC, to, { token: TAC_TOKEN, checkSession, read: own(m.env).read });
      say('Sent.');
      S.scanned = false;
    });
  }
  function steps(at, src = 'chain') {
    const names = [src === 'pool' ? 'Pay from the V1 DeFi pool' : 'Send the TAC from your Tacit wallet', 'It moves into Starfish by itself', 'It shows in your private balance'];
    return el('ol', {}, ...names.map((t, i) => el('li', { 'data-done': i < at, 'data-now': i === at }, el('i', { 'aria-hidden': 'true' }, i < at ? '✓' : String(i + 1)), el('span', {}, t))));
  }
  function paint() {
    const w = m.env.wallet();
    // nothing is redrawn under the reader's hands unless what it says has changed
    const key = JSON.stringify([!!w, m.env.address(), S.short, S.rec, S.src, S.scanned, S.busy, S.done, String(S.room), String(S.quote?.tip), String(feeUnits()), S.used.map((b) => [b.n, String(b.held)]), S.deposits.map((d) => [d.data, d.ready])]);
    if (key === S.painted && root.childElementCount) { say(S.msg); return; }
    S.painted = key;
    const kept = {}; for (const i of root.querySelectorAll('input[name]')) kept[i.name] = i.value;
    const open = new Set([...root.querySelectorAll('details[open]')].map((d) => d.dataset.k));
    const out = [];
    if (!w) {
      out.push(el('p', {}, 'TAC from your Tacit V1 balance or the V1 DeFi pool lands private in Starfish. No ETH needed.'),
        el('button', { type: 'button', class: 'sfm-go', onclick: () => m.env.connect() }, m.env.address() ? 'Sign to open' : 'Connect wallet'));
    } else if (!S.scanned && !S.used.length && !S.rec) {
      out.push(el('p', {}, 'Opening…'));
    } else {
      const holding = S.used.filter((b) => b.held >= DUST);
      const waiting = S.rec && !holding.some((b) => b.n === S.rec.n) ? S.rec : null;
      const last = readLast(S.short), cost = (S.quote?.tip ?? 0n) + feeUnits() * UNIT;
      for (const b of holding) {
        if (S.rec?.n !== b.n && isMoveRefund(last, b.n, b.held, cost)) {
          out.push(el('div', { class: 'sfm-tile' },
            el('b', {}, `${show(b.held / UNIT)} TAC refund from your move`),
            el('p', {}, 'Starfish paid back what your move\'s deposit paid above its share. It is in your move box.'),
            el('details', { 'data-k': `out${b.n}`, open: open.has(`out${b.n}`) }, el('summary', {}, 'Send it to an Ethereum address'),
              el('label', {}, 'Address', el('input', { name: `to${b.n}`, placeholder: '0x…', autocomplete: 'off', spellcheck: 'false', value: kept[`to${b.n}`] || '' })),
              el('button', { type: 'button', disabled: S.busy, onclick: () => takeOut(b, root.querySelector(`input[name="to${b.n}"]`).value.trim()) }, 'Send it there'))));
          continue;
        }
        out.push(el('div', { class: 'sfm-tile' },
          el('b', {}, `${show(b.held / UNIT)} TAC arrived`), steps(1, srcOf(S.rec?.n === b.n ? S.rec : null)),
          el('button', { type: 'button', class: 'sfm-go', disabled: S.busy, onclick: () => finish(b) }, S.busy ? 'Moving…' : 'Move into Starfish'),
          el('details', { 'data-k': `out${b.n}`, open: open.has(`out${b.n}`) }, el('summary', {}, 'Send it to an Ethereum address instead'),
            el('label', {}, 'Address', el('input', { name: `to${b.n}`, placeholder: '0x…', autocomplete: 'off', spellcheck: 'false', value: kept[`to${b.n}`] || '' })),
            el('button', { type: 'button', disabled: S.busy, onclick: () => takeOut(b, root.querySelector(`input[name="to${b.n}"]`).value.trim()) }, 'Send it there'))));
      }
      for (const d of S.deposits) {
        out.push(el('div', { class: 'sfm-tile' }, el('b', {}, `${show(d.units)} TAC`), steps(2),
          d.ready
            ? el('button', { type: 'button', disabled: S.busy, onclick: () => sendBack(d) }, 'Bring it back to my box')
            : el('p', {}, 'A Starfish block takes it in, usually in about 20 minutes. If none does in 7 days, it comes back to your box.')));
      }
      if (waiting) {
        const units = BigInt(waiting.units);
        const pool = srcOf(waiting) === 'pool';
        const link = el('a', { class: 'sfm-btn sfm-go', target: '_blank', rel: 'noopener' }, pool ? 'Pay from the V1 DeFi pool' : 'Send from my Tacit wallet'), code = el('code', {}, '…'), earn = el('div', {});
        out.push(el('div', { class: 'sfm-tile' }, el('b', {}, `Move ${show(units)} TAC`), steps(0, pool ? 'pool' : 'chain'), link, code, earn,
          el('p', {}, pool
            ? 'The V1 DeFi pool opens on its Send tab with the payment filled in. Check the address, press Review, then Confirm and pay publicly, and come back: the rest happens by itself, usually within 40 minutes. Ethereum shows this box and the amount, not who paid.'
            : 'Your V1 wallet opens with the payment filled in. Press Pay there and come back: the rest happens by itself, usually within 40 minutes.'),
          el('button', { type: 'button', class: 'sfm-link', disabled: S.busy, onclick: () => { writeRec(S.short, null); S.rec = null; paint(); } }, 'Change the amount')));
        w.boxAt(MOVE_BASE + waiting.n, TAC).then((a) => {
          rememberQuiet(a);
          link.href = pool ? `/#tab=csend&to=${a}&asset=cTAC&amt=${amountText(units)}` : `/tac/#to=${a}&amt=${amountText(units)}`;
          code.textContent = a;
          earn.replaceChildren(earnControl(m.env, el, { box: a, index: MOVE_BASE + waiting.n, asset: TAC, say }));
        }, () => {});
      }
      if (S.done && !S.deposits.length && !holding.length && !waiting) out.push(el('div', { class: 'sfm-tile' }, el('b', {}, 'Moved'), steps(3)));
      if (!waiting && !holding.length) {
        out.push(el('div', { class: 'sfm-tile' },
          el('b', {}, 'Where is your TAC?'),
          el('div', { class: 'sfm-src', role: 'radiogroup', 'aria-label': 'Where your TAC is' },
            ...[['chain', 'Tacit wallet'], ['pool', 'V1 DeFi pool']].map(([k, t]) => el('button', { type: 'button', role: 'radio', 'aria-checked': String(S.src === k), disabled: S.busy, onclick: () => { S.src = k; writeSrc(k); paint(); } }, t))),
          el('label', {}, S.src === 'pool' ? 'TAC to move from the V1 DeFi pool' : 'TAC to move from V1', el('input', { class: 'sfm-amt', name: 'amount', inputmode: 'decimal', autocomplete: 'off', placeholder: '0', value: S.amount, oninput: (e) => { S.amount = e.target.value.trim(); root.querySelector('.sfm-costs').textContent = costs(); } })),
          el('p', { class: 'sfm-costs' }, costs()),
          S.room != null ? el('p', {}, `Room for ${show(S.room)} TAC right now.`) : null),
        el('button', { type: 'button', class: 'sfm-go', disabled: S.busy, onclick: start }, S.busy ? 'One moment…' : 'Move to Starfish'));
      }
    }
    out.push(el('p', { class: 'sfm-say', role: 'status' }, S.msg));
    root.replaceChildren(...out);
  }
  m = { env, paint, look, state: S };
  mounted.set(root, m);
  paint();
  look();
  setInterval(look, Number(globalThis.__tacitV2?.movePollMs || 10_000));
  return m;
}

async function defaultLogs(filter) {
  const node = globalThis.__tacitV2?.moveFetch ? jsonRpc(['https://ethereum-rpc.publicnode.com']) : own(null).rpc;
  const head = BigInt(await node('eth_blockNumber', [])), asks = [];
  for (let a = BORN; a <= head; a += 9500n) asks.push(node('eth_getLogs', [{ ...filter, fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : 'latest' }]));
  return (await Promise.all(asks)).flat();
}
