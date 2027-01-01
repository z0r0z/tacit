// Pool v2's relayer, what it checks before it pays for a spend: the real API (worker/src/index.js on the Node harness, an in-memory store) and
// the real sender (fulfiller/pool-v2-relay.mjs) against a chain answered here (a JSON-RPC server that records what it is asked and reverts,
// holds code or mines as each check says). No anvil, no proof.
//   node tests/pool-v2-relay-guard.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { secp, keccak_256, bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { txCall, exitData, word } from '../dapp/pool-v2/abi.js';
import { jobKey, jobPrefix, nfKey, heldKey, simGas, gasOf, limitOf, pricesOf, signFees, bumpFees, checkSubmit, quoteOf, fnsOf, revertReason, DEFAULT_GAS, ETH_ASSET } from '../worker/src/pool-v2-relay.js';
import { ASSET } from '../dapp/pool-v2/model.js';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log(`ok - ${name}`); };
const GWEI = 10n ** 9n, UNIT = 10n ** 10n;
const CHAIN = '31337';
const ETH = ASSET.ETH;
assert.equal(ETH_ASSET, String(ETH), "the relayer's ETH asset is the wallet's"); // two copies of v1's tETH id: the worker's decimal string, the dapp's bigint
const POOL = '0x' + '70'.repeat(20), ESCROW = '0x' + '71'.repeat(20), ROUTER = '0x' + '72'.repeat(20);
const VENUE = '0x' + '73'.repeat(20), OTHER_VENUE = '0x' + '74'.repeat(20), GATE = '0x' + '75'.repeat(20), ADAPTER = '0x' + '76'.repeat(20);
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
  kv: countedKv, chainId: CHAIN, contracts: { pool: POOL, escrow: ESCROW, swapRouter: ROUTER, gate: GATE, adapter: ADAPTER }, venues: [VENUE],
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
  assert.equal(call.params[0].maxFeePerGas, q(info.maxFeeWei));
  assert.equal(call.params[0].maxPriorityFeePerGas, q(info.tip));
  assert.equal(call.params[0].gas, q(simGas(info, 'pool', 2)));
  assert.equal(BigInt(info.maxFeeWei), 3n * GWEI);
});

