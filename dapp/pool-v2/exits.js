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
import { keccak_256, sha256, secp, bytesToHex, hexToBytes, concatBytes } from '../vendor/tacit-deps.min.js';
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
  // the escrow takes an x below the curve's order only (BadTerms otherwise): a point whose x is not is one nobody can lock to
  if (P.x >= secp.CURVE.n) throw new Error('Not locking: the adaptor point is one the escrow does not take (its x is not below the curve order)');
  return { adaptorX: P.x, adaptorOdd: Number(P.y & 1n) };
}

// Every time, height and deadline a check reads is a finite number. A comparison with undefined or NaN is false whichever way it is
// written, so a limit written as `a < b` passes when `a` is missing: each check below refuses a value that is not a number, and writes
// its limits as `!(a >= b)`, which refuses it as well.
const NOT_A_NUMBER = 'a time, height or deadline is not a number';
const num = (...v) => v.every((n) => typeof n === 'number' && Number.isFinite(n));
const fail = (reasons) => { throw Object.assign(new Error(`Not locking: ${reasons.join('; ')}`), { reasons }); };
// the pool's field: a note's inner is below it
const POOL_R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
const innerOk = (v) => { try { const n = BigInt(v); return n > 0n && n < POOL_R; } catch { return false; } };
const fallbackOk = (a) => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a) && !/^0x0{40}$/.test(a);
// The escrow refuses terms with an inner at or above the pool's field or a zero fallback (BadTerms), and it takes an inner of zero: a note
// nobody can spend. It also takes a memo hash of zero, which no memo has, so that side's note could never be made. All are refused here,
// before a proof is made for the lock, and so is a fallback that is the pool or the escrow (`pool`, `escrow`, when the caller names them).
const memoHashOk = (h) => { try { return BigInt(h) !== 0n; } catch { return false; } };
const termsOf = ({ asset, units, T, deadline, claimInner, claimMemoHash, claimFallback, refundInner, refundMemoHash, refundFallback, pool, escrow }) => {
  const reasons = [];
  if (!innerOk(claimInner)) reasons.push("the claim side's note is not one a wallet can hold (its inner is zero or not below the pool's field)");
  if (!innerOk(refundInner)) reasons.push("the refund side's note is not one a wallet can hold (its inner is zero or not below the pool's field)");
  if (!memoHashOk(claimMemoHash) || !memoHashOk(refundMemoHash)) reasons.push("a side's memo hash is zero, so its note could never be made (a numbered deposit's is the hash of no bytes)");
  const held = [pool, escrow].filter(Boolean).map((a) => String(a).toLowerCase());
  const pays = (a) => fallbackOk(a) && !held.includes(a.toLowerCase());
  if (!pays(claimFallback) || !pays(refundFallback)) reasons.push('each side names an Ethereum address that takes its funds if its note cannot be made');
  if (reasons.length) fail(reasons);
  return { asset, units, ...pointTerms(T), hashlock: 0n, deadline, claimInner, claimMemoHash, claimFallback, refundInner, refundMemoHash, refundFallback };
};

/**
 * BTC -> ETH. ESCROW_LOCK exitData for a lock of `units` of `asset` to the adaptor point T, after checking the Bitcoin lock's window.
 * btc: { lockHeight, csvBlocks, tipHeight, confs } of the confirmed Bitcoin lock this leg answers. Throws with every reason it fails.
 */
