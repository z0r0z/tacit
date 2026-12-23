// The monitor's verdicts on our own node box (src/lib/node-box-health.js): what pages (critical) and what only warns, with the edges of every
// threshold, that Bitcoin is not watched until NODE_BOX_BTC says it is wanted (its first sync takes a day and must not page), and that the health
// read retries before it calls the box unreachable and reads the body of a 503.
// Run: node --test tests/node-box-health.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeBoxVerdict, nodeGatewayVerdict, fetchHealth, NODE_BOX } from '../src/lib/node-box-health.js';

const healthy = (o = {}) => ({ ok: true, eth: { head: 26_519_000, ageSec: 8 }, disk: { usedPct: 59 }, btc: { tip: 978_100, syncing: false, tipAgeSec: 300, indexBehind: 0 }, ...o });
const levels = (v) => v.alerts.map((a) => a.level);

test('a healthy box says nothing and logs what it saw', () => {
  const v = nodeBoxVerdict(healthy(), { btc: true });
  assert.deepEqual(v.alerts, []);
  assert.match(v.log, /eth 8s behind, disk 59%, btc tip 978100 \(5 min old\), index 0 behind/);
});

test('an unreadable or unreachable box is critical', () => {
  const v = nodeBoxVerdict(null);
  assert.deepEqual(levels(v), ['critical']); assert.match(v.alerts[0].msg, /unreachable/);
});

test('Ethereum: warns from 120 s, pages from 600 s, and a missing or failed head pages', () => {
  const eth = (ageSec) => levels(nodeBoxVerdict(healthy({ eth: { head: 1, ageSec } })));
  assert.deepEqual(eth(119), []); assert.deepEqual(eth(120), ['warning']); assert.deepEqual(eth(599), ['warning']); assert.deepEqual(eth(600), ['critical']);
  assert.deepEqual(levels(nodeBoxVerdict(healthy({ eth: { error: 'unreachable' } }))), ['critical']);
  assert.deepEqual(levels(nodeBoxVerdict(healthy({ eth: undefined }))), ['critical']);
  assert.match(nodeBoxVerdict(healthy({ eth: { head: 1, ageSec: 700 } })).alerts[0].msg, /12 min old/);
});

test('disk: warns from 85%, pages from 93%; a box without the probe is logged, not alerted', () => {
  const disk = (usedPct) => levels(nodeBoxVerdict(healthy({ disk: { usedPct } })));
  assert.deepEqual(disk(84), []); assert.deepEqual(disk(85), ['warning']); assert.deepEqual(disk(92), ['warning']); assert.deepEqual(disk(93), ['critical']); assert.deepEqual(disk(100), ['critical']);
  for (const d of [undefined, { usedPct: null }]) { const v = nodeBoxVerdict(healthy({ disk: d })); assert.deepEqual(v.alerts, []); assert.match(v.log, /disk not reported/); }
});

test('Bitcoin is not watched until it is wanted: its first sync, a stalled index or an old tip raise nothing without NODE_BOX_BTC', () => {
  const syncing = healthy({ btc: { tip: 700_000, syncing: true, progress: 0.45, tipAgeSec: 1e9, indexBehind: null } });
  assert.deepEqual(nodeBoxVerdict(syncing).alerts, []);
  assert.match(nodeBoxVerdict(syncing).log, /btc syncing 45\.0%.*bitcoin not watched/);
  assert.deepEqual(nodeBoxVerdict(healthy({ btc: { error: 'unreachable' } })).alerts, []);
  assert.deepEqual(levels(nodeBoxVerdict(syncing, { btc: true })), ['warning'], 'once wanted, a node that is syncing again warns');
});

