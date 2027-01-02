// The Starfish beta's private swaps, run for their owner (dapp/starfish/wallet/swap.js). A private swap exits one of the pool's coins to the escrow of a
// TacitV2Calls intent whose one call is a Uniswap route into another coin, paid to a deposit box of the wallet's own keys. The page hands this relay the intent
// before the exit is sent; the relay runs it (`execute`) once the exit has landed in its escrow, and that call pays it the intent's bounty in the coin that left.
// So no Ethereum account of the owner's sends anything about the swap. The relay can do nothing else with an intent: an escrow's address is the hash of its
// intent, so a changed intent names an escrow nothing was paid to.
//
//   GET  /starfish-move/swap-quote-<from>-<to>  -> { relay, bounty, ready, arrive? }   bounty: the least of coin <from> (base units) a swap should name now, with room
//   GET  /starfish-move/swap-quote-any-<from>   -> { relay, bounty, ready, helper }    the same for a swap out to another token
//   GET  /starfish-move/swap-quote-buy-<from>   -> { relay, bounty, ready }            the same for a buy from an NFT vault (ETH or TAC only)
//   POST /starfish-move/swap  { intent, seal }  -> { escrow, state, why?, txHash? }   state: waiting, sending, ran, returning, returned
//   GET  /starfish-move/swap/<escrow>           -> the same
//   POST /starfish-move/swap-arrive { escrow, data, payload } -> the same   one deposit prepared ahead for what the swap pays (see "bringing the coin in")
// (an answer never names the deposit's spend: with it anyone who knows an escrow could read from the node which notes the swap's coin became)
//
// Out to another token. An exit of ETH, DAI or wstETH may also pay any other token to an address the owner names, along a route chosen when it runs: its one call
// is `swap` on the helper TacitV2LiveRoute (STARFISH_LIVE_ROUTE; without it none is taken), naming this relay as the only one who may choose the route, its one
// output that token at least its floor, paid to the address that also takes the coin back if the swap is never run. When the exit has landed this relay asks the
// aggregators for calldata made out to the helper (server/starfish-route.mjs), and sends the best one that simulates, through `execute` on the helper, the same
// private way as any run. The router enforces the floor whatever the route does.
//
// Buying from an NFT vault. An exit of ETH or TAC may also buy vault shares, and NFTs out of the vault, through the vault helper `NFTVaultSeeder.buy` (switch off
// with STARFISH_MOVE_BUYS=0). Its one call spends no more than the exit less the bounty, names one of the vaults below, and pays the address the coin also goes
// back to if the buy never runs, so the relay holds nothing of the buyer's to find again: it runs or it is returned, to that one address. It is handed over with no
// sealed copy, so it is published only once its deadline has passed.
//
// Each swap it takes is also published on Ethereum (the router's `announce`, which moves nothing): an escrow cannot be opened without its intent, and the page that
// made it may lose its copy, so the wallet's keys and Ethereum alone must be enough to find it again (`recoverIntents` in the wallet reads these events). What is
// published is the owner's sealed copy (`seal`, made by the wallet: `swapSeal`), never the intent: an intent in the open lets anyone run the swap inside trades
// of their own and fill its owner at the floor. For the same reason a swap that can still run is shown to no ordinary node either: its escrow address is computed
// here, and its run is simulated and sent only through endpoints that show a pending transaction's contents to no searcher.
//
// What the key does here: `execute` on the one router, for an exit of ETH, DAI or wstETH whose one call goes to Uniswap's SwapRouter02, only when the call runs
// now and its bounty is worth the gas; and `refund` on the same router, which pays the intent's own refund address, for an exit it was handed that can no longer
// run (its deadline has passed, or the exit paid short and the intent names this relay its canceller), at most MAX_FREE of them a day, since nothing pays for
// those. A run goes out privately only, never to the public mempool: its price floor was fixed when the exit was made. All go through the relay's own send
// (server/starfish-move.mjs `own.send`): under a day's gas cap of their own, in the one nonce order. What it holds is kept in `store`, so a restart forgets none,
// and a swap whose escrow holds its coin is kept until that escrow is empty.
//
// Bringing the coin in. What a swap buys is paid to a deposit box of its owner's keys, and only that key's signature moves it: into the pool as its owner's
// note, or out. The page that made the swap may be closed by the time it runs, so right after the hand-over it may hand in deposits of that box prepared
// ahead (`swap-arrive`): each the box's `complete` call for one amount, signed by the box's key, with the proven spend the pool takes that deposit in by. What
// a swap pays is not known until it runs, so a page hands in several, for amounts around its quote, and one more for the coin that left, should the swap come
// back. Once its run (or its return) is mined the relay reads what the box holds, takes the largest prepared deposit that fits, hands its spend to the
// Starfish node and sends the call, as it would for a page that asked (`own.complete`: the same simulation, the same tip rule). The relay can do nothing else
// with one: the call names the box's own note and pays the box's own refund address, and the signature dies with the first completion of that box. A hand-in is
// taken only with that signature good now (the contract's own digest is asked for and the signer recovered). Once sent, the relay keeps the spend and hands
// it to the node again while the pool still holds the deposit, so a node that dropped it gets it back. What the box holds above the deposit stays there for its
// owner's page. A page that is open brings the coin in itself when the relay does not.
import { keccak_256, bytesToHex, secp } from '../dapp/vendor/tacit-deps.min.js';
import { Refusal, decodeComplete } from './starfish-move.mjs';
import { createHash } from 'node:crypto';
import { makeV2NodePoster } from './v2-node.mjs';
import { makeLiveRoutes, quoterCall } from './starfish-route.mjs';
import { clientIpFrom } from './harness.mjs';

