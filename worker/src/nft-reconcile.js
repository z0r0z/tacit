// A wallet's cards, made right against the chain. The holdings index (nft-holdings.js) is a few blocks behind and, after a node outage, can be further: a wallet that
// just received a card, or one the index missed, then looks empty. This asks each collection how many cards the wallet holds now (balanceOf) and, only when that
// disagrees with the index, finds the difference: the Transfer logs TO the wallet since the index's block (an indexed topic, so a node answers it cheaply), checked
// against ownerOf together with the cards the index named, so a card moved away is dropped and one just received is added. If it still does not add up (a log range
// the node would not give), the answer says `stale: true` and the page says it is catching up rather than that the wallet holds nothing.
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = (hex) => String(hex).replace(/^0x/, '').toLowerCase().padStart(64, '0');
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// rpc(method, params); sets [{ key, address }]; h = the index's { cards: [{ collection, tokenId }], blocks: { key: block } }
export async function reconcileHoldings({ rpc, sets, owner, h, chunk = 2000, maxChunks = 20, maxCandidates = 300 }) {
  const who = String(owner).toLowerCase();
  const balances = await Promise.all(sets.map(async (s) => BigInt(await rpc('eth_call', [{ to: s.address, data: '0x70a08231' + pad(who) }, 'latest']))));
  const have = (s) => h.cards.filter((c) => same(c.collection, s.address));
  const off = sets.map((s, i) => BigInt(have(s).length) !== balances[i]);
  if (!off.some(Boolean)) return { cards: h.cards, blocks: h.blocks, stale: false };
  const head = Number(BigInt(await rpc('eth_blockNumber', [])));
  let cards = [...h.cards], stale = false;
  for (const [i, s] of sets.entries()) {
    if (!off[i]) continue;
    // a collection the index has not read yet has no block to start from: only the newest transfers can be searched, so the answer is stale unless it adds up
    if (h.blocks?.[s.key] == null) stale = true;
    const from = Math.max(0, Number(h.blocks?.[s.key] ?? head) - 64);
    const ids = new Set();
    for (let a = from, n = 0; a <= head; a += chunk, n++) {
      if (n >= maxChunks) { stale = true; break; }
      try {
        const logs = await rpc('eth_getLogs', [{ address: s.address, fromBlock: '0x' + a.toString(16), toBlock: '0x' + Math.min(a + chunk - 1, head).toString(16), topics: [TRANSFER, null, '0x' + pad(who)] }]);
        for (const l of logs) if (l.topics?.[3] && !l.removed) ids.add(BigInt(l.topics[3]).toString());
      } catch { stale = true; break; }
    }
    const candidates = [...new Set([...ids, ...have(s).map((c) => String(c.tokenId))])].slice(0, maxCandidates);
    const held = (await Promise.all(candidates.map((id) => rpc('eth_call', [{ to: s.address, data: '0x6352211e' + BigInt(id).toString(16).padStart(64, '0') }, 'latest']).then((r) => (String(r).slice(-40).toLowerCase() === who.slice(2) ? id : null), () => null)))).filter(Boolean);
    cards = cards.filter((c) => !same(c.collection, s.address)).concat(held.map((id) => ({ collection: s.address, tokenId: id })));
    if (BigInt(held.length) !== balances[i]) stale = true;
  }
  return { cards, blocks: h.blocks, stale };
}
