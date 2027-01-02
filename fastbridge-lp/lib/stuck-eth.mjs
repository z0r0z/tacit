// The stuck TAC loop's other way home (lib/stuck.mjs `swap`), for when no lot on the book can cross the bridge: the bitcoin its sales brought in goes to a
// Bitcoin-for-ETH provider found on the boards (dapp/fastbridge-pair.js, the swap page's own client: both sides are locked, and a lock nobody takes comes back
// by its timelock), and the private ETH that arrives is swapped for private TAC in the pool (ux.route), which is lent from where it lands.
// No venue outside Tacit, no new address and nothing public on Ethereum; every record is in the provider's data directory.
import { resolve } from 'node:path';
import { makePairClient, ETH_ASSET } from '../../dapp/fastbridge-pair.js';
import { makeMailboxCounter, readProviders } from '../../dapp/fastbridge-mailbox.js';
import { makeBoardClient } from '../../dapp/fastbridge-board-client.js';
import { termsOf } from '../../dapp/fastbridge-client.js';
import { makeFileStore, makeMemoryStore } from './store.mjs';

const ONE = 10n ** 8n, POOL_FEE_BPS = 30, BATCH = 60;
const lc = (h) => String(h || '').replace(/^0x/, '').toLowerCase();
export const minTacFor = (cost, ceiling) => (BigInt(cost) * ONE + BigInt(ceiling) - 1n) / BigInt(ceiling);

// `pair`: the client below, or a test's      `held()`: the outpoints that carry a note, never put into a lock
export function makeEthRoute({ ux, key, pair, records, ceiling, tac, eth = ETH_ASSET }) {
  const path = [{ assetNext: `0x${lc(tac)}`, feeBps: POOL_FEE_BPS }], asset = `0x${lc(eth)}`;
  const quotes = new Map();
  // the relay's fee for a private swap, in ETH, and what is left buys at the pool's price now
  const tacFor = async (units) => {
    const fee = BigInt(await ux.quoteOpFee('cETH', 'route')), left = BigInt(units);
    if (left <= fee) return null;
    const q = await ux.quoteRoute({ asset0: asset, amountIn: left, path, fee });
    return q ? { tac: BigInt(q.amountOut), fee } : null;
  };
  // What `most` sats would come to now, the network fee counted: { sats, cost, tac }, or null when nobody takes them
  async function quote(most) {
    const can = (await pair.providers()).filter((p) => p.dirs.includes('b2e')).map((p) => { const cap = [p.b2e.max, p.b2e.available ?? p.b2e.max].reduce((a, b) => (a < b ? a : b)); return cap < BigInt(most) ? (cap >= p.b2e.min ? cap : 0n) : BigInt(most) >= p.b2e.min ? BigInt(most) : 0n; });
    const sats = can.reduce((a, b) => (a > b ? a : b), 0n);
    if (sats <= 0n) return null;
    const q = await pair.quote({ dir: 'b2e', amount: sats });
    if (q.blocked) throw new Error(q.blocked);
    const t = await tacFor(q.get), o = t && { sats: Number(sats), cost: Number(sats) + Math.ceil(Number(q.networkFeeSats || 0)), tac: t.tac };
    if (o) { quotes.clear(); quotes.set(o, q); }
    return o;
  }
  // Locks the sats. The client writes its record down before anything is sent, so a start cut short is found by `find`
  async function start(o) {
    const q = quotes.get(o);
    if (!q || q.short) throw new Error('the address does not hold those sats as plain confirmed coins');
    return (await pair.start(q)).id;
  }
  const find = async (since) => (await records.list()).filter((r) => Number(r.created) >= since).sort((a, b) => b.created - a.created)[0]?.id || null;
  // One step of a swap: `e` is what the loop keeps of it, saved with `keep` before the one act that cannot be repeated blindly
  async function step(e, keep) {
    const r = (await pair.pump()).find((x) => x.id === e.id);
    if (!r) throw new Error('the swap\'s record is missing');
    if (r.state === 'working') return { state: 'working', why: r.title };
    if (r.state !== 'done') return { state: r.state === 'stopped' ? 'unsent' : 'back', lock: r.lockTxid };
    const notes = (await ux.balance(key, { bridge: false, cbtc: false })).byAsset[asset]?.notes || [];
    if (!e.note) {
      const n = notes.find((x) => BigInt(x.value) === BigInt(r.get));
      if (!n) return { state: 'working', why: 'the ETH is not in the private balance yet' };
      e.note = lc(n.nullifier); await keep();
    }
    const note = notes.find((x) => lc(x.nullifier) === e.note);
    // a note is spent once, so one that is gone after a swap of it was sent was that swap, whatever became of its answer
    if (!note) return e.out ? { state: 'home', tac: e.out, lock: r.lockTxid } : { state: 'lost', lock: r.lockTxid };
    const t = await tacFor(note.value), least = minTacFor(e.cost, ceiling);
    if (!t || t.tac < least) return { state: 'held', why: `TAC costs more than the ceiling now; the ETH waits in the private balance (${t ? t.tac : 0} for ${least})` };
    e.out = String(t.tac); await keep();
    const done = await ux.route({ walletPriv: key, inNote: note, amountIn: BigInt(note.value), path, minOut: least, fee: t.fee });
    return { state: 'home', tac: String(done?.amountOut ?? t.tac), lock: r.lockTxid };
  }
  return { quote, start, find, step };
}

