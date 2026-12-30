// What a link to a part of the site shows under a post: a collection's vault (what one NFT costs, its price over a week, the NFTs inside) or one NFT.
// Everything here is read for whoever is looking, from the chain and our own API; nothing comes from the post but which vault or which number.
import { rpc } from '/trade/util.js?cb=d4b2bf29';
import { MULTICALL3, encodeBatch, decodeBatch } from '/trade/batch.js';
import { chartBars, decodeTape, invert, rollup } from '/trade/tape.js?cb=337da1f0';
import { VAULTS, readVaults, tapeData, wordsIn, priceOf } from '/shop/vault-core.js?cb=a49f8be1';
import { AEON, FACE, HABIT, MILADY, NORMIES, ZOMBI, ZORGZ } from '/shop/cards.js?cb=ee9ed34e';
import { NAMES, shopHref } from '/chat/text.js?cb=5d5173cb';
import { t } from '/chat/lang.js?cb=2ae79bc4';

const API = 'https://api.tacit.finance';
const COLLECTIONS = { zombi: ZOMBI, zorgz: ZORGZ, milady: MILADY, aeon: AEON, face: FACE, habit: HABIT, normies: NORMIES };
const SHOWN = 6;
const el = (tag, className = '', text = '') => { const n = document.createElement(tag); if (className) n.className = className; if (text) n.textContent = text; return n; };
const many = async (calls) => (calls.length ? decodeBatch(await rpc('eth_call', [{ to: MULTICALL3, data: encodeBatch(calls) }, 'latest']), calls.length) : []);
const getJson = async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(12000) }); if (!r.ok) throw new Error('unread'); return r.json(); };

// read once and shared by every card that asks, again after `age`; a read that failed is asked again soon
const kept = new Map();
function cached(key, age, read) {
  let v = kept.get(key);
  if (v && Date.now() - v.t < age) return v;
  const next = { t: Date.now(), data: v?.data, p: null };
  next.p = read().then((d) => (next.data = d), (e) => { next.t = Date.now() - age + 15000; throw e; });
  next.p.catch(() => {});
  kept.set(key, next);
  return next;
}
const art = (address, id) => cached('art:' + address + ':' + id, 3600000, async () => {
  const j = await getJson(`${API}/nft/art?c=${address.toLowerCase()}&id=${id}`);
  if (!j?.ok || !/^data:image\/(svg\+xml|png|gif|webp|jpeg)[;,]/.test(j.image)) throw new Error('no picture');
  return j.image;
});
function picture(address, id) {
  const img = el('img'), a = art(address, id);
  img.alt = '#' + id;
  if (a.data) img.src = a.data; else a.p.then((src) => { img.src = src; }, () => img.classList.add('none'));
  return img;
}

const amount = (v) => { const n = Number(v) / 1e18; return n >= 1000 ? Math.round(n).toLocaleString('en-US') : n >= 100 ? n.toFixed(1) : n >= 1 ? n.toFixed(2) : n.toPrecision(3); };

async function readVault(kind) {
  const [all, held] = await Promise.all([
    readVaults(many, [kind]),
    getJson(`${API}/nft/holdings?owner=${VAULTS[kind].vault.toLowerCase()}`).then((j) => (Array.isArray(j?.cards) ? j.cards.filter((c) => /^0x[0-9a-fA-F]{40}$/.test(c.collection) && /^\d{1,9}$/.test(String(c.tokenId))) : null), () => null),
  ]);
  const v = all[kind];
  if (!v) throw new Error('unread');
  // a week of the pool's own record, as [time, price]; a vault with no pool, or one that cannot be read, has no line
  let line = [], whole = false;
  if (v.pool) {
    try {
      const got = await many([300, 14400].map((s) => ({ to: v.pool.address, data: tapeData(s) })));
      const [fine, old] = got.map((x, i) => decodeTape(wordsIn(x), [300, 14400][i]).map((b) => (v.pool.first ? b : invert(b))));
      const bars = chartBars({ fine, coarse: rollup([...old, ...fine.slice(-1)], 14400) }, 14400), now = Date.now() / 1000, since = now - 7 * 86400;
      const before = bars.filter((b) => b.t < since).at(-1);
      whole = !!before;      // (a pool younger than a week is drawn from its first trade, and says so)
      line = bars.filter((b) => b.t >= since).map((b) => [b.t, b.close]);
      if (before) line.unshift([since, before.close]);
      line.push([now, Number(priceOf(v.pool)) / 1e18]);
    } catch { line = []; }
  }
  return { held: v.held, price: v.price, cards: held, line, whole };
}

// time runs across, so a quiet stretch takes its own width
function spark(points) {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
  const prices = points.map((p) => p[1]), lo = Math.min(...prices), hi = Math.max(...prices), from = points[0][0], span = points.at(-1)[0] - from || 1;
  svg.setAttribute('viewBox', '0 0 100 30'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', points.map(([t, v], i) => `${i ? 'L' : 'M'}${((100 * (t - from)) / span).toFixed(2)} ${(hi === lo ? 15 : 28 - (26 * (v - lo)) / (hi - lo)).toFixed(2)}`).join(''));
  svg.append(path);
  return svg;
}

function paintVault(box, kind, d) {
  const n = VAULTS[kind], head = el('div', 'em-head');
  head.append(el('b', '', NAMES[kind] + ' ' + t('vault')), el('span', '', d.price === null ? t('No pool yet') : `1 ${n.one} ≈ ${amount(d.price)} TAC`));
  const parts = [head];
  if (d.line.length > 1) {
    const change = d.line.at(-1)[1] / d.line[0][1] - 1, foot = el('div', 'em-foot');
    foot.append(el('span', '', `${n.symbol} · ${t(d.whole ? '7 days' : 'since its first trade')}`), el('span', change < 0 ? 'down' : 'up', `${change < 0 ? '−' : '+'}${Math.abs(100 * change).toFixed(1)}%`));
    parts.push(spark(d.line), foot);
  }
  if (d.cards?.length) {
    const row = el('div', 'em-nfts');
    row.append(...d.cards.slice(0, SHOWN).map((c) => picture(c.collection, String(c.tokenId))));
    parts.push(row);
  }
  parts.push(el('div', 'em-foot go', `${d.held} ${t('inside')} · ${t('Open vault')} →`));
  box.replaceChildren(...parts);
}

function paintNft(box, kind, id) {
  const words = el('div', 'em-head');
  words.append(el('b', '', `${NAMES[kind]} #${id}`), el('span', '', t('View in the shop') + ' →'));
  box.replaceChildren(picture(COLLECTIONS[kind], id), words);
}

// `e` as text.js embedsOf makes it: { type: 'vault', kind } or { type: 'nft', kind, id }. `grown` is called when the card changes height.
export function card(e, grown = () => {}) {
  const box = el('a', 'embed ' + e.type);
  box.href = shopHref(e); box.target = '_blank'; box.rel = 'noopener';
  if (e.type === 'nft') { paintNft(box, e.kind, e.id); return box; }
  const v = cached('vault:' + e.kind, 60000, () => readVault(e.kind));
  if (v.data) paintVault(box, e.kind, v.data);
  else box.replaceChildren(el('div', 'em-head', NAMES[e.kind] + ' ' + t('vault') + '…'));
  if (!v.data) v.p.then((d) => { paintVault(box, e.kind, d); grown(); }, () => box.replaceChildren(el('div', 'em-head', NAMES[e.kind] + ' ' + t('vault') + ' →')));
  return box;
}
