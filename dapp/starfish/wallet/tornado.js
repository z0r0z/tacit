// ETH from a Tornado Cash note into Starfish beta, drawn by the /starfish/ card. The note's withdrawal is proved on this device, its gas is paid
// from the note (fixed-pool-paymaster.js) and it pays a deposit box of the Starfish keys; the box is completed into a Starfish deposit by the relay
// (server/starfish-move.mjs), which is paid from the box. No Ethereum account signs or sends anything. The note is held in memory only.
//
// Box n of this flow is the wallet's ETH box at index TORNADO_BASE + n, and a new note takes the first n never used, so the keys alone find every
// box again. A box is its own deposit's refund address.
import { keccak_256, bytesToHex, hexToBytes } from '/vendor/tacit-deps.min.js';
import { walletRpcFetch, bundlerFetch, poolHistory } from '/private-route.js?cb=f1dd6e36';
import { jsonRpc } from '/json-rpc.js?cb=03f17406';
import { V2_CONTRACTS, feeShown, formatValue, readV2Fee } from '/starfish/wallet/starfish-v2.js?cb=8dbd9ecd';
import { relayQuote, relaySubmit, injectCss } from '/starfish/wallet/move.js?cb=9bac7981';
import { parseNoteString, FIXED_POOLS, commitmentBytes32 } from '/fixed-pool-notes.js';
import { makeFlow, newSession, describeNote } from '/fixed-pool-flow.js';
import { workerProver } from '/fixed-pool-prover.js';
import { MAX_FEE_PERCENT } from '/fixed-pool-paymaster.js';
import { earnControl, claimControl, linkBox } from '/starfish/wallet/points-link.js?cb=65fe3a01';
import { completeEthBox } from '/starfish/wallet/box-complete.js?cb=43ac1de4';

