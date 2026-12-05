// Private receive: the recipient's side of stealth withdrawals, in a layer over the front page (opened from the Send form's note, or #private-receive).
// It shows the wallet's stealth meta-address (stealth-receive.js stealthKeys: derived from the Tacit key, so nothing new to back up), registers it to
// the connected Ethereum address (ERC-6538) so senders can type that address, scans the Announcer for payments to it, and moves each one on:
//   TAC     into the wallet's Tacit chain notes with no ETH at the one-time address (a permit its key signs; the leader sends sweepWithPermit)
//   ETH     to an address the holder types, its gas paid from what the one-time address holds (a public link between the two: said before it is sent)
// What is kept on this device: the scan cursor and the payments found (addresses, ephemeral keys, amounts), never a private key; a one-time key is
// derived again when it is used. Loaded only when opened; everything it needs from the page comes in `ctx` (see openStealthInbox).
// Where the node takes post-quantum exits (ctx.pq()), it also shows the wallet's ERC-8441 scheme 3 meta-address, registers it under schemeId 3, scans
// scheme 3 announcements and moves what they paid the same two ways (stealth-receive-pq.js, loaded through ctx.loadPq as it brings ML-KEM-768).
import * as SW from './stealth-withdraw.js';
import * as SR from './stealth-receive.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a, n = 6) => (a && a.length > 2 * n + 2 ? `${a.slice(0, n + 2)}…${a.slice(-n)}` : a || '');
const fmt18 = (wei, dp = 4) => {
  const v = BigInt(wei), w = v / 10n ** 18n, f = (v % 10n ** 18n).toString().padStart(18, '0').slice(0, dp).replace(/0+$/, '');
  return `${w.toLocaleString('en-US')}${f ? '.' + f : ''}`;
};
const said = (e) => String(e?.message || e || 'Something went wrong').replace(/^stealth: /, '').replace(/^./, (c) => c.toUpperCase());

export const PRIVACY_NOTE = 'A payment to your meta-address lands at a fresh one-time address that only your keys can find. Anyone can still see the amount and when it was sent. Registering your meta-address to a wallet address is public, so people can look it up, but it does not show which payments are yours.';

/// ctx: { walletPriv() → Uint8Array (throws when the wallet is locked), pubHex, rpc(method, params), logRpc?(method, params), chainClient() → client,
/// shieldBack(units) → { back, release }, payingAccount() → address, sendTx({ to, data, label }) → hash, sendRaw(raw) → hash, blocks (TacitBlocks or null),
/// scanFrom (a block), storage { get(k), set(k, v) }, txUrl(hash) → url, toast?(text), doc?, pq?() → whether scheme 3 is on, loadPq?() → stealth-receive-pq.js }
export function openStealthInbox(ctx) {
  const doc = ctx.doc || globalThis.document;
  let d = doc.getElementById('sheet-stealth');
  if (!d) {
    d = doc.createElement('dialog');
    d.className = 'sheet layer'; d.id = 'sheet-stealth'; d.setAttribute('aria-labelledby', 'stealth-h');
    d.innerHTML = '<div class="sheet-in"><div class="sheet-head"><h2 id="stealth-h" tabindex="-1">Private receive</h2><button class="x" type="button" data-close aria-label="Close">×</button></div><div id="stealth-body"></div></div>';
    doc.body.appendChild(d);
    d.querySelector('[data-close]').addEventListener('click', () => d.close?.());
  }
  const ui = makeInbox(ctx, d.querySelector('#stealth-body'));
  if (!d.open) d.showModal?.();
  ui.paint();
  ui.ready.then(() => ui.registration());
  return ui;
}

