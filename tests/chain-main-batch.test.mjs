// POST /chain/main/batch { paths: [...] }: many of the /chain/main reads in one request (what the wallet's own reads of a script, an address and a transaction go through, dapp/esplora-batch.js).
// Only a POST with a small JSON body of listed paths, each answered as that read would be alone, a few at a time, with the answers in the order asked.
//
// Runs offline with a stubbed fetch: node tests/chain-main-batch.test.mjs
const seen = [];
let custom = null;   // (url, path) => Response | Promise<Response> | undefined: a case's own answer for an explorer
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace(/^https?:\/\/[^/]+(\/[a-z]+)?\/api/, '').replace(/^https?:\/\/[^/]+/, '');
  seen.push({ url: String(url), path, headers: Object.fromEntries(new Headers(init.headers || {})) });
  if (custom) { const c = await custom(String(url), path); if (c) return c; }
  return new Response(JSON.stringify([{ txid: 'a1'.repeat(32), path }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
const worker = await import('../worker/src/index.js');
const env = { REGISTRY_KV: { get: async () => null, put: async () => {}, delete: async () => {} } };
const batch = (paths, init = {}) => worker.default.fetch(new Request('https://api.test/chain/main/batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths }), ...init }), env, { waitUntil() {} });
const raw = (body, init = {}) => worker.default.fetch(new Request('https://api.test/chain/main/batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body, ...init }), env, { waitUntil() {} });
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });

let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { console.log('  PASS  ' + n); pass++; } else { console.log('  FAIL  ' + n + (d ? ' - ' + d : '')); fail++; } };
const hex = (c) => c.repeat(64).slice(0, 64);
const A = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const M = (p) => `/chain/main${p}`;

console.log('\nmixed answers, in the order asked:');
{
  const T1 = hex('a1'), T2 = hex('b2'), T3 = hex('c3'), H = hex('d4'), N = hex('e5');
  custom = (url, path) => {
    if (path === `/tx/${T2}/hex`) return new Response('0200000001', { status: 200, headers: { 'Content-Type': 'text/plain' } });
    if (path === `/tx/${N}`) return J({ error: 'Transaction not found' }, 404);
    if (path === `/tx/${T3}/status`) return J({ confirmed: true, block_height: 7 });
  };
  seen.length = 0;
  const r = await batch([M(`/tx/${T1}`), M(`/tx/${T2}/hex`), M(`/tx/${N}`), M(`/scripthash/${H}/txs`), M(`/address/${A}/utxo`), M(`/tx/${T3}/status`)]);
  const out = await r.json();
  ok('200, one answer for each path', r.status === 200 && Array.isArray(out) && out.length === 6, `status ${r.status}`);
  ok('a JSON answer is its JSON', out[0].status === 200 && Array.isArray(out[0].body) && out[0].body[0].path === `/tx/${T1}`, JSON.stringify(out[0]).slice(0, 120));
  ok('a text answer is its text', out[1].status === 200 && out[1].body === '0200000001', JSON.stringify(out[1]));
  ok('a 404 stands as a 404 (two explorers agreed, as for a read alone)', out[2].status === 404 && out[2].body?.error === 'Transaction not found', JSON.stringify(out[2]));
  ok('  and it cost two explorers', seen.filter((s) => s.path === `/tx/${N}`).length === 2, `asked ${seen.filter((s) => s.path === `/tx/${N}`).length}`);
  ok('the rest are in the order asked', out[3].body[0].path === `/scripthash/${H}/txs` && out[4].body[0].path === `/address/${A}/utxo` && out[5].body.block_height === 7, JSON.stringify(out.slice(3)).slice(0, 200));
  ok('a no-store answer', /no-store/.test(r.headers.get('Cache-Control') || ''));
  custom = null;
}

console.log('\nwhat is not a plain batch is refused, and nothing is asked of any explorer:');
{
  const T = hex('ab'), H = hex('cd');
  const bad = [
    ['a GET', () => worker.default.fetch(new Request('https://api.test/chain/main/batch'), env, { waitUntil() {} })],
    ['a query', () => worker.default.fetch(new Request('https://api.test/chain/main/batch?x=1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: [M(`/tx/${T}`)] }) }), env, { waitUntil() {} })],
    ['a body that is not JSON by its type', () => raw(JSON.stringify({ paths: [M(`/tx/${T}`)] }), { headers: { 'content-type': 'text/plain' } })],
    ['no content type', () => raw(JSON.stringify({ paths: [M(`/tx/${T}`)] }), { headers: {} })],
    ['text that is not JSON', () => raw('{paths')],
    ['an array for the body', () => raw(JSON.stringify([M(`/tx/${T}`)]))],
    ['a key besides paths', () => raw(JSON.stringify({ paths: [M(`/tx/${T}`)], extra: 1 }))],
    ['paths that is not a list', () => raw(JSON.stringify({ paths: M(`/tx/${T}`) }))],
    ['no paths', () => batch([])],
    ['41 paths', () => batch(Array.from({ length: 41 }, (_, i) => M(`/tx/${i.toString(16).padStart(64, '0')}`)))],
    ['a path that is not a string', () => batch([M(`/tx/${T}`), 5])],
    ['a path outside the list (the tip)', () => batch([M('/blocks/tip/height')])],
    ['a path with a query', () => batch([M(`/tx/${T}`), M(`/tx/${T}?network=signet`)])],
    ['uppercase hex', () => batch([M(`/scripthash/${H.toUpperCase()}/txs`)])],
    ['a short hash', () => batch([M(`/scripthash/${H.slice(2)}/txs`)])],
    ['a path without /chain/main', () => batch([`/tx/${T}`])],
    ['the batch inside itself', () => batch(['/chain/main/batch'])],
    ['a dot segment', () => batch([M(`/tx/${T}/../${T}`)])],
    ['an encoded dot segment', () => batch([M(`/tx/%2e%2e/${T}`)])],
    ['a path past the list', () => batch([M(`/tx/${T}/hex/extra`)])],
    ['one bad path among good ones', () => batch([M(`/tx/${T}`), M(`/tx/${T}/raw`)])],
  ];
  for (const [name, go] of bad) {
    seen.length = 0;
    const r = await go();
    ok(`${name} -> 4xx, nothing asked`, r.status >= 400 && r.status < 500 && !seen.length, `status ${r.status}, asked ${seen.length}`);
  }
  seen.length = 0;
  const big = await raw(JSON.stringify({ paths: [M(`/tx/${T}`)], pad: 'x'.repeat(17 * 1024) }));
  ok('a body over 16 KB -> 413, nothing asked', big.status === 413 && !seen.length, `status ${big.status}`);
  const big2 = await raw(JSON.stringify({ paths: Array.from({ length: 40 }, () => M(`/address/${A}/txs/chain/${hex('ab')}`)) }));
  ok('40 paths of the longest ordinary kind fit the body cap', big2.status === 200, `status ${big2.status}`);
  const long = await batch([M(`/address/${'a'.repeat(91)}`)]);
  ok('an address past 90 characters -> 400', long.status === 400);
}

console.log('\nPOST is for this path only:');
{
  const T = hex('12');
  for (const p of [`/chain/main/tx/${T}`, '/chain/main/batch/', '/chain/main/batchx', '/chain/main/batch/x', `/chain/main/scripthash/${T}/txs`]) {
    seen.length = 0;
    const r = await worker.default.fetch(new Request('https://api.test' + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: [M(`/tx/${T}`)] }) }), env, { waitUntil() {} });
    ok(`POST ${p.replace(/[0-9a-f]{64}/g, '<64hex>')} -> 4xx, nothing asked`, r.status >= 400 && r.status < 500 && !seen.length, `status ${r.status}, asked ${seen.length}`);
  }
}

console.log('\nnothing of the caller reaches an explorer:');
{
  seen.length = 0;
  const r = await batch([M(`/scripthash/${hex('34')}/txs`), M(`/tx/${hex('35')}`)], { headers: { 'content-type': 'application/json', 'x-tacit-sender': 'tok', cookie: 'a=b', 'x-forwarded-for': '203.0.113.7', 'user-agent': 'person-agent', origin: 'https://tacit.finance' } });
  const h = JSON.stringify(seen.map((s) => s.headers));
  ok('answered', r.status === 200);
  ok('no caller header was passed on', seen.length >= 2 && seen.every((s) => Object.keys(s.headers).join() === 'user-agent' && /^tacit-chain-proxy/.test(s.headers['user-agent'])) && !/tok|a=b|203\.0\.113|person-agent|application\/json/.test(h), h);
}

console.log('\nthe reads run a few at a time, and a duplicate costs one explorer call:');
{
  let live = 0, peak = 0;
  const ids = Array.from({ length: 30 }, (_, i) => `66${i.toString(16).padStart(62, '0')}`);
  custom = async (url, path) => {
    if (!ids.some((x) => path.includes(x))) return;
    live++; peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 15));
    live--;
    return J({ txid: path, status: { confirmed: false } });
  };
  seen.length = 0;
  const r = await batch([...ids.map((i) => M(`/tx/${i}`)), M(`/tx/${ids[0]}`)]);
  const out = await r.json();
  ok('31 reads answered', r.status === 200 && out.length === 31 && out.every((o) => o.status === 200));
  ok('  never more than 6 at once', peak > 1 && peak <= 6, `peak ${peak}`);
  custom = null;
  const S = hex('77');
  seen.length = 0;
  await batch([M(`/scripthash/${S}/txs`), M(`/scripthash/${S}/txs`), M(`/scripthash/${S}/txs`)]);
  ok('one script asked three times: one explorer call', seen.filter((s) => s.path.includes(S)).length === 1, `calls ${seen.filter((s) => s.path.includes(S)).length}`);
}

console.log('\nanswers that do not fit one reply come back to be asked alone:');
{
  const ids = Array.from({ length: 4 }, (_, i) => `44${i.toString(16).padStart(62, '0')}`);
  custom = (url, path) => (ids.some((x) => path.includes(x)) ? new Response('[' + '"x",'.repeat(1_200_000 / 4) + '"x"]', { status: 200, headers: { 'Content-Type': 'application/json' } }) : undefined);
  const r = await batch(ids.map((i) => M(`/scripthash/${i}/txs`)));
  const out = await r.json();
  const fits = out.filter((o) => o.status === 200).length, alone = out.filter((o) => o.status === 413 && o.alone === true).length;
  ok('some fit (up to 4 MiB in all) and the others are marked alone', r.status === 200 && fits >= 1 && fits < 4 && fits + alone === 4, JSON.stringify(out.map((o) => [o.status, o.alone])));
  custom = null;
}

console.log('\nthe batch has a time limit:');
{
  const real = globalThis.setTimeout;
  const slow = hex('aa');
  custom = (url, path) => (path.includes(slow) ? new Promise(() => {}) : undefined);
  globalThis.setTimeout = (fn, ms, ...a) => real(fn, ms >= 40_000 ? 30 : ms, ...a);   // the 40 s limit, as 30 ms
  const r = await batch([M(`/tx/${slow}/status`), M(`/tx/${hex('ab')}/status`)]);
  globalThis.setTimeout = real;
  const out = await r.json();
  ok('a read that never answers is a 504 entry; the other is answered', r.status === 200 && out[0].status === 504 && out[1].status === 200, JSON.stringify(out.map((o) => o.status)));
  custom = null;
}

console.log('\nthe worker\'s single-read door is as it was (GET only):');
{
  const r = await worker.default.fetch(new Request(`https://api.test/chain/main/tx/${hex('ee')}`, { method: 'POST', body: '{}' }), env, { waitUntil() {} });
  ok('POST to a single read -> 400', r.status === 400);
  const g = await worker.default.fetch(new Request(`https://api.test/chain/main/tx/${hex('ef')}`), env, { waitUntil() {} });
  ok('GET still answers', g.status === 200);
}
console.log('\na failing read is its own entry, not a failed batch:');
{
  const OK = hex('88'), DOWN = hex('99');
  custom = (url, path) => (path === `/tx/${DOWN}/status` ? new Response('{"error":"down"}', { status: 503, headers: { 'Content-Type': 'application/json' } }) : undefined);
  const r = await batch([M(`/tx/${OK}/status`), M(`/tx/${DOWN}/status`)]);
  const out = await r.json();
  ok('the batch is 200; the good read is 200 and the failing one is not', r.status === 200 && out[0].status === 200 && out[1].status >= 500, JSON.stringify(out));
  ok('  a 5xx is never a 404 or an empty list', out[1].status !== 404 && out[1].status !== 200);
  custom = null;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
