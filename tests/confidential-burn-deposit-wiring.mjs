#!/usr/bin/env node
// Worker wiring for the TAC / cmint-deposit bridge onboarding: makeScanReflectionIndexer routes a 0x2B burn
// of a PRE-EXISTING (never-reflected) note through the realness mirror (verifyProvenanceLeaves over
// valid_leaves = C_0 ∪ authorized cmints) and the canonical scan's foldBurnDepositTx — which, when the
// provenance verifies, folds fold_spent → fold_note_append → fold_burn (onboarding the proven-real note as a
// pool member so the Ethereum OP_BRIDGE_MINT binds v_mint == v_burn), and otherwise folds nothing.
//
// This exercises the WIRING (indexer → canonical fold) with a controllable mirror; the mirror's real crypto
// is covered by tests/burn-deposit-provenance.mjs + the in-zkVM native-exec (tests/gen-reflection-burn-deposit.mjs).
//
// Run: node tests/confidential-burn-deposit-wiring.mjs

import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { createHash } from 'node:crypto';
import { makeScanReflectionIndexer } from '../dapp/confidential-reflection-scan-indexer.js';
import { makeBurnDepositAssembler } from '../dapp/burn-deposit-assembler.js';

const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const dsha256 = (b) => sha256(sha256(b));
const cat = (arrs) => { const t = arrs.reduce((n, a) => n + a.length, 0); const o = new Uint8Array(t); let off = 0; for (const a of arrs) { o.set(a, off); off += a.length; } return o; };
const bytesToHex = (b) => '0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const deps = { secp, keccak256: keccak_256, sha256 };

let failures = 0;
const ok = (c, msg) => { if (c) console.log(`ok   ${msg}`); else { console.error(`FAIL ${msg}`); failures++; } };
const eq = (a, b, msg) => ok(a === b, `${msg}${a === b ? '' : ` (got ${a} exp ${b})`}`);

const v = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const dtx = (b) => '0x' + b.toString(16).padStart(2, '0') + 'ff'.repeat(31); // display-order txid
const reverseHex = (h) => h.replace(/^0x/, '').match(/../g).reverse().join('');
const internalTxid = (display) => '0x' + reverseHex(display);
const ZERO_OWNER = '0x' + '00'.repeat(32);
const hx32 = (x) => '0x' + BigInt(x).toString(16).padStart(64, '0');
const affine = (p) => { const a = p.toAffine(); return { cx: hx32(a.x), cy: hx32(a.y) }; };
const P1 = affine(secp.ProjectivePoint.BASE);
const P2 = affine(secp.ProjectivePoint.BASE.multiply(2n));
const G = '0x' + Buffer.from(secp.ProjectivePoint.BASE.toRawBytes(true)).toString('hex'); // a real compressed point
const coinbase = '0x' + '00'.repeat(120);
const mined = (b) => ({
  blockTxids: [Buffer.alloc(32, 0), Buffer.alloc(32, b)],
  blockWtxids: [Buffer.alloc(32, 0), Buffer.alloc(32, b ^ 0xff)],
  coinbase,
  index: 1,
});

// The batch's first header must CHAIN to the bundle's provenance header: the indexer derives
// batchPrevHash from headers[0]'s prev field (bytes 4..36) and requires the last provHeader to hash to
// it (headerChainReachesBatchPrev), which is what makes a burn-deposit bundle admissible at all.
const PROV_HDR = '0x' + '00'.repeat(80);
const BATCH_HDR = '0x' + '00'.repeat(4)
  + bytesToHex(dsha256(new Uint8Array(80))).replace(/^0x/, '')
  + '00'.repeat(44);

const assetId = v(0xa55e7);
const burned = { cx: v(0xb1), cy: v(0xb2) };
const ETCH_TXID_INT = v(0xe7c4);
const MINT_AUTH = v(0xa17ce);
const CMINT_LEAF = [v(0xc31), v(0xc32)]; // [outpoint, commitmentHash] the cmint mirror returns

