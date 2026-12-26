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
//   GET  /tide-move/owed-<slot>/<box>   -> { owed }   whether the box's next completion may name no tip (below)
//   POST /tide-move/complete     { data } -> { id, state }
//   GET  /tide-move/status/<id>  -> { id, state, txHash?, error? }
//   GET  /tide-move/exit-quote-<slot>, POST /tide-move/exit, GET /tide-move/exit/<box>   private exits settled for their owner (server/tide-exit.mjs;
//                                TIDE_MOVE_EXITS=0 turns them off)
//
// A deposit that no longer buys its shares (the rate moved before its block) can never be taken in, and TidePool.reclaim sends it back to the refund
// address it names: at once, or for any deposit after seven days. Anyone may send that, so the relay does, every TIDE_MOVE_RECLAIM_MS (default a minute,
// 0 turns it off), at most TIDE_MOVE_RECLAIMS_PER_DAY (48) a day: nobody has to notice, or hold ETH, to have their own deposit back. It finds the deposits
// in the chain's `Deposited` events, read from TIDE_MOVE_LOG_URLS. The Starfish chain's pending deposits are kept and given back the same way, so the relay
// sends those back too (the chain of TIDE_MOVE_STARFISH_BOXES, default the live boxes contract; 0 turns it off), with their own count of the day's sends.
//
// A box the relay was tipped to complete, whose deposit then came back, is completed once more with no tip: one free send for each paid one that came
// back, at most TIDE_MOVE_FREE_PER_DAY (12, 0 turns it off) a day in all. It is read from the two contracts' events of the last two days, a minute at a
// time (makeOwed), from TIDE_MOVE_LOG_URLS.
//
// The tips are the slot's token (the pool's LP, or BOLD) and they pile up in the relay's account. With TIDE_MOVE_ZAP set, the relay applies the fee
// policy to them (FEE_SLOTS): SPX and TAC are kept, PEPE and BOLD are sold for ETH. An SPX or TAC tip is taken out of its pool in two sends, unwrap then
// withdraw: the token stays with the relay and the ETH side pays gas. Every TIDE_MOVE_SWEEP_MS (default 20 minutes) it sends at most one step, when no
// completion is in flight, the holding is worth at least TIDE_MOVE_SWEEP_MIN_WEI (default 0.01 ETH) and the gas at most a twentieth of it, in the same
// nonce order as completions and privately as they are. What a tip is worth is the median of its own reads of that pool over the last six hours (at
// least three), so one block someone has pushed a pool in moves nothing. A sale never takes under that: PEPE by no more than
// TIDE_MOVE_SWEEP_MAX_DEV_BPS (default 100), BOLD by 200 against Chainlink's ETH/USD. A withdrawal names no minimum: a proportional share of a pool
// is never worth less, at the fair price, for the pool having been pushed. tools/tide-tips.mjs shows the same plan without sending.
//
//   TIDE_MOVE_ZAP              any address: switches the fee policy on (the pools it uses are the constants below)
//   TIDE_MOVE_SWEEP_MS, TIDE_MOVE_SWEEP_MIN_WEI, TIDE_MOVE_SWEEP_MAX_DEV_BPS, TIDE_MOVE_SWEEP_SLIP_BPS (PEPE's minOut under the quote, default 50)
import { BOXES as STARFISH_BOXES, makeBoxRelay, Refusal } from './starfish-move.mjs';
import { keccak_256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { EXIT_CARRIED, makeTideExits } from './tide-exit.mjs';

export const TIDE_CARRIED = [
  ['GET', /^\/tide-move\/(quote(?:-[234])?|owed-[1-4]\/0x[0-9a-f]{40}|status\/[0-9a-f]{64})$/],
  ['POST', /^\/tide-move\/complete$/],
  ...EXIT_CARRIED,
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
const FREE_PER_DAY = 12;
const FREE_LOOKBACK = 14_400n;            // blocks, about two days: a deposit that came back is made again within hours
const FREE_GAP_MS = 10 * 60e3;            // after a free send the box is owed nothing until its event can have been read
const FREE_SCAN_MS = 60e3;                // how often the events are read on
const FREE_BEHIND = 3n;                   // blocks short of the head a pass stops at, so no block is read twice
const FREE_WAIT_MS = 1_500;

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
export const RECLAIMED_TOPIC = '0x' + hex(keccak_256(enc.encode('Reclaimed(bytes32,address,uint256)')));
export const COMPLETED_TOPIC = '0x' + hex(keccak_256(enc.encode('BoxCompleted(address,bytes32,address,uint256)')));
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

/// Which boxes are owed a completion with no tip. A pass (`owed.pass()`, run every FREE_SCAN_MS) reads the two contracts' events on from where the last
/// one stopped, so asking is a look at what is already read and never waits on a log endpoint. Counted over the last `lookback` blocks: `paid`, this
/// relay's completions of the box that named a tip; `free`, those that named none; `back`, the deposits the chain sent back to the box. Owed while
/// back > free and free < paid: one free send for each paid one that came back, and never more a day than `perDay`. Until the first pass is through
/// nothing is owed. -> owed({ asset, owner | box }) -> bool, and owed.sent({ asset, owner }) once a free one has gone out.
export function makeOwed({ own, boxes, relay, now = () => Date.now(), perDay = FREE_PER_DAY, lookback = FREE_LOOKBACK, logs = null, log = () => {} }) {
  const logsOf = logs || ((filter) => own.rpc('eth_getLogs', [filter]));
  const events = [], last = new Map(), boxOf = new Map();
  let chain = null, day = '', given = 0, next = null, ready = false, busy = null;
  const hx = (n) => '0x' + n.toString(16);
  const lc = (x) => String(x || '').toLowerCase();
  const at = (l, to) => { try { return BigInt(l.blockNumber); } catch { return to; } };
  function pass() {
    busy ||= (async () => {
      try {
        chain ||= adr(await own.call(boxes, '0x' + sel('CHAIN()')));
        const tip = BigInt(await own.rpc('eth_blockNumber', [])), head = tip > FREE_BEHIND ? tip - FREE_BEHIND : 0n;
        if (next == null) next = head > lookback ? head - lookback : 0n;
        for (let chunk = LOG_CHUNK; next <= head;) {
          const to = next + chunk - 1n < head ? next + chunk - 1n : head, range = { fromBlock: hx(next), toBlock: hx(to) };
          let done, back;
          try { [done, back] = await Promise.all([logsOf({ address: boxes, topics: [COMPLETED_TOPIC], ...range }), logsOf({ address: chain, topics: [RECLAIMED_TOPIC], ...range })]); }
          catch (e) {
            if (chunk > LOG_LEAST) { chunk = chunk / 10n > LOG_LEAST ? chunk / 10n : LOG_LEAST; continue; }
            log(`free sends: blocks from ${next} are not read yet: ${String(e?.message || e).slice(0, 120)}`);
            return;
          }
          for (const l of done || []) {
            const d = lc(l?.data).replace(/^0x/, ''), t = l?.topics || [];
            if (lc(t[0]) !== COMPLETED_TOPIC || lc(t[1]).length !== 66 || d.length < 128 || '0x' + d.slice(24, 64) !== lc(relay)) continue;
            events.push({ at: at(l, to), box: '0x' + lc(t[1]).slice(26), kind: BigInt('0x' + d.slice(64, 128)) > 0n ? 'paid' : 'free' });
          }
          for (const l of back || []) {
            const t = l?.topics || [];
            if (lc(t[0]) !== RECLAIMED_TOPIC || lc(t[1]).length !== 66 || lc(t[2]).length !== 66) continue;
            events.push({ at: at(l, to), box: '0x' + lc(t[2]).slice(26), kind: 'back', asset: BigInt(t[1]) });
          }
          next = to + 1n;
        }
        const floor = head > lookback ? head - lookback : 0n;
        for (let i = events.length - 1; i >= 0; i--) if (events[i].at < floor) events.splice(i, 1);
        ready = true;
      } catch (e) { log(`free sends: ${String(e?.message || e).slice(0, 160)}`); } finally { busy = null; }
    })();
    return busy;
  }
  async function boxFor({ asset, owner, box }) {
    if (/^0x[0-9a-f]{40}$/.test(lc(box))) return lc(box);
    const k = `${asset}:${lc(owner)}`;
    if (!boxOf.has(k)) { if (boxOf.size > 5_000) boxOf.clear(); boxOf.set(k, adr(await own.call(boxes, '0x' + sel('boxOf(bytes32,address)') + word(asset) + addrWord(owner)))); }
    return boxOf.get(k);
  }
  async function owed(q) {
    const today = new Date(now()).toISOString().slice(0, 10);
    if (today !== day) { day = today; given = 0; }
    if (!(perDay > 0) || given >= perDay) return false;
    const asset = BigInt(q.asset), box = await boxFor(q);
    if (now() - (last.get(box) ?? -Infinity) < FREE_GAP_MS) return false;
    // a relay just started may still be on its first pass: it is given a moment, no more
    if (!ready) await Promise.race([pass(), new Promise((ok) => { const t = setTimeout(ok, FREE_WAIT_MS); t.unref?.(); })]);
    if (!ready) return false;
    let paid = 0, free = 0, back = 0;
    for (const e of events) {
      if (e.box !== box) continue;
      if (e.kind === 'paid') paid++; else if (e.kind === 'free') free++; else if (e.asset === asset) back++;
    }
    return back > free && free < paid;
  }
  owed.pass = pass;
  owed.sent = (q) => {
    given += 1;
    const box = /^0x[0-9a-f]{40}$/.test(lc(q.box)) ? lc(q.box) : boxOf.get(`${BigInt(q.asset)}:${lc(q.owner)}`);
    if (box) { if (last.size > 5_000) last.clear(); last.set(box, now()); }
  };
  return owed;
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

/// An EIP-2612 permit of exactly `value` of `token` from `owner` to `spender`, signed by `sign(digest)`.
async function permit({ call, sign, token, owner, spender, value, deadline }) {
  const domain = String(await call(token, '0x' + sel('DOMAIN_SEPARATOR()'))).replace(/^0x/, '').slice(0, 64);
  const nonce = num(await call(token, '0x' + sel('nonces(address)') + addrWord(owner)));
  const structHash = hex(keccak_256(bytesOfHex(PERMIT_TYPEHASH + addrWord(owner) + addrWord(spender) + word(value) + word(nonce) + word(deadline))));
  const digest = hex(keccak_256(bytesOfHex('1901' + domain + structHash)));
  return { ...sign(digest), digest };
}

/// `zapOutWithPermit` calldata for a plan, with an EIP-2612 permit of exactly `amount` from the relay to the zap, signed by `sign(digest)`.
export async function sweepCall({ call, plan, sign, deadline, slipBps = SWEEP_SLIP_BPS }) {
  const { relay, zap, wrapper, amount, quote, floor = 0n } = plan;
  const { v, r, s, digest } = await permit({ call, sign, token: wrapper, owner: relay, spender: zap, value: amount, deadline });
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

const SPX_TOKEN = '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c';
export const BOLD = '0x6440f144b7e50d6a8439336510312d2f54beb01d';
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
export const V2_ROUTER = '0x7a250d5630b4cf539739df2c5dacb4c659f2488d';   // Uniswap V2 Router02
export const V3_ROUTER = '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45';   // Uniswap SwapRouter02
const ADDRESS_THIS = '0x0000000000000000000000000000000000000002';        // SwapRouter02's name for itself
const BOLD_DEV_BPS = 200n;   // two 0.05% pools, and BOLD trades within about a percent of a dollar

/// z's fee policy, slot by slot. `keep` slots are taken out of their pool, the token side staying here: the slot's tip token (`wrapper`) unwraps in whole
/// multiples of `whole` to the pool's LP (`lp`), and `units` turns LP base units back into the slot's base units, which is what a price is per.
/// The others are sold for ETH: through the slot's LpZap, or for BOLD through Uniswap (BOLD to USDC to WETH).
export const FEE_SLOTS = [
  { asset: 1n, sym: 'SPX', keep: true, wrapper: '0x0000004e95b6bd00d318551d91a879d0c0cd06e5', lp: SPX_PAIR, whole: 10_000n, units: (lp) => lp * 10_000n },
  { asset: 4n, sym: 'TAC', keep: true, wrapper: '0x0000000ca78696ca0b994db9def34da83b3a5df0', lp: TAC_POOL, whole: 1n, units: (lp) => lp / TAC_DIV },
  { asset: 2n, sym: 'PEPE', zap: '0x00000021bd2c6a18c53d3eeeaded21cecf08cbc1' },
  { asset: 3n, sym: 'BOLD', token: BOLD },
];

/// What the policy would do with each slot's tips now: [{ asset, sym, step, amount, worth, go, why }]. `fair(asset)` is the fair wei of 1e18 base units
/// of that slot's token, or null. Reads only.
export async function planFees({ call, relay, gas, fair, minWei = SWEEP_MIN_WEI, maxDevBps = SWEEP_MAX_DEV_BPS }) {
  const bal = async (token) => num(await call(token, '0x' + sel('balanceOf(address)') + addrWord(relay)));
  const plans = [];
  for (const s of FEE_SLOTS) {
    const plan = { asset: s.asset, sym: s.sym, step: '', amount: 0n, worth: 0n, go: false, why: 'no tips' };
    plans.push(plan);
    try {
      if (s.zap) {
        const p = await planSweep({ call, relay, zap: s.zap, fair: () => fair(s.asset), gas, minWei, maxDevBps });
        Object.assign(plan, { step: 'sell', amount: p.amount, worth: p.worth, go: p.go, why: p.why, sweep: p });
        continue;
      }
      const lp = s.keep ? await bal(s.lp) : 0n;
      const held = await bal(s.keep ? s.wrapper : s.token);
      const amount = s.keep ? held - held % s.whole : held;
      if (!lp && !amount) continue;
      const w = await fair(s.asset);
      if (!w) { plan.why = 'not enough reads of the pool yet to say what the tips are worth'; continue; }
      const g = await gas();
      const gasWei = SWEEP_GAS * (g.base * 3n / 2n + g.prio);
      // a pull that is half done is finished first: the LP is already out of its wrapper
      if (lp && gasWei * 20n <= s.units(lp) * w / 10n ** 18n) { Object.assign(plan, { step: 'withdraw', amount: lp, worth: s.units(lp) * w / 10n ** 18n, go: true, why: 'the LP is unwrapped: take both sides out' }); continue; }
      Object.assign(plan, { step: s.keep ? 'unwrap' : 'sell', amount, worth: amount * w / 10n ** 18n });
      if (plan.worth < minWei) plan.why = `the tips are worth ${plan.worth} wei, under ${minWei}`;
      else if (gasWei * 20n > plan.worth) plan.why = 'the gas would be more than a twentieth of what the tips are worth';
      else Object.assign(plan, { go: true, why: s.keep ? 'worth taking out of the pool' : 'worth turning into ETH' });
    } catch (e) { plan.why = String(e?.message || e).slice(0, 160); }
  }
  return plans;
}

// abi encoding of a `bytes` value: its length, then its bytes padded to a word
const bytesArg = (h) => word(h.length / 2) + h.padEnd(Math.ceil(h.length / 64) * 64, '0');

/// The send a plan asks for: { to, data }. `deadline` is in seconds.
export async function feeCall({ call, relay, plan, sign, deadline, slipBps = SWEEP_SLIP_BPS }) {
  const s = FEE_SLOTS.find((x) => x.asset === plan.asset);
  if (s.zap) return { to: s.zap, data: (await sweepCall({ call, plan: plan.sweep, sign, deadline, slipBps })).data };
  if (plan.step === 'unwrap') return { to: s.wrapper, data: '0x' + sel('unwrap(uint256,address)') + word(plan.amount) + addrWord(relay) };
  if (plan.step === 'withdraw' && s.lp === TAC_POOL) {
    return { to: TAC_POOL, data: '0x' + sel('removeLiquidity(uint256,uint256,uint256,address)') + word(plan.amount) + word(0) + word(0) + addrWord(relay) };
  }
  if (plan.step === 'withdraw') {
    const { v, r, s: sig } = await permit({ call, sign, token: s.lp, owner: relay, spender: V2_ROUTER, value: plan.amount, deadline });
    const data = '0x' + sel('removeLiquidityETHWithPermit(address,uint256,uint256,uint256,address,uint256,bool,uint8,bytes32,bytes32)')
      + addrWord(SPX_TOKEN) + word(plan.amount) + word(0) + word(0) + addrWord(relay) + word(deadline) + word(0) + word(v) + word(r) + word(sig);
    return { to: V2_ROUTER, data };
  }
  // BOLD: one call of the router that takes its own permit, swaps to WETH and pays this account in ETH
  const { v, r, s: sig } = await permit({ call, sign, token: s.token, owner: relay, spender: V3_ROUTER, value: plan.amount, deadline });
  const minOut = plan.worth * (10_000n - BOLD_DEV_BPS) / 10_000n;
  const path = s.token.slice(2) + '0001f4' + USDC.slice(2) + '0001f4' + WETH.slice(2);
  const calls = [
    sel('selfPermit(address,uint256,uint256,uint8,bytes32,bytes32)') + addrWord(s.token) + word(plan.amount) + word(deadline) + word(v) + word(r) + word(sig),
    sel('exactInput((bytes,address,uint256,uint256))') + word(32) + word(128) + addrWord(ADDRESS_THIS) + word(plan.amount) + word(minOut) + bytesArg(path),
    sel('unwrapWETH9(uint256,address)') + word(minOut) + addrWord(relay),
  ];
  let offsets = '', body = '';
  for (const c of calls) { offsets += word(calls.length * 32 + body.length / 2); body += bytesArg(c); }
  return { to: V3_ROUTER, data: '0x' + sel('multicall(uint256,bytes[])') + word(deadline) + word(64) + word(calls.length) + offsets + body };
}

export function makeTideMove({ env = {}, rpc = null, now = () => Date.now(), pollMs = 4000, log = (m) => console.log(`[tide-move] ${m}`), send = null, lpPrice = null, logs = null, exitStore, exitPassMs } = {}) {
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
  // which boxes are owed a completion with no tip: asked of the chain through the relay's own reads, which exist only once the relay does
  let owed = null;
  const free = { owed: async (q) => (owed ? owed(q) : false), sent: (q) => owed?.sent(q) };
  const handler = makeBoxRelay({
    env, rpc, now, pollMs, log, send, free, envPrefix: 'TIDE_MOVE', prefix: '/tide-move', boxes, assets: [1n, 2n, 3n, 4n], weiPerOf,
    quoteGas: QUOTE_GAS, maxGas: MAX_GAS, routes: TIDE_CARRIED, quotePaths: { quote: 1n, 'quote-2': 2n, 'quote-3': 3n, 'quote-4': 4n }, assetWords: 'SPX/ETH LP, PEPE/ETH LP, BOLD and TAC/ETH LP',
    publicFallback: false,   // a stalled completion is re-sent privately or expires: it is never offered to the public mempool
  });
  if (!handler) return null;
  const logUrls = String(env.TIDE_MOVE_LOG_URLS || LOG_URLS).split(',').map((u) => u.trim()).filter(Boolean);
  const freePerDay = env.TIDE_MOVE_FREE_PER_DAY === undefined || env.TIDE_MOVE_FREE_PER_DAY === '' ? FREE_PER_DAY : Number(env.TIDE_MOVE_FREE_PER_DAY);
  if (freePerDay > 0) {
    owed = makeOwed({ own: handler.own, boxes, relay: handler.relay, now, perDay: freePerDay, log, logs: logs || (rpc ? null : logReader(logUrls)) });
    owed.pass();
    const t = setInterval(() => { owed.pass(); }, FREE_SCAN_MS); t.unref?.(); handler.stopOwed = () => clearInterval(t);
  }
  const again = env.TIDE_MOVE_RECLAIM_MS === undefined || env.TIDE_MOVE_RECLAIM_MS === '' ? RECLAIM_MS : Number(env.TIDE_MOVE_RECLAIM_MS);
  if (again > 0) {
    const giveBack = (of, say) => makeReclaimer({ own: handler.own, boxes: of, now, log: say, logs: logs || (rpc ? null : logReader(logUrls)), perDay: Number(env.TIDE_MOVE_RECLAIMS_PER_DAY || RECLAIMS_PER_DAY) });
    handler.reclaim = giveBack(boxes, log);
    const starfish = String(env.TIDE_MOVE_STARFISH_BOXES ?? '').trim().toLowerCase() || STARFISH_BOXES;
    if (/^0x[0-9a-f]{40}$/.test(starfish)) {
      handler.reclaimStarfish = giveBack(starfish, (m) => log(`starfish: ${m}`));
      log('the Starfish chain\u2019s stranded deposits are sent back too');
    }
    // one chain after the other, so the second sees the first's send in flight and waits for the next turn
    const t = setInterval(async () => { await handler.reclaim(); await handler.reclaimStarfish?.(); }, again); t.unref?.(); handler.stopReclaim = () => clearInterval(t);
  }
  const zap = String(env.TIDE_MOVE_ZAP || '').trim().toLowerCase();
  if (zap && !/^0x[0-9a-f]{40}$/.test(zap)) log('TIDE_MOVE_ZAP is not an address: the fee policy stays off');
  if (/^0x[0-9a-f]{40}$/.test(zap)) {
    const { own } = handler;
    const big = (k, d) => (env[k] ? BigInt(env[k]) : d);
    const opts = { minWei: big('TIDE_MOVE_SWEEP_MIN_WEI', SWEEP_MIN_WEI), maxDevBps: big('TIDE_MOVE_SWEEP_MAX_DEV_BPS', SWEEP_MAX_DEV_BPS) };
    const slipBps = big('TIDE_MOVE_SWEEP_SLIP_BPS', SWEEP_SLIP_BPS);
    let busy = false;
    const reads = { 1: [], 2: [], 3: [], 4: [] };
    // fair wei per 1e18 of a slot's token: the median of the policy's own reads of its pool over the last six hours, none before there are three
    const fair = async (asset) => {
      const v = await readWei[asset](own.call).catch(() => null);
      const seen = reads[asset];
      if (v) { seen.push({ at: now(), v }); while (seen.length > 24) seen.shift(); }
      const recent = seen.filter((x) => now() - x.at < FAIR_KEEP_MS).map((x) => x.v).sort((a, b) => (a < b ? -1 : 1));
      return recent.length >= FAIR_LEAST ? recent[recent.length >> 1] : null;
    };
    // one pass: plan every slot, then send at most one step, and only when nothing else of the relay's is in flight
    handler.sweep = async () => {
      if (busy) return { go: false, why: 'a sweep is already running' };
      busy = true;
      try {
        const plans = await planFees({ call: own.call, relay: handler.relay, gas: own.gas, fair, ...opts });
        const plan = plans.find((p) => p.go && p.step === 'withdraw') || plans.find((p) => p.go);
        if (!plan) return { go: false, why: plans.map((p) => `${p.sym}: ${p.why}`).join('; '), plans };
        if (own.open()) return { ...plan, go: false, why: 'completions are in flight' };
        const deadline = BigInt(Math.floor(now() / 1000) + PERMIT_SECS);
        const { to, data } = await feeCall({ call: own.call, relay: handler.relay, plan, sign: own.sign, deadline, slipBps });
        const job = await own.send({ to, data, until: deadline, label: 'tips' });
        log(`fees: ${plan.sym} ${plan.step} of ${plan.amount}: ${job.txHash}`);
        return { ...plan, job };
      } catch (e) {
        const why = e instanceof Refusal ? e.message : String(e?.message || e).slice(0, 160);
        log(`sweep: ${why}`);
        return { go: false, why };
      } finally { busy = false; }
    };
    const every = Number(env.TIDE_MOVE_SWEEP_MS || SWEEP_MS);
    if (every > 0) { const t = setInterval(() => { handler.sweep(); }, every); t.unref?.(); handler.stopSweep = () => clearInterval(t); }
  }
  // exits are settled for their owner by the same account, under the same day's cap (server/tide-exit.mjs)
  if (String(env.TIDE_MOVE_EXITS ?? '').trim() === '0') return handler;
  const exits = makeTideExits({ own: handler.own, relay: handler.relay, weiPerOf: (asset) => weiPerOf(asset, { call: handler.own.call }), env, now,
    log: (m) => log(`exit: ${m}`), ...(exitStore ? { store: exitStore } : {}), ...(exitPassMs != null ? { passMs: exitPassMs } : {}) });
  return Object.assign(async (req, res) => (exits.owns(req) ? exits.handle(req, res) : handler(req, res)), handler, { exits });
}
