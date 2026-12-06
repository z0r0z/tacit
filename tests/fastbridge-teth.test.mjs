// tETH through a provider (dapp/fastbridge-teth.js): a swap whose Bitcoin transactions are bound transfers and whose notes start at the Taproot address, in
// the simulated chain of tests/lib, and the provider's rule for which locks it pays for.
//   node tests/fastbridge-teth.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import * as T from '../dapp/fastbridge-teth.js';
import { makeTethRecycle } from '../fastbridge-lp/lib/teth-recycle.mjs';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { boundKit } from '../dapp/btc-bind.js';
import { secp, bytesToHex, hexToBytes, concatBytes, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { createHash } from 'node:crypto';
import { CONFIDENTIAL_DEPLOYMENTS } from '../dapp/confidential-deployments.js';
import { fetched, tacit } from './lib/btc-sim.mjs';
import { world } from './lib/fastbridge-world.mjs';
import { pedersenCommit } from '../dapp/bulletproofs.js';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
// the binding of the pool the validator (signet here) reads, and an Ethereum that has spent no note
const dep = CONFIDENTIAL_DEPLOYMENTS.signet;
const bytes = (h, n) => hexToBytes(String(h).replace(/^0x/, '').padStart(n * 2, '0'));
const BINDING = '0x' + bytesToHex(keccak_256(concatBytes(bytes(BigInt(dep.chainId).toString(16), 32), bytes(dep.pool, 20))));
const offline = globalThis.fetch;
// how far the proof has reached: a spend of a bound note waits for it (SPEC 5.2)
const proof = { height: 10_000_000 };
globalThis.fetch = async (url, opts = {}) => {
  if (String(url).includes('/reflection/status')) return new Response(JSON.stringify({ attestedHeight: proof.height }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (typeof opts.body === 'string' && opts.body.includes('"eth_')) {
    const q = JSON.parse(opts.body);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: '0x' + '00'.repeat(32) }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return offline(url, opts);
};
const strip = (h) => String(h).replace(/^0x/, '').toLowerCase();
const teth = (over = {}) => world({ taproot: true, kitOf: (kit) => boundKit(kit, BINDING), ...over });

// the live set of a world: the user's note as the reflection holds a bridged mint (its Taproot key, not bound)
const liveOf = (w, over = {}) => {
  const { txid, vout, amount, blinding } = w.note;
  const key = T.outpointKey(txid, vout);
  const entry = [key, T.commitmentHashOf(pedersenCommit(amount, blinding)), '0x' + bytesToHex(w.etch.asset), '0x' + bytesToHex(w.uW.wallet.xonly()), 0];
  for (const [i, v] of Object.entries(over)) entry[i] = v;
  return new Map([[key, entry]]);
};
const screenOf = (w, map) => T.tethLockScreen({ binding: BINDING, asset: bytesToHex(w.etch.asset), live: async () => map, tacit, fetchTx: (id) => w.lBtc.fetchTx(id) });

test('a Taproot note goes through a whole swap by bound transfers, with the screen on: both ends hold a valid note', async () => {
  let screened = 0, screen = null;
  const w2 = teth({ lp: { screen: async (...a) => { screened++; return screen(...a); } } });
  screen = screenOf(w2, liveOf(w2));
  await w2.start();
  await w2.run(async () => (await w2.user())?.phase === 'done' && (await w2.lp())?.phase === 'done');
  const lp = await w2.lp();
  assert.ok(screened > 0, 'the lock was screened');
  assert.ok(await w2.noteOf(lp.take.txid, 0), 'the provider\'s Bitcoin note is valid');
  const lockTx = await w2.lBtc.fetchTx(lp.lockTxid), takeTx = await w2.lBtc.fetchTx(lp.take.txid);
  for (const tx of [lockTx, takeTx]) {
    const env = tacit.txOutputEnvelope(tx);
    assert.equal(env.opcode, 0x39, 'a bound transfer');
    assert.equal(bytesToHex(env.payload.slice(1, 33)), strip(BINDING), 'homed to the pool');
  }
  assert.equal(lockTx.vin[1].witness.length, 1, 'the note signed by key path');
});

test('the user takes a Taproot note\'s lock back by the timelock, by a bound transfer', async () => {
  const w = teth();
  w.lpUp = false; w.lpOnline = false;
  await w.start();
  await w.run(async () => (await w.user())?.phase === 'refund-wait');
  w.btc.mine(143);
  await w.run(async () => (await w.user())?.phase === 'refunded');
  const user = await w.user();
  assert.ok(await w.noteOf(user.refund.txid, 0), 'the refund is a valid note');
  assert.equal(tacit.txOutputEnvelope(await w.uBtc.fetchTx(user.refund.txid)).opcode, 0x39);
});

// the lock of a started swap, as the provider reads it
async function lockOf(w) {
  w.lpOnline = false;
  await w.start();
  await w.step();
  const u = await w.user();
  const tx = await w.lBtc.fetchTx(u.lock.txid ?? u.lock.revealTxid);
  return { tx, inputs: tx.vin.slice(1).map((i) => ({ txid: i.txid, vout: i.vout })) };
}

test('the screen: which locks are paid for', async () => {
  const w = teth();
  const { tx, inputs } = await lockOf(w);
  const look = (map, t = tx) => screenOf(w, map)(inputs, { tx: t, vout: 0 });
  assert.equal(await look(liveOf(w)), null, 'a note the proof holds, not bound');
  assert.equal(await look(liveOf(w, { 4: 1, 3: '0x' + '00'.repeat(32) })), null, 'a bound note with no Taproot key cannot leave by itself');
  assert.match((await look(liveOf(w, { 4: 1 }))).why, /leave for Ethereum/, 'a bound note at a Taproot key could be paid out twice');
  const missing = await look(new Map());
  assert.match(missing.why, /has not reached/); assert.equal(missing.retry, true);
  assert.match((await look(liveOf(w, { 1: '0x' + '22'.repeat(32) }))).why, /not one the bridge/, 'another commitment');
  assert.match((await look(liveOf(w, { 2: '0x' + '33'.repeat(32) }))).why, /not one the bridge/, 'another asset');
  const unsigned = { ...tx, vin: tx.vin.map((i, k) => (k === 1 ? { ...i, witness: [i.witness[0] + '83'] } : i)) };
  assert.match((await look(liveOf(w), unsigned)).why, /sign every output/);
  const other = T.tethLockScreen({ binding: '0x' + '44'.repeat(32), asset: bytesToHex(w.etch.asset), live: async () => liveOf(w), tacit, fetchTx: (id) => w.lBtc.fetchTx(id) });
  assert.match((await other(inputs, { tx, vout: 0 })).why, /to this pool/);
  // the reflection already past the lock's block: the inputs are gone and the lock output is in the set
  const spk = tx.vout[0].scriptpubkey;
  const own = new Map([[T.outpointKey(tx.txid, 0), [T.outpointKey(tx.txid, 0), '0x00', '0x' + bytesToHex(w.etch.asset), '0x' + spk.slice(4), 1]]]);
  assert.equal(await look(own), null);
});

test('a plain transfer lock is refused', async () => {
  const w = world({ taproot: true });
  const { tx, inputs } = await lockOf(w);
  assert.match((await screenOf(w, liveOf(w))(inputs, { tx, vout: 0 })).why, /not a bound transfer/);
});

test('which of a key\'s notes a lock may spend', async () => {
  const w = teth();
  const asset = bytesToHex(w.etch.asset), other = { ...w.note, vout: 1 };
  const { ok, held } = T.sortNotes([w.note, other], liveOf(w), asset);
  assert.deepEqual(ok.map((n) => n.vout), [0]);
  assert.deepEqual(held.map((n) => n.why), ['unproven']);
  assert.equal(T.sortNotes([w.note], liveOf(w, { 4: 1 }), asset).held[0].why, 'can-leave');
});

test('the provider\'s take lands at its Taproot address and goes back to its pool ether once the proof has it, once', async () => {
  const w = teth({ claimToTaproot: true });
  await w.start();
  await w.run(async () => (await w.user())?.phase === 'done' && (await w.lp())?.phase === 'done');
  const take = (await w.lp()).take.txid, takeTx = await w.lBtc.fetchTx(take);
  assert.equal(takeTx.vout[0].scriptpubkey, bytesToHex(w.lW.prims.p2trScript(w.lW.wallet.xonly())), 'at the Taproot address');
  const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
  const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
  const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
  const tree = new pool.Tree(), acc = pool.makeImtAccumulator(), leaves = new Map(), storage = new Map(), exits = [];
  acc.insert(word(5));
  let folded = false, clock = 1000;
  const witnessFor = async ({ leaves: asked, nullifiers }) => {
    if (folded) for (const l of asked) if (!leaves.has(l)) leaves.set(l, tree.insert(l));
    const witnesses = {}, unspent = {};
    for (const l of asked) witnesses[l] = leaves.has(l) ? { leafIndex: leaves.get(l), path: tree.rootAndPath(leaves.get(l)).path } : null;
    for (const nu of nullifiers) { const x = acc.nonMembershipWitness(nu); unspent[nu] = { value: x.lowValue, next: x.lowNext, index: x.lowIndex, path: x.path }; }
    return { root: tree.root(), spentRoot: acc.root(), witnesses, unspent };
  };
  const slot = (key, n) => '0x' + bytesToHex(keccak_256(hexToBytes(String(key).replace(/^0x/, '').padStart(64, '0') + BigInt(n).toString(16).padStart(64, '0'))));
  const ux = {
    pool, cfg: { pool: dep.pool }, chainBindingHex: () => BINDING,
    rpc: async (m, [, s]) => (String(s).toLowerCase() === word(79) ? acc.root() : storage.get(String(s).toLowerCase()) ?? word(0)),
    fastlaneExit: async (a) => { exits.push(a); },
  };
  const alerts = [];
  const r = makeTethRecycle({ tacit, prims: w.lW.prims, priv: w.lW.wallet.priv, ux, asset: bytesToHex(w.etch.asset), keccak256: keccak_256, hexToBytes, now: () => clock, alert: (a) => alerts.push(a),
    utxos: async () => [{ txid: take, vout: 0, value: 546, status: { confirmed: true } }], fetchTx: (id) => w.lBtc.fetchTx(id), witnessFor });
  assert.deepEqual(await r.step(), { moved: 0, waiting: 1, failed: 0 }, 'not folded yet');
  folded = true;
  await r.step();                                          // the leaf is now in the tree
  storage.set(slot(tree.root(), 78), word(1));             // and the pool knows that root
  assert.deepEqual(await r.step(), { moved: 1, waiting: 0, failed: 0 });
  assert.deepEqual(alerts, []);
  assert.equal(exits.length, 1);
  assert.deepEqual([exits[0].fee, exits[0].selfRelay, exits[0].notes.length], [0n, false, 1], 'no fee, by the relay');
  assert.ok(BigInt(exits[0].notes[0].value) > 0n);
  assert.deepEqual(await r.step(), { moved: 0, waiting: 1, failed: 0 }, 'not sent again while it settles');
  storage.set(slot(pool.nullifier(pool.btcNoteLeafBound('0x' + bytesToHex(w.etch.asset), exits[0].notes[0].cx, exits[0].notes[0].cy, exits[0].notes[0].authKey, BINDING)), 70), word(1));
  clock += 4000;
  assert.deepEqual(await r.step(), { moved: 0, waiting: 0, failed: 0 }, 'spent on Ethereum: done');
  assert.equal(exits.length, 1);
});

test('the signature rule is the guest\'s', () => {
  assert.equal(T.signsAllOutputs('aa'.repeat(64)), true);
  assert.equal(T.signsAllOutputs('30'.repeat(70) + '01'), true);
  assert.equal(T.signsAllOutputs('30'.repeat(70) + '81'), true);
  assert.equal(T.signsAllOutputs('30'.repeat(70) + '83'), false);
  assert.equal(T.signsAllOutputs('aa'.repeat(64) + '03'), false);
  assert.equal(T.signsAllOutputs(''), false);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log('ok -', name); } catch (e) { failed++; console.log('not ok -', name, '\n ', e.stack?.split('\n').slice(0, 5).join('\n  ')); }
}
console.log(`${tests.length - failed}/${tests.length} passed`);
console.log('network reads:', fetched.slice(0, 5));
process.exit(failed ? 1 : 0);
