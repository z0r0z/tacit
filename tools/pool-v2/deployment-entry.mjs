// Reads a DeployPoolV2.s.sol broadcast record back against the chain and prints what dapp/pool-v2/deployments.js keeps for it, so
// no address is copied by hand. Checks, and exits 1 if any fails:
//   - the Suite the script returned, against the contracts CreateX's ContractCreation logs name in the receipts (all status 1);
//   - each address against the CREATE3 address of its salt for the deployer and tag (DeployPoolV2.s.sol saltOf / predict);
//   - code on chain at each address, and the verifier's code against the local build of TransactVerifierDEV (--dev) when built;
//   - escrow, swap router, boxes and adapter point at the pool; the pool's txBTC token as it reads it.
// Prints { chainId, deployBlock (the pool's own block), saltTag, verifier, contracts, read } as JSON.
//
//   node tools/pool-v2/deployment-entry.mjs contracts/poolv2/broadcast/DeployPoolV2.s.sol/11155111/run-latest.json <rpc> <tag> [--dev]
import { readFileSync, existsSync } from 'node:fs';
import { keccak_256, bytesToHex, hexToBytes } from '../../dapp/vendor/tacit-deps.min.js';
import { ASSET } from '../../dapp/pool-v2/model.js';

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); return i < 0 ? null : (args.splice(i, 1), true); };
const valueOf = (n) => { const i = args.indexOf(n); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
const dev = flag('--dev');
const allowUnfinalized = flag('--allow-unfinalized'); // a test chain or a local anvil has no finalized block worth waiting for
const poolBlockArg = valueOf('--pool-block'); // a resumed deployment: the block the pool landed in (an earlier run's receipt is not in this record)
const [file, rpc, tag] = args;
if (!file || !rpc || !tag) { console.error('usage: deployment-entry.mjs <broadcast.json> <rpc> <saltTag> [--dev]'); process.exit(2); }
const here = new URL('.', import.meta.url).pathname;
const script = readFileSync(`${here}../../contracts/poolv2/script/DeployPoolV2.s.sol`, 'utf8');
const CREATEX = script.match(/CREATEX = ICreateX\((0x[0-9a-fA-F]{40})\)/)[1].toLowerCase();
const PROXY_HASH = script.match(/CREATE3_PROXY_INITCODE_HASH = (0x[0-9a-f]{64})/)[1];

const hasCode = (c) => !/^0x0*$/i.test(String(c ?? '0x'));
const strip = (h) => String(h).replace(/^0x/, '').toLowerCase();
const kec = (...parts) => bytesToHex(keccak_256(hexToBytes(parts.map(strip).join(''))));
const sig = (s) => bytesToHex(keccak_256(new TextEncoder().encode(s)));
const addrOf = (word) => '0x' + strip(word).slice(-40);
const lc = (a) => String(a).toLowerCase();

const r = JSON.parse(readFileSync(file, 'utf8'));
// DeployPoolV2.Suite, member for member and in the script's order (a Suite of another shape is refused below, not read by position)
const NAMES = ['deployer', 'hasher', 'hasherH2', 'hasherH3', 'hasherClimb', 'verifier', 'pool', 'escrow', 'escrowAdmin', 'swapRouter', 'boxes', 'adapter', 'v2Router', 'praxis', 'tacitBlocks'];
const SALT_NAME = { hasher: 'hasher', hasherH2: 'hasher-h2', hasherH3: 'hasher-h3', hasherClimb: 'hasher-climb', verifier: 'verifier', pool: 'pool', escrow: 'escrow', swapRouter: 'swap-router', boxes: 'boxes', adapter: 'praxis-adapter', v2Router: 'v2-router' };
const vals = r.returns.s.value.replace(/[()\s]/g, '').split(',');
if (vals.length !== NAMES.length) throw new Error('the Suite has an unexpected shape');
const suite = Object.fromEntries(NAMES.map((n, i) => [n, vals[i]]));
const ZERO = '0x' + '0'.repeat(40);
const deployed = Object.keys(SALT_NAME).filter((n) => lc(suite[n]) !== ZERO);

const bad = [];
const check = (ok, what) => { if (!ok) bad.push(what); };

// the receipts: every one status 1, and the set of contracts CreateX made is the suite's
const CREATED = '0x' + sig('ContractCreation(address)');
const made = new Map(); // address -> block
for (const x of r.receipts) {
  check(x.status === '0x1', `receipt ${x.transactionHash} status ${x.status}`);
  for (const l of x.logs) if (l.topics[0] === CREATED && lc(l.address) === CREATEX) made.set(addrOf(l.topics[1]), Number(x.blockNumber));
}
// a rerun after a partial deploy lands only what was missing: a contract of the suite with no log here was landed by an earlier run, and is held to the
// chain below (code on it, wiring); what this record's logs make must still all be the suite's
const suiteSet = new Set(deployed.map((n) => lc(suite[n])));
for (const a of made.keys()) check(suiteSet.has(a), `CreateX made ${a}, which is not in the suite`);
const resumed = deployed.filter((n) => !made.has(lc(suite[n])));
if (resumed.length) console.error(`note: ${resumed.join(', ')} landed in an earlier run (no ContractCreation log in this record)`);

// each address is the CREATE3 address of its salt
for (const n of deployed) {
  const salt = strip(suite.deployer) + '00' + kec(bytesToHex(new TextEncoder().encode(`tacit.pool-v2.${tag}.${SALT_NAME[n]}`))).slice(0, 22);
  const guarded = kec('0'.repeat(24) + strip(suite.deployer), salt);
  const proxy = kec('ff', CREATEX, guarded, PROXY_HASH).slice(24);
  check(lc(addrOf(kec('d694', proxy, '01'))) === lc(suite[n]), `${n} is not at the CREATE3 address of tag "${tag}"`);
}

const call = async (method, params) => {
  const res = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await res.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
};
const view = (to, s, ...words) => call('eth_call', [{ to, data: '0x' + sig(s).slice(0, 8) + words.map((w) => BigInt(w).toString(16).padStart(64, '0')).join('') }, 'latest']);

const chainId = Number(await call('eth_chainId', []));
const num = (b) => Number(b?.number ?? NaN);
check(chainId === Number(r.chain), `the rpc is chain ${chainId}, the record ${r.chain}`);
const code = {};
for (const n of deployed) { code[n] = await call('eth_getCode', [suite[n], 'latest']); check(code[n].length > 2, `no code at ${n}`); }
if (dev) {
  const art = `${here}../../contracts/poolv2/out/TransactVerifierDEV.sol/TransactVerifierDEV.json`;
  if (existsSync(art)) check(lc(code.verifier) === lc(JSON.parse(readFileSync(art, 'utf8')).deployedBytecode.object), 'the verifier is not the local TransactVerifierDEV build');
  else console.error('note: no local TransactVerifierDEV build to compare the verifier with');
}
for (const n of ['escrow', 'swapRouter', 'boxes', 'adapter', 'v2Router'].filter((n) => deployed.includes(n))) check(lc(addrOf(await view(suite[n], 'pool()'))) === lc(suite.pool), `${n}.pool() is not the pool`);
const read = { tokenOf: {} };
for (const a of [ASSET.ETH, ASSET.TXBTC]) {
  try { read.tokenOf[a] = addrOf(await view(suite.pool, 'tokenOf(uint256)', a)); } catch { /* not listed */ }
}
if (deployed.includes('adapter')) check(lc(addrOf(await view(suite.adapter, 'praxis()'))) === lc(suite.praxis), 'adapter.praxis() is not the suite\'s PraxisPool');

const contracts = Object.fromEntries(Object.keys(SALT_NAME).map((n) => [n, lc(suite[n]) === ZERO ? null : suite[n]]));
// the pool's block: this record's receipt, or for a pool an earlier run landed the block named with --pool-block (no code before it, code at it)
let deployBlock = made.get(lc(suite.pool));
if (deployBlock === undefined) {
  if (poolBlockArg == null) check(false, 'the pool landed in an earlier run: say its block with --pool-block <n>');
  else {
    deployBlock = Number(poolBlockArg);
    const at = (b) => call('eth_getCode', [suite.pool, '0x' + b.toString(16)]);
    check(hasCode(await at(deployBlock)) && !hasCode(await at(deployBlock - 1)), `the pool has no code first at block ${deployBlock}`);
  }
}
// a reorg of the deployment block would leave the pool address empty: a shield sent to it meanwhile (the wallet sends ETH to the address it is
// given, without a code check) is a plain transfer to an account with no code, and stays in the address when the pool lands there again.
// So the entry is printed only once every block the suite landed in is finalized.
if (!allowUnfinalized) {
  const fin = num(await call('eth_getBlockByNumber', ['finalized', false]));
  const last = Math.max(deployBlock ?? 0, ...made.values());
  check(Number.isFinite(fin) && fin >= last, `block ${last} is not finalized yet (finalized: ${fin}); wait, or pass --allow-unfinalized on a test chain`);
}
const out = { chainId, deployBlock, saltTag: tag, verifier: dev ? 'dev' : 'ceremony', deployer: suite.deployer, praxis: lc(suite.praxis) === ZERO ? null : suite.praxis, contracts, read, commit: r.commit };
console.log(JSON.stringify(out, null, 2));
if (bad.length) { console.error('FAILED:\n  ' + bad.join('\n  ')); process.exit(1); }
