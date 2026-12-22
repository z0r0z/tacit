// tacit.finance/farm: the TAC/ETH pool.
// The pool is the Precision pool's own form (trade/farm.js, as /trade/tac/ and /rewards/ mount it): ETH and TAC go into the pool, its shares land in the wallet, and season 2's
// points program pays the wallet for holding them, so nothing is staked and nothing is claimed. Figures are read as /assets/ and /rewards/ read them (trade/farm-read.js), so the
// APR is the same on each.
import { makeConnect } from '/trade/connect.js?cb=19feee56';
import { rpc, api, esc, usd, fmtUnits, parseUnits, $ } from '/trade/util.js?cb=9c8b4133';
import { nodeHealth } from '/trade/rpc.js';
import { batchReads } from '/trade/batch.js';
import { aprText, readPrecision, readSpot } from '/trade/farm-read.js?cb=fb6ec72f';
import { readLpS2, lpAprOf } from '/trade/lp-campaign.js?cb=22946704';

try { sessionStorage.removeItem('tacit-farm-back-v1'); } catch { /* the front page's way back to a farm: this page is where it goes, so it is spent */ }
const QUICK = ['0.05', '0.1', '0.5'];
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches, fine = matchMedia('(pointer: fine)').matches;
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage is a convenience */ } } };
const health = nodeHealth({ store: { getItem: store.get, setItem: store.set } });
const call = batchReads(({ to, data, from }) => rpc('eth_call', [{ to: to.toLowerCase(), data, ...(from ? { from: from.toLowerCase() } : {}) }, 'latest'], undefined, { health })
  .catch((e) => { throw e?.revert ? Object.assign(e, { code: 3 }) : e; }));
const txLink = (h) => `<a href="https://etherscan.io/tx/${h}" target="_blank" rel="noopener noreferrer">${h.slice(0, 10)}…${h.slice(-6)} ↗</a>`;
const note = $('#note'), said = (t) => { note.textContent = ''; setTimeout(() => { note.textContent = t; }, 30); };

let pubP = null, pubUi = null;
const connect = makeConnect({
  describe: 'Add TAC and ETH to the pool.',
  name: 'tacit farm', idle: 'Sign in',
  busy: () => !!pubUi?.busy(),
  say: (html, bad) => { const el = $('#farm-note'); el.innerHTML = html; el.classList.toggle('err', !!bad); },
  onChange: () => onWallet(),
});
const { wallet, W } = connect;

// ── the chef ──
const chef = $('#chef'), emo = $('#emo');
let moodTimer = 0, winkTimer = 0;
function react(mood, ms = 3200) {
  clearTimeout(moodTimer); clearTimeout(winkTimer);
  chef.classList.remove('wink');
  chef.dataset.mood = mood;
  emo.classList.remove('pop');
  emo.textContent = mood === 'up' ? '🤌' : '';
  if (emo.textContent) { void emo.offsetWidth; emo.classList.add('pop'); }
  const wink = () => { chef.classList.add('wink'); winkTimer = setTimeout(() => chef.classList.remove('wink'), 650); };
  if (mood === 'wink') wink(); else if (mood === 'up') winkTimer = setTimeout(wink, 1100);
  if (mood === 'idle') return;
  moodTimer = setTimeout(() => { chef.dataset.mood = 'idle'; emo.textContent = ''; }, ms);
}
chef.addEventListener('click', () => react('wink', 1400));

