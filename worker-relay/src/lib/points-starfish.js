// Points for deposits into Starfish beta (TacitBlocksV2), as a pure function of chain data and the parameters below. The service that reads the
// chain and records the rows is lib/points-starfish-service.js; this file has no I/O, so anyone can recompute a day from the same inputs.
//
// Rules.
//   - A deposit counts once a landed block has taken it in (it is in that block's `Published` list of deposits, under the refund address the
//     block names for it). One that is reclaimed, or still pending, was never in a list and earns nothing.
//   - What counts is what the pool took for it (its shares at the rate before the block), not what was sent: the contract pays anything above
//     that back to the refund address at landing.
//   - It is valued in ETH at the price read at the deposit's own block, and credited to the account that signed the deposit's transaction and
//     paid for it, directly, through the Zap, or through a listed swap zap (DAI or wstETH paid for in ETH; none is listed by default).
//     A deposit a Box made is credited to who bound the box before funding it, or who sent it the funds (lib/points-starfish-service.js);
//     until then it earns nothing. Deposits from any other contract earn nothing (no signer paid for them).
//   - Exits (of this chain and of the listed earlier ones) that paid the depositor net against it: in the `lookbackDays` before, they reduce
//     what a new deposit counts for; after, they reduce what is still unlocking, newest deposit first, from the next UTC day.
//   - An address counts at most `capEth` a UTC day. What counts earns `pointsPerEth` times an early bonus that shrinks as counted ETH adds up,
//     integrated over the deposit so that splitting one deposit into many changes nothing. The bonus never rises: a later deposit never earns
//     more per ETH than an earlier one.
//   - Cap rounds (`rounds`, from its UTC day on): each raise of the deposit caps (a `CapsSet` on the chain) opens a round. A round's room is
//     the ETH-equivalent the caps had left when it opened; the bonus slides in a straight line from where it stood down to the round's
//     level on `rounds.ladder` as that room fills, then holds there until the next raise. The first round opens at `ladder[0]`, which may
//     be above where the bonus stood: then every earlier deposit that earned less per ETH than one landing later is topped up to that
//     rate (a second lot, unlocking from when the later one landed). So no deposit ever earns less per ETH than one that came after it.
//   - Nothing that happens later lowers a deposit's points (besides its own exits). A change to the bonus goes in `boostFrom`, which applies
//     from its UTC day on and starts from the bonus that day began with. A Box deposit moves the bonus along when its block lands, credited
//     yet or not (from `boxCurveDay`; before it, Box deposits do not move it), so crediting one later leaves every other deposit's points as
//     they were.
//   - A deposit's points unlock evenly over `unlockDays` UTC days, starting the day after its block landed. A day's unlock of an asset is
//     scaled by min(1, the asset's pool at the day's start / what is still unlocking in it), so depositing, exiting elsewhere and depositing
//     the same funds again does not add up.
//   - A day's rows depend only on what happened before that day began.
import { decodeAbiParameters, encodeAbiParameters, keccak256 } from 'viem';

export const DAY = 86400;
export const UNIT = 10n ** 10n;
const WAD = 10n ** 18n;
export const ASSET_NAMES = { 1: 'ETH', 2: 'TAC', 3: 'DAI', 4: 'wstETH' };
const VIRTUAL = { 1: 100_000n, 2: 100_000_000n, 3: 100_000_000n, 4: 100_000n };

