// A JSON-RPC client with retries, and the transaction sender the leader uses (EIP-1559, signed in-process).
import { secp, keccak_256, hmac, sha256, concatBytes } from '../dapp/vendor/tacit-deps.min.js';
import { makeEvmTx } from '../dapp/evm-tx.js';
import { hexOf, bytesOf } from './abi.mjs';

// One endpoint, or several (a list: the first that answers is used until it fails, then the next): a free endpoint can rate-limit, drop old logs
// or go down, and the leader must not stop with it. What is the call's own answer (a revert, a nonce, a fee) is thrown as it is, not tried elsewhere.
const OWN = /execution reverted|nonce too low|already known|replacement transaction|insufficient funds|intrinsic gas|max fee per gas|invalid argument|invalid params/i;
// An endpoint named by its domain alone: its path and query are where a key lives, and never go to a log.
const hostOf = (u) => { try { return new URL(u).hostname.split('.').slice(-2).join('.'); } catch { return 'endpoint'; } };
// `timeoutMs` bounds each request: a caller with a deadline of seconds (the seed keeper) asks with a short one and no retries, so an endpoint that
// hangs is passed over in seconds, not minutes.
export function makeRpc(urls, { retries = 2, timeoutMs: waitMs = 45_000, fetchImpl = (...a) => fetch(...a) } = {}) {
  const list = (Array.isArray(urls) ? urls : String(urls).split(',')).map((u) => u.trim()).filter(Boolean);
  if (!list.length) throw new Error('an RPC endpoint is required');
  let id = 0, at = 0;
  async function one(url, method, params, { tries = retries, timeoutMs = waitMs } = {}) {
    let last;
    for (let i = 0; i <= tries; i++) {
      try {
        const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(timeoutMs) });
        // a gateway or rate limiter in front of a node can answer with a web page: said as that, with the status, not as a parse error
        const j = await r.json().catch(() => { throw new Error(`answered ${method} with a web page, not JSON (HTTP ${r.status ?? '?'})`); });
        if (j.error) {
          const e = new Error(`${method}: ${j.error.message}`); e.rpc = j.error;
          if (j.error.code === 3 || OWN.test(j.error.message || '')) { e.own = true; throw e; }
          if (![-32005, 429].includes(j.error.code)) throw e;             // (not busy: another endpoint may know better; this one is not asked again)
          last = e;
        } else return j.result;
      } catch (e) { if (e.own || (e.rpc && ![-32005, 429].includes(e.rpc.code))) throw e; last = e; }
      await new Promise((r) => setTimeout(r, 400 * 2 ** i));
    }
    throw last;
  }
  async function call(method, params = []) {
    let last;
    const tried = [];
    for (let k = 0; k < list.length; k++) {
      const i = (at + k) % list.length;
      try { const r = await one(list[i], method, params); at = i; return r; }
      catch (e) { if (e.own) throw e; last = e; tried.push(`${hostOf(list[i])}: ${String((e && e.message) || e).slice(0, 100)}`); }
    }
    // the last endpoint's own error is what is thrown; what each one said goes with it, for a log to name them
    if (last && typeof last === 'object') last.attempts = tried;
    throw last;
  }
  return { call, ask: one, urls: list };
}

export const num = (h) => Number(BigInt(h));

// Sends a signed transaction to every endpoint at once: → its hash as soon as one takes it (or says it already has it); throws once all refuse.
function sendEverywhere(rpc, raw, hash) {
  return new Promise((resolve, reject) => {
    let left = rpc.urls.length, err = null;
    for (const u of rpc.urls) {
      rpc.ask(u, 'eth_sendRawTransaction', [raw], { tries: 0, timeoutMs: 10_000 }).then(() => resolve(hash), (e) => {
        if (/already known/i.test(String((e && e.message) || ''))) return resolve(hash);
        err ||= e;
        if (--left === 0) reject(err);
      });
    }
  });
}
// the secp library signs synchronously only once it is given an HMAC (RFC 6979 nonces)
secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, concatBytes(...m));
const evmTx = makeEvmTx({ secp, keccak256: keccak_256 });

