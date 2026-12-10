// The v2 leader end to end on a local anvil: TacitBlocksV2 with mock tokens, a stub SP1 leg and the hash leg's ZirenBlockVerifier over a stand-in
// for the generated streaming verifier (`begin`, `step`, `verify`), tacit-node-v2 with the `checked` relation (the spend relation's note tree and
// digests, stand-in proofs) and the leader, whose hash-leg prover is the node's native run of the block program and writes the settlement calls
// beside its answer, as the real prover does (`{out}.calls`: `begin` and two steps, the size of the real build's), and whose landing step sends them.
// Wallets (the wallet crate, contracts/starfish/node/examples/test_wallet.rs) deposit in all four assets, send and exit through the node's API, and
// post spends to the forced queue; DAI is capped, so of two deposits past the cap together the leader takes one and a queued one is passed over,
// its deposit staying pending; a block lands through a relay contract whose own calldata carries a misleading land call beside the real one; the
// leader restarts from its archive with a spend waiting; a deposit reclaimed while its block is proven is left out of the landing; the turn
// passing to another leader while a block is proven is found before its hash leg is settled; and governance raises DAI's cap, after which a
// deposit past the old one comes in. After every block the contract's state, note root, height and pools equal the node's, each pool within the
// caps in force, and at the end every exit and tip has been paid.
//   (cd contracts/starfish/node && cargo build --features sham --bins --examples)   (cd contracts/starfish && forge build)
//   node tests/starfish-leader-anvil.mjs        (CARGO_TARGET_DIR, NODE_BIN, WALLET_BIN say where the binaries are; VERBOSE=1 shows the leader)
import assert from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak_256, sha256 } from '../dapp/vendor/tacit-deps.min.js';
import { calldata, calldataOf, returned, decode, encode, landCalldata, topic, eventArgs, decodeLand, hexOf, bytesOf, wordOf, capsOf } from '../starfish-leader/abi.mjs';
import { registrationCalldata, addressFromCalldata, REGISTRY, SCHEME } from '../starfish-leader/registry.mjs';
import { buildMocks, writeCallsFile } from './starfish-stack-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const STARFISH = join(ROOT, 'contracts/starfish');
const TARGET = process.env.CARGO_TARGET_DIR || join(STARFISH, 'node/target');
const NODE_BIN = process.env.NODE_BIN || join(TARGET, 'debug/tacit-node-v2');
const WALLET_BIN = process.env.WALLET_BIN || join(TARGET, 'debug/examples/test_wallet');
for (const f of [NODE_BIN, WALLET_BIN, join(STARFISH, 'out/TacitBlocksV2.sol/TacitBlocksV2.json')]) if (!existsSync(f)) { console.log(`${f} is not built: see the header`); process.exit(1); }

