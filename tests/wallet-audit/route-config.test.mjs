// What leaves the browser, and where to. The relayer's API is reached through the private route (dapp/private-route.js apiFetch, set as
// globalThis.__tacitRelayFetch by the page), so the relayer sees a forwarder and not the person; relay.js sends nothing without it.
//   - the route carries one host. A relay API on any other host would be fetched as it is, in the open: relay.js asks the route's fetch
//     what it carries, and sends nothing to a relay it does not (one on this machine, a local test stack, apart);
//   - a config kept in localStorage stands for a test network or a node on this machine only, and an override that stands is marked;
//   - the deposit counter's name in localStorage says nothing of the wallet;
//   - the txBTC exit reads the lock it redeems (its record and its statement): those two name the lock, which the redemption names on
//     chain, so they go by the route or not at all (card.js namesOwn);
//   - still so: with no keeper for the chain, chain reads go straight to the public node (the Sepolia preview).
//   node tests/wallet-audit/route-config.test.mjs
import assert from 'node:assert/strict';
import { fakeChain, stubProve, stubRelay, RELAYER, ETH, w32, t, done } from './harness.mjs';

const calls = [];
let asked = 0, chainForRpc = null;
globalThis.confirm = () => { asked++; return false; }; // the person says no to "send it to the relay directly?"
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method || 'GET', body: typeof init.body === 'string' ? init.body : '' });
  let j = { relayer: RELAYER, fee: '10', fees: ['10', '10', '10'], until: Date.now() + 60e3, id: '0x01', state: 'landed' };
  if (/"jsonrpc"/.test(init.body || '')) { const q = JSON.parse(init.body); j = { jsonrpc: '2.0', id: q.id, result: await chainForRpc.rpc(q.method, q.params) }; }
  return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
};
const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };

const { apiFetch, rpcFetch, ROUTE, RPC_OWN_DOWN } = await import('../../dapp/private-route.js');
const { makeRelay } = await import('../../dapp/pool-v2/relay.js');
const { makeRpc } = await import('../../dapp/pool-v2/scan.js');
const { poolKeys } = await import('../../dapp/pool-v2/keys.js');
const { createPoolV2Wallet, checkQuote } = await import('../../dapp/pool-v2/wallet.js');
const { deploymentConfig, pinProblems, POOL_V2_CHAIN, POOL_V2_DEPLOYMENTS } = await import('../../dapp/pool-v2/deployments.js');
const { poolV2Config, namesOwn } = await import('../../dapp/pool-v2/card.js');
const { SEL, VIEW } = await import('../../dapp/pool-v2/abi.js');

globalThis.__tacitRelayFetch = apiFetch(); // as the page sets it (dapp/front/main.js)
const CHAIN = 11155111n, POOL = '0x' + '79'.repeat(20), ROOT = new Uint8Array(32).fill(5), TO = '0x' + '31'.repeat(20);
const keys = poolKeys(ROOT, { chainId: CHAIN, pool: POOL });

await t('control: the relay API on the route\'s own host is never fetched in the open when the route cannot carry it and the person says no', async () => {
  // (this process has no route modules to load, as a browser whose forwarders are all down)
  const relay = makeRelay({ api: ROUTE.api.url, chainId: Number(CHAIN) });
  calls.length = 0; asked = 0;
  await assert.rejects(relay.quote({ to: POOL, asset: ETH }), (e) => e.routeDown === true);
  await assert.rejects(relay.submit({ to: POOL, data: '0x00' }), (e) => e.routeDown === true);
  assert.ok(asked >= 1, 'the person is asked');
  assert.equal(calls.length, 0, 'nothing went out');
});

