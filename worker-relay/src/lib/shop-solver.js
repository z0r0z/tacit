// The settle relay's pass over TacitShop's private-buy board (worker/src/shop-board.js): a buyer has paid an order's box from a shielded balance; the relay
// sends `fill` once that simulates (the box holds the price, the card is still the seller's and the shop may move it), or `refund` once that simulates
// instead (the order's deadline has passed, or its listing is sold or called back), so a buyer is paid back without doing anything. The shop pays the relay
// nothing: these are the shop's own service to its buyers, and a call that would revert costs only the simulation. An order leaves the board once the chain
// shows it finished (its box empty).
//
// Dependencies are injected so the loop is tested without a chain: listOrders(), simulateFill(x) -> gas (throws when the shop would refuse it),
// simulateRefund(x) -> gas (throws likewise), gasPrice() -> wei, send(x, 'fill' | 'refund', gas) -> tx hash, clear(x) (asks the board to take the order off;
// the board checks the chain itself). `maxGasWei` caps what one call may cost, so a gas spike or an absurd order does not drain the settle wallet.
// `dailyWei`, when given, caps the gas this solver commits to in a UTC day (gas limit times gas price of each send), as the gas solver's does; the tally
// lives in memory. `boxHolds(x)` -> wei, when given, is what the order's box holds of the order's own asset (for TAC, with what the chain owes the box):
// a refund is sent only when the box holds at least the order's `pay`, and a box holding less is left for its owner to pay back.
export function makeShopSolver({ listOrders, simulateFill, simulateRefund, gasPrice, send, clear, boxHolds = null, maxGasWei = 3n * 10n ** 15n, dailyWei = null, retryMs = 60_000, now = () => Date.now(), log = () => {} }) {
  const tried = new Map();   // order id -> when nothing could be done with it here, so an unpaid order is not simulated every pass
  const spent = { day: -1, wei: 0n, said: false }; // gas committed in the current UTC day
  const today = () => { const d = Math.floor(now() / 86_400_000); if (d !== spent.day) Object.assign(spent, { day: d, wei: 0n, said: false }); return spent; };
  return {
    // One call at most per pass (one key). -> true when something was sent or tried.
    async pass() {
      if (dailyWei != null && today().wei >= dailyWei) {
        if (!spent.said) { spent.said = true; log(`shop: the day's gas cap (${dailyWei} wei) is reached; sending again from the next UTC day`); }
        return false;
      }
      let orders;
      try { orders = await listOrders(); } catch (e) { log(`shop: could not read the board: ${e.message}`); return false; }
      for (const x of orders) {
        const id = x.id;
        if (now() - (tried.get(id) || 0) < retryMs) continue;
        let kind = null, gas = null;
        try { gas = await simulateFill(x); kind = 'fill'; } catch { /* not payable now: not paid yet, or it can no longer fill */ }
        if (!kind) { try { gas = await simulateRefund(x); kind = 'refund'; } catch { /* too early to pay back, or nothing in the box */ } }
        if (!kind) {
          // finished already (a fill or refund someone else sent) or waiting for its money: the board takes it off only if the chain says finished
          await clear(x).catch(() => {});
          tried.set(id, now());
          continue;
        }
        try {
          if (kind === 'refund' && boxHolds) {
            const held = BigInt(await boxHolds(x));
            if (held < BigInt(x.order.pay)) { log(`shop: order ${id.slice(0, 10)}: its box holds ${held} of ${x.order.pay}; leaving the refund to its owner`); tried.set(id, now()); continue; }
          }
          const price = BigInt(await gasPrice()), cost = BigInt(gas) * price;
          if (cost > maxGasWei) { log(`shop: order ${id.slice(0, 10)}: ${kind} would cost ${cost} wei, over the ${maxGasWei} cap; leaving it`); tried.set(id, now()); continue; }
          if (dailyWei != null && today().wei + cost > dailyWei) { log(`shop: order ${id.slice(0, 10)}: its gas would pass the day's cap; leaving it`); tried.set(id, now()); continue; }
          if (dailyWei != null) today().wei += cost;           // counted before the send: a send that fails after it is broadcast still spent
          const tx = await send(x, kind, gas);
          log(`shop: order ${id.slice(0, 10)} ${kind} sent ${tx}`);
          await clear(x).catch(() => {});
          return true;
        } catch (e) {
          log(`shop: order ${id.slice(0, 10)} ${kind} failed: ${String(e.message || e).slice(0, 200)}`);
          tried.set(id, now());
          return true;
        }
      }
      return false;
    },
  };
}

