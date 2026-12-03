// Opening a governance proposal with TAC held on the Tacit chain counted toward the floor (GET /governance/propose-snapshot, `chain_weight` on
// POST /governance/proposals). The server's rules run with a stand-in proof checker; then ONE real run: the page's own planner and prover, its own
// signed text and binding, a real Ethereum signature, and the server with the real verifier and the pinned key. Ethereum and Bitcoin reads are
// stand-ins. The synthetic chain is the one tests/gov-chain-wallet.test.mjs uses.
//   node tests/gov-chain-open.test.mjs
import assert from 'node:assert';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { hexToBytes, bytesToHex, concatBytes } from '@noble/hashes/utils';
import { makeChainClient, chainSeed, GOV_TIERS, sharesWorth } from '../dapp/tacit-chain-client.js';
import { makeChainWallet, needShares, proposeBodyBytes, voteBodyBytes, PROPOSE_BODY_DOMAIN, VOTE_BODY_DOMAIN } from '../dapp/tacit-chain-wallet.js';
import { bodyHash, pedersenBJJ, BJJ_IDENTITY } from '../dapp/btc-pool-zk.js';
import { makeHalo2System } from '../dapp/btc-pool-halo2-prover.js';
import { loadBtcPoolKey } from '../worker-relay/src/lib/btc-pool-verify.js';
import { poseidon2, poseidon3, poseidon4, poseidon5 } from '../dapp/vendor/tacit-poseidon.min.js';
import { govChainProposeBodyBytes, govChainBodyBytes, govChainProposeId, GOV_CHAIN_PROPOSE_DOMAIN } from '../worker/src/gov-chain.js';
import { buildGovernance, govEthProposeMessage } from '../worker/src/governance.js';
import { proposeMessage, proposeBindId } from '../dapp/govern/message.js';

const PO = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5 };
const poseidon = (x) => PO[x.length](x);
const w32 = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
const hx = (b) => '0x' + Buffer.from(b).toString('hex');
const enc = (s) => new TextEncoder().encode(s);
let n = 0;
const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };
const TAC = 10n ** 8n, E18 = 10n ** 18n, NET = 'mainnet';
const T0 = Date.now();

// ── the synthetic chain behind a stand-in leader ──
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


