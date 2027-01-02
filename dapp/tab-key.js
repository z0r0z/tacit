// The tab's open key, kept between page loads of this tab. Where the browser has IndexedDB and WebCrypto the record is stored sealed: its ciphertext is in this tab's
// session storage and the AES key that opens it is a non-extractable key in this site's IndexedDB, so no key text sits in session storage. The opened record is held in memory
// (shared by every copy of this module in the page), which keeps tabKeyRead synchronous: the module finishes loading only after the stored record has been opened.
// Without those APIs the record is the plain JSON it always was.
// Tabs of the site open at the same time share it (`share`, below): a tab that opens with no key asks the others for theirs, and Lock in one locks them all.
// What passes between tabs is a message in this browser; the device keeps two times (when a key was last used, when one was last locked) and no key.
const K = 'tacit-tab-key-v1';        // the plain record (an older build's, or where sealing is unavailable)
const SEALED = 'tacit-tab-key-v2';    // { v: 2, id, iv, ct, at }: `at` is the use clock and holds no secret
const DB = 'tacit-tab-key', STORE = 'keys';
export const IDLE = 30 * 60e3;
const ROW_LIFE = 7 * 86400e3;
const USED = 'tacit-tab-used-v1', OUT = 'tacit-tab-lock-v1';   // localStorage, times only: an open key's last use in any tab, and the last Lock
const CHANNEL = 'tacit-tab-key', HOLD = 'tacit-tab-key-open';   // where tabs ask each other, and the Web Lock a tab with a key holds, so a tab knows whether there is anyone to ask
const ASK_MS = 250, ASK_LIFE = 5000, REST_MS = 80;            // how long a load waits for the other tabs, how long their answer is still taken, and the wait for the rest after the first
const RESEAL = 86400e3;
const EV = 'tacit:tab-key';                                    // (these are up here because the load below runs before the rest of the module is read)
const FIELDS = ['mode', 'priv', 'pubHex', 'address', 'label', 'credentialId', 'backedUp', 'btc', 'ext'];   // (btc, ext: the Bitcoin wallet that opened or funds the key, public data)
const CAN_SEAL = (() => { try { return typeof indexedDB !== 'undefined' && !!globalThis.crypto?.subtle; } catch { return false; } })();   // (a browser that blocks storage throws on the name itself)
const G = (globalThis[Symbol.for('tacit.tab-key')] ||= { rec: null, gen: 0, chain: Promise.resolve(), ready: null, settled: false, abandoned: false, sealed: null, share: null });

const jget = (k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } };
const hex = (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g) || [], (h) => parseInt(h, 16));
const aad = (id) => new TextEncoder().encode(SEALED + '|' + id);
const time = (k) => { try { const t = Number(localStorage.getItem(k)); return t > 0 && t < Date.now() + 60e3 ? t : 0; } catch { return 0; } };
const stamp = (k, t) => { try { localStorage.setItem(k, String(t)); } catch { } };
const usedAt = (j) => Math.max(j?.at || 0, time(USED));          // use in any tab counts for all of them
const locked = (j) => (j?.born || j?.at || 0) <= time(OUT);      // opened before the last Lock: never opened again, in a tab that slept through it either
const live = (j) => Date.now() - usedAt(j) < IDLE && !locked(j);
const fresh = (j) => /^[0-9a-f]{64}$/.test(j?.priv || '') && live(j);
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
  const { at, born, ...fields } = rec;
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(id) }, key, new TextEncoder().encode(JSON.stringify(fields))));
  await idb('readwrite', (s) => s.put({ key, at: Date.now() }, id));
  if (G.gen !== gen) { drop(id); return; }
  sessionStorage.setItem(SEALED, JSON.stringify({ v: 2, id, iv: hex(iv), ct: hex(ct), at: G.rec?.at ?? at, born, made: Date.now() }));
  sessionStorage.removeItem(K);
  G.sealed = JSON.stringify(pick(rec));
  if (prev) drop(prev);
  prune();
}
async function restore() {
  const old = jget(K);
  if (old) {
    try { sessionStorage.removeItem(K); } catch { }
    if (fresh(old)) { G.rec = { ...pick(old), at: old.at, born: old.born || old.at }; seal(); }
    return;
  }
  const env = jget(SEALED), gen = G.gen;
  if (!env) return;
  try {
    if (!live(env)) throw new Error('idle');
    const row = await idb('readonly', (s) => s.get(env.id));
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(env.iv), additionalData: aad(env.id) }, row.key, unhex(env.ct));
    const rec = { ...JSON.parse(new TextDecoder().decode(plain)), at: env.at, born: env.born || env.at };
    if (!fresh(rec)) throw new Error('stale');
    if (G.rec || G.gen !== gen) return;
    G.rec = rec;
    // sealed already: not sealed anew on every load, which would also drop the row a duplicate of this tab opens its own copy with
    if (Date.now() - (env.made || 0) < RESEAL) G.sealed = JSON.stringify(pick(rec));
    if (G.abandoned) said();            // the page went on without it: told now
  } catch { if (!G.abandoned) tabKeyClear(); }
}
if (CAN_SEAL) {
  G.ready ||= restore().catch(() => { }).then(() => { share(); if (G.rec) hold(); else return ask(ASK_MS); }).catch(() => { }).finally(() => { G.settled = true; });
  let timer;
  await Promise.race([G.ready, new Promise((r) => { timer = setTimeout(r, 2000); })]);
  clearTimeout(timer);
  if (!G.settled) G.abandoned = true;
}

