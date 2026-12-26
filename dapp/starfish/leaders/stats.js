// STARFISH leaders page: the pure part. Decoding the seats contract's and the chain's logs, the landing record per leader, the slot clock,
// the odds calculator and the exact calls to join. No network, no DOM: tests/starfish-leaders-stats.test.mjs runs it on fixture logs.
//
// Where each fact comes from:
//   TacitSeatsV2 (contracts/starfish/src/TacitSeatsV2.sol): seats, draw, epoch, leader, seatAt, seatsOf, SEAT, SLOT_BLOCKS, HOUSE_SEATS, events Joined / Left / Endpoint.
//   TacitBlocksV2 (contracts/starfish/src/TacitBlocksV2.sol): event Landed(uint256 indexed height, bytes32 state, bytes32 noteRoot, address indexed by, bytes32 words),
//   where `by` is the address that sent the landing transaction.

// The seats contract's constants that are fixed in its code (not set at deployment): EPOCH_SLOTS, EXIT_DELAY.
export const EPOCH_SLOTS = 16;
export const EXIT_DELAY_S = 7 * 24 * 3600;
export const BLOCK_S = 12;                 // an Ethereum slot; Ethereum's block time since the Merge (a missed slot makes one gap longer, so a time shown from a block count is an estimate)
export const WINDOW_S = 1200;              // TacitBlocksV2.WINDOW: after this long with no landing anyone may land (read from the chain on the page; this is the deployed value)

export const TOPIC = {
  Landed: '0x6b81a6ace4698ebd504b19c51c29db008487debb3ffbbd02be075388d6289742',    // Landed(uint256,bytes32,bytes32,address,bytes32)
  Joined: '0x16a5410c80ce4d4082839ea17ff9fae01b3924da3e586c0e4ba3cdb1c9f7dae2',    // Joined(address,uint256,uint256)
  Left: '0xdde751a6ec06453df2ed25ab31f823de9a976c209f2989f55803412a97a5a6e8',      // Left(address,uint256,address,uint256,uint256)
  Endpoint: '0xcb1b5418e79a2e19c37a9da6e317f71dd1933707ea65344a0b3fb0b219ceec5b',  // Endpoint(address,string)
};

// 4-byte selectors (cast sig)
export const SEL = {
  seats: '0x9c5655d6', draw: '0x0eecae21', epoch: '0x900cf0cf', leader: '0x40eedabb', house: '0xff9b3acf', SEAT: '0xd1b17078', SLOT_BLOCKS: '0xd4005c4a',
  HOUSE_SEATS: '0xd856cd32', stakeToken: '0x51ed6a30', houseGoneFrom: '0x74042823', proposedHouse: '0xe38ace85', seatsOf: '0x75d8c31f', tacSeatsOf: '0x303b0497',
  leaving: '0x330c774e', leavingSwitched: '0x946cdf4e', seatAt: '0x2900353e', leaderAt: '0x064a40ee', seedOf: '0x82829f74', approve: '0x095ea7b3', join: '0xb688a363',
  announce: '0xea0a5237', leave: '0x67dfd4c9', claim: '0x4e71d92d', balanceOf: '0x70a08231', allowance: '0xdd62ed3e', symbol: '0x95d89b41',
};

// ---- hex helpers
const strip = (h) => String(h).replace(/^0x/, '');
export const word = (n) => BigInt(n).toString(16).padStart(64, '0');
export const addrWord = (a) => strip(a).toLowerCase().padStart(64, '0');
export const hexNum = (h) => (h == null ? null : Number(BigInt(h)));
export const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(String(s || '').trim());
export const topicAddress = (t) => '0x' + strip(t).slice(24).toLowerCase();
export const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
export const call = (sel, ...args) => sel + args.map((a) => (typeof a === 'boolean' ? word(a ? 1 : 0) : typeof a === 'string' ? addrWord(a) : word(a))).join('');

// words of a returned value
export const wordsOf = (hex) => { const s = strip(hex); const out = []; for (let i = 0; i + 64 <= s.length; i += 64) out.push(BigInt('0x' + s.slice(i, i + 64))); return out; };
export const asAddress = (hex) => '0x' + strip(hex).slice(24, 64).toLowerCase();
export const ZERO = '0x0000000000000000000000000000000000000000';

