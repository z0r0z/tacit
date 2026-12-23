// The tab's open key, kept between page loads of this tab. Where the browser has IndexedDB and WebCrypto the record is stored sealed: its ciphertext is in this tab's
// session storage and the AES key that opens it is a non-extractable key in this site's IndexedDB, so no key text sits in session storage. The opened record is held in memory
// (shared by every copy of this module in the page), which keeps tabKeyRead synchronous: the module finishes loading only after the stored record has been opened.
// Without those APIs the record is the plain JSON it always was.
const K = 'tacit-tab-key-v1';        // the plain record (an older build's, or where sealing is unavailable)
const SEALED = 'tacit-tab-key-v2';    // { v: 2, id, iv, ct, at }: `at` is the use clock and holds no secret
const DB = 'tacit-tab-key', STORE = 'keys';
export const IDLE = 30 * 60e3;
const ROW_LIFE = 7 * 86400e3;
const FIELDS = ['mode', 'priv', 'pubHex', 'address', 'label', 'credentialId'];
const CAN_SEAL = typeof indexedDB !== 'undefined' && !!globalThis.crypto?.subtle;
const G = (globalThis[Symbol.for('tacit.tab-key')] ||= { rec: null, gen: 0, chain: Promise.resolve(), ready: null, settled: false, abandoned: false });

const jget = (k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } };
const hex = (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g) || [], (h) => parseInt(h, 16));
const aad = (id) => new TextEncoder().encode(SEALED + '|' + id);
const fresh = (j) => /^[0-9a-f]{64}$/.test(j?.priv || '') && Date.now() - (j.at || 0) < IDLE;
const pick = (j) => { const k = {}; for (const f of FIELDS) if (j[f] != null) k[f] = j[f]; return k; };

function idb(mode, run) {
  return new Promise((ok, no) => {
    const o = indexedDB.open(DB, 1);
    o.onupgradeneeded = () => o.result.createObjectStore(STORE);
    o.onerror = () => no(o.error);
    o.onsuccess = () => {
      const d = o.result, t = d.transaction(STORE, mode), r = run(t.objectStore(STORE));
      t.oncomplete = () => { d.close(); ok(r?.result); };
      t.onerror = t.onabort = () => { d.close(); no(t.error); };
    };
  });
}
const drop = (id) => { idb('readwrite', (s) => s.delete(id)).catch(() => { }); };
function prune() {
  const cut = Date.now() - ROW_LIFE;
  idb('readwrite', (s) => {
    const c = s.openCursor();
    c.onsuccess = () => { const cur = c.result; if (!cur) return; if (!(cur.value?.at > cut)) cur.delete(); cur.continue(); };
    return c;
  }).catch(() => { });
}

// Seals the record in memory under a fresh key. A later write or a clear while this runs supersedes it (`gen`), and its row is dropped.
function seal() {
  const gen = ++G.gen, rec = { ...G.rec };
  G.chain = G.chain.then(() => doSeal(gen, rec)).catch(() => { });
}
async function doSeal(gen, rec) {
  if (G.gen !== gen) return;
  const prev = jget(SEALED)?.id;
  const id = hex(crypto.getRandomValues(new Uint8Array(16))), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const { at, ...fields } = rec;
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(id) }, key, new TextEncoder().encode(JSON.stringify(fields))));
  await idb('readwrite', (s) => s.put({ key, at: Date.now() }, id));
  if (G.gen !== gen) { drop(id); return; }
  sessionStorage.setItem(SEALED, JSON.stringify({ v: 2, id, iv: hex(iv), ct: hex(ct), at: G.rec?.at ?? at }));
  sessionStorage.removeItem(K);
  if (prev) drop(prev);
  prune();
}
async function restore() {
  const old = jget(K);
  if (old) {
    try { sessionStorage.removeItem(K); } catch { }
    if (fresh(old)) { G.rec = { ...pick(old), at: old.at }; seal(); }
    return;
  }
  const env = jget(SEALED);
  if (!env) return;
  try {
    if (!(Date.now() - (env.at || 0) < IDLE)) throw new Error('idle');
    const row = await idb('readonly', (s) => s.get(env.id));
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(env.iv), additionalData: aad(env.id) }, row.key, unhex(env.ct));
    const rec = { ...JSON.parse(new TextDecoder().decode(plain)), at: env.at };
    if (!fresh(rec)) throw new Error('stale');
    if (!G.abandoned && !G.rec) G.rec = rec;
  } catch { if (!G.abandoned) tabKeyClear(); }
}
if (CAN_SEAL) {
  G.ready ||= restore().catch(() => { }).finally(() => { G.settled = true; });
  let timer;
  await Promise.race([G.ready, new Promise((r) => { timer = setTimeout(r, 2000); })]);
  clearTimeout(timer);
  if (!G.settled) G.abandoned = true;
}

