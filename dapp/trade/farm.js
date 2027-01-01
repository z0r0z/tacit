import { day, group } from '/trade/fmt.js?cb=5c0001b1';
import { readLpS2, lpAprOf, lpPerUsd, POINTS_S2 } from '/trade/lp-campaign.js?cb=22946704';

// The TAC/ETH Precision pool, with no farm contract between a liquidity provider and the pool: ETH and TAC go into the pool itself, the pool's own shares land in the wallet,
// and the points program pays the wallet for holding them (by the lowest balance held in a UTC day), so there is nothing to stake and nothing to claim from a contract.
// The old farm is only ever read, so what is still staked in it can be withdrawn and claimed.
const POOL = '0x0155358241411dB868BA714aE7c83A27087e3D6E', FARM = '0x0000003bF4BA0B21f5e0d35119b337F4d4CF82E0', LENS = '0x000000956bf20A41C54BaE4a4b6F5C8A166DAB4E';
const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', MC3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const SEL = {
  reserve0: '0x443cb4bc', reserve1: '0x5a76f25e', totalSupply: '0x18160ddd', sqrtPrice: '0x2af1f249', balanceOf: '0x70a08231', allowance: '0xdd62ed3e', timestamp: '0x0f28c97d',
  staked: '0x98807d84', earned: '0x008cc262', previewAdd: '0xe03ec807', addLiquidityExact: '0xcc0025e4', removeLiquidity: '0xe39b0eb5', approve: '0x095ea7b3',
  claim: '0x4e71d92d', exitAndRemove: '0xbccbe38a', previewZap: '0xe7cddab0', zapETH: '0x8703a0d8', unstake: '0x2e1a7d4d',
};
const REWARD_PAID = '0xe2403640ba68fed3a2f88b7557551d1993f84b99bb10ff833f0cf8db0c5e0486';
// Each action's gas for the fee line, a little over what a fork measured: adding both sides 97,000, taking liquidity out 70,000, an approval 50,000, the old farm's exit 200,000.
const GAS = { add: 130000, approve: 55000, out: 90000, claim: 75000, exit: 220000, zap: 245000, unstake: 80000 };
const ZERO = '0x0000000000000000000000000000000000000000';
const FEE_GAS = 330000n, GAS_FALLBACK = 3n * 10n ** 9n;
const strip = (h) => String(h).replace(/^0x/, '');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const addr = (a) => strip(a).toLowerCase().padStart(64, '0');
const wordAt = (hex, i) => BigInt('0x' + (strip(hex).slice(i * 64, (i + 1) * 64) || '0'));
const now = () => Math.floor(Date.now() / 1000);

