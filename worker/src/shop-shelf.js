// The vanity shop's shelf (contracts/src/VanityShop.sol), kept folded by the cron (a pass every few hours, not every tick) from our own node, so a page asks one endpoint for the shelf instead of reading the shop's logs
// from its first block. It is the snapshot the shop page already understands (dapp/shop/shelf.js: shelfSnapshot): for each id still for sale its last listing, and every sale, up to a
// settled block `to`. The page reads only the blocks after `to`, and a buy still asks the shop itself before anything is sent, so a shelf that is a few minutes behind cannot sell
// anything the shop would refuse. tools/vanity-shop-snapshot.mjs writes the same thing to dapp/shop/shelf-snapshot.json, the page's fallback when this endpoint does not answer.
//
//   KV: vanity:shelf = the snapshot, { v, shop, to, listed: [{ id, vanity, nonce, price, block }], sold: [log] }
import { shelfSnapshot, validSnapshot, logsFromSnapshot, TOPICS } from '../../dapp/shop/shelf.js';

const hex = (n) => '0x' + n.toString(16);
const TOPIC_LIST = Object.values(TOPICS);

// rpc(method, params) -> result; pin() -> an rpc bound to one node that answered, so a pass reads one node's view of the chain (optional)
export function makeShopShelf({ kv, rpc, pin = null, shop, fromBlock, confirm = 12, logSpan = 20000, reread = 15000, every = 6 * 3600 * 1000, now = () => Date.now(), log = () => {} }) {
  const lc = String(shop).toLowerCase();
  let cur = null, loaded = false, readAt = 0, running = null, caughtUpAt = -Infinity;

  // what is stored, and only if it is a snapshot of this shop: anything else is a first pass from the shop's first block. The pass that writes it keeps it in memory; an instance that
  // never runs the cron (the API may run as two) asks the store again every `reread` ms, and keeps what it had when the store gives nothing usable.
  async function load(fresh = false) {
    if (loaded && !(fresh && now() - readAt >= reread)) return cur;
    loaded = true; readAt = now();
    try { const s = validSnapshot(JSON.parse((await kv.get('vanity:shelf')) || 'null')); if (s && String(s.shop).toLowerCase() === lc && (!cur || s.to >= cur.to)) cur = s; } catch { /* the copy in memory stands */ }
    return cur;
  }

  async function pass() {
    const r = pin ? await pin() : rpc;
    const head = Number(BigInt(await r('eth_blockNumber', []))) - confirm;
    let snap = await load();
    let to = snap ? snap.to : fromBlock - 1;
    while (to < head) {
      const from = to + 1, upto = Math.min(head, to + logSpan);
      let logs;
      try { logs = await r('eth_getLogs', [{ address: lc, fromBlock: hex(from), toBlock: hex(upto), topics: [TOPIC_LIST] }]); }
      catch (e) { log(`vanity shelf: logs ${from}-${upto} not given (${String(e.message || e).slice(0, 100)}); next tick`); break; }
      if (!Array.isArray(logs)) { log('vanity shelf: logs not a list; next tick'); break; }
      // only this shop's own events, and none a reorg took back
      const mine = logs.filter((l) => l && !l.removed && String(l.address).toLowerCase() === lc);
      const next = shelfSnapshot([...(snap ? logsFromSnapshot(snap) : []), ...mine], upto);
      if (!validSnapshot(next)) { log('vanity shelf: the fold is not a snapshot the page would take; next tick'); break; }
      snap = next; to = upto;
      cur = snap; readAt = now();
      await kv.put('vanity:shelf', JSON.stringify(snap));
    }
    if (to >= head) caughtUpAt = now();        // only a pass that got to the head starts the wait: one a node cut short is tried again at the next tick
    return snap;
  }

  return {
    // one pass over the new blocks; a pass already running is joined. The shelf changes a few times a week and a page reads the blocks after it itself, so once caught up the next pass
    // waits `every` ms (6 hours) however often the cron calls: a tick inside the wait does nothing.
    tick() {
      if (!running && cur && now() - caughtUpAt < every) return Promise.resolve(cur);
      return (running ||= pass().finally(() => { running = null; }));
    },
    // the snapshot, or null before the first pass has stored one
    async view() { return load(true); },
  };
}