// The one config. POINTS_STARFISH_PARAMS (a JSON object) overrides any of these.
export const DEFAULT_PARAMS = {
  startDay: 20803,             // first UTC day index (unix seconds / 86400) scored: the day startBlock was mined
  pointsPerEth: 1000,          // per ETH-equivalent counted, over the whole unlock, before the bonus
  bonusScale: 1,               // the first ETH counted earns 1 + bonusScale times ...
  bonusHalfEth: 50,            // ... and half that extra once this much has been counted
  boostFrom: [],               // later bonus settings, each from its UTC day on: { day, halfEth, floor }. The extra above 1x on that day
                               // halves again each `halfEth` counted after it, and never falls below `floor` (a multiplier, at least 1)
  rounds: null,                // cap rounds: { day, ladder: [multipliers, falling, the last held] }, from UTC day `day` on
  boxCurveDay: 20807,          // the first UTC day whose Box deposits move the bonus along when their block lands (2026-12-20)
  unlockDays: 30,
  capEth: 5,                   // ETH-equivalent an address can count in one UTC day (of its deposits' own blocks)
  minEth: 0.01,                // a deposit that counts for less than this earns nothing
  lookbackDays: 30,            // how long an exit paid to an address nets against its later deposits
  confirmations: 64,
  twapSamples: 24,             // TAC is priced at the lower of its spot and the median of this many earlier spot readings ...
  twapStepBlocks: 300,         // ... this many blocks apart (24 x 300 blocks is about a day)
  chain: '0x000000000000001a8f86d612db457d7c0252a282',
  startBlock: 26645808,
  zap: '0x0000000000005d6d505cda49ff6c6b2fa23c3632',
  boxes: '0x0000000000004a589ba6e2eda4b4f4909bba600c',
  swapZaps: [],                // TacitV2SwapZap deployments whose deposits credit their caller. Also POINTS_STARFISH_SWAP_ZAPS
  exitChains: ['0x0000000000000c9e1d42cbd694a1dd3715e22d83'], // earlier chains whose exits net like this one's (alpha)
  exitStartBlock: 26599069,
  tokens: { 2: '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', 3: '0x6b175474e89094c44da98b954eedeac495271d0f', 4: '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0' },
  tacOracle: '0x000000cE58D7d49319252DaFB0ABdB3F02101271',
  ethUsdFeed: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419',
};

// Addresses of ours that are public anyway. The rest (bot and canary wallets) comes from the service's secret list.
export const BUILTIN_EXCLUDED = ['0x841d93ae315e3d9af5fd98c09299ca62148ff65d'];

export function parseParams(raw, base = DEFAULT_PARAMS) {
  const given = raw ? JSON.parse(raw) : {};
  for (const k of Object.keys(given)) if (!(k in base)) throw new Error(`POINTS_STARFISH_PARAMS: unknown key "${k}"`);
  const p = { ...base, ...given };
  const whole = (k, min) => { if (!Number.isSafeInteger(p[k]) || p[k] < min) throw new Error(`POINTS_STARFISH_PARAMS: ${k} must be a whole number >= ${min}`); };
  const num = (k, min) => { if (!Number.isFinite(p[k]) || p[k] < min) throw new Error(`POINTS_STARFISH_PARAMS: ${k} must be a number >= ${min}`); };
  whole('startDay', 1); whole('unlockDays', 1); whole('lookbackDays', 0); whole('confirmations', 0); whole('twapSamples', 1); whole('twapStepBlocks', 1); whole('startBlock', 1); whole('exitStartBlock', 1);
  num('pointsPerEth', 0); num('bonusScale', 0); num('capEth', 0); num('minEth', 0);
  if (!(Number.isFinite(p.bonusHalfEth) && p.bonusHalfEth > 0)) throw new Error('POINTS_STARFISH_PARAMS: bonusHalfEth must be above 0');
  if (!Array.isArray(p.boostFrom)) throw new Error('POINTS_STARFISH_PARAMS: boostFrom must be a list');
  p.boostFrom.forEach((b, i) => {
    if (!b || !Number.isSafeInteger(b.day) || b.day < p.startDay || (i && b.day <= p.boostFrom[i - 1].day)) throw new Error('POINTS_STARFISH_PARAMS: boostFrom days must be whole, from startDay, and rising');
    if (!(Number.isFinite(b.halfEth) && b.halfEth > 0)) throw new Error('POINTS_STARFISH_PARAMS: boostFrom halfEth must be above 0');
    if (!(Number.isFinite(b.floor) && b.floor >= 1)) throw new Error('POINTS_STARFISH_PARAMS: boostFrom floor must be at least 1');
  });
  whole('boxCurveDay', 0);
  if (p.rounds !== null) {
    const r = p.rounds;
    if (!r || !Number.isSafeInteger(r.day) || r.day < p.startDay) throw new Error('POINTS_STARFISH_PARAMS: rounds.day must be a whole day from startDay');
    if (!Array.isArray(r.ladder) || !r.ladder.length || !r.ladder.every((x, i) => Number.isFinite(x) && x >= 1 && (!i || x <= r.ladder[i - 1]))) {
      throw new Error('POINTS_STARFISH_PARAMS: rounds.ladder must be multipliers of at least 1, never rising');
    }
  }
  if (!Array.isArray(p.swapZaps) || !p.swapZaps.every((a) => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a))) throw new Error('POINTS_STARFISH_PARAMS: swapZaps must be a list of addresses');
  p.swapZaps = p.swapZaps.map((a) => a.toLowerCase());
  const taken = [p.chain, p.zap, p.boxes].map((a) => String(a).toLowerCase());
  if (p.swapZaps.some((a) => taken.includes(a))) throw new Error('POINTS_STARFISH_PARAMS: swapZaps must not name the chain, the Zap or the Boxes');
  return p;
}

