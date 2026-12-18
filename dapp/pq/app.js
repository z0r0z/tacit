// The /pq/ page: back an Ethereum account up to a post-quantum key in the PQ Recovery Registry (ERC-8543), change that key, and look
// entries up. The phrase is made in this tab from the browser's random source, or is the person's Tacit PQ ID phrase (the passkey gives
// its root, and the person types three of its words back from their copy). It is never stored, copied or sent: only the registration's
// hashes leave the page. The one thing kept is a sent registration's transaction and commitment (both public), so that a reload while it
// is on its way shows it instead of offering a second one. Reads go to Ethereum's nodes one after another; the wallet signs and sends.
import { ml_dsa44, keccak_256, sha256 } from '/vendor/tacit-mldsa.min.js';
import { WORDS } from '/vendor/bip39-english.js';
import { makePqCore, REGISTRY, DEADLINE_SECONDS, ROTATION_DELAY } from '/pq/core.js?cb=a0fb3f9b';
import { bodyType } from '../rpc-body.js';
import { guardProvider, declinedWords } from '../wallet-prompts.js';
import { announceWalletConnect, wcSheets, overlayHost, WC_PROJECT_ID } from '/walletconnect.js?cb=ee561a77';
import { ETH_NODES } from '/eth-nodes.js';
import { ensureWeiNames, weiName } from '/wei-names.js?cb=5c01b5fc';
import { addrView, addrFlat } from '/address-view.js?cb=58dd4914';

const WORDS_SHA256 = '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda';
const C = makePqCore({ ml_dsa44, keccak_256, sha256, words: WORDS });
const ERC = 'https://github.com/ethereum/ERCs/pull/2313';
const THREAD = 'https://ethereum-magicians.org/t/30626';
const OFFLINE = 'https://github.com/z0r0z/tacit/blob/main/tools/pq-offline.mjs';
const SCHEMES = { 0xd1: 'ML-DSA-44', 0xfa: 'Falcon-512', 0xfb: 'Falcon-512 (Keccak)' };

const $ = (s, el = document) => el.querySelector(s);
const lc = (a) => String(a || '').toLowerCase();
// an address or hash, short, with every character still in the page (find, copy); flat inside a link or button
const addrNode = (a, k = 6, flat = false) => { const t = document.createElement('template'); t.innerHTML = (flat ? addrFlat : addrView)(a, 4, 2 + k); return t.content; };
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return e;
}
const mount = (el, ...kids) => { el.replaceChildren(...kids.flat().filter((x) => x != null && x !== false)); };
const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
const scan = (path, text) => link(`https://etherscan.io/${path}`, text);
const say = (el, text, cls = '') => { el.className = `status ${cls}`.trim(); mount(el, text); };
const day = (t) => new Date(t * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const kv = (k, v) => h('div', { class: 'kv' }, k, h('b', {}, v));
const scheme = (a) => SCHEMES[a] || `type 0x${a.toString(16).padStart(2, '0')}`;
const randIndex = (n) => { const u = new Uint32Array(1); crypto.getRandomValues(u); return u[0] % n; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const phraseBox = (id, label) => h('textarea', { id, class: 'field', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', autocomplete: 'off', translate: 'no', placeholder: '24 words', 'aria-label': label });

// ── chain reads ──
async function rpc(method, params) {
  let last;
  for (const url of ETH_NODES) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': bodyType(url) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000) });
      const j = await r.json();
      if (j.error) { if (j.error.code === 3 || /revert/i.test(j.error.message || '')) throw Object.assign(new Error(j.error.message), { revert: true, data: j.error.data }); last = new Error(j.error.message); continue; }
      return j.result;
    } catch (e) { if (e.revert) throw e; last = e; }
  }
  throw last || new Error('No Ethereum node answered. Try again in a moment.');
}
const readEntry = async (a) => C.decodeEntry(await rpc('eth_call', [{ to: REGISTRY, data: C.encEntryOf(a) }, 'latest']));
const readKind = async (a) => C.codeKind(await rpc('eth_getCode', [a, 'latest']));
const readSealedAt = async (seal) => Number(BigInt(await rpc('eth_call', [{ to: REGISTRY, data: C.encSealedAt(seal) }, 'latest'])));
// The chain's own time, which the registry's week is counted in.
const chainNow = async () => Number(BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp));
// The registry's errors, in words.
const ERRORS = Object.fromEntries([
  ['SealTooYoung', 'The seal is not a week old yet.'],
  ['SealPredatesUpdate', 'This seal is older than the backup’s last change.'],
  ['WrongSecret', 'These words no longer open this backup.'],
  ['AlreadySealed', 'This change is already sealed.'],
  ['AlreadyRegistered', 'This account already has this backup.'],
].map(([n, w]) => [C.hex(keccak_256(new TextEncoder().encode(`${n}()`)).slice(0, 4)), w]));
const why = (e) => (e?.revert && ERRORS[String(e.data || '').slice(0, 10)]) || walletWords(e);

// ── wallet ──
// The browser's own wallet (an extension, or a wallet app's built-in browser) or, where there is none or the person asks for it, a wallet
// app paired through WalletConnect: a QR code on a computer, the app's own button on a phone. Its code loads only when it is used.
const WC = announceWalletConnect({
  projectId: WC_PROJECT_ID, chains: [1], rpcMap: { 1: ETH_NODES[0] },
  metadata: { name: 'tacit pq', description: 'A post-quantum backup for your Ethereum account (ERC-8543).', url: location.origin, icons: [`${location.origin}/tac-logo.png`] },
  ...wcSheets(overlayHost()),
});
const injected = () => window.ethereum || null;
let chosen = null;
// (WalletConnect's requests go to a phone, so the guard that paces an extension's prompts is not put on them)
const provider = () => (chosen === WC.provider ? WC.provider : guardProvider(chosen || injected()));
const walletWords = (e) => (e?.code === 4001 || /user (rejected|denied)/i.test(e?.message || '') ? declinedWords(e) : String(e?.message || e).slice(0, 240));
async function ensureChain() {
  if (parseInt(await provider().request({ method: 'eth_chainId' }), 16) === 1) return;
  await provider().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
  if (parseInt(await provider().request({ method: 'eth_chainId' }), 16) !== 1) throw new Error('Switch your wallet to Ethereum, then try again.');
}
const send = (data) => provider().request({ method: 'eth_sendTransaction', params: [{ from: S.account, to: REGISTRY, data, chainId: '0x1' }] });
const failed = async (hash) => { const rc = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null); return !!rc && rc.status !== '0x1'; };

