#!/usr/bin/env node
// Calldata-based stealth lock-set scanner (dapp/confidential-lock-scan.js). Validates the ABI decoding
// against SYNTHETIC, independently-hand-encoded fixtures — deliberately NOT sharing an encoder with the
// module under test, so agreement between this test's encoder and the module's decoder is a real
// cross-check, not a tautology. Run: node tests/confidential-lock-scan.mjs

import assert from 'node:assert';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { createHash } from 'node:crypto';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { makeConfidentialLockScan, sentStraight, relayedAll, callsRan } from '../dapp/confidential-lock-scan.js';

const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const keccak256 = (b) => keccak_256(b);
const pool = makeConfidentialPool({ secp, keccak256, sha256 });
const scan = makeConfidentialLockScan({ pool });
let n = 0; const ok = (s) => { console.log('  ok -', s); n++; };

// ── minimal, independent ABI encoding helpers ──
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const bytes32 = (h) => String(h).replace(/^0x/, '').padStart(64, '0');
function encBytes(hex) {
  const b = String(hex).replace(/^0x/, '');
  const pad = (64 - (b.length % 64)) % 64;
  return word(b.length / 2) + b + '0'.repeat(pad);
}
function encBytes32Array(items) { return word(items.length) + items.map(bytes32).join(''); }
function encBytesArray(items) {
  const encs = items.map(encBytes);
  let off = items.length * 32, head = '';
  for (const e of encs) { head += word(off); off += e.length / 2; }
  return word(items.length) + head + encs.join('');
}
const selector = (sig) => Array.from(keccak_256(new TextEncoder().encode(sig)).slice(0, 4), (x) => x.toString(16).padStart(2, '0')).join('');
function encodeSettleCall({ publicValues, proof, memos }) {
  const pvEnc = encBytes(publicValues), proofEnc = encBytes(proof), memosEnc = encBytesArray(memos);
  const offPv = 3 * 32, offProof = offPv + pvEnc.length / 2, offMemos = offProof + proofEnc.length / 2;
  return '0x' + selector('settle(bytes,bytes,bytes[])') + word(offPv) + word(offProof) + word(offMemos) + pvEnc + proofEnc + memosEnc;
}
// Encode a SettleCall (publicValues,proof,memos) tuple's OWN local head+tail — structurally identical to
// encodeSettleCall's body above, just without a leading selector (this is a tuple, not a top-level call).
function encSettleCallTuple({ publicValues, proof, memos }) {
  const pvEnc = encBytes(publicValues), proofEnc = encBytes(proof), memosEnc = encBytesArray(memos);
  const offPv = 3 * 32, offProof = offPv + pvEnc.length / 2, offMemos = offProof + proofEnc.length / 2;
  return word(offPv) + word(offProof) + word(offMemos) + pvEnc + proofEnc + memosEnc;
}
// Independent encoder for TacitRelayer.relaySettle((bytes,bytes,bytes[])[],address[],uint256[],address[],uint256[]).
// Only `calls` matters for these tests; the fee-routing params are filled with structurally-valid minimal values.
function encodeRelaySettleCall(calls) {
  const tuples = calls.map(encSettleCallTuple);
  let tailPos = calls.length * 32, headWords = [];
  for (const t of tuples) { headWords.push(word(tailPos)); tailPos += t.length / 2; }
  const callsArrayEnc = word(calls.length) + headWords.join('') + tuples.join('');
  const feeAssets = encBytes32Array([]); // address[] empty encodes identically to bytes32[] empty (just a length word)
  const minOut = encBytes32Array([]);
  const recipients = encBytes32Array(['0x' + '11'.repeat(20)]); // one non-zero recipient (BadArgs guard, unused by the scanner)
  const bps = encBytes32Array([word(10000)]);
  const offCalls = 5 * 32;
  const offFeeAssets = offCalls + callsArrayEnc.length / 2;
  const offMinOut = offFeeAssets + feeAssets.length / 2;
  const offRecipients = offMinOut + minOut.length / 2;
  const offBps = offRecipients + recipients.length / 2;
  return '0x' + selector('relaySettle((bytes,bytes,bytes[])[],address[],uint256[],address[],uint256[])')
    + word(offCalls) + word(offFeeAssets) + word(offMinOut) + word(offRecipients) + word(offBps)
    + callsArrayEnc + feeAssets + minOut + recipients + bps;
}
// Build an 18-field (indices 0..17) PublicValues-shaped tuple: field types match the real struct's
// declaration order in contracts/src/ConfidentialPool.sol. Fields the decoder doesn't touch are filled
// with structurally-valid placeholders (a zero bytes32 for statics, an empty array for dynamics) — the
// point is proving the decoder finds 4/16/17 at the right POSITION, not that it tolerates garbage there.
function encodePublicValuesPrefix({ leaves, lockSetRoot, lockLeaves, nullifiers = [] }) {
  const zero32 = bytes32('0x' + '00'.repeat(32));
  const FIELDS = [
    { static: word(1) },                          // 0  version
    { static: zero32 },                           // 1  chainBinding
    { static: zero32 },                           // 2  spendRoot
    { dynEnc: encBytes32Array(nullifiers) },       // 3  nullifiers        ← under test
    { dynEnc: encBytes32Array(leaves) },           // 4  leaves            ← under test
    { dynEnc: encBytes32Array([]) },               // 5  depositsConsumed
    { dynEnc: word(0) },                           // 6  withdrawals (struct[], empty)
    { dynEnc: word(0) },                           // 7  fees (struct[], empty)
    { dynEnc: encBytes32Array([]) },               // 8  bitcoinBurnsConsumed
    { dynEnc: word(0) },                           // 9  crossOuts (struct[], empty)
    { dynEnc: encBytes32Array([]) },               // 10 bitcoinRootsUsed
    { static: zero32 },                            // 11 bitcoinSpentRoot
    { static: zero32 },                            // 12 bitcoinBurnRoot
    { dynEnc: word(0) },                           // 13 swaps (struct[], empty)
    { dynEnc: word(0) },                           // 14 liquidity (struct[], empty)
    { static: word(0) },                           // 15 deadline
    { static: bytes32(lockSetRoot) },              // 16 lockSetRoot       ← under test
    { dynEnc: encBytes32Array(lockLeaves) },       // 17 lockLeaves        ← under test
  ];
  let head = '', tail = '', tailPos = FIELDS.length * 32;
  for (const f of FIELDS) {
    if (f.static != null) { head += f.static; continue; }
    head += word(tailPos); tail += f.dynEnc; tailPos += f.dynEnc.length / 2;
  }
  // abi.decode(publicValues, (PublicValues)) decodes a single DYNAMIC struct as a one-element tuple,
  // which per ABI rules prepends an offset word (always 0x20 here) pointing at the struct's own
  // encoding — verified against a real mainnet settle tx. Match that here or this fixture is decoded
  // by a rule the real contract doesn't use.
  return '0x' + word(32) + head + tail;
}

// ── 1. decodeSettleCalldata: round-trips publicValues/proof/memos exactly, incl. an empty memo ──
{
  const pv = '0x' + 'aa'.repeat(37); // odd length exercises the ABI right-padding
  const proof = '0x' + 'bb'.repeat(64);
  const memos = ['0x' + 'cc'.repeat(10), '0x', '0x' + 'ee'.repeat(50)];
  const calldata = encodeSettleCall({ publicValues: pv, proof, memos });
  const decoded = scan.decodeSettleCalldata(calldata);
  assert.strictEqual(decoded.publicValues.toLowerCase(), pv.toLowerCase(), 'publicValues round-trips');
  assert.strictEqual(decoded.proof.toLowerCase(), proof.toLowerCase(), 'proof round-trips');
  assert.deepStrictEqual(decoded.memos.map((m) => m.toLowerCase()), memos.map((m) => m.toLowerCase()), 'memos[] round-trips, incl. an empty one');
  ok('decodeSettleCalldata: round-trips a settle(bytes,bytes,bytes[]) call exactly');
}

