import { lockFeeSats } from '../dapp/btcswap-quotes.js';

// A desk operator pledges specific outputs from its own wallet. Change needs a new pledge.
export function makeDeskPledge(config) {
  const { outpoints, minDiscountBps, maxLockFeeSats } = config || {};
  if (!Array.isArray(outpoints) || outpoints.some(p => typeof p !== 'string' || !/^[0-9a-f]{64}:(0|[1-9][0-9]*)$/.test(p) || Number(p.split(':')[1]) > 0xffffffff))
    throw Error('pledge.outpoints must list lowercase txid:vout pairs');
  if (!Number.isInteger(minDiscountBps) || minDiscountBps < 0 || minDiscountBps > 9999)
    throw Error('set pledge.minDiscountBps between 0 and 9999');
  if (!Number.isSafeInteger(maxLockFeeSats) || maxLockFeeSats < 1)
    throw Error('set a positive pledge.maxLockFeeSats for the Bitcoin lock');
  const allowed = new Set(outpoints);
  return {
    includes: note => allowed.has(`${note.txid}:${note.vout}`),
    paysEnough: (value, out) => BigInt(out) > 0n && BigInt(out) * 10000n <= BigInt(value) * BigInt(10000 - minDiscountBps),
    withinLockFee: (pair, coins, notes) => lockFeeSats(pair, coins, notes) <= BigInt(maxLockFeeSats),
  };
}
