// Validates the confidential CDP/cBTC ACTION LAYER (dapp/confidential-defi-actions.js) against the REAL
// recovery guard (dapp/confidential-recovery-guard.js) via a mock relay — so every minted leaf gets exactly
// one recovery descriptor that passes the submit-time tripwire (no unrecoverable note). This is the
// lost-funds-critical contract; the on-chain settle + signet are the box's job. Run: node tests/confidential-defi-actions.mjs
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { createHash } from 'node:crypto';
import { randomScalar } from '../dapp/bulletproofs-plus.js';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { makeConfidentialCdp } from '../dapp/confidential-cdp.js';
import { signSchnorr } from '../dapp/bulletproofs.js';
import { makeConfidentialFarm } from '../dapp/confidential-farm.js';
import { makeConfidentialIndexer } from '../dapp/confidential-indexer.js';
import { makeRecoveryGuard } from '../dapp/confidential-recovery-guard.js';
import { makeConfidentialDefiActions } from '../dapp/confidential-defi-actions.js';
import assert from 'node:assert';

const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const keccak256 = (b) => keccak_256(b);
const pool = makeConfidentialPool({ secp, keccak256, sha256 });
const cdp = makeConfidentialCdp({ keccak256, pool, signSchnorr });
const farm = makeConfidentialFarm({ keccak256, pool });
const indexer = makeConfidentialIndexer({ secp, keccak256, sha256 });
const memo = indexer._memo;
const guard = makeRecoveryGuard({ memo });
let n = 0; const ok = (s) => { console.log('  ok -', s); n++; };

// Mock relay: run the REAL guard's seal + submit-time tripwire (throws on an unrecoverable leaf), capture shape.
const submits = [];
const relay = {
  settle: async ({ type, op, leaves = [], outputs = [], ephRand }) => {
    const memos = guard.sealMemosForOutputs({ outputs, ephRand });
    guard.assertOutputsRecoverable({ leaves, outputs, memos }); // ← the lost-funds tripwire
    submits.push({ type, leaves: leaves.length, outputs: outputs.length, memos: memos.length });
    return { jobId: 'mock', status: 'settled' };
  },
};

const priv = (BigInt(randomScalar()) % secp.CURVE.n) || 1n;
const pubHex = '0x' + Buffer.from(secp.ProjectivePoint.BASE.multiply(priv).toRawBytes(true)).toString('hex');
const id = { owner: '0x' + '07'.repeat(32), pubHex, secret: randomScalar() };
const chainBindingHex = () => '0x' + '11'.repeat(32);
const actions = makeConfidentialDefiActions({ pool, cdp, farm, relay, id, chainBindingHex, secp });

const controller = '0x' + 'c1'.repeat(20), nonce = '0x' + '81'.repeat(32), rateSnapshot = '0x' + '00'.repeat(32);
const assetA = '0x' + 'aa'.repeat(32), assetB = '0x' + 'bb'.repeat(32);
const coll = (asset, value, leafIndex) => { const blinding = randomScalar(); return { asset, ...pool.commitXY(value, blinding), value, blinding, leafIndex, path: pool.zeros }; };

const freshPositionKey = () => {
  const priv = (BigInt(randomScalar()) % secp.CURVE.n) || 1n;
  const owner = '0x' + Buffer.from(secp.ProjectivePoint.BASE.multiply(priv).toRawBytes(true).slice(1)).toString('hex');
  return { priv: '0x' + priv.toString(16).padStart(64, '0'), owner };
};
const freshPositionOwner = () => freshPositionKey().owner;

