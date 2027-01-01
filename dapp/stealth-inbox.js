// Private receive: the recipient's side of stealth withdrawals, in a layer over the front page (opened from the Send form's note, or #private-receive).
// It shows the wallet's stealth meta-address (stealth-receive.js stealthKeys: derived from the Tacit key, so nothing new to back up), registers it to
// the connected Ethereum address (ERC-6538) so senders can type that address, scans the Announcer for payments to it, and moves each one on:
//   TAC     into the wallet's Tacit chain notes with no ETH at the one-time address (a permit its key signs; the leader sends sweepWithPermit)
//   ETH     to an address the holder types, its gas paid from what the one-time address holds (a public link between the two: said before it is sent)
// What is kept on this device: the scan cursor and the payments found (addresses, ephemeral keys, amounts), never a private key; a one-time key is
// derived again when it is used. Loaded only when opened; everything it needs from the page comes in `ctx` (see openStealthInbox).
// Where the node takes post-quantum exits (ctx.pq()) and the wallet has a PQ ID (ctx.pqRoot(): the scheme 3 keys come from its root, never from the Tacit key), it also shows the wallet's ERC-8441 scheme 3 meta-address, registers it under schemeId 3, scans
// scheme 3 announcements and moves what they paid the same two ways (stealth-receive-pq.js, loaded through ctx.loadPq as it brings ML-KEM-768).
import * as SW from './stealth-withdraw.js';
import * as SR from './stealth-receive.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a, n = 6) => (a && a.length > 2 * n + 2 ? `${a.slice(0, n + 2)}…${a.slice(-n)}` : a || '');
const fmt18 = (wei, dp = 4) => {
  const v = BigInt(wei), w = v / 10n ** 18n, f = (v % 10n ** 18n).toString().padStart(18, '0').slice(0, dp).replace(/0+$/, '');
  return `${w.toLocaleString('en-US')}${f ? '.' + f : ''}`;
};
// an ETH amount for a message: six places, or as many as it takes when it is smaller than that (a swept remainder is never "0")
const fmtEth = (wei) => { const v = BigInt(wei); const t = fmt18(v, 6); return t === '0' && v > 0n ? fmt18(v, 18) : t; };
// a wallet or node that refuses for want of gas money says so in its own words: the reader is told plainly instead
const said = (e) => /insufficient funds/i.test(String(e?.message || e)) ? 'Not enough ETH in this wallet to pay the network fee. Add a little ETH to it and try again.' : String(e?.message || e || 'Something went wrong').replace(/^stealth: /, '').replace(/^./, (c) => c.toUpperCase());

export const PRIVACY_NOTE = 'A payment to your meta-address lands at a fresh one-time address that only your keys can find. Anyone can still see the amount and when it was sent. Registering your meta-address to a wallet address is public, so people can look it up, but it does not show which payments are yours.';

/// ctx: { walletPriv() → Uint8Array (throws when the wallet is locked), pubHex, rpc(method, params), logRpc?(method, params), chainClient() → client,
/// shieldBack(units) → { back, release }, payingAccount() → address, sendTx({ to, data, label }) → hash, waitTx?(hash) → its receipt (throws when it failed), sendRaw(raw) → hash, blocks (TacitBlocks or null),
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
  // a body of its own for each opening: one opened before, still scanning or moving something for the wallet of its time, writes into the body it had
  const old = d.querySelector('#stealth-body'), body = old.cloneNode(false);
  old.replaceWith(body);
  const ui = makeInbox(ctx, body);
  if (!d.open) d.showModal?.();
  ui.paint();
  ui.ready.then(() => ui.registration());
  return ui;
}

