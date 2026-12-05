// own-nodes/block-hashes.py against a stand-in for bitcoind's REST interface: the record is SHA3-256 of each block's bytes, it only ever
// grows, a replaced block stops it without writing, and --verify names the first height that differs.
//
// Run: node --test tests/own-node-block-record.test.mjs   (needs python3)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../own-nodes/block-hashes.py', import.meta.url));
const sha3 = (b) => crypto.createHash('sha3-256').update(b).digest();
const block = (h, fork = '') => Buffer.from(`block ${h}${fork} `.repeat(20));
const chain = (n) => Array.from({ length: n }, (_, h) => block(h));
const record = (blocks) => Buffer.concat(blocks.map(sha3));

async function node(t) {
  const state = { blocks: chain(30) };
  const name = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const server = http.createServer((req, res) => {
    let m, body;
    if (req.url === '/rest/chaininfo.json') body = JSON.stringify({ blocks: state.blocks.length - 1 });
    else if ((m = /^\/rest\/blockhashbyheight\/(\d+)\.json$/.exec(req.url)) && state.blocks[m[1]]) body = JSON.stringify({ blockhash: name(state.blocks[m[1]]) });
    else if ((m = /^\/rest\/block\/([0-9a-f]{64})\.bin$/.exec(req.url))) body = state.blocks.find((b) => name(b) === m[1]);
    res.writeHead(body ? 200 : 404, { 'content-length': body ? Buffer.byteLength(body) : 0 });
    res.end(body);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'block-record-'));
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'record.bin');
  const run = (...args) => new Promise((ok) => {
    const p = spawn('python3', ['-I', script, '--rest', `http://127.0.0.1:${server.address().port}/rest`, '--out', file, ...args]);
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.resume();
    p.on('close', (code) => ok({ code, json: out ? JSON.parse(out) : null }));
  });
  return { state, file, run, read: () => fs.readFileSync(file) };
}

test('records every block up to the depth, then appends only the new ones', async (t) => {
  const n = await node(t);
  const first = await n.run('--depth', '5');
  assert.equal(first.code, 0);
  assert.equal(first.json.height, 24);
  assert.deepEqual(n.read(), record(chain(25)));
  assert.equal(first.json.bytes, 25 * 32);
  assert.equal(first.json.sha3_256, sha3(record(chain(25))).toString('hex'));

  n.state.blocks = chain(40);
  const second = await n.run('--depth', '5');
  assert.equal(second.json.height, 34);
  assert.deepEqual(n.read(), record(chain(35)));
  assert.equal(sha3(n.read().subarray(0, first.json.bytes)).toString('hex'), first.json.sha3_256, 'an older digest still matches its prefix');
});

test('a replaced block stops the record: nothing is written, and --verify names the height', async (t) => {
  const n = await node(t);
  await n.run('--depth', '5');
  const before = n.read();
  n.state.blocks = [...chain(20), ...Array.from({ length: 25 }, (_, i) => block(20 + i, ' other'))];
  const again = await n.run('--depth', '5');
  assert.equal(again.code, 2);
  assert.equal(again.json, null);
  assert.deepEqual(n.read(), before);
  const check = await n.run('--verify');
  assert.equal(check.code, 2);
  assert.equal(check.json.first_difference, 20);
  assert.deepEqual(n.read(), before);
});

test('a chain shorter than the record writes nothing', async (t) => {
  const n = await node(t);
  await n.run('--depth', '5');
  const before = n.read();
  n.state.blocks = chain(10);
  assert.equal((await n.run('--depth', '5')).code, 2);
  assert.deepEqual(n.read(), before);
});

test('part of an entry left by a cut-off run is dropped before appending', async (t) => {
  const n = await node(t);
  await n.run('--depth', '5');
  fs.appendFileSync(n.file, 'xyz');
  assert.equal((await n.run('--depth', '5')).code, 0);
  assert.deepEqual(n.read(), record(chain(25)));
});
