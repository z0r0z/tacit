// STARFISH live tracker: a read-only view of the deployment (blocks, spends, TVL, proof legs, queue, bounty).
// Every value is read from Ethereum (eth_call and eth_getLogs at one pinned block), through the wallet-read route of the private
// route (private-route.js walletRpcFetch), never through the v2 node. A landing's Published log is checked against the sha256 the
// chain committed in its Landed log. `?demo=1` draws labelled mock data and sends nothing.
import { TRACKER } from '/starfish/tracker-config.js?cb=b5fb8233';
import {
  TOPIC, SIG, ASSETS, callData, word, asNumber, decodeLanded, decodePublished, compact, foldBlocks, totals, capsFrom, balanceFrom,
  fmtUnits, fmtCap, ageText, liveness, legsStatus, demoData, capPct, stageOf, pipsOf, statsOf, statTiles, flowRows, pendingText,
  shownState, BADGE_TEXT, PILL_TEXT, pillState, yieldTiles,
} from '/starfish/tracker-core.js?cb=69578fd3';
// preload-later:begin
for (const u of ["/private-route.js?cb=9a20546c","/evm-pool-relays.js","/json-rpc.js?cb=03f17406","/eth-nodes.js","/wallet-prompts.js","/deposit-pause.js","/rpc-pace.js","/sealed-request.js?cb=381c7733","/vendor/tacit-deps.min.js"]) document.head.append(Object.assign(document.createElement('link'), { rel: 'modulepreload', href: u }));
// preload-later:end

const root = document.getElementById('sf-tracker');
const qs = new URLSearchParams(location.search);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const short = (h) => (h ? h.slice(0, 6) + '..' + h.slice(-4) : '');
const hex = (n) => '0x' + n.toString(16);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const sha256hex = async (h) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(h.match(/../g) || [], (b) => parseInt(b, 16))))).map((b) => b.toString(16).padStart(2, '0')).join('');
const txLink = (tx) => { const a = el('a', 'tx', short(tx)); a.href = `${TRACKER.explorer}/tx/${tx}`; a.rel = 'noopener noreferrer'; a.target = '_blank'; return a; };
const addrLink = (ad) => { const a = el('a', 'tx', ad); a.href = `${TRACKER.explorer}/address/${ad}`; a.rel = 'noopener noreferrer'; a.target = '_blank'; return a; };

