// The Pool view of the swap page's Bitcoin lane (swap/bitcoin.js): the tETH and TAC pool on Bitcoin, named, with what it holds, its price, the share the
// key has in it, a way into a swap, and a form that puts both tokens in. The lane gives this view its tacit.js, its key's balances and its wallet prompts
// (`ctx`); nothing here builds or signs a transaction: tacit.js does (bitcoinPoolAdd). Taking liquidity out needs a proof and stays in the classic app.
import { esc, fmtUnits, parseUnits, plain } from '/trade/util.js?cb=9c8b4133';

const TETH = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34', TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const TOKENS = { [TETH]: { sym: 'tETH', icon: 'teth', dec: 8 }, [TAC]: { sym: 'TAC', icon: 'tac', dec: 8 } };
const MEMPOOL = 'https://mempool.space';
const ADDS_KEY = 'tacit-btc-pool-adds-v1', ADDS_KEEP = 5;
// The add form is off until the first add has gone through the pool's own checks on mainnet (none has yet): a key can switch it on for itself by
// setting this to '1' in this browser's storage, so the first one is made by its owner with what they choose to put in.
export const ADD_FLAG = 'tacit-btc-pool-add-v1';
export const ADD_ON = false;
export const addEnabled = () => { if (ADD_ON) return true; try { return localStorage.getItem(ADD_FLAG) === '1'; } catch { return false; } };

const tidy = (s) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const fmt = (v, aid, max = 8) => tidy(fmtUnits(v, TOKENS[aid].dec, max));
const sym = (aid) => TOKENS[aid].sym;

// ── the arithmetic (the pool's own: the share an add mints is floor(min(a·S/Ra, b·S/Rb)), and the pool refuses an add that declares any other) ──
const ceilDiv = (n, d) => (n + d - 1n) / d;
export const sharesFor = (da, db, ra, rb, supply) => { const a = (da * supply) / ra, b = (db * supply) / rb; return a < b ? a : b; };
// What it takes to put in `amount` of one side (`side` 'a' or 'b'): the other side at the pool's price, rounded up so the share is the one the amount buys
export function addPlan({ ra, rb, supply, side, amount }) {
  if (!(ra > 0n && rb > 0n && supply > 0n) || !(amount > 0n)) return null;
  const da = side === 'a' ? amount : ceilDiv(amount * ra, rb), db = side === 'a' ? ceilDiv(amount * rb, ra) : amount;
  const shares = sharesFor(da, db, ra, rb, supply);
  return { da, db, shares, total: supply + shares, bps: shares > 0n ? Number((shares * 10000n) / (supply + shares)) : 0 };
}
// The most that both balances can put in, as a plan: whichever side runs out first sets it
export function addMax({ ra, rb, supply, ba, bb }) {
  if (!(ba > 0n && bb > 0n) || !(ra > 0n && rb > 0n)) return null;
  let a = (bb * ra) / rb; if (a > ba) a = ba;
  for (let i = 0; i < 4 && a > 0n; i++, a--) { const p = addPlan({ ra, rb, supply, side: 'a', amount: a }); if (p && p.da <= ba && p.db <= bb) return p; }
  return null;
}
// A share as a percentage: two decimals, never a rounded-up 0.00
export const pctText = (bps) => (bps <= 0 ? '0%' : bps < 1 ? '<0.01%' : `${(bps / 100).toFixed(bps < 100 ? 2 : 1)}%`);
export const inPool = (shares, supply) => (supply > 0n ? Number((shares * 10000n) / supply) : 0);