await t('a relay API on another host is asked nothing: no quote, no spend, no status poll leaves the browser', async () => {
  const chain = fakeChain();
  chain.shield(5n, 1000n, keys.depositInner(0));
  const relay = makeRelay({ api: 'https://relay.example', chainId: Number(CHAIN), sleep: async () => {} });
  let proofs = 0;
  const w = createPoolV2Wallet({ root: ROOT, chainId: CHAIN, pool: POOL, deployBlock: 3n, rpc: chain.rpc, relay, prove: async (i) => { proofs++; return stubProve(i); }, relayers: null, layout: 'bls' });
  calls.length = 0; asked = 0;
  await assert.rejects(w.withdraw({ recipient: TO, asset: ETH, units: 500n }), (e) => e.offRoute === true && /not reached through the private route/.test(e.message));
  await assert.rejects(relay.submit({ to: POOL, data: '0x00' }), (e) => e.offRoute === true && e.rejected === true);
  await assert.rejects(relay.status('0x01'), (e) => e.offRoute === true);
  await assert.rejects(relay.info(), (e) => e.offRoute === true);
  assert.equal(calls.length, 0, 'nothing went out');
  assert.equal(proofs, 0, 'and nothing was proven');
  // the route says what it carries: its own host's relay paths, nothing else
  const f = globalThis.__tacitRelayFetch;
  assert.equal(f.carries(`${ROUTE.api.url}/pool-v2/relay/quote`, { method: 'POST' }), true);
  assert.equal(f.carries(`${ROUTE.api.url}/pool-v2/relay/status?chain=1&id=0x01`), true);
  assert.equal(f.carries('https://relay.example/pool-v2/relay/quote', { method: 'POST' }), false);
  assert.equal(f.carries(`${ROUTE.api.url}.evil.example/pool-v2/relay/quote`, { method: 'POST' }), false);
  assert.equal(f.carries(`${ROUTE.api.url}/pool-v2/relay/other`, { method: 'POST' }), false);
  // a relay on this machine (a local test stack) is asked as before, and a caller's own fetch answers for itself
  const local = makeRelay({ api: 'http://127.0.0.1:8787', chainId: Number(CHAIN) });
  calls.length = 0;
  await local.quote({ to: POOL, asset: ETH });
  assert.deepEqual(calls.map((c) => c.url), ['http://127.0.0.1:8787/pool-v2/relay/quote']);
  for (const lookalike of ['http://127.0.0.1.evil.example', 'http://localhost.evil.example', 'https://evil.example/http://localhost/']) {
    await assert.rejects(makeRelay({ api: lookalike, chainId: Number(CHAIN) }).quote({ to: POOL, asset: ETH }), (e) => e.offRoute === true);
  }
  const own = [];
  await makeRelay({ api: 'https://relay.example', chainId: Number(CHAIN), fetchImpl: async (u) => { own.push(u); return new Response('{"fee":"1"}', { status: 200 }); } }).quote({ to: POOL, asset: ETH });
  assert.equal(own.length, 1);
});

await t('privacy: with no keeper for the chain (the Sepolia preview), every chain read goes straight to the public node, and says where the last visit stopped', async () => {
  const cfg = deploymentConfig(11155111);
  assert.equal(cfg.keeper, null); assert.match(cfg.rpc, /^https:\/\/ethereum-sepolia-rpc\.publicnode\.com/);
  const chain = fakeChain(); chainForRpc = chain;
  chain.shield(5n, 1000n, keys.depositInner(0)); chain.head = 400n;
  const rpc = makeRpc(cfg.rpc, rpcFetch(cfg.keeper ?? null, { sensitive: namesOwn }));
  const store = new Map(), scanStore = { get: async (k) => store.get(k), set: async (k, v) => { store.set(k, v); } };
  const open = () => createPoolV2Wallet({ root: ROOT, chainId: CHAIN, pool: POOL, deployBlock: 3n, rpc, relay: {}, prove: stubProve, layout: 'bls', scanStore });
  calls.length = 0;
  await open().sync();
  assert.ok(calls.length > 0 && calls.every((c) => c.url === cfg.rpc), 'all of it to the node, from the browser');
  // a later visit (another day, another network address) goes on from the kept scan: its first log read starts 63 blocks before the height
  // the last one reached (scan.js `settled`), a number no other visitor asks from
  chain.head = 977n; calls.length = 0;
  await open().sync();
  const logs = calls.map((c) => JSON.parse(c.body)).filter((q) => q.method === 'eth_getLogs');
  assert.equal(BigInt(logs[0].params[0].fromBlock), 337n, 'the node can tell this visitor is the one that read at height 400');
  // control: a read that would name the person\'s own note or transaction is refused, not sent in the open
  const direct = rpcFetch(null, { sensitive: namesOwn });
  calls.length = 0;
  await assert.rejects(direct(cfg.rpc, { method: 'POST', body: JSON.stringify({ method: 'eth_call', params: [{ to: POOL, data: '0x' + SEL.spent + '00'.repeat(32) }, 'latest'] }) }));
  await assert.rejects(direct(cfg.rpc, { method: 'POST', body: JSON.stringify({ method: 'eth_getTransactionReceipt', params: ['0x' + '00'.repeat(32)] }) }));
  assert.equal(calls.length, 0);
});