const NS = 'http://www.w3.org/2000/svg';
function mark(size) {          // the punk starfish, inline
  const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 32 32'); s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'sft-mark');
  const p = document.createElementNS(NS, 'polygon'); p.setAttribute('points', '16.0,1.0 16.5,1.1 17.0,1.4 17.5,1.9 17.9,2.6 18.2,3.4 18.5,4.3 18.7,5.2 18.8,6.2 18.9,7.2 18.9,8.1 18.8,9.0 18.8,9.7 18.7,10.4 18.7,10.9 18.7,11.3 18.8,11.6 18.9,11.8 19.0,11.9 19.2,12.0 19.4,12.0 19.6,12.0 20.0,11.8 20.5,11.7 21.1,11.4 21.8,11.1 22.6,10.8 23.5,10.6 24.4,10.3 25.4,10.1 26.4,10.0 27.3,10.0 28.2,10.0 29.0,10.2 29.6,10.5 30.0,10.9 30.3,11.4 30.3,11.9 30.2,12.5 29.9,13.1 29.4,13.6 28.7,14.2 27.9,14.7 27.1,15.2 26.2,15.6 25.3,16.0 24.4,16.3 23.5,16.5 22.8,16.7 22.2,16.9 21.7,17.0 21.3,17.1 21.1,17.3 20.9,17.4 20.9,17.6 20.8,17.8 20.8,18.0 21.0,18.2 21.2,18.5 21.5,18.9 21.9,19.4 22.4,20.0 22.9,20.7 23.5,21.4 24.0,22.3 24.5,23.1 24.9,24.0 25.2,24.9 25.4,25.8 25.5,26.5 25.4,27.2 25.2,27.7 24.8,28.1 24.3,28.4 23.8,28.4 23.1,28.3 22.4,28.0 21.6,27.5 20.9,27.0 20.2,26.3 19.5,25.6 18.9,24.8 18.3,24.1 17.8,23.3 17.4,22.7 17.1,22.2 16.8,21.7 16.6,21.4 16.4,21.2 16.2,21.1 16.0,21.1 15.8,21.1 15.6,21.2 15.4,21.4 15.2,21.7 14.9,22.2 14.6,22.7 14.2,23.3 13.7,24.1 13.1,24.8 12.5,25.6 11.8,26.3 11.1,27.0 10.4,27.5 9.6,28.0 8.9,28.3 8.2,28.4 7.7,28.4 7.2,28.1 6.8,27.7 6.6,27.2 6.5,26.5 6.6,25.8 6.8,24.9 7.1,24.0 7.5,23.1 8.0,22.3 8.5,21.4 9.1,20.7 9.6,20.0 10.1,19.4 10.5,18.9 10.8,18.5 11.0,18.2 11.2,18.0 11.2,17.8 11.1,17.6 11.1,17.4 10.9,17.3 10.7,17.1 10.3,17.0 9.8,16.9 9.2,16.7 8.5,16.5 7.6,16.3 6.7,16.0 5.8,15.6 4.9,15.2 4.1,14.7 3.3,14.2 2.6,13.6 2.1,13.1 1.8,12.5 1.7,11.9 1.7,11.4 2.0,10.9 2.4,10.5 3.0,10.2 3.8,10.0 4.7,10.0 5.6,10.0 6.6,10.1 7.6,10.3 8.5,10.6 9.4,10.8 10.2,11.1 10.9,11.4 11.5,11.7 12.0,11.8 12.4,12.0 12.6,12.0 12.8,12.0 13.0,11.9 13.1,11.8 13.2,11.6 13.3,11.3 13.3,10.9 13.3,10.4 13.2,9.7 13.2,9.0 13.1,8.1 13.1,7.2 13.2,6.2 13.3,5.2 13.5,4.3 13.8,3.4 14.1,2.6 14.5,1.9 15.0,1.4 15.5,1.1'); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', '1.4'); p.setAttribute('stroke-linejoin', 'round');
  const c = document.createElementNS(NS, 'circle'); c.setAttribute('cx', 16); c.setAttribute('cy', 16); c.setAttribute('r', 2.2); c.setAttribute('fill', '#39ff9c');
  s.append(p, c); return s;
}
const STAGES = ['submitted', 'batched', 'proved on two legs', 'landed on Ethereum'];

function meters(assets, held) {
  const tv = el('div', 'sft-tvl');
  const head = el('div', 'sft-asset-head'); head.setAttribute('aria-hidden', 'true'); head.append(el('span', null, 'asset'), el('span', null, 'balance'), el('span', null, 'cap')); tv.append(head);
  assets.forEach((a) => {
    const row = el('div', 'sft-asset'), pct = held ? capPct(a.inChain, a.cap) : 0;
    const cap = a.cap == null ? TRACKER.caps[a.name] : fmtCap(a.cap);
    const bar = el('span', 'bar'); bar.style.setProperty('--w', pct + '%'); bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', `${a.name} ${pct.toFixed(1)} percent of cap`);
    row.append(el('b', null, a.name), el('span', 'amt', held ? fmtUnits(a.inChain, 4) : '0'), el('span', 'cap', 'cap ' + cap), bar);
    tv.append(row);
  });
  return tv;
}

function stripOf(d, rows, ghost) {
  const strip = el('div', 'sft-strip' + (ghost ? ' ghost' : '')); strip.setAttribute('role', 'list'); strip.setAttribute('aria-label', ghost ? 'blocks will appear here' : 'recent blocks, newest first');
  if (ghost) { for (let i = 0; i < 6; i++) strip.append(el('div', 'sft-block gh')); return strip; }
  rows.forEach((r, i) => {
    const bad = r.missing || r.mismatch;
    const b = el('div', 'sft-block' + (bad ? ' bad' : '') + (i === 0 ? ' latest' : '')); b.setAttribute('role', 'listitem'); b.tabIndex = 0;
    b.append(el('b', null, '#' + r.height));
    if (bad) b.append(el('span', 'dim', r.mismatch ? 'log does not match the landing' : 'lists not read'));
    else {
      b.append(el('span', null, `${r.spends} spend${r.spends === 1 ? '' : 's'}`));
      const pips = el('span', 'pips'); pips.setAttribute('aria-label', 'accepted by ' + d.legs.map((l) => l.name).join(' and '));
      for (const p of pipsOf(d.legs)) { const x = el('i', 'pip' + (p.lit ? ' lit' : '')); x.title = p.name; pips.append(x, el('em', null, p.name === 'Ziren' ? 'hash' : p.name)); }
      b.append(pips);
    }
    b.append(el('span', 'dim', r.time ? ageText(d.now - r.time) + ' ago' : ''));
    b.append(r.demo ? el('span', 'dim', 'tx') : txLink(r.tx));
    strip.append(b);
  });
  return strip;
}

