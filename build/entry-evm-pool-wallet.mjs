// Standalone private-ETH wallet for the Tacit EVM pool (docs/EVM-POOL.md), as one ES module with no imports: the
// wallet (dapp/evm-pool-wallet.js), Poseidon, and a prove worker with snarkjs 0.7.6 started from a Blob. Built by
// build/build-evm-pool-wallet.mjs into dapp/evm-pool/tacit-evm-pool-wallet.js.
//
//   const w = await makeEvmPoolWallet({ provider, chainId, identityKey, artifacts: { wasm, zkey, vk }, relay? });
//   await w.sync()                  → { balance, notes, leaves, block }
//   w.balance()                     → wei (from the last sync)
//   w.address                       → the Secret Sats address (bp1…) others pay privately
//   w.receive.address               → the private ETH address (any plain transfer lands in the pool)
//   await w.receive.waiting()       → wei at the private ETH address, not yet swept
//   await w.receive.sweep()         → sweeps it from the user's wallet, no fee   → tx hash
//   await w.deposit(wei)            → deposits from the user's wallet            → tx hash
//   await w.depositTo(bp1, wei)     → deposits to someone else's bp1… address    → tx hash
//   await w.send(bp1, wei)          → private payment                            → tx hash
//   await w.withdraw(0x…, wei)      → out of the pool to any address             → tx hash
//   await w.withdrawStealth({ to, amount, pq? }) → stealth exit from an ETH pool (scheme 1, or ERC-8441 scheme 3
//                                     with pq: true): one withdraw-and-call pays a fresh one-time address and announces
//                                     it in the same transaction. Off by default. A token pool refuses it.   → { hash, to, announce, kept }
//   await w.quote(gas?)             → the relayer's { fee, receiveMin, … }, priced for a spend burning `gas` when given
//                                     (needs relay)
//   await w.bridgeOut(l2, wei, { l2Rpc }) → from the Ethereum pool to this wallet's private ETH address on Base
//                                     (8453) or Robinhood Chain (4663, needs l2Rpc) via the canonical bridge
//                                     (needs relay)                              → tx hash
//   await w.toV1(wei, commit, { via }) → from the Ethereum pool into a V1 tETH note (wei a multiple of 1e10;
//                                     commit = V1's own wrap commitment, confidential-pool-ux buildWrap(...).commit;
//                                     the V1 wallet then settles it as any wrap)   → tx hash
//   await w.held()                  → escrows and wrap boxes a bridgeOut or toV1 paid that were not run: [{ box, kind, amount, late, … }]
//   await w.finishHeld(box)         → finishes one from the user's wallet (or, past its deadline, returns it) → { hash, refunded }
//                                     Pass a `store` that lasts: what opens a box is kept there.
//   await w.backfill()              → with `partial`: reads the history before the catch-up point and returns what sync() does;
//                                     `behind` is null once the balance is whole, still set if that history could not be read
//   await w.rescan()                → rebuilds the synced state from chain logs alone (no keeper feed)
//   await w.setArtifacts({ wasm, zkey, vk }) → the proving files, if not given at open
//   w.terminate()                   → stops the built-in prove worker; a `prove` you passed is left alone
//   w.unanswered(kind, to, wei)     → a sentence for the form of a 'send', 'withdraw' or 'bridge' (to: the chain id) asked for with
//                                     `once` before and never answered for, else ''
//   w.lastPress(hash)               → a sentence when `hash` is the payment of an earlier call, found by `once`, else ''
// Each action takes an optional last argument { via: 'self' | 'relay', maxFee, onStep(msg), once }. Without `relay`
// everything is proved here and submitted by `provider`; with it, send and withdraw go through that keeper unless
// via: 'self', and confirmed history is read from the keeper's /events feed, checked against the pool before it is
// kept. maxFee (wei) is the most a relayed spend may pay the relayer, the fee the caller showed: a dearer quote is
// refused before anything is signed, with an error whose `feeMoved` is the new fee.
// once: true for what a person pressed a button for (send, withdraw, bridgeOut). A relay's answer can be lost after it
// has sent the payment. With `once` such a payment is kept in `store`, and the same one asked for again is that one,
// not another: an error with `again` means just that, so leave the form as it is and let them press again.
//
// provider:    an EIP-1193 provider on `chainId` (the user's wallet); it signs and, unless `rpc` is given, reads.
//              Opening does not ask it to connect; the first action that sends does. Optional with `rpc` for a
//              view-only wallet.
// identityKey: the 32-byte Tacit identity key (Uint8Array or 0x hex). Keys, notes and the private ETH address all
//              derive from it; nothing that can spend leaves this module.
// artifacts:   the ceremony's transact.wasm and transact_final.zkey (bytes) and transact_vk.json (bytes, string or
//              object), or an async function returning them, called the first time an action proves; or nothing,
//              then w.setArtifacts(...) before proving. Address, balance and sync never need them. Each file is
//              checked against PIN before use.
// prove:       async (input) => ({ proof, publicSignals }), as snarkjs.groth16.fullProve answers: the caller's own prover, used
//              instead of the worker, e.g. in Node, which has no Worker global. Leave out `artifacts` then. The caller checks
//              its own proving files against PIN and verifies each proof: here only the proof's shape and its public signals
//              are checked. Run the prover yourself: it sees which notes a spend uses, their amounts and their nullifier keys.
// relay:       a keeper base, …/evm-pool/keeper.   rpc: URL or URLs to read from instead of the provider.
// chainId:     1, 8453, 4663 or 4326 (MegaETH: the core pool only, no move to or from it with bridgeOut); another chain
//              with the suite takes deployBlock (and logChunk, the block range of one log read, 5000 by default).
// store:       { get(k), set(k, v) } to keep the synced (view-level) state across loads.
// partial:     true starts a wallet with nothing read at the pool's newest catch-up point (docs/EVM-POOL.md), so the first
//              sync() is quick. Until backfill() has read the history before it, sync() returns `behind` ({ size, block },
//              the point), and the balance and spends leave out the notes from before it: show such a balance as unfinished.

