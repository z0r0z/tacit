// What the shop has sold: every `Sold` event of TacitShop (one is emitted for every sale, public or private, from `_deliver`), kept by the cron from our own node so a page
// asks one endpoint for the recent sales, the totals and a card's last sale instead of reading the shop's logs. Only what a price history needs is kept: when, which card, the
// currency, the price and the fee. The buyer, the recipient and whether the seller was paid in the pool are in the event and are NOT kept or given out.
//
//   KV: shop:sales:state = { block, v, shop }  (the last block taken in, a few under the head, and the shops it covers: a copy of other shops is dropped and their logs read again from
//                                 the first of their blocks, because a shop added later opened at a block the copy is already past)
//       shop:sales       = [[block, logIndex, ts, collection, tokenId, eth, price, fee, tx], ...] oldest first, the newest `maxKeep` (price and fee as decimal strings; tx is the
//                          transaction hash, 64 hex digits without 0x, '' when unknown). Written only when a pass found a sale.
//       shop:sales:state = { block, v }  v = 2 once every row carries its tx (rows from before that are patched by one re-read of their blocks)
export const SOLD = '0x355a0781c6b4df8ad26af209e2e9b083bc0f17116f577b338b2157ceb7305cc6';   // Sold(bytes32 indexed listing, address indexed collection, uint256 indexed tokenId, bytes32 order, address recipient, bool eth, uint256 price, uint256 fee, bool shielded)
// The royalty shop's own Sold: the same up to the fee, then what the collection's creator was paid and the address it went to, then `shielded`. A different signature, so a
// different first topic; both are read, and a royalty sale carries its royalty into the sales index.
export const SOLD_V2 = '0x19cf451f71edfb1c08dbeaa604bf378bc9eb3fb86cfd2227495bd479d37e3a97';
export const SOLD_TOPICS = [SOLD, SOLD_V2];
const strip = (h) => String(h || '').replace(/^0x/, '');
const hex = (n) => '0x' + n.toString(16);

// one Sold log -> [block, logIndex, collection, tokenId, eth, price, fee, royalty] (no timestamp yet), or null for anything that is not a well-formed Sold of a shop this
// index reads. `shop` is one address or a list of them. A first-shop sale has no royalty, so it carries '0'.
export function decodeSold(l, shop) {
  try {
    const shops = (Array.isArray(shop) ? shop : [shop]).filter(Boolean).map((a) => String(a).toLowerCase());
    if (!l || l.removed || !shops.includes(String(l.address).toLowerCase()) || l.topics.length !== 4) return null;
    const v2 = l.topics?.[0] === SOLD_V2;
    if (!v2 && l.topics?.[0] !== SOLD) return null;
    const d = strip(l.data);
    if (d.length !== 64 * (v2 ? 8 : 6)) return null;
    const word = (i) => BigInt('0x' + d.slice(64 * i, 64 * (i + 1)));
    const eth = word(2), price = word(3), fee = word(4), royalty = v2 ? word(5) : 0n;
    if (eth > 1n || price === 0n) return null;
    if (fee + royalty > price) return null;                    // a sale never pays out more than its price
    return [Number(BigInt(l.blockNumber)), Number(BigInt(l.logIndex)), '0x' + strip(l.topics[2]).slice(-40).toLowerCase(), BigInt(l.topics[3]).toString(), Number(eth), price.toString(), fee.toString(), royalty.toString()];
  } catch { return null; }
}

export const VERSION = 2;
// the transaction of a well-formed Sold log (64 hex digits, lower case, no 0x), or ''
export const txOf = (l) => { const h = strip(l?.transactionHash).toLowerCase(); return /^[0-9a-f]{64}$/.test(h) ? h : ''; };

