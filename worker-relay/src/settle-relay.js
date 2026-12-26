// ─────────────────────────────────────────────────────────────────────────────
// Settle relay — the confidential-op settle loop (network prove edition).
//
// Render service type: Background Worker (long-running). Proves on the Succinct network prover.
//
// Cycle:
//   1. GET /confidential/job → the next queued user op {jobId, type, op, memos, mode}.
//   2. feeGate(job): reject an unprofitable job (proof-bound fee < cost + margin) so
//      relaying stays profitable / spam-resistant while it's paying gas.
//   3. proveSettle({type, op}, timeout) → exec harness groth16 on Succinct, with a
//      per-job wall-clock ceiling so one poison witness can't wedge the FIFO.
//   4. settle(pv, proof, memos) with the SETTLE key — the proof-bound fee is paid to
//      msg.sender (the relay) inside the settle; the relayer cannot inflate/redirect it.
//   5. POST /confidential/ack {jobId, txHash} (or {jobId, error} on failure).
//   6. A relayed L2 exit that carried its recipe: activateExit(recipe) once the settle funded the escrow, when
//      the bound fee covers both transactions, then POST /confidential/ack {jobId, activateTx|activateError}.
//
// settle is permissionless: the contract independently verifies the proof against
// PROGRAM_VKEY. The relay never holds user funds or sees spending keys — only opening
// sigmas in the witness. It can only earn the bound fee.
// ─────────────────────────────────────────────────────────────────────────────

import { CFG, ADDR, OP_GAS, DEFAULT_OP_GAS, OP_PROVE } from './lib/config.js';
import { confidentialJob, confidentialWake, confidentialBatch, confidentialAck, confidentialStage, confidentialRefresh, confidentialActivateAck, confidentialOpenList, confidentialOpenJob, gasOrders, gasClear, shopOrders, shopClear, confidentialQueue, heartbeat, heartbeatIdle, setHeartbeatLedger, relayBooks, quoteAsset } from './lib/worker-client.js';
import { makeBatchWindow } from './lib/batch-window.js';
import { memoSafeOrder } from './lib/memo-order.js';
import { makeJobPicker } from './lib/job-picker.js';
import { proveSettle, proveMixed, proveSealed, boardAlive, withStageReport } from './lib/prover.js';
import { makeSerial } from './lib/serial.js';
import { runLoops } from './lib/worker-loops.js';
import { quoteTacForEth, deepest } from './lib/tac-quote.js';
import { makeGasSolver } from './lib/gas-solver.js';
import { makeShopSolver, isRoyaltyShop, shopAbi, SHOP_READ_ABI, SHOP_TOKEN_ABI, fillCall, refundCall, orderArg } from './lib/shop-solver.js';
import { abi as GAS_ABI, executeCall } from './lib/gas-calls.js';
import { notExecuted } from './lib/stdin-prover.js';
import { assertMemosMatchProof } from './lib/memo-root.js';
import { assertMemoPairing, memoClassOrderProblem } from './lib/memo-pairing.js';
import { consumedInput, consumedAck, unlandedDeposits, spentNullifiersOf } from './lib/spent-precheck.js';
import { findCarrier, isRevert, isPendingRevert, isRateLimited, isTransportFailure, errDetail, holdPendingRevert, splitRoutes, looseAllowed } from './lib/landed-elsewhere.js';
import { cbtcMintBlocker } from './lib/cbtc-mint-precheck.js';
import { cdpBlocker } from './lib/cdp-precheck.js';
import { bridgeMintBlocker } from './lib/bridge-mint-precheck.js';
import { poolMovedAck, splitByPool } from './lib/reserves-precheck.js';
import { bondBlocker } from './lib/farm-bond-precheck.js';
import { renewStaleMint } from './lib/bridge-mint-renew.js';
import { settleWallet, settleWallets, relayWallet, publicClient, ethUsdPrice, POOL, POOL_ABI, ROUTER } from './lib/chain.js';
import { ETH, ledger } from './lib/income-ledger.js';
import { makeBooksRestorer } from './lib/ledger-restore.js';
import { ROUTER_EXIT_ABI, recipeArgs, exitCheck, activationCover } from './lib/exit-activate.js';
import { makeAbandonedSettles } from './lib/abandoned-settles.js';
import { quoteRelayFee, provePriceUsd, replenishOnce, drainToSink, feeAssets, depositArrivedProve, lastProverCredit, readProverCredit, creditForEager } from './replenish.js';
import { proveFloorWei } from './lib/prove-floor.js';
import { openable, pickOpen, ethFeeWei, feeCoversSettle, STALE_PROOF_SELECTORS, pvFees } from './lib/open-board.js';
import { boardProving, standingNote, creditShort, makeProvePause } from './lib/prove-pause.js';
import { replenishDue } from './lib/replenish-schedule.js';
import { tipFor, makeTipFloor, TIP_HISTORY_BLOCKS, TIP_PERCENTILE } from './lib/gas-tip.js';
import { feeCapFor } from './lib/fee-cap.js';
import { SETTLE_TIP_MIN_TOTAL_WEI, SETTLE_TIP_CAP_WEI, CAP_MULT_MAX, CAP_MULT_MIN, settleFundsNeed } from './lib/settle-fees.js';
import { safeErr } from './lib/safe-err.js';
import { revertSelector, opExpiry } from './lib/revert-data.js';
import { encodeFunctionData, keccak256, toHex } from 'viem';

const log = (...a) => console.log(`[settle ${new Date().toISOString()}]`, ...a);

// A direct settle pays the sender. Another sender can finish a job without earning us the fee.
// The receipt reader can only check the books. It never submits, acknowledges or activates a job.
function receiptOptions({ client = publicClient, sender = settleWallet?.account?.address, price = ethUsdPrice, sleep, schedule, log: report = log }) {
  const scope = keccak256(toHex([CFG.network, CFG.chainId, POOL, sender].join(':').toLowerCase()));
  return { client, sender, pool: POOL, scope, price, sleep, schedule, log: report, cron: CFG.runMode === 'cron' };
}
export async function bookSettled(jobs, txHash, { books = ledger, receipt, ...options } = {}) {
  try {
    await books.receipts.book(jobs, txHash, receiptOptions(options), receipt);
  } catch { log('could not record settle receipt, check relay books'); }
}
export function restoreSettlements({ books = ledger, fetchBooks = relayBooks, ...options } = {}) {
  const opts = receiptOptions(options);
  // Keep new fees out of the buyback base until we know which transactions were already included.
  books.receipts.hold(opts);
  return makeBooksRestorer({ ledger: books, fetchBooks, log, onReady: () => books.receipts.resume(opts) });
}
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
// Idle, the relay waits on the API's wake (a job accepted wakes it at once) rather than a fixed pause, for up to SETTLE_WAKE_SECS; an API
// without the route, or a call that fails, falls back to the SETTLE_POLL_SECS pause.
async function idleWait() {
  const t0 = Date.now();
  if (CFG.settleWakeSecs > 0) {
    const r = await confidentialWake(Math.max(CFG.settleWakeSecs, CFG.settlePollSecs)).catch(() => null);
    // a wake is a job just taken, often a proof posted at a press: the board is read at once, not at its next OPEN_BOARD_POLL_SECS
    if (r?.woke === true) openReadAt = 0;
    if (typeof r?.woke === 'boolean') return;
  }
  const left = CFG.settlePollSecs - (Date.now() - t0) / 1000;
  if (left > 0) await sleep(left);
}

// Settle submission: a private endpoint accepting a transaction is not the same as a builder including it,
// and an un-included settle costs a proof that was already paid for. These bound how hard the relay tries
// before giving up, and how cheap a tip it is willing to start from.
const TIP_FLOOR_WEI = CFG.settleTipFloorWei;   // only a fallback now: the rate used when the fee history cannot be read
// The smallest total priority payment worth a builder's attention. A floor on the total rather than on the rate, so a
// 350k-gas settle stays worth including without a 3.5M-gas batch paying the same rate for it.
const TIP_MIN_TOTAL_WEI = SETTLE_TIP_MIN_TOTAL_WEI;   // 0.00002 ETH, lib/settle-fees.js (the monitor prices a settle with the same figures)
// The floor a settle actually offers starts at that figure and tunes itself between it and SETTLE_TIP_MIN_TOTAL_LOW_WEI (0.000004 ETH):
// it falls 3% for each settle that lands in its first round and doubles for each that does not (lib/gas-tip.js makeTipFloor). With a
// settle sent to every private endpoint at once, 25 of 26 land in the first round at the full floor (2026-10-17), so most of the floor
// is paid for nothing; the funds the wallet must hold are still reckoned at the full figure.
const tipFloor = makeTipFloor({ startWei: TIP_MIN_TOTAL_WEI, minWei: BigInt(process.env.SETTLE_TIP_MIN_TOTAL_LOW_WEI || '4000000000000'), maxWei: TIP_MIN_TOTAL_WEI });
// What the board lane says of a proof it is waiting on, passed on to the API for each job the proof is for (worker/src/confidential-settle.js stageJob), so the holder's page
// can say "waiting for a prover" and "a prover is getting ready" in place of one bar. Never waited on: a word that fails to arrive costs the page its detail, not the job.
const stageReport = (ids) => (stage) => { for (const jobId of ids) confidentialStage({ jobId, stage }).catch(() => {}); };
const TIP_CAP_WEI = SETTLE_TIP_CAP_WEI;               // 2 gwei
const SUBMIT_ROUNDS = Math.max(1, parseInt(process.env.SETTLE_SUBMIT_ROUNDS || '3', 10));
const RECEIPT_WAIT_MS = Math.max(12_000, parseInt(process.env.SETTLE_RECEIPT_WAIT_MS || '90000', 10));   // a block is 12 s; each round is a few blocks
// A rate-limited endpoint is asked once more after this pause (plus up to as much again), and only while no endpoint has taken the transaction.
const RATE_LIMIT_BACKOFF_MS = Math.max(0, parseInt(process.env.SETTLE_RATE_LIMIT_BACKOFF_MS || '2500', 10));
// From this round on (1-based; the last by default) the public mempool is offered the transaction too, even when a private endpoint took it, if SETTLE_ALLOW_PUBLIC=1:
// the private routes have each had their rounds. A copy landing first costs the relay its fee and nothing else: the op is done (landed by another sender, below).
const PUBLIC_FROM_ROUND = Math.max(1, parseInt(process.env.SETTLE_PUBLIC_FROM_ROUND || String(Math.max(1, parseInt(process.env.SETTLE_SUBMIT_ROUNDS || '3', 10))), 10));
// One more wait, after the rounds, for a settle some endpoint accepted that has not been included yet: three settles were acked failed and
// landed 1, 51 and 89 seconds later. 0 skips it.
const LATE_WAIT_MS = Math.max(0, parseInt(process.env.SETTLE_LATE_WAIT_MS || '120000', 10));
const INCLUSION_POLL_MS = 4_000;
// The routes that simulate a transaction and drop it when it would revert, so it cannot cost the relay gas (lib/landed-elsewhere.js splitRoutes): asked first, and the only
// ones used for a settle that is on the open board. The builders reached directly are not on this list.
const PROTECTED_HOSTS = new Set(String(process.env.SETTLE_PROTECTED_HOSTS || 'rpc.flashbots.net,rpc.mevblocker.io').split(',').map((s) => s.trim()).filter(Boolean));
const isProtected = (url) => { try { return PROTECTED_HOSTS.has(new URL(url).hostname); } catch { return false; } };
// How long a settle that would revert in the pending block (another sender's copy ahead of it) is held back, not sent, to see that copy land.
const PRESEND_HOLD_MS = Math.max(0, parseInt(process.env.SETTLE_PRESEND_HOLD_MS || '30000', 10));
// How long a settle that an endpoint refuses because it reverts in the PENDING block is offered again, every PENDING_POLL_MS, before the
// rounds below take over (lib/landed-elsewhere.js holdPendingRevert). 0 turns it off.
const PENDING_HOLD_MS = Math.max(0, parseInt(process.env.SETTLE_PENDING_HOLD_MS || '90000', 10));
const PENDING_POLL_MS = 4_000;
// How far before a settle's first broadcast to look for another landing of the same proof: covers a second relay
// that claimed the same job and proved it in parallel.
const LANDED_MARGIN_BLOCKS = 32n;
// How far back a job whose inputs are already gone looks for the settle that consumed them (about a day).
const CONSUMED_LOOKBACK_BLOCKS = BigInt(process.env.SETTLE_CONSUMED_LOOKBACK_BLOCKS || '7200');
// A node's answer when this key's nonce is already used — by another sender on the key (the header relay can
// share it) or by an earlier broadcast of ours that landed. Clients word it differently.
export const NONCE_TAKEN = /nonce ?too ?low|lower than the current nonce|nonce has already been used|NONCE_EXPIRED/i;
const NONCE_REFRESHES = 3;

// Count of jobs relayed for free this process — surfaced in the log so an unpaid relay is observable
// rather than something you infer later from an empty wallet.
let unpricedJobs = 0;
// Jobs taken with a fee under their cost (the share the relay carries, config gateSubsidyBps) and what that came to.
let carriedJobs = 0, carriedUsd = 0;

