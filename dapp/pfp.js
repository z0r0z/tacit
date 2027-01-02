// Profile pictures: the Zombi, Zorgified Zombi or zOrg a wallet has chosen as its face, shown where the dapp shows an address (the wallet chip, governance, the
// prover board, Praxis, the fast-bridge board). A page asks for all the addresses it is about to draw in one go (`ensurePfps`), draws the usual default at once and
// swaps a picture in when it arrives (`onPfp`), so nothing waits on it. What is kept here is only which card an address chose: the server (worker/src/profile-pfp.js)
// has checked the wallet signed for it and holds the card, and checks again each time it answers. A zOrg is drawn right here (prove/invader.js, as its contract draws it);
// a Zombi or Zorgified Zombi's picture is read once from its own contract by the server, kept in this browser and never fetched twice.
// The faces on a board are the same for everyone who looks at it, and are asked for in the open. What is asked or saved for the account connected here says who is asking, so that goes by the
// private route alone (own-nfts.js): a read of its own address, the picture it chose, and the choice when it is made.
import { zorgzSvg } from '/prove/invader.js?cb=e8a5ec59';

const API = 'https://api.tacit.finance';
const ZORGZ = '0x00000000008835cef3e0d2333695f288ee6b63a6';
const LS = 'tacit-pfp-v1', LS_ART = 'tacit-pfp-art-v1', LS_TOKEN = 'tacit-pfp-token:', TTL = 10 * 60e3, ART_CAP = 400000;
const lc = (s) => String(s || '').toLowerCase();
const own = () => import('/own-nfts.js?cb=61bcd2db');
// (the connected account's own face waits for the page's first work to be over: the one it had is drawn at once)
const idle = () => new Promise((r) => { if (globalThis.requestIdleCallback) requestIdleCallback(r, { timeout: 2500 }); else setTimeout(r, 300); });
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a));
const readJson = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const writeJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage is a convenience */ } };

// One state for the whole page, kept on the window: the picker (pfp-ui.js) and a page's own import may load this file under two URLs, and must still share it.
const S = (globalThis.__tacitPfp ||= { known: new Map(Object.entries(readJson(LS, {}))), art: new Map(Object.entries(readJson(LS_ART, {}))), wanting: new Set(), listeners: new Set(), flushing: null, watching: false });
const { known, art, wanting, listeners } = S;   // known: address -> { c, id, t } | { none: true, t };  art: `${c}:${id}` -> image data URL

const emit = () => listeners.forEach((f) => { try { f(); } catch { /* a listener must not break the others */ } });
const persist = () => { const o = {}; for (const [k, v] of known) o[k] = v; writeJson(LS, o); };
function keepArt(key, image) {
  art.set(key, image);
  let total = 0; for (const v of art.values()) total += v.length;
  while (total > ART_CAP && art.size > 1) { const first = art.keys().next().value; total -= art.get(first).length; art.delete(first); }
  const o = {}; for (const [k, v] of art) o[k] = v; writeJson(LS_ART, o);
}
const okImage = (s) => typeof s === 'string' && /^data:image\/(svg\+xml|png|gif|webp)[;,]/.test(s);

// The same text the server rebuilds and checks the signature against (worker/src/profile-pfp.js pfpMessage; tests/profile-pfp.test.mjs keeps them equal).
export function pfpMessage(owner, pic, at) {
  return `Tacit profile picture\n\nAddress: ${lc(owner)}\nPicture: ${pic ? `${lc(pic.c)} #${pic.id}` : 'none'}\nTime: ${at}\n\nSigning costs nothing and sends no transaction. It only sets this picture.`;
}

// the picture an address chose, as an image data URL, or null (a page draws its own default then)
export function pfpSrc(address) {
  const v = known.get(lc(address));
  if (!v || v.none) return null;
  if (lc(v.c) === ZORGZ) { try { return `data:image/svg+xml;base64,${btoa(zorgzSvg(Number(v.id), 128))}`; } catch { return null; } }
  return art.get(`${lc(v.c)}:${v.id}`) || null;
}
export const pfpChoice = (address) => { const v = known.get(lc(address)); return v && !v.none ? { c: v.c, id: v.id } : null; };
export const onPfp = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

// one request for a picture, however many faces on the page are waiting for it. `mine`: the one the connected account chose.
function fetchArt(c, id, mine = false) {
  const key = `${lc(c)}:${id}`, loading = (S.loading ||= new Set());
  if (art.has(key) || loading.has(key)) return;
  loading.add(key);
  (mine ? own().then((m) => m.ownArt({ route: m.near })(c, id)) : fetch(`${API}/nft/art?c=${lc(c)}&id=${id}`, { signal: AbortSignal.timeout(10000) }).then((r) => r.json()).then((j) => (j?.ok ? j.image : null)))
    .then((image) => { if (okImage(image)) { keepArt(key, image); emit(); } })
    .catch(() => { /* the default face stays */ })
    .finally(() => loading.delete(key));
}

