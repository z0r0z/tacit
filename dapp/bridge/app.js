import { bridgeRoute, bridgeLimitEntry, readRuntime, runtimeIcon, runtimeSymbol, NO_LIMITS } from '/bridge/runtime.js?cb=643fbc26';
import { ROUTES, addBridgeAsset, readBridges, liveLine, nextOf, fmtAmount, limitLine, limitsSaid, ethSpan, costLine } from '/bridge/track.js?cb=63458a42';
import { bodyType } from '/rpc-body.js';
import { esploraGet } from '/esplora-route.js';
import { isAddr, norm, shortAddr, tokenHash, parseTokenHash, readToken, tokenRoute, safeSymbol } from '/bridge/token-pick.js?cb=72a4ae9a';
import { floorFromBlocks, priorityRate } from '/fee-floor.js?cb=5d6104ed';
{ const fq = document.getElementById('fq-lim'); if (fq) fq.textContent = limitsSaid(); }
// The tile's picker is the assets this page explains. A token the front page met and kept (dapp/bridge/runtime.js) is not one of them, but a crossing
// of it reads by its name, in its mark, with its steps and the limit it started under, not as TAC (the tracker's fallback).
const TABS = Object.keys(ROUTES);
try {
  const host = document.getElementById('tk-usdt')?.parentNode;
  for (const e of readRuntime(localStorage)) {
    if (!addBridgeAsset({ key: e.key, id: e.id, route: bridgeRoute({ ticker: safeSymbol(e.ticker, e.addr), icon: runtimeIcon(e.addr), dp: e.dp, dec: e.dec, addr: e.addr }), limits: bridgeLimitEntry(NO_LIMITS) })) continue;   // a limit an older visit saved is not one any more
    if (host && !document.getElementById(runtimeIcon(e.addr))) host.append(runtimeSymbol(document, e));
  }
} catch { }

