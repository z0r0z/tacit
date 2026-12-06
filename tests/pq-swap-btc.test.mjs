// The Bitcoin leg of the hash-lock swap (dapp/pq-swap-btc.js). No bitcoind is available here, so the script is
// run by a small evaluator in this file that implements exactly the opcodes the two leaves use, with real
// BIP-340 verification and BIP-341 sighashes. It is NOT consensus code: a regtest run is still owed.
import { randomBytes } from 'node:crypto';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import {
  VERSION, ANCHOR_VALUE, seqBlocks, scriptNum, redeemScript, refundScript, swapOutput, buildGraph, sighash,
  withWitness, preimageFrom,
} from '../dapp/pq-swap-btc.js';
import { verifySchnorr } from '../dapp/bulletproofs.js';
import { secp, sha256, concatBytes } from '../dapp/vendor/tacit-deps.min.js';

let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n); } };
const throws = (n, fn, m) => {
  try { fn(); fail++; console.log('  FAIL', n, '(did not throw)'); }
  catch (e) { if (!m || String(e.message).includes(m)) { pass++; console.log('  ok  ', n); } else { fail++; console.log('  FAIL', n, '- wrong error:', e.message); } }
};
const seed = () => new Uint8Array(randomBytes(32));
const hex = (b) => Buffer.from(b).toString('hex');
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

const { prims } = makeBtcWallet({
  priv: seed(), hrp: 'bc',
  fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('no network in this test'); }, fetchFeeRate: async () => 1,
});
const xonly = (priv) => secp.ProjectivePoint.BASE.multiply(BigInt('0x' + hex(priv))).toRawBytes(true).slice(1);

// ---- a minimal tapscript evaluator: SIZE EQUALVERIFY SHA256 CHECKSIG CSV DROP and pushes -------------------
function evalLeaf({ script, stack: init, sighash: sh, sequence, version }) {
  const st = [...init];
  const num = (b) => { let v = 0; for (let i = b.length - 1; i >= 0; i--) v = v * 256 + (i === b.length - 1 ? b[i] & 0x7f : b[i]); return v; };
  for (let p = 0; p < script.length;) {
    const op = script[p++];
    if (op >= 0x01 && op <= 0x4b) { st.push(script.slice(p, p + op)); p += op; }
    else if (op >= 0x51 && op <= 0x60) st.push(Uint8Array.of(op - 0x50));
    else if (op === 0x82) st.push(num(st[st.length - 1]) === 0 && st[st.length - 1].length === 0 ? new Uint8Array(0) : Uint8Array.of(st[st.length - 1].length));
    else if (op === 0x88) { const a = st.pop(), b = st.pop(); if (!same(a, b)) return 'EQUALVERIFY failed'; }
    else if (op === 0xa8) st.push(sha256(st.pop()));
    else if (op === 0x75) st.pop();
    else if (op === 0xb2) {
      const t = num(st[st.length - 1]);
      if (version < 2) return 'CSV needs version 2';
      if (sequence & 0x80000000) return 'CSV: sequence is disabled';
      if (sequence & 0x400000) return 'CSV: sequence is a time lock';
      if ((sequence & 0xffff) < t) return 'CSV: lock not reached';
    } else if (op === 0xad || op === 0xac) {
      const pk = st.pop(), sig = st.pop();
      if (sig.length !== 64 || !verifySchnorr(sig, sh, pk)) return 'CHECKSIG failed';
      if (op === 0xac) st.push(Uint8Array.of(1));
    } else return `opcode ${op.toString(16)} not implemented`;
  }
  return st.length === 1 && st[0].length === 1 && st[0][0] === 1 ? 'ok' : `unclean stack (${st.length})`;
}

// ---- BIP-341 script-path validation of a finished spend (control block -> output key) --------------------
function validateSpend({ tx, prevout, graph, which }) {
  const w = tx.inputs[0].witness;
  const [script, control] = w.slice(-2), pre = w[w.length - 3], sigs = w.slice(0, -3);
  const leaf = prims.tapLeafHash(script);
  const sib = control.slice(33);
  const tag = (t, ...m) => { const h = sha256(new TextEncoder().encode(t)); return sha256(concatBytes(h, h, ...m)); };
  const [a, b] = Buffer.compare(leaf, sib) <= 0 ? [leaf, sib] : [sib, leaf];
  const root = tag('TapBranch', a, b);
  const { Q_xonly, parity } = prims.tweakedOutputKey(control.slice(1, 33), root);
  if ((control[0] & 1) !== parity) return 'control block parity';
  if (!same(prims.p2trScript(Q_xonly), prevout.script)) return 'control block does not reach the output key';
  if (!same(control.slice(1, 33), prims.TAP_NUMS)) return 'internal key is not NUMS';
  const sh = prims.tapSighash(tx, 0, [prevout], leaf, 0x00);
  return evalLeaf({ script, stack: [...sigs, pre], sighash: sh, sequence: tx.inputs[0].sequence, version: tx.version });
}

