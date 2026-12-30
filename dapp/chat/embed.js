// What a link to a part of the site shows under a post: a collection's vault (what one NFT costs, its price over a week, the NFTs inside) or one NFT.
// Everything here is read for whoever is looking, from the chain and our own API; nothing comes from the post but which vault or which number.
import { rpc } from '/trade/util.js?cb=d4b2bf29';
import { MULTICALL3, encodeBatch, decodeBatch } from '/trade/batch.js';
import { chartBars, decodeTape, invert, rollup } from '/trade/tape.js?cb=337da1f0';
import { VAULTS, TAC_ETH, readVaults, tapeData, wordsIn, priceOf, poolCalls, poolFrom, ethPerTac } from '/shop/vault-core.js?cb=762f416a';
import { AEON, FACE, HABIT, MILADY, NORMIES, ZOMBI, ZORGZ } from '/shop/cards.js?cb=dc44852d';
import { NAMES, shopHref } from '/chat/text.js?cb=c1bd9980';
import { t } from '/chat/lang.js?cb=483db3c4';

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

// a week of a pool's own record as [time, price], ending at the price now. `flip`: the record prices its first token in its second, and the other way is wanted.
// A pool younger than a week is drawn from its first trade (`whole` false, and the card says so); one whose record cannot be read has no line.
async function week(pool, flip, spot) {
  try {
    const got = await many([300, 14400].map((s) => ({ to: pool, data: tapeData(s) })));
    const [fine, old] = got.map((x, i) => decodeTape(wordsIn(x), [300, 14400][i]).map((b) => (flip ? invert(b) : b)));
    const bars = chartBars({ fine, coarse: rollup([...old, ...fine.slice(-1)], 14400) }, 14400), now = Date.now() / 1000, since = now - 7 * 86400;
    const before = bars.filter((b) => b.t < since).at(-1), line = bars.filter((b) => b.t >= since).map((b) => [b.t, b.close]);
    if (before) line.unshift([since, before.close]);
    line.push([now, spot]);
    return { line, whole: !!before };
  } catch { return { line: [], whole: false }; }
}

// what 1 TAC costs, in ETH from the TAC/ETH pool, and what an ETH is worth in dollars by Chainlink (null if that is more than two hours old)
const ETH_USD = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419';
const tacNow = () => cached('tac', 60000, async () => {
  const got = await many([...poolCalls(TAC_ETH), { to: ETH_USD, data: '0xfeaf968c' }]);
  const pool = poolFrom(TAC_ETH, false, got.slice(0, 8)), round = String(got[8] || '').replace(/^0x/, '');
  if (!pool || pool.r0 <= 0n || pool.r1 <= 0n) throw new Error('unread');
  const at = (i) => Number(BigInt('0x' + (round.slice(64 * i, 64 * (i + 1)) || '0')));
  const eth = Number(ethPerTac(pool)) / 1e18, ethUsd = at(1) > 0 && Date.now() / 1000 - at(3) < 7200 ? at(1) / 1e8 : null;
  return { eth, usd: ethUsd && eth * ethUsd };
});
const dollars = (v) => '$' + (v >= 1000 ? Math.round(v).toLocaleString('en-US') : v >= 1 ? v.toFixed(2) : v.toPrecision(3));

async function readTac() {
  const now = await tacNow().p;
  return { ...now, ...await week(TAC_ETH, true, now.eth) };
}

