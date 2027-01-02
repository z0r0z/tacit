// STARFISH live tracker: a read-only view of the deployment (blocks, note inputs, TVL, proof legs, queue, bounty).
// Every value is read from Ethereum (eth_call and eth_getLogs at one pinned block), through the wallet-read route of the private
// route (private-route.js walletRpcFetch), never through the v2 node. A landing's Published log is checked against the sha256 the
// chain committed in its Landed log. `?demo=1` draws labelled mock data and sends nothing.
import { TRACKER } from '/starfish/tracker-config.js?cb=bdc6b28d';
import {
  TOPIC, SIG, ASSETS, callData, word, asNumber, decodeLanded, decodePublished, compact, foldBlocks, totals, capsFrom, balanceFrom,
  fmtUnits, fmtCap, ageText, liveness, legsStatus, demoData, capPct, pipsOf, statsOf, statTiles, flowRows, pendingText,
  shownState, BADGE_TEXT, PILL_TEXT, pillState, yieldTiles, fmtAmt, logTime, fromReceipt, MULTICALL3, encodeAggregate3, decodeAggregate3, depositsAnnounced, patchChildren, scanFrom, headlineOver,
} from '/starfish/tracker-core.js?cb=aae28498';
import { openStore } from '/starfish/tracker-store.js?cb=01ad3313';
// preload-later:begin
for (const u of ["/json-rpc.js?cb=56a2ec58","/eth-nodes.js?cb=42749e42","/wallet-prompts.js?cb=8e3022e0","/deposit-pause.js?cb=b97aff72","/rpc-pace.js?cb=6394c88d","/sealed-request.js?cb=0d895f8f","/vendor/tacit-deps.min.js?cb=97254d69"]) document.head.append(Object.assign(document.createElement('link'), { rel: 'modulepreload', href: u }));
// preload-later:end

const root = document.getElementById('sf-tracker');
if (new URLSearchParams(location.search).has('alpha')) {
  document.getElementById('sf-alpha')?.setAttribute('aria-current', 'page'); document.getElementById('sf-beta')?.removeAttribute('aria-current');
  document.getElementById('sf-alpha-exit')?.removeAttribute('hidden');
}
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

