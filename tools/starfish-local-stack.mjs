// A local TacitBlocks v2 to build and click through the app against: anvil, the contracts, and the leader with its node, served until Ctrl-C.
//
//   node tools/starfish-local-stack.mjs
//
// What it stands up (the same stand-ins as tests/starfish-leader-anvil.mjs, so what works here works in that test):
//   - anvil on 127.0.0.1:$ANVIL_PORT (default 8545), chain id 31337, a block a second;
//   - the ERC-6538 registry and ERC-5564 announcer at their mainnet addresses, with mainnet's code (test/fixtures/stealth-contracts.json);
//   - TacitBlocksV2 (the beta constructor: `minForcedLen` and `forceFee` follow the hasher, $MIN_FORCED_LEN and $FORCE_FEE, both 0 here) with
//     both proof legs stubbed (the hash leg's streaming settlement mimicked, the SP1 leg taking any proof), caps off, the TacitV2Hasher, the
//     TacitV2Boxes of that chain (no live Tacit chain: its `BOX_CODE_HASH` is what a wallet's box addresses are built on) and ERC-20 stand-ins
//     for TAC, DAI and wstETH (18 decimals, anyone mints; no permit, so TAC, DAI and wstETH deposits through the zap are not offered here);
//   - the leader, which proves blocks natively in a second or two, lands them, pays exits out and sends registrations; its node serves wallets
//     on 127.0.0.1:$NODE_PORT (default 8797).
//
// Accounts: anvil's ten, plus every address in FUND (comma apart: a browser wallet's), each given 1,000 ETH and a million of each token. The
// leader is anvil's account 1; the deployer (and governance) is account 0.
// Everything it made is written to $STACK_DIR/stack.json (default a fresh temp folder; the path is printed), with the leader's log beside it.
// Time moves with `cast rpc evm_increaseTime <secs> --rpc-url ...` then `cast rpc evm_mine` (exodus waits 30 days, a stale deposit 1 hour).
//
// STACK_RELATION=spend runs the node and the leader's native block run with the real spend relation (a node built without the `sham` feature):
// a browser wallet's real proof is then checked as the chain's would be. The default, `checked`, takes the test wallet's stand-in proofs.
//
// Needs: forge build in contracts/starfish, and the node and test wallet built as the anvil test builds them (CARGO_TARGET_DIR, NODE_BIN).

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, openSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { calldata, calldataOf, returned, encode, hexOf, bytesOf } from '../starfish-leader/abi.mjs';
import { REGISTRY, SCHEME } from '../starfish-leader/registry.mjs';
import { buildMocks, writeCallsFile } from '../tests/starfish-stack-lib.mjs';

// STACK_ROOT: the checkout whose contracts and leader to run (default this one's), e.g. the starfish-spec worktree while this branch trails it.
const ROOT = process.env.STACK_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');
const STARFISH = join(ROOT, 'contracts/starfish');
const TARGET = process.env.CARGO_TARGET_DIR || join(STARFISH, 'node/target');
const NODE_BIN = process.env.NODE_BIN || join(TARGET, 'debug/tacit-node-v2');
const ANVIL_PORT = Number(process.env.ANVIL_PORT || 8545), NODE_PORT = Number(process.env.NODE_PORT || 8797);
const RPC = `http://127.0.0.1:${ANVIL_PORT}`, NODE = `127.0.0.1:${NODE_PORT}`;
const CHAIN_ID = 31337;
const DEPLOYER = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const LEADER = { addr: '0x70997970c51812dc3a010c7d01b50e0d17dc79c8', key: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d' };
const ANVIL_ACCOUNTS = ['0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266', '0x70997970c51812dc3a010c7d01b50e0d17dc79c8', '0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc', '0x90f79bf6eb2c4f870365e785982e1f101e93b906',
  '0x15d34aaf54267db7d7c367839aaf71a00a2c6a65', '0x9965507d1a55bcc2695c58ba16fb37d819b0a4dc', '0x976ea74026e726554db657fa54763abd0c3a0aa9', '0x14dc79964da2c08b23698b3d3cc7ca32193d9955',
  '0x23618e81e3f5cdf7f54c3d65f7fbc0abf5b21e8f', '0xa0ee7a142d267c1f36714e4a8f75612f20a79720'];
const FUND = (process.env.FUND || '').split(',').map((a) => a.trim().toLowerCase()).filter(Boolean);
const RELATION = process.env.STACK_RELATION || 'checked';
// the beta constructor's last two words: the shortest forced payload the chain takes, and the fee a forced spend pays (a multiple of 1e10 wei)
const MIN_FORCED_LEN = process.env.MIN_FORCED_LEN || '0', FORCE_FEE = process.env.FORCE_FEE || '0';
if (!['checked', 'spend'].includes(RELATION)) { console.log('STACK_RELATION is `checked` or `spend`'); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const f of [NODE_BIN, join(STARFISH, 'out/TacitBlocksV2.sol/TacitBlocksV2.json')]) if (!existsSync(f)) { console.log(`${f} is not built: see the header`); process.exit(1); }
for (const a of FUND) if (!/^0x[0-9a-f]{40}$/.test(a)) { console.log(`FUND: ${a} is not an address`); process.exit(1); }

const procs = [];
const stopAll = () => procs.forEach((p) => { try { p.kill('SIGTERM'); } catch { /* gone */ } });
process.on('exit', stopAll);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopAll(); process.exit(0); });