// ── 2. decodePublicValuesLockFields: finds leaves(4)/lockSetRoot(16)/lockLeaves(17) at the right
// position regardless of every other field, both static and dynamic, before and after them ──
{
  const KNOWN_LEAVES = ['0x' + '11'.repeat(32), '0x' + '22'.repeat(32), '0x' + '33'.repeat(32)];
  const KNOWN_LOCK_SET_ROOT = '0x' + '44'.repeat(32);
  const KNOWN_LOCK_LEAVES = ['0x' + '55'.repeat(32), '0x' + '66'.repeat(32)];
  const publicValues = encodePublicValuesPrefix({ leaves: KNOWN_LEAVES, lockSetRoot: KNOWN_LOCK_SET_ROOT, lockLeaves: KNOWN_LOCK_LEAVES });
  const out = scan.decodePublicValuesLockFields(publicValues);
  assert.strictEqual(out.leavesCount, KNOWN_LEAVES.length, 'leaves count read from field 4 (dynamic)');
  assert.strictEqual(out.lockSetRoot.toLowerCase(), KNOWN_LOCK_SET_ROOT.toLowerCase(), 'lockSetRoot read from field 16 (static)');
  assert.deepStrictEqual(out.lockLeaves.map((x) => x.toLowerCase()), KNOWN_LOCK_LEAVES.map((x) => x.toLowerCase()), 'lockLeaves read from field 17 (dynamic)');

  // A lock-only settle (mirroring OP_STEALTH_LOCK: leaves is EMPTY, lockLeaves is not) still decodes clean.
  const lockOnly = encodePublicValuesPrefix({ leaves: [], lockSetRoot: '0x' + '00'.repeat(32), lockLeaves: KNOWN_LOCK_LEAVES });
  const out2 = scan.decodePublicValuesLockFields(lockOnly);
  assert.strictEqual(out2.leavesCount, 0, 'a lock-only settle has an empty ordinary leaves array');
  assert.deepStrictEqual(out2.lockLeaves.map((x) => x.toLowerCase()), KNOWN_LOCK_LEAVES.map((x) => x.toLowerCase()));
  ok('decodePublicValuesLockFields: reads leaves/lockSetRoot/lockLeaves correctly amid realistic filler fields');
}

// ── 3. scanLockLeaves: walks a settle-tx stream (out of chain order), skips non-lock settles and
// malformed inputs, reconstructs the lock-set tree in on-chain (block, logIndex) order — corroborating
// each call against the ACTUAL events that tx emitted, not just its calldata ──
{
  const LOCK_A = ['0x' + 'a1'.repeat(32), '0x' + 'a2'.repeat(32)];
  const LOCK_B = ['0x' + 'b1'.repeat(32)];
  const NULL_B = ['0x' + 'nb'.repeat(32)];
  const LEAVES_E = ['0x' + 'e1'.repeat(32), '0x' + 'e2'.repeat(32)];
  const MEMOS_E = ['0x' + 'aa'.repeat(5), '0x' + 'bb'.repeat(5)];
  // tx "early": 2 note leaves (LeavesInserted-corroborated) + LOCK_A (2 lock leaves, 2 more memos).
  const pvEarly = encodePublicValuesPrefix({ leaves: LEAVES_E, lockSetRoot: '0x' + '00'.repeat(32), lockLeaves: LOCK_A });
  const memosEarly = [...MEMOS_E, '0x' + 'cc'.repeat(5) /* lock memo A0 */, '0x' + 'dd'.repeat(5) /* lock memo A1 */];
  const txEarly = encodeSettleCall({ publicValues: pvEarly, proof: '0x1234', memos: memosEarly });

  // tx "late" (higher block): a pure lock settle that ALSO spends a note (NullifiersSpent-corroborated,
  // no ordinary leaves), one lock leaf + its one memo.
  const pvLate = encodePublicValuesPrefix({ leaves: [], lockSetRoot: '0x' + '00'.repeat(32), lockLeaves: LOCK_B, nullifiers: NULL_B });
  const memosLate = ['0x' + 'ee'.repeat(5) /* lock memo B0 */];
  const txLate = encodeSettleCall({ publicValues: pvLate, proof: '0x5678', memos: memosLate });

  // tx "no-lock": an ordinary transfer settle (one note leaf, zero locks) — must be skipped entirely.
  const pvNoLock = encodePublicValuesPrefix({ leaves: ['0x' + 'ff'.repeat(32)], lockSetRoot: '0x' + '00'.repeat(32), lockLeaves: [] });
  const txNoLock = encodeSettleCall({ publicValues: pvNoLock, proof: '0x9999', memos: ['0x' + '77'.repeat(5)] });

  const events = [
    // Deliberately out of chain order (late before early) and a duplicate LeavesInserted-shaped event for
    // "late" (a caller merging streams), plus a garbled tx and a tx the RPC fetcher can't find (→ null).
    { type: 'NullifiersSpent', txHash: '0xlate', blockNumber: 200, logIndex: 0, nullifiers: NULL_B },
    { type: 'NullifiersSpent', txHash: '0xlate', blockNumber: 200, logIndex: 0, nullifiers: NULL_B }, // duplicate — must not double-count
    { type: 'LeavesInserted', txHash: '0xearly', blockNumber: 100, logIndex: 3, leaves: LEAVES_E, memos: memosEarly }, // the pool emits the whole memo array, lock memos included
    { type: 'LeavesInserted', txHash: '0xnolock', blockNumber: 150, logIndex: 1, leaves: ['0x' + 'ff'.repeat(32)], memos: ['0x' + '77'.repeat(5)] },
    { type: 'LeavesInserted', txHash: '0xgarbage', blockNumber: 160, logIndex: 0, leaves: [], memos: [] },
    { type: 'NullifiersSpent', txHash: '0xmissing', blockNumber: 170, logIndex: 0, nullifiers: [] },
  ];
  const inputs = { '0xearly': txEarly, '0xlate': txLate, '0xnolock': txNoLock, '0xgarbage': '0xdeadbeef', '0xmissing': null };
  const getTxInput = async (h) => inputs[h];

  const result = await scan.scanLockLeaves({ events, getTxInput });
  assert.deepStrictEqual(result.lockLeaves.map((x) => x.toLowerCase()), [...LOCK_A, ...LOCK_B].map((x) => x.toLowerCase()), 'lock leaves in chain (block, logIndex) order, duplicate tx not double-counted, no-lock/garbled/missing txs skipped');
  assert.deepStrictEqual(result.lockMemos.map((x) => x.toLowerCase()), ['0x' + 'cc'.repeat(5), '0x' + 'dd'.repeat(5), '0x' + 'ee'.repeat(5)].map((x) => x.toLowerCase()), 'lock memos correctly sliced from the tail (after the ordinary note memos) and aligned to lockLeaves order');

  // The reconstructed tree's root matches inserting the same leaves, in the same order, into a fresh tree.
  const ref = new pool.Tree();
  for (const lf of [...LOCK_A, ...LOCK_B]) ref.insert(lf);
  assert.strictEqual(result.lockSetRoot, ref.root(), 'reconstructed lock-set root matches a reference tree over the same leaves/order');
  ok('scanLockLeaves: reconstructs the lock-set tree + memo tail across an out-of-order, noisy tx stream, corroborated by real events');
}

