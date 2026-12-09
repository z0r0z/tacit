import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { __test as T } from '../dapp/starfish-v2-wallet.js';

const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const sha = (b) => createHash('sha256').update(b).digest();
const u64 = (n) => { const o = Buffer.alloc(8); o.writeBigUInt64BE(BigInt(n)); return o; };
const lh = (tag, n, items) => sha(Buffer.concat([Buffer.from('tacit-v2-list'), Buffer.from([tag]), u64(n), items]));
const word = (n) => BigInt(n).toString(16).padStart(64, '0');

// a block with one output, two nullifiers, no deposits, and the Published log the contract would hold for it
const leaf = Buffer.alloc(32, 7), memo = Buffer.alloc(1152, 9), nfs = [Buffer.alloc(32, 1), Buffer.alloc(32, 2)], root = Buffer.alloc(32, 5);
const block = { height: 3, noteRoot: hex(root), leaves: [hex(leaf)], memos: [hex(memo)], nullifiers: nfs.map(hex), deposits: [] };
function log(b = block) {
  const pv = Buffer.alloc(32 * 17);
  root.copy(pv, 96);
  lh(1, 1, Buffer.concat([leaf, sha(Buffer.concat([Buffer.from('tacit-v2-memo'), memo]))])).copy(pv, 128);
  lh(2, 2, Buffer.concat(nfs)).copy(pv, 160);
  lh(4, 0, Buffer.alloc(0)).copy(pv, 224);
  const data = Buffer.concat([Buffer.from(word(64), 'hex'), Buffer.alloc(32), Buffer.from(word(pv.length), 'hex'), pv]);
  return { topics: [T.PUBLISHED_TOPIC, '0x' + word(b.height)], data: hex(data) };
}
const chain = '0x' + '11'.repeat(20);
const cfgWith = (logs) => T.configure({ getLogs: async () => logs, contracts: { chain } });

cfgWith([log()]);
await T.verifyBlocks([block]);
await assert.rejects(T.verifyBlocks([{ ...block, nullifiers: [hex(nfs[0])] }]), /nullifiers/, 'a node that hides a spend (or marks one) is caught');
await assert.rejects(T.verifyBlocks([{ ...block, nullifiers: [hex(nfs[0]), hex(Buffer.alloc(32, 3))] }]), /nullifiers/);
await assert.rejects(T.verifyBlocks([{ ...block, noteRoot: hex(Buffer.alloc(32, 6)) }]), /note root/);
await assert.rejects(T.verifyBlocks([{ ...block, memos: [hex(Buffer.alloc(1152, 1))] }]), /outputs/);
await assert.rejects(T.verifyBlocks([{ ...block, leaves: [], memos: [] }]), /outputs/);
cfgWith([]);
await assert.rejects(T.verifyBlocks([block]), /no record of block 3/, 'a height the chain has no log for is not accepted');
T.configure({ getLogs: null });
await assert.rejects(T.verifyBlocks([block]), /cannot read/, 'no log reader: fail closed');

// the first payout address a seed commits to is the only one it may commit to again
T.checkExodusPayout(null, '0x' + 'aa'.repeat(20));
T.checkExodusPayout('0x' + 'AA'.repeat(20), '0x' + 'aa'.repeat(20));
assert.throws(() => T.checkExodusPayout('0x' + 'aa'.repeat(20), '0x' + 'bb'.repeat(20)), /already committed.*earliest commitment/);

// forced-entry size boundary
T.checkForcedFits(new Uint8Array(T.MAX_FORCED_LEN));
assert.throws(() => T.checkForcedFits(new Uint8Array(T.MAX_FORCED_LEN + 1)), /Nothing was sent/);
assert.equal(T.MAX_FORCED_LEN, 126_976);

// force: a node that is down never stops the Ethereum transaction; an oversize payload never gets that far
{
  const sent = [];
  T.configure({ sendTx: async (tx) => { sent.push(tx); return '0x' + '00'.repeat(32); }, contracts: { chain } });
  globalThis.__tacitV2 = { node: 'http://127.0.0.1:1' };
  const r = await T.force(null, new Uint8Array(40));
  assert.equal(sent.length, 1);
  assert.equal(r.nodeCheck, 'failed');
  await assert.rejects(T.force(null, new Uint8Array(T.MAX_FORCED_LEN + 1)), /over the/);
  assert.equal(sent.length, 1);
}

// an eviction is posted again, a refusal for good is not
assert.equal(T.needsRepost({ status: 'refused', error: 'the mempool is full, and a spend worth more to the leader took its place' }), true);
assert.equal(T.needsRepost({ status: 'missing' }), true);
assert.equal(T.needsRepost({ status: 'refused', error: 'the proof does not verify' }), false);
assert.equal(T.needsRepost({ status: 'queued' }), false);

// coverage: the primary deployment is always counted, a host's addition is a visible warning and never replaces one
T.configure({ chainId: 1, contracts: { chain: '0x0000000000000c9e1d42cbd694a1dd3715e22d83' }, exodusDeployments: () => [] });
assert.deepEqual([T.exodusCoverage().count, T.exodusCoverage().warnings], [1, []]);
const extra = { chainId: 8453, lander: '0x' + '22'.repeat(20), tac: '0x' + '01'.repeat(20), switchedTac: '0x' + '02'.repeat(20), dai: '0x' + '03'.repeat(20), wsteth: '0x' + '04'.repeat(20) };
T.configure({ exodusDeployments: () => [extra] });
const c = T.exodusCoverage();
assert.equal(c.count, 2);
assert.match(c.warnings[0], /added by the host/);
T.configure({ contracts: { chain: '0x' + '33'.repeat(20) }, exodusDeployments: () => [] });
assert.match(T.exodusCoverage().warnings.join(' '), /Pinned deployment/, 'a changed primary is a warning');
// a typed exit address: all-lower or all-upper is taken, mixed case must be its checksum; a declined confirm sends nothing
{
  const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
  T.configure({ keccak: keccak_256 });
  const a = '0x' + 'ab'.repeat(20), good = T.checksumAddress(a);
  T.checkTypedAddress(a); T.checkTypedAddress(good);
  const bad = good.replace(/[a-f]/, (ch) => ch.toUpperCase()) === good ? good.replace(/[A-F]/, (ch) => ch.toLowerCase()) : good.replace(/[a-f]/, (ch) => ch.toUpperCase());
  assert.throws(() => T.checkTypedAddress(bad), /bad checksum/);
  await assert.rejects(T.confirmSpend({ confirm: async () => false }, {}), /Nothing was sent/);
  await T.confirmSpend({ confirm: async () => true }, {});
}
console.log('starfish v2 wallet guards: ok');
