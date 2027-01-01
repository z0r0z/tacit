// SwapEscrow (contracts/poolv2/src/SwapEscrow.sol) as the wallet and the swap provider use it: reading a lock from its own event,
// and the three calls that move it (claim, refund, settle), sent from a throwaway Ethereum key.
//
// A claim publishes t, and t is also what spends the Bitcoin leg. So a claim is never handed to anyone to send: the holder of t signs
// the transaction on its own device and broadcasts it itself. The sending key is one made for this swap alone (`gasKey`), so the claim
// names no account of the person's. The lock's claim fallback is that key's address, which is where the provider puts the gas.
import { keccak_256, sha256, hmac, secp, bytesToHex, hexToBytes, concatBytes } from '../vendor/tacit-deps.min.js';
import { selector, topicOf, word, escrowTerms } from './abi.js';
import { makeEvmTx } from '../evm-tx.js';

if (!secp.etc.hmacSha256Sync) secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));

const TERMS_T = '(uint256,uint64,uint256,uint8,bytes32,uint64,uint256,bytes32,address,uint256,bytes32,address)';
export const ESCROW = Object.freeze({
  claim: selector(`claim(uint256,${TERMS_T},uint256,bytes)`),
  refund: selector(`refund(uint256,${TERMS_T},bytes)`),
  settle: selector(`settle(uint256,${TERMS_T},bytes)`),
  stateOf: selector('stateOf(bytes32)'),
  Locked: topicOf(`Locked(bytes32,uint256,${TERMS_T})`),
  Claimed: topicOf('Claimed(bytes32,uint256)'),
});
export const STATE = Object.freeze({ None: 0, Locked: 1, ClaimOwed: 2, RefundOwed: 3, Done: 4 });
/** The gas limit of a claim, refund or settle of an ETH lock: SwapEscrow's notes (a failed shield is caught, so an estimate can come back too low). */
export const ESCROW_GAS = 1_500_000n;
export const NO_MEMO = '0x' + bytesToHex(keccak_256(new Uint8Array()));

const te = new TextEncoder();
const N = secp.CURVE.n;
const mac = (key, ...parts) => hmac(sha256, key, concatBytes(...parts.map((p) => (typeof p === 'string' ? te.encode(p) : p))));
const w32 = (x) => hexToBytes(word(x));
const toScalar = (b) => (BigInt('0x' + bytesToHex(b)) % (N - 1n)) + 1n;

export const gasAddress = (priv) => '0x' + bytesToHex(keccak_256(secp.getPublicKey(priv, false).subarray(1)).subarray(12));

/**
 * The swap secrets of one pool v2 wallet, all from the sign-in's root. Nothing here is stored: a wallet rebuilt from its key makes each
 * again from what the chains show.
 *   b2e(nonce)                 BTC -> ETH: t and the Bitcoin refund key, from a random nonce that the Bitcoin lock carries (sealed).
 *   e2b(refundInner, deadline) ETH -> BTC: t and the MuSig2 key, from two fields of the ETH lock's own terms.
 *   gasKey(T)                  the throwaway Ethereum key that sends this swap's claim or refund.
 */
export function swapSecrets(root, { chainId, pool }) {
  if (!(root instanceof Uint8Array) || root.length !== 32) throw new Error('pool-v2 swap: a root is 32 bytes');
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(pool))) throw new Error('pool-v2 swap: a pool is an address');
  const base = mac(root, 'tacit-pool-v2-swap', w32(chainId), hexToBytes(pool.slice(2).toLowerCase()));
  const hintKey = mac(base, 'hint'), recordKey = mac(base, 'records'), recordName = mac(base, 'records-name');
  const scalar = (label, ...x) => toScalar(mac(base, label, ...x));
  return {
    /** The key the swap records kept on this device are sealed with, and the name they are kept under. */
    recordKey, recordName: 'tacit-pool-v2-swaps:' + bytesToHex(recordName).slice(0, 32),
    b2e(nonce) {
      if (!(nonce instanceof Uint8Array) || nonce.length !== 16) throw new Error('pool-v2 swap: a nonce is 16 bytes');
      return { t: scalar('b2e-t', nonce), refundPriv: w32(scalar('b2e-refund', nonce)) };
    },
    e2b(refundInner, deadline) {
      const x = [w32(refundInner), w32(deadline)];
      return { t: scalar('e2b-t', ...x), musigPriv: w32(scalar('e2b-musig', ...x)) };
    },
    gasKey(T) {
      const priv = w32(scalar('gas', T.toRawBytes(true)));
      return { priv, address: gasAddress(priv) };
    },
    // What the Bitcoin lock carries in an OP_RETURN so that the lock is found, checked and refunded from the key alone: nonce, the
    // provider's claim key, the timelock and the ETH units agreed, sealed. `anchor` is the first coin the lock spends (no two transactions share it, so no keystream repeats).
    sealHint({ nonce, claimerPub, csvBlocks, units }, anchor) {
      const plain = concatBytes(nonce, claimerPub, Uint8Array.of(csvBlocks >> 8, csvBlocks & 255), w32(units).subarray(24));
      const a = te.encode(anchor);
      const stream = concatBytes(mac(hintKey, 'ks0', a), mac(hintKey, 'ks1', a));
      const ct = plain.map((b, i) => b ^ stream[i]);
      const tag = mac(hintKey, 'tag', a, ct).subarray(0, 8);
      return concatBytes(Uint8Array.of(0x6a, ct.length + 8), ct, tag);
    },
    openHint(script, anchor) {
      if (!(script instanceof Uint8Array) || script.length !== 2 + 67 || script[0] !== 0x6a || script[1] !== 67) return null;
      const ct = script.subarray(2, 61), tag = script.subarray(61), a = te.encode(anchor);
      if (bytesToHex(mac(hintKey, 'tag', a, ct).subarray(0, 8)) !== bytesToHex(tag)) return null;
      const stream = concatBytes(mac(hintKey, 'ks0', a), mac(hintKey, 'ks1', a));
      const p = ct.map((b, i) => b ^ stream[i]);
      return { nonce: p.slice(0, 16), claimerPub: p.slice(16, 49), csvBlocks: (p[49] << 8) | p[50], units: BigInt('0x' + bytesToHex(p.subarray(51, 59))) };
    },
  };
}