// A holder-traced provenance bundle (synthetic; the mirror is stubbed so the lineage content is opaque here).
const mkBundle = (cmints = []) => ({
  assetId,
  nu: v(0x17ad),
  dest: v(0xde57),
  target: v(0x7c7c7c),
  burned,
  burnedInput: { prevTxid: v(0xb117), prevVout: 0 },
  etch: { tx: 'aa'.repeat(40), ...mined(0xe7) },
  provHeaders: [PROV_HDR],
  // `tx` (the full confirmed CXFER bytes) is required: the operator now serializes the provenance blob
  // for SP1 stdin, and ProvenanceWitness recomputes each hop's txid from these bytes.
  cxfers: [{ txid: dtx(0x0a), tx: '0x' + 'cc'.repeat(60), inputs: [{ prevTxid: dtx(0x0b), prevVout: 0, commitment: G }], outputs: [{ commitment: G, vout: 0 }], rangeProof: '0x', kernelSig: '0x' + '11'.repeat(64), ...mined(0x0a) }],
  cmints,
});

// A burnDepositKit whose admission returns a fixed verdict + records what it was asked to decide. The real
// admission (the guest's checks over the emitted blob) is covered by tests/burn-deposit-admission.mjs.
const STUB_LEAF = v(0x1eaf);
function makeKit(verdict) {
  const seen = { args: null, calls: 0 };
  return {
    seen,
    kit: {
      assembler: makeBurnDepositAssembler({ dsha256, cat, bytesToHex }),
      // burnedTxid null: the synthetic burn tx bytes carry no parseable input, so the scan falls back to the vin it
      // already decoded — the same outpoint the guest reads as the burn tx's first input.
      admitBurnDeposit: (args) => { seen.args = args; seen.calls++; return { admitted: verdict, reason: 'stub', burnedTxid: null, burnedVout: 0, burnedNoteLeaf: STUB_LEAF }; },
    },
  };
}

// A scanned block with a single 0x2B burn of a note NOT in the live set (→ the burn-deposit branch).
// Every burn-classified tx now needs its OWN BIP141 witness-commitment inclusion proof, computed from
// the block's own txs — so the synthetic block needs a (synthetic) coinbase at index 0, and the burn
// tx sits at index 1 (blockWitnessCtx requires index > 0, "protocol tx must follow coinbase").
const burnBlock = (txidDisplay) => ({ txs: [
  { txidDisplay: dtx(0x01), rawHex: coinbase, vins: [], decode: null },
  { txidDisplay, rawHex: 'bb'.repeat(40), vins: [{ prevTxidDisplay: dtx(0xb1), vout: 0 }], decode: { type: 'burn', assetId, nullifier: v(0x17ad), dest: v(0xde57), target: v(0x7c7c7c) } },
] });

// ── 1. A VALID burn-deposit folds: note onboarded (poolRoot/noteCount advance), ν spent, burn recorded. ──
{
  const { kit, seen } = makeKit(true);
  const idx = makeScanReflectionIndexer({ ...deps, burnDepositKit: kit });
  const before = idx.state().counts();
  const tx0 = dtx(0x20);
  const input = await idx.assembleBlocks([burnBlock(tx0)], { headers: [BATCH_HDR], anchorHeight: 700, burnDeposits: new Map([[tx0, mkBundle()]]) });
  const after = idx.state().counts();
  const bd = input.blocks[0].txs[1].burnDeposit;
  ok(bd != null, 'valid: a burnDeposit witness is emitted');
  ok(bd && bd.spentInsert && bd.spentInsert.sLowPath.length === 32, 'valid: real spent-insert witness');
  ok(bd && Array.isArray(bd.notePath) && bd.notePath.length === 32, 'valid: note-append path witnessed');
  ok(bd && bd.burnInsert && bd.burnInsert.bLowPath.length === 32, 'valid: real burn-insert witness');
  eq(after.note, before.note + 1, 'valid: the burned note is appended to the pool tree (noteCount +1)');
  eq(after.spent, before.spent + 1, 'valid: ν nullified in the shared spent set');
  eq(after.burn, before.burn + 1, 'valid: bridge-out ν → dest recorded in the burn set');
  ok(seen.args && seen.args.envNu === v(0x17ad), 'valid: admission is asked about the ENVELOPE ν');
  ok(seen.args && seen.args.blobHex.length > 2 && seen.args.provHeaders.length === 1, 'valid: admission sees the exact blob + header chain that is emitted');
  ok(bd && bd.blob === seen.args.blobHex, 'valid: the emitted blob is the one admission decided on');
  ok(bd && bd.coIsMember === 0, 'valid: a fresh outpoint carries a non-membership presence witness');
  // The burn record is keyed by the burn tx's first input and the envelope target, with the admitted leaf.
  const burnId = idx.pool.bridgeBurnId(2, internalTxid(dtx(0xb1)), 0, STUB_LEAF, v(0x7c7c7c));
  ok(idx.state().burnContains(burnId), 'valid: burn id binds the burn tx input 0 + envelope target (not the bundle burnedInput)');
  // The DAG blob rides SP1 stdin now (not the burn tx's witness), so a VALID bundle must serialize one.
  ok(bd && typeof bd.blob === 'string' && bd.blob.length > 2, 'valid: a provenance blob is serialized for stdin');
}

