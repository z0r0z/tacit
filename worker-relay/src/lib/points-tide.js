// Liquidity kept in a Tide Pool, counted for the liquidity campaign (lib/points-lp-service.js). A pure function of the pool's logs, with no I/O, so the
// service and the check of a paid day (lib/points-lp-record.js) get the same figures.
//
// A Tide Pool (TidePool.sol) holds a campaign pool's shares in a wrapper, so by the shares' own transfers all of it is the wrapper's. This gives it back to the
// accounts that put it in, the way the old farm's stakes are (cfg.stakedIn): what an account puts in reads as a transfer to it from the wrapper, and what comes
// off its count as a transfer back. It then earns by the campaign's own rule, as if the shares were in the account's wallet.
//
// Rules, in the pool's value units.
//   - A deposit counts for its refund address, the account it goes back to if no block takes it in, from the block it was made in. One made by a contract in
//     `uncounted` (the receiving boxes, whose refund address is the box) counts for nobody.
//   - When a block takes it in, what counts is what the pool took for it (the rest is sent back), less its part of the block's tip. A reclaimed one stops counting.
//   - An exit comes off the count of the account it pays: the address itself or, through an exit box, whoever the box pays out to. The shares are on their way
//     until the box pays, so that is when it comes off that account's day.
//   - What moves inside the pool, or leaves it for an account with nothing counted, is private. All counts together are never more than the pool holds: a block
//     that would leave them above it lowers every count in the same proportion.
//   - A block's tip in the asset is taken to be paid in equal parts by the deposits and exits of the asset it carries.
import { keccak256, parseAbi } from 'viem';
import { depositKey, takenUnits } from './points-starfish.js';

const lower = (a) => String(a).toLowerCase();
const sum = (xs) => { let s = 0n; for (const x of xs) s += x; return s; };

export const TIDE_EVENTS = parseAbi([
  'event Deposited(bytes32 indexed asset, uint256 shares, uint256 amount, bytes32 body, address refund, address indexed from)',
  'event Published(uint256 indexed height, bytes publicValues, (bytes leaves, bytes memos, bytes32[] nullifiers, bytes32[] anchors, bytes deposits, bytes exits, address[] refunds, bytes migrations, bytes migrationTotals) lists)',
  'event Reclaimed(bytes32 indexed asset, address indexed to, uint256 amount)',
  'event Settled(address indexed box, address indexed recipient, uint8 kind, uint256 scaled, uint256 paid, address tipTo, uint256 tip, bool fellBackToLp)',
]);
export const TIDE_ABI = parseAbi(['function inChain(bytes32 asset) view returns (uint256)', 'function pendingIn(bytes32 asset) view returns (uint256)']);
export const assetWord = (asset) => `0x${BigInt(asset).toString(16).padStart(64, '0')}`;

// POINTS_LP_TIDE: the Tide Pools whose holders are counted, a JSON list of
//   { "tide": "0x<TidePool>", "asset": 4, "pool": "0x<a pool of POINTS_LP_POOLS>", "wrapper": "0x<the token the Tide Pool holds>", "perUnit": "100000000000",
//     "exitBoxes": ["0x<LpExitBoxes>"], "uncounted": ["0x<TideBoxes>"], "fromBlock": 26692548, "fromDay": 20813 }
// perUnit: the pool's shares (in wei) in one value unit of the asset. fromBlock: no later than the Tide Pool's first. fromDay: the first UTC day it counts for.
// An entry that is malformed is reported and skipped: what is in that Tide Pool then counts for nobody.
export function parseLpTides(raw, listed, log = () => {}) {
  if (!String(raw || '').trim()) return [];
  let list;
  try {
    list = JSON.parse(raw);
    if (!Array.isArray(list)) throw new Error('expected a list');
  } catch (err) { log(`ignoring POINTS_LP_TIDE: ${err.message}`); return []; }
  const out = [], pools = listed.map(lower);
  for (const e of list) {
    try {
      const address = (k, v = e?.[k]) => { if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(`${k} must be an address`); return lower(v); };
      const whole = (k, lo, hi) => { const v = e?.[k]; if (!Number.isSafeInteger(v) || v < lo || v > hi) throw new Error(`${k} must be a whole number from ${lo} to ${hi}`); return v; };
      const many = (k) => { const v = e?.[k] ?? []; if (!Array.isArray(v)) throw new Error(`${k} must be a list of addresses`); return v.map((a) => address(k, a)); };
      if (!/^[1-9]\d{0,30}$/.test(String(e?.perUnit ?? ''))) throw new Error('perUnit must be a whole number, as text');
      const t = {
        tide: address('tide'), asset: whole('asset', 1, 4), pool: address('pool'), wrapper: address('wrapper'), perUnit: String(e.perUnit),
        exitBoxes: many('exitBoxes'), uncounted: many('uncounted'), fromBlock: whole('fromBlock', 1, 1e9), fromDay: whole('fromDay', 1, 1e6),
      };
      if (!pools.includes(t.pool)) throw new Error(`${t.pool} is not a pool of the campaign`);
      if (out.some((x) => x.tide === t.tide)) throw new Error('the Tide Pool is listed twice');
      out.push(t);
    } catch (err) { log(`ignoring a POINTS_LP_TIDE entry: ${err.message}`); }
  }
  return out;
}

