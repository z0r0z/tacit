// Where this page keeps what it writes. A page opened from a file, from a gateway path (gateway.example/ipfs/<cid>) or from any web origin that
// serves other pages too shares its storage with them: any of them could read the wallet's records or write records this page would act on.
// Only an origin that belongs to this file alone is taken as private: this computer (localhost), or a gateway host that carries the file's own
// CID, name or contract address (<cid>.ipfs.gateway.example, name.eth.limo, 0x<address>.w4eth.io). Elsewhere the wallet's records live in this page's memory, and, once you open the
// wallet, they are also sealed (AES-GCM, under a key made from your wallet's root) into one entry of the shared storage, so a reload brings them
// back and another page sees only ciphertext. While another page holds a handle on this one (window.opener), no key is made and nothing is sealed.
// Two tabs of the same account keep separate memories and share the one sealed entry, so neither ever writes over it blindly: each write first
// takes in what the entry holds, merged against what this tab last saw there, and a tab that hears of another's write takes it in the same way.
// This module is imported before the wallet, so the wallet's own reads and writes land here.
const loc = globalThis.location || {};
const hostname = String(loc.hostname || '').toLowerCase();
const LOCAL = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(hostname) || hostname.endsWith('.localhost');
const CID_HOST = /^(b[a-z2-7]{50,}|k[a-z0-9]{40,}|qm[1-9a-hj-np-z]{40,})\.(ipfs|ipns)\./.test(hostname);
const NAME_HOST = /\.eth\.(limo|link|sucks)$/.test(hostname) || /\.(ipns)\./.test(hostname);
// the page stored on Ethereum, at its own contract's address: 0x<address>.w4eth.io (or w3eth.io) serves that one contract's page and no other, for good
const CONTRACT_HOST = /^0x[0-9a-f]{40}\.w[34]eth\.io$/.test(hostname);
export const PRIVATE_ORIGIN = loc.protocol !== 'file:' && loc.origin !== 'null' && !/^\/(ipfs|ipns)\//.test(String(loc.pathname || '')) && (LOCAL || CID_HOST || NAME_HOST || CONTRACT_HOST);
export const SHARED_ORIGIN = !PRIVATE_ORIGIN;

const SEALED = 'tacit-v2-dapp-sealed:';
const real = (() => { try { return globalThis.localStorage || null; } catch { return null; } })();
// The browser's own storage on every origin, for the one thing kept there in the clear: the mark of an opened account (steady.js), which is no secret
// and which another page cannot forge.
export const deviceStore = real;
const memory = new Map();
let sealKey = null, sealName = null, timer = null, state = 'memory';   // memory | sealed | opener
let seen = new Map();   // what this tab last read from, or wrote to, the sealed entry

