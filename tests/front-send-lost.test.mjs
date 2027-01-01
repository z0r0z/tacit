// A transaction the key's own address pays for goes out once (dapp/front/main.js, sendFromTacit).
//
// A node can take a signed transaction and its answer be lost on the way back. The page then sends the same bytes again (one nonce: it can go in once), says so when nobody answers, and keeps
// them for a day: the same thing asked for again is that transaction. What a node refuses is said as refused. And "everything" never sends more than the amount that was shown.
// The page's own functions, cut out of it, over the real reader (trade/rpc.js) and signer (evm-tx.js), against a node that can go silent.
//
//   node tests/front-send-lost.test.mjs
import { readFileSync } from 'node:fs';
import { hedgedRpc, nodeHealth } from '../dapp/trade/rpc.js';
import { secp, keccak_256, sha256, hmac, bytesToHex, hexToBytes, concatBytes } from '../dapp/vendor/tacit-deps.min.js';
import { makeEvmTx } from '../dapp/evm-tx.js';
if (!secp.etc.hmacSha256Sync) secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, concatBytes(...m));

let bad = 0;
const ok = (c, what) => { console.log(`${c === true ? 'ok  ' : 'FAIL'} ${what}`); if (c !== true) bad++; };
const src = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = src.indexOf(from); if (a < 0) throw new Error('not found: ' + from); return src.slice(a, src.indexOf(to, a) + to.length); };
const code = [cut('function fmt(v, dec = 18, max = 4) {', '\n}\n'), cut('async function rpc(method, params, urls = RPCS) {', '\n}\n'), cut('const chainRpc = async', ';\n'), cut('const NONCES = new Map();', '\n'), cut('const TACQ = new Map();', '\n'),
  cut('function sendFromTacit(o) {', '\n}\n'), cut('const PROTECT_BLOCKS', '\n'), cut('const protectKey =', '\n'), cut('const protectGet =', '\n'), cut('const protectSet =', '\n'),
  cut('const lostKey = ', 'async function sendFromTacitNow('), cut('{ to, data, value, chainId, sweep = false, protect = false }, a) {', '\n}\n')].join('\n');

// ---- one node: what it took, by nonce, and a line that can lose answers ----
const KEY = '11'.repeat(32), address = '0x' + bytesToHex(keccak_256(secp.getPublicKey(hexToBytes(KEY), false).slice(1))).slice(-40);
const rows = new Map();                                                // what Activity knows of each transaction
let balance, pool, mined, line, refusal, count;
const hashOf = (raw) => '0x' + bytesToHex(keccak_256(hexToBytes(raw.slice(2))));
const rlp = (b, i = 0) => { const p = b[i]; if (p < 0x80) return [b.slice(i, i + 1), i + 1]; if (p < 0xb8) return [b.slice(i + 1, i + 1 + p - 0x80), i + 1 + p - 0x80]; if (p < 0xc0) { const n = p - 0xb7, l = Number('0x' + bytesToHex(b.slice(i + 1, i + 1 + n))); return [b.slice(i + 1 + n, i + 1 + n + l), i + 1 + n + l]; }
  const n = p >= 0xf8 ? p - 0xf7 : 0, l = n ? Number('0x' + bytesToHex(b.slice(i + 1, i + 1 + n))) : p - 0xc0, end = i + 1 + n + l, out = []; let at = i + 1 + n; while (at < end) { const [v, to] = rlp(b, at); out.push(v); at = to; } return [out, end]; };
const int = (b) => (b.length ? BigInt('0x' + bytesToHex(b)) : 0n);
const read = (raw) => { const f = rlp(hexToBytes(raw.slice(4)))[0]; return { nonce: Number(int(f[1])), to: '0x' + bytesToHex(f[5]), value: int(f[6]), raw, hash: hashOf(raw) }; };
const reset = (o = {}) => { balance = 10n ** 19n; pool = []; mined = 0; line = 'ok'; refusal = null; count = null; rows.clear(); if (o.balance != null) balance = o.balance; };
const answer = (method, params) => {
  switch (method) {
    case 'eth_getBalance': return '0x' + balance.toString(16);
    case 'eth_getTransactionCount': return '0x' + (count ?? 7 + pool.length).toString(16);
    case 'eth_getBlockByNumber': return { number: '0x10', baseFeePerGas: '0x3b9aca00' };
    case 'eth_maxPriorityFeePerGas': return '0x5f5e100';
    case 'eth_estimateGas': return '0x5208';
    case 'eth_getTransactionByHash': return pool.some((t) => t.hash === params[0]) ? { hash: params[0] } : null;
    default: throw new Error(method);
  }
};
const reply = (o) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...o }));
globalThis.fetch = async (url, init) => {
  const { method, params } = JSON.parse(init.body);
  if (line === 'down') throw new TypeError('Failed to fetch');
  if (method === 'eth_sendRawTransaction') {
    if (line === 'dead') throw new TypeError('Failed to fetch');
    if (refusal) return reply({ error: { code: -32000, message: refusal } });
    const t = read(params[0]);
    if (pool.some((x) => x.hash === t.hash)) return reply({ error: { code: -32000, message: 'already known' } });
    if (t.nonce < mined) return reply({ error: { code: -32000, message: 'nonce too low' } });
    pool.push(t);
    if (line === 'cut') line = 'down';                                  // taken, and the connection is gone from there on
    if (line === 'lost' || line === 'down') throw new TypeError('Failed to fetch');
    return reply({ result: t.hash });
  }
  if (method === 'eth_getTransactionByHash' && line === 'dead') throw new TypeError('Failed to fetch');
  return reply({ result: answer(method, params) });
};

