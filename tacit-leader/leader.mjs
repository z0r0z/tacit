// The tacit chain's leader: follows TacitBlocks on Ethereum, keeps tacit-block-node (the chain's state and the mempool wallets submit to) in
// step with it, and when it is this leader's turn builds a block from what is waiting and the forced queue, proves it, and lands it.
//
//   RPC_URL         an Ethereum JSON-RPC endpoint
//   TRACE_URL       endpoints that serve debug_traceTransaction (comma apart), for a block landed through another contract
//                   (default: RPC_URL's, then two public ones)
//   BLOCKS          the TacitBlocks contract
//   FROM_BLOCK      the block it was deployed in (where history is read from)
//   LEADER_KEY      the key that lands blocks (a seat holder's, or any key once the window has passed); needs a little ETH
//   NODE_BIN        tacit-block-node (default: ../contracts/sp1/confidential/tacit-block/node/target/release/tacit-block-node)
//   NODE_ADDR       where it serves wallets (default 127.0.0.1:8787); TACIT_NODE_ADMIN is the token its leader endpoints need
//   PROVER          'board' (Tacit's prover board: BOARD_URL, default https://api.tacit.finance, BOARD_TOKEN, BOARD_WAIT_SECS, then
//                   PROVER_FALLBACK, a command, if no proof that lands comes in time), 'stub' (a verifier that takes any proof, for
//                   tests) or a command that proves a guest input file, e.g.
//                   `tacit-block-gpu elf/tacit-block {stdin} --groth16`, leaving {stdin}.groth16 (0x proof, 0x public values)
//   MIN_SPENDS      build when this many spends are waiting (default 1)       MAX_WAIT_SECS   or when the oldest has waited this long (default 20)
//   POLL_SECS       how often it looks (default 6)                            ARCHIVE_DIR     every block built is kept here (blobs need it)
//   BATCH_GWEI      over this base fee a block waits for company (default 0.5) BATCH_TARGET    that many spends (default 4)
//   BATCH_WAIT_SECS but no longer than this (default 90): a payer is told "Sent" once the leader holds its spend, so the wait is its settling's
//   LEADER_CHAIN_SEED  the leader's chain keys (32 bytes, hex): every spend then pays it a fee as a note to its chain address, quoted on
//                   GET /fee and checked before a block takes the spend (fees.mjs has the terms, FEE_*); with none, no fee is asked
//   BLOB_URLS       where the data of a block another leader landed in blobs is read from, comma apart, each a URL with {hash} for the blob's versioned
//                   hash (default https://api.blobscan.com/blobs/{hash}; empty for none), tried in order after the block's own ARCHIVE_DIR file
//   BEACON_URL      a beacon node's REST address, tried after BLOB_URLS (its blob sidecars, found by the slot the block landed in; BEACON_GENESIS is
//                   the chain's genesis time, default mainnet's)                       BLOB_FETCH_SECS  one request's limit (default 20)
//   BLOB_RETRY_SECS the first wait before a block's blobs are read again after no source held them (default 15, doubling to 10 minutes)
//   FORCED_PER_BLOCK  the most forced entries a block takes beyond those the contract needs it to while the queue is no longer than a block holds (default 4;
//                   a longer queue is taken 16 at a time; 0 takes up to 16 at once)
//   FORCED_SOFT_SECS  an entry is left this long (default 30) before a block that has no other use for it takes it
//
// A block's data goes in calldata here; blob mode is built into the program, the contract and the node (`POST /build {blobs: true}`) and is
// switched on once the sender of blob transactions is. A block another leader landed with its data in blobs is read back from BLOB_URLS or
// BEACON_URL, and checked against the block's own public values before the node is told of it.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { decode, readLand, landCalldata, selector, encode, hexOf, bytesOf } from './abi.mjs';
import { makeRpc, send as sendTx, addressOf, num, suggestedTip } from './rpc.mjs';
import { feeTerms, readPrice, makeFeeDesk, admitPaying, blockReady, landCover } from './fees.mjs';
import { archiveEntry, loadArchive } from './archive.mjs';
import { hopsIn, hopKey, makeHopLedger, sweepHops } from './hops.mjs';
import { exitsIn, makeExitLedger, payExits as payExitsPass } from './exits.mjs';
import { makeAnnounceBook, withAnnounce, announceLeft, ANNOUNCER } from './announce.mjs';
import { makeLooks, pickLooks } from './look.mjs';
import { nodeEnv } from './node-env.mjs';
import { makeBoardProver } from '../worker-relay/src/lib/board-prover.js';
import { blobLists, makeBlobReader, makeRetries, MAINNET_GENESIS } from './blobs.mjs';
import { queueTake, backlogged, lowPriority } from './queue.mjs';
import { makeSeedKeeper, sendTurnCall, readyTurnCall } from './seed.mjs';
import { makeLandCheck } from './land-check.mjs';

// the newest Ethereum block this leader has seen something of its own depend on (a receipt, the block it built at): a candidate proof is not refused on a node's word about an older state
let seenBlock = 0;
const sawBlock = (h) => { if (h) seenBlock = Math.max(seenBlock, num(h)); };

// one transaction at a time from the leader's key, so the seed's, a sweep's, a landing's and the hops' never take the same nonce
let txLock = Promise.resolve();
// A sweep is sent without waiting for it to be mined (OVERLAP_SWEEP, on unless 0): the block that takes its deposit is built and proved meanwhile (the
// proof is what takes the time), and nothing else is sent, and no proof is accepted, before it is mined, so a nonce is never shared and a block never
// lands on a deposit that is not there. One that reverted leaves the block unlandable (the landing is estimated first and not sent): the next step builds
// again without it. Only a sweep of TAC already in its inbox overlaps: a permit's pull takes TAC its holder can still move until it is mined, so it is
// mined before its deposit counts and a block is built on it.
const unmined = new Map();                                // tx hash → the inbox it sweeps
const OVERLAP = process.env.OVERLAP_SWEEP !== '0';
async function minedAll() {
  for (const [h, box] of [...unmined]) {
    try {
      let r = null;
      for (let i = 0; i < 360 && !r; i++) {
        r = await rpc.call('eth_getTransactionReceipt', [h]);
        if (!r) await new Promise((ok) => setTimeout(ok, 1000));
      }
      // (one that reverted, or that was never mined, leaves its inbox to be swept again)
      sawBlock(r?.blockNumber);
      if (!r || r.status !== '0x1') { log(r ? { sweepReverted: h } : { sweepNotMined: h }); swept.delete(box); }
    } catch (e) { log({ sweepUnread: h, error: String(e?.message || e).slice(0, 160) }); swept.delete(box); }      // (an inbox already swept holds nothing, so no sweep of it is sent again)
    unmined.delete(h);
  }
}
const send = (...a) => { const r = txLock.then(async () => { await minedAll(); const receipt = await sendTx(...a); sawBlock(receipt.blockNumber); return receipt; }); txLock = r.catch(() => {}); return r; };
// runs fn when nothing else of the leader's is being sent, and sends nothing else until it returns (fn sends with sendTx itself)
const withTxLock = (fn) => { const r = txLock.then(async () => { await minedAll(); return fn(); }); txLock = r.catch(() => {}); return r; };
const sendNoWait = (rpcc, key, to, data, o, box) => {
  const r = txLock.then(async () => { await minedAll(); const { hash } = await sendTx(rpcc, key, to, data, { ...o, wait: false }); unmined.set(hash, box); return hash; });
  txLock = r.catch(() => {});
  return r;
};

