// The relay for completing a Tide Pool deposit box (dapp/spx/tide.js, the SPX page's move out of the V1 pool). The box's owner signs
// `TideBoxes.complete` naming this relay as `tipTo`; the relay simulates the call, sends it, pays the gas, and is paid the signed tip in the slot's
// token (the SPX/WETH LP held at 10^4, contracts/starfish/src/ScaledToken.sol) by the same call. It is server/starfish-move.mjs's relay
// (makeBoxRelay) with the Tide Pool's contract, path, key and price: everything that limits what the key can do is that file's, unchanged.
// Served by tacit-api under /tide-move/, so a page reaches it through the private route (server/sealed-api.mjs). Off until both are set:
//
//   TIDE_MOVE_RELAY_KEY        32-byte hex key of a dedicated account holding a little ETH (nothing else may send from it; not the Starfish relay's)
//   TIDE_MOVE_BOXES            the TideBoxes contract
//   TIDE_MOVE_RPC_URLS, TIDE_MOVE_SEND_URLS, TIDE_MOVE_DAILY_WEI    as STARFISH_MOVE_* in server/starfish-move.mjs
//   TIDE_MOVE_MAX_WEI_PER_LP   most 1e18 base units of the slot's token are ever valued at, in wei, whatever the pair says (optional)
//
//   GET  /tide-move/quote        -> { relay, tip, ready }   tip: the least of the slot's token (base units) a completion should name now
//   GET  /tide-move/quote-2, -3, -4   the same for the PEPE/ETH, BOLD and TAC/ETH slots, each in its own token
//   POST /tide-move/complete     { data } -> { id, state }
//   GET  /tide-move/status/<id>  -> { id, state, txHash?, error? }
//
// A deposit that no longer buys its shares (the rate moved before its block) can never be taken in, and TidePool.reclaim sends it back to the refund
// address it names: at once, or for any deposit after seven days. Anyone may send that, so the relay does, every TIDE_MOVE_RECLAIM_MS (default a minute,
// 0 turns it off), at most TIDE_MOVE_RECLAIMS_PER_DAY (48) a day: nobody has to notice, or hold ETH, to have their own deposit back. It finds the deposits
// in the chain's `Deposited` events, read from TIDE_MOVE_LOG_URLS.
//
// The tips are the slot's token, and they pile up in the relay's account (those of slots 2 to 4 are left there, for the operator to take). With TIDE_MOVE_ZAP set, the relay turns them back into the ETH its gas is
// paid in: every TIDE_MOVE_SWEEP_MS (default 20 minutes) it reads the pair, and when no completion is in flight and the tips would bring at least
// TIDE_MOVE_SWEEP_MIN_WEI (default 0.01 ETH) for at most a twentieth of that in gas, it signs an EIP-2612 permit of exactly those tips to the zap and
// sends `LpZap.zapOutWithPermit(tips, ETH, relay, minOut, ...)` itself, in the same nonce order as completions and privately as they are. What the
// tips are worth is the median of its own reads of the pair over the last six hours (at least three of them), so one block someone has pushed the
// pair in moves nothing: it refuses when the zap's quote is more than TIDE_MOVE_SWEEP_MAX_DEV_BPS (default 100) under that, and the call itself
// reverts below it. tools/tide-tips.mjs shows the same plan without sending.
//
//   TIDE_MOVE_ZAP              the LpZap of the slot (its WRAPPER must be the token the tips are paid in)
//   TIDE_MOVE_SWEEP_MS, TIDE_MOVE_SWEEP_MIN_WEI, TIDE_MOVE_SWEEP_MAX_DEV_BPS, TIDE_MOVE_SWEEP_SLIP_BPS (minOut under the quote, default 50)
import { makeBoxRelay, Refusal } from './starfish-move.mjs';
import { keccak_256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';

export const TIDE_CARRIED = [
  ['GET', /^\/tide-move\/(quote(?:-[234])?|status\/[0-9a-f]{64})$/],
  ['POST', /^\/tide-move\/complete$/],
];
export const SPX_PAIR = '0x52c77b0cb827afbad022e6d6caf2c44452edbc39';
export const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
export const SCALE = 10_000n;
// a first completion: the box is made, its ETH and SPX mint LP through LpZap (a swap and an add), the LP is wrapped, the deposit made, the rest swept back
const QUOTE_GAS = 1_000_000n;
const MAX_GAS = 1_600_000n;
const PRICE_KEEP_MS = 30 * 60e3;
const SWEEP_MS = 20 * 60e3;
const SWEEP_MIN_WEI = 10n ** 16n;
const SWEEP_MAX_DEV_BPS = 100n;
const FAIR_KEEP_MS = 6 * 3600e3;
const FAIR_LEAST = 3;
const SWEEP_SLIP_BPS = 50n;
const SWEEP_GAS = 400_000n;          // a permit, an unwrap, a burn, a swap and an unwrapping of WETH, with room
const PERMIT_SECS = 15 * 60;
const OUT_ETH = 1n;
const RECLAIM_MS = 60e3;
const RECLAIM_AFTER_S = 7 * 24 * 3600;    // TidePool.RECLAIM_AFTER
const RECLAIMS_PER_DAY = 48;
const RECLAIM_LOOKBACK = 60_000n;         // blocks read back at the first pass, about eight days: an older one anyone may send back
const LOG_CHUNK = 5_000n;                 // blocks to one eth_getLogs, cut down to LOG_LEAST for an endpoint that answers less
const LOG_LEAST = 100n;
// the logs' own endpoints: the first answers 5,000 blocks of any age, the other two only recent blocks or short ranges
const LOG_URLS = 'https://rpc.mevblocker.io,https://ethereum-rpc.publicnode.com,https://eth.drpc.org';
const REORG = 12n;                        // the last blocks are read again each pass

const enc = new TextEncoder();
const hex = (b) => bytesToHex(b);
const sel = (sig) => hex(keccak_256(enc.encode(sig))).slice(0, 8);
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const addrWord = (a) => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const PERMIT_TYPEHASH = hex(keccak_256(enc.encode('Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)')));
const num = (r) => { const h = String(r || '').replace(/^0x/, ''); if (h.length < 64) throw new Error('short read'); return BigInt('0x' + h.slice(0, 64)); };
const adr = (r) => '0x' + String(r || '').replace(/^0x/, '').slice(24, 64).toLowerCase();
const bytesOfHex = (h) => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));