const API = 'https://api.tacit.finance';
// Bitcoin reads: mempool.space first; the next explorer is asked beside it when it has not answered in 2.5 s, and the first good answer wins
// (all are in this page's connect-src; /v1 paths exist only on mempool's software, so Blockstream is left out of those)
const EXPLORERS = ['https://mempool.space/api', 'https://tacit-node-gw.onrender.com/btc/api', 'https://mempool.emzy.de/api', 'https://blockstream.info/api', 'https://mempool.bitaroo.net/api'];
const RPC = 'https://ethereum-rpc.publicnode.com';
const TAC_ERC20 = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const int = (n) => Number(n).toLocaleString('en-US');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const within = (ms) => (AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
const CHAIN = { btc: ['c-btc', 'Bitcoin'], eth: ['c-eth', 'Ethereum'] };
const mk = (c, size = 'xs') => `<svg class="tk ${size}" aria-hidden="true"><use href="#${CHAIN[c][0]}"/></svg>`;
const ends = (dir) => (dir === 'in' ? ['btc', 'eth'] : ['eth', 'btc']);
const wayName = (dir) => ends(dir).map((c) => CHAIN[c][1]).join(' to ');
const wayInner = (dir, size = 'xs') => { const [a, b] = ends(dir); return `${mk(a, size)}<span aria-hidden="true">→</span>${mk(b, size)}`; };
const STEP = /^(.+?) ((?:on|for|to) (Bitcoin|Ethereum))$/;
const stepHtml = (s) => { const m = STEP.exec(s); return m ? `${esc(m[1])} <span class="sr">${m[2]}</span>${mk(m[3] === 'Bitcoin' ? 'btc' : 'eth')}` : esc(s); };
async function getJson(url, ms = 15e3) {
  const r = await fetch(url, { signal: within(ms) });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}
async function esplora(path, ms = 15e3) {
  // a bridge's own transaction goes through the private route and fails when the road does; it is not asked of the explorers in the open (dapp/esplora-route.js)
  const routed = await esploraGet(path, 'json', { signal: within(ms) }).catch((e) => { throw new Error(`no Bitcoin explorer answered (${e.status || e.message})`); });
  if (routed) return routed.value;
  // our node serves the recommended fee but not the block list
  const bases = EXPLORERS.filter((b) => !(path.startsWith('/v1/') && b.includes('blockstream')) && !(path === '/v1/blocks' && b.includes('tacit-node-gw')));
  return new Promise((resolve, reject) => {
    let started = 0, failed = 0, over = false, timer = null;
    const finish = (fn, v) => { over = true; clearTimeout(timer); fn(v); };
    const ask = () => {
      if (over || started >= bases.length) return;
      const base = bases[started++];
      clearTimeout(timer); timer = setTimeout(ask, 2500);
      getJson(base + path, ms).then(
        (v) => { if (!over) finish(resolve, v); },
        () => { if (over) return; if (++failed >= bases.length) finish(reject, new Error('no Bitcoin explorer answered')); else ask(); },
      );
    };
    ask();
  });
}
const ago = (t) => {
  const s = Math.max(0, (Date.now() - t) / 1e3);
  return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};

const COST = { satvb: null, relay: {}, ethUsd: null, btcUsd: null, at: 0 };
const LIVE = { btcAttested: null, btcTip: null, btcTipApi: null, btcConfs: null, ethCovered: null, ethHead: null, burns: null, cadence: null, cadenceAt: 0, txs: new Map(), at: 0 };

async function readProofs() {
  const read = (url, use) => getJson(url).then((v) => { use(v); paintProofs(); }).catch(() => {});
  await Promise.all([
    read(`${API}/reflection/status?network=mainnet`, (s) => {
      if (Number.isInteger(s.attestedHeight)) LIVE.btcAttested = s.attestedHeight;
      if (Number.isInteger(s.confirmations)) LIVE.btcConfs = s.confirmations;
      if (Number.isInteger(s.bridgeBurns)) LIVE.burns = s.bridgeBurns;
    }),
    read(`${API}/reflection/eth-state/covers?network=mainnet&block=1`, (c) => { if (Number.isInteger(c.bestBlock)) LIVE.ethCovered = c.bestBlock; }),
    rpc('eth_blockNumber', []).then((h) => { LIVE.ethHead = Number(BigInt(h)); paintProofs(); }).catch(() => {}),
    esplora('/blocks/tip/height').then((h) => { if (Number.isInteger(h)) LIVE.btcTip = h; paintProofs(); }).catch(() => {}),
    ...(Date.now() - LIVE.cadenceAt > 10 * 60e3 ? [read(`${API}/flow`, (f) => { LIVE.cadenceAt = Date.now(); const m = medianGapMin(f?.events?.attests); if (m) LIVE.cadence = m; if (Number.isInteger(f?.now?.btc)) LIVE.btcTipApi = f.now.btc; })] : []),
  ]);
  LIVE.at = Date.now();
}

function medianGapMin(times) {
  const t = (Array.isArray(times) ? times : []).filter(Number.isFinite).sort((a, b) => a - b);
  if (t.length < 4) return null;
  const gaps = t.slice(1).map((v, i) => (v - t[i]) / 60).sort((a, b) => a - b);
  return Math.max(1, Math.round(gaps[Math.floor(gaps.length / 2)]));
}

const btcLag = () => { const tips = [LIVE.btcTip, LIVE.btcTipApi].filter((t) => t != null); return tips.length && LIVE.btcAttested != null ? Math.max(...tips) - LIVE.btcAttested : null; };
const ethLag = () => (LIVE.ethHead != null && LIVE.ethCovered != null ? Math.max(0, LIVE.ethHead - LIVE.ethCovered) : null);
const btcSlow = () => { const l = btcLag(); return l != null && l > (LIVE.btcConfs ?? 24) + 12; };
const ethSlow = () => { const l = ethLag(); return l != null && l > 1800; };

function paintWait() {
  const el = $('#bt-wait');
  if (!el) return;
  const confs = LIVE.btcConfs ?? 24, hours = Math.round(confs / 6);
  const late = btcSlow() ? `. Right now the proof is about ${Math.round((btcLag() - confs) / 6)} hours behind, so it takes longer` : '';
  el.innerHTML = PICK.dir === 'in'
    ? `About ${hours} hours: <span data-live="confs" class="num">${confs}</span> Bitcoin confirmations, then the next proof (about every ${LIVE.cadence || 30} min)${late}`
    : `A few hours: Ethereum finalizes (about 13 min), the next proof covers it, then you sign the Bitcoin step, paid with a little BTC from your address${late}`;
}

function paintProofs() {
  const set = (sel, v) => $$(sel).forEach((e) => { e.textContent = v; e.classList.remove('sk'); });
  if (LIVE.btcAttested != null) set('[data-live="btc"]', int(LIVE.btcAttested));
  if (LIVE.ethCovered != null) set('[data-live="eth"]', int(LIVE.ethCovered));
  if (LIVE.btcConfs != null) set('[data-live="confs"]', int(LIVE.btcConfs));
  if (LIVE.burns != null) set('[data-live="burns"]', int(LIVE.burns));
  const lag = btcLag(), behind = ethLag();
  const b = $('#pf-btc');
  if (b) b.dataset.state = LIVE.btcAttested == null ? 'off' : btcSlow() ? 'slow' : 'on';
  const e = $('#pf-eth');
  if (e) e.dataset.state = LIVE.ethCovered == null ? 'off' : ethSlow() ? 'slow' : 'on';
  const lagEl = $('#pf-lag');
  if (lagEl && lag != null) lagEl.textContent = lag <= 0 ? ' · at the tip' : ` · ${int(lag)} behind the tip`;
  const eLag = $('#pf-elag');
  if (eLag && behind != null) eLag.textContent = behind < 10 ? ' · at the head' : ` · ${ethSpan(behind)} behind the head`;
  paintWait();
}

async function rpc(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': bodyType(RPC) }, signal: within(15e3), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return (await r.json()).result;
}

const FEEDS = { ethUsd: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419', btcUsd: '0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c' };
async function readCosts() {
  if (Date.now() - COST.at < 5 * 60e3) return;
  COST.at = Date.now();
  const feed = (k) => rpc('eth_call', [{ to: FEEDS[k], data: '0xfeaf968c' }, 'latest']).then((h) => { const v = Number(BigInt('0x' + h.slice(66, 130))) / 1e8; if (v > 0) COST[k] = v; }).catch(() => {});
  const floor = (asset, k) => getJson(`${API}/confidential/quote?asset=${asset}`).then((q) => { const u = BigInt(q.gasAwareFloorUnits ?? q.staticFloorUnits ?? 0); if (u > 0n) COST.relay[k] = u; }).catch(() => {});
  await Promise.all([
    esplora('/v1/fees/recommended').then(async (f) => {
      if (Number(f.fastestFee) > 0) COST.satvb = Number(f.fastestFee);
      // the recommended fee stops at 1 sat/vB: when it is at that floor, the blocks and Core's fractional estimate say what the network is really taking (fee-floor.js)
      if (COST.satvb > 0 && COST.satvb <= 1) {
        const [est, blocks] = await Promise.all([esplora('/fee-estimates').catch(() => null), esplora('/v1/blocks').catch(() => null)]);
        const r = priorityRate({ recommended: f, estimates: est, floor: floorFromBlocks(blocks) });
        if (r != null && r < 1) COST.satvb = r;
      }
    }).catch(() => {}),
    floor('cETH', 'teth'), floor('cTAC', 'tac'), floor('cBTC', 'cbtc'), floor('cUSD', 'cusd'), floor('cUSDT', 'cusdt'), feed('ethUsd'), feed('btcUsd'),
  ]);
  paintTile();
}

async function readSupply() {
  try {
    const v = BigInt(await rpc('eth_call', [{ to: TAC_ERC20, data: '0x18160ddd' }, 'latest'])) / 10n ** 18n;
    if (v > 0n) $$('[data-live="supply"]').forEach((e) => { e.textContent = int(v); e.classList.remove('sk'); });
  } catch { }
}

async function readTxs(rows) {
  const want = rows.filter((r) => r.btcTx && !r.done && !r.back && !(LIVE.txs.get(r.btcTx) || {}).confirmed).map((r) => r.btcTx).slice(0, 8);
  await Promise.all(want.map(async (id) => {
    try {
      const s = await esplora(`/tx/${id}/status`, 12e3);
      LIVE.txs.set(id, { confirmed: !!s.confirmed, height: s.block_height ?? null });
    } catch { }
  }));
}

const PICK = { asset: 'tac', dir: 'in', token: null };   // token: any ERC-20 named by its address (bridge/token-pick.js), in place of one of the tabs

const hashWay = () => location.hash.replace(/^#/, '').toLowerCase().split('/');
// A token named in the hash (#0x…, #0x…/out): its tile, with the name read from the token while the address stands in for it
function openToken(addr, dir) {
  const kept = readRuntime(localStorage).find((e) => norm(e.addr) === addr);
  PICK.token = { addr, ticker: kept ? safeSymbol(kept.ticker, addr) : shortAddr(addr), dec: kept?.dec ?? 8, name: '' };
  PICK.dir = dir;
  tokenSprite(PICK.token);
  if (kept) return;
  readToken({ call: (to, data) => rpc('eth_call', [{ to, data }, 'latest']), addr }).then((tk) => {
    if (tk && PICK.token?.addr === addr) { PICK.token = tk; tokenSprite(tk); paintTile(); }
  }, () => {});
}
// the sprite <symbol> a token's mark is drawn from (its letter), drawn again when its name is read
function tokenSprite(tok) {
  const host = document.getElementById('tk-usdt')?.parentNode, id = runtimeIcon(tok.addr);
  if (!host) return;
  const had = document.getElementById(id);
  if (had && had.dataset.sym === tok.ticker) return;
  if (had) had.replaceWith();
  const sym = runtimeSymbol(document, { addr: tok.addr, sym: tok.ticker });
  sym.dataset.sym = tok.ticker;
  host.append(sym);
}
function readHash() {
  const tk = parseTokenHash(location.hash);
  if (tk) { openToken(tk.addr, tk.dir); return true; }
  const [a, d] = hashWay();
  if (!TABS.includes(a)) return !a;
  PICK.token = null;
  PICK.asset = a;
  PICK.dir = d === 'out' && ROUTES[PICK.asset].out ? 'out' : 'in';
  return true;
}

function paintTile() {
  const tok = PICK.token, a = tok ? tokenRoute(tok, bridgeRoute) : ROUTES[PICK.asset], route = a[PICK.dir];
  $$('#bt-assets [data-asset]').forEach((b) => b.setAttribute('aria-selected', String(!tok && b.dataset.asset === PICK.asset)));
  const more = $('#bt-more');
  if (more) { $('#bt-more-t').textContent = tok ? tok.ticker : 'Another token'; more.classList.toggle('on', !!tok); }
  const t = $('#bt');
  t.dataset.dir = PICK.dir;
  t.dataset.asset = tok ? 'token' : PICK.asset;
  $('#bt-flip').disabled = !a.out;
  $('#bt-flip').title = a.out ? 'Switch direction' : `${a.ticker} enters by a lock`;
  $('#bt-from').textContent = PICK.dir === 'in' ? 'Bitcoin' : 'Ethereum';
  $('#bt-to').textContent = PICK.dir === 'in' ? 'Ethereum' : 'Bitcoin';
  $('#bt-from-ic').setAttribute('href', `#${CHAIN[ends(PICK.dir)[0]][0]}`);
  $('#bt-to-ic').setAttribute('href', `#${CHAIN[ends(PICK.dir)[1]][0]}`);
  $$('#bt .bt-tk use').forEach((u) => u.setAttribute('href', `#${a.icon}`));
  const steps = $('#bt-steps'), key = `${tok ? `x${tok.addr}` : PICK.asset}/${PICK.dir}`;
  if (steps.dataset.key !== key) {
    steps.dataset.key = key;
    steps.innerHTML = route.steps.map((s, i) => `<li style="--i:${i}"><span class="dot" aria-hidden="true"></span>${stepHtml(s)}</li>`).join('');
  }
  const go = $('#bt-go');
  go.href = route.start;
  go.querySelector('span').textContent = route.go;
  const way = $('#bt-way');
  way.innerHTML = wayInner(PICK.dir, 'sm');
  way.setAttribute('aria-label', wayName(PICK.dir));
  $('.lost a').href = a.in.href;
  paintWait();
  // a token has no minimum of its own (a new one often has no market to price it): it has only to be more than its relay fee
  const lim = tok ? 'No fixed minimum: the amount only has to be more than its relay fee' : limitLine(PICK.asset, PICK.dir);
  $('#bt-limit').textContent = lim;
  $('#bt-limit').hidden = !lim;
  const cost = tok ? '' : costLine(PICK.asset, PICK.dir, COST);
  $('#bt-cost').textContent = cost;
  $('#bt-cost').hidden = !cost;
  const want = tok ? tokenHash(tok.addr, PICK.dir) : `#${PICK.asset}${PICK.dir === 'out' ? '/out' : ''}`, at = hashWay()[0];
  if ((!at || TABS.includes(at) || parseTokenHash(location.hash)) && location.hash !== want && !(want === '#tac' && !location.hash)) history.replaceState(null, '', want);
}

// The "Another token" panel: a pasted address, or a token this browser has bridged. The token is read from the chain (its symbol and decimals), the tile becomes its tile, and
// the button goes to the front page on its bridge.
function wireTokenPicker() {
  const btn = $('#bt-more'), pop = $('#bt-pop'), input = $('#bt-addr'), say = $('#bt-addr-say'), mine = $('#bt-mine');
  if (!btn || !pop || !input || !say) return;
  const FIRST = say.textContent;
  const toggle = (open) => { pop.hidden = !open; btn.setAttribute('aria-expanded', String(open)); if (open) input.focus(); };
  btn.addEventListener('click', () => toggle(pop.hidden));
  pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { toggle(false); btn.focus(); } });
  const use = (tk) => {
    PICK.token = tk; PICK.dir = 'out';
    tokenSprite(tk); paintTile();
    say.textContent = `${tk.ticker}${tk.name ? `, ${tk.name}` : ''}: ${tk.dec} decimals. The tile below is for it.`;
    input.removeAttribute('aria-invalid');
  };
  const bad = (m) => { input.setAttribute('aria-invalid', 'true'); say.textContent = m; };
  let seq = 0, timer = 0;
  async function choose(v) {
    const addr = norm(v), my = ++seq;
    say.textContent = 'Reading the token…';
    let tk = null, down = false;
    try { tk = await readToken({ call: (to, data) => rpc('eth_call', [{ to, data }, 'latest']).catch((e) => { down = true; throw e; }), addr }); } catch { down = true; }
    if (my !== seq) return;
    if (!tk && down) return bad('That token could not be read just now. Try again in a moment.');
    if (!tk) return bad('That address is not an ERC-20 token on Ethereum. Check it and paste it again.');
    use(tk);
  }
  input.addEventListener('input', () => {
    clearTimeout(timer); seq++;
    const v = input.value.trim();
    input.removeAttribute('aria-invalid');
    if (!v) { say.textContent = FIRST; return; }
    if (isAddr(v)) { timer = setTimeout(() => choose(v), 250); return; }
    if (v.length >= 42) return bad('That is not a token address: it is 0x and then 40 hex characters.');
    say.textContent = 'Keep typing, or paste the whole address.';
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && isAddr(input.value)) { e.preventDefault(); clearTimeout(timer); choose(input.value.trim()); } });
  try {
    const list = readRuntime(localStorage);
    if (list.length && mine) {
      mine.hidden = false;
      for (const e of list) {
        const li = document.createElement('li'), b = document.createElement('button'), addr = norm(e.addr);
        b.type = 'button';
        const tk = { addr, ticker: safeSymbol(e.ticker, addr), dec: e.dec ?? 8, name: '' };
        tokenSprite(tk);
        const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), u = document.createElementNS(ns, 'use');
        svg.setAttribute('class', 'tk'); svg.setAttribute('aria-hidden', 'true'); u.setAttribute('href', `#${runtimeIcon(addr)}`); svg.append(u);
        const small = document.createElement('small'); small.textContent = shortAddr(addr);
        b.append(svg, document.createTextNode(`${tk.ticker} `), small);
        b.addEventListener('click', () => { input.value = addr; use(tk); });
        li.append(b); mine.append(li);
      }
    }
  } catch { }
}

