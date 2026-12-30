// ─────────────────────────────────────────────────────────────────────────────
// Header feeder — keeps the on-chain BitcoinLightRelay current so reflection can attest.
//
// Runs as the header stage of the always-on Bitcoin lane (bitcoin-lane.js), or on its own. NO proving — just: read the relay tip + BTC tip, fetch the raw 80-byte
// headers for the gap, and submit advanceTip(bytes) on-chain (RELAY_KEY pays gas, ~cheap).
//
// PACING (the one subtlety): reflection's attest tip must sit at or below relayTip-CONFIRMATIONS, and
// the pool tolerates it sitting up to REFLECTION_MAX_LAG further below, so a relay that has run ahead
// never locks reflection out — it just makes reflection's next batches lag, and the pool's anchor
// walk costs one parent read per block of that lag. So the lead is a COST cap, not a correctness one:
// we target relay tip = min(btcTip-2, reflectionAttested + headerLead) to keep the two loops roughly in
// step and each attest's walk short, then hold at the tip.
//
// PLAIN MODE (HEADER_PLAIN=1): a second copy of this file that feeds one relay to Bitcoin's tip and does nothing else, for a relay
// that counts its own feeding (BitcoinHeaderRelay: fedUntil, quarantineEnd; the rules are in lib/header-plain.js). It paces against
// nothing, reads no reflection, pool or note state, holds no header for a batch or for cheaper gas, keeps no reserve for attests and
// leaves the snapshot record and the tacit chain's headers alone. With HEADER_PLAIN unset this file runs as it always did.
// ─────────────────────────────────────────────────────────────────────────────

import { CFG, ADDR } from './lib/config.js';
import { withNonceRetry } from './lib/nonce-retry.js';
import { publicClient, relayWallet, HEADER_RELAY, RELAY_ABI, baseFeeHistory } from './lib/chain.js';
import { planHeaderAdvance } from './lib/header-plan.js';
import { planPlainAdvance, fedHealth, plainTips } from './lib/header-plain.js';
import { cbtcLockDemand } from './lib/reflection-demand.js';
import { noteLockDemand } from './lib/attest-demand.js';
import { makeNoteWaitsReader, noteWaitNeed } from './lib/note-waits.js';
import { tipFor, TIP_HISTORY_BLOCKS, TIP_PERCENTILE } from './lib/gas-tip.js';
import { tipLadder, sendPatient, raised } from './lib/patient-send.js';
import { baseFeeWait } from './lib/base-fee-wait.js';
import { headerPace, headerHoldText, nextBaseFee } from './lib/gas-pace.js';
import { makeQuietLog } from './lib/quiet-log.js';
import { attestFundsNeed } from './lib/attest-fees.js';
import { affordableHeaders, headerBatchNeed, exceedsAllowance } from './lib/header-fits.js';
import { makeEsploraReader } from './lib/esplora-reader.js';
import { makeExplorerChain } from './lib/explorer-chain.js';
import { pointSnapshot, POINTER, WNS_ABI } from './lib/snapshot-pointer.js';
import { readStamp } from './lib/checkpoint-stamp.js';
import { keccak256 as viemKeccak } from 'viem';

const log = (...a) => console.log(`[header ${new Date().toISOString()}]`, ...a);
// The waits below are on purpose and last hours: each is said once, then every ten minutes while it stays the same (lib/quiet-log.js).
const say = makeQuietLog(log);
const sayNotes = makeQuietLog(log);
const readNoteWaits = makeNoteWaitsReader({ workerBase: () => CFG.workerBase, network: () => CFG.network, boxToken: () => CFG.boxToken });
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const PLAIN = process.env.HEADER_PLAIN === '1';
const ESPLORAS = CFG.btcEsplora.split(',').map((s) => s.trim()).filter(Boolean);

