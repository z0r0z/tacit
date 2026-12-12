// Tacit's relayer for pool v2: the sender (worker/src/pool-v2-relay.js says what it is; the API takes the spends and keeps them in REGISTRY_KV).
// One tick: write the relayer's terms (address, contracts, gas price, the assets it takes fees in) for the API to quote from; follow each sent
// spend until it is mined; then take queued spends oldest first: check again (the same checks as the API, with this spend's own gas
// estimate), simulate from the relayer's address, sign, keep the signed bytes, then send. A restart sends the kept bytes again, never a
// second transaction for one job. Nonces: the chain's pending count, or one past the last this relayer signed if that is higher.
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
import { makeEvmTx } from '../dapp/evm-tx.js';
import { makeRateFeed, chainlinkEthBtc, coinbaseEthBtc, krakenEthBtc } from '../dapp/fastbridge-rate.js';
import { hmac, sha256 } from '../dapp/vendor/tacit-deps.min.js';
import {
  jobKey, jobPrefix, infoKey, nfKey, nonceKey, heldKey, OPEN, HELD_S, DEFAULT_GAS, checkSubmit, revertReason, RelayError, jobPutOpts, simCall, hasCode,
} from '../worker/src/pool-v2-relay.js';

const GAS_HEADROOM_BPS = 12_000n; // gas limit = estimate x 1.2
const STUCK_MS = 3 * 60e3;        // a sent spend not mined after this is broadcast again (the same bytes)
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
  kv, chainId, contracts, assets, rates = {}, rateRefreshMs = 30e3, priv, rpc, secp, keccak256, venues = [],
  gas = DEFAULT_GAS, quoteMarginBps = 12_500, acceptMarginBps = 10_000, quoteTtlMs = 10 * 60e3, tipWei = 1_000_000_000n, maxPerTick = 4,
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
    // what a quote prices gas at: the base fee doubled (room for six full blocks of rise) plus the tip
    const gasPriceWei = 2n * baseFee + prio;
    info = {
      chainId: String(chainId), address, contracts, venues: venues.map((v) => String(v).toLowerCase()), assets: await pricedAssets(), gas,
      quoteMarginBps, acceptMarginBps, quoteTtlMs, gasPriceWei: String(gasPriceWei), baseFee: String(baseFee), tip: String(prio),
      // ready while it can pay for a pool spend at that price (a simulation at those fees needs the balance too)
      balanceWei: String(balance), ready: balance > 0n && balance >= BigInt(gas.pool ?? DEFAULT_GAS.pool) * gasPriceWei && gasPriceWei <= maxGasPriceWei, at: now(),
    };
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
    await put(rec);
    if (state !== 'landed') await release(rec); // a landed spend's nullifiers are spent on chain: holding them is harmless and they expire
    log(`pool-v2 relay: ${rec.id.slice(0, 12)} ${state}${extra.error ? `: ${extra.error}` : ''}`);
    return rec;
  }

  // a signed or sent spend: mined yet? else broadcast its bytes again when it has waited too long (or was never sent)
  async function follow(rec) {
    const r = await rpc('eth_getTransactionReceipt', [rec.txHash]);
    if (r) return settle(rec, r.status === '0x1' ? 'landed' : 'failed', { block: Number(big(r.blockNumber)), gasUsed: String(big(r.gasUsed)), ...(r.status === '0x1' ? {} : { error: 'reverted on chain', reverted: true }) });
    if (rec.state === 'sent' && rec.nonce != null && big(await rpc('eth_getTransactionCount', [address, 'latest'])) > BigInt(rec.nonce)
      && !(await rpc('eth_getTransactionByHash', [rec.txHash]))) {
      // its nonce is used and the chain does not know it (had it been mined after the receipt read, the hash would be known): another
      // transaction of this key took the nonce, so this one can never land
      return settle(rec, 'failed', { error: 'another transaction of the relayer took its nonce' });
    }
    if (rec.state === 'signed' || now() - (rec.sentAt || 0) > STUCK_MS) {
      try {
        await rpc('eth_sendRawTransaction', [rec.raw]);
      } catch (e) {
        const msg = String(e?.message || e);
        // the node already has it, or it was mined and this read raced the receipt: both settle on a later tick
        if (!/known|already|nonce too low/i.test(msg)) {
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
    return rec;
  }

  async function nextNonce() {
    const chainNonce = big(await rpc('eth_getTransactionCount', [address, 'pending']));
    const kept = BigInt((await kv.get(nonceKey(chainId))) || '0');
    return chainNonce > kept ? chainNonce : kept;
  }

  async function sendOne(rec, busyNfs) {
    if ((rec.nfs || []).some((nf) => busyNfs.has(nf))) return rec; // another open spend of the same note goes first
    for (const nf of rec.nfs || []) {
      if (await kv.get(heldKey(chainId, nf))) return settle(rec, 'refused', { error: 'a spend of this note failed on chain: this relayer does not send it again' });
    }
    let job;
    try {
      const body = { chainId: rec.chainId, to: rec.to, data: rec.data };
      checkSubmit(info, body); // the checks that need no chain read, before any is made
      const est = big(await rpc('eth_estimateGas', [simCall(info, rec)]));
      job = checkSubmit(info, body, { gas: est });
      job.gasLimit = (est * GAS_HEADROOM_BPS + 9_999n) / 10_000n;
      // right before it is signed: an ETH exit's recipient still has no code, and the transaction as it will be signed (fees, gas limit) succeeds
      for (const a of job.plain) if (hasCode(await rpc('eth_getCode', [a, 'latest']))) throw new RelayError(400, 'this relayer pays ETH out only to an account without code');
      await rpc('eth_call', [simCall(info, rec, job.gasLimit), 'latest']);
    } catch (e) {
      if (e instanceof RelayError) return settle(rec, 'refused', { error: e.message, ...(e.needFee ? { needFee: e.needFee } : {}) });
      if (e?.revert || /revert/i.test(String(e?.message))) return settle(rec, 'refused', { error: `it would fail now: ${revertReason(e)}` });
      throw e; // the chain could not be read: try again next tick
    }
    const nonce = await nextNonce();
    const tx = {
      chainId: BigInt(chainId), nonce, maxPriorityFeePerGas: BigInt(info.tip), maxFeePerGas: BigInt(info.gasPriceWei),
      gasLimit: job.gasLimit, to: rec.to, value: 0n, data: rec.data,
    };
    const { raw, txHash } = signer.signEip1559(tx, priv.replace(/^0x/, ''));
    // kept before it is sent: a restart sends these same bytes
    Object.assign(rec, { state: 'signed', raw, txHash, nonce: String(nonce), signedAt: now() });
    await put(rec);
    await kv.put(nonceKey(chainId), String(nonce + 1n));
    for (const nf of rec.nfs || []) busyNfs.add(nf);
    return follow(rec);
  }

  async function tick() {
    await terms();
    const open = await jobs();
    const busyNfs = new Set();
    let unsent = false;
    for (const rec of open.filter((r) => r.state !== 'queued')) {
      // its note is busy while it is still open (one settled here frees it, or holds it as reverted, for the queued ones below)
      let still = true;
      try { const r = await follow(rec); still = OPEN.has(r.state); if (r.state === 'signed') unsent = true; } catch (e) { unsent = true; log(`pool-v2 relay: following ${rec.id.slice(0, 12)}: ${String(e?.message || e).slice(0, 160)}`); }
      if (still) for (const nf of rec.nfs || []) busyNfs.add(nf);
    }
    let sent = 0;
    // nothing new is signed while one the node has not taken waits: a later nonce would sit behind its gap
    for (const rec of unsent ? [] : open.filter((r) => r.state === 'queued')) {
      if (sent >= maxPerTick) break;
      try {
        const r = await sendOne(rec, busyNfs);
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
