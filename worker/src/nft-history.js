// One card's ownership history (GET /nft/history?c=&id=): every transfer of one token of a collection the shop sells, oldest to newest, from our own node's Transfer logs (the token
// id is an indexed topic). The node takes seconds over a wide range of blocks, so a range is read once: the cron reads the listed cards' together, a collection at a time, what is
// read of a card is kept (the listed ones in the KV too), and a request asks only for the blocks since. A card nobody has read yet is read when it is asked for, together with any
// others of its collection asked for meanwhile, and the answer says `pending` until its blocks are in.
// The node keeps logs from `floor` on. A card older than that says `more: true` and `since` (when the record starts), unless its mint is among what was read.
//
//   KV: nft:hist = { v, cards: { "<collection>:<id>": [hi, [[block, logIndex, at, from, to, tx], ...]] } }   every block up to `hi` is read; the listed cards only
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const NODE_FLOOR = 25998000;         // the first block our node keeps logs of
const A = /^0x[0-9a-f]{40}$/, H = /^0x[0-9a-f]{64}$/, ZERO = '0x' + '0'.repeat(40);
const hex = (n) => '0x' + Number(n).toString(16);
const topicOf = (id) => '0x' + BigInt(id).toString(16).padStart(64, '0');
const kindOf = (from, to) => (from === ZERO ? 'mint' : to === ZERO ? 'burn' : 'transfer');

// One collection's Transfer logs -> Map id -> [{ block, i, at, kind, from, to, tx }], each oldest first. A log that is not whole, was taken back, or is another contract's is left out.
export function rowsOf(logs, collection) {
  const out = new Map(), c = String(collection).toLowerCase();
  for (const l of Array.isArray(logs) ? logs : []) {
    try {
      if (!l || l.removed || String(l.address).toLowerCase() !== c || l.topics?.length !== 4 || l.topics[0] !== TRANSFER || l.blockTimestamp == null) continue;
      const from = '0x' + l.topics[1].slice(-40).toLowerCase(), to = '0x' + l.topics[2].slice(-40).toLowerCase(), tx = String(l.transactionHash).toLowerCase();
      const block = Number(BigInt(l.blockNumber)), i = Number(BigInt(l.logIndex)), at = Number(BigInt(l.blockTimestamp)), id = BigInt(l.topics[3]).toString();
      if (!A.test(from) || !A.test(to) || !H.test(tx) || !Number.isSafeInteger(block) || !Number.isSafeInteger(at)) continue;
      (out.get(id) || out.set(id, []).get(id)).push({ block, i, at, kind: kindOf(from, to), from, to, tx });
    } catch { /* not a whole log */ }
  }
  for (const r of out.values()) r.sort((a, b) => a.block - b.block || a.i - b.i);
  return out;
}

// The sales the shop made of this card (`sales`: [{ tx, price, eth }], in the order they happened) put on the transfer rows of the same transaction: the first sale of a
// transaction goes to the first transfer of that transaction, the second to the second. A row gets `sale: { price, eth, via: 'shop' }` and nothing about who bought. Pure: the rows
// are copied, the cached answer is not touched.
export function withSales(transfers, sales) {
  if (!sales?.length) return transfers;
  const byTx = new Map();
  for (const s of sales) { const k = String(s.tx).toLowerCase(); (byTx.get(k) || byTx.set(k, []).get(k)).push(s); }
  const used = new Map();
  return transfers.map((t) => {
    const q = byTx.get(t.tx);
    if (!q || t.kind !== 'transfer') return t;
    const i = used.get(t.tx) || 0;
    if (i >= q.length) return t;
    used.set(t.tx, i + 1);
    return { ...t, sale: { price: String(q[i].price), eth: q[i].eth === true, via: 'shop' } };
  });
}

