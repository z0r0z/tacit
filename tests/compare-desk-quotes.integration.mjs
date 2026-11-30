// Run inside the Tacit repository. The HTTP handlers are the project's desk code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createECDH } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeBtcSwapDesk } from '../dapp/btcswap-desk.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../btcswap-desk/compare-quotes.mjs', import.meta.url));
const asset = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const units = n => String(BigInt(n) * 100000000n);

async function listen(t, feeBps) {
  const keys = createECDH('secp256k1');
  const pub = keys.generateKeys(undefined, 'compressed');
  const id = 'ab'.repeat(32), stored = [], requests = [];
  const desk = makeBtcSwapDesk({
    btc: { wallet: { pub } }, now: () => Math.floor(Date.now() / 1000),
    policy: { asset, minAmount: '1', maxAmount: units(200), feeBps, flatFee: 0n },
    store: { list: async () => [] }, quotes: { put: async q => stored.push(q) },
    inventory: { notes: async () => [{ txid: id, vout: 0, amount: units(200) }] },
    tracking: async () => new Map([[id + ':0', 'tracked']]),
  });
  const srv = createServer(async (req, res) => {
    requests.push([req.method, req.url]);
    let data = '';
    for await (const chunk of req) data += chunk;
    const r = await desk.handle({ method: req.method, path: req.url, body: data ? JSON.parse(data) : undefined });
    res.writeHead(r.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(r.body));
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => new Promise(resolve => { srv.close(resolve); srv.closeAllConnections(); }));
  return { config: { url: 'http://127.0.0.1:' + srv.address().port, deskPub: pub.toString('hex') }, stored, requests };
}

test('CLI compares two local Tacit desks and reports when the floor excludes both', async t => {
  const a = await listen(t, 700), b = await listen(t, 500);
  const dir = await mkdtemp(join(tmpdir(), 'tacit-quotes-')), file = join(dir, 'config.json');
  t.after(async () => { await unlink(file); await rmdir(dir); });
  const config = { amount: units(100), minOut: units(90), minValiditySecs: 60, maxHolderBlocks: 288, desks: [a.config, b.config] };
  await writeFile(file, JSON.stringify(config));
  const { stdout } = await exec(process.execPath, [cli, file]).catch(e => { throw Error(e.stdout || e.message); });
  const result = JSON.parse(stdout);
  assert.deepEqual(result.quotes.map(q => q.out), [units(95), units(93)]);
  assert.deepEqual(result.quotes.map(q => q.id), [b.stored[0].id, a.stored[0].id]);
  for (const d of [a, b]) assert.deepEqual(d.requests, [['GET','/info'], ['POST','/quote']]);
  await writeFile(file, JSON.stringify({ ...config, minOut: units(96) }));
  await assert.rejects(exec(process.execPath, [cli, file]), e => {
    assert.equal(e.code, 2);
    const denied = JSON.parse(e.stdout);
    assert.equal(denied.quotes.length, 0);
    assert.equal(denied.excluded.length, 2);
    return true;
  });
  for (const d of [a, b]) assert.equal(d.stored.length, 1);
});