// ── 2. An INVALID burn-deposit folds NOTHING: witness present (stream sync), state unchanged. ──
{
  const { kit } = makeKit(false);
  const idx = makeScanReflectionIndexer({ ...deps, burnDepositKit: kit });
  const before = idx.state().counts();
  const rootsBefore = idx.roots(); // { poolRoot, spentRoot, burnRoot, height } — only height should move
  const tx0 = dtx(0x30);
  const input = await idx.assembleBlocks([burnBlock(tx0)], { headers: [BATCH_HDR], anchorHeight: 701, burnDeposits: new Map([[tx0, mkBundle()]]) });
  const after = idx.state().counts();
  const rootsAfter = idx.roots();
  const bd = input.blocks[0].txs[1].burnDeposit;
  ok(bd != null, 'invalid: a burnDeposit witness is STILL emitted (the guest reads it then skips)');
  // SECURITY: the guest reads prov_headers from stdin and skips on an empty chain, but builds valid_leaves
  // from the on-chain (wtxid-committed) blob independently — so a rejected bundle whose real headers still
  // rode into stdin could let the guest fold a shape the mirror refused. A mirror-rejected bundle MUST emit
  // ZERO prov_headers even though it SUPPLIED real ones (mkBundle provHeaders is non-empty above), so the
  // guest's header check (`refs.is_empty() => skip`) fires. burnWtxidSiblings stays real (guest asserts it).
  ok(bd.provHeaders && bd.provHeaders.length === 0, 'invalid: prov_headers withheld from stdin (guest cleanly skips, cannot fold)');
  ok(Array.isArray(bd.burnWtxidSiblings), 'invalid: burn tx witness-commitment proof still supplied (guest asserts it unconditionally)');
  eq(bd.spentInsert.sLowValue, '0x' + '00'.repeat(32), 'invalid: spent-insert is the zero placeholder');
  eq(after.note, before.note, 'invalid: no note appended');
  eq(after.spent, before.spent, 'invalid: no ν nullified');
  eq(after.burn, before.burn, 'invalid: no burn recorded');
  eq(rootsAfter.poolRoot, rootsBefore.poolRoot, 'invalid: poolRoot unchanged (no note folded)');
  eq(rootsAfter.spentRoot, rootsBefore.spentRoot, 'invalid: spentRoot unchanged');
  eq(rootsAfter.burnRoot, rootsBefore.burnRoot, 'invalid: burnRoot unchanged');
}

// ── 3. MINTABLE: the bundle's cmints are serialized into the blob admission decides on (and the guest reads). ──
{
  const plain = makeKit(true);
  await makeScanReflectionIndexer({ ...deps, burnDepositKit: plain.kit }).assembleBlocks([burnBlock(dtx(0x41))], { headers: [BATCH_HDR], anchorHeight: 702, burnDeposits: new Map([[dtx(0x41), mkBundle()]]) });
  const { kit, seen } = makeKit(true);
  const idx = makeScanReflectionIndexer({ ...deps, burnDepositKit: kit });
  const tx0 = dtx(0x40);
  const cmints = [{ revealTx: 'cc'.repeat(60), commitTx: 'dd'.repeat(30), ...mined(0xcc) }];
  await idx.assembleBlocks([burnBlock(tx0)], { headers: [BATCH_HDR], anchorHeight: 702, burnDeposits: new Map([[tx0, mkBundle(cmints)]]) });
  eq(seen.calls, 1, 'mintable: admission decided once');
  ok(seen.args.blobHex.length > plain.seen.args.blobHex.length, 'mintable: the cmint rides the admitted blob');
}

