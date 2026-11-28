// The pre-signed key-path refund END-TO-END on a local regtest node (no peers, throwaway keys): the BUILD's real code paths
// (lockTransfer -> jointRefundTransfer -> checkRefundAsk -> MuSig2 sigOf -> withKeyPathSig) produce Tacit commit/reveal
// transactions that Bitcoin Core 29.1 accepts, with BIP68 holding the key-path refund until 144 blocks; then the exact
// confirmed bytes go through the repo's reflection fold and the refund's note stays tracked.
//   BITCOIN_BIN=<dir with bitcoind, bitcoin-cli (Bitcoin Core 29.x)> node tests/btcswap-keypath-refund-regtest.mjs   (skips without it)
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
const R = new URL('../', import.meta.url).pathname.replace(/\/$/, '');
const BIN = process.env.BITCOIN_BIN || '';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
if (!BIN || !existsSync(`${BIN}/bitcoind`)) { console.log('skip - set BITCOIN_BIN to a folder with bitcoind and bitcoin-cli'); process.exit(0); }
const DD = mkdtempSync(join(tmpdir(), 'tacit-keypath-refund-'));
const imp = (p) => import(`${R}/${p}`);
const { bech32, bech32m } = await import('@scure/base');
const rootSecp = await import('@noble/secp256k1');
const { keccak_256 } = await import('@noble/hashes/sha3');
const { sha256: nobleSha256 } = await import('@noble/hashes/sha256');
const { loadTacit } = await imp('worker-relay/src/lib/btc-pool-transparent.js');
const { makeBtcWallet } = await imp('dapp/bitcoin-taproot-wallet.js');
const { makeAdaptorBtcTx, tacitKit } = await imp('dapp/adaptor-btc-tx.js');
const { G, SECP_N, pedersenCommit, bigintToBytes32 } = await imp('dapp/bulletproofs.js');
const { bytesToHex, hexToBytes, sha256 } = await imp('dapp/vendor/tacit-deps.min.js');
const { makeScanReflectionIndexer } = await imp('dapp/confidential-reflection-scan-indexer.js');
const { classifyConfidentialTx } = await imp('dapp/burn-deposit-bitcoin.js');
const S = await imp('dapp/btcswap.js');
const M = await imp('dapp/musig2.js');

const tacit = await loadTacit('mainnet');
const TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const te = new TextEncoder();
const scalar = (tag) => (BigInt('0x' + bytesToHex(sha256(te.encode(tag)))) % (SECP_N - 1n)) + 1n;
const rev = (h) => h.match(/../g).reverse().join('');
const wallet = (name) => makeBtcWallet({ priv: bigintToBytes32(scalar('e2e-' + name)), hrp: 'bcrt', fetchUtxos: async () => [], broadcastTx: async () => {}, fetchFeeRate: async () => 2 });
const dW = wallet('desk'), hW = wallet('holder');
const kit = tacitKit(tacit);
const dTx = makeAdaptorBtcTx({ prims: dW.prims, kit }), hTx = makeAdaptorBtcTx({ prims: hW.prims, kit });
const CSV = 144;
const p2wpkhAddr = (W) => bech32.encode('bcrt', [0, ...bech32.toWords(W.prims.p2wpkhScript(W.prims.wallet.pub).slice(2))]);

