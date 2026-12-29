// The treasury page: what the protocol holds in TAC, who can move it, what moved lately and what holders voted on. Everything is read in the visitor's browser, from Ethereum
// and from the API's proposals; no wallet is asked for. A figure that cannot be read says so and is never shown as zero. The arithmetic is read.js's.
import { rpc, ethCall, api, grp } from '/trade/util.js?cb=d4b2bf29';
import { ETH_NODES, ETH_LOG_NODES, ETH_ARCHIVE_NODES, batchSize } from '/eth-nodes.js';
import { weiTag, watchWeiNames } from '/wei-names.js?cb=5c01b5fc';
import * as R from '/treasury/read.js?cb=b9b82820';

const PRECISION_POOL = '0x0155358241411dB868BA714aE7c83A27087e3D6E', WNS = '0x0000000000696760E15f265e828DB644A0c242EB';       // the pool: evm-trade-venues.js
const ETH_USD = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419', BTC_USD = '0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = (a) => a.replace(/^0x/, '').toLowerCase().padStart(64, '0'), hex = (n) => '0x' + n.toString(16);
const balanceOf = (a) => '0x70a08231' + pad(a);

const $ = (s) => document.querySelector(s);
const add = (e, attrs, kids) => {
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v);
  for (const kid of kids.flat(3)) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return e;
};
const h = (tag, attrs, ...kids) => add(document.createElement(tag), attrs, kids);
const s = (tag, attrs, ...kids) => add(document.createElementNS('http://www.w3.org/2000/svg', tag), attrs, kids);
const mount = (el, ...kids) => el.replaceChildren(...kids.flat(3).filter((x) => x != null && x !== false));
const link = (path, text) => h('a', { href: `https://etherscan.io/${path}`, target: '_blank', rel: 'noopener' }, text);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const whole = (x) => grp(Math.round(x), 0), fixed = (x) => Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd = (x) => (x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1000 ? `$${whole(x)}` : `$${fixed(x)}`);
const share = (x) => `${(x / R.SUPPLY * 100).toFixed(2)}%`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (t, year = false) => { const d = new Date(t * 1000); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${year ? ` ${d.getUTCFullYear()}` : ''}`; };
const clock = (t) => new Date(t * 1000).toISOString().slice(11, 16);
const NONE = 'Unavailable', gone = () => h('span', { class: 'mute' }, NONE);
const table = (cls, heads, rows, foot) => h('table', { class: cls },
  h('thead', {}, h('tr', {}, heads.map(([t, r]) => h('th', { scope: 'col', class: r ? 'r' : null }, t)))),
  h('tbody', {}, rows), foot ? h('tfoot', {}, foot) : null);
// on a phone each row is a block, and a cell carries its column's name
const stack = (t) => { const heads = [...t.querySelectorAll('thead th')].map((e) => e.textContent); for (const tr of t.querySelectorAll('tbody tr, tfoot tr')) [...tr.children].forEach((c, i) => c.dataset.l = heads[i] || ''); t.classList.add('stack'); return t; };
const scroll = (label, t) => h('div', { class: 'scroll', role: 'region', 'aria-label': label, tabindex: '0' }, t);

// a section whose later read fails keeps what it had and says when that was
const ready = (el) => { el.dataset.ready = Math.floor(Date.now() / 1000); };
const late = (el) => { el.querySelector('.late')?.remove(); el.append(h('p', { class: 'note late', role: 'status' }, `Last read ${day(el.dataset.ready)}, ${clock(el.dataset.ready)} UTC. It has not updated since.`)); return false; };

const D = { block: null, readAt: null, stale: false, tac: {}, tokens: [], perEth: null, ethUsd: null, btcUsd: null, at: {}, named: false, history: null, historyFailed: false };
const maybe = (p) => p.then((x) => x, () => null);
const call = (to, data) => maybe(ethCall(to, data)).then((x) => (typeof x === 'string' && x.length > 2 ? x : null));
const blockOf = async (tag) => { const b = await rpc('eth_getBlockByNumber', [tag, false]); return { number: Number(b.number), time: Number(b.timestamp) }; };
const reserve = () => (D.tac.ops == null ? null : D.tac.ops + R.bridgeAt(Infinity));

// ── balances and the price ──
// a read that fails keeps the last figure it had, and the page says when that was
async function readBalances() {
  const [block, ops, airdrop, p1, p2, eth, ...rest] = await Promise.all([maybe(blockOf('latest')), ...[R.OPS, R.AIRDROP, R.POINTS_1, R.POINTS_2].map((a) => call(R.TAC, balanceOf(a))),
    maybe(rpc('eth_getBalance', [R.OPS, 'latest'])), ...R.TOKENS.filter((t) => t.address).map((t) => call(t.address, balanceOf(R.OPS)))]);
  const got = [eth, ...rest], time = block?.time || Math.floor(Date.now() / 1000);
  for (const [k, v] of Object.entries({ ops, airdrop, p1, p2 })) if (v) { D.tac[k] = R.units(v); D.at[k] = time; }
  D.tokens = R.TOKENS.map((t, i) => { if (got[i]) D.at[t.symbol] = time; return { ...t, amount: got[i] ? R.units(got[i], t.dec) : D.tokens[i]?.amount ?? null }; });
  D.tried = true;
  D.stale = [ops, airdrop, p1, p2, ...got].some((x) => !x);
  // the time the page gives is the oldest among the figures it shows
  const times = ['ops', 'airdrop', 'p1', 'p2', ...R.TOKENS.map((t) => t.symbol)].flatMap((k) => (D.at[k] ? [D.at[k]] : []));
  D.readAt = times.length ? Math.min(...times) : null;
  paintBalances();
}
// Each of the three figures is kept for ten minutes after it was last read, then dropped, so no price is shown that rests on an older one.
const KEEP_PRICE = 600;
async function readPrice() {
  const [root, e, b] = await Promise.all([call(PRECISION_POOL, '0x2af1f249'), call(ETH_USD, '0xfeaf968c'), call(BTC_USD, '0xfeaf968c')]), now = Date.now() / 1000;
  D.priceTried = true;
  for (const [k, answer, read] of [['perEth', root, R.tacPerEth], ['ethUsd', e, (x) => R.feedUsd(x, now)], ['btcUsd', b, (x) => R.feedUsd(x, now)]]) if (answer) { D[k] = read(answer); D.at[k] = now; }
  D.priceKept = !root || !e;
  paintBalances();
}
const rate = (k) => (Date.now() / 1000 - (D.at[k] || 0) <= KEEP_PRICE ? D[k] : null);
const tacUsd = () => (rate('perEth') && rate('ethUsd') ? rate('ethUsd') / rate('perEth') : null);

function paintBalances() {
  const r = reserve(), px = tacUsd();
  mount($('#stamp'), D.readAt ? ['Balances read', h('br'), `${day(D.readAt, true)}, ${clock(D.readAt)} UTC${D.stale ? ', some not updating' : ''}`] : D.stale ? 'Ethereum could not be read' : 'Reading Ethereum…');
  mount($('#reserve'), r == null ? (D.stale ? NONE : '…') : whole(r), r == null ? null : h('small', {}, ' TAC'));
  mount($('#reserve-note'), r == null ? null : `${(r / R.SUPPLY * 100).toFixed(1)}% of the ${whole(R.SUPPLY)} TAC supply. `, 'Main address: ', link(`address/${R.OPS}`, D.named ? R.OPS_NAME : short(R.OPS)));
  mount($('#value'), r != null && px ? usd(r * px) : D.priceTried ? NONE : '…');
  mount($('#value-note'), px ? `$${px.toFixed(px < 1 ? 3 : 2)} per TAC, the Ethereum price on ` : 'The Ethereum price on ', h('a', { href: '/trade/tac/' }, 'Tacit’s TAC page'), `${px && D.priceKept ? `, read at ${clock(Math.min(D.at.perEth, D.at.ethUsd))} UTC` : ''}. A sale would raise a different amount.`);

  const rows = R.tokenRows(D.tokens, { ethUsd: rate('ethUsd'), btcUsd: rate('btcUsd') }), unread = D.tokens.filter((t) => t.amount == null);
  mount($('#tokens'), !D.tokens.length ? h('p', { class: 'mute' }, 'Loading…') : !rows.length && unread.length ? h('p', { class: 'mute' }, NONE) : table('t', [['Token'], ['Amount', 1], ['Value', 1]],
    rows.map((t) => h('tr', {}, h('th', { scope: 'row' }, t.symbol), h('td', { class: 'r' }, t.amount >= 1 ? fixed(t.amount) : t.amount.toFixed(4)), h('td', { class: 'r' }, t.usd == null ? h('span', { class: 'mute' }, 'No price') : usd(t.usd))))));
  const others = rows.reduce((a, t) => a + (t.usd || 0), 0), part = r != null && px && !unread.length && rows.every((t) => t.usd != null) ? others / (others + r * px) : null;
  $('#tokens-note').textContent = `${part == null ? '' : part < 0.001 ? 'Under 0.1% of treasury value combined. ' : `${(part * 100).toFixed(1)}% of treasury value combined. `}Tacit tokens are valued at their target: tacUSD and TACD at $1, tacBTC as BTC, TACE as ETH. Only these five are read: any other token or NFT at the address is not listed.${unread.length ? ` Could not read ${unread.map((t) => t.symbol).join(', ')}.` : ''}`;
  paintPlaces(); paintHistory();
}

// ── where it is ──
function paintPlaces() {
  const t = D.tac, bridge = R.bridgeAt(Infinity);
  const places = [
    { c: 'a', name: 'Treasury multisig', at: R.OPS, wei: D.named ? R.OPS_NAME : null, net: 'Ethereum', tac: t.ops, note: 'Covered by the reserve policy' },
    { c: 'b', name: 'Fast bridge', at: null, net: 'Bitcoin', tac: bridge, note: 'Funded in November 2026' },
    { sum: 'Treasury reserve', tac: reserve() },
    { c: 'c', name: 'Unclaimed airdrop', at: R.AIRDROP, net: 'Ethereum', tac: t.airdrop, note: t.airdrop === 0 ? 'Claims closed 20 Dec 2026. The contract is empty.' : 'Claims closed 20 Dec 2026. Holders voted on 9 Dec 2026 to move it to the reserve, to replace TAC the treasury uses to take in stuck TAC.' + (t.airdrop > 0 ? ' It has not moved yet.' : '') },
    { c: 'd', name: 'Points rewards, season 1', at: R.POINTS_1, net: 'Ethereum', tac: t.p1, note: 'Held for reward claims' },
    { c: 'd', name: 'Points rewards, season 2', at: R.POINTS_2, net: 'Ethereum', tac: t.p2, note: 'Held for reward claims' },
  ];
  const real = places.filter((p) => !p.sum), known = real.every((p) => p.tac != null), total = known ? real.reduce((a, p) => a + p.tac, 0) : null;
  const bar = $('#bar');
  bar.hidden = !known;
  if (known) {
    bar.setAttribute('aria-label', real.map((p) => `${p.name} ${(p.tac / total * 100).toFixed(1)} percent`).join(', '));
    mount(bar, real.filter((p) => p.tac > 0).map((p) => h('i', { class: `k-${p.c}`, style: `flex-grow:${p.tac}` })));
  }
  const n = (x) => h('td', { class: 'r' }, x == null ? (D.tried ? gone() : '…') : whole(x)), pc = (x) => h('td', { class: 'r' }, x == null ? '' : share(x));
  mount($('#places'), scroll('Where the TAC is held', stack(table('t places', [['Location'], ['Network'], ['TAC', 1], ['Of supply', 1], ['Status']],
    places.map((p) => (p.sum ? h('tr', { class: 'sum' }, h('th', { scope: 'row' }, p.sum), h('td'), n(p.tac), pc(p.tac), h('td'))
      : h('tr', {}, h('th', { scope: 'row' }, h('div', { class: 'loc' }, h('i', { class: `sq k-${p.c}` }), h('div', {}, p.name, p.wei ? h('b', {}, p.wei) : null, p.at ? h('span', {}, link(`address/${p.at}`, p.at)) : h('span', {}, 'Bitcoin address not published')))),
        h('td', {}, p.net), n(p.tac), pc(p.tac), h('td', {}, p.note)))),
    h('tr', {}, h('th', { scope: 'row' }, 'Total with airdrop and rewards'), h('td'), n(total), pc(total), h('td'))))));
}

// ── who controls it ──
async function readControl() {
  const [owners, threshold, delay, at] = await Promise.all([call(R.OPS, '0xa0e67e2b'), call(R.OPS, '0x42cde4e8'), call(R.OPS, '0x6a42b8f8'), call(WNS, '0x4f896d4f' + R.OPS_NODE)]);
  // the name is shown only while it leads to the multisig
  D.named = !!at && R.wordAt(at, 0) === BigInt(R.OPS);
  const list = owners ? R.ownersIn(owners) : [], need = threshold ? Number(R.wordAt(threshold, 0)) : null, secs = delay ? Number(R.wordAt(delay, 0)) : null;
  const wait = !secs ? '' : secs % 3600 ? `${Math.round(secs / 60)} minutes` : secs === 3600 ? '1 hour' : `${secs / 3600} hours`;
  if ((!list.length || !need) && $('#control').dataset.ready) return late($('#control'));
  mount($('#control'), !list.length || !need ? h('p', { class: 'mute' }, 'The signers could not be read. Try again in a moment.') : [
    h('p', {}, `For ${D.named ? R.OPS_NAME : short(R.OPS)}, `, h('b', {}, `${need} of ${list.length} signers`), ` must approve a transaction${wait ? `, which can run after ${wait}. If all ${list.length} sign, it runs at once` : ''}.${secs == null ? ' The waiting time could not be read.' : ''}`),
    h('ul', { class: 'signers' }, list.map((a) => { const n = document.createElement('template'); n.innerHTML = weiTag(a, '', { both: true }); return h('li', {}, link(`address/${a}`, short(a)), h('span', {}, n.content)); }))]);
  if (list.length && need) ready($('#control'));
  paintBalances();
  return list.length > 0 && need > 0 && secs != null && !!at;
}

// ── the balance over time ──
// Twenty past balances go to our own node in one request; a point it does not answer is asked of the archive nodes alone.
async function balancesAt(blocks) {
  const out = new Array(blocks.length).fill(null), node = ETH_NODES[0], size = batchSize(node) || 20;
  await Promise.all(Array.from({ length: Math.ceil(blocks.length / size) }, async (_, k) => {
    const part = blocks.slice(k * size, (k + 1) * size);
    try {
      const r = await fetch(node, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15e3),
        body: JSON.stringify(part.map((b, i) => ({ jsonrpc: '2.0', id: i, method: 'eth_call', params: [{ to: R.TAC, data: balanceOf(R.OPS) }, hex(b)] }))) });
      for (const x of await r.json()) if (typeof x.result === 'string' && x.result.length > 2) out[k * size + x.id] = R.units(x.result);
    } catch { /* asked again below */ }
  }));
  const missed = out.flatMap((v, i) => (v == null ? [i] : []));
  // our node keeps about 90 days of past balances; anything older comes from the archive nodes, four at a time
  const ask = R.spread(missed, 25);
  await Promise.all([0, 1, 2, 3].map(async (k) => { for (let j = k; j < ask.length; j += 4) { const v = await maybe(rpc('eth_call', [{ to: R.TAC, data: balanceOf(R.OPS) }, hex(blocks[ask[j]])], ETH_ARCHIVE_NODES)); if (typeof v === 'string' && v.length > 2) out[ask[j]] = R.units(v); } }));
  return out;
}
async function readHistory() {
  try {
    const now = await blockOf('latest'), first = await blockOf(hex(now.number - Math.round((now.time - R.HISTORY_FROM) / 12)));
    const times = R.historyTimes(R.HISTORY_FROM, now.time), blocks = times.map((t) => R.blockAt(t, first, now)), got = await balancesAt(blocks);
    const pts = times.flatMap((t, i) => (got[i] == null ? [] : [{ t, tac: got[i] + R.bridgeAt(blocks[i]) }]));
    if (!R.drawable(pts, times)) throw new Error('too few points');
    D.history = pts; D.historyFailed = false;
  } catch { D.historyFailed = true; }
  paintHistory();
  return !D.historyFailed;
}
let drawn = '', picked = null;
function paintHistory() {
  const el = $('#chart'), r = reserve();
  if (!D.history) { if (D.historyFailed) mount(el, h('p', { class: 'mute' }, 'Past balances could not be read. Try again in a moment.')); return; }
  const pts = r != null && D.readAt ? [...D.history, { t: D.readAt, tac: r, now: !D.stale }] : D.history, key = `${pts.length}:${Math.floor(pts[pts.length - 1].t / 3600)}:${Math.round(pts[pts.length - 1].tac)}:${D.stale}`;
  if (key === drawn) return;
  drawn = key;
  const W = 640, H = 244, X0 = 48, X1 = 632, Y0 = 216, Y1 = 20, a = pts[0].t, b = pts[pts.length - 1].t, high = Math.max(...pts.map((p) => p.tac));
  const step = [1e5, 2e5, 5e5, 1e6, 2e6, 5e6].find((x) => high / x <= 4) || 1e7, top = Math.ceil(high / step) * step;
  const x = (t) => X0 + (X1 - X0) * (t - a) / (b - a), y = (v) => Y0 - (Y0 - Y1) * v / top;
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.tac).toFixed(1)}`).join(' ');
  const months = []; for (let d = new Date(a * 1000); d.getTime() / 1000 < b; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) months.push(d.getTime() / 1000);
  const every = Math.ceil(months.length / 6), ticks = months.filter((t, i) => i % every === 0 && x(t) < X1 - 80);
  const guide = s('path', { class: 'guide', d: '' }), dot = s('circle', { r: 4.5, class: 'dot' });
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: '0', 'aria-label': `Line chart of the treasury reserve. ${day(a, true)}: ${whole(pts[0].tac)} TAC. ${day(b, true)}: ${whole(pts[pts.length - 1].tac)} TAC.` },
    Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).map((v) => [s('path', { class: v ? 'grid' : 'base', d: `M${X0} ${y(v)} L${X1} ${y(v)}` }), s('text', { x: X0 - 8, y: y(v) + 4, 'text-anchor': 'end' }, v ? `${(v / 1e6).toFixed(1)}M` : '0')]),
    ticks.map((t) => s('text', { x: x(t), y: 236, 'text-anchor': t === a ? 'start' : 'middle' }, day(t))), s('text', { x: X1, y: 236, 'text-anchor': 'end' }, day(b)),
    s('path', { class: 'area', d: `${line} L${X1} ${Y0} L${X0} ${Y0} Z` }), s('path', { class: 'line', d: line }), guide, dot);
  const show = (i) => {
    picked = i;
    const p = pts[i ?? pts.length - 1];
    dot.setAttribute('cx', x(p.t)); dot.setAttribute('cy', y(p.tac)); guide.setAttribute('d', i == null ? '' : `M${x(p.t)} ${Y1} L${x(p.t)} ${Y0}`);
    mount($('#at'), `${p.now ? 'Now' : i == null && r != null ? `${day(p.t)}, ${clock(p.t)} UTC` : day(p.t)} `, h('b', {}, `${whole(p.tac)} TAC`));
  };
  svg.addEventListener('pointermove', (e) => { const r2 = svg.getBoundingClientRect(), px = (e.clientX - r2.left) / r2.width * W; let k = 0; pts.forEach((p, i) => { if (Math.abs(x(p.t) - px) < Math.abs(x(pts[k].t) - px)) k = i; }); show(k); });
  svg.addEventListener('pointerleave', () => show(null));
  svg.addEventListener('blur', () => show(null));
  svg.addEventListener('keydown', (e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); show(Math.max(0, Math.min(pts.length - 1, (picked ?? pts.length - 1) + d))); } });
  mount(el, svg); show(null);
}