async function readVault(kind) {
  const [all, held, tac] = await Promise.all([
    readVaults(many, [kind]),
    getJson(`${API}/nft/holdings?owner=${VAULTS[kind].vault.toLowerCase()}`).then((j) => (Array.isArray(j?.cards) ? j.cards.filter((c) => /^0x[0-9a-fA-F]{40}$/.test(c.collection) && /^\d{1,9}$/.test(String(c.tokenId))) : null), () => null),
    tacNow().p.catch(() => null),
  ]);
  const v = all[kind];
  if (!v) throw new Error('unread');
  const past = v.pool ? await week(v.pool.address, !v.pool.first, Number(priceOf(v.pool)) / 1e18) : { line: [], whole: false };
  return { held: v.held, price: v.price, usd: v.price !== null && tac?.usd ? (Number(v.price) / 1e18) * tac.usd : null, cards: held, ...past };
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

// the week's line and how far the price moved over it
function history(d, unit) {
  if (d.line.length < 2) return [];
  const change = d.line.at(-1)[1] / d.line[0][1] - 1, foot = el('div', 'em-foot');
  foot.append(el('span', '', `${unit} · ${t(d.whole ? '7 days' : 'since its first trade')}`), el('span', change < 0 ? 'down' : 'up', `${change < 0 ? '−' : '+'}${Math.abs(100 * change).toFixed(1)}%`));
  return [spark(d.line), foot];
}

function paintTac(box, d) {
  const head = el('div', 'em-head'), eth = d.eth.toPrecision(3) + ' ETH';
  head.append(el('b', '', '$TAC'), el('span', '', d.usd ? `${dollars(d.usd)} · ${eth}` : eth));
  box.replaceChildren(head, ...history(d, t('in ETH')), el('div', 'em-foot go', t('Trade TAC') + ' →'));
}

function paintVault(box, kind, d) {
  const n = VAULTS[kind], head = el('div', 'em-head');
  head.append(el('b', '', NAMES[kind] + ' ' + t('vault')), el('span', '', d.price === null ? t('No pool yet') : `1 ${n.one} ≈ ${amount(d.price)} TAC${d.usd ? ' · ' + dollars(d.usd) : ''}`));
  const parts = [head];
  parts.push(...history(d, n.symbol));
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

// `e` as text.js embedsOf makes it: { type: 'vault', kind }, { type: 'nft', kind, id } or { type: 'tac' }. `grown` is called when the card changes height.
// an X post: its author and words, drawn here as plain text. Nothing is loaded from X until the card is pressed.
const xPosts = new Map();
function paintX(box, e, grown) {
  const link = () => box.replaceChildren(el('div', 'em-head', t('Post on X') + ' ↗'));
  const paint = (p) => {
    const head = el('div', 'em-head'), who = el('b', '', p.name);
    who.append(el('small', '', p.handle ? ' @' + p.handle : ''));
    head.append(who, el('span', '', 'X ↗'));
    const foot = [p.media ? t('Picture or video on X') : '', p.date].filter(Boolean).join(' · ');
    box.replaceChildren(head, ...(p.text ? [el('p', 'em-words', p.text)] : []), ...(foot ? [el('small', 'em-foot', foot)] : []));
  };
  if (xPosts.get(e.id)?.data) return paint(xPosts.get(e.id).data);
  box.replaceChildren(el('div', 'em-head', t('Post on X') + '…'));
  let v = xPosts.get(e.id);
  if (!v) {
    xPosts.set(e.id, v = {});
    v.p = getJson(`${API}/chat/x/${e.id}`).then((d) => (v.data = d), (err) => { xPosts.delete(e.id); throw err; });
  }
  v.p.then((d) => { paint(d); grown(); }, link);
}

export function card(e, grown = () => {}) {
  const box = el('a', 'embed ' + e.type);
  box.href = shopHref(e); box.target = '_blank'; box.rel = 'noopener';
  if (e.type === 'x') { box.rel = 'noopener noreferrer'; paintX(box, e, grown); return box; }
  if (e.type === 'gif') {
    box.rel = 'noopener noreferrer';
    const img = el('img');
    img.alt = 'GIF'; img.onload = () => grown(); img.onerror = () => { box.replaceChildren(el('div', 'em-head', 'GIF ↗')); grown(); };
    img.src = `${API}/chat/gif/${e.id}`;
    box.append(img);
    return box;
  }
  if (e.type === 'nft') { paintNft(box, e.kind, e.id); return box; }
  const [key, title, read, paint] = e.type === 'tac' ? ['tac-card', '$TAC', readTac, paintTac]
    : ['vault:' + e.kind, NAMES[e.kind] + ' ' + t('vault'), () => readVault(e.kind), (b, d) => paintVault(b, e.kind, d)];
  const v = cached(key, 60000, read);
  // what was last read is shown at once, and replaced when a newer reading comes
  if (v.data) paint(box, v.data); else box.replaceChildren(el('div', 'em-head', title + '…'));
  const shown = v.data;
  v.p.then((d) => { if (d !== shown) { paint(box, d); grown(); } }, () => { if (!shown) box.replaceChildren(el('div', 'em-head', title + ' →')); });
  return box;
}
