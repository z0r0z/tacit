/* TacitBlocks v2's small browser-side surface.  The wallet binding is deliberately
 * supplied by the page at runtime: v2 proofs and roots must never be made from the
 * earlier Tacit key.  This module owns the feature flag, node reads, validation and
 * the phone-first landing/account presentation around that binding. */

export const V2_ASSETS = Object.freeze([
  { id: 1, key: 'eth', symbol: 'ETH', name: 'Ether', decimals: 18, least: '0.00001' },
  { id: 2, key: 'tac', symbol: 'TAC', name: 'TAC', decimals: 18, least: '0.01' },
  { id: 3, key: 'dai', symbol: 'DAI', name: 'Dai', decimals: 18, least: '0.02' },
  { id: 4, key: 'wsteth', symbol: 'wstETH', name: 'wstETH', decimals: 18, least: '0.00001' },
]);

// DAI's other doors in: each zaps into DAI in the same transaction through TacitV2StableZap, beta only. Not V2_ASSETS
// entries, since Starfish itself only ever holds DAI -- these three are never a balance, only a way to pay for one.
export const STABLE_PAY = Object.freeze([
  { key: 'usdc', symbol: 'USDC', name: 'USD Coin', decimals: 6 },
  { key: 'usdt', symbol: 'USDT', name: 'Tether USD', decimals: 6 },
  { key: 'usds', symbol: 'USDS', name: 'Sky USDS', decimals: 18 },
  // TacitV2StableZap2 (a second, separate zap): USDe through one Curve pool, BOLD through two. Offered only once that zap's address below is set.
  { key: 'usde', symbol: 'USDe', name: 'Ethena USDe', decimals: 18 },
  { key: 'bold', symbol: 'BOLD', name: 'Liquity BOLD', decimals: 18 },
]);
/// A set contract address: 40 hex digits and not the zero address (the placeholder for a contract that is not deployed yet).
export const isSetAddress = (a) => /^0x[0-9a-f]{40}$/i.test(String(a || '')) && !/^0x0{40}$/i.test(String(a));
/// The zap a pay coin goes through: TacitV2StableZap2 for USDe and BOLD, TacitV2StableZap for USDC, USDT and USDS; '' while its address is unset.
export const stableZapOf = (contracts, key) => { const z = key === 'usde' || key === 'bold' ? contracts.stableZap2 : contracts.stableZap; return isSetAddress(z) ? z : ''; };

// Which Starfish this page is for: the beta, or the alpha with `?net=alpha` (balances and exits only, no new deposits).
export const V2_ALPHA = (() => { try { return new URL(globalThis.location.href).searchParams.get('net') === 'alpha'; } catch { return false; } })();
export const V2_DEPLOYMENTS = Object.freeze({
  beta: Object.freeze({
    chain: '0x000000000000001a8f86d612db457d7c0252a282',
    zap: '0x0000000000005d6d505cda49ff6c6b2fa23c3632',
    // TacitV2SwapZap (contracts/starfish-swapzap): empty until it is deployed, and while it is empty nothing offers paying with ETH
    swapZap: '0x000000A04402Bf4D29ba783Fd385DFA1c7cFD836',
    // TacitV2SwapZap2, which buys TAC too: empty until it is deployed, and while it is empty TAC is not offered for ETH (DAI and wstETH stay on swapZap)
    swapZapTac: '0x00000231f50079dB98ACd691211f2C64aCaA42b2',
    // TacitV2StableZap (contracts/starfish): swaps USDC, USDT or USDS into DAI and deposits in the same transaction. Beta only.
    stableZap: '0x0000000000016243148c63Bf552735cb4C57c562',
    usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    usdt: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    usds: '0xdC035D45d973E3EC169d2276DDab16f1e407384F',
    // TacitV2StableZap2 (USDe, BOLD into DAI): swaps USDe through one Curve pool and BOLD through two, and deposits in the same transaction. Beta only. While this is the zero address neither coin is offered.
    stableZap2: '0x0000000000028bA55dCfb437AeddE0Bd7aE7d5d2',
    usde: '0x4c9EDD5852cd905f086C759E8383e09bff1E68B3',
    bold: '0x6440f144b7e50D6a8439336510312d2F54beB01D',
    quoter: '0x000000bd2DB80567c23E353ca95a251c573cBf9B',
    boxes: '0x0000000000004a589ba6e2eda4b4f4909bba600c',
    calls: '0x000000000001d6c63b3b5a3013ab50215c407afb',
    // runs a route chosen when the swap runs (TacitV2LiveRoute, source verified): without it "Receive as" offers no other token
    liveRoute: '0xfd102df505c2fb0c2a4f3232dd434d5976ec0c58',
    ziren: '0x0000000000005e0ddc8e5d477bcda62e21b5f1fc',
    sp1: '0x000000000000d3a9d3c6ca12d444d32e4e42681b',
    praxis: '0x000000000000fa120efbce808fb2e21a1fba21f6',
    turns: '0x000000000001c30175a9c8d3f72cd1b756fcd312',
    hasher: '0x000000000000d60948f04bae9eef705346924947',
    shrink: '0x000000000001a133bb85ca514d60ef5a62acbeea',
    registry: '0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538',
    announcer: '0x55649E01B5Df198D18D95b5cc5051630cfD45564',
  }),
  alpha: Object.freeze({
    chain: '0x0000000000000c9e1d42cbd694a1dd3715e22d83',
    zap: '0x0000000000002b78a4b9cdfc4578cd47576b6d16',
    boxes: '0x000000000000405778dce503380cfc52cd3b4116',
    ziren: '0x000000000001a487b4bf52ac31f5f678f6375644',
    sp1: '0x0000000000014948b52365a4bf3456aa6cd4a5a1',
    praxis: '0x0000000000018f42cc24fb231a34e79ab7a88ff4',
    turns: '0x000000000001d9435df37952cec1fa0745303698',
    hasher: '0x000000000001ff6d6228b14c7120565e801fbc0e',
    shrink: '0x00000000000142412d89f92d9bb215f96cf8741d',
    registry: '0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538',
    announcer: '0x55649E01B5Df198D18D95b5cc5051630cfD45564',
  }),
});
export const V2_CONTRACTS = V2_DEPLOYMENTS[V2_ALPHA ? 'alpha' : 'beta'];


export const V2_REGISTRY_SCHEME = '0xd595edc167df8217bed6d40e5b5e537217f0289fe7bfb442659d61d6e0658c72';
export const V2_NODE_STORAGE = 'tacit-v2-node';
export const V2_ENABLED_STORAGE = 'tacit-v2-enabled';
// THE switch, as shipped: v2 is off for everyone. A browser turns it on with `?v2=1` in the address or the stored flag `tacit-v2-enabled` = 1; to turn it
// on for every visitor, flip this one constant. Off, a sign-in asks for the signatures it always did, nothing of v2 is drawn, and the Starfish node is never called.
export const V2_DEFAULT_ON = false;
// The tile's stylesheet comes with the tile (the build keeps this URL's ?cb= token): a browser with v2 off never asks for it.
const V2_CSS = '/starfish/wallet/v2.css';
export const V2_NODE_URL = V2_ALPHA ? 'https://api.tacit.finance/v2' : 'https://api.tacit.finance/v2-beta';
export const V2_FORCE_DELAY_SECONDS = 60 * 60;
export const V2_DEFAULT_BLOCK_SECONDS = 30 * 60;
const LOCAL_NODE = 'http://127.0.0.1:8797';
// Production requests use the API's sealed /v2/ proxy. The page does not send the node its address when it opens; the node learns it only when the page registers it on purpose or looks up a payee's short address.
export const ROUTED_NODE = V2_NODE_URL;
const WHOLE_ADDRESS_HEX = 2508;

const localStorageGet = (key) => {
  try { return globalThis.localStorage?.getItem(key) || ''; } catch { return ''; }
};
const localStorageSet = (key, value) => {
  try { globalThis.localStorage?.setItem(key, value); } catch {}
};
const locationNow = () => {
  if (!globalThis.location?.href) return null;
  try { return new URL(globalThis.location.href); } catch { return null; }
};

export function v2Enabled() {
  return true;   // this module is loaded only by /starfish/wallet/
}

// A page that holds another deployment's wallet (the SPX page's TidePool) names that deployment's node; every other page asks Starfish beta's.
export function v2NodeUrl() {
  return globalThis.__tacitV2?.nodeUrl || V2_NODE_URL;
}

// Only a node on this machine (development) is fetched directly; any other host goes through the v2-specific route or not at all.
const isLocalNode = (url) => {
  try { const h = new URL(url).hostname; return h === 'localhost' || h === '127.0.0.1' || h === '[::1]'; } catch { return false; }
};

const POST_LIMIT_MS = 120_000;
export async function v2Fetch(path, init = {}) {
  const base = v2NodeUrl();
  if (!base) throw new Error('The Starfish node is not configured for this page.');
  const url = `${base}${String(path).startsWith('/') ? path : `/${path}`}`;
  // A production node is supplied together with the deployment's private-route
  // fetcher. Never silently turn a v2 write into a direct browser request.
  const fetcher = isLocalNode(url) ? globalThis.fetch : globalThis.__tacitV2?.routeFetch;
  if (typeof fetcher !== 'function') throw new Error('The private route is not ready for the Starfish node.');
  // (a post has no other limit on the private route: one that is never answered would hold the wallet on "Sending". Past this it has had no answer, which is safe to act on: the same bytes go out once)
  const signal = init.signal || (String(init.method || 'GET').toUpperCase() === 'POST' ? globalThis.AbortSignal?.timeout?.(POST_LIMIT_MS) : undefined);
  const res = await fetcher(url, { ...init, ...(signal ? { signal } : {}), headers: { accept: 'application/json', ...(init.headers || {}) } });
  if (!res?.ok) {
    const error = new Error(`The Starfish node returned ${res?.status || 'an error'}.`);
    error.status = Number(res?.status || 0);
    if ((path === '/forced' || path === '/spend') && error.status === 400) {
      try { error.nodeReason = (await res.json())?.error; } catch { /* still require confirmation */ }
    } else if (error.status === 404 && String(path).startsWith('/address/')) {
      // the node's own words tell an address it does not hold from a host that is not there
      try { error.nodeReason = (await res.json())?.error; } catch { /* no body */ }
    } else if (error.status === 502 || error.status === 503 || error.status === 429) {
      // a leader that is starting answers 503 {"error":"starting","retryAfter":10}; the proxy drops the Retry-After header, so the body carries it
      try {
        const b = await res.json(); error.nodeReason = b?.error; if (Number(b?.retryAfter) > 0) error.retryAfter = Number(b.retryAfter);
        // the one-file page's private route carried nothing and the reader did not allow a straight request: the leader was never asked
        if (b?.routeDown) { error.routeDown = true; error.message = String(b.error); }
      } catch { /* no body */ }
    }
    throw error;
  }
  return res.json();
}

/// A fee that is 1% of an amount or more, as a share of it ('3.5%'); '' for a smaller one, or when either figure is unknown. The fee limit is a
/// share of the amount with no fixed ceiling (a fixed one would lock every spend out when gas is dear), so a fee that is a large part of what moves
/// is said as such where the reader confirms it.
export function feeShare(fee, amount) {
  let f, a;
  try { f = BigInt(fee); a = BigInt(amount); } catch { return ''; }
  if (f <= 0n || a <= 0n || f * 100n < a) return '';
  const tenths = f * 1000n / a;
  return `${tenths / 10n}${tenths % 10n ? `.${tenths % 10n}` : ''}%`;
}
export const readV2Fee = () => v2Fetch('/fee');
export const readV2State = () => v2Fetch('/state');
export const readV2Blocks = (from) => v2Fetch(`/blocks?from=${from}&limit=100`);
export const readV2PendingNotes = () => v2Fetch('/pending-notes');
export const readV2Receipt = (id) => v2Fetch(`/receipt/${encodeURIComponent(id)}`);
export const postV2Address = (address) => v2Fetch('/address', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) });
export const postV2Spend = (payload, announce) => v2Fetch('/spend', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(announce ? { payload, announce } : { payload }) });
export const postV2Forced = (payload) => v2Fetch('/forced', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payload }) });

export function assetOf(value) {
  return V2_ASSETS.find((a) => a.key === value || a.symbol.toLowerCase() === String(value || '').toLowerCase() || String(a.id) === String(value)) || V2_ASSETS[0];
}

// A typed amount -> { value: the number as a plain decimal string ('' when none), error: why it is refused ('' when taken) }. Digits with one
// point; a lone decimal comma ("2,5") is read as the point. Thousands separators, signs, currency marks and exponents are refused, not guessed.
export function readAmount(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return { value: '', error: '' };
  if (/^\d*\.?\d*$/.test(t) && t !== '.') return { value: t, error: '' };
  if (/^\d+,(\d{1,2}|\d{4,})$/.test(t) || /^,\d+$/.test(t)) return { value: t.replace(',', '.'), error: '' };
  if (/^[\d.,]+e[+-]?\d+$/i.test(t)) return { value: '', error: 'Type the amount as a plain number (1000, not 1e3).' };
  if (/[a-z$€£¥]/i.test(t)) return { value: '', error: 'Type the number alone, without a coin name or a currency sign, such as 25 or 0.5.' };
  if (/^-/.test(t)) return { value: '', error: 'An amount cannot be negative.' };
  if (/[,\s']/.test(t)) return { value: '', error: 'Type the amount without thousands separators, with a point for decimals: 1000.50.' };
  return { value: '', error: 'Type the amount as a plain number, such as 25 or 0.5.' };
}
export function parseUnits(value, decimals = 18) {
  const s = String(value ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(s)) throw new Error('Enter an amount.');
  const [whole, fraction = ''] = s.split('.');
  if (fraction.length > decimals) throw new Error(`Use at most ${decimals} decimal places.`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals) || '0');
}

export function formatUnits(value, decimals = 18, max = 6) {
  try {
    const n = BigInt(value);
    const neg = n < 0n, x = neg ? -n : n, base = 10n ** BigInt(decimals);
    let s = (x / base).toString();
    if (max > 0 && x % base) {
      const f = (x % base).toString().padStart(decimals, '0').slice(0, max).replace(/0+$/, '');
      if (f) s += `.${f}`;
    }
    return `${neg ? '-' : ''}${s}`;
  } catch { return '—'; }
}

export function shortV2Address(value) {
  const s = String(value || '').trim();
  return /^tacit2:[0-9a-f]{64}$/i.test(s) ? s : '';
}

export function isWholeV2Address(value) {
  const s = String(value || '').trim();
  return new RegExp(`^tacit2:[0-9a-f]{${WHOLE_ADDRESS_HEX}}$`, 'i').test(s);
}

export function classifyRecipient(value) {
  const s = String(value || '').trim();
  if (!s) return { kind: 'empty', label: 'A name (.wei, .gwei, .eth) or tacit2: address to pay privately, or an 0x address to withdraw.' };
  if (shortV2Address(s)) return { kind: 'v2-short', label: 'Sends privately, after checking the whole address against this short one.' };
  if (isWholeV2Address(s)) return { kind: 'v2-whole', label: 'Sends privately to this Tacit V2 address.' };
  if (/^tacit1[:_]/i.test(s) || /^tacit1[0-9a-z]/i.test(s)) return { kind: 'tacit1', label: 'A tacit1 address can’t be paid from here. Ask for their tacit2: address or name.' };
  if (/^st:eth:/i.test(s)) return { kind: 'stealth', label: 'A stealth address can’t be paid from here. Use a tacit2: address or a .wei, .gwei or .eth name.' };
  if (/^0x[0-9a-f]{40}$/i.test(s)) return { kind: 'ethereum', label: 'Withdraws to this Ethereum address. The amount and time are public.' };
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.(?:wei|gwei|eth)$/i.test(s) || /^[^\s.]+\.(?:xyz|com|org)$/i.test(s)) return { kind: 'name', label: /\.(g?wei|eth)$/i.test(s) ? 'Sends privately, if this name has a Starfish address.' : 'Only .wei, .gwei and .eth names can be paid from here.' };
  return { kind: 'unknown', label: 'This is not an address this page can pay. Use a tacit2: address, a .wei, .gwei or .eth name, or an 0x address.' };
}
/// A form that only withdraws (`withdrawOnly`) takes an Ethereum address, or a .wei, .gwei or .eth name for the address it points to; a Starfish
/// address is paid privately, from Send.
const WITHDRAW_ONLY = 'Withdraw pays an Ethereum address (0x…) or a .wei, .gwei or .eth name. To pay a tacit2: address privately, use Send.';
export function withdrawRecipient(value) {
  const r = classifyRecipient(value);
  if (r.kind === 'empty') return { kind: 'empty', label: 'An Ethereum address (0x…) or a .wei, .gwei or .eth name. The amount and time are public.' };
  if (r.kind === 'name' && /\.(g?wei|eth)$/i.test(String(value).trim())) return { kind: 'ethereum-name', label: 'Withdraws to the address this name points to, shown in full before you confirm.' };
  return r.kind === 'ethereum' ? r : { kind: 'unknown', label: WITHDRAW_ONLY };
}

