// The swap provider on pool v2: quotes, takes swaps, and advances each from what the chains show. ETH it lends sits in its own
// pool v2 balance; sats in its own Bitcoin wallet; an Ethereum account of its own pays gas.
//
//   b2e  their Bitcoin lock is checked and confirmed -> this side locks ETH to T (from its pool balance) -> puts gas at the lock's
//        claim fallback (the swap's gas key) -> their claim publishes t -> this side takes the sats. No claim by the deadline: refund.
//   e2b  their ETH lock is checked -> this side locks sats in the joint lock -> once the ETH lock is final, signs its half of their
//        claim, adapted to T -> their claim publishes t -> this side claims the ETH. No claim in time: takes the sats back.
//
// This process never sees t before it is in a transaction: it offers no way to send a claim for anyone.
// Each step is written down before what it describes is sent; `tick` can be stopped anywhere and run again.
import { secp, sha256, hmac, keccak_256, bytesToHex, hexToBytes } from '../../dapp/vendor/tacit-deps.min.js';
import { deriveLock, claimSecret } from '../../dapp/adaptor-btc-lock.js';
import { jointLock } from '../../dapp/btcswap.js';
import * as M from '../../dapp/musig2.js';
import { txFromJson, SATS_LOCK_MIN } from '../../dapp/adaptor-btc-tx.js';
import { escrowLockExit, btcLockReasons, claimSignReasons, pointTerms, MIN_CSV } from '../../dapp/pool-v2/exits.js';
import { STATE, NO_MEMO, ESCROW_GAS, readLocks, stateOf, lockIdOf, claimedSecret, claimCall, refundCall, settleCall, gasWeiFor, termsToJson, termsFromJson } from '../../dapp/pool-v2/escrow.js';
import { FIRST_TIP_WEI } from './eth.mjs';
import { confsForSats } from '../../dapp/pool-v2/swap.js';
import { ASSET, ETH_UNIT, R } from '../../dapp/pool-v2/model.js';

const te = new TextEncoder();
const G = secp.ProjectivePoint.BASE;
const hex = bytesToHex;
const lower = (x) => String(x ?? '').toLowerCase();
const HEX = (s, n) => typeof s === 'string' && new RegExp(`^[0-9a-f]{${n}}$`).test(s);
const addrOk = (a) => /^0x[0-9a-f]{40}$/.test(a) && !/^0x0{40}$/.test(a);
const no = (error, status = 400) => { throw Object.assign(new Error(error), { status }); };

export const DEFAULTS = Object.freeze({
  spreadBps: 50, minSats: SATS_LOCK_MIN, maxUnits: 25_000_000, maxOpen: 5,
  // csvBlocks: the person's Bitcoin refund (BTC -> ETH). e2bCsvBlocks: this side's (ETH -> BTC), short so it fits under their deadline
  csvBlocks: 144, e2bCsvBlocks: 72, ethWindowSecs: 4 * 3600, quoteSecs: 900, lockWithinSecs: 3 * 3600,
  // lockGas: a DualMode escrow lock with its garnish packet, measured on a mainnet fork (4,900,200: the calldata floor). A BLS-only pool's is about 1.2M
  lockGas: 4_900_000, btcClaimVb: 120, btcLockVb: 160, bumpAfterSecs: 900,
});

/**
 * cfg: { seed (32 bytes), chainId, pool, escrow, wallet (pool v2), eth (makeEthAccount), rpc, btc (makeEsploraBtcChain), stores:
 *        { swaps, quotes, meta }, rate() -> { num, den } units per sat or null, policy, log, alert, now }
 */
const MAX_SESSIONS = 32;

