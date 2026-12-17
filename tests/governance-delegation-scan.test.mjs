// Counting the TAC delegated to an address (worker/src/governance.js delegatorsOf). The index of everyone who ever pointed at a delegate is read
// a page at a time and what was counted is kept per proposal and delegate, so entries that cannot count (no delegation in force, nothing held at the
// snapshot block) never push real delegators out of the count, and a count that is not whole yet is never used.
//   - real delegators sorting after hundreds of junk index entries are all counted
//   - a vote waits (503, `counting`, nothing recorded) until the count is whole, then counts the full weight; later votes read one key
//   - two requests counting the same delegate at once reach the same result
//   - a delegate with only junk entries, and one with more than 100 real delegators (the 100 largest, reported as truncated)
//   - opening a proposal by delegation waits the same way, and a take-back since the count started is not counted
//   - the work of one request stays bounded and a junk entry is read once
// Real Ethereum signatures and the real worker module; the chain reads and storage are stubbed. GOV_MODULE=<path> runs it against another copy.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';

const { buildGovernance, govDelegateMessage, govEthProposeMessage } = await import(process.env.GOV_MODULE || '../worker/src/governance.js');

const enc = (s) => new TextEncoder().encode(s);
const TAC = 100_000_000n;
const E18 = 10n ** 18n;
const NET = 'mainnet';
const TOKEN = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';

const people = {};
const person = (name) => {
  if (people[name]) return people[name];
  const priv = sha256(enc(`gov-delegation-scan-${name}`));
  const addr = '0x' + bytesToHex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(12));
  return (people[name] = { name, priv, addr });
};
const signFor = async (who, msg) => {
  const m = enc(msg);
  const digest = keccak_256(concatBytes(enc(`\x19Ethereum Signed Message:\n${m.length}`), m));
  const sig = await secp.signAsync(digest, who.priv);
  return '0x' + sig.toCompactHex() + (27 + sig.recovery).toString(16);
};

