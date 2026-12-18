// The /chain/main/<esplora path> read (what a page asks through the private route for a script's, an address's or a transaction's history): only a GET with no query, only the
// whitelisted paths in lowercase hex, answered from the explorers through the same failover and cache as /chain, and an answer past the size cap is refused.
//
// Runs offline with a stubbed fetch: node tests/chain-main-path.test.mjs
const seen = [];
let big = false;
let custom = null;   // (url, path) => Response | undefined: a case's own answer for an explorer
let skew = 0;        // ms added to the clock, so a freshness window or a cooldown can be passed without waiting
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + skew;
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace(/^https?:\/\/[^/]+(\/[a-z]+)?\/api/, '').replace(/^https?:\/\/[^/]+/, '');
  seen.push({ url: String(url), path, headers: Object.fromEntries(new Headers(init.headers || {})) });
  if (custom) { const c = custom(String(url), path); if (c) return c; }
  if (/^\/scripthash\/[0-9a-f]{64}\/txs$/.test(path.split('?')[0]) && big) return new Response('[' + '"x"'.repeat(3 * 1024 * 1024) + ']', { status: 200, headers: { 'Content-Type': 'application/json' } });
  return new Response(JSON.stringify([{ txid: 'a1'.repeat(32), path }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
const worker = await import('../worker/src/index.js');
const env = { REGISTRY_KV: { get: async () => null, put: async () => {}, delete: async () => {} } };
const call = (path, init = {}) => worker.default.fetch(new Request('https://api.test/chain/main' + path, init), env, { waitUntil() {} });

let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { console.log('  PASS  ' + n); pass++; } else { console.log('  FAIL  ' + n + (d ? ' - ' + d : '')); fail++; } };
const H = 'ab'.repeat(32), T = 'cd'.repeat(32), A = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

console.log('\nthe carried reads are answered from the explorers, as mainnet:');
for (const p of [`/scripthash/${H}/txs`, `/scripthash/${H}/txs/chain/${T}`, `/tx/${T}`, `/tx/${T}/status`, `/tx/${T}/outspend/1`, `/address/${A}/utxo`, `/address/${A}/txs`, `/address/${A}/txs/chain/${T}`]) {
  seen.length = 0;
  const r = await call(p), body = await r.text();
  ok(`${p.replace(/[0-9a-f]{64}/g, '<64hex>')} → 200`, r.status === 200 && body.includes('a1a1'), `status ${r.status} ${body.slice(0, 80)}`);
  ok('  asked a mainnet explorer, with this path and no query', seen.length >= 1 && seen.every((s) => s.path === p && !s.url.includes('?') && !/signet/.test(s.url)), JSON.stringify(seen.map((s) => s.url)));
}

console.log('\nwhat is not a plain read is refused before any explorer is asked:');
for (const [name, p, init] of [
  ['a POST', `/tx/${T}`, { method: 'POST', body: '{}' }],
  ['a query', `/tx/${T}?network=signet`, {}],
  ['uppercase hex', `/scripthash/${H.toUpperCase()}/txs`, {}],
  ['a short hash', `/scripthash/${H.slice(2)}/txs`, {}],
  ['a path outside the list', '/blocks/tip/height', {}],
  ['a path past the list', `/tx/${T}/hex/extra`, {}],
]) {
  seen.length = 0;
  const r = await call(p, init);
  ok(`${name} → 4xx, nothing asked`, r.status >= 400 && r.status < 500 && !seen.length, `status ${r.status}, asked ${seen.length}`);
}

console.log('\nnothing of the caller reaches an explorer, and an answer over the cap is refused:');
{
  seen.length = 0;
  await call(`/scripthash/${'12'.repeat(32)}/txs`, { headers: { 'x-tacit-sender': 'tok', cookie: 'a=b', 'x-forwarded-for': '203.0.113.7', 'user-agent': 'person-agent', origin: 'https://tacit.finance' } });
  const h = JSON.stringify(seen.map((s) => s.headers));
  ok('no caller header was passed on', seen.length >= 1 && seen.every((s) => Object.keys(s.headers).join() === 'user-agent' && /^tacit-chain-proxy/.test(s.headers['user-agent'])) && !/tok|a=b|203\.0\.113|person-agent/.test(h), h);
  big = true;
  const r = await call(`/scripthash/${'34'.repeat(32)}/txs`);
  ok('an answer past 6 MiB is refused (502), not passed on', r.status === 502, `status ${r.status}`);
  big = false;
}

const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
console.log('\na 404 from one explorer is not final:');
{
  const L = 'e1'.repeat(32), N = 'e2'.repeat(32);
  const first = new Map();
  custom = (url, path) => { if (path !== `/tx/${L}`) return; if (!first.has(path)) { first.set(path, url); return J({ error: 'Transaction not found' }, 404); } return J({ txid: L, status: { confirmed: false } }); };
  seen.length = 0;
  const r = await call(`/tx/${L}`), b = await r.text();
  ok('one explorer behind on the chain (404) and the next has it: the answer is the transaction', r.status === 200 && b.includes(L), `status ${r.status} ${b.slice(0, 80)}`);
  custom = (url, path) => (path === `/tx/${N}` ? J({ error: 'Transaction not found' }, 404) : undefined);
  seen.length = 0;
  const r2 = await call(`/tx/${N}`);
  ok('two explorers that agree: 404', r2.status === 404 && seen.length === 2, `status ${r2.status}, asked ${seen.length}`);
  const hosts = new Set(seen.map((x) => new URL(x.url).host));
  ok('  and they are two different explorers', hosts.size === 2, [...hosts].join());
  const H2 = 'f1'.repeat(32);
  custom = (url, path) => (path === `/scripthash/${H2}/txs` ? J({ error: 'not found' }, 404) : undefined);
  seen.length = 0;
  const r3 = await call(`/scripthash/${H2}/txs`);
  ok('a script history 404 also needs a second explorer', r3.status === 404 && seen.length === 2, `status ${r3.status}, asked ${seen.length}`);
  custom = null;
}

console.log('\na script\'s or an address\'s history is kept for a few seconds, per path:');
{
  const S = '9a'.repeat(32), S2 = '9b'.repeat(32);
  const count = () => seen.filter((x) => x.path.includes(S)).length;
  seen.length = 0;
  const a = await call(`/scripthash/${S}/txs`), b = await call(`/scripthash/${S}/txs`);
  ok('two reads of one script within the window: one explorer call', a.status === 200 && b.status === 200 && count() === 1, `calls ${count()}`);
  ok('  the second is marked a hit', b.headers.get('X-Chain-Cache') === 'hit');
  await call(`/scripthash/${S2}/txs`);
  ok('  another script is its own read', seen.filter((x) => x.path.includes(S2)).length === 1 && count() === 1);
  const c = await call(`/address/${A}/utxo`), d = await call(`/address/${A}/utxo`);
  ok('an address\'s coins likewise', c.status === 200 && d.headers.get('X-Chain-Cache') === 'hit');
  skew += 13_000;
  await call(`/scripthash/${S}/txs`);
  ok('past the window the explorer is asked again', count() === 2, `calls ${count()}`);
  const u1 = 'a7'.repeat(32);
  const w1 = await call(`/tx/${u1}`), w2 = await call(`/tx/${u1}`);
  ok('an unconfirmed transaction is not kept', w1.headers.get('X-Chain-Cache') === 'miss' && w2.headers.get('X-Chain-Cache') === 'miss');
}

console.log('\nan answer is cut off while it is read, not after:');
{
  const E = '5c'.repeat(32);
  let pulled = 0;
  custom = (url, path) => {
    if (path !== `/scripthash/${E}/txs`) return;
    const stream = new ReadableStream({ pull(c) { pulled++; if (pulled > 40) return c.close(); c.enqueue(new Uint8Array(1024 * 1024).fill(120)); } }, { highWaterMark: 0 });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const r = await call(`/scripthash/${E}/txs`);
  ok('an answer past the cap is refused (502)', r.status === 502, `status ${r.status}`);
  ok('  and only about the cap was read (not all 40 MB)', pulled <= 10, `read ${pulled} MB`);
  custom = null;
}

console.log('\nan old answer is not passed off as current for a read that can change:');
{
  const Q = 'b4'.repeat(32);
  let down = false;
  custom = (url, path) => (path === `/tx/${Q}` && down ? J({ error: 'unavailable' }, 503) : path === `/tx/${Q}` ? J({ txid: Q, status: { confirmed: false } }) : undefined);
  const fresh = await call(`/tx/${Q}`);
  down = true; skew += 10_000;
  const soon = await call(`/tx/${Q}`);
  ok('a few seconds on, with the explorers down, the last answer may still be shown (marked stale)', fresh.status === 200 && soon.status === 200 && soon.headers.get('X-Chain-Cache') === 'stale', `${soon.status} ${soon.headers.get('X-Chain-Cache')}`);
  skew += 90_000;
  const late = await call(`/tx/${Q}`);
  ok('a minute and a half on it is not: the failure is told', late.status !== 200 && late.headers.get('X-Chain-Cache') !== 'stale', `${late.status} ${late.headers.get('X-Chain-Cache')}`);
  custom = null;
}

console.log('\na 404 with no second explorer to ask is not told as "not found":');
{
  skew += 120_000;   // past every cooldown above
  const O = 'c8'.repeat(32);
  const firstSeen = new Set();
  custom = (url, path) => { if (path !== `/tx/${O}`) return; if (!firstSeen.size) { firstSeen.add(url); return J({ error: 'Transaction not found' }, 404); } return J({ error: 'unavailable' }, 503); };
  const r = await call(`/tx/${O}`);
  ok('every other explorer failing: not a 404', r.status !== 404 && r.status !== 200, `status ${r.status}`);
  custom = null;
}

console.log('\nan address\'s coins are kept for a moment only (a page that has just broadcast a spend reads them again):');
{
  const A3 = 'bc1q' + 'x'.repeat(38);
  const asked = (p) => seen.filter((s) => s.path === p).length;
  seen.length = 0;
  await call(`/address/${A3}/utxo`); await call(`/address/${A3}/utxo`); await call(`/address/${A3}/txs`); await call(`/address/${A3}/txs`);
  ok('two reads close together cost the explorers one read each', asked(`/address/${A3}/utxo`) === 1 && asked(`/address/${A3}/txs`) === 1, JSON.stringify(seen.map((s) => s.path)));
  skew += 4_000;
  await call(`/address/${A3}/utxo`); await call(`/address/${A3}/txs`);
  ok('four seconds later the coins are read again, and the history still is not', asked(`/address/${A3}/utxo`) === 2 && asked(`/address/${A3}/txs`) === 1, JSON.stringify(seen.map((s) => s.path)));
}

console.log('\nthe worker\'s list and the gateway\'s are one list:');
{
  const { API_CARRIED } = await import('../server/sealed-api.mjs');
  const src = (await import('node:fs')).readFileSync(new URL('../worker/src/index.js', import.meta.url), 'utf8').match(/const CHAIN_MAIN_READ = \/(.*)\/;\n/)[1];
  const gate = API_CARRIED.find(([, re]) => re.source.startsWith('^\\/chain\\/main\\/'));
  ok('same pattern, GET only', gate && gate[0] === 'GET' && gate[1].source === src, src);
  const lockSrc = (await import('node:fs')).readFileSync(new URL('../worker/src/index.js', import.meta.url), 'utf8').match(/const CHAIN_MAIN_LOCK = \/(.*)\/;\n/)[1];
  const lockGate = API_CARRIED.find(([, re]) => re.source.startsWith('^\\/chain\\/main\\/lock'));
  const page = (await import('node:fs')).readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8').match(/\['GET', \/(\^\\\/chain\\\/main\\\/lock[^/]*(?:\\\/[^/]*)*?)\/\]/);
  ok('the lock read: the same pattern in the worker and the gateway, GET only', lockGate && lockGate[0] === 'GET' && lockGate[1].source === lockSrc, lockSrc);
  ok('  and the page lists it', !!page && page[1] === lockSrc, String(page && page[1]));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
