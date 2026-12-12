// A note sent from a Taproot output (where the bridge delivers TAC, tETH and the other tokens, and a send spends it from) shows its recipient no sender key in the witness: a
// key-path spend is a bare signature. The wallet's real holdings scan reads the sender from the output spent, so the note is listed with its amount. Before, it was listed as
// a note the key could not open, and the recipient saw nothing arrive. Real commit/reveal transactions (tests/lib/btc-sim.mjs), the real validator and scan, the explorer a stub.
// The stub's transactions carry no prevout (as an archived read), so the scan reads the spent output itself.
//   node tests/taproot-sender-scan.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import { tacit, P, scalar, xonly, p2trKey, keyPathSigner, etchNote, cxfer } from './lib/btc-sim.mjs';
import { bigintToBytes32, G, modN } from '../dapp/bulletproofs.js';
import { bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// the recipient is the page's wallet; the sender is another key, of odd parity (what the x-only output cannot say, the shared secret does not need)
tacit.wallet.priv = bigintToBytes32(scalar('recipient')); tacit.wallet.pub = G.multiply(modN(scalar('recipient'))).toRawBytes(true);
const me = tacit.wallet.pub, addr = tacit.wallet.address();
let senderD = null;
for (let i = 0; i < 64 && !senderD; i++) { const d = scalar('sender' + i); if (G.multiply(modN(d)).toRawBytes(true)[0] === 3) senderD = d; }
const senderPriv = bigintToBytes32(senderD), senderPub = G.multiply(modN(senderD)).toRawBytes(true), senderTr = p2trKey(xonly(senderD));

const rEtch = scalar('etch-r');
const etch = etchNote({ value: 1000n, r: rEtch, script: senderTr });       // the sender's note, at its Taproot output
const rev = (h) => h.match(/../g).reverse().join('');
const anchor = Uint8Array.from([...hexToBytes(rev(etch.txid)), 0, 0, 0, 0]);
const out = (value, r, enc, script) => ({ value, r, enc, script });
const toMe = out(300n, tacit.deriveBlinding(senderPriv, me, anchor, 0),
  tacit.encryptAmount(300n, tacit.deriveAmountKeystreamECDH(senderPriv, me, anchor, 0)), P.p2wpkhScript(me));
const change = out(700n, tacit.deriveChangeBlinding(senderPriv, anchor, 1),
  tacit.encryptAmount(700n, tacit.deriveAmountKeystreamSelf(senderPriv, anchor, 1)), P.p2wpkhScript(senderPub));
const xfer = cxfer(etch.asset, [{ txid: etch.txid, vout: 0, value: 546, spk: senderTr, sign: keyPathSigner(senderD), r: rEtch }], [toMe, change]);

const status = { confirmed: true, block_height: 330000, block_time: 1700000000 };
const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
let withPrevout = false;
globalThis.fetch = async (input) => {
  const url = String(input?.url ?? input);
  const p = url.replace(/^https?:\/\/[^/]+/, '').replace(/^\/chain/, '');
  if (p.endsWith(`/address/${addr}/utxo`)) return json([{ txid: xfer.txid, vout: 0, value: 546, status }]);
  if (p.endsWith(`/tx/${etch.txid}`)) return json({ ...etch.esplora, status });
  if (p.endsWith(`/tx/${xfer.txid}`)) {
    const tx = structuredClone(xfer.esplora);
    if (withPrevout) tx.vin[1].prevout = { scriptpubkey: bytesToHex(senderTr), value: 546 };
    return json({ ...tx, status });
  }
  throw new Error('offline test: ' + url);
};
const realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
const later = (secs) => { skew += secs * 1000; };
const mine = (h) => h.get(bytesToHex(etch.asset));

test('the transfer is spent by key path out of the sender\'s Taproot output (no key in the witness)', () => {
  assert.equal(senderPub[0], 3, 'the sender\'s key is of odd parity');
  assert.equal(xfer.reveal.inputs[1].witness.length, 1);
  assert.equal(xfer.reveal.inputs[1].witness[0].length, 64);
});

for (const [name, prevout] of [['read without its inputs\' outputs (an archived read)', false], ['read with them (an explorer read)', true]]) {
  test(`the recipient's holdings scan opens the note, the transaction ${name}`, async () => {
    withPrevout = prevout; later(3600);
    tacit.invalidateHoldingsCache?.();
    const h = await tacit.scanHoldings(true);
    const e = mine(h);
    assert.ok(e, 'the asset is listed');
    assert.equal(e.balance, 300n, `its balance (ghosts: ${e.ghosts.length})`);
    assert.equal(e.utxos.length, 1);
    assert.equal(e.utxos[0].amount, 300n);
    assert.equal(e.ghosts.length, 0, 'not left as a note this key cannot open');
  });
}

let passed = 0;
for (const [name, fn] of tests) { try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; } }
console.log(`\n${passed}/${tests.length} taproot sender scan checks passed`);
process.exit(process.exitCode || 0);