// storage with the cursor and page size of Workers KV, and a count of what a request does to it
const ops = { get: 0, list: 0, put: 0, dr: 0, dKey: 0 };
const resetOps = () => { for (const k of Object.keys(ops)) ops[k] = 0; };
const putLog = [];
let failPut = null;      // (key) => true makes that write throw
let onLatestRead = null; // called when the balance now is read, to move the clock while a request is in flight
function kv() {
  const m = new Map();
  return {
    _m: m,
    async get(k, type) { ops.get++; if (k.startsWith('gov:d:')) ops.dKey++; const v = m.get(k); if (v === undefined) return null; return type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { ops.put++; if (failPut && failPut(k)) throw new Error('write failed'); putLog.push([k, v]); m.set(k, typeof v === 'string' ? v : String(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix, limit, cursor } = {}) {
      ops.list++; if (prefix && prefix.startsWith('gov:dr:')) ops.dr++;
      const all = [...m.keys()].filter((k) => !prefix || k.startsWith(prefix)).sort();
      const from = cursor ? Number(cursor) : 0, n = limit || 1000;
      const keys = all.slice(from, from + n).map((name) => ({ name }));
      const complete = from + n >= all.length;
      return complete ? { keys, list_complete: true } : { keys, list_complete: false, cursor: String(from + n) };
    },
  };
}
const env = { REGISTRY_KV: kv(), UPLOAD_KV: kv(), PINATA_JWT: 'x', DAILY_LIMIT: '1000', GOV_TAC_ERC20_MAINNET: TOKEN };
const HEAD = 5000, SNAP = HEAD - 12, snapTag = '0x' + SNAP.toString(16);
const snap = {}, latest = {};
let snapReads = {};       // address -> times its snapshot balance was read
let unreadable = new Set();
const hex32 = (tac) => '0x' + (BigInt(tac) * E18).toString(16).padStart(64, '0');
const addrOf = (data) => '0x' + data.slice(-40);

const gov = buildGovernance({
  jsonResponse: (obj, status = 200) => ({ status, body: obj }),
  safeInt: (v, fb, { min = -Infinity, max = Infinity } = {}) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fb; },
  secp, PEDERSEN_H: null, PEDERSEN_ZERO: null,
  verifySchnorr: () => false, decodeCeremonyEligibilityEnvelope: () => ({ ok: false, reason: 'not used' }), bpRangeAggVerify: () => false,
  commitmentForUtxo: async () => { throw new Error('not used'); }, verifyTacAncestry: async () => ({ ok: false }),
  apiJson: async () => ({}), chainOutspendProbe: async () => ({ spent: false }),
  fetchTipHeight: async () => 1000, hash160: () => new Uint8Array(20),
  ethCall: async (_n, _to, data) => { if (onLatestRead) onLatestRead(); return addrOf(data) in latest ? hex32(latest[addrOf(data)]) : hex32(0); },
  keccak256: keccak_256,
  ethBlockNumber: async () => HEAD,
  ethRpc: async () => null,
  ethCallAt: async (_e, _n, _to, data, tag) => {
    if (tag !== snapTag) return null;
    const a = addrOf(data);
    snapReads[a] = (snapReads[a] || 0) + 1;
    if (unreadable.has(a)) return null;
    return a in snap ? hex32(snap[a]) : hex32(0);
  },
  pinFileToIpfs: async () => ({ cid: 'bafyfake' }),
  filebaseConfigured: () => true,
  CANONICAL_TAC_ASSET_ID_HEX: '00'.repeat(32),
});

const REAL_NOW = Date.now.bind(Date);
let off = 0;
Date.now = () => REAL_NOW() + off * 1000;
const advance = (s) => { off += s; };
const nowS = () => Math.floor(Date.now() / 1000);

const mkReq = (method, body) => ({ method, headers: { get: () => null }, json: async () => body });
const call = (method, path, body) => gov.handle(mkReq(method, body), env, new URL('https://w' + path), NET, {});
const hold = (name, tac) => { snap[person(name).addr] = tac; latest[person(name).addr] = tac; };

async function delegate(who, to, rights = 'vote') {
  const c = { network: NET, delegate: to ? person(to).addr : '', rights, issued: nowS() };
  return call('POST', '/governance/delegate', { delegate: c.delegate, rights: c.rights, issued: c.issued, eth_sig: await signFor(person(who), govDelegateMessage(c)) });
}
async function open(proposer, title) {
  const c = { network: NET, title, body: 'b', choices: ['Yes', 'No', 'Abstain'], category: 'general', voting_ends_at: nowS() + 3 * 86400, quorum: '0', exec_target: '', exec_note: '' };
  return call('POST', '/governance/proposals', { ...c, kind: 'public', eth_sig: await signFor(person(proposer), govEthProposeMessage(c)) });
}
async function vote(who, id, choice = 0) {
  const msg = `Tacit governance vote\nProposal: ${id}\nChoice: ${choice} — ${choice === 0 ? 'Yes' : 'No'}\nThis casts a vote weighted by your public TAC balance. No funds move.`;
  return call('POST', `/governance/proposal/${id}/vote`, { kind: 'public', choice, eth_sig: await signFor(person(who), msg) });
}
const proposal = async (id) => (await call('GET', `/governance/proposal/${id}`)).body.proposal;
const votesOn = (id) => [...env.REGISTRY_KV._m.keys()].filter((k) => k.startsWith(`gov:v:${NET}:${id}:`));

// index entries that can never count: `n` addresses sorting before every real one, half with no delegation record, half pointing at the delegate
// but holding nothing at the snapshot block
const junkAddr = (i) => '0x' + i.toString(16).padStart(40, '0');
function seedJunk(to, n, rights = 'vote') {
  for (let i = 1; i <= n; i++) {
    const a = junkAddr(i);
    env.REGISTRY_KV._m.set(`gov:dr:${NET}:${person(to).addr}:${a}`, '1');
    if (i % 2) env.REGISTRY_KV._m.set(`gov:d:${NET}:${a}`, JSON.stringify({ history: [{ to: person(to).addr, rights, at: nowS() - 5000, issued: nowS() - 5000 }] }));
  }
}
// a real delegator written straight into storage (as setDelegation leaves it)
function seedReal(name, to, tac, rights = 'vote') {
  hold(name, tac);
  env.REGISTRY_KV._m.set(`gov:dr:${NET}:${person(to).addr}:${person(name).addr}`, '1');
  env.REGISTRY_KV._m.set(`gov:d:${NET}:${person(name).addr}`, JSON.stringify({ history: [{ to: person(to).addr, rights, at: nowS() - 5000, issued: nowS() - 5000 }] }));
}
// asks again as the page does, up to `max` times; every answer on the way is kept
async function until(send, whileWaiting = () => {}, max = 60) {
  const seen = [];
  for (let i = 0; i < max; i++) {
    resetOps();
    const r = await send();
    seen.push({ r, ops: { ...ops }, reads: Object.values(snapReads).reduce((a, b) => a + b, 0) });
    if (r.status !== 503) return seen;
    assert.equal(r.body.counting, true, JSON.stringify(r.body));
    whileWaiting();
  }
  throw new Error('the count never finished');
}
hold('frank', 200);

test('real delegators that sort after hundreds of junk index entries are all counted, and a vote waits for the count', async () => {
  hold('bob', 100); hold('alice', 500); hold('carol', 50); hold('dave', 30);
  assert.equal((await delegate('alice', 'bob')).status, 200);
  assert.equal((await delegate('carol', 'bob')).status, 200);
  assert.equal((await delegate('dave', 'bob')).status, 200);
  seedJunk('bob', 600);
  const keys = [...env.REGISTRY_KV._m.keys()].filter((k) => k.startsWith(`gov:dr:${NET}:${person('bob').addr}:`)).sort();
  assert.equal(keys.length, 603);
  assert.ok(keys.slice(0, 600).every((k) => k.includes(':0x000000000000000000000000000000')), 'the junk sorts first');
  const id = (await open('frank', 'Junk first')).body.id;
  snapReads = {};
  const seen = await until(() => vote('bob', id), () => assert.deepEqual(votesOn(id), [], 'nothing recorded while it was counting'));
  const first = seen[0].r;
  assert.equal(first.status, 503, 'the first request cannot have read 603 entries');
  assert.equal(first.body.preparing, true);
  assert.equal(typeof first.body.retry_after, 'number');
  assert.equal(first.body.progress.read, 250);
  assert.match(first.body.error, /still counting the TAC delegated/);
  const last = seen[seen.length - 1].r;
  assert.equal(last.status, 200, JSON.stringify(last.body));
  assert.equal(last.body.weight, String((100n + 500n + 50n + 30n) * TAC), 'own 100 plus all three real delegators');
  assert.equal(last.body.delegated_weight, String(580n * TAC));
  assert.equal(last.body.delegators, 3);
  assert.equal(last.body.delegators_truncated, undefined);
  assert.equal(seen.length, 3, '603 entries is three pages');
  for (const s of seen) { assert.ok(s.ops.dKey <= 250, `a request reads at most one page of delegators (${s.ops.dKey})`); assert.equal(s.ops.dr, 1, 'one index listing'); }
  assert.equal(votesOn(id).length, 1);
  // a junk entry is read once at most (the ones holding nothing), the others not at all
  for (let i = 1; i <= 600; i++) assert.ok((snapReads[junkAddr(i)] || 0) <= 1, `junk ${i} read ${snapReads[junkAddr(i)]} times`);
  assert.equal(snapReads[person('alice').addr], 1);
  // a vote again (changing it) reads the finished count, not the index
  resetOps();
  const again = await vote('bob', id, 1);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.weight, String(680n * TAC));
  assert.equal(ops.dr, 0, 'the index is not listed again');
  assert.equal(ops.dKey, 0, 'no delegator is read again');
  assert.equal(snapReads[person('alice').addr], 1);
});