export const CALLS = '0x000000000001d6c63b3b5a3013ab50215c407afb';    // TacitV2Calls, the beta's exit-and-call router
export const CORE = '0x000000000000001a8f86d612db457d7c0252a282';     // TacitBlocksV2, the beta's core
export const SWAP_ROUTER02 = '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45';
const ZERO = '0x' + '00'.repeat(20);
// the coins a private swap moves, by the core's asset number, and the token each is on Ethereum (ETH: none)
export const SWAP_TOKENS = Object.freeze({ 1: ZERO, 3: '0x6b175474e89094c44da98b954eedeac495271d0f', 4: '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0' });
// The coins that may leave for another token along a live route: TAC too, which is not swapped against the others here (it has no route of the relay's own).
export const LIVE_TOKENS = Object.freeze({ ...SWAP_TOKENS, 2: '0xa1313eb9f3a445606d9583bcac3ebeb56a858279' });
// Gas a run takes, by pair, measured on a fork with the wallet's own calldata (tests/starfish-swap-back-fork.mjs) and a fifth on top: the quote is sized by it.
export const SWAP_GAS = Object.freeze({ '3>1': 480_000n, '4>1': 380_000n, '1>3': 440_000n, '1>4': 340_000n, '3>4': 520_000n, '4>3': 520_000n });
export const SWAP_CARRIED = [
  ['GET', /^\/starfish-move\/(swap-quote-[134]-[134]|swap-quote-any-[1-4]|swap-quote-buy-[12]|swap\/0x[0-9a-f]{40})$/],
  ['POST', /^\/starfish-move\/swap(-arrive)?$/],
];
const UNIT = 10n ** 10n;
export const SEEDER = '0x0000000000017e47b85f2c557ef47f28053087a2';   // NFTVaultSeeder
export const TAC_ETH = '0x0155358241411db868ba714ae7c83a27087e3d6e';  // the pool a buy paid in ETH goes through
// the collections whose vaults a buy may name (dapp/shop/vault-core.js `VAULTS`; the relay's test holds the two together)
export const BUY_NFTS = Object.freeze(new Set(['0xcbd7eee922ae52f536ac0589e0f8d768975e5649', '0x000000000000765241e6295cd414deabd647a1a1', '0x5af0d9827e0c53e4799bb226655a1de152a425a5', '0xc374a204334d4edd4c6a62f0867c752d65e9579c', '0x00000000008835cef3e0d2333695f288ee6b63a6']));
export const BUY_MOST = 3;                  // NFTs in one buy
export const BUY_GAS = 1_000_000n;          // what the run fee is sized for
const MAX_BUY_GAS = 1_300_000n;
// a run along a route chosen then: the escrow, the helper and an aggregator's swap (0.4 to 1.2 million gas measured on a fork for the route alone)
// the helper that runs a route chosen at run time (contracts/starfish/src/TacitV2LiveRoute.sol); STARFISH_LIVE_ROUTE overrides it
export const LIVE_ROUTE = '0xfd102df505c2fb0c2a4f3232dd434d5976ec0c58';
export const LIVE_GAS = 900_000n;    // what the run fee is sized for (runs measured 260,000 to 1,400,000 gas; quoted at twice the base fee, so a heavy route is still covered)
const MAX_LIVE_GAS = 2_500_000n;
const LIVE_SLIP_BPS = 50;            // what a route's own minimum allows under its quote (the intent's floor holds besides)
const LIVE_TRIES = 4;                // routes looked at in one look: the best quotes
const LIVE_WAIT = Object.freeze({ trial: 5_000, rest: 6_000 });   // ms: how long any trial run is waited for, and the other routes once one is seen to pay (half a block: one can pay 0.4% more)
const LIVE_UNSEEN = 9975n;           // of 10,000: what a quote is taken to pay when its run could not be seen (a route often pays a little less than it names)
const LIVE_NEAR = 995n;              // of 1,000: a route whose gas the fee covers goes in place of one it does not when it pays this much of it
const LIVE_AGAIN_MS = 60_000;        // how long before the aggregators are asked again for one that had no route
const MAX_GAS = 900_000n;
const MAX_RETURN_GAS = 300_000n;
const AHEAD_SECS = 12n * 3600n;      // the furthest deadline taken (the page plans two hours ahead)
const KEEP_AFTER_SECS = 2n * 86400n; // one that is over, or whose exit never landed, is held this long past the deadline, then let go
const KEEP_FUNDED_SECS = 90n * 86400n; // how long the store keeps one whose escrow holds its coin (it is looked at until that escrow is empty)
const LATE_SECS = 30n * 60n;         // a swap first handed over with less than this to its deadline was not made by the page a moment ago: see `giveBack`
const EMPTY_MS = 90_000;             // an escrow that held the exit and reads empty is taken as returned only when it still reads so this much later
const RUN_SECS = 180n;               // how long a run may wait to be included before its nonce is taken back (completions queue behind it)
export const ANNOUNCE_GAS = 60_000n;        // what publishing a swap's sealed copy takes (about 50,000 measured for the wallet's copy, one size for every pair): the quote is sized with it
export const SEAL_MAX = 640;                // bytes of a sealed copy this relay publishes (the wallet's is one size, under 500; at this size publishing still fits ANNOUNCE_GAS)
const LATE_MARGIN_SECS = 120n;       // a swap is taken as past running only this long after its deadline: a block stamped at or before the deadline can still run it
const MAX_ANNOUNCES = 120;           // intents published in a UTC day before their escrow holds anything (one that is funded is always published)
const ANNOUNCE_PER_CLIENT = { max: 6, ms: 24 * 3600e3 };   // and of those, one caller's: its later ones are published once their escrow holds the coin
const PATIENT_MS = 15 * 60e3;        // an exit that has waited this long for cheaper gas is run when its bounty covers half of it: a return would cost as much
const MAX_HELD = 500;
const MAX_SENDS = 5;                 // runs tried for one swap
const MAX_RETURNS = 2;               // returns tried for one swap in a UTC day
const MAX_FREE = 24;                 // returns sent in a UTC day
const MAX_REVERTS = 3;               // runs mined and reverted in a UTC day before the desk stops running (it still returns)
const PER_PASS = 40;
const PASS_MS = 20_000;
const QUOTE_MS = 12_000;
const BODY_MAX = 8192;
const DATA_MAX = 2048;               // bytes of the one call's data
const NEW_PER_CLIENT = { max: 30, ms: 10 * 60e3 };
const NEW_ALL = { max: 1500, ms: 10 * 60e3 };   // from everyone: fifty callers at their own bound, so a few cannot shut the others out (what is held is bounded by MAX_HELD)
const FINAL = new Set(['ran', 'returned']);
// prepared deposits (see "bringing the coin in")
const ARRIVE_BODY_MAX = 320 * 1024;  // one prepared deposit: a proven spend (the pool's most is 126,976 bytes) as hex, and its call
const PAYLOAD_MAX = 126_976;
const MAX_RUNGS = { to: 12, back: 2 };   // prepared deposits held for one swap: for what it buys, and for the coin that left
const RUNG_BYTES_MAX = 96 * 1024 * 1024; // spends held in all; past it those of the oldest swap whose exit has not landed make room
const ARRIVE_PAST_SECS = 600n;       // a prepared deposit must be good this long past the swap's deadline (a run at the deadline is still brought in)
const ARRIVE_AHEAD_SECS = 4n * 3600n; // and no longer than this from now (the relay's own bound on a completion it holds: server/starfish-move.mjs)
const ARRIVE_PER_CLIENT = { max: 600, ms: 10 * 60e3 };
const ARRIVE_ALL = { max: 4000, ms: 10 * 60e3 };
const IN_TRIES = 5;                  // completions sent for one swap before it is left to its owner's page
const RUNG_FAILS = 4;                // times one prepared deposit is found not to go through before it is passed over
const CLIENT_BYTES_MAX = 16 * 1024 * 1024; // spends held for one caller (a swap's are about a megabyte)
const PAGE_FIRST_MS = 3 * 60e3;      // a page that is open brings its coin in itself (all of it, as it is): the relay steps in only if none has by then
const SETTLE_MS = 2 * 60e3, GONE_MS = 60_000; // a made deposit is taken for gone only on two reads a minute apart, not in its first two minutes
const NODE_DOWN_MS = 2 * 60e3;       // a node that did not answer is left alone this long, so it holds up no other send
const RECLAIM_TRY_MS = 10 * 60e3;    // how often the pool is asked whether a deposit no block has taken can go back to its one-time address
const REPOST_MS = 3 * 60e3;          // how often the spend of a deposit the pool still holds is handed to the node again
const LAND_CHECK_MS = 60_000;
const LAND_KEEP_SECS = 30n * 86400n; // how long a spend is kept for a deposit that has not landed (it may be reclaimed after 7 days)
// what a node says when it cannot take a spend just now: nothing is held against the prepared deposit
const NODE_BUSY = /less than the|busy|too many|as many|mempool is full|already being spent|already waiting|starting|try again|unavailable/i;
const IN_WAIT_MS = 120_000;          // how long before one that could not go now (gas above its tip, the leader's fee above its own) is tried again
const IN_SOON_MS = 30_000;
// the key the pool holds a pending deposit by (TacitBlocksV2 `depositKey`)
export const pendingKey = (c) => `0x${bytesToHex(keccak_256(Uint8Array.from((word(c.asset) + word(c.shares) + String(c.body).replace(/^0x/, '') + word(c.amount) + addrWord(c.refund)).match(/../g), (x) => parseInt(x, 16))))}`;
/// Who signed `digest`: the address of `sig` (65 bytes, r s v), or null.
export function signerOf(digest, sig) {
  try {
    const b = Uint8Array.from(String(sig).match(/../g), (x) => parseInt(x, 16)), v = b[64];
    const d = Uint8Array.from(String(digest).replace(/^0x/, '').match(/../g), (x) => parseInt(x, 16));
    const pub = secp.Signature.fromCompact(b.slice(0, 64)).addRecoveryBit(v >= 27 ? v - 27 : v).recoverPublicKey(d).toRawBytes(false);
    return `0x${bytesToHex(keccak_256(pub.slice(1))).slice(24)}`;
  } catch { return null; }
}
// What a box's owner signs to complete it (TacitV2Boxes `completeDigest`, EIP-712), worked out here from the call and the box's epoch: asking the contract
// for it would show an ordinary node a swap's amounts before it has run.
const textHash = (t) => bytesToHex(keccak_256(new TextEncoder().encode(t)));
const hexHash = (h) => bytesToHex(keccak_256(Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16))));
const COMPLETE_TYPEHASH = textHash('Complete(bytes32 asset,uint256 shares,uint256 amount,bytes32 body,address refund,uint256 tip,address tipTo,uint64 validUntil,uint256 epoch)');
export function completeDigestOf(c, epoch, boxes) {
  const w = (x) => BigInt(x).toString(16).padStart(64, '0'), a = (x) => String(x).slice(2).toLowerCase().padStart(64, '0');
  const domain = hexHash(textHash('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)') + textHash('TacitV2Boxes') + textHash('1') + w(1) + a(boxes));
  const struct = hexHash(COMPLETE_TYPEHASH + w(c.asset) + w(c.shares) + w(c.amount) + String(c.body).slice(2) + a(c.refund) + w(c.tip) + a(c.tipTo) + w(c.validUntil) + w(epoch));
  return `0x${hexHash(`1901${domain}${struct}`)}`;
}
// the key a spend that takes in a deposit uses up, from the deposit's body (contracts/starfish/block `deposit_nullifier`): the node's answer to a posted spend
// lists it, so a prepared spend is held to the deposit its call makes before the call is sent
export const depositNullifier = (body) => createHash('sha256').update('tacit-v2-deposit-nf').update(Buffer.from(String(body).replace(/^0x/, ''), 'hex')).digest('hex');

const enc = new TextEncoder();
const sel = (sig) => bytesToHex(keccak_256(enc.encode(sig))).slice(0, 8);
const INTENT = '(bytes32,uint256,uint256,(address,uint256,address,uint256,bool,bytes)[],address[],uint256[],address,address,uint64,uint256,address)';
export const SEL = Object.freeze({
  buy: sel('buy(address,address,address,uint256,uint256,uint256,uint256[],uint256,address,uint256)'),
  liveExecute: sel(`execute(${INTENT},address,address,bytes)`), liveSwap: sel('swap(address)'), decimals: sel('decimals()'),
  executorImpl: sel('EXECUTOR_IMPL()'), executorOf: sel('executorOf(address)'),
  execute: sel(`execute(${INTENT})`), refund: sel(`refund(${INTENT},address)`), announce: sel(`announce(${INTENT})`), escrowOf: sel(`escrowOf(${INTENT})`), ran: sel('ran(address)'),
  owed: sel('owed(bytes32,address)'), balanceOf: sel('balanceOf(address)'), boxImpl: sel('BOX_IMPL()'), exactInput: 'b858183f', multicall: 'ac9650d8',
  boxOf: sel('boxOf(bytes32,address)'), reclaim: sel('reclaim(bytes32,uint256,uint256,bytes32,address)'), epoch: sel('epoch(address,bytes32)'), pending: sel('pending(bytes32)'),
});
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const addrWord = (a) => String(a).slice(2).toLowerCase().padStart(64, '0');
const asWord = (x) => { const s = String(x || '').replace(/^0x/, ''); if (s.length < 64) throw new Error('unreadable'); return BigInt('0x' + s.slice(0, 64)); };
const ceilDiv = (a, b) => (a + b - 1n) / b;