// ── the server, with the Ethereum and Bitcoin reads stood in ──
const TOKEN = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
const BLOCKS = '0x00000000000a9147ffd8d41d152d730ca5f84e6c';
const ETH_B = 25_000_000, TIP = 978_700;
const priv = sha256(enc('gov-chain-open-proposer'));
const me20 = '0x' + bytesToHex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(12));
const friend = '0x' + '77'.repeat(20);
const sign = async (msg) => {
  const m = enc(msg);
  const s = await secp.signAsync(keccak_256(concatBytes(enc(`\x19Ethereum Signed Message:\n${m.length}`), m)), priv);
  return '0x' + s.toCompactHex() + (27 + s.recovery).toString(16);
};
function kv() {
  const m = new Map();
  return {
    _m: m,
    async get(k, t) { const v = m.get(k); if (v === undefined) return null; return t === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : String(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix, limit } = {}) { return { keys: [...m.keys()].filter((k) => !prefix || k.startsWith(prefix)).slice(0, limit || 1000).map((name) => ({ name })), list_complete: true }; },
  };
}
function rig({ verify = async () => true, held = 1304n * TAC / 100n, handed = 2813n * TAC / 100n, enabled = true, snap = snapshot({ eth_block: ETH_B }) } = {}) {
  const state = { tip: TIP, verifies: 0 };
  const env = { REGISTRY_KV: kv(), UPLOAD_KV: kv(), PINATA_JWT: 'x', DAILY_LIMIT: '1000', GOV_TAC_ERC20_MAINNET: TOKEN };
  env.REGISTRY_KV._m.set(`gov:cs:${NET}:${ETH_B}`, JSON.stringify(snap));
  for (const nf of nullifiers.slice(0, SNAP_NF)) env.REGISTRY_KV._m.set(`gov:cn:${NET}:${nf}`, '1700');
  env.REGISTRY_KV._m.set(`gov:cn:${NET}:${nullifiers[4]}`, '1701');
  if (handed > 0n) {
    env.REGISTRY_KV._m.set(`gov:d:${NET}:${friend}`, JSON.stringify({ history: [{ to: me20, rights: 'all', at: 1, issued: 1 }] }));
    env.REGISTRY_KV._m.set(`gov:dr:${NET}:${me20}:${friend}`, '1');
  }
  const bal = (data) => { const who = '0x' + data.slice(-40); return w32(((who === me20 ? held : who === friend ? handed : 0n)) * 10n ** 10n); };
  const pinned = [];
  const gov = buildGovernance({
    jsonResponse: (obj, status = 200) => ({ status, body: obj }),
    safeInt: (v, fb) => { const x = parseInt(v, 10); return Number.isFinite(x) ? x : fb; },
    secp, PEDERSEN_H: null, PEDERSEN_ZERO: null, verifySchnorr: () => false,
    decodeCeremonyEligibilityEnvelope: () => ({ ok: false, reason: 'not used' }), bpRangeAggVerify: () => false,
    commitmentForUtxo: async () => { throw new Error('not used'); }, verifyTacAncestry: async () => ({ ok: false }),
    apiJson: async (_e, path) => { const h = Number(path.split('/').pop()); return [{ height: h, timestamp: 2_000_000_000 }]; },
    chainOutspendProbe: async () => ({ spent: false }), fetchTipHeight: async () => state.tip, hash160: () => new Uint8Array(20),
    ethCall: async (_n, _to, data) => bal(data), keccak256: keccak_256,
    ethBlockNumber: async () => ETH_B + 12,
    ethRpc: async (_n, _m, [tag]) => ({ timestamp: '0x' + (1_999_000_000 + (parseInt(tag, 16) - ETH_B)).toString(16) }),
    ethCallAt: async (_e, _n, _to, data, tag) => (tag === '0x' + ETH_B.toString(16) ? bal(data) : null),
    pinFileToIpfs: async (_e, bytes) => { pinned.push(JSON.parse(new TextDecoder().decode(bytes))); return { cid: 'bafyfake' }; },
    filebaseConfigured: () => true, CANONICAL_TAC_ASSET_ID_HEX: '00'.repeat(32),
    chainLane: {
      blocks: BLOCKS, from: 90, landedTopic: '0x' + 'ab'.repeat(32), rpc: async () => { throw new Error('index not used'); }, ethCallAt: async () => null,
      ethCall: async (_n, _to, data) => (data.slice(0, 10) === '0x' + sel('CHAIN()') ? CHAIN : w32(ASSET)),
      verify: async (_e, a) => { state.verifies++; return verify(_e, a); }, verifyReady: () => enabled,
    },
  });
  const call = (method, path, body) => gov.handle({ method, headers: { get: () => null }, json: async () => body }, env, new URL('https://w' + path), NET, {});
  return { env, gov, state, pinned, call };
}
const content = (over = {}) => ({ network: NET, title: 'Chain open probe', body: 'words', choices: ['Yes', 'No', 'Abstain'], category: 'general', voting_ends_at: Math.floor(Date.now() / 1000) + 86400, quorum: '0', exec_target: '', exec_note: '', ...over });
// a weight proof as the server's cheap rules want it (the stand-in checker takes any bytes)
function fake({ bind, issued, tier, nfs = [nfOf(A1, 2), nfOf(A2, 5)], body = govChainProposeBodyBytes }) {
  const v = needShares(tier, { pool: 0n, shares: 0n }), r = 12345n, C = pedersenBJJ(v, r);
  const publics = [BigInt(ROOT), bodyHash(body({ chain: CHAIN, id: bind, choice: 0, issued, exitShares: v })), ASSET, BigInt(nfs[0]), BigInt(nfs[1] || 0), 5n, 0n, 0n, C[0], C[1], BJJ_IDENTITY[0], BJJ_IDENTITY[1]].map(String);
  return { tier: String(tier), proof: '00'.repeat(2080), publics, exit: { v: String(v), r: String(r) } };
}
async function open(r, { c = content(), tier = 100n * TAC, snapshotOver = {}, bindOver = {}, proofOver = {}, weight = true } = {}) {
  const s = (await r.call('GET', '/governance/propose-snapshot')).body;
  const issued = Math.floor(Date.now() / 1000);
  const message = govEthProposeMessage(c);
  const bind = govChainProposeId({ message, proposer: me20, snapshotHeight: s.snapshot_height, ethBlock: s.eth_snapshot_block, ...bindOver });
  const chain_weight = { snapshot_height: s.snapshot_height, eth_snapshot_block: s.eth_snapshot_block, issued, proofs: [fake({ bind, issued, tier, ...proofOver })], ...snapshotOver };
  return r.call('POST', '/governance/proposals', { ...c, kind: 'public', eth_sig: await sign(message), ...(weight ? { chain_weight } : {}) });
}
const refused = (res, status, match, what) => ok(res.status === status && match.test(res.body.error || ''), `${what} (${res.status} ${res.body.error || ''})`);

