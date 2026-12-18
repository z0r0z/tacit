// The exitData kinds a pool v2 wallet builds, with the checks the contracts cannot make.
//
// ESCROW_LOCK (4), contracts/poolv2/src/SwapEscrow.sol: the Ethereum leg of an ETH <-> sats swap locked to T = t·G. The escrow cannot see
// the Bitcoin leg, so the wallets enforce the timing, in one of two orders.
//
// BTC -> ETH, the live adaptor swap's order (dapp/adaptor-xswap.js): the holder of t locks Bitcoin first with a CSV refund; the Ethereum
// locker locks only after that lock confirms, and only with a deadline D such that
//     D - now >= m_claim   and   D + m_slack <= R_fast
// where R_fast is the earliest the Bitcoin refund could be mined if every block came 300 s apart (btcRefundOpensAt), m_claim = 1,800 s
// and m_slack = 7,200 s (checkEvmDeadline, the live numbers): escrowLockExit. The claimer's wallet refuses to reveal t with less than
// m_claim left (claimAllowed), since a claim mined late reverts with t public.
//
// ETH -> BTC, the mirrored order: the user locks first, so a walk-away costs the griefer its own ETH time, not the provider's sats.
//   1. The user, who holds t, locks ETH here with the LONGER deadline D: claim side the provider, refund side the user (ethFirstLockExit).
//   2. The provider checks that lock and locks sats in the joint lock of dapp/btcswap.js (key path MuSig2(user, provider), refund leaf to
//      the provider after c blocks), only if btcLockReasons is empty. Its half of the claim signature, adapted to T (dapp/musig2.js), it
//      gives only once its lock is confirmed and claimSignReasons is empty; without that half the user cannot claim at all.
//   3. The user completes the signature with t and sends the Bitcoin claim, only if btcClaimReasons is empty. t is now public on Bitcoin.
//   4. The provider reads t off the claim (musig2 extract) and claims here at once. t is already public, so no margin gates this claim;
//      SwapEscrow takes it up to and including D.
// The provider also sends its Bitcoin refund as soon as it can be mined and fees it to be mined within m_slack: until it is mined a claim
// may still appear. With R_slow = now + (h + c - tip) · 1,200 s, by when the block at height h + c (the first that may hold the refund)
// is mined if blocks average no more than 1,200 s:
//     step 1   ETH_FIRST_MIN_SECS <= D - now <= ETH_FIRST_MAX_SECS
//     step 2   R_slow(tip + LOCK_WITHIN_BLOCKS, c) + m_slack + m_claim <= D,  c >= MIN_CSV,  the ETH lock open with the agreed terms
//     step 2b  the same with the lock's real height h, the ETH lock final, before signing
//     step 3   now + m_slack <= R_fast(h, c)   and   now + m_slack + m_claim <= D
// Step 2b protects the provider: a claim can appear no later than its refund is mined, R_slow + m_slack, which leaves it m_claim to
// claim the ETH. Step 3 protects the user (its claim is mined before the provider's refund could be) and leaves the provider its margin.
import { keccak_256, secp, bytesToHex } from '../vendor/tacit-deps.min.js';
import { btcRefundOpensAt, checkEvmDeadline } from '../adaptor-xswap.js';
import { exitData } from './abi.js';

export const MIN_CLAIM_SECS = 1800, CLAIM_SLACK_SECS = 7200, MIN_CSV = 72, FAST_BLOCK_SECS = 300;
// ETH -> BTC: SLOW_BLOCK_SECS bounds the average block time for the provider (twice the 600 s target); LOCK_WITHIN_BLOCKS is the
// provider's estimate of when its lock is mined (step 2b checks the real height); ETH_FIRST_ANSWER_SECS the user's allowance for its
// lock to confirm and the provider to answer.
export const SLOW_BLOCK_SECS = 1200, LOCK_WITHIN_BLOCKS = 3, ETH_FIRST_ANSWER_SECS = 3600, ETH_FIRST_MAX_SECS = 2 * 86400;
export const ETH_FIRST_MIN_SECS = ETH_FIRST_ANSWER_SECS + (LOCK_WITHIN_BLOCKS + MIN_CSV) * SLOW_BLOCK_SECS + CLAIM_SLACK_SECS + MIN_CLAIM_SECS; // 102,600 s

