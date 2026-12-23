// The wallet side of a governance vote with TAC held on the tacit chain: which notes count at a proposal's snapshot, how a ballot spends them, and
// the vote proof itself (a spend proof that is never landed). A small synthetic chain behind a stand-in leader; ONE real Halo2 proof, made and checked
// with the shipped prover and the pinned key (about 20 s here), everything else without a prover.
//   node tests/gov-chain-wallet.test.mjs
import assert from 'node:assert';
import { keccak_256 } from '@noble/hashes/sha3';
import { makeChainClient, chainSeed, planBallot, GOV_TIERS, sharesWorth } from '../dapp/tacit-chain-client.js';
import { makeChainWallet, voteBodyBytes, needShares, worthOf, VOTE_BODY_DOMAIN } from '../dapp/tacit-chain-wallet.js';
import { bodyHash, pedersenBJJ, BJJ_IDENTITY } from '../dapp/btc-pool-zk.js';
import { makeHalo2System } from '../dapp/btc-pool-halo2-prover.js';
import { loadBtcPoolKey } from '../worker-relay/src/lib/btc-pool-verify.js';
import { poseidon2, poseidon3, poseidon4, poseidon5 } from '../dapp/vendor/tacit-poseidon.min.js';
import { buildGovChain } from '../worker/src/gov-chain.js';

const PO = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5 };
const poseidon = (x) => PO[x.length](x);
const w32 = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
const hx = (b) => '0x' + Buffer.from(b).toString('hex');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };
const TAC = 10n ** 8n;
const T0 = Date.now();

// ── 1. the pure parts ──
{
  const V = 10n ** 8n;
  for (const rate of [{ pool: 0n, shares: 0n }, { pool: 52458411551843n, shares: 51572950353496n }, { pool: 7n * V, shares: 5n * V }]) {
    for (const units of [1n, 99_999_999n, TAC, 10n * TAC, 123_456_789_012n, 100_000n * TAC]) {
      const s = needShares(units, rate);
      ok(worthOf(s, rate) >= units && (s === 0n || worthOf(s - 1n, rate) < units), `needShares is the fewest shares worth ${units} units (pool ${rate.pool})`);
      ok(s === sharesWorth(units, rate), 'and is what the chain client\'s sharesWorth says');
    }
  }
  const vec = voteBodyBytes({ chain: '0x' + '11'.repeat(32), id: 'ab'.repeat(32), choice: 1, issued: 1700000000, exitShares: 123456789n });
  ok(hx(vec) === '0x74616369742d676f762d636861696e2d766f74652d76311111111111111111111111111111111111111111111111111111111111111111abababababababababababababababababababababababababababababababab01000000006553f10000000000075bcd15', 'the vote body is the domain, chain, proposal id, choice, time and shares, in that order, as fixed bytes');
  ok(vec.length === 104 && hx(vec.subarray(0, 23)) === hx(VOTE_BODY_DOMAIN), 'it is 104 bytes and starts with tacit-gov-chain-vote-v1');
  ok(!hx(vec).startsWith(hx(new TextEncoder().encode('tacit-block-body-v1'))) && !hx(vec).startsWith(hx(new TextEncoder().encode('tacit-block-op-body-v1'))), 'which is neither of the chain\'s own spend bodies');
  const bad = (o) => assert.throws(() => voteBodyBytes({ chain: '0x' + '11'.repeat(32), id: 'ab'.repeat(32), choice: 1, issued: 1, exitShares: 1n, ...o }));
  bad({ choice: 256 }); bad({ choice: -1 }); bad({ id: 'ab'.repeat(31) }); bad({ chain: '0x11' }); bad({ issued: 0 }); bad({ exitShares: 0n }); bad({ exitShares: 1n << 64n });
  ok(true, 'a body is refused for a choice over 255, an id or chain of the wrong size, no time, or shares that are none or over 64 bits');

  // the ballot: a rate of exactly 1 (an empty pool and no shares), so a note's shares are its TAC
  const one = { pool: 0n, shares: 0n };
  const tiers = (p) => p.proofs.map((x) => x.tier / TAC);
  const plan = (vals, o) => planBallot(vals.map((t) => BigInt(t) * TAC), one, o);
  ok(tiers(plan([60, 50, 20])).join() === '100,10' && plan([60, 50, 20]).weight === 110n * TAC, '60+50+20 TAC: one proof of the two largest at 100, one of the 20 at 10');
  ok(plan([60, 50, 20]).proofs[0].idx.join() === '0,1' && plan([60, 50, 20]).proofs[1].idx.join() === '2', 'the largest notes go first and a note is in one proof only');
  ok(tiers(plan([100, 5])).join() === '100', 'a 5 TAC note beside a 100 TAC one adds under a tenth, so no proof is spent on it');
  ok(plan([100, 5]).proofs[0].idx.length === 1, 'and the 100 TAC note is proved alone: the second note\'s nullifier is not shown for nothing');
  ok(planBallot([50_000_000n, 20_000_000n], one).proofs.length === 0 && planBallot([50_000_000n, 60_000_000n], one).weight === 1n * TAC, 'half a TAC and a fifth: nothing; with 0.6 TAC beside it, 1');
  ok(tiers(plan([60, 50, 20], { maxTier: 10n * TAC })).join() === '10' && plan([60, 50, 20], { maxTier: 10n * TAC }).proofs[0].idx.length === 1, 'a cap of 10 TAC: one proof, of one note, at 10');
  ok(tiers(plan([60, 50, 20], { maxTier: 100n * TAC })).join() === '100', 'a cap of 100: one proof of the best pair');
  const many = plan(Array.from({ length: 12 }, () => 10));
  ok(many.proofs.length === 4 && many.proofs.every((p) => p.idx.length === 1) && many.weight === 40n * TAC, 'twelve 10 TAC notes: four proofs of one note each (a second note would not raise the tier), at most');
  ok(planBallot([3n * TAC, 3n * TAC, 3n * TAC, 3n * TAC], one).proofs.length >= 1, 'a plan is made for any count');
  ok(GOV_TIERS.length === 6 && GOV_TIERS[0] === TAC && GOV_TIERS[5] === 100_000n * TAC, 'the tiers are the API\'s: 1 to 100,000 TAC');
}

