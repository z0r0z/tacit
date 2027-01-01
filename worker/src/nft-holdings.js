// Who holds each card the shop sells (dapp/shop/cards-app.js "Your cards"): Project Zombi (Zombis and the Zorgified hybrids, one contract) and zOrgz, kept from
// our own Ethereum node so a page asks once for a wallet's cards instead of asking each collection who holds ten thousand ids.
//   - a collection whose whole history the node keeps (Project Zombi, deployed at block 26,522,755) is replayed from its Transfer logs from its deploy block;
//   - one older than the node's history (zOrgz) is read once as a snapshot of every id's owner at one block (Multicall3), then followed by its Transfer logs.
// Each cron tick reads the logs since the last block it took in (a few blocks under the head), so a reorg near the tip is not taken in. A range the node will not give
// keeps what came before it and is tried again next tick. Nothing here is a secret: it is the public owner of each public card.
//
// KV: nft:<key> = { block, owners: { id: owner } } (lowercase addresses; a burned id is absent).
//
// Rarity, as OpenSea ranks it (OpenRarity): each card's traits are read once from its own tokenURI (Multicall3, a few hundred a tick, then only new cards). Within a
// group (Zombis, Zorgified Zombis, zOrgz), a trait's information content is -log2 of the share of cards with that value (a card without the trait counts as "none",
// and the number of traits a card has is itself a trait); numeric traits (Tier, ids) are left out, as OpenRarity does. A card's score is the sum over every trait type,
// divided by the group's entropy, and rank 1 is the highest score (cards with equal scores share a rank).
// KV: nft:traits:<key> = { id: [[type, value], ...] } (text traits only), nft:rank:<group> = { n, at, ranks: { id: rank } }.