// One row per asset: what the pool holds, what blocks have taken in and paid out (including tips), what waits to land, and what a share has earned. Every figure is read from the chain (the pool at the pinned block, the flows
// from the blocks read, the share price from the pool and share counts the last block left).
function assetTable(d, wait) {
  const s = statsOf(wait ? [] : d.rows), assets = d.assets;
  const flows = flowRows(wait ? null : s.volume, !wait && assets.some((a) => a.pending != null) ? assets.map((a) => a.pending) : null), earn = yieldTiles(wait ? null : assets);
  const t = el('div', 'sft-assets'); t.setAttribute('role', 'table'); t.setAttribute('aria-label', 'assets in the pool');
  const cols = ['asset', 'in the pool', 'deposited', 'exited', 'to lander', 'waiting', 'earned'];
  const head = el('div', 'sft-arow sft-ahead'); head.setAttribute('role', 'row');
  for (const h of cols) { const c = el('span', null, h); c.setAttribute('role', 'columnheader'); head.append(c); }
  t.append(head);
  assets.forEach((a, i) => {
    const row = el('div', 'sft-arow'); row.setAttribute('role', 'row'); row.dataset.asset = a.name;
    const name = el('b', 'sft-aname', a.name); name.setAttribute('role', 'rowheader');
    const pool = el('span', 'sft-apool'); pool.setAttribute('role', 'cell');
    pool.append(el('span', 'amt', a.inChain == null ? '--' : wait ? '0' : fmtAmt(a.inChain)));
    row.append(name, pool);
    const f = flows[i], e = earn[i];
    [['deposited', f.dep], ['exited', f.out], ['to lander', f.fee], ['waiting', f.wait]].forEach(([k, v]) => { const c = el('span', 'num' + (v === '0' || v === '--' ? ' zero' : ''), v); c.dataset.k = k; c.setAttribute('role', 'cell'); row.append(c); });
    const g = el('span', 'num earn' + (e.dim ? ' zero' : '')); g.dataset.k = 'earned'; g.setAttribute('role', 'cell'); g.append(el('span', null, e.value));
    if (!e.dim) g.append(el('small', null, e.sub.replace(' ' + a.name, '')));     // the row already names the asset
    row.append(g);
    t.append(row);
  });
  return t;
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
      const parts = el('span', 'parts');
      parts.append(el('span', null, plural(r.spends, 'note input', 'note inputs')));
      if (r.deposits) parts.append(el('span', 'in', '+' + r.deposits + ' in'));
      if (r.exits) parts.append(el('span', 'out', r.exits + ' out'));
      b.append(parts);
      const pips = el('span', 'pips'); pips.setAttribute('aria-label', 'accepted by ' + d.legs.map((l) => l.name).join(' and '));
      for (const p of pipsOf(d.legs)) { const x = el('i', 'pip' + (p.lit ? ' lit' : '')); x.title = p.name; pips.append(x, el('em', null, p.name === 'Ziren' ? 'hash' : p.name)); }
      b.append(pips);
    }
    if (r.time) { const a = ageSpan(r.time, d.now); a.className = 'dim'; b.append(a); } else b.append(el('span', 'dim', ''));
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
  const v = el('a', 'tx', 'Sourcify'); v.href = `${TRACKER.sourcify}/${TRACKER.chain}`; v.rel = 'noopener noreferrer'; v.target = '_blank';
  ln.append('chain contract ', a, ' / ', v); return ln;
};
function statsPanel(d, wait) {
  const s = statsOf(wait ? [] : d.rows), none = s.blocks === 0, sec = el('div', 'sft-sec sft-statsec');
  sec.append(el('h3', null, 'block stats'));
  if (none) {
    const pend = wait ? null : pendingText((d.assets || []).map((a) => a.pending));
    const lede = el('p', 'sft-lede', d.reconnect ? 'Block statistics appear once the chain is read.' : wait ? 'Block statistics appear once the first block lands.' : 'Waiting for the first block.' + (pend ? ` Deposits waiting to land: ${pend}.` : ''));
    sec.append(lede);
    if (!wait) { const ln = el('p', 'sft-statlinks'); ln.append(chainLinks()); sec.append(ln); }
  }
  const grid = el('div', 'sft-stats sft-stats6' + (none ? ' idle' : ''));
  // the blocks and median tiles are in the headline row; the land gas counts only the landing transaction, so it says what settles before it
  const tiles = statTiles(s, wait ? {} : { height: d.height, queued: d.queued, queueDone: d.queueDone, lastLanded: d.lastLanded }).filter((x) => !['blocks', 'gap', 'legs', 'gasSpend'].includes(x.key));
  tiles.splice(3, 0, { key: 'forced', label: 'forced in', value: String(s.forced), dim: none });
  for (const t of tiles) {
    if (t.key === 'gas') { t.label = 'avg gas to land'; t.sub = none ? '' : 'after ~18M to settle the Ziren proof'; }
    const c = el('div', 'sft-stat' + (t.dim ? ' dim' : '')); c.dataset.stat = t.key;
    c.append(el('b', null, t.value), el('i', null, t.label));
    if (t.sub || t.since != null) { const sub = el('small', null, t.sub); if (t.since != null) sub.append(ageSpan(t.since, d.now)); c.append(sub); }
    grid.append(c);
  }
  sec.append(grid);
  if (!none) {
    const scope = [d.height > s.blocks ? `${s.blocks} of ${d.height} blocks read so far` : '', s.unread ? `${plural(s.unread, 'flagged block', 'flagged blocks')} left out` : ''].filter(Boolean);
    if (scope.length) sec.append(el('p', 'sft-statnote', 'Figures cover ' + scope.join('; ') + '.'));
  }
  return sec;
}