// ── 2. a small chain behind a stand-in leader ──
const PRIV = new Uint8Array(32).fill(0x11);
const CHAIN = w32(7), ASSET = 9n;
const gen = makeChainWallet({ poseidon, prover: null, chain: CHAIN, asset: ASSET });
const me = gen.keys(chainSeed(PRIV)), addr = gen.address(me);
const note = (units) => gen.makeNote(addr, BigInt(units) * TAC);
const A4 = note(40), A1 = note(60), A5 = note(20), A2 = note(50), A3 = note(30);
const filler = (i) => poseidon([BigInt(i + 1), 777n]);
// index:  0 other · 1 A4 (spent before the snapshot) · 2 A1 · 3 A5 (spent after it) · 4 other · 5 A2 · 6 A3 (made after it) · 7 other
const leaves = [filler(0), A4.leaf, A1.leaf, A5.leaf, filler(4), A2.leaf, A3.leaf, filler(7)];
const memos = [null, A4.memo, A1.memo, A5.memo, null, A2.memo, A3.memo, null];
const SNAP_LEAVES = 6, SNAP_NF = 4;
const nfOf = (note, index) => w32(gen.Z.nullifier(gen.Z.ownedKeys(me.zk, note.s).nk, note.leaf, index));
const nullifiers = [w32(900001), nfOf(A4, 1), w32(900002), w32(900003), nfOf(A5, 3), w32(900004)];   // the first four were in by the snapshot
const treeOf = (c) => gen.Z.tree(leaves.slice(0, c));
const ROOT = w32(treeOf(SNAP_LEAVES).root);
const snapshot = (over = {}) => ({ eth_block: 25_000_000, height: 1700, note_root: ROOT, leaves: SNAP_LEAVES, nullifiers: SNAP_NF, pool: '0', shares: '0', chain: CHAIN, asset: String(ASSET), ...over });