// ── 3b. A bundle that carries POOL-MEMBERSHIP shortcut leaves folds NOTHING, whatever the mirror would say:
//        a tree leaf commits no outpoint, so such a leaf seeds the DAG with a prover-asserted (outpoint,
//        commitment) pair — the reflection guest refuses the whole blob, and the mirror must agree. ──
{
  const { kit, seen } = makeKit(false); // the real admission refuses a blob with memberships (tests/burn-deposit-admission.mjs)
  const idx = makeScanReflectionIndexer({ ...deps, burnDepositKit: kit });
  const before = idx.state().counts();
  const rootsBefore = idx.roots();
  const tx0 = dtx(0x38);
  const bundle = { ...mkBundle(), poolMemberships: [{ poolRoot: v(0x9001), outpoint: v(0x9002), cx: v(0x9003), cy: v(0x9004), owner: v(0x9005), noteClass: 0, chainBinding: v(0x9006), leafIndex: 0, path: [] }] };
  const input = await idx.assembleBlocks([burnBlock(tx0)], { headers: [BATCH_HDR], anchorHeight: 703, burnDeposits: new Map([[tx0, bundle]]) });
  const after = idx.state().counts();
  const bd = input.blocks[0].txs[1].burnDeposit;
  ok(bd != null, 'pool-membership: a burnDeposit witness is still emitted (stream sync)');
  ok(bd.provHeaders && bd.provHeaders.length === 0, 'pool-membership: prov_headers withheld (guest skips)');
  ok(seen.args && seen.args.blobHex.length > 2, 'pool-membership: the memberships ride the blob admission decides on');
  eq(after.note, before.note, 'pool-membership: no note appended');
  eq(after.spent, before.spent, 'pool-membership: no ν nullified');
  eq(after.burn, before.burn, 'pool-membership: no burn recorded');
  eq(idx.roots().poolRoot, rootsBefore.poolRoot, 'pool-membership: poolRoot unchanged');
}

// ── 3c. A valid burn whose outpoint was already retired by a fast-lane consume folds NOTHING, and carries a
//        MEMBERSHIP presence witness (co_is_member = 1): the guest proves that membership and skips. ──
{
  const { kit } = makeKit(true);
  const idx = makeScanReflectionIndexer({ ...deps, burnDepositKit: kit });
  const acc = idx.pool.makeImtAccumulator();
  acc.insert(idx.pool.outpointKey(internalTxid(dtx(0xb1)), 0));
  idx.state().setConsumedOutpointsLinks(acc.links());
  const before = idx.state().counts();
  const tx0 = dtx(0x39);
  const input = await idx.assembleBlocks([burnBlock(tx0)], { headers: [BATCH_HDR], anchorHeight: 703, burnDeposits: new Map([[tx0, mkBundle()]]) });
  const bd = input.blocks[0].txs[1].burnDeposit;
  const after = idx.state().counts();
  eq(bd.coIsMember, 1, 'fast-lane-consumed: membership presence witness');
  eq(after.note, before.note, 'fast-lane-consumed: no note appended');
  eq(after.spent, before.spent, 'fast-lane-consumed: no ν nullified');
  eq(after.burn, before.burn, 'fast-lane-consumed: no burn recorded');
}

// ── 4. Restart durability: after a valid burn-deposit fold, a snapshot round-trip reconstructs the digest. ──
{
  const { kit } = makeKit(true);
  const idx = makeScanReflectionIndexer({ ...deps, burnDepositKit: kit });
  const tx0 = dtx(0x50);
  await idx.assembleBlocks([burnBlock(tx0)], { headers: [BATCH_HDR], anchorHeight: 703, burnDeposits: new Map([[tx0, mkBundle()]]) });
  const digest = idx.digest();
  const restored = makeScanReflectionIndexer({ ...deps, burnDepositKit: kit });
  restored.load(idx.snapshot());
  eq(restored.digest(), digest, 'snapshot round-trip reconstructs the post-burn-deposit digest');
}