// The site's tabs, together. Only on tacit.finance and on this machine: on a shared gateway other people's pages have the same origin, and would be asked too.
function share() {
  if (G.share || typeof BroadcastChannel === 'undefined' || !/^((www\.)?tacit\.finance|localhost|127\.0\.0\.1)$/.test(globalThis.location?.hostname || '')) return;
  const s = G.share = { ch: null, asks: new Map(), later: false, held: null };
  const open = () => {
    s.ch = new BroadcastChannel(CHANNEL);
    s.ch.onmessage = ({ data: m }) => {
      if (m?.t === 'want' && G.rec && fresh(G.rec)) post({ t: 'have', n: m.n, rec: pick(G.rec), at: G.rec.at, born: G.rec.born });
      else if (m?.t === 'have') s.asks.get(m.n)?.(m);
      else if (m?.t === 'open' && !G.rec) { if (document.hidden) s.later = true; else ask(ASK_LIFE, Infinity); }
    };
  };
  open();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && s.later) ask(); });
  // a page kept for the Back button holds no lock and hears nothing: it catches up when it is shown again
  addEventListener('pagehide', () => { s.ch?.close(); s.ch = null; unhold(); });
  addEventListener('pageshow', (e) => { if (!e.persisted || s.ch) return; open(); if (G.rec) hold(); else ask(); });
}
function post(m) { try { G.share?.ch?.postMessage(m); } catch { } }
function hold() {
  const s = G.share;
  if (!s || s.held) return;
  const h = s.held = {}, p = new Promise((r) => { h.free = r; });
  try { navigator.locks.request(HOLD, { mode: 'shared' }, () => p).catch(() => { }); } catch { }
}
function unhold() { const s = G.share; s?.held?.free(); if (s) s.held = null; }
// Asks the other tabs for the key they have open: the one used last, where they differ. Resolves once it is taken, or after `wait`; an answer later than
// that is still taken, and told (`said`). `holders`: how many are known to hold one, asked of the browser when not given. With no other tab holding a key there is no wait.
async function ask(wait = ASK_LIFE, holders = 0) {
  const s = G.share, gen = G.gen;
  if (!s?.ch || G.rec) return;
  s.later = false;
  if (!holders) try { holders = (await navigator.locks.query()).held.filter((l) => l.name === HOLD).length; } catch { holders = Infinity; }
  if (!holders) return;
  const n = hex(crypto.getRandomValues(new Uint8Array(16))), got = [];
  let late = false;
  const taken = new Promise((done) => {
    let rest = null;
    const end = () => {
      clearTimeout(life); clearTimeout(rest); s.asks.delete(n);
      const best = got.filter((m) => fresh({ ...m.rec, at: m.at, born: m.born })).sort((a, b) => b.at - a.at)[0];
      if (best && !G.rec && G.gen === gen) {
        G.rec = { ...pick(best.rec), at: best.at, born: best.born };
        seal(); hold();
        if (late || G.settled || G.abandoned) said();
      }
      done();
    };
    const life = setTimeout(end, ASK_LIFE);
    s.asks.set(n, (m) => { got.push(m); if (got.length >= holders) end(); else rest ||= setTimeout(end, REST_MS); });
    post({ t: 'want', n });
  });
  await Promise.race([taken, new Promise((r) => setTimeout(r, wait))]);
  late = true;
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
  const had = CAN_SEAL ? G.rec : jget(K), same = had?.priv === priv && !locked(had);
  const now = Date.now(), rec = { at: now, born: (same && had.born) || now };
  for (const f of FIELDS) if (k[f] != null) rec[f] = k[f];
  rec.priv = priv;
  if (CAN_SEAL) {
    const env = jget(SEALED);
    G.rec = rec;
    if (env && G.sealed === JSON.stringify(pick(rec))) { try { sessionStorage.setItem(SEALED, JSON.stringify({ ...env, at: now, born: rec.born })); } catch { } } else { G.sealed = null; seal(); }
    hold();
    if (!same) post({ t: 'open' });
  } else { try { sessionStorage.setItem(K, JSON.stringify(rec)); } catch { } }
  said();
}
// Lets this tab's key go. The other tabs keep theirs (tabKeyLock locks them too).
export function tabKeyClear() {
  const env = CAN_SEAL ? jget(SEALED) : null;
  G.rec = null; G.gen++; G.sealed = null;
  unhold();
  try { sessionStorage.removeItem(K); sessionStorage.removeItem(SEALED); } catch { }
  if (env?.id) drop(env.id);
}
// Lock, pressed by the person: every tab of the site locks (each is told by its tabKeyWatch). A tab whose key was already let go (its wallet moved, or it sat idle:
// both call tabKeyClear first) tells no one, so a page may call this from the one lock it has.
export function tabKeyLock() {
  const had = CAN_SEAL ? G.rec : jget(K);
  tabKeyClear();
  if (had) stamp(OUT, Date.now());
}
// A page can hold more than one session (the front page's own and the Bitcoin and Ethereum lane's in its swap card): a key opened by one after the
// other has loaded is told to the others in this tab, which open it the way they open it at load (tabKeyRead). The event carries no key.
function said() { try { dispatchEvent(new Event(EV)); } catch { } }
export function onTabKey(fn) { try { addEventListener(EV, fn); } catch { } return () => { try { removeEventListener(EV, fn); } catch { } }; }

