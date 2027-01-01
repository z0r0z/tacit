// The Portfolio's NFTs: every one the wallet holds of the collections the shop sells, as its gallery, and what it holds in the shop's vaults (a vault's token, and shares of the pool that token trades in) as
// rows the page lists and counts with the rest. Loaded with the view by front/main.js, which gives it what it needs (`gallery(deps)`) and draws nothing of it itself.
//   · How many of each: asked of the chain inside the page's own read of the wallet's liquidity (loadMarkets, `ask`), so it adds no request, and a wallet with none asks for nothing more.
//   · Which ones they are: one read of our API (GET /nft/holdings?all=1), when the numbers have changed, the last list is ten minutes old, or Refresh is pressed.
//   · Their pictures: as they come into sight, sixteen to an envelope, each kept on this device once seen. zOrgz, names and addresses are drawn here.
// The list names the wallet and the pictures say who holds them, so both go by the private route alone (private-route.js nftFetch), never in the open: when it does not answer, the page says so.
// The last list is kept on this device, as the page keeps the last amounts it saw, so the next visit opens with it.
import { VAULTS, readVaults, priceOf, quoteRemove, E18 } from '/shop/vault-core.js?cb=19adf66c';

// The collections the shop sells (shop/cards.js COLLECTIONS and WIDE, which tests/portfolio-gallery.test.mjs holds these to). `many`: how its button is named here.
export const SETS = [
  { kind: 'zombi', at: '0x000000000000765241e6295cd414deabd647a1a1', many: 'Zombis' },
  { kind: 'zorgz', at: '0x00000000008835cef3e0d2333695f288ee6b63a6', many: 'zOrgz' },
  { kind: 'milady', at: '0x5af0d9827e0c53e4799bb226655a1de152a425a5', many: 'Miladys' },
  { kind: 'aeon', at: '0xc374a204334d4edd4c6a62f0867c752d65e9579c', many: 'AEONs' },
  { kind: 'face', at: '0x000000effdc3c95de4385781007bb89467182050', many: 'FACE' },
  { kind: 'habit', at: '0xcbd7eee922ae52f536ac0589e0f8d768975e5649', many: 'Bad Habits' },
  { kind: 'vanity', at: '0x000000000000b361194cfe6312ee3210d53c15aa', many: 'Addresses' },
  { kind: 'normies', at: '0x9eb6e2025b64f340691e424b7fe7022ffde12438', many: 'Normies' },
  { kind: 'wns', at: '0x0000000000696760e15f265e828db644a0c242eb', many: '.wei names' },
  { kind: 'gns', at: '0x9d51d507bc7264d4fe8ad1cf7fe191933a0a81d6', many: '.gwei names' },
];
const ONE = { zombi: 'Zombi', zorgified: 'Zorgified', zorgz: 'zOrg', milady: 'Milady', aeon: 'AEON', face: 'FACE', habit: 'Bad Habit', normies: 'Normie', vanity: 'Vanity address', wns: '.wei name', gns: '.gwei name' };
const setOf = (kind) => (kind === 'zorgified' ? 'zombi' : kind), place = new Map(SETS.map((s, i) => [s.kind, i]));
const TITLE = { habit: 'Bad Habits', zombi: 'Project Zombi', milady: 'Milady Maker', aeon: 'Project AEON', zorgz: 'zOrgz' };      // (the vaults' collections, by name)
const BALANCE = '0x70a08231', KEEP = 'tacit-nfts-v1', ART = 'tacit-nft-art-v1', FIRST = 12, FRESH = 600e3, SOON = 60 * 86400;