function wireTile() {
  $('#bt-assets').addEventListener('click', (e) => {
    const b = e.target.closest('[data-asset]');
    if (!b) return;
    PICK.token = null;
    PICK.asset = b.dataset.asset;
    if (!ROUTES[PICK.asset].out) PICK.dir = 'in';
    paintTile();
  });
  $('#bt-assets').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = TABS.indexOf(PICK.asset);
    PICK.token = null;
    PICK.asset = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
    if (!ROUTES[PICK.asset].out) PICK.dir = 'in';
    paintTile();
    $(`#bt-assets [data-asset="${PICK.asset}"]`).focus();
  });
  $('#bt-flip').addEventListener('click', () => {
    if (!PICK.token && !ROUTES[PICK.asset].out) return;
    PICK.dir = PICK.dir === 'in' ? 'out' : 'in';
    paintTile();
  });
  addEventListener('hashchange', () => { if (readHash()) paintTile(); });
}

let ROWS = [];
let MV = null, MVP = null;
const nxt = (r) => nextOf(r, LIVE, !!(MV?.open && !MV.pressing && r.pub === MV.pub));

function rowHtml(r) {
  const a = ROUTES[r.asset] || ROUTES.tac;
  const nx = nxt(r), live = liveLine(r, LIVE);
  const to = `<span class="cc" role="img" aria-label="to ${CHAIN[ends(r.dir)[1]][1]}"><span aria-hidden="true">→</span>${mk(ends(r.dir)[1])}</span>`;
  const ticks = r.steps.map((s, i) => `<i class="${i < r.at ? 'y' : i === r.at && !r.done ? 'now' : ''}" title="${esc(s)}"></i>`).join('');
  const where = r.done ? (r.paid ? 'Sent' : 'Arrived') : r.back ? 'Moved back to your Bitcoin address' : r.moving ? 'Moving back to your Bitcoin address' : r.held ? 'Waiting for you' : r.at > 0 ? r.steps[r.at - 1] : 'Started';
  const mine = MV?.open && r.pub === MV.pub && !r.done && !r.back;
  const btn = (x) => `<button type="button" class="${x.main ? 'mb-due' : 'mb-alt'}" data-mv-act="${x.kind}" data-id="${esc(r.id)}">${esc(MV.armed(r.id) && x.kind === 'cancel' ? 'Yes, cancel it' : MV.armed(r.id) && x.kind === 'force' ? 'Yes, send it now' : x.label)}</button>`;
  const act = mine && r.acts?.length ? r.acts.map(btn).join('')
    : mine && r.dir === 'out' && r.stage === 'covered' && nx.due === 'Send to Bitcoin' ? '<span class="mb-self">Goes on by itself</span>'
    : nx.due
    ? `<a class="mb-due" href="${r.href}">${esc(nx.due)} <span aria-hidden="true">→</span></a>`
    : r.done && r.dir === 'out' && !r.paid ? `<a class="mb-open" href="${r.asset === 'tac' ? '/#bitcoin' : '/#bitcoin/notes'}" title="${r.asset === 'tac' ? 'It arrived at your Taproot address. Send it from there, or move it to your Bitcoin address to trade it.' : 'It arrived at your Taproot address. Move it to your Bitcoin address to send it on Bitcoin.'}">${r.asset === 'tac' ? 'Send it' : 'Send or move it'} <span aria-hidden="true">→</span></a>`
    : r.done || r.back ? '' : nx.self ? '<span class="mb-self">Goes on by itself</span>'
    : `<a class="mb-open" href="${r.href}">Open to move it on <span aria-hidden="true">→</span></a>`;
  const links = [
    r.btcTx ? `<a href="https://mempool.space/tx/${esc(r.btcTx)}" target="_blank" rel="noopener" title="Bitcoin transaction" aria-label="Bitcoin transaction">${mk('btc')} tx</a>` : '',
    r.ethTx ? `<a href="https://etherscan.io/tx/${esc(r.ethTx)}" target="_blank" rel="noopener" title="Ethereum transaction" aria-label="Ethereum transaction">${mk('eth')} tx</a>` : '',
  ].filter(Boolean).join('');
  return `<li class="mb${r.done ? ' done' : ''}${nx.due ? ' due' : ''}" data-dir="${r.dir}">
    <svg class="tk" aria-hidden="true"><use href="#${esc(a.icon)}"/></svg>
    <div class="mb-m">
      <div class="mb-t"><b class="num">${fmtAmount(r.amount, a.dp, a.dec)} ${esc(a.ticker)}</b>${to}<small>${r.since ? ago(r.since) : ''}</small></div>
      <div class="mb-r" role="img" aria-label="${esc(where)}">${ticks}</div>
      <div class="mb-w"><span>${stepHtml(where)}</span>${live ? `<span class="mb-live">${esc(live)}</span>` : ''}</div>
      ${r.note ? `<p class="mb-n">${esc(r.note)}</p>` : ''}
      <p class="mb-n mb-said" role="status" data-id="${esc(r.id)}"${SAID?.id === r.id ? '' : ' hidden'}>${SAID?.id === r.id ? saidHtml(SAID) : ''}</p>
    </div>
    <div class="mb-a">${act}${links ? `<span class="mb-x">${links}</span>` : ''}</div>
  </li>`;
}

