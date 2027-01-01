// Building a pool v2 spend: pick the notes, seal the outputs' memos, fill the circuit's input, prove, and lay out the Transaction the
// pool (or a router named as caller) takes. One spend: up to two notes of one asset in, up to two notes out, and an optional public
// payout `exit` to `recipient` plus `fee` to `relayer`, all bound by the proof (extHash).
//
// Each output's memo entropy is prf(spend key, "tacit-pool-v2-memo" ‖ the whole spend: both inputs' nullifiers, the slot, the asset, the
// output's value and a hash of its recipient's keys, the chain and pool, every public field (exit, fee, recipient, relayer, caller, a hash
// of exitData), and the other output: whether there is one, its value and a hash of its recipient's keys). The same spend rebuilt (a retry
// after a lost reply) is the same bytes; a spend of the same notes that differs in anything (a new fee after a refusal, another change
// value or payee, another payee for the same amount) gets fresh randomness for every memo. The entropy seeds what a memo is sealed with
// and nothing else (memo.js seal): a memo is opened, and its note found and spent, from the recipient's keys and the memo's own bytes, so
// no scan and no recovery from keys ever derives it again.
//
// The proof's layout is the pool verifier's (dapp/pool-v2/dualmode.js). `layout: 'dual'` (DualMode, the default): a fast spend is
// 0x00 || the BLS proof || a garnish packet for the same eight public words, made only while DualMode's fastOff() reads false (read before
// anything is proven, and again after: a pool whose fast mode was switched off meanwhile would refuse it). Once it reads true, which it
// then does for good, a spend goes alone (`mode: 'alone'`): 0x02 || that packet by itself, with no BLS proof and no batch, made only
// while fastOff() reads true (the pool refuses a packet alone until the switch). A slow spend is proven by a
// slow-mode batch: the device makes the garnish packet and, while fast mode is on, the BLS proof the contract checks; it hands the
// batcher the eight words and the packet (dualmode.js batcherSpend), never the witness; and it gets its proof from the published batch
// (withSlowProof). `layout: 'bls'`: the bare 512-byte BLS proof of a pool whose verifier is the Groth16 verifier itself (the DEV
// previews and the local test stacks).
import { hexToBytes, bytesToHex, sha256, concatBytes } from '../vendor/tacit-deps.min.js';
import { innerOf, leafOf, nullifierOf, extHashOf, transactInput, toBytes, MAX_UNITS } from './model.js';
import { seal, prf } from './memo.js';
import { deploymentBytes } from './keys.js';
import { encodeProof } from './groth16-bls.js';
import { fastProof, aloneProof, slowSpendProof, proofShape, batcherSpend } from './dualmode.js';

const ZERO = '0x0000000000000000000000000000000000000000';
const word32 = (x) => hexToBytes(BigInt(x).toString(16).padStart(64, '0'));
const addr20 = (a) => hexToBytes(String(a).replace(/^0x/, '').toLowerCase().padStart(40, '0'));

/**
 * The notes to spend for `need` units: the smallest one note that covers it, else the pair that covers it with the least left over.
 *
 * `first` lists, as sets of nullifiers, the notes of earlier spends that were proven and handed on and are not seen on chain (wallet.js):
 * such a spend can still be sent by whoever holds it. While any of their notes is among `notes`, the pick takes a note from as many of
 * those spends as two notes can, and from one at least, so that it and they cannot both land; among picks that take as many, the order
 * above decides. `must` lists sets the pick takes a note from, each of them: the earlier spends to the same payee, where landing both
 * would pay twice. Null when nothing covers `need`, or nothing that takes one of those notes does, or nothing takes from every `must`.
 */