// ── one NFT ──
export const keyOf = (c) => `${c.kind}/${c.tokenId}`, hrefOf = (c) => `/shop/#${setOf(c.kind)}/${c.tokenId}`;
export const titleOf = (c) => c.name || (c.address ? `${c.address.slice(0, 8)}…${c.address.slice(-4)}` : ['vanity', 'wns', 'gns'].includes(c.kind) ? ONE[c.kind] : `${ONE[c.kind]} #${c.kind === 'zorgified' ? BigInt(c.tokenId) - 1000000n : c.tokenId}`);
// The line under its name: a name about to run out before anything else, then the price it is listed at, then how long a name lasts or how rare the NFT is. `hot`: it wants its holder.
export function lineOf(c, { now = Date.now() / 1000, amount = String } = {}) {
  const day = (s) => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  if (c.expires && c.expires - now < SOON) return { t: c.expires > now ? `Ends ${day(c.expires)}` : `Ended ${day(c.expires)}`, hot: true };
  if (c.sale) return { t: `On sale, ${[c.sale.tac && `${amount(BigInt(c.sale.tac))} TAC`, c.sale.eth && `${amount(BigInt(c.sale.eth))} ETH`].filter(Boolean).join(' or ')}` };
  if (c.expires) return { t: `Until ${day(c.expires)}` };
  return c.rank ? { t: `Rank ${c.rank.toLocaleString('en-US')}` } : null;
}
// What the API sends is put into the page's own terms before anything is drawn from it: a kind it knows, an id that is a number, and each part only if it is what it should be.
// `before`: the list shown until now. What a token is called never changes, so one whose name or address did not come this time is called what it was.
export function clean(cards, before = []) {
  const wei = (v) => (typeof v === 'string' && /^\d{1,40}$/.test(v) && BigInt(v) > 0n ? v : null), out = [], had = new Map((before || []).map((c) => [keyOf(c), c]));
  for (const c of Array.isArray(cards) ? cards : []) {
    const kind = String(c?.kind), set = SETS[place.get(setOf(kind))], id = String(c?.tokenId);
    if (!set || !Object.hasOwn(ONE, kind) || !/^\d{1,78}$/.test(id)) continue;
    const tac = wei(c.sale?.tac), eth = wei(c.sale?.eth), named = typeof c.name === 'string' && c.name.length < 260, at = /^0x[0-9a-f]{40}$/i.test(c.address || '');
    const { name, address, expires } = { ...(named || at ? null : had.get(`${kind}/${id}`)), ...(named ? { name: c.name } : {}), ...(at ? { address: c.address } : {}), ...(Number.isSafeInteger(c.expires) && c.expires > 0 && c.expires < 8e12 ? { expires: c.expires } : {}) };
    out.push({ kind, tokenId: id, ...(name ? { name } : {}), ...(address ? { address } : {}), ...(expires ? { expires } : {}), ...(Number.isSafeInteger(c.rank) && c.rank > 0 ? { rank: c.rank } : {}), ...(tac || eth ? { sale: { ...(tac ? { tac } : {}), ...(eth ? { eth } : {}) } } : {}) });
  }
  // by collection, in the shop's order; then the rarest first, a name by its letters and one that could not be read after the others
  return out.sort((a, b) => place.get(setOf(a.kind)) - place.get(setOf(b.kind)) || (a.rank ?? 1e9) - (b.rank ?? 1e9) || !a.name - !b.name || (a.name || '').localeCompare(b.name || '') || (a.tokenId.length - b.tokenId.length || (a.tokenId < b.tokenId ? -1 : 1)));
}
// The first `most` to show: some of every collection, as evenly as they go round, each collection's own first ones and all in the order of the whole
export function firstOf(cards, most) {
  if (cards.length <= most) return cards;
  const left = new Map(), take = new Map();
  for (const c of cards) left.set(setOf(c.kind), (left.get(setOf(c.kind)) || 0) + 1);
  for (let n = 0; n < most;) for (const [k, has] of left) if (n < most && (take.get(k) || 0) < has) { take.set(k, (take.get(k) || 0) + 1); n++; }
  return cards.filter((c) => { const k = setOf(c.kind), t = take.get(k) || 0; take.set(k, t - 1); return t > 0; });
}
// What they come to in dollars at the lowest price each kind has in the shop (`floors`, in wei by kind): null when none of them has one
export function floorOf(cards, floors, px) {
  let sum = null;
  for (const c of cards) {
    const f = floors?.[c.kind], at = [f?.tac && px?.tac ? Number(f.tac) / 1e18 * px.tac : null, f?.eth && px?.eth ? Number(f.eth) / 1e18 * px.eth : null].filter((x) => x > 0);
    if (at.length) sum = (sum ?? 0) + Math.min(...at);
  }
  return sum;
}