// ── TAC in and out ──
// Read when the section comes into view: about thirty log reads the first time. A range of blocks that has ended is kept in this browser, so a later visit reads only what is new.
const KEEP = 'tacit-treasury-logs-v1', SETTLED = 100;
const kept = () => { try { return JSON.parse(localStorage.getItem(KEEP)) || {}; } catch { return {}; } };
async function readFlows() {
  const el = $('#flows'), store = kept(), rows = [], keep = {};
  let failed = false;
  const save = (x) => { try { localStorage.setItem(KEEP, JSON.stringify(x)); } catch { /* private window: read again next time */ } };
  try {
    const now = await blockOf('latest'), since = now.time - R.WINDOW_DAYS * 86400, first = await blockOf(hex(now.number - Math.round((now.time - since) / 12) - 1000));
    const jobs = R.chunksOf(first.number, now.number).flatMap((c) => [false, true].map((out) => ({ ...c, out, key: `${c.i}${out ? 'o' : 'i'}` })));
    let done = 0, next = 0;
    const work = async () => {
      while (next < jobs.length && !failed) {
        const j = jobs[next++];
        let got = store[j.key];
        if (!R.keptOk(got, j)) {
          const logs = await rpc('eth_getLogs', [{ address: R.TAC, topics: j.out ? [TRANSFER, '0x' + pad(R.OPS)] : [TRANSFER, null, '0x' + pad(R.OPS)], fromBlock: hex(j.from), toBlock: hex(j.to) }], ETH_LOG_NODES);
          if (!Array.isArray(logs)) throw new Error('no logs');
          if (failed) return;
          got = logs.map((l) => [Number(l.blockNumber), '0x' + l.topics[j.out ? 2 : 1].slice(-40), BigInt(l.data).toString(), l.transactionHash]);
        }
        if (j.whole && j.to < now.number - SETTLED) keep[j.key] = got;
        for (const [block, other, wei, tx] of got) rows.push({ out: j.out, block, other, wei, tx, time: R.timeAt(block, first, now) });
        done++;
        if (!el.dataset.ready) mount(el, h('p', { class: 'mute' }, `Reading 30 days of transfers: ${Math.round(done / jobs.length * 100)}%`));
      }
    };
    await Promise.all([work(), work()]);
    save(keep);
    paintFlows(R.flows(rows, since), since, now.time); ready(el);
  } catch { failed = true; save({ ...store, ...keep }); if (el.dataset.ready) late(el); else mount(el, h('p', { class: 'mute' }, 'Transfers could not be read. '), h('button', { class: 'linkbtn', type: 'button', id: 'flows-again' }, 'Try again')); $('#flows-again')?.addEventListener('click', () => { mount(el, h('p', { class: 'mute' }, 'Loading…')); readFlows(); }); }
}
function paintFlows(f, since, now) {
  const stat = (k, v, n) => h('div', {}, h('p', { class: 'mute' }, k), h('p', { class: 'fig' }, v), h('p', { class: 'note' }, n));
  const signed = (x) => `${x < 0 ? '−' : x > 0 ? '+' : ''}${whole(Math.abs(x))}`, count = (n) => `${n} ${n === 1 ? 'transfer' : 'transfers'}`;
  $('#flows-when').textContent = `Last ${R.WINDOW_DAYS} days, ${day(since)} to ${day(now, true)}`;
  mount($('#flows'),
    h('div', { class: 'stats' }, stat('TAC in', signed(f.in), count(f.countIn)), stat('TAC out', signed(-f.out), count(f.countOut)), stat('Net change', signed(f.net), `TAC over ${R.WINDOW_DAYS} days`)),
    h('h3', {}, `Transfers of ${whole(R.BIG)} TAC or more, newest first`),
    f.big.length ? scroll('Large transfers', table('t', [['Date'], ['From or to'], ['TAC', 1], ['Transaction', 1]], f.big.map((r) => h('tr', {}, h('th', { scope: 'row' }, day(r.time)),
      h('td', {}, r.out ? 'To ' : 'From ', link(`address/${r.other}`, R.labelOf(r.other) || short(r.other)), R.labelOf(r.other) ? null : ', no label'), h('td', { class: 'r' }, `${r.out ? '−' : '+'}${whole(R.units(r.wei))}`), h('td', { class: 'r' }, link(`tx/${r.tx}`, short(r.tx))))))) : h('p', { class: 'mute' }, 'None in this period.'),
    h('h3', {}, 'Smaller transfers, grouped by source'),
    f.small.length ? scroll('Smaller transfers', table('t', [['Source'], ['TAC', 1], ['Transfers', 1]], f.small.map((g) => h('tr', {}, h('th', { scope: 'row' }, `${g.out ? 'To' : 'From'} ${g.label || `${g.addresses} other ${g.addresses === 1 ? 'address' : 'addresses'}`}`),
      h('td', { class: 'r' }, `${g.out ? '−' : '+'}${fixed(g.tac)}`), h('td', { class: 'r' }, g.count))))) : h('p', { class: 'mute' }, 'None in this period.'),
    h('p', { class: 'note' }, 'TAC only. Other tokens and ETH are not included. ', link(`token/${R.TAC}?a=${R.OPS}`, 'See all history')));
}

