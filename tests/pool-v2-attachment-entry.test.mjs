// Explicit offline suite. Requires the pinned adapter build, see tools/pool-v2/attachment-entry.md.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { attachmentEntry } from '../tools/pool-v2/attachment-entry.mjs';
import { ASSET } from '../dapp/pool-v2/model.js';
import { bytesToHex, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

const artifact = process.env.ADAPTER_ARTIFACT || 'contracts/poolv2/out/TaxisV2Adapter.sol/TaxisV2Adapter.json';
const creation = JSON.parse(readFileSync(artifact)).bytecode.object;
const pool = '0x0000000000001a8f284750553c1c010e80aa98f8';
const gate = '0x7fd879902e2948a64a63d27d80f1102765cce1c0';
const lock = '0xe09d4a69928b3cf70dc8809a062215b1864e90a4';
const vault = '0x7f9647d9a6e8bce0cc3e792728f4cab081439dd2';
const token = '0x' + '44'.repeat(20), impl = '0x' + '55'.repeat(20);
// Synthetic class. Asset from Python hashlib, adapter from cast abi-encode and cast keccak.
const asset = '50351758248107750833022082813486237896274509209118465148146140967462708707353';
const adapter = '0xc49c825bd75db3cda5482a3288d20a2d88214f3f';
const base = { chainId: 1, saltTag: 'v1', verifier: 'ceremony', deployBlock: 900,
  deployer: '0x68575B073DE49a94e3E3ACf6F3A0d6E3b66267C7', contracts: { pool, adapter: null, escrow: 'retained' },
  taxisGate: null, txbtcAsset: null, logStep: 2000, read: { tokenOf: { [ASSET.ETH]: '0x' + '00'.repeat(20) } } };
const block = { number: '0x400', hash: '0x' + 'de'.repeat(32) };
const word = n => BigInt(n).toString(16).padStart(64, '0');
const calls = new Map();
function add(to, sig, result, ...args) {
  const data = '0x' + bytesToHex(keccak_256(Buffer.from(sig))).slice(0, 8) + args.map(word).join('');
  calls.set(to + data, { to, sig, result: '0x' + word(result) });
}
for (const [to, entries] of [
  [gate, { KIND: 2, LOCK_VERSION: 1, vault, lock, CLASS: 17 }],
  [lock, { gate, vault }], [vault, { lock, implementation: impl }], [impl, { vault }],
  [token, { vault, decimals: 8, classId: 17 }],
  [adapter, { pool, gate, vault, lock, token, asset, classId: 17, commits: 1 }],
]) for (const [name, value] of Object.entries(entries)) add(to, name + '()', value);
add(vault, 'wrapper(uint256)', token, 17);
add(pool, 'assetOfToken(address)', asset, token);
add(pool, 'tokenOf(uint256)', token, asset);
add(pool, 'unitOf(uint256)', 1, asset);

function chain(change = () => undefined) {
  let selected;
  return async (method, params) => {
    if (method === 'eth_chainId') return change(method) ?? '0x1';
    if (method === 'eth_getBlockByNumber') {
      assert.deepEqual(params, ['finalized', false]);
      selected = change(method) ?? block;
      return selected;
    }
    assert.deepEqual(params[1], { blockHash: selected.hash, requireCanonical: true });
    if (method === 'eth_getCode') return change(method, params[0]) ??
      (params[0] === token ? '0x363d3d373d3d3d363d73' + impl.slice(2) + '5af43d82803e903d91602b57fd5bf3' : '0x6001');
    assert.equal(method, 'eth_call');
    const { to, data } = params[0];
    const { sig, result } = calls.get(to + data);
    return change(sig, to) ?? result;
  };
}

test('first attachment, earlier registration and repeat readback preserve the original entry', async () => {
  const before = structuredClone(base);
  const result = await attachmentEntry(base, creation, chain());
  assert.deepEqual(base, before);
  assert.deepEqual(result, { block, token, adapter, unchanged: false, entry: {
    ...before, contracts: { ...before.contracts, adapter }, taxisGate: gate, txbtcAsset: asset,
    read: { tokenOf: { ...before.read.tokenOf, [asset]: token } },
  } });
  assert.deepEqual(await attachmentEntry(result.entry, creation, chain()), { ...result, unchanged: true });
});

test('repeat accepts checksummed addresses without rewriting them, but rejects conflicting values', async () => {
  const { entry } = await attachmentEntry(base, creation, chain());
  entry.contracts.adapter = '0xc49C825BD75dB3cDa5482a3288d20a2d88214f3f';
  entry.taxisGate = '0x7FD879902e2948A64a63D27d80f1102765ccE1c0';
  const before = structuredClone(entry);
  const result = await attachmentEntry(entry, creation, chain());
  assert.equal(result.unchanged, true);
  assert.deepEqual(result.entry, before);
  for (const delta of [{ contracts: { ...entry.contracts, adapter: gate } }, { taxisGate: lock },
    { txbtcAsset: '5' }, { read: base.read }, { read: { tokenOf: { ...base.read.tokenOf, [asset]: lock } } }]) {
    await assert.rejects(attachmentEntry({ ...entry, ...delta }, creation, chain()));
  }
});

const names = new Map(Object.entries({ gate, lock, vault, token, impl, adapter, pool }).map(([name, addr]) => [addr, name]));
for (const { to, sig } of calls.values()) {
  test('reject incorrect ' + names.get(to) + '.' + sig, async () => {
    let injected = false;
    const rpc = chain((s, target) => {
      if (s !== sig || target !== to) return;
      injected = true;
      return '0x' + word(0);
    });
    await assert.rejects(attachmentEntry(base, creation, rpc));
    assert(injected);
  });
}

for (const [label, sig, target, replacement] of [
  ['wrong chain', 'eth_chainId', null, '0x2'],
  ['malformed block hash', 'eth_getBlockByNumber', null, { ...block, hash: '0x12' }],
  ['noncanonical height', 'eth_getBlockByNumber', null, { ...block, number: '0x0400' }],
  ['early block', 'eth_getBlockByNumber', null, { ...block, number: '0x1' }],
  ['no wrapper', 'wrapper(uint256)', vault, '0x' + word(0)],
  ['unlisted', 'assetOfToken(address)', pool, '0x' + word(0)],
  ['listed but adapter missing', 'eth_getCode', adapter, '0x'],
  ['wrong clone', 'eth_getCode', token, '0x6001'],
  ['wrong unit', 'unitOf(uint256)', pool, '0x' + word(2)],
  ['malformed return', 'tokenOf(uint256)', pool, token],
  ['wrong adapter gate', 'gate()', adapter, '0x' + word(lock)],
  ['wrong asset', 'asset()', adapter, '0x' + word(5)],
  ['wrong class', 'classId()', token, '0x' + word(18)],
  ['wrong exit mode', 'commits()', adapter, '0x' + word(0)],
]) test(label, async () => {
  const rpc = chain((s, to) => s === sig && (!target || to === target) ? replacement : undefined);
  await assert.rejects(attachmentEntry(base, creation, rpc));
});

test('reject stale or partially edited entries and unpinned builds', async () => {
  for (const delta of [{ saltTag: 'v2' }, { deployer: lock }, { read: { tokenOf: { [ASSET.ETH]: token } } },
    { txbtcAsset: '5' }, { taxisGate: gate }, { contracts: { pool: lock, adapter: null } },
    { deployBlock: 0 }, { verifier: 'dev' }, { chainId: 11155111 }, { read: { tokenOf: { ...base.read.tokenOf, [asset]: lock } } }]) {
    await assert.rejects(attachmentEntry({ ...base, ...delta }, creation, chain()));
  }
  await assert.rejects(attachmentEntry(base, creation + '00', chain()), /creation code/);
});

test('CLI emits a candidate only after the last check succeeds', async t => {
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { mkdtempSync, writeFileSync, rmSync, symlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(tmpdir() + '/attachment-entry-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = dir + '/base.json';
  writeFileSync(file, JSON.stringify(base));
  const linked = dir + '/linked.mjs';
  symlinkSync(new URL('../tools/pool-v2/attachment-entry.mjs', import.meta.url), linked);
  let rpc = chain(), response = {};
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const { id, method, params } = JSON.parse(body);
    const result = await rpc(method, params);
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result, ...response }));
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const run = (script = 'tools/pool-v2/attachment-entry.mjs') => promisify(execFile)(process.execPath, [script, file,
    'http://127.0.0.1:' + server.address().port, artifact]);
  const { stdout, stderr } = await run();
  assert.equal(JSON.parse(stdout).txbtcAsset, asset);
  assert.deepEqual(JSON.parse(stderr).block, block);
  assert.deepEqual(await run(linked), { stdout, stderr });
  for (response of [{ id: -1 }, { jsonrpc: '1.0' }, { error: { code: -1, message: 'unavailable' } }, { result: null }]) {
    await assert.rejects(run(linked), err => err.code === 1 && err.stdout === '' && err.stderr.includes('eth_chainId'));
  }
  response = {};
  rpc = chain(sig => sig === 'commits()' ? '0x' + word(0) : undefined);
  await assert.rejects(run(), err => err.code === 1 && err.stdout === '' && err.stderr.includes('commits()'));
  assert.deepEqual(JSON.parse(readFileSync(file)), base);
});
