// POST /pin pins through Filebase only: a single raw block goes up as a CAR import and its CID is checked
// against the bytes, a larger file goes up as a plain object under a key derived from its bytes, and with
// no Filebase credentials nothing is pinned and nothing else is asked.
//   node tests/r2-pinata-filebase-pin.test.mjs
import assert from 'node:assert';
import crypto from 'node:crypto';
import worker from '../worker/src/index.js';

const b32 = (u8) => { const A = 'abcdefghijklmnopqrstuvwxyz234567'; let bits = 0, v = 0, o = ''; for (const b of u8) { v = (v << 8) | b; bits += 8; while (bits >= 5) { o += A[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) o += A[(v << (5 - bits)) & 31]; return o; };
const rawCid = (bytes) => 'b' + b32(Buffer.concat([Buffer.from([1, 0x55, 0x12, 0x20]), crypto.createHash('sha256').update(bytes).digest()]));
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const png = (size) => { const b = new Uint8Array(size); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); b.set(crypto.randomBytes(size - 8), 8); return b; };

const calls = [];
let carCid = null;   // what the stub echoes for a CAR import
globalThis.fetch = async (url, init = {}) => {
  const u = String(url?.url || url);
  calls.push({ url: u, method: init.method, headers: init.headers || {} });
  if (u.startsWith('https://s3.filebase.com/')) {
    if (init.headers?.['x-amz-meta-import'] === 'car') return new Response(null, { status: 200, headers: { 'x-amz-meta-cid': carCid } });
    return new Response(null, { status: 200, headers: { 'x-amz-meta-cid': 'QmFilebaseObject' + 'x'.repeat(30) } });
  }
  throw new Error(`unexpected fetch: ${u}`);
};

const kv = () => ({ m: new Map(), async get(k) { return this.m.get(k) ?? null; }, async put(k, v) { this.m.set(k, v); }, async delete(k) { this.m.delete(k); } });
const fb = { FILEBASE_KEY: 'k'.repeat(20), FILEBASE_SECRET: 's'.repeat(40), FILEBASE_BUCKET: 'bucket' };
const pin = async (bytes, env) => {
  const fd = new FormData();
  fd.append('file', new File([bytes], 'a.png', { type: 'image/png' }));
  return worker.fetch(new Request('https://api.test/pin', { method: 'POST', body: fd }), { UPLOAD_KV: kv(), ...env }, { waitUntil() {} });
};
let n = 0; const ok = (c, m) => { assert.ok(c, m); console.log('ok  -', m); n++; };

{
  const small = png(1000);
  carCid = rawCid(small);
  calls.length = 0;
  const res = await pin(small, fb);
  const j = await res.json();
  ok(res.status === 200 && j.cid === rawCid(small), `a small file is pinned as one raw block (${res.status} ${j.cid})`);
  ok(calls.length === 1 && calls[0].url === `https://s3.filebase.com/bucket/${rawCid(small)}`, 'with one CAR import keyed by its CID');
}
{
  const small = png(1000);
  carCid = 'bafkreiwrongwrongwrongwrongwrongwrongwrongwrongwrongwrong';
  calls.length = 0;
  const res = await pin(small, fb);
  ok(res.status === 502, `a CID that does not match the bytes is refused (${res.status})`);
  ok(calls.every((c) => c.url.startsWith('https://s3.filebase.com/')), 'and no other pin service is asked');
}
{
  const big = png(300 * 1024);
  calls.length = 0;
  const res = await pin(big, fb);
  const j = await res.json();
  ok(res.status === 200 && j.cid.startsWith('QmFilebaseObject') && j.size === big.length, `a file over one block is pinned as an object (${res.status})`);
  ok(calls.length === 1 && calls[0].url === `https://s3.filebase.com/bucket/blob/${sha(big)}` && !calls[0].headers['x-amz-meta-import'], 'under a key derived from its bytes');
}
{
  calls.length = 0;
  const res = await pin(png(1000), { PINATA_JWT: 'left-over' });
  ok(res.status === 500 && calls.length === 0, `without Filebase credentials nothing is pinned or fetched (${res.status})`);
}
console.log(`${n} ok`);
process.exit(0);