function leader() {
  const calls = { notes: [], nullifiers: 0 };
  const page = (from, limit, list) => ({ from, next: Math.min(from + limit, list.length), total: list.length });
  const handle = (path) => {
    const u = new URL(path, 'http://leader.test'), q = (k) => Number(u.searchParams.get(k));
    if (u.pathname === '/state') return { leaves: leaves.length, noteRoot: w32(gen.Z.tree(leaves).root), nullifiers: nullifiers.length };
    if (u.pathname === '/notes') { calls.notes.push(q('from')); const p = page(q('from'), Math.min(q('limit'), 500), leaves); return { ...p, leaves: leaves.slice(p.from, p.next).map(w32), memos: memos.slice(p.from, p.next).map((m) => (m ? hx(m) : '0x' + '00'.repeat(1152))) }; }
    if (u.pathname === '/nullifiers') { calls.nullifiers++; const p = page(q('from'), Math.min(q('limit'), 1000), nullifiers); return { ...p, nullifiers: nullifiers.slice(p.from, p.next) }; }
    return null;
  };
  const fetchImpl = async (url) => { const j = handle(url.replace('https://leader.test', '')); return { ok: !!j, status: j ? 200 : 404, json: async () => j || { error: 'no' } }; };
  return { calls, fetchImpl };
}
const store = () => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const sel = (sig) => Buffer.from(keccak_256(new TextEncoder().encode(sig)).slice(0, 4)).toString('hex');
const rpcCall = async (method, [call]) => {
  if (method !== 'eth_call') throw new Error('unexpected ' + method);
  if (call.data === '0x' + sel('CHAIN()')) return CHAIN;
  if (call.data === '0x' + sel('TAC_ASSET()')) return w32(ASSET);
  throw new Error('unexpected call ' + call.data);
};
const cfg = { blocks: '0x' + 'bb'.repeat(20), leader: 'https://leader.test' };
const client = (storage, L, system) => makeChainClient({ cfg, rpcCall, priv: PRIV, system, storage, fetchImpl: L.fetchImpl, memoWorkers: null });

let key = null;
try { key = loadBtcPoolKey({ network: 'mainnet' }); } catch (e) { console.log('skip - no pinned key here:', e.message); }
const real = key && makeHalo2System({ vk: key.vk, params: key.params, wasm: key.wasm, pinnedVkHash: key.vkHash, worker: null });
let proved = 0;
const system = () => ({ prove: async (...a) => { proved++; return real.prove(...a); }, ready: async () => {} });