// ── 3b. scanLockLeaves: a relaySettle batch's calldata can carry a call that never actually landed —
// TacitRelayer._relay try/catches each inner POOL.settle() and silently skips a failed one. A call with
// no corroborating event for its own effects must be excluded, even though its calldata looks valid ──
{
  const LOCK_LANDED = ['0x' + 'c1'.repeat(32)];
  const NULL_LANDED = ['0x' + 'nc'.repeat(32)];
  const LOCK_PHANTOM = ['0x' + 'd1'.repeat(32)]; // this inner call's calldata claims this lock — it never landed
  const NULL_PHANTOM = ['0x' + 'nd'.repeat(32)];

  const pvLanded = encodePublicValuesPrefix({ leaves: [], lockSetRoot: '0x' + '00'.repeat(32), lockLeaves: LOCK_LANDED, nullifiers: NULL_LANDED });
  const pvPhantom = encodePublicValuesPrefix({ leaves: [], lockSetRoot: '0x' + '00'.repeat(32), lockLeaves: LOCK_PHANTOM, nullifiers: NULL_PHANTOM });
  const callLanded = { publicValues: pvLanded, proof: '0xaaaa', memos: ['0x' + '11'.repeat(5)] };
  const callPhantom = { publicValues: pvPhantom, proof: '0xbbbb', memos: ['0x' + '22'.repeat(5)] };
  const txBatch = encodeRelaySettleCall([callLanded, callPhantom]);

  const events = [
    // ONLY the landed call's NullifiersSpent is present — nothing corroborates the phantom call.
    { type: 'NullifiersSpent', txHash: '0xbatch', blockNumber: 300, logIndex: 0, nullifiers: NULL_LANDED },
  ];
  const getTxInput = async (h) => (h === '0xbatch' ? txBatch : null);

  const result = await scan.scanLockLeaves({ events, getTxInput });
  assert.deepStrictEqual(result.lockLeaves.map((x) => x.toLowerCase()), LOCK_LANDED.map((x) => x.toLowerCase()), 'only the corroborated inner call\'s lock leaf is included; the phantom (uncorroborated) call is excluded despite valid-looking calldata');
  assert.deepStrictEqual(result.lockMemos, ['0x' + '11'.repeat(5)]);
  ok('scanLockLeaves: excludes a relaySettle inner call whose own effects have no corroborating event (silently-skipped/failed call)');
}

// ── 4. Real mainnet fixture: the actual settle() calldata of an OP_STEALTH_LOCK on the live pool.
// Hardcoded raw, not built by this file's own encoder. The contract does
// `abi.decode(publicValues, (PublicValues))`, and because PublicValues contains dynamic fields, ABI
// encodes it as a single-element tuple — prepending an extra offset word (0x20) before the struct's
// own fields. decodePublicValuesLockFields must read past that offset word rather than treating it as
// the struct's first field. A synthetic fixture built by this file's own encoder can't catch a decoder
// and encoder sharing the same wrong assumption about that layout, so this real fixture is the
// independent check.
{
  const REAL_LOCK_TX_INPUT = '0x717fd7f200000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000760000000000000000000000000000000000000000000000000000000000000090000000000000000000000000000000000000000000000000000000000000006e0000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000019a0780d8f6c11b97e4df995e8238e6218c776580693f7f556a40897482ac6e5ffab28cd8970154006ea358b59dcd0e72a58fee7568f254a77f2136dbff6a5a7c00000000000000000000000000000000000000000000000000000000000003e0000000000000000000000000000000000000000000000000000000000000042000000000000000000000000000000000000000000000000000000000000004400000000000000000000000000000000000000000000000000000000000000460000000000000000000000000000000000000000000000000000000000000048000000000000000000000000000000000000000000000000000000000000004a000000000000000000000000000000000000000000000000000000000000004c000000000000000000000000000000000000000000000000000000000000004e00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000005000000000000000000000000000000000000000000000000000000000000000520000000000000000000000000000000000000000000000000000000006b13411d00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000540000000000000000000000000000000000000000000000000000000000000058000000000000000000000000000000000000000000000000000000000000005a00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000005c000000000000000000000000000000000000000000000000000000000000005e00000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000062000000000000000000000000000000000000000000000000000000000000006400b029ca377f0a281874041e1ab8ed2df48d30aceacef2960d6895dcbc465dedc0000000000000000000000000000000000000000000000000000000000000660000000000000000000000000000000000000000000000000000000000000068000000000000000000000000000000000000000000000000000000000000006a00000000000000000000000000000000000000000000000000000000000000001105e147384b3ed49228e666c415055b66754fce3cc6c8a0b4ae23b7783bcdf020000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001b817febcad202fcc65d97b580a0136d1d67c0c541c2074f7cfee60ae57c57e13000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001644388a21c0000000000000000000000000000000000000000000000000000000000000000002f850ee998974d6cc00e50cd0814b098c05bfade466d28573240d057f2535200000000000000000000000000000000000000000000000000000000000000002ab7d6a0dc4359b122a3f6a512556521f7ae324f18205f4b3d0a623e6199e35f17e5ae1a059844ce901609004a0c20e45e9fdfae638bb6884143bed6df5f6d69139482c8a2c43ecf821f6acbfd18f39a09e81b88c95a04b84662c21b2da8e64d1e29ee18496895e2ab3272a6fb673216372d83ab9d991bf91c5cc6dc07e38dab01619aee927a43beb7ea6552e34c450892fa3cbbf632a1374f590581e5a58b030a707435270420e3587777b9f31afa33491b7403dfcc7365e40f6804705a3125222743b4a7fb561a818c76dff7346409ff7c89a244b44ccc629aa687ad411ef22fa137a04060e480c014925438100cbc326d30d88fbd69cd62403a80118b91b20000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000009103274d9c345b14fdeb0ef5120a7eeea3bb61d7c36fb0a2e4ea72b1971a4cc8d25612a86a04169708e1ac1555d58d5769776f79cad1469656dfb0a59a30bfc701aa997785b3dffb456ee2d698d1321e82dd1a28513877e9a4610ce7141f23a36fec32464e3eca88dc71bdf8ef3fb0df490a109e92b7338fe5dfaa149a0e3a601e8f69975bead8222b16fd8e0afddbcafc9d000000000000000000000000000000';
  const decoded = scan.decodeSettleCalldata(REAL_LOCK_TX_INPUT);
  const fields = scan.decodePublicValuesLockFields(decoded.publicValues);
  assert.strictEqual(fields.leavesCount, 0, 'real tx: a pure lock mints no note leaf');
  assert.strictEqual(fields.lockSetRoot, '0x' + '00'.repeat(32), 'real tx: a lock APPENDS to the lock-set, no membership read');
  assert.deepStrictEqual(fields.lockLeaves.map((x) => x.toLowerCase()), ['0xb817febcad202fcc65d97b580a0136d1d67c0c541c2074f7cfee60ae57c57e13'], 'real tx: lockLeaves matches the lock this settle actually appended on mainnet');
  ok('decodePublicValuesLockFields: correctly decodes the REAL first-ever OP_STEALTH_LOCK settle on mainnet (regression fixture, not self-encoded)');
}

// ── 5. A settle nested behind TWO selectors (an entry call carrying an account's execute(pool, 0, settle(...)))
// starts 4 bytes past a word boundary; it is decoded and, once corroborated, counted ──
{
  const zero = '0x' + '00'.repeat(32);
  const LOCK_N = ['0x' + '4e'.repeat(32)];
  const NULL_N = ['0x' + '5e'.repeat(32)];
  const pvN = encodePublicValuesPrefix({ leaves: [], lockSetRoot: zero, lockLeaves: LOCK_N, nullifiers: NULL_N });
  const settle = encodeSettleCall({ publicValues: pvN, proof: '0xabcd', memos: ['0x' + '31'.repeat(5)] });
  const execute = '0x' + selector('execute(address,uint256,bytes)') + word('0x' + '22'.repeat(20)) + word(0) + word(96) + encBytes(settle);
  const outer = '0x' + selector('handleOp(bytes)') + word(32) + encBytes(execute);
  const at = outer.slice(2).indexOf(selector('settle(bytes,bytes,bytes[])'), 8) / 2;
  assert.strictEqual((at - 4) % 32, 4, 'the fixture puts the settle 4 bytes past a word boundary');
  const calls = scan.decodeNestedSettles(outer);
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(scan.decodePublicValuesLockFields(calls[0].publicValues).lockLeaves, LOCK_N);
  const events = [{ type: 'NullifiersSpent', txHash: '0xaa', blockNumber: 1, logIndex: 0, nullifiers: NULL_N }];
  const res = await scan.scanLockLeaves({ events, getTxInput: async () => outer });
  assert.deepStrictEqual(res.lockLeaves, LOCK_N);
  assert.deepStrictEqual(res.lockMemos, ['0x' + '31'.repeat(5)]);
  ok('decodeNestedSettles: a settle at any byte offset is a candidate (here 4 mod 32, behind two selectors)');
}