// openCdp — one debt note leaf ⇒ one memo-sealed descriptor (recoverable)
{
  await actions.openCdp({ controller, debtValue: 1000n, nonce, rateSnapshot, fee: 30n, collateral: [coll(assetA, 600n, 0)], spendRoot: '0x' + '22'.repeat(32), debtBlinding: randomScalar(), positionOwner: freshPositionOwner(), debtNk: randomScalar(), acknowledgeFeeShortfall: true });
  const s = submits.at(-1);
  assert.equal(s.type, 'cdpmint'); assert.equal(s.leaves, 1); assert.equal(s.outputs, 1);
  ok('openCdp: debt note leaf has a recoverable memo descriptor (tripwire passes)');
}
// openCdp with selfSettle — the relay only proves; the borrower's settle carries exactly the memos the proof committed
// to, as relay.prove hands them back (here, the ones this call sealed)
{
  let proofMemos = null;
  const proveRelay = {
    ...relay,
    settle: async () => { throw new Error('a self-settled open must not be relay-settled'); },
    submitOp: async ({ mode, outputs, leaves, ephRand }) => {
      const sealedMemos = guard.sealMemosForOutputs({ outputs, ephRand });
      guard.assertOutputsRecoverable({ leaves, outputs, memos: sealedMemos });
      proofMemos = guard.sealMemosForOutputs({ outputs, ephRand });   // the first press's, which the proof commits to
      return { jobId: 'p1', status: mode === 'prove' ? 'queued' : 'bad-mode', sealedMemos };
    },
    waitForProof: async (jobId) => ({ jobId, status: 'proven', publicValues: '0x01', proof: '0x02', memos: proofMemos }),
    provenMemos: (st, { leaves, outputs }) => { guard.assertOutputsRecoverable({ leaves, outputs, memos: st.memos }); return st.memos; },
  };
  const mine = makeConfidentialDefiActions({ pool, cdp, farm, relay: proveRelay, id, chainBindingHex, secp });
  let sent = null;
  const r = await mine.openCdp({ controller, debtValue: 1000n, nonce, rateSnapshot, fee: 0n, collateral: [coll(assetA, 600n, 2)], spendRoot: '0x' + '22'.repeat(32), debtBlinding: randomScalar(), positionOwner: freshPositionOwner(), debtNk: randomScalar(),
    selfSettle: async (x) => { sent = x; return { txHash: '0x' + 'ab'.repeat(32) }; } });
  assert.equal(sent.publicValues, '0x01'); assert.equal(sent.proof, '0x02'); assert.deepEqual(sent.memos, proofMemos);
  assert.equal(r.txHash, '0x' + 'ab'.repeat(32)); assert.equal(r.jobId, 'p1');
  ok('openCdp selfSettle: prove-only, then the borrower settles the proof with the memos it commits to');
}
// openCdp — debtNk required whenever debtValue > 0 (else the leaf the assembler computes locally would
// diverge from the guest's actual debt_owner-keyed leaf — the exact bug this test guards against)
{
  let threw = false;
  try {
    await actions.openCdp({ controller, debtValue: 1000n, nonce, rateSnapshot, fee: 30n, collateral: [coll(assetA, 600n, 0)], spendRoot: '0x' + '22'.repeat(32), debtBlinding: randomScalar(), positionOwner: freshPositionOwner() });
  } catch { threw = true; }
  assert.ok(threw, 'openCdp must reject a real (debtValue > 0) mint with no debtNk');
  ok('openCdp: missing debtNk on a real mint is rejected, not silently mis-keyed');
}
// openCdp bond (debtValue=0) — no minted note ⇒ no descriptor, no debtNk needed
{
  await actions.openCdp({ controller, debtValue: 0n, nonce, rateSnapshot, collateral: [coll(assetA, 500n, 1)], spendRoot: '0x' + '22'.repeat(32), positionOwner: freshPositionOwner() });
  const s = submits.at(-1);
  assert.equal(s.leaves, 0); assert.equal(s.outputs, 0);
  ok('openCdp bond: no minted note ⇒ empty leaves/outputs (no strand)');
}
// closeCdp — one descriptor per released leg
{
  const posKey = freshPositionKey();
  await actions.closeCdp({ controller, debtValue: 1000n, nonce, rateSnapshot, basket: [{ asset: assetB, value: 800n }, { asset: assetA, value: 600n }], positionIndex: 2, positionPath: pool.zeros, spendRoot: '0x' + '22'.repeat(32), cdpPositionRoot: '0x' + '44'.repeat(32), fee: 30n, releaseBlindings: [randomScalar(), randomScalar()], releaseNks: [randomScalar(), randomScalar()], debtNotes: [{ ...pool.commitXY(1000n, randomScalar()), value: 1000n, blinding: randomScalar(), owner: id.owner, leafIndex: 7, path: pool.zeros }], positionOwner: posKey.owner, positionOwnerPriv: posKey.priv });
  const s = submits.at(-1);
  assert.equal(s.type, 'cdpclose'); assert.equal(s.leaves, 2); assert.equal(s.outputs, 2);
  ok('closeCdp: each released leg has a recoverable descriptor; burned debt notes carry none');
}
// mintCbtc — bearer note ⇒ SEED-DERIVED descriptor (empty memo, still passes the tripwire)
{
  await actions.mintCbtc({ outpoint: '0x' + '5a'.repeat(32), vBtc: 100000n, blinding: randomScalar() });
  const s = submits.at(-1);
  assert.equal(s.type, 'cbtcmint'); assert.equal(s.leaves, 1); assert.equal(s.outputs, 1);
  ok('mintCbtc: bearer cBTC note is seed-derived (recovery scan re-derives the blinding) — tripwire passes');
}
// topupCdp — appends a position, no minted note
{
  const topupKey = freshPositionKey();
  // The added collateral's OWN spend owner = H(nk) — distinct from the position's BIP-340 auth key
  // (topupKey.owner); the guest witnesses it independently (main.rs OP_CDP_TOPUP's coll_owner).
  const addedNk = randomScalar();
  const addedLeg = { ...coll(assetB, 400n, 4), owner: pool.nkToOwner(addedNk), nk: addedNk };
  await actions.topupCdp({ controller, debtValue: 1000n, oldNonce: nonce, newNonce: '0x' + '82'.repeat(32), rateSnapshot, oldBasket: [{ asset: assetA, value: 600n }], addedCollateral: [addedLeg], positionIndex: 2, positionPath: pool.zeros, spendRoot: '0x' + '22'.repeat(32), cdpPositionRoot: '0x' + '44'.repeat(32), positionOwner: topupKey.owner, positionOwnerPriv: topupKey.priv });
  const s = submits.at(-1);
  assert.equal(s.type, 'cdptopup'); assert.equal(s.leaves, 0); assert.equal(s.outputs, 0);
  ok('topupCdp: no minted note ⇒ empty leaves/outputs');
}

