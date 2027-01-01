// ETH from a Tornado Cash note into Starfish beta, drawn by the /starfish/ card. The note's withdrawal is proved on this device, its gas is paid
// from the note (fixed-pool-paymaster.js) and it pays a deposit box of the Starfish keys; the box is completed into a Starfish deposit by the relay
// (server/starfish-move.mjs), which is paid from the box. No Ethereum account signs or sends anything. The note is held in memory only.
//
// Box n of this flow is the wallet's ETH box at index TORNADO_BASE + n, and a new note takes the first n never used, so the keys alone find every
// box again. A box is its own deposit's refund address.
import { keccak_256, bytesToHex, hexToBytes } from '/vendor/tacit-deps.min.js';
import { walletRpcFetch, bundlerFetch, poolHistory } from '/private-route.js?cb=7506dcc8';
import { jsonRpc } from '/json-rpc.js?cb=e832415e';
import { V2_CONTRACTS, feeShown, formatValue, readV2Fee } from '/starfish/wallet/starfish-v2.js?cb=4a94ffc5';
import { relayQuote, relaySubmit, injectCss, askYes } from '/starfish/wallet/move.js?cb=bbfcf1a8';
import { parseNoteString, FIXED_POOLS } from '/fixed-pool-notes.js?cb=82058dec';
import { makeFlow, newSession, describeNote } from '/fixed-pool-flow.js?cb=9a63931b';
import { workerProver } from '/fixed-pool-prover.js?cb=307cfddc';
import { MAX_FEE_PERCENT, readFallbackGasPrice, worstCaseFee } from '/fixed-pool-paymaster.js?cb=a4e2db72';
import { earnControl, claimControl, linkBox } from '/starfish/wallet/points-link.js?cb=65fe3a01';
import { completeEthBox } from '/starfish/wallet/box-complete.js?cb=58f2353e';

export const TORNADO_BASE = 0x54430000;
export const ETH = 1, UNIT = 10n ** 10n;
export const DUST = 2n * 10n ** 15n;
// A deposit is made with a little room for the pool's rate to rise before its block lands (starfish-v2-wallet.js DEPOSIT_ROOM_BPS). The block that takes it in pays what was not used back to the box.
const ROOM_BPS = 25n, CHANGE_SEEN = 10n ** 14n;
const BETA = '0x000000000000001a8f86d612db457d7c0252a282';
const SEL = { pending: '1808eeb8', reclaim: '1daa57fb', cap: '6cc6a48c', inChain: '72245946', waiting: '8e9f8087' };
const DEPOSITED = '0x6d416aa11f7b944874fb73a05959b85779562f9bec1bcfe93dfa8ad5ad743c37';
const BORN = 26645808n, DAY_BLOCKS = 7200n;
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const lc = (x) => String(x).toLowerCase();
const show = (wei) => formatValue(BigInt(wei) / UNIT, 4);
const said = (message) => new Error(message);

let held = null;
// every read here names a box or a note's nullifier, or sits next to one that does: the private route or not at all
function node() {
  if (globalThis.__tacitV2?.tornadoRpc) return globalThis.__tacitV2.tornadoRpc;
  return (held ||= jsonRpc(['https://tacit-node-gw.onrender.com/eth', 'https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'], walletRpcFetch(1, { sensitive: () => true })));
}
const read = (to, data) => node()('eth_call', [{ to, data }, 'latest']);

export async function boxState(address) {
  const [code, bal] = await Promise.all([node()('eth_getCode', [address, 'latest']), node()('eth_getBalance', [address, 'latest'])]);
  if (typeof code !== 'string' || !/^0x[0-9a-f]+$/i.test(String(bal))) throw said('Ethereum could not be read just now. Try again in a moment.');
  const has = BigInt(bal);
  return { address: lc(address), held: has, created: code !== '0x', used: code !== '0x' || has > 0n };
}
// `reserved`: box numbers this browser has handed to a withdrawal that may still land. They are never handed out again, and are looked at however far they are.
const GAP = 6;
export async function scanBoxes(w, reserved = []) {
  const used = [], held = new Set(reserved);
  let next = null;
  const at = async (k) => ({ n: k, ...await boxState(await w.boxAt(TORNADO_BASE + k, ETH)) });
  let n = 0;
  for (let misses = 0; (misses < GAP || next == null) && n < 512; n += GAP) {
    for (const s of await Promise.all(Array.from({ length: GAP }, (_, i) => at(n + i)))) {
      if (s.used) { used.push(s); misses = 0; } else { if (next == null && !held.has(s.n)) next = s; misses++; }
    }
  }
  for (const s of await Promise.all([...held].filter((k) => k >= n).map(at))) if (s.used) used.push(s);
  if (next == null) throw said('No unused deposit box was found. Try again in a moment.');
  return { used, next };
}
/// Room under the beta's ETH cap, in wei.
export async function ethRoom() {
  const a = word(ETH);
  const [cap, inChain, waiting] = await Promise.all([SEL.cap, SEL.inChain, SEL.waiting].map(async (s) => BigInt(await read(BETA, `0x${s}${a}`))));
  const left = cap - inChain - waiting;
  return (left > 0n ? left : 0n) * UNIT;
}
// The deposits boxes have made, read once and then only from where the last read ended (a few blocks over, for a block that was replaced).
const seenLogs = { next: BORN, rows: new Map() };
/// Whether what box `b` holds is what its deposit did not use: the box has made a deposit, and this is under a hundredth of it (one that was sent back is all of it).
/// null while the deposits have not been read.
export function isChange(b) {
  if (!b.created || b.held <= 0n) return false;
  if (seenLogs.next === BORN) return null;
  let made = 0n;
  for (const r of seenLogs.rows.values()) if (r.refund === b.address && r.units > made) made = r.units;
  return b.held < made * UNIT / 100n;
}
async function pendingDeposits(boxes) {
  const mine = new Set(boxes.filter((b) => b.created).map((b) => b.address));
  if (!mine.size) return { open: [], recent: [] };
  const head = BigInt(await node()('eth_blockNumber', [])), asks = [];
  for (let a = seenLogs.next; a <= head; a += 9500n) asks.push(node()('eth_getLogs', [{ address: V2_CONTRACTS.chain, topics: [DEPOSITED, '0x' + word(ETH), '0x' + word(V2_CONTRACTS.boxes)], fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : 'latest' }]));
  for (const l of (await Promise.all(asks)).flat()) {
    const d = String(l.data).replace(/^0x/, '');
    if (d.length < 256) continue;
    const at = (i) => d.slice(i * 64, i * 64 + 64);
    const key = bytesToHex(keccak_256(hexToBytes(word(ETH) + at(0) + at(2) + at(1) + at(3))));
    if (!seenLogs.rows.has(key)) seenLogs.rows.set(key, { key, body: '0x' + at(2), refund: lc('0x' + at(3).slice(24)), units: BigInt('0x' + at(1)), block: BigInt(l.blockNumber || 0), settled: false });
  }
  if (head - 20n > seenLogs.next) seenLogs.next = head - 20n;
  const open = [...seenLogs.rows.values()].filter((r) => mine.has(r.refund) && !r.settled);
  const still = await Promise.all(open.map(async (r) => {
    const p = String(await read(V2_CONTRACTS.chain, `0x${SEL.pending}${r.key}`)).replace(/^0x/, '');
    if (!/^[0-9a-f]{64,}$/i.test(p)) throw said('Incomplete deposit status');
    const waits = BigInt('0x' + p.slice(0, 64)) !== 0n;
    if (!waits && r.block + 20n < head) r.settled = true;   // taken in or sent back, and old enough that no block will undo it
    return waits;
  }));
  // `recent`: the boxes whose deposit was taken in within the last day, so a page opened again can say that the move is over
  const open2 = new Set(open.filter((_, i) => still[i]));
  const recent = [...seenLogs.rows.values()].filter((r) => mine.has(r.refund) && !open2.has(r) && r.block + DAY_BLOCKS > head).map((r) => r.refund);
  return { open: [...open2].map(({ units, refund, body }) => ({ units, refund, body })), recent };
}