export const DEPOSITED_TOPIC = '0x' + hex(keccak_256(enc.encode('Deposited(bytes32,uint256,uint256,bytes32,address,address)')));
/// `eth_getLogs` from the first of `urls` that answers it.
export function logReader(urls) {
  return async (filter) => {
    let last;
    for (const u of urls) {
      try {
        const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getLogs', params: [filter] }), signal: AbortSignal.timeout(12_000) });
        const j = await r.json();
        if (Array.isArray(j.result)) return j.result;
        last = new Error(j.error?.message || 'no logs in the answer');
      } catch (e) { last = e; }
    }
    throw last;
  };
}

/// A `Deposited` log as `reclaim` takes it, with the key the chain keeps it under: keccak256(abi.encode(asset, shares, body, amount, refund)).
export function depositOf(log) {
  const d = String(log?.data || '').replace(/^0x/, ''), asset = String(log?.topics?.[1] || '').replace(/^0x/, '');
  if (d.length < 256 || asset.length !== 64) return null;
  const [shares, amount, body, refund] = [0, 1, 2, 3].map((i) => d.slice(i * 64, i * 64 + 64));
  return { key: hex(keccak_256(bytesOfHex(asset + shares + body + amount + refund))), asset, shares, amount, body, refund };
}

/// One pass at a time over the pool's pending deposits: each that no block can take any more (`stale`, a frozen chain, or seven days old) is sent back
/// to its refund address with `reclaim`, one a pass, when nothing else of the relay's is in flight. `own` is the relay's (`call`, `rpc`, `send`, `open`);
/// the chain is read from `boxes.CHAIN()`, the deposits from `logs(filter)` (default: the relay's own endpoints). Resolves to
/// { sent: { refund, txHash } | null, why }, and never rejects. A log read that fails leaves its blocks for the next pass and checks what is known.
export function makeReclaimer({ own, boxes, now = () => Date.now(), perDay = RECLAIMS_PER_DAY, lookback = RECLAIM_LOOKBACK, log = () => {}, logs = null }) {
  const logsOf = logs || ((filter) => own.rpc('eth_getLogs', [filter]));
  const waiting = new Map();   // key -> deposit seen made and not yet seen gone
  let chain = null, next = null, day = '', sent = 0, busy = false;
  const hx = (n) => '0x' + n.toString(16);
  const flag = async (data) => num(await own.call(chain, data)) !== 0n;
  return async function reclaimStranded() {
    if (busy) return { sent: null, why: 'a pass is already running' };
    busy = true;
    try {
      chain ||= adr(await own.call(boxes, '0x' + sel('CHAIN()')));
      const head = BigInt(await own.rpc('eth_blockNumber', []));
      if (next == null) next = head > lookback ? head - lookback : 0n;
      for (let chunk = LOG_CHUNK; next <= head;) {
        const to = next + chunk - 1n < head ? next + chunk - 1n : head;
        let found;
        try { found = await logsOf({ address: chain, topics: [DEPOSITED_TOPIC], fromBlock: hx(next), toBlock: hx(to) }); }
        catch (e) {
          if (chunk > LOG_LEAST) { chunk = chunk / 10n > LOG_LEAST ? chunk / 10n : LOG_LEAST; continue; }
          log(`send back: blocks from ${next} are not read yet: ${String(e?.message || e).slice(0, 120)}`);
          break;
        }
        for (const l of found || []) { const d = depositOf(l); if (d) waiting.set(d.key, d); }
        next = to + 1n;
      }
      if (next > head) next = head > REORG ? head - REORG : 0n;
      const today = new Date(now()).toISOString().slice(0, 10);
      if (today !== day) { day = today; sent = 0; }
      const frozen = waiting.size ? await flag('0x' + sel('frozen()')) : false;
      for (const [key, d] of waiting) {
        const p = String(await own.call(chain, '0x' + sel('pending(bytes32)') + key)).replace(/^0x/, '');
        if (p.length < 128) throw new Error('short read');
        if (/^0+$/.test(p.slice(0, 64))) { waiting.delete(key); continue; }   // taken in by a block, or already sent back
        const old = now() / 1000 >= Number(BigInt('0x' + p.slice(64, 128))) + RECLAIM_AFTER_S;
        if (!frozen && !old && !(await flag('0x' + sel('stale(bytes32,uint256,uint256)') + d.asset + d.shares + d.amount))) continue;
        if (sent >= perDay) return { sent: null, why: 'the day\u2019s send-backs are used up' };
        if (own.open()) return { sent: null, why: 'other sends are in flight' };
        const data = '0x' + sel('reclaim(bytes32,uint256,uint256,bytes32,address)') + d.asset + d.shares + d.amount + d.body + d.refund;
        try {
          const job = await own.send({ to: chain, data, until: BigInt(Math.floor(now() / 1000) + PERMIT_SECS), label: 'reclaim' });
          sent += 1;
          log(`sending a stranded deposit back to 0x${d.refund.slice(24)}: ${job.txHash}`);
          return { sent: { key, refund: '0x' + d.refund.slice(24), txHash: job.txHash }, why: '' };
        } catch (e) {
          // one the contract will not give back now (a forced entry for it is queued, or someone else just sent it) is left for a later pass
          if (!(e instanceof Refusal) || e.status !== 400) throw e;
          log(`send back ${key.slice(0, 12)}: ${e.message}`);
        }
      }
      return { sent: null, why: 'nothing to send back' };
    } catch (e) {
      const why = e instanceof Refusal ? e.message : String(e?.message || e).slice(0, 160);
      log(`send back: ${why}`);
      return { sent: null, why };
    } finally { busy = false; }
  };
}