// TAC coins falling over the page, for a deposit that is in (the rewards page's, for a claim)
const COIN = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#0a0a0a"/><circle cx="16" cy="16" r="13" fill="none" stroke="#f4efe6" stroke-width="2.5"/><path d="M17.5 7L13 22.5Q13 25 18 24" fill="none" stroke="#f7931a" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 11L21 11" stroke="#f7931a" stroke-width="2.4" stroke-linecap="round"/></svg>')}`;
function confetti() {
  if (calm) return;
  $('#fx')?.remove();
  const cv = document.createElement('canvas'), w = innerWidth, h = innerHeight, dpr = Math.min(2, devicePixelRatio || 1);
  cv.id = 'fx'; cv.setAttribute('aria-hidden', 'true'); cv.width = w * dpr; cv.height = h * dpr;
  const n = Math.max(40, Math.min(150, Math.round(w / 9))), g = cv.getContext('2d'), img = new Image();
  g.scale(dpr, dpr);
  document.body.append(cv);
  const coins = Array.from({ length: n }, () => ({ x: Math.random() * w, y: -40 - Math.random() * h * 0.7, s: 18 + Math.random() * 18, vy: 190 + Math.random() * 230, sway: 16 + Math.random() * 38, ph: Math.random() * 6.28, spin: 3 + Math.random() * 5, a: Math.random() * 6.28 }));
  let last = performance.now();
  const t0 = last, frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    g.clearRect(0, 0, w, h);
    let live = 0;
    for (const c of coins) {
      c.y += c.vy * dt; c.vy += 90 * dt; c.a += c.spin * dt;
      if (c.y > h + 40) continue;
      live++;
      g.save();
      g.translate(c.x + Math.sin(c.ph + (now - t0) / 600) * c.sway, c.y); g.rotate(Math.sin(c.a) * 0.4); g.scale(Math.cos(c.a * 1.3), 1);
      g.drawImage(img, -c.s / 2, -c.s / 2, c.s, c.s);
      g.restore();
    }
    if (live && now - t0 < 9000 && cv.isConnected) requestAnimationFrame(frame); else cv.remove();
  };
  img.addEventListener('load', () => requestAnimationFrame(frame), { once: true });
  img.addEventListener('error', () => cv.remove(), { once: true });
  img.src = COIN;
}
const cheer = (words) => { react('up', 4200); confetti(); said(words); import('/reward-pop.js').then((m) => m.chime(), () => {}); };

// ── what is read: the pool, the prices, the points program's terms ──
const S = { pub: null, lp2: null, lpDone: false, px: {}, read: false, failed: false };
// The pool pays its providers in points for holding its shares (season 2's program), not through the staking farm: the APR is the program's.
function pool() {
  const f = { read: false, live: false, apr: null, perDay: 0, finish: 0 };
  if (S.pub) {
    const lp = S.lp2, on = !!lp?.enabled && Date.now() / 1000 < (Number(lp.endSec) || Infinity), eth = S.px?.ethUsd;
    const usdPool = eth ? (Number(S.pub.r0) + Number(S.pub.r1) * S.pub.tacEth) / 1e18 * eth : null;
    Object.assign(f, { read: true, live: on, apr: on && usdPool ? lpAprOf(lp, usdPool, S.pub.tacEth * eth, Date.now() / 1000) : null, perDay: on ? Number(lp.terms?.dailyWei || 0) / 1e18 : 0, finish: Number(lp?.endSec) || 0 });
  }
  return f;
}
let readTimer = 0;
async function readAll() {
  clearTimeout(readTimer);
  // a hidden or busy tab re-checks every 30 s without reading; coming back to the tab reads at once
  const tick = () => { if (!document.hidden && !pubUi?.busy()) readAll(); else readTimer = setTimeout(tick, 30e3); };
  readTimer = setTimeout(tick, 120e3);
  const facts = readPrecision(call).catch(() => null);
  const spot = readSpot((calls) => Promise.all(calls.map((c) => call(c).catch(() => null))));
  readLpS2().then((l) => { S.lpDone = true; if (l) S.lp2 = l; paint(); });   // lpDone: asked and answered (or failed), so a missing answer is told apart from a campaign that is off
  facts.then((f) => { if (f) { S.pub = f; paint(); } });
  Promise.all([facts, spot]).then(([f, px]) => {
    S.px = { ethUsd: px?.ethUsd ?? S.px.ethUsd ?? null, btcUsd: px?.btcUsd ?? S.px.btcUsd ?? null };            // a price that cannot be read now keeps the last good one
    S.read = true; S.failed = !f;
    paint();
    if (pubUi) mountPublic();                                                   // a read that failed, a balance since funded, a pool since moved
  });
}