// ---- one swap -------------------------------------------------------------------------------------------
const kN = seed(), kB = seed(), KN = xonly(kN), KB = xonly(kB);
const xN = seed(), xB = seed(), hN = sha256(xN), hB = sha256(xB);
const T1 = 144;
const payN = prims.p2trScript(xonly(seed())), payB = prims.p2trScript(xonly(seed()));
const graph = buildGraph({
  prims, KN, KB, hN, hB, t1: T1, price: 500_000, fees: { redeem: 300, refund: 300 }, payN, payB,
  lockInputs: [{ txid: hex(seed()), vout: 1 }],
});
const prevout = graph.prevouts.redeem[0];
const sign = (which, priv) => prims.signSchnorr(sighash({ prims, graph, which }), priv);

console.log('\nscripts');
{
  ok('script numbers are minimal pushes', scriptNum(1)[0] === 0x51 && scriptNum(16)[0] === 0x60 && hex(scriptNum(144)) === '029000' && hex(scriptNum(500)) === '02f401' && hex(scriptNum(128)) === '028000');
  ok('redeem script: SIZE 32 EQUALVERIFY SHA256 <h_N> EQUALVERIFY <K_B> CHECKSIGVERIFY <K_N> CHECKSIG', hex(redeemScript({ KN, KB, hN })) === `8201 20 88 a8 20${hex(hN)} 88 20${hex(KB)} ad 20${hex(KN)} ac`.replace(/ /g, ''));
  ok('refund script leads with its CSV', hex(refundScript({ KB, hB, t1: T1 })).startsWith('029000b275'));
  throws('a lock of zero blocks is refused', () => seqBlocks(0), '1..65535');
  throws('a lock past 16 bits is refused', () => seqBlocks(65536), '1..65535');
  throws('a lock hash must be 32 bytes', () => redeemScript({ KN, KB, hN: hN.slice(1) }), '32 bytes');
}

console.log('\nthe output');
{
  const swap = graph.swap;
  ok('P2TR with a 32-byte key', swap.script.length === 34 && swap.script[0] === 0x51 && swap.script[1] === 0x20);
  ok('the two leaves differ and each control block is 65 bytes', hex(swap.leaves.redeem.hash) !== hex(swap.leaves.refund.hash)
    && swap.leaves.redeem.control.length === 65 && swap.leaves.refund.control.length === 65);
  ok('each control block carries the OTHER leaf', same(swap.leaves.redeem.control.slice(33), swap.leaves.refund.hash) && same(swap.leaves.refund.control.slice(33), swap.leaves.redeem.hash));
  ok('the internal key is NUMS', same(swap.leaves.redeem.control.slice(1, 33), prims.TAP_NUMS));
  const other = swapOutput({ prims, KN, KB, hN: hB, hB: hN, t1: T1 });
  ok('another pair of locks is another output', hex(other.script) !== hex(swap.script));
  ok('another timelock is another output', hex(swapOutput({ prims, KN, KB, hN, hB, t1: T1 + 1 }).script) !== hex(swap.script));
  ok('the graph txids are wired', graph.redeem.inputs[0].txid === graph.lockId && graph.refund.inputs[0].txid === graph.lockId);
  ok('every transaction is version 2', graph.lock.version === VERSION && graph.redeem.version === 2 && graph.refund.version === 2);
  ok('refund carries nSequence = t1, redeem none', graph.refund.inputs[0].sequence === T1 && graph.redeem.inputs[0].sequence === 0xfffffffe);
  ok('both spends carry the anchor', [graph.redeem, graph.refund].every((t) => t.outputs[1].value === ANCHOR_VALUE && hex(t.outputs[1].script) === '51024e73'));
}