// ── the chain ──
const KINDS = Object.keys(VAULTS), POOLED = KINDS.filter((k) => VAULTS[k].pool);
const word = (a) => a.slice(2).toLowerCase().padStart(64, '0'), num = (x) => (/^0x[0-9a-f]{64}/i.test(x || '') ? BigInt(x.slice(0, 66)) : null);
// `pools`: a vault's pool by kind, when a read has found one that vault-core.js does not name
const layout = (pools = {}) => [...SETS.map((s) => ['nft', s.kind, s.at]), ...KINDS.map((k) => ['token', k, VAULTS[k].vault]), ...KINDS.filter((k) => pools[k] || POOLED.includes(k)).map((k) => ['share', k, pools[k] || VAULTS[k].pool])];
export const callsFor = (holders, pools) => holders.flatMap((h) => layout(pools).map(([, , to]) => ({ to, data: BALANCE + word(h) })));
// (with the `pools` its calls were made with) -> { counts: each holder's { kind: how many }, tokens, shares: { kind: what all of them hold } }, null for what was not answered
export function readOf(out, holders, pools) {
  const list = layout(pools), got = { counts: holders.map(() => ({})), tokens: {}, shares: {} };
  holders.forEach((_, h) => list.forEach(([what, kind], i) => {
    const v = num(out[h * list.length + i]);
    if (what === 'nft') got.counts[h][kind] = v === null ? null : Number(v);
    else { const t = what === 'token' ? got.tokens : got.shares; t[kind] = v === null || t[kind] === null ? null : (t[kind] ?? 0n) + v; }
  }));
  return got;
}
// (what is left over when a vault's token or a pool's shares were all moved, less than either is shown to, is not held)
const some = (v) => v > 10n ** 14n;
// The page's rows for what is held in the vaults: a vault's token, worth its pool's price, and shares of that pool, worth their part of both sides in TAC. `vaults`: what readVaults found, by kind.
export function vaultRows({ tokens = {}, shares = {}, vaults = null, failed = false } = {}, px = null) {
  const out = [], face = (k) => `I:${k === 'milady' || k === 'aeon' ? `/shop/pfp-${k}.jpg` : `/lander/vault-${k}.svg`}`;
  for (const k of KINDS) {
    const v = VAULTS[k], pool = vaults?.[k]?.pool, one = pool ? Number(priceOf(pool)) / 1e18 : null, href = `/shop/#${k}/vault`;
    if (some(tokens[k])) out.push({ key: `nfv-${k}`, icon: face(k), label: v.symbol, dec: 18, max: 4, v: tokens[k], usdPer: one != null && px?.tac ? one * px.tac : null, meta: 'public', where: `${TITLE[k]} vault`, href, show: true, acts: [['Open the vault', href]] });
    if (some(shares[k])) {
      const q = pool ? quoteRemove(pool, shares[k]) : null;
      out.push({ key: `publ-nfv-${k}`, icons: [face(k), 'tk-tac'], label: `${v.symbol} / TAC`, kind: 'tac', unit: 'TAC', dec: 18, max: 2, v: q ? q.tac + q.shares * priceOf(pool) / E18 : null, err: !q && (failed || !!vaults), noDelta: true, show: true, href, meta: 'public', where: 'public' });
    }
  }
  return out;
}