// ── reading ──
export const lockIdOf = (nf0, terms) => '0x' + bytesToHex(keccak_256(hexToBytes(word(nf0) + escrowTerms(terms))));

/** A Locked log as { lockId, nf0, terms, block, txHash }, or null when it is not one whose id is its own data's hash. */
export function decodeLocked(log) {
  const d = String(log?.data ?? '').replace(/^0x/, '');
  if (String(log?.topics?.[0]).toLowerCase() !== ESCROW.Locked || d.length !== 13 * 64) return null;
  const lockId = String(log.topics[1]).toLowerCase();
  if ('0x' + bytesToHex(keccak_256(hexToBytes(d))) !== lockId) return null;
  const v = Array.from({ length: 13 }, (_, i) => BigInt('0x' + d.slice(64 * i, 64 * i + 64)));
  const addr = (x) => '0x' + x.toString(16).padStart(40, '0'), b32 = (x) => '0x' + word(x);
  const [nf0, asset, units, adaptorX, adaptorOdd, hashlock, deadline, claimInner, claimMemoHash, claimFallback, refundInner, refundMemoHash, refundFallback] = v;
  return {
    lockId, nf0, block: BigInt(log.blockNumber), txHash: log.transactionHash,
    terms: {
      asset, units, adaptorX, adaptorOdd: Number(adaptorOdd), hashlock, deadline: Number(deadline), claimInner,
      claimMemoHash: b32(claimMemoHash), claimFallback: addr(claimFallback), refundInner, refundMemoHash: b32(refundMemoHash), refundFallback: addr(refundFallback),
    },
  };
}

/** Terms as JSON a record keeps (bigints as decimal strings), and back. */
export const termsToJson = (t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]));
export const termsFromJson = (j) => ({ ...j, asset: BigInt(j.asset), units: BigInt(j.units), adaptorX: BigInt(j.adaptorX), hashlock: BigInt(j.hashlock), claimInner: BigInt(j.claimInner), refundInner: BigInt(j.refundInner) });

const hexN = (x) => '0x' + BigInt(x).toString(16);

/** Every lock the escrow made from `fromBlock` to the head, in order. One log filter that names nothing of the caller's. */
export async function readLocks(rpc, escrow, fromBlock, { step = 5000n } = {}) {
  const head = BigInt(await rpc('eth_blockNumber', []));
  const out = [];
  for (let a = BigInt(fromBlock); a <= head; a += step) {
    const b = a + step - 1n < head ? a + step - 1n : head;
    const logs = await rpc('eth_getLogs', [{ address: escrow, fromBlock: hexN(a), toBlock: hexN(b), topics: [ESCROW.Locked] }]);
    for (const l of logs) { const d = !l.removed && String(l.address).toLowerCase() === escrow.toLowerCase() ? decodeLocked(l) : null; if (d) out.push(d); }
  }
  return out;
}

export async function stateOf(rpc, escrow, lockId, tag = 'latest') {
  const r = await rpc('eth_call', [{ to: escrow, data: '0x' + ESCROW.stateOf + String(lockId).replace(/^0x/, '') }, tag]);
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(r))) throw new Error('the node did not give the state of the lock');
  return Number(BigInt(r));
}

/** The t a claim of `lockId` published, or null. */
export async function claimedSecret(rpc, escrow, lockId, fromBlock) {
  const logs = await rpc('eth_getLogs', [{ address: escrow, fromBlock: hexN(fromBlock), toBlock: 'latest', topics: [ESCROW.Claimed, lockId] }]);
  const l = logs.find((x) => !x.removed);
  return l ? BigInt(l.data) : null;
}