// Reject a job whose proof-bound fee doesn't cover its all-in cost + margin.
// The fee is carved from the op input and enforced by the guest, so the worker
// already knows the USD value it will collect: the op carries feeUsd (preferred),
// or feeAsset/feeAmountUsd. If it's absent we can't price it — self-settle jobs
// (mode 'prove' or user-pays-gas) bypass the gate.
export async function feeGate(job, liveGasGwei, provePriceUsd, ethPriceUsd) {
  if (job.mode === 'prove') return { ok: true, reason: 'prove-only (no on-chain submit)' };
  // DERIVED value only. `job.feeUsd` is computed by the worker from the op's own fee legs (the same
  // witness fields the guest enforces); `job.op` is client JSON and is never trusted for the fee. The worker
  // strips `op.feeUsd` on submit, and this gate never reads it.
  const feeUsd = Number(job.feeUsd ?? NaN);
  if (!Number.isFinite(feeUsd)) {
    // An op that carries no priced fee is unpaid work. By default it is relayed as a logged subsidy;
    // RELAY_REQUIRE_PRICED_FEE=1 refuses it.
    if (CFG.requirePricedFee) {
      return { ok: false, reason: 'op carries no priced fee and RELAY_REQUIRE_PRICED_FEE=1' };
    }
    unpricedJobs++;
    log(`UNPAID: job type=${job.type} carries no op.feeUsd — relaying at our own expense (${unpricedJobs} so far this process)`);
    return { ok: true, reason: 'fee not priced (accepted as subsidy — set RELAY_REQUIRE_PRICED_FEE=1 to refuse)' };
  }
  const q = quoteRelayFee({
    op: job.type,
    tradeSizeUsd: Number(job.op?.tradeSizeUsd ?? 0),
    liveGasGwei,
    provePriceUsd,
    ethPriceUsd,
  });
  // Hold the fee to the op's MARGINAL cost by default (see gateIncludesMaintenance in config): fixed overhead is
  // carried by the margin, not charged to each op.
  const need = CFG.gateIncludesMaintenance ? q.costUsd : q.marginalCostUsd;
  const label = CFG.gateIncludesMaintenance ? 'cost' : 'marginal cost';
  // The relay carries up to gateSubsidyBps of that cost itself (see config), so a fee quoted a little earlier, at a
  // lower gas price, is still taken.
  const least = need * (1 - CFG.gateSubsidyBps / 10_000);
  if (feeUsd + 1e-9 < least) {
    // `reason` is logged AND acked to the job, where the submitter can read it. It must not carry the dollar value
    // of their fee: for an asset priced from private config (cTAC) that value is units x the private reference
    // price, which stays private. Our own cost is not sensitive.
    return { ok: false, reason: `bound fee $${feeUsd.toFixed(4)} < ${label} $${need.toFixed(4)}`, publicReason: `bound fee is below the ${label} of $${need.toFixed(4)} at current gas and PROVE prices` };
  }
  if (feeUsd + 1e-9 < need) {
    carriedJobs++; carriedUsd += need - feeUsd;
    log(`CARRIED: job ${job.jobId ?? '?'} type=${job.type} fee $${feeUsd.toFixed(4)} under the ${label} $${need.toFixed(4)}, relayed — the relay carries $${(need - feeUsd).toFixed(4)} (${carriedJobs} so far this process, $${carriedUsd.toFixed(4)})`);
    return { ok: true, reason: `fee $${feeUsd.toFixed(4)} is under the ${label} $${need.toFixed(4)}: relayed, the relay carries the rest`, quote: q, carried: need - feeUsd };
  }
  return { ok: true, reason: `fee $${feeUsd.toFixed(4)} ≥ ${label} $${need.toFixed(4)}`, quote: q };
}

async function liveGasGwei() {
  try {
    const gp = await publicClient.getGasPrice();
    return Number(gp) / 1e9;
  } catch { return 1; } // fall back to ~1 gwei
}

// Batch several queued transfers into one settle when they can share it. Gas is charged per settle, so the
// members split it; it also means a settle transaction stops mapping to a single user. Returns true when it
// handled work. Anything that isn't batchable falls through to the single-job path untouched.
// Build, price and submit a settle. Shared by the single and batched paths so both get identical fee
// pricing and the same endpoint fall-through. Keep the receipt that established inclusion for the books.
async function submitSettle(proof, memos, label, { competitive = false, jobs = [] } = {}) {
  // The memos shipped with the settle must be the ones the proof commits to; the pool rejects any other set, so
  // a divergence is caught here before a settle is paid for.
  assertMemosMatchProof(proof.publicValues, memos);
  // And they must land on the leaves they were sealed for: the pool pairs the list by place and takes any order that hashes right (lib/memo-pairing.js).
  assertMemoPairing(proof.publicValues, memos, jobs);
  // Whoever lands this proof settles the op (see lib/landed-elsewhere.js), so a transaction that ran these public
  // values is this job's result even when another sender landed it first. Sent through another contract, only the
  // pool's logs show what ran, and they carry the memos, not the public values: those are looked for second.
  const fromBlock = (await publicClient.getBlockNumber()) - LANDED_MARGIN_BLOCKS;
  const logged = (memos || []).filter((m) => String(m || '').replace(/^0x/i, '').length >= 64);
  let receipt;
  const getReceipt = async (hash) => {
    const r = await publicClient.getTransactionReceipt({ hash });
    if (r?.status === 'success') receipt = r;
    return r;
  };
  const client = { ...publicClient, getTransactionReceipt: ({ hash }) => getReceipt(hash) };
  const landed = async () => (await findCarrier({ client, pool: POOL, needles: [proof.publicValues], fromBlock }))
    || (logged.length ? findCarrier({ client, pool: POOL, needles: logged, fromBlock }) : null);
  let txHash;
  try {
    txHash = await submitCall({ address: POOL, abi: POOL_ABI, functionName: 'settle', args: [proof.publicValues, proof.proof, memos] }, label, { landed, competitive, getReceipt });
  } catch (e) {
    // Both batch paths fall back to individual jobs. A broadcast may still land.
    // Watch its candidates as one fee, without another ack or send.
    if (jobs.length > 1 && e.broadcastHashes?.length) bookSettled(jobs, e.broadcastHashes);
    throw e;
  }
  if (jobs.length) bookSettled(jobs, txHash, { receipt });
  return { txHash, receipt };
}

// Wait for a broadcast to land — or for it to become impossible to land.
//
// Waiting on a receipt alone cannot tell "slow" from "dead". A transaction is DEAD the moment another sender on
// this key mines a transaction with the same nonce: nothing we sent under that nonce can ever be included, yet a
// receipt wait sits out its full timeout, and every escalation round re-broadcasts at the SAME nonce and is dead
// too.
//
// So each poll checks both things: has any of OUR broadcasts landed, and has this nonce been consumed. The
// receipts are always checked first, and once more after a short pause before declaring the nonce taken — the
// block that consumed it may be ours, with its receipt not yet visible. Dependencies are injected so the
// timing and the chain can be faked in a test.
//   -> { state: 'landed' | 'reverted', hash } | { state: 'taken' } | { state: 'timeout' }
export async function awaitInclusion({
  hashes, nonce, waitMs, pollMs = INCLUSION_POLL_MS, getReceipt, getConfirmedNonce,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, recheckMs = 3_000,
}) {
  const verdict = async () => {
    for (const h of hashes) {
      const r = await getReceipt(h).catch(() => null);
      if (r) return { state: r.status === 'success' ? 'landed' : 'reverted', hash: h };
    }
    return null;
  };
  const deadline = now() + waitMs;
  for (;;) {
    const v = await verdict();
    if (v) return v;
    const confirmed = await getConfirmedNonce().catch(() => null);
    if (confirmed !== null && confirmed !== undefined && BigInt(confirmed) > BigInt(nonce)) {
      await sleep(recheckMs);
      return (await verdict()) || { state: 'taken' };
    }
    if (now() >= deadline) return { state: 'timeout' };
    await sleep(pollMs);
  }
}