export const NFT_SETS = [
  { key: 'zombi', address: '0x000000000000765241e6295cd414deabd647a1a1', deployBlock: 26522755, ranges: [[1, 10000], [1000000, 1009999]] },
  { key: 'zorgz', address: '0x00000000008835cef3e0d2333695f288ee6b63a6', ids: [0, 9999], ranges: [[0, 9999]] },
  // Milady Maker: a plain ERC-721 whose pictures and traits are on its own web server, not on chain. Its owners are read the zOrgz way (a snapshot, then the logs); its traits
  // come from `metaUrl` (read politely, a few hundred a tick, kept) and its pictures are made small on request (worker/src/nft-art-http.js from `imageUrl`).
  { key: 'milady', address: '0x5af0d9827e0c53e4799bb226655a1de152a425a5', ids: [0, 9999], ranges: [[0, 9999]],
    metaUrl: (id) => `https://www.miladymaker.net/milady/json/${id}`, imageUrl: (id) => `https://www.miladymaker.net/milady/${id}.png` },
  // Project AEON: a plain ERC-721 (3,333 cards) whose metadata and pictures are pinned to IPFS, one folder CID for each (read from a live tokenURI, confirmed the same
  // for every id); templated here the same way as Milady's own server. ipfs.filebase.io (the dapp's usual gateway) cannot answer for this CID within any reasonable
  // time (checked directly, repeatedly: a plain timeout, not a one-off); ipfs.orbitor.dev answers it in under a second.
  { key: 'aeon', address: '0xc374a204334d4edd4c6a62f0867c752d65e9579c', ids: [1, 3333], ranges: [[1, 3333]],
    metaUrl: (id) => `https://ipfs.orbitor.dev/ipfs/bafybeie63jlvjy46pnltbkkytjsi5r6fsmimvlmdmtxhyntprjhsjdrqvi/${id}`,
    imageUrl: (id) => `https://ipfs.orbitor.dev/ipfs/bafybeie7t5ehlwnhs5jh3r5pbqx7q2gvjpvzgm3zsftxxwrupzsaiemlpq/${id}.png` },
  // FACE Contributors: the vanity-address sale's own cards (VanityTacSale, deployed in block 26388200): one for each address that bought, ids 1 up (93 at the time of writing), the picture and
  // text on chain in tokenURI. Its owners are read from the Transfer logs since the deploy (as Zombi's are), so no id range has to be scanned and any id the sale mints is found. `noRarity`: no ranks (its cards are not a trait set), and reading each card's tokenURI costs about 7M gas, which the traits step must never batch.
  { key: 'face', address: '0x000000effdc3c95de4385781007bb89467182050', deployBlock: 26388200, ranges: [[1, 100000]], noRarity: true },
  // Bad Habits (deployed in block 26699807): ids 1 to 1000, minted in any order, pictures and text on chain in tokenURI. Owners come from the Transfer logs since the deploy. `noRarity`: a tokenURI costs about 3M gas.
  { key: 'habit', address: '0xcbd7eee922ae52f536ac0589e0f8d768975e5649', deployBlock: 26699807, ranges: [[1, 1000]], noRarity: true },
];
// The rest of what the shop sells (dapp/shop/cards.js WIDE): kept the same way, in an index of their own (worker/src/index.js nftWide), for a wallet's whole gallery
// (GET /nft/holdings?all=1). Normies are read as zOrgz are. The vanity market and the two name registries mint ids that are 256-bit hashes, and all three are older than our node's
// logs: the market starts from the few tokens still held when those begin (`older`, read once from its logs since its first block, 19,651,442; who holds each is asked of the market), and a
// registry's older blocks are read once from a node that has them (`past`, below).
const VANITY_OLDER = [
  '0x276ce87e04b7a74a69e2898689d5f5f55623dca45ca9df4486f9ff039df4a359', '0x276ce87e04b7a74a69e2898689d5f5f55623dca4921e0244ddeeff032b419ab3',
  '0x276ce87e04b7a74a69e2898689d5f5f55623dca4a57eb0ef9086d9002834b6c5', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf80401cab0d5a26e025518d19a',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf804d238eaa68b94021a059b78', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf80cf9e9106cbccb0007e7f61b',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf82567a13bc0a38f03e44a06a3', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf82a075f15848532003a256517',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf82d5e22c67b6dff039289b66f', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf83423919c9aa3be0020403f6e',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf84098d38066791702e2339518', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf840c39d3e5e41e2004f773184',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf844404871a2914f010e487329', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf844d2ab5bde830801c4b42bbc',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf84d1ce0e867b0d803ba21ac4b', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8515ee6620e344b03c631d0e5',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf85a9b7e2a7bca5a01c1cfae0c', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf85bc5f60be8c759034e4efa32',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf85df4896d41e385034ae29739', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf87a0b52589abe570180ba8e95',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf87e33dcb4ee7d2a03bd47ff03', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf88effbdc84e33f303fd5f32c5',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8936d94d5a00afb0099840ba7', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf89aa7f1bcbff92f00cd53f154',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf89cc35baf8d47a600a81c5ec6', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8a2230000fb628801578cc0ac',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8a24dfc020bb79002024c35e1', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8a26ab83c1beb0603ad52438a',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8a84a9d302994910270927adc', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8a9d7bcf573aae70209e7c862',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8aa562e0fb6b5f9025f679043', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8bcd3b28e37c04f02c235e39d',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8c3ab16d5cacf70033a298aa9', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8c736b650e722f2006ded63d4',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8cfac8af8811c7302641fe51a', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8d0c06216a5a63403607f8d02',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8d200064ddc139303ed87015a', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8d231be088286d4021a57c516',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8e2e05582b2b173024c90fae3', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8e52bc314f7ae72003222c1ca',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8ef10dbc741bfe000a21afb5e', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8f33e90ded54d64010fd6d87e',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8f58f67f27d823902c452bc47', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8fcb3bdc4f85143001246918e',
  '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8fd0abad1ff76fc00d7a35bb8', '0x2c8b14a270eb080c2662a12936bb6b2babf15bf8fd69fc4a25182302f1705987',
  '0x85ca9c1e9dbe2a150b54b966d263ea06cae52f90000000000000000000000000', '0xb42bf32cd9bb25083e92bba67b6ad096669375dd000000000000000000000000',
];
export const NFT_WIDE = [
  { key: 'normies', address: '0x9eb6e2025b64f340691e424b7fe7022ffde12438', ids: [0, 9999], ranges: [[0, 9999]], noRarity: true },
  { key: 'vanity', address: '0x000000000000b361194cfe6312ee3210d53c15aa', deployBlock: 25998000, older: VANITY_OLDER, noRarity: true },
  { key: 'wns', address: '0x0000000000696760e15f265e828db644a0c242eb', deployBlock: 24360416, noRarity: true },
  { key: 'gns', address: '0x9d51d507bc7264d4fe8ad1cf7fe191933a0a81d6', deployBlock: 25403689, noRarity: true },
];
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const HYBRID_OFFSET = 1000000;
// the groups ranked apart: a Zorgified Zombi wears different traits from a Zombi
export const groupOf = (key, id) => (key === 'zombi' ? (Number(id) >= HYBRID_OFFSET ? 'zorgified' : 'zombi') : key);

