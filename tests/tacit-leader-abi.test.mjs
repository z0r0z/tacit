// The leader reads a landed block from the transaction's calldata, or from its trace when it was landed through another contract.
//   node tests/tacit-leader-abi.test.mjs
import assert from 'node:assert';
import { decodeLand, readLand, landCalldata, encode, selector, hexOf, listHash, listsMatch, landInputFromTrace } from '../tacit-leader/abi.mjs';
import { sha256, concatBytes } from '../dapp/vendor/tacit-deps.min.js';

const b = (n, v) => new Uint8Array(n).fill(v);
const lists = { leaves: b(64, 1), memos: b(10, 2), nullifiers: [hexOf(b(32, 3))], anchors: [hexOf(b(32, 4))], deposits: b(0, 0), exits: b(0, 0), hops: b(0, 0), claims: b(0, 0), blobs: b(0, 0), migrations: b(0, 0), migrationTotals: b(0, 0) };
const pv = b(32 * 19, 9), proof = b(40, 7);
const direct = landCalldata(pv, proof, lists);
const same = (c) => c && hexOf(c.publicValues) === hexOf(pv) && hexOf(c.proof) === hexOf(proof) && hexOf(c.lists.leaves) === hexOf(lists.leaves) && c.lists.nullifiers[0] === lists.nullifiers[0];
assert.ok(same(decodeLand(direct)), 'a direct land call');
// calls to other contracts are not land calls (readLand reads those through their trace)
const viaA = new Uint8Array([...selector('relay(address,bytes)'), ...encode(['address', 'bytes'], ['0x' + '11'.repeat(20), direct])]);
const viaB = new Uint8Array([...selector('execute(bytes)'), ...encode(['bytes'], [direct])]);
assert.equal(decodeLand(viaA), null, 'relay(address,bytes) calldata is not a land call');
assert.equal(decodeLand(viaB), null, 'nor is execute(bytes)');
assert.equal(decodeLand(new Uint8Array([...selector('transfer(address,uint256)'), ...b(64, 0)])), null, 'a call that is not a land is not one');
assert.equal(decodeLand(new Uint8Array([...selector('execute(bytes)'), ...b(8, 5)])), null, 'nor is junk');
// a land call is checked against the contract's Landed event and its own committed lists
const word = (v) => b(32, v);
const pvOf = (state, root) => { const x = new Uint8Array(32 * 19).fill(9); x.set(word(state), 32); x.set(word(root), 96); return x; };
// public values that commit the lists, as the block program's do (outputs in word 4, nullifiers in 5, hops in 12, word 15 zero)
const committed = (x, l) => {
  const te = new TextEncoder(), n = l.leaves.length / 32, items = new Uint8Array(64 * n);
  for (let i = 0; i < n; i++) { items.set(l.leaves.subarray(32 * i, 32 * i + 32), 64 * i); items.set(sha256(concatBytes(te.encode('tacit-block-memo-v1'), l.memos.subarray(1152 * i, 1152 * (i + 1)))), 64 * i + 32); }
  const put = (i, h) => x.set(Uint8Array.from(Buffer.from(h.slice(2), 'hex')), 32 * i);
  put(4, listHash(1, n, items)); put(5, listHash(2, l.nullifiers.length, concatBytes(...l.nullifiers.map((h) => Uint8Array.from(Buffer.from(h.slice(2), 'hex'))))));
  put(12, listHash(6, l.hops.length / 96, l.hops)); x.set(new Uint8Array(32), 32 * 15);
  return x;
};
lists.memos = b(2 * 1152, 2);
const realPv = committed(pvOf(0xaa, 0xbb), lists), unrelatedPv = pvOf(0xcc, 0xdd);
const real = landCalldata(realPv, proof, lists), unrelated = landCalldata(unrelatedPv, b(40, 1), { ...lists, leaves: b(64, 8) });
const expectReal = { state: hexOf(word(0xaa)), noteRoot: hexOf(word(0xbb)) };
assert.equal(decodeLand(unrelated, expectReal), null, 'a call that does not match the event is no block');
assert.equal(hexOf(decodeLand(real, expectReal).publicValues), hexOf(realPv), 'a direct call that matches the event');
assert.equal(decodeLand(real, { state: hexOf(word(0xaa)), noteRoot: hexOf(word(0xee)) }), null, 'a direct call whose note root is not the event\'s is refused');
// public values with other lists than the ones they commit are refused
assert.ok(listsMatch(realPv, lists), 'the real lists are the committed ones');
const altered = landCalldata(realPv, b(40, 1), { ...lists, leaves: b(64, 8) });
assert.equal(decodeLand(altered, expectReal), null, 'other lists than the committed ones');
assert.ok(!listsMatch(realPv, { ...lists, nullifiers: [hexOf(b(32, 6))] }), 'other nullifiers do not match');
assert.ok(!listsMatch(realPv, { ...lists, hops: b(96, 1) }), 'other hops do not match');
// a landing through another contract is read from the calls to the blocks contract in its trace
const BLK = '0x' + '42'.repeat(20), OTHER = '0x' + '11'.repeat(20), THIRD = '0x' + '33'.repeat(20);
const passed = new Uint8Array([...selector('execute(bytes)'), ...encode(['bytes'], [altered])]);
const frame = (type, to, input, more = {}) => ({ type, to, input: hexOf(input), ...more });
const trace = frame('CALL', OTHER, passed, { calls: [
  frame('CALL', BLK, altered, { error: 'execution reverted' }),
  frame('DELEGATECALL', BLK, altered),
  frame('CALLCODE', BLK, altered),
  frame('STATICCALL', BLK, altered),
  frame('CALL', THIRD, passed, { error: 'execution reverted', calls: [frame('CALL', BLK, altered)] }),
  frame('CALL', THIRD, new Uint8Array(0), { calls: [frame('CALL', BLK.toUpperCase().replace('0X', '0x'), real)] })] });
const inputs = landInputFromTrace(trace, BLK);
assert.deepEqual(inputs, [hexOf(real)], 'the call that took effect');
const same2 = (c) => c && hexOf(c.publicValues) === hexOf(realPv) && c.lists.nullifiers[0] === lists.nullifiers[0];
let asked = 0;
const traceOf = async () => { asked++; return trace; };
assert.ok(same2(await readLand({ to: BLK.toUpperCase().replace('0X', '0x'), input: hexOf(real) }, expectReal, { blocks: BLK, traceOf })), 'sent straight to the contract');
assert.equal(asked, 0, 'and needs no trace');
assert.equal(await readLand({ to: BLK, input: hexOf(altered) }, expectReal, { blocks: BLK, traceOf }), null, 'a direct call that cannot be read is none');
for (const to of [OTHER, null]) assert.ok(same2(await readLand({ to, input: hexOf(passed) }, expectReal, { blocks: BLK, traceOf })), 'through another contract, or a creation: from the trace');
assert.equal(asked, 2);
await assert.rejects(readLand({ to: OTHER, input: hexOf(real) }, expectReal, { blocks: BLK, traceOf: async () => ({ type: 'CALL', to: OTHER, input: '0x' }) }), /trace does not show/, 'needs a trace that shows it');
await assert.rejects(readLand({ to: OTHER, input: hexOf(real) }, expectReal, { blocks: BLK, traceOf: async () => { throw new Error('no node'); } }), /no node/);
console.log('leader abi: all passed');