// ── the head: what the pool pays now ──
function paint() {
  const f = pool();
  const unknown = S.lpDone && !S.lp2;                                           // the points service gave no terms: the campaign's state is not known, so say that, not that it is off
  $('#k-kind').textContent = unknown ? 'Reward terms unavailable' : f.read && !f.live ? 'Between reward periods' : 'Hold the shares, earn points';
  $('#k-apr').textContent = f.apr == null ? (f.read ? '—' : '') : aprText(f.apr);
  const fn = $('#farm-note');
  if (S.failed) fn.textContent = 'The pool could not be read. Trying again shortly.';
  else if (!fn.classList.contains('err')) fn.textContent = '';
  pubUi?.paint();
}

// ── the form: the Precision pool's own, with amounts a press away under its ETH field ──
function mountPublic() {
  if (pubUi && !pubUi.busy() && pubUi.stale()) pubUi.refresh();                  // a read that failed, a balance since funded, a pool since moved
  return pubP ||= Promise.all([import('/trade/farm.js?cb=24f0dba5'), import('/evm-trade-venues.js?cb=59ea4223')]).then(([{ mountFarm }, E]) => {
    const ethCall = (to, data, block = 'latest', o = {}) => rpc('eth_call', [{ to, data, ...(o.from ? { from: o.from } : {}), ...(o.value ? { value: `0x${BigInt(o.value).toString(16)}` } : {}) }, block]);
    const batch = async (calls) => E._internal.decAggregate3(await ethCall(E.MULTICALL3, E._internal.encAggregate3(calls)), calls.length);
    const host = $('#farm-host');
    const done = (what) => {
      // a deposit that went in is cheered; a withdrawal or a claim gets a nod
      if (what === 'deposit') cheer('In the farm'); else { react('up', 2600); said('Farm updated'); }
      readPrecision(call).then((x) => { if (x) { S.pub = x; paint(); } }, () => {});
    };
    pubUi = mountFarm(host, { ethCall, batch, rpc, api, wallet, W, connect: () => connect.connect(), fmtUnits, parseUnits, esc, usd, ethUsd: () => S.px.ethUsd || 0, txLink, onDone: done, refarm: true, buyTac: '/#card=swap:ether:tac&amp;back=tac-eth' });
    $('#fm-eth .amt', host)?.after(quickRow($('#fm-amt', host)));
    if (fine) setTimeout(() => $('#fm-amt')?.focus({ preventScroll: true }), 60);
    return pubUi;
  }).catch((e) => { pubP = null; $('#farm-host').innerHTML = '<p class="note err">The farm could not be loaded. <a href="/rewards/#farm">Open it on the rewards page</a>.</p>'; console.warn('farm:', e?.message || e); });
}

// a field's amounts a press away: each writes the field and lets the form hear it as typing
function quickRow(input) {
  const row = document.createElement('div');
  row.className = 'quick'; row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Amounts');
  row.innerHTML = QUICK.map((v) => `<button type="button" data-q="${v}">${v}<small>ETH</small></button>`).join('');
  row.addEventListener('click', (e) => {
    const b = e.target.closest('[data-q]');
    if (!b || input.disabled) return;
    input.value = b.dataset.q;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (fine) input.focus({ preventScroll: true });
  });
  return row;
}

function onWallet() {
  const fn = $('#farm-note'); fn.textContent = ''; fn.classList.remove('err');
  pubUi?.refresh();                                                              // the form reads the wallet it is told of
}

// this page is the one pool: a link to it keeps its #tac-eth, and any other address is cleared
const tidy = () => { if (location.hash && location.hash !== '#tac-eth') history.replaceState(null, '', location.pathname + location.search); };
tidy();
addEventListener('hashchange', tidy);
// Escape leaves a field being typed in
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.querySelector('.bsheet') && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName || '')) document.activeElement.blur();
});
said('TAC / ETH farm');
mountPublic();
paint();
readAll();
addEventListener('visibilitychange', () => { if (!document.hidden && !pubUi?.busy() && S.read) readAll(); });
