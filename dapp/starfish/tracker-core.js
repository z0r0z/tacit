// STARFISH tracker, pure parts: decode the chain's events into the block strip and totals, and the status words the page shows.
// No DOM, no network: dapp/starfish/tracker.js reads and draws, tests/starfish-tracker.test.mjs runs this under node.
// Names and layouts follow contracts/starfish/src/TacitBlocksV2.sol (events Landed and Published, the 18 public words, the
// deposit record of 128 bytes and the exit record of 96).

export const UNIT = 10n ** 10n;                 // one value unit, in base units (TacitBlocksV2.UNIT)
export const ASSETS = ['ETH', 'TAC', 'DAI', 'wstETH'];   // asset ids 1..4 (ETH_ASSET .. WSTETH_ASSET)
export const VIRTUAL = [10n ** 5n, 10n ** 8n, 10n ** 8n, 10n ** 5n];   // TacitBlocksV2._virtual, in units
const DEPOSIT_LEN = 128, EXIT_LEN = 96, LEAF_LEN = 32;
const U64_MAX = (1n << 64n) - 1n;

// event topics and selectors (keccak256 of the signatures in TacitBlocksV2.sol; the test recomputes them from the source)
export const TOPIC = {
  Landed: '0x6b81a6ace4698ebd504b19c51c29db008487debb3ffbbd02be075388d6289742',
  Published: '0x48e8ae899223da1e5ce9475cb52ee864ebe68cc2f92e86ed0c97fe7af17be6e4',
  Skipped: '0x45b5167e85d98e24c674fe17a32d517f5e4bc2199748fa529e050a4e739792a9',
  ExodusBegun: '0xa55aa185aa91a70206a729e4ba97d5b1f99b89278fc48efe28105510050413bd',
};
export const SIG = {
  height: '0x0ef26743', lastLanded: '0x2fb9bbfd', queued: '0x16049ddf', queueDone: '0x67e41467', disabled: '0xee070805', frozen: '0x054f7d9c',
  successor: '0x6ff968c3', caps: '0x18e22d98', pools: '0xb5217bb4', inChain: '0x72245946', WINDOW: '0xa53e5412', VERIFIER_COUNT: '0x38076f61',
  verifierAt: '0x09a743c3', pendingIn: '0x8e9f8087', balanceOf: '0x70a08231', tacToken: '0x60a0d00d', dropping: '0xdf938324', dropAt: '0x60218c1f', FORCE_DELAY: '0xfbdc9a29',
};

// ---- hex and ABI helpers
const strip = (h) => String(h).replace(/^0x/, '');
export const word = (n) => BigInt(n).toString(16).padStart(64, '0');
export const callData = (sig, ...args) => sig + args.map((a) => (typeof a === 'string' ? strip(a).padStart(64, '0') : word(a))).join('');
const num = (hex) => BigInt('0x' + (strip(hex) || '0'));
const wordAt = (hex, i) => strip(hex).slice(i * 64, i * 64 + 64);
export const asNumber = (n) => { if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('number too large'); return Number(n); };
// a log's blockNumber is a hex string from a node (a number in a test): always a number here, so it can be asked for again (`eth_getBlockByNumber`) and used as a key
const blockNum = (b) => asNumber(BigInt(b));

function readBytes(hex, at) {          // `at` in bytes, from the start of `hex`: length word then the bytes
  const s = strip(hex), len = asNumber(BigInt('0x' + s.slice(at * 2, at * 2 + 64)));
  if (at * 2 + 64 + len * 2 > s.length) throw new Error('abi: bytes out of range');
  return s.slice(at * 2 + 64, at * 2 + 64 + len * 2);
}
function readWords(hex, at) {          // bytes32[] / address[] at `at`
  const s = strip(hex), n = asNumber(BigInt('0x' + s.slice(at * 2, at * 2 + 64))), out = [];
  if (at * 2 + 64 + n * 64 > s.length) throw new Error('abi: array out of range');
  for (let i = 0; i < n; i++) out.push(s.slice(at * 2 + 64 + i * 64, at * 2 + 128 + i * 64));
  return out;
}