export function makeSwapProvider(cfg) {
  const { seed, chainId, wallet, eth, rpc, btc, stores, rate, log = () => {}, alert = () => {} } = cfg;
  const P = { ...DEFAULTS, ...cfg.policy };
  P.minSats = Math.max(Number(P.minSats) || 0, SATS_LOCK_MIN); // whatever the policy says: a smaller Bitcoin lock is never made (adaptor-btc-tx.js)
  const escrow = lower(cfg.escrow), pool = lower(cfg.pool);
  const now = cfg.now ?? (() => Math.floor(Date.now() / 1000));
  const prims = btc.prims;
  const secret = (label, id) => hmac(sha256, seed, te.encode(`tacit-v2-swap-provider:${label}:${id}`));
  const claimPrivOf = (quoteId) => secret('claim', quoteId); // b2e: the Bitcoin lock's claim key
  const musigPrivOf = (quoteId) => secret('musig', quoteId); // e2b: our half of the joint lock
  const pubOf = (k) => secp.getPublicKey(k, true);
  const myXonly = prims.wallet.pub.slice(1);
  const nonces = new Map(); // signing sessions in memory: a secret nonce is never written down, and is used once

  // the one numbered deposit this provider's escrow sides are paid to (its own notes are not private from anyone anyway)
  let inner = null;
  async function myInner() {
    if (inner != null) return inner;
    const kept = await stores.meta.get('inner');
    await wallet.sync();
    if (kept) return (inner = BigInt(kept.inner));
    const r = wallet.reserveInner();
    await stores.meta.put({ id: 'inner', inner: String(r.inner), deposit: r.deposit });
    return (inner = r.inner);
  }

  const chainTime = async () => Math.max(now(), Number(BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp)));
  const baseFee = async () => BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).baseFeePerGas ?? 0);
  const save = async (s, patch) => { Object.assign(s, patch); await stores.swaps.put(s); return s; };
  const OPEN = (s) => !['done', 'refunded', 'dropped'].includes(s.state);
  const openSwaps = async () => (await stores.swaps.list()).filter(OPEN);

  // ── quoting ──
  async function quote({ dir, sats, units }) {
    const r = rate();
    if (!r) no('no price just now', 503);
    const price = Number(r.num) / Number(r.den); // pool units per sat
    if ((await openSwaps()).length >= P.maxOpen) no('this provider has all the swaps it takes at once', 503);
    const quoteId = hex(crypto.getRandomValues(new Uint8Array(16)));
    const base = await baseFee(), feeRate = await btc.feeRate();
    const q = { id: quoteId, quoteId, dir, chainId: String(chainId), escrow, at: now(), expiresAt: now() + P.quoteSecs, csvBlocks: dir === 'e2b' ? P.e2bCsvBlocks : P.csvBlocks };
    const ethCostUnits = (gas) => (BigInt(gas) * (2n * base + FIRST_TIP_WEI)) / ETH_UNIT;
    if (dir === 'b2e') {
      const s = BigInt(sats ?? no('say how many sats'));
      // our costs: the ETH lock, the gas we put at the claim key, and the Bitcoin transaction that takes their sats
      const gasUnits = ethCostUnits(P.lockGas) + gasWeiFor(base) / ETH_UNIT;
      const net = Math.floor(Number(s - BigInt(Math.ceil(P.btcClaimVb * feeRate))) * price * (1 - P.spreadBps / 10000)) - Number(gasUnits);
      if (s < BigInt(P.minSats) || !(net > 0)) no('too small to be worth its fees');
      if (BigInt(net) > BigInt(P.maxUnits)) no('more than this provider takes in one swap');
      await wallet.sync();
      if (wallet.balance(ASSET.ETH) - (await committedUnits()) < BigInt(net)) no('not enough ETH free just now', 503);
      Object.assign(q, { sats: String(s), units: String(net), claimerPub: hex(pubOf(claimPrivOf(quoteId))) });
    } else if (dir === 'e2b') {
      const u = BigInt(units ?? no('say how many units'));
      if (u > BigInt(P.maxUnits)) no('more than this provider takes in one swap');
      const net = Number(u - ethCostUnits(ESCROW_GAS / 2n)) * (1 - P.spreadBps / 10000) / price - P.btcLockVb * feeRate;
      const s = Math.floor(net);
      if (!(s >= P.minSats)) no('too small to be worth its fees');
      const { coins } = await btc.satsCoins();
      if (coins.reduce((a, c) => a + c.value, 0) < s + 2000) no('not enough sats free just now', 503);
      Object.assign(q, {
        sats: String(s), units: String(u), providerPub: hex(pubOf(musigPrivOf(quoteId))), refundXonly: hex(myXonly),
        claimInner: String(await myInner()), claimFallback: eth.address,
      });
    } else no('a direction is b2e or e2b');
    await stores.quotes.put(q);
    const { id, at, ...out } = q;
    return out;
  }
  const committedUnits = async () => (await openSwaps()).reduce((a, s) => a + (s.dir === 'b2e' && !s.lock ? BigInt(s.units) : 0n), 0n);

  // ── taking a swap ──
  async function open(body) {
    const q = HEX(body?.quoteId, 32) ? await stores.quotes.get(body.quoteId) : null;
    if (!q || q.dir !== body.dir) no('no such quote', 404);
    let s;
    if (q.dir === 'b2e') {
      const { txid, T, lockerXonly, claimInner, claimFallback } = body;
      if (!HEX(txid, 64) || body.vout !== 0 || !HEX(T, 66) || !HEX(lockerXonly, 64) || !/^\d{1,78}$/.test(claimInner) || !addrOk(lower(claimFallback))) no('malformed swap');
      const id = `${txid}-0`;
      const had = await stores.swaps.get(id);
      if (had) return status(had);
      if (!(BigInt(claimInner) > 0n && BigInt(claimInner) < R) || [escrow, pool].includes(lower(claimFallback))) no('that claim note cannot be paid');
      try { pointTerms(T); } catch { no('T is not a point the escrow takes'); }
      s = { id, dir: 'b2e', quoteId: q.quoteId, at: now(), state: 'offered', sats: q.sats, units: q.units, csv: q.csvBlocks, txid, T, lockerXonly, claimInner, claimFallback: lower(claimFallback) };
    } else {
      const { lockId, holderPub } = body;
      if (!/^0x[0-9a-f]{64}$/.test(String(lockId)) || !HEX(holderPub, 66)) no('malformed swap');
      const had = await stores.swaps.get(lockId);
      if (had) return status(had);
      try { secp.ProjectivePoint.fromHex(holderPub).assertValidity(); } catch { no('not a key'); }
      s = { id: lockId, dir: 'e2b', quoteId: q.quoteId, at: now(), state: 'offered', sats: q.sats, units: q.units, csv: q.csvBlocks, holderPub, providerPub: q.providerPub, refundXonly: q.refundXonly, claimInner: q.claimInner };
    }
    if (now() > q.expiresAt) no('that quote has run out', 410);
    if ((await stores.swaps.list()).some((x) => x.quoteId === q.quoteId)) no('that quote is taken', 409);
    if ((await openSwaps()).length >= P.maxOpen) no('this provider has all the swaps it takes at once', 503);
    if (s.dir === 'e2b') {
      // only a lock that is really there, open and on these terms takes up a slot
      const l = await findLock(s);
      if (!l) no('that ETH lock is not there, or not on the terms quoted', 409);
    }
    await stores.swaps.put(s);
    return status(s);
  }

  function status(s) {
    return {
      id: s.id, dir: s.dir, state: s.state, why: s.why ?? null, sats: s.sats, units: s.units,
      ...(s.dir === 'b2e' ? { lockId: s.lock?.lockId ?? null } : { providerPub: s.providerPub, refundXonly: s.refundXonly, csvBlocks: s.csv, btc: s.btc ? { txid: s.btc.txid, vout: 0 } : null }),
    };
  }
  const swapOf = async (id) => (/^[A-Za-z0-9_-]{1,160}$/.test(id) ? await stores.swaps.get(id) : null) ?? no('no such swap', 404);

  // ── reads ──
  async function findLock(s) {
    const locks = await readLocks(rpc, escrow, cfg.deployBlock ?? 0n);
    const l = locks.find((x) => x.lockId === s.id);
    if (!l) return null;
    const t = l.terms;
    const ok = t.asset === ASSET.ETH && t.units === BigInt(s.units) && t.hashlock === 0n && t.claimInner === BigInt(s.claimInner)
      && t.claimMemoHash === NO_MEMO && lower(t.claimFallback) === lower(eth.address);
    if (!ok || (await stateOf(rpc, escrow, l.lockId)) !== STATE.Locked) return null;
    if (!s.T) {
      const x = t.adaptorX.toString(16).padStart(64, '0');
      s.T = (t.adaptorOdd ? '03' : '02') + x;
    }
    s.lock = { lockId: l.lockId, nf0: String(l.nf0), terms: termsToJson(t), block: String(l.block) };
    return l;
  }
  const lockJoint = (s) => jointLock({ prims, holderPub: hexToBytes(s.holderPub), deskPub: hexToBytes(s.providerPub), deskXonly: myXonly, csvBlocks: s.csv });
  const btcState = async (txid, vout = 0) => {
    const st = await btc.status(txid);
    return { confs: st.confirmations, height: st.height, spentBy: await btc.outspend(txid, vout) };
  };
  const send = (h) => btc.broadcast({ commitHex: null, revealHex: h });
  const quiet = (p) => Promise.resolve(p).catch(() => null);
  const terms = (s) => termsFromJson(s.lock.terms);

  // Ethereum calls on the swap's lock, each a step of its own: a revert is tried again on a later pass
  async function ethStep(s, step, data) {
    const key = `${step}-${s.lock.lockId}`;
    const r = await eth.send(key, { to: escrow, data, gas: ESCROW_GAS });
    if (r.state === 'reverted') await eth.forget(key);
    return r;
  }

  // ── b2e ──
  async function pumpB2e(s) {
    const claimPriv = claimPrivOf(s.quoteId);
    const btcLock = deriveLock({ prims, claimerPub: pubOf(claimPriv), T: secp.ProjectivePoint.fromHex(s.T), lockerXonly: hexToBytes(s.lockerXonly), csvBlocks: s.csv });
    if (!s.lock && !s.proving) {
      if (now() - s.at > P.lockWithinSecs) return save(s, { state: 'dropped', why: 'the Bitcoin lock did not confirm in time: nothing was locked here' });
      let seen;
      try { seen = await btc.lockAgreed(s.txid, 0); } catch (e) { return save(s, { why: `waiting for the Bitcoin lock: ${String(e.message).slice(0, 120)}` }); }
      if (seen.scriptpubkey !== hex(btcLock.spk) || BigInt(seen.value) !== BigInt(s.sats) || seen.spent) return save(s, { state: 'dropped', why: 'the Bitcoin output is not the lock quoted' });
      if (seen.thin || seen.confirmations < confsForSats(s.sats)) return save(s, { why: `waiting for ${confsForSats(s.sats)} confirmations` });
      return lockEth(s, { lockHeight: seen.height, csvBlocks: s.csv, tipHeight: seen.height + seen.confirmations - 1, confs: seen.confirmations });
    }
    if (!s.lock?.block) return finishLock(s); // the lock's receipt not read yet
    const state = await stateOf(rpc, escrow, s.lock.lockId);
    if (state === STATE.None) return finishLock(s);
    const t = await claimedSecret(rpc, escrow, s.lock.lockId, BigInt(s.lock.block));
    if (t != null) return takeSats(s, t, btcLock, claimPriv);
    const ended = await chainTime() > terms(s).deadline;
    if (state === STATE.RefundOwed) { await ethStep(s, 'settle', settleCall(BigInt(s.lock.nf0), terms(s))); return save(s, { state: 'refunding' }); }
    if (state === STATE.Done) return save(s, { state: 'refunded' });
    if (ended) { await ethStep(s, 'refund', refundCall(BigInt(s.lock.nf0), terms(s))); return save(s, { state: 'refunding' }); }
    // the gas their claim needs, at the key the lock names; once
    const r = await eth.send(`gas-${s.lock.lockId}`, { to: s.claimFallback, value: BigInt(s.gasWei), gas: 21_000n });
    return save(s, { state: 'locked', why: r.state === 'mined' ? null : 'sending the claim gas' });
  }

  async function lockEth(s, btcNow) {
    const q = await stores.quotes.get(s.quoteId);
    const deadline = (await chainTime()) + P.ethWindowSecs;
    let exit;
    try {
      exit = escrowLockExit({
        btc: btcNow, nowSecs: now(), asset: ASSET.ETH, units: BigInt(q.units), T: hexToBytes(s.T), deadline,
        claimInner: BigInt(s.claimInner), claimMemoHash: NO_MEMO, claimFallback: s.claimFallback,
        refundInner: await myInner(), refundMemoHash: NO_MEMO, refundFallback: eth.address, pool, escrow,
      });
    } catch (e) { return save(s, { state: 'dropped', why: e.message }); }
    let built;
    try { built = await wallet.escrowLock({ escrow, asset: ASSET.ETH, units: BigInt(q.units), exitData: exit.exitData, self: { from: eth.address } }); } catch (e) {
      return save(s, { why: `not locked yet: ${String(e.message).slice(0, 160)}` });
    }
    // proven: written down before it is sent, and only this one is ever sent for this swap (a second could land beside it)
    const nf0 = String(built.tx.nf[0]);
    await save(s, {
      state: 'locking', proving: { to: built.call.to, data: built.call.data }, gasWei: String(gasWeiFor(await baseFee())),
      lock: { lockId: lockIdOf(BigInt(nf0), exit.terms), nf0, terms: termsToJson(exit.terms), block: null },
    });
    return finishLock(s);
  }
  async function finishLock(s) {
    const key = `lock-${s.lock.lockId}`;
    let r;
    try { r = await eth.send(key, { to: s.proving.to, data: s.proving.data }); } catch (e) {
      // it reverts as it stands (its note was spent, or the deadline passed): if the chain has no such lock, nothing was locked
      if ((await stateOf(rpc, escrow, s.lock.lockId)) === STATE.None && now() - s.at > P.lockWithinSecs) return save(s, { state: 'dropped', why: String(e.message).slice(0, 160) });
      return save(s, { why: `not sent: ${String(e.message).slice(0, 160)}` });
    }
    if (r.state === 'reverted') { alert({ level: 'alert', msg: 'an ETH lock reverted', swap: s.id }); return save(s, { state: 'dropped', why: 'the ETH lock reverted: nothing was locked' }); }
    if (r.state !== 'mined') return save(s, { why: 'locking the ETH' });
    s.lock.block = String(r.block);
    return save(s, { state: 'locked', why: null });
  }
  // t is out: take the sats, and raise the fee while no block has it
  async function takeSats(s, t, btcLock, claimPriv) {
    const at = await btcState(s.txid);
    if (s.take) {
      const st = await btc.status(s.take.txid);
      if (st.confirmations >= 2) return save(s, { state: 'done', why: null });
      if (st.confirmations >= 1) return save(s, { state: 'taking' });
      if (at.spentBy && at.spentBy !== s.take.txid && !s.takes.includes(at.spentBy)) { alert({ level: 'alert', msg: 'the sats of a claimed swap were spent by another transaction', swap: s.id }); return save(s, { state: 'dropped', why: 'their refund was mined first' }); }
    } else if (at.spentBy) { alert({ level: 'alert', msg: 'the sats of a claimed swap were already spent', swap: s.id }); return save(s, { state: 'dropped', why: 'their refund was mined first' }); }
    if (!s.take || now() - s.take.at >= P.bumpAfterSecs) {
      const tx = await btc.fetchTx(s.txid);
      const sk = claimSecret({ dClaimer: claimPriv, t, lock: btcLock });
      let feeRate = await btc.nextFeeRate();
      if (s.take) feeRate = Math.max(feeRate, s.take.feeRate * 1.3 + 1);
      const pair = btc.tx.claimSats({ lockOut: { txid: s.txid, vout: 0, value: tx.vout[0].value }, lock: btcLock, sk, feeRate, maxFee: Math.floor(tx.vout[0].value / 2) });
      await save(s, { state: 'taking', take: { txid: pair.revealTxid, hex: pair.revealHex, feeRate, at: now() }, takes: [...(s.takes ?? []), pair.revealTxid] });
    }
    await quiet(send(s.take.hex));
    return save(s, { state: 'taking', why: null });
  }

  // ── e2b ──
  async function pumpE2b(s) {
    if (!s.lock) return save(s, { state: 'dropped', why: 'no ETH lock' });
    const lockId = s.lock.lockId;
    const state = await stateOf(rpc, escrow, lockId);
    if (state === STATE.ClaimOwed) { await ethStep(s, 'settle', settleCall(BigInt(s.lock.nf0), terms(s))); return save(s, { state: 'claiming' }); }
    if (!s.btc) {
      if (state !== STATE.Locked) return save(s, { state: 'dropped', why: 'the ETH lock is no longer open' });
      if (now() - s.at > P.lockWithinSecs) return save(s, { state: 'dropped', why: 'the Bitcoin lock could not be made in time' });
      return lockBtc(s);
    }
    const out = await btcState(s.btc.txid);
    if (!out.confs && !out.spentBy) await quiet(send(s.btc.hex));
    // their claim, seen in the mempool or a block: its signature gives t
    if (out.spentBy && out.spentBy !== s.refund?.txid) {
      const tx = await btc.fetchTx(out.spentBy);
      const witness = tx?.vin?.find((v) => v.txid === s.btc.txid && v.vout === 0)?.witness;
      const T = secp.ProjectivePoint.fromHex(s.T);
      for (const x of s.sessions ?? []) {
        const sig = witness?.length === 1 ? hexToBytes(witness[0]) : null;
        if (!sig) break;
        const sess = M.session({ keys: lockJoint(s).keys, pubnonces: x.pubnonces.map(hexToBytes), msg: hexToBytes(x.msg), T });
        const t = M.extract({ sig, sPre: BigInt(x.sPre), sess });
        if (t) { await save(s, { t: t.toString(16), taken: out.spentBy }); break; }
      }
    }
    if (s.t) {
      if (state === STATE.Locked) {
        const r = await ethStep(s, 'claim', claimCall(BigInt(s.lock.nf0), terms(s), BigInt('0x' + s.t)));
        return save(s, { state: r.state === 'mined' ? 'done' : 'claiming' });
      }
      if (state === STATE.Done) {
        const paid = (await claimedSecret(rpc, escrow, lockId, BigInt(s.lock.block))) != null;
        if (!paid) alert({ level: 'alert', msg: 'the ETH of a taken swap was refunded before it was claimed', swap: s.id });
        return save(s, { state: paid ? 'done' : 'dropped' });
      }
      return save(s, { state: 'claiming' });
    }
    if (out.spentBy && out.spentBy === s.refund?.txid) {
      const st = await btc.status(out.spentBy);
      return save(s, { state: st.confirmations >= 2 ? 'refunded' : 'refunding' });
    }
    const tip = await btc.tip();
    if (out.height && tip >= out.height + s.csv - 1) {
      const lock = lockJoint(s);
      const tx = await btc.fetchTx(s.btc.txid);
      let feeRate = await btc.nextFeeRate();
      if (s.refund) { if (now() - s.refund.at < P.bumpAfterSecs) { await quiet(send(s.refund.hex)); return s; } feeRate = Math.max(feeRate, s.refund.feeRate * 1.3 + 1); }
      const pair = btc.tx.refundSats({ lockOut: { txid: s.btc.txid, vout: 0, value: tx.vout[0].value }, lock, dLocker: prims.wallet.priv, feeRate });
      await save(s, { state: 'refunding', refund: { txid: pair.revealTxid, hex: pair.revealHex, feeRate, at: now() } });
      await quiet(send(pair.revealHex));
      return s;
    }
    return save(s, { state: out.confs ? 'btc-locked' : 'locking-btc' });
  }

  async function lockBtc(s) {
    const l = await findLock(s);
    if (!l) return save(s, { state: 'dropped', why: 'the ETH lock changed' });
    const head = BigInt(await rpc('eth_blockNumber', []));
    const why = btcLockReasons({
      terms: l.terms, expect: { asset: ASSET.ETH, units: BigInt(s.units), T: hexToBytes(s.T), claimInner: BigInt(s.claimInner), claimMemoHash: NO_MEMO, claimFallback: eth.address },
      eth: { locked: true, confs: Number(head - l.block) + 1 }, csvBlocks: s.csv, tipHeight: await btc.tip(), nowSecs: await chainTime(),
    });
    if (why.length) return save(s, { state: 'dropped', why: why[0] });
    const lock = lockJoint(s);
    const held = new Set();
    for (const o of await stores.swaps.list()) if (o.id !== s.id && o.btc?.coins && OPEN(o)) for (const c of o.btc.coins) held.add(c);
    const { coins } = await btc.satsCoins();
    const free = coins.filter((c) => !held.has(`${c.txid}:${c.vout}`));
    const feeRate = await btc.nextFeeRate();
    let pair = null, used = 0, err;
    for (let n = 1; n <= free.length && !pair; n++) {
      try { pair = btc.tx.lockSats({ lock, amount: BigInt(s.sats), coins: free.slice(0, n), feeRate }); used = n; } catch (e) { err = e; }
    }
    if (!pair) {
      log({ level: 'warn', msg: 'no Bitcoin lock', swap: s.id, error: String(err?.message || 'no free sats').slice(0, 200) });
      return save(s, { why: 'The provider could not make its Bitcoin lock yet.' });
    }
    await save(s, { state: 'locking-btc', why: null, btc: { txid: pair.revealTxid, hex: pair.revealHex, coins: free.slice(0, used).map((c) => `${c.txid}:${c.vout}`) } });
    await quiet(send(pair.revealHex));
    return s;
  }

  // ── signing their claim ──
  async function mayI(s) {
    if (s.dir !== 'e2b' || !s.btc || s.refund || s.t) no('nothing to sign for this swap', 409);
    const l = await findLock(s);
    if (!l) no('the ETH lock is not open', 409);
    const fin = await rpc('eth_getBlockByNumber', ['finalized', false]);
    const finalized = !!fin?.number && BigInt(fin.number) >= l.block && (await stateOf(rpc, escrow, l.lockId, fin.number)) === STATE.Locked;
    const st = await btc.status(s.btc.txid);
    if ((await btc.outspend(s.btc.txid, 0)) !== null) no('the Bitcoin lock is spent', 409);
    const why = claimSignReasons({
      terms: l.terms, expect: { asset: ASSET.ETH, units: BigInt(s.units), T: hexToBytes(s.T), claimInner: BigInt(s.claimInner), claimMemoHash: NO_MEMO, claimFallback: eth.address },
      eth: { locked: true, finalized: cfg.finality === false ? true : finalized },
      btc: { lockHeight: st.height, csvBlocks: s.csv, tipHeight: await btc.tip(), confs: st.confirmations }, nowSecs: await chainTime(),
    });
    if (why.length) no(`not signing: ${why[0]}`, 409);
  }
  async function nonce(id, { tx, pubnonce }) {
    const s = await swapOf(id);
    await mayI(s);
    if (!HEX(pubnonce, 132)) no('a public nonce is 66 bytes');
    // every half signature given is kept (t is read back with it): one claim takes one, so a swap asks for few
    if ((s.sessions?.length ?? 0) >= MAX_SESSIONS) no('this swap has asked for too many signatures', 429);
    let msg;
    try {
      const t = txFromJson(tx);
      // one input, our lock: the signature is for that output alone, and pays where they choose
      if (t.inputs.length !== 1 || t.inputs[0].txid !== s.btc.txid || t.inputs[0].vout !== 0 || !t.outputs.length) throw new Error('not a claim of this lock');
      const lockTx = await btc.fetchTx(s.btc.txid);
      msg = prims.tapSighashKeyPath(t, 0, [{ value: lockTx.vout[0].value, script: lockJoint(s).spk }], 0x00);
    } catch (e) { no(String(e.message).slice(0, 120)); }
    const keys = lockJoint(s).keys, sk = musigPrivOf(s.quoteId);
    const mine = M.nonceGen({ sk, pk: pubOf(sk), aggXonly: keys.xonly, msg });
    const session = hex(crypto.getRandomValues(new Uint8Array(16)));
    if (nonces.size > 200) nonces.delete(nonces.keys().next().value);
    nonces.set(session, { id, msg, secnonce: mine.secnonce, pubnonces: [hexToBytes(pubnonce), mine.pubnonce] });
    return { session, pubnonce: hex(mine.pubnonce) };
  }
  async function sign(id, { session, psig }) {
    const n = nonces.get(session);
    if (!n || n.id !== id) no('no such signing session: start again', 409);
    const s = await swapOf(id);
    await mayI(s);
    if (!HEX(psig, 64)) no('a partial signature is 32 bytes');
    if (!nonces.delete(session)) no('that session is used', 409);
    const sk = musigPrivOf(s.quoteId);
    const sess = M.session({ keys: lockJoint(s).keys, pubnonces: n.pubnonces, msg: n.msg, T: secp.ProjectivePoint.fromHex(s.T) });
    // theirs first: without it t could not be read back from their signature
    if (!M.partialVerify({ psig: hexToBytes(psig), pubnonce: n.pubnonces[0], pk: hexToBytes(s.holderPub), sess })) no('your partial signature does not verify');
    const mine = M.partialSign({ secnonce: n.secnonce, sk, sess });
    const sPre = M.partialAgg({ psigs: [hexToBytes(psig), mine], sess });
    await save(s, { sessions: [...(s.sessions ?? []), { msg: hex(n.msg), pubnonces: n.pubnonces.map(hex), sPre: sPre.toString() }] });
    return { psig: hex(mine) };
  }

  // ── the clock ──
  let ticking = null;
  const tick = () => (ticking ||= (async () => {
    await wallet.sync();
    for (const s of await openSwaps()) {
      try { await (s.dir === 'b2e' ? pumpB2e(s) : pumpE2b(s)); } catch (e) { log({ level: 'warn', msg: 'swap not advanced', swap: s.id, error: String(e.message || e).slice(0, 200) }); }
    }
  })().finally(() => { ticking = null; }));
  // one change of a swap at a time: a request and a pass never write the same record over each other
  let chain = Promise.resolve();
  const turn = (f) => { const p = chain.then(f, f); chain = p.catch(() => {}); return p; };

  async function handle(req) {
    try {
      const path = String(req.path).split('?')[0], body = req.body ?? {};
      if (req.method === 'GET' && path === '/v2/info') {
        return { status: 200, body: { chainId: String(chainId), pool, escrow, ethAddress: eth.address, bitcoinAddress: btc.address, minSats: String(P.minSats), maxUnits: String(P.maxUnits), pricing: !!rate() } };
      }
      if (req.method === 'POST' && path === '/v2/quote') return { status: 200, body: await turn(() => quote(body)) };
      if (req.method === 'POST' && path === '/v2/swaps') return { status: 200, body: await turn(() => open(body)) };
      const m = /^\/v2\/swaps\/([A-Za-z0-9_-]{1,160})(?:\/(nonce|sign|refund))?$/.exec(path);
      if (m) {
        const [, id, act] = m;
        if (!act && req.method === 'GET') return { status: 200, body: status(await swapOf(id)) };
        if (req.method === 'POST' && act === 'nonce') return { status: 200, body: await turn(() => nonce(id, body)) };
        if (req.method === 'POST' && act === 'sign') return { status: 200, body: await turn(() => sign(id, body)) };
        // a refund pays the person's own note and needs no secret: sent for a swap of ours whose ETH lock is past its deadline
        if (req.method === 'POST' && act === 'refund') {
          return { status: 200, body: await turn(async () => {
            const s = await swapOf(id);
            if (s.dir !== 'e2b' || s.t || !s.lock || (await stateOf(rpc, escrow, s.lock.lockId)) !== STATE.Locked || (await chainTime()) <= terms(s).deadline) no('not refundable', 409);
            const r = await ethStep(s, 'refund', refundCall(BigInt(s.lock.nf0), terms(s)));
            return { state: r.state, txHash: r.txHash };
          }) };
        }
      }
      return { status: 404, body: { error: 'not found' } };
    } catch (e) {
      if (!e.status) log({ level: 'error', msg: 'request failed', path: req.path, error: String(e.message || e).slice(0, 200) });
      return { status: e.status ?? 500, body: { error: e.status ? e.message : 'the provider could not do that' } };
    }
  }
  return { handle, tick: () => turn(tick), quote, open, status: async (id) => status(await swapOf(id)) };
}