const HERE = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const need = (k) => { if (!env[k]) throw new Error(`${k} is required`); return env[k]; };
// RPC_URL: one endpoint or several, comma apart (the first that answers is used; one that refuses, rate-limits or drops old logs is passed over)
const RPC_URL = need('RPC_URL');
const BLOCKS = need('BLOCKS').toLowerCase();
const FROM_BLOCK = Number(env.FROM_BLOCK || 0);
const KEY = need('LEADER_KEY');
const NODE_ADDR = env.NODE_ADDR || '127.0.0.1:8787';
const NODE_BIN = env.NODE_BIN || join(HERE, '../contracts/sp1/confidential/tacit-block/node/target/release/tacit-block-node');
const PROVER = env.PROVER || 'stub';
const MIN_SPENDS = Number(env.MIN_SPENDS || 1);
const MAX_WAIT = Number(env.MAX_WAIT_SECS || 20) * 1000;
const BATCH_GWEI = Number(env.BATCH_GWEI ?? 0.5), BATCH_TARGET = Number(env.BATCH_TARGET || 4), BATCH_WAIT = Number(env.BATCH_WAIT_SECS ?? 90) * 1000;
// At most this many of its own spends a block (MAX_SPENDS): with up to 16 entries of the queue beside them, a block's calldata stays under
// the 128 KB a node takes in one transaction (a spend's lists are about 2.4 KB). Blobs lift this.
const MAX_SPENDS = Number(env.MAX_SPENDS || 32);
// Launch cap: the most TAC (units of 1e-8) one shield may bring in through this leader (SHIELD_CAP, default 1,000 TAC; 0 for none). A
// larger one is dropped before its inbox is swept, its receipt saying so; its owner may still post it to Ethereum (force) or take it
// back. The contract has no cap: this is the leader's own, published with its fee (GET /fee `shieldCap`) so wallets refuse it first.
const SHIELD_CAP = BigInt(env.SHIELD_CAP ?? 100_000_000_000);
const POLL = Number(env.POLL_SECS || 6) * 1000;
const ARCHIVE = env.ARCHIVE_DIR || join(HERE, 'archive');
const ADMIN = env.TACIT_NODE_ADMIN || '';
const MEMO_LEN = 1152;
const MAX_FORCED = 16;
const CHAIN_SEED = env.LEADER_CHAIN_SEED || '';
const FEE_REFRESH = Number(env.FEE_REFRESH_SECS || 60) * 1000;
const FORCED_PER_BLOCK = Number(env.FORCED_PER_BLOCK ?? 4);
const FORCED_SOFT = Number(env.FORCED_SOFT_SECS ?? 30);
// FORCED_HOLD_SECS: queued entries wait up to this long to share one block, FORCED_TARGET of them go at once (queue.mjs `hold`); 0 takes them as they come
// FORCED_LAST: posters (addresses, comma apart) whose queued entries never start a block before the contract needs them taken
const FORCED_LAST = new Set((env.FORCED_LAST || '').toLowerCase().split(',').map((a) => a.trim()).filter(Boolean)), posters = new Map();
// FORCED_REPEAT: the same for any poster past this many of the recent entries; 0 for none
const FORCED_REPEAT = Number(env.FORCED_REPEAT || 0);
const FORCED_HOLD = Number(env.FORCED_HOLD_SECS || 0), FORCED_TARGET = Number(env.FORCED_TARGET || 16);
// the blob sources and the wait between tries (blobs.mjs): a block's blobs are read for as long as it takes, the leader taking no step meanwhile
const blobReader = makeBlobReader({
  urls: (env.BLOB_URLS ?? 'https://api.blobscan.com/blobs/{hash}').split(',').map((u) => u.trim()).filter(Boolean),
  beaconUrl: (env.BEACON_URL || '').replace(/\/$/, ''),
  genesis: Number(env.BEACON_GENESIS || MAINNET_GENESIS),
  timeoutMs: Number(env.BLOB_FETCH_SECS || 20) * 1000,
});
const blobRetry = makeRetries({ firstMs: Number(env.BLOB_RETRY_SECS || 15) * 1000 });

const rpc = makeRpc(RPC_URL);
// Traces have their own client, so a node that traces does not become the one every other call goes to.
const tracer = makeRpc(env.TRACE_URL || [...rpc.urls, 'https://eth.drpc.org', 'https://eth-mainnet.nodereal.io/v1/1659dfb40aa24bbb8153a677b98064d7']);
const me = addressOf(KEY);
const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));
const topic = (sig) => hexOf(keccak_256(new TextEncoder().encode(sig)));
const T_LANDED = topic('Landed(uint256,bytes32,bytes32,address)');
const T_FORCED = topic('Forced(uint256,address,bytes)');

async function view(sig, types, args = [], to = BLOCKS, via = rpc) {
  const data = hexOf(new Uint8Array([...selector(sig), ...encode(args.map(() => 'uint256'), args)]));
  const r = await via.call('eth_call', [{ to, data }, 'latest']);
  return decode(types, bytesOf(r));
}