await t('txBTC exit: the reads that name the lock being redeemed go by the route or not at all; the reads that name nothing of it still reach the node', async () => {
  const { taxisStatementV2 } = await import('../../dapp/pool-v2/exits.js');
  const { ASSET } = await import('../../dapp/pool-v2/model.js');
  const hex = (b) => Buffer.from(b).toString('hex');
  const ADAPTER = '0x' + '90'.repeat(20), TXGATE = '0x' + '6a'.repeat(20), LOCKNFT = '0x' + '10'.repeat(20), NFT = 7n, SATS = 100_000n, SEED = new Uint8Array(32).fill(0x5e);
  const KEEPER = 'https://keeper.example/11155111/evm-pool/keeper', NODE = 'https://node.example';
  const statement = taxisStatementV2({ chainId: CHAIN, gate: TXGATE, seed: SEED, lockVersion: 2, horizon: 1_893_456_000 });
  const addrWord = (a) => a.slice(2).padStart(64, '0'), bytesWord = (b) => w32(32) + w32(b.length) + hex(b).padEnd(Math.ceil(b.length / 32) * 64, '0');
  const VAULT = '0x' + 'a7'.repeat(20);
  const recordCall = VIEW.record + w32(NFT), valuesCall = VIEW.gateValues + hex(SEED); // TaxisLock.record(id), the gate's gateValues(seed)
  const heldCall = VIEW.escrowed + w32(NFT), keyCall = VIEW.redeemKeyOf + hex(SEED); // TaxisVault.escrowed(id), the gate's redeemKeyOf(seed)
  const lockOn = (chain) => {
    chain.views = new Map([
      [`${ADAPTER}:${VIEW.gate}`, addrWord(TXGATE)], [`${ADAPTER}:${VIEW.lockNft}`, addrWord(LOCKNFT)], [`${ADAPTER}:${VIEW.commits}`, w32(1)],
      [`${ADAPTER}:${VIEW.asset}`, w32(ASSET.TXBTC)], [`${ADAPTER}:${VIEW.classId}`, w32(99)], [`${ADAPTER}:${VIEW.vault}`, addrWord(VAULT)],
      [`${VAULT}:${heldCall}`, w32(1)], [`${TXGATE}:${keyCall}`, w32(0)],
      [`${LOCKNFT}:${recordCall}`, ['11'.repeat(32), w32(1), w32(SATS), w32(1_700_000_000), hex(SEED), '22'.repeat(32), '33'.repeat(32), w32(99)].join('')],
      [`${TXGATE}:${valuesCall}`, bytesWord(statement)],
    ]);
    chain.shield(5n, SATS + 500n, keys.depositInner(0), ASSET.TXBTC);
    return chain;
  };
  // the wallet's reader as the card builds it (card.js: makeRpc(config.rpc, rpcFetch(config.keeper, { sensitive: namesOwn }))); `open` is what
  // a node was asked from the browser, `routed` what the route carried
  const open = [], routed = [];
  const walletOn = (chain, keeper, send) => {
    const answer = async (body) => {
      const q = JSON.parse(body);
      let j;
      try { j = { jsonrpc: '2.0', id: q.id, result: await chain.rpc(q.method, q.params) }; } catch (e) { j = { jsonrpc: '2.0', id: q.id, error: { code: 3, message: String(e.message) } }; }
      return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const reader = rpcFetch(keeper, { sensitive: namesOwn, fetchImpl: async (u, i) => { open.push(i.body); return answer(i.body); },
      send: async (u, i) => { if (!send) throw new Error('no forwarder answered'); routed.push({ u, body: i.body }); return answer(i.body); } });
    const relay = stubRelay({ fee: 500n });
    const w = createPoolV2Wallet({ root: ROOT, chainId: CHAIN, pool: POOL, deployBlock: 3n, rpc: makeRpc(NODE, reader), relay, prove: stubProve, relayers: [RELAYER], layout: 'bls', confirm: async () => true, txbtc: { asset: ASSET.TXBTC } });
    return { w, relay };
  };
  const names = (body) => [recordCall, valuesCall, heldCall, keyCall, hex(SEED)].some((c) => body.includes(c));
  const go = (w) => w.redeemToBitcoin({ adapter: ADAPTER, gate: TXGATE, nftId: NFT, expiry: BigInt(Math.floor(Date.now() / 1000) + 3600), maxFee: 1000n });
  const held = (e) => e.routeDown === true && e.message === RPC_OWN_DOWN;

  // the reader's own rule: the four lock reads are held, a gate's listing of an asset and the adapter's settings are not
  assert.equal(namesOwn(JSON.stringify({ method: 'eth_call', params: [{ to: LOCKNFT, data: '0x' + recordCall }, 'latest'] })), true);
  assert.equal(namesOwn(JSON.stringify({ method: 'eth_call', params: [{ to: TXGATE, data: '0x' + valuesCall }, 'latest'] })), true);
  for (const [to, data] of [[VAULT, heldCall], [TXGATE, keyCall]]) assert.equal(namesOwn(JSON.stringify({ method: 'eth_call', params: [{ to, data: '0x' + data }, 'latest'] })), true);
  // a V2 deposit's read of V2's pending map names that deposit
  assert.equal(namesOwn(JSON.stringify({ method: 'eth_call', params: [{ to: TXGATE, data: '0x' + VIEW.pending + w32(1n) }, 'latest'] })), true);
  // a cross-out's reads of the gate's last reflected block and of its relay are held too, so no node sees it coming
  for (const data of [VIEW.headerRelay, VIEW.lastReflectionBlockHash, VIEW.canonicalSince + w32(1n), SEL.crossOut + w32(32n)]) assert.equal(namesOwn(JSON.stringify({ method: 'eth_call', params: [{ to: TXGATE, data: '0x' + data }, 'latest'] })), true);
  for (const data of [VIEW.gate, VIEW.lockNft, VIEW.commits, VIEW.asset, VIEW.classId, VIEW.vault, VIEW.bridgeIdFor + w32(0n), SEL.root]) {
    assert.equal(namesOwn(JSON.stringify({ method: 'eth_call', params: [{ to: ADAPTER, data: '0x' + data }, 'latest'] })), false);
  }

  // no keeper for the chain: the exit stops at the lock's record, with the route's own words, and the node never heard of the lock
  for (const [keeper, why] of [[null, 'no keeper for the chain'], [KEEPER, 'a keeper whose route does not answer']]) {
    const { w, relay } = walletOn(lockOn(fakeChain()), keeper, null);
    await w.sync();
    assert.equal(w.balance(ASSET.TXBTC), SATS + 500n, why);
    open.length = 0;
    await assert.rejects(go(w), held, why);
    assert.equal(open.filter((b) => /"eth_call"/.test(b)).length, 4, `${why}: the adapter's four settings were read from the node`);
    assert.ok(!open.some(names), `${why}: the lock was never named in the open`);
    assert.equal(relay.sent.length, 0); assert.equal(w.balance(ASSET.TXBTC), SATS + 500n, 'nothing was spent');
  }

  // a keeper whose route answers: every read goes by it, those that name the lock among them, and the exit goes through
  const { w, relay } = walletOn(lockOn(fakeChain()), KEEPER, true);
  await w.sync();
  open.length = 0; routed.length = 0;
  assert.equal((await go(w)).state, 'queued');
  assert.equal(open.length, 0, 'nothing in the open while the route answers');
  assert.ok([recordCall, heldCall, keyCall, valuesCall].every((c) => routed.some((r) => r.body.includes(c))), 'the route carried the four lock reads');
  assert.ok(routed.every((r) => r.u === `${KEEPER}/rpc`));
  assert.equal(relay.sent.length, 1);
});

const configKey = 'tacit-pool-v2-config';
const override = { chainId: '1', pool: '0x' + '66'.repeat(20), deployBlock: '1', rpc: 'https://rpc.example', api: 'https://relay.example', wasm: 'https://files.example/w', zkey: 'https://files.example/z' };
function withOverride(source, config, deployments) {
  const page = globalThis.__tacitPoolV2, stored = mem.get(configKey);
  try {
    delete globalThis.__tacitPoolV2;
    mem.delete(configKey);
    if (source === 'page') globalThis.__tacitPoolV2 = config;
    else mem.set(configKey, JSON.stringify(config));
    return poolV2Config(deployments);
  } finally {
    if (page === undefined) delete globalThis.__tacitPoolV2;
    else globalThis.__tacitPoolV2 = page;
    if (stored === undefined) mem.delete(configKey);
    else mem.set(configKey, stored);
  }
}

await t('preview only: stored remote overrides for real funds are ignored, permitted overrides are marked and name their pool', async () => {
  const preview = { 11155111: POOL_V2_DEPLOYMENTS[11155111] };
  assert.equal(deploymentConfig(11155111, preview).verifier, 'dev');
  assert.equal(deploymentConfig(1, preview), null);
  // If the default has moved to mainnet, this preview-only registry has no default.
  for (const chainId of ['1', '8453', '42161', '10', '137']) {
    const cfg = withOverride('stored', { ...override, chainId }, preview);
    assert.deepEqual(cfg, deploymentConfig(POOL_V2_CHAIN, preview));
    assert.notEqual(cfg?.pool, override.pool);
  }
  for (const over of [{ chainId: '11155111' }, { chainId: '31337' }, { rpc: 'http://localhost:8545' }]) {
    assert.deepEqual(withOverride('stored', { ...override, ...over }, preview), { ...override, ...over, custom: true });
  }
  assert.deepEqual(withOverride('page', override, preview), { ...override, custom: true });
  // the card's source shows the notice for a marked config
  const { readFileSync } = await import('node:fs');
  const card = readFileSync(new URL('../../dapp/pool-v2/card.js', import.meta.url), 'utf8');
  assert.match(card, /config\.custom \? `<p data-pv2="custom">[^`]*\$\{esc\(config\.pool\)\}/);
});