// Block statistics: eight tiles, then what was deposited, exited and is waiting per asset. The tile counts come from the blocks read (statsOf), the
// queue and the waiting deposits from the chain's own state. A `data-since` age is kept current by tick() between reads.
function ageSpan(since, now) { const a = el('span', null, ageText(now - since) + ' ago'); a.dataset.since = since; a.setAttribute('aria-live', 'off'); return a; }
const chainLinks = () => {
  const ln = el('span', 'sft-links');
  const a = el('a', 'tx', short(TRACKER.chain)); a.href = `${TRACKER.explorer}/address/${TRACKER.chain}#code`; a.rel = 'noopener noreferrer'; a.target = '_blank'; a.title = TRACKER.chain;
  const v = el('a', 'tx', 'source'); v.href = `${TRACKER.sourcify}/${TRACKER.chain}`; v.rel = 'noopener noreferrer'; v.target = '_blank';
  ln.append('chain contract ', a, ' / ', v); return ln;
};
function flowTable(s, assets) {
  const t = el('div', 'sft-flow'); t.setAttribute('role', 'table'); t.setAttribute('aria-label', 'deposited, exited and waiting, by asset');
  const head = el('div', 'sft-flow-row sft-flow-head'); head.setAttribute('role', 'row');
  for (const h of ['asset', 'deposited', 'exited', 'waiting']) { const c = el('span', null, h); c.setAttribute('role', 'columnheader'); head.append(c); }
  t.append(head);
  for (const r of flowRows(s.volume, (assets || []).some((a) => a.pending != null) ? assets.map((a) => a.pending) : null)) {
    const row = el('div', 'sft-flow-row'); row.setAttribute('role', 'row');
    const name = el('b', null, r.name); name.setAttribute('role', 'rowheader');
    row.append(name);
    for (const v of [r.dep, r.out, r.wait]) { const c = el('span', 'amt' + (v === '0' || v === '--' ? ' zero' : ''), v); c.setAttribute('role', 'cell'); row.append(c); }
    t.append(row);
  }
  return t;
}
function statsPanel(d, wait) {
  const s = statsOf(wait ? [] : d.rows), none = s.blocks === 0, sec = el('div', 'sft-sec sft-statsec');
  sec.append(el('h3', null, 'block stats'));
  if (none) {
    const pend = wait ? null : pendingText((d.assets || []).map((a) => a.pending));
    const lede = el('p', 'sft-lede', wait ? 'Block statistics appear once the first block lands.' : 'Waiting for the first block.' + (pend ? ` Deposits waiting to land: ${pend}.` : ''));
    sec.append(lede);
    if (!wait) { const ln = el('p', 'sft-statlinks'); ln.append(chainLinks()); sec.append(ln); }
  }
  const grid = el('div', 'sft-stats sft-stats6' + (none ? ' idle' : ''));
  // the blocks and median tiles are in the headline row above, and the proof-legs tile is said by the pillars: the grid is the other six, in two even rows
  for (const t of statTiles(s, wait ? {} : { height: d.height, queued: d.queued, queueDone: d.queueDone, lastLanded: d.lastLanded }).filter((x) => !['blocks', 'gap', 'legs'].includes(x.key))) {
    const c = el('div', 'sft-stat' + (t.dim ? ' dim' : '')); c.dataset.stat = t.key;
    c.append(el('b', null, t.value), el('i', null, t.label));
    if (t.sub || t.since != null) { const sub = el('small', null, t.sub); if (t.since != null) sub.append(ageSpan(t.since, d.now)); c.append(sub); }
    grid.append(c);
  }
  sec.append(grid);
  if (!none) {
    sec.append(flowTable(s, d.assets));
    const scope = [d.height > s.blocks ? `${s.blocks} of ${d.height} blocks read so far` : '', s.unread ? `${plural(s.unread, 'flagged block', 'flagged blocks')} left out` : ''].filter(Boolean);
    if (scope.length) sec.append(el('p', 'sft-statnote', 'Figures cover ' + scope.join('; ') + '.'));
  }
  return sec;
}

