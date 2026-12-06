// Dates the node box's checkpoint (own-nodes/checkpoint.sh, <NODE_HOST>/checkpoints/latest.json) on Ethereum: the daily snapshot record
// (snapshot-pointer.js) carries it as `ck` = { at, btc, eth, rec, recSha3, fileSha3 }. `recSha3` is the SHA3-256 of the block record (a SHA3-256
// of every Bitcoin block, genesis to `rec`), so anyone with their own node can compare it without our files; `fileSha3` is the SHA3-256 of the
// checkpoint file's bytes, which covers the rest of it. Before it is named, the relay reads its Bitcoin blocks and its Ethereum block from its
// own sources and compares them. The block record's digest and the UTXO hash are the node's own: checking them takes the whole chain.
import { createHash } from 'node:crypto';

const HEX64 = /^[0-9a-f]{64}$/, HEX32 = /^0x[0-9a-f]{64}$/, AT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const height = (n) => Number.isSafeInteger(n) && n >= 0;
const lc = (s) => String(s ?? '').trim().toLowerCase();

// A `ck` as the record holds it, rebuilt from its known fields, or null.
export function cleanStamp(k) {
  if (!k || !AT.test(k.at) || !height(k.btc) || !height(k.eth) || !height(k.rec) || !HEX64.test(k.recSha3) || !HEX64.test(k.fileSha3)) return null;
  return { at: k.at, btc: k.btc, eth: k.eth, rec: k.rec, recSha3: k.recSha3, fileSha3: k.fileSha3 };
}

// The newest checkpoint → its `ck`; throws with the reason when it does not load or check out.
// deps: { url, fetchImpl, btcHashAt(height) → block id, ethBlock(number) → { hash, stateRoot }, now }.
export async function readStamp({ url, fetchImpl = fetch, btcHashAt, ethBlock, now = Date.now }) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`the checkpoint did not load (HTTP ${r.status})`);
  const bytes = Buffer.from(await r.arrayBuffer());
  const c = JSON.parse(bytes.toString('utf8'));
  const b = c?.bitcoin, rec = c?.bitcoin_block_record, e = c?.ethereum;
  if (c?.schema !== 'tacit-checkpoint/v2') throw new Error('not a checkpoint of the known shape');
  const ck = cleanStamp({ at: c.generated_at, btc: b?.height, eth: e?.finalized_number, rec: rec?.height, recSha3: rec?.sha3_256, fileSha3: createHash('sha3-256').update(bytes).digest('hex') });
  if (!ck || !HEX64.test(b.block_hash) || !HEX64.test(rec.block_hash) || !HEX32.test(e.block_hash) || !HEX32.test(e.state_root)) throw new Error('a field of the checkpoint is missing or malformed');
  if (ck.rec > ck.btc || rec.bytes !== 32 * (ck.rec + 1)) throw new Error('its block record does not fit its heights');
  if (!(Date.parse(ck.at) <= now() + 10 * 60_000)) throw new Error('it is dated in the future');
  for (const [h, id] of [[ck.btc, b.block_hash], [ck.rec, rec.block_hash]]) {
    if (lc(await btcHashAt(h)) !== id) throw new Error(`Bitcoin block ${h} is not the one it names`);
  }
  const blk = await ethBlock(ck.eth);
  if (lc(blk?.hash) !== e.block_hash || lc(blk?.stateRoot) !== e.state_root) throw new Error(`Ethereum block ${ck.eth} is not the one it names`);
  return ck;
}