export function tabKeyRead() {
  const j = CAN_SEAL ? G.rec : jget(K);
  if (!j) return null;
  if (!fresh(j)) { tabKeyClear(); return null; }
  return pick(j);
}
export function tabKeyWrite(k) {
  const priv = String(k?.priv || '').toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(priv)) return;
  const rec = { at: Date.now() };
  for (const f of FIELDS) if (k[f] != null) rec[f] = k[f];
  rec.priv = priv;
  if (CAN_SEAL) { G.rec = rec; seal(); } else { try { sessionStorage.setItem(K, JSON.stringify(rec)); } catch { } }
  said();
}
export function tabKeyClear() {
  const env = CAN_SEAL ? jget(SEALED) : null;
  G.rec = null; G.gen++;
  try { sessionStorage.removeItem(K); sessionStorage.removeItem(SEALED); } catch { }
  if (env?.id) drop(env.id);
}
// A page can hold more than one session (the front page's own and the Bitcoin and Ethereum lane's in its swap card): a key opened by one after the
// other has loaded is told to the others in this tab, which open it the way they open it at load (tabKeyRead). The event carries no key.
const EV = 'tacit:tab-key';
function said() { try { dispatchEvent(new Event(EV)); } catch { } }
export function onTabKey(fn) { try { addEventListener(EV, fn); } catch { } return () => { try { removeEventListener(EV, fn); } catch { } }; }

let last = 0;
function touch() {
  const now = Date.now();
  if (now - last < 60e3) return;
  last = now;
  const j = CAN_SEAL ? G.rec : jget(K);
  if (!j) return;
  if (!(now - (j.at || 0) < IDLE)) { tabKeyClear(); return; }
  j.at = now;
  try {
    if (!CAN_SEAL) { sessionStorage.setItem(K, JSON.stringify(j)); return; }
    const env = jget(SEALED);
    if (env) { env.at = now; sessionStorage.setItem(SEALED, JSON.stringify(env)); }
  } catch { }
}

// The last time anyone did anything on this page. `IDLE` is enforced against it: the tab's saved key is not only let go of at the next page load, the
// page is told (`onIdle`) so it locks the key it holds in memory, as its sign-in sheets say it does. `busy()` is true while an action runs (a proof,
// a send): a running action counts as use, so a key is never locked out from under it.
let seen = Date.now();
export const IDLE_WHY = 'Your Tacit wallet was locked after 30 minutes without use. Open it again to continue.';
export function tabKeyWatch({ onIdle = null, busy = null } = {}) {
  const bump = () => { seen = Date.now(); touch(); };
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, bump, { passive: true, capture: true });
  const check = () => {
    const now = Date.now();
    let working = false;
    try { working = !!busy?.(); } catch { }
    // (while it runs, the tab's saved key is kept fresh too: a page opened from this one in the tab, once the action is done, finds the key still open)
    if (working) { seen = now; touch(); return; }
    if (now - seen < IDLE) return;
    seen = now;
    tabKeyClear();
    try { onIdle?.(IDLE_WHY); } catch { }
  };
  setInterval(check, 30e3);
  document.addEventListener('visibilitychange', () => { if (document.hidden) return; check(); touch(); });
  return check;
}
