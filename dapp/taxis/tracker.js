// The /taxis/ tracker: the arithmetic (what is shown for a balance, with wei exact and nothing rounded in the page's favour) and the read of the pool's balance
// from Ethereum. The read goes where /starfish reads Ethereum: the wallet route (private-route.js walletRpcFetch) over the same public nodes, never a fetch of its own.

export const WEI = 10n ** 18n;
export const RPC_URLS = ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://1rpc.io/eth'];

const group = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

// "75" or "74.5" -> wei; null for anything else
export function ethToWei(text) {
  const m = /^(\d{1,12})(?:\.(\d{1,18}))?$/.exec(String(text ?? '').trim());
  return m ? BigInt(m[1]) * WEI + BigInt((m[2] || '').padEnd(18, '0') || '0') : null;
}

// a node's hex quantity -> BigInt, or null
export function hexWei(x) {
  return typeof x === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(x) ? BigInt(x) : null;
}

// wei -> "61.2764": cut (floor) to `dp` places, or rounded up with 'ceil'. A balance one wei short of 75 never reads 75.0000, and an amount still to go never reads less than it is.
export function fmtEth(wei, dp = 4, mode = 'floor') {
  const unit = 10n ** BigInt(18 - dp);
  let q = wei / unit;
  if (mode === 'ceil' && wei % unit) q += 1n;
  const base = 10n ** BigInt(dp);
  return `${group((q / base).toString())}.${(q % base).toString().padStart(dp, '0')}`;
}

// what the panel shows for what has been read. latest/finalized are wei (BigInt) or null; `error` is true when the last read failed.
//   state: loading | error (nothing read yet) | below | reached (latest is at or over the line, the final state not yet) | final
export function view({ threshold, latest = null, finalized = null, error = false }) {
  if (latest == null) return { state: error ? 'error' : 'loading', stale: false };
  const atLine = latest >= threshold, finalAt = finalized != null && finalized >= threshold;
  const state = finalAt ? 'final' : atLine ? 'reached' : 'below';
  let tenths = (latest * 1000n) / threshold;                       // tenths of a percent, cut
  if (!atLine && tenths >= 1000n) tenths = 999n;                    // never 100% below the line
  if (atLine) tenths = 1000n;
  const toGo = atLine ? 0n : threshold - latest;
  return {
    state, stale: error,
    pct: Number(tenths) / 10,
    pctText: `${(Number(tenths) / 10).toFixed(1)}%`,
    latestText: fmtEth(latest), toGoText: fmtEth(toGo, 4, 'ceil'),
    finalText: finalized == null ? null : fmtEth(finalized),
    toGo, atLine, finalAt,
  };
}

// the reader: the route and the node list, loaded on first use (dynamic, so a failure to load stays inside the tracker)
export async function makeRpc(urls = RPC_URLS) {
  const [{ walletRpcFetch }, { jsonRpc }] = await Promise.all([import('/private-route.js?cb=bb913964'), import('/json-rpc.js?cb=03f17406')]);
  return jsonRpc(urls, walletRpcFetch(1));
}

// One read: the pool's balance at the latest and at the finalized block, and the two block headers' numbers and times. `rpc` is a jsonRpc reader (or a stand-in with the same shape).
// -> { latest, finalized (BigInt | null), block, time, finalBlock, at } or throws when not even the latest balance could be read.
export async function readPool(rpc, address, now = () => Date.now()) {
  const calls = [
    { method: 'eth_getBalance', params: [address, 'latest'] },
    { method: 'eth_getBalance', params: [address, 'finalized'] },
    { method: 'eth_getBlockByNumber', params: ['latest', false] },
    { method: 'eth_getBlockByNumber', params: ['finalized', false] },
  ];
  let out;
  try { out = await rpc.batch(calls); }
  catch { out = await Promise.all(calls.map((c) => rpc(c.method, c.params).catch((e) => e))); }
  const ok = (x) => (x instanceof Error ? null : x);
  const latest = hexWei(ok(out[0])), finalized = hexWei(ok(out[1]));
  if (latest == null) throw out[0] instanceof Error ? out[0] : new Error('no balance');
  const head = ok(out[2]) || {}, fin = ok(out[3]) || {};
  const num = (x) => (typeof x === 'string' && /^0x[0-9a-f]+$/i.test(x) ? Number(BigInt(x)) : null);
  return { latest, finalized, block: num(head.number), time: num(head.timestamp), finalBlock: num(fin.number), at: now() };
}