// Synthetic only. The adapter may arrive after the ETH pool and receive an id other than 5.
const main = {
  chainId: 1, deployBlock: 123456, contracts: { pool: '0x' + '77'.repeat(20) },
  verifier: 'ceremony', layout: 'dual', relayers: ['0x' + '88'.repeat(20)],
  keeper: 'https://keeper.invalid', rpc: 'https://rpc.invalid', api: 'https://api.invalid',
  wasm: 'https://files.invalid/w', zkey: 'https://files.invalid/z', wasmSha256: 'ab'.repeat(32), zkeySha256: 'cd'.repeat(32),
};
const attached = { ...main, logStep: 5000, contracts: { ...main.contracts, adapter: '0x' + '99'.repeat(20) }, txbtcAsset: '7', txbtcStopAt: '123999' };

function checkMainnet(deployments) {
  const entry = deployments[1];
  assert.equal(entry.verifier, 'ceremony');
  assert.deepEqual(pinProblems(entry), []);
  const cfg = deploymentConfig(1, deployments);
  assert.equal(cfg.chainId, '1');
  assert.equal(cfg.verifier, 'ceremony');
  assert.equal(cfg.custom, undefined);
  assert.equal(cfg.pool, entry.contracts.pool);
  const address = /^0x[0-9a-fA-F]{40}$/;
  assert.match(cfg.pool, address, 'mainnet pool address');
  for (const relayer of cfg.relayers) assert.match(relayer, address, 'mainnet relayer address');
  assert.match(cfg.deployBlock, /^[1-9]\d*$/);
  assert.equal(cfg.deployBlock, String(entry.deployBlock));
  if (entry.logStep === undefined) assert.equal(cfg.logStep, undefined);
  else {
    assert.match(cfg.logStep, /^[1-9]\d*$/);
    assert.equal(cfg.logStep, String(entry.logStep));
  }
  assert.equal(cfg.memoRho, 'bound');
  assert.equal(cfg.layout, 'dual');
  for (const key of ['keeper', 'api', 'rpc', 'wasm', 'zkey']) {
    assert.match(cfg[key], /^https:\/\//);
    assert.equal(cfg[key], entry[key]);
  }
  for (const key of ['wasmSha256', 'zkeySha256', 'relayers']) assert.deepEqual(cfg[key], entry[key]);
  assert.equal(cfg.txbtcAsset, entry.contracts.adapter ? entry.txbtcAsset : null);
  assert.equal(cfg.txbtcStopAt, entry.txbtcStopAt ?? null);
  for (const source of ['page', 'stored']) {
    for (const rpc of [override.rpc, 'http://localhost:8545']) {
      assert.deepEqual(withOverride(source, { ...override, rpc }, deployments), cfg);
    }
  }
}

await t('registered default resolves, and mainnet when present requires production pins and resists overrides', async () => {
  assert.equal(deploymentConfig().chainId, String(POOL_V2_CHAIN));
  assert.deepEqual(poolV2Config(), deploymentConfig());
  if (Object.hasOwn(POOL_V2_DEPLOYMENTS, 1)) checkMainnet(POOL_V2_DEPLOYMENTS);
  else {
    assert.equal(deploymentConfig(1), null);
    assert.deepEqual(withOverride('stored', override), deploymentConfig());
  }
});

await t('mainnet before and after txBTC attachment keeps its own scan start, routing, artifacts and asset id', async () => {
  for (const entry of [main, attached]) checkMainnet({ ...POOL_V2_DEPLOYMENTS, 1: entry });
});

await t('incomplete production pins and invalid attached asset ids cannot produce a deployment config', async () => {
  for (const [key, value] of [['keeper', null], ['wasmSha256', 'ab'.repeat(31)], ['zkeySha256', 'zz'.repeat(32)],
    ['relayers', []], ['memoRho', 'unbound'], ...[undefined, '0', '-1', '1.5'].map(id => ['txbtcAsset', id])]) {
    const entry = { ...attached, [key]: value };
    assert.deepEqual(pinProblems(entry), [key]);
    assert.equal(deploymentConfig(1, { 1: entry }), null);
  }
});

await t('the deposit counter\'s name in localStorage says nothing of the wallet, and the name it had before is read once and removed', async () => {
  const id = keys.short.replace(/^tacitp2:/, '');
  const was = `pool-v2:${CHAIN}:${POOL.toLowerCase()}:${keys.short}:deposit`;
  mem.clear();
  mem.set(was, '7'); // a browser that used the card before: seven numbers handed out
  const seen = [], store = { get: (k) => { seen.push(k); return mem.get(k); }, set: (k, v) => { seen.push(k); mem.set(k, v); }, remove: (k) => { mem.delete(k); } };
  const kept = new Map(), scanStore = { get: async (k) => kept.get(k), set: async (k, v) => { kept.set(k, v); } };
  const chain = fakeChain();
  chain.shield(5n, 1000n, keys.depositInner(0));
  const w = createPoolV2Wallet({ root: ROOT, chainId: CHAIN, pool: POOL, deployBlock: 3n, rpc: chain.rpc, relay: {}, prove: stubProve, layout: 'bls', store, scanStore });
  await w.sync();
  assert.equal(w.nextDeposit(), 7, 'the number is kept');
  assert.equal(w.shieldCall(ETH, 5n, 10n ** 10n).deposit, 7);
  assert.equal(id.length, 64);
  assert.equal(mem.has(was), false, 'the old name is gone');
  assert.equal(mem.size, 1);
  const [[name, value]] = [...mem];
  assert.ok(!name.includes(id) && !name.includes(POOL.slice(2).toLowerCase()), 'the new one names neither the wallet nor the pool');
  assert.equal(value, '8');
  // another wallet, or the same wallet on another pool, keeps its number under another name
  const other = poolKeys(new Uint8Array(32).fill(6), { chainId: CHAIN, pool: POOL });
  const w2 = createPoolV2Wallet({ root: new Uint8Array(32).fill(6), chainId: CHAIN, pool: POOL, deployBlock: 3n, rpc: chain.rpc, relay: {}, prove: stubProve, layout: 'bls', store });
  await w2.sync();
  w2.shieldCall(ETH, 5n, 10n ** 10n);
  assert.equal(mem.size, 2); void other;
  for (const [n2, bytes] of kept) { assert.ok(!n2.includes(id)); assert.ok(!Buffer.from(bytes).toString('latin1').includes(id)); }
  // a store with no `remove` (an older host) still works: the number moves, the old name stays
  mem.clear(); mem.set(was, '3');
  const plain = { get: (k) => mem.get(k), set: (k, v) => { mem.set(k, v); } };
  const w3 = createPoolV2Wallet({ root: ROOT, chainId: CHAIN, pool: POOL, deployBlock: 3n, rpc: chain.rpc, relay: {}, prove: stubProve, layout: 'bls', store: plain });
  assert.equal(w3.nextDeposit(), 3);
});

await t('a shield is checked against the pool first: an asset the pool does not list, or lists at another unit, sends nothing', async () => {
  const pool = (answer) => createPoolV2Wallet({ root: ROOT, chainId: CHAIN, pool: POOL, deployBlock: 3n, relay: {}, prove: stubProve, layout: 'bls',
    rpc: async (m, p) => { assert.equal(m, 'eth_call'); assert.equal(p[0].data, '0x' + SEL.unitOf + ETH.toString(16).padStart(64, '0')); return answer(); } });
  const word = (x) => '0x' + x.toString(16).padStart(64, '0');
  assert.equal(await pool(() => word(10n ** 10n)).checkShield(ETH, 10n ** 10n), true);
  await assert.rejects(pool(() => word(10n ** 12n)).checkShield(ETH, 10n ** 10n), /another unit/);
  // the pinned preview today: unitOf(the wallet's ETH id) reverts UnknownAsset (tests/wallet-audit/live-sepolia.mjs reads it)
  await assert.rejects(pool(() => { throw Object.assign(new Error('execution reverted'), { rpc: { code: 3, data: '0xc97d95cf' } }); }).checkShield(ETH, 10n ** 10n), /does not list this asset/);
  // a node that did not answer is not the pool's "no": the error is the node's
  await assert.rejects(pool(() => { throw new TypeError('fetch failed'); }).checkShield(ETH, 10n ** 10n), /fetch failed/);
  await assert.rejects(pool(() => '0x').checkShield(ETH, 10n ** 10n), /did not say/);
});

done('route-config');
