// The checks before a payment or a deposit in tools/praxis-signet.mjs and dapp/praxis/signet/gate.js, offline:
// the chain and the explorer are stand-ins.
//
//   node tests/praxis-tools.test.mjs
import assert from 'node:assert/strict';
import { assertMine, assertDeposit, verifyShare } from '../tools/praxis-signet.mjs';
import { hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { SELECTOR, claimPlan, sharedHeight, reverseHex } from '../dapp/praxis/signet/gate.js';

const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const POOL = '0x' + '11'.repeat(20), GATE = '0x' + '22'.repeat(20), RELAY = '0x' + '33'.repeat(20);
const ME = '0x' + 'aa'.repeat(20), OTHER = '0x' + 'bb'.repeat(20), NONE = '0x' + '00'.repeat(20);
const KEY = 'cd'.repeat(32), TIP = 'ab'.repeat(31) + 'cd';
const lock = ({ holder = NONE, reserver = POOL, deposit = 0, redeem = 0 } = {}) => '0x' + word(holder) + word(0) + word(reserver) + word(deposit) + word(redeem);

// a node whose answers depend on the block tag
function node({ chainId = 11155111, booker = ME, final = lock(), latest = final, tip = TIP, size = 10000 } = {}) {
  return async (_url, { body }) => {
    const { method, params } = JSON.parse(body);
    let result = '0x' + chainId.toString(16);
    if (method === 'eth_call') {
      const [{ data }, tag] = params, selector = data.slice(2, 10);
      result = {
        [SELECTOR.poolLocks]: '0x' + word(GATE), [SELECTOR.size]: '0x' + word(size), [SELECTOR.bookedBy]: '0x' + word(tag === 'finalized' ? booker : ME),
        [SELECTOR.locks]: tag === 'finalized' ? final : latest, [SELECTOR.relay]: '0x' + word(RELAY),
        [SELECTOR.tipHeight]: '0x' + word(100), [SELECTOR.tip]: '0x' + tip,
      }[selector];
    }
    return { json: async () => ({ result }) };
  };
}

let passed = 0;
const test = async (name, run) => { await run(); passed++; console.log('  ok  ', name); };

const signet = { hashAt: async (height) => (height === 100 ? reverseHex(TIP) : 'ee'.repeat(32)) };
const deposit = (over = {}, args = {}) => assertDeposit({ rpc: 'x', pool: POOL, account: ME, outputKey: KEY, sats: 10000, chain: signet, fetchImpl: node(over), ...args });

await test('a final booking of an open lock is paid', () => deposit());
await test('a deposit is refused when', async () => {
  await assert.rejects(deposit({ chainId: 1 }), /not Sepolia/);
  await assert.rejects(deposit({}, { sats: 9000 }), /10000 sats/);
  await assert.rejects(deposit({ booker: OTHER }), /booking/);
  await assert.rejects(deposit({ booker: NONE }, { account: NONE }), /booking/);
  await assert.rejects(deposit({ final: lock({ reserver: OTHER }) }), /not reserved/);
  await assert.rejects(deposit({ final: lock(), latest: lock({ deposit: 1 }) }), /already minted/);
  await assert.rejects(deposit({ tip: 'ff'.repeat(32) }), /relay/);
  await assert.rejects(deposit({}, { chain: { hashAt: async () => { throw new Error('404'); } } }), /relay/);
});

const mine = (over) => assertMine({ rpc: 'x', gate: GATE, account: ME, outputKey: KEY, fetchImpl: node(over) });
const reserved = lock({ reserver: ME });
await test('a final reservation is paid', () => mine({ final: reserved }));
await test('a single lock is not paid when', async () => {
  await assert.rejects(mine({ final: lock({ reserver: OTHER }), latest: reserved }), /not final/);
  await assert.rejects(mine({ final: reserved, latest: lock({ reserver: ME, deposit: 1, redeem: 2 }) }), /burned/);
  await assert.rejects(mine({ final: reserved, latest: lock({ reserver: ME, deposit: 1, holder: OTHER }) }), /another account/);
});

// the relay holds the real blocks up to 100, and the explorer's chain goes on past it
const chainOf = (tip) => ({
  tipHeight: async () => tip,
  hashAt: async (height) => height.toString(16).padStart(64, '0'),
  headers: async (from, to) => '00'.repeat(80 * Math.max(0, to - from + 1)),
});
const relayAt = (real, tip) => ({ tipHeight: async () => tip, knows: async (hash) => Number(BigInt('0x' + reverseHex(hash))) <= real });

await test('a relay well ahead of the shared block is searched back to it', async () => {
  assert.equal(await sharedHeight({ chain: chainOf(400), relay: relayAt(100, 400), from: 400 }), 100);
});

await test('the payment proven is the largest output to the lock', async () => {
  const script = '5120' + KEY;
  const chain = {
    ...chainOf(101),
    tx: async () => ({ status: { confirmed: true, block_height: 100 }, vout: [{ scriptpubkey: script, value: 600 }, { scriptpubkey: '00', value: 90000 }, { scriptpubkey: script, value: 10000 }] }),
    merkleProof: async () => ({ block_height: 100, merkle: [], pos: 0 }),
    rawTx: async () => '02000000' + '00'.repeat(60),
  };
  const plan = await claimPlan({ chain, relay: relayAt(101, 101), txid: 'x', outputKey: KEY });
  assert.equal(plan.claim.vout, 2);
});

// the share `praxis/tests/pool_header.rs` (a_share_made_here_for_the_pool) makes, which the pool's
// test_a_share_made_in_rust takes: its proof is the maker's, address(0xa0), over this header
await test('a share verifies for its maker and for nobody else', async () => {
  const header = hexToBytes('50584c4f434b303164000000000000008000000000000000080000000000000008000000000000000300000000000000010000000000000001000000000000004000000000000000400000000000000074c59be22ab30bdd03fb63a11013185138bb17b3464540ef8b82c02f84658cc0e5d4c3f2e1a3b1d0c2d0c7e3f2a3d6161e4b1cbab3a1d0a20ece46cd8b5daa0094b0bd335ba64dc4bf13c1382cd0455d50ba836976bd466de993abde30798f1400000000000000000000000000000000000000000000000000000000000000005253f257d0403257286d46defa5bc098b01408cd500ec06c4d9798e90e852f00b2f833708a6c3893b67f1c007fb4450e00000000000000000000000000000000');
  const point = hexToBytes('02e04639fbdefe87aa4fae9da6a3dfc3d902c1b14f63c1f0ea604b5ae7f2f8d8e9');
  const proof = hexToBytes('6a761274e9fab1f8e24ebabadb979375ab46245fe0f9974a8e25ac73e3ccbb26a47c633711677d1b6f37043729b571949f71420f38c91c5f011bbf631cc795e5');
  const maker = hexToBytes('00'.repeat(19) + 'a0'), other = hexToBytes('00'.repeat(19) + 'a1');
  assert.equal(verifyShare(header, { point, proof, maker }), true);
  assert.equal(verifyShare(header, { point, proof, maker: other }), false);
  // a share with no maker (the two-line file of the first proof) is refused, not checked against nothing
  assert.throws(() => verifyShare(header, { point, proof }), /maker/);
});

console.log(`\n${passed} passed`);
