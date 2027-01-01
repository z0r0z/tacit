import { makeBtcSession, short } from '/trade/btc-session.js?cb=c4e5583f';
import { overlay, esc } from '/trade/sheet.js?cb=dc9667e1';
import { signInSheet, pickWalletSheet } from '/trade/sign-in.js?cb=0ab4f3fe';
import { count } from '/metrics.js?cb=fed7ffe2';
import { notesAt } from '/trade/ext-notes.js?cb=4c76e786';

const MARKET_URL = '/btc-market.js', CSS_URL = '/trade/btc-market.css?cb=ddc90e20';
const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const TAC_ASSET = { id: TAC, title: 'TAC on Bitcoin', after: 'To sell TAC you hold on Ethereum, bridge it to Bitcoin first. <a href="/#bridge">Bridge →</a>' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Counted for TAC's own market only (a count with no one in it: what happened, not who), as the trade page counts what the sheet does: a lot checked, and a trade done.

// (`lean`: the page under the sheet already shows the price, the chart and the trades, so the sheet is the trade form and its book alone)
export function makeBitcoin({ notify = () => {}, onTraded = () => {}, onChange = () => {}, wallet = () => null, asset = TAC_ASSET, purpose = 'trade on Bitcoin', prefer = '', busy = null, lean = false } = {}) {
  const AID = asset.id;
  // (`busy()`: the page is in the middle of something the key is needed for, which counts as use: the key is not locked for want of a click meanwhile)
  const session = makeBtcSession({ busy, moved: (why) => { session.lock(); meState = null; ctl?.refresh?.({ soft: true }); notify(why); } });
  let main = null, host = null, ctl = null, meState = null, meTimer = 0, off = null;
  const changed = () => { try { onChange(); } catch { } };
  session.onChange(() => { if (!session.unlocked) meState = null; changed(); });

  function signIn() {
    const here = wallet(), btcFirst = prefer === 'btc' && session.btcSeen() && !session.known() && !here;
    return signInSheet(session, {
      pick: pickWalletSheet, first: btcFirst ? 'btc' : 'eth', here,
      why: `Sign in to ${purpose}. One signature or a passkey; nothing to back up. It stays open in your tacit.finance tabs until you close them, lock it, or leave the site idle for 30 minutes.`,
    });
  }
  function pickFor(k) {
    const here = wallet();
    return here?.uuid && (!k?.address || String(k.address).toLowerCase() === here.address.toLowerCase()) ? async () => here.uuid : pickWalletSheet;
  }
  function openWithPage() {
    const here = wallet();
    if (!here) throw new Error('Connect an Ethereum wallet on this page first.');
    return session.open.eth({ address: here.address }, pickFor({ address: here.address }));
  }
  let signing = null;
  function unlock() {
    return (signing ||= (async () => {
      await session.load();
      if (session.unlocked) return;
      await signIn();
      await refreshMe();
    })().finally(() => { signing = null; }));
  }

  function confirmDialog({ title = 'Confirm', body = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel', hideCancel = false } = {}) {
    return new Promise((resolve) => {
      let answered = false;
      const done = (v) => { if (!answered) { answered = true; resolve(v); } };
      const o = overlay({ title, top: true, onClose: () => done(false) });
      o.body.innerHTML = `<p style="white-space:pre-line;margin:0 0 16px">${esc(body)}</p><div class="bsheet-actions">${hideCancel ? '' : `<button class="btn ghost" type="button" data-no>${esc(cancelLabel)}</button>`}<button class="btn" type="button" data-yes>${esc(confirmLabel)}</button></div>`;
      o.body.querySelector('[data-yes]').onclick = () => { done(true); o.close(); };
      o.body.querySelector('[data-no]')?.addEventListener('click', () => { done(false); o.close(); });
    });
  }
  const fund = (opts) => { fundDialog(opts).catch(() => {}); };
  // Before a Bitcoin wallet outside Tacit is asked to send: its address is read for coins that may carry a Tacit note (trade/ext-notes.js). The wallet
  // picks its own coins and does not know Tacit, so with such a coin there it is not asked at all, and a read that cannot be made in full asks nothing either.
  async function noteSafe(x) {
    const from = x?.state?.address;
    let r;
    try { r = await notesAt(from); } catch (e) {
      throw Object.assign(new Error('The coins of your Bitcoin wallet could not be checked for TAC just now, so nothing was sent. Try again in a moment.'), { scanFailed: true, cause: e });
    }
    if (r.carriers.length) throw Object.assign(new Error('Your Bitcoin wallet holds TAC on some of its coins. Sending from it now could spend them as plain sats and lose the TAC, so nothing was sent.'), { carriers: r.carriers.length, from });
  }
  async function connectExt() {
    await session.load();
    return session.turn(async () => {
      const x = session.T.extWallet;
      if (!x.state) {
        const st = await x.connectDefault();
        if (!/^(bc1|[13])/i.test(String(st?.address || ''))) { x.state = null; throw new Error('Your Bitcoin wallet is on a test network. Switch it to mainnet.'); }
      }
      return x;
    });
  }
  async function fundDialog(opts) {
    const addr = session.address, lack = Number(opts?.sats) || 0, need = Number(opts?.need) || 0, fiat = typeof opts?.fiat === 'function' ? opts.fiat : () => '';
    const o = overlay({ title: 'Add sats', top: true });
    if (!addr) { o.body.innerHTML = '<p style="margin:0">Open your Tacit wallet first. The address belongs to the wallet you open.</p>'; return; }
    const send = lack > 0 ? Math.max(Math.ceil((lack + 1000) / 500) * 500, 5000) : 0;
    const connected = session.key?.mode === 'btc' && !!session.T?.extWallet?.state;
    const money = (n) => { const f = fiat(n); return `${n.toLocaleString('en-US')} sats${f ? ` (${f})` : ''}`; };
    const uri = `bitcoin:${addr}${send ? `?amount=${(send / 1e8).toFixed(8)}` : ''}`;
    o.body.innerHTML = `<p style="margin:0 0 12px">${send ? `Send about ${esc(money(send))}` : 'Send sats'} to your Tacit wallet’s Bitcoin address, from any Bitcoin wallet or exchange.${send && send > lack && lack > 0 ? ` That is the ${esc(lack.toLocaleString('en-US'))} sats this needs, with a little over in case the fee rises.` : ''}</p>
      ${send && (connected || session.btcSeen()) ? `<button class="btn" type="button" data-send>Send ${esc(money(send))} from ${connected && session.T.extWallet.state.provider === 'unisat' ? 'UniSat' : 'your Bitcoin wallet'}</button>` : ''}
      <div style="display:flex;flex-wrap:wrap;gap:14px;align-items:center;margin:14px 0 4px"><span data-qr style="flex:none;line-height:0"></span><p class="addr" style="margin:0;flex:1 1 160px;min-width:min(160px,100%)"><code>${esc(addr)}</code></p></div>
      <div class="bsheet-actions"><button class="btn ghost" type="button" data-copy>Copy address</button><a class="btn ghost" href="${esc(uri)}" data-open>Open in a wallet app</a></div>
      <p class="note" data-st role="status" style="margin:12px 0 0">Waiting for the sats to arrive…</p>`;
    const st = o.body.querySelector('[data-st]'), say = (t) => { st.textContent = t; };
    import('/qr.js?cb=7ca24213').then(({ qrSvg }) => { const q = o.body.querySelector('[data-qr]'); if (q && !o.closed) q.innerHTML = qrSvg(uri, 148, 'QR code of your Tacit wallet’s Bitcoin address'); }).catch(() => {});
    const c = o.body.querySelector('[data-copy]');
    c.onclick = () => navigator.clipboard?.writeText(addr).then(() => { c.textContent = 'Copied'; }, () => { c.textContent = 'Could not copy'; });
    const b = o.body.querySelector('[data-send]');
    let reads = 0;
    if (b) b.onclick = async () => {
      b.disabled = true; say('Confirm it in your wallet…');
      try {
        const x = connected ? session.T.extWallet : await connectExt();
        await noteSafe(x);
        await x.sendSats(addr, send);
        say('Sent. Waiting for Bitcoin to show it…'); reads = 0;
      } catch (e) {
        const m = e?.message || String(e);
        say(e?.carriers || e?.scanFailed ? m : /reject|cancel|denied|declin/i.test(m) ? 'Nothing was sent.' : `Could not send: ${m}`);
        b.disabled = false;
      }
    };
    const read = async () => { const u = await session.T.getUtxos(addr).catch(() => null); return Array.isArray(u) ? u.reduce((a, x) => a + (Number(x.value) > 546 ? Number(x.value) : 0), 0) : null; };
    let base = await read();
    // every 5 s for the first minute, then slower up to once a minute; no reads while the tab is hidden
    const until = Date.now() + 30 * 60e3;
    while (Date.now() < until && !o.closed) {
      await sleep(reads < 12 ? 5000 : Math.min(60e3, 10e3 * 2 ** Math.floor((reads - 12) / 3)));
      if (o.closed || globalThis.document?.hidden) continue;
      reads++;
      const now = await read();
      if (now == null) continue;
      if (base == null || now <= base) { base = base == null ? now : Math.min(base, now); continue; }
      const got = now - base; base = now;
      await refreshMe().catch(() => {});
      const have = meState?.sats ?? 0;
      if (!need || have >= need) { say(`Received ${got.toLocaleString('en-US')} sats.`); await sleep(900); o.close(); return; }
      say(`Received ${got.toLocaleString('en-US')} sats. About ${(need - have).toLocaleString('en-US')} more are needed.`);
    }
  }
  async function recovery(err) {
    const msg = err?.message || String(err || '');
    if (!/Commit tx broadcast|locked at|recovery record/.test(msg)) return;
    const m = /locked at ([0-9a-f]{64}):0/i.exec(msg);
    if (!m) { notify('The purchase stopped after its first transaction. The sats it holds can be recovered in the classic app, under Holdings.', 'error', 12000); return; }
    const v = /(?:Commit tx broadcast — |locked\s+)(\d+)\s*sats/i.exec(msg), sats = v ? Number(v[1]) : 0;
    const yes = await confirmDialog({
      title: 'Purchase stopped · sats recoverable',
      body: `The purchase stopped after its first transaction. The ${sats.toLocaleString('en-US')} sats it holds are not lost: one more transaction (small fee) returns them to your wallet. You can also recover them later in the classic app, under Holdings.`,
      confirmLabel: `Recover ${sats.toLocaleString('en-US')} sats now`, cancelLabel: 'Later',
    });
    if (!yes) return;
    try {
      if (!session.unlocked) await unlock();
      const r = await session.T.recoverPreauthCommit(m[1].toLowerCase());
      notify(`Recovered ${Number(r.recovered_sats).toLocaleString('en-US')} sats (sweep fee ${r.fee_sats} sats).`, 'success', 9000);
      await refreshMe(); ctl?.refresh?.({ soft: true });
    } catch (e) { notify(`Could not recover them: ${e?.message || e}. They stay recoverable in the classic app, under Holdings.`, 'error', 12000); }
  }

  const DUST = 546;
  const spendable = (utxos, holdings) => {
    const keep = new Set();
    if (holdings instanceof Map) {
      const add = (x) => { const t = x?.utxo?.txid || x?.txid, v = x?.utxo?.vout ?? x?.vout; if (t != null) keep.add(`${t}:${v}`); };
      for (const h of holdings.values()) for (const k of ['utxos', 'ghosts', 'inflated', 'pending', 'unverified']) for (const x of (h[k] || [])) add(x);
      for (const k of (holdings.unclassified || [])) keep.add(k);
    }
    return utxos.reduce((a, u) => a + (Number(u.value || 0) > DUST && !keep.has(`${u.txid}:${u.vout}`) ? Number(u.value) : 0), 0);
  };
  let meSeq = 0;
  async function refreshMe({ blank = false } = {}) {
    const seq = ++meSeq;
    if (!session.unlocked) { meState = null; changed(); return; }
    const T = session.T, my = session.key;
    if (meState?.pubHex !== my.pubHex) { meState = { pubHex: my.pubHex, h160: T.bytesToHex(T.hash160(T.wallet.pub)), unlocked: true, sats: null, assetBase: null, address: T.wallet.address() }; changed(); ctl?.refresh?.({ soft: true }); }
    const holdingsP = T.scanHoldings().catch(() => null);
    const utxos = await T.getUtxos(T.wallet.address()).catch(() => null);
    if (session.key !== my || seq !== meSeq) return;
    const raw = Array.isArray(utxos) ? utxos : null, kept = !blank && meState?.pubHex === my.pubHex ? meState.assetBase : null;
    meState = {
      pubHex: my.pubHex, h160: T.bytesToHex(T.hash160(T.wallet.pub)), unlocked: true,
      sats: raw ? spendable(raw, null) : null,
      assetBase: kept, assetNotes: !blank && meState?.pubHex === my.pubHex ? meState.assetNotes : undefined, address: T.wallet.address(), bridged: meState?.pubHex === my.pubHex ? meState.bridged : undefined,
    };
    changed(); ctl?.refresh?.({ soft: true });
    T.bridgedAtTaproot().then((b) => { if (session.key !== my || !meState || seq !== meSeq || b.count == null || meState.bridged === b.count) return; meState = { ...meState, bridged: b.count }; changed(); ctl?.refresh?.({ soft: true }); }).catch(() => {});
    holdingsP.then((holdings) => {
      if (session.key !== my || !meState || seq !== meSeq) return;
      const h = holdings instanceof Map ? holdings.get(AID) : null;
      meState = { ...meState, sats: raw && holdings instanceof Map ? spendable(raw, holdings) : meState.sats, assetBase: h && typeof h.balance === 'bigint' ? h.balance : (holdings ? 0n : kept), assetNotes: h && Array.isArray(h.utxos) ? h.utxos.map((x) => x.amount) : (holdings ? [] : meState.assetNotes) };
      changed(); ctl?.refresh?.({ soft: true });
    });
  }
  let opening = null;
  function openHere() {
    return (opening ||= (async () => {
      await session.load();
      if (!session.unlocked) await openWithPage();
      await refreshMe();
    })().finally(() => { opening = null; }));
  }

  async function buildCtx() {
    const T = session.T;
    if (typeof T._btcMarketCtx !== 'function') throw new Error('the wallet library served to this browser is older than the page: reload in a minute');
    await T._btcMarketCtx(AID).loadListings();
    const base = T._btcMarketCtx(AID);
    if (!base.asset()?.ticker || base.asset().ticker === '?') throw new Error('the market data did not load');
    const logo = (h) => (typeof h === 'string' ? h.replace('src="tac-logo.png"', 'src="/tac-logo.png"') : h);
    const tally = (name) => { if (AID === TAC) count(name); };
    const settled = (fn, kind) => async (...a) => { try { await fn?.(...a); tally(`btc_${kind}`); } finally { try { await refreshMe({ blank: true }); } catch { } onTraded({ kind, ...(a[0] || {}) }); } };
    return {
      ...base,
      mountEth: null, initialLane: 'btc', onLane: null,
      asset: () => { const a = base.asset(); return { ...a, iconHtml: logo(a.iconHtml), identityHtml: logo(a.identityHtml) }; },
      me: () => meState,
      friendlyError: (...a) => { const m = base.friendlyError?.(...a); return typeof m === 'string' ? m.replace('retry with the Swap tile or pick another row', 'try again or pick another row') : m; },
      unlock, feeRate: () => T.getFeeRate(), fundSats: (o) => fund({ fiat: (n) => { const px = Number(base.btcUsd?.() || 0); return px > 0 ? `$${((n / 1e8) * px).toFixed(2)}` : ''; }, ...(o || {}) }),
      confirm: confirmDialog,
      // what to do with TAC just bought: it is at the Tacit wallet's own Bitcoin address (the amount is hidden, the address is not) until it is shielded
      afterBuyNote: () => (AID === TAC ? '<p class="bm-q">The TAC is at your Bitcoin address: the amount is hidden, but anyone can see the address holds it. <a href="/tac/">Shield it to make it private →</a></p>' : ''),
      // the lot checks the sheet watches: begun, and how each ended (the listener is single, so a check the sheet is not watching is not counted)
      onLotCheck: base.onLotCheck ? (fn) => base.onLotCheck((e) => { if (e.phase === 'start') tally('lot_check_start'); else if (e.phase === 'end') tally(e.ok ? 'lot_check_pass' : 'lot_check_fail'); fn(e); }) : undefined,
      toast: (m, k, ms) => notify(m, k, ms),
      onError: (e) => { recovery(e).catch(() => {}); },
      goBack: () => main?.close(),
      onAct: () => {},
      after: { bought: settled(base.after.bought, 'bought'), sold: settled(base.after.sold, 'sold'), listed: settled(base.after.listed, 'listed') },
    };
  }

  function paintHead() {
    const head = main?.root.querySelector('.bsheet-head');
    if (!head) return;
    let who = head.querySelector('.who');
    if (!who) { who = document.createElement('span'); who.className = 'who'; head.insertBefore(who, head.querySelector('.x')); }
    who.innerHTML = session.unlocked ? `<span class="mute" title="The Bitcoin address of your Tacit wallet">${esc(short(session.address, 6))}</span><button class="linkbtn" type="button" data-lock>Lock</button>` : '';
    who.querySelector('[data-lock]')?.addEventListener('click', () => { session.lock(); meState = null; ctl?.refresh?.({ soft: true }); });
  }
  let cssP = null;
  const ensureCss = () => (cssP ||= new Promise((res) => {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = CSS_URL;
    l.onload = l.onerror = () => res(); document.head.append(l);
  }));
  function destroy() { try { ctl?.destroy?.(); } catch { } ctl = null; host = null; main = null; clearInterval(meTimer); off?.(); off = null; }
  async function open(prime = null) {
    if (main) { if (prime) await primeWhenReady(prime); return; }
    const mine = overlay({ title: asset.title, wide: true, onClose: () => { if (main === mine) destroy(); } });
    main = mine;
    const box = document.createElement('div'); box.className = lean ? 'bm-skin bm-lean' : 'bm-skin'; box.innerHTML = '<p class="note">Loading the Bitcoin market…</p>';
    mine.body.append(box); host = box;
    try {
      await Promise.all([session.load(), ensureCss()]);
      // a bridged token other than TAC is sold into bound bids (trade/bound.js), never by the atomic sales of the book below
      if (asset.bound) {
        const { mountBoundMarket } = await import('/trade/bound.js?cb=50564172');
        if (main !== mine) return;
        box.replaceChildren();
        ctl = mountBoundMarket(box, { T: session.T, asset: { id: AID, ticker: asset.ticker || 'tokens', decimals: asset.decimals ?? 8 }, unlock, notify });
        box.insertAdjacentHTML('beforeend', `<p class="note bm-after">${asset.after || ''}</p>`);
        paintHead();
        return;
      }
      const market = await import(MARKET_URL);
      if (main !== mine) return;
      await refreshMe();
      const ctx = await buildCtx();
      if (main !== mine) return;
      if (prime?.side) { ctx.initialSide = prime.side; ctx.initialType = prime.type; }
      box.replaceChildren();
      ctl = market.mountBtcMarket(box, ctx);
      meTimer = setInterval(() => { if (!document.hidden && session.unlocked) refreshMe().then(() => ctl?.refresh?.({ soft: true })).catch(() => {}); }, 45e3);
      off = session.onChange(() => { paintHead(); refreshMe().then(() => ctl?.refresh?.({ soft: true })).catch(() => {}); });
      box.insertAdjacentHTML('beforeend', `<p class="note bm-after">${asset.after}</p>`);
      paintHead();
      if (prime) await primeWhenReady(prime);
    } catch (e) {
      if (main === mine) box.innerHTML = `<p class="err">Could not load the Bitcoin market: ${esc(e?.message || e)}</p>`;
    }
  }
  async function bringIntoView(node) {
    const inView = () => { const r = node.getBoundingClientRect(), s = main?.root.getBoundingClientRect(); return !!s && node.isConnected && r.top >= s.top - 4 && r.bottom <= s.bottom + 4; };
    for (const wait of [0, 600, 1500, 3500]) {
      await sleep(wait);
      if (!main || !node.isConnected) return;
      if (!inView()) node.scrollIntoView({ block: 'start' });
    }
  }
  async function primeWhenReady(opts) {
    for (let i = 0, max = opts.focus === 'orders' ? 400 : 80; i < max; i++) {
      if (!main) return;
      if (!ctl) { await sleep(150); continue; }
      if (opts.focus === 'orders') { const o = host?.querySelector('[data-k="orders"]'); if (o && !o.hidden) { await bringIntoView(o); return; } }
      else if (ctl.state?.loadedOnce) { const set = opts.atUnit != null && opts.type === 'market' && ctl.primeAt ? ctl.primeAt(opts.side === 'sell' ? 'bid' : 'ask', opts.atUnit, opts.flag) : false; if (set === false) ctl.prime(opts); return; }
      await sleep(150);
    }
  }
  // What the sheet needs before it can draw, fetched ahead of the press that opens it (the wallet library is the slow part): nothing is asked of anyone and no key is touched.
  const warm = () => Promise.all([session.load(), ensureCss(), import(MARKET_URL)]).then(() => {}, () => {});
  return {
    open, warm, session, recovery, get isOpen() { return !!main; },
    openHere, refresh: refreshMe, fund, signIn: unlock,
    // A Bitcoin wallet in this browser (the one the key was opened with, or one connected now) pays `sats` to the Tacit wallet's own address, in one prompt
    // of its own: its coin choice is the wallet's, so a coin that carries an inscription or a rune is never spent by this page. -> { txid, wallet }
    canSendIn: () => !!(session.key?.mode === 'btc' || session.btcSeen()),
    async sendIn(sats) {
      const addr = session.address, n = Number(sats);
      if (!addr) throw new Error('Open your Tacit wallet first.');
      if (!Number.isSafeInteger(n) || n <= DUST) throw new Error('There is nothing to send.');
      const x = session.key?.mode === 'btc' && session.T?.extWallet?.state ? session.T.extWallet : await connectExt();
      await noteSafe(x);
      const txid = await x.sendSats(addr, n);
      return { txid: String(txid || '').toLowerCase(), wallet: x.state?.provider === 'unisat' ? 'UniSat' : 'your Bitcoin wallet' };
    },
    get me() { return meState; },
    lock(o) { session.lock(o); meState = null; ctl?.refresh?.({ soft: true }); changed(); },
  };
}
