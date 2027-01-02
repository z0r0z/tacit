// /prove/: the network's blocks as they land, the proofs waiting and the provers making them, and this computer's own prover, started
// and paused from here. The computer's tacit-prover (installed once with the line the page shows) answers on 127.0.0.1; the API's chain
// (GET /prover/blocks) and proof pool, and the points service, say what the network did and what an address has made and been paid.
import '/relay-route.js?cb=5e81c518';
import { cleanAddress, proveCommand, utcDay, mineLines, capOf, perPoint, paidAtProof } from '/community-prove.js?cb=df99edab';
import { localState, jobView, headline, isPhone, isWindows, setupText, proverUpdate, updateText, checksumBad } from '/prove/view.js?cb=dbef5e15';
import { keccak_256 } from '/vendor/tacit-deps.min.js';
import { invaderSvg, gpuSvg } from '/prove/invader.js?cb=e8a5ec59';
import { ownJson } from '/own-reads.js?cb=6798f66a';
import { watchPfps, ensurePfps } from '/pfp.js?cb=3e26f779';
import { makeTabMiner, defaultThreads, maxThreads, GPU_LEVELS, dayShare, termsFrom } from '/prove/tabmine.js?cb=0a6eb274';
import { HELPDESK, FETCH_CMD, cleanDesk, cleanStats, reviewView, pressTurnsOn } from '/prove/review.js?cb=23bfbd4a';
import { PHASE1_API, PHASE1_KEY, cleanHead, ceremonyView, liveCeremonies, pickCeremony, cleanLocal, localView, platformGuess, platformHint, payView } from '/prove/phase1.js?cb=20e55627';
import { short, cells, opsText, tac, rewardWei, payPoints, payRuleText, ago, took, fresh, blockAgo, kindOf, KINDS, kindText, median, proofSpan, dayWorkText, dayTotals, standing, streak, dayOf, nodesOnline, untilDayEnds, cleanBlock, cleanProof, cleanMiner } from '/prove/chain.js?cb=724eb40c';
watchPfps();      // the chosen pictures of the addresses drawn here (pfp.js)