/// The sweep as it stands: what the relay holds in the zap's wrapper, the part that unwraps whole, what the zap would pay for it in ETH now, what
/// the recent pair reads say it is worth, the gas it would cost, and whether it should go. Reads only.
export async function planSweep({ call, relay, zap, fair, gas, minWei = SWEEP_MIN_WEI, maxDevBps = SWEEP_MAX_DEV_BPS }) {
  const wrapper = adr(await call(zap, '0x' + sel('WRAPPER()')));
  const pair = adr(await call(zap, '0x' + sel('PAIR()')));
  const mult = wrapper === pair ? 1n : num(await call(wrapper, '0x' + sel('MULT()')));
  const held = num(await call(wrapper, '0x' + sel('balanceOf(address)') + addrWord(relay)));
  const amount = held - held % mult;
  const plan = { relay, zap, wrapper, held, amount, quote: 0n, worth: 0n, gasWei: 0n, go: false, why: '' };
  if (amount === 0n) return { ...plan, why: 'no tips to turn into ETH' };
  plan.quote = num(await call(zap, '0x' + sel('quoteOut(uint256,uint8)') + word(amount) + word(OUT_ETH)));
  const w = await fair();
  if (!w) return { ...plan, why: 'not enough reads of the pair yet to say what the tips are worth' };
  plan.worth = amount * w / 10n ** 18n;
  plan.floor = plan.worth * (10_000n - maxDevBps) / 10_000n;
  const g = await gas();
  plan.gasWei = SWEEP_GAS * (g.base * 3n / 2n + g.prio);
  if (plan.quote < minWei) return { ...plan, why: `the tips bring ${plan.quote} wei, under ${minWei}` };
  if (plan.gasWei * 20n > plan.quote) return { ...plan, why: 'the gas would be more than a twentieth of what the tips bring' };
  if (plan.quote * 10_000n < plan.worth * (10_000n - maxDevBps)) return { ...plan, why: 'the zap pays well under what the pair has been worth: it may be pushed' };
  return { ...plan, go: true, why: 'worth turning into ETH' };
}