// ── 6. scanLockLeaves against the pool's own lockNextLeafIndex/lockRoot: a decoy ahead of a wrapper's real call
// wins corroboration, and the chain's root sets it aside ──
{
  const POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC';
  const RELAYER = '0x000000009C28617AC88B52Eae5EFaAcdD4aC34c3';
  const WRAPPER = '0x' + '77'.repeat(20);
  const zero = '0x' + '00'.repeat(32);
  const LOCK_D = ['0x' + 'd7'.repeat(32)], NULL_D = ['0x' + 'd8'.repeat(32)];
  const LOCK_R = ['0x' + 'e7'.repeat(32)], NULL_R = ['0x' + 'e8'.repeat(32)];
  const FAKE = ['0x' + 'fa'.repeat(32)];
  const RL = ['0x' + 'f1'.repeat(32)], RM = ['0x' + '61'.repeat(5)];
  const direct = encodeSettleCall({ publicValues: encodePublicValuesPrefix({ leaves: [], lockSetRoot: zero, lockLeaves: LOCK_D, nullifiers: NULL_D }), proof: '0x01', memos: ['0x' + '62'.repeat(5)] });
  const relayed = encodeRelaySettleCall([{ publicValues: encodePublicValuesPrefix({ leaves: [], lockSetRoot: zero, lockLeaves: LOCK_R, nullifiers: NULL_R }), proof: '0x02', memos: ['0x' + '63'.repeat(5)] }]);
  // The contract forwards `real` (no locks); `decoy` rides ahead of it with the same leaves, memos and nullifiers.
  const real = { publicValues: encodePublicValuesPrefix({ leaves: RL, lockSetRoot: zero, lockLeaves: [] }), proof: '0x03', memos: RM };
  const decoy = { publicValues: encodePublicValuesPrefix({ leaves: RL, lockSetRoot: zero, lockLeaves: FAKE }), proof: '0x03', memos: [...RM, '0x' + '64'.repeat(5)] };
  const wrapped = '0x' + selector('multicall(bytes[])') + word(32) + encBytesArray([encodeSettleCall(decoy), encodeSettleCall(real)]);
  const txs = { '0xdirect': { input: direct, to: POOL }, '0xrelay': { input: relayed, to: RELAYER.toLowerCase() }, '0xwrap': { input: wrapped, to: WRAPPER } };
  const events = [
    { type: 'NullifiersSpent', txHash: '0xdirect', blockNumber: 10, logIndex: 0, nullifiers: NULL_D },
    { type: 'NullifiersSpent', txHash: '0xrelay', blockNumber: 20, logIndex: 0, nullifiers: NULL_R },
    { type: 'LeavesInserted', txHash: '0xwrap', blockNumber: 30, logIndex: 0, leaves: RL, memos: RM },
  ];
  const getTx = async (h) => txs[h];
  const getTxInput = async (h) => txs[h].input;
  const rootOf = (leaves) => { const t = new pool.Tree(); for (const l of leaves) t.insert(l); return t.root(); };
  const onChain = [...LOCK_D, ...LOCK_R];
  const getLockState = async () => ({ count: '0x' + word(onChain.length), root: rootOf(onChain) });

  let res = await scan.scanLockLeaves({ events, getTxInput });
  assert.deepStrictEqual(res.lockLeaves, [...onChain, ...FAKE], 'calldata and events alone take the decoy');
  assert.strictEqual(res.verified, null, 'no chain state: unverified');
  assert.deepStrictEqual(res.excluded, []);

  res = await scan.scanLockLeaves({ events: events.slice(0, 2), getTx, getLockState });
  assert.strictEqual(res.verified, true);
  assert.deepStrictEqual(res.excluded, []);
  assert.strictEqual(res.lockSetRoot, rootOf(onChain));

  for (const src of [{ getTx }, { getTxInput }]) {
    res = await scan.scanLockLeaves({ events, getLockState, ...src });
    assert.strictEqual(res.verified, true);
    assert.deepStrictEqual(res.lockLeaves, onChain);
    assert.deepStrictEqual(res.lockMemos, ['0x' + '62'.repeat(5), '0x' + '63'.repeat(5)]);
    assert.strictEqual(res.lockSetRoot, rootOf(onChain));
    assert.strictEqual(res.tree.root(), rootOf(onChain));
    assert.deepStrictEqual(res.excluded, [{ txHash: '0xwrap', lockLeaves: FAKE }]);
  }

  // A contract exposing settle(bytes,bytes,bytes[]) itself: its selector looks direct; only where the tx went tells.
  const shim = { ...txs, '0xwrap': { input: encodeSettleCall(decoy), to: WRAPPER } };
  res = await scan.scanLockLeaves({ events, getTxInput: async (h) => shim[h].input, getLockState });
  assert.strictEqual(res.verified, false, 'by selector alone nothing is untrusted, so nothing can be set aside');
  assert.deepStrictEqual(res.lockLeaves, [...onChain, ...FAKE], 'an unverified scan returns the full rebuilt set');
  res = await scan.scanLockLeaves({ events, getTx: async (h) => shim[h], getLockState });
  assert.strictEqual(res.verified, true);
  assert.deepStrictEqual(res.lockLeaves, onChain);
  assert.deepStrictEqual(res.excluded, [{ txHash: '0xwrap', lockLeaves: FAKE }]);
  res = await scan.scanLockLeaves({ events, getTx: async (h) => shim[h], getLockState, poolAddress: WRAPPER });
  assert.strictEqual(res.verified, false, 'the pool address is a parameter');

  res = await scan.scanLockLeaves({ events, getTx, getLockState: async () => { throw new Error('rpc down'); } });
  assert.strictEqual(res.verified, null, 'an unreadable lock state leaves the scan unverified');
  assert.deepStrictEqual(res.lockLeaves, [...onChain, ...FAKE]);
  ok('scanLockLeaves: checked against the pool\'s lock count and root, untrusted (nested or wrapper-sent) calls set aside only when that reproduces them');
}

