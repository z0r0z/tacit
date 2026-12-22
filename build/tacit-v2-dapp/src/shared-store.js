// Where this page keeps what it writes. A page opened from a file, from a gateway path (gateway.example/ipfs/<cid>) or from any web origin that
// serves other pages too shares its storage with them: any of them could read the wallet's records or write records this page would act on.
// Only an origin that belongs to this file alone is taken as private: this computer (localhost), or a gateway host that carries the file's own
// CID or name (<cid>.ipfs.gateway.example, name.eth.limo). Elsewhere the wallet's records live in this page's memory, and, once you open the
// wallet, they are also sealed (AES-GCM, under a key made from your wallet's root) into one entry of the shared storage, so a reload brings them
// back and another page sees only ciphertext. While another page holds a handle on this one (window.opener), no key is made and nothing is sealed.
// This module is imported before the wallet, so the wallet's own reads and writes land here.
const loc = globalThis.location || {};
const hostname = String(loc.hostname || '').toLowerCase();
const LOCAL = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(hostname) || hostname.endsWith('.localhost');
const CID_HOST = /^(b[a-z2-7]{50,}|k[a-z0-9]{40,}|qm[1-9a-hj-np-z]{40,})\.(ipfs|ipns)\./.test(hostname);
const NAME_HOST = /\.eth\.(limo|link|sucks)$/.test(hostname) || /\.(ipns)\./.test(hostname);
export const PRIVATE_ORIGIN = loc.protocol !== 'file:' && loc.origin !== 'null' && !/^\/(ipfs|ipns)\//.test(String(loc.pathname || '')) && (LOCAL || CID_HOST || NAME_HOST);
export const SHARED_ORIGIN = !PRIVATE_ORIGIN;

const SEALED = 'tacit-v2-dapp-sealed:';
const real = (() => { try { return globalThis.localStorage || null; } catch { return null; } })();
const memory = new Map();
let sealKey = null, sealName = null, timer = null, state = 'memory';   // memory | sealed | opener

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

async function seal() {
  if (!sealKey || !real) return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const text = new TextEncoder().encode(JSON.stringify([...memory.entries()].filter(([k]) => /^tacit-v2-(?!dapp-)/.test(k))));
  const box = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(sealName) }, sealKey, text));
  real.setItem(sealName, JSON.stringify({ v: 1, iv: b64(iv), box: b64(box) }));
}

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
  sealName = SEALED + Array.from(name.slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
  sealKey = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  try {
    const o = JSON.parse(real?.getItem(sealName) || 'null');
    if (o?.v === 1) {
      const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv), additionalData: new TextEncoder().encode(sealName) }, sealKey, unb64(o.box));
      for (const [k, v] of JSON.parse(new TextDecoder().decode(text))) if (!memory.has(k)) memory.set(k, v);
    }
  } catch { /* a blob that does not open is not read; it is replaced by the next seal */ }
  state = 'sealed';
  await seal().catch(sealFailed);
  return state;
}
// Write the seal now (before a reload).
export async function flushSealed() { clearTimeout(timer); if (sealKey) await seal().catch(sealFailed); }
// Drop the seal key (on disconnect). With `erase`, the sealed entry goes too.
export function closeSealed(erase = false) {
  if (erase && sealName) try { real?.removeItem(sealName); } catch { /* none */ }
  sealKey = null; state = 'memory';
}
export const storageState = () => (SHARED_ORIGIN ? state : 'private');
// Every record this page holds, for a file the user keeps (works on any origin).
export function exportRecords() {
  const ls = globalThis.localStorage, out = {};
  for (let i = 0; ls && i < ls.length; i++) { const k = ls.key(i); if (/^tacit-v2-/.test(k)) out[k] = ls.getItem(k); }
  return out;
}
