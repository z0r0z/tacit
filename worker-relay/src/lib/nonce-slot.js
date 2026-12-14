// One key's unlanded sends, for the senders that keep one transaction in flight (src/open-relayer.js, tools/community-runner.mjs).
// A private endpoint can take a transaction and never include it: its nonce stays unused, so the next send takes the same one, and
// has to outbid it where it is still held. Any one of the sends at a nonce may be the one that lands, so each is kept and looked for.
// No imports: the community runner runs without this package's install.

export const OUTBID_FOR_MS = 7 * 60_000;   // how long an unlanded send is outbid (Flashbots Protect holds one for about 6 minutes)
const up = (v) => v + v / 8n + 1n;         // 12.5% more: over the 10% a node asks of a replacement
const max = (a, b) => (a > b ? a : b), min = (a, b) => (a < b ? a : b);

export function makeNonceSlot({ now = Date.now, maxTip = 10n ** 9n } = {}) {
  let slot = null;                         // { nonce, maxFee, tip, at, sends: [{ hash, tag }] }
  const at = (nonce) => (slot && slot.nonce === BigInt(nonce) ? slot : null);
  return {
    // The fees to sign with at `nonce`: those asked for, raised over an unlanded send there. The tip stops at `maxTip` and the cap at
    // twice what is asked, so retries cannot run the price away; an endpoint that still holds a dearer one refuses, and it expires.
    fees(nonce, { maxFeePerGas, maxPriorityFeePerGas }) {
      const p = at(nonce);
      if (!p || now() - p.at > OUTBID_FOR_MS) return { maxFeePerGas, maxPriorityFeePerGas };
      const tip = max(maxPriorityFeePerGas, min(up(p.tip), max(maxTip, maxPriorityFeePerGas)));
      const cap = max(max(maxFeePerGas, min(up(p.maxFee), maxFeePerGas * 2n)), tip);
      return { maxFeePerGas: cap, maxPriorityFeePerGas: tip };
    },
    // An endpoint took `hash` at `nonce`. `tag` says what it was.
    sent(nonce, { maxFeePerGas, maxPriorityFeePerGas }, hash, tag) {
      if (!at(nonce)) slot = { nonce: BigInt(nonce), sends: [] };
      Object.assign(slot, { maxFee: maxFeePerGas, tip: maxPriorityFeePerGas, at: now() });
      slot.sends = [...slot.sends.filter((x) => x.hash !== hash), { hash, tag }].slice(-16);
    },
    nonce: () => (slot ? slot.nonce : null),
    sends: () => (slot ? slot.sends.slice() : []),
    clear() { slot = null; },
  };
}

// The first of `sends` with a receipt: { hash, tag, receipt }, or null.
export async function findLanded(sends, getReceipt) {
  for (const x of sends) {
    const receipt = await getReceipt(x.hash).catch(() => null);
    if (receipt) return { ...x, receipt };
  }
  return null;
}

// Waits on the sends at one nonce:
//   { state: 'landed', hash, tag, receipt }  one of them is in a block (whether it succeeded is the receipt's to say)
//   { state: 'dead' }      `wouldRevert` said so twice, `checkMs` apart: a private endpoint never includes it, so waiting is no use
//   { state: 'taken' }     the nonce is used and none of them has a receipt: another sender on this key
//   { state: 'timeout' }   still unused after `waitMs`
export async function awaitSend({
  sends, nonce, getReceipt, getNonce, wouldRevert = null, waitMs = 180_000, pollMs = 4000, checkMs = 12_000,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now,
}) {
  const landed = async () => { const l = await findLanded(sends, getReceipt); return l && { state: 'landed', ...l }; };
  const used = async () => { const n = await getNonce().catch(() => null); return n != null && BigInt(n) > BigInt(nonce); };
  const start = now();
  let checked = start, reverting = 0;
  for (;;) {
    const l = await landed();
    if (l) return l;
    if (await used()) {
      await sleep(checkMs);                // the block that used it may be ours, its receipt not yet served
      return (await landed()) || { state: 'taken' };
    }
    if (now() - start >= waitMs) return { state: 'timeout' };
    if (wouldRevert && now() - checked >= checkMs) {
      checked = now();
      reverting = (await wouldRevert().catch(() => false)) ? reverting + 1 : 0;
      // Our own landing also makes the call revert: that shows as a receipt or a used nonce, and is taken above on the next round.
      if (reverting >= 2 && !(await used())) return (await landed()) || { state: 'dead' };
    }
    await sleep(pollMs);
  }
}
