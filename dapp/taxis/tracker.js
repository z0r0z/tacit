// The /taxis/ pool reader: the arithmetic (what is shown for a balance, with wei exact and nothing rounded in the page's favour) and the read of the pool's balance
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

// wei -> "61.2764": cut (floor) to `dp` places, or rounded up with 'ceil'. A balance one wei short of 75 never reads 75.0000.
export function fmtEth(wei, dp = 4, mode = 'floor') {
  const unit = 10n ** BigInt(18 - dp);
  let q = wei / unit;
  if (mode === 'ceil' && wei % unit) q += 1n;
  const base = 10n ** BigInt(dp);
  return `${group((q / base).toString())}.${(q % base).toString().padStart(dp, '0')}`;
}

const route = () => import('/private-route.js?cb=7506dcc8');

// the reader: the route and the node list, loaded on first use (dynamic, so a failure to load stays inside the reader)
export async function makeRpc(urls = RPC_URLS) {
  const [{ walletRpcFetch }, { jsonRpc }] = await Promise.all([route(), import('/json-rpc.js?cb=e832415e')]);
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

// Bitcoin, by the same route: an explorer path about one of the page's own public transactions, sealed to the site's API and carried by a forwarder. A read the route cannot
// carry fails; it is never sent straight to an explorer. -> (path) => the parsed answer
export async function makeBtc() {
  const { esploraFetch, ROUTE } = await route();
  const send = esploraFetch();
  return async (path) => {
    const r = await send(`${ROUTE.api.url}/chain/main${path}`, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`explorer ${r.status}`);
    return r.json();
  };
}