export const TORNADO_BASE = 0x54430000;
export const ETH = 1, UNIT = 10n ** 10n;
export const DUST = 2n * 10n ** 15n;
const BETA = '0x000000000000001a8f86d612db457d7c0252a282';
const SEL = { pending: '1808eeb8', reclaim: '1daa57fb', cap: '6cc6a48c', inChain: '72245946', waiting: '8e9f8087' };
const DEPOSITED = '0x6d416aa11f7b944874fb73a05959b85779562f9bec1bcfe93dfa8ad5ad743c37';
const BORN = 26645808n;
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
export async function scanBoxes(w) {
  const used = [];
  let next = null;
  for (let n = 0, misses = 0; misses < 3 && n < 512;) {
    const ns = [n, n + 1, n + 2];
    const states = await Promise.all(ns.map(async (k) => ({ n: k, ...await boxState(await w.boxAt(TORNADO_BASE + k, ETH)) })));
    for (const s of states) {
      if (s.used) { used.push(s); misses = 0; } else { if (next == null) next = s; misses++; }
    }
    n += 3;
  }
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
async function pendingDeposits(boxes) {
  const mine = new Set(boxes.filter((b) => b.created).map((b) => b.address));
  if (!mine.size) return [];
  const head = BigInt(await node()('eth_blockNumber', [])), asks = [];
  for (let a = BORN; a <= head; a += 9500n) asks.push(node()('eth_getLogs', [{ address: V2_CONTRACTS.chain, topics: [DEPOSITED, '0x' + word(ETH), '0x' + word(V2_CONTRACTS.boxes)], fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : 'latest' }]));
  const out = [];
  for (const l of (await Promise.all(asks)).flat()) {
    const d = String(l.data).replace(/^0x/, '');
    if (d.length < 256) continue;
    const at = (i) => d.slice(i * 64, i * 64 + 64);
    if (!mine.has(lc('0x' + at(3).slice(24)))) continue;
    const key = bytesToHex(keccak_256(hexToBytes(word(ETH) + at(0) + at(2) + at(1) + at(3))));
    const p = String(await read(V2_CONTRACTS.chain, `0x${SEL.pending}${key}`)).replace(/^0x/, '');
    if (p.length < 64 || BigInt('0x' + p.slice(0, 64)) === 0n) continue;
    out.push({ units: BigInt('0x' + at(1)) });
  }
  return out;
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
export async function unspentOf(texts) {
  const flow = makeFlow({ provider: { request: (a) => node()(a.method, a.params || []) }, account: null, chainId: 1 });
  const out = [];
  for (const t of texts) {
    let note; try { noteWei(t); note = parseNoteString(t); } catch { continue; }
    const pool = FIXED_POOLS[1].find((p) => p.denomination === noteWei(t));
    if (!(await flow.spent(pool, note.nullifierHash))) out.push(t);
  }
  return out;
}

/// Withdraws the note into `box`, gas paid from the note. Resolves once the withdrawal is sent.
export async function withdrawToBox(noteText, box, say) {
  const provider = { request: ({ method, params = [] }) => node()(method, params) };
  const flow = makeFlow({ provider, account: null, chainId: 1, poll: 3000, history: poolHistory(1), fetchImpl: bundlerFetch() });
  const prover = workerProver('/fixed-pool-worker.js');
  const words = { read: 'Reading the Tornado pool…', tree: 'Building the pool’s tree on this device…', prove: 'Proving your withdrawal on this device…' };
  try {
    return await flow.withdrawSponsored({
      noteText: noteText.trim(), recipient: box, prover,
      confirm: ({ fee, denomination }) => fee * 100n <= denomination * MAX_FEE_PERCENT,
      onStep: (s) => { if (words[s.step]) say(words[s.step]); else if (s.step === 'quote') say(`Withdrawing to your box. Gas is at most ${show(s.fee)} ETH…`); },
    });
  } finally { prover.close(); }
}

/// Completes box `b` into Starfish with what it holds, less the relay's tip.
/// The relay sends it, with the box as the refund address, so no Ethereum account shows. `self` completes it from the connected wallet instead (asked first: that wallet is then public on the deposit);
/// `auto` is the page's own retry, which never asks and so never takes that road.
export async function completeFromBox(w, b, { say = () => {}, confirm = () => false, pollMs = 4000, self = false, auto = false, beforeWallet, walletSpend } = {}) {
  const [s, room] = await Promise.all([boxState(b.address), ethRoom()]);
  return completeEthBox({
    w, index: TORNADO_BASE + b.n, address: b.address, held: s.held, room, self, auto, beforeWallet, walletSpend, confirm, say, read,
    quote: () => relayQuote('/starfish-move/quote-eth'),
    submit: (data, o) => relaySubmit(data, { pollMs, ...o }),
    onStage: (stage, info = {}) => { if (stage === 'warning') say(info.message); },
  });
}

const recKey = (short) => `tacit-starfish-tornado-v1:${short}`;
const readRec = (short) => { try { const r = JSON.parse(localStorage.getItem(recKey(short)) || 'null'); return r && Number.isSafeInteger(r.n) && r.n >= 0 ? r : null; } catch { return null; } };
const writeRec = (short, rec) => { try { if (rec) localStorage.setItem(recKey(short), JSON.stringify(rec)); else localStorage.removeItem(recKey(short)); } catch { /* the keys still find the box */ } };

const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else e.setAttribute(k, v === true ? '' : v); }
  e.append(...kids.filter((x) => x != null && x !== false));
  return e;
};
const mounted = new WeakMap();