// bondFarm — receipt note is owner-blinded ⇒ seed-derived (recovered by the receipt scan), legs spent
{
  const lpAsset = '0x' + 'dd'.repeat(32);
  const lb = randomScalar();
  // Each bonded leg carries its OWN spend owner = H(nk) — distinct from the position's BIP-340 receipt
  // key (bondKey.owner); main.rs OP_FARM_BOND now witnesses it independently (leg_auth), never reusing
  // the position owner for a native leg (which would make the position permanently unharvestable).
  const legNk = randomScalar();
  const legs = [{ asset: lpAsset, ...pool.commitXY(100n, lb), value: 100n, blinding: lb, index: 0, path: pool.zeros, owner: pool.nkToOwner(legNk), nk: legNk }];
  const bondKey = freshPositionKey();
  await actions.bondFarm({ controller, nonce, lpAsset, legs, spendRoot: '0x' + '22'.repeat(32), receiptOwner: bondKey.owner });
  const s = submits.at(-1);
  assert.equal(s.type, 'farmbond'); assert.equal(s.leaves, 1); assert.equal(s.outputs, 1);
  ok('bondFarm: receipt seed-derived (recovered by the receipt scan); bonded legs spent');
}
// harvestFarm — receipt is STABLE (neither consumed nor re-minted), so the guest emits ONE leaf: the reward note
{
  const rewardAsset = '0x' + 'ee'.repeat(32), reward = 50n, fee = 5n, rb = randomScalar();
  const rewardNote = { ...pool.commitXY(reward - fee, rb), blinding: rb };
  const harvKey = freshPositionKey();
  await actions.harvestFarm({ controller, shares: 100n, nonce, harvestNonce: '0x' + '82'.repeat(32), reward, oldIndex: 1, oldPath: pool.zeros, lpAsset: '0x' + 'dd'.repeat(32), rewardAsset, rewardNote, rewardNk: randomScalar(), fee, spendRoot: '0x' + '22'.repeat(32), receiptOwner: harvKey.owner, receiptOwnerPriv: harvKey.priv });
  const s = submits.at(-1);
  assert.equal(s.type, 'farmharvest'); assert.equal(s.leaves, 1); assert.equal(s.outputs, 1);
  ok('harvestFarm: reward note memo-sealed; the stable receipt mints no leaf');
}
// unbondFarm — released LP-share note is owned ⇒ memo-sealed
{
  const lpAsset = '0x' + 'dd'.repeat(32), rb = randomScalar();
  const releaseNote = { ...pool.commitXY(100n, rb), blinding: rb };
  const unbondKey = freshPositionKey();
  await actions.unbondFarm({ controller, shares: 100n, nonce, lpAsset, oldIndex: 1, oldPath: pool.zeros, releaseNote, lpNk: randomScalar(), fee: 0n, spendRoot: '0x' + '22'.repeat(32), receiptOwner: unbondKey.owner, receiptOwnerPriv: unbondKey.priv });
  const s = submits.at(-1);
  assert.equal(s.type, 'farmunbond'); assert.equal(s.leaves, 1); assert.equal(s.outputs, 1);
  ok('unbondFarm / withdrawSavings: released LP-share note memo-sealed');
}

