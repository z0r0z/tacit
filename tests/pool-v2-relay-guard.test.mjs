// Pool v2's relayer, what it checks before it pays for a spend: the real API (worker/src/index.js on the Node harness, an in-memory store) and
// the real sender (fulfiller/pool-v2-relay.mjs) against a chain answered here (a JSON-RPC server that records what it is asked and reverts,
// holds code or mines as each check says). No anvil, no proof.
//   node tests/pool-v2-relay-guard.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { secp, keccak_256, bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { txCall, exitData, word } from '../dapp/pool-v2/abi.js';
import { jobKey, jobPrefix, nfKey, heldKey, simGas, DEFAULT_GAS } from '../worker/src/pool-v2-relay.js';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log(`ok - ${name}`); };
const GWEI = 10n ** 9n, UNIT = 10n ** 10n;
const CHAIN = '31337';
const POOL = '0x' + '70'.repeat(20), ESCROW = '0x' + '71'.repeat(20), ROUTER = '0x' + '72'.repeat(20);
const VENUE = '0x' + '73'.repeat(20), OTHER_VENUE = '0x' + '74'.repeat(20);
const PLAIN = '0x' + 'ab'.repeat(20), CONTRACT = '0x' + 'cd'.repeat(20);
const ZERO = '0x' + '00'.repeat(20);
const q = (x) => '0x' + BigInt(x).toString(16);

// ── the chain ──
const chain = {
  baseFee: GWEI, tip: GWEI, balance: 10n ** 19n, code: new Map([[CONTRACT, '0x6080']]), reverts: new Set(), // calldata that reverts
  asked: [], pending: [], mined: 0, receipts: new Map(), refuseSends: false, estimate: 900_000n,
};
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
      if (!chain.pending.includes(hash) && !chain.receipts.has(hash)) chain.pending.push(hash);
      return { result: hash };
    }
    case 'eth_getTransactionReceipt': return { result: chain.receipts.get(params[0]) ?? null };
    case 'eth_getTransactionByHash': return { result: chain.pending.includes(params[0]) || chain.receipts.has(params[0]) ? { hash: params[0] } : null };
    default: return { error: { code: -32601, message: `no ${method} here` } };
  }
}
/** Mines what is pending: each with status 1, or 0 for those `revert` names. */
const mine = (revert = () => false) => {
  for (const h of chain.pending.splice(0)) chain.receipts.set(h, { status: revert(h) ? '0x0' : '0x1', blockNumber: q(++chain.mined), gasUsed: q(700_000) });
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
  kv: countedKv, chainId: CHAIN, contracts: { pool: POOL, escrow: ESCROW, swapRouter: ROUTER }, venues: [VENUE],
  assets: { 1: { weiPerUnit: String(UNIT) }, 5: { weiPerUnit: '333333333300' } }, priv, rpc: makeEthRpc([RPC]), secp, keccak256: keccak_256,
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
function spend({ fn = 'transact', nf = newNf(), asset = 1n, exit = 5_000n, recipient = PLAIN, fee = 1_000_000n, caller = ZERO, xd = exitData.none(), salt = 0 } = {}) {
  const proof = new Uint8Array(512); proof[0] = salt;
  return txCall(fn, {
    proof, root: 1n, asset, nf: [nf, 0n], out: [3n, 4n], recipient, exit, relayer, fee, caller,
    memo0: new Uint8Array(1152), memo1: new Uint8Array(1152), exitData: xd,
  });
}
const asked = (method) => chain.asked.filter((a) => a.method === method);
const lastSince = (mark, method) => chain.asked.slice(mark).filter((a) => a.method === method);

await t('the API simulates a spend from the relayer at the fees it signs with (a call with none runs at a gas price of 0)', async () => {
  const info = sender.terms();
  const mark = chain.asked.length;
  const r = await submit(spend());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state, 'queued');
  const [call] = lastSince(mark, 'eth_call');
  assert.equal(call.params[0].from, relayer);
  assert.equal(call.params[0].maxFeePerGas, q(info.gasPriceWei));
  assert.equal(call.params[0].maxPriorityFeePerGas, q(info.tip));
  assert.equal(call.params[0].gas, q(simGas(info, 'pool')));
  assert.equal(BigInt(info.gasPriceWei), 3n * GWEI);
});

await t('the sender estimates at those fees, then runs the call as it will sign it (fees and gas limit) and sends it', async () => {
  const info = sender.terms();
  const mark = chain.asked.length;
  await sender.tick();
  const [est] = lastSince(mark, 'eth_estimateGas'), [call] = lastSince(mark, 'eth_call');
  assert.equal(est.params[0].maxFeePerGas, q(info.gasPriceWei));
  assert.equal(est.params[0].maxPriorityFeePerGas, q(info.tip));
  assert.equal(est.params[0].gas, undefined);
  assert.equal(call.params[0].gas, q((chain.estimate * 12_000n + 9_999n) / 10_000n));
  assert.equal(call.params[0].maxFeePerGas, q(info.gasPriceWei));
  assert.equal(lastSince(mark, 'eth_sendRawTransaction').length, 1);
  mine();
  await sender.tick();
});