// Hops landed are sent on into the confidential pool (TacitBlocks.sendHops; anyone may). What is owed is kept in a file next to the archive until the
// contract holds no more of it, and tried again with a growing rest: the one send made right after a landing, with nothing behind it, left a hop waiting
// whenever it failed (a node a block behind refuses the estimate), the leader restarted, or another leader landed the block.
const HOPS_FILE = join(ARCHIVE, 'owed-hops.json');
const hopLedger = makeHopLedger({
  read: () => { try { return readFileSync(HOPS_FILE, 'utf8'); } catch { return null; } },
  write: (text) => { mkdirSync(ARCHIVE, { recursive: true }); writeFileSync(`${HOPS_FILE}.tmp`, text); renameSync(`${HOPS_FILE}.tmp`, HOPS_FILE); },
});
const HOP_GRACE = Number(env.HOP_GRACE_SECS || 120) * 1000;        // a block another leader landed is left to it this long
const HOP_RECENT = Number(env.HOP_ARCHIVE_BLOCKS || 1000);          // blocks back, at a start, whose files are read for hops
const T_HOP_REFUSED = topic('HopRefused(uint256,bytes32)');
const hopsHeld = async (h) => BigInt(await rpc.call('eth_call', [{ to: BLOCKS, data: hexOf(new Uint8Array([...selector('hops(bytes32)'), ...bytesOf(h.key)])) }, 'latest']));
async function hopsSendOn(group) {
  const chainId = num(await rpc.call('eth_chainId'));
  const r = await send(rpc, KEY, BLOCKS, new Uint8Array([...selector('sendHops(uint256[],bytes32[])'), ...encode(['uint256[]', 'bytes32[]'], [group.map((h) => BigInt(h.value)), group.map((h) => h.commit)])]), { chainId });
  log({ hopsSent: group.length, tx: r.transactionHash });
  return (r.logs || []).filter((l) => String(l.address).toLowerCase() === BLOCKS.toLowerCase() && l.topics?.[0] === T_HOP_REFUSED)
    .map((l) => hopKey({ value: BigInt('0x' + String(l.data).slice(2, 66)), commit: '0x' + String(l.data).slice(66, 130) }));
}
const sweepOwed = () => sweepHops({ ledger: hopLedger, waiting: hopsHeld, sendOn: hopsSendOn, log }).catch((e) => log({ hopsSweepFailed: String(e?.message || e).slice(0, 200) }));
/// What the archive's files say landed: hops of the last HOP_RECENT blocks are owed again (the contract is asked before any is sent, so one long since sent on costs a read).
function hopsFromArchive(upTo) {
  let n = 0;
  for (let h = Math.max(1, upTo - HOP_RECENT + 1); h <= upTo; h++) {
    try { n += hopLedger.owe(hopsIn(JSON.parse(readFileSync(join(ARCHIVE, `${h}.json`), 'utf8')).lists?.hops || '0x'), { at: Date.now(), height: h }); } catch { /* no file, or not one that reads */ }
  }
  return n;
}

// Exits landed are paid out to their addresses (TacitBlocks.withdraw, which anyone may send): a holder needs no ETH to withdraw, and a payment to an
// address is not tied to any wallet of the payer's by a transaction of its own. An address stays listed until the contract owes it nothing, and what
// fails is tried again (exits.mjs): the one pass made right after a landing used to skip an exit for good (a holder's 151.9 TAC waited two days).
// (PAY_OUT_EXITS=0 leaves them to the holders.)
const PAY_OUT = env.PAY_OUT_EXITS !== '0';
const EXIT_RECENT = Number(env.EXIT_ARCHIVE_BLOCKS || 1000);
const exitLedger = makeExitLedger({ rest: Number(env.EXIT_REST_SECS || 300) * 1000 });
// Stealth exits (announce.mjs): a spend that carried an ERC-5564 announcement has it sent before its payout. ANNOUNCE_EXITS=0 leaves them out.
// ANNOUNCE_PQ=1 also sends ERC-8441 scheme 3 (post-quantum) ones, which the node takes only with TACIT_PQ_EXITS=1. The book is kept in a file next to
// the archive, so a restart between a landing and its payout still announces it; one whose exit was paid out by someone else is announced on its own
// (announceLeft) after ANNOUNCE_GRACE_SECS, and one that never lands is let go after ANNOUNCE_KEEP_HOURS.
const ANNOUNCE = env.ANNOUNCE_EXITS !== '0';
const ANNOUNCE_FILE = join(ARCHIVE, 'announce-book.json');
const ANNOUNCE_GRACE = Number(env.ANNOUNCE_GRACE_SECS || 120) * 1000;
const ANNOUNCE_KEEP = Number(env.ANNOUNCE_KEEP_HOURS || 168) * 3600e3;
const announceBook = makeAnnounceBook({
  pq: env.ANNOUNCE_PQ === '1',
  log,
  store: {
    read: () => (existsSync(ANNOUNCE_FILE) ? readFileSync(ANNOUNCE_FILE, 'utf8') : null),
    write: (text) => { mkdirSync(ARCHIVE, { recursive: true }); writeFileSync(`${ANNOUNCE_FILE}.tmp`, text); renameSync(`${ANNOUNCE_FILE}.tmp`, ANNOUNCE_FILE); },
  },
});
// what is owed is read through its own client: 8 seconds an endpoint and no retries before the next is asked, so a slow node does not outlast the pass's 30 s for the read
const owedRpc = makeRpc(RPC_URL, { retries: 0, timeoutMs: 8_000 });
const owedOf = async (to) => (await view('owed(address)', ['uint256'], [to], BLOCKS, owedRpc))[0];
const payOut = async (to) => {
  const chainId = num(await rpc.call('eth_chainId'));
  return (await send(rpc, KEY, BLOCKS, new Uint8Array([...selector('withdraw(address)'), ...encode(['address'], [to])]), { chainId })).transactionHash;
};
const announceOut = async (data) => {
  const chainId = num(await rpc.call('eth_chainId'));
  return (await send(rpc, KEY, env.ANNOUNCER || ANNOUNCER, data, { chainId })).transactionHash;
};
const payExits = async () => {
  if (PAY_OUT) await payExitsPass({
    ledger: exitLedger, log,
    owed: owedOf,
    pay: ANNOUNCE ? withAnnounce({ book: announceBook, owed: owedOf, announce: announceOut, pay: payOut, log }) : payOut,
  }).catch((e) => log({ payExitsFailed: String(e?.message || e).slice(0, 200) }));
  if (ANNOUNCE && announceBook.size()) {
    announceBook.expire(ANNOUNCE_KEEP);
    await announceLeft({ book: announceBook, pending: (to) => PAY_OUT && exitLedger.has(to), announce: announceOut, graceMs: ANNOUNCE_GRACE, log })
      .catch((e) => log({ announceLeftFailed: String(e?.message || e).slice(0, 200) }));
  }
};
/// What the archive's files say landed: exits of the last EXIT_RECENT blocks are listed (the contract is asked before any is paid, so one long since paid costs a read).
function exitsFromArchive(upTo) {
  let n = 0;
  for (let h = Math.max(1, upTo - EXIT_RECENT + 1); h <= upTo; h++) {
    try { n += exitLedger.owe(exitsIn(JSON.parse(readFileSync(join(ARCHIVE, `${h}.json`), 'utf8')).lists?.exits || '0x'), { fresh: false }); } catch { /* no file, or not one that reads */ }
  }
  return n;
}