// A quiet look for new payments when the wallet opens (no sheet): for a wallet that has opened Private receive on this device before, copied its st:eth:
// address on the Pay page here (`tacit-stealth-shared:<id>`), or whose address names its one-time address in the ERC-6538 registry (anyone can pay it
// from that address alone); a wallet none of these is true of has shown its one-time address to nobody, and is not scanned.
// A payment counts as new when it holds TAC, or ETH worth more than sending it on costs now: dust does not light the badge. Reads on from where the last scan stopped, keeps what it finds for the sheet, and answers how many payments it found that
// still hold something, so the page can show a badge. Never throws: null when there is nothing to say.
export async function quietCheck(ctx) {
  try {
    const keys = SR.stealthKeys(ctx.walletPriv());
    const id = String(ctx.pubHex || keys.meta).slice(0, 24), K = `tacit-stealth-inbox:${id}`;
    let saved = JSON.parse(ctx.storage.get(K) || 'null');
    if (!saved || !Array.isArray(saved.hits)) {
      let known = !!ctx.storage.get(`tacit-stealth-shared:${id}`);
      if (!known && ctx.payingAccount) try { known = (await SR.registration(await ctx.payingAccount(), keys.st, ctx.rpc)) === 'same'; } catch { }
      if (!known || !ctx.scanFrom) return null;            // (never from block 0: a first look starts where announcements to Tacit keys can start)
      saved = { next: ctx.scanFrom, hits: [] };
    }
    const r = await SR.scanAnnouncements({ rpcCall: ctx.logRpc || ctx.rpc, keys, from: Number(saved.next ?? ctx.scanFrom ?? 0), overlap: SR.SCAN_OVERLAP });
    const have = new Set(saved.hits.map((h) => h.stealthAddress.toLowerCase())), fresh = [];
    for (const h of r.hits) { const k = SR.keptOf(h); if (!have.has(k.stealthAddress.toLowerCase())) { have.add(k.stealthAddress.toLowerCase()); fresh.push(k); } }
    const held = fresh.length ? await SR.holdings(fresh, { rpcCall: ctx.rpc, blocks: ctx.blocks }).catch(() => []) : [];
    let send = 0n;
    if (held.some((x) => x.eth > 0n)) try { const b = await ctx.rpc('eth_getBlockByNumber', ['latest', false]); send = 21_300n * (BigInt(b.baseFeePerGas) * 2n + 10n ** 8n); } catch { }
    const live = held.filter((x) => x.eth > send || x.tac > 0n || x.owed > 0n).length;
    const unseen = Number(saved.unseen || 0) + live;
    ctx.storage.set(K, JSON.stringify({ ...saved, next: r.next, hits: saved.hits.concat(fresh), unseen }));   // (…saved keeps the post-quantum cursor this scan knows nothing of)
    return { unseen };
  } catch { return null; }
}