export function escrowLockExit({ btc, nowSecs, ...x }) {
  const reasons = [];
  if (!num(nowSecs, x.deadline, btc?.lockHeight, btc?.csvBlocks, btc?.tipHeight)) reasons.push(NOT_A_NUMBER);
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
export const claimAllowed = ({ deadline, nowSecs }) => num(deadline, nowSecs) && deadline - nowSecs >= MIN_CLAIM_SECS;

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
  if (!num(nowSecs, x.deadline)) reasons.push(NOT_A_NUMBER);
  if (!(x.deadline - nowSecs >= ETH_FIRST_MIN_SECS)) reasons.push('deadline leaves the provider too little time to lock sats and claim');
  if (!(x.deadline - nowSecs <= ETH_FIRST_MAX_SECS)) reasons.push('deadline would hold the ETH too long if the provider never answers');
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
  if (!num(lockHeight, csvBlocks, tipHeight, nowSecs, Number(terms?.deadline))) reasons.push(NOT_A_NUMBER);
  const bad = termsDiffer(terms, expect);
  if (bad.length) reasons.push(`the ETH lock's terms differ: ${bad.join(', ')}`);
  if (!(csvBlocks >= MIN_CSV)) reasons.push(`the Bitcoin refund timelock is under ${MIN_CSV} blocks`);
  const refundMinedBy = btcRefundMinableBy({ lockHeight, csvBlocks, tipHeight, nowSecs }) + CLAIM_SLACK_SECS;
  if (!(refundMinedBy + MIN_CLAIM_SECS <= Number(terms?.deadline))) reasons.push('a claim could appear on Bitcoin too close to the ETH deadline to claim it');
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
    if (!(nowSecs + CLAIM_SLACK_SECS <= refundOpens)) reasons.push('the provider\'s refund could be mined before this claim');
  }
  if (!num(nowSecs, Number(deadline), btc?.lockHeight, btc?.csvBlocks, btc?.tipHeight)) reasons.push(NOT_A_NUMBER);
  if (!(nowSecs + CLAIM_SLACK_SECS + MIN_CLAIM_SECS <= Number(deadline))) reasons.push('too close to the ETH deadline for the provider to claim it');
  return reasons;
}
export const btcClaimAllowed = (x) => btcClaimReasons(x).length === 0;

// ── a cross-out's mint on Bitcoin (the 0x6F) ──
export const CROSSOUT_WINDOW = 11, CROSSOUT_MARGIN_SECS = 7200;
/**
 * Whether a mint broadcast now would be folded. The guest admits one only in a block whose cut-off has reached the cross-out's Ethereum time
 * (gate_scan.rs advance_block_time, fold_crossout): the highest median so far of the last eleven reflected header times, counted as zero for
 * blocks up to the gate's genesis, less two hours. A mint mined before that folds nothing: its fee is spent, its output is a plain UTXO, and
 * it takes a second commit and reveal. The cut-off only rises, so the one the tip already has covers every later block.
 * `times`: header times up to the tip, oldest first, at least the last min(11, tipHeight - genesisHeight). `genesisHeight`: the height of the
 * gate's genesis anchor. `entryTime`: the block timestamp of the cross-out on Ethereum. Returns the reasons to wait (empty: broadcast).
 * The mint reveal's builder asks this before it reads or signs anything and builds nothing while there is a reason
 * (btc-envelopes.js buildCrossoutMintReveal, `admission`); the header times are the caller's read of Bitcoin.
 */
export function crossoutMintReasons({ genesisHeight, tipHeight, times, entryTime }) {
  if (!num(genesisHeight, tipHeight, entryTime) || !Array.isArray(times)) return [NOT_A_NUMBER];
  const n = Math.max(0, Math.min(CROSSOUT_WINDOW, tipHeight - genesisHeight));
  const last = n ? times.slice(-n) : [];
  if (last.length < n || !num(...last)) return [`give the header times of the last ${n} Bitcoin blocks`];
  const window = [...Array(CROSSOUT_WINDOW - n).fill(0), ...last].sort((a, b) => a - b);
  const cutoff = Math.max(0, window[(CROSSOUT_WINDOW - 1) / 2] - CROSSOUT_MARGIN_SECS);
  if (entryTime <= cutoff) return [];
  return [`a mint mined now would not be counted: wait until the median time of the last eleven Bitcoin blocks passes ${new Date((entryTime + CROSSOUT_MARGIN_SECS) * 1000).toISOString()}`];
}