async function ask(part, mine = false) {
  const url = `${API}/profile/pfps?owners=${part.join(',')}`;
  try {
    if (mine) await idle();
    const j = await (mine ? await (await (await own()).near())(url, { signal: AbortSignal.timeout(12000) }) : await fetch(url, { signal: AbortSignal.timeout(10000) })).json();
    if (!j?.ok || typeof j.pfps !== 'object') throw new Error('no answer');
    const t = Date.now();
    for (const a of part) {
      const p = j.pfps[a];
      known.set(a, p && isAddr(p.c) && /^\d{1,9}$/.test(String(p.id)) ? { c: lc(p.c), id: String(p.id), t } : { none: true, t });
      if (p && lc(p.c) !== ZORGZ) fetchArt(p.c, p.id, mine);
    }
    persist(); emit();
  } catch { if (mine) S.rest = Date.now() + 60e3; /* the default faces stay; asked again on the next page (and the account's own, which every drawing of the chip asks for, in a minute) */ }
}

// (an address of this person's own, once at a time however often the page draws it while the answer is on its way)
const askOwn = (k) => { const out = (S.out ||= new Map()); if (!out.has(k)) out.set(k, ask([k], true).finally(() => out.delete(k))); return out.get(k); };

// Ask for the pictures of these addresses (once each, kept ten minutes). Resolves when they are known; a page redraws from `onPfp` or this. `mine`: they are this person's own (the account
// connected here, an address typed as theirs), and from then on each is asked about by itself and by the private route, wherever else on the page it is drawn. The header says which account is
// connected before a page draws it (trade/connect.js), so a page that only tags its faces need not.
export function ensurePfps(addresses, mine = false) {
  const now = Date.now(), ours = (globalThis.__tacitOwn ||= new Set());
  if (mine) for (const a of addresses) ours.add(lc(a));
  for (const a of addresses || []) {
    if (!isAddr(a)) continue;
    const k = lc(a), v = known.get(k);
    if (!v || now - v.t > TTL) { if (!ours.has(k) || now > (S.rest || 0)) wanting.add(k); }
    else if (!v.none && lc(v.c) !== ZORGZ) fetchArt(v.c, v.id, ours.has(k));
  }
  if (!wanting.size) return Promise.resolve();
  return (S.flushing ||= new Promise((resolve) => setTimeout(async () => {
    const all = [...wanting], alone = all.filter((k) => ours.has(k)).map(askOwn), list = all.filter((k) => !ours.has(k)); wanting.clear(); S.flushing = null;
    for (let i = 0; i < list.length; i += 60) await ask(list.slice(i, i + 60));
    await Promise.all(alone);
    resolve();
  }, 40)));
}

// Set (or, with pic = null, take down) the picture of `account`. The first time asks the wallet for a free signature; after that the token the server gave back is enough,
// so a wallet already set up is not asked again. -> { ok } | { ok: false, error }
export async function setPfp({ account, pic, signMessage }) {
  const owner = lc(account), tokenKey = LS_TOKEN + owner;
  const send = async (extra, at) => {
    const body = { owner, collection: pic ? lc(pic.c) : null, tokenId: pic ? String(pic.id) : null, at, ...extra };
    const go = await (await own()).road();
    const r = await go(`${API}/profile/pfp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) })
      .catch((e) => { throw e?.routeDown ? e : new Error('It was not saved: no answer came. Try again in a minute.'); });
    return r.json().catch(() => ({ ok: false, error: 'the server did not answer' }));
  };
  let res = null;
  const token = (() => { try { return localStorage.getItem(tokenKey); } catch { return null; } })();
  if (token) res = await send({ token }, Math.floor(Date.now() / 1000));
  // no token, or the server does not know it (another browser signed since): the wallet signs, once
  if (!res || (!res.ok && /not this wallet|signature is needed/.test(res.error || ''))) {
    const at = Math.floor(Date.now() / 1000);
    res = await send({ sig: await signMessage(pfpMessage(owner, pic, at), account) }, at);
  }
  if (res?.ok) {
    if (res.token) { try { localStorage.setItem(tokenKey, res.token); } catch { /* it will ask again */ } }
    known.set(owner, pic ? { c: lc(pic.c), id: String(pic.id), t: Date.now() } : { none: true, t: Date.now() });
    persist(); if (pic && lc(pic.c) !== ZORGZ) fetchArt(pic.c, pic.id, true); emit();
  }
  return res || { ok: false, error: 'no answer' };
}

// Pages tag the face they draw for an address (`<img data-pfp="0x…">`) and call this once: every tagged image, now or added later, is asked for in one batch and
// swapped to the chosen picture when there is one (the default stays otherwise). No page redraws anything for it.
export function watchPfps() {
  if (S.watching) return; S.watching = true;
  const paint = (img) => { const s = pfpSrc(img.dataset.pfp); if (s && img.getAttribute('src') !== s) img.src = s; };
  const pass = (scope) => {
    const imgs = scope.matches?.('img[data-pfp]') ? [scope] : [...(scope.querySelectorAll?.('img[data-pfp]') || [])];
    if (!imgs.length) return;
    for (const i of imgs) paint(i);
    ensurePfps(imgs.map((i) => i.dataset.pfp));
  };
  onPfp(() => document.querySelectorAll('img[data-pfp]').forEach(paint));
  let queued = null;
  new MutationObserver((muts) => {
    const nodes = []; for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) nodes.push(n);
    if (!nodes.length) return;
    queued ||= setTimeout(() => { queued = null; pass(document.body); }, 60);
  }).observe(document.body, { childList: true, subtree: true });
  pass(document.body);
}
