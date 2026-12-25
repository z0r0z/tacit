// The one-file dapp's RPC reader sets aside, for a few minutes, an endpoint the browser cannot reach at all (a CORS refusal shows as a TypeError),
// so it is not asked on every read; it is still asked when nothing else is left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonRpc, readEach, onlyBacking } from '../build/tacit-v2-dapp/src/rpc.js';

const ok = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result }) });

test('an endpoint that throws a TypeError is set aside; one that answers an HTTP error is not', async () => {
  const asked = [];
  const fetchImpl = async (u) => { asked.push(new URL(u).host); if (u.includes('cors')) throw new TypeError('Failed to fetch'); if (u.includes('busy')) return { ok: false, status: 503, json: async () => ({}) }; return ok('0x1'); };
  const urls = ['https://cors.example/', 'https://busy.example/', 'https://good.example/'];
  const rpc = jsonRpc(urls, { fetchImpl });
  for (let i = 0; i < 6; i++) assert.equal(await rpc('eth_blockNumber'), '0x1');
  assert.equal(asked.filter((h) => h === 'cors.example').length, 1, 'asked once, then set aside');
  assert.ok(asked.filter((h) => h === 'busy.example').length > 1, 'an HTTP error is not a reason to set it aside');
  const each = await readEach(urls, 'eth_blockNumber', [], { fetchImpl });
  assert.deepEqual(each.map((x) => x.host), ['busy.example', 'good.example']);
});

test('when every endpoint is set aside, they are all asked again', async () => {
  let n = 0;
  const fetchImpl = async () => { n++; throw new TypeError('Failed to fetch'); };
  const rpc = jsonRpc(['https://gone1.example/', 'https://gone2.example/'], { fetchImpl });
  await assert.rejects(rpc('eth_blockNumber'));
  await assert.rejects(rpc('eth_blockNumber'));
  assert.equal(n, 4);
});

test('an endpoint only the registry lists can back a trusted answer, never outvote it or stand in for it', () => {
  const urls = ['https://a.example/', 'https://b.example/', 'https://x.example/', 'https://y.example/', 'https://z.example/'];
  const trusted = new Set(urls.slice(0, 2)), good = '0x' + '11'.repeat(32), evil = '0x' + '22'.repeat(32);
  assert.deepEqual(onlyBacking(urls, trusted, [good, good, evil, evil, evil]), [good, good, null, null, null]);
  assert.deepEqual(onlyBacking(urls, trusted, [good, null, good, evil, null]), [good, null, good, null, null]);
  assert.deepEqual(onlyBacking(urls, trusted, [null, null, evil, evil, evil]), [null, null, null, null, null]);
  assert.deepEqual(onlyBacking(urls, trusted, [good, evil, evil, evil, evil]), [good, evil, null, null, null]);
});