// TacitBlocks.sweep for a deposit record (asset ‖ shares ‖ cx ‖ cy ‖ body ‖ amount) whose inbox holds its TAC, or, with a holder's
// permit for the inbox, TacitBlocks.sweepWithPermit, which pulls it (the leader pays the gas and takes the permit's fee); false if
// neither can be done yet; 'sent' when it was sent and not waited for (OVERLAP_SWEEP), true when it is mined.
const swept = new Set(), permitRefused = new Set();
async function sweepInbox(record, back, permit = null) {
  const r = bytesOf(record);
  const w = (i) => hexOf(r.subarray(32 * i, 32 * i + 32));
  const shareCount = BigInt(w(1)), amount = BigInt(w(5));
  const args = [shareCount, amount, w(2), w(3), w(4), back];
  const types = ['uint256', 'uint256', 'bytes32', 'bytes32', 'bytes32', 'bytes32'];
  const [box] = decode(['address'], bytesOf(await rpc.call('eth_call', [{ to: BLOCKS, data: hexOf(new Uint8Array([...selector('inbox(uint256,uint256,bytes32,bytes32,bytes32,bytes32)'), ...encode(types, args)])) }, 'latest'])));
  if (swept.has(box)) return false;
  const [tac] = await view('TAC()', ['address']);
  const [held] = decode(['uint256'], bytesOf(await rpc.call('eth_call', [{ to: tac, data: hexOf(new Uint8Array([...selector('balanceOf(address)'), ...encode(['address'], [box])])) }, 'latest'])));
  let data, permitPull = false;
  if (BigInt(held) >= amount * 10n ** 10n) {
    data = new Uint8Array([...selector('sweep(uint256,uint256,bytes32,bytes32,bytes32,bytes32)'), ...encode(types, args)]);
  } else if (permit && permit.back === back) {
    // the permit's fee pays this leader's gas for the sweep: one under its quote is not sent (the holder asks for the fee again)
    const least = desk?.sweepAccepted(Math.floor(Date.now() / 1000));
    if (least != null && BigInt(permit.fee) < least) { log({ permitFeeShort: box, fee: String(permit.fee), need: String(least) }); return false; }
    const pTypes = [...types, 'address', 'uint256', 'uint256', 'uint256', 'bytes32', 'bytes32'];
    data = new Uint8Array([...selector('sweepWithPermit(uint256,uint256,bytes32,bytes32,bytes32,bytes32,address,uint256,uint256,uint8,bytes32,bytes32)'),
      ...encode(pTypes, [...args, permit.owner, BigInt(permit.fee), BigInt(permit.deadline), BigInt(permit.v), permit.r, permit.s])]);
    // the permit's pull must succeed now: a simulation that reverts (a moved balance, a used permit with no allowance left) sends nothing
    // (the first refusal of each inbox is logged, with why: the same one is tried again each round, quietly)
    try { await rpc.call('eth_call', [{ from: me, to: BLOCKS, data: hexOf(data) }, 'latest']); }
    catch (e) { if (!permitRefused.has(box)) { permitRefused.add(box); log({ permitRefused: box, owner: permit.owner, error: String(e?.message || e).slice(0, 240) }); } return false; }
    permitPull = true;
  } else return false;
  swept.add(box);
  try {
    if (OVERLAP && !permitPull) {
      const hash = await sendNoWait(rpc, KEY, BLOCKS, data, { chainId: num(await rpc.call('eth_chainId')) }, box);
      log({ swept: box, shares: String(shareCount), amount: String(amount), permit: !!permit, tx: hash, sent: true });
      return 'sent';
    }
    const receipt = await send(rpc, KEY, BLOCKS, data, { chainId: num(await rpc.call('eth_chainId')) });
    log({ swept: box, shares: String(shareCount), amount: String(amount), permit: !!permit, tx: receipt.transactionHash });
    return true;
  } catch (e) {
    swept.delete(box);
    log({ sweepFailed: box, error: String(e.message || e) });
    return false;
  }
}

