// A public RPC now and then answers "not found" for a transaction or receipt that exists (one load-balanced backend that has not seen
// the block yet). viem treats that as a plain error, not a host fault, so the failover transport never switches endpoint and a scan that
// needs the receipt fails on every pass. This wraps the two reads: on a not-found it asks the same client once more, then each
// fallback client in turn, and throws only when all of them say not found.
const NOT_FOUND = /could not be found|not found|TransactionNotFound|ReceiptNotFound/i;
export const isNotFound = (err) => NOT_FOUND.test(`${err?.name || ''} ${err?.shortMessage || ''} ${err?.message || ''}`);

export function withNotFoundFallback(client, fallbacks = []) {
  const via = (name) => async (args) => {
    let last;
    for (const c of [client, client, ...fallbacks]) {
      try { return await c[name](args); } catch (err) { if (!isNotFound(err)) throw err; last = err; }
    }
    throw last;
  };
  return Object.assign(Object.create(client), { getTransaction: via('getTransaction'), getTransactionReceipt: via('getTransactionReceipt') });
}