// One pass over the explorers that are not resting, the last good one first; one that rate-limits is left alone for what it asks (lib/esplora-reader.js).
// Over it, the chain as the feeder needs it, asked for as seldom as it can be: the tip kept 90 s, buried blocks kept for good, headers ten to a request
// (lib/explorer-chain.js). The public explorers limit a shared address by how often it asks.
const explorer = makeEsploraReader(ESPLORAS, { log: (m) => say('explorer-rest', m) });
const chain = makeExplorerChain(explorer, { tipTtlMs: CFG.btcTipTtlSecs * 1000, log: (m) => say('explorer-page', m) });
const btcTip = () => chain.tip();
// A ready batch holds for a cheaper block, for a bounded time (lib/base-fee-wait.js). HEADER_BASEFEE_WAIT=0 turns it off.
const BASEFEE_WAIT = process.env.HEADER_BASEFEE_WAIT !== '0';
const BASEFEE_BLOCKS = Number(process.env.HEADER_BASEFEE_BLOCKS || 1000);
const BASEFEE_PERCENTILE = Number(process.env.HEADER_BASEFEE_PERCENTILE || 40);
const BASEFEE_RATIO = Number(process.env.HEADER_BASEFEE_RATIO || 1);
const BASEFEE_MAX_WAIT_SEC = Number(process.env.HEADER_BASEFEE_MAX_WAIT_MIN || 120) * 60;
// The norm is the shared last-day history (lib/base-fee-history.js), `price` the next block's base fee. How long the batch has been ready is
// counted, not read: the header that completed the minimum batch arrived (pending - minimum) Bitcoin blocks ago, ten minutes each.
// (It was read from that header's own timestamp, two explorer calls a cycle, and whenever the explorer rate-limited the batch went
// through unheld: 'base-fee check unavailable (esplora ... 429) — not waiting'.) A batch under the minimum is the cheap-gas one and
// is not held here.
function baseFeeGate({ history, price, pending }) {
  const fees = Array.isArray(history) ? history.slice(-BASEFEE_BLOCKS).map((v) => BigInt(Math.round(v * 1e9))) : [];
  const readyAgeSec = pending >= Math.max(1, CFG.headerMinBatch) ? (pending - Math.max(1, CFG.headerMinBatch)) * 600 : NaN;
  const nextBase = BigInt(Math.round(price * 1e9));
  return { ...baseFeeWait({ history: fees, nextBase, readyAgeSec, maxWaitSec: BASEFEE_MAX_WAIT_SEC, percentile: BASEFEE_PERCENTILE, ratio: BASEFEE_RATIO }), nextBase, readyAgeSec };
}
// How patient the feeder is with gas (lib/gas-pace.js).
const HEADER_PACE = {
  ceilGwei: CFG.headerMaxGasGwei, followPct: CFG.headerFollowPct, cheapGwei: CFG.headerCheapGwei, cheapPct: CFG.headerCheapPct,
  minBatch: CFG.headerMinBatch, minCheap: CFG.headerCheapMinBatch, maxWaitMin: CFG.headerMaxWaitMin, staleBlocks: CFG.headerMaxStaleBlocks,
  spikeGwei: CFG.paceSpikeGwei, spikeMult: CFG.paceSpikeMult,
};
const relayTip = async () => Number(await publicClient.readContract({ address: HEADER_RELAY, abi: RELAY_ABI, functionName: 'tipHeight' }));
const relayTipHash = async () => publicClient.readContract({ address: HEADER_RELAY, abi: RELAY_ABI, functionName: 'tip' });
const relayParent = async (h) => publicClient.readContract({ address: HEADER_RELAY, abi: RELAY_ABI, functionName: 'blockParent', args: [h] });
// Explorer hashes are displayed byte-reversed; the relay keys blocks by the header's internal byte order.
const relayKey = (explorerHash) => `0x${explorerHash.replace(/^0x/, '').toLowerCase().match(/../g).reverse().join('')}`;
const relayKnows = async (explorerHash) => (await publicClient.readContract({ address: HEADER_RELAY, abi: RELAY_ABI, functionName: 'blockWork', args: [relayKey(explorerHash)] })) > 0n;

// The relay keys blocks by the hash as it appears in the header (internal byte order); explorers display
// the byte-reversed form. Accept either so the comparison never hinges on one convention.
const sameBlock = (relayHash, explorerHash) => {
  const a = relayHash.replace(/^0x/, '').toLowerCase();
  const b = explorerHash.replace(/^0x/, '').toLowerCase();
  return a === b || a === b.match(/../g).reverse().join('');
};

// The height the next submission continues from. Normally the relay's tip is on the canonical chain and that
// is simply its tip height. If the relay's tip sits on a branch the network has since abandoned (a reorg, a
// header taken from a lagging explorer, or a branch someone else submitted), every submission from tipHeight+1
// would build on that branch or fail with UnknownParent. The relay accepts a branch from ANY block it knows
// (heaviest-chain fork choice, every header PoW-checked), so walk its tip back through blockParent to the last
// block the explorer still agrees on, at any depth, and resubmit the explorer chain from there: submitting the
// honest chain is always safe. A fork deeper than `alertDepth` is not normal network behaviour, so it is also
// raised through `onDeepFork` — but the feeder keeps restoring the canonical tip rather than stopping.
// A restore can take several batches while the abandoned branch still carries more work, so the explorer blocks
// the relay already stores past the common ancestor (`isKnown`, up to `maxHeight`) are skipped: each cycle then
// continues the honest branch instead of resubmitting its first batch. Pure over its readers so it is testable.
export async function findResumeHeight({ tipHeight, tipHash, parentOf, explorerHashAt, isKnown, maxHeight, alertDepth, onDeepFork }) {
  let hash = tipHash;
  for (let h = tipHeight; h >= 0; h--) {
    if (sameBlock(hash, await explorerHashAt(h))) {
      const depth = tipHeight - h;
      if (depth > alertDepth && onDeepFork) await onDeepFork({ depth, height: h, tipHeight });
      let height = h;
      if (depth > 0 && isKnown) {
        while (height + 1 <= maxHeight && await isKnown(await explorerHashAt(height + 1))) height++;
      }
      return { height, depth, ancestor: h };
    }
    hash = await parentOf(hash);
    if (!hash || /^(0x)?0*$/.test(String(hash))) break; // walked past the relay's first known block
  }
  throw new Error(`relay tip shares no block with the explorer chain in the relay's known history (tip ${tipHeight})`);
}

async function alert(msg, extra = {}) {
  log(`CRITICAL: ${msg}`, extra);
  if (!CFG.alertWebhookUrl) return;
  try {
    await fetch(CFG.alertWebhookUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: `[tacit-relay critical] ${msg}`, level: 'critical', ...extra }),
    });
  } catch (e) { log('webhook post failed:', e.message); }
}

async function resumeHeight(rtip, btip, maxHeight = btip - 2) {
  const r = await findResumeHeight({
    tipHeight: rtip,
    tipHash: await relayTipHash(),
    parentOf: relayParent,
    explorerHashAt: (h) => chain.hashAt(h),
    isKnown: relayKnows,
    maxHeight,
    alertDepth: CFG.headerReorgDepth,
    onDeepFork: ({ depth: d, height: h }) => alert(`header relay tip was on a ${d}-block branch the explorer chain abandoned; resubmitting the canonical chain from ${h}`, { depth: d, height: h, relayTip: rtip }),
  });
  if (r.depth > 0) log(`relay tip is on an abandoned branch (${r.depth} blocks past ${r.ancestor}) — continuing the canonical chain from ${r.height}`);
  return r;
}

