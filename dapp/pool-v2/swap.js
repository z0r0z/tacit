// ETH <-> BTC atomic swaps on pool v2, the person's side. The Bitcoin leg is plain sats in a Taproot lock; the Ethereum leg is a
// SwapEscrow lock (escrow.js). Both orders are those of exits.js, whose inequalities gate every step taken here.
//
//   BTC -> ETH ('b2e')  the person holds t. They lock sats (adaptor-btc-lock.js: provider's key + T, refund to them after `csv`
//                       blocks); the provider locks ETH to T; once that lock is final the person claims it from the swap's gas key,
//                       which publishes t; the provider takes the sats. Way out: the Bitcoin refund.
//   ETH -> BTC ('e2b')  the person holds t. They lock ETH (private, through the pool); the provider locks sats in the joint lock
//                       (btcswap.js); once both are in, the two sign the claim, the provider's half adapted to T; the person
//                       broadcasts it, which publishes t; the provider claims the ETH. Way out: the escrow refund after its deadline.
//
// Nothing of a swap is taken on the provider's word: the Bitcoin lock, the escrow lock and its terms are read from the chains.
// t never leaves this device except inside a transaction this device broadcasts (never to the provider or a relayer).
//
// Every step is derived again from the chains on each pass (`pump`), so a reload or a second device goes on where this one left off.
import { secp, sha256, hmac, bytesToHex, hexToBytes } from '../vendor/tacit-deps.min.js';
import { deriveLock, claimSecret } from '../adaptor-btc-lock.js';
import { jointLock } from '../btcswap.js';
import * as M from '../musig2.js';
import { txToJson, txFromJson, SATS_LOCK_MIN } from '../adaptor-btc-tx.js';
import { pointTerms, escrowLockExit, ethFirstLockExit, claimAllowed, btcClaimReasons, MIN_CSV, ETH_FIRST_MIN_SECS } from './exits.js';
import { STATE, NO_MEMO, finalLockReasons, readLocks, claimedSecret, stateOf, broadcastRaw, gasWeiFor, gasAddress, ESCROW_GAS, TIP_WEI } from './escrow.js';
import { makeSwapStore } from './swap-store.js';
import { ASSET, ETH_UNIT, innerOf } from './model.js';

if (!secp.etc.hmacSha256Sync) secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));

/** The page's limit on one swap (0.25 ETH in pool units). The contracts have no limit. */
/** How long a claim waits for the provider's gas before the person is asked to pay it (seconds). */
const GAS_WAIT_SECS = 120;

export const PAGE_MAX_UNITS = 25_000_000n;
const LOCK_GAS = 4_900_000n; // what a DualMode escrow lock takes (mainnet fork: 4,900,200, the calldata floor), for the price check
export const MAX_CSV = 1008;
// ETH -> BTC: the deadline asked for, above exits.js's least (102,600 s) so the provider still has room when it answers
export const E2B_DEADLINE_SECS = 36 * 3600;
// a claim of the Bitcoin lock that has waited this long unconfirmed is paid for by a child
const BUMP_AFTER_SECS = 1200;
export const confsForSats = (v) => { const n = BigInt(v); return n >= 100_000_000n ? 6 : n >= 10_000_000n ? 3 : n >= 250_000n ? 2 : 1; };

const G = secp.ProjectivePoint.BASE;
const hex = (b) => bytesToHex(b);
const xonly = (priv) => secp.getPublicKey(priv, true).slice(1);
const pubOf = (priv) => secp.getPublicKey(priv, true);
const lower = (x) => String(x ?? '').toLowerCase();
const fail = (m, extra = {}) => { throw Object.assign(new Error(m), extra); };

/**
 * cfg: {
 *   wallet      a pool v2 wallet (wallet.js)          rpc, rpcs   Ethereum: the reader, and every node the claim is checked on and sent to
 *   escrow      SwapEscrow's address                  chainId, pool
 *   btc         makeEsploraBtcChain over the person's own Bitcoin wallet (fastbridge-btc.js)
 *   provider    makeProviderApi(...)                  storage     { getItem, setItem }
 *   market()    -> { num, den } pool units per satoshi, or null            holdings()  -> Set of "txid:vout" never to be spent as sats
 * }
 */