/** The Ethereum address of a secp256k1 point (33 or 65 bytes). Display only: the escrow names the whole point (`pointTerms`), not the address. */
export const pointAddress = (T) => '0x' + bytesToHex(keccak_256(secp.ProjectivePoint.fromHex(T).toRawBytes(false).subarray(1)).subarray(12));

/** The whole of a secp256k1 point (33 or 65 bytes) as SwapEscrow's terms name it: the x coordinate and the parity of y. */
export function pointTerms(T) {
  const P = secp.ProjectivePoint.fromHex(T).toAffine();
  return { adaptorX: P.x, adaptorOdd: Number(P.y & 1n) };
}

const fail = (reasons) => { throw Object.assign(new Error(`Not locking: ${reasons.join('; ')}`), { reasons }); };
const termsOf = ({ asset, units, T, deadline, claimInner, claimMemoHash, claimFallback, refundInner, refundMemoHash, refundFallback }) =>
  ({ asset, units, ...pointTerms(T), hashlock: 0n, deadline, claimInner, claimMemoHash, claimFallback, refundInner, refundMemoHash, refundFallback });

/**
 * BTC -> ETH. ESCROW_LOCK exitData for a lock of `units` of `asset` to the adaptor point T, after checking the Bitcoin lock's window.
 * btc: { lockHeight, csvBlocks, tipHeight, confs } of the confirmed Bitcoin lock this leg answers. Throws with every reason it fails.
 */
export function escrowLockExit({ btc, nowSecs, ...x }) {
  const reasons = [];
  if (!btc || !(btc.confs >= 1)) reasons.push('the Bitcoin lock is not confirmed');
  if (!(btc?.csvBlocks >= MIN_CSV)) reasons.push(`the Bitcoin refund timelock is under ${MIN_CSV} blocks`);
  if (!reasons.length) {
    const btcRefundOpens = btcRefundOpensAt({ lockHeight: btc.lockHeight, csvBlocks: btc.csvBlocks, tipHeight: btc.tipHeight, nowSecs, fastBlockSecs: FAST_BLOCK_SECS });
    reasons.push(...checkEvmDeadline({ deadline: x.deadline, nowSecs, btcRefundOpens, minClaimSecs: MIN_CLAIM_SECS, claimSlackSecs: CLAIM_SLACK_SECS }));
  }
  if (reasons.length) fail(reasons);
  const terms = termsOf(x);
  return { terms, exitData: exitData.escrowLock(terms) };
}

/** BTC -> ETH: whether the holder of t may still claim: at least m_claim before the deadline. */
export const claimAllowed = ({ deadline, nowSecs }) => deadline - nowSecs >= MIN_CLAIM_SECS;

/** By when the block at height lockHeight + csvBlocks, the first that may hold the Bitcoin refund, is mined if blocks average at most slowBlockSecs. */
export const btcRefundMinableBy = ({ lockHeight, csvBlocks, tipHeight, nowSecs, slowBlockSecs = SLOW_BLOCK_SECS }) =>
  nowSecs + Math.max(0, lockHeight + csvBlocks - tipHeight) * slowBlockSecs;

/**
 * ETH -> BTC, step 1: the user (holder of t) locks first. claim* are the provider's, refund* the user's. The deadline must leave a
 * provider that answers within ETH_FIRST_ANSWER_SECS room for the shortest refund timelock (step 2), and holds the user's ETH at most
 * ETH_FIRST_MAX_SECS if nobody answers. Throws with every reason it fails.
 */
export function ethFirstLockExit({ nowSecs, ...x }) {
  const reasons = [];
  if (x.deadline - nowSecs < ETH_FIRST_MIN_SECS) reasons.push('deadline leaves the provider too little time to lock sats and claim');
  if (x.deadline - nowSecs > ETH_FIRST_MAX_SECS) reasons.push('deadline would hold the ETH too long if the provider never answers');
  if (reasons.length) fail(reasons);
  const terms = termsOf(x);
  return { terms, exitData: exitData.escrowLock(terms) };
}

const lower = (a) => String(a ?? '').toLowerCase();
const same = (a, b) => { try { return BigInt(a) === BigInt(b); } catch { return false; } };
/** The claim-side terms the provider agreed to, against the lock's terms (from its Locked event): the names that differ. */
function termsDiffer(terms, expect) {
  const bad = [];
  if (!same(terms?.asset, expect.asset)) bad.push('asset');
  if (!same(terms?.units, expect.units)) bad.push('units');
  const P = pointTerms(expect.T);
  if (!same(terms?.adaptorX, P.adaptorX) || !same(terms?.adaptorOdd, P.adaptorOdd)) bad.push('adaptor');
  if (!same(terms?.claimInner, expect.claimInner)) bad.push('claimInner');
  if (lower(terms?.claimMemoHash) !== lower(expect.claimMemoHash)) bad.push('claimMemoHash');
  if (lower(terms?.claimFallback) !== lower(expect.claimFallback)) bad.push('claimFallback');
  return bad;
}

