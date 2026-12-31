// Pool v2's relayer, what it checks before it pays for a spend: the real API (worker/src/index.js on the Node harness, an in-memory store) and
// the real sender (fulfiller/pool-v2-relay.mjs) against a chain answered here (a JSON-RPC server that records what it is asked and reverts,
// holds code or mines as each check says). No anvil, no proof.
//   node tests/pool-v2-reorg-nonce.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { secp, keccak_256, bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { txCall, exitData, word } from '../dapp/pool-v2/abi.js';
import { jobKey, jobPrefix, nfKey, heldKey, simGas, gasOf, limitOf, pricesOf, signFees, bumpFees, checkSubmit, ETH_ASSET } from '../worker/src/pool-v2-relay.js';
import { ASSET } from '../dapp/pool-v2/model.js';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log(`ok - ${name}`); };
const GWEI = 10n ** 9n, UNIT = 10n ** 10n;
const CHAIN = '31337';
const ETH = ASSET.ETH;
assert.equal(ETH_ASSET, String(ETH), "the relayer's ETH asset is the wallet's"); // two copies of v1's tETH id: the worker's decimal string, the dapp's bigint
const POOL = '0x' + '70'.repeat(20), ESCROW = '0x' + '71'.repeat(20), ROUTER = '0x' + '72'.repeat(20);
const VENUE = '0x' + '73'.repeat(20), OTHER_VENUE = '0x' + '74'.repeat(20), GATE = '0x' + '75'.repeat(20);
const PLAIN = '0x' + 'ab'.repeat(20), CONTRACT = '0x' + 'cd'.repeat(20);
const ZERO = '0x' + '00'.repeat(20);
const q = (x) => '0x' + BigInt(x).toString(16);