// ---- logs
// A Landed log → { height, by, block, time (seconds, or null while unknown), tx }. A node that does not send blockTimestamp leaves `time` null; the page asks for the block then.
export function parseLanded(log) {
  if (!log || strip(log.topics?.[0] || '') !== strip(TOPIC.Landed) || log.topics.length < 3) return null;
  const t = log.blockTimestamp != null ? Number(BigInt(log.blockTimestamp)) : null;
  return { height: Number(BigInt(log.topics[1])), by: topicAddress(log.topics[2]), block: Number(BigInt(log.blockNumber)), time: t, tx: log.transactionHash };
}
// Joined(address indexed who, uint256 seat, uint256 epoch): the seat counts from `epoch`
export function parseJoined(log) {
  const w = wordsOf(log.data);
  return { kind: 'join', who: topicAddress(log.topics[1]), seat: Number(w[0]), epoch: Number(w[1]), block: Number(BigInt(log.blockNumber)), tx: log.transactionHash };
}
// Left(address indexed who, uint256 seat, address moved, uint256 epoch, uint256 until)
export function parseLeft(log) {
  const w = wordsOf(log.data);
  return { kind: 'leave', who: topicAddress(log.topics[1]), seat: Number(w[0]), moved: asAddress('0x' + word(w[1])), epoch: Number(w[2]), until: Number(w[3]), block: Number(BigInt(log.blockNumber)), tx: log.transactionHash };
}
// Endpoint(address indexed who, string url): data is (offset, length, bytes)
export function parseEndpoint(log) {
  const s = strip(log.data);
  const len = Number(BigInt('0x' + s.slice(64, 128)));
  const bytes = s.slice(128, 128 + len * 2);
  let url = '';
  try { url = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes.match(/../g) || [], (h) => parseInt(h, 16))); } catch { url = ''; }
  return { who: topicAddress(log.topics[1]), url, block: Number(BigInt(log.blockNumber)), logIndex: Number(BigInt(log.logIndex || 0)) };
}
// the latest announced endpoint of each address; only an https URL or a localhost one is shown as a link (the page never calls it)
export function latestEndpoints(parsed) {
  const by = new Map();
  for (const e of [...parsed].sort((a, b) => a.block - b.block || a.logIndex - b.logIndex)) by.set(e.who, e.url);
  return by;
}
export const safeUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' || (x.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(x.hostname)) ? x.href : null; } catch { return null; } };

