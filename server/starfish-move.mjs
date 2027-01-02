// The relay for completing a Starfish beta ETH, TAC, DAI or wstETH deposit box (dapp/starfish/wallet/move.js, tornado.js). A box's owner signs `TacitV2Boxes.complete` naming
// this relay as `tipTo`; the relay simulates the call, sends it, pays the gas, and is paid the signed tip in TAC by the same call. Served by
// tacit-api under /starfish-move/, so a page reaches it through the private route (server/sealed-api.mjs). Off until STARFISH_MOVE_RELAY_KEY is set.
//
//   GET  /starfish-move/quote        -> { relay, tip, ready }   tip: the least TAC (base units) a completion should name now, with room
//   GET  /starfish-move/quote-eth    -> the same for an ETH box, tip in wei
//   POST /starfish-move/complete     { data } -> { id, state }  data: the whole `complete` calldata; id: keccak256(data)
//   GET  /starfish-move/status/<id>  -> { id, state, txHash?, error? }   state: queued, sent, mined, reverted, refused, dropped
//
// What the key can do here: call `complete` on the one boxes contract, for TAC or ETH, with no value, only when the call simulates now and its tip is
// worth at least what the gas can cost. The gas price it signs with is at most the tip's worth over the gas limit, the day's spend is capped, and
// sending stops for the day after MAX_REVERTS completions that were mined and reverted.
// The same key also runs private swaps for their owner (server/starfish-swap.mjs, which says what it sends and when): `execute` and `refund` on the
// exit-and-call router, through `own.send` below, so under the same day's cap and in the same nonce order.
//
//   STARFISH_MOVE_RELAY_KEY        32-byte hex key of a dedicated account holding a little ETH (nothing else may send from it)
//   STARFISH_MOVE_RPC_URLS         comma-separated Ethereum mainnet endpoints
//   STARFISH_MOVE_SEND_URLS        comma-separated endpoints a completion is sent through, ones that keep it out of the public mempool and leave out a
//                                  transaction that would revert (default Flashbots Protect and MEV Blocker's noreverts)
//   STARFISH_MOVE_SEALED_SEND_URLS the endpoints a swap's run is sent through: ones that also show its contents to no searcher before it lands (default
//                                  Flashbots Protect with only the hash shared and the large builders named, and MEV Blocker's full privacy)
//   STARFISH_MOVE_DAILY_WEI        most gas (wei) spent in a UTC day, default 0.02 ETH: what is in flight counts for the most it can cost, what was mined for what it did
//   STARFISH_MOVE_ASIDE_DAILY_WEI  the same for the swap desk's own sends (server/starfish-swap.mjs), default 0.2 ETH
//   STARFISH_MOVE_MAX_WEI_PER_TAC  most a TAC is ever valued at, in wei, whatever the price read says (optional)
import { secp, keccak_256, hmac, sha256, concatBytes, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { makeEvmTx } from '../dapp/evm-tx.js';
import { clientIpFrom } from './harness.mjs';

// TAC's price: the confidential pool's TAC/tETH pair, both reserves in units of 1e-8 (as tacit-leader/fees.mjs reads it). → [TAC units, wei] or null.
const PRICE_POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC';
const TAC_ETH_POOL_ID = '248497bf6f943cd2b39a04bf5841056c58dfd7ef196188cb4f0ac1fd11dc7c00';
const ETH_ASSET_ID = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
async function readPrice(call) {
  const h = String(await call(PRICE_POOL, '0xb5217bb4' + TAC_ETH_POOL_ID)).replace(/^0x/, '');
  const w = (i) => BigInt('0x' + (h.slice(i * 64, i * 64 + 64) || '0'));
  if (h.length < 64 * 7 || w(0) === 0n) return null;
  const [eth, tac] = h.slice(64, 128) === ETH_ASSET_ID ? [w(3), w(4)] : [w(4), w(3)];
  return eth > 0n && tac > 0n ? [tac, eth * 10n ** 10n] : null;
}

export const BOXES = '0x0000000000004a589ba6e2eda4b4f4909bba600c';
export const SEL_COMPLETE = '6cb392d2';
export const MOVE_CARRIED = [
  ['GET', /^\/starfish-move\/(quote|quote-eth|quote-dai|quote-wsteth|status\/[0-9a-f]{64})$/],
  ['POST', /^\/starfish-move\/complete$/],
];
const UNIT = 10n ** 10n;
// What prices DAI and wstETH in ETH, read from the chain at the moment of the quote: Chainlink's ETH/USD (8 decimals) for DAI at a dollar, and wstETH's own
// stETH-per-token rate for wstETH at an ETH per stETH. A feed that is older than a few hours, zero or negative prices nothing.
export const CHAINLINK_ETH_USD = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419';
export const WSTETH = '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0';
const FEED_MAX_AGE_S = 3 * 3600;
const QUOTE_GAS = 650_000n;          // a first completion (the box is created in it) with its padding
const MAX_GAS = 1_200_000n;
const MAX_OPEN = 12;                 // completions in flight at once
const STARFISH_MAX_OPEN = 40;        // and the Starfish relay's, where many move in on the same day
const MAX_REVERTS = 6;
const PER_CLIENT = { max: 12, ms: 10 * 60e3 };
const STARFISH_PER_CLIENT = { max: 30, ms: 10 * 60e3 };   // one person may move many Tornado notes in one go
const FAILS_PER_CLIENT = { max: 8, ms: 10 * 60e3 };
const ALL_CHECKS = { max: 240, ms: 10 * 60e3 };      // completions that go through when simulated, from everyone
const ALL_MISSES = { max: 2400, ms: 10 * 60e3 };     // and those that do not: each costs the nodes one simulation, and only its caller one of its own few
const OWED_ASKS = { max: 120, ms: 10 * 60e3 };
const BODY_MAX = 4096;
const KEEP_MS = 24 * 3600e3;
const OPEN = new Set(['queued', 'sent']);
const STALL_MS = 75e3;               // a sent completion not mined by now is simulated again
const PUBLIC_MS = 180e3;             // and one that still simulates is offered to the public mempool as well
const OWN_AHEAD_SECS = 4n * 3600n;   // the furthest end of a completion the swap desk holds for a swap: signed when the swap was made, sent after it ran
const OWN_SEND_MS = 240e3;           // and how long a send of one is left unmined before its nonce is taken back: its signature lasts hours, and every send behind it waits
const CLIENT_SEND_MS = 300e3;        // the same for a caller's completion, whose signature lasts half an hour: its box still holds the coin, and its page asks again at the price of gas then
const LINE_MS = 120e3;               // but not while the line moves: an endpoint that takes only a sender's next nonce lets a rush in one by one, and the last of forty waits its turn for longer than that
const FRESH_MS = 4e3;                // a simulation this recent is not asked for again before the send
const STUCK_MS = 180e3;              // a send unmined for this long: whatever is sent now waits behind it, so the relay does not say it is ready
const REOFFER_MS = 20e3;             // a send not mined yet is handed to its endpoints again this often: one that missed it the first time gets it the next
const APART_MS = 30 * 60e3;           // after a send that went out behind completions and did not land, how long the relay's own wait for them all again
const SEND_URLS = 'https://rpc.flashbots.net,https://rpc.mevblocker.io/noreverts';
// For a send whose contents must not be seen before it lands (a swap's run): Flashbots Protect sharing only the hash, and MEV Blocker's endpoint that shares the
// transaction with no searcher. Both leave out a transaction that would revert.
// Flashbots hands a transaction to its own builder only unless others are named (`builder=`), and that one builds a fifth of the blocks: a run could wait
// minutes for one of them. So the large builders are named, by the share of blocks each built (800 blocks to 2026-12-27: Titan 53%, BuilderNet, which is
// Flashbots' own, 19%, Quasar 11%, no other above 5%). A builder named here is handed the run itself, as MEV Blocker's builders already are: it is trusted not
// to act on it, so the list stays short. The hint still shares only the hash with searchers.
const SEALED_SEND_URLS = 'https://rpc.flashbots.net?hint=hash&builder=Titan&builder=Quasar,https://rpc.mevblocker.io/fullprivacy';
const ZERO = '0x' + '00'.repeat(20);

export class Refusal extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}
const bytesOf = (h) => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));
export const idOf = (data) => bytesToHex(keccak_256(bytesOf(data)));
const addressOf = (keyHex) => '0x' + bytesToHex(keccak_256(secp.getPublicKey(bytesOf(keyHex), false).slice(1)).slice(12));
const ceilDiv = (a, b) => (a + b - 1n) / b;