// A sent registration: its transaction and commitment, both public. Kept a day at most, and dropped once the entry is on chain.
const SENT = (a) => `tacit-pq-sent-v1:${lc(a)}`;
function sentGet(a) {
  try {
    const j = JSON.parse(localStorage.getItem(SENT(a)) || 'null');
    return j && /^0x[0-9a-f]{64}$/i.test(j.tx) && /^0x[0-9a-f]{64}$/i.test(j.commitment) && Date.now() - j.at < 864e5 ? j : null;
  } catch { return null; }
}
function sentSet(a, v) { try { if (v) localStorage.setItem(SENT(a), JSON.stringify(v)); else localStorage.removeItem(SENT(a)); } catch { } }

// ── state ──
// phase: idle (no phrase) → phrase (shown) → confirm (three words asked back) → sending → done
// changing the key: rot-old (the backup's words) → rot-new → rot-show → rot-confirm, or rot-type → rot-plan (seal, a week, finish) → rot-done
const S = { account: null, kind: null, sent: null, entry: null, phase: 'idle', source: 'new', E: null, words: null, ask: null, tx: null, busy: false, rot: null };
const OUT = { make: h('div', { class: 'status', role: 'status' }), look: h('div', { class: 'status', role: 'status' }) };
function clearPhrase() { if (S.E) S.E.fill(0); S.E = null; S.words = null; S.ask = null; }
function forget() { clearPhrase(); if (S.rot?.old) S.rot.old.fill(0); S.rot = null; }
const rotating = () => S.phase.startsWith('rot-');

// how: 'wc' pairs a wallet app; otherwise the browser's wallet, or WalletConnect where the browser has none.
async function connect(how) {
  const p = how === 'wc' || !injected() ? WC.provider : injected();
  listen(p);
  chosen = p;
  const accts = await provider().request({ method: 'eth_requestAccounts' });
  if (!accts?.[0]) throw new Error('The wallet shared no account.');
  await ensureChain();
  await useAccount(accts[0]);
}
const heard = new WeakSet();
function listen(p) {
  if (!p?.on || heard.has(p)) return;
  heard.add(p);
  p.on('accountsChanged', (a) => {
    if (chosen && chosen !== p) return;
    chosen = a?.[0] ? p : null;
    useAccount(a?.[0] || null).catch(() => {});
  });
}
// (closing the pairing sheet is not an error)
const go = (how) => connect(how).catch((e) => { const w = /cancelled/i.test(e?.message || '') ? '' : walletWords(e); say(OUT.make, w, w ? 'err' : ''); });
async function useAccount(a) {
  if (lc(a) !== lc(S.account)) { forget(); S.phase = 'idle'; S.tx = null; say(OUT.make, ''); }
  S.account = a ? C.checksum(a) : null;
  S.entry = null; S.kind = null; S.sent = null;
  paint();
  if (!S.account) return;
  ensureWeiNames([S.account]); // so Q-Day can offer the connected account's .wei name as a default, once it resolves
  const at = S.account;
  const [entry, kind, count] = await Promise.all([readEntry(at), readKind(at), rpc('eth_getTransactionCount', [at, 'latest'])]);
  if (at !== S.account) return;
  S.entry = entry; S.kind = kind; S.sent = parseInt(count, 16) > 0;
  const memo = entry.registered ? null : sentGet(at);
  if (entry.registered) { sentSet(at, null); if (S.phase !== 'done' && !rotating()) { forget(); S.phase = 'idle'; } }
  else if (memo && S.phase !== 'sending') { forget(); follow(at, memo.commitment, memo.tx); }
  paint();
  if (!$('#look-in').value) { $('#look-in').value = at; look(); }
}

