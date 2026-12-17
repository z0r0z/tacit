// tools/pool-v2/deployment-entry.mjs against the Suite DeployPoolV2.s.sol returns today (15 members, three hasher parts
// among them), with a local JSON-RPC server for the chain. No network.
//   node tests/pool-v2-deployment-entry.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { keccak_256, bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';

const strip = (h) => String(h).replace(/^0x/, '').toLowerCase();
const kec = (...parts) => bytesToHex(keccak_256(hexToBytes(parts.map(strip).join(''))));
const utf = (s) => bytesToHex(new TextEncoder().encode(s));
const CREATEX = '0xba5ed099633d3b313e4d5f7bdc1305d3c28ba5ed';
const PROXY_HASH = '21c35dbe1b344a2488cf3321d6ce542f8e9f305544ff09e4993a62319a497c1f';
const deployer = '0x6967e9196cfeda6502d0910b66c528922411304f', tag = 'dev1', praxis = '0xcdcc309831cefbf3c0cb91d18012f35432d503f2';
const predict = (name) => {
  const salt = strip(deployer) + '00' + kec(utf(`tacit.pool-v2.${tag}.${name}`)).slice(0, 22);
  const proxy = kec('ff', CREATEX, kec('0'.repeat(24) + strip(deployer), salt), PROXY_HASH).slice(24);
  return '0x' + kec('d694', proxy, '01').slice(24);
};
// DeployPoolV2.Suite, in the order the script declares it
const FIELDS = [['deployer'], ['hasher', 'hasher'], ['hasherH2', 'hasher-h2'], ['hasherH3', 'hasher-h3'], ['hasherClimb', 'hasher-climb'], ['verifier', 'verifier'], ['pool', 'pool'],
  ['escrow', 'escrow'], ['escrowAdmin'], ['swapRouter', 'swap-router'], ['boxes', 'boxes'], ['adapter', 'praxis-adapter'], ['v2Router', 'v2-router'], ['praxis'], ['tacitBlocks']];
const ZERO = '0x' + '0'.repeat(40);
const suite = {};
for (const [f, salt] of FIELDS) suite[f] = salt ? predict(salt) : ZERO;
suite.deployer = deployer; suite.praxis = praxis; suite.escrowAdmin = '0x' + '12'.repeat(20); suite.v2Router = ZERO; suite.tacitBlocks = ZERO;

const CREATED = '0x' + bytesToHex(keccak_256(new TextEncoder().encode('ContractCreation(address)')));
const created = FIELDS.map(([f, salt]) => salt && suite[f] !== ZERO && f !== 'v2Router' ? f : null).filter(Boolean);
const record = (only = created) => ({
  chain: '11155111', commit: 'x',
  returns: { s: { value: '(' + FIELDS.map(([f]) => suite[f]).join(', ') + ')' } },
  receipts: only.map((f, i) => ({ status: '0x1', transactionHash: '0x' + String(i).padStart(64, '0'), blockNumber: '0x' + (1000 + i).toString(16),
    logs: [{ address: CREATEX, topics: [CREATED, '0x' + '0'.repeat(24) + strip(suite[f])] }] })),
});

// the chain: code everywhere, pool() pointing at the pool, praxis() at the PraxisPool; head 1100, finalized 1090 (the deployment blocks are 1000..)
function chain({ finalized = 1090 } = {}) {
  return http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; });
    req.on('end', () => {
      const { id, method, params } = JSON.parse(b);
      const word = (a) => '0x' + '0'.repeat(24) + strip(a);
      let result = null;
      if (method === 'eth_chainId') result = '0x' + (11155111).toString(16);
      else if (method === 'eth_getCode') result = /^0x[0-9a-f]+$/.test(params[1]) && parseInt(params[1], 16) < 1005 ? '0x' : '0x6001'; // the pool's first block is 1005 in the resumed case
      else if (method === 'eth_blockNumber') result = '0x44c';
      else if (method === 'eth_getBlockByNumber') result = { number: '0x' + (params[0] === 'finalized' ? finalized : 1100).toString(16) };
      else if (method === 'eth_call') {
        const sel = params[0].data.slice(0, 10);
        result = sel === '0x' + bytesToHex(keccak_256(new TextEncoder().encode('praxis()'))).slice(0, 8) ? word(suite.praxis) : word(suite.pool);
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
  });
}

async function run(rec, extra = [], srvOpts) {
  const srv = chain(srvOpts);
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const dir = mkdtempSync(tmpdir() + '/pool-v2-');
  const file = dir + '/run-latest.json';
  writeFileSync(file, JSON.stringify(rec));
  const p = spawn(process.execPath, ['tools/pool-v2/deployment-entry.mjs', file, `http://127.0.0.1:${srv.address().port}`, tag, ...extra], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((ok) => p.on('close', ok));
  srv.close();
  return { code, out, err };
}

let n = 0;
const t = async (name, f) => { await f(); n++; console.log(`ok - ${name}`); };

await t('the readback accepts the Suite the deploy script returns today', async () => {
  const r = await run(record());
  assert.equal(r.code, 0, `exit ${r.code}\n${r.err}`);
  const j = JSON.parse(r.out);
  assert.equal(j.contracts.pool.toLowerCase(), suite.pool);
  assert.equal(j.deployBlock, 1000 + created.indexOf('pool'));
});

await t('a resumed run (the pool landed in an earlier run, so its receipt is not in this record) is read back, not refused for a missing log', async () => {
  const r = await run(record(created.filter((f) => f !== 'pool' && f !== 'hasher')), ['--pool-block', '1005']);
  assert.equal(r.code, 0, `exit ${r.code}\n${r.err}`);
});

await t('a deployment block that is not final yet is refused (a reorg of it strands ETH shielded to the predicted address)', async () => {
  const r = await run(record(), [], { finalized: 990 });
  assert.notEqual(r.code, 0, 'the tool accepted a deployment that is above the finalized block');
  assert.match(r.err, /not finalized/);
  const ok = await run(record(), ['--allow-unfinalized'], { finalized: 990 });
  assert.equal(ok.code, 0, ok.err);
});

console.log(`${n} passed`);
