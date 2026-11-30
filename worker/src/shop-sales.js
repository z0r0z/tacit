// What the shop has sold: every `Sold` event of TacitShop (one is emitted for every sale, public or private, from `_deliver`), kept by the cron from our own node so a page
// asks one endpoint for the recent sales, the totals and a card's last sale instead of reading the shop's logs. Only what a price history needs is kept: when, which card, the
// currency, the price and the fee. The buyer, the recipient and whether the seller was paid in the pool are in the event and are NOT kept or given out.
//
//   KV: shop:sales:state = { block }  (the last block taken in, a few under the head)
//       shop:sales       = [[block, logIndex, ts, collection, tokenId, eth, price, fee], ...] oldest first, the newest `maxKeep` (price and fee as decimal strings)
export const SOLD = '0x355a0781c6b4df8ad26af209e2e9b083bc0f17116f577b338b2157ceb7305cc6';   // Sold(bytes32 indexed listing, address indexed collection, uint256 indexed tokenId, bytes32 order, address recipient, bool eth, uint256 price, uint256 fee, bool shielded)
const strip = (h) => String(h || '').replace(/^0x/, '');
const hex = (n) => '0x' + n.toString(16);

// one Sold log -> [block, logIndex, collection, tokenId, eth, price, fee] (no timestamp yet), or null for anything that is not a well-formed Sold of this shop
export function decodeSold(l, shop) {
  try {
    if (!l || l.removed || String(l.address).toLowerCase() !== String(shop).toLowerCase() || l.topics?.[0] !== SOLD || l.topics.length !== 4) return null;
    const d = strip(l.data);
    if (d.length !== 64 * 6) return null;
    const word = (i) => BigInt('0x' + d.slice(64 * i, 64 * (i + 1)));
    const eth = word(2), price = word(3), fee = word(4);
    if (eth > 1n || price === 0n) return null;
    return [Number(BigInt(l.blockNumber)), Number(BigInt(l.logIndex)), '0x' + strip(l.topics[2]).slice(-40).toLowerCase(), BigInt(l.topics[3]).toString(), Number(eth), price.toString(), fee.toString()];
  } catch { return null; }
}

// rpc(method, params) -> result; shop = TacitShop's address; fromBlock = the block it was deployed at
export function makeShopSales({ kv, rpc, pin = null, shop, fromBlock, confirm = 3, logSpan = 20000, maxKeep = 20000, log = () => {} }) {
  let list = null, running = null;
  const readList = async () => { if (list) return list; try { list = JSON.parse((await kv.get('shop:sales')) || 'null'); } catch { list = null; } return list; };
  const state = async () => { try { return JSON.parse((await kv.get('shop:sales:state')) || 'null'); } catch { return null; } };

  async function pass() {
    const r = pin ? await pin() : rpc;
    const head = Number(BigInt(await r('eth_blockNumber', []))) - confirm;
    let st = (await state()) || { block: fromBlock - 1 };
    let sales = (await readList()) || [];
    while (st.block < head) {
      const from = st.block + 1, to = Math.min(head, st.block + logSpan);
      let logs;
      try { logs = await r('eth_getLogs', [{ address: shop, fromBlock: hex(from), toBlock: hex(to), topics: [SOLD] }]); }
      catch (e) { log(`shop sales: logs ${from}-${to} not given (${String(e.message || e).slice(0, 100)}); next tick`); break; }
      if (!Array.isArray(logs)) { log('shop sales: logs not a list; next tick'); break; }
      const got = logs.map((l) => decodeSold(l, shop)).filter(Boolean);
      // each block's time, once
      const times = new Map();
      for (const b of new Set(got.map((g) => g[0]))) {
        const blk = await r('eth_getBlockByNumber', [hex(b), false]);
        const ts = blk?.timestamp ? Number(BigInt(blk.timestamp)) : 0;
        if (!ts) { log(`shop sales: no time for block ${b}; next tick`); return finish(sales, st); }
        times.set(b, ts);
      }
      const seen = new Set(sales.slice(-500).map((s) => `${s[0]}:${s[1]}`));
      for (const g of got.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
        if (seen.has(`${g[0]}:${g[1]}`)) continue;
        sales.push([g[0], g[1], times.get(g[0]), g[2], g[3], g[4], g[5], g[6]]);
      }
      if (sales.length > maxKeep) sales = sales.slice(-maxKeep);
      list = sales;
      await kv.put('shop:sales', JSON.stringify(sales));
      st = { block: to };
      await kv.put('shop:sales:state', JSON.stringify(st));
    }
    return finish(sales, st);
  }
  function finish(sales, st) { list = sales; return st; }

  const toRow = (s) => ({ c: s[3], id: s[4], eth: s[5] === 1, price: s[6], fee: s[7], at: s[2] });

  return {
    // one pass over the new blocks; a pass already running is joined
    tick() { return (running ||= pass().finally(() => { running = null; })); },
    // -> { sales: newest first, stats } or null before the first pass has run. `c` and `id` narrow the list to one collection or one card; `limit` is at most 50
    async view({ limit = 10, c = null, id = null } = {}) {
      const all = await readList(), st = await state();
      if (!all || !st) return null;
      const lc = c ? String(c).toLowerCase() : null, want = id != null ? String(id) : null;
      const pick = (s) => (!lc || s[3] === lc) && (want == null || s[4] === want);
      const sales = [];
      for (let i = all.length - 1; i >= 0 && sales.length < Math.max(1, Math.min(50, limit)); i--) if (pick(all[i])) sales.push(toRow(all[i]));
      // totals over every kept sale of what was asked about (a whole collection, or the lot)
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
      return {
        sales,
        stats: { count, tac: { count: tacN, volume: tacVol.toString() }, eth: { count: ethN, volume: ethVol.toString() }, byCollection: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { count: v.count, tac: v.tac.toString(), eth: v.eth.toString() }])) },
        block: st.block,
      };
    },
  };
}
