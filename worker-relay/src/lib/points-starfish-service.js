// Reads Starfish's chain events and serves the deposit points they add up to (rules: lib/points-starfish.js). A ledger of its own: it has its
// own database file and its own loop, and nothing here reads or writes the points program's store, so its days, settlement and reward tree
// are the same with this on or off. Off unless POINTS_STARFISH=1.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { createHash, timingSafeEqual } from 'node:crypto';
import { parseAbi, parseAbiItem, toEventSelector, recoverMessageAddress, recoverTypedDataAddress } from 'viem';
import { readJson } from './http-json.js';
import { makeTokenBucket } from './token-bucket.js';
import { senderKey } from './relay-caller.js';
import { DAY, UNIT, BUILTIN_EXCLUDED, attribute, extraAt, nextCurve, decodeCaps, dayRows, decodePublished, unitsAt, depositKey, parseAddressList, parseParams, replay, tacPrice } from './points-starfish.js';

const DEPOSITED = parseAbiItem('event Deposited(bytes32 indexed asset, uint256 shares, uint256 amount, bytes32 body, address refund, address indexed from)');
const PUBLISHED = parseAbiItem('event Published(uint256 indexed height, bytes publicValues, (bytes leaves, bytes memos, bytes32[] nullifiers, bytes32[] anchors, bytes deposits, bytes exits, address[] refunds, bytes migrations, bytes migrationTotals) lists)');
const PUBLISHED_TOPIC = toEventSelector(PUBLISHED);
const CAPS_TOPIC = toEventSelector(parseAbiItem('event CapsSet(bytes32 caps, uint256 from)'));
const ORACLE_ABI = parseAbi(['function spot() view returns (uint256)']);
const FEED_ABI = parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']);
const BOXES_ABI = parseAbi(['function boxOf(bytes32 asset, address owner) view returns (address)']);
const WSTETH_ABI = parseAbi(['function getStETHByWstETH(uint256) view returns (uint256)']);
const ERC20_ABI = parseAbi(['function balanceOf(address) view returns (uint256)']);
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