/// The note's size in wei, or an error in plain words. Nothing is read or sent.
export function noteWei(text) {
  let note;
  try { note = parseNoteString(String(text || '').trim()); } catch { throw said('That is not a Tornado Cash note. It looks like tornado-eth-1-1-0x…'); }
  if (note.chainId !== 1) throw said('That note is for another network. This takes Ethereum notes.');
  const pool = FIXED_POOLS[1].find((p) => formatValue(p.denomination / UNIT, 4) === formatValue(parseFloat(note.amount) * 1e8, 4));
  if (!pool || !/^tornado-eth-/i.test(String(text).trim())) throw said('This takes notes from the 0.01, 0.1, 1, 10 and 100 ETH pools.');
  return pool.denomination;
}

/// The notes written anywhere in `text` (a backup file, a message), each once.
export const notesIn = (text) => [...new Set(String(text || '').match(/tornado-eth-[0-9.]+-1-0x[0-9a-fA-F]{124}(?![0-9a-fA-F])/g) || [])];
const sessions = new Map();
/// The unspent notes the connected wallet made with the Tornado Cash keychain's derivation: it signs each note number, and the chain says which exist.
export async function findNotes(provider, account, say) {
  if (!provider || !account) throw said('Connect the wallet you deposited to Tornado with.');
  if (!sessions.has(account)) sessions.set(account, newSession());
  const mixed = { request: (a) => (a.method === 'eth_signTypedData_v4' ? provider.request(a) : node()(a.method, a.params || [])) };
  const flow = makeFlow({ provider: mixed, account, chainId: 1, session: sessions.get(account) });
  const { found } = await flow.scan({ onProbe: (n, signs) => say(signs ? 'Sign in your wallet to look for your notes. Nothing is sent…' : 'Looking for your notes…') });
  return found.filter((f) => !f.spent).map((f) => describeNote(f, 1).text);
}
const poolOf = (den) => FIXED_POOLS[1].find((p) => p.denomination === den);
const reader = () => ({ request: ({ method, params = [] }) => node()(method, params) });
/// Whether the note was withdrawn already.
export const isSpent = (text) => makeFlow({ provider: reader(), account: null, chainId: 1 }).spent(poolOf(noteWei(text)), parseNoteString(text).nullifierHash);

// One prover and one set of pool trees for the page, so what a withdrawal needs is made ready while the person is still pasting and signing in: the prover's download when the panel
// opens, the pool's deposits and tree when a note is recognized. Neither says anything about the note: the pool's whole history is read, through the private route.
const SHARED = { prover: null, cache: { pools: new Map(), loaded: null, inflight: new Map(), busy: 0 } };
const prover = () => (SHARED.prover ||= workerProver('/fixed-pool-worker.js?cb=2999c092'));
function dropProver() { try { SHARED.prover?.close(); } catch { /* gone */ } SHARED.prover = null; SHARED.cache.loaded = null; SHARED.cache.inflight.clear(); }
const poolFlow = () => makeFlow({ provider: reader(), account: null, chainId: 1, poll: 3000, history: poolHistory(1), fetchImpl: bundlerFetch() });
const failedAt = new Map();
export function warmProver() { if (!globalThis.navigator?.connection?.saveData) { try { prover(); } catch { /* made when it is needed */ } } }
/// Reads the pool of a note of `den` wei and builds its tree ahead of the withdrawal. A failure is quiet: the withdrawal does it again.
export async function warmNotes(den) {
  const pool = poolOf(den);
  if (!pool || SHARED.cache.busy || Date.now() - (failedAt.get(den) || 0) < 30e3) return;
  let at = '';
  try { await poolFlow().warmPool({ pool, prover: prover(), cache: SHARED.cache, onStep: (s) => { at = s.step; } }); } catch { failedAt.set(den, Date.now()); if (at === 'tree' && !SHARED.cache.busy && !SHARED.cache.inflight.size) dropProver(); }
}
/// The pool whose tree is ready, or being made, in wei: its notes go first.
const warmDen = () => { const at = SHARED.cache.loaded || [...SHARED.cache.inflight.keys()][0]; return FIXED_POOLS[1].find((p) => p.address === at)?.denomination ?? null; };

/// Withdraws the note into `box`, gas paid from the note. Resolves once the withdrawal is mined. An error with `maybeSent` came after the operation was handed over: it may still land.
/// `onSent`: called once when the operation is handed over: the prover is free for the next note from then on.
/// `gas`: the most gas that was shown, in wei; several times that is asked about.
export async function withdrawToBox(noteText, box, say, { gas = null, confirm = () => false, onSent = () => {} } = {}) {
  const words = { read: 'Reading the Tornado pool…', tree: 'Building the pool’s tree on this device…', prove: 'Proving your withdrawal on this device…', price: 'Gas is high. Waiting for it to come down…', reprice: 'Gas moved. Proving again…', wait: 'Sent. Waiting for Ethereum to confirm…' };
  // a tree being made for another pool is let finish: the prover holds one at a time
  if (SHARED.cache.inflight.size) { say(words.tree); await Promise.allSettled([...SHARED.cache.inflight.values()]); }
  SHARED.cache.busy++;
  let at = '';
  try {
    return await poolFlow().withdrawSponsored({
      noteText: noteText.trim(), recipient: box, prover: prover(), cache: SHARED.cache,
      confirm: async ({ fee, denomination }) => fee * 100n <= denomination * MAX_FEE_PERCENT && (gas == null || fee <= gas * 3n || !!(await confirm(`Gas has risen: withdrawing this note now takes up to ${show(fee)} ETH of it. Continue?`))),
      onStep: (s) => {
        at = s.step;
        if (s.step === 'wait') onSent();
        if (s.step === 'read' && s.of > 1) say(`Reading the Tornado pool… ${Math.round(100 * s.done / s.of)}%`);
        else if (words[s.step]) say(words[s.step]);
        else if (s.step === 'quote') say(`Withdrawing to your box. Gas is at most ${show(s.fee)} ETH…`);
      },
    });
  } catch (e) {
    const text = String(e?.message || e);
    if (at === 'tree' || at === 'prove') dropProver();   // what failed may be the prover itself: the next try gets a new one
    throw Object.assign(new Error(text), { maybeSent: /may still go through/.test(text) || (at === 'wait' && !/failed on chain/.test(text)) });
  } finally { SHARED.cache.busy--; }
}
/// Waits for the box to show the ETH a mined withdrawal paid it (a node can be a block behind).
async function funded(address, tries = 20, every = 3000) {
  for (let t = 0; t < tries; t++) {
    if (t) await new Promise((ok) => setTimeout(ok, every));
    const s = await boxState(address).catch(() => null);
    if (s?.held >= DUST) return s;
  }
  throw said('Withdrawn. Waiting for your box to show it; this carries on by itself.');
}

