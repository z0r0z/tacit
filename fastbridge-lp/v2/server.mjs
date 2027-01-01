#!/usr/bin/env node
// The pool v2 swap provider (BTC <-> private ETH). One process: it answers the page over HTTP and advances every open swap.
//
//   FB2_LP_KEY=<64 hex>    the provider's key. Env only. Its pool wallet, Ethereum account and Bitcoin wallet all come from it;
//                          it is not the v1 provider's key (server.mjs beside this), and must not be shared with anything.
//   FB2_LP_PROXY_SECRET    the relay API's SWAP_LP_PROXY_SECRET: set, only requests carrying it are served
//   FB2_LP_ETH_RPCS        Ethereum nodes, comma separated, in place of the config's ethRpcs (an address that carries a key stays out of the file)
//   FB2_LP_CONFIG=<path>   the config file (default fastbridge-lp/v2/config.json; config.example.json beside this)
//   node fastbridge-lp/v2/server.mjs          (Node 22, from the repository root)
//
// It prints its Ethereum and Bitcoin addresses and its pool address at start. Fund: ETH at the Ethereum address (gas), private ETH
// sent to the pool address (what it sells for sats), sats at the Bitcoin address (what it sells for ETH).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { secp, sha256, hmac, keccak_256, bytesToHex } from '../../dapp/vendor/tacit-deps.min.js';
import { makeBtcWallet } from '../../dapp/bitcoin-taproot-wallet.js';
import { makeAdaptorBtcTx } from '../../dapp/adaptor-btc-tx.js';
import { makeEsploraBtcChain } from '../../dapp/fastbridge-btc.js';
import { makeRateFeed, chainlinkEthBtc, coinbaseEthBtc, krakenEthBtc } from '../../dapp/fastbridge-rate.js';
import { createPoolV2Wallet } from '../../dapp/pool-v2/wallet.js';
import { makeRpc } from '../../dapp/pool-v2/scan.js';
import { makeProver } from '../../dapp/pool-v2/spend.js';
import { makeFileStore } from '../lib/store.mjs';
import { makeHttpServer } from '../lib/http.mjs';
import { makeSwapProvider } from './service.mjs';
import { makeEthAccount } from './eth.mjs';

const log = (o) => console.log(JSON.stringify({ ts: new Date().toISOString(), ...o }));