// ── votes ──
async function readVotes() {
  const j = await maybe(api('/governance/proposals?network=mainnet')), el = $('#votes');
  if (!Array.isArray(j?.proposals)) { if (el.dataset.ready) late(el); else mount(el, h('p', { class: 'mute' }, 'Votes could not be read. Try again in a moment.')); return; }
  ready(el);
  const rows = R.voteRows(j.proposals), n = (x) => h('td', { class: 'r' }, x == null ? '–' : whole(x));
  mount(el, rows.length ? scroll('Treasury votes', stack(table('t votes', [['Proposal'], ['Ends'], ['Yes', 1], ['No', 1], ['Abstain', 1], ['Quorum', 1], ['Result']],
    rows.map((v) => h('tr', {}, h('th', { scope: 'row' }, v.title), h('td', {}, day(v.ends)), n(v.yes), n(v.no), n(v.abstain), v.quorum ? n(v.quorum) : h('td', { class: 'r' }, 'None'), h('td', {}, h('b', {}, v.result))))))) : h('p', { class: 'mute' }, 'No treasury votes yet.'));
}

// ── when ──
const every = (ms, fn) => { let missed = false; const go = () => { missed = false; maybe(Promise.resolve().then(fn)); }; go(); setInterval(() => { if (document.hidden) missed = true; else go(); }, ms); document.addEventListener('visibilitychange', () => { if (!document.hidden && missed) go(); }); };
watchWeiNames();
every(30e3, readBalances); every(60e3, readPrice); every(300e3, readVotes);
// the signers, the name and past balances are read again now and then, and sooner after a read that failed (30 seconds, then twice as long each time, up to ten minutes)
const until = async (ms, fn, wait = 30e3) => {
  const hidden = document.hidden, ok = !hidden && await maybe(fn());
  setTimeout(() => until(ms, fn, ok || hidden ? 30e3 : Math.min(wait * 2, 600e3)), ok ? ms : wait);
};
until(600e3, readControl); until(3600e3, readHistory);
const seen = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { seen.disconnect(); every(300e3, readFlows); } }, { rootMargin: '200px' });
seen.observe($('#flows'));
