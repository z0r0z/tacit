// What has happened in the shop's NFT vaults: NFTs put in and taken out, trades of the vault's token in its pool, and liquidity added to or taken from that pool. Read once here from our own node
// and kept, so no visitor reads the chain for it. A vault emits nothing of its own: NFTs in and out are the collection's transfers to and from it. One row is one transaction, and no wallet is
// kept or given out.
//
//   KV: shop:vaults:activity = { v, to (the last block taken in), rows: { <kind>: [{ tx, block, ts, in?: [id], out?: [id], buy?: [shares, tac], sell?: […], add?: […], rem?: […] }] oldest first } }
import { COLLECTIONS } from '../../dapp/shop/cards.js';

export const FROM_BLOCK = 26731953;      // the first vault's creation
export const TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
// shop/vault-core.js VAULTS, held to it by tests/shop-vault-activity.test.mjs (importing it would make that file redeploy the API)
const nftOf = (key) => COLLECTIONS.find((c) => c.key === key).address.toLowerCase();
export const SETS = {
  habit: { nft: nftOf('habit'), vault: '0x00000000693fe15869a74b28aeea6baed5a98696', pool: '0x06b80cf1681df627da6fa7ef61d433a3005f02f4' },
  zombi: { nft: nftOf('zombi'), vault: '0x00000000134f7731dcfba5d91802972fd51eb6d9', pool: '0x5fd60070d894f87e753bcf6b906f04c0f90d1fd9' },
  milady: { nft: nftOf('milady'), vault: '0x000000004f59a6066bfbbc262bb0bedd2a0a58c8' },
  aeon: { nft: nftOf('aeon'), vault: '0x0000000071374bd6709d80c6c9ad1f7f6fae2c5f' },
  zorgz: { nft: nftOf('zorgz'), vault: '0x000000000266a6391f4630bebe6d35171753946e', pool: '0x1fae4b61568243e2512c73f6018f784f10208442' },
};
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const SWAP = '0x2a9237ff5aa599ef4c5ee4b1142b53429d5755e2685fe6288b2e3320202115f5';
export const ADD = '0xbeb3885786d637a474cbc287c0a44587231633a077f0bd30354d5a4b18996fce';
export const REMOVE = '0x59c3a0b60c6ab7deb62e1440c9e72441db6db7dfe514dba8cb18e60c0d896efa';

const hex = (n) => '0x' + n.toString(16), pad = (a) => '0x' + a.slice(2).padStart(64, '0');
const word = (l, i) => BigInt('0x' + l.data.slice(2 + 64 * i, 66 + 64 * i));
const VERSION = 1;

// the logs of one window, made into rows: { <kind>: [row] } oldest first
export function foldLogs(logs, sets = SETS) {
  const byVault = new Map(), byPool = new Map(), txs = new Map(), out = {};
  for (const [kind, s] of Object.entries(sets)) { byVault.set(s.vault, { kind, ...s }); if (s.pool) byPool.set(s.pool, { kind, ...s }); }
  const at = (l) => Number(BigInt(l.blockNumber)), index = (l) => Number(BigInt(l.logIndex));
  const rowOf = (kind, l) => {
    const key = `${kind}:${l.transactionHash}`;
    let r = txs.get(key);
    if (!r) { txs.set(key, (r = { tx: l.transactionHash, block: at(l), ts: Number(l.blockTimestamp || 0) })); (out[kind] ||= []).push(r); }
    return r;
  };
  const sum = (r, k, shares, tac) => { const was = r[k] || ['0', '0']; r[k] = [String(BigInt(was[0]) + shares), String(BigInt(was[1]) + tac)]; };
  for (const l of [...logs].sort((x, y) => at(x) - at(y) || index(x) - index(y))) {
    if (l.removed) continue;
    const from = String(l.address).toLowerCase(), topic = l.topics[0];
    if (topic === TRANSFER) {
      if (l.topics.length !== 4) continue;      // (an ERC-20's transfer has its amount in the data)
      const who = (i) => '0x' + l.topics[i].slice(26).toLowerCase(), id = BigInt(l.topics[3]).toString();
      for (const [i, k] of [[2, 'in'], [1, 'out']]) { const s = byVault.get(who(i)); if (s && s.nft === from) (rowOf(s.kind, l)[k] ||= []).push(id); }
      continue;
    }
    const s = byPool.get(from); if (!s) continue;
    const first = BigInt(s.vault) < BigInt(TAC), pair = (a, b) => (first ? [a, b] : [b, a]);      // [the vault's token, TAC]
    if (topic === SWAP) { const paidTac = '0x' + l.topics[1].slice(26).toLowerCase() === TAC, a = word(l, 0), b = word(l, 1); sum(rowOf(s.kind, l), paidTac ? 'buy' : 'sell', paidTac ? b : a, paidTac ? a : b); }
    else if (topic === ADD) sum(rowOf(s.kind, l), 'add', ...pair(word(l, 0), word(l, 1)));
    else if (topic === REMOVE) sum(rowOf(s.kind, l), 'rem', ...pair(word(l, 1), word(l, 2)));
  }
  return out;
}