await t('the sender estimates at those fees, then runs the call as it will sign it (fees and gas limit) and sends it', async () => {
  const info = sender.terms();
  const mark = chain.asked.length;
  await sender.tick();
  const [est] = lastSince(mark, 'eth_estimateGas'), [call] = lastSince(mark, 'eth_call');
  assert.equal(est.params[0].maxFeePerGas, q(info.maxFeeWei));
  assert.equal(est.params[0].maxPriorityFeePerGas, q(info.tip));
  assert.equal(est.params[0].gas, undefined);
  assert.equal(call.params[0].gas, q((chain.estimate * 12_000n + 9_999n) / 10_000n));
  assert.equal(call.params[0].maxFeePerGas, q(info.maxFeeWei)); // its fee's budget (0.01 ETH over 1.08M gas) is above 2b + t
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

await t('a relayer set for an older pool, whose ETH is another asset id (info.ethAsset), reads that asset\'s exits to contracts for code, and not the default id\'s', async () => {
  const base = sender.terms();
  const older = { ...base, ethAsset: '1', assets: { ...base.assets, 1: base.assets[String(ETH)] } };
  const body = (data) => ({ chainId: CHAIN, to: POOL, data });
  assert.deepEqual(checkSubmit(older, body(spend({ asset: 1n, recipient: CONTRACT }))).plain, [CONTRACT]);
  assert.deepEqual(checkSubmit(older, body(spend({ asset: ETH, recipient: CONTRACT }))).plain, []);
  assert.deepEqual(checkSubmit({ ...base, assets: older.assets }, body(spend({ asset: 1n, recipient: CONTRACT }))).plain, []); // the default is unchanged
  assert.equal(sender.terms().ethAsset, ETH_ASSET); // and the sender publishes the id the check uses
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
  await kv.put(jobKey(CHAIN, racedId), JSON.stringify({ id: racedId, chainId: CHAIN, kind: 'pool', to: POOL, data: racedData.toLowerCase(), nfs: [String(nf)], fee: '1000000', asset: String(ETH), state: 'queued', at: Date.now() }));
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

await t('a cross-out to the bridge gate: its own function, the gate named as recipient and caller, and a destination in the canonical 32 bytes', async () => {
  const dest = exitData.crossOut('0x' + '5d'.repeat(32));
  const out = (over = {}, salt = 20) => spend({ fn: 'crossOut', recipient: GATE, caller: GATE, xd: dest, salt, ...over });
  const ok = await submit(out(), { to: GATE });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const elsewhere = await submit(out({ recipient: PLAIN }, 21), { to: GATE });
  assert.equal(elsewhere.status, 400); assert.match(elsewhere.body.error, /recipient and caller/);
  const otherCaller = await submit(out({ caller: ZERO }, 22), { to: GATE });
  assert.equal(otherCaller.status, 400); assert.match(otherCaller.body.error, /recipient and caller/);
  const wrongFn = await submit(spend({ fn: 'transact', recipient: GATE, caller: GATE, xd: dest, salt: 23 }), { to: GATE });
  assert.equal(wrongFn.status, 400); assert.match(wrongFn.body.error, /a gate takes crossOut/);
  assert.throws(() => exitData.crossOut(0n), /non-zero/);
  assert.equal(exitData.crossOut('0x' + '5d'.repeat(32)).length, 32);
  await sender.tick(); mine(); await sender.tick();
});

await t("a txBTC exit through the adapter: redeemToBitcoin (or the first adapter's redeem), the adapter named as recipient and caller, the fee in txBTC", async () => {
  const info = sender.terms();
  const TXBTC = ASSET.TXBTC;
  // the lock, the key the gate records for it (a hash: the wallet makes it), no signature (a kind 2 gate reads none)
  const xd = exitData.taxisRedeem({ nftId: 7n, K: BigInt('0x' + '6b'.repeat(32)), expiry: (1n << 64n) - 1n, rx: 0n, s: 0n });
  assert.equal(xd.length, 160);
  // quoted in txBTC, for the adapter: the table prices it over the same spend at the pool
  const quote = quoteOf(info, { to: ADAPTER, asset: TXBTC, outs: 2 });
  const fee = BigInt(quote.fee);
  assert.ok(fee > BigInt(quoteOf(info, { to: POOL, asset: TXBTC, outs: 2 }).fee), 'the exit is priced over a pool spend');
  assert.equal(DEFAULT_GAS.adapter, 800_000);
  assert.equal(gasOf(info, 'adapter', 0) - gasOf(info, 'pool', 0), 250_000);
  assert.deepEqual(fnsOf('adapter'), ['redeemToBitcoin', 'redeem']);
  const out = (over = {}, salt = 30) => spend({ fn: 'redeemToBitcoin', asset: TXBTC, exit: 1_000_000n, recipient: ADAPTER, caller: ADAPTER, fee, xd, salt, ...over });
  const ok = await submit(out(), { to: ADAPTER });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await job(ok.body.id)).kind, 'adapter');
  const first = await submit(out({ fn: 'redeem' }, 31), { to: ADAPTER });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const elsewhere = await submit(out({ recipient: PLAIN }, 32), { to: ADAPTER });
  assert.equal(elsewhere.status, 400); assert.match(elsewhere.body.error, /recipient and caller/);
  const otherCaller = await submit(out({ caller: ZERO }, 33), { to: ADAPTER });
  assert.equal(otherCaller.status, 400); assert.match(otherCaller.body.error, /recipient and caller/);
  for (const [fn, salt] of [['transact', 34], ['crossOut', 35], ['lock', 36]]) {
    const wrongFn = await submit(out({ fn }, salt), { to: ADAPTER });
    assert.equal(wrongFn.status, 400); assert.match(wrongFn.body.error, /a adapter takes redeemToBitcoin or redeem/);
  }
  // the exit's function is no other contract's
  const atPool = await submit(out({ recipient: PLAIN, caller: ZERO }, 37), { to: POOL });
  assert.equal(atPool.status, 400); assert.match(atPool.body.error, /a pool takes transact/);
  // a fee under what the adapter's gas costs is refused with the fee it needs
  const cheap = await submit(out({ fee: 1n }, 38), { to: ADAPTER });
  assert.equal(cheap.status, 402); assert.ok(BigInt(cheap.body.needFee) > 1n);
  // an exit that would revert now is refused and not kept
  const early = out({}, 39);
  chain.reverts.add(early.toLowerCase());
  const refused = await submit(early, { to: ADAPTER });
  assert.ok(refused.status >= 400, JSON.stringify(refused.body));
  chain.reverts.delete(early.toLowerCase());
  // the adapter's and the gate's errors are named for the wallet
  const sel = (e) => '0x' + bytesToHex(keccak_256(new TextEncoder().encode(e))).slice(0, 8);
  for (const e of ['NotRedeemed', 'NotEscrowed', 'WrongExit', 'WrongClass', 'NotForThisAdapter', 'WrongBurn', 'InvalidOpening']) assert.equal(revertReason({ data: sel(e + '()') }), e);
  // and the bridge gate's, for a cross-out
  for (const e of ['NotForThisGate', 'LaneStale', 'ZeroUnits', 'BadDestination']) assert.equal(revertReason({ data: sel(e + '()') }), e);
  await sender.tick(); mine(); await sender.tick();
  assert.equal((await job(ok.body.id)).state, 'landed');
  assert.equal((await job(first.body.id)).state, 'landed');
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
  await kv.put(jobKey(CHAIN, id), JSON.stringify({ id, chainId: CHAIN, kind: 'pool', to: POOL, data: data.toLowerCase(), nfs: [], fee: '1000000', asset: String(ETH), state: 'queued', at: Date.now() }));
  jobReads = 0;
  await sender.tick();
  assert.equal(jobReads, 1);
  assert.equal((await job(id)).state, 'sent');
  mine(); await sender.tick();
});

await t('ready only while the relayer can pay for a pool spend at its price', async () => {
  const info = sender.terms();
  chain.balance = BigInt(simGas(info, 'pool', 2)) * BigInt(info.maxFeeWei) - 1n;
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
  assert.equal(sender.terms().maxFeeWei, String(2n * chain.baseFee + 2n * GWEI));
  chain.baseFee = 300n * GWEI;
  await sender.tick();
  assert.equal(sender.terms().ready, false);
  assert.equal((await submit(spend())).status, 503);
  chain.baseFee = GWEI; chain.tip = GWEI;
  await sender.tick();
  assert.equal(sender.terms().ready, true);
});

// ── fees by shape, and what the chain can take ──
// (asked through the private route's addresses, each its own: the direct share was used up above)
const submitS = (data, o = {}) => submit(data, { ip: `fd00:${(++asker).toString(16)}:1:1::1`, ...o });
await t('a quote prices the spend\'s shape (fewer notes out, a lower fee), and the API checks a spend against its own shape', async () => {
  const info = sender.terms();
  const ask = async (body) => {
    const r = await fetch(`${API}/pool-v2/relay/quote`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chainId: CHAIN, to: POOL, asset: String(ETH), ...body }) });
    return { status: r.status, body: await r.json() };
  };
  const [q0, q1, q2, qd, bad] = await Promise.all([ask({ outs: 0 }), ask({ outs: 1 }), ask({ outs: 2 }), ask({}), ask({ outs: 3 })]);
  // the table's gas for the shape, its gas limit (x 1.2), at the quote's price (b x 1.125^3 + t) with the 25 % margin, rounded up
  const want = (k) => (limitOf(gasOf(info, 'pool', k)) * BigInt(info.gasPriceWei) * 12_500n + UNIT * 10_000n - 1n) / (UNIT * 10_000n);
  assert.equal(BigInt(info.gasPriceWei), (GWEI * 729n + 511n) / 512n + GWEI);
  for (const [k, r] of [[0, q0], [1, q1], [2, q2]]) {
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fee, String(want(k)));
    assert.deepEqual(r.body.fees, [0, 1, 2].map((o) => String(want(o))));
  }
  assert.equal(qd.body.fee, q2.body.fee, 'a quote that names no shape is priced for two notes out');
  assert.ok(BigInt(q0.body.fee) < BigInt(q1.body.fee) && BigInt(q1.body.fee) < BigInt(q2.body.fee));
  assert.equal(bad.status, 400);
  // a spend with no notes out is taken at the no-notes quote; a two-note spend at that fee is refused (402) with what it needs
  const noOut = txCall('transact', {
    proof: new Uint8Array(512), root: 1n, asset: ETH, nf: [newNf(), 0n], out: [0n, 0n], recipient: PLAIN, exit: 5_000n, relayer,
    fee: BigInt(q0.body.fee), caller: ZERO, memo0: new Uint8Array(), memo1: new Uint8Array(), exitData: exitData.none(),
  });
  const r0 = await submitS(noOut);
  assert.equal(r0.status, 200, JSON.stringify(r0.body));
  const two = await submitS(spend({ fee: BigInt(q0.body.fee) }));
  assert.equal(two.status, 402);
  assert.ok(BigInt(two.body.needFee) < BigInt(q2.body.fee));
  await sender.tick(); mine(); await sender.tick();
});