/// The fields of a `complete` call, only in its one canonical encoding.
export function decodeComplete(data) {
  const s = String(data || '').toLowerCase();
  if (!new RegExp(`^0x${SEL_COMPLETE}[0-9a-f]{${14 * 64}}$`).test(s)) throw new Refusal(400, 'not a box completion');
  const w = (i) => s.slice(10 + i * 64, 10 + (i + 1) * 64);
  const n = (i) => BigInt('0x' + w(i));
  const addr = (i) => { if (n(i) >> 160n) throw new Refusal(400, 'not a box completion'); return '0x' + w(i).slice(24); };
  if (n(9) !== 320n || n(10) !== 65n) throw new Refusal(400, 'not a box completion');
  const sig = s.slice(10 + 11 * 64);
  if (!/^0*$/.test(sig.slice(130))) throw new Refusal(400, 'not a box completion');
  return { asset: n(0), owner: addr(1), shares: n(2), amount: n(3), body: '0x' + w(4), refund: addr(5), tip: n(6), tipTo: addr(7), validUntil: n(8) };
}

function bucket({ max, ms }, now) {
  const seen = new Map();
  const live = (k, t) => (seen.get(k) || []).filter((x) => t - x < ms);
  return {
    full: (k, more = 0) => live(k, now()).length + more >= max,
    add: (k) => {
      const t = now();
      if (seen.size > 20_000) for (const key of [...seen.keys()]) if (!live(key, t).length) seen.delete(key);
      seen.set(k, [...live(k, t), t]);
    },
  };
}

export function makeStarfishMove({ env = {}, rpc = null, now = () => Date.now(), pollMs = 4000, log = (m) => console.log(`[starfish-move] ${m}`), price = null, send = null, assetPrice = null } = {}) {
  return makeBoxRelay({ env, rpc, now, pollMs, log, price, send, assetPrice, maxOpen: STARFISH_MAX_OPEN, perClient: STARFISH_PER_CLIENT });
}

/// A node's refusal as an error: `revert` when the chain itself refused the call, with what it reverted with (`data`).
const rpcError = (e) => Object.assign(new Error(e.message || 'rpc error'), { revert: e.code === 3 || /revert/i.test(e.message || ''), ...(typeof e.data === 'string' ? { data: e.data } : {}) });