// ── 1. the pure parts ──
{
  ok(hx(PROPOSE_BODY_DOMAIN) === hx(GOV_CHAIN_PROPOSE_DOMAIN) && hx(PROPOSE_BODY_DOMAIN) !== hx(VOTE_BODY_DOMAIN), 'opening has its own domain, the same in the page and the API');
  const o = { chain: '0x' + '11'.repeat(32), id: '22'.repeat(32), issued: 1795973661, exitShares: 9876543210n };
  ok(hx(proposeBodyBytes(o)) === hx(govChainProposeBodyBytes(o)), 'the opening body is the same bytes in the page and the API');
  ok(hx(proposeBodyBytes(o)) !== hx(voteBodyBytes({ ...o, choice: 0 })) && hx(govChainProposeBodyBytes(o)) !== hx(govChainBodyBytes({ ...o, choice: 0 })), 'and is never the body of a vote');
  const c = content(), pm = await proposeMessage(c);
  ok(pm === govEthProposeMessage(c), 'the page and the API sign the same proposal text');
  const bind = { message: pm, proposer: '0xAbCd' + '11'.repeat(18), snapshotHeight: TIP, ethBlock: ETH_B };
  ok(await proposeBindId(bind) === govChainProposeId(bind), 'and bind a proof to the same 32 bytes');
  ok(govChainProposeId(bind) !== govChainProposeId({ ...bind, snapshotHeight: TIP + 1 }) && govChainProposeId(bind) !== govChainProposeId({ ...bind, proposer: friend }), 'which change with the snapshot and the address');
}