await t('a spend is signed at most at its fee over its gas limit: the most the chain can take for it is its fee', async () => {
  const info = sender.terms();
  // the least the API takes for a two-note spend: the table's gas limit at the price a fee must pay when sent (b x 1.125^2 + t)
  const least = (limitOf(gasOf(info, 'pool', 2)) * BigInt(info.needPriceWei) + UNIT - 1n) / UNIT;
  assert.equal((await submitS(spend({ fee: least - 1n }))).status, 402);
  const r = await submitS(spend({ fee: least }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await sender.tick();
  const rec = await job(r.body.id);
  const tx = chain.txs.get(rec.txHash), limit = limitOf(chain.estimate);
  assert.equal(tx.gas, limit);
  assert.equal(tx.maxFee, (least * UNIT) / limit, 'its budget, under 2b + t');
  assert.ok(tx.maxFee < BigInt(info.maxFeeWei));
  assert.ok(tx.gas * tx.maxFee <= least * UNIT, 'gas limit x fee cap: within the fee');
  assert.ok(tx.maxFee >= BigInt(info.needPriceWei), 'and it gets in after two full blocks of rise');
  mine(); await sender.tick();
  const rc = chain.receipts.get(rec.txHash);
  assert.ok(BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice) <= least * UNIT);
  assert.equal((await job(r.body.id)).state, 'landed');
});

await t('for any base fee, tip, estimate and fee the checks take: the first fees and every replacement stay within the fee', async () => {
  let seed = 7n;
  const rnd = (m) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n); return (seed >> 11n) % m; };
  const base = sender.terms();
  let replaced = 0, cancelled = 0;
  for (let i = 0; i < 400; i++) {
    const b = 1n + rnd(300n * GWEI), tipNow = rnd(3n * GWEI), p = pricesOf(b, tipNow);
    const info = { ...base, gasPriceWei: String(p.gasPriceWei), needPriceWei: String(p.needPriceWei), maxFeeWei: String(p.maxFeeWei), baseFee: String(b), tip: String(tipNow) };
    const asset = i % 2 ? 5n : ETH, per = BigInt(info.assets[String(asset)].weiPerUnit);
    const limit = limitOf(300_000n + rnd(1_500_000n));
    const fee = (limit * p.needPriceWei + per - 1n) / per + rnd(2_000_000n);
    const job = checkSubmit(info, { chainId: CHAIN, to: POOL, data: spend({ fee, asset, recipient: asset === 5n ? PLAIN : PLAIN }) }, { gasLimit: limit });
    const f = signFees(info, job.budgetWei);
    assert.ok(limit * f.maxFeePerGas <= fee * per, `first fees within the fee (case ${i})`);
    assert.ok(f.maxFeePerGas >= p.needPriceWei && f.maxPriorityFeePerGas <= f.maxFeePerGas);
    let last = f;
    for (let k = 0; k < 6; k++) {
      const b2 = 1n + rnd(600n * GWEI), t2 = rnd(3n * GWEI);
      const next = bumpFees({ maxFee: last.maxFeePerGas, lastTip: last.maxPriorityFeePerGas, baseFee: b2, tip: t2, budget: job.budgetWei });
      if (!next) continue;
      const v = next.replace ?? next.cancel;
      assert.ok(v.maxFeePerGas * 10n >= last.maxFeePerGas * 11n && v.maxPriorityFeePerGas * 10n >= last.maxPriorityFeePerGas * 11n, 'a tenth over the last');
      assert.ok(v.maxPriorityFeePerGas <= v.maxFeePerGas && v.maxFeePerGas > b2);
      if (next.cancel) { cancelled++; break; }
      assert.ok(limit * v.maxFeePerGas <= fee * per, `a replacement within the fee (case ${i})`);
      replaced++;
      last = v;
    }
  }
  assert.ok(replaced > 50 && cancelled > 50, `both paths taken (${replaced} replaced, ${cancelled} cancelled)`);
});