// Addresses in any text (commas, spaces or lines; `#` starts a comment), lowercased.
export function parseAddressList(text) {
  const out = new Set();
  for (const line of String(text || '').split('\n')) for (const m of line.replace(/#.*/, '').matchAll(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g)) out.add(m[0].toLowerCase());
  return out;
}

export function depositKey({ asset, shares, body, amount, refund }) {
  return keccak256(encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }],
    [`0x${BigInt(asset).toString(16).padStart(64, '0')}`, BigInt(shares), body, BigInt(amount), refund],
  ));
}

const LISTS = {
  type: 'tuple',
  components: [
    { name: 'leaves', type: 'bytes' }, { name: 'memos', type: 'bytes' }, { name: 'nullifiers', type: 'bytes32[]' }, { name: 'anchors', type: 'bytes32[]' },
    { name: 'deposits', type: 'bytes' }, { name: 'exits', type: 'bytes' }, { name: 'refunds', type: 'address[]' }, { name: 'migrations', type: 'bytes' }, { name: 'migrationTotals', type: 'bytes' },
  ],
};
const word = (hex, i) => `0x${hex.slice(2 + 64 * i, 2 + 64 * (i + 1))}`;

// A `Published` log's data -> what scoring needs of the block: the keys of the deposits it took in, its exits, and each asset's pool after it.
export function decodePublished(data) {
  const [pv, lists] = decodeAbiParameters([{ type: 'bytes' }, LISTS], data);
  const d = lists.deposits.slice(2), x = lists.exits.slice(2);
  if (d.length % 256 || x.length % 192 || d.length / 256 !== lists.refunds.length) throw new Error('Published: lists of unexpected length');
  const keys = lists.refunds.map((refund, i) => keccak256(`0x${d.slice(256 * i, 256 * (i + 1))}${refund.slice(2).toLowerCase().padStart(64, '0')}`));
  const exits = [];
  for (let i = 0; i < x.length; i += 192) {
    exits.push({ asset: Number(BigInt(`0x${x.slice(i, i + 64)}`)), units: BigInt(`0x${x.slice(i + 64, i + 128)}`).toString(), to: `0x${x.slice(i + 152, i + 192)}`.toLowerCase() });
  }
  const w13 = BigInt(word(pv, 13)), w14 = BigInt(word(pv, 14)), M = (1n << 64n) - 1n;
  const pools = [w13, w14].flatMap((w) => [[String((w >> 192n) & M), String((w >> 128n) & M)], [String((w >> 64n) & M), String(w & M)]]);
  return { keys, exits, pools };
}

