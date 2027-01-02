// STARFISH leaders page: draws the reads (chain.js) with the sums of stats.js. Read-only: no wallet, no key, nothing sent but reads.
// Everything a chain or a reader typed reaches the page as text (textContent), and a link is built only from a checked address, a transaction hash or an https URL.
import {
  CFG, getReader, readState, readLogs, cached, landingGas, readAddress, ownNode, setOwnNode, localNode,
} from '/starfish/leaders/chain.js?cb=02af9aef';
import {
  landingRecord, landingRate, recentLandings, dailyByLeader, slotClock, nextEpochChange, odds, seatsForAmount, fmtUnits, joinCalls, ageWords, countdown, latestEndpoints, safeUrl,
  isAddress, short, EPOCH_SLOTS, BLOCK_S, EXIT_DELAY_S,
} from '/starfish/leaders/stats.js?cb=ef8e27ad';

// preload-later:begin
for (const u of ["/private-route.js?cb=53826a94","/evm-pool-relays.js?cb=8f2af592","/json-rpc.js?cb=56a2ec58","/eth-nodes.js?cb=42749e42","/wallet-prompts.js?cb=8e3022e0","/deposit-pause.js?cb=b97aff72","/rpc-pace.js?cb=6394c88d","/sealed-request.js?cb=0d895f8f","/vendor/tacit-deps.min.js?cb=97254d69","/route-nostr.js?cb=1f088c3e","/bulletproofs.js?cb=6164a4bb","/bulletproofs-plus.js?cb=ad6af29c","/nostr-board.js?cb=da974721"]) document.head.append(Object.assign(document.createElement('link'), { rel: 'modulepreload', href: u }));
// preload-later:end

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const set = (id, text) => { const e = $(id); if (e) e.textContent = text; };
const fmt = (n) => Number(n).toLocaleString('en-US');
const nowS = () => Math.floor(Date.now() / 1000);
const scan = CFG.explorer;
const addrLink = (a, text) => { const x = el('a', 'addr', text || short(a)); x.href = `${scan}/address/${a}`; x.title = a; x.target = '_blank'; x.rel = 'noopener noreferrer'; return x; };
const txLink = (h) => { const x = el('a', null, 'tx'); if (/^0x[0-9a-f]{64}$/i.test(h || '')) { x.href = `${scan}/tx/${h}`; x.target = '_blank'; x.rel = 'noopener noreferrer'; x.title = h; } return x; };

const S = { st: null, logs: cached(), logsReady: false, gas: new Map(), updated: 0, ok: false, err: '', r: null };
const COLORS = ['var(--orange)', '#6b8bb5', 'var(--clay)', '#9b7bb0', '#7aa07a'];
const lc = (a) => String(a || '').toLowerCase();
const isHouse = (a) => S.st && lc(a) === lc(S.st.house);
// a colour per address: the house is green, the others take the next colour as they come
const colourIdx = new Map();
const colourOf = (a) => { if (isHouse(a)) return 'var(--kem)'; const k = lc(a); if (!colourIdx.has(k)) colourIdx.set(k, colourIdx.size); return COLORS[colourIdx.get(k) % COLORS.length]; };
const nameTag = (a) => (isHouse(a) ? el('span', 'tag house', 'house') : null);
const who = (a) => { const s = el('span'); s.append(addrLink(a)); const t = nameTag(a); if (t) s.append(t); return s; };

// ---- state
function nextDrawOf(st) {
  const ch = nextEpochChange(S.logs.seatEvents, st.epoch);
  let d = st.draw + ch.net;
  if (st.houseGoneFrom === st.epoch + 1) d -= st.houseSeats;
  return { draw: Math.max(0, d), net: ch.net, count: st.seats + ch.net };
}
function leaderRows(st) {
  const counts = new Map();
  for (const h of st.holders) if (h) counts.set(h, (counts.get(h) || 0) + 1);
  const standing = st.draw - st.seats;                                  // the house's standing seats still in the draw
  const rows = [];
  const hs = standing + (counts.get(lc(st.house)) || 0);
  if (standing > 0 || counts.has(lc(st.house))) rows.push({ a: lc(st.house), seats: hs, standing });
  for (const [a, n] of counts) if (a !== lc(st.house)) rows.push({ a, seats: n, standing: 0 });
  return rows.sort((x, y) => y.seats - x.seats || (x.a < y.a ? -1 : 1));
}