export function makeInbox(ctx, root) {
  const keys = SR.stealthKeys(ctx.walletPriv());
  const K = `tacit-stealth-inbox:${String(ctx.pubHex || keys.meta).slice(0, 24)}`;
  const saved = (() => { try { return JSON.parse(ctx.storage.get(K) || 'null'); } catch { return null; } })();
  const S = { next: Number(saved?.next ?? ctx.scanFrom ?? 0), hits: Array.isArray(saved?.hits) ? saved.hits : [], held: new Map(), reg: null, regPq: null, regAddr: null, busy: '', note: '', bad: false, progress: '', dest: {}, pq: null, pqKeys: null };
  const save = () => ctx.storage.set(K, JSON.stringify({ next: S.next, hits: S.hits }));
  const say = (text, bad = false) => { S.note = text; S.bad = bad; paint(); };
  const logs = ctx.logRpc || ctx.rpc;

  // scheme 3, where the node takes it: the module and the keys, once
  async function pqLoad() {
    if (S.pq) return S.pq;
    if (!ctx.pq?.() || !ctx.loadPq) return null;
    try { const m = await ctx.loadPq(); S.pqKeys = m.stealthKeysPq(ctx.walletPriv()); S.pq = m; } catch (e) { S.pq = null; say(`Post-quantum receive did not load: ${said(e)}`, true); }
    return S.pq;
  }
  async function registration() {
    try {
      S.regAddr = await ctx.payingAccount();
      S.reg = await SR.registration(S.regAddr, keys.meta, ctx.rpc);
      if (S.pq) S.regPq = await S.pq.registrationPq(S.regAddr, S.pqKeys.meta, ctx.rpc);
    } catch { S.reg = S.reg ?? null; }
    paint();
  }
  async function registerPq() {
    if (S.busy || !S.pq) return;
    S.busy = 'registerPq'; say('Confirm it in your wallet…');
    try {
      const h = await ctx.sendTx({ to: SW.REGISTRY, data: S.pq.registerCalldataPq(S.pqKeys.meta), label: 'Register your post-quantum stealth meta-address' });
      S.regPq = 'same';
      say(`Registered under scheme 3. Senders who choose a post-quantum one-time address for ${short(S.regAddr)} now pay one only you can find. Transaction ${short(h, 8)}.`);
    } catch (e) { say(said(e), true); } finally { S.busy = ''; paint(); }
  }
  async function register() {
    if (S.busy) return;
    S.busy = 'register'; say('Confirm it in your wallet…');
    try {
      const h = await ctx.sendTx({ to: SW.REGISTRY, data: SR.registerCalldata(keys.meta), label: 'Register your stealth meta-address' });
      S.reg = 'same';
      say(`Registered. Senders who type ${short(S.regAddr)} now pay a one-time address. Transaction ${short(h, 8)}.`);
    } catch (e) { say(said(e), true); } finally { S.busy = ''; paint(); }
  }
  async function scan() {
    if (S.busy) return;
    S.busy = 'scan'; S.progress = ''; say('Looking for payments to you…');
    try {
      const from = S.next, onProgress = (p) => { S.progress = `${Math.round(((p.at - p.from + 1) / Math.max(1, p.to - p.from + 1)) * 100)}%`; paint(); };
      const r = await SR.scanAnnouncements({ rpcCall: logs, keys, from, onProgress });
      let found = merge(r.hits);
      if (S.pq) {
        S.progress = ''; say('Looking for post-quantum payments to you…');
        const r3 = await S.pq.scanAnnouncementsPq({ rpcCall: logs, keys: S.pqKeys, from, to: r.next - 1, onProgress });
        found += merge(r3.hits);
      }
      S.next = r.next; save();
      await readHeld();
      say(found ? `${found} new payment${found === 1 ? '' : 's'} found.` : 'Nothing new.');
    } catch (e) {
      if (e?.hits) { merge(e.hits); S.next = e.next; save(); }
      say(`${said(e)}. What was read is kept; scan again to go on.`, true);
    } finally { S.busy = ''; S.progress = ''; paint(); }
  }
  // one row a one-time address: two leaders may both announce one exit, and the address is what holds the funds
  const merge = (hits) => {
    const have = new Set(S.hits.map((h) => h.stealthAddress.toLowerCase()));
    let n = 0;
    for (const h of hits) { const k = SR.keptOf(h), a = k.stealthAddress.toLowerCase(); if (!have.has(a)) { have.add(a); S.hits.push(k); n++; } }
    return n;
  };
  async function readHeld() {
    if (!S.hits.length) return;
    const rows = await SR.holdings(S.hits, { rpcCall: ctx.rpc, blocks: ctx.blocks }).catch(() => []);
    for (const r of rows) S.held.set(r.address, r);
    paint();
  }
  const hitOf = async (addr) => {
    const h = S.hits.find((x) => x.stealthAddress === addr);
    if (h.scheme !== 3) return { ...h, stealthPrivateKey: SR.oneTimeKey(keys, h.ephemeralPublicKey, h.stealthAddress) };
    if (!(await pqLoad())) throw new Error('stealth: post-quantum receive is off on this node, so this payment cannot be opened here');
    return { ...h, stealthPrivateKey: S.pq.oneTimeKeyPq(S.pqKeys, h) };
  };
  async function reshield(addr) {
    if (S.busy) return;
    S.busy = addr; say('Proving the shield on this device, then signing the permit with the one-time key…');
    let back = null;
    try {
      const client = await ctx.chainClient();
      const r = await SR.reshieldStealth({ client, rpcCall: ctx.rpc, hit: await hitOf(addr), back: async (units) => (back = await ctx.shieldBack(units)).back, onStatus: (t) => typeof t === 'string' && say(t) });
      say(`Handed to the leader: ${fmt18(r.units * SW.TAC_UNIT)} TAC goes into your Tacit chain balance once its block lands (fee ${fmt18(r.fee)} TAC, paid from the one-time address). No ETH was needed.`);
      r.submitted.then(() => { ctx.toast?.('Moved into your Tacit chain balance'); readHeld(); }, (e) => { readHeld(); say(`${said(e)}. Scan again in a while: if the permit was not used, the TAC is still at the one-time address and can be moved again.`, true); });
    } catch (e) { back?.release?.(); say(said(e), true); } finally { S.busy = ''; paint(); }
  }
  async function sendEth(addr) {
    if (S.busy) return;
    const to = String(S.dest[addr] || '').trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(to)) return say('Type the 0x address to send it to.', true);
    S.busy = addr; say('Signing with the one-time key…');
    try {
      const tx = await SR.sweepEthTx({ rpcCall: ctx.rpc, hit: await hitOf(addr), to });
      const h = await ctx.sendRaw(tx.raw);
      say(`Sent ${fmt18(tx.value, 6)} ETH to ${short(to)}. Transaction ${short(h, 8)}.`);
      readHeld();
    } catch (e) { say(said(e), true); } finally { S.busy = ''; paint(); }
  }

  function row(h) {
    const held = S.held.get(h.stealthAddress), busy = S.busy === h.stealthAddress, isTac = (h.token || '').toLowerCase() === SW.TAC_TOKEN.toLowerCase();
    const paid = h.amount != null ? `${fmt18(h.amount)} ${isTac ? 'TAC' : h.token === 'ETH' ? 'ETH' : esc(short(h.token || 'token'))}` : 'a payment';
    let state = 'Reading…', act = '';
    if (held) {
      if (isTac && held.owed > 0n) state = 'Landed, waiting for the leader to pay it out to the one-time address.';
      else if (isTac && held.tac > 0n) {
        state = `Holds ${fmt18(held.tac)} TAC.`;
        act = `<button class="btn" type="button" data-reshield="${esc(h.stealthAddress)}"${S.busy ? ' disabled' : ''}>${busy ? 'Moving…' : 'Move into my Tacit chain balance'}</button><p class="note mute">No ETH needed: the one-time key signs a permit and the leader takes its fee in TAC.</p>`;
      } else if (h.token === 'ETH' && held.eth > 0n) {
        state = `Holds ${fmt18(held.eth, 6)} ETH.`;
        act = `<input class="addr" type="text" placeholder="0x… to send it to" data-dest="${esc(h.stealthAddress)}" value="${esc(S.dest[h.stealthAddress] || '')}"><button class="btn ghost" type="button" data-sendeth="${esc(h.stealthAddress)}"${S.busy ? ' disabled' : ''}>${busy ? 'Sending…' : 'Send'}</button><p class="note warn">Sending it on links this one-time address to the one you type. A fresh address keeps it private.</p>`;
      } else state = 'Moved on: nothing left at this address.';
    }
    return `<li class="st-row"><div><b>${paid}</b>${h.scheme === 3 ? ' <span class="tag">post-quantum</span>' : ''} <span class="mono" title="${esc(h.stealthAddress)}">${esc(short(h.stealthAddress))}</span>${h.tx ? ` <a href="${esc(ctx.txUrl?.(h.tx) || '#')}" target="_blank" rel="noopener">tx</a>` : ''}</div><p class="note">${esc(state)}</p>${act}</li>`;
  }
  function pqPart() {
    const r = S.regPq === 'same' ? `<p class="note">Registered under scheme 3 to <span class="mono">${esc(short(S.regAddr))}</span>.</p>`
      : S.regAddr ? `<p class="note">${S.regPq === 'other' ? `<span class="mono">${esc(short(S.regAddr))}</span> has another post-quantum meta-address registered. Registering replaces it.` : `Register it to <span class="mono">${esc(short(S.regAddr))}</span> so senders can choose a post-quantum one-time address for it.`}</p><button class="btn ghost" type="button" data-register-pq${S.busy ? ' disabled' : ''}>${S.busy === 'registerPq' ? 'Registering…' : 'Register post-quantum (one transaction, more gas: 1,250 bytes)'}</button>`
      : '';
    return `<h3>Post-quantum meta-address (ERC-8441 scheme 3)</h3>
      <p class="note mute">Hybrid ML-KEM-768 and secp256k1: someone who records announcements today and later breaks secp256k1 still cannot tell which payments are yours. Derived from the same Tacit key; nothing new to back up.</p>
      <p class="mono st-meta" id="st-meta-pq" title="${esc(S.pqKeys.st)}">${esc(short(S.pqKeys.st, 16))}</p>
      <button class="btn ghost" type="button" data-copy-pq>Copy</button>
      ${r}`;
  }
  function paint() {
    if (!root) return;
    const reg = S.reg === 'same' ? `<p class="note">Registered to <span class="mono">${esc(short(S.regAddr))}</span>: senders can type that address.</p>`
      : S.regAddr ? `<p class="note">${S.reg === 'other' ? `<span class="mono">${esc(short(S.regAddr))}</span> has another meta-address registered. Registering replaces it.` : `Register it to <span class="mono">${esc(short(S.regAddr))}</span> so senders can type that address.`}</p><button class="btn ghost" type="button" data-register${S.busy ? ' disabled' : ''}>${S.busy === 'register' ? 'Registering…' : 'Register (one transaction, needs ETH)'}</button>`
      : '<p class="note mute">Connect an Ethereum wallet to register it to an address, or share the meta-address itself.</p>';
    root.innerHTML = `
      <p class="note how">${esc(PRIVACY_NOTE)}</p>
      <h3>Your stealth meta-address</h3>
      <p class="mono st-meta" id="st-meta">${esc(keys.st)}</p>
      <button class="btn ghost" type="button" data-copy>Copy</button>
      ${reg}
      ${S.pq ? pqPart() : ''}
      <h3>Payments to you</h3>
      <button class="btn" type="button" data-scan${S.busy ? ' disabled' : ''}>${S.busy === 'scan' ? `Scanning${S.progress ? ` ${S.progress}` : ''}…` : 'Scan for payments'}</button>
      <p class="note mute">Read from block ${S.next.toLocaleString('en-US')} on. Kept on this device: what was found and where to go on, no keys.</p>
      ${S.hits.length ? `<ul class="st-list">${S.hits.map(row).join('')}</ul>` : '<p class="note mute">None found yet.</p>'}
      <p class="${S.bad ? 'note err' : 'status'}" id="st-note" aria-live="polite">${esc(S.note)}</p>`;
    root.querySelector('[data-copy]')?.addEventListener('click', () => { globalThis.navigator?.clipboard?.writeText?.(keys.st); ctx.toast?.('Copied'); });
    root.querySelector('[data-register]')?.addEventListener('click', register);
    root.querySelector('[data-copy-pq]')?.addEventListener('click', () => { globalThis.navigator?.clipboard?.writeText?.(S.pqKeys.st); ctx.toast?.('Copied'); });
    root.querySelector('[data-register-pq]')?.addEventListener('click', registerPq);
    root.querySelector('[data-scan]')?.addEventListener('click', scan);
    for (const b of root.querySelectorAll('[data-reshield]')) b.addEventListener('click', () => reshield(b.dataset.reshield));
    for (const b of root.querySelectorAll('[data-sendeth]')) b.addEventListener('click', () => sendEth(b.dataset.sendeth));
    for (const i of root.querySelectorAll('[data-dest]')) i.addEventListener('input', (e) => { S.dest[i.dataset.dest] = e.target.value; });
  }
  const ready = pqLoad().then(() => paint());
  if (S.hits.length) readHeld();
  return { paint, registration, scan, register, registerPq, reshield, sendEth, readHeld, ready, state: S, keys };
}
