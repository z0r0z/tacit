// Minting txBTC on signet: where an account's mint of one listed lock stands, and the calls that finish it.
// No DOM and no wallet here, so tests/praxis-mint.test.mjs can run all of it offline.
import {
  SELECTOR, CONFIRMATIONS, encodeCall, parseLock, taprootAddress, relayView, claimPlan, advanceData, bookData, depositData,
} from '/praxis/signet/gate.js?cb=2cd6f6f6';

export const SEPOLIA = '0xaa36a7';
const NONE = '0x' + '0'.repeat(40);
const addressOf = (word) => '0x' + String(word).replace(/^0x/, '').slice(-40);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** reads of the pool, its lock gate and its token. `call(to, data, tag)` is an eth_call. */
export function poolView(call, pool) {
  const read = async (to, data, tag) => BigInt(await call(to, data, tag));
  return {
    size: () => read(pool, '0x' + SELECTOR.size),
    token: async () => addressOf(await call(pool, '0x' + SELECTOR.token)),
    locks: async () => addressOf(await call(pool, '0x' + SELECTOR.poolLocks)),
    relay: async () => addressOf(await call(pool, '0x' + SELECTOR.relay)),
    curator: async () => addressOf(await call(pool, '0x' + SELECTOR.curator)),
    bookedBy: async (outputKey, tag) => addressOf(await call(pool, encodeCall(SELECTOR.bookedBy, [['bytes32', outputKey]]), tag)),
    lock: async (locks, outputKey) => parseLock(await call(locks, encodeCall(SELECTOR.locks, [['bytes32', outputKey]]))),
    balanceOf: (token, who) => read(token, encodeCall(SELECTOR.balanceOf, [['address', who]])),
    totalSupply: (token) => read(token, '0x' + SELECTOR.totalSupply),
  };
}

/** the payment of at least `size` satoshis to the lock, a mempool one included, or null. A confirmed one wins. */
export async function paymentTo({ chain, address, size }) {
  const big = (await chain.utxos(address)).filter((u) => BigInt(u.value) >= BigInt(size));
  const best = big.sort((a, b) => Number(b.status?.confirmed) - Number(a.status?.confirmed))[0];
  if (!best) return null;
  return { txid: best.txid, sats: Number(best.value), confirmed: !!best.status?.confirmed, height: best.status?.block_height ?? null };
}

/**
 * Where `account`'s mint of `outputKey` stands. One step at a time, so the page always has exactly one thing to say:
 *   minted  the lock has its claim: this one is finished
 *   taken   somebody else booked it
 *   open    nobody has booked it: book it
 *   booking booked by this account, but not yet in a finalized block: do not pay yet
 *   pay     send `size` satoshis to the lock's address
 *   seen    a payment is in signet's mempool
 *   ready   the payment has its block: mint
 */
export async function mintState({ view, locks, chain, outputKey, account, size, hrp = 'tb' }) {
  const address = taprootAddress(hrp, outputKey);
  const at = { outputKey, address };
  const lock = await view.lock(locks, outputKey);
  if (lock.claimed) return { ...at, step: 'minted', sats: lock.sats, holder: lock.holder, booker: await view.bookedBy(outputKey, 'latest') };
  const booker = await view.bookedBy(outputKey, 'latest');
  if (same(booker, NONE)) return { ...at, step: 'open' };
  if (!account || !same(booker, account)) return { ...at, step: 'taken', booker };
  // the pool's own rule: pay only once a finalized block shows the booking is yours
  if (!same(await view.bookedBy(outputKey, 'finalized'), account)) return { ...at, step: 'booking' };
  const paid = await paymentTo({ chain, address, size });
  if (!paid) return { ...at, step: 'pay' };
  if (!paid.confirmed) return { ...at, step: 'seen', paid };
  // claimPlan proves a payment only once signet has built on its block: do not offer to mint before then
  const needs = paid.height + CONFIRMATIONS - (await chain.tipHeight());
  return { ...at, step: needs > 0 ? 'seen' : 'ready', paid: { ...paid, needs: Math.max(needs, 0) } };
}

/**
 * The lock this page should be showing: the first one this account can act on, else one it has already minted, so
 * that an account which has just minted sees its own result rather than an empty shelf. Null when neither exists.
 */
export async function pickLock({ view, locks, chain, keys, account, size, hrp }) {
  const states = [];
  for (const outputKey of keys) {
    const state = await mintState({ view, locks, chain, outputKey, account, size, hrp });
    if (!['minted', 'taken'].includes(state.step)) return { state, states: [...states, state] };
    states.push(state);
  }
  return { state: states.find((s) => s.step === 'minted' && account && same(s.booker, account)) || null, states };
}

export const bookCall = (pool, outputKey) => ({ to: pool, data: bookData(outputKey), what: 'book' });

/**
 * The transactions that turn a confirmed payment into txBTC: the header batches the relay still needs, then the
 * deposit. With the relay at signet's tip there is only the deposit. `{ wait: n }` while the payment needs blocks.
 */
export async function mintCalls({ call, chain, pool, relay, outputKey, txid }) {
  const plan = await claimPlan({ chain, relay: relayView(call, relay), txid, outputKey });
  if (plan.wait) return { wait: plan.wait };
  return {
    calls: [
      ...plan.advances.map((headers) => ({ to: relay, data: advanceData(headers), what: 'headers' })),
      { to: pool, data: depositData(plan.claim), what: 'mint' },
    ],
  };
}
