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
  verifierAt: '0x09a743c3', balanceOf: '0x70a08231', tacToken: '0x60a0d00d', dropping: '0xdf938324', dropAt: '0x60218c1f', FORCE_DELAY: '0xfbdc9a29',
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
  return { height, publicValues, lists, counts: countsOf(lists), tx: log.transactionHash, block: blockNum(log.blockNumber) };
}

// What a block's lists count, so the lists themselves (memos, openings) can be dropped once read.
export const countsOf = (lists) => ({ spends: spendsOf(lists), notes: lists.leaves.length / 2 / LEAF_LEN, deposits: lists.deposits.length / 2 / DEPOSIT_LEN, exits: lists.exits.length / 2 / EXIT_LEN });
export const compact = (p) => ({ height: p.height, publicValues: p.publicValues, counts: p.counts || countsOf(p.lists), tx: p.tx, block: p.block });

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
export function blockRow(landed, published, prevDone, timestamp) {
  const w = publicWords(published.publicValues), c = published.counts || countsOf(published.lists);
  if (!Number.isInteger(c.deposits) || !Number.isInteger(c.exits) || !Number.isInteger(c.notes)) throw new Error('lists are not whole records');
  return {
    height: landed.height, tx: landed.tx, ethBlock: landed.block, time: timestamp, by: landed.by,
    spends: c.spends, notes: c.notes, deposits: c.deposits, exits: c.exits, forced: Math.max(0, w.done - prevDone), skipped: w.skip,
    done: w.done, pools: poolsFromWords(w.words), checked: true,
  };
}

// The chain commits sha256(publicValues) in Landed.words: a Published log whose values do not hash to it is not that block.
export async function checkLanding(landed, published, sha256hex) {
  return landed.height === published.height && '0x' + (await sha256hex(published.publicValues)) === landed.words;
}

export function poolsFromWords(w) {      // words 13 and 14: two assets a word, pool and shares u64 each, the first asset in the top half
  const out = [];
  for (let a = 0; a < 4; a++) {
    const v = w[13 + (a >> 1)] >> (a % 2 === 0 ? 128n : 0n);
    out.push({ pool: (v >> 64n) & U64_MAX, shares: v & U64_MAX });
  }
  return out;
}

export function foldBlocks(landedList, publishedByHeight, times, sha256hex) {
  // rows ascending by height; every row's forced count needs the previous block's `done`
  return (async () => {
    const rows = []; let prev = 0;
    for (const l of [...landedList].sort((a, b) => a.height - b.height)) {
      const p = publishedByHeight.get(l.height);
      if (!p) { rows.push({ height: l.height, tx: l.tx, ethBlock: l.block, time: times.get(l.block) ?? null, by: l.by, missing: true }); continue; }
      if (!(await checkLanding(l, p, sha256hex))) { rows.push({ height: l.height, tx: l.tx, ethBlock: l.block, time: times.get(l.block) ?? null, by: l.by, mismatch: true }); continue; }
      const r = blockRow(l, p, prev, times.get(l.block) ?? null); prev = r.done; rows.push(r);
    }
    return rows;
  })();
}

export function totals(rows) {
  const t = { blocks: rows.length, spends: 0, notes: 0, deposits: 0, exits: 0, forced: 0, unread: 0 };
  for (const r of rows) {
    if (r.missing || r.mismatch) { t.unread++; continue; }
    t.spends += r.spends; t.notes += r.notes; t.deposits += r.deposits; t.exits += r.exits; t.forced += r.forced;
  }
  return t;
}

// ---- money
export const unitsToToken = (units) => units * UNIT;   // base units (1e18 wei for each of the four assets)
export function fmtUnits(units, dp = 4) {              // value units -> "1,234.5678" (a unit is 1e-8 of a token)
  const base = BigInt(units) * UNIT, whole = base / 10n ** 18n, frac = (base % 10n ** 18n).toString().padStart(18, '0').slice(0, dp).replace(/0+$/, '');
  return whole.toLocaleString('en-US') + (frac ? '.' + frac : '');
}
export function fmtCap(units) { return BigInt(units) === U64_MAX ? 'no cap' : fmtUnits(units, 0); }
export function sharePrice(pool, shares, assetIndex) {   // (pool + V) / (shares + V), what one share is worth in units of the asset
  const v = VIRTUAL[assetIndex], num_ = BigInt(pool) + v, den = BigInt(shares) + v;
  return Number((num_ * 10n ** 9n) / den) / 1e9;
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

// ---- demo data (DEMO only, never mixed with chain reads)
export function demoData(now = Math.floor(Date.now() / 1000)) {
  let s = 7; const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const rows = []; let done = 0; const height = 41;
  for (let i = 1; i <= height; i++) {
    const f = rnd() < 0.2 ? 1 + Math.floor(rnd() * 2) : 0; done += f;
    rows.push({ height: i, tx: '0x' + i.toString(16).padStart(64, 'd'), time: now - (height - i) * 780 - 300, spends: 1 + Math.floor(rnd() * (2 + i / 4)), notes: 2, deposits: Math.floor(rnd() * 3), exits: rnd() < 0.3 ? 1 : 0, forced: f, skipped: 0, done, checked: true, demo: true });
  }
  const U = (t, d = 8) => BigInt(Math.round(t * 10 ** d));
  return {
    demo: true, rows, now, height, lastLanded: rows[rows.length - 1].time, window: 3600, queued: done + 1, queueDone: done, frozen: false, successor: null,
    disabled: 0, legs: [{ index: 0, address: '0xDEMO', name: 'Ziren', enabled: true }, { index: 1, address: '0xDEMO', name: 'SP1', enabled: true }],
    assets: ASSETS.map((n, i) => ({ name: n, inChain: [U(3.2, 8), U(41000, 8), U(8200, 8), U(2.4, 8)][i], cap: [U(10, 8), U(100000, 8), U(25000, 8), U(10, 8)][i], pool: U(1.02, 8), shares: U(1, 8) })),
    tacPot: U(41000, 8) * UNIT,
  };
}