// What a block says about the asset: the deposits it took in (by key), its exits, who its tips go to, and the asset's pool and shares after it.
const U64 = (1n << 64n) - 1n, ADDRESS = (1n << 160n) - 1n;
function blockRow({ publicValues, lists }, asset) {
  const d = lists.deposits.slice(2), x = lists.exits.slice(2), word = (i) => BigInt(`0x${publicValues.slice(2 + 64 * i, 2 + 64 * (i + 1))}`);
  if (d.length % 256 || x.length % 192 || d.length / 256 !== lists.refunds.length) throw new Error('Published: lists of unexpected length');
  const keys = [], exits = [];
  lists.refunds.forEach((refund, i) => {
    const record = d.slice(256 * i, 256 * (i + 1));
    if (Number(BigInt(`0x${record.slice(0, 64)}`)) === asset) keys.push(keccak256(`0x${record}${refund.slice(2).toLowerCase().padStart(64, '0')}`));
  });
  for (let i = 0; i < x.length; i += 192) {
    if (Number(BigInt(`0x${x.slice(i, i + 64)}`)) === asset) exits.push({ units: String(BigInt(`0x${x.slice(i + 64, i + 128)}`)), to: `0x${x.slice(i + 152, i + 192)}`.toLowerCase() });
  }
  const pair = word(13 + ((asset - 1) >> 1)) >> (asset % 2 ? 128n : 0n);          // words 13 and 14: two assets a word, each its pool and shares; word 12: who the tips go to
  return { kind: 'block', keys, exits, tipTo: `0x${((word(12) >> 64n) & ADDRESS).toString(16).padStart(40, '0')}`, pool: String((pair >> 64n) & U64), shares: String(pair & U64) };
}

// What is kept of one of TIDE_EVENTS' logs, or null when it says nothing about the asset.
export function tideRow({ address, eventName, args }, t) {
  const from = lower(address);
  if (eventName === 'Settled') return t.exitBoxes.includes(from) ? { kind: 'paid', box: lower(args.box), to: lower(args.recipient) } : null;
  if (from !== t.tide) return null;
  if (eventName === 'Published') return blockRow(args, t.asset);
  if (Number(BigInt(args.asset)) !== t.asset) return null;
  if (eventName === 'Deposited') return { kind: 'deposit', key: depositKey(args), shares: String(args.shares), amount: String(args.amount), to: lower(args.refund), from: lower(args.from) };
  if (eventName === 'Reclaimed') return { kind: 'reclaim', to: lower(args.to), amount: String(args.amount) };
  return null;
}