{
  // a fresh device: the first scan reads every note from the first, so it has the spent ones too
  const S = store(), L = leader(), c = client(S, L, system);
  await c.scan();
  const plan = await c.govPlan({ snapshot: snapshot() });
  ok(plan.eligible === 3, 'at the snapshot three notes count: made by then (not the one made after) and not spent by then (the one spent before it is out)');
  ok(plan.worthUnits === 130n * TAC, 'together 130 TAC (60 + 50 + the 20 TAC one, spent since the snapshot but counted as it stood)');
  ok(plan.proofs.map((p) => `${p.tier / TAC}x${p.notes}`).join() === '100x2,10x1' && plan.weight === 110n * TAC, 'a ballot of two proofs: the two largest at 100, the third at 10');
  ok(plan.usedNotes === 3 && plan.leftUnits === 0n && !plan.needsRescan, 'all three are used, none left out, and no history is missing');
  ok(plan.nullifiers.length === 3 && plan.nullifiers.includes(nfOf(A1, 2)) && plan.nullifiers.includes(nfOf(A5, 3)) && !plan.nullifiers.includes(nfOf(A4, 1)), 'its nullifiers are those of the counted notes only');
  ok(JSON.stringify(plan, (_, v) => (typeof v === 'bigint' ? String(v) : v)).indexOf(hx(A1.s).slice(2)) < 0, 'the plan holds none of a note\'s secret');
  const capped = await c.govPlan({ snapshot: snapshot(), maxTier: 10n * TAC, sync: false });
  ok(capped.proofs.length === 1 && capped.proofs[0].tier === 10n * TAC && capped.weight === 10n * TAC, 'capped at 10 TAC it is one proof at 10');
  const empty = await c.govPlan({ snapshot: snapshot({ leaves: 1, nullifiers: 0 }) });
  ok(empty.eligible === 0 && empty.weight === 0n && empty.proofs.length === 0, 'a snapshot from before any of these notes counts none');
  const lagging = await c.govPlan({ snapshot: snapshot({ nullifiers: 99 }) }).then(() => null, (e) => e);
  ok(lagging && lagging.code === 'gov-leader-behind', 'a leader that has fewer nullifiers than the snapshot did is not guessed at');
  const wrongChain = await c.govPlan({ snapshot: snapshot({ chain: w32(8) }) }).then(() => null, (e) => e);
  ok(wrongChain && wrongChain.code === 'gov-snapshot' && /another chain/.test(wrongChain.message), 'a snapshot for another chain is refused');
  const wrongAsset = await c.govPlan({ snapshot: snapshot({ asset: '10' }) }).then(() => null, (e) => e);
  ok(wrongAsset && /another asset/.test(wrongAsset.message), 'and one for another asset');
  const saved = JSON.parse([...S.m].find(([k]) => k.startsWith('tacit-chain-notes-v1:'))[1]);
  ok(saved.hist === true && saved.spent.length === 2 && saved.notes.length === 3, 'the notes kept hold the spent ones and that the history is whole');

  // a device whose notes were kept before spent ones were: the unspent notes only, no `hist`
  const old = new Map(S.m);
  const nk = [...old.keys()].find((k) => k.startsWith('tacit-chain-notes-v1:'));
  old.set(nk, JSON.stringify({ next: saved.next, notes: saved.notes }));
  const S2 = store(); for (const [k, v] of old) S2.m.set(k, v);
  const c2 = client(S2, L, system);
  const before = await c2.govPlan({ snapshot: snapshot(), rescan: false });
  ok(before.needsRescan && before.eligible === 2 && before.weight === 110n * TAC - 10n * TAC, 'an older device without the history sees two notes and says its history is missing');
  const reads = L.calls.notes.length;
  const after = await c2.govPlan({ snapshot: snapshot() });
  ok(!after.needsRescan && after.eligible === 3 && L.calls.notes.length > reads, 'reading the history once finds the note spent since (a pass over the notes from the first)');
  const saved2 = JSON.parse(S2.m.get(nk));
  ok(saved2.hist === true && saved2.spent.length === 2, 'and keeps it, so it is read once');
}