// What a person signs to say a box is theirs, before it is funded: the box's deposits then count for that address.
export const bindMessage = (box, address) => `Tacit Starfish points\nDeposits from box ${box.toLowerCase()} count for ${address.toLowerCase()}`;
// The box's owner key signs a reclaim to the address the points go to, good until second 1: the boxes contract no longer takes it, and
// it shows the signer holds the key the box's address follows from (boxOf(asset, owner)).
export const boxProofTypes = { Reclaim: [{ name: 'asset', type: 'bytes32' }, { name: 'token', type: 'address' }, { name: 'to', type: 'address' }, { name: 'validUntil', type: 'uint64' }, { name: 'epoch', type: 'uint256' }] };
export const boxProofData = (boxes, asset, address) => ({
  domain: { name: 'TacitV2Boxes', version: '1', chainId: 1, verifyingContract: boxes },
  types: boxProofTypes, primaryType: 'Reclaim',
  message: { asset: `0x${BigInt(asset).toString(16).padStart(64, '0')}`, token: `0x${'0'.repeat(40)}`, to: address, validUntil: 1n, epoch: 0n },
});
const SIG = /^0x[0-9a-fA-F]{130}$/;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const ADDR = /^0x[0-9a-fA-F]{40}$/;
// An ordinary account has no code, or only the pointer an EIP-7702 delegation leaves (0xef0100 and the delegate's address): that is still a wallet someone signs with.
const isPlain = (code) => !code || code === '0x' || /^0xef0100[0-9a-fA-F]{40}$/.test(code);
const HASH = /^0x[0-9a-fA-F]{64}$/;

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
    CREATE TABLE IF NOT EXISTS sf_caps (
      block INTEGER NOT NULL, log_index INTEGER NOT NULL, time INTEGER NOT NULL, caps_json TEXT NOT NULL, prices_json TEXT NOT NULL,
      PRIMARY KEY (block, log_index)
    );
    CREATE INDEX IF NOT EXISTS sf_deposits_refund ON sf_deposits (refund);
    CREATE TABLE IF NOT EXISTS sf_binds (box TEXT PRIMARY KEY, address TEXT NOT NULL, signature TEXT NOT NULL, time INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sf_claims (tx_hash TEXT PRIMARY KEY, box TEXT NOT NULL, payer TEXT NOT NULL, source TEXT NOT NULL, time INTEGER NOT NULL, block INTEGER);
    CREATE INDEX IF NOT EXISTS sf_claims_box ON sf_claims (box);
  `);
  // A claim stored before its funds were checked has no block, and counts for nothing until it is checked (reviewBoxes, or a claim of the same transaction).
  if (!db.prepare('PRAGMA table_info(sf_claims)').all().some((c) => c.name === 'block')) db.exec('ALTER TABLE sf_claims ADD COLUMN block INTEGER');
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
    deposits: db.prepare(`SELECT block, log_index AS logIndex, time, key, asset, shares, amount, refund, payer, why, price_wei AS priceWei FROM sf_deposits`).all(),
    caps: db.prepare('SELECT * FROM sf_caps').all().map((r) => ({ block: r.block, logIndex: r.log_index, time: r.time, caps: JSON.parse(r.caps_json), priceWei: JSON.parse(r.prices_json) })),
    blocks: db.prepare('SELECT * FROM sf_blocks').all().map((r) => ({ block: r.block, logIndex: r.log_index, time: r.time, chain: r.chain, keys: JSON.parse(r.keys_json), exits: JSON.parse(r.exits_json), pools: JSON.parse(r.pools_json) })),
  });
  const cursor = () => {
    const v = getMeta('cursor');
    if (!v) return { block: Math.min(p.startBlock, p.exitStartBlock) - 1, time: 0 };
    const [block, time] = v.split(':').map(Number);
    return { block, time };
  };

  // A cap change on this chain, with each asset's price at its block (a cap round's room is valued at them).
  const insCaps = db.prepare('INSERT OR IGNORE INTO sf_caps VALUES (?, ?, ?, ?, ?)');
  async function recordCaps(l, time) {
    const caps = decodeCaps(`0x${l.data.slice(2, 66)}`), block = Number(l.blockNumber);
    const prices = [];
    for (let a = 1; a <= 4; a++) prices.push(caps[a - 1] === null ? '0' : (await priceWeiAt(client, a, block, p)).toString());
    insCaps.run(block, Number(l.logIndex), time, JSON.stringify(caps), JSON.stringify(prices));
  }
  // The cap changes before the scan began (the chain's first caps are set when it is deployed), read once.
  async function backfillCaps() {
    if (getMeta('caps_backfill')) return;
    const end = cursor().block;
    for (let from = Math.min(p.startBlock, p.exitStartBlock); from <= end; from += chunk) {
      const to = Math.min(from + chunk - 1, end);
      const logs = await client.request({ method: 'eth_getLogs', params: [{ address: p.chain, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}`, topics: [[CAPS_TOPIC]] }] });
      for (const l of logs) await recordCaps(l, Number((await client.getBlock({ blockNumber: BigInt(l.blockNumber) })).timestamp));
    }
    setMeta('caps_backfill', String(end));
    snapKey = '';
  }

  async function scanChunk(from, to) {
    const logs = await client.request({ method: 'eth_getLogs', params: [{ address: addresses, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}`, topics: [[toEventSelector(DEPOSITED), PUBLISHED_TOPIC, CAPS_TOPIC]] }] });
    const times = new Map();
    const timeOf = async (n) => {
      if (!times.has(n)) times.set(n, Number((await client.getBlock({ blockNumber: BigInt(n) })).timestamp));
      return times.get(n);
    };
    const deps = [], blks = [];
    for (const l of logs) {
      if (l.removed) throw new Error('a removed log in a confirmed range');
      const block = Number(l.blockNumber), logIndex = Number(l.logIndex), emitter = l.address.toLowerCase();
      if (l.topics[0] === CAPS_TOPIC) {
        if (emitter === chain) await recordCaps(l, await timeOf(block));
      } else if (l.topics[0] === PUBLISHED_TOPIC) {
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
        // Only a deposit somebody can be credited for needs a price, and a Box deposit (it moves the bonus along, credited or not).
        const price = (who.payer && !excluded.has(who.payer)) || who.why === 'box' ? await priceWeiAt(client, asset, block, p) : 0n;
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
    const { lots, counted, curve: last, step, round: rnd, level } = replay({ ...ev, params: p, excluded, now: nowSec() });
    // The bonus a deposit landing now would start at, with any boostFrom step that has begun since the last deposit.
    let curve = last;
    for (const s of p.boostFrom.slice(step)) if (s.day <= Math.floor(nowSec() / DAY)) curve = nextCurve(curve, counted, s);
    const r4 = (x) => Math.round(x * 1e4) / 1e4;
    const boost = { now: r4(1 + extraAt(curve, counted)), counted: r4(counted), startedAt: 1 + p.bonusScale,
      curve: { c0: r4(curve.c0), e0: curve.e0, halfEth: curve.h, floor: 1 + Math.min(curve.f, curve.e0) },
      upcoming: p.boostFrom.filter((s) => s.day > Math.floor(nowSec() / DAY)) };
    if (p.rounds) {
      // Cap rounds: the round in force (number 2 is the first: the launch curve was round 1), what it slides down to as the room the caps
      // had left when it opened fills, and the ladder of later rounds.
      boost.rounds = { day: p.rounds.day, ladder: p.rounds.ladder };
      if (rnd) {
        boost.now = r4(level);
        boost.round = { number: rnd.index + 2, opened: rnd.opened, start: r4(rnd.start), end: r4(rnd.end), roomEth: r4(rnd.room), filledEth: r4(Math.min(rnd.room, Math.max(0, counted - rnd.c0))) };
      }
    }
    let eth = 0, deposits = 0;
    for (const lot of lots) {
      eth += lot.eth; if (!lot.topUp) deposits++;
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
      terms: { startDay: p.startDay, pointsPerEth: p.pointsPerEth, bonusScale: p.bonusScale, bonusHalfEth: p.bonusHalfEth, unlockDays: p.unlockDays, capEth: p.capEth, minEth: p.minEth, lookbackDays: p.lookbackDays, boost },
      totals: { points: sum('points'), unlocking: sum('unlocking'), addresses: accounts.length, deposits, eth: Math.round(eth * 1e4) / 1e4 },
      accounts,
    };
    snapKey = key;
    return snap;
  }

  // ---- boxes: a deposit a box made has no signer to credit, so its payer is who bound the box before it was funded, or who paid for it (a claim by
  // transaction, or the explorer's list of what the box was sent). A bind comes first, then the earliest funding.
  // A box's deposit is matched to the transfer that funded it: the deposit's own asset, mined no later than the deposit, and at least 99% of its
  // amount (the rest allows for small extra sends that landed in the same deposit). Claims count in the order their funds arrived.
  const COVER_NUM = 99n, COVER_DEN = 100n;
  const firstDeposit = (box) => db.prepare(`SELECT block, log_index AS logIndex, time, asset, amount FROM sf_deposits WHERE refund = ? AND why LIKE 'box%' ORDER BY block, log_index LIMIT 1`).get(box) ?? null;
  const covers = (dep, asset, amount, block) => !!dep && asset === dep.asset && Number(block) <= dep.block && BigInt(amount) * COVER_DEN >= BigInt(dep.amount) * UNIT * COVER_NUM;
  const assetOf = (token) => { const t = String(token).toLowerCase(); for (const [a, addr] of Object.entries(p.tokens)) if (String(addr).toLowerCase() === t) return Number(a); return null; };
  // What a transaction its signer `from` made moved into other addresses: ETH sent to its `to`, and ERC-20 transfers of the chain's tokens that `from` made.
  const movedBy = (tx, receipt, from) => {
    const sums = new Map();
    const add = (box, asset, amount) => { const k = `${box}:${asset}`; sums.set(k, (sums.get(k) ?? 0n) + amount); };
    if (tx.to && tx.value > 0n) add(tx.to.toLowerCase(), 1, tx.value);
    for (const l of receipt.logs || []) {
      if (l.topics?.[0] !== TRANSFER || l.topics.length !== 3 || `0x${l.topics[1].slice(26)}`.toLowerCase() !== from) continue;
      const asset = assetOf(l.address);
      if (asset !== null) add(`0x${l.topics[2].slice(26)}`.toLowerCase(), asset, BigInt(l.data));
    }
    return [...sums].map(([k, amount]) => { const [box, asset] = k.split(':'); return { box, asset: Number(asset), amount }; });
  };
  // Only a claim whose funds were checked (it has the block they arrived in) counts. A claim stored before that check has none until reviewBoxes
  // or a new claim of the same transaction checks it.
  const claimOrder = (a, b) => a.block - b.block || a.time - b.time || (a.tx_hash < b.tx_hash ? -1 : 1);
  const boxPayer = (box) => db.prepare('SELECT address FROM sf_binds WHERE box = ?').get(box)?.address
    ?? db.prepare('SELECT payer FROM sf_claims WHERE box = ? AND block IS NOT NULL ORDER BY block, time, tx_hash LIMIT 1').get(box)?.payer ?? null;
  async function resolveBoxes() {
    const open = db.prepare(`SELECT block, log_index AS logIndex, asset, refund FROM sf_deposits WHERE why = 'box' AND payer IS NULL`).all();
    const upd = db.prepare('UPDATE sf_deposits SET payer = ?, why = ?, price_wei = ? WHERE block = ? AND log_index = ?');
    let changed = 0;
    // A Box deposit from boxCurveDay on moves the bonus along when it lands, so it needs its price even before anyone is credited for it.
    const unpriced = db.prepare(`SELECT block, log_index AS logIndex, asset FROM sf_deposits WHERE why = 'box' AND payer IS NULL AND price_wei = '0' AND time >= ?`).all(p.boxCurveDay * DAY);
    const setPrice = db.prepare('UPDATE sf_deposits SET price_wei = ? WHERE block = ? AND log_index = ?');
    for (const d of unpriced) { setPrice.run((await priceWeiAt(client, d.asset, d.block, p)).toString(), d.block, d.logIndex); changed++; }
    for (const d of open) {
      const payer = boxPayer(d.refund);
      if (!payer || excluded.has(payer)) continue;
      const bound = !!db.prepare('SELECT 1 FROM sf_binds WHERE box = ?').get(d.refund);
      const price = await priceWeiAt(client, d.asset, d.block, p);
      upd.run(payer, bound ? 'box-bind' : 'box-claim', price.toString(), d.block, d.logIndex);
      changed++;
    }
    if (changed) snapKey = '';
    return changed;
  }
  const isBox = (a) => !!db.prepare(`SELECT 1 FROM sf_deposits WHERE refund = ? AND why LIKE 'box%'`).get(a);

  /// A person's word, signed before the box is funded, that its deposits are theirs. Refused for a box that has been funded (with ETH or any of
  /// the chain's tokens) or has deposited: by then its address is public, and anyone could say it was theirs.
  async function bind({ box, address, signature, asset, boxSignature }) {
    if (!ADDR.test(String(box)) || !ADDR.test(String(address)) || !SIG.test(String(signature))) return { status: 400, body: { error: 'a box, an address and a signature are needed' } };
    if (![1, 2, 3, 4].includes(asset) || !SIG.test(String(boxSignature))) return { status: 400, body: { error: 'reload the page and link the box again' } };
    box = box.toLowerCase(); address = address.toLowerCase();
    if (excluded.has(address)) return { status: 403, body: { error: 'this address does not earn' } };
    let who; try { who = (await recoverMessageAddress({ message: bindMessage(box, address), signature })).toLowerCase(); } catch { who = null; }
    if (who !== address) return { status: 400, body: { error: 'the signature is not from that address' } };
    let owner; try { owner = await recoverTypedDataAddress({ ...boxProofData(p.boxes, asset, address), signature: boxSignature }); } catch { return { status: 400, body: { error: 'the box signature does not read' } }; }
    let boxOf;
    try { boxOf = await client.readContract({ address: p.boxes, abi: BOXES_ABI, functionName: 'boxOf', args: [boxProofData(p.boxes, asset, address).message.asset, owner] }); }
    catch { return { status: 503, body: { error: 'could not read the box from the chain, try again' } }; }
    if (String(boxOf).toLowerCase() !== box) return { status: 403, body: { error: 'only the box\'s own keys can link it' } };
    const have = db.prepare('SELECT address FROM sf_binds WHERE box = ?').get(box);
    if (have?.address === address) return { status: 200, body: { ok: true, box, address } };
    let code, balance, held;
    try {
      [code, balance, held] = await Promise.all([client.getCode({ address: box }), client.getBalance({ address: box }),
        Promise.all(Object.values(p.tokens).map((token) => client.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [box] })))]);
    } catch { return { status: 503, body: { error: 'could not read the box from the chain, try again' } }; }
    if ((code && code !== '0x') || balance > 0n || held.some((b) => b > 0n) || isBox(box) || db.prepare('SELECT 1 FROM sf_deposits WHERE refund = ?').get(box)) {
      return { status: 409, body: { error: 'this box has been funded already, so it can no longer be linked' } };
    }
    // the box's own keys name the address: they may name another until the box is funded
    db.prepare('INSERT INTO sf_binds VALUES (?, ?, ?, ?) ON CONFLICT (box) DO UPDATE SET address = excluded.address, signature = excluded.signature, time = excluded.time').run(box, address, signature.toLowerCase(), nowSec());
    return { status: 200, body: { ok: true, box, address } };
  }

  /// A claim by transaction: the transaction that sent a box its funds, from an ordinary account straight to the box (ETH), or a token transfer from
  /// the account that signed it. It must have moved the deposit's own asset, no later than the deposit landed, and (nearly) all of its amount: a
  /// funding in several transfers is credited by the explorer path, which adds them up. The credit goes to the sender, so anyone may submit it.
  /// The box must already have deposited.
  async function claim({ tx: hash }) {
    if (!HASH.test(String(hash))) return { status: 400, body: { error: 'a transaction hash is needed' } };
    hash = hash.toLowerCase();
    if (db.prepare('SELECT 1 FROM sf_claims WHERE tx_hash = ? AND block IS NOT NULL').get(hash)) return { status: 200, body: { ok: true, already: true } };
    const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]).catch(() => [null, null]);
    if (!tx || !receipt || receipt.status !== 'success') return { status: 404, body: { error: 'that transaction was not found, or it failed' } };
    const from = tx.from.toLowerCase();
    const moved = movedBy(tx, receipt, from).filter((m) => isBox(m.box));
    if (!moved.length) return { status: 404, body: { error: 'that transaction did not fund a box that has deposited yet. If the deposit is still waiting for a block, try again after it lands.' } };
    const hit = moved.find((m) => covers(firstDeposit(m.box), m.asset, m.amount, receipt.blockNumber));
    if (!hit) return { status: 404, body: { error: 'that transaction did not pay for the box\'s deposit: it must send the deposit\'s own asset, no later than the deposit, and cover its amount. A deposit funded in several transfers is credited from the explorer\'s list.' } };
    if (excluded.has(from)) return { status: 403, body: { error: 'this address does not earn' } };
    const code = await client.getCode({ address: from });
    if (!isPlain(code)) return { status: 403, body: { error: 'only an ordinary account that sent the funds itself can claim' } };
    db.prepare('INSERT INTO sf_claims (tx_hash, box, payer, source, time, block) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tx_hash) DO UPDATE SET block = excluded.block')
      .run(hash, hit.box, from, 'claim', nowSec(), Number(receipt.blockNumber));
    await resolveBoxes();
    return { status: 200, body: { ok: true, box: hit.box, address: boxPayer(hit.box) } };
  }

  /// Who paid for a box's deposit, from the explorer's list of what it was sent, for a box that has deposited and has no payer. It adds up what each
  /// account sent in the deposit's asset up to the deposit's block, and credits an account only when exactly one of them covers the deposit's amount:
  /// small sends from other accounts are not counted. (What contracts sent a box is not in the ETH list: a Tornado withdrawal or a move from the old chain is
  /// never credited this way. A token's transfers must all be in transactions the account signed itself.)
  const looked = new Map();
  let lookSeq = 0;
  // A call that hangs would hold up the whole scan loop, so each one is cut off after 20 seconds (and looked at again next cycle).
  async function fromExplorer(key, rawFetch = fetch) {
    const fetchImpl = (url) => rawFetch(url, { signal: AbortSignal.timeout(20_000) });
    const open = db.prepare(`SELECT DISTINCT refund FROM sf_deposits WHERE why = 'box' AND payer IS NULL AND NOT EXISTS (SELECT 1 FROM sf_claims c WHERE c.box = sf_deposits.refund AND c.block IS NOT NULL)`).all()
      .filter(({ refund }) => !db.prepare('SELECT 1 FROM sf_binds WHERE box = ?').get(refund))
      .sort((x, y) => (looked.get(x.refund) ?? 0) - (looked.get(y.refund) ?? 0)).slice(0, 20); // the ones looked at longest ago first, so boxes that cannot be credited do not hold the rest back
    for (const { refund } of open) {
      looked.set(refund, ++lookSeq);
      const dep = firstDeposit(refund);
      if (!dep) continue;
      try {
        const token = dep.asset === 1 ? null : String(p.tokens[dep.asset] ?? '').toLowerCase();
        if (dep.asset !== 1 && !token) continue;
        const r = await (await fetchImpl(`https://api.etherscan.io/v2/api?chainid=1&module=account&action=${token ? 'tokentx' : 'txlist'}&address=${refund}&startblock=0&endblock=${dep.block}&sort=asc&apikey=${key}`)).json();
        const list = Array.isArray(r?.result) ? r.result.filter((t) => String(t.to).toLowerCase() === refund && (token ? String(t.contractAddress).toLowerCase() === token : t.isError === '0')
          && BigInt(t.value) > 0n && Number(t.blockNumber) <= dep.block) : [];
        const sums = new Map();
        for (const t of list) {
          const from = String(t.from).toLowerCase(), s = sums.get(from) ?? { sum: 0n, block: 0, hashes: new Set() };
          s.sum += BigInt(t.value); s.block = Math.max(s.block, Number(t.blockNumber)); s.hashes.add(String(t.hash).toLowerCase()); sums.set(from, s);
        }
        const payers = [...sums].filter(([, s]) => covers(dep, dep.asset, s.sum, s.block));
        if (payers.length !== 1) continue;
        const [from, s] = payers[0];
        if (excluded.has(from)) continue;
        if (token) {
          const code = await client.getCode({ address: from });
          if (!isPlain(code)) continue;
          const signers = await Promise.all([...s.hashes].map(async (h) => String((await client.getTransaction({ hash: h }))?.from).toLowerCase()));
          if (signers.some((x) => x !== from)) continue;
        }
        db.prepare('INSERT OR IGNORE INTO sf_claims (tx_hash, box, payer, source, time, block) VALUES (?, ?, ?, ?, ?, ?)').run([...s.hashes].pop(), refund, from, 'explorer', nowSec(), s.block);
      } catch { /* looked at again next cycle */ }
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  /// Goes over the boxes' credits again under the rule above. Every stored claim is read from the chain again: one that
  /// paid for the deposit is kept (and stamped with the block its funds arrived in, so it counts), one that did not is dropped, and an explorer claim
  /// is dropped to be worked out again by fromExplorer. A deposit credited by a claim that no longer stands goes to the claim that does, or back to
  /// no one. By default it only reports; `apply` writes it. Binds are listed, never changed: a bind is a signature, and whether the box already held
  /// funds when it was made is for a person to look at (the report gives its time against the deposit's).
  async function reviewBoxes({ apply = false } = {}) {
    const claims = db.prepare('SELECT tx_hash, box, payer, source, time, block FROM sf_claims').all();
    const report = { claims: [], deposits: [], binds: [] };
    const kept = [];
    for (const c of claims) {
      let verdict = 'invalid', block = null;
      if (c.source === 'explorer') verdict = 'rederive';
      else {
        try {
          const [tx, receipt] = await Promise.all([client.getTransaction({ hash: c.tx_hash }), client.getTransactionReceipt({ hash: c.tx_hash })]);
          if (receipt.status === 'success' && tx.from.toLowerCase() === c.payer && movedBy(tx, receipt, c.payer).some((m) => m.box === c.box && covers(firstDeposit(c.box), m.asset, m.amount, receipt.blockNumber))) {
            verdict = 'ok'; block = Number(receipt.blockNumber);
          }
        } catch { verdict = 'unknown'; block = c.block; }
      }
      report.claims.push({ tx: c.tx_hash, box: c.box, payer: c.payer, source: c.source, verdict });
      if (verdict === 'ok' || (verdict === 'unknown' && block != null)) kept.push({ ...c, block });
      if (apply) {
        if (verdict === 'ok') db.prepare('UPDATE sf_claims SET block = ? WHERE tx_hash = ?').run(block, c.tx_hash);
        else if (verdict !== 'unknown') db.prepare('DELETE FROM sf_claims WHERE tx_hash = ?').run(c.tx_hash);
      }
    }
    const payerAfter = (box) => {
      const bound = db.prepare('SELECT address FROM sf_binds WHERE box = ?').get(box)?.address;
      const who = bound ?? kept.filter((c) => c.box === box).sort(claimOrder)[0]?.payer ?? null;
      return who && !excluded.has(who) ? who : null;
    };
    const credited = db.prepare(`SELECT block, log_index AS logIndex, time, refund, payer FROM sf_deposits WHERE why = 'box-claim'`).all();
    for (const d of credited) {
      const to = payerAfter(d.refund);
      if (to === d.payer) continue;
      report.deposits.push({ block: d.block, logIndex: d.logIndex, day: Math.floor(d.time / DAY), box: d.refund, from: d.payer, to });
      if (apply) db.prepare('UPDATE sf_deposits SET payer = ?, why = ? WHERE block = ? AND log_index = ?').run(to, to ? 'box-claim' : 'box', d.block, d.logIndex);
    }
    for (const b of db.prepare('SELECT box, address, time FROM sf_binds').all()) {
      const dep = firstDeposit(b.box);
      if (dep) report.binds.push({ box: b.box, address: b.address, boundAt: b.time, depositTime: dep.time, depositBlock: dep.block });
    }
    if (apply && report.deposits.length) snapKey = '';
    return report;
  }

  // ---- links: a person's bind or claim reaches only the service they posted it to. A second ledger over the same chain copies them from it.
  const exportLinks = () => ({
    binds: db.prepare('SELECT box, address, signature, time FROM sf_binds ORDER BY box').all(),
    claims: db.prepare('SELECT tx_hash, box, payer, source, time, block FROM sf_claims WHERE block IS NOT NULL ORDER BY tx_hash').all(),
  });
  // Takes the other service's records (it checked them when they arrived; a bind's signature is checked again here), and moves any Box
  // deposit they change. A bind here is never removed. Days a bucket has already paid are not recomputed.
  async function importLinks({ binds, claims } = {}) {
    if (!Array.isArray(binds) || !Array.isArray(claims)) throw new Error('links: binds and claims are needed');
    const touched = new Set();
    let skipped = 0;
    const putBind = db.prepare(`INSERT INTO sf_binds VALUES (?, ?, ?, ?) ON CONFLICT (box) DO UPDATE SET address = excluded.address, signature = excluded.signature, time = excluded.time
      WHERE sf_binds.address != excluded.address`);
    const putClaim = db.prepare(`INSERT INTO sf_claims (tx_hash, box, payer, source, time, block) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (tx_hash) DO UPDATE SET block = excluded.block WHERE sf_claims.block IS NULL`);
    for (const b of binds) {
      let who = null;
      if (ADDR.test(String(b?.box)) && ADDR.test(String(b?.address)) && SIG.test(String(b?.signature)) && Number.isInteger(b?.time)) {
        try { who = (await recoverMessageAddress({ message: bindMessage(b.box.toLowerCase(), b.address.toLowerCase()), signature: b.signature })).toLowerCase(); } catch { who = null; }
      }
      if (!who || who !== b.address.toLowerCase()) { skipped++; continue; }
      if (putBind.run(b.box.toLowerCase(), who, b.signature.toLowerCase(), b.time).changes) touched.add(b.box.toLowerCase());
    }
    for (const c of claims) {
      if (!(HASH.test(String(c?.tx_hash)) && ADDR.test(String(c?.box)) && ADDR.test(String(c?.payer)) && ['claim', 'explorer'].includes(c?.source) && Number.isInteger(c?.time) && Number.isInteger(c?.block))) { skipped++; continue; }
      if (putClaim.run(c.tx_hash.toLowerCase(), c.box.toLowerCase(), c.payer.toLowerCase(), c.source, c.time, c.block).changes) touched.add(c.box.toLowerCase());
    }
    const move = db.prepare('UPDATE sf_deposits SET payer = ?, why = ? WHERE block = ? AND log_index = ?');
    let moved = 0;
    for (const box of touched) {
      const who = boxPayer(box), to = who && !excluded.has(who) ? who : null;
      const why = to ? (db.prepare('SELECT 1 FROM sf_binds WHERE box = ?').get(box) ? 'box-bind' : 'box-claim') : 'box';
      for (const d of db.prepare(`SELECT block, log_index AS logIndex, payer FROM sf_deposits WHERE refund = ? AND why IN ('box-bind', 'box-claim')`).all(box)) {
        if (d.payer !== to) { move.run(to, why, d.block, d.logIndex); moved++; }
      }
    }
    if (moved) snapKey = '';
    return { changed: touched.size, moved, skipped };
  }

  async function cycle(explorerKey = null, links = null) {
    const tip = Number(await client.getBlockNumber()) - p.confirmations;
    let from = cursor().block + 1;
    for (let i = 0; i < maxChunksPerCycle && from <= tip; i++) {
      const to = Math.min(from + chunk - 1, tip);
      await scanChunk(from, to);
      from = to + 1;
    }
    await backfillCaps().catch((err) => log('Starfish caps backfill failed:', err?.shortMessage || err?.message || err));
    // before the explorer, so a box the other service has a payer for is not looked up again
    if (links) await links().then(importLinks).then((r) => { if (r.changed || r.skipped) log(`Starfish links: ${r.changed} boxes updated, ${r.moved} deposits moved, ${r.skipped} records refused`); })
      .catch((err) => log('Starfish links not read:', err?.message || err));
    if (explorerKey) await fromExplorer(explorerKey).catch(() => {});
    await resolveBoxes();
    refresh();
  }

  // params and excluded: what the ledger scores with, for lib/points-sfbucket.js, which pays from the same dayRows rows under the same terms.
  return { cycle, refresh, scanChunk, events, cursor, snapshot: () => snap, bind, claim, resolveBoxes, fromExplorer, reviewBoxes, exportLinks, importLinks, params: p, excluded };
}

// The links are which wallet stands behind a box, which the public pages do not say: they are served only to a caller with the shared token.
const MIN_TOKEN = 32;
export function linksSource({ url, token, fetchImpl = fetch }) {
  if (!url || String(token || '').length < MIN_TOKEN) return null;
  if (!/^https:\/\//.test(url)) return null;
  return async () => {
    const r = await fetchImpl(url, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`the links service answered ${r.status}`);
    return r.json();
  };
}
const sameToken = (header, token) => timingSafeEqual(createHash('sha256').update(String(header || '')).digest(), createHash('sha256').update(`Bearer ${token}`).digest());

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
  const shareToken = String(env.POINTS_STARFISH_LINKS_TOKEN || '');
  const links = linksSource({ url: env.POINTS_STARFISH_LINKS_URL, token: shareToken });
  if (env.POINTS_STARFISH_LINKS_URL && !links) log('Starfish: POINTS_STARFISH_LINKS_URL needs https and a POINTS_STARFISH_LINKS_TOKEN of 32 characters or more; links are not read');
  let timer = null, stopped = false;
  const loop = async () => {
    try { await sf.cycle(env.POINTS_STARFISH_ETHERSCAN_KEY || null, links); } catch (err) { log('Starfish scan cycle failed:', err?.shortMessage || err?.message || err); }
    if (!stopped) { timer = setTimeout(loop, 60_000); timer.unref?.(); }
  };
  if (run) {
    log('Starfish deposit points on');
    if (!env.POINTS_STARFISH_ETHERSCAN_KEY) log('Starfish: no POINTS_STARFISH_ETHERSCAN_KEY, so a box funded without a claim or a link is not credited from the explorer');
    loop();
  }
  const perMin = Number(env.POINTS_STARFISH_POSTS_PER_MIN) || 30;
  const posts = makeTokenBucket({ perMin, burst: perMin });
  function handle(url, res, req) {
    if (req?.method === 'POST' && (url.pathname === '/starfish/box-bind' || url.pathname === '/starfish/box-claim')) {
      if (!posts(senderKey(req, env))) { res.statusCode = 429; res.setHeader('Retry-After', '10'); res.end(JSON.stringify({ error: 'too many requests, try again shortly' })); return true; }
      (async () => {
        try {
          const body = await readJson(req);
          const r = await (url.pathname === '/starfish/box-bind' ? sf.bind(body || {}) : sf.claim(body || {}));
          res.statusCode = r.status; res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(r.body));
        } catch (err) { res.statusCode = 400; res.end(JSON.stringify({ error: String(err?.message || 'bad request').slice(0, 200) })); }
      })();
      return true;
    }
    // served only by the service people post to (no POINTS_STARFISH_LINKS_URL of its own) with a token set
    if (url.pathname === '/starfish/links' && shareToken.length >= MIN_TOKEN && !env.POINTS_STARFISH_LINKS_URL) {
      res.setHeader('Cache-Control', 'no-store');
      if (!sameToken(req?.headers?.authorization, shareToken)) { res.statusCode = 401; res.end(JSON.stringify({ error: 'not allowed' })); return true; }
      res.end(JSON.stringify(sf.exportLinks()));
      return true;
    }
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
