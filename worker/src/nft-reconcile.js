// A wallet's cards, made right against the chain. The holdings index (nft-holdings.js) is a few blocks behind and, after a node outage, can be further: a wallet that
// just received a card, or one the index missed, then looks empty. This asks each collection how many cards the wallet holds now (balanceOf, every collection in one
// call) and, only when that disagrees with the index, finds the difference: the Transfer logs TO the wallet since the index's block (an indexed topic, so a node answers
// it cheaply), checked against ownerOf together with the cards the index named, so a card moved away is dropped and one just received is added. If it still does not add
// up (a log range the node would not give), the answer says `stale: true` and the page says it is catching up rather than that the wallet holds nothing.
import { encodeBatch, decodeBatch, MULTICALL3 } from '../../dapp/trade/batch.js';

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = (hex) => String(hex).replace(/^0x/, '').toLowerCase().padStart(64, '0');
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// many reads in one eth_call, a few hundred at a time, and no more than `side` of those calls at once: -> [answer | null]
export async function readMany(rpc, calls, size = 200, side = 4) {
  const parts = [], out = [];
  for (let i = 0; i < calls.length; i += size) parts.push(calls.slice(i, i + size));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(side, parts.length) }, async () => {
    for (let i = next++; i < parts.length; i = next++) out[i] = decodeBatch(await rpc('eth_call', [{ to: MULTICALL3, data: encodeBatch(parts[i]) }, 'latest']), parts[i].length);
  }));
  return out.flat();
}

// rpc(method, params); sets [{ key, address }]; h = the index's { cards: [{ collection, tokenId }], blocks: { key: block } }
// -> { cards, blocks, stale, counts: { key: how many the collection says the wallet holds } }
export async function reconcileHoldings({ rpc, sets, owner, h, chunk = 2000, maxChunks = 20, maxCandidates = 2000 }) {
  const who = String(owner).toLowerCase();
  const balances = (await readMany(rpc, sets.map((s) => ({ to: s.address, data: '0x70a08231' + pad(who) })))).map((b) => (b === null ? null : BigInt(b)));
  if (balances.some((b) => b === null)) throw new Error('a collection did not say how many the wallet holds');
  const counts = Object.fromEntries(sets.map((s, i) => [s.key, Number(balances[i])]));
  const have = (s) => h.cards.filter((c) => same(c.collection, s.address));
  const off = sets.map((s, i) => BigInt(have(s).length) !== balances[i]);
  if (!off.some(Boolean)) return { cards: h.cards, blocks: h.blocks, stale: false, counts };
  const head = Number(BigInt(await rpc('eth_blockNumber', [])));
  // (side by side: a wallet can be off in several collections at once, and the page waits for all of them)
  const found = await Promise.all(sets.map(async (s, i) => {
    if (!off[i]) return null;
    // a collection the index has not read yet has no block to start from, and one it is further behind in than the reads this may make is not caught up with here: only the newest transfers are searched
    const last = Math.max(0, Number(h.blocks?.[s.key] ?? head) - 64), from = head - last < chunk * maxChunks ? last : Math.max(0, head - 64);
    const ids = new Set();
    for (let a = from; a <= head; a += chunk) {
      try {
        const logs = await rpc('eth_getLogs', [{ address: s.address, fromBlock: '0x' + a.toString(16), toBlock: '0x' + Math.min(a + chunk - 1, head).toString(16), topics: [TRANSFER, null, '0x' + pad(who)] }]);
        for (const l of logs) if (l.topics?.[3] && !l.removed) ids.add(BigInt(l.topics[3]).toString());
      } catch { break; }
    }
    const candidates = [...new Set([...ids, ...have(s).map((c) => String(c.tokenId))])].slice(0, maxCandidates);
    const owners = candidates.length ? await readMany(rpc, candidates.map((id) => ({ to: s.address, data: '0x6352211e' + BigInt(id).toString(16).padStart(64, '0') }))).catch(() => null) : [];
    // (nobody said who holds them: what the index named stays, and the answer is not sure of it)
    return owners && candidates.filter((id, k) => owners[k] && owners[k].slice(-40).toLowerCase() === who.slice(2));
  }));
  let cards = [...h.cards];
  sets.forEach((s, i) => { if (found[i]) cards = cards.filter((c) => !same(c.collection, s.address)).concat(found[i].map((id) => ({ collection: s.address, tokenId: id }))); });
  // (each of them was asked who holds it, so a list as long as the collection's own count is all of them, however it was found)
  return { cards, blocks: h.blocks, stale: found.some((f, i) => off[i] && (!f || BigInt(f.length) !== balances[i])), counts };
}