// harvestFarm and unbondFarm with selfSettle — the way out when the relay's free settles are used up: the relay only proves,
// the account sends the settle, and it carries exactly the memos the proof committed to (so the reward note and the released
// LP-share note stay recoverable from the key).
{
  for (const kind of ['harvest', 'unbond']) {
    let proofMemos = null, submitted = null;
    const proveRelay = {
      ...relay,
      settle: async () => { throw new Error(`a self-settled ${kind} must not be relay-settled`); },
      submitOp: async (spec) => {
        submitted = spec;
        const sealedMemos = guard.sealMemosForOutputs({ outputs: spec.outputs, ephRand: spec.ephRand });
        guard.assertOutputsRecoverable({ leaves: spec.leaves, outputs: spec.outputs, memos: sealedMemos });
        proofMemos = guard.sealMemosForOutputs({ outputs: spec.outputs, ephRand: spec.ephRand });
        return { jobId: `p-${kind}`, status: spec.mode === 'prove' ? 'queued' : 'bad-mode', sealedMemos };
      },
      waitForProof: async (jobId) => ({ jobId, status: 'proven', publicValues: '0x01', proof: '0x02', memos: proofMemos }),
      provenMemos: (st, { leaves, outputs }) => { guard.assertOutputsRecoverable({ leaves, outputs, memos: st.memos }); return st.memos; },
    };
    const mine = makeConfidentialDefiActions({ pool, cdp, farm, relay: proveRelay, id, chainBindingHex, secp });
    const key = freshPositionKey(), lpAsset = '0x' + 'dd'.repeat(32), rb = randomScalar();
    let sent = null;
    const selfSettle = async (x) => { sent = x; return { txHash: '0x' + 'cd'.repeat(32) }; };
    let r;
    if (kind === 'harvest') {
      const rewardNote = { ...pool.commitXY(45n, rb), blinding: rb };
      r = await mine.harvestFarm({ controller, shares: 100n, nonce, harvestNonce: '0x' + '85'.repeat(32), reward: 50n, oldIndex: 1, oldPath: pool.zeros, lpAsset, rewardAsset: '0x' + 'ee'.repeat(32), rewardNote, rewardNk: randomScalar(), fee: 5n, spendRoot: '0x' + '22'.repeat(32), receiptOwner: key.owner, receiptOwnerPriv: key.priv, selfSettle });
    } else {
      const releaseNote = { ...pool.commitXY(100n, rb), blinding: rb };
      r = await mine.unbondFarm({ controller, shares: 100n, nonce, lpAsset, oldIndex: 1, oldPath: pool.zeros, releaseNote, lpNk: randomScalar(), fee: 0n, spendRoot: '0x' + '22'.repeat(32), receiptOwner: key.owner, receiptOwnerPriv: key.priv, selfSettle });
    }
    assert.equal(submitted.mode, 'prove'); assert.equal(submitted.type, kind === 'harvest' ? 'farmharvest' : 'farmunbond');
    assert.equal(sent.publicValues, '0x01'); assert.equal(sent.proof, '0x02'); assert.deepEqual(sent.memos, proofMemos); assert.equal(sent.memos.length, 1);
    assert.equal(r.txHash, '0x' + 'cd'.repeat(32)); assert.equal(r.jobId, `p-${kind}`);
    ok(`${kind}Farm selfSettle: prove-only, then the account settles the proof with the memos it commits to`);
  }
}

