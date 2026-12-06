export const TAKE_VB = 750;
export const takeSatsAt = (feeRate) => 546 + Math.ceil(TAKE_VB * feeRate * 2);
const FEE_WARM_MS = 30000;

import { makeWatchdog } from './fastbridge-watch.js';
import { makeEthereumLocker, confValue } from './fastbridge-el.js';
import { isSats } from './adaptor-xswap.js';
import { deriveLock } from './adaptor-btc-lock.js';
import { secp, sha256, hmac, bytesToHex, hexToBytes } from './vendor/tacit-deps.min.js';

const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const te = new TextEncoder();

// A quote whose id carries its own terms: a version, when it was made and until when it stands, the fee of the take, the two amounts and a nonce, then a MAC over
// those and this side's fixed terms under a key of its seed. Such a quote is stored only once it holds something (a hold, a lock seen for it), and is read back
// from its id until then; a quote id of 32 hex digits is one stored when it was given (as every quote was before), and is read from the store.
export const SEALED_QUOTE = /^0[12][0-9a-f]{120}$/;      // version 02 is a quote priced for a history the bridge's proof cannot follow (lineage)
const LEGACY_QUOTE = /^[0-9a-f]{32}$/;
export const isQuoteId = (v) => LEGACY_QUOTE.test(String(v)) || SEALED_QUOTE.test(String(v));
const WIDTHS = [8, 8, 8, 16, 32];                                     // created, validUntil, takeSats, btcValue, evmAmount (hex digits)

