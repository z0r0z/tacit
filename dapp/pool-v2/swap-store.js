// The swap records one device keeps, sealed under a key the sign-in's root gives. A record is written before anything it describes
// leaves the device; a store that will not keep it stops the swap there. Every record can also be made again from the chains
// (swap.js recover), so a lost store loses no funds.
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (b) => btoa(String.fromCharCode(...b));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function makeSwapStore({ storage, key, name }) {
  if (!storage) throw new Error('This browser gives no storage, so a swap could not be picked up again after a reload. Nothing was started.');
  const aes = crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);
  let chain = Promise.resolve();
  const read = async () => {
    const s = storage.getItem(name);
    if (!s) return {};
    const b = unb64(s);
    return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, await aes, b.subarray(12))));
  };
  const write = async (all) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aes, enc.encode(JSON.stringify(all))));
    const out = b64(Uint8Array.of(...iv, ...ct));
    storage.setItem(name, out);
    if (storage.getItem(name) !== out) throw new Error('This browser did not keep the swap record. Nothing was sent.');
  };
  // one read-modify-write at a time: in this tab by the chain of promises, across tabs by a Web Lock where there is one
  const turn = (f) => {
    const run = () => (globalThis.navigator?.locks ? globalThis.navigator.locks.request(`${name}:write`, f) : f());
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  };
  return {
    all: () => turn(async () => Object.values(await read())),
    get: (id) => turn(async () => (await read())[id] ?? null),
    /** Merges `patch` into record `id` (made when there is none) and returns the record. */
    put: (id, patch) => turn(async () => { const all = await read(); all[id] = { ...all[id], ...patch, id }; await write(all); return all[id]; }),
    del: (id) => turn(async () => { const all = await read(); delete all[id]; await write(all); }),
  };
}
