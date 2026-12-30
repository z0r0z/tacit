// The .wei name an address goes by, shown where a page draws the address (the Wei Name Service's reverse lookup). A page draws
// `weiTag(address, fallbackHtml)` and calls `watchWeiNames()` once: every tagged place, drawn now or later, is looked up in one batch and takes
// the name when there is one; the address stays otherwise, so nothing waits on it.
//   A page may also ask for .gwei names (alsoGwei): the Gwei Name Service is a copy of WNS, asked the same way for an address with no .wei name.
//   A lookup is one eth_call (Multicall3) for the names of all the addresses asked, and one more for those that answered, to check that each name
//   points back at its address: a reverse record alone is only its owner's claim. Both go to two Ethereum endpoints that must agree, so no single
//   endpoint can put a name on someone. Answers are kept in this browser: read again after an hour, dropped after a day.
const WNS = '0x0000000000696760E15f265e828DB644A0c242EB';
const GNS = '0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6';
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const REVERSE = '9af8b7aa';        // reverseResolve(address) -> string
const RESOLVE = '4f896d4f';        // resolveId(uint256 namehash) -> address
const NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.g?wei$/;
const WEI = /\.wei$/, GWEI = /\.gwei$/;
const LS = 'tacit-wei-names-v1', FRESH = 60 * 60e3, KEEP = 24 * 60 * 60e3, RETRY = 60e3, CHUNK = 60, CAP = 500;

const lc = (s) => String(s || '').toLowerCase();
const isAddr = (a) => /^0x[0-9a-f]{40}$/.test(a);