// a sender on a clock of the test's own, for waits of minutes
let clock = Date.now();
const sender2 = makePoolV2Relay({
  kv: countedKv, chainId: CHAIN, contracts: { pool: POOL, escrow: ESCROW, swapRouter: ROUTER }, venues: [VENUE],
  assets: { [ETH]: { weiPerUnit: String(UNIT) }, 5: { weiPerUnit: '333333333300' } }, priv, rpc: makeEthRpc([RPC]), secp, keccak256: keccak_256, now: () => clock,
});

await t('a sent spend the base fee outgrew is replaced at its nonce, within its fee, and the replacement lands', async () => {
  chain.baseFee = GWEI; chain.tip = GWEI;
  await sender2.tick();
  const r = await submitS(spend({ fee: 1_000_000n })); // 0.01 ETH over a 1.08M gas limit: a budget of 9.26 gwei per gas
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await sender2.tick();
  const first = await job(r.body.id);
  assert.equal(first.state, 'sent');
  const tx0 = chain.txs.get(first.txHash);
  assert.equal(tx0.maxFee, 3n * GWEI);
  chain.baseFee = (7n * GWEI) / 2n; // past its fee cap: it cannot be mined
  mine();
  assert.ok(!chain.receipts.has(first.txHash));
  await sender2.tick();
  assert.equal((await job(r.body.id)).hashes.length, 1, 'not yet waited STUCK_MS: sent again as it is');
  clock += 4 * 60e3;
  await sender2.tick();
  const rec = await job(r.body.id);
  assert.equal(rec.hashes.length, 2);
  const tx1 = chain.txs.get(rec.txHash);
  assert.equal(tx1.nonce, tx0.nonce);
  assert.equal(tx1.tip, (GWEI * 9n) / 8n);
  assert.equal(tx1.maxFee, 2n * chain.baseFee + tx1.tip);
  assert.ok(tx1.gas * tx1.maxFee <= 1_000_000n * UNIT);
  mine();
  await sender2.tick();
  const done = await job(r.body.id);
  assert.equal(done.state, 'landed'); assert.equal(done.txHash, rec.txHash);
  chain.baseFee = GWEI;
  await sender2.tick();
});