/// Completes box `b` into Starfish with what it holds, less the relay's tip.
/// The relay sends it, with the box as the refund address, so no Ethereum account shows. `self` completes it from the connected wallet instead (asked first: that wallet is then public on the deposit);
/// `auto` is the page's own retry, which never asks and so never takes that road.
/// `watched`: this page tries the box again by itself, so a refusal says that and not to press again.
/// `maxFee`: the Starfish fee, in units, that was agreed to when the move began. It is near flat, so on a small note it is past the wallet's share-of-amount limit: it is paid within
/// what was agreed, or asked about.
export async function completeFromBox(w, b, { say = () => {}, confirm = () => false, pollMs = 4000, self = false, auto = false, watched = auto, maxFee = null } = {}) {
  const [s, room, quoted] = await Promise.all([boxState(b.address), ethRoom(), readV2Fee().catch(() => null)]);
  const fee = starfishFee(quoted);
  let cap = null;
  if (fee * UNIT * 20n > s.held && s.held > 0n) {
    if (maxFee != null && fee <= maxFee) cap = maxFee;
    else if (!auto && await confirm(`The Starfish fee is about ${show(fee * UNIT)} ETH of the ${show(s.held)} ETH in your box. Continue?`)) cap = fee * 5n / 4n;
    else throw said(auto ? `The Starfish fee is ${show(fee * UNIT)} ETH right now, a large part of this box. Your ETH waits there: press Move into Starfish to go on.` : 'Your ETH stays in your box. Press again whenever you like.');
  }
  return completeEthBox({
    w, index: TORNADO_BASE + b.n, address: b.address, held: s.held, room, self, auto, confirm, say, read, maxFee: cap,
    quote: () => relayQuote('/starfish-move/quote-eth'),
    submit: (data, o) => relaySubmit(data, { pollMs, ...(watched ? { next: 'this page tries again by itself.' } : {}), ...o }).catch((e) => { if (e?.busy && watched) e.message = BUSY; throw e; }),
    onStage: (stage, info = {}) => { if (stage === 'warning') say(info.message); },
  });
}
const BUSY = 'The relay is busy. Your ETH is safe in your box, and this page tries again by itself.';
const starfishFee = (fee) => BigInt(feeShown(fee?.assets?.find((x) => Number(x.asset) === ETH), 'deposit') ?? 0);

// The boxes this browser is waiting on, per account: { boxes: [{ n, at, inbox? }] }. One written before there could be several is a single { n, at }.
const recKey = (short) => `tacit-starfish-tornado-v1:${short}`;
export function readRecs(short) {
  try {
    const r = JSON.parse(localStorage.getItem(recKey(short)) || 'null');
    return (Array.isArray(r?.boxes) ? r.boxes : r ? [r] : []).filter((x) => Number.isSafeInteger(x?.n) && x.n >= 0 && x.n < 1e6);
  } catch { return []; }
}
function writeRecs(short, boxes) { try { if (boxes.length) localStorage.setItem(recKey(short), JSON.stringify({ boxes })); else localStorage.removeItem(recKey(short)); } catch { /* the keys still find the box */ } }
const addRec = (short, rec) => writeRecs(short, [...readRecs(short).filter((r) => r.n !== rec.n), rec]);
const dropRec = (short, n) => writeRecs(short, readRecs(short).filter((r) => r.n !== n));
// Keep box numbers reserved on this page even when browser storage fails.
// These exclusions never authorize automatic completion or store a note.
const pageBoxes = new Map();
function reservedOnPage(short) {
  if (!pageBoxes.has(short)) pageBoxes.set(short, new Set());
  return pageBoxes.get(short);
}
async function reserveBox(w, short) {
  const reserved = reservedOnPage(short);
  for (;;) {
    const { next } = await scanBoxes(w, [...reserved, ...readRecs(short).map(r => r.n)]);
    if (reserved.has(next.n)) continue;   // another panel picked it during the scan
    reserved.add(next.n);
    return next;
  }
}
const FORGET_MS = 14 * 24 * 3600e3;   // an address nothing came to in two weeks is no longer watched here (the keys still find it)

const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else e.setAttribute(k, v === true ? '' : v); }
  e.append(...kids.filter((x) => x != null && x !== false));
  return e;
};
const mounted = new WeakMap();

const CSS = `
.sft-in { display: grid; gap: 6px; }
.sft-list { display: grid; margin: -6px 0; }
.sfm .sft-list label.sft-note { display: flex; align-items: center; gap: 10px; min-height: 44px; margin: 0; padding: 0; font-size: 14px; color: var(--ink); cursor: pointer; }
.sfm .sft-note input, .sfm .sft-spread input { flex: none; width: 18px; height: 18px; margin: 0; padding: 0; accent-color: var(--kem); }
.sft-note b { flex: none; } .sft-note small { min-width: 0; margin-left: auto; font-size: 12px; color: var(--mute); }
.sfm label.sft-note[data-spent] { opacity: .55; cursor: default; }
.sft-sum { display: grid; gap: 5px; margin: 0; font-size: 13px; }
.sft-sum div { display: flex; justify-content: space-between; gap: 12px; color: var(--mute); }
.sft-sum dt, .sft-sum dd { margin: 0; } .sft-sum dd { text-align: right; }
.sft-sum div:first-child { font-size: 15px; color: var(--ink); } .sft-sum div:first-child dd { font-weight: 500; }
.sft-run { display: grid; gap: 3px; } .sft-run + .sft-run { padding-top: 10px; border-top: 1px solid var(--hair); }
.sft-run > div { display: flex; justify-content: space-between; gap: 12px; } .sft-run small { font-size: 12.5px; line-height: 1.45; color: var(--mute); }
.sft-cost .sft-dear { margin: 8px 0 0; color: var(--ink); }
.sft-gap { display: flex; flex-wrap: wrap; gap: 8px; } .sft-gap button { flex: 1; }
.sfm .sft-spread label { display: flex; align-items: center; gap: 10px; min-height: 44px; margin: 0; font-size: 14px; color: var(--ink); cursor: pointer; }
.sft-run[data-bad] small { color: var(--ink); }
.sft-bar { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; margin-top: 5px; }
.sft-bar i { height: 3px; border-radius: 2px; background: var(--hair-2); } .sft-bar i[data-on] { background: var(--kem); }
.sft-bar i[data-now] { background: var(--kem); animation: sft-now 1.4s ease-in-out infinite; }
@keyframes sft-now { 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .sft-bar i[data-now] { animation: none; opacity: .6; } }
.sfm p button.sfm-link { display: inline; width: auto; min-height: 0; padding: 0; font-size: inherit; }
.sfm.sft-drop > .sfm-tile:first-child { outline: 2px dashed var(--kem); outline-offset: 2px; }
`;