/// `zapOutWithPermit` calldata for a plan, with an EIP-2612 permit of exactly `amount` from the relay to the zap, signed by `sign(digest)`.
export async function sweepCall({ call, plan, sign, deadline, slipBps = SWEEP_SLIP_BPS }) {
  const { relay, zap, wrapper, amount, quote, floor = 0n } = plan;
  const domain = String(await call(wrapper, '0x' + sel('DOMAIN_SEPARATOR()'))).replace(/^0x/, '').slice(0, 64);
  const nonce = num(await call(wrapper, '0x' + sel('nonces(address)') + addrWord(relay)));
  const structHash = hex(keccak_256(bytesOfHex(PERMIT_TYPEHASH + addrWord(relay) + addrWord(zap) + word(amount) + word(nonce) + word(deadline))));
  const digest = hex(keccak_256(bytesOfHex('1901' + domain + structHash)));
  const { v, r, s } = sign(digest);
  // never under what the pair has been worth: a pair pushed between the plan and the block makes the call revert, not sell low
  let minOut = quote * (10_000n - slipBps) / 10_000n;
  if (minOut < floor) minOut = floor;
  const data = '0x' + sel('zapOutWithPermit(uint256,uint8,address,uint256,uint256,uint8,bytes32,bytes32)')
    + word(amount) + word(OUT_ETH) + addrWord(relay) + word(minOut) + word(deadline) + word(v) + word(r) + word(s);
  return { data, minOut, digest };
}

