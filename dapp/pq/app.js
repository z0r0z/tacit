// The /pq/ page: back an Ethereum account up to a post-quantum key in the PQ Recovery Registry (ERC-8810), and look entries up.
// The phrase is made in this tab from the browser's random source, or is the person's Tacit PQ ID phrase (the passkey gives its root,
// and the person types three of its words back from their copy). It is never stored, copied or sent: only the registration's hashes
// leave the page. Reads go to Ethereum's nodes one after another; the wallet signs and sends.
import { ml_dsa44, keccak_256, sha256 } from '/vendor/tacit-mldsa.min.js';
import { WORDS } from '/vendor/bip39-english.js';
import { makePqCore, REGISTRY, DEADLINE_SECONDS } from '/pq/core.js?cb=a00cb3e0';
import { bodyType } from '../rpc-body.js';
import { guardProvider, declinedWords } from '../wallet-prompts.js';
import { ETH_NODES } from '/eth-nodes.js';

const WORDS_SHA256 = '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda';
const C = makePqCore({ ml_dsa44, keccak_256, sha256, words: WORDS });
const ERC = 'https://github.com/ethereum/ERCs/pull/2313';
const THREAD = 'https://ethereum-magicians.org/t/erc-8810-post-quantum-recovery-registry/30626';
const SCHEMES = { 0xd1: 'ML-DSA-44', 0xfa: 'Falcon-512', 0xfb: 'Falcon-512 (Keccak)' };

const $ = (s, el = document) => el.querySelector(s);
const lc = (a) => String(a || '').toLowerCase();
const short = (a, k = 6) => `${a.slice(0, 2 + k)}…${a.slice(-4)}`;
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

// ── chain reads ──
async function rpc(method, params) {
  let last;
  for (const url of ETH_NODES) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': bodyType(url) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000) });
      const j = await r.json();
      if (j.error) { if (j.error.code === 3 || /revert/i.test(j.error.message || '')) throw Object.assign(new Error(j.error.message), { revert: true }); last = new Error(j.error.message); continue; }
      return j.result;
    } catch (e) { if (e.revert) throw e; last = e; }
  }
  throw last || new Error('No Ethereum node answered. Try again in a moment.');
}
const readEntry = async (a) => C.decodeEntry(await rpc('eth_call', [{ to: REGISTRY, data: C.encEntryOf(a) }, 'latest']));
const readKind = async (a) => C.codeKind(await rpc('eth_getCode', [a, 'latest']));

// ── wallet ──
const provider = () => guardProvider(window.ethereum || null);
const walletWords = (e) => (e?.code === 4001 || /user (rejected|denied)/i.test(e?.message || '') ? declinedWords(e) : String(e?.message || e).slice(0, 240));
async function ensureChain() {
  if (parseInt(await provider().request({ method: 'eth_chainId' }), 16) === 1) return;
  await provider().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
  if (parseInt(await provider().request({ method: 'eth_chainId' }), 16) !== 1) throw new Error('Switch your wallet to Ethereum, then try again.');
}

// ── state ──
// phase: idle (no phrase) → phrase (shown) → confirm (three words asked back) → sending → done
const S = { account: null, kind: null, entry: null, phase: 'idle', source: 'new', E: null, words: null, ask: null, tx: null, busy: false };
const OUT = { make: h('div', { class: 'status', role: 'status' }), look: h('div', { class: 'status', role: 'status' }) };
function forget() { if (S.E) S.E.fill(0); S.E = null; S.words = null; S.ask = null; }