// OpenRarity over `traits` ({ id: [[type, value], ...] }): -> { id: rank } (1 = rarest), equal scores sharing a rank
export function rarityRanks(traits) {
  const ids = Object.keys(traits), n = ids.length;
  if (!n) return {};
  const COUNT = '\u0000trait count', NONE = '\u0000none';
  const types = new Set([COUNT]);
  for (const id of ids) for (const [t] of traits[id]) types.add(t);
  const valueOf = (id) => { const m = new Map(traits[id].map(([t, v]) => [t, String(v)])); m.set(COUNT, String(traits[id].length)); return m; };
  const vals = new Map(ids.map((id) => [id, valueOf(id)]));
  const counts = new Map([...types].map((t) => [t, new Map()]));
  for (const id of ids) for (const t of types) { const v = vals.get(id).get(t) ?? NONE, c = counts.get(t); c.set(v, (c.get(v) || 0) + 1); }
  let entropy = 0;
  for (const t of types) for (const c of counts.get(t).values()) { const p = c / n; entropy -= p * Math.log2(p); }
  const score = new Map(ids.map((id) => {
    let ic = 0;
    for (const t of types) ic -= Math.log2(counts.get(t).get(vals.get(id).get(t) ?? NONE) / n);
    return [id, entropy > 0 ? ic / entropy : 0];
  }));
  const sorted = [...ids].sort((a, b) => score.get(b) - score.get(a) || Number(a) - Number(b));
  const ranks = {};
  let rank = 0, prev = null;
  sorted.forEach((id, i) => { const sc = Math.round(score.get(id) * 1e9); if (sc !== prev) { rank = i + 1; prev = sc; } ranks[id] = rank; });
  return ranks;
}

// a tokenURI's text traits: [[type, value], ...] (numeric values, as OpenRarity, left out); null when it cannot be read
// the text traits of a card's JSON (already parsed): [[type, value], ...], numeric ones left out as OpenRarity does; null when it has no attributes list
export function textTraitsOf(m) {
  if (!m || typeof m !== 'object' || !Array.isArray(m.attributes)) return null;
  return m.attributes.filter((a) => a && typeof a.trait_type === 'string' && typeof a.value === 'string' && a.display_type == null).map((a) => [a.trait_type, a.value]);
}
export function textTraits(uri) {
  try {
    const s = String(uri || '');
    const json = s.startsWith('data:application/json;base64,') ? atob(s.slice(29)) : s.startsWith('data:application/json,') ? decodeURIComponent(s.slice(22)) : null;
    if (json == null) return null;
    const m = JSON.parse(json);
    return textTraitsOf({ attributes: Array.isArray(m.attributes) ? m.attributes : [] });
  } catch { return null; }
}
function decodeStr(hex) {
  const h = strip(hex || '');
  if (h.length < 128) return null;
  const off = Number(BigInt('0x' + h.slice(0, 64))) * 2, len = Number(BigInt('0x' + h.slice(off, off + 64))) * 2;
  const bytes = h.slice(off + 64, off + 64 + len).match(/../g) || [];
  return new TextDecoder().decode(Uint8Array.from(bytes, (b) => parseInt(b, 16)));
}
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const ZERO = '0x0000000000000000000000000000000000000000';
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const strip = (h) => String(h).replace(/^0x/, '').toLowerCase();
const hex = (n) => '0x' + Number(n).toString(16);