// Submit one relay transaction — a settle (gas estimated here), or an exit activation whose `gasLimit` the caller
// already fixed and simulated at. `landed` (optional) names a transaction by another sender that already did this
// call's work; it is asked whenever the call turns out to have nothing left to do, and its answer is returned as
// the result.
// Every send from the settle wallet takes its turn here. The settle loop can run more than once at a time (CFG.settleConcurrency), and a send reads the
// account's pending nonce as it goes out: two at once would share one, and the second would replace the first. The turn is held through the wait for
// inclusion, so the next send sees the nonce this one used. Proving is not inside it and overlaps freely.
const walletTurn = makeSerial();
function submitCall(base, label, opts = {}) { return walletTurn.run(() => sendCall(base, label, opts)); }
async function sendCall(base, label, { gasLimit = null, landed = null, competitive = false, getReceipt = (hash) => publicClient.getTransactionReceipt({ hash }) } = {}) {
  // Price + estimate on the PUBLIC client, never the private endpoint. Left to itself viem derives the fee
  // cap (and nonce/gas) through the settle transport, and a cap taken from a lagging view of the base fee
  // gets the tx rejected outright as unincludable. Base fee can also climb between pricing and inclusion, so
  // cap at 3x the current base fee (refunded — only base plus tip is actually paid).
  let [blk, nonce, gasEst, feeHist, balance] = await Promise.all([
    publicClient.getBlock({ blockTag: 'latest' }),
    publicClient.getTransactionCount({ address: settleWallet.account.address, blockTag: 'pending' }),
    gasLimit ? null : publicClient.estimateContractGas({ ...base, account: settleWallet.account }).catch(() => null),
    publicClient.getFeeHistory({ blockCount: TIP_HISTORY_BLOCKS, rewardPercentiles: [TIP_PERCENTILE] }).catch(() => null),
    publicClient.getBalance({ address: settleWallet.account.address }).catch(() => null),
  ]);
  const data = encodeFunctionData({ abi: base.abi, functionName: base.functionName, args: base.args });
  let baseFee = blk.baseFeePerGas ?? 0n;
  // What recent blocks actually paid, floored on what this settle offers in TOTAL rather than per gas (lib/gas-tip.js).
  // The total is what matters: the proportional term alone is worth a fraction of a cent on a ~600k-gas settle, which a
  // private endpoint accepts and then never lands, while a rate fixed high enough to fix that overpays by multiples
  // once gas is cheap. A history we cannot read falls back to that fixed rate.
  const gasForTip = gasLimit || (gasEst ? (gasEst * 12n) / 10n : 0n);
  let tip = tipFor({ rewards: feeHist && feeHist.reward, gas: gasForTip, minTotalWei: tipFloor.value(), capWei: TIP_CAP_WEI, fallbackWei: TIP_FLOOR_WEI });

  const call = { ...base, ...(gasLimit ? { gas: gasLimit } : gasEst ? { gas: (gasEst * 12n) / 10n } : {}) };
  // The fee cap each round sends with: the full multiple of the base fee when the wallet covers it, a lower one when it does
  // not (lib/fee-cap.js). A node refuses a send whose gas limit times cap the wallet cannot cover, and only base plus tip is
  // paid, so a wallet short of the full cap settles at the cap it can stand behind instead of holding the queue.
  let capNoted = false;
  const capNow = () => {
    if (balance == null) return baseFee * 3n + tip;          // the balance could not be read: the full cap, as before
    const c = feeCapFor({ balance, gas: call.gas ?? SETTLE_FUNDS_GAS, base: baseFee, tip, maxMult: CAP_MULT_MAX, minMult: CAP_MULT_MIN });
    if (c.mult < Number(CAP_MULT_MAX) / 1000 && !capNoted) { capNoted = true; log(`${label} wallet holds ${(Number(balance) / 1e18).toFixed(4)} ETH: fee cap ${c.mult} base fees instead of ${Number(CAP_MULT_MAX) / 1000}`); }
    return c.maxFee;
  };
  const endpoints = settleWallets.length ? settleWallets : [{ url: 'default', wallet: settleWallet }];
  // Rotation covers the PRIVATE endpoints only; a public one is appended after them on every round. Rounds
  // advance on non-inclusion, not on refusal, so rotating a public endpoint into the lead would put a
  // healthy-but-slow settle into the open mempool — where the bound fee is copied and ours lands as a
  // revert. Public stays what its comment claims: reached only once every private endpoint has been tried.
  const isPublicUrl = (u) => /PUBLIC/.test(u);
  const privateEps = endpoints.filter((e) => !isPublicUrl(e.url));
  const publicEps = endpoints.filter((e) => isPublicUrl(e.url));
  const endpointsFor = (r) => (privateEps.length
    ? [...privateEps.map((_, i) => privateEps[(i + r) % privateEps.length]), ...publicEps]
    : publicEps);
  // Every private endpoint gets the round's transaction at once (the same nonce, fee and bytes, so the same transaction offered to more
  // builders): a settle is no longer left a whole receipt wait on one endpoint whose builders did not win the next blocks. The price
  // rises every round.
  const epsPerTip = 1;
  // Every broadcast under this nonce. A later round REPLACES an earlier one, but the earlier hash can still
  // be the one that lands, so all of them are checked before the job is called failed.
  const seen = [];
  let lastErr;

  // A call that would revert now is never broadcast. The public node is asked, not a private endpoint, and an
  // unreachable node is not a verdict. Returns the revert, or null.
  // The revert carries its selector when any node will name it (lib/revert-data.js), for the ack's words.
  const wouldRevert = async () => {
    try { await publicClient.call({ account: settleWallet.account, to: base.address, data, ...(base.value ? { value: base.value } : {}) }); return null; }
    catch (e) {
      if (!isRevert(e)) return null;
      e.revertSelector = await revertSelector(e, { from: settleWallet.account.address, to: base.address, data }, { chainId: CFG.chainId }).catch(() => null);
      return e;
    }
  };
  // The same simulation against the PENDING block: true when something ahead of this settle there (usually another sender's copy of it) makes it revert. A node that cannot
  // answer for the pending block says nothing, which is no.
  const wouldRevertPending = async () => {
    try { await publicClient.call({ account: settleWallet.account, to: base.address, data, blockTag: 'pending', ...(base.value ? { value: base.value } : {}) }); return false; }
    catch (e) { return isRevert(e); }
  };
  // One of our own broadcasts that landed: its hash, or a thrown revert. Null while none has a receipt.
  const ownReceipt = async () => {
    for (const h of seen) {
      const r = await getReceipt(h).catch(() => null);
      if (!r) continue;
      if (r.status !== 'success') return finishReverted(h);
      return h;
    }
    return null;
  };
  const elsewhere = async () => {
    if (!landed) return null;
    const h = await landed().catch((e) => { log(`${label} could not look for another landing: ${String(e && e.message).slice(0, 120)}`); return null; });
    if (h) log(`${label} landed by another sender as ${h}: the op is done, and the bound fee went to that sender`);
    return h;
  };
  // Our transaction reverted: the op is done if another landing of it explains the revert.
  const finishReverted = async (h) => {
    const other = await elsewhere();
    if (other) return other;
    // The same call asked again names why, so the ack can say it (a moved pool is proved again, not shown as a bare hash).
    const why = await wouldRevert().catch(() => null);
    throw Object.assign(new Error(`${base.functionName} reverted ${h}`), why?.revertSelector ? { revertSelector: why.revertSelector } : {});
  };
  // Nothing we could send would succeed any more: our own landing, another sender's, or the revert itself.
  const settledOrDead = async (revert) => {
    const mine = await ownReceipt();
    if (mine) return mine;
    const other = await elsewhere();
    if (other) return other;
    throw revert;
  };

  // Rounds escalate two things at once: the tip, and which private endpoint goes first. Submission acceptance
  // is NOT inclusion: without a bounded wait the job sits on viem's default timeout and then throws away a
  // proof the relay has already paid for. The proof stays in memory across rounds, so escalating is free;
  // re-proving is not. Every round starts with a simulation, so a settle whose inputs went (to our own earlier
  // broadcast, or to a copy) is resolved instead of sent again.
  let refreshes = 0;
  for (let round = 0; round < SUBMIT_ROUNDS; round++) {
    // Reprice against the LIVE base fee each round, not the snapshot taken before the first submit. The 3x
    // multiplier is what absorbs a climb between pricing and inclusion, but applied to a stale snapshot it
    // absorbs nothing: if base fee more than triples across the ~4.5 minutes these rounds span, all three
    // carry the same unincludable cap, escalating the tip changes nothing, and an already-paid Groth16 proof
    // is discarded. A gas spike is exactly when a settle is slow enough to reach a later round, so the stale
    // case and the case the multiplier exists for are the same case.
    if (round > 0) {
      const fresh = await publicClient.getBlock({ blockTag: 'latest' }).catch(() => null);
      if (fresh && (fresh.baseFeePerGas ?? 0n) > baseFee) {
        baseFee = fresh.baseFeePerGas;
        log(`${label} base fee moved to ${baseFee} wei — repricing this round's cap against it`);
      }
    }
    const dead = await wouldRevert();
    if (dead) return settledOrDead(dead);
    // Not sent while something ahead of it in the pending block makes it revert: wait to see that copy land (the op is then done, landed by another sender, at no cost to us),
    // and if it never does, go on through the revert-protected routes alone.
    let forceProtected = false;
    if (PRESEND_HOLD_MS > 0 && await wouldRevertPending()) {
      log(`${label} would revert in the pending block (something ahead of it, usually another sender's copy): not sent yet, watching for it to land for up to ${PRESEND_HOLD_MS / 1000}s`);
      const w = await holdPendingRevert({ stuck: [1], holdMs: PRESEND_HOLD_MS, pollMs: 3_000, dead: wouldRevert, resend: async () => ((await wouldRevertPending()) ? [1] : []) });
      if (w.state === 'dead') return settledOrDead(w.value);
      forceProtected = w.state !== 'accepted';
      log(forceProtected ? `${label} still reverts in the pending block after ${PRESEND_HOLD_MS / 1000}s: sending through the revert-protected routes only` : `${label} the pending block lets it through now: sending`);
    }
    const tx = { ...call, nonce, maxFeePerGas: capNow(), maxPriorityFeePerGas: tip };
    // Marked only now: a call refused by the simulation above was never put on the wire, so it must not hold the
    // prover top-up behind a nonce that nothing will ever consume.
    lastBroadcastNonce = Math.max(lastBroadcastNonce, nonce);
    let txHash, taken = false;
    // The private endpoints all at once; the public one only when none of them took it.
    const sendVia = async ({ url, wallet }) => {
      try {
        const h = await wallet.writeContract(tx);
        // A builder's RPC may answer an accepted transaction with something that is not its hash (Titan: null, Lightspeed: an object, seen 2026-11-19). It took it, and
        // the hash is the same one the other routes return: only a real one is kept to look for the receipt, and only a real one is ever reported.
        const real = typeof h === 'string' && /^0x[0-9a-fA-F]{64}$/.test(h);
        if (real) { if (!seen.includes(h)) seen.push(h); txHash ||= h; }
        log(`${label} submitted via ${url} (round ${round + 1}, tip ${tip} wei) ${real ? h : '(accepted; it did not answer with a transaction hash)'}`);
        if (/PUBLIC/.test(url)) log(`${label} WARNING: settling over the PUBLIC mempool — the bound fee is exposed to a searcher`);
        return 'ok';
      } catch (e) {
        if (/already known|known transaction|already imported/i.test(String(e && e.message))) return 'ok';   // the same transaction, already there
        lastErr = e;
        log(`${label} submit via ${url} failed: ${errDetail(e)}`);
        if (NONCE_TAKEN.test(String(e && e.message))) return 'taken';
        if (isRevert(e)) return 'revert';
        if (isPendingRevert(e)) return 'pending';
        if (isRateLimited(e)) return 'limited';
        return 'err';
      }
    };
    const order = endpointsFor(round);
    const allPriv = order.filter((x) => !/PUBLIC/.test(x.url)), pub = order.filter((x) => /PUBLIC/.test(x.url));
    // The revert-protected routes first; the others (builders reached directly, which include a reverting transaction and take its fee) only if none of those objected, nothing
    // ahead of it in the pending block reverts it, and it is not on the open board.
    const { prot, loose } = splitRoutes(allPriv, isProtected);
    const outsP = await Promise.all(prot.map(sendVia));
    const gate = looseAllowed({ competitive, forceProtected, protectedAnswers: outsP, hasLoose: loose.length > 0, pendingReverts: loose.length > 0 && !competitive && !forceProtected && await wouldRevertPending() });
    if (loose.length && !gate.ok) log(`${label} not offered to the ${loose.length} route(s) that include a reverting transaction: ${gate.why}`);
    const priv = [...prot, ...(gate.ok ? loose : [])];
    const outsL = gate.ok ? await Promise.all(loose.map(sendVia)) : [];
    const outs = [...outsP, ...outsL];
    if (outs.includes('taken')) taken = true;
    // An endpoint that rate-limited us is asked once more after a short pause, but only while nothing has taken the transaction: with another endpoint carrying it, the
    // next round does the asking and a burst of requests does not help.
    if (!txHash && !taken && RATE_LIMIT_BACKOFF_MS > 0 && outs.includes('limited')) {
      log(`${label} rate limited by ${priv.filter((_, i) => outs[i] === 'limited').length} endpoint(s) and not taken by another: asking again in ${Math.round(RATE_LIMIT_BACKOFF_MS / 1000)}s`);
      await sleep((RATE_LIMIT_BACKOFF_MS + Math.floor(Math.random() * RATE_LIMIT_BACKOFF_MS)) / 1000);   // this file's sleep takes seconds
      const again = priv.filter((_, i) => outs[i] === 'limited');
      const r2 = await Promise.all(again.map(sendVia));
      if (r2.includes('taken')) taken = true;
    }
    // An endpoint that simulates against the pending block says this settle reverts there. Another endpoint taking it changes nothing
    // (Flashbots Protect accepts it and does not include it while it would revert), and a higher tip or the next round's wait does not either:
    // offer it again every few seconds, to the endpoints that refused, until the pending block lets it through.
    if (outs.includes('pending') && !taken && PENDING_HOLD_MS > 0) {
      log(`${label} reverts in the pending block (an endpoint says so): offering it again every ${PENDING_POLL_MS / 1000}s for up to ${PENDING_HOLD_MS / 1000}s`);
      const held = await holdPendingRevert({
        stuck: priv.filter((_, i) => outs[i] === 'pending'), holdMs: PENDING_HOLD_MS, pollMs: PENDING_POLL_MS, dead: wouldRevert,
        resend: async (eps) => { const r = await Promise.all(eps.map(sendVia)); if (r.includes('taken')) taken = true; return eps.filter((_, i) => r[i] === 'pending'); },
      });
      if (held.state === 'dead') return settledOrDead(held.value);
      log(held.state === 'accepted' ? `${label} accepted once the pending block let it through` : `${label} still reverts in the pending block after ${PENDING_HOLD_MS / 1000}s: going on with the rounds`);
    }
    // An endpoint's revert is only a verdict once the public node agrees; one lagging a block says nothing.
    if (!txHash && outs.includes('revert')) { const dead = await wouldRevert(); if (dead) return settledOrDead(dead); }
    if (!taken && pub.length && !competitive && !forceProtected && (!txHash || round + 1 >= PUBLIC_FROM_ROUND)) {
      for (const ep of pub) {
        const o = await sendVia(ep);
        if (o === 'ok') break;
        if (o === 'taken') { taken = true; break; }
        if (o === 'revert') { const dead = await wouldRevert(); if (dead) return settledOrDead(dead); }
      }
    }

    // Wait for inclusion — but stop early if this nonce is consumed by someone else, since nothing broadcast under
    // it can land any more (see awaitInclusion). A submit error that already said "nonce taken" skips the wait.
    if (txHash && !taken) {
      const res = await awaitInclusion({
        hashes: seen, nonce, waitMs: RECEIPT_WAIT_MS,
        getReceipt,
        getConfirmedNonce: () => publicClient.getTransactionCount({ address: settleWallet.account.address, blockTag: 'latest' }),
      });
      if (res.state === 'landed') { const f = tipFloor.record(round === 0); log(`${label} landed in round ${round + 1}; the tip floor is now ${f} wei in total`); return res.hash; }
      // A revert is the chain's verdict and is terminal — unless another landing of the same work caused it.
      if (res.state === 'reverted') return finishReverted(res.hash);
      if (res.state === 'taken') { log(`${label} nonce ${nonce} was consumed by another sender before ours landed`); taken = true; }
      else log(`${label} not included within ${RECEIPT_WAIT_MS}ms at tip ${tip} wei — escalating`);
    }

    // The nonce is spent. If one of our own broadcasts spent it, that transaction is the answer; otherwise another
    // sender took it, none of ours can land any more, and the proof is still good — send again at a fresh nonce.
    if (taken) {
      const mine = await ownReceipt();
      if (mine) { log(`${label} landed as ${mine}`); return mine; }
      if (refreshes < NONCE_REFRESHES) {
        refreshes += 1;
        nonce = await publicClient.getTransactionCount({ address: settleWallet.account.address, blockTag: 'pending' });
        log(`${label} nonce taken by another sender — sending again at nonce ${nonce}`);
        round -= 1; // a fresh nonce is not an escalation
        continue;
      }
      break;
    }

    // A replaced transaction can still be the included one; check before spending another round.
    const mine = await ownReceipt();
    if (mine) { log(`${label} landed as ${mine}`); return mine; }

    // An endpoint not yet tried at this price goes first, before the price rises. Non-inclusion says nothing about
    // which of the two it was: a private endpoint reaches only the builders it has, and one that builds few blocks
    // leaves a perfectly well-priced settle sitting. Re-broadcasting the identical transaction costs nothing (same
    // nonce, same fee, same bytes — the same transaction, just offered more widely), while raising the tip for it
    // pays a premium for a problem the tip never had.
    if ((round + 1) % epsPerTip) continue;
    if (tip >= TIP_CAP_WEI) break; // nothing left to escalate; further rounds would be identical
    tip = tip * 3n > TIP_CAP_WEI ? TIP_CAP_WEI : tip * 3n; // a replacement must clear the node's bump rule
  }

  // Last look before giving up. A private endpoint keeps re-submitting an accepted bundle for far longer
  // than the rounds above wait, so "we stopped waiting" and "it did not land" are different facts — and the
  // job is about to be acked FAILED, which is terminal and never retried. Getting this wrong tells a user
  // their op failed while it is settling, with no way to reach the tx hash.
  const late = await ownReceipt();
  if (late) { log(`${label} landed as ${late} after the wait window closed`); return late; }
  // Something was accepted and may still be on its way: wait it out once more before the verdict, the same way the rounds did
  // (a landing, a revert, or the nonce taken ends the wait early).
  if (seen.length && LATE_WAIT_MS > 0) {
    log(`${label} accepted but not yet included — waiting up to ${LATE_WAIT_MS}ms more before calling it failed`);
    const more = await awaitInclusion({
      hashes: seen, nonce, waitMs: LATE_WAIT_MS,
      getReceipt,
      getConfirmedNonce: () => publicClient.getTransactionCount({ address: settleWallet.account.address, blockTag: 'latest' }),
    });
    if (more.state === 'landed') { log(`${label} landed as ${more.hash} in the extra wait`); return more.hash; }
    if (more.state === 'reverted') return finishReverted(more.hash);
  }
  const other = await elsewhere();
  if (other) return other;
  // An endpoint's refusal is only the answer when none took the transaction: with one that did, the settle was accepted and never
  // included, whatever another endpoint said on the way.
  const e = (seen.length ? null : lastErr) || new Error(`${base.functionName} accepted but never included after ${SUBMIT_ROUNDS} rounds (last tip ${tip} wei)`);
  // Carry the broadcast hashes so the caller can name them rather than reporting a bare failure: a
  // still-pending bundle may yet land, and these are the only handles on it.
  e.broadcastHashes = seen.slice();
  throw e;
}