function renderLive() {
  const st = S.st; if (!st) return;
  const clk = slotClock(st.head, st.slotBlocks);
  const t = nowS();
  const slotEnd = st.headTime + clk.slotLeft * BLOCK_S, epochEnd = st.headTime + clk.epochLeft * BLOCK_S;
  const show = (end) => (end - t > 0 ? countdown(end - t) : '0:00');
  set('f-slot', show(slotEnd)); set('c-slot', show(slotEnd)); set('c-epoch', show(epochEnd));
  set('f-slot-s', `slot ${fmt(clk.slot)}, ${clk.slotLeft} block${clk.slotLeft === 1 ? '' : 's'} to go`);
  const pct = (left, len) => Math.max(0, Math.min(100, 100 * (1 - left / len))) + '%';
  const ms = $('m-slot'), me = $('m-epoch');
  if (ms) ms.style.width = pct(clk.slotLeft, st.slotBlocks); if (me) me.style.width = pct(clk.epochLeft, st.slotBlocks * EPOCH_SLOTS);
  // the block and its age count on beside the live region's own words, so a screen reader hears a change of state and not each second
  if (S.updated && S.ok && !S.logsErr) { const age = t - S.updated; set('status-age', ` Block ${fmt(st.head)}, updated ${age < 5 ? 'just now' : ageWords(age) + ' ago'}.`); }
  document.querySelectorAll('[data-since]').forEach((e) => { e.textContent = ageWords(t - Number(e.dataset.since)) + ' ago'; });
}