function newPhrase() {
  forget();
  S.E = C.freshEntropy();
  S.words = C.entropyToPhrase(S.E);
  S.source = 'new';
  S.phase = 'phrase';
  say(OUT.make, '');
  paint();
}
const hasPasskeys = () => !!window.isSecureContext && !!window.PublicKeyCredential;
// The PQ ID's root, which its 24 words write down. → 32 bytes, or null after saying why not
async function pqIdRoot() {
  try {
    say(OUT.make, 'Choose your PQ ID passkey…');
    const m = await import('/prf-wallet.js');
    const r = await m.prfChainRoot({});
    say(OUT.make, '');
    return new Uint8Array(r.root);
  } catch (e) {
    say(OUT.make, e?.name === 'NotAllowedError' ? 'No passkey was chosen.' : walletWords(e), 'err');
    return null;
  }
}
// The backup made from the PQ ID's root opens with the same phrase. The words typed back show both that the passkey picked is the
// PQ ID's and that the person holds its phrase.
async function usePqId() {
  if (S.busy) return;
  S.busy = true; paint();
  try {
    const root = await pqIdRoot();
    if (!root) return;
    forget();
    S.E = root;
    S.words = C.entropyToPhrase(S.E);
    S.source = 'pqid';
    askBack('confirm');
  } finally {
    S.busy = false; paint();
  }
}
function askBack(phase) {
  const pick = new Set();
  while (pick.size < 3) pick.add(randIndex(24));
  S.ask = [...pick].sort((a, b) => a - b);
  S.phase = phase;
  paint();
  $('#ask-0')?.focus();
}
const confirmed = () => S.ask && S.ask.every((i, k) => C.fullWord($(`#ask-${k}`)?.value) === S.words[i]);

async function register() {
  if (S.busy || !confirmed()) return;
  S.busy = true; paint();
  try {
    await ensureChain();
    const account = S.account;
    const [entry, kind, latest, pending] = await Promise.all([readEntry(account), readKind(account),
      rpc('eth_getTransactionCount', [account, 'latest']), rpc('eth_getTransactionCount', [account, 'pending'])]);
    if (entry.registered) { S.entry = entry; forget(); S.phase = 'idle'; throw new Error('This account already has a backup.'); }
    // A registration still on its way would land first, and its words, not these, would be the backup.
    if (parseInt(pending, 16) > parseInt(latest, 16)) throw new Error('This account has a transaction waiting. Register once it lands.');
    const d = C.derive({ entropy: S.E, account });
    let data = C.encRegister(d);
    if (kind === '7702') {
      // An account with an EIP-7702 delegation signs the registration with its own key, so the entry records that the key made it.
      say(OUT.make, 'Sign the registration in your wallet…');
      // (from the chain's clock, which the registry checks it against, not this device's)
      const deadline = (await chainNow()) + DEADLINE_SECONDS;
      const td = C.typedData({ account, alg: d.alg, commitment: d.commitment, rotationHash: d.rotationHash, deadline });
      const signature = await provider().request({ method: 'eth_signTypedData_v4', params: [account, JSON.stringify(td)] });
      data = C.encRegisterFor({ account, alg: d.alg, commitment: d.commitment, rotationHash: d.rotationHash, deadline, signature });
    }
    await rpc('eth_call', [{ from: account, to: REGISTRY, data }, 'latest']);
    say(OUT.make, 'Confirm the transaction in your wallet…');
    const hash = await send(data);
    sentSet(account, { tx: hash, commitment: d.commitment, at: Date.now() });
    await follow(account, d.commitment, hash);
  } catch (e) {
    say(OUT.make, why(e), 'err');
  } finally {
    S.busy = false; paint();
  }
}
// Waits for the entry, not the receipt: a speed-up in the wallet replaces the hash but lands the same call.
async function follow(account, commitment, hash) {
  S.phase = 'sending'; S.tx = hash; paint();
  say(OUT.make, h('span', {}, 'Registering… ', scan(`tx/${hash}`, 'view')));
  for (const end = Date.now() + 30 * 60e3; Date.now() < end; await sleep(4000)) {
    if (account !== S.account || S.phase !== 'sending') return;
    const e = await readEntry(account).catch(() => null);
    if (e?.registered) {
      sentSet(account, null);
      S.entry = e;
      if (lc(e.commitment) !== lc(commitment)) {
        forget(); S.phase = 'idle';
        say(OUT.make, 'Another registration for this account landed first: its words are the backup, not these.', 'err');
      } else {
        S.phase = 'done'; clearPhrase(); say(OUT.make, '');
      }
      paint();
      if (lc($('#look-in').value) === lc(account)) look();
      return;
    }
    if (await failed(hash)) {
      sentSet(account, null);
      S.phase = S.words ? 'confirm' : 'idle';
      say(OUT.make, 'The transaction failed. Nothing was registered.', 'err');
      paint();
      return;
    }
  }
  say(OUT.make, h('span', {}, 'Not confirmed after 30 minutes. It can still land: ', scan(`tx/${hash}`, 'check the transaction'), '.'), 'err');
}
function startOver() { sentSet(S.account, null); forget(); S.phase = 'idle'; S.tx = null; say(OUT.make, ''); paint(); }

