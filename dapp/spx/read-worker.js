// What one private chain holds for a key, read for the Portfolio (front/main.js) off the page's thread: Starfish, or the Tide Pool. The wallet module
// (starfish/wallet/starfish-v2-wallet.js) and the node it names are set up once for a whole realm, so a worker holds one of the two, and the page starts one for each.
//
// It only reads. A worker has no localStorage, so it sees none of the wallet's pending spends, sends none again and moves no counter. The blocks it has scanned are
// kept sealed in IndexedDB (starfish/wallet/scan-cache.js), where that chain's own page finds them too.
//
// It lives under /spx/ because the front page is cross-origin isolated, and the host sends this folder the header a worker of such a page must carry
// (tools/site-isolation-rules.mjs).
//
// In: { id, chain: 'starfish' | 'tide', root }. Out: { id, ok: true, rows } or { id, ok: false, error }. A row: { asset, units, coming } in the chain's value units (8 places)
// as decimal strings; a Tide Pool slot that is liquidity has `eth` too, the ether side of its LP in wei (null: it could not be read).
import { walletRpcFetch, apiFetch } from '/private-route.js?cb=417ff54f';
import { jsonRpc } from '/json-rpc.js?cb=e832415e';

const URLS = ['https://tacit-node-gw.onrender.com/eth', 'https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'];   // as starfish/card.js
const noRoute = () => Promise.reject(new Error('The private route is not answering.'));

// The node is asked through the private route or not at all, as on the chains' own pages. Here a slow read fails by itself: it does not leave the route alone for a minute, which would fail
// every read after it.
(globalThis.__tacitV2 ||= {}).routeFetch = apiFetch({ fetchImpl: noRoute, ask: () => false, readWait: 25e3, restOnSlow: false });

// the chain's name -> { factory, worth }: `worth(asset, units)` adds what a slot's units are worth, where they are not an asset by themselves
const SETUP = {
  async starfish() {
    const [d, wm] = await Promise.all([import('/vendor/tacit-deps.min.js'), import('/starfish/wallet/starfish-v2-wallet.js?cb=3a4d5030')]);
    const routed = walletRpcFetch(1), logsRoute = walletRpcFetch(1), rpc = jsonRpc(URLS, routed), each = URLS.map((u, i) => jsonRpc([u], walletRpcFetch(1, { voice: i + 1 })));
    const ask = (to, data, block = 'latest') => [{ to, data }, block];
    wm.configureV2Wallet({
      chainId: 1, keccak: d.keccak_256, owner: () => null,
      read: (to, data) => rpc('eth_call', ask(to, data)),
      readEach: async (to, data) => (await Promise.allSettled(each.map((r) => r('eth_call', ask(to, data))))).map((r) => (r.status === 'fulfilled' ? r.value : null)),
      readAt: (to, data, block) => rpc('eth_call', ask(to, data, block)),
      getBlock: (block = 'latest') => rpc('eth_getBlockByNumber', [block, false]),
      // the landing contract's block records, which the wallet checks the node's blocks against: as starfish/card.js getLogs reads them
      logSpans: true,   // (getLogs reads the range it is given)
      getLogs: async (filter) => {
        const born = String(filter.address).toLowerCase() === '0x000000000000001a8f86d612db457d7c0252a282' ? 26645808n : 26599069n;
        const given = BigInt(filter.fromBlock && /^0x/.test(filter.fromBlock) ? filter.fromBlock : 0);
        const node = jsonRpc(['https://tacit-node-gw.onrender.com/eth', 'https://rpc.mevblocker.io'], logsRoute, { timeoutMs: 8_000 }), last = /^0x/.test(filter.toBlock || '') ? BigInt(filter.toBlock) : null, head = last ?? BigInt(await node('eth_blockNumber', [])), asks = [];
        for (let a = given > born ? given : born; a <= head; a += 9500n) asks.push(node('eth_getLogs', [{ ...filter, fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : last == null ? 'latest' : filter.toBlock }]));
        return (await Promise.all(asks)).flat();
      },
    });
    return { factory: wm.default, worth: async () => ({}) };
  },
  async tide() {
    const [t, lp] = await Promise.all([import('/spx/tide.js?cb=1335ced1'), import('/spx/tide-lp.js?cb=f214914c')]);
    const factory = await t.loadWallet({ address: () => null, provider: () => null }), slots = lp.slotsOf(t.TIDE), sel = await t.selectors(), c = t.chainOf();
    return { factory, worth: async (asset, units) => {
      const slot = slots[asset];
      if (!slot?.lp) return {};                       // the slot's token is an asset by itself (BOLD)
      if (units <= 0n) return { eth: '0' };
      return { eth: await lp.lpWorth(c, t.TIDE, slot, units * t.boxParts(asset).per, sel).then((w) => String(w.eth), () => null) };
    } };
  },
};
let up = null;
const setUp = (chain) => (up ||= SETUP[chain]().catch((e) => { up = null; throw e; }));

// The wallet refuses a read its nodes do not agree on, and one public node that is slow is enough for that: it is asked again before the page says it could not be read. A scan goes
// on from the last block it kept.
const tried = async (f, waits = [2e3, 6e3, 12e3]) => { for (const ms of waits) { try { return await f(); } catch { await new Promise((r) => setTimeout(r, ms)); } } return f(); };

async function read(chain, root) {
  const { factory, worth } = await setUp(chain), w = factory.forRoot(root);
  const [held, incoming] = await Promise.all([w.balances(), w.pendingIncoming()]);       // asked together, they share one scan
  return Promise.all(Object.entries(held).map(async ([asset, units]) => ({
    asset: Number(asset), units: String(units), coming: String(incoming.filter((x) => x.asset === Number(asset)).reduce((a, x) => a + BigInt(x.value), 0n)), ...await worth(Number(asset), BigInt(units)),
  })));
}
self.onmessage = async ({ data: { id, chain, root } }) => {
  try {
    if (!Object.hasOwn(SETUP, chain)) throw new Error('No such chain.');
    self.postMessage({ id, ok: true, rows: await tried(() => read(chain, root)) });
  } catch (e) { self.postMessage({ id, ok: false, error: String(e?.message || e).slice(0, 200) }); }
};