/// An intent as a page keeps it (numbers as decimal text), held to the one shape this relay runs: an exit of ETH, DAI or wstETH, one call to SwapRouter02 that
/// spends no more than the exit less the bounty, nothing swept by the router (the route pays its recipient itself).
export function parseIntent(x, live = {}) {
  const bad = (why = 'not a swap this relay runs') => new Refusal(400, why);
  const addr = (v) => { const s = String(v || '').toLowerCase(); if (!/^0x[0-9a-f]{40}$/.test(s)) throw bad(); return s; };
  const num = (v, bits = 256) => { const s = String(v ?? ''); if (!/^\d{1,78}$/.test(s) || BigInt(s) >> BigInt(bits)) throw bad(); return BigInt(s); };
  if (!x || typeof x !== 'object') throw bad();
  const assetHex = String(x.asset || '').toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(assetHex)) throw bad();
  const asset = Number(BigInt(assetHex));
  const buyCall = !!live.buys && String(x.calls?.[0]?.target || '').toLowerCase() === SEEDER;
  const liveCall = !!live.helper && String(x.calls?.[0]?.target || '').toLowerCase() === live.helper;
  if (buyCall ? asset !== 1 && asset !== 2 : !Object.hasOwn(liveCall ? LIVE_TOKENS : SWAP_TOKENS, asset)) throw bad('this relay runs swaps of ETH, DAI and wstETH only');
  const i = { asset: assetHex, amount: num(x.amount), bounty: num(x.bounty), to: addr(x.to), refund: addr(x.refund), deadline: num(x.deadline, 64), nonce: num(x.nonce), canceller: addr(x.canceller ?? ZERO) };
  if (i.amount === 0n || i.bounty === 0n || i.bounty >= i.amount) throw bad();
  if (i.refund === ZERO || i.to === ZERO) throw bad();
  if (!Array.isArray(x.calls) || x.calls.length !== 1 || !Array.isArray(x.outTokens) || !Array.isArray(x.minOuts)) throw bad();
  const c = x.calls[0] || {}, data = String(c.data || '').toLowerCase();
  if (live.helper && String(c.target || '').toLowerCase() === live.helper) return parseLive(x, i, asset, c, data, { addr, num, bad, live });
  if (buyCall) return parseBuy(x, i, asset, c, data, { addr, num, bad });
  if (x.outTokens.length || x.minOuts.length) throw bad();
  if (!/^0x([0-9a-f]{2})+$/.test(data) || data.length > 2 + 2 * DATA_MAX || ![SEL.exactInput, SEL.multicall].includes(data.slice(2, 10))) throw bad();
  const call = { target: addr(c.target), value: num(c.value), token: addr(c.token), amount: num(c.amount), push: c.push === true, data };
  if (call.target !== SWAP_ROUTER02 || call.push) throw bad();
  const spend = i.amount - i.bounty;
  if (asset === 1 ? !(call.token === ZERO && call.amount === 0n && call.value > 0n && call.value <= spend) : !(call.token === SWAP_TOKENS[asset] && call.value === 0n && call.amount > 0n && call.amount <= spend)) throw bad();
  i.calls = [call]; i.outTokens = []; i.minOuts = [];
  return i;
}
/// The other shape: one call, `swap(this relay)` on the helper, carrying the exit less the bounty; one output (at least its floor), paid to the address the coin
/// goes back to if it never runs.
function parseLive(x, i, asset, c, data, { addr, num, bad, live }) {
  if (x.outTokens.length !== 1 || x.minOuts.length !== 1 || i.to !== i.refund || i.to === live.helper) throw bad();
  const out = addr(x.outTokens[0]), floor = num(x.minOuts[0]), token = LIVE_TOKENS[asset], amountIn = i.amount - i.bounty;
  if (floor === 0n || out === token) throw bad();
  // the helper's one call: `swap(runner)`, carrying all of the exit but the bounty (a token is approved to it, never pushed)
  if (data !== `0x${SEL.liveSwap}${addrWord(live.relay)}`) throw bad('the swap’s call is not one this relay chooses the route of');
  const call = { target: live.helper, value: num(c.value), token: addr(c.token), amount: num(c.amount), push: c.push === true, data };
  if (asset === 1 ? !(call.token === ZERO && call.amount === 0n && call.value === amountIn && !call.push) : !(call.token === token && call.amount === amountIn && call.value === 0n && !call.push)) throw bad();
  i.calls = [call]; i.outTokens = [out]; i.minOuts = [floor];
  i.live = { tokenIn: token, tokenOut: out, amountIn, floor };
  return i;
}
/// The data of `NFTVaultSeeder.buy(nft, pool, via, minQuote, shares, amount, ids, minShares, to, deadline)`.
export function buyData({ nft, pool, via = ZERO, minQuote = 0n, shares = 0n, amount = 0n, ids = [], minShares, to, deadline }) {
  return `0x${SEL.buy}${addrWord(nft)}${addrWord(pool)}${addrWord(via)}${word(minQuote)}${word(shares)}${word(amount)}${word(320)}${word(minShares)}${addrWord(to)}${word(deadline)}${word(ids.length)}${ids.map(word).join('')}`;
}
/// The third shape: one call, `buy` on the vault helper. No shares of the runner's are spent, the payment is the call's own (ETH through TAC/ETH, or exactly the TAC
/// approved to it), and what it buys goes to the intent's refund address. The data must read back byte for byte, so it names nothing but what is read here.
function parseBuy(x, i, asset, c, data, { addr, num, bad }) {
  if (x.outTokens.length || x.minOuts.length || i.to !== i.refund || i.to === SEEDER) throw bad();
  if (!/^0x[0-9a-f]+$/.test(data) || data.length < 10 + 11 * 64 || data.length > 10 + (11 + BUY_MOST) * 64 || (data.length - 10) % 64) throw bad();
  const at = (n) => data.slice(10 + 64 * n, 10 + 64 * (n + 1)), uint = (n) => BigInt(`0x${at(n)}`), adr = (n) => `0x${at(n).slice(24)}`;
  const count = (data.length - 10) / 64 - 11, ids = Array.from({ length: count }, (_, n) => uint(11 + n));
  const b = { nft: adr(0), pool: adr(1), via: adr(2), minQuote: uint(3), shares: uint(4), amount: uint(5), ids, minShares: uint(7), to: adr(8), deadline: uint(9) };
  if (buyData(b) !== data || !BUY_NFTS.has(b.nft) || b.shares !== 0n || b.minShares === 0n || b.to !== i.to || b.deadline < i.deadline) throw bad('not a buy this relay runs');
  const call = { target: addr(c.target), value: num(c.value), token: addr(c.token), amount: num(c.amount), push: c.push === true, data };
  const spend = i.amount - i.bounty;
  if (call.push || (asset === 1
    ? !(b.via === TAC_ETH && b.amount === 0n && b.minQuote > 0n && call.token === ZERO && call.amount === 0n && call.value > 0n && call.value <= spend)
    : !(b.via === ZERO && b.minQuote === 0n && call.token === LIVE_TOKENS[2] && call.value === 0n && call.amount > 0n && call.amount === b.amount && call.amount <= spend))) throw bad();
  i.calls = [call]; i.outTokens = []; i.minOuts = []; i.buy = true;
  return i;
}
/// `execute(intent, target, spender, data)` on the helper.
export function liveExecuteData(i, route) {
  const intent = encodeIntent(i), d = String(route.data).replace(/^0x/, '');
  return `0x${SEL.liveExecute}${word(128)}${addrWord(route.target)}${addrWord(route.spender)}${word(128 + intent.length / 2)}${intent}${word(d.length / 2)}${d.padEnd(Math.ceil(d.length / 64) * 64, '0')}`;
}
/// What a run would bring its receiver, read before one is sent. An aggregator's quote is what it expects, and its route can pay less. A run is shown only to the endpoints it is sent through, and
/// those answer no `eth_call`, but an estimate that reverts hands back what it reverted with. So for that one question the relay's own address is given this code: it reads what the receiver
/// holds, makes the run, and reverts with what the receiver gained (all ones when the run fails). Nothing is deployed and nothing is sent.
/// Its data: the token (zero: ETH), the receiver, the helper, then the helper's call. `name:` is a place to jump to and `@name` pushes it.
const assemble = (text) => {
  const ops = text.replace(/;.*$/gm, '').trim().split(/\s+/), at = {};
  let n = 0;
  for (const x of ops) { if (x.endsWith(':')) at[x.slice(0, -1)] = n; n += x.endsWith(':') ? 1 : x.startsWith('@') ? 2 : x.length / 2; }
  return `0x${ops.map((x) => (x.endsWith(':') ? '5b' : x.startsWith('@') ? `60${at[x.slice(1)].toString(16).padStart(2, '0')}` : x)).join('')}`;
};
export const TRIAL_CODE = assemble(`
  36 @run 57 00                     ; ETH sent here with no data (the run's fee, when the coin is ETH) is taken
  run: @before @held 56             ; what the receiver holds
  before: 6060 36 03 80 6060 5f 37  ; the helper's call, into memory
  5f 5f 82 5f 5f 6040 35 5a f1      ; made
  15 @failed 57 50 @after @held 56  ; and what the receiver holds then
  after: 03 5f 52 6020 5f fd        ; reverts with the difference
  failed: 5f 19 5f 52 6020 5f fd    ; or with all ones
  held: 5f 35 80 15 @eth 57         ; the token's balanceOf(receiver)
  6370a08231 5f 52 6020 35 6020 52 6020 5f 6024 601c 84 5a fa 50 50 5f 51 90 56
  eth: 50 6020 35 31 90 56          ; or the receiver's ETH
`);
const TRIAL_FAILED = (1n << 256n) - 1n;
export const trialData = ({ token, to, helper, data }) => `0x${addrWord(token)}${addrWord(to)}${addrWord(helper)}${String(data).replace(/^0x/, '')}`;
/// What a trial's revert says: what the receiver gained, 0n when the run fails, null when it says neither.
export function trialSays(e) {
  const h = String(e?.data || '').replace(/^0x/, '');
  if (!e?.revert || !/^[0-9a-f]{64}$/i.test(h)) return null;
  const v = BigInt(`0x${h}`);
  return v === TRIAL_FAILED ? 0n : v >> 255n ? null : v;
}
/// The escrow of an intent, computed here as the router computes it (`escrowOf`: a PUSH0 clone of its box code at the salt keccak256(abi.encode(INTENT_TAG, chain id,
/// intent))), so no node is asked: whoever is shown an intent can run it. `encoded`: the intent's ABI bytes (`encodeIntent`), `impl`: the router's BOX_IMPL.
const INTENT_TAG = bytesToHex(keccak_256(enc.encode('TacitV2Calls.Intent.v1')));
const hexBytes = (h) => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));
export function escrowAddress(encoded, impl, router = CALLS, chainId = 1n) {
  return cloneAddress(impl, bytesToHex(keccak_256(hexBytes(INTENT_TAG + word(chainId) + word(96) + encoded))), router);
}
/// Where a PUSH0 clone of `impl` lands when `deployer` makes it with `salt` (32 bytes of hex, no 0x): an escrow from the router, and a run's executor from the
/// helper (`executorOf`, whose salt is the escrow).
export function cloneAddress(impl, salt, deployer) {
  const init = bytesToHex(keccak_256(hexBytes(`602d5f8160095f39f35f5f365f5f37365f73${String(impl).slice(2).toLowerCase()}5af43d5f5f3e6029573d5ffd5b3d5ff3`)));
  return `0x${bytesToHex(keccak_256(hexBytes(`ff${String(deployer).slice(2).toLowerCase()}${salt}${init}`))).slice(24)}`;
}
// an intent that is nobody's: the router is asked for its escrow once, to check the address computed here against the router's own
const PROBE = Object.freeze({ asset: `0x${'0'.repeat(63)}1`, amount: 1n, bounty: 0n, calls: [], outTokens: [], minOuts: [], to: `0x${'0'.repeat(39)}1`, refund: `0x${'0'.repeat(39)}1`, deadline: 1n, nonce: 1n, canceller: ZERO });
/// A swap's sealed copy, as its page hands it over (`seal`: { tag, data }): the swap's intent under a key only its owner's wallet makes, and the tag that wallet
/// finds it by. The relay cannot read it and does not try: it is bounded, and published as it is. -> { tag, data }, or null when none was handed over.
export function parseSeal(x) {
  if (x == null) return null;
  const tag = String(x?.tag || '').toLowerCase(), data = String(x?.data || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(tag) || tag === ZERO || !/^0x([0-9a-f]{2})+$/.test(data) || data.length > 2 + 2 * SEAL_MAX || data.length < 2 + 2 * 30) throw new Refusal(400, 'the swap’s sealed copy is not one this relay publishes');
  return { tag, data };
}
/// What goes on Ethereum for a sealed copy: a record in the router's `Announced` shape that names no swap (no asset, no amount, nothing to run), addressed to the
/// tag, whose one call's data is the sealed copy. Publishing the swap itself would let anyone run it at the moment and the price they arrange.
const carrierOf = (seal) => ({ asset: `0x${'0'.repeat(64)}`, amount: 0n, bounty: 0n, calls: [{ target: ZERO, value: 0n, token: ZERO, amount: 0n, push: false, data: seal.data }], outTokens: [], minOuts: [],
  to: seal.tag, refund: seal.tag, deadline: 0n, nonce: 0n, canceller: ZERO });
