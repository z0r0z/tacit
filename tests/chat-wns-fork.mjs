// Claim a .wei name with exactly the bytes the chat page sends, against the real contract on a fork of mainnet:
//   anvil --fork-url <rpc> --port 8547 ; node tests/chat-wns-fork.mjs
import assert from 'node:assert/strict';
import { WNS, available, canUse, commitData, commitmentOf, committedAt, ether, price, primaryData, revealData, tokenId, validLabel } from '../dapp/chat/wns.js';

const RPC = process.env.FORK_RPC || 'http://127.0.0.1:8547';
const rpc = async (method, params = []) => {
  const j = await (await fetch(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
};
const read = (data) => rpc('eth_call', [{ to: WNS, data }, 'latest']);
const send = async (from, data, value = 0n) => {
  const h = await rpc('eth_sendTransaction', [{ from, to: WNS, data, value: '0x' + value.toString(16) }]);
  let r; while (!(r = await rpc('eth_getTransactionReceipt', [h]))) await new Promise((x) => setTimeout(x, 200));
  return r.status === '0x1';
};
const later = async (seconds) => { await rpc('evm_increaseTime', [seconds]); await rpc('evm_mine'); };

const me = '0x' + '7a'.repeat(19) + '01', other = '0x' + '7a'.repeat(19) + '02';
for (const a of [me, other]) { await rpc('anvil_impersonateAccount', [a]); await rpc('anvil_setBalance', [a, '0xde0b6b3a7640000']); }
const label = 'tacit-chat-' + Date.now().toString(36), secret = '0x' + 'ab'.repeat(32);
assert.ok(validLabel(label));
assert.equal(await available(read, label), true);
const cost = await price(read, label);
console.log('price', ether(cost));
const commitment = commitmentOf(label, me, secret);
// the commitment worked out here is the one the contract works out
const view = await read((await import('../dapp/vendor/tacit-deps.min.js')).bytesToHex((await import('../dapp/vendor/tacit-deps.min.js')).keccak_256(new TextEncoder().encode('makeCommitment(string,address,bytes32)'))).slice(0, 8).replace(/^/, '0x') + (0x60).toString(16).padStart(64, '0') + me.slice(2).padStart(64, '0') + secret.slice(2) + label.length.toString(16).padStart(64, '0') + Buffer.from(label).toString('hex').padEnd(64, '0'));
assert.equal(view, commitment);
assert.ok(await send(me, commitData(commitment)));
assert.ok(await committedAt(read, commitment) > 0);
assert.equal(await send(me, revealData(label, secret), cost).catch(() => false), false, 'too early is refused');
await later(61);
assert.equal(await send(other, revealData(label, secret), cost).catch(() => false), false, 'another wallet cannot use the commitment');
assert.ok(await send(me, revealData(label, secret), cost));
assert.equal(await available(read, label), false);
assert.equal(await canUse(read, label, me), true);
assert.equal(await canUse(read, label, other), false);
assert.equal(await send(other, primaryData(tokenId(label))).catch(() => false), false);
assert.ok(await send(me, primaryData(tokenId(label))));
const reverse = await read('0x9af8b7aa' + me.slice(2).padStart(64, '0'));
assert.equal(Buffer.from(reverse.slice(130, 130 + Number('0x' + reverse.slice(66, 130)) * 2), 'hex').toString(), label + '.wei');
console.log('claimed and set:', label + '.wei');
