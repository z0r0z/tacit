// Shared fakes for the stuck TAC loop suites (tests/fastbridge-lp-stuck-*.test.mjs). No network, no keys, nothing sent.
import { stuckLoopConfig } from '../fastbridge-lp/lib/stuck-loop.mjs';
import { makeStuckLive } from '../fastbridge-lp/lib/stuck-live.mjs';

export const T = 100_000_000n, NOW = 1_000_000, DAY_OF_NOW = Math.floor(NOW / 86400);
export const stuckCfg = (extra = {}) => stuckLoopConfig({ stuckLoop: { mode: 'on', floorUnit: 100, maxBuyUnit: 110, minRecoverBps: 1, maxOpen: 1, maxPerTickTac: 100, maxPerDayTac: 200,
  bookBase: 'https://unused.invalid', ...extra } }, {});
export const cfg = stuckCfg();
// an in-memory record store: load and save copy, as the file store does
export const memory = (initial = {}) => { let s = initial == null ? null : structuredClone(initial); return { load: async () => (s == null ? null : structuredClone(s)), save: async (x) => { s = structuredClone(x); }, read: () => s, write: (x) => { s = structuredClone(x); } }; };
export const storage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), flush() {} }; };
export const pub = Uint8Array.from([2, ...Array(32).fill(1)]);
export const pubHex = Buffer.from(pub).toString('hex');
export const spk = new Uint8Array([0, 20, ...Array(20).fill(7)]);
export const spkHex = Buffer.from(spk).toString('hex');
export const prims = { wallet: { pub }, p2wpkhScript: () => spk };
export const emptyBook = { decimals: 8, bids: [], asks: [] };
export const bid = (unit = 100, amount = 100n * T) => ({ id: 'bid', mine: false, auto: true, kind: 'preauth', unit, amount, priceSats: 10000, fullAmount: amount });
export const ask = (unit = 100, amount = 100n * T) => ({ id: 'ask', mine: false, instant: true, whole: false, kind: 'preauth', unit, amount, sats: 10000, fullAmount: amount, fullSats: 10000, minTake: T });
export const book = (bids = [bid()], asks = [ask()]) => ({ decimals: 8, bids, asks, bestBid: bids[0]?.unit ?? null, bestAsk: asks[0]?.unit ?? null });
export const askBook = book([], [ask()]);
export const bidBook = book();
export const note = (id, amount = 100n * T, verdict = { cls: 'too long' }) => ({ txid: id.repeat(64), vout: 0, amount, verdict });
export const cleanNote = (id = 'a') => note(id, 100n * T, { cls: 'bridgeable' });
export const keyOf = (n) => `${n.txid}:${Number(n.vout)}`;
// a chain with one spend of each outpoint: spends[`${txid}:${vout}`] = { txid, confirmed, vout: [{ value, scriptpubkey }] }
export const chain = (spends = {}) => ({
  outspend: async (txid, vout) => spends[`${txid}:${vout}`]?.txid || null,
  fetchTx: async (txid) => { const s = Object.values(spends).find((x) => x.txid === txid); return s ? { status: { confirmed: s.confirmed !== false }, vout: s.vout || [] } : null; },
});
export const live = ({ tacit = {}, ...extra } = {}) => makeStuckLive({ cfg, C: { btcAsset: 'aa' }, tacit: { wallet: { pub, address: () => 'fake-address' }, ...tacit }, key: new Uint8Array(32), prims,
  btc: {}, inventory: { notes: async () => [] }, storage: storage(), fetchImpl: async () => { throw new Error('network forbidden'); }, ...extra });
// the reads a loop needs, over an empty inventory and book
export const reads = (extra = {}) => ({ notes: async () => [], verdicts: async () => ({}), book: async () => emptyBook, ...extra });