/// Draws the move into `root`. env: { wallet(), connect(), address() }. Called again it repaints; while `root.hidden` it reads nothing.
export function mountTornado(root, env) {
  let m = mounted.get(root);
  if (m) { m.env = env; if (!root.hidden && !m.state.busy) m.look(); return m; }
  injectCss();
  const S = { short: null, rec: null, used: [], next: null, deposits: [], fee: null, quote: null, note: '', busy: false, looking: false, msg: '', scanned: false, autoAt: 0, done: false, painted: null, found: [], inbox: null, earn: false };
  root.classList.add('sfm');
  const say = (t) => { S.msg = t || ''; const p = root.querySelector('.sfm-say'); if (p) p.textContent = S.msg; };
  const act = async (f) => {
    if (S.busy) return;
    S.busy = true; say(''); paint();
    try { await f(m.env.wallet()); } catch (e) { say(m.env.reloadAdvice?.(e) || e?.message || String(e)); }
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
        const r = await scanBoxes(w);
        Object.assign(S, { used: r.used, next: r.next, scanned: true });
      } else {
        const known = [...S.used];
        if (S.rec && !known.some((b) => b.n === S.rec.n)) known.push({ n: S.rec.n, address: lc(await w.boxAt(TORNADO_BASE + S.rec.n, ETH)) });
        const fresh = await Promise.all(known.filter((b) => b.held !== 0n || b.n === S.rec?.n).map(async (b) => ({ n: b.n, ...await boxState(b.address) })));
        S.used = known.map((b) => fresh.find((x) => x.n === b.n) || b).filter((b) => b.used);
      }
      S.deposits = await pendingDeposits(S.used);
      const [fee, quote] = await Promise.all([readV2Fee().catch(() => null), relayQuote('/starfish-move/quote-eth').catch(() => null)]);
      S.fee = fee; S.quote = quote;
      const mine = S.rec && S.used.find((b) => b.n === S.rec.n);
      if (mine && !(mine.held >= DUST) && mine.created) { writeRec(short, null); S.rec = null; S.done = true; }
      if (S.msg.startsWith('Having trouble')) S.msg = '';
      paint();
      if (mine?.held >= DUST && !S.busy && Date.now() - S.autoAt > 90e3) { S.autoAt = Date.now(); finish(mine, { auto: true }); }
    } catch {
      if (!S.msg) S.msg = 'Having trouble reading your move right now. This keeps retrying.';
      paint();
    } finally { S.looking = false; }
  }
  function finish(b, { self = false, auto = false } = {}) {
    const run = () => act(async (w) => {
      if (self) m.env.beforeWallet?.();
      await completeFromBox(w, b, { say, beforeWallet: m.env.beforeWallet, walletSpend: m.env.walletSpend?.(), confirm: (t) => globalThis.confirm(t), self, auto });
      writeRec(S.short, null);
      Object.assign(S, { rec: null, done: true, scanned: false });
      say('');
    });
    if (globalThis.navigator?.locks) navigator.locks.request(`tacit-starfish-tornado:${S.short}`, { ifAvailable: true }, (lock) => (lock ? run() : null));
    else run();
  }
  const costs = () => {
    if (!S.note) return 'No ETH needed. Gas comes out of the note.';
    let den;
    try { den = noteWei(S.note); } catch (e) { return e.message; }
    const fee = BigInt(feeShown(S.fee?.assets?.find((x) => Number(x.asset) === ETH), 'deposit') ?? 0) * UNIT;
    if (!S.quote || !fee) return `${show(den)} ETH note. Gas comes out of the note.`;
    const take = S.quote.tip + fee;
    return `${show(den)} ETH note. You get about ${show(den - take)} ETH private, less withdrawal gas (at most ${MAX_FEE_PERCENT}%). Relay ${show(S.quote.tip)}, Starfish ${show(fee)}.`;
  };
  const start = () => act(async (w) => {
    const text = S.note;
    const den = noteWei(text);
    const [, r, room] = await Promise.all([relayQuote('/starfish-move/quote-eth'), scanBoxes(w), ethRoom()]);
    // checked before the note is spent
    if (den > room) throw said(`Starfish has room for ${show(room)} ETH right now, and this note is ${show(den)}. Your note is untouched.`);
    const box = r.next.address, rec = { n: r.next.n, at: Date.now() };
    // linked before the box is funded, and before the note is spent: a refusal here costs nothing
    if (S.earn) await linkBox({ provider: m.env.provider?.(), address: m.env.address(), box, wallet: w, index: TORNADO_BASE + rec.n, asset: ETH });
    writeRec(S.short, rec);
    Object.assign(S, { rec, used: r.used, next: r.next, scanned: true, done: false, inbox: null });
    try { await withdrawToBox(text, box, say); } catch (e) {
      // a send whose answer was lost may still land: the record goes only if the box is known to be empty
      if ((await boxState(box).catch(() => null))?.used === false) { writeRec(S.short, null); S.rec = null; }
      throw e;
    }
    S.found = S.found.filter((t) => t !== text);
    S.note = '';
    S.autoAt = 0;
    say('Withdrawn to your box.');
  });
  const find = () => act(async () => {
    const list = await findNotes(m.env.provider?.(), m.env.address(), say);
    S.found = [...new Set([...S.found, ...list])];
    say(list.length ? '' : 'No unspent notes made with this wallet. You can paste a note, upload your backup, or withdraw to your box below.');
  });
  const upload = (file) => act(async () => {
    if (!file) return;
    if (file.size > 5e6) throw said('That file is too large to be a note backup.');
    const texts = notesIn(await file.text());
    if (!texts.length) throw said('No Tornado Cash ETH notes were found in that file.');
    say('Checking which are unspent…');
    const list = await unspentOf(texts);
    S.found = [...new Set([...S.found, ...list])];
    say(list.length ? '' : 'The notes in that file are already spent.');
  });
  // an address to withdraw to from Tornado's own page: the box is watched like any other and completed when the ETH lands
  const inbox = () => act(async (w) => {
    const r = await scanBoxes(w);
    const rec = { n: r.next.n, at: Date.now() };
    writeRec(S.short, rec);
    Object.assign(S, { rec, used: r.used, next: r.next, scanned: true, done: false, inbox: r.next.address, inboxIndex: TORNADO_BASE + rec.n });
  });
  function takeOut(b, to) {
    act(async (w) => {
      if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw said('Enter the Ethereum address to send it to.');
      if (!m.env.address()) throw said('Connect an Ethereum wallet to send this.');
      if (!globalThis.confirm(`Send ${show(b.held)} ETH from your box to\n${to}\n\nThis is a public transfer, and your connected wallet pays the gas.`)) throw said('');
      await w.reclaimBox(TORNADO_BASE + b.n, ETH, to, { read });
      say('Sent.');
      S.scanned = false;
    });
  }
  function steps(at) {
    const names = ['Your note is withdrawn to a box only you control', 'It moves into Starfish by itself', 'It shows in your private balance'];
    return el('ol', {}, ...names.map((t, i) => el('li', { 'data-done': i < at, 'data-now': i === at }, el('i', { 'aria-hidden': 'true' }, i < at ? '✓' : String(i + 1)), el('span', {}, t))));
  }
  function paint() {
    const w = m.env.wallet();
    const sayEl = el('p', { class: 'sfm-say', role: 'status' }, S.msg);   // sits above the Move button while one runs, so a phone shows the step it is on
    const key = JSON.stringify([!!w, m.env.address(), S.short, S.rec, S.scanned, S.busy, S.done, String(S.quote?.tip), S.used.map((b) => [b.n, String(b.held)]), S.deposits.length, S.found.length, S.inbox, !!S.note && S.found.includes(S.note)]);
    if (key === S.painted && root.childElementCount) { say(S.msg); return; }
    S.painted = key;
    const kept = {}; for (const i of root.querySelectorAll('input[name]')) kept[i.name] = i.value;
    const open = new Set([...root.querySelectorAll('details[open]')].map((d) => d.dataset.k));
    const out = [], holding0 = (S.used || []).some((b) => b.held >= DUST);
    if (!w) {
      out.push(el('p', {}, 'Move a Tornado Cash note into Starfish: private ETH that earns. No ETH needed for gas.'),
        el('button', { type: 'button', class: 'sfm-go', onclick: () => m.env.connect() }, m.env.address() ? 'Sign to open' : 'Connect wallet'));
    } else if (!S.scanned && !S.used.length && !S.rec) {
      out.push(el('p', {}, 'Opening…'));
    } else {
      const holding = S.used.filter((b) => b.held >= DUST);
      for (const b of holding) {
        out.push(el('div', { class: 'sfm-tile' },
          el('b', {}, `${show(b.held)} ETH in your box`), steps(1),
          el('button', { type: 'button', class: 'sfm-go', disabled: S.busy, onclick: () => finish(b) }, S.busy ? 'Moving…' : 'Move into Starfish'),
          el('p', {}, 'The relay sends it, so your wallet stays out of it. If the relay is down, you can ', el('button', { type: 'button', disabled: S.busy, onclick: () => finish(b, { self: true }) }, 'complete it with your wallet'), ' (public on the deposit).'),
          el('details', { 'data-k': `out${b.n}`, open: open.has(`out${b.n}`) }, el('summary', {}, 'Send it to an Ethereum address instead'),
            el('label', {}, 'Address', el('input', { name: `to${b.n}`, placeholder: '0x…', autocomplete: 'off', spellcheck: 'false', value: kept[`to${b.n}`] || '' })),
            el('button', { type: 'button', disabled: S.busy, onclick: () => takeOut(b, root.querySelector(`input[name="to${b.n}"]`).value.trim()) }, 'Send it there'))));
      }
      for (const d of S.deposits) {
        out.push(el('div', { class: 'sfm-tile' }, el('b', {}, `${formatValue(d.units, 4)} ETH`), steps(2),
          el('p', {}, 'A Starfish block takes it in, usually in about 20 minutes. If none does in 7 days, it comes back to your box.')));
      }
      if (S.done && !S.deposits.length && !holding.length) out.push(el('div', { class: 'sfm-tile' }, el('b', {}, 'Moved'), steps(3)));
      if (!holding.length) {
        if (S.found.length) out.push(el('div', { class: 'sfm-tile' }, el('b', {}, 'Your unspent notes'),
          ...S.found.map((t) => el('button', { type: 'button', disabled: S.busy, onclick: () => { S.note = t; S.painted = null; paint(); } }, `${show(noteWei(t))} ETH note · …${t.slice(-6)}${t === S.note ? ' ✓' : ''}`))));
        out.push(el('div', { class: 'sfm-tile' },
          el('label', {}, 'Your Tornado Cash note', el('input', { name: 'note', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'tornado-eth-…', disabled: S.busy, value: S.note, 'data-lpignore': 'true', 'data-1p-ignore': true, oninput: (e) => { S.note = e.target.value.trim(); root.querySelector('.sfm-costs').textContent = costs(); } })),
          el('p', { class: 'sfm-costs' }, costs()),
          earnControl(m.env, el, { checked: S.earn, onChange: (v) => { S.earn = v; }, say }),
          el('p', {}, 'Your note stays on this device. Keep this page open until it says withdrawn.')),
        sayEl,
        el('button', { type: 'button', class: 'sfm-go', disabled: S.busy, onclick: start }, S.busy ? 'Working…' : 'Move to Starfish'));
        const file = el('input', { type: 'file', accept: '.txt,.json,.csv,text/*,application/json', hidden: true, onchange: (e) => { upload(e.target.files[0]); e.target.value = ''; } });
        out.push(el('button', { type: 'button', disabled: S.busy, onclick: find }, 'Find my notes with my wallet'),
          el('button', { type: 'button', disabled: S.busy, onclick: () => file.click() }, 'Upload a note backup'), file,
          S.inbox
            ? el('div', { class: 'sfm-tile' }, el('b', {}, 'Withdraw to this address on Tornado Cash'), el('code', {}, S.inbox),
              el('button', { type: 'button', onclick: (e) => { const b = e.currentTarget; navigator.clipboard?.writeText(S.inbox).then(() => { b.textContent = 'Copied'; }); } }, 'Copy address'),
              earnControl(m.env, el, { box: S.inbox, index: S.inboxIndex, asset: ETH, say }),
              el('p', {}, 'Ethereum only, ETH only. Only your Starfish keys control it. We watch for it and move it in by itself; you can close this page and come back.'))
            : el('button', { type: 'button', disabled: S.busy, onclick: inbox }, 'Withdraw from Tornado’s site instead'));
      }
    }
    if (w && !holding0) out.push(claimControl(el, say));
    if (!out.includes(sayEl)) out.push(sayEl);
    root.replaceChildren(...out);
  }
  m = { env, paint, look, state: S };
  mounted.set(root, m);
  paint();
  look();
  setInterval(look, 10_000);
  return m;
}