export function makeSwapClient(cfg) {
  const { wallet, rpc, escrow, btc, provider, chainId, pool, market = () => null, holdings = null, maxUnits = PAGE_MAX_UNITS, maxBelowMarketBps = 300, maxTotalBelowMarketBps = 1000, finality = true } = cfg;
  const rpcs = cfg.rpcs?.length ? cfg.rpcs : [rpc];
  const now = cfg.now ?? (() => Math.floor(Date.now() / 1000));
  const secrets = wallet.swapSecrets();
  const store = makeSwapStore({ storage: cfg.storage, key: secrets.recordKey, name: secrets.recordName });
  const prims = btc.prims;
  const esc = lower(escrow);
  const tOf = (rec) => (rec.dir === 'b2e' ? secrets.b2e(hexToBytes(rec.nonce)).t : secrets.e2b(BigInt(rec.refundInner), rec.deadline).t);
  const TOf = (rec) => G.multiply(tOf(rec));
  const gasOf = (rec) => secrets.gasKey(TOf(rec));

  const chainTime = async () => Math.max(now(), Number(BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp)));
  const locksNow = () => readLocks(rpc, esc, cfg.deployBlock ?? 0n);
  const matchesT = (l, T) => { const P = pointTerms(T.toRawBytes(true)); return l.terms.adaptorX === P.adaptorX && l.terms.adaptorOdd === P.adaptorOdd && l.terms.hashlock === 0n; };

  // ── quoting ──
  function checkQuote(q, dir) {
    if (!q || q.dir !== dir || String(q.chainId) !== String(chainId) || lower(q.escrow) !== esc) fail('The provider quoted another chain, direction or escrow. Nothing was sent.');
    const sats = BigInt(q.sats), units = BigInt(q.units), csv = Number(q.csvBlocks);
    if (!(sats > 0n) || !(units > 0n)) fail('The provider quoted no amount. Nothing was sent.');
    // the Bitcoin lock is never made for less, so neither side locks anything for a swap under it
    if (sats < BigInt(SATS_LOCK_MIN)) fail(`A swap is for at least ${SATS_LOCK_MIN.toLocaleString('en-US')} sats, and this one is for ${sats.toLocaleString('en-US')}. Nothing was sent.`, { tooSmall: true });
    if (units > maxUnits) fail(`One swap is at most ${Number(maxUnits) / 1e8} ETH. Nothing was sent.`, { tooLarge: true });
    if (!Number.isInteger(csv) || csv < MIN_CSV || csv > MAX_CSV) fail('The provider asks a Bitcoin timelock outside what this page takes. Nothing was sent.');
    if (!(Number(q.expiresAt) > now())) fail('That quote has run out. Ask again.', { requote: true });
    const m = market();
    if (!m) fail('The market price could not be read, so this quote cannot be checked. Nothing was sent.');
    const rate = Number(units) / Number(sats), mkt = Number(m.num) / Number(m.den);
    const vsMarketBps = Math.round((dir === 'b2e' ? rate / mkt - 1 : mkt / rate - 1) * 10000);
    // a swap carries gas and a Bitcoin fee whatever its size: the price may be short of the market by those, as this page reads them
    // itself, and by the provider's margin, and never by more than the total limit
    const value = dir === 'b2e' ? Number(sats) * mkt : Number(units);
    const costBps = Math.ceil((Number(q.costUnits ?? 0) / value) * 10000) || 0;
    const allowed = Math.min(maxTotalBelowMarketBps, maxBelowMarketBps + Math.max(0, costBps));
    return { ...q, sats, units, csvBlocks: csv, market: mkt, vsMarketBps, blocked: vsMarketBps < -allowed ? `the provider's price is ${(-vsMarketBps / 100).toFixed(1)}% under the market` : null };
  }
  /** What a swap costs whoever fills it, in pool units, from this page's own reads of gas and Bitcoin fees. */
  async function costUnitsOf(dir) {
    const m = market();
    const [block, feeRate] = await Promise.all([rpc('eth_getBlockByNumber', ['latest', false]), btc.feeRate()]);
    const price = 2n * BigInt(block.baseFeePerGas ?? 0) + TIP_WEI;
    const gas = dir === 'b2e' ? LOCK_GAS + ESCROW_GAS : ESCROW_GAS / 2n;
    return String((gas * price) / ETH_UNIT + BigInt(Math.ceil((dir === 'b2e' ? 120 : 160) * feeRate * (m ? Number(m.num) / Number(m.den) : 0))));
  }
  async function quote({ dir, sats = null, units = null }) {
    if (units != null && BigInt(units) > maxUnits) fail(`One swap is at most ${Number(maxUnits) / 1e8} ETH.`, { tooLarge: true });
    const q = await provider.quote({ dir, ...(sats != null ? { sats: String(sats) } : { units: String(units) }) });
    const c = checkQuote({ ...q, costUnits: await costUnitsOf(dir) }, dir);
    if ((sats != null && c.sats !== BigInt(sats)) || (units != null && c.units !== BigInt(units))) fail('The provider quoted another amount than asked. Nothing was sent.');
    return c;
  }

  /** A claim or refund whose note could not be made is owed to it: shielded again from the gas key, or said to need gas. */
  async function settle(rec, lock) {
    try { await wallet.escrowSettle({ escrow: esc, lock, priv: gasOf(rec).priv, rpcs }); } catch (e) {
      if (e.needGas) return step(rec, 'need-gas', { needGas: { address: e.address, wei: String(e.need) } });
    }
    return step(rec, 'settling');
  }

  // ── Bitcoin reads ──
  const outpointOf = async (txid, vout) => {
    const tx = await btc.fetchTx(txid);
    if (!tx) return null;
    const out = tx.vout?.[vout];
    if (!out) return null;
    const st = await btc.status(txid);
    return { txid, vout, value: out.value, spk: out.scriptpubkey, confs: st.confirmations, height: st.height, spentBy: await btc.outspend(txid, vout) };
  };
  const send = (h) => btc.broadcast({ commitHex: null, revealHex: h });
  const quiet = (p) => Promise.resolve(p).catch(() => null);

  const b2eLock = (rec) => {
    const { t, refundPriv } = secrets.b2e(hexToBytes(rec.nonce));
    return { t, refundPriv, lock: deriveLock({ prims, claimerPub: rec.claimerPub, T: G.multiply(t), lockerXonly: xonly(refundPriv), csvBlocks: rec.csv }) };
  };

  // ── BTC -> ETH: start ──
  async function startB2e(q) {
    q = checkQuote(q, 'b2e');
    if (q.blocked) fail(`${q.blocked}. Nothing was sent.`);
    await wallet.sync();
    const nonce = crypto.getRandomValues(new Uint8Array(16));
    const { t, refundPriv } = secrets.b2e(nonce);
    const T = G.multiply(t);
    pointTerms(T.toRawBytes(true));
    const lock = deriveLock({ prims, claimerPub: q.claimerPub, T, lockerXonly: xonly(refundPriv), csvBlocks: q.csvBlocks });
    const [{ coins }, held, feeRate] = await Promise.all([btc.satsCoins(), holdings ? holdings() : new Set(), btc.feeRate()]);
    const usable = coins.filter((c) => !held.has(`${c.txid}:${c.vout}`));
    let pair = null, err = null;
    const hintFor = (first) => secrets.sealHint({ nonce, claimerPub: hexToBytes(q.claimerPub), csvBlocks: q.csvBlocks, units: q.units }, `${first.txid}:${first.vout}`);
    for (let n = 1; n <= usable.length && !pair; n++) {
      try { pair = btc.tx.lockSats({ lock, amount: q.sats, hint: hintFor(usable[0]), coins: usable.slice(0, n), feeRate }); } catch (e) { err = e; }
    }
    if (!pair) throw err ?? new Error('There are no confirmed sats to lock.');
    const inner = wallet.reserveInner();
    const id = `b:${pair.revealTxid}`;
    // on the device before the sats leave it
    let rec = await store.put(id, {
      dir: 'b2e', at: now(), nonce: hex(nonce), claimerPub: q.claimerPub, csv: q.csvBlocks, sats: String(q.sats), units: String(q.units),
      claimInner: String(inner.inner), quoteId: q.quoteId, txid: pair.revealTxid, lockHex: pair.revealHex,
    });
    try { await send(pair.revealHex); } catch (e) {
      if (!e.unsure) { await store.del(id); wallet.releaseDeposit(inner.deposit); }
      throw e;
    }
    await quiet(post(rec));
    return { id };
  }

  async function post(rec) {
    const T = TOf(rec).toRawBytes(true);
    const body = rec.dir === 'b2e'
      ? {
        dir: 'b2e', quoteId: rec.quoteId, txid: rec.txid, vout: 0, T: hex(T), lockerXonly: hex(xonly(secrets.b2e(hexToBytes(rec.nonce)).refundPriv)),
        claimInner: rec.claimInner, claimFallback: gasOf(rec).address,
      }
      : { dir: 'e2b', quoteId: rec.quoteId, lockId: rec.lockId, holderPub: hex(pubOf(secrets.e2b(BigInt(rec.refundInner), rec.deadline).musigPriv)) };
    await provider.open(body);
    await store.put(rec.id, { posted: true });
  }

  // ── ETH -> BTC: start ──
  async function startE2b(q, { maxFee, self } = {}) {
    q = checkQuote(q, 'e2b');
    if (q.blocked) fail(`${q.blocked}. Nothing was sent.`);
    await wallet.sync();
    const reserved = wallet.reserveInner();
    const deadline = (await chainTime()) + E2B_DEADLINE_SECS;
    const { t } = secrets.e2b(reserved.inner, deadline);
    const T = G.multiply(t);
    const gas = secrets.gasKey(T);
    const { exitData } = ethFirstLockExit({
      nowSecs: now(), asset: ASSET.ETH, units: q.units, T: T.toRawBytes(true), deadline,
      claimInner: BigInt(q.claimInner), claimMemoHash: NO_MEMO, claimFallback: q.claimFallback,
      refundInner: reserved.inner, refundMemoHash: NO_MEMO, refundFallback: gas.address, pool, escrow: esc,
    });
    const id = `e:${T.toAffine().x.toString(16)}`;
    await store.put(id, {
      dir: 'e2b', at: now(), refundInner: String(reserved.inner), deadline, units: String(q.units), sats: String(q.sats), quoteId: q.quoteId,
      providerPub: q.providerPub, refundXonly: q.refundXonly, csv: q.csvBlocks, dest: btc.address,
    });
    try {
      const sent = await wallet.escrowLock({ escrow: esc, asset: ASSET.ETH, units: q.units, exitData, maxFee, self });
      // from the person's own account: the caller sends `call`
      if (sent.self) return { id, ...sent };
      return { id, settled: sent.settled, fee: sent.fee };
    } catch (e) {
      // surely never left: the record goes. Otherwise it stays, and the chain says whether the lock landed
      if (e.cancelled || e.unsent || e.offRoute || e.rejected || e.journalBlocked || e.paymentSettling || e.missingPaymentInputs) { await store.del(id); wallet.releaseDeposit(reserved.deposit); }
      throw e;
    }
  }

  // ── passes ──
  const view = async (rec, patch) => store.put(rec.id, patch);
  const step = (rec, status, extra = {}) => view(rec, { status, note: null, needGas: null, ...extra });

  // The escrow lock of a swap: the one carrying T whose terms are what was agreed (of several, the one open longest)
  async function findLock(rec, locks) {
    const T = TOf(rec);
    for (const l of [...locks].sort((a, b) => b.terms.deadline - a.terms.deadline)) {
      if (!matchesT(l, T) || l.terms.asset !== ASSET.ETH || l.terms.units !== BigInt(rec.units)) continue;
      if (rec.dir === 'b2e') {
        if (l.terms.claimMemoHash !== NO_MEMO || lower(l.terms.claimFallback) !== gasAddress(secrets.gasKey(T).priv)) continue;
        // a recovered record may not know its claim note yet: any numbered deposit of this wallet is one
        if ((BigInt(rec.claimInner) !== 0n && l.terms.claimInner !== BigInt(rec.claimInner)) || !(await wallet.ownsInner(l.terms.claimInner))) continue;
      } else if (l.terms.refundInner !== BigInt(rec.refundInner) || l.terms.deadline !== rec.deadline || l.terms.refundMemoHash !== NO_MEMO) continue;
      return l;
    }
    return null;
  }

  // sends (or re-sends) an escrow claim from the swap's gas key; `rec.claim` holds the last one signed
  async function sendClaim(rec, lock, gas) {
    const prior = rec.claim ?? null;
    const nonce = Number(await rpc('eth_getTransactionCount', [gas.address, 'latest']));
    const waiting = prior && prior.nonce === nonce;
    if (waiting && now() - prior.at < 45) return quiet(broadcastRaw(rpcs, prior.raw));
    try {
      await wallet.escrowClaim({
        escrow: esc, lock, t: tOf(rec), priv: gas.priv, rpcs, prior,
        beforeSend: async (sent) => { rec = await store.put(rec.id, { claim: { ...sent, at: now() }, revealed: true }); },
      });
    } catch (e) {
      // the one already out stands; a replacement the key cannot pay for is not one
      if (waiting) return quiet(broadcastRaw(rpcs, prior.raw));
      throw e;
    }
  }

  async function pumpB2e(rec, locks) {
    const { lock: btcLock, refundPriv } = b2eLock(rec);
    let out = await outpointOf(rec.txid, 0);
    if (!out) {
      if (rec.lockHex) await quiet(send(rec.lockHex));
      return step(rec, 'locking');
    }
    if (out.spk !== hex(btcLock.spk)) return step(rec, 'stuck', { note: 'The Bitcoin output is not the lock of this swap.' });
    const lock = await findLock(rec, locks);
    const state = lock ? await stateOf(rpc, esc, lock.lockId) : STATE.None;
    const claimed = lock && state !== STATE.Locked ? (await claimedSecret(rpc, esc, lock.lockId, lock.block)) != null : false;
    if (lock) rec = await view(rec, { lockId: lock.lockId, deadline: lock.terms.deadline });
    if (claimed) {
      if (state === STATE.ClaimOwed) {
        return settle(rec, lock);
      }
      // over once the claim is in a final block; until then it is watched, and sent again should a reorganisation drop it
      const fin = finality ? (await rpc('eth_getBlockByNumber', ['finalized', false])).number : 'latest';
      return step(rec, (await stateOf(rpc, esc, lock.lockId, fin)) === STATE.Done ? 'done' : 'claimed');
    }
    // a refund of the sats of our own
    if (out.spentBy) {
      const st = await btc.status(out.spentBy);
      if (rec.refund?.txid === out.spentBy) return step(rec, st.confirmations >= 2 ? 'refunded' : 'refunding');
      // spent by someone else: the provider's claim, which needs t, or our refund made on another device
      return step(rec, state === STATE.Locked ? 'taken' : st.confirmations >= 2 ? 'refunded' : 'refunding');
    }
    const t = await chainTime();
    // a lock that was claimed by us and not mined yet: t is out, so it is pushed for as long as the escrow takes it
    const open = lock && state === STATE.Locked && t <= lock.terms.deadline;
    if (open && (rec.revealed || claimAllowed({ deadline: lock.terms.deadline, nowSecs: t }))) {
      if (!rec.revealed) {
        const why = finality ? await finalLockReasons(rpcs, esc, lock) : [];
        if (why.length) return step(rec, 'eth-locked', { note: why[0] });
      }
      const gas = gasOf(rec);
      try { await sendClaim(rec, lock, gas); } catch (e) {
        if (!e.needGas) throw e;
        // the provider puts the gas there after its lock, in a transaction of its own: give it time before the person is asked to pay
        // for it (not when the deadline is near, where the claim cannot wait)
        const since = rec.gasWait ?? now();
        if (now() - since < GAS_WAIT_SECS && lock.terms.deadline - t > 2 * GAS_WAIT_SECS) return step(rec, 'eth-locked', { gasWait: since, note: 'waiting for the provider’s gas' });
        return step(rec, 'need-gas', { gasWait: since, needGas: { address: e.address, wei: String(e.need) } });
      }
      return step(rec, 'claiming');
    }
    const tip = await btc.tip();
    if (out.height && tip >= out.height + rec.csv - 1) {
      const pair = btc.tx.refundSats({ lockOut: { txid: rec.txid, vout: 0, value: out.value }, lock: btcLock, dLocker: refundPriv, feeRate: await btc.feeRate() });
      await view(rec, { refund: { txid: pair.revealTxid, hex: pair.revealHex } });
      await send(pair.revealHex);
      return step(rec, 'refunding');
    }
    if (!rec.posted || !lock) await quiet(post(rec));
    return step(rec, lock ? (state === STATE.Locked ? 'too-late' : 'returning') : out.confs ? 'waiting-provider' : 'confirming-btc', { refundHeight: out.height ? out.height + rec.csv : null });
  }

  // the claim of the joint lock: our transaction, both halves, the provider's adapted to T
  async function signBtcClaim(rec, out, lockBtc) {
    const { t, musigPriv } = secrets.e2b(BigInt(rec.refundInner), rec.deadline);
    const T = G.multiply(t);
    const feeRate = Math.ceil((await btc.feeRate()) * 1.25);
    // one input, one output to our own address; its fee can be raised afterwards only by a child (bump), since a new one needs both again
    const shape = (value) => ({ version: 2, locktime: 0, inputs: [{ txid: out.txid, vout: out.vout, sequence: 0xfffffffd, witness: [] }], outputs: [{ value, script: prims.p2wpkhScript(prims.wallet.pub) }] });
    const sized = shape(out.value);
    sized.inputs[0].witness = [new Uint8Array(64)];
    const fee = Math.min(prims.feeFor(btc.tx.vsizeOf(sized), feeRate), Math.floor(out.value / 4));
    const tx = shape(out.value - fee);
    const msg = prims.tapSighashKeyPath(tx, 0, [{ value: out.value, script: lockBtc.spk }], 0x00);
    const pk = pubOf(musigPriv);
    const nonce = M.nonceGen({ sk: musigPriv, pk, aggXonly: lockBtc.keys.xonly, msg });
    const a = await provider.nonce(rec.lockId, { tx: txToJson(tx), pubnonce: hex(nonce.pubnonce) });
    const sess = M.session({ keys: lockBtc.keys, pubnonces: [nonce.pubnonce, hexToBytes(a.pubnonce)], msg, T });
    const mine = M.partialSign({ secnonce: nonce.secnonce, sk: musigPriv, sess });
    const b = await provider.sign(rec.lockId, { session: a.session, psig: hex(mine) });
    const theirs = hexToBytes(b.psig);
    if (!M.partialVerify({ psig: theirs, pubnonce: hexToBytes(a.pubnonce), pk: hexToBytes(rec.providerPub), sess })) fail("The provider's signature does not verify. Nothing was sent.");
    const sPre = M.partialAgg({ psigs: [mine, theirs], sess });
    if (!M.preVerify({ sPre, sess })) fail('The pre-signature does not verify. Nothing was sent.');
    const sig = M.adapt({ sPre, t, sess });
    tx.inputs[0].witness = [sig];
    return { tx, txid: prims.txid(tx), hex: hex(prims.serializeTx(tx)), fee: out.value - tx.outputs[0].value };
  }

  async function pumpE2b(rec, locks) {
    const lock = await findLock(rec, locks);
    if (!lock) return step(rec, now() > rec.deadline ? 'not-locked' : 'locking-eth');
    const state = await stateOf(rpc, esc, lock.lockId);
    rec = await view(rec, { lockId: lock.lockId });
    const t = await chainTime();
    const claimOut = rec.btcClaim ? await quiet(btc.status(rec.btcClaim.txid)) : null;
    if (state === STATE.RefundOwed) {
      return settle(rec, lock);
    }
    if (state !== STATE.Locked) {
      const paid = (await claimedSecret(rpc, esc, lock.lockId, lock.block)) != null;
      if (!paid) return step(rec, 'refunded');
      if (claimOut && !claimOut.confirmations) await quiet(send(rec.btcClaim.hex));
      return step(rec, claimOut?.confirmations >= 2 ? 'done' : 'taking-btc');
    }
    let answer = null;
    if (!rec.posted) await quiet(post(rec));
    try { answer = await provider.status(rec.lockId); } catch { /* a provider that is gone: the refund below */ }
    const theirs = answer?.btc ?? rec.btc ?? null;
    // a record rebuilt from the chain may be older than the provider's own: its keys are taken when it has them. They only say which
    // lock to look for: the output found must be that very script
    if (!rec.providerPub && answer?.providerPub) rec = await view(rec, { providerPub: answer.providerPub, refundXonly: answer.refundXonly, csv: answer.csvBlocks });
    let out = null, lockBtc = null;
    if (theirs && rec.providerPub) {
      lockBtc = jointLock({ prims, holderPub: pubOf(secrets.e2b(BigInt(rec.refundInner), rec.deadline).musigPriv), deskPub: hexToBytes(rec.providerPub), deskXonly: hexToBytes(rec.refundXonly), csvBlocks: rec.csv });
      out = await quiet(outpointOf(theirs.txid, theirs.vout));
      // the agreed sats are in no chain, so a rebuilt record has none: it takes a lock that passes the same price limit a quote does
      const agreed = BigInt(rec.sats);
      if (out && (out.spk !== hex(lockBtc.spk) || (agreed > 0n && BigInt(out.value) !== agreed))) return step(rec, 'eth-locked', { note: "The provider's Bitcoin lock is not the one agreed. Your ETH returns after the deadline." });
      if (out && agreed === 0n) {
        const m = market(), units = Number(rec.units);
        const allowed = Math.min(maxTotalBelowMarketBps, maxBelowMarketBps + Math.ceil((Number(await costUnitsOf('e2b')) / units) * 10000));
        if (!m || !(out.value * Number(m.num) / Number(m.den) >= units * (1 - allowed / 10000))) return step(rec, 'eth-locked', { note: "The provider's Bitcoin lock is under the market price. Your ETH returns after the deadline." });
        rec = await view(rec, { sats: String(out.value) });
      }
      if (out) rec = await view(rec, { btc: { txid: theirs.txid, vout: theirs.vout } });
    }
    if (rec.btcClaim) {
      // t is out: the claim is pushed until a block has it, and paid for by a child when it waits
      if (claimOut?.confirmations) return step(rec, claimOut.confirmations >= 2 ? 'done' : 'taking-btc');
      if (!out?.spentBy || out.spentBy === rec.btcClaim.txid) {
        await quiet(send(rec.btcClaim.hex));
        if (now() - rec.btcClaim.at > BUMP_AFTER_SECS) await quiet(bump(rec));
        return step(rec, 'taking-btc');
      }
    }
    if (t > rec.deadline) {
      const gas = gasOf(rec);
      try { await wallet.escrowRefund({ escrow: esc, lock, priv: gas.priv, rpcs }); } catch (e) {
        if (!e.needGas) throw e;
        await quiet(provider.refund?.(rec.lockId));
        return step(rec, 'need-gas', { needGas: { address: e.address, wei: String(e.need) } });
      }
      return step(rec, 'refunding');
    }
    if (!out) return step(rec, 'waiting-provider', { note: answer?.why ?? null });
    if (out.spentBy) return step(rec, 'eth-locked', { note: 'The provider took its Bitcoin back. Your ETH returns after the deadline.' });
    if (out.confs < confsForSats(rec.sats)) return step(rec, 'confirming-btc');
    const why = btcClaimReasons({ deadline: rec.deadline, btc: { lockHeight: out.height, csvBlocks: rec.csv, tipHeight: await btc.tip(), confs: out.confs }, nowSecs: t });
    if (why.length) return step(rec, 'eth-locked', { note: `Not claiming: ${why[0]}.` });
    let claim;
    try { claim = await signBtcClaim(rec, out, lockBtc); } catch (e) { return step(rec, 'matched', { note: String(e.message) }); }
    // on the device before it is sent: from here t counts as public
    rec = await view(rec, { btcClaim: { txid: claim.txid, hex: claim.hex, fee: claim.fee, at: now() } });
    await quiet(send(claim.hex));
    return step(rec, 'taking-btc');
  }

  // CPFP: the claim pays our own address, so a child of that output raises what a miner gets for the two
  async function bump(rec) {
    const tx = await btc.fetchTx(rec.btcClaim.txid);
    if (!tx || tx.status?.confirmed) return;
    const rate = await btc.nextFeeRate();
    const fee = Math.ceil(rate * (111 + btc.tx.childVsize())) - rec.btcClaim.fee;
    if (!(fee > 0)) return;
    const child = btc.tx.childSats({ coin: { txid: rec.btcClaim.txid, vout: 0, value: tx.vout[0].value }, fee });
    await send(child.revealHex);
  }

  const DONE = new Set(['done', 'refunded']);
  let running = null;
  async function pass() {
    await wallet.sync();
    const locks = await locksNow();
    for (const rec of await store.all()) {
      if (DONE.has(rec.status)) continue;
      try { await (rec.dir === 'b2e' ? pumpB2e(rec, locks) : pumpE2b(rec, locks)); } catch (e) { await store.put(rec.id, { error: String(e.message || e).slice(0, 300) }); continue; }
      await store.put(rec.id, { error: null });
    }
    return store.all();
  }
  // one pass at a time, in this tab and across tabs: two would sign two claims or two refunds
  const pump = () => (running ||= (globalThis.navigator?.locks
    ? globalThis.navigator.locks.request(`${secrets.recordName}:pump`, { ifAvailable: true }, (l) => (l ? pass() : store.all()))
    : pass()).finally(() => { running = null; }));

  // ── recovery from the key alone ──
  async function recover() {
    await wallet.sync();
    const have = await store.all();
    const known = new Set(have.map((r) => r.id));
    let found = 0;
    // BTC -> ETH: our own lock transactions carry what is needed to rebuild them
    for (const tx of await btc.history(btc.address, 40)) {
      const first = tx.vin?.[0];
      if (!first || known.has(`b:${tx.txid}`)) continue;
      for (const o of tx.vout ?? []) {
        if (!String(o.scriptpubkey).startsWith('6a43')) continue;
        const h = secrets.openHint(hexToBytes(o.scriptpubkey), `${first.txid}:${first.vout}`);
        if (!h) continue;
        const rec = { dir: 'b2e', nonce: hex(h.nonce), claimerPub: hex(h.claimerPub), csv: h.csvBlocks, units: String(h.units), txid: tx.txid, sats: String(tx.vout[0].value), at: tx.status?.block_time ?? now(), recovered: true };
        if (tx.vout[0].scriptpubkey !== hex(b2eLock(rec).lock.spk)) continue;
        // the claim note is the one the ETH lock names, checked to be ours when the lock is found
        const l = (await locksNow()).find((x) => matchesT(x, TOf(rec)) && x.terms.units === h.units);
        await store.put(`b:${tx.txid}`, { ...rec, claimInner: l ? String(l.terms.claimInner) : '0', posted: true });
        found++;
      }
    }
    // ETH -> BTC: our own escrow locks refund to our numbered deposits, and t is made from their terms
    for (const l of await wallet.escrowLocks({ escrow: esc })) {
      if (l.side !== 'refund') continue;
      const { t } = secrets.e2b(l.terms.refundInner, l.terms.deadline);
      const T = G.multiply(t);
      const id = `e:${T.toAffine().x.toString(16)}`;
      if (!matchesT(l, T) || known.has(id)) continue;
      const answer = await quiet(provider.status(l.lockId));
      await store.put(id, {
        dir: 'e2b', at: now(), refundInner: String(l.terms.refundInner), deadline: l.terms.deadline, units: String(l.terms.units), lockId: l.lockId, recovered: true, posted: true,
        sats: answer?.sats ?? '0', providerPub: answer?.providerPub ?? null, refundXonly: answer?.refundXonly ?? null, csv: answer?.csvBlocks ?? 0, btc: answer?.btc ?? null, dest: btc.address,
      });
      found++;
    }
    return found;
  }

  /** Gas for a swap's claim or refund, out of the private balance to the swap's gas key (a relayed withdrawal: it names no account). */
  async function fundGas(id) {
    const rec = await store.get(id);
    if (!rec) fail('There is no such swap on this device.');
    const base = BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).baseFeePerGas ?? 0);
    const units = gasWeiFor(2n * base) / ETH_UNIT + 1n;
    return wallet.withdraw({ recipient: gasOf(rec).address, asset: ASSET.ETH, units });
  }

  return { quote, costUnits: costUnitsOf, startB2e, startE2b, pump, recover, fundGas, records: () => store.all(), store, gasAddressOf: (rec) => gasOf(rec).address };
}

/** The provider's HTTP API (fastbridge-lp/v2/server.mjs). `fetchImpl` is the page's own (private-route) fetch where it has one. */
export function makeProviderApi({ base, fetchImpl = (...a) => fetch(...a), timeoutMs = 15000 }) {
  const root = String(base).replace(/\/+$/, '') + '/v2';
  const call = async (path, body) => {
    const r = await fetchImpl(root + path, { ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' }), signal: AbortSignal.timeout(timeoutMs) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) throw Object.assign(new Error(j?.error || `The provider answered ${r.status}`), { status: r.status, rejected: r.status >= 400 && r.status < 500 });
    return j;
  };
  return {
    info: () => call('/info'),
    quote: (b) => call('/quote', b),
    open: (b) => call('/swaps', b),
    status: (id) => call(`/swaps/${encodeURIComponent(id)}`),
    nonce: (id, b) => call(`/swaps/${encodeURIComponent(id)}/nonce`, b),
    sign: (id, b) => call(`/swaps/${encodeURIComponent(id)}/sign`, b),
    refund: (id) => call(`/swaps/${encodeURIComponent(id)}/refund`, {}),
  };
}
