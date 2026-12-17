// Reads Starfish's chain events and serves the deposit points they add up to (rules: lib/points-starfish.js). A ledger of its own: it has its
// own database file and its own loop, and nothing here reads or writes the points program's store, so its days, settlement and reward tree
// are the same with this on or off. Off unless POINTS_STARFISH=1.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { parseAbi, parseAbiItem, toEventSelector } from 'viem';
import { DAY, BUILTIN_EXCLUDED, attribute, dayRows, decodePublished, unitsAt, depositKey, parseAddressList, parseParams, replay, tacPrice } from './points-starfish.js';

const DEPOSITED = parseAbiItem('event Deposited(bytes32 indexed asset, uint256 shares, uint256 amount, bytes32 body, address refund, address indexed from)');
const PUBLISHED = parseAbiItem('event Published(uint256 indexed height, bytes publicValues, (bytes leaves, bytes memos, bytes32[] nullifiers, bytes32[] anchors, bytes deposits, bytes exits, address[] refunds, bytes migrations, bytes migrationTotals) lists)');
const PUBLISHED_TOPIC = toEventSelector(PUBLISHED);
const ORACLE_ABI = parseAbi(['function spot() view returns (uint256)']);
const FEED_ABI = parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']);
const WSTETH_ABI = parseAbi(['function getStETHByWstETH(uint256) view returns (uint256)']);
const WAD = 10n ** 18n;

// The excluded addresses: the built-in public ones, the service's other exclusions, and the private list (a file, an env var or both).
// The private list must be there: without it our own bots' deposits would earn, so the service does not start scoring.
export function loadExcluded({ file, inline, also = [] }) {
  const secret = parseAddressList(inline);
  if (file) for (const a of parseAddressList(readFileSync(file, 'utf8'))) secret.add(a);
  if (!secret.size) throw new Error('no private exclusion list: set POINTS_STARFISH_EXCLUDE_FILE or POINTS_STARFISH_EXCLUDE');
  return new Set([...secret, ...BUILTIN_EXCLUDED, ...also.map((a) => String(a).toLowerCase())]);
}

// ETH wei per 1e18 base units of `asset`, read at `block`. Needs a node that answers calls at that block.
export async function priceWeiAt(client, asset, block, p) {
  const at = { blockNumber: BigInt(block) };
  if (asset === 1) return WAD;
  if (asset === 4) return client.readContract({ address: p.tokens[4], abi: WSTETH_ABI, functionName: 'getStETHByWstETH', args: [WAD], ...at });
  if (asset === 3) {
    const r = await client.readContract({ address: p.ethUsdFeed, abi: FEED_ABI, functionName: 'latestRoundData', ...at });
    if (!(r[1] > 0n)) throw new Error(`no ETH/USD price at block ${block}`);
    return (WAD * 10n ** 8n) / r[1];
  }
  if (asset === 2) {
    const spot = (n) => client.readContract({ address: p.tacOracle, abi: ORACLE_ABI, functionName: 'spot', blockNumber: BigInt(n) });
    const samples = [];
    for (let k = 1; k <= p.twapSamples; k++) samples.push(await spot(block - k * p.twapStepBlocks));
    const price = tacPrice(await spot(block), samples);
    if (!(price > 0n)) throw new Error(`no TAC price at block ${block}`);
    return price;
  }
  throw new Error(`unknown asset ${asset}`);
}