test('the read for a proposal says it is still counting, moves the count on, and then gives the whole answer', async () => {
  hold('ursula', 40);
  seedReal('v1', 'ursula', 70); seedReal('v2', 'ursula', 30); seedJunk('ursula', 520);
  const id = (await open('frank', 'View while counting')).body.id;
  let on, n = 0;
  do {
    const r = await call('GET', `/governance/delegation?address=${person('ursula').addr}&proposal=${id}`);
    assert.equal(r.status, 200);
    on = r.body.on_proposal; n++;
    if (on.counting) { assert.equal(on.unread, true); assert.equal(on.count, undefined, 'no figure from part of the list'); assert.ok(on.progress.read > 0); }
  } while (on.counting && n < 20);
  assert.equal(n, 3);
  assert.deepEqual(on, { id, delegate: null, later: 0, count: 2, weight: String(100n * TAC), voted: 0 });
});

test('two requests counting the same delegate at once reach the same result and never set the count back', async () => {
  hold('wendy', 60);
  seedReal('w1', 'wendy', 300); seedReal('w2', 'wendy', 200); seedJunk('wendy', 700);
  const id = (await open('frank', 'Two at once')).body.id;
  snapReads = {}; putLog.length = 0;
  let a, b;
  for (let i = 0; i < 20; i++) {
    [a, b] = await Promise.all([vote('wendy', id), vote('wendy', id)]);
    if (a.status !== 503 && b.status !== 503) break;
    assert.ok([a, b].every((r) => r.status === 503 || r.status === 200), JSON.stringify([a.body, b.body]));
  }
  for (const r of [a, b]) { assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.weight, String(560n * TAC)); assert.equal(r.body.delegators, 2); }
  const dc = [...env.REGISTRY_KV._m.keys()].filter((k) => k.startsWith(`gov:dc:${NET}:${id}:`));
  assert.equal(dc.length, 1);
  const st = JSON.parse(env.REGISTRY_KV._m.get(dc[0]));
  assert.equal(st.read, 702); assert.equal(st.qualified, 2); assert.equal(st.done, true);
  assert.deepEqual(st.found.map((d) => d.a).sort(), [person('w1').addr, person('w2').addr].sort());
  let top = 0;
  for (const [k, v] of putLog) if (k === dc[0]) { const r = JSON.parse(v).read; assert.ok(r >= top, `the stored position went from ${top} back to ${r}`); top = r; }
  assert.equal((await proposal(id)).tally.total_weight, String(560n * TAC), 'one vote, counted once');
});