export function makeInbox(ctx, root) {
  const keys = SR.stealthKeys(ctx.walletPriv());
  const K = `tacit-stealth-inbox:${String(ctx.pubHex || keys.meta).slice(0, 24)}`;
  const saved = (() => { try { return JSON.parse(ctx.storage.get(K) || 'null'); } catch { return null; } })();
  const S = { next: Number(saved?.next ?? ctx.scanFrom ?? 0), nextPq: Number(saved?.nextPq ?? ctx.scanFrom ?? 0), pqNeed: false, hits: Array.isArray(saved?.hits) ? saved.hits : [], held: new Map(), heldErr: false, terms: null, reg: null, regPq: null, regAddr: null, busy: '', act: '', note: '', bad: false, progress: '', dest: {}, pq: null, pqKeys: null };
  const save = () => ctx.storage.set(K, JSON.stringify({ next: S.next, nextPq: S.nextPq, hits: S.hits }));
  const say = (text, bad = false) => { S.note = text; S.bad = bad; paint(); if (text) root?.querySelector?.('#st-note')?.scrollIntoView?.({ block: 'nearest' }); };
  const logs = ctx.logRpc || ctx.rpc;

  // scheme 3, where the node takes it: the module and the keys, once
  async function pqLoad() {
    if (S.pq) return S.pq;
    if (!ctx.pq?.() || !ctx.loadPq) return null;
    try {
      const root = await ctx.pqRoot?.();           // the PQ ID's root: scheme 3's keys never come from the Tacit key, whose public half is published
      if (!root) { S.pqNeed = true; return null; }
      const m = await ctx.loadPq(); S.pqKeys = m.stealthKeysPq(root); S.pq = m; S.pqNeed = false;
    } catch (e) { S.pq = null; say(`Post-quantum receive did not load: ${said(e)}`, true); }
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
      await feeCheck(S.pq.registerCalldataPq(S.pqKeys.meta));
      const h = await ctx.sendTx({ to: SW.REGISTRY, data: S.pq.registerCalldataPq(S.pqKeys.meta), label: 'Register your post-quantum stealth meta-address' });
      await minedOf(h);
      S.regPq = 'same';
      say(`Registered under scheme 3. Senders who choose a post-quantum one-time address for ${short(S.regAddr)} now pay one only you can find. Transaction ${short(h, 8)}.`);
    } catch (e) { say(said(e), true); } finally { S.busy = ''; paint(); }
  }
  // what registering costs against what the wallet holds, before the wallet is asked: a wallet short of gas money would otherwise fail late, in a node's words.
  // A read that fails decides nothing: the wallet's own check still stands.
  async function feeCheck(data) {
    let need = null, bal = null;
    try {
      const [gas, price, b] = await Promise.all([ctx.rpc('eth_estimateGas', [{ from: S.regAddr, to: SW.REGISTRY, data }]), ctx.rpc('eth_gasPrice', []), ctx.rpc('eth_getBalance', [S.regAddr, 'latest'])]);
      need = (BigInt(gas) * 12n / 10n) * BigInt(price) * 2n; bal = BigInt(b);
    } catch { return; }
    if (bal < need) throw new Error(`Registering takes about ${fmtEth(need)} ETH in network fees, and ${short(S.regAddr)} holds ${fmtEth(bal)} ETH. Add a little ETH to it and try again.`);
  }
  // registered once the transaction is in a block: until then a sender who types the address is told it has no meta-address, or pays the one it had
  async function minedOf(h) {
    if (!ctx.waitTx) return;
    say(`Sent: transaction ${short(h, 8)}. Waiting for it to be in a block…`);
    await ctx.waitTx(h);
  }
  async function register() {
    if (S.busy) return;
    S.busy = 'register'; say('Checking the network fee…');
    try {
      await feeCheck(SR.registerCalldata(keys.meta));
      say('Confirm it in your wallet…');
      const h = await ctx.sendTx({ to: SW.REGISTRY, data: SR.registerCalldata(keys.meta), label: 'Register your stealth meta-address' });
      await minedOf(h);
      S.reg = 'same';
      say(`Registered. Senders who type ${short(S.regAddr)} now pay a one-time address. Transaction ${short(h, 8)}.`);
    } catch (e) { say(said(e), true); } finally { S.busy = ''; paint(); }
  }
  // `from`: a block to read from instead of where the last scan left off (the "scan again from the start" button gives the first block there could be a payment in).
  // The newest SR.SCAN_OVERLAP blocks are read again by the next scan: the page asks several nodes, so a scan's head and its logs can come from different ones.
  async function scan({ from: at = null } = {}) {
    if (S.busy) return;
    S.busy = 'scan'; S.progress = ''; say('Looking for payments to you…');
    try {
      const onProgress = (p) => { S.progress = `${Math.round(((p.at - p.from + 1) / Math.max(1, p.to - p.from + 1)) * 100)}%`; paint(); };
      let found = 0, failed = null;
      // each scheme reads from its own cursor: one that fails part way, or a background check that only knows scheme 1, never moves the other past blocks it has not read
      try {
        const r = await SR.scanAnnouncements({ rpcCall: logs, keys, from: at == null ? S.next : Number(at), onProgress, overlap: SR.SCAN_OVERLAP });
        found += merge(r.hits); S.next = r.next;
      } catch (e) { if (e?.hits) { found += merge(e.hits); S.next = e.next; } failed = e; }
      if (S.pq) {
        S.progress = ''; say('Looking for post-quantum payments to you…');
        try {
          const r3 = await S.pq.scanAnnouncementsPq({ rpcCall: logs, keys: S.pqKeys, from: at == null ? S.nextPq : Number(at), onProgress, overlap: SR.SCAN_OVERLAP });
          found += merge(r3.hits); S.nextPq = r3.next;
        } catch (e) { if (e?.hits) { found += merge(e.hits); S.nextPq = e.next; } failed = failed || e; }
      }
      save();
      if (failed) { say(`${said(failed)}. What was read is kept; scan again to go on.`, true); return; }
      await readHeld();
      say(found ? `${found} new payment${found === 1 ? '' : 's'} found.` : 'Nothing new.');
    } catch (e) {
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
  // what each one-time address holds NOW, from the chain: this is what the rows show and what they offer (an announcement is anyone's to write, so what it
  // says it paid names no amount here and decides no action)
  async function readHeld() {
    if (!S.hits.length) return;
    const rows = await SR.holdings(S.hits, { rpcCall: ctx.rpc, blocks: ctx.blocks }).catch(() => null);
    S.heldErr = !rows;
    for (const r of rows || []) S.held.set(r.address, r);
    if (rows?.some((r) => r.eth > 0n)) await readSendCost();
    paint();
    if (rows?.some((r) => r.tac > 0n)) await readTerms();
  }
  // what moving TAC costs right now (the leader's sweep fee and the chain's own), so a row below it says so instead of offering a move that would stop
  async function readTerms() {
    try {
      const q = await (await ctx.chainClient()).quote('shield', 1n);
      S.terms = { sweepFee: BigInt(q.sweepFee ?? 0n), minUnits: typeof q.minUnits === 'bigint' ? q.minUnits : 0n };
      paint();
    } catch { /* no quote: the move is offered, and its own check says what is missing */ }
  }
  // what sending ETH on from a one-time address keeps back for its own gas right now (sweepEthTx: 21,000 gas or a little more, at twice the base fee plus 0.1 gwei)
  async function readSendCost() {
    try { const b = await ctx.rpc('eth_getBlockByNumber', ['latest', false]); S.sendCost = 21_300n * (BigInt(b.baseFeePerGas) * 2n + 10n ** 8n); } catch { S.sendCost = null; }
    // what a deposit into the pool from a one-time address keeps back for its own gas (stealth-receive.js DEPOSIT_GAS, at twice the base fee plus the tip)
    S.depCost = S.sendCost != null ? (S.sendCost / 21_300n) * (SR.DEPOSIT_GAS ?? 600_000n) : null;
  }
  const moveMinimum = () => (S.terms ? SW.moveMinimumWei(S.terms.sweepFee, S.terms.minUnits) : null);
  // the key of one payment, only while the wallet it was paid to is the one that is open: a move takes the funds to the open wallet's own balance
  const hitOf = async (addr) => {
    if (SR.stealthKeys(ctx.walletPriv()).meta !== keys.meta) throw new Error('stealth: another Tacit wallet is open now. Nothing was moved. Close this and open Private receive again');
    const h = S.hits.find((x) => x.stealthAddress === addr);
    if (h.scheme !== 3) return { ...h, stealthPrivateKey: SR.oneTimeKey(keys, h.ephemeralPublicKey, h.stealthAddress) };
    if (!(await pqLoad())) throw new Error('stealth: post-quantum receive is off on this node, so this payment cannot be opened here');
    return { ...h, stealthPrivateKey: S.pq.oneTimeKeyPq(S.pqKeys, h) };
  };
  async function reshield(addr) {
    if (S.busy) return;
    S.busy = addr; S.act = 'tac'; say('Proving the shield on this device, then signing the permit with the one-time key…');
    let back = null;
    try {
      const client = await ctx.chainClient();
      const r = await SR.reshieldStealth({ client, rpcCall: ctx.rpc, hit: await hitOf(addr), back: async (units) => (back = await ctx.shieldBack(units)).back, onStatus: (t) => typeof t === 'string' && say(t) });
      // what reaches the balance is what the shield carries less the chain's own fee, which comes off in the block; the leader's sweep fee is paid on top, from the one-time address
      const lands = r.arrives != null ? `about ${fmt18(r.arrives * SW.TAC_UNIT)} TAC reaches` : `${fmt18(r.units * SW.TAC_UNIT)} TAC goes into`;
      const fees = r.chainFee != null ? ` The chain takes its own fee (${fmt18(r.chainFee * SW.TAC_UNIT)} TAC) from that, and the leader’s fee (${fmt18(r.fee)} TAC) is paid from the one-time address.` : ` The leader’s fee (${fmt18(r.fee)} TAC) is paid from the one-time address.`;
      say(`Handed to the leader: ${lands} your Tacit chain balance once its block lands.${fees} No ETH was needed.`);
      r.submitted.then(() => { ctx.toast?.('Moved into your Tacit chain balance'); readHeld(); }, (e) => { readHeld(); say(`${said(e)}. Scan again in a while: if the permit was not used, the TAC is still at the one-time address and can be moved again.`, true); });
    } catch (e) { back?.release?.(); say(said(e), true); } finally { S.busy = ''; paint(); }
  }
  // Into the private balance: the one-time address deposits into the ETH pay pool itself (proved on this device, its gas from the payment), to this
  // wallet's own note. No keeper and no minimum: what the gas leaves goes in.
  async function depositEth(addr) {
    if (S.busy) return;
    S.busy = addr; S.act = 'move'; say('Reading what this address can deposit…');
    try {
      const hit = await hitOf(addr), signer = SR.oneTimeSigner({ rpcCall: ctx.rpc, hit, chainId: ctx.chainId ?? 1 });
      // sized from the fee now; when the fee rose past what was kept back while it was proved (the signer refuses it, nothing sent), sized again once
      for (let tries = 0; ; tries++) {
        const room = await SR.depositRoom({ rpcCall: ctx.rpc, address: addr });
        if (room.amount <= 0n) { say(`Depositing it takes about ${fmtEth(room.fee)} ETH in network fees right now, more than it holds.`, true); return; }
        try {
          const h = await ctx.privateDeposit({ signer, amount: room.amount, onStep: (t) => say(`Moving ${fmtEth(room.amount)} ETH into your private balance: ${t}…`) });
          say(`Moved ${fmtEth(room.amount)} ETH into your private balance. Transaction ${short(h, 8)}.`);
          break;
        } catch (e) {
          if (!e?.poor || tries >= 1) throw e;
          say('The network fee went up while it was proved, so nothing was sent. Sizing it again for the fee now…');
        }
      }
      readHeld();
    } catch (e) { say(said(e), true); } finally { S.busy = ''; paint(); }
  }
  async function sendEth(addr) {
    if (S.busy) return;
    let to = String(S.dest[addr] || '').trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(to)) return say('Type the 0x address to send it to.', true);
    if (ctx.checkTo) try { to = ctx.checkTo(to); } catch (e) { return say(e.message, true); }      // a mistyped character, or a contract that is no one's account
    S.busy = addr; S.act = 'send'; say('Signing with the one-time key…');
    try {
      // signed for the chain the page is on (1: the TAC token and its leader are Ethereum's), not for the one a node says
      const tx = await SR.sweepEthTx({ rpcCall: ctx.rpc, hit: await hitOf(addr), to, chainId: ctx.chainId ?? 1 });
      const h = await ctx.sendRaw(tx.raw);
      say(`Sent ${fmtEth(tx.value)} ETH to ${short(to)}. Transaction ${short(h, 8)}.`);
      readHeld();
    } catch (e) { say(said(e), true); } finally { S.busy = ''; paint(); }
  }

  // A row says what its address holds now (S.held, read from the chain) and offers what that allows. What the announcement said it paid (its token and
  // amount are whatever the sender wrote, and anyone may announce to these keys) is not shown and decides nothing: a made-up "1,000,000 TAC" is no row, and an
  // announcement that got in first with other words cannot hide what the address holds.
  const isNothing = (held) => held && held.tac === 0n && held.owed === 0n && (held.eth === 0n || (S.sendCost != null && held.eth <= S.sendCost));
  const who = (h) => `${h.scheme === 3 ? '<span class="tag">post-quantum</span> ' : ''}<span class="mono" title="${esc(h.stealthAddress)}">${esc(short(h.stealthAddress))}</span>${h.tx ? ` <a href="${esc(ctx.txUrl?.(h.tx) || '#')}" target="_blank" rel="noopener">tx</a>` : ''}`;
  function row(h) {
    const held = S.held.get(h.stealthAddress), mine = S.busy === h.stealthAddress;
    if (!held) return `<li class="st-row"><div class="st-top"><b class="st-amt">${S.heldErr ? 'Not read' : 'Reading…'}</b><span class="st-who">${who(h)}</span></div><p class="note">${S.heldErr ? 'Could not read what this address holds. Scan again in a moment.' : 'Reading what this address holds…'}</p></li>`;
    const head = [], acts = [];
    // a button shows its own work and nothing else's: the row's others only stand still
    const btn = (cls, attr, act, idle, work) => `<button class="btn${cls}" type="button" ${attr}${S.busy ? ' disabled' : ''}${mine && S.act === act ? ' aria-busy="true"' : ''}>${mine && S.act === act ? work : idle}</button>`;
    if (held.owed > 0n) { head.push(`${fmt18(held.owed)} TAC`); acts.push('<p class="note">Landed, waiting for the leader to pay it out to the one-time address.</p>'); }
    if (held.tac > 0n) {
      head.push(`${fmt18(held.tac)} TAC`);
      const need = moveMinimum();
      acts.push(need != null && held.tac < need
        ? `<p class="note warn">Moving it takes at least ${SR.tacUp(need)} TAC at this address: the leader’s fee and the chain’s own fee come out of it. Fees follow Ethereum gas, so it may be movable later.</p>`
        : `${btn('', `data-reshield="${esc(h.stealthAddress)}"`, 'tac', 'Move into my Tacit chain balance', 'Moving…')}<p class="note mute">No ETH needed: the one-time key signs a permit and the leader takes its fee in TAC. The leader sees the one-time address and your Tacit account together.</p>`);
    }
    if (held.eth > 0n) {
      head.push(`${fmt18(held.eth, 6)} ETH`);
      if (S.sendCost != null && held.eth <= S.sendCost) acts.push(`<p class="note warn">Sending it on takes about ${fmtEth(S.sendCost)} ETH in network fees right now, more than it holds. Fees follow Ethereum gas, so it may be sendable later.</p>`);
      else {
        const fits = !!ctx.privateDeposit && !!SR.oneTimeSigner && S.depCost != null && held.eth > S.depCost + 10n ** 12n;
        if (ctx.privateDeposit && SR.oneTimeSigner && S.depCost != null && !fits) acts.push(`<p class="note mute">Moving it into your private balance takes about ${fmtEth(S.depCost)} ETH in network fees right now, about what it holds, so send it to an address.</p>`);
        if (fits) acts.push(`${btn('', `data-mineeth="${esc(h.stealthAddress)}"`, 'move', 'Move into my private ETH balance', 'Moving…')}<p class="note mute">This address deposits it into the pool itself, to your own private balance, where it is private again. The network fee, about ${fmtEth(S.depCost)} ETH now, comes out of it.</p>`);
        acts.push(`<div class="st-send"><label class="st-or" for="st-d-${esc(h.stealthAddress)}">${fits ? 'Or send it to an address' : 'Send it to an address'}</label><div class="st-send-row"><input class="addr" id="st-d-${esc(h.stealthAddress)}" type="text" placeholder="0x… address to send it to" autocomplete="off" spellcheck="false" autocapitalize="off" data-dest="${esc(h.stealthAddress)}" value="${esc(S.dest[h.stealthAddress] || '')}">${btn(' ghost', `data-sendeth="${esc(h.stealthAddress)}"`, 'send', 'Send', 'Sending…')}</div><p class="note warn">Sending it on links this one-time address to the one you type. A fresh address keeps it private.</p></div>`);
      }
    }
    return `<li class="st-row"><div class="st-top"><b class="st-amt">${esc(head.join(' and '))}</b><span class="st-who">${who(h)}</span></div>${acts.join('')}</li>`;
  }
  // an address with nothing left (moved on, or announced to these keys and never paid): kept out of the way, under one line
  const goneRow = (h) => { const e = S.held.get(h.stealthAddress)?.eth ?? 0n; return `<li class="st-row"><div>${who(h)}</div><p class="note">${e > 0n ? `Holds ${fmtEth(e)} ETH, less than sending it on costs right now (about ${fmtEth(S.sendCost)} ETH).` : 'Nothing left at this address.'}</p></li>`; };
  function list() {
    const live = S.hits.filter((h) => !isNothing(S.held.get(h.stealthAddress))), gone = S.hits.filter((h) => isNothing(S.held.get(h.stealthAddress)));
    return `${live.length ? `<ul class="st-list">${live.map(row).join('')}</ul>` : ''}${gone.length ? `<details class="st-gone"><summary>${gone.length} with nothing left to move, or too little to pay its own fee</summary><ul class="st-list">${gone.map(goneRow).join('')}</ul></details>` : ''}`;
  }
  function pqPart() {
    const r = S.regPq === 'same' ? `<p class="note">Registered under scheme 3 to <span class="mono">${esc(short(S.regAddr))}</span>.</p>`
      : S.regAddr ? `<p class="note">${S.regPq === 'other' ? `<span class="mono">${esc(short(S.regAddr))}</span> has another post-quantum meta-address registered. Registering replaces it.` : `Register it to <span class="mono">${esc(short(S.regAddr))}</span> so senders can choose a post-quantum one-time address for it.`}</p><button class="btn ghost" type="button" data-register-pq${S.busy ? ' disabled' : ''}${S.busy === 'registerPq' ? ' aria-busy="true"' : ''}>${S.busy === 'registerPq' ? 'Registering…' : 'Register post-quantum (one transaction, more gas: 1,250 bytes)'}</button>`
      : '';
    return `<h3>Post-quantum meta-address (ERC-8441 scheme 3)</h3>
      <p class="note mute">Hybrid ML-KEM-768 and secp256k1: someone who records announcements today and later breaks secp256k1 still cannot tell which payments are yours. Its keys come from your PQ ID (a passkey, or its 24 words), never from your Tacit key, so keep those safe: they restore it.</p>
      <p class="mono st-meta" id="st-meta-pq" title="${esc(S.pqKeys.st)}">${esc(short(S.pqKeys.st, 16))}</p>
      <button class="btn ghost" type="button" data-copy-pq>Copy</button>
      ${r}`;
  }
  const pqNeedPart = () => `<h3>Post-quantum meta-address (ERC-8441 scheme 3)</h3>
      <p class="note mute">A post-quantum one-time address needs a PQ ID: signing in with a passkey makes one, or turn one on in the Receive tab of the Tacit chain page. Its keys come from the PQ ID and never from your Tacit key, so a future quantum computer cannot rebuild them.</p>`;
  const CHECK = '<svg class="st-ck" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="currentColor"/><path d="M7 12.4l3.2 3.1L17 8.8" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function paint() {
    if (!root) return;
    const regBtn = S.busy === 'register' ? ' aria-busy="true"' : '';
    const reg = S.reg === 'same' ? `<div class="st-reg ok">${CHECK}<p>Registered to <span class="mono">${esc(short(S.regAddr))}</span>: senders can type that address.</p></div>`
      : S.regAddr ? `<div class="st-reg"><p>${S.reg === 'other' ? `<span class="mono">${esc(short(S.regAddr))}</span> has another meta-address registered. Registering replaces it.` : `Register it to <span class="mono">${esc(short(S.regAddr))}</span> so senders can type that address.`}</p><button class="btn ghost" type="button" data-register${S.busy ? ' disabled' : ''}${regBtn}>${S.busy === 'register' ? 'Registering…' : 'Register (one transaction, needs ETH)'}</button></div>`
      : '<p class="note mute">Connect an Ethereum wallet to register it to an address, or share the meta-address itself.</p>';
    const stShort = `${keys.st.slice(0, 16)}…${keys.st.slice(-6)}`;
    root.innerHTML = `
      <p class="st-lead">Get paid at a fresh address every time. Share one address, and each payment lands somewhere new that only your keys can find.</p>
      <details class="st-how"><summary>How it works</summary><p class="note how">${esc(PRIVACY_NOTE)}</p></details>
      <h3>Your one-time address</h3>
      <div class="st-addr"><span class="st-addr-v mono" title="Your stealth meta-address (ERC-5564)">${esc(stShort)}</span><button class="btn ghost" type="button" data-copy>Copy</button></div>
      <details class="st-full"><summary>Show the full address</summary><p class="mono st-meta" id="st-meta">${esc(keys.st)}</p></details>
      ${reg}
      ${S.pq ? pqPart() : S.pqNeed ? pqNeedPart() : ''}
      <h3>Payments to you</h3>
      <button class="btn st-scan" type="button" data-scan${S.busy ? ' disabled' : ''}${S.busy === 'scan' ? ' aria-busy="true"' : ''}>${S.busy === 'scan' ? `Scanning${S.progress ? ` ${S.progress}` : ''}…` : 'Scan for payments'}</button>
      <p class="st-sub">Read from block ${S.next.toLocaleString('en-US')} on. <button class="link" type="button" data-rescan${S.busy ? ' disabled' : ''}>Scan again from the start</button></p>
      <details class="st-about"><summary>How scanning works</summary><p class="note">The newest blocks are read again each time. Kept on this device: what was found and where to go on, no keys.</p></details>
      <p class="${S.bad ? 'note err' : 'status'}" id="st-note" aria-live="polite">${esc(S.note)}</p>
      ${S.hits.length ? list() : '<p class="st-empty">Nothing here yet. Payments to your address show up after you scan.</p>'}`;
    root.querySelector('[data-copy]')?.addEventListener('click', (e) => {
      globalThis.navigator?.clipboard?.writeText?.(keys.st); ctx.toast?.('Copied');
      const b = e.currentTarget; b.textContent = 'Copied'; b.classList.add('ok');
      setTimeout(() => { if (b.isConnected) { b.textContent = 'Copy'; b.classList.remove('ok'); } }, 1600);
    });
    root.querySelector('[data-register]')?.addEventListener('click', register);
    root.querySelector('[data-copy-pq]')?.addEventListener('click', () => { globalThis.navigator?.clipboard?.writeText?.(S.pqKeys.st); ctx.toast?.('Copied'); });
    root.querySelector('[data-register-pq]')?.addEventListener('click', registerPq);
    root.querySelector('[data-scan]')?.addEventListener('click', () => scan());
    root.querySelector('[data-rescan]')?.addEventListener('click', rescan);
    for (const b of root.querySelectorAll('[data-reshield]')) b.addEventListener('click', () => reshield(b.dataset.reshield));
    for (const b of root.querySelectorAll('[data-sendeth]')) b.addEventListener('click', () => sendEth(b.dataset.sendeth));
    for (const b of root.querySelectorAll('[data-mineeth]')) b.addEventListener('click', () => depositEth(b.dataset.mineeth));
    for (const i of root.querySelectorAll('[data-dest]')) i.addEventListener('input', (e) => { S.dest[i.dataset.dest] = e.target.value; });
  }
  const ready = pqLoad().then(() => paint());
  if (S.hits.length) readHeld();
  // reads the Announcer again from the first block a payment to this wallet could be in (what was found stays: a payment seen twice is one row)
  function rescan() { return scan({ from: Number(ctx.scanFrom ?? 0) }); }
  return { paint, registration, scan, rescan, register, registerPq, reshield, sendEth, depositEth, readHeld, ready, state: S, keys };
}