// Every row [{ ts, kind, … }], in the order the logs were made -> what is counted for whom, in units: `opening`, each account's count from what happened before
// `since`, and `moves`, [{ ts, address, units }], what changed from then on (not in time order: a box's payout is dated when it was made). Also what the pool and
// the deposits waiting to be taken in come to, to hold against the pool's own books. Throws when the rows are missing one.
export function replayTide(rows, t, since = 0) {
  const paid = new Map();                                                         // an exit box -> what it paid out, oldest first
  rows.forEach((r, i) => { if (r.kind === 'paid') paid.set(r.box, [...(paid.get(r.box) ?? []), { i, ts: r.ts, to: r.to }]); });
  const pending = new Map(), counts = new Map(), opening = new Map(), moves = [];
  let pool = 0n, shares = 0n, waiting = 0n;
  const move = (ts, address, units) => {
    if (units === 0n || address === null) return;
    if (ts < since) opening.set(address, (opening.get(address) ?? 0n) + units); else moves.push({ ts, address, units });
  };
  // A reclaim names a refund address and an amount, not a deposit. It is taken off a counted one first; a later block or deposit that shows which
  // one it was puts that right.
  const alike = (d, gone) => [...pending.values()].filter((x) => x !== d && x.gone === gone && x.to === d.to && x.amount === d.amount);
  const pick = (list) => list.find((x) => x.who !== null) ?? list[0];
  const mark = (ts, d, gone) => { d.gone = gone; move(ts, d.who, gone ? -d.amount : d.amount); };
  rows.forEach((r, i) => {
    if (r.kind === 'deposit') {
      const amount = BigInt(r.amount), who = t.uncounted.includes(r.from) ? null : r.to;
      const was = pending.get(r.key);
      if (was && !was.gone) {                                                   // made again, so it had gone back
        const other = pick(alike(was, true));
        if (!other) throw new Error(`a deposit of ${r.to} was made again that was never seen leaving`);
        mark(r.ts, other, false); mark(r.ts, was, true);
      }
      pending.set(r.key, { amount, shares: BigInt(r.shares), to: r.to, who, gone: false });
      waiting += amount; move(r.ts, who, amount);
    } else if (r.kind === 'reclaim') {
      const amount = BigInt(r.amount), d = pick([...pending.values()].filter((x) => !x.gone && x.to === r.to && x.amount === amount));
      if (!d) throw new Error(`a deposit of ${r.to} was reclaimed that was never seen being made`);
      waiting -= amount; mark(r.ts, d, true);
    } else if (r.kind === 'block') {
      const exits = r.exits.filter((x) => x.to !== r.tipTo), tip = sum(r.exits.filter((x) => x.to === r.tipTo).map((x) => BigInt(x.units)));
      const payers = BigInt(r.keys.length + exits.length), part = payers ? tip / payers : 0n;
      for (const key of r.keys) {
        const d = pending.get(key);
        if (!d) throw new Error(`a block took in a deposit (${key}) that was never seen being made`);
        if (d.gone) {                                                           // it had not gone back: one like it had
          const other = pick(alike(d, false));
          if (!other) throw new Error(`a block took in a deposit (${key}) that had gone back`);
          mark(r.ts, other, true); mark(r.ts, d, false);
        }
        const taken = takenUnits(d.shares, d.amount, pool, shares, t.asset), kept = taken > part ? taken - part : 0n;
        pending.delete(key); waiting -= d.amount;
        if (d.who !== null) { counts.set(d.who, (counts.get(d.who) ?? 0n) + kept); move(r.ts, d.who, kept - d.amount); }
      }
      for (const x of exits) {
        const out = paid.get(x.to)?.find((p) => p.i > i), who = out?.to ?? x.to;  // the box's first payout after this block: it pays out all it holds
        const had = counts.get(who) ?? 0n, units = BigInt(x.units), off = units + part < had ? units + part : had, sent = off < units ? off : units;
        if (off > 0n) { counts.set(who, had - off); move(out?.ts ?? r.ts, who, -sent); move(r.ts, who, sent - off); }   // the tip has gone already
      }
      pool = BigInt(r.pool); shares = BigInt(r.shares);
      const all = sum(counts.values());
      if (all > pool) for (const [who, had] of counts) { const now = (had * pool) / all; counts.set(who, now); move(r.ts, who, now - had); }
    }
  });
  return { opening, moves, pool, waiting };
}

// The same as transfers of the campaign pool's shares, for the day [start, end): what stood when it began, one transfer an account, then the day's changes.
export function tideTransfers(rows, t, start, end) {
  const { opening, moves } = replayTide(rows, t, start), perUnit = BigInt(t.perUnit);
  const transfer = (ts, address, units) => (units > 0n ? { ts, from: t.wrapper, to: address, value: units * perUnit } : { ts, from: address, to: t.wrapper, value: -units * perUnit });
  return [
    ...[...opening].filter(([, units]) => units !== 0n).map(([address, units]) => transfer(start - 1, address, units)),
    ...moves.filter((m) => m.ts < end).sort((a, b) => a.ts - b.ts).map((m) => transfer(m.ts, m.address, m.units)),
  ];
}

// What each account is counted for now, in units, and whether the rows agree with the chain's own books at the block they were read to (`books`: what the Tide
// Pool says is in its notes and in waiting deposits, and the campaign pool's shares the wrapper holds, which is never less than what is counted).
export function tideCounts(rows, t) {
  const { opening, pool, waiting } = replayTide(rows, t, Infinity);
  return { counts: new Map([...opening].filter(([, units]) => units > 0n)), pool, waiting, counted: sum(opening.values()) };
}
export function tideAgrees(rows, t, books) {
  try {
    const c = tideCounts(rows, t);
    return c.pool === books.inChain && c.waiting === books.pendingIn && c.counted * BigInt(t.perUnit) <= books.wrapped;
  } catch { return false; }
}