test('a delegate with only junk entries votes with its own TAC once the count is whole; one with no TAC of its own has no vote', async () => {
  hold('xavier', 40); hold('yolanda', 0);
  seedJunk('xavier', 300); seedJunk('yolanda', 300);
  const id = (await open('frank', 'Junk only')).body.id;
  const seen = await until(() => vote('xavier', id));
  assert.equal(seen.length, 2);
  assert.equal(seen[0].r.status, 503);
  assert.equal(seen[1].r.status, 200, JSON.stringify(seen[1].r.body));
  assert.equal(seen[1].r.body.weight, String(40n * TAC));
  assert.equal(seen[1].r.body.delegators, undefined);
  const none = await until(() => vote('yolanda', id));
  assert.equal(none[none.length - 1].r.status, 403, 'a held-nothing answer comes only after the whole index was read, not while counting');
  assert.match(none[none.length - 1].r.body.error, /held no TAC at the snapshot/);
  assert.equal(votesOn(id).length, 1);
  // a small index is whole in one request, as before
  hold('zack', 25);
  seedReal('z1', 'zack', 5);
  const id2 = (await open('frank', 'Small')).body.id;
  const one = await vote('zack', id2);
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.equal(one.body.weight, String(30n * TAC));
});

test('more than 100 real delegators: the 100 largest are counted and it says so; the count does not depend on the order of the index', async () => {
  hold('big', 5);
  let expect = 0n;
  for (let i = 1; i <= 130; i++) { seedReal(`d${i}`, 'big', i); if (i > 30) expect += BigInt(i); }
  seedJunk('big', 260);
  const id = (await open('frank', 'Many delegators')).body.id;
  const seen = await until(() => vote('big', id));
  const r = seen[seen.length - 1].r;
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.delegators, 100);
  assert.equal(r.body.delegated_weight, String(expect * TAC), 'holders 31 to 130');
  assert.equal(r.body.weight, String((expect + 5n) * TAC));
  assert.equal(r.body.delegators_truncated, true);
  const on = (await call('GET', `/governance/delegation?address=${person('big').addr}&proposal=${id}`)).body.on_proposal;
  assert.equal(on.truncated, true);
  assert.equal(on.count + on.voted, 100);
  // exactly 100 qualifying is not truncated
  hold('hundred', 1);
  for (let i = 1; i <= 100; i++) seedReal(`e${i}`, 'hundred', i);
  seedJunk('hundred', 300);
  const id2 = (await open('frank', 'Exactly 100')).body.id;
  const s2 = await until(() => vote('hundred', id2));
  const r2 = s2[s2.length - 1].r;
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.equal(r2.body.delegators, 100);
  assert.equal(r2.body.delegators_truncated, undefined);
});