/// Wei that 1e18 base units of the slot's token are worth: twice the pair's WETH per LP base unit (its two sides are worth the same), over SCALE.
/// A read of the pair as it stands; null when it cannot be read.
export async function readLpWei(call, { pair = SPX_PAIR, weth = WETH, scale = SCALE } = {}) {
  const [r, s] = await Promise.all([call(pair, '0x0902f1ac'), call(pair, '0x18160ddd')]);
  const h = String(r || '').replace(/^0x/, ''), t = String(s || '').replace(/^0x/, '');
  if (h.length < 128 || t.length < 64) return null;
  const r0 = BigInt('0x' + h.slice(0, 64)), r1 = BigInt('0x' + h.slice(64, 128)), ts = BigInt('0x' + t.slice(0, 64));
  // a pair orders its two tokens by address: WETH is token0 when its address is the lower
  const wethReserve = BigInt(weth) < BigInt(otherOf(pair)) ? r0 : r1;
  if (!ts || !wethReserve) return null;
  return 2n * wethReserve * 10n ** 18n / (ts * scale);
}
// each pair's other token
export const PEPE_PAIR = '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f';
const PAIR_OTHER = { [SPX_PAIR]: '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c', [PEPE_PAIR]: '0x6982508145454ce325ddbe47a25d4ec3d2311933' };
/// Tacit's TAC/ETH Precision pool: its side 0 is ETH, and the slot's token holds ten LP base units each.
export const TAC_POOL = '0x0155358241411db868ba714ae7c83a27087e3d6e';
const TAC_DIV = 10n;
export async function readTacLpWei(call) {
  const [e, s] = (await Promise.all([call(TAC_POOL, '0x443cb4bc'), call(TAC_POOL, '0x18160ddd')])).map(num);   // reserve0(), totalSupply()
  return e && s ? 2n * e * 10n ** 18n * TAC_DIV / s : null;
}
/// Wei per BOLD, taking a BOLD to be a dollar, by Chainlink's ETH/USD; null when that is over three hours old.
const ETH_USD = '0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419';
export async function readBoldWei(call, now = Date.now()) {
  const r = String(await call(ETH_USD, '0xfeaf968c')).replace(/^0x/, '');
  if (r.length < 320) return null;
  const answer = BigInt.asIntN(256, BigInt('0x' + r.slice(64, 128))), updated = Number(BigInt('0x' + r.slice(192, 256)));
  return answer > 0n && now / 1000 - updated < 10_800 ? 10n ** 26n / answer : null;
}
const otherOf = (pair) => PAIR_OTHER[pair.toLowerCase()] || (() => { throw new Error('unknown pair'); })();