// rpc(method, params) -> result (throws on an error); `pin()` (optional) -> an rpc bound to one node, so the head and the logs come from the same one and a node behind the others cannot
// make a range look empty. sets = [{ address, deployBlock? }]. listed() -> [{ collection, tokenId }], the cards for sale. sales(c, id) -> this card's sales in the shop.
export function makeNftHistory({ rpc, pin = null, sets, listed = null, sales = null, kv = null, floor = NODE_FLOOR, span = 45000, confirm = 3, atOnce = 2, idsAtOnce = 200, waitMs = 9000,
  ttl = 20000, saveLag = 1500, maxKept = 4000, maxAsked = 400, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} }) {
  const known = new Map(sets.map((s) => [String(s.address).toLowerCase(), s]));
  const cards = new Map();                                   // key -> { hi, rows, tip, at, for: listed }
  const lanes = { asked: new Map(), listed: new Map() };     // each: collection -> Set of ids to read from the start. What a person asked for does not wait behind the listed ones.
  const running = {}, waiting = new Map(), startAt = new Map();
  let loaded = null, savedHi = 0, dirty = false;
  const keyOf = (c, id) => `${c}:${id}`;
  const start = (c) => Math.max(known.get(c)?.deployBlock || 0, floor);
  const node = () => (pin ? pin() : Promise.resolve(rpc));

  const load = () => (loaded ||= (async () => {
    try {
      const k = JSON.parse((await kv?.get('nft:hist')) || 'null');
      if (k?.v !== 1) return;
      for (const [key, [hi, rows]] of Object.entries(k.cards)) {
        if (cards.has(key) || !known.has(key.split(':')[0])) continue;
        cards.set(key, { hi, at: 0, tip: [], rows: rows.map(([block, i, at, from, to, tx]) => ({ block, i, at, kind: kindOf(from, to), from, to, tx })) });
        savedHi = Math.max(savedHi, hi);
      }
    } catch (e) { log(`nft history: the kept copy was not read (${String(e?.message || e).slice(0, 100)})`); }
  })());
  async function save(keys) {
    const out = {};
    for (const k of keys) { const e = cards.get(k); if (e) out[k] = [e.hi, e.rows.map((r) => [r.block, r.i, r.at, r.from, r.to, r.tx])]; }
    await kv.put('nft:hist', JSON.stringify({ v: 1, cards: out }));
    dirty = false;
  }
  // the least recently asked for make room (a card still being waited on was just set, so it is the newest)
  const keep = (key, e) => { cards.delete(key); cards.set(key, e); while (cards.size > maxKept) cards.delete(cards.keys().next().value); return e; };

  // The Transfer logs of `ids` over [a, b]. A node that gives no times with its logs is asked for the blocks'.
  async function readLogs(r, c, ids, a, b) {
    if (a > b) return new Map();
    let logs;
    try { logs = await r('eth_getLogs', [{ address: c, fromBlock: hex(a), toBlock: hex(b), topics: [TRANSFER, null, null, ids.map(topicOf)] }]); }
    catch (e) {
      const first = Number(/starts at block (\d+)/.exec(e?.message || '')?.[1] || 0);        // the node dropped more of its oldest blocks: the record starts where it does
      if (!(first > a)) throw e;
      floor = Math.max(floor, first);
      return readLogs(r, c, ids, first, b);
    }
    if (!Array.isArray(logs)) throw new Error('not a list of logs');
    const untimed = [...new Set(logs.filter((l) => l && l.blockTimestamp == null).map((l) => l.blockNumber))];
    if (untimed.length > 200) throw new Error('too many blocks to ask the times of');
    const times = new Map();
    for (const n of untimed) times.set(n, (await r('eth_getBlockByNumber', [n, false]))?.timestamp);
    return rowsOf(times.size ? logs.map((l) => (l?.blockTimestamp == null ? { ...l, blockTimestamp: times.get(l.blockNumber) } : l)) : logs, c);
  }
  const merge = (into, more) => { for (const [id, rows] of more) into.set(id, [...(into.get(id) || []), ...rows]); };

  // One lane: a collection at a time, every card wanted of it in the same queries, `atOnce` ranges at a time. A collection the node would not give is left for the next tick.
  function pump(lane) {
    return (running[lane] ||= (async () => {
      const failed = new Set();
      try {
        for (;;) {
          const [c, want] = [...lanes[lane]].find(([k, s]) => s.size && !failed.has(k)) || [];
          if (!c) return;
          const ids = [...want].slice(0, idsAtOnce);
          try {
            const r = await node(), hi = Number(BigInt(await r('eth_blockNumber', []))) - confirm, spans = [], parts = [];
            for (let a = start(c); a <= hi; a += span) spans.push([a, Math.min(a + span - 1, hi)]);
            let next = 0;
            await Promise.all(Array.from({ length: Math.min(atOnce, spans.length) }, async () => { while (next < spans.length) { const n = next++; parts[n] = await readLogs(r, c, ids, ...spans[n]); } }));
            const rows = new Map();
            for (const p of parts) merge(rows, p);
            for (const id of ids) {
              const key = keyOf(c, id), e = keep(key, { hi, at: 0, tip: [], rows: rows.get(id) || [] });
              want.delete(id); dirty = true;
              waiting.get(key)?.forEach((f) => f(e)); waiting.delete(key);
            }
            log(`nft history ${c.slice(0, 8)}: ${ids.length} cards read (${lane})`);
          } catch (e) {
            failed.add(c);
            if (lane === 'asked') { for (const id of ids) { waiting.get(keyOf(c, id))?.forEach((f) => f(null)); waiting.delete(keyOf(c, id)); want.delete(id); } }
            log(`nft history ${c.slice(0, 8)}: not read (${String(e?.message || e).slice(0, 120)}); next tick`);
          }
        }
      } finally { running[lane] = null; }
    })());
  }

  // `ids` of one collection, already read up to their `hi`, brought up to the head. What is newer than `confirm` blocks is shown but asked for again (it can still be taken back).
  async function catchUp(c, keys) {
    const es = keys.map((k) => cards.get(k)).filter(Boolean);
    if (!es.length) return;
    const r = await node(), head = Number(BigInt(await r('eth_blockNumber', []))), from = Math.min(...es.map((e) => e.hi)) + 1, rows = new Map();
    for (let a = from; a <= head; a += span) merge(rows, await readLogs(r, c, keys.map((k) => k.slice(c.length + 1)), a, Math.min(a + span - 1, head)));
    const settled = Math.max(head - confirm, 0);
    keys.forEach((k) => {
      const e = cards.get(k);
      if (!e) return;
      const fresh = (rows.get(k.slice(c.length + 1)) || []).filter((x) => x.block > e.hi), sure = fresh.filter((x) => x.block <= settled);
      if (sure.length) { e.rows = [...e.rows, ...sure]; dirty = true; }
      e.tip = fresh.filter((x) => x.block > settled); e.hi = Math.max(e.hi, settled); e.at = now();
    });
  }

  // The time of the first block the record of a collection starts at (for a card older than that).
  const sinceOf = (c) => { const b = start(c); if (!startAt.has(b)) startAt.set(b, rpc('eth_getBlockByNumber', [hex(b), false]).then((x) => Number(BigInt(x.timestamp))).catch(() => { startAt.delete(b); return null; })); return startAt.get(b); };

  // -> { ok: true, transfers, more, since?, pending? } or { ok: false, error, status }
  async function history(collection, id) {
    const c = String(collection || '').toLowerCase(), raw = String(id || '');
    if (!known.has(c)) return { ok: false, status: 400, error: 'not a collection the shop supports' };
    if (!/^\d{1,78}$/.test(raw) || BigInt(raw) >> 256n) return { ok: false, status: 400, error: 'id is required' };
    const n = BigInt(raw).toString(), key = keyOf(c, n);
    await load();
    let e = cards.get(key);
    if (!e) {
      const q = lanes.asked, want = q.get(c) || q.set(c, new Set()).get(c);
      if (!want.has(n)) { if ([...q.values()].reduce((a, s) => a + s.size, 0) >= maxAsked) return { ok: false, status: 503, error: 'busy, try again shortly' }; want.add(n); }
      let mine;
      const done = new Promise((f) => { mine = f; (waiting.get(key) || waiting.set(key, []).get(key)).push(f); });
      pump('asked');
      e = await Promise.race([done, sleep(waitMs).then(() => undefined)]);
      if (e === null) return { ok: false, status: 502, error: 'the history could not be read, try again shortly' };
      if (!e) { const w = waiting.get(key); if (w) waiting.set(key, w.filter((f) => f !== mine)); return { ok: true, pending: true, transfers: [], more: true }; }
    } else keep(key, e);
    // the blocks since, asked once however many ask at once; what is already here is still an answer when the node will not say
    if (now() - e.at > ttl) await (e.busy ||= catchUp(c, [key]).catch((x) => log(`nft history: the newest blocks were not read (${String(x?.message || x).slice(0, 100)})`)).finally(() => { e.busy = null; }));
    const rows = [...e.rows, ...e.tip], more = start(c) !== known.get(c)?.deployBlock && rows[0]?.kind !== 'mint';
    let transfers = rows.map(({ i, ...x }) => x);
    if (sales) { try { transfers = withSales(transfers, await sales(c, n)); } catch { /* the rows as they are */ } }
    const since = more ? await sinceOf(c) : null;
    return { ok: true, transfers, more, ...(since ? { since } : {}) };
  }

  // The cron: the listed cards' kept histories brought up to the head (one small query a collection), the ones not read yet read in the background.
  async function tick() {
    if (!listed) return;
    await load();
    const by = new Map(), keys = [];
    for (const x of await listed()) { const c = String(x.collection).toLowerCase(), id = BigInt(x.tokenId).toString(); if (known.has(c)) { (by.get(c) || by.set(c, new Set()).get(c)).add(id); keys.push(keyOf(c, id)); } }
    for (const [c, ids] of by) {
      const have = [...ids].filter((id) => cards.has(keyOf(c, id))), missing = [...ids].filter((id) => !cards.has(keyOf(c, id)));
      for (let i = 0; i < have.length; i += idsAtOnce) await catchUp(c, have.slice(i, i + idsAtOnce).map((id) => keyOf(c, id))).catch((e) => log(`nft history ${c.slice(0, 8)}: not caught up (${String(e?.message || e).slice(0, 100)}); next tick`));
      if (missing.length) lanes.listed.set(c, new Set(missing)); else lanes.listed.delete(c);
    }
    for (const c of [...lanes.listed.keys()]) if (!by.has(c)) lanes.listed.delete(c);
    const persist = async () => { const hi = Math.max(0, ...keys.map((k) => cards.get(k)?.hi || 0)); if (kv && keys.length && (dirty || hi - savedHi > saveLag)) { await save(keys); savedHi = hi; } };
    await persist();
    // not waited for: a first read of a collection takes the node a minute or more
    if ([...lanes.listed.values()].some((s) => s.size)) pump('listed').then(persist).catch((e) => log(`nft history: ${String(e?.message || e).slice(0, 120)}`));
  }
  return Object.assign(history, { tick, _idle: () => Promise.all(Object.values(running)) });
}