/**
 * Whether the lock is open in a block that is final, by every node asked (one lying node must not get t published against a lock that is
 * not there). Returns the reasons it is not (empty: final and open).
 */
export async function finalLockReasons(rpcs, escrow, lock) {
  const reasons = [];
  for (const rpc of rpcs) {
    const fin = await rpc('eth_getBlockByNumber', ['finalized', false]);
    if (!fin?.number) { reasons.push('a node gives no finalized block'); continue; }
    if (BigInt(fin.number) < lock.block) { reasons.push('the ETH lock is not final yet'); continue; }
    if ((await stateOf(rpc, escrow, lock.lockId, fin.number)) !== STATE.Locked) reasons.push('the ETH lock is not open in the finalized block');
    if ((await stateOf(rpc, escrow, lock.lockId)) !== STATE.Locked) reasons.push('the ETH lock is no longer open');
  }
  return reasons;
}

// ── the calls ──
const callData = (sel, nf0, terms, t = null) => '0x' + sel + word(nf0) + escrowTerms(terms) + (t == null ? '' : word(t)) + word((t == null ? 14 : 15) * 32) + word(0);
export const claimCall = (nf0, terms, t) => callData(ESCROW.claim, nf0, terms, t);
export const refundCall = (nf0, terms) => callData(ESCROW.refund, nf0, terms);
export const settleCall = (nf0, terms) => callData(ESCROW.settle, nf0, terms);

export const TIP_WEI = 1_000_000_000n;
/** What a gas key has to hold for one escrow call at today's base fee: the limit at twice the base fee and the tip. */
export const gasWeiFor = (baseFee, gas = ESCROW_GAS) => gas * (2n * BigInt(baseFee) + TIP_WEI);

/**
 * Sends `data` to `to` from the key `priv`, signed here and given to every node in `rpcs`. The fee cap is as high as the key's balance
 * allows, up to four times the base fee; under 1.25 times the base fee nothing is signed (it might wait past a deadline with t public).
 * `prior` ({ nonce, maxFee, tip }) is an earlier send of this key that has not been mined: this one replaces it.
 */
export async function sendFromKey({ rpcs, priv, to, data, chainId, gasLimit = ESCROW_GAS, value = 0n, prior = null, keccak256 = keccak_256, beforeSend = null }) {
  const rpc = rpcs[0], from = gasAddress(priv);
  const [block, balance, nonce] = await Promise.all([
    rpc('eth_getBlockByNumber', ['latest', false]), rpc('eth_getBalance', [from, 'latest']).then(BigInt), rpc('eth_getTransactionCount', [from, 'latest']).then(Number),
  ]);
  const base = BigInt(block?.baseFeePerGas ?? 0);
  const replacing = prior && prior.nonce === nonce;
  let tip = replacing ? (BigInt(prior.tip) * 1125n) / 1000n + 1n : TIP_WEI;
  let maxFee = 4n * base + tip;
  const afford = (balance - value) / gasLimit;
  if (maxFee > afford) maxFee = afford;
  const floor = (base * 5n) / 4n + 1n;
  if (tip > maxFee) tip = maxFee;
  const need = replacing ? (BigInt(prior.maxFee) * 1125n) / 1000n + 1n : floor;
  if (maxFee < floor || maxFee < need) {
    throw Object.assign(new Error(`The gas address ${from} does not hold enough ETH for this at the gas price now (it has ${balance} wei, and needs about ${gasLimit * (need > floor ? need : floor) + value}). Nothing was sent.`), { needGas: true, address: from, need: gasLimit * (need > floor ? need : floor) + value });
  }
  const { signEip1559 } = makeEvmTx({ secp, keccak256 });
  const signed = signEip1559({ chainId: BigInt(chainId), nonce, maxPriorityFeePerGas: tip, maxFeePerGas: maxFee, gasLimit, to, value, data }, bytesToHex(priv));
  const sent = { nonce, maxFee: maxFee.toString(), tip: tip.toString(), txHash: signed.txHash, raw: signed.raw };
  // the caller records that this is about to leave the device: from then on t counts as public
  if (beforeSend) await beforeSend(sent);
  await broadcastRaw(rpcs, signed.raw);
  return sent;
}

const KNOWN = /already known|known transaction|nonce too low|already in|underpriced/i;
export async function broadcastRaw(rpcs, raw) {
  const res = await Promise.allSettled(rpcs.map((rpc) => rpc('eth_sendRawTransaction', [raw])));
  if (!res.some((r) => r.status === 'fulfilled' || KNOWN.test(String(r.reason?.message)))) {
    throw Object.assign(new Error(`No node took the transaction: ${String(res[0].reason?.message || res[0].reason).slice(0, 160)}`), { unsure: true });
  }
}