// ── the chain ──
const chain = {
  baseFee: GWEI, tip: GWEI, balance: 10n ** 19n, code: new Map([[CONTRACT, '0x6080']]), reverts: new Set(), // calldata that reverts
  asked: [], pending: [], mined: 0, receipts: new Map(), refuseSends: false, estimate: 900_000n,
  txs: new Map(), // hash -> the decoded transaction
};
// an EIP-1559 transaction's fields from its raw bytes (0x02 ‖ rlp list): [chainId, nonce, tip, maxFee, gas, to, value, data, ...]
function decodeTx(rawHex) {
  const b = hexToBytes(rawHex.slice(2)).subarray(1);
  const item = (i) => {
    const p = b[i];
    if (p < 0x80) return [b.subarray(i, i + 1), i + 1];
    if (p < 0xb8) return [b.subarray(i + 1, i + 1 + p - 0x80), i + 1 + p - 0x80];
    if (p < 0xc0) { const l = p - 0xb7, n = Number(BigInt('0x' + bytesToHex(b.subarray(i + 1, i + 1 + l)))); return [b.subarray(i + 1 + l, i + 1 + l + n), i + 1 + l + n]; }
    throw new Error('a list where an item was expected');
  };
  let i = b[0] < 0xf8 ? 1 : 1 + (b[0] - 0xf7);
  const f = [];
  for (let k = 0; k < 8; k++) { const [v, j] = item(i); f.push(v); i = j; }
  const num = (x) => (x.length ? BigInt('0x' + bytesToHex(x)) : 0n);
  return { nonce: num(f[1]), tip: num(f[2]), maxFee: num(f[3]), gas: num(f[4]), to: '0x' + bytesToHex(f[5]), value: num(f[6]), data: '0x' + bytesToHex(f[7]) };
}
const revertErr = { code: 3, message: 'execution reverted', data: '0x' + bytesToHex(keccak_256(new TextEncoder().encode('InvalidProof()'))).slice(0, 8) };
function answer(method, params) {
  chain.asked.push({ method, params });
  switch (method) {
    case 'eth_getBlockByNumber': return { result: { baseFeePerGas: q(chain.baseFee), number: '0x10' } };
    case 'eth_maxPriorityFeePerGas': return { result: q(chain.tip) };
    case 'eth_getBalance': return { result: q(chain.balance) };
    case 'eth_getCode': return { result: chain.code.get(String(params[0]).toLowerCase()) || '0x' };
    case 'eth_call': case 'eth_estimateGas':
      if (chain.reverts.has(String(params[0].data).toLowerCase())) return { error: revertErr };
      return { result: method === 'eth_call' ? '0x' : q(chain.estimate) };
    case 'eth_getTransactionCount': return { result: q(chain.mined + (params[1] === 'pending' ? chain.pending.length : 0)) };
    case 'eth_sendRawTransaction': {
      if (chain.refuseSends) return { error: { code: -32000, message: 'transaction underpriced' } };
      const hash = '0x' + bytesToHex(keccak_256(hexToBytes(String(params[0]).slice(2))));
      const tx = decodeTx(String(params[0]));
      chain.txs.set(hash, tx);
      if (chain.pending.includes(hash) || chain.receipts.has(hash)) return { result: hash };
      if (tx.nonce < BigInt(chain.mined)) return { error: { code: -32000, message: 'nonce too low' } };
      // a node takes a second transaction at a pending nonce only with both fees a tenth higher, and drops the first
      const same = chain.pending.findIndex((h) => chain.txs.get(h).nonce === tx.nonce);
      if (same >= 0) {
        const o = chain.txs.get(chain.pending[same]);
        if (tx.maxFee * 10n < o.maxFee * 11n || tx.tip * 10n < o.tip * 11n) return { error: { code: -32000, message: 'replacement transaction underpriced' } };
        chain.pending.splice(same, 1);
      }
      chain.pending.push(hash);
      return { result: hash };
    }
    case 'eth_getTransactionReceipt': return { result: chain.receipts.get(params[0]) ?? null };
    case 'eth_getTransactionByHash': return { result: chain.pending.includes(params[0]) || chain.receipts.has(params[0]) ? { hash: params[0] } : null };
    default: return { error: { code: -32601, message: `no ${method} here` } };
  }
}
/** Mines what is pending, in nonce order, at the base fee: each with status 1, or 0 for those `revert` names; one priced under the base fee stays. */
const mine = (revert = () => false) => {
  const order = chain.pending.splice(0).sort((a, b) => (chain.txs.get(a).nonce < chain.txs.get(b).nonce ? -1 : 1));
  for (const [i, h] of order.entries()) {
    const tx = chain.txs.get(h);
    if (tx.maxFee < chain.baseFee || tx.nonce !== BigInt(chain.mined)) { chain.pending.push(...order.slice(i)); return; }
    const price = tx.maxFee < chain.baseFee + tx.tip ? tx.maxFee : chain.baseFee + tx.tip;
    const gasUsed = tx.data === '0x' ? 21_000n : 700_000n;
    chain.receipts.set(h, { status: revert(h) ? '0x0' : '0x1', blockNumber: q(++chain.mined), gasUsed: q(gasUsed), effectiveGasPrice: q(price) });
  }
};
const rpcServer = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const j = JSON.parse(body);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, ...answer(j.method, j.params) }));
  });
});
await new Promise((r) => rpcServer.listen(0, '127.0.0.1', r));
const RPC = `http://127.0.0.1:${rpcServer.address().port}`;