// ── 5. A 0x2B burn of a non-live note with NO bundle: no throw, an empty-provenance skip witness is
//      emitted (the guest reads + folds nothing), state advances only height. Closes the liveness hazard
//      where a bundle-less burn would otherwise wedge the attestation cycle. ──
{
  const { kit } = makeKit(true);
  const idx = makeScanReflectionIndexer({ ...deps, burnDepositKit: kit });
  const before = idx.state().counts();
  const rootsBefore = idx.roots();
  const tx0 = dtx(0x60);
  let input, threw = false;
  try { input = await idx.assembleBlocks([burnBlock(tx0)], { headers: [BATCH_HDR], anchorHeight: 704 /* no burnDeposits */ }); }
  catch { threw = true; }
  ok(!threw, 'no-bundle: assembleBlocks does not throw on a bundle-less burn-deposit');
  const bd = input && input.blocks[0].txs[1].burnDeposit;
  ok(bd != null, 'no-bundle: an empty-provenance skip witness is emitted');
  eq((bd && bd.provHeaders.length) ?? -1, 0, 'no-bundle: skip witness carries empty provenance');
  const after = idx.state().counts();
  eq(after.note, before.note, 'no-bundle: no note appended');
  eq(after.spent, before.spent, 'no-bundle: no ν nullified');
  eq(after.burn, before.burn, 'no-bundle: no burn recorded');
  eq(idx.roots().poolRoot, rootsBefore.poolRoot, 'no-bundle: poolRoot unchanged (folds nothing)');
}

// ── 6. A burn envelope with MULTIPLE live-note spends is skip-not-panic: those spends are still
//      nullified, but no bridge-out burn witness and no burn-deposit witness are emitted. ──
{
  const idx = makeScanReflectionIndexer({ ...deps, burnDepositKit: makeKit(true).kit });
  const pool = idx.pool;
  const seedLive = (displayTxid, vout, point) => {
    const outpoint = pool.outpointKey(internalTxid(displayTxid), vout);
    idx.state().foldOutput(pool.leaf(assetId, point.cx, point.cy, ZERO_OWNER), outpoint, pool.commitmentHash(point.cx, point.cy), assetId);
    idx.coords().set(outpoint.toLowerCase(), point);
  };
  const ptx1 = dtx(0x71), ptx2 = dtx(0x72);
  seedLive(ptx1, 0, P1);
  seedLive(ptx2, 0, P2);
  const before = idx.state().counts();
  const tx0 = dtx(0x73);
  let input, threw = false;
  try {
    input = await idx.assembleBlocks([{ txs: [
      { txidDisplay: dtx(0x01), rawHex: coinbase, vins: [], decode: null },
      {
        txidDisplay: tx0,
        rawHex: 'ee'.repeat(40),
        vins: [{ prevTxidDisplay: ptx1, vout: 0 }, { prevTxidDisplay: ptx2, vout: 0 }],
        decode: { type: 'burn', assetId, nullifier: pool.nullifier(pool.btcNoteLeaf(assetId, P1.cx, P1.cy, ZERO_OWNER)), dest: v(0xde57), target: v(0x7c7c7c) },
      },
    ] }], { headers: [BATCH_HDR], anchorHeight: 705 });
  } catch { threw = true; }
  ok(!threw, 'multi-live burn: assembleBlocks does not throw');
  const tx = (input && input.blocks[0].txs[1]) || { openings: [], spentInserts: [], burnInsert: 'missing', burnDeposit: 'missing' };
  eq(tx.openings.length, 2, 'multi-live burn: both live spends are detected');
  eq(tx.spentInserts.length, 2, 'multi-live burn: both live spends get spent-set witnesses');
  eq(tx.burnInsert, null, 'multi-live burn: no burn-set insert is emitted');
  eq(tx.burnDeposit, null, 'multi-live burn: no burn-deposit witness is emitted');
  const after = idx.state().counts();
  eq(after.live, before.live - 2, 'multi-live burn: live set drops both notes');
  eq(after.spent, before.spent + 2, 'multi-live burn: spent set records both νs');
  eq(after.burn, before.burn, 'multi-live burn: burn set unchanged');
}