// ── 7. Lock leaves read from LockLeavesInserted: pure notes, pure locks, a settle with both, several settles in one
// block, and a stream that does not add up ──
{
  const zero = '0x' + '00'.repeat(32);
  const h = (b, i) => '0x' + b.repeat(62) + i.toString(16).padStart(2, '0');
  const rootOf = (leaves) => { const t = new pool.Tree(); for (const l of leaves) t.insert(l); return t.root(); };
  const memo = (b) => '0x' + b.repeat(6);
  const stateOf = (leaves) => async () => ({ count: '0x' + word(leaves.length), root: rootOf(leaves) });
  const lockEv = (txHash, blockNumber, logIndex, firstLockIndex, lockLeaves) => ({ type: 'LockLeavesInserted', txHash, blockNumber, logIndex, firstLockIndex, lockLeaves });
  const leavesEv = (txHash, blockNumber, logIndex, firstLeafIndex, leaves, memos) => ({ type: 'LeavesInserted', txHash, blockNumber, logIndex, firstLeafIndex, leaves, memos });
  const call = (leaves, lockLeaves, memos, nullifiers = []) => ({ publicValues: encodePublicValuesPrefix({ leaves, lockSetRoot: zero, lockLeaves, nullifiers }), proof: '0x01', memos });
  const inputsOf = (map) => async (tx) => map[tx] || null;

  // pure notes: nothing to index
  {
    const N = [h('a', 1)];
    const txs = { '0xn': encodeSettleCall(call(N, [], [memo('1')])) };
    const events = [leavesEv('0xn', 5, 0, 0, N, [memo('1')])];
    const r = await scan.scanLockLeaves({ events, getTxInput: inputsOf(txs), getLockState: stateOf([]) });
    assert.deepStrictEqual(r.lockLeaves, []);
    assert.deepStrictEqual(r.lockMemos, []);
    assert.strictEqual(r.verified, true);
    const withEvents = await scan.scanLockLeaves({ events: [...events, lockEv('0xother', 6, 0, 0, [h('b', 1)])], getTxInput: inputsOf(txs) });
    assert.deepStrictEqual(withEvents.lockLeaves, [h('b', 1)], 'a stream that only carries an unrelated tx still lists the announced lock');
  }

  // pure locks (one spends a note, so it also emits NullifiersSpent; one spends nothing and emits only the lock event)
  {
    const L1 = [h('c', 1)], L2 = [h('c', 2), h('c', 3)];
    const txs = {
      '0xl1': encodeSettleCall(call([], L1, [memo('2')], [h('d', 1)])),
      '0xl2': encodeSettleCall(call([], L2, [memo('3'), memo('4')])),
    };
    const events = [
      { type: 'NullifiersSpent', txHash: '0xl1', blockNumber: 10, logIndex: 0, nullifiers: [h('d', 1)] },
      lockEv('0xl1', 10, 1, 0, L1),
      lockEv('0xl2', 11, 0, 1, L2),
    ];
    const r = await scan.scanLockLeaves({ events, getTxInput: inputsOf(txs), getLockState: stateOf([...L1, ...L2]) });
    assert.deepStrictEqual(r.lockLeaves, [...L1, ...L2]);
    assert.deepStrictEqual(r.lockMemos, [memo('2'), memo('3'), memo('4')]);
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.lockSetRoot, rootOf([...L1, ...L2]));
  }

  // a settle that mints notes AND appends locks: LeavesInserted carries note memos then lock memos
  {
    const N = [h('e', 1), h('e', 2)], L = [h('f', 1), h('f', 2)];
    const memos = [memo('5'), memo('6'), memo('7'), memo('8')];
    const txs = { '0xmix': encodeSettleCall(call(N, L, memos, [h('d', 2)])) };
    const events = [
      { type: 'NullifiersSpent', txHash: '0xmix', blockNumber: 20, logIndex: 0, nullifiers: [h('d', 2)] },
      lockEv('0xmix', 20, 1, 0, L),
      leavesEv('0xmix', 20, 2, 0, N, memos),
    ];
    const viaEvents = await scan.scanLockLeaves({ events, getTxInput: inputsOf(txs), getLockState: stateOf(L) });
    assert.deepStrictEqual(viaEvents.lockLeaves, L);
    assert.deepStrictEqual(viaEvents.lockMemos, [memo('7'), memo('8')], 'the lock memos are the tail after the note memos');
    assert.strictEqual(viaEvents.verified, true);
    // the same settle read without a LockLeavesInserted event: corroborated by the full memo array LeavesInserted carries
    const viaCalldata = await scan.scanLockLeaves({ events: events.filter((e) => e.type !== 'LockLeavesInserted'), getTxInput: inputsOf(txs), getLockState: stateOf(L) });
    assert.deepStrictEqual(viaCalldata.lockLeaves, L);
    assert.deepStrictEqual(viaCalldata.lockMemos, [memo('7'), memo('8')]);
    assert.strictEqual(viaCalldata.verified, true);
  }

  // several settles in one block, one of them a relaySettle batch, events out of order
  {
    const A = [h('1', 1)], B = [h('2', 1), h('2', 2)], C = [h('3', 1)];
    const NB = [h('4', 1)], NC = [h('4', 2)];
    const mA = [memo('a')], mB = [memo('b'), memo('c'), memo('d')], mC = [memo('e')];
    const batch = encodeRelaySettleCall([call(NB, B, mB, [h('5', 1)]), call([], C, mC, [h('5', 2)])]);
    const txs = { '0xa': encodeSettleCall(call([], A, mA, [h('5', 0)])), '0xbatch': batch };
    const events = [
      lockEv('0xbatch', 30, 9, 3, C),
      leavesEv('0xbatch', 30, 8, 0, NB, mB),
      lockEv('0xbatch', 30, 7, 1, B),
      lockEv('0xa', 30, 1, 0, A),
    ];
    const r = await scan.scanLockLeaves({ events, getTxInput: inputsOf(txs), getLockState: stateOf([...A, ...B, ...C]) });
    assert.deepStrictEqual(r.lockLeaves, [...A, ...B, ...C], 'append order follows firstLockIndex, whatever order the events arrive in');
    assert.deepStrictEqual(r.lockMemos, [memo('a'), memo('c'), memo('d'), memo('e')]);
    assert.strictEqual(r.verified, true);
    void NC;
  }

  // a lock whose transaction cannot be read keeps its position
  {
    const L = [h('6', 1), h('6', 2)];
    const r = await scan.scanLockLeaves({ events: [lockEv('0xgone', 40, 0, 0, L)], getTxInput: async () => null, getLockState: stateOf(L) });
    assert.deepStrictEqual(r.lockLeaves, L);
    assert.deepStrictEqual(r.lockMemos, [null, null]);
    assert.strictEqual(r.verified, true);
  }

  // a stream that does not add up is an error, not a shorter set
  {
    const L1 = [h('7', 1)], L2 = [h('7', 2)];
    const txs = { '0xg1': encodeSettleCall(call([], L1, [memo('f')], [h('8', 1)])), '0xg2': encodeSettleCall(call([], L2, [memo('g')], [h('8', 2)])) };
    const both = [lockEv('0xg1', 50, 0, 0, L1), lockEv('0xg2', 51, 0, 1, L2)];
    await assert.rejects(scan.scanLockLeaves({ events: [both[1]], getTxInput: inputsOf(txs) }), /not contiguous/);
    await assert.rejects(scan.scanLockLeaves({ events: [both[0], lockEv('0xg2', 51, 0, 2, L2)], getTxInput: inputsOf(txs) }), /not contiguous/);
    await assert.rejects(scan.scanLockLeaves({ events: [both[0], lockEv('0xg2', 51, 0, 0, L2)], getTxInput: inputsOf(txs) }), /disagree/);
    // the events add up, but the pool holds one lock more: verified false, and an error under strict
    const short = stateOf([...L1, ...L2, h('7', 3)]);
    const soft = await scan.scanLockLeaves({ events: both, getTxInput: inputsOf(txs), getLockState: short });
    assert.strictEqual(soft.verified, false);
    await assert.rejects(scan.scanLockLeaves({ events: both, getTxInput: inputsOf(txs), getLockState: short, strict: true }), /does not match the pool/);
    // same count, different root
    const other = async () => ({ count: '0x' + word(2), root: rootOf([L1[0], h('7', 9)]) });
    await assert.rejects(scan.scanLockLeaves({ events: both, getTxInput: inputsOf(txs), getLockState: other, strict: true }), /does not match the pool/);
    // an unreadable pool state degrades to unverified, even under strict
    const down = await scan.scanLockLeaves({ events: both, getTxInput: inputsOf(txs), getLockState: async () => { throw new Error('rpc down'); }, strict: true });
    assert.strictEqual(down.verified, null);
    assert.deepStrictEqual(down.lockLeaves, [...L1, ...L2]);
    // a duplicate of the same event (merged streams) is not double-counted
    const dup = await scan.scanLockLeaves({ events: [...both, both[0]], getTxInput: inputsOf(txs), getLockState: stateOf([...L1, ...L2]), strict: true });
    assert.deepStrictEqual(dup.lockLeaves, [...L1, ...L2]);
  }
  ok('scanLockLeaves: lock leaves come from LockLeavesInserted (pure notes, pure locks, mixed settles, one-block batches); a count/root/contiguity mismatch is an error');
}

// ── 8. Two calls of one transaction claiming the same lock leaves: every memo offered is kept, in calldata
// order, so a decoy riding ahead of the real call cannot be the only one a recipient ever gets to try ──
{
  const zero = '0x' + '00'.repeat(32);
  const L = ['0x' + '8a'.repeat(32)];
  const REAL = '0x' + '11'.repeat(6), DECOY = '0x' + '22'.repeat(6);
  const mk = (memo) => encodeSettleCall({ publicValues: encodePublicValuesPrefix({ leaves: [], lockSetRoot: zero, lockLeaves: L, nullifiers: [] }), proof: '0x01', memos: [memo] });
  const wrapped = '0x11223344' + mk(DECOY).slice(2) + mk(REAL).slice(2);
  const events = [{ type: 'LockLeavesInserted', txHash: '0xw', blockNumber: 60, logIndex: 0, firstLockIndex: 0, lockLeaves: L }];
  const r = await scan.scanLockLeaves({ events, getTxInput: async () => wrapped });
  assert.deepStrictEqual(r.lockLeaves, L);
  assert.deepStrictEqual(r.lockMemoCandidates, [[DECOY, REAL]], 'both memos offered for the lock are kept, in calldata order');
  assert.strictEqual(r.lockMemos[0], DECOY, 'lockMemos stays the first candidate, deterministically');

  // A repeat of the same memo is one candidate, and a lock nobody offered a memo for has none.
  const twice = '0x11223344' + mk(REAL).slice(2) + mk(REAL).slice(2);
  const same = await scan.scanLockLeaves({ events, getTxInput: async () => twice });
  assert.deepStrictEqual(same.lockMemoCandidates, [[REAL]]);
  const none = await scan.scanLockLeaves({ events, getTxInput: async () => null });
  assert.deepStrictEqual(none.lockMemoCandidates, [[]]);
  assert.deepStrictEqual(none.lockMemos, [null]);
  ok('scanLockLeaves: keeps every distinct memo a transaction offers for a lock, so none can be shadowed by the first');
}