// With the holder's own prover set (relay.useProver), a self-settled farm or CDP op is proved there through relay.prove: the relay's
// submit is never called, and the settle carries the proof and the memos the own proof committed to.
{
  for (const kind of ['bond', 'harvest']) {
    let proved = null, sent = null;
    const ownRelay = {
      ...relay,
      ownProving: () => true,
      settle: async () => { throw new Error('an own-proved op is not relay-settled'); },
      submitOp: async () => { throw new Error('an own-proved op is not submitted to the relay'); },
      prove: async (spec) => {
        const memos = guard.sealMemosForOutputs({ outputs: spec.outputs, ephRand: spec.ephRand });
        guard.assertOutputsRecoverable({ leaves: spec.leaves, outputs: spec.outputs, memos });
        proved = { type: spec.type, memos };
        return { jobId: `spn:${kind}`, status: 'proven', publicValues: '0x0a', proof: '0x0b', memos, own: true };
      },
    };
    const mine = makeConfidentialDefiActions({ pool, cdp, farm, relay: ownRelay, id, chainBindingHex, secp });
    const key = freshPositionKey(), lpAsset = '0x' + 'dd'.repeat(32), rb = randomScalar();
    const selfSettle = async (x) => { sent = x; return { txHash: '0x' + 'ef'.repeat(32) }; };
    let r;
    if (kind === 'bond') {
      const legNk = randomScalar();
      const leg = { asset: lpAsset, ...pool.commitXY(100n, rb), value: 100n, blinding: rb, index: 0, path: pool.zeros, owner: pool.nkToOwner(legNk), nk: legNk };
      r = await mine.bondFarm({ controller, nonce, lpAsset, legs: [leg], spendRoot: '0x' + '22'.repeat(32), receiptOwner: key.owner, selfSettle });
    } else {
      const rewardNote = { ...pool.commitXY(45n, rb), blinding: rb };
      r = await mine.harvestFarm({ controller, shares: 100n, nonce, harvestNonce: '0x' + '86'.repeat(32), reward: 50n, oldIndex: 1, oldPath: pool.zeros, lpAsset, rewardAsset: '0x' + 'ee'.repeat(32), rewardNote, rewardNk: randomScalar(), fee: 5n, spendRoot: '0x' + '22'.repeat(32), receiptOwner: key.owner, receiptOwnerPriv: key.priv, selfSettle });
    }
    assert.equal(proved.type, kind === 'bond' ? 'farmbond' : 'farmharvest');
    assert.equal(sent.publicValues, '0x0a'); assert.equal(sent.proof, '0x0b'); assert.deepEqual(sent.memos, proved.memos);
    assert.equal(r.txHash, '0x' + 'ef'.repeat(32)); assert.equal(r.jobId, `spn:${kind}`);
    ok(`${kind}Farm with the holder's own prover: proved through relay.prove, never submitted to the relay, settled from the account`);
  }
}

