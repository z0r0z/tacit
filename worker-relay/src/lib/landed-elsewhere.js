import { keccak256, toHex } from 'viem';

// Finds the transaction that already did a job's work on chain.
//
// A settle pays its bound fee to whoever sends it, and the proof alone decides what the settle does, so a copy of
// our settle landed by another sender did exactly what ours would have: the user's op is done, only the fee went
// elsewhere. The same holds for a job served again after its first settle landed. In both cases the job should be
// reported settled with that transaction, not failed because our own transaction had nothing left to do.
//
// findCarrier looks through the pool's logs from `fromBlock` to the head, newest first, for a successful
// transaction whose calldata carries every needle (hex: a proof's public values, or a job's sealed memos), and that
// ran them: sent to the pool itself, or a relayer batch whose Relayed event counts every call as run. Through any
// other contract the calldata need not be what the pool was given, so there the pool's own logs in the receipt
// must carry every needle (a settle's memos are logged). Bounded by `maxTxs` distinct transactions read.
export async function findCarrier({ client, pool, needles, fromBlock, maxTxs = 60, chunk = 5000n, relayer = RELAYER }) {
  const want = (needles || []).map((n) => String(n || '').replace(/^0x/i, '').toLowerCase()).filter((n) => n.length >= 64);
  if (!want.length) return null;
  const head = await client.getBlockNumber();
  const floor = BigInt(fromBlock) < 0n ? 0n : BigInt(fromBlock);
  const seen = new Set();
  for (let hi = head; hi >= floor; hi -= chunk) {
    const lo = hi - chunk + 1n > floor ? hi - chunk + 1n : floor;
    const logs = await client.getLogs({ address: pool, fromBlock: lo, toBlock: hi });
    for (const l of [...logs].reverse()) {
      const h = l.transactionHash;
      if (!h || seen.has(h)) continue;
      if (seen.size >= maxTxs) return null;
      seen.add(h);
      const tx = await client.getTransaction({ hash: h });
      const input = String(tx.input || '').toLowerCase();
      if (!want.every((n) => carries(input, n))) continue;
      const r = await client.getTransactionReceipt({ hash: h });
      if (r.status === 'success' && ran(tx, r, input, want, pool, relayer)) return h;
    }
    if (lo === floor) break;
  }
  return null;
}

// TacitRelayer: relaySettle and relaySettleSeeded take the call list first and second; Relayed(address,address,uint256,uint256) logs the calls asked and run.
const RELAYER = '0x000000009C28617AC88B52Eae5EFaAcdD4aC34c3';
const RELAY_CALLS_AT = { fcccb833: 0, e2b28725: 1 };
const RELAYED = keccak256(toHex('Relayed(address,address,uint256,uint256)'));
const lower = (x) => String(x || '').toLowerCase();

function relayedAll(input, receipt, relayer) {
  const at = RELAY_CALLS_AT[input.slice(2, 10)];
  if (at === undefined) return false;
  const word = (i) => BigInt('0x' + (input.slice(10 + i * 64, 10 + i * 64 + 64) || '0'));
  const off = word(at);
  if (off % 32n || off > BigInt(input.length)) return false;
  const n = word(Number(off / 32n));
  const ev = (receipt.logs || []).find((l) => lower(l.address) === lower(relayer) && lower(l.topics?.[0]) === RELAYED);
  const d = lower(ev?.data).replace(/^0x/, '');
  return n > 0n && d.length >= 128 && BigInt('0x' + d.slice(0, 64)) === n && BigInt('0x' + d.slice(64, 128)) === n;
}

function ran(tx, receipt, input, want, pool, relayer) {
  const to = lower(tx.to);
  if (to === lower(pool)) return true;
  if (to === lower(relayer) && relayedAll(input, receipt, relayer)) return true;
  const logged = (receipt.logs || []).filter((l) => lower(l.address) === lower(pool)).map((l) => lower(l.data).replace(/^0x/, ''));
  return want.every((n) => logged.some((d) => carries(d, n)));
}

// Byte-aligned containment: a needle found at an odd hex offset is not the same bytes.
function carries(input, needle) {
  for (let i = input.indexOf(needle); i !== -1; i = input.indexOf(needle, i + 1)) if (i % 2 === 0) return true;
  return false;
}

// Viem wraps a node's revert several layers deep; a settle that reverts in simulation is the chain's answer, not
// an endpoint problem, and trying the other endpoints or a higher tip cannot change it.
export function isRevert(e) {
  for (let x = e, d = 0; x && d < 8; x = x.cause, d++) {
    if (x.name === 'ContractFunctionRevertedError' || (x.name === 'CallExecutionError' && /revert/i.test(String(x.message)))) return true;
    if (/execution reverted|reverted with the following|reverted with reason/i.test(String(x.shortMessage || x.details || ''))) return true;
  }
  return false;
}

// A private endpoint that simulates a transaction against the PENDING block and refuses one that would revert there (MEV Blocker:
// "Missing or invalid parameters", its detail "Failed in pending block with: Reverted"). It is a verdict on the transaction as it
// stands against the pending block, not a fault of the endpoint, and the other endpoint's acceptance means nothing: Flashbots Protect
// takes the same transaction and never includes it while it would revert. The settle's own simulation runs against the latest block,
// which can pass while the pending block does not, so this is told apart from a refusal (and from isRevert, a latest-block revert).
export const PENDING_REVERT = /failed in pending block with:?\s*reverted/i;
export function isPendingRevert(e) {
  for (let x = e, d = 0; x && d < 8; x = x.cause, d++) {
    if (PENDING_REVERT.test(String(x.details || '')) || PENDING_REVERT.test(String(x.shortMessage || '')) || PENDING_REVERT.test(String(x.message || ''))) return true;
  }
  return false;
}