const intentOut = (i) => ({ asset: i.asset, amount: String(i.amount), bounty: String(i.bounty), calls: i.calls.map((c) => ({ target: c.target, value: String(c.value), token: c.token, amount: String(c.amount), push: c.push, data: c.data })),
  outTokens: [...i.outTokens], minOuts: i.minOuts.map(String), to: i.to, refund: i.refund, deadline: String(i.deadline), nonce: String(i.nonce), canceller: i.canceller });
/// The tuple `Intent` as the ABI encodes it (no selector, no outer offset), as the wallet does (dapp/starfish/wallet/starfish-v2-wallet.js `encodeIntent`).
export function encodeIntent(i) {
  const bytes = (h) => { const b = h.replace(/^0x/, ''); return word(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };
  const call = (c) => addrWord(c.target) + word(c.value) + addrWord(c.token) + word(c.amount) + word(c.push ? 1 : 0) + word(192) + bytes(c.data);
  const bodies = i.calls.map(call);
  let at = bodies.length * 32;
  const calls = word(bodies.length) + bodies.map((b) => { const o = word(at); at += b.length / 2; return o; }).join('') + bodies.join('');
  const outs = word(i.outTokens.length) + i.outTokens.map(addrWord).join(''), mins = word(i.minOuts.length) + i.minOuts.map(word).join('');
  const o1 = 11 * 32, o2 = o1 + calls.length / 2, o3 = o2 + outs.length / 2;
  return i.asset.slice(2) + word(i.amount) + word(i.bounty) + word(o1) + word(o2) + word(o3) + addrWord(i.to) + addrWord(i.refund) + word(i.deadline) + word(i.nonce) + addrWord(i.canceller) + calls + outs + mins;
}

/// Where the relay keeps the swaps it holds: the server's key-value driver, or memory (tests).
export function kvSwapStore(driver, ns = 'starfish-swap') {
  return {
    async put(job) { await driver.put(ns, job.escrow, Buffer.from(JSON.stringify(job), 'utf8'), { expiresAt: Number(BigInt(job.deadline) + ((job.funded && !FINAL.has(job.state)) || (job.in && !job.in.over) ? KEEP_FUNDED_SECS : KEEP_AFTER_SECS)) * 1000 }); },
    async delete(escrow) { await driver.delete(ns, escrow); },
    // a prepared deposit's proven spend, kept apart from its swap's row (it is some 124,000 bytes): `key` names the swap, the box and the amount
    async putRung(key, payload, until) { await driver.put(`${ns}-rung`, key, Buffer.from(String(payload).replace(/^0x/, ''), 'hex'), { expiresAt: (Number(until) + 86_400) * 1000 }); },
    async getRung(key) { const row = await driver.get(`${ns}-rung`, key); return row?.value ? `0x${Buffer.from(row.value).toString('hex')}` : null; },
    async deleteRung(key) { await driver.delete(`${ns}-rung`, key); },
    async all() {
      const out = [];
      for (let after = null; ;) {
        const r = await driver.list(ns, { limit: 500, after });
        for (const e of r.entries) {
          const row = await driver.get(ns, e.name);
          try { const j = JSON.parse(Buffer.from(row.value).toString('utf8')); if (j?.escrow === e.name) out.push(j); } catch { /* a row that does not read is left alone */ }
        }
        if (r.complete || !r.entries.length) return out;
        after = r.entries[r.entries.length - 1].name;
      }
    },
  };
}
export function memSwapStore(rows = new Map(), rungs = new Map()) {
  return { async put(job) { rows.set(job.escrow, JSON.stringify(job)); }, async delete(escrow) { rows.delete(escrow); }, async all() { return [...rows.values()].map((s) => JSON.parse(s)); },
    async putRung(key, payload) { rungs.set(key, String(payload)); }, async getRung(key) { return rungs.get(key) ?? null; }, async deleteRung(key) { rungs.delete(key); }, rungs };
}

function bucket({ max, ms }, now) {
  const seen = new Map();
  const live = (k, t) => (seen.get(k) || []).filter((x) => t - x < ms);
  return {
    full: (k) => live(k, now()).length >= max,
    add: (k) => {
      const t = now();
      if (seen.size > 20_000) for (const key of [...seen.keys()]) if (!live(key, t).length) seen.delete(key);
      seen.set(k, [...live(k, t), t]);
    },
  };
}

/// The relay's swap desk. `own` is the relay's (server/starfish-move.mjs `handler.own`, with `weiPer`), `relay` its address. `passMs` 0: no timer (tests call `pass`).
/// `node(payload, client)` hands a proven spend to the Starfish node (server/v2-node.mjs `makeV2NodePoster`); without it no coin is brought in and no prepared
/// deposit is taken.
export function makeStarfishSwaps({ own, relay, store = memSwapStore(), env = {}, now = () => Date.now(), passMs = PASS_MS, node = null, rungBytesMax = RUNG_BYTES_MAX, pageFirstMs = PAGE_FIRST_MS, routes = null, liveWait = LIVE_WAIT, log = (m) => console.log(`[starfish-swap] ${m}`) }) {
  relay = String(relay).toLowerCase();
  // the helper that takes a route chosen at run time; without it (or without a way to ask for routes) no such swap is taken
  // (STARFISH_LIVE_SWAPS=0 takes no new one; those already here are still run, or returned)
  const helperEnv = String(env.STARFISH_LIVE_ROUTE || LIVE_ROUTE).trim().toLowerCase(), liveOff = String(env.STARFISH_LIVE_SWAPS ?? '').trim() === '0';
  const helper = routes && /^0x[0-9a-f]{40}$/.test(helperEnv) && helperEnv !== ZERO ? helperEnv : '';
  const buys = String(env.STARFISH_MOVE_BUYS ?? '').trim() !== '0';
  const parse = (x) => parseIntent(x, { ...(helper ? { helper, relay } : {}), buys });
  const secs = () => BigInt(Math.floor(now() / 1000));
  const clients = bucket(NEW_PER_CLIENT, now), all = bucket(NEW_ALL, now), unpaid = bucket(ANNOUNCE_PER_CLIENT, now);
  const arrives = bucket(ARRIVE_PER_CLIENT, now), arrivesAll = bucket(ARRIVE_ALL, now);
  const brings = !!node && typeof own.complete === 'function' && typeof store.putRung === 'function';
  const jobs = new Map();
  let loading = null;
  const load = () => (loading ||= store.all().then((rows) => { for (const j of rows) if (!jobs.has(j.escrow)) jobs.set(j.escrow, j); }).catch((e) => { loading = null; throw e; }));
  const save = (job) => store.put(job);
  // returns sent, runs reverted and intents published, by UTC day
  let day = '', freeSent = 0, reverts = 0, announces = 0;
  const today = () => { const d = new Date(now()).toISOString().slice(0, 10); if (d !== day) { day = d; freeSent = 0; reverts = 0; announces = 0; } return day; };
  const running = () => { today(); return reverts < MAX_REVERTS; };

  // A swap's escrow is computed here (`escrowAddress`), never asked of a node: the question would carry the intent, and whoever holds a live intent can run it.
  // The router's box code is read once, and the address computed for an intent that is nobody's is held against the router's own answer before any is trusted.
  let boxImpl = null;
  const escrowOf = async (i) => {
    if (!boxImpl) {
      const impl = '0x' + word(asWord(await own.call(CALLS, `0x${SEL.boxImpl}`))).slice(24), probe = encodeIntent(PROBE);
      const says = '0x' + word(asWord(await own.call(CALLS, `0x${SEL.escrowOf}${word(32)}${probe}`))).slice(24);
      if (impl === ZERO || escrowAddress(probe, impl) !== says) { log('the escrow address computed here is not the router’s: no swap is taken'); throw new Refusal(502, 'the relay cannot place this swap’s escrow just now'); }
      boxImpl = impl;
    }
    const a = escrowAddress(encodeIntent(i), boxImpl);
    if (a === ZERO || a === CALLS || a === CORE) throw new Refusal(502, 'the router named no escrow for this swap');
    return a;
  };
  // A call that carries a live intent (a run, a return made while the swap could still run) is simulated only where it is then sent: the endpoints that show a
  // pending transaction's contents to no searcher (`own.rpcSealed`). Asked of an ordinary node, the simulation itself would show the swap to that node.
  const simulate = (data, live, to = CALLS) => (live && typeof own.rpcSealed === 'function' ? own.rpcSealed : own.rpc)('eth_estimateGas', [{ from: relay, to, data }]);
  // what the escrow holds of the exit's coin and what the core has credited it: a run and a return both collect the credit first
  const funds = async (asset, escrow) => {
    const [held, owed] = await Promise.all([
      asset === 1 ? own.rpc('eth_getBalance', [escrow, 'latest']).then((x) => BigInt(x)) : own.call(LIVE_TOKENS[asset], `0x${SEL.balanceOf}${addrWord(escrow)}`).then(asWord),
      own.call(CORE, `0x${SEL.owed}${word(asset)}${addrWord(escrow)}`).then(asWord),
    ]);
    return held + owed;
  };
  const hasRun = async (escrow) => asWord(await own.call(CALLS, `0x${SEL.ran}${addrWord(escrow)}`)) !== 0n;

  const quotes = new Map();
  async function quote(from, to) {
    const any = to === 'any', buy = to === 'buy', key = `${from}>${to}`;
    if (buy ? !buys || (from !== 1 && from !== 2) : any ? !helper || !Object.hasOwn(LIVE_TOKENS, from) : !Object.hasOwn(SWAP_GAS, key)) throw new Refusal(400, 'this relay does not run that swap');
    let q = quotes.get(key);
    if (!q || now() - q.at > QUOTE_MS) {
      q = { at: now(), p: (async () => {
        const [g, v, bal] = await Promise.all([own.gas(), own.weiPer(BigInt(from)), own.rpc('eth_getBalance', [relay, 'latest'])]);
        // sized for gas at twice today's base fee: the run is sent when the exit's block has landed, some minutes on (and the intent is published before that)
        const wei = ((buy ? BUY_GAS : any ? LIVE_GAS : SWAP_GAS[key]) + ANNOUNCE_GAS) * (2n * g.base + g.prio);
        return { bounty: ceilDiv(ceilDiv(wei * 10n ** 18n, v), UNIT) * UNIT, funded: BigInt(bal) >= 2n * wei };
      })() };
      quotes.set(key, q);
      q.p.catch(() => quotes.delete(key));
    }
    const { bounty, funded } = await q.p;
    // (`arrive`: this relay takes deposits prepared ahead and brings a swap's coin in itself: `swap-arrive`)
    return { relay, bounty: String(bounty), ready: funded && !(any && liveOff) && own.ready({ aside: true }) && running(), ...(any ? { helper } : !buy && brings ? { arrive: true } : {}) };
  }
  // the least a swap out of `asset` is quoted now, whichever coin it buys
  const leastQuote = async (asset) => {
    let least = null;
    for (const key of Object.keys(SWAP_GAS)) if (key.startsWith(`${asset}>`)) { const b = BigInt((await quote(asset, Number(key.slice(2)))).bounty); if (least == null || b < least) least = b; }
    return least;
  };

  // (`holds`: the prepared deposits held for what the swap buys and for the coin that left. `in`: how bringing the coin in stands: 'sending' with its
  // transaction, 'in' once that is mined (`spend`: the id the node knows the deposit's spend by, `amount`: its value units), 'wait' while it cannot go just now,
  // 'none' when it is left to the owner's page)
  const usable = (set) => (set ? set.rungs.filter((r) => !r.bad).length : 0);
  const shown = (j) => ({ escrow: j.escrow, state: j.state, ...(j.why ? { why: j.why } : {}), ...(j.txHash ? { txHash: j.txHash } : {}),
    ...(j.arrive ? { holds: { to: usable(j.arrive.to), back: usable(j.arrive.back) } } : {}),
    ...(j.in?.state ? { in: { state: j.in.state, ...(j.in.side ? { side: j.in.side } : {}), ...(j.in.amount ? { amount: j.in.amount } : {}), ...(j.in.txHash ? { txHash: j.in.txHash } : {}), ...(j.in.state === 'in' && j.in.dep ? { shares: j.in.dep.shares, body: j.in.dep.body, at: j.in.at } : {}), ...(j.in.why ? { why: j.in.why } : {}) } } : {}) });

  async function submit(body, client) {
    const i = parse(body?.intent), asset = Number(BigInt(i.asset)), seal = parseSeal(body?.seal);
    if (i.deadline + KEEP_AFTER_SECS < secs() || i.deadline > secs() + AHEAD_SECS) throw new Refusal(400, 'the swap’s deadline is not one this relay takes');
    await load();
    const escrow = await escrowOf(i);
    const had = jobs.get(escrow);
    if (had) {
      // handed over again: one that was over is looked at again when its escrow holds the exit's coin (a payment that came after)
      if (FINAL.has(had.state) && (await funds(asset, escrow)) > 0n) { Object.assign(had, { state: 'waiting', why: '', funded: true }); delete had.txHash; await save(had); }
      // (a sealed copy that came with a later hand-over is kept when none was held: what is published is that)
      if (seal && !had.seal) { had.seal = seal; await save(had); }
      return had;
    }
    if (clients.full(client) || all.full('all')) throw new Refusal(429, 'too many requests: try again in a few minutes');
    if (i.live && liveOff) throw new Refusal(503, 'this relay is not taking new swaps to other tokens just now');
    // a bounty under a quarter of what is asked now would only sit here: it could not pay for its run
    if (i.bounty * 4n < (i.live || i.buy ? BigInt((await quote(asset, i.buy ? 'buy' : 'any')).bounty) : await leastQuote(asset))) throw new Refusal(402, 'the bounty does not cover the gas');
    if (jobs.size >= MAX_HELD) {
      // room is made by letting go the oldest swap that is over, or that never landed: its page hands it over again
      const [old] = [...jobs.values()].filter((j) => !bringing(j) && (FINAL.has(j.state) || (j.state === 'waiting' && !j.funded))).sort((a, b) => (rungBytesOf(a) ? 1 : 0) - (rungBytesOf(b) ? 1 : 0) || (FINAL.has(a.state) ? 0 : 1) - (FINAL.has(b.state) ? 0 : 1) || a.at - b.at);
      if (!old) throw new Refusal(429, 'the relay is busy: try again in a few minutes');
      await dropRungs(old).catch(() => {});
      jobs.delete(old.escrow); await store.delete(old.escrow);
    }
    clients.add(client); all.add('all');
    const job = { escrow, intent: intentOut(i), deadline: String(i.deadline), at: now(), state: 'waiting', why: 'waiting for its block', sends: 0, returns: 0, funded: false,
      ...(seal ? { seal } : {}), ...(i.deadline < secs() + LATE_SECS ? { late: true } : {}), ...(unpaid.full(client) ? { whenFunded: true } : {}) };
    if (!job.whenFunded) unpaid.add(client);
    jobs.set(escrow, job);
    try { await save(job); } catch (e) { jobs.delete(escrow); throw e; }
    publish(job).catch((e) => log(`${escrow}: ${String(e?.message || e).slice(0, 160)}`));   // (not waited for: the page sends its exit on this answer)
    return job;
  }

  // The swap's sealed copy goes on Ethereum, so its owner's keys find it again with nothing kept: at once while the day's count lasts, and whatever the count once
  // its escrow holds the exit. The swap itself is never published while it can still run: whoever holds a swap's intent can run it, at the moment and the price they
  // arrange, so in the open it would be filled at its floor. A swap handed over with no sealed copy (a page from before there was one) is published as it is only
  // once its deadline has passed, when all that is left of it is the refund to its owner's address. Sent like any call of the relay's own; one that did not land is
  // sent again at a later pass. -> true when the relay's one send was asked for
  async function publish(job) {
    if (job.announced || FINAL.has(job.state)) return false;
    if (!job.seal && secs() <= BigInt(job.deadline) + LATE_MARGIN_SECS) return false;
    if (job.announceId) {
      const s = own.job(job.announceId);
      if (s && (s.state === 'queued' || s.state === 'sent')) return true;
      delete job.announceId;
      if (s?.state === 'mined') { job.announced = true; await save(job); return false; }
    }
    today();
    if (!job.funded && (job.whenFunded || announces >= MAX_ANNOUNCES)) return false;
    const data = `0x${SEL.announce}${word(32)}${encodeIntent(job.seal ? carrierOf(job.seal) : parse(job.intent))}`;
    try {
      const sent = await own.send({ to: CALLS, data, until: secs() + 600n, label: 'swap-announce', aside: true, beside: true });
      announces++;
      job.announceId = sent.id;
      await save(job);
    } catch (e) { if (!(e instanceof Refusal)) throw e; }   // busy, or not sending: at a later pass
    return true;
  }

  const done = (job, state, txHash) => { job.state = state; job.why = ''; if (txHash) job.txHash = txHash; return save(job); };
  const stays = (job, why) => { const was = job.why; job.why = why; return was === why ? undefined : save(job); };
  const sendOr = async (job, call, then) => {
    try { then(await own.send(call)); return save(job); }
    catch (e) {
      if (!(e instanceof Refusal)) throw e;
      if (e.status === 409) return undefined;   // the relay has other sends in flight: asked again at the next pass
      log(`${job.escrow}: ${e.message}`);
      // the relay is not sending (its day's gas is spent, or it is out of ETH): the page is told, so it offers its owner the way to finish it. Anything else: the
      // call stopped going through between the estimate and the send
      return stays(job, e.status === 503 ? 'the relay is not sending just now: its owner can, from the page' : 'Ethereum would not run it just now');
    }
  };

  // what the escrow holds goes to the intent's own refund address: nothing pays the relay for it, so a day has its count
  // (`live`: the swap could still be run, so the return, which carries its intent, is sent as a run is: shown to no searcher, never to the public mempool)
  async function giveBack(job, i, asset, live = false) {
    // (tried again each day: an escrow that holds its coin is never left for good)
    if (job.returnDay !== today()) { job.returnDay = day; job.returns = 0; }
    if (job.returns >= MAX_RETURNS) return stays(job, 'the relay could not return this one today: its owner can, from the page');
    // one first handed over at or after its deadline (never by the page, which hands a swap over as it makes it) takes no more than half the day's returns
    if (freeSent >= (job.late ? MAX_FREE / 2 : MAX_FREE)) return stays(job, 'the relay has sent its returns for today: this one goes tomorrow, or from its owner’s page');
    const data = `0x${SEL.refund}${word(64)}${addrWord(LIVE_TOKENS[asset])}${encodeIntent(i)}`;
    let est;
    try { est = BigInt(await simulate(data, live)); }
    catch (e) { if (!e?.revert) throw e; return stays(job, 'Ethereum would not return it just now'); }
    if (est * 5n / 4n > MAX_RETURN_GAS) return stays(job, 'returning it takes more gas than this relay sends');
    return sendOr(job, { to: CALLS, data, until: secs() + 600n, label: 'swap-return', aside: true, beside: true, ...(live ? { quiet: true, sealed: true } : {}) }, (sent) => {
      freeSent++;
      Object.assign(job, { state: 'returning', sendId: sent.id, txHash: sent.txHash, returns: job.returns + 1, why: '' });
      log(`returning ${job.escrow}: ${sent.txHash}`);
    });
  }

  async function look(job) {
    const i = parse(job.intent), asset = Number(BigInt(i.asset));
    if (job.state === 'sending' || job.state === 'returning') {
      const s = own.job(job.sendId);
      if (s && (s.state === 'queued' || s.state === 'sent')) return undefined;
      if (s?.state === 'mined') return done(job, job.state === 'sending' ? 'ran' : 'returned', s.txHash);
      if (s?.state === 'reverted' && job.state === 'sending') { today(); reverts++; log(`${job.escrow}: its run was mined and reverted (${reverts} today)`); }
      // (one that ran out of time behind the completions it followed is not one of the tries counted: nothing was wrong with it)
      if (s?.state === 'dropped' && s.behind) { if (job.state === 'sending') job.sends = Math.max(0, job.sends - 1); else job.returns = Math.max(0, job.returns - 1); }
      // not landed, or sent before a restart: what the router and the escrow say tells which
      job.state = 'waiting'; delete job.txHash;
      await save(job);
    }
    const [ran, total] = await Promise.all([hasRun(job.escrow), funds(asset, job.escrow)]);
    const late = secs() > i.deadline;
    if (total === 0n) {
      if (ran) return done(job, 'ran');
      if (!job.funded) return stays(job, late ? 'its exit has not landed' : 'waiting for its block');
      // once funded and now empty, with no run: it went back to its refund address. One read is not taken for it (a node a few blocks behind reads an escrow that
      // holds its coin as empty): it must still read empty a while later
      if (!job.emptyAt) { job.emptyAt = now(); return save(job); }
      return now() - job.emptyAt >= EMPTY_MS ? done(job, 'returned') : undefined;
    }
    if (job.emptyAt) delete job.emptyAt;
    const whole = total * 2n >= i.amount;   // dust someone sent to the address is not the exit
    if (whole && !job.funded) { job.funded = true; job.fundedAt = now(); await save(job); }
    if (ran) return whole ? giveBack(job, i, asset) : done(job, 'ran');
    // (just past the deadline a block stamped before it can still run the swap: until the margin is over, the return goes as one that carries a live intent)
    if (late) return whole ? giveBack(job, i, asset, secs() <= i.deadline + LATE_MARGIN_SECS) : stays(job, 'its exit has not landed');
    if (total < i.amount) {
      if (!whole) return stays(job, 'waiting for its block');
      // the exit paid less than the swap needs, which no run can use: this relay may return it early only as the intent's canceller
      return i.canceller === relay ? giveBack(job, i, asset, true) : stays(job, 'the exit paid less than the swap needs: it is returned after its deadline');
    }
    if (!running()) return stays(job, 'the relay is not running swaps just now: its owner can, from the page');
    if (job.sends >= MAX_SENDS) return stays(job, 'the relay could not run this one: its owner can, from the page');
    if (i.live) return runLive(job, i, asset);
    const data = `0x${SEL.execute}${word(32)}${encodeIntent(i)}`;
    let est;
    try { est = BigInt(await simulate(data, true)); }
    catch (e) {
      if (!e?.revert) throw e;
      return stays(job, /too little received/i.test(String(e.message)) ? 'the price is past the swap’s limit: it runs if the price comes back, and is returned after its deadline' : 'Ethereum would not run it just now');
    }
    if (est * 5n / 4n > (i.buy ? MAX_BUY_GAS : MAX_GAS)) return stays(job, 'it takes more gas than this relay sends');
    const [g, v] = await Promise.all([own.gas(), own.weiPer(BigInt(asset))]);
    const worth = i.bounty * v / 10n ** 18n, cost = est * (g.base + g.prio);
    const patient = now() - (job.fundedAt || now()) > PATIENT_MS;
    if (worth < (patient ? cost / 2n : cost)) return stays(job, 'waiting for cheaper gas');
    // (a private send that is not included holds the relay's nonce, and every completion behind it, until `until`: it is kept short, and the run is sent again)
    const until = secs() + RUN_SECS < i.deadline ? secs() + RUN_SECS : i.deadline;
    // (`sealed`: sent only through endpoints that show a pending transaction's contents to no searcher: a run that is seen before it lands can be copied and run
    // by someone else, inside trades of their own)
    return sendOr(job, { to: CALLS, data, until, label: 'swap', quiet: true, aside: true, beside: true, sealed: true, ...(i.buy ? { gasCap: MAX_BUY_GAS } : {}) }, (sent) => {
      Object.assign(job, { state: 'sending', sendId: sent.id, txHash: sent.txHash, sends: job.sends + 1, why: '' });
      log(`running ${job.escrow}: ${sent.txHash}`);
    });
  }

  // ── a route chosen now (to another token) ──
  let executorImpl = null;
  const executorOf = async (escrow) => {
    if (!executorImpl) {
      const impl = '0x' + word(asWord(await own.call(helper, `0x${SEL.executorImpl}`))).slice(24), probe = `0x${'0'.repeat(39)}1`;
      const says = '0x' + word(asWord(await own.call(helper, `0x${SEL.executorOf}${addrWord(probe)}`))).slice(24);
      if (impl === ZERO || cloneAddress(impl, word(probe), helper) !== says) throw new Error('the executor address computed here is not the helper’s');
      executorImpl = impl;
    }
    return cloneAddress(executorImpl, word(escrow), helper);
  };
  const decimals = new Map();
  const decimalsOf = async (token) => {
    if (token === ZERO) return 18;
    if (!decimals.has(token)) decimals.set(token, Number(asWord(await own.call(token, `0x${SEL.decimals}`))));
    return decimals.get(token);
  };
  // The routes are asked for the helper's executor, so an aggregator learns a pair and an amount and nothing of the intent. Each is run where it would be sent (the
  // intent goes nowhere else) to see what it pays, and the one that pays most is simulated and goes; the router's floor is what a simulation that passes has shown to hold.
  const pays = async (i, data) => (typeof own.rpcSealed !== 'function' ? null
    : own.rpcSealed('eth_estimateGas', [{ from: relay, to: relay, data: trialData({ token: i.live.tokenOut, to: i.to, helper, data }) }, 'latest', { [relay]: { code: TRIAL_CODE } }]).then(() => null, trialSays));
  // -> the routes that gave a call to send, the one that pays most first, each at what its run was seen to pay (or taken to). One that hangs does not hold the others up: see LIVE_WAIT.
  const weigh = async (i, routes_) => {
    const line = [];
    await new Promise((go) => {
      let left = routes_.length, timer = null, seen = false;
      if (!left) go();
      const within = (ms) => { clearTimeout(timer); timer = setTimeout(go, ms); };
      for (const r of routes_) (async () => {
        const f = await r.firm();
        if (!f) return;
        const x = { lane: r.id, out: r.out, data: liveExecuteData(i, f), paid: r.out * LIVE_UNSEEN / 10_000n };
        if (line.push(x) === 1) within(liveWait.trial);
        const paid = await pays(i, x.data);
        if (paid != null) x.paid = paid;
        if (paid > 0n && !seen) { seen = true; within(liveWait.rest); }
      })().catch(() => {}).then(() => { if (!--left) { clearTimeout(timer); go(); } });
    });
    return [...line].sort((a, b) => (a.paid === b.paid ? (b.out > a.out ? 1 : b.out < a.out ? -1 : 0) : b.paid > a.paid ? 1 : -1));
  };
  async function runLive(job, i, asset) {
    if (!helper) return stays(job, 'the relay is not running these swaps just now: its owner can, from the page');
    if (job.nextAt && now() < job.nextAt) return undefined;
    const later = (why) => { job.nextAt = now() + LIVE_AGAIN_MS; return stays(job, why); };
    const { tokenIn, tokenOut, amountIn, floor } = i.live;
    const found = await routes({ tokenIn, tokenOut, amountIn, decIn: 18, decOut: await decimalsOf(tokenOut), slippageBps: LIVE_SLIP_BPS, taker: await executorOf(job.escrow) });
    if (!found.length) return later('no route was quoted just now');
    if (found[0].out < floor) return later('the price is past the swap’s limit: it runs if the price comes back, and is returned after its deadline');
    const [line, g, v] = await Promise.all([weigh(i, found.slice(0, LIVE_TRIES).filter((r) => r.out >= floor)), own.gas(), own.weiPer(BigInt(asset))]);
    const worth = i.bounty * v / 10n ** 18n, covers = (est) => { const cost = est * (g.base + g.prio); return worth >= (now() - (job.fundedAt || now()) > PATIENT_MS ? cost / 2n : cost); };
    let pick = null, heavy = false, dear = null;
    for (const x of line) {
      if (dear && x.paid * 1000n < dear.paid * LIVE_NEAR) break;   // (cheaper gas is worth waiting for)
      let est;
      try { est = BigInt(await simulate(x.data, true, helper)); }
      catch (e) { if (!e?.revert) throw e; continue; }
      if (est * 5n / 4n > MAX_LIVE_GAS) { heavy = true; continue; }   // (the next route may take less)
      if (!covers(est)) { dear ||= x; continue; }
      pick = x; break;
    }
    if (!pick) return later(dear ? 'waiting for cheaper gas' : heavy ? 'it takes more gas than this relay sends' : 'no route would run just now');
    const until = secs() + RUN_SECS < i.deadline ? secs() + RUN_SECS : i.deadline;
    return sendOr(job, { to: helper, data: pick.data, until, label: 'swap', quiet: true, aside: true, beside: true, sealed: true, gasCap: MAX_LIVE_GAS }, (sent) => {
      Object.assign(job, { state: 'sending', sendId: sent.id, txHash: sent.txHash, sends: job.sends + 1, why: '' });
      delete job.nextAt;
      log(`running ${job.escrow} (${pick.lane}): ${sent.txHash}`);
    });
  }

  // ── bringing the coin in ──
  const rungKey = (job, side, amount) => `${job.escrow}:${side}:${amount}`;
  const rungBytes = () => { let n = 0; for (const j of jobs.values()) for (const side of ['to', 'back']) for (const r of j.arrive?.[side]?.rungs || []) n += r.bytes || 0; return n; };
  // (a swap's prepared deposits go with it: those of both boxes once either is used, or the swap is let go)
  async function dropRungs(job, only = null) {
    if (!job.arrive) return;
    for (const side of only ? [only] : ['to', 'back']) {
      for (const r of job.arrive[side]?.rungs || []) await store.deleteRung?.(rungKey(job, side, r.amount));
      delete job.arrive[side];
    }
  }
  // the node counts callers by address, and the relay stands in for each swap's own page: each swap is its own caller (an address in the range kept for private use)
  const clientOf = (escrow) => `fd53:${String(escrow).slice(2, 30).match(/.{4}/g).join(':')}`;
  const boxHolds = (asset, box) => (asset === 1 ? own.rpc('eth_getBalance', [box, 'latest']).then((x) => BigInt(x)) : own.call(SWAP_TOKENS[asset], `0x${SEL.balanceOf}${addrWord(box)}`).then(asWord));

  /// One deposit prepared ahead, for a swap this relay holds: `data` the box's signed `complete` call, `payload` the proven spend that deposit is taken in by.
  /// It is held to the swap: the box is the one the swap pays (or the one its coin goes back to), that box is its own refund address, the tip is this relay's,
  /// and the signature is good past the swap's deadline. Nothing here is run: see `bringIn`.
  async function arrive(body, client) {
    if (!brings) throw new Refusal(503, 'this relay does not bring swaps in: the page does');
    const escrow = String(body?.escrow || '').toLowerCase(), data = String(body?.data || '').toLowerCase(), payload = String(body?.payload || '').toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(escrow)) throw new Refusal(400, 'not a swap');
    if (!/^0x([0-9a-f]{2})+$/.test(payload) || payload.length > 2 + 2 * PAYLOAD_MAX || payload.length < 2 + 2 * 96) throw new Refusal(400, 'not a prepared deposit');
    const c = decodeComplete(data);
    await load();
    const job = jobs.get(escrow);
    if (!job) throw new Refusal(404, 'no such swap');
    if (job.in?.over) return job;
    if (arrives.full(client) || arrivesAll.full('all')) throw new Refusal(429, 'too many requests: try again in a few minutes');
    arrives.add(client);
    const i = parse(job.intent), from = Number(BigInt(i.asset));
    if (i.live) throw new Refusal(409, 'the relay brings nothing in for this swap: it is paid out to where it names');
    const side = c.refund === i.to ? 'to' : c.refund === i.refund ? 'back' : null, asset = Number(c.asset);
    if (!side || i.to === i.refund || !Object.hasOwn(SWAP_TOKENS, asset) || (side === 'back') !== (asset === from)) throw new Refusal(400, 'the prepared deposit is not of this swap’s boxes');
    if ((side === 'to' && job.state === 'returned') || (side === 'back' && job.state === 'ran')) return job;   // (the other box is the one that was paid)
    if (c.tipTo !== relay || c.amount === 0n || c.shares === 0n) throw new Refusal(400, 'the prepared deposit does not pay this relay');
    const until = c.validUntil & ((1n << 40n) - 1n);
    if (until < i.deadline + ARRIVE_PAST_SECS || until > secs() + ARRIVE_AHEAD_SECS) throw new Refusal(400, 'the prepared deposit’s signature does not last as this relay needs');
    let set = job.arrive?.[side];
    if (!set) {
      // the box its key and coin name is the one the swap names: read once, from the boxes contract (the question names the box, never the swap)
      const box = '0x' + word(asWord(await own.call(own.boxes, `0x${SEL.boxOf}${word(c.asset)}${addrWord(c.owner)}`))).slice(24);
      if (box !== (side === 'to' ? i.to : i.refund)) throw new Refusal(400, 'the prepared deposit is not of this swap’s boxes');
      // (another hand-in may have made the set while that was read: it is kept)
      set = ((job.arrive ||= {})[side] ||= { asset, owner: c.owner, rungs: [] });
    }
    if (set.owner !== c.owner || set.asset !== asset) throw new Refusal(400, 'the prepared deposit is not of this swap’s boxes');
    // (while one is on its way or made, what was sent is what is followed: nothing handed in replaces it)
    if (job.in && (job.in.sendId || job.in.state === 'in')) return job;
    const amount = String(c.amount), bytes = (payload.length - 2) / 2;
    const full = () => !set.rungs.some((r) => r.amount === amount) && set.rungs.length >= MAX_RUNGS[side];
    const tooMany = () => new Refusal(429, 'this swap has as many prepared deposits as the relay holds for one');
    if (full()) throw tooMany();
    // room: one swap's prepared deposits are never dropped to take another's in, save that a swap whose exit has landed may take the room of ones whose has
    // not (the newest first). Swaps with nothing landed share two thirds of it, so a flood of them leaves room for those that have.
    const held = () => [...jobs.values()].filter((j) => !j.funded).reduce((n, j) => n + rungBytesOf(j), 0);
    if (!job.funded && held() + bytes > rungBytesMax * 2 / 3) throw new Refusal(429, 'the relay holds no more prepared deposits just now');
    for (let over = rungBytes() + bytes - rungBytesMax; over > 0; over = rungBytes() + bytes - rungBytesMax) {
      const [young] = job.funded ? [...jobs.values()].filter((j) => j !== job && !j.funded && rungBytesOf(j) > 0).sort((a, b) => b.at - a.at) : [];
      if (!young) throw new Refusal(429, 'the relay holds no more prepared deposits just now');
      await dropRungs(young); await save(young);
    }
    // the box's own signature, good now: the digest is worked out here from the box's epoch (the one read it takes, naming only the box's key)
    const epoch = asWord(await own.call(own.boxes, `0x${SEL.epoch}${addrWord(c.owner)}${word(c.asset)}`));
    const digest = completeDigestOf(c, epoch, own.boxes);
    if (signerOf(digest, data.slice(10 + 11 * 64, 10 + 11 * 64 + 130)) !== c.owner) throw new Refusal(400, 'the prepared deposit is not signed by its box’s key');
    arrivesAll.add('all');   // (the hand-ins of all callers are counted once their signature holds: unsigned ones cannot use them up)
    const by = bytesToHex(keccak_256(enc.encode(String(client)))).slice(0, 16);
    let mine = 0; for (const j of jobs.values()) for (const sd of ['to', 'back']) for (const r of j.arrive?.[sd]?.rungs || []) if (r.by === by) mine += r.bytes || 0;
    if (mine + bytes > CLIENT_BYTES_MAX) throw new Refusal(429, 'the relay holds as many prepared deposits for one caller as it may');
    await store.putRung(rungKey(job, side, amount), payload, until);
    // (the swap may have been brought in, or filled with others, while that was written)
    if (job.in?.over || job.arrive?.[side] !== set) { await store.deleteRung?.(rungKey(job, side, amount)); return job; }
    if (full()) { await store.deleteRung?.(rungKey(job, side, amount)); throw tooMany(); }
    const rung = { amount, tip: String(c.tip), until: String(until), data, bytes, by }, had = set.rungs.findIndex((r) => r.amount === amount);
    if (had < 0) set.rungs.push(rung); else set.rungs[had] = rung;
    // (one that had been given up on for want of a deposit that fits is looked at again)
    if (job.in && !job.in.over && job.in.state === 'none') { job.in.state = 'wait'; job.in.nextAt = 0; }
    await save(job);
    return job;
  }
  const rungBytesOf = (j) => ['to', 'back'].reduce((n, side) => n + (j.arrive?.[side]?.rungs || []).reduce((m, r) => m + (r.bytes || 0), 0), 0);

  /// A swap that is over, with prepared deposits held for the box it paid: the largest that fits what the box holds is sent. The deposit's spend goes to the
  /// node first, from inside the relay's own send (`before`): a completion goes out only when the node took its spend a moment before. Nothing a node says in
  /// passing is held against a prepared deposit: it waits, or the next one down is tried, and all are kept until their signatures end. Whatever stops it
  /// leaves the coin in the box, where its owner's page brings it in. Once the deposit is made the relay stays with it until the pool no longer holds it.
  async function bringIn(job) {
    const side = job.state === 'ran' ? 'to' : 'back', set = job.arrive?.[side];
    // (the other box's are of no use now)
    if (job.arrive?.[side === 'to' ? 'back' : 'to']) { await dropRungs(job, side === 'to' ? 'back' : 'to'); await save(job); }
    if (!brings || !set) return undefined;
    if (!set.rungs.length) return undefined;
    const st = (job.in ||= { tries: 0 });
    st.side = side;
    const over = async (state, why = '') => { Object.assign(st, { state, why, over: true }); delete st.sendId; await dropRungs(job); return save(job); };
    const later = (why, ms = IN_WAIT_MS) => { const was = st.why; Object.assign(st, { state: 'wait', why, nextAt: now() + ms }); return was === why ? undefined : save(job); };
    const i = parse(job.intent), box = side === 'to' ? i.to : i.refund;
    const stillHeld = async (rung) => asWord(await own.call(CORE, `0x${SEL.pending}${pendingKey(decodeComplete(rung.data)).slice(2)}`)) !== 0n;
    // made: its spend goes to the node again while the pool holds the deposit, until a block takes it (or it is reclaimed, back to the box)
    if (st.state === 'in') {
      if (now() < (st.checkAt || 0)) return undefined;
      st.checkAt = now() + LAND_CHECK_MS;
      const rung = set.rungs.find((r) => r.amount === st.amount);
      if (!rung) return over('in');
      // gone from the pool: a block took it, or it was reclaimed to the box, which then holds it again. A node behind the chain reads the same, so one read
      // is not taken for it
      if (!(await stillHeld(rung))) {
        if (now() - (st.at || 0) < SETTLE_MS) return undefined;
        if (!st.goneAt) { st.goneAt = now(); return save(job); }
        if (now() - st.goneAt < GONE_MS) return undefined;
        return over((await boxHolds(set.asset, box)) >= BigInt(rung.amount) * UNIT ? 'none' : 'in');
      }
      delete st.goneAt;
      // no block could take it (the pool's rate passed it), or none has in the seven days: anyone may send it back to the one-time address, and the relay does
      if (now() >= (st.reclaimAt || (st.at || 0) + RECLAIM_TRY_MS)) {
        st.reclaimAt = now() + RECLAIM_TRY_MS;
        const c = decodeComplete(rung.data);
        // (the send is refused unsent while the pool still takes the deposit)
        try {
          const sent = await own.send({ to: CORE, data: `0x${SEL.reclaim}${word(c.asset)}${word(c.shares)}${word(c.amount)}${c.body.slice(2)}${addrWord(c.refund)}`, until: secs() + 600n, label: 'swap-reclaim', aside: true, beside: true });
          log(`${job.escrow}: sending back a deposit no block takes: ${sent.txHash}`);
        } catch (e) { if (!(e instanceof Refusal)) log(`${job.escrow}: reclaim: ${String(e?.message || e).slice(0, 160)}`); }
        return save(job);
      }
      if (now() >= (st.repostAt || 0)) {
        st.repostAt = now() + REPOST_MS;
        const payload = await store.getRung(rungKey(job, side, rung.amount));
        if (payload) await node(payload, clientOf(job.escrow)).catch(() => {});
        return save(job);
      }
      return undefined;
    }
    // sent: the send's end says whether the deposit is made
    const made = async (rung, txHash) => {
      // (the deposit as the pool holds it, so its owner's page can ask the pool for it; all of it is in the completion's own transaction)
      const c = decodeComplete(rung.data);
      Object.assign(st, { state: 'in', why: '', amount: rung.amount, tip: rung.tip, dep: { shares: String(c.shares), body: c.body }, at: now(), checkAt: 0, repostAt: now() + REPOST_MS, ...(txHash ? { txHash } : {}) });
      delete st.sendId;
      const payload = await store.getRung(rungKey(job, side, rung.amount));
      if (payload) await store.putRung(rungKey(job, side, rung.amount), payload, secs() + LAND_KEEP_SECS);
      for (const r of set.rungs.filter((x) => x.amount !== rung.amount)) await store.deleteRung?.(rungKey(job, side, r.amount));
      set.rungs = set.rungs.filter((x) => x.amount === rung.amount);
      log(`${job.escrow}: brought in (${txHash || 'seen on the pool'})`);
      return save(job);
    };
    if (st.sendId) {
      const s = own.job(st.sendId), rung = set.rungs.find((r) => r.amount === st.amount);
      if (s && (s.state === 'queued' || s.state === 'sent')) return undefined;
      if (s?.state === 'mined' && rung) return made(rung, s.txHash);
      // one the relay no longer knows of (a restart): the pool says whether its deposit was made
      if (!s && rung && (await stillHeld(rung))) return made(rung, st.txHash);
      // (one taken back unmined, gas having passed it, did not go through: it is not one of the sends counted, and is tried again later)
      if (s?.state === 'dropped') { st.tries = Math.max(0, st.tries - 1); st.nextAt = now() + 5 * IN_WAIT_MS; }
      for (const k of ['amount', 'tip', 'txHash', 'sendId']) delete st[k];
      st.state = 'wait';
      await save(job);
    }
    if (now() < (st.nextAt || 0)) return undefined;
    if (!st.since) { st.since = now(); if (pageFirstMs) return save(job); }
    if (now() - st.since < pageFirstMs || now() < nodeDownUntil) return undefined;
    const held = await boxHolds(set.asset, box);
    if (held === 0n) {
      // nothing there: its owner's page brought it in. One read is not taken for it (a node a few blocks behind reads a box that was just paid as empty)
      if (!st.emptyAt) { st.emptyAt = now(); return save(job); }
      return now() - st.emptyAt >= EMPTY_MS ? over('none') : undefined;
    }
    if (st.emptyAt) delete st.emptyAt;
    if (st.tries >= IN_TRIES) return over('none', 'the relay could not bring this one in: its owner’s page does');
    const fits = set.rungs.filter((r) => BigInt(r.until) > secs() + 200n && BigInt(r.amount) * UNIT + BigInt(r.tip) <= held);
    // (not the end: more may still be handed in, and the pool's rate or the box may change. Its owner's page does not wait on it meanwhile)
    const unfit = () => { const was = st.state; Object.assign(st, { state: 'unfit', why: '', nextAt: now() + IN_WAIT_MS }); return was === 'unfit' ? undefined : save(job); };
    if (!fits.length) return unfit();
    const rung = fits.filter((r) => !r.bad && (r.fails || 0) < RUNG_FAILS).sort((a, b) => (a.fails || 0) - (b.fails || 0) || (BigInt(b.amount) > BigInt(a.amount) ? 1 : -1))[0];
    if (!rung) return unfit();
    const payload = await store.getRung(rungKey(job, side, rung.amount));
    if (!payload) { rung.bad = true; return save(job); }
    let nodeSaid = '', wrong = false;
    try {
      const sent = await own.complete(rung.data, { before: async () => {
        let r;
        try { r = await node(payload, clientOf(job.escrow)); } catch { nodeDownUntil = now() + NODE_DOWN_MS; throw new Refusal(424, 'the Starfish node did not answer'); }
        if (!(r?.status >= 200 && r.status < 300) || !r.body?.id || r.body.status === 'refused') {
          if (r?.status >= 400 && r.status < 500 && r.status !== 429) nodeSaid = String(r?.body?.error || '').slice(0, 200);
          throw new Refusal(424, 'the Starfish node did not take the deposit’s spend');
        }
        const keys = r.body.nullifiers;
        if (Array.isArray(keys) && !keys.some((k) => String(k).replace(/^0x/, '').toLowerCase() === depositNullifier(decodeComplete(rung.data).body))) {
          wrong = true;
          throw new Refusal(424, 'the prepared spend does not take this deposit in');
        }
      } });
      // (the same call handed in before answers with the send it had: one that is not on its way did not go through)
      if (!['queued', 'sent', 'mined'].includes(sent.state)) { rung.bad = true; st.tries++; return save(job); }
      Object.assign(st, { state: 'sending', sendId: sent.id, txHash: sent.txHash, amount: rung.amount, tip: rung.tip, tries: st.tries + 1, why: '', nextAt: 0 });
      log(`bringing in ${job.escrow}: ${sent.txHash}`);
      return save(job);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      // another completion of this box is on its way (its owner's page), or the relay is busy: looked at again shortly
      if (e.status === 409 || e.status === 429) return later('', IN_SOON_MS);
      if (e.status === 503) return later('the relay is not sending just now');
      if (e.status === 402) return later('waiting for cheaper gas');
      if (e.status === 424 && wrong) { rung.bad = true; st.state = 'wait'; return save(job); }
      if (e.status === 424 && (!nodeSaid || NODE_BUSY.test(nodeSaid))) return later(/less than the/.test(nodeSaid) ? 'waiting for the leader’s fee to come down' : 'the Starfish node is not taking it just now');
      log(`${job.escrow}: ${e.status === 424 ? `the node refused a prepared deposit: ${nodeSaid}` : e.message}`);
      // it would not go through (the pool's rate left it behind, its box was completed by its owner, the node would not have it): the others are tried
      // first, and it again only a few times
      rung.fails = (rung.fails || 0) + 1;
      return later('', IN_SOON_MS);
    }
  }
  const bringing = (j) => !!((j.arrive?.to || j.arrive?.back || j.in) && !j.in?.over && FINAL.has(j.state));

  let passing = false;
  async function pass() {
    if (passing) return;
    passing = true;
    try {
      await load();
      // let go once over, or never landed, two days past the deadline. One whose escrow holds its coin stays until that escrow is empty
      for (const [escrow, j] of jobs) if (secs() > BigInt(j.deadline) + KEEP_AFTER_SECS && (FINAL.has(j.state) || !j.funded) && !(j.in && !j.in.over && secs() < BigInt(j.deadline) + LAND_KEEP_SECS)) { await dropRungs(j).catch(() => {}); jobs.delete(escrow); await store.delete(escrow); }
      const todo = [...jobs.values()].filter((j) => !FINAL.has(j.state)).sort((a, b) => (a.seen || 0) - (b.seen || 0)).slice(0, PER_PASS);
      for (const job of todo) {
        job.seen = now();
        try { await look(job); } catch (e) { log(`${job.escrow}: ${String(e?.message || e).slice(0, 160)}`); }
      }
      // intents not yet on Ethereum: those whose escrow holds the exit first, then the oldest. The relay sends one thing at a time, so the first one that asks
      // for a send ends the walk; the rest wait for the next pass
      const unsaid = [...jobs.values()].filter((j) => !j.announced && !FINAL.has(j.state)).sort((a, b) => (b.funded ? 1 : 0) - (a.funded ? 1 : 0) || a.at - b.at);
      for (const job of unsaid) { try { if (await publish(job)) break; } catch (e) { log(`${job.escrow}: ${String(e?.message || e).slice(0, 160)}`); break; } }
      // prepared deposits whose signatures have all passed are of no more use
      for (const j of jobs.values()) {
        const rungs = ['to', 'back'].flatMap((side) => j.arrive?.[side]?.rungs || []);
        if (rungs.length && !j.in?.sendId && j.in?.state !== 'in' && rungs.every((r) => BigInt(r.until) <= secs())) { await dropRungs(j); if (j.in && !j.in.over) Object.assign(j.in, { state: 'none', over: true }); await save(j); }
      }
    } catch (e) { log(String(e?.message || e).slice(0, 160)); }
    finally { passing = false; }
    await bringAll();
  }
  // swaps that are over whose owner handed in prepared deposits: what they paid is brought in. On its own turn, so a slow node holds up no swap's run or return
  let inBringing = false, nodeDownUntil = 0;
  async function bringAll() {
    if (inBringing) return;
    inBringing = true;
    try {
      for (const job of [...jobs.values()].filter((j) => FINAL.has(j.state) && (j.arrive?.to || j.arrive?.back) && !j.in?.over).sort((a, b) => (a.inSeen || 0) - (b.inSeen || 0)).slice(0, PER_PASS)) {
        job.inSeen = now();
        try { await bringIn(job); } catch (e) { log(`${job.escrow}: ${String(e?.message || e).slice(0, 160)}`); }
      }
    } finally { inBringing = false; }
  }
  let timer = null;
  if (passMs > 0) { timer = setInterval(() => { pass(); }, passMs); timer.unref?.(); }

  const json = (res, code, body) => { res.writeHead(code, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const owns = (req) => /^\/starfish-move\/swap([-/?]|$)/.test(String(req.url));
  async function handle(nodeReq, nodeRes) {
    const method = String(nodeReq.method || 'GET').toUpperCase(), path = String(nodeReq.url).split('?')[0];
    if (method === 'OPTIONS') { nodeReq.resume(); nodeRes.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }); nodeRes.end(); return; }
    if (!SWAP_CARRIED.some(([m, re]) => m === method && re.test(path))) { nodeReq.resume(); return json(nodeRes, 404, { error: 'not a relay call' }); }
    try {
      if (method === 'GET') {
        const q = /^\/starfish-move\/swap-quote-([134])-([134])$/.exec(path);
        if (q) return json(nodeRes, 200, await quote(Number(q[1]), Number(q[2])));
        const bq = /^\/starfish-move\/swap-quote-buy-([12])$/.exec(path);
        if (bq) return json(nodeRes, 200, await quote(Number(bq[1]), 'buy'));
        const any = /^\/starfish-move\/swap-quote-any-([1-4])$/.exec(path);
        if (any) return json(nodeRes, 200, await quote(Number(any[1]), 'any'));
        await load();
        const j = jobs.get(path.slice('/starfish-move/swap/'.length));
        return j ? json(nodeRes, 200, shown(j)) : json(nodeRes, 404, { error: 'no such swap' });
      }
      const arriving = path === '/starfish-move/swap-arrive', most = arriving ? ARRIVE_BODY_MAX : BODY_MAX;
      const chunks = []; let n = 0;
      for await (const ch of nodeReq) { n += ch.length; if (n > most) return json(nodeRes, 413, { error: 'too large' }); chunks.push(ch); }
      let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(nodeRes, 400, { error: 'the body is not JSON' }); }
      return json(nodeRes, 200, shown(await (arriving ? arrive : submit)(body, clientIpFrom(nodeReq, env))));
    } catch (e) {
      if (e instanceof Refusal) return json(nodeRes, e.status, { error: e.message });
      log(String(e?.message || e).slice(0, 160));
      return json(nodeRes, 502, { error: 'the relay could not finish this request' });
    }
  }
  return { owns, handle, pass, submit, arrive, quote, shown, jobs, brings, stop: () => { if (timer) clearInterval(timer); } };
}