// Deposit yield: one tile per asset, from the pool and share counts the last landed block left (no estimate, no projection).
function yieldPanel(d) {
  const sec = el('div', 'sft-sec sft-yieldsec');
  sec.append(el('h3', null, 'deposit yield'));
  sec.append(el('p', 'sft-yieldnote', 'Every spend\'s fee and every exit fee stays in the pool, so each share is worth more after every block.'));
  const grid = el('div', 'sft-stats');
  for (const t of yieldTiles(d.assets)) {
    const c = el('div', 'sft-stat' + (t.dim ? ' dim' : '')); c.dataset.stat = t.key;
    c.append(el('b', null, t.value), el('i', null, t.label), el('small', null, t.sub));
    grid.append(c);
  }
  sec.append(grid);
  return sec;
}

function timeline(stage) {
  const t = el('ol', 'sft-steps'); t.setAttribute('aria-label', 'block flow');
  STAGES.forEach((s, i) => t.append(el('li', i === stage ? 'now' : i < stage ? 'done' : '', s)));
  return t;
}

function hero(d, wait) {
  const h = el('div', 'sft-hero'), lv = d.live;
  const shown = lv ? shownState(lv.state) : null;       // a slow-but-landing chain is just LIVE; a long gap reads as waiting, in a calm colour
  const label = wait ? (d.reconnect ? 'RECONNECTING' : 'PILOT OPENS SOON') : lv ? BADGE_TEXT[shown] : 'RECONNECTING';
  const head = el('div', 'sft-head');
  head.append(mark(28), el('span', 'sft-title', 'TRACKER'), el('span', 'sft-badge ' + (wait || !lv || shown !== 'ok' ? 'idle' : 'ok'), label));
  if (d.demo) head.append(el('span', 'sft-demo', 'DEMO DATA'));
  h.append(head);
  const big = el('div', 'sft-big');
  const cell = (k, v, live, since) => { const c = el('div', 'sft-cell'); const b = el('b', null, v); if (live) b.setAttribute('aria-live', 'polite'); else if (since != null) { b.dataset.since = since; b.setAttribute('aria-live', 'off'); } c.append(b, el('i', null, k)); return c; };
  if (wait) big.append(cell('latest block', '--'), cell('since last landing', '--'), cell('notes in the pool', '0'), cell('median time between blocks', '--'));
  else big.append(cell('latest block', d.height ? '#' + d.height : '--', true), cell('since last landing', lv && lv.age != null ? ageText(lv.age) + ' ago' : '--', false, lv && lv.age != null ? d.lastLanded : null), cell('notes in the pool', String(d.totals.notes)), (() => { const g = statTiles(statsOf(d.rows), {}).find((x) => x.key === 'gap'); return g ? cell(g.label, g.value) : cell('spends so far', String(d.totals.spends)); })());
  h.append(big);
  return h;
}

function badges(d) {
  const b = el('div', 'sft-chips');
  const chip = (t, cls) => b.append(el('span', 'chip ' + (cls || ''), t));
  if (TRACKER.bounty && TRACKER.bounty.pot) chip('bounty open', 'on');
  chip(d && d.frozen ? 'exodus open' : 'exits open', d && d.frozen ? 'mg' : 'on');
  chip(d && d.frozen ? 'chain frozen' : 'chain live', d && d.frozen ? 'mg' : 'on');
  return b;
}