function answerReasons({ terms, expect, lockHeight, csvBlocks, tipHeight, nowSecs }) {
  const reasons = [];
  const bad = termsDiffer(terms, expect);
  if (bad.length) reasons.push(`the ETH lock's terms differ: ${bad.join(', ')}`);
  if (!(csvBlocks >= MIN_CSV)) reasons.push(`the Bitcoin refund timelock is under ${MIN_CSV} blocks`);
  const refundMinedBy = btcRefundMinableBy({ lockHeight, csvBlocks, tipHeight, nowSecs }) + CLAIM_SLACK_SECS;
  if (refundMinedBy + MIN_CLAIM_SECS > Number(terms?.deadline)) reasons.push('a claim could appear on Bitcoin too close to the ETH deadline to claim it');
  return reasons;
}

/**
 * ETH -> BTC, step 2: the provider's check before it locks sats against the user's ETH lock. eth: { locked (stateOf == Locked), confs };
 * expect: { asset, units, T, claimInner, claimMemoHash, claimFallback } as agreed; its lock is assumed mined within LOCK_WITHIN_BLOCKS.
 * Returns the reasons it fails (empty = lock).
 */
export function btcLockReasons({ terms, expect, eth, csvBlocks, tipHeight, nowSecs }) {
  const reasons = [];
  if (!eth?.locked) reasons.push('the ETH lock is not open');
  else if (!(eth.confs >= 1)) reasons.push('the ETH lock is not confirmed');
  return reasons.concat(answerReasons({ terms, expect, lockHeight: tipHeight + LOCK_WITHIN_BLOCKS, csvBlocks, tipHeight, nowSecs }));
}

/**
 * ETH -> BTC, step 2b: the provider's check before it gives its adapted half of the claim signature, with its lock's real height.
 * eth: { locked, finalized } (the Locked event's block is final); btc: { lockHeight, csvBlocks, tipHeight, confs }.
 * If this fails the provider never signs: both sides refund, and t stays secret.
 */
export function claimSignReasons({ terms, expect, eth, btc, nowSecs }) {
  const reasons = [];
  if (!eth?.locked) reasons.push('the ETH lock is not open');
  else if (eth.finalized !== true) reasons.push('the ETH lock is not final');
  if (!btc || !(btc.confs >= 1)) return reasons.concat('the Bitcoin lock is not confirmed');
  return reasons.concat(answerReasons({ terms, expect, lockHeight: btc.lockHeight, csvBlocks: btc.csvBlocks, tipHeight: btc.tipHeight, nowSecs }));
}

/**
 * ETH -> BTC, step 3: the user's check before it completes and sends the Bitcoin claim (which publishes t). The claim must be mined
 * before the provider's refund could be, and leave the provider m_slack + m_claim to see t and claim the ETH. deadline is the ETH lock's;
 * btc: { lockHeight, csvBlocks, tipHeight, confs } of the provider's lock. Returns the reasons it fails (empty = claim).
 */
export function btcClaimReasons({ deadline, btc, nowSecs }) {
  const reasons = [];
  if (!btc || !(btc.confs >= 1)) reasons.push('the Bitcoin lock is not confirmed');
  else {
    const refundOpens = btcRefundOpensAt({ lockHeight: btc.lockHeight, csvBlocks: btc.csvBlocks, tipHeight: btc.tipHeight, nowSecs, fastBlockSecs: FAST_BLOCK_SECS });
    if (nowSecs + CLAIM_SLACK_SECS > refundOpens) reasons.push('the provider\'s refund could be mined before this claim');
  }
  if (nowSecs + CLAIM_SLACK_SECS + MIN_CLAIM_SECS > Number(deadline)) reasons.push('too close to the ETH deadline for the provider to claim it');
  return reasons;
}
export const btcClaimAllowed = (x) => btcClaimReasons(x).length === 0;

/** V2_DEPOSIT exitData (V2DepositRouter): the V2 wallet supplies the share count, body and refund for its own spend. */
export const v2DepositExit = (x) => exitData.v2Deposit(x);
