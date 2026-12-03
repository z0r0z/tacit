// The daemon's tETH mode ("token": "teth" in the config): a provider that pays pool ether for tETH locked on Bitcoin (dapp/fastbridge-teth.js). A process
// with a key of its own. It differs from the TAC provider in: the asset on both sides (the pool's ether, bridged to Bitcoin as tETH); its Bitcoin
// transactions are bound transfers; every lock is screened against the reflection's live set; nothing refills it from a treasury; there is no reverse side
// (a send to Bitcoin through the pool is quicker than a swap that must wait for the proof).
//
// Pure: nothing here reads a network.

import { TETH_ASSET } from '../../dapp/fastbridge-teth.js';

export const isTeth = (C) => !!C && C.token === 'teth';

const uint = (name, v, { min = 0n } = {}) => {
  if (!/^\d{1,30}$/.test(String(v))) throw new Error(`${name} must be a whole number (got "${v}")`);
  const b = BigInt(v);
  if (b < min) throw new Error(`${name} must be at least ${min} (got ${v})`);
  return b;
};
// confirmations by amount, in 1e-8 ether units: one, two from 0.05, six from 1
const CONFS = [['0', 1], ['5000000', 2], ['100000000', 6]];

// The config checked and filled in; throws a plain sentence for a value that is not valid.
export function tethConfig(C) {
  if (C.pair) throw new Error('"token": "teth" and "pair" cannot both be set');
  if (C.reverse && C.reverse.enabled === true) throw new Error('a tETH provider has no reverse side');
  const q = C.quote || {};
  const min = uint('quote.minAmount (1e-8 ether units)', q.minAmount ?? '300000', { min: 100000n }), max = uint('quote.maxAmount (1e-8 ether units)', q.maxAmount ?? '2000000');
  const fee = Number(q.feeBps ?? 30);
  if (!Number.isInteger(fee) || fee < 0 || fee > 500) throw new Error(`quote.feeBps must be 0 to 500 (got "${q.feeBps}")`);
  return {
    ...C, btcAsset: TETH_ASSET, evmAsset: '0x' + TETH_ASSET, refill: false, anyTac: false, reverse: undefined,
    quote: { ...q, minAmount: String(min), maxAmount: String(max), feeBps: fee, flatFee: String(uint('quote.flatFee (1e-8 ether units)', q.flatFee ?? '20000')), validSecs: q.validSecs ?? 600, rate: { num: 1, den: 1 } },
    policy: { ...(C.policy || {}), confs: (C.policy && C.policy.confs) || CONFS },
  };
}
