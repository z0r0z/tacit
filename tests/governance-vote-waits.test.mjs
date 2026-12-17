// A Bitcoin governance vote (and opening a proposal) posts a weight proof, and the API verifies the history of each note the
// proof cites. A long history takes it more than one request: it answers 503 { preparing, retry_after } and keeps what it
// verified. The wallet has to ask again until it answers, say that it is waiting, and never wait for good: before this a vote
// whose notes had a long history left the Govern page on "Voting…" with no error (dapp/tacit.js _govPostWeightProof).
//
// Runs the real dapp/tacit.js: `node tests/governance-vote-waits.test.mjs`

import { JSDOM } from './_jsdom.mjs';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
globalThis.sessionStorage = dom.window.sessionStorage;
globalThis.location = dom.window.location;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
globalThis.prompt = () => null;
globalThis.alert = () => {};
globalThis.confirm = () => false;
if (!globalThis.crypto) globalThis.crypto = dom.window.crypto;
globalThis.__TACIT_NO_INIT__ = true;
localStorage.setItem('tacit-network-v1', 'mainnet');

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let answers = [], posts = [];
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (/\/governance\/(proposal\/.*\/vote|proposals)(\?|$)/.test(url) && init?.method === 'POST') {
    posts.push({ url, body: init.body, signal: init.signal });
    const a = answers.length > 1 ? answers.shift() : answers[0];
    return typeof a === 'function' ? a() : reply(a[0], a[1]);
  }
  throw new Error('offline: ' + url);
};

// the relay API's private-route fetch (dapp/private-route.js apiFetch) stands in as a pass-through here: a weight proof is posted through it, never with the plain fetch
let routed = 0;
globalThis.__tacitRelayFetch = (u, i) => { routed++; return globalThis.fetch(u, i); };

const { secp, sha256 } = await import('../dapp/vendor/tacit-deps.min.js');
const T = await import('../dapp/tacit.js');
T.wallet.priv = sha256(new TextEncoder().encode('governance-vote-waits key'));
T.wallet.pub = secp.getPublicKey(T.wallet.priv, true);

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond === true) { console.log(`  PASS  ${label}`); pass++; } else { console.log(`  FAIL  ${label}`); fail++; } };

const E8 = 100_000_000n, ASSET = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const utxos = [{ utxo: { txid: '01'.padStart(64, '0'), vout: 0 }, amount: 5000n * E8, blinding: 1000n, commitment: null }];
T._testInjectHoldingsCache({ fetchedAt: Date.now(), holdings: new Map([[ASSET, { assetIdHex: ASSET, ticker: 'TAC', decimals: 8, balance: 5000n * E8, utxos, ghosts: [], inflated: [], pending: [], unverified: [] }]]) });
const g = T.governanceApi();
const PREP = [503, { error: 'weight_proof: still reading the history of your notes, try again shortly', preparing: true, retry_after: 1 }];