// ── 9. SettleTipForwarder.settleWithTip(bytes,bytes,bytes[],address) — same three dynamic-param heads as
// settle(), plus one extra static `tipTo` word after them. decodeSettleCalls must recognize its own selector
// directly rather than falling through to decodeNestedSettles (which never finds a settle() selector inside,
// since the forwarder's calldata IS the args, not a wrapped inner call) — a CDP position (or any other note)
// settled through this path must stay recoverable by the same key-only scan as a direct settle() ──
{
  function encodeSettleWithTipCall({ publicValues, proof, memos, tipTo }) {
    const pvEnc = encBytes(publicValues), proofEnc = encBytes(proof), memosEnc = encBytesArray(memos);
    const offPv = 4 * 32, offProof = offPv + pvEnc.length / 2, offMemos = offProof + proofEnc.length / 2;
    return '0x' + selector('settleWithTip(bytes,bytes,bytes[],address)')
      + word(offPv) + word(offProof) + word(offMemos) + bytes32(tipTo) + pvEnc + proofEnc + memosEnc;
  }
  const pv = '0x' + 'aa'.repeat(37);
  const proof = '0x' + 'bb'.repeat(64);
  const memos = ['0x' + 'cc'.repeat(10)];
  const calldata = encodeSettleWithTipCall({ publicValues: pv, proof, memos, tipTo: '0x' + '99'.repeat(20) });
  const result = scan.decodeSettleCalls(calldata);
  assert.ok(result, 'settleWithTip calldata is recognized, not skipped as "unavailable"');
  assert.strictEqual(result.direct, false, 'the forwarder is not the pool itself, so it is not marked direct');
  assert.strictEqual(result.calls.length, 1);
  assert.strictEqual(result.calls[0].publicValues.toLowerCase(), pv.toLowerCase(), 'publicValues round-trips through settleWithTip');
  assert.deepStrictEqual(result.calls[0].memos.map((m) => m.toLowerCase()), memos.map((m) => m.toLowerCase()));
  ok('decodeSettleCalls: settleWithTip (SettleTipForwarder self-settle) decodes like a direct settle, untrusted');
}

// ── 9. The transactions are read a few at a time, and the result is the one the one-at-a-time walk gives ──
{
  const zero = '0x' + '00'.repeat(32);
  const h = (i) => '0x' + (0x100 + i).toString(16).padStart(64, '0');
  const COUNT = 14;
  const mine = Array.from({ length: COUNT }, (_, i) => ({ tx: '0xt' + i, leaf: h(i), memo: '0x' + (i + 16).toString(16).repeat(6) }));
  const txs = Object.fromEntries(mine.map((m) => [m.tx, encodeSettleCall({ publicValues: encodePublicValuesPrefix({ leaves: [], lockSetRoot: zero, lockLeaves: [m.leaf], nullifiers: [] }), proof: '0x01', memos: [m.memo] })]));
  // events newest first, so the append order is not the arrival order
  const events = mine.map((m, i) => ({ type: 'LockLeavesInserted', txHash: m.tx, blockNumber: 100 + i, logIndex: 0, firstLockIndex: i, lockLeaves: [m.leaf] })).reverse();
  let live = 0, peak = 0, asked = 0;
  const slow = async (tx) => { asked++; live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 15)); live--; return txs[tx]; };
  const t0 = Date.now();
  const r = await scan.scanLockLeaves({ events, getTxInput: slow });
  const took = Date.now() - t0;
  assert.deepStrictEqual(r.lockLeaves, mine.map((m) => m.leaf), 'append order, whatever order the reads finish in');
  assert.deepStrictEqual(r.lockMemos, mine.map((m) => m.memo), 'each lock keeps its own transaction\'s memo');
  assert.strictEqual(asked, COUNT, 'each transaction is read once');
  assert.ok(peak > 1 && peak <= 6, `reads overlap but stay bounded (${peak} at once)`);
  assert.ok(took < COUNT * 15 * 0.6, `the reads overlapped (${took} ms for ${COUNT} reads of 15 ms)`);
  // a gap is refused as before, by the walk that reaches it: no read ahead is spent on a stream that cannot be used
  asked = 0;
  await assert.rejects(scan.scanLockLeaves({ events: events.filter((e) => e.firstLockIndex !== 3), getTxInput: slow }), /not contiguous/);
  assert.strictEqual(asked, 3, 'a stream with a gap is read only as far as the gap, one at a time');
  // and a read that fails keeps the lock's place, as it does when read one at a time
  const flaky = async (tx) => { if (tx === '0xt5') throw new Error('rpc down'); return txs[tx]; };
  const f = await scan.scanLockLeaves({ events, getTxInput: flaky });
  assert.deepStrictEqual(f.lockLeaves, mine.map((m) => m.leaf));
  assert.strictEqual(f.lockMemos[5], null, 'the lock whose transaction could not be read has no memo');
  assert.strictEqual(f.lockMemos[6], mine[6].memo);
  ok('scanLockLeaves: transactions are read a few at a time, in the same order, with a gap or a failed read handled as before');
}

// ── 10. A lock's memo that sits on another leaf of its settle (a batch whose ops went in an order the pool pairs wrong): the memos of a stealth lock's size in the same settle are
// offered for the lock, after its own place's memo; an ordinary settle offers nothing more ──
{
  const zero = '0x' + '00'.repeat(32);
  const N = ['0x' + 'a1'.repeat(32), '0x' + 'a2'.repeat(32)], L = ['0x' + '8b'.repeat(32)];
  const STEALTH = '0x' + '5e'.repeat(322), RECIPIENT_ONLY = '0x' + '5f'.repeat(145);
  const NOTE1 = '0x' + 'c1'.repeat(169), NOTE2 = '0x' + 'c2'.repeat(169);
  const settle = (memos) => encodeSettleCall({ publicValues: encodePublicValuesPrefix({ leaves: N, lockSetRoot: zero, lockLeaves: L, nullifiers: ['0x' + 'd3'.repeat(32)] }), proof: '0x01', memos });
  const lockEv = { type: 'LockLeavesInserted', txHash: '0xm', blockNumber: 70, logIndex: 1, firstLockIndex: 0, lockLeaves: L };
  const leavesEv = (memos) => ({ type: 'LeavesInserted', txHash: '0xm', blockNumber: 70, logIndex: 2, firstLeafIndex: 0, leaves: N, memos: memos.slice(0, N.length) });
  const nullEv = { type: 'NullifiersSpent', txHash: '0xm', blockNumber: 70, logIndex: 0, nullifiers: ['0x' + 'd3'.repeat(32)] };
  const lowerAll = (r) => r.map((c) => c.map((m) => m.toLowerCase()));

  // as the chain held one: the stealth memo on the first note leaf, two note memos behind it, the last on the lock
  const wrong = [STEALTH, NOTE1, NOTE2];
  const viaIndex = await scan.scanLockLeaves({ events: [nullEv, lockEv, leavesEv(wrong)], getTxInput: async () => settle(wrong) });
  assert.deepStrictEqual(lowerAll(viaIndex.lockMemoCandidates), [[NOTE2, STEALTH].map((m) => m.toLowerCase())], 'the memo at the lock\'s place first, then the stealth-sized memo found on a note leaf');
  assert.strictEqual(viaIndex.lockMemos[0], NOTE2, 'lockMemos stays the memo at the lock\'s own place');
  const viaCalldata = await scan.scanLockLeaves({ events: [nullEv, leavesEv(wrong)], getTxInput: async () => settle(wrong) });
  assert.deepStrictEqual(lowerAll(viaCalldata.lockMemoCandidates), [[NOTE2, STEALTH].map((m) => m.toLowerCase())], 'the same when the lock leaves are read from the calldata');

  // in its right place: nothing more is offered, and a note-sized memo is never offered
  const right = [NOTE1, NOTE2, STEALTH];
  const ordinary = await scan.scanLockLeaves({ events: [nullEv, lockEv, leavesEv(right)], getTxInput: async () => settle(right) });
  assert.deepStrictEqual(lowerAll(ordinary.lockMemoCandidates), [[STEALTH.toLowerCase()]], 'an ordinary settle offers only the memo at the lock\'s place');

  // a recipient-only memo (145 bytes) counts as a stealth memo too; an empty memo is never offered
  const own = '0x' + '77'.repeat(5);
  const mixed = [RECIPIENT_ONLY, '0x', own];
  const small = await scan.scanLockLeaves({ events: [nullEv, lockEv, leavesEv(mixed)], getTxInput: async () => settle(mixed) });
  assert.deepStrictEqual(lowerAll(small.lockMemoCandidates), [[own, RECIPIENT_ONLY].map((m) => m.toLowerCase())], 'the 145-byte memo is offered after the lock\'s own; the empty one is not');
  ok('scanLockLeaves: a stealth-sized memo on another leaf of the settle is offered for the lock after its own place\'s memo; an ordinary settle offers nothing more');
}