function hero(d, wait) {
  const h = el('div', 'sft-hero'), lv = d.live;
  const shown = lv ? shownState(lv.state) : null;       // a slow-but-landing chain is just LIVE; a long gap reads as waiting, in a calm colour
  const label = wait ? (d.reconnect ? 'RECONNECTING' : 'PILOT OPENS SOON') : d.syncing ? 'UPDATING' : lv ? BADGE_TEXT[shown] : 'RECONNECTING';
  const head = el('div', 'sft-head');
  head.append(mark(28), el('span', 'sft-title', 'TRACKER'), el('span', 'sft-badge ' + (wait || d.syncing || !lv || shown !== 'ok' ? 'idle' : 'ok'), label));
  if (d.demo) head.append(el('span', 'sft-demo', 'DEMO DATA'));
  if (!wait && d.legs) {
    const ch = el('span', 'sft-headchips');
    for (const l of d.legs) ch.append(el('span', 'chip ' + (l.enabled ? 'on' : 'mg'), `${l.name === 'Ziren' ? 'Ziren (hash)' : l.name} ${l.enabled ? 'on' : 'off'}`));
    ch.append(el('span', 'chip ' + (d.frozen ? 'mg' : 'on'), d.frozen ? 'exodus open' : 'exits open'));
    head.append(ch);
  }
  h.append(head);
  const big = el('div', 'sft-big');
  const cell = (k, v, live, since) => { const c = el('div', 'sft-cell'); const b = el('b', null, v); if (live) b.setAttribute('aria-live', 'polite'); else if (since != null) { b.dataset.since = since; b.setAttribute('aria-live', 'off'); } c.append(b, el('i', null, k)); return c; };
  if (wait) big.append(cell('latest block', '--'), cell('since last landing', '--'), cell('notes created', d.reconnect ? '--' : '0'), cell('median time between blocks', '--'));
  else big.append(cell('latest block', d.height ? '#' + d.height : '--', true), cell('since last landing', lv && lv.age != null ? ageText(lv.age) + ' ago' : '--', false, lv && lv.age != null ? d.lastLanded : null), cell('notes created', String(d.totals.notes)), (() => { const g = statTiles(statsOf(d.rows), {}).find((x) => x.key === 'gap'); return g ? cell(g.label, g.value) : cell('note inputs so far', String(d.totals.spends)); })());
  h.append(big);
  return h;
}

// One row per landed block, newest first: when, what it carried, the gas of its landing and the landing transaction itself.
function blockLog(d, wait) {
  const t = el('div', 'sft-log'); t.setAttribute('role', 'table'); t.setAttribute('aria-label', 'landed blocks, newest first');
  const head = el('div', 'sft-lrow sft-lhead'); head.setAttribute('role', 'row');
  for (const h of ['block', 'carried', 'gas to land', 'landed', 'tx']) { const c = el('span', null, h); c.setAttribute('role', 'columnheader'); head.append(c); }
  t.append(head);
  const rows = wait ? [] : d.rows.slice(-TRACKER.strip).reverse().filter((r) => !r.missing && !r.mismatch);
  if (!rows.length) { t.append(el('p', 'sft-none', d.reconnect ? 'Not read yet.' : 'Nothing has landed yet.')); return t; }
  for (const r of rows) {
    const what = [plural(r.spends, 'note input', 'note inputs'), r.deposits ? plural(r.deposits, 'deposit', 'deposits') : '', r.exits ? plural(r.exits, 'exit', 'exits') : '', r.forced ? r.forced + ' forced in' : ''].filter(Boolean).join(', ');
    const row = el('div', 'sft-lrow'); row.setAttribute('role', 'row');
    const cells = [el('b', null, '#' + r.height), el('span', 'what', what), el('span', 'num', r.gas ? r.gas.toLocaleString('en-US') : '--'), r.time ? ageSpan(r.time, d.now) : el('span', null, ''), r.demo ? el('span', 'dim', 'tx') : txLink(r.tx)];
    cells[3].classList.add('when');
    for (const c of cells) { c.setAttribute('role', 'cell'); row.append(c); }
    t.append(row);
  }
  return t;
}

// The chain's own state beside the log: each proof leg, what waits in the forced queue, who may land and who landed last.
function health(d, wait) {
  const dl = el('dl', 'sft-health');
  const item = (k, v, cls) => { const w = el('div', cls || ''); const dd = el('dd'); if (typeof v === 'string') dd.textContent = v; else dd.append(v); w.append(el('dt', null, k), dd); dl.append(w); };
  if (wait) { item('chain', d.reconnect ? 'not read yet' : 'opens soon', 'dim'); return dl; }
  for (const l of d.legs) item(l.name === 'Ziren' ? 'Ziren leg (hash-based)' : `${l.name} leg`, l.enabled ? 'accepting every block' : 'dropped', l.enabled ? 'on' : 'mg');
  const waiting = Math.max(0, (d.queued || 0) - (d.queueDone || 0));
  item('forced queue', waiting ? plural(waiting, 'entry waiting', 'entries waiting') : 'empty', waiting ? '' : 'on');
  item('exits', d.frozen ? 'exodus open' : 'open in every block', d.frozen ? 'mg' : 'on');
  if (d.window) item('who may land', `leader in turn for ${Math.round(d.window / 60)} min after each block, then anyone`);
  const lastRow = (d.rows || []).filter((r) => !r.missing && r.by).slice(-1)[0];
  if (lastRow) { const a = el('a', 'tx', short(lastRow.by)); a.href = `${TRACKER.explorer}/address/${lastRow.by}`; a.rel = 'noopener noreferrer'; a.target = '_blank'; a.title = lastRow.by; item('last landed by', a); }
  return dl;
}