// A relayed exit that carried its recipe: activate it now that the settle has funded the escrow, so the bridge
// call runs without the user sending anything from a wallet that would link to the exit. Every refusal is
// reported, and the user's own activate path (activateExit is permissionless) still works until the deadline.
async function activateRelayedExit(job, settleTx) {
  if (!job.exit || !CFG.activateExits) return;
  const label = `job ${job.jobId} activate`;
  const refuse = async (reason) => {
    log(`${label} not sent: ${reason}`);
    await confidentialActivateAck({ jobId: job.jobId, error: reason });
  };
  try {
    const recipe = recipeArgs(job.exit);
    const escrow = await publicClient.readContract({ address: ROUTER, abi: ROUTER_EXIT_ABI, functionName: 'escrowAddressFor', args: [recipe] });
    const check = exitCheck({ job, escrow, nowSecs: Math.floor(Date.now() / 1000), ethAssetId: CFG.ethAssetId });
    if (!check.ok) return refuse(check.reason);
    const call = { address: ROUTER, abi: ROUTER_EXIT_ABI, functionName: 'activateExit', args: [recipe] };
    // The settle receipt came from one endpoint; another may not have the funded escrow yet (EscrowEmpty).
    const estimate = async () => {
      for (let i = 0; ; i++) {
        try { return await publicClient.estimateContractGas({ ...call, account: settleWallet.account }); }
        catch (e) { if (i >= 2) throw e; await sleep(6); }
      }
    };
    const [rcpt, gasPriceWei, gasEstimate] = await Promise.all([
      publicClient.getTransactionReceipt({ hash: settleTx }),
      publicClient.getGasPrice(),
      estimate(),
    ]);
    const cover = activationCover({
      job, settleCostWei: rcpt.gasUsed * rcpt.effectiveGasPrice, gasEstimate, gasPriceWei,
      weiPerUnit: CFG.ethUnitScale, gasCap: CFG.activateGasCap, marginBps: CFG.activateMarginBps, ethAssetId: CFG.ethAssetId,
    });
    if (!cover.ok) return refuse(cover.reason);
    // Dry-run at the exact gas limit the transaction carries: an uncapped call succeeds where the capped one
    // runs out of gas inside the bridge call.
    await publicClient.simulateContract({ ...call, account: settleWallet.account, gas: cover.gas });
    const txHash = await submitCall(call, label, { gasLimit: cover.gas });
    log(`${label}: ${txHash} (fee ${cover.feeWei} wei covers ${cover.cost} wei)`);
    await confidentialActivateAck({ jobId: job.jobId, txHash });
  } catch (e) {
    await refuse(`activation failed: ${String(e.shortMessage || e.message).slice(0, 180)}`);
  }
}

// Split claimed jobs into those the fee gate admits and those it refuses. Exported so the split can be tested
// without a chain; the gate itself is injected.
export async function admitJobs(jobs, gate) {
  const admitted = [], refused = [];
  for (const job of jobs) {
    const verdict = await gate(job);
    (verdict.ok ? admitted : refused).push({ job, verdict });
  }
  return { admitted: admitted.map((a) => a.job), refused };
}

// A job whose inputs are already consumed on chain can only revert, so it is never proved. A relayed job served
// again after its settle landed (an ack lost on the way back) is reported settled with that settle, found by the
// memos this job sealed, which ride in its calldata. Anything else is failed, naming the transaction that spent
// the input: a rebuilt request seals fresh memos, so it is never mistaken for the one that landed.
// A job whose own deadline has passed, or passes before a proof and its settle could land, can only revert with the
// pool's Expired(): it waited in the queue too long (a settle wallet short of gas holds jobs back). Failed without
// proving, so no PROVE is spent on it, in words the pages show as they are. Nothing of the holder's was touched, and
// sending it again builds a fresh deadline.
const EXPIRY_MARGIN_SECS = 180;
async function skipExpired(job) {
  const exp = opExpiry(job);
  if (!exp || exp > Math.floor(Date.now() / 1000) + EXPIRY_MARGIN_SECS) return false;
  log(`job ${job.jobId} type=${job.type} not proved: its deadline ${new Date(exp * 1000).toISOString()} has passed or is too close`);
  await confidentialAck({ jobId: job.jobId, error: 'expired: it waited in the queue past its deadline, so it was not sent and nothing was spent; send it again' });
  return true;
}

async function skipConsumed(job) {
  const gone = await consumedInput(job, { client: publicClient, pool: POOL });
  if (!gone) return false;
  const fromBlock = (await publicClient.getBlockNumber()) - CONSUMED_LOOKBACK_BLOCKS;
  const find = (needles) => findCarrier({ client: publicClient, pool: POOL, needles, fromBlock }).catch(() => null);
  const memos = (Array.isArray(job.memos) ? job.memos : []).filter((m) => String(m || '').replace(/^0x/i, '').length >= 64);
  const own = (job.mode || 'settle') === 'settle' && memos.length ? await find(memos) : null;
  const by = own ? null : await find([gone.id]);
  const ack = consumedAck(gone, { own, by, type: job.type });
  log(`job ${job.jobId} type=${job.type} ${ack.txHash ? `already settled in ${ack.txHash}` : `not proved: ${gone.reason}${by ? ` in ${by}` : ''}`}`);
  await confidentialAck({ jobId: job.jobId, ...ack });
  return true;
}

// A relayed wrap whose deposit the pool has not recorded can only revert. The dapp sends the job once the deposit
// has a receipt, so a node a block behind is the usual cause: look again for a few blocks before failing it, and
// fail it without proving.
export async function skipUnlanded(job, { client = publicClient, wait = sleep, ack = confidentialAck } = {}) {
  for (let i = 0; ; i++) {
    const missing = await unlandedDeposits(job, { client, pool: POOL });
    if (!missing.length) return false;
    if (i >= 8) {
      log(`job ${job.jobId} type=${job.type} not proved: deposit ${missing[0]} is not on chain`);
      await ack({ jobId: job.jobId, error: 'the deposit for this wrap is not on chain, so nothing was taken. If the deposit transaction has confirmed, the relay has not seen it yet: try Finish again in a minute, and do not send the deposit twice' });
      return true;
    }
    await wait(8);
  }
}

// A cBTC mint the pool's lock gate would refuse, or a cUSD loan or top-up the engine would, or a bridge mint built on a burn root
// the pool has moved past, or a farm entry bonded into a farm that does not hold the pool's shares, can only revert, so it is acked failed without paying for a proof, with the reason.
const GATED = {
  cbtcmint: ['cBTC mint', cbtcMintBlocker], cdpmint: ['cUSD loan', cdpBlocker], cdptopup: ['collateral top-up', cdpBlocker],
  bridgemint: ['bridge mint', bridgeMintBlocker], bridgestealthmint: ['bridge mint', bridgeMintBlocker],
  lpbond: ['farm entry', bondBlocker],
};
async function skipBlockedMint(job) {
  // A bridge mint on a burn root the pool has moved past is made current by the API first (the holder's half is kept), so it is proved on
  // the root the pool holds; the check below then turns back only one that could not be.
  if (job.type === 'bridgemint') await renewStaleMint(job, { blocker: (j) => bridgeMintBlocker(j, { client: publicClient, pool: POOL }), refresh: confidentialRefresh, sleep, log });
  const gate = GATED[job.type];
  const why = gate && await gate[1](job, { client: publicClient, pool: POOL });
  if (!why) return false;
  log(`job ${job.jobId} type=${job.type} not proved: ${why}`);
  await confidentialAck({ jobId: job.jobId, error: `${gate[0]} not proved: ${why}` });
  return true;
}

// A swap or a liquidity add is proved on the pool's reserves as they stood when its holder built it, and the pool takes it only against those exact
// reserves. One a trade has already moved can only revert, so it is failed without a proof, with the revert's selector in the ack for the pages
// to turn into words (lib/reserves-precheck.js). It follows skipConsumed everywhere: a job that already landed has moved the pool itself.
async function skipMovedPool(job) {
  const error = await poolMovedAck(job, { client: publicClient, pool: POOL });
  if (!error) return false;
  log(`job ${job.jobId} type=${job.type} ${error}`);
  await confidentialAck({ jobId: job.jobId, error });
  return true;
}

// Prove and settle one claimed job on the ordinary single-op path, carrying it to a terminal ack either way. A job already
// claimed when proving paused (a batch member) is failed without being proved, in the words the pages read as "send it
// another way".
async function settleOne(j) {
  if (pause.paused()) {
    await confidentialAck({ jobId: j.jobId, error: 'prove failed: the relay isn’t proving right now; nothing was spent. Prove it with your own prover account, or send it again later' });
    return;
  }
  if (await skipConsumed(j) || await skipMovedPool(j)) return;   // a same-pool member of a refused batch is checked after the one before it settled
  // Beat before the proof, as the ordinary single path does: `beating` only starts beating after four minutes, so a job that
  // fails faster than that (every member of a batch the chain refuses comes through here) would pass without one.
  await beat(`proving ${j.jobId} ${j.type}`);
  try {
    const proof = await beating(`proving ${j.jobId} ${j.type}`, () => withStageReport(stageReport([j.jobId]), () => proveSettle({ type: j.type, op: j.op, memos: j.memos || [], timeoutMs: CFG.settleJobTimeoutSecs * 1000 })))
      .catch(async (e) => { await pauseOn(e); throw e; });
    const { txHash } = await submitSettle(proof, j.memos || [], `job ${j.jobId}`, { jobs: [j] });
    await confidentialAck({ jobId: j.jobId, txHash, lane: proof.lane });
    log(`settled: job=${j.jobId} tx=${txHash}`);
    await activateRelayedExit(j, txHash);
  } catch (e) {
    log(`job ${j.jobId} failed: ${e.message}`);
    // As in the batch path: a broadcast that has not landed may still land, and acking failed is terminal. Name its hashes
    // so the status points at something checkable, and keep watching them so a late landing corrects the record.
    const pending = Array.isArray(e.broadcastHashes) && e.broadcastHashes.length
      ? ` — broadcast and possibly still pending: ${e.broadcastHashes.join(', ')}`
      : '';
    // The revert's selector, in the "(0x…)" form the pages turn into words, as the other two settle paths carry it (a refusal here said only "for an unknown reason").
    const sel = e.revertSelector ? ` (${e.revertSelector})` : '';
    await confidentialAck({ jobId: j.jobId, error: `${safeErr(e, 200 - pending.length - sel.length)}${sel}${pending}`, broadcastHashes: e.broadcastHashes });
    await abandoned.remember(j, e.broadcastHashes);
  }
}

// Ops of different types share a settle when SETTLE_BATCH_MIXED=1 (lib/prover.js proveMixed). A batch the network could
// not execute means the joined input was wrong for the guest, and asking the same way again would cost a request per
// cycle, so mixed batching rests for a while after one and says so.
const MIXED_REST_MS = 30 * 60_000;
let mixedRestUntil = 0;
const mixedOn = () => CFG.settleBatchMixed && !!CFG.networkPrivateKey && Date.now() >= mixedRestUntil;

// A lone op waits a little for company when the arrival rate says company is coming (lib/batch-window.js): the ops then
// share one proof and one settle. The wait is the time until the oldest queued op has waited the expected gap, at most
// SETTLE_BATCH_WAIT_MAX_SECS; prove-only jobs are never held (they are not batched).
const batchWindow = makeBatchWindow({ maxWaitMs: CFG.settleBatchWaitMaxSecs * 1000 });
let gatherNotedAt = 0;
async function gatherWait(q) {
  if (CFG.settleBatchMax <= 1 || CFG.settleBatchWaitMaxSecs <= 0) return 0;
  if (!q) return 0;
  // Only relayed settles can join one another: a queue of prove-only jobs holds nobody, and an older API that does not say how many
  // of the pending are settles gets the old reading.
  const settles = Number.isFinite(q.pendingSettle) ? q.pendingSettle : q.pending;
  const oldest = Number.isFinite(q.oldestPendingSettleSec) ? q.oldestPendingSettleSec : q.oldestPendingSec;
  const ms = batchWindow.wait({ pending: settles, oldestPendingSec: oldest, batchMax: CFG.settleBatchMax });
  if (ms > 0 && Date.now() - gatherNotedAt > 30_000) {
    gatherNotedAt = Date.now();
    log(`holding ${settles} queued op${settles === 1 ? '' : 's'} up to ${Math.round(ms / 1000)} s for company (${batchWindow.ratePerHour().toFixed(0)} settles/h)`);
  }
  return ms;
}