// ── a count or a length in calldata is only as large as the bytes there are ──
// (A transaction's input is whatever its sender made it: a wrapper contract can forward one valid settle and carry any words in front. Every visitor's lock scan reads that input.)
{
  const SETTLE_SEL = selector('settle(bytes,bytes,bytes[])'), TIP_SEL = selector('settleWithTip(bytes,bytes,bytes[],address)');
  const relaySel = selector('relaySettle((bytes,bytes,bytes[])[],address[],uint256[],address[],uint256[])');
  const heads = (offPv, offProof, offMemos) => word(offPv) + word(offProof) + word(offMemos);
  const crafted = (sel, tail) => '0x' + sel + tail;
  const quick = (f) => { const t = Date.now(); const r = f(); assert.ok(Date.now() - t < 500, 'it is refused at once'); return r; };

  // memos: a count of billions after a 200-byte input, behind each selector a settle is read from
  for (const [sel, name] of [[SETTLE_SEL, 'settle'], [TIP_SEL, 'settleWithTip']]) {
    const input = crafted(sel, heads(96, 128, 160) + word(0) + word(0) + word(4_000_000_000));
    assert.strictEqual(quick(() => scan.decodeSettleCalls(input)), null, `${name}: a memo count the input cannot hold is not a settle`);
    assert.throws(() => scan.decodeSettleCalldata(input), /memo count does not fit/);
  }
  // the same through a count that is not a safe integer
  assert.strictEqual(quick(() => scan.decodeSettleCalls(crafted(SETTLE_SEL, heads(96, 128, 160) + word(0) + word(0) + word(2n ** 200n)))), null);
  // a length of megabytes in a few hundred bytes, for each of the two bytes fields
  assert.strictEqual(quick(() => scan.decodeSettleCalls(crafted(SETTLE_SEL, heads(96, 128, 160) + word(40_000_000) + word(0) + word(0)))), null, 'public values longer than the input');
  assert.strictEqual(quick(() => scan.decodeSettleCalls(crafted(SETTLE_SEL, heads(96, 128, 160) + word(0) + word(40_000_000) + word(0)))), null, 'a proof longer than the input');
  // a memo whose own length is past the end
  assert.strictEqual(quick(() => scan.decodeSettleCalls(crafted(SETTLE_SEL, heads(96, 128, 160) + word(0) + word(0) + word(1) + word(32) + word(900_000_000)))), null, 'one memo longer than the input');
  // relaySettle: a call count the input cannot hold, and a tuple inside it with a memo count that it cannot hold
  assert.strictEqual(quick(() => scan.decodeSettleCalls(crafted(relaySel, word(160) + word(0) + word(0) + word(0) + word(0) + word(4_000_000_000)))), null, 'a call count the input cannot hold');
  assert.strictEqual(quick(() => scan.decodeSettleCalls(crafted(relaySel, word(160) + word(0) + word(0) + word(0) + word(0) + word(1) + word(32) + heads(96, 128, 160) + word(0) + word(0) + word(4_000_000_000)))), null, 'a memo count inside a call');
  ok('settle calldata: a memo count, a call count or a byte length larger than the input is refused at once, behind each selector, with no loop and no allocation to the size it claims');

  // what is real still decodes: every fixture above does, and a last memo short of its padding (up to 31 bytes) is filled with zeros as before
  const m33 = '0x' + 'ab'.repeat(33);
  const full = encodeSettleCall({ publicValues: '0x' + '11'.repeat(40), proof: '0x' + '22'.repeat(70), memos: ['0x' + 'cd'.repeat(5), m33] });
  const cut = full.slice(0, full.length - 62);          // the last memo's 31 bytes of padding are not there
  const a = scan.decodeSettleCalls(full), b = scan.decodeSettleCalls(cut);
  assert.ok(a && b, 'a settle with its padding, and one without the last word\'s padding, both decode');
  assert.deepStrictEqual(b.calls[0].memos, a.calls[0].memos, 'to the same memos');
  assert.strictEqual(scan.decodeSettleCalls(full.slice(0, full.length - 126)), null, 'but a memo missing more than the padding of the last word (here 32 of its own bytes besides) is not one');
  ok('settle calldata: a real settle decodes as before, with or without the padding of its last word');
}

// ── the bytes read in all are bounded by the bytes there are: memos that point at one payload are not each read in full ──
{
  const SETTLE_SEL = selector('settle(bytes,bytes,bytes[])'), relaySel = selector('relaySettle((bytes,bytes,bytes[])[],address[],uint256[],address[],uint256[])');
  const refused = (input) => { const t = Date.now(); let r; try { r = scan.decodeSettleCalls(input) === null; } catch { r = true; } assert.ok(Date.now() - t < 1000, 'refused at once'); return r; };
  const big = '0x' + 'ee'.repeat(4096), pvEnc = encBytes('0x00'), proofEnc = encBytes('0x00'), payload = encBytes(big);
  const offMemos = 96 + pvEnc.length / 2 + proofEnc.length / 2, N = 100;
  const overlapping = '0x' + SETTLE_SEL + word(96) + word(96 + pvEnc.length / 2) + word(offMemos) + pvEnc + proofEnc + word(N) + Array.from({ length: N }, () => word(N * 32)).join('') + payload;
  assert.ok(refused(overlapping), 'a hundred memos on one 4 KB payload are refused');
  const fair = { publicValues: '0x00', proof: '0x00', memos: [big, big] };
  assert.deepStrictEqual(scan.decodeSettleCalldata(encodeSettleCall(fair)), fair, 'two honest memos of that size are read');
  // the same inside a relay's array of calls: the bytes of all the calls together are bounded, not each call alone
  const tuple = (memoCount) => word(96) + word(96 + pvEnc.length / 2) + word(offMemos) + pvEnc + proofEnc + word(memoCount) + Array.from({ length: memoCount }, () => word(memoCount * 32)).join('') + payload;
  const calls = 50, tupleBytes = tuple(1).length / 2;
  const relayOverlap = '0x' + relaySel + word(160) + word(0) + word(0) + word(0) + word(0) + word(calls) + Array.from({ length: calls }, () => word(calls * 32)).join('') + tuple(1);
  assert.ok(scan.decodeSettleCalls('0x' + relaySel + word(160) + word(0) + word(0) + word(0) + word(0) + word(1) + word(32) + tuple(1)), 'a call that is honest by itself is read alone');
  assert.ok(refused(relayOverlap), `${calls} calls on one tuple are refused`);
  assert.ok(tupleBytes > 4096);
  assert.deepStrictEqual(scan.decodeSettleCalls(encodeRelaySettleCall([fair, fair])).calls, [fair, fair], 'two honest calls are read');
  ok('settle calldata: parts that lie on the same bytes are not each read in full, in a settle or in a relay\'s calls; honest ones are read as before');
}