// A node refuses a send whose gas limit times fee cap is more than the wallet holds, so on a thin wallet a full
// batch is refused outright while a shorter one would land. The cap is set here, at twice the base fee plus the
// tip (a three-minute cron never outgrows it), rather than left to the client, whose default reserves several
// times what an advance costs; and the batch is cut to what the wallet covers. The next run carries on from
// wherever this one stops. Returns the transaction and the height it advanced to.
//
// The wallet also pays for the reflection's attests, and for users' settles unless those have their own key
// (SETTLE_ADDRESS names another wallet), so headers never spend into what those need: one attest, and one settle
// where it applies, each at the fee cap its own service sends with, stay behind.
const MIN_TIP_WEI = 50_000_000n; // 0.05 gwei: only a fallback now, for when the fee history cannot be read
// What recent blocks actually paid, floored on what a batch offers in TOTAL rather than per gas (lib/gas-tip.js). A rate
// fixed when gas was dear is the overpayment worth removing here: a batch runs to millions of gas (measured on this
// relay's own advances, ~177k per header), so the tip is the larger part of its cost and the market reading is what
// binds. GAS_PER_HEADER only sizes the total floor; the real limit is estimated per send below.
// Headers are in no hurry, so the first offer is the cheap end of what blocks accept (the 10th-percentile tip, never under
// 0.001 gwei), and it is raised toward the market tip only if nobody takes it within HEADER_TIP_WAIT_MS. The relay's own attests
// pay no tip at all and land in about 30 s, so a cheap offer is taken; the old offer, the median, was 0.05 gwei on a 0.08 gwei
// base fee (2026-10-13), 38% of what a 20-header batch paid.
const MIN_TIP_TOTAL_WEI = BigInt(process.env.HEADER_TIP_MIN_TOTAL_WEI || '0');
const TIP_CAP_WEI = BigInt(process.env.HEADER_TIP_CAP_WEI || '2000000000'); // 2 gwei
const PATIENT_PERCENTILE = Number(process.env.HEADER_TIP_PERCENTILE || 10);
const TIP_FLOOR_RATE_WEI = BigInt(process.env.HEADER_TIP_FLOOR_WEI || '1000000'); // 0.001 gwei
const TIP_WAIT_MS = Number(process.env.HEADER_TIP_WAIT_MS || 90_000);
const GAS_PER_HEADER = 180_000n;
const TX_GAS_CAP = 16_777_216n;                  // the most gas one transaction may use (EIP-7825)
const SETTLE_RESERVE_GAS = CFG.settleFundsGas;   // settle-relay's fee cap: 3x base
const ATTEST_RESERVE_GAS = CFG.attestGasBudget;  // what an attest needs held (lib/attest-fees.js)
// The fee cap of the first offer, as a multiple of the base fee: a node asks the wallet to hold gas x cap, so a lower cap lets a thin wallet
// send a bigger batch. A base fee that rises past it before the batch is taken is met by the raise below, which refreshes the cap to twice
// the base fee after TIP_WAIT_MS. (It was twice the base fee from the first send.) A plain feeder's cap is four times the base fee: its
// header must land, the cap costs nothing unless the base fee gets there, and it leaves an offer good while the base fee rises that far.
const FEE_CAP_PCT = BigInt(Math.round(Number(process.env.HEADER_FEE_CAP_MULT || (PLAIN ? 4 : 1.5)) * 100));
const eth = (wei) => (Number(wei) / 1e18).toFixed(4);
// One percentile's column of an eth_feeHistory reward table (each row holds the requested percentiles, in order).
const rewardColumn = (hist, k) => (hist && Array.isArray(hist.reward) ? hist.reward.map((r) => (Array.isArray(r) ? r[k] : null)) : null);
// What the wallet holds against what sending `n` headers at `price` (gwei) will cost, for the line the feeder writes while it waits: a wait
// that ends in a send the wallet cannot make is a stall, and the line is where whoever tops it up reads how much. '' when it cannot be read.
async function fundsNote(n, price) {
  try {
    const have = await publicClient.getBalance({ address: relayWallet.account.address });
    const need = BigInt(n) * GAS_PER_HEADER * BigInt(Math.round(price * 1e9));
    return `; the relay wallet holds ${eth(have)} ETH and sending them costs about ${eth(need)} ETH${have < need ? ' (a top-up before then keeps the relay from falling further behind)' : ''}`;
  } catch { return ''; }
}
// The wallet cannot pay for one header after what an attest keeps back. Not a fault: the cycle says so (once in ten minutes) and waits for a top-up.
class FundsShort extends Error { constructor(m) { super(m); this.name = 'FundsShort'; } }
// `notes`: lines for the log that explain why this send goes (the dip gate, the bound), written only once the wallet is known to pay for it, so a
// short wallet's attempts, three minutes apart, are not each a page of lines. `ctx`: where the relay and Bitcoin stand.
async function submitAdvance(from, to, { notes = [], ctx = '' } = {}) {
  const [blk, feeHist, have] = await Promise.all([
    publicClient.getBlock({ blockTag: 'latest' }),
    publicClient.getFeeHistory({ blockCount: TIP_HISTORY_BLOCKS, rewardPercentiles: [PATIENT_PERCENTILE, TIP_PERCENTILE] }).catch(() => null),
    publicClient.getBalance({ address: relayWallet.account.address }),
  ]);
  // The gas here is the batch this run means to send. It can still be cut to fit the wallet below, which only leaves the
  // total floor a shade conservative — at this size the market reading binds anyway.
  const gas0 = BigInt(Math.max(1, to - from + 1)) * GAS_PER_HEADER, col = (k) => (rewardColumn(feeHist, k));
  const market = tipFor({ rewards: col(1), gas: gas0, minTotalWei: MIN_TIP_TOTAL_WEI, capWei: TIP_CAP_WEI, fallbackWei: MIN_TIP_WEI });
  const cheap = tipFor({ rewards: col(0), gas: gas0, minTotalWei: MIN_TIP_TOTAL_WEI, capWei: TIP_CAP_WEI, fallbackWei: market });
  // The cheap offer is never over the market and never under the floor rate; with no reading at all both are the old fixed rate.
  const patient = cheap > market ? market : cheap;
  // Plain mode does not start under the market: it offers what an ordinary transaction pays and doubles it until the batch lands (lib/header-plain.js).
  const tips = PLAIN ? plainTips({ market: market < TIP_FLOOR_RATE_WEI ? TIP_FLOOR_RATE_WEI : market, capWei: TIP_CAP_WEI })
    : tipLadder({ patient: patient < TIP_FLOOR_RATE_WEI ? TIP_FLOOR_RATE_WEI : patient, market, capWei: TIP_CAP_WEI });
  const maxPriorityFeePerGas = tips[0];
  const maxFeePerGas = ((blk.baseFeePerGas ?? 0n) * FEE_CAP_PCT) / 100n + maxPriorityFeePerGas;
  const base = blk.baseFeePerGas ?? 0n;
  const settlesHere = !CFG.settleAddress || CFG.settleAddress.toLowerCase() === relayWallet.account.address.toLowerCase();
  // A plain feeder's wallet pays for headers only, so nothing is kept back.
  const reserve = PLAIN ? 0n : (settlesHere ? SETTLE_RESERVE_GAS * (base * 3n + maxPriorityFeePerGas) : 0n) + attestFundsNeed({ gas: ATTEST_RESERVE_GAS, base, tip: maxPriorityFeePerGas });
  const budget = have > reserve ? have - reserve : 0n;
  const kept = settlesHere ? 'settles and attests' : 'attests';
  const keeps = PLAIN ? '' : ` and keeps ${eth(reserve)} for ${kept}`, keptNote = PLAIN ? '' : ` (${eth(reserve)} kept for ${kept})`;
  const short = () => new FundsShort(`relay wallet holds ${eth(have)} ETH${keeps}; one header costs about ${eth(headerBatchNeed(1, maxFeePerGas))} ETH at today's gas — waiting for a top-up`);
  // How many headers the wallet pays for is read from the model first, before any header is fetched or any gas estimated: a node will not estimate a
  // batch the sender cannot pay for ('gas required exceeds allowance'), so cutting the batch after the estimate failed every attempt of a thin wallet,
  // with all the batch's headers fetched first (lib/header-fits.js).
  const fits0 = affordableHeaders({ budget, maxFeePerGas, max: to - from + 1 });
  if (fits0 < 1) throw short();
  if (fits0 < to - from + 1) { log(`relay wallet holds ${eth(have)} ETH${keptNote}, enough for ${fits0} of ${to - from + 1} headers at today's gas`); to = from + fits0 - 1; }
  for (const n of notes) log(n);
  log(`advancing relay ${from}..${to}${ctx ? ` (${ctx})` : ''}`);
  const headers = await chain.headers(from, to);
  for (;;) {
    const advanceCall = { address: HEADER_RELAY, abi: RELAY_ABI, functionName: 'advanceTip', args: [`0x${headers.slice(0, to - from + 1).join('')}`] };
    let estimate;
    try { estimate = await publicClient.estimateContractGas({ ...advanceCall, account: relayWallet.account }); }
    catch (e) {
      // The model said the batch is paid for and the node disagrees (it prices the estimate on the whole balance at its own gas price): half the batch.
      if (!exceedsAllowance(e)) throw e;
      if (to <= from) throw short();
      to = from + Math.max(1, Math.floor((to - from + 1) / 2)) - 1;
      log(`the node will not estimate that batch for this wallet — trying ${to - from + 1} header${to > from ? 's' : ''}`);
      continue;
    }
    // A batch whose estimate leaves no margin under the per-transaction gas cap is halved; the limit sent never exceeds the cap.
    if ((estimate * 105n) / 100n > TX_GAS_CAP) {
      if (to <= from) throw new Error(`advanceTip for one header estimates ${estimate} gas, over the ${TX_GAS_CAP} one transaction may use`);
      to = from + Math.max(1, Math.floor((to - from + 1) / 2)) - 1;
      log(`that batch estimates ${estimate} gas, too close to the ${TX_GAS_CAP} one transaction may use — trying ${to - from + 1} header${to > from ? 's' : ''}`);
      continue;
    }
    const padded = (estimate * 125n) / 100n;
    const gas = padded > TX_GAS_CAP ? TX_GAS_CAP : padded;
    const need = gas * maxFeePerGas;
    if (need > budget) {
      // Gas is close to linear in the header count; one header of margin covers the fixed part.
      const n = to - from + 1;
      const fits = Math.floor((n * Number(budget)) / Number(need)) - 1;
      if (fits < 1) throw short();
      log(`relay wallet holds ${eth(have)} ETH${keptNote}, enough for ${fits} of ${n} headers at today's gas — advancing to ${from + fits - 1}`);
      to = from + fits - 1;
      continue;
    }
    // Same shared-key nonce race as the reflection attest (see lib/nonce-retry.js). Cheap to lose here — the
    // next cron run is three minutes away — but retrying keeps the relay's pacing steady under load.
    let lastFee = maxFeePerGas;
    const landed = await sendPatient({
      tips, waitMs: TIP_WAIT_MS, log,
      // The first offer takes the wallet's next nonce; a raise reuses it, with a fee cap refreshed to the base fee now and at
      // least the raise a node asks for.
      send: async ({ tip, nonce }) => {
        let fee = maxFeePerGas;
        if (nonce != null) {
          const b = (await publicClient.getBlock({ blockTag: 'latest' })).baseFeePerGas ?? 0n;
          fee = b * 2n + tip;
          if (fee < raised(lastFee)) fee = raised(lastFee);
        }
        lastFee = fee;
        const call = { ...advanceCall, gas, maxFeePerGas: fee, maxPriorityFeePerGas: tip, ...(nonce != null && { nonce }) };
        return nonce == null ? withNonceRetry('advanceTip', () => relayWallet.writeContract(call), { log }) : relayWallet.writeContract(call);
      },
      wait: (hash, ms) => publicClient.waitForTransactionReceipt({ hash, timeout: ms, pollingInterval: 4_000 }).catch((e) => (/timed out|timeout/i.test(String(e?.name || e?.message)) ? null : Promise.reject(e))),
      nonceOf: async (hash) => { for (let i = 0; ; i++) { try { return (await publicClient.getTransaction({ hash })).nonce; } catch (e) { if (i >= 4) throw e; await new Promise((r) => setTimeout(r, 2_000)); } } },
      found: async (hashes) => { for (const hash of hashes) { const receipt = await publicClient.getTransactionReceipt({ hash }).catch(() => null); if (receipt) return { hash, receipt }; } return null; },
    });
    if (landed.receipt.status !== 'success') throw new Error(`advanceTip reverted ${landed.hash}`);
    if (landed.raises) log(`  advanceTip landed after ${landed.raises} raise${landed.raises === 1 ? '' : 's'}, at a ${(Number(landed.tip) / 1e9).toFixed(4)} gwei tip`);
    return { txHash: landed.hash, to };
  }
}

