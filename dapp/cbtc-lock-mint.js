// cbtc-lock-mint — assembles the full self-custody cBTC ① lock driver from the portable pieces:
//   bitcoin-taproot-wallet (BTC prims) + cbtc-note-recovery (recoverable blinding) + cbtc-lock (orchestrator)
//   + cbtc-lock-broadcast (Taproot commit→reveal). Network access is public esplora (injected fetch).
//   Two functions cbtc-lock needs are defined here:
//   - selectLockFunding: coin-select a wallet UTXO to fund the lock (the note blinding anchors to it)
//   - ownLockScriptPubKey: the self-custody key-path P2TR the vBtc locks into (user redeems it later)
// ② reflection folds the lock; ③ mintCbtc (engine) opens the note 1:1. Prove recoverability (scanCbtc) on a
// small mainnet lock before scaling to larger amounts.
import { makeBtcWallet } from './bitcoin-taproot-wallet.js';
import { makeCbtcLock } from './cbtc-lock.js';
import { makeCbtcLockBroadcast } from './cbtc-lock-broadcast.js';
import { makeCbtcNoteRecovery } from './cbtc-note-recovery.js';
import { hmac, sha256 } from './vendor/tacit-deps.min.js';

const SECP_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;

// Public esplora fetch deps (rotates mirrors). Returns { fetchUtxos, broadcastTx, fetchFeeRate }.
// Default set matches worker/src/index.js's networkApis() keyless mirror list. Every request carries
// its own timeout so one unresponsive host can't stall every attempt.
// `route`: { read(path, init), broadcast(hex) } for a page that reaches the private route (dapp/esplora-route.js esploraBtcRoute), or none. A read that names the wallet's address or a transaction, and a
// signed transaction, then go through it and never to `bases` in the open: a road that fails (or a "no" to being asked to send straight) is an error, and the caller keeps what it signed and tries again.
// Reads that name no one (a fee rate) go to `bases` as before.
function makeEsplora(bases = [
  'https://mempool.space/api',
  'https://tacit-node-gw.onrender.com/btc/api',
  'https://blockstream.info/api',
  'https://mempool.emzy.de/api',
  'https://mempool.bitaroo.net/api',
  'https://mempool.ninja/api',
  'https://btcscan.org/api',
], route = null) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ALREADY = /already[- ]known|already[- ]in[- ](block|mempool)|already in utxo set/i;
  // one read through the route (null when the path is not one it carries): the answer of the API, which asks the explorers itself; a 429 or a server error is read again a few times, a 404 is two explorers' word
  async function routed(path) {
    let err;
    for (let a = 0; a < 3; a++) {
      const p = route.read(path, { signal: AbortSignal.timeout(20000) });
      if (!p) return null;
      const r = await p;
      if (r.ok || r.status === 404) return r;
      const body = (await r.text().catch(() => '')).slice(0, 300);
      err = Object.assign(new Error(`${r.status} ${body}`.trim()), { status: r.status });
      if (r.status !== 429 && r.status < 500) throw err;
      await sleep(500 * (a + 1));
    }
    throw err;
  }
  async function req(path, opts) {
    if (route && !opts) {
      const r = await routed(path);
      if (r) { if (r.status === 404) throw Object.assign(new Error(`404 ${(await r.text().catch(() => '')).slice(0, 300)}`.trim()), { status: 404 }); return r; }
    }
    let err;
    for (let a = 0; a < 8; a++) {
      const base = bases[a % bases.length];
      try {
        const r = await fetch(base + path, { ...opts, signal: AbortSignal.timeout(8000) });
        if (!r.ok) {
          const body = (await r.text().catch(() => '')).slice(0, 300);
          throw Object.assign(new Error(`${r.status} ${body}`.trim()), { final: /already[- ]known|already[- ]in[- ](block|mempool)|already in utxo set/i.test(body) });
        }
        return r;
      } catch (e) { err = e; if (e.final) throw e; await sleep(300 * (a + 1)); }
    }
    throw err;
  }
  return {
    fetchUtxos: async (address) => (await req(`/address/${address}/utxo`)).json(),        // [{txid,vout,value,...}]
    // A signed tx is safe to fan out to every mirror at once — same bytes, no side effect
    // beyond mempool acceptance — and doing so guards against the one mirror `req` happened
    // to land on later dropping it from its own mempool before it finishes propagating. Await
    // the primary result (unchanged error handling for the caller), then fire the identical
    // bytes at every other mirror in the background, best-effort.
    broadcastTx: async (hex) => {
      const via = route ? route.broadcast(hex) : null;
      if (via) {
        // through the route the API sends it to every explorer; nothing goes from here to an explorer. A road that fails, or a "no" to sending it straight, throws and nothing was sent.
        // The route gives null when the person agreed to send it straight to the explorers: it goes to them below, as it did before the route.
        const r = await via;
        if (r) {
          const body = (await r.text().catch(() => '')).trim();
          if (r.ok) return body;
          throw Object.assign(new Error(`${r.status} ${body.slice(0, 300)}`.trim()), { final: ALREADY.test(body) });
        }
      }
      const txid = await (await req('/tx', { method: 'POST', body: hex })).text();
      for (const base of bases) {
        fetch(base + '/tx', { method: 'POST', body: hex, signal: AbortSignal.timeout(8000) }).catch(() => {});
      }
      return txid;
    },
    fetchFeeRate: async (_tier) => { try { const j = await (await req('/fee-estimates')).json(); return Math.max(1, Math.ceil(j['2'] || j['3'] || j['6'] || 5)); } catch { return 5; } },
    // Whether Bitcoin has a transaction, in a block or a mempool: true from the first mirror that has it, false once a mirror answers
    // that it does not and none has it; it throws when no mirror answers. The transaction itself is asked for: an explorer answers
    // its /status and /outspend for one it has never seen as it does for one unconfirmed and unspent.
    txKnown: async (txid) => {
      const via = route ? route.read(`/tx/${txid}`, { signal: AbortSignal.timeout(20000) }) : null;
      if (via) {   // (the API gives a 404 only when two explorers say so; a road that fails throws, and the caller asks again)
        const r = await via;
        if (r.ok) return true;
        if (r.status === 404) return false;
        throw new Error(`${r.status}`);
      }
      let missing = false, err = null;
      for (const base of bases) {
        try {
          const r = await fetch(`${base}/tx/${txid}`, { signal: AbortSignal.timeout(8000) });
          if (r.ok) return true;
          if (r.status === 404) missing = true; else err = new Error(`${r.status}`);
        } catch (e) { err = e; }
      }
      if (missing) return false;
      throw err || new Error('esplora unavailable');
    },
    // The transaction that spends an output (in a block or a mempool), or null while it is unspent.
    spentBy: async (txid, vout) => { const j = await (await req(`/tx/${txid}/outspend/${vout}`)).json(); return j && j.spent ? j.txid || 'spent' : null; },
  };
}