// The same client the swap page opens, over the daemon's own chain readers. Its lock spends the coins of `paid()`, the loop's own sales, when they are enough, and
// only then reads the whole address (which explorers refuse past some 500 outputs)
export function openEthRoute({ C, ux, key, btc, evm, seed, feed, data, dry, ceiling, held, paid, eth = ETH_ASSET, fetchImpl = (...a) => fetch(...a), now = () => Math.floor(Date.now() / 1000) }) {
  const store = (n) => (dry ? makeMemoryStore() : makeFileStore(resolve(data, 'stuck-eth', n)));
  const records = store('swaps'), boards = new Map((C.boards || []).map((b) => [b, makeBoardClient({ base: b, fetchImpl })]));
  let want = 0;
  const satsCoins = async () => {
    const own = [];
    for (const txid of paid().slice(-BATCH)) own.push(...(await btc.coinsIn(txid)));
    return own.reduce((s, c) => s + c.value, 0) >= want ? { coins: own.sort((a, b) => b.value - a.value), pending: 0 } : btc.satsCoins();
  };
  const coins = Object.create(btc, { satsCoins: { value: satsCoins }, satsUtxos: { value: async () => (await satsCoins()).coins } });
  const discover = async () => (await Promise.all([...boards].map(async ([boardBase, board]) => {
    try { return (await readProviders({ board, now })).map(({ id, name, ad }) => ({ id, name, ref: { kind: 'mailbox', boardBase, gateway: ad.gateway, claimPub: ad.claimPub }, terms: termsOf(ad), assets: { btcAsset: lc(ad.btcAsset), evmAsset: lc(ad.evmAsset) } })); } catch { return []; }
  }))).flat().filter((p, i, all) => all.findIndex((x) => x.id === p.id) === i);
  const none = async () => { throw new Error('ETH for Bitcoin is not asked for here'); };
  const pair = makePairClient({
    btc: coins, evm, seed, feed, discover, now, ethAsset: eth, reverseCallFor: () => none, policy: { split: false },
    stores: { fwd: records, index: makeMemoryStore(), swaps: () => makeMemoryStore(), quotes: () => makeMemoryStore() },
    counterFor: (ref, o = {}) => makeMailboxCounter({ board: boards.get(ref.boardBase) || makeBoardClient({ base: ref.boardBase, fetchImpl }), gateway: ref.gateway, claimPub: ref.claimPub, now, ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) }),
    holdings: async () => new Map([['notes', { utxos: held().map(({ txid, vout }) => ({ utxo: { txid, vout } })) }]]),
  });
  const route = makeEthRoute({ ux, key, pair, records, ceiling, tac: C.evmAsset, eth });
  return { ...route, quote: (most) => { want = most + 5000; return route.quote(most); } };
}
export { ETH_ASSET };