// ── changing the key ──
// Two transactions a week apart, which anyone may send (the connected wallet pays): `seal` fixes the change and reveals nothing; `rotate`
// reveals the current secret once the seal is a week old. The reveal is checked with eth_call first, since one that reverts still makes the
// secret public. The person comes back with both phrases to finish.
function rotStart() { forget(); S.rot = { old: null, plan: null }; S.phase = 'rot-old'; say(OUT.make, ''); paint(); $('#rot-old')?.focus(); }
function rotCancel() { forget(); S.phase = 'idle'; say(OUT.make, ''); paint(); }
function rotOld(E) {
  const m = C.matches({ entropy: E, account: S.account, entry: S.entry });
  if (!m.key || !m.rotation) {
    E.fill(0);
    say(OUT.make, m.key ? 'These words open the key but not its rotation secret, so they cannot change it.' : 'These words do not open this backup.', 'err');
    return;
  }
  S.rot.old = E; S.phase = 'rot-new'; say(OUT.make, ''); paint();
}
// → the 32 bytes behind the words typed in a box (which is cleared), or null after saying what is wrong
function typed(id) {
  const box = $(`#${id}`);
  const text = box.value;
  box.value = '';
  const E = C.phraseToEntropy(text);
  if (!E) { const bad = C.unknownWords(text); say(OUT.make, bad.length ? `Not in the word list: ${bad.slice(0, 3).join(', ')}` : 'That is not a valid 24-word phrase.', 'err'); }
  return E;
}
async function rotPasskey() {
  if (S.busy) return;
  S.busy = true; paint();
  try { const root = await pqIdRoot(); if (root && S.rot) rotOld(root); } finally { S.busy = false; paint(); }
}
function rotNewPhrase() { clearPhrase(); S.E = C.freshEntropy(); S.words = C.entropyToPhrase(S.E); S.source = 'new'; S.phase = 'rot-show'; say(OUT.make, ''); paint(); }
function rotTypedNew() { const E = typed('rot-new'); if (!E) return; clearPhrase(); S.E = E; S.words = C.entropyToPhrase(E); rotPlan(); }
async function rotPlan() {
  const e = S.entry;
  if (lc(C.derive({ entropy: S.E, account: S.account }).commitment) === lc(e.commitment)) {
    clearPhrase(); S.phase = 'rot-new'; paint();
    say(OUT.make, 'That is the phrase this backup has now. Use a different one.', 'err');
    return;
  }
  S.rot.plan = C.rotation({ entropy: S.rot.old, next: S.E, account: S.account, nonce: e.nonce });
  S.phase = 'rot-plan'; say(OUT.make, ''); paint();
  await rotRead().catch((err) => say(OUT.make, why(err), 'err'));
}
async function rotRead() {
  const r = S.rot?.plan;
  if (!r) return;
  const [at, now, entry] = await Promise.all([readSealedAt(r.seal), chainNow(), readEntry(S.account)]);
  if (S.rot?.plan !== r) return;
  Object.assign(r, { sealedAt: at, now }); S.entry = entry;
  paint();
}
async function rotSeal() {
  const r = S.rot?.plan;
  if (S.busy || !r) return;
  S.busy = true; paint();
  try {
    await ensureChain();
    const data = C.encSeal(r.seal);
    await rpc('eth_call', [{ from: S.account, to: REGISTRY, data }, 'latest']);
    say(OUT.make, 'Confirm the transaction in your wallet…');
    const hash = await send(data);
    say(OUT.make, h('span', {}, 'Sealing… ', scan(`tx/${hash}`, 'view')));
    for (const end = Date.now() + 30 * 60e3; Date.now() < end; await sleep(4000)) {
      if (S.rot?.plan !== r) return;
      if (await readSealedAt(r.seal).catch(() => 0)) { say(OUT.make, ''); await rotRead(); return; }
      if (await failed(hash)) throw new Error('The transaction failed. Nothing was sealed.');
    }
    throw new Error('Not confirmed after 30 minutes. It can still land: look again later.');
  } catch (e) {
    say(OUT.make, why(e), 'err');
  } finally {
    S.busy = false; paint();
  }
}
async function rotFinish() {
  const r = S.rot?.plan;
  if (S.busy || !r) return;
  S.busy = true; paint();
  try {
    await ensureChain();
    const data = C.encRotate(r);
    // If this reverts, nothing is sent and the secret stays private.
    await rpc('eth_call', [{ from: S.account, to: REGISTRY, data }, 'latest']);
    say(OUT.make, 'Confirm the transaction in your wallet…');
    const hash = await send(data);
    S.tx = hash;
    say(OUT.make, h('span', {}, 'Changing… ', scan(`tx/${hash}`, 'view')));
    const nonce = S.entry.nonce;
    for (const end = Date.now() + 30 * 60e3; Date.now() < end; await sleep(4000)) {
      const e = await readEntry(S.account).catch(() => null);
      if (e && e.nonce > nonce) {
        S.entry = e;
        forget();
        S.phase = lc(e.commitment) === lc(r.commitment) ? 'rot-done' : 'idle';
        say(OUT.make, S.phase === 'rot-done' ? '' : 'The backup changed, to a key other than this one.', S.phase === 'rot-done' ? '' : 'err');
        if (lc($('#look-in').value) === lc(S.account)) look();
        return;
      }
      if (await failed(hash)) throw new Error('The transaction failed. Nothing changed.');
    }
    throw new Error('Not confirmed after 30 minutes. It can still land: check the transaction on Etherscan.');
  } catch (e) {
    say(OUT.make, why(e), 'err');
  } finally {
    S.busy = false; paint();
  }
}