// Published(uint256 indexed height, bytes publicValues, Lists lists): data = head(2 offsets) then both dynamic values.
export function decodePublished(log) {
  const d = strip(log.data), height = asNumber(num(log.topics[1]));
  const pvAt = asNumber(num(wordAt(d, 0))), listsAt = asNumber(num(wordAt(d, 1)));
  const publicValues = readBytes(d, pvAt);
  const off = (i) => listsAt + asNumber(num(wordAt(d.slice(listsAt * 2), i)));
  const lists = {
    leaves: readBytes(d, off(0)), memos: readBytes(d, off(1)), nullifiers: readWords(d, off(2)), anchors: readWords(d, off(3)),
    deposits: readBytes(d, off(4)), exits: readBytes(d, off(5)), refunds: readWords(d, off(6)),
    migrations: readBytes(d, off(7)), migrationTotals: readBytes(d, off(8)),
  };
  return { height, publicValues, lists, counts: countsOf(lists), volume: volumeOf(lists), outs: exitsOf(lists), tx: log.transactionHash, block: blockNum(log.blockNumber) };
}

// What a block's lists count, so the lists themselves (memos, openings) can be dropped once read.
export const countsOf = (lists) => ({ spends: spendsOf(lists), notes: lists.leaves.length / 2 / LEAF_LEN, deposits: lists.deposits.length / 2 / DEPOSIT_LEN, exits: lists.exits.length / 2 / EXIT_LEN });
export const compact = (p) => ({ height: p.height, publicValues: p.publicValues, counts: p.counts || countsOf(p.lists), volume: p.volume || volumeOf(p.lists), outs: p.outs || (p.lists ? exitsOf(p.lists) : null), tx: p.tx, block: p.block });

// A block's exit records, each with its recipient: [{ asset (0..3), amount (value units), to (lowercase address) }]. The leader that lands a block takes its
// fee as an exit record paid to its own landing address (Landed.by), so blockRow tells those apart from the exits users make.
export function exitsOf(lists) {
  const s = strip(lists.exits || ''), out = [];
  for (let i = 0; (i + 1) * EXIT_LEN * 2 <= s.length; i++) {
    const at = i * EXIT_LEN * 2, asset = BigInt('0x' + s.slice(at, at + 64)) - 1n;
    if (asset >= 0n && asset < BigInt(ASSETS.length)) out.push({ asset: Number(asset), amount: BigInt('0x' + s.slice(at + 64, at + 128)), to: '0x' + s.slice(at + 128 + 24, at + 192).toLowerCase() });
  }
  return out;
}

// What a block's deposit records (asset, shares, body, amount: 32 bytes each) and exit records (asset, amount, address) carry, per asset, in value units
// (bigint, ETH TAC DAI wstETH in ASSETS order). A record that names an asset outside 1..4 is left out, as the chain would not hold it.
export function volumeOf(lists) {
  const v = { in: ASSETS.map(() => 0n), out: ASSETS.map(() => 0n) };
  const add = (hex, len, amountAt, into) => {
    const s = strip(hex || '');
    for (let i = 0; (i + 1) * len * 2 <= s.length; i++) {
      const at = i * len * 2, asset = BigInt('0x' + s.slice(at, at + 64)) - 1n;
      if (asset >= 0n && asset < BigInt(ASSETS.length)) into[Number(asset)] += BigInt('0x' + s.slice(at + amountAt * 2, at + amountAt * 2 + 64));
    }
  };
  add(lists.deposits, DEPOSIT_LEN, 96, v.in); add(lists.exits, EXIT_LEN, 32, v.out);
  return v;
}

// Landed(uint256 indexed height, bytes32 state, bytes32 noteRoot, address indexed by, bytes32 words)
export function decodeLanded(log) {
  const d = strip(log.data);
  return { height: asNumber(num(log.topics[1])), state: '0x' + wordAt(d, 0), noteRoot: '0x' + wordAt(d, 1), by: '0x' + wordAt(log.topics[2], 0).slice(24), words: '0x' + wordAt(d, 2), tx: log.transactionHash, block: blockNum(log.blockNumber) };
}

// The block program's 18 public words (publicValues): done (10), time and skip (12), pools (13, 14).
export function publicWords(publicValues) {
  const s = strip(publicValues);
  if (s.length !== 18 * 64) throw new Error('public values are not 18 words');
  const w = Array.from({ length: 18 }, (_, i) => BigInt('0x' + s.slice(i * 64, i * 64 + 64)));
  return { done: asNumber(w[10]), time: Number(w[12] & U64_MAX), skip: Number(w[12] >> 224n), words: w };
}

// What the page counts as a spend: one nullifier a block publishes is one note a spend consumed. The chain does not publish a spend count
// of its own (a spend's size varies), so this is the unit; change it here if the block program fixes one.
export const spendsOf = (lists) => lists.nullifiers.length;

