import { secp, keccak_256 } from '/vendor/tacit-deps.min.js';
import { makeConfidentialNames, makeMainnetCall, MAINNET_RPCS, NameError } from '/confidential-names.js?cb=5a3ba07b';
import { bodyType } from '/rpc-body.js';
import { makeTacAirdrop } from '/tac-airdrop.js';
import { makeConnect, UserStopped } from '/trade/connect.js?cb=80d09761';
import { rpc as readRpc } from '/trade/util.js?cb=d4b2bf29';
import { nodeHealth } from '/trade/rpc.js';
import { batchReads } from '/trade/batch.js';
import { TAC, POOL, FARM, aprText, readPrecision, readSpot, readStake, privateFarms } from '/trade/farm-read.js?cb=e6c499d7';
import { rememberOwed } from '/trade/rewards-dot.js?cb=220b00bc';
import { readTasks, readBtcHold, readBtcPool, starfishView } from '/rewards/earn.js?cb=9f54ad80';
import { POINTS_S2, readSfPoints, sfWalletPerDay, sfPointsRate, readLpS2, lpPerUsd, lpAprOf } from '/trade/lp-campaign.js?cb=22946704';
import { addrView, addrFlat } from '/address-view.js?cb=58dd4914';

const NO_SEND = ['0x0000000000000000000000000000000000000000', '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', '0x000000c918e44a3a443937fa7594ea4f7c95d6b9', '0x6b310f010041d0865dc9b1babf83f8cf6ba6eae0', '0x4b4cb98d0c836c2783ac46f0078b904dab533ae8'];
const API = 'https://api.tacit.finance', DISTRIBUTOR = '0x000000C918e44A3a443937fA7594eA4f7C95D6b9', BOARD = 500, KEEP = 60e3, RECENT = 'tacit-rewards-recent-v1', PENDING = 'tacit-rewards-pending-v1', SEEN = 'tacit-rewards-seen-v1';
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
// Season 1 ended with UTC day 20808 (2026-12-21): what an address earned in it, what the chain says it has claimed, and so what is left. Nothing of it moves by the day
// any more, so there is no "today" and no settle clock to read.
function readPoints(address, signal) {
  return keep(`points:${address}`, async () => {
    const why = {};
    // (?chain=0: the service gives the proof without its own read of the distributor, which this page makes itself, beside it, so the answer does not wait on the service's node)
    const [p, c, paid] = await Promise.all([readJson(`points/${address}`, signal, why), readJson(`claim/${address}?chain=0`, signal, why), claimedOn(address).catch(() => null)]);
    if (!p || !c) return { error: true, why: why.v };                                            // /claim answers 0 for an account with nothing: no answer is a read that failed, not nothing owed
    const earned = BigInt(c?.cumulativeAmount || 0);
    // the chain did not answer here: what the service reads of the distributor stands in for what is shown (it is not offered to claim), and is asked for only now
    const said = paid === null && earned > 0n ? await get(`claim/${address}`, signal) : null;
    const claimed = paid ?? big(said?.claimedWei);
    return { points: Number(p.points) || 0, earned, claimed, owed: c?.proof && earned > claimed ? earned - claimed : 0n, unread: paid === null && earned > 0n };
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
// The chain is asked at once, beside the service and not after it (the read rides in the same batch as season 1's, so it costs no request of its own): the row
// is drawn as soon as the slower of the two answers.
function readSeason2(address, signal) {
  return keep(`points2:${address}`, async () => {
    try {
      const paidP = claimedOn(address, SEASON2.distributor).catch(() => null);
      const c = await get2(`claim/${address}?chain=0`, signal);                  // the proof without the service's own read of the distributor: this page's is already on its way
      if (c == null) return null;
      if (typeof c !== 'object' || Array.isArray(c) || !c.distributor) return { state: 'off' };
      if (String(c.distributor).toLowerCase() !== SEASON2.distributor.toLowerCase()) return { state: 'wrong' };
      const earned = big(c.cumulativeAmount), paid = earned > 0n ? await paidP : null;
      // the chain did not answer here: the service's reading of the distributor is asked for only now, for what is shown (it is not offered to claim)
      const said = paid === null && earned > 0n ? await get2(`claim/${address}`, signal) : null;
      const claimed = paid ?? big(said?.claimedWei);
      return { state: 'live', earned, claimed, owed: proofOk(c.proof) && earned > claimed ? earned - claimed : 0n, unread: paid === null && earned > 0n };
    } catch { return null; }
  }, signal);
}
// Season 2's public figures, each read once and shared by everything on the page that shows it (the pots carry no address, so they are read from the service as the
// landing page reads them; what does carry one, an address's points, goes through the API like the rest of this page): the Starfish bucket with the points ledger,
// the TAC/ETH pool's campaign, and the day's pots added up.
const getPot = (path) => fetch(`${POINTS_S2}/${path}`, { credentials: 'omit', signal: AbortSignal.timeout(8e3) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const sfNow2 = () => keep('sf2', () => readSfPoints().then((v) => (v?.bucket || v?.ledger ? v : null)));
const lpNow2 = () => keep('lp2', () => readLpS2());
// What the base pot (.wei names) has really paid a settled day: its budget is a most, and each point is paid no more than the rate cap, so it is read from the ledger,
// as all the ledger holds less the bonus pockets' credits (its adjustments), over the days settled. Null while it cannot be told.
const weiPaid = (r) => {
  const days = Number(r?.lastSettledDay) - Number(r?.programStartDay) + 1;
  if (!(days > 0) || !r.totalLedgerWei || !Array.isArray(r.adjustments)) return null;
  const base = r.adjustments.reduce((left, a) => left - big(a.wei), big(r.totalLedgerWei));
  return base > 0n ? base / BigInt(days) : 0n;
};
// The day's pots as season 2's service has them now: Starfish, the TAC/ETH pool, proof mining and what .wei names are paid. Null until the first four have answered.
const pot2 = () => keep('pot2', async () => {
  const [v, lp, mine, lb, rewards] = await Promise.all([sfNow2().catch(() => null), lpNow2().catch(() => null), getPot('mine'), getPot('leaderboard?day=today&limit=1'), getPot('rewards')]);
  const day = (x) => (x?.enabled && x.terms?.dailyWei ? big(x.terms.dailyWei) : 0n);
  if (!v?.bucket || !lp || !mine || !lb?.program) return null;
  const parts = { starfish: day(v.bucket), lp: day(lp), mine: day(mine), wei: weiPaid(rewards) };
  const most = big(lb.program.dayBudgetWei);
  if (parts.wei != null && parts.wei > most) parts.wei = most;
  return { total: parts.starfish + parts.lp + parts.mine + (parts.wei ?? 0n), parts, room: parts.wei == null ? 0n : most - parts.wei };
});
const day2 = (now = Date.now()) => Math.floor((now - START2) / 86400e3) + 1;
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
      paintSeason2(address, s2); total2(s2);
      const now = s2.state === 'live' ? s2.earned : null;
      if (n < 5 && was != null && now === was) timer2 = setTimeout(() => tries(n + 1), 120e3); else { earned2 = now; afterSettle2(address, now); }
    }).catch(() => {});
  };
  if (at - Date.now() < 36 * 3600e3) timer2 = setTimeout(() => tries(0), at - Date.now() + 90e3);
}
const POOL_LP = '0x0155358241411dB868BA714aE7c83A27087e3D6E', FARM_OLD = '0x0000003bF4BA0B21f5e0d35119b337F4d4CF82E0';
// What this address is earning in season 2 now, from the service's public answers and the chain: its Starfish points with what they pay a day, the TAC/ETH pool shares it
// holds (in the wallet, staked in the old farm or put into the Tide Pool: all count) at today's price with what they pay a day (nothing under the campaign's minimum, and it says so), and what
// its .wei names have earned so far today. Each is left out when it has nothing to say. Read beside the claim, not after it.
let extra2 = null;   // { address, x }: the last such reading, for the row on screen
const extra2For = (address) => (extra2?.address === address ? extra2.x : null);
function readExtras2(address, signal) {
  return keep(`extras2:${address}`, async () => {
    const word = address.slice(2).padStart(64, '0'), sel = (to, data) => call({ to, data }).then(BigInt).catch(() => null);
    // what is in the Tide Pool is private on chain to anyone who was not told: the campaign's own count of it is asked for
    const [v, pts, held, staked, lp, f, px, mine] = await Promise.all([sfNow2().catch(() => null), get2(`points/${address}`, signal), sel(POOL_LP, `0x70a08231${word}`), sel(FARM_OLD, `0x98807d84${word}`),
      lpNow2().catch(() => null), farmFacts().catch(() => null), spotNow().catch(() => null), getPot(`lp?address=${address}`)]);
    const tide = Number(big(mine?.pools?.[0]?.mineTideUsdWei ?? 0)) / 1e18;
    const a = v?.ledger?.accounts?.find((x) => String(x.address).toLowerCase() === address.toLowerCase()), perDay = a ? sfWalletPerDay(v, a.unlocking) : null;
    const wei = pts?.today?.tacWei && big(pts.today.tacWei) > 0n ? big(pts.today.tacWei) : 0n, shares = (held ?? 0n) + (staked ?? 0n);
    let pool = null;
    if ((shares > 0n || tide > 0) && f && f.supply > 0n && px?.ethUsd > 0) {
      const poolUsd = (Number(f.r0) + Number(f.r1) * f.tacEth) / 1e18 * px.ethUsd, usd = poolUsd * Number(shares) / Number(f.supply) + tide;
      const min = lp?.minUsdWei ? Number(big(lp.minUsdWei)) / 1e18 : 0, per = lpPerUsd(lp, poolUsd);
      pool = { usd, min, perDay: per != null && usd >= min ? per * usd : null };
    }
    return { sf: a && (a.unlocking > 0 || a.points > 0) ? { points: a.points, unlocking: a.unlocking, perDay } : null, pool, wei };
  }, signal);
}
const owed2 = (s) => (s?.state === 'live' ? s.owed : 0n);
const claimed2 = (s) => (s?.state === 'live' && s.claimed > 0n ? s.claimed : 0n);
// Before season 2's first day the row says when it starts; from then on, with nothing to show yet (its service has said nothing, or has nothing for this address
// in a published list yet), it says points are still being counted, with a total of 0 when the service answered: a quiet line, never an error.
const num2 = (x) => (x >= 100 ? Math.round(x).toLocaleString('en-US') : x >= 1 ? x.toFixed(1) : x.toFixed(2));
// "Earning now": a line for each thing this address is doing that season 2 pays for.
function todayKv2(x) {
  if (!x) return '';
  const rows = [];
  if (x.sf) rows.push(`<div><dt>Starfish points</dt><dd class="num">${esc(num2(x.sf.points))} unlocked${x.sf.unlocking > 0 ? ` · ${esc(num2(x.sf.unlocking))} unlocking` : ''}${x.sf.perDay != null ? ` · ≈ ${esc(num2(x.sf.perDay))} TAC a day` : ''}</dd></div>`);
  // (shares worth under a dollar are dust: no line; under the minimum, the line says why they earn nothing)
  if (x.pool && x.pool.usd >= 1) rows.push(`<div><dt>TAC/ETH pool</dt><dd class="num">$${esc(num2(x.pool.usd))} of shares · ${x.pool.perDay != null ? `≈ ${esc(num2(x.pool.perDay))} TAC a day` : `under the $${esc(String(Math.round(x.pool.min)))} that earns`}</dd></div>`);
  if (x.wei > 0n) rows.push(`<div><dt>.wei names</dt><dd class="num">≈ ${tac(x.wei)} TAC today so far</dd></div>`);
  return rows.join('');
}
const inTime2 = (ms) => { const m = Math.max(1, Math.round(ms / 60e3)); return m < 90 ? `${m} min` : `${Math.round(m / 60)} h`; };
function clock2(now = Date.now()) {
  const left = settle2(now) - now, at = new Date(settle2(now)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return `Today’s TAC is claimable in ${inTime2(left)} (${at} UTC)`;
}
// the row's title, with the season's day beside it while it runs
const head2 = (now = Date.now()) => { const d = day2(now); return `<h3>Season 2${d >= 1 && d <= DAYS2 ? `<span class="tag on">Day ${d} of ${DAYS2}</span>` : d > DAYS2 ? '<span class="tag">ended</span>' : ''}</h3>`; };
function season2Row(s, address, now = Date.now(), x = extra2For(address)) {
  const started = now >= START2;
  if (!s || s.state === 'off') return lone('Season 2', started ? `Season 2 has started. ${COUNTING2}` : SOON2);
  if (s.state === 'wrong') return lone('Season 2', 'Claiming is not available right now.');
  const lines = todayKv2(x), earning = lines ? `<div class="x"><p class="xh">Earning now</p><dl class="kv">${lines}</dl></div>` : '';
  // nothing earned yet: with something earning, the row says when its first TAC lands; with nothing, one quiet line
  if (!(s.earned > 0n)) return !started ? lone('Season 2', SOON2) : earning ? `<div class="rw s2">${head2(now)}${figure(0, '0', 'TAC')}<p class="st mute clock">${clock2(now)}</p>${earning}</div>` : `<div class="rw none s2">${head2(now)}<p class="st mute">Nothing earned yet</p></div>`;
  // (earned, claimed and to claim: the figure is what is left, so the line under it is said only once something has been claimed)
  const sums = s.unread ? `<p class="st mute">${tac(s.earned)} TAC earned · what is left to claim is unavailable right now</p>` : s.claimed > 0n ? `<p class="st mute">${tac(s.earned)} TAC earned · ${tac(s.claimed)} TAC claimed${s.owed > 0n ? ` · ${tac(s.owed)} TAC to claim` : ''}</p>` : '';
  const act = s.owed <= 0n ? '' : s.unread ? '<button class="act" type="button" data-again="2">Check again</button>' : wallet.available().length ? claimUi('points2', `Claim ${tac(s.owed)} TAC`, address, '/#points', tac(s.owed), s.owed) : '';
  return `<div class="rw s2">${head2(now)}${figure(Number(s.owed > 0n ? s.owed : s.earned) / 1e18, tac(s.owed > 0n ? s.owed : s.earned), 'TAC')}<p class="st mute clock">${clock2(now)}</p>${sums}${act}${earning}</div>`;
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
const dot = (on) => `<i class="sd${on ? ' on' : ''}"></i>`;
// (a row drawn from what this browser saw last time shows its figures at once, and its button only says it is checking: nothing is claimed on an old reading)
let asSeen = false;
const claimUi = (kind, label, address, to, amount, wei) => (asSeen ? `<button class="act" type="button" disabled data-checking>Checking…</button>` : wallet.available().length
  ? `<button class="act" type="button" data-claim="${kind}" data-addr="${address}" data-amt="${esc(amount)}" data-wei="${wei}">${label}</button>`
  : `<a class="act" href="${to}">${label}</a>`);
const sendTo = (address, wei) => (wallet.available().length ? `<p class="to"><button class="linkbtn" type="button" data-to-show>Send it to another address</button></p>
  <form class="toform" id="to-f" hidden novalidate><label class="sr" for="to-q">Where to send it: an address or a .eth, .wei or .gwei name</label><input id="to-q" placeholder="0x address or name" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" autocapitalize="off" autocorrect="off"><button class="act" type="submit" data-claim="airdrop-to" data-addr="${address}" data-amt="${esc(tac(wei))}" data-wei="${wei}">Claim to this address</button></form>` : '');
function airdropRow(s, address) {
  if (s.reason === 'error') return lone('Airdrop', 'Could not read the airdrop. Try again in a moment.', 'warn');
  const over = s.deadline > 0 && Date.now() / 1000 > s.deadline, by = s.deadline ? day(s.deadline) : '';
  if (!s.eligible) return over ? '' : lone('Airdrop', 'Not on the airdrop list.');
  if (s.claimed) return lone('Airdrop', `${tac(s.amountWei)} TAC claimed`, 'ok');
  if (!s.claimable && s.reason === 'closed') return lone('Airdrop', `Closed ${by} · ${tac(s.amountWei)} TAC was not claimed`);
  const left = Math.ceil((s.deadline - Date.now() / 1000) / 86400);
  const [cls, line] = s.claimable ? [left <= 7 ? 'warn' : 'ok', `Claim by ${by} · ${left} day${left === 1 ? '' : 's'} left`] : ['warn', s.message];
  return `<div class="rw"><h3>Airdrop</h3>${figure(Number(s.amountTac), tac(s.amountWei), 'TAC')}<p class="st ${cls}">${esc(line)}</p>${s.claimable ? claimUi('airdrop', `Claim ${tac(s.amountWei)} TAC`, address, '/#airdrop', tac(s.amountWei), s.amountWei) + sendTo(address, s.amountWei) : ''}</div>`;
}
// Season 1 ended with UTC day 20808 (2026-12-21), its tETH pockets with it; season 2 began at once. What was earned stays claimable with no deadline.
const S1_NOTE = 'Ended 21 Dec. What it earned stays yours to claim, with no deadline.';
function pointsRow(p, address) {
  if (p.error) return lone('Season 1', `Could not read season 1${p.why ? ` (${p.why})` : ''}. Try again in a moment.`, 'warn');
  if (!(p.points > 0) && !(p.earned > 0n)) return '';   // nothing in a season that is over: no row
  const pts = Math.round(p.points).toLocaleString('en-US'), title = '<h3>Season 1<span class="tag">ended</span></h3>';
  const who = `<p class="st mute"><span>${pts} points</span><span id="rank"></span></p>`;
  const kv = p.earned > 0n ? `<dl class="kv"><div><dt>Earned from finished days</dt><dd class="num">${tac(p.earned)} TAC</dd></div><div><dt>Claimed</dt><dd class="num">${tac(p.claimed)} TAC</dd></div><div><dt>To claim</dt><dd class="num">${p.unread ? 'unavailable' : `${tac(p.owed)} TAC`}</dd></div></dl>` : '';
  const days = p.points > 0 ? `<details class="fold x" data-days="${address}"><summary>Points by day</summary><div class="fold-b">${kv}<div class="days"></div></div></details>` : '';
  // nothing left to claim: a quiet row that says what the season came to
  if (!(p.owed > 0n)) return `<div class="rw past">${title}${who}<p class="st mute">${p.earned > 0n ? `${tac(p.earned)} TAC earned, all of it claimed` : 'It ended on 21 Dec with nothing to claim here'}</p>${days}</div>`;
  return `<div class="rw">${title}${figure(Number(p.owed) / 1e18, tac(p.owed), 'TAC')}${who}<p class="st mute s1note">${S1_NOTE}${p.claimed > 0n ? ` ${tac(p.claimed)} TAC claimed so far.` : ''}</p>`
    // an amount the chain did not confirm is not offered: the button reads again
    + (p.unread ? '<button class="act" type="button" data-again>Check again</button>' : claimUi('points', `Claim ${tac(p.owed)} TAC`, address, '/#points', tac(p.owed), p.owed))
    + days + '</div>';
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
  const worthEth = f && f.supply > 0n ? (m.staked + m.loose) * f.r0 * 2n / f.supply : 0n;   // both sides, in ETH
  if (m.earned < 10n ** 14n && worthEth < 10n ** 15n) return '';
  if (m.staked === 0n && m.earned < 10n ** 14n) return '';                                     // shares held in the wallet earn in season 2: its row says so
  const mine = !!W.account && W.account.toLowerCase() === address;
  const worth = m.staked > 0n ? (f && f.supply > 0n ? `${eth4(m.eth)} ETH + ${tac(m.tac, 0)} TAC staked` : `${tac(m.staked, 4)} pool shares staked`) : 'Nothing staked';
  return `<div class="rw"><h3>Old farm<span class="tag">ended</span></h3>${figure(Number(m.earned) / 1e18, tac(m.earned, 4), 'TAC')}<p class="st mute">${esc(worth)} · its own rewards ended 19 Dec${m.staked > 0n ? ', and a stake still counts for season 2’s pool reward' : ''}</p>`
    + `<button class="act" type="button" data-open-farm>${mine && m.earned > 0n ? 'Claim in the pool' : 'Open the pool'}</button></div>`;
}
let tot = { address: null, air: null, pts: null, pts2: null, farm: null, bad: false, badP: false, bad2: false };
// season 2's part, from its reading (null: it could not be read)
const total2 = (s2) => { tot.pts2 = owed2(s2); tot.bad2 = !s2; paintTotal(); };
function paintTotal() {
  paintBoth();
  if (!$('#tot') || tot.address !== out.dataset.address || [tot.air, tot.pts, tot.farm].some((v) => v == null)) return;
  const sum = tot.air + tot.pts + (tot.pts2 ?? 0n) + tot.farm, bad = tot.bad || tot.badP || tot.bad2;
  if (tot.pts2 == null && sum === 0n) return;      // nothing so far, and season 2 has not answered yet
  if (!bad && tot.pts2 != null && W.account && W.account.toLowerCase() === tot.address) rememberOwed(tot.address, tot.air > 0n || tot.pts + tot.pts2 >= 10n ** 16n);
  paint('#tot', sum > 0n ? `<b class="num">${esc(tac(sum))}</b>TAC to claim` : bad ? '' : 'Nothing to claim yet');
  paintNext(sum === 0n && !bad);
}
let farmNow = null;
function paintNext(nothing = $('#c-next')?.dataset.on === '1') {
  const el = $('#c-next');
  if (!el) return;
  el.dataset.on = nothing ? '1' : '';
  const h = nothing ? '<div class="rw next"><h3>Start here</h3><p class="st mute">Season 2 pays TAC every day: for Starfish deposits, pool liquidity, proving, .wei names and the NFT shop.</p><a class="act" href="#earn" data-earn>See what pays</a></div>' : '';
  if (el.__h !== h) { el.__h = h; el.innerHTML = h; }
}
const whoLine = (who, q) => `<p class="who"><b>${who.name ? esc(who.name) : addrView(who.address, 4, 6)}</b>${who.name ? `<span>${addrView(who.address, 4, 6)}</span>` : ''}</p>
  <p class="acts"><button type="button" data-copy="${who.address}">Copy address</button><a href="https://etherscan.io/address/${who.address}" target="_blank" rel="noopener noreferrer">Etherscan ↗</a><button type="button" data-copy="${esc(`${location.origin}/rewards/?q=${encodeURIComponent(q)}`)}" data-said="Link copied">Copy link</button></p>
  <p class="wl" id="wl"></p>
  <div id="done" aria-live="polite"></div>`;
const SKEL = (t) => `<div class="rw ld"><h3>${t}</h3><p class="fig"><span class="sk"></span></p></div>`;
const YOURS = `<section class="card yours" id="yours"><div class="yh"><h2>Your rewards</h2><p class="tot" id="tot"></p></div><div id="c-both"></div><div id="c-pts2">${SKEL('Season 2')}</div><div id="c-pts">${SKEL('Season 1')}</div><div id="c-farm"></div><div id="c-air"></div><div id="c-next"></div></section>`;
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
function paint(sel, html) {
  const el = $(sel); if (!el) return;
  const was = [...el.querySelectorAll('.cu')].map((x) => x.dataset.text);
  el.innerHTML = html;
  // (a figure that says what it said a moment ago, as when a fresh reading confirms the one kept from last time, stays put)
  el.querySelectorAll('.cu').forEach((x, i) => { if (was[i] === x.dataset.text) x.dataset.settled = '1'; else countUp(x); });
}
function fillRank(address, p) {
  if (p.error || !(p.points > 0)) return;
  rankOf(address).then((k) => { const el = $('#rank'); if (el && out.dataset.address === address) el.textContent = k > 0 ? ` · Rank #${k.toLocaleString('en-US')}` : k === 0 ? ` · Outside the top ${BOARD}` : ''; });
}
function paintPoints(address, p) { paint('#c-pts', pointsRow(p, address)); fillRank(address, p); if (!p.error) seenSet(address, 's1', p); }
function paintSeason2(address, s2) { paint('#c-pts2', season2Row(s2, address)); if (s2) seenSet(address, 's2', s2); }
// the countdown on season 2's row keeps time between repaints
setInterval(() => { const el = $('#c-pts2 .clock'); if (el) el.textContent = clock2(); }, 60e3);

// What this browser saw for an address the last time it looked, kept so that the next look draws its figures at once while the fresh readings are on their way
// (they replace it row by row). Amounts as strings; the eight addresses looked up last. Nothing is claimed from it: see claimUi.
const seenAll = () => { try { const v = JSON.parse(store.get(SEEN) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
const str = (o) => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? `${v}n` : v)));
const unstr = (o) => JSON.parse(JSON.stringify(o), (k, v) => (typeof v === 'string' && /^\d{1,78}n$/.test(v) ? BigInt(v.slice(0, -1)) : v));
function seenSet(address, part, value) {
  const all = seenAll(), me = { ...(all[address] || {}), [part]: str(value), at: Date.now() };
  delete all[address];
  const rest = Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0)).slice(0, 7);
  store.set(SEEN, JSON.stringify(Object.fromEntries([[address, me], ...rest.map((k) => [k, all[k]])])));
}
function paintSeen(address) {
  const raw = seenAll()[address];
  if (!raw || !(Date.now() - raw.at < 7 * 86400e3)) return false;
  let v; try { v = unstr(raw); } catch { return false; }
  asSeen = true;
  try {
    if (v.x2) extra2 = { address, x: v.x2 };
    if (v.s2) paint('#c-pts2', season2Row(v.s2, address));
    if (v.s1) paint('#c-pts', pointsRow(v.s1, address));
    if (v.air) paint('#c-air', airdropRow(v.air, address));
    for (const id of ['#c-pts2', '#c-pts', '#c-air']) $(id)?.firstElementChild?.classList.add('seen');
    const sum = (v.s1?.owed || 0n) + (v.s2?.state === 'live' ? v.s2.owed : 0n) + (v.air?.claimable ? BigInt(v.air.amountWei) : 0n);
    if (v.s1 && v.s2 && sum > 0n) $('#tot').innerHTML = `<b class="num">${esc(tac(sum))}</b>TAC to claim`;
  } catch { return false; } finally { asSeen = false; }
  return true;
}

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
  const read = () => get(`${season.path}claim/${address}?chain=0`);          // the proof and the amount: what has been claimed is the contract's to say, in the call below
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
      if (s2 && out.dataset.address === address) { paintSeason2(address, s2); total2(s2); }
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
      tot.air = a.claimable ? BigInt(a.amountWei) : 0n; tot.pts = p.error ? 0n : p.owed; tot.bad = a.reason === 'error' || tot.bad; tot.badP = !!p.error; paintTotal();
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
const spotNow = () => keep('spot', () => readSpot((calls) => Promise.all(calls.map((c) => call(c).catch(() => null)))).then((px) => (px?.ethUsd ? px : null)));
const ICONS = new Set(['tac', 'tacd', 'tace', 'eth', 'teth', 'cusd', 'cbtc']);
const pairIcons = (ids) => `<span class="pairtk">${ids.filter((i) => ICONS.has(i)).map((i) => `<svg class="tk" aria-hidden="true"><use href="#tk-${i}"/></svg>`).join('')}</span>`;
function noteFarm(f, lp, px) {
  farmNow = f;
  const on = !!(lp?.enabled && lp.terms?.dailyWei && Date.now() / 1000 < (Number(lp.endSec) || Infinity));
  const poolUsd = f && px?.ethUsd > 0 ? (Number(f.r0) + Number(f.r1) * f.tacEth) / 1e18 * px.ethUsd : 0;
  const apr = on && poolUsd > 0 ? lpAprOf(lp, poolUsd, f.tacEth * px.ethUsd) : null;
  $('#farm-apr').textContent = apr != null ? aprText(apr) : f || lp ? '—' : '';
  $('#farm-d').innerHTML = on ? `${dot(true)}${tac(big(lp.terms.dailyWei), 0)} TAC a day · nothing to stake` : lp ? `${dot(false)}No liquidity reward right now` : 'Hold the pool’s shares';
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
const pickProvider = (list) => { const mine = wallet.available().find((w) => w.provider === W.prov)?.info?.uuid; return mine && list.some((x) => x.uuid === mine) ? mine : import('/trade/key.js?cb=a719d4d2').then((m) => m.pickWalletSheet(list)); };
let farmsP = null;
const openFarms = () => (farmsP ||= Promise.all([import('/rewards/farms.js?cb=91e57a04'), readProgram()]).then(([m]) => { const f = m.mountFarms($('#pf-mine'), { pick: pickProvider, names: () => new Map(PRIV.map((x) => [x.pid, x.name])), pair: (pid) => { const icons = PRIV.find((x) => String(x.pid) === String(pid))?.icons || []; return icons.length ? pairIcons(icons) : ''; }, program: () => PROG, wallet, W, connect: () => connect.connect() }); $('#pf-mine [data-pf="open"]')?.click(); return f; })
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
// The list's heading says the season and its day, and what all of it pays a day; each row carries its own pot, as the service has them now.
function notePots(p) {
  const d = day2();
  $('#pts-s').innerHTML = d >= 1 && d <= DAYS2 ? `${dot(true)}Season 2 · Day ${d} of ${DAYS2}` : d > DAYS2 ? `${dot(false)}Season 2 has ended` : SOON2;
  $('#pts-f').textContent = p && d >= 1 && d <= DAYS2 ? `${tac(p.total, 0)} TAC a day` : '';
  $('#pts-bar').style.width = `${Math.max(0, Math.min(100, d / DAYS2 * 100)).toFixed(1)}%`;
  if (p) for (const [id, k] of [['#sf-f', 'starfish'], ['#mine-f', 'mine'], ['#wei-f', 'wei']]) $(id).textContent = p.parts[k] > 0n ? tac(p.parts[k], 0) : '—';
  if (p?.room >= 10n ** 18n) $('#wei-d').textContent = `Register a name that points at your Tacit address · room for ${tac(p.room, 0)} more TAC a day`;
}
// the tasks row shows only while the tasks are open and have TAC left
const noteTasks = (t) => { const open = !!t && !(t.endSec && Date.now() / 1000 >= t.endSec) && t.left > 0n; $('#tk-row').hidden = !open; if (open) $('#tk-f').textContent = tac(t.left, 0); };
const noteBtcHold = (h) => { if (!h) return; $('#tb-row').hidden = false; $('#tb-f').textContent = h.perTeth >= 10 ? Math.round(h.perTeth) : +h.perTeth.toFixed(2); const on = (d) => new Date(d * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); $('#tb-what').textContent = `Bridge tETH to Bitcoin and hold it there: TAC each day${h.lastDay ? ` until ${on(h.lastDay)}` : ''}`; $('#tb-back').textContent = h.joinBy ? `Already there? Earlier days count if you join by ${on(h.joinBy)}` : ''; };
const noteBtcPool = (h) => { if (!h) return; $('#tbl-row').hidden = false; $('#tbl-f').textContent = h.perTeth >= 10 ? Math.round(h.perTeth) : +h.perTeth.toFixed(2); $('#tbl-what').textContent = `Put tETH and TAC in the pool on Bitcoin: TAC each day on the tETH${h.lastDay ? ` until ${new Date(h.lastDay * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}` : ''}, while it stays in`; };
// the NFT shop's rewards are part of season 2 from its ninth day (30 December): the row says when until then, and goes once the API says they are off
const SHOP2 = START2 + 8 * 86400e3;
function noteShop(v, now = Date.now()) {
  const soon = now < SHOP2;
  if (v) $('#nft-row').hidden = !soon && v.on === false;
  $('#nft-d').textContent = soon ? 'From 30 Dec: buy with TAC for TAC back, or list a card to earn daily' : 'Buy with TAC for TAC back, or list a card to earn daily';
}
// Starfish deposits earn points, and season 2 pays TAC for each point that unlocks: the row says what a new deposit comes to at today's deposits and prices, and opens
// onto this account's points (the one looked up, else the wallet's) and the board. The ledger lists every account, so an account is found here and no address is sent.
let sfNow = null, sfRate = null;
const sfN = (x) => (x > 0 && x < 10 ? x.toLocaleString('en-US', { maximumFractionDigits: 2 }) : Math.round(x).toLocaleString('en-US'));
const pctN = (x) => (x >= 10 ? Math.round(x).toLocaleString('en-US') : x.toFixed(1));
function paintStarfishMine() {
  const el = $('#sf-b');
  if (!el) return;
  if (!sfNow) { el.innerHTML = '<p class="st mute">Deposits into Starfish earn points that unlock day by day, and season 2 pays TAC for each one.</p><p class="more"><a href="/starfish/">Open Starfish →</a></p>'; return; }
  const who = $('#out').dataset.address || (W.account ? W.account.toLowerCase() : null), list = sfNow.accounts;
  const i = list.findIndex((a) => a.address === who), m = list[i];
  const row = (a, k) => `<li${a.address === who ? ' class="me"' : ''}><button type="button" data-q="${esc(a.address)}"><span class="k">#${k}</span><span class="a">${addrFlat(a.address, 4, 6)}</span><b class="num">${sfN(a.points + a.unlocking)}</b></button></li>`;
  const mine = !who ? '' : `<p class="st sf-me">${addrView(who, 4, 6)} · ${m ? `<b class="num">${sfN(m.points)}</b> points${m.unlocking > 0 ? ` · ${sfN(m.unlocking)} more unlocking` : ''} · #${i + 1} of ${list.length}` : 'no Starfish points yet'}</p>`;
  const h = `<p class="st mute">A deposit earns points that unlock daily over ${sfNow.unlockDays} days, and each day’s pot is shared by the points unlocking that day.${sfRate ? ` At today’s deposits that comes to about ${pctN(sfRate.total)}% of a deposit back in TAC over the ${sfRate.days} days (${pctN(sfRate.apr)}% a year at that pace): an estimate, and it falls as deposits grow.` : ''}</p>${mine}`
    + (list.length ? `<p class="xh">Points board</p><ol class="board">${list.slice(0, 10).map((a, k) => row(a, k + 1)).join('')}${i >= 10 ? `<li class="gap" aria-hidden="true">⋯</li>${row(m, i + 1)}` : ''}</ol>` : '')
    + '<p class="more"><a href="/starfish/">Open Starfish →</a></p>';
  if (el.__h !== h) { el.__h = h; el.innerHTML = h; }
}
function noteStarfish(v, f) {
  sfNow = starfishView(v?.ledger);
  sfRate = v?.bucket && f?.tacEth ? sfPointsRate(v, f.tacEth) : null;
  $('#sf-d').textContent = sfRate ? `About ${pctN(sfRate.total)}% of a deposit back in TAC over ${sfRate.days} days` : 'Private deposits earn points that pay TAC';
  paintStarfishMine();
}
function farmChanged() {
  kept.delete('farm');
  Promise.all([farmFacts().catch(() => null), lpNow2().catch(() => null), spotNow().catch(() => null)]).then(([f, lp, px]) => noteFarm(f, lp, px));
  const address = out.dataset.address;
  if (address) readFarmFor(address).then((r) => { if (out.dataset.address === address) showStake(address, r); });
}
let earnTimer = 0;
function earnAgain() {
  clearTimeout(earnTimer);
  earnTimer = setTimeout(() => { if (!document.hidden) { kept.delete('farm'); readEarn(); } else earnAgain(); }, 120e3);
}
const TETH_END = 1798416000e3;   // the tETH-on-Bitcoin pockets' last second (27 Dec 2026 23:59:59 UTC): not asked about after it
const program = () => keep('prog', () => get('farm/program?network=mainnet'));
function readEarn() {
  earnAgain();
  const facts = farmFacts().catch(() => null), px = spotNow().catch(() => null), lp = lpNow2().catch(() => null), sf = sfNow2().catch(() => null);
  Promise.all([facts, lp, px]).then(([f, l, x]) => noteFarm(f, l, x));
  notePots(null); pot2().then((p) => { if (p) notePots(p); }, () => {});
  Promise.all([sf, facts]).then(([v, f]) => noteStarfish(v, f));
  readTasks(json).then(noteTasks, () => noteTasks(null));
  noteShop(null); get('shop/points').then(noteShop, () => {});
  if (Date.now() < TETH_END) { readBtcHold(json).then(noteBtcHold, () => {}); readBtcPool(json).then(noteBtcPool, () => {}); }
}
// The private farms' program (their rewards ended on 19 Dec; positions are still harvested and unbonded here): read when the page is idle, and again by the panel
function readProgram() {
  return Promise.all([program(), spotNow().catch(() => null), farmFacts().catch(() => null)]).then(([prog, px, f]) => { PROG = prog; paintPrivate(privateFarms(prog, f?.tacEth || 0, px || {})); }, () => paintPrivate([]));
}

const ETH_USD = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419';
const farm = $('#farm'), farmSum = $('#farm-s'), farmNote = $('#farm-note');
let farmUi = null, farmFor = null, farmSeq = 0, ethUsd = 0, hasStake = false;
const eth4 = (wei) => (Number(wei) / 1e18).toLocaleString('en-US', { maximumSignificantDigits: 3 });
const wordOf = (a) => a.slice(2).toLowerCase().padStart(64, '0');
function mountedFarm() {
  return farmUi ||= Promise.all([import('/trade/farm.js?cb=c18eff8c'), import('/trade/util.js?cb=d4b2bf29'), import('/evm-trade-venues.js?cb=e517972e'),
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
function openEarn() { const d = $('#earn'); d.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' }); d.focus({ preventScroll: true }); }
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
  // (season 1's service still counts the days after its last one; they pay nothing and are not the season's, so they are not listed)
  const last = Number.isFinite(r.startDay) && r.programDays > 0 ? r.startDay + r.programDays - 1 : Infinity, mine = r.days.filter((x) => !(x.day > last)), list = mine.slice(0, 14);
  el.innerHTML = list.length ? `<ul class="rows">${list.map((x) => `<li><span>${dayName(x.day)}</span><b class="num">+${Number(x.points).toLocaleString('en-US', { minimumFractionDigits: Number(x.points) < 10 ? 2 : 1, maximumFractionDigits: Number(x.points) < 10 ? 2 : 1 })}</b><span class="m">${x.settled ? (x.tacWei == null ? '—' : `${tac(BigInt(x.tacWei), 4)} TAC`) : 'in progress'}</span></li>`).join('')}</ul>${list.some((x) => x.settled && x.tacWei == null) ? '<p class="st mute">A dash means that day’s TAC is in the total above but not shown by day.</p>' : ''}${mine.length > 14 ? `<p class="st mute">The latest 14 of ${mine.length} days.</p>` : ''}` : '<p class="st mute">No days yet.</p>';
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
document.addEventListener('toggle', (e) => {
  const d = e.target;
  if (!(d instanceof HTMLDetailsElement) || !d.open) return;
  if (d.id === 'lb') paintBoard(); else if (d.dataset.days) paintDays(d);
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
  last = q; hints.innerHTML = ''; recent.innerHTML = ''; recent.dataset.ready = '1'; go.disabled = true; out.innerHTML = SKELETON; delete out.dataset.address;
  react('think');
  try {
    const who = await identify(q);
    if (my !== seq) return;
    remember(q);
    out.dataset.address = who.address;
    out.innerHTML = `${whoLine(who, q)}${YOURS}`;
    tot = { address: who.address, air: null, pts: null, pts2: null, farm: null, bad: false, badP: false, bad2: false }; stakeOf = null; extra2 = null;
    paintSeen(who.address);   // what this browser saw for it last time, at once; each fresh reading below takes its row's place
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
    a.then((s) => { if (my !== seq) return; paint('#c-air', airdropRow(s, who.address)); if (s.reason !== 'error') seenSet(who.address, 'air', { reason: s.reason, eligible: s.eligible, claimed: s.claimed, claimable: s.claimable, deadline: s.deadline, amountWei: String(s.amountWei ?? ''), amountTac: s.amountTac, message: s.message }); can.air = s.reason === 'error' ? undefined : !!s.claimable; answer(); tot.air = s.claimable ? BigInt(s.amountWei) : 0n; if (s.reason === 'error') tot.bad = true; paintTotal(); });
    p.then((v) => { if (my !== seq) return; paintPoints(who.address, v); can.pts = v.error ? undefined : v.owed > 0n; answer(); tot.pts = v.error ? 0n : v.owed; tot.badP = !!v.error; paintTotal(); });
    // season 2: asked beside the others and waited for by nothing (the lookup ends without it); its row is drawn when it answers, quietly, whatever it says
    // (what the address is earning now is read beside it: the row waits a moment for that, so it is drawn once and whole, and takes it in later if it is slower)
    const x2 = readExtras2(who.address, ctl.signal).then((x) => { if (my === seq && x) { extra2 = { address: who.address, x }; seenSet(who.address, 'x2', x); } return x; }, () => null);
    let s2Now;
    x2.then((x) => { if (my === seq && x && s2Now !== undefined && $('#c-pts2 .rw')) paintSeason2(who.address, s2Now); });
    readSeason2(who.address, ctl.signal).then(async (s2) => {
      if (my !== seq) return;
      await Promise.race([x2, sleep(350)]);
      if (my !== seq) return;
      s2Now = s2; paintSeason2(who.address, s2); total2(s2);
      earned2 = s2?.state === 'live' ? s2.earned : null; afterSettle2(who.address, earned2);
      if (owed2(s2) > 0n && !(can.air === true || can.pts === true)) { given = true; react('up'); said('Something to claim'); }
    }, () => { if (my === seq) total2(null); });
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
  if (e.target.closest('[data-clear]')) { store.set(RECENT, '[]'); store.set(SEEN, '{}'); showRecent(); return; }
  if (e.target.closest('[data-again]')) {
    const a = out.dataset.address;
    if (a && e.target.closest('[data-again]').dataset.again === '2') { kept.delete(`points2:${a}`); readSeason2(a).then((s2) => { if (s2 && out.dataset.address === a) { paintSeason2(a, s2); total2(s2); } }); }
    else if (a) { kept.delete(`points:${a}`); readPoints(a).then((p) => { if (out.dataset.address === a) { paintPoints(a, p); tot.pts = p.error ? 0n : p.owed; tot.badP = !!p.error; paintTotal(); } }); }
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
(window.requestIdleCallback || ((f) => setTimeout(f, 300)))(() => { prime(); connect.restore().then(() => { if (!W.account && !out.innerHTML) unreserve(); }); readProgram(); });
// the side menu's place was kept from the first paint (the script in the head): if the menu has not come, the page takes the room back
setTimeout(() => { const d = document.documentElement; if (!d.dataset.sidebar) delete d.dataset.side; }, 6000);
readEarn();
