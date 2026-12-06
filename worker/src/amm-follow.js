// Pools whose record follows the reflection. The scan does not apply an op to such a pool; it notes the op, and once the reflection's
// attested state covers its block, the outcome is read from that state: which note the op onboarded (a receipt, a refund, a share), checked
// leaf by leaf against the attested note tree, and the pool's reserves and shares taken from the attested pool registry. So the record says
// what reflection says, at the attested height, and nothing it does not.

const AMM_FOLLOW_OPCODES = new Set([0x2d, 0x2e, 0x2f, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x3b, 0x3e]);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const strip = (h) => String(h || '').toLowerCase().replace(/^0x/, '');
const ZERO32 = '00'.repeat(32);

// Does an AMM payload touch one of `pools` ({ id, a, b } in hex)? By the pool id, or by both of its assets (an add or a remove names only the pair).
export function ammFollowMatch(opcode, payload, pools) {
  if (!AMM_FOLLOW_OPCODES.has(opcode) || !payload || !pools.length) return null;
  const h = hex(payload);
  for (const p of pools) if (h.includes(p.id) || (h.includes(p.a) && h.includes(p.b))) return p.id;
  return null;
}
export const ammFollowOpKey = (network, poolId, h, txIndex, txid) => `ammfollow:op:${network}:${poolId}:${String(h).padStart(10, '0')}:${String(txIndex).padStart(6, '0')}:${txid}`;
export const ammFollowOpPrefix = (network, poolId) => `ammfollow:op:${network}:${poolId}:`;
export const ammFollowStateKey = (network, poolId) => `ammfollow:state:${network}:${poolId}`;

const p2trXonly = (spk) => (/^5120[0-9a-f]{64}$/.test(strip(spk)) ? strip(spk).slice(4) : ZERO32);

