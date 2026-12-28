// Canonical pool reference for [coinbase, T, S3] at height 900263. Replays the exact existing raw carriers with the
// pinned Halo2 verifier. The resolver inputs are supplied from the already validated fixture commitments; this test
// establishes pool acceptance and state, not equivalence to the live provider's transparent-note resolver or a new
// independent authentication of the synthetic block's Bitcoin ancestry.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const repo = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const W = await import(`file://${repo}/worker/src/btc-shielded-pool.js`);
const { parseTx, txEnvelopes } = await import(`file://${repo}/worker-relay/src/lib/btc-pool-chain.js`);
const { makeHalo2System } = await import(`file://${repo}/dapp/btc-pool-halo2-prover.js`);
const F = JSON.parse(readFileSync(`${repo}/contracts/sp1/confidential/fixtures/a1_pool_fold.json`, 'utf8'));
const blk = name => F.blocks.find(b => b.name === name);
const raw = name => Uint8Array.from(Buffer.from(blk(name).tx, 'hex'));
const hex = b => Buffer.from(b).toString('hex');
const pinDir = `${repo}/dapp/btc-pool/`;
const pin = JSON.parse(readFileSync(`${pinDir}pin.json`, 'utf8'));
const sys = makeHalo2System({ wasm: readFileSync(pinDir + pin.wasm), params: readFileSync(pinDir + pin.params), vk: readFileSync(pinDir + pin.vk), pinnedVkHash: pin.vk_hash, worker: null });
const st = new W.BtcPoolState();
st.beginBlock(F.poolStartHeight - 1); st.endBlock();
const schedule = new Map([
  [900259, ['S1']], [900260, ['X1']], [900261, ['S2']], [900262, ['X2']], [900263, ['T', 'S3']],
]);
const decisions = [];
let proofChecks = 0;
const T = parseTx(raw('T')).tx;
const S3 = parseTx(raw('S3')).tx;
assert.equal(S3.vin[1].txid, T.txid);
assert.equal(S3.vin[1].vout, 0);
function noteFromCommitment(c) {
  const p = W.pointFromCompressed(Uint8Array.from(Buffer.from(c, 'hex')));
  assert.ok(p);
  return W.pointXY(p);
}
const s1Source = noteFromCommitment(blk('S1').inputs[0].commitment);
const tSource = noteFromCommitment(blk('T').outCommitment);
async function verifyProof({ proof, publics }) {
  proofChecks++;
  return sys.verify(publics, proof);
}
for (let h = F.poolStartHeight; h <= 900263; h++) {
  st.beginBlock(h);
  for (const [j, name] of (schedule.get(h) ?? []).entries()) {
    const t = parseTx(raw(name)).tx;
    const { vin0TacitOp, items } = W.carrierPoolEnvelopes(txEnvelopes(t));
    if (name === 'T') assert.equal(items.length, 0);
    for (const env of items) {
      const parsed = W.parseEnvelope(env.payload);
      assert.ok(parsed);
      const ctx = { txid: t.txid, inputs: t.vin, outputs: t.vout, vin0TacitOp, verifyProof };
      let result;
      if (parsed.kind === 'shield') {
        assert.equal(env.vin, 0);
        result = await st.acceptShield(parsed, {
          ...ctx,
          resolveInput: async (op, asset) => {
            if (asset !== F.asset) return null;
            if (name === 'S1' && op.txid === Buffer.from(blk('S1').inputs[0].txid, 'hex').reverse().toString('hex') && op.vout === 0) return s1Source;
            const exit = st.exits.get(`${op.txid}:${op.vout}`);
            if (exit) return { cx: exit.cx, cy: exit.cy };
            if (name === 'S3' && op.txid === T.txid && op.vout === 0) return tSource;
            return null;
          },
        });
      } else if (parsed.kind === 'spend') result = await st.acceptSpend(parsed, ctx);
      else throw new Error(`unexpected envelope ${name}`);
      decisions.push({ name, height: h, tx_index: j + 1, vin: env.vin, accepted: result.accepted, reason: result.reason ?? null });
      assert.equal(result.accepted, true, `${name}: ${result.reason}`);
    }
  }
  st.endBlock();
}
assert.equal(decisions.find(d => d.name === 'S3').tx_index, 2);
assert.equal(proofChecks, 5);
assert.deepEqual(schedule.get(900263), ['T', 'S3']);
assert.equal(st.tip, 900263);
assert.equal(hex(st.tree.root()), '1c8f1fc4b9962535c5c40c202e03e2be6e9048646839dff99722858d5dde7f41');
assert.equal(st.tree.size, 5);
assert.equal(st.nullifiers.size, 2);
assert.equal(st.exits.size, 2);
console.log(JSON.stringify({ decisions, proofChecks, height: st.tip, root: hex(st.tree.root()), leaves: st.tree.size, nullifiers: st.nullifiers.size, exits: [...st.exits.keys()].sort(), rootAt: hex(st.roots.get(900263)) }, null, 2));