const d = spawn(`${BIN}/bitcoind`, [`-datadir=${DD}`, '-regtest', '-server', '-listen=0', '-connect=0', '-dnsseed=0', '-fixedseeds=0', '-rpcport=18997', '-port=18996', '-fallbackfee=0.0002', '-txindex=1', '-acceptnonstdtxn=0'], { stdio: 'ignore' });
const cli = (...a) => execFileSync(`${BIN}/bitcoin-cli`, [`-datadir=${DD}`, '-regtest', '-rpcport=18997', ...a.map(String)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const J = (...a) => JSON.parse(cli(...a));
for (let i = 0; ; i++) { try { cli('getblockcount'); break; } catch { if (i > 100) throw new Error('bitcoind did not start'); await new Promise((r) => setTimeout(r, 200)); } }
const log = (...a) => console.log(...a);
const tma = (hex) => J('testmempoolaccept', JSON.stringify([hex]))[0];
const send = (pair) => { const a = tma(pair.commitHex); assert.ok(a.allowed, 'commit: ' + a['reject-reason']); cli('sendrawtransaction', pair.commitHex); const b = tma(pair.revealHex); if (!b.allowed) return b; cli('sendrawtransaction', pair.revealHex); return b; };
try {
  log('bitcoind', J('getnetworkinfo').subversion, J('getblockchaininfo').chain, 'peers', J('getnetworkinfo').connections);
  cli('createwallet', 'e2e');
  const mineAddr = cli('getnewaddress', '', 'bech32m');
  const mine = (n) => cli('generatetoaddress', n, mineAddr);
  mine(101);
  const fund = (addr, btc) => { const txid = cli('sendtoaddress', addr, btc); mine(1); const tx = J('getrawtransaction', txid, 'true'); const vout = tx.vout.findIndex((o) => o.scriptPubKey.address === addr); return { txid, vout, value: Math.round(tx.vout[vout].value * 1e8) }; };
  const dAddr = p2wpkhAddr(dW), hAddr = p2wpkhAddr(hW);

  function run(tag, path) {
    // the desk's "note": a real 546-sat output at its P2WPKH, seeded as tracked in the fold below (as tests/btcswap-reflect.test.mjs does)
    const nc = fund(dAddr, '0.00000546');
    const note = { txid: nc.txid, vout: nc.vout, value: nc.value, amount: 100_000_000_000n, blinding: scalar('e2e-note-' + tag) };
    const sid = hexToBytes(bytesToHex(sha256(te.encode(tag))) + 'abcdef01');
    const sec = S.deskSwapSecrets({ seed: sha256(te.encode('e2e-seed')), swapId: sid });
    const lock = S.jointLock({ prims: dW.prims, holderPub: hW.prims.wallet.pub, deskPub: sec.pub, deskXonly: dW.prims.wallet.pub.slice(1), csvBlocks: CSV });
    const OUT = 99_000_000_000n;
    const lockPair = dTx.lockTransfer({ asset: hexToBytes(TAC), notes: [note], lock, lockAmount: OUT, rLock: sec.rLock, satsUtxos: [fund(dAddr, '0.001')], feeRate: 2 });
    const lockOut = { txid: lockPair.revealTxid, vout: 0, value: lockPair.revealTx.outputs[0].value };
    // desk builds + holder checks + both sign the refund BEFORE the lock is broadcast
    const pre = dTx.jointRefundTransfer({ asset: hexToBytes(TAC), lockOut, lock, amount: OUT, rLock: sec.rLock, anchorSats: 10_000, satsUtxos: [fund(dAddr, '0.001')], feeRate: 4 });
    const dN = M.nonceGen({ sk: bigintToBytes32(sec.d), pk: sec.pub, aggXonly: lock.keys.xonly, msg: pre.sighash });
    const ask = { revealJson: pre.revealJson, prevouts: pre.prevouts, musigPub: bytesToHex(sec.pub), deskXonly: bytesToHex(dW.prims.wallet.pub.slice(1)), csvBlocks: CSV, deskNonce: bytesToHex(dN.pubnonce), lockTxid: lockOut.txid, lockVout: 0 };
    const v = S.checkRefundAsk(ask, { prims: hW.prims, holderPub: hW.prims.wallet.pub });
    assert.ok(v.ok, v.reasons.join('; '));
    const hN = M.nonceGen({ sk: hW.prims.wallet.priv, pk: hW.prims.wallet.pub, aggXonly: v.joint.keys.xonly, msg: v.sighash });
    const sess = M.session({ keys: lock.keys, pubnonces: [hN.pubnonce, dN.pubnonce], msg: pre.sighash });
    const hP = M.partialSign({ secnonce: hN.secnonce, sk: hW.prims.wallet.priv, sess });
    assert.ok(M.partialVerify({ psig: hP, pubnonce: hN.pubnonce, pk: hW.prims.wallet.pub, sess }));
    const sig = M.sigOf({ s: M.partialAgg({ psigs: [hP, M.partialSign({ secnonce: dN.secnonce, sk: sec.d, sess })], sess }), sess });
    const refund = { ...pre, ...dTx.withKeyPathSig({ revealJson: pre.revealJson, sighash: pre.sighash, sig, outputXonly: lock.outputXonly }) };
    // now the lock
    const lr = send(lockPair); assert.ok(lr.allowed, 'lock reveal: ' + lr['reject-reason']); mine(1);
    const lockH = J('getblockcount');
    log(`[${tag}] lock confirmed at ${lockH}: ${lockPair.revealTxid}`);
    if (path === 'refund') {
      let r = send(refund); log(`[${tag}] refund at 1 conf:`, r.allowed, r['reject-reason'] || '');
      assert.match(r['reject-reason'] || '', /non-BIP68-final/);
      mine(CSV - 2);
      r = tma(refund.revealHex); log(`[${tag}] refund at ${J('getblockcount') - lockH + 1} conf:`, r.allowed, r['reject-reason'] || '');
      assert.equal(r.allowed, false);
      mine(1);
      r = tma(refund.revealHex); log(`[${tag}] refund at ${J('getblockcount') - lockH + 1} conf:`, r.allowed, r['reject-reason'] || '');
      assert.equal(r.allowed, true);
      cli('sendrawtransaction', refund.revealHex); mine(1);
      const conf = J('getrawtransaction', refund.revealTxid, 'true');
      log(`[${tag}] key-path refund confirmed: ${refund.revealTxid} (${conf.confirmations} conf, vin[1].sequence ${conf.vin[1].sequence}, witness items ${conf.vin[1].txinwitness.length})`);
      return { note, lockPair, refund, raw: [cli('getrawtransaction', lockPair.revealTxid), cli('getrawtransaction', refund.revealTxid)] };
    }
    // claim path: the holder claims (adaptor) at once; the pre-signed refund is then dead
    const claim = hTx.jointClaimTransfer({ asset: hexToBytes(TAC), lockOut, lock, amount: OUT, rLock: sec.rLock, satsUtxos: [fund(hAddr, '0.001')], feeRate: 2 });
    const t = scalar('e2e-t-' + tag), T = G.multiply(t);
    const a = M.nonceGen({ sk: hW.prims.wallet.priv, pk: hW.prims.wallet.pub, aggXonly: lock.keys.xonly, msg: claim.sighash });
    const b = M.nonceGen({ sk: bigintToBytes32(sec.d), pk: sec.pub, aggXonly: lock.keys.xonly, msg: claim.sighash });
    const cs = M.session({ keys: lock.keys, pubnonces: [a.pubnonce, b.pubnonce], msg: claim.sighash, T });
    const sPre = M.partialAgg({ psigs: [M.partialSign({ secnonce: a.secnonce, sk: hW.prims.wallet.priv, sess: cs }), M.partialSign({ secnonce: b.secnonce, sk: sec.d, sess: cs })], sess: cs });
    const signed = hTx.withKeyPathSig({ revealJson: claim.revealJson, sighash: claim.sighash, sig: M.adapt({ sPre, t, sess: cs }), outputXonly: lock.outputXonly });
    const c = send({ commitHex: claim.commitHex, revealHex: signed.revealHex }); log(`[${tag}] claim at 1 conf:`, c.allowed, c['reject-reason'] || '');
    assert.ok(c.allowed); mine(CSV + 1);
    const r = tma(refund.revealHex); log(`[${tag}] pre-signed refund after the claim:`, r.allowed, r['reject-reason'] || '');
    assert.equal(r.allowed, false);
    return null;
  }

  const A = run('refund-path', 'refund');
  run('claim-path', 'claim');

  // the exact confirmed bytes through the reflection fold
  const ix = makeScanReflectionIndexer({ secp: rootSecp, keccak256: keccak_256, sha256: nobleSha256 });
  const cp = ix.pool, norm = (x) => cp._internal.hx(cp._internal.b32(x));
  const P = pedersenCommit(A.note.amount, A.note.blinding).toAffine();
  const cx = '0x' + P.x.toString(16).padStart(64, '0'), cy = '0x' + P.y.toString(16).padStart(64, '0');
  const key = cp.outpointKey('0x' + rev(A.note.txid), A.note.vout);
  ix.state()._acc.live.insert(key, cp.commitmentHash(cx, cy), '0x' + TAC);
  ix.coords().set(norm(key), { cx, cy });
  const txs = [[A.lockPair.revealTxid, A.raw[0], A.lockPair.revealTx], [A.refund.revealTxid, A.raw[1], A.refund.revealTx]];
  const input = await ix.assembleBlocks(txs.map(([id, hex, tx]) => ({ txs: [{ txidDisplay: id, rawHex: hex, decode: classifyConfidentialTx('0x' + hex), vins: tx.inputs.map((i) => ({ prevTxidDisplay: i.txid, vout: i.vout })) }] })), { headers: [], anchorHeight: 100 });
  const live = (txid, vout) => ix.state()._acc.live.triples().some((x) => String(x[0]).toLowerCase() === String(cp.outpointKey('0x' + rev(txid), vout)).toLowerCase());
  assert.ok(live(A.refund.revealTxid, 0), 'the regtest-confirmed key-path refund folds live');
  assert.deepEqual(input.nonConserving, []);
  log('fold of the regtest-confirmed lock + key-path refund: refund note tracked =', live(A.refund.revealTxid, 0), 'nonConserving', JSON.stringify(input.nonConserving));
  log('ok - regtest e2e: build code -> Bitcoin Core accepts at 144 (not 143), the claim kills the refund, and the confirmed refund stays tracked');
} finally {
  try { cli('stop'); } catch {}
  await new Promise((r) => d.on("exit", r));
}

process.exit(0);
