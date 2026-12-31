// Read-only companion to deployment-entry.mjs for the mainnet alpha. See attachment-entry.md.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { keccak_256, sha256, bytesToHex, hexToBytes } from '../../dapp/vendor/tacit-deps.min.js';
import { ASSET, R } from '../../dapp/pool-v2/model.js';
import { vanitySalts } from './suite-shape.mjs';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const script = name => read('contracts/poolv2/script/' + name + '.sol');
const vanity = vanitySalts(script('VanitySalts'));
const manifest = read('DEPLOYMENTS.md');
const listed = name => {
  const rows = manifest.split('\n').filter(line => line.startsWith('| ' + name + ' |'));
  assert.equal(rows.length, 1, name);
  return rows[0].match(/\x60(0x[\da-fA-F]{40})\x60/)[1].toLowerCase();
};
const attach = script('AttachTxbtc.s');
const factory = attach.match(/constant FACTORY = (0x[\da-fA-F]{40});/)[1];
const salt = attach.match(/constant SALT = keccak256\("([^"]+)"\);/)[1];
const pin = script('CodePins').match(/constant TAXIS_V2_ADAPTER = 0x([\da-f]{64});/)[1];
const hash = hex => bytesToHex(keccak_256(hexToBytes(hex)));
const textHash = s => bytesToHex(keccak_256(Buffer.from(s)));
const word = n => BigInt(n).toString(16).padStart(64, '0');
const zero = '0x' + '0'.repeat(40);
const address = n => {
  assert(n > 0n && n < 1n << 160n, 'expected nonzero address');
  return '0x' + word(n).slice(-40);
};

// The base is trusted output from a successful initial readback, never an attachment broadcast.
export async function attachmentEntry(base, creation, rpc) {
  assert.equal(base.chainId, 1);
  assert.equal(base.saltTag, 'v1');
  assert.equal(base.verifier, 'ceremony');
  assert.equal(base.deployer.toLowerCase(), vanity.DEPLOYER.toLowerCase());
  const pool = listed('ShieldedPoolV2'), gate = listed('TaxisSeatGate');
  const vault = listed('TaxisVault'), lock = listed('TaxisLock (lock NFT)');
  assert.equal(pool, vanity.POOL.toLowerCase());
  assert.equal(base.contracts.pool.toLowerCase(), pool);
  assert.equal(base.read.tokenOf[ASSET.ETH], zero);
  assert(Number.isSafeInteger(base.deployBlock) && base.deployBlock > 0, 'pool block');
  assert.match(creation, /^0x(?:[a-fA-F0-9]{2})+$/);
  assert.equal(hash(creation.slice(2)), pin, 'adapter creation code');
  assert.equal(await rpc('eth_chainId', []), '0x1');
  const block = await rpc('eth_getBlockByNumber', ['finalized', false]);
  assert.match(block.number, /^0x[1-9a-f][0-9a-f]*$/);
  assert(BigInt(block.number) >= BigInt(base.deployBlock), 'pool not finalized');
  assert.match(block.hash, /^0x[0-9a-f]{64}$/);
  const at = { blockHash: block.hash, requireCanonical: true };
  const code = async a => {
    const bytes = await rpc('eth_getCode', [a, at]);
    assert.match(bytes, /^0x(?:[a-fA-F0-9]{2})+$/, 'missing code at ' + a);
    return bytes.toLowerCase();
  };
  const view = async (to, sig, ...args) => {
    const data = '0x' + textHash(sig).slice(0, 8) + args.map(word).join('');
    const result = await rpc('eth_call', [{ to, data }, at]);
    assert.match(result, /^0x[0-9a-fA-F]{64}$/, sig);
    return BigInt(result);
  };
  const check = async (to, sig, expected, ...args) =>
    assert.equal(await view(to, sig, ...args), BigInt(expected), sig);

  for (const a of [pool, gate, vault, lock]) await code(a);
  await check(gate, 'KIND()', 2);
  await check(gate, 'LOCK_VERSION()', 1);
  await check(gate, 'vault()', vault);
  await check(gate, 'lock()', lock);
  await check(lock, 'gate()', gate);
  await check(lock, 'vault()', vault);
  await check(vault, 'lock()', lock);
  const id = await view(gate, 'CLASS()');
  assert(id > 0n, 'empty class');
  const token = address(await view(vault, 'wrapper(uint256)', id));
  const impl = address(await view(vault, 'implementation()'));
  await code(impl);
  await check(impl, 'vault()', vault);
  assert.equal(await code(token), '0x363d3d373d3d3d363d73' + impl.slice(2) + '5af43d82803e903d91602b57fd5bf3');
  await check(token, 'classId()', id);
  await check(token, 'vault()', vault);
  await check(token, 'decimals()', 8);

  // ShieldedPoolV2.register, not the constructor's reserved asset 5.
  const asset = BigInt('0x' + bytesToHex(sha256(Buffer.concat([
    Buffer.from('tacit-evm-token-v1'), Buffer.from('0000000000000001' + token.slice(2), 'hex'),
  ])))) % R;
  assert(asset && asset !== ASSET.ETH);
  await check(pool, 'assetOfToken(address)', asset, token);
  await check(pool, 'tokenOf(uint256)', token, asset);
  await check(pool, 'unitOf(uint256)', 1, asset);
  const init = creation.slice(2) + word(pool) + word(vault) + word(asset);
  const adapter = '0x' + hash('ff' + factory.slice(2) + textHash(salt) + hash(init)).slice(-40);
  await code(adapter);
  for (const [name, value] of Object.entries({ pool, gate, vault, lock, token, asset, classId: id, commits: 1 })) {
    await check(adapter, name + '()', value);
  }

  const prior = base.read.tokenOf[asset];
  const initial = base.contracts.adapter === null && base.taxisGate === null && base.txbtcAsset === null;
  const sameAddress = (value, expected) =>
    typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value) && value.toLowerCase() === expected;
  if (!initial) {
    assert(sameAddress(base.contracts.adapter, adapter), 'conflicting adapter');
    assert(sameAddress(base.taxisGate, gate), 'conflicting gate');
    assert.equal(base.txbtcAsset, String(asset));
    assert(sameAddress(prior, token), 'conflicting token');
    return { entry: base, block: { number: block.number, hash: block.hash }, adapter, token, unchanged: true };
  }
  assert(prior === undefined || sameAddress(prior, token), 'conflicting token');
  const entry = { ...base, contracts: { ...base.contracts, adapter }, taxisGate: gate, txbtcAsset: String(asset),
    read: { ...base.read, tokenOf: { ...base.read.tokenOf, [asset]: token } } };
  return { entry, block: { number: block.number, hash: block.hash }, adapter, token, unchanged: false };
}

if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)) {
  const [file, endpoint, artifact] = process.argv.slice(2);
  assert(file && endpoint, 'usage: attachment-entry.mjs <initial-entry.json> <rpc> [TaxisV2Adapter.json]');
  const base = JSON.parse(readFileSync(file, 'utf8'));
  const build = JSON.parse(artifact ? readFileSync(artifact, 'utf8') :
    read('contracts/poolv2/out/TaxisV2Adapter.sol/TaxisV2Adapter.json'));
  let id = 0;
  const rpc = async (method, params) => {
    const response = await fetch(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    assert(response.ok, method);
    const data = await response.json();
    assert(data.jsonrpc === '2.0' && data.id === id && !data.error && data.result != null, method);
    return data.result;
  };
  const { entry, ...evidence } = await attachmentEntry(base, build.bytecode.object, rpc);
  console.error(JSON.stringify(evidence));
  console.log(JSON.stringify(entry, null, 2));
}
