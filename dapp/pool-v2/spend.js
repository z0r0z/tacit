// Building a pool v2 spend: pick the notes, seal the outputs' memos, fill the circuit's input, prove, and lay out the Transaction the
// pool (or a router named as caller) takes. One spend: up to two notes of one asset in, up to two notes out, and an optional public
// payout `exit` to `recipient` plus `fee` to `relayer`, all bound by the proof (extHash).
//
// Each output's memo entropy is prf(spend key, "tacit-pool-v2-memo" ‖ nf0 ‖ slot): the first input's nullifier is new for every spend, so
// entropies never repeat, and the same spend rebuilt (a retry after a lost reply) is the same bytes.
import { hexToBytes } from '../vendor/tacit-deps.min.js';
import { innerOf, leafOf, nullifierOf, extHashOf, transactInput, MAX_UNITS } from './model.js';
import { seal, rhoOf, prf } from './memo.js';
import { encodeProof } from './groth16-bls.js';

const ZERO = '0x0000000000000000000000000000000000000000';
const word32 = (x) => hexToBytes(BigInt(x).toString(16).padStart(64, '0'));

/** The notes to spend for `need` units: the smallest one note that covers it, else the pair that covers it with the least left over. */
export function pickInputs(notes, need) {
  const ns = [...notes].sort((a, b) => (a.v < b.v ? -1 : a.v > b.v ? 1 : 0));
  const one = ns.find((n) => n.v >= need);
  if (one) return [one];
  let best = null;
  for (let i = 0; i < ns.length; i++) {
    for (let j = i + 1; j < ns.length; j++) {
      const s = ns[i].v + ns[j].v;
      if (s >= need && (!best || s < best.s)) best = { s, pair: [ns[j], ns[i]] };
    }
  }
  return best ? best.pair : null;
}

export const memoEntropy = (keys, nf0, slot) => prf(keys.spend, 'tacit-pool-v2-memo', word32(nf0), Uint8Array.of(slot));

/** The wallet's own address as a recipient (change). */
export const selfOf = (keys) => ({ npk: keys.npk, scan: keys.scan, ek: keys.ek });

/**
 * Builds and proves a spend. `pay`: up to two { to: decoded address, v } (with change, at most two in all). `exit`/`recipient`,
 * `fee`/`relayer`, `caller` and `exitData` as ShieldedPoolV2.Transaction. `prove(input)` returns snarkjs's { proof, publicSignals }.
 * Returns { tx, pub, inputs, outputs }.
 */
export async function buildSpend({ keys, scanner, chainId, pool, asset, pay = [], exit = 0n, recipient = ZERO, fee = 0n, relayer = ZERO,
  caller = ZERO, exitData = new Uint8Array(), exclude = new Set(), prove }) {
  asset = BigInt(asset); exit = BigInt(exit); fee = BigInt(fee);
  const need = pay.reduce((a, p) => a + BigInt(p.v), 0n) + exit + fee;
  if (need <= 0n) throw new Error('Nothing to spend');
  if (pay.some((p) => BigInt(p.v) <= 0n)) throw new Error('A payment of zero');
  const inputs = pickInputs(scanner.unspent(asset).filter((n) => !exclude.has(n.nf)), need);
  if (!inputs) {
    const have = scanner.balance(asset);
    const available = scanner.unspent(asset).filter(n => !exclude.has(n.nf)).reduce((a, n) => a + n.v, 0n);
    if (available < need && have >= need) throw new Error('A pending payment is holding these funds. Check its status before paying again.');
    throw new Error(have >= need ? 'These funds are split over more than two notes: merge them first' : 'Not enough in this pool');
  }
  const total = inputs.reduce((a, n) => a + n.v, 0n);
  const change = total - need;
  const outs = pay.map((p) => ({ to: p.to, v: BigInt(p.v) }));
  if (change > 0n) outs.push({ to: selfOf(keys), v: change });
  if (outs.length > 2) throw new Error('A spend makes at most two notes');
  if (outs.some((o) => o.v > MAX_UNITS)) throw new Error('A note holds at most 2^64 - 1 units');

  const nf0 = nullifierOf(keys.nk, inputs[0].leaf, inputs[0].index);
  const sealed = outs.map((o, slot) => {
    const { memo, s } = seal(o.to, o.v, memoEntropy(keys, nf0, slot));
    const inner = innerOf(o.to.npk, rhoOf(s));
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
  const { proof, publicSignals } = await prove(input);
  if (publicSignals.length !== 8 || publicSignals.some((x, i) => BigInt(x) !== pub[i])) throw new Error('pool-v2: the proof is for other public inputs');
  const tx = {
    proof: encodeProof(proof), root, asset, nf: [pub[2], pub[3]], out: [pub[4], pub[5]],
    recipient, exit, relayer, fee, caller, memo0: memos[0], memo1: memos[1], exitData,
  };
  return { tx, pub, inputs, outputs: sealed };
}

/** A prover over snarkjs (the page's vendored bundle or the npm package) with the circuit's wasm and zkey (URLs or bytes). */
export const makeProver = ({ snarkjs, wasm, zkey, singleThread = false }) => (input) =>
  snarkjs.groth16.fullProve(input, wasm, zkey, undefined, undefined, singleThread ? { singleThread: true } : undefined);