function renderState() {
  const st = S.st; if (!st) return;
  const clk = slotClock(st.head, st.slotBlocks);
  const rows = leaderRows(st);
  // the four headline facts
  const f = $('f-leader'); f.textContent = ''; f.append(addrLink(st.leader)); set('f-leader-s', isHouse(st.leader) ? 'the house' : 'a seat holder');
  set('f-seats', fmt(st.draw)); set('f-seats-s', `${st.houseSeats} house standing, ${fmt(st.seats)} TAC seat${st.seats === 1 ? '' : 's'}`);
  set('c-epochno', fmt(st.epoch));
  set('c-seed', st.seedKept ? 'kept' : 'not kept');
  const sn = $('seed-note'); if (sn) { sn.classList.toggle('warn', !st.seedKept); sn.querySelector('span')?.remove(); sn.append(el('span', null, st.seedKept ? ' This epoch\'s seed is kept, so each slot is led by the seat the draw picks.' : ' No seed is kept for this epoch yet: the house leads until one is. Anyone can call it now.')); }
  // constants in the text
  document.querySelectorAll('[data-v]').forEach((e) => {
    const k = e.dataset.v;
    e.textContent = k === 'slot' ? st.slotBlocks : k === 'slotmin' ? String(Math.round(st.slotBlocks * BLOCK_S / 60)) : k === 'houseseats' ? st.houseSeats : k === 'houseseats1' ? st.houseSeats + 1 : e.textContent;
  });
  $('seats-link').href = `${scan}/address/${CFG.seats}`;
  // slots strip
  const strip = $('slots'); strip.textContent = '';
  const present = new Set();
  st.slots.forEach((s, j) => {
    const c = el('div', 'slot' + (j < clk.slotInEpoch ? ' past' : '') + (j === clk.slotInEpoch ? ' cur' : ''));
    const a = s.leader;
    const idx = a == null ? -1 : isHouse(a) ? -2 : [...new Set(st.slots.map((x) => x.leader).filter((x) => x && !isHouse(x)))].indexOf(a);
    if (a) present.add(a);
    c.classList.add(idx === -2 ? 'house' : idx >= 0 ? 'o' + (idx % 4) : 'none');
    c.append(el('span', null, String(j + 1)), el('b'));
    c.title = `slot ${fmt(s.slot)}: ${a ? (isHouse(a) ? 'house ' : '') + a : 'unknown'}${j === clk.slotInEpoch ? ' (now)' : j < clk.slotInEpoch ? ' (past)' : ''}`;
    strip.append(c);
  });
  const lg = $('slots-legend'); lg.textContent = '';
  const others = [...new Set(st.slots.map((x) => x.leader).filter((x) => x && !isHouse(x)))];
  const lgAdd = (txt, col) => { const s = el('span', null, txt); s.style.setProperty('--c', col); lg.append(s); };
  if (st.slots.some((x) => isHouse(x.leader))) lgAdd('House', 'var(--kem)');
  others.forEach((a, i) => lgAdd(short(a), ['var(--orange)', '#6b8bb5', 'var(--clay)', '#9b7bb0'][i % 4]));
  // leaders table
  S.logsReady = S.logsReady || S.logs.landings.length > 0;
  const eps = latestEndpoints(S.logs.endpoints);
  const body = $('leaders-body'); body.textContent = '';
  for (const r of rows) {
    const tr = el('tr');
    const th = el('th'); th.scope = 'row'; th.append(who(r.a)); tr.append(th);
    const seatsTd = el('td', 'n', r.standing ? `${r.seats} (${r.standing} standing)` : String(r.seats)); seatsTd.dataset.k = 'seats';
    const share = el('td', 'n', st.draw ? (100 * r.seats / st.draw).toFixed(1) + '%' : '0%'); share.dataset.k = 'share';
    const ep = el('td'); ep.dataset.k = 'endpoint';
    const u = eps.get(r.a); const ok = u && safeUrl(u);
    if (ok) { const a = el('a', null, u.replace(/^https?:\/\//, '')); a.href = ok; a.target = '_blank'; a.rel = 'noopener noreferrer'; ep.append(a); } else ep.textContent = u ? 'not a link' : S.logsReady ? 'not announced' : 'reading…';
    tr.append(seatsTd, share, ep); body.append(tr);
  }
  const note = [];
  if (!rows.length) { const tr = el('tr'), td = el('td', 'empty', 'No seats read yet.'); td.colSpan = 4; tr.append(td); body.append(tr); }
  if (!st.holdersComplete) note.push('Holders are listed for the first 400 seats only.');
  const nx = nextDrawOf(st);
  if (nx.net !== 0) note.push(`Seats taken or left this epoch make the draw ${nx.draw} from the next epoch.`);
  note.push('Share is a holder\'s seats over all seats in the draw, the house\'s standing seats included. Times count from the latest block at 12 s a block: close, not exact.');
  set('leaders-note', note.join(' '));
  // join helpers
  set('j-seat', `${fmt(fmtUnits(st.SEAT, st.decimals).replace(/,/g, ''))} ${st.symbol}`);
  $('w-seats').href = `${scan}/address/${CFG.seats}#writeContract`; $('w-token').href = `${scan}/address/${st.stakeToken}#writeContract`;
  $('w-token').textContent = `${st.symbol} token: Write Contract`;
  renderJoin(); renderOdds(); renderRecord(); renderLive();
}

// ---- the landing record
const emptyRow = (body, cols, text) => { body.textContent = ''; const tr = el('tr'), td = el('td', 'empty', text); td.colSpan = cols; tr.append(td); body.append(tr); };
function renderRecord() {
  const t = nowS();
  const lands = S.logs.landings;
  const rec = landingRecord(lands, t);
  S.logsReady = S.logsReady || lands.length > 0;
  if (!S.logsReady) return;
  set('r-d1', fmt(rec.d1)); set('r-d7', fmt(rec.d7)); set('r-all', fmt(rec.total));
  set('f-landed', fmt(rec.d1));
  const rate = landingRate(lands, t), g = rec.gap7 || rec.gapAll;
  set('r-rate', rate == null ? '–' : rate.toFixed(rate < 10 ? 1 : 0));
  set('r-gap', g && g.med != null ? ageWords(g.med) : '–');
  set('r-gap-s', g ? `average ${ageWords(g.avg)}, longest ${ageWords(g.max)}${rec.gap7 ? ', 7 d' : ''}` : 'not enough blocks yet');
  set('f-landed-s', `${fmt(rec.d7)} in 7 d${g && g.med != null ? `, median gap ${ageWords(g.med)}` : ''}`);
  const body = $('record-body'); body.textContent = '';
  for (const r of rec.rows) {
    const tr = el('tr'); const th = el('th'); th.scope = 'row'; th.append(who(r.by)); tr.append(th);
    const cells = [['24 h', fmt(r.d1)], ['7 d', fmt(r.d7)], ['all time', fmt(r.all)]];
    for (const [k, v] of cells) { const td = el('td', 'n', v); td.dataset.k = k; tr.append(td); }
    const sh = el('td', 'n'); sh.dataset.k = 'share'; sh.append(el('span', null, (100 * r.share).toFixed(1) + '%'));
    const mb = el('span', 'mb'), fill = el('i'); fill.style.width = (100 * r.share).toFixed(1) + '%'; fill.style.background = colourOf(r.by); mb.append(fill); sh.append(mb); tr.append(sh);
    const lt = el('td', 'n'); lt.dataset.k = 'last landing';
    if (r.last != null) { const sp = el('span', null, ageWords(t - r.last) + ' ago'); sp.dataset.since = r.last; lt.append(sp); } else lt.textContent = '–';
    tr.append(lt); body.append(tr);
  }
  if (!rec.rows.length) emptyRow(body, 6, 'No landings read yet.');
  drawChart(lands, t);
  // the latest blocks, each with the time since the one before
  const bb = $('blocks-body'); bb.textContent = '';
  for (const l of recentLandings(lands, 8)) {
    const tr = el('tr'); const th = el('th', 'num', '#' + fmt(l.height)); th.scope = 'row'; tr.append(th);
    const by = el('td'); by.dataset.k = 'landed by'; by.append(who(l.by));
    const when = el('td', 'n'); when.dataset.k = 'when'; if (l.time != null) { const sp = el('span', null, ageWords(t - l.time) + ' ago'); sp.dataset.since = l.time; when.append(sp); } else when.textContent = '–';
    const gap = el('td', 'n', l.since != null ? ageWords(l.since) : '–'); gap.dataset.k = 'after previous';
    const tx = el('td'); tx.dataset.k = 'transaction'; tx.append(txLink(l.tx));
    tr.append(by, when, gap, tx); bb.append(tr);
  }
  if (!lands.length) emptyRow(bb, 5, 'No blocks read yet.');
  const gases = recentLandings(lands, 10).map((l) => S.gas.get(l.tx)).filter((x) => x != null).sort((a, b) => a - b);
  set('g-live', gases.length ? `${fmt(gases[Math.floor(gases.length / 2)])} (median of ${gases.length}, ${fmt(gases[0])} to ${fmt(gases[gases.length - 1])})` : '–');
  const miss = lands.filter((l) => l.time == null).length;
  set('record-note', `${fmt(rec.total)} landings read since block ${fmt(CFG.coreFrom)}${miss ? `; ${miss} without a time are counted in all time only` : ''}.`);
}

function drawChart(lands, t) {
  const d = dailyByLeader(lands, t, 7);
  const W = 640, H = 230, L = 34, B = 26, T = 18, bw = (W - L - 8) / 7;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('aria-hidden', 'true');
  const mk = (n, a, txt) => { const x = document.createElementNS(NS, n); for (const k in a) x.setAttribute(k, a[k]); if (txt != null) x.textContent = txt; return x; };
  const max = Math.max(4, Math.ceil(d.max / 4) * 4), ph = H - B - T;
  for (let i = 0; i <= 4; i++) { const y = T + ph - (ph * i) / 4; svg.append(mk('line', { x1: L, x2: W - 4, y1: y, y2: y, class: i ? 'grid' : 'axis' }), mk('text', { x: L - 6, y: y + 3, 'text-anchor': 'end' }, String(Math.round((max * i) / 4)))); }
  const order = [...new Set(lands.map((l) => l.by))];
  const leaders = order.sort((a, b) => (isHouse(b) ? 1 : 0) - (isHouse(a) ? 1 : 0));
  const used = new Set();
  d.days.forEach((day, i) => {
    const x = L + 4 + i * bw + bw * 0.14, w = bw * 0.72;
    let y = T + ph;
    for (const a of leaders) {
      const n = day.counts.get(a) || 0; if (!n) continue;
      const h = (ph * n) / max; y -= h; used.add(a);
      const r = mk('rect', { x, y, width: w, height: Math.max(1, h - 1), rx: 2 }); r.style.fill = colourOf(a);
      const ti = mk('title', {}, `${lc(a)}: ${n}`); r.append(ti); svg.append(r);
    }
    if (day.total) svg.append(mk('text', { x: x + w / 2, y: y - 4, 'text-anchor': 'middle' }, String(day.total)));
    const dt = new Date(day.start * 1000);
    svg.append(mk('text', { x: x + w / 2, y: H - 8, 'text-anchor': 'middle' }, dt.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) + (i === 6 ? ' (today)' : '')));
  });
  const c = $('chart'); c.textContent = ''; c.append(svg);
  const lg = $('chart-legend'); lg.textContent = '';
  for (const a of used) { const s = el('span', null, (isHouse(a) ? 'House ' : '') + short(a)); s.style.setProperty('--c', colourOf(a)); lg.append(s); }
  if (!lands.length) lg.append(el('span', null, 'No landings read yet'));
  else lg.append(el('span', null, 'UTC days'));
}

// ---- odds
let oddsBy = 'seats';
function renderOdds() {
  const st = S.st; const seatsIn = $('o-seats'), tacIn = $('o-tac');
  if (!st) return;
  const dec = st.decimals;
  $('o-tac-l').textContent = st.symbol;
  tacIn.placeholder = fmtUnits(st.SEAT, dec);
  let k = null;
  if (oddsBy === 'tac') { const x = seatsForAmount(tacIn.value, st.SEAT, dec); if (x) { k = x.seats; seatsIn.value = k || ''; } }
  else { k = Number(seatsIn.value); if (Number.isInteger(k) && k > 0) tacIn.value = fmtUnits(BigInt(k) * st.SEAT, dec); else k = null; }
  const nx = nextDrawOf(st);
  const o = k ? odds({ k, draw: nx.draw, slotBlocks: st.slotBlocks }) : null;
  if (!o) { for (const id of ['o-share', 'o-slots', 'o-exp']) set(id, '–'); set('o-share-s', 'Enter at least one seat.'); set('o-slots-s', ''); set('o-exp-s', ''); return; }
  set('o-share', (o.share * 100).toFixed(o.share < 0.1 ? 1 : 0).replace(/\.0$/, '') + '%');
  set('o-share-s', `${k} of ${fmt(nx.draw + k)} seats: about 1 slot in ${(o.oneIn).toFixed(o.oneIn < 10 ? 1 : 0).replace(/\.0$/, '')}.`);
  set('o-slots', fmt(Math.round(o.slotsPerDay)));
  set('o-slots-s', `A slot is ${st.slotBlocks} blocks, ${Math.round(st.slotBlocks * BLOCK_S / 60)} minutes.`);
  set('o-exp', o.expectedSlotsPerDay.toFixed(o.expectedSlotsPerDay < 10 ? 1 : 0));
  set('o-exp-s', 'On average, if no one else joins or leaves. Real days vary.');
  set('o-note', `Seats count from the next epoch (${st.slotBlocks * EPOCH_SLOTS} blocks, about ${Math.round(st.slotBlocks * EPOCH_SLOTS * BLOCK_S / 60)} minutes). The draw has ${fmt(nx.draw)} seats next epoch (${fmt(st.draw)} now, the house's ${st.houseSeats} standing seats included). This share holds in an epoch whose seed is kept: if nobody calls turn() in its first 4 blocks, the house leads every slot (join step 05). A turn is the right to land first; you still build and land the block. Share of slots only, no earnings implied.`);
}

// ---- the join steps
const STEPS = ['tac', 'approve', 'join', 'announce', 'turn', 'run', 'leave'];
const stepKey = 'tacit.leaders.steps.v1';
const stepsDone = () => { try { return JSON.parse(localStorage.getItem(stepKey) || '{}'); } catch { return {}; } };
function renderProgress() {
  const d = stepsDone();
  let n = 0;
  for (const s of STEPS) { const c = $('s-' + s); if (!c) continue; c.checked = !!d[s]; c.closest('.step').classList.toggle('done', !!d[s]); if (d[s]) n++; }
  set('j-prog', `${n} of ${STEPS.length} done`); $('j-bar').style.width = (100 * n / STEPS.length) + '%';
}
function copyBlock(host, title, text) {
  const wrap = el('div', 'cp'); const h = el('div', 'h'); const b = el('button', null, 'Copy'); b.type = 'button';
  h.append(el('span', null, title), b); const pre = el('pre', null, text); wrap.append(h, pre); host.append(wrap);
  b.addEventListener('click', async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch { const ta = el('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0'; document.body.append(ta); ta.select(); try { ok = document.execCommand('copy'); } catch { /* no clipboard */ } ta.remove(); }
    b.textContent = ok ? 'Copied' : 'Select the text'; setTimeout(() => { b.textContent = 'Copy'; }, 1600);
  });
}
function renderJoin() {
  const st = S.st; if (!st) return;
  const n = Math.min(50, Math.max(1, Math.floor(Number($('j-n').value) || 1)));
  const url = $('j-url').value.trim();
  const amount = BigInt(n) * st.SEAT;
  const c = joinCalls({ seats: CFG.seats, token: st.stakeToken, seat: amount, url: url && url.length <= 200 ? url : '' });
  set('j-appr-amt', `${n} × ${fmtUnits(st.SEAT, st.decimals)} = ${fmtUnits(amount, st.decimals)} ${st.symbol} (${amount} base units)`);
  // (drawn again only when what it says changed: the press on Copy and a selection made by hand stay)
  const fill = (id, blocks) => { const h = $(id), key = JSON.stringify(blocks); if (h.dataset.key === key) return; h.dataset.key = key; h.textContent = ''; for (const [t, x] of blocks) copyBlock(h, t, x); };
  fill('cp-approve', [[`Calldata, to ${short(st.stakeToken)}`, c.approve], ['cast', c.cast.approve]]);
  fill('cp-join', [[`Calldata, to ${short(CFG.seats)}`, c.join], [n > 1 ? `cast, ${n} times` : 'cast', n > 1 ? `for i in $(seq 1 ${n}); do ${c.cast.join}; done` : c.cast.join]]);
  fill('cp-announce', c.announce ? [[`Calldata, to ${short(CFG.seats)}`, c.announce], ['cast', c.cast.announce]] : [['cast', 'Enter your endpoint above to build this call.']]);
  fill('cp-turn', [[`Calldata, to ${short(CFG.seats)}`, c.turn], ['cast', c.cast.turn]]);
  fill('cp-leave', [['cast, leave seat i', c.cast.leave('$SEAT_NUMBER')], ['cast, claim after 7 days', c.cast.claim]]);
}

// ---- check an address
async function check(addr) {
  const err = $('check-err'), res = $('check-res'); err.classList.add('hide'); res.classList.add('hide');
  if (!isAddress(addr)) { err.textContent = 'That is not an address (0x and 40 hex digits).'; err.classList.remove('hide'); return; }
  if (!S.st) { err.textContent = 'The chain has not answered yet. Try again in a moment.'; err.classList.remove('hide'); return; }
  const a = lc(addr.trim()), st = S.st;
  res.textContent = ''; res.append(el('p', 'aside', 'Reading…')); res.classList.remove('hide');
  try {
    const r = await getReader();
    const info = await readAddress(r, a, st, nextDrawOf(st).count);
    const t = nowS(), rec = landingRecord(S.logs.landings, t), mine = rec.rows.find((x) => x.by === a);
    const eps = latestEndpoints(S.logs.endpoints), u = eps.get(a);
    const tbl = el('div', 'tablewrap'); const table = el('table', 'stack tbl'); const tb = el('tbody'); table.append(tb); tbl.append(table);
    const row = (k, v) => { const tr = el('tr'); const th = el('th', null, k); th.scope = 'row'; const td = el('td'); td.dataset.k = k; if (v instanceof Node) td.append(v); else td.textContent = v; tr.append(th, td); tb.append(tr); };
    const house = a === lc(st.house);
    const role = el('span'); role.append(addrLink(a, a)); if (house) role.append(el('span', 'tag house', 'house'));
    row('Address', role);
    row('Seats in the draw now', house ? `${st.houseSeats} standing${info.seatsNow ? ` + ${info.seatsNow} TAC` : ''}` : String(info.seatsNow));
    row('Seats from the next epoch', info.seatsNext == null ? 'not read' : `${info.seatsNext}${info.tacSeats ? ` (${info.tacSeats} staked in ${info.tacSeats === info.seatsNext ? 'TAC' : 'the earlier TAC'})` : ''}`);
    row('Seat numbers for leave(i)', info.seatNumbers.length ? info.seatNumbers.join(', ') : 'none');
    const lv = (x) => (x && x.amount > 0n ? `${fmtUnits(x.amount, st.decimals)} ${st.symbol}, ${x.until <= t ? 'claimable now' : 'claimable in ' + ageWords(x.until - t)}` : null);
    row('Leaving', [lv(info.leaving), lv(info.leavingSwitched)].filter(Boolean).join('; ') || 'nothing');
    row(`${st.symbol} balance`, info.balance == null ? 'not read' : `${fmtUnits(info.balance, st.decimals)} (${info.balance / st.SEAT} seat${info.balance / st.SEAT === 1n ? '' : 's'} worth)`);
    row('Approved to the seats contract', info.allowance == null ? 'not read' : fmtUnits(info.allowance, st.decimals));
    const ep = el('span'); const ok = u && safeUrl(u);
    if (ok) { const l = el('a', null, u); l.href = ok; l.target = '_blank'; l.rel = 'noopener noreferrer'; ep.append(l); } else ep.textContent = u ? 'announced text is not a link' : 'not announced';
    row('Announced endpoint', ep);
    row('Blocks landed', mine ? `${fmt(mine.d1)} in 24 h, ${fmt(mine.d7)} in 7 d, ${fmt(mine.all)} in all` : 'none read');
    row('Last landing', mine && mine.last != null ? `${ageWords(t - mine.last)} ago (block #${fmt(mine.lastHeight)})` : '–');
    res.textContent = ''; res.append(tbl);
    if (!st.holdersComplete) res.append(el('p', 'fine', 'Seats now are counted from the first 400 seats only.'));
  } catch (e) { res.classList.add('hide'); err.textContent = 'The chain did not answer that read. Try again in a minute.'; err.classList.remove('hide'); }
}

// ---- own node
function renderNode() {
  const own = ownNode();
  set('node-now', own && localNode(own) ? `Reading from your node: ${own}` : 'Reading through Tacit\'s node and the public nodes the Starfish tracker uses, over the private route.');
  $('node-in').value = own || '';
  const sn = $('status-node'); sn.textContent = own && localNode(own) ? 'Your node' : 'Reads from';
}

// ---- the loop
const setStatus = (ok, text) => { const s = $('status'); s.classList.toggle('ok', ok); s.classList.toggle('bad', !ok); if ($('status-text').textContent !== text) set('status-text', text); if (!ok) set('status-age', ''); };
const LOGS_OLD = 'Landings could not be read just now. Showing saved data.';
let stateBusy = false;
async function pollState() {
  if (stateBusy) return; stateBusy = true;
  try {
    const r = await getReader();
    S.st = await readState(r); S.updated = nowS(); S.ok = true; S.err = '';
    if (S.logsErr) setStatus(false, LOGS_OLD); else setStatus(true, 'Live.');
    renderState();
  } catch (e) {
    S.ok = false;
    if (!S.st) unread();
    setStatus(false, S.st ? 'The node is not answering. Showing the last reading.' : 'The node is not answering. Showing saved data if any.');
  } finally { stateBusy = false; }
}
// nothing could be read and nothing is saved: say so in the empty boxes instead of leaving them loading
function unread() {
  for (const id of ['f-leader', 'f-slot', 'f-seats', 'c-slot', 'c-epoch', 'c-epochno', 'c-seed']) { const e = $(id); if (e?.querySelector('.skel')) e.textContent = '–'; }
  const lb = $('leaders-body'); if (lb?.querySelector('.skel')) emptyRow(lb, 4, 'The chain did not answer. Retrying every 15 s.');
}
function unreadLogs() {
  for (const id of ['f-landed', 'r-d1', 'r-d7', 'r-all', 'r-rate', 'r-gap', 'g-live']) { const e = $(id); if (e?.querySelector('.skel')) e.textContent = '–'; }
  const rb = $('record-body'); if (rb?.querySelector('.skel')) emptyRow(rb, 6, 'Landings could not be read. Retrying every minute.');
  const bb = $('blocks-body'); if (bb?.querySelector('.skel')) emptyRow(bb, 5, 'Blocks could not be read. Retrying every minute.');
}
let logsBusy = false;
async function pollLogs(headNow) {
  if (logsBusy) return; logsBusy = true;
  try {
    const r = await getReader();
    const head = headNow || S.st?.head || Number(BigInt(await r('eth_blockNumber', [])));
    // the part without the newest blocks is drawn while there is nothing better: after the first whole picture it would take the newest landings away for a moment each minute
    S.logs = await readLogs(r, head, (v) => { if (S.logsWhole) return; S.logs = v; S.logsReady = true; if (S.st) renderState(); else renderRecord(); });
    S.logsReady = true; S.logsWhole = true;
    if (S.logsErr) { S.logsErr = false; if (S.ok) setStatus(true, 'Live.'); }
    if (S.st) renderState(); else renderRecord();
    const last = recentLandings(S.logs.landings, 10).map((l) => l.tx);
    const g = await landingGas(r, last); last.forEach((tx, i) => { if (g[i] != null) S.gas.set(tx, g[i]); });
    renderRecord();
  } catch { if (!S.logsReady) unreadLogs(); S.logsErr = true; setStatus(false, LOGS_OLD); }
  logsBusy = false;
}

function wire() {
  $('o-seats').addEventListener('input', () => { oddsBy = 'seats'; renderOdds(); });
  $('o-tac').addEventListener('input', () => { oddsBy = 'tac'; renderOdds(); });
  $('j-n').addEventListener('input', renderJoin); $('j-url').addEventListener('input', renderJoin);
  $('steps').addEventListener('change', (e) => {
    const id = e.target?.id || ''; if (!id.startsWith('s-')) return;
    const d = stepsDone(); d[id.slice(2)] = e.target.checked; try { localStorage.setItem(stepKey, JSON.stringify(d)); } catch { /* not kept */ }
    renderProgress();
  });
  $('j-reset').addEventListener('click', () => { try { localStorage.removeItem(stepKey); } catch { /* none */ } renderProgress(); });
  $('check-form').addEventListener('submit', (e) => { e.preventDefault(); check($('check-in').value); });
  $('node-form').addEventListener('submit', async (e) => {
    e.preventDefault(); const v = $('node-in').value.trim(), er = $('node-err'); er.classList.add('hide');
    if (!localNode(v)) { er.textContent = 'Only a node on this computer can be used here: http://localhost:8545 or http://127.0.0.1:8545.'; er.classList.remove('hide'); return; }
    setOwnNode(v); await getReader(true); renderNode(); S.logs = cached(); pollState().then(pollLogs);
  });
  $('node-clear').addEventListener('click', async () => { setOwnNode(''); await getReader(true); renderNode(); pollState().then(pollLogs); });
  $('status-node').addEventListener('click', () => { const d = $('node'); if (d) d.open = true; });  // the link itself scrolls to #node
  const openHash = () => { const d = document.getElementById(location.hash.slice(1)); if (d && d.tagName === 'DETAILS') d.open = true; };
  openHash(); addEventListener('hashchange', openHash);
  const q = new URLSearchParams(location.search).get('address'); if (q && isAddress(q)) { $('check-in').value = q; $('check').open = true; }
}

(function boot() {
  wire(); renderNode(); renderProgress();
  if (S.logs.landings.length) { renderRecord(); setStatus(false, 'Showing saved data while the chain is read…'); }
  setInterval(() => { renderLive(); }, 1000);
  // the logs are read beside the state, from the head one cheap call gives, so neither waits on the other
  pollLogs();
  pollState().then(() => { if (new URLSearchParams(location.search).get('address') && isAddress($('check-in').value)) check($('check-in').value); });
  const shown = (f) => () => { if (!document.hidden) f(); };
  setInterval(shown(pollState), 15000);
  setInterval(shown(() => pollLogs()), 60000);
  document.addEventListener('visibilitychange', shown(() => { if (nowS() - (S.updated || 0) > 15) { pollState(); pollLogs(); } }));
})();