async function batchCycle() {
  if (CFG.settleBatchMax <= 1) return false;
  let jobs = await confidentialBatch(CFG.settleBatchMax, { mixed: mixedOn() });
  if (!jobs.length) return false;
  for (const j of jobs) batchWindow.seen(j.jobId);

  // Gate every member exactly as the single-job path does. Refused members are acked individually — one underpaying member must not sink the others — and the rest carry on. The gate
  // holds each to its own marginal cost; a batch splits the gas, so this is conservative, never permissive.
  const [gasGwei, ethPx] = await Promise.all([liveGasGwei(), ethUsdPrice()]);
  const provePx = await provePriceUsd(ethPx);
  const { admitted, refused } = await admitJobs(jobs, (j) => feeGate(j, gasGwei, provePx, ethPx));
  for (const { job, verdict } of refused) {
    log(`job ${job.jobId} type=${job.type} rejected by feeGate (batch): ${verdict.reason}`);
    await confidentialAck({ jobId: job.jobId, error: `feeGate: ${verdict.publicReason || verdict.reason}` });
  }
  if (!admitted.length) return true; // we did work (refusing), so the loop should poll again immediately
  // The single path's checks that fail a job without a proof: a member they would fail would only fail the batch's settle.
  // (Transfers are checked for a consumed input, as before; the other types a mixed batch takes have their own.)
  jobs = [];
  for (const j of admitted) {
    if (await skipExpired(j) || await skipConsumed(j)) continue;
    if (j.type !== 'transfer' && (await skipUnlanded(j) || await skipBlockedMint(j) || await skipMovedPool(j))) continue;
    jobs.push(j);
  }
  // Two members spending the same note can never prove together (the second is a double spend); in practice it is a
  // user retrying a send that looked stuck. The first stays in the batch, and the rest settle on their own once the
  // batch is done, where they resolve against what the first one did.
  const spent = new Set(), later = [];
  jobs = jobs.filter((j) => {
    const nus = spentNullifiersOf(j.op || {}).map((n) => String(n).toLowerCase());
    if (nus.some((n) => spent.has(n))) { later.push(j); return false; }
    for (const n of nus) spent.add(n);
    return true;
  });
  // Two members pinned to the same pool's reserves can never settle together either (lib/reserves-precheck.js splitByPool): the first stays, the rest follow on their own.
  const byPool = splitByPool(jobs);
  jobs = byPool.keep;
  later.push(...byPool.later);
  try {
    if (!jobs.length) return true;
    const ids = jobs.map((j) => j.jobId);
    // These jobs are already CLAIMED, so they must be carried to a terminal state here — releasing them by
    // acking an error would fail a user's op merely for arriving alone. A lone job is proved on the ordinary
    // single-op path, which keeps the common case off the batch binary entirely.
    if (jobs.length === 1) {
      await settleOne(jobs[0]);
      return true;
    }
    // The batch is proved as `batchtransfer`, which is a TRANSFER-specific guest op — it folds transfer
    // witnesses and nothing else. `nextBatch` defaults to types:['transfer'], so today the two agree, but
    // the agreement is implicit: it lives in a default argument on one side of an HTTP boundary and a
    // hardcoded string on the other. Widening the claim types without a heterogeneous guest batch type
    // would quietly feed non-transfers into batchtransfer.
    //
    // So check it here, where the op is actually built. These jobs are already claimed, so a mismatch is
    // released back rather than failed — the ordinary single-op path settles them correctly.
    // With the mixed path on, every batch goes through it, transfers alone included: it is the path the prover board and
    // the direct network request serve, where the transfer batch binary is a public network request only.
    const wrongType = jobs.filter((j) => j.type !== 'transfer');
    if (mixedOn()) return await settleMixed(jobs);
    if (wrongType.length) {
      log(`REFUSING to batch: ${wrongType.length} non-transfer job(s) claimed (${[...new Set(wrongType.map((j) => j.type))].join(', ')}) — batchtransfer folds transfers only`);
      for (const id of ids) await confidentialAck({ jobId: id, error: 'released: non-transfer job claimed into a transfer batch' });
      return true;
    }

    log(`batching ${jobs.length} transfers into one settle: ${ids.map((i) => i.slice(0, 10)).join(' ')}`);
    const op = {
      chainBinding: jobs[0].op.chainBinding,
      spendRoot: jobs[0].op.spendRoot,
      ops: jobs.map((j) => j.op),
    };
    const memos = jobs.flatMap((j) => (Array.isArray(j.memos) ? j.memos : []));
    let proof;
    try {
      proof = await beating(`proving a batch of ${jobs.length}`, () => withStageReport(stageReport(jobs.map((x) => x.jobId)), () => proveSettle({ type: 'batchtransfer', op, memos, timeoutMs: CFG.settleJobTimeoutSecs * 1000 })));
    } catch (e) {
      // A batch proof covers every member, so one member that cannot prove fails it; settle each member alone
      // instead, so only that member fails. A batch the prover account could not pay for pauses proving, and its members
      // are then failed without being proved (settleOne).
      await pauseOn(e);
      log(`batch prove failed, settling members one by one: ${e.message}`);
      for (const j of jobs) await settleOne(j);
      return true;
    }
    try {
      const { txHash } = await submitSettle(proof, memos, `batch(${jobs.length})`, { jobs });
      for (const id of ids) await confidentialAck({ jobId: id, txHash, lane: proof.lane });
      log(`batch settled: n=${jobs.length} tx=${txHash}`);
    } catch (e) {
      log(`batch settle failed, settling members one by one: ${e.message}`);
      for (const j of jobs) await settleOne(j);
    }
    return true;
  } finally {
    for (const j of later) await settleOne(j);
  }
}

// Several claimed ops of different types in one proof and one settle. The ops go in the order whose memo list the pool pairs right with the leaves
// (lib/memo-order.js: notes only, then at most one op that makes notes and locks, then locks only); an op that cannot share the batch in that order
// settles on its own once the batch is done.
async function settleMixed(claimed) {
  const { batch, alone } = memoSafeOrder(claimed);
  if (alone.length) log(`${alone.length} op(s) that make lock leaves settle on their own: a batch takes one, and the memos of the locks come after those of every note`);
  if (batch.length === 1) await settleOne(batch[0]);
  else await settleMixedBatch(batch);
  for (const j of alone) await settleOne(j);
  return true;
}

// Their memos go with the settle in op order, as the proof commits to them. A proof that fails leaves each member to settle on its own
// (settleOne, with its own credit check: a request over several ops needs more credit on hand than one over a single op, so a batch the
// account could not cover is not a reason to pause); a settle that fails does the same.
async function settleMixedBatch(jobs) {
  const ids = jobs.map((j) => j.jobId);
  const memos = jobs.flatMap((j) => (Array.isArray(j.memos) ? j.memos : []));
  // The order is the rule's (lib/memo-order.js); this reads the memos themselves, so a batch the rule got wrong is not paid to prove.
  const misordered = memoClassOrderProblem(memos);
  if (misordered) {
    log(`NOT batching ${jobs.length} ops (${jobs.map((j) => j.type).join(', ')}): ${misordered}; settling them one by one`);
    for (const j of jobs) await settleOne(j);
    return true;
  }
  log(`batching ${jobs.length} ops (${jobs.map((j) => j.type).join(', ')}) into one settle: ${ids.map((i) => i.slice(0, 10)).join(' ')}`);
  let proof;
  try {
    proof = await beating(`proving a batch of ${jobs.length}`, () => withStageReport(stageReport(jobs.map((x) => x.jobId)), () => proveMixed({ items: jobs.map((j) => ({ type: j.type, op: j.op, memos: j.memos || [] })), timeoutMs: CFG.settleJobTimeoutSecs * 1000 })));
  } catch (e) {
    if (notExecuted(e)) {
      mixedRestUntil = Date.now() + MIXED_REST_MS;
      log(`MIXED BATCH NOT EXECUTED by the network (${e.message}); ops of different types settle on their own for the next ${MIXED_REST_MS / 60_000} minutes`);
    } else {
      log(`mixed batch prove failed, settling members one by one: ${e.message}`);
    }
    for (const j of jobs) await settleOne(j);
    return true;
  }
  try {
    const { txHash } = await submitSettle(proof, memos, `batch(${jobs.length})`, { jobs });
    for (const id of ids) await confidentialAck({ jobId: id, txHash, lane: proof.lane });
    log(`mixed batch settled: n=${jobs.length} tx=${txHash}${proof.private === false ? ' (public input)' : ''}`);
  } catch (e) {
    log(`mixed batch settle failed, settling members one by one: ${e.message}`);
    for (const j of jobs) await settleOne(j);
  }
  return true;
}

// The ops whose witness carries no relay fee by design (value-locking, on-ramps, a committed destination): the same list as
// worker/src/relay-quote.js feeLegsOf, kept equal by a test. Sealed, they are the relay's gift as in the clear, metered by the API on
// its free-settle budgets by type at submit; every other sealed op must bind a fee the proof shows.
export const SEALED_FEELESS = ['wrap', 'cbtcmint', 'farmbond', 'adaptorlock', 'adaptorclaim', 'cdptopup', 'stealthlock', 'bridgestealthmint'];
// What a sealed proof pays the relay, read from its public values: each fee leg against the API's published floor for its asset
// (worker-client.js quoteAsset; the same floor the pages quote). → { ok, feeUsd, feeToken, legs, reason }.
export async function sealedFee(publicValues, ethPx, quote = quoteAsset) {
  let legs;
  try { legs = pvFees(publicValues); } catch (e) { return { ok: false, feeUsd: null, feeToken: null, legs: [], reason: `fee legs unreadable: ${e.message}` }; }
  if (!legs.length) return { ok: false, feeUsd: null, feeToken: null, legs, reason: 'no fee leg' };
  let ok = false, ethWei = 0n;
  const ethId = CFG.ethAssetId.toLowerCase();
  const said = [];
  for (const leg of legs) {
    const q = await quote(leg.assetId);
    if (!q) { said.push(`${leg.assetId.slice(0, 10)}…: not priced`); continue; }
    said.push(`${leg.value} ${q.ticker} (floor ${q.floorUnits})`);
    if (leg.value >= q.floorUnits) ok = true;
    if (leg.assetId === ethId) ethWei += leg.value * CFG.ethUnitScale;
  }
  // Any quoted leg can meet the floor. The books price only native ETH, even when another asset met it first.
  const feeUsd = ethWei > 0n && Number.isFinite(ethPx) && ethPx > 0 ? (Number(ethWei) / 1e18) * ethPx : null;
  return { ok, feeUsd, feeToken: ethWei > 0n ? ETH : null, legs, reason: said.join(', ') };
}
// A job sealed to one board worker (its witness never readable here): proved there or failed with the reason; the fee it
// binds is read from the proof's own legs and held to the API's floor for each asset; then sent as any settle.
async function settleSealed(job, memos) {
  const { jobId, type } = job;
  log(`job ${jobId} type=${type} sealed to ${job.sealed.worker} — proving on the board`);
  await beat(`proving ${jobId} ${type} (sealed)`);
  let proof;
  try {
    proof = await beating(`proving ${jobId} ${type} (sealed)`, () => withStageReport(stageReport([jobId]), () => proveSealed({ type, sealed: job.sealed, memos, timeoutMs: CFG.settleJobTimeoutSecs * 1000 })));
  } catch (e) {
    log(`job ${jobId} sealed prove failed: ${e.message}`);
    noteProveFailure();
    await confidentialAck({ jobId, error: e.code === 'sealed_unavailable' || e.code === 'sealed_unsupported' ? e.message : `prove failed: ${safeErr(e)}` });
    return true;
  }
  const ethPx = await ethUsdPrice().catch(() => null);
  // A sealed op's fee can only be read from its proof: each leg is held to the API's floor for its asset (gas-aware where the asset
  // is priced, static for cTAC), the same floor the page quoted it. An op with no fee by design is the relay's gift, as in the clear,
  // metered by the API at submit; any other sealed op without a leg at the floor is refused rather than subsidised blind.
  const fee = await sealedFee(proof.publicValues, ethPx);
  if (!fee.ok && !SEALED_FEELESS.includes(type)) {
    log(`job ${jobId} type=${type} (sealed) carries no relay fee at the floor: ${fee.reason}`);
    await confidentialAck({ jobId, error: `a sealed action must bind a relay fee at the floor in an asset the relay prices (${fee.reason}); nothing was sent — send it with such a fee, or unsealed` });
    return true;
  }
  if (!fee.ok) log(`UNPAID: job type=${type} (sealed) carries no fee leg — relaying at our own expense`);
  else log(`job ${jobId} type=${type} (sealed) fee ${fee.reason}`);
  job = { ...job, feeUsd: fee.feeUsd, feeToken: fee.feeToken };
  let txHash, receipt;
  try {
    ({ txHash, receipt } = await submitSettle(proof, memos, `job ${jobId}`));
  } catch (e) {
    log(`job ${jobId} (sealed) settle failed: ${e.message}`);
    const tries = transientHold(jobId, e);
    if (tries) {
      // not acked: the API still holds the job as being settled and serves it again when its claim lapses (try ${tries} of ${TRANSIENT_MAX})
      log(`job ${jobId} not failed: no node answered, nothing was sent; it is served again when its claim lapses (try ${tries} of ${TRANSIENT_MAX})`);
      return true;
    }
    const pending = Array.isArray(e.broadcastHashes) && e.broadcastHashes.length ? ` — broadcast and possibly still pending: ${e.broadcastHashes.join(', ')}` : '';
    const sel = e.revertSelector ? ` (${e.revertSelector})` : '';
    await confidentialAck({ jobId, error: `settle reverted: ${safeErr(e, 200 - pending.length - sel.length)}${sel}${pending}`, broadcastHashes: e.broadcastHashes });
    await abandoned.remember(job, e.broadcastHashes);
    return true;
  }
  log(`settled: job=${jobId} tx=${txHash} (board, sealed)`);
  transientDone(jobId);
  bookSettled([job], txHash, { receipt });
  await confidentialAck({ jobId, txHash, lane: 'board' });
  await beat(`settled ${jobId}`);
  return true;
}