test('Bitcoin once wanted: a missing node or index pages, the index warns from 4 blocks behind and pages past 18, the tip warns at 2 h and pages at 4 h', () => {
  const b = (btc) => levels(nodeBoxVerdict(healthy({ btc: { tip: 1, syncing: false, tipAgeSec: 60, indexBehind: 0, ...btc } }), { btc: true }));
  assert.deepEqual(b({}), []);
  assert.deepEqual(b({ indexBehind: 3 }), []); assert.deepEqual(b({ indexBehind: 4 }), ['warning']); assert.deepEqual(b({ indexBehind: 18 }), ['warning']); assert.deepEqual(b({ indexBehind: 19 }), ['critical']);
  assert.deepEqual(b({ indexBehind: null }), ['critical'], 'electrs not answering');
  assert.deepEqual(b({ tipAgeSec: 7199 }), []); assert.deepEqual(b({ tipAgeSec: 7200 }), ['warning']); assert.deepEqual(b({ tipAgeSec: 14_399 }), ['warning']); assert.deepEqual(b({ tipAgeSec: 14_400 }), ['critical']);
  assert.deepEqual(levels(nodeBoxVerdict(healthy({ btc: { error: 'unreachable' } }), { btc: true })), ['critical']);
  assert.deepEqual(levels(nodeBoxVerdict(healthy({ btc: undefined }), { btc: true })), ['critical']);
});

test('several problems are all reported, each at its own level', () => {
  const v = nodeBoxVerdict(healthy({ eth: { head: 1, ageSec: 900 }, disk: { usedPct: 90 } }));
  assert.deepEqual(levels(v).sort(), ['critical', 'warning']);
});

test('the browser gateway being down or stale is a warning, never a page', () => {
  assert.deepEqual(levels(nodeGatewayVerdict(null)), ['warning']);
  assert.deepEqual(levels(nodeGatewayVerdict({ ok: true, eth: { error: 'unreachable' } })), ['warning']);
  assert.deepEqual(levels(nodeGatewayVerdict({ ok: true, eth: { head: 1, ageSec: 299 } })), []);
  assert.deepEqual(levels(nodeGatewayVerdict({ ok: true, eth: { head: 1, ageSec: 300 } })), ['warning']);
  assert.match(nodeGatewayVerdict({ ok: true, eth: { head: 1, ageSec: 12 } }).log, /eth 12s behind/);
});

test('fetchHealth: reads the body of a 503, retries a failure and a bad body, waits between tries, and gives null after the last', async () => {
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  const res = (body, status = 200) => ({ status, json: async () => (typeof body === 'string' ? JSON.parse(body) : body) });
  assert.deepEqual(await fetchHealth('https://x', { fetchImpl: async () => res({ ok: false, eth: { ageSec: 3 } }, 503), sleep }), { ok: false, eth: { ageSec: 3 } }, 'a 503 with a body is an answer');
  assert.deepEqual(waits, []);
  let n = 0;
  const flaky = async () => { n++; if (n === 1) throw new Error('ECONNRESET'); if (n === 2) return res('not json'); return res({ ok: true }); };
  assert.deepEqual(await fetchHealth('https://x', { fetchImpl: flaky, sleep, waitMs: 4000 }), { ok: true });
  assert.equal(n, 3); assert.deepEqual(waits, [4000, 4000]);
  let m = 0; waits.length = 0;
  assert.equal(await fetchHealth('https://x', { fetchImpl: async () => { m++; throw new Error('down'); }, sleep, tries: 3 }), null);
  assert.equal(m, 3); assert.equal(waits.length, 2, 'no wait after the last try');
  assert.equal(await fetchHealth('https://x', { fetchImpl: async () => res([1]), sleep, tries: 1 }), null, 'an array is not a health body');
  const urls = []; await fetchHealth('https://node.example/', { fetchImpl: async (u) => { urls.push(u); return res({ ok: true }); }, sleep });
  assert.deepEqual(urls, ['https://node.example//health'], 'the caller passes the base without a trailing slash');
});

test('the thresholds are the ones the box was sized for', () => {
  assert.equal(NODE_BOX.diskWarnPct, 85); assert.equal(NODE_BOX.diskCriticalPct, 93); assert.equal(NODE_BOX.ethWarnSecs, 120); assert.equal(NODE_BOX.ethCriticalSecs, 600);
});
