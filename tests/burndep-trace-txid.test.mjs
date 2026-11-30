// POST /reflection/burndep/trace takes the note to trace as { note: { txid, vout } }. The txid is a 32-byte hex id; it may arrive as 0x… or in upper case and is used as
// plain lower-case hex. The vout is a whole number from 0. Anything else is refused with a 400 before the explorer is asked a thing.
// The explorer is replaced by a recorder that answers "not found". A note that passes the checks therefore ends as the handler's explorer failure (a 502 that names the explorer's
// answer), and the recorder shows exactly which transaction the route went on to ask for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';

const API = 'https://esplora.test/api';
const ASSET = 'b'.repeat(64);
const TXID = 'a'.repeat(64);

function makeKv() {
  const m = new Map();
  return { async get(k, t) { return m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); } };
}

// One request to the route. Gives back the status, the JSON body and every URL the explorer was asked for.
async function trace(note) {
  const kv = makeKv();   // a new one each time: the route's rate limit is kept in it
  await kv.put(`asset:mainnet:${ASSET}`, JSON.stringify({ asset_id: ASSET, etch_txid: 'c'.repeat(64), etch_vout: 0, etched_at_height: 948242 }));
  const asked = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { asked.push(String(url)); return new Response('Transaction not found', { status: 404 }); };
  try {
    const req = new Request('https://api.test/reflection/burndep/trace?network=mainnet', {
      method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.0.0.9' }, body: JSON.stringify({ note, assetId: ASSET, maxDepth: 1 }),
    });
    const res = await worker.fetch(req, { REGISTRY_KV: kv, MAINNET_API: API, BURNDEP_TRACE_BUDGET_MS: '5000' }, { waitUntil() {} });
    return { status: res.status, body: await res.json(), asked };
  } finally { globalThis.fetch = realFetch; }
}

// A note that passes the checks: the explorer is asked for its transaction, and its "not found" comes back as a failed trace (not as a refusal).
function assertPassedOn(r, txid) {
  assert.equal(r.asked[0], `${API}/tx/${txid}`);
  assert.equal(r.status, 502);
  assert.equal(r.body.ok, false);
  assert.match(r.body.error, /^trace failed: .*404/);
}

test('a note with a plain txid and output 0 is passed on to the explorer', async () => {
  assertPassedOn(await trace({ txid: TXID, vout: 0 }), TXID);
});

test('a 0x prefix is dropped', async () => {
  assertPassedOn(await trace({ txid: '0x' + 'd'.repeat(64), vout: 2 }), 'd'.repeat(64));
});

test('upper-case hex is read as lower case', async () => {
  assertPassedOn(await trace({ txid: 'D'.repeat(64), vout: 2 }), 'd'.repeat(64));
});

const REFUSED = [
  ['no note at all', undefined],
  ['no txid', { vout: 0 }],
  ['an empty txid', { txid: '', vout: 0 }],
  ['a bare 0x', { txid: '0x', vout: 0 }],
  ['a txid one digit short', { txid: 'a'.repeat(63), vout: 0 }],
  ['a txid one digit long', { txid: 'a'.repeat(65), vout: 0 }],
  ['a stray character before a whole txid', { txid: 'g' + 'a'.repeat(64), vout: 0 }],
  ['a stray character after a whole txid', { txid: 'a'.repeat(64) + 'g', vout: 0 }],
  ['a txid that is not hex', { txid: 'g'.repeat(64), vout: 0 }],
  ['no vout', { txid: TXID }],
  ['a negative vout', { txid: TXID, vout: -1 }],
  ['a vout that is not a whole number', { txid: TXID, vout: 1.5 }],
  ['a vout that is not a number', { txid: TXID, vout: 'x' }],
];
for (const [why, note] of REFUSED) {
  test(`refused with a 400, and the explorer is never asked: ${why}`, async () => {
    const r = await trace(note);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /note\.\{txid,vout\} required/);
    assert.deepEqual(r.asked, []);
  });
}