// Who paid for a deposit, or why nobody is credited. `tx` is the transaction ({ from, to }), `logs` its receipt's logs (needed for the Zap only).
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export function attribute({ from, asset, amount, logIndex, refund }, tx, logs, p) {
  const lc = (a) => String(a ?? '').toLowerCase();
  const signer = lc(tx.from), caller = lc(from);
  if (caller === lc(p.boxes)) return { payer: null, why: 'box' };
  if (caller === signer) return { payer: signer, why: 'direct' };
  if (p.swapZaps?.includes(caller)) {
    // The swap zap buys the token with its caller's ETH and takes a deposit only with that caller as the refund address, so a refund
    // address that is the signer says the signer called it and paid. `to` is the zap, or the signer's own account (EIP-7702).
    const ok = (asset === 2 || asset === 3 || asset === 4) && lc(refund) === signer && (lc(tx.to) === caller || lc(tx.to) === signer);
    return ok ? { payer: signer, why: 'swap-zap' } : { payer: null, why: 'swap-zap-contract' };
  }
  if (caller !== lc(p.zap)) return { payer: null, why: 'contract' };
  const token = lc(p.tokens[asset]), base = BigInt(amount) * UNIT;
  const into = (logs || []).filter((l) => lc(l.address) === token && Number(l.logIndex) < Number(logIndex) && lc(l.topics[0]) === TRANSFER_TOPIC
    && l.topics.length === 3 && `0x${lc(l.topics[2]).slice(26)}` === lc(p.zap));
  // The Zap's deposit follows its own funding in the log order, so the last transfer into it before the event is this deposit's.
  const last = into.sort((a, b) => Number(a.logIndex) - Number(b.logIndex)).at(-1);
  if (!last) return { payer: null, why: 'zap-unfunded' };
  const sender = `0x${lc(last.topics[1]).slice(26)}`;
  if (BigInt(sender) === 0n) {
    // wstETH minted to the Zap from ETH (depositEthAsWsteth): the ETH came from the Zap's caller, which is the signer only when the signer called it.
    if (asset === 4 && (lc(tx.to) === lc(p.zap) || lc(tx.to) === signer)) return { payer: signer, why: 'zap-eth' };
    return { payer: null, why: 'zap-contract' };
  }
  if (sender === signer && BigInt(last.data) === base) return { payer: signer, why: 'zap' };
  return { payer: null, why: 'zap-contract' };
}

export function takenUnits(shares, amount, pool, poolShares, asset) {
  const v = VIRTUAL[asset], s = BigInt(shares), den = BigInt(poolShares) + v;
  const cost = (s * (BigInt(pool) + v) + den - 1n) / den;
  return cost < BigInt(amount) ? cost : BigInt(amount);
}