// ── 2. the server's rules ──
{
  const r = rig();
  const s = await r.call('GET', '/governance/propose-snapshot');
  ok(s.status === 200 && s.body.snapshot_height === TIP && s.body.eth_snapshot_block === ETH_B && s.body.snapshot.note_root === ROOT && s.body.floor === String(100n * TAC), 'the snapshot to prove against: the tip, its Ethereum block, the chain there, the floor');
  ok((await r.call('GET', '/governance/proposals')).body.chain_open === true, 'the list says chain TAC counts toward opening');
  const c = content();
  const without = await open(r, { c, weight: false });
  refused(without, 403, /needs 100 TAC held at the snapshot/, '13.04 held and 28.13 handed over is short without chain TAC');
  const done = await open(r, { c });
  ok(done.status === 200, `with a chain tier of 100 it opens (${done.body.error || 'ok'})`);
  const stored = r.env.REGISTRY_KV._m.get(`gov:p:${NET}:${done.body.id}`), p = JSON.parse(stored);
  ok(p.proposer_pubkey === me20 && p.proposer_chain_tier === String(100n * TAC) && p.snapshot_height === TIP && p.eth_snapshot_block === ETH_B, 'the Ethereum address is the proposer, the tier is recorded, the snapshots are the ones proven against');
  const everything = stored + JSON.stringify(r.pinned) + JSON.stringify(done.body);
  ok(!everything.includes(nfOf(A1, 2).slice(2)) && !everything.includes(nfOf(A2, 5).slice(2)) && r.pinned[0].proposer_chain_tier === String(100n * TAC), 'no nullifier is stored, pinned or sent back');
}
{
  const r = rig({ handed: 0n, held: 90n * TAC });
  const low = await open(r, { tier: 1n * TAC });
  refused(low, 403, /needs 100 TAC/, '90 held plus a chain tier of 1 is still short');
  ok((await open(r, { tier: 10n * TAC })).status === 200, '90 held plus a chain tier of 10 reaches the floor');
}
{
  const r = rig({ held: 150n * TAC });
  const res = await open(r);
  const p = JSON.parse(r.env.REGISTRY_KV._m.get(`gov:p:${NET}:${res.body.id}`));
  ok(res.status === 200 && r.state.verifies === 0 && !('proposer_chain_tier' in p) && !('proposer_chain_tier' in r.pinned[0]), 'a wallet over the floor needs no proof: none is checked or recorded');
}
{
  const r = rig();
  refused(await open(r, { bindOver: { proposer: friend } }), 403, /not made for this proposal, address, snapshot and time/, 'a proof made for another address is refused');
  refused(await open(r, { bindOver: { message: govEthProposeMessage(content({ title: 'another' })) } }), 403, /not made for this proposal/, 'and one made for another proposal');
  refused(await open(r, { proofOver: { body: govChainBodyBytes } }), 403, /not made for this proposal/, 'and a vote proof, which has the vote domain');
  ok(r.state.verifies === 0, 'none of them reaches the proof check');
  refused(await open(r, { snapshotOver: { eth_snapshot_block: ETH_B - 1 } }), 409, /snapshot went stale/, 'a snapshot the API did not hand out is refused');
  refused(await open(r, { snapshotOver: { issued: Math.floor(Date.now() / 1000) - 700 } }), 400, /too far from now/, 'so is an old time');
  refused(await open(r, { proofOver: { nfs: [w32(900001)] } }), 403, /spent by the snapshot, so it does not count/, 'and a note spent by the snapshot');
  refused(await open(rig({ verify: async () => false })), 403, /does not verify/, 'a proof that does not verify opens nothing');
  refused(await open(rig({ verify: async () => null })), 501, /not enabled/, 'nor does a host with no verifier');
}
{
  // a snapshot ages by Bitcoin blocks
  const r = rig();
  const c = content();
  const s = (await r.call('GET', '/governance/propose-snapshot')).body;
  const send = async () => {
    const issued = Math.floor(Date.now() / 1000), message = govEthProposeMessage(c);
    const bind = govChainProposeId({ message, proposer: me20, snapshotHeight: s.snapshot_height, ethBlock: s.eth_snapshot_block });
    return r.call('POST', '/governance/proposals', { ...c, kind: 'public', eth_sig: await sign(message), chain_weight: { snapshot_height: s.snapshot_height, eth_snapshot_block: s.eth_snapshot_block, issued, proofs: [fake({ bind, issued, tier: 100n * TAC })] } });
  };
  r.state.tip = TIP + 3;
  refused(await send(), 409, /snapshot went stale/, 'three blocks later the snapshot is too old');
  r.state.tip = TIP - 1;
  refused(await send(), 409, /snapshot went stale/, 'and one above the tip is not taken');
  r.state.tip = TIP + 2;
  const res = await send();
  ok(res.status === 200 && res.body.proposal.snapshot_height === TIP, 'two blocks later it still counts, at the height it was handed out for');
}
{
  const r = rig({ enabled: false });
  refused(await r.call('GET', '/governance/propose-snapshot'), 501, /cannot count here/, 'where the host cannot verify there is no snapshot');
  ok((await r.call('GET', '/governance/proposals')).body.chain_open === false, 'and the list says so');
  const c = content();
  refused(await r.call('POST', '/governance/proposals', { ...c, kind: 'public', eth_sig: await sign(govEthProposeMessage(c)), chain_weight: { snapshot_height: TIP, eth_snapshot_block: ETH_B, issued: 1, proofs: [] } }), 501, /cannot count here/, 'and chain weight is refused');
  const over = rig({ enabled: false, held: 150n * TAC });
  ok((await open2(over)).status === 200, 'opening without chain TAC is as before');
}
async function open2(r) { const c = content(); return r.call('POST', '/governance/proposals', { ...c, kind: 'public', eth_sig: await sign(govEthProposeMessage(c)) }); }