// One block's row. `prevDone` is the previous block's `done` (queue entries read so far): this block's forced entries are the difference.
export function blockRow(landed, published, prevDone, timestamp, gas = null) {
  const w = publicWords(published.publicValues), c = published.counts || countsOf(published.lists);
  if (!Number.isInteger(c.deposits) || !Number.isInteger(c.exits) || !Number.isInteger(c.notes)) throw new Error('lists are not whole records');
  const v = published.volume || volumeOf(published.lists), outs = published.outs || (published.lists ? exitsOf(published.lists) : null);
  // exit records paid to the block's own lander are its fee, not a user's exit; a record of an asset outside 1..4 stays a user exit, as before
  let exits = c.exits, fees = 0, vol = { in: v.in, out: v.out, fee: ASSETS.map(() => 0n) };
  if (Array.isArray(outs) && landed.by) {
    const by = String(landed.by).toLowerCase(), out = ASSETS.map(() => 0n), fee = ASSETS.map(() => 0n);
    for (const o of outs) { if (o.to === by) { fees++; fee[o.asset] += BigInt(o.amount); } else out[o.asset] += BigInt(o.amount); }
    exits = c.exits - fees; vol = { in: v.in, out, fee };
  }
  return {
    height: landed.height, tx: landed.tx, ethBlock: landed.block, time: timestamp, by: landed.by,
    spends: c.spends, notes: c.notes, deposits: c.deposits, exits, fees, forced: Math.max(0, w.done - prevDone), skipped: w.skip,
    done: w.done, pools: poolsFromWords(w.words), checked: true, gas, vol,
  };
}

// The chain commits sha256(publicValues) in Landed.words: a Published log whose values do not hash to it is not that block.
export async function checkLanding(landed, published, sha256hex) {
  return landed.height === published.height && '0x' + (await sha256hex(published.publicValues)) === landed.words;
}

// A log's own block time, when the node carries `blockTimestamp` on logs (our node does), so the block's header need not be asked for; null when absent.
export const logTime = (log) => (log && log.blockTimestamp != null ? asNumber(BigInt(log.blockTimestamp)) : null);

// A block read from its landing receipt. The chain emits Landed and Published in the landing transaction, so the one receipt carries the lists, the gas the
// landing used and (on our node) the time; a Published log read and a block header read beside it would bring the same bytes again. → { published, gas, time }
// for the block at `height` of `chain`, or null when the receipt holds no Published log of it (the caller reads the Published log then).
export function fromReceipt(receipt, chain, height) {
  if (!receipt || !Array.isArray(receipt.logs)) return null;
  const at = String(chain).toLowerCase(), want = '0x' + word(height);
  const log = receipt.logs.find((l) => String(l.address).toLowerCase() === at && String(l.topics?.[0]).toLowerCase() === TOPIC.Published && String(l.topics?.[1]).toLowerCase() === want);
  if (!log) return null;
  return { published: compact(decodePublished(log)), gas: receipt.gasUsed ? asNumber(BigInt(receipt.gasUsed)) : null, time: logTime(log) };
}