async function connect() {
  if (!provider()) throw new Error('No wallet found in this browser.');
  const accts = await provider().request({ method: 'eth_requestAccounts' });
  await ensureChain();
  await useAccount(accts[0]);
}
async function useAccount(a) {
  if (lc(a) !== lc(S.account)) { forget(); S.phase = 'idle'; S.tx = null; say(OUT.make, ''); }
  S.account = a ? C.checksum(a) : null;
  S.entry = null; S.kind = null;
  paint();
  if (!S.account) return;
  const at = S.account;
  const [entry, kind] = await Promise.all([readEntry(at), readKind(at)]);
  if (at !== S.account) return;
  S.entry = entry; S.kind = kind;
  if (entry.registered && S.phase !== 'done') { forget(); S.phase = 'idle'; }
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
// The PQ ID's root is what its 24 words write down, so the backup made from it opens with the same phrase. The words typed back show both
// that the passkey picked is the PQ ID's and that the person holds its phrase.
async function usePqId() {
  if (S.busy) return;
  S.busy = true; paint();
  try {
    say(OUT.make, 'Choose your PQ ID passkey…');
    const m = await import('/prf-wallet.js');
    const r = await m.prfChainRoot({});
    forget();
    S.E = r.root;
    S.words = C.entropyToPhrase(S.E);
    S.source = 'pqid';
    say(OUT.make, '');
    askBack();
  } catch (e) {
    say(OUT.make, e?.name === 'NotAllowedError' ? 'No passkey was chosen.' : walletWords(e), 'err');
  } finally {
    S.busy = false; paint();
  }
}
function askBack() {
  const pick = new Set();
  while (pick.size < 3) pick.add(randIndex(24));
  S.ask = [...pick].sort((a, b) => a - b);
  S.phase = 'confirm';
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
    const [entry, kind] = await Promise.all([readEntry(account), readKind(account)]);
    if (entry.registered) { S.entry = entry; forget(); S.phase = 'idle'; throw new Error('This account already has a backup.'); }
    const d = C.derive({ entropy: S.E, account });
    let data = C.encRegister(d);
    if (kind === '7702') {
      // An account with an EIP-7702 delegation signs the registration with its own key, so the entry records that the key made it.
      say(OUT.make, 'Sign the registration in your wallet…');
      const deadline = Math.floor(Date.now() / 1000) + DEADLINE_SECONDS;
      const td = C.typedData({ account, alg: d.alg, commitment: d.commitment, rotationHash: d.rotationHash, deadline });
      const signature = await provider().request({ method: 'eth_signTypedData_v4', params: [account, JSON.stringify(td)] });
      data = C.encRegisterFor({ account, alg: d.alg, commitment: d.commitment, rotationHash: d.rotationHash, deadline, signature });
    }
    await rpc('eth_call', [{ from: account, to: REGISTRY, data }, 'latest']);
    say(OUT.make, 'Confirm the transaction in your wallet…');
    const hash = await provider().request({ method: 'eth_sendTransaction', params: [{ from: account, to: REGISTRY, data, chainId: '0x1' }] });
    S.tx = hash; S.phase = 'sending'; paint();
    say(OUT.make, h('span', {}, 'Registering… ', scan(`tx/${hash}`, 'view')));
    // The entry, not the receipt, says when it is done: a speed-up in the wallet replaces the hash but lands the same call.
    for (const end = Date.now() + 30 * 60e3; Date.now() < end; await sleep(4000)) {
      const e = await readEntry(account).catch(() => null);
      if (e?.registered) {
        S.entry = e;
        if (lc(e.commitment) !== lc(d.commitment)) throw new Error('A different backup was registered for this account first.');
        S.phase = 'done'; forget();
        say(OUT.make, '');
        paint();
        if (lc($('#look-in').value) === lc(account)) look();
        return;
      }
      const rc = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
      if (rc && rc.status !== '0x1') throw new Error('The transaction failed. Nothing was registered.');
    }
    throw new Error('Not confirmed after 30 minutes. It can still land: check the transaction on Etherscan.');
  } catch (e) {
    if (S.phase === 'sending') S.phase = 'confirm';
    say(OUT.make, walletWords(e), 'err');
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
    kv('Commitment', h('span', { class: 'mono-wrap', title: e.commitment }, short(e.commitment, 10))),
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
function paint() {
  const chip = $('#wallet-chip');
  chip.hidden = false;
  $('#wallet-label').textContent = S.account ? short(S.account, 4) : 'Connect';
  $('#wallet-dot').className = S.account ? 'dot on' : 'dot';
  mount($('#p-make'), ...makePanel());
}
function makePanel() {
  const head = h('div', { class: 'eyebrow' }, 'Your account', S.account ? scan(`address/${S.account}`, short(S.account)) : null);
  if (!S.account) return [head, h('button', { class: 'btn', type: 'button', onclick: () => connect().catch((e) => say(OUT.make, walletWords(e), 'err')) }, 'Connect wallet'), OUT.make];
  if (!S.entry) return [head, h('p', { class: 'note' }, 'Reading…'), OUT.make];
  if (S.phase === 'done' || S.entry.registered) {
    const e = S.entry;
    return [head,
      h('p', { class: 'room' }, e.registered ? 'Backed ' : '', h('em', {}, 'up')),
      h('div', { class: 'rows' },
        kv('Since', day(e.registeredAt)), kv('Scheme', scheme(e.alg)),
        kv('Made by', e.keyAuthorized ? 'your key' : 'contract code'),
        e.contestedAt ? kv('Disputed', h('span', { class: 'err' }, day(e.contestedAt))) : null,
        S.tx ? kv('Transaction', scan(`tx/${S.tx}`, short(S.tx, 8))) : null),
      S.phase === 'done' ? h('div', { class: 'callout good' }, h('b', {}, 'Keep your 24 words safe. '), S.source === 'pqid' ? 'Your PQ ID phrase opens this backup too.' : 'They are the only way to use this backup.') : null,
      OUT.make];
  }
  if (S.phase === 'idle') {
    return [head,
      h('p', { class: 'room' }, 'Not backed ', h('em', {}, 'up')),
      h('button', { class: 'btn', type: 'button', onclick: newPhrase, disabled: S.busy }, 'Create backup phrase'),
      hasPasskeys() ? h('button', { class: 'btn ghost', type: 'button', onclick: usePqId, disabled: S.busy, 'aria-busy': S.busy ? 'true' : null }, 'Use my PQ ID') : null,
      OUT.make];
  }
  if (S.phase === 'phrase') {
    return [head,
      h('p', { class: 'lbl' }, S.source === 'pqid' ? 'Your PQ ID phrase. Write these 24 words down, in order.' : 'Write these 24 words down, in order. Anyone with them controls this backup.'),
      h('ol', { class: 'words', translate: 'no' }, S.words.map((w) => h('li', {}, w))),
      h('button', { class: 'btn', type: 'button', onclick: askBack }, 'I wrote them down'),
      S.source === 'pqid' ? null : h('button', { class: 'linkbtn', type: 'button', onclick: newPhrase }, 'Make a different phrase'),
      OUT.make];
  }
  // confirm / sending
  const inputs = S.ask.map((i, k) => h('label', { class: 'askw' }, h('span', {}, `Word ${i + 1}`),
    h('input', { id: `ask-${k}`, class: 'field', type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', autocorrect: 'off', disabled: S.phase === 'sending' || S.busy, oninput: () => { $('#reg').disabled = !confirmed() || S.busy; } })));
  const btn = h('button', { id: 'reg', class: 'btn', type: 'button', onclick: register, disabled: true, 'aria-busy': S.busy ? 'true' : null }, S.kind === '7702' ? 'Sign and register' : 'Register');
  queueMicrotask(() => { if ($('#reg')) $('#reg').disabled = !confirmed() || S.busy; });
  return [head,
    h('p', { class: 'lbl' }, S.source === 'pqid' ? 'Type these words from your PQ ID phrase.' : 'Type these words from your copy.'),
    h('div', { class: 'asks' }, inputs),
    btn,
    S.phase === 'sending' ? null : h('button', { class: 'linkbtn', type: 'button', onclick: () => { S.phase = 'phrase'; paint(); } }, S.source === 'pqid' ? 'I don’t have it written down' : 'Show the words again'),
    S.phase === 'sending' || S.source !== 'pqid' ? null : h('button', { class: 'linkbtn', type: 'button', onclick: () => { forget(); S.phase = 'idle'; paint(); } }, 'Use a new phrase instead'),
    OUT.make];
}

function boot() {
  if (C.hex(sha256(new TextEncoder().encode(WORDS.join('\n') + '\n'))).slice(2) !== WORDS_SHA256) {
    mount($('#p-make'), h('p', { class: 'err' }, 'The word list did not load correctly. Reload the page.'));
    return;
  }
  $('#reg-addr').append(scan(`address/${REGISTRY}#code`, short(REGISTRY, 16)));
  $('#erc-link').href = ERC; $('#thread-link').href = THREAD;
  $('#p-look-status').append(OUT.look);
  $('#look').addEventListener('submit', (ev) => { ev.preventDefault(); look(); });
  $('#check').addEventListener('submit', (ev) => { ev.preventDefault(); checkPhrase(); });
  $('#wallet-chip').addEventListener('click', () => connect().catch((e) => say(OUT.make, walletWords(e), 'err')));
  const p = window.ethereum;
  if (p?.on) p.on('accountsChanged', (a) => useAccount(a?.[0] || null).catch(() => {}));
  // A wallet that already trusts this site gives the account without a prompt.
  p?.request?.({ method: 'eth_accounts' }).then((a) => { if (a?.[0]) useAccount(a[0]).catch(() => {}); }).catch(() => {});
  window.addEventListener('pagehide', forget);
  paint();
}
boot();
