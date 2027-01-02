
import { makeBridgeMintRecovery } from './bridge-mint-recovery.js';
import { valuePoints, walkNullifiers, toAffineBatch, be32, gridBytes } from './confidential-bridge-walk.js';
import { makeMultiples } from './point-multiples.js';

const lc = (h) => String(h == null ? '' : h).toLowerCase();
const strip0x = (h) => String(h == null ? '' : h).replace(/^0x/, '');
const hexToBytes = (h) => Uint8Array.from((strip0x(h).match(/../g) || []).map((x) => parseInt(x, 16)));
const bytesToHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const w32 = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const ZERO32 = '0x' + '00'.repeat(32);
// A 32-byte big-endian word from a hex string (padded on the left), a bigint or bytes, as the pool reads one.
const word32 = (v) => {
  if (v instanceof Uint8Array) { if (v.length === 32) return v; const o = new Uint8Array(32); o.set(v, 32 - v.length); return o; }
  return hexToBytes((typeof v === 'bigint' ? v.toString(16) : strip0x(v)).padStart(64, '0'));
};
// The first six bytes of a digest as a number, the same number idKey in walkWrapsSteps reads from the first twelve hex digits of an id.
const dv32 = (b) => b[0] * 0x10000000000 + b[1] * 0x100000000 + b[2] * 0x1000000 + b[3] * 0x10000 + b[4] * 0x100 + b[5];

// How many nullifiers of the bridge-mint walk go to a worker at a time, and the fewest it is worth starting workers for.
const BRIDGE_CHUNK = 12;
export const BRIDGE_MIN = 4;
// The fewest amounts of one index of the walk over deposits that are worked out together in WebAssembly.
const FAST_MIN = 16;

export function privBytes(p) {
  if (p instanceof Uint8Array) return p;
  return hexToBytes(String(p).replace(/^0x/, '').padStart(64, '0'));
}

export function derivePositionOwnerPriv({ hmac, sha256, curveOrder }, walletPriv, controller, keyNonce) {
  const N = BigInt(curveOrder);
  const domain = new TextEncoder().encode('tacit-cdp-position-v1');
  const c = hexToBytes(controller);
  const nonceBytes = new Uint8Array(4);
  new DataView(nonceBytes.buffer).setUint32(0, keyNonce >>> 0, false);
  const msg = new Uint8Array(domain.length + c.length + 4);
  msg.set(domain); msg.set(c, domain.length); msg.set(nonceBytes, domain.length + c.length);
  const raw = hmac(sha256, privBytes(walletPriv), msg);
  let b = 0n; for (const x of raw) b = (b << 8n) | BigInt(x);
  b %= N;
  return '0x' + (b === 0n ? 1n : b).toString(16).padStart(64, '0');
}

export const OUTPUT_ROLES = Object.freeze(['send', 'change', 'lpShare', 'lpOut', 'swapOut', 'harvest', 'harvestNonce', 'unbond', 'cdpDebt', 'cdpRelease', 'claim', 'refund', 'exit', 'receive']);

export function deriveOutputKeys({ hmac, sha256, curveOrder }, walletPriv, anchor, role, index = 0) {
  if (!OUTPUT_ROLES.includes(role)) throw new Error(`deriveOutputKeys: unknown role "${role}"`);
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i > 0xffffffff) throw new Error('deriveOutputKeys: index must be a uint32');
  const hex = strip0x(anchor);
  if (!/^[0-9a-fA-F]{1,64}$/.test(hex)) throw new Error('deriveOutputKeys: anchor must be a 32-byte hex value');
  const a = hexToBytes(hex.padStart(64, '0'));
  const roleB = new TextEncoder().encode(role);
  const idx = new Uint8Array(4);
  new DataView(idx.buffer).setUint32(0, i, false);
  const tail = new Uint8Array(32 + 1 + roleB.length + 4);
  tail.set(a); tail[32] = roleB.length; tail.set(roleB, 33); tail.set(idx, 33 + roleB.length);
  const N = BigInt(curveOrder);
  const key = privBytes(walletPriv);
  const one = (domain) => {
    const d = new TextEncoder().encode(domain);
    const msg = new Uint8Array(d.length + tail.length);
    msg.set(d); msg.set(tail, d.length);
    let b = 0n; for (const x of hmac(sha256, key, msg)) b = (b << 8n) | BigInt(x);
    b %= N;
    return b === 0n ? 1n : b;
  };
  const nk = one('tacit-out-nk-v1');
  const r = one('tacit-out-r-v1');
  return { nk: w32(nk), blinding: r, blindingHex: w32(r) };
}

export function roundAmounts(max = (1n << 64n) - 1n) {
  const out = new Set();
  for (let k = 0n, p = 1n; p <= max; k++, p *= 10n) for (let m = 1n; m < 100n; m++) if (m * p <= max) out.add(m * p);
  return [...out];
}

