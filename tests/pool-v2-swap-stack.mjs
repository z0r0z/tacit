// The stack of the pool v2 swap tests: anvil with the real contracts, a regtest Bitcoin node, the pool v2 relayer as it runs, the
// swap provider (fastbridge-lp/v2) on its own HTTP port, and a person (pool wallet, Bitcoin wallet, swap client) as the page builds
// them. Contract artifacts come from POOL_V2_CONTRACTS_OUT (a forge out/ directory, not part of this repository), the circuit's
// proving files from POOL_V2_E2E_BUILD, and the verifier in that out/ must be the pair of that key.
//
// POOL_V2_FORK_RPC=<a mainnet node> runs the same against the DEPLOYED contracts on an anvil fork of it, nothing deployed: the pool's
// DualMode verifier, so fast proofs (the sealed key's, from POOL_V2_KEYS = a directory with transact.wasm and transact_final.zkey, plus
// the garnish packet of dapp/pool-v2/garnish). Bitcoin stays the regtest node. Nothing is sent to mainnet: every write goes to anvil.
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import * as snarkjs from 'snarkjs';
import { startRegtest } from './pool-v2-swap-regtest.mjs';
import { secp, sha256, hmac, keccak_256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { makeRpc } from '../dapp/pool-v2/scan.js';
import { word, selector } from '../dapp/pool-v2/abi.js';
import { ASSET } from '../dapp/pool-v2/model.js';
import { createPoolV2Wallet } from '../dapp/pool-v2/wallet.js';
import { makeRelay } from '../dapp/pool-v2/relay.js';
import { makeProver } from '../dapp/pool-v2/spend.js';
import { makeSwapClient, makeProviderApi } from '../dapp/pool-v2/swap.js';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import { makeAdaptorBtcTx } from '../dapp/adaptor-btc-tx.js';
import { makeEsploraBtcChain } from '../dapp/fastbridge-btc.js';
import { startProvider } from '../fastbridge-lp/v2/server.mjs';
import { loadGarnish } from '../dapp/pool-v2/garnish-loader.js';

if (!secp.etc.hmacSha256Sync) secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
export const UNIT = 10n ** 10n;
export const RATE = { num: 30n, den: 1n }; // 30 ETH per BTC: pool units per satoshi

const OUT = process.env.POOL_V2_CONTRACTS_OUT, BUILD = process.env.POOL_V2_E2E_BUILD;
const FORK = process.env.POOL_V2_FORK_RPC || null, KEYS = process.env.POOL_V2_KEYS;
// mainnet, 2026-12-31 (the deploy's record)
const MAINNET = { pool: '0x0000000000001a8f284750553c1c010e80aa98f8', escrow: '0x0000000000021c969e574cda4fa00f87fc397774', deployBlock: 26745214n };
export const missing = () => (FORK ? [['POOL_V2_KEYS', KEYS]] : [['POOL_V2_CONTRACTS_OUT', OUT], ['POOL_V2_E2E_BUILD', BUILD]]).concat([['BITCOIND', process.env.BITCOIND]]).filter(([, v]) => !v).map(([k]) => k);
// the key files are the sealed ones, or nothing runs
const SEALED = { 'transact.wasm': '8d473e20a0df75d4afc32db3a6ec0def283f11ab3d7aaeb98587bed38ed6c01e', 'transact_final.zkey': '4a126477b0c8d3d49dd6959738146ea05de0488c8bed21820117cf8815bde9e7' };
const sealedFile = (n) => {
  if (createHash('sha256').update(readFileSync(join(KEYS, n))).digest('hex') !== SEALED[n]) throw new Error(`${n} is not the sealed file`);
  return join(KEYS, n);
};
const nodeGarnish = () => {
  const base = new URL('../dapp/pool-v2/garnish/', import.meta.url);
  let g = null;
  return { prove: async (...a) => (g ??= await loadGarnish({ fetchBytes: async (n) => new Uint8Array(readFileSync(new URL(n, base))), threads: 1 })).prove(...a) };
};

export async function startStack({ port = 18561 } = {}) {
  const anvil = spawn(join(homedir(), '.foundry/bin/anvil'), [...(FORK ? ['--fork-url', FORK, '--hardfork', 'osaka'] : ['--hardfork', 'prague']), '--block-base-fee-per-gas', '200000000', '--port', String(port), '--silent'], { stdio: 'ignore' });
  process.on('exit', () => { try { anvil.kill(); } catch {} });
  const url = `http://127.0.0.1:${port}`;
  const rpc = makeRpc(url, (u, i) => fetch(u, i));
  for (let i = 0; ; i++) { try { await rpc('eth_chainId'); break; } catch { if (i > (FORK ? 300 : 50)) throw new Error('anvil did not start'); await new Promise((r) => setTimeout(r, 200)); } }
  // (on a fork, anvil's own accounts carry whatever mainnet put on them: fresh ones are used)
  const accounts = FORK ? [1, 2, 3, 4].map(() => '0x' + bytesToHex(secp.utils.randomPrivateKey().slice(0, 20))) : await rpc('eth_accounts');
  if (FORK) for (const a of accounts) { await rpc('anvil_impersonateAccount', [a]); await rpc('anvil_setBalance', [a, '0x' + (1000n * 10n ** 18n).toString(16)]); }
  const chainId = BigInt(await rpc('eth_chainId'));
  const receipt = async (hash) => {
    for (let i = 0; ; i++) {
      const r = await rpc('eth_getTransactionReceipt', [hash]);
      if (r) return r;
      if (i > 100) throw new Error(`no receipt for ${hash}`);
      await new Promise((ok) => setTimeout(ok, 50));
    }
  };
  async function send(from, to, data, value = 0n) {
    const r = await receipt(await rpc('eth_sendTransaction', [{ from, ...(to ? { to } : {}), data, value: '0x' + BigInt(value).toString(16), gas: FORK ? '0xf42400' : '0x1c9c380' }]));
    if (r.status !== '0x1') throw new Error(`transaction ${r.transactionHash} reverted`);
    return r;
  }
  const code = (file, name) => JSON.parse(readFileSync(join(OUT, file, `${name}.json`), 'utf8')).bytecode.object;
  const deploy = async (file, name, args = '') => (await send(accounts[0], null, code(file, name) + args)).contractAddress.toLowerCase();
  const local = async () => {
    const parts = [];
    for (const name of ['Poseidon2H2', 'Poseidon2H3', 'Poseidon2Climb']) parts.push(await deploy('Poseidon2Parts.sol', name));
    const hasher = await deploy('Poseidon2Hasher.sol', 'Poseidon2Hasher', parts.map(word).join(''));
    const verifier = await deploy('TransactVerifierDEV.sol', 'TransactVerifierDEV');
    const pool = await deploy('ShieldedPoolV2.sol', 'ShieldedPoolV2', word(verifier) + word(hasher) + word(96) + word(1) + [ASSET.ETH, 0n, UNIT].map(word).join(''));
    const escrow = await deploy('SwapEscrow.sol', 'SwapEscrow', word(pool));
    return { pool, escrow, deployBlock: BigInt(await rpc('eth_blockNumber')) };
  };
  const { pool, escrow, deployBlock } = FORK ? MAINNET : await local();
  const layout = FORK ? 'dual' : 'bls';
  for (const c of [pool, escrow]) if ((await rpc('eth_getCode', [c, 'latest'])).length <= 2) throw new Error(`no code at ${c}`);
  const balanceOf = async (a) => BigInt(await rpc('eth_getBalance', [a, 'latest']));

  // one clock for the page, the provider and both chains, moved forward by `advance`
  let offset = 0;
  const now = () => Math.floor(Date.now() / 1000) + offset;
  const advance = async (secs) => { offset += secs; await rpc('evm_increaseTime', [secs]); await rpc('evm_mine'); };
  const finalize = () => rpc('anvil_mine', ['0x42']);

  const btc = await startRegtest();
  const prove = makeProver(FORK ? { snarkjs, wasm: sealedFile('transact.wasm'), zkey: sealedFile('transact_final.zkey') } : { snarkjs, wasm: join(BUILD, 'transact_js/transact.wasm'), zkey: join(BUILD, 'transact_dev.zkey') });

  // the relayer: the real API on a local port and the real sender
  const { createMemDriver } = await import('../server/driver-mem.mjs');
  const { createCacheStorage } = await import('../server/cache-mem.mjs');
  globalThis.caches ??= createCacheStorage({ maxBytes: 8 * 1024 * 1024 });
  const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
  const workerModule = (await import('../worker/src/index.js')).default;
  const { makePoolV2Relay, makeEthRpc } = await import('../fulfiller/pool-v2-relay.mjs');
  const driver = createMemDriver();
  const env = buildEnv(driver, { extra: { POOL_V2_RELAY_ENABLED: 'true', POOL_V2_RELAY_RPCS: JSON.stringify({ [String(chainId)]: url }) } });
  const api = createTacitServer({ workerModule, env, driver, ctxFactory: createCtxFactory() });
  api.keepAliveTimeout = 0;
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const relayApi = `http://127.0.0.1:${api.address().port}`;
  const sender = makePoolV2Relay({
    kv: env.REGISTRY_KV, chainId: String(chainId), contracts: { pool, escrow }, assets: { [ASSET.ETH]: { weiPerUnit: String(UNIT) } },
    priv: bytesToHex(secp.utils.randomPrivateKey()), rpc: makeEthRpc([url]), secp, keccak256: keccak_256, log: () => {},
  });
  await send(accounts[0], sender.address, '0x', 10n ** 19n);
  let relaying = null;
  const relayTimer = setInterval(() => { relaying ||= sender.tick().catch((e) => console.log(`  relay: ${e.message}`)).finally(() => { relaying = null; }); }, 300);
  await sender.tick();
  // On a fork the first simulation of a spend reads cold state through the upstream node and can pass the relayer's 10 s: anvil keeps what
  // it fetched, so the same submit is asked again. A live node is not asked twice here.
  const relayAsk = async (u, i) => { for (let n = 0; ; n++) { const r = await fetch(u, i); if (!FORK || r.status !== 503 || n === 8) return r; await new Promise((ok) => setTimeout(ok, 3000)); } };
  const relay = makeRelay({ api: relayApi, chainId: Number(chainId), fetchImpl: relayAsk });

  // the provider: an ETH account, a pool balance and sats
  const dirs = [];
  const provider = async ({ key = new Uint8Array(32).fill(7), port: p = 0, policy = {}, origins = [] } = {}) => {
    const dataDir = mkdtempSync(join(tmpdir(), 'swap-provider-'));
    dirs.push(dataDir);
    const C = { chainId: Number(chainId), pool, escrow, deployBlock: Number(deployBlock), ethRpcs: [url], btcBases: btc.bases, dataDir, port: p, tickSecs: 0, layout, policy, origins, btcHrp: 'bcrt' };
    const P = await startProvider({ key, config: C, extra: { prove, rate: () => RATE, now } });
    await send(accounts[0], P.eth.address, '0x', 10n ** 19n);
    await P.wallet.sync();
    const c = P.wallet.shieldCall(ASSET.ETH, 100_000_000n, UNIT); // 1 ETH to sell
    await send(accounts[0], c.to, c.data, c.value);
    await btc.pay(P.btc.address, 5_000_000);
    return { ...P, config: C, key };
  };

  const memStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), map: m }; };
  /** A person: `root` is their sign-in, `btcKey` their Bitcoin wallet, `storage` this device. */
  function person({ root, btcKey, storage = memStorage(), providerUrl }) {
    const kept = new Map();
    const wallet = createPoolV2Wallet({ root, chainId, pool, deployBlock, rpc, relay, prove, layout, garnish: FORK ? nodeGarnish() : null, store: { get: (k) => kept.get(k), set: (k, v) => kept.set(k, v) } });
    const { prims } = makeBtcWallet({ priv: btcKey, hrp: 'bcrt', fetchUtxos: async () => [], broadcastTx: async () => {}, fetchFeeRate: async () => 1 });
    const chain = makeEsploraBtcChain({ bases: btc.bases, prims, builder: makeAdaptorBtcTx({ prims }), feeTarget: '1', minFeeRate: 2, feeFreshMs: 0 });
    const client = makeSwapClient({ wallet, rpc, rpcs: [rpc], escrow, chainId, pool, deployBlock, btc: chain, provider: makeProviderApi({ base: providerUrl }), storage, market: () => RATE, now });
    return { wallet, btc: chain, client, storage };
  }

  // SWAP_GAS=1: the gas of every transaction the run sent, by who it went to (measured on the fork: the deployed contracts)
  const started = BigInt(await rpc('eth_blockNumber'));
  async function gasTable() {
    const head = BigInt(await rpc('eth_blockNumber')), names = { [pool]: 'pool', [escrow]: 'escrow' };
    for (let n = started + 1n; n <= head; n++) {
      for (const t of (await rpc('eth_getBlockByNumber', ['0x' + n.toString(16), true])).transactions) {
        const r = await rpc('eth_getTransactionReceipt', [t.hash]);
        console.log('GAS', names[t.to] ?? (t.input === '0x' ? 'transfer' : t.to), t.input.slice(0, 10), Number(r.gasUsed), 'calldata', (t.input.length - 2) / 2, 'status', Number(r.status));
      }
    }
  }
  async function stop() {
    if (process.env.SWAP_GAS) await gasTable();
    clearInterval(relayTimer); await relaying; api.close();
    await btc.stop(); anvil.kill();
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  }
  return { fork: !!FORK, url, relayApi, rpc, send, receipt, accounts, chainId, pool, escrow, deployBlock, balanceOf, now, advance, finalize, btc, provider, person, memStorage, stop };
}