console.log('\nredeem (N takes the BTC and publishes x_N; B signed only after accepting the note)');
{
  const sigs = { N: sign('redeem', kN), B: sign('redeem', kB) };
  const tx = withWitness({ graph, which: 'redeem', sigs, preimage: xN });
  ok('valid under BIP-341 control block + tapscript', validateSpend({ tx, prevout, graph, which: 'redeem' }) === 'ok');
  ok('it publishes x_N: B reads it from the witness', same(preimageFrom(tx, hN), xN));
  ok('and it is not x_B', preimageFrom(tx, hB) === null);
  const w = tx.inputs[0].witness, [sN, sB, pre, script, control] = w;
  const run = (items) => validateSpend({ tx: { ...tx, inputs: [{ ...tx.inputs[0], witness: items }] }, prevout, graph, which: 'redeem' });
  const bad = (name, items, want) => ok(name, run(items).includes(want));
  bad('with x_B instead of x_N', [sN, sB, xB, script, control], 'EQUALVERIFY');
  bad('WITHOUT B\'s acceptance: N alone cannot redeem', [sN, sN, pre, script, control], 'CHECKSIG');
  bad('with B signing twice and no N', [sB, sB, pre, script, control], 'CHECKSIG');
  bad('with the signatures swapped', [sB, sN, pre, script, control], 'CHECKSIG');
  bad('with a 33-byte preimage that hashes to nothing', [sN, sB, concatBytes(xN, Uint8Array.of(0)), script, control], 'EQUALVERIFY');
  bad('with the refund leaf\'s control block', [sN, sB, pre, script, graph.swap.leaves.refund.control], 'control block');
  const changed = withWitness({ graph, which: 'redeem', sigs, preimage: xN });
  changed.outputs[0] = { ...changed.outputs[0], value: changed.outputs[0].value - 1 };
  ok('signatures do not survive a changed output', validateSpend({ tx: changed, prevout, graph, which: 'redeem' }).includes('CHECKSIG'));
  throws('a redeem witness needs both signatures', () => withWitness({ graph, which: 'redeem', sigs: { N: sigs.N }, preimage: xN }), 'the B signature');
}

console.log('\nrefund (B takes it back after t1 and publishes x_B)');
{
  const tx = withWitness({ graph, which: 'refund', sigs: { B: sign('refund', kB) }, preimage: xB });
  ok('valid at t1 under BIP-341 control block + tapscript', validateSpend({ tx, prevout, graph, which: 'refund' }) === 'ok');
  ok('it publishes x_B: N reads it from the witness', same(preimageFrom(tx, hB), xB));
  // the sighash commits to nSequence, so the signature is redone for each sequence tried
  const at = (seq) => {
    const g = { ...graph, refund: { ...graph.refund, inputs: [{ ...graph.refund.inputs[0], sequence: seq }] } };
    return withWitness({ graph: g, which: 'refund', sigs: { B: prims.signSchnorr(sighash({ prims, graph: g, which: 'refund' }), kB) }, preimage: xB });
  };
  ok('a refund before t1 blocks is refused', validateSpend({ tx: at(T1 - 1), prevout, graph, which: 'refund' }).includes('lock not reached'));
  ok('a time-based sequence is refused', validateSpend({ tx: at(0x400000 | T1), prevout, graph, which: 'refund' }).includes('time lock'));
  ok('a disabled sequence is refused', validateSpend({ tx: at(0x80000000 | T1), prevout, graph, which: 'refund' }).includes('disabled'));
  ok('a version-1 spend is refused', validateSpend({ tx: { ...at(T1), version: 1 }, prevout, graph, which: 'refund' }).includes('version 2'));
  const [sB, pre, script, control] = tx.inputs[0].witness;
  const bad = (name, items, want) => ok(name, validateSpend({ tx: { ...tx, inputs: [{ ...tx.inputs[0], witness: items }] }, prevout, graph, which: 'refund' }).includes(want));
  bad('with x_N instead of x_B', [sB, xN, script, control], 'EQUALVERIFY');
  bad('with N\'s signature', [sign('refund', kN), pre, script, control], 'CHECKSIG');
}

console.log('\nthe two spends are one output');
{
  ok('both spend the lock\'s output 0', graph.redeem.inputs[0].vout === 0 && graph.refund.inputs[0].vout === 0 && graph.redeem.inputs[0].txid === graph.refund.inputs[0].txid);
  ok('and are different transactions, so only one can confirm', prims.txid(graph.redeem) !== prims.txid(graph.refund));
  throws('a graph with no fee room for the anchor is refused', () => buildGraph({ prims, KN, KB, hN, hB, t1: T1, price: 400, fees: { redeem: 300, refund: 300 }, payN, payB, lockInputs: [{ txid: hex(seed()), vout: 0 }] }), 'nothing to redeem');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
