// A relayer for the open board: anyone can run it with their own key. It reads the proofs waiting for a sender
// (GET /confidential/open), sends the first whose fee covers its settle with a margin, and reports the landing
// (POST /confidential/landed) so the holder's page reads it settled. The pool pays each fee leg the proof binds to the
// sender inside the same settle, and the proof fixes every other effect, so a sender can earn the fee and do nothing
// else. Two senders racing for one job cost the slower one a reverted simulation, never a reverted transaction: each
// settle is simulated first, and a private endpoint keeps it out of the public mempool. A send is waited on for up to 3 minutes,
// and not at all once the settle would revert (another sender got there first). One not included is skipped for a minute, and the
// next send at that unused nonce offers higher fees (lib/nonce-slot.js).
//
//   RELAYER_KEY=0x… RPC_URL=https://… node src/open-relayer.js
//
// Env: RELAYER_KEY (the account that sends and is paid), RPC_URL (reads and simulation), SEND_RPC_URL (where the signed
// settle goes; default Flashbots Protect, fast mode, hash-only hints), API_BASE (default https://api.tacit.finance),
// MARGIN_BPS (fee over the settle's cost, default 2000 = 20%), POLL_SECS (default 15), ONCE=1 (one pass, then exit),
// POOL_ADDR (the pool settles go to; default Tacit's V1 pool).
// Only tETH fee legs are priced here; a proof paid in another asset is left for a relayer that values it.

import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { mainnet } from 'viem/chains';
import { pickOpen, ethFeeWei, feeCoversSettle } from './lib/open-board.js';
import { makeNonceSlot, findLanded, awaitSend } from './lib/nonce-slot.js';

const env = (k, d) => (process.env[k] && process.env[k].trim()) || d;
const API = env('API_BASE', 'https://api.tacit.finance').replace(/\/$/, '');
const ETH_ASSET_ID = env('ETH_ASSET_ID', '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34');
const ETH_UNIT_SCALE = BigInt(env('ETH_UNIT_SCALE', '10000000000'));
const MARGIN_BPS = BigInt(env('MARGIN_BPS', '2000'));
const POLL_SECS = Number(env('POLL_SECS', '15'));
const SETTLE_GAS = 600_000n; // an ordinary settle; the estimate below is what is actually sent
const POOL_ABI = parseAbi(['function settle(bytes publicValues, bytes proof, bytes[] memos)']);
// The pool the settles go to is named here, not by the board's answer.
const POOL = getAddress(env('POOL_ADDR', '0x000000000Ed1eabD231Be41d93b719056F7febFC'));
const log = (...a) => console.log(`[open-relayer ${new Date().toISOString()}]`, ...a);

const k = env('RELAYER_KEY');
if (!k || !env('RPC_URL')) { console.error('set RELAYER_KEY and RPC_URL'); process.exit(1); }
const account = privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`);
const reader = createPublicClient({ chain: mainnet, transport: http(env('RPC_URL')) });
const sender = createWalletClient({ chain: mainnet, account, transport: http(env('SEND_RPC_URL', 'https://rpc.flashbots.net/fast?hint=hash')) });
// jobId -> { until, why }: skipped here until then, so one bad proof is not simulated every pass
const tried = new Map();
const SKIP_REFUSED_MS = 10 * 60_000, SKIP_UNLANDED_MS = 60_000;
const clock = (ms) => `${new Date(ms).toISOString().slice(11, 19)} UTC`;
function skip(jobId, ms, why) {
  tried.set(jobId, { until: Date.now() + ms, why });
  log(`job ${jobId}: skipped here until ${clock(Date.now() + ms)} (${why})`);
}
// The sends at the nonce still unused (lib/nonce-slot.js), and the job each carried.
const slot = makeNonceSlot();
const getReceipt = (hash) => reader.getTransactionReceipt({ hash });
const getNonce = () => reader.getTransactionCount({ address: account.address, blockTag: 'latest' });

async function landedJob(jobId, hash, receipt) {
  if (receipt.status !== 'success') { log(`job ${jobId}: ${hash} reverted`); skip(jobId, SKIP_REFUSED_MS, 'its send reverted'); return; }
  const res = await fetch(`${API}/confidential/landed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId, txHash: hash }) });
  log(`job ${jobId}: settled in block ${receipt.blockNumber}; reported ${res.ok ? 'and recorded' : `(the API answered ${res.status})`}`);
}
// A send that was given up on and has landed since.
async function reconcile() {
  if (slot.nonce() == null || BigInt(await getNonce()) <= slot.nonce()) return;
  const found = await findLanded(slot.sends(), getReceipt);
  slot.clear();
  if (found) await landedJob(found.tag, found.hash, found.receipt);
}

