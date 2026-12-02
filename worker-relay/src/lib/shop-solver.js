// The settle relay's pass over TacitShop's private-buy board (worker/src/shop-board.js): a buyer has paid an order's box from a shielded balance; the relay
// sends `fill` once that simulates (the box holds the price, the card is still the seller's and the shop may move it), or `refund` once that simulates
// instead (the order's deadline has passed, or its listing is sold or called back), so a buyer is paid back without doing anything. The shop pays the relay
// nothing: these are the shop's own service to its buyers, and a call that would revert costs only the simulation. An order leaves the board once the chain
// shows it finished (its box empty).
//
// Dependencies are injected so the loop is tested without a chain: listOrders(), simulateFill(x) -> gas (throws when the shop would refuse it),
// simulateRefund(x) -> gas (throws likewise), gasPrice() -> wei, send(x, 'fill' | 'refund', gas) -> tx hash, clear(x) (asks the board to take the order off;
// the board checks the chain itself). `maxGasWei` caps what one call may cost, so a gas spike or an absurd order does not drain the settle wallet.
export function makeShopSolver({ listOrders, simulateFill, simulateRefund, gasPrice, send, clear, maxGasWei = 3n * 10n ** 15n, retryMs = 60_000, now = () => Date.now(), log = () => {} }) {
  const tried = new Map();   // order id -> when nothing could be done with it here, so an unpaid order is not simulated every pass
  return {
    // One call at most per pass (one key). -> true when something was sent or tried.
    async pass() {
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
          const price = BigInt(await gasPrice()), cost = BigInt(gas) * price;
          if (cost > maxGasWei) { log(`shop: order ${id.slice(0, 10)}: ${kind} would cost ${cost} wei, over the ${maxGasWei} cap; leaving it`); tried.set(id, now()); continue; }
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

// The calls, as viem-style { functionName, args } for TacitShop's ABI (the structs as objects with BigInt numbers).
const big = (v) => BigInt(v);
export const listingArg = (l) => ({ collection: l.collection, tokenId: big(l.tokenId), seller: l.seller, priceTac: big(l.priceTac), priceEth: big(l.priceEth),
  tacCommit: l.tacCommit, ethCommit: l.ethCommit, payTo: l.payTo, expiry: big(l.expiry), nonce: big(l.nonce) });
export const orderArg = (o) => ({ listing: o.listing, recipient: o.recipient, eth: !!o.eth, pay: big(o.pay), refundCommit: o.refundCommit, refundTo: o.refundTo, deadline: big(o.deadline) });
export const fillCall = (x) => ({ functionName: 'fill', args: [listingArg(x.listing), x.sig, orderArg(x.order)] });
export const refundCall = (x) => ({ functionName: 'refund', args: [orderArg(x.order)] });
const LISTING_T = { type: 'tuple', components: [{ name: 'collection', type: 'address' }, { name: 'tokenId', type: 'uint256' }, { name: 'seller', type: 'address' }, { name: 'priceTac', type: 'uint256' },
  { name: 'priceEth', type: 'uint256' }, { name: 'tacCommit', type: 'bytes32' }, { name: 'ethCommit', type: 'bytes32' }, { name: 'payTo', type: 'address' }, { name: 'expiry', type: 'uint64' }, { name: 'nonce', type: 'uint256' }] };
const ORDER_T = { type: 'tuple', components: [{ name: 'listing', type: 'bytes32' }, { name: 'recipient', type: 'address' }, { name: 'eth', type: 'bool' }, { name: 'pay', type: 'uint256' },
  { name: 'refundCommit', type: 'bytes32' }, { name: 'refundTo', type: 'address' }, { name: 'deadline', type: 'uint64' }] };
export const SHOP_ABI = [
  { type: 'function', name: 'fill', stateMutability: 'nonpayable', inputs: [{ name: 'l', ...LISTING_T }, { name: 'sig', type: 'bytes' }, { name: 'o', ...ORDER_T }], outputs: [] },
  { type: 'function', name: 'refund', stateMutability: 'nonpayable', inputs: [{ name: 'o', ...ORDER_T }], outputs: [] },
];