// ── the API and the sender ──
const { createMemDriver } = await import('../server/driver-mem.mjs');
const { createCacheStorage } = await import('../server/cache-mem.mjs');
globalThis.caches ??= createCacheStorage({ maxBytes: 8 * 1024 * 1024 });
const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
const workerModule = (await import('../worker/src/index.js')).default;
const { makePoolV2Relay, makeEthRpc } = await import('../fulfiller/pool-v2-relay.mjs');
const driver = createMemDriver();
const env = buildEnv(driver, { extra: { POOL_V2_RELAY_ENABLED: 'true', POOL_V2_RELAY_RPCS: JSON.stringify({ [CHAIN]: RPC }), PROXY_TRUST_KEY: 'test-proxy-key' } });
const server = createTacitServer({ workerModule, env, driver, ctxFactory: createCtxFactory() });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const API = `http://127.0.0.1:${server.address().port}`;
// the store as the sender sees it, counting the job records it reads
const kv = env.REGISTRY_KV;
let jobReads = 0;
const countedKv = { ...kv, get: (k, ty) => { if (String(k).startsWith(jobPrefix(CHAIN))) jobReads++; return kv.get(k, ty); }, put: (...a) => kv.put(...a), list: (...a) => kv.list(...a), delete: (...a) => kv.delete(...a) };
const priv = bytesToHex(secp.utils.randomPrivateKey());
const sender = makePoolV2Relay({
  kv: countedKv, chainId: CHAIN, contracts: { pool: POOL, escrow: ESCROW, swapRouter: ROUTER, gate: GATE }, venues: [VENUE],
  assets: { [ETH]: { weiPerUnit: String(UNIT) }, 5: { weiPerUnit: '333333333300' } }, priv, rpc: makeEthRpc([RPC]), secp, keccak256: keccak_256,
});
const relayer = sender.address;
await sender.tick();

let asker = 0;
const newIp = () => `198.51.100.${++asker % 250}`;
async function submit(data, { to = POOL, ip = newIp() } = {}) {
  const r = await fetch(`${API}/pool-v2/relay/submit`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-tacit-proxy-key': 'test-proxy-key', 'x-tacit-forwarded-ip': ip },
    body: JSON.stringify({ chainId: CHAIN, to, data }),
  });
  return { status: r.status, body: await r.json() };
}
const job = async (id) => kv.get(jobKey(CHAIN, id), 'json');

// a spend as the wallet would submit it (no proof: the chain here does not check one). `salt` changes the calldata, not the note.
let nfNext = 1000n;
const newNf = () => ++nfNext;
function spend({ fn = 'transact', nf = newNf(), asset = ETH, exit = 5_000n, recipient = PLAIN, fee = 1_000_000n, caller = ZERO, xd = exitData.none(), salt = 0 } = {}) {
  const proof = new Uint8Array(512); proof[511] = salt; // a bare proof starts with a coordinate's zero padding (a first byte 2 is the packet alone)
  return txCall(fn, {
    proof, root: 1n, asset, nf: [nf, 0n], out: [3n, 4n], recipient, exit, relayer, fee, caller,
    memo0: new Uint8Array(1152), memo1: new Uint8Array(1152), exitData: xd,
  });
}
const asked = (method) => chain.asked.filter((a) => a.method === method);
const lastSince = (mark, method) => chain.asked.slice(mark).filter((a) => a.method === method);

// ── relayer nonce after a reorg ──
// A spend the relayer sent lands, then its block is reorganised away and nothing mines it again (every node that held it dropped it). The job is
// `landed`, so nobody sends it again; but the relayer's kept nonce is one past it, so the next spend is signed one past the chain's count, behind a
// nonce nothing will ever fill: every later spend of the relayer waits behind the gap.
const reorgAway = (hash) => { chain.receipts.delete(hash); chain.txs.delete(hash); chain.mined -= 1; };
await t('after a landed spend is reorganised away, the next spend takes the chain\'s nonce, not one behind a gap', async () => {
  const a = await submit(spend({ salt: 1 }));
  assert.equal(a.status, 200, JSON.stringify(a.body));
  await sender.tick(); mine(); await sender.tick();
  const recA = await job(a.body.id);
  assert.equal(recA.state, 'landed');
  reorgAway(recA.txHash); // the chain's count is back where it was; the relayer's job says landed
  const b = await submit(spend({ salt: 2 }));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  await sender.tick();
  const recB = await job(b.body.id);
  assert.equal(recB.nonce, String(chain.mined), `signed at nonce ${recB.nonce} but the chain is at ${chain.mined}: it waits behind a nonce nothing fills`);
  mine(); await sender.tick();
  assert.equal((await job(b.body.id)).state, 'landed');
});

console.log(`${n} passed`);
rpcServer.close(); server.close();
process.exit(0);