function memoryStorage() {
  return {
    getItem: (k) => (memory.has(String(k)) ? memory.get(String(k)) : null),
    setItem: (k, v) => { memory.set(String(k), String(v)); later(); },
    removeItem: (k) => { memory.delete(String(k)); later(); },
    clear: () => { memory.clear(); later(); },
    key: (i) => [...memory.keys()][i] ?? null,
    get length() { return memory.size; },
  };
}
// A seal that fails is said aloud, once: records kept only in this tab's memory are lost by a reload, and the user must know to keep a backup
let warned = false;
const sealFailed = (e) => { if (warned) return; warned = true; try { globalThis.dispatchEvent?.(new CustomEvent('tacit:seal-failed', { detail: { message: String(e?.message || e) } })); } catch { /* no events */ } };
const later = () => { if (!sealKey) return; clearTimeout(timer); timer = setTimeout(() => { seal().catch(sealFailed); }, 150); };
// in slices: spreading a whole record set as arguments throws above about 90 KB, and one pending spend is about 250 KB
const b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const sealable = (k) => /^tacit-v2-(?!dapp-)/.test(k);
const parsed = (v, or) => { if (v === undefined) return or; try { const o = JSON.parse(v); return o ?? or; } catch { return or; } };
const text = (v) => (v === undefined ? undefined : JSON.stringify(v));
// What a side changed wins; where both changed a value it is `both` of them
const threeWay = (base, ours, theirs, both, same = (v) => v) => {
  const b = same(base), o = same(ours), t = same(theirs);
  return o === t ? ours : o === b ? theirs : t === b ? ours : both();
};
// A record both tabs changed keeps each field from whoever changed it; a record one removed while the other changed it is kept
function record(base, ours, theirs) {
  return threeWay(base, ours, theirs, () => {
    if (ours === undefined || theirs === undefined) return ours ?? theirs;
    const out = {};
    for (const f of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
      const v = threeWay(base?.[f], ours[f], theirs[f], () => ours[f] ?? theirs[f], text);
      if (v !== undefined) out[f] = v;
    }
    return out;
  }, text);
}
function records(base, ours, theirs, id) {
  const by = (v) => new Map((Array.isArray(v) ? v : []).filter(Boolean).map((r) => [String(r[id]), r]));
  const b = by(base), o = by(ours), t = by(theirs);
  return [...new Set([...t.keys(), ...o.keys()])].map((k) => record(b.get(k), o.get(k), t.get(k))).filter((r) => r !== undefined);
}
// Both this tab and another changed the same key since this tab last saw it
function both(key, base, ours, theirs) {
  if (/^tacit-v2-(pending|activity|intents):/.test(key)) return JSON.stringify(records(parsed(base, []), parsed(ours, []), parsed(theirs, []), key.startsWith('tacit-v2-intents:') ? 'escrow' : 'id'));
  // note and box counters only ever go up
  if (key.startsWith('tacit-v2-counters:')) {
    const a = parsed(ours, []), b = parsed(theirs, []), max = (x, y) => (BigInt(x || 0) > BigInt(y || 0) ? x : y);
    return JSON.stringify([String(max(a[0], b[0])), String(max(a[1], b[1]))]);
  }
  // the chain pays the earliest recovery commitment: the one already written down
  if (key.startsWith('tacit-v2-exodus-payout:')) return theirs ?? ours;
  if (key.startsWith('tacit-v2-box:')) { const at = (v) => Number(parsed(v, {})?.index ?? -1); return at(theirs) > at(ours) || ours === undefined ? theirs : ours; }
  return ours;
}
function takeIn(theirs) {
  for (const k of new Set([...seen.keys(), ...theirs.keys(), ...[...memory.keys()].filter(sealable)])) {
    const v = threeWay(seen.get(k), memory.get(k), theirs.get(k), () => both(k, seen.get(k), memory.get(k), theirs.get(k)));
    if (v === undefined) memory.delete(k); else memory.set(k, v);
  }
}
const sameAs = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
const mine = () => new Map([...memory.entries()].filter(([k]) => sealable(k)));
// The sealed entry as records, or null when there is none this key opens (one that does not open is not read; it is replaced by the next write)
async function readSealed() {
  try {
    const o = JSON.parse(real?.getItem(sealName) || 'null');
    if (o?.v !== 1) return null;
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv), additionalData: new TextEncoder().encode(sealName) }, sealKey, unb64(o.box));
    return new Map(JSON.parse(new TextDecoder().decode(plain)).filter(([k]) => sealable(k)));
  } catch { return null; }
}
// One write at a time, here and across tabs where the browser has locks
let queue = Promise.resolve();
const locked = (work) => {
  const next = queue.then(() => (globalThis.navigator?.locks ? globalThis.navigator.locks.request(sealName, work) : work()));
  queue = next.catch(() => {});
  return next;
};
async function write() {
  if (!sealKey || !real) return;
  const theirs = await readSealed();
  if (theirs) { takeIn(theirs); seen = theirs; }
  const now = mine();
  // written only when there is something new: two tabs answering each other's writes would otherwise never stop
  if (theirs && sameAs(now, theirs)) return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify([...now]));
  const box = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(sealName) }, sealKey, plain));
  real.setItem(sealName, JSON.stringify({ v: 1, iv: b64(iv), box: b64(box) }));
  seen = now;
}
const seal = () => (sealKey ? locked(write) : Promise.resolve());