// the hero's status word follows the chain: "Soon" until a block lands, then the live state
function status(d, wait) {
  const s = document.getElementById('sf-state'); if (!s) return;
  if (d.reconnect) return;      // (as it was)
  const st = wait ? 'soon' : pillState(d.live);
  s.dataset.state = st;
  const t = s.querySelector('.txt'); if (t) t.textContent = PILL_TEXT[st];
}

const wrap = (cls, ...kids) => { const w = el('div', cls); w.append(...kids); return w; };

let drawn = false;
function view(d) {            // d: the whole picture; pure drawing, textContent only
  root.setAttribute('aria-busy', 'false');
  root.setAttribute('aria-label', 'Starfish tracker');
  const wait = !!d.notLive;
  if (wait) d.assets = d.assets || ASSETS.map((n) => ({ name: n, inChain: d.reconnect ? null : 0n, cap: null }));
  status(d, wait);
  // the page's live strip and its block clip (glyphs.js) read the headline figures from here, and the card its deposit count (card.js, once every block is read)
  // notes: while older blocks are still being read the count is partial, so the strip waits for the whole of it
  // (a read that failed says nothing of the chain: what the headline read put there stays)
  if (!d.reconnect) Object.assign(root.dataset, { height: wait || !d.height ? '' : d.height, landed: wait || !d.lastLanded ? '' : d.lastLanded, notes: wait || !d.totals || d.indexing ? '' : d.totals.notes, deposits: depositsAnnounced(d) });
  root.dispatchEvent(new Event('sf-view'));
  const next = el('div');      // the new picture, built apart and laid over what is drawn: a section that did not change stays as it is (patchChildren)
  next.append(hero(d, wait));
  if (d.reconnect || d.error) next.append(el('p', 'sft-note recon', 'reconnecting to Ethereum...'));
  if (d.indexing) next.append(el('p', 'sft-note', `reading history: ${d.indexing}`));
  if (wait && !d.reconnect) next.append(el('p', 'sft-lede', 'Blocks, note inputs and shielded value show here the moment the chain is live.'));
  const rows = wait ? [] : d.rows.slice(-TRACKER.strip).reverse();
  next.append(wrap('sft-sec', el('h3', null, 'recent blocks'), stripOf(d, rows, !rows.length)));
  const assetsSec = wrap('sft-sec', el('h3', null, 'assets'), assetTable(d, wait));
  assetsSec.append(el('p', 'sft-yieldnote', 'Base fees and exit fees stay in the pool. Exited sums every exit record, including tips. “To lander” is the portion paid to the block submitter, which can include ordinary withdrawals as well as tips. A spend can use up to two note inputs. Deposits alone use none.'));
  next.append(assetsSec);
  next.append(statsPanel(d, wait));
  next.append(wrap('sft-cols', wrap('sft-col', el('h3', null, 'block log'), blockLog(d, wait)), wrap('sft-col sft-side', el('h3', null, 'chain health'), health(d, wait))));
  if (TRACKER.contracts && TRACKER.contracts.length) next.append(wrap('sft-sec', el('h3', null, 'contracts'), contractsList()));
  next.append(wrap('sft-sec', ...[bountyBox(d)].filter(Boolean)));
  const ad = el('p', 'sft-foot', ''); ad.append('contract ', addrLink(d.chainAddr || TRACKER.chain));
  if (!wait) ad.append(d.demo ? ' / demo data' : ` / read at block ${d.atBlock}, each landing checked against its committed hash`);
  next.append(ad);
  if (!drawn) { root.replaceChildren(); drawn = true; }      // the first picture replaces the loading placeholder whole
  ages(root); ages(next);       // both at the same moment, so an age that only moved on does not make a section look changed
  patchChildren(root, next);
}

