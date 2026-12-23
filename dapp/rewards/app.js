import { secp, keccak_256 } from '/vendor/tacit-deps.min.js';
import { makeConfidentialNames, makeMainnetCall, MAINNET_RPCS, NameError } from '/confidential-names.js?cb=5a3ba07b';
import { bodyType } from '/rpc-body.js';
import { makeTacAirdrop } from '/tac-airdrop.js';
import { makeConnect, UserStopped } from '/trade/connect.js?cb=19feee56';
import { rpc as readRpc } from '/trade/util.js?cb=9c8b4133';
import { nodeHealth } from '/trade/rpc.js';
import { batchReads } from '/trade/batch.js';
import { TAC, POOL, FARM, aprText, readPrecision, readSpot, readStake, privateFarms } from '/trade/farm-read.js?cb=fb6ec72f';
import { rememberOwed } from '/trade/rewards-dot.js?cb=f63f88ea';
import { readTasks, readBtcHold, readBtcPool, readStarfish } from '/rewards/earn.js?cb=85eb2477';
import { POINTS_S2, readSfPoints, sfWalletPerDay } from '/trade/lp-campaign.js?cb=22946704';
import { addrView, addrFlat } from '/address-view.js?cb=58dd4914';

const NO_SEND = ['0x0000000000000000000000000000000000000000', '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', '0x000000c918e44a3a443937fa7594ea4f7c95d6b9', '0x6b310f010041d0865dc9b1babf83f8cf6ba6eae0', '0x4b4cb98d0c836c2783ac46f0078b904dab533ae8'];
const API = 'https://api.tacit.finance', DISTRIBUTOR = '0x000000C918e44A3a443937fA7594eA4f7C95D6b9', BOARD = 500, KEEP = 60e3, RECENT = 'tacit-rewards-recent-v1', PENDING = 'tacit-rewards-pending-v1';
// Two seasons, each paid by its own distributor (fixed here: a claim is sent to it and to nothing a service names) and read from its own points service. Season 1's is
// the service at the root of the API, as it always was; season 2's is a second one behind /s2/. Their numbers are never mixed.
const SEASON1 = { n: 1, distributor: DISTRIBUTOR, path: '' }, SEASON2 = { n: 2, distributor: '0x6B310f010041d0865DC9b1bAbF83F8Cf6bA6eAe0', path: 's2/', named: true };   // (named: its service must name that distributor, or its numbers are not used)
const START2 = Date.UTC(2026, 11, 22), DAYS2 = 90, POT2_DAY = 1232n * 10n ** 18n;   // season 2: first day 2026-12-22 00:00 UTC (UTC day 20809), 90 days. Up to 1,232 TAC a day in all: Starfish 666, TAC/ETH pool liquidity 333, proof mining 133.33, .wei names 100 (this is only what shows before the service answers: the live pots are read, see pot2())
const SOON2 = 'Season 2 starts December 22', COUNTING2 = 'Points are still being counted.';   // the lines shown while season 2 has no reward to show yet
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { } } };
const health = nodeHealth({ store: { getItem: store.get, setItem: store.set } });
const names = makeConfidentialNames({ call: makeMainnetCall({}), secp, keccak256: keccak_256 });
const call = batchReads(({ to, data, from }) => readRpc('eth_call', [{ to: to.toLowerCase(), data, ...(from ? { from: from.toLowerCase() } : {}) }, 'latest'], undefined, { health })
  .catch((e) => { throw e?.revert ? Object.assign(e, { code: 3 }) : e; }));
const air = makeTacAirdrop({ call, keccak256: keccak_256 });
const within = (s) => (s && AbortSignal.any ? AbortSignal.any([s, AbortSignal.timeout(20e3)]) : AbortSignal.timeout(20e3));
const get = (path, signal) => fetch(`${API}/${path}`, { signal: within(signal) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
// A points read tries twice (a cold service answers the second time) and says why the last try failed.
async function readJson(path, signal, why) {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(`${API}/${path}`, { signal: within(signal) });
      if (r.ok) return await r.json();
      why.v = `HTTP ${r.status}`;
      if (r.status < 500 && r.status !== 429) return null;
    } catch (e) {
      if (signal?.aborted) return null;
      why.v = e?.name === 'TimeoutError' ? 'timed out' : 'network error';
    }
    if (i === 0) await new Promise((res) => setTimeout(res, 800));
  }
  return null;
}
const connect = makeConnect({
  describe: 'Farm TAC, and look up and claim the airdrop and points.',
  rewards: false,
  busy: () => claiming,
  say: (html, bad) => wsay(html, bad),
  onChange: () => onWallet(),
  rows: () => '<button class="btn ghost" type="button" data-mine-sheet>Look up this account</button><button class="btn ghost" type="button" data-switch-sheet>Switch account</button>',
  wire: (root, close) => {
    root.querySelector('[data-mine-sheet]').onclick = () => { close(); lookMine(); };
    root.querySelector('[data-switch-sheet]').onclick = () => { close(); switchAccount(); };
  },
  restore: false,
});
const { wallet, W } = connect;

function tac(wei, dp = 2) {
  const v = BigInt(wei), unit = 10n ** BigInt(18 - dp), r = (v + unit / 2n) / unit;
  if (v > 0n && r === 0n) return `< ${(0.1 ** dp).toFixed(dp)}`;
  const s = r.toString().padStart(dp + 1, '0'), int = s.slice(0, s.length - dp), frac = s.slice(s.length - dp).replace(/0+$/, '');
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac ? `.${frac}` : '');
}
const day = (sec) => new Date(sec * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function checksumOk(a) {
  const body = a.slice(2);
  if (body === body.toLowerCase() || body === body.toUpperCase()) return true;
  const h = Array.from(keccak_256(new TextEncoder().encode(body.toLowerCase())), (x) => x.toString(16).padStart(2, '0')).join('');
  return [...body.toLowerCase()].every((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c) === body[i]);
}

const kept = new Map();
// (a read is shared while it is fresh, but not one whose signal a later lookup aborted: that one ends as a failed read; and a read that fails
// takes out only its own entry, not a newer one)
function keep(key, make, signal = null) {
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < KEEP && !hit.signal?.aborted) return hit.p;
  const p = make();
  kept.set(key, { at: Date.now(), p, signal });
  const drop = () => { if (kept.get(key)?.p === p) kept.delete(key); };
  p.then((v) => { if (v == null || v.reason === 'error' || v.error) drop(); }, drop);
  return p;
}

function identify(raw) {
  const s = raw.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) {
    if (!checksumOk(s)) throw new Error('That address has a bad checksum. Check it for typos.');
    return Promise.resolve({ address: s.toLowerCase(), name: null });
  }
  if (/^\S+\.\S+$/.test(s)) {
    const n = s.toLowerCase();
    return keep(`name:${n}`, async () => {
      let r;
      try { r = await names.resolveAddress(n); } catch (e) { throw new Error(e instanceof NameError ? e.message : 'Could not read that name. Try again.'); }
      if (!r) throw new Error(`${n} has no address set.`);
      return { address: r.address, name: r.name };
    });
  }
  throw new Error('Enter a 0x address, or a name ending in .eth, .wei or .gwei.');
}

const claimedOn = (address, distributor = DISTRIBUTOR) => call({ to: distributor, data: `0xc884ef83${address.slice(2).padStart(64, '0')}` }).then(BigInt);
const capNow = () => keep('cap', () => get('leaderboard?day=today&limit=1').then((d) => {
  const c = (d?.program?.rateCap || []).filter((x) => x.fromDay <= d.day).sort((a, b) => b.fromDay - a.fromDay)[0];
  return d?.program ? { program: d.program, day: d.day, cap: c && c.maxWeiPerPoint != null ? BigInt(c.maxWeiPerPoint) : null, programDay: d.programDay, programDays: d.programDays, settleAt: ((d.day + 1) * 86400 + (Number(d.program.settleGraceSecs) || 0)) * 1000 } : null;
}));
function readPoints(address, signal) {
  return keep(`points:${address}`, async () => {
    const why = {};
    const [p, c, paid, prog] = await Promise.all([readJson(`points/${address}`, signal, why), readJson(`claim/${address}`, signal, why), claimedOn(address).catch(() => null), capNow().catch(() => null)]);
    if (!p || !c) return { error: true, why: why.v };                                            // /claim answers 0 for an account with nothing: no answer is a read that failed, not nothing owed
    const earned = BigInt(c?.cumulativeAmount || 0), claimed = paid ?? BigInt(c?.claimedWei || 0);
    const t = p.today, pts = Number(t?.points) || 0, all = Number(t?.totalPoints) || 0;
    let today = null;
    if (pts > 0 && all > 0) {
      const mp = BigInt(Math.round(pts * 1e6)), share = BigInt(t.dayBudgetWei || 0) * mp / BigInt(Math.round(all * 1e6));
      const own = t.tacWei != null && /^\d+$/.test(String(t.tacWei)) ? BigInt(t.tacWei) : null;
      today = { points: pts, pct: pts / all * 100, tac: own ?? (prog ? (prog.cap != null && mp * prog.cap / 1000000n < share ? mp * prog.cap / 1000000n : share) : null) };
    }
    return { points: Number(p.points) || 0, earned, claimed, owed: c?.proof && earned > claimed ? earned - claimed : 0n, unread: paid === null && earned > 0n, today, clock: prog && prog.programDay <= prog.programDays ? { day: prog.programDay, days: prog.programDays, settleAt: prog.settleAt } : null };
  }, signal);
}
const readAirdrop = (address) => keep(`airdrop:${address}`, () => air.status(address));