function paintMine() {
  const box = $('#mine');
  box.hidden = ROWS.length === 0;
  const due = ROWS.filter((r) => nxt(r).due).length;
  document.title = `${due ? `(${due}) ` : ''}${TITLE}`;
  if (!ROWS.length) return;
  const rank = (r) => (nxt(r).due ? 0 : r.done || r.back ? 2 : 1);
  ROWS.sort((a, b) => rank(a) - rank(b) || (b.since || 0) - (a.since || 0));
  const mv = $('#mine-mv');
  if (mv) mv.hidden = !ROWS.some((r) => !r.done && !r.back);
  $('#mine-n').textContent = due ? `${due} need${due === 1 ? 's' : ''} you` : `${ROWS.filter((r) => !r.done && !r.back).length || 'none'} under way`;
  $('#mine-l').innerHTML = ROWS.map(rowHtml).join('');
  notifyChanges();
  paintBell();
}

const TITLE = document.title;
const BELL = 'tacit-bridge-notify-v1';
const canBell = () => { try { return 'Notification' in window; } catch { return false; } };
const bellOn = () => { try { return canBell() && localStorage.getItem(BELL) === '1' && Notification.permission === 'granted'; } catch { return false; } };
let SEEN = null;
function notifyChanges() {
  const now = new Map(ROWS.map((r) => [`${r.dir}:${r.id}`, r.done ? 'done' : nxt(r).due ? 'due' : '']));
  if (SEEN && bellOn()) {
    for (const r of ROWS) {
      const k = `${r.dir}:${r.id}`, was = SEEN.get(k), is = now.get(k);
      if (is !== was && (is === 'due' || (is === 'done' && was !== undefined))) ping(r, is);
    }
  }
  SEEN = now;
}
function ping(r, kind) {
  const a = ROUTES[r.asset] || ROUTES.tac, amt = `${fmtAmount(r.amount, a.dp, a.dec)} ${a.ticker}`, due = nxt(r).due;
  try {
    const n = new Notification(kind === 'due' ? `${amt} bridge needs you` : r.paid ? `${amt} was sent` : `${amt} has arrived`, {
      body: kind === 'due' ? `${due}: open the app to finish it.` : r.paid ? 'It is with the address you paid, to claim as a private payment.' : r.dir === 'in' ? 'It is private on Ethereum now.' : 'It is on your Bitcoin address.', tag: `${r.dir}:${r.id}`,
    });
    n.onclick = () => { window.focus(); location.href = r.href; n.close(); };
  } catch { }
}
function paintBell() {
  const b = $('#mine-bell');
  if (!b) return;
  b.hidden = !canBell() || Notification.permission === 'denied';
  const on = bellOn();
  b.setAttribute('aria-pressed', String(on));
  b.textContent = on ? 'Notifying you' : 'Notify me';
}
function wireBell() {
  const b = $('#mine-bell');
  if (!b || !canBell()) return;
  b.addEventListener('click', async () => {
    try {
      if (bellOn()) { localStorage.setItem(BELL, '0'); paintBell(); return; }
      if (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') { paintBell(); return; }
      localStorage.setItem(BELL, '1');
    } catch { }
    paintBell();
  });
}
function paintAge() {
  const t = $('#mine-t');
  if (t && LIVE.at) t.textContent = `checked ${ago(LIVE.at)}`;
}

let SAYAT = null, SAID = null;
const saidHtml = (s) => `${esc(s.text)}${s.front ? ` <a href="${esc(typeof s.front === 'string' ? s.front : '/#bridge')}">Do it on the front page →</a>` : ''}`;
function paintSaid() {
  for (const p of $$('#mine-l .mb-said')) { const on = !!SAID && p.dataset.id === SAID.id; p.hidden = !on; p.innerHTML = on ? saidHtml(SAID) : ''; }
}
function mineSay(text, front = false) {
  if (SAYAT && ROWS.some((r) => r.id === SAYAT)) { SAID = text ? { id: SAYAT, text, front } : null; paintSaid(); return; }
  const el = $('#mine').hidden ? $('#lost-s') : $('#mine-s');
  for (const o of [$('#mine-s'), $('#lost-s')]) if (o && o !== el) { o.hidden = true; o.innerHTML = ''; }
  if (!el) return;
  el.hidden = !text;
  el.innerHTML = text ? `${esc(text)}${front ? ` <a href="${esc(typeof front === 'string' ? front : '/#bridge')}">Do it on the front page →</a>` : ''}` : '';
}
const loadMover = () => (MVP ||= import('/bridge/mover.js?cb=d6736caa').then((m) => {
  const b = $('#mine-mv');
  MV = m.mountMover({ repaint: () => { readMine.sig = null; readMine(); }, say: mineSay,
    onState: (on) => { if (b) { b.setAttribute('aria-pressed', String(on)); b.textContent = on ? 'Moving them on here' : 'Move them on here'; } } });
  return MV;
}).catch((e) => { MVP = null; mineSay(String(e?.message || e).slice(0, 160)); throw e; }));
function wireMove() {
  const b = $('#mine-mv');
  if (!b) return;
  b.addEventListener('click', async () => {
    try { await (await loadMover()).toggle(); } catch { return; }
    readMine.sig = null; readMine();
  });
  $('#lost-a')?.addEventListener('click', async (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault();
    try { const m = await loadMover(); if (!m.running && !(await m.toggle())) return; $('#lost-form').hidden = false; await m.find(true); } catch { }
    readMine.sig = null; readMine();
  });
  $('#lf-go')?.addEventListener('click', async () => {
    const b = $('#lf-go');
    b.disabled = true;
    try { if (await MV?.findOut($('#lf-tx').value, $('#lf-amt').value)) { $('#lf-tx').value = ''; $('#lf-amt').value = ''; } } finally { b.disabled = false; readMine.sig = null; readMine(); }
  });
  $('#mine-l').addEventListener('click', (e) => {
    const a = e.target.closest('[data-mv-act]');
    if (!a || !MV) return;
    const id = a.dataset.id;
    SAYAT = id; SAID = null; mineSay('Working on it…');
    Promise.resolve(MV.press(a.dataset.mvAct, ROWS.find((r) => r.id === id))).finally(() => { if (SAYAT === id) SAYAT = null; });
  });
}

function readMine() {
  let rows = [];
  try { rows = readBridges(localStorage); } catch { rows = []; }
  const sig = JSON.stringify(rows.map((r) => [r.id, r.stage, r.due, r.at, nxt(r).due, r.note, r.checkNote, (r.acts || []).map((x) => x.kind).join()]));
  const changed = sig !== readMine.sig;
  readMine.sig = sig;
  ROWS = rows;
  if (changed) paintMine();
  return changed;
}

function wireSteppers() {
  for (const fig of $$('[data-stepper]')) {
    const steps = $$(`.st-l[data-for="${fig.dataset.for}"] [data-step]`, fig.closest('section'));
    const n = steps.length;
    let at = 0, timer = null, held = false;
    const show = (i) => {
      at = (i + n) % n;
      fig.dataset.at = String(at);
      steps.forEach((s, j) => s.setAttribute('aria-current', j === at ? 'step' : 'false'));
      $$('[data-on]', fig).forEach((g) => g.classList.toggle('on', g.dataset.on.split(' ').includes(String(at))));
      $$('[data-upto]', fig).forEach((g) => g.classList.toggle('on', Number(g.dataset.upto) <= at));
    };
    const play = () => { if (reduce || held || timer) return; timer = setInterval(() => show(at + 1), 2600); };
    const stop = () => { clearInterval(timer); timer = null; };
    steps.forEach((s, j) => {
      s.addEventListener('click', () => { held = true; stop(); show(j); });
      s.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); held = true; stop(); show(j); } });
    });
    show(0);
    new IntersectionObserver((es) => es.forEach((e) => (e.isIntersecting ? play() : stop())), { threshold: 0.35 }).observe(fig);
  }
}