const PORT = 19500 + Math.floor(Math.random() * 400);
const RPC = `http://127.0.0.1:${PORT}`;
const NODE = `127.0.0.1:${PORT + 1000}`;
const ADMIN = 'test-admin-token';
const CHAIN_ID = 31337;
const UNIT = 10n ** 10n;
const DAY = 86_400;
// anvil's well-known accounts (unlocked: the test sends from them by eth_sendTransaction)
const DEPLOYER = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const LEADER = { addr: '0x70997970c51812dc3a010c7d01b50e0d17dc79c8', key: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d' };
const ALICE = { seed: '0x' + '01'.repeat(32), eth: '0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc' };
const BOB = { seed: '0x' + '02'.repeat(32), eth: '0x90f79bf6eb2c4f870365e785982e1f101e93b906' };
const RELAYER = '0x15d34aaf54267db7d7c367839aaf71a00a2c6a65';
const EXIT_A = '0x00000000000000000000000000000000000e0a01', EXIT_B = '0x00000000000000000000000000000000000e0b02';
const ETH = 1, TAC = 2, DAI = 3, WSTETH = 4;
const assetWord = (a) => '0x' + a.toString(16).padStart(64, '0');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const procs = [];
// SIGTERM, so a leader stops the node it started before it exits
process.on('exit', () => procs.forEach((p) => { try { p.kill('SIGTERM'); } catch { /* gone */ } }));

let id = 0;
async function rpc(method, params = []) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message}`), { rpc: j.error });
  return j.result;
}
const hexNum = (n) => '0x' + BigInt(n).toString(16);
async function receipt(hash) {
  for (let i = 0; i < 600; i++) { const r = await rpc('eth_getTransactionReceipt', [hash]); if (r) return r; await sleep(200); }
  throw new Error(`${hash} not mined`);
}
async function tx(from, to, data, value = 0n, gas = 8_000_000) {
  const r = await receipt(await rpc('eth_sendTransaction', [{ from, ...(to ? { to } : {}), data: hexOf(bytesOf(data)), value: hexNum(value), gas: hexNum(gas) }]));
  if (r.status !== '0x1') throw new Error(`a transaction to ${to} reverted (${r.transactionHash})`);
  return r;
}
const ethCall = (to, data) => rpc('eth_call', [{ to, data: hexOf(bytesOf(data)) }, 'latest']);
const artifact = (path) => JSON.parse(readFileSync(path, 'utf8')).bytecode.object;
const deploy = async (code, args = '0x') => (await tx(DEPLOYER, null, hexOf(new Uint8Array([...bytesOf(code), ...bytesOf(args)])), 0n, 25_000_000)).contractAddress.toLowerCase();

// the stand-ins this test needs beyond the project's own, built in a project of their own

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'starfish-leader-'));
  procs.push(spawn('anvil', ['--port', String(PORT), '--chain-id', String(CHAIN_ID), '--block-time', '1', '--silent'], { stdio: 'ignore' }));
  for (let i = 0; i < 60; i++) { try { await rpc('eth_blockNumber'); break; } catch { await sleep(500); } }
  // the ERC-6538 registry and ERC-5564 announcer at their mainnet addresses, with mainnet's code
  const stealth = JSON.parse(readFileSync(join(STARFISH, 'test/fixtures/stealth-contracts.json'), 'utf8'));
  for (const c of [stealth.registry, stealth.announcer]) {
    await rpc('anvil_setCode', [c.address, c.code]);
    assert.equal(hexOf(keccak_256(bytesOf(await rpc('eth_getCode', [c.address, 'latest'])))), c.codehash);
  }
  const mockOut = buildMocks(dir);

  // ──────────────────── the contracts ────────────────────
  const out = (f, c) => join(STARFISH, 'out', f, `${c}.json`);
  const tokens = [await deploy(artifact(out('TacitBlocksV2.t.sol', 'TokenV2'))), await deploy(artifact(out('TacitBlocksV2.t.sol', 'TokenV2'))), await deploy(artifact(out('TacitBlocksV2.t.sol', 'TokenV2')))];
  const [tac, dai, wst] = tokens;
  const shrink = await deploy(artifact(join(mockOut, 'StreamingShrink.json')));
  const relay = await deploy(artifact(join(mockOut, 'Relay.json')));
  const zirenLeg = await deploy(artifact(out('ZirenBlockVerifier.sol', 'ZirenBlockVerifier')), encode(['address'], [shrink]));
  const sp1Leg = await deploy(artifact(out('TacitBlocksV2.t.sol', 'BlockVerifierStub')));
  const turns = await deploy(artifact(out('TacitBlocksV2.t.sol', 'TurnsStub')));
  const hasher = await deploy(artifact(out('TacitV2Hasher.sol', 'TacitV2Hasher')));
  const genesis = (lander, caps) => JSON.parse(execFileSync(NODE_BIN, ['genesis', String(CHAIN_ID), lander, ...(caps ? [caps] : [])], { env: { ...process.env, TACIT_NODE_RELATION: 'checked' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  const g0 = genesis('0x' + '00'.repeat(20));
  // DAI's pool is capped at 6,000 DAI (in base units here; the contract keeps whole value units)
  const max = (2n ** 256n - 1n).toString(), daiCap = (6_000n * 10n ** 18n).toString();
  const ctor = execFileSync('cast', ['abi-encode', 'constructor(address[],address,bytes32,address,uint256,uint256,address,address,address,bytes32,uint256[4],bytes32,address,uint256)',
    `[${zirenLeg},${sp1Leg}]`, DEPLOYER, g0.relation, turns, '600', '600', tac, dai, wst, g0.emptyRoot, `[${max},${max},${daiCap},${max}]`, '0x' + '00'.repeat(32), hasher, '0'], { encoding: 'utf8' }).trim();
  const blocks = await deploy(artifact(out('TacitBlocksV2.sol', 'TacitBlocksV2')), ctor);
  const fromBlock = Number(await rpc('eth_blockNumber'));
  const view = async (name, args = [], to = blocks, contract = 'TacitBlocksV2') => returned(contract, name, await ethCall(to, calldata(contract, name, args)));
  const one = async (...a) => (await view(...a))[0];
  const switchedTac = await one('SWITCHED_TAC');
  let caps = capsOf(await one('caps'));
  assert.deepEqual(caps.slice(2, 3), ['600000000000'], 'the contract keeps its caps in value units');
  assert.equal(await one('state'), genesis(blocks).state, 'the node\'s genesis is the contract\'s (no cap is in the state)');
  assert.equal(await one('CHAIN'), genesis(blocks).chain);
  const setLead = (who) => tx(DEPLOYER, turns, calldataOf('setLead(address)', ['address'], [who]));
  const tokenOf = { [TAC]: tac, [DAI]: dai, [WSTETH]: wst };
  for (const who of [ALICE.eth, BOB.eth]) {
    for (const t of tokens) {
      await tx(DEPLOYER, t, calldataOf('mint(address,uint256)', ['address', 'uint256'], [who, 10n ** 24n]));
      await tx(who, t, calldataOf('approve(address,uint256)', ['address', 'uint256'], [blocks, 2n ** 255n]));
    }
  }
  const balanceOf = async (t, who) => decode(['uint256'], bytesOf(await ethCall(t, calldataOf('balanceOf(address)', ['address'], [who]))))[0];
  await setLead(DEPLOYER);

  // ──────────────────── the leader ────────────────────
  const archive = join(dir, 'archive'), slow = join(dir, 'slow'), dead = join(dir, 'dead');
  // the hash leg's settlement calls, written beside the prover's answer as the real prover writes them (starfish-stack-lib.mjs)
  const callsFile = writeCallsFile(dir, ROOT);
  const leaderEnv = {
    ...process.env, RPC_URL: RPC, TRACE_URL: RPC, BLOCKS: blocks, FROM_BLOCK: String(fromBlock), LEADER_KEY: LEADER.key, NODE_BIN, NODE_ADDR: NODE,
    TACIT_NODE_ADMIN: ADMIN, TACIT_NODE_RELATION: 'checked', TACIT_NODE_MEMPOOL: join(dir, 'mempool.json'),
    PROVER_ZIREN: `if [ -f ${dead} ]; then exit 1; fi; if [ -f ${slow} ]; then sleep 25; fi; ${NODE_BIN} native {input} {out} && node ${callsFile} {out}`, PROVER_SP1: 'stub', ZIREN_LAND: 'builtin',
    MIN_SPENDS: '1', MAX_WAIT_SECS: '0', BATCH_GWEI: '1000', POLL_SECS: '1', FORCED_SOFT_SECS: '0', ARCHIVE_DIR: archive, RECLAIM_MARGIN_SECS: '10', LAND_SLACK_SECS: '5',
    FEE_REFRESH_SECS: '2', EXIT_REST_SECS: '3', PRICE_TAC: '30000', PRICE_DAI: '3000', PRICE_WSTETH: '0.83',
  };
  const said = [];
  let leader;
  const startLeader = () => {
    leader = spawn('node', [join(ROOT, 'starfish-leader/leader.mjs')], { env: leaderEnv, stdio: ['ignore', 'pipe', 'inherit'] });
    procs.push(leader);
    leader.stdout.on('data', (d) => { for (const l of String(d).split('\n').filter(Boolean)) { try { said.push(JSON.parse(l)); } catch { said.push({ raw: l }); } if (process.env.VERBOSE) console.log(l); } });
  };
  const logged = (pred) => said.find(pred);
  const waitFor = async (what, pred, secs = 120) => {
    for (let i = 0; i < secs * 4; i++) { const v = await pred(); if (v) return v; await sleep(250); }
    throw new Error(`waited for ${what}; the leader said:\n${said.slice(-12).map((x) => JSON.stringify(x)).join('\n')}`);
  };
  startLeader();
  await waitFor('the node', async () => fetch(`http://${NODE}/state`).then(() => true, () => false));
  const api = async (method, path, body, admin = false) => {
    const r = await fetch(`http://${NODE}${path}`, { method, headers: { 'content-type': 'application/json', ...(admin ? { authorization: `Bearer ${ADMIN}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { ok: r.ok, status: r.status, ...(await r.json()) };
  };
  assert.equal((await api('POST', '/build', { time: 1 })).status, 403, 'the leader\'s own routes need its token');

  // the wallet crate, rebuilt from its seed and the node's published blocks on every call
  const wallet = async (who, op, stderr = 'inherit') => {
    const st = await api('GET', '/state');
    const { blocks: published } = await api('GET', '/blocks?from=1&limit=100');
    const input = JSON.stringify({ chainId: CHAIN_ID, lander: blocks, tac, switchedTac, dai, wsteth: wst, seed: who.seed, blocks: published, pools: st.pools, op });
    // its input read from a file rather than a pipe, so the end of it never waits on the writer; bounded, so a wallet that stalls fails the run
    const file = join(dir, 'wallet-in.json');
    writeFileSync(file, input);
    const fd = openSync(file, 'r');
    try {
      return JSON.parse(execFileSync(WALLET_BIN, [], { stdio: [fd, 'pipe', stderr], encoding: 'utf8', timeout: 120_000 }));
    } finally { closeSync(fd); }
  };
  // a call the wallet refuses: why
  const refusal = async (who, op) => {
    try { await wallet(who, op, 'pipe'); } catch (e) { if (e.stderr == null) throw e; return String(e.stderr); }
    assert.fail(`the wallet made ${op.kind}: ${JSON.stringify(op)}`);
  };
  const submit = async (built) => { const r = await api('POST', '/spend', { payload: built.payload }); assert.ok(r.ok, `the node refused a spend: ${r.error}`); return r.id; };
  const depositOnChain = async (who, d) => tx(who.eth, blocks, calldata('TacitBlocksV2', 'deposit', [d.asset, BigInt(d.shares), BigInt(d.amount), d.body, d.refund]), d.asset === assetWord(ETH) ? BigInt(d.amount) * UNIT : 0n);
  const deposit = async (who, asset, amount, tip = 0) => { const b = await wallet(who, { kind: 'deposit', asset, amount, tip, refund: who.eth }); await depositOnChain(who, b.deposit); return b; };
  const height = async () => Number(await one('height'));

  // ──────────────────── addresses: the node's book and the registry ────────────────────
  // a registration as a wallet makes one: the registry's EIP-712 entry for the address's hash, signed by the tacit1 key's Ethereum address
  const regCall = async (sig, types = [], args = [], out = ['uint256']) => decode(out, bytesOf(await ethCall(REGISTRY, calldataOf(sig, types, args))))[0];
  const signRegistration = async (key, hash) => {
    const who = execFileSync('cast', ['wallet', 'address', '--private-key', key], { encoding: 'utf8' }).trim().toLowerCase();
    const nonce = await regCall('nonceOf(address)', ['address'], [who]);
    const typeHash = await regCall('ERC6538REGISTRY_ENTRY_TYPE_HASH()', [], [], ['bytes32']);
    const domain = await regCall('DOMAIN_SEPARATOR()', [], [], ['bytes32']);
    const entry = keccak_256(encode(['bytes32', 'uint256', 'bytes32', 'uint256'], [typeHash, BigInt(SCHEME), hexOf(keccak_256(bytesOf(hash))), nonce]));
    const digest = keccak_256(new Uint8Array([0x19, 0x01, ...bytesOf(domain), ...entry]));
    return { who, sig: execFileSync('cast', ['wallet', 'sign', '--no-hash', hexOf(digest), '--private-key', key], { encoding: 'utf8' }).trim() };
  };
  const stored = async (who) => hexOf(bytesOf(await regCall('stealthMetaAddressOf(address,uint256)', ['address', 'uint256'], [who, BigInt(SCHEME)], ['bytes'])));
  {
    const mine = await wallet(ALICE, { kind: 'address' });
    const whole = 'tacit2:' + mine.address.slice(2), short = 'tacit2:' + mine.short.slice(2);
    assert.equal((await api('POST', '/address', { address: whole })).short, short, 'the node\'s hash of an address is the wallet\'s short form');
    assert.equal((await api('GET', `/address/${short}`)).address, whole);
    // through the node: the leader sends it, the registry keeps the hash and the transaction carries the whole address
    const reg = await signRegistration('0x' + '11'.repeat(32), mine.short);
    assert.equal((await api('POST', '/register', { registrant: reg.who, signature: reg.sig, address: whole })).status, 'waiting');
    const sent = await waitFor('the registration sent', async () => { const s = await api('GET', `/register/${reg.who}`); if (s.status === 'refused') throw new Error(s.error); return s.status === 'sent' && s.tx; }, 60);
    const rc = await receipt(sent);
    assert.equal(rc.status, '0x1');
    assert.equal(rc.from.toLowerCase(), LEADER.addr, 'the leader pays for it');
    assert.equal(await stored(reg.who), mine.short, 'the registry keeps the 32-byte hash');
    const input = (await rpc('eth_getTransactionByHash', [sent])).input;
    assert.equal(addressFromCalldata(input, mine.short), mine.address, 'the whole address is the last 1,254 bytes of its calldata');
    // one the registry would refuse (signed for another hash) is given up on before it is sent
    const bob = await wallet(BOB, { kind: 'address' });
    const before = await rpc('eth_getTransactionCount', [LEADER.addr, 'latest']);
    const forged = await signRegistration('0x' + '22'.repeat(32), '0x' + 'ab'.repeat(32));
    await api('POST', '/register', { registrant: forged.who, signature: forged.sig, address: 'tacit2:' + bob.address.slice(2) });
    const refused = await waitFor('the forged registration refused', async () => { const s = await api('GET', `/register/${forged.who}`); return s.status === 'refused' && s; }, 60);
    assert.equal(await stored(forged.who), '0x');
    assert.equal(await rpc('eth_getTransactionCount', [LEADER.addr, 'latest']), before, 'a refused registration costs the leader nothing');
    // one sent around the node is read back from the registry into the node's book
    const carol = await wallet({ seed: '0x' + '03'.repeat(32) }, { kind: 'address' });
    const carolShort = 'tacit2:' + carol.short.slice(2);
    assert.equal((await api('GET', `/address/${carolShort}`)).status, 404);
    const direct = await signRegistration('0x' + '33'.repeat(32), carol.short);
    await tx(DEPLOYER, REGISTRY, registrationCalldata({ registrant: direct.who, signature: direct.sig, hash: carol.short, address: carol.address }));
    await waitFor('the registry\'s entry in the node\'s book', async () => (await api('GET', `/address/${carolShort}`)).address === 'tacit2:' + carol.address.slice(2), 60);
    console.log(`addresses: the node serves a whole address by the wallet's short form; a registration sent by the leader keeps the hash (gas ${Number(rc.gasUsed)}) and carries the address; a forged one is refused unsent (${refused.error.slice(0, 60)}); one sent elsewhere is read back`);
  }

  // after every block: the contract's state, note root, height and every asset's pool (what it holds for it) are the node's, and the node's record of
  // every block so far is what the block's Landed event says
  const T_LANDED = topic('TacitBlocksV2', 'Landed');
  const inStep = async (h) => {
    const st = await api('GET', '/state');
    assert.equal(st.height, h, `the node is at ${st.height}, the test expects ${h}`);
    assert.equal(await height(), h);
    assert.equal(st.state, await one('state'), `block ${h}: the node's state is the contract's`);
    assert.equal(st.noteRoot, await one('noteRoot'));
    for (let a = ETH; a <= WSTETH; a++) {
      const [pool, shares] = await view('pools', [assetWord(a)]);
      assert.deepEqual([st.pools[a - 1].pool, st.pools[a - 1].shares], [String(pool), String(shares)], `block ${h}: asset ${a}'s pool`);
      assert.equal(await one('inChain', [assetWord(a)]), pool, `block ${h}: what the contract holds for asset ${a}'s notes is its pool`);
      assert.ok(pool <= BigInt(caps[a - 1]) && st.pools[a - 1].cap === caps[a - 1], `block ${h}: asset ${a}'s pool within its cap`);
    }
    const lgs = await rpc('eth_getLogs', [{ address: blocks, topics: [T_LANDED], fromBlock: hexNum(fromBlock), toBlock: 'latest' }]);
    const { blocks: recs } = await api('GET', '/blocks?from=1&limit=100');
    assert.equal(lgs.length, h);
    for (const lg of lgs) {
      const e = eventArgs('TacitBlocksV2', 'Landed', lg), r = recs[Number(e.height) - 1];
      assert.deepEqual([r.state, r.noteRoot], [e.state, e.noteRoot], `block ${e.height}: the node's record is the Landed event's`);
    }
    return st;
  };
  const landsNext = async (h, round) => {
    await waitFor(`block ${h}`, async () => (await height()) >= h && (await api('GET', '/state')).height >= h, 180);
    const st = await inStep(h);
    console.log(`block ${h}: ${round} — landed, node and contract agree (state ${st.state.slice(0, 10)}…)`);
    return st;
  };
  const readyIs = async (n) => waitFor(`${n} spends ready`, async () => (await api('GET', '/mempool')).ready === n);

  // ── block 1: deposits in all four assets; the leader waits while another leads, and builds once no one does ──
  const d = [
    await deposit(ALICE, ETH, 100_000_000, 1_000), await deposit(ALICE, TAC, 100_000_000_000), await deposit(ALICE, DAI, 500_000_000_000),
    await deposit(ALICE, WSTETH, 50_000_000), await deposit(BOB, ETH, 40_000_000), await deposit(BOB, DAI, 10_000_000_000),
  ];
  for (const x of d) await submit(x);
  await readyIs(6);
  await sleep(3_000);
  assert.equal(await height(), 0, 'not its turn: it waits');
  assert.ok(logged((x) => x.waiting === 'not this leader\'s turn' && x.lead === DEPLOYER), 'and says why');
  await setLead('0x' + '00'.repeat(20));
  await landsNext(1, 'six deposits in ETH, TAC, DAI and wstETH, one tipping');
  const one1 = (await api('GET', '/blocks?from=1')).blocks[0];
  assert.equal(one1.deposits.length, 6);
  assert.equal(one1.exits.length, 1, 'the tipping deposit\'s tip is an exit to the leader');
  assert.ok(logged((x) => x.zirenSettled === 1 && x.of === 3) && logged((x) => x.zirenSettled === 3 && x.of === 3), 'the hash leg was settled in its three transactions (begin, two steps) before the landing');
  // the digest the settlement marked is the landed block's own: SHA-256 of its words, as the Landed event carries it
  const landed1 = eventArgs('TacitBlocksV2', 'Landed', (await rpc('eth_getLogs', [{ address: blocks, topics: [T_LANDED], fromBlock: hexNum(fromBlock), toBlock: 'latest' }]))[0]);
  assert.equal(decode(['uint256'], bytesOf(await ethCall(shrink, calldataOf('verified(bytes32)', ['bytes32'], [landed1.words]))))[0], 1n, 'the streaming stand-in holds block 1\'s words as verified');
  await setLead(DEPLOYER);

  // ── block 2: sends and exits, some tipping; the two exits go to one-time addresses with their ERC-5564 announcements (scheme 1, and ERC-8441's
  // post-quantum scheme 3), which the leader sends before it pays each out ──
  const ANN_A = { ephemeralPublicKey: '0x02' + 'a1'.repeat(32), viewTag: '0x5a' };
  const ANN_B = { scheme: 3, ephemeralPublicKey: '0x03' + 'b2'.repeat(32 + 1088), viewTag: '0xb7' };
  for (const [who, op, announce] of [
    [ALICE, { kind: 'send', asset: ETH, toSeed: BOB.seed, value: 30_000_000, tip: 2_000 }],
    [ALICE, { kind: 'send', asset: TAC, toSeed: BOB.seed, value: 10_000_000_000 }],
    [ALICE, { kind: 'exit', asset: DAI, to: EXIT_A, amount: 100_000_000_000 }, ANN_A],
    [BOB, { kind: 'exit', asset: ETH, to: EXIT_B, amount: 10_000_000, tip: 500 }, ANN_B],
  ]) {
    const r = await api('POST', '/spend', { payload: (await wallet(who, op)).payload, ...(announce ? { announce } : {}) });
    assert.ok(r.ok, `the node refused a spend: ${r.error}`);
  }
  // (the leader is held off until all four are ready, so one block takes them all)
  await readyIs(4);
  await setLead(LEADER.addr);
  await landsNext(2, 'two sends and two exits, two tipping');
  assert.equal((await api('GET', '/mempool', undefined, true)).spends.length, 0);

  // ── block 3: the forced queue alone: a send and a deposit's spend, each posted by its owner ──
  await setLead(DEPLOYER);
  const forcedSend = await wallet(BOB, { kind: 'send', asset: TAC, toSeed: ALICE.seed, value: 5_000_000_000 });
  const viaNode = await api('POST', '/forced', { payload: forcedSend.payload });
  assert.equal(viaNode.payload, forcedSend.payload, 'the bytes `force` takes are the wallet\'s');
  const forcedDeposit = await deposit(BOB, WSTETH, 20_000_000);
  await tx(BOB.eth, blocks, calldata('TacitBlocksV2', 'force', [forcedSend.payload]));
  await tx(BOB.eth, blocks, calldata('TacitBlocksV2', 'force', [forcedDeposit.payload]));
  await waitFor('the queue seen', async () => (await api('GET', '/queue')).entries.length === 2);
  await setLead(LEADER.addr);
  await landsNext(3, 'two entries of the forced queue');
  assert.equal(Number(await one('queueDone')), 2, 'both entries taken');

  // ── blocks 4 and 5: DAI's cap. Of two deposits that fit each alone and not together, the leader takes in one; the other's spend is refused with
  // why and its deposit stays pending. Posted to the queue by its refund address, the spend is passed over: the queue moves past it, the deposit stays ──
  await setLead(DEPLOYER);
  const daiA = await deposit(ALICE, DAI, 150_000_000_000, 100);
  const daiB = await deposit(BOB, DAI, 150_000_000_000);
  const idA = await submit(daiA), idB = await submit(daiB);
  await readyIs(2);
  await setLead(LEADER.addr);
  await landsNext(4, 'of two DAI deposits past the cap together, the one tipping');
  assert.equal((await api('GET', `/receipt/${idA}`)).status, 'landed');
  const rB = await api('GET', `/receipt/${idB}`);
  assert.equal(rB.status, 'refused');
  assert.match(rB.error, /past the asset's cap/);
  const keyB = hexOf(keccak_256(new Uint8Array([...bytesOf(daiB.deposit.record), ...new Uint8Array(12), ...bytesOf(daiB.deposit.refund)])));
  assert.equal((await view('pending', [keyB]))[0], BOB.eth, 'its deposit stays pending, the refund address\'s to reclaim');
  await setLead(DEPLOYER);
  await tx(BOB.eth, blocks, calldata('TacitBlocksV2', 'force', [daiB.payload]));
  await waitFor('the queue seen', async () => (await api('GET', '/queue')).entries.length === 1);
  await setLead(LEADER.addr);
  await landsNext(5, 'a queued DAI deposit past the cap, passed over');
  assert.equal(Number(await one('queueDone')), 3, 'the queue moved past it');
  assert.equal((await view('pending', [keyB]))[0], BOB.eth, 'and its deposit is still pending');
  assert.equal(await one('pendingIn', [assetWord(DAI)]), 150_000_000_000n);

  // ── block 6: landed through a relay whose calldata carries a land call with other memos before the real one ──
  await setLead(relay);
  await submit(await wallet(ALICE, { kind: 'send', asset: WSTETH, toSeed: BOB.seed, value: 10_000_000 }));
  await readyIs(1);
  const latest = Number((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
  const built = await api('POST', '/build', { time: latest, feeTo: RELAYER }, true);
  assert.ok(built.ok, built.error);
  const digest = hexOf(sha256(bytesOf(built.publicValues)));
  const packet = '0x' + 'ab'.repeat(64);
  // the relayer settles the hash leg itself: begin, then each step with the state the call before it returned
  const settleCall = async (data) => { const [next] = decode(['bytes'], bytesOf(await rpc('eth_call', [{ from: RELAYER, to: shrink, data: hexOf(data) }, 'latest']))); await tx(RELAYER, shrink, data); return next; };
  let state = await settleCall(calldataOf('begin(bytes,bytes32)', ['bytes', 'bytes32'], [packet, digest]));
  for (const k of [0, 1]) state = await settleCall(calldataOf('step(uint256,bytes,bytes)', ['uint256', 'bytes', 'bytes'], [BigInt(k), state, '0x' + 'cd'.repeat(32)]));
  const real = landCalldata(built.publicValues, ['0x', '0x'], built.lists);
  const decoy = landCalldata(built.publicValues, ['0x', '0x'], { ...built.lists, memos: new Uint8Array(bytesOf(built.lists.memos).length) });
  const relayed = await tx(RELAYER, relay, calldataOf('relay(address,bytes,bytes)', ['address', 'bytes', 'bytes'], [blocks, decoy, real]));
  const sent = await rpc('eth_getTransactionByHash', [relayed.transactionHash]);
  assert.equal(decodeLand(sent.input), null, 'the relay\'s calldata is no land call');
  await landsNext(6, 'landed through a relay, read from the call the contract received');
  const four = (await api('GET', '/blocks?from=6')).blocks[0];
  assert.equal('0x' + four.memos.map((m) => m.slice(2)).join(''), built.lists.memos, 'the node holds the memos the contract checked, not the decoy\'s');
  assert.ok(logged((x) => x.synced === 6 && String(x.through).toLowerCase() === relay), 'the leader followed it from its trace');

  // ── block 7: a spend waits while the leader restarts; the archive rebuilds the node and the spend is admitted again ──
  await setLead(DEPLOYER);
  const waiting = await submit(await wallet(BOB, { kind: 'exit', asset: TAC, to: EXIT_B, amount: 2_000_000_000 }));
  await readyIs(1);
  const stopped = new Promise((r) => leader.on('exit', r));
  leader.kill('SIGTERM');
  await stopped;
  await waitFor('the node to stop', async () => fetch(`http://${NODE}/state`).then(() => false, () => true));
  said.length = 0;
  startLeader();
  await waitFor('the archive replayed', async () => logged((x) => x.replayedFromArchive === 6));
  await waitFor('the waiting spend restored', async () => logged((x) => x.restored?.restored === 1));
  assert.deepEqual((await api('GET', '/mempool', undefined, true)).spends, [waiting]);
  await setLead(LEADER.addr);
  await landsNext(7, 'after a restart from the archive, the spend that waited through it');
  assert.equal((await api('GET', `/receipt/${waiting}`)).status, 'landed');

  // ── block 8: a deposit reclaimed while its block is proven is left out, and nothing the leader sends reverts ──
  const late = await wallet(BOB, { kind: 'deposit', asset: ETH, amount: 5_000_000, refund: BOB.eth });
  await depositOnChain(BOB, late.deposit);
  await waitFor('the deposit seen', async () => (await api('GET', '/deposits')).deposits.some((x) => x.record === late.deposit.record));
  const reclaimAt = (await api('GET', '/deposits')).deposits.find((x) => x.record === late.deposit.record).reclaimAt;
  const nowTs = Number((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
  await rpc('evm_increaseTime', [reclaimAt - nowTs - 60]);
  await rpc('evm_mine');
  writeFileSync(slow, '');
  const send6 = await submit(await wallet(ALICE, { kind: 'send', asset: DAI, toSeed: BOB.seed, value: 1_000_000_000 }));
  const lateId = await submit(late);
  await waitFor('block 8 built with the deposit', async () => logged((x) => x.built === 8 && x.deposits === 1));
  const ts = Number((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
  await rpc('evm_setNextBlockTimestamp', [Math.max(reclaimAt, ts + 1)]);
  await tx(BOB.eth, blocks, calldata('TacitBlocksV2', 'reclaim', [late.deposit.asset, BigInt(late.deposit.shares), BigInt(late.deposit.amount), late.deposit.body, late.deposit.refund]));
  rmSync(slow);
  await landsNext(8, 'a deposit reclaimed while the block was proven, left out of its landing');
  assert.ok(logged((x) => x.depositGone === 1 && x.height === 8), 'the leader found it gone before landing');
  const six = (await api('GET', '/blocks?from=8')).blocks[0];
  assert.equal(six.deposits.length, 0, 'the block landed without it');
  assert.equal((await api('GET', `/receipt/${send6}`)).status, 'landed');
  const r6 = await api('GET', `/receipt/${lateId}`);
  assert.equal(r6.status, 'refused');
  assert.match(r6.error, /no longer pending/);
  assert.equal(await one('pendingIn', [assetWord(ETH)]), 0n, 'the reclaimed deposit is not counted');
  assert.ok(logged((x) => x.zirenSettled === 1 && x.of === 3), 'every landing\'s hash leg was settled in its transactions first');

  // ── block 9: the turn passes to another leader while the block is proven; the leader finds it before paying for the hash leg's settlement, and
  // builds again once its turn is back ──
  writeFileSync(slow, '');
  const settled = said.filter((x) => x.zirenSettled).length;
  await submit(await wallet(ALICE, { kind: 'send', asset: ETH, toSeed: BOB.seed, value: 1_000_000 }));
  await waitFor('block 9 built', async () => logged((x) => x.built === 9));
  await setLead(DEPLOYER);
  await waitFor('the turn found passed', async () => logged((x) => x.stale === 9 && /another leader's turn/.test(x.waiting || '')));
  assert.equal(said.filter((x) => x.zirenSettled).length, settled, 'nothing was paid for the hash leg of a block `land` would refuse');
  rmSync(slow);
  await setLead(LEADER.addr);
  await landsNext(9, 'built again once its turn was back, the turn having passed while it was proven');
  assert.ok(said.filter((x) => x.zirenSettled).length > settled, 'and its hash leg settled then');
  const started = logged((x) => x.leader && x.blocks);
  assert.equal(String(started.zirenVerifier).toLowerCase(), String(shrink).toLowerCase(), 'the landing step settles on the entry the hash leg reads');
  const codehash = (await view('SHRINK_CODEHASH', [], zirenLeg, 'ZirenBlockVerifier'))[0];
  assert.equal(codehash, hexOf(keccak_256(bytesOf(await rpc('eth_getCode', [shrink, 'latest'])))), 'whose code hash the leg holds');
  assert.equal(started.shrinkCodehash, codehash, 'as the leader says at its start');

  // ── block 10: governance raises DAI's cap; the leader takes the caps in force, and a deposit past the old cap comes in, the block naming the new
  // caps (word 17) ──
  await setLead(DEPLOYER);
  await tx(DEPLOYER, blocks, execFileSync('cast', ['calldata', 'setCaps(uint256[4])', `[${max},${max},${12_000n * 10n ** 18n},${max}]`], { encoding: 'utf8' }).trim());
  caps = capsOf(await one('caps'));
  assert.deepEqual(caps.slice(2, 3), ['1200000000000'], 'DAI\'s cap raised');
  const [daiPool] = await view('pools', [assetWord(DAI)]);
  await submit(await deposit(ALICE, DAI, Number(600_000_000_000n - daiPool + 1_000_000_000n)));
  await readyIs(1);
  await setLead(LEADER.addr);
  await landsNext(10, 'governance raised DAI\'s cap: a deposit past the old one came in');
  assert.ok((await view('pools', [assetWord(DAI)]))[0] > 600_000_000_000n, 'DAI\'s pool past the cap it was deployed with');
  assert.ok(logged((x) => x.caps && x.caps[2] === '1200000000000'), 'the leader gave the node the caps in force');

  // ── what was paid out ──
  const owed = (a, to) => one('owed', [assetWord(a), to]);
  await waitFor('every exit and tip paid out', async () => {
    for (const [a, to] of [[DAI, EXIT_A], [ETH, EXIT_B], [TAC, EXIT_B], [ETH, LEADER.addr], [ETH, RELAYER]]) if ((await owed(a, to)) !== 0n) return false;
    return true;
  }, 90);
  // (each exit pays at least the amount its wallet asked for: 1,000 DAI, 0.1 ETH and 20 TAC)
  assert.ok((await balanceOf(dai, EXIT_A)) >= 100_000_000_000n * UNIT, 'Alice\'s DAI exit reached its address');
  assert.ok(BigInt(await rpc('eth_getBalance', [EXIT_B, 'latest'])) >= 10_000_000n * UNIT, 'Bob\'s ETH exit reached his');
  assert.ok((await balanceOf(tac, EXIT_B)) >= 2_000_000_000n * UNIT, 'and his TAC exit');
  const withdrawnLogs = await rpc('eth_getLogs', [{ address: blocks, topics: [topic('TacitBlocksV2', 'Withdrawn')], fromBlock: hexNum(fromBlock), toBlock: 'latest' }]);
  const withdrawn = withdrawnLogs.map((lg) => ({ ...eventArgs('TacitBlocksV2', 'Withdrawn', lg), block: Number(lg.blockNumber) }));
  // each announced exit was announced once, by the leader, before its payout, naming the token and the amount its address received
  const T_ANNOUNCEMENT = hexOf(keccak_256(new TextEncoder().encode('Announcement(uint256,address,address,bytes,bytes)')));
  const announcements = await rpc('eth_getLogs', [{ address: stealth.announcer.address, topics: [T_ANNOUNCEMENT], fromBlock: hexNum(fromBlock), toBlock: 'latest' }]);
  const word32 = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
  for (const [to, ann, asset, token, received] of [
    [EXIT_A, ANN_A, DAI, dai, await balanceOf(dai, EXIT_A)],
    [EXIT_B, ANN_B, ETH, null, BigInt(await rpc('eth_getBalance', [EXIT_B, 'latest']))],
  ]) {
    const mine = announcements.filter((lg) => lg.topics[2] === word32(to));
    assert.equal(mine.length, 1, `one announcement for ${to}`);
    const [lg] = mine;
    assert.equal(lg.topics[1], word32(ann.scheme ?? 1));
    assert.equal(lg.topics[3], word32(LEADER.addr), 'the leader sent it');
    const [key, metadata] = decode(['bytes', 'bytes'], bytesOf(lg.data));
    assert.equal(hexOf(bytesOf(key)), ann.ephemeralPublicKey);
    const head = ann.viewTag.slice(2) + (token ? 'a9059cbb' + token.slice(2) : 'eeeeeeee' + 'ee'.repeat(20));
    assert.equal(hexOf(bytesOf(metadata)), '0x' + head + word32(received).slice(2), 'its metadata names the token and what the address received');
    const paid = withdrawn.find((w) => w.to === to && w.asset === assetWord(asset));
    assert.ok(paid && Number(lg.blockNumber) <= paid.block, 'announced before it was paid out');
  }
  assert.ok(withdrawn.some((w) => w.to === LEADER.addr && w.asset === assetWord(ETH) && w.amount > 0n), 'the leader withdrew its ETH tips');
  // no transaction of the leader's reverted (a landing that would have is never sent), and every one fits the public mempool (131,072 bytes)
  let leaderTxs = 0;
  for (let n = fromBlock; n <= Number(await rpc('eth_blockNumber')); n++) {
    for (const t of (await rpc('eth_getBlockByNumber', [hexNum(n), true])).transactions.filter((t) => t.from.toLowerCase() === LEADER.addr)) {
      leaderTxs++;
      assert.equal((await rpc('eth_getTransactionReceipt', [t.hash])).status, '0x1', `the leader's ${t.hash} reverted`);
      const raw = await rpc('eth_getRawTransactionByHash', [t.hash]);
      assert.ok(bytesOf(raw).length <= 131_072, `the leader's ${t.hash} is ${bytesOf(raw).length} bytes`);
    }
  }
  assert.ok(leaderTxs >= 15, 'landings, settlements and payouts');
  assert.ok(!logged((x) => x.landFailed), 'no landing failed');
  // the wallets, rebuilt from their seeds and the published blocks alone, hold what the blocks gave them
  const [alice, bob] = [await wallet(ALICE, { kind: 'balance' }), await wallet(BOB, { kind: 'balance' })];
  assert.equal(alice.height, 10);
  assert.ok(BigInt(bob.balances[ETH - 1]) > 50_000_000n && BigInt(bob.balances[TAC - 1]) > 2_000_000_000n && BigInt(bob.balances[DAI - 1]) > 10_000_000_000n && BigInt(bob.balances[WSTETH - 1]) > 20_000_000n, JSON.stringify(bob));
  assert.ok(BigInt(alice.balances[TAC - 1]) > 90_000_000_000n, JSON.stringify(alice));
  // the fee quote is the block program's pricing at the contract's rates
  const fee = await api('GET', '/fee');
  for (let a = ETH; a <= WSTETH; a++) {
    const [pool, shares] = await view('pools', [assetWord(a)]);
    const v = a === ETH || a === WSTETH ? 100_000n : 100_000_000n, least = [1_000n, 1_000_000n, 2_000_000n, 1_000n][a - 1];
    assert.equal(BigInt(fee.assets[a - 1].leastFee), (least * (shares + v) + pool + v - 1n) / (pool + v), `asset ${a}'s least fee`);
  }
  assert.equal(fee.feeTo, LEADER.addr);
  assert.ok(BigInt(fee.assets[DAI - 1].tip) > 0n, 'a tip suggested in DAI at its price');

  // ── exodus: the provers stop for good; an entry waits unserved for EXODUS_AFTER; anyone freezes the chain on the state bytes the node serves;
  // each wallet commits, binds and exits every unspent note through real transactions with the node's witnesses, and withdraws; and the leader,
  // its prover back, refuses to land on the frozen chain ──
  writeFileSync(dead, '');
  const ex = await api('GET', '/exodus');
  assert.equal(ex.state, await one('state'), 'the node serves the last state');
  const EX = { [ALICE.seed]: '0x' + 'a1'.repeat(20), [BOB.seed]: '0x' + 'b1'.repeat(20) };
  // what the chain says of a wallet's commitment, all read at one block, as a wallet reads it before binding: commits(c), the block's time, frozen()
  const commitRead = async (who, at_ = 'latest') => {
    const b = await rpc('eth_getBlockByNumber', [at_, false]);
    const at = async (name, args) => (returned('TacitBlocksV2', name, await rpc('eth_call', [{ to: blocks, data: hexOf(bytesOf(calldata('TacitBlocksV2', name, args))) }, b.number])))[0];
    const c = '0x' + (await wallet(who, { kind: 'exodusCommit', to: EX[who.seed] })).call.slice(10);
    return { chainId: CHAIN_ID, lander: blocks, committed: String(await at('commits', [c])), now: String(BigInt(b.timestamp)), frozen: Boolean(await at('frozen', [])) };
  };
  const bindOp = async (who, at_) => ({ kind: 'exodusBind', to: EX[who.seed], elsewhere: [], reads: [await commitRead(who, at_)] });
  // alice commits as a wallet does, on every deployment its seed holds notes on (here the one) before binding on any
  const commits = (await wallet(ALICE, { kind: 'exodusCommits', to: EX[ALICE.seed], elsewhere: [] })).calls;
  assert.deepEqual(commits.map((c) => [c.chainId, c.to.toLowerCase()]), [[CHAIN_ID, blocks.toLowerCase()]], 'its own landing contract first');
  assert.equal(commits[0].data, (await wallet(ALICE, { kind: 'exodusCommit', to: EX[ALICE.seed] })).call);
  let committedIn;
  for (const c of commits) committedIn = (await tx(ALICE.eth, c.to, c.data)).blockNumber;
  assert.match(await refusal(ALICE, await bindOp(ALICE, committedIn)), /timed like the block read/, 'read at the block that mined it, a commitment could tie a copier\'s');
  await tx(RELAYER, blocks, calldata('TacitBlocksV2', 'force', ['0x' + '00'.repeat(65)]));
  await rpc('evm_increaseTime', [30 * 86_400 + 600 + 5]);
  await rpc('evm_mine');
  assert.match(await refusal(ALICE, await bindOp(ALICE)), /not frozen/, 'the wallet never reveals its secret on a live chain');
  const frozeGas = Number((await tx(RELAYER, blocks, calldata('TacitBlocksV2', 'freeze', [ex.stateBytes]))).gasUsed);
  assert.equal(await one('frozen'), true);
  assert.equal(await one('height'), 10n, 'nothing landed meanwhile');
  for (let a = ETH; a <= WSTETH; a++) assert.equal(await one('exodusHeld', [assetWord(a)]), BigInt(ex.pools[a - 1].pool) * UNIT, `asset ${a}: the chain holds every unit of its pool`);
  assert.match(await refusal(BOB, await bindOp(BOB)), /not mined/, 'bob has not committed yet');
  await tx(BOB.eth, blocks, (await wallet(BOB, { kind: 'exodusCommit', to: EX[BOB.seed] })).call);
  await rpc('evm_increaseTime', [60]);
  await rpc('evm_mine');
  assert.match(await refusal(BOB, await bindOp(BOB)), /REVEAL_DELAY/, 'bob\'s commitment is not an hour old');
  await rpc('evm_increaseTime', [3_600 - 60]);
  await rpc('evm_mine');
  for (const who of [ALICE, BOB]) await tx(who.eth, blocks, (await wallet(who, await bindOp(who))).call);
  await rpc('evm_increaseTime', [86_400]);
  await rpc('evm_mine');
  const exitGas = [];
  for (const who of [ALICE, BOB]) {
    const to = EX[who.seed];
    const witnesses = [];
    const { owner, nullifiers } = await wallet(who, { kind: 'exodusNullifiers' });
    // the wallet makes exits only for the address the chain binds its notes to, read from the chain
    const bound = await one('bindings', [owner]);
    assert.equal(bound.toLowerCase(), to.toLowerCase(), 'bound where it bound');
    for (const nf of nullifiers) {
      const r = await api('GET', `/exodus?nullifier=${nf}`);
      // the wallet asks about every note worth something (a node's spent flag is not trusted); a spent note has no absence record and is left out of the exits
      if (r.nullifier.spent) continue;
      witnesses.push(r.nullifier.witness);
    }
    const { calls, paid, notes } = await wallet(who, { kind: 'exodusExits', state: ex.stateBytes, witnesses, bound, to });
    assert.ok(notes > 0);
    // sent by someone else, each call within a transaction's gas cap (2^24)
    for (const c of calls) exitGas.push(Number((await tx(DEPLOYER, blocks, c, 0n, 2 ** 24)).gasUsed));
    for (let a = ETH; a <= WSTETH; a++) {
      assert.equal(await owed(a, to), BigInt(paid[a - 1]) * UNIT, `asset ${a}: what the frozen rate pays`);
      if (BigInt(paid[a - 1]) === 0n) continue;
      const before = a === ETH ? BigInt(await rpc('eth_getBalance', [to, 'latest'])) : await balanceOf(tokenOf[a], to);
      await tx(RELAYER, blocks, calldata('TacitBlocksV2', 'withdraw', [assetWord(a), to]));
      const after = a === ETH ? BigInt(await rpc('eth_getBalance', [to, 'latest'])) : await balanceOf(tokenOf[a], to);
      assert.equal(after - before, BigInt(paid[a - 1]) * UNIT, `asset ${a}: withdrawn in full`);
    }
  }
  assert.ok(exitGas.every((g) => g < 2 ** 24));
  rmSync(dead);
  await waitFor('the leader refusing the frozen chain', async () => logged((x) => /frozen/.test(x.waiting || '')), 180);
  assert.equal(await one('height'), 10n);
  console.log(JSON.stringify({ exodus: { freezeGas: frozeGas, exitGas } }));
  console.log(JSON.stringify({ ok: true, height: 10, state: (await api('GET', '/state')).state }));
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