const HOW_PAIR = 'ETH and TAC go into the pool together, at its price. The pool’s shares come to your wallet: nothing is staked, and you earn TAC in points every day you hold them.';
export function mountFarm(host, ctx) {
  const { ethCall, batch, wallet, W, connect, fmtUnits: fmt, parseUnits, esc, usd, ethUsd, txLink, onDone, eager = true, gasPrice = () => null, buyTac = '/#card=swap:ether:tac' } = ctx;
  const F = { mode: 'pair', modeSet: false, rseq: 0, seq: 0, wseq: 0, x: null, lp: null, mine: null, mineFor: null, q: null, w: null, outPct: '100', busy: false, err: false, wdOpen: false };
  const $ = (s) => host.querySelector(s);
  const plain = (v) => { const n = BigInt(v), b = 10n ** 18n, f = (n % b).toString().padStart(18, '0').replace(/0+$/, ''); return `${n / b}${f ? `.${f}` : ''}`; };
  const amt = (v, dp) => { let d = dp; const n = BigInt(v); while (n > 0n && d < 12 && fmt(n, 18, d).replace(/[^1-9]/g, '').length < 2) d++; return fmt(n, 18, d); };
  const share = (num, den) => { if (!den || !num) return '0%'; const bp = Number(num * 1000000n / den) / 10000; return bp > 0 && bp < 0.01 ? 'under 0.01%' : `${bp.toFixed(2)}%`; };
  const cut = (v, dp) => { const u = 10n ** BigInt(18 - dp); return (v / u) * u; };
  const up = (v, dp) => { const u = 10n ** BigInt(18 - dp); return ((v + u - 1n) / u) * u; };
  const usdOfEth = (wei) => (ethUsd() ? usd((Number(wei) / 1e18) * ethUsd()) : '');
  const tacUsd = (tac, x = F.x) => (x?.tacEth ? usdOfEth(Number(tac) * x.tacEth) : '');
  const aprTxt = (a) => (a == null ? '—' : a >= 100000 ? 'over 100,000%' : `${group(Math.round(a))}%`);
  const say = (el, h) => { if (el) { el.innerHTML = h; delete el.dataset.keep; } };
  const errMsg = (e) => esc(e?.userStopped ? e.message : String(e?.message || e).slice(0, 220));
  const mineX = (x) => !!W.account && x?.who === W.account;
  const wad = (n) => BigInt(Math.round(n * 1e18));
  const feeTxt = (gas, x = F.x) => {
    if (x?.gp == null) return '';
    const eth = Number(BigInt(gas) * x.gp) / 1e18, fee = ethUsd() ? eth * ethUsd() : null;
    return fee == null ? `≈ ${eth.toPrecision(2)} ETH` : fee < 0.01 ? 'under $0.01' : `≈ $${fee.toFixed(2)}`;
  };
  const feeRow = (gas, x = F.x) => (feeTxt(gas, x) ? `<div class="kv"><span>Network fee</span><b title="About ${group(gas)} gas at ${(Number(x.gp) / 1e9).toPrecision(2)} gwei, the gas price now">${feeTxt(gas, x)}</b></div>` : '');

  host.innerHTML = `
    <h2 class="eyebrow" id="fm-h"><span class="pairtk"><svg class="tk sm" aria-hidden="true"><use href="#tk-tac"/></svg><svg class="tk sm" aria-hidden="true"><use href="#tk-eth"/></svg></span>Earn · TAC / ETH liquidity</h2>
    <div class="fm-stats" id="fm-stats"><p class="note">Reading the pool…</p></div>
    <div class="fm-pos" id="fm-pos" hidden></div>
    <div class="status" id="fm-pos-status" role="status"></div>
    <div class="fm-add">
      <h3 id="fm-add-h">Add liquidity</h3>
      <p class="note fm-how" id="fm-how">${HOW_PAIR}</p>
      <div class="seg" id="fm-mode" role="group" aria-label="What to add" style="margin:2px 0 12px"><button type="button" data-fm="pair" aria-pressed="true">ETH + TAC</button><button type="button" data-fm="eth" aria-pressed="false">ETH only</button></div>
      <div id="fm-eth"><div class="lbl"><span>ETH</span><button class="linkbtn" type="button" id="fm-emax" hidden></button></div>
        <div class="amt"><input id="fm-amt" inputmode="decimal" placeholder="0.00" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" aria-label="ETH to add"><span class="u"><svg class="tk sm" aria-hidden="true"><use href="#tk-eth"/></svg>ETH</span></div></div>
      <div id="fm-tac"><div class="lbl"><span>TAC</span><button class="linkbtn" type="button" id="fm-tmax" hidden></button></div>
        <div class="amt"><input id="fm-tacamt" inputmode="decimal" placeholder="0.00" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" aria-label="TAC to add"><span class="u"><svg class="tk sm" aria-hidden="true"><use href="#tk-tac"/></svg>TAC</span></div></div>
      <p class="note" id="fm-buy" hidden>You hold no TAC in this wallet. <a href="${buyTac}">Buy TAC</a> first: liquidity takes both coins.</p>
      <div class="fm-rcpt" id="fm-rcpt" hidden></div>
      <button class="btn" type="button" id="fm-go">Connect wallet</button>
      <div class="status" id="fm-status" role="status"></div>
    </div>`;
  const ethIn = $('#fm-amt'), tacIn = $('#fm-tacamt'), go = $('#fm-go'), rc = $('#fm-rcpt'), status = $('#fm-status');

  async function read() {
    const who = W.account, my = ++F.rseq;
    const calls = [
      { to: POOL, data: SEL.reserve0 }, { to: POOL, data: SEL.reserve1 }, { to: POOL, data: SEL.totalSupply }, { to: POOL, data: SEL.sqrtPrice }, { to: MC3, data: SEL.timestamp },
    ];
    if (who) calls.push({ to: POOL, data: SEL.balanceOf + addr(who) }, { to: TAC, data: SEL.balanceOf + addr(who) }, { to: TAC, data: SEL.allowance + addr(who) + addr(POOL) },
      { to: FARM, data: SEL.staked + addr(who) }, { to: FARM, data: SEL.earned + addr(who) });
    const [r, bal, gp] = await Promise.all([batch(calls), who ? ctx.rpc('eth_getBalance', [who, 'latest']).then(BigInt, () => null) : null, who ? ctx.rpc('eth_gasPrice', []).then(BigInt, () => null) : null]);
    if (!r[0] || !r[2]) throw new Error('the pool did not answer');
    const w = (i) => (r[i] ? wordAt(r[i], 0) : 0n);
    const x = { who, r0: w(0), r1: w(1), supply: w(2), sp: w(3), t: Number(w(4)) || now(), lp: w(5), tac: w(6), allowance: w(7), oldStaked: w(8), oldEarned: w(9), bal, gp: gp ?? gasPrice(), at: now() };
    const s = Number(x.sp) / 1e18;
    x.tacEth = s > 0 ? 1 / (s * s) : 0;
    x.value = Number(x.r0) + Number(x.r1) * x.tacEth;                     // the pool in wei of ETH, both sides at its own price
    if (my !== F.rseq || W.account !== who) return;
    F.x = x; F.err = false;
  }
  // The points program's side: the terms (what the pocket pays a day, its cap) and, for this wallet, the days it has been credited as a provider.
  async function readPoints() {
    const who = W.account;
    F.lp = (await readLpS2()) || F.lp;
    if (who && F.mineFor !== who) {
      const j = await fetch(`${POINTS_S2}/lp?address=${who}`, { signal: AbortSignal.timeout(8e3) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (W.account !== who) return;
      F.mine = j?.mine || null; F.mineFor = j ? who : null;      // (unread: asked again at the next look)
    }
    if (!who) { F.mine = null; F.mineFor = null; }
  }
  const poolUsd = (x = F.x) => (x && ethUsd() ? (x.value / 1e18) * ethUsd() : null);
  const aprNow = (x = F.x) => (x && F.lp && poolUsd(x) ? lpAprOf(F.lp, poolUsd(x), x.tacEth * ethUsd(), now()) : null);
  // TAC a day a wallet's liquidity earns now: the day's pot shared over the pool's dollars, capped per dollar.
  const perDayOf = (wei, x = F.x) => { const per = x && F.lp && poolUsd(x) ? lpPerUsd(F.lp, poolUsd(x), now()) : null; return per != null && ethUsd() ? per * (wei / 1e18) * ethUsd() : null; };

  // The program's next step, when it has one: the pot is front-loaded, so the day it falls is said beside today's.
  const stepTxt = (lp) => { const n = lp?.next; return n && !n.off && n.dailyWei && n.fromDay ? `Then ${group(Math.round(Number(n.dailyWei) / 1e18))} TAC a day from ${day(Number(n.fromDay) * 86400)}` : ''; };
  function renderStats() {
    const x = F.x, el = $('#fm-stats');
    if (!x) { el.innerHTML = `<p class="note">${F.err ? 'Could not read the pool. Try again in a moment.' : 'Reading the pool…'}</p>`; return; }
    const cell = (k, v, s = '') => `<div><span class="k">${k}</span><b class="num">${v}</b>${s ? `<span class="s">${s}</span>` : ''}</div>`;
    const lp = F.lp, on = lp?.enabled && now() < (Number(lp.endSec) || Infinity), daily = on && lp.terms?.dailyWei ? Number(lp.terms.dailyWei) / 1e18 : null;
    el.innerHTML = cell('APR now', aprTxt(aprNow()), 'paid in TAC points, swap fees on top')
      + cell('Points a day', daily != null ? `<svg class="tk xs inl" aria-hidden="true"><use href="#tk-tac"/></svg>${group(Math.round(daily))} TAC` : on === false ? 'between periods' : '—', [daily != null && tacUsd(wad(daily)) ? `about ${tacUsd(wad(daily)).replace(/^(\$[\d,]{3,})\.\d+$/, '$1')} a day, shared by everyone providing` : '', stepTxt(lp)].filter(Boolean).join('. '))
      + cell('Pool size', poolUsd(x) ? usd(poolUsd(x)) : `${(x.value / 1e18).toFixed(2)} ETH`, `${amt(x.r0, 2)} ETH + ${group(Math.round(Number(x.r1) / 1e18))} TAC`)
      + cell('Program ends', lp?.endSec ? day(Number(lp.endSec)) : '—');
  }

  // The block is drawn again only when something it shows has changed, so the minute's read does not flicker it or close a choice being made.
  let posKey = '';
  function renderPos() {
    const x = F.x, el = $('#fm-pos');
    if (!x || !W.account || x.who !== W.account || !(x.lp > 0n || x.oldStaked > 0n || x.oldEarned > 0n)) { posKey = ''; el.hidden = true; el.innerHTML = ''; return; }
    const m = F.mine, key = [x.who, x.lp, x.supply, x.r0, x.r1, x.oldStaked, x.oldEarned, F.wdOpen, F.outPct, m?.daysCredited, m?.creditedWei, F.mineFor, F.lp?.terms?.dailyWei, ethUsd()].join('|');
    if (key === posKey && !el.hidden) return;
    posKey = key; el.hidden = false;
    const mine = x.supply ? { eth: x.lp * x.r0 / x.supply, tac: x.lp * x.r1 / x.supply } : { eth: 0n, tac: 0n };
    const worthWei = Number(mine.eth) + Number(mine.tac) * x.tacEth, worthUsd = ethUsd() ? usd(worthWei / 1e18 * ethUsd()) : '', per = perDayOf(worthWei, x);
    const daysTxt = m ? (m.daysCredited > 0 ? `${m.daysCredited} day${m.daysCredited === 1 ? '' : 's'} credited${m.streak > 1 ? ` · ${m.streak} in a row` : ''}` : 'none credited yet: a day counts once the shares have been held through it') : '—';
    const old = x.oldStaked > 0n || x.oldEarned > 0n;
    el.innerHTML = (x.lp > 0n ? `<h3>Your liquidity</h3>
      <div class="kv"><span>In the pool</span><b>${amt(mine.eth, 4)} ETH + ${amt(mine.tac, 0)} TAC</b></div>
      <div class="kv"><span>Worth</span><b>${worthUsd ? `about ${worthUsd} · ` : ''}${share(x.lp, x.supply)} of the pool</b></div>
      <div class="kv"><span>Earning</span><b>${per != null ? `about ${amt(wad(per), 2)} TAC a day${tacUsd(wad(per)) ? ` · ${tacUsd(wad(per))}` : ''}` : '—'}</b></div>
      <div class="kv"><span>Time as a provider</span><b>${esc(daysTxt)}</b></div>
      <div class="kv"><span>Points earned</span><b>${m?.creditedWei && BigInt(m.creditedWei) > 0n ? `${amt(BigInt(m.creditedWei), 2)} TAC` : F.mineFor ? '0 TAC' : '—'}</b></div>
      <details class="wd" id="fm-wd"${F.wdOpen ? ' open' : ''}><summary>Withdraw</summary>
      <div class="fm-out"><div class="seg" id="fm-pct" role="group" aria-label="How much">${[['25', '25%'], ['50', '50%'], ['100', 'All']].map(([v, l]) => `<button type="button" data-pct="${v}" aria-pressed="${F.outPct === v}">${l}</button>`).join('')}</div></div>
      <div class="fm-rcpt" id="fm-out-rcpt" hidden></div>
      <button class="btn ghost" type="button" id="fm-exit" disabled>Withdraw</button></details>` : '')
      + (old ? `<h3>Old farm</h3><p class="note">The staking farm has ended. What is left in it is yours to take out.</p>
        ${x.oldStaked > 0n ? `<div class="kv"><span>Still staked</span><b>${fmt(x.oldStaked, 18, 6)} shares</b></div>` : ''}
        ${x.oldEarned > 0n ? `<div class="kv earned"><span>Earned</span><span class="rt"><b class="num">${fmt(x.oldEarned, 18, 4)} TAC</b><button class="btn sm" type="button" id="fm-claim">Claim</button></span></div>` : ''}
        ${x.oldStaked > 0n ? `${feeRow(GAS.exit, x)}<button class="btn ghost" type="button" id="fm-unstake">Move shares to my wallet</button><button class="btn ghost" type="button" id="fm-oldexit">Withdraw it all, and claim</button>` : ''}` : '');
    const wd = $('#fm-wd');
    if (wd) wd.addEventListener('toggle', () => { F.wdOpen = wd.open; if (wd.open) previewOut(); });
    if (F.wdOpen) previewOut();
  }

  // What is typed: the ETH in wei and the TAC, 0 for a side that cannot be read.
  const eo = () => F.mode === 'eth';                                   // ETH only: the pool buys the TAC half itself
  const amounts = () => [parseUnits(ethIn.value) || 0n, eo() ? 0n : parseUnits(tacIn.value) || 0n];
  const reserve = (x) => 2n * FEE_GAS * (x?.gp ?? GAS_FALLBACK), feeMin = (x) => (3n * FEE_GAS * (x?.gp ?? GAS_FALLBACK)) / 2n;
  const spendEth = (x) => (x.bal != null && x.bal > reserve(x) ? x.bal - reserve(x) : 0n);
  const tacFor = (wei, x) => (x.r0 > 0n ? (wei * x.r1 + x.r0 - 1n) / x.r0 : 0n);
  const ethFor = (tac, x) => (x.r1 > 0n ? (tac * x.r0 + x.r1 - 1n) / x.r1 : 0n);
  const capTac = (v, x) => (mineX(x) && v > x.tac ? cut(x.tac, 2) : v), capEth = (v, x) => (mineX(x) && x.bal != null && v > spendEth(x) ? cut(spendEth(x), 6) : v);

  function renderForm() {
    const x = F.x, mine = x && mineX(x), em = $('#fm-emax'), tm = $('#fm-tmax');
    if (!F.modeSet && mine && x.tac === 0n && F.mode === 'pair') F.mode = 'eth';          // a wallet with no TAC starts on the way that needs none
    host.querySelectorAll('#fm-mode button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.fm === F.mode)));
    $('#fm-tac').hidden = eo();
    $('#fm-how').textContent = eo() ? 'Only ETH: about half is bought into TAC inside the pool, and both go in at its price. The pool’s shares come to your wallet: nothing is staked, and you earn TAC in points every day you hold them.' : HOW_PAIR;
    em.hidden = !(mine && x.bal != null); tm.hidden = eo() || !mine;
    if (mine && x.bal != null) em.textContent = `Balance ${fmt(x.bal, 18, 4)} · Max`;
    if (mine) tm.textContent = `Balance ${fmt(x.tac, 18, 2)} · Max`;
    $('#fm-buy').hidden = eo() || !(mine && x.tac === 0n);
    gate();
  }
  function gate() {
    const x = F.x, q = F.q;
    if (F.busy) return;
    go.disabled = false;
    if (!W.account) { go.textContent = 'Connect wallet'; return; }
    go.textContent = 'Add liquidity';
    const mine = !!x && mineX(x) && x.bal != null, [wei, tac] = amounts();
    if (mine && x.bal < feeMin(x)) { go.textContent = 'Add ETH for the network fee'; go.disabled = true; return; }
    if (!wei || (!eo() && !tac)) { go.textContent = 'Enter an amount'; go.disabled = true; return; }
    if (q?.over) { go.textContent = `Not enough ${q.over}`; go.disabled = true; return; }
    if (mine && wei + feeMin(x) > x.bal) { go.textContent = 'Leave ETH for the network fee'; go.disabled = true; return; }
    go.disabled = !q || !x;
  }

  // The pool's own view of an add: the shares it would mint and the sides it would take at its ratio.
  async function previewLp(wei, tac) {
    const r = await ethCall(LENS, SEL.previewAdd + addr(POOL) + word(wei) + word(tac));
    if (wordAt(r, 0) !== 1n || wordAt(r, 1) === 0n) throw new Error('The pool would refuse this amount.');
    return { lp: wordAt(r, 1), used: { eth: wordAt(r, 2), tac: wordAt(r, 3) } };
  }
  // ETH only: the pool's own view of the zap (the shares the whole ETH would mint once part of it is bought into TAC).
  async function previewZapEth(wei) {
    const r = await ethCall(LENS, SEL.previewZap + addr(POOL) + addr(ZERO) + word(wei));
    if (wordAt(r, 0) !== 1n || wordAt(r, 2) === 0n) throw new Error('The pool would refuse this amount.');
    return { lp: wordAt(r, 2) };
  }
  async function requote(src = null) {
    const my = ++F.seq, x = F.x;
    if (x && !eo() && src === ethIn) { const v = parseUnits(ethIn.value); tacIn.value = !ethIn.value ? '' : v != null ? plain(capTac(up(tacFor(v, x), 2), x)) : tacIn.value; }
    if (x && !eo() && src === tacIn) { const v = parseUnits(tacIn.value); ethIn.value = !tacIn.value ? '' : v != null ? plain(capEth(up(ethFor(v, x), 6), x)) : ethIn.value; }
    const [wei, tac] = amounts();
    F.q = null; gate();
    const bad = (eo() ? [ethIn] : [ethIn, tacIn]).filter((i) => { const off = !!i.value.trim() && parseUnits(i.value) == null; i.toggleAttribute('aria-invalid', off); return off; });
    if (bad.length) { rc.hidden = false; rc.innerHTML = '<p class="note err">Could not read that amount. Write 1500 or 0.05.</p>'; return; }
    if (!x || !wei || (!eo() && !tac)) { rc.hidden = true; rc.innerHTML = ''; return; }
    const short = mineX(x) ? (x.bal != null && wei > x.bal ? 'ETH' : tac > x.tac ? 'TAC' : '') : '';
    if (short) { F.q = { wei, tac, lp: 0n, over: short }; rc.hidden = false; rc.innerHTML = `<p class="note err">Not enough ${short} in this wallet.</p>`; gate(); return; }
    if (eo()) {
      try {
        const { lp } = await previewZapEth(wei);
        if (my !== F.seq) return;
        F.q = { mode: 'eth', wei, tac: 0n, lp, over: '' };
        rc.hidden = false;
        const per = perDayOf(Number(wei), x);
        rc.innerHTML = `<div class="kv"><span>Goes in</span><b>${fmt(wei, 18, 5)} ETH, about half bought into TAC first</b></div>
          <div class="kv"><span>You get</span><b>${share(lp, x.supply + lp)} of the pool, as shares in your wallet</b></div>
          <div class="kv"><span>Earns about</span><b>${per != null ? `${amt(wad(per), 2)} TAC a day${tacUsd(wad(per)) ? ` · ${tacUsd(wad(per))}` : ''}` : '—'}</b></div>
          <div class="kv"><span>APR</span><b>${aprTxt(aprNow())}</b></div>
          ${feeRow(GAS.zap + GAS.unstake)}
          <p class="note">Two confirmations: the pool buys the TAC and adds both, then the shares move to your wallet. The pool’s swap fee is paid on the half it buys. Points are paid for the lowest amount of shares held in each UTC day, so a day counts from the first full day after adding.</p>`;
        gate();
      } catch (e) {
        if (my !== F.seq) return;
        rc.hidden = false; rc.innerHTML = `<p class="note err">${errMsg(e)}</p>`;
      }
      return;
    }
    try {
      const { lp, used } = await previewLp(wei, tac);
      if (my !== F.seq) return;
      F.q = { mode: 'pair', wei, tac, lp, used, over: '' };
      rc.hidden = false;
      const addedWei = Number(used.eth) + Number(used.tac) * x.tacEth, per = perDayOf(addedWei, x);
      const back = [wei - used.eth > wei / 200n ? `${fmt(wei - used.eth, 18, 5)} ETH` : '', tac - used.tac > tac / 200n ? `${fmt(tac - used.tac, 18, 2)} TAC` : ''].filter(Boolean).join(' and ');
      rc.innerHTML = `<div class="kv"><span>Goes in</span><b>${fmt(used.eth, 18, 5)} ETH + ${fmt(used.tac, 18, 2)} TAC</b></div>
        ${back ? `<p class="note">The pool takes both at its ratio: ${back} stays in your wallet.</p>` : ''}
        <div class="kv"><span>You get</span><b>${share(lp, x.supply + lp)} of the pool, as shares in your wallet</b></div>
        <div class="kv"><span>Earns about</span><b>${per != null ? `${amt(wad(per), 2)} TAC a day${tacUsd(wad(per)) ? ` · ${tacUsd(wad(per))}` : ''}` : '—'}</b></div>
        <div class="kv"><span>APR</span><b>${aprTxt(aprNow())}</b></div>
        ${x.allowance < used.tac ? feeRow(GAS.approve + GAS.add) : feeRow(GAS.add)}
        <p class="note">Points are paid for the lowest amount of shares held in each UTC day, so a day counts from the first full day after adding. The APR is today’s, and falls as more joins.</p>`;
      gate();
    } catch (e) {
      if (my !== F.seq) return;
      rc.hidden = false; rc.innerHTML = `<p class="note err">${errMsg(e)}</p>`;
    }
  }

  async function send(to, data, value, label, at, from) {
    say(at, 'Checking it first…');
    await ethCall(to, data, 'latest', { from, value: value ? '0x' + value.toString(16) : undefined }).catch((e) => { throw new Error(e?.revert ? 'This would fail, so nothing was sent. Try a smaller amount or try again.' : 'Could not reach the pool to check this. Nothing was sent.'); });
    say(at, 'Confirm in your wallet…');
    const hash = await wallet.sendTx({ to, data, value: value || 0n, from });
    say(at, `${label}… ${txLink(hash)}`);
    const r = await wallet.receipt(hash).catch((e) => { throw e?.replaced ? e : Object.assign(e, { sentHash: hash }); });
    if (r.status !== '0x1') throw new Error(`The transaction failed (${hash.slice(0, 10)}…). Nothing was lost but its network fee.`);
    return { hash, r };
  }
  const lock = (b) => { [ethIn, tacIn].forEach((i) => { i.disabled = b; }); host.querySelectorAll('#fm-pct button').forEach((x) => { x.disabled = b; }); };
  const run = async (btn, at, f) => {
    if (F.busy) return;
    F.busy = true; btn.disabled = true; btn.setAttribute('aria-busy', 'true'); lock(true);
    try { await f(); } catch (e) {
      if (e?.sentHash) {
        if (btn === go) { ethIn.value = ''; tacIn.value = ''; F.q = null; rc.hidden = true; }
        say(at, `<span class="err">Sent, not confirmed yet.</span> ${txLink(e.sentHash)} Check it there before sending anything again.`);
        at.dataset.keep = '1';
      } else say(at, `<span class="err">${errMsg(e)}</span>`);
    } finally { F.busy = false; btn.removeAttribute('aria-busy'); lock(false); posKey = ''; await refresh(); }
  };
  const deadline = () => BigInt((F.x ? F.x.t + (now() - F.x.at) : now()) + 1800);

  go.onclick = () => {
    if (!W.account) return connect();
    const z = F.q, x = F.x, from = W.account;
    if (!z || z.over || !x || x.who !== from) return;
    if (z.mode === 'eth') return run(go, status, async () => {
      // The pool's split is its own, on chain, and the shares it must mint are kept from a fresh read: less than that and nothing is sent.
      say(status, 'Reading the price again…');
      const fresh = await previewZapEth(z.wei);
      if (fresh.lp * 1000n < z.lp * 995n) throw new Error('The price moved. Nothing was sent; the quote above is the new one.');
      const minShares = fresh.lp * 995n / 1000n, staked = async () => wordAt(await ethCall(FARM, SEL.staked + addr(from)), 0);
      const before = await staked();
      const { hash } = await send(FARM, SEL.zapETH + word(0) + word(minShares) + word(deadline()), z.wei, 'Adding liquidity', status, from);
      // The zap leaves the shares in the old staking farm's ledger; this moves exactly what it just minted to the wallet.
      const got = (await staked()) - before;
      ethIn.value = ''; tacIn.value = ''; F.q = null; rc.hidden = true;
      if (got <= 0n) throw Object.assign(new Error('The liquidity was added but its shares were not found. Check the transaction.'), { sentHash: hash });
      try {
        say(status, 'Added. Now move the shares to your wallet…');
        const m = await send(FARM, SEL.unstake + word(got), 0n, 'Moving the shares', status, from);
        say(status, `<span class="ok">Added.</span> The shares are in your wallet, and earn points from now. ${txLink(m.hash)}`);
      } catch (e) {
        say(status, `<span class="err">Added, but the shares are not in your wallet yet.</span> ${txLink(hash)} They wait under Old farm above: press Move shares to my wallet there. ${errMsg(e)}`);
        status.dataset.keep = '1';
      }
      onDone('deposit');
    });
    run(go, status, async () => {
      // The price is read again at the press: a pool that has moved against the quote is not sent into (the quote is drawn again instead).
      say(status, 'Reading the price again…');
      const fresh = await previewLp(z.wei, z.tac);
      if (fresh.lp * 1000n < z.lp * 995n) throw new Error('The price moved. Nothing was sent; the quote above is the new one.');
      const minLp = fresh.lp * 995n / 1000n;
      if (x.allowance < fresh.used.tac) {
        say(status, 'Approve your TAC for the pool in your wallet. This is the only approval, for this amount.');
        const h = await wallet.sendTx({ to: TAC, data: SEL.approve + addr(POOL) + word(z.tac), from });
        say(status, `Waiting for the approval… ${txLink(h)}`);
        if ((await wallet.receipt(h)).status !== '0x1') throw new Error('The approval did not go through.');
      }
      const data = SEL.addLiquidityExact + word(0) + word(z.wei) + word(z.tac) + word(minLp) + addr(from);
      const { hash } = await send(POOL, data, z.wei, 'Adding liquidity', status, from);
      ethIn.value = ''; tacIn.value = ''; F.q = null; rc.hidden = true;
      say(status, `<span class="ok">Added.</span> The shares are in your wallet, and earn points from now. ${txLink(hash)}`);
      onDone('deposit');
    });
  };

  host.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || F.busy) return;
    if (b.dataset.fm) {
      if (F.mode !== b.dataset.fm) { F.mode = b.dataset.fm; F.modeSet = true; F.q = null; F.seq++; say(status, ''); renderForm(); requote(F.mode === 'pair' && ethIn.value ? ethIn : null); }
      return;
    }
    if (b.dataset.pct) { F.outPct = b.dataset.pct; say($('#fm-pos-status'), ''); posKey = ''; renderPos(); return; }
    const x = F.x, from = W.account, ps = () => $('#fm-pos-status');
    if ((b.id === 'fm-emax' || b.id === 'fm-tmax') && x && mineX(x) && x.bal != null) {
      if (eo()) { ethIn.value = spendEth(x) > 0n ? plain(cut(spendEth(x), 6)) : ''; requote(); return; }
      let wei = cut(spendEth(x), 6), tac = capTac(up(tacFor(wei, x), 2), x);
      if (tacFor(wei, x) > x.tac) { tac = cut(x.tac, 2); wei = capEth(up(ethFor(tac, x), 6), x); }
      ethIn.value = wei > 0n ? plain(wei) : ''; tacIn.value = tac > 0n ? plain(tac) : '';
      requote();
      return;
    }
    if (['fm-claim', 'fm-exit', 'fm-oldexit', 'fm-unstake'].includes(b.id) && (!from || x?.who !== from)) return;
    if (b.id === 'fm-claim') run(b, ps(), async () => {
      const { hash, r } = await send(FARM, SEL.claim, 0n, 'Claiming', ps(), from);
      const got = (r.logs || []).filter((l) => l.address.toLowerCase() === FARM.toLowerCase() && l.topics[0] === REWARD_PAID).reduce((t, l) => t + BigInt(l.data), 0n);
      say(ps(), `<span class="ok">Claimed${got ? ` ${fmt(got, 18, 2)} TAC` : ''}.</span> ${txLink(hash)}`); onDone();
    });
    if (b.id === 'fm-unstake') run(b, ps(), async () => {
      const { hash } = await send(FARM, SEL.unstake + word(x.oldStaked), 0n, 'Moving the shares', ps(), from);
      say(ps(), `<span class="ok">Done.</span> The shares are in your wallet, and earn points from now. ${txLink(hash)}`); onDone();
    });
    if (b.id === 'fm-oldexit') run(b, ps(), async () => {
      const dl = deadline();
      say(ps(), 'Reading the price again…');
      const sim = await ethCall(FARM, SEL.exitAndRemove + word(0) + word(0) + word(dl), 'latest', { from });
      const { hash } = await send(FARM, SEL.exitAndRemove + word(wordAt(sim, 0) * 995n / 1000n) + word(wordAt(sim, 1) * 995n / 1000n) + word(dl), 0n, 'Withdrawing', ps(), from);
      say(ps(), `<span class="ok">Withdrawn.</span> ${txLink(hash)}`); onDone();
    });
    if (b.id === 'fm-exit' && F.w) run(b, ps(), async () => {
      const z = F.w;
      say(ps(), 'Reading the price again…');
      await read().catch(() => {});
      const y = F.x, eth = y.supply ? z.shares * y.r0 / y.supply : 0n, tac = y.supply ? z.shares * y.r1 / y.supply : 0n;
      if (eth * 1000n < z.eth * 995n) throw new Error('The price moved. Nothing was sent; the figures above are the new ones.');
      const { hash } = await send(POOL, SEL.removeLiquidity + word(z.shares) + word(eth * 995n / 1000n) + word(tac * 995n / 1000n) + addr(from), 0n, 'Withdrawing', ps(), from);
      say(ps(), `<span class="ok">Withdrawn.</span> ${txLink(hash)}`); onDone();
    });
  });
  async function previewOut() {
    const x = F.x, my = ++F.wseq, el = $('#fm-out-rcpt'), ex = $('#fm-exit');
    if (!x || !ex) return;
    const shares = F.outPct === '100' ? x.lp : x.lp * BigInt(F.outPct) / 100n;
    if (!(shares > 0n) || !x.supply) { if (el) el.hidden = true; ex.disabled = true; return; }
    const o = { eth: shares * x.r0 / x.supply, tac: shares * x.r1 / x.supply };
    if (my !== F.wseq || !ex.isConnected) return;
    F.w = { shares, eth: o.eth, tac: o.tac };
    el.hidden = false;
    el.innerHTML = `<div class="kv"><span>You get about</span><b>${amt(o.eth, 5)} ETH + ${amt(o.tac, 2)} TAC</b></div>${feeRow(GAS.out)}`;
    ex.textContent = F.outPct === '100' ? 'Withdraw all' : `Withdraw ${F.outPct}%`;
    ex.disabled = F.busy;
  }

  // "Farm it" after a purchase or a claim: the wallet's TAC (up to what was just bought) with the ETH that matches it, quoted.
  async function pairWith(tac = null, { settle = false } = {}) {
    if (F.busy || !W.account) return null;
    for (let i = 0; i < (settle ? 5 : 1); i++) {
      await read().catch(() => {});
      if (!settle || (mineX(F.x) && F.x.tac >= (tac || 1n))) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
    const x = F.x;
    renderStats(); if (!F.busy) renderPos();
    if (!mineX(x) || !(x.tac > 0n)) return null;
    let use = tac && tac < x.tac ? tac : x.tac, wei = up(ethFor(use, x), 6);
    const all = use, need = wei, room = x.bal != null ? cut(spendEth(x), 6) : wei;
    if (wei > room) { wei = room; use = wei > 0n ? capTac(up(tacFor(wei, x), 2), x) : use; }
    const pair = wei > 0n;
    ethIn.value = pair ? plain(wei) : ''; tacIn.value = plain(use);
    F.mode = 'pair'; F.modeSet = true;
    renderForm();
    await requote();
    return { mode: pair ? 'pair' : 'tac', tac: use, wei: pair ? wei : 0n, left: all > use ? all - use : 0n, all, need };
  }
  async function use({ tac = null } = {}) {
    const r = await pairWith(tac);
    if (!r) return false;
    host.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return true;
  }

  let t = 0;
  const typed = (i) => () => { clearTimeout(t); F.seq++; F.q = null; gate(); if (!F.busy && !status.dataset.keep) say(status, ''); t = setTimeout(() => requote(i), 300); };
  for (const i of [ethIn, tacIn]) {
    i.addEventListener('input', typed(i));
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && !F.busy && !go.disabled) go.click(); });
  }

  async function refresh() {
    await Promise.allSettled([read().catch(() => { if (!F.x) F.err = true; }), readPoints()]);
    renderStats(); renderForm();
    if (!F.busy) { renderPos(); if (ethIn.value || tacIn.value) requote(); }
  }
  renderForm(); if (eager) refresh();
  return { refresh, paint: renderStats, busy: () => F.busy, stale: () => F.err || (!!F.x && now() - F.x.at > 30), pairWith, use };
}