// Two shops are open: the first, and the royalty shop (contracts/src/TacitShopV2.sol), whose listings say two more things, the fee rate and the royalty share the sale pays. Which one an
// order is for is read off its listing, never off anything the board says; `refund`, the order and its box are the same at both.
export const isRoyaltyShop = (x) => x?.listing?.royaltyBps != null;
// The calls, as viem-style { functionName, args } for the shop's ABI (the structs as objects with BigInt numbers).
const big = (v) => BigInt(v);
export const listingArg = (l) => ({ collection: l.collection, tokenId: big(l.tokenId), seller: l.seller, priceTac: big(l.priceTac), priceEth: big(l.priceEth),
  tacCommit: l.tacCommit, ethCommit: l.ethCommit, payTo: l.payTo, expiry: big(l.expiry), nonce: big(l.nonce), ...(l.royaltyBps != null ? { feeBps: Number(l.feeBps), royaltyBps: Number(l.royaltyBps) } : {}) });
export const orderArg = (o) => ({ listing: o.listing, recipient: o.recipient, eth: !!o.eth, pay: big(o.pay), refundCommit: o.refundCommit, refundTo: o.refundTo, deadline: big(o.deadline) });
export const fillCall = (x) => ({ functionName: 'fill', args: [listingArg(x.listing), x.sig, orderArg(x.order)] });
export const refundCall = (x) => ({ functionName: 'refund', args: [orderArg(x.order)] });
const LISTING_T = { type: 'tuple', components: [{ name: 'collection', type: 'address' }, { name: 'tokenId', type: 'uint256' }, { name: 'seller', type: 'address' }, { name: 'priceTac', type: 'uint256' },
  { name: 'priceEth', type: 'uint256' }, { name: 'tacCommit', type: 'bytes32' }, { name: 'ethCommit', type: 'bytes32' }, { name: 'payTo', type: 'address' }, { name: 'expiry', type: 'uint64' }, { name: 'nonce', type: 'uint256' }] };
const LISTING_V2_T = { type: 'tuple', components: [...LISTING_T.components, { name: 'feeBps', type: 'uint16' }, { name: 'royaltyBps', type: 'uint16' }] };
const ORDER_T = { type: 'tuple', components: [{ name: 'listing', type: 'bytes32' }, { name: 'recipient', type: 'address' }, { name: 'eth', type: 'bool' }, { name: 'pay', type: 'uint256' },
  { name: 'refundCommit', type: 'bytes32' }, { name: 'refundTo', type: 'address' }, { name: 'deadline', type: 'uint64' }] };
// What the relay reads to price a refund: the order's box, and where TAC and the chain's credit to the box are read.
export const SHOP_READ_ABI = [
  { type: 'function', name: 'boxOf', stateMutability: 'view', inputs: [{ name: 'o', ...ORDER_T }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'TAC', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'CHAIN', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
];
export const SHOP_TOKEN_ABI = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'owed', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] },
];
const abi = (listing) => [
  { type: 'function', name: 'fill', stateMutability: 'nonpayable', inputs: [{ name: 'l', ...listing }, { name: 'sig', type: 'bytes' }, { name: 'o', ...ORDER_T }], outputs: [] },
  { type: 'function', name: 'refund', stateMutability: 'nonpayable', inputs: [{ name: 'o', ...ORDER_T }], outputs: [] },
];
export const SHOP_ABI = abi(LISTING_T), SHOP_ABI_V2 = abi(LISTING_V2_T);
export const shopAbi = (x) => (isRoyaltyShop(x) ? SHOP_ABI_V2 : SHOP_ABI);
