// Tacit's relayer for pool v2: the sender (worker/src/pool-v2-relay.js says what it is; the API takes the spends and keeps them in REGISTRY_KV).
// One tick: write the relayer's terms (address, contracts, gas prices, the assets it takes fees in) for the API to quote from; follow each sent
// spend until it is mined; then take queued spends oldest first: check again (the same checks as the API, with this spend's own gas
// estimate), simulate from the relayer's address, sign, keep the signed bytes, then send. A restart sends the kept bytes again, never a
// second transaction for one job. Nonces: the chain's pending count, or one past the last this relayer signed if that is higher.
//
// A spend is signed with maxFeePerGas = min(2 x base fee + tip, its fee in wei / its gas limit) (worker/src/pool-v2-relay.js says why that
// bounds its cost by its fee). One not mined after STUCK_MS whose price no longer gets it in (the base fee rose past it, or its tip is below
// the node's) is replaced at the same nonce with both fees an eighth higher, within that budget, after the same checks as a first send. When
// the budget allows no replacement and it has waited CANCEL_MS, or when the checks now fail (it would revert, or its ETH recipient has code),
// the nonce is taken by a 0-value transfer to the relayer itself, and the spend is refused once that lands (the wallet quotes and proves
// again). Each signed version's hash is kept, and whichever is mined settles the job. While a sent spend is priced under the base fee, no new
// spend is signed (it would wait behind it). A cancel costs 21,000 gas that no fee pays, at most once per job and at most maxGasPriceWei.
//
// A spend that would revert now, or whose fee no longer covers its gas, is refused (the wallet proves again with a new quote); its
// nullifiers are freed. A spend whose note another open job spends waits for that one. Simulations run at the fees the relayer signs with,
// the last one with the very gas limit it signs, right after an ETH exit's recipient is read again for code. A spend the chain reverts
// costs the relayer its gas and pays no fee: its note is refused for HELD_S (worker/src/pool-v2-relay.js heldKey), so a note costs that once.
//
// Fees in txBTC: a fee is paid in the spent asset, and the wallet binds the quoted fee into its proof, so no price is needed on chain. The
// sender prices a sat in wei from an off-chain BTC/ETH feed (`rates`: the fast-bridge provider's feed, dapp/fastbridge-rate.js, built by
// btcRateFeed with fastbridge-lp's defaults). While the sources disagree, too few answer, or the last good read is stale, the asset is
// left out of the terms: the API quotes no fee in it, and a queued spend in it is refused (the wallet quotes again later).
import { forkOf } from '../dapp/pool-v2/dualmode.js';
import { makeEvmTx } from '../dapp/evm-tx.js';
import { makeRateFeed, chainlinkEthBtc, coinbaseEthBtc, krakenEthBtc } from '../dapp/fastbridge-rate.js';
import { hmac, sha256 } from '../dapp/vendor/tacit-deps.min.js';
import {
  jobKey, jobPrefix, infoKey, nfKey, nonceKey, heldKey, heldAddrKey, OPEN, HELD_S, DEFAULT_GAS, ETH_ASSET, checkSubmit, revertReason, RelayError, jobPutOpts, simCall, hasCode,
  limitFor, pricesOf, simGas, signFees, bumpFees,
} from '../worker/src/pool-v2-relay.js';

const STUCK_MS = 3 * 60e3;        // a sent spend not mined after this is broadcast again, or replaced when its price no longer gets it in
const CANCEL_MS = 10 * 60e3;      // one whose fee allows no replacement is cancelled after this long since it was signed
const CANCEL_GAS = 21_000n;
const SEND_TRIES = 5;             // a spend the node keeps refusing to take is given up
export const ETH_UNIT_WEI = 10n ** 10n; // one pool ETH unit (1e-8 ETH)

/** Wei per unit of an asset whose feed gives { num, den } pool ETH units per unit (a sat: dapp/fastbridge-rate.js rate()), rounded down. */
export const weiPerUnitOf = ({ num, den }) => (BigInt(num) * ETH_UNIT_WEI) / BigInt(den);

