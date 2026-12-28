// The NFT shop's rewards, by the rules the shop's page shows (dapp/shop/points-rules.js).
//
//   GET /shop/points                       what the page works its figures out from: { on, lastDay, fair: { <kind>: { wei, known } }, recent: ["<collection>:<id>"] }
//   GET /shop/points/credits?day=<UTC day> a day's tally in the shape the points service pays feeds from (worker-relay/src/lib/points-mine-service.js):
//                                          { day, over, miners: [{ miner, proofs, points }] }
//
// Day d's tally is the cards bought on day d - HOLD_DAYS that their buyer still holds, and the listings that were on sale all through day d. It is made once,
// when it is first asked for after the day is over, and kept (KV shop:points:<d>), so what is paid from it does not change. Off unless SHOP_POINTS_DAYS names its days.
import { buyPoints, listPoints, fairPrice, isName, KINDS_PAID, LIST_PER_WALLET, LIST_DAY, REPEAT_DAYS, HOLD_DAYS } from '../../dapp/shop/points-rules.js';
import { SOLD_TOPICS } from './shop-sales.js';

const DAY = 86400;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const OWNER_OF = '0x6352211e', RECORDS = '0x34461067';            // ownerOf(uint256); records(uint256) of a name service: (label offset, parent, ...)
const addr = (w) => '0x' + String(w).slice(-40).toLowerCase();
const word = (id) => BigInt(id).toString(16).padStart(64, '0');

// "20817-20898" -> [20817, 20898], or null
export function parseDays(s) {
  const m = /^(\d{5})-(\d{5})$/.exec(String(s || '').trim());
  return m && Number(m[1]) <= Number(m[2]) ? [Number(m[1]), Number(m[2])] : null;
}