const median = (xs) => { const s = [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2n; };
// TAC's price for scoring: a spike in the spot reading cannot raise it, and neither can a spot that only just fell back.
export const tacPrice = (spot, samples) => { const m = median(samples); return spot < m ? spot : m; };

// The bonus curve in force: the extra above 1x is e0 at c0 counted, halves every h counted after it, and stops at f (never above e0).
export const firstCurve = (p) => ({ c0: 0, e0: p.bonusScale, h: p.bonusHalfEth, f: 0 });
export const extraAt = (k, c) => Math.max(Math.min(k.f, k.e0), (k.e0 * k.h) / (k.h + c - k.c0));
// The curve from a `boostFrom` step on, starting from the extra in force when it begins.
export const nextCurve = (k, c, step) => { const e0 = extraAt(k, c); return { c0: c, e0, h: step.halfEth, f: Math.min(step.floor - 1, e0) }; };

// The bonus integrated over [before, before + eth]: points for `eth` counted when `before` had been counted already, on curve `k`.
export function lotPoints(before, eth, p, k = firstCurve(p)) {
  const f = Math.min(k.f, k.e0), end = before + eth;
  const hyper = (a, b) => (b > a ? k.e0 * k.h * Math.log1p((b - a) / (k.h + a - k.c0)) : 0);
  if (!(f > 0)) return p.pointsPerEth * (eth + hyper(before, end));
  const knee = k.c0 + k.h * (k.e0 / f - 1); // where the curve reaches its floor
  return p.pointsPerEth * (eth + hyper(before, Math.min(end, knee)) + f * Math.max(0, end - Math.max(before, knee)));
}

const inOrder = (a, b) => a.block - b.block || a.logIndex - b.logIndex;

const U64 = (1n << 64n) - 1n;
// A `CapsSet` word -> each asset's cap in value units, in asset order (null: no cap).
export function decodeCaps(word) {
  const w = BigInt(word);
  return [192n, 128n, 64n, 0n].map((sh) => { const c = (w >> sh) & U64; return c === U64 ? null : c.toString(); });
}
// The bonus multiplier at `c` counted in round `r`: a straight line from r.start at r.c0 to r.end once r.room has been counted.
export const roundLevel = (r, c) => (r.room > 0 ? r.start + (r.end - r.start) * Math.min(1, Math.max(0, (c - r.c0) / r.room)) : r.end);
// Points for `eth` counted from `before` in round `r`.
export function roundPoints(before, eth, p, r) {
  const knee = r.c0 + r.room, end = before + eth;
  const a = Math.min(end, Math.max(before, knee)); // [before, a] on the slope, [a, end] held at r.end
  const slope = a > before ? (a - before) * (roundLevel(r, before) + roundLevel(r, a)) / 2 : 0;
  return p.pointsPerEth * (slope + r.end * (end - a));
}

// deposits: [{ block, logIndex, time, key, asset, shares, amount, refund, payer (null: nobody), priceWei (ETH wei per 1e18 base units) }]
// blocks:   [{ chain, block, logIndex, time, keys, exits, pools }]  (Published events, of p.chain and of p.exitChains)
// -> { lots, skipped, pools: [{ time, pools }] }, over everything before `beforeSec`.
// caps:     [{ block, logIndex, time, caps: [value units | null] x4, priceWei: [ETH wei per 1e18 base units] x4 }]  (CapsSet, of p.chain)
export function replay({ deposits, blocks, caps = [], params: p, excluded, beforeSec = Infinity, now = beforeSec }) {
  const chain = p.chain.toLowerCase();
  const events = [
    ...deposits.filter((d) => d.time < beforeSec).map((d) => ({ ...d, kind: 'deposit' })),
    ...blocks.filter((b) => b.time < beforeSec).map((b) => ({ ...b, kind: 'block' })),
    ...caps.filter((c) => c.time < beforeSec).map((c) => ({ ...c, kind: 'caps' })),
  ].sort(inOrder);
  const pending = new Map(), accounts = new Map(), capUsed = new Map();
  const lots = [], skipped = [], poolLog = [];
  let pools = [['0', '0'], ['0', '0'], ['0', '0'], ['0', '0']];
  let counted = 0, curve = firstCurve(p), step = 0;
  // Cap rounds: the caps in force, the round in force (null before rounds.day), and each deposit's best rate per ETH so far.
  let capsNow = null, round = null;
  const cut = p.rounds ? p.rounds.day * DAY : Infinity, ladder = p.rounds?.ladder ?? [];
  const level = (c) => (round ? roundLevel(round, c) : 1 + extraAt(curve, c));
  const openRound = (start, time) => {
    const i = round ? round.index + 1 : 0;
    let room = 0;
    capsNow.caps.forEach((cap, k) => {
      if (cap === null) return;
      const left = BigInt(cap) - BigInt(pools[k][0]);
      if (left > 0n) room += Number(left) * (Number(BigInt(capsNow.priceWei[k] || '0')) / 1e18 / 1e8);
    });
    const end = Math.min(start, ladder[Math.min(i + 1, ladder.length - 1)]);
    round = { index: i, opened: time, start, end, c0: counted, room };
  };
  const maybeOpen = (t) => { if (!round && p.rounds && capsNow && t >= cut) openRound(ladder[0], t); };
  const rated = []; // [{ lot, rate }]: points per ETH each lot has earned so far, top-ups included
  const boxCurve = p.boxCurveDay * DAY;
  const acct = (address, asset) => {
    const k = `${address}:${asset}`;
    if (!accounts.has(k)) accounts.set(k, { lots: [], credit: [] });
    return accounts.get(k);
  };
  const skip = (d, why) => skipped.push({ key: d.key, block: d.block, logIndex: d.logIndex, why });
  for (const e of events) {
    if (e.kind === 'deposit') { pending.set(e.key, e); continue; }
    if (e.kind === 'caps') {
      if (e.chain && e.chain.toLowerCase() !== chain) continue;
      const before = capsNow;
      capsNow = e;
      maybeOpen(e.time);
      // A raise (any cap higher than before) opens the next round, from the rate in force.
      if (round && before && round.opened !== e.time && e.caps.some((c, k) => c === null ? before.caps[k] !== null : before.caps[k] !== null && BigInt(c) > BigInt(before.caps[k]))) openRound(level(counted), e.time);
      continue;
    }
    const ours = e.chain === chain;
    if (ours) maybeOpen(e.time);
    if (ours) {
      for (const key of e.keys) {
        const d = pending.get(key);
        if (!d) throw new Error(`landed deposit ${key} at block ${e.block} has no Deposited event: the event history is incomplete`);
        pending.delete(key);
        while (step < p.boostFrom.length && p.boostFrom[step].day * DAY <= e.time) {
          curve = nextCurve(curve, counted, p.boostFrom[step]); step++;
        }
        // A Box deposit moves the bonus along when it lands, credited yet or not, so crediting it later changes no one else's points.
        const box = !!d.box || String(d.why ?? '').startsWith('box');
        const boxMoves = box && e.time >= boxCurve && !excluded.has(d.refund.toLowerCase());
        const [bPool, bShares] = pools[d.asset - 1];
        const boxEth = boxMoves ? Math.min(p.capEth, Number(takenUnits(d.shares, d.amount, bPool, bShares, d.asset)) * (Number(BigInt(d.priceWei || '0')) / 1e18 / 1e8)) : 0;
        const moveBox = () => { if (boxEth > 0) counted += boxEth; };
        if (!d.payer) { moveBox(); skip(d, 'no payer'); continue; }
        if (excluded.has(d.payer) || excluded.has(d.refund.toLowerCase())) { moveBox(); skip(d, 'excluded'); continue; }
        const [pool, poolShares] = pools[d.asset - 1];
        let units = takenUnits(d.shares, d.amount, pool, poolShares, d.asset);
        const a = acct(d.payer, d.asset);
        for (const c of a.credit) {
          if (units === 0n) break;
          if (c.time < e.time - p.lookbackDays * DAY || c.units === 0n) continue;
          const use = c.units < units ? c.units : units;
          c.units -= use; units -= use;
        }
        if (units === 0n) { moveBox(); skip(d, 'recycled'); continue; }
        const perUnit = Number(BigInt(d.priceWei)) / 1e18 / 1e8;
        let eth = Number(units) * perUnit;
        const ck = `${d.payer}:${Math.floor(d.time / DAY)}`, room = p.capEth - (capUsed.get(ck) ?? 0);
        if (eth > room) {
          if (!(room > 0)) { moveBox(); skip(d, 'daily cap'); continue; }
          units = (units * BigInt(Math.floor((room / eth) * 1e12))) / 10n ** 12n;
          eth = Number(units) * perUnit;
        }
        if (units === 0n || eth < p.minEth) { moveBox(); skip(d, 'below minimum'); continue; }
        capUsed.set(ck, (capUsed.get(ck) ?? 0) + eth);
        const lot = { address: d.payer, asset: d.asset, key, landed: e.time, eth, points: round ? roundPoints(counted, eth, p, round) : lotPoints(counted, eth, p, curve), units, cuts: [] };
        // Before boxCurveDay a Box deposit does not move the bonus (one credited late would otherwise lower the deposits after it).
        if (!box) counted += eth; else moveBox();
        lots.push(lot); a.lots.push(lot);
        // No deposit earns less per ETH than one after it: each earlier one below this rate is topped up to it, the top-up unlocking
        // from now like a deposit of its own (and shrinking with the deposit's own exits).
        const rate = lot.points / eth;
        if (p.rounds) {
          for (const x of rated) {
            if (x.rate >= rate - 1e-9) continue;
            lots.push({ address: x.lot.address, asset: x.lot.asset, key: `${x.lot.key}:to:${key}`, landed: e.time, eth: 0, points: (rate - x.rate) * x.lot.eth, units: x.lot.units, cuts: x.lot.cuts, topUp: true });
            x.rate = rate;
          }
          rated.push({ lot, rate });
        }
      }
      pools = e.pools;
      poolLog.push({ time: e.time, pools });
    }
    for (const x of e.exits) {
      let left = BigInt(x.units);
      const a = acct(x.to, x.asset), firstDay = Math.floor(e.time / DAY) + 1;
      for (let i = a.lots.length - 1; i >= 0 && left > 0n; i--) {
        const lot = a.lots[i];
        if (Math.floor(lot.landed / DAY) + p.unlockDays < firstDay) continue;
        const have = unitsAt(lot, Infinity), use = have < left ? have : left;
        if (use === 0n) continue;
        lot.cuts.push({ time: e.time, units: use }); left -= use;
      }
      if (left > 0n) a.credit.push({ time: e.time, units: left });
    }
  }
  if (Number.isFinite(now)) maybeOpen(now);
  // counted: what the bonus has moved along by; curve: the one in force after the last deposit (boostFrom steps that begin later are not in
  // it); round: the cap round in force (null before rounds.day), with `level` the multiplier a deposit landing now would start at.
  return { lots, skipped, pools: poolLog, counted, curve, step, round, level: level(counted), caps: capsNow };
}

export function unitsAt(lot, beforeSec) {
  let u = lot.units;
  for (const c of lot.cuts) if (c.time < beforeSec) u -= c.units;
  return u;
}

// What each address unlocks on UTC day `day`: [{ address, points, ethWei }], by address. Zero before params.startDay.
export function dayRows({ deposits, blocks, caps = [], params: p, excluded, day }) {
  if (day < p.startDay) return [];
  const start = day * DAY;
  const { lots, pools } = replay({ deposits, blocks, caps, params: p, excluded, beforeSec: start });
  const poolNow = pools.at(-1)?.pools ?? [['0', '0'], ['0', '0'], ['0', '0'], ['0', '0']];
  const active = [], outstanding = [0n, 0n, 0n, 0n];
  for (const lot of lots) {
    const land = Math.floor(lot.landed / DAY);
    if (day <= land || day > land + p.unlockDays) continue;
    const units = unitsAt(lot, start);
    if (units <= 0n) continue;
    active.push({ lot, units });
    if (!lot.topUp) outstanding[lot.asset - 1] += units;
  }
  const keep = outstanding.map((o, i) => { const pool = BigInt(poolNow[i][0]); return o === 0n || pool >= o ? 1 : Number((pool * 1_000_000_000n) / o) / 1e9; });
  const by = new Map();
  for (const { lot, units } of active) {
    const left = Number(units) / Number(lot.units);
    const points = (lot.points / p.unlockDays) * left * keep[lot.asset - 1];
    if (!(points > 0)) continue;
    const r = by.get(lot.address) ?? { address: lot.address, points: 0, eth: 0 };
    r.points += points; r.eth += lot.eth * left;
    by.set(lot.address, r);
  }
  return [...by.values()].sort((a, b) => (a.address < b.address ? -1 : 1))
    .map((r) => ({ address: r.address, points: Math.round(r.points * 1e6) / 1e6, ethWei: (BigInt(Math.round(r.eth * 1e9)) * (WAD / 10n ** 9n)).toString() }));
}
