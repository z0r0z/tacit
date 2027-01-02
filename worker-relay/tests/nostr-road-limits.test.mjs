// The keeper's Nostr road (src/lib/evm-pool-keeper-nostr.js): each envelope reaches the gateway under an address made from its event's key,
// and the road as a whole takes a bounded number of envelopes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeNostrRoad, envelopeAddr } from '../src/lib/evm-pool-keeper-nostr.js';
import { makeRequestEvent } from '../../dapp/route-nostr.js';

const KID = 'a1b2c3d4';
// an envelope whose key id is KID (bytes 1..4, dapp/route-nostr.js kidOfEnvelope)
const envelope = () => { const b = new Uint8Array(120); b.set(Buffer.from(KID, 'hex'), 1); return b; };

class FakeWS {
  static last = null;
  constructor() { FakeWS.last = this; this.sub = null; setTimeout(() => this.onopen?.(), 0); }
  send(m) { const x = JSON.parse(m); if (x[0] === 'REQ') this.sub = x[1]; }
  close() {}
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test('an envelope address is made from the event key, is stable and differs between keys', () => {
  const a = envelopeAddr('aa'.repeat(32)), b = envelopeAddr('bb'.repeat(32));
  assert.match(a, /^10\.\d+\.\d+\.\d+$/);
  assert.equal(a, envelopeAddr('aa'.repeat(32)));
  assert.notEqual(a, b);
});

test('each envelope reaches the gateway under its own address, and the road caps the total', async () => {
  const bytes = envelope();
  const seen = [];
  const take = (req, res) => { seen.push(req.headers['cf-connecting-ip']); res.writeHead(429); res.end(); return true; };
  let ms = 0;
  const road = makeNostrRoad({ take, kidHex: KID, relays: ['wss://x'], WS: FakeWS, minBits: 0, roadPerMin: 60, roadBurst: 3, clock: () => ms }).start();
  await tick();
  const ws = FakeWS.last, subId = ws.sub;
  assert.ok(subId, 'the road subscribed');
  for (let i = 0; i < 5; i++) ws.onmessage({ data: JSON.stringify(['EVENT', subId, await makeRequestEvent(bytes, { bits: 0 })]) });
  await tick(30);
  assert.equal(seen.length, 3, 'the road takes its burst, then refuses');
  assert.equal(new Set(seen).size, 3, 'each envelope has its own address');
  assert.ok(seen.every((a) => /^10\./.test(a)));
  ms += 60_000;
  ws.onmessage({ data: JSON.stringify(['EVENT', subId, await makeRequestEvent(bytes, { bits: 0 })]) });
  await tick(30);
  assert.equal(seen.length, 4, 'the road refills');
  road.stop();
});