// A settle is paid from the settle wallet after its proof is bought, and a node refuses a send whose worst-case fee
// the wallet cannot cover, so while the wallet is short every job it settles would be proved and then failed. Those
// jobs wait as queued until it is funded again, and nothing is spent on a proof that cannot land. A job that asks
// only for its proof (the page sends the settle from its own account) needs nothing from the wallet, so those are
// still proved. The budget is an ordinary op's padded gas at the fee cap submitCall uses. An unreadable chain is not
// a reason to stop.
const SETTLE_FUNDS_GAS = CFG.settleFundsGas;
let shortSince = 0, shortNotedAt = 0;
async function fundsShort() {
  let have, need;
  try {
    const [bal, blk] = await Promise.all([
      publicClient.getBalance({ address: settleWallet.account.address }),
      publicClient.getBlock({ blockTag: 'latest' }),
    ]);
    have = bal; ({ need } = await settleFundsNeed(publicClient, { block: blk }));
  } catch { return false; }
  const eth = (wei) => (Number(wei) / 1e18).toFixed(4);
  if (have >= need) {
    if (shortSince) log(`settle wallet holds ${eth(have)} ETH again — taking jobs`);
    shortSince = 0;
    return false;
  }
  if (!shortSince) shortSince = Date.now();
  if (Date.now() - shortNotedAt >= 60_000) {
    shortNotedAt = Date.now();
    log(`settle wallet holds ${eth(have)} ETH, under the ${eth(need)} ETH a settle can cost at today's gas — proving only jobs a page settles itself${boardOn() ? ', and relayed jobs any sender can take from the open board' : '; the rest wait'}`);
  }
  return true;
}

// While the wallet is short, relayed jobs any account could send are proved for the open board with the board on and either the
// prover board making them or the last credit reading at or over its floor (lib/prove-pause.js boardProving), and the heartbeat
// says so only then.
const boardOn = () => boardProving({ enabled: CFG.proveWhileShort, credit: lastProverCredit(), minWei: CFG.proveWhileShortMinCreditWei, ownProver: CFG.proverBoard });

// Proving pauses when a proof request is refused for want of credit (lib/prove-pause.js): no job is claimed, so each keeps
// its place, and the credit is read again at most every SETTLE_PROVE_PAUSE_RECHECK_SECS until it covers a request. Sending
// proofs from the open board costs gas, not PROVE, and carries on.
const pause = makeProvePause({
  readCredit: readProverCredit, minWei: CFG.settleProveMinCreditWei, everyMs: CFG.settleProvePauseRecheckSecs * 1000, log,
});
// A proof request the prover account could not pay for starts the pause, and the paused note goes out at once, before the
// job's failure is acked, so a page that reads the failure finds the relay paused.
async function pauseOn(e) {
  if (!creditShort(e) || !pause.enter(String(e && e.message || e).split('\n')[0].slice(0, 160))) return;
  await standWith(standingNote({ paused: true }));
}

// What the heartbeat says. While the relay is short or paused it beats that standing note (lib/prove-pause.js), public and
// without balances: when it changes, and every minute while it holds. A job's own beat carries it too, so a job proved or
// sent meanwhile never makes the relay look as if it were taking everything. The API reads the notes (relayState).
let standing = null, standingAt = 0;
async function standWith(note) {
  const was = standing;
  standing = note;
  if (!note) { if (was) await sendBeat('taking jobs again'); return; }
  if (note === was && Date.now() - standingAt < 60_000) return;
  standingAt = Date.now();
  await sendBeat(note);
}
// Proofs that failed in the last hour (the board and the network both refusing, say) ride on every heartbeat note, so the monitor
// (balance-monitor.js checkProverKinds) can say so: a relay that is up and failing every job otherwise reads as healthy.
const proveFailAt = [];
function noteProveFailure() { proveFailAt.push(Date.now()); }
function recentProveFailures(now = Date.now()) { while (proveFailAt.length && now - proveFailAt[0] > 3_600_000) proveFailAt.shift(); return proveFailAt.length; }
const withFailures = (detail) => { const n = recentProveFailures(); return n ? `${detail || ''} · ${n} prove failure${n === 1 ? '' : 's'} in the last hour` : detail; };
// Every beat of this loop's goes through here, so the loop below can tell a cycle that beat from one that has gone quiet
// while still working (see the floor there).
let lastBeatAt = 0;
// Well inside the ten quiet minutes after which /prover-health calls a kind down, so a working loop is never read as a dead one.
const BEAT_FLOOR_MS = 3 * 60_000;
// Every heartbeat this file sends goes through sendBeat, so `lastBeatAt` means what it says whichever path sent it.
const sendBeat = (detail) => { lastBeatAt = Date.now(); return heartbeat('settle', detail); };
const sendBeatIdle = (detail) => { lastBeatAt = Date.now(); return heartbeatIdle('settle', detail); };
const beat = (detail) => sendBeat(withFailures(standing || detail));
// What a failed proof tells the job (and so the holder's page): a reason in the op is kept in the relay's words (it is theirs to act
// on); a reason on the relay's side (its prover did not run, the board was away, a timeout) is said plainly, with nothing of the
// relay's insides in it. The full error is in the log either way.
function proveFailureForJob(e) {
  const m = String(e && e.message || e);
  if (/unexecutable|execution failed|failed to execute|exceeded cycle limit|VKEY|stale|refused|did not pass|not an op the prover can read/i.test(m)) return e;
  const out = new Error('the relay’s prover could not make this proof just now; nothing was spent — try again in a few minutes, or prove it yourself');
  out.creditShort = e && e.creditShort === true;
  return out;
}
// A prove can run past the API's ten quiet minutes (a private request waits up to six before its public retry), and a relay
// that has gone quiet reads as down to the pages, so the beat goes out again every few minutes until the proof is back.
async function beating(detail, fn) {
  const t = setInterval(() => { beat(detail); }, 4 * 60_000);
  try { return await fn(); } finally { clearInterval(t); }
}

// The open board (lib/open-board.js), from the sending side. Once the settle wallet can pay, the jobs it proved while it
// could not are sent before new work is proved, then any posted proof whose tETH fee covers its settle. The public board
// is read at most every OPEN_BOARD_POLL_SECS (straight away again after a send, there may be more), and the claim makes
// sure two relays never send the same job.
let openReadAt = 0;
// posted jobs whose fee did not cover their estimated settle: jobId -> until when they are not taken again here
const openSkipped = new Map();
const OPEN_SKIP_MS = 10 * 60_000;
// TacitGasRelay (lib/gas-solver.js): an order is simulated, and sent only when its fee (TAC or the token spent, valued by a KyberSwap quote into
// ETH) covers the gas with the margin; the contract pays the fee only if the whole swap lands. Only fees in CFG.gasRelayFeeTokens are valued,
// and the gas sent in a UTC day stops at CFG.gasRelayDailyWei.
let gasReadAt = 0;
const ETH_KYBER = '0xEeeeeEeeeEeEeeEeEeeEeEEEeeeeEeeeeeeeEEeE';
async function gasFeeWei(x) {
  const o = x.order;
  if (!CFG.gasRelayFeeTokens.includes(String(o.feeToken).toLowerCase())) return null;
  if (BigInt(o.fee) === 0n) return 0n;
  const r = await fetch(`https://aggregator-api.kyberswap.com/ethereum/api/v1/routes?${new URLSearchParams({ tokenIn: o.feeToken, tokenOut: ETH_KYBER, amountIn: String(o.fee) })}`, { signal: AbortSignal.timeout(8000) }).then((q) => (q.ok ? q.json() : null)).catch(() => null);
  const out = r?.data?.routeSummary?.amountOut;
  return /^\d+$/.test(String(out ?? '')) ? BigInt(out) : null;
}
const gasSolver = makeGasSolver({
  marginBps: CFG.gasRelayMarginBps,
  feeTokens: CFG.gasRelayFeeTokens,
  dailyWei: CFG.gasRelayDailyWei,
  listOrders: () => gasOrders(),
  used: (payer, nonce) => publicClient.readContract({ address: CFG.gasRelayAddr, abi: GAS_ABI, functionName: 'used', args: [payer, BigInt(nonce)] }),
  simulate: async (x) => {
    const base = { address: CFG.gasRelayAddr, abi: GAS_ABI, ...executeCall(x), account: settleWallet.account };
    await publicClient.simulateContract(base);                                  // throws when the contract would refuse it
    return (await publicClient.estimateContractGas(base)) * 12n / 10n;
  },
  feeWei: gasFeeWei,
  gasPrice: () => publicClient.getGasPrice(),
  send: (x, gas) => submitCall({ address: CFG.gasRelayAddr, abi: GAS_ABI, ...executeCall(x) }, `gas relay ${x.id.slice(0, 10)}`, { gasLimit: gas }),
  clear: (x) => gasClear(x),
  log,
});
async function gasCycle() {
  if (!CFG.gasRelaySolve || Date.now() - gasReadAt < CFG.gasRelayPollSecs * 1000) return false;
  gasReadAt = Date.now();
  const worked = await gasSolver.pass();
  if (worked) gasReadAt = 0;
  return worked;
}

// TacitShop (lib/shop-solver.js): a private buyer's paid order is filled, a dead one refunded, both simulated first; the relay pays the gas as the
// shop's service to its buyers. Off until SHOP_ADDR is set.
let shopReadAt = 0;
// The shop an order is for: the royalty shop for a listing that says a royalty share, else the first.
const shopOf = (x) => { const a = isRoyaltyShop(x) ? CFG.shopAddrV2 : CFG.shopAddr; if (!a) throw new Error('that shop is not served here'); return a; };
const shopCallOf = (x, call) => ({ address: shopOf(x), abi: shopAbi(x), ...call(x) });
// Each shop's TAC and chain addresses, read once (both immutable there).
const shopTokens = new Map();
const shopTokensOf = async (address) => { if (!shopTokens.has(address)) shopTokens.set(address, await Promise.all(['TAC', 'CHAIN'].map((functionName) => publicClient.readContract({ address, abi: SHOP_READ_ABI, functionName })))); return shopTokens.get(address); };
const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const shopSolver = CFG.shopAddr ? makeShopSolver({
  listOrders: () => shopOrders(),
  simulateFill: async (x) => {
    const base = { ...shopCallOf(x, fillCall), account: settleWallet.account };
    await publicClient.simulateContract(base);
    return (await publicClient.estimateContractGas(base)) * 12n / 10n;
  },
  simulateRefund: async (x) => {
    const base = { ...shopCallOf(x, refundCall), account: settleWallet.account };
    await publicClient.simulateContract(base);
    return (await publicClient.estimateContractGas(base)) * 12n / 10n;
  },
  gasPrice: () => publicClient.getGasPrice(),
  send: (x, kind, gas) => submitCall(shopCallOf(x, kind === 'fill' ? fillCall : refundCall), `shop ${kind} ${x.id.slice(0, 10)}`, { gasLimit: gas }),
  clear: (x) => shopClear(x),
  // what the order's box holds of the order's own asset: ETH, or TAC with what the chain owes the box (a refund takes that in first)
  boxHolds: async (x) => {
    const shop = shopOf(x), box = await publicClient.readContract({ address: shop, abi: SHOP_READ_ABI, functionName: 'boxOf', args: [orderArg(x.order)] });
    if (x.order.eth) return publicClient.getBalance({ address: box });
    const [tac, chain] = await shopTokensOf(shop);
    const held = await publicClient.readContract({ address: tac, abi: SHOP_TOKEN_ABI, functionName: 'balanceOf', args: [box] });
    const owed = chain && chain.toLowerCase() !== ZERO_ADDR ? await publicClient.readContract({ address: chain, abi: SHOP_TOKEN_ABI, functionName: 'owed', args: [box] }).catch(() => 0n) : 0n;
    return held + owed;
  },
  maxGasWei: CFG.shopMaxGasWei,
  dailyWei: CFG.shopDailyWei,
  log,
}) : null;
async function shopCycle() {
  if (!shopSolver || Date.now() - shopReadAt < CFG.shopPollSecs * 1000) return false;
  shopReadAt = Date.now();
  const worked = await shopSolver.pass();
  if (worked) shopReadAt = 0;
  return worked;
}