// ── look up ──
let lookSeq = 0;
async function look() {
  const a = $('#look-in').value.trim();
  const box = $('#look-out');
  if (!C.isAddress(a)) { mount(box); say(OUT.look, a ? 'Enter an Ethereum address (0x…).' : '', a ? 'err' : ''); return; }
  const seq = ++lookSeq;
  say(OUT.look, 'Reading…');
  try {
    const e = await readEntry(a);
    if (seq !== lookSeq) return;
    say(OUT.look, '');
    mount(box, entryView(a, e));
  } catch (err) { if (seq === lookSeq) say(OUT.look, walletWords(err), 'err'); }
}
function entryView(a, e) {
  if (!e.registered) return h('div', { class: 'rows' }, kv('Backup', 'none'));
  return h('div', { class: 'rows' },
    kv('Backup', h('span', { class: 'ok' }, `since ${day(e.registeredAt)}`)),
    kv('Scheme', scheme(e.alg)),
    kv('Made by', e.keyAuthorized ? 'the account’s key' : 'contract code'),
    kv('Disputed', e.contestedAt ? h('span', { class: 'err' }, day(e.contestedAt)) : 'no'),
    kv('Key changes', e.permanent ? 'none (permanent)' : String(e.nonce)),
    kv('Commitment', h('span', { class: 'mono-wrap', title: e.commitment }, addrNode(e.commitment, 10))),
  );
}
function checkPhrase() {
  const a = $('#look-in').value.trim();
  const ta = $('#check-in');
  const out = $('#check-out');
  const text = ta.value;
  ta.value = '';
  if (!C.isAddress(a)) { say(out, 'Look up the account first.', 'err'); return; }
  const E = C.phraseToEntropy(text);
  if (!E) {
    const bad = C.unknownWords(text);
    say(out, bad.length ? `Not in the word list: ${bad.slice(0, 3).join(', ')}` : 'That is not a valid 24-word phrase.', 'err');
    return;
  }
  readEntry(a).then((e) => {
    if (!e.registered) { say(out, 'This account has no backup.', 'err'); return; }
    const m = C.matches({ entropy: E, account: a, entry: e });
    E.fill(0);
    if (m.key) say(out, m.rotation || e.permanent ? 'This phrase matches the backup.' : 'This phrase matches the key, not the rotation secret.', 'ok');
    else say(out, 'This phrase does not match the backup.', 'err');
  }).catch((err) => say(out, walletWords(err), 'err'));
}