const API = 'https://api.tacit.finance', POINTS = 'https://tacit-points-s2.onrender.com', POINTS_S1 = 'https://tacit-points.onrender.com', LOCAL = 'http://127.0.0.1:47815';
const SAVED_ADDR = 'tacit-prove-address';                          // shared with the keeper page's card
const SHOW = 40, FEW = 5;                                          // blocks on the strip, and how many are read each time once it is drawn
const $ = (s) => document.querySelector(s);
// 'no-cache', not 'no-store': a read is still checked with the API every time, but a summary that has not changed comes back as a 304 with no body (server/guard.mjs replayConditional), so a tab left open polls for headers.
const get = (url, ms = 6000) => (globalThis.__tacitRelayFetch || fetch)(url, { cache: 'no-cache', signal: AbortSignal.timeout(ms) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let desk = null, deskStats = null, reviewDay = null, reviewBusy = false, reviewNote = '';   // the code-review card: the prover's help desk job, the help desk's stats, and today's review points
let health = null, mine = null, pool = null, points = null, tally = null, boardDay = null, busy = false, copied = false, salts = null, cross = [], rollup = [], misses = 0;
// The setup line's kind of computer, from the browser; the switch above the line changes it (setting up another computer).
let os = isWindows(navigator.userAgent) ? 'win' : 'unix';
const rateText = (r) => (r >= 1e6 ? `${(r / 1e6).toFixed(1)} M/s` : `${Math.round(r / 1e3)} k/s`);
let blocks = [], ethHead = null, headReadAt = 0, shownTop = null, picked = null, feed = [], feedTop = 0, saltTop = 0, lastProved = null;

const BASE_TITLE = document.title;
// The address in the field, when it is one and its checksum (if it claims one) holds.
const clean = (t) => { const a = cleanAddress(t); return a && !checksumBad(a, keccak_256) ? a : null; };
const addr = () => clean($('#addr').value);
const count = (x) => (Number.isSafeInteger(Number(x)) && Number(x) >= 0 ? Number(x) : null);
const cleanPool = (p) => (p ? { queued: count(p.queued), leased: count(p.leased), asking: count(p.askers?.places), doneToday: count(p.doneToday), minersToday: count(p.minersToday),
  done24h: count(p.done24h), miners24h: count(p.miners24h),
  top: (p.top || []).map(cleanMiner).filter(Boolean), terms: { pointsPerProof: count(p.terms?.pointsPerProof), proofsPerMinerDay: count(p.terms?.proofsPerMinerDay),
    pay: { fullSecs: count(p.terms?.pay?.fullSecs), floorSecs: count(p.terms?.pay?.floorSecs), floorPct: count(p.terms?.pay?.floorPct) },
    // a proof's points are paid in two parts when the pool says its deposit has to land: `work.pct` of them at the proof, the rest at the landing
    work: { pct: count(p.terms?.work?.pct) }, landing: { windowSecs: count(p.terms?.landing?.windowSecs) } } } : null);
const me = () => addr()?.toLowerCase() || null;
// What a point earned today is paid so far (perPoint): the day's amount over today's proof points, the pool's tally and the board's, never
// more than the cap. Unknown until the pool's tally of today is read; a board tally not read yet counts nothing.
const sumPoints = (ms) => ms.reduce((s, m) => s + m.points, 0);
// Paid code review (the help desk's tally, once the points service pays it) shares the same day's amount, so it counts here too.
const reviewPoints = () => (deskStats?.pay && reviewDay?.day === utcDay() ? reviewDay.points : 0);
const dayPoints = () => (tally && Number(tally.day) === utcDay() ? sumPoints(tally.miners) + (boardDay?.day === utcDay() ? boardDay.points : 0) + reviewPoints() : null);
const pointRate = () => perPoint(points, dayPoints());
// Today's work by address, the pool's and the board's together, as they are paid; empty until the pool's tally of today is read.
const today = () => (tally && Number(tally.day) === utcDay() ? dayTotals(tally.miners, boardDay?.day === utcDay() ? boardDay.miners : []) : new Map());
// A node's face: the zOrgz invader its address picks (invader.js), or Tacit's GPU's own. An image, so each picture keeps its own gradient.
const faces = new Map();
const face = (a, px = 18) => {
  const k = a || 'gpu';
  if (!faces.has(k)) faces.set(k, `data:image/svg+xml;base64,${btoa(a ? invaderSvg(a, 64) : gpuSvg(64))}`);
  return `<img class="inv" src="${faces.get(k)}"${a && /^0x[0-9a-fA-F]{40}$/.test(a) ? ` data-pfp="${a}"` : ''} width="${px}" height="${px}" alt="">`;
};
const who = (a, you = true) => `<span class="who">${face(a)}${esc(short(a))}${you && a === me() ? ' · you' : ''}</span>`;
const GPU = `<span class="who gpu">${face(null)}Tacit GPU</span>`;
const byOf = (x, you = true) => (x.house ? GPU : x.prover || x.miner ? who(x.prover || x.miner, you) : null);

// Chrome asks before a public page reaches a program on this computer, and a "Block" there leaves tacit-prover looking absent. Where the
// browser names that permission, a denial is told apart from a prover that is not installed.
let blocked = false;
async function readBlocked() {
  for (const name of ['loopback-network', 'local-network-access']) {
    try { if ((await navigator.permissions.query({ name })).state === 'denied') return true; } catch {}
  }
  return false;
}
async function readLocal() {
  health = await get(`${LOCAL}/health`, 2500);
  blocked = health ? false : await readBlocked();
  mine = health?.ok ? await get(`${LOCAL}/mine`, 2500) : null;
  desk = health?.ok ? cleanDesk(await get(`${LOCAL}/helpdesk`, 2500)) : null;
  hearProver();
  // The prover's own address fills an empty field: it is where this computer's proofs already pay.
  if (mine?.miner && !$('#addr').value) { $('#addr').value = mine.miner; addressChanged(); }
}

// A wallet connected on this page (ops.js) fills an empty field: its account is the likeliest place the TAC is meant to go.
addEventListener('tacit:prove-wallet', (e) => {
  const a = cleanAddress(e.detail);
  if (a && !$('#desk').hidden && !$('#addr').value.trim()) { $('#addr').value = a; addressChanged(); }
});

// Season 1 paid its mining pot out until day 20808 and has been off since; its total is read once (no address) and added to the lifetime "TAC paid out".
let paidS1 = null;
const readPaidS1 = () => get(`${POINTS_S1}/mine`).then((m) => { const c = m?.pocket?.creditedWei; if (/^\d+$/.test(String(c ?? ''))) { paidS1 = BigInt(c); if (points) paintNet(); } }).catch(() => {});
readPaidS1();
let pointsFor = null;
// What the address here has been paid (`account` in the service's answer) names it, so it is asked for by the private route alone (own-reads.js), and again only once more has been paid out: the
// pot's public total says so. One that did not come is asked for again at the next look.
let paidPart = null, paidAsking = false;      // { a, mark, account }
const paidMark = (v) => `${v?.lastPaidDay}:${v?.pocket?.creditedWei}`;
const withPaid = (v) => (v && paidPart && paidPart.a === me() ? { ...v, account: paidPart.account } : v);
async function readPaid() {
  const a = me();
  if (!a || paidAsking || (paidPart?.a === a && (!points || paidPart.mark === paidMark(points)))) return;
  paidAsking = true;
  const v = await ownJson(`/s2/mine?address=${a}`, { ms: 15e3 });
  paidAsking = false;
  if (v?.account) { paidPart = { a, mark: paidMark(v), account: v.account }; points = withPaid(points); paint(); }
  if (me() !== a) readPaid();                 // another address was typed meanwhile
}
async function readRemote() {
  const a = addr();
  const d = utcDay();
  readPaid();                                 // (an address not asked about yet, beside these; once it is, only when the pot says more was paid)
  const [m, t, b] = await Promise.all([get(`${POINTS}/mine`), get(`${API}/prover/pool/credits?day=${d}`), get(`${API}/prover/board/credits?day=${d}`)]);
  if (b && Array.isArray(b.miners)) { const ms = b.miners.map(cleanMiner).filter(Boolean); boardDay = { day: d, points: sumPoints(ms), miners: ms }; }
  if (a !== addr()) return;
  // A read that fails keeps what the last one said for the same address, so one missed answer does not blank the TAC figures.
  const same = a === pointsFor;
  pointsFor = a;
  points = withPaid(m || (same ? points : null));
  tally = t ? { ...t, miners: (t.miners || []).map(cleanMiner).filter(Boolean) } : same ? tally : null;
  paintNet(); paintFeed(); paintDetail(); paintGpu(); paintPot();
  readHistory(); readPaid();
}

// The streak: days in a row this address earned points. Each paid day is a public record the points service keeps (/mine/day/<n>), the same for everyone, so asking for one says
// nothing about this address. They are read yesterday first and then back while the address earned; a past day never changes, so what was read is kept in this browser.
const SAVED_DAYS = 'tacit-prove-days:', STREAK_MAX = 30;
let pastDays = new Map(), historyFor = null, historyKey = null, historyBusy = false, historyTried = 0, historyTriedFor = null;
const loadDays = (a) => { try { return new Map(JSON.parse(localStorage.getItem(SAVED_DAYS + a) || '[]').filter((r) => Array.isArray(r) && Number.isSafeInteger(r[0])).map(([d, proofs, pts, wei]) => [d, { proofs, points: pts, wei: String(wei) }])); } catch { return new Map(); } };
const saveDays = (a) => { try { localStorage.setItem(SAVED_DAYS + a, JSON.stringify([...pastDays].sort((x, y) => y[0] - x[0]).slice(0, STREAK_MAX + 10).map(([d, r]) => [d, r.proofs, r.points, r.wei]))); } catch {} };
async function readHistory() {
  const a = me(), today = utcDay();
  if (!a || historyBusy || historyKey === `${a}:${today}` || (historyTriedFor === a && Date.now() - historyTried < 60000)) return;   // a read that failed is not asked again for a minute
  historyBusy = true; historyTried = Date.now(); historyTriedFor = a;
  try {
    if (historyFor !== a) { pastDays = loadDays(a); historyFor = a; historyKey = null; }
    const from = Number(points?.terms?.fromDay), last = Number.isSafeInteger(from) ? Math.max(from, today - STREAK_MAX) : today - STREAK_MAX;
    let whole = true;
    for (let d = today - 1; d >= last; d--) {
      let r = pastDays.get(d);
      if (!r) {
        r = dayOf(await get(`${POINTS}/mine/day/${d}`, 15000), a);
        if (a !== me()) return;
        if (!r) { whole = false; break; }   // not read yet (a day is a record only once it is paid): the run is not known, and is asked again
        pastDays.set(d, r); saveDays(a);
      }
      if (!(r.points > 0)) break;
    }
    if (whole) historyKey = `${a}:${today}`;
  } finally { historyBusy = false; }
  paint();
}

// The chain, read often: a new block lands at the front of the strip. Once the strip is drawn only the newest few are asked for, and the
// whole window again when every one of those is new (the API's `cross` list comes whole either way).
let chainAt = 0;
async function readChain() {
  // after a long gap (a hidden tab shown again) the blocks that landed meanwhile are drawn in place, not as just landed
  const late = Date.now() - chainAt > NEW_MS;
  chainAt = Date.now();
  let c = await get(`${API}/prover/blocks?limit=${shownTop == null ? SHOW : FEW}`);
  if (shownTop != null && c?.blocks?.length >= FEW && fresh(c.blocks.map(cleanBlock).filter(Boolean), shownTop).length >= FEW) c = await get(`${API}/prover/blocks?limit=${SHOW}`);
  // No answer: the strip keeps its place and what it showed (it is not taken away, so nothing under it moves), and the stage says so once it has
  // gone unanswered twice with nothing read yet.
  if (!c?.blocks) { chainMisses++; paintNow(); return; }
  chainMisses = 0;
  beat();
  c.blocks = c.blocks.map(cleanBlock).filter(Boolean);
  // No blocks yet (or none that read as one): the strip stays as it is.
  if (!c.blocks.length) return;
  if (c.head) c.head.ethHead = Number.isSafeInteger(Number(c.head.ethHead)) ? Number(c.head.ethHead) : null;
  if (c.head?.ethHead != null) ethHead = c.head.ethHead;
  // An API from before the tip carried Ethereum's head: the settle index says it, read at most once a minute.
  else if (Date.now() - headReadAt > 60000) { headReadAt = Date.now(); const hb = Number((await get(`${API}/confidential/index?limit=1`))?.headBlock); if (Number.isSafeInteger(hb)) ethHead = hb; }
  $('#last').textContent = c.blocks[0] ? (blockAgo(c.blocks[0].ethBlock, ethHead) || '—') : '—';
  const xc = (Array.isArray(c.cross) ? c.cross : []).map(cleanCross).filter(Boolean);
  const xcNew = xc.map((x) => x.digest).join() !== cross.map((x) => x.digest).join();
  cross = xc;
  const rb = (Array.isArray(c.rollup) ? c.rollup : []).map(cleanRollup).filter(Boolean);
  const rbNew = rb.map((x) => x.height).join() !== rollup.map((x) => x.height).join();
  rollup = rb;
  const add = fresh(c.blocks, shownTop);
  if (!add.length && shownTop != null) { if (xcNew || rbNew) paintChain(new Set()); else paintAges(); return; }
  const first = shownTop == null || late;
  blocks = [...add, ...blocks].slice(0, SHOW);
  shownTop = blocks[0]?.height ?? shownTop;
  if (!first) landed = { b: blocks[0], at: Date.now() };
  paintChain(first ? new Set() : new Set(add.map((b) => b.height)));
  paintNow();
  const h = $('#height');
  h.textContent = `#${shownTop.toLocaleString('en-US')}`;
  if (!first) { h.classList.remove('bump'); void h.offsetWidth; h.classList.add('bump'); }
}

// A cross-chain block (GET /prover/blocks `cross`): a landed reflection batch, Bitcoin's tacit state taken into the pool up to `bitcoin`,
// with the eth-state proof it folds for the Bitcoin side (its slot). Each is placed among the settles by the Ethereum block it landed in.
const HEX32B = /^0x[0-9a-f]{64}$/i;
const cleanCross = (x) => (x && HEX32B.test(String(x.digest)) && count(x.bitcoin) && count(x.ethBlock)
  ? { digest: String(x.digest).toLowerCase(), bitcoin: count(x.bitcoin), ethBlock: count(x.ethBlock), tx: HEX32B.test(String(x.tx)) ? x.tx : null, slot: count(x.ethereum?.slot),
    house: x.by?.house === true, miner: cleanAddress(x.by?.miner)?.toLowerCase() || null } : null);
function crossTile(x) {
  const what = `Bitcoin to ${x.bitcoin.toLocaleString('en-US')}${x.slot ? `, Ethereum slot ${x.slot.toLocaleString('en-US')}` : ''}`;
  const body = `<span class="cube"><span class="glyph" aria-hidden="true">₿</span></span><span class="h num">₿ ${x.bitcoin.toLocaleString('en-US')}</span><span class="o"><span class="k k-xc">Cross-chain</span>${byOf(x) || ''}</span><span class="t" data-eb="${x.ethBlock}">${esc(blockAgo(x.ethBlock, ethHead) || '')}</span>`;
  return `<li class="blk xc" title="${esc(what)}">${x.tx ? `<a href="https://etherscan.io/tx/${esc(x.tx)}" target="_blank" rel="noopener noreferrer" aria-label="Cross-chain block: ${esc(what)}">${body}</a>` : body}</li>`;
}

// A tacit chain block (GET /prover/blocks `rollup`): a block of TAC payments the chain's leader landed on Ethereum, proved by a GPU on the
// board. Placed among the settles by the Ethereum block it landed in, as a cross-chain block is.
const cleanRollup = (x) => (x && count(x.height) && count(x.ethBlock) ? { height: count(x.height), ethBlock: count(x.ethBlock), tx: HEX32B.test(String(x.tx)) ? x.tx : null } : null);
const LINK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7l-1.2 1.2"/><path d="M14 10a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7l1.2-1.2"/></svg>';
function rollupTile(x) {
  const what = `Tacit chain block ${x.height.toLocaleString('en-US')}`;
  const body = `<span class="cube"><span class="glyph">${LINK_ICON}</span></span><span class="h num">#${x.height.toLocaleString('en-US')}</span><span class="o"><span class="k k-tc">Tacit chain</span></span><span class="t" data-eb="${x.ethBlock}">${esc(blockAgo(x.ethBlock, ethHead) || '')}</span>`;
  return `<li class="blk xc tc" title="${esc(what)}">${x.tx ? `<a href="https://etherscan.io/tx/${esc(x.tx)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(what)}">${body}</a>` : body}</li>`;
}

function paintChain(landing) {
  const ol = $('#chain');
  ol.hidden = false;
  const oldest = blocks.length ? blocks[blocks.length - 1].ethBlock : Infinity;
  // the cross-chain and tacit chain blocks in the window, newest first by Ethereum block: each goes before the settles of its own Ethereum
  // block and older
  const extra = [...cross.filter((x) => x.ethBlock >= oldest).map((x) => ({ eb: x.ethBlock, tile: () => crossTile(x) })),
    ...rollup.filter((x) => x.ethBlock >= oldest).map((x) => ({ eb: x.ethBlock, tile: () => rollupTile(x) }))].sort((a, b) => b.eb - a.eb);
  const at = (eb) => extra.filter((e) => e.eb >= eb && !e.done);
  ol.innerHTML = `<li class="blk next${pool?.leased ? ' busy' : ''}" aria-label="The next block"><span class="cube ghost">${nextShown = nextCells()}</span><span class="h">next</span><span class="o" id="next-o">${esc(waitingText())}</span></li>` + blocks.map((b) => {
    const before = at(b.ethBlock).map((e) => { e.done = true; return e.tile(); }).join('');
    return before + settleTile(b, landing);
  }).join('');
  paintDetail();
  chainEnd();
}

function settleTile(b, landing) {
  {
    const c = cells(b), mineB = b.prover && b.prover === me();
    return `<li class="blk${b.prover ? ' won' : ''}${b.house ? ' gpu' : ''}${mineB ? ' mine' : ''}${landing.has(b.height) ? ' new' : ''}" data-h="${b.height}" aria-current="${picked === b.height}">
      <button type="button" aria-label="Block ${b.height}, ${esc(kindText(b))}, ${esc(opsText(b))}"><span class="cube">${c.cells.map((k) => `<i class="${k}"></i>`).join('')}${b.house || b.prover ? `<span class="badge">${face(b.house ? null : b.prover, 26)}</span>` : ''}</span>
      <span class="h num">#${b.height.toLocaleString('en-US')}</span><span class="o"><span class="k k-${kindOf(b)}">${esc(kindText(b))}</span>${byOf(b) || ''}</span><span class="t" data-eb="${b.ethBlock}">${esc(blockAgo(b.ethBlock, ethHead) || '')}</span></button></li>`;
  }
}

// Between new blocks the tiles' ages move on with Ethereum's head, written in place (the strip is not drawn again).
function paintAges() {
  for (const t of $('#chain').querySelectorAll('.t[data-eb]')) {
    const s = blockAgo(Number(t.dataset.eb), ethHead) || '';
    if (t.textContent !== s) t.textContent = s;
  }
}

function paintDetail() {
  const d = $('#detail'), b = blocks.find((x) => x.height === picked);
  d.hidden = !b;
  if (!b) return;
  // A block of today's at today's rate; one from an earlier day by its points (its day's rate is not read here).
  const r = b.prover && ethHead != null && b.ethBlock && Date.now() - (ethHead - b.ethBlock) * 12_000 >= utcStart() ? rewardWei(b.points, pointRate()) : null;
  d.innerHTML = `<div class="rows flat num">
    <div class="kv"><span>Block</span><b>#${b.height.toLocaleString('en-US')}</b></div>
    <div class="kv"><span>What it did</span><b>${esc(kindText(b))}<small>${esc(opsText(b))}${KINDS[kindOf(b)].href ? ` · <a href="${KINDS[kindOf(b)].href}">${esc(KINDS[kindOf(b)].act)}</a>` : ''}</small></b></div>
    <div class="kv"><span>Proved by</span><b>${byOf(b) || '—'}</b></div>
    ${b.prover ? `<div class="kv"><span>Won</span><b>${r ? `${tac(r)} TAC` : `${b.points} points`}</b></div>` : ''}
    <div class="kv"><span>Hash</span><b>${esc(short(b.hash))}</b></div>
    <div class="kv"><span>Ethereum</span><b><a href="https://etherscan.io/tx/${esc(b.tx)}" target="_blank" rel="noopener noreferrer">block ${b.ethBlock.toLocaleString('en-US')}</a>${blockAgo(b.ethBlock, ethHead) ? `<small>${esc(blockAgo(b.ethBlock, ethHead))}</small>` : ''}</b></div>
  </div>`;
}

// The waiting proofs as little squares (the leased ones lit), the day's numbers, the newest community proofs and the day's provers.
async function readFeed() {
  const f = await get(`${API}/prover/pool/recent`);
  if (f?.proofs) { feed = f.proofs.map(cleanProof).filter(Boolean); feedOk = true; }
  feedTried = true;
  paintFeed(); paintBoard(); paintCrowd();
  feedTop = Math.max(feedTop, feed[0]?.at || 0);
}

// The feed: the community's proofs, and the good salts the nodes mined (`recent`, which the salt pool keeps: finds of four zero bytes or more; one
// row for a send's best, at most SALTS_SHOWN of them so a run of finds never pushes every proof off), newest first.
const SALTS_SHOWN = 4, SALT_FRESH_MS = 24 * 3600_000;
// A find's quality as its address starts: whole zero bytes (a byte is 8 bits).
const zeroBytes = (bits) => { const n = Math.floor(bits / 8); return `${n} leading zero byte${n === 1 ? '' : 's'}`; };
// What a find is worth so far: the day's salt pot is shared by weight (a find weighs 2^(bits - minBits), up to the cap) and paid after the day ends, so
// this is its part of the pot at the weight the day has now, and it shrinks as the day's weight grows. Tacit's own earn nothing; a find from an earlier
// UTC day is already paid (its day's weight is not known here).
const utcStart = () => Date.now() - (Date.now() % 86400000);
function saltAward(f) {
  const cp = pointRate(), total = Math.floor(salts?.weight || 0);
  if (f.house || !cp || !total || !salts?.pointsPerDay || (f.at != null && f.at < utcStart())) return null;
  const w = 2 ** Math.min(f.bits - (salts.minBits ?? 26), salts.maxWeightBits ?? 20);
  return w >= 1 ? (BigInt(salts.pointsPerDay) * BigInt(Math.round(w)) * BigInt(cp)) / BigInt(total) : null;
}
const awardText = (wei) => { if (wei == null) return ''; const t = tac(wei, 2); return t === '0' ? '< 0.01 TAC' : `≈ +${t} TAC`; };
function goodSalts() {
  const seen = new Set(), t = Date.now();
  return (salts?.recent || []).filter((f) => t - f.at < SALT_FRESH_MS && f.at <= t + 60_000)
    .sort((a, b) => b.at - a.at || b.bits - a.bits)
    .filter((f) => { const k = `${f.house ? 'gpu' : f.miner}:${f.at}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, SALTS_SHOWN);
}
// With nothing waiting and no proof for ten minutes, the feed says why it is still, and where the next proof comes from.
const IDLE_MS = 10 * 60_000;
function paintIdle() {
  paintPot();
  $('#feed-idle').hidden = !(pool && !(pool.queued || pool.leased) && !(feed[0]?.at && Date.now() - feed[0].at < IDLE_MS));
}
// The newest proofs as marks along a line of time, the latest at the right: how the proving has gone lately, at a glance. The line runs from the
// oldest of them to now, so the room left at its right end is how long ago the last one was. The API lists the newest few dozen, and the words under
// the line say how many there are and how far back they go.
function paintTape() {
  const now = Date.now(), ps = feed.filter((p) => p.at > 0 && p.at <= now + 60_000);
  const from = ps.length ? Math.min(...ps.map((p) => p.at)) : now, span = now - from;
  const on = ps.length >= 2 && span > 0;
  $('#tape-l').innerHTML = on ? ps.map((p) => `<i class="${[p.house ? 'gpu' : p.miner === me() ? 'me' : '', feedTop > 0 && p.at > feedTop ? 'new' : ''].filter(Boolean).join(' ')}" style="left:${(Math.min(1, Math.max(0, (p.at - from) / span)) * 100).toFixed(2)}%"></i>`).join('') : '';
  $('#tape-a').textContent = on ? ago(from, now) : '';
  $('#tape-n').textContent = on ? `newest ${ps.length} proofs` : '';
  $('#tape').setAttribute('aria-label', on ? `The newest ${ps.length} proofs, from ${ago(from, now)} to now` : 'The newest proofs along a line of time');
}
function paintFeed() {
  paintIdle(); paintTape();
  const rows = [...feed.slice(0, 8).map((p) => ({ ...p, kind: 'proof' })), ...goodSalts().map((f) => ({ ...f, kind: 'salt' }))].sort((a, b) => b.at - a.at).slice(0, 8);
  if (!rows.length) { if (!$('#feed .empty')) $('#feed').innerHTML = '<li class="empty">Nothing yet today.</li>'; return; }
  $('#feed').innerHTML = rows.map((p) => {
    // This address's own proofs are marked by the row (an edge), not a longer name, so every row stays on one line.
    const mine = !p.house && p.miner && String(p.miner).toLowerCase() === me();
    const top = p.kind === 'salt' ? saltTop : feedTop, fresh = top > 0 && p.at > top;
    const award = p.kind === 'salt' ? saltAward(p) : null;
    if (p.kind === 'salt') return `<li class="${['salt', fresh ? 'new' : '', mine ? 'me' : ''].filter(Boolean).join(' ')}"${mine ? ' title="Your node"' : ''}><span class="by">${byOf(p, false)}<small>good salt, ${Math.floor(p.bits / 8)} zero bytes</small></span><b${award ? ' title="Its part of today\'s salt pot so far, paid after the day ends"' : ''}>${esc(awardText(award))}</b><small>${esc(ago(p.at))}</small></li>`;
    // A proof of today's at today's rate so far; one from an earlier UTC day is already paid, at its day's rate (not read here).
    const r = p.at >= utcStart() ? rewardWei(p.points, pointRate()) : null;
    // a proof whose deposit has not landed yet is paid its share now and the rest when it does: the feed says what is still to come
    const rest = p.at >= utcStart() && p.pending > 0 ? rewardWei(p.pending, pointRate()) : null;
    return `<li class="${[fresh ? 'new' : '', mine ? 'me' : ''].filter(Boolean).join(' ')}"${mine ? ' title="Your node"' : ''}><span class="by">${byOf(p, false)}<small>a deposit, proved in ${esc(took(p.secs))}</small>${rest ? `<small class="rest">+${esc(tac(rest))} when its deposit lands</small>` : ''}</span><b>${r ? `+${tac(r)} TAC` : ''}</b><small>${esc(ago(p.at))}</small></li>`;
  }).join('');
}

// Who is at work now: everyone with a proof in the last twenty minutes, and every node grinding salts between proofs (the salt pool's
// `live`), Tacit's GPU among them, as their invaders. All of them are drawn: the row keeps one height, and the faces take the largest size that
// fits them in it, so a busier floor is a denser one (past the smallest size the rest are counted). This address comes first, then the
// nodes whose proof landed in the last few minutes, which are ringed.
const ONLINE_MS = 20 * 60_000, HOT_MS = 3 * 60_000, FACE_PX = [28, 24, 20, 16], FACE_GAP = 6;
function crowdFit(n, width, height, more = '') {
  const room = (px) => Math.max(1, Math.floor((width + FACE_GAP) / (px + FACE_GAP))) * Math.max(1, Math.floor((height + FACE_GAP) / (px + FACE_GAP)));
  for (const px of FACE_PX) if (n <= room(px)) return { px, show: n };
  const px = FACE_PX[FACE_PX.length - 1];
  return { px, show: Math.max(1, room(px) - Math.max(2, Math.ceil((more.length * 7 + 14 + FACE_GAP) / (px + FACE_GAP)))) };   // the last places hold the count of the rest, as many as its digits need
}
let crowdShown = null, feedTried = false, saltsTried = false, feedOk = false, poolTried = false, boardTried = false;   // the floor as drawn; whether each of its four readings has been tried, and whether the proofs' has answered
function paintCrowd() {
  const t = Date.now(), seen = new Map(), row = $('#crowd-row');
  for (const p of feed) if (t - p.at < ONLINE_MS) { const k = p.house ? 'gpu' : p.miner; if (k && !seen.has(k)) seen.set(k, p); }
  for (const m of salts?.live || []) { const k = m.house ? 'gpu' : m.miner; if (k && !seen.has(k)) seen.set(k, m); }
  // the GPUs on the board that asked for work in the last two minutes or are proving (the GPU card's own count), Tacit's among them, and this page's own node
  for (const g of gpus || []) if (gpuOn(g) && !seen.has(g.miner)) seen.set(g.miner, g);
  if (houseGpu && !seen.has('gpu')) seen.set('gpu', { house: true });
  const own = ownNode(); if (own && !seen.has(own)) seen.set(own, { miner: own });
  // The floor is drawn once all four of its readings have been tried (the newest proofs, the salt pool, the pool's askers and the board), so its count does not start
  // at a part of the nodes and jump; until then, and while neither of the first two has answered, the stand-ins stay. Answered, and no one at work: an empty floor.
  if (!(feedTried && saltsTried && poolTried && boardTried) || !(feedOk || salts)) return;
  // the nodes the pool counts that this page cannot name are drawn as a number after the faces
  const total = nodesOnline(seen.size, pool);
  if (!total) { $('#crowd-n').textContent = 'Nodes online'; $('#crowd-r').textContent = ''; if (crowdShown !== '') { crowdShown = ''; row.innerHTML = ''; row.removeAttribute('data-sk'); } return; }
  const hot = new Set(feed.filter((p) => t - p.at < HOT_MS).map((p) => (p.house ? 'gpu' : p.miner)));
  const rank = (k) => (k === me() ? 0 : hot.has(k) ? 1 : 2), keys = [...seen.keys()].sort((a, b) => rank(a) - rank(b));
  const fit = crowdFit(keys.length + (total > keys.length ? 2 : 0), (row.clientWidth || 606) - 6, (row.clientHeight || 68) - 6, `+${total}`), rest = total - Math.min(keys.length, fit.show);   // less the row's own 3px of room all round; two places for the number of the rest
  const html = keys.slice(0, Math.min(keys.length, fit.show)).map((k, i) => `<span class="pod${k === me() ? ' me' : ''}${hot.has(k) ? ' hot' : ''}" style="--i:${i}" title="${k === 'gpu' ? 'Tacit GPU' : esc(short(k))}${hot.has(k) ? ' · a proof in the last few minutes' : ''}">${face(k === 'gpu' ? null : k, fit.px)}</span>`).join('')
    + (rest > 0 ? `<span class="more-n" style="--px:${fit.px}px" title="${rest} more">+${rest}</span>` : '');
  $('#crowd-n').textContent = `${total} ${total === 1 ? 'node' : 'nodes'} online`;
  // how fast the nodes grind salts between proofs (the pool's estimate from the last hour's shares)
  $('#crowd-r').textContent = salts?.rate ? `${rateText(salts.rate).replace('/s', '')} salts a second` : '';
  if (html !== crowdShown) { crowdShown = html; row.innerHTML = html; row.removeAttribute('data-sk'); }   // drawn again only when it changes, so the invaders keep their step
}
let crowdTimer = 0;
addEventListener('resize', () => { clearTimeout(crowdTimer); crowdTimer = setTimeout(paintCrowd, 150); });

// What is happening now, in one sentence on the stage: a block that has just landed (for most of a minute), else the proofs being made or
// waiting, else the nodes mining salts meanwhile. It says only what the last readings say. Its dot beats each time the chain answers.
let landed = null, nowShown = null, chainMisses = 0;                 // the newest block seen landing and when; the sentence as drawn; chain reads unanswered in a row
const NEW_MS = 50_000;
const many = (n, one, more = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;
const KIND_SAID = { deposit: 'a deposit', transfer: 'a private transfer', withdrawal: 'a withdrawal', other: 'a settle' };
const kindSaid = (b) => (kindOf(b) === 'batch' ? `a batch of ${(b.notes || 0) + (b.spent || 0)} operations` : KIND_SAID[kindOf(b)]);
function paintNow() {
  const q = pool?.queued || 0, l = pool?.leased || 0;
  let state = '', html = 'Reading the network…';
  // The chain has gone unanswered for a while (three reads, about eighteen seconds): what is drawn is the last that was seen, and the sentence says so
  // instead of going on describing proofs that may be over.
  if (chainMisses >= 3 && blocks.length) { state = 'lost'; html = 'Lost the network. Showing what was last seen, trying again…'; }
  else if (landed && Date.now() - landed.at < NEW_MS) {
    const b = landed.b, by = byOf(b, false);
    state = 'landed'; html = `Block <b>#${b.height.toLocaleString('en-US')}</b> just landed: ${esc(kindSaid(b))}${by ? `, proved by ${by}` : ''}.`;
  } else if (pool && l) { state = 'busy'; html = `<b>${many(l, 'proof')}</b> ${l === 1 ? 'is' : 'are'} being made right now${q ? `, ${q.toLocaleString('en-US')} more waiting` : ''}.`; }
  else if (pool && q) { state = 'busy'; html = `<b>${many(q, 'proof')}</b> ${q === 1 ? 'waits' : 'wait'} for a prover.`; }
  else if (pool && salts?.live?.length) { state = 'quiet'; html = `No proof is waiting. The nodes mine salts meanwhile${salts.rate ? `, ${esc(rateText(salts.rate))}` : ''}.`; }
  else if (pool) { state = 'quiet'; html = 'Quiet right now. A private deposit starts the next proof.'; }
  else if (chainMisses >= 2 && !blocks.length) html = 'The network is not answering. Trying again…';
  if (html !== nowShown) { nowShown = html; $('#net-say-t').innerHTML = html; }
  $('#net-say').dataset.s = state;
}
const beat = () => { const b = $('#net-beat'); b.classList.remove('ping'); void b.offsetWidth; b.classList.add('ping'); };
// A figure on the stage: written only when it changes, and lit for a moment when it does (not on its first reading).
function setNum(sel, text) {
  const el = $(sel);
  if (el.textContent === text) return;
  const first = el.textContent === '—';
  el.textContent = text;
  if (!first) { el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick'); }
}
// What a proof pays, on the stage's button: its points at what a point is paid today so far, said as today's figure once that is under the most a point
// may be paid (the day's points have outgrown the day's amount); the most while it is not, or while the day's points are unread.
function paintOffer() {
  const t = pool?.terms, pts = t?.pointsPerProof, cap = capOf(points), rate = pointRate();
  // what a point is paid: today's so far once the day's points are read, else the most; a pool that pays part of a proof when its deposit lands says what is
  // paid at the proof, and the most with the rest
  const unit = rate ?? cap, full = rewardWei(pts, unit), atProof = paidAtProof(pts, t), first = rewardWei(atProof, unit);
  const today = rate != null && cap != null && BigInt(rate) < BigInt(cap) ? ' today' : '';
  $('#net-join-pay').textContent = !full ? '' : atProof < pts ? (first ? `${tac(first)} TAC a proof${today}, up to ${tac(full)}` : `up to ${tac(full)} TAC a proof`)
    : today ? `${tac(full)} TAC a proof today` : `up to ${tac(full)} TAC a proof`;
}

// With proofs waiting, what waits; with none, the nodes grinding salts meanwhile.
function waitingText() {
  const n = (pool?.queued || 0) + (pool?.leased || 0);
  return pool ? (n ? `${n} pending` : salts?.live?.length ? 'mining salts' : 'waiting for work') : '';
}

// The next block's tile: a square for each proof waiting in it (up to nine), the ones being proved lit; three slow ones while nothing waits.
function nextCells() {
  const q = pool?.queued || 0, l = pool?.leased || 0, n = Math.min(9, q + l);
  return n ? Array.from({ length: n }, (_, k) => `<i class="${k < l ? 'on' : 'q'}"></i>`).join('') : '<i></i><i></i><i></i>';
}
let nextShown = null;
function paintNet() {
  const q = pool?.queued ?? null, l = pool?.leased ?? null;
  const nx = document.getElementById('next-o');
  if (nx) nx.textContent = waitingText();
  // Nothing queued: the second cell says how fast the nodes grind salts meanwhile (the crowd below counts them).
  const mining = pool && !(q || l) && salts?.live?.length;
  $('#l-lease').textContent = mining ? 'Salts a second' : 'Proving now';
  setNum('#n-wait', q == null ? '—' : String(q));
  setNum('#n-lease', mining ? (salts.rate ? rateText(salts.rate).replace('/s', '') : '—') : l == null ? '—' : String(l));
  $('#s-lease').classList.toggle('hot', !mining && l > 0);
  $('#chain .blk.next')?.classList.toggle('busy', l > 0);
  // The last 24 hours (today's alone would drop to nothing at midnight UTC); today's from an API that does not count them yet.
  const provers = pool?.miners24h ?? pool?.minersToday, done = pool?.done24h ?? pool?.doneToday;
  setNum('#n-provers', provers == null ? '—' : provers.toLocaleString('en-US'));
  setNum('#n-done', done == null ? '—' : done.toLocaleString('en-US'));
  // what the mining campaign has paid out so far, from the points service's pot (the same figure as "Prover pot" under More numbers)
  const credited = points?.pocket?.creditedWei;
  setNum('#n-paid', /^\d+$/.test(String(credited ?? '')) ? Number(tac(String(BigInt(credited) + (paidS1 ?? 0n)), 0)).toLocaleString('en-US') : '—');
  paintIdle(); paintNow(); paintOffer();
  const cells = nextCells(), ghost = $('#chain .cube.ghost');
  if (cells !== nextShown && ghost) { nextShown = cells; ghost.innerHTML = cells; }   // drawn again only when the counts change, so the lit squares keep their beat
  paintBoard();
}

// Today's contributors: pool proofs and GPU-board jobs are kept apart, beside their points and estimated TAC at today's rate so far. Under
// them, how the day's TAC is shared and when its final rate is known.
function paintBoard() {
  // ranked by what the day pays them, pool proofs and board work together; before today's tallies are read, the pool's own count
  const day = today();
  const top = day.size ? [...day.values()].sort((a, b) => b.points - a.points || b.proofs - a.proofs) : pool?.top || [], pts = new Map([...day].map(([k, m]) => [k, m.points]));
  const per = pointRate(), daily = points?.terms?.dailyWei, said = per && /^[1-9]\d*$/.test(String(daily ?? ''));
  $('#board-rate').hidden = !said;
  if (said) $('#board-rate').textContent = `Up to ${Number(tac(daily, 0)).toLocaleString('en-US')} TAC a day · ${tac(per, 4)} TAC a point so far · paid after the UTC day ends`;
  // how a proof's points follow the time it took (the pool's terms.pay), so a faster proof earning more is no surprise
  const rule = payRuleText(pool?.terms?.pay, pool?.terms?.pointsPerProof, { pct: pool?.terms?.work?.pct, windowSecs: pool?.terms?.landing?.windowSecs });
  $('#board-rule').textContent = rule; $('#board-rule').hidden = !rule;
  const by = (m) => (day.size ? m.points : m.proofs) || 0, lead = Math.max(1, ...top.map(by));
  if (!top.length) { if (!$('#board .empty')) $('#board').innerHTML = '<li class="empty">Nobody yet. Be first.</li>'; return; }
  const row = (m, i) => {
    const r = rewardWei(pts.get(String(m.miner).toLowerCase()), per), s = median(feed.filter((p) => p.miner === m.miner).map((p) => p.secs));
    const work = day.size ? dayWorkText(m, { compact: true }) : `${m.proofs} ${m.proofs === 1 ? 'proof' : 'proofs'}`;
    return `<li${m.miner === me() ? ' class="me"' : ''} style="--w:${Math.max(3, Math.round((by(m) / lead) * 100))}%"><span class="rk num">${i + 1}.</span>${who(m.miner)}<small class="work">${work}</small><b>${r ? `≈ ${tac(r)} TAC` : ''}</b><small class="spd">${s ? `${esc(took(s))} each` : '–'}</small></li>`;
  };
  const mine = me() ? top.findIndex((m) => String(m.miner).toLowerCase() === me()) : -1;
  $('#board').innerHTML = top.slice(0, 8).map(row).join('') + (mine >= 8 ? `<li class="gap" aria-hidden="true"></li>${row(top[mine], mine)}` : '');
}

// The prover pot (GET /mine pocket): what the campaign has paid and what is left.
function paintPot() {
  // What a computer can expect: how long a proof takes the community (the middle of the newest, Tacit's own left out), and the salt pot's day.
  const span = proofSpan(feed.filter((p) => !p.house && p.secs).map((p) => p.secs)), sp = salts?.pointsPerDay ? rewardWei(salts.pointsPerDay, pointRate()) : null;
  $('#typ-row').hidden = !span; if (span) $('#typ').textContent = span;
  $('#saltpot-row').hidden = !sp; if (sp) $('#saltpot').textContent = `up to ${tac(sp)} TAC, shared by work`;
  const k = points?.pocket, ok = k && /^\d+$/.test(String(k.remainingWei)) && /^\d+$/.test(String(k.creditedWei));
  $('#pot-row').hidden = !ok;
  if (ok) $('#pot').textContent = `${Number(tac(k.remainingWei, 0)).toLocaleString('en-US')} TAC left · ${Number(tac(k.creditedWei, 0)).toLocaleString('en-US')} paid`;
}

let paidShown = null, rankShown = null, streakShown = null;
function paint() {
  const state = localState(health, mine), h = headline(state, mine), job = jobView(mine?.job);
  const day = today(), mineRow = me() ? day.get(me()) || null : null, earned = mineRow ? rewardWei(mineRow.points, pointRate()) : null;
  $('#state').dataset.s = state;
  // the stage's button says what this computer is doing once its node is on (it still goes to the node's card)
  const jt = state === 'proving' && mine?.on ? 'Your node is proving' : state === 'waiting' ? 'Your node is on' : 'Start proving', js = $('#net-join span');
  if (js.textContent !== jt) js.textContent = jt;
  // Once the line is copied, a computer with no prover yet is waiting for it to start.
  const tabOn = tab.state().on;
  $('#title').textContent = state === 'none' && tabOn ? 'Mining in this tab' : state === 'none' && copied ? 'Waiting for tacit-prover…' : h.title;
  $('#state').classList.toggle('copied', state === 'none' && copied && !tabOn);
  $('#state').classList.toggle('tab', state === 'none' && tabOn);
  // A tab left open shows what the node is doing; a browser that blocks the page from the computer's prover says so.
  // and what it has earned today, so a tab in the background still shows how the day is going
  const total = earned ? ` · ≈ ${tac(earned)} TAC today` : '';
  document.title = state === 'proving' ? `Proving${total} · ${BASE_TITLE}` : state === 'waiting' ? `Node on${total} · ${BASE_TITLE}` : state === 'none' && tabOn ? `Mining in this tab${total} · ${BASE_TITLE}` : BASE_TITLE;
  $('#blocked').hidden = !(blocked && state === 'none');
  const forge = $('#forge');
  forge.hidden = !job;
  if (job) {
    $('#stage').textContent = `${job.stage} · ${job.left}`;
    forge.querySelectorAll('li').forEach((li, i) => {
      li.className = i < job.step ? 'done' : i === job.step ? 'now spin' : '';
    });
  }
  // A proof this computer just had taken: the reward it won, for a moment.
  if (mine && typeof mine.proved === 'number') {
    if (lastProved != null && mine.proved > lastProved) {
      // at the pace this address has been proving (the median of its proofs in the feed): a slower machine's proof earns less (payPoints)
      const pace = median(feed.filter((p) => String(p.miner).toLowerCase() === me()).map((p) => p.secs));
      const r = rewardWei(paidAtProof(payPoints(pool?.terms?.pointsPerProof, pace, pool?.terms?.pay), pool?.terms), pointRate()), w = $('#win');
      w.textContent = r ? `+${tac(r)} TAC` : 'Proved';
      w.classList.remove('go'); void w.offsetWidth; w.classList.add('go');
      readRemote(); readFeed();
    }
    lastProved = mine.proved;
  }
  const go = $('#go');
  go.hidden = !h.button;
  go.textContent = other() ? 'Pay to this address' : h.button || '';
  go.disabled = busy;
  go.classList.toggle('ghost', h.button === 'Pause' && !other());
  paintMe();
  // the setup line also updates a node from before salt mining, or before gentle mining (view.js proverUpdate: a prover never updates itself)
  const setup = $('#setup'), words = setupText(os);
  setup.hidden = state !== 'none' && state !== 'old' && !proverUpdate(mine);
  // Windows' first step (installing Ubuntu) is for a computer with no prover yet; one that has it only updates, in Ubuntu
  setup.dataset.os = os;
  setup.toggleAttribute('data-first', state === 'none');
  // With no prover on this computer the first step is the tab (nothing to install); the setup line is the step after it, so its button steps back.
  $('#setup-more').hidden = state !== 'none' || isPhone(navigator.userAgent);
  $('#copy').classList.toggle('ghost', state === 'none');
  for (const b of setup.querySelectorAll('[data-os]')) b.setAttribute('aria-pressed', String(b.dataset.os === os));
  $('#copy').textContent = addr() ? words.button : words.need;
  $('#setup-hint').textContent = words.hint;
  $('#cmd').textContent = proveCommand(addr());
  const l = mineLines(pool, points, { tally, address: addr(), dayPoints: dayPoints() });
  $('#pays').textContent = l.pays || '—';
  paintPot();
  $('#today').textContent = mineRow ? `${dayWorkText(mineRow)}${earned ? ` · ≈ ${tac(earned)} TAC` : ''}` : (l.today || '—');
  $('#today-row').hidden = !mineRow && !l.today;
  // where this address stands among today's provers, and how far it is to the next place
  const st = standing(day, me()), rk = $('#rank-row'), nf = (x) => x.toLocaleString('en-US');
  rk.hidden = !me() || !st.n;
  if (!rk.hidden) {
    const more = st.rank ? (st.above ? `${nf(st.above.need)} more ${st.above.need === 1 ? 'point' : 'points'} to pass #${st.above.rank}` : st.lead ? `ahead by ${nf(st.lead)} ${st.lead === 1 ? 'point' : 'points'}` : 'first today') : `${nf(st.n)} ${st.n === 1 ? 'prover has' : 'provers have'} earned today`;
    const html = st.rank ? `#${nf(st.rank)} of ${nf(st.n)}<small>${esc(more)}</small><span class="climb" style="--w:${Math.round(st.share * 100)}%"></span>` : `Not yet<small>${esc(more)}</small>`;
    if (html !== rankShown) { rankShown = html; $('#rank').innerHTML = html; }
  }
  // days in a row this address has earned points, once the paid days' records are read (readHistory)
  const sk = $('#streak-row'), run = me() && historyKey === `${me()}:${utcDay()}` ? streak(pastDays, utcDay(), !!(mineRow && mineRow.points > 0)) : null;
  sk.hidden = !run || !(run.days >= 2 || run.risk);
  if (!sk.hidden) {
    const html = `${run.days} ${run.days === 1 ? 'day' : 'days'}<small>${run.risk ? 'prove today to keep it' : 'kept today'}</small>`;
    if (html !== streakShown) { streakShown = html; $('#streak').innerHTML = html; }
  }
  $('#payout-row').hidden = !mineRow;
  if (mineRow) $('#payout').textContent = `estimate, settled after the UTC day ends (in ${untilDayEnds().replace(/ /g, '\u00a0')})`;
  // At this address's rate so far today (from two hours into the day: there are only as many proofs as people press for), never past what
  // this computer's own pace or a count a day allows.
  const mySecs = median(feed.filter((p) => String(p.miner).toLowerCase() === me()).map((p) => p.secs));
  const into = (Date.now() % 86_400_000) / 86_400_000;
  const poolPart = mineRow?.pool, boardPart = mineRow?.board;
  const rate = poolPart?.proofs && into >= 1 / 12 ? Math.round(poolPart.proofs / into) : 0;
  // What a pool proof has paid this address today on average, at today's rate so far, else what one proof pays at that rate; the board's work
  // (a GPU's batches and blocks, paid by the batch) is taken at its own pace so far, with no cap of the pool's.
  const perDay = rate ? Math.min(rate, pool?.terms?.proofsPerMinerDay || Infinity, mySecs ? Math.floor(86400 / mySecs) : Infinity) : 0;
  const poolEarned = poolPart?.points ? rewardWei(poolPart.points, pointRate()) : null;
  const per = poolEarned && poolPart.proofs ? poolEarned / BigInt(poolPart.proofs) : rewardWei(pool?.terms?.pointsPerProof, pointRate());
  const boardPace = boardPart?.points && into >= 1 / 12 ? rewardWei(Math.round(boardPart.points / into), pointRate()) : null;
  const paceWei = (perDay && per ? per * BigInt(perDay) : 0n) + (boardPace || 0n), paceBoard = boardPace ? Math.round(boardPart.proofs / into) : 0;
  $('#pace-row').hidden = !paceWei;
  if (paceWei) $('#pace').textContent = `about ${tac(paceWei)} TAC a day (${dayWorkText({ proofs: perDay + paceBoard, pool: { proofs: perDay }, board: { proofs: paceBoard } }, { points: false })})`;
  const credited = points?.account?.creditedWei;
  $('#paid-row').hidden = !/^\d+$/.test(String(credited ?? ''));
  const paid = $('#paid-row').hidden ? paidShown : `${esc(tac(credited))} TAC · <a href="/rewards/">Rewards</a>`;
  if (paid !== paidShown) { paidShown = paid; $('#paid').innerHTML = paid; }
  $('#run').textContent = mine?.proved ? String(mine.proved) : '0';
  $('#run-row').hidden = !mine || typeof mine.on !== 'boolean';
  paintSalt();
  paintReview();
}

// The address this computer's prover pays while it is on, when that is not the one in the field: the node says so, and its button moves it.
const other = () => { const m = mine?.on ? cleanAddress(mine.miner) : null; return m && me() && m.toLowerCase() !== me() ? m : null; };
let meShown = null;
function paintMe() {
  const a = addr(), o = other(), el = $('#me');
  if (meShown === `${a}|${o}`) return;                             // drawn again only when it changes, so the invader keeps marching
  meShown = `${a}|${o}`;
  ensurePfps([a, o].filter(Boolean), true);                        // (this person's own: their pictures are asked for by the private route, not with the board's)
  el.innerHTML = o ? `${face(o, 40)}<span>This computer pays ${esc(short(o))}</span>` : a ? `${face(a, 40)}<span>${esc(short(a))}</span>` : '';
}

let remoteTimer = 0, markedFor = null;
function addressChanged() {
  const a = addr();
  paintMe();
  const typed = $('#addr').value.trim();
  $('#addr').setAttribute('aria-invalid', typed && !a ? 'true' : 'false');
  $('#addr-bad').textContent = typed && !a ? (/\.eth$/i.test(typed) ? 'Use the 0x address, not the name.' : cleanAddress(typed) ? 'The capitals in that address do not match its checksum, so a letter is mistyped. Copy it again.' : 'That is not an address: 0x and 40 letters or digits.') : '';
  if (a) { try { localStorage.setItem(SAVED_ADDR, a); } catch {} if (!proverMining) tab.setMiner(a); }   // the tab's shares follow the address in the field (beside the prover, the prover's)
  misses = 0;
  paint();
  if (phase1Read) paintPhase1();   // the ceremony's line carries the address as its --handle (once the head is read: before, the card stays out of sight)
  // The strip, the feed, the crowd and the GPU card mark this address: drawn again when it is another one, not on every keystroke; the
  // points service is asked once the typing pauses.
  if (markedFor !== me()) { markedFor = me(); if (blocks.length) paintChain(new Set()); paintFeed(); paintCrowd(); paintGpu(); }
  clearTimeout(remoteTimer);
  remoteTimer = setTimeout(() => readRemote().then(paint), 300);
}

async function toggle() {
  // Paying another address, the button moves this computer to the field's: a Start with that address.
  const sw = !!other(), on = sw || !mine?.on, a = addr();
  if (on && !a) { $('#addr').focus(); say('Enter the address the TAC goes to.', true); return; }
  busy = true; paint();
  try {
    const r = await fetch(`${LOCAL}/mine`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(on ? { miner: a, on } : { on }) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(j?.error || `tacit-prover answered ${r.status}`);
    mine = j;
    say(sw ? `This computer now pays ${short(a)}.` : on ? 'Started. The first proof downloads 6.2 GB before it begins.' : (mine.job ? 'Pausing after the proof under way.' : 'Paused.'));
  } catch (e) { say(e.message || 'tacit-prover did not answer.', true); }
  busy = false; paint();
}

function say(text, bad = false) {
  const s = $('#say');
  s.textContent = text;
  s.classList.toggle('err', bad);
}

// The GPU card: the command for this address, what a Bitcoin batch pays (the board's points for it, at what a point is paid today so far),
// how many GPUs are on the board (asked for work in the last two minutes, or proving a batch: one asks for nothing while it proves), and
// this address's own GPU (its board name is c-<address>).
let boardPay = null, gpus = null, houseGpu = null;
// A GPU proves Bitcoin batches and, once the board offers them, the Tacit chain's blocks (program 'tacit-block'): both are public work.
const BTC = 'btc-state', BLOCK = 'tacit-block', GPU_NAME = /^c-(0x[0-9a-f]{40})$/;
const cleanGpus = (ws) => (Array.isArray(ws) ? ws.filter((w) => w && w.community === true && GPU_NAME.test(String(w.name)) && Array.isArray(w.programs) && (w.programs.includes(BTC) || w.programs.includes(BLOCK)))
  .map((w) => ({ miner: GPU_NAME.exec(w.name)[1], proved: count(w.proved) || 0, seen: count(w.lastSeenSeconds), proving: w.racing === BTC ? 'a batch' : w.racing === BLOCK ? 'a block' : null, blocks: w.programs.includes(BLOCK) })) : null);
// Tacit's own GPU is on the board under its own name (not a community `c-` one): on when it asked for work in the last two minutes.
const houseOn = (ws) => (Array.isArray(ws) ? ws.some((w) => w && w.community !== true && count(w.lastSeenSeconds) != null && w.lastSeenSeconds < 120) : null);
const gpuOn = (g) => g.proving || (g.seen != null && g.seen < 120);
const gpuCommand = () => `curl -fsSL https://tacit.finance/prove-gpu.sh | sh -s -- ${addr() || '0xYourAddress'}`;
function paintGpu() {
  $('#gpu-cmd').textContent = gpuCommand();
  $('#gpu-copy').textContent = gpuCopied ? 'Copied' : addr() || $('#desk').hidden ? 'Copy' : 'Add address';
  const pts = Number(boardPay?.pointsByProgram?.[BTC]), r = Number.isSafeInteger(pts) ? rewardWei(pts, pointRate()) : null;
  const bpts = Number(boardPay?.pointsByProgram?.[BLOCK]), br = Number.isSafeInteger(bpts) ? rewardWei(bpts, pointRate()) : null;
  // a press (a person's settle, raced as it happens) pays the board's points for one proof
  const ppts = Number(boardPay?.pointsPerProof), pr = Number.isSafeInteger(ppts) ? rewardWei(ppts, pointRate()) : null;
  const more = [br ? `${tac(br)} a chain block` : null, pr ? `${tac(pr)} a press` : null].filter(Boolean);
  $('#btc-pay').textContent = r ? (more.length ? `${tac(r)} TAC a batch, ${more.join(', ')}` : `${tac(r)} TAC each`) : '';
  $('#gpu-n').textContent = gpus ? (houseGpu ? `${gpus.filter(gpuOn).length + 1} · Tacit's ${gpus.filter(gpuOn).length ? 'included' : 'own'}` : String(gpus.filter(gpuOn).length)) : '—';
  const g = gpus && me() ? gpus.find((x) => x.miner === me()) : null;
  $('#gpu-me-row').hidden = !g;
  const unit = g?.blocks ? ['proof', 'proofs'] : ['batch', 'batches'];
  if (g) $('#gpu-me').textContent = `${g.proving ? `proving ${g.proving}` : gpuOn(g) ? 'waiting for its turn' : `seen ${ago(Date.now() - (g.seen || 0) * 1000)}`} · ${g.proved} ${g.proved === 1 ? unit[0] : unit[1]}`;
}
async function readBoardPay() { const s = await get(`${API}/prover/board`); if (s?.pay) boardPay = s.pay; if (s) { gpus = cleanGpus(s.workers); houseGpu = houseOn(s.workers); } boardTried = true; paintGpu(); paintCrowd(); }
let gpuCopied = false;
$('#gpu-copy').addEventListener('click', async () => {
  if (!addr() && !$('#desk').hidden) { askAddress(); return; }
  try { await navigator.clipboard.writeText(gpuCommand()); gpuCopied = true; paintGpu(); setTimeout(() => { gpuCopied = false; paintGpu(); }, 1500); } catch {}
});
// The code-review card (review.js): this computer's help desk job, switched on and off here, the line that gets its model, and the address's review record.
function paintReview() {
  const v = reviewView({ proverUp: !!health?.ok, desk, stats: deskStats, me: me() });
  $('#review-state').textContent = v.state; $('#review-n').textContent = v.online;
  $('#review-get').hidden = !v.cmd; $('#review-cmd').textContent = FETCH_CMD;
  const go = $('#review-go'); go.hidden = !v.button; if (v.button) go.textContent = reviewBusy ? '…' : v.button; go.disabled = reviewBusy;
  $('#review-me-row').hidden = !v.record; if (v.record) $('#review-me').textContent = v.record;
  if (v.note !== reviewNote) { reviewNote = v.note; reviewSay(v.note, true); }   // what stopped a fetch of the model, in the prover's words; cleared when it is tried again
  // What a checked review pays at today's rate and the most an address earns from it in a day; this address's reviews today. Only once it is paid.
  const pay = deskStats?.pay, rate = pointRate(), each = pay ? rewardWei(pay.perUnit, rate) : null, most = pay ? rewardWei(pay.maxPerDay, rate) : null;
  $('#review-pay-row').hidden = !(each && most);
  if (each && most) $('#review-pay').textContent = `${tac(each, 4)} TAC a checked review, up to ${tac(most)} a day`;
  const who = desk?.miner || me(), mineDay = pay && who && reviewDay?.day === utcDay() ? reviewDay.miners.find((m) => m.miner === who) : null, got = mineDay ? rewardWei(mineDay.points, rate) : null;
  $('#review-day-row').hidden = !mineDay;
  if (mineDay) $('#review-day').textContent = `${mineDay.points.toLocaleString('en-US')} ${mineDay.points === 1 ? 'review' : 'reviews'}${got ? ` · ${tac(got)} TAC` : ''}`;
}
function reviewSay(text, bad = false) { const s = $('#review-say'); s.textContent = text; s.hidden = !text; s.classList.toggle('err', bad); }
async function toggleReview() {
  if (!desk) return;
  const on = pressTurnsOn(desk);
  reviewBusy = true; paintReview();
  try {
    const r = await fetch(`${LOCAL}/helpdesk`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on, api: HELPDESK }) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(j?.error || `tacit-prover answered ${r.status}`);
    desk = cleanDesk(j); reviewSay('');   // the status row says what it does now; the note is for what went wrong
  } catch (e) { reviewSay(e.message || 'tacit-prover did not answer.', true); }
  reviewBusy = false; paintReview();
}
async function readReview() {
  const d = utcDay(), [s, c] = await Promise.all([get(`${HELPDESK}/stats`, 8000), get(`${HELPDESK}/helpdesk/credits?day=${d}`, 8000)]);
  deskStats = cleanStats(s);
  if (c && c.day === d && Array.isArray(c.miners)) { const ms = c.miners.map(cleanMiner).filter(Boolean); reviewDay = { day: d, points: sumPoints(ms), miners: ms }; }
  paintReview();
}
$('#review-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(FETCH_CMD); $('#review-copy').textContent = 'Copied'; setTimeout(() => { $('#review-copy').textContent = 'Copy'; }, 1500); } catch {}
});
// The setup card (phase1.js): each ceremony set up so far (phase 1, then each phase 2), its head, and the line that contributes to the one
// picked. Out of sight until PHASE1_API names a coordinator. The line is for the visitor's kind of computer (guessed from the browser,
// refined where it tells the architecture), until the switch picks another.
let phase1Cmd = '', phase1Local = null, phase1Busy = false, phase1Pay = null, phase1Copied = false, phase1Read = false;
let cerHeads = {}, cerMissed = {}, cerPicked = null, cerChosen = false;
let phase1Plat = platformGuess(navigator.userAgent, navigator.platform), phase1Picked = false;
navigator.userAgentData?.getHighEntropyValues?.(['architecture']).then((u) => { if (!phase1Picked) { phase1Plat = platformGuess(navigator.userAgent, navigator.platform, u.architecture); if (phase1Read) paintPhase1(); } }).catch(() => {});
function paintPhase1() {
  const live = liveCeremonies();
  if (!cerChosen || !live.some((c) => c.id === cerPicked)) cerPicked = pickCeremony(live, cerHeads, phase1Local);
  const cer = live.find((c) => c.id === cerPicked);
  const v = cer && ceremonyView(cer, { head: cerHeads[cer.id], plat: phase1Plat, handle: addr() || '' });
  $('#phase1').hidden = !v;
  if (!v) return;
  // the switch between ceremonies, once more than one is set up
  const pick = $('#cer-pick');
  pick.hidden = live.length < 2;
  if (pick.childElementCount !== live.length) {
    pick.replaceChildren(...live.map((c) => { const b = document.createElement('button'); b.type = 'button'; b.dataset.cer = c.id; b.textContent = c.name; b.addEventListener('click', () => { cerPicked = c.id; cerChosen = true; paintPhase1(); }); return b; }));
  }
  for (const b of pick.querySelectorAll('[data-cer]')) b.setAttribute('aria-pressed', String(b.dataset.cer === cerPicked));
  $('#phase1-kind').textContent = cer.kind; $('#h-phase1').textContent = cer.title; $('#phase1-what').textContent = cer.what;
  $('#phase1-about').textContent = cer.about;
  $('#phase1-how').href = `https://github.com/z0r0z/tacit/tree/main/${cer.src}`;
  const l = localView({ proverUp: !!health?.ok, local: phase1Local, cer });
  $('#phase1-me').textContent = l.state;
  const go = $('#phase1-go'); go.hidden = !l.button; if (l.button) go.textContent = phase1Busy ? '…' : l.button; go.disabled = phase1Busy;
  $('#phase1-state').textContent = v.state; $('#phase1-queue').textContent = v.queue;
  phase1Cmd = v.cmd; $('#phase1-get').hidden = !v.cmd; $('#phase1-cmd').textContent = v.cmd;
  $('#phase1').dataset.p1 = phase1Plat;
  for (const b of $('#phase1-os').querySelectorAll('[data-p1]')) b.setAttribute('aria-pressed', String(b.dataset.p1 === phase1Plat));
  $('#phase1-hint').textContent = platformHint(phase1Plat, cer);
  // with no address in the field, the button asks for it first (the ceremony's points go to the address after --handle), as the GPU card's does
  $('#phase1-copy').textContent = phase1Copied ? 'Copied' : addr() || $('#desk').hidden ? 'Copy' : 'Add address';
  const pay = phase1Pay && payView(phase1Pay, cer.api);
  $('#phase1-pay-row').hidden = !pay;
  if (pay) $('#phase1-pay').textContent = `Up to ${tac(pay.eachWei)} TAC, once per address`;
}
async function readPhase1() {
  const live = liveCeremonies();
  const [l, p, ...hs] = await Promise.all([health?.ok ? get(`${LOCAL}/ceremony`, 2500) : null, get(`${POINTS}/ceremony`, 8000), ...live.map((c) => get(`${c.api}/api/head`, 8000))]);
  // one or two missed reads keep the last answer; a third in a row says the ceremony is not reachable
  cerHeads = Object.fromEntries(live.map((c, i) => {
    const h = cleanHead(hs[i]);
    cerMissed[c.id] = h ? 0 : (cerMissed[c.id] || 0) + 1;
    return [c.id, h ?? (cerMissed[c.id] < 3 ? cerHeads[c.id] ?? null : null)];
  }));
  phase1Local = cleanLocal(l); phase1Pay = p ?? phase1Pay; phase1Read = true; paintPhase1();
}
for (const b of $('#phase1-os').querySelectorAll('[data-p1]')) b.addEventListener('click', () => { phase1Plat = b.dataset.p1; phase1Picked = true; paintPhase1(); });
function phase1Say(t) { const el = $('#phase1-say'); el.textContent = t || ''; el.hidden = !t; }
// The button switches this computer's turn on or off (tacit-prover's POST /ceremony); it takes its turn while mining.
$('#phase1-go').addEventListener('click', async () => {
  if (!phase1Local) return;
  phase1Busy = true; paintPhase1();
  try {
    const r = await fetch(`${LOCAL}/ceremony`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on: !phase1Local.on }) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(j?.error || `tacit-prover answered ${r.status}`);
    phase1Local = cleanLocal(j); phase1Say('');
  } catch (e) { phase1Say(e.message || 'tacit-prover did not answer.'); }
  phase1Busy = false; paintPhase1();
});
$('#phase1-copy').addEventListener('click', async () => {
  if (!addr() && !$('#desk').hidden) { askAddress(); return; }
  try { await navigator.clipboard.writeText(phase1Cmd); phase1Copied = true; paintPhase1(); setTimeout(() => { phase1Copied = false; paintPhase1(); }, 1500); } catch {}
});
$('#review-go').addEventListener('click', toggleReview);
// A copy button with no address to put in its line takes the reader to the field.
function askAddress() {
  const f = $('#addr');
  f.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  f.focus();
  say('Enter the address the TAC goes to.', true);
}

// Salt mining (worker/src/salt-pool.js): the day's points shared by work, this address's part of them so far, what this computer grinds
// (tacit-prover's GET /mine `salt`), and the best addresses banked for Tacit's next contracts.
const HEX40 = /^0x[0-9a-f]{40}$/;
const cleanFind = (b) => ({ address: HEX40.test(String(b?.address)) ? b.address : null, bits: count(b?.bits), miner: cleanAddress(b?.miner), house: b?.house === true, at: count(b?.at), spent: b?.spent === true });
const cleanSalts = (s) => (s && typeof s === 'object' ? {
  // the kinds of salt the pool takes (the first is the one to grind) and the shop and market of the vanity kind: all the tab miner needs to follow the pool (tabmine.js termsFrom)
  schemes: (Array.isArray(s.schemes) ? s.schemes : []).filter((x) => x === 'createx' || x === 'market'), shop: HEX40.test(String(s.shop)) ? s.shop : null, market: HEX40.test(String(s.market)) ? s.market : null,
  minBits: count(s.minBits), maxWeightBits: count(s.maxWeightBits), pointsPerDay: count(s.pointsPerDay), miners: count(s.today?.miners), shares: count(s.today?.shares), weight: Number(s.today?.weight) || 0,
  top: (Array.isArray(s.top) ? s.top : []).map((m) => ({ miner: cleanAddress(m?.miner), weight: Number(m?.weight) || 0, shares: count(m?.shares),
    best: HEX40.test(String(m?.best?.address)) && count(m?.best?.bits) ? { address: m.best.address, bits: m.best.bits } : null })).filter((m) => m.miner),
  bank: (Array.isArray(s.bank) ? s.bank : []).map(cleanFind).filter((b) => b.address), banked: count(s.banked) || 0,
  // The newest good finds (`recent`, from the API that keeps them); an older API has only the bank, whose finds carry a time too.
  recent: (Array.isArray(s.recent) ? s.recent : Array.isArray(s.bank) ? s.bank : []).map(cleanFind)
    .filter((b) => b.address && b.bits && b.at && (b.house || b.miner)),
  // every node the pool lists as grinding now: the floor counts them all and draws as many as fit its row (the limit is only against an answer of absurd length)
  live: (Array.isArray(s.live) ? s.live : []).map((m) => ({ miner: cleanAddress(m?.miner)?.toLowerCase() || null, house: m?.house === true })).filter((m) => m.miner).slice(0, 2000),
  rate: Number.isFinite(Number(s.rate)) && Number(s.rate) >= 0 ? Number(s.rate) : 0,
} : null);
let bankShown = null, bestShown = null, bestHtmlShown = null;
// Every banked address (GET /prover/salt/bank: the summary lists only the best ten), and which of them hold a contract now. A banked salt
// can only be used by Tacit's deployer, so code at its address means it was spent: that deploy is how the work gets used.
let fullBank = null, bankReadAt = 0;
const deployed = new Set();
// An address's row: its zero bytes picked out, who found it, and a link to the contract if it was spent.
const saltRow = (b, cls = '') => {
  const z = Math.floor((b.bits || 0) / 4), used = deployed.has(b.address), c = [cls, used ? 'used' : ''].filter(Boolean).join(' ');
  return `<li${c ? ` class="${c}"` : ''}><code title="${esc(b.address)}"><b>${esc(b.address.slice(0, 2 + z))}</b>${esc(b.address.slice(2 + z, 18))}…</code><small>${used ? `<a class="dep" href="https://etherscan.io/address/${esc(b.address)}" target="_blank" rel="noopener noreferrer">Deployed</a>` : ''}${b.house ? `<span class="who">${face(null)}Tacit GPU</span>` : b.miner ? who(b.miner) : ''}</small></li>`;
};
function paintSalt() {
  const potWei = salts?.pointsPerDay ? rewardWei(salts.pointsPerDay, pointRate()) : null;
  // What the day's proofs leave of the daily pot so far (worker/src/salt-pool.js): it shrinks as proofs come in, so "up to".
  $('#salt-pay').textContent = potWei ? ` · up to ${tac(potWei)} TAC today` : '';
  // A node from before salt mining, or before gentle mining, is told to run the setup line again: it installs the newest.
  if (proverUpdate(mine)) $('#salt-day').textContent = updateText(proverUpdate(mine));
  // Salts share what the day's proofs leave of its TAC: once proofs have used it all, a salt found today pays nothing, and the line says so.
  else if (salts?.pointsPerDay === 0) $('#salt-day').textContent = 'Proofs have used today\'s TAC, so salts pay nothing more today. They pay again from 00:00 UTC. Proofs come first.';
  else if (salts) $('#salt-day').textContent = `Shared by work across ${salts.miners || 0} ${salts.miners === 1 ? 'node' : 'nodes'}. Proofs come first.`;
  // The day's best find, on its own line (the bank's own stars below it): from the nodes' bests today and any find the pool lists as made today.
  const t0 = utcStart();
  const best = [...(salts?.top || []).filter((m) => m.best).map((m) => ({ ...m.best, miner: m.miner })), ...(salts?.bank || []).filter((b) => b.at >= t0), ...(salts?.recent || []).filter((b) => b.at >= t0)]
    .reduce((a, b) => (!a || b.bits > a.bits ? b : a), null);
  $('#salt-best-h').hidden = !best;
  if (best) {
    const aw = saltAward(best);
    $('#salt-best-h').textContent = `Best today · ${zeroBytes(best.bits)}${aw ? ` · ${awardText(aw)}` : ''}`;
  }
  const bestHtml = best ? saltRow(best, bestShown != null && bestShown !== best.address ? 'new' : '') : '';
  if (bestHtml !== bestHtmlShown) { bestHtmlShown = bestHtml; bestShown = best?.address ?? bestShown; $('#salt-best').innerHTML = bestHtml; }
  // The bank's best (five zero bytes and better); until it has one, the best addresses ground today, so the panel shows the hunt.
  const apiBank = salts?.bank?.length ? salts.bank : null;
  const banked = fullBank?.length && fullBank.length >= (apiBank?.length || 0) ? fullBank : apiBank;
  const finds = (banked || (salts?.top || []).filter((m) => m.best).map((m) => ({ ...m.best, miner: m.miner })).sort((a, b) => b.bits - a.bits)).filter((b) => b.address !== best?.address);
  $('#salt-bank-h').hidden = !finds.length;
  // How many are banked and how many of those have been deployed to; the list below scrolls through all of them.
  const spent = banked ? banked.filter((b) => deployed.has(b.address)).length : 0;
  $('#salt-bank-h').textContent = banked ? `Banked for deploys · ${Math.max(banked.length, salts?.banked || 0)}${spent ? ` · ${spent} deployed` : ''}` : 'Best found today';
  const bank = finds.map((b) => saltRow(b)).join(''), box = $('#salt-bank');
  if (bank !== bankShown) { bankShown = bank; const at = box.scrollTop; box.innerHTML = bank; box.scrollTop = at; }   // rows with a picture each: drawn again only when they change, where the reader had scrolled to
  moreBelow();
  const rate = Number(mine?.salt?.rate), mineRow = (salts?.top || []).find((m) => m.miner.toLowerCase() === me());
  const part = mineRow && salts.weight && salts.pointsPerDay ? rewardWei(Math.floor((salts.pointsPerDay * mineRow.weight) / salts.weight), pointRate()) : null;
  const on = mine?.salt?.on === true && Number.isFinite(rate) && rate > 0;
  $('#salt-row').hidden = !(on || mineRow);
  $('#salt').textContent = [mineRow ? `${(mineRow.shares || 0).toLocaleString('en-US')} shares` : null, part ? `${tac(part)} TAC so far` : null, on ? rateText(rate) : null].filter(Boolean).join(' · ') || '—';
  if (salts?.minBits) tab.setMinBits(salts.minBits);
  if (salts) tab.setTerms(termsFrom(salts));
  paintTab();
}
// Whether this computer's tacit-prover is mining, as last heard, and the address it pays. A read that gets no answer (a busy computer can be slow to say) is not
// a pause: the prover is taken as stopped when it says so, or after three reads in a row with no answer. The tab's miner goes by this, so one slow read does not
// send it to the cores and the field's address and back.
let proverMining = false, proverMiner = null, proverSilent = 0, proverHeard = false;
// This page's own node, which it knows without the pool saying so: its prover while it mines, or this tab while it grinds (the crowd row names it either way, so a node that is
// running is never missing from the floor for want of a proof or a share lately).
function ownNode() {
  try { const k = proverMining ? proverMiner || me() : tab.state().on ? tab.state().miner || me() : null; return k ? String(k).toLowerCase() : null; } catch { return null; }
}
function hearProver() {
  if (mine && typeof mine.on === 'boolean') { proverMining = mine.on; proverMiner = cleanAddress(mine.miner) || proverMiner; proverSilent = 0; proverHeard = true; }
  else if (++proverSilent >= 3) { proverMining = false; proverHeard = false; }
}
// Salt mining in this tab (tabmine.js), for a visitor with nothing installed: threads of this page grind the same salts tacit-prover grinds between proofs and
// send their shares for the address in the field. A quarter of the cores unless the person asks for more; not on battery; not while this computer's tacit-prover
// is mining on the cores: then the tab adds the GPU alone, for the address the prover pays (the prover grinds on cores only); in one tab at a time. Where the browser has WebGPU the GPU grinds too
// (saltgpu.js), many times what the cores do: at half by default (it rests as long as it works, so the screen stays smooth), full or off as the person picks.
const CORES = navigator.hardwareConcurrency || 2, SAVED_THREADS = 'tacit-prove-tab-threads';
const savedThreads = () => { try { const n = Number(localStorage.getItem(SAVED_THREADS)); return Number.isInteger(n) && n >= 1 && n <= maxThreads(CORES) ? n : null; } catch { return null; } };
const SAVED_GPU = 'tacit-prove-tab-gpu';
const savedGpu = () => { try { const g = localStorage.getItem(SAVED_GPU); return GPU_LEVELS.includes(g) ? g : null; } catch { return null; } };
let tabThreads = savedThreads() ?? defaultThreads(CORES), tabLock = null, tabNote = '', onBattery = false, batteryOk = false, gpuAble = false, tabGpu = savedGpu() ?? 'half';
const tab = makeTabMiner({ api: API, makeWorker: () => new Worker('/prove/salt-worker.js?cb=db924606', { type: 'module' }), onChange: () => paintTab() });
const holdTab = () => (navigator.locks ? new Promise((res) => { navigator.locks.request('tacit-prove-tab-miner', { ifAvailable: true }, (lock) => { if (!lock) { res(false); return undefined; } res(true); return new Promise((r) => { tabLock = r; }); }).catch(() => res(true)); }) : Promise.resolve(true));
async function tabStart() {
  const beside = proverMining, a = beside ? proverMiner || addr() : addr();   // beside the prover: its address, and the GPU alone
  if (!a) { askAddress(); return; }
  if (tab.state().on || (beside && !gpuAble)) return;
  if (!(await holdTab())) { tabNote = 'Another tab is mining already.'; paintTab(); return; }
  tabNote = ''; say('');   // an earlier "enter the address" is answered
  if (beside && tabGpu === 'off') tabGpu = 'half';
  tab.start({ miner: a, threads: beside ? 0 : tabThreads, minBits: salts?.minBits || 26, terms: termsFrom(salts), gpu: gpuAble ? tabGpu : 'off' });
  paint();
}
function tabStop(o) { tab.stop(o); tabLock?.(); tabLock = null; paint(); }
function tabStep(d) {
  tabThreads = Math.min(maxThreads(CORES), Math.max(1, tabThreads + d));
  try { localStorage.setItem(SAVED_THREADS, String(tabThreads)); } catch {}
  if (!proverMining) tab.setThreads(tabThreads);
  paintTab();
}
function paintTab() {
  const s = tab.state(), go = $('#tab-go'), beside = proverMining, phone = isPhone(navigator.userAgent);
  // tacit-prover has the cores while it mines: the tab keeps the GPU alone, for the prover's address, or stops if it has none; the cores come back when it pauses
  if (s.on && beside && s.threads !== 0) { if (s.gpu.on) { tab.setThreads(0); tab.setMiner(proverMiner || s.miner); } else tabStop(); return; }
  if (s.on && !beside && s.threads === 0) { tab.setThreads(tabThreads); if (addr()) tab.setMiner(addr()); return; }
  if (s.on && s.threads === 0 && !s.gpu.on && !s.paused) { tabNote = s.gpu.failed ? 'The GPU could not be used here.' : ''; tabStop(); return; }   // nothing left to grind on
  go.hidden = phone || (beside && !gpuAble);
  go.textContent = s.on ? (beside ? 'Stop the GPU in this tab' : 'Stop mining in this tab') : beside ? 'Add this computer\'s GPU' : addr() ? 'Mine in this tab' : 'Enter your address first';
  go.classList.toggle('ghost', s.on);
  $('#tab-rows').hidden = !s.on;
  const note = s.error || tabNote || (s.on && s.gpu.failed ? 'The GPU could not be used here: mining on the cores.' : ''); $('#tab-say').textContent = note; $('#tab-say').hidden = !note; $('#tab-say').classList.toggle('err', !!s.error);
  $('#tab-battery').hidden = !(s.on && s.paused === 'battery');
  // what this pace can expect in a day: its part of the day's salt points by weight (tabmine.js dayShare), at what a point is paid today so far
  const share = dayShare({ rate: s.rate, minBits: salts?.minBits || 26, maxWeightBits: salts?.maxWeightBits ?? 20, netWeight: salts?.weight || 0, netRate: salts?.rate || 0, dayFrac: (Date.now() % 86_400_000) / 86_400_000 });
  const paceWei = share && salts?.pointsPerDay ? rewardWei(Math.floor(salts.pointsPerDay * share), pointRate()) : null;
  const pace = paceWei ? `about ${tac(paceWei) === '0' ? 'under 0.01' : tac(paceWei)} TAC a day` : salts?.pointsPerDay === 0 ? 'nothing more today' : '';
  // the node card's own button and line, for a computer with no prover: the tab is its first step
  const main = $('#tab-main'), first = localState(health, mine) === 'none' && !proverHeard && !phone;   // not for a prover that only missed a read
  main.hidden = !first; main.textContent = s.on ? 'Stop' : addr() ? 'Start in this tab' : 'Enter your address first'; main.classList.toggle('ghost', s.on);
  const mainSay = $('#tab-main-say'); mainSay.hidden = !first;
  mainSay.textContent = !s.on ? `Nothing to install. ${gpuAble ? 'This computer\'s GPU and a few of its cores mine' : 'A few of this computer\'s cores mine'} contract addresses while this tab is open.`
    : s.paused === 'battery' ? 'Paused on battery.' : [s.rate ? rateText(s.rate) : 'Starting…', pace].filter(Boolean).join(' · ');
  if (!s.on) return;
  $('#tab-rate').textContent = s.paused === 'battery' ? 'Paused on battery' : s.rate ? rateText(s.rate) : 'Starting…';
  $('#tab-cores-row').hidden = beside;
  $('#tab-n').textContent = `${tabThreads} of ${CORES}`;
  $('#tab-less').disabled = tabThreads <= 1; $('#tab-more').disabled = tabThreads >= maxThreads(CORES);
  $('#tab-gpu-row').hidden = !gpuAble;
  for (const b of document.querySelectorAll('#tab-gpu-row [data-gpu]')) b.setAttribute('aria-pressed', String(b.dataset.gpu === (s.gpu.failed ? 'off' : tabGpu)));
  // what the pool has counted for the address today, and its part of the day's salt points so far; before the first share, about how long one takes
  const part = s.today && salts?.weight && salts.pointsPerDay ? rewardWei(Math.floor((salts.pointsPerDay * s.today.weight) / Math.max(salts.weight, s.today.weight)), pointRate()) : null;
  const eta = s.rate ? Math.max(1, Math.round(2 ** (salts?.minBits || 26) / s.rate / 60)) : null;
  $('#tab-today').textContent = s.today?.shares ? [`${s.today.shares.toLocaleString('en-US')} ${s.today.shares === 1 ? 'share' : 'shares'}`, part ? `${tac(part) === '0' ? '< 0.01' : tac(part)} TAC so far` : null].filter(Boolean).join(' · ')
    : s.waiting ? 'First share found, sending' : s.paused ? '—' : eta ? `First share in about ${eta} min` : '—';
  $('#tab-pace-row').hidden = !pace; $('#tab-pace').textContent = pace;
}
$('#tab-go').addEventListener('click', () => (tab.state().on ? tabStop() : tabStart()));
$('#tab-less').addEventListener('click', () => tabStep(-1));
$('#tab-more').addEventListener('click', () => tabStep(1));
$('#tab-main').addEventListener('click', () => (tab.state().on ? tabStop() : tabStart()));
for (const b of document.querySelectorAll('#tab-gpu-row [data-gpu]')) b.addEventListener('click', () => {
  tabGpu = b.dataset.gpu; try { localStorage.setItem(SAVED_GPU, tabGpu); } catch {}
  if (tabGpu === 'off' && proverMining) { tabStop(); return; }   // beside the prover the GPU is all the tab does
  tab.setGpu(tabGpu); paintTab();
});
// whether this browser has a GPU the page may use: asked once, without asking for the fast one (the grinding thread does, when it starts); a miner already running takes it up
Promise.resolve(navigator.gpu?.requestAdapter?.()).then((a) => { gpuAble = !!a; if (gpuAble && tab.state().on) tab.setGpu(tabGpu); paintTab(); }).catch(() => {});
// On battery it waits for the charger, as tacit-prover does, unless the person says to go on (for this visit).
const batteryPause = () => tab.setPaused(onBattery && !batteryOk ? 'battery' : null);
navigator.getBattery?.().then((b) => { const set = () => { onBattery = !b.charging; batteryPause(); }; b.addEventListener('chargingchange', set); set(); }).catch(() => {});
$('#tab-battery').addEventListener('click', () => { batteryOk = true; batteryPause(); paintTab(); });
addEventListener('pagehide', () => { if (tab.state().on) tabStop({ keepalive: true }); });
setInterval(() => { if (tab.state().on) paintTab(); }, 1000);
// A long list fades at its foot while there is more below it.
function chainEnd() { const c = $('#chain'); c.classList.toggle('end', c.scrollLeft + c.clientWidth >= c.scrollWidth - 2); }
$('#chain').addEventListener('scroll', chainEnd, { passive: true });
addEventListener('resize', chainEnd);
const moreBelow = () => { const b = $('#salt-bank'); b.classList.toggle('more', b.scrollTop + b.clientHeight < b.scrollHeight - 2); };
$('#salt-bank').addEventListener('scroll', moreBelow, { passive: true });
// Every banked address, about once a minute (the API caches it that long). The pool marks a salt `spent` once its address holds code,
// which it reads from the chain itself (worker/src/salt-pool.js), so the page has no RPC of its own to ask: a spent one stays spent.
async function readBank() {
  if (Date.now() - bankReadAt < 55_000) return;
  bankReadAt = Date.now();
  const b = await get(`${API}/prover/salt/bank`);
  if (Array.isArray(b?.bank)) fullBank = b.bank.map(cleanFind).filter((x) => x.address);
  for (const x of fullBank || []) if (x.spent) deployed.add(x.address);
}
async function readSalts() {
  const bank = readBank();                                          // asked beside the summary, not after it
  const s = await get(`${API}/prover/salt`); if (s) salts = cleanSalts(s);
  saltsTried = true;
  for (const x of salts?.bank || []) if (x.spent) deployed.add(x.address);   // the summary's ten carry the same marks
  paintCrowd();                                                     // the floor does not wait for the bank's reading below
  await bank;
  paintSalt(); paintNet(); paintCrowd(); paintFeed();
  saltTop = Math.max(saltTop, goodSalts()[0]?.at || 0);
}

async function copy() {
  const a = addr();
  if (!a) { askAddress(); return; }
  try { await navigator.clipboard.writeText(proveCommand(a)); copied = true; misses = 0; paint(); say(setupText(os).copied); }
  catch {
    const sel = getSelection(), range = document.createRange();
    range.selectNodeContents($('#cmd')); sel.removeAllRanges(); sel.addRange(range);
    say('Press Cmd+C or Ctrl+C to copy it.');
  }
}

// The Relay and Bitcoin tabs' code (the wallet, the header relay, the board's settles) is most of the page's weight and most visitors never
// open those tabs, so it loads when one opens, when the wallet chip is pressed, or when either is pointed at. A browser with a wallet to
// connect again or a relay account (whose settles are sent or seen home from any tab) has it once the page has settled; a wallet connected
// in another tab loads it here too.
let opsLoad = null, opsReady = false;
const loadOps = () => (opsLoad ||= import('/prove/ops.js?cb=9fc58a90').then((m) => { opsReady = true; return m; }));
$('#wallet').title = 'Connect an Ethereum wallet to pay the network fee';
$('#wallet').addEventListener('click', async (e) => {
  if (opsReady) return;                                            // loaded: ops.js has its own handler on the chip
  e.preventDefault();
  await loadOps().catch(() => {});
  $('#wallet').click();
}, { once: true });
window.walletPressed?.(() => $('#wallet').click());                // a press made before this was here (side-early.js)
for (const el of [$('#wallet'), $('#tb-relay'), $('#tb-bitcoin')]) for (const ev of ['pointerenter', 'focus']) el.addEventListener(ev, () => { loadOps().catch(() => {}); }, { once: true });
const OPS_KEYS = ['tacit-trade-wallet', 'tacit-relay-account-v1'];   // evm-wallet.js's remembered wallet, ops.js's relay account
const opsWanted = () => { try { return OPS_KEYS.some((k) => localStorage.getItem(k)); } catch { return false; } };
const whenIdle = (fn) => ('requestIdleCallback' in window ? requestIdleCallback(fn, { timeout: 8000 }) : setTimeout(fn, 4000));
addEventListener('load', () => setTimeout(() => whenIdle(() => { if (opsWanted()) loadOps().catch(() => {}); }), 2500), { once: true });
addEventListener('storage', (e) => { if (e.storageArea === localStorage && e.key === OPS_KEYS[0] && e.newValue) loadOps().catch(() => {}); });

// The node's jobs as tabs: #tab=relay or #tab=bitcoin opens one (a link from a waiting lock carries need= and why= beside it), and the
// other jobs' reads start the first time one of their tabs opens. Each card has its own link too, /prove/#<its data-card>: that opens
// its tab, brings it into view and marks it for a moment; each card's Link copies that address.

// The forwarders the pay page sends private requests through, and whether each answers now (a read of its /health), with the commands to run and check one.
let fwdLoaded = false;
async function loadForwarders() {
  if (fwdLoaded) return;
  fwdLoaded = true;
  const { ROUTE } = await import('/private-route.js?cb=53826a94');
  const box = $('#fwd-box');
  const cmd = $('#fwd-cmd');
  if (cmd) cmd.textContent = `FORWARD_URL=https://your.host node tools/community-runner.mjs forward\nnode tools/private-route-check.mjs --service ${ROUTE.keeper} --gateway ${ROUTE.gateway} --forwarder https://your.host`;
  const read = async (f) => { const t0 = performance.now(); try { const r = await fetch(`${f}/health`, { cache: 'no-store', signal: AbortSignal.timeout(5000) }); return r.ok ? `${Math.round(performance.now() - t0)} ms` : `HTTP ${r.status}`; } catch { return 'no answer'; } };
  const rows = await Promise.all(ROUTE.forwarders.map(async (f) => `<div class="kv"><span>${new URL(f).host}</span><b>${await read(f)}</b></div>`));
  box.innerHTML = rows.join('') + `<div class="kv"><span>Nostr relays, when none answers</span><b>${(ROUTE.nostr || []).length}</b></div>`;
}

const TABS = ['prove', 'relay', 'bitcoin'];
const CARDS = new Map([...document.querySelectorAll('[data-card]')].map((el) => [el.dataset.card, el]));
const cardOf = () => { const n = location.hash.slice(1).split('&')[0]; return CARDS.has(n) ? n : null; };   // (#txbtc&maker=0x… is that card with a setting of its own)
function showTab(name, { write = true } = {}) {
  const t = TABS.includes(name) ? name : 'prove';
  for (const n of TABS) {
    $(`#t-${n}`).hidden = n !== t;
    $(`#tb-${n}`).setAttribute('aria-selected', String(n === t));
    $(`#tb-${n}`).tabIndex = n === t ? 0 : -1;
  }
  if (t !== 'prove') loadOps().then((m) => m.startOps()).catch(() => {});
  if (t === 'bitcoin') import('/prove/txbtc.js').then((m) => m.startTxbtc(() => loadOps().then((o) => o.wallet))).catch(() => {});
  if (t === 'relay') { loadForwarders().catch(() => {}); loadOps().then((m) => m.startPay()).catch(() => {}); }
  if (write) {
    const h = new URLSearchParams(cardOf() ? '' : location.hash.slice(1));
    if (t === 'prove') h.delete('tab'); else h.set('tab', t);
    history.replaceState(null, '', `${location.pathname}${location.search}${[...h].length ? `#${h}` : ''}`);
  }
}
const tabFor = (el) => el.closest('[role="tabpanel"]')?.id.slice(2) || 'prove';
const tabOf = () => (cardOf() ? tabFor(CARDS.get(cardOf())) : new URLSearchParams(location.hash.slice(1)).get('tab') || 'prove');
function showCard(name, behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth') {
  const el = CARDS.get(name);
  showTab(tabFor(el), { write: false });
  el.scrollIntoView({ block: 'start', behavior });
  mark(el);
}
const mark = (el) => { el.classList.remove('lit'); void el.offsetWidth; el.classList.add('lit'); };
const LINK_MARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>';
for (const [name, el] of CARDS) {
  const a = document.createElement('a');
  a.className = 'card-link'; a.href = `#${name}`; a.title = 'Copy a link to this card'; a.setAttribute('aria-label', 'Copy a link to this card');
  a.innerHTML = `${LINK_MARK}<span>Link</span>`;
  a.addEventListener('click', async (e) => {
    e.preventDefault();
    history.replaceState(null, '', `${location.pathname}${location.search}#${name}`);
    mark(el);
    let said = 'In the address bar';
    try { await navigator.clipboard.writeText(`https://tacit.finance/prove/#${name}`); said = 'Copied'; } catch {}
    a.classList.add('done'); a.lastChild.textContent = said; $('#live').textContent = said === 'Copied' ? 'Link copied' : '';
    clearTimeout(a.t); a.t = setTimeout(() => { a.classList.remove('done'); a.lastChild.textContent = 'Link'; }, 1600);
  });
  (el.querySelector('.eyebrow') || el.querySelector('h2'))?.append(a);
}
for (const n of TABS) $(`#tb-${n}`).addEventListener('click', () => showTab(n));
$('.tabs').addEventListener('keydown', (e) => {
  const i = TABS.indexOf(tabOf()), d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!d) return;
  const n = TABS[(i + d + TABS.length) % TABS.length];
  showTab(n); $(`#tb-${n}`).focus();
});
window.addEventListener('hashchange', () => (cardOf() ? showCard(cardOf()) : showTab(tabOf(), { write: false })));
if (cardOf()) {
  showCard(cardOf(), 'auto');
  // The network strip and the rows above get their height as the network answers, sooner or later. Until the reader scrolls, presses something, or eight seconds
  // have passed, the card is kept where the link put it: each frame, if it is not where a scroll to it would leave it, it is scrolled to again.
  const linked = CARDS.get(cardOf()); let held = true;
  const margin = parseFloat(getComputedStyle(linked).scrollMarginTop) || 0;
  const keep = () => {
    if (!held) return;
    const want = Math.max(0, Math.min(linked.getBoundingClientRect().top + scrollY - margin, document.documentElement.scrollHeight - innerHeight));
    if (Math.abs(scrollY - want) > 2) linked.scrollIntoView({ block: 'start', behavior: 'instant' });
    requestAnimationFrame(keep);
  };
  const letGo = () => { held = false; };
  for (const ev of ['wheel', 'touchmove', 'keydown', 'mousedown']) addEventListener(ev, letGo, { once: true, passive: true });
  requestAnimationFrame(keep); setTimeout(letGo, 8000);
} else showTab(tabOf(), { write: false });

// The stage's button goes to where proving starts: the node's card and its address field; on a phone, the card that sends the page to a computer.
$('#net-join').addEventListener('click', () => {
  if ($('#desk').hidden) {
    showTab('prove');
    $('#phone').scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    mark($('#phone'));
    return;
  }
  showCard('node');
  if (!addr()) $('#addr').focus({ preventScroll: true });
});

$('#chain').addEventListener('click', (e) => {
  const li = e.target.closest('.blk');
  if (!li || li.classList.contains('next')) return;
  const h = Number(li.dataset.h);
  picked = picked === h ? null : h;
  $('#chain').querySelectorAll('.blk').forEach((x) => x.setAttribute('aria-current', String(Number(x.dataset.h) === picked)));
  paintDetail();
});

try { const saved = localStorage.getItem(SAVED_ADDR); if (clean(saved)) $('#addr').value = saved; } catch {}
paintMe();
// One read that throws is let go: the next goes on at its time. `ms` may be a function, asked before each wait. In a hidden tab a read after
// the first waits, unless `always` says it is needed there too, and every read that waited runs as soon as the tab is shown again.
const waiting = new Set();
const loop = (fn, ms, idle, always) => {
  let timer = 0, ran = false;
  const run = async () => {
    clearTimeout(timer); waiting.delete(run);
    if (ran && document.hidden && !always?.()) waiting.add(run);
    else { ran = true; try { await fn(); } catch {} }
    timer = setTimeout(run, document.hidden ? idle : typeof ms === 'function' ? ms() : ms);
  };
  run();
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) for (const run of [...waiting]) run(); });
// The chain every six seconds, the pool and the feed every ten, the points service every half minute.
loop(readChain, 6000, 30000);
loop(readFeed, 10000, 60000);
loop(async () => { const p = await get(`${API}/prover/pool`); if (p) pool = cleanPool(p); poolTried = true; paintNet(); paintCrowd(); }, 10000, 60000);
loop(readRemote, 30000, 120000);
loop(readBoardPay, 60000, 300000);
loop(readSalts, 30000, 120000, () => tab.state().on);              // a miner in this tab takes the pool's share threshold from it
// The help desk is asked for its figures only once the code-review card is in view or about to be: a visit that never reaches the card says nothing to it.
{
  let started = false;
  const start = () => { if (started) return; started = true; loop(readReview, 60000, 300000); };
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); start(); } }, { rootMargin: '200px' });
    io.observe($('#review'));
  } else start();
}
if (PHASE1_API && PHASE1_KEY) loop(readPhase1, 60000, 300000);   // the setup card's head: a minute, five when the page is in the background
// The day's checkpoint (worker/src/pool-snapshot-job.js): the tacit block, Bitcoin's height as the pool sees it, and the manifest on IPFS
// that holds them, named on Ethereum by snapshot.tacit.wei. Anyone can rebuild every part of it from Ethereum.
const HEX32 = /^0x[0-9a-f]{64}$/i, CID = /^b[a-z2-7]{58}$/;
async function readCheckpoint() {
  const s = await get(`${API}/pool/snapshot`), c = s?.checkpoint, el = $('#checkpoint');
  // Bitcoin's height as far as the pool's verifier has taken it in (the reflection), else as far as the light relay has seen it.
  const height = count(c?.tacit?.height), btc = count(c?.bitcoin?.reflection?.height) ?? count(c?.bitcoin?.relayTip);
  const slot = count(c?.ethereum?.finalizedSlot);
  if (!CID.test(String(s?.cid)) || height == null || !HEX32.test(String(c?.tacit?.hash))) { el.hidden = true; return; }
  el.innerHTML = `Block #${height.toLocaleString('en-US')} <code>${esc(c.tacit.hash.slice(0, 10))}…</code>${btc != null ? ` · Bitcoin ${btc.toLocaleString('en-US')}` : ''}${slot != null ? ` · Ethereum slot ${slot.toLocaleString('en-US')}` : ''} · <a href="https://ipfs.filebase.io/ipfs/${esc(s.cid)}" target="_blank" rel="noopener noreferrer">snapshot.tacit.wei</a>`;
  el.hidden = false;
}
loop(readCheckpoint, 300000, 900000);
$('#send-page').addEventListener('click', async (e) => {
  const url = 'https://tacit.finance/prove/', b = e.currentTarget;
  try { if (navigator.share) { await navigator.share({ title: 'tacit prove', url }); return; } } catch (x) { if (x?.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); b.textContent = 'Link copied'; setTimeout(() => { b.textContent = 'Send this page to my computer'; }, 1800); } catch {}
});
if (isPhone(navigator.userAgent)) {
  $('#phone').hidden = false;
  $('#desk').hidden = true;
  $('#review').hidden = true;   // a phone runs no prover
} else {
  $('#addr').addEventListener('input', addressChanged);
  $('#go').addEventListener('click', toggle);
  $('#copy').addEventListener('click', copy);
  for (const b of $('#setup').querySelectorAll('[data-os]')) b.addEventListener('click', () => { os = b.dataset.os; say(''); paint(); });
  $('#wsl-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText('wsl --install'); $('#wsl-copy').textContent = 'Copied'; setTimeout(() => { $('#wsl-copy').textContent = 'Copy'; }, 1500); } catch {}
  });
  paint();
  // The computer is read every two seconds: it is on this machine. With nothing answering after a few tries it is read every ten, and every
  // two again once the line is copied or the address changes (a prover may be about to start).
  // Where the browser already lets this site reach programs on the computer (the permission is granted) looking asks the person nothing and says nothing in the console,
  // so a returning prover is found at once and not after a first click.
  const granted = new Set();
  for (const name of ['loopback-network', 'local-network-access']) {
    navigator.permissions?.query({ name }).then((st) => { const set = () => { if (st.state === 'granted') granted.add(name); else granted.delete(name); }; set(); st.addEventListener?.('change', set); }).catch(() => {});
  }
  loop(async () => {
    // Do not make a public page probe localhost until the holder has interacted, or the browser has already said yes.
    // Chrome's private-network policy otherwise emits a console error on every load.
    if (navigator.userActivation?.hasBeenActive || granted.size) await readLocal();
    misses = health ? 0 : misses + 1; paint();
  }, () => (misses > 5 ? 10000 : 2000), 10000, () => true);
}