/**
 * The BTC/ETH feed the fast-bridge provider prices from (fastbridge-lp/lib/pair.mjs pairFeed, same sources and defaults): Chainlink's
 * ETH / BTC aggregator through `call(to, data)` (an Ethereum MAINNET node: the aggregator lives there) and the Coinbase and Kraken tickers.
 * config: { sources (default all three), minSources (2), maxSpreadBps (100), maxAgeSecs (180) }.
 */
export function btcRateFeed({ config = {}, call, fetchImpl = (...a) => fetch(...a), now, log = () => {} }) {
  const names = config.sources || ['chainlink', 'coinbase', 'kraken'];
  const make = { chainlink: () => chainlinkEthBtc({ call, ...(now ? { now } : {}) }), coinbase: () => coinbaseEthBtc({ fetchImpl }), kraken: () => krakenEthBtc({ fetchImpl }) };
  const bad = names.filter((n) => !make[n]);
  if (bad.length) throw new Error(`pool-v2-relay: rate sources ${bad.join(', ')} unknown (chainlink, coinbase, kraken)`);
  return makeRateFeed({ sources: names.map((n) => make[n]()), ...(now ? { now } : {}), minSources: config.minSources ?? 2, maxSpreadBps: config.maxSpreadBps ?? 100, maxAgeSecs: config.maxAgeSecs ?? 180, log });
}