// ── createPairAndSettle(assetA, assetB, feeBps, publicValues, proof, memos) ──
{
  const zero = '0x' + '00'.repeat(32), L = ['0x' + '9d'.repeat(32)], MEMO = '0x' + '41'.repeat(6);
  const call = { publicValues: encodePublicValuesPrefix({ leaves: [], lockSetRoot: zero, lockLeaves: L }), proof: '0x01', memos: [MEMO] };
  const body = encodeSettleCall(call).slice(10), w = (v) => BigInt(v).toString(16).padStart(64, '0');
  const input = '0x6adfa454' + w('0x' + 'a1'.repeat(32)) + w('0x' + 'b2'.repeat(32)) + w(30) + [0, 1, 2].map((i) => w(BigInt('0x' + body.slice(i * 64, (i + 1) * 64)) + 96n)).join('') + body.slice(192);
  const got = scan.decodeSettleCalls(input);
  assert.deepStrictEqual([got.direct, got.calls.map((c) => c.memos)], [true, [[MEMO]]]);
  assert.deepStrictEqual(scan.decodeSettleCalls('0x12345678' + w(32) + w((input.length - 2) / 2) + input.slice(2)).calls.map((c) => c.memos), [[MEMO]], 'inside another call');
  const events = [{ type: 'LockLeavesInserted', txHash: '0xp', blockNumber: 90, logIndex: 0, firstLockIndex: 0, lockLeaves: L }];
  const set = await scan.scanLockLeaves({ events, getTx: async () => ({ input, to: '0x000000000ed1eabd231be41d93b719056f7febfc' }) });
  assert.deepStrictEqual(set.lockMemoCandidates, [[MEMO]]);
  ok('decodeSettleCalls: createPairAndSettle is read like settle');
}

// ── A lock's transaction sent through another contract is read from its trace; one sent to the pool needs none ──
{
  const zero = '0x' + '00'.repeat(32);
  const L = ['0x' + '8c'.repeat(32)];
  const RAN = '0x' + '31'.repeat(6), OUTER = '0x' + '32'.repeat(6);
  const POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC', RELAYER = '0x000000009C28617AC88B52Eae5EFaAcdD4aC34c3', OTHER = '0x' + '77'.repeat(20);
  const call = (memo) => ({ publicValues: encodePublicValuesPrefix({ leaves: [], lockSetRoot: zero, lockLeaves: L }), proof: '0x01', memos: [memo] });
  const mk = (memo) => encodeSettleCall(call(memo));
  const events = [{ type: 'LockLeavesInserted', txHash: '0xt', blockNumber: 80, logIndex: 0, firstLockIndex: 0, lockLeaves: L }];
  let traced = 0;
  const trace = async () => { traced++; return [{ to: OTHER, input: mk(OUTER) }, { to: POOL.toLowerCase(), input: mk(RAN) }]; };
  const read = async (input, to, t = trace) => (await scan.scanLockLeaves({ events, getTx: async () => ({ input, to }), trace: t })).lockMemoCandidates;
  assert.deepStrictEqual(await read(mk(OUTER), OTHER), [[RAN]], 'sent elsewhere: the settle the pool was given');
  assert.deepStrictEqual(await read(mk(OUTER), null), [[RAN]], 'a creation too');
  assert.strictEqual(traced, 2);
  assert.deepStrictEqual(await read(mk(RAN), POOL), [[RAN]], 'sent to the pool');
  assert.deepStrictEqual(await read(mk(RAN), undefined), [[RAN]], 'an input already known to be sent straight');
  assert.deepStrictEqual(await read(encodeRelaySettleCall([call(RAN)]), RELAYER), [[RAN]], 'a relayer batch');
  assert.strictEqual(traced, 2, 'none of those is traced');
  assert.deepStrictEqual(await read(mk(RAN), OTHER, null), [[RAN]], 'with no tracer the input is read as before');
  assert.deepStrictEqual(await read(mk(RAN), OTHER, async () => { throw new Error('no node'); }), [[RAN]], 'and while no node can trace it');
  assert.ok(sentStraight(mk(RAN), POOL.toLowerCase()) && !sentStraight(mk(RAN), RELAYER) && !sentStraight(mk(RAN), OTHER) && !sentStraight(mk(RAN), null));
  assert.ok(sentStraight(encodeRelaySettleCall([call(RAN)]), RELAYER) && !sentStraight(encodeRelaySettleCall([call(RAN)]), OTHER));
  const frame = (type, to, more = {}) => ({ type, to, input: '0x', ...more });
  const tree = frame('CALL', '0x1', { calls: [frame('DELEGATECALL', '0x2'), frame('STATICCALL', '0x3'), frame('CALL', '0x4', { error: 'execution reverted', calls: [frame('CALL', '0x5')] }), frame('CALL', '0x6')] });
  assert.deepStrictEqual(callsRan(tree).map((c) => c.to), ['0x1', '0x6'], 'plain calls that took effect');
  ok('scanLockLeaves: a lock\'s transaction sent through another contract is read from its trace');
}

// ── A relayer batch says what ran only when every call of it did, and only for the locks one of its calls appended ──
{
  const zero = '0x' + '00'.repeat(32), L = ['0x' + '5e'.repeat(32)];
  const POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC', RELAYER = '0x000000009C28617AC88B52Eae5EFaAcdD4aC34c3', TOPIC = '0x' + 'aa'.repeat(32);
  const RAN = '0x' + '31'.repeat(6), LISTED = '0x' + '32'.repeat(6);
  const call = (memo, lockLeaves = L) => ({ publicValues: encodePublicValuesPrefix({ leaves: [], lockSetRoot: zero, lockLeaves }), proof: '0x01', memos: lockLeaves.length ? [memo] : [] });
  const w = (v) => BigInt(v).toString(16).padStart(64, '0');
  const receipt = (submitted, landed, address = RELAYER) => ({ logs: [{ address, topics: [TOPIC], data: '0x' + w(submitted) + w(landed) }] });
  assert.ok(relayedAll(receipt(2, 2), 2, TOPIC) && !relayedAll(receipt(2, 1), 2, TOPIC) && !relayedAll(receipt(1, 1), 2, TOPIC));
  assert.ok(!relayedAll(receipt(2, 2, '0x' + '12'.repeat(20)), 2, TOPIC) && !relayedAll({ logs: [] }, 0, TOPIC) && !relayedAll(null, 1, TOPIC));
  let asked = 0;
  const batch = encodeRelaySettleCall([call(LISTED)]);
  const straight = (input, to, r) => scan.readsStraight(input, to, async () => { asked++; return r; }, TOPIC);
  assert.deepStrictEqual([await straight(encodeSettleCall(call(RAN)), POOL), asked], [true, 0], 'sent to the pool: no receipt needed');
  assert.deepStrictEqual([await straight(batch, RELAYER, receipt(1, 1)), await straight(batch, RELAYER, receipt(1, 0)), await straight(batch, '0x' + '77'.repeat(20), receipt(1, 1))], [true, false, false]);
  const events = [{ type: 'LockLeavesInserted', txHash: '0xb', blockNumber: 70, logIndex: 0, firstLockIndex: 0, lockLeaves: L }];
  let traced = 0;
  const trace = async () => { traced++; return [{ to: POOL.toLowerCase(), input: encodeSettleCall(call(RAN)) }]; };
  const read = async (tx) => (await scan.scanLockLeaves({ events, getTx: async () => tx, trace })).lockMemoCandidates;
  assert.deepStrictEqual([await read({ input: batch }), traced], [[[LISTED]], 0], 'known to say what ran');
  assert.deepStrictEqual([await read({ input: batch, to: RELAYER, straight: false }), traced], [[[RAN]], 1], 'a call did not run');
  assert.deepStrictEqual([await read({ input: encodeRelaySettleCall([call(LISTED, [])]) }), traced], [[[RAN]], 2], 'no call of it appended the lock');
  ok('scanLockLeaves: a relayer batch is read from its input only while that says what ran');
}

console.log(`\n${n}/${n} confidential-lock-scan checks passed`);
