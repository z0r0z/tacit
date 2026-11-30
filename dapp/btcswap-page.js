// The Bitcoin-to-Bitcoin swap desk for a page that holds a Tacit key (dapp/btcswap*.js): the desk's terms, a swap of a note the
// bridge's proof does not follow for TAC it does, and the key's swaps, advanced while the page is open. No DOM.
//
//   const s = openBtcSwap({ T, withKey, ux, priv, pubHex, desk })
//   -> { info(), quote(amount), start(note, quote), records(), run(), say(rec) }
//
//   T  tacit.js with the key's wallet open     withKey(fn)  a call under that key     ux  the pool module     desk  the desk's URL

import { makeBtcWallet } from '/bitcoin-taproot-wallet.js';
import { makeAdaptorBtcTx, tacitKit } from '/adaptor-btc-tx.js';
import { makeEsploraBtcChain } from '/fastbridge-btc.js?cb=ba055d46';
import { makeLocalStore } from '/fastbridge-client.js?cb=61d3b079';
import { makeBtcSwapHolder, holderDone } from '/btcswap-holder.js?cb=ba835d05';
import { deskClient } from '/btcswap-desk.js?cb=6dbfc8dc';
import { makeDeskSelection } from '/btcswap-quotes.js?cb=d0564c1f';
import { secp, sha256, keccak_256, hmac, hexToBytes } from '/vendor/tacit-deps.min.js';

// The desk's URL. None is running yet, so the page offers no swap and asks nothing until this is set.
export const DESK = null;
// Self-hosted pages can opt into comparing their pinned desks (btcswap-desk/quote-comparison.md).
export const DESK_POLICY = null;
const EXPLORERS = ['https://mempool.space/api', 'https://tacit-node-gw.onrender.com/btc/api', 'https://blockstream.info/api', 'https://mempool.bitaroo.net/api', 'https://mempool.ninja/api', 'https://btcscan.org/api', 'https://mempool.emzy.de/api'];
const enc = new TextEncoder();

export function openBtcSwap({ T, withKey, ux, priv, pubHex, desk = DESK || 'http://localhost:0', deskPolicy = DESK_POLICY, fetchImpl = (...a) => fetch(...a), bases = EXPLORERS, hrp = 'bc' }) {
  const { prims } = makeBtcWallet({ priv, hrp, fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('not used'); }, fetchFeeRate: async () => 1 });
  if (prims.wallet.address() !== T.wallet.address()) throw new Error('The Bitcoin address of this key is not the one the wallet reads. Nothing was done.');
  const btc = makeEsploraBtcChain({
    bases, prims, builder: makeAdaptorBtcTx({ prims, kit: tacitKit(T) }), fetchImpl,
    tacit: T, pool: ux.pool, ethGetStorageAt: (to, slot, tag) => ux.rpc('eth_getStorageAt', [to, slot, tag]), poolAddress: ux.cfg.pool, binding: ux.chainBindingHex(), keccak256: keccak_256, secp,
  });
  const api = deskClient({ base: desk, fetchImpl });
  const selection = deskPolicy && makeDeskSelection(deskPolicy, { fetchImpl });
  const pinnedFetch = (u, o) => fetchImpl(u, { ...o, redirect: 'error', credentials: 'omit' });
  const store = makeLocalStore(`tacit-btcswap-v1:mainnet:${pubHex}:`);
  const holder = makeBtcSwapHolder({
    seed: hmac(sha256, priv, enc.encode('tacit-btcswap-holder-seed')), now: () => Math.floor(Date.now() / 1000), store, btc, desk: api,
    deskFor: rec => rec.deskUrl ? deskClient({ base: rec.deskUrl, fetchImpl: pinnedFetch }) : api,
    policy: { csvBlocks: 288 }, tracking: (notes) => withKey((t) => t.bridgeUx().noteTracking(notes)),
  });
  let running = null;
  const run = () => running || (running = (async () => {
    try { for (const r of await store.list()) if (!holderDone(r)) await holder.step(r); } finally { running = null; }
  })());
  return {
    address: prims.wallet.address(),
    info: () => api.info(),
    quote: (amount) => selection ? selection.quote(amount) : api.quote(amount),
    start: async (note, quote) => {
      if (selection) selection.check(note.amount, quote);
      const rec = await holder.start({ asset: hexToBytes(quote.asset), amount: BigInt(quote.value), notes: [note], quote, route: selection });
      const stepped = await holder.step(rec);
      if (stepped.phase === 'expired') throw Error('The quote expired before the lock was sent. Request fresh quotes.');
      return rec;
    },
    records: () => store.list(),
    run,
  };
}

// One line for a swap, as the Bridge tab lists it.
export function sayBtcSwap(rec) {
  switch (rec.phase) {
    case 'built': case 'broadcast': return 'Locked for the swap desk. Waiting for Bitcoin to confirm it.';
    case 'offered': return rec.waiting ? 'The desk has locked TAC for you. Waiting for it to confirm.' : 'Waiting for the desk to lock TAC for you.';
    case 'claiming': return 'Taking the desk’s TAC.';
    case 'claimed': return 'Taken. Waiting for Bitcoin to confirm it.';
    case 'done': return 'Swapped. This TAC bridges once Bitcoin’s proof on Ethereum has seen it, usually within a few hours.';
    case 'refund-wait': return 'The swap did not go ahead. Your TAC comes back once its timelock runs (about two days from the lock).';
    case 'refunded': return 'The swap did not go ahead. Your TAC is back.';
    case 'desk-took': return 'The desk opened your lock.';
    default: return '';
  }
}