// Memo ephemerals are fresh per memo and never the wallet nk; each memo opens to a note whose nk owns its leaf.
{
  const sealed = [];
  const capRelay = { settle: async ({ leaves = [], outputs = [], ephRand }) => {
    const memos = guard.sealMemosForOutputs({ outputs, ephRand });
    guard.assertOutputsRecoverable({ leaves, outputs, memos });
    memos.forEach((m, i) => sealed.push({ memo: m, leaf: leaves[i] }));
    return { jobId: 'mock', status: 'settled' };
  } };
  const walletNk = '0x' + BigInt(randomScalar()).toString(16).padStart(64, '0');
  const idW = { owner: pool.nkToOwner(walletNk), pubHex, secret: walletNk };
  const acts = makeConfidentialDefiActions({ pool, cdp, farm, relay: capRelay, id: idW, chainBindingHex, secp });
  const debtNk = randomScalar();
  await acts.openCdp({ controller, debtValue: 1000n, rateSnapshot, fee: 30n, collateral: [coll(assetA, 600n, 0)], spendRoot: '0x' + '22'.repeat(32), debtBlinding: randomScalar(), positionOwner: freshPositionOwner(), debtNk, acknowledgeFeeShortfall: true });
  await acts.openCdp({ controller, debtValue: 1000n, rateSnapshot, fee: 30n, collateral: [coll(assetA, 600n, 1)], spendRoot: '0x' + '22'.repeat(32), debtBlinding: randomScalar(), positionOwner: freshPositionOwner(), debtNk: randomScalar(), acknowledgeFeeShortfall: true });
  const rb = randomScalar(), hk = freshPositionKey();
  await acts.harvestFarm({ controller, shares: 100n, nonce, harvestNonce: '0x' + '83'.repeat(32), reward: 50n, oldIndex: 1, oldPath: pool.zeros, lpAsset: '0x' + 'dd'.repeat(32), rewardAsset: '0x' + 'ee'.repeat(32), rewardNote: { ...pool.commitXY(45n, rb), blinding: rb }, rewardNk: randomScalar(), fee: 5n, spendRoot: '0x' + '22'.repeat(32), receiptOwner: hk.owner, receiptOwnerPriv: hk.priv });
  assert.equal(sealed.length, 3);
  const ephs = sealed.map(({ memo: m }) => memo.decodeMemo(m).ephemeralPub.toLowerCase());
  assert.equal(new Set(ephs).size, 3, 'every memo has its own ephemeral pubkey');
  const nkPub = '0x' + Buffer.from(secp.ProjectivePoint.BASE.multiply(BigInt(walletNk) % secp.CURVE.n).toRawBytes(true)).toString('hex');
  assert.ok(!ephs.includes(nkPub.toLowerCase()), 'no memo ephemeral is the wallet nk');
  for (const { memo: m, leaf } of sealed) {
    const note = memo.openMemo(priv, leaf, m);
    assert.ok(note, 'the owner opens the memo');
    assert.equal(String(pool.nkToOwner(note.secret)).toLowerCase(), String(note.owner).toLowerCase(), 'the sealed nk owns the leaf');
    assert.notEqual(String(note.owner).toLowerCase(), idW.owner.toLowerCase(), 'no minted note uses the wallet-constant owner');
  }
  ok('memos: fresh ephemeral per memo (not the wallet nk); each opens to a fresh nk that owns its leaf');
}
// A minted note must carry its own nk: a descriptor whose owner is not H(nk) is refused before submit.
{
  let threw = null; const hk = freshPositionKey();
  try {
    await actions.harvestFarm({ controller, shares: 100n, nonce, harvestNonce: '0x' + '84'.repeat(32), reward: 50n, oldIndex: 1, oldPath: pool.zeros, lpAsset: '0x' + 'dd'.repeat(32), rewardAsset: '0x' + 'ee'.repeat(32), rewardNote: { ...pool.commitXY(50n, 7n), blinding: 7n }, rewardNk: undefined, spendRoot: '0x' + '22'.repeat(32), receiptOwner: hk.owner, receiptOwnerPriv: hk.priv });
  } catch (e) { threw = e; }
  assert.ok(threw && /rewardNk/.test(threw.message), 'harvest without a fresh reward nk is refused');
  ok('minted notes require their own fresh nk');
}