// the string an eth_call returned (hex, no 0x) as a usable name, or ''
function nameIn(hex) {
  const off = Number('0x' + hex.slice(0, 64)) * 2, len = Number('0x' + hex.slice(off, off + 64)) * 2;
  if (off !== 64 || !(len > 0 && len <= 510) || hex.length < off + 64 + len) return '';
  let s = ''; for (let i = off + 64; i < off + 64 + len; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  s = s.toLowerCase();
  return s.length <= 253 && NAME.test(s) ? s : '';
}

// addresses (lowercase) -> Map(address -> name, or '' for none). deps: { call({ to, data }) -> hex, namehash(name), encode(calls), decode(hex), gwei }.
// With `gwei`, an address with no .wei name is asked for its .gwei one.
export async function readWeiNames(addresses, deps) {
  const out = await lookup(addresses, deps, WNS, WEI);
  if (deps.gwei) for (const [a, n] of await lookup(addresses.filter((a) => !out.get(a)), deps, GNS, GWEI)) out.set(a, n);
  return out;
}
// one registry, and only names under its own ending
async function lookup(addresses, { call, namehash, encode, decode }, registry, ending) {
  const batch = async (datas) => {
    const got = decode(String(await call({ to: MULTICALL3, data: encode(datas.map((d) => [registry, d])) })).replace(/^0x/, ''));
    if (!got || got.length !== datas.length) throw new Error('the name lookup answered short');
    return got;
  };
  const out = new Map(addresses.map((a) => [a, '']));
  if (!addresses.length) return out;
  const reverse = await batch(addresses.map((a) => '0x' + REVERSE + a.slice(2).padStart(64, '0')));
  const claims = addresses.flatMap((a, i) => { const n = reverse[i].ok ? nameIn(reverse[i].data) : ''; return n && ending.test(n) ? [[a, n]] : []; });
  if (claims.length) {
    const forward = await batch(claims.map(([, n]) => '0x' + RESOLVE + namehash(n).slice(2)));
    claims.forEach(([a, n], i) => { if (forward[i].ok && forward[i].data.length >= 64 && '0x' + lc(forward[i].data.slice(24, 64)) === a) out.set(a, n); });
  }
  return out;
}

// address -> [name or '', when read]
const known = new Map();
let store = LS, gwei = false;
function restore() {
  known.clear();
  try {
    for (const [a, v] of Object.entries(JSON.parse(localStorage.getItem(store)) || {})) {
      if (isAddr(a) && Array.isArray(v) && (v[0] === '' || (gwei ? NAME : WEI).test(v[0])) && Date.now() - v[1] < KEEP) known.set(a, v);
    }
  } catch { /* nothing kept */ }
}
restore();
const persist = () => { try { localStorage.setItem(store, JSON.stringify(Object.fromEntries([...known].slice(-CAP)))); } catch { /* storage is a convenience */ } };
// Called once, before the first lookup. What is kept is kept apart: "no .wei name" on another page says nothing about .gwei.
export function alsoGwei() { gwei = true; store = 'tacit-names-v1'; restore(); }

export const weiName = (address) => known.get(lc(address))?.[0] || '';

// The tagged place for `address`, holding what the page shows without a name. A name already known is drawn at once, so a redraw never flickers.
// `both` keeps the address beside the name; otherwise the name stands for it, and a press (or focus) shows the address instead.
export function weiTag(address, fallback, { both = false } = {}) {
  const a = lc(address);
  if (!isAddr(a)) return fallback;
  const n = weiName(a);
  return `<span class="wei${both ? ' both' : ''}${n ? ' has' : ''}" data-wei="${a}"${n ? ` tabindex="0" title="${a}"` : ''}>${n ? `<span class="wei-n">${n}</span>` : ''}<span class="wei-a">${fallback}</span></span>`;
}

const CSS = `
.wei { display: contents; }
.wei.has { display: inline-flex; align-items: baseline; gap: 8px; min-width: 0; max-width: 100%; }
.wei.has > .wei-n { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.wei.has:not(.both) { cursor: zoom-in; }
.wei.has:not(.both) > .wei-a { display: none; }
.wei.has:not(.both):is(:focus, :focus-within) { cursor: text; }
.wei.has:not(.both):is(:focus, :focus-within) > .wei-n { display: none; }
.wei.has:not(.both):is(:focus, :focus-within) > .wei-a { display: inline; overflow-wrap: anywhere; white-space: normal; }
.wei.has:not(.both):is(:focus, :focus-within) .tv { --tv: 0; white-space: normal; }
.wei.has.both { flex-wrap: wrap; justify-content: flex-end; row-gap: 0; }
.wei.has.both > .wei-a { opacity: .65; white-space: nowrap; }
.wei.has:focus-visible { outline: 2px solid var(--orange, currentColor); outline-offset: 2px; border-radius: 3px; }
`;

function paint(el) {
  const a = el.dataset.wei, n = weiName(a);
  let tag = el.querySelector(':scope > .wei-n');
  if (!n) {
    if (tag) { tag.remove(); el.classList.remove('has'); el.removeAttribute('tabindex'); el.removeAttribute('title'); }
    return;
  }
  if (!tag) { tag = document.createElement('span'); tag.className = 'wei-n'; el.prepend(tag); el.classList.add('has'); el.tabIndex = 0; el.title = a; }
  if (tag.textContent !== n) tag.textContent = n;
}
const paintAll = () => document.querySelectorAll('[data-wei]').forEach(paint);
// a name this browser has just set, shown at once; it is read again like any other when its hour is up
export function learnWeiName(address, name) {
  const a = lc(address);
  if (!isAddr(a) || !NAME.test(name)) return;
  known.set(a, [name, Date.now()]);
  persist(); paintAll();
}

// The reader is loaded with the first lookup, not with the page.
let reader = null;
const load = () => (reader ||= Promise.all([import('/confidential-names.js?cb=5a3ba07b'), import('/evm-pool-tokens.js?cb=16e0e196'), import('/vendor/tacit-deps.min.js')])
  .then(([n, t, v]) => {
    const call = n.makeMainnetCall();
    return { call, namehash: n.makeConfidentialNames({ call, secp: v.secp, keccak256: v.keccak_256 }).namehash, encode: t.encodeAggregate3, decode: t.decodeAggregate3 };
  })
  .catch((e) => { reader = null; throw e; }));

const wanting = new Set(), asking = new Set();
let queued = null, failedAt = 0, again = null;
export function ensureWeiNames(addresses) {
  const now = Date.now();
  for (const x of addresses || []) {
    const a = lc(x), v = known.get(a);
    if (isAddr(a) && !asking.has(a) && !(v && now - v[1] < FRESH)) wanting.add(a);
  }
  if (!wanting.size || queued) return;
  // after a failed read, wait a while before asking again
  queued = setTimeout(async () => {
    const list = [...wanting]; wanting.clear(); queued = null;
    for (const a of list) asking.add(a);
    try {
      const deps = await load();
      for (let i = 0; i < list.length; i += CHUNK) {
        const got = await readWeiNames(list.slice(i, i + CHUNK), { ...deps, gwei }), t = Date.now();
        for (const [a, n] of got) { known.delete(a); known.set(a, [n, t]); }
        paintAll();
      }
      persist();
    } catch {
      failedAt = Date.now();
      again ||= setTimeout(() => { again = null; watchPass(); }, RETRY);
    } finally { for (const a of list) asking.delete(a); }
  }, Math.max(40, failedAt + RETRY - now));
}

function watchPass() {
  const els = [...document.querySelectorAll('[data-wei]')];
  els.forEach(paint);
  ensureWeiNames(els.map((e) => e.dataset.wei));
}
let watching = false;
export function watchWeiNames() {
  if (watching || typeof document === 'undefined') return;
  watching = true;
  const s = document.createElement('style'); s.id = 'wei-css'; s.textContent = CSS; document.head.append(s);
  let pending = null;
  new MutationObserver((muts) => {
    if (muts.some((m) => m.addedNodes.length)) pending ||= setTimeout(() => { pending = null; watchPass(); }, 60);
  }).observe(document.body, { childList: true, subtree: true });
  watchPass();
}