// ── Season 2 ── (read on its own: nothing below waits for it, and whatever it does leaves season 1's reading and row as they were)
const within2 = (s) => (s && AbortSignal.any ? AbortSignal.any([s, AbortSignal.timeout(8e3)]) : AbortSignal.timeout(8e3));
// a plain GET, no cookies and no custom headers; an object or null, whatever goes wrong
const get2 = (path, signal) => fetch(`${API}/${SEASON2.path}${path}`, { credentials: 'omit', signal: within2(signal) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const big = (v) => (/^\d{1,78}$/.test(String(v ?? '')) ? BigInt(v) : 0n);
const proofOk = (p) => Array.isArray(p) && p.length > 0 && p.length <= 64 && p.every((h) => /^0x[0-9a-fA-F]{64}$/.test(String(h)));
// What season 2's service says of an address, kept a minute like the others: null when it did not answer (asked again at the next look), 'off' when it answered
// with nothing usable or names no distributor yet, 'wrong' when it names another contract's, else its own numbers, with what the chain says of its distributor.
function readSeason2(address, signal) {
  return keep(`points2:${address}`, async () => {
    try {
      const c = await get2(`claim/${address}`, signal);
      if (c == null) return null;
      if (typeof c !== 'object' || Array.isArray(c) || !c.distributor) return { state: 'off' };
      if (String(c.distributor).toLowerCase() !== SEASON2.distributor.toLowerCase()) return { state: 'wrong' };
      const earned = big(c.cumulativeAmount), paid = earned > 0n ? await claimedOn(address, SEASON2.distributor).catch(() => null) : null, claimed = paid ?? big(c.claimedWei);
      const extra = await readExtras2(address, signal).catch(() => null);
      return { state: 'live', earned, claimed, owed: proofOk(c.proof) && earned > claimed ? earned - claimed : 0n, unread: paid === null && earned > 0n, extra };
    } catch { return null; }
  }, signal);
}
// The day's pots as season 2's service has them now, added up: Starfish, the TAC/ETH pool, proof mining and the base pot (.wei names). Null until all four have answered.
// (the pots carry no address, so they are read from the service as the landing page reads them; the one that does, an address's points, goes through the API like the rest of this page)
const getPot = (path) => fetch(`${POINTS_S2}/${path}`, { credentials: 'omit', signal: AbortSignal.timeout(8e3) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const pot2 = () => keep('pot2', async () => {
  const [sf, lp, mine, lb] = await Promise.all(['sfbucket', 'lp', 'mine', 'leaderboard?day=today&limit=1'].map(getPot));
  const day = (x) => (x?.enabled && x.terms?.dailyWei ? big(x.terms.dailyWei) : 0n);
  if (!sf || !lp || !mine || !lb?.program) return null;
  const parts = { starfish: day(sf), lp: day(lp), mine: day(mine), wei: big(lb.program.dayBudgetWei) };
  return { total: parts.starfish + parts.lp + parts.mine + parts.wei, parts };
});
// Season 2's days settle 30 minutes after midnight UTC (the service's grace): when today's points become claimable.
const settle2 = (now = Date.now()) => START2 + (Math.floor((now - START2) / 86400e3) + 1) * 86400e3 + 30 * 60e3;
let timer2 = 0, earned2 = null;
// Once today settles, season 2's row is read again (its figures give way to the day's TAC and a Claim button): up to five tries two minutes apart, as the service publishes the
// root a little after the settle; then the next day's settle is waited for.
function afterSettle2(address, seen) {
  clearTimeout(timer2);
  const at = settle2(), was = seen ?? earned2;
  const tries = (n) => {
    kept.delete(`points2:${address}`);
    readSeason2(address).then((s2) => {
      if (!s2 || out.dataset.address !== address) return;
      paint('#c-pts2', season2Row(s2, address)); tot.pts2 = owed2(s2); paintTotal();
      const now = s2.state === 'live' ? s2.earned : null;
      if (n < 5 && was != null && now === was) timer2 = setTimeout(() => tries(n + 1), 120e3); else { earned2 = now; afterSettle2(address, now); }
    }).catch(() => {});
  };
  if (at - Date.now() < 36 * 3600e3) timer2 = setTimeout(() => tries(0), at - Date.now() + 90e3);
}
const POOL_LP = '0x0155358241411dB868BA714aE7c83A27087e3D6E', FARM_OLD = '0x0000003bF4BA0B21f5e0d35119b337F4d4CF82E0';
// What this wallet is doing in season 2 today, from the service's own answers and the chain: what its Starfish points pay a day, the TAC/ETH pool shares it holds (in the
// wallet or staked in the old farm: both count) with the days already credited, and what its .wei names have earned so far today. Each is left out when it has nothing to say.
async function readExtras2(address, signal) {
  const word = address.slice(2).padStart(64, '0'), sel = (to, data) => call({ to, data }).then(BigInt).catch(() => null);
  const [v, pts, held, staked] = await Promise.all([readSfPoints(), get2(`points/${address}`, signal), sel(POOL_LP, `0x70a08231${word}`), sel(FARM_OLD, `0x98807d84${word}`)]);
  const a = v?.ledger?.accounts?.find((x) => String(x.address).toLowerCase() === address.toLowerCase()), perDay = a ? sfWalletPerDay(v, a.unlocking) : null;
  const wei = pts?.today?.tacWei && big(pts.today.tacWei) > 0n ? big(pts.today.tacWei) : 0n;
  return { sf: a && a.unlocking > 0 ? { points: a.points, unlocking: a.unlocking, perDay } : null, lp: { shares: (held ?? 0n) + (staked ?? 0n), staked: staked ?? 0n }, wei };
}
const owed2 = (s) => (s?.state === 'live' ? s.owed : 0n);
const claimed2 = (s) => (s?.state === 'live' && s.claimed > 0n ? s.claimed : 0n);
// Before season 2's first day the row says when it starts; from then on, with nothing to show yet (its service has said nothing, or has nothing for this address
// in a published list yet), it says points are still being counted, with a total of 0 when the service answered: a quiet line, never an error.
const num2 = (x) => (x >= 100 ? Math.round(x).toLocaleString('en-US') : x >= 1 ? x.toFixed(1) : x.toFixed(2));
// "Today" for season 2: a line for each thing this wallet is doing that earns, then when the day settles and becomes claimable.
function todayKv2(x) {
  if (!x) return '';
  const rows = [];
  if (x.sf) rows.push(`<div><dt>Starfish, a day</dt><dd class="num" title="${esc(num2(x.sf.unlocking))} points still unlocking, at today’s pot and deposits">${x.sf.perDay != null ? `≈ ${num2(x.sf.perDay)} TAC` : `${esc(num2(x.sf.unlocking))} points unlocking`}</dd></div>`);
  if (x.lp.shares > 0n) rows.push(`<div><dt>TAC/ETH pool</dt><dd class="num" title="Shares in your wallet or staked in the old farm both count. A day pays what you held for all of it. Days paid are on the farm page.">${tac(x.lp.shares, 4)} shares${x.lp.staked > 0n ? ' (staked counts)' : ''}</dd></div>`);
  if (x.wei > 0n) rows.push(`<div><dt>.wei names, today so far</dt><dd class="num">≈ ${tac(x.wei)} TAC</dd></div>`);
  return rows.join('');
}
const inTime2 = (ms) => { const m = Math.max(1, Math.round(ms / 60e3)); return m < 90 ? `${m} min` : `${Math.round(m / 60)} h`; };
function clock2(now = Date.now()) {
  const day = Math.floor((now - START2) / 86400e3) + 1, left = settle2(now) - now, at = new Date(settle2(now)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return `Day ${Math.min(day, DAYS2)} of ${DAYS2} · today’s points are claimable in ${inTime2(left)} (${at} UTC)`;
}
function season2Row(s, address, now = Date.now()) {
  const started = now >= START2;
  if (!s || s.state === 'off') return lone('Points, season 2', started ? `Season 2 has started. ${COUNTING2}` : SOON2);
  if (s.state === 'wrong') return lone('Points, season 2', 'Claiming is not available right now.');
  if (!(s.earned > 0n)) return started ? `<div class="rw"><h3>Points, season 2</h3>${figure(0, '0', 'TAC')}${todayKv2(s.extra) ? `<div class="x"><dl class="kv">${todayKv2(s.extra)}</dl></div>` : ''}<p class="st mute">${clock2(now)}</p></div>` : lone('Points, season 2', SOON2);
  // (the same words as season 1's row: earned from finished days, claimed, to claim)
  const kv = `<div class="x"><dl class="kv"><div><dt>Earned from finished days</dt><dd class="num">${tac(s.earned)} TAC</dd></div><div><dt>Claimed</dt><dd class="num">${tac(s.claimed)} TAC</dd></div><div><dt>To claim</dt><dd class="num">${s.unread ? 'unavailable' : `${tac(s.owed)} TAC`}</dd></div></dl></div>`;
  const act = s.owed <= 0n ? '' : s.unread ? '<button class="act" type="button" data-again="2">Check again</button>' : wallet.available().length ? claimUi('points2', `Claim ${tac(s.owed)} TAC`, address, '/#points', tac(s.owed), s.owed) : '';
  return `<div class="rw"><h3>Points, season 2</h3>${figure(Number(s.owed > 0n ? s.owed : s.earned) / 1e18, tac(s.owed > 0n ? s.owed : s.earned), 'TAC')}${kv}${todayKv2(s.extra) ? `<div class="x"><dl class="kv">${todayKv2(s.extra)}</dl></div>` : ''}<p class="st mute">${clock2(now)}</p>${act}</div>`;
}
// ── end Season 2 ──

let primedAt = 0;
function prime() {
  if (Date.now() - primedAt < 300e3) return;
  primedAt = Date.now();
  for (const u of MAINNET_RPCS.slice(0, 3)) fetch(u, { method: 'POST', headers: { 'content-type': bodyType(u) }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' }).catch(() => {});
}

let boardP = null, boardAt = 0;
function board() {
  if (!boardP || Date.now() - boardAt > KEEP) {
    boardAt = Date.now();
    boardP = get(`leaderboard?limit=${BOARD}`).then((b) => { if (!Array.isArray(b)) boardP = null; return Array.isArray(b) ? b : null; });
  }
  return boardP;
}
const rankOf = (address) => board().then((b) => { const i = b ? b.findIndex((e) => String(e.address).toLowerCase() === address) : -1; return i >= 0 ? i + 1 : b && b.length >= BOARD ? 0 : null; });

const ninja = $('#ninja'), emo = $('#emo');
let moodTimer = 0, winkTimer = 0;
function react(mood, ms = 3400) {
  clearTimeout(moodTimer); clearTimeout(winkTimer);
  ninja.classList.remove('wink');
  ninja.dataset.mood = mood;
  emo.classList.remove('pop');
  emo.textContent = { up: '👍', down: '👎' }[mood] || '';
  if (emo.textContent) { void emo.offsetWidth; emo.classList.add('pop'); }
  const wink = () => { ninja.classList.add('wink'); winkTimer = setTimeout(() => ninja.classList.remove('wink'), 650); };
  if (mood === 'wink') wink(); else if (mood === 'up') winkTimer = setTimeout(wink, 950);
  if (mood === 'idle' || mood === 'think') return;
  moodTimer = setTimeout(() => { ninja.dataset.mood = 'idle'; emo.textContent = ''; }, ms);
}
ninja.addEventListener('click', () => react('wink', 1600));

const figure = (n, text, unit) => `<p class="fig num"><span class="cu" data-to="${n}" data-text="${esc(text)}">${esc(text)}</span><small>${unit}</small></p>`;
const lone = (title, line, cls = 'mute') => `<div class="rw none"><h3>${title}</h3><p class="st ${cls}">${line}</p></div>`;
const claimUi = (kind, label, address, to, amount, wei) => (wallet.available().length
  ? `<button class="act" type="button" data-claim="${kind}" data-addr="${address}" data-amt="${esc(amount)}" data-wei="${wei}">${label}</button>`
  : `<a class="act" href="${to}">${label}</a>`);
const sendTo = (address, wei) => (wallet.available().length ? `<p class="to"><button class="linkbtn" type="button" data-to-show>Send it to another address</button></p>
  <form class="toform" id="to-f" hidden novalidate><label class="sr" for="to-q">Where to send it: an address or a .eth, .wei or .gwei name</label><input id="to-q" placeholder="0x address or name" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" autocapitalize="off" autocorrect="off"><button class="act" type="submit" data-claim="airdrop-to" data-addr="${address}" data-amt="${esc(tac(wei))}" data-wei="${wei}">Claim to this address</button></form>` : '');
function airdropRow(s, address) {
  if (s.reason === 'error') return lone('Airdrop', 'Could not read the airdrop. Try again in a moment.', 'warn');
  if (!s.eligible) return lone('Airdrop', 'Not on the airdrop list.');
  const left = Math.ceil((s.deadline - Date.now() / 1000) / 86400), by = day(s.deadline);
  const [cls, line] = s.claimed ? ['ok', 'Claimed'] : s.claimable ? [left <= 7 ? 'warn' : 'ok', `Claim by ${by} · ${left} day${left === 1 ? '' : 's'} left`] : s.reason === 'closed' ? ['mute', `Closed ${by}`] : ['warn', s.message];
  return `<div class="rw"><h3>Airdrop</h3>${figure(Number(s.amountTac), tac(s.amountWei), 'TAC')}<p class="st ${cls}">${esc(line)}</p>${s.claimable ? claimUi('airdrop', `Claim ${tac(s.amountWei)} TAC`, address, '/#airdrop', tac(s.amountWei), s.amountWei) + sendTo(address, s.amountWei) : ''}</div>`;
}
const inTime = (ms) => { const m = Math.max(1, Math.round(ms / 60e3)); return m < 90 ? `${m} min` : `${Math.round(m / 60)} h`; };
function clockLine(c) {
  const left = c.settleAt - Date.now(), at = new Date(c.settleAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return `Day ${c.day} of ${c.days}${left > 0 ? ` · today’s points are claimable in ${inTime(left)} (${at} UTC)` : ''}`;
}
// Season 1 ended with UTC day 20808 (2026-12-21), its tETH pockets with it; season 2 began at once. What was earned stays claimable with no deadline.
const S1_NOTE = 'Season 1 ended on 21 Dec, and its tETH programs with it. Everything you earned is yours to claim, with no deadline. Season 2 is below and starts from zero: it rewards Starfish, proving, liquidity and .wei names.';
const s1Over = (now = Date.now()) => now >= START2;
function pointsRow(p, address) {
  if (p.error) return lone('Points', `Could not read points${p.why ? ` (${p.why})` : ''}. Try again in a moment.`, 'warn');
  const t = p.today, pct = t ? (t.pct < 0.01 ? t.pct.toFixed(4) : t.pct < 1 ? t.pct.toFixed(3) : t.pct.toFixed(2)) : '', pts = Math.round(p.points).toLocaleString('en-US');
  const fig = p.owed > 0n ? figure(Number(p.owed) / 1e18, tac(p.owed), 'TAC') : figure(Math.round(p.points), pts, 'points');
  const kv = p.earned > 0n ? `<dl class="kv"><div><dt>Earned from finished days</dt><dd class="num">${tac(p.earned)} TAC</dd></div><div><dt>Claimed</dt><dd class="num">${tac(p.claimed)} TAC</dd></div><div><dt>To claim</dt><dd class="num">${p.unread ? 'unavailable' : `${tac(p.owed)} TAC`}</dd></div></dl>` : '';
  const over = s1Over();
  return `<div class="rw"><h3>Points</h3>${fig}<p class="st mute"><span>${p.points > 0 ? `${pts} points` : 'No points yet. <a href="#earn" data-earn>How to earn</a>'}</span><span id="rank"></span></p>`
    + (t && !over ? `<p class="st mute">Today ${Math.round(t.points).toLocaleString('en-US')} points · ${pct}% of the day${t.tac != null ? ` · about ${tac(t.tac)} TAC` : ''}</p>` : '')
    + (p.claimed > 0n && p.owed <= 0n ? `<p class="st mute">${tac(p.claimed)} TAC claimed so far</p>` : '')
    + (p.points > 0 && p.clock ? `<p class="st mute clock">${clockLine(p.clock)}</p>` : '')
    // an amount the chain did not confirm is not offered: the row says unavailable, and the button reads again
    + (over && (p.points > 0 || p.earned > 0n || p.owed > 0n) ? `<p class="st mute s1note">${S1_NOTE}</p>` : '')
    + (p.owed > 0n ? (p.unread ? '<button class="act" type="button" data-again>Check again</button>' : claimUi('points', `Claim ${tac(p.owed)} TAC`, address, '/#points', tac(p.owed), p.owed)) : '')
    + (p.points > 0 ? `<details class="fold x" data-days="${address}"><summary>Points by day</summary><div class="fold-b">${kv}<div class="days"></div><p class="more"><a href="/#points">Holding proof and more in the app →</a></p></div></details>` : '')
    + '</div>';
}
let stakeOf = null;
const readFarmFor = (address) => farmFacts().then((facts) => readStake(call, address, facts).then((stake) => ({ facts, stake })), () => null);
function paintFarmRow(address) {
  const el = $('#c-farm');
  if (!el) return;
  const h = farmRow(address);
  if (el.__h !== h) { el.__h = h; paint('#c-farm', h); }
}
function showStake(address, r) {
  stakeOf = r?.stake ? { address, stake: r.stake, facts: r.facts } : null;
  paintFarmRow(address);
  tot.farm = r?.stake ? r.stake.earned : 0n;
  if (!r?.stake) tot.bad = true;
  paintTotal();
}
function farmRow(address) {
  const m = stakeOf?.address === address ? stakeOf.stake : null, f = stakeOf?.facts;
  if (!m) return '';
  const looseWorth = f && f.supply > 0n ? m.loose * f.r0 / f.supply : 0n;
  if (m.staked === 0n && m.earned === 0n && looseWorth < 10n ** 14n) return '';
  const mine = !!W.account && W.account.toLowerCase() === address;
  const worth = m.staked > 0n ? (f && f.supply > 0n ? `${eth4(m.eth)} ETH + ${tac(m.tac, 0)} TAC in the pool` : `${tac(m.staked, 4)} pool shares staked`) : `${tac(m.loose, 4)} pool shares, not staked`;
  return `<div class="rw"><h3>Farm</h3>${figure(Number(m.earned) / 1e18, tac(m.earned, 4), 'TAC')}<p class="st mute">${esc(worth)}${f?.apr != null ? ` · ${aprText(f.apr)} APR` : ''}</p>`
    + `<button class="act" type="button" data-open-farm>${mine && m.earned > 0n ? 'Claim in the farm' : 'Open the farm'}</button></div>`;
}
let tot = { address: null, air: null, pts: null, pts2: 0n, farm: null, bad: false };
function paintTotal() {
  paintBoth();
  if (!$('#tot') || tot.address !== out.dataset.address || [tot.air, tot.pts, tot.farm].some((v) => v == null)) return;
  const sum = tot.air + tot.pts + tot.pts2 + tot.farm;
  if (!tot.bad && W.account && W.account.toLowerCase() === tot.address) rememberOwed(tot.address, tot.air > 0n || tot.pts + tot.pts2 >= 10n ** 16n);
  paint('#tot', sum > 0n ? `<b class="num">${esc(tac(sum))}</b>TAC to claim` : tot.bad ? '' : 'Nothing to claim yet');
  paintNext(sum === 0n && !tot.bad);
}
let farmNow = null;
function paintNext(nothing = $('#c-next')?.dataset.on === '1') {
  const el = $('#c-next');
  if (!el) return;
  el.dataset.on = nothing ? '1' : '';
  const h = nothing ? `<div class="rw next"><h3>Start here</h3><p class="st mute">Farm TAC with ETH${farmNow?.live && farmNow.apr != null ? ` · ${aprText(farmNow.apr)} APR now` : ''}</p><button class="act" type="button" data-open-farm>Farm</button></div>` : '';
  if (el.__h !== h) { el.__h = h; el.innerHTML = h; }
}
const whoLine = (who, q) => `<p class="who"><b>${who.name ? esc(who.name) : addrView(who.address, 4, 6)}</b>${who.name ? `<span>${addrView(who.address, 4, 6)}</span>` : ''}</p>
  <p class="acts"><button type="button" data-copy="${who.address}">Copy address</button><a href="https://etherscan.io/address/${who.address}" target="_blank" rel="noopener noreferrer">Etherscan ↗</a><button type="button" data-copy="${esc(`${location.origin}/rewards/?q=${encodeURIComponent(q)}`)}" data-said="Link copied">Copy link</button></p>
  <p class="wl" id="wl"></p>
  <div id="done" aria-live="polite"></div>`;
const SKEL = (t) => `<div class="rw ld"><h3>${t}</h3><p class="fig"><span class="sk"></span></p></div>`;
const YOURS = `<section class="card yours" id="yours"><div class="yh"><h2>Your rewards</h2><p class="tot" id="tot"></p></div><div id="c-air">${SKEL('Airdrop')}</div><div id="c-pts">${SKEL('Points')}</div><div id="c-pts2"></div><div id="c-both"></div><div id="c-farm"></div><div id="c-next"></div></section>`;
const SKELETON = `<p class="who"><b><span class="sk"></span></b></p>${YOURS}`;

function countUp(el) {
  const to = Number(el.dataset.to), text = el.dataset.text;
  if (calm || !(to > 0)) { el.dataset.settled = '1'; return; }
  const t0 = performance.now(), ms = 650, dp = text.includes('.') ? text.split('.')[1].length : 0;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / ms), e = 1 - (1 - k) ** 3;
    el.textContent = k >= 1 ? text : (to * e).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
    if (k < 1 && el.isConnected) requestAnimationFrame(step); else { el.textContent = text; el.dataset.settled = '1'; }
  };
  requestAnimationFrame(step);
}
function paint(sel, html) { const el = $(sel); if (!el) return; el.innerHTML = html; el.querySelectorAll('.cu').forEach(countUp); }
function fillRank(address, p) {
  if (p.error || !(p.points > 0)) return;
  rankOf(address).then((k) => { const el = $('#rank'); if (el && out.dataset.address === address) el.textContent = k > 0 ? ` · Rank #${k.toLocaleString('en-US')}` : k === 0 ? ` · Outside the top ${BOARD}` : ''; });
}
let shownPts = null, clockTimer = 0;   // the points row on screen, and the timer for the moment its day settles
function paintPoints(address, p) {
  paint('#c-pts', pointsRow(p, address)); fillRank(address, p);
  shownPts = { address, p };
  clearTimeout(clockTimer);
  // once the day settles the row is read again: the countdown gives way to the day's TAC and its Claim button
  const at = p.clock?.settleAt;
  if (at > Date.now()) clockTimer = setTimeout(() => settledDay(address, at), at - Date.now() + 5e3);
}
async function settledDay(address, was) {
  for (let i = 0; i < 5 && out.dataset.address === address; i++) {
    kept.delete('cap'); kept.delete(`points:${address}`);
    const p = await readPoints(address);
    if (out.dataset.address !== address) return;
    if (!p.error && p.clock?.settleAt !== was) { paintPoints(address, p); tot.pts = p.owed; paintTotal(); return; }
    await sleep(60e3);   // the day's TAC is counted a little after its clock
  }
}
// the countdown on the row keeps time between repaints
setInterval(() => { const el = $('#c-pts .clock'); if (el && shownPts && out.dataset.address === shownPts.address && shownPts.p.clock) el.textContent = clockLine(shownPts.p.clock); }, 60e3);

const COIN = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#0a0a0a"/><circle cx="16" cy="16" r="13" fill="none" stroke="#f4efe6" stroke-width="2.5"/><path d="M17.5 7L13 22.5Q13 25 18 24" fill="none" stroke="#f7931a" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 11L21 11" stroke="#f7931a" stroke-width="2.4" stroke-linecap="round"/></svg>')}`;
function confetti() {
  if (calm) return;
  $('#fx')?.remove();
  const cv = document.createElement('canvas'), W = innerWidth, H = innerHeight, dpr = Math.min(2, devicePixelRatio || 1);
  cv.id = 'fx'; cv.setAttribute('aria-hidden', 'true'); cv.width = W * dpr; cv.height = H * dpr;
  const n = Math.max(40, Math.min(150, Math.round(W / 9))), g = cv.getContext('2d'), img = new Image();
  cv.dataset.coins = String(n);
  g.scale(dpr, dpr);
  document.body.append(cv);
  const coins = Array.from({ length: n }, () => ({ x: Math.random() * W, y: -40 - Math.random() * H * 0.7, s: 18 + Math.random() * 18, vy: 190 + Math.random() * 230, sway: 16 + Math.random() * 38, ph: Math.random() * 6.28, spin: 3 + Math.random() * 5, a: Math.random() * 6.28 }));
  let last = performance.now();
  const t0 = last, frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    g.clearRect(0, 0, W, H);
    let live = 0;
    for (const c of coins) {
      c.y += c.vy * dt; c.vy += 90 * dt; c.a += c.spin * dt;
      if (c.y > H + 40) continue;
      live++;
      g.save();
      g.translate(c.x + Math.sin(c.ph + (now - t0) / 600) * c.sway, c.y); g.rotate(Math.sin(c.a) * 0.4); g.scale(Math.cos(c.a * 1.3), 1);
      g.drawImage(img, -c.s / 2, -c.s / 2, c.s, c.s);
      g.restore();
    }
    cv.dataset.live = String(live);
    if (live && now - t0 < 9000 && cv.isConnected) requestAnimationFrame(frame); else cv.remove();
  };
  img.addEventListener('load', () => requestAnimationFrame(frame), { once: true });
  img.addEventListener('error', () => cv.remove(), { once: true });
  img.src = COIN;
}

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const txLink = (h) => `<a href="https://etherscan.io/tx/${h}" target="_blank" rel="noopener noreferrer">${h.slice(0, 10)}…${h.slice(-6)} ↗</a>`;
// A claim sent and not confirmed when its wait ran out, by (kind, address), with what the wait learned of it (`seen`: its sender and nonce): a press looks it up
// before sending another. It is 'pending' while a node still holds it; 'confirmed' or 'failed' by its receipt, which a speed-up in the wallet may have given under
// another hash (said in `hash`); 'gone' at once when a cancel took its place, and once none holds it and it has gone unconfirmed for a quarter of an hour (a node
// asked may not have seen one still going round).
const pendingOf = () => { try { const v = JSON.parse(store.get(PENDING) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
const pendingSet = (k, v) => { const all = pendingOf(); if (v) all[k] = v; else delete all[k]; store.set(PENDING, JSON.stringify(all)); };
async function pendingState({ hash, at, seen }) {
  let t;
  try { t = await wallet.trace(hash, seen, { read: (m, q) => readRpc(m, q, undefined, { health }) }); } catch { return { state: 'pending', hash }; }
  if (t.landed) return { state: t.landed.status === '0x1' ? 'confirmed' : 'failed', hash: t.landed.transactionHash || hash };
  if (t.replaced) return { state: 'gone', hash };
  return { state: (t.dropped || t.unknown) && Date.now() - at > 10 * 60e3 ? 'gone' : 'pending', hash };
}
async function signedIn(address) {
  if (!W.account && !(await connect.connect())) throw new UserStopped();
  const mine = String(W.account || '').toLowerCase();
  if (!mine) throw new Error('Your wallet did not share an account.');
  if (mine !== address) throw new Error(`Your wallet is on ${short(mine)}. Switch it to ${short(address)} to claim.`);
}
// A wallet with no ETH cannot pay for the claim, and some wallets (Phantom) then fail with only "Unexpected error": say it plainly before asking the wallet.
async function gasCheck(address) {
  let bal = null;
  try { bal = BigInt(await readRpc('eth_getBalance', [address, 'latest'], undefined, { health })); } catch { return; }   // unreadable: let the wallet decide
  if (bal === 0n) throw new Error('This wallet has no ETH to pay the network fee. Send it a little ETH (about 0.003) on Ethereum, then claim.');
}
async function pointsTx(address, season = SEASON1) {
  const attempt = async (c) => {
    if (!c) throw new Error('Could not read your claim just now. Nothing was sent: try again in a moment.');
    // this season's claim goes to this season's own distributor, whatever the answer says; and for a season that has to be named, an answer that names another contract is not used
    if (season.named && String(c.distributor || '').toLowerCase() !== season.distributor.toLowerCase()) throw new Error('Claiming is not available right now. Nothing was sent.');
    const proof = c?.proof;
    if (!proofOk(proof) || !(big(c.cumulativeAmount) > 0n)) throw new Error('Nothing left to claim here.');
    const data = `0x2f52ebb7${word(c.cumulativeAmount)}${word(64)}${word(proof.length)}${proof.map((h) => h.replace(/^0x/, '').padStart(64, '0')).join('')}`;
    try { await call({ to: season.distributor, data, from: address }); } catch (e) {
      const sel = String(e?.data || '').slice(2, 10);
      if (e?.code !== 3) throw new Error('Could not check the claim before sending it. Nothing was sent.');
      throw Object.assign(new Error(sel === '797dba54' ? 'Nothing left to claim here.' : 'The contract would refuse this claim. Nothing was sent.'), { stale: sel === '7ca55c77' });
    }
    return wallet.sendTx({ to: season.distributor, data, from: address });
  };
  const read = () => get(`${season.path}claim/${address}`);
  try { return await attempt(await read()); } catch (e) {
    if (!e.stale) throw e;
    try { return await attempt(await read()); } catch (e2) { throw e2.stale ? new Error('The reward list just updated. Try again in a minute.') : e2; }
  }
}
let claiming = false;
async function claim(kind, address, btn, to = '') {
  if (claiming) return false;
  claiming = true;
  const label = btn.textContent, amt = btn.dataset.amt;
  let dest = null;
  let hash = null;
  const say = (html) => { const d = $('#done'); if (!d || out.dataset.address !== address) return; d.querySelector('.note-claim')?.remove(); d.insertAdjacentHTML('afterbegin', html); };
  btn.disabled = true;
  try {
    if (to !== '') {
      btn.textContent = 'Looking it up…'; dest = (await identify(to)).address;
      if (NO_SEND.includes(dest)) throw new Error('TAC sent to that address could not be recovered. Use another address.');
      // a name is sent to only on a second press, once the address it points at has been shown and is still the same
      const seen = `${to.trim().toLowerCase()}>${dest}`;
      if (!/^0x[0-9a-fA-F]{40}$/.test(to.trim()) && btn.dataset.confirmed !== seen) {
        const before = btn.dataset.confirmed?.startsWith(`${to.trim().toLowerCase()}>`);
        btn.dataset.confirmed = seen; btn.textContent = label;
        say(`<p class="note-claim st ${before ? 'warn' : 'mute'}">${esc(to.trim())} ${before ? 'now points at' : 'is'} <b>${esc(dest)}</b>. Check it, then press again.</p>`);
        return false;
      }
    }
    await signedIn(address);
    await gasCheck(address);
    btn.textContent = 'Confirm in your wallet…'; react('think');
    const send = (t) => wallet.sendTx({ to: t.to, data: t.data, from: address });
    const key = `${kind}:${address}`, earlier = pendingOf()[key], was0 = earlier ? await pendingState(earlier) : null, state = was0?.state ?? null;
    if (state === 'pending') { hash = earlier.hash; throw Object.assign(new Error('Your earlier claim is not confirmed yet. Wait for it, or speed it up or cancel it in your wallet, before claiming again.'), { still: true }); }
    if (earlier) pendingSet(key, null);
    // an earlier claim that went through is this press's own only for the same amount (an airdrop is claimed once): points that have accrued since are sent for
    const went = state === 'confirmed' && (kind === 'airdrop' || earlier.wei === btn.dataset.wei);
    hash = went ? was0.hash : kind === 'airdrop' ? (await (dest ? air.claimTo(address, dest, { send }) : air.claim(address, { from: address, send }))).txHash : await pointsTx(address, kind === 'points2' ? SEASON2 : SEASON1);
    btn.textContent = 'Claiming…'; say(`<p class="note-claim st mute">Claiming ${esc(amt)} TAC · ${txLink(hash)}</p>`);
    const rc = await wallet.receipt(hash).catch((e) => { pendingSet(key, { hash, at: Date.now(), seen: e?.seen || null, wei: btn.dataset.wei }); throw e; });   // not confirmed when the wait ran out: kept, so a press does not send it twice
    if (rc.status !== '0x1') throw new Error(`The transaction failed (${hash.slice(0, 10)}…). Nothing was claimed.`);
    $('#done')?.querySelector('.note-claim')?.remove();
    // claimed TAC is public: the next step offered is making it private (the TAC page: one signature onto the Tacit chain)
    $('#done')?.insertAdjacentHTML('beforeend', `<p class="done"><b>Claimed ${esc(amt)} TAC${dest ? ` to ${addrView(dest, 4, 6)}` : ''}</b>${txLink(hash)}${dest ? '' : '<button class="linkbtn" type="button" data-watch>Add TAC to wallet</button>'}<a class="linkbtn" href="/tac/#private">Stake it privately</a></p>`);
    said(`Claimed ${amt} TAC`); react('up', 4200); confetti();
    if (!dest) farmClaimed(BigInt(btn.dataset.wei || 0));
    const was = BigInt(btn.dataset.wei || 0);
    if (kind === 'points2') {
      // season 2's claim is read back on its own: season 1's row and the airdrop's are left as they are
      let s2;
      for (let i = 0; i < 5; i++) {
        kept.delete(`points2:${address}`);
        await sleep(i ? 2500 : 1500);
        s2 = await readSeason2(address);
        if (!(s2?.state === 'live' && s2.owed >= was)) break;
      }
      if (s2 && out.dataset.address === address) { paint('#c-pts2', season2Row(s2, address)); tot.pts2 = owed2(s2); paintTotal(); }
      return true;
    }
    let a, p;
    for (let i = 0; i < 5; i++) {
      kept.delete(`airdrop:${address}`); kept.delete(`points:${address}`);
      await sleep(i ? 2500 : 1500);
      [a, p] = await Promise.all([readAirdrop(address), readPoints(address)]);
      if (!(kind === 'airdrop' ? a.claimable : !p.error && p.owed >= was)) break;
    }
    if (out.dataset.address === address) {
      paint('#c-air', airdropRow(a, address)); paintPoints(address, p);
      tot.air = a.claimable ? BigInt(a.amountWei) : 0n; tot.pts = p.error ? 0n : p.owed; tot.bad = a.reason === 'error' || !!p.error || tot.bad; paintTotal();
    }
    return true;
  } catch (e) {
    const soft = e instanceof UserStopped || e.still;
    react(soft ? 'idle' : 'shake');
    say(`<p class="note-claim st ${soft ? 'mute' : 'warn'}">${esc(e.message || 'The claim did not go through.')}${hash ? ` · ${txLink(hash)}` : ''}</p>`);
    btn.textContent = label;
    return false;
  } finally { claiming = false; if (btn.isConnected) btn.disabled = false; }
}

// both seasons in one press: two separate distributors, so two transactions, one after the other. The second is sent only once the first has confirmed.
const bothBtns = (address) => {
  const a = $('#c-pts [data-claim="points"]'), b = $('#c-pts2 [data-claim="points2"]');
  return a && b && a.dataset.addr === address && b.dataset.addr === address ? [a, b] : null;
};
function paintBoth() {
  const el = $('#c-both'); if (!el) return;
  const address = out.dataset.address, pair = address && bothBtns(address);
  if (!pair) { if (!claiming) el.innerHTML = ''; return; }
  const sum = pair.reduce((n, b) => n + BigInt(b.dataset.wei || 0), 0n);
  el.innerHTML = `<p class="both"><button class="act" type="button" data-both data-addr="${esc(address)}">Claim both seasons · ${esc(tac(sum))} TAC</button><span class="mute">Two transactions, one after the other.</span></p>`;
}
async function claimBoth(address, btn) {
  if (claiming) return;
  const pair = bothBtns(address); if (!pair) return;
  const label = btn.textContent, say = (html) => { const d = $('#done'); if (!d || out.dataset.address !== address) return; d.querySelector('.note-claim')?.remove(); d.insertAdjacentHTML('afterbegin', html); };
  btn.disabled = true; btn.textContent = 'Season 1…';
  try {
    if (!(await claim('points', address, pair[0]))) return;   // its own message says why; season 2 is left for another press
    const second = bothBtns(address)?.[1] ?? $('#c-pts2 [data-claim="points2"]');
    if (!second || second.dataset.addr !== address) return;
    btn.textContent = 'Season 2…';
    if (!(await claim('points2', address, second))) say('<p class="note-claim st warn">Season 1 went through. Season 2 did not: press its Claim button to try it again.</p>');
  } finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = label; } paintBoth(); }
}

const json = (url) => fetch(url, { signal: AbortSignal.timeout(8e3) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const farmFacts = () => keep('farm', () => readPrecision(call));
const ICONS = new Set(['tac', 'tacd', 'tace', 'eth', 'teth', 'cusd', 'cbtc']);
const pairIcons = (ids) => `<span class="pairtk">${ids.filter((i) => ICONS.has(i)).map((i) => `<svg class="tk" aria-hidden="true"><use href="#tk-${i}"/></svg>`).join('')}</span>`;
const dot = (on) => `<i class="sd${on ? ' on' : ''}"></i>`;
function noteFarm(f) {
  farmNow = f; paintNext();
  $('#farm-apr').textContent = f?.live ? aprText(f.apr) : f ? '—' : '';
  $('#farm-d').innerHTML = f?.live ? `${dot(true)}Public · ${tac(f.perDay, 0)} TAC a day` : f ? `${dot(false)}Public · between reward periods` : 'Public';
}
let PRIV = [], PROG = null;
function paintPrivate(list) {
  PRIV = list;
  const host = $('#farms'), h = list.map((x) => `<a class="ern" data-priv href="/#farm/private-${x.pid}">${pairIcons(x.icons)}<span class="rt"><b>${esc(x.name)}</b><small>${dot(true)}Private · ${Math.round(x.perDay).toLocaleString('en-US')} TAC a day</small></span><span class="ra"><b class="apr">${aprText(x.apr)}</b><small>APR now</small></span><span class="go o">Farm</span></a>`).join('');
  if (host.__priv === h) return;
  host.__priv = h;
  $$('#farms [data-priv]').forEach((e) => e.remove());
  host.insertAdjacentHTML('beforeend', h);
}
// The holder's own private positions (rewards/farms.js): loaded on the first press, so the page reads nothing more until then
// with no wallet connected here, the visitor chooses among the browser's wallets (the sign-in sheet's own picker)
const pickProvider = (list) => { const mine = wallet.available().find((w) => w.provider === W.prov)?.info?.uuid; return mine && list.some((x) => x.uuid === mine) ? mine : import('/trade/key.js?cb=98e2e1c2').then((m) => m.pickWalletSheet(list)); };
let farmsP = null;
const openFarms = () => (farmsP ||= import('/rewards/farms.js?cb=0430c010').then((m) => { const f = m.mountFarms($('#pf-mine'), { pick: pickProvider, names: () => new Map(PRIV.map((x) => [x.pid, x.name])), pair: (pid) => { const icons = PRIV.find((x) => String(x.pid) === String(pid))?.icons || []; return icons.length ? pairIcons(icons) : ''; }, program: () => PROG, wallet, W, connect: () => connect.connect() }); $('#pf-mine [data-pf="open"]')?.click(); return f; })
  .catch((err) => { farmsP = null; console.warn('your positions:', err?.message || err); }));
$('#pf-mine').addEventListener('click', (e) => {
  if (farmsP || !e.target.closest('[data-pf="open"]')) return;
  e.stopImmediatePropagation();
  openFarms();
});
// a private farm's row opens the panel here with that farm in the join form (a new tab still goes to the front page's)
$('#farms').addEventListener('click', (e) => {
  const a = e.target.closest('a[data-priv]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  e.preventDefault();
  const pid = /private-(\d+)/.exec(a.getAttribute('href'))?.[1], row = $('#pf-row');
  row.open = true; row.scrollIntoView({ behavior: 'smooth', block: 'start' });
  openFarms().then((f) => f?.choose(pid));
});
function notePoints(c) {
  if (!c?.program) return;
  const over = c.programDay > c.programDays;
  // season 1's program is over while season 2's runs: from its first day to its last the row speaks of season 2's days (90, a 100,000 TAC base pot, the same scoring), by the clock
  const day2 = Math.floor((Date.now() - START2) / 86400e3) + 1;
  if (over && day2 >= 1 && day2 <= DAYS2) {
    $('#pts-f').textContent = tac(POT2_DAY, 0);
    pot2().then((p) => { if (p && $('#pts-f')) $('#pts-f').textContent = tac(p.total, 0); });
    $('#pts-s').innerHTML = `${dot(true)}Season 2 · Day ${day2} of ${DAYS2} · Starfish, proving, liquidity and .wei names`;
    return;
  }
  $('#pts-f').textContent = over ? '' : tac(BigInt(c.program.dayBudgetWei || 0), 0);
  $('#pts-s').innerHTML = over ? `${dot(false)}The program has ended` : `${dot(true)}Day ${c.programDay} of ${c.programDays} · split by points`;
}
const noteTasks = (t) => { $('#tk-f').textContent = t && !(t.endSec && Date.now() / 1000 >= t.endSec) ? tac(t.left, 0) : '—'; };
const noteBtcHold = (h) => { if (!h) return; $('#tb-row').hidden = false; $('#tb-f').textContent = h.perTeth >= 10 ? Math.round(h.perTeth) : +h.perTeth.toFixed(2); const on = (d) => new Date(d * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); $('#tb-what').textContent = `Bridge tETH to Bitcoin and hold it there: TAC each day${h.lastDay ? ` until ${on(h.lastDay)}` : ''}`; $('#tb-back').textContent = h.joinBy ? `Already there? Earlier days count if you join by ${on(h.joinBy)}` : ''; };
const noteBtcPool = (h) => { if (!h) return; $('#tbl-row').hidden = false; $('#tbl-f').textContent = h.perTeth >= 10 ? Math.round(h.perTeth) : +h.perTeth.toFixed(2); $('#tbl-what').textContent = `Put tETH and TAC in the pool on Bitcoin: TAC each day on the tETH${h.lastDay ? ` until ${new Date(h.lastDay * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}` : ''}, while it stays in`; };
// Starfish V2 deposit points: a row of their own, hidden while the points service does not answer for them. The account shown is the one looked up, else the wallet's.
let sfNow = null;
const sfN = (x) => (x > 0 && x < 10 ? x.toLocaleString('en-US', { maximumFractionDigits: 2 }) : Math.round(x).toLocaleString('en-US'));
function paintStarfishMine() {
  const el = $('#sf-b');
  if (!el || !sfNow) return;
  const who = $('#out').dataset.address || (W.account ? W.account.toLowerCase() : null), list = sfNow.accounts;
  const i = list.findIndex((a) => a.address === who), m = list[i];
  const row = (a, k) => `<li${a.address === who ? ' class="me"' : ''}><button type="button" data-q="${esc(a.address)}"><span class="k">#${k}</span><span class="a">${addrFlat(a.address, 4, 6)}</span><b class="num">${sfN(a.points + a.unlocking)}</b></button></li>`;
  const mine = !who ? '' : `<p class="st sf-me">${addrView(who, 4, 6)} · ${m ? `<b class="num">${sfN(m.points)}</b> points${m.unlocking > 0 ? ` · ${sfN(m.unlocking)} more unlocking` : ''} · #${i + 1}` : 'no Starfish points yet'}</p>`;
  const h = `<p class="st mute">Deposits into Starfish earn points, unlocking daily over ${sfNow.unlockDays} days.</p>${mine}`
    + (list.length ? `<ol class="board">${list.slice(0, 10).map((a, k) => row(a, k + 1)).join('')}${i >= 10 ? `<li class="gap" aria-hidden="true">⋯</li>${row(m, i + 1)}` : ''}</ol>` : '')
    + '<p class="more"><a href="/starfish/">Open Starfish →</a></p>';
  if (el.__h !== h) { el.__h = h; el.innerHTML = h; }
}
function noteStarfish(s) {
  sfNow = s;
  $('#sf-row').hidden = !s;
  if (!s) return;
  $('#sf-f').textContent = sfN(s.points + s.unlocking);
  paintStarfishMine();
}
function farmChanged() {
  kept.delete('farm');
  farmFacts().then(noteFarm, () => {});
  const address = out.dataset.address;
  if (address) readFarmFor(address).then((r) => { if (out.dataset.address === address) showStake(address, r); });
}
let earnTimer = 0;
function earnAgain() {
  clearTimeout(earnTimer);
  earnTimer = setTimeout(() => { if (!document.hidden) { kept.delete('farm'); readEarn(); } else earnAgain(); }, 120e3);
}
function readEarn() {
  earnAgain();
  const facts = farmFacts().catch(() => null);
  const spot = readSpot((calls) => Promise.all(calls.map((c) => call(c).catch(() => null))));
  facts.then(noteFarm);
  Promise.all([get('farm/program?network=mainnet'), spot, facts]).then(([prog, px, f]) => { PROG = prog; paintPrivate(privateFarms(prog, f?.tacEth || 0, px)); }, () => paintPrivate([]));
  capNow().then(notePoints, () => {});
  readTasks(json).then(noteTasks, () => noteTasks(null));
  readBtcHold(json).then(noteBtcHold, () => {});
  readBtcPool(json).then(noteBtcPool, () => {});
  readStarfish(json).then(noteStarfish, () => noteStarfish(null));
}

const ETH_USD = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419';
const farm = $('#farm'), farmSum = $('#farm-s'), farmNote = $('#farm-note');
let farmUi = null, farmFor = null, farmSeq = 0, ethUsd = 0, hasStake = false;
const eth4 = (wei) => (Number(wei) / 1e18).toLocaleString('en-US', { maximumSignificantDigits: 3 });
const wordOf = (a) => a.slice(2).toLowerCase().padStart(64, '0');
function mountedFarm() {
  return farmUi ||= Promise.all([import('/trade/farm.js?cb=24f0dba5'), import('/trade/util.js?cb=9c8b4133'), import('/evm-trade-venues.js?cb=59ea4223'),
    call({ to: ETH_USD, data: '0xfeaf968c' }).then((r) => { ethUsd = Number(BigInt(`0x${r.slice(66, 130)}`)) / 1e8; }, () => {})])
    .then(([{ mountFarm }, U, E]) => {
      const ethCall = (to, data, block = 'latest', o = {}) => U.rpc('eth_call', [{ to, data, ...(o.from ? { from: o.from } : {}), ...(o.value ? { value: `0x${BigInt(o.value).toString(16)}` } : {}) }, block]);
      const batch = async (calls) => E._internal.decAggregate3(await ethCall(E.MULTICALL3, E._internal.encAggregate3(calls)), calls.length);
      const done = () => { react('up', 3000); said('Farm updated'); showFarm(); farmChanged(); };
      return mountFarm($('#farm-host'), { ethCall, batch, rpc: U.rpc, api: U.api, wallet, W, connect: () => connect.connect(), fmtUnits: U.fmtUnits, parseUnits: U.parseUnits, esc, usd: U.usd, ethUsd: () => ethUsd, txLink, onDone: done, refarm: true });
    })
    .catch((e) => { farmUi = null; throw e; });
}
async function showFarm(extra = 0n) {
  const mine = W.account ? W.account.toLowerCase() : null, my = ++farmSeq;
  if (!mine) { farmSum.textContent = ''; hasStake = false; return; }
  const [held, staked, earned, lp] = await Promise.all([[TAC, '0x70a08231'], [FARM, '0x98807d84'], [FARM, '0x008cc262'], [POOL, '0x70a08231']].map(([to, sel]) => call({ to, data: `${sel}${wordOf(mine)}` }).then(BigInt, () => 0n)));
  if (my !== farmSeq || (W.account || '').toLowerCase() !== mine) return;
  const shown = held > extra ? held : extra;
  hasStake = staked > 0n || earned > 0n || lp > 0n;
  farmSum.textContent = shown > 0n ? `${tac(shown)} TAC held` : hasStake ? 'Your stake' : '';
}
async function openFarm() {
  const want = farmFor; farmFor = null;
  farmNote.textContent = '';
  try {
    const f = await mountedFarm();
    if (!W.account) return;
    const r = await f.pairWith(want, { settle: want != null });
    if (!r) farmNote.textContent = want != null ? 'Your TAC has not arrived yet. Close this and open it again in a moment.' : '';
    else if (r.mode === 'tac') farmNote.textContent = 'This wallet has no spare ETH to pair with the TAC. Liquidity takes both, so add ETH first.';
    else if (r.left > 0n) farmNote.textContent = `Your ETH covers ${tac(r.tac)} of the ${tac(r.all)} TAC. All of it needs ${eth4(r.need)} ETH.`;
  } catch { $('#farm-host').innerHTML = '<p class="note err">Could not load the farm. <a href="/#farm/public">Open it on the front page</a>.</p>'; }
}
farm.addEventListener('toggle', () => { if (farm.open) openFarm(); });
$('#farm-host').addEventListener('input', () => { farmNote.textContent = ''; });
const toFarm = () => setTimeout(() => farm.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'nearest' }), 350);
function farmClaimed(wei) {
  farmFor = wei > 0n ? wei : null;
  showFarm(wei).then(() => { if (farm.open) openFarm(); else farm.open = true; toFarm(); });
}
function openEarn() { const d = $('#earn'); d.open = true; d.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' }); d.querySelector('summary').focus({ preventScroll: true }); }
function openTheFarm() { if (!farm.open) farm.open = true; toFarm(); farm.querySelector('summary').focus({ preventScroll: true }); }
if (location.hash === '#farm') farm.open = true;
addEventListener('hashchange', () => { if (location.hash === '#farm') openTheFarm(); });

const dayName = (n) => new Date(n * 86400e3).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
async function paintDays(d) {
  const el = d.querySelector('.days'), a = d.dataset.days;
  if (el.dataset.done === a) return;
  el.innerHTML = '<p class="st mute">Loading…</p>';
  const r = await keep(`days:${a}`, () => get(`points/${a}/days`));
  if (!el.isConnected) return;
  if (!r || !Array.isArray(r.days)) { el.innerHTML = '<p class="st warn">Could not load this. Close it and open it again.</p>'; return; }
  const list = r.days.slice(0, 14);
  el.innerHTML = list.length ? `<ul class="rows">${list.map((x) => `<li><span>${dayName(x.day)}</span><b class="num">+${Number(x.points).toLocaleString('en-US', { minimumFractionDigits: Number(x.points) < 10 ? 2 : 1, maximumFractionDigits: Number(x.points) < 10 ? 2 : 1 })}</b><span class="m">${x.settled ? (x.tacWei == null ? '—' : `${tac(BigInt(x.tacWei), 4)} TAC`) : 'in progress'}</span></li>`).join('')}</ul>${list.some((x) => x.settled && x.tacWei == null) ? '<p class="st mute">A dash means that day’s TAC is in the total above but not shown by day.</p>' : ''}${r.days.length > 14 ? `<p class="st mute">The latest 14 of ${r.days.length} days.</p>` : ''}` : '<p class="st mute">No days yet.</p>';
  el.dataset.done = a;
}
async function paintBoard() {
  const el = $('#lb-b'), who = out.dataset.address;
  if (!el || el.dataset.done === '1') return;
  el.innerHTML = '<p class="st mute">Loading…</p>';
  const b = await board();
  if (!el.isConnected) return;
  if (!b) { el.innerHTML = '<p class="st warn">Could not load this. Close it and open it again.</p>'; return; }
  const i = b.findIndex((e) => String(e.address).toLowerCase() === who);
  const row = (e, k) => `<li${String(e.address).toLowerCase() === who ? ' class="me"' : ''}><button type="button" data-q="${esc(e.address)}"><span class="k">#${k}</span><span class="a">${addrFlat(e.address, 4, 6)}</span><b class="num">${Math.round(e.points).toLocaleString('en-US')}</b></button></li>`;
  el.innerHTML = `<ol class="board">${b.slice(0, 10).map((e, k) => row(e, k + 1)).join('')}${i >= 10 ? `<li class="gap" aria-hidden="true">⋯</li>${row(b[i], i + 1)}` : ''}</ol>`;
  el.dataset.done = '1';
}
const seasonTwoLive = () => { const d = Math.floor((Date.now() - START2) / 86400e3) + 1; return d >= 1 && d <= DAYS2; };
const inForce = (list, day) => (list || []).filter((e) => e.fromDay <= day).sort((a, b) => b.fromDay - a.fromDay)[0];
async function paintEarn() {
  const el = $('#earn-b');
  if (!el || el.dataset.done === '1') return;
  el.innerHTML = '<p class="st mute">Loading…</p>';
  const c = await capNow().catch(() => null);
  if (!el.isConnected) return;
  const P = c?.program;
  if (!P?.rates) { el.innerHTML = '<p class="st warn">Could not load this. Close it and open it again.</p>'; return; }
  const day = c.day, wts = inForce(P.weights, day)?.weights || {}, caps = inForce(P.addressDayCaps, day)?.caps || {}, shares = inForce(P.categoryShareCaps, day)?.caps || {};
  const pot = tac(BigInt(P.dayBudgetWei || 0), 0), n = (x) => Math.round(x).toLocaleString('en-US');
  const note = (k) => `${wts[k] != null && wts[k] !== 1 ? ` · ${wts[k]}×` : ''}${caps[k] ? ` · up to ${caps[k]} ETH a day per address` : ''}${shares[k] ? ` · together at most ${Math.round(shares[k] * 100)}% of a day’s ${pot} TAC` : ''}`;
  const mark = (id) => `<svg class="tk sm inl" aria-hidden="true"><use href="#tk-${id}"/></svg>`;
  const chains = [[1, 'c-eth', 'Ethereum'], [8453, 'c-base', 'Base'], [4663, 'c-rh', 'Robinhood Chain']].map(([, id, name]) => `<svg class="tk xs inl" role="img" aria-label="${name}"><title>${name}</title><use href="#${id}"/></svg>`).join('');
  const ways = [
    ['holding', 'Hold ETH in the private pools', '/#points', (r) => `${n(r)} points per ETH a day, proven on your device`, mark('eth')],
    ['wrap', 'Wrap ETH into the Tacit pool', '/#private', (r) => `${n(r)} points per ETH`, mark('eth')],
    ['evmpooldeposit', 'Deposit ETH in a device pool', '/#device', (r) => `${n(r)} points per ETH`, mark('eth'), ` ${chains}`],
    ['zswapeth', 'Buy TAC with ETH (Precision pool)', '/?from=ETH&to=TAC', (r) => `${n(r)} points per ETH`, mark('eth')],
    ['cbtcmint', 'Post a bond toward cBTC', '/vault/#btc', (r) => `${n(r)} points per wstETH${P.rates.cbtchold ? `, then ${n(P.rates.cbtchold)} a day while it stays posted` : ''}`, mark('cbtc')],
    ['cusdmint', 'Borrow cUSD', '/vault/#btc', (r) => `${n(r)} points per dollar, when you send the loan yourself`, mark('cusd')],
  ].filter(([k]) => P.rates[k] && wts[k] !== 0);
  const WORDS = { holding: 'holding ETH in the private pools', cbtchold: 'keeping bonds posted', zswapeth: 'buying TAC', cusdmint: 'borrowing', cbtcmint: 'posting bonds', weiname: '.wei names', pmbet: 'bets', pmcreate: 'markets', wrap: 'wrapping ETH', evmpooldeposit: 'pool deposits', btcpool: 'the Bitcoin pool' };
  const orList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}`);
  const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
  const upcoming = (P.budgets || []).filter((e) => e.fromDay > day).sort((a, b) => a.fromDay - b.fromDay)[0], live = inForce(P.budgets, day);
  const entry = live?.groups?.length ? live : upcoming?.groups?.length ? upcoming : null;
  const perPoint = (w) => `${(Number(BigInt(w) / 10n ** 12n) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 4 })} TAC a point`;
  const reserved = [live, upcoming].filter((e) => e?.groups?.length).map((entry) => `<p class="st mute">${entry.fromDay > day ? `From ${dayName(entry.fromDay)}, part` : 'Part'} of each day’s ${pot} TAC is set aside: ${entry.groups.map((g) => `${Math.round(g.share * 100)}%${g.capped ? ' at most' : ''} for ${andList(g.activities.map((a) => WORDS[a] || a))}${g.maxWeiPerPoint ? ` (up to ${perPoint(g.maxWeiPerPoint)}${g.topWeiPerPoint && BigInt(g.topWeiPerPoint) > BigInt(g.maxWeiPerPoint) ? `, and ${perPoint(g.topWeiPerPoint).replace(' TAC a point', '')} when the day has TAC left over` : ''})` : ''}`).join(' and ')}. ${entry.groups.some((g) => g.capped) ? 'A share that is not used is not paid out.' : 'A share that is not used goes back to everyone else.'}</p>`).join('');
  if (seasonTwoLive()) {
    // season 2 pays four pockets and the .wei names' pot, not a points race on a base pot: what each pays for and where to do it
    const row = (to, lead, label, what) => `<li><a href="${to}">${lead}${esc(label)}</a><span class="m">${esc(what)}</span></li>`;
    el.innerHTML = `<ul class="rows ways">`
      + row('/starfish/', mark('eth'), 'Deposit in Starfish (V2 beta)', 'TAC every day for the Starfish points your deposit unlocks, the longer the lock the more')
      + row('/prove/', mark('tac'), 'Run a prover or mine salts', 'TAC for Bitcoin block proofs, mining proofs and salts, and keeping a machine attached')
      + row('/farm/', mark('tac'), 'Add liquidity to the TAC/ETH pool', 'TAC every day by the value you hold in the pool: nothing to stake')
      + row('/ceremony/', mark('tac'), 'Join the setup ceremony', 'TAC for contributions to the proving-key ceremony')
      + row('https://wei.is/', mark('eth'), 'Register a .wei name', 'TAC for each .wei name registered, the earlier the more: a name is an ID that points at your Tacit ID')
      + `</ul><p class="st mute">Each is paid daily from its own fixed pot for 90 days from 22 Dec 2026. Season 1 points, and everything already earned in it, stay claimable.</p>`;
    el.dataset.done = '1';
    return;
  }
  const tiers = P.holder?.tiers || [];
  el.innerHTML = `<ul class="rows ways">${ways.map(([k, label, to, f, lead, tail = '']) => `<li><a href="${to}">${lead}${esc(label)}${tail}</a><span class="m">${f(P.rates[k] * (wts[k] ?? 1))}${esc(note(k))}</span></li>`).join('')}</ul>`
    + reserved
    + (tiers.length ? `<p class="st mute">Holding ${orList(tiers.map((t) => n(t.tac)))} public TAC at the same address for a day multiplies that day’s points by ${orList(tiers.map((t) => `${t.multiplier}×`))}. ` : '<p class="st mute">')
    + `Early activity counts up to ${P.earlyBonus?.max ?? 1}×. Each day’s pot is split by points.</p>`;
  el.dataset.done = '1';
}
document.addEventListener('toggle', (e) => {
  const d = e.target;
  if (!(d instanceof HTMLDetailsElement) || !d.open) return;
  if (d.id === 'lb') paintBoard(); else if (d.id === 'earn') paintEarn(); else if (d.dataset.days) paintDays(d);
}, true);

let wmsgTimer = 0;
function wsay(html, bad = false) {
  const el = $('#wmsg'); if (!el) return;
  clearTimeout(wmsgTimer);
  el.className = `wmsg${bad ? ' bad' : ''}`; el.innerHTML = html;
  if (html) wmsgTimer = setTimeout(() => { el.innerHTML = ''; }, 9000);
}
function paintWallet() {
  paintStarfishMine();
  const el = $('#wl'); if (!el) return;
  const mine = W.account ? W.account.toLowerCase() : null, asked = out.dataset.address;
  el.innerHTML = !mine || !asked ? '' : mine === asked ? '<span class="ok">Your wallet is on this account</span>'
    : `Your wallet is on ${addrView(mine, 4, 6)}.<button type="button" data-mine>Look up mine</button><button type="button" data-switch>Switch account</button>`;
  if (asked) paintFarmRow(asked);
}
function lookMine() {
  if (!W.account) return;
  const a = W.account.toLowerCase();
  input.value = a; showHints(''); run(a);
}
let seenAccount = null;
function onWallet() {
  const acct = W.account ? W.account.toLowerCase() : null, fresh = !!acct && acct !== seenAccount;
  seenAccount = acct;
  paintWallet(); showFarm(); showRecent(); farmUi?.then((f) => f.refresh()).catch(() => {});
  if (fresh && farm.open) openFarm();
  if (fresh) { if (!input.value.trim() && !out.innerHTML) lookMine(); else react('wink', 1600); }
}
async function switchAccount() {
  const prov = W.prov;
  if (!prov) { connect.connect(); return; }
  if (prov.isWalletConnect) { wsay('Switch accounts in your wallet app, then press Claim.'); return; }
  try { await prov.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] }); }
  catch (e) { if (e?.code !== 4001) wsay('Switch accounts in your wallet, then press Claim.'); }
}

const input = $('#q'), go = $('#go'), out = $('#out'), hints = $('#hints'), recent = $('#recent'), note = $('#note');
// a phone's bar is too narrow for the whole placeholder; the chips and the label still say which names work
const fullHint = input.placeholder, phone = matchMedia('(max-width: 480px)');
const hint = () => { input.placeholder = phone.matches ? '0x address or name.eth' : fullHint; };
hint(); phone.addEventListener('change', hint);
const said = (t) => { note.textContent = ''; setTimeout(() => { note.textContent = t; }, 30); };
const recents = () => { try { const l = JSON.parse(store.get(RECENT) || '[]'); return Array.isArray(l) ? l.filter((x) => typeof x === 'string').slice(0, 6) : []; } catch { return []; } };
const remember = (q) => store.set(RECENT, JSON.stringify([q, ...recents().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 6)));
function showRecent() {
  const l = recents(), empty = !out.innerHTML && !input.value.trim(), own = empty && !W.account ? '<button type="button" class="chip own" data-own>Connect wallet</button>' : '';
  recent.innerHTML = empty && (l.length || own) ? `${own}${l.map((q) => `<button type="button" class="chip" data-q="${esc(q)}">${q.length > 22 ? addrFlat(q, 4, 6) : esc(q)}</button>`).join('')}${l.length ? '<button type="button" class="chip x" data-clear aria-label="Clear recent lookups">×</button>' : ''}` : '';
  recent.dataset.ready = '1';
}
function showHints(v) {
  hints.innerHTML = /^[a-z0-9][a-z0-9-]{1,62}$/i.test(v) && !/^0x/i.test(v) ? ['eth', 'wei', 'gwei'].map((t) => `<button type="button" class="chip" data-q="${esc(`${v.toLowerCase()}.${t}`)}">${esc(v.toLowerCase())}.${t}</button>`).join('') : '';
}

let seq = 0, ctl = null, last = '';
const unreserve = () => { delete document.documentElement.dataset.lookup; };
function clear() {
  unreserve(); seq++; ctl?.abort(); last = ''; out.innerHTML = ''; delete out.dataset.address; hints.innerHTML = ''; go.disabled = false;
  input.setAttribute('aria-invalid', 'false');
  paintStarfishMine();
  react('idle');
  try { history.replaceState(null, '', location.pathname); } catch { }
  showRecent();
}
async function run(raw) {
  const q = raw.trim(), my = ++seq;
  ctl?.abort(); ctl = new AbortController();
  input.setAttribute('aria-invalid', 'false');
  if (!q) { clear(); return; }
  last = q; hints.innerHTML = ''; recent.innerHTML = ''; go.disabled = true; out.innerHTML = SKELETON; delete out.dataset.address;
  react('think');
  try {
    const who = await identify(q);
    if (my !== seq) return;
    remember(q);
    out.dataset.address = who.address;
    out.innerHTML = `${whoLine(who, q)}${YOURS}`;
    tot = { address: who.address, air: null, pts: null, pts2: 0n, farm: null, bad: false }; stakeOf = null;
    paintWallet();
    try { history.replaceState(null, '', `?q=${encodeURIComponent(q)}`); } catch { }
    const a = readAirdrop(who.address), p = readPoints(who.address, ctl.signal);
    const can = { air: null, pts: null };
    let given = false;
    const answer = () => {
      if (my !== seq || given) return;
      if (can.air === true || can.pts === true) { given = true; react('up'); said('Something to claim'); }
      else if (can.air === false && can.pts === false) { given = true; react('down'); said('Nothing to claim'); }
      else if (can.air !== null && can.pts !== null) { given = true; react('idle'); }
    };
    a.then((s) => { if (my !== seq) return; paint('#c-air', airdropRow(s, who.address)); can.air = s.reason === 'error' ? undefined : !!s.claimable; answer(); tot.air = s.claimable ? BigInt(s.amountWei) : 0n; if (s.reason === 'error') tot.bad = true; paintTotal(); });
    p.then((v) => { if (my !== seq) return; paintPoints(who.address, v); can.pts = v.error ? undefined : v.owed > 0n; answer(); tot.pts = v.error ? 0n : v.owed; if (v.error) tot.bad = true; paintTotal(); });
    // season 2: asked beside the others and waited for by nothing (the lookup ends without it); its row is drawn when it answers, quietly, whatever it says
    readSeason2(who.address, ctl.signal).then((s2) => {
      if (my !== seq) return;
      paint('#c-pts2', season2Row(s2, who.address)); tot.pts2 = owed2(s2); paintTotal();
      earned2 = s2?.state === 'live' ? s2.earned : null; afterSettle2(who.address, earned2);
      if (owed2(s2) > 0n && !(can.air === true || can.pts === true)) { given = true; react('up'); said('Something to claim'); }
    }, () => {});
    const fm = readFarmFor(who.address);
    fm.then((r) => { if (my === seq) showStake(who.address, r); });
    await Promise.allSettled([a, p, fm]);
  } catch (e) {
    if (my !== seq) return;
    react('shake'); unreserve();
    input.setAttribute('aria-invalid', 'true');
    out.innerHTML = `<p class="err" role="alert">${esc(e.message || 'Something went wrong. Try again.')}</p>`;
  } finally { if (my === seq) go.disabled = false; }
}

let pause = 0, was = 0;
input.addEventListener('input', () => {
  clearTimeout(pause);
  const v = input.value.trim(), jumped = Math.abs(v.length - was) > 1;
  was = v.length;
  showHints(v); showRecent();
  if (!v) { clear(); return; }
  if (v === last) return;
  if (/^0x[0-9a-fA-F]{40}$/.test(v) || (jumped && /^\S+\.(eth|wei|gwei)$/i.test(v))) run(v);
  else if (/^\S+\.(eth|wei|gwei)$/i.test(v)) pause = setTimeout(() => { if (input.value.trim() === v && v !== last) run(v); }, 450);
});
input.addEventListener('focus', prime);
input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && input.value) { e.preventDefault(); input.value = ''; clear(); } });
document.addEventListener('keydown', (e) => { if (e.key === '/' && !/^(input|textarea|select)$/i.test(document.activeElement?.tagName || '') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); input.focus(); input.select(); } });
$('#f').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(pause); run(input.value); });
document.addEventListener('submit', (e) => { if (e.target.id === 'to-f') e.preventDefault(); });
document.addEventListener('input', (e) => { if (e.target.id === 'to-q') { const b = $('#to-f [data-claim]'); if (b) delete b.dataset.confirmed; } });

document.addEventListener('click', async (e) => {
  const chip = e.target.closest('[data-q]'), cp = e.target.closest('[data-copy]'), cl = e.target.closest('[data-claim]');
  if (chip) { input.value = chip.dataset.q; run(chip.dataset.q); return; }
  const both = e.target.closest('[data-both]');
  if (both) { claimBoth(both.dataset.addr, both); return; }
  if (e.target.closest('[data-own]')) { connect.connect(); return; }
  if (e.target.closest('[data-open-farm]')) { openTheFarm(); return; }
  if (e.target.closest('[data-earn]')) { e.preventDefault(); openEarn(); return; }
  if (e.target.closest('[data-clear]')) { store.set(RECENT, '[]'); showRecent(); return; }
  if (e.target.closest('[data-again]')) {
    const a = out.dataset.address;
    if (a && e.target.closest('[data-again]').dataset.again === '2') { kept.delete(`points2:${a}`); readSeason2(a).then((s2) => { if (s2 && out.dataset.address === a) { paint('#c-pts2', season2Row(s2, a)); tot.pts2 = owed2(s2); paintTotal(); } }); }
    else if (a) { kept.delete(`points:${a}`); readPoints(a).then((p) => { if (out.dataset.address === a) { paintPoints(a, p); tot.pts = p.error ? 0n : p.owed; paintTotal(); } }); }
    return;
  }
  if (cl) { const toward = cl.dataset.claim === 'airdrop-to'; claim(toward ? 'airdrop' : cl.dataset.claim, cl.dataset.addr, cl, toward ? $('#to-q').value.trim() || ' ' : ''); return; }
  if (e.target.closest('[data-to-show]')) { const f = $('#to-f'); f.hidden = false; e.target.closest('.to').hidden = true; $('#to-q').focus(); return; }
  if (e.target.closest('[data-watch]')) { wallet.watchAsset({ address: TAC, symbol: 'TAC', decimals: 18 }).catch(() => {}); return; }
  if (e.target.closest('[data-mine]')) { lookMine(); return; }
  if (e.target.closest('[data-switch]')) { switchAccount(); return; }
  if (cp) {
    const text = cp.dataset.copy, label = cp.textContent;
    try { await navigator.clipboard.writeText(text); } catch {
      const t = Object.assign(document.createElement('textarea'), { value: text }); document.body.append(t); t.select();
      try { document.execCommand('copy'); } catch { } t.remove();
    }
    cp.textContent = 'Copied'; said(cp.dataset.said || 'Address copied'); setTimeout(() => { cp.textContent = label; }, 1400);
  }
});

const asked = new URLSearchParams(location.search).get('q');
if (asked) { input.value = asked; run(asked); } else { showRecent(); if (matchMedia('(pointer: fine)').matches) input.focus({ preventScroll: true }); }
(window.requestIdleCallback || ((f) => setTimeout(f, 300)))(() => { prime(); board(); connect.restore().then(() => { if (!W.account && !out.innerHTML) unreserve(); }); });
readEarn();
