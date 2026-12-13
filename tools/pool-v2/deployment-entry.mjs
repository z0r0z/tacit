// Reads a DeployPoolV2.s.sol broadcast record back against the chain and prints what dapp/pool-v2/deployments.js keeps for it, so
// no address is copied by hand. Checks, and exits 1 if any fails:
//   - the Suite the script returned, against the contracts CreateX's ContractCreation logs name in the receipts (all status 1);
//   - each address against the CREATE3 address of its salt for the deployer and tag (DeployPoolV2.s.sol saltOf / predict);
//   - code on chain at each address, and the verifier's code against the local build of TransactVerifierDEV (--dev) when built;
//   - escrow, swap router, boxes and adapter point at the pool; the pool's caps and txBTC token as it reads them.
// Prints { chainId, deployBlock (the pool's own block), saltTag, verifier, contracts, read } as JSON.
//
//   node tools/pool-v2/deployment-entry.mjs contracts/poolv2/broadcast/DeployPoolV2.s.sol/11155111/run-latest.json <rpc> <tag> [--dev]
import { readFileSync, existsSync } from 'node:fs';
import { keccak_256, bytesToHex, hexToBytes } from '../../dapp/vendor/tacit-deps.min.js';

const [file, rpc, tag] = process.argv.slice(2);
const dev = process.argv.includes('--dev');
if (!file || !rpc || !tag) { console.error('usage: deployment-entry.mjs <broadcast.json> <rpc> <saltTag> [--dev]'); process.exit(2); }
const here = new URL('.', import.meta.url).pathname;
const script = readFileSync(`${here}../../contracts/poolv2/script/DeployPoolV2.s.sol`, 'utf8');
const CREATEX = script.match(/CREATEX = ICreateX\((0x[0-9a-fA-F]{40})\)/)[1].toLowerCase();
const PROXY_HASH = script.match(/CREATE3_PROXY_INITCODE_HASH = (0x[0-9a-f]{64})/)[1];

const strip = (h) => String(h).replace(/^0x/, '').toLowerCase();
const kec = (...parts) => bytesToHex(keccak_256(hexToBytes(parts.map(strip).join(''))));
const sig = (s) => bytesToHex(keccak_256(new TextEncoder().encode(s)));
const addrOf = (word) => '0x' + strip(word).slice(-40);
const lc = (a) => String(a).toLowerCase();

const r = JSON.parse(readFileSync(file, 'utf8'));
const NAMES = ['deployer', 'hasher', 'verifier', 'pool', 'escrow', 'swapRouter', 'boxes', 'adapter', 'v2Router', 'praxis', 'tacitBlocks'];
const SALT_NAME = { hasher: 'hasher', verifier: 'verifier', pool: 'pool', escrow: 'escrow', swapRouter: 'swap-router', boxes: 'boxes', adapter: 'praxis-adapter', v2Router: 'v2-router' };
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
for (const n of deployed) check(made.has(lc(suite[n])), `${n} ${suite[n]} has no ContractCreation log`);
check(made.size === deployed.length, `CreateX made ${made.size} contracts, the suite names ${deployed.length}`);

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
check(chainId === Number(r.chain), `the rpc is chain ${chainId}, the record ${r.chain}`);
const code = {};
for (const n of deployed) { code[n] = await call('eth_getCode', [suite[n], 'latest']); check(code[n].length > 2, `no code at ${n}`); }
if (dev) {
  const art = `${here}../../contracts/poolv2/out/TransactVerifierDEV.sol/TransactVerifierDEV.json`;
  if (existsSync(art)) check(lc(code.verifier) === lc(JSON.parse(readFileSync(art, 'utf8')).deployedBytecode.object), 'the verifier is not the local TransactVerifierDEV build');
  else console.error('note: no local TransactVerifierDEV build to compare the verifier with');
}
for (const n of ['escrow', 'swapRouter', 'boxes', 'adapter', 'v2Router'].filter((n) => deployed.includes(n))) check(lc(addrOf(await view(suite[n], 'pool()'))) === lc(suite.pool), `${n}.pool() is not the pool`);
const read = { capOf: {}, tokenOf: {} };
for (const a of [1, 5]) {
  try { read.capOf[a] = BigInt(await view(suite.pool, 'capOf(uint256)', a)).toString(); read.tokenOf[a] = addrOf(await view(suite.pool, 'tokenOf(uint256)', a)); } catch { /* not listed */ }
}
if (deployed.includes('adapter')) check(lc(addrOf(await view(suite.adapter, 'praxis()'))) === lc(suite.praxis), 'adapter.praxis() is not the suite\'s PraxisPool');

const contracts = Object.fromEntries(Object.keys(SALT_NAME).map((n) => [n, lc(suite[n]) === ZERO ? null : suite[n]]));
const out = { chainId, deployBlock: made.get(lc(suite.pool)), saltTag: tag, verifier: dev ? 'dev' : 'ceremony', deployer: suite.deployer, praxis: lc(suite.praxis) === ZERO ? null : suite.praxis, contracts, read, commit: r.commit };
console.log(JSON.stringify(out, null, 2));
if (bad.length) { console.error('FAILED:\n  ' + bad.join('\n  ')); process.exit(1); }