// ── paint ──
// Q-Day, the page's game, and the formation behind the page: loaded after the page is up, and quiet whenever words are on screen.
const arcade = () => import('/pq/invaders.js?cb=6af59fae');
const playQDay = () => arcade().then((m) => m.play(S.account, () => (S.account ? weiName(S.account) : ''))).catch(() => {});
// On a phone the site's help button (a round button fixed at the bottom right) steps aside, as it already does while the page scrolls down,
// whenever it would sit over a button or a field of this page: the Connect button above all, which it covers on the first screen. (Rows and
// links have a wide area to tap, so they do not make it step aside.)
const phoneWidth = matchMedia('(max-width: 560px)');
let dodging = false;
function dodge() {
  dodging = false;
  const hw = document.getElementById('hw');
  let hit = false;
  if (hw && phoneWidth.matches && document.getElementById('hw-p')?.hidden !== false) {
    const r = hw.getBoundingClientRect(), pad = 10;
    for (const el of document.querySelectorAll('main button, main input, main textarea')) {
      const b = el.getBoundingClientRect();
      if (b.width && b.bottom > r.top - pad && b.top < r.bottom + pad && b.right > r.left - pad && b.left < r.right + pad) { hit = true; break; }
    }
  }
  document.documentElement.classList.toggle('pq-dodge', hit);
}
const dodgeSoon = () => { if (!dodging) { dodging = true; requestAnimationFrame(dodge); } };
function paint() {
  dodgeSoon();
  document.documentElement.dataset.quiet = S.words || rotating() ? '1' : '';
  const chip = $('#wallet-chip');
  chip.hidden = false;
  if (S.account) $('#wallet-label').replaceChildren(addrNode(S.account, 4, true)); else $('#wallet-label').textContent = 'Connect';
  $('#wallet-dot').className = S.account ? 'dot on' : 'dot';
  mount($('#p-make'), ...makePanel());
}
// Where the person is in the three steps (0 connect, 1 write down, 2 register), and what each is before the first is taken.
const STEPS = ['Connect', 'Write down', 'Register'];
const steps = (at) => h('ol', { class: 'steps', 'aria-label': `Step ${at + 1} of 3` }, STEPS.map((t, i) => h('li', { class: i < at ? 'done' : i === at ? 'now' : null, 'aria-current': i === at ? 'step' : null }, h('span', {}, i < at ? '✓' : String(i + 1)), t)));
const flow = () => h('ol', { class: 'flow' },
  h('li', {}, h('div', {}, h('b', {}, 'Connect'), h('span', {}, 'The account to protect. Nothing is spent yet.'))),
  h('li', {}, h('div', {}, h('b', {}, 'Write down 24 words'), h('span', {}, 'Made in this tab. They never leave it.'))),
  h('li', {}, h('div', {}, h('b', {}, 'Register'), h('span', {}, 'One transaction records the key’s fingerprint. Gas only, no fee.'))));