/// The Starfish relay (server/starfish-move.mjs `makeStarfishMove`) with its swap desk beside it: the same handler, and the swap calls answered first. Off with the
/// relay, or with STARFISH_MOVE_SWAPS=0.
/// `node`: how a proven spend reaches the Starfish node (default: the node this service fronts, V2_BETA_NODE_URL, as server/v2-node.mjs posts to it; with none,
/// or with STARFISH_MOVE_ARRIVE=0, the relay brings no swap in and each page does, as before).
export function withStarfishSwaps(move, { env = {}, store, now, passMs, node, log = (m) => console.log(`[starfish-swap] ${m}`) } = {}) {
  if (!move || String(env.STARFISH_MOVE_SWAPS ?? '').trim() === '0') return move;
  if (node === undefined) node = String(env.STARFISH_MOVE_ARRIVE ?? '').trim() === '0' ? null : makeV2NodePoster({ url: env.V2_BETA_NODE_URL, env: { ...env, V2_PEER_NODES: env.V2_BETA_PEER_NODES || '' }, timeoutMs: 5000 });
  const swaps = makeStarfishSwaps({ own: move.own, relay: move.relay, env, log, node, routes: makeLiveRoutes({ ethCall: String(env.STARFISH_LIVE_ONCHAIN ?? '').trim() === '0' ? null : quoterCall(move.own.rpc) }), ...(store ? { store } : {}), ...(now ? { now } : {}), ...(passMs != null ? { passMs } : {}) });
  return Object.assign(async (req, res) => (swaps.owns(req) ? swaps.handle(req, res) : move(req, res)), move, { swaps });
}