// The pure part: replay the noted ops of one pool, oldest first, against the reflection's prior pool state, deciding each by the leaves the
// attested note tree holds. Returns the records to write, the pool the replay reaches, and whether it agrees with the attested registry.
//   prior      { reserveA, reserveB, totalShares, assetA, assetB, feeBps } as the registry had it at the last followed height
//   ops        [{ txid, h, opcode, payload: Uint8Array, vout: [scriptpubkey hex...] }] in chain order
//   leaves     Set of '0x…' note leaves (the attested tree)
//   attested   the registry's pool at the attested height
//   kit        makeConfidentialPool(…)
//   decode     { swapVar(payload), lpAdd(payload) } the worker's decoders
//   lpAsset    the pool's LP asset id (hex)
export function ammFollowReplay({ prior, ops, leaves, attested, kit, decode, lpAsset }) {
  let ra = BigInt(prior.reserveA), rb = BigInt(prior.reserveB), shares = BigInt(prior.totalShares);
  const A = strip(prior.assetA), B = strip(prior.assetB), fee = Number(prior.feeBps || 0);
  const has = (leaf) => leaves.has(String(leaf).toLowerCase());
  const records = [], unresolved = [];
  for (const op of ops) {
    if (op.opcode === 0x32) {
      const sv = decode.swapVar(op.payload);
      if (!sv) { records.push({ txid: op.txid, kind: 'swap', rec: { h: op.h, pool_id: op.poolId, outcome: 'skipped' } }); continue; }
      const dir = Number(sv.direction), din = BigInt(sv.delta_in), tip = BigInt(sv.tip_amount || 0);
      const [rIn, rOut, aIn, aOut] = dir === 0 ? [ra, rb, A, B] : [rb, ra, B, A];
      const r = BigInt('0x' + strip(sv.r_receipt));
      let out = 0n;
      try { out = kit.getAmountOut(din, rIn, rOut, fee); } catch { out = 0n; }
      const rc = out > 0n ? kit.commitXY(out, r) : null;
      const receiptLeaf = rc ? kit.btcNoteLeaf('0x' + aOut, rc.cx, rc.cy, '0x' + p2trXonly(op.vout[1])) : null;
      const cin = kit.decompressCommitment('0x' + strip(sv.c_in_secp));
      const refundLeaf = kit.btcNoteLeaf('0x' + aIn, cin.cx, cin.cy, '0x' + p2trXonly(op.vout[3]));
      if (receiptLeaf && has(receiptLeaf)) {
        if (dir === 0) { ra += din; rb -= out; } else { rb += din; ra -= out; }
        const sentinel = /^0*$/.test(strip(sv.c_change_or_sentinel));
        records.push({ txid: op.txid, kind: 'swap', rec: {
          h: op.h, pool_id: op.poolId, outcome: 'execute', delta_out_actual: out.toString(), quoted_delta_out: String(sv.delta_out),
          receipt: { asset_id: aOut, commitment: strip(kit.compressXY(rc.cx, rc.cy)) },
          change: sentinel ? null : { asset_id: aIn, commitment: strip(sv.c_change_or_sentinel) },
        } });
      } else if (has(refundLeaf)) {
        records.push({ txid: op.txid, kind: 'swap', rec: {
          h: op.h, pool_id: op.poolId, outcome: 'passthrough', pass_reason: 'returned', refund_amount: (din + tip).toString(),
          receipt: { asset_id: aIn, commitment: strip(sv.c_in_secp) }, change: null,
        } });
      } else {
        records.push({ txid: op.txid, kind: 'swap', rec: { h: op.h, pool_id: op.poolId, outcome: 'skipped' } });
      }
    } else if (op.opcode === 0x2d) {
      // As the guest's fold_lp_add (variant 0): the pool mints what it computes at its current reserves; an expired add, or one the pool has
      // moved below the share floor it signed, comes back whole at the refund outputs (vout 1/2); an add whose inputs reflection does not
      // track folds nothing. Each case is told apart by the note the attested tree holds.
      const la = decode.lpAdd(op.payload);
      if (!la || Number(la.variant) !== 0) { unresolved.push(op.txid); continue; }
      const swapped = strip(la.asset_a) !== A;
      const dA = BigInt(swapped ? la.delta_b : la.delta_a), dB = BigInt(swapped ? la.delta_a : la.delta_b);
      let minted = 0n;
      try { minted = kit.lpAddShares(shares, dA, dB, ra, rb); } catch { minted = 0n; }
      const rShare = BigInt('0x' + strip(la.share_r));
      const sc = minted > 0n ? kit.commitXY(minted, rShare) : null;
      const shareLeaf = sc ? kit.btcNoteLeaf('0x' + strip(lpAsset), sc.cx, sc.cy, '0x' + p2trXonly(op.vout[0])) : null;
      const refund = (vout, asset, amount, blind) => {
        if (!blind) return null;
        const c = kit.commitXY(BigInt(amount), BigInt('0x' + strip(blind)));
        return { vout, asset, amount: String(amount), leaf: kit.btcNoteLeaf('0x' + strip(asset), c.cx, c.cy, '0x' + p2trXonly(op.vout[vout])), commitment: strip(kit.compressXY(c.cx, c.cy)) };
      };
      const rfA = refund(1, la.asset_a, la.delta_a, la.refund_a_blinding), rfB = refund(2, la.asset_b, la.delta_b, la.refund_b_blinding);
      if (shareLeaf && has(shareLeaf)) {
        ra += dA; rb += dB; shares += minted;
        records.push({ txid: op.txid, kind: 'op', rec: { h: op.h, op: 'lp_add', pool_id: op.poolId,
          outputs: [{ vout: 0, asset_id: strip(lpAsset), amount: minted.toString(), commitment: strip(kit.compressXY(sc.cx, sc.cy)) }] } });
      } else if (rfA && rfB && has(rfA.leaf) && has(rfB.leaf)) {
        records.push({ txid: op.txid, kind: 'refund', rec: { h: op.h, op: 'lp_add_refund', pool_id: op.poolId,
          outputs: [rfA, rfB].map(({ vout, asset, amount, commitment }) => ({ vout, asset_id: strip(asset), amount, commitment })) } });
      } else {
        records.push({ txid: op.txid, kind: 'none' });
      }
    } else if (op.opcode === 0x2e && decode.lpRemove) {
      // As the guest's fold_lp_remove: paid from the pool as it stands, floor(R·s/S) of each side, under the envelope's own blindings; a leg
      // that rounds to nothing re-mints the burned shares at vout 2 instead; a remove reflection did not take folds nothing.
      const rm = decode.lpRemove(op.payload);
      if (!rm) { unresolved.push(op.txid); continue; }
      const sa = BigInt(rm.share_amount);
      const swapped = strip(rm.asset_a) !== A;
      const [rA, rB] = swapped ? [rm.r_recv_b, rm.r_recv_a] : [rm.r_recv_a, rm.r_recv_b];
      const payA = shares > 0n ? (ra * sa) / shares : 0n, payB = shares > 0n ? (rb * sa) / shares : 0n;
      const note = (vout, asset, amount, blind) => {
        const c = kit.commitXY(amount, BigInt('0x' + strip(blind)));
        return { vout, asset_id: strip(asset), amount: amount.toString(), commitment: strip(kit.compressXY(c.cx, c.cy)), leaf: kit.btcNoteLeaf('0x' + strip(asset), c.cx, c.cy, '0x' + p2trXonly(op.vout[vout])) };
      };
      const strip1 = ({ leaf, ...x }) => x;
      if (payA > 0n && payB > 0n) {
        // the two withdrawn notes, at vout 0/1 in the pool's order (or the wire order, whichever the tree holds)
        const pairs = [[note(0, A, payA, rA), note(1, B, payB, rB)], [note(0, B, payB, rB), note(1, A, payA, rA)]];
        const hit = pairs.find(([x, y]) => has(x.leaf) && has(y.leaf));
        if (hit) {
          ra -= payA; rb -= payB; shares -= sa;
          records.push({ txid: op.txid, kind: 'op', rec: { h: op.h, op: 'lp_remove', pool_id: op.poolId, outputs: hit.map(strip1) } });
        } else records.push({ txid: op.txid, kind: 'none' });
      } else {
        const back = note(2, lpAsset, sa, rA);
        if (has(back.leaf)) records.push({ txid: op.txid, kind: 'op', rec: { h: op.h, op: 'lp_remove', pool_id: op.poolId, outputs: [strip1(back)] } });
        else records.push({ txid: op.txid, kind: 'none' });
      }
    } else {
      unresolved.push(op.txid);
    }
  }
  const reached = { reserveA: ra.toString(), reserveB: rb.toString(), totalShares: shares.toString() };
  const agrees = !!attested && reached.reserveA === String(attested.reserveA) && reached.reserveB === String(attested.reserveB) && reached.totalShares === String(attested.totalShares);
  return { records, reached, agrees, unresolved };
}

