// Stealth-credit persistence shape test.
//
// Verifies the localStorage JSON shape used by recordStealthCredit /
// getStealthCredit / loadStealthCredits (defined in dapp/tacit.js). The
// persistence layer is what enables recovery-from-seed for stealth-received
// UTXOs: without it, a page reload silently drops stealth credits from the
// user's balance.
//
// We can't import dapp/tacit.js directly in node (DOM + localStorage), so
// this test mirrors the JSON shape and exercises the round-trip semantics
// the dapp relies on at rehydration time.

import * as fs from 'node:fs';
import { hexToBytes, bytesToHex } from '@noble/hashes/utils';

const src = fs.readFileSync(new URL('../dapp/tacit.js', import.meta.url), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`✓ ${name}`); passed++; }
  catch (e) { console.error(`✗ ${name}\n  ${e.message}`); failed++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assert'); }
function assertEq(a, b, msg) { if (a !== b) throw new Error(`${msg || 'assertEq'}: ${a} !== ${b}`); }

// --- Shape mirror -----------------------------------------------------------
// Mirrors the dapp's recordStealthCredit / getStealthCredit semantics.
// The on-disk record carries `b` (stealthBlindingHex) and never caches tweaked_sk — the dapp re-derives
// tweaked_sk = (wallet.priv + b) mod n at unlock time, so localStorage alone, without the password, cannot spend.
function makeShape({ amount, amountBlinding, stealthBlinding, commitmentHex, senderPubHex, assetIdHex, blockTime }) {
  return {
    assetIdHex,
    amount: amount.toString(),
    amountBlinding: bytesToHex(_be32(amountBlinding)),
    stealthBlindingHex: bytesToHex(_be32(stealthBlinding)),
    commitmentHex: commitmentHex || null,
    senderPubHex: senderPubHex || null,
    blockTime: blockTime || null,
  };
}
function loadShape(s) {
  return {
    assetIdHex: s.assetIdHex,
    amount: BigInt(s.amount),
    amountBlinding: BigInt('0x' + s.amountBlinding),
    stealthBlindingHex: s.stealthBlindingHex,
    commitmentHex: s.commitmentHex || null,
    senderPubHex: s.senderPubHex || null,
    blockTime: s.blockTime || null,
  };
}
function _be32(n) {
  if (typeof n !== 'bigint') throw new Error('bigint expected');
  if (n < 0n) throw new Error('non-negative bigint expected');
  const out = new Uint8Array(32);
  let v = n;
  for (let i = 31; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
}

// --- Tests ------------------------------------------------------------------
test('shape: amount/amountBlinding/stealthBlinding bigint round-trip via decimal+hex strings', () => {
  const amount = 1234567890n;
  const amountBlinding = 0x9a4b3c2d1e0f1a2b3c4d5e6f0a1b2c3d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5bn;
  const stealthBlinding = 0xa5b4c3d2e1f0091827364554637281909182736455463728190a1b2c3d4e5f60n;
  const s = makeShape({
    amount, amountBlinding, stealthBlinding,
    commitmentHex: '02' + 'bb'.repeat(32),
    senderPubHex: '03' + 'cc'.repeat(32),
    assetIdHex: 'dd'.repeat(32),
    blockTime: 1716000000,
  });
  const r = loadShape(s);
  assertEq(r.amount, amount, 'amount round-trip');
  assertEq(r.amountBlinding, amountBlinding, 'amountBlinding round-trip');
  assertEq(BigInt('0x' + r.stealthBlindingHex), stealthBlinding, 'stealthBlinding round-trip');
  assertEq(r.commitmentHex, '02' + 'bb'.repeat(32), 'commitment preserved');
  assertEq(r.senderPubHex, '03' + 'cc'.repeat(32), 'senderPub preserved');
  assertEq(r.assetIdHex, 'dd'.repeat(32), 'assetId preserved');
  assertEq(r.blockTime, 1716000000, 'blockTime preserved');
  assert(!('tweakedSkHex' in s), 'tweaked_sk MUST NOT be persisted (§H.2)');
});

test('shape: nullable fields tolerate undefined inputs', () => {
  const s = makeShape({
    amount: 0n, amountBlinding: 1n, stealthBlinding: 2n,
    assetIdHex: 'ee'.repeat(32),
  });
  assertEq(s.commitmentHex, null);
  assertEq(s.senderPubHex, null);
  assertEq(s.blockTime, null);
  const r = loadShape(s);
  assertEq(r.commitmentHex, null);
  assertEq(r.senderPubHex, null);
  assertEq(r.blockTime, null);
});

test('shape: blinding hex fields are exactly 64 chars (32 bytes BE)', () => {
  const s = makeShape({
    amount: 1n,
    amountBlinding: 0x01n,
    stealthBlinding: 0x02n,
    assetIdHex: 'ee'.repeat(32),
  });
  assertEq(s.amountBlinding.length, 64, 'amountBlinding hex must be 64 chars');
  assertEq(s.stealthBlindingHex.length, 64, 'stealthBlindingHex must be 64 chars');
  assert(s.amountBlinding.endsWith('01'), 'amountBlinding BE-encodes correctly');
  assert(s.stealthBlindingHex.endsWith('02'), 'stealthBlindingHex BE-encodes correctly');
  const r = loadShape(s);
  assertEq(r.amountBlinding, 1n, 'amountBlinding round-trip preserves small bigint');
});

test('shape: large bigint amount survives JSON.stringify round-trip', () => {
  const amount = (1n << 60n) - 1n;  // beyond Number.MAX_SAFE_INTEGER (2^53-1)
  const s = makeShape({
    amount, amountBlinding: 1n, stealthBlinding: 2n,
    assetIdHex: 'ee'.repeat(32),
  });
  const stored = JSON.stringify(s);
  const reread = JSON.parse(stored);
  const r = loadShape(reread);
  assertEq(r.amount, amount, 'big amount survives JSON round-trip');
});

test('integration: dapp/tacit.js exports the new persistence helpers', () => {
  // Smoke check that the helper names exist in the dapp file. Failure here
  // means the helpers were renamed without updating call sites.
  for (const name of [
    'recordStealthCredit', 'getStealthCredit', 'loadStealthCredits',
    'removeStealthCredit',
    'scanAssetForStealthReceipts',
    'parseRecipientInput',
  ]) {
    assert(src.includes(`function ${name}`) || src.includes(`async function ${name}`),
      `missing function: ${name}`);
  }
  // Persistence key follows the standard tacit-v1 naming convention.
  assert(src.includes("`tacit-stealth-credits-v1:${NET.name}:${pubHex}`"),
    'stealth-credits localStorage key naming drifted');
});

test('integration: scanHoldings rehydrates stealth credits before returning', () => {
  // The rehydration block runs from its loadStealthCredits() call to its catch. Failing this test means the
  // block was deleted or moved out of scope and reload recovery is silently broken.
  const rehydrateStart = 'const credits = loadStealthCredits();';
  const rehydrateEnd = "console.warn('stealth-credit rehydration failed:'";
  const startIdx = src.indexOf(rehydrateStart);
  const endIdx = src.indexOf(rehydrateEnd, startIdx);
  assert(startIdx > 0, 'rehydration block missing');
  assert(endIdx > startIdx, 'rehydration block end missing or out of order');
  const block = src.slice(startIdx, endIdx);
  assert(block.includes('loadStealthCredits('), 'rehydration block does not load credits');
  assert(block.includes('getOutspend('), 'rehydration block does not check liveness');
  assert(block.includes('removeStealthCredit('), 'rehydration block does not clean spent credits');
});

test('integration: CXFER sender accepts stealthAddress recipient', () => {
  // The build-and-broadcast-CXfer single-recipient wrapper accepts
  // stealthAddress alongside recipientPubHex. Without this,
  // the send-form's stealth-detected path would have no plumbing.
  // The exported name hands its arguments whole to the _ function, which must take the address and pass it on as the recipient.
  assert(src.includes('async function buildAndBroadcastCXfer(args) { return _buildAndBroadcastCXfer(args); }'),
    'buildAndBroadcastCXfer does not hand its arguments whole to _buildAndBroadcastCXfer');
  const from = src.indexOf('async function _buildAndBroadcastCXfer({ assetIdHex, recipientPubHex, stealthAddress');
  assert(from > 0, 'buildAndBroadcastCXfer wrapper missing stealthAddress parameter');
  const fn = src.slice(from, src.indexOf('\n}\n', from));
  assert(/const recipient = stealthAddress\s*\? \{ stealthAddress, amount \}/.test(fn) && fn.includes('recipients: [recipient],'),
    'buildAndBroadcastCXfer does not pass stealthAddress on to the CXFER sender');
});

test('integration: AXFER family guard refuses tcs1 input', () => {
  // Forward-compat: AXFER stealth domains are registered but no builder
  // implements them in v1. The guard ensures a mispasted tcs1 surfaces at
  // the form edge rather than mid-broadcast.
  const guard = "shielded addresses on AXFER are not supported yet";
  assert(src.includes(guard),
    'buildAxferOffer no longer guards against shielded address mispaste');
});

test('integration: receive panel renders shielded address', () => {
  assert(src.includes("encodeStealthAddress({ network: currentNetworkName(), recipientPub: wallet.pub })"),
    'receive panel no longer generates shielded address');
  assert(src.includes("data-act=\"copy-stealth\""),
    'receive panel missing copy-shielded-address button');
  assert(src.includes("data-act=\"rescan-stealth\""),
    'receive panel missing rescan-for-shielded-receipts button');
});

test('integration: send form recognizes tcs HRPs', () => {
  // parseRecipientInput tests for the bech32m HRPs that decodeStealthAddress
  // accepts. Without this regex the send field would silently treat a paste
  // of a stealth address as an invalid pubkey hex.
  assert(src.includes("/^tcs(ts|rt)?1[02-9ac-hj-np-z]+$/"),
    'parseRecipientInput stealth HRP regex missing or drifted');
});

test('integration: importShareLink persists stealth credit on shielded receipts', () => {
  // After a recipient imports a share-link for a shielded send, the credit
  // must be persisted (the on-chain output is at a non-classical address
  // and scanHoldings won't re-find it without the persisted credit).
  const linkStart = src.indexOf('async function importShareLink(');
  const linkEnd = src.indexOf('\n}\n', linkStart);
  assert(linkStart > 0 && linkEnd > linkStart, 'importShareLink not found');
  const fn = src.slice(linkStart, linkEnd);
  assert(fn.includes('recordStealthCredit('),
    'importShareLink does not persist stealth credit for shielded receipts');
});

test('integration: self-shielded send auto-persists credit at broadcast time', () => {
  // When the user sends to their own shielded address, the sender knows the
  // recipient priv (== wallet.priv) and the blinding. Persisting the credit
  // at broadcast time prevents the UTXO from silently vanishing in the
  // holdings UI until the user runs a manual rescan.
  assert(src.includes('selfStealthBlinding'),
    'self-stealth detection field missing from CXFER sender');
  assert(src.includes('if (!parsed[i].isStealth || parsed[i].selfStealthBlinding == null) continue;'),
    'self-shielded post-broadcast persistence block missing');
  assert(src.includes("extra: { shielded: true, self: true"),
    'self-shielded transfer-in activity entry missing');
});

test('integration: Activity feed renders SHIELDED badge', () => {
  // The renderActivity row template surfaces a SHIELDED badge when
  // entry.extra.shielded is truthy. Without this the user can't audit which
  // of their sends/receipts were shielded.
  assert(src.includes("e.extra?.shielded ? ' <span class=\"badge\""),
    'renderActivity does not surface SHIELDED badge');
});

test('integration: seen-tx cache skips already-checked txids', () => {
  // Without a negative cache, every background auto-scan re-fetches and
  // re-trial-derives the same txs the prior scan already ruled out. The
  // cache short-circuits known-uninteresting txids per asset, bounded by
  // STEALTH_SEEN_TXIDS_MAX.
  assert(src.includes('function markStealthTxidSeen'),
    'markStealthTxidSeen helper missing');
  assert(src.includes('function isStealthTxidSeen'),
    'isStealthTxidSeen helper missing');
  assert(src.includes('useSeenCache && isStealthTxidSeen('),
    'scanAssetForStealthReceipts does not short-circuit on seen-cache');
  assert(src.includes('STEALTH_SEEN_TXIDS_MAX = 2000'),
    'seen-cache bound missing or drifted');
});

test('integration: the manual Rescan reads as deep as the weld and pay scans', () => {
  // A walk starts from the newest transfer every time, so a Rescan that stops after 4 pages of 50 reads the same
  // 200 transfers on every click and never reaches the rest of the index. The seen-cache bound must hold one full walk.
  const btn = src.slice(src.indexOf("b.dataset.act === 'rescan-stealth'"), src.indexOf("b.dataset.act === 'retry-inflated'"));
  assert(/scanAssetForStealthReceipts\(aid, \{\s*pageLimit: 200, maxPages: 8,/.test(btn),
    'the manual Rescan does not read 8 pages of 200');
  const cap = Number(/STEALTH_SEEN_TXIDS_MAX = (\d+)/.exec(src)[1]);
  assert(cap >= 8 * 200, 'the seen-cache bound is smaller than one full Rescan');
});

test('integration: background auto-scan surfaces a status pill', () => {
  // Without visibility, the auto-scan is silent and users have no signal
  // that the wallet is actively trying to find shielded receipts.
  assert(src.includes("document.getElementById('stealth-scan-status')"),
    'auto-scan does not drive #stealth-scan-status');
  assert(src.includes('scanning shielded · '),
    'auto-scan status text drifted');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