import { poseidon2 } from 'poseidon-lite/poseidon2';
import { poseidon3 } from 'poseidon-lite/poseidon3';
import { poseidon4 } from 'poseidon-lite/poseidon4';
import { poseidon5 } from 'poseidon-lite/poseidon5';
import { poseidon7 } from 'poseidon-lite/poseidon7';
import { makeEvmPoolZk, publicSignals as signalsOf } from '../dapp/evm-pool-zk.js';
import { evmPoolKeys, makeEvmPoolWallet as makeCore, jsonRpc, lastPress } from '../dapp/evm-pool-wallet.js';
import { vkHash, encodeProof } from '../dapp/evm-pool-zk-prover.js';
import WORKER_SRC from 'evm-pool-worker-source';

export const POOL = '0x000000c2A20657CE25f2Ba99737933D031AFBEE9';
export const ROUTER = '0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5';
export const CHAINS = { 1: { deployBlock: 26069245 }, 8453: { deployBlock: 51864014 }, 4663: { deployBlock: 73991661 }, 4326: { deployBlock: 28397750, logChunk: 100000 } };
export const PIN = {
  wasm_sha256: '02dd5e84970e5bc629a7a3cd4d7eae5fc9ca05579fa22c9b39b5ea70c8d8a6c1',
  zkey_sha256: '40758061a0786fb0bdc5e5dec4c354bbf85fc106f7412716e25e781af4e79c4b',
  vk_hash: '43d11e6e1607e1ea7f3980c9bca91beed95e2e80d173d0873189e99d402e5757',
};

const P = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5, 7: poseidon7 };
const zk = makeEvmPoolZk({ poseidon: (xs) => P[xs.length](xs) });

const hexOf = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const bytesOf = (x) => (x instanceof Uint8Array ? x : x instanceof ArrayBuffer ? new Uint8Array(x) : null);
const sha256 = async (b) => hexOf(await crypto.subtle.digest('SHA-256', b));

async function checkedArtifacts({ wasm, zkey, vk }) {
  const w = bytesOf(wasm), z = bytesOf(zkey);
  if (!w || !z) throw new Error('artifacts.wasm and artifacts.zkey must be bytes');
  if ((await sha256(w)) !== PIN.wasm_sha256) throw new Error('transact.wasm does not match the ceremony pin');
  if ((await sha256(z)) !== PIN.zkey_sha256) throw new Error('transact_final.zkey does not match the ceremony pin');
  const v = typeof vk === 'string' ? JSON.parse(vk) : bytesOf(vk) ? JSON.parse(new TextDecoder().decode(bytesOf(vk))) : vk;
  if (vkHash(v) !== PIN.vk_hash) throw new Error('the verification key does not match the ceremony pin');
  return { wasm: w, zkey: z, vk: v };
}

function startProver(art) {
  const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
  const worker = new Worker(url);
  URL.revokeObjectURL(url);
  let id = 0;
  const waiting = new Map();
  worker.onmessage = ({ data }) => { const w = waiting.get(data.id); if (!w) return; waiting.delete(data.id); data.ok ? w.resolve(data) : w.reject(new Error(data.error)); };
  worker.onerror = (e) => { for (const w of waiting.values()) w.reject(new Error(e.message || 'prove worker failed')); waiting.clear(); };
  const call = (msg) => new Promise((resolve, reject) => { const i = ++id; waiting.set(i, { resolve, reject }); worker.postMessage({ ...msg, id: i }); });
  const ready = call({ op: 'init', wasm: art.wasm, zkey: art.zkey, vk: art.vk });
  return {
    prove: async (input) => { await ready; const r = await call({ op: 'prove', input }); return { proof: r.proof, publicSignals: r.publicSignals }; },
    terminate: () => worker.terminate(),
  };
}