function wireNote() {
  const fig = $('#note-fig');
  if (!fig) return;
  const set = (side) => {
    fig.dataset.side = side;
    $$('[data-side]', fig).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.side === side)));
  };
  $$('button[data-side]', fig).forEach((b) => b.addEventListener('click', () => set(b.dataset.side)));
  set('btc');
  if (!reduce) {
    let t = null;
    new IntersectionObserver((es) => es.forEach((e) => {
      clearInterval(t);
      if (e.isIntersecting) t = setInterval(() => { if (!fig.matches(':hover,:focus-within')) set(fig.dataset.side === 'btc' ? 'eth' : 'btc'); }, 3200);
    }), { threshold: 0.4 }).observe(fig);
  }
}

function wireMoves() {
  const fig = $('#mv'), caps = $('.mvc');
  if (!fig) return;
  const set = (dir) => {
    fig.dataset.dir = dir;
    if (caps) caps.dataset.dir = dir;
    $('#mv-a').setAttribute('href', `#${CHAIN[ends(dir)[0]][0]}`);
    $('#mv-b').setAttribute('href', `#${CHAIN[ends(dir)[1]][0]}`);
    $$('#mv-dir button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.dir === dir)));
  };
  $$('#mv-dir button').forEach((b) => b.addEventListener('click', () => set(b.dataset.dir)));
  set('in');
}

function wireHood() {
  const box = $('#hood');
  if (!box) return;
  const set = (dir) => {
    $$('[data-hood], [data-hood-fig]', box).forEach((e) => { e.hidden = (e.dataset.hood || e.dataset.for) !== dir; });
    $$('#hood-dir button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.dir === dir)));
  };
  $$('#hood-dir button').forEach((b) => b.addEventListener('click', () => set(b.dataset.dir)));
}

function wireChecks() {
  const box = $('#ck');
  if (!box) return;
  const pick = (k) => {
    $$('[data-ck]', box).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ck === k)));
    $$('[data-ckp]', box).forEach((p) => { p.hidden = p.dataset.ckp !== k; });
  };
  box.addEventListener('click', (e) => { const b = e.target.closest('[data-ck]'); if (b) pick(b.dataset.ck); });
  pick($('[data-ck]', box).dataset.ck);
}

