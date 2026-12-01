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
// a server that never answers: an error the holder sees
{
  answers = [() => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); }]; posts = [];
  let e = null; try { await g.votePrivate('ab'.repeat(32), 0, 1000n * E8); } catch (x) { e = x; }
  ok(e && /got no answer from the server in 60 seconds\. Nothing was recorded/.test(e.message), `no answer is said, not waited on for good (${e?.message})`);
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
  ok(asks > 20 && asks < 80 && clock >= 20 * 60e3 && clock < 22 * 60e3, `after about twenty minutes of asking (${asks} asks, ${Math.round(clock / 60e3)} min)`);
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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