// ── 3. the page's planner: show the least that covers what is missing ──
{
  const S = store(), L = leader(), c = client(S, L, system);
  await c.scan();
  const snap = snapshot({ eth_block: ETH_B });
  const z = await c.openPlan({ snapshot: snap, need: 5883n * TAC / 100n });
  ok(z.enough && z.maxTier === 100n * TAC && z.proofs.length === 1 && z.weight === 100n * TAC, '58.83 short: one proof at 100');
  const small = await c.openPlan({ snapshot: snap, need: 8n * TAC });
  ok(small.enough && small.maxTier === 10n * TAC && small.proofs.length === 1 && small.weight === 10n * TAC, '8 short: one proof at 10, not at what is held');
  const far = await c.openPlan({ snapshot: snap, need: 150n * TAC });
  ok(!far.enough && far.maxTier === null && far.weight === 110n * TAC, '150 short: the notes can show 110, so it says not enough');
}

// ── 4. one real run, page to server ──
if (!real || (process.env.CI && process.env.GOV_CHAIN_PROVE !== '1')) console.log('skip - the proof needs the pinned prover, and a machine that is not a shared runner');
else {
  const r = rig({ verify: async (_e, a) => real.verify(a.publics, a.proof) });
  const S = store(), L = leader(), w = client(S, L, system);
  await w.scan();
  const s = (await r.call('GET', '/governance/propose-snapshot')).body;
  const need = BigInt(s.floor) - (1304n + 2813n) * TAC / 100n;
  const plan = await w.openPlan({ snapshot: s.snapshot, need });
  const c = content(), message = await proposeMessage(c), sig = await sign(message);
  const issued = Math.floor(Date.now() / 1000);
  const bindId = await proposeBindId({ message, proposer: me20, snapshotHeight: s.snapshot_height, ethBlock: s.eth_snapshot_block });
  const t1 = Date.now();
  const proofs = await w.openProofs({ bindId, issued, snapshot: s.snapshot, maxTier: plan.maxTier });
  console.log(`      one opening proof, ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  const res = await r.call('POST', '/governance/proposals', { ...c, kind: 'public', eth_sig: sig, chain_weight: { snapshot_height: s.snapshot_height, eth_snapshot_block: s.eth_snapshot_block, issued, proofs } });
  ok(res.status === 200 && r.state.verifies === 1, `the page's real proof opens the proposal (${res.body.error || 'ok'})`);
  const p = JSON.parse(r.env.REGISTRY_KV._m.get(`gov:p:${NET}:${res.body.id}`));
  ok(p.proposer_pubkey === me20 && p.proposer_chain_tier === String(100n * TAC), 'under the Ethereum address, with the tier recorded');
  const other = rig({ verify: async (_e, a) => real.verify(a.publics, a.proof) });
  const c2 = content({ title: 'a different question' });
  await other.call('GET', '/governance/propose-snapshot');
  refused(await other.call('POST', '/governance/proposals', { ...c2, kind: 'public', eth_sig: await sign(govEthProposeMessage(c2)), chain_weight: { snapshot_height: s.snapshot_height, eth_snapshot_block: s.eth_snapshot_block, issued, proofs } }), 403, /not made for this proposal/, 'the same proof opens no other proposal');
  const flipped = JSON.parse(JSON.stringify(proofs)); const b = hexToBytes(flipped[0].proof.replace(/^0x/, '')); b[100] ^= 1; flipped[0].proof = '0x' + bytesToHex(b);
  const bad = rig({ verify: async (_e, a) => real.verify(a.publics, a.proof) });
  await bad.call('GET', '/governance/propose-snapshot');
  refused(await bad.call('POST', '/governance/proposals', { ...c, kind: 'public', eth_sig: sig, chain_weight: { snapshot_height: s.snapshot_height, eth_snapshot_block: s.eth_snapshot_block, issued, proofs: flipped } }), 403, /does not verify/, 'and with one bit flipped it does not verify');
}

console.log(`\n${n} checks passed in ${((Date.now() - T0) / 1000).toFixed(0)} s`);
// the prover's wasm keeps the process open for minutes after the last check
process.exit(0);