const CSS = `
.ppg-nft { margin-top: 28px; }
.ppg-nft[hidden] { display: none; }
.ppg-nft .ppg-lbl h2 { margin: 0 0 4px; color: var(--ink); }
.ppg-nft .ppg-lbl { flex-wrap: wrap; }
.nf-kinds { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 16px; }
.nf-kinds button { min-height: 34px; padding: 4px 12px; font: 500 12.5px/1.2 var(--sans, inherit); color: var(--mute); background: none; border: 1px solid var(--hair); border-radius: 999px; cursor: pointer; }
.nf-kinds button[aria-pressed="true"] { color: var(--ink); border-color: var(--ink); }
.nf-kinds button:focus-visible, .nf a:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.nf-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(132px, 1fr)); gap: 18px 14px; margin: 0; padding: 0; list-style: none; }
.nf a { display: block; color: inherit; text-decoration: none; border-radius: 12px; }
.nf-art { display: grid; place-items: center; box-sizing: border-box; aspect-ratio: 1; overflow: hidden; background: var(--field); border: 1px solid var(--hair); border-radius: 12px; }
.nf-art img { display: block; width: 100%; height: 100%; object-fit: cover; image-rendering: pixelated; animation: nf-in .2s ease-out; }
.nf-art.nm { padding: 10px; font: 500 clamp(11px, calc(210px / var(--n)), 26px)/1.15 var(--sans, inherit); text-align: center; overflow-wrap: anywhere; }
.nf-art.none { color: var(--faint); font: 400 12px/1.3 var(--sans, inherit); text-align: center; }
.nf b, .nf small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--sans, inherit); }
.nf b { margin-top: 8px; font-size: 13px; font-weight: 500; }
.nf small { margin-top: 1px; min-height: 1.4em; font-size: 12px; line-height: 1.4; color: var(--mute); }
.nf small.hot { color: var(--warn); }
.nf-more { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin-top: 18px; }
.nf-more .note { margin: 0; }
@keyframes nf-in { from { opacity: 0; } }
@media (hover: hover) { .nf a:hover .nf-art { border-color: var(--ink); } .nf-kinds button:hover { color: var(--ink); } }
@media (prefers-reduced-motion: reduce) { .nf-art img { animation: none; } }
@media (max-width: 960px) { .ppg-nft { margin-top: 16px; } }
@media (max-width: 520px) { .nf-grid { grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 14px 10px; } }
`;