// Reflection's attested height from the control plane (lightweight KV read, no assembly). Null if the
// endpoint isn't available — the cycle then follows the explorer tip instead of pacing.
async function reflectionAttested() {
  try {
    const r = await fetch(`${CFG.workerBase}/reflection/state?network=${CFG.network}`, { headers: { authorization: `Bearer ${CFG.boxToken}` }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return null;
    const j = await r.json();
    return Number.isFinite(Number(j.attestedHeight)) ? Number(j.attestedHeight) | 0 : null;
  } catch { return null; }
}

// A Bitcoin explorer that answers every source in turn with a rate limit (HTTP 429) is a wait, not a fault. The lane doubles a failing stage's
// interval, up to half an hour, for a limit that is gone in a minute: on 2026-10-30 one 429 at the restart put the feeder 6 minutes out, and
// the same limit had already let a batch through unheld before the dip gate stopped reading explorer timestamps.
const isExplorerError = (e) => /^esplora /.test(String(e?.message || e));
async function cycle() {
  try { return await (PLAIN ? plainCycle() : cycleOnce()); }
  catch (e) {
    if (!isExplorerError(e)) throw e;
    say('explorer', `the Bitcoin explorers did not answer (${String(e.message).slice(0, 90)}) — trying again in a few minutes`);
    return false;
  }
}
async function cycleOnce() {
  const [rtip, btip, refl] = await Promise.all([relayTip(), btcTip(), reflectionAttested()]);
  // Pace against reflection: keep the relay within headerLead of reflection's attested height, so each attest
  // pays a short ancestor walk rather than one proportional to an unbounded lead. The pace is only a cost cap.
  // What protects reflected effects is the relay following the real chain: while it idles, a privately mined
  // branch needs only REFLECTION_CONFIRMATIONS headers past the last reflected block to become the relay's tip.
  // So when reflection's height is UNKNOWN (/reflection/state not reachable) the feeder keeps following the
  // explorer tip rather than stopping; a longer attest walk is the price, and a lane that falls past the
  // pool's lag bound recovers through advanceReflectionAncestry.
  if (refl == null) log(`reflection height unavailable (/reflection/state) — following the explorer tip. relay tip=${rtip}`);
  const paceCap = refl == null ? btip - 2 : refl + CFG.headerLead;
  let to = Math.min(btip - 2, paceCap);
  const { height: base, depth } = await resumeHeight(rtip, btip);
  // Off the canonical chain, restoring it outranks pacing: carry the honest branch past the abandoned tip.
  if (depth > 0) to = Math.max(to, Math.min(btip - 2, rtip + 1));
  if (to <= base) { log(`relay current (tip=${rtip} btc=${btip} refl=${refl ?? '?'})`); return false; }

  // advanceTip derives each header's difficulty target from its OWN branch (blockTarget[prev] +
  // epochStartTs[prev]), not a single global per-epoch value set by a separate call — so it crosses a
  // difficulty-epoch boundary transparently within one submission. No special-casing needed here.
  // What gas is and what it has been: the next block's base fee against the last day's (lib/gas-pace.js). The bar a batch waits for is
  // HEADER_MAX_GAS_GWEI, or the last day's 30th percentile once that is higher, so gas settling above the ceiling for good does not
  // freeze the relay until its 24-hour bound; the oldest header goes after HEADER_MAX_WAIT_MIN at any price short of a spike. A price
  // or a history that cannot be read leaves the fixed numbers, and a price that cannot be read at all is not a reason to wait.
  const pending = to - base;
  const [history, blkNow] = await Promise.all([baseFeeHistory().catch(() => null), publicClient.getBlock({ blockTag: 'latest' }).catch(() => null)]);
  const nextBase = nextBaseFee(blkNow);
  const price = nextBase != null ? Number(nextBase) / 1e9 : await publicClient.getGasPrice().then((w) => Number(w) / 1e9).catch(() => null);
  const pace = price == null ? null : headerPace({ price, pending, history, params: HEADER_PACE });
  const dear = pace?.dear ? price : null;
  // A user waiting on the reflection (a bonded cBTC lock not recorded yet) outranks waiting for cheap gas, up to a
  // ceiling, once the wait is real: a lock cannot be folded before it has its confirmations (about four hours), so
  // until the oldest such bond is DEMAND_GRACE_BLOCKS old the relay keeps to cheap gas and loses nothing by it.
  // After that, headers go out now, in whatever number is pending, so the lock folds as soon as it can.
  const demand = await cbtcLockDemand({ client: publicClient, pool: ADDR.pool, helper: ADDR.cbtcEscrowHelper, engine: ADDR.collateralEngine, lookbackBlocks: CFG.demandLookbackBlocks })
    .catch((e) => { log(`demand check unavailable (${String(e.message).slice(0, 80)})`); return null; });
  const gwei = dear || null;
  const ripe = !!demand?.waiting && demand.oldestAgeBlocks >= CFG.demandGraceBlocks;
  if (demand) noteLockDemand({ waiting: demand.waiting, ripe });
  // A note whose page waits on its block (lib/note-waits.js) is the same sign, and needs no grace: it is asked for once its transaction
  // is in a block, so the headers that take it to its confirmations are wanted from then on.
  const need = noteWaitNeed({ waits: await readNoteWaits(), attested: refl, relayTip: rtip, confirmations: CFG.reflectionConfirmations });
  const overCeiling = !!(gwei && gwei > CFG.demandMaxGasGwei);
  const notesUrgent = need.headers && !overCeiling;
  if (need.headers) sayNotes(`notes:${need.waiting}:${notesUrgent}`, `${need.waiting} note(s) wait on the reflection (the lowest at Bitcoin block ${need.lowest}) — ${notesUrgent ? 'advancing now' : `gas ${gwei.toFixed(2)} gwei is above the ${CFG.demandMaxGasGwei} gwei ceiling, waiting`}`);
  const urgent = (ripe && !overCeiling) || notesUrgent;
  if (demand?.waiting) {
    const why = !ripe ? `bonded ${Math.round((demand.oldestAgeBlocks * 12) / 60)} min ago, before it can have its confirmations — keeping to cheap gas for now`
      : urgent ? 'advancing now' : `gas ${gwei.toFixed(2)} gwei is above the ${CFG.demandMaxGasGwei} gwei ceiling, waiting`;
    log(`${demand.waiting} bonded cBTC lock(s) waiting on the reflection — ${why}`);
  }
  // A header costs about the same gas alone or in a batch (~177k each; a batch saves only the transaction's own overhead), so the
  // batch minimum is a saving worth its delay only while gas is dear. While gas is cheap (under HEADER_CHEAP_GWEI, or the last day's
  // HEADER_CHEAP_PCT percentile when that is higher) the relay advances every HEADER_CHEAP_MIN_BATCH headers, so the tip, and the
  // bridge and reflection that wait on it, stay close to Bitcoin for a few cents a day more.
  const cheap = !!pace?.cheap;
  const minBatch = urgent ? 1 : pace ? pace.minBatch : CFG.headerMinBatch;
  const plan = planHeaderAdvance({
    base, to, minBatch, maxStale: CFG.headerMaxStaleBlocks, maxBatch: CFG.headerMaxBatch,
    gasDear: urgent ? false : !!dear, restore: depth > 0, force: !urgent && !!pace?.force,
  });
  if (plan.action === 'wait') {
    if (plan.reason === 'gas') {
      // the balance is read only when the line is due (every ten minutes), not each cycle
      if (say.due('gas')) say('gas', `${headerHoldText({ price, pending: plan.pending, pace, params: HEADER_PACE })}${await fundsNote(Math.min(plan.pending, CFG.headerMaxBatch), price)} (tip=${rtip} btc=${btip})`);
    } else say(`batching:${cheap}`, `batching: ${plan.pending} of ${minBatch} headers pending${cheap ? ` (gas ${price.toFixed(3)} gwei: the cheap-gas batch)` : ''} — waiting (tip=${rtip} btc=${btip})`);
    return false;
  }
  // Nobody waits on this batch to the minute (a user who does is 'urgent', above), so a ready batch holds for a cheaper block,
  // for at most HEADER_BASEFEE_MAX_WAIT_MIN. Not when the relay is at its staleness bound or restoring the canonical chain.
  const notes = [];     // why this send goes, logged by submitAdvance once the wallet is known to pay for it
  if (BASEFEE_WAIT && !plan.forced && !urgent && depth === 0 && price != null) {
    const gate = baseFeeGate({ history, price, pending });
    if (gate.wait) {
      const g = (w) => (Number(w) / 1e9).toFixed(3);
      say('basefee', `base fee ${g(gate.nextBase)} gwei is above the ${g(gate.ref)} gwei the last ${BASEFEE_BLOCKS} blocks usually paid; the batch has been ready ${Math.round(gate.readyAgeSec / 60)} min, waiting up to ${Math.round(BASEFEE_MAX_WAIT_SEC / 60)} min for a cheaper block`);
      return false;
    }
    if (gate.ref != null) notes.push(`base fee ${(Number(gate.nextBase) / 1e9).toFixed(3)} gwei (${gate.why}; recent norm ${(Number(gate.ref) / 1e9).toFixed(3)} gwei)`);
  }
  if (plan.forced && dear) notes.push(`gas ${dear.toFixed(3)} gwei is over the ${pace.bars.ceil.toFixed(3)} gwei bar but ${pace.stale ? `the relay is at its staleness bound (${CFG.headerMaxStaleBlocks} headers)` : `the oldest header has waited its ${CFG.headerMaxWaitMin} minutes and gas is no spike (under ${pace.bars.spike.toFixed(2)} gwei)`} — advancing`);
  let sent;
  try { sent = await submitAdvance(plan.from, plan.to, { notes, ctx: `btc=${btip} refl=${refl ?? '?'} lead-cap=${paceCap}` }); }
  catch (e) {
    // a wallet that cannot pay for a header is waiting for a top-up, said once in ten minutes, not a cycle error every three
    if (e?.name === 'FundsShort') { say('funds', `${e.message} (tip=${rtip} btc=${btip})`); return false; }
    throw e;
  }
  say.reset();
  log(`relay advanced to ${sent.to} tx=${sent.txHash}`);
  return true;
}

// ── Plain mode ──
// The relay's own count of its feeding, against the latest Ethereum block (lib/header-plain.js). A relay without these two reads is
// not one this mode feeds: the cycle stops here, before anything is sent.
const FED_ABI = [
  { type: 'function', name: 'fedUntil', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint64' }] },
  { type: 'function', name: 'quarantineEnd', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint64' }] },
];
async function relayFed() {
  const read = (functionName) => publicClient.readContract({ address: HEADER_RELAY, abi: FED_ABI, functionName })
    .catch((e) => { throw new Error(`${functionName}() could not be read on ${HEADER_RELAY} (${String(e.shortMessage || e.message).replace(/\s+/g, ' ').slice(0, 120)}) — HEADER_PLAIN feeds only a relay that has it; nothing sent`); });
  const [fedUntil, quarantineEnd, blk] = await Promise.all([read('fedUntil'), read('quarantineEnd'), publicClient.getBlock({ blockTag: 'latest' })]);
  return fedHealth({ fedUntil, quarantineEnd, blockTime: blk.timestamp, blockNumber: blk.number });
}
// An alert that stays true is raised when it starts and every half hour after, not every cycle: a quarantine lasts a day.
const alertEvery = () => makeQuietLog(() => {}, { everyMs: 30 * 60_000 });
const fedAlertDue = alertEvery(), fundsAlertDue = alertEvery();
// The webhook gets ten seconds: one that hangs must not hold a header back (the post carries on behind the cycle).
const plainAlert = (msg, extra) => Promise.race([alert(`header relay ${HEADER_RELAY}: ${msg}`, { relay: HEADER_RELAY, ...extra }), new Promise((r) => setTimeout(r, 10_000).unref())]);

// One plain cycle: every header the relay lacks, up to Bitcoin's tip, HEADER_RELAY_MAX_BATCH to a transaction. True when a batch landed
// (the caller goes again at once, so a backlog goes out batch after batch).
async function plainCycle() {
  // Fed time first, and from Ethereum alone: explorers that do not answer must not hide a relay that is running out.
  const fed = await relayFed();
  if (!fed.alert) fedAlertDue.reset();
  else if (fedAlertDue(fed.alert.key)) await plainAlert(fed.alert.text, { fedMinutes: fed.minutes, quarantineBlocks: fed.quarantine });
  const [rtip, btip] = await Promise.all([relayTip(), btcTip()]);
  const where = `tip=${rtip} btc=${btip}; ${fed.note}`;
  // Someone else fed a block the explorers have not shown yet (anyone may call advanceTip): nothing to send until they do.
  if (rtip > btip) { say(`ahead:${rtip}`, `relay is ahead of the explorers (${where}) — waiting for them`); return false; }
  const { height: base } = await resumeHeight(rtip, btip, btip);
  const plan = planPlainAdvance({ base, btcTip: btip, maxBatch: CFG.headerMaxBatch, holdBatch: CFG.headerPlainBatch, fedMinutes: fed.minutes, floorMin: CFG.headerPlainFloorMin });
  if (plan.action === 'hold') { say(`hold:${plan.pending}`, `holding ${plan.pending} of ${plan.want} headers (${where})`); return false; }
  if (plan.action !== 'advance') { say(`current:${rtip}`, `relay current (${where})`); return false; }
  let sent;
  try { sent = await submitAdvance(plan.from, plan.to, { ctx: where }); }
  catch (e) {
    // a wallet that cannot pay for one header waits for a top-up and says so, here and through the alert
    if (e?.name !== 'FundsShort') throw e;
    say('funds', `${e.message} (${where})`);
    if (fundsAlertDue('funds')) await plainAlert(e.message, { wallet: relayWallet.account.address });
    return false;
  }
  say.reset(); fundsAlertDue.reset();
  log(`relay advanced to ${sent.to} tx=${sent.txHash}`);
  return true;
}

// The tacit chain's next header on Ethereum (contracts/src/TacitHeaders.sol), from the same wallet, every TACIT_HEADERS_EVERY_SECS while
// gas is cheap. Simulated first, so a header with nothing new (Unchanged) or one already in this block (SameBlock) costs nothing.
const HEADERS_ABI = [{ type: 'function', name: 'append', stateMutability: 'nonpayable', inputs: [], outputs: [{ type: 'bytes32' }] }];
let headedAt = 0;
async function tacitHeaderStep() {
  if (!CFG.tacitHeaders || Date.now() - headedAt < CFG.tacitHeadersEverySecs * 1000) return;
  try {
    const blk = await publicClient.getBlock({ blockTag: 'latest' });
    const gwei = Number(nextBaseFee(blk) ?? blk.baseFeePerGas) / 1e9;
    if (!(gwei <= CFG.snapshotPointerMaxGwei)) return;
    headedAt = Date.now();
    try { await publicClient.simulateContract({ address: CFG.tacitHeaders, abi: HEADERS_ABI, functionName: 'append', account: relayWallet.account }); }
    catch (e) { log('tacit header: nothing new to append'); return; }
    const hash = await withNonceRetry('tacit header', () => relayWallet.writeContract({ address: CFG.tacitHeaders, abi: HEADERS_ABI, functionName: 'append' }), { log });
    log(`tacit header appended tx=${hash}`);
  } catch (e) { log('tacit header step:', String(e.message || e).slice(0, 160)); }
}

// snapshot.tacit.wei, after the headers (lib/snapshot-pointer.js): a GET and a read each time, a send about once a day while gas is cheap.
let pointedAt = 0;
async function pointerStep() {
  if (!CFG.snapshotPointer || Date.now() - pointedAt < 30 * 60_000) return;
  pointedAt = Date.now();
  try {
    const r = await pointSnapshot({
      apiBase: CFG.workerBase, maxGasGwei: CFG.snapshotPointerMaxGwei,
      readText: () => publicClient.readContract({ address: POINTER.wns, abi: WNS_ABI, functionName: 'text', args: [POINTER.tokenId, POINTER.key] }),
      getStorageAt: (slot) => publicClient.getStorageAt({ address: ADDR.pool, slot }).then((v) => v || '0x0'),
      stamp: CFG.snapshotCheckpointUrl === 'off' ? null : () => readStamp({
        url: CFG.snapshotCheckpointUrl,
        btcHashAt: (h) => chain.hashAt(h),
        ethBlock: (n) => publicClient.getBlock({ blockNumber: BigInt(n) }),
      }),
      keccak256: (b) => Buffer.from(viemKeccak(b).slice(2), 'hex'),
      gasGwei: () => publicClient.getBlock({ blockTag: 'latest' }).then((b) => Number(nextBaseFee(b) ?? b.baseFeePerGas) / 1e9).catch(() => null),
      setText: (value) => withNonceRetry('snapshot record', async () => {
        const hash = await relayWallet.writeContract({ address: POINTER.wns, abi: WNS_ABI, functionName: 'setText', args: [POINTER.tokenId, POINTER.key, value] });
        await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
        return hash;
      }, { log }),
    });
    if (r.status === 'set') log(`snapshot.tacit.wei now names ${r.value} tx=${r.txHash}`);
    if (r.ckError) log(`checkpoint not stamped: ${r.ckError}`);
    else if (r.status === 'refused') log(`snapshot record not moved: ${r.why}`);
  } catch (e) { log('snapshot record step:', String(e.message || e).slice(0, 160)); }
}

// How often a plain feeder looks when it has nothing to send (HEADER_EVERY_SECS, the name the lane uses for the feeder's interval).
const PLAIN_EVERY_SECS = Math.max(5, Number(process.env.HEADER_EVERY_SECS) || 60);
async function main() {
  if (PLAIN) log(`starting — plain mode: relay=${HEADER_RELAY} fed to Bitcoin's tip, nothing paced or held; maxBatch=${CFG.headerMaxBatch} every=${PLAIN_EVERY_SECS}s esploras=${ESPLORAS.length}`);
  else log(`starting — relay=${HEADER_RELAY} lead=${CFG.headerLead} maxBatch=${CFG.headerMaxBatch} minBatch=${CFG.headerMinBatch} maxStale=${CFG.headerMaxStaleBlocks || 'off'} esploras=${ESPLORAS.length}`);
  if (CFG.runMode === 'cron') {
    const t0 = Date.now();
    for (let i = 0; i < CFG.cronMaxCycles; i++) {
      if ((Date.now() - t0) / 1000 > CFG.cronBudgetSecs) { log('cron budget reached — exiting'); break; }
      let worked;
      try { worked = await cycle(); }
      catch (e) { log('cycle error — exiting cron run:', e.message); break; }
      if (!worked) { log('relay caught up to pace — cron run done'); break; }
    }
    if (PLAIN) return;
    await pointerStep();
    await tacitHeaderStep();
    return;
  }
  for (;;) {
    let worked = false;
    try { worked = await cycle(); } catch (e) { log('cycle error (continuing):', e.message); }
    // plain: a batch that landed is followed at once by the next; an idle or failed cycle waits
    if (PLAIN) { if (!worked) await sleep(PLAIN_EVERY_SECS); continue; }
    await pointerStep();
    await tacitHeaderStep();
    await sleep(CFG.reflectionPollSecs);
  }
}

export { cycle as headerCycle, pointerStep as snapshotPointerStep, tacitHeaderStep };
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error('fatal', e); process.exit(1); });
}
