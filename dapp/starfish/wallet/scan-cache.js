// The blocks a wallet has scanned, kept in this browser so a return visit does not fetch them from the node again. The wasm wallet has no
// state to save, so what is kept is its input: the published blocks, each with the chain's record it was held to (`pv`, its public values, and `l1`, the
// Ethereum block it is in), which the caller checks again before the wallet takes any. Sealed with AES-GCM under a key made from the wallet's root, scoped by chain, landing contract and wallet.

const te = new TextEncoder(), td = new TextDecoder();
const DB = 'tacit-starfish-scan', STORE = 'blocks';
const MAX_CHARS = 48_000_000;
const hexOf = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

export function idbStore(idb = globalThis.indexedDB) {
  if (!idb) return null;
  const run = (mode, f) => new Promise((ok, no) => {
    const open = idb.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => no(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(STORE, mode), req = f(tx.objectStore(STORE));
      tx.oncomplete = () => { open.result.close(); ok(req.result); };
      tx.onerror = tx.onabort = () => { open.result.close(); no(tx.error); };
    };
  });
  return { get: (k) => run('readonly', (s) => s.get(k)), put: (k, v) => run('readwrite', (s) => s.put(v, k)), del: (k) => run('readwrite', (s) => s.delete(k)) };
}

export async function makeScanCache({ root, chainId, core, short, store = idbStore() }) {
  const subtle = globalThis.crypto?.subtle;
  if (!store || !subtle) return null;
  const scope = `tacit-starfish-scan-cache-v1|${chainId}|${String(core).toLowerCase()}|${short}`;
  const base = await subtle.importKey('raw', root, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const params = (what) => ({ name: 'HKDF', hash: 'SHA-256', salt: te.encode(scope), info: te.encode(what) });
  const key = await subtle.deriveKey(params('seal'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const id = hexOf(await subtle.deriveBits(params('name'), base, 256));
  const aad = te.encode(scope);
  let kept = 0;
  return {
    id,
    // the kept blocks, heights 1..n, or [] (nothing kept, or what is kept does not open)
    async load() {
      try {
        const rec = await store.get(id);
        if (!rec) return [];
        const plain = await subtle.decrypt({ name: 'AES-GCM', iv: rec.iv, additionalData: aad }, key, rec.data);
        const blocks = JSON.parse(td.decode(plain));
        if (!Array.isArray(blocks) || blocks.some((b, i) => Number(b?.height) !== i + 1)) throw new Error('not blocks');
        kept = blocks.every((b) => b.pv && b.l1) ? blocks.length : 0;   // (kept before records were: written again once they have them)
        return blocks;
      } catch { await this.clear(); return []; }
    },
    async save(blocks) {
      if (blocks.length <= kept || blocks.some((b, i) => Number(b.height) !== i + 1)) return;
      try {
        const text = JSON.stringify(blocks.map(({ height, noteRoot, leaves = [], memos = [], nullifiers = [], deposits = [], pv, l1 }) => ({ height, noteRoot, leaves, memos, nullifiers, deposits, pv, l1 })));
        if (text.length > MAX_CHARS) return;
        const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
        await store.put(id, { iv, data: await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, te.encode(text)) });
        kept = blocks.length;
      } catch { /* a full or blocked store: the next visit scans from the start */ }
    },
    async clear() { kept = 0; try { await store.del(id); } catch {} },
  };
}
