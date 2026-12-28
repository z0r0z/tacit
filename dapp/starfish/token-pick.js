// Finding a token to receive by its name or symbol, in the list the swap page's picker uses (the token list registry's rows, the Uniswap Labs list and
// the extras), with the logos it draws. No read is made: the three files are part of the site. Being listed says nothing about whether a swap can be
// held to a price; the wallet checks that before anything is sent.
const okLogo = (l) => (typeof l === 'string' && /^data:image\/(svg\+xml|png);base64,[A-Za-z0-9+/=]+$/.test(l) && l.length < 40000 ? l : null);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lc = (a) => String(a || '').toLowerCase();

/// The three files' rows as one list, the registry's first: { sym, name, addr, dec, logo }.
export function merge(registry = [], uni = [], extra = []) {
  const by = new Map(), logos = new Map();
  const add = (o, logo) => {
    const addr = lc(o?.a);
    if (!/^0x[0-9a-f]{40}$/.test(addr) || /^0x0{40}$/.test(addr) || !Number.isInteger(o.d) || o.d > 36) return;
    if (logo && !logos.has(addr)) logos.set(addr, logo);
    if (!by.has(addr)) by.set(addr, { sym: String(o.s || '?').slice(0, 12), name: String(o.n || '').slice(0, 40), addr, dec: o.d });
  };
  for (const o of registry) if (o?.c === 1 && o.p === 'ERC-20' && o.v) add(o, okLogo(o.l));
  for (const o of uni) add(o, o?.l === 1 ? `/swap/logos/${lc(o.a)}.webp` : null);
  for (const o of extra) add(o, okLogo(o?.l));
  return [...by.values()].map((t) => ({ ...t, logo: logos.get(t.addr) || null }));
}

/// The best matches for what was typed: an exact symbol, then a symbol that begins so, then a name or symbol that holds it.
export function search(list, q, not = [], limit = 8) {
  const k = String(q || '').trim().toLowerCase(), skip = new Set(not.map(lc));
  const rank = (t) => { const s = t.sym.toLowerCase(), n = t.name.toLowerCase(); return !k ? 3 : s === k ? 0 : s.startsWith(k) ? 1 : n.startsWith(k) ? 2 : s.includes(k) || n.includes(k) ? 3 : -1; };
  return list.map((t, i) => [rank(t), i, t]).filter(([r, , t]) => r >= 0 && !skip.has(t.addr)).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, limit).map((x) => x[2]);
}

export const rowsHtml = (hits) => hits.map((t) => `<button type="button" role="option" data-token="${esc(t.addr)}">${t.logo ? `<img src="${esc(t.logo)}" alt="" width="24" height="24" loading="lazy">` : '<i aria-hidden="true"></i>'}<span><b>${esc(t.sym)}</b><small>${esc(t.name)}</small></span><code>${esc(`${t.addr.slice(0, 6)}…${t.addr.slice(-4)}`)}</code></button>`).join('');

let listed = null;
export const tokens = () => (listed ||= Promise.all([import('/swap/tokens.js?cb=73f33d2c'), import('/swap/uni-tokens.js?cb=866feaad'), import('/swap/extra-tokens.js?cb=733edd29')])
  .then(([{ LIST }, { UNI }, { EXTRA }]) => merge(LIST, UNI, EXTRA)).catch((e) => { listed = null; throw e; }));