// ── txBTC out: TaxisV2Adapter.redeemToBitcoin ──
//
// The exit burns one lock's NFT at its gate, which records 32 bytes under the lock's seed, once and for good. What they must be is the gate's
// kind, and only kind 1 can tell a wrong value:
//   kind 2 (TaxisWeGate.redeemCommit): K = sha256("tacit-taxis/redeem/v2" ‖ S ‖ r), S being the lock's statement (the gate's
//     gateValues(seed)) and r a secret of the redeemer's, shown when the lock is opened. The gate does not look into K, so any other 32
//     bytes (a Bitcoin key, an address) leave a lock that nobody can open. r comes from the wallet's keys and S (keys.js redeemSecret): a
//     wallet rebuilt from its key reads S from the chain and has r again. The exit names no Bitcoin key and no fee: rx and s are zero.
//   kind 1 (TaxisGate.redeem): K is a BIP-340 key and (rx, s) its signature over the gate's owner message. The gate checks the signature,
//     so a wrong key reverts. Not built here.
const te = new TextEncoder();
const le = (v, n) => {
  let x = BigInt(v);
  if (x < 0n) throw new Error('exits: a value is not negative');
  const o = new Uint8Array(n);
  for (let i = 0; i < n; i++) { o[i] = Number(x & 0xffn); x >>= 8n; }
  if (x) throw new Error('exits: a value does not fit its field');
  return o;
};
const TAXIS_TAG = te.encode('tacit-taxis-statement-v2');
const TAXIS_V2_LEN = 24 + 8 + 70;

/**
 * The statement S of a kind 2 lock, byte for byte the gate's gateValues(seed) (taxis/STATEMENT-v2.md): "tacit-taxis-statement-v2" ‖ u32 2 ‖
 * u32 70 ‖ u64 chain id ‖ gate (20) ‖ seed (32) ‖ u16 lock version ‖ u64 horizon, integers little-endian.
 */
export function taxisStatementV2({ chainId, gate, seed, lockVersion, horizon }) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(gate))) throw new Error('exits: a gate is an address');
  const sd = seed instanceof Uint8Array ? seed : hexToBytes(String(seed).replace(/^0x/, ''));
  if (sd.length !== 32) throw new Error("exits: a lock's seed is 32 bytes");
  return concatBytes(TAXIS_TAG, le(2, 4), le(70, 4), le(chainId, 8), hexToBytes(String(gate).slice(2)), sd, le(lockVersion, 2), le(horizon, 8));
}

/** What a kind 2 statement says, { chainId, gate, seed, lockVersion, horizon } (gate and seed as lower-case hex), or null for any other bytes. */
export function readTaxisStatementV2(S) {
  if (!(S instanceof Uint8Array) || S.length !== TAXIS_V2_LEN || TAXIS_TAG.some((b, i) => S[i] !== b)) return null;
  const rd = (o, n) => { let v = 0n; for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(S[o + i]); return v; };
  if (rd(24, 4) !== 2n || rd(28, 4) !== 70n) return null;
  return { chainId: rd(32, 8), gate: '0x' + bytesToHex(S.subarray(40, 60)), seed: '0x' + bytesToHex(S.subarray(60, 92)), lockVersion: Number(rd(92, 2)), horizon: rd(94, 8) };
}

/** The key a kind 2 gate records for the lock whose statement is `statement`: sha256("tacit-taxis/redeem/v2" ‖ S ‖ r) for the redeemer's 32-byte secret r. */
export function taxisRedeemKey(statement, secret) {
  if (!readTaxisStatementV2(statement)) throw new Error("exits: not a kind 2 lock's statement");
  if (!(secret instanceof Uint8Array) || secret.length !== 32) throw new Error('exits: a redeem secret is 32 bytes');
  return sha256(concatBytes(te.encode('tacit-taxis/redeem/v2'), statement, secret));
}

/**
 * redeemToBitcoin's exitData for a kind 2 lock: K is made here from the lock's statement and the redeemer's secret, and never taken from
 * the caller; rx and s are zero (a kind 2 gate reads neither). Returns { K, exitData }; throws with every reason it fails.
 */
export function taxisRedeemExit({ statement, secret, nftId, expiry, nowSecs }) {
  const K = taxisRedeemKey(statement, secret);
  const reasons = [];
  if (!num(nowSecs, Number(expiry)) || !(Number(expiry) > nowSecs)) reasons.push('the expiry is not a time to come');
  if (reasons.length) throw Object.assign(new Error(`Not redeeming: ${reasons.join('; ')}`), { reasons });
  return { K, exitData: exitData.taxisRedeem({ nftId, K: '0x' + bytesToHex(K), expiry, rx: 0n, s: 0n }) };
}

/** V2_DEPOSIT exitData (V2DepositRouter): the V2 wallet supplies the share count, body and refund for its own spend. */
export const v2DepositExit = (x) => exitData.v2Deposit(x);