// sales.rows(): [block, logIndex, ts, collection, tokenId, eth, price, fee, tx, royalty], oldest first. pin() -> one healthy node's rpc(method, params), used for a whole
// tally: an answer that a card is gone must be told from a node that did not answer. exclude: addresses that are paid nothing, and nothing is paid for trading with.
export function makeShopPoints({ kv, sales, listings, pin, kindOf, days: [fromDay, toDay], exclude = [], now = () => Date.now(), pause = 1200 }) {
  const running = new Map(), skip = new Set(exclude.map((a) => a.toLowerCase()));
  const sec = () => now() / 1000, today = () => Math.floor(sec() / DAY);

  // a node that asks for a pause is given one (a busy day is some hundreds of reads); any other refusal is passed on
  const patient = (rpc) => async (method, params) => {
    for (let i = 0; ; i++) {
      try { return await rpc(method, params); }
      catch (e) { if (i >= 6 || !/rate limit|too many|\b429\b/i.test(String(e?.message))) throw e; await new Promise((r) => { setTimeout(r, pause); }); }
    }
  };
  // what each kind goes for, from the sales before `before` and the shelf
  function fairFrom(rows, shelf, before = Infinity) {
    const paid = {}, cheapest = {};
    for (const s of rows) if (!s[5] && s[2] < before) (paid[kindOf(s[3], s[4])] ||= []).push(s[6]);
    for (const l of shelf) {
      const p = BigInt(l.priceTac), k = kindOf(l.collection, l.tokenId);
      if (p > 0n && (cheapest[k] === undefined || p < cheapest[k])) cheapest[k] = p;
    }
    return (kind) => fairPrice(paid[kind] || [], cheapest[kind] ?? null);
  }
  async function read() {
    const [kept, shelf] = await Promise.all([sales.rows(), listings.validated()]);
    if (!kept || !shelf) throw new Error('the shop is not read yet');
    return { rows: kept.rows, shelf: shelf.listings };
  }

  async function make(day) {
    const [{ rows, shelf }, rpc] = await Promise.all([read(), pin().then(patient)]);
    const got = new Map();
    const add = (who, points) => { if (points > 0) { const m = got.get(who) || { miner: who, proofs: 0, points: 0 }; m.proofs++; m.points += points; got.set(who, m); } };
    // a contract that refuses (a burned card, a lapsed name) has answered: null. A node that does not answer throws, and the day is made later.
    const ask = async (to, data) => {
      try { return await rpc('eth_call', [{ to, data }, 'latest']); } catch (e) { if (/revert/i.test(String(e?.message))) return null; throw e; }
    };
    const isSubname = async (kind, c, id) => { if (!isName(kind)) return false; const r = await ask(c, RECORDS + word(id)); return !r || BigInt('0x' + (r.slice(2 + 64, 2 + 128) || '1')) !== 0n; };

    const bought = day - HOLD_DAYS;
    if (bought >= fromDay && bought <= toDay) {
      for (const s of rows) {
        if (!s[8] || Math.floor(s[2] / DAY) !== bought) continue;
        const kind = kindOf(s[3], s[4]), points = buyPoints({ kind, price: s[6], eth: !!s[5], fair: fairFrom(rows, shelf, s[2])(kind) });
        if (!points || rows.some((o) => o !== s && o[3] === s[3] && o[4] === s[4] && o[2] <= s[2] && o[2] > s[2] - REPEAT_DAYS * DAY && (o[2] < s[2] || o[1] < s[1]))) continue;
        // who bought and who sold, from the sale's own transaction
        const rc = await rpc('eth_getTransactionReceipt', ['0x' + s[8]]);
        if (!rc?.logs) throw new Error('no receipt');
        const sold = rc.logs.find((l) => Number(BigInt(l.logIndex)) === s[1] && SOLD_TOPICS.includes(l.topics?.[0]));
        const moved = rc.logs.find((l) => l.address.toLowerCase() === s[3] && l.topics?.[0] === TRANSFER && l.topics.length === 4 && BigInt(l.topics[3]).toString() === s[4]);
        if (!sold || !moved) continue;
        const buyer = addr(sold.data.slice(2 + 64, 2 + 128)), seller = addr(moved.topics[1]);
        if (buyer === seller || skip.has(buyer) || skip.has(seller)) continue;
        const owner = await ask(s[3], OWNER_OF + word(s[4]));
        if (!owner || addr(owner) !== buyer || await isSubname(kind, s[3], s[4])) continue;
        add(buyer, points);
      }
    }

    if (day >= fromDay && day <= toDay) {
      const head = Number(BigInt(await rpc('eth_blockNumber', []))), start = head - Math.ceil((sec() - day * DAY) / 12);
      const fair = fairFrom(rows, shelf, (day + 1) * DAY), good = [], seen = new Set(), per = new Map();
      for (const l of shelf) {
        const kind = kindOf(l.collection, l.tokenId), points = listPoints({ kind, price: l.priceTac, fair: fair(kind) }), card = `${l.collection}:${l.tokenId}`;
        if (!points || l.block >= start || Number(l.expiry) < (day + 1) * DAY || seen.has(card) || skip.has(l.seller) || await isSubname(kind, l.collection, l.tokenId)) continue;
        seen.add(card); good.push([l.seller, points]);
      }
      const paid = good.sort((a, b) => b[1] - a[1]).filter(([who]) => { const n = per.get(who) || 0; per.set(who, n + 1); return n < LIST_PER_WALLET; });
      const all = paid.reduce((n, [, p]) => n + p, 0);
      for (const [who, p] of paid) add(who, all > LIST_DAY ? Math.floor((p * LIST_DAY) / all) : p);
    }
    return { day, over: true, miners: [...got.values()] };
  }

  return {
    async view() {
      if (today() < fromDay || today() > toDay) return { on: false };
      const { rows, shelf } = await read(), fair = fairFrom(rows, shelf), out = {};
      for (const k of KINDS_PAID) { const f = fair(k); if (f) out[k] = { wei: f.wei.toString(), known: f.known }; }
      return { on: true, lastDay: toDay, fair: out, recent: [...new Set(rows.filter((s) => s[2] > sec() - REPEAT_DAYS * DAY).map((s) => `${s[3]}:${s[4]}`))] };
    },
    async credits(day) {
      if (!Number.isInteger(day) || day < fromDay || day > toDay + HOLD_DAYS || day >= today()) return null;
      const key = `shop:points:${day}`, have = await kv.get(key);
      if (have) return JSON.parse(have);
      if (!running.has(day)) running.set(day, make(day).then(async (t) => { await kv.put(key, JSON.stringify(t)); return t; }).finally(() => running.delete(day)));
      return running.get(day);
    },
  };
}