// Multicall3 aggregate3 (allowFailure) of `to.ownerOf(id)` for each id, and its answer read back: -> [owner | null]
function encodeOwners(to, ids, sel = '6352211e') {
  let head = '', tail = '', off = ids.length * 32;
  for (const [i, id] of ids.entries()) {
    const d = sel + word(id);
    const body = strip(Array.isArray(to) ? to[i] : to).padStart(64, '0') + word(1) + word(96) + word(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0');
    head += word(off); tail += body; off += body.length / 2;
  }
  return '0x82ad56cb' + word(32) + word(ids.length) + head + tail;
}
// each call's whole answer (or null): for tokenURI
function decodeAnswers(out, n) {
  const h = strip(out), at = (i) => Number(BigInt('0x' + h.slice(64 * i, 64 * (i + 1))));
  if (at(1) !== n) throw new Error('not this batch');
  return Array.from({ length: n }, (_, i) => {
    const e = 2 + at(2 + i) / 32, ok = at(e) === 1, b = e + at(e + 1) / 32, len = at(b);
    return ok && len ? '0x' + h.slice(64 * (b + 1), 64 * (b + 1) + len * 2) : null;
  });
}
function decodeOwners(out, n) {
  const h = strip(out), at = (i) => Number(BigInt('0x' + h.slice(64 * i, 64 * (i + 1))));
  if (at(1) !== n) throw new Error('not this batch');
  return Array.from({ length: n }, (_, i) => {
    const e = 2 + at(2 + i) / 32, ok = at(e) === 1, b = e + at(e + 1) / 32, len = at(b);
    return ok && len >= 32 ? '0x' + h.slice(64 * (b + 1) + 24, 64 * (b + 1) + 64) : null;
  });
}

// `rpc(method, params)` -> result (throws on an error). `logSpan`: the widest log range asked at once (the node gives 45,000).
// `pin()` (optional) -> an rpc bound to one node, for a whole catch-up: the head and the logs read from the same node, so a node behind the others cannot make
// a range look empty. `maxFails`: a card whose traits fail this many times is left out of the ranking rather than tried every tick.
// A collection served over http (`set.metaUrl`): its traits are read from its own server, `httpPerTick` cards a tick, `httpConcurrency` at a time with `httpGapMs` between rounds,
// so its server is asked politely; a server that answers badly (a refusal, a timeout) is left alone until the next tick and never counted against a card.
const defaultHttpJson = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { transient: true });
  const text = await r.text();
  if (text.length > 200000) throw new Error('answer too large');
  return JSON.parse(text);
};
// `past` ({ below, rpc, span, least }): the blocks before `below`, which the node behind `rpc` does not keep, are asked of `past.rpc`, `past.span` at a time, and half as many (down to `least`) from
// then on when it will not give so many at once. They are read once: where a collection has got to is kept every `keepMs`, and when it stops.
export function makeNftHoldings({ kv, rpc, pin = null, past = null, sets = NFT_SETS, logSpan = 40000, confirm = 3, batch = 500, traitBatch = 25, traitsPerTick = 6000, maxFails = 3, httpJson = defaultHttpJson, httpPerTick = 240, httpConcurrency = 4, httpGapMs = 150, keepMs = 5000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} }) {
  const mem = new Map(), least = past?.least ?? 1000;
  let running = null, wide = past?.span;
  const load = async (key) => { if (mem.has(key)) return mem.get(key); const s = await kv.get(`nft:${key}`); try { const v = s ? JSON.parse(s) : null; if (v) mem.set(key, v); return v; } catch { return null; } };
  const save = async (key, st) => { mem.set(key, st); await kv.put(`nft:${key}`, JSON.stringify(st)); };

  async function snapshot(set, block, rpc) {
    const owners = {};
    const ids = set.older ? set.older.map((x) => BigInt(x).toString()) : [];
    if (!set.older) for (let i = set.ids[0]; i <= set.ids[1]; i++) ids.push(i);
    for (let i = 0; i < ids.length; i += batch) {
      const part = ids.slice(i, i + batch);
      const out = decodeOwners(await rpc('eth_call', [{ to: MULTICALL3, data: encodeOwners(set.address, part) }, hex(block)]), part.length);
      part.forEach((id, k) => { if (out[k] && out[k] !== ZERO) owners[id] = out[k]; });
    }
    return { block, owners };
  }

  // the Transfer logs over [from, to], applied in order: to the zero address is a burn, from it a mint
  function apply(st, logs, set = null) {
    const inRange = (id) => !set?.ranges || set.ranges.some(([a, b]) => id >= BigInt(a) && id <= BigInt(b));
    const placed = (Array.isArray(logs) ? logs : []).filter((l) => l && !l.removed && (!set || String(l.address || '').toLowerCase() === set.address)).map((l) => ({ l, at: Number(BigInt(l.blockNumber)) * 1e6 + Number(BigInt(l.logIndex)) })).sort((a, b) => a.at - b.at);
    for (const { l } of placed) {
      const t = l.topics || [];
      if (t[0] !== TRANSFER || t.length < 4) continue;
      let idBig;
      try { idBig = BigInt(t[3]); } catch { continue; }
      if (!inRange(idBig)) continue;
      const to = '0x' + strip(t[2]).slice(-40), id = idBig.toString();
      if (to === ZERO) delete st.owners[id]; else st.owners[id] = to;
    }
  }

  async function catchUp(set) {
    const r = pin ? await pin() : rpc;                     // one node for the whole pass
    const head = Number(BigInt(await r('eth_blockNumber', []))) - confirm;
    let st = await load(set.key);
    if (!st) {
      st = set.deployBlock ? { block: set.deployBlock - 1, owners: set.older ? (await snapshot(set, head, r)).owners : {} } : await snapshot(set, head, r);
      await save(set.key, st);
      log(`nft ${set.key}: started at block ${st.block} (${Object.keys(st.owners).length} held)`);
    }
    let kept = Date.now(), news = false;
    while (st.block < head) {
      const from = st.block + 1, gone = past && from < past.below, to = Math.min(head, gone ? Math.min(st.block + wide, past.below - 1) : st.block + logSpan);
      let logs;
      try { logs = await (gone ? past.rpc : r)('eth_getLogs', [{ address: set.address, fromBlock: hex(from), toBlock: hex(to), topics: [TRANSFER] }]); }
      catch (e) {
        if (gone && wide > least) { wide = Math.max(least, wide >> 1); continue; }
        log(`nft ${set.key}: logs ${from}-${to} not given (${String(e.message || e).slice(0, 120)}); next tick`); break;
      }
      if (!Array.isArray(logs)) { log(`nft ${set.key}: logs ${from}-${to} not a list; next tick`); break; }
      apply(st, logs, set);
      st.block = to; news = true;
      if (Date.now() - kept >= keepMs) { await save(set.key, st); kept = Date.now(); news = false; }
    }
    if (news) await save(set.key, st);
    return st;
  }

  // traits for the cards not read yet (up to traitsPerTick a tick), then the ranks of each group whose traits are all in
  const rankMem = new Map();
  async function rarity(set, st) {
    const tk = `nft:traits:${set.key}`;
    let traits = {};
    try { traits = JSON.parse((await kv.get(tk)) || '{}') || {}; } catch { traits = {}; }
    let fails = {};
    try { fails = JSON.parse((await kv.get(`nft:traitfail:${set.key}`)) || '{}') || {}; } catch { fails = {}; }
    const missing = Object.keys(st.owners).filter((id) => !traits[id] && (fails[id] || 0) < maxFails).slice(0, set.metaUrl ? httpPerTick : traitsPerTick);
    let gained = 0, failed = 0;
    if (set.metaUrl) {
      let bad = 0;
      for (let i = 0; i < missing.length && bad < 8; i += httpConcurrency) {
        await Promise.all(missing.slice(i, i + httpConcurrency).map(async (id) => {
          try { const t = textTraitsOf(await httpJson(set.metaUrl(id))); if (t) { traits[id] = t; gained++; bad = 0; } else { fails[id] = (fails[id] || 0) + 1; failed++; } }
          catch (e) { if (e?.transient || e?.name === 'TimeoutError' || /fetch failed|network|abort/i.test(e?.message || '')) bad++; else { fails[id] = (fails[id] || 0) + 1; failed++; } }
        }));
        await sleep(httpGapMs);
      }
      if (bad >= 8) log(`nft ${set.key}: the metadata server is not answering well; next tick`);
    } else for (let i = 0; i < missing.length; i += traitBatch) {
      const part = missing.slice(i, i + traitBatch);
      let out;
      try { out = decodeAnswers(await rpc('eth_call', [{ to: MULTICALL3, data: encodeOwners(set.address, part, 'c87b56dd') }, 'latest']), part.length); }
      catch (e) { log(`nft ${set.key}: traits not read (${String(e.message || e).slice(0, 120)}); next tick`); break; }
      part.forEach((id, k) => { const t = out[k] ? textTraits(decodeStr(out[k])) : null; if (t) { traits[id] = t; gained++; } else { fails[id] = (fails[id] || 0) + 1; failed++; } });
    }
    if (gained) await kv.put(tk, JSON.stringify(traits));
    if (failed) await kv.put(`nft:traitfail:${set.key}`, JSON.stringify(fails));
    // a group is ranked once every card in it has its traits (a part-read group would rank wrong); again whenever it grows
    const groups = new Map();
    // a card whose traits keep failing is left out of its group's ranking (rather than keeping the whole group unranked)
    for (const id of Object.keys(st.owners)) { if (!traits[id] && (fails[id] || 0) >= maxFails) continue; const g = groupOf(set.key, id); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(id); }
    for (const [g, ids] of groups) {
      if (!ids.every((id) => traits[id])) continue;
      const prev = rankMem.get(g) || JSON.parse((await kv.get(`nft:rank:${g}`)) || 'null');
      if (prev && prev.n === ids.length) { rankMem.set(g, prev); continue; }
      const ranks = rarityRanks(Object.fromEntries(ids.map((id) => [id, traits[id]])));
      const v = { n: ids.length, at: st.block, ranks };
      rankMem.set(g, v);
      await kv.put(`nft:rank:${g}`, JSON.stringify(v));
      log(`nft ${g}: ranked ${ids.length}`);
    }
  }

  return {
    // one pass over every collection; a pass already running is joined, not doubled
    tick() {
      return (running ||= (async () => {
        try { for (const s of sets) { const st = await catchUp(s).catch((e) => { log(`nft ${s.key}: ${e.message}`); return null; }); if (st && !s.noRarity) await rarity(s, st).catch((e) => log(`nft ${s.key} rarity: ${e.message}`)); } }
        finally { running = null; }
      })());
    },
    // -> { n, ranks: { id: rank } } for a group ('zombi' | 'zorgified' | 'zorgz'), only the ids asked when `ids` is given; null before the group is ranked
    async ranks(group, ids = null) {
      const v = rankMem.get(group) || JSON.parse((await kv.get(`nft:rank:${group}`)) || 'null');
      if (!v) return null;
      rankMem.set(group, v);
      if (!ids) return { n: v.n, ranks: v.ranks };
      return { n: v.n, ranks: Object.fromEntries(ids.filter((id) => v.ranks[id] != null).map((id) => [id, v.ranks[id]])) };
    },
    // -> { cards: [{ collection, tokenId }], blocks: { key: block }, pending?: [key] } for `owner`; null when no collection has been read yet
    // A collection not read yet (a new one, before its first snapshot) holds nothing back for the others: it is named in `pending`, and null comes only when none has been read.
    async holdings(owner) {
      const who = String(owner).toLowerCase(), cards = [], blocks = {}, pending = [];
      for (const s of sets) {
        const st = await load(s.key);
        if (!st) { pending.push(s.key); continue; }
        blocks[s.key] = st.block;
        for (const [id, o] of Object.entries(st.owners)) if (o === who) cards.push({ collection: s.address, tokenId: id });
      }
      if (pending.length === sets.length) return null;
      return pending.length ? { cards, blocks, pending } : { cards, blocks };
    },
    // does `who` hold card `id` of `collection`, by the index: true | false, or null when that collection has not been read (or is not one of these)
    async heldBy(collection, id, who) {
      const s = sets.find((x) => x.address.toLowerCase() === String(collection).toLowerCase());
      if (!s) return null;
      const st = await load(s.key);
      return st ? st.owners[String(id)] === String(who).toLowerCase() : null;
    },
    _apply: apply, _encodeOwners: encodeOwners, _decodeOwners: decodeOwners,
  };
}