// The outpoints a raw transaction spends ({ txid, vout } each, txid in display order).
export function txInputs(hex) {
  const b = String(hex).replace(/^0x/i, '');
  let p = 8;
  const byte = () => { const v = parseInt(b.substr(p, 2), 16); p += 2; return v; };
  const le = (n) => { let v = 0; for (let i = 0; i < n; i++) v += byte() * 2 ** (8 * i); return v; };
  const varint = () => { const f = byte(); return f < 0xfd ? f : le(f === 0xfd ? 2 : f === 0xfe ? 4 : 8); };
  if (b.substr(p, 4) === '0001') p += 4;
  const n = varint(), out = [];
  for (let i = 0; i < n; i++) {
    const txid = b.substr(p, 64).match(/../g).reverse().join(''); p += 64;
    const vout = le(4);
    p += varint() * 2 + 8;
    out.push({ txid, vout });
  }
  if (!out.length || p > b.length) throw new Error('cbtc-lock-mint: could not read the commit transaction');
  return out;
}

// Bitcoin's P2PKH dust threshold, and the same floor tacit.js's own sats picker uses. Tacit asset notes,
// pending T_PMINT outputs and stealth receipts all live at or below it, at the SAME P2WPKH address this
// wallet funds from — they are ordinary-looking UTXOs distinguished only by the commitment they carry.
const DUST_FLOOR = 546;

// Funding UTXOs this module is allowed to spend.
//
// This file talks to esplora directly (`makeEsplora` below), so none of tacit.js's asset-UTXO classifier
// applies to anything selected here — and both the funding pick and the commit's fee top-up loop took
// whatever the address returned, in list order. That is how a lock can silently consume the user's own
// note outputs: the sats are just spent as fee, and the commitment they carried is destroyed with them.
//
// Three gates, all computable without the classifier. The dust band is asset territory by construction and
// is never a sensible thing to fund a lock from anyway. A coin still unconfirmed can be replaced or dropped,
// and a lock built on it with it. `exclude` carries anything the caller knows about —
// the defi tab can pass its holdings-derived set, and protected outpoints (a live cBTC lock, which must
// never be spent: the fold reads a spend as a rug and slashes the escrow with no cure path) belong here too.
function guardFundingUtxos(fetchUtxos, exclude) {
  const skip = new Set([...(exclude || [])].map((k) => String(k).toLowerCase()));
  return async (address) => {
    const utxos = await fetchUtxos(address);
    if (!Array.isArray(utxos)) return utxos;
    return utxos.filter((u) => (u.value || 0) > DUST_FLOOR && u.status?.confirmed !== false && !skip.has(`${u.txid}:${u.vout}`.toLowerCase()));
  };
}

