// Keeps the opened Starfish wallet on this device between visits, so a refresh or a return does not ask for the signature again. The root is
// sealed with an AES key the browser holds and will not export, both in this site's IndexedDB. It opens only for the account it was made
// with, while that account is still the one the wallet gives this site, and it is let go after KEEP_MS without a visit.
const DB = 'tacit-starfish-wallet', STORE = 'kept', ID = 'open';
const KEEP_MS = 7 * 86400e3;
const lc = (a) => String(a || '').toLowerCase();

function tx(mode, run) {
  return new Promise((ok, no) => {
    const o = indexedDB.open(DB, 1);
    o.onupgradeneeded = () => o.result.createObjectStore(STORE);
    o.onerror = () => no(o.error);
    o.onsuccess = () => {
      const t = o.result.transaction(STORE, mode), r = run(t.objectStore(STORE));
      t.oncomplete = () => { o.result.close(); ok(r.result); };
      t.onerror = () => { o.result.close(); no(t.error); };
    };
  });
}
const bytes = (root) => (typeof root === 'string' ? new TextEncoder().encode(root) : new Uint8Array(root));

export async function keep(address, root) {
  try {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const additionalData = new TextEncoder().encode(lc(address));
    const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, bytes(root));
    await tx('readwrite', (s) => s.put({ address: lc(address), text: typeof root === 'string', key, iv, box, at: Date.now() }, ID));
  } catch { /* remembering is a convenience */ }
}

// What the open wallet held when it was last read, sealed beside it with the same key: the next visit shows it at once, marked as the last one seen, while the blocks are
// scanned. It lives and goes with the wallet it belongs to (forget, another account, KEEP_MS), and it is for showing only: nothing is ever spent or checked against it.
const seenData = (address) => new TextEncoder().encode(`${lc(address)}|seen`);
export async function saw(address, held) {
  try {
    const r = await read();
    if (!r || r.address !== lc(address)) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: seenData(address) }, r.key, new TextEncoder().encode(JSON.stringify(held)));
    // (written only into the record it was sealed for: a disconnect or another wallet kept meanwhile leaves nothing of this one behind)
    await tx('readwrite', (s) => {
      const now = s.get(ID);
      now.onsuccess = () => { const k = now.result; if (k?.address === r.address && String(k.iv) === String(r.iv)) s.put({ ...k, seen: { iv, box } }, ID); };
      return now;
    });
  } catch { /* showing it sooner is a convenience */ }
}
async function lastSeen(r) {
  try { return r.seen ? JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.seen.iv, additionalData: seenData(r.address) }, r.key, r.seen.box))) : null; } catch { return null; }
}

export async function forget() {
  try { await tx('readwrite', (s) => s.delete(ID)); } catch { /* nothing kept */ }
}

// Whether the site still has a wallet connected: false once it was disconnected, here or in another tab. A wallet that only locked itself leaves what is
// kept sealed where it is, to open again for the same account when it unlocks.
export const stillConnected = () => { try { return !!localStorage.getItem('tacit-trade-wallet'); } catch { return false; } };

async function read() {
  try {
    const r = await tx('readonly', (s) => s.get(ID));
    if (!r) return null;
    if (!(Date.now() - r.at < KEEP_MS)) { await forget(); return null; }
    return r;
  } catch { return null; }
}

// -> { address, root, seen } (`seen`: what `saw` kept, or null) for the account the wallet gives this site without asking, or null. `evm` is loaded only when something is kept.
export async function recall(getEvm) {
  const r = await read();
  if (!r) return null;
  const evm = await getEvm();
  const c = await evm.holding({ expect: r.address }).catch(() => null);   // the account it was kept for, when the wallet still shows it, whichever it has in front
  if (!c?.address) return null;
  const address = '0x' + lc(c.address).replace(/^0x/, '');
  if (address !== r.address) return null;
  try {
    const additionalData = new TextEncoder().encode(address);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.iv, additionalData }, r.key, r.box));
    tx('readwrite', (s) => s.put({ ...r, at: Date.now() }, ID)).catch(() => {});
    return { address, root: r.text ? new TextDecoder().decode(plain) : plain, seen: await lastSeen(r) };
  } catch { await forget(); return null; }
}
