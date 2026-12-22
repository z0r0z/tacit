// The settle relay's pass over TacitGasRelay's order board (worker/src/gas-relay-queue.js): send a posted order and keep the fee. The contract
// pays the fee only if the whole swap lands, so an order that would revert costs the relay only the gas of finding out: it is simulated first and
// sent only if (a) the simulation passes and (b) the fee is worth more than the gas it will cost, with a margin.
//
// Dependencies are injected so the loop is tested without a chain: listOrders(), used(payer, nonce), simulate(order) -> gas (throws if it would
// revert), feeWei(order) -> what the fee is worth in wei (null when it cannot be valued), gasPrice() -> wei, send(order, gas) -> tx, clear(order).
//
// feeTokens (lowercase addresses), when given, is the list of fee tokens the relay values at all: tokens with deep public markets that the
// settle wallet converts or holds. A fee in any other token is not valued (a spot quote says little about what it would really fetch), and its
// order is left on the board for others. dailyWei, when given, caps the gas this solver commits to in a UTC day (gas limit times gas price of each
// send, an upper bound on what it pays); once reached it sends nothing until the next UTC day. The tally lives in memory, so a restart begins it again.
export function makeGasSolver({ listOrders, used, simulate, feeWei, gasPrice, send, clear, marginBps = 12000, retryMs = 60_000, feeTokens = null, dailyWei = null, now = () => Date.now(), log = () => {} }) {
  const tried = new Map(); // order id -> when it last failed here, so one bad order is not tried every pass
  // Orders whose own fields cannot be read into a call (a number that is not one, a value that is not hex). Trying again changes nothing,
  // so each is said once and left alone until it leaves the board. An order whose fee token the relay does not take is set aside the same way.
  const unreadable = new Set();
  const feeOk = (o) => !feeTokens || feeTokens.includes(String(o.feeToken).toLowerCase());
  const spent = { day: -1, wei: 0n, said: false }; // gas committed in the current UTC day
  const today = () => { const d = Math.floor(now() / 86_400_000); if (d !== spent.day) Object.assign(spent, { day: d, wei: 0n, said: false }); return spent; };
  const unreadableError = (e) => /cannot be converted to a BigInt|cannot convert .* to a BigInt|invalid (address|hex|bytes)|is not a valid (address|hex)/i.test(String((e && e.message) || e));
  return {
    // One order at most per pass (one key). → true when an order was worked on.
    async pass() {
      const t = Math.floor(now() / 1000);
      if (dailyWei != null && today().wei >= dailyWei) {
        if (!spent.said) { spent.said = true; log(`gas relay: the day's gas cap (${dailyWei} wei) is reached; sending again from the next UTC day`); }
        return false;
      }
      let orders;
      try { orders = await listOrders(); } catch (e) { log(`gas relay: could not read the board: ${e.message}`); return false; }
      for (const k of unreadable) if (!orders.some((o) => o.id === k)) unreadable.delete(k);
      for (const x of orders) {
        const id = x.id;
        if (unreadable.has(id)) continue;
        if (now() - (tried.get(id) || 0) < retryMs) continue;
        if (Number(x.order.deadline) <= t + 20) continue;
        if (!feeOk(x.order)) { unreadable.add(id); log(`gas relay: order ${id.slice(0, 10)}: its fee token is not one the relay takes; leaving it`); continue; }
        try {
          if (await used(x.order.payer, x.order.nonce)) { await clear(x).catch(() => {}); continue; }
          const gas = await simulate(x);                       // throws when the contract would refuse it
          const [value, price] = [await feeWei(x), await gasPrice()];
          if (value == null) { log(`gas relay: order ${id.slice(0, 10)}: the fee cannot be valued; leaving it`); tried.set(id, now()); continue; }
          const cost = (BigInt(gas) * BigInt(price) * BigInt(marginBps)) / 10000n;
          if (value < cost) { log(`gas relay: order ${id.slice(0, 10)}: the fee (${value} wei) is under the gas (${cost} wei); leaving it`); tried.set(id, now()); continue; }
          const spend = BigInt(gas) * BigInt(price);
          if (dailyWei != null && today().wei + spend > dailyWei) { log(`gas relay: order ${id.slice(0, 10)}: its gas would pass the day's cap; leaving it`); tried.set(id, now()); continue; }
          if (dailyWei != null) today().wei += spend;          // counted before the send: a send that fails after it is broadcast still spent
          const tx = await send(x, gas);
          log(`gas relay: order ${id.slice(0, 10)} sent ${tx}`);
          await clear(x).catch(() => {});
          return true;
        } catch (e) {
          if (unreadableError(e)) {
            unreadable.add(id);
            log(`gas relay: order ${id.slice(0, 10)} cannot be read into a call (${String(e.message || e).slice(0, 140)}); leaving it for good`);
            return true;
          }
          log(`gas relay: order ${id.slice(0, 10)} failed: ${String(e.message || e).slice(0, 200)}`);
          tried.set(id, now());
          return true;
        }
      }
      return false;
    },
  };
}