let id = 0;
async function rpc(method, params = []) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
async function tx(from, to, data, gas = 8_000_000) {
  const hash = await rpc('eth_sendTransaction', [{ from, ...(to ? { to } : {}), data: hexOf(bytesOf(data)), gas: '0x' + gas.toString(16) }]);
  for (let i = 0; i < 600; i++) { const r = await rpc('eth_getTransactionReceipt', [hash]); if (r) { if (r.status !== '0x1') throw new Error(`a transaction to ${to} reverted`); return r; } await sleep(100); }
  throw new Error(`${hash} not mined`);
}
const artifact = (path) => JSON.parse(readFileSync(path, 'utf8')).bytecode.object;
const deploy = async (code, args = '0x') => (await tx(DEPLOYER, null, new Uint8Array([...bytesOf(code), ...bytesOf(args)]), 25_000_000)).contractAddress.toLowerCase();
const view = async (to, contract, name) => returned(contract, name, await rpc('eth_call', [{ to, data: hexOf(calldata(contract, name, [])) }, 'latest']))[0];

async function main() {
  const dir = process.env.STACK_DIR || mkdtempSync(join(tmpdir(), 'starfish-stack-'));
  mkdirSync(dir, { recursive: true });
  try { await rpc('eth_chainId'); console.log(`something already answers on ${RPC}: stop it or set ANVIL_PORT`); process.exit(1); } catch { /* free */ }
  const anvil = spawn('anvil', ['--port', String(ANVIL_PORT), '--chain-id', String(CHAIN_ID), '--block-time', '1', '--silent'], { stdio: 'ignore' });
  procs.push(anvil);
  for (let i = 0; i < 60; i++) { try { await rpc('eth_blockNumber'); break; } catch { await sleep(500); } }

  const stealth = JSON.parse(readFileSync(join(STARFISH, 'test/fixtures/stealth-contracts.json'), 'utf8'));
  for (const c of [stealth.registry, stealth.announcer]) {
    await rpc('anvil_setCode', [c.address, c.code]);
    if (hexOf(keccak_256(bytesOf(await rpc('eth_getCode', [c.address, 'latest'])))) !== c.codehash) throw new Error(`${c.address}: not mainnet's code`);
  }

  const mockOut = buildMocks(dir);
  const out = (f, c) => join(STARFISH, 'out', f, `${c}.json`);
  const token = (n, s) => deploy(artifact(join(mockOut, 'StackToken.json')), execFileSync('cast', ['abi-encode', 'constructor(string,string)', n, s], { encoding: 'utf8' }).trim());
  const [tac, dai, wst] = [await token('Tacit', 'TAC'), await token('Dai Stablecoin', 'DAI'), await token('Wrapped liquid staked Ether 2.0', 'wstETH')];
  const shrink = await deploy(artifact(join(mockOut, 'StreamingShrink.json')));
  const zirenLeg = await deploy(artifact(out('ZirenBlockVerifier.sol', 'ZirenBlockVerifier')), encode(['address'], [shrink]));
  const sp1Leg = await deploy(artifact(out('TacitBlocksV2.t.sol', 'BlockVerifierStub')));
  const turns = await deploy(artifact(out('TacitBlocksV2.t.sol', 'TurnsStub')));
  const hasher = await deploy(artifact(out('TacitV2Hasher.sol', 'TacitV2Hasher')));
  const g0 = JSON.parse(execFileSync(NODE_BIN, ['genesis', String(CHAIN_ID), '0x' + '00'.repeat(20)], { env: { ...process.env, TACIT_NODE_RELATION: RELATION }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  const max = (2n ** 256n - 1n).toString();
  const ctor = execFileSync('cast', ['abi-encode', 'constructor(address[],address,bytes32,address,uint256,uint256,address,address,address,bytes32,uint256[4],bytes32,address,uint256,uint256)',
    `[${zirenLeg},${sp1Leg}]`, DEPLOYER, g0.relation, turns, '600', '600', tac, dai, wst, g0.emptyRoot, `[${max},${max},${max},${max}]`, '0x' + '00'.repeat(32), hasher, MIN_FORCED_LEN, FORCE_FEE], { encoding: 'utf8' }).trim();
  const fromBlock = Number(await rpc('eth_blockNumber'));
  const blocks = await deploy(artifact(out('TacitBlocksV2.sol', 'TacitBlocksV2')), ctor);
  // the chain's boxes contract, with no live Tacit chain behind it (address(0): `LIVE_TAC` is then zero too)
  const boxes = await deploy(artifact(out('TacitV2Boxes.sol', 'TacitV2Boxes')), encode(['address', 'address'], [blocks, '0x' + '00'.repeat(20)]));
  await tx(DEPLOYER, turns, calldataOf('setLead(address)', ['address'], [LEADER.addr]));
  const switchedTac = String(await view(blocks, 'TacitBlocksV2', 'SWITCHED_TAC')).toLowerCase();

  const funded = [...ANVIL_ACCOUNTS, ...FUND];
  for (const who of funded) {
    if (FUND.includes(who)) await rpc('anvil_setBalance', [who, '0x' + (1000n * 10n ** 18n).toString(16)]);
    for (const t of [tac, dai, wst]) await tx(DEPLOYER, t, calldataOf('mint(address,uint256)', ['address', 'uint256'], [who, 10n ** 24n]));
  }

  const admin = hexOf(keccak_256(new TextEncoder().encode(`${dir}:${Date.now()}`))).slice(2, 34);
  const callsFile = writeCallsFile(dir, ROOT);
  const logFile = join(dir, 'leader.log');
  const leader = spawn('node', [join(ROOT, 'starfish-leader/leader.mjs')], {
    env: {
      ...process.env, RPC_URL: RPC, TRACE_URL: RPC, BLOCKS: blocks, FROM_BLOCK: String(fromBlock), LEADER_KEY: LEADER.key, NODE_BIN, NODE_ADDR: NODE,
      TACIT_NODE_ADMIN: admin, TACIT_NODE_RELATION: RELATION, TACIT_NODE_MEMPOOL: join(dir, 'mempool.json'), TACIT_NODE_ADDRESSES: join(dir, 'addresses.txt'),
      PROVER_ZIREN: `${NODE_BIN} native {input} {out} && node ${callsFile} {out}`, PROVER_SP1: 'stub', ZIREN_LAND: 'builtin',
      MIN_SPENDS: '1', MAX_WAIT_SECS: '0', BATCH_GWEI: '1000', POLL_SECS: '1', ARCHIVE_DIR: join(dir, 'archive'), EXIT_REST_SECS: '3', FEE_REFRESH_SECS: '10',
      PRICE_TAC: '30000', PRICE_DAI: '3000', PRICE_WSTETH: '0.83', REGISTER_MAX_GWEI: '1000',
    },
    stdio: ['ignore', openSync(logFile, 'a'), openSync(logFile, 'a')],
  });
  procs.push(leader);
  leader.on('exit', (c) => { console.log(`the leader stopped (${c}): see ${logFile}`); stopAll(); process.exit(1); });
  for (let i = 0; i < 240; i++) { try { await fetch(`http://${NODE}/state`); break; } catch { await sleep(500); } }

  const stack = {
    rpc: RPC, chainId: CHAIN_ID, relation: RELATION, node: `http://${NODE}`, nodeAdminToken: admin, fromBlock,
    // what a caller that started this may stop, by pid: this tool (SIGTERM stops the rest), anvil and the leader (which stops its node)
    pids: { stack: process.pid, anvil: anvil.pid, leader: leader.pid },
    contracts: { blocks, boxes, switchedTac, tac, dai, wsteth: wst, hasher, turns, zirenLeg, sp1Leg, shrink, registry: REGISTRY, announcer: stealth.announcer.address.toLowerCase() },
    registryScheme: SCHEME,
    assets: { ETH: 1, TAC: 2, DAI: 3, wstETH: 4 },
    accounts: { deployer: DEPLOYER, leader: LEADER.addr, funded },
    leaderLog: logFile,
  };
  writeFileSync(join(dir, 'stack.json'), JSON.stringify(stack, null, 2) + '\n');
  console.log(JSON.stringify(stack, null, 2));
  console.log(`\nserving: ${RPC} (chain ${CHAIN_ID}) and the node at http://${NODE}; written to ${join(dir, 'stack.json')}. Ctrl-C stops it all.`);
  await new Promise(() => {});
}

main().catch((e) => { console.error(e); stopAll(); process.exit(1); });