export function pickInputs(notes, need, first = [], must = []) {
  const ns = [...notes].sort((a, b) => (a.v < b.v ? -1 : a.v > b.v ? 1 : 0));
  const open = first.filter((g) => ns.some((n) => g.has(n.nf)));
  const taken = (pick) => open.reduce((a, g) => a + (pick.some((n) => g.has(n.nf)) ? 1 : 0), 0);
  let best = null; // more of those spends taken from, then one note before two, then the least value (the first found, of equals)
  const offer = (pick, s) => {
    if (!must.every((g) => pick.some((n) => g.has(n.nf)))) return;
    const hit = open.length ? taken(pick) : 0;
    if (!best || hit > best.hit || (hit === best.hit && (pick.length < best.pick.length || (pick.length === best.pick.length && s < best.s)))) best = { pick, hit, s };
  };
  for (const n of ns) if (n.v >= need) offer([n], n.v);
  for (let i = 0; i < ns.length; i++) {
    for (let j = i + 1; j < ns.length; j++) {
      const s = ns[i].v + ns[j].v;
      if (s >= need) offer([ns[j], ns[i]], s);
    }
  }
  if (!best || (open.length && !best.hit)) return null;
  return best.pick;
}
export function shapeOf({ scanner, asset, pay = [], exit = 0n, fees, exclude = new Set(), first = [], must = [] }) {
  const k = pay.length, sum = pay.reduce((a, p) => a + BigInt(p.v), 0n) + BigInt(exit);
  if (k < 2) {
    const exact = pickInputs(scanner.unspent(asset).filter((n) => !exclude.has(n.nf)), sum + fees[k], first, must);
    if (exact && exact.reduce((a, n) => a + n.v, 0n) === sum + fees[k]) return { outs: k, fee: fees[k] };
  }
  const outs = Math.min(2, k + 1);
  return { outs, fee: fees[outs] };
}

/**
 * The notes of `asset` a spend of `need` units takes (pickInputs over what `exclude` leaves), or the reason no pair does, thrown. The
 * wallet asks this before it puts a spend to the person, and buildSpend before it proves.
 */
export function inputsFor({ scanner, asset, need, exclude = new Set(), first = [], must = [] }) {
  const free = scanner.unspent(asset).filter((n) => !exclude.has(n.nf));
  const inputs = pickInputs(free, need, first, must);
  if (inputs) return inputs;
  if (pickInputs(free, need)) {
    // every note of an earlier payment to replace is in another spend: no amount helps until that one lands
    if (must.some((g) => !free.some((n) => g.has(n.nf)))) {
      throw Object.assign(new Error('An earlier payment to this address can still be sent, and its notes are in another payment that is still on its way. Wait for that to land, then try again. Nothing was sent.'), { held: true });
    }
    // more than two earlier payments to replace: no amount makes one spend touch them all
    if (must.length > 2 && !pickInputs(free, 0n, [], must)) {
      throw Object.assign(new Error('Several earlier payments to this address can still be sent, and one spend cannot replace them all. Wait for one to land, or move one of their notes with a payment to someone else, then try again. Nothing was sent.'), { held: true });
    }
    throw Object.assign(new Error('An earlier spend from this wallet was proven and has not landed: it can still be sent, so the next spend has to use one of its notes, and this amount does not fit with them. Send a smaller amount first. Nothing was sent.'), { held: true });
  }
  const have = scanner.balance(asset), offered = free.reduce((a, n) => a + n.v, 0n);
  if (have >= need && offered < need) throw new Error('Part of this balance is held by a spend that is on its way: wait for it to land, then try again');
  throw new Error(have >= need ? 'These funds are split over more than two notes: merge them first' : 'Not enough in this pool');
}

const recipientHash = (to) => sha256(concatBytes(word32(to.npk), to.scan, to.ek));
/**
 * One output's memo entropy (see the top of this file). `to` is the output's recipient ({ npk, scan, ek }); `exitData` bytes; `other` the
 * spend's other output ({ v, to }), or null when this is its only one. The other output closes the list: one byte for whether there is
 * one, then its value and its recipient's hash (zeros for none), each of a fixed length like every field before them.
 */
export const memoEntropy = (keys, { nf, slot, asset, v, to, chainId, pool, exit, fee, recipient, relayer, caller, exitData, other = null }) => prf(
  keys.spend, 'tacit-pool-v2-memo', word32(nf[0]), word32(nf[1]), Uint8Array.of(slot), word32(asset), word32(v),
  recipientHash(to), word32(chainId), addr20(pool),
  word32(exit), word32(fee), addr20(recipient), addr20(relayer), addr20(caller), sha256(toBytes(exitData)),
  Uint8Array.of(other ? 1 : 0), word32(other ? other.v : 0n), other ? recipientHash(other.to) : new Uint8Array(32),
);

/** The wallet's own address as a recipient (change). */
export const selfOf = (keys) => ({ npk: keys.npk, scan: keys.scan, ek: keys.ek });

