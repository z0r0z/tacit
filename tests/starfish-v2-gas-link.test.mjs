// Gas link (H5): a deposit or forced entry sent from a fresh one-time address is refused when the ETH for its gas came from a wallet tied to
// the user or from an ERC-6538 registrant, refused when that cannot be read, and said before confirming where the network cannot show it.
import assert from 'node:assert/strict';
import { __test as T } from '../dapp/starfish-v2-wallet.js';

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const topic = (a) => '0x' + a.slice(2).padStart(64, '0');
const SYS = '0xfffffffffffffffffffffffffffffffffffffffe';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const ONE_TIME = '0x' + '5a'.repeat(20), MAIN = '0x' + 'aa'.repeat(20), REG = '0x' + 'bb'.repeat(20), CLEAN = '0x' + 'cc'.repeat(20);
const chain = '0x' + '11'.repeat(20), registry = '0x6538e6bf4b0ebd30a8ea093027ac2422ce5d6538';
const ethLog = (from, to = ONE_TIME, address = SYS) => ({ address, topics: [TRANSFER, topic(from), topic(to)], data: '0x' + word(1) });
const registered = new Set([REG.slice(2)]);
let filters = [], sent = [];
const base = (logs, extra = {}) => T.configure({
  owner: ONE_TIME, chainId: 11155111, contracts: { chain, registry }, ethTransferLogsFrom: 11_856_337,
  oneTime: async (who) => who === ONE_TIME, linked: () => [{ address: MAIN, why: 'your connected wallet' }],
  getLogs: async (f) => { filters.push(f); if (logs instanceof Error) throw logs; return logs; },
  read: async (to, data) => (to === registry && registered.has(data.slice(34, 74)) ? '0x' + word(32) + word(65) : '0x' + word(32) + word(0)),
  sendTx: async (tx) => { sent.push(tx); return '0x' + 'ee'.repeat(32); },
  ...extra,
});
globalThis.__tacitV2 = { node: 'http://127.0.0.1:1' };

// the filter: EIP-7708 ETH transfer logs to this address, from the block the network has them
base([]);
assert.deepEqual(await T.checkGasLink(), []);
assert.deepEqual(filters[0], { address: SYS, topics: [TRANSFER, null, topic(ONE_TIME)], fromBlock: '0x' + (11_856_337).toString(16), toBlock: 'latest' });

// gas from a wallet tied to the user: refused, and nothing reaches Ethereum
base([ethLog(MAIN)]); sent = [];
await assert.rejects(T.checkGasLink(), /came from your connected wallet .*Nothing was sent/);
await assert.rejects(T.force(null, new Uint8Array(40)), /links the two/);
assert.equal(sent.length, 0, 'a refused forced entry never reaches the wallet');

// gas from an ERC-6538 registrant (scheme 1 or 3): refused
base([ethLog(CLEAN), ethLog(REG)]);
await assert.rejects(T.checkGasLink(), /ERC-6538 registry/);

// gas from a wallet nothing ties to the user: sent
base([ethLog(CLEAN)]); sent = [];
assert.deepEqual(await T.checkGasLink(), []);
await T.force(null, new Uint8Array(40));
assert.equal(sent.length, 1);

// a log some other contract emitted with the same shape is not an ETH transfer
base([ethLog(MAIN, ONE_TIME, '0x' + '99'.repeat(20))]);
assert.deepEqual(await T.checkGasLink(), []);

// a read that fails, or no log reader at all: refused (fail closed)
base(new Error('rpc down'));
await assert.rejects(T.checkGasLink(), /Could not read where the ETH for gas/);
base([], { getLogs: null });
await assert.rejects(T.checkGasLink(), /Could not read/);

// a network with no ETH transfer logs yet: a warning the user confirms before anything is sent
base([], { ethTransferLogsFrom: null }); sent = [];
const [w] = await T.checkGasLink();
assert.match(w, /does not log plain ETH transfers yet/);
await assert.rejects(T.force(null, new Uint8Array(40), { confirm: async (info) => (assert.deepEqual(info.gasLink, [w]), false) }), /Cancelled/);
assert.equal(sent.length, 0);
await T.force(null, new Uint8Array(40), { confirm: async () => true });
assert.equal(sent.length, 1);

// an account that is not fresh, or a page that names none: never read
filters = [];
base([ethLog(MAIN)], { owner: MAIN });
assert.deepEqual(await T.checkGasLink(), []);
base([ethLog(MAIN)], { oneTime: undefined });
assert.deepEqual(await T.checkGasLink(), []);
assert.deepEqual(await T.checkGasLink({ oneTime: false }), []);
assert.equal(filters.length, 0);
// the page may name the account fresh for one call
base([ethLog(MAIN)], { oneTime: undefined });
await assert.rejects(T.checkGasLink({ oneTime: true }), /your connected wallet/);

console.log('starfish v2 gas link: ok');

// a deposit from a fresh address funded by the user's wallet stops before the node or the wallet is asked anything
{
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(String(url)); throw new Error('no node'); };
  base([ethLog(MAIN)]); sent = [];
  await assert.rejects(T.deposit({ shortAddress: () => 'tacit2:' + 'ab'.repeat(32) }, 1, 300_000n, { confirm: async () => true }), /your connected wallet/);
  assert.deepEqual([asked.length, sent.length], [0, 0]);
  console.log('starfish v2 gas link (deposit): ok');
}