// Multicall3 (the same address on every chain): the chain's whole state at the pinned block is one eth_call, not one call per value.
export const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';
// aggregate3((address target, bool allowFailure, bytes callData)[]), every call allowed to fail, so the caller decides what a failed one means.
export function encodeAggregate3(calls) {
  const bodies = calls.map(({ to, data }) => { const d = strip(data); return strip(to).toLowerCase().padStart(64, '0') + word(1) + word(0x60) + word(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'); });
  let off = calls.length * 32;
  const heads = bodies.map((b) => { const o = word(off); off += b.length / 2; return o; });
  return '0x82ad56cb' + word(0x20) + word(calls.length) + heads.join('') + bodies.join('');
}
// (bool success, bytes returnData)[] → [{ ok, data: '0x…' }], one for each of the `n` calls asked
export function decodeAggregate3(result, n) {
  const s = strip(result), at = (i) => asNumber(num(wordAt(s, i)));
  const arr = at(0) / 32;
  if (at(arr) !== n) throw new Error('multicall: answer count');
  return Array.from({ length: n }, (_, i) => {
    const e = arr + 1 + at(arr + 1 + i) / 32, b = e + at(e + 1) / 32, len = at(b);
    if (s.length < (b + 1) * 64 + len * 2) throw new Error('multicall: answer out of range');
    return { ok: at(e) === 1, data: '0x' + s.slice((b + 1) * 64, (b + 1) * 64 + len * 2) };
  });
}

export function poolsFromWords(w) {      // words 13 and 14: two assets a word, pool and shares u64 each, the first asset in the top half
  const out = [];
  for (let a = 0; a < 4; a++) {
    const v = w[13 + (a >> 1)] >> (a % 2 === 0 ? 128n : 0n);
    out.push({ pool: (v >> 64n) & U64_MAX, shares: v & U64_MAX });
  }
  return out;
}

export function foldBlocks(landedList, publishedByHeight, times, sha256hex, gasByTx = new Map()) {
  // rows ascending by height; every row's forced count needs the previous block's `done`.
  // A landing's gas is its transaction's gasUsed; a transaction that lands more than one block has no gas of one block's, so those rows carry none.
  const perTx = new Map(); for (const l of landedList) perTx.set(l.tx, (perTx.get(l.tx) || 0) + 1);
  return (async () => {
    const rows = []; let prev = 0;
    for (const l of [...landedList].sort((a, b) => a.height - b.height)) {
      const p = publishedByHeight.get(l.height);
      if (!p) { rows.push({ height: l.height, tx: l.tx, ethBlock: l.block, time: times.get(l.block) ?? null, by: l.by, missing: true }); continue; }
      if (!(await checkLanding(l, p, sha256hex))) { rows.push({ height: l.height, tx: l.tx, ethBlock: l.block, time: times.get(l.block) ?? null, by: l.by, mismatch: true }); continue; }
      const r = blockRow(l, p, prev, times.get(l.block) ?? null, perTx.get(l.tx) === 1 ? gasByTx.get(l.tx) ?? null : null); prev = r.done; rows.push(r);
    }
    return rows;
  })();
}

export function totals(rows) {
  const t = { blocks: rows.length, spends: 0, notes: 0, deposits: 0, exits: 0, fees: 0, forced: 0, unread: 0 };
  for (const r of rows) {
    if (r.missing || r.mismatch) { t.unread++; continue; }
    t.spends += r.spends; t.notes += r.notes; t.deposits += r.deposits; t.exits += r.exits; t.fees += r.fees || 0; t.forced += r.forced;
  }
  return t;
}

// The deposit count the card beside the tracker shows ("Anonymity set N deposits"), from the blocks this page has read from Ethereum and checked against the chain's own
// commitments. The tracker writes it on its element as `data-deposits` only when its picture holds every landed block, none flagged: '' while a block is still unread or
// flagged, for the picture kept from an earlier visit (not yet checked against the chain) and for demo data. The card reads it back with `depositsRead` and so downloads no block
// lists from the node to count the same deposits again (about 0.9 MB on a first visit, and more with every block).
// Where a landing scan starts. The node that answers a log read can be behind the one that gave the newest block, and says nothing of what it has not seen: so the last
// `back` blocks are read again each time, and a height missing between two landings is looked for from the landing before it.
export function scanFrom(landed, scanned, start, back = 64) {
  let from = scanned + 1 - back, low = Infinity, high = 0;
  for (const h of landed.keys()) { if (h < low) low = h; if (h > high) high = h; }
  if (high) { let h = low; while (landed.has(h + 1)) h++; if (h < high) from = Math.min(from, landed.get(h).block); }
  return Math.max(start, from);
}
export function depositsAnnounced(d) {
  if (!d || d.notLive || d.demo || d.syncing || d.indexing || !d.totals) return '';
  const h = d.height, t = d.totals;
  return Number.isSafeInteger(h) && h > 0 && t.unread === 0 && t.blocks >= h && Number.isSafeInteger(t.deposits) && t.deposits >= 0 ? String(t.deposits) : '';
}
export function depositsRead(ds) {      // { height, count } from the tracker element's dataset, or null when it holds no count
  const w = (x) => (/^\d{1,15}$/.test(String(x ?? '')) ? Number(x) : null), height = w(ds && ds.height), count = w(ds && ds.deposits);
  return height > 0 && count != null ? { height, count } : null;
}

// Brings `root`'s children to those of `next` (an element holding the new picture, built apart) and touches only what differs: a child whose markup is already what is drawn stays,
// the same element, so a focused link, a selected address, a tooltip or a scrolled strip inside it survives a read that found nothing new, an entrance animation plays only for what
// is new, and nothing is laid out again; a child that changed is replaced whole, and extra children are dropped. It takes the two elements and uses no global. Returns how many
// children it replaced, added or removed.
export function patchChildren(root, next) {
  const cur = Array.from(root.children), nxt = Array.from(next.children);
  let n = 0;
  nxt.forEach((c, i) => {
    if (!cur[i]) { root.append(c); n++; }
    else if (cur[i].outerHTML !== c.outerHTML) { cur[i].replaceWith(c); n++; }
  });
  for (const c of cur.slice(nxt.length)) { c.remove(); n++; }
  return n;
}

// ---- block statistics: what the stats panel shows, all of it from the chain's own data
const fin = (x) => { if (x == null || x === '') return null; const n = Number(x); return Number.isFinite(n) ? n : null; };   // a number, or null for anything missing or not one
const big = (x) => { try { return BigInt(x); } catch { return 0n; } };
const sumBig = (a) => a.reduce((t, x) => t + big(x), 0n);
// The median time between blocks is read over the most recent landings (this many gaps), so the figure follows how the chain runs now.
export const GAP_WINDOW = 5;
export function median(xs) {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b), n = v.length;
  return n === 0 ? null : n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
}
// rows: foldBlocks' output (any mix). Blocks whose lists were not read, or do not match their landing, count only as `unread`.
// Times between blocks are taken between the landings of consecutive heights that both carry a time; gas is the landing transaction's gasUsed and gas
// per spend is the total gas of the landings that carry it over the total spends of those same blocks. Whatever a statistic needs and the rows lack is null.
export function statsOf(rows) {
  const all = (rows || []).filter(Boolean), read = all.filter((r) => !r.missing && !r.mismatch), blocks = read.length;
  const s = { blocks, unread: all.length - blocks, spends: 0, deposits: 0, exits: 0, fees: 0, forced: 0 };
  let spendsMax = null;
  for (const r of read) {
    const sp = fin(r.spends) ?? 0;
    s.spends += sp; s.deposits += fin(r.deposits) ?? 0; s.exits += fin(r.exits) ?? 0; s.fees += fin(r.fees) ?? 0; s.forced += fin(r.forced) ?? 0;
    spendsMax = spendsMax == null || sp > spendsMax ? sp : spendsMax;
  }
  Object.assign(s, { spendsAvg: blocks ? s.spends / blocks : null, spendsMax, depositsAvg: blocks ? s.deposits / blocks : null, exitsAvg: blocks ? s.exits / blocks : null });
  const timed = all.filter((r) => fin(r.height) != null && fin(r.time) != null).sort((a, b) => a.height - b.height), gaps = [];
  for (let i = 1; i < timed.length; i++) {
    const g = timed[i].time - timed[i - 1].time;
    if (timed[i].height === timed[i - 1].height + 1 && g >= 0) gaps.push(g);
  }
  const recent = gaps.slice(-GAP_WINDOW);
  Object.assign(s, { gaps: gaps.length, gapWindow: recent.length, gapMedian: median(recent), gapAvg: gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null });
  const gassed = read.filter((r) => fin(r.gas) != null && fin(r.gas) > 0), gas = gassed.map((r) => fin(r.gas)), gasSpends = gassed.reduce((t, r) => t + (fin(r.spends) ?? 0), 0);
  Object.assign(s, { gasBlocks: gas.length, gasAvg: gas.length ? gas.reduce((a, b) => a + b, 0) / gas.length : null, gasMax: gas.length ? gas.reduce((a, b) => (b > a ? b : a)) : null, gasPerSpend: gas.length && gasSpends ? gas.reduce((a, b) => a + b, 0) / gasSpends : null });
  const vols = read.filter((r) => r.vol && Array.isArray(r.vol.in) && Array.isArray(r.vol.out));
  s.volume = vols.length ? { in: ASSETS.map((_, i) => sumBig(vols.map((r) => r.vol.in[i]))), out: ASSETS.map((_, i) => sumBig(vols.map((r) => r.vol.out[i]))), fee: ASSETS.map((_, i) => sumBig(vols.map((r) => (r.vol.fee ? r.vol.fee[i] : 0n)))) }
    : blocks === 0 ? { in: ASSETS.map(() => 0n), out: ASSETS.map(() => 0n), fee: ASSETS.map(() => 0n) } : null;
  s.lastTime = timed.length ? timed[timed.length - 1].time : null;
  return s;
}

// ---- stats text (pure, so the cases are tested): a duration, a count, a mean
export function durText(sec) {
  if (sec == null || !Number.isFinite(sec)) return '-';
  sec = Math.max(0, Math.round(sec));
  const parts = (a, b, ua, ub) => (b ? `${a}${ua} ${b}${ub}` : `${a}${ua}`);
  if (sec < 60) return sec + 's';
  if (sec < 3600) return parts(Math.floor(sec / 60), sec % 60, 'm', 's');
  if (sec < 172800) return parts(Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), 'h', 'm');
  return parts(Math.floor(sec / 86400), Math.floor((sec % 86400) / 3600), 'd', 'h');
}
export const fmtCount = (n) => (Number.isFinite(Number(n)) ? Math.round(Number(n)).toLocaleString('en-US') : '-');
export const fmtMean = (x) => { const n = fin(x); return n == null ? '-' : (Math.round(n * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 }); };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// The eight tiles. `--` is a number nothing has made yet (no block), `n/a` one that needs more than the blocks there are (or a read not in).
// ctx: height and queue figures from the chain, lastLanded (its time); a tile with `since` is drawn with the age of that time, which the page keeps current.
export function statTiles(s, ctx = {}) {
  const none = s.blocks === 0, DASH = '--', NA = 'n/a';
  const height = fin(ctx.height) ?? 0, last = fin(ctx.lastLanded) ?? s.lastTime;
  const q = fin(ctx.queued), qd = fin(ctx.queueDone), tile = (key, label, value, sub = '', extra = {}) => ({ key, label, value, sub, dim: value === DASH || value === NA, ...extra });
  return [
    tile('blocks', 'blocks landed', fmtCount(Math.max(height, s.blocks)), none || last == null ? '' : 'last block ', { since: none || last == null ? null : last }),
    tile('spends', 'spends', fmtCount(s.spends)),
    tile('deposits', 'deposits', fmtCount(s.deposits)),
    tile('exits', 'exits', fmtCount(s.exits)),
    s.gaps ? tile('gap', s.gaps > GAP_WINDOW ? `median time between blocks, last ${GAP_WINDOW}` : 'median time between blocks', durText(s.gapMedian)) : tile('legs', 'proof legs', '2 of 2', 'hash-based and SP1'),
    tile('gas', 'avg gas of the land tx', s.gasBlocks ? fmtCount(s.gasAvg) : none ? DASH : NA),
    tile('gasSpend', 'avg land-tx gas per spend', s.gasPerSpend != null ? fmtCount(s.gasPerSpend) : none ? DASH : NA),
    tile('proofs', 'proofs verified', none ? DASH : fmtCount(s.blocks * 2)),
  ];
}

// Deposited and exited per asset (blocks read) beside what waits to land (`pending`: one amount per asset in value units, or null when the chain was not asked).
export function fmtAmt(units) {      // value units -> a short figure: 4 decimals under 10, 2 under 1,000, none above (cut, not rounded); a positive amount is never shown as 0
  const u = big(units);
  if (u <= 0n) return '0';
  const whole = (u * UNIT) / 10n ** 18n, s = fmtUnits(u, whole >= 1000n ? 0 : whole >= 10n ? 2 : 4);
  return s === '0' ? '<0.0001' : s;
}
export function flowRows(volume, pending) {
  const u = (x) => (x == null ? '--' : fmtAmt(x));
  return ASSETS.map((name, i) => ({ name, dep: u(volume ? volume.in[i] : null), out: u(volume ? volume.out[i] : null), fee: u(volume ? (volume.fee ? volume.fee[i] : 0n) : null), wait: u(pending ? pending[i] : null), live: !!volume && (big(volume.in[i]) > 0n || big(volume.out[i]) > 0n) }));
}
export function pendingText(pending) {      // "1.25 ETH, 12,000 TAC", "none", or null when it was not read
  if (!Array.isArray(pending) || pending.every((x) => x == null)) return null;
  const parts = ASSETS.map((n, i) => (pending[i] != null && big(pending[i]) > 0n ? `${fmtAmt(pending[i])} ${n}` : '')).filter(Boolean);
  return parts.length ? parts.join(', ') : 'none';
}

// ---- money
export const unitsToToken = (units) => units * UNIT;   // base units (1e18 wei for each of the four assets)
export function fmtUnits(units, dp = 4) {              // value units -> "1,234.5678" (a unit is 1e-8 of a token)
  const base = BigInt(units) * UNIT, whole = base / 10n ** 18n, frac = (base % 10n ** 18n).toString().padStart(18, '0').slice(0, dp).replace(/0+$/, '');
  return whole.toLocaleString('en-US') + (frac ? '.' + frac : '');
}
export function fmtCap(units) { return BigInt(units) === U64_MAX ? 'no cap' : fmtUnits(units, 4); }      // a cap a governance vote sets can have a fraction: 2.5 is not "2"
export function sharePrice(pool, shares, assetIndex) {   // (pool + V) / (shares + V), what one share is worth in units of the asset
  const v = VIRTUAL[assetIndex], num_ = BigInt(pool) + v, den = BigInt(shares) + v;
  return Number((num_ * 10n ** 9n) / den) / 1e9;
}
// ---- deposit yield. Every spend's least fee and every exit fee stays in the asset's share pool, so one share is worth more after every block: the yield a depositor
// earns is how far the share's worth has risen from 1 (a pool opens at 1). Read from the pool and share counts the last landed block left (pools()): no estimate, no projection.
function fmtShare(p) { return p.toFixed(6); }
function fmtGain(g) {                              // g in percent
  if (!(g > 0)) return '0%';
  if (g < 0.0001) return '<0.0001%';
  return '+' + g.toFixed(g >= 1 ? 2 : g >= 0.01 ? 3 : 4) + '%';
}
export function yieldTiles(assets) {
  return ASSETS.map((name, i) => {
    const a = Array.isArray(assets) ? assets[i] : null;
    if (!a || a.pool == null || a.shares == null || BigInt(a.shares) <= 0n) return { key: 'yield-' + name, value: '--', label: name + ' earned so far', sub: 'starts with the first deposit', dim: true, gain: 0, price: 1 };
    const price = sharePrice(a.pool, a.shares, i), gain = (price - 1) * 100;
    return { key: 'yield-' + name, value: fmtGain(gain), label: name + ' earned so far', sub: `1 share = ${fmtShare(price)} ${name}`, dim: !(gain > 0), gain, price };
  });
}

export function capsFrom(word32) {                      // caps(): ETH, TAC, DAI, wstETH, u64 each from the top
  const v = num(word32);
  return [0, 1, 2, 3].map((a) => (v >> BigInt(64 * (3 - a))) & U64_MAX);
}
export const balanceFrom = (word32) => num(word32);

// ---- status
export function ageText(sec) {
  if (sec == null || !Number.isFinite(sec)) return '-';
  sec = Math.max(0, Math.floor(sec));
  if (sec < 90) return sec + 's';
  if (sec < 5400) return Math.round(sec / 60) + 'm';
  if (sec < 172800) return (sec / 3600).toFixed(1).replace(/\.0$/, '') + 'h';
  return Math.round(sec / 86400) + 'd';
}
// ok: a block landed within the window; slow: past it; stalled: past twice it plus a grace (the leader is not landing); idle: nothing has landed yet.
export function liveness({ now, lastLanded, window: win, height }) {
  if (!height) return { state: 'idle', age: null };
  const age = now - lastLanded;
  return { state: age > 2 * win + 600 ? 'stalled' : age > win ? 'slow' : 'ok', age };
}
// What the headline figures become when the chain's height and its last landing are read alone, ahead of the whole read. `shown` is what the tracker element
// carries ({ height, landed, notes }: strings, '' for none; a returning visitor's are the picture this browser kept at the last visit), `read` what the chain
// says now (numbers). null when there is nothing newer to show: no block yet, the same figures, or a height below the one shown (a node that is behind never
// takes the page back). A note count belongs to the height it was counted at, so one shown for an older height is cleared (`notes: ''`) until the whole read
// has counted the new one; otherwise the count is left as it is.
export function headlineOver(shown, read) {
  const height = Number(read && read.height) || 0, landed = Number(read && read.landed) || 0;
  const had = Number(shown && shown.height) || 0, hadLanded = Number(shown && shown.landed) || 0;
  if (!height || height < had || (height === had && landed <= hadLanded)) return null;
  return { height: String(height), landed: landed ? String(landed) : '', ...(height !== had && shown && shown.notes ? { notes: '' } : {}) };
}
// What the page says about the chain's state. The chain lands a block when there are spends to land, so a gap after a landing is quiet, never trouble:
// a chain that has landed a block reads LIVE (a "slow" liveness is shown as ok), and only a long gap with nothing landing reads as waiting for the next block.
export const shownState = (s) => (s === 'slow' || s === 'stalled' ? 'ok' : s);
export const BADGE_TEXT = { ok: 'LIVE', idle: 'FIRST BLOCK INCOMING' };
export const PILL_TEXT = { soon: 'Soon', ok: 'Live on Ethereum' };
export function pillState(live) {     // the hero pill: soon (nothing landed), ok, or quiet (a long gap)
  if (!live || live.state === 'idle') return 'soon';
  return 'ok';
}

export function legsStatus(disabledMask, addrs, names = {}) {
  return addrs.map((a, i) => ({ index: i, address: a, name: names[String(a).toLowerCase()] || 'leg ' + i, enabled: (disabledMask & (1 << i)) === 0 }));
}
export function chainState({ frozen, successor, dropping }) {
  const retired = !!successor && !/^0x0{40}$/i.test(successor);
  return frozen ? 'frozen: exodus open' : retired ? 'retired: moved to a successor' : dropping ? 'verifier drop scheduled' : 'open';
}


// ---- view helpers
export function capPct(inChain, cap) {       // share of a cap held, 0..100 (no cap or no value: 0)
  if (cap == null || BigInt(cap) === U64_MAX || BigInt(cap) === 0n) return 0;
  return Math.min(100, Number((BigInt(inChain) * 10000n) / BigInt(cap)) / 100);
}
// Which step of "how a block lands" is lit: 0 submitted (entries waiting in the queue), 3 landed (a block landed in the last minute), -1 idle.
// Only public chain state can say this, so the two middle steps are never claimed.
export function stageOf({ waiting, live }) {
  if (live && live.state === 'ok' && live.age != null && live.age < 60) return 3;
  return waiting > 0 ? 0 : -1;
}
// Both proof legs lit for a landed block: the chain lands a block only when every enabled leg accepted it.
export const pipsOf = (legs) => legs.map((l) => ({ name: l.name, lit: !!l.enabled }));

// ---- demo data (DEMO only, never mixed with chain reads). `blocks` sets how many blocks it shows (0, 1, a few, many): the stats panel's edge cases.
export function demoData(now = Math.floor(Date.now() / 1000), blocks = 41) {
  let s = 7; const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const U = (t, d = 8) => BigInt(Math.round(t * 10 ** d));
  const height = Math.max(0, Math.floor(blocks));
  const gaps = Array.from({ length: height }, () => 420 + Math.floor(rnd() * 900));       // seconds between landings, 7 to 22 minutes
  const times = []; let at = now - 300; for (let i = height; i >= 1; i--) { times[i] = at; at -= gaps[i - 1]; }
  // the size range of a deposit or an exit, in tokens
  const sizes = [[0.02, 0.5], [300, 6000], [100, 1800], [0.02, 0.4]];
  const amount = (a) => U(sizes[a][0] + rnd() * (sizes[a][1] - sizes[a][0]));
  const pick = () => { const r = rnd(); return r < 0.4 ? 0 : r < 0.7 ? 1 : r < 0.9 ? 2 : 3; };
  const rows = []; let done = 0;
  for (let i = 1; i <= height; i++) {
    const f = rnd() < 0.2 ? 1 + Math.floor(rnd() * 2) : 0; done += f;
    const spends = 1 + Math.floor(rnd() * (2 + i / 4)), deposits = Math.floor(rnd() * 3), exits = rnd() < 0.3 ? 1 : 0;
    const vol = { in: ASSETS.map(() => 0n), out: ASSETS.map(() => 0n) };
    for (let d = 0; d < deposits; d++) { const a = pick(); vol.in[a] += amount(a); }
    for (let x = 0; x < exits; x++) { const a = pick(); vol.out[a] += amount(a); }
    vol.fee = ASSETS.map(() => 0n); vol.fee[0] = U(0.0001 + rnd() * 0.0002);
    rows.push({ height: i, tx: '0x' + i.toString(16).padStart(64, 'd'), time: times[i], spends, notes: 2, deposits, exits, fees: 1, forced: f, skipped: 0, done, checked: true, demo: true, gas: 980000 + spends * 41000 + Math.floor(rnd() * 90000), vol });
  }
  const held = ASSETS.map((_, a) => { const n = rows.reduce((t, r) => t + r.vol.in[a] - r.vol.out[a] - r.vol.fee[a], 0n); return n > 0n ? n : 0n; });   // what the blocks above left in the pool
  return {
    demo: true, rows, now, height, lastLanded: rows.length ? rows[rows.length - 1].time : 0, window: 3600, queued: done + (height ? 1 : 2), queueDone: done, frozen: false, successor: null,
    disabled: 0, legs: [{ index: 0, address: '0xDEMO', name: 'Ziren', enabled: true }, { index: 1, address: '0xDEMO', name: 'SP1', enabled: true }],
    assets: ASSETS.map((n, i) => ({ name: n, inChain: held[i], cap: [U(10, 8), U(100000, 8), U(25000, 8), U(10, 8)][i], pool: U(1.02, 8), shares: U(1, 8), pending: [U(0.4, 8), U(1500, 8), 0n, U(0.25, 8)][i] })),
    tacPot: U(41000, 8) * UNIT,
  };
}