function contractsList() {
  const ul = el('ul', 'sft-contracts'); ul.setAttribute('aria-label', 'live contracts');
  for (const c of TRACKER.contracts || []) {
    const li = el('li'); li.append(el('b', null, c.name), el('span', 'dim', c.note));
    // the address itself, then where to read it: its verified code on Etherscan and its source on Sourcify
    const ad = el('span', 'sft-addr', short(c.addr)); ad.title = c.addr;
    const ln = el('span', 'sft-links');
    const link = (text, href, label) => { const x = el('a', 'tx', text); x.href = href; x.rel = 'noopener noreferrer'; x.target = '_blank'; x.setAttribute('aria-label', label); return x; };
    ln.append(link('Etherscan', `${TRACKER.explorer}/address/${c.addr}#code`, `${c.name} on Etherscan`), link('Sourcify', `${TRACKER.sourcify}/${c.addr}`, `${c.name} source on Sourcify`));
    li.append(ad, ln); ul.append(li);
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
  const [{ walletRpcFetch }, { jsonRpc }] = await Promise.all([import('/private-route.js?cb=53826a94'), import('/json-rpc.js?cb=56a2ec58')]);
  return (rpc = jsonRpc(TRACKER.rpc, walletRpcFetch(TRACKER.chainId)));
}
const S = { landed: new Map(), published: new Map(), times: new Map(), gas: new Map(), gasTries: new Map(), scanned: TRACKER.startBlock - 1, partial: false, backfill: null };

// ---- what this browser has read before (tracker-store.js: IndexedDB, one record per block). A landed block deeper than SAFE Ethereum blocks cannot change, so its
// landing, its checked lists, its time and its gas are kept and not asked for again, however long the history; the next visit reads only what landed since,
// and draws the last picture at once while it does. Every kept block is checked again against its committed hash when the rows are folded, so a kept entry can
// never show a block the chain did not land.
const SAFE = 64;
const store = openStore(TRACKER.chain, TRACKER.startBlock);
async function restore() {
  try {
    const k = await store.load();
    if (!k || k.start !== TRACKER.startBlock || !Number.isInteger(k.safe)) return null;
    for (const { l, p, t, g } of k.recs) {
      S.landed.set(l.height, l);
      if (p) S.published.set(l.height, p);
      if (t != null) S.times.set(l.block, t);
      if (g != null) S.gas.set(l.tx, g);
    }
    if (!k.recs.length || S.landed.has(1)) S.scanned = Math.max(S.scanned, k.safe);      // (kept without the first block, it was not the whole scan: read again from the start)
    return k.state || null;
  } catch { return null; }
}
function keep(B, state) { store.save(S, B - SAFE, state).catch(() => {}); }

const RANGE = 9500;      // what each of the nodes answers for (eth-nodes.js: one of them under 10,000 blocks), so the history comes with the private route down too
async function logs(r, topics, from, to) {     // the ranges side by side, so a long history is one wait and not one per range; one a node refuses is halved
  const one = async (a, b) => {
    try { return await r('eth_getLogs', [{ address: TRACKER.chain, topics, fromBlock: hex(a), toBlock: hex(b) }]); }
    catch (e) { if (b - a < 600) throw e; const m = Math.floor((a + b) / 2); return (await one(a, m)).concat(await one(m + 1, b)); }
  };
  const parts = [];
  for (let a = from; a <= to; a += RANGE) parts.push(one(a, Math.min(to, a + RANGE - 1)));
  return (await Promise.all(parts)).flat();
}

// landings since the last scan, then the newest blocks not read yet, each from its landing receipt (its lists, its gas and, on our node, its time in one answer),
// then history a chunk a round; resolves to the rows read so far. A block whose receipt does not come in three tries, or holds no Published log, is read from
// its Published log, and a time a log did not carry from its block, as before.
const FIRST = TRACKER.strip + 1, CHUNK = 32, RECENT = 2 * RANGE;
async function history(r, B) {
  const from = TRACKER.startBlock ? scanFrom(S.landed, S.scanned, TRACKER.startBlock) : Math.max(S.scanned + 1, B - 50000);
  const scan = async (a, b) => { for (const l of await logs(r, [TOPIC.Landed], a, b)) { const d = decodeLanded(l), had = S.landed.get(d.height); if (had && had.words !== d.words) S.published.delete(d.height); S.landed.set(d.height, d); const t = logTime(l); if (t != null) S.times.set(d.block, t); } };
  // a browser that has read nothing yet reads the newest range alone and draws it: the first picture is of the newest blocks, and the weeks before them were most of its
  // wait. The scan is not counted as done (`partial`, and `scanned` stays where it was), so the next round, a moment later, reads all of it as ever, and nothing is kept
  // for another visit until it has.
  const recent = B - RECENT + 1;
  S.partial = !S.landed.size && recent > from;
  await scan(S.partial ? recent : from, B);
  if (S.partial && S.landed.size < FIRST) { await scan(from, recent - 1); S.partial = false; }
  if (!S.partial) S.scanned = B;
  const want = [...S.landed.keys()].sort((a, b) => b - a).filter((h) => !S.published.has(h));
  const take = want.slice(0, S.backfill == null ? FIRST : CHUNK);
  S.backfill = true;
  const receipts = new Map(), viaLogs = [], had = S.published.size;      // one receipt per transaction, however many blocks it landed
  await Promise.all(take.map(async (h) => {
    const l = S.landed.get(h);
    if (!receipts.has(l.tx)) {
      const tries = S.gasTries.get(l.tx) || 0;
      if (tries >= 3) receipts.set(l.tx, Promise.resolve(null));
      else { S.gasTries.set(l.tx, tries + 1); receipts.set(l.tx, r('eth_getTransactionReceipt', [l.tx], { found: true }).catch(() => undefined)); }
    }
    const rc = await receipts.get(l.tx);
    if (rc === undefined) return;            // not this round: asked again at the next
    const got = rc && fromReceipt(rc, TRACKER.chain, h);
    if (rc && rc.gasUsed) S.gas.set(l.tx, asNumber(BigInt(rc.gasUsed)));
    if (!got) { viaLogs.push(h); return; }
    S.published.set(h, got.published);
    if (got.time != null) S.times.set(l.block, got.time);
  }));
  if (viaLogs.length) {
    const blocks = viaLogs.map((h) => S.landed.get(h).block);
    const pl = await r('eth_getLogs', [{ address: TRACKER.chain, topics: [TOPIC.Published, viaLogs.map((h) => '0x' + word(h))], fromBlock: hex(Math.min(...blocks)), toBlock: hex(Math.max(...blocks)) }]);
    for (const l of pl) { const p = decodePublished(l); S.published.set(p.height, compact(p)); const t = logTime(l); if (t != null) S.times.set(p.block, t); }
  }
  S.gained = S.published.size - had;
  // a time no log carried (a node without `blockTimestamp`) from its block; the gas of a block whose lists came from its Published log from its receipt,
  // tried three times, then left
  const asks = [];
  for (const l of S.landed.values()) {
    if (!S.published.has(l.height)) continue;
    if (!S.times.has(l.block)) asks.push(r('eth_getBlockByNumber', [hex(l.block), false]).then((b) => { if (b) S.times.set(l.block, asNumber(BigInt(b.timestamp))); }));
    if (!S.gas.has(l.tx) && (S.gasTries.get(l.tx) || 0) < 3) {
      S.gasTries.set(l.tx, (S.gasTries.get(l.tx) || 0) + 1);
      asks.push(r('eth_getTransactionReceipt', [l.tx], { found: true }).then((rc) => { if (rc && rc.gasUsed) S.gas.set(l.tx, asNumber(BigInt(rc.gasUsed))); }, () => {}));
    }
  }
  await Promise.all(asks);
  return foldBlocks([...S.landed.values()], S.published, S.times, sha256hex, S.gas);
}

// What cannot change once read: an address that has code keeps it (no self-destruct after Cancun), and WINDOW and the verifier set are immutables of the
// chain contract. Read in the first round that gets them and not asked for again.
const FIXED = { code: false, window: null, legs: null };
// [{ ok, data }] for `calls` at `tag`: one aggregate3 eth_call through Multicall3, or, if that is refused, each call by itself as before
async function readAll(r, calls, tag) {
  try { return decodeAggregate3(await r('eth_call', [{ to: MULTICALL3, data: encodeAggregate3(calls) }, tag]), calls.length); }
  catch { return Promise.all(calls.map(({ to, data }) => r('eth_call', [{ to, data }, tag]).then((x) => ({ ok: true, data: x }), () => ({ ok: false, data: '0x' })))); }
}

async function round() {
  const r = await reader(), now = Math.floor(Date.now() / 1000);
  const B = asNumber(BigInt(await r('eth_blockNumber'))), tag = hex(B);
  const ctx = TRACKER.chain, n = (x) => asNumber(BigInt(x));
  // the pinned block is all a read needs, so the chain's code, state, pools and history are read side by side: a round trip, not one after another; the state
  // is one eth_call (Multicall3), and the code and the immutables only until they are read
  const codeP = FIXED.code ? Promise.resolve('0x1') : r('eth_getCode', [ctx, tag]);
  const STATE = [SIG.height, SIG.lastLanded, SIG.queued, SIG.queueDone, SIG.disabled, SIG.frozen, SIG.successor, SIG.caps, SIG.tacToken];
  const calls = STATE.map((sig) => ({ to: ctx, data: callData(sig) }));
  for (let i = 0; i < ASSETS.length; i++) calls.push({ to: ctx, data: callData(SIG.inChain, i + 1) }, { to: ctx, data: callData(SIG.pools, i + 1) }, { to: ctx, data: callData(SIG.pendingIn, i + 1) });
  // the verifier set is asked for beside its count (the legs the config names), and only a count that differs costs a second round trip
  const guess = Object.keys(TRACKER.legs || {}).length, fixedAt = calls.length;
  if (!FIXED.legs) { calls.push({ to: ctx, data: callData(SIG.WINDOW) }, { to: ctx, data: callData(SIG.VERIFIER_COUNT) }); for (let i = 0; i < guess; i++) calls.push({ to: ctx, data: callData(SIG.verifierAt, i) }); }
  const stateP = readAll(r, calls, tag);
  const historyP = history(r, B);
  for (const p of [codeP, stateP, historyP]) p.catch(() => {});      // each is looked at below, once the chain's code is known to be there
  const code = await codeP;
  if (!code || code === '0x') throw new Error('the node that answered does not have the chain contract');      // (the chain is deployed: TRACKER.live. One node behind, or without state, is a failed read)
  FIXED.code = true;
  const res = await stateP;
  const got = (i) => { if (!res[i].ok) throw new Error('a chain read failed'); return res[i].data; };
  const [height, lastLanded, queued, queueDone, disabled, frozen, successor, capsW, tacTok] = STATE.map((_, i) => got(i));
  if (!FIXED.legs) {
    const count = n(got(fixedAt + 1)), addrs = [];
    for (let i = 0; i < count; i++) addrs.push(i < guess ? '0x' + got(fixedAt + 2 + i).slice(26) : '0x' + (await r('eth_call', [{ to: ctx, data: callData(SIG.verifierAt, i) }, tag])).slice(26));
    Object.assign(FIXED, { window: n(got(fixedAt)), legs: addrs });
  }
  const rows = await historyP;
  const caps = capsFrom(capsW);
  const assets = ASSETS.map((name, i) => {
    const held = got(STATE.length + 3 * i), pw = got(STATE.length + 3 * i + 1), pend = res[STATE.length + 3 * i + 2];      // pendingIn: deposits not yet taken into a block (a read that fails leaves it unknown)
    return { name, inChain: BigInt(held), cap: caps[i], pool: BigInt('0x' + pw.slice(2, 66)), shares: BigInt('0x' + pw.slice(66, 130)), pending: pend.ok ? BigInt(pend.data) : null };
  });
  const tok = TRACKER.bounty.token || '0x' + tacTok.slice(26), pot = TRACKER.bounty.pot;      // an explicit address only: the chain's own TAC balance is depositors' money, never a bounty
  const tacPot = pot ? balanceFrom(await r('eth_call', [{ to: tok, data: callData(SIG.balanceOf, pot) }, tag])) : null;
  const H = n(height);
  // rows older than the lists read so far are not yet known: totals say so
  const known = rows.filter((x) => !x.missing);
  const t = totals(known), missingOlder = S.landed.size - known.length;
  const state = { atBlock: B, chainAddr: TRACKER.chain, height: H, lastLanded: n(lastLanded), window: FIXED.window, queued: n(queued), queueDone: n(queueDone), disabled: n(disabled), frozen: BigInt(frozen) !== 0n,
    successor: '0x' + successor.slice(26), dropping: false, legs: legsStatus(n(disabled), FIXED.legs, TRACKER.legs), assets, tacPot };
  if (!S.partial) keep(B, state);      // (a partial scan kept as a whole one would lose the blocks before it at the next visit)
  return { ...state, now, rows: known, totals: t, indexing: missingOlder > 0 || S.landed.size < H ? `${known.length} of ${H} blocks read` : '', live: liveness({ now, lastLanded: n(lastLanded), window: FIXED.window, height: H }) };
}

// The last picture this browser drew, at once, from what it kept (the rows are folded and checked again here); the first read replaces it within seconds.
async function fromKept(state) {
  if (!state || !Number.isInteger(state.height) || !state.height) return null;
  const now = Math.floor(Date.now() / 1000), rows = (await foldBlocks([...S.landed.values()], S.published, S.times, sha256hex, S.gas)).filter((x) => !x.missing);
  if (!rows.length) return null;
  return { ...state, now, rows, totals: totals(rows), syncing: true, live: liveness({ now, lastLanded: state.lastLanded, window: state.window || 3600, height: state.height }) };
}

// The reads wait until the tracker is near the screen. Until then the page's "live" mark and its live strip (glyphs.js), which take their figures from this element,
// would say "soon" and "--" of a chain that is running on a first visit, and on a later one the height and the last landing of the visit before (the kept picture),
// hours old, for as long as the visitor stays above the tracker. So the two figures they show first, the chain's height and when it last landed, are read at once
// and again every HEADLINE_MS while the page is shown: one small eth_call through the same route, not the history. Once the tracker is near, the whole read takes over.
// A minute apart: blocks land many minutes apart, and each read seals a request on the main thread (about 50 to 100 ms measured), so it is kept off the page's
// first moments where a kept picture already shows something (`whenIdle`), and is not sent more often than the figures can change by much.
const HEADLINE_MS = 60000;
const whenIdle = (f) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(f, { timeout: 2500 }) : setTimeout(f, 600));
async function headline() {
  const r = await reader();
  const res = await readAll(r, [SIG.height, SIG.lastLanded].map((sig) => ({ to: TRACKER.chain, data: callData(sig) })), 'latest');
  if (armed || !res[0].ok || !res[1].ok) return;
  const over = headlineOver(root.dataset, { height: asNumber(BigInt(res[0].data)), landed: asNumber(BigInt(res[1].data)) });
  if (!over) return;
  Object.assign(root.dataset, over);
  root.dispatchEvent(new Event('sf-view'));
}
let headlineTimer = null;
function headlines(first) {      // (the first is read even in a tab opened behind another, as it always was; the later ones only while the page is shown)
  clearTimeout(headlineTimer);
  if (armed) return;
  if (first === true || !document.hidden) headline().catch(() => {});
  headlineTimer = setTimeout(headlines, HEADLINE_MS);
}