async function board() {
  const res = await fetch(`${API}/confidential/open?limit=64`);
  if (!res.ok) throw new Error(`board: HTTP ${res.status}`);
  return res.json();
}

let said = '';
async function pass() {
  await reconcile();
  const { pool, jobs } = await board();
  if (!pool || !jobs?.length) return false;
  if (getAddress(pool) !== POOL) { log(`the board names pool ${pool}, not ${POOL}; nothing is sent`); return false; }
  const gasPrice = await reader.getGasPrice();
  for (const [id, t] of tried) if (t.until <= Date.now()) tried.delete(id);
  // The board's own jobs carry no "posted" preference here: every job is priced by the fee it pays this sender.
  const priced = { settleCostWei: SETTLE_GAS * gasPrice, ethAssetId: ETH_ASSET_ID, ethUnitScale: ETH_UNIT_SCALE, marginBps: MARGIN_BPS };
  const asPosted = jobs.map((j) => ({ ...j, posted: true }));
  const pick = pickOpen(asPosted.filter((j) => !tried.has(j.jobId)), priced);
  if (!pick) {
    const held = tried.size ? pickOpen(asPosted, priced) : null, t = held && tried.get(held.jobId);
    const why = t ? `job ${held.jobId} pays but is skipped here until ${clock(t.until)} (${t.why})` : '';
    if (why && why !== said) log(why);
    said = why;
    return false;
  }
  const call = { address: POOL, abi: POOL_ABI, functionName: 'settle', args: [pick.publicValues, pick.proof, pick.memos || []], account };
  const data = encodeFunctionData(call);
  let gas;
  try { await reader.simulateContract(call); gas = await reader.estimateContractGas(call); }
  catch (e) { log(`job ${pick.jobId}: the pool would refuse it now (${(e.shortMessage || e.message).slice(0, 120)})`); skip(pick.jobId, SKIP_REFUSED_MS, 'the pool refused it'); return true; }
  const block = await reader.getBlock({ blockTag: 'latest' });
  const base = block.baseFeePerGas ?? gasPrice, tip = 10n ** 8n; // 0.1 gwei
  const nonce = await getNonce();
  const fees = slot.fees(nonce, { maxFeePerGas: base * 2n + tip, maxPriorityFeePerGas: tip });
  const raised = fees.maxPriorityFeePerGas > tip;
  // The fee has to cover the gas this settle is estimated to take (with the tip as sent, raised or not), not just an ordinary settle's.
  if (!pick.free && !feeCoversSettle({ feeWei: ethFeeWei(pick.publicValues, priced), gas, gasPrice: base + fees.maxPriorityFeePerGas, marginBps: MARGIN_BPS })) {
    skip(pick.jobId, SKIP_REFUSED_MS, raised ? 'its fee does not cover the raised tip' : 'its fee does not cover the gas it would take');
    return true;
  }
  const h = await sender.sendTransaction({ to: call.address, data, gas: (gas * 12n) / 10n, nonce, ...fees });
  log(`job ${pick.jobId} (${pick.type}): sent ${h}${raised ? ` (tip raised over the one not included)` : ''}`);
  slot.sent(nonce, fees, h, pick.jobId);
  const r = await awaitSend({
    sends: slot.sends(), nonce, getReceipt, getNonce,
    // The call would revert if mined now (a node that cannot say is not a revert).
    wouldRevert: () => reader.call({ account, to: POOL, data }).then(() => false, (e) => /execution reverted/i.test(`${e.shortMessage || ''} ${e.details || ''} ${e.message}`)),
  });
  if (r.state === 'landed') {
    slot.clear();
    await landedJob(r.tag, r.hash, r.receipt);        // an earlier send at this nonce can be the one that landed
  } else if (r.state === 'dead') {
    log(`job ${pick.jobId}: ${h} would revert now (another sender got there first, or the chain moved): not waiting for it`);
    skip(pick.jobId, SKIP_REFUSED_MS, 'it would revert');
  } else {
    if (r.state === 'taken') slot.clear();
    log(`job ${pick.jobId}: ${h} ${r.state === 'taken' ? 'was not included: another transaction used its nonce' : 'not included within 3 minutes; it may still land'}`);
    skip(pick.jobId, SKIP_UNLANDED_MS, 'its send was not included');
  }
  return true;
}

for (;;) {
  let worked = false;
  try { worked = await pass(); } catch (e) { log(`pass failed: ${e.message}`); }
  if (env('ONCE') === '1') break;
  if (!worked) await new Promise((r) => setTimeout(r, POLL_SECS * 1000));
}