export async function startProvider({ key, config: C, extra = {} }) {
  if (!secp.etc.hmacSha256Sync) secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
  for (const f of ['chainId', 'pool', 'escrow', 'deployBlock']) if (C[f] == null) throw new Error(`config: ${f} is missing`);
  if (!Array.isArray(C.ethRpcs) || !C.ethRpcs.length) throw new Error('config: ethRpcs names no node');
  const sub = (label) => hmac(sha256, key, new TextEncoder().encode(`tacit-v2-swap-provider:${label}`));
  const dir = resolve(C.dataDir || 'fastbridge-lp/v2/data');
  const fetchImpl = extra.fetchImpl ?? ((u, i) => fetch(u, i));
  const rpcs = C.ethRpcs.map((u) => makeRpc(u, fetchImpl)), rpc = rpcs[0];
  if (BigInt(await rpc('eth_chainId')) !== BigInt(C.chainId)) throw new Error('config: chainId is not the node\'s');

  const btcKey = sub('btc');
  const { prims } = makeBtcWallet({ priv: btcKey, hrp: C.btcHrp || (String(C.chainId) === '1' ? 'bc' : 'bcrt'), fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('not used'); }, fetchFeeRate: async () => 1 });
  const btc = makeEsploraBtcChain({ bases: C.btcBases, prims, builder: makeAdaptorBtcTx({ prims }), fetchImpl, feeTarget: '1', minFeeRate: C.btcMinFeeRate ?? 2, log, ...(extra.btcOptions ?? {}) });

  let prove = extra.prove;
  if (!prove) {
    const snarkjs = await import('snarkjs');
    const { wasm, zkey } = C.prover || {};
    if (!wasm || !zkey) throw new Error('config: prover.wasm and prover.zkey are missing');
    prove = makeProver({ snarkjs, wasm: resolve(wasm), zkey: resolve(zkey) });
  }
  const layout = C.layout || 'dual';
  let garnish = null;
  if (layout === 'dual') {
    const { loadGarnish } = await import('../../dapp/pool-v2/garnish-loader.js');
    const base = new URL('../../dapp/pool-v2/garnish/', import.meta.url);
    let g = null;
    garnish = { prove: async (...a) => (g ??= await loadGarnish({ fetchBytes: async (n) => new Uint8Array(readFileSync(new URL(n, base))), threads: 1 })).prove(...a) };
  }
  const data = (n) => makeFileStore(resolve(dir, n));
  const meta = data('meta');
  const wallet = createPoolV2Wallet({
    root: sub('pool'), chainId: BigInt(C.chainId), pool: C.pool, deployBlock: BigInt(C.deployBlock), rpc, relay: null, prove, layout, garnish,
    // the next deposit number, kept across restarts
    store: extra.store ?? (await keptNumbers(meta)),
  });
  const eth = makeEthAccount({ rpc, rpcs, priv: sub('eth'), chainId: C.chainId, store: data('sends'), log, ...(C.maxFeeCapWei ? { maxFeeCapWei: BigInt(C.maxFeeCapWei) } : {}), ...(extra.now ? { now: extra.now } : {}) });

  let rate = extra.rate;
  if (!rate) {
    const call = (to, d) => rpc('eth_call', [{ to, data: d }, 'latest']);
    const feed = makeRateFeed({ sources: [chainlinkEthBtc({ call }), coinbaseEthBtc({ fetchImpl }), krakenEthBtc({ fetchImpl })], minSources: 2, log });
    await feed.refresh().catch(() => {});
    setInterval(() => feed.refresh().catch(() => {}), 30_000).unref();
    rate = () => feed.rate();
  }
  const service = makeSwapProvider({
    seed: sub('swaps'), chainId: C.chainId, pool: C.pool, escrow: C.escrow, deployBlock: BigInt(C.deployBlock), wallet, eth, rpc, btc, rate, policy: C.policy,
    stores: { swaps: data('swaps'), quotes: data('quotes'), meta }, finality: C.finality !== false, log,
    alert: (o) => log(o), ...(extra.now ? { now: extra.now } : {}),
  });
  const server = makeHttpServer({ handle: service.handle, origins: C.origins || [], trustProxy: !!C.trustProxy, clientIp: C.clientIp ?? null, proxySecret: extra.proxySecret ?? process.env.FB2_LP_PROXY_SECRET ?? '', limits: { default: [120, 60] }, log });
  await new Promise((ok) => server.listen(C.port ?? 8788, C.host ?? '127.0.0.1', ok));
  let busy = false;
  const timer = C.tickSecs === 0 ? null : setInterval(async () => { if (busy) return; busy = true; try { await service.tick(); } catch (e) { log({ level: 'error', msg: 'tick failed', error: String(e.message || e).slice(0, 200) }); } finally { busy = false; } }, (C.tickSecs ?? 15) * 1000);
  log({ level: 'info', msg: 'swap provider', port: server.address().port, ethAddress: eth.address, bitcoinAddress: btc.address, poolAddress: wallet.short });
  return { service, wallet, eth, btc, server, url: `http://127.0.0.1:${server.address().port}`, stop: () => { if (timer) clearInterval(timer); server.close(); } };
}

// wallet.js keeps one number (the next deposit) through a synchronous store: held in memory, written through to a file
async function keptNumbers(meta) {
  const kept = (await meta.get('numbers'))?.values ?? {};
  let writing = Promise.resolve();
  const flush = () => { writing = writing.then(() => meta.put({ id: 'numbers', values: kept })).catch((e) => log({ level: 'error', msg: 'the deposit number was not kept', error: String(e.message || e) })); };
  return { get: (k) => kept[k], set: (k, v) => { kept[k] = v; flush(); }, remove: (k) => { delete kept[k]; flush(); } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const keyHex = String(process.env.FB2_LP_KEY || '').trim().replace(/^0x/, '');
  delete process.env.FB2_LP_KEY;
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) { console.error('FB2_LP_KEY must be 64 hex characters (set it in the environment)'); process.exit(1); }
  const C = JSON.parse(readFileSync(resolve(process.env.FB2_LP_CONFIG || 'fastbridge-lp/v2/config.json'), 'utf8'));
  const nodes = String(process.env.FB2_LP_ETH_RPCS || '').split(',').map((u) => u.trim()).filter(Boolean);
  if (nodes.length) C.ethRpcs = nodes;
  if (process.env.PORT) C.port = Number(process.env.PORT);
  const p = await startProvider({ key: Uint8Array.from(Buffer.from(keyHex, 'hex')), config: C });
  log({ level: 'info', msg: 'fund it', ethAddress: p.eth.address, bitcoinAddress: p.btc.address, poolAddressLong: p.wallet.address });
}