export function makeCbtcLockMint({ priv, pool, cbtcAsset, esploraBases, route = null, postHint = null, lockVout = 1, hrp = 'bc', excludeOutpoints = null } = {}) {
  if (!(priv instanceof Uint8Array) || priv.length !== 32) throw new Error('cbtc-lock-mint: priv must be 32 bytes');
  if (!pool || typeof pool.commitXY !== 'function') throw new Error('cbtc-lock-mint: need pool.commitXY');
  if (!cbtcAsset) throw new Error('cbtc-lock-mint: need cbtcAsset (0x62a20d98… CBTC_ZK_ASSET_ID)');

  const esplora = makeEsplora(esploraBases, hrp === 'bc' ? route : null);
  const { wallet, prims } = makeBtcWallet({
    priv, hrp, ...esplora,
    // One chokepoint: both selectLockFunding and cbtc-lock-broadcast's fee top-up read through prims.getUtxos.
    fetchUtxos: guardFundingUtxos(esplora.fetchUtxos, excludeOutpoints),
  });
  const rec = makeCbtcNoteRecovery({ hmac, sha256, curveOrder: SECP_N });
  const broadcastCbtcLockTx = makeCbtcLockBroadcast(prims);

  // Self-custody lock output = the user's KEY-PATH-only P2TR (BIP-341 tweak with an empty merkle root).
  // Redemption/reflection don't constrain the spk form (the fold records outpoint→vBtc), so key-path is the
  // simplest form the user can later redeem with their own key.
  function ownLockScriptPubKey() {
    const { Q_xonly } = prims.tweakedOutputKey(wallet.xonly(), new Uint8Array(0));
    return prims.p2trScript(Q_xonly);
  }

  // Coin-select the funding prevout: smallest UTXO that alone covers amount+buffer (fewest inputs); else the
  // largest available (the lock's fee logic tops up with extra UTXOs if needed).
  async function selectLockFunding({ amountSats }) {
    const utxos = await prims.getUtxos(wallet.address());
    if (!Array.isArray(utxos) || !utxos.length) {
      throw new Error('cbtc-lock: no spendable BTC UTXOs to fund the lock '
        + `(dust-band outputs at or below ${DUST_FLOOR} sats are excluded — they may carry Tacit notes)`);
    }
    const need = BigInt(amountSats);
    const covering = utxos.filter((u) => BigInt(u.value) >= need).sort((a, b) => Number(BigInt(a.value) - BigInt(b.value)));
    const pick = covering[0] || utxos.slice().sort((a, b) => Number(BigInt(b.value) - BigInt(a.value)))[0];
    return { fundingPrevout: { txid: pick.txid, vout: pick.vout, value: pick.value } };
  }

  const cbtc = makeCbtcLock({
    privkey: priv, asset: cbtcAsset, commitXY: pool.commitXY,
    deriveCbtcNoteBlinding: rec.deriveCbtcNoteBlinding, anchorBytes: rec.anchorBytes,
    selectLockFunding, ownLockScriptPubKey, broadcastCbtcLockTx, postHint, lockVout,
  });

  // Whether a coin the commit spends is now spent by another transaction, so the commit can never be mined.
  async function commitInputsTaken(commitHex, commitTxid) {
    for (const { txid, vout } of txInputs(commitHex)) {
      const by = await esplora.spentBy(txid, vout);
      if (by && by !== 'spent' && String(by).toLowerCase() !== String(commitTxid).toLowerCase()) return true;
    }
    return false;
  }

  // A lock signed earlier and kept (`onSigned`), sent again where Bitcoin does not have it yet.
  //   → 'locked' once its reveal is out, 'gone' when its commit can no longer be sent because a coin it spends was spent by another
  //     transaction, so nothing of it is on Bitcoin. It throws when the network cannot be asked, refuses the commit for any other reason
  //     (a fee floor, a mirror that does not take transactions), or the reveal does not go out: the caller keeps the lock and tries again.
  async function finishLock({ commitTxid, commitHex, revealHex, lockTxid }) {
    if (await esplora.txKnown(lockTxid)) return 'locked';
    if (!(await esplora.txKnown(commitTxid))) {
      try { await prims.broadcastWithRetry(commitHex); }
      catch (e) {
        const m = String(e?.message || '');
        if (/^4\d\d\b/.test(m) && !/^429\b/.test(m) && await commitInputsTaken(commitHex, commitTxid)) return 'gone';
        throw e;
      }
    }
    await prims.broadcastWithRetry(revealHex);
    return 'locked';
  }

  // ① Lock: broadcast the commit→reveal, return everything ③ mint needs (outpoint = lockTxid‖lockVout).
  //   → { lockTxid, lockVout, vBtc, blinding, anchor }
  return {
    wallet,
    lock: cbtc.buildAndBroadcastCbtcLock,
    lockOfCommit: cbtc.lockOfCommit,
    finishLock,
    txKnown: esplora.txKnown,
    // what taking a lock back needs (cbtc-redeem.js buildUnlockTx): the wallet's primitives, the lock's spender if it has one, a fee rate, and a send
    prims,
    spentBy: esplora.spentBy,
    feeRate: () => prims.getFeeRate('priority'),
    send: (hex) => prims.broadcastWithRetry(hex),
    scanCbtc: rec.scanCbtc,           // recover the note from key + chain (the anti-strand check)
    ownLockScriptPubKey,
  };
}