test('a balance that cannot be read stops the page where it is, and the count carries on from there once it can', async () => {
  hold('gail', 10);
  seedReal('g1', 'gail', 100); seedJunk('gail', 400);
  const id = (await open('frank', 'Unreadable mid-count')).body.id;
  unreadable = new Set([person('g1').addr]);
  const bad = await until(() => vote('gail', id));
  assert.equal(bad[0].r.status, 503, 'the junk page counts');
  assert.equal(bad[bad.length - 1].r.status, 502, JSON.stringify(bad[bad.length - 1].r.body));
  assert.equal(bad[bad.length - 1].r.body.counting, undefined);
  assert.equal(votesOn(id).length, 0);
  unreadable = new Set();
  const seen = await until(() => vote('gail', id));
  const r = seen[seen.length - 1].r;
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.weight, String(110n * TAC));
});

test('opening a proposal by delegation waits for the count too, and a take-back made since is not counted', async () => {
  advance(400);
  hold('lena', 10); hold('nick', 500);
  assert.equal((await delegate('nick', 'lena', 'all')).status, 200);
  seedJunk('lena', 600, 'all');
  const before = (await call('GET', '/governance/proposals')).body.proposals.length;
  const first = await open('lena', 'Opened with delegated TAC');
  assert.equal(first.status, 503, JSON.stringify(first.body));
  assert.equal(first.body.counting, true);
  assert.equal(first.body.preparing, true);
  assert.equal((await call('GET', '/governance/proposals')).body.proposals.length, before, 'nothing was opened while it counted');
  const seen = await until(() => open('lena', 'Opened with delegated TAC'));
  const last = seen[seen.length - 1].r;
  assert.equal(last.status, 200, JSON.stringify(last.body));
  assert.equal((await call('GET', '/governance/proposals')).body.proposals.length, before + 1);
  // a take-back: the finished count for this snapshot block is not used again
  advance(301);
  assert.equal((await delegate('nick', '')).status, 200);
  const after = await until(() => open('lena', 'Nick took it back'));
  assert.equal(after[after.length - 1].r.status, 403, JSON.stringify(after[after.length - 1].r.body));
  assert.ok(after.length >= 2, 'the count started again');
});

