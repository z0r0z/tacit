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
//   POST /tide-move/complete     { data } -> { id, state }
//   GET  /tide-move/status/<id>  -> { id, state, txHash?, error? }
//
// The tips are the slot's token: the relay's account collects them, and turning them into ETH (ScaledToken.unwrap, then LpZap.zapOut) is an
// operator's step, not this service's.
import { makeBoxRelay, Refusal } from './starfish-move.mjs';

export const TIDE_CARRIED = [
  ['GET', /^\/tide-move\/(quote|status\/[0-9a-f]{64})$/],
  ['POST', /^\/tide-move\/complete$/],
];
export const SPX_PAIR = '0x52c77b0cb827afbad022e6d6caf2c44452edbc39';
export const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
export const SCALE = 10_000n;
// a first completion: the box is made, its ETH and SPX mint LP through LpZap (a swap and an add), the LP is wrapped, the deposit made, the rest swept back
const QUOTE_GAS = 1_000_000n;
const MAX_GAS = 1_600_000n;
const PRICE_KEEP_MS = 30 * 60e3;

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
const PAIR_OTHER = { [SPX_PAIR]: '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c' };
const otherOf = (pair) => PAIR_OTHER[pair.toLowerCase()] || (() => { throw new Error('unknown pair'); })();

export function makeTideMove({ env = {}, rpc = null, now = () => Date.now(), pollMs = 4000, log = (m) => console.log(`[tide-move] ${m}`), send = null, lpPrice = null } = {}) {
  const boxes = String(env.TIDE_MOVE_BOXES || '').trim().toLowerCase();
  if (!env.TIDE_MOVE_RELAY_KEY) return null;
  if (!/^0x[0-9a-f]{40}$/.test(boxes)) { log('TIDE_MOVE_BOXES is not an address: the relay stays off'); return null; }
  const ceiling = env.TIDE_MOVE_MAX_WEI_PER_LP ? BigInt(env.TIDE_MOVE_MAX_WEI_PER_LP) : null;
  const prices = [];
  // the median of the last reads of the pair, never above the ceiling: one read of a pair someone has pushed for a block does not set the tip
  const weiPerOf = async (asset, { call }) => {
    if (asset !== 1n) throw new Refusal(400, 'this relay completes SPX/ETH LP boxes only');
    const v = lpPrice ? await lpPrice() : await readLpWei(call).catch(() => null);
    if (v) { prices.push({ at: now(), v }); while (prices.length > 5) prices.shift(); }
    const recent = prices.filter((x) => now() - x.at < PRICE_KEEP_MS).map((x) => x.v).sort((a, b) => (a < b ? -1 : 1));
    if (!recent.length) throw new Refusal(503, 'the relay cannot price the LP just now');
    let w = recent[(recent.length - 1) >> 1];
    if (ceiling != null && w > ceiling) w = ceiling;
    if (w <= 0n) throw new Refusal(503, 'the relay cannot price the LP just now');
    return w;
  };
  return makeBoxRelay({
    env, rpc, now, pollMs, log, send, envPrefix: 'TIDE_MOVE', prefix: '/tide-move', boxes, assets: [1n], weiPerOf,
    quoteGas: QUOTE_GAS, maxGas: MAX_GAS, routes: TIDE_CARRIED, quotePaths: { quote: 1n }, assetWords: 'SPX/ETH LP',
  });
}
