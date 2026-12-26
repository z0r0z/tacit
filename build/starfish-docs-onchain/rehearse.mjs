// A rehearsal on a LOCAL anvil (a fresh chain on this computer; no network, no real funds): deploys every chunk and the wrapper from the
// plan's own transaction data, then reads the page back and compares it byte for byte with what build.mjs makes.
//   (cd build/starfish-docs-onchain && forge build --use <solc 0.8.37>)     # once, for the wrapper's bytecode
//   node build/starfish-docs-onchain/rehearse.mjs
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from './build.mjs';
import { wrapperData } from './plan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = 18000 + Math.floor(Math.random() * 1000);
const URL_ = `http://127.0.0.1:${PORT}`;
const anvil = spawn('anvil', ['--port', String(PORT), '--silent'], { stdio: 'ignore' });
const stop = () => { try { anvil.kill(); } catch { /* gone */ } };
process.on('exit', stop);

let id = 0;
const rpc = async (method, params = []) => {
  const r = await (await fetch(URL_, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${r.error.message}`);
  return r.result;
};
for (let i = 0; i < 50; i++) { try { await rpc('eth_chainId'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

try {
  const { html, manifest, plan } = build();
  const [from] = await rpc('eth_accounts');
  const create = async (data) => {
    const hash = await rpc('eth_sendTransaction', [{ from, data, gas: '0x' + (16_000_000).toString(16) }]);
    const rc = await rpc('eth_getTransactionReceipt', [hash]);
    if (rc.status !== '0x1' || !rc.contractAddress) throw new Error('a creation failed');
    return { address: rc.contractAddress, gas: parseInt(rc.gasUsed, 16) };
  };
  const chunks = []; let gas = 0;
  for (const c of plan) {
    const r = await create('0x' + c.initcode.toString('hex'));
    const code = Buffer.from((await rpc('eth_getCode', [r.address, 'latest'])).slice(2), 'hex');
    if (code[0] !== 0 || manifest.chunks.plan[c.n - 1].runtimeCodehash !== '0x' + (await import('@noble/hashes/sha3')).keccak_256(code).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '')) throw new Error(`chunk ${c.n}: the code on chain is not the planned runtime`);
    chunks.push(r.address); gas += r.gas;
    console.log(`chunk ${c.n}: ${r.address}  ${r.gas} gas`);
  }
  const art = JSON.parse(readFileSync(join(HERE, 'forge-out', 'StarfishDocs8244.sol', 'StarfishDocs8244.json'), 'utf8'));
  const w = await create(wrapperData(chunks, manifest.keccak256, art.bytecode.object));
  gas += w.gas;
  console.log(`wrapper: ${w.address}  ${w.gas} gas`);
  // html() = 0x33c34ac3, an abi-encoded string
  const ret = Buffer.from((await rpc('eth_call', [{ to: w.address, data: '0x33c34ac3', gas: '0x1fffffff' }, 'latest'])).slice(2), 'hex');
  const len = Number(BigInt('0x' + ret.subarray(32, 64).toString('hex')));
  const served = ret.subarray(64, 64 + len);
  if (!served.equals(html)) throw new Error('html() is not the page');
  console.log(`html() returned the page: ${served.length} bytes, identical to what build.mjs makes now. Total gas ${gas}.`);
} finally { stop(); }