function feed(d, wait) {
  const f = el('ul', 'sft-feed'); f.setAttribute('aria-label', 'recent activity');
  const head = el('li', 'sft-feed-head'); head.setAttribute('aria-hidden', 'true'); head.append(el('span', null, 'block'), el('span', null, 'activity'), el('span', null, 'time')); f.append(head);
  const rows = wait ? [] : d.rows.slice(-TRACKER.strip).reverse().filter((r) => !r.missing && !r.mismatch);
  if (!rows.length) {     // nothing has landed: a quiet placeholder that holds the column's shape
    f.append(el('li', 'none', 'Nothing has landed yet.'));
    for (let i = 0; i < 7; i++) { const g = el('li', 'gh'); g.setAttribute('aria-hidden', 'true'); f.append(g); }
    return f;
  }
  for (const r of rows) {
    const li = el('li', 'sft-feed-row'); li.append(el('b', null, '#' + r.height), el('span', null, `${r.spends} spend${r.spends === 1 ? '' : 's'}, ${r.deposits} deposit${r.deposits === 1 ? '' : 's'}, ${r.exits} exit${r.exits === 1 ? '' : 's'}${r.forced ? ', ' + r.forced + ' forced in' : ''}`), el('i', null, r.time ? ageText(d.now - r.time) + ' ago' : ''));
    f.append(li);
  }
  return f;
}

// the hero's status word follows the chain: "Soon" until a block lands, then the live state
function status(d, wait) {
  const s = document.getElementById('sf-state'); if (!s) return;
  const st = wait ? 'soon' : pillState(d.live);
  s.dataset.state = st;
  const t = s.querySelector('.txt'); if (t) t.textContent = PILL_TEXT[st];
}

const wrap = (cls, ...kids) => { const w = el('div', cls); w.append(...kids); return w; };

function view(d) {            // d: the whole picture; pure drawing, textContent only
  root.replaceChildren();
  root.setAttribute('aria-busy', 'false');
  const wait = !!d.notLive;
  if (wait) d.assets = d.assets || ASSETS.map((n) => ({ name: n, inChain: 0n, cap: null }));
  status(d, wait);
  root.append(hero(d, wait));
  if (d.reconnect || d.error) root.append(el('p', 'sft-note recon', 'reconnecting to Ethereum...'));
  if (d.indexing) root.append(el('p', 'sft-note', `reading history: ${d.indexing}`));
  if (wait && !d.reconnect) root.append(el('p', 'sft-lede', 'The pilot opens soon. Blocks, spends and shielded value show here the moment it does.'));
  const rows = wait ? [] : d.rows.slice(-TRACKER.strip).reverse();
  root.append(wrap('sft-sec', el('h3', null, 'recent blocks'), stripOf(d, rows, !rows.length), el('h3', 'sft-sub', 'block flow'), timeline(wait ? -1 : stageOf({ waiting: d.queued - d.queueDone, live: d.live }))));
  root.append(statsPanel(d, wait));
  root.append(yieldPanel(d));
  const left = wrap('sft-col', el('h3', null, 'asset balances'), meters(d.assets, !wait));
  if (!wait) {
    const lg = el('div', 'sft-chips'); for (const l of d.legs) lg.append(el('span', 'chip ' + (l.enabled ? 'on' : 'mg'), `${l.name} leg: ${l.enabled ? 'on' : 'disabled'}`));
    left.append(el('h3', null, 'proof legs'), lg);
  } else left.append(el('h3', null, 'network status'));
  left.append(badges(wait ? null : d));
  root.append(wrap('sft-cols', left, wrap('sft-col', el('h3', null, 'recent activity'), feed(d, wait))));
  if (TRACKER.contracts && TRACKER.contracts.length) root.append(wrap('sft-sec', el('h3', null, 'contracts'), contractsList()));
  root.append(wrap('sft-sec', ...[bountyBox(d)].filter(Boolean)));
  const ad = el('p', 'sft-foot', ''); ad.append('contract ', addrLink(d.chainAddr || TRACKER.chain));
  if (!wait) ad.append(d.demo ? ' / demo data' : ` / read at block ${d.atBlock}, each landing checked against its committed hash`);
  root.append(ad);
}

function contractsList() {
  const ul = el('ul', 'sft-contracts'); ul.setAttribute('aria-label', 'live contracts');
  for (const c of TRACKER.contracts || []) {
    const li = el('li'); li.append(el('b', null, c.name), el('span', 'dim', c.note));
    const ln = el('span', 'sft-links');
    const a = el('a', 'tx', short(c.addr)); a.href = `${TRACKER.explorer}/address/${c.addr}#code`; a.rel = 'noopener noreferrer'; a.target = '_blank'; a.title = c.addr;
    const v = el('a', 'tx', 'source'); v.href = `${TRACKER.sourcify}/${c.addr}`; v.rel = 'noopener noreferrer'; v.target = '_blank';
    ln.append(a, ' ', v); li.append(ln); ul.append(li);
  }
  return ul;
}