function loadAdds() {
  try {
    return (JSON.parse(localStorage.getItem(ADDS_KEY) || '[]') || []).filter((s) => /^[0-9a-f]{64}$/.test(s?.txid) && /^\d+$/.test(String(s.da)) && /^\d+$/.test(String(s.db)) && Number.isFinite(s.at)).slice(0, ADDS_KEEP);
  } catch { return []; }
}
const saveAdds = (xs) => { try { localStorage.setItem(ADDS_KEY, JSON.stringify(xs.slice(0, ADDS_KEEP))); } catch { /* storage is a convenience */ } };
const ageText = (t) => { const m = Math.floor((Date.now() - t) / 60e3); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`; };

// `ctx`: T() the tacit.js module (or null), unlocked(), unlock(), fund(), bal(aid) (BigInt or undefined), sats() (number or null), notes() (the bridged notes at
// the Taproot address), refresh() (the lane reads the key again), say(text) (the lane's line), price(px) (the lane's price text), swap() (to the Swap view)
export function makePoolView({ host, ctx }) {
  const P = { pool: null, noPool: false, pos: null, amt: { a: '', b: '' }, last: 'a', need: null, adds: loadAdds(), busy: false, line: '', cls: '', open: false, readAt: 0, posAt: 0, loading: null };
  let timer = 0, poll = 0;
  const $ = (id) => host.querySelector(`#${id}`);
  const T = () => ctx.T();

  host.insertAdjacentHTML('beforeend', `
    <div class="pool" id="b-pool" hidden>
      <div class="fh pl-h"><span class="pl-t"><svg class="tk" aria-hidden="true"><use href="#tk-teth"/></svg><svg class="tk pl-2" aria-hidden="true"><use href="#tk-tac"/></svg>tETH / TAC</span><span class="where"><svg class="tk xs" aria-hidden="true"><use href="#c-btc"/></svg>Bitcoin</span></div>
      <p class="note pl-n">The pool behind swaps on Bitcoin. Each swap pays its fee to whoever has put tokens in, in proportion to their share.</p>
      <dl class="rcpt" id="pl-stats"></dl>
      <div class="pl-pos" id="pl-pos" hidden></div>
      <div class="brd" id="pl-brd" hidden></div>
      <div class="pl-a" id="pl-addbox">
        <div class="lbl sep"><span>Add liquidity</span></div>
        <p class="note pl-an">Both go in at the pool’s price, and you get a share of the pool. If a swap settles first, the price moves and the pool passes on the add.</p>
        <div class="f" id="pl-fa"><div class="fh"><span id="pl-la"></span><span id="pl-ba" class="num"></span></div><div class="fm"><input class="amt" id="pl-amt-a" inputmode="decimal" placeholder="0" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" aria-label="tETH to put in"><span class="coin" id="pl-ca"></span></div></div>
        <div class="mid"></div>
        <div class="f" id="pl-fb"><div class="fh"><span id="pl-lb"></span><span id="pl-bb" class="num"></span></div><div class="fm"><input class="amt" id="pl-amt-b" inputmode="decimal" placeholder="0" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" aria-label="TAC to put in"><span class="coin" id="pl-cb"></span></div><div class="ff"><span></span><span class="quick" id="pl-quick"></span></div></div>
        <dl class="rcpt" id="pl-rcpt" hidden></dl>
        <div class="act"><button class="go" id="pl-go" type="button" disabled>Open your Tacit wallet</button><p class="q" id="pl-q" role="status"></p></div>
        <div class="snt" id="pl-sent" hidden></div>
      </div>
      <p class="note" id="pl-off" hidden>Adding liquidity from here opens soon. Until then, a swap on the Swap view trades against this pool.</p>
      <div class="pl-go"><button class="link" type="button" data-view="swap">Swap in this pool →</button></div>
    </div>`);

  const say = (h, cls = '') => { P.line = h; P.cls = cls; const q = $('pl-q'); q.className = `q${cls ? ` ${cls}` : ''}`; q.innerHTML = h; };
  const poolOf = () => (P.pool ? { ra: P.pool.assetA === TETH ? P.pool.reserveA : P.pool.reserveB, rb: P.pool.assetA === TETH ? P.pool.reserveB : P.pool.reserveA } : null);
  // the plan for what is typed, in tETH and TAC (the pool's own order is mapped when it is sent)
  function plan() {
    const p = poolOf(); if (!p || !P.pool) return null;
    const side = P.last, v = parseUnits(P.amt[side], 8);
    if (!v || v <= 0n) return null;
    const r = addPlan({ ra: p.ra, rb: p.rb, supply: P.pool.supply, side, amount: v });
    return r;
  }

  async function read() {
    if (!T()) return;
    if (P.loading) return P.loading;
    P.loading = (async () => {
      try {
        const p = await T().bitcoinPoolRead({ assetA: TETH, assetB: TAC });
        P.pool = p; P.noPool = !p; P.readAt = Date.now();
      } catch { /* the lane's own pool read says if the page cannot reach the worker */ }
      finally { P.loading = null; }
      paint();
    })();
    return P.loading;
  }
  async function readPos() {
    if (!T() || !ctx.unlocked() || Date.now() - P.posAt < 20e3) return;
    P.posAt = Date.now();
    try { P.pos = (await T().bitcoinPoolPositions()).find((x) => P.pool && x.poolId === P.pool.poolId) || null; } catch { P.posAt = 0; }
    paint();
  }
  async function readNeed() { try { P.need = await T().bitcoinPoolFundsNeeded(); } catch { /* the gate falls back to the swap's figure */ } paint(); }

  // what the add can do now, as the button says it
  function gate() {
    const pl = plan(), ba = ctx.bal(TETH), bb = ctx.bal(TAC);
    if (P.busy) return { label: 'Adding…', off: true };
    if (!T() || !P.pool && !P.noPool) return { label: 'Loading…', off: true };
    if (P.noPool) return { label: 'No pool yet', off: true };
    if (!ctx.unlocked()) return { label: 'Open your Tacit wallet', act: 'unlock' };
    const need = (aid) => ctx.notes().find((n) => n.aid === aid && n.amount != null && n.confirmed);
    const short = [TETH, TAC].find((aid) => { const b = ctx.bal(aid); return b != null && (b === 0n || (pl && (aid === TETH ? pl.da : pl.db) > b)) && need(aid); });
    if (short) return { label: `Move your bridged ${sym(short)} first`, act: 'move', aid: short };
    if (!P.amt.a && !P.amt.b) return { label: 'Enter an amount', off: true };
    if (!pl) return { label: 'Enter a valid amount', off: true };
    if (pl.shares <= 0n) return { label: 'Too small', off: true };
    if (ba != null && pl.da > ba) return { label: `Not enough tETH on Bitcoin`, off: true };
    if (bb != null && pl.db > bb) return { label: `Not enough TAC on Bitcoin`, off: true };
    const sats = ctx.sats(), want = P.need ?? ctx.swapNeed();
    if (sats != null && want != null && sats < want) return { label: 'Add sats for the Bitcoin fees', act: 'fund' };
    if (P.pool.pending > 0) return { label: 'A swap is settling', off: true };
    return { label: 'Add liquidity', act: 'add' };
  }

  function paint() {
    if (!P.open) return;
    const pool = P.pool, on = addEnabled();
    $('pl-addbox').hidden = !on; $('pl-off').hidden = on;
    const stats = $('pl-stats');
    if (!pool) { stats.hidden = !P.noPool; stats.innerHTML = P.noPool ? '<div><dt>Pool</dt><dd>None yet for tETH and TAC</dd></div>' : ''; $('pl-pos').hidden = true; }
    else {
      const ra = poolOf(), tethR = ra.ra, tacR = ra.rb;
      const px = Number(tacR) / Number(tethR || 1n);                       // TAC per tETH
      stats.hidden = false;
      stats.innerHTML = [
        ['Holds', `${fmt(tethR, TETH)} tETH · ${fmt(tacR, TAC)} TAC`, ''],
        ['tETH price', `≈ ${ctx.price(px)} TAC`, ''],
        ['TAC price', `≈ ${ctx.price(1 / px)} tETH`, ''],
        ['Swap fee', `${(pool.feeBps / 100).toFixed(2)}%, paid to the pool`, ''],
        ...(pool.lastSwapHeight ? [['Last swap', `block ${pool.lastSwapHeight.toLocaleString('en-US')}`, '']] : [['Last swap', 'none yet', '']]),
        ...(pool.pending ? [['In flight', `${pool.pending} swap${pool.pending > 1 ? 's' : ''} settling`, 'warn']] : []),
      ].map(([k, v, c]) => `<div><dt>${esc(k)}</dt><dd${c ? ` class="${c}"` : ''}>${esc(v)}</dd></div>`).join('');
      const pos = P.pos, box = $('pl-pos');
      if (pos && pos.shares > 0n) {
        box.hidden = false;
        const worth = pos.worth ? `about ${fmt(pos.worth[pool.assetA === TETH ? 'deltaA' : 'deltaB'], TETH)} tETH and ${fmt(pos.worth[pool.assetA === TETH ? 'deltaB' : 'deltaA'], TAC)} TAC` : '';
        box.innerHTML = `<div class="lbl sep"><span>Your liquidity</span></div><div class="kv"><span><b class="num">${pctText(inPool(pos.shares, pos.total))}</b> of the pool${worth ? `, ${esc(worth)}` : ''}.</span></div><p class="note">Taking it out needs a proof, which the <a href="/classic.html#tab=pool">classic app</a> makes for now.</p>`;
      } else if (!ctx.unlocked()) { box.hidden = false; box.innerHTML = '<p class="note"><button class="link" type="button" data-punlock>Open your Tacit wallet</button> to see your share of the pool.</p>'; }
      else box.hidden = true;
    }
    // the add form
    if (on) {
      $('pl-la').textContent = 'tETH'; $('pl-lb').textContent = 'TAC';
      $('pl-ca').innerHTML = `<svg class="tk" aria-hidden="true"><use href="#tk-teth"/></svg>tETH`; $('pl-cb').innerHTML = `<svg class="tk" aria-hidden="true"><use href="#tk-tac"/></svg>TAC`;
      const ba = ctx.bal(TETH), bb = ctx.bal(TAC), un = ctx.unlocked();
      $('pl-ba').textContent = !un ? '' : ba == null ? 'Reading your balance…' : `Balance ${fmt(ba, TETH)} tETH`;
      $('pl-bb').textContent = !un ? '' : bb == null ? 'Reading your balance…' : `Balance ${fmt(bb, TAC)} TAC`;
      $('pl-quick').innerHTML = ba > 0n && bb > 0n ? '<button type="button" data-pmax>Max</button>' : '';
      const pl = plan(), rc = $('pl-rcpt');
      if (pl && pool) {
        rc.hidden = false;
        rc.innerHTML = [
          ['You put in', `${fmt(pl.da, TETH)} tETH + ${fmt(pl.db, TAC)} TAC`, ''],
          ['You get', `${pl.shares.toLocaleString('en-US')} of the pool’s ${pl.total.toLocaleString('en-US')} shares`, ''],
          ['Your share', pctText(pl.bps), ''],
          ['Settles', 'in the next Bitcoin block', ''],
        ].map(([k, v, c]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
      } else rc.hidden = true;
      // holding only one side: the way to the other
      const one = un && ba != null && bb != null && (ba === 0n) !== (bb === 0n);
      if (one && !P.line) say(`Adding takes both tokens at the pool’s price. You hold only ${ba === 0n ? 'TAC' : 'tETH'}: <button class="link" type="button" data-view="swap">swap part of it for ${ba === 0n ? 'tETH' : 'TAC'}</button> first.`);
      const g = gate(), go = $('pl-go');
      go.textContent = g.label; go.disabled = !!g.off; go.dataset.act = g.act || ''; go.dataset.aid = g.aid || '';
    }
    paintSent();
  }

  function paintSent() {
    const box = $('pl-sent'); box.hidden = !P.adds.length;
    box.innerHTML = P.adds.map((s, i) => {
      const link = `<a href="${MEMPOOL}/tx/${esc(s.txid)}" target="_blank" rel="noopener noreferrer">${esc(s.txid.slice(0, 10))}…↗</a>`;
      const added = s.state === 'added';
      return `<div class="${added ? 'ok' : 'wait'}"><span><i class="dot" aria-hidden="true"></i><b>${added ? 'In the pool' : 'Waiting for a Bitcoin block'}</b></span><span>${link}${added ? ` <button class="link" type="button" data-pdismiss="${i}" aria-label="Dismiss">×</button>` : ''}</span><span class="what">${esc(fmt(BigInt(s.da), TETH))} tETH + ${esc(fmt(BigInt(s.db), TAC))} TAC${added ? '' : ' (about)'}</span><small>${added ? 'Your share shows above once Bitcoin confirms it.' : `Sent ${ageText(s.at)}. The pool takes it in the next block it settles in.`}</small></div>`;
    }).join('');
  }
  async function follow(wait = 15e3) {
    clearTimeout(poll);
    if (!P.open || !T() || !P.adds.some((s) => s.state !== 'added')) return;
    poll = setTimeout(async () => {
      if (!document.hidden) {
        for (const s of P.adds.filter((x) => x.state !== 'added')) { try { if ((await T().bitcoinPoolOpState(s.txid)).state === 'added') { s.state = 'added'; ctx.notify('Liquidity added'); P.posAt = 0; read(); readPos(); ctx.refresh(); } } catch { /* asked again */ } }
        saveAdds(P.adds); paintSent();
      }
      follow();
    }, wait);
  }

  // ── actions ──
  async function add() {
    const pl = plan(); if (!pl || P.busy || !P.pool) return;
    const aIsTeth = P.pool.assetA === TETH, deltaA = aIsTeth ? pl.da : pl.db, deltaB = aIsTeth ? pl.db : pl.da;
    P.busy = true; say('Checking the pool…'); paint();
    const stage = { check: 'Checking the pool…', 'carve:assetA': 'Cutting the exact amount of the first token…', 'carve:assetB': 'Cutting the exact amount of the second token…', 'shares:kernel-sigs': 'Signing the add…', 'tx:commit:build': 'Building the transactions…', 'tx:commit:broadcast': 'Sending the fee transaction…', 'tx:reveal:broadcast': 'Sending the add…' };
    try {
      const r = await T().bitcoinPoolAdd({ poolId: P.pool.poolId, deltaA, deltaB, onProgress: (s) => { if (stage[s]) say(stage[s]); } });
      P.adds = [{ txid: r.revealTxid, da: String(pl.da), db: String(pl.db), shares: String(r.shares), at: Date.now(), state: 'waiting' }, ...P.adds].slice(0, ADDS_KEEP);
      saveAdds(P.adds);
      P.amt = { a: '', b: '' }; $('pl-amt-a').value = ''; $('pl-amt-b').value = '';
      say(''); follow(1e3);
    } catch (e) { say(esc(e?.message || e), 'err'); }
    finally { P.busy = false; P.posAt = 0; paint(); ctx.refresh(); read(); }
  }
  function typed(side, v) {
    P.last = side; P.amt[side] = v; P.line && P.cls === 'err' && say('');
    const p = poolOf(), other = side === 'a' ? 'b' : 'a';
    const n = parseUnits(v, 8);
    if (p && P.pool && n && n > 0n) {
      const r = addPlan({ ra: p.ra, rb: p.rb, supply: P.pool.supply, side, amount: n });
      P.amt[other] = r ? tidy(plain(side === 'a' ? r.db : r.da, 8)) : '';
    } else P.amt[other] = '';
    $(`pl-amt-${other}`).value = P.amt[other];
    if (P.line && !P.busy && P.cls !== 'err') say('');
    paint();
  }

  host.addEventListener('input', (e) => { if (e.target.id === 'pl-amt-a') typed('a', e.target.value.trim()); else if (e.target.id === 'pl-amt-b') typed('b', e.target.value.trim()); });
  host.addEventListener('keydown', (e) => { if (e.key === 'Enter' && /^pl-amt-/.test(e.target.id || '') && !$('pl-go').disabled) $('pl-go').click(); });
  host.addEventListener('click', (e) => {
    const t = e.target;
    if (!t.closest('#b-pool')) return;
    const v = t.closest('#b-pool [data-view]'); if (v) { ctx.swap(); return; }
    const dm = t.closest('[data-pdismiss]'); if (dm) { P.adds.splice(Number(dm.dataset.pdismiss), 1); saveAdds(P.adds); paintSent(); return; }
    if (t.closest('[data-punlock]')) { ctx.unlock().then(() => { read(); readPos(); readNeed(); }); return; }
    if (t.closest('[data-pmax]')) {
      const p = poolOf(), m = p && P.pool ? addMax({ ...p, supply: P.pool.supply, ba: ctx.bal(TETH) ?? 0n, bb: ctx.bal(TAC) ?? 0n }) : null;
      if (m) { $('pl-amt-a').value = tidy(plain(m.da, 8)); typed('a', $('pl-amt-a').value); }
      return;
    }
    if (t.closest('#pl-go')) { const a = $('pl-go').dataset.act; if (a === 'unlock') ctx.unlock().then(() => { read(); readPos(); readNeed(); }); else if (a === 'fund') ctx.fund(); else if (a === 'move') ctx.move($('pl-go').dataset.aid); else if (a === 'add') add(); }
  });

  return {
    show() {
      P.open = true; $('b-pool').hidden = false; paint();
      read().then(() => { readPos(); readNeed(); follow(1e3); });
      clearInterval(timer);
      timer = setInterval(() => { if (!document.hidden && P.open) { read(); readPos(); } }, 45e3);
    },
    hide() { P.open = false; $('b-pool').hidden = true; clearInterval(timer); clearTimeout(poll); },
    // the lane read the key again: the form's balances and the gate are drawn afresh
    touch() { if (P.open) { P.posAt = 0; paint(); readPos(); } },
    say,
    get adding() { return P.busy; },
  };
}
