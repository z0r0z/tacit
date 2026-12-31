// A pool v2 on a fresh anvil --hardfork prague, for the wallet tests: the hasher, the DEV verifier, a pool with ETH (v1's tETH id, no cap)
// and SwapEscrow, deployed from forge's artifacts (contracts/poolv2/out) by anvil's account 0. And the relayer as it runs in production:
// the API (worker/src/index.js on the Node harness, server/harness.mjs, with an in-memory store) takes spends at /pool-v2/relay/*, and the
// sender (fulfiller/pool-v2-relay.mjs, the hosted watchtower's loop) sends them from its own key, the two sharing REGISTRY_KV.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { makeRpc } from '../dapp/pool-v2/scan.js';
import { word, selector } from '../dapp/pool-v2/abi.js';
import { ASSET } from '../dapp/pool-v2/model.js';
import { secp, keccak_256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'contracts/poolv2/out');
// POOL_V2_E2E_BUILD names another circuit build directory (transact_js/transact.wasm and transact_dev.zkey), and POOL_V2_E2E_VERIFIER the
// forge artifact of the verifier that goes with that key: a TransactVerifierDEV.sol is generated from one development key, so the key and the
// verifier in a checkout must be a pair (a checkout whose own key was not kept can borrow another's pair for the same circuit).
const BUILD = process.env.POOL_V2_E2E_BUILD || join(ROOT, 'dapp/circuits/pool-v2/build');
export const WASM = join(BUILD, 'transact_js/transact.wasm'), ZKEY = join(BUILD, 'transact_dev.zkey');
const VERIFIER_ARTIFACT = process.env.POOL_V2_E2E_VERIFIER || null;
export const UNIT = 10n ** 10n;

/** Missing build outputs, if any (see tests/pool-v2-wallet-e2e.mjs for the steps). */
export const missing = () => [WASM, ZKEY, join(OUT, 'ShieldedPoolV2.sol/ShieldedPoolV2.json')].filter((f) => !existsSync(f));

/** `gate: true` also lands a BridgeGate on the pool with the test mocks (an SP1 verifier that accepts every proof, a 64-block header relay). */
export async function startPool({ port = 18547, gate = false } = {}) {
  const anvil = spawn(join(homedir(), '.foundry/bin/anvil'), ['--hardfork', 'prague', '--port', String(port), '--silent'], { stdio: 'ignore' });
  const stop = () => { try { anvil.kill(); } catch {} };
  process.on('exit', stop);
  const url = `http://127.0.0.1:${port}`;
  const rpc = makeRpc(url, (u, i) => fetch(u, i));
  for (let i = 0; ; i++) {
    try { await rpc('eth_chainId'); break; } catch { if (i > 50) throw new Error('anvil did not start'); await new Promise((r) => setTimeout(r, 200)); }
  }
  const accounts = await rpc('eth_accounts');
  const chainId = BigInt(await rpc('eth_chainId'));
  async function send(from, to, data, value = 0n) {
    const hash = await rpc('eth_sendTransaction', [{ from, ...(to ? { to } : {}), data, value: '0x' + BigInt(value).toString(16), gas: '0x1c9c380' }]);
    let r = null;
    for (let i = 0; !r; i++) {
      r = await rpc('eth_getTransactionReceipt', [hash]);
      if (!r) { if (i > 100) throw new Error(`no receipt for ${hash}`); await new Promise((ok) => setTimeout(ok, 50)); }
    }
    if (r.status !== '0x1') throw new Error(`transaction ${hash} reverted`);
    return r;
  }
  const code = (file, name) => JSON.parse(readFileSync(join(OUT, file, `${name}.json`), 'utf8')).bytecode.object;
  const codeAt = (path) => JSON.parse(readFileSync(path, 'utf8')).bytecode.object;
  const deploy = async (file, name, args = '') => (await send(accounts[0], null, code(file, name) + args)).contractAddress.toLowerCase();
  // the hasher is its own contract over three parts (two-input hash, three-input hash, the climb of a leaf pair)
  const parts = [];
  for (const name of ['Poseidon2H2', 'Poseidon2H3', 'Poseidon2Climb']) parts.push(await deploy('Poseidon2Parts.sol', name));
  const hasher = await deploy('Poseidon2Hasher.sol', 'Poseidon2Hasher', parts.map(word).join(''));
  const verifier = VERIFIER_ARTIFACT
    ? (await send(accounts[0], null, codeAt(VERIFIER_ARTIFACT))).contractAddress.toLowerCase()
    : await deploy('TransactVerifierDEV.sol', 'TransactVerifierDEV');
  const pool = await deploy('ShieldedPoolV2.sol', 'ShieldedPoolV2', word(verifier) + word(hasher) + word(96) + word(1) + [ASSET.ETH, 0n, UNIT].map(word).join(''));
  const escrow = await deploy('SwapEscrow.sol', 'SwapEscrow', word(pool));
  const balanceOf = async (a) => BigInt(await rpc('eth_getBalance', [a, 'latest']));

  let bridge = null;
  if (gate) {
    const sp1 = await deploy('BridgeGateMocks.sol', 'MockSP1');
    const headers = await deploy('BridgeGateMocks.sol', 'MockGateRelay', word(64));
    const anchor = await rpc('eth_call', [{ to: headers, data: '0x' + selector('at(uint256)') + word(0) }, 'latest']);
    const relayKey = '0x' + bytesToHex(keccak_256(new TextEncoder().encode('e2e relay vkey')));
    const mintKey = '0x' + bytesToHex(keccak_256(new TextEncoder().encode('e2e mint vkey')));
    const digest = '0x' + bytesToHex(keccak_256(new TextEncoder().encode('e2e genesis digest')));
    const walker = await deploy('GateAncestry.sol', 'GateAncestry');
    const addr = await deploy('BridgeGate.sol', 'BridgeGate', [pool, sp1, relayKey, mintKey, headers, 6n, anchor, digest, walker].map(word).join(''));
    bridge = { gate: addr, sp1, headers, anchor, relayKey, mintKey, digest };
  }
  const deployBlock = BigInt(await rpc('eth_blockNumber'));

  return { url, rpc, send, accounts, chainId, pool, escrow, deployBlock, balanceOf, stop, bridge };
}

