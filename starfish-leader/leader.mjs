// TacitBlocks v2's leader: follows TacitBlocksV2 on Ethereum, keeps tacit-node-v2 (the chain's state and the mempool wallets submit to) in step
// with it, and on its turn, or when the forced queue is backlogged, builds a block from what waits and the queue, proves it on both legs, lands it
// and pays out its exits, tips included.
//
//   RPC_URL         Ethereum JSON-RPC endpoints, comma apart: the first that answers is used, and one that refuses, rate-limits or has dropped old
//                   logs is passed over; every call is bounded
//   TRACE_URL       endpoints that serve debug_traceTransaction or trace_transaction (comma apart), for a block landed through another contract
//                   (default: RPC_URL's). Every transaction the leader sends goes to RPC_URL and fits the public mempool (131,072 bytes) and the
//                   per-transaction gas cap (16,777,216): it needs no block builder
//   BLOCKS          the TacitBlocksV2 contract           FROM_BLOCK  the Ethereum block it was deployed in (where its history is read from)
//   LEADER_KEY      the key that lands blocks and pays exits out (it needs ETH for gas); FEE_TO whom its blocks pay tips to (default: its address;
//                   never the contract or a token it holds, which `land` refuses)
//   REGISTRAR_KEY   an optional key of its own that sends the address registrations (a small balance is enough: REGISTRAR_MIN_WEI, default 0.002 ETH,
//                   is where they stop). Unset, they go out from LEADER_KEY under its lock; set, a registration that is never mined can hold up no
//                   landing, because it and the landings no longer share a nonce. Never given to the provers or the node
//   NODE_BIN        tacit-node-v2 (default ../contracts/starfish/node/target/release/tacit-node-v2)
//   NODE_ADDR       where the node serves wallets (default 127.0.0.1:8797); TACIT_NODE_ADMIN is the token its leader routes take (default: one
//                   drawn at random at each start and handed to the node: the node gives those routes to no one without a token), and the node is
//                   given the TACIT_NODE_* settings and nothing else of the leader's (its keys stay here)
//   PROVER_ZIREN    the hash leg's prover, which writes its proof and the transactions that settle it ({out}.calls), and PROVER_SP1 the SP1 leg's:
//                   'stub' (an empty proof, for a verifier that takes any) or a command template (provers.mjs); PROVE_SECS bounds each (default 3600).
//                   The commands are given what a process needs and the legs' own settings (provers.mjs proverEnv), and PROVER_ENV names more
//                   (comma apart); never LEADER_KEY, TACIT_NODE_ADMIN or the RPC endpoints. A block proven and not landed is landed again while
//                   `land` would take it (within TIME_WINDOW of its time, on the state it was built on): a failed settlement or landing
//                   transaction is never a reason to prove it again
//   GUEST_EXEC_ZIREN, GUEST_EXEC_SP1  the guest gate (guest-gate.mjs): command templates that execute a block's input on each leg's pinned ELF, without
//                   proving, before the block is proven or anything is paid for; exit 42 is the guest refusing the input, and the block is then
//                   narrowed or held. Unset: no execution (the key cap is held either way). GUEST_EXEC_SECS bounds each (default 600)
//   ZIREN_LAND      the hash leg's settlement before `land`: 'builtin' (the leader sends the prover's calls, or the two-step build's, one transaction
//                   after another from its key, ziren.mjs), a command template (provers.mjs), or unset for a verifier that checks a proof within
//                   `land`; ZIREN_LAND_SECS bounds a command (default 900). ZIREN_VERIFIER: the contract whose verify(0x, digest) the step must
//                   leave true, for a verifier 0 that names none (one that does, SHRINK(), whose code hash it holds, is the one used). Every other
//                   leg checks its proof before the settlement is paid for: the SP1 leg takes only proofs for its verifier's version, which begin
//                   with the first four bytes of that verifier's VERIFIER_HASH
//   RECLAIM_MARGIN_SECS  a deposit is taken in only if it cannot be reclaimed before the block's time plus this (default the contract's TIME_WINDOW,
//                   the latest a block may land after its time, so no deposit a block takes in can be reclaimed before it lands, however long it is
//                   proven); every deposit a block takes in is read again right before its landing is sent, LAND_SLACK_SECS (default 60) ahead. A
//                   deposit is the contract's by its record and its refund address, and the landing names the refund address of each it takes in
//   LAND_MARGIN_SECS  how long a block may take from its building to its landing (default the contract's TIME_WINDOW, the latest it may land): a
//                   queue entry that the contract would judge overdue by then (by the block's time, or the clock less OVERDUE_SLACK) is taken.
//                   Before the hash leg is settled and again before `land`, a block is held to what `land` would refuse from the latest block's
//                   time to LAND_SLACK_SECS later (whose turn it is, its time within TIME_WINDOW, the queue it reaches) and built again if it
//                   would be refused. A chain stuck by the
//                   contract's rule (nothing landed for SKIP_AFTER while the first entry no block reached waited overdue for all of it, which only
//                   an entry no block can read causes) gets a block that passes over every entry overdue by its time, unread; once it lands, the
//                   spends of those entries go back to the node's mempool, which takes the honest ones again
//   The node takes the caps the contract holds in force (governance's `setCaps`; `capsAt` the block's time), which every block names: a deposit
//   that would take its pool past its cap waits, and a queued one is passed over, its deposit staying pending
//   DEPOSIT_CONFIRMATIONS  how many blocks a Deposited event must be under the head before its deposit counts (default 0: once it is mined)
//   MIN_SPENDS (1), MAX_WAIT_SECS (20), BATCH_GWEI (0: batch at any gas price), BATCH_TARGET (4), BATCH_WAIT_SECS (90)  when a block is built (fees.mjs blockReady)
//   SUBSIDY_BUDGET_WEI  what the leader may pay in a day (a sliding 24 hours) toward blocks whose tips do not cover their landing; unset: no limit.
//                   A block whose tips (what the node says the spends it takes are worth to this leader) cover its cost is always built; a forced
//                   entry that is due is built whatever it costs, and counts. MIN_BALANCE_WEI: nothing is built while the wallet holds less.
//                   SOFT_LIMITS=1 (the demo days): the budget and the minimum balance only log a `softLimit` warning and never stop a build; the pause and the landing wallet check stay hard.
//                   PAUSE_FILE (default ARCHIVE_DIR/PAUSE) or LEADER_PAUSED=1: build nothing (a block already proven is still landed). A restart
//                   starts the day's count again
//   LEADER_SEATS (0)  how many seats of the seats this leader's own key holds (0 to 10): it takes them when the wallet holds a seat's TAC and its ETH
//                   floor and the gas, one at a time, and never gives one up (seat.mjs)
//   MAX_SPENDS      a block's own spends at most (default 45); LAND_BYTES the calldata a landing may take (default 120000, so it is one
//                   transaction of the public mempool), PROOF_BYTES what its proofs take of that (default 1024): the node sizes a block's own
//                   spends to what is left beside the queue entries it takes
//   BLOCK_KEYS      the most nullifier keys a block is built with, 3 to 45 (unset: the contract's 45 alone), for how long a block takes to
//                   prove: its own spends and the queue entries it need not read yet are trimmed to it; the entries the contract obliges
//                   it to read (up to MAX_FORCED, three keys each) are read whatever it says (guest-gate.mjs)
//   POLL_SECS       how often it looks (default 6); LOG_LAG_BLOCKS  logs are read this many blocks behind the head (default 2)
//   HOLD_FORCED (default on; 0 builds at once for any entry): entries not yet due wait for one that is, or for a block built for spends, so a stranger's cheap entry
//                   does not make the leader pay a whole landing
//   PULL_NODE, PULL_TOKEN  for a leader that takes no connection in: poll another leader's node for its waiting spends (GET /spends, with the peer token that node
//                   sets as TACIT_NODE_PEER_TOKEN) and give them to this node
//   PEER_NODES     other seat holders' nodes (https origins on a DNS name, comma apart): each spend waiting in this node is also posted to them (mirror.mjs)
//   FORCED_YIELD_SECS (default 0, never): a second leader sets this to leave due queue entries to the house. With no spend of its own waiting, and not
//                   leading the slot, it builds for an entry only once nothing has landed for WINDOW + this many seconds (an hour is a sensible value),
//                   so two leaders do not prove the same block; the chain still never waits on it, because after that time it builds
//   FORCED_PER_BLOCK (0: every entry whose Forced event has been read, up to MAX_FORCED), FORCED_SOFT_SECS (30)  how the forced queue is taken
//                   (../tacit-leader/queue.mjs): a number above 0 takes that many a block beyond those due within LAND_MARGIN_SECS. Either way a
//                   block reaches every entry that could be overdue by the latest it may land, so no entry posted before it is built can make it
//                   late, however many are posted and however long it is proven
//   LAND_GAS        the gas a landing takes at most, for the check that the wallet can pay it (default 45000000 with a landing step, else 16777216);
//                   once a block is proven with ZIREN_LAND=builtin and LAND_GAS unset, its own settlement's calls not yet mined (each at the gas it
//                   names, else one transaction's cap) and one transaction for `land`. ZIREN_PROOF=zk names the zero-knowledge shrink
//                   (prove-ziren-zk-leg.sh), whose settlement takes more transactions: the default LAND_GAS is then 70000000 (fees.mjs too)
//   ARCHIVE_DIR     every block seen to land is kept here, with what else the leader follows (follow.json): a restart replays from it
//   USE_CHECK       1 (beta chain only, off by default: the alpha has no `check`; needs LENS, the chain's TacitV2Lens) asks the lens's free `check(lander, publicValues)` before each call of the hash leg's
//                   settlement and before `land`, and stops on an answer no passing of time undoes (check.mjs); a clock-dependent refusal is only logged.
//   PAY_OUT_EXITS   0 leaves exits to their holders; EXIT_REST_SECS (300), EXIT_ARCHIVE_BLOCKS (1000) as the live leader's. An exit to the
//                   contract or a token it holds is never paid (the contract keeps what it credits them), so it is not listed. An exit worth less
//                   (at PRICE_*) than PAYOUT_DUST_GAS (default 100000) at the gas price of the last fee quote is left to its holder (anyone may send
//                   `withdraw`), FEE_TO's own aside, and a payout whose estimate is over PAYOUT_GAS (default 250000) is not sent; each is sent
//                   with a gas limit of at most PAYOUT_GAS and at least PAYOUT_GAS_FLOOR (default 120000: an estimate taken before the credit is
//                   visible is too low for the payout that follows, and gas not used is not paid for)
//   When TURNS is TacitSeats, this leader also keeps each epoch's seed (turn() in the epoch's first blocks, ../tacit-leader/seed.mjs); a TURNS
//   that names one leader (FixedTurns) has no seed to keep.
//   FEE_*, PRICE_*, MIN_TIP_*, FEE_REFRESH_SECS (60)  the tips it suggests and takes (fees.mjs)
//   ANNOUNCE_EXITS (on; 0 leaves them out), ANNOUNCER, ANNOUNCE_GRACE_SECS (120), ANNOUNCE_KEEP_HOURS (168)  a spend that carried an ERC-5564
//                   announcement of its exit to a one-time address has it sent once the block that pays it has landed (announce.mjs): at once for
//                   a block this leader landed, after the grace for any other; the book is kept in the archive folder, so a restart between a
//                   landing and its announcement still announces it, and one that never lands is let go after the keep
//   REGISTRY, REGISTER, REGISTER_PER_HOUR, REGISTER_MAX_GWEI, REGISTER_SECS (5)  the registrations wallets hand the node, sent to the ERC-6538
//                   registry from the leader's key, and the node's address book kept full from the registry (registry.mjs)

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak_256, sha256, concatBytes } from '../dapp/vendor/tacit-deps.min.js';
import * as tacSpx from './tac-spx.mjs';
import { refillPass } from './refill.mjs';
import { makeRpc, send as sendTx, addressOf, num, suggestedTip } from '../tacit-leader/rpc.mjs';
import { makeSeedKeeper, sendTurnCall, readyTurnCall } from '../tacit-leader/seed.mjs';
import { makeExitLedger, payExits as payExitsPass } from '../tacit-leader/exits.mjs';
import { queueTake, backlogged } from '../tacit-leader/queue.mjs';
import { nodeEnv } from '../tacit-leader/node-env.mjs';
import { bytesOf, hexOf, calldata, calldataOf, decode, returned, topic, eventArgs, readLand, publishedLand, callTraceFromParity, landCalldata, landRefusal, stuckAt, wordOf, errorName, capsOf, DEPOSIT_LEN } from './abi.mjs';
import { archiveEntry, loadArchive } from './archive.mjs';
import { exitsIn, movesIn, splitKey } from './exits.mjs';
import { proveBoth, zirenLand, zirenDigest, stopAll, proverEnv } from './provers.mjs';
import { settlementStillCurrent } from './settlement-state.mjs';
import { makeExec, fitBlock, blockKeys } from './guest-gate.mjs';
import { chainCheck } from './check.mjs';
import { settle, twoStep, readCalls, zirenVerified, fitsMempool, settlementGas, TX_GAS_CAP } from './ziren.mjs';
import { peerOrigins, mirrorSpends, pullSpends } from './mirror.mjs';
import { feeTerms, quote, blockReady, landCover, payoutGas, worthWei, blockCostWei, blockPays, subsidyLedger, shortfallAccount, forcedYields, medianBaseFee } from './fees.mjs';
import { makeRegistrar } from './registry.mjs';
import { readLogs, mayGiveUp, allBehind } from './reads.mjs';
import { followStore } from './follow-store.mjs';
import { heldStore } from './held-store.mjs';
import { makeSeatTaker } from './seat.mjs';
import { makeAnnounceBook, announceLeft, announcedOn, ANNOUNCER, ETH_ASSET } from './announce.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const need = (k) => { if (!env[k]) throw new Error(`${k} is required`); return env[k]; };
const BLOCKS = need('BLOCKS').toLowerCase();
const FROM_BLOCK = Number(env.FROM_BLOCK || 0);
const KEY = need('LEADER_KEY');
const rpc = makeRpc(need('RPC_URL'));
// traces have their own client, so a node that traces does not become the one every other call goes to
const tracer = makeRpc(env.TRACE_URL || rpc.urls);
const me = addressOf(KEY).toLowerCase();
const FEE_TO = (env.FEE_TO || me).toLowerCase();
const NODE_ADDR = env.NODE_ADDR || '127.0.0.1:8797';
const NODE_BIN = env.NODE_BIN || join(HERE, '../contracts/starfish/node/target/release/tacit-node-v2');
// (the node gives its leader routes only to the bearer of a token, so one is drawn when none is given, and handed to the node)
const ADMIN = env.TACIT_NODE_ADMIN || randomBytes(32).toString('hex');
const PROVER_ZIREN = env.PROVER_ZIREN || 'stub', PROVER_SP1 = env.PROVER_SP1 || 'stub';
const PROVER_ENV = proverEnv(env);
const ZIREN_LAND = env.ZIREN_LAND || '';
const GUEST_EXEC = [env.GUEST_EXEC_ZIREN || '', env.GUEST_EXEC_SP1 || ''], GUEST_EXEC_MS = Number(env.GUEST_EXEC_SECS || 600) * 1000;
// a queue the guests refused is not executed again on every pass: it is looked at again when anything it was judged on changes, or after a while
let guestBlocked = null;
let openIdle = null;
let zirenVerifier = (env.ZIREN_VERIFIER || '').toLowerCase();
const PROVE_MS = Number(env.PROVE_SECS || 3600) * 1000, ZIREN_LAND_MS = Number(env.ZIREN_LAND_SECS || 900) * 1000;
// (the margins' defaults are the contract's TIME_WINDOW, read at the start)
let RECLAIM_MARGIN = env.RECLAIM_MARGIN_SECS == null ? null : Number(env.RECLAIM_MARGIN_SECS);
const LAND_SLACK = Number(env.LAND_SLACK_SECS ?? 60);
// (the settlement's calls still to send are each mined in an Ethereum block or more: the check before they are paid for looks that far ahead too)
const SETTLE_STEP_SECS = Number(env.SETTLE_STEP_SECS ?? 12);
let LAND_MARGIN = env.LAND_MARGIN_SECS == null ? null : Number(env.LAND_MARGIN_SECS);
const CONFIRMATIONS = Number(env.DEPOSIT_CONFIRMATIONS || 0);
const MIN_SPENDS = Number(env.MIN_SPENDS || 1), MAX_WAIT = Number(env.MAX_WAIT_SECS || 20) * 1000;
const BATCH_GWEI = Number(env.BATCH_GWEI ?? 0), BATCH_TARGET = Number(env.BATCH_TARGET || 4), BATCH_WAIT = Number(env.BATCH_WAIT_SECS ?? 90) * 1000;
const BLOCK_KEYS = blockKeys(env.BLOCK_KEYS);
// (a spend has a key at least, so no more spends than BLOCK_KEYS are asked for, or counted toward what a block's tips pay)
const MAX_SPENDS = Math.min(Number(env.MAX_SPENDS || 45), BLOCK_KEYS ?? Infinity);
const SUBSIDY_BUDGET = env.SUBSIDY_BUDGET_WEI ? BigInt(env.SUBSIDY_BUDGET_WEI) : null, MIN_BALANCE = env.MIN_BALANCE_WEI ? BigInt(env.MIN_BALANCE_WEI) : null;
const LAND_BYTES = Number(env.LAND_BYTES || 120_000), PROOF_BYTES = Number(env.PROOF_BYTES || 1024);
const POLL = Number(env.POLL_SECS || 6) * 1000;
const SEATS_WANT = Number(env.LEADER_SEATS || 0);
const USE_CHECK = env.USE_CHECK === '1';   // beta chain only: ask its lens's free `check(lander, publicValues)` before each streaming send and before `land` (starfish-leader/check.mjs)
const LENS = USE_CHECK ? need('LENS').toLowerCase() : '';
const LOG_LAG = Number(env.LOG_LAG_BLOCKS ?? 2);
const HOLD_FORCED = env.HOLD_FORCED !== '0';
const FORCED_YIELD = Number(env.FORCED_YIELD_SECS ?? 0);
const FORCED_PER_BLOCK = Number(env.FORCED_PER_BLOCK ?? 0), FORCED_SOFT = Number(env.FORCED_SOFT_SECS ?? 30);
const LAND_GAS = BigInt(env.LAND_GAS || (ZIREN_LAND ? (env.ZIREN_PROOF === 'zk' ? 70_000_000 : 45_000_000) : 16_777_216));
/// What the held block's settlement and landing may still take, for the wallet check.
const heldGas = (h) => (env.LAND_GAS || !h.calls ? LAND_GAS : settlementGas(h.calls, h.progress.mined) + BigInt(TX_GAS_CAP));
const ARCHIVE = env.ARCHIVE_DIR || join(HERE, 'archive');
const PROVE_DIR = join(ARCHIVE, 'prove');
// what the leader has paid out of its own pocket in the last day outlives a restart (a price change needs one): the budget is not handed back by it
const SUBSIDY_FILE = join(ARCHIVE, 'subsidy.json');
const ledger = subsidyLedger(undefined, {
  load: () => (existsSync(SUBSIDY_FILE) ? JSON.parse(readFileSync(SUBSIDY_FILE, 'utf8')) : []),
  save: (rows) => { mkdirSync(ARCHIVE, { recursive: true }); writeFileSync(`${SUBSIDY_FILE}.tmp`, JSON.stringify(rows)); renameSync(`${SUBSIDY_FILE}.tmp`, SUBSIDY_FILE); },
});
// (a block that carries no spend and is built only for a due queue entry is the chain's own cost, kept apart: shortfallAccount in fees.mjs)
const FORCED_FILE = join(ARCHIVE, 'subsidy-forced.json');
const forcedLedger = subsidyLedger(undefined, {
  load: () => (existsSync(FORCED_FILE) ? JSON.parse(readFileSync(FORCED_FILE, 'utf8')) : []),
  save: (rows) => { mkdirSync(ARCHIVE, { recursive: true }); writeFileSync(`${FORCED_FILE}.tmp`, JSON.stringify(rows)); renameSync(`${FORCED_FILE}.tmp`, FORCED_FILE); },
});
const PAUSE_FILE = env.PAUSE_FILE || join(ARCHIVE, 'PAUSE');
const isPaused = () => env.LEADER_PAUSED === '1' || existsSync(PAUSE_FILE);
const FEE_REFRESH = Number(env.FEE_REFRESH_SECS || 60) * 1000;
const DEPOSIT_READS = 32;                    // deposits whose events have come confirmed, read in one step at most (the rest on the next)
const lpMode = env.TAC_SPX_TIDE === '1' ? tacSpx.config(env) : null;
const terms = feeTerms(env);
if (lpMode) {
  if (FEE_TO !== me || USE_CHECK || env.PAY_OUT_EXITS === '0' || env.SOFT_LIMITS === '1' || SUBSIDY_BUDGET == null || SUBSIDY_BUDGET < 0n)
    throw Error('TAC/SPX requires leader-owned fees, exit retries, hard limits and an explicit subsidy budget, without the beta lens');
  // Quote a lone send at launch. Larger batches require measured traffic or an operator subsidy.
  terms.batch = BigInt(env.FEE_BATCH || 1);
  if (terms.batch < 1n || terms.batch > BigInt(MAX_SPENDS) || terms.spendGas < 0n || terms.blockGas <= 0n ||
      !Number.isFinite(FEE_REFRESH) || FEE_REFRESH < 5000 || FEE_REFRESH > 180000) throw Error('invalid TAC/SPX fee settings');
  terms.proofWei = lpMode.proof;
  terms.spendGas += lpMode.retryGas;
  terms.tacDiscountBps = 0n;
  terms.floorBps = 10000n;
  terms.floors = [0n, BigInt(env.MIN_TIP_LP || 0), 0n, 0n];
  terms.prices = [null, null, null, null];
}
const noCaps = '0x' + 'f'.repeat(64);
let pricedAt = 0, lpBusy = false, reserveWarned = 0;
const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));
const said = (e) => { const s = String(e?.message || e); const name = errorName(e?.rpc?.data); return (name ? `${name}: ` : '') + s.slice(0, 240); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let chainId, WINDOW, FORCE_DELAY, RECLAIM_AFTER, MAX_FORCED, VERIFIER_COUNT, OVERDUE_SLACK, TIME_WINDOW, SKIP_AFTER, TURNS, TOKENS = [];

async function view(name, args = [], { contract = 'TacitBlocksV2', to = BLOCKS, via = rpc } = {}) {
  return returned(contract, name, await via.call('eth_call', [{ to, data: hexOf(calldata(contract, name, args)) }, 'latest']));
}
const one = async (...a) => (await view(...a))[0];
/// Until when the contract owes no queued entry (a day after its last pass-over). A read that fails answers 0: every entry is owed, the stricter rule.
const openUntil = () => one('openUntil').then(Number, () => 0);
const latestTime = () => rpc.call('eth_getBlockByNumber', ['latest', false]).then((b) => num(b.timestamp));

// one transaction at a time from the leader's key, so a landing's, its landing step's and the payouts' never take the same nonce
let txLock = Promise.resolve();
const withTxLock = (fn) => { const r = txLock.then(fn); txLock = r.catch(() => {}); return r; };
// (a call not mined is no longer silent: each 90 s it waits, a line names its nonce; and a failed read of its receipt is looked at again, never a reason to sign it twice)
const stalled = (s) => log({ txStalled: { nonce: s.nonce, secs: s.secs, hashes: s.hashes.length }, ...(s.readError ? { receiptReadError: s.readError } : {}) });
const send = (to, data) => withTxLock(() => sendTx(rpc, KEY, to, data, { chainId, giveUpWhenNonceTaken: true, keepPolling: true, onStall: stalled }));
// (within the lock: the hash leg's settlement and the landing, one after another with consecutive nonces)
// (the V1 leader sends from this key too: a call whose nonce it took is signed again at the next one, not waited on)
const sendNow = (to, data, { gas = null } = {}) => sendTx(rpc, KEY, to, data, { chainId, gas, giveUpWhenNonceTaken: true, keepPolling: true, onStall: stalled });

async function node(method, path, body) {
  const r = await fetch(`http://${NODE_ADDR}${path}`, {
    method, headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN}` }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(120_000),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${j.error || r.status}`);
  return j;
}

const T_LANDED = topic('TacitBlocksV2', 'Landed'), T_PUBLISHED = topic('TacitBlocksV2', 'Published'), T_FORCED = topic('TacitBlocksV2', 'Forced'), T_DEPOSITED = topic('TacitBlocksV2', 'Deposited');
const QUEUE_DOMAIN = new TextEncoder().encode('tacit-v2-queue');
const word = (v) => { const o = new Uint8Array(32); let x = BigInt(v); for (let i = 31; i >= 0; i--) { o[i] = Number(x & 0xffn); x >>= 8n; } return o; };
const listsJson = (l) => ({ leaves: hexOf(bytesOf(l.leaves)), memos: hexOf(bytesOf(l.memos)), nullifiers: l.nullifiers.map((n) => hexOf(bytesOf(n))), anchors: l.anchors.map((n) => hexOf(bytesOf(n))), deposits: hexOf(bytesOf(l.deposits)), exits: hexOf(bytesOf(l.exits)), migrations: hexOf(bytesOf(l.migrations || '0x')), migrationTotals: hexOf(bytesOf(l.migrationTotals || '0x')) });

// (an endpoint that refuses a range or an answer's size is asked for fewer blocks: reads.mjs; the width that went through is kept between passes)
const logSpan = { n: 4000, good: 0 };
async function logs(topics0, from, to) {
  return readLogs((m, p) => rpc.call(m, p), { address: BLOCKS, topics: [topics0] }, from, to, { span: logSpan, log });
}

// ──────────────────── following the contract ────────────────────

let syncedTo = FROM_BLOCK - 1, nodeHeight = 0;
// Every pass reads again the REREAD blocks behind the cursor (a public endpoint answers from several nodes, and a log a lagging one left out of one read
// shows in a later one): a log read once is kept by (block, index) until it is older than twice the window, so it is handled once.
const REREAD = Number(env.REREAD_BLOCKS || 64);
let unreadAt = 0;
const LOG_TRIES = 200, tries = new Map();   // passes a log may fail before it is given up on
const handled = new Map();     // "block:logIndex" → block number, for the logs read in the last two windows
const forced = new Map();      // queue index → { payload, by }: what was posted and who posted it, from Forced events, until the chain passes it
const deposits = new Map();    // "record:refund" → when it may be reclaimed, from mined Deposited events, until a block takes the record in
const young = new Map();       // "record:refund" → the Ethereum block its event is in, until it is DEPOSIT_CONFIRMATIONS under the head
// a pending deposit as the contract keeps it: its record and its refund address, and its key there (keccak256 of the record and the address as a word)
const kept = (record, refund) => `${hexOf(bytesOf(record))}:${String(refund).toLowerCase()}`;
const unkept = (k) => { const [record, refund] = k.split(':'); return { record, refund }; };
const pendingKey = (record, refund) => hexOf(keccak_256(concatBytes(bytesOf(record), word(BigInt(refund)))));

const heldFile = heldStore(ARCHIVE);        // the block proven and not landed (held.json): kept while it waits, so a restart does not lose its proving
const followFiles = followStore(ARCHIVE);   // follow.json, and each forced payload in a file of its own: a pass writes only what is new
function keepFollowing() {
  try { followFiles.save({ syncedTo, height: nodeHeight, forced, deposits, young }); } catch (e) { log({ followNotKept: said(e) }); }
}

/// Keeps a landed block on the disk (a file already there for the height is replaced only by one with other public values).
function archive(height, pv, lists, extra = {}) {
  const f = join(ARCHIVE, `${height}.json`);
  try {
    const entry = archiveEntry(pv, lists, extra);
    if (existsSync(f) && JSON.parse(readFileSync(f, 'utf8')).publicValues === entry.publicValues) return;
    mkdirSync(ARCHIVE, { recursive: true });
    writeFileSync(`${f}.tmp`, JSON.stringify(entry));
    renameSync(`${f}.tmp`, f);
  } catch (e) { log({ archiveNotKept: height, error: said(e) }); }
}

/// Tells the node a block landed, and lets go of what it took: the queue's entries it passed and the deposits it took in. Its exits are owed.
async function landedInNode(height, pv, lists, { fresh = true, own = false } = {}) {
  await node('POST', '/landed', { publicValues: hexOf(bytesOf(pv)), lists: listsJson(lists) });
  nodeHeight = height;
  const queueAt = Number(BigInt(wordOf(pv, 10)));
  for (const i of [...forced.keys()]) if (i < queueAt) forced.delete(i);
  // every deposit kept for a record the block took in is one spend's, which no block takes again
  const d = bytesOf(lists.deposits), taken = new Set();
  for (let i = 0; i < d.length; i += DEPOSIT_LEN) taken.add(hexOf(d.subarray(i, i + DEPOSIT_LEN)));
  for (const m of [deposits, young]) for (const k of [...m.keys()]) if (taken.has(unkept(k).record)) m.delete(k);
  if (PAY_OUT) exitLedger.owe(payable([...exitsIn(lists.exits), ...movesIn(lists.migrationTotals)]), { fresh });
  if (ANNOUNCE) try { announceBook.landed(lists.exits, { own }); } catch (e) { log({ announceNotNoted: height, error: said(e) }); }
}

/// The call trace of a transaction, in callTracer's shape: debug_traceTransaction's, else trace_transaction's (for endpoints that serve only that).
async function traceOf(hash) {
  try { return await tracer.call('debug_traceTransaction', [hash, { tracer: 'callTracer' }]); } catch (e) {
    const flat = await tracer.call('trace_transaction', [hash]).catch(() => null);
    const t = callTraceFromParity(flat);
    if (!t) throw e;
    return t;
  }
}

/// A block another leader (or this one) landed: read from what the contract received (its own calldata, or the call to it a trace shows),
/// checked against its Landed event (the public values hash to its `words`, which name its state and note root) and against the lists those words
/// commit, then replayed by the node, which refuses it unless the replay reaches the state the proof committed. A block that cannot be read so
/// stops the leader here, so nothing after it is followed on a misreading.
async function follow(lg) {
  const e = eventArgs('TacitBlocksV2', 'Landed', lg);
  const height = Number(e.height);
  if (height <= nodeHeight) return;
  if (height !== nodeHeight + 1) throw new Error(`block ${height} landed and the node is at ${nodeHeight}: an earlier landing was not read`);
  const tx = await rpc.call('eth_getTransactionByHash', [lg.transactionHash]);
  if (!tx) throw new Error(`the transaction that landed block ${height} is not to be had (${lg.transactionHash})`);
  const expect = { state: e.state, noteRoot: e.noteRoot, words: e.words };
  // the contract's own `Published` log of the block, from the same transaction; a landing made before it existed (or a log that does not
  // match) is read from its calldata or trace as before
  const receipt = await rpc.call('eth_getTransactionReceipt', [lg.transactionHash]).catch(() => null);
  const pub = (receipt?.logs || []).find((x) => String(x.address).toLowerCase() === BLOCKS && x.topics?.[0] === T_PUBLISHED && BigInt(x.topics[1]) === BigInt(height));
  const call = (pub && publishedLand(pub, expect)) || await readLand(tx, expect, { blocks: BLOCKS, traceOf: () => traceOf(lg.transactionHash) });
  if (!call) throw new Error(`block ${height} was landed by a call this leader cannot read (${lg.transactionHash})`);
  await landedInNode(height, call.publicValues, call.lists);
  archive(height, call.publicValues, call.lists, { ethBlock: num(lg.blockNumber) });
  log({ synced: height, by: e.by, tx: lg.transactionHash, ...(String(tx.to || '').toLowerCase() !== BLOCKS ? { through: tx.to } : {}) });
}

/// The deposits whose events are now DEPOSIT_CONFIRMATIONS deep, each read from the contract: one still pending counts, with when it may be reclaimed.
async function confirmDeposits(head) {
  const ripe = [...young].filter(([, at]) => at <= head - CONFIRMATIONS).slice(0, DEPOSIT_READS);
  const fed = [], fedKeys = [];
  for (const [k] of ripe) {
    const { record, refund } = unkept(k);
    // (a read that fails leaves the deposit to the next step: it holds up nothing else)
    let held, madeAt;
    try { [held, madeAt] = await view('pending', [pendingKey(record, refund)]); } catch (e) { log({ depositUnread: record.slice(0, 18), error: said(e) }); continue; }
    if (BigInt(held) === 0n) { young.delete(k); continue; }
    const reclaimAt = Number(madeAt) + RECLAIM_AFTER;
    deposits.set(k, reclaimAt);
    fed.push({ record, refund, reclaimAt });
    fedKeys.push(k);
  }
  // (a deposit stays among the young until the node has answered: a request that failed is made again next pass, and the node takes a deposit it has once)
  if (fed.length) { await node('POST', '/deposited', { deposits: fed }); for (const k of fedKeys) young.delete(k); }
}

/// Gives the node queue entries in requests it takes. The node refuses a request body over 1 MiB, and one entry is up to twice MAX_FORCED_LEN bytes
/// as hex, so a handful of big entries posted in one Ethereum block make a request it never takes: the leader would send the same one every pass
/// and the node would never know the entries. Entries go oldest first, a request of at most QUEUED_BODY characters (one entry at least), and a
/// request the node refuses stops the rest. Returns how many entries from the first the node took, and the error that stopped the others.
const QUEUED_BODY = 700_000;
async function postQueued(entries) {
  let took = 0;
  while (took < entries.length) {
    let n = 0, size = 0;
    while (took + n < entries.length && (n === 0 || size + entries[took + n].payload.length + 200 <= QUEUED_BODY)) { size += entries[took + n].payload.length + 200; n++; }
    try { await node('POST', '/queued', { entries: entries.slice(took, took + n) }); } catch (error) { return { took, error }; }
    took += n;
  }
  return { took, error: null };
}

/// Reads what happened on the contract since the last look: blocks landed, the queue's entries, the deposits made.
async function sync() {
  // LOG_LAG_BLOCKS behind the head: a public endpoint answers from several nodes, and the logs of the newest blocks may not be on all of them
  let head = num(await rpc.call('eth_blockNumber')) - LOG_LAG;
  if (head > syncedTo || (REREAD > 0 && head > FROM_BLOCK)) {
    // a public endpoint answers from several nodes, and one a block behind refuses logs up to another's head: the read steps back a block at a
    // time (three at most), and what was read is what counts as followed
    let found;
    for (let back = 0; ; back++) {
      try { found = await logs([T_LANDED, T_FORCED, T_DEPOSITED], Math.max(FROM_BLOCK, syncedTo + 1 - REREAD), head); break; } catch (e) {
        if (!/beyond current head|block range/i.test(said(e))) throw e;
        if (back >= 3 || head - 1 <= syncedTo) return;
        head -= 1;
      }
    }
    found.sort((a, b) => num(a.blockNumber) - num(b.blockNumber) || num(a.logIndex) - num(b.logIndex));
    const entries = [], taken = [];
    let unread = false;
    for (const lg of found) {
      if (String(lg.address).toLowerCase() !== BLOCKS || lg.removed) continue;
      // the block's hash is part of the id: a log of a block that was reorganised away is not the log now at the same place
      const id = `${num(lg.blockNumber)}:${num(lg.logIndex)}:${lg.blockHash || ''}`;
      // a log of the window read before is not handled twice; one past the cursor is new, and a Landed one is followed by its height anyway.
      // A log counts as handled only once what it carries is taken (the node has the entry, the deposit is held, the landing is followed): one
      // that failed stays unhandled, so the next pass reads it again, and the cursor does not move past it
      if (handled.has(id)) continue;
      try {
        if (lg.topics[0] === T_FORCED) {
          const e = eventArgs('TacitBlocksV2', 'Forced', lg);
          const entry = { payload: hexOf(e.payload), by: String(e.by).toLowerCase() };
          forced.set(Number(e.index), entry);
          entries.push({ index: Number(e.index), ...entry });
          taken.push([id, num(lg.blockNumber)]);      // handled once the node has taken the entries (below)
        } else if (lg.topics[0] === T_DEPOSITED) {
          const e = eventArgs('TacitBlocksV2', 'Deposited', lg);
          young.set(kept(concatBytes(bytesOf(e.asset), word(e.shares), bytesOf(e.body), word(e.amount)), e.refund), num(lg.blockNumber));
          handled.set(id, num(lg.blockNumber));
        } else if (lg.topics[0] === T_LANDED) {
          await follow(lg);
          handled.set(id, num(lg.blockNumber));
        }
      } catch (e) {
        // a log that cannot be taken after many passes (a malformed one never will be) is given up on, loudly, so it does not hold the cursor for good
        const n = (tries.get(id) || 0) + 1;
        tries.set(id, n);
        // (a landing is never given up on: a block the leader did not take leaves every later one unreadable, so the cursor stays and the line below goes on)
        if (mayGiveUp(lg.topics[0] === T_LANDED, n, LOG_TRIES)) { handled.set(id, num(lg.blockNumber)); tries.delete(id); log({ logGivenUp: id, tries: n, error: said(e) }); continue; }
        unread = true;
        if (Date.now() - unreadAt > 60_000) { unreadAt = Date.now(); log({ logUnhandled: id, tries: n, ...(lg.topics[0] === T_LANDED && n >= LOG_TRIES ? { landingNotTaken: true, waiting: 'a landed block this leader cannot take in yet; it is tried again each pass' } : {}), error: said(e) }); }
      }
    }
    if (entries.length) {
      // the entries the node took are handled; the ones after a request it refused stay unhandled, and the next pass hands them over again
      const { took, error } = await postQueued(entries);
      for (let i = 0; i < took; i++) handled.set(taken[i][0], taken[i][1]);
      if (error) {
        unread = true;
        if (Date.now() - unreadAt > 60_000) { unreadAt = Date.now(); log({ queuedNotTaken: entries.length - took, error: said(error) }); }
      }
    }
    // the cursor stays where it was while a log is unhandled: the next pass reads the window again and takes what is left
    if (unread) { await confirmDeposits(head); keepFollowing(); return; }
    syncedTo = Math.max(syncedTo, head);
    for (const [id, b] of handled) if (b < syncedTo - 2 * REREAD) handled.delete(id);
  }
  await confirmDeposits(head);
  keepFollowing();
}

/// Whether the node holds the contract's chain: then it may build on it. A node ahead of the contract, or at its height with another state, was told
/// what Ethereum no longer holds (a reorganisation): seen twice running, it is rebuilt.
let diverged = 0, restored = false, behindAt = 0;
/// The contract's height and state as each endpoint reads them (those that answer).
async function chainViews() {
  const hd = hexOf(calldata('TacitBlocksV2', 'height', [])), sd = hexOf(calldata('TacitBlocksV2', 'state', []));
  const read = (u, data) => rpc.ask(u, 'eth_call', [{ to: BLOCKS, data }, 'latest']);
  const views = await Promise.all(rpc.urls.map(async (u) => {
    try {
      const [h, s] = await Promise.all([read(u, hd), read(u, sd)]);
      return { height: Number(returned('TacitBlocksV2', 'height', h)[0]), state: returned('TacitBlocksV2', 'state', s)[0] };
    } catch { return null; }
  }));
  return views.filter(Boolean);
}
async function inStep() {
  const [h, s] = await Promise.all([one('height'), one('state')]);
  const st = await node('GET', '/state');
  if (st.height === Number(h) && st.state === s) { diverged = 0; return st; }
  if (st.height < Number(h)) {
    // (the node is behind the contract: nothing is built until it has the blocks, and the leader says so, not nothing)
    if (Date.now() - behindAt > 60_000) { behindAt = Date.now(); log({ nodeBehind: { node: st.height, chain: Number(h) }, waiting: 'the node takes in the contract\'s blocks first' }); }
    return false;
  }
  if (++diverged < 2) { log({ notInStep: { node: st.height, chain: Number(h) } }); return false; }
  // seen twice running; a reset throws away what the node holds and replays it, so it is for a chain EVERY endpoint reads behind the node (one
  // that lags answers the same way each time, and is not a reorganisation)
  if (!allBehind(await chainViews(), st)) { diverged = 1; if (Date.now() - behindAt > 60_000) { behindAt = Date.now(); log({ notInStep: { node: st.height, chain: Number(h) }, endpointsDisagree: true, waiting: 'no reset until every endpoint reads the chain behind the node' }); } return false; }
  await resync(`the node is at ${st.height} (${st.state}) and the contract at ${Number(h)} (${s})`);
  return false;
}

async function resync(why) {
  log({ resync: why });
  diverged = 0;
  await node('POST', '/reset', {});
  nodeHeight = 0;
  syncedTo = FROM_BLOCK - 1;
  forced.clear();
  deposits.clear();
  young.clear();
  handled.clear();   // the logs are read again from the start, none of them is handled
  restored = false;
  await replayArchive().catch((e) => log({ archiveReplayFailed: said(e) }));
}

/// A restart rebuilds the node from the blocks on this disk when they are the whole chain (every block from 1 to the contract's height, each starting
/// where the one before ended, the first from the empty chain and the last at the contract's state; the node checks each as any block), and takes
/// up what it followed besides (follow.json) when that checks out against the contract: the queue's entries by its queue hashes, every deposit by
/// `pending`. Anything less and the logs are read from FROM_BLOCK.
async function replayArchive() {
  const [h, s] = [Number(await one('height')), await one('state')];
  if (h === 0) return log({ archiveSkipped: 'the chain is empty' });
  const seq = loadArchive(h, (x) => { try { return readFileSync(join(ARCHIVE, `${x}.json`), 'utf8'); } catch { return null; } });
  if (!seq.ok) return log({ archiveSkipped: seq.why });
  if (seq.first !== (await node('GET', '/state')).state || seq.last !== s) return log({ archiveSkipped: 'its blocks do not lead from the empty chain to the contract\'s state' });
  for (const b of seq.blocks) await landedInNode(b.height, b.pv, b.lists, { fresh: false });
  const f = followFiles.load();   // null when there is none (or a payload file is missing): the logs are read for the rest
  const head = num(await rpc.call('eth_blockNumber'));
  if (!f || !(f.syncedTo >= FROM_BLOCK - 1) || f.syncedTo > head || !(await followed(f))) {
    forced.clear(); deposits.clear(); young.clear();
    return log({ replayedFromArchive: seq.blocks.length, followed: false });
  }
  syncedTo = f.syncedTo;
  log({ replayedFromArchive: seq.blocks.length, syncedTo, queue: forced.size, deposits: deposits.size });
}

/// What follow.json says waits, checked against the contract and given to the node: true when every entry of the queue it holds is the contract's.
async function followed(f) {
  const [done, queued] = (await Promise.all([one('queueDone'), one('queued')])).map(Number);
  const held = new Map((f.forced || []).filter(([i, e]) => i >= done && typeof e?.payload === 'string' && typeof e?.by === 'string'));
  if (held.size !== (f.forced || []).filter(([i]) => i >= done).length) return false;
  let prev = await one('queueHash', [done]);
  const entries = [];
  for (let i = done; i < queued && held.has(i); i++) {
    const p = bytesOf(held.get(i).payload);
    const next = hexOf(sha256(concatBytes(QUEUE_DOMAIN, bytesOf(prev), sha256(p))));
    if (next !== (await one('queueHash', [i + 1]))) return false;
    entries.push({ index: i, payload: hexOf(p), by: held.get(i).by });
    prev = next;
  }
  if (entries.length !== [...held.keys()].filter((i) => i < queued).length) return false;
  for (const e of entries) forced.set(e.index, { payload: e.payload, by: e.by });
  if (entries.length) { const { error } = await postQueued(entries); if (error) throw error; }
  for (const [k, at] of [...(f.young || []), ...(f.deposits || []).map(([k]) => [k, 0])]) if (String(k).includes(':')) young.set(k, at);
  return true;
}

// ──────────────────── exits ────────────────────

// Exits landed are paid out to their addresses (withdraw(asset, to), which anyone may send), tips to this leader among them: an address stays listed
// until the contract owes it nothing, a failure is tried again after a rest that doubles, and a pass is bounded in reads, payouts and time, so a slow
// endpoint never holds a block (the live leader's ledger and pass).
const PAY_OUT = env.PAY_OUT_EXITS !== '0';
const EXIT_RECENT = Number(env.EXIT_ARCHIVE_BLOCKS || 1000);
const exitLedger = makeExitLedger({ rest: Number(env.EXIT_REST_SECS || 300) * 1000 });
const owedRpc = makeRpc(env.RPC_URL, { retries: 0, timeoutMs: 8_000 });
/// Whether an address can be paid: the contract pays nothing out to itself or to a token it holds (what it credits them stays with the chain).
const deadEnd = (to) => [BLOCKS, ...TOKENS].includes(String(to).toLowerCase());
// A payout costs this leader its gas whatever it pays, and an exit is any spend's to make: one worth less than a payout's gas (PAYOUT_DUST_GAS at
// the gas price of the last fee quote) is left to its holder, who may send `withdraw` itself; what is owed FEE_TO is paid whatever it is worth.
// A payout is sent with a gas limit of at most PAYOUT_GAS and at least PAYOUT_GAS_FLOOR, and not at all if its estimate is over PAYOUT_GAS.
const PAYOUT_GAS = Number(env.PAYOUT_GAS || 250_000), PAYOUT_GAS_FLOOR = Number(env.PAYOUT_GAS_FLOOR || 120_000), DUST_GAS = BigInt(env.PAYOUT_DUST_GAS ?? 100_000);
let gasPrice = 0n;
const dustSaid = new Set();
const owedOf = async (key) => {
  const { asset, to } = splitKey(key);
  if (deadEnd(to)) return 0n;
  const owed = BigInt(await one('owed', [asset, to], { via: owedRpc }));
  const worth = worthWei(terms, Number(BigInt(asset)), owed);
  if (!lpMode && owed > 0n && to !== FEE_TO && worth != null && worth < DUST_GAS * gasPrice) {
    if (dustSaid.size > 10_000) dustSaid.clear();
    if (!dustSaid.has(key)) { dustSaid.add(key); log({ exitLeft: key, owed: String(owed), why: 'worth less than its payout\'s gas: left to its holder' }); }
    return 0n;
  }
  return owed;
};
const payable = (keys) => keys.filter((k) => !deadEnd(splitKey(k).to) || (log({ exitNotPaid: k, why: 'the contract pays nothing out to itself or a token it holds' }), false));
const payOut = async (key) => {
  const { asset, to } = splitKey(key);
  const data = calldata('TacitBlocksV2', 'withdraw', [asset, to]);
  // (an ETH payout runs the recipient's code, within the contract's stipend)
  const est = num(await rpc.call('eth_estimateGas', [{ from: me, to: BLOCKS, data: hexOf(data) }]));
  if (est > PAYOUT_GAS) throw new Error(`its payout takes ${est} gas, more than PAYOUT_GAS (${PAYOUT_GAS})`);
  // (the V1 leader sends from this key too and is not behind this lock: when it takes this call's nonce the call can never be mined, and the wait for it
  // would hold the lock, and every settlement queued behind it, for minutes. `giveUpWhenNonceTaken` throws `nonceTaken` within seconds, the lock is
  // released, and the ledger tries the payout again at the next nonce soon)
  return (await withTxLock(() => sendTx(rpc, KEY, BLOCKS, data, { chainId, gas: payoutGas(est, { floor: PAYOUT_GAS_FLOOR, cap: PAYOUT_GAS }), giveUpWhenNonceTaken: true, keepPolling: true, onStall: stalled }))).transactionHash;
};
const ANNOUNCE = env.ANNOUNCE_EXITS !== '0';
const ANNOUNCE_FILE = join(ARCHIVE, 'announce-book.json');
const ANNOUNCE_GRACE = Number(env.ANNOUNCE_GRACE_SECS || 120) * 1000, ANNOUNCE_KEEP = Number(env.ANNOUNCE_KEEP_HOURS || 168) * 3600e3;
const announceBook = makeAnnounceBook({
  log,
  store: {
    read: () => (existsSync(ANNOUNCE_FILE) ? readFileSync(ANNOUNCE_FILE, 'utf8') : null),
    write: (text) => { mkdirSync(ARCHIVE, { recursive: true }); writeFileSync(`${ANNOUNCE_FILE}.tmp`, text); renameSync(`${ANNOUNCE_FILE}.tmp`, ANNOUNCE_FILE); },
  },
});
// an announcement is broadcast and not waited for (`tend` sees it mined), so it holds the key's lock only while it is sent, and none is begun while a block waits to land
const announceOut = (data) => withTxLock(async () => {
  if (held) throw new Error('a block is waiting to land: announced after it');
  return (await sendTx(rpc, KEY, env.ANNOUNCER || ANNOUNCER, data, { chainId, wait: false, feeCapMultiple: 5, tend: true, maxBumps: 8 })).hash;
});
let announcing = false;
function announceLanded() {
  if (!ANNOUNCE || announcing || held || !announceBook.size()) return;
  announceBook.expire(ANNOUNCE_KEEP);
  announcing = true;
  announceLeft({
    book: announceBook, send: announceOut, tokenOf, graceMs: ANNOUNCE_GRACE, log, busy: () => Boolean(held),
    head: async () => num(await rpc.call('eth_blockNumber')),
    seen: (...x) => announcedOn(rpc, env.ANNOUNCER || ANNOUNCER, ...x),
  }).catch((e) => log({ announceLeftFailed: said(e) })).finally(() => { announcing = false; });
}
/// The token an exit in `asset` is paid in now ('eth' for ETH): TAC's changes once, on the switch.
const tokenOf = async (asset) => {
  if (lpMode) return TOKENS[Number(BigInt(asset)) - 1];
  if (asset === ETH_ASSET) return 'eth';
  const n = Number(BigInt(asset));
  return n === 2 ? String(await one('tacToken')).toLowerCase() : TOKENS[n - 2];
};
const payExits = async () => {
  // (TAC's token changes once, on the switch: the one the contract pays in now is a dead end too)
  if (!lpMode) {
    try { const t = String(await one('tacToken')).toLowerCase(); if (!TOKENS.includes(t)) TOKENS.push(t); } catch { /* read again on the next pass */ }
  }
  announceLanded();
  if (PAY_OUT) await payExitsPass({ ledger: exitLedger, log, owed: owedOf, pay: payOut }).catch((e) => log({ payExitsFailed: said(e) }));
};
function exitsFromArchive(upTo) {
  let n = 0;
  for (let h = Math.max(1, upTo - EXIT_RECENT + 1); h <= upTo; h++) {
    try {
      const l = JSON.parse(readFileSync(join(ARCHIVE, `${h}.json`), 'utf8')).lists;
      n += exitLedger.owe(payable([...exitsIn(l?.exits || '0x'), ...movesIn(l?.migrationTotals || '0x')]), { fresh: false });
    } catch { /* no file, or one that does not read */ }
  }
  return n;
}

// ──────────────────── building, proving and landing ────────────────────

// its gas, bought with its fees while its ETH is low (refill.mjs), looked at every five minutes
const REFILL_BELOW = BigInt(env.REFILL_BELOW_WEI || 0), REFILL_TO = BigInt(env.REFILL_TO_WEI || 2n * REFILL_BELOW);
let refillAt = 0;
async function maybeRefill() {
  if (!REFILL_BELOW || Date.now() - refillAt < 300e3) return;
  refillAt = Date.now();
  try { await refillPass({ rpc, me: me.toLowerCase(), send, log, below: REFILL_BELOW, to: REFILL_TO }); } catch (e) { log({ refillFailed: 'pass', error: said(e) }); }
}

let feeAt = 0;
const FEE_WINDOW = Math.min(1024, Math.max(0, Math.floor(Number(env.FEE_GAS_WINDOW_BLOCKS || 0))));
async function refreshFee(force = false) {
  if (!lpMode) await maybeRefill();
  if (!force && Date.now() - feeAt < FEE_REFRESH) return;
  feeAt = Date.now();
  const blk = await rpc.call('eth_getBlockByNumber', ['latest', false]);
  const tipWei = await suggestedTip(rpc);
  gasPrice = BigInt(blk.baseFeePerGas || 0) + tipWei;
  let baseFee = BigInt(blk.baseFeePerGas || 0);
  if (FEE_WINDOW) try { baseFee = medianBaseFee(await rpc.call('eth_feeHistory', ['0x' + FEE_WINDOW.toString(16), 'latest', []]), baseFee); } catch { /* the latest block's */ }
  if (lpMode) {
    const balance = BigInt(await rpc.call('eth_getBalance', [me, 'latest']));
    const warning = balance <= lpMode.reserve ? 2 : balance < lpMode.below ? 1 : 0;
    if (warning && warning !== reserveWarned) log({ alert: 'TAC_SPX_LOW_ETH', leader: me, balance: String(balance), critical: balance <= lpMode.reserve });
    if (reserveWarned && balance >= lpMode.below) log({ reserveRestored: me });
    reserveWarned = warning;
    pricedAt = 0;
    if (Math.abs(Date.now() / 1000 - Number(blk.timestamp)) > 180) throw Error('stale TAC/SPX block');
    const market = await tacSpx.market(rpc, lpMode, blk.number);
    terms.prices[1] = market.perEth;
    await node('POST', '/fee', quote(terms, { baseFee: gasPrice - tipWei, tipWei, feeTo: FEE_TO }));
    pricedAt = Date.now();
    if (reserveWarned && !lpBusy && !isPaused() && Date.now() - refillAt >= 300e3) {
      lpBusy = true;
      refillAt = Date.now();
      tacSpx.refill({ rpc, cfg: lpMode, m: market, me, balance, gasPrice, send, now: () => Math.floor(Date.now() / 1000) })
        .then(sale => log({ lpRefill: sale })).catch(e => log({ alert: 'TAC_SPX_REFILL_FAILED', error: said(e) }))
        .finally(() => { lpBusy = false; });
    }
    return;
  }
  await node('POST', '/fee', quote(terms, { baseFee, tipWei, feeTo: FEE_TO }));
}

// when each waiting entry of the queue was posted (the contract's `queuedAt`, fixed once written), kept until the chain passes the entry
const queuedAtOf = new Map();
async function queuedAts(from, n) {
  for (const k of [...queuedAtOf.keys()]) if (k < from) queuedAtOf.delete(k);
  await Promise.all(Array.from({ length: n }, (_, k) => from + k).filter((i) => !queuedAtOf.has(i)).map(async (i) => queuedAtOf.set(i, Number(await one('queuedAt', [i])))));
  return queuedAtOf;
}

/// Of the deposits a block's lists take in (each record with the refund address the landing names for it): `gone`, those the contract no longer
/// keeps or that their refund address could reclaim by `until`; `unread`, those a read failed for, which the next block leaves out without refusing
/// their spends. Each is { record, refund }.
async function depositsGone(lists, until) {
  const d = bytesOf(lists.deposits), gone = [], unread = [];
  if (!d.length) return { gone, unread };
  let done;
  try { done = Number(await one('queueDone')); } catch { done = null; }
  for (let i = 0; i < d.length; i += DEPOSIT_LEN) {
    const it = { record: hexOf(d.subarray(i, i + DEPOSIT_LEN)), refund: String(lists.refunds?.[i / DEPOSIT_LEN] || '').toLowerCase() };
    try {
      if (done == null || !it.refund) throw new Error('the queue\'s position or the deposit\'s refund address is not read');
      const [held, madeAt, queuedTo] = await view('pending', [pendingKey(it.record, it.refund)]);
      const reclaimable = Number(madeAt) + RECLAIM_AFTER <= until && Number(queuedTo) <= done;
      if (BigInt(held) === 0n || reclaimable) gone.push(it);
    } catch (e) { log({ depositUnread: it.record.slice(0, 18), error: said(e) }); unread.push(it); }
  }
  return { gone, unread };
}

/// The hash leg's settlement of block `height`: the calls its prover wrote, else the two-step build's for its proof.
function settlement(height, proof, digest) {
  const f = join(PROVE_DIR, `${height}.in.ziren.calls`);
  return existsSync(f) ? readCalls(readFileSync(f, 'utf8')) : twoStep(proof, digest);
}

/// Why `land` would refuse block `pv` mined between the latest Ethereum block's time and LAND_SLACK later (landRefusal at both ends, with what the
/// contract holds now: whose turn it is matters most at the first, the time and the queue at the last); null when it would not.
async function refusal(pv, ahead = 0) {
  const [lastLanded, lastTime, queueDone, queued] = (await Promise.all(['lastLanded', 'lastTime', 'queueDone', 'queued'].map((n) => one(n)))).map(Number);
  const frozen = Boolean(await one('frozen'));
  const done = Number(BigInt(wordOf(pv, 10))), skip = Number(BigInt(wordOf(pv, 12)) >> 224n);
  const posted = new Map(await Promise.all([...new Set([queueDone, done, queueDone + skip - 1])].filter((i) => i >= queueDone && i < queued).map(async (i) => [i, Number(await one('queuedAt', [i]))])));
  const lead = await one('turn', [], { contract: 'ITurns', to: TURNS });
  const caps = lpMode ? noCaps : await one('capsAt', [BigInt(wordOf(pv, 12)) & 0xffffffffffffffffn]);
  const c = { frozen, lastLanded, lastTime, queueDone, queued, queuedAt: (i) => posted.get(i), lead, window: WINDOW, forceDelay: FORCE_DELAY, maxForced: MAX_FORCED, overdueSlack: OVERDUE_SLACK, timeWindow: TIME_WINDOW, skipAfter: Number(await one('skipWait')), openUntil: await openUntil(), caps };
  // (a landing is mined after the Ethereum block the block's time was read from, so never before that time, whatever an endpoint behind says)
  const at = Math.max(await latestTime(), Number(BigInt(wordOf(pv, 12)) & 0xffffffffffffffffn));
  return landRefusal(pv, c, at, me) || landRefusal(pv, c, at + LAND_SLACK + ahead, me) || await checkRefusal(pv);
}

/// beta only (USE_CHECK=1): the lens's `check(me, pv)`, a free eth_call. A refusal that no passing of time undoes (check.mjs HARD_REFUSALS) is returned as the reason
/// `land` would refuse; any other answer, or none (the alpha has no `check`), is no reason to stop (a clock-dependent one is logged).
async function checkRefusal(pv) {
  if (!USE_CHECK) return null;
  const r = await chainCheck({ call: (m, p) => rpc.call(m, p), lens: LENS, lander: me, publicValues: pv });
  if (r.refused && !r.hard) log({ checkSays: r.refused, waiting: 'the chain\'s own check refuses it at this block\'s time: left to the look-ahead' });
  return r.refused && r.hard ? `the chain's check (${r.refused})` : null;
}

/// Throws unless every leg not dropped, those in `skip` aside, takes its proof of `pv` (verify, as `land` asks it). An SP1 leg takes proofs for
/// its verifier's version only, which begin with the first four bytes of the hash that verifier names itself by (SP1_VERIFIER_HASH): the error
/// says when a proof begins otherwise.
async function legsAccept(pv, proofs, height, skip = []) {
  const off = Number(await one('disabled'));
  for (let i = 0; i < VERIFIER_COUNT; i++) {
    if (off & (1 << i) || skip.includes(i)) continue;
    const leg = await one('verifierAt', [i]);
    if ((await one('verify', [pv, proofs[i]], { contract: 'IBlockVerifier', to: leg })) === 1n) continue;
    const named = await rpc.call('eth_call', [{ to: leg, data: hexOf(calldataOf('SP1_VERIFIER_HASH()', [], [])) }, 'latest']).catch(() => null);
    const version = named && bytesOf(named).length === 32 ? hexOf(bytesOf(named).subarray(0, 4)) : null, begins = hexOf(bytesOf(proofs[i]).subarray(0, 4));
    const e = new Error(`verifier ${i} does not accept block ${height}'s proof` + (version && begins !== version ? ` (it begins ${begins}; the leg's SP1 verifier takes proofs that begin ${version}, its VERIFIER_HASH)` : ''));
    e.refused = true;
    throw e;
  }
}

/// Deposits a block may not take in: those gone, whose spends the node refuses, and those unread, which the next block leaves out; it is built at once.
async function forget({ gone, unread }, height) {
  // the node is told first: a request that fails leaves them out of the next block built (and is logged), where before the leader had forgotten
  // them already and the node never learned they were gone
  if (gone.length) {
    try {
      await node('POST', '/undeposited', { deposits: gone, reason: 'its deposit is no longer pending on Ethereum, or its refund address may reclaim it before a block lands; that address may post the spend to the queue' });
    } catch (e) {
      for (const it of gone) skipDeposits.add(kept(it.record, it.refund));
      log({ undepositedNotSent: gone.length, error: said(e) });
    }
  }
  for (const it of gone) deposits.delete(kept(it.record, it.refund));
  for (const it of unread) skipDeposits.add(kept(it.record, it.refund));
  log({ depositGone: gone.length, depositUnread: unread.length, height, rebuild: true });
  again = true;
}
const someGone = (d) => d.gone.length + d.unread.length > 0;
// deposits whose read failed, left out of the next block built (and read again for the one after)
const skipDeposits = new Set();

let firstSeen = null, lowGasAt = 0, gateAt = 0, waitingSaid = '', again = false, capsGiven = '';
async function step() {
  await sync();
  const synced = await inStep();
  if (!synced) return;
  await payExits();
  if (!restored) { restored = true; log({ restored: await node('POST', '/restore', {}).catch((e) => ({ error: said(e) })) }); }
  await refreshFee().catch((e) => log({ feeNotQuoted: said(e) }));
  // a block already proven is landed before any other is built
  if (held) {
    if (held.height === synced.height + 1 && synced.state === wordOf(held.pv, 0)) return landHeld();
    log({ heldLetGo: held.height, why: 'the chain has moved past the state it was built on' });
    dropHeld(held);
  }
  const [done, queued, lastLanded, lastTime] = (await Promise.all([one('queueDone'), one('queued'), one('lastLanded'), one('lastTime')])).map(Number);
  const blk = await rpc.call('eth_getBlockByNumber', ['latest', false]);
  // the block's time: the latest Ethereum block's, never earlier than the last block named
  const now = Math.max(num(blk.timestamp), lastTime), baseFee = BigInt(blk.baseFeePerGas || 0);
  for (const i of [...forced.keys()]) if (i < done) forced.delete(i);
  // the caps the contract holds in force at the block's time (its governance sets them): spends are judged by them, and the block names them
  const caps = capsOf(lpMode ? noCaps : await one('capsAt', [now]));
  if (caps.join() !== capsGiven) { await node('POST', '/caps', { caps }); capsGiven = caps.join(); log({ caps }); }
  const { ready, readyWorth } = await node('GET', `/mempool?safeUntil=${now + RECLAIM_MARGIN}&max=${MAX_SPENDS}`);
  // the queue's entries this block takes: oldest first, every one read up to MAX_FORCED (or FORCED_PER_BLOCK a block as they come), and always
  // every one the contract may need it to by the latest it may land
  let take = 0, skip = 0, overdue = 0, late = false;
  // for a day after a pass-over the contract owes no entry: due entries are still read, but a block may stop before any of them (the day's last
  // LAND_MARGIN aside, which a block built now may land after)
  const openAt = queued > done ? await openUntil() : 0;
  const open = queued > done && now + LAND_MARGIN < openAt;
  if (queued > done) {
    let at = await queuedAts(done, Math.min(queued - done, MAX_FORCED));
    // a chain stuck by the contract's rule (nothing landed for `skipWait()`, SKIP_AFTER doubled for each block of a run that passed entries over, while the first entry no block reached waited overdue for all of it)
    // is held by an entry no block can read: this block passes over every entry overdue by its time, unread, and takes the rest as usual (its
    // honest spends go back to the mempool once it lands, and a deposit one would have taken in stays pending, its refund address's)
    if (stuckAt({ done, queued, queuedAt: (i) => at.get(i), lastLanded, now, forceDelay: FORCE_DELAY, skipAfter: Number(await one('skipWait')) })) {
      while (done + skip < queued) {
        if (!at.has(done + skip)) at = await queuedAts(done, Math.min(queued - done, skip + 256));
        if (at.get(done + skip) + FORCE_DELAY > now) break;
        skip++;
      }
      at = await queuedAts(done, Math.min(queued - done, skip + MAX_FORCED));
    }
    const queuedAt = (i) => at.get(i);
    // the contract judges an entry overdue by the block's time or by the clock less OVERDUE_SLACK, whichever is later: one that may be overdue by
    // the landing is taken now (of those after any passed over, which do not count toward MAX_FORCED)
    const margin = Math.max(0, LAND_MARGIN - OVERDUE_SLACK), first = done + skip, avail = Math.min(queued - first, MAX_FORCED);
    const plan = queueTake({ done: first, queued, queuedAt, now, forceDelay: FORCE_DELAY, maxForced: MAX_FORCED, perBlock: FORCED_PER_BLOCK, softAge: FORCED_SOFT, margin });
    while (overdue < avail && queuedAt(first + overdue) + FORCE_DELAY <= now + margin) overdue++;
    // (an entry whose Forced event is not read yet waits for the next block unless it is due: a due one must be among the events read)
    let read = 0;
    while (read < avail && forced.has(first + read)) read++;
    take = skip + Math.max(overdue, Math.min(plan.take, read));
    late = backlogged({ done, queued, queuedAt, now, forceDelay: FORCE_DELAY, window: WINDOW, openUntil: openAt });
    for (let i = done; i < done + take; i++) if (!forced.has(i)) throw new Error(`queue entry ${i} is not among the events read`);
  }
  // entries that are not due ride in a block built for other reasons but never make one: whoever posts an entry pays its gas, the leader would pay a
  // whole landing's, so a block waits until an entry is due (turns FORCE_DELAY old by the latest it may land, or passed over, or backlogged), and then takes
  // every entry waiting together
  const due = HOLD_FORCED ? skip > 0 || overdue > 0 || late : take > 0;
  // how many entries after those passed over the block has to read
  const must = open ? 0 : overdue;
  if (open && !ready && openIdle && openIdle.on === `${synced.state}:${done}:${queued}` && Date.now() < openIdle.until) return;
  openIdle = null;
  if (!ready && !due) { firstSeen = null; return; }
  firstSeen ??= Date.now();
  if (!blockReady({ waiting: ready, forced: due ? take : 0, firstSeen, now: Date.now(), baseFee, minSpends: MIN_SPENDS, maxWaitMs: MAX_WAIT, batchGwei: BATCH_GWEI, target: BATCH_TARGET, waitMs: BATCH_WAIT })) return;
  // a leader set to leave due entries to the others waits, when no spend of its own is waiting and it does not lead, until nothing has landed for WINDOW + FORCED_YIELD_SECS
  if (FORCED_YIELD > 0 && !(Number(ready) > 0)) {
    const lead = String(await one('turn', [], { contract: 'ITurns', to: TURNS })).toLowerCase();
    if (forcedYields({ yieldSecs: FORCED_YIELD, waiting: ready, isLead: BigInt(lead) === 0n || lead === me, now, lastLanded, window: WINDOW })) { if (waitingSaid !== 'yield') { waitingSaid = 'yield'; log({ waiting: 'leaving a due queue entry to the other leaders', yieldSecs: FORCED_YIELD }); } return; }
  }
  // whose turn it is: the seat that leads (anyone where none does), or anyone once WINDOW has passed with no block or the queue is backlogged
  if (now < lastLanded + WINDOW && !late) {
    const lead = String(await one('turn', [], { contract: 'ITurns', to: TURNS })).toLowerCase();
    if (BigInt(lead) !== 0n && lead !== me) {
      if (waitingSaid !== lead) { waitingSaid = lead; log({ waiting: 'not this leader\'s turn', lead }); }
      return;
    }
  }
  waitingSaid = '';
  const have = await rpc.call('eth_getBalance', [me, 'latest']), tipWei = await suggestedTip(rpc);
  // a block that does not pay for itself is the leader's own money: it is built within the daily budget, never while paused or below the minimum balance
  if (lpMode && !due && (!pricedAt || Date.now() - pricedAt > 2 * FEE_REFRESH ||
      BigInt(have) < lpMode.reserve + blockCostWei(terms, { baseFee, tipWei, spends: ready }))) {
    if (Date.now() - gateAt > 60000) { gateAt = Date.now(); log({ alert: 'TAC_SPX_WAITING_FOR_PRICE_OR_RESERVE', waiting: ready }); }
    return;
  }
  const verdict = blockPays({ worth: BigInt(readyWorth ?? 0), cost: blockCostWei(terms, { baseFee, tipWei, spends: Number(ready) || 0 }), spent: ledger.spent(Date.now()), budget: SUBSIDY_BUDGET, forced: due, have, minBalance: MIN_BALANCE, paused: isPaused(), soft: env.SOFT_LIMITS === '1' });
  if (verdict.warn && Date.now() - gateAt > 60_000) { gateAt = Date.now(); log({ softLimit: verdict.warn, shortfall: String(verdict.shortfall), waiting: ready }); }
  if (!verdict.ok) {
    if (Date.now() - gateAt > 60_000) { gateAt = Date.now(); log({ notBuilt: verdict.why, shortfall: String(verdict.shortfall), waiting: ready }); }
    return;
  }
  const short = landCover({ have, base: baseFee, tip: tipWei, gas: LAND_GAS });
  if (short) {
    if (Date.now() - lowGasAt > 60_000) { lowGasAt = Date.now(); log({ lowGas: me, have: String(short.have), need: String(short.need), waiting: 'the leader wallet cannot pay for a landing' }); }
    return;
  }
  const excludeDeposits = [...skipDeposits].map(unkept);
  skipDeposits.clear();
  const passedOver = Array.from({ length: skip }, (_, k) => forced.get(done + k).payload);
  const ask = { time: now, feeTo: FEE_TO, caps, take, skip, max: MAX_SPENDS, maxBytes: LAND_BYTES - PROOF_BYTES, safeUntil: now + RECLAIM_MARGIN, excludeDeposits };
  let built;
  try {
    built = await node('POST', '/build', ask);
  } catch (e) {
    // a queue entry the block program stops on (a panic) is one no block that reads it can be proven with: this block reads only the entries
    // before it when every one the contract needs it to read is among them; else nothing is built until the chain is stuck and it is passed over
    const stops = /the queue's entry (\d+) stops the block program/.exec(String(e?.message || ''));
    const cut = stops ? Number(stops[1]) - done : -1;
    if (!(cut >= skip + must && cut < take)) throw e;
    log({ queueEntryStops: done + cut, readingOnly: cut - skip });
    take = cut;
    built = await node('POST', '/build', { ...ask, take });
  }
  // held to the contract's key cap and executed in the guests before anything else is done with it (guest-gate.mjs)
  // (a verifier the chain has dropped is not executed or proven for: its service may be gone, and `land` skips it)
  const off = Number(await one('disabled')), active = [!(off & 1), !(off & 2)];
  mkdirSync(PROVE_DIR, { recursive: true });
  const judgedOn = `${synced.state}:${done}:${skip}:${take}:${must}:${off}`;
  if (guestBlocked && guestBlocked.on === judgedOn && Date.now() < guestBlocked.until) return;
  guestBlocked = null;
  const fit = await fitBlock({
    built, ask: { ...ask, take }, done, skip, overdue: must, late, log, softKeys: BLOCK_KEYS,
    build: (a) => node('POST', '/build', a),
    exec: makeExec({ commands: GUEST_EXEC, dir: PROVE_DIR, timeoutMs: GUEST_EXEC_MS, env: PROVER_ENV, active, log }),
  });
  if (fit.blocked) {
    guestBlocked = { on: judgedOn, until: Date.now() + 600_000 };
    log({ guestBlocked: fit.blocked, queueDone: done, queued, lastLanded, passOverFrom: queued > done ? Math.max(lastLanded, queuedAtOf.get(done) + FORCE_DELAY) + Number(await one('skipWait')) : null, alert: 'no block is proven: see guest-gate.mjs' });
    return;
  }
  built = fit.built;
  take = fit.ask.take;
  // cut back to nothing (the first entry waiting cannot be read) with no spend of anyone's: no landing is paid for that
  if (open && take === 0 && !built.includes.length) {
    openIdle = { on: `${synced.state}:${done}:${queued}`, until: Date.now() + 600_000 };
    log({ openDay: 'the entries waiting cannot be read and no spend waits: nothing is landed', queueDone: done, queued });
    return;
  }
  if (ANNOUNCE) announceBook.take(built.announces);
  const height = nodeHeight + 1, pv = built.publicValues;
  log({ built: height, spends: built.includes.length, queueTaken: take, queueDue: overdue, deposits: bytesOf(built.lists.deposits).length / DEPOSIT_LEN, ...(skip ? { passedOver: skip } : {}), ...(late ? { backlogged: true } : {}) });
  // nothing is proven that the contract would refuse for what it holds now: its queue hash where the block leaves the queue, every deposit the
  // block takes in pending and not to be reclaimed before the block may land
  if ((await one('queueHash', [BigInt(wordOf(pv, 10))])) !== wordOf(pv, 11)) return resync(`block ${height}'s queue is not the contract's`);
  const early = await depositsGone(built.lists, now + RECLAIM_MARGIN);
  if (someGone(early)) return forget(early, height);
  if (!active.every(Boolean)) log({ legsDropped: [0, 1].filter((i) => !active[i]) });
  const proofs = await proveBoth({ ziren: PROVER_ZIREN, sp1: PROVER_SP1, input: built.input, publicValues: pv, dir: PROVE_DIR, height, timeoutMs: PROVE_MS, env: PROVER_ENV, active, log });
  log({ proven: height });
  // (the settlement calls are read now: a later proving at this height writes its own in their place)
  const calls = ZIREN_LAND === 'builtin' && active[0] ? settlement(height, proofs[0], zirenDigest(pv)) : null;
  if (shortfallAccount({ due, spends: ready }) === 'forced') {
    forcedLedger.record(Date.now(), verdict.shortfall);
    log({ forcedOnlyBlock: height, shortfall: String(verdict.shortfall), today: String(forcedLedger.spent(Date.now())) });
  } else ledger.record(Date.now(), verdict.shortfall);
  held = { height, pv, built, proofs, passedOver, now, calls, progress: { outs: [], mined: 0 }, failed: 0 };
  keepHeld(held);
  return landHeld();
}

// A block proven and not landed, kept while `land` may take it: on the state it was built on, within TIME_WINDOW of its time, every deposit it
// takes in still pending. A settlement or landing transaction that failed is tried again on the next step, from where the settlement got to,
// never by proving the block again; it is let go once `land` would refuse it, another block lands, a leg refuses its proof, or its
// transactions have failed HELD_TRIES times.
let held = null;
const HELD_TRIES = 6;
/// The held block is on disk while it is held (written when it is proven and as its settlement moves), and gone from it when it is let go or landed.
function keepHeld(h) { try { heldFile.save(h); } catch (e) { log({ heldNotKept: said(e) }); } }
function dropHeld(h) { if (held !== h) return; held = null; try { heldFile.clear(); } catch (e) { log({ heldNotCleared: said(e) }); } }
function heldFailed(h, what, e) {
  h.failed++;
  log({ heldFailed: h.height, what, failed: h.failed, error: said(e), ...(h.failed >= HELD_TRIES ? { lettingGo: true } : {}) });
  if (h.failed >= HELD_TRIES && held === h) dropHeld(h);
}

/// Settles and lands the held block, then lets go of what it took.
async function landHeld() {
  const h = held, { height, pv, built, proofs, passedOver } = h;
  const short = landCover({ have: await rpc.call('eth_getBalance', [me, 'latest']), base: BigInt((await rpc.call('eth_getBlockByNumber', ['latest', false])).baseFeePerGas || 0), tip: await suggestedTip(rpc), gas: heldGas(h) });
  if (short) {
    if (Date.now() - lowGasAt > 60_000) { lowGasAt = Date.now(); log({ lowGas: me, have: String(short.have), need: String(short.need), waiting: 'the leader wallet cannot pay for a landing' }); }
    return;
  }
  // with a landing step the hash leg is verified before `land`, which passes it an empty proof
  const landProofs = ZIREN_LAND ? ['0x', proofs[1]] : proofs;
  const letGo = () => { dropHeld(h); return null; };
  const receipt = await withTxLock(async () => {
    // A single read can lag. Pay nothing on a mismatch and let the next synced step check the held parent.
    if ((await one('state')) !== wordOf(pv, 0)) {
      log({ heldDeferred: height, waiting: 'the contract state differs from the proven parent' });
      return null;
    }
    // what `land` would refuse is found before the hash leg's landing step is paid for, and again right before `land`: a deposit gone while the
    // block was proven, whose turn it is, the block's time, the queue it reaches, and a proof another leg refuses
    const proven = await depositsGone(built.lists, (await latestTime()) + LAND_SLACK);
    if (someGone(proven)) { letGo(); await forget(proven, height); return null; }
    // (before the settlement is paid for the block must still be taken when its calls, each mined in a block or more, are done: not only 60 s from now)
    const settling = ZIREN_LAND === 'builtin' && h.calls ? Math.max(0, h.calls.length - h.progress.mined) * SETTLE_STEP_SECS : 0;
    const refused = await refusal(pv, settling);
    if (refused) { log({ stale: height, waiting: `land would refuse it for ${refused}`, provenInSecs: (await latestTime()) - h.now, ...(settling ? { lookedAheadSecs: LAND_SLACK + settling } : {}) }); again = true; return letGo(); }
    // (a leg that refuses the proof refuses it for good; a read that failed is tried again on the next step)
    try { await legsAccept(pv, landProofs, height, ZIREN_LAND ? [0] : []); } catch (e) { if (e.refused) letGo(); throw e; }
    const digest = zirenDigest(pv);
    const verified = () => zirenVerified(rpc, zirenVerifier, digest);
    // (the hash leg's settlement only while verifier 0 is in the set: once it is dropped `land` does not ask it)
    if (ZIREN_LAND && !(Number(await one('disabled')) & 1) && !(await verified())) {
      try {
        await zirenLand({
          command: ZIREN_LAND, proof: proofs[0], publicValues: pv, verifier: zirenVerifier, dir: PROVE_DIR, height, timeoutMs: ZIREN_LAND_MS, env: PROVER_ENV,
          // (before each call is paid for the block must still be the next one: the verifier does not know the chain, so its calls go on succeeding for a
          // block another leader landed in front of this one)
          builtin: () => settle({ rpc, send: sendNow, from: me, verifier: zirenVerifier, calls: h.calls, log, verified, progress: h.progress, onProgress: () => keepHeld(h), stillOnTop: async () => (await settlementStillCurrent(rpc, BLOCKS, height, wordOf(pv, 0))) && !(await checkRefusal(pv)) }),
          verified,
        });
      } catch (e) {
        if (e?.stale) { log({ stale: height, waiting: 'another block landed while its settlement was being paid for', settled: h.progress.mined, of: h.calls?.length ?? null }); return letGo(); }
        heldFailed(h, 'settlement', e); throw e;
      }
    }
    // every leg not dropped must accept, as `land` will ask it
    await legsAccept(pv, landProofs, height);
    // right before the landing: every deposit it takes in is still pending, and cannot be reclaimed before the landing is mined
    const gone = await depositsGone(built.lists, (await latestTime()) + LAND_SLACK);
    if (someGone(gone)) { letGo(); await forget(gone, height); return null; }
    // (in the leader's window, while an entry is backlogged, only a landing that reaches past it lands: the next block takes it)
    const refusedNow = await refusal(pv);
    if (refusedNow) { log({ stale: height, waiting: `land would refuse it for ${refusedNow}` }); again = true; return letGo(); }
    const data = landCalldata(pv, landProofs, built.lists);
    if (!fitsMempool(data.length)) { log({ landTooLarge: height, bytes: data.length, waiting: 'a landing must be one transaction of the public mempool (LAND_BYTES)' }); return letGo(); }
    try {
      return await sendNow(BLOCKS, data);
    } catch (e) { log({ landFailed: height, error: said(e) }); heldFailed(h, 'landing', e); return null; }
  });
  if (!receipt) { firstSeen = null; return; }
  letGo();
  log({ landed: height, tx: receipt.transactionHash, gas: num(receipt.gasUsed) });
  archive(height, pv, built.lists, { ethBlock: num(receipt.blockNumber), includes: built.includes });
  // (a landed block's input and proofs are not needed again: the archive holds what it published)
  for (const f of ['', '.ziren', '.ziren.calls', '.sp1']) rmSync(join(PROVE_DIR, `${height}.in${f}`), { force: true });
  rmSync(join(PROVE_DIR, `${height}.ziren-proof`), { force: true });
  await landedInNode(height, pv, built.lists, { own: true });
  // the spends of the entries it passed over go back to the mempool, which checks each again (one no block can read is refused there)
  for (const payload of passedOver) {
    const r = await node('POST', '/spend', { payload }).catch((e) => ({ error: said(e) }));
    log({ readmitted: r.id ?? null, status: r.status ?? r.error });
  }
  firstSeen = null;
  keepFollowing();
  await payExits();
}

// ──────────────────── the seats' seeds ────────────────────

/// Whether `turns` is TacitSeats, whose epochs draw their turns from a seed someone must keep (it answers SEED_BLOCKS()); a TURNS that names one
/// leader has none.
async function seats(turns) {
  try { await rpc.call('eth_call', [{ to: turns, data: hexOf(calldataOf('SEED_BLOCKS()', [], [])) }, 'latest']); return true; } catch { return false; }
}

/// The live leader's seed keeper (../tacit-leader/seed.mjs) for the seats at `turns`: each endpoint is given 5 seconds and no retries, since the call
/// must be mined within a few blocks.
function seedKeeper(turns) {
  const seedRpc = makeRpc(env.RPC_URL, { retries: 0, timeoutMs: 5_000 });
  const read = async (sig, types, args = [], argTypes = []) => decode(types, bytesOf(await seedRpc.call('eth_call', [{ to: turns, data: hexOf(calldataOf(sig, argTypes, args)) }, 'latest'])));
  return makeSeedKeeper({
    blockNumber: async () => num(await seedRpc.call('eth_blockNumber')),
    terms: async () => {
      const [[slot], [epochSlots], [seedBlocks]] = await Promise.all([read('SLOT_BLOCKS()', ['uint256']), read('EPOCH_SLOTS()', ['uint256']), read('SEED_BLOCKS()', ['uint256'])]);
      return { len: Number(slot) * Number(epochSlots), seedBlocks: Number(seedBlocks) };
    },
    hasSeats: async (next) => (next ? BigInt((await read('seatAt(uint256,bool)', ['address'], [0, 1], ['uint256', 'uint256']))[0]) !== 0n : (await read('seats()', ['uint256']))[0] !== 0n),
    seedOf: async (e) => (await read('seedAt(uint256)', ['bytes32'], [e], ['uint256']))[0],
    withLock: withTxLock,
    sendTurn: () => sendTurnCall(seedRpc, KEY, turns, { chainId }),
    readyTurn: () => readyTurnCall(seedRpc, KEY, turns, { chainId }),
    log,
  });
}

async function main() {
  chainId = num(await rpc.call('eth_chainId'));
  [WINDOW, FORCE_DELAY, RECLAIM_AFTER, MAX_FORCED, VERIFIER_COUNT, OVERDUE_SLACK, TIME_WINDOW, SKIP_AFTER] = (await Promise.all(['WINDOW', 'FORCE_DELAY', 'RECLAIM_AFTER', 'MAX_FORCED', 'VERIFIER_COUNT', 'OVERDUE_SLACK', 'TIME_WINDOW', 'SKIP_AFTER'].map((n) => one(n)))).map(Number);
  // a block lands at most TIME_WINDOW after its time: a deposit it takes in must outlast that, and every queue entry that may be overdue by then is
  // taken
  RECLAIM_MARGIN ??= TIME_WINDOW;
  LAND_MARGIN ??= TIME_WINDOW;
  TURNS = await one('TURNS');
  // (SWITCHED_TAC is where `switchTac` puts TAC's successor: the contract pays nothing out to it before the switch either)
  if (lpMode && chainId !== 1) throw Error('TAC/SPX requires Ethereum mainnet');
  TOKENS = lpMode ? await tacSpx.tideTokens(rpc, BLOCKS) : (await Promise.all(['TAC', 'DAI', 'WSTETH', 'tacToken', 'SWITCHED_TAC'].map((n) => one(n)))).map((a) => String(a).toLowerCase());
  if (deadEnd(FEE_TO)) throw new Error(`FEE_TO ${FEE_TO} is the contract or a token it holds: a landing that names it is refused`);
  // the caps the contract holds now, in value units, which the node judges spends by until the first step gives it those of a block's time
  const caps = capsOf(lpMode ? noCaps : await one('caps'));
  const spendVk = await one('SPEND_VK');
  // the hash leg reads what its entry (SHRINK, whose code hash it holds) recorded, so its settlement is made there and nowhere else
  let shrinkCodehash = null;
  if (ZIREN_LAND) {
    const leg = await one('verifierAt', [0]);
    const shrink = await one('SHRINK', [], { contract: 'ZirenBlockVerifier', to: leg }).then((a) => String(a).toLowerCase(), () => null);
    if (shrink && zirenVerifier && zirenVerifier !== shrink) throw new Error(`ZIREN_VERIFIER ${zirenVerifier} is not the entry the hash leg reads (${shrink})`);
    if (shrink) { zirenVerifier = shrink; shrinkCodehash = await one('SHRINK_CODEHASH', [], { contract: 'ZirenBlockVerifier', to: leg }); }
    if (!zirenVerifier) throw new Error('verifier 0 names no entry (SHRINK()): ZIREN_VERIFIER names the contract its landing step settles on');
  }
  const child = spawn(NODE_BIN, ['serve', String(chainId), `${BLOCKS}@${NODE_ADDR}`], { stdio: ['ignore', 'inherit', 'inherit'], env: nodeEnv(env, { TACIT_NODE_CAPS: caps.join(','), TACIT_NODE_ADMIN: ADMIN }) });
  child.on('exit', (c) => { log({ nodeExited: c }); stopAll(); process.exit(1); });
  const stop = () => { child.kill(); stopAll(); };
  process.on('exit', stop);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stop(); process.exit(0); });
  for (let i = 0; i < 240; i++) { try { await fetch(`http://${NODE_ADDR}/state`); break; } catch { await sleep(500); } }
  const st = await node('GET', '/state');
  if (st.relation !== spendVk) throw new Error(`the node runs the spend relation ${st.relation} and the contract pins ${spendVk}`);
  const [height, state] = [Number(await one('height')), await one('state')];
  if (height === 0 && st.state !== state) throw new Error('the node\'s genesis is not the contract\'s (another chain id or contract address?)');
  log({ leader: me, blocks: BLOCKS, feeTo: FEE_TO, caps, chainHeight: height, zirenLand: ZIREN_LAND ? (ZIREN_LAND === 'builtin' ? 'builtin' : 'command') : null, zirenVerifier: zirenVerifier || null, shrinkCodehash });
  if (lpMode) await refreshFee(true).catch(e => log({ alert: 'TAC_SPX_UNPRICED', error: said(e) }));
  else await refreshFee(true);
  // the quote follows the gas of the moment while a block is being proved too (a step awaits the whole proving): its own timer, throttled by refreshFee
  setInterval(() => refreshFee().catch((e) => log({ feeNotQuoted: said(e) })), Math.max(FEE_REFRESH, 5000));
  await replayArchive().catch((e) => log({ archiveReplayFailed: said(e) }));
  // a block proven before a restart and not landed: held again, and the next step checks it as it checks any held block (the state it was built on,
  // its time, its deposits, a leg that accepts its proof) before a transaction is sent for it
  const heldBefore = heldFile.load();
  if (heldBefore) { held = heldBefore; log({ heldRestored: heldBefore.height, settled: heldBefore.progress.mined, of: heldBefore.calls ? heldBefore.calls.length : null }); }
  if (PAY_OUT) log({ exitsFromArchive: exitsFromArchive(nodeHeight) });
  // the epoch's seed has a window of a few blocks: watched on its own, not between a block's proving and landing
  if (await seats(TURNS)) {
    const keeper = seedKeeper(TURNS);
    setInterval(() => keeper.keep().catch((e) => log({ seedNotKept: said(e) })), 3000);
    log({ seats: TURNS, keepsSeeds: true });
    if (SEATS_WANT !== 0) {
      const eth = async (to, sig, types, args = [], argTypes = []) => decode(types, bytesOf(await rpc.call('eth_call', [{ to, data: hexOf(calldataOf(sig, argTypes, args)) }, 'latest'])));
      const taker = makeSeatTaker({
        want: SEATS_WANT, me, seats: TURNS, call: eth, minEth: MIN_BALANCE ?? 0n, withLock: withTxLock, log,
        send: (to, data) => sendTx(rpc, KEY, to, data, { chainId }),
        ethBalance: async () => BigInt(await rpc.call('eth_getBalance', [me, 'latest'])),
      });
      const tryTake = () => taker.tick().then((done) => { if (done) clearInterval(seatTimer); }).catch((e) => log({ seatNotTaken: said(e) }));
      const seatTimer = setInterval(tryTake, 60_000);
      setTimeout(tryTake, 15_000);
    }
  }
  // registrations go out one at a time from the leader's key like its other transactions, not waited on, so a landing is never held up by one
  // (a registration is anyone's to post and goes out from the landing key without being waited for: its fee cap is five times the base fee, so a rise
  // of it cannot strand it ahead of every call the leader sends after, and one that a larger rise strands is sent again at the same nonce, dearer, until it is mined (`tend`), and it goes only while the leader is not paused and holds its minimum balance)
  // (with REGISTRAR_KEY they go from a key of their own instead: no lock, and no nonce shared with a landing, so one that is never mined holds up nothing
  // but the registrations after it)
  const regKey = env.REGISTRAR_KEY && env.REGISTRAR_KEY !== KEY ? env.REGISTRAR_KEY : null;
  const regMe = regKey ? addressOf(regKey).toLowerCase() : null, regMin = BigInt(env.REGISTRAR_MIN_WEI || '2000000000000000');
  if (regKey) log({ registrarKey: regMe, stopsBelowWei: String(regMin) });
  const registrar = makeRegistrar({ rpc, node, log, said, fromBlock: FROM_BLOCK,
    send: regKey ? (to, data) => sendTx(rpc, regKey, to, data, { chainId, wait: false, feeCapMultiple: 5, tend: true, maxBumps: 8 }) : (to, data) => withTxLock(() => sendTx(rpc, KEY, to, data, { chainId, wait: false, feeCapMultiple: 5, tend: true, maxBumps: 8 })),
    allowed: regKey ? async () => !isPaused() && BigInt(await rpc.call('eth_getBalance', [regMe, 'latest'])) >= regMin
      : async () => !isPaused() && (MIN_BALANCE == null || BigInt(await rpc.call('eth_getBalance', [me, 'latest'])) >= MIN_BALANCE) });
  setInterval(() => registrar.tick(), Number(env.REGISTER_SECS || 5) * 1000);
  // PEER_NODES: the spends waiting in this node are handed on to other leaders' nodes (mirror.mjs), so a seat holder that leads a slot has them to land
  const PEERS = peerOrigins(env.PEER_NODES), MEMPOOL_FILE = process.env.TACIT_NODE_MEMPOOL;
  // PULL_NODE + PULL_TOKEN: for a leader that takes no connection in: poll another leader's node (GET /spends, with the peer token that node sets as
  // TACIT_NODE_PEER_TOKEN) and give what it holds to this node (mirror.mjs)
  const PULL = peerOrigins(env.PULL_NODE)[0], PULL_TOKEN = env.PULL_TOKEN;
  if (PULL && PULL_TOKEN) {
    const pulled = new Set();
    let pulling = false;
    log({ pullingSpendsFrom: PULL });
    setInterval(async () => {
      if (pulling) return;
      pulling = true;
      try {
        const r = await fetch(`${PULL}/spends`, { headers: { authorization: `Bearer ${PULL_TOKEN}`, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
        if (!r.ok) throw new Error(`the peer node answered ${r.status}`);
        await pullSpends({ spends: await r.json(), seen: pulled, post: (spend) => node('POST', '/spend', spend) });
      } catch (e) { log({ pullFailed: said(e) }); } finally { pulling = false; }
    }, Math.max(POLL, 3000));
  }
  if (PEERS.length && MEMPOOL_FILE) {
    const seenSpends = new Set();
    let mirroring = false;
    log({ mirroringSpendsTo: PEERS });
    setInterval(async () => {
      if (mirroring) return;
      mirroring = true;
      try {
        const text = existsSync(MEMPOOL_FILE) ? readFileSync(MEMPOOL_FILE, 'utf8') : '[]';
        await mirrorSpends({ text, peers: PEERS, seen: seenSpends, post: (peer, spend) => fetch(`${peer}/spend`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(spend), signal: AbortSignal.timeout(15_000) }).then((r) => r.arrayBuffer()) });
      } catch (e) { log({ mirrorFailed: said(e) }); } finally { mirroring = false; }
    }, Math.max(POLL, 3000));
  }
  for (;;) {
    try { await step(); } catch (e) { log({ error: said(e), ...(e?.attempts?.length > 1 ? { endpoints: e.attempts } : {}) }); }
    if (again) { again = false; continue; }
    // between steps the node's mempool is looked at each second (a local read): a spend that arrives starts the next step at once
    const since = Date.now(), had = await node('GET', '/mempool').then((m) => m.ready, () => 0);
    while (Date.now() - since < POLL) {
      await sleep(1000);
      if ((await node('GET', '/mempool').then((m) => m.ready, () => 0)) > had) break;
    }
  }
}

main().catch((e) => { console.error(e); stopAll(); process.exit(1); });