// An endpoint turning the relay away for asking too often (MEV Blocker answers "Missing or invalid parameters." with the detail "Request rate limited" for the egress address
// every Render service shares). Nothing is wrong with the transaction; asking again at once only makes it worse, and the other endpoints carry it meanwhile.
export const RATE_LIMITED = /rate.?limit|too many requests|\b429\b/i;
export function isRateLimited(e) {
  for (let x = e, d = 0; x && d < 8; x = x.cause, d++) {
    if (x.status === 429 || RATE_LIMITED.test(String(x.details || '')) || RATE_LIMITED.test(String(x.shortMessage || '')) || RATE_LIMITED.test(String(x.message || ''))) return true;
  }
  return false;
}

// A settle that never got a verdict: the node could not be reached, or answered with a fault of its own (viem's HttpRequestError and TimeoutError, or the generic
// "RPC Request failed." / "HTTP request failed." a provider's outage or quota gives), with nothing broadcast and no revert named. Acking that as a revert ends the
// job for good (2026-11-28 a burst of "RPC Request failed." failed a holder's note split with "settle reverted"); the op itself was never judged, so it is tried again.
// Anything the chain or an endpoint judged about the transaction (a revert, a nonce, a fee, funds, an already-known copy) is a verdict and stays one.
const TX_VERDICT = /revert|nonce|underpriced|insufficient|already known|known transaction|exceeds|intrinsic|invalid (sender|signature|transaction)|max fee|gas (limit|too)|pending block/i;
const NODE_DOWN = /RPC Request failed|HTTP request failed|took too long|timed? ?out|fetch failed|internal error|header not found|missing trie|temporarily unavailable|service unavailable|bad gateway|gateway time-?out|econn|enotfound|etimedout|socket hang up|network (error|request failed)/i;
export function isTransportFailure(e) {
  if (!e || e.revertSelector || (Array.isArray(e.broadcastHashes) && e.broadcastHashes.length)) return false;
  let down = isRateLimited(e);   // every endpoint asking us to slow down is the same kind of answer: nothing was judged
  for (let x = e, d = 0; x && d < 8; x = x.cause, d++) {
    const text = `${x.shortMessage || ''} ${x.details || ''} ${x.message || ''}`;
    if (TX_VERDICT.test(text)) return false;
    if (x.name === 'HttpRequestError' || x.name === 'TimeoutError' || x.status >= 500 || NODE_DOWN.test(text)) down = true;
  }
  return down;
}

// Which routes a settle may be offered to. A route that simulates the transaction and drops it when it would revert (Flashbots Protect, MEV Blocker) cannot waste the relay's gas;
// a builder reached directly includes a reverting transaction like any other and takes its fee. The open board is public (any account may send a proof posted there and is paid its
// fee), so another sender's copy of the same settle often lands first, and the revert is then ours to pay: 2026-11-19 a transfer settle landed one block after another sender's copy,
// reverted, and cost 0.00004 ETH. So the protected routes are asked first, and the others only when no protected route objected, nothing ahead of the settle in the pending block
// reverts it, and no other sender is expected to race it. A transaction that is not safe for them goes on through the protected routes alone.
export function splitRoutes(routes, isProtected) {
  return { prot: routes.filter((r) => isProtected(r.url)), loose: routes.filter((r) => !isProtected(r.url)) };
}
export function looseAllowed({ competitive = false, forceProtected = false, protectedAnswers = [], pendingReverts = false, hasLoose = true } = {}) {
  if (!hasLoose) return { ok: false, why: 'none' };
  if (competitive) return { ok: false, why: 'it is on the open board, where another sender may land it first' };
  if (forceProtected) return { ok: false, why: 'it reverts in the pending block' };
  if (protectedAnswers.some((o) => o === 'pending' || o === 'revert' || o === 'taken')) return { ok: false, why: 'a revert-protected route says it would revert' };
  if (pendingReverts) return { ok: false, why: 'it reverts in the pending block' };
  return { ok: true, why: null };
}

// What an endpoint's refusal says, for the log: viem's one-line message and the node's own detail (the part the one-line message leaves
// out), with the signed transaction and any other long hex cut short.
export function errDetail(e, max = 300) {
  const parts = [];
  for (let x = e, d = 0; x && d < 4; x = x.cause, d++) for (const t of [x.shortMessage, x.details]) if (t && !parts.includes(String(t))) parts.push(String(t));
  if (!parts.length) parts.push(String(e && e.message));
  return parts.join(' | ').replace(/0x[0-9a-fA-F]{80,}/g, (m) => `${m.slice(0, 12)}…(${(m.length - 2) / 2} bytes)`).replace(/\s+/g, ' ').slice(0, max);
}

// A transaction an endpoint refused because it reverts in the pending block is asked again soon, not a whole receipt wait later: the
// pending block moves every few seconds (a transaction ahead of ours lands, or leaves), and the refusal clears with it. Every `pollMs`:
// `dead()` is asked first (the settle now reverts against the latest block too: nothing sent could succeed, and the caller's answer is
// returned), then `resend(endpoints)` offers the same transaction again to the endpoints still refusing and says which still do.
//   -> { state: 'accepted' } | { state: 'dead', value } | { state: 'timeout', left }
export async function holdPendingRevert({ stuck, resend, dead, holdMs, pollMs = 4_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now }) {
  const until = now() + holdMs;
  let left = stuck;
  while (left.length && now() < until) {
    await sleep(pollMs);
    const v = await dead();
    if (v) return { state: 'dead', value: v };
    left = await resend(left);
  }
  return left.length ? { state: 'timeout', left } : { state: 'accepted' };
}

