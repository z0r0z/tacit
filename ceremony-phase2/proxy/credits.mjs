// The ceremony's points feed, in the shape the points service reads for a day of proof mining
// (worker-relay/src/lib/points-mine-service.js readTally): GET /api/credits?day=<UTC day number> ->
// { day, over, miners: [{ miner, proofs, points }] }.
//
// Each accepted contribution whose handle (or, failing that, name) is a 0x address credits that address once over the whole
// ceremony, on the UTC day of its receipt: later contributions from the same address earn nothing more. Only receipts that
// are signed by the pinned coordinator key and chain from the pinned base count (trustedFiles), so a transcript changed on the
// way from the coordinator credits nobody. Addresses in `exclude` (Tacit's own machines) are never credited.
import { trustedFiles } from './mirror.mjs';
import { COORDINATOR_KEY, BASE_INDEX, BASE_SHA256 } from '../../dapp/praxis/receipt.js';
import { PHASE1_KEY, WRAP_KEY, POOL_KEY } from '../../dapp/prove/phase1.js';

const ADDR = /^0x[0-9a-fA-F]{40}$/;
export const DAY_MS = 86_400_000;

// The ceremonies this feed can credit, each pinned by its coordinator's key and the file its chain starts from; the window picks one with
// CEREMONY (server.mjs). praxis: the BN254 phase 2 on SP1's setup (closed 2 Dec 2026). phase1: the BLS12-381 powers of tau at 2^25
// (ceremony-phase1/), whose chain starts at phase1-0, the all-generators accumulator (`tacit-p1ceremony init <dir> 25 <label>` writes the same file).
export const CEREMONIES = {
  praxis: { key: COORDINATOR_KEY, base: { index: BASE_INDEX, sha256: BASE_SHA256 } },
  phase1: { key: PHASE1_KEY, base: { index: 0, sha256: 'd38be0d2dd0fd23561fbd44c2e89e2a581f25e748250f0e3699ca7d47d5dae3f' } },
  // the phase 2s on the sealed phase 1 (ceremony-bls-phase2/): wrap, the lock keys (init's phase2-0 from the commons and SP1's wrap circuit);
  // pool, pool v2's keys (init-zkey's phase2-0, snarkjs's zkey new from the prepared ptau and transact.r1cs). Each base is the sha256 its
  // init prints (anyone re-derives it: verify-chain from 0); empty until the chain is started, and an empty pin credits nobody.
  wrap: { key: WRAP_KEY, base: { index: 0, sha256: 'bcd6e839f326f9c6bc9e308f3020384c082a3bdd6853eb85877ed8c91b078632' } },
  pool: { key: POOL_KEY, base: { index: 0, sha256: '734cd47b32fe5dedaba29dea74479cfaafc617cc6f72e779f3fb5345404e9596' } },
};

export function addressOf(r) {
  for (const v of [r.handle, r.name]) if (typeof v === 'string' && ADDR.test(v.trim())) return v.trim().toLowerCase();
  return null;
}

// every credited contribution: { miner, day, index }, the first per address
export async function credited(t, { exclude = [], key, base } = {}) {
  const { files } = await trustedFiles(t, key, base);
  const skip = new Set(exclude.map((a) => a.toLowerCase()));
  const seen = new Set();
  const out = [];
  for (const r of files.slice(1)) {                       // files[0] is the base, not a contribution
    const a = addressOf(r);
    const at = Date.parse(r.at);
    if (!a || skip.has(a) || seen.has(a) || !Number.isFinite(at)) continue;
    seen.add(a);
    out.push({ miner: a, day: Math.floor(at / DAY_MS), index: r.index });
  }
  return out;
}

export async function dayTally(t, day, { points = 100, exclude = [], nowMs = Date.now(), key, base } = {}) {
  const miners = (await credited(t, { exclude, key, base }))
    .filter((c) => c.day === day)
    .map((c) => ({ miner: c.miner, proofs: 1, points }))
    .sort((a, b) => (a.miner < b.miner ? -1 : 1));
  return { day, over: day < Math.floor(nowMs / DAY_MS), miners };
}