export function createStarfish({ db, client, params, excluded, chunk = 2000, maxChunksPerCycle = 25, nowSec = () => Math.floor(Date.now() / 1000), log = () => {} }) {
  const p = params, chain = p.chain.toLowerCase(), addresses = [p.chain, ...p.exitChains];
  db.exec(`
    CREATE TABLE IF NOT EXISTS sf_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sf_deposits (
      block INTEGER NOT NULL, log_index INTEGER NOT NULL, time INTEGER NOT NULL, tx_hash TEXT NOT NULL, key TEXT NOT NULL,
      asset INTEGER NOT NULL, shares TEXT NOT NULL, amount TEXT NOT NULL, refund TEXT NOT NULL, payer TEXT, why TEXT NOT NULL, price_wei TEXT NOT NULL,
      PRIMARY KEY (block, log_index)
    );
    CREATE TABLE IF NOT EXISTS sf_blocks (
      block INTEGER NOT NULL, log_index INTEGER NOT NULL, time INTEGER NOT NULL, chain TEXT NOT NULL,
      keys_json TEXT NOT NULL, exits_json TEXT NOT NULL, pools_json TEXT NOT NULL,
      PRIMARY KEY (block, log_index)
    );
  `);
  const getMeta = (k) => db.prepare('SELECT value FROM sf_meta WHERE key = ?').get(k)?.value ?? null;
  const setMeta = (k, v) => db.prepare('INSERT INTO sf_meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(k, v);
  const insDeposit = db.prepare(`INSERT OR IGNORE INTO sf_deposits VALUES (@block, @logIndex, @time, @txHash, @key, @asset, @shares, @amount, @refund, @payer, @why, @priceWei)`);
  const insBlock = db.prepare(`INSERT OR IGNORE INTO sf_blocks VALUES (@block, @logIndex, @time, @chain, @keys, @exits, @pools)`);
  const commitChunk = db.transaction((deps, blks, block, time) => {
    for (const d of deps) insDeposit.run(d);
    for (const b of blks) insBlock.run(b);
    setMeta('cursor', `${block}:${time}`);
  });
  const events = () => ({
    deposits: db.prepare(`SELECT block, log_index AS logIndex, time, key, asset, shares, amount, refund, payer, price_wei AS priceWei FROM sf_deposits`).all(),
    blocks: db.prepare('SELECT * FROM sf_blocks').all().map((r) => ({ block: r.block, logIndex: r.log_index, time: r.time, chain: r.chain, keys: JSON.parse(r.keys_json), exits: JSON.parse(r.exits_json), pools: JSON.parse(r.pools_json) })),
  });
  const cursor = () => {
    const v = getMeta('cursor');
    if (!v) return { block: Math.min(p.startBlock, p.exitStartBlock) - 1, time: 0 };
    const [block, time] = v.split(':').map(Number);
    return { block, time };
  };

  async function scanChunk(from, to) {
    const logs = await client.request({ method: 'eth_getLogs', params: [{ address: addresses, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}`, topics: [[toEventSelector(DEPOSITED), PUBLISHED_TOPIC]] }] });
    const times = new Map();
    const timeOf = async (n) => {
      if (!times.has(n)) times.set(n, Number((await client.getBlock({ blockNumber: BigInt(n) })).timestamp));
      return times.get(n);
    };
    const deps = [], blks = [];
    for (const l of logs) {
      if (l.removed) throw new Error('a removed log in a confirmed range');
      const block = Number(l.blockNumber), logIndex = Number(l.logIndex), emitter = l.address.toLowerCase();
      if (l.topics[0] === PUBLISHED_TOPIC) {
        const b = decodePublished(l.data);
        blks.push({ block, logIndex, time: await timeOf(block), chain: emitter, keys: JSON.stringify(b.keys), exits: JSON.stringify(b.exits), pools: JSON.stringify(b.pools) });
      } else if (emitter === chain && block >= p.startBlock) {
        const asset = Number(BigInt(l.topics[1])), from_ = `0x${l.topics[2].slice(26)}`.toLowerCase();
        const w = (i) => `0x${l.data.slice(2 + 64 * i, 2 + 64 * (i + 1))}`;
        const d = { asset, shares: BigInt(w(0)).toString(), amount: BigInt(w(1)).toString(), body: w(2), refund: `0x${w(3).slice(26)}`.toLowerCase() };
        const hash = l.transactionHash;
        const tx = await client.getTransaction({ hash });
        const receipt = from_ === p.zap.toLowerCase() ? await client.getTransactionReceipt({ hash }) : null;
        const who = attribute({ from: from_, asset, amount: d.amount, logIndex, refund: d.refund }, tx, receipt?.logs ?? [], p);
        // Only a deposit somebody can be credited for needs a price.
        const price = who.payer && !excluded.has(who.payer) ? await priceWeiAt(client, asset, block, p) : 0n;
        deps.push({ block, logIndex, time: await timeOf(block), txHash: hash, key: depositKey(d), asset, shares: d.shares, amount: d.amount, refund: d.refund, payer: who.payer, why: who.why, priceWei: price.toString() });
      }
    }
    commitChunk(deps, blks, to, await timeOf(to));
  }

  // What the read routes answer, worked out again from the recorded events whenever the scan or the day has moved. Only days that have
  // begun and whose past has been read in full are counted.
  let snap = null, snapKey = '';
  function refresh() {
    const c = cursor(), through = Math.min(Math.floor(nowSec() / DAY), Math.floor(c.time / DAY));
    const key = `${c.block}:${through}`;
    if (key === snapKey) return snap;
    const ev = events(), by = new Map();
    const of = (address) => { if (!by.has(address)) by.set(address, { address, points: 0, unlocking: 0 }); return by.get(address); };
    for (let day = p.startDay; day <= through; day++) {
      for (const r of dayRows({ ...ev, params: p, excluded, day })) of(r.address).points += r.points;
    }
    const { lots } = replay({ ...ev, params: p, excluded });
    let eth = 0;
    for (const lot of lots) {
      eth += lot.eth;
      const land = Math.floor(lot.landed / DAY), days = Math.max(0, land + p.unlockDays - Math.max(through, land));
      of(lot.address).unlocking += (lot.points / p.unlockDays) * days * (Number(unitsAt(lot, Infinity)) / Number(lot.units));
    }
    const round = (x) => Math.round(x * 100) / 100;
    const accounts = [...by.values()].map((a) => ({ address: a.address, points: round(a.points), unlocking: round(a.unlocking) }))
      .filter((a) => a.points > 0 || a.unlocking > 0)
      .sort((a, b) => b.points + b.unlocking - a.points - a.unlocking || (a.address < b.address ? -1 : 1));
    const sum = (k) => round(accounts.reduce((s, a) => s + a[k], 0));
    snap = {
      enabled: true, chain, scannedToBlock: c.block, day: through,
      terms: { startDay: p.startDay, pointsPerEth: p.pointsPerEth, bonusScale: p.bonusScale, bonusHalfEth: p.bonusHalfEth, unlockDays: p.unlockDays, capEth: p.capEth, minEth: p.minEth, lookbackDays: p.lookbackDays },
      totals: { points: sum('points'), unlocking: sum('unlocking'), addresses: accounts.length, deposits: lots.length, eth: Math.round(eth * 1e4) / 1e4 },
      accounts,
    };
    snapKey = key;
    return snap;
  }

  async function cycle() {
    const tip = Number(await client.getBlockNumber()) - p.confirmations;
    let from = cursor().block + 1;
    for (let i = 0; i < maxChunksPerCycle && from <= tip; i++) {
      const to = Math.min(from + chunk - 1, tip);
      await scanChunk(from, to);
      from = to + 1;
    }
    refresh();
  }

  return { cycle, refresh, scanChunk, events, cursor, snapshot: () => snap };
}

// The service's part: opens the ledger, runs the scan on its own timer and answers GET /starfish (totals and every account) and
// GET /starfish/<address>. Returns null when off. A problem here is logged and never thrown into the points service.
export function startStarfishPoints({ env = process.env, client, pointsDbPath, also = [], log = () => {}, run = true }) {
  if (env.POINTS_STARFISH !== '1') return null;
  let sf;
  try {
    let params = parseParams(env.POINTS_STARFISH_PARAMS);
    // Swap zap deployments, as a list of addresses. Unset or empty: none.
    const listed = String(env.POINTS_STARFISH_SWAP_ZAPS || '').trim();
    if (listed) {
      const addrs = listed.split(/[\s,]+/).filter(Boolean);
      params = parseParams(JSON.stringify({ swapZaps: [...params.swapZaps, ...addrs] }), params);
    }
    const excluded = loadExcluded({ file: env.POINTS_STARFISH_EXCLUDE_FILE, inline: env.POINTS_STARFISH_EXCLUDE, also });
    const path = env.POINTS_STARFISH_DB_PATH || join(dirname(pointsDbPath), 'points-starfish.db');
    if (resolve(path) === resolve(pointsDbPath)) throw new Error('POINTS_STARFISH_DB_PATH is the points database: give it a file of its own');
    sf = createStarfish({ db: new Database(path), client, params, excluded, chunk: Number(env.POINTS_STARFISH_CHUNK) || 500, log });
  } catch (err) {
    log('Starfish deposit points not started:', err?.message || err);
    return null;
  }
  let timer = null, stopped = false;
  const loop = async () => {
    try { await sf.cycle(); } catch (err) { log('Starfish scan cycle failed:', err?.shortMessage || err?.message || err); }
    if (!stopped) { timer = setTimeout(loop, 60_000); timer.unref?.(); }
  };
  if (run) { log('Starfish deposit points on'); loop(); }
  function handle(url, res) {
    const m = /^\/starfish(?:\/(0x[0-9a-fA-F]{40}))?$/.exec(url.pathname);
    if (!m) return false;
    const snap = sf.snapshot();
    if (!snap) { res.statusCode = 503; res.end(JSON.stringify({ error: 'still reading the chain' })); return true; }
    res.setHeader('Cache-Control', 'public, max-age=30');
    if (!m[1]) { res.end(JSON.stringify(snap)); return true; }
    const address = m[1].toLowerCase(), a = snap.accounts.find((x) => x.address === address);
    res.end(JSON.stringify({ address, points: a?.points ?? 0, unlocking: a?.unlocking ?? 0, day: snap.day, totals: snap.totals }));
    return true;
  }
  return { handle, service: sf, stop: () => { stopped = true; clearTimeout(timer); } };
}