// The KV part, run by one service: for each followed pool, take the noted ops the attested state now covers and settle them.
//   deps: { kv, scanRaw(), kit, decode, fetchTx(txid) → esplora tx, poolGet, poolPut, swapAcceptedPut, opAcceptedPut, markApplied, log }
export async function ammFollowRun(network, followed, deps) {
  const raw = await deps.scanRaw();
  if (!raw) return { ok: false, reason: 'no attested state' };
  const snap = JSON.parse(raw).snapshot;
  if (!snap || !snap.height) return { ok: false, reason: 'no attested height' };
  const height = Number(snap.height);
  let leaves = null;
  const out = [];
  for (const poolId of followed) {
    const gp = (snap.pools || []).find((p) => strip(p.poolId) === poolId);
    const rec = await deps.poolGet(poolId);
    if (!rec) continue;
    const stKey = ammFollowStateKey(network, poolId);
    const st = await deps.kv.get(stKey, 'json');
    if (!gp) {
      if (!st || !st.missing) deps.log(`[amm-follow] ${poolId.slice(0, 12)}: no reflection record for this pool at ${height}; it stays held`);
      await deps.kv.put(stKey, JSON.stringify({ ...(st || {}), missing: true, height }));
      out.push({ poolId, held: true });
      continue;
    }
    if (st && Number(st.height) >= height) { out.push({ poolId, upToDate: true }); continue; }
    // the noted ops this attested state covers
    const prefix = ammFollowOpPrefix(network, poolId), keys = [];
    for (let cursor, more = true; more;) {
      const page = await deps.kv.list({ prefix, cursor });
      for (const k of page.keys) keys.push(k.name);
      cursor = page.list_complete ? undefined : page.cursor; more = !!cursor;
    }
    keys.sort();
    const fromH = st ? Number(st.height) : Number(rec.follow_height || 0);
    const due = keys.filter((k) => { const h = Number(k.slice(prefix.length, prefix.length + 10)); return h > fromH && h <= height; });
    const ops = [];
    for (const k of due) {
      const v = await deps.kv.get(k, 'json');
      if (!v) continue;
      const tx = await deps.fetchTx(v.txid);
      if (!tx) { deps.log(`[amm-follow] ${poolId.slice(0, 12)}: transaction ${v.txid.slice(0, 12)} could not be read; trying again next tick`); return { ok: false, reason: 'tx read' }; }
      ops.push({ txid: v.txid, h: v.h, opcode: v.opcode, poolId, payload: Uint8Array.from(Buffer.from(v.payload, 'hex')), vout: (tx.vout || []).map((o) => o.scriptpubkey) });
    }
    leaves ||= new Set((snap.noteLeaves || []).map((l) => String(l).toLowerCase()));
    // the first run starts following at this attested height: the record is set to the registry and nothing earlier is replayed
    if (!st) ops.length = 0;
    const prior = st ? st.pool : { reserveA: gp.reserveA, reserveB: gp.reserveB, totalShares: gp.totalShares };
    const r = ops.length
      ? ammFollowReplay({ prior: { ...prior, assetA: gp.assetA, assetB: gp.assetB, feeBps: gp.feeBps }, ops, leaves, attested: gp, kit: deps.kit, decode: deps.decode, lpAsset: rec.lp_asset_id })
      : { records: [], reached: prior, agrees: String(prior.reserveA) === String(gp.reserveA) && String(prior.reserveB) === String(gp.reserveB) && String(prior.totalShares) === String(gp.totalShares), unresolved: [] };
    const recAgrees = String(rec.reserve_a) === String(gp.reserveA) && String(rec.reserve_b) === String(gp.reserveB) && String(rec.lp_total_shares) === String(gp.totalShares);
    if (!r.agrees || r.unresolved.length) deps.log(`[amm-follow] MISMATCH ${poolId.slice(0, 12)} at ${height}: replay ${JSON.stringify(r.reached)} vs reflection ${gp.reserveA}/${gp.reserveB}/${gp.totalShares}${r.unresolved.length ? `; ${r.unresolved.length} op(s) not decided: ${r.unresolved.map((t) => t.slice(0, 12)).join(',')}` : ''}; the record takes reflection's values`);
    if (!st && !recAgrees) deps.log(`[amm-follow] MISMATCH ${poolId.slice(0, 12)}: record ${rec.reserve_a}/${rec.reserve_b}/${rec.lp_total_shares} vs reflection ${gp.reserveA}/${gp.reserveB}/${gp.totalShares} at ${height}; the record takes reflection's values`);
    // write the per-op records (only what the attested tree shows), then the pool as the registry has it
    let pool = rec;
    for (const x of r.records) {
      if (x.kind === 'swap') await deps.swapAcceptedPut(x.txid, x.rec);
      else if (x.kind === 'op') await deps.opAcceptedPut(x.txid, x.rec);
      else if (x.kind === 'refund' && deps.lpRefundPut) await deps.lpRefundPut(x.txid, x.rec);
      pool = { ...pool, ...deps.markApplied(pool, x.txid, x.rec ? x.rec.h : height) };
    }
    await deps.poolPut(poolId, {
      ...pool,
      reserve_a: String(gp.reserveA), reserve_b: String(gp.reserveB), lp_total_shares: String(gp.totalShares),
      k_last: String(gp.kLast ?? (BigInt(gp.reserveA) * BigInt(gp.reserveB))), protocol_fee_accrued: String(gp.protocolFeeAccrued ?? '0'),
      follow_height: height, follow_agrees: r.agrees && !r.unresolved.length && (st ? true : recAgrees),
    });
    await deps.kv.put(stKey, JSON.stringify({ height, pool: { reserveA: String(gp.reserveA), reserveB: String(gp.reserveB), totalShares: String(gp.totalShares) } }));
    for (const k of due) await deps.kv.delete(k).catch(() => {});
    out.push({ poolId, height, settled: r.records.length, agrees: r.agrees, unresolved: r.unresolved.length });
  }
  return { ok: true, height, pools: out };
}

