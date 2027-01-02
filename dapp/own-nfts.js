// A wallet's own NFTs, for the pages that show them together: the Portfolio's gallery (front/gallery.js), the shop's Yours (shop/cards-app.js) and the profile picture (pfp.js, pfp-ui.js).
// The list names the wallet, and the pictures asked for together say whose they are, so our API is asked for both by the private route alone (private-route.js nftFetch), never in the open.
// A picture is kept on this device once seen: it is asked for once, and is there at once on the next of these pages.
const API = 'https://api.tacit.finance', KEPT = 'tacit-nft-art-v1', PICTURE = /^data:image\/(svg\+xml|png|gif|webp|jpeg)[;,]/;
// (Milady Maker's and Project AEON's pictures come from the collection's own server the first time, so they hold up none of the others)
const SLOW = ['0x5af0d9827e0c53e4799bb226655a1de152a425a5', '0xc374a204334d4edd4c6a62f0867c752d65e9579c'];

// The route's fetch, made anew for each try: one that failed leaves the road alone for a minute
export const road = () => import('/private-route.js?cb=5190c3fe').then((m) => m.nftFetch());
// (for the face by the wallet button, which every page reads and none needs: the forwarders alone, without the public relays the route falls back on)
export const near = () => import('/private-route.js?cb=5190c3fe').then((m) => m.nftFetch({ nostr: false }));

// Every NFT the wallet holds of the collections the shop sells: { cards: [{ collection, tokenId, kind, name?, address?, expires?, rank?, sale? }], counts, floors, stale }. Throws when it did not come.
export async function ownList(owner, { api = API, route = road, signal } = {}) {
  const r = await (await route())(`${api}/nft/holdings?owner=${String(owner).toLowerCase()}&all=1`, { signal }), j = await r.json().catch(() => null);
  if (!r.ok || !j?.ok || !Array.isArray(j.cards)) throw new Error(j?.error || `HTTP ${r.status}`);
  return j;
}

// ── the pictures kept on this device ──
let box = null, puts = 0;
const kept = () => (box ||= (globalThis.caches ? caches.open(KEPT) : Promise.resolve(null)).catch(() => null));
const place = (c, id) => `/_nft/${String(c).toLowerCase()}/${id}`;
export async function keptPicture(c, id) { try { return (await (await (await kept())?.match(place(c, id)))?.text()) || null; } catch { return null; } }
export async function keepPicture(c, id, image) {
  try {
    const b = await kept();
    await b?.put(place(c, id), new Response(image));
    // (once a visit, the oldest go when there are many)
    if (b && !puts++) setTimeout(async () => { const ks = await b.keys().catch(() => []); if (ks.length > 600) ks.slice(0, ks.length - 400).forEach((k) => b.delete(k).catch(() => {})); }, 10e3);
  } catch { /* asked for again next time */ }
}

// -> (collection, id) => its picture, or null when it could not be had. Those asked for at the same moment go together, sixteen to an envelope; told to wait it waits, and each is tried three times.
export function ownArt({ api = API, route = road, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const asked = new Map(), line = { quick: [], slow: [] }, running = {};
  async function pump(way) {
    if (running[way]) return;
    running[way] = true;
    await wait(40);                                  // (all that came into sight together are asked together)
    while (line[way].length) {
      const some = line[way].splice(0, 16), again = [], go = await route().catch(() => null);
      let rest = 0;
      await Promise.all(some.map(async (x) => {
        try {
          const r = await go(`${api}/nft/art?c=${x.c}&id=${x.id}`), j = await r.json().catch(() => null);
          if (r.status === 429) { rest = Math.max(rest, Math.min(30, Number(j?.retryAfter) || 5)); again.push(x); return; }
          if (!j?.ok || !PICTURE.test(j.image || '')) throw new Error('no picture');
          keepPicture(x.c, x.id, j.image); x.done(j.image);
        } catch { if (++x.tries < 3) again.push(x); else { asked.delete(x.k); x.done(null); } }
      }));
      if (again.length) { line[way].push(...again); await wait(rest ? rest * 1000 : 4000); }
    }
    running[way] = false;
  }
  return (collection, id) => {
    const c = String(collection).toLowerCase(), k = `${c}/${id}`;
    if (!asked.has(k)) asked.set(k, keptPicture(c, id).then((was) => was || new Promise((done) => { const way = SLOW.includes(c) ? 'slow' : 'quick'; line[way].push({ k, c, id, done, tries: 0 }); pump(way); })));
    return asked.get(k);
  };
}