// rpc(method, params) -> result; pin() -> an rpc bound to one node that answered, so a pass reads one node's view of the chain (optional)
export function makeVaultActivity({ kv, rpc, pin = null, sets = SETS, fromBlock = FROM_BLOCK, confirm = 3, logSpan = 10000, keep = 100, every = 60e3, reread = 15e3, now = () => Date.now(), log = () => {} }) {
  let cur = null, readAt = -Infinity, passedAt = -Infinity, running = null;
  async function load() {
    if (now() - readAt < reread) return cur;
    readAt = now();
    try { const s = JSON.parse((await kv.get('shop:vaults:activity')) || 'null'); if (s?.v === VERSION && (!cur || s.to >= cur.to)) cur = s; } catch { /* the copy in memory stands */ }
    return cur;
  }
  async function pass() {
    const r = pin ? await pin() : rpc, all = Object.values(sets), nfts = all.map((s) => s.nft), vaults = all.map((s) => pad(s.vault)), pools = all.map((s) => s.pool).filter(Boolean);
    const head = Number(BigInt(await r('eth_blockNumber', []))) - confirm;
    await load();
    let snap = cur || { v: VERSION, to: fromBlock - 1, rows: {} };
    while (snap.to < head) {
      const range = { fromBlock: hex(snap.to + 1), toBlock: hex(Math.min(head, snap.to + logSpan)) };
      const got = await Promise.all([
        r('eth_getLogs', [{ ...range, address: nfts, topics: [TRANSFER, null, vaults] }]),
        r('eth_getLogs', [{ ...range, address: nfts, topics: [TRANSFER, vaults] }]),
        r('eth_getLogs', [{ ...range, address: pools, topics: [[SWAP, ADD, REMOVE]] }]),
      ]);
      if (!got.every(Array.isArray)) throw new Error('logs not a list');
      const fresh = foldLogs(got.flat(), sets);
      // (a node that does not date its logs is asked for the block)
      const dates = new Map();
      for (const row of Object.values(fresh).flat()) {
        if (row.ts) continue;
        if (!dates.has(row.block)) dates.set(row.block, Number(BigInt((await r('eth_getBlockByNumber', [hex(row.block), false])).timestamp)));
        row.ts = dates.get(row.block);
      }
      const rows = { ...snap.rows };
      for (const [kind, list] of Object.entries(fresh)) rows[kind] = [...(rows[kind] || []), ...list].slice(-keep);
      snap = { v: VERSION, to: Number(BigInt(range.toBlock)), rows };
      cur = snap; readAt = now();
      await kv.put('shop:vaults:activity', JSON.stringify(snap));
    }
    passedAt = now();
  }
  return {
    // one pass over the new blocks, at most one a minute; a pass already running is joined
    tick() {
      if (!running && now() - passedAt < every) return Promise.resolve();
      return (running ||= pass().catch((e) => log(`vault activity: ${String(e?.message || e).slice(0, 120)}; next tick`)).finally(() => { running = null; }));
    },
    // one vault's rows, or with no kind every vault's (each saying which, in `v`), newest first; null before a first pass has stored any block
    async view(kind = '', limit = 60) {
      const s = await load();
      const all = () => Object.entries(s.rows).flatMap(([v, list]) => list.map((r) => ({ v, ...r }))).sort((x, y) => x.block - y.block);
      return s && { to: s.to, rows: (kind ? s.rows[kind] || [] : all()).slice(-limit).reverse() };
    },
  };
}