let timer = null, last = null, armed = false, going = false;
const CATCH_UP_MS = 2000;
function schedule(ms) { clearTimeout(timer); timer = setTimeout(go, document.hidden ? Math.max(ms * 5, 60000) : ms); }
async function go() {
  // while history comes in, the next chunk is read in a moment rather than at the next poll; a round that read nothing new waits for the poll
  // one at a time: a round started beside another (the tab shown again) would mark the scan whole while the first had read only the newest blocks, and those alone would be kept
  if (going) return schedule(1000);
  going = true;
  try { last = await round(); view(last); schedule(S.partial ? 100 : last.indexing && S.gained > 0 ? CATCH_UP_MS : TRACKER.pollMs); }
  catch {
    if (last) { last.error = true; view(last); } else view({ notLive: 'x', reconnect: true, now: Math.floor(Date.now() / 1000), live: null });
    schedule(TRACKER.pollMs * 2);
  } finally { going = false; }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) return; if (armed) schedule(500); else if (headlineTimer) headlines(); });
// ages ("12m ago") count on between reads: every element carrying the time it counts from (`data-since`, unix seconds) is redrawn each second
function ages(scope) { const now = Math.floor(Date.now() / 1000); for (const e of scope.querySelectorAll('[data-since]')) e.textContent = ageText(now - Number(e.dataset.since)) + ' ago'; }
function tick() { if (!document.hidden && root) ages(root); }
setInterval(tick, 1000);