await t('one whose fee allows no replacement holds back new spends, and after 10 minutes is cancelled: the wallet quotes again', async () => {
  const info = sender2.terms();
  const least = (limitOf(gasOf(info, 'pool', 2)) * BigInt(info.needPriceWei) + UNIT - 1n) / UNIT;
  const nf = newNf();
  const r = await submitS(spend({ fee: least, nf }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await sender2.tick();
  const first = await job(r.body.id);
  const tx0 = chain.txs.get(first.txHash);
  chain.baseFee = 3n * GWEI; // over its cap (about 2.52 gwei), and its budget allows no eighth more
  const other = await submitS(spend());
  assert.equal(other.status, 200, JSON.stringify(other.body));
  clock += 4 * 60e3;
  await sender2.tick();
  assert.equal((await job(r.body.id)).hashes.length, 1, 'no replacement fits its fee');
  assert.equal((await job(other.body.id)).state, 'queued', 'a new spend waits while one is priced under the base fee');
  clock += 7 * 60e3;
  await sender2.tick();
  const rec = await job(r.body.id);
  assert.ok(rec.cancel, 'cancelled');
  const c = chain.txs.get(rec.cancel.txHash);
  assert.equal(c.nonce, tx0.nonce); assert.equal(c.to, relayer.toLowerCase()); assert.equal(c.value, 0n); assert.equal(c.gas, 21_000n); assert.equal(c.data, '0x');
  mine();
  await sender2.tick();
  const done = await job(r.body.id);
  assert.equal(done.state, 'refused'); assert.match(done.error, /cancelled: the gas price rose/);
  assert.equal(await kv.get(nfKey(CHAIN, nf)), null, 'its note is free: the wallet proves again');
  chain.baseFee = GWEI;
  mine(); await sender2.tick(); mine(); await sender2.tick();
  assert.equal((await job(other.body.id)).state, 'landed', 'the spend held back went out after');
});

await t('a stuck spend that would now fail (its ETH recipient has code) is cancelled at once, not replaced', async () => {
  const late = '0x' + 'e1'.repeat(20);
  const r = await submitS(spend({ recipient: late }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await sender2.tick();
  chain.baseFee = 4n * GWEI;
  chain.code.set(late, '0x6080');
  clock += 4 * 60e3;
  await sender2.tick();
  const rec = await job(r.body.id);
  assert.ok(rec.cancel); assert.match(rec.cancel.why, /without code/);
  assert.equal(rec.hashes.length, 2);
  chain.code.delete(late);
  mine(); await sender2.tick();
  assert.equal((await job(r.body.id)).state, 'refused');
  chain.baseFee = GWEI;
  await sender2.tick();
});

server.close(); rpcServer.close();
console.log(`pool-v2 relay guard: ${n} checks passed`);
process.exit(0);