/// The address of a private key.
export function addressOf(priv) {
  const pub = secp.getPublicKey(bytesOf(priv).length === 32 ? bytesOf(priv) : bytesOf(priv), false).slice(1);
  return hexOf(keccak_256(pub).slice(12));
}

/// The tip of the call that keeps an epoch's seed, which must be mined within a few blocks: twice the going rate, from 1 gwei to 5.
export function seedTip(going) {
  const t = 2n * BigInt(going);
  return t < 1_000_000_000n ? 1_000_000_000n : t > 5_000_000_000n ? 5_000_000_000n : t;
}

/// The priority fee to offer: the node's suggestion (eth_maxPriorityFeePerGas), kept within [0.01, 2] gwei, 0.1 gwei if it has none.
export async function suggestedTip(rpc) {
  const t = await rpc.call('eth_maxPriorityFeePerGas').then((x) => BigInt(x), () => 100_000_000n);
  return t < 10_000_000n ? 10_000_000n : t > 2_000_000_000n ? 2_000_000_000n : t;
}

/// Osaka's limit on one transaction's gas (EIP-7825): a transaction whose gas limit is over it is refused.
export const TX_GAS_CAP = 16_777_216;

/// The gas limit of a call the node estimates at `est`: the estimate times `pad`, but no padding past TX_GAS_CAP (an estimate itself over it is
/// left as it is: no lower limit can carry the call).
export function paddedGas(est, pad = 1.25) {
  const e = BigInt(est), padded = BigInt(Math.ceil(Number(e) * pad)), cap = BigInt(TX_GAS_CAP);
  return padded <= cap ? padded : e > cap ? e : cap;
}