/**
 * The relayer for pool `P` (startPool's result): the real API on a local port and the real sender, ticking every `tickMs` like the
 * watchtower. The sender's key is new and funded with 10 ETH from anvil's account 0, or `priv` (already funded: a real network). `pause()`
 * stops the loop (waiting out a tick in flight), `tick()` runs one round by hand.
 */
export async function startRelay(P, { tickMs = 300, priv: givenKey = null } = {}) {
  const { createMemDriver } = await import('../server/driver-mem.mjs');
  const { createCacheStorage } = await import('../server/cache-mem.mjs');
  globalThis.caches ??= createCacheStorage({ maxBytes: 8 * 1024 * 1024 });
  const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
  const workerModule = (await import('../worker/src/index.js')).default;
  const { makePoolV2Relay, makeEthRpc } = await import('../fulfiller/pool-v2-relay.mjs');
  const driver = createMemDriver();
  const chainId = String(P.chainId);
  const env = buildEnv(driver, { extra: { POOL_V2_RELAY_ENABLED: 'true', POOL_V2_RELAY_RPCS: JSON.stringify({ [chainId]: P.url }) } });
  const server = createTacitServer({ workerModule, env, driver, ctxFactory: createCtxFactory() });
  // the tests prove on this same thread, which stalls the server's timers for the length of a proof: an idle-connection timeout that fires
  // as the thread wakes would reset the request sent on that connection, so idle connections are kept here (the API runs alone in production)
  server.keepAliveTimeout = 0;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const api = `http://127.0.0.1:${server.address().port}`;
  const priv = givenKey ?? bytesToHex(secp.utils.randomPrivateKey());
  const sender = makePoolV2Relay({
    kv: env.REGISTRY_KV, chainId, contracts: { pool: P.pool, escrow: P.escrow, ...(P.bridge ? { gate: P.bridge.gate } : {}) }, assets: { [ASSET.ETH]: { weiPerUnit: String(UNIT) } },
    priv, rpc: makeEthRpc([P.url]), secp, keccak256: keccak_256, log: (m) => console.log(`  ${m}`),
  });
  if (!givenKey) await P.send(P.accounts[0], sender.address, '0x', 10n ** 19n);
  let paused = false, running = null;
  const tick = () => (running ||= sender.tick().finally(() => { running = null; }));
  const timer = setInterval(() => { if (!paused) tick().catch((e) => console.log(`  relay tick: ${e.message}`)); }, tickMs);
  await tick();
  return {
    api, env, kv: env.REGISTRY_KV, sender, relayer: sender.address,
    tick,
    async pause() { paused = true; await running?.catch(() => {}); },
    resume() { paused = false; },
    stop() { clearInterval(timer); server.close(); },
  };
}