// ---- the landing record
const DAY = 86400;
export const median = (xs) => { const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
// blocks landed per hour over the last `hours` hours (24 by default); null while no landing has a time
export function landingRate(landings, now, hours = 24) {
  const timed = landings.filter((l) => l.time != null);
  if (!timed.length) return null;
  return timed.filter((l) => l.time > now - hours * 3600).length / hours;
}
// the newest `n` landings, newest first, each with the seconds since the landing before it (null when either time is unknown)
export function recentLandings(landings, n = 8) {
  const list = [...landings].sort((a, b) => a.height - b.height);
  return list.slice(-n).map((l, i, a) => {
    const prev = i > 0 ? a[i - 1] : list[list.length - a.length - 1];
    return { ...l, since: prev && prev.time != null && l.time != null ? Math.max(0, l.time - prev.time) : null };
  }).reverse();
}
// landings: [{ height, by, time }] in any order, `now` in seconds. Counts per leader over 24 h, 7 d and all time; the last landing; the share of all landings;
// the average and the longest gap between landings (all time and over the last 7 days); the landings that have no time yet are counted but not placed in a window.
export function landingRecord(landings, now) {
  const list = [...landings].sort((a, b) => a.height - b.height);
  const per = new Map();
  const rowOf = (a) => { let r = per.get(a); if (!r) per.set(a, (r = { by: a, d1: 0, d7: 0, all: 0, last: null, lastHeight: null })); return r; };
  for (const l of list) {
    const r = rowOf(l.by);
    r.all++;
    if (l.time != null) {
      if (l.time > now - DAY) r.d1++;
      if (l.time > now - 7 * DAY) r.d7++;
      if (r.last == null || l.time >= r.last) { r.last = l.time; r.lastHeight = l.height; }
    }
  }
  const total = list.length;
  const rows = [...per.values()].sort((a, b) => b.all - a.all || (a.by < b.by ? -1 : 1)).map((r) => ({ ...r, share: total ? r.all / total : 0 }));
  const gaps = (xs) => { const t = xs.filter((l) => l.time != null).map((l) => l.time); const g = []; for (let i = 1; i < t.length; i++) g.push(t[i] - t[i - 1]); return g; };
  const stat = (g) => (g.length ? { avg: g.reduce((a, b) => a + b, 0) / g.length, med: median(g), max: Math.max(...g), n: g.length } : null);
  const d7 = list.filter((l) => l.time != null && l.time > now - 7 * DAY);
  return {
    total, rows,
    d1: list.filter((l) => l.time != null && l.time > now - DAY).length, d7: d7.length,
    gapAll: stat(gaps(list)), gap7: stat(gaps(d7)),
    last: list.length ? list[list.length - 1] : null,
  };
}
// Blocks landed per day by leader over the last `days` days (UTC days, the last bucket is today so far). → { days: [{ start, counts: Map(addr → n), total }], max }
export function dailyByLeader(landings, now, days = 7) {
  const today = Math.floor(now / DAY) * DAY;
  const out = Array.from({ length: days }, (_, i) => ({ start: today - (days - 1 - i) * DAY, counts: new Map(), total: 0 }));
  for (const l of landings) {
    if (l.time == null) continue;
    const i = days - 1 - Math.floor((today - Math.floor(l.time / DAY) * DAY) / DAY);
    if (i < 0 || i >= days) continue;
    out[i].counts.set(l.by, (out[i].counts.get(l.by) || 0) + 1); out[i].total++;
  }
  return { days: out, max: Math.max(1, ...out.map((d) => d.total)) };
}

// ---- seats and the slot clock
// Where the head is in the slot and the epoch: blocks left and an estimate of the seconds (12 per block).
export function slotClock(head, slotBlocks, epochSlots = EPOCH_SLOTS) {
  const slotLen = slotBlocks, epochLen = slotBlocks * epochSlots;
  const slot = Math.floor(head / slotLen), epoch = Math.floor(head / epochLen);
  const slotLeft = (slot + 1) * slotLen - head, epochLeft = (epoch + 1) * epochLen - head;
  return { slot, epoch, slotLeft, epochLeft, slotLeftS: slotLeft * BLOCK_S, epochLeftS: epochLeft * BLOCK_S, slotInEpoch: slot - epoch * epochSlots, epochStart: epoch * epochLen };
}
// The seats that take effect from the next epoch: joins and leaves made in this one carry `epoch` = this epoch + 1 (TacitSeatsV2: Joined / Left).
export function nextEpochChange(events, epoch) {
  let joins = 0, leaves = 0;
  for (const e of events) { if (e.epoch !== epoch + 1) continue; if (e.kind === 'join') joins++; else leaves++; }
  return { joins, leaves, net: joins - leaves };
}
// slots per day for a slot of `slotBlocks` Ethereum blocks
export const slotsPerDay = (slotBlocks) => DAY / (slotBlocks * BLOCK_S);

// The odds calculator. TacitSeatsV2.leaderAt: slot s of an epoch is led by seat `hash(seed, s) % n`, n = the house's standing seats + the TAC seats, so every seat in the
// draw leads each slot with the same chance and k more seats hold k / (n + k) of the slots. `draw` is the draw's size now (draw()), with nothing else changing.
export function odds({ k, draw, slotBlocks }) {
  if (!Number.isInteger(k) || k < 1 || !(draw >= 0)) return null;
  const share = k / (draw + k);
  const perDay = slotsPerDay(slotBlocks);
  return { share, slotsPerDay: perDay, expectedSlotsPerDay: perDay * share, oneIn: (draw + k) / k };
}
// TAC (as a decimal string like "2500" or "2,500.5") → whole seats, given SEAT in base units and the token's decimals
export function seatsForAmount(text, seat, decimals = 18) {
  const t = String(text || '').trim().replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [i, f = ''] = t.split('.');
  const units = BigInt(i) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
  if (seat <= 0n) return null;
  return { seats: Number(units / seat), rest: units % seat };
}
export const fmtUnits = (v, decimals = 18, max = 4) => {
  const n = BigInt(v), base = 10n ** BigInt(decimals), i = n / base;
  let f = (n % base).toString().padStart(decimals, '0').slice(0, max).replace(/0+$/, '');
  return i.toLocaleString('en-US') + (f ? '.' + f : '');
};

// ---- the join calls (no wallet: the page only builds text for the person to run)
export function joinCalls({ seats, token, seat, url }) {
  const approve = '0x095ea7b3' + addrWord(seats) + word(seat);
  const join = '0xb688a363';
  let announce = null;
  if (url != null && url !== '') {
    const b = new TextEncoder().encode(url);
    const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    announce = '0xea0a5237' + word(0x20) + word(b.length) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');
  }
  const q = (s) => `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`;
  const turn = '0x8b299903';
  return {
    approve, join, announce, turn,
    cast: {
      approve: `cast send ${token} "approve(address,uint256)" ${seats} ${seat} --rpc-url $ETH_RPC --private-key $KEY`,
      join: `cast send ${seats} "join()" --rpc-url $ETH_RPC --private-key $KEY`,
      announce: url ? `cast send ${seats} "announce(string)" ${q(url)} --rpc-url $ETH_RPC --private-key $KEY` : null,
      leave: (i) => `cast send ${seats} "leave(uint256)" ${i} --rpc-url $ETH_RPC --private-key $KEY`,
      claim: `cast send ${seats} "claim()" --rpc-url $ETH_RPC --private-key $KEY`,
      turn: `cast send ${seats} "turn()" --rpc-url $ETH_RPC --private-key $KEY`,
    },
  };
}

// ---- time words
export function ageWords(s) {
  s = Math.max(0, Math.round(s));
  if (s < 90) return s + ' s';
  if (s < 5400) return Math.round(s / 60) + ' min';
  if (s < 2 * DAY) return (s / 3600).toFixed(s < 36000 ? 1 : 0).replace(/\.0$/, '') + ' h';
  return (s / DAY).toFixed(1).replace(/\.0$/, '') + ' d';
}
export function countdown(s) {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(x).padStart(2, '0');
}