// proveWrapCdpMint — prove-only: the debt note is the only minted leaf and is recoverable from its memo, the router's deposit commit comes
// back with the proof, and a proof that did not come back is an error, not a loan.
{
  let seen = null, answer = 'proven', pvLeaf = null, pvDeposits = null;
  // Just enough PublicValues: the tuple offset, the six head words, an empty nullifier list, then the leaves and the consumed deposit ids.
  const word = (x) => BigInt(x).toString(16).padStart(64, '0'), strip = (x) => String(x).replace(/^0x/, '');
  const pvOf = (leaves, deps) => '0x' + word(32) + word(0) + word(0) + word(0) + word(6 * 32) + word(7 * 32) + word((8 + leaves.length) * 32) + word(0)
    + word(leaves.length) + leaves.map(strip).join('') + word(deps.length) + deps.map(strip).join('');
  const proveRelay = { ...relay, settle: async () => { throw new Error('a wrap-and-borrow is proved only: the router settles it'); },
    prove: async (spec) => {
      seen = spec;
      const memos = guard.sealMemosForOutputs({ outputs: spec.outputs, ephRand: spec.ephRand });
      guard.assertOutputsRecoverable({ leaves: spec.leaves, outputs: spec.outputs, memos });   // ← the lost-funds tripwire
      return { status: answer, jobId: 'p1', publicValues: pvOf([pvLeaf || spec.leaves[0]], pvDeposits || spec.op.depositIds), proof: '0x02', memos };
    } };
  const act = makeConfidentialDefiActions({ pool, cdp, farm, relay: proveRelay, id, chainBindingHex, secp });
  const pk = freshPositionKey(), args = { controller, debtValue: 1000n, rateSnapshot, deposits: [{ asset: assetA, value: 2000n }], debtBlinding: randomScalar(), positionOwner: pk.owner, debtNk: randomScalar() };
  const r = await act.proveWrapCdpMint(args);
  assert.equal(seen.type, 'wrapcdpmint'); assert.equal(seen.leaves.length, 1); assert.equal(seen.outputs.length, 1);
  assert.equal(seen.op.commits, undefined, 'the router commits are not part of the witness');
  assert.equal(seen.op.legs.length, 1); assert.equal(seen.op.legs[0].value, '2000');
  assert.equal(r.commits.length, 1);
  assert.equal(r.commits[0], pool.depositCommit(seen.op.legs[0].cx, seen.op.legs[0].cy, pk.owner), 'the commit the router wraps under is owner-pinned to the position owner');
  assert.equal(r.memos.length, 1); assert.equal(r.publicValues, pvOf([seen.leaves[0]], seen.op.depositIds)); assert.equal(r.proof, '0x02');
  const again = await act.proveWrapCdpMint({ ...args, positionOwner: freshPositionOwner(), debtBlinding: randomScalar() });
  assert.notEqual(again.commits[0], r.commits[0], 'each deposit has a blinding of its own: no two commits repeat');
  await assert.rejects(() => act.proveWrapCdpMint({ ...args, positionOwner: null }), /positionOwner/, 'a fresh position owner is required');
  await assert.rejects(() => act.proveWrapCdpMint({ ...args, debtNk: null }), /debtNk/, 'the debt note needs its own fresh nk');
  pvLeaf = '0x' + 'ab'.repeat(32);
  await assert.rejects(() => act.proveWrapCdpMint(args), /not for this loan/, 'a proof whose new leaf is not this debt note is refused');
  pvLeaf = null; pvDeposits = ['0x' + 'cd'.repeat(32)];
  await assert.rejects(() => act.proveWrapCdpMint(args), /not for this loan/, 'a proof that consumes some other deposit is refused');
  pvDeposits = null;
  answer = 'failed';
  await assert.rejects(() => act.proveWrapCdpMint(args), /Nothing was sent/, 'a proof that did not come back is refused before anything is sent');
  ok('proveWrapCdpMint: prove-only, one recoverable debt note, an owner-pinned commit back for the router, and no loan without a proof');
}

console.log(`confidential-defi-actions: all ${n} checks passed`);