// `bridgeWorkers` (optional): runs the bridge-mint walk's per-nullifier work in workers (confidential-bridge-workers.js); see walkBridgeMints.
export function makeConfidentialRecovery({ pool, memo, keccak256, secp, hmac, sha256, curveOrder, lockScan, airdrop, cdp, bpp, bridgeWorkers = null }) {
  const { H, G } = bpp;
  const hTimes = makeMultiples(H);
  const N = BigInt(curveOrder);
  const cat = (arrs) => { const t = arrs.reduce((s, a) => s + a.length, 0); const o = new Uint8Array(t); let p = 0; for (const a of arrs) { o.set(a, p); p += a.length; } return o; };
  // A message to oneself yields like a timer but is not slowed to a second a turn in a background tab.
  const handBack = () => new Promise((r) => { if (typeof MessageChannel === 'undefined') return setTimeout(r, 0); const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });

  function txIndex(events) {
    const txOfLeaf = new Map(), leavesOfTx = new Map(), txOfNullifier = new Map(), nullifiersOfTx = new Map(), order = new Map();
    const push = (m, k, v) => { let a = m.get(k); if (!a) m.set(k, (a = [])); a.push(v); };
    for (const ev of events || []) {
      if (!ev || !ev.txHash) continue;
      const tx = lc(ev.txHash);
      if (!order.has(tx)) order.set(tx, order.size);
      if (ev.type === 'LeavesInserted') for (const lf of ev.leaves) { txOfLeaf.set(lc(lf), tx); push(leavesOfTx, tx, lc(lf)); }
      else if (ev.type === 'NullifiersSpent') for (const n of ev.nullifiers) { txOfNullifier.set(lc(n), tx); push(nullifiersOfTx, tx, lc(n)); }
    }
    return { txOfLeaf, leavesOfTx, txOfNullifier, nullifiersOfTx, order };
  }

  // The walk is written as steps (one per index tried) so it can run to the end at once, `walkWraps`, or in slices that hand the thread back, `walkWrapsSliced`.
  // `memo` (optional, from newWrapMemo): what walks of this key have worked out, kept by the caller for the next walk of it (see below). The walk is the same with or without one.
  // `fast` (optional, scan-fast.js): works out an index's amounts together in WebAssembly. Not on its word alone: of each asset, an amount of the first index it is asked for and one of the last are
  // worked out here as well. When either differs the module is left for good, and the asset is walked again in script. It gives only the bytes that are looked up, so what is found is written out
  // and checked in full either way.
  function* walkWrapsSteps({ priv, events, assets, gap = 24, maxIndex = 4096, minIndex = 0, memo: given = null, fast = null }) {
    let memo = given;
    if (memo) {
      const tag = bytesToHex(sha256(new Uint8Array([...new TextEncoder().encode('tacit-wrap-memo-v1'), ...privBytes(priv)]))).slice(0, 16);
      if (memo.tag == null) memo.tag = tag;
      else if (memo.tag !== tag) memo = null;       // another key's: not used, not written
    }
    if (!memo) memo = newWrapMemo();
    const floorFor = (assetId) => {
      const n = Number(typeof minIndex === 'function' ? minIndex(assetId) : minIndex);
      return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), maxIndex) : 0;
    };
    const byAsset = new Map();
    for (const e of events || []) {
      if (!e || e.type !== 'Wrap') continue;
      let d = byAsset.get(lc(e.assetId));
      if (!d) byAsset.set(lc(e.assetId), (d = { ids: new Set(), amounts: new Set() }));
      d.ids.add(lc(e.depositId)); d.amounts.add(BigInt(e.amount));
    }
    const found = [], scanned = [];
    for (const a of assets || []) {
      const d = byAsset.get(lc(a.assetId));
      if (!d) continue;
      const scale = BigInt(a.unitScale || 1);
      const values = [...new Set([...d.amounts].filter((x) => x > 0n && x % scale === 0n).map((x) => x / scale))];
      const Hv = values.map(hTimes);
      // The deposit id of a note is keccak(asset, value, keccak(cx, cy, owner)) (pool.depositId), worked out here from bytes: the asset and each value's bytes are the same for every index, the owner for
      // every value of an index, and the affine coordinates of all of an index's points come from one field inversion (toAffineBatch) rather than one apiece. A digest is looked up by its first six bytes
      // among the ids the events hold and only a digest that is there is written out in full and checked against them, so what is found is exactly what the id-by-id walk finds.
      //
      // And what a walk works out is kept in `memo` for the next walk of the key, which happens whenever the pool has a new wrap (the walk is asked again for any change to the events): per asset and
      // index, the owner and G·blinding, and per amount the six bytes of its digest that are looked up. A later walk looks those up among the ids it has now, so a deposit made since to an index tried
      // before is found without hashing anything, a deposit gone from the events is not found, and only what is new is worked out: the amounts not seen before at the indexes tried, and the indexes
      // past where the last walk stopped. What the memo holds is derived from the key, so the caller that keeps it drops it when it forgets the key.
      const commitIn = new Uint8Array(96), idIn = new Uint8Array(96);
      idIn.set(word32(a.assetId), 0);
      const valueWords = values.map((v) => word32(v));
      const idKey = (h) => parseInt(h.slice(0, 12), 16);
      const wanted = new Set([...d.ids].map((id) => idKey(strip0x(id))).filter((x) => !Number.isNaN(x)));
      let am = memo.assets.get(lc(a.assetId));
      if (!am) memo.assets.set(lc(a.assetId), (am = { vals: [], vpos: new Map(), idx: new Map() }));
      for (const v of values) if (!am.vpos.has(v)) { am.vpos.set(v, am.vals.length); am.vals.push(v); }
      const pos = values.map((v) => am.vpos.get(v));
      const floor = floorFor(a.assetId);
      // (what the module is given of an asset: its amounts as points and as the numbers they are, which it takes up to 64 bits wide)
      let together = null;
      const allAtOnce = () => (values.every((v) => v >> 64n === 0n) ? { asset: idIn.slice(0, 32), grid: gridBytes(values.map((v, k) => [v, Hv[k]])), worth: cat(valueWords.map((w) => w.subarray(24))) } : {});
      const walkOne = function* (fast) {
        let miss = 0, tried = 0, matched = 0, lastMatch = -1, first = -1, last = null;
        const own = [];
        for (let i = 0; i <= maxIndex && (miss < gap || i <= floor); i++) {
          tried++;
          let e = am.idx.get(i), dn = null, hit = false;
          const note = () => (dn ||= pool.deriveNote(priv, a.assetId, i));
          const timesG = () => (e.Gr ||= G.multiply(BigInt(note().blinding)));
          if (!e) am.idx.set(i, (e = { ownerWord: word32(pool.nkToOwner(note().secret)), Gr: null, ks: new Float64Array(am.vals.length).fill(NaN) }));
          else if (e.ks.length < am.vals.length) {
            const ks = new Float64Array(am.vals.length).fill(NaN);
            ks.set(e.ks);
            e.ks = ks;
          }
          const need = [];
          for (let k = 0; k < values.length; k++) if (Number.isNaN(e.ks[pos[k]])) need.push(k);
          if (need.length) {
            const inScript = (ks) => {
              commitIn.set(e.ownerWord, 64);
              return toAffineBatch(ks.map((k) => Hv[k].add(timesG()))).map((p, j) => {
                be32(p.x, commitIn, 0); be32(p.y, commitIn, 32);
                idIn.set(valueWords[ks[j]], 32); idIn.set(keccak256(commitIn), 64);
                return dv32(keccak256(idIn));
              });
            };
            const k0 = i % values.length, ask = (check) => fast.deposits({ ...together, blinding: BigInt(note().blinding), owner: e.ownerWord, check });
            let ids = null;
            if (fast && need.length >= FAST_MIN && (together ||= allAtOnce()).grid) {
              ids = ask((b) => first >= 0 || dv32(b.subarray(k0 * 8)) === inScript([k0])[0]);
              if (ids && first < 0) first = i;
              if (ids) last = { i, sure: () => !!ask((b) => dv32(b.subarray(k0 * 8)) === inScript([k0])[0] && need.every((k) => dv32(b.subarray(k * 8)) === e.ks[pos[k]])) };
            }
            const six = ids ? need.map((k) => dv32(ids.subarray(k * 8))) : inScript(need);
            need.forEach((k, j) => { e.ks[pos[k]] = six[j]; });
          }
          for (let k = 0; k < values.length; k++) {
            if (!wanted.has(e.ks[pos[k]])) continue;
            // a digest that begins as an id the events hold does: written out in full, from the note's own keys by the pool's own definition, and checked against them
            const { secret, blinding } = note(), owner = pool.nkToOwner(secret);
            const p = Hv[k].add(timesG()).toAffine(), cx = w32(p.x), cy = w32(p.y);
            const depositId = pool.depositId(a.assetId, values[k], cx, cy, owner);
            if (!d.ids.has(lc(depositId))) continue;
            hit = true; matched++; lastMatch = i;
            own.push({ index: i, value: values[k], blinding: w32(blinding), secret, asset: a.assetId, owner, cx, cy, leaf: pool.leaf(a.assetId, cx, cy, owner), depositId });
          }
          miss = hit ? 0 : miss + 1;
          yield;
        }
        return first >= 0 && (fast.off || (last.i !== first && !last.sure())) ? null : { own, miss, tried, matched, lastMatch };
      };
      let got = yield* walkOne(fast);
      if (!got) { for (const e of am.idx.values()) e.ks.fill(NaN); got = yield* walkOne(null); }
      const { miss, tried, matched, lastMatch } = got;
      found.push(...got.own);
      const scannedThrough = tried - 1;
      scanned.push({
        assetId: a.assetId, ticker: a.ticker || null, deposits: d.ids.size, indexesTried: tried, matched,
        minIndex: floor, scannedThrough, lastMatch,
        stoppedOnGap: miss >= gap && scannedThrough < maxIndex, stoppedAtMaxIndex: scannedThrough >= maxIndex,
      });
    }
    return { found, scanned };
  }
  // An empty memo for walks of one key; the first walk to use it claims it for that key, and a walk of another key leaves it alone.
  const newWrapMemo = () => ({ tag: null, assets: new Map() });
  function walkWraps(args) {
    const g = walkWrapsSteps(args);
    for (let r = g.next(); ; r = g.next()) if (r.done) return r.value;
  }
  async function walkWrapsSliced(args, { sliceMs = 12 } = {}) {
    const g = walkWrapsSteps(args);
    let t0 = Date.now();
    for (let r = g.next(); ; r = g.next()) {
      if (r.done) return r.value;
      if (Date.now() - t0 > sliceMs) { await handBack(); t0 = Date.now(); }
    }
  }

  const hexWord = (data, byteOff) => (data.slice(byteOff * 2, byteOff * 2 + 64) || '').padEnd(64, '0');
  const u256At = (data, byteOff) => BigInt('0x' + hexWord(data, byteOff));
  const OUTPUT_FIELD_CAP = 4096;
  function decodeExitFields(publicValuesHex) {
    const outer = strip0x(publicValuesHex);
    const data = outer.slice(Number(u256At(outer, 0)) * 2);
    const arrayAt = (field, width, take) => {
      const off = Number(u256At(data, field * 32));
      const n = Number(u256At(data, off));
      if (n > OUTPUT_FIELD_CAP) throw new Error('settle array out of range');
      const out = [];
      for (let i = 0; i < n; i++) out.push(take((k) => '0x' + hexWord(data, off + 32 + (i * width + k) * 32)));
      return out;
    };
    return {
      nullifiers: arrayAt(3, 1, (at) => at(0)),
      withdrawals: arrayAt(6, 3, (at) => ({ asset: at(0), value: BigInt(at(2)) })),
      fees: arrayAt(7, 2, (at) => ({ asset: at(0), value: BigInt(at(1)) })),
    };
  }

  async function walkChange({ parents, tx, knownLeaves, getTxInput, maxParents = 5000 }) {
    const found = [], skipped = [];
    const queue = [...parents];
    const seen = new Set(parents.map((p) => lc(p.leaf)));
    const inputCache = new Map();
    for (let n = 0; queue.length && n < maxParents; n++) {
      const p = queue.shift();
      const txHash = tx.txOfNullifier.get(lc(p.nullifier));
      if (!txHash) continue;
      const fresh = (tx.leavesOfTx.get(txHash) || []).filter((lf) => !knownLeaves.has(lf) && !seen.has(lf));
      if (!fresh.length) continue;
      if (!inputCache.has(txHash)) {
        let calls = null;
        try { const input = await getTxInput(txHash); calls = input ? lockScan.decodeSettleCalls(input) : null; } catch { calls = null; }
        inputCache.set(txHash, calls);
      }
      const decoded = inputCache.get(txHash);
      if (!decoded) { skipped.push({ nullifier: p.nullifier, reason: 'settle calldata unavailable' }); continue; }
      const rChange = pool.deriveOpeningNonce(p.blinding, p.cx, 'sendunwrap-change-v1');
      const nk = w32(pool.deriveOpeningNonce(p.blinding, p.cx, 'sendunwrap-change-nk-v1'));
      const owner = pool.nkToOwner(nk);
      const wantLeaf = new Set(fresh);
      const parentValue = BigInt(p.value);
      for (const call of decoded.calls) {
        let f; try { f = decodeExitFields(call.publicValues); } catch { continue; }
        if (!f.nullifiers.some((n) => lc(n) === lc(p.nullifier))) continue;
        const pays = f.withdrawals.filter((w) => lc(w.asset) === lc(p.asset)).map((w) => w.value);
        const fees = [0n, ...f.fees.filter((x) => lc(x.asset) === lc(p.asset)).map((x) => x.value)];
        for (const paid of pays) for (const fee of fees) {
          const change = parentValue - paid - fee;
          if (change <= 0n) continue;
          const { cx, cy } = pool.commitXY(change, rChange);
          const leaf = lc(pool.leaf(p.asset, cx, cy, owner));
          if (!wantLeaf.has(leaf) || seen.has(leaf)) continue;
          seen.add(leaf);
          const note = { value: change, blinding: w32(rChange), secret: nk, asset: p.asset, owner, cx, cy, leaf, parentLeaf: p.leaf };
          found.push(note); queue.push({ ...note, nullifier: pool.nativeNu(owner, nk, leaf) });
        }
      }
    }
    return { found, skipped };
  }

  // `here` (true): what the workers did not answer is searched on this thread. With false the walk then comes to null, for a caller that asks early and can do without (confidential-pool-ux.js).
  async function walkBridgeMints({ priv, tx, unexplained, assets, values = [], roundValues = true, destIndexes = 8, maxNullifiers = 16, maxExp = 18, most = null, here = true }) {
    const p = privBytes(priv);
    const groups = [];
    for (const [txHash, leaves] of unexplained) {
      const ns = tx.nullifiersOfTx.get(txHash) || [];
      if (ns.length) groups.push({ txHash, ns, want: new Set(leaves) });
    }
    groups.reverse();
    const nulls = [], searched = new Set();
    let oversize = null;
    for (const g of groups) {
      if (nulls.length + g.ns.length > maxNullifiers) { oversize = oversize || g; continue; }
      for (const n of g.ns) nulls.push({ n, want: g.want });
      searched.add(g.txHash);
    }
    if (!nulls.length && oversize) { for (const n of oversize.ns) nulls.push({ n, want: oversize.want }); searched.add(oversize.txHash); }
    if (!nulls.length || !(assets || []).length) return { found: [], tried: 0, searched };
    // the thread is handed back every few milliseconds, also while the value points are made (about 1,900 point additions) and added to each
    // blinding below, so no stretch of this search holds it for a third of a second
    let t0 = Date.now();
    const breathe = async () => { if (Date.now() - t0 > 12) { await handBack(); t0 = Date.now(); } };
    const owners = assets.map((asset) => ({ asset, idBytes: hexToBytes(asset.assetId).subarray(0, 32), notes: Array.from({ length: destIndexes }, (_, i) => {
      const dn = pool.deriveNote(p, asset.assetId, i); const owner = pool.nkToOwner(dn.secret);
      return { i, secret: dn.secret, owner, ownerBytes: hexToBytes(owner) };
    }) }));
    // The nullifiers go in chunks. With workers, each chunk is searched there; a chunk they did not answer (no Workers, one that failed or took too
    // long) is searched here, as the whole walk always was, so what is found never depends on the workers.
    const chunks = [];
    for (let i = 0; i < nulls.length; i += BRIDGE_CHUNK) chunks.push(nulls.slice(i, i + BRIDGE_CHUNK));
    let said = [];
    if (bridgeWorkers && nulls.length >= BRIDGE_MIN) {
      try { said = (await bridgeWorkers({ p, owners, values, roundValues, maxExp, most }, chunks)) || []; } catch { said = []; }
    }
    let pts = null;
    const found = [];
    let tried = 0;
    for (let i = 0; i < chunks.length; i++) {
      let r = said[i];
      if (!r || !Array.isArray(r.found) || !Number.isFinite(r.tried)) {
        if (!here) return null;
        pts ||= await valuePoints({ H, values, roundValues, maxExp, most, breathe });
        r = await walkNullifiers({ G, keccak256, deriveBlinding: deriveBridgeMintBlinding, p, owners, pts, nulls: chunks[i], breathe });
      }
      found.push(...r.found);
      tried += r.tried;
    }
    return { found, tried, searched };
  }
  const _bridgeMintRecovery = makeBridgeMintRecovery({ hmac, sha256, curveOrder });
  const deriveBridgeMintBlinding = (privKey, nullifier) => _bridgeMintRecovery.deriveBridgeMintBlinding({ privkey: privKey, nullifier });

  function scanCbtcNotes({ priv, anchors, locks, cbtcAsset, slotOf, rec }) {
    const p = privBytes(priv);
    const blindings = anchors.map((a) => ({ a, b: rec.deriveCbtcNoteBlinding({ privkey: p, anchorOutpoint: rec.anchorBytes(a.txid, a.vout), outputIndex: 0 }) }));
    const byValue = new Map();
    for (const lock of locks) { const v = BigInt(lock.vBtc); (byValue.get(v) || byValue.set(v, []).get(v)).push(lock); }
    const found = [], seen = new Set();
    for (const [v, list] of byValue) {
      for (const { a, b } of blindings) {
        const { cx, cy } = pool.commitXY(v, b);
        const leaf = pool.leaf(cbtcAsset, cx, cy, ZERO32);
        if (seen.has(lc(leaf)) || slotOf(leaf) == null) continue;
        seen.add(lc(leaf));
        found.push({ value: v, blinding: w32(b), secret: ZERO32, asset: cbtcAsset, owner: ZERO32, cx, cy, leaf, anchor: a, lockOutpoint: list.length === 1 ? list[0].outpoint : null });
      }
    }
    return found;
  }

  function deriveFarmPositions({ bonded, pools, anchors, manager, lpBondPosition }) {
    const c32 = '0x' + '00'.repeat(12) + strip0x(manager).toLowerCase();
    const byPid = new Map();
    for (const b of bonded) {
      const pl = (pools || []).find((x) => Number(x.pid) === Number(b.pid));
      if (!pl) continue;
      let e = byPid.get(Number(b.pid));
      if (!e) byPid.set(Number(b.pid), (e = { lpAsset: lc(pl.lpAsset), byReceipt: new Map(), shares: new Set() }));
      e.byReceipt.set(lc(b.receipt), b); e.shares.add(BigInt(b.shares));
    }
    const matched = new Map();
    for (const a of anchors) {
      for (const e of byPid.values()) {
        const keys = lpBondPosition({ controller: manager, lpAsset: e.lpAsset, anchorLeaf: a.leaf });
        for (const s of e.shares) {
          const rl = lc(pool.farmReceiptLeaf(c32, e.lpAsset, s, keys.owner, keys.nonce));
          const b = e.byReceipt.get(rl);
          if (b && !matched.has(rl)) matched.set(rl, { receiptLeaf: rl, pid: Number(b.pid), lpAsset: e.lpAsset, shares: BigInt(b.shares), unlockAt: b.unlockAt, anchorLeaf: a.leaf });
        }
      }
    }
    const unresolved = bonded.filter((b) => !matched.has(lc(b.receipt))).map((b) => ({ receiptLeaf: lc(b.receipt), pid: Number(b.pid), shares: BigInt(b.shares) }));
    return { found: [...matched.values()], unresolved };
  }

  // A stand-alone farm emits no Bonded event, so a position in one is found in the settle that opened it: that settle's public values carry the bond's
  // shares and receipt leaf (a cdpMints entry with the receipt sentinel and no debt, read by decodeCdpFields). An entry is this wallet's when one of its
  // own spent notes, taken as the bond's anchor, re-derives the entry's receipt leaf (and its published owner, when it has one): the leaf is the proof, so a
  // settle that holds other people's entries yields none of theirs.
  function deriveStandalonePositions({ mints, standalone, anchors, lpBondPosition }) {
    const RECEIPT = '0x' + '00'.repeat(31) + '01';
    const soloOf = new Map((standalone || []).map((f) => [lc(f.controller), f]));
    const found = [];
    for (const m of mints || []) {
      const f = soloOf.get(lc(m.controller));
      if (!f || lc(m.positionLeaf) !== RECEIPT || BigInt(m.debtValue) !== 0n || !m.legs || m.legs.length !== 1) continue;
      const lpAsset = lc(f.lpAsset);
      if (lc(m.legs[0].asset) !== lpAsset) continue;
      const shares = BigInt(m.legs[0].value), want = lc(m.rateSnapshot), c32 = '0x' + '00'.repeat(12) + strip0x(f.controller).toLowerCase();
      for (const a of anchors || []) {
        const keys = lpBondPosition({ controller: f.controller, lpAsset, anchorLeaf: a.leaf });
        if (BigInt(m.owner || 0) !== 0n && lc(keys.owner) !== lc(m.owner)) continue;
        if (lc(pool.farmReceiptLeaf(c32, lpAsset, shares, keys.owner, keys.nonce)) !== want) continue;
        found.push({ receiptLeaf: want, lpAsset, controller: f.controller, shares, anchorLeaf: a.leaf, owner: keys.owner, nonce: keys.nonce, ownerPriv: keys.ownerPriv });
        break;
      }
    }
    return found;
  }

  function decodeCdpFields(publicValuesHex) {
    const outer = strip0x(publicValuesHex);
    const data = outer.slice(Number(u256At(outer, 0)) * 2);
    const legsAt = (base, headOff) => {
      const off = base + Number(u256At(data, base + headOff * 32));
      const n = Number(u256At(data, off));
      if (n > OUTPUT_FIELD_CAP) throw new Error('settle array out of range');
      const out = [];
      for (let i = 0; i < n; i++) out.push({ asset: '0x' + hexWord(data, off + 32 + i * 64), value: u256At(data, off + 32 + i * 64 + 32) });
      return out;
    };
    const dynArray = (field, take) => {
      const arr = Number(u256At(data, field * 32));
      const n = Number(u256At(data, arr));
      if (n > OUTPUT_FIELD_CAP) throw new Error('settle array out of range');
      const out = [];
      for (let i = 0; i < n; i++) out.push(take(arr + 32 + Number(u256At(data, arr + 32 + i * 32))));
      return out;
    };
    return {
      mints: dynArray(22, (at) => ({
        controller: '0x' + hexWord(data, at).slice(24), debtAsset: '0x' + hexWord(data, at + 32), debtValue: u256At(data, at + 64),
        positionLeaf: '0x' + hexWord(data, at + 96), rateSnapshot: '0x' + hexWord(data, at + 128), legs: legsAt(at, 5), owner: '0x' + hexWord(data, at + 192),
      })),
      closes: (() => {
        try {
          return dynArray(23, (at) => ({
            controller: '0x' + hexWord(data, at).slice(24), debtValue: u256At(data, at + 32), repaid: u256At(data, at + 64), rateSnapshot: '0x' + hexWord(data, at + 96),
            positionNullifier: '0x' + hexWord(data, at + 128), legs: legsAt(at, 5),
          }));
        } catch { return []; }
      })(),
      topups: dynArray(25, (at) => ({
        controller: '0x' + hexWord(data, at).slice(24), debtValue: u256At(data, at + 32), rateSnapshot: '0x' + hexWord(data, at + 64),
        oldPositionNullifier: '0x' + hexWord(data, at + 96), newPositionLeaf: '0x' + hexWord(data, at + 128), oldLegs: legsAt(at, 5), newLegs: legsAt(at, 6),
      })),
    };
  }

  async function walkCdpPositions({ priv, controller, positionEvents, getTxInput, positionIndexOf, gap = 20, maxNonce = 512 }) {
    const owners = new Map();
    const derive = (k) => {
      const ownerPriv = derivePositionOwnerPriv({ hmac, sha256, curveOrder }, priv, controller, k);
      const owner = '0x' + bytesToHex(secp.getPublicKey(hexToBytes(ownerPriv), true).subarray(1));
      owners.set(lc(owner), { keyNonce: k, ownerPriv, owner });
    };
    let nextDerived = 0;
    const ensure = (upTo) => { for (; nextDerived <= upTo && nextDerived <= maxNonce; nextDerived++) derive(nextDerived); };
    ensure(gap);
    const debtAsset = cdp.debtAssetId(controller);
    const leafOf = (c, d, owner, debtValue, rate, legs) => {
      const sorted = [...legs].sort((a, b) => (BigInt(a.asset) < BigInt(b.asset) ? -1 : BigInt(a.asset) > BigInt(b.asset) ? 1 : 0));
      return cdp.positionLeaf(c, d, cdp.basketRoot(sorted.map((l) => cdp.basketLeg(l.asset, BigInt(l.value)))), BigInt(debtValue), rate, owner, ZERO32);
    };
    const lineage = new Map();
    const positions = [];
    const skipped = [];
    const seenTx = new Set();
    let farthest = -1;
    for (const ev of positionEvents) {
      const txHash = lc(ev.txHash);
      if (!txHash || seenTx.has(txHash)) continue;
      seenTx.add(txHash);
      let calls = null;
      try { const input = await getTxInput(txHash); calls = input ? lockScan.decodeSettleCalls(input) : null; } catch { calls = null; }
      if (!calls) { skipped.push({ txHash, reason: 'settle calldata unavailable' }); continue; }
      for (const call of calls.calls) {
        let f; try { f = decodeCdpFields(call.publicValues); } catch { continue; }
        for (const m of f.mints) {
          if (lc(m.controller) !== lc(controller)) continue;
          const mine = owners.get(lc(m.owner));
          if (!mine) continue;
          const legs = m.legs.map((l) => ({ asset: l.asset, value: l.value.toString() }));
          if (lc(leafOf(controller, debtAsset, m.owner, m.debtValue, m.rateSnapshot, legs)) !== lc(m.positionLeaf)) continue;
          const rec = { controller, keyNonce: mine.keyNonce, positionOwner: mine.owner, positionOwnerPriv: mine.ownerPriv, debtValue: m.debtValue.toString(), nonce: ZERO32, rateSnapshot: m.rateSnapshot, basket: legs, positionLeaf: m.positionLeaf, openedIn: txHash };
          positions.push(rec); lineage.set(lc(m.positionLeaf), rec);
          farthest = Math.max(farthest, mine.keyNonce); ensure(farthest + gap);
        }
        for (const t of f.topups) {
          const prevLeaf = [...lineage.keys()].find((l) => lc(cdp.positionNullifier(l)) === lc(t.oldPositionNullifier));
          if (!prevLeaf) continue;
          const prev = lineage.get(prevLeaf);
          const legs = t.newLegs.map((l) => ({ asset: l.asset, value: l.value.toString() }));
          if (lc(leafOf(controller, debtAsset, prev.positionOwner, t.debtValue, t.rateSnapshot, legs)) !== lc(t.newPositionLeaf)) continue;
          lineage.delete(prevLeaf);
          const rec = { ...prev, basket: legs, debtValue: t.debtValue.toString(), rateSnapshot: t.rateSnapshot, positionLeaf: t.newPositionLeaf, openedIn: txHash };
          positions.push(rec); lineage.set(lc(t.newPositionLeaf), rec);
        }
      }
    }
    const live = positions.filter((r) => lineage.get(lc(r.positionLeaf)) === r);
    for (const r of positions) r.positionIndex = positionIndexOf ? positionIndexOf(r.positionLeaf) : null;
    return { positions: live, allOpened: positions, nextKeyNonce: farthest + 1, skipped };
  }
  const MAX_U64 = (1n << 64n) - 1n;
  const keyDeps = { hmac, sha256, curveOrder };
  let _round = null;
  const _hCache = new Map();
  const roundTable = () => {
    if (_round) return _round;
    _round = new Map();
    for (let p = 1n; p <= MAX_U64; p *= 10n) {
      const base = H.multiply(p);
      let acc = base;
      for (let m = 1n; m < 100n; m++) { const v = m * p; if (v <= MAX_U64 && !_round.has(v)) _round.set(v, acc); acc = acc.add(base); }
    }
    return _round;
  };
  const hPoint = (v) => {
    const r = _round && _round.get(v);
    if (r) return r;
    let c = _hCache.get(v);
    if (!c) _hCache.set(v, (c = H.multiply(v)));
    return c;
  };
  const putWord = (buf, off, n) => { const h = n.toString(16).padStart(64, '0'); for (let i = 0; i < 32; i++) buf[off + i] = parseInt(h.substr(i * 2, 2), 16); };

  function netCandidates(base) {
    base = BigInt(base);
    if (base <= 0n || base > MAX_U64) return [];
    const Hb = hPoint(base);
    const out = [{ v: base, P: Hb }];
    for (const [f, Pf] of roundTable()) if (f < base) out.push({ v: base - f, P: Hb.add(Pf.negate()) });
    return out;
  }

  function tryDerived({ priv, anchor, role, index = 0, assets, values, want }) {
    const k = deriveOutputKeys(keyDeps, priv, anchor, role, index);
    const owner = pool.nkToOwner(k.nk);
    const Gr = G.multiply(k.blinding);
    const buf = new Uint8Array(128);
    buf.set(hexToBytes(owner), 96);
    const assetBytes = assets.map((a) => [a, hexToBytes(w32(a))]);
    const out = [];
    for (const c of values) {
      const v = typeof c === 'bigint' ? c : c.v;
      if (v <= 0n || v > MAX_U64) continue;
      const a = (typeof c === 'bigint' ? hPoint(v) : c.P).add(Gr).toAffine();
      putWord(buf, 32, a.x); putWord(buf, 64, a.y);
      for (const [asset, ab] of assetBytes) {
        buf.set(ab, 0);
        const leaf = '0x' + bytesToHex(keccak256(buf));
        if (want(leaf)) out.push({ value: v, blinding: k.blindingHex, secret: k.nk, asset, owner, cx: w32(a.x), cy: w32(a.y), leaf, role, index, anchor });
      }
    }
    return out;
  }

  function decodeOutputFields(publicValuesHex) {
    const outer = strip0x(publicValuesHex);
    const data = outer.slice(Number(u256At(outer, 0)) * 2);
    const arrayAt = (field, width, take) => {
      const off = Number(u256At(data, field * 32));
      const n = Number(u256At(data, off));
      if (n > OUTPUT_FIELD_CAP) throw new Error('settle array out of range');
      const out = [];
      for (let i = 0; i < n; i++) out.push(take((k) => '0x' + hexWord(data, off + 32 + (i * width + k) * 32)));
      return out;
    };
    const big = (h) => BigInt(h);
    const cdpF = decodeCdpFields(publicValuesHex);
    return {
      nullifiers: arrayAt(3, 1, (at) => at(0)),
      deposits: arrayAt(5, 1, (at) => at(0)),
      withdrawals: arrayAt(6, 3, (at) => ({ asset: at(0), value: big(at(2)) })),
      fees: arrayAt(7, 2, (at) => ({ asset: at(0), value: big(at(1)) })),
      swaps: arrayAt(13, 7, (at) => ({ poolId: at(0), aPre: big(at(1)), bPre: big(at(2)), aPost: big(at(3)), bPost: big(at(4)), cutA: big(at(5)), cutB: big(at(6)) })),
      liquidity: arrayAt(14, 7, (at) => ({ poolId: at(0), aPre: big(at(1)), bPre: big(at(2)), sharesPre: big(at(3)), aPost: big(at(4)), bPost: big(at(5)), sharesPost: big(at(6)) })),
      lockNullifiers: arrayAt(18, 1, (at) => at(0)),
      mints: cdpF.mints, closes: cdpF.closes, topups: cdpF.topups,
    };
  }

  function publicAmounts(f) {
    const D = new Set(), F = new Set(), assets = new Set();
    const absd = (a, b) => (a > b ? a - b : b - a);
    for (const w of f.withdrawals) { D.add(w.value); assets.add(lc(w.asset)); }
    for (const x of f.fees) { F.add(x.value); assets.add(lc(x.asset)); }
    for (const s of f.swaps) { D.add(absd(s.aPre, s.aPost)); D.add(absd(s.bPre, s.bPost)); F.add(s.cutA); F.add(s.cutB); }
    for (const l of f.liquidity) { D.add(absd(l.aPre, l.aPost)); D.add(absd(l.bPre, l.bPost)); D.add(absd(l.sharesPre, l.sharesPost)); }
    for (const m of f.mints) { D.add(m.debtValue); assets.add(lc(m.debtAsset)); for (const l of m.legs) { D.add(l.value); assets.add(lc(l.asset)); } }
    for (const c of f.closes) { D.add(c.debtValue); D.add(c.repaid); for (const l of c.legs) { D.add(l.value); assets.add(lc(l.asset)); } }
    D.delete(0n); F.delete(0n);
    return { D: [...D], F: [...F], assets: [...assets] };
  }

  const TX_ROLES = [['change', [0, 1]], ['send', [0]], ['exit', [0]], ['lpShare', [0]], ['lpOut', [0, 1]], ['swapOut', [0]], ['cdpDebt', [0]], ['cdpRelease', [0, 1, 2, 3]]];

  async function walkDerivedOutputs({ priv, parents = [], deposits = [], tx, knownLeaves, getTxInput, assets = [], lpShareOf = null, roundValues = true, maxTxs = 4000 }) {
    const found = [], skipped = [];
    const seen = new Set([...(knownLeaves || [])].map(lc));
    const decoded = new Map();
    const decodeTx = async (h) => {
      if (!decoded.has(h)) {
        let calls = null;
        try { const input = await getTxInput(h); calls = input ? lockScan.decodeSettleCalls(input) : null; } catch { calls = null; }
        decoded.set(h, calls);
      }
      return decoded.get(h);
    };
    const pending = new Map();
    const enqueue = (h, a) => { if (!h) return; let l = pending.get(h); if (!l) pending.set(h, (l = [])); l.push(a); };
    for (const p of parents) enqueue(tx.txOfNullifier.get(lc(p.nullifier)), { anchor: p.nullifier, asset: p.asset, value: BigInt(p.value), kind: 'nullifier' });
    for (const d of deposits) if (d.txHash) enqueue(lc(d.txHash), { anchor: d.depositId, asset: d.asset, value: BigInt(d.value), kind: 'deposit' });
    const ord = (h) => (tx.order && tx.order.has(h) ? tx.order.get(h) : Infinity);
    for (let n = 0; pending.size && n < maxTxs; n++) {
      let h = null;
      for (const k of pending.keys()) if (h === null || ord(k) < ord(h)) h = k;
      const anchors = pending.get(h); pending.delete(h);
      const fresh = (tx.leavesOfTx.get(h) || []).filter((lf) => !seen.has(lf));
      if (!fresh.length) continue;
      const calls = await decodeTx(h);
      if (!calls) { skipped.push({ txHash: h, reason: 'settle calldata unavailable' }); continue; }
      const want = new Set(fresh);
      const wanted = (lf) => want.has(lf) && !seen.has(lf);
      const searchRound = roundValues && !(tx.leavesOfTx.get(h) || []).some((lf) => seen.has(lf));
      for (const call of calls.calls) {
        let f; try { f = decodeOutputFields(call.publicValues); } catch { continue; }
        const mine = anchors.filter((a) => (a.kind === 'deposit' ? f.deposits : f.nullifiers).some((x) => lc(x) === lc(a.anchor)));
        if (!mine.length) continue;
        const { D, F, assets: named } = publicAmounts(f);
        const D0 = [0n, ...D], F0 = [0n, ...F];
        const lpAssets = lpShareOf ? f.liquidity.map((l) => lpShareOf(l.poolId)) : [];
        const outAssets = [...new Set([...assets, ...named, ...lpAssets].map(lc))];
        const parentValues = new Map();
        for (const a of mine) { const k = lc(a.asset); if (!parentValues.has(k)) parentValues.set(k, []); parentValues.get(k).push(a.value); }
        for (const a of mine) {
          const groups = [...parentValues].map(([asset, vals]) => ({ asset, vals, psum: vals.reduce((x, y) => x + y, 0n) }));
          const gen = {
            change: () => groups.map((g) => {
              const vs = new Set();
              for (const p of new Set([...g.vals, g.psum])) for (const d of D0) for (const fe of F0) { const v = p - d - fe; if (v > 0n) vs.add(v); }
              return { assets: [g.asset], values: [...vs] };
            }),
            send: () => groups.map((g) => {
              const vs = new Set(F0.map((fe) => g.psum - fe).filter((v) => v > 0n));
              if (searchRound) for (const v of roundTable().keys()) if (v < g.psum) vs.add(v);
              return { assets: [g.asset], values: [...vs] };
            }),
            exit: () => groups.map((g) => ({ assets: [g.asset], values: F0.map((fe) => g.psum - fe).filter((v) => v > 0n) })),
            lpShare: () => [{ assets: lpAssets, values: pubOut(D, F0) }],
            lpOut: () => [{ assets: outAssets, values: pubOut(D, F0) }],
            swapOut: () => [{ assets: outAssets, values: pubOut(D, F0) }],
            cdpDebt: () => [{ assets: outAssets, values: pubOut(D, F0) }],
            cdpRelease: () => [{ assets: outAssets, values: pubOut(D, F0) }],
          };
          for (const [role, indexes] of TX_ROLES) {
            for (const g of gen[role]()) {
              if (!g.assets.length || !g.values.length) continue;
              for (const index of indexes) {
                if (![...want].some((lf) => !seen.has(lf))) break;
                const hits = tryDerived({ priv, anchor: a.anchor, role, index, assets: g.assets, values: g.values, want: wanted });
                if (role === 'send') {
                  const grp = groups.find((x) => lc(x.asset) === lc(g.assets[0]));
                  for (const hit of [...hits]) hits.push(...tryDerived({ priv, anchor: a.anchor, role: 'change', index: 0, assets: g.assets, values: F0.map((fe) => grp.psum - fe - hit.value), want: wanted }));
                }
                for (const hit of hits) {
                  if (seen.has(lc(hit.leaf))) continue;
                  seen.add(lc(hit.leaf));
                  found.push({ ...hit, txHash: h });
                  const nu = pool.nativeNu(hit.owner, hit.secret, hit.leaf);
                  enqueue(tx.txOfNullifier.get(lc(nu)), { anchor: nu, asset: hit.asset, value: hit.value, kind: 'nullifier' });
                }
              }
            }
          }
        }
      }
    }
    return { found, skipped };
  }
  const pubOut = (D, F0) => {
    const vs = new Set();
    for (const d of D) for (const fe of F0) { const v = d - fe; if (v > 0n) vs.add(v); }
    return [...vs];
  };

  function walkDirectOutputs({ priv, jobs, isLeaf, known }) {
    const found = [];
    for (const j of jobs) {
      const hits = tryDerived({ priv, anchor: j.anchor, role: j.role, index: j.index || 0, assets: j.assets, values: j.values, want: (lf) => isLeaf(lf) && !(known && known.has(lc(lf))) });
      for (const h of hits) found.push({ ...h, ...(j.meta || {}) });
    }
    return { found };
  }

  async function locateDepositTx({ deposits, events, getTxInput, maxTxs = 64, perDeposit = 24 }) {
    const evs = events || [];
    const wrapAt = new Map();
    evs.forEach((e, i) => { if (e && e.type === 'Wrap') wrapAt.set(lc(e.depositId), i); });
    const consumedBy = new Map();
    let fetched = 0;
    const idsOf = async (h) => {
      if (consumedBy.has(h)) return consumedBy.get(h);
      if (fetched >= maxTxs) return null;
      fetched++;
      let ids = null;
      try {
        const input = await getTxInput(h);
        const calls = input ? lockScan.decodeSettleCalls(input) : null;
        if (calls) { ids = new Set(); for (const c of calls.calls) { try { for (const d of decodeOutputFields(c.publicValues).deposits) ids.add(lc(d)); } catch { } } }
      } catch { ids = null; }
      consumedBy.set(h, ids);
      return ids;
    };
    const out = new Map();
    for (const d of deposits) {
      const at = wrapAt.get(lc(d.depositId));
      if (at == null) continue;
      const tried = new Set();
      for (let i = at; i < evs.length && tried.size < perDeposit; i++) {
        const e = evs[i];
        if (!e || e.type !== 'LeavesInserted' || !e.txHash) continue;
        const h = lc(e.txHash);
        if (tried.has(h)) continue;
        tried.add(h);
        const ids = await idsOf(h);
        if (ids && ids.has(lc(d.depositId))) { out.set(lc(d.depositId), h); break; }
      }
    }
    return out;
  }

  // `points`: for each of `lockMemos`, the shared point of its key with mine, where it has been worked out already (scan-fast.js)
  function openSentLocks({ senderPriv, lockLeaves, lockMemos, lockMemoCandidates, points }) {
    const RECIPIENT_MEMO = 33 + 112;
    const out = [];
    for (let i = 0; i < lockLeaves.length; i++) {
      const cand = lockMemoCandidates && lockMemoCandidates[i];
      for (const m of (cand && cand.length ? cand : [lockMemos[i]])) {
        if (!m) continue;
        const b = hexToBytes(m);
        if (b.length < RECIPIENT_MEMO + 177) continue;
        const opened = airdrop.openStealthSenderTail({ senderPriv, ephemeralPub: '0x' + bytesToHex(b.subarray(0, 33)), leaf: lockLeaves[i], tailHex: '0x' + bytesToHex(b.subarray(RECIPIENT_MEMO)), point: cand && cand.length ? null : points?.[i] });
        if (opened) { out.push({ ...opened, leaf: lockLeaves[i], lIndex: i, ephemeralPub: '0x' + bytesToHex(b.subarray(0, 33)) }); break; }
      }
    }
    return out;
  }

  return { txIndex, walkWraps, walkWrapsSliced, newWrapMemo, decodeExitFields, decodeOutputFields, walkChange, walkBridgeMints, deriveBridgeMintBlinding, scanCbtcNotes, deriveFarmPositions, deriveStandalonePositions, decodeCdpFields, walkCdpPositions, openSentLocks, tryDerived, netCandidates, walkDerivedOutputs, walkDirectOutputs, locateDepositTx };
}