const toasts = [], kept = new Map();
const env = { hedgedRpc, RPC_HEALTH: nodeHealth(), RPCS: ['https://one.example'], ETH_LOG_NODES: [], OWN_ROAD: [], WALLET_NODE: { id: 'wallet', usable: () => false, send() {} }, rpcsOf: () => ['https://one.example'], S: { acct: { address, priv: KEY } }, SCAN: 'https://etherscan.io',
  DEVICE_CHAINS: [{ chainId: 8453, explorer: 'https://basescan.org' }], strip: (h) => String(h).replace(/^0x/, ''), chainFull: () => 'Base', evmTx: makeEvmTx({ secp, keccak256: keccak_256 }), bytesToHex, hexToBytes, keccak_256, protectSend: () => { throw new Error('unused'); },
  sleep: () => Promise.resolve(), okStatus: (s) => s === 'settled' || s === 'confirmed', actGet: (id) => rows.get(id), toast: (t) => toasts.push(t),
  localStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: (k) => { kept.delete(k); } } };
const page = () => new Function(...Object.keys(env), `${code}\nreturn { send: sendFromTacit, nodeRefused };`)(...Object.values(env));
let { send, nodeRefused } = page();
const TO = '0x' + 'ab'.repeat(20), ETH = 10n ** 18n;
const go = (o = {}) => send({ to: TO, data: '0x', value: ETH, chainId: 1, ...o }).then((hash) => ({ hash }), (e) => ({ e }));
const all = () => [...kept.values()].flatMap((v) => JSON.parse(v));

{
  reset(); line = 'lost';
  const a = await go();
  ok(a.hash === pool[0]?.hash && pool.length === 1 && !all().length, 'the answer is lost and the node has it: it is taken as sent');
}
{
  reset(); line = 'cut'; ({ send } = page());
  const a = await go();
  ok(a.e?.pending === true && a.e.maybeSent === true && a.e.lost === true && a.e.hash === pool[0]?.hash, 'nobody can say: it is open, not failed, and carries its hash');
  ok(/may or may not have gone out/.test(a.e?.message || '') && a.e.said === true && pool.length === 1, 'and its words say so');
  ({ send } = page());                                                 // the page is reloaded
  line = 'ok'; count = 8;                                              // and the node counts the first one as pending
  const b = await go();
  ok(b.hash === a.e.hash && pool.length === 1, 'the same thing asked for again is that transaction, after a reload too');
  ok(toasts.length === 1 && /from your last press/.test(toasts[0]) && !all().length, 'it is said to be that one, and is not kept any longer');
  count = null;
  const c = await go();
  ok(!!c.hash && c.hash !== a.e.hash && pool.length === 2, 'the press after that is a payment of its own');
}
{
  reset(); line = 'dead'; ({ send } = page());
  const a = await go(), other = await go({ value: 2n * ETH });
  ok(a.e?.lost === true && other.e?.lost === true && all().length === 2, 'two different sends are kept side by side');
  rows.set(`tx:1:${a.e.hash}`, { status: 'confirmed' });               // Activity saw the first one land, and its nonce is used
  line = 'ok'; count = 8;
  const b = await go();
  ok(!!b.hash && b.hash !== a.e.hash, 'one that Activity saw land is done with: the same send again is a new one');
}
{
  reset(); refusal = 'insufficient funds for gas * price + value'; ({ send } = page()); kept.clear();
  const a = await go();
  ok(!!a.e && !a.e.pending && !a.e.maybeSent && /insufficient funds/.test(a.e.message) && !all().length, 'a node’s refusal is a refusal: nothing was sent and nothing is kept');
  ok(nodeRefused({ cause: { rpc: true, message: 'rate limit exceeded' } }) === false && nodeRefused({ cause: { rpc: true, message: 'the method eth_sendRawTransaction is not available' } }) === false && nodeRefused(new TypeError('Failed to fetch')) === false,
    'a busy node, one that takes no transactions and a lost line are no refusal');
}
{
  reset(); line = 'dead'; ({ send } = page()); kept.clear();
  const a = await go();
  // the fee it was signed with is no longer enough, and another node already counts it as pending
  line = 'ok'; count = 8; refusal = 'max fee per gas less than block base fee';
  const real = globalThis.fetch; let n = 0;
  globalThis.fetch = async (u, init) => { if (JSON.parse(init.body).method === 'eth_sendRawTransaction' && ++n > 1) refusal = null; return real(u, init); };
  const b = await go();
  globalThis.fetch = real;
  ok(!!b.hash && b.hash === pool[0].hash && pool[0].nonce === 7 && pool.length === 1, 'refused later, it is signed again with the same nonce: the two can never both go in');
  ok(a.e.sent.nonce === '7', '(the first one had that nonce)');
}
{
  reset({ balance: ETH }); ({ send } = page()); kept.clear();
  const gas = 25200n * (2n * 10n ** 9n + 10n ** 8n);
  await go({ sweep: true, value: ETH / 2n });
  ok(pool[0].value === ETH / 2n, 'everything: never more than the amount that was shown, also when more has come in since');
  reset({ balance: ETH }); ({ send } = page());
  await go({ sweep: true, value: ETH - 1n });
  ok(pool[0].value === ETH - gas, 'and what the network fee leaves, when that is less');
}
console.log(bad ? `${bad} failed` : 'all passed');
process.exit(bad ? 1 : 0);