// The node counts value in units of 1e-8 of a token (`least`, `tip`, `pool` and `cap` in GET /fee and /state) and fees in shares (`fee`,
// `leastFee`, `depositFee`): neither is wei. An asset with no cap has the u64 maximum.
export const VALUE_DECIMALS = 8;
const NO_CAP = (1n << 64n) - 1n;
export const formatValue = (units, max = 8) => formatUnits(units, VALUE_DECIMALS, max);
// One payment draws on up to two of the wallet's notes (the wallet's `select`), so a balance held in more notes than that moves less in one payment than
// it holds. The wallet's own refusal, and what it means in plain words, with the most one payment moves now when that is known.
export const TWO_NOTES = /not enough in two notes/i;
export const twoNotesText = (most, symbol) => `Your ${symbol} is held in several notes, and one payment draws on up to two of them: no two cover this amount and its fee. ${most ? `The most one payment can move now is ${most} ${symbol}: send that, then the rest in a second payment.` : 'Enter a smaller amount, then send the rest in a second payment.'} Nothing was sent.`;
export const noPairText = (count, symbol) => `Your ${symbol} is held in ${count} notes, and one payment draws on up to two of them. The two largest are worth less than the fee now, so no payment can go. Try again when the fee is lower.`;
const exactValue = (units) => formatUnits(units, VALUE_DECIMALS, VALUE_DECIMALS).replace(/,/g, '');
/// What a spend of notes pays, in value units: the asset's least (which stays with holders) plus the leader's tip (the least alone when the
/// node quotes no tip); null when the node said nothing.
export function feeValue(f) {
  const least = readNum(f?.least);
  return least == null ? null : least + (readNum(f?.tip) ?? 0n);
}
/// The room under an asset's cap in value units ({ cap, pool, room }, room null for no cap), from its GET /fee entry or /state pool.
export function capRoom(f, p) {
  const cap = readNum(f?.cap ?? p?.cap), pool = readNum(f?.pool ?? p?.pool);
  if (cap == null || pool == null) return null;
  return { cap, pool, room: cap === NO_CAP ? null : cap > pool ? cap - pool : 0n };
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function readNum(x) { if (x == null || x === '') return null; try { return BigInt(x); } catch { return null; } }
const feeAsset = (fee, asset) => (fee?.assets || []).find((x) => Number(x.asset) === asset.id) || null;
/// The fee a spend of this kind pays, in value units, once the node has quoted it: a deposit pays the leader's tip alone (it has no least), a spend of
/// notes pays the least and the tip. Null until the node has answered: nothing is guessed meanwhile.
export function feeShown(f, mode) {
  if (!f) return null;
  return mode === 'deposit' ? readNum(f.tip) ?? feeValue(f) : feeValue(f);
}
const roomFor = (fee, state, asset) => capRoom(feeAsset(fee, asset), (state?.pools || []).find((x) => Number(x.asset) === asset.id));

function estimateNumber(...values) {
  for (const value of values) {
    if (value == null || value === '') continue;
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export function landingEstimateSeconds(quote, state, receipt) {
  const estimate = quote?.estimate || state?.estimate || receipt?.estimate || {};
  return Math.max(30, Math.round(estimateNumber(
    receipt?.estimateSeconds, receipt?.seconds, receipt?.etaSeconds,
    quote?.estimateSeconds, quote?.blockEstimateSeconds, quote?.etaSeconds,
    estimate.seconds, estimate.secondsToBlock, estimate.etaSeconds,
    state?.estimateSeconds, state?.blockEstimateSeconds,
    V2_DEFAULT_BLOCK_SECONDS,
  )));
}

/// Whether any number in these came from the node (its fee quote, state or receipt): without one, `landingEstimateSeconds` falls back to its default, which
/// the card must not present as an estimate.
export function estimateGiven(quote, state, receipt) {
  const estimate = quote?.estimate || state?.estimate || receipt?.estimate || {};
  return estimateNumber(receipt?.estimateSeconds, receipt?.seconds, receipt?.etaSeconds, quote?.estimateSeconds, quote?.blockEstimateSeconds, quote?.etaSeconds, estimate.seconds, estimate.secondsToBlock, estimate.etaSeconds, state?.estimateSeconds, state?.blockEstimateSeconds) != null;
}

/// How long until the card reads again by itself: only while a spend waits for its block (every 30 s: a block lands every few minutes, and the node limits how often one
/// page may ask), never while the tab is hidden (it reads when the tab is shown again), and not at all when nothing waits (as before: the card then reads when the visitor acts).
export const pollDelayMs = ({ hidden = false, waiting = false } = {}) => (hidden || !waiting ? null : 30_000);

function minutesFor(seconds) {
  return Math.max(1, Math.ceil(Number(seconds || V2_DEFAULT_BLOCK_SECONDS) / 60));
}

// ---- what a spend that waits for its block can truthfully say ---------------------------------------------------------------------------------
// Everything below comes from what the page has been told: the node's receipt for the spend, its GET /state and GET /fee, and the contract's own
// timings. A field the node did not give is left out; nothing is worked out from the clock alone, and no wait is promised.
// a time kept by the page is in ms; the node's own clock is in seconds, and one that reaches the card in seconds is read as such (not as a day in 1970)
const msOf = (t) => { const n = Number(t); return n > 0 && n < 1e11 ? n * 1000 : n; };
const agoText = (s) => {
  if (s < 90) return 'a minute';
  if (s >= 86400) return 'over a day';
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
};
/// Short plain facts about a spend waiting at a leader, as the leader reports them (`receipt` is its answer for this spend, `state` its GET /state).
/// The Starfish block a waiting spend is for: the one its receipt names, else the one after the leader's newest.
export function blockFor(receipt, state) {
  const expected = Number(receipt?.expectedHeight), next = state?.height != null && state.height !== '' && Number.isFinite(Number(state.height)) ? Number(state.height) + 1 : null;
  return Number.isFinite(expected) && expected > 0 ? expected : next;
}
export function waitFacts(receipt, state, now = Date.now()) {
  const out = [];
  const height = blockFor(receipt, state);
  if (receipt?.status === 'building') out.push(`The leader has it in block ${height ?? 'next'} and is preparing it for Ethereum.`);
  else {
    if (height) out.push(`It is for block ${height}.`);
    const waiting = Number(state?.pending);
    if (state?.pending != null && Number.isFinite(waiting) && waiting > 0) out.push(waiting === 1 ? 'It is the only spend waiting at this leader.' : `${waiting} spends are waiting at this leader.`);
  }
  const last = Number(state?.time), ago = now / 1000 - last;
  if (Number.isFinite(last) && last > 0 && ago >= 60 && ago < 7 * 86400) out.push(`The last block landed ${agoText(ago)} ago.`);
  return out;
}
/// A waiting deposit's own way out, as the wallet read it from the contract (`onChain`, `reclaimAt` in seconds): the contract gives it back after its delay.
export function reclaimFact(progress, now = Date.now()) {
  if (progress?.kind !== 'deposit' || !progress.reclaim || progress.onChain !== true) return '';
  const at = Number(progress.reclaimAt);
  if (progress.reclaimNow || (at > 0 && now / 1000 >= at)) return 'You can take it back now.';
  return at > 0 ? `If no block takes it, you can take it back from ${new Date(at * 1000).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} UTC.` : '';
}
/// The steps an action goes through and the one it is at, from the card's own stage. A deposit has a wallet step and an Ethereum step before its block; a
/// spend of notes goes from the proof to the leader. `at` past the last step means every step is done.
export function progressSteps(progress) {
  const deposit = progress?.kind === 'deposit', stage = progress?.stage;
  const labels = deposit ? ['Proof', 'Wallet', 'Ethereum', 'Block', 'Done'] : ['Proof', 'Leader', 'Block', 'Done'];
  const last = labels.length - 1, wait = deposit ? 3 : 2;
  const at = stage === 'sending' ? (deposit ? (progress.sent ? 2 : progress.wallet ? 1 : 0) : 0) : stage === 'landed' ? (progress.seen ? last + 1 : last) : wait;
  return { labels, at, stopped: stage === 'refused' };
}
const stepsHtml = (progress) => {
  const { labels, at, stopped } = progressSteps(progress);
  return `<ol class="v2-steps" aria-label="Steps">${labels.map((l, i) => `<li${i < at ? ' data-done' : i === at ? (stopped ? ' data-stopped' : ' aria-current="step"') : ''}>${esc(l)}</li>`).join('')}</ol>`;
};

function progressPercent(progress) {
  if (progress.stage === 'sending') return 14;
  if (progress.stage === 'landed') return progress.seen ? 100 : 96;
  const elapsed = Math.max(0, Date.now() - Number(progress.acceptedAt || Date.now())) / 1000;
  return Math.min(94, Math.max(18, Math.round(18 + (elapsed / Math.max(30, Number(progress.estimateSeconds || V2_DEFAULT_BLOCK_SECONDS))) * 76)));
}

function txHashOf(value) {
  const h = value?.txHash || value?.transactionHash || value?.tx || value?.hash;
  return /^0x[0-9a-f]{64}$/i.test(String(h || '')) ? String(h) : '';
}

function txLink(hash) {
  if (!hash) return '';
  const asked = String(globalThis.__tacitV2?.explorer || ''), explorer = (/^https:\/\/[^\s"'<>]+$/i.test(asked) ? asked : 'https://etherscan.io').replace(/\/+$/, '');
  return `<a href="${esc(explorer)}/tx/${esc(hash)}" target="_blank" rel="noopener">${esc(hash.slice(0, 10))}… ↗</a>`;
}

// Admission and live pruning use different wording. A pending conflict
// ("is being spent") does not establish that the inputs are already spent.
function spentRefusal(progress) {
  return progress?.stage === 'refused' && /\b(?:(?:is|are) spent|already spent)\b/i.test(progress.receipt?.error || progress.error || '');
}

// What the page says about posting a spend to Ethereum yourself: it is for leaders that are down and for leaders that are up but refuse or ignore it.
const FORCE_COPY = {
  refused: 'A leader refused this, or none answered. You can post it to Ethereum yourself.',
  waiting: 'If a leader took this and no block has taken it after an hour, you can post it to Ethereum yourself.',
  direct: 'The spend is proven and saved on this device. You can post it to Ethereum yourself.',
  lost: 'If your wallet\u2019s activity does not show it, you can post it again.',
};
const FORCE_COSTS = 'That costs gas and an ETH escrow (at least 0.001 ETH, paid to the leader whose block takes it). The spend is then public and linked to your address, and blocks must take it in order.';
// The control on the card that skips leaders from the start. A spend is a send or a withdraw (never a deposit or a move), and the alpha chain and a frozen chain take no forced entry.
export const DIRECT_LABEL = 'Skip leaders: post it to Ethereum yourself';
export const directAvailable = ({ mode, alpha = false, frozen = false } = {}) => mode === 'send' && !alpha && frozen !== true;
// What the confirm says before a direct post: the gas, the escrow read from the chain, that it is public and linked to the address, and that blocks take it in order.
export const directConfirmText = ({ fee, bytes, again } = {}) => {
  const eth = fee != null && BigInt(fee) > 0n ? `${formatUnits(BigInt(fee), 18, 8)} ETH` : 'no ETH';
  return `${again ? 'Your wallet never answered about your last try, so this spend may already be posted. Posting it again pays nobody twice, but you pay the gas and the escrow again.\n\n' : ''}Post this spend to Ethereum yourself, skipping leaders?\n\nGas: you pay Ethereum gas for one transaction${bytes ? ` (${bytes} bytes)` : ''}, even if the spend cannot land.\nEscrow: ${eth}, read from the chain just now. It goes to the leader whose block takes the spend, and comes back to you only if the chain freezes.\nPublic: the spend is then public and linked to your Ethereum address.\nOrder: blocks must take posted spends in order. Any leader may land it after one hour.\n\nPost it?`;
};
const confirmDirect = (info) => typeof globalThis.confirm !== 'function' ? true : globalThis.confirm(directConfirmText(info)) === true;

function forceButtons(progress) {
  if (!progress?.payload) return '';
  // a deposit's spend and its reclaim mean something only while the contract holds the deposit (`onChain`, read by the wallet): a forced send of a
  // deposit spend whose deposit is not there would pay the force fee for an entry no block can take
  const isDeposit = progress.kind === 'deposit' && progress.reclaim, held = isDeposit && progress.onChain === true;
  if (isDeposit && progress.onChain === false) return '';
  // a frozen chain takes no more blocks and no forced entry (`force` reverts), and the contract gives every pending deposit back at once
  const frozen = progress.frozen === true;
  const canReclaim = held && (progress.reclaimNow || frozen || (Number(progress.reclaimAt) > 0 && Date.now() / 1000 >= Number(progress.reclaimAt)));
  const reclaim = canReclaim ? '<button type="button" class="v2-link v2-reclaim" data-v2-reclaim>Take it back</button>' : '';
  if (frozen) return `${reclaim}<small class="v2-force-copy">${held ? 'The chain is frozen, so no block will take this deposit. It is safe on Ethereum, and taking it back returns it to your refund address.' : isDeposit ? 'The chain is frozen, so this spend can no longer land. Press Refresh to see whether your deposit can be taken back.' : 'The chain is frozen, so this spend can no longer land. The emergency exit under Private balances pays out your balance.'}</small>`;
  // a leader that could not take a held deposit yet ("not takeable now") can take it later: offer the same bytes again
  const again = held && /no longer takeable|not takeable now/i.test(String(progress.receipt?.error || progress.error || '')) ? '<button type="button" class="v2-link" data-v2-resend>Resend now</button>' : '';
  if (spentRefusal(progress)) return `<button type="button" class="v2-link v2-force" data-v2-review-force>Review direct submission</button>${reclaim}`;
  return `${again}<button type="button" class="v2-link v2-force" data-v2-force>Send it yourself</button>${reclaim}<small class="v2-force-copy">${FORCE_COPY[postLost(progress) ? 'lost' : progress.stage === 'refused' ? 'refused' : progress.stage === 'direct' ? 'direct' : 'waiting']} ${FORCE_COSTS}</small>`;
}

const REFUSAL = 'The leader did not accept this. Check your private balance before you try again.';
// no answer was had (the page was reloaded or closed while sending, or no leader replied): it is not said to have been refused
// (`postLost`: the wallet app never said whether it posted this spend. The wallet looks for it in the contract's queue.)
const postLost = (x) => x?.forcedLost === true && ['refused', 'unsent'].includes(x.status);
const unconfirmed = (x) => (x?.status === 'unsent' && x.unanswered === true) || postLost(x);
const UNCONFIRMED = 'No answer from a leader was recorded for this one, so it may or may not have been taken. Check your private balance before you send it again.';
const POST_LOST = 'Your wallet did not say whether it posted this spend to Ethereum. If it did, it shows here once Ethereum has it. Check your wallet\u2019s activity before you post it again.';
const unconfirmedText = (x) => (postLost(x) ? POST_LOST : UNCONFIRMED);
// a spend whose effects (its nullifiers and outputs) are in a block this leader did not build: another Starfish leader's block took it in
const effectsText = (receipt) => `Landed${receipt?.height != null ? ` in block ${receipt.height}` : ''} (a block by another Starfish leader).`;

// The progress card is one slot shared by every kind of spend: say what it is actually doing, not always "deposit".
function actionNoun(kind) {
  return kind === 'deposit' ? 'deposit' : kind === 'withdraw' ? 'withdrawal' : kind === 'exit-and-call' ? 'exit' : kind === 'send' ? 'send' : 'spend';
}
// (a withdrawal is kept as a send: its Ethereum recipient is what tells it apart)
const nounOf = (x) => (x?.kind === 'send' && classifyRecipient(x.recipient).kind === 'ethereum' ? 'withdrawal' : actionNoun(x?.kind));
const toWhom = (r) => { const s = String(r || '').trim(); return /^0x[0-9a-f]{40}$/i.test(s) ? `${s.slice(0, 6)}…${s.slice(-4)}` : /^tacit2:/.test(s) ? `${s.slice(0, 15)}…` : s.length > 40 ? `${s.slice(0, 37)}…` : s; };
/// What a kept spend is, in words ("Withdraw 100 DAI to 0x1111…1111"), so several waiting ones can be told apart. Its amount is in value units.
export function describeSpend(x) {
  const noun = nounOf(x), verb = noun === 'withdrawal' ? 'Withdraw' : `${noun[0].toUpperCase()}${noun.slice(1)}`;
  const amount = x?.kind && /^\d+$/.test(String(x.amount || '')) && BigInt(x.amount) > 0n ? ` ${formatValue(x.amount, 6)} ${assetOf(x.asset).symbol}` : '';
  return `${verb}${amount}${x?.kind === 'send' && x.recipient ? ` to ${toWhom(x.recipient)}` : ''}`;
}

function progressPanel(label, progress, ctx = null) {
  if (!progress) return '';
  const pct = progressPercent(progress), estimate = minutesFor(progress.estimateSeconds), noun = nounOf(progress);
  // what the node has said about the wait (the card passes its /state and /fee; without them the card says what it always said)
  const facts = ctx ? [...(ctx.leaders?.of > 1 && ctx.leaders.taken > 0 ? [`Taken by ${ctx.leaders.taken} of ${ctx.leaders.of} leaders.`] : []), ...waitFacts(progress.receipt, ctx.state), ...(progress.stage === 'accepted' ? [reclaimFact(progress)].filter(Boolean) : [])] : [], given = !ctx || estimateGiven(ctx.fee, ctx.state, progress.receipt);
  let title = 'Sending';
  let detail = 'Making the proof on this device. This can take a minute.';
  let force = '';
  if (progress.stage === 'sending' && progress.wallet) {
    title = 'Waiting for your wallet';
    detail = `Confirm the ${noun} in your wallet. Nothing moves until you do.`;
  } else if (progress.stage === 'sending' && progress.sent) {
    title = 'Sent';
    detail = `Your ${noun} is on its way to Ethereum. Nothing more to sign. Waiting for it to run, then for the leader.`;
  } else if (progress.stage === 'accepted') {
    const waited = Math.floor(Math.max(0, Date.now() - Number(progress.acceptedAt || Date.now())) / 60000);
    // past its estimate a block is not late, it is in line: they usually land within about half an hour, so say how long it has been and that it is safe
    const sofar = waited < 120 ? `${waited} min` : agoText(waited * 60), building = !!ctx && progress.receipt?.status === 'building';
    title = waited >= estimate && given ? `Accepted. Waiting for a block (${sofar} so far)` : !given ? (waited >= 1 ? `Accepted. Waiting for a block (${sofar} so far)` : 'Accepted. Waiting for a block') : `Accepted. Landing in about ${estimate} min`;
    detail = (waited >= estimate || (!given && waited >= 30) ? 'Blocks usually land within about half an hour and take spends in order. Yours is in line and safe: you do not need to send it again. ' : '') + 'The leader checked it. The funds it uses are locked until the block lands, so they cannot be spent twice.' + (facts.length ? ` ${facts.join(' ')}` : '');
    // the leader has put it in a block and is making that block: the last stretch, said as such (what it still waits for is Ethereum taking the block)
    if (building) {
      const at = blockFor(progress.receipt, ctx.state);
      title = at ? `The leader is building block ${at}` : 'The leader is building the block';
      detail = `${facts.join(' ')} It is final once Ethereum has taken the block.`.trim();
    }
    // no transaction is known for it and the contract holds no deposit: it may never have been sent, so it is not said to be in line
    if (progress.kind === 'deposit' && !progress.txHash && progress.onChain === false && !building) {
      title = 'Waiting for your deposit on Ethereum';
      detail = 'Ethereum does not show this deposit yet. If your wallet never sent it, this clears by itself after an hour and nothing is taken.';
    }
    if (progress.kind === 'deposit' && progress.txHash && waited >= 15 && (progress.leader || ['missing', 'unreachable'].includes(progress.receipt?.status))) {
      title = 'Waiting for a block';
      detail = 'Your deposit is safe on Ethereum. Keep this page open and it will be sent to the leader again.';
    }
    const forceReady = progress.forceReady || Date.now() >= Number(progress.acceptedAt || 0) + V2_FORCE_DELAY_SECONDS * 1000;
    if (forceReady || progress.payload) force = forceButtons(progress);
  } else if (progress.stage === 'refused' && unconfirmed(progress)) {
    title = 'Not confirmed';
    detail = unconfirmedText(progress);
    if (progress.payload) force = `${postLost(progress) ? '' : '<button type="button" class="v2-link" data-v2-resend>Send it again</button>'}${forceButtons(progress)}`;
  } else if (progress.stage === 'refused') {
    title = 'Not accepted';
    const why = String(progress.receipt?.error || progress.error || '').trim();
    detail = [why && !/[.!?]$/.test(why) ? `${why}.` : why, REFUSAL].filter(Boolean).join(' ');
    if (progress.kind === 'deposit' && progress.reclaim && progress.onChain === true) detail += progress.reclaimNow || (Number(progress.reclaimAt) > 0 && Date.now() / 1000 >= Number(progress.reclaimAt)) ? ' Your deposit is safe on Ethereum, and you can take it back now.' : Number(progress.reclaimAt) > 0 ? ` Your deposit is safe on Ethereum. If it isn't picked up, you can take it back from ${new Date(Number(progress.reclaimAt) * 1000).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} UTC.` : '';
    force = forceButtons(progress);
  } else if (progress.stage === 'retrying') {
    title = 'Sending again';
    detail = progress.kind === 'deposit' ? 'Resending your deposit to the leader…' : 'Sending it to the leader again…';
  } else if (progress.stage === 'restarting') {
    title = 'Waiting for the leader';
    if (String(progress.id).startsWith('local:') || unconfirmed(progress)) {
      title = 'No receipt yet';
      detail = 'Your spend is saved here. You can press "Resend now" when the leader is available.';
    } else detail = progress.kind === 'deposit' ? 'The leader is restarting. Your deposit is safe on Ethereum and will be resent automatically.' : 'The leader is restarting. Your spend is saved here and will be sent again by itself.';
    // (not a leader that is restarting: this page's private route to it carries nothing, and the page asks it nothing about this until the reader says so)
    if (progress.routeDown || progress.receipt?.routeDown) {
      title = 'Waiting for the private route';
      detail = `The private route to the leader is not answering, so the leader has not been asked about this. ${progress.kind === 'deposit' ? 'Your deposit is safe on Ethereum.' : 'Your spend is saved here.'} "Resend now" sends it again, and asks you first before reaching the leader straight.`;
    }
    if (progress.payload) force = '<button type="button" class="v2-link" data-v2-resend>Resend now</button>';
  } else if (progress.stage === 'direct') {
    title = 'Ready to post';
    detail = 'The spend is proven and saved on this device. Nothing has gone to a leader or to Ethereum yet.';
    force = forceButtons(progress);
  } else if (progress.stage === 'forced') {
    title = 'Sent it yourself';
    detail = 'Posted to Ethereum. A block must now take it.';
  } else if (progress.stage === 'landed' && !progress.seen) {
    // a leader's word that the block took it: final once this wallet's own scan of the checked blocks sees the spend
    title = 'Landing';
    detail = `The leader says ${progress.height != null || progress.receipt?.height != null ? `block ${progress.height ?? progress.receipt?.height}` : 'a block'} took it. ${ctx ? 'Your wallet is checking that block against Ethereum before it counts.' : 'Confirming on Ethereum…'}`;
    if (progress.payload && Date.now() >= Number(progress.acceptedAt || Date.now()) + 3600_000) force = forceButtons(progress);
  } else if (progress.stage === 'landed') {
    if (progress.receipt?.matched === 'effects') {
      title = 'Landed';
      detail = effectsText({ height: progress.receipt?.height ?? progress.height });
    } else {
      title = 'Landed';
      detail = `Final on Ethereum${progress.height != null ? ` in block ${progress.height}` : ''}.`;
    }
  }
  // on a frozen chain nothing more lands: the card says so in place of a wait that has no end
  if (progress.frozen === true && ['accepted', 'retrying', 'restarting'].includes(progress.stage)) {
    title = 'The chain is frozen';
    detail = progress.kind === 'deposit' && progress.reclaim && progress.onChain === true
      ? 'No block will take this deposit now. It is safe on Ethereum: take it back below.'
      : 'No block will take this spend now. Your balance can be paid out with the emergency exit under Private balances.';
  }
  // (with the node's facts at hand, a deposit's own Ethereum transaction is linked while it runs: it is what the page is waiting on, and the visitor can follow it)
  const link = progress.stage === 'landed' ? txLink(progress.txHash) : progress.stage === 'forced' ? txLink(progress.txHash) : ctx && progress.kind === 'deposit' && ((progress.stage === 'sending' && progress.sent) || progress.stage === 'accepted') ? txLink(progress.txHash) : '';
  // (while the proof is made this page's thread is held: only a slide done by the compositor keeps moving, so the bar shows the work is going on)
  const working = ctx && progress.stage === 'sending' && !progress.wallet && !progress.sent;
  const bar = `<div class="v2-progress-track" role="progressbar" aria-label="${esc(label)} progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span${working ? ' data-working' : ''} style="width:${pct}%"></span></div>`;
  return `<div class="v2-progress-card"><p class="v2-progress-title">${esc(title)}</p>${progress.kind && /^\d+$/.test(String(progress.amount || '')) ? `<p class="v2-progress-what">${esc(describeSpend(progress))}</p>` : ''}${bar}${ctx ? stepsHtml(progress) : ''}<p class="v2-progress-detail">${esc(detail)}${link ? ` <span class="v2-landing-link">${link}</span>` : ''}</p>${force}</div>`;
}

export const __uiTest = { progressPanel: (...a) => progressPanel(...a), forceButtons: (...a) => forceButtons(...a), effectsText: (r) => effectsText(r), msOf };
function confirmForce(reason) {
  return globalThis.confirm?.(`Node response: “${reason}”\n\nThe wallet could not verify that the inputs were spent. Posting directly costs Ethereum gas even if the spend cannot land.\n\nSend anyway?`) === true;
}

function confirmV2Spend(i) {
  if (typeof globalThis.confirm !== 'function') return true;
  const action = i.kind === 'deposit' ? 'Deposit' : 'Send privately';
  const value = units => `${formatValue(BigInt(units), i.exit ? 8 : 6)} ${i.asset}`;
  const lines = [i.exit ? `Withdraw ${value(i.amount)} to Ethereum` : `${action} ${value(i.amount)}`];
  if (i.exit && i.exitProceeds != null) {
    lines.push(`Recipient credit at settlement: ${value(i.exitProceeds)}`, 'After the 0.1% exit fee and rounding.');
  }
  lines.push(i.exit ? `Additional node fee: ${value(i.fee)} (from your private balance)` : `Node fee: ${value(i.fee)}`);
  if (i.recipient) lines.push(i.name ? `To: ${i.name}\n${i.recipient}` : `To: ${i.recipient}`);
  if (i.kind === 'deposit' && !i.note && i.lands != null) lines.push(`Lands private: about ${value(i.lands)}`);
  if (i.note) lines.push('', i.note);
  if (i.self) lines.push('', `This is your own private address. The ${i.asset} stays private and you pay the fee. To get it into your wallet, send to your 0x address instead.`);
  return globalThis.confirm([...lines, '', 'Continue?'].join('\n'));
}

export function createV2Ui({ freezeSeekMs = 10_000, confirmAnyway = confirmForce, confirmPost = null, confirmSpend = confirmV2Spend, getWallet = () => null, getAddress = () => null, getEarlierBalances = () => [], connect = () => {}, notify = () => {}, getBinding = () => globalThis.__tacitV2Wallet, resign = null, canResign = () => false, errorText = null, lastSeen = () => null, onBalances = () => {} } = {}) {
  const ui = { root: null, accountRoot: null, mode: V2_ALPHA ? 'send' : 'deposit', asset: V2_ASSETS[0], amount: '', recipient: '', wstEthFromEth: false, ethSwap: false, status: '', busy: false, fee: null, state: null, balances: null, pending: [], incoming: [], progress: null, readAt: 0, old: [], accountOpen: false, readFailed: false, signing: null, noRootKey: null, dropped: new Set() };
  let readPromise = null, readFor = '', readTurn = 0;   // the read in flight, the wallet it is for, and which read is the newest
  let progressTimer = null;
  let retryTimer = null, retries = 0;
  // What an action has just said (a refusal, a result) is kept for a minute or until the visitor's next action: the card's own refresh, which writes its
  // waiting line again at every pass, must not take it away before it can be read.
  const keepStatus = () => { ui.keepStatus = Date.now() + 60_000; };
  const keeping = () => Number(ui.keepStatus || 0) > Date.now();
  let flowSeq = 0;   // each press of the main button is a flow; one that a newer press has taken over no longer paints the card
  const enabled = () => v2Enabled();
  const directFrozen = () => ui.chainFrozen === true || ui.progress?.frozen === true || ui.pending.some((x) => x.frozen === true);
  const FROZEN_DIRECT = 'The chain is frozen, so no spend can be posted to it. The emergency exit under Private balances pays out your balance.';
  const signedIn = () => !!getWallet?.();
  // a passkey that is not synced, a key sign-in or a Bitcoin sign-in gives no v2 root, and v2 is never made from the earlier Tacit key
  const hasRoot = () => !!getWallet?.()?.v2Root;
  const NO_ROOT = 'This wallet did not give a Tacit V2 key. Connect an Ethereum wallet that can sign messages.';
  // The Starfish key is never saved, so a page that was reloaded holds the sign-in without it: an Ethereum wallet or a passkey signs once more to bring it back.
  // A sign-in that answered without a Starfish key is not asked again (a passkey that is not synced would only answer the same).
  // (a host that is asking for the signature right now says so: it is not asked for a second time meanwhile)
  const asking = () => !!getWallet?.()?.signing;
  const resignable = () => signedIn() && !hasRoot() && !asking() && typeof resign === 'function' && !!canResign?.() && getWallet?.() !== ui.noRootKey;
  const explain = (e, fallback) => { let t = ''; try { t = errorText ? errorText(e) : ''; } catch {} return String(t || e?.message || fallback || '').trim(); };
  const cancelled = (e) => e?.code === 4001 || /cancel/i.test(String(e?.message || ''));
  const binding = () => {
    const root = getWallet?.()?.v2Root;
    if (!root) return null;
    const factory = getBinding?.();
    return factory?.forRoot ? factory.forRoot(root) : factory;
  };
  const syncOld = () => { try { ui.old = getEarlierBalances?.() || []; } catch { ui.old = []; } };
  // The sheet is asked for when the tile is first to be drawn, and the tile is drawn when it is in (a sheet that fails to load draws it plain).
  let styled = typeof document === 'undefined';
  const styles = () => {
    if (styled) return true;
    let link = document.querySelector?.('link[data-v2-css]');
    if (link?.sheet || link?.hasAttribute('data-in-page')) { styled = true; return true; }      // (in the page's own HTML, beside the first view of the card: nothing to wait for)
    if (!link) {
      link = document.createElement('link'); link.rel = 'stylesheet'; link.href = V2_CSS; link.setAttribute('data-v2-css', '');
      const done = () => { styled = true; render(); };
      link.addEventListener('load', done, { once: true }); link.addEventListener('error', done, { once: true });
      document.head.append(link);
    }
    return false;
  };
  // While a spend waits for its block the card keeps itself current: a read every 30 s, none while the tab is hidden, and one when it is shown again if the last read
  // is over 20 s old. A spend nobody took (refused, or kept unsent) waits for no block. `refresh` keeps its own 10 s gate, so no pass of this can make two reads closer than that.
  let pollTimer = null;
  const waitingOnBlock = () => ui.pending.some((x) => (!['refused', 'unsent'].includes(x.status) || unconfirmed(x)) && !x.frozen) || (!!ui.progress && !['refused', 'sending'].includes(ui.progress.stage) && !(ui.progress.stage === 'landed' && ui.progress.seen) && !ui.progress.frozen);
  const schedulePoll = () => {
    clearTimeout(pollTimer); pollTimer = null;
    if (typeof document === 'undefined' || !enabled() || !signedIn()) return;
    const ms = pollDelayMs({ hidden: document.hidden === true, waiting: waitingOnBlock() });
    if (ms == null) return;
    pollTimer = setTimeout(() => { pollTimer = null; if (!document.hidden && signedIn()) refresh(); schedulePoll(); }, ms);
    pollTimer?.unref?.();
  };
  // how many of the leaders took the spend just posted (the one-file page posts to every leader that is on, and its router says so when they have all answered)
  globalThis.addEventListener?.('tacit:v2-post', (e) => { const d = e?.detail; if (d && Number(d.of) > 1) { ui.leaders = { taken: Number(d.taken) || 0, of: Number(d.of) }; if (ui.progress) render(); } });
  if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', () => { if (!document.hidden && signedIn() && Date.now() - ui.readAt > 20_000) { ui.readAt = 0; refresh(); } schedulePoll(); });
  // the card a waiting row is shown on
  const progressOf = (next) => ({ ...next, ...(next.forced && next.forcedOutcome !== 'reverted' && next.status !== 'landed' ? { txHash: next.forcedTx } : {}), stage: next.status === 'landed' ? 'landed' : next.forced && next.forcedOutcome !== 'reverted' ? 'forced' : postLost(next) ? 'refused' : next.leader === 'restarting' || next.status === 'unreachable' ? 'restarting' : next.status === 'retrying' || next.leader === 'resending' || next.status === 'missing' ? 'retrying' : next.status === 'unsent' && next.direct ? 'direct' : next.status === 'refused' || next.status === 'unsent' ? 'refused' : 'accepted', estimateSeconds: landingEstimateSeconds(ui.fee, ui.state, next) });
  // Only one card shows: every other spend still waiting is listed under it, so none is out of reach (a deposit to take back, a spend to post yourself).
  const rowState = (x) => (x.forced && x.forcedOutcome !== 'reverted' ? 'posted to Ethereum' : x.status === 'landed' ? 'landed' : postLost(x) ? 'not confirmed' : x.status === 'unsent' && x.direct ? 'not posted yet' : unconfirmed(x) ? 'not confirmed' : x.status === 'refused' || x.status === 'unsent' ? 'not accepted' : x.kind === 'deposit' && x.onChain === true && (x.reclaimNow || (Number(x.reclaimAt) > 0 && Date.now() / 1000 >= Number(x.reclaimAt))) ? 'you can take it back' : x.kind === 'deposit' && x.onChain === false && !x.txHash ? 'waiting for Ethereum' : 'waiting for a block');
  const waitingList = () => {
    const rows = ui.pending.filter((x) => String(x.id) !== String(ui.progress?.id ?? ''));
    if (!rows.length) return '';
    return `<ul class="v2-waiting" aria-label="Also waiting">${rows.map((x) => `<li><span>${esc(describeSpend(x))} · ${rowState(x)}</span><button type="button" class="v2-link" data-v2-open="${esc(x.id)}"${ui.busy ? ' disabled' : ''}>Open</button></li>`).join('')}</ul>`;
  };
  const show = (id) => {
    const x = ui.pending.find((p) => String(p.id) === String(id));
    if (x && !ui.busy) { flowSeq++; ui.leaders = null; ui.opened = String(x.id); ui.progress = progressOf(x); ui.status = ''; ui.keepStatus = 0; }
    render();
  };
  const refresh = () => {
    // The gate holds for one wallet: a wallet opened while the signed-out card's read is in flight, or just after it, is read at once, and that older read then speaks
    // for the node only. (Compared by content: a host may hand out a fresh copy of the root each time.)
    const whose = String(getWallet?.()?.v2Root || '');
    if (!enabled() || (whose === readFor && (readPromise || Date.now() - ui.readAt < 10_000))) return readPromise;
    readFor = whose;
    const turn = ++readTurn, newest = () => turn === readTurn;
    // a balance is the wallet's own (its scan of the chain), never the node's: { [asset id]: value units }
    // Reconciliation removes landed rows. A missing row alone proves nothing.
    const card = ui.progress, wallet = binding();
    let landed, dropped, seenIt = false;
    const onStage = (stage, { id, receipt, message, seen }) => {
      if (stage === 'landed' && seen && card?.id != null && String(id) === String(card.id)) seenIt = true;   // this wallet's own scan saw the spend: final
      if (stage === 'landed' && card?.stage === 'accepted' && id && id === card.id &&
          receipt?.status === 'landed' && receipt.id === id) landed = receipt;
      if (stage === 'dropped') dropped = { id: String(id), message };
    };
    const feeRead = readV2Fee(), stateRead = readV2State();
    // the node's fee and state show as soon as they are read, the first time, whatever the wallet's scan is doing (a page that is still reading the chain holds its scan for seconds)
    feeRead.then((v) => { if (readPromise && !ui.fee) { ui.fee = v; render(); } }, () => {});
    stateRead.then((v) => { if (readPromise && !ui.state) { ui.state = v; render(); } }, () => {});
    const balancesRead = Promise.resolve(wallet?.balances?.());
    // (and so does the first balance: it is the wallet's own scan, shown when the scan has it and not when the last of the other reads is back)
    balancesRead.then((v) => { if (readPromise && newest() && v && !ui.balances) { ui.balances = v; onBalances(v); render(); } }, () => {});
    // whether the chain is frozen, asked at most once a minute: the card must not offer a spend no block will take
    if (!V2_ALPHA && wallet?.frozen && Date.now() - (ui.frozenAt || 0) > 60_000) {
      ui.frozenAt = Date.now();
      wallet.frozen().then((v) => { if (v === true || v === false) { const was = ui.chainFrozen; ui.chainFrozen = v; if (v !== !!was) render(); } }, () => { ui.frozenAt = 0; });
    }
    readPromise = Promise.allSettled([feeRead, stateRead, balancesRead, Promise.resolve(wallet?.pending?.({ onStage })), Promise.resolve(wallet?.pendingIncoming?.())]).then(([fee, state, balances, pending, incoming]) => {
      if (fee.status === 'fulfilled') ui.fee = fee.value;
      if (state.status === 'fulfilled') ui.state = state.value;
      if (!newest()) { render(); return; }
      if (balances.status === 'fulfilled' && balances.value) { ui.balances = balances.value; onBalances(ui.balances); }
      if (pending.status === 'fulfilled' && Array.isArray(pending.value)) {
        // (a send that failed took its record away: a read that began before that must not bring its card back)
        ui.pending = pending.value.filter((x) => !ui.dropped.has(String(x.id)));
        const current = (ui.opened && !ui.busy && ui.pending.find((x) => String(x.id) === ui.opened)) || (ui.progress?.id && ui.pending.find((x) => String(x.id) === String(ui.progress.id)));
        if (dropped) {
          ui.dropped.add(dropped.id);
          if (String(ui.progress?.id) === dropped.id) ui.progress = null;
          ui.status = 'info:' + dropped.message;
        }
        // the newest row is what the visitor just did: an old one (kept for a forced send) must not take the card
        const newest = ui.pending.reduce((a, b) => (Number(b.acceptedAt || 0) >= Number(a?.acceptedAt || 0) ? b : a), null);
        const next = current || (!ui.busy && newest);
        if (seenIt && !current && ui.progress === card && wallet === binding()) {
          ui.progress = { ...card, stage: 'landed', seen: true };
          ui.status = 'info:Landed. Final on Ethereum.';
        } else if (next && (!ui.progress || ui.progress.stage !== 'sending')) {
          ui.progress = progressOf(next);
          // a result the visitor has just been shown (a refusal, a reclaim) stays readable until their next action: only a landing replaces it
          if (!keeping() || ui.progress.stage === 'landed') {
            if (ui.progress.stage === 'restarting' && (String(ui.progress.id).startsWith('local:') || unconfirmed(ui.progress))) ui.status = ''; // the card explains how to retry
            else ui.status = ui.progress.stage === 'refused' ? 'error:' + (unconfirmed(ui.progress) ? unconfirmedText(ui.progress) : REFUSAL) : `info:${ui.progress.stage === 'landed' ? 'The leader says it landed. Confirming on Ethereum…' : ui.progress.stage === 'forced' ? 'Posted to Ethereum. A block must now take it.' : ui.progress.frozen ? 'The chain is frozen.' : `Accepted, landing in ~${minutesFor(ui.progress.estimateSeconds)} min.`}`;
            if (ui.progress.stage === 'landed') ui.keepStatus = 0;
          }
        } else if (landed && !next && !ui.busy && ui.progress === card && wallet === binding()) {
          ui.progress = { ...card, stage: 'landed', receipt: landed, height: landed.height, txHash: txHashOf(landed) };
          ui.status = 'info:The leader says it landed. Confirming on Ethereum…';
        }
      }
      if (incoming.status === 'fulfilled' && Array.isArray(incoming.value)) ui.incoming = incoming.value;
      // the node's fee and state are what the tile shows first: when either read failed, the next try is soon (3 s, then slower while it keeps failing)
      ui.readFailed = fee.status !== 'fulfilled' || state.status !== 'fulfilled';
      clearTimeout(retryTimer); retryTimer = null;
      if (ui.readFailed) {
        const wait = Math.min(30_000, 3_000 * 2 ** Math.min(retries++, 4));
        ui.readAt = Date.now() - 10_000 + wait;   // (the 10 s gate in `refresh` then holds any other render back as long)
        retryTimer = setTimeout(() => { retryTimer = null; refresh(); }, wait + 50);
        retryTimer?.unref?.();
      } else { retries = 0; ui.readAt = Date.now(); }
      render();
    }).finally(() => { if (newest()) readPromise = null; });
    return readPromise;
  };
  const setStatus = (text, bad = false) => { ui.status = `${bad ? 'error' : 'info'}:${text}`; keepStatus(); render(); };
  const statusText = () => ui.status.replace(/^(?:error|info):/, '');
  const statusBad = () => ui.status.startsWith('error:');
  const accountHost = () => {
    if (!ui.accountRoot) return null;
    let host = ui.accountRoot.querySelector('#v2-account');
    if (!host) { host = document.createElement('div'); host.id = 'v2-account'; ui.accountRoot.append(host); }
    return host;
  };
  // The keys a bind reveals are this deployment's own. The alpha's are the older ones, which notes made before per-deployment keys use on any deployment.
  const exodusReveals = (covered) => {
    const here = covered?.deployments?.[0];
    const base = 'It reveals your full spend history on this Tacit V2 deployment.';
    if (!here) return `${base} It also reveals your history on any other deployment where your notes use these same keys.`;
    if (Number(here.chainId) === 1 && String(here.lander).toLowerCase().replace(/^0x/, '') === '0000000000000c9e1d42cbd694a1dd3715e22d83') return `${base} This deployment uses the older keys, so it also reveals your history on any other deployment where your notes were made with them.`;
    return `${base} Each deployment has its own keys, so it does not reveal the history of notes made with another deployment's keys.`;
  };
  const shortAddr = (x) => { const t = String(x || ''); return t.length > 14 ? `${t.slice(0, 6)}…${t.slice(-4)}` : t; };
  // a time the chain did not give (a stage whose line does not use it) reads as an empty string, never a thrown RangeError: every line below is built eagerly
  const utcAt = (t) => { const d = new Date(Number(t) * 1000); return Number.isFinite(d.getTime()) && Number(t) > 0 ? `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''; };
  // Where this account's emergency exit stands on Ethereum, read only while its section is open (it is several reads).
  const loadExodus = () => {
    const w = binding();
    // a read that failed is not kept: it is tried again a few seconds later (and at once on Refresh or when the section is opened again)
    const failedRecently = ui.exodusSt?.stage === 'error' && Date.now() - Number(ui.exodusSt.at || 0) < 8000;
    if (!ui.recoverOpen || !w?.exodusStatus || (ui.exodusSt && (ui.exodusSt.stage !== 'error' || failedRecently)) || ui.exodusLoading) return;
    ui.exodusLoading = true;
    w.exodusStatus().then((st) => { ui.exodusSt = st; }, (e) => { ui.exodusSt = { stage: 'error', message: e?.message || '', at: Date.now() }; }).finally(() => { ui.exodusLoading = false; render(); });
  };
  const exodusStage = () => {
    const s = ui.exodusSt;
    if (!s) return ui.recoverOpen && ui.exodusLoading ? '<p class="v2-exodus-stage">Checking where your emergency exit stands…</p>' : '';
    const owed = Object.values(s.owed || {}).some((v) => BigInt(v || 0) > 0n);
    const line = {
      open: 'The chain is running, so there is nothing to start. The emergency exit opens only if blocks stop for good.',
      frozen: 'The chain is frozen. Start the emergency exit to get your balance out.',
      committed: s.bindAt ? `Committed to ${esc(shortAddr(s.payout))}. Binding opens ${esc(utcAt(s.bindAt))}: start the emergency exit again then.` : '',
      elsewhere: `Your balance is bound to ${esc(shortAddr(s.boundTo))}, not to ${esc(shortAddr(s.payout))}. The payout goes there.`,
      bound: `Bound to ${esc(shortAddr(s.payout))}. The payout opens ${esc(utcAt(s.payoutAt))}.`,
      payable: `Bound to ${esc(shortAddr(s.payout))}. The payout is open${owed ? ', and some is ready to withdraw' : ''}.`,
      error: 'Could not read where your emergency exit stands. Try again later.',
    }[s.stage] || '';
    return line ? `<p class="v2-exodus-stage">${line}</p>` : '';
  };
  // Spends this account posted to Ethereum that no block took. Once the chain is frozen no block will, and the ETH escrowed with each is refunded to the address that posted it
  // (one transaction each, `refundForced`); the credit is then withdrawn with the payout or on its own. Read only after the freeze (it is a read of the chain's queue).
  const FROZEN_STAGE = /^(frozen|committed|bound|elsewhere|payable)$/;
  const ethText = (wei) => `${formatUnits(wei, 18, 8)} ETH`;
  const loadRefunds = () => {
    const w = binding(), r = ui.refundSt;
    if (!ui.recoverOpen || !w?.exodusRefunds || !FROZEN_STAGE.test(ui.exodusSt?.stage || '') || ui.refundLoading) return;
    if (r && (!r.error || Date.now() - Number(r.at || 0) < 8000)) return;
    ui.refundLoading = true;
    w.exodusRefunds().then((x) => { ui.refundSt = x; }, (e) => { ui.refundSt = { error: e?.message || 'It could not be read.', at: Date.now() }; }).finally(() => { ui.refundLoading = false; render(); });
  };
  const refundPanel = () => {
    const s = ui.exodusSt, r = ui.refundSt;
    if (!binding()?.exodusRefunds || !FROZEN_STAGE.test(s?.stage || '')) return '';
    const line = (text) => `<p class="v2-exodus-stage">${text}</p>`;
    const log = (ui.refundLog || []).map((x) => line(`Refunded posted spend number ${esc(x.index)}: ${esc(ethText(x.amount))} credited to ${esc(shortAddr(x.to))}.`)).join('');
    if (!r) return log + (ui.refundLoading ? line('Checking for spends you posted that no block took…') : '');
    if (r.error) return log + line('Could not check for spends you posted that no block took. Try again later.');
    if (!r.supported || !r.frozen) return log;
    if (!r.account) return log + line('Connect the Ethereum wallet you posted spends from, to see whether any of them is waiting for a refund.');
    const who = esc(shortAddr(r.account)), n = r.entries.length, out = [log];
    if (n) {
      const list = r.entries.map((e) => `number ${esc(e.index)} (${esc(ethText(e.amount))})`).join(', ');
      out.push(line(`You posted ${n === 1 ? 'a spend' : `${n} spends`} from ${who} that no block took: ${list}. The chain holds ${esc(ethText(r.total))} of escrow for ${n === 1 ? 'it' : 'them'}. Refunding is one transaction for each, confirmed in your wallet. The ETH is credited to ${who}; then withdraw it, or your payout withdraws it for you.`));
      out.push(`<button type="button" class="v2-link" data-v2-refund>Refund ${esc(ethText(r.total))} (${n === 1 ? 'one transaction' : `${n} transactions`})</button>`);
    }
    if (r.credited > 0n) {
      out.push(line(`${esc(ethText(r.credited))} is credited to ${who} by refunded spends. Withdraw it now, or your payout withdraws it for you.`));
      out.push(`<button type="button" class="v2-link" data-v2-refund-withdraw>Withdraw ${esc(ethText(r.credited))} to ${who}</button>`);
    }
    if (!n && !(r.credited > 0n)) {
      out.push(line(`Nothing to refund: no spend posted from ${who} is waiting in the chain's queue.${r.zero ? ` ${r.zero === 1 ? 'One you posted has' : `${r.zero} you posted have`} no escrow left to give back.` : ''}${r.others ? ` ${r.others === 1 ? 'One waiting spend was' : `${r.others} waiting spends were`} posted from other addresses, and ${r.others === 1 ? 'is' : 'are'} refunded to ${r.others === 1 ? 'that address' : 'those addresses'}: connect one to see ${r.others === 1 ? 'it' : 'them'}.` : ''}${r.checked < r.waiting ? ` Only the first ${r.checked} of ${r.waiting} waiting spends were checked.` : ''}`));
    }
    return out.join('');
  };
  // Whether the page can read the chain's block records itself, and the box that asks it to skip every leader for the freeze and the payout
  const canRebuild = () => { try { return !!binding()?.exodusRebuildable?.(); } catch { return false; } };
  const rebuildOption = () => (canRebuild() ? `<label class="v2-exodus-local"><input type="checkbox" data-v2-exodus-local${ui.exodusLocal ? ' checked' : ''}> Ask no leader: read every block from Ethereum myself (slower)</label>` : '');
  const exodusPanel = () => {
    let covered = null; try { covered = binding()?.exodusCoverage?.() || null; } catch {}
    const note = ui.exodusNote ? `<p class="v2-exodus-warning" role="status">${esc(ui.exodusNote)}</p>` : '';
    const n = (covered ? `<p class="v2-exodus-coverage">Deployments covered: ${covered.count}</p>${(covered.warnings || []).map((x) => `<p class="v2-exodus-warning">${esc(x)}</p>`).join('')}` : '') + note;
    if (!ui.exodusAsk) return `${n}${exodusStage()}${ui.exodusSt?.stage === 'payable' ? `<button type="button" class="v2-link" data-v2-exodus-payout>Pay out to ${esc(shortAddr(ui.exodusSt.payout))}</button>${rebuildOption()}` : /^(bound|elsewhere)$/.test(ui.exodusSt?.stage || '') ? '' : /^(frozen|committed)$/.test(ui.exodusSt?.stage || '') ? '<button type="button" class="v2-link" data-v2-exodus>Start the emergency exit</button>' : ''}`;
    let payTo = null, everyLeader = false; try { payTo = binding()?.exodusPayoutTo?.() || null; everyLeader = !!binding()?.exodusAsksAllLeaders?.(); } catch {}
    return `${n}<div class="v2-exodus-consent" role="alertdialog"><p><b>Before you start, know what this does.</b></p><ul><li>This publishes two of your keys on Ethereum for good. They cannot spend your funds, but anyone can then link all your past spends. This cannot be undone.</li><li>It links your payout address to your tacit2: address in public.</li><li>${esc(exodusReveals(covered))}</li><li>The transactions are sent from your connected Ethereum address.</li>${everyLeader ? '<li>To pay out, it asks every leader this page knows for the proofs it needs, including leaders switched off in Settings.</li>' : ''}${canRebuild() ? '<li>If no leader answers, the page reads every block of the chain from Ethereum and works the proofs out itself. That takes a while, and you can ask no leader at all when you pay out.</li>' : ''}</ul><p>The payout goes to ${payTo ? `<b class="mono">${esc(payTo)}</b>, the Ethereum address you are connected with` : 'the Ethereum address you connect next'}. To use another address, switch to it in your wallet first: the first address committed cannot be changed.</p><button type="button" class="v2-link" data-v2-exodus-confirm>I understand. Start</button> <button type="button" class="v2-link" data-v2-exodus-cancel>Cancel</button></div>`;
  };
  const freezePanel = () => (binding()?.freeze ? `<details class="v2-freeze"><summary>Freeze a stopped chain</summary><p>If a spend posted to Ethereum is still not taken ${V2_ALPHA ? 'long' : '30 days'} after it was due, anyone can freeze the chain so the emergency exit can run. A freeze is permanent. Leave the number empty to try the oldest one and any your address posted.</p><label>Posted spend number (optional) <input id="v2-freeze-entry" inputmode="numeric" value="${esc(ui.freezeEntry || '')}"></label> ${rebuildOption()} <button type="button" class="v2-link" data-v2-freeze>Freeze the chain</button></details>` : '');
  const renderAccount = () => {
    const host = accountHost();
    if (!host) return;
    syncOld();
    // until the first scan is back, what the host last saw here ({ [asset id]: value units as text }), marked as such. For showing only: `available` reads ui.balances alone.
    const seen = !ui.balances && hasRoot() ? lastSeen() : null;
    const lastOf = (id) => (/^\d+$/.test(seen?.[id] ?? '') ? BigInt(seen[id]) : null);
    const anyLast = V2_ASSETS.some((a) => lastOf(a.id) != null);
    const rows = V2_ASSETS.map((a) => {
      const old = ui.old.find((x) => String(x.asset || x.key).toLowerCase() === a.key);
      const last = lastOf(a.id), bal = last ?? readNum(ui.balances?.[a.id]);
      const incoming = ui.incoming.filter((x) => Number(x.asset) === a.id), incomingLine = incoming.length ? `<small class="v2-incoming">Incoming, not final until it lands (~${minutesFor(landingEstimateSeconds(ui.fee, ui.state, incoming[0]))} min) · ${esc(formatValue(incoming.reduce((n, x) => n + (readNum(x.value) || 0n), 0n), 6))} ${esc(a.symbol)}</small>` : '';
      return `<li><svg aria-hidden="true"><use href="#tk-${a.key}"/></svg><span class="v2-token"><b>${esc(a.symbol)}</b><small>${esc(a.name === a.symbol ? (a.key === 'tac' ? 'Tacit' : 'Lido staked ETH') : a.name)}</small>${incomingLine}</span><span class="v2-account-value"${last == null ? '' : ' data-last'}>${esc(bal == null ? (hasRoot() ? 'Scanning…' : '—') : formatValue(bal, 6))}</span><span class="v2-account-actions"></span></li>`;
    }).join('');
    const recover = hasRoot() && binding()?.exodus;
    host.innerHTML = `<div class="v2-account-head"><div><span class="v2-kicker">${anyLast ? 'Last seen, updating…' : 'Account'}</span><h2>Private balances</h2></div><button type="button" class="v2-link" data-v2-refresh>Refresh</button></div><ul class="v2-account-list">${rows}</ul><details class="v2-recover"${ui.recoverOpen ? ' open' : ''}><summary>Emergency exit (if blocks stop)</summary><p>This is the last way out, if blocks stop for good. First a spend must be posted to Ethereum. If no block has taken it ${V2_ALPHA ? 'long' : '30 days'} after it was due, anyone can freeze the chain. After the freeze: commit to a payout address, wait one hour, then bind your balance to it. One day later it can be paid out to that address. A spend you posted that no block took gets its ETH escrow back too: after the freeze, this panel refunds it. You do not need any of this while blocks are landing.</p>${recover ? `${exodusPanel()}${refundPanel()}${freezePanel()}` : resignable() ? '<small>Sign once to open your Tacit V2 account.</small> <button type="button" class="v2-link" data-v2-resign>Sign to open</button>' : '<small>Connect an Ethereum wallet to prepare the emergency exit.</small>'}</details>`;
    host.hidden = !enabled() || !signedIn();
    loadExodus();
    loadRefunds();
  };
  // what a deposit pays with: the asset itself, ETH through a swap zap, or a stablecoin swapped into DAI
  const payKind = () => ({ kind: ui.asset.id === 4 && ui.wstEthFromEth ? 'eth-swap' : (ui.asset.id === 2 || ui.asset.id === 3) && ui.ethSwap ? 'eth-swap' : ui.asset.id === 3 && ui.payStable ? 'stable-swap' : null, payToken: ui.asset.id === 3 && !ui.ethSwap ? ui.payStable || null : null });
  // the Ethereum wallet's balance of what a deposit pays with, read again when the choice changes and at most every 20 s
  let heldAt = 0, heldFor = '';
  const heldKey = () => { const p = payKind(); return `${getWallet?.()?.address || ''}|${ui.asset.id}|${p.kind || ''}|${p.payToken || ''}`; };
  const loadHeld = () => {
    const w = binding();
    if (!w?.held || ui.mode !== 'deposit' || !signedIn() || ui.busy) return;
    const k = heldKey();
    if (k === heldFor && Date.now() - heldAt < 20_000) return;
    heldFor = k; heldAt = Date.now();
    const p = payKind();
    Promise.resolve(w.held(ui.asset.id, p.kind, p.payToken)).then((h) => { if (h && heldKey() === k) { ui.held = { k, ...h }; render(); } }, () => {});
  };
  // the wallet pays a fee of at most 5% of an amount (or the coin's floor) and refuses after the press, so the card asks first
  const overFee = (asset, fv, total) => { const cap = binding()?.feeLimit?.(asset, total); return cap != null && fv != null && fv > cap; };
  // Max fills the whole balance into the field: what is typed then is what is paid, and on a deposit the fee comes out of it
  const maxed = () => !!ui.maxed && ui.maxed.mode === ui.mode && ui.maxed.asset === ui.asset.id && ui.maxed.amount === ui.amount;
  const allIn = () => ui.mode === 'deposit' && maxed() && !payKind().kind;
  // what can go in: { have, max, symbol } in value units (8 decimals), or null while it is not known
  const available = (a, fv) => {
    if (ui.mode === 'deposit') {
      const h = ui.held?.k === heldKey() ? ui.held : null;
      if (!h) return null;
      const have = BigInt(h.have) * 10n ** BigInt(VALUE_DECIMALS) / 10n ** BigInt(h.decimals);
      const plain = !payKind().kind;
      // Max deposits all of it (within the room under the cap), the fee and the pool's margin taken out of it; ETH keeps a little back for gas
      const room = roomFor(ui.fee, ui.state, a)?.room;
      let all = have - (a.id === 1 ? 300000n : 0n);
      if (room != null && all > room) all = room;
      return { have, max: !plain || fv == null ? null : all > fv && !overFee(a.id, fv, all) ? all : 0n, symbol: h.symbol, plain };
    }
    const bal = readNum(ui.balances?.[a.id]);
    if (bal == null) return null;
    const max = fv == null ? null : bal - fv;
    return { have: bal, max: max == null ? null : max > 0n && !overFee(a.id, fv, max) ? max : 0n, symbol: a.symbol, plain: true, private: true };
  };
  const typedUnits = () => { try { return ui.amount ? parseUnits(String(ui.amount).trim().replace(/^\./, '0.').replace(/\.$/, ''), VALUE_DECIMALS) : null; } catch { return undefined; } };
  const renderMain = () => {
    if (!ui.root) return;
    if (!enabled()) { ui.root.innerHTML = ''; return; }
    syncOld();
    const a = ui.asset, f = feeAsset(ui.fee, a), room = roomFor(ui.fee, ui.state, a), rec = ui.withdrawOnly ? withdrawRecipient(ui.recipient) : classifyRecipient(ui.recipient);
    // the room under the cap is shown only when it matters: the pool is past 80% of its cap, or what is typed would not fit
    const typedIn = (() => { try { return ui.amount ? parseUnits(String(ui.amount).trim().replace(/^\./, '0.').replace(/\.$/, ''), VALUE_DECIMALS) : 0n; } catch { return 0n; } })();
    const nearCap = room && room.room != null && (room.room === 0n || room.pool * 5n >= room.cap * 4n || typedIn > room.room);
    const capLine = !room ? (ui.readFailed ? 'The leader did not answer. Trying again…' : '') : ui.mode !== 'deposit' || !nearCap ? '' : room.room > 0n ? `Room: ${Number(formatValue(room.room, 6)).toLocaleString('en-US', { maximumFractionDigits: 0 })} ${a.symbol}` : `${a.symbol} is full right now`;
    // Three significant digits: the fee moves with gas, so more would only be noise.
    const fv = feeShown(f, ui.mode), feeLine = fv == null ? 'Reading…' : `${Number(formatValue(fv)).toLocaleString('en-US', { maximumSignificantDigits: 3 })} ${a.symbol}`;
    const feeMore = !ui.feeOpen ? '' : fv == null ? 'The node has not quoted its fee yet. It is read again in a moment.'
      : ui.mode === 'deposit' && allIn() ? `Fee: ${formatValue(fv)} ${a.symbol}, taken out of what you deposit, because Max puts in all you have. It pays whoever lands the block and moves with gas. Pool rates can change before your deposit lands: Starfish refunds any unused ${a.symbol} to your Ethereum address.`
      : ui.mode === 'deposit' && readNum(f?.tip) != null ? `Fee: ${formatValue(fv)} ${a.symbol}, added on top of what you deposit, so the amount you type is what lands private. It pays whoever lands the block and moves with gas. Pool rates can change before your deposit lands: Starfish refunds any unused ${a.symbol} to your Ethereum address.`
      : `Fee: ${formatValue(fv)} ${a.symbol}: ${readNum(f?.least) == null ? a.least : formatValue(readNum(f.least))} ${a.symbol} stays in the pool for holders. The rest pays whoever lands the block and moves with gas.`;
    // one short line under the fee; the full refund and credit wording is behind the fee's (i)
    const change = !V2_ALPHA && ui.mode === 'deposit' && fv != null ? (allIn() ? 'taken out of it' : 'added on top') : '';
    // what the user has of it, a Max that fills the most that can go in, and a plain reason when what is typed cannot
    const avail = signedIn() && hasRoot() && !V2_ALPHA && ui.mode !== 'move' ? available(a, fv) : null, typed = typedUnits();
    // (a plain deposit with the fee on top also pays the pool's 0.1% exit fee ahead and 0.25% of room for the rate)
    const short = avail && typed && avail.plain && fv != null ? (allIn() ? typed > avail.have : ui.mode === 'deposit' ? (typed + fv) * 10036n > avail.have * 10000n : typed + fv > avail.have) : false;
    const zeroHeld = avail && avail.plain && avail.have === 0n;
    // the fee can be at most 5% of an amount (or the coin's floor): under that the card says the least that goes through, before the press
    const asks = signedIn() && hasRoot() && !V2_ALPHA && ui.mode !== 'move' && fv != null;
    const least = asks ? binding()?.feeMinimum?.(a.id, fv) || null : null, onTop = ui.mode === 'deposit' && !allIn();
    const poor = !!(least && avail && avail.plain && !zeroHeld && avail.have < (ui.mode === 'deposit' ? least : least + fv));
    const small = !poor && asks && !!typed && overFee(a.id, fv, onTop ? (typed + fv) * 10036n / 10000n : typed);
    const up3 = (u) => { const step = 10n ** BigInt(Math.max(0, String(u).length - 3)); return (u + step - 1n) / step * step; };
    const coins = (u) => `${Number(formatValue(u)).toLocaleString('en-US', { maximumFractionDigits: 8 })} ${a.symbol}`;
    const verb = ui.mode === 'deposit' ? 'Deposit' : V2_ALPHA || ui.withdrawOnly || rec.kind === 'ethereum' ? 'Withdraw' : 'Send';
    const limitNote = poor ? `At this gas price the fee is ${feeLine}, and it can be at most 5% of an amount, so this needs at least ${coins(up3(ui.mode === 'deposit' ? least : least + fv))}. Try again when gas is cheaper.`
      : small && least ? `At this gas price the fee is ${feeLine}, and it can be at most 5% of an amount. Enter at least ${coins(up3(onTop ? least - fv : least))}, or wait for cheaper gas.` : '';
    // a private balance held in more than two notes: Max is the most one payment moves, and the card says why it is less than the balance
    const partsNote = !ui.parts || ui.parts.asset !== a.id || ui.mode !== 'send' ? '' : ui.parts.none ? noPairText(ui.parts.count, a.symbol)
      : maxed() ? `Your ${a.symbol} is held in ${ui.parts.count} notes, and one payment draws on up to two of them, so Max is the most one payment can move now. Send the rest in a second payment.` : '';
    const availLine = !avail ? '' : `<small class="v2-avail"><span>${avail.private ? 'Private' : 'In your wallet'}: ${esc(formatValue(avail.have, 6))} ${esc(avail.symbol)}</span>${avail.max && avail.max > 0n ? `<button type="button" class="v2-link" data-v2-max>Max</button>` : ''}</small>${limitNote ? `<small class="v2-error">${esc(limitNote)}</small>` : ''}${partsNote ? `<small data-v2-parts${ui.parts.none ? ' class="v2-error"' : ''}>${esc(partsNote)}</small>` : ''}`;
    const oldLine = ui.old.find((x) => String(x.asset || x.key).toLowerCase() === a.key);
    const signed = signedIn();
    const action = ui.mode === 'deposit' ? 'Deposit' : V2_ALPHA || ui.withdrawOnly ? 'Withdraw' : ui.mode === 'send' ? 'Send privately' : 'Move to Starfish';
    const recipient = ui.mode === 'send' ? `<label class="v2-field v2-amount-field"><span>${V2_ALPHA || ui.withdrawOnly ? 'To Ethereum address or name' : 'Recipient'}</span><input id="v2-recipient" enterkeyhint="go" autocomplete="off" spellcheck="false" value="${esc(ui.recipient)}" placeholder="${V2_ALPHA || ui.withdrawOnly ? '0x… or name.wei' : 'tacit2:… or 0x…'}"><small id="v2-recipient-note" class="${rec.kind === 'unknown' ? 'v2-error' : ''}">${V2_ALPHA && !ui.recipient ? '' : esc(rec.label)}</small></label>` : '';
    // One "Pay with" row of logo chips: the asset itself, ETH where a swap zap exists for it, and for DAI the stablecoins whose zap is set.
    const zaps = { ...V2_CONTRACTS, ...(globalThis.__tacitV2?.contracts || {}) };
    const payOpts = ui.mode !== 'deposit' ? []
      : a.id === 4 ? [{ k: '', key: a.key, sym: a.symbol }, { k: 'eth', key: 'eth', sym: 'ETH' }]
      : a.id === 2 || a.id === 3 ? [{ k: '', key: a.key, sym: a.symbol }, { k: 'eth', key: 'eth', sym: 'ETH' }, ...(a.id === 3 ? STABLE_PAY.filter((p) => stableZapOf(zaps, p.key)).map((p) => ({ k: p.key, key: p.key, sym: p.symbol })) : [])]
      : [];
    const payNow = a.id === 4 ? (ui.wstEthFromEth ? 'eth' : '') : ui.ethSwap ? 'eth' : (a.id === 3 && ui.payStable) || '';
    const payWith = payOpts.find((o) => o.k === payNow && o.k);
    const amountShown = ui.amount ? Number(ui.amount).toLocaleString('en-US', { maximumFractionDigits: 6 }) : '';
    const payLine = !payWith ? '' : payWith.k === 'eth'
      ? `ETH → ${amountShown ? `${amountShown} ` : ''}${a.symbol} in one transaction${a.id === 4 ? ', staked at Lido or swapped, whichever is cheaper' : ''}. The ETH amount is shown before you confirm.`
      : `${amountShown ? `≈ ${amountShown} ${payWith.sym} → ${amountShown} DAI` : `${payWith.sym} → DAI`} in one transaction`;
    const payChoice = payOpts.length ? `<div class="v2-field v2-pay-field"><span>Pay with</span><div class="v2-pay" role="group" aria-label="Pay with">${payOpts.map((o) => `<button type="button" data-v2-pay="${o.k}" aria-pressed="${o.k === payNow}"><svg aria-hidden="true"><use href="#tk-${esc(o.key)}"/></svg>${esc(o.sym)}</button>`).join('')}</div>${payLine ? `<small>${esc(payLine)}</small>` : ''}</div>` : '';
    const oldNudge = oldLine ? `<div class="v2-nudge"><span>You have ${esc(oldLine.value || 'an')} ${esc(a.symbol)} in your earlier balance.</span><button type="button" data-v2-mode="move">Move to Starfish</button></div>` : '';
    const bindLine = !signed ? '<p class="v2-note">Connect an Ethereum wallet to open your Tacit V2 account.</p>'
      : ui.signing && !hasRoot() ? '<p class="v2-note">Sign the message in your wallet. <button type="button" class="v2-link" data-v2-cancel>Cancel</button></p>'
      : !hasRoot() && asking() ? '<p class="v2-note">Sign the message in your wallet to open your Tacit V2 account. It costs no gas.</p>'
      : !hasRoot() ? (resignable() ? '<p class="v2-note">Sign one message in your wallet to open your Tacit V2 account. It costs no gas. <button type="button" class="v2-link" data-v2-resign>Sign to open</button></p>' : `<p class="v2-note">${esc(NO_ROOT)}</p>`)
      : ui.chainFrozen === true ? '<p class="v2-note">The chain is frozen: no block will take a deposit or a spend now. Your balance is paid out with the emergency exit under Private balances.</p>'
      : binding() ? '' : '<p class="v2-note">Opening your account…</p>';
    const stopped = signed && ui.chainFrozen === true;
    const goLabel = !signed ? 'Connect wallet' : stopped ? 'The chain is frozen' : zeroHeld ? `You have 0 ${avail.symbol}` : poor ? `Not enough ${a.symbol} for the fee` : small && least ? `${verb} at least ${coins(up3(onTop ? least - fv : least))}` : short ? `Not enough ${avail.symbol}` : typed === 0n ? 'Enter an amount' : ui.mode === 'send' && rec.kind === 'ethereum' ? 'Withdraw' : action;
    // (an address the page cannot pay is said under the field, and the button cannot be pressed with it)
    const badTo = ui.mode === 'send' && ['tacit1', 'stealth', 'unknown'].includes(rec.kind);
    const blocked = signed && !ui.busy && (stopped || zeroHeld || short || poor || small || typed === 0n || badTo || !!ui.amountError);
    // a small secondary link, only where a spend is made: a send or a withdraw, with the account open, on a chain that takes forced entries
    const directLink = signed && hasRoot() && binding() && directAvailable({ mode: ui.mode, alpha: V2_ALPHA, frozen: directFrozen() }) ? `<button type="button" class="v2-link v2-direct" data-v2-direct ${ui.busy || blocked ? 'disabled' : ''}>${esc(DIRECT_LABEL)}</button>` : '';
    // the progress card says these itself
    const echoed = ui.progress && /^info:Accepted, landing in/.test(ui.status) || (ui.progress?.stage === 'refused' && ui.status === 'error:' + REFUSAL);
    const progress = ui.progress ? progressPanel(ui.mode === 'move' ? 'Move to Starfish' : action, ui.progress, { state: ui.state, fee: ui.fee, leaders: ui.leaders }) : '';
    // a draw that comes while the user types keeps the field, the caret and the selection
    const held = typeof document !== 'undefined' && ui.root.contains?.(document.activeElement) && document.activeElement?.id ? document.activeElement : null;
    const keep = held ? { id: held.id, from: held.selectionStart, to: held.selectionEnd } : null;
    const waiting = signedIn() && hasRoot() ? waitingList() : '';
    ui.root.innerHTML = `<div class="v2-shell"><div class="v2-head"><div><span class="v2-kicker">Private money</span><h2>${V2_ALPHA ? 'Withdraw from alpha' : 'Starfish beta'}</h2></div><span class="v2-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M9.9 9.7 Q12.0 -3.0 14.1 9.7 Q26.8 7.8 15.4 13.7 Q21.2 25.2 12.0 16.2 Q2.8 25.2 8.6 13.7 Q-2.8 7.8 9.9 9.7z"/><circle cx="12" cy="12.6" r="1"/></svg></span></div><div class="v2-mode"${V2_ALPHA ? ' hidden' : ''} role="tablist" aria-label="Starfish action">${V2_ALPHA ? '' : `<button type="button" role="tab" aria-selected="${ui.mode === 'deposit'}" data-v2-mode="deposit">Deposit</button>`}<button type="button" role="tab" aria-selected="${ui.mode === 'send'}" data-v2-mode="send">Send or withdraw</button></div><div class="v2-form"><div class="v2-assets" role="group" aria-label="Asset">${V2_ASSETS.map((x) => `<button type="button" data-v2-asset="${x.key}" aria-pressed="${x.key === a.key}" title="${esc(x.name)}"><svg aria-hidden="true"><use href="#tk-${x.key}"/></svg>${esc(x.symbol)}</button>`).join('')}</div><label class="v2-field v2-amount-field"><span>Amount</span><span class="v2-amount"><input id="v2-amount" enterkeyhint="go" inputmode="decimal" autocomplete="off"${ui.amountError ? ' aria-invalid="true" class="v2-error"' : ''} value="${esc(ui.amountText ?? ui.amount)}" placeholder="0"><b>${esc(a.symbol)}</b></span>${availLine}</label>${payChoice}${recipient}<div class="v2-fee"><span>Fee <button type="button" class="v2-info" data-v2-fee aria-expanded="${!!ui.feeOpen}" aria-label="${ui.feeOpen ? 'Hide' : 'Show'} fee details">i</button></span><b>${esc(feeLine)}${change ? `<span class="v2-fee-on">, ${esc(change)}</span>` : ''}</b>${!V2_ALPHA && capLine ? `<small>${esc(capLine)}</small>` : ''}${feeMore ? `<p class="v2-fee-more">${esc(feeMore)}</p>` : ''}</div>${oldNudge}${bindLine}<button type="button" class="v2-go" data-v2-go ${ui.busy || blocked ? 'disabled' : ''}${ui.busy ? ' aria-busy="true"' : ''}>${esc(goLabel)}</button>${directLink}${ui.status && !echoed ? `<p class="v2-status ${statusBad() ? 'v2-error' : ''}" role="status">${esc(statusText())}</p>` : ''}${progress}${waiting}</div></div>`;
    if (keep) { const el = ui.root.querySelector?.(`#${keep.id}`); if (el) { try { el.focus({ preventScroll: true }); if (keep.from != null) el.setSelectionRange(keep.from, keep.to); } catch {} } }
    clearTimeout(progressTimer);
    if (ui.progress?.stage === 'accepted') {
      progressTimer = setTimeout(() => { progressTimer = null; render(); }, 60_000);
      progressTimer?.unref?.();
    }
    refresh();
  };
  // Brings the Starfish key back for a sign-in that lacks it, with one more signature: true once the page holds it.
  const signAgain = async () => {
    if (ui.busy || ui.signing || !resignable()) return hasRoot();
    const ac = new AbortController();
    ui.signing = ac; ui.busy = true; ui.status = 'info:Sign the Tacit V2 message in your wallet. It opens your account and costs no gas.'; render();
    const was = getWallet?.();
    try {
      await resign({ signal: ac.signal, onStep: (text) => { if (ui.signing === ac && text) { ui.status = `info:${text}`; render(); } } });
      if (hasRoot()) ui.status = 'info:Your Tacit V2 account is open.';
      else { ui.noRootKey = getWallet?.() ?? was; ui.status = `error:${NO_ROOT}`; }
    } catch (e) { ui.status = cancelled(e) ? 'info:Cancelled. Nothing was changed.' : `error:${explain(e, 'Your wallet did not sign. Nothing was changed. Try again.')}`; }
    finally { ui.signing = null; ui.busy = false; render(); }
    return hasRoot();
  };
  const move = async (assetKey) => {
    ui.mode = 'move'; ui.asset = assetOf(assetKey); ui.status = 'info:Preparing a deposit box…'; render();
    if (!hasRoot()) {
      if (!resignable()) return setStatus(NO_ROOT, true);
      if (!(await signAgain())) return;
      ui.status = 'info:Preparing a deposit box…'; render();
    }
    const w = binding();
    if (!w?.newBox) return setStatus('The Starfish wallet is not loaded yet. Your earlier balance remains withdrawable.', true);
    try { const box = await w.newBox(ui.asset.id); ui.status = `info:Your deposit box for ${ui.asset.symbol} (send only ${ui.asset.symbol} to this exact address, then copy it): ${String(box)}`; render(); } catch (e) { setStatus(e?.message || 'Could not prepare the box.', true); }
  };
  // Where the exit stands is read a couple of blocks behind Ethereum's tip, so right after a freeze it still says "running" and, once read, would say so until Refresh.
  // The page reads it again every few seconds (ten by default, about three minutes at most) until it says anything else.
  const seekFrozen = async (w) => {
    for (let i = 0; i < 18; i++) {
      await new Promise((r) => { const t = setTimeout(r, freezeSeekMs); t.unref?.(); });
      let st = null; try { st = await w.exodusStatus(); } catch { /* read again */ }
      if (st && st.stage !== 'open') { ui.exodusSt = st; render(); return; }
    }
  };
  // "Reading every block from Ethereum, N of M", repainted at most four times a second
  let rebuildPaint = 0;
  const rebuilding = (x, stage = 'rebuilding') => { ui.status = `info:${stage === 'scanning' ? 'Finding your notes in Ethereum\'s block records' : 'Reading every block from Ethereum'}, ${x.done} of ${x.of}. Nothing is sent until it is done.`; if (Date.now() - rebuildPaint > 250 || x.done === x.of) { rebuildPaint = Date.now(); render(); } };
  const startFreeze = async () => {
    const w = binding();
    if (ui.busy) return;
    if (!w?.freeze) return setStatus('Your account is still opening. Try again in a moment.', true);
    ui.busy = true; ui.status = 'info:Checking whether the chain can be frozen…'; render();
    try {
      await w.freeze({ entry: ui.freezeEntry, fromEthereum: !!ui.exodusLocal, onStage: (stage, x) => { if (stage === 'rebuilding' || stage === 'scanning') rebuilding(x, stage); } });
      ui.status = 'info:Freeze sent. Once it confirms, you can start the emergency exit.'; ui.exodusSt = null;
      seekFrozen(w);
    } catch (e) { ui.status = `error:${e?.message || 'Nothing was sent.'}`; }
    finally { ui.busy = false; keepStatus(); render(); ui.root?.querySelector?.('.v2-status')?.scrollIntoView?.({ block: 'nearest' }); }
  };
  const startExodus = async () => {
    if (ui.busy) return;
    if (!hasRoot()) return setStatus(NO_ROOT, true);
    ui.exodusNote = '';
    const w = binding(), payout = await getAddress?.();
    if (!w?.exodus) return setStatus('Your account is still opening. Try again in a moment.', true);
    if (!/^0x[0-9a-f]{40}$/i.test(String(payout || ''))) return setStatus('Connect the Ethereum address that should receive the payout.', true);
    if (ui.busy) return;   // the wallet may have been asked for above, and another step pressed meanwhile
    ui.busy = true; ui.status = 'info:Step 1 of 2: committing your payout address…'; render();
    let at = '';
    try {
      const result = await w.exodus(payout, { onStage: (stage) => { at = stage; ui.status = `info:${stage === 'waiting' ? 'Waiting one hour (required by the contract)…' : stage === 'binding' ? 'Step 2 of 2: binding your balance to the payout address…' : stage === 'reading' || stage === 'settling' ? 'Checking the commit on Ethereum…' : 'Step 1 of 2: committing your payout address…'}`; render(); } });
      ui.status = `info:Done. Your balance is bound to ${shortAddr(result.payout)}. It can be paid out from one day after now.`; ui.exodusSt = null;
    } catch (e) {
      const stands = ['reading', 'settling', 'waiting', 'binding'].includes(at);   // (the commitment is on Ethereum: only the second step is left)
      const why = e?.message || 'Stopped. Nothing was sent.';
      ui.exodusNote = !stands ? (cancelled(e) ? 'Cancelled in your wallet. Nothing was committed.' : why)
        : `${cancelled(e) ? 'Cancelled in your wallet.' : /[.!?]$/.test(why) ? why : `${why}.`} Your payout address is committed on Ethereum. Start the emergency exit again with the same address to make the second step.`;
      ui.status = `error:${why}`;
    }
    finally { ui.busy = false; ui.exodusSt = null; keepStatus(); render(); }   // read again: the wallet that was connected for the payout changes what the status says
  };
  const startPayout = async () => {
    const w = binding();
    if (ui.busy) return;
    if (!w?.exodusPayout) return setStatus('Your account is still opening. Try again in a moment.', true);
    ui.busy = true; ui.status = 'info:Getting your payout ready…'; render();
    try {
      const r = await w.exodusPayout({ fromEthereum: !!ui.exodusLocal, onStage: (stage, x) => { if (stage === 'rebuilding' || stage === 'scanning') return rebuilding(x, stage); ui.status = `info:${stage === 'exiting' ? `Paying out (${x.at} of ${x.of}). Confirm in your wallet.` : 'Withdrawing your payout. Confirm in your wallet.'}`; render(); } });
      // a refund of a posted spend is owed to the account that posted it, which is another address when a different one was connected to post it
      const same = (x) => !x.to || String(x.to).toLowerCase() === String(r.payout).toLowerCase(), paid = r.withdrawals.filter(same), refunds = r.withdrawals.filter((x) => !same(x));
      ui.status = `info:${[paid.length ? `Done. Your payout went to ${shortAddr(r.payout)}.` : refunds.length ? '' : `Nothing is owed to ${shortAddr(r.payout)} right now.`, ...refunds.map((x) => `${ethText(x.amount)} of refunded escrow went to ${shortAddr(x.to)}.`)].filter(Boolean).join(' ')}`;
    } catch (e) { ui.status = `error:${e?.message || 'Stopped. Nothing was sent.'}`; }
    finally { ui.busy = false; ui.exodusSt = null; ui.refundSt = null; keepStatus(); render(); }
  };
  const startRefund = async () => {
    const w = binding();
    if (ui.busy) return;
    if (!w?.exodusRefund) return setStatus('Your account is still opening. Try again in a moment.', true);
    ui.busy = true; ui.refundLog = []; ui.status = 'info:Refunding the spends you posted. Confirm each one in your wallet.'; render();
    try {
      const r = await w.exodusRefund({ onStage: (stage, x) => { if (stage === 'refunding') ui.status = `info:Refunding posted spend number ${x.index} (${x.at} of ${x.of}, ${ethText(x.amount)}). Confirm in your wallet.`; else if (stage === 'refunded') ui.refundLog.push(x); render(); } });
      ui.status = `info:${r.refunds.length ? `Refunded ${ethText(r.total)} for ${r.refunds.length === 1 ? 'one posted spend' : `${r.refunds.length} posted spends`}. It is credited to ${shortAddr(r.account)}: withdraw it below, or your payout withdraws it for you.` : 'Nothing was left to refund: someone had refunded these already.'}`;
    } catch (e) {
      const done = (ui.refundLog || []).length;
      ui.status = `error:${cancelled(e) ? `Cancelled in your wallet.${done ? ` The ${done === 1 ? 'refund' : `${done} refunds`} made before that stay${done === 1 ? 's' : ''} made.` : ' Nothing was sent.'}` : (e?.message || 'Stopped. Nothing was sent.')}`;
    } finally { ui.busy = false; ui.refundSt = null; keepStatus(); render(); }
  };
  const startRefundWithdraw = async () => {
    const w = binding();
    if (ui.busy) return;
    if (!w?.exodusRefundWithdraw) return setStatus('Your account is still opening. Try again in a moment.', true);
    ui.busy = true; ui.status = 'info:Withdrawing your refund. Confirm in your wallet.'; render();
    try {
      const r = await w.exodusRefundWithdraw();
      ui.status = r.tx ? `info:Done. ${ethText(r.amount)} went to ${shortAddr(r.account)}.` : `info:Nothing is owed to ${shortAddr(r.account)} right now.`;
    } catch (e) { ui.status = `error:${cancelled(e) ? 'Cancelled in your wallet. Nothing was sent.' : (e?.message || 'Stopped. Nothing was sent.')}`; }
    finally { ui.busy = false; ui.refundSt = null; keepStatus(); render(); }
  };
  // (the card's click handler sends a signed-out click here too, which opens the sign-in)
  const go = async (direct = false) => { if ((await goOnce(direct === true)) === true) await forcePending(); };
  // → true when a direct spend is proven and saved and its post to Ethereum is next
  const goOnce = async (direct) => {
    if (!signedIn()) return connect?.();
    if (ui.busy) return;
    if (!ui.amount && ui.mode !== 'move') return setStatus('Enter an amount.', true);
    if (ui.mode === 'send' && ui.withdrawOnly && !['ethereum', 'ethereum-name'].includes(withdrawRecipient(ui.recipient).kind)) return setStatus(WITHDRAW_ONLY, true);
    if (ui.mode === 'send' && classifyRecipient(ui.recipient).kind === 'unknown') return setStatus('Enter a tacit2: address, a .wei, .gwei or .eth name, or an Ethereum (0x) address.', true);
    if (!hasRoot()) {
      if (asking()) return setStatus('Sign the message in your wallet first.');
      // after a reload the page holds the sign-in without its Starfish key: ask for the one signature that brings it back, then go on with what was pressed
      if (!resignable()) return setStatus(NO_ROOT, true);
      if (!(await signAgain())) return;
    }
    const w = binding();
    if (!w) return setStatus('Your account is still opening. Nothing was sent. Try again in a moment.', true);
    // asked of the chain before anything is proven: a frozen chain takes no forced entry
    if (direct && ui.mode === 'send' && !V2_ALPHA && (await w.frozen?.().catch(() => false)) === true) { ui.chainFrozen = true; render(); return setStatus(FROZEN_DIRECT, true); }
    if (ui.busy) return;      // (another press began while this one was asking)
    const kind = ui.mode, action = kind === 'deposit' ? 'Deposit' : kind === 'send' ? 'Send privately' : 'Move to Starfish';
    // "Skip leaders": only for a send or withdraw, never on the alpha chain, and not once the chain is frozen
    if (direct && !directAvailable({ mode: kind, alpha: V2_ALPHA, frozen: directFrozen() })) return setStatus(V2_ALPHA ? 'This chain takes no direct post from here.' : kind !== 'send' ? 'Only a send or a withdraw can be posted directly.' : FROZEN_DIRECT, true);
    const flow = ++flowSeq, live = () => flow === flowSeq;
    ui.leaders = null;
    ui.opened = null; ui.busy = true; ui.progress = { stage: 'sending', label: action, asset: ui.asset.id, amount: ui.amount, recipient: ui.recipient }; ui.status = 'info:Proving on this device…'; render();
    let holds = true;   // the busy flag is this press's to clear
    const coin = ui.asset, to = ui.recipient;
    const onStage = (stage, info = {}) => {
      if (!live()) return;   // a newer press owns the card now
      const base = { ...(ui.progress || {}), ...info };
      if (stage === 'warning') { notify?.(info.message); ui.status = `error:${info.message}`; render(); return; }
      if (stage === 'wallet') {
        ui.progress = { ...base, stage: 'sending', wallet: true };
        ui.status = 'info:Confirm the deposit in your wallet. Nothing moves until you do.';
      } else if (stage === 'sent') {
        ui.progress = { ...base, stage: 'sending', wallet: false, sent: true };
        ui.status = 'info:Sent. Waiting for Ethereum to run it, then for the leader.';
      } else if (stage === 'approve') {
        ui.progress = { ...base, stage: 'sending', wallet: info.step !== 'mining' };
        ui.status = info.step === 'mining' ? 'info:Waiting for the approval to confirm on Ethereum. The deposit comes next.' : 'info:Approve this coin in your wallet (through Permit2). Nothing moves until you also confirm the deposit.';
      } else if (stage === 'sign') {
        ui.progress = { ...base, stage: 'sending', wallet: true };
        ui.status = 'info:Sign the transfer in your wallet. Nothing moves until you confirm the deposit.';
      } else if (stage === 'accepted') {
        const acceptedAt = msOf(info.acceptedAt || base.acceptedAt || Date.now());
        ui.progress = { ...base, stage, wallet: false, acceptedAt, forceReady: info.forceReady || Date.now() >= acceptedAt + V2_FORCE_DELAY_SECONDS * 1000, estimateSeconds: landingEstimateSeconds(ui.fee, ui.state, info.receipt || info) };
        ui.status = `info:Accepted, landing in ~${minutesFor(ui.progress.estimateSeconds)} min.`;
        // a deposit is sent and taken by the node once it is accepted: the card stays, and another deposit may be made while this one waits for its block
        if (kind === 'deposit') { ui.busy = false; holds = false; }
      } else if (stage === 'proof') {
        // a proof over the size Ethereum takes for a forced entry is made again (fresh randomness, the same spend): each attempt is shown
        ui.progress = { ...base, proofAttempt: info.attempt, proofBytes: info.bytes };
        ui.status = info.fits === false ? `info:Proof ${info.attempt} of ${info.of} came out ${info.bytes} bytes, over the ${info.limit} that can be forced on Ethereum. Proving again…` : `info:Proof ${info.attempt}${info.attempt > 1 ? ` of ${info.of}` : ''} is ${info.bytes} bytes. Sending…`;
      } else if (stage === 'restarting' && info.before) {
        // nothing is sent yet: the same bytes go to the leader again once it has started (a deposit's Ethereum transaction waits for that)
        ui.progress = { ...base, stage: 'sending', wallet: false };
        ui.status = 'info:The leader is restarting. Nothing has been sent yet. The page waits and tries again.';
      } else if (stage === 'retrying') {
        ui.progress = { ...base, stage };
        ui.status = 'info:Checking with the leader again…';
      } else if (stage === 'landed') {
        ui.progress = { ...base, stage, receipt: info.receipt || info, txHash: txHashOf(info.receipt || info), height: info.receipt?.height ?? info.height };
        ui.status = 'info:The leader says it landed. Confirming on Ethereum…';
      } else if (stage === 'forced') {
        ui.progress = { ...base, stage, txHash: txHashOf(info.result || info) };
        ui.status = 'info:Posted to Ethereum. A block must now take it.';
      }
      render();
    };
    try {
      let amount = kind === 'move' ? null : parseUnits(String(ui.amount).trim().replace(/^\./, '0.').replace(/\.$/, ''), VALUE_DECIMALS);
      const all = kind === 'deposit' && allIn();
      // the fee moves with gas: a Max send or withdraw is held to the most that goes now, so a fee that rose since Max was pressed does not refuse it
      if (kind === 'send' && maxed()) {
        const m = await Promise.resolve(w.sendable?.(coin.id)).catch(() => null);
        if (!live()) return;
        if (m && !m.partial && m.send > 0n && m.send < amount) amount = m.send;
        // held in more than two notes, and more than one payment moves: said before anything is proven, with the field set to what does go
        if (m && m.partial && BigInt(m.send) < amount) {
          const most = BigInt(m.send);
          ui.parts = { asset: coin.id, count: Number(m.count) || 3, ...(most > 0n ? {} : { none: true }) };
          if (most > 0n && ui.asset.id === coin.id) { ui.amount = exactValue(most); ui.amountText = ui.amount; ui.maxed = { mode: ui.mode, asset: coin.id, amount: ui.amount }; }
          throw new Error(most > 0n ? twoNotesText(exactValue(most), coin.symbol) : `${noPairText(ui.parts.count, coin.symbol)} Nothing was sent.`);
        }
      }
      // where only a withdrawal is made, a name stands for the Ethereum address it points to
      const options = { confirm: confirmSpend, ...payKind(), landsExact: !all, ...(V2_ALPHA || ui.withdrawOnly ? { ethereum: true } : {}), onStage, ...(direct ? { direct: true } : {}), pending: { asset: coin.id, amount: String(amount || ''), recipient: to, kind } };
      const result = kind === 'deposit' ? await w.deposit?.(coin.id, amount, options) : kind === 'send' ? await w.send?.(coin.id, amount, to, options) : await w.newBox?.(coin.id);
      if (result == null) throw new Error('This action is not available on this page. Nothing was sent.');
      if (!live()) return;
      if (result.direct) {
        // proven and saved here, and no leader asked: the confirm for a direct post comes next (the same path as "Send it yourself")
        ui.progress = { ...(ui.progress || {}), ...(result.pending || {}), payload: result.payload, stage: 'direct', direct: true, acceptedAt: Date.now() };
        return true;
      }
      if (result.receipt?.status === 'landed') onStage('landed', result.receipt);
      else if (result.receipt?.status === 'refused') {
        ui.progress = { ...(ui.progress || {}), ...(result.pending || {}), payload: result.payload, stage: 'refused', receipt: result.receipt };
        ui.status = 'error:' + REFUSAL;
        notify?.('The leader did not accept it.');
        return;
      }
      else if (result.id) onStage('accepted', { ...result, receipt: result.receipt });
      else { ui.progress = null; ui.status = 'info:Built locally. The next wallet step will send it to the Starfish node.'; }
      notify?.(result.receipt?.matched === 'effects' ? effectsText(result.receipt) : result.id ? 'Your Starfish spend is accepted.' : 'Your Starfish action is ready.');
    } catch (e) {
      // a send that failed left nothing waiting: its record goes whichever card is up (a read that began earlier must not bring it back)
      if (e?.dropped) { ui.dropped.add(String(e.droppedId)); ui.pending = ui.pending.filter((x) => String(x.id) !== String(e.droppedId)); }
      if (!live()) return;
      // and so does its card
      if (e?.dropped || ui.progress?.stage === 'sending') ui.progress = null;
      let said = explain(e, 'Stopped. Nothing was sent. Try again.');
      // the wallet's own refusal of an amount no two notes cover (a typed one): in plain words, with what one payment does move
      if (TWO_NOTES.test(said)) {
        const m = await Promise.resolve(w.sendable?.(coin.id)).catch(() => null);
        if (!live()) return;
        said = twoNotesText(m && BigInt(m.send) > 0n ? exactValue(BigInt(m.send)) : '', coin.symbol);
      }
      // (kept like every other action's answer: with another spend waiting, the card's next refresh would write that one's line over this at once)
      ui.status = `error:${said}`; keepStatus();
    } finally { if (live()) { if (holds) ui.busy = false; render(); } }
  };
  const forcePending = async (review = false) => {
    if (ui.busy) return;
    const p = ui.progress, w = binding();
    if (!p?.payload || !w?.force) return setStatus('This spend is still being prepared. Try again in a moment.', true);
    if (spentRefusal(p) !== review) return setStatus(REFUSAL, true);
    if (p.stage !== 'refused' && p.stage !== 'direct' && Date.now() < Number(p.acceptedAt || 0) + V2_FORCE_DELAY_SECONDS * 1000) return setStatus('This spend is still on its way. You can post it yourself an hour after it was sent.', false);
    ui.busy = true; ui.status = 'info:Posting the spend to Ethereum…'; render();
    try {
      const refusal = p.stage === 'refused' && !(postLost(p) && p.status === 'unsent') ? p.receipt?.error || p.error || REFUSAL : undefined;
      const direct = p.stage === 'direct' || (postLost(p) && p.direct === true);
      const ask = direct ? (confirmPost || confirmDirect) : confirmPost, what = p.kind && /^\d+$/.test(String(p.amount || '')) ? describeSpend(p) : '';
      const result = await w.force(p.payload, { confirmAnyway, confirmPost: ask && ((x) => ask({ ...x, what })), refusal, ...(direct ? { direct: true } : {}) });
      ui.progress = { ...p, stage: 'forced', txHash: txHashOf(result), forceReady: true }; ui.status = 'info:Posted to Ethereum. A block must now take it.'; render(); }
    catch (e) { ui.status = `error:${e?.message || 'Ethereum did not accept it. Nothing was posted. You can try again.'}`; if (e?.unsure) ui.readAt = 0; }   // (its row is read again, and says where it stands)
    finally { ui.busy = false; keepStatus(); render(); }
  };
  const reclaimPending = async () => {
    const p = ui.progress, w = binding();
    if (!p?.id || !w?.reclaim) return setStatus('No deposit record to reclaim.', true);
    if (ui.busy) return;
    ui.busy = true; ui.status = 'info:Taking your deposit back…'; render();
    try {
      const r = await w.reclaim(p.id);
      if (r?.outcome === 'mined') {
        // Ethereum has paid it back: the deposit's card and rows are gone, and the page says what came back and where
        const sym = V2_ASSETS.find((a) => a.id === r.asset)?.symbol || '';
        ui.dropped.add(String(p.id));
        ui.pending = ui.pending.filter((x) => String(x.id) !== String(p.id));
        if (String(ui.progress?.id) === String(p.id)) ui.progress = null;
        ui.status = `info:Taken back: ${formatValue(BigInt(r.amount), 6)} ${sym} returned to ${shortAddr(r.refund)}.`;
      } else ui.status = `info:Reclaim sent${r?.txHash ? ` (${String(r.txHash).slice(0, 12)}…)` : ''}. Your deposit is back at your refund address once Ethereum confirms it.`;
      notify?.(statusText());
    } catch (e) { ui.status = `error:${e?.message || 'Ethereum did not accept the reclaim.'}`; notify?.(statusText()); }
    finally { ui.busy = false; keepStatus(); render(); }
  };
  const onClick = (e) => {
    ui.keepStatus = 0;
    if (e.target.closest?.('[data-v2-resend]')) {
      const w = binding(), p = ui.progress;
      if (w?.resend && p?.id) w.resend(p.id).then((r) => {
        ui.readAt = 0;
        if (r?.status !== 'restarting') { ui.status = 'info:Sent again. Waiting for the next block.'; render(); return; }
        if (r.routeDown) return setStatus('The private route is not answering, so nothing was sent. Press "Resend now" again when you want to reach the leader.');
        setStatus(String(p.id).startsWith('local:') || unconfirmed(p) ? 'The leader is still restarting. You can try "Resend now" again later.' : 'The leader is still restarting. It will be sent again by itself.');
      }, (err) => { ui.status = `error:${err?.message || err}`; render(); });
      return;
    }
    if (e.target.closest?.('[data-v2-reclaim]')) { reclaimPending(); return; }
    const opened = e.target.closest?.('[data-v2-open]');
    if (opened) { show(opened.dataset.v2Open); return; }
    const mode = e.target.closest?.('[data-v2-mode]')?.dataset.v2Mode;
    if (mode) { ui.mode = mode; ui.status = ''; ui.feeOpen = false; notify?.(''); render(); return; }
    if (e.target.closest?.('[data-v2-direct]')) { go(true); return; }
    if (e.target.closest?.('[data-v2-go]')) { go(); return; }
    if (e.target.closest?.('[data-v2-resign]')) { signAgain(); return; }
    if (e.target.closest?.('[data-v2-cancel]')) { ui.signing?.abort(); return; }
    if (e.target.closest?.('[data-v2-review-force]')) { forcePending(true); return; }
    if (e.target.closest?.('[data-v2-force]')) { forcePending(); return; }
    const moveButton = e.target.closest?.('[data-v2-move]');
    if (moveButton) { move(moveButton.dataset.v2Move); return; }
    if (e.target.closest?.('[data-v2-exodus]')) { ui.exodusAsk = true; render(); return; }
    if (e.target.closest?.('[data-v2-exodus-cancel]')) { ui.exodusAsk = false; render(); return; }
    if (e.target.closest?.('[data-v2-exodus-confirm]')) { ui.exodusAsk = false; startExodus(); return; }
    const local = e.target.closest?.('[data-v2-exodus-local]');
    if (local) { ui.exodusLocal = !!local.checked; render(); return; }
    if (e.target.closest?.('[data-v2-freeze]')) { startFreeze(); return; }
    if (e.target.closest?.('[data-v2-exodus-payout]')) { startPayout(); return; }
    if (e.target.closest?.('[data-v2-refund-withdraw]')) { startRefundWithdraw(); return; }
    if (e.target.closest?.('[data-v2-refund]')) { startRefund(); return; }
    const payChip = e.target.closest?.('[data-v2-pay]');
    if (payChip) {
      const k = payChip.dataset.v2Pay;
      if (ui.asset.id === 4) ui.wstEthFromEth = k === 'eth';
      else { ui.ethSwap = k === 'eth'; ui.payStable = k && k !== 'eth' ? k : ''; }
      render(); return;
    }
    const chip = e.target.closest?.('[data-v2-asset]');
    if (chip) { ui.asset = assetOf(chip.dataset.v2Asset); ui.amount = ''; ui.amountText = ''; ui.amountError = ''; ui.feeOpen = false; if (!ui.busy) { ui.status = ''; notify?.(''); } render(); return; }
    if (e.target.closest?.('[data-v2-refresh]')) { ui.readAt = 0; ui.exodusSt = null; ui.refundSt = null; refresh(); return; }
    if (e.target.closest?.('[data-v2-withdraw]')) { setStatus('Withdrawals stay in the earlier flow for now.', false); return; }
    // the fee's details open under the fee line itself (a second press closes them), never in a message elsewhere on the page
    if (e.target.closest?.('[data-v2-fee]')) { ui.feeOpen = !ui.feeOpen; render(); return; }
    if (e.target.closest?.('[data-v2-max]')) {
      const f = feeAsset(ui.fee, ui.asset), m = available(ui.asset, feeShown(f, ui.mode))?.max;
      const fill = (u) => { ui.amount = exactValue(u); ui.amountText = ui.amount; ui.amountError = ''; ui.status = ''; ui.maxed = { mode: ui.mode, asset: ui.asset.id, amount: ui.amount }; notify?.(''); render(); };
      if (m && m > 0n) {
        ui.parts = null; fill(m);
        // the balance may be held in more than two notes: the wallet says what one payment moves, and Max becomes that
        if (ui.mode === 'send') {
          const id = ui.asset.id, was = ui.amount;
          Promise.resolve(binding()?.sendable?.(id)).then((s) => {
            if (!s?.partial || ui.busy || ui.mode !== 'send' || ui.asset.id !== id || ui.amount !== was) return;
            const most = BigInt(s.send), count = Number(s.count) || 3;
            if (most > 0n && most < m) { ui.parts = { asset: id, count }; fill(most); }
            else if (most === 0n) { ui.parts = { asset: id, count, none: true }; render(); }
          }, () => {});
        }
        // a deposit's Max is the Ethereum wallet's own balance, which the card read up to 20 s ago: it is read again here, and Max becomes what the
        // wallet holds now (coins that left since would otherwise be typed, proven for, and refused by the wallet minutes later)
        if (ui.mode === 'deposit') {
          const w = binding(), k = heldKey(), was = ui.amount, p = payKind();
          if (w?.held) Promise.resolve(w.held(ui.asset.id, p.kind, p.payToken)).then((h) => {
            if (!h || heldKey() !== k || ui.busy || ui.mode !== 'deposit') return;
            ui.held = { k, ...h }; heldFor = k; heldAt = Date.now();
            if (ui.amount !== was || !maxed()) { render(); return; }
            const now = available(ui.asset, feeShown(feeAsset(ui.fee, ui.asset), ui.mode))?.max;
            if (now && now > 0n) { if (now !== m) fill(now); else render(); }
            else { ui.amount = ''; ui.amountText = ''; ui.maxed = null; render(); }
          }, () => {});
        }
      }
      return;
    }

  };
  const onInput = (e) => {
    if (e.target.id === 'v2-amount') {
      // What is typed is never changed: a plain number is taken, anything else is refused with its reason (a number rewritten as it is typed can
      // turn 1,000 into 1 or 1e3 into 13 without the user seeing it).
      const el = e.target, read = readAmount(el.value), value = read.value;
      // Starfish holds 8 decimals of every coin: more would be cut off, so it is refused while typed
      const error = read.error || ((value.split('.')[1] || '').length > VALUE_DECIMALS ? `Use at most ${VALUE_DECIMALS} decimal places.` : '');
      ui.amount = error ? '' : value; ui.amountText = el.value; ui.maxed = null; ui.parts = null;
      el.toggleAttribute('aria-invalid', !!error);
      el.classList.toggle('v2-error', !!error);
      if (error && error !== ui.amountError) notify?.(error);
      if (!error && ui.amountError) notify?.('');
      ui.amountError = error;
      // a message left from an earlier try goes once the amount changes, and the button and its reason follow what is typed
      if (statusBad()) ui.status = '';
      if (e.type === 'input') render();
    }
    if (e.target.id === 'v2-freeze-entry') ui.freezeEntry = e.target.value;
    if (e.target.id === 'v2-recipient') { const bad = (v) => ['tacit1', 'stealth', 'unknown'].includes((ui.withdrawOnly ? withdrawRecipient(v) : classifyRecipient(v)).kind); const was = bad(ui.recipient); ui.recipient = e.target.value; const n = ui.root?.querySelector('#v2-recipient-note'), r = ui.withdrawOnly ? withdrawRecipient(ui.recipient) : classifyRecipient(ui.recipient); if (n) { n.textContent = r.label; n.classList.toggle('v2-error', r.kind === 'unknown'); } const b = !V2_ALPHA && !ui.withdrawOnly && ui.mode === 'send' && signedIn() && ui.root?.querySelector('[data-v2-go]'); if (b) b.textContent = r.kind === 'ethereum' ? 'Withdraw' : 'Send privately'; if (ui.mode === 'send' && bad(ui.recipient) !== was) render(); }
  };
  const render = ({ root = ui.root, accountRoot = ui.accountRoot } = {}) => {
    ui.root = root || ui.root; ui.accountRoot = accountRoot || ui.accountRoot;
    if (!enabled()) { ui.root && (ui.root.innerHTML = ''); const host = ui.accountRoot?.querySelector('#v2-account'); if (host) host.hidden = true; return; }
    if (!styles()) return;
    renderMain(); renderAccount(); loadHeld();
    if (!pollTimer) schedulePoll();
    if (ui.root && !ui.root.__v2Listeners) { ui.root.__v2Listeners = true; ui.root.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ui.feeOpen) { ui.feeOpen = false; render(); } }); ui.root.addEventListener('click', onClick); ui.root.addEventListener('input', onInput); ui.root.addEventListener('change', onInput); }
    if (ui.accountRoot && !ui.accountRoot.__v2Listeners) { ui.accountRoot.__v2Listeners = true; ui.accountRoot.addEventListener('click', onClick); ui.accountRoot.addEventListener('input', onInput); ui.accountRoot.addEventListener('toggle', (e) => { if (e.target?.classList?.contains('v2-recover') && ui.recoverOpen !== e.target.open) { ui.recoverOpen = e.target.open; if (ui.recoverOpen) loadExodus(); else ui.exodusSt = null; } }, true); }
  };
  return { enabled, render, sync: () => render(), refresh, move, show, get state() { return ui; }, enableForPreview: () => localStorageSet(V2_ENABLED_STORAGE, '1') };
}