// The monitor: every pool the indexer has, against the reflection's registry at the attested height. A pool the scan applies ops to itself
// (not followed) that reflection does not hold, or holds at other values once the indexer's last op on it is covered, is reported, and the
// caller adds it to the followed set (from then on its record follows reflection and the scan applies nothing to it).
export function ammFollowCheck(indexerPools, snap, followed) {
  const height = Number(snap.height), out = [];
  for (const p of indexerPools) {
    const id = strip(p.pool_id);
    if (followed.has(id)) continue;
    const gp = (snap.pools || []).find((x) => strip(x.poolId) === id);
    const lastH = Math.max(Number(p.last_swap_height) || 0, Number(p.last_lp_add_height) || 0, Number(p.last_lp_remove_height) || 0, Number(p.init_height) || 0);
    if (lastH > height) continue;   // the indexer is ahead of the attested state for this pool: compared once reflection covers it
    if (!gp) { out.push({ id, why: 'not held by reflection' }); continue; }
    if (String(p.reserve_a) !== String(gp.reserveA) || String(p.reserve_b) !== String(gp.reserveB) || String(p.lp_total_shares) !== String(gp.totalShares)) {
      out.push({ id, why: `indexer ${p.reserve_a}/${p.reserve_b}/${p.lp_total_shares} vs reflection ${gp.reserveA}/${gp.reserveB}/${gp.totalShares}` });
    }
  }
  return out;
}