function revealOnScroll() {
  const els = $$('.rv');
  if (reduce || !('IntersectionObserver' in window)) { els.forEach((e) => e.classList.add('in')); return; }
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -12% 0px' });
  els.forEach((e) => io.observe(e));
}

function mountLive() {
  const host = $('#live-v');
  if (!host || !('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver((es) => {
    if (!es.some((e) => e.isIntersecting)) return;
    io.disconnect();
    import('/weld/flow/viz.js?cb=8f3533d5').then((m) => m.mountFlow(host, {})).catch(() => { $('#live').hidden = true; });
  }, { rootMargin: '400px' });
  io.observe(host);
}

readHash();
wireTile();
wireTokenPicker();
paintTile();
readMine();
wireSteppers();
wireNote();
wireMoves();
wireHood();
wireChecks();
const centre = () => $$('.fig.big').forEach((f) => { if (f.scrollWidth > f.clientWidth) f.scrollLeft = (f.scrollWidth - f.clientWidth) / 2; });
centre();
addEventListener('resize', centre);
function gateMotion() {
  document.documentElement.classList.add('m');
  const els = $$('.fig, #bt, .pf, #mine'), seen = new Map();
  const apply = (el) => {
    const on = !!seen.get(el) && !document.hidden && !reduce;
    el.dataset.run = on ? '1' : '0';
    for (const s of el.matches('svg') ? [el] : $$('svg', el)) { try { on ? s.unpauseAnimations() : s.pauseAnimations(); } catch { } }
  };
  if (!('IntersectionObserver' in window)) { els.forEach((el) => { seen.set(el, true); apply(el); }); return; }
  const io = new IntersectionObserver((es) => { for (const e of es) { seen.set(e.target, e.isIntersecting); apply(e.target); } }, { rootMargin: '60px' });
  els.forEach((el) => io.observe(el));
  document.addEventListener('visibilitychange', () => els.forEach(apply));
}
gateMotion();
revealOnScroll();
mountLive();

async function tick() {
  readCosts();
  await Promise.all([readProofs().catch(() => {}), readTxs(ROWS)]);
  paintMine();
  paintTile();
  paintAge();
}
wireBell();
wireMove();
tick();
readSupply();
setInterval(() => { if (!document.hidden) tick(); }, 60e3);
addEventListener('storage', (e) => { if (!e.key || /^tacit-(burndep|crossout)-bridge-v1:/.test(e.key)) readMine(); });
setInterval(() => { if (!document.hidden) readMine(); paintAge(); }, 5e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - LIVE.at > 60e3) tick(); });