function bountyBox(d) {
  const rules = TRACKER.bounty.rules;
  if (d.tacPot == null && !(rules && rules.length)) return null;      // nothing real to show yet: no box
  const b = el('div', 'sft-bounty'); b.append(el('h3', null, 'protocol bounty'));
  if (d.tacPot != null) b.append(el('p', 'pot', `pot: ${fmtUnits(d.tacPot / 10n ** 10n)} TAC`));
  if (rules && rules.length) for (const l of rules) b.append(el('p', null, l));
  return b;
}

// ---- chain reads (one reader, one pinned block per round)
let rpc = null;
async function reader() {
  if (rpc) return rpc;
  const [{ walletRpcFetch }, { jsonRpc }] = await Promise.all([import('/private-route.js?cb=9a20546c'), import('/json-rpc.js?cb=03f17406')]);
  return (rpc = jsonRpc(TRACKER.rpc, walletRpcFetch(TRACKER.chainId)));
}
const S = { landed: new Map(), published: new Map(), times: new Map(), gas: new Map(), gasTries: new Map(), scanned: TRACKER.startBlock - 1, backfill: null };

async function logs(r, topics, from, to) {
  const out = [];
  for (let a = from; a <= to; a += 20000) out.push(...await r('eth_getLogs', [{ address: TRACKER.chain, topics, fromBlock: hex(a), toBlock: hex(Math.min(to, a + 19999)) }]));
  return out;
}

// landings since the last scan, then the lists of the newest blocks, then history a chunk a round; resolves to the rows read so far
async function history(r, B) {
  for (const l of await logs(r, [TOPIC.Landed], Math.max(S.scanned + 1, TRACKER.startBlock || B - 50000), B)) { const d = decodeLanded(l); S.landed.set(d.height, d); }
  S.scanned = B;
  const want = [...S.landed.keys()].sort((a, b) => b - a).filter((h) => !S.published.has(h));
  const take = S.backfill == null ? want.slice(0, TRACKER.strip + 1) : want.slice(0, 12);
  S.backfill = true;
  if (take.length) {
    const blocks = take.map((h) => S.landed.get(h).block);
    const pl = await r('eth_getLogs', [{ address: TRACKER.chain, topics: [TOPIC.Published, take.map((h) => '0x' + word(h))], fromBlock: hex(Math.min(...blocks)), toBlock: hex(Math.max(...blocks)) }]);
    for (const l of pl) { const p = decodePublished(l); S.published.set(p.height, compact(p)); }
  }
  // each read block's time (its Ethereum block) and gas (its landing transaction's receipt); a receipt that cannot be had is tried three times, then left
  for (const l of S.landed.values()) if (S.published.has(l.height) && (!S.times.has(l.block) || (!S.gas.has(l.tx) && (S.gasTries.get(l.tx) || 0) < 3))) {
    const needGas = !S.gas.has(l.tx) && (S.gasTries.get(l.tx) || 0) < 3;
    if (needGas) S.gasTries.set(l.tx, (S.gasTries.get(l.tx) || 0) + 1);
    const [b, rc] = await Promise.all([S.times.has(l.block) ? null : r('eth_getBlockByNumber', [hex(l.block), false]), needGas ? r('eth_getTransactionReceipt', [l.tx], { found: true }).catch(() => null) : null]);
    if (b) S.times.set(l.block, asNumber(BigInt(b.timestamp)));
    if (rc && rc.gasUsed) S.gas.set(l.tx, asNumber(BigInt(rc.gasUsed)));
  }
  return foldBlocks([...S.landed.values()], S.published, S.times, sha256hex, S.gas);
}