await t('an ETH exit to an account with code is refused before it is kept; to a plain account, or to the relayer\'s own contracts, it is not', async () => {
  let mark = chain.asked.length;
  const r = await submit(spend({ recipient: CONTRACT }));
  assert.equal(r.status, 400); assert.match(r.body.error, /without code/);
  assert.equal(lastSince(mark, 'eth_call').length, 0);
  assert.deepEqual(lastSince(mark, 'eth_getCode').map((a) => a.params[0]), [CONTRACT]);
  // the escrow is the relayer's own: no code read (the simulation is the check)
  mark = chain.asked.length;
  assert.equal((await submit(spend({ recipient: ESCROW }))).status, 200);
  assert.equal(lastSince(mark, 'eth_getCode').length, 0);
  // a txBTC exit (a token transfer runs no code of the recipient's) and a spend with no exit are not read for code
  mark = chain.asked.length;
  assert.equal((await submit(spend({ asset: 5n, recipient: CONTRACT, fee: 20_000n }))).status, 200);
  assert.equal((await submit(spend({ exit: 0n, recipient: CONTRACT }))).status, 200);
  assert.equal(lastSince(mark, 'eth_getCode').length, 0);
  await sender.tick(); mine(); await sender.tick();
});

await t('code that appears after the API kept a spend: the sender reads the recipient again right before signing and refuses it', async () => {
  const late = '0x' + 'ee'.repeat(20), nf = newNf();
  const r = await submit(spend({ recipient: late, nf }));
  assert.equal(r.status, 200);
  chain.code.set(late, '0xef0100' + '11'.repeat(20)); // an account that now delegates to code
  const sends = asked('eth_sendRawTransaction').length;
  await sender.tick();
  const rec = await job(r.body.id);
  assert.equal(rec.state, 'refused'); assert.match(rec.error, /without code/);
  assert.equal(asked('eth_sendRawTransaction').length, sends);
  assert.equal(await kv.get(nfKey(CHAIN, nf)), null); // freed: refused before anything was paid
  chain.code.delete(late);
});

await t('a spend the chain reverts: its note is refused after, by the API and by the sender, and the same calldata is not queued again', async () => {
  const nf = newNf(), data = spend({ nf });
  const r = await submit(data);
  assert.equal(r.status, 200);
  // a spend of the same note that raced in before the first settled (kept by hand: the API takes one at a time)
  const racedData = spend({ nf, salt: 2 }), racedId = '0x' + bytesToHex(keccak_256(hexToBytes(racedData.slice(2))));
  await sender.tick();
  const sentRec = await job(r.body.id);
  assert.equal(sentRec.state, 'sent');
  await kv.put(jobKey(CHAIN, racedId), JSON.stringify({ id: racedId, chainId: CHAIN, kind: 'pool', to: POOL, data: racedData.toLowerCase(), nfs: [String(nf)], fee: '1000000', asset: '1', state: 'queued', at: Date.now() }));
  mine((h) => h === sentRec.txHash);
  const sends = asked('eth_sendRawTransaction').length;
  await sender.tick();
  const rec = await job(r.body.id);
  assert.equal(rec.state, 'failed'); assert.equal(rec.reverted, true);
  assert.equal(await kv.get(heldKey(CHAIN, nf)), r.body.id);
  const raced = await job(racedId);
  assert.equal(raced.state, 'refused'); assert.match(raced.error, /failed on chain/);
  assert.equal(asked('eth_sendRawTransaction').length, sends);
  // proved again (new calldata, same note): refused by the API before any chain read
  const mark = chain.asked.length;
  const again = await submit(spend({ nf, salt: 3 }));
  assert.equal(again.status, 409); assert.match(again.body.error, /failed on chain/);
  assert.equal(chain.asked.length, mark);
  // the same calldata again: its status, not a new job
  const same = await submit(data);
  assert.equal(same.status, 200); assert.equal(same.body.state, 'failed');
});

await t('a spend the node never takes is given up and its note freed (nothing was paid)', async () => {
  const nf = newNf();
  const r = await submit(spend({ nf }));
  assert.equal(r.status, 200);
  chain.refuseSends = true;
  for (let i = 0; i < 5; i++) await sender.tick();
  chain.refuseSends = false;
  const rec = await job(r.body.id);
  assert.equal(rec.state, 'failed'); assert.ok(!rec.reverted); assert.match(rec.error, /would not take it/);
  assert.equal(await kv.get(heldKey(CHAIN, nf)), null);
  assert.equal((await submit(spend({ nf, salt: 4 }))).status, 200);
  await sender.tick(); mine(); await sender.tick();
});