let last = 0;
function touch() {
  const now = Date.now();
  if (now - last < 60e3) return;
  last = now;
  const j = CAN_SEAL ? G.rec : jget(K);
  if (!j) return;
  if (!live(j)) return;                 // idle, or locked in another tab: tabKeyWatch's to say
  j.at = now;
  stamp(USED, now);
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
export const OUT_WHY = 'Your Tacit wallet was locked in another tab. Open it again to continue.';
export const IDLE_WHY = 'Your Tacit wallet was locked after 30 minutes without use. Open it again to continue.';
export function tabKeyWatch({ onIdle = null, busy = null } = {}) {
  let out = false;
  const bump = () => { if (Date.now() - Math.max(seen, time(USED)) >= IDLE) check(); seen = Date.now(); touch(); };
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, bump, { passive: true, capture: true });
  const check = () => {
    const now = Date.now();
    let working = false;
    try { working = !!busy?.(); } catch { }
    // (while it runs, the tab's saved key is kept fresh too: a page opened from this one in the tab, once the action is done, finds the key still open)
    if (working) { seen = now; touch(); return; }
    if (out) {
      out = false;
      if (G.rec && !locked(G.rec)) return;               // opened again since
      tabKeyClear();
      try { onIdle?.(OUT_WHY); } catch { }
      return;
    }
    if (now - Math.max(seen, time(USED)) < IDLE) return;
    seen = now;
    tabKeyClear();
    try { onIdle?.(IDLE_WHY); } catch { }
  };
  // locked in another tab: here too, once whatever is running here is done
  let known = time(OUT);
  const heard = () => { const t = time(OUT); if (t > known) { known = t; out = true; check(); } };
  addEventListener('storage', (e) => { if (e.key === OUT) heard(); });
  addEventListener('pageshow', (e) => { if (e.persisted) { heard(); check(); } });
  setInterval(check, 30e3);
  document.addEventListener('visibilitychange', () => { if (document.hidden) return; check(); touch(); });
  return check;
}
