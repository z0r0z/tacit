// The desk's refund of its joint lock as the reflection sees it, built by the real builders under the real TAC asset id: the
// pre-signed KEY-PATH refund (adaptor-btc-tx jointRefundTransfer, checked by the holder with btcswap checkRefundAsk, signed by
// both with MuSig2) folds live, so the desk's TAC stays tracked; the script-path refund (refundTransfer, the refund leaf)
// does not ("unbound-destination"). A holder's claim that lands first leaves the refund nothing to spend.
// DUMP=<file> keeps the blocks for the pinned guest (tests/gen-reflection-dump-synth.mjs <file> refund).
//   node tests/btcswap-keypath-refund-reflect.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import * as rootSecp from '@noble/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { sha256 as nobleSha256 } from '@noble/hashes/sha256';
import { loadTacit } from '../worker-relay/src/lib/btc-pool-transparent.js';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import { makeAdaptorBtcTx, tacitKit } from '../dapp/adaptor-btc-tx.js';
import { G, SECP_N, pedersenCommit, bigintToBytes32, verifySchnorr } from '../dapp/bulletproofs.js';
import { bytesToHex, hexToBytes, sha256 } from '../dapp/vendor/tacit-deps.min.js';
import { makeScanReflectionIndexer } from '../dapp/confidential-reflection-scan-indexer.js';
import { classifyConfidentialTx } from '../dapp/burn-deposit-bitcoin.js';
import * as S from '../dapp/btcswap.js';
import * as M from '../dapp/musig2.js';

const tacit = await loadTacit('mainnet');
const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const te = new TextEncoder();
const scalar = (tag) => (BigInt('0x' + bytesToHex(sha256(te.encode(tag)))) % (SECP_N - 1n)) + 1n;
const rev = (h) => h.match(/../g).reverse().join('');
const wallet = (name) => makeBtcWallet({ priv: bigintToBytes32(scalar(name)), hrp: 'bc', fetchUtxos: async () => [], broadcastTx: async () => {}, fetchFeeRate: async () => 2 });
const dW = wallet('desk'), hW = wallet('holder');
const kit = tacitKit(tacit);
const dTx = makeAdaptorBtcTx({ prims: dW.prims, kit }), hTx = makeAdaptorBtcTx({ prims: hW.prims, kit });
const coin = (tag) => [{ txid: bytesToHex(sha256(te.encode(tag))), vout: 0, value: 100_000 }];
const DESK_NOTE = { txid: 'd7'.repeat(32), vout: 0, value: 546, amount: 100_000_000_000n, blinding: scalar('desk-note') };
const OUT = 99_000_000_000n, CSV = 144;
const swapId = hexToBytes('ab'.repeat(36));
const mine = S.deskSwapSecrets({ seed: sha256(te.encode('desk-seed')), swapId });
const t = scalar('holder-t'), T = G.multiply(t);
const txOf = (txid, tx, hex) => ({ txid, hex, vins: tx.inputs.map((i) => ({ txid: i.txid, vout: i.vout })) });

const lock = S.jointLock({ prims: dW.prims, holderPub: hW.prims.wallet.pub, deskPub: mine.pub, deskXonly: dW.prims.wallet.pub.slice(1), csvBlocks: CSV });
const lockPair = dTx.lockTransfer({ asset: hexToBytes(TAC), notes: [DESK_NOTE], lock, lockAmount: OUT, rLock: mine.rLock, satsUtxos: coin('desk-coin'), feeRate: 2 });
const lockOut = { txid: lockPair.revealTxid, vout: 0, value: lockPair.revealTx.outputs[0].value };
const lockTx = txOf(lockPair.revealTxid, lockPair.revealTx, lockPair.revealHex);

function sign2(msg, Tpt = null) {
  const hN = M.nonceGen({ sk: hW.prims.wallet.priv, pk: hW.prims.wallet.pub, aggXonly: lock.keys.xonly, msg });
  const dN = M.nonceGen({ sk: bigintToBytes32(mine.d), pk: mine.pub, aggXonly: lock.keys.xonly, msg });
  const sess = M.session({ keys: lock.keys, pubnonces: [hN.pubnonce, dN.pubnonce], msg, T: Tpt });
  const s = M.partialAgg({ psigs: [M.partialSign({ secnonce: hN.secnonce, sk: hW.prims.wallet.priv, sess }), M.partialSign({ secnonce: dN.secnonce, sk: mine.d, sess })], sess });
  return { sess, sPre: s, sig: Tpt ? M.adapt({ sPre: s, t, sess }) : M.sigOf({ s, sess }) };
}