// rpc(method, params) -> result; shop = TacitShop's address; fromBlock = the block it was deployed at
export function makeShopSales({ kv, rpc, pin = null, shop, fromBlock, confirm = 3, logSpan = 20000, maxKeep = 20000, ttl = 30000, now = () => Date.now(), log = () => {} }) {
  let list = null, st = null, listBlock = -1, loadedAt = -Infinity, running = null, ver = 0, memo = new Map(), cardIndex = null, mig = null;
  const shopKey = (Array.isArray(shop) ? shop : [shop]).filter(Boolean).map((a) => String(a).toLowerCase()).sort().join(',');
  const shops1 = (Array.isArray(shop) ? shop : [shop]).filter(Boolean).length === 1;
  const readState = async () => {
    // a state says which shops it covers; one from before that field (one shop was read then) is taken only while one shop is read now
    try { const s = JSON.parse((await kv.get('shop:sales:state')) || 'null'); return s && String(s.shop || (shops1 ? shopKey : '?')) === shopKey ? s : null; } catch { return null; }
  };
  const readRows = async () => { try { const x = JSON.parse((await kv.get('shop:sales')) || 'null'); return Array.isArray(x) ? x : null; } catch { return null; } };
  const bump = () => { ver++; memo = new Map(); cardIndex = null; };
  // The state is a small read, the rows a big one: the rows are read again only when the state says another isolate moved on. A request reads the state at most every `ttl`.
  async function load(force = false) {
    if (!force && st && list && now() - loadedAt < ttl) return;
    const s = await readState();
    if (s && (!list || s.block > listBlock)) { list = (await readRows()) || []; listBlock = s.block; bump(); }
    if (s) st = s;
    loadedAt = now();
  }

  // Rows from before the tx was kept: one re-read of the shop's Sold logs over the blocks they cover gives each its hash. Nothing is added or removed. Progress is kept
  // between ticks, and nothing is written until every range is read.
  async function migrate(r, upTo) {
    const rows = list;
    if (!rows.length) { st = { block: st.block, v: VERSION, shop: shopKey }; await kv.put('shop:sales:state', JSON.stringify(st)); return true; }
    mig ||= { next: rows[0][0], map: new Map() };
    while (mig.next <= upTo) {
      const to = Math.min(upTo, mig.next + logSpan - 1);
      let logs;
      try { logs = await r('eth_getLogs', [{ address: shop, fromBlock: hex(mig.next), toBlock: hex(to), topics: [SOLD_TOPICS] }]); }
      catch (e) { log(`shop sales: migration logs ${mig.next}-${to} not given (${String(e.message || e).slice(0, 100)}); next tick`); return false; }
      if (!Array.isArray(logs)) { log('shop sales: migration logs not a list; next tick'); return false; }
      for (const l of logs) { const d = decodeSold(l, shop); if (d) mig.map.set(`${d[0]}:${d[1]}`, txOf(l)); }
      mig.next = to + 1;
    }
    const patched = rows.map((x) => (x.length >= 9 ? x : [...x, mig.map.get(`${x[0]}:${x[1]}`) || '']));
    mig = null;
    list = patched; bump();
    await kv.put('shop:sales', JSON.stringify(patched));
    st = { block: st.block, v: VERSION, shop: shopKey };
    await kv.put('shop:sales:state', JSON.stringify(st));
    return true;
  }

  async function pass() {
    const r = pin ? await pin() : rpc;
    const head = Number(BigInt(await r('eth_blockNumber', []))) - confirm;
    await load(true);
    if (!st) { st = { block: fromBlock - 1, v: VERSION, shop: shopKey }; list = list || []; listBlock = st.block; bump(); await kv.put('shop:sales:state', JSON.stringify(st)); }
    if (st.v !== VERSION && !(await migrate(r, st.block))) return st;
    let sales = list;
    while (st.block < head) {
      const from = st.block + 1, to = Math.min(head, st.block + logSpan);
      let logs;
      try { logs = await r('eth_getLogs', [{ address: shop, fromBlock: hex(from), toBlock: hex(to), topics: [SOLD_TOPICS] }]); }
      catch (e) { log(`shop sales: logs ${from}-${to} not given (${String(e.message || e).slice(0, 100)}); next tick`); break; }
      if (!Array.isArray(logs)) { log('shop sales: logs not a list; next tick'); break; }
      const got = [];
      for (const l of logs) { const d = decodeSold(l, shop); if (d) got.push([...d.slice(0, 7), txOf(l), d[7]]); }   // [...sale, tx, royalty]: the kept shape, with the royalty after it
      // each block's time, once
      const times = new Map();
      for (const b of new Set(got.map((g) => g[0]))) {
        const blk = await r('eth_getBlockByNumber', [hex(b), false]);
        const ts = blk?.timestamp ? Number(BigInt(blk.timestamp)) : 0;
        if (!ts) { log(`shop sales: no time for block ${b}; next tick`); return st; }
        times.set(b, ts);
      }
      // a sale already kept (a restart between the two writes reads a range again): the rows from this range's first block on
      const seen = new Set();
      for (let i = sales.length - 1; i >= 0 && sales[i][0] >= from; i--) seen.add(`${sales[i][0]}:${sales[i][1]}`);
      let added = 0;
      for (const g of got.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
        if (seen.has(`${g[0]}:${g[1]}`)) continue;
        sales.push([g[0], g[1], times.get(g[0]), g[2], g[3], g[4], g[5], g[6], g[7], ...(g[8] && g[8] !== '0' ? [g[8]] : [])]);
        added++;
      }
      if (sales.length > maxKeep) { sales = sales.slice(-maxKeep); added++; }
      // the big value is written only when there is a new sale; the state (small) says how far the node was read
      if (added) { list = sales; bump(); await kv.put('shop:sales', JSON.stringify(sales)); }
      st = { block: to, v: VERSION, shop: shopKey };
      listBlock = to;
      await kv.put('shop:sales:state', JSON.stringify(st));
    }
    return st;
  }

  const toRow = (s) => ({ c: s[3], id: s[4], eth: s[5] === 1, price: s[6], fee: s[7], at: s[2], ...(s[9] ? { royalty: s[9] } : {}) });

  return {
    // one pass over the new blocks; a pass already running is joined
    tick() { return (running ||= pass().finally(() => { running = null; })); },
    // The kept rows as they are (oldest first; no buyer, no recipient in them) and the block they are read to, or null before the first pass. Callers must not change them.
    async rows() { await load(); if (!list || !st) return null; return { rows: list, block: st.block, ver }; },
    // The kept sales of one card, oldest first: [{ tx ('0x' + 64 hex), block, logIndex, price, eth }]. Only what a card's history needs: not who bought.
    async ofCard(c, id) {
      await load();
      if (!list) return [];
      if (!cardIndex) {
        cardIndex = new Map();
        for (const s of list) { if (!s[8]) continue; const k = `${s[3]}:${s[4]}`; (cardIndex.get(k) || cardIndex.set(k, []).get(k)).push({ tx: '0x' + s[8], block: s[0], logIndex: s[1], price: s[6], eth: s[5] === 1 }); }
      }
      return cardIndex.get(`${String(c).toLowerCase()}:${String(BigInt(id))}`) || [];
    },
    // -> { sales: newest first, stats } or null before the first pass has run. `c` and `id` narrow the list to one collection or one card; `limit` is at most 50
    async view({ limit = 10, c = null, id = null } = {}) {
      await load();
      const all = list;
      if (!all || !st) return null;
      const lc = c ? String(c).toLowerCase() : null, want = id != null ? String(id) : null;
      const pick = (s) => (!lc || s[3] === lc) && (want == null || s[4] === want);
      const sales = [];
      for (let i = all.length - 1; i >= 0 && sales.length < Math.max(1, Math.min(50, limit)); i--) if (pick(all[i])) sales.push(toRow(all[i]));
      // totals over every kept sale of what was asked about (a whole collection, or the lot); the same ask is not added up twice for the same rows
      const mk = `${lc}:${want}`;
      let stats = memo.get(mk);
      if (!stats) {
        let count = 0, tacVol = 0n, ethVol = 0n, tacN = 0, ethN = 0;
        const by = {};
        for (const s of all) {
          if (lc && s[3] !== lc) continue;
          if (want != null && s[4] !== want) continue;
          count++;
          const p = BigInt(s[6]);
          const b = (by[s[3]] ||= { count: 0, tac: 0n, eth: 0n });
          b.count++;
          if (s[5]) { ethVol += p; ethN++; b.eth += p; } else { tacVol += p; tacN++; b.tac += p; }
        }
        stats = { count, tac: { count: tacN, volume: tacVol.toString() }, eth: { count: ethN, volume: ethVol.toString() }, byCollection: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { count: v.count, tac: v.tac.toString(), eth: v.eth.toString() }])) };
        if (memo.size < 200) memo.set(mk, stats);
      }
      return { sales, stats, block: st.block };
    },
  };
}