await t('a swap through the router goes only to a venue the relayer lists', async () => {
  // SwapShieldRouter exitData: abi.encode(uint8(1), Swap(venue, venueCall, assetOut, minOut, deadline, innerOut, memoOut))
  const swap = (venue) => hexToBytes(word(1) + word(64) + word(BigInt(venue)) + word(224) + word(5) + word(1) + word(2_000_000_000) + word(9) + word(288)
    + word(4) + 'deadbeef'.padEnd(64, '0') + word(0));
  const via = (venue, salt) => spend({ fn: 'run', recipient: ROUTER, caller: ROUTER, xd: swap(venue), salt });
  const ok = await submit(via(VENUE, 5), { to: ROUTER });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const no = await submit(via(OTHER_VENUE, 6), { to: ROUTER });
  assert.equal(no.status, 400); assert.match(no.body.error, /venues it lists/);
  await sender.tick(); mine(); await sender.tick();
});

await t('a request the checks refuse does not draw on the allowance all askers share', async () => {
  // 200 malformed or misdirected submissions from 20 askers (each within its own allowance of 10)
  const bad = spend().replace(relayer.slice(2).toLowerCase(), 'ff'.repeat(20));
  for (let i = 0; i < 20; i++) {
    const ip = newIp();
    for (let j = 0; j < 10; j++) assert.equal((await submit(j % 2 ? bad : '0x1234', { ip })).status, 400);
  }
  const r = await submit(spend());
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

await t('an asker whose spends keep failing their simulation is turned away before drawing on it; other askers are not', async () => {
  const ip = newIp();
  for (let i = 0; i < 3; i++) {
    const data = spend({ salt: 10 + i }); chain.reverts.add(data.toLowerCase());
    const r = await submit(data, { ip });
    assert.equal(r.status, 400); assert.match(r.body.error, /would fail: InvalidProof/);
  }
  const mark = chain.asked.length;
  const fourth = await submit(spend({ salt: 20 }), { ip });
  assert.equal(fourth.status, 429); assert.match(fourth.body.error, /too many failed/); assert.ok(fourth.body.retryAfter > 0);
  assert.equal(chain.asked.length, mark);
  assert.equal((await submit(spend({ salt: 21 }))).status, 200);
});

await t('askers through the private route have their own share: a crowd asking directly cannot use it up', async () => {
  // 25 direct askers, 3 failing spends each: the direct share (60, one more every 2 s) runs out
  let busy = 0;
  for (let i = 0; i < 25 && !busy; i++) {
    const ip = newIp();
    for (let j = 0; j < 3; j++) {
      const data = spend({ salt: 30 + j, nf: newNf() }); chain.reverts.add(data.toLowerCase());
      const r = await submit(data, { ip });
      if (r.status === 429) { assert.match(r.body.error, /busy/); busy++; break; }
    }
  }
  assert.ok(busy, 'the direct share ran out');
  // the private route's askers are counted under fd00:… addresses (server/sealed-api.mjs, senderAddress)
  const r = await submit(spend(), { ip: 'fd00:1a2b:3c4d:5e6f::1' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await sender.tick(); mine(); await sender.tick();
});

await t('the sender reads only open job records (a settled one is skipped by its metadata; one kept without it is read)', async () => {
  const settled = (await kv.list({ prefix: jobPrefix(CHAIN) })).keys;
  assert.ok(settled.length >= 10);
  assert.ok(settled.every((k) => k.metadata?.state));
  jobReads = 0;
  await sender.tick();
  assert.equal(jobReads, 0);
  // an old record without metadata is still read, and an open one is sent
  const data = spend();
  const id = '0x' + bytesToHex(keccak_256(hexToBytes(data.slice(2))));
  await kv.put(jobKey(CHAIN, id), JSON.stringify({ id, chainId: CHAIN, kind: 'pool', to: POOL, data: data.toLowerCase(), nfs: [], fee: '1000000', asset: '1', state: 'queued', at: Date.now() }));
  jobReads = 0;
  await sender.tick();
  assert.equal(jobReads, 1);
  assert.equal((await job(id)).state, 'sent');
  mine(); await sender.tick();
});

await t('ready only while the relayer can pay for a pool spend at its price', async () => {
  const info = sender.terms();
  chain.balance = BigInt(DEFAULT_GAS.pool) * BigInt(info.gasPriceWei) - 1n;
  await sender.tick();
  assert.equal(sender.terms().ready, false);
  const r = await submit(spend());
  assert.equal(r.status, 503);
  chain.balance = 10n ** 19n;
  await sender.tick();
  assert.equal(sender.terms().ready, true);
});

await t('the tip a quote is priced with is capped at 2 gwei, and past 500 gwei in all the relayer quotes nothing', async () => {
  chain.tip = 50n * GWEI;
  await sender.tick();
  assert.equal(sender.terms().tip, String(2n * GWEI));
  assert.equal(sender.terms().gasPriceWei, String(2n * chain.baseFee + 2n * GWEI));
  chain.baseFee = 300n * GWEI;
  await sender.tick();
  assert.equal(sender.terms().ready, false);
  assert.equal((await submit(spend())).status, 503);
  chain.baseFee = GWEI; chain.tip = GWEI;
  await sender.tick();
  assert.equal(sender.terms().ready, true);
});

server.close(); rpcServer.close();
console.log(`pool-v2 relay guard: ${n} checks passed`);
process.exit(0);