// ── 3. the vote proof ──
// (one real proof is 20-50 s of single-thread wasm: the push gate on a shared runner skips it unless GOV_CHAIN_PROVE=1; the API's verifier and the proofs it
// takes are held by tests/governance-chain.test.mjs from a fixture, and the body bytes by tests/gov-chain-parity.test.mjs)
if (!real || (process.env.CI && process.env.GOV_CHAIN_PROVE !== '1')) console.log('skip - the proof needs the pinned prover, and a machine that is not a shared runner');
else {
  const S = store(), L = leader(), c = client(S, L, system);
  await c.scan();
  const id = 'cd'.repeat(32), issued = Math.floor(Date.now() / 1000);

  // before any proof: a tree that is not the snapshot's, or a snapshot that is not this chain's, is refused
  proved = 0;
  const wrongRoot = await c.voteProofs({ proposalId: id, choice: 1, issued, snapshot: snapshot({ note_root: w32(123456) }) }).then(() => null, (e) => e);
  ok(wrongRoot && /do not make the chain’s root/.test(wrongRoot.message) && proved === 0, 'a root the leader\'s notes do not make is refused before proving');
  const none = await c.voteProofs({ proposalId: id, choice: 1, issued, snapshot: snapshot({ leaves: 1, nullifiers: 0 }) }).then(() => null, (e) => e);
  ok(none && none.code === 'gov-none' && proved === 0, 'no counted note: nothing is proved');
  const stale = await c.voteProofs({ proposalId: id, choice: 1, issued: issued - 9 * 60, snapshot: snapshot() }).then(() => null, (e) => e);
  ok(stale && stale.code === 'gov-stale' && proved === 0, 'a ballot time more than eight minutes old is refused before any proof (the API takes ten)');
  const badId = await c.voteProofs({ proposalId: 'zz', choice: 1, issued, snapshot: snapshot() }).then(() => null, (e) => e);
  ok(badId && proved === 0, 'a proposal id that is not 32 bytes is refused');
  const w = makeChainWallet({ poseidon, prover: { prove: async () => { proved++; throw new Error('should not prove'); } }, chain: CHAIN, asset: ASSET });
  const short = treeOf(5);
  const wrongTree = await w.voteSpend(me, { inputs: [{ index: 2, value: 60n * TAC, s: A1.s, leaf: A1.leaf }], tree: short, root: ROOT, exitShares: 10n * TAC, body: voteBodyBytes({ chain: CHAIN, id, choice: 1, issued, exitShares: 10n * TAC }) }).then(() => null, (e) => e);
  ok(wrongTree && /not the snapshot/.test(wrongTree.message) && proved === 0, 'a spend built on any other tree than the snapshot\'s is refused');
  const tooMuch = await w.voteSpend(me, { inputs: [{ index: 2, value: 60n * TAC, s: A1.s, leaf: A1.leaf }], tree: treeOf(6), root: ROOT, exitShares: 61n * TAC, body: new Uint8Array(1) }).then(() => null, (e) => e);
  ok(tooMuch && /less than that tier/.test(tooMuch.message), 'a tier above what the notes hold is refused');
  const twice = await w.voteSpend(me, { inputs: [{ index: 2, value: 60n * TAC, s: A1.s, leaf: A1.leaf }, { index: 2, value: 60n * TAC, s: A1.s, leaf: A1.leaf }], tree: treeOf(6), root: ROOT, exitShares: 10n * TAC, body: new Uint8Array(1) }).then(() => null, (e) => e);
  ok(twice && /one note twice/.test(twice.message), 'one note twice in a proof is refused');
  const wrongKey = await w.voteSpend(gen.keys(chainSeed(new Uint8Array(32).fill(0x22))), { inputs: [{ index: 2, value: 60n * TAC, s: A1.s, leaf: A1.leaf }], tree: treeOf(6), root: ROOT, exitShares: 10n * TAC, body: new Uint8Array(1) }).then(() => null, (e) => e);
  ok(wrongKey && /not this wallet/.test(wrongKey.message) && proved === 0, 'a note under other keys is refused');

  // one real proof: the two largest notes, capped at 100 TAC
  const t1 = Date.now();
  const progress = [];
  const out = await Promise.race([
    c.voteProofs({ proposalId: id, choice: 1, issued, snapshot: snapshot(), maxTier: 100n * TAC, onProgress: (p) => progress.push(`${p.proof}/${p.of}:${p.phase}`) }),
    new Promise((_, no) => setTimeout(() => no(new Error('the proof took over 240 s')), 240e3)),
  ]);
  console.log(`      one vote proof, ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  ok(out.length === 1 && out[0].tier === String(100n * TAC) && proved === 1, 'a ballot capped at 100 TAC is one proof');
  ok(progress[0] === '1/1:start' && progress.includes('1/1:proving'), 'progress is reported per proof');
  const p = out[0], pub = p.publics.map(BigInt), wire = Uint8Array.from(Buffer.from(p.proof.slice(2), 'hex'));
  ok(p.publics.length === 12 && wire.length === 2080, 'twelve publics and a 2,080-byte proof');
  ok(await real.verify(p.publics, wire) === true, 'the pinned key verifies it');
  const exitShares = needShares(100n * TAC, { pool: 0n, shares: 0n });
  ok(p.exit.v === String(exitShares), 'the exit opens to the shares worth the tier');
  ok(pub[0] === treeOf(SNAP_LEAVES).root, 'public 0 is the snapshot\'s note root');
  ok(pub[1] === bodyHash(voteBodyBytes({ chain: CHAIN, id, choice: 1, issued, exitShares })), 'public 1 is the vote body\'s hash: this proposal, this choice, this time');
  ok(pub[2] === ASSET, 'public 2 is the chain\'s asset');
  ok(new Set([pub[3], pub[4]]).size === 2 && [pub[3], pub[4]].map(w32).sort().join() === [nfOf(A1, 2), nfOf(A2, 5)].sort().join(), 'publics 3 and 4 are the two notes\' real nullifiers');
  ok(pub[5] !== 0n && pub[6] === 0n && pub[7] === 0n, 'one change leaf, no other output');
  const C = pedersenBJJ(BigInt(p.exit.v), BigInt(p.exit.r));
  ok(pub[8] === C[0] && pub[9] === C[1], 'the exit commitment opens to what the proof sends');
  ok(pub[10] === BJJ_IDENTITY[0] && pub[11] === BJJ_IDENTITY[1], 'no deposit');
  const flip = (i) => p.publics.map((x, j) => (j === i ? String(BigInt(x) + 1n) : x));
  ok(await real.verify(flip(1), wire) === false && await real.verify(flip(0), wire) === false && await real.verify(flip(8), wire) === false, 'the proof fails under another body, root or exit');
  const body = JSON.stringify(p);
  ok(!body.includes(hx(A1.s).slice(2)) && !body.includes(hx(PRIV).slice(2)) && Object.keys(p).sort().join() === 'exit,proof,publics,tier', 'what is sent holds the proof, publics, tier and exit opening, and no key or note secret');

  // the same proof through the API's own checks (worker/src/gov-chain.js): what the page makes, the API takes, and counts at the tier
  const m = new Map([['gov:cs:mainnet:25000000', JSON.stringify(snapshot({ pool: '0', shares: '0' }))]]);
  const env = { REGISTRY_KV: { get: async (k, t) => { const v = m.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; }, put: async (k, v) => { m.set(k, String(v)); } } };
  for (const nf of nullifiers.slice(0, SNAP_NF)) m.set(`gov:cn:mainnet:${nf}`, '1700');          // spent by the snapshot (height 1700)
  m.set(`gov:cn:mainnet:${nullifiers[4]}`, '1701');                                              // spent one block after it
  const api = buildGovChain({
    tiers: GOV_TIERS, blocks: '0x00000000000a9147ffd8d41d152d730ca5f84e6c', from: 1, landedTopic: '0x', keccak256: keccak_256,
    rpc: async () => { throw new Error('index not used'); }, ethCallAt: async () => null, ethCall: async () => null,
    verify: async (_e, a) => real.verify(a.publics, a.proof), now: () => issued,
  });
  const v = await api.verifyBallot(env, 'mainnet', { id, network: 'mainnet', eth_snapshot_block: 25_000_000 }, id, { choice: 1, issued, proofs: out });
  ok(v.ok === true && v.weight === 100n * TAC && v.nfs.length === 2, `the API accepts the page's own proof and counts it at its tier${v.ok ? '' : ': ' + v.reason}`);
  const other = await api.verifyBallot(env, 'mainnet', { id, network: 'mainnet', eth_snapshot_block: 25_000_000 }, id, { choice: 0, issued, proofs: out });
  ok(other.ok === false && /not made for this proposal, choice and time/.test(other.reason), 'and refuses it for another choice');
}

console.log(`\n${n} checks passed in ${((Date.now() - T0) / 1000).toFixed(0)} s`);
// the prover's wasm keeps the process open for minutes after the last check
process.exit(0);