export function makeTideMove({ env = {}, rpc = null, now = () => Date.now(), pollMs = 4000, log = (m) => console.log(`[tide-move] ${m}`), send = null, lpPrice = null, logs = null } = {}) {
  const boxes = String(env.TIDE_MOVE_BOXES || '').trim().toLowerCase();
  if (!env.TIDE_MOVE_RELAY_KEY) return null;
  if (!/^0x[0-9a-f]{40}$/.test(boxes)) { log('TIDE_MOVE_BOXES is not an address: the relay stays off'); return null; }
  const ceiling = env.TIDE_MOVE_MAX_WEI_PER_LP ? BigInt(env.TIDE_MOVE_MAX_WEI_PER_LP) : null;
  const pricesOf = { 1: [], 2: [], 3: [], 4: [] };
  const readWei = { 1: (call) => readLpWei(call), 2: (call) => readLpWei(call, { pair: PEPE_PAIR, scale: 1n }), 3: (call) => readBoldWei(call, now()), 4: readTacLpWei };
  // the median of the last reads of the pair, never above the ceiling: one read of a pair someone has pushed for a block does not set the tip
  const weiPerOf = async (asset, { call }) => {
    const prices = pricesOf[asset];
    if (!prices) throw new Refusal(400, 'this relay completes Tide Pool boxes only');
    const v = asset === 1n && lpPrice ? await lpPrice() : await readWei[asset](call).catch(() => null);
    if (v) { prices.push({ at: now(), v }); while (prices.length > 5) prices.shift(); }
    const recent = prices.filter((x) => now() - x.at < PRICE_KEEP_MS).map((x) => x.v).sort((a, b) => (a < b ? -1 : 1));
    if (!recent.length) throw new Refusal(503, 'the relay cannot price the LP just now');
    let w = recent[(recent.length - 1) >> 1];
    if (asset === 1n && ceiling != null && w > ceiling) w = ceiling;
    if (w <= 0n) throw new Refusal(503, 'the relay cannot price the LP just now');
    return w;
  };
  const handler = makeBoxRelay({
    env, rpc, now, pollMs, log, send, envPrefix: 'TIDE_MOVE', prefix: '/tide-move', boxes, assets: [1n, 2n, 3n, 4n], weiPerOf,
    quoteGas: QUOTE_GAS, maxGas: MAX_GAS, routes: TIDE_CARRIED, quotePaths: { quote: 1n, 'quote-2': 2n, 'quote-3': 3n, 'quote-4': 4n }, assetWords: 'SPX/ETH LP, PEPE/ETH LP, BOLD and TAC/ETH LP',
    publicFallback: false,   // a stalled completion is re-sent privately or expires: it is never offered to the public mempool
  });
  if (!handler) return null;
  const again = env.TIDE_MOVE_RECLAIM_MS === undefined || env.TIDE_MOVE_RECLAIM_MS === '' ? RECLAIM_MS : Number(env.TIDE_MOVE_RECLAIM_MS);
  if (again > 0) {
    const urls = String(env.TIDE_MOVE_LOG_URLS || LOG_URLS).split(',').map((u) => u.trim()).filter(Boolean);
    handler.reclaim = makeReclaimer({ own: handler.own, boxes, now, log, logs: logs || (rpc ? null : logReader(urls)), perDay: Number(env.TIDE_MOVE_RECLAIMS_PER_DAY || RECLAIMS_PER_DAY) });
    const t = setInterval(() => { handler.reclaim(); }, again); t.unref?.(); handler.stopReclaim = () => clearInterval(t);
  }
  const zap = String(env.TIDE_MOVE_ZAP || '').trim().toLowerCase();
  if (zap && !/^0x[0-9a-f]{40}$/.test(zap)) log('TIDE_MOVE_ZAP is not an address: tips stay as they are');
  if (/^0x[0-9a-f]{40}$/.test(zap)) {
    const { own } = handler;
    const big = (k, d) => (env[k] ? BigInt(env[k]) : d);
    const opts = { minWei: big('TIDE_MOVE_SWEEP_MIN_WEI', SWEEP_MIN_WEI), maxDevBps: big('TIDE_MOVE_SWEEP_MAX_DEV_BPS', SWEEP_MAX_DEV_BPS) };
    const slipBps = big('TIDE_MOVE_SWEEP_SLIP_BPS', SWEEP_SLIP_BPS);
    let busy = false;
    const reads = [];
    // wei per 1e18 of the slot's token: the median of this sweep's own reads of the pair over the last six hours, none before there are three
    const fair = async () => {
      const v = await readLpWei(own.call).catch(() => null);
      if (v) { reads.push({ at: now(), v }); while (reads.length > 24) reads.shift(); }
      const recent = reads.filter((x) => now() - x.at < FAIR_KEEP_MS).map((x) => x.v).sort((a, b) => (a < b ? -1 : 1));
      return recent.length >= FAIR_LEAST ? recent[recent.length >> 1] : null;
    };
    // one pass: read the pair (which also feeds the tip's price), plan, and send only when nothing else of the relay's is in flight
    handler.sweep = async () => {
      if (busy) return { go: false, why: 'a sweep is already running' };
      busy = true;
      try {
        const plan = await planSweep({ call: own.call, relay: handler.relay, zap, fair, gas: own.gas, ...opts });
        if (!plan.go) return plan;
        if (own.open()) return { ...plan, go: false, why: 'completions are in flight' };
        const deadline = BigInt(Math.floor(now() / 1000) + PERMIT_SECS);
        const { data, minOut } = await sweepCall({ call: own.call, plan, sign: own.sign, deadline, slipBps });
        const job = await own.send({ to: zap, data, until: deadline, label: 'tips' });
        log(`turning ${plan.amount} of the slot's token into at least ${minOut} wei: ${job.txHash}`);
        return { ...plan, minOut, job };
      } catch (e) {
        const why = e instanceof Refusal ? e.message : String(e?.message || e).slice(0, 160);
        log(`sweep: ${why}`);
        return { go: false, why };
      } finally { busy = false; }
    };
    const every = Number(env.TIDE_MOVE_SWEEP_MS || SWEEP_MS);
    if (every > 0) { const t = setInterval(() => { handler.sweep(); }, every); t.unref?.(); handler.stopSweep = () => clearInterval(t); }
  }
  return handler;
}