if (SHARED_ORIGIN) {
  try { Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true, enumerable: true }); } catch { /* the wallet writes nothing it cannot keep */ }
}

// Called once the wallet is open. On a shared origin it makes the seal key from the root and brings back what an earlier visit sealed.
export async function openSealed(root) {
  if (!SHARED_ORIGIN) return 'private';
  if (globalThis.opener) { state = 'opener'; return state; }
  const raw = typeof root === 'string' ? new TextEncoder().encode(root) : new Uint8Array(root);
  const label = new TextEncoder().encode('tacit-v2-dapp seal v1');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...label, ...raw])));
  const name = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...digest, 1])));
  const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  // the name and its key change together: a write between the two would seal under another account's entry
  sealName = SEALED + Array.from(name.slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
  sealKey = key; seen = new Map();
  state = 'sealed';
  await seal().catch(sealFailed);
  return state;
}
// Write the seal now (before a reload).
export async function flushSealed() { clearTimeout(timer); if (sealKey) await seal().catch(sealFailed); }
// Drop the seal key (on disconnect). With `erase`, the sealed entry goes too.
export function closeSealed(erase = false) {
  if (erase && sealName) try { real?.removeItem(sealName); } catch { /* none */ }
  sealKey = null; state = 'memory'; seen = new Map();
}
// another tab wrote the entry: take it in now, so this tab shows it and builds on it
if (SHARED_ORIGIN) globalThis.addEventListener?.('storage', (e) => { if (sealKey && e?.key === sealName) seal().catch(sealFailed); });
export const storageState = () => (SHARED_ORIGIN ? state : 'private');
// Records that may still be needed to get money back: a spend waiting for a block, a swap to finish, a refund box, an exodus payout, the counters
// that keep fresh notes fresh. The rest is activity, which can go at any time.
export const RECORDS = /^tacit-v2-(pending|intents|box|exodus-payout|counters):/;
const fits = (k, v) => {
  if (!RECORDS.test(k) || typeof v !== 'string') return false;
  const address = /^0x[0-9a-f]{40}$/i.test(v), o = parsed(v, null);
  if (k.startsWith('tacit-v2-exodus-payout:')) return address;
  // a deposit address's record names the index it is made from, so the page can make it again from the key and compare (a bare address cannot be checked: not taken)
  if (k.startsWith('tacit-v2-box:')) return o?.v === 1 && Number.isSafeInteger(o.index) && o.index >= 0 && o.index < 0xffffffff && String(o.asset) === k.split(':')[2] && /^0x[0-9a-f]{40}$/i.test(String(o.address || ''));
  return k.startsWith('tacit-v2-counters:') ? Array.isArray(o) && o.length === 2 && o.every((n) => /^\d+$/.test(String(n))) : Array.isArray(o);
};
// Puts back what a file of records holds and this page lacks; what is here already is newer and stays. -> how many keys changed
export function restoreRecords(rows) {
  const ls = globalThis.localStorage;
  let n = 0;
  for (const [k, v] of Object.entries(rows && typeof rows === 'object' ? rows : {})) {
    if (!fits(k, v)) continue;
    // (a recovery address written down here stays: a file never replaces it)
    const now = ls.getItem(k) ?? undefined, next = now === undefined || now === v ? v : k.startsWith('tacit-v2-exodus-payout:') ? now : both(k, undefined, now, v);
    if (next !== now) { ls.setItem(k, next); n++; }
  }
  return n;
}
// Every record this page holds, for a file the user keeps (works on any origin).
export function exportRecords() {
  const ls = globalThis.localStorage, out = {};
  for (let i = 0; ls && i < ls.length; i++) { const k = ls.key(i); if (/^tacit-v2-/.test(k)) out[k] = ls.getItem(k); }
  return out;
}