// ── 7. A single live spend whose ν does NOT match the burn envelope is also skip-not-panic:
//      the spend is nullified, but there is no ν → dest bridge-out record. ──
{
  const idx = makeScanReflectionIndexer({ ...deps, burnDepositKit: makeKit(true).kit });
  const pool = idx.pool;
  const ptx = dtx(0x81);
  const outpoint = pool.outpointKey(internalTxid(ptx), 0);
  idx.state().foldOutput(pool.leaf(assetId, P1.cx, P1.cy, ZERO_OWNER), outpoint, pool.commitmentHash(P1.cx, P1.cy), assetId);
  idx.coords().set(outpoint.toLowerCase(), P1);
  const before = idx.state().counts();
  const input = await idx.assembleBlocks([{ txs: [
    { txidDisplay: dtx(0x01), rawHex: coinbase, vins: [], decode: null },
    {
      txidDisplay: dtx(0x82),
      rawHex: 'ef'.repeat(40),
      vins: [{ prevTxidDisplay: ptx, vout: 0 }],
      decode: { type: 'burn', assetId, nullifier: v(0xbad), dest: v(0xde57), target: v(0x7c7c7c) },
    },
  ] }], { headers: [BATCH_HDR], anchorHeight: 706 });
  const tx = input.blocks[0].txs[1];
  eq(tx.openings.length, 1, 'mismatched burn: one live spend is detected');
  eq(tx.spentInserts.length, 1, 'mismatched burn: the live spend gets a spent-set witness');
  eq(tx.burnInsert, null, 'mismatched burn: no burn-set insert is emitted');
  eq(tx.burnDeposit, null, 'mismatched burn: no burn-deposit witness is emitted');
  const after = idx.state().counts();
  eq(after.live, before.live - 1, 'mismatched burn: live set drops the spent note');
  eq(after.spent, before.spent + 1, 'mismatched burn: spent set records the ν');
  eq(after.burn, before.burn, 'mismatched burn: burn set unchanged');
}

// ── 8. The burn tx's witness path comes from the scanned block. ──
{
  const scan = async (bundle) => {
    const idx = makeScanReflectionIndexer({ ...deps, burnDepositKit: makeKit(true).kit });
    const input = await idx.assembleBlocks([burnBlock(dtx(0x90))], { headers: [BATCH_HDR], anchorHeight: 707, burnDeposits: new Map([[dtx(0x90), bundle]]) });
    const bd = input.blocks[0].txs[1].burnDeposit;
    return JSON.stringify([bd.burnWtxidSiblings, bd.burnCbTxidSiblings]);
  };
  const plain = await scan(mkBundle());
  const named = await scan({ ...mkBundle(), burnTxWitness: { ...mined(0x91), tx: '0x' + 'cc'.repeat(60) } });
  ok(plain !== JSON.stringify([[], []]) && named === plain, 'witness: taken from the block being read');
}

// ── 9. A bundle the admission cannot judge is not admitted, and the scan carries on. ──
{
  const kit = { assembler: makeKit(true).kit.assembler, admitBurnDeposit: () => { throw new Error('cannot read'); } };
  const idx = makeScanReflectionIndexer({ ...deps, burnDepositKit: kit });
  const before = idx.state().counts();
  let input, threw = false;
  try { input = await idx.assembleBlocks([burnBlock(dtx(0x92))], { headers: [BATCH_HDR], anchorHeight: 708, burnDeposits: new Map([[dtx(0x92), mkBundle()]]) }); }
  catch { threw = true; }
  ok(!threw, 'unjudged: assembleBlocks does not throw');
  const bd = input && input.blocks[0].txs[1].burnDeposit;
  ok(bd && bd.provHeaders.length === 0 && bd.blob === '0x', 'unjudged: an empty-provenance witness is emitted');
  eq(idx.state().counts().note, before.note, 'unjudged: no note appended');
}

console.log(failures ? `\n${failures} FAILURES` : '\nall burn-deposit wiring checks passed');
process.exit(failures ? 1 : 0);