async function node(method, path, body) {
  const r = await fetch(`http://${NODE_ADDR}${path}`, { method, headers: { 'content-type': 'application/json', ...(ADMIN ? { authorization: `Bearer ${ADMIN}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${j.error || r.status}`);
  return j;
}

const words = (pv) => Array.from({ length: pv.length / 32 }, (_, i) => hexOf(pv.subarray(32 * i, 32 * i + 32)));
const chunks = (b, n) => Array.from({ length: b.length / n }, (_, i) => hexOf(b.subarray(n * i, n * i + n)));

/// What /landed takes for a block, from the lists it published.
function landedBody(pv, l, spends = 0) {
  return { words: words(pv), leaves: chunks(bytesOf(l.leaves), 32), memos: chunks(bytesOf(l.memos), MEMO_LEN), nullifiers: l.nullifiers, ...(spends ? { spends } : {}) };
}

let syncedTo = FROM_BLOCK - 1;
let nodeHeight = 0;
const forced = new Map();

async function logs(address, topics, from, to) {
  const out = [];
  for (let a = from; a <= to; a += 4000) out.push(...(await rpc.call('eth_getLogs', [{ address, topics, fromBlock: '0x' + a.toString(16), toBlock: '0x' + Math.min(a + 3999, to).toString(16) }])));
  return out;
}

/// The lists of a block that landed with its data in blobs and has no file here: read from the blob sources and checked against its public values.
/// When none holds them the block is looked for again after a wait that doubles, and the error that stops this step says nothing more (it was logged here).
async function readBlobBlock(height, call, lg) {
  try {
    const slotOf = async () => num((await rpc.call('eth_getBlockByNumber', [lg.blockNumber, false])).timestamp);
    const r = await blobLists({ openings: call.lists.blobs, publicValues: call.publicValues, reader: blobReader, slotOf });
    blobRetry.clear(height);
    log({ blobsRead: height, blobs: r.blobs, outputs: r.leaves.length / 32, via: r.via });
    return { leaves: r.leaves, memos: r.memos, nullifiers: r.nullifiers };
  } catch (e) {
    const wait = blobRetry.failed(height);
    log({ blobsUnread: height, error: String(e?.message || e).slice(0, 160), ...(e?.attempts ? { sources: e.attempts } : {}), retryInSecs: Math.ceil(wait / 1000) });
    throw Object.assign(new Error(`block ${height} keeps its data in blobs and they are not read yet`), { quiet: true });
  }
}

/// Reads the blocks that landed since the last look and replays them into the node, and the forced queue's entries.
async function sync() {
  // a block whose blobs no source held is looked for again after its wait, and the leader takes no step until it is read
  if (blobRetry.pending() > 0) throw Object.assign(new Error('waiting to read a block\'s blobs again'), { quiet: true });
  let head = num(await rpc.call('eth_blockNumber'));
  if (head <= syncedTo) return;
  // up to the head; a public RPC answers from several nodes, and one a block behind refuses logs up to another's head, so the read steps back a
  // block at a time (three at most) and what was read is what counts as synced
  let forcedLogs, landedLogs;
  for (let back = 0; ; back++) {
    try {
      forcedLogs = await logs(BLOCKS, [T_FORCED], syncedTo + 1, head);
      landedLogs = await logs(BLOCKS, [T_LANDED], syncedTo + 1, head);
      break;
    } catch (e) {
      if (!/beyond current head|block range/i.test(String(e?.message || e))) throw e;
      // the node answering is behind: nothing older to step back to (or stepped back enough) is read on the next pass, with no error
      if (back >= 3 || head - 1 <= syncedTo) return;
      head -= 1;
    }
  }
  for (const lg of forcedLogs) { forced.set(num(lg.topics[1]), decode(['bytes'], bytesOf(lg.data))[0]); posters.set(num(lg.topics[1]), '0x' + String(lg.topics[2]).slice(26).toLowerCase()); }
  for (const lg of landedLogs) {
    const height = num(lg.topics[1]);
    if (height <= nodeHeight) continue;
    const tx = await rpc.call('eth_getTransactionByHash', [lg.transactionHash]);
    // the call that landed is the one the contract's own Landed event describes (state, then note root)
    const data = String(lg.data || '');
    const expect = data.length >= 130 ? { state: '0x' + data.slice(2, 66), noteRoot: '0x' + data.slice(66, 130) } : null;
    // (a landing made through another contract is read from its trace)
    const call = await readLand(tx, expect, { blocks: BLOCKS, traceOf: () => tracer.call('debug_traceTransaction', [lg.transactionHash, { tracer: 'callTracer' }]) });
    if (!call) throw new Error(`block ${height} was landed by a call this leader cannot read (${lg.transactionHash})`);
    let lists = call.lists;
    if (lists.blobs.length) {
      const f = join(ARCHIVE, `${height}.json`);
      if (existsSync(f)) {
        const a = JSON.parse(readFileSync(f, 'utf8'));
        lists = { ...lists, leaves: bytesOf(a.lists.leaves), memos: bytesOf(a.lists.memos), nullifiers: a.lists.nullifiers };
      } else lists = { ...lists, ...(await readBlobBlock(height, call, lg)) };
    }
    // owed before anything that can fail below, and left to its own leader for a while: it sends its hops on itself, right after landing
    try { hopLedger.owe(hopsIn(call.lists.hops), { at: Date.now() + HOP_GRACE, height }); } catch (e) { log({ hopsNotKept: height, error: String(e.message || e) }); }
    if (ANNOUNCE) try { announceBook.landed(call.lists.exits); } catch (e) { log({ announceNotNoted: height, error: String(e.message || e) }); }
    await node('POST', '/landed', landedBody(call.publicValues, lists));
    nodeHeight = height;
    log({ synced: height, by: lg.topics[2] && '0x' + lg.topics[2].slice(26) });
    // kept on disk, so a restart can rebuild from the disk (the leader's own blocks are kept when it builds them)
    try {
      const f = join(ARCHIVE, `${height}.json`);
      if (!existsSync(f)) { mkdirSync(ARCHIVE, { recursive: true }); writeFileSync(`${f}.tmp`, JSON.stringify(archiveEntry(call.publicValues, { ...lists, hops: call.lists.hops }, num(lg.blockNumber)))); renameSync(`${f}.tmp`, f); }
    } catch (e) { log({ archiveNotKept: height, error: String(e.message || e) }); }
  }
  syncedTo = head;
}

// PROVER=board: the block goes to Tacit's prover board (BOARD_URL's /prover/jobs, with BOARD_TOKEN) as public work any community machine
// that proves the 'tacit-block' program may race for; the first proof a simulated landing of this very block accepts is used. A proof
// that would not land is refused (and counts against its maker), so the board can add provers but never a wrong block. If none comes
// within BOARD_WAIT_SECS, PROVER_FALLBACK (a command, as PROVER would be) proves it.
const BOARD_URL = (env.BOARD_URL || 'https://api.tacit.finance').replace(/\/$/, '');
const BOARD_WAIT = Number(env.BOARD_WAIT_SECS || 900) * 1000;
let board = null;
const listsOf = (l) => ({ leaves: bytesOf(l.leaves), memos: bytesOf(l.memos), nullifiers: l.nullifiers, anchors: l.anchors, deposits: bytesOf(l.deposits), exits: bytesOf(l.exits), hops: bytesOf(l.hops), claims: bytesOf(l.claims), blobs: bytesOf(l.blobs), migrations: bytesOf(l.migrations), migrationTotals: bytesOf(l.migrationTotals) });
/// bincode(SP1Stdin { buffer, ptr: 0, proofs: [] }) for the node's guest input (its buffers, each as the guest's read_vec reads it).
function sp1Stdin(file) {
  const f = bytesOf(file), dv = new DataView(f.buffer, f.byteOffset, f.byteLength);
  const n = dv.getUint32(0, true), bufs = [];
  for (let i = 0, at = 4; i < n; i++) { const len = dv.getUint32(at, true); bufs.push(f.subarray(at + 4, at + 4 + len)); at += 4 + len; }
  const out = new Uint8Array(24 + bufs.reduce((t, b) => t + 8 + b.length, 0)), ov = new DataView(out.buffer);
  let off = 0;
  const u64 = (v) => { ov.setBigUint64(off, BigInt(v), true); off += 8; };
  u64(bufs.length);
  for (const b of bufs) { u64(b.length); out.set(b, off); off += b.length; }
  u64(0);
  u64(0);
  return out;
}
async function boardApi(method, path, body) {
  const r = await fetch(BOARD_URL + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${env.BOARD_TOKEN || ''}` }, body: body ? JSON.stringify(body) : undefined });
  return r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
}
async function proveOnBoard(built) {
  board ||= makeBoardProver({
    post: (b) => boardApi('POST', '/prover/jobs', b),
    status: (id) => boardApi('GET', `/prover/jobs?id=${encodeURIComponent(id)}`),
    cancel: (id, reason) => boardApi('POST', '/prover/jobs/cancel', { jobId: id, reason }),
    race: (jobId, worker, ok) => boardApi('POST', '/prover/jobs/race', { jobId, worker, ok }),
    verify: async () => false,
    waitMs: BOARD_WAIT, log: (m) => log({ board: m }),
  });
  const lists = listsOf(built.lists);
  // a proof is this block's only if the contract would land it now: the same public values, and a simulated land from this leader (land-check.mjs: a revert counts only at or after the parent's landing)
  const landable = makeLandCheck({ rpc, floor: () => Math.max(syncedTo, seenBlock) });
  const check = async ({ publicValues, proof }) => {
    if (String(publicValues).toLowerCase() !== String(built.publicValues).toLowerCase()) return false;
    await minedAll();                                           // (a sweep still being mined is what the block's deposit waits for)
    let data;
    try { data = hexOf(landCalldata(bytesOf(publicValues), bytesOf(proof), lists)); } catch { return false; }
    return landable({ from: me, to: BLOCKS, data });
  };
  const r = await board.prove({ stdin: sp1Stdin(built.stdin), cls: 'public', program: 'tacit-block', cycleLimit: 2_000_000_000, gasLimit: 1e12, label: 'tacit-block', check });
  return r.proof;
}

async function prove(built) {
  if (PROVER === 'stub') return '0x';
  if (PROVER === 'board') {
    try { return await proveOnBoard(built); } catch (e) {
      if (!env.PROVER_FALLBACK) throw e;
      log({ boardMissed: String(e.message || e).slice(0, 200), fallback: true });
    }
  }
  const command = PROVER === 'board' ? env.PROVER_FALLBACK : PROVER;
  mkdirSync(ARCHIVE, { recursive: true });
  const file = join(ARCHIVE, `pending-${Date.now()}.stdin`);
  writeFileSync(file, bytesOf(built.stdin));
  await new Promise((res, rej) => {
    const p = spawn('sh', ['-c', command.replaceAll('{stdin}', file)], { stdio: ['ignore', 'inherit', 'inherit'] });
    p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`the prover exited ${c}`))));
  });
  const [proof, pv] = readFileSync(`${file}.groth16`, 'utf8').trim().split('\n');
  if (pv.trim() !== built.publicValues) throw new Error('the prover committed other public values than the block');
  return proof.trim();
}

let firstSeen = null;

// An epoch's turns are drawn from the beacon randomness of the first block of its first SEED_BLOCKS in which anyone keeps it
// (TacitSeats.turn): kept by no one in time, the epoch has no leader. A leader keeps it as the epoch begins (seed.mjs).
// Its window is a few blocks, so it reads and sends through its own client: each endpoint is given 5 seconds and no retries before the next
// is asked (the leader's own client waits 45 seconds and tries again, which is right for a landing and outlasts this window).
const seedRpc = makeRpc(RPC_URL, { retries: 0, timeoutMs: 5_000 });
let seedChain = null;
let seedTurnsAt = null;
const seedTurns = async () => (seedTurnsAt ??= (await view('TURNS()', ['address'], [], BLOCKS, seedRpc))[0]);
const seedView = async (sig, types, args = []) => view(sig, types, args, await seedTurns(), seedRpc);
const seedKeeper = makeSeedKeeper({
  blockNumber: async () => num(await seedRpc.call('eth_blockNumber')),
  terms: async () => {
    const [[slot], [epochSlots], [seedBlocks]] = await Promise.all([
      seedView('SLOT_BLOCKS()', ['uint256']), seedView('EPOCH_SLOTS()', ['uint256']), seedView('SEED_BLOCKS()', ['uint256']),
    ]);
    return { len: Number(slot) * Number(epochSlots), seedBlocks: Number(seedBlocks) };
  },
  hasSeats: async (next) => (next ? BigInt((await seedView('seatAt(uint256,bool)', ['address'], [0, 1]))[0]) !== 0n : BigInt((await seedView('seats()', ['uint256']))[0]) !== 0n),
  seedOf: async (e) => (await seedView('seedAt(uint256)', ['bytes32'], [e]))[0],
  withLock: withTxLock,
  // the call has a few blocks to land in: its tip follows the going rate, from 1 gwei (a landing is paid more by the call's cost than this),
  // and its gas limit is fixed (seed.mjs)
  sendTurn: async () => {
    seedChain ??= num(await seedRpc.call('eth_chainId'));
    return sendTurnCall(seedRpc, KEY, await seedTurns(), { chainId: seedChain });
  },
  // the same call, read for while the epoch ends, so it goes out on the epoch's first block with no read first
  readyTurn: async () => {
    seedChain ??= num(await seedRpc.call('eth_chainId'));
    return readyTurnCall(seedRpc, KEY, await seedTurns(), { chainId: seedChain });
  },
  log,
});

// The fee: quoted on the node (GET /fee) from Ethereum's base fee and TAC's price in the confidential pool, refreshed every FEE_REFRESH_SECS
let desk = null;
async function quoteFee() {
  const blk = await rpc.call('eth_getBlockByNumber', ['latest', false]);
  const price = await readPrice(async (to, data) => rpc.call('eth_call', [{ to, data }, 'latest']), desk.terms).catch(() => null);
  const q = { ...desk.quote({ now: Math.floor(Date.now() / 1000), baseFee: BigInt(blk.baseFeePerGas || 0), price, tip: await suggestedTip(rpc) }), shieldCap: String(SHIELD_CAP), pqExits: ANNOUNCE && env.ANNOUNCE_PQ === '1', stealthExits: ANNOUNCE };
  await node('POST', '/fee', q);
  return q;
}

// Spends seen to pay the fee (by id): each is opened once; one that does not pay is refused, its receipt saying so
const paying = new Set();

const unfundedSince = new Map();
const DROP_UNFUNDED = Number(env.DROP_UNFUNDED_SECS || 3600) * 1000;
// An unfunded shield is looked at less often the longer it waits (look.mjs), and of the ones that have waited a while only so many have their inboxes swept in a step
// (each sweep is a few reads of Ethereum, per way back it was sent with).
const looks = makeLooks();
const SWEEPS_PER_STEP = Number(env.SWEEPS_PER_STEP || 8);
const LOOKS_PER_STEP = Number(env.LOOKS_PER_STEP || 64);          // shields whose deposit is read in one step at most (the rest on later steps)

// A restart rebuilds the node from the blocks on this disk when they are the whole chain: every block from 1 to the contract's height is there, each
// starts where the one before ended, the first from the empty chain's state and the last at the contract's own state, and no forced entry waits (its
// text is in the logs). Anything less and the logs are read from FROM_BLOCK as before. Blocks the disk gives are checked by the node as any are.
async function replayArchive() {
  const [[height], [queued], [done]] = await Promise.all([view('height()', ['uint256']), view('queued()', ['uint256']), view('queueDone()', ['uint256'])]);
  if (!(height > 0n) || queued !== done) return log({ archiveSkipped: height > 0n ? 'a forced entry waits' : 'the chain is empty' });
  const seq = loadArchive(Number(height), (h) => { try { return readFileSync(join(ARCHIVE, `${h}.json`), 'utf8'); } catch { return null; } });
  if (!seq.ok) return log({ archiveSkipped: seq.why });
  const [onchain] = await view('state()', ['bytes32']), start = (await node('GET', '/state')).state;
  if (seq.first !== start || seq.last !== onchain) return log({ archiveSkipped: 'its blocks do not lead from the empty chain to the contract\'s state' });
  for (const b of seq.blocks) {
    await node('POST', '/landed', landedBody(b.pv, b.lists, b.spends));
    nodeHeight = b.height;
  }
  syncedTo = num(await rpc.call('eth_blockNumber'));
  log({ replayedFromArchive: seq.blocks.length, syncedTo });
}

// When each waiting queue entry was posted (the contract's `queuedAt`, fixed once written): read once, kept until the queue has passed the entry.
const queuedAtOf = new Map();
async function queuedAts(from, n) {
  for (const k of [...queuedAtOf.keys()]) if (k < from) queuedAtOf.delete(k);
  const need = [];
  for (let i = from; i < from + n; i++) if (!queuedAtOf.has(i)) need.push(i);
  await Promise.all(need.map(async (i) => queuedAtOf.set(i, Number((await view('queuedAt(uint256)', ['uint256'], [i]))[0]))));
  return queuedAtOf;
}

// what waited when the node last stopped (its TACIT_NODE_MEMPOOL file) is admitted again once, after the first sync has replayed the chain
let restored = false, lowGasAt = 0;
async function step() {
  await sync();
  await sweepOwed();
  await payExits();
  if (!restored) { restored = true; log({ restored: await node('POST', '/restore', {}).catch((e) => ({ error: String(e.message || e) })) }); }
  const [done, queued, lastLanded, window_, forceDelay] = await Promise.all([
    view('queueDone()', ['uint256']), view('queued()', ['uint256']), view('lastLanded()', ['uint256']), view('WINDOW()', ['uint256']), view('FORCE_DELAY()', ['uint256']),
  ]).then((r) => r.map((x) => Number(x[0])));
  const ids = (await node('GET', '/mempool')).spends;
  const pendingOf = (d) => view('pending(bytes32)', ['address', 'uint256', 'uint256'], [hexOf(keccak_256(bytesOf(d.deposit)))]);
  // (a deposit already on Ethereum is not refused for a fee that moved a little: see fees.mjs desk.check)
  if (desk) await admitPaying({ desk, node, paying, ids, funded: async (d) => BigInt((await pendingOf(d))[0]) !== 0n, log });
  const pool = await node('POST', '/pending', {});
  if (ANNOUNCE) announceBook.take(pool.spends);
  // the launch cap, before any inbox is swept for a shield over it
  const over = SHIELD_CAP > 0n ? pool.spends.filter((d) => d.deposit && BigInt('0x' + String(d.deposit).replace(/^0x/, '').slice(320, 384)) > SHIELD_CAP).map((d) => d.id) : [];
  if (over.length) {
    await node('POST', '/drop', { ids: over, reason: `this leader takes shields of at most ${Number(SHIELD_CAP) / 1e8} TAC for now: post it to Ethereum yourself, or take it back` });
    pool.spends = pool.spends.filter((d) => !over.includes(d.id));
    log({ overCap: over.length });
  }
  const fees = desk ? { only: pool.spends.map((s) => s.id).filter((id) => paying.has(id)) } : {};
  // a spend that takes a deposit in lands only if that deposit is waiting on Ethereum (and not queued behind a forced entry the block does not reach)
  const exclude = [];
  const t0 = Date.now(), shields = pool.spends.filter((d) => d.deposit);
  // (one not looked at this step is unfunded as far as this step goes, and stays held out of the block)
  const toLook = pickLooks(looks, shields, t0, LOOKS_PER_STEP);
  for (const d of shields) if (!toLook.includes(d)) exclude.push(d.id);
  // (a read that fails leaves its shield out of this step only: it is looked at again on a later one)
  const looked = await Promise.all(toLook.map(async (d) => [d, await pendingOf(d).catch((e) => { log({ shieldUnread: d.id, error: String(e?.message || e).slice(0, 160) }); return null; })]));
  let sweeps = 0;
  for (const [d, read] of looked) {
    if (!read) { exclude.push(d.id); continue; }
    const [from0] = read;
    let from = from0;
    // a shield paid to its inbox (the confidential pool's unwrap pays one): sweep it in once it holds the deposit, trying each way
    // back it was sent with
    const backs = [...new Set([...(d.backs || []), ...(d.permit?.back ? [d.permit.back] : [])])];
    for (const back of BigInt(from) === 0n ? backs : []) {
      if (looks.aged(d.id, t0) && sweeps >= SWEEPS_PER_STEP) break;
      sweeps++;
      // (a permit with bad fields, or a failing read, leaves this one unfunded, to be dropped in time: it must not stop the block for the rest)
      let ok = false;
      try { ok = await sweepInbox(d.deposit, back, d.permit); } catch (e) { log({ sweepError: d.id, error: String(e?.message || e).slice(0, 200) }); }
      if (ok) { [from] = await pendingOf(d); if (BigInt(from) === 0n && ok === 'sent') from = 1n; break; }          // (sent, not yet mined: its block is proved meanwhile and lands after it)
    }
    if (BigInt(from) === 0n) {
      exclude.push(d.id);
      unfundedSince.set(d.id, unfundedSince.get(d.id) ?? Date.now());
      looks.saw(d.id, t0, false);
    } else { unfundedSince.delete(d.id); looks.saw(d.id, t0, true); }
  }
  looks.prune(new Set(pool.spends.map((s) => s.id)));
  // a shield whose deposit has not come within DROP_UNFUNDED_SECS is dropped, so unfunded ones cannot fill the mempool
  const stale = [...unfundedSince].filter(([, t]) => Date.now() - t > DROP_UNFUNDED).map(([id]) => id);
  if (stale.length) {
    await node('POST', '/drop', { ids: stale });
    for (const id of stale) unfundedSince.delete(id);
    log({ dropped: stale.length });
  }
  const waiting = pool.spends.filter((s) => !exclude.includes(s.id) && (!fees.only || fees.only.includes(s.id))).length + pool.settles.length;
  // the queue's entries this block takes: a few at a time as they come, oldest first, and always the ones the contract needs it to (queue.mjs)
  const entries = [];
  let blk = null, plan = null, late = false;
  if (queued > done) {
    blk = await rpc.call('eth_getBlockByNumber', ['latest', false]);
    const at = await queuedAts(done, Math.min(queued - done, MAX_FORCED));
    const queuedAt = (i) => at.get(i);
    const now = num(blk.timestamp);
    const margin = Number(env.LAND_MARGIN_SECS ?? BOARD_WAIT / 1000 + 120);
    plan = queueTake({ done, queued, queuedAt, now, forceDelay, maxForced: MAX_FORCED, perBlock: FORCED_PER_BLOCK, softAge: FORCED_SOFT, margin, hold: FORCED_HOLD, target: FORCED_TARGET, low: (i) => lowPriority(i, posters, { last: FORCED_LAST, repeat: FORCED_REPEAT }) });
    late = backlogged({ done, queued, queuedAt, now, forceDelay, window: window_ });
    for (let i = done; i < done + plan.take; i++) {
      if (!forced.has(i)) throw new Error(`queue entry ${i} is not among the events read`);
      entries.push(forced.get(i));
    }
  }
  if (!waiting && !entries.length) { firstSeen = null; return; }
  firstSeen ??= Date.now();
  // at once while gas is cheap; when it is dear, a short wait for other spends to share the block (fees.mjs blockReady)
  blk ??= await rpc.call('eth_getBlockByNumber', ['latest', false]);
  if (!blockReady({ waiting, forced: entries.length, firstSeen, now: Date.now(), baseFee: BigInt(blk.baseFeePerGas || 0), minSpends: MIN_SPENDS, maxWaitMs: MAX_WAIT, batchGwei: BATCH_GWEI, target: BATCH_TARGET, waitMs: BATCH_WAIT })) return;
  // whose turn it is: the leader, or anyone once the window has passed with no block, or once the queue has waited past FORCE_DELAY + WINDOW
  const now = num(blk.timestamp);
  if (now < lastLanded + window_ && !late) {
    const [lead] = await view('turn()', ['address'], [], (await view('TURNS()', ['address']))[0]);
    if (BigInt(lead) !== 0n && lead.toLowerCase() !== me.toLowerCase()) { log({ waiting: 'not this leader\'s turn', lead }); return; }
  }
  // a block is proved only if its landing can be paid for: a wallet that cannot would have it proved (the board's provers work for it) and refused at the send,
  // again each round. Waiting spends and forced entries stay as they are; the next step builds as soon as the wallet holds enough.
  const short = landCover({ have: await rpc.call('eth_getBalance', [me, 'latest']), base: BigInt(blk.baseFeePerGas || 0), tip: await suggestedTip(rpc), gas: BigInt(env.LAND_GAS || 500_000) });
  if (short) {
    if (Date.now() - lowGasAt > 60_000) { lowGasAt = Date.now(); log({ lowGas: me, have: String(short.have), need: String(short.need), waiting: 'the leader wallet cannot pay for a landing' }); }
    return;
  }
  sawBlock(blk.number);
  const built = await node('POST', '/build', { time: now, queue: entries.map((e) => hexOf(e)), max: MAX_SPENDS, exclude, ...fees });
  log({ built: nodeHeight + 1, spends: built.includes.length, queueTaken: built.queueTaken, queueOffered: entries.length, queueDue: plan?.overdue ?? 0, queueLeft: queued - done - entries.length, ...(late ? { backlogged: true } : {}) });
  const proof = await prove(built);
  const pv = bytesOf(built.publicValues);
  const l = built.lists;
  const lists = listsOf(l);
  mkdirSync(ARCHIVE, { recursive: true });
  writeFileSync(join(ARCHIVE, `${nodeHeight + 1}.json`), JSON.stringify({ publicValues: built.publicValues, lists: l, includes: built.includes }));
  const chainId = num(await rpc.call('eth_chainId'));
  let receipt;
  try {
    receipt = await send(rpc, KEY, BLOCKS, landCalldata(pv, bytesOf(proof), lists), { chainId });
  } catch (e) {
    log({ landFailed: String(e.message || e) });
    firstSeen = null;
    return;
  }
  // the block's hops are owed from here on, before anything below can throw; they are sent on together, and tried again by every step until sent
  try { hopLedger.owe(hopsIn(l.hops), { at: Date.now(), height: nodeHeight + 1 }); } catch (e) { log({ hopsNotKept: nodeHeight + 1, error: String(e.message || e) }); }
  await node('POST', '/landed', landedBody(pv, lists));
  nodeHeight += 1;
  firstSeen = null;
  log({ landed: nodeHeight, tx: receipt.transactionHash, gas: num(receipt.gasUsed) });
  await sweepOwed();
  if (PAY_OUT) exitLedger.owe(exitsIn(l.exits));
  if (ANNOUNCE) try { announceBook.landed(l.exits); } catch (e) { log({ announceNotNoted: nodeHeight, error: String(e.message || e) }); }
  await payExits();
}

async function main() {
  const [chainHeight] = await view('height()', ['uint256']);
  log({ leader: me, blocks: BLOCKS, chainHeight: Number(chainHeight) });
  const [lander] = [BLOCKS];
  const [tacAsset] = await view('TAC_ASSET()', ['bytes32']);
  const child = spawn(NODE_BIN, ['serve', String(num(await rpc.call('eth_chainId'))), `${lander}@${NODE_ADDR}`], { stdio: ['ignore', 'inherit', 'inherit'], env: nodeEnv(env, { TACIT_NODE_ASSET: tacAsset }) });
  child.on('exit', (c) => { log({ nodeExited: c }); process.exit(1); });
  const stopNode = () => child.kill();
  process.on('exit', stopNode);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopNode(); process.exit(0); });
  for (let i = 0; i < 120; i++) { try { await fetch(`http://${NODE_ADDR}/state`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  if (CHAIN_SEED) {
    const [chain] = await view('CHAIN()', ['bytes32']);
    desk = makeFeeDesk({ seed: CHAIN_SEED, chain, asset: tacAsset, terms: feeTerms(env) });
    log({ fee: await quoteFee().then((q) => q.fee) });
    setInterval(() => quoteFee().catch((e) => log({ feeNotQuoted: String(e.message || e) })), FEE_REFRESH);
  } else await node('POST', '/fee', { fee: '0', shieldCap: String(SHIELD_CAP), pqExits: ANNOUNCE && env.ANNOUNCE_PQ === '1', stealthExits: ANNOUNCE });
  await replayArchive().catch((e) => log({ archiveReplayFailed: String(e.message || e) }));        // (never fatal: the logs are read for what it did not give)
  try { const [h] = await view('height()', ['uint256']); log({ hopsOwedFromArchive: hopsFromArchive(Number(h)), owed: hopLedger.items().length });
    if (PAY_OUT) log({ exitsFromArchive: exitsFromArchive(Number(h)) }); } catch (e) { log({ hopsArchiveUnread: String(e.message || e) }); }
  // the epoch's seed has a window of a few blocks: watched on its own, not between a block's proving and landing
  setInterval(() => seedKeeper.keep().catch((e) => log({ seedNotKept: String(e.message || e) })), 3000);
  for (;;) {
    try { await step(); } catch (e) { if (!e?.quiet) log({ error: String(e.message || e), ...(e && e.attempts && e.attempts.length > 1 ? { endpoints: e.attempts } : {}) }); }
    // between steps the node's mempool is looked at each second (a local read): a spend that arrives starts the next step at once, so a payment
    // is built into a block within a second of the leader taking it, not up to POLL later
    const since = Date.now(), had = await node('GET', '/mempool').then((m) => (m.spends || []).length + (m.settles || []).length, () => 0);
    while (Date.now() - since < POLL) {
      await new Promise((r) => setTimeout(r, 1000));
      const now = await node('GET', '/mempool').then((m) => (m.spends || []).length + (m.settles || []).length, () => 0);
      if (now > had) break;
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