/// The time in a signed `validUntil`: its low 40 bits (a price mark may sit above).
const until = (x) => BigInt(x.validUntil) & ((1n << 40n) - 1n);

/// A relay that completes deposit boxes of one boxes contract (TacitV2Boxes, or TideBoxes, whose `complete` is the same call). Starfish beta's is
/// makeStarfishMove; server/tide-move.mjs makes the Tide Pool's with its own path, contract, key, assets and gas. `weiPerOf(asset, ctx)` (optional)
/// prices a whole token of an asset (1e18 base units) in wei, for an asset this relay's own table does not price; `routes` are the requests it serves.
/// `free` (optional, { owed({ asset, owner | box }) -> bool, sent({ asset, owner }) }) names the completions this relay sends with no tip: one whose tip
/// does not cover the gas is refused unless `free.owed` says yes, and GET <prefix>/owed-<asset>/<box> answers { owed } before anything is signed.
export function makeBoxRelay({ env = {}, rpc = null, now = () => Date.now(), pollMs = 4000, log = (m) => console.log(`[starfish-move] ${m}`), price = null, send = null, assetPrice = null,
  envPrefix = 'STARFISH_MOVE', prefix = '/starfish-move', boxes = BOXES, assets = [1n, 2n, 3n, 4n], weiPerOf = null, quoteGas = QUOTE_GAS, maxGas = MAX_GAS, routes = MOVE_CARRIED,
  quotePaths = { quote: 2n, 'quote-eth': 1n, 'quote-dai': 3n, 'quote-wsteth': 4n }, assetWords = 'ETH, TAC, DAI and wstETH', publicFallback = true, free = null, maxOpen = MAX_OPEN, perClient = PER_CLIENT } = {}) {
  const E = (k) => env[`${envPrefix}_${k}`];
  const key = String(E('RELAY_KEY') || '').trim().replace(/^0x/, '');
  if (!key) return null;
  if (!/^[0-9a-fA-F]{64}$/.test(key)) { log(`${envPrefix}_RELAY_KEY is not a 32-byte hex key: the relay stays off`); return null; }
  if (!/^0x[0-9a-f]{40}$/.test(String(boxes || ''))) { log('no boxes contract is named: the relay stays off'); return null; }
  secp.etc.hmacSha256Sync ||= (k, ...m) => hmac(sha256, k, concatBytes(...m));
  const relay = addressOf(key);
  const urls = String(E('RPC_URLS') || 'https://ethereum-rpc.publicnode.com,https://eth.drpc.org').split(',').map((u) => u.trim()).filter(Boolean);
  const call = rpc || (async (method, params) => {
    let last;
    for (const u of urls) {
      try {
        const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12_000) });
        const j = await r.json();
        if (!j.error) return j.result;
        last = rpcError(j.error);
        if (last.revert || /already known|nonce too low/i.test(last.message)) throw last;
      } catch (e) { if (e.revert || /already known|nonce too low/i.test(e.message || '')) throw e; last = e; }
    }
    throw last;
  });
  const sendUrls = String(E('SEND_URLS') || SEND_URLS).split(',').map((u) => u.trim()).filter(Boolean);
  const sealedUrls = String(E('SEALED_SEND_URLS') || SEALED_SEND_URLS).split(',').map((u) => u.trim()).filter(Boolean);
  // A read that carries what a sealed send carries (the simulation of a swap's run) is asked only of the endpoints that send is made through, in turn: an
  // ordinary node shown the call could make it itself. (With an `rpc` or a `send` handed in, a test's or a fork's, that one node is all there is.)
  const sealedCall = rpc || send ? call : async (method, params) => {
    let last;
    for (const u of sealedUrls) {
      try {
        const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12_000) });
        const j = await r.json();
        if (!j.error) return j.result;
        last = rpcError(j.error);
        if (last.revert) throw last;
      } catch (e) { if (e.revert) throw e; last = e; }
    }
    throw last || new Error('no sealed endpoint is set');
  };
  const sendQuietly = send || (rpc ? (raw) => call('eth_sendRawTransaction', [raw]) : async (raw, o = {}) => {
    const asks = (o.sealed ? sealedUrls : sendUrls).map(async (u) => {
      try {
        const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [raw] }), signal: AbortSignal.timeout(12_000) });
        const j = await r.json();
        if (j.error && !/already known/i.test(j.error.message || '')) throw new Error(j.error.message || 'rpc error');
      } catch (e) {
        // said even when another endpoint took it: one that never got a send is why it can wait minutes for a block (the endpoint is named without its query)
        if (!o.again) log(`send via ${u.replace(/^https?:\/\//, '').replace(/[?#].*$/, '')}: ${String(e?.message || e).slice(0, 160)}`);
        throw e;
      }
    });
    // (offered again, every endpoint is waited for: the one that took it before answers at once and says nothing new)
    if (o.again) { await Promise.allSettled(asks); return; }
    await Promise.any(asks).catch((e) => { throw e.errors?.[0] || e; });
  });
  const dailyWei = BigInt(E('DAILY_WEI') || 20_000_000_000_000_000n);
  // the relay's own sends that are set `aside` (the swap desk's: runs its bounties pay for, returns, announcements) have a day's gas of their own, so neither
  // they nor the completions can use up the other's
  const asideDailyWei = BigInt(E('ASIDE_DAILY_WEI') || 200_000_000_000_000_000n);
  const maxWeiPerTac = E('MAX_WEI_PER_TAC') ? BigInt(E('MAX_WEI_PER_TAC')) : null;
  const evmTx = makeEvmTx({ secp, keccak256: keccak_256 });
  const jobs = new Map();
  const prices = [];
  const clients = bucket(perClient, now), fails = bucket(FAILS_PER_CLIENT, now), checks = bucket(ALL_CHECKS, now), misses = bucket(ALL_MISSES, now), asks = bucket(OWED_ASKS, now);
  const looking = new Map();   // caller -> how many of its completions are being looked at now
  let day = '', reserved = 0n, asideReserved = 0n, reverts = 0, apartUntil = 0;
  const today = () => {
    const d = new Date(now()).toISOString().slice(0, 10);
    if (d !== day) { day = d; reserved = 0n; asideReserved = 0n; reverts = 0; }
  };
  // What a job counts for against its day's cap: the most it can cost while it is in flight, and once it is over what it did. One amount, however often its nonce was
  // asked back: only one of the transactions signed for it can ever be mined.
  const hold = (job, cost) => {
    today();
    const was = job.held && job.held.day === day ? job.held.cost : 0n;
    if (job.aside) asideReserved += cost - was; else reserved += cost - was;
    job.held = { day, cost };
  };
  // (a receipt that does not say what it cost leaves what was set aside)
  const settle = (job, r) => {
    let cost = null;
    try { cost = BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice); } catch { return; }
    hold(job, cost);
  };
  const stuck = () => [...jobs.values()].some((j) => j.state === 'sent' && now() - j.sentAt > STUCK_MS);

  // wei one whole TAC is taken to be worth: the median of the last reads of the pair, never above the configured ceiling
  async function weiPerTac() {
    const p = price ? await price() : await readPrice((to, data) => call('eth_call', [{ to, data }, 'latest'])).catch(() => null);
    if (p) { prices.push({ at: now(), v: p[1] * 10n ** 8n / p[0] }); while (prices.length > 5) prices.shift(); }
    const recent = prices.filter((x) => now() - x.at < 30 * 60e3).map((x) => x.v).sort((a, b) => (a < b ? -1 : 1));
    if (!recent.length) throw new Refusal(503, 'the relay cannot price TAC just now');
    let v = recent[(recent.length - 1) >> 1];
    if (maxWeiPerTac != null && v > maxWeiPerTac) v = maxWeiPerTac;
    if (v <= 0n) throw new Refusal(503, 'the relay cannot price TAC just now');
    return v;
  }
  async function gasTerms() {
    const [block, tip] = await Promise.all([call('eth_getBlockByNumber', ['latest', false]), call('eth_maxPriorityFeePerGas', []).then(BigInt, () => 100_000_000n)]);
    const base = BigInt(block.baseFeePerGas || 0);
    const prio = tip < 10_000_000n ? 10_000_000n : tip > 2_000_000_000n ? 2_000_000_000n : tip;
    return { base, prio, least: base * 9n / 8n + prio, most: 2n * base + prio };
  }
  async function weiPerDai() {
    if (assetPrice) { const v = await assetPrice(3n); if (v > 0n) return v; throw new Refusal(503, 'the relay cannot price DAI just now'); }
    const r = String(await call('eth_call', [{ to: CHAINLINK_ETH_USD, data: '0xfeaf968c' }, 'latest']).catch(() => '0x')).replace(/^0x/, '');
    if (r.length < 320) throw new Refusal(503, 'the relay cannot price DAI just now');
    const answer = BigInt.asIntN(256, BigInt('0x' + r.slice(64, 128))), updated = BigInt('0x' + r.slice(192, 256));
    if (answer <= 0n || BigInt(Math.floor(now() / 1000)) - updated > BigInt(FEED_MAX_AGE_S)) throw new Refusal(503, 'the relay cannot price DAI just now');
    return 10n ** 26n / answer;           // wei per DAI at one dollar: 1e18 * 1e8 / (USD per ETH, 8 decimals)
  }
  async function weiPerWsteth() {
    if (assetPrice) { const v = await assetPrice(4n); if (v > 0n) return v; throw new Refusal(503, 'the relay cannot price wstETH just now'); }
    const r = String(await call('eth_call', [{ to: WSTETH, data: '0x035faf82' }, 'latest']).catch(() => '0x')).replace(/^0x/, '');
    const v = r.length === 64 ? BigInt('0x' + r) : 0n;
    if (v < 10n ** 18n || v > 3n * 10n ** 18n) throw new Refusal(503, 'the relay cannot price wstETH just now');
    return v;                             // wei per wstETH, taking a stETH to be an ETH
  }
  // wei one whole token of the box's asset is taken to be worth: ETH is itself
  const chainCall = (to, data) => call('eth_call', [{ to, data }, 'latest']);
  const weiPer = (asset) => (weiPerOf ? weiPerOf(asset, { call: chainCall, now, env })
    : asset === 1n ? Promise.resolve(10n ** 18n) : asset === 3n ? weiPerDai() : asset === 4n ? weiPerWsteth() : weiPerTac());
  const quotes = new Map(), quoting = new Map();
  async function quote(asset = 2n) {
    today();
    let quoted = quotes.get(asset);
    if (!quoted || now() - quoted.at > 12_000) {
      // concurrent asks share one read: a burst of quote requests costs the RPC one set of calls, not one each
      let p = quoting.get(asset);
      if (!p) {
        p = (async () => {
          const [g, v, bal] = await Promise.all([gasTerms(), weiPer(asset), call('eth_getBalance', [relay, 'latest']).then(BigInt).catch(() => null)]);
          // room for the base fee to rise for a few blocks between the quote and the send
          const wei = quoteGas * (g.base * 3n / 2n + g.prio);
          const tip = ceilDiv(ceilDiv(wei * 10n ** 18n, v), UNIT) * UNIT;
          quotes.set(asset, { at: now(), tip, wei, bal });
        })().finally(() => quoting.delete(asset));
        quoting.set(asset, p);
      }
      await p;
      quoted = quotes.get(asset);
    }
    // ready: one that pays this tip would be sent now and not wait. (A page spends a note on this answer, so it says no whenever `complete` below would: no room left in
    // the day for what such a tip lets it cost, no ETH for it, or something sent before it that no block takes. A balance that cannot be read stops nothing.)
    return { relay, tip: String(quoted.tip), ready: reverts < MAX_REVERTS && reserved + quoted.wei <= dailyWei && (quoted.bal == null || quoted.bal >= quoted.wei) && !stuck() };
  }

  let turn = Promise.resolve();
  const inTurn = (f) => { const run = turn.then(f); turn = run.then(() => {}, () => {}); return run; };
  const signed = (tx) => evmTx.signEip1559({ chainId: 1n, value: 0n, ...tx }, key);
  async function broadcast(raw) {
    try { await call('eth_sendRawTransaction', [raw]); } catch (e) { if (!/already known/i.test(e.message || '')) throw e; }
  }
  // How many of the relay's transactions are mined: every job in flight asks this at about the same time, so one read answers them all
  let counting = null, line = null, movedAt = 0;   // (`movedAt`: when that count was last seen to grow)
  const minedCount = () => {
    if (!counting) {
      const p = counting = Promise.resolve(call('eth_getTransactionCount', [relay, 'latest'])).then((x) => { const n = BigInt(x); if (line != null && n > line) movedAt = now(); if (line == null || n > line) line = n; return n; });
      const t = setTimeout(() => { if (counting === p) counting = null; }, pollMs / 2); t.unref?.();
    }
    return counting;
  };
  async function watch(job) {
    await follow(job);
    if (job.behind && job.state === 'dropped') apartUntil = now() + APART_MS;
  }
  async function follow(job) {
    for (;;) {
      await new Promise((ok) => { const t = setTimeout(ok, pollMs); t.unref?.(); });
      try {
        // no receipt is asked for before the job's nonce is used: forty in flight then cost the nodes one read a round, not forty
        const used = await minedCount();
        if (used > job.nonce) for (const h of job.hashes) {
          const r = await call('eth_getTransactionReceipt', [h]);
          if (!r) continue;
          if (h !== job.txHash) { job.state = 'dropped'; job.error = 'the completion was not mined in time'; settle(job, r); }
          else if (r.status === '0x1') {
            job.state = 'mined';
            settle(job, r);
            // an ETH completion that landed (this relay's asset 1; a relay with prices of its own, as the Tide Pool's, has another token there) paid the relay its tip in the same call, and the tip covers the most its gas could cost (checked when it was signed): it cost the day nothing,
            // so what was set aside for it is given back. The day's cap then bounds what is in flight and what was lost, not how many people can move in
            if (job.paid) hold(job, 0n);
          }
          // a send-back someone else made first is no fault of the relay's, and has its own daily cap: it does not count towards the reverts that stop it
          else { job.state = 'reverted'; job.error = 'Ethereum refused the completion'; settle(job, r); if (job.owner !== 'own:reclaim' && !job.aside && !job.desk) reverts++; }
          return;
        }
        // a nonce used by none of this job's transactions (its send was lost and a later job took it) will never bring a receipt
        job.gone = used > job.nonce ? (job.gone || 0) + 1 : 0;
        if (job.gone >= 3) { job.state = 'dropped'; job.error = 'the completion was not mined'; return; }
        if (!job.dead && !job.gone && job.hashes.length === 1 && now() - job.sentAt > STALL_MS) {
          // (neither a simulation that cannot be asked for nor a node that will not take the send, for one because gas is past what it pays, may keep the nonce from being
          // taken back below)
          let passes = false;
          try { await (job.sealed ? sealedCall : call)('eth_estimateGas', [{ from: relay, to: job.to || boxes, data: job.data }]); passes = true; } catch (e) { if (e.revert) job.dead = true; }
          if (passes && publicFallback && !job.quiet && now() - job.sentAt > PUBLIC_MS) await broadcast(job.raw).catch((e) => log(`offer ${job.id.slice(0, 12)}: ${String(e?.message || e).slice(0, 160)}`));
        }
        // past the signature's time, or once its box was taken from under it, the call can only revert: its nonce is taken back with a transfer of nothing to the relay itself.
        // Everything sent later waits for that nonce, so this goes on until it is used: each minute the same transfer is offered again (a node may have refused it, or let
        // it go), and a dearer one is signed when gas has gone past what the last may pay, at the price of gas now and never under what a node asks of a replacement
        const late = !!job.stopAt && now() > job.stopAt && (!job.patient || now() - movedAt > LINE_MS);
        const spent = job.dead || !!job.cancel || now() / 1000 > Number(until(job)) + 30 || late;
        if (spent && now() - (job.cancelAt ?? (job.dead ? 0 : job.sentAt)) > 60e3) {
          job.cancelAt = now();
          const g = await gasTerms(), up = (v, least) => { const x = v * 5n / 4n + 1n; return x > least ? x : least; };
          if (!job.cancel || job.maxFee < g.least || job.prio * 2n < g.prio) {
            job.maxFee = up(job.maxFee, g.most);
            job.prio = up(job.prio, g.prio);
            if (job.prio > job.maxFee) job.prio = job.maxFee;
            const tx = signed({ nonce: job.nonce, maxPriorityFeePerGas: job.prio, maxFeePerGas: job.maxFee, gasLimit: 21_000n, to: relay, data: '0x' });
            job.cancel = tx.raw;
            job.hashes.push(tx.txHash);
            if (21_000n * job.maxFee > (job.held?.cost ?? 0n)) hold(job, 21_000n * job.maxFee);   // its gas counts against the day's cap too
          }
          await broadcast(job.cancel);
        }
        // A send is taken as made once one endpoint has it, and the other may never have got it: it answered late, or had not yet seen the block the call
        // needs and left the call out as one that reverts. So the same signed bytes are handed to every endpoint again while the send is unmined and still
        // good. (2026-12-27: a swap's run that only one endpoint took waited 19 blocks, and landed in the next block once both had it.)
        if (!spent && !job.dead && !job.gone && job.hashes.length === 1 && now() - (job.offeredAt || job.sentAt) >= REOFFER_MS) {
          job.offeredAt = now();
          await sendQuietly(job.raw, { sealed: !!job.sealed, again: true }).catch(() => {});
        }
      } catch (e) { log(`watch ${job.id.slice(0, 12)}: ${String(e?.message || e).slice(0, 160)}`); }
    }
  }

  // (`own`: handed in by the relay's own swap desk, which holds a completion its swap's owner signed ahead of the swap: that one may be good for longer than an
  // hour, and is not counted against a client. `before`: asked once everything else has passed and nothing is signed yet; a throw from it ends the completion
  // unsent. The desk hands the deposit's spend to the node there, so the completion goes out only when the node has taken the spend a moment before)
  async function complete(data, client, { own = false, before = null } = {}) {
    const c = decodeComplete(data);
    const id = idOf(data);
    const had = jobs.get(id);
    // (one of the desk's that was taken back unmined may be sent again)
    if (had && had.state !== 'refused' && !(own && had.state === 'dropped')) return had;
    if (!assets.includes(c.asset)) throw new Refusal(400, `this relay completes ${assetWords} boxes only`);
    if (c.tipTo !== relay) throw new Refusal(400, 'the completion does not pay this relay');
    if (c.refund === ZERO || c.owner === ZERO || c.amount === 0n || c.shares === 0n) throw new Refusal(400, 'not a box completion');
    const secs = BigInt(Math.floor(now() / 1000));
    if (until(c) < secs + 180n || until(c) > secs + (own ? OWN_AHEAD_SECS : 3600n)) throw new Refusal(400, 'the signature must be good for between 3 minutes and an hour');
    today();
    if (reverts >= MAX_REVERTS || reserved >= dailyWei) throw new Refusal(503, 'the relay is not sending just now');
    const miss = () => { if (!own) { fails.add(client); misses.add('all'); } };
    let seen = null;
    if (!own) {
      // One that would not go through costs its caller and nobody else: it is simulated before it takes one of the places or the checks everyone shares, and what a caller
      // has being looked at counts with what was refused of it
      const n = looking.get(client) || 0;
      if (clients.full(client) || fails.full(client, n) || checks.full('all') || misses.full('all')) throw new Refusal(429, 'too many requests: try again in a few minutes');
      looking.set(client, n + 1);
      try { const est = BigInt(await call('eth_estimateGas', [{ from: relay, to: boxes, data }])); seen = { est, at: now() }; }
      catch (e) {
        if (!e.revert) throw new Refusal(503, 'Ethereum cannot be read just now');
        miss();
        throw new Refusal(400, 'the completion would not go through now');
      } finally { const left = looking.get(client) - 1; if (left > 0) looking.set(client, left); else looking.delete(client); }
      // (the same one, asked for twice at once)
      const same = jobs.get(id);
      if (same && same.state !== 'refused') return same;
    }
    const open = [...jobs.values()].filter((j) => OPEN.has(j.state));
    if (open.length >= maxOpen) throw new Refusal(429, 'the relay is busy: try again in a few minutes');
    if (open.some((j) => j.owner === c.owner)) throw new Refusal(409, 'a completion of this box is already being sent');
    checks.add('all');
    const job = { id, state: 'queued', owner: c.owner, validUntil: c.validUntil, at: now(), hashes: [], ...(own ? { desk: true } : {}) };
    jobs.set(id, job);
    for (const [k, j] of jobs) if (!OPEN.has(j.state) && now() - j.at > KEEP_MS) jobs.delete(k);
    try {
      await inTurn(async () => {
        let est;
        try { est = seen && now() - seen.at < FRESH_MS ? seen.est : BigInt(await call('eth_estimateGas', [{ from: relay, to: boxes, data }])); }
        catch (e) {
          if (e.revert) { miss(); throw new Refusal(400, 'the completion would not go through now'); }
          throw new Refusal(503, 'Ethereum cannot be read just now');
        }
        const gasLimit = est * 5n / 4n;
        if (gasLimit > maxGas) { miss(); throw new Refusal(400, 'the completion takes more gas than this relay sends'); }
        const [g, v] = await Promise.all([gasTerms(), weiPer(c.asset)]);
        const worth = c.tip * v / 10n ** 18n;
        const afford = worth / gasLimit;
        // one this relay was tipped to complete before, whose deposit came back, goes once more with no tip (`free`)
        const gift = afford < g.least && free ? await Promise.resolve(free.owed({ asset: c.asset, owner: c.owner })).catch(() => false) : false;
        if (afford < g.least && !gift) {
          miss();
          throw new Refusal(402, 'the tip no longer covers the gas', { needTip: String(ceilDiv(ceilDiv(gasLimit * (g.base * 3n / 2n + g.prio) * 10n ** 18n, v), UNIT) * UNIT) });
        }
        const maxFee = gift || afford >= g.most ? g.most : afford;
        const prio = g.prio < maxFee ? g.prio : maxFee;
        const cost = gasLimit * maxFee;
        if (reserved + cost > dailyWei) throw new Refusal(503, 'the relay is not sending just now');
        let [nonce, bal] = await Promise.all([call('eth_getTransactionCount', [relay, 'pending']), call('eth_getBalance', [relay, 'latest'])]);
        // a completion sent privately is not in any node's pending count
        nonce = BigInt(nonce);
        for (const j of jobs.values()) if (j.state === 'sent' && j.nonce >= nonce) nonce = j.nonce + 1n;
        if (BigInt(bal) < cost) { log(`the relay ${relay} is out of ETH`); throw new Refusal(503, 'the relay is not sending just now'); }
        if (before) await before();
        if (!own) clients.add(client);
        hold(job, cost);
        if (c.asset === 1n && !weiPerOf && !gift) job.paid = true;
        Object.assign(job, { nonce, maxFee, prio, sentAt: now(), data: data.toLowerCase(), stopAt: now() + (own ? OWN_SEND_MS : CLIENT_SEND_MS), patient: !own });
        const tx = signed({ nonce: job.nonce, maxPriorityFeePerGas: prio, maxFeePerGas: maxFee, gasLimit, to: boxes, data: data.toLowerCase() });
        job.txHash = tx.txHash;
        job.raw = tx.raw;
        job.hashes.push(tx.txHash);
        job.state = 'sent';
        if (gift) free.sent({ asset: c.asset, owner: c.owner });
        // a send whose answer is lost may still be mined: the job stays sent and watched, and its nonce is taken back once the signature has expired
        await sendQuietly(tx.raw).catch((e) => log(`send ${id.slice(0, 12)}: ${String(e?.message || e).slice(0, 200)}`));
      });
    } catch (e) {
      job.state = 'refused';
      job.error = e instanceof Refusal ? e.message : 'the completion could not be sent';
      if (!(e instanceof Refusal)) log(`send ${id.slice(0, 12)}: ${String(e?.message || e).slice(0, 200)}`);
      throw e;
    }
    watch(job);
    return job;
  }

  // The relay's own call (the Tide Pool relay turning its tips into ETH, server/tide-move.mjs): sent in the same turn and nonce order as completions,
  // under the same day's gas reservation, watched the same way, and its nonce taken back with a transfer of nothing once `until` (seconds) has passed.
  // `quiet`: never offered to the public mempool (a swap run for its owner, server/starfish-swap.mjs: its price floor is an old one). `aside`: a revert of it
  // does not count towards the reverts that stop completions for the day (its sender keeps its own count), and its gas is reserved against the day's cap for
  // such sends (`asideDailyWei`), not the completions'. `sealed`: its contents are shown to no searcher and to no ordinary node before it lands: sent only
  // through `sealedUrls`, simulated only there, and never offered publicly (it is `quiet` too, whatever was asked).
  // `gasCap`: the most gas this one send may be limited to, when its caller allows more than a completion needs (a swap along an aggregator's route).
  // `beside`: it may go out behind completions in flight, in the one nonce order (the swap desk's: on a day when many move in there is always one). Only while they
  // move: behind one that is not mined after STALL_MS, or is being taken back, it would run out of its own time. One of these at a time; and once one that went
  // out behind others did not land, all wait for an empty relay for APART_MS, as every completion after it waited on its nonce. `job.behind`: how many it followed.
  async function sendOwn({ to, data, until, label = 'own', quiet = false, aside = false, sealed = false, gasCap = maxGas, beside = false }) {
    to = String(to || '').toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(to) || to === boxes) throw new Error('not a call this relay makes of its own');
    const ahead = () => {
      const open = [...jobs.values()].filter((j) => OPEN.has(j.state));
      if (open.length && (!beside || now() < apartUntil || open.some((j) => j.owner.startsWith('own:') || j.dead || j.hashes.length > 1 || now() - (j.sentAt ?? j.at) >= STALL_MS))) throw new Refusal(409, 'the relay has sends in flight');
      return open.length;
    };
    ahead();
    const id = idOf(data);
    const job = { id, state: 'queued', owner: `own:${label}`, validUntil: BigInt(until), at: now(), hashes: [], to, quiet: !!quiet || !!sealed, aside: !!aside, sealed: !!sealed };
    await inTurn(async () => {
      if (beside) job.behind = ahead();   // (asked again: others may have been taken in while this one waited its turn)
      today();
      const cap = aside ? asideDailyWei : dailyWei, used = () => (aside ? asideReserved : reserved);
      if (reverts >= MAX_REVERTS || used() >= cap) throw new Refusal(503, 'the relay is not sending just now');
      let est;
      try { est = BigInt(await (sealed ? sealedCall : call)('eth_estimateGas', [{ from: relay, to, data }])); }
      catch (e) { if (e.revert) throw new Refusal(400, 'the call would not go through now'); throw e; }
      const gasLimit = est * 5n / 4n;
      if (gasLimit > gasCap) throw new Refusal(400, 'the call takes more gas than this relay sends');
      const g = await gasTerms();
      const cost = gasLimit * g.most;
      if (used() + cost > cap) throw new Refusal(503, 'the relay is not sending just now');
      let [nonce, bal] = await Promise.all([call('eth_getTransactionCount', [relay, 'pending']), call('eth_getBalance', [relay, 'latest'])]);
      nonce = BigInt(nonce);
      for (const j of jobs.values()) if (j.state === 'sent' && j.nonce >= nonce) nonce = j.nonce + 1n;
      if (BigInt(bal) < cost) throw new Refusal(503, 'the relay is out of ETH');
      hold(job, cost);
      Object.assign(job, { nonce, maxFee: g.most, prio: g.prio, sentAt: now(), data: data.toLowerCase(), gasLimit });
      const tx = signed({ nonce, maxPriorityFeePerGas: g.prio, maxFeePerGas: g.most, gasLimit, to, data: data.toLowerCase() });
      Object.assign(job, { txHash: tx.txHash, raw: tx.raw, state: 'sent' });
      job.hashes.push(tx.txHash);
      jobs.set(id, job);
      await sendQuietly(tx.raw, { sealed: !!sealed }).catch((e) => log(`send own ${label}: ${String(e?.message || e).slice(0, 200)}`));
    });
    watch(job);
    return job;
  }

  const shown = (j) => ({ id: j.id, state: j.state, ...(j.txHash ? { txHash: j.txHash } : {}), ...(j.error ? { error: j.error } : {}) });
  const json = (res, code, body) => { res.writeHead(code, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const handler = async (nodeReq, nodeRes) => {
    const method = String(nodeReq.method || 'GET').toUpperCase();
    const path = String(nodeReq.url).split('?')[0];
    if (method === 'OPTIONS') { nodeReq.resume(); nodeRes.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }); return nodeRes.end(); }
    if (!routes.some(([m, re]) => m === method && re.test(path))) { nodeReq.resume(); return json(nodeRes, 404, { error: 'not a relay call' }); }
    try {
      const asked = path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : '';
      if (method === 'GET' && Object.hasOwn(quotePaths, asked)) return json(nodeRes, 200, await quote(quotePaths[asked]));
      const owes = method === 'GET' ? /^owed-([1-9])\/(0x[0-9a-f]{40})$/.exec(asked) : null;
      if (owes) {
        // asked before a completion is signed. Never an error: a relay that cannot say answers no, and the completion names its tip as ever
        const can = !!free && assets.includes(BigInt(owes[1])) && !asks.full('all');
        if (can) asks.add('all');
        return json(nodeRes, 200, { owed: can ? !!(await Promise.resolve(free.owed({ asset: BigInt(owes[1]), box: owes[2] })).catch(() => false)) : false });
      }
      if (method === 'GET') {
        const j = jobs.get(path.slice(`${prefix}/status/`.length));
        return j ? json(nodeRes, 200, shown(j)) : json(nodeRes, 404, { error: 'no such completion' });
      }
      const chunks = []; let n = 0;
      for await (const ch of nodeReq) { n += ch.length; if (n > BODY_MAX) return json(nodeRes, 413, { error: 'too large' }); chunks.push(ch); }
      let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(nodeRes, 400, { error: 'the body is not JSON' }); }
      return json(nodeRes, 200, shown(await complete(String(body?.data || ''), clientIpFrom(nodeReq, env))));
    } catch (e) {
      if (e instanceof Refusal) return json(nodeRes, e.status, { error: e.message, ...e.extra });
      return json(nodeRes, 502, { error: 'the relay could not finish this request' });
    }
  };
  handler.relay = relay;
  handler.boxes = boxes;
  // what server/tide-move.mjs's own sends use (the tip sweep, the send-back of a stranded deposit): the key itself never leaves this closure,
  // only signatures of a 32-byte digest it is handed. `rpc` is the relay's read endpoints, for the logs a plain `call` cannot ask for.
  handler.own = {
    rpc: call,
    rpcSealed: sealedCall,
    // a completion the desk holds for a swap it ran (server/starfish-swap.mjs `bringIn`): taken under the relay's own rules for one, the tip and the simulation among them
    complete: (data, { before = null } = {}) => complete(data, 'own:swap', { own: true, before }),
    boxes,
    send: sendOwn,
    open: () => [...jobs.values()].filter((j) => OPEN.has(j.state)).length,
    job: (id) => jobs.get(id),
    call: chainCall,
    gas: gasTerms,
    weiPer,
    ready: (o = {}) => { today(); return reverts < MAX_REVERTS && reserved < dailyWei && (!o.aside || asideReserved < asideDailyWei) && !stuck(); },
    sign: (digest) => { const sig = secp.sign(bytesOf(digest), bytesOf(key)); return { v: 27 + sig.recovery, r: sig.r, s: sig.s }; },
  };
  return handler;
}