/** A fast spend asked of a pool whose fast mode is switched off (DualMode.fastOff, for good): the same statement is to be rebuilt with its packet alone (`mode: 'alone'`), or as a slow spend. */
export const fastOffError = () => Object.assign(new Error('This pool no longer takes fast proofs, so this spend has to be made again without one. Nothing was sent.'), { fastOff: true });
/** A packet-alone spend asked of a pool whose fast mode is still on: the pool takes no packet by itself until the switch. */
export const fastOnError = () => Object.assign(new Error('This pool still takes fast proofs, so it would refuse a spend made without one. Nothing was sent. Try again.'), { fastOn: true });

/**
 * Builds and proves a spend. `pay`: up to two { to: decoded address, v } (with change, at most two in all). `exit`/`recipient`,
 * `fee`/`relayer`, `caller` and `exitData` as ShieldedPoolV2.Transaction. `prove(input)` returns snarkjs's { proof, publicSignals }.
 * `exclude`: nullifiers of notes not to take (held by a spend on its way); `first`, `must`: as pickInputs.
 * `layout` and `mode` ('fast', 'slow' or 'alone') as at the top of this file; a spend in the 'dual' layout, in any mode, needs `garnish`
 * (garnish.js makeGarnish) and `fastOff()` (resolves to DualMode.fastOff()); `onProgress` gets the garnish's progress. Returns
 * { tx, pub, inputs, outputs, mode }. A fast spend throws `fastOff: true` when the switch reads thrown before or after it is proven, and
 * an alone spend `fastOn: true` when it reads not thrown: each is asked before anything is proven, and an alone spend makes no BLS proof.
 * A slow spend's tx has `proof: null`, and it returns too `bls` (the BLS proof, null when fast mode is off), `packet` and `batcher`
 * (what the batcher is given: the words and the packet). The circuit's input, which holds the spending key, is returned in neither mode.
 */
export async function buildSpend({ keys, scanner, chainId, pool, asset, pay = [], exit = 0n, recipient = ZERO, fee = 0n, relayer = ZERO,
  caller = ZERO, exitData = new Uint8Array(), exclude = new Set(), first = [], must = [], prove, layout = 'dual', mode = 'fast', garnish = null, fastOff = null, onProgress = null }) {
  if (layout !== 'dual' && layout !== 'bls') throw new Error(`pool-v2: no proof layout ${layout}`);
  if (layout === 'bls' && mode !== 'fast') throw new Error('pool-v2: a BLS-only pool has no slow mode and takes no packet alone');
  if (mode !== 'fast' && mode !== 'slow' && mode !== 'alone') throw new Error(`pool-v2: no proof mode ${mode}`);
  const dualFast = layout === 'dual' && mode === 'fast';
  if (layout === 'dual' && (typeof fastOff !== 'function' || typeof garnish?.prove !== 'function')) throw new Error('pool-v2: a spend of a two-mode pool needs the garnish prover and a read of fastOff');
  if (dualFast && (await fastOff())) throw fastOffError();
  // the packet alone is a spend only once fast mode is off (DualMode.verifyProof: `fastOff && _garnish`)
  if (mode === 'alone' && !(await fastOff())) throw fastOnError();
  asset = BigInt(asset); exit = BigInt(exit); fee = BigInt(fee);
  // the keys read and make notes for one pool (a memo's rho names it): the pool this spend is in
  if (!keys.at || bytesToHex(keys.at) !== bytesToHex(deploymentBytes({ chainId, pool }))) throw new Error('pool-v2: these keys are for another pool than this spend');
  const need = pay.reduce((a, p) => a + BigInt(p.v), 0n) + exit + fee;
  if (need <= 0n) throw new Error('Nothing to spend');
  if (pay.some((p) => BigInt(p.v) <= 0n)) throw new Error('A payment of zero');
  const inputs = inputsFor({ scanner, asset, need, exclude, first, must });
  const total = inputs.reduce((a, n) => a + n.v, 0n);
  const change = total - need;
  const outs = pay.map((p) => ({ to: p.to, v: BigInt(p.v) }));
  if (change > 0n) outs.push({ to: selfOf(keys), v: change });
  if (outs.length > 2) throw new Error('A spend makes at most two notes');
  if (outs.some((o) => o.v > MAX_UNITS)) throw new Error('A note holds at most 2^64 - 1 units');

  const nf = inputs.map((n) => nullifierOf(keys.nk, n.leaf, n.index)).concat(0n).slice(0, 2);
  const sealed = outs.map((o, slot) => {
    const entropy = memoEntropy(keys, { nf, slot, asset, v: o.v, to: o.to, chainId, pool, exit, fee, recipient, relayer, caller, exitData, other: outs[1 - slot] ?? null });
    const { memo, s } = seal(o.to, o.v, entropy);
    const inner = innerOf(o.to.npk, keys.memoRho(s));
    return { ...o, memo, inner, leaf: leafOf(asset, o.v, inner) };
  });
  const memos = [sealed[0]?.memo ?? new Uint8Array(), sealed[1]?.memo ?? new Uint8Array()];
  const root = scanner.tree.root();
  const extHash = extHashOf({ chainId: BigInt(chainId), pool, asset, recipient, exit, relayer, fee, caller, memo0: memos[0], memo1: memos[1], exitData });
  const { input, pub } = transactInput({
    root, asset,
    ins: [0, 1].map((i) => (inputs[i] ? { v: inputs[i].v, nk: keys.nk, rho: inputs[i].rho, index: inputs[i].index, path: scanner.tree.path(inputs[i].index) } : null)),
    outs: [0, 1].map((k) => (sealed[k] ? { v: sealed[k].v, inner: sealed[k].inner } : null)),
    publicOut: exit + fee, extHash,
  });
  const fields = { root, asset, nf: [pub[2], pub[3]], out: [pub[4], pub[5]], recipient, exit, relayer, fee, caller, memo0: memos[0], memo1: memos[1], exitData };
  const blsProof = async () => {
    const { proof, publicSignals } = await prove(structuredClone(input));
    if (publicSignals.length !== 8 || publicSignals.some((x, i) => BigInt(x) !== pub[i])) throw new Error('pool-v2: the proof is for other public inputs');
    return encodeProof(proof);
  };
  if (mode === 'slow') {
    // the contract checks the BLS proof behind the batch's branch until fast mode is off, and reads none after
    const bls = (await fastOff()) ? null : await blsProof();
    const packet = await garnish.prove(input, pub, { onProgress });
    return { tx: { proof: null, ...fields }, pub, inputs, outputs: sealed, mode, bls, packet, batcher: batcherSpend(pub, packet) };
  }
  if (mode === 'alone') {
    // fast mode is off for good: the pool checks no BLS proof, so none is made, and takes the packet the device makes by itself
    const packet = await garnish.prove(input, pub, { onProgress });
    return { tx: { proof: '0x' + bytesToHex(aloneProof(packet)), ...fields }, pub, inputs, outputs: sealed, mode };
  }
  let bytes = await blsProof();
  if (dualFast) {
    const packet = await garnish.prove(input, pub, { onProgress });
    bytes = '0x' + bytesToHex(fastProof(bytes, packet));
    if (await fastOff()) throw fastOffError();
  }
  return { tx: { proof: bytes, ...fields }, pub, inputs, outputs: sealed, mode };
}

