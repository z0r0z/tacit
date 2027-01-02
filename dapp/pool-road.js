// The private road for the private-pool wallets a page makes (evm-pool-wallet.js), as /pay/eth/ gives its own.
// A relay asked in the open sees the address of whoever pays next to what is paid: the recipient, the amount, the moment a fee was asked for, the receive box it is told to watch. A node asked in the
// open sees the same address next to the payment's hash, the notes it spent or the box. So what goes to a relay goes through a forwarder or not at all, and a read that names something of the
// person's own goes to the wallet-read gateway (private-route.js). What is the same for everyone, the pool's logs and the chain's head, is asked of the nodes as before.
import { keeperFetch, walletRpcFetch, namesNoteOrTx } from './private-route.js';

// what a wallet asks about its own: isSpent(bytes32[]) of the notes of a payment it is making; balanceOf(address) and receiveCount(address) of an address that is used once (a swap's escrow, a
// receive box). The same of ether is eth_getBalance: the pool wallets read no other kind of address by it
const OWN_CALLS = ['0x360b378b', '0x70a08231', '0xcc09cecd'];
const callsOf = (body) => { try { const j = JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body)); return (Array.isArray(j) ? j : [j]).filter((c) => c && typeof c === 'object'); } catch { return []; } };
// a log read that looks for something by name (a swap's own escrow), not for every event of a contract
const byName = (c) => c.method === 'eth_getLogs' && (c.params?.[0]?.topics || []).slice(1).some((t) => t != null);
const everyones = (c) => c.method === 'eth_blockNumber' || c.method === 'eth_getBlockByNumber' || (c.method === 'eth_getLogs' && !byName(c));

/// Whether a read names a payment of the person's own: such a one is never asked of a node in the open, and fails when the road does.
export const namesPayment = (body) => namesNoteOrTx(body) || callsOf(body).some((c) => byName(c) || c.method === 'eth_getBalance' || (c.method === 'eth_call' && OWN_CALLS.includes(String(c.params?.[0]?.data ?? c.params?.[0]?.input ?? '').toLowerCase().slice(0, 10))));

/// The fetch for a pool wallet's chain reader.
export function poolReads(chainId) {
  const road = walletRpcFetch(chainId, { sensitive: namesPayment });
  return (url, init = {}) => { const calls = callsOf(init.body); return calls.length && calls.every(everyones) ? globalThis.fetch(url, init) : road(url, init); };
}

// A relay on this machine is a developer's or a test's: no forwarder can reach it, and there is no one to hide from.
const onThisMachine = (url) => { try { return /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(new URL(url).hostname); } catch { return false; } };
/// The fetch for the relay at `url`.
export const relayFetchOf = (url) => (onThisMachine(url) ? (u, i) => globalThis.fetch(u, i) : keeperFetch);

/// What a page takes in place of the wallet module's own: a wallet whose relay is asked by the road, and the chain reader to give it (`chain.rpc`).
export const onRoad = (wm) => ({
  makeEvmPoolWallet: (o) => wm.makeEvmPoolWallet({ fetchImpl: relayFetchOf(o.keeper), ...o }),
  poolRpc: (c) => wm.jsonRpc(c.rpc, poolReads(c.chainId)),
});