async function round() {
  const r = await reader(), now = Math.floor(Date.now() / 1000);
  const B = asNumber(BigInt(await r('eth_blockNumber'))), tag = hex(B);
  const call = (to, data) => r('eth_call', [{ to, data }, tag]);
  const ctx = TRACKER.chain, w = (sig, ...a) => call(ctx, callData(sig, ...a));
  const n = (x) => asNumber(BigInt(x));
  // the pinned block is all a read needs, so the chain's code, state, pools and history are read side by side: a round trip, not one after another
  const codeP = r('eth_getCode', [ctx, tag]);
  const stateP = Promise.all([w(SIG.height), w(SIG.lastLanded), w(SIG.queued), w(SIG.queueDone), w(SIG.disabled), w(SIG.frozen), w(SIG.successor), w(SIG.caps), w(SIG.WINDOW), w(SIG.VERIFIER_COUNT), w(SIG.tacToken)]);
  const addrsP = stateP.then((st) => Promise.all(Array.from({ length: n(st[9]) }, (_, i) => w(SIG.verifierAt, i).then((x) => '0x' + x.slice(26)))));
  const poolsP = Promise.all(ASSETS.map(async (name, i) => {
    const [held, pw, pend] = await Promise.all([w(SIG.inChain, i + 1), w(SIG.pools, i + 1), w(SIG.pendingIn, i + 1).catch(() => null)]);   // pendingIn: deposits not yet taken into a block (a read that fails leaves it unknown)
    return { name, held, pw, pend };
  }));
  const historyP = history(r, B);
  for (const p of [codeP, stateP, addrsP, poolsP, historyP]) p.catch(() => {});      // each is looked at below, once the chain's code is known to be there
  const code = await codeP;
  if (!code || code === '0x') return { notLive: 'x', now };
  const [[height, lastLanded, queued, queueDone, disabled, frozen, successor, capsW, win, , tacTok], addrs, pools, rows] = await Promise.all([stateP, addrsP, poolsP, historyP]);
  const caps = capsFrom(capsW);
  const assets = pools.map(({ name, held, pw, pend }, i) => ({ name, inChain: BigInt(held), cap: caps[i], pool: BigInt('0x' + pw.slice(2, 66)), shares: BigInt('0x' + pw.slice(66, 130)), pending: pend == null ? null : BigInt(pend) }));
  const tok = TRACKER.bounty.token || '0x' + tacTok.slice(26), pot = TRACKER.bounty.pot;      // an explicit address only: the chain's own TAC balance is depositors' money, never a bounty
  const tacPot = pot ? balanceFrom(await call(tok, callData(SIG.balanceOf, pot))) : null;
  const H = n(height);
  // rows older than the lists read so far are not yet known: totals say so
  const known = rows.filter((x) => !x.missing);
  const t = totals(known), missingOlder = S.landed.size - known.length;
  return {
    now, atBlock: B, chainAddr: TRACKER.chain, height: H, lastLanded: n(lastLanded), queued: n(queued), queueDone: n(queueDone), disabled: n(disabled), frozen: BigInt(frozen) !== 0n,
    successor: '0x' + successor.slice(26), dropping: false, legs: legsStatus(n(disabled), addrs, TRACKER.legs), assets, tacPot, rows: known, totals: t,
    indexing: missingOlder > 0 || S.landed.size < H ? `${known.length} of ${H} blocks read` : '', live: liveness({ now, lastLanded: n(lastLanded), window: n(win), height: H }),
  };
}

let timer = null, last = null;
function schedule(ms) { clearTimeout(timer); timer = setTimeout(go, document.hidden ? Math.max(ms * 5, 60000) : ms); }
async function go() {
  try { last = await round(); if (last.notLive) { last = { notLive: last.notLive, now: last.now, live: null }; } view(last); schedule(TRACKER.pollMs); }
  catch {
    if (last && !last.notLive) { last.error = true; view(last); } else view({ notLive: 'x', reconnect: true, now: Math.floor(Date.now() / 1000), live: null });
    schedule(TRACKER.pollMs * 2);
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(500); });
// ages ("12m ago") count on between reads: every element carrying the time it counts from (`data-since`, unix seconds) is redrawn each second
function tick() {
  if (document.hidden || !root) return;
  const now = Math.floor(Date.now() / 1000);
  for (const e of root.querySelectorAll('[data-since]')) e.textContent = ageText(now - Number(e.dataset.since)) + ' ago';
}
setInterval(tick, 1000);

if (root) {
  if (qs.get('demo') === '1') { const nb = /^\d{1,3}$/.test(qs.get('blocks') || '') ? Number(qs.get('blocks')) : undefined; const d = demoData(undefined, nb); d.live = liveness({ now: d.now, lastLanded: d.lastLanded, window: d.window, height: d.height }); d.totals = totals(d.rows); d.dropping = false; view(d); }
  else if (!TRACKER.live) view({ notLive: 'x', now: Math.floor(Date.now() / 1000), live: null });
  else go();
}
