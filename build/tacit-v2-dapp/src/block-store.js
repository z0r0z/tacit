// Blocks this browser has already checked, kept in IndexedDB so a repeat visit does not read the whole chain again.
// Only Published logs that two endpoints served alike are written. On load the chain re-reads the last stretch of Ethereum blocks below the
// newest kept block (as it does on every refresh), so a reorg there is still seen; the newest block's note root is checked against the contract.
// Used only on a page with its own origin: on a shared origin (a file, an IPFS gateway path) another page could write here, so nothing is kept.
const DB = 'tacit-v2-dapp-blocks', STORE = 'logs';
const pad = (h) => String(h).padStart(10, '0');

function open(idb) {
  return new Promise((ok, bad) => {
    const r = idb.open(DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
    r.onblocked = () => bad(new Error('blocked'));
  });
}
const done = (tx) => new Promise((ok, bad) => { tx.oncomplete = () => ok(); tx.onerror = () => bad(tx.error); tx.onabort = () => bad(tx.error); });

export function idbBlockStore(landing, idb = globalThis.indexedDB) {
  if (!idb) return null;
  const prefix = String(landing).toLowerCase() + ':';
  const range = (from = 1) => IDBKeyRange.bound(prefix + pad(from), prefix + '\uffff');
  let db = null;
  const get = () => (db ||= open(idb).catch((e) => { db = null; throw e; }));
  return {
    // raw logs by height, from 1 up to the first gap
    async load() {
      const d = await get(), tx = d.transaction(STORE, 'readonly');
      const rows = await new Promise((ok, bad) => { const r = tx.objectStore(STORE).getAll(range()); r.onsuccess = () => ok(r.result || []); r.onerror = () => bad(r.error); });
      return rows;
    },
    async put(entries) {
      if (!entries.length) return;
      const d = await get(), tx = d.transaction(STORE, 'readwrite'), s = tx.objectStore(STORE);
      for (const [h, log] of entries) s.put(log, prefix + pad(h));
      await done(tx);
    },
    async dropFrom(h) {
      const d = await get(), tx = d.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(range(h));
      await done(tx);
    },
    async clear() { return this.dropFrom(1); },
  };
}