/// Draws the move into `root`. env: { wallet(), connect(), address(), provider(), landed() }. Called again it repaints; while `root.hidden` it reads nothing.
/// Notes can be added before signing in: they wait here, in memory, while their pool is read and its tree is built.
export function mountTornado(root, env) {
  let m = mounted.get(root);
  if (m) { m.env = env; if (!root.hidden) { if (!m.state.busy) m.look(true); m.warm(); } return m; }
  injectCss();
  if (!document.getElementById('sft-css')) document.head.append(el('style', { id: 'sft-css' }, CSS));
  // notes: [{ text, den, on, spent }]   run: [{ den, step, text, bad }], the notes being moved now
  const S = { short: null, tracking: new Map(), confirmed: new Set(), discoveredAt: 0, recs: [], used: [], deposits: [], fee: null, quote: null, gas: null, pricedAt: 0, lookedAt: 0, note: '', notes: [], run: [], busy: false, looking: false, msg: '', scanned: false, again: false, autoAt: 0, done: false, painted: null, inbox: null, inboxIndex: null, earn: false, spread: false, gap: null };
  root.classList.add('sfm');
  const say = (t) => { S.msg = t || ''; const p = root.querySelector('.sfm-say'); if (p) p.textContent = S.msg; };
  // An action or wallet switch supersedes any box read still in flight.
  let generation = 0, readingWallet = null;
  function invalidate() {
    generation++;
    scans.clear();
    S.looking = S.again = false;
  }
  const act = async (f) => {
    if (S.busy) return;
    invalidate();
    S.busy = true; say(''); paint();
    try { await f(m.env.wallet()); } catch (e) { say(e?.message || String(e)); }
    S.busy = false; paint(); look(true);
  };
  // one tab at a time moves an account's boxes: two would sign for the same one
  const alone = (f, { quiet = false } = {}) => {
    if (!globalThis.navigator?.locks) return f();
    return navigator.locks.request(`tacit-starfish-tornado:${S.short}`, { ifAvailable: true }, (lock) => { if (lock) return f(); if (!quiet) throw said('Another tab is already moving your notes. Follow it there.'); });
  };
  // a box with ETH that is to be moved: not one that holds only its deposit's change, and not one that cannot be told yet
  // When logs lag, use the receipt amount only after the wallet sees that body.
  const remainder = (b) => b.created && b.held > 0n && b.held < (S.tracking.get(b.n)?.units || 0n) * UNIT / 100n;
  const changeFor = (b) => (S.confirmed.has(b.n) && remainder(b)) || isChange(b);
  const waiting = (b) => b.held >= DUST && changeFor(b) === false;
  const picked = () => S.notes.filter((x) => x.on && !x.spent);
  // what a move costs, for the line under the notes. Read when the panel opens and once a minute after
  async function prices() {
    if (Date.now() - S.pricedAt < 60e3) return;
    S.pricedAt = Date.now();
    const [fee, quote, gas] = await Promise.all([readV2Fee().catch(() => null), relayQuote('/starfish-move/quote-eth').catch(() => null), readFallbackGasPrice(reader()).then((p) => worstCaseFee(p.maxFeePerGas), () => null)]);
    if (fee) S.fee = fee;
    S.quote = quote; if (gas) S.gas = gas;
    if (!quote || !gas) S.pricedAt = Date.now() - 45e3;
    const at = root.querySelector('.sft-cost'); if (at) at.replaceChildren(...costs());
  }
  function warm() {
    warmProver();
    const first = picked()[0];
    if (first && !S.busy) warmNotes(first.den);
  }
  // A relay receipt confirms submission, not inclusion. Track each deposit body in this
  // session. A restored reservation can recover the body from its box's deposit log.
  function submitted(n, result) {
    S.confirmed.delete(n);
    const receipt = result?.pending?.reclaim;
    S.tracking.set(n, { body: receipt?.body?.toLowerCase(), units: BigInt(receipt?.amount || 0) });
    S.done = false;
    m.env.landed?.();
  }
  const scans = new Map();
  async function credited(w, current) {
    const confirmed = new Set();
    for (const [n, { body, prior }] of S.tracking) {
      if (!current()) break;
      const b = S.used.find((x) => x.n === n);
      if (!b?.created || S.deposits.some(d => d.refund === b.address)) continue;
      // A receipt can name the exact body even when the log provider is far behind.
      // Only infer it for a restored box with one unambiguous deposit.
      const rows = body ? [] : [...seenLogs.rows.values()].filter(r => r.refund === b.address && !prior?.has(r.body));
      const target = body || (rows.length === 1 && rows[0].body);
      if (!target || (b.held >= DUST && !isChange(b) && !(body && remainder(b)))) continue;
      try {
        // Share an outstanding scan across polls, but keep polling other boxes.
        if (!scans.has(target)) {
          // Keep completed reads until one poll can consume the entire batch.
          scans.set(target, Promise.resolve(w.depositSeen(target)));
        }
        if (await scans.get(target)) confirmed.add(n);
      } catch { /* Retry this deposit without blocking other boxes. */ }
    }
    return confirmed;
  }
  function resetAccount(short) {
    scans.clear();
    Object.assign(S, { short, autoAt: 0, run: [], scanned: false, discoveredAt: 0, tracking: new Map(), confirmed: new Set(), used: [], deposits: [], recs: [], inbox: null, inboxIndex: null, done: false });
  }
  async function look(now = false) {
    if (root.hidden || document.hidden || S.busy) return;
    const w = m.env.wallet();
    if (w !== readingWallet) {
      invalidate();
      readingWallet = w;
      now = true;
    }
    if (S.looking) { S.again ||= now; return; }
    prices().catch(() => {});
    if (!w) { resetAccount(null); paint(); return; }
    // with nothing on its way there is nothing to follow every few seconds
    if (!now && S.scanned && !S.inbox && (!S.tracking.size || S.done) && !S.recs.length && !S.deposits.length && !S.used.some(waiting) && Date.now() - S.lookedAt < 60e3) return;
    const id = ++generation;
    const current = () => generation === id && m.env.wallet() === w;
    S.looking = true;
    try {
      const short = await w.shortAddress();
      if (!current()) return;
      if (short !== S.short) resetAccount(short);
      S.recs = readRecs(short);
      paint();
      // Rediscover boxes even if this device never had a reservation. Keep known
      // indices beyond the scan gap and watch empty boxes while a refund is possible.
      if (!S.scanned || now || Date.now() - S.discoveredAt >= 60e3) {
        const indices = [...S.recs, ...S.used].map(r => r.n);
        indices.push(...reservedOnPage(short));
        const { used } = await scanBoxes(w, indices);
        if (!current()) return;
        S.used = used;
        S.discoveredAt = Date.now();
        S.scanned = true;
      } else {
        const known = [...S.used];
        for (const r of S.recs) if (!known.some((b) => b.n === r.n)) known.push({ n: r.n, address: lc(await w.boxAt(TORNADO_BASE + r.n, ETH)) });
        if (S.inbox && !known.some(b => b.address === S.inbox)) known.push({ n: S.inboxIndex - TORNADO_BASE, address: S.inbox });
        const watched = new Set([...S.recs.map((r) => r.n), ...S.tracking.keys()]);
        const fresh = await Promise.all(known.filter((b) => b.held !== 0n || watched.has(b.n) || S.deposits.some((d) => d.refund === b.address)).map(async (b) => ({ n: b.n, ...await boxState(b.address) })));
        if (!current()) return;
        S.used = known.map((b) => fresh.find((x) => x.n === b.n) || b).filter((b) => b.used);
      }
      const deposits = await pendingDeposits(S.used);
      if (!current()) return;
      S.deposits = deposits.open;
      // Reopened pages show recent moves only with wallet evidence, for one day.
      for (const [n, entry] of S.tracking) if (entry.recent) S.tracking.delete(n);
      for (const b of S.used) {
        if (deposits.recent.includes(b.address) && !waiting(b) && !S.tracking.has(b.n)) S.tracking.set(b.n, { recent: true });
      }
      const restored = [];
      for (const r of S.recs) {
        const b = S.used.find((x) => x.n === r.n);
        if (b ? b.created : Date.now() - (r.at || 0) > FORGET_MS) {
          dropRec(short, r.n);
          if (b && !waiting(b) && !S.tracking.has(r.n)) restored.push(r.n);
        }
      }
      S.recs = readRecs(short);
      for (const n of restored) submitted(n);
      // A fresh device may first see an already pending deposit, without a reservation.
      for (const d of S.deposits) {
        const b = S.used.find((x) => x.address === d.refund);
        if (b) S.tracking.set(b.n, { body: d.body, units: d.units });
      }
      if (S.inbox && S.used.some((b) => b.address === S.inbox)) S.inbox = null;
      // A deployed box may contain a returned deposit. Require a new user choice.
      const ready = S.used.filter((b) => !b.created && waiting(b) && S.recs.some((r) => r.n === b.n));
      if (ready.length && !S.busy && Date.now() - S.autoAt > 90e3) { S.autoAt = Date.now(); finish(ready, { auto: true }); return; }
      S.looking = false;
      if (S.again) { S.again = false; return look(true); }
      const confirmed = await credited(w, current);
      if (!current()) return;
      scans.clear();
      const changed = [...confirmed].some(n => !S.confirmed.has(n));
      S.confirmed = confirmed;
      S.done = !S.busy && confirmed.size > 0 && confirmed.size === S.tracking.size;
      if (changed) m.env.landed?.();
      if (S.msg.startsWith('Having trouble')) S.msg = '';
      S.lookedAt = Date.now();
      paint();
    } catch {
      if (!current()) return;
      scans.clear();
      S.done = false;
      S.confirmed.clear();
      if (!S.msg) S.msg = 'Having trouble reading your boxes right now. This keeps retrying.';
      paint();
    } finally {
      if (generation === id) {
        S.looking = false;
        if (S.again) { S.again = false; look(true); }
      }
    }
  }
  const agreed = (n) => { const v = readRecs(S.short).find((r) => r.n === n)?.maxFee; return /^\d{1,18}$/.test(v || '') ? BigInt(v) : null; };
  function finish(boxes, { self = false, auto = false } = {}) {
    act((w) => alone(async () => {
      await checkOwner(w);
      let bad = null;
      for (const b of boxes) {
        // a box found by its keys alone is watched from the first press on
        const watched = !b.created && waiting(b);
        if (watched && !readRecs(S.short).some((r) => r.n === b.n)) addRec(S.short, { n: b.n, at: Date.now() });
        // A retry may settle before the next poll even if the relay reply is lost.
        // Never use the returned deposit as evidence for its replacement.
        if (b.created && waiting(b)) {
          const prior = new Set([...seenLogs.rows.values()].filter(r => r.refund === b.address).map(r => r.body));
          const previous = S.tracking.get(b.n);
          for (const body of previous?.prior || []) prior.add(body);
          if (previous?.body) prior.add(previous.body);
          S.tracking.set(b.n, { prior });
          S.confirmed.delete(b.n);
          S.done = false;
        }
        try {
          const result = await completeFromBox(w, b, { say, confirm: askYes, self, auto, watched, maxFee: agreed(b.n) });
          dropRec(S.short, b.n);
          S.run = S.run.filter((r) => r.n !== b.n);
          submitted(b.n, result);
        } catch (e) { bad ||= e; }
      }
      S.scanned = false;
      if (bad) throw bad;
      say('');
    }, { quiet: auto }));
  }

  // ---- the notes
  function addNotes(texts) {
    const fresh = texts.filter((t) => { try { noteWei(t); return !S.notes.some((x) => x.text === t); } catch { return false; } }).map((text) => ({ text, den: noteWei(text), on: true, spent: null }));
    S.notes.push(...fresh);
    // said here, not after a proof: a note that is spent is marked and left out
    for (const x of fresh) isSpent(x.text).then((v) => { x.spent = v; if (v) x.on = false; paint(); }, () => {});
    if (fresh.length) S.done = false;
    paint(); warm();
    return fresh.length;
  }
  function typed(input) {
    S.note = input.value.trim();
    const all = notesIn(S.note);
    if (all.length) { S.note = ''; input.value = ''; say(addNotes(all) ? '' : 'That note is already in your list.'); return; }
    if (S.note.length < 40) { say(''); return; }
    try { noteWei(S.note); say(''); } catch (e) { say(e.message); }
  }
  const find = () => act(async () => {
    const list = await findNotes(m.env.provider?.(), m.env.address(), say);
    addNotes(list);
    say(list.length ? '' : 'No unspent notes were made with this wallet. Paste a note, or upload your backup.');
  });
  const upload = async (file) => {
    if (!file || S.busy) return;
    if (file.size > 5e6) return say('That file is too large to be a note backup.');
    const texts = notesIn(await file.text().catch(() => ''));
    if (!texts.length) return say('No Tornado Cash ETH notes were found in that file.');
    say('');
    addNotes(texts);
  };
  // a withdrawal is not sent when its gas could be over this share of the note: it waits two minutes for gas to come down, then leaves the note as it was
  const tooDear = (x) => !!S.gas && S.gas * 100n > x.den * MAX_FEE_PERCENT;
  const cost = () => {
    const list = picked(), n = BigInt(list.length), total = list.reduce((t, x) => t + x.den, 0n);
    const fee = starfishFee(S.fee) * UNIT;
    if (!n || !S.quote || !fee || !S.gas) return { total, n };
    const gas = list.reduce((t, x) => { const top = x.den * MAX_FEE_PERCENT / 100n; return t + (S.gas < top ? S.gas : top); }, 0n);
    // the figures of the deposit itself (completeBox): the room is a share of what reaches it, and Starfish's fee comes out of the rest
    const back = (total - gas - S.quote.tip * n) * ROOM_BPS / 10_000n;
    return { total, n, gas, back, relay: S.quote.tip * n, fee: fee * n, get: total - gas - back - (S.quote.tip + fee) * n };
  };
  const dearLine = () => {
    const dear = picked().filter(tooDear);
    if (!dear.length) return [];
    const big = dear.reduce((t, x) => (x.den > t ? x.den : t), 0n);
    return [el('p', { class: 'sft-dear' }, `Gas is high for a ${show(big)} ETH note right now. It moves if gas comes down within two minutes; if not, it stays untouched and you can try later.`)];
  };
  const costs = () => {
    const c = cost();
    if (!c.n) return [el('p', {}, 'No ETH needed. Gas comes out of the note.')];
    if (c.get == null) return [el('p', {}, `${show(c.total)} ETH. Gas and fees come out of the note.`)];
    const row = (a, b) => el('div', {}, el('dt', {}, a), el('dd', {}, b));
    return [el('dl', { class: 'sft-sum' }, row('You get, private', `about ${show(c.get)} ETH`), row('Withdrawal gas, at most', `${formatValue(c.gas / UNIT, 6)} ETH`), row('Relay and Starfish', `${formatValue((c.relay + c.fee) / UNIT, 6)} ETH`),
      c.back >= CHANGE_SEEN ? row('Unused, back to your box after', `about ${show(c.back)} ETH`) : ''), ...dearLine()];
  };

  async function checkOwner(w) {
    if (!w || await w.shortAddress() !== S.short || w !== m.env.wallet()) throw said('The wallet changed. Check your boxes again.');
  }
  async function selectAccount(w) {
    const short = await w.shortAddress();
    if (w !== m.env.wallet()) throw said('The wallet changed. Try again.');
    if (short !== S.short) resetAccount(short);
    return short;
  }
  // ---- the move
  const start = () => act(async (w) => {
    if (!w) throw said('Sign in to open your Starfish wallet first.');
    await selectAccount(w);
    return alone(() => run(w));
  });
  // Several notes that leave together are easy to tie to one another by the time alone. Asked for, each one after the first waits its turn; nothing of it is spent until then.
  async function gapBefore(row, left) {
    const [low, high] = globalThis.__tacitV2?.tornadoGap || [10 * 60e3, 40 * 60e3];
    const until = Date.now() + low + Math.random() * (high - low);
    await new Promise((ok, no) => {
      let t = null;
      const end = (f, v) => { clearInterval(t); S.gap = null; f(v); };
      const tick = () => {
        if (Date.now() >= until) return end(ok);
        const text = `Leaves in about ${Math.max(1, Math.ceil((until - Date.now()) / 60e3))} min`;
        if (row.text !== text) { row.text = text; paintRun(); }
      };
      S.gap = { left, go: () => { S.spread = false; end(ok); }, stop: () => end(no, Object.assign(said('Not moved. Your note is untouched.'), { stopped: true })) };
      t = setInterval(tick, 1000); tick();
    });
    paintRun();
  }
  async function run(w) {
    const loaded = warmDen();
    // a pool's notes together, the pool that is ready first: its tree is built once. One too small for today's gas holds up no other
    const list = picked().sort((a, b) => tooDear(a) - tooDear(b) || (b.den === loaded) - (a.den === loaded) || (a.den < b.den ? -1 : a.den > b.den ? 1 : 0));
    if (!list.length) throw said('Add a Tornado Cash note first.');
    // checked before any note is spent
    const total = list.reduce((t, x) => t + x.den, 0n), short = S.short;
    say('Checking…');
    const [quote, room, quoted, gas] = await Promise.all([
      relayQuote('/starfish-move/quote-eth').catch((e) => { throw said(`${e.message} Your notes are untouched.`); }),
      ethRoom(), readV2Fee().catch(() => S.fee), readFallbackGasPrice(reader()).then((p) => worstCaseFee(p.maxFeePerGas), () => S.gas),
    ]);
    if (total > room) throw said(`Starfish has room for ${show(room)} ETH right now, and ${list.length > 1 ? 'these notes are' : 'this note is'} ${show(total)}. Nothing was moved.`);
    // a small note can be smaller than its costs are worth: said and agreed to here, since a note that is spent cannot be put back
    const least = list.reduce((a, x) => (x.den < a ? x.den : a), list[0].den), fee = starfishFee(quoted);
    if (quote.tip * 20n > least * 97n / 100n) throw said(`Gas is high right now: the relay takes ${show(quote.tip)} ETH for each note. Your notes are untouched. Try again when gas is cheaper.`);
    let maxFee = null;
    if (fee * UNIT * 20n > least * 95n / 100n) {
      if (!(await askYes(`Starfish’s fee is about ${show(fee * UNIT)} ETH for each note right now, ${Number(fee * UNIT * 1000n / least) / 10}% of a ${show(least)} ETH note. It is lower when gas is cheaper.\n\nMove now?`))) throw said('Your notes are untouched. Try again whenever you like.');
      maxFee = fee * 3n / 2n;
    }
    say('');
    S.done = false; S.inbox = null;
    S.run = list.map((x) => ({ den: x.den, step: 0, text: 'Next', bad: false }));
    paint();
    const leave = (e) => { e.preventDefault(); e.returnValue = ''; };
    globalThis.addEventListener?.('beforeunload', leave);
    let awake = null;
    globalThis.navigator?.wakeLock?.request('screen').then((l) => { awake = l; }, () => {});
    let after = Promise.resolve(), failed = 0, stopped = false, dear = 0n;
    const leaving = [];
    try {
      const move = async (i, x, onSent) => {
        const row = S.run[i], tell = (t) => { row.text = t; paintRun(); };
        let n = null, address = null;
        try {
          if (x.den <= dear) throw said(`Gas is high right now for a ${show(x.den)} ETH note. It is untouched; try again when gas is cheaper.`);
          if (i && S.spread && !stopped) {
            await gapBefore(row, list.length - i);
            // a while has passed: the same wallet, the relay and the room are looked at again before the note is spent
            if (await m.env.wallet()?.shortAddress() !== short) throw Object.assign(said('Your Starfish wallet was closed. This note is untouched.'), { stopped: true });
            tell('Checking…');
            await relayQuote('/starfish-move/quote-eth').catch((e) => { throw said(`${e.message} This note is untouched.`); });
            if (x.den > await ethRoom()) throw said('Starfish has no room for this note right now. It is untouched.');
          }
          if (stopped) throw said('Not moved. Your note is untouched.');
          tell('Preparing your box…');
          ({ n, address } = await reserveBox(w, short));
          // linked before the box is funded, and before the note is spent: a refusal here costs nothing
          if (S.earn) await linkBox({ provider: m.env.provider?.(), address: m.env.address(), box: address, wallet: w, index: TORNADO_BASE + n, asset: ETH });
          row.n = n;
          addRec(short, { n, at: Date.now(), ...(maxFee == null ? {} : { maxFee: String(maxFee) }) });
          await withdrawToBox(x.text, address, tell, { gas, confirm: askYes, onSent });
        } catch (e) {
          failed++; stopped ||= !!e?.stopped;
          // the box is forgotten only when nothing can be on its way to it: a send whose answer was lost, or that is slow, may still land
          if (n != null && !e?.maybeSent) {
            dropRec(short, n);
            reservedOnPage(short).delete(n);
            delete row.n;   // the next note may reuse this number
          }
          if (/^Gas is high right now/.test(e?.message || '')) dear = x.den;   // the notes of this size and under are not made to wait it out again
          Object.assign(row, { bad: !e?.maybeSent, late: !!e?.maybeSent, text: e?.maybeSent ? `${e.message} ${readRecs(short).some((r) => r.n === n) ? 'Your box is watched, and this carries on by itself when it lands.' : 'Check your box when it lands. You may need to press Move into Starfish.'}` : e?.message || String(e) });
          if (e?.maybeSent) S.notes = S.notes.filter((y) => y !== x);
          paintRun();
          return;
        }
        S.notes = S.notes.filter((y) => y !== x);
        row.step = 1; tell('Withdrawn to your box.');
        // into Starfish while the next note is being proved, one box after another
        after = after.then(async () => {
          try {
            await funded(address);
            const result = await completeFromBox(w, { n, address }, { say: tell, auto: true, maxFee });
            dropRec(short, n);
            submitted(n, result);
            Object.assign(row, { step: 2, text: 'Deposit submitted. Waiting for a Starfish block.' });
          } catch (e) { failed++; row.held = true; row.text = e?.message || String(e); }
          paintRun();
        });
      };
      // the next note is proved while Ethereum confirms the one before it; spaced out, each is seen through first
      for (const [i, x] of list.entries()) {
        let one;
        const sent = new Promise((ok) => { one = move(i, x, ok); });
        leaving.push(one);
        await (S.spread ? one : Promise.race([sent, one]));
      }
      await Promise.all(leaving);
      await after;
    } finally {
      globalThis.removeEventListener?.('beforeunload', leave);
      awake?.release?.().catch?.(() => {});
    }
    S.scanned = false; S.autoAt = Date.now() - 60e3;   // a box that did not go through is tried again in half a minute
    if (!failed) S.run = [];
  }
  // an address to withdraw to from Tornado's own page: the box is watched like any other and completed when the ETH lands
  const inbox = () => act(async (w) => {
    const short = await selectAccount(w);
    const had = readRecs(short).filter((r) => r.inbox).at(-1);
    let n = had?.n, address = n == null ? null : lc(await w.boxAt(TORNADO_BASE + n, ETH));
    if (address && (await boxState(address)).used) address = null;
    if (!address) ({ n, address } = await reserveBox(w, short));
    else reservedOnPage(short).add(n);
    addRec(short, { n, at: Date.now(), inbox: true });
    S.recs = readRecs(short);
    Object.assign(S, { done: false, inbox: address, inboxIndex: TORNADO_BASE + n });
  });
  function takeOut(b, to) {
    act(async (w) => {
      if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw said('Enter the Ethereum address to send it to.');
      if (!m.env.address()) throw said('Connect an Ethereum wallet to send this.');
      if (!(await askYes(`Send ${show(b.held)} ETH from your box to\n${to}\n\nThis is a public transfer, and your connected wallet pays the gas.`))) throw said('');
      await checkOwner(w);
      await w.reclaimBox(TORNADO_BASE + b.n, ETH, to, { read });
      if (!S.confirmed.has(b.n)) S.tracking.delete(b.n);
      S.done = false;
      say('Sent.');
      S.scanned = false;
    });
  }

  // ---- drawing
  function steps(at) {
    const names = ['Withdrawn to a box only you control', 'Moves into Starfish by itself', 'Shows in your private balance'];
    return el('ol', {}, ...names.map((t, i) => el('li', { 'data-done': i < at, 'data-now': i === at }, el('i', { 'aria-hidden': 'true' }, i < at ? '✓' : String(i + 1)), el('span', {}, t))));
  }
  const NOT_YET = /^(Next$|Leaves in)/;
  const runTile = () => el('div', { class: 'sfm-tile sft-runs' }, ...S.run.map((r) => el('div', { class: 'sft-run', 'data-bad': r.bad },
    el('div', {}, el('b', {}, `${show(r.den)} ETH`), el('small', {}, S.confirmed.has(r.n) ? 'Moved.' : r.bad ? 'Not moved' : r.late ? 'Not confirmed yet' : r.held ? 'In your box' : NOT_YET.test(r.text) ? 'Waiting' : ['Withdrawing', 'Into Starfish', 'Submitted'][r.step])),
    el('small', { role: 'status' }, S.confirmed.has(r.n) ? 'This deposit is private in Starfish.' : r.text),
    el('span', { class: 'sft-bar', 'aria-hidden': 'true' }, ...[0, 1, 2].map((i) => el('i', { 'data-on': i < r.step || r.step === 2, 'data-now': i === r.step && r.step < 2 && !r.bad && !r.late && !r.held && !NOT_YET.test(r.text) }))))),
    S.gap ? el('div', { class: 'sft-gap' }, el('button', { type: 'button', onclick: S.gap.go }, S.gap.left > 1 ? 'Move the rest now' : 'Move it now'), el('button', { type: 'button', onclick: S.gap.stop }, 'Stop here')) : null);
  function paintRun() { const t = root.querySelector('.sft-runs'); if (t) t.replaceWith(runTile()); else paint(); }
  function goLabel() {
    const c = cost();
    if (S.busy) return S.run.length ? 'Moving…' : 'One moment…';
    if (!m.env.wallet()) return m.env.address() ? 'Sign to open Starfish' : 'Connect wallet';
    return c.n ? `Move ${show(c.total)} ETH to Starfish` : 'Move to Starfish';
  }
  // what deposits did not use, folded under the form: it is not a move that is waiting, and most often it is worth less than moving it costs
  function changeBox(boxes, open, kept) {
    const sum = boxes.reduce((t, b) => t + b.held, 0n), cost = S.quote ? S.quote.tip + starfishFee(S.fee) * UNIT : null;
    return el('details', { 'data-k': 'change', open: open.has('change') }, el('summary', {}, `${show(sum)} ETH unused from your move`),
      el('p', {}, 'A deposit carries a little extra in case the rate moves before its block. This is what it did not need, back in a box only you control. Your move is complete, and you can leave it here.'),
      ...boxes.map((b) => el('div', { class: 'sfm-tile' }, el('b', {}, `${show(b.held)} ETH`),
        cost != null && starfishFee(S.fee) > 0n && b.held >= cost * 5n ? el('button', { type: 'button', disabled: S.busy, onclick: () => finish([b]) }, `Add it to Starfish (costs about ${show(cost)} ETH)`) : null,
        el('label', {}, 'Send it to an Ethereum address', el('input', { name: `to${b.n}`, placeholder: '0x…', autocomplete: 'off', spellcheck: 'false', value: kept[`to${b.n}`] || '' })),
        el('button', { type: 'button', disabled: S.busy, onclick: () => takeOut(b, root.querySelector(`input[name="to${b.n}"]`).value.trim()) }, 'Send it there'))));
  }
  function form(w) {
    const out = [], spent = S.notes.filter((x) => x.spent).length;
    const file = el('input', { type: 'file', name: 'backup', accept: '.txt,.json,.csv,text/*,application/json', hidden: true, onchange: (e) => { upload(e.target.files[0]); e.target.value = ''; } });
    out.push(el('div', { class: 'sfm-tile' },
      S.notes.length ? el('div', { class: 'sft-list' }, ...S.notes.map((x) => el('label', { class: 'sft-note', 'data-spent': !!x.spent },
        el('input', { type: 'checkbox', checked: x.on, disabled: S.busy || !!x.spent, onchange: (e) => { x.on = e.target.checked; paint(); warm(); } }),
        el('b', {}, `${show(x.den)} ETH`), el('small', {}, x.spent ? 'Already withdrawn' : `note …${x.text.slice(-6)}`)))) : null,
      el('label', { class: 'sft-in' }, S.notes.length ? 'Add another note' : 'Your Tornado Cash note', el('input', { name: 'note', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Paste tornado-eth-…, one or several', disabled: S.busy, value: S.note, 'data-lpignore': 'true', 'data-1p-ignore': true, oninput: (e) => typed(e.target) })),
      el('div', { class: 'sfm-src' }, el('button', { type: 'button', disabled: S.busy, onclick: () => file.click() }, 'Upload a backup'), el('button', { type: 'button', disabled: S.busy, onclick: () => (m.env.address() ? find() : m.env.connect()) }, 'Find with my wallet')), file,
      el('div', { class: 'sft-cost', 'aria-live': 'polite' }, ...costs()),
      picked().length > 1 ? el('div', { class: 'sft-spread' }, el('label', {}, el('input', { type: 'checkbox', name: 'spread', checked: S.spread, disabled: S.busy, onchange: (e) => { S.spread = e.target.checked; } }), 'Space them out, 10 to 40 minutes apart'),
        el('p', {}, 'Notes moved together are easy to link by their timing. To space them out, keep this page open until the last one leaves.')) : null,
      w && picked().length ? earnControl(m.env, el, { checked: S.earn, onChange: (v) => { S.earn = v; }, say }) : null));
    out.push(S.sayEl, el('button', { type: 'button', class: 'sfm-go', disabled: S.busy || (!!w && !picked().length), onclick: () => (m.env.wallet() ? start() : m.env.connect()) }, goLabel()));
    out.push(el('p', {}, spent && !picked().length ? 'A note that was already withdrawn has nothing left to move.' : 'Your notes stay on this device. Keep this page open until they are withdrawn; check your boxes when you come back.'));
    if (!w) return out;
    out.push(S.inbox
      ? el('div', { class: 'sfm-tile' }, el('b', {}, 'Withdraw to this address on Tornado Cash'), el('code', {}, S.inbox),
        el('button', { type: 'button', onclick: (e) => { const b = e.currentTarget; navigator.clipboard?.writeText(S.inbox).then(() => { b.textContent = 'Copied'; }, () => {}); } }, 'Copy address'),
        earnControl(m.env, el, { box: S.inbox, index: S.inboxIndex, asset: ETH, say }),
        el('p', {}, 'Ethereum only, ETH only. Only your Starfish keys control it. ' + (S.recs.some((r) => r.inbox && TORNADO_BASE + r.n === S.inboxIndex)
          ? 'It moves in by itself when it lands and this page is open.' : 'Keep this page open and check the box. You may need to press Move into Starfish.')))
      : el('button', { type: 'button', class: 'sfm-link', disabled: S.busy, onclick: inbox }, 'Withdraw from Tornado’s own site instead'));
    return out;
  }
  function paint() {
    const w = m.env.wallet();
    S.sayEl = el('p', { class: 'sfm-say', role: 'status' }, S.msg);   // sits above the Move button, so a phone shows it
    const key = JSON.stringify([!!w, m.env.address(), S.short, S.busy, S.done, S.tracking.size, [...S.confirmed], S.recs.map(r => r.n), S.run.length, S.notes.length, S.used.map((b) => [b.n, String(b.held)]), S.deposits.map((d) => String(d.units)), S.notes.map((x) => [x.text.slice(-6), x.on, x.spent]), S.inbox]);
    if (key === S.painted && root.childElementCount) { say(S.msg); return; }
    S.painted = key;
    const kept = {}; for (const i of root.querySelectorAll('input[name]')) if (i.type !== 'file') kept[i.name] = i.value;
    const open = new Set([...root.querySelectorAll('details[open]')].map((d) => d.dataset.k));
    const focus = root.contains(document.activeElement) ? document.activeElement.name : null;
    const out = [], moving = S.busy && S.run.length;
    if (S.run.length) out.push(runTile());
    const holding = !w || moving ? [] : S.used.filter(waiting), change = !w || moving ? [] : S.used.filter((b) => b.held >= CHANGE_SEEN && changeFor(b) === true);
    for (const b of holding) {
      out.push(el('div', { class: 'sfm-tile' },
        el('b', {}, `${show(b.held)} ETH in your box`), steps(1),
        el('button', { type: 'button', class: 'sfm-go', disabled: S.busy, onclick: () => finish([b]) }, S.busy ? 'Moving…' : 'Move into Starfish'),
        el('p', {}, 'The relay sends it, so your wallet stays out of it. If the relay is down, you can ', el('button', { type: 'button', class: 'sfm-link', disabled: S.busy, onclick: () => finish([b], { self: true }) }, 'complete it with your wallet'), ' (public on the deposit).'),
        el('details', { 'data-k': `out${b.n}`, open: open.has(`out${b.n}`) }, el('summary', {}, 'Send it to an Ethereum address instead'),
          el('label', {}, 'Address', el('input', { name: `to${b.n}`, placeholder: '0x…', autocomplete: 'off', spellcheck: 'false', value: kept[`to${b.n}`] || '' })),
          el('button', { type: 'button', disabled: S.busy, onclick: () => takeOut(b, root.querySelector(`input[name="to${b.n}"]`).value.trim()) }, 'Send it there'))));
    }
    if (w && !moving) {
      if (S.deposits.length) {
        // no amount here: the balance above says what is arriving, and what the deposits carry (their fee and their room in it) is more than that
        out.push(el('div', { class: 'sfm-tile' }, el('b', {}, 'Your ETH is on its way in'), steps(2),
          el('p', {}, 'A Starfish block takes it in, usually in about 20 minutes. If none does in 7 days, it comes back to your box.')));
      } else if (S.done && !S.busy && !holding.length && !S.run.length && (!S.notes.length || [...S.tracking.values()].some(t => !t.recent))) {
        const message = S.recs.length || S.notes.length ? 'Moved. Confirmed deposits are private in Starfish.' : 'Moved. Your ETH is private in Starfish.';
        out.push(el('div', { class: 'sfm-tile' }, el('b', {}, message),
        el('p', {}, 'It is in your balance above. The longer it stays, the harder it is to link to what went in.')));
      } else if (S.tracking.size && !holding.length && !S.done) out.push(el('p', { role: 'status' }, 'Checking whether Starfish included your deposit.'));
    }
    if (moving) out.push(S.sayEl, el('p', {}, S.spread && S.run.length > 1 ? 'Keep this page open until the last note leaves. A note that has not left yet is untouched.' : 'Keep this page open. Proving takes about a minute on a computer and longer on a phone.'));
    else out.push(...form(w));
    if (change.length) out.push(changeBox(change, open, kept));
    if (w && !holding.length && !moving) out.push(claimControl(el, say));
    root.replaceChildren(...out);
    if (focus) root.querySelector(`input[name="${focus.replace(/["\\]/g, "")}"]`)?.focus({ preventScroll: true });
  }
  root.addEventListener('dragover', (e) => { e.preventDefault(); root.classList.add('sft-drop'); });
  root.addEventListener('dragleave', () => root.classList.remove('sft-drop'));
  root.addEventListener('drop', (e) => { e.preventDefault(); root.classList.remove('sft-drop'); upload(e.dataTransfer?.files?.[0]); });
  m = { env, paint, look, warm, state: S };
  mounted.set(root, m);
  paint();
  warm();
  look(true);
  setInterval(() => look(), 10_000);
  return m;
}