export async function makeEvmPoolWallet({ provider = null, chainId, identityKey, artifacts = null, relay = null, rpc = null, store = null, confirmations = 3, deployBlock = null, logChunk = null, partial = false, prove = null }) {
  if (provider && !provider.request) throw new Error('provider must be an EIP-1193 provider');
  if (!provider && !rpc) throw new Error('give a provider, or rpc for a view-only wallet');
  if (prove != null && typeof prove !== 'function') throw new Error('prove must be a function');
  const id = Number(chainId);
  const read = rpc ? jsonRpc(rpc) : (method, params = []) => provider.request({ method, params });
  if (Number(BigInt(await read('eth_chainId'))) !== id) throw new Error(`the RPC is not on chain ${id}`);
  const key = typeof identityKey === 'string' ? Uint8Array.from(identityKey.replace(/^0x/, '').match(/../g).map((h) => parseInt(h, 16))) : identityKey;
  if (!(key instanceof Uint8Array) || key.length !== 32) throw new Error('identityKey must be 32 bytes');

  // The prover starts the first time an action proves, from the files given now, later, or by the loader.
  let art = artifacts && typeof artifacts !== 'function' ? await checkedArtifacts(artifacts) : null;
  const loader = typeof artifacts === 'function' ? artifacts : null;
  let prover = null;
  const getProver = async () => {
    if (prover) return prover;
    if (!art) {
      if (!loader) throw new Error('the proving files are not set: pass artifacts or call setArtifacts');
      art = await checkedArtifacts(await loader());
    }
    return (prover = startProver(art));
  };
  const proveOwn = async (input) => {
    // Read before the prover has the input: one that rewrote it could otherwise send a deposit to a note of its own.
    const want = signalsOf(input);
    const { proof, publicSignals } = (await prove(input)) ?? {};
    const reads = (f) => { try { return f(); } catch { return false; } };
    if (!Array.isArray(publicSignals) || !reads(() => encodeProof(proof))) throw new Error('prove must answer { proof, publicSignals } in the format of snarkjs');
    if (publicSignals.length !== want.length || !reads(() => want.every((x, i) => BigInt(x) === BigInt(publicSignals[i])))) throw new Error('the prover answered for another statement');
    return { proof, publicSignals: want };
  };

  let from = null;
  const signer = provider && {
    get address() { return from; },
    async ready() {
      if (from) return;
      if (Number(BigInt(await provider.request({ method: 'eth_chainId' }))) !== id) throw new Error(`the wallet is not on chain ${id}`);
      from = (await provider.request({ method: 'eth_requestAccounts' }))[0];
    },
    async send({ to, data, value }) {
      await this.ready();
      return provider.request({ method: 'eth_sendTransaction', params: [{ from, to, data, value: '0x' + BigInt(value).toString(16) }] });
    },
  };

  const keys = evmPoolKeys(zk, key);
  const w = makeCore({
    zk, keys, keeper: relay, store, signer, partial, prove: prove ? proveOwn : async (input) => (await getProver()).prove(input),
    chain: { chainId: id, pool: POOL, router: ROUTER, rpc: read, deployBlock: deployBlock ?? CHAINS[id]?.deployBlock ?? 0, logChunk: logChunk ?? CHAINS[id]?.logChunk, confirmations },
  });
  let last = null;
  const opts = (o = {}) => ({ via: o.via ?? null, maxFee: o.maxFee ?? null, onStep: o.onStep ?? (() => {}), once: o.once ?? false });
  return {
    address: w.address,
    sync: async () => (last = await w.sync()),
    balance: () => (last ? last.balance : 0n),
    notes: () => w.notes(),
    receive: {
      address: w.receiveBox,
      waiting: () => w.waiting(),
      sweep: (o) => w.sweep(opts(o)),
    },
    deposit: (wei, o) => w.deposit({ amount: wei, ...opts(o) }),
    depositTo: (to, wei, o) => w.depositTo({ to, amount: wei, ...opts(o) }),
    send: (to, wei, o) => w.send({ to, amount: wei, ...opts(o) }),
    withdraw: (to, wei, o) => w.withdraw({ to, amount: wei, ...opts(o) }),
    withdrawStealth: (a) => w.withdrawStealth(a),
    unanswered: (kind, to, wei) => w.unanswered(kind, to, wei),
    lastPress: (hash) => lastPress(hash),
    quote: (gas) => w.quote(gas),
    bridgeOut: (toChainId, wei, o = {}) => w.bridgeOut({ toChainId, amount: wei, l2Rpc: o.l2Rpc ? jsonRpc(o.l2Rpc) : null, maxFee: o.maxFee ?? null, onStep: o.onStep ?? (() => {}), once: o.once ?? false }),
    toV1: (wei, commit, o = {}) => w.toV1({ amount: wei, commit, ...opts(o) }),
    held: () => w.held(),
    finishHeld: (box, o) => w.finishHeld(box, opts(o)),
    backfill: async () => { await w.backfill(); return (last = await w.sync()); },
    rescan: async () => (last = await w.rescan()),
    setArtifacts: async (a) => { art = await checkedArtifacts(a); prover?.terminate(); prover = null; },
    terminate: () => { prover?.terminate(); prover = null; },
  };
}
