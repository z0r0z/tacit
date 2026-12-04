// A swap reported before its block (POST /amm/swap-hint) joins the pool's pending line, which moves the quote and holds add and remove
// (GET /amm/pool/:id/head). It joins only when the bridge would take it as it stands. Its input is a note the bridge follows, or an
// output of one transfer of followed notes that the bridge would carry, and the swap passes the bridge's own swap fold against the pool
// as attested.
import { classifyConfidentialTx, extractInputs, noteSpendsBindOutputs, txOutputScript } from '../../dapp/burn-deposit-bitcoin.js';

const strip = (h) => String(h || '').toLowerCase().replace(/^0x/, '');
const reverseHex = (h) => strip(h).match(/../g).reverse().join('');
const no = (why) => ({ ok: false, why });
const later = (why) => ({ ok: false, why, later: true });   // an answer that can change: the state or the chain could not be read

// The parts of a persisted scan snapshot the check reads. Keys are outpoint keys, as the bridge holds them.
export function followedNotes(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.liveTriples)) return null;
  return {
    notes: new Map(snapshot.liveTriples.map(([key, commitmentHash, asset]) => [strip(key), { commitmentHash: strip(commitmentHash), asset: strip(asset) }])),
    coords: new Map((snapshot.coords || []).map(([key, xy]) => [strip(key), xy])),
    pools: snapshot.pools || [],
  };
}

// The note a transfer would leave at `vout`, applying the bridge's rules for a plain or a bound transfer of followed notes.
async function carriedNote({ kit, secp, followed, chainBinding, raw, vout }) {
  const env = classifyConfidentialTx(raw);
  if (!env || (env.type !== 'cxfer' && env.type !== 'cxfer_bound')) return no('the input is not a followed note or a transfer of one');
  const at = env.vouts.indexOf(vout);
  if (at < 0) return no('the input is not an output of that transfer');
  const inputs = (extractInputs(raw) || []).map((i) => ['0x' + strip(i.prevTxid), i.prevVout]);
  const spends = [];
  inputs.forEach((outpoint, n) => {
    const key = strip(kit.outpointKey(...outpoint));
    const note = followed.notes.get(key);
    if (note) spends.push({ n, key, note, outpoint });
  });
  // an atomic transfer names how many of its inputs, from the second, carry the asset
  let kernel = spends;
  if (env.type === 'cxfer' && env.assetInputCount != null) {
    const count = Number(env.assetInputCount);
    kernel = [];
    for (let n = 1; count >= 1 && 1 + count <= inputs.length && n <= count; n++) {
      const hit = spends.find((s) => s.n === n);
      if (!hit) { kernel = []; break; }
      kernel.push(hit);
    }
  }
  if (!kernel.length) return no('the transfer spends no followed note');
  const asset = strip(env.assetId);
  if (env.type === 'cxfer') {
    if (!kernel.every((s) => s.note.asset === asset)) return no('the transfer mixes assets');
    if ((env.opcode === 0x22 || env.opcode === 0x23) && !noteSpendsBindOutputs(raw, kernel.map((s) => s.outpoint))) return no('the transfer does not bind its outputs');
    if (!(env.opcode === 0x5b || env.opcode === 0x5c) && !kit.isLegacyBridgeAsset('0x' + asset)) return no('this asset moves only by a bound transfer');
  } else {
    if (!chainBinding) return later('the bridge is not configured here');
    if (!spends.every((s) => s.note.asset === asset)) return no('the transfer mixes assets');
    if (strip(env.target) !== strip(chainBinding)) return no('the transfer is bound to another bridge');
    if (!noteSpendsBindOutputs(raw, spends.map((s) => s.outpoint))) return no('the transfer does not bind its outputs');
    kernel = spends;
  }
  const points = [];
  for (const s of kernel) {
    const xy = followed.coords.get(s.key);
    if (!xy || strip(kit.commitmentHash(xy.cx, xy.cy)) !== s.note.commitmentHash) return later('a followed note cannot be read yet');
    points.push(secp.ProjectivePoint.fromAffine({ x: BigInt(xy.cx), y: BigInt(xy.cy) }));
  }
  const balances = kit.verifyCxferConservation({
    asset: '0x' + asset, inputOutpoints: kernel.map((s) => s.outpoint), inputPoints: points,
    outsCompressed: env.commitments, rangeProof: env.rangeProof, kernelSig: env.kernelSig,
  });
  if (!balances) return no('the transfer does not balance');
  return { ok: true, asset, commitment: env.commitments[at], spends: spends.map((s) => s.key) };
}

// → { ok: true, spends } where `spends` are the followed notes the swap rests on, or { ok: false, why, later? }.
//   txid     the swap's, in display order
//   height   the block it is in, or the next one while it waits
//   rawTxOf  async (txid) → that transaction's hex
export async function checkPendingSwap({ kit, secp, followed, chainBinding, rawTx, txid, height, rawTxOf }) {
  try {
    const sv = classifyConfidentialTx(rawTx);
    if (!sv || sv.type !== 'swap_var') return no('not a swap the bridge reads');
    const input = (extractInputs(rawTx) || [])[1];
    if (!input) return no('the swap has no input note');
    if (!(sv.expiryHeight > 0 && sv.expiryHeight >= height)) return no('the swap has expired');
    const claimed = kit.decompressCommitment('0x' + strip(sv.cIn));
    const claimedHash = strip(kit.commitmentHash(claimed.cx, claimed.cy));
    const spent = ['0x' + strip(input.prevTxid), input.prevVout];
    const key = strip(kit.outpointKey(...spent));
    let note = followed.notes.get(key), spends = [key];
    if (note) {
      if (note.commitmentHash !== claimedHash) return no('the swap names another amount than its input holds');
    } else {
      let raw;
      try { raw = await rawTxOf(reverseHex(input.prevTxid)); } catch { return later('the input transaction cannot be read yet'); }
      const carried = await carriedNote({ kit, secp, followed, chainBinding, raw, vout: input.prevVout });
      if (!carried.ok) return carried;
      const made = kit.decompressCommitment('0x' + strip(carried.commitment));
      if (strip(kit.commitmentHash(made.cx, made.cy)) !== claimedHash) return no('the swap names another amount than its input holds');
      note = { asset: carried.asset };
      spends = carried.spends;
    }
    // the bridge's own fold, on a scratch copy of the attested pools: it takes the swap (clearing or returning it) or leaves it alone
    const scratch = kit.makeScanReflectionState();
    scratch.pools.load(followed.pools);
    const self = '0x' + reverseHex(txid);
    const out = (v) => kit.outpointKey(self, v);
    const taken = scratch.foldSwapVar(sv, spent, '0x' + note.asset, out(1), out(2), out(3),
      txOutputScript(rawTx, 1), txOutputScript(rawTx, 2), txOutputScript(rawTx, 3), out(4), txOutputScript(rawTx, 4), height);
    if (!taken) return no('the pool would not take this swap');
    return { ok: true, spends };
  } catch {
    return no('the swap cannot be read');
  }
}