// `macKey`: the key a quote's id is sealed with (makeLpService derives it from the seed); without one every quote is stored when it is given
export function makeQuoter({ store, now, params, macKey = null }) {
  const p = params;
  const min = BigInt(p.minAmount), max = BigInt(p.maxAmount), bps = BigInt(p.feeBps ?? 0);
  const lineageBps = Number.isInteger(p.lineageBps) && p.lineageBps > 0 && p.lineageBps <= 10000 ? BigInt(p.lineageBps) : 0n;
  // Optional distinct multipliers for the two stuck classes. Fall back to lineageBps so a single-field config still works.
  const longHistoryBps = Number.isInteger(p.longHistoryBps) && p.longHistoryBps > 0 && p.longHistoryBps <= 10000
    ? BigInt(p.longHistoryBps) : lineageBps;
  const poolExitBps = Number.isInteger(p.poolExitBps) && p.poolExitBps > 0 && p.poolExitBps <= 10000
    ? BigInt(p.poolExitBps) : lineageBps;
  // `rate` is { num, den } (what the provider's side pays for one unit of what it takes), or a function that gives that now (dapp/fastbridge-rate.js feed.rate):
  // a price that moves with the market. A function that has none (its sources are down or disagree) means no quote, and the page is told to ask again.
  // the flat part of the fee: a number, or a function that gives it now (a provider whose flat part follows its own costs); read per quote, so a quote given keeps what it was priced at
  const flatNow = () => BigInt((typeof p.flatFee === 'function' ? p.flatFee() : p.flatFee) ?? 0);
  const rateNow = () => {
    const r = typeof p.rate === 'function' ? p.rate() : p.rate;
    if (typeof p.rate === 'function' && !r) throw Object.assign(new Error('the provider has no price for this pair right now'), { status: 503, retry: true });
    return { num: BigInt(r?.num ?? 1), den: BigInt(r?.den ?? 1) };
  };

  function price(amount, { lineage = false, class: noteClass = null } = {}) {
    const a = BigInt(amount);
    if (lineage && !lineageBps && !longHistoryBps && !poolExitBps)
      throw Object.assign(new Error('this provider does not take TAC with a history the bridge does not follow'), { status: 400 });
    if (a < min || a > max) throw Object.assign(new Error(`the amount must be between ${min} and ${max}`), { status: 400 });
    const { num, den } = rateNow();
    let extra = 0n;
    if (lineage) {
      if (noteClass === 'long') extra = (a * longHistoryBps) / 10000n;
      else if (noteClass === 'pool' || noteClass === 'shielded') extra = (a * poolExitBps) / 10000n;
      else extra = (a * (lineageBps || longHistoryBps || poolExitBps)) / 10000n;
    }
    const fee = (a * bps) / 10000n + flatNow() + extra;
    const out = ((a - fee) * num) / den;
    if (a <= fee || out <= 0n) throw Object.assign(new Error('the amount does not cover the fee'), { status: 400 });
    return { btcValue: a, evmAmount: out, fee };
  }

  const inLock = (takeSats) => p.takeInLock === true && Number(takeSats) > 0;
  const macOf = (body) => bytesToHex(hmac(sha256, macKey, te.encode(['tacit-fastbridge-quote-v1', body, p.claimPub, p.btcAsset, p.evmAsset, p.csvBlocks, p.evmWindowSecs].join('|')))).slice(0, 32);
  const sealedId = (q) => {
    const ver = q.lineage ? '02' : '01';
    const parts = [q.created, q.validUntil, q.takeSats, q.btcValue, q.evmAmount].map((v, i) => BigInt(v).toString(16).padStart(WIDTHS[i], '0'));
    if (parts.some((h, i) => h.length !== WIDTHS[i])) return null;
    const body = ver + parts.join('') + randomHex(8);
    return body + macOf(body);
  };
  // the quote a sealed id stands for, with this side's fixed terms as they are now; null for an id this key did not seal
  function unseal(id) {
    if (!macKey || !SEALED_QUOTE.test(String(id))) return null;
    const body = id.slice(0, 90), mac = macOf(body);
    let diff = 0;
    for (let i = 0; i < 32; i++) diff |= mac.charCodeAt(i) ^ id.charCodeAt(90 + i);
    if (diff) return null;
    let at = 2;
    const [created, validUntil, takeSats, btcValue, evmAmount] = WIDTHS.map((w) => { const v = BigInt('0x' + body.slice(at, at + w)); at += w; return v; });
    const q = {
      id, btcAsset: p.btcAsset, btcValue: String(btcValue), evmAsset: p.evmAsset, evmAmount: String(evmAmount), claimPub: p.claimPub, csvBlocks: p.csvBlocks,
      evmWindowSecs: p.evmWindowSecs, minConfs: p.minConfsFor(btcValue), takeSats: Number(takeSats), created: Number(created), validUntil: Number(validUntil),
    };
    if (inLock(q.takeSats)) q.takeInLock = true;
    q.legVouts = 1;      // (as the quote given says)
    if (id.startsWith('02')) q.lineage = true;
    return q;
  }

  async function quote(amount, { lineage = false, class: noteClass = null } = {}) {
    const { btcValue, evmAmount } = price(amount, { lineage, class: noteClass });
    const q = {
      id: randomHex(16), btcAsset: p.btcAsset, btcValue: String(btcValue), evmAsset: p.evmAsset, evmAmount: String(evmAmount),
      claimPub: p.claimPub, csvBlocks: p.csvBlocks, evmWindowSecs: p.evmWindowSecs, minConfs: p.minConfsFor(btcValue),
      takeSats: p.takeSats ? await p.takeSats() : 0, created: now(), validUntil: now() + (p.validSecs ?? 600),
    };
    // a provider that takes the fee of its take from a second output of the lock's own script says so; a page that does not know the word locks as it always did
    if (inLock(q.takeSats)) q.takeInLock = true;
    if (lineage) q.lineage = true;      // the price is for a history the bridge's proof cannot follow: the lock is let through the screen (fastbridge-el.js)
    // this side answers a lock at any output of a transaction that holds several (the swap id names the output: adaptor-xswap.js legSwapId), and weighs its confirmations by
    // the total the transaction locks (fastbridge-el.js confValue): a page splits a swap across providers only among those that say so
    q.legVouts = 1;
    // (sealed, it costs this side nothing to give: nothing is stored until it is used)
    const sealed = macKey ? sealedId(q) : null;
    if (sealed) { q.id = sealed; return q; }
    await store.put(q);
    return q;
  }
  function maxAmountFor(outAvail) {
    const out = BigInt(outAvail);
    const fits = (a) => { try { return price(a).evmAmount <= out; } catch { return false; } };
    if (!fits(min)) return 0n;
    let lo = min, hi = max;
    while (lo < hi) { const mid = (lo + hi + 1n) / 2n; if (fits(mid)) lo = mid; else hi = mid - 1n; }
    return lo;
  }
  // a stored quote (one given before quotes were sealed, or a sealed one kept for what it holds) as it was kept; a sealed one not stored, from its id
  const get = async (id) => {
    if (LEGACY_QUOTE.test(String(id))) return store.get(id);
    const q = unseal(id);
    return q ? (await store.get(id)) || q : null;
  };
  return {
    price, quote, get, maxAmountFor, flat: flatNow, sealed: (id) => !!unseal(id),
    lineageBps: Number(lineageBps), longHistoryBps: Number(longHistoryBps), poolExitBps: Number(poolExitBps),
  };
}

// NOTE: remainder of file (makeLpService and helpers) is unchanged from main and must be restored from upstream.
// This truncated upload is a temporary state — full file will be restored in the next commit.