async function openCycle() {
  if (!CFG.openBoard || Date.now() - openReadAt < CFG.openBoardPollSecs * 1000) return false;
  openReadAt = Date.now();
  for (const [id, until] of openSkipped) if (until <= Date.now()) openSkipped.delete(id);
  const jobs = (await confidentialOpenList().catch(() => [])).filter((j) => !openSkipped.has(j?.jobId));
  if (!jobs.length) return false;
  const gasPrice = await publicClient.getGasPrice().catch(() => null);
  const pick = pickOpen(jobs, {
    settleCostWei: gasPrice == null ? null : DEFAULT_OP_GAS * gasPrice, ethAssetId: CFG.ethAssetId, ethUnitScale: CFG.ethUnitScale,
  });
  if (!pick) return false;
  const job = await confidentialOpenJob(pick.jobId);
  if (!job?.jobId) return false;
  openReadAt = 0;
  const { jobId, type } = job;
  // A posted proof that is not one of the day's free settles is sent only when its fee covers the gas it is estimated to take, not just an ordinary
  // settle's: one that falls short goes back on the board for another sender and is not taken here again for a while. A call the node cannot estimate
  // goes on to the send below, which refuses one that would revert.
  if (job.posted && !job.free && !pick.free && gasPrice != null) {
    const est = await publicClient.estimateContractGas({ address: POOL, abi: POOL_ABI, functionName: 'settle', args: [job.publicValues, job.proof, job.memos || []], account: settleWallet.account }).catch(() => null);
    const feeWei = ethFeeWei(job.publicValues, { ethAssetId: CFG.ethAssetId, ethUnitScale: CFG.ethUnitScale });
    if (est != null && !feeCoversSettle({ feeWei, gas: est, gasPrice })) {
      log(`job ${jobId} type=${type} left on the open board: its fee (${feeWei} wei) does not cover the ${est} gas it would take at ${gasPrice} wei a gas`);
      openSkipped.set(jobId, Date.now() + OPEN_SKIP_MS);
      await confidentialAck({ jobId, release: true });
      return true;
    }
  }
  // how long it sat on the board before this loop took it (what a send waits on: the loop's board poll and whatever else it was doing), so a slow pickup shows in the log
  const onBoard = pick.openSince ? Math.max(0, Math.round((Date.now() - Number(pick.openSince)) / 1000)) : null;
  log(`job ${jobId} type=${type} — sending its proof from the open board${job.posted ? ' (posted by its holder)' : ''}${onBoard != null ? `, ${onBoard} s on the board` : ''}`);
  await beat(`sending ${jobId} ${type}`);
  let txHash, receipt;
  try {
    ({ txHash, receipt } = await submitSettle({ publicValues: job.publicValues, proof: job.proof }, job.memos || [], `job ${jobId}`, { competitive: true }));   // on the open board: another sender may land it first
  } catch (e) {
    log(`job ${jobId} open settle failed: ${e.message}`);
    const tries = transientHold(jobId, e);
    if (tries) {
      // the node could not be reached and nothing was sent: the job goes back on the board for the next look (the API keeps it open), not to failed
      log(`job ${jobId} put back on the open board: no node answered, nothing was sent (try ${tries} of ${TRANSIENT_MAX})`);
      await confidentialAck({ jobId, release: true });
      return true;
    }
    // A proof pinned to a root that moved is proved again from the witness the API holds; one that cannot be sent at all
    // fails. Nothing that was broadcast and might still land is dropped: its hashes stay on the record.
    const requeue = !job.posted && !!job.op && STALE_PROOF_SELECTORS.includes(e.revertSelector || '');
    const sel = e.revertSelector ? ` (${e.revertSelector})` : '';
    await confidentialAck({ jobId, error: `settle reverted: ${safeErr(e, 180 - sel.length)}${sel}`, broadcastHashes: e.broadcastHashes, requeue });
    await abandoned.remember(job, e.broadcastHashes, postedFeeWei(job));
    return true;
  }
  log(`settled from the open board: job=${jobId} tx=${txHash}`);
  transientDone(jobId);
  const booking = bookLanded({ ...job, postedWei: postedFeeWei(job) }, txHash, receipt);
  await confidentialAck({ jobId, txHash });
  // an exit proved on its holder's machine and posted with its recipe: run the recipe as a relayed exit's is
  if (job.exit) await activateRelayedExit(job, txHash);
  await booking;
  await beat(`settled ${jobId}`);
  return true;
}

// Posted proofs carry no API valuation. The same pricing applies when one lands late.
const postedFeeWei = (job) => job.posted && job.feeUsd == null
  ? ethFeeWei(job.publicValues, { ethAssetId: CFG.ethAssetId, ethUnitScale: CFG.ethUnitScale }) : 0n;
async function bookLanded(fee, hash, receipt) {
  if (fee.postedWei > 0n) {
    const px = await ethUsdPrice().catch(() => null);
    if (px) fee = { feeUsd: (Number(fee.postedWei) / 1e18) * px, feeToken: ETH };
  }
  return bookSettled([fee], hash, { receipt });
}

// What a free prove-only job is told when the credit is kept back. Public (the job's status carries it), so it says what to do and
// nothing about balances.
export const FREE_PROVE_HELD = 'the relay is keeping its proving credit for the bridge right now: send it through the relay instead (it carries a fee), or try again later';
// The last credit reading if it is recent, else a fresh one, at most every two minutes; an unreadable credit holds nothing back.
let freeProveReadAt = 0;
async function freeProveAllowed(type) {
  // Offered to a prover-board worker that is proving now, the job costs no credit, so the reserve has nothing to keep (the API lets
  // such a job through on the same reading; a board that misses sends it to the network, one proof past the floor at worst).
  if (await boardAlive().catch(() => false)) return true;
  let c = lastProverCredit();
  if (!c || Date.now() - c.at > 10 * 60_000) {
    if (Date.now() - freeProveReadAt >= 120_000) {
      freeProveReadAt = Date.now();
      try { await readProverCredit(); } catch {}
      c = lastProverCredit();
    }
  }
  return !c || c.wei == null || BigInt(c.wei) >= proveFloorWei(type, { reserveWei: CFG.freeProveMinCreditWei, exitWei: CFG.freeProveExitMinCreditWei });
}

// Relayed settles are claimed before prove-only jobs (which can cost minutes of this one loop before they fail), and a prove-only job still has its turn
// after every PROVE_TURN_EVERY settles or batches, and once PROVE_TURN_SECS have passed since the last one had it (lib/job-picker.js).
const pickJob = makeJobPicker({ confidentialJob, proveTurnEvery: CFG.proveTurnEvery, proveTurnSecs: CFG.proveTurnSecs, proveHoldSecs: CFG.proveHoldSecs });
let pinnedNotedAt = 0;

// The open-board sender loop's pass: the board is read at its poll, a job found is sent (openCycle takes the wallet's turn for the send), and an empty look waits out the poll.
async function openSenderStep() {
  try {
    if (!(await fundsShort()) && await openCycle()) return;
  } catch (e) {
    log('open-board sender error (continuing):', e.message);
  }
  await sleep(Math.max(1, CFG.openBoardPollSecs));
}
async function cycle() {
  const short = await fundsShort();
  const paused = await pause.check();
  const board = short && boardOn();
  await standWith(standingNote({ paused, short, board }));
  // Sending a proof from the open board costs gas, not PROVE, so it carries on while proving is paused.
  if (!short && await openCycle()) return true;
  // Paused: nothing is claimed, so every job keeps its place in the queue until the credit covers a request.
  if (paused) return false;
  // Gathering: the queued settle jobs are left a moment for company; only prove-only jobs are taken meanwhile.
  // A swap or liquidity add that waits is not held for company, and no prove-only job goes before it for a while: its reserves are outdated by the next settle on its pool,
  // so every minute it waits is a refusal and a build again (the queue says how many wait: worker/src/confidential-settle.js queueStats).
  const q = short ? null : await confidentialQueue().catch(() => null);
  const pinned = Number(q?.pendingPinned) > 0;
  const gather = short || pinned ? 0 : await gatherWait(q);
  if (pinned && pickJob.proveDue() && !pickJob.proveDue({ pinned }) && Date.now() - pinnedNotedAt > 60_000) {
    pinnedNotedAt = Date.now();
    log(`${q.pendingPinned} swap${q.pendingPinned === 1 ? '' : 's'} waiting: a prove-only job's turn is held back for them (up to ${CFG.proveHoldSecs} s since the last)`);
  }
  // A prove-only job whose turn has come goes before a batch too: batches alone would hold it for as long as settles keep arriving.
  let job = !short && !gather && pickJob.proveDue({ pinned }) ? await pickJob.proveTurn() : null;
  if (!job?.jobId) {
    if (!short && !gather && await batchCycle()) { pickJob.settled(); return true; }
    job = await pickJob({ short, gather, pinned });
  }
  if (gather && !job?.jobId) { await sleep(Math.min(gather / 1000, CFG.settlePollSecs)); return true; }
  // While the wallet cannot pay for a settle, a relayed job any account could send is still proved and put on the open
  // board: its holder's page offers to send it at once, any relayer may send it for its fee, and this relay sends it
  // itself once it can pay. A job only this relay could finish (an exit to activate, a router-embedded proof) waits, and so
  // does everything while the credit has nothing to spare: a board proof is bought before anyone sends it.
  const holding = short && !job?.jobId && board;
  if (holding) job = await confidentialJob({ mode: 'settle', openable: true });
  const jobId = job?.jobId;
  if (!jobId) return false; // empty queue

  const type = job.type;
  const mode = job.mode || 'settle';
  // An arrival that could have shared a settle: the rate that decides whether a lone op waits for company counts these only (prove-only
  // jobs were 90% of the count, so the relay expected company that never came and held settles a minute for it).
  if (mode === 'settle' && !job.exit) batchWindow.seen(jobId);
  // A worker that predates the mode filter can hand a settle job over while the wallet is short: it is left
  // claimed and unacked, so it comes back to the queue when the claim lapses, and nothing is spent on it now.
  if (short && mode !== 'prove' && !(holding && openable(job))) return false;
  const memos = Array.isArray(job.memos) ? job.memos : [];
  // A sealed job carries no op the checks below could read: it is proved on the board (or not at all), then checked and priced
  // from the proof itself.
  if (job.sealed && mode === 'settle') return settleSealed(job, memos);
  if (!OP_GAS[type] && type !== 'transfer') {
    // unknown-but-provable ops still allowed; gas defaults. Only truly-unknown type fails at prove.
  }

  // A free prove-only job (the holder sends the settle, the relay pays only the proof) is proved only while the credit holds what the
  // bridge's attests and paid work need (FREE_PROVE_MIN_CREDIT_WEI). The API turns such jobs away at submit on the same figure; this is
  // the backstop for one already queued. A wrap whose deposit tipped the relay is paid work and is proved whatever the credit.
  if (mode === 'prove' && !job.paid && !(await freeProveAllowed(type))) {
    log(`job ${jobId} type=${type} prove-only held: the credit is under ${(Number(proveFloorWei(type, { reserveWei: CFG.freeProveMinCreditWei, exitWei: CFG.freeProveExitMinCreditWei })) / 1e18).toFixed(0)} PROVE, kept for the bridge and paid work`);
    await confidentialAck({ jobId, error: FREE_PROVE_HELD });
    return true;
  }

  const [gasGwei, ethPx] = await Promise.all([liveGasGwei(), ethUsdPrice()]);
  const provePx = await provePriceUsd(ethPx);
  const gate = await feeGate(job, gasGwei, provePx, ethPx);
  if (!gate.ok) {
    log(`job ${jobId} type=${type} rejected by feeGate: ${gate.reason}`);
    await confidentialAck({ jobId, error: `feeGate: ${gate.publicReason || gate.reason}` });
    return true;
  }

  if (await skipExpired(job)) return true;
  if (mode !== 'preproven' && (await skipConsumed(job) || (mode === 'settle' && await skipUnlanded(job)) || await skipBlockedMint(job) || await skipMovedPool(job))) return true;

  log(`job ${jobId} type=${type} mode=${mode} — proving (network groth16). ${gate.reason} [gas ${gasGwei.toFixed(4)} gwei, ETH $${Number(ethPx).toFixed(2)}, PROVE $${Number(provePx).toFixed(4)}]`);
  await beat(`proving ${jobId} ${type}`);

  let proof;
  if (mode === 'preproven' && job.publicValues && job.proof) {
    // The proof was produced elsewhere (a standby prover, or the user's own local prover — the private,
    // fee-free path where the witness never reached the relay). Skip proving; just settle the supplied proof.
    proof = { publicValues: job.publicValues, proof: job.proof };
    log(`job ${jobId} type=${type} preproven — settling supplied proof (no relay prove)`);
  } else {
    try {
      proof = await beating(`proving ${jobId} ${type}`, () => withStageReport(stageReport([jobId]), () => proveSettle({ type, op: job.op, memos, timeoutMs: CFG.settleJobTimeoutSecs * 1000 })));
    } catch (e) {
      log(`job ${jobId} prove failed/timeout: ${e.message}`);
      // A pool that refuses the op as it stands says nothing of the prover (the proof was made and is fine): it is not one of the failures the monitor reads.
      if (e.code !== 'op_refused') noteProveFailure();
      e = proveFailureForJob(e);
      // A request the prover account could not pay for pauses proving first; the job is failed as any other, so the page
      // waiting on it offers to prove it another way.
      await pauseOn(e);
      await confidentialAck({ jobId, error: `prove failed: ${safeErr(e)}` });
      return true; // acked failed → FIFO advances, no wedge
    }
  }

  if (mode === 'prove' || holding) {
    // Prove-only: hand the proof back for a user-sent tx (no on-chain submit here). A relayed job proved while the wallet
    // is short goes back with `open`, onto the board.
    const r = await confidentialAck({ jobId, publicValues: proof.publicValues, proof: proof.proof, open: holding });
    if (holding) log(`proved and put on the open board: job=${jobId}${r.ok ? '' : ' (the API did not take it; it is proved again when its claim lapses)'}`);
    else log(`proved-only: job=${jobId}`);
    ledger.provedOnly();                                              // a proof paid for with no settle of the relay's own (yet)
    return true;
  }

  let txHash, receipt;
  try {
    ({ txHash, receipt } = await submitSettle(proof, memos, `job ${jobId}`));
  } catch (e) {
    // A revert is typically a lost-ack re-serve of an already-applied op (nullifier spent).
    log(`job ${jobId} settle failed: ${e.message}`);
    {
      const tries = transientHold(jobId, e);
      if (tries) {
        log(`job ${jobId} not failed: no node answered, nothing was sent; it is served again when its claim lapses (try ${tries} of ${TRANSIENT_MAX})`);
        return true;
      }
    }
    // Acking an error is TERMINAL for the job — the worker marks it failed and drops it from the queue, and
    // nothing retries. So distinguish "the chain rejected this" from "we stopped waiting": a private
    // endpoint keeps re-submitting an accepted bundle well past our inclusion window, so a broadcast that
    // has not landed yet may still land. Name those hashes in the error the user is shown, so `failed` on
    // /confidential/status at least points at something checkable instead of dead-ending.
    const pending = Array.isArray(e.broadcastHashes) && e.broadcastHashes.length
      ? ` — broadcast and possibly still pending: ${e.broadcastHashes.join(', ')}`
      : '';
    // The revert's selector, in the "(0x…)" form the pages turn into words (see lib/revert-data.js).
    const sel = e.revertSelector ? ` (${e.revertSelector})` : '';
    await confidentialAck({ jobId, error: `settle reverted: ${safeErr(e, 200 - pending.length - sel.length)}${sel}${pending}`, broadcastHashes: e.broadcastHashes });
    await abandoned.remember(job, e.broadcastHashes);
    return true;
  }

  log(`settled: job=${jobId} tx=${txHash}${proof.lane ? ` (${proof.lane})` : ''}`);
  transientDone(jobId);
  bookSettled([job], txHash, { receipt });
  await confidentialAck({ jobId, txHash, lane: proof.lane });
  await activateRelayedExit(job, txHash);
  await beat(`settled ${jobId}`);
  return true;
}

