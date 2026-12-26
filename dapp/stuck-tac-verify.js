import { classifyStuckTac } from './stuck-tac-classify.js';

export function canonicalQuoteOutpoints(inputs) {
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 64) throw new Error('expected 1 to 64 outpoints');
  const out = inputs.map(i => {
    if (!i || typeof i.txid !== 'string' || !/^[0-9a-f]{64}$/i.test(i.txid) || !Number.isInteger(i.vout) || i.vout < 0 || i.vout > 0xffffffff) throw new Error('invalid outpoint');
    return { txid: i.txid.toLowerCase(), vout: i.vout };
  }).sort((a, b) => a.txid.localeCompare(b.txid) || a.vout - b.vout);
  for (let i = 1; i < out.length; i++) if (out[i].txid === out[i - 1].txid && out[i].vout === out[i - 1].vout) throw new Error('duplicate outpoint');
  return out;
}

// For v03: `getProtected` authenticates and checks
// expiry/config; vet must be provider-owned and must independently trace.
export async function verifyProtectedLock({ quoteId, offer, tx, getProtected, vet }) {
  if (typeof getProtected !== 'function' || typeof vet !== 'function') return { why: 'independent verification unavailable' };
  try {
    const q = await getProtected(quoteId);
    if (!q) return { why: 'protected quote invalid or expired' };
    const strip = x => String(x || '').replace(/^0x/i, '').toLowerCase();
    if (strip(offer.btc.asset) !== strip(q.btcAsset) || strip(offer.evm.asset) !== strip(q.evmAsset) || BigInt(offer.btc.value) !== BigInt(q.btcValue) || BigInt(offer.evm.amount) !== BigInt(q.evmAmount)) return { why: 'protected quote terms differ' };
    // The existing TAC lock format spends the funding commit at vin[0]; all
    // subsequent vins are note inputs and are also validated by verifyBtcLockOffer.
    const actual = canonicalQuoteOutpoints(tx.vin.slice(1).map(i => ({ txid: i.txid, vout: i.vout })));
    if (JSON.stringify(actual) !== JSON.stringify(q.outpoints)) return { why: 'protected quote inputs differ' };
    const verdicts = await vet(actual, { forceTrace: true });
    if (!(verdicts instanceof Map)) return { why: 'lineage unavailable', retry: true };
    const classification = classifyStuckTac(actual.map(i => verdicts.get(`${i.txid}:${i.vout}`)));
    if (classification === 'unknown') return { why: 'lineage unknown', retry: true };
    if (classification !== q.classification) return { why: 'lineage class differs' };
    return null;
  } catch { return { why: 'protected verification failed', retry: true }; }
}