/**
 * A slow spend's tx once its batch is published: `built` is buildSpend's slow result, `batch` { leaves, id? } the batch as published
 * (its leaf hashes in order; `id` the Published event's, checked against this chain, DualMode and pool), `dualMode` the pool's verifier,
 * `fastOff` DualMode.fastOff() as read now. The BLS proof goes behind the branch unless fast mode is off: the switch only goes one way, so
 * a spend with it is taken either side of the switch, and one without it only after.
 */
export function withSlowProof(built, { leaves, id = null }, { chainId, dualMode, pool, fastOff = false }) {
  if (built?.mode !== 'slow' || built.tx?.proof !== null) throw new Error('pool-v2: not an unproven slow spend');
  if (typeof fastOff !== 'boolean') throw new Error('pool-v2: fastOff is what DualMode.fastOff() read, true or false');
  if (!fastOff && !built.bls) throw new Error('pool-v2: this slow spend has no BLS proof (it was built after fast mode was switched off): pass fastOff: true');
  const { proof } = slowSpendProof({ leaves, pub: built.pub, chainId, dualMode, pool, id, bls: fastOff ? null : built.bls });
  if (proofShape(proof)?.mode !== 'slow') throw new Error('pool-v2: the slow proof is malformed');
  return { ...built.tx, proof: '0x' + bytesToHex(proof) };
}

/** A prover over snarkjs (the page's vendored bundle or the npm package) with the circuit's wasm and zkey (URLs or bytes). */
export const makeProver = ({ snarkjs, wasm, zkey, singleThread = false }) => (input) =>
  snarkjs.groth16.fullProve(input, wasm, zkey, undefined, undefined, singleThread ? { singleThread: true } : undefined);