// the vote: "still reading" twice, then counted
{
  answers = [PREP, PREP, [200, { ok: true, weight: String(1000n * E8) }]]; posts = [];
  const waits = [];
  const t0 = Date.now();
  const j = await g.votePrivate('ab'.repeat(32), 0, 1000n * E8, { onWait: (n) => waits.push(n) });
  ok(j.ok === true && j.weight === String(1000n * E8), 'a vote the server is still reading the history for goes through once it answers');
  ok(posts.length === 3, `it asked three times (${posts.length})`);
  ok(routed === posts.length, `each ask went through the private route's fetch (${routed})`);
  ok(JSON.stringify(waits) === '[1,2]', `and said it was waiting each time (${JSON.stringify(waits)})`);
  ok(posts.every((p) => p.body === posts[0].body), 'with the same proof each time: what the server verified for it is what the next ask builds on');
  ok(Date.now() - t0 >= 1900, 'waiting what the server asked between asks');
  ok(posts.every((p) => p.signal instanceof AbortSignal), 'every ask has a time limit');
}
// a refusal is a refusal at once, with the server's words
{
  answers = [[403, { error: 'weight_proof: tier 100000000000 below minimum' }]]; posts = [];
  let e = null; try { await g.votePrivate('ab'.repeat(32), 0, 1000n * E8); } catch (x) { e = x; }
  ok(e && /below minimum/.test(e.message) && posts.length === 1, 'a refusal is not asked again');
}
// a 503 that is not "still reading" (the service is down) is an error, not a wait
{
  answers = [[503, { error: 'service unavailable' }]]; posts = [];
  let e = null; try { await g.votePrivate('ab'.repeat(32), 0, 1000n * E8); } catch (x) { e = x; }
  ok(e && /service unavailable/.test(e.message) && posts.length === 1, 'a 503 without "preparing" is not asked again');
}
// a server that never answers: asked once more, then an error the holder sees, which does not claim to know what the server did
{
  let asks = 0, clock = 0;
  const p = T._testGovPostWeightProof('https://x.test/vote', { a: 1 }, 'vote', {
    fetchImpl: async () => { asks++; clock += 60_000; throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); },
    now: () => clock, sleep: async (ms) => { clock += ms; },
  });
  let e = null; try { await p; } catch (x) { e = x; }
  ok(e && /got no answer from the server in 60 seconds\. It may still have gone through: look before you try again\./.test(e.message) && e.unsure === true, `no answer is said, and that it may have gone through all the same (${e?.message})`);
  ok(!/nothing was recorded/i.test(e?.message || ''), 'it does not say nothing was recorded: the wallet cannot know');
  ok(asks === 2 && clock < 3 * 60e3, `after two asks and about two minutes, not twenty (${asks} asks, ${Math.round(clock / 1000)} s)`);
}
// an outcome that is not known is asked again with the same body: a dropped connection, an answer that could not be read, a 429, a 502
{
  const run = async (answers) => {
    let i = 0; const bodies = [], waits = [];
    const p = T._testGovPostWeightProof('https://x.test/vote', { a: 1 }, 'vote', {
      fetchImpl: async (_u, init) => { bodies.push(init.body); const a = answers[Math.min(i++, answers.length - 1)]; return a(); },
      now: () => 0, sleep: async () => {}, onWait: (n) => waits.push(n),
    });
    let j = null, e = null; try { j = await p; } catch (x) { e = x; }
    return { j, e, asks: bodies.length, same: bodies.every((b) => b === bodies[0]), waits };
  };
  const good = () => reply(200, { ok: true, weight: '5' });
  const drop = () => { throw new TypeError('Failed to fetch'); };
  const unread = () => ({ ok: true, status: 200, headers: new Headers(), json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } });
  const html502 = () => new Response('<!DOCTYPE html><html>Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } });
  let r = await run([() => reply(...PREP), drop, good]);
  ok(r.j?.ok === true && r.asks === 3 && r.same, `a connection that drops mid-wait is asked again, not shown as "Failed to fetch" (${r.e?.message || 'ok'})`);
  r = await run([unread, good]);
  ok(r.j?.weight === '5' && r.asks === 2, 'an answer that could not be read is not taken for a yes: it is asked again');
  r = await run([() => reply(429, { error: 'too many requests', retryAfter: 2 }), html502, good]);
  ok(r.j?.ok === true && r.asks === 3, 'a 429 and a 502 are waited out');
  r = await run([drop]);
  ok(r.e && /could not reach the server\. It may still have gone through/.test(r.e.message) && r.asks === 4, `a server that stays out of reach is given up on after a few asks, in words (${r.asks} asks: ${r.e?.message})`);
  r = await run([html502]);
  ok(r.e && /the server answered 502/.test(r.e.message) && r.asks === 4, 'and so is one that keeps answering 502');
  // a proposal whose first ask got through but whose answer was lost: the second ask is told it already exists, which is this one, opened
  r = await run([unread, () => reply(409, { error: 'identical proposal already exists', id: 'cd'.repeat(32) })]);
  ok(r.j?.id === 'cd'.repeat(32) && r.j.ok === true && !r.e, 'a proposal already opened by an ask whose answer was lost is opened, not an error and not opened twice');
  r = await run([() => reply(409, { error: 'identical proposal already exists', id: 'cd'.repeat(32) })]);
  ok(r.e && /already exists/.test(r.e.message) && r.asks === 1, 'on a first ask "already exists" is still the refusal it is');
}
// "still reading" does not go on for good either: after the wait limit the server's words are the error
{
  let clock = 0, asks = 0;
  const p = T._testGovPostWeightProof('https://x.test/vote', { a: 1 }, 'vote', {
    fetchImpl: async () => { asks++; return reply(PREP[0], PREP[1]); },
    now: () => clock, sleep: async (ms) => { clock += ms + 20_000; },   // each ask costs its 20 s budget and the wait
  });
  let e = null; try { await p; } catch (x) { e = x; }
  ok(e && /still reading the history of your notes/.test(e.message), 'past the wait limit the server\'s own words are the error');
  ok(asks > 40 && asks < 160 && clock >= 40 * 60e3 && clock < 42 * 60e3, `after about forty minutes of asking (${asks} asks, ${Math.round(clock / 60e3)} min)`);
}
// opening a proposal waits the same way
{
  answers = [PREP, [200, { ok: true, id: 'cd'.repeat(32) }]]; posts = [];
  const waits = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => (/blocks\/tip\/height/.test(String(input?.url ?? input)) ? new Response('978320', { status: 200 }) : realFetch(input, init));
  let j = null, e = null;
  try {
    j = await g.createProposal({ title: 't', body: 'b', choices: ['Yes', 'No'], category: 'general', voting_ends_at: Math.floor(Date.now() / 1000) + 86400, quorum: '0', exec_target: '', exec_note: '' }, { onWait: (n) => waits.push(n) });
  } catch (x) { e = x; } finally { globalThis.fetch = realFetch; }
  ok(!e && j?.id === 'cd'.repeat(32) && posts.length === 2 && JSON.stringify(waits) === '[1]', `opening a proposal asks again the same way (${e?.message || 'ok'})`);
}
// a proposal's snapshot must be the Bitcoin tip, give or take a block; a history read that outlasts it is not the end: the proof is made again at the new tip
{
  let tip = 978320;
  answers = [PREP, [400, { error: 'snapshot_height must be the current Bitcoin tip (978322, within 1 blocks)' }], PREP, [200, { ok: true, id: 'ef'.repeat(32) }]]; posts = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => (/blocks\/tip\/height/.test(String(input?.url ?? input)) ? new Response(String(tip), { status: 200 }) : realFetch(input, init));
  const content = { title: 't2', body: 'b', choices: ['Yes', 'No'], category: 'general', voting_ends_at: Math.floor(Date.now() / 1000) + 86400, quorum: '0', exec_target: '', exec_note: '' };
  let j = null, e = null;
  const origSet = globalThis.setTimeout;
  try {
    const p = g.createProposal(content);
    // the tip moves on while the first proof is being read
    const t = setInterval(() => { if (posts.length >= 2) { tip = 978322; T._testClearTipCache?.(); } }, 20);
    j = await p; clearInterval(t);
  } catch (x) { e = x; } finally { globalThis.fetch = realFetch; }
  const heights = posts.map((p) => JSON.parse(p.body).snapshot_height);
  ok(!e && j?.id === 'ef'.repeat(32), `a snapshot that went stale while the history was read is made again, not an error (${e?.message || 'ok'})`);
  ok(posts.length === 4 && heights[0] === heights[1] && heights[2] === heights[3], `the same proof while it waits, a new one after the refusal (snapshots ${heights.join(', ')})`);
  // and a refusal that is not about the snapshot is still a refusal
  answers = [[400, { error: 'title required' }]]; posts = [];
  globalThis.fetch = async (input, init) => (/blocks\/tip\/height/.test(String(input?.url ?? input)) ? new Response(String(tip), { status: 200 }) : realFetch(input, init));
  e = null; try { await g.createProposal(content); } catch (x) { e = x; } finally { globalThis.fetch = realFetch; }
  ok(e && /title required/.test(e.message) && posts.length === 1, 'another refusal is not asked again');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