test('the TAC of more than 100 small holders who handed over the right to open proposals all counts toward the floor', async () => {
  advance(400);
  const saved = env.GOV_PROPOSE_MIN_BASE;
  env.GOV_PROPOSE_MIN_BASE = String(120n * TAC);
  try {
    hold('sam', 0);
    for (let i = 1; i <= 150; i++) seedReal(`s${i}`, 'sam', 1, 'all');
    seedJunk('sam', 300, 'all');
    const seen = await until(() => open('sam', 'Many small delegators'));
    const last = seen[seen.length - 1].r;
    assert.equal(last.status, 200, `150 TAC handed over is over the 120 TAC floor, though one vote carries only the largest 100: ${JSON.stringify(last.body)}`);
    // the plain view reports what goes toward the floor for the whole list it read, not only the rows it lists
    hold('vera', 0);
    for (let i = 1; i <= 30; i++) seedReal(`va${i}`, 'vera', 2, i % 2 ? 'all' : 'vote');
    const view = (await call('GET', `/governance/delegation?address=${person('vera').addr}`)).body.delegated_to_you;
    assert.equal(view.delegators.length, 25);
    assert.equal(view.open_weight, String(15n * 2n * TAC));
    // and 119 are not enough
    hold('tom', 0);
    for (let i = 1; i <= 119; i++) seedReal(`t${i}`, 'tom', 1, 'all');
    const short = await until(() => open('tom', 'Short'));
    assert.equal(short[short.length - 1].r.status, 403);
  } finally { if (saved === undefined) delete env.GOV_PROPOSE_MIN_BASE; else env.GOV_PROPOSE_MIN_BASE = saved; }
});

test('a delegation takes effect from the time it is written, and its change mark is set before and after the record', async () => {
  advance(400);
  hold('rhea', 20); hold('rex', 50);
  const t0 = nowS();
  onLatestRead = () => advance(7);       // the balance read takes seven seconds
  try { assert.equal((await delegate('rex', 'rhea')).status, 200); } finally { onLatestRead = null; }
  const rec = JSON.parse(env.REGISTRY_KV._m.get(`gov:d:${NET}:${person('rex').addr}`));
  assert.ok(rec.history[0].at >= t0 + 7, `stored at ${rec.history[0].at - t0}s after the request began, after the balance read`);
  const dv = `gov:dv:${NET}:${person('rhea').addr}`;
  advance(301);
  putLog.length = 0;
  hold('ron', 50);
  assert.equal((await delegate('ron', 'rhea')).status, 200);
  const order = putLog.map(([k]) => (k === dv ? 'mark' : k.startsWith('gov:dr:') ? 'index' : k === `gov:d:${NET}:${person('ron').addr}` ? 'record' : '')).filter(Boolean);
  assert.deepEqual(order, ['mark', 'index', 'record', 'mark']);
  const marks = putLog.filter(([k]) => k === dv).map(([, v]) => v);
  assert.notEqual(marks[0], marks[1]);
});

test('a finished count for opening is dropped even when the write of a delegation fails between its two marks', async () => {
  advance(400);
  hold('una', 10); hold('uri', 500);
  seedReal('ux', 'una', 100, 'all'); seedJunk('una', 300, 'all');
  const first = await until(() => open('una', 'First count'));
  assert.equal(first[first.length - 1].r.status, 200);
  advance(1);
  // a further delegator whose record write fails: the request errors, and the count that was finished is not trusted again
  advance(301);
  failPut = (k) => k === `gov:d:${NET}:${person('uri').addr}`;
  await assert.rejects(() => delegate('uri', 'una', 'all'), /write failed/);
  failPut = null;
  const again = await open('una', 'Second count');
  assert.equal(again.status, 503, 'the count starts again instead of using the finished one');
});

test('while the proposal is counting the plain list is a part, and says so', async () => {
  hold('vic', 10);
  for (let i = 1; i <= 3; i++) seedReal(`vv${i}`, 'vic', 5);
  seedJunk('vic', 300);
  const v = (await call('GET', `/governance/delegation?address=${person('vic').addr}`)).body.delegated_to_you;
  assert.equal(v.truncated, true, 'with 303 entries the first page is not the whole index');
});