// deps: { html, fmt, usd (writes dollars), patch (puts a view in an element, keeping what did not change), store, api, many (the page's multicall), px (the prices), soon (draw the page again), and for a test route, art, chain }
export function gallery({ html, fmt, usd, patch, store, api, many, px, soon, route = () => import('/private-route.js').then((m) => m.nftFetch()), wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const fresh = (who, holders = []) => ({ who, holders, held: null, cards: null, floors: {}, at: 0, key: '', busy: false, err: false, short: false, open: false, kind: '', vaults: null, pools: {}, vAt: 0, vBusy: false, vErr: false });
  let G = fresh(''), el = null, seen = null, styled = false;
  const amount = (v) => fmt(v, 18, v >= E18 ? 2 : 4);

  // The wallet whose NFTs these are. Another one starts with what this device kept of it, if it was the last one seen here.
  function sync(holders) {
    const who = holders.join().toLowerCase();
    if (who === G.who) return;
    G = fresh(who, [...holders]);
    const kept = who ? store.get(KEEP) : null;
    if (kept?.who === who) Object.assign(G, { cards: clean(kept.cards), floors: kept.floors || {}, at: Number(kept.at) || 0, key: String(kept.key || '') });
  }
  const total = () => (G.held ? G.held.counts.reduce((n, c) => n + Object.values(c).reduce((a, x) => a + (x || 0), 0), 0) : null);
  const unread = () => !G.held || G.held.counts.some((c) => Object.values(c).includes(null));

  // ── which ones ──
  async function list() {
    const g = G, key = JSON.stringify(g.held.counts), from = g.holders.filter((_, i) => Object.values(g.held.counts[i]).some((n) => n === null || n > 0));
    Object.assign(g, { busy: true, err: false });
    paint();
    try {
      const go = await route();      // (made anew for each try: one that failed leaves the road alone for a minute)
      const got = await Promise.all(from.map(async (a) => {
        const r = await go(`${api}/nft/holdings?owner=${a.toLowerCase()}&all=1`), j = await r.json().catch(() => null);
        if (!r.ok || !j?.ok || !Array.isArray(j.cards)) throw new Error(j?.error || `HTTP ${r.status}`);
        return j;
      }));
      Object.assign(g, { cards: clean(got.flatMap((j) => j.cards), g.cards), floors: Object.assign({}, ...got.map((j) => j.floors)), at: Date.now(), key, short: got.some((j) => j.stale) });
      store.set(KEEP, { who: g.who, at: g.at, key, cards: g.cards.slice(0, 2000), floors: g.floors });
    } catch { g.err = true; }
    g.busy = false;
    if (g === G) paint();
  }
  // what one of the vaults' tokens is worth now, for a wallet that holds some: the vaults' and pools' own answers, read the way the page reads any contract
  async function value() {
    const g = G, kinds = KINDS.filter((k) => some(g.held.tokens[k]) || some(g.held.shares[k]));
    if (!kinds.length || g.vBusy) return;
    g.vBusy = true;
    try {
      const got = await readVaults(many, kinds);
      g.vErr = kinds.some((k) => !got[k]);
      g.vaults = { ...g.vaults, ...Object.fromEntries(Object.entries(got).filter(([, v]) => v)) };
      for (const [k, v] of Object.entries(got)) if (v?.pool) g.pools[k] = v.pool.address;
    } catch { g.vErr = true; }
    g.vBusy = false;
    if (g === G) soon();
  }
  function take(out, holders, pools) {
    sync(holders);
    const got = readOf(out, holders, pools), had = G.held;
    // (a number that did not come this time is the one that came last time)
    if (had) { got.counts.forEach((c, h) => { for (const k in c) c[k] ??= had.counts[h][k]; }); for (const t of ['tokens', 'shares']) for (const k in got[t]) got[t][k] ??= had[t][k] ?? null; }
    G.held = got;
    value();
    const n = total();
    if (!n && !unread()) { if (G.cards?.length) store.set(KEEP, null); Object.assign(G, { cards: [], key: '', err: false }); }
    else if (!G.busy && (G.cards === null || G.err || G.key !== JSON.stringify(got.counts) || Date.now() - G.at > (G.short || n > G.cards.length ? 60e3 : FRESH))) list();
    paint();
  }

  // ── pictures ── `pics`: each one's image, null when it could not be had
  const pics = new Map(), tries = new Map(), line = { quick: [], slow: [] }, running = {}, asking = new Set();
  let box = null;
  const kept = () => (box ||= (globalThis.caches ? caches.open(ART) : Promise.reject(new Error('no cache'))).catch(() => null));
  const show = (k) => { for (const n of el?.querySelectorAll(`[data-art="${k}"]`) || []) fill(n); };
  function fill(n) {
    const src = pics.get(n.dataset.art);
    if (src === undefined) return;
    n.classList.toggle('none', !src);
    if (!src) { n.textContent = 'No picture just now'; return; }
    const img = new Image();
    img.alt = ''; img.decoding = 'async'; img.src = src;
    n.replaceChildren(img);
  }
  const got = (k, src) => { pics.set(k, src); asking.delete(k); show(k); };
  async function want(k) {
    if (pics.has(k)) return show(k);
    if (asking.has(k)) return;
    asking.add(k);
    const c = G.cards?.find((x) => keyOf(x) === k);
    if (!c) { asking.delete(k); return; }
    try {
      if (c.kind === 'zorgz') { const { zorgzSvg } = await import('/prove/invader.js?cb=e8a5ec59'); return got(k, `data:image/svg+xml;base64,${btoa(zorgzSvg(Number(c.tokenId), 256))}`); }
      if (c.kind === 'vanity') { const { vanityArtUrl } = await import('/shop/cards.js?cb=47d18e85'); return got(k, vanityArtUrl(c.address) || null); }
      const was = await (await kept())?.match(`/_nft/${k}`).then((r) => r?.text(), () => null);
      if (was) return got(k, was);
    } catch { return got(k, null); }
    const way = c.kind === 'milady' || c.kind === 'aeon' ? 'slow' : 'quick';      // (theirs come from the collection's own server the first time, so they hold up none of the others)
    line[way].push(k); pump(way);
  }
  async function pump(way) {
    if (running[way]) return;
    running[way] = true;
    await wait(40);                                  // (all that came into sight together are asked together)
    while (line[way].length) {
      const some = line[way].splice(0, 16), again = [];
      let rest = 0;
      const go = await route().catch(() => null);
      await Promise.all(some.map(async (k) => {
        const [kind, id] = k.split('/');
        try {
          const r = await go(`${api}/nft/art?c=${SETS[place.get(setOf(kind))].at}&id=${id}`), j = await r.json().catch(() => null);
          if (r.status === 429) { rest = Math.max(rest, Math.min(30, Number(j?.retryAfter) || 5)); again.push(k); return; }
          if (!j?.ok || !/^data:image\/(svg\+xml|png|gif|webp|jpeg)[;,]/.test(j.image || '')) throw new Error('no picture');
          got(k, j.image);
          kept().then((c) => c?.put(`/_nft/${k}`, new Response(j.image))).catch(() => {});
        } catch { const n = (tries.get(k) || 0) + 1; tries.set(k, n); if (n < 3) again.push(k); else got(k, null); }
      }));
      if (again.length) { line[way].push(...again); await wait(rest ? rest * 1000 : 4000); }
    }
    running[way] = false;
    trim();
  }
  let trimmed = false;
  const trim = async () => { if (trimmed) return; trimmed = true; try { const c = await kept(), ks = (await c?.keys()) || []; if (ks.length > 600) await Promise.all(ks.slice(0, ks.length - 400).map((k) => c.delete(k))); } catch { /* kept as they are */ } };
  const io = 'IntersectionObserver' in globalThis ? new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { io.unobserve(e.target); want(e.target.dataset.art); } }, { rootMargin: '300px 0px' }) : null;

  // ── the card ──
  function view() {
    const n = total(), cards = G.cards || [], held = n || cards.length;
    if (!G.who || (!n && !(cards.length && unread()))) return '';
    const kinds = SETS.map((s) => [s, cards.filter((c) => setOf(c.kind) === s.kind).length]).filter(([, m]) => m), kind = kinds.some(([s]) => s.kind === G.kind) ? G.kind : '';
    const of = kind ? cards.filter((c) => setOf(c.kind) === kind) : cards, shown = G.open ? of : firstOf(of, FIRST), at = floorOf(cards, G.floors, px()), more = n != null && !G.busy && !G.err ? n - cards.length : 0;
    const tile = (c) => {
      const k = keyOf(c), t = titleOf(c), l = lineOf(c, { amount }), word = c.kind === 'wns' || c.kind === 'gns';
      return html`<li class="nf" data-k="${k}"><a href="${hrefOf(c)}">${word ? html`<span class="nf-art nm" style="--n:${Math.max(6, t.length)}" aria-hidden="true">${t}</span>` : html`<span class="nf-art" data-k="art" data-live data-art="${k}"></span>`}<b>${t}</b><small${l?.hot ? html` class="hot"` : ''}>${l?.t || ''}</small></a></li>`;
    };
    const blank = !cards.length && (G.busy || (!G.cards && !G.err)) ? Array.from({ length: Math.min(FIRST, n || 1) }, (_, i) => html`<li class="nf" data-k="w${i}" aria-hidden="true"><span class="nf-art"></span><b><span class="sk" style="--w:8ch"></span></b><small></small></li>`) : [];
    return html`<div class="ppg-lbl"><h2 id="nf-h">NFTs</h2><span>${held.toLocaleString('en-US')}${at >= 0.005 ? html` · about ${usd(at)} at the shop’s lowest prices, not in the total` : ''}</span></div>${
      kinds.length > 1 ? html`<div class="nf-kinds" role="group" aria-label="Collections"><button type="button" data-k="all" data-nf-kind="" aria-pressed="${!kind}">All</button>${kinds.map(([s, m]) => html`<button type="button" data-k="${s.kind}" data-nf-kind="${s.kind}" aria-pressed="${kind === s.kind}">${s.many} ${m}</button>`)}</div>` : ''}${
      shown.length || blank.length ? html`<ul class="nf-grid"${blank.length ? html` aria-busy="true"` : ''}>${shown.map(tile)}${blank}</ul>` : ''}${
      of.length > FIRST || G.err || more > 0 ? html`<div class="nf-more">${of.length > FIRST ? html`<button class="ppg-go" type="button" data-nf-open aria-expanded="${G.open}">${G.open ? 'Show fewer' : `Show all ${of.length.toLocaleString('en-US')}`}</button>` : ''}${
        G.err ? html`<p class="note">${cards.length ? 'Could not check for changes just now.' : 'Could not list them just now.'} <button class="link" type="button" data-nf-again>Try again</button></p>` : more > 0 ? html`<p class="note">${cards.length ? `${more.toLocaleString('en-US')} more ${more === 1 ? 'is' : 'are'}` : more === 1 ? 'It is' : 'They are'} still being listed. <a href="/shop/#yours">See your NFTs in the shop</a></p>` : ''}</div>` : ''}`.s;
  }
  function paint() {
    if (!el?.isConnected) return;
    const v = view();
    if (v === seen) return;
    seen = v;
    el.hidden = !v;
    patch(el, v);
    for (const n of el.querySelectorAll('[data-art]')) if (!n.dataset.on) { n.dataset.on = '1'; if (pics.has(n.dataset.art)) fill(n); else if (io) io.observe(n); else want(n.dataset.art); }
  }
  function press(e) {
    const t = e.target.closest?.('[data-nf-kind],[data-nf-open],[data-nf-again]');
    if (!t) return;
    if ('nfAgain' in t.dataset) { if (!G.busy && G.held) list(); return; }
    if ('nfOpen' in t.dataset) G.open = !G.open; else Object.assign(G, { kind: t.dataset.nfKind, open: false });
    paint();
  }

  return {
    // what to ask of the chain for these wallets, and what to do with the answers
    ask(holders) { sync(holders); const who = [...holders], pools = { ...G.pools }; return { calls: callsFor(who, pools), take: (out) => take(out, who, pools) }; },
    // the page's own rows for what is held in the vaults, and where the read of all this stands for the page's total: 'reading', 'failed' (a vault's price), or null
    rows: (holders) => (G.held && holders.join().toLowerCase() === G.who ? vaultRows({ ...G.held, vaults: G.vaults, failed: G.vErr }, px()) : []),
    state: (holders) => (!G.held || holders.join().toLowerCase() !== G.who ? 'reading' : !KINDS.some((k) => some(G.held.tokens[k]) || some(G.held.shares[k])) ? null : G.vErr ? 'failed' : G.vaults ? null : 'reading'),
    // how many NFTs they hold, as far as the chain has said
    held: (holders) => (G.held && holders.join().toLowerCase() === G.who ? total() : 0),
    // put in its place on the page (`node` is the page's own, and may be another one each time); `holders` is whose page it is now
    draw(node, holders) {
      if (!styled) { styled = true; document.head.append(Object.assign(document.createElement('style'), { textContent: CSS })); }
      if (node !== el) { el = node; seen = null; if (el) el.onclick = press; }
      sync(holders); paint();
    },
    // Refresh: the next read asks for the list again, and for the pictures that could not be had
    again() { G.at = 0; G.err = false; for (const [k, v] of pics) if (!v) { pics.delete(k); tries.delete(k); } for (const n of el?.querySelectorAll('.nf-art.none') || []) { n.classList.remove('none'); n.textContent = ''; if (io) io.observe(n); else want(n.dataset.art); } },
  };
}