// A settle that failed on the way to a node (lib/landed-elsewhere.js isTransportFailure) is not a verdict on the op, so the job is not failed for it. How many times a
// job may meet one is bounded here, so an op that can never be sent still ends as failed once the tries are used.
const TRANSIENT_MAX = 5;
const transientTries = new Map();
function transientHold(jobId, e) {
  if (!isTransportFailure(e)) return 0;
  const n = (transientTries.get(jobId) || 0) + 1;
  transientTries.set(jobId, n);
  if (transientTries.size > 500) transientTries.delete(transientTries.keys().next().value);
  return n <= TRANSIENT_MAX ? n : 0;
}
// A job that settled or ended leaves no count behind.
const transientDone = (jobId) => { transientTries.delete(jobId); };

// Settles acked failed whose broadcast may still land (lib/abandoned-settles.js): checked from the loop's idle time, and a
// relayed exit that lands late is activated as one that settled in time.
const abandoned = makeAbandonedSettles({
  getReceipt: (hash) => publicClient.getTransactionReceipt({ hash }),
  onPending: async (fee, hashes) => {
    await bookSettled([fee], hashes);
    await beat('checking a late confirmation');
  },
  onLanded: bookLanded,
  ack: confidentialAck,
  activate: activateRelayedExit,
  log,
});

// Fee income -> gas, run from the settle loop's idle time. Serialised with settles (same wallet, same
// nonce) by construction: it is only ever awaited where the loop would otherwise sleep. Off unless
// REPLENISH_IN_SETTLE=1, and it can never take the loop down — a failure is logged and retried next interval.
let lastReplenishAt = 0;
let drained = false;
// The highest nonce this process has put on the wire. A settle sent to a private endpoint is invisible to
// the public node, so "idle" does not mean "nothing of ours is pending".
let lastBroadcastNonce = -1;
// The credit as last read for the urgent check (the network's plus PROVE waiting in the sink), read every PROVE_EAGER_PROBE_SECS: one small
// helper process a few times an hour, so that a credit that falls under its line brings the next pass forward instead of waiting out the
// interval (lib/replenish-schedule.js). null = not read.
let eagerCredit = null, lastProbeAt = 0;
async function probeCredit() {
  if (!CFG.replenishInSettle || !CFG.replenishDepositProve || !(CFG.proveEagerProbeSecs > 0)) { eagerCredit = null; return; }
  if (Date.now() - lastProbeAt < CFG.proveEagerProbeSecs * 1000) return;
  lastProbeAt = Date.now();
  try { eagerCredit = await creditForEager(); } catch { eagerCredit = null; }
}
async function maybeReplenish() {
  // Cheap to call every cycle: nothing below (the nonce check included) runs unless the top-up, or the one-off key
  // consolidation, is actually due.
  await probeCredit();
  if (!replenishDue({ enabled: CFG.replenishInSettle, now: Date.now(), lastAt: lastReplenishAt, intervalMin: CFG.replenishIntervalMin, pendingDrain: !!CFG.replenishDrainToSink && !drained,
    credit: eagerCredit, urgentBelow: CFG.proveUrgentBelowWei, urgentEveryMin: CFG.proveEagerEveryMin })) return;
  // Due: take the wallet's turn (another loop may be settling), then re-check inside it, since the wait can be long.
  await walletTurn.run(replenishNow);
}
async function replenishNow() {
  // Serialisation with settles holds only while a settle is being awaited. Once its rounds are exhausted the
  // job is acked failed and the loop goes idle — but the transaction is still live at the private endpoint
  // and can still be included. A swap signed here would reuse that nonce, get mined first because it is
  // public, and kill a user's settle that was about to land. So idle work waits for the chain to move past
  // anything this process broadcast.
  if (lastBroadcastNonce >= 0) {
    const confirmed = await publicClient
      .getTransactionCount({ address: settleWallet.account.address, blockTag: 'latest' })
      .catch(() => null);
    if (confirmed == null) return;                       // cannot tell: assume something is pending
    if (confirmed <= lastBroadcastNonce) {
      log(`replenish held: nonce ${lastBroadcastNonce} may still be in flight (confirmed ${confirmed})`);
      return;
    }
    lastBroadcastNonce = -1;
  }
  // Key consolidation runs once, ahead of everything else, and only where asked. It is idle-time work like the
  // rest, so it can never race a settle on the same nonce.
  if (CFG.replenishDrainToSink && !drained) {
    drained = true;
    try { await drainToSink({ roles: ['settle'] }); }
    catch (e) { log(`drain failed (settling continues): ${e?.message || e}`); }
  }
  if (!CFG.replenishInSettle) return;
  if (Date.now() - lastReplenishAt < CFG.replenishIntervalMin * 60_000) return;
  lastReplenishAt = Date.now();
  try { await replenishOnce({ roles: ['settle'], convertToProve: CFG.replenishDepositProve }); }
  catch (e) { log(`replenish failed (settling continues): ${e?.message || e}`); }
}

// PROVE that reaches the prover account between passes (a top-up, or a visitor paying for proofs from /relay/#prove) is
// deposited within PROVE_WATCH_SECS (replenish.js depositArrivedProve), so proving does not wait out a pass for credit
// already sent. The prover account is the relay wallet; where it is also the settle wallet the same nonce rule as a pass
// applies. A read is one balanceOf a minute; a deposit happens only when PROVE has actually arrived.
let lastProveWatchAt = 0;
async function maybeDepositArrived() {
  if (!CFG.replenishInSettle || !CFG.replenishDepositProve || !(CFG.proveWatchSecs > 0)) return;
  if (Date.now() - lastProveWatchAt < CFG.proveWatchSecs * 1000) return;
  lastProveWatchAt = Date.now();
  if (lastBroadcastNonce >= 0 && relayWallet.account.address === settleWallet.account.address) return;
  try { await walletTurn.run(() => depositArrivedProve({ minWei: CFG.proveWatchMinWei })); }
  catch (e) { log(`deposit of arrived PROVE failed (settling continues): ${e?.message || e}`); }
}

async function main() {
  log(`starting — worker=${CFG.workerBase} pool=${POOL} poll=${CFG.settlePollSecs}s timeout=${CFG.settleJobTimeoutSecs}s`);
  // The books: which fee assets count as converted income, what the standing commitments are set to, and the snapshot every heartbeat carries.
  try {
    ledger.configure({ converted: feeAssets(), tac: ADDR.tacToken });
    ledger.setConfig({
      buybackBps: CFG.buybackIncomeBps, buybackKeepEth: Number(CFG.buybackKeepWei) / 1e18, buybackMinSendEth: Number(CFG.buybackMinSendWei) / 1e18,
      buybackSurplusBps: CFG.buybackShareBps, splitter: CFG.splitterAddr || null, buyback: CFG.buybackAddr || null, replenishMin: CFG.replenishIntervalMin,
    });
    // The books a restart would lose are taken back from the API first; until it has answered, no heartbeat carries the ledger.
    const books = restoreSettlements();
    setHeartbeatLedger(() => (books.ready() ? ledger.snapshot() : null));
    await books.start();
  } catch (e) { log(`ledger setup failed (settling continues): ${e?.message || e}`); }
  if (CFG.sp1Prover === 'network' && !CFG.networkPrivateKey) {
    throw new Error('SP1_PROVER=network but NETWORK_PRIVATE_KEY unset — cannot prove');
  }
  // Cron mode: drain the settle queue (up to cronMaxCycles jobs / cronBudgetSecs) then exit.
  // A 1–2 min cron gives users near-instant settle without an always-on worker.
  if (CFG.runMode === 'cron') {
    const t0 = Date.now();
    for (let i = 0; i < CFG.cronMaxCycles; i++) {
      if ((Date.now() - t0) / 1000 > CFG.cronBudgetSecs) { log('cron budget reached — exiting'); break; }
      let worked;
      try { worked = await cycle(); }
      catch (e) { log('cycle error — exiting cron run:', e.message); await sendBeat(`error ${safeErr(e)}`); break; }
      if (!worked) { log('queue drained — cron run done'); await beat('queue drained'); break; }
    }
    return;
  }
  // A deploy or restart sends SIGTERM. A job in hand has had its proof paid for and is claimed, so it would sit
  // stranded until the claim times out: finish it, take no new one, then exit. (The service's shutdown delay has to
  // outlast a prove and settle for this to help.)
  let stopping = false;
  process.on('SIGTERM', () => { if (!stopping) log('SIGTERM — finishing the job in hand, taking no new ones'); stopping = true; });
  // The loop runs CFG.settleConcurrency times side by side (1 = as it always did). Each loop claims and proves its own job; their settles take turns on the wallet
  // (walletTurn). The upkeep that must happen once (the idle beat, the abandoned sweep, the credit top-up and the deposit of PROVE that arrived, the gas relay) is loop 0's,
  // and the top-up runs inside the wallet's turn so it never shares a nonce with another loop's settle.
  const count = Math.max(1, Math.min(4, Math.floor(CFG.settleConcurrency) || 1));
  if (count > 1) log(`running ${count} settle loops side by side; settles take turns on the wallet`);
  // One more loop that only SENDS proofs from the open board and never proves: the loops above each sit in a prove for 25-43 s, and a holder's posted proof waited behind them
  // (2026-12-01: 17 s on the board while all three were proving), then a send. Its sends take the wallet's turn like every other; the board's claim keeps two loops from sending one job.
  const sender = CFG.openBoard && CFG.openSenderLoop;
  if (sender) log('running a loop that only sends from the open board (OPEN_SENDER_LOOP=0 turns it off)');
  await runLoops({
    count: count + (sender ? 1 : 0),
    stopping: () => stopping,
    stopped: async () => { log('stopped cleanly'); process.exit(0); },
    step: async (i) => {
      if (sender && i === count) return openSenderStep();
      try {
        let worked = await cycle();
        if (i > 0) { if (!worked) await idleWait(); return; }
        if (!worked) worked = await gasCycle();
        if (!worked) worked = await shopCycle();
        // An empty queue is the common case, not an error — but it must still beat, or /prover-health
        // goes stale (and "down") after 10 quiet minutes on a perfectly healthy relay. heartbeat() itself
        // only fires on real activity (proving/settled/error), so idle time needs its own signal. While the relay is short or
        // paused, its standing note is the signal (standWith), and an idle beat would hide it.
        if (!worked) { if (!standing) await sendBeatIdle('idle — queue empty'); await abandoned.sweep(); }
        // A cycle that worked beats from the paths above — but one that fails FAST does not have to: a job the chain refuses is
        // acked failed and dropped in well under `beating`'s four minutes, so a steady stream of them can hold the loop for
        // ten minutes without a beat, and /prover-health then calls the relay "down" while it is up and failing every job
        // (which is the moment the reading matters most). This floor makes that case beat; withFailures() puts the count of
        // recent prove failures in the note, so "up and failing" is not mistaken for "up and well".
        else if (Date.now() - lastBeatAt > BEAT_FLOOR_MS) await beat('working');
        // Between jobs as well as when idle: a steady stream of jobs is when the prover credit drains fastest, and the top-up
        // has to be able to run then (it is awaited here and takes the wallet's turn once it is due, so it never overlaps a settle on the same nonce).
        await maybeReplenish();
        await maybeDepositArrived();
        if (!worked) await idleWait();
      } catch (e) {
        log('cycle error (continuing):', e.message);
        await sendBeat(`error ${safeErr(e)}`);
        await sleep(CFG.settlePollSecs);
      }
    },
  });
}

// Only run the loop when invoked directly (settle-relay is also imported for feeGate reuse).
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error('fatal', e); process.exit(1); });
}