const notWallet = () => h('p', { class: 'note' }, 'These words are a backup, not a wallet: never type them into a wallet app.');
const wordList = () => h('ol', { class: 'words', translate: 'no' }, S.words.map((w) => h('li', {}, w)));
// The three words asked back, and the button they turn on.
function askPanel(id, label, onclick) {
  const inputs = S.ask.map((i, k) => h('label', { class: 'askw' }, h('span', {}, `Word ${i + 1}`),
    h('input', { id: `ask-${k}`, class: 'field', type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', autocorrect: 'off', translate: 'no', disabled: S.busy, oninput: () => { $(`#${id}`).disabled = !confirmed() || S.busy; } })));
  queueMicrotask(() => { if ($(`#${id}`)) $(`#${id}`).disabled = !confirmed() || S.busy; });
  return [h('div', { class: 'asks' }, inputs), h('button', { id, class: 'btn', type: 'button', onclick, disabled: true, 'aria-busy': S.busy ? 'true' : null }, label)];
}
function makePanel() {
  const head = h('div', { class: 'eyebrow' }, 'Your account', S.account ? h('span', {}, scan(`address/${S.account}`, addrNode(S.account, 6, true)),
    chosen === WC.provider ? [' · ', h('button', { class: 'linkbtn inl', type: 'button', onclick: () => WC.disconnect() }, 'disconnect')] : null) : null);
  if (!S.account) {
    return [flow(),
      h('button', { class: 'btn', type: 'button', onclick: () => go() }, 'Connect wallet'),
      injected() ? h('button', { class: 'linkbtn', type: 'button', onclick: () => go('wc') }, 'Use a wallet app on your phone') : null,
      OUT.make];
  }
  if (!S.entry) return [head, h('p', { class: 'note' }, 'Reading…'), OUT.make];
  if (rotating()) return [head, h('p', { class: 'room' }, 'Change ', h('em', {}, 'key')), ...rotPanel(), OUT.make];
  if (S.phase === 'done' || S.entry.registered) {
    const e = S.entry;
    return [head,
      h('div', { class: 'seal', 'aria-hidden': 'true' }, '✓'),
      h('p', { class: 'room' }, e.registered ? 'Backed ' : '', h('em', {}, 'up')),
      h('div', { class: 'rows' },
        kv('Since', day(e.registeredAt)), kv('Scheme', scheme(e.alg)),
        kv('Made by', e.keyAuthorized ? 'your key' : 'contract code'),
        e.nonce ? kv('Key changes', String(e.nonce)) : null,
        e.contestedAt ? kv('Disputed', h('span', { class: 'err' }, day(e.contestedAt))) : null,
        S.tx ? kv('Transaction', scan(`tx/${S.tx}`, addrNode(S.tx, 8, true))) : null),
      S.phase === 'done' ? h('div', { class: 'callout good' }, h('b', {}, 'Keep your 24 words safe. '), S.source === 'pqid' ? 'Your PQ ID phrase opens this backup too.' : 'They are the only way to use or change this backup.') : null,
      S.phase === 'done' ? h('button', { class: 'btn ghost', type: 'button', onclick: playQDay }, 'Play Q-Day') : null,
      e.permanent ? null : h('button', { class: 'linkbtn', type: 'button', onclick: rotStart }, 'Change the backup key'),
      OUT.make];
  }
  if (S.phase === 'idle') {
    return [head,
      steps(1),
      h('p', { class: 'room' }, 'Not backed ', h('em', {}, 'up')),
      S.kind === 'eoa' && S.sent === false ? h('p', { class: 'note' }, 'This account has never sent a transaction, so its public key is not on chain yet, and anyone who can break secp256k1 needs it to attack the account. Registering publishes it.') : null,
      h('button', { class: 'btn', type: 'button', onclick: newPhrase, disabled: S.busy }, 'Create backup phrase'),
      hasPasskeys() ? h('button', { class: 'btn ghost', type: 'button', onclick: usePqId, disabled: S.busy, 'aria-busy': S.busy ? 'true' : null }, 'Use my PQ ID') : null,
      hasPasskeys() ? h('p', { class: 'note' }, 'A new phrase lives only on your paper. A PQ ID phrase can also be made again with its passkey, so use a new phrase for large balances.') : null,
      OUT.make];
  }
  if (S.phase === 'phrase') {
    return [head, steps(1),
      h('p', { class: 'lbl' }, S.source === 'pqid' ? 'Your PQ ID phrase. Write these 24 words down, in order.' : 'Write these 24 words down, in order. Anyone with them controls this backup.'),
      wordList(), notWallet(),
      h('button', { class: 'btn', type: 'button', onclick: () => askBack('confirm') }, 'I wrote them down'),
      S.source === 'pqid' ? null : h('button', { class: 'linkbtn', type: 'button', onclick: newPhrase }, 'Make a different phrase'),
      OUT.make];
  }
  if (S.phase === 'sending') {
    return [head, steps(2),
      h('p', { class: 'room' }, 'Registering', h('em', {}, '…')),
      OUT.make,
      S.busy ? null : h('button', { class: 'linkbtn', type: 'button', onclick: startOver }, 'It was dropped: start over')];
  }
  // confirm
  return [head, steps(2),
    h('p', { class: 'lbl' }, S.source === 'pqid' ? 'Type these words from your PQ ID phrase.' : 'Type these words from your copy.'),
    ...askPanel('reg', S.kind === '7702' ? 'Sign and register' : 'Register', register),
    // what the wallet is about to show, so the prompt is no surprise
    h('p', { class: 'note' }, `Your wallet will ask for ${S.kind === '7702' ? 'a signature, then ' : ''}one transaction to the registry: 0 ETH, gas only. The registry holds no funds and cannot move yours.`),
    h('button', { class: 'linkbtn', type: 'button', onclick: () => { S.phase = 'phrase'; paint(); } }, S.source === 'pqid' ? 'I don’t have it written down' : 'Show the words again'),
    S.source !== 'pqid' ? null : h('button', { class: 'linkbtn', type: 'button', onclick: () => { forget(); S.phase = 'idle'; paint(); } }, 'Use a new phrase instead'),
    OUT.make];
}
function rotPanel() {
  const cancel = h('button', { class: 'linkbtn', type: 'button', onclick: rotCancel, disabled: S.busy }, 'Cancel');
  if (S.phase === 'rot-old') {
    return [h('p', { class: 'lbl' }, 'Type the 24 words of this backup.'), phraseBox('rot-old', 'This backup’s phrase'),
      h('button', { class: 'btn', type: 'button', onclick: () => { const E = typed('rot-old'); if (E) rotOld(E); }, disabled: S.busy }, 'Continue'),
      hasPasskeys() ? h('button', { class: 'linkbtn', type: 'button', onclick: rotPasskey, disabled: S.busy }, 'Use my PQ ID passkey instead') : null, cancel];
  }
  if (S.phase === 'rot-new') {
    return [h('p', { class: 'lbl' }, 'Now the phrase that replaces it.'),
      h('button', { class: 'btn', type: 'button', onclick: rotNewPhrase }, 'Make a new phrase'),
      h('button', { class: 'linkbtn', type: 'button', onclick: () => { S.phase = 'rot-type'; say(OUT.make, ''); paint(); $('#rot-new')?.focus(); } }, 'I already have the new phrase'), cancel];
  }
  if (S.phase === 'rot-type') {
    return [h('p', { class: 'lbl' }, 'Type the 24 words of the new phrase.'), phraseBox('rot-new', 'The new phrase'),
      h('button', { class: 'btn', type: 'button', onclick: rotTypedNew }, 'Continue'), cancel];
  }
  if (S.phase === 'rot-show') {
    return [h('p', { class: 'lbl' }, 'Write these 24 words down, in order. They replace the backup’s words.'), wordList(), notWallet(),
      h('button', { class: 'btn', type: 'button', onclick: () => askBack('rot-confirm') }, 'I wrote them down'),
      h('button', { class: 'linkbtn', type: 'button', onclick: rotNewPhrase }, 'Make a different phrase'), cancel];
  }
  if (S.phase === 'rot-confirm') {
    return [h('p', { class: 'lbl' }, 'Type these words from your copy of the new phrase.'), ...askPanel('rot-go', 'Continue', rotPlan),
      h('button', { class: 'linkbtn', type: 'button', onclick: () => { S.phase = 'rot-show'; paint(); } }, 'Show the words again'), cancel];
  }
  if (S.phase === 'rot-done') {
    return [h('div', { class: 'callout good' }, h('b', {}, 'Changed. '), 'The new 24 words are this backup now, and the old ones no longer open it.'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => { S.phase = 'idle'; say(OUT.make, ''); paint(); } }, 'Done')];
  }
  // rot-plan
  const r = S.rot.plan;
  if (r.sealedAt === undefined) return [h('p', { class: 'note' }, 'Reading…'), cancel];
  const ready = r.sealedAt + ROTATION_DELAY;
  if (!r.sealedAt) {
    return [h('p', { class: 'note' }, 'A change takes two transactions a week apart. The first seals it and reveals nothing. To finish, come back with both phrases.'),
      h('button', { class: 'btn', type: 'button', onclick: rotSeal, disabled: S.busy, 'aria-busy': S.busy ? 'true' : null }, 'Seal the change'), cancel];
  }
  if (r.sealedAt < S.entry.updatedAt) return [h('p', { class: 'note' }, 'This seal is older than the backup’s last change, so it cannot finish it.'), cancel];
  if (r.now < ready) {
    return [h('div', { class: 'rows' }, kv('Sealed', day(r.sealedAt)), kv('Finish from', day(ready))),
      h('p', { class: 'note' }, 'Come back then with both phrases to finish the change.'),
      h('button', { class: 'btn ghost', type: 'button', onclick: rotCancel }, 'Done for now')];
  }
  return [h('div', { class: 'rows' }, kv('Sealed', day(r.sealedAt))),
    h('button', { class: 'btn', type: 'button', onclick: rotFinish, disabled: S.busy, 'aria-busy': S.busy ? 'true' : null }, 'Finish the change'), cancel];
}

function boot() {
  if (C.hex(sha256(new TextEncoder().encode(WORDS.join('\n') + '\n'))).slice(2) !== WORDS_SHA256) {
    mount($('#p-make'), h('p', { class: 'err' }, 'The word list did not load correctly. Reload the page.'));
    return;
  }
  $('#reg-addr').append(scan(`address/${REGISTRY}#code`, addrNode(REGISTRY, 16, true)));
  for (const a of document.querySelectorAll('[data-scan]')) a.href = a.dataset.scan + REGISTRY;
  $('#erc-link').href = ERC; $('#thread-link').href = THREAD; $('#offline-link').href = OFFLINE;
  $('#p-look-status').append(OUT.look);
  $('#look').addEventListener('submit', (ev) => { ev.preventDefault(); look(); });
  $('#check').addEventListener('submit', (ev) => { ev.preventDefault(); checkPhrase(); });
  $('#wallet-chip').addEventListener('click', () => { if (S.account) $('#p-make').scrollIntoView({ behavior: 'smooth', block: 'start' }); else go(); });
  const p = injected();
  listen(p);
  // A wallet that already trusts this site gives the account without a prompt.
  p?.request?.({ method: 'eth_accounts' }).then((a) => { if (a?.[0] && !chosen) { chosen = p; useAccount(a[0]).catch(() => {}); } }).catch(() => {});
  window.addEventListener('pagehide', forget);
  addEventListener('scroll', dodgeSoon, { passive: true });
  addEventListener('resize', dodgeSoon);
  // (the help button is added after the page loads)
  if (document.getElementById('hw')) dodgeSoon();
  else { const seen = new MutationObserver(() => { if (document.getElementById('hw')) { seen.disconnect(); dodgeSoon(); } }); seen.observe(document.body, { childList: true }); }
  for (const b of [$('#play'), $('#play-top')]) b?.addEventListener('click', playQDay);
  // How many accounts have a backup (the API counts the registry's events on every chain; it answers nothing until it has caught up)
  fetch('https://api.tacit.finance/pq/stats').then((r) => (r.ok ? r.json() : null)).then((j) => {
    if (!j || j.behind || !(j.accounts > 0)) return;
    const n = j.accounts, c = $('#count');
    c.replaceChildren(h('b', {}, n.toLocaleString('en-US')), ` account${n === 1 ? ' has' : 's have'} a quantum-safe backup on the registry`);
    c.hidden = false;
  }).catch(() => {});
  paint();
  // a shared score links to /pq/#qday, which opens the game
  if (location.hash === '#qday' || location.hash.startsWith('#qday?')) playQDay();
  // The faint sky is decoration: it waits until the page has been idle a while, and is skipped on slow or data-saving phones.
  const lean = navigator.connection?.saveData || (navigator.deviceMemory || 8) <= 2 || (navigator.hardwareConcurrency || 8) <= 2;
  if (!lean) setTimeout(() => (self.requestIdleCallback || setTimeout)(() => arcade().then((m) => m.sky()).catch(() => {}), { timeout: 4000 }), 5000);
}
boot();