// the desk's pre-signed key-path refund, as the desk builds it and the holder checks it before signing
const pre = dTx.jointRefundTransfer({ asset: hexToBytes(TAC), lockOut, lock, amount: OUT, rLock: mine.rLock, anchorSats: 10_000, satsUtxos: coin('desk-refund-coin'), feeRate: 4 });
const ask = { revealJson: pre.revealJson, prevouts: pre.prevouts, musigPub: bytesToHex(mine.pub), deskXonly: bytesToHex(dW.prims.wallet.pub.slice(1)), csvBlocks: CSV, deskNonce: '02'.repeat(66), lockTxid: lockOut.txid, lockVout: 0 };
const checked = S.checkRefundAsk(ask, { prims: hW.prims, holderPub: hW.prims.wallet.pub });
assert.ok(checked.ok, checked.reasons.join('; '));
assert.equal(bytesToHex(checked.sighash), bytesToHex(pre.sighash), 'the holder recomputes the very message the desk signs');
const rs = sign2(pre.sighash);
const kp = dTx.withKeyPathSig({ revealJson: pre.revealJson, sighash: pre.sighash, sig: rs.sig, outputXonly: lock.outputXonly });
const kpTx = txOf(pre.revealTxid, kp.revealTx, kp.revealHex);
assert.equal(kp.revealTx.inputs[1].sequence, CSV);

// today's script-path refund
const sr = dTx.refundTransfer({ asset: hexToBytes(TAC), lockOut, lock, dLocker: dW.prims.wallet.priv, amount: OUT, rLock: mine.rLock, satsUtxos: coin('desk-refund-coin-2'), feeRate: 2 });
const srTx = txOf(sr.revealTxid, sr.revealTx, sr.revealHex);

// the holder's claim
const claim = hTx.jointClaimTransfer({ asset: hexToBytes(TAC), lockOut, lock, amount: OUT, rLock: mine.rLock, satsUtxos: coin('holder-coin'), feeRate: 2 });
const cs = sign2(claim.sighash, T);
const cl = hTx.withKeyPathSig({ revealJson: claim.revealJson, sighash: claim.sighash, sig: cs.sig, outputXonly: lock.outputXonly });
const clTx = txOf(claim.revealTxid, cl.revealTx, cl.revealHex);

async function reflect(blocks) {
  const ix = makeScanReflectionIndexer({ secp: rootSecp, keccak256: keccak_256, sha256: nobleSha256 });
  const cp = ix.pool, norm = (x) => cp._internal.hx(cp._internal.b32(x));
  const P = pedersenCommit(DESK_NOTE.amount, DESK_NOTE.blinding).toAffine();
  const cx = '0x' + P.x.toString(16).padStart(64, '0'), cy = '0x' + P.y.toString(16).padStart(64, '0');
  const key = cp.outpointKey('0x' + rev(DESK_NOTE.txid), DESK_NOTE.vout);
  ix.state()._acc.live.insert(key, cp.commitmentHash(cx, cy), '0x' + TAC);
  ix.coords().set(norm(key), { cx, cy });
  const input = await ix.assembleBlocks(blocks.map((txs) => ({ txs: txs.map((x) => ({ txidDisplay: x.txid, rawHex: x.hex, decode: classifyConfidentialTx('0x' + x.hex), vins: x.vins.map((i) => ({ prevTxidDisplay: i.txid, vout: i.vout })) })) })), { headers: [], anchorHeight: 100 });
  return { nonConserving: input.nonConserving, live: (txid, vout) => ix.state()._acc.live.triples().some((x) => String(x[0]).toLowerCase() === String(cp.outpointKey('0x' + rev(txid), vout)).toLowerCase()) };
}

const a = await reflect([[lockTx], [kpTx]]);
assert.ok(!a.live(lockTx.txid, 0), 'the lock is spent by the refund');
assert.ok(a.live(kpTx.txid, 0), 'the key-path refund\'s note is tracked');
assert.deepEqual(a.nonConserving, []);
console.log('ok - the pre-signed key-path refund folds live: the desk\'s TAC stays tracked');

const b = await reflect([[lockTx], [srTx]]);
assert.ok(!b.live(srTx.txid, 0), 'the script-path refund\'s note is not tracked');
assert.equal(b.nonConserving[0]?.reason, 'unbound-destination');
console.log('ok - the script-path refund does not (unbound-destination), as before');

const c = await reflect([[lockTx], [clTx], [kpTx]]);
assert.ok(c.live(clTx.txid, 0) && !c.live(kpTx.txid, 0), 'a claim first leaves the refund nothing');
assert.equal(verifySchnorr(rs.sig, claim.sighash, lock.outputXonly), false, 'the refund\'s signature is not a claim\'s');
console.log('ok - a claim that lands first is tracked, and the refund then makes nothing');

if (process.env.DUMP) {
  writeFileSync(process.env.DUMP, JSON.stringify({ tac: TAC, refund: { txs: [lockTx, kpTx], live: [{ txid: DESK_NOTE.txid, vout: 0, k: '0x' + DESK_NOTE.blinding.toString(16), amount: String(DESK_NOTE.amount) }] } }));
  console.log('kept the blocks in', process.env.DUMP);
}
process.exit(0);