export function makePoolV2Relay({
  kv, chainId, contracts, assets, rates = {}, rateRefreshMs = 30e3, priv, rpc, secp, keccak256, venues = [], ethAsset = ETH_ASSET,
  gas = DEFAULT_GAS, quoteMarginBps = 12_500, acceptMarginBps = 10_000, quoteTtlMs = 10 * 60e3, tipWei = 1_000_000_000n, maxPerTick = 4,
  stuckMs = STUCK_MS, cancelMs = CANCEL_MS,
  // the tip is the node's suggestion up to maxTipWei (a wallet refuses a quote priced past 2 gwei of tip: dapp/pool-v2/wallet.js MAX_TIP_WEI);
  // past maxGasPriceWei in all the relayer quotes nothing (not ready) until the base fee falls
  maxTipWei = 2_000_000_000n, maxGasPriceWei = 500_000_000_000n,
  log = () => {}, now = () => Date.now(),
}) {
  if (!kv || !chainId || !contracts?.pool || !priv || !rpc || !secp || !keccak256) throw new Error('pool-v2-relay: deps missing');
  // evm-tx.js signs synchronously, which noble's secp256k1 does only with an HMAC to make its nonce from (RFC 6979)
  if (secp.etc && !secp.etc.hmacSha256Sync) secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const pub = secp.getPublicKey(priv.replace(/^0x/, ''), false);
  const address = '0x' + hex(keccak256(pub.subarray(1)).subarray(12));
  const signer = makeEvmTx({ secp, keccak256 });
  const put = async (rec) => { await kv.put(jobKey(chainId, rec.id), JSON.stringify(rec), jobPutOpts(rec, now())); return rec; };
  const big = (h) => BigInt(h);

  let info = null;
  const unpriced = new Set(), askedAt = new Map();
  // the fixed assets, and each priced one while its feed has an agreed, fresh rate
  async function pricedAssets() {
    const out = { ...assets };
    for (const [id, feed] of Object.entries(rates)) {
      delete out[id];
      // the sources are asked at most every rateRefreshMs (the tick is faster); a good read stands for the feed's maxAgeSecs
      if (!(now() - (askedAt.get(id) ?? -Infinity) < rateRefreshMs)) { askedAt.set(id, now()); try { await feed.refresh(); } catch { /* kept: the last good read */ } }
      const r = feed.rate();
      if (r) {
        out[id] = { weiPerUnit: String(weiPerUnitOf(r)), rateAt: feed.current()?.at ?? null };
        if (unpriced.delete(id)) log(`pool-v2 relay: asset ${id} priced again`);
      } else if (!unpriced.has(id)) {
        unpriced.add(id);
        log(`pool-v2 relay: no agreed, fresh BTC/ETH rate: no fee taken in asset ${id} until there is`);
      }
    }
    return out;
  }
  async function terms() {
    const [block, tip] = await Promise.all([rpc('eth_getBlockByNumber', ['latest', false]), rpc('eth_maxPriorityFeePerGas', []).catch(() => null)]);
    const baseFee = big(block.baseFeePerGas ?? '0x0');
    let prio = tip ? big(tip) : tipWei;
    if (prio > maxTipWei) prio = maxTipWei;
    const balance = big(await rpc('eth_getBalance', [address, 'latest']));
    // a quote prices gas at the base fee after three full blocks of rise plus the tip; a spend is sent while its fee pays two; signed at most 2b + t
    const { gasPriceWei, needPriceWei, maxFeeWei } = pricesOf(baseFee, prio);
    info = {
      chainId: String(chainId), address, contracts, venues: venues.map((v) => String(v).toLowerCase()), assets: await pricedAssets(), gas, ethAsset: String(ethAsset),
      quoteMarginBps, acceptMarginBps, quoteTtlMs, gasPriceWei: String(gasPriceWei), needPriceWei: String(needPriceWei), maxFeeWei: String(maxFeeWei),
      baseFee: String(baseFee), tip: String(prio), balanceWei: String(balance), at: now(),
      fork: forkOf(block), // which gas rules the chain runs: quotes, checks and limits price by them
    };
    // ready while it can pay for a two-note pool spend at the most it signs with (a simulation at those fees needs the balance too): a fast
    // one, the costliest of the modes (the packet alone is the same spend less its BLS proof and that check; a relayer for a BLS-only pool
    // asks the same, so one balance rule holds for every pool)
    info.ready = balance > 0n && balance >= BigInt(simGas(info, 'pool', 2, 'fast')) * maxFeeWei && maxFeeWei <= maxGasPriceWei;
    await kv.put(infoKey(chainId), JSON.stringify(info), { expiration: Math.floor(now() / 1e3) + 3600 });
    return info;
  }

  // the open jobs, oldest first: a record's state is in its key's metadata, so a settled one is not read (one kept without it is)
  async function jobs() {
    const out = []; let cursor = null;
    do {
      const page = await kv.list({ prefix: jobPrefix(chainId), cursor });
      cursor = page.list_complete ? null : page.cursor;
      for (const k of page.keys) {
        if (k.metadata?.state && !OPEN.has(k.metadata.state)) continue;
        const r = await kv.get(k.name, 'json');
        if (r && OPEN.has(r.state)) out.push(r);
      }
    } while (cursor);
    return out.sort((a, b) => a.at - b.at);
  }
  const release = async (rec) => { for (const nf of rec.nfs || []) if ((await kv.get(nfKey(chainId, nf))) === rec.id) await kv.delete(nfKey(chainId, nf)); };
  async function settle(rec, state, extra = {}) {
    Object.assign(rec, { state, ...extra, settledAt: now() });
    // reverted on chain: its note is refused from now for HELD_S (kept before the record, so a restart between the two settles it again)
    if (rec.reverted) for (const nf of rec.nfs || []) await kv.put(heldKey(chainId, nf), rec.id, { expiration: Math.floor(now() / 1e3) + HELD_S });
    // and an ETH recipient that holds code now, though the relayer saw none when it checked: it gained code (an EIP-7702 delegation) after, and the
    // payout it refused is what reverted the spend. Only that account is held, not every recipient of a spend that reverted for another reason
    if (rec.reverted) for (const a of rec.plain || []) {
      let code = '0x';
      try { code = await rpc('eth_getCode', [a, 'latest']); } catch { /* unread: not held */ }
      if (hasCode(code)) await kv.put(heldAddrKey(chainId, a), rec.id, { expiration: Math.floor(now() / 1e3) + HELD_S });
    }
    await put(rec);
    if (state !== 'landed') await release(rec); // a landed spend's nullifiers are spent on chain: holding them is harmless and they expire
    log(`pool-v2 relay: ${rec.id.slice(0, 12)} ${state}${extra.error ? `: ${extra.error}` : ''}`);
    return rec;
  }

  // sends the job's latest signed bytes. A node that keeps refusing a job's only version gives the job up (its nonce was never taken); a
  // refused replacement or cancel is sent again next round, as an earlier version may still be mined
  async function broadcast(rec) {
    try {
      await rpc('eth_sendRawTransaction', [rec.raw]);
    } catch (e) {
      const msg = String(e?.message || e);
      // the node already has it, or it was mined and this read raced the receipt: both settle on a later tick
      if (!/known|already|nonce too low/i.test(msg)) {
        if (hashesOf(rec).length > 1) { log(`pool-v2 relay: ${rec.id.slice(0, 12)} version ${hashesOf(rec).length} not taken: ${msg.slice(0, 120)}`); return put(rec); }
        rec.tries = (rec.tries || 0) + 1;
        if (rec.tries >= SEND_TRIES) {
          // never taken, so its nonce is free again: the next spend asks the chain for the count
          await kv.delete(nonceKey(chainId));
          return settle(rec, 'failed', { error: `the node would not take it: ${msg.slice(0, 120)}` });
        }
        return put(rec);
      }
    }
    Object.assign(rec, { state: 'sent', sentAt: now() });
    return put(rec);
  }

  // the checks a spend passes right before any version of it is signed: the same as the API's with its own gas limit, an ETH exit's recipient
  // read again for code, and an eth_call at the gas limit and fees it is signed with. Throws RelayError, or the node's revert.
  async function checkToSign(rec, gasLimit, fees) {
    const job = checkSubmit(info, { chainId: rec.chainId, to: rec.to, data: rec.data }, { gasLimit });
    for (const a of job.plain) if (hasCode(await rpc('eth_getCode', [a, 'latest']))) throw new RelayError(400, 'this relayer pays ETH out only to an account without code');
    await rpc('eth_call', [simCall(info, rec, gasLimit, fees), 'latest']);
    return job;
  }
  const sign = (tx) => signer.signEip1559({ chainId: BigInt(chainId), value: 0n, ...tx }, priv.replace(/^0x/, ''));
  const hashesOf = (rec) => rec.hashes || (rec.txHash ? [rec.txHash] : []);

  // a sent spend whose price no longer gets it in: replaced at its nonce within its budget, or cancelled. Null when it is left to wait.
  async function bump(rec) {
    if (rec.cancel || rec.maxFee == null || rec.budget == null) return null; // a cancel, or a spend signed before replacements, waits
    const next = bumpFees({ maxFee: rec.maxFee, lastTip: rec.tip, baseFee: info.baseFee, tip: info.tip, budget: rec.budget });
    if (!next) return null; // its price still gets it in: it waits, sent again
    let why = null;
    if (next.replace) {
      try {
        await checkToSign(rec, BigInt(rec.gasLimit), next.replace);
      } catch (e) {
        if (!(e instanceof RelayError) && !(e?.revert || /revert/i.test(String(e?.message)))) throw e; // the chain could not be read
        why = e instanceof RelayError ? e.message : `it would fail now: ${revertReason(e)}`;
      }
      if (!why) {
        const { maxFeePerGas, maxPriorityFeePerGas } = next.replace;
        const { raw, txHash } = sign({ nonce: BigInt(rec.nonce), maxPriorityFeePerGas, maxFeePerGas, gasLimit: BigInt(rec.gasLimit), to: rec.to, data: rec.data });
        Object.assign(rec, { raw, txHash, hashes: [...hashesOf(rec), txHash], maxFee: String(maxFeePerGas), tip: String(maxPriorityFeePerGas), bumps: (rec.bumps || 0) + 1, sentAt: 0 });
        await put(rec); // kept before it is sent, as a first send
        log(`pool-v2 relay: ${rec.id.slice(0, 12)} replaced at nonce ${rec.nonce}, ${maxFeePerGas} wei per gas`);
        return broadcast(rec);
      }
    } else if (now() - (rec.signedAt || 0) < cancelMs) {
      return null; // its fee allows no replacement yet: the base fee may fall back
    }
    // cancel: a 0-value transfer to itself at the nonce, with both fees an eighth or more over the last version's
    const c = bumpFees({ maxFee: rec.maxFee, lastTip: rec.tip, baseFee: info.baseFee, tip: info.tip, budget: 0n }).cancel;
    if (c.maxFeePerGas > maxGasPriceWei) return null; // not at any price: it waits
    const { raw, txHash } = sign({ nonce: BigInt(rec.nonce), ...c, gasLimit: CANCEL_GAS, to: address, data: '0x' });
    Object.assign(rec, { raw, txHash, hashes: [...hashesOf(rec), txHash], maxFee: String(c.maxFeePerGas), tip: String(c.maxPriorityFeePerGas), sentAt: 0,
      cancel: { txHash, why: why || 'the gas price rose past what its fee pays' } });
    await put(rec);
    log(`pool-v2 relay: ${rec.id.slice(0, 12)} cancelled at nonce ${rec.nonce}: ${rec.cancel.why}`);
    return broadcast(rec);
  }

  // a signed or sent spend: mined yet (any version of it)? else replaced or cancelled when its price no longer gets it in, or sent again
  async function follow(rec) {
    for (const h of hashesOf(rec)) {
      const r = await rpc('eth_getTransactionReceipt', [h]);
      if (!r) continue;
      const at = { txHash: h, block: Number(big(r.blockNumber)), gasUsed: String(big(r.gasUsed)) };
      if (rec.cancel && h === rec.cancel.txHash) return settle(rec, 'refused', { ...at, error: `cancelled: ${rec.cancel.why}: quote again and prove again` });
      return settle(rec, r.status === '0x1' ? 'landed' : 'failed', { ...at, ...(r.status === '0x1' ? {} : { error: 'reverted on chain', reverted: true }) });
    }
    if (rec.state === 'sent' && rec.nonce != null && big(await rpc('eth_getTransactionCount', [address, 'latest'])) > BigInt(rec.nonce)) {
      let known = false;
      for (const h of hashesOf(rec)) if (await rpc('eth_getTransactionByHash', [h])) { known = true; break; }
      // its nonce is used and the chain knows none of its versions (had one been mined after the receipt reads, its hash would be known):
      // another transaction of this key took the nonce, so this one can never land
      if (!known) return settle(rec, 'failed', { error: 'another transaction of the relayer took its nonce' });
    }
    if (rec.state === 'signed') return broadcast(rec);
    if (now() - (rec.sentAt || 0) > stuckMs) return (await bump(rec)) ?? broadcast(rec);
    return rec;
  }

  // The chain's pending count, or one past the highest nonce of a spend that is still open here (signed or sent, not mined): a node may not count one
  // yet. A nonce of a spend that has settled is not kept: if a landed spend's block is reorganised away and nothing mines it again, the count falls
  // back, and a nonce kept past it would sign every later spend behind a gap nothing fills.
  async function nextNonce(open) {
    let next = big(await rpc('eth_getTransactionCount', [address, 'pending']));
    for (const r of open) if (r.state !== 'queued' && OPEN.has(r.state) && r.nonce != null && BigInt(r.nonce) >= next) next = BigInt(r.nonce) + 1n;
    return next;
  }

  async function sendOne(rec, busyNfs, open) {
    if ((rec.nfs || []).some((nf) => busyNfs.has(nf))) return rec; // another open spend of the same note goes first
    for (const nf of rec.nfs || []) {
      if (await kv.get(heldKey(chainId, nf))) return settle(rec, 'refused', { error: 'a spend of this note failed on chain: this relayer does not send it again' });
    }
    let gasLimit, fees;
    try {
      const shape = checkSubmit(info, { chainId: rec.chainId, to: rec.to, data: rec.data }); // the checks that need no chain read, before any is made
      // its limit from the node's estimate: x 1.2, and for a DualMode spend the margin on execution only (limitFor)
      gasLimit = limitFor(info, shape.kind, shape.outs, shape.mode, { tokens: shape.tokens, bytes: (shape.data.length - 2) / 2, estimate: big(await rpc('eth_estimateGas', [simCall(info, rec)])) });
      // the most it is signed with per gas: 2b + t, and never more than its fee over its gas limit
      const { budgetWei } = checkSubmit(info, { chainId: rec.chainId, to: rec.to, data: rec.data }, { gasLimit });
      fees = { ...signFees(info, budgetWei), budgetWei };
      // right before it is signed: an ETH exit's recipient still has no code, and the transaction as it will be signed (fees, gas limit) succeeds
      await checkToSign(rec, gasLimit, fees);
    } catch (e) {
      if (e instanceof RelayError) return settle(rec, 'refused', { error: e.message, ...(e.needFee ? { needFee: e.needFee } : {}) });
      if (e?.revert || /revert/i.test(String(e?.message))) return settle(rec, 'refused', { error: `it would fail now: ${revertReason(e)}` });
      throw e; // the chain could not be read: try again next tick
    }
    const nonce = await nextNonce(open);
    const { raw, txHash } = sign({ nonce, maxPriorityFeePerGas: fees.maxPriorityFeePerGas, maxFeePerGas: fees.maxFeePerGas, gasLimit, to: rec.to, data: rec.data });
    // kept before it is sent: a restart sends these same bytes
    Object.assign(rec, {
      state: 'signed', raw, txHash, hashes: [txHash], nonce: String(nonce), signedAt: now(),
      gasLimit: String(gasLimit), maxFee: String(fees.maxFeePerGas), tip: String(fees.maxPriorityFeePerGas), budget: String(fees.budgetWei),
    });
    await put(rec);
    await kv.put(nonceKey(chainId), String(nonce + 1n));
    for (const nf of rec.nfs || []) busyNfs.add(nf);
    return broadcast(rec);
  }

  async function tick() {
    await terms();
    const open = await jobs();
    const busyNfs = new Set();
    let unsent = false;
    for (const rec of open.filter((r) => r.state !== 'queued')) {
      // its note is busy while it is still open (one settled here frees it, or holds it as reverted, for the queued ones below)
      let still = true;
      try {
        const r = await follow(rec);
        still = OPEN.has(r.state);
        // one the node has not taken, or one priced under the base fee: a new nonce would wait behind it
        if (r.state === 'signed' || (still && r.maxFee != null && BigInt(r.maxFee) <= big(info.baseFee))) unsent = true;
      } catch (e) { unsent = true; log(`pool-v2 relay: following ${rec.id.slice(0, 12)}: ${String(e?.message || e).slice(0, 160)}`); }
      if (still) for (const nf of rec.nfs || []) busyNfs.add(nf);
    }
    let sent = 0;
    // nothing new is signed while one the node has not taken, or one priced under the base fee, waits: a later nonce would sit behind it
    for (const rec of unsent ? [] : open.filter((r) => r.state === 'queued')) {
      if (sent >= maxPerTick) break;
      try {
        const r = await sendOne(rec, busyNfs, open);
        if (r.state !== 'queued') sent++;
        if (r.state === 'signed') break; // the node did not take it: the next round sends it again first
      } catch (e) { log(`pool-v2 relay: ${rec.id.slice(0, 12)}: ${String(e?.message || e).slice(0, 160)}`); }
    }
    return { address, open: open.length, sent };
  }

  return { address, tick, terms: () => info };
}

/** A JSON-RPC caller over a list of nodes that keeps a revert's message and data (`err.revert`), so a refused spend says why. */
export function makeEthRpc(urls, { timeoutMs = 10e3 } = {}) {
  let id = 0;
  return async (method, params) => {
    let last = null;
    for (const u of urls) {
      let j = null;
      try {
        const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(timeoutMs) });
        j = r.ok ? await r.json() : null;
      } catch (e) { last = e; continue; }
      if (j && 'result' in j) return j.result;
      if (j?.error) {
        const err = Object.assign(new Error(String(j.error.message || 'rpc error')), { data: j.error.data, revert: /revert/i.test(String(j.error.message || '')) });
        // a revert, a refused transaction or a nonce error is the chain's answer, not a node failure: no other node is asked
        if (err.revert || /nonce|known|already|underpriced|insufficient/i.test(err.message)) throw err;
        last = err;
      }
    }
    throw last || new Error('no Ethereum node answered');
  };
}