/// Signs and sends a call to `to` with `data` from `priv`, waits for its receipt: → the receipt. Its gas limit is the node's estimate times
/// `gasPad` (no padding past TX_GAS_CAP, `paddedGas`), or `gas` as given: for a call whose cost at the block it is estimated on is not its cost
/// at the block it is mined in.
/// `everywhere`: the transaction goes to every endpoint at once, not to the first that answers (a call that must be mined within a few blocks).
/// `nonce` and `baseFee`, when given, were read beforehand (seed.mjs readyTurnCall): the call is then signed and sent with no read first.
/// `giveUpWhenNonceTaken`: for a key another process also sends from (the V1 leader's): when the chain's count for the key passes this call's nonce
/// and none of its hashes has a receipt, another transaction took the nonce and none of these can be mined, so it throws `nonceTaken` at once
/// instead of waiting out the loop below; the caller signs again at the next nonce.
/// `keepPolling`: a read of the receipt that fails (every endpoint, after its retries) is not the end of the wait: the call was sent and may be mined,
/// so the loop looks again, and ends only with a receipt, a revert, `nonceTaken`, or `timedOut` with the hashes (a caller that signed the same call
/// again on a failed read would pay for it twice).
/// `feeCapMultiple`: the fee cap is this many times the base fee, plus the tip (2): a call that must not be stranded by a rise in the base fee asks
/// for more; only the base fee itself is ever paid.
/// `beforeBroadcast({ raw, txHash, nonce, from, to, data, chainId })`: awaited before each broadcast, including replacements.
/// A persistence error must prevent broadcast; a background tending failure stops that tending task.
/// `onStall({ nonce, hashes, secs, readError })`: called each `stallEvery` seconds of waiting, so a call that is not mined is not silent.
export async function send(rpc, priv, to, data, { chainId, gasPad = 1.25, tip = null, wait = true, gas = null, everywhere = false, nonce: atNonce = null, baseFee = null, bumpEvery = 60, maxBumps = 4, giveUpWhenNonceTaken = false, keepPolling = false, feeCapMultiple = 2, onStall = null, stallEvery = 90, tend = false, pollMs = 5000, beforeBroadcast = null, _retries = 0 } = {}) {
  const from = addressOf(priv);
  const [nonce, block, est, suggested] = await Promise.all([
    atNonce ?? rpc.call('eth_getTransactionCount', [from, 'pending']),
    baseFee != null ? { baseFeePerGas: baseFee } : rpc.call('eth_getBlockByNumber', ['latest', false]),
    gas == null ? rpc.call('eth_estimateGas', [{ from, to, data: hexOf(data) }]) : null,
    tip == null ? suggestedTip(rpc) : null,
  ]);
  tip ??= suggested;
  const base = BigInt(block.baseFeePerGas || 0);
  const maxFee = base * BigInt(Math.max(2, Math.floor(feeCapMultiple))) + tip;
  const gasLimit = gas == null ? paddedGas(est, gasPad) : BigInt(gas);
  const sign = (tipNow, maxNow) => evmTx.signEip1559({ chainId, nonce: BigInt(nonce), maxPriorityFeePerGas: tipNow, maxFeePerGas: maxNow, gasLimit, to, value: 0n, data: hexOf(data) }, hexOf(bytesOf(priv)).slice(2));
  const { raw, txHash: signed } = sign(tip, maxFee);
  const checkpoint = async (tx) => { if (beforeBroadcast) await beforeBroadcast({ ...tx, nonce: String(BigInt(nonce)), from, to, data: hexOf(data), chainId: String(BigInt(chainId)) }); };
  await checkpoint({ raw, txHash: signed });
  let txHash;
  try {
    txHash = everywhere && rpc.ask && rpc.urls.length > 1 ? await sendEverywhere(rpc, raw, signed) : await rpc.call('eth_sendRawTransaction', [raw]);
  } catch (e) {
    // with `giveUpWhenNonceTaken`: the node holds another call at this nonce already, with a higher fee, put there by the other process that sends from this key (the V1
    // leader): this call goes at the next nonce, now (the count it reads includes that call), and not as a failure. A call given its nonce is not signed again.
    // (`beforeBroadcast` goes with it, so the call at the next nonce is checkpointed before it is sent as well)
    if (giveUpWhenNonceTaken && /replacement transaction underpriced/i.test(String(e?.message || e)) && atNonce == null && _retries < 3) {
      return send(rpc, priv, to, data, { chainId, gasPad, tip, wait, gas, everywhere, baseFee, bumpEvery, maxBumps, giveUpWhenNonceTaken, keepPolling, feeCapMultiple, onStall, stallEvery, tend, pollMs, beforeBroadcast, _retries: _retries + 1 });
    }
    throw e;
  }
  // `tend`: a call sent without waiting is still looked after, in the background. While the chain's count for the key has not passed its nonce it is sent
  // again at the SAME nonce with a fee 12.5% higher each `bumpEvery` seconds (at most `maxBumps` times), so a call that a rise of the base fee strands is
  // replaced instead of holding up every call sent from the same key after it. It stops when the nonce is used (mined, or taken by another transaction),
  // never throws, and does not keep the process alive. Off by default: the V1 leader tracks its unsent calls by hash and sends them its own way.
  if (!wait && tend) {
    let tipNow = tip, maxNow = maxFee, bumps = 0, sentAt = Date.now();
    (async () => {
      for (;;) {
        await new Promise((r) => { const t = setTimeout(r, pollMs); t.unref?.(); });
        let used = null;
        try { used = BigInt(await rpc.call('eth_getTransactionCount', [from, 'latest'])); } catch { /* looked at again */ }
        if (used != null && used > BigInt(nonce)) return;
        if (bumps >= maxBumps) return;
        if (Date.now() - sentAt < bumpEvery * 1000) continue;
        bumps++; sentAt = Date.now();
        tipNow = tipNow * 1125n / 1000n + 1n;
        maxNow = maxNow * 1125n / 1000n + 1n;
        // (a refusal as already known, or a nonce too low, means an earlier one was mined: the count shows it next)
        const again = sign(tipNow, maxNow);
        await checkpoint(again);
        try { await rpc.call('eth_sendRawTransaction', [again.raw]); } catch { /* looked at again */ }
      }
    })().catch(() => {});
  }
  if (!wait) return { hash: txHash };
  // looked for each second: a block lands (and its payouts follow) as soon as Ethereum includes it. A call not mined within `bumpEvery` seconds is sent
  // again at the SAME nonce with a fee 12.5% higher (the least a node takes as a replacement is 10%), at most `maxBumps` times: only one of them
  // can be mined, so a slow call is never paid twice, and its price follows the market instead of staying where it was set
  const hashes = [txHash];
  let tipNow = tip, maxNow = maxFee, bumps = 0, readError = null, lastHash = txHash, lastRaw = raw, unknownFor = 0;
  const receiptOf = keepPolling ? async (h) => { try { return await rpc.call('eth_getTransactionReceipt', [h]); } catch (e) { readError = e; return null; } } : (h) => rpc.call('eth_getTransactionReceipt', [h]);
  for (let i = 0; i < 360; i++) {
    for (const h of hashes) {
      const r = await receiptOf(h);
      if (r) { if (r.status !== '0x1') throw new Error(`tx ${h} reverted`); return r; }
    }
    await new Promise((r2) => setTimeout(r2, 1000));
    if (onStall && i > 0 && i % stallEvery === 0) { try { onStall({ nonce, hashes: [...hashes], secs: i, readError: readError ? String(readError.message || readError).slice(0, 120) : null }); } catch { /* a log must not end the wait */ } }
    // `giveUpWhenNonceTaken`: another process that sends from this key (the V1 leader) may have put a call of its own at this nonce into the pool with a higher fee,
    // which drops this one from it. Waiting for that call to be mined (a block, and the check below) is the slow way to learn it: when the node has not known the
    // call for 3 looks in a row it is sent again as it was, and a node that answers "replacement transaction underpriced" holds another call at the nonce.
    if (giveUpWhenNonceTaken && i >= 2) {
      let known = true;
      try { known = (await rpc.call('eth_getTransactionByHash', [lastHash])) != null; } catch { known = true; }
      unknownFor = known ? 0 : unknownFor + 1;
      if (unknownFor >= 3) {
        unknownFor = 0;
        try { await rpc.call('eth_sendRawTransaction', [lastRaw]); } catch (e) {
          if (/replacement transaction underpriced/i.test(String(e?.message || e))) {
            // (a receipt may have come meanwhile)
            for (const h of hashes) { let r = null; try { r = await rpc.call('eth_getTransactionReceipt', [h]); } catch { /* looked at again */ } if (r) { if (r.status !== '0x1') throw new Error(`tx ${h} reverted`); return r; } }
            throw Object.assign(new Error(`nonce ${nonce} of ${from} was taken by another transaction (the pool holds another call at it)`), { nonceTaken: true, hashes });
          }
        }
      }
    }
    if (giveUpWhenNonceTaken && i > 0 && i % 5 === 0) {
      const used = await rpc.call('eth_getTransactionCount', [from, 'latest']).then((x) => BigInt(x), () => null);
      if (used != null && used > BigInt(nonce)) {
        let mined = null, unknown = false;
        for (const h of hashes) {
          // (a receipt that could not be read leaves it open whether this call was the one mined: no verdict until it can be)
          try { const r = await rpc.call('eth_getTransactionReceipt', [h]); if (r) { mined = r; break; } } catch (e) { if (!keepPolling) throw e; unknown = true; readError = e; }
        }
        if (mined) { if (mined.status !== '0x1') throw new Error(`tx ${mined.transactionHash} reverted`); return mined; }
        if (!unknown) throw Object.assign(new Error(`nonce ${nonce} of ${from} was taken by another transaction`), { nonceTaken: true, hashes });
      }
    }
    if (i > 0 && i % bumpEvery === 0 && bumps < maxBumps) {
      bumps++;
      tipNow = tipNow * 1125n / 1000n + 1n;
      maxNow = maxNow * 1125n / 1000n + 1n;
      const again = sign(tipNow, maxNow);
      await checkpoint(again);
      // (a refusal as already known, or a nonce too low, means an earlier one was mined: the receipt shows it next)
      try { await rpc.call('eth_sendRawTransaction', [again.raw]); hashes.push(again.txHash); lastHash = again.txHash; lastRaw = again.raw; unknownFor = 0; } catch { /* looked for above */ }
    }
  }
  throw Object.assign(new Error(`tx ${txHash} not mined in time`), { timedOut: true, hashes });
}
