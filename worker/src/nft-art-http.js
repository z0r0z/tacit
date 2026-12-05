// A card's picture and text for a collection served over http (Milady Maker): the JSON from the collection's own server (`set.metaUrl`) for its name, story and traits, and the
// picture from the address WE build for it (`set.imageUrl`, never the one the JSON names, so a collection's server cannot point this at another host), made into a small PNG
// (worker/src/png-thumb.js) and kept: in memory, and in the KV so a restart does not ask the collection's server again. -> the same { image, name, description, attributes }
// that /nft/art gives for an on-chain collection. At most `parallel` pictures are made at a time (each holds a few megabytes while it is worked), and a picture too big is refused.
import { thumbnail } from './png-thumb.js';
import { metaFields } from './nft-meta.js';

export function makeHttpArt({ kv, fetchImpl = fetch, mem = new Map(), width = 176, height = 220, bits = 6, parallel = 2, maxImage = 6e6, maxJson = 200000, timeoutMs = 20000, memMax = 600 }) {
  let active = 0;
  const waiting = [];
  const slot = async () => { if (active >= parallel) await new Promise((r) => waiting.push(r)); active++; };
  const free = () => { active--; waiting.shift()?.(); };
  const inflight = new Map();

  async function get(url, max, kind) {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: kind } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const len = Number(r.headers?.get?.('content-length') || 0);
    if (len > max) throw new Error('answer too large');
    const buf = new Uint8Array(await r.arrayBuffer());
    if (buf.length > max) throw new Error('answer too large');
    return buf;
  }
  async function make(set, id) {
    const json = JSON.parse(new TextDecoder().decode(await get(set.metaUrl(id), maxJson, 'application/json')));
    const png = await get(set.imageUrl(id), maxImage, 'image/png');
    await slot();
    let small;
    try { small = thumbnail(png, width, height, { bits }); } finally { free(); }
    return { image: 'data:image/png;base64,' + Buffer.from(small).toString('base64'), ...metaFields(json) };
  }
  return {
    // set: { key, metaUrl, imageUrl, ranges }; id: a decimal string already checked against the set's ranges
    async art(set, id) {
      const key = `${set.key}:${id}`;
      const hit = mem.get(key);
      if (hit) return hit;
      const stored = await kv?.get(`nft:art:${key}`).catch(() => null);
      if (stored) { try { const v = JSON.parse(stored); if (v?.image) { mem.set(key, v); return v; } } catch { /* made again */ } }
      if (!inflight.has(key)) inflight.set(key, make(set, id).then(async (v) => {
        if (mem.size >= memMax) mem.clear();
        mem.set(key, v);
        await kv?.put(`nft:art:${key}`, JSON.stringify(v)).catch(() => {});
        return v;
      }).finally(() => inflight.delete(key)));
      return inflight.get(key);
    },
  };
}