if (root) {
  if (qs.get('demo') === '1') { const nb = /^\d{1,3}$/.test(qs.get('blocks') || '') ? Number(qs.get('blocks')) : undefined; const d = demoData(undefined, nb); d.live = liveness({ now: d.now, lastLanded: d.lastLanded, window: d.window, height: d.height }); d.totals = totals(d.rows); d.dropping = false; view(d); }
  else if (!TRACKER.live) view({ notLive: 'x', now: Math.floor(Date.now() / 1000), live: null });
  else {
    reader().catch(() => {});      // the route's modules load while the kept picture is drawn
    // the reads start when the tracker is near the screen (a visitor who never scrolls to it costs the private route nothing, and the wallet card above gets its
    // forwarders first); a browser without IntersectionObserver reads at once. The element is marked then: the placeholder's shimmer runs from there (tracker.css),
    // and the page's live strip shows the note count's place (glyphs.js)
    const near = new Promise((ok) => { if (typeof IntersectionObserver !== 'function') return ok(); const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { io.disconnect(); ok(); } }, { rootMargin: '600px 0px' }); io.observe(root); })
      .then(() => root.classList.add('sft-near'));
    // kept as the last picture, so a first read that fails redraws it with a note, not an empty page; kept or not, the headline figures are read (a moment later, and
    // with a kept picture drawn once the page is idle: a tracker that is already near reads everything, and needs no headline) and read again while the tracker is out of sight
    restore().then(fromKept).then((d) => { if (d && !last) { last = d; view(d); } }, () => {}).then(() => { if (drawn) whenIdle(() => headlines(true)); else setTimeout(() => headlines(true), 80); return near; }).finally(() => { armed = true; clearTimeout(headlineTimer); go(); });
  }
}
