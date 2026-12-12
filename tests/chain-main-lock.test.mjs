// GET /chain/main/lock/<txid>: a transaction as two explorers of different operators show it, for a page about to lock funds against a Bitcoin lock. 200 only when two agree (same txid, same confirmed flag and
// block hash, same inputs and outputs); 404 when both say they do not have it; 409 when what they show differs; 202 with the one view when only one could be asked; 502 when none could be.
// It costs the asker two reads of its allowance.
//
// Runs offline with a stubbed fetch (no explorer is asked): node tests/chain-main-lock.test.mjs
const seen = [];
let answer = () => null;   // (host, url) => Response | null (null: the connection fails)
globalThis.fetch = async (url, init = {}) => {
  seen.push({ url: String(url), headers: Object.fromEntries(new Headers(init.headers || {})) });
  const r = answer(new URL(String(url)).host, String(url));
  if (!r) throw new TypeError('Failed to fetch');
  return r;
};
const worker = await import('../worker/src/index.js');
const counts = new Map();
const kv = { get: async (k) => counts.get(k) ?? null, put: async (k, v) => { counts.set(k, v); }, delete: async (k) => { counts.delete(k); } };
const T = 'cd'.repeat(32), SPK = '0020' + 'ab'.repeat(32);
const tx = (o = {}) => ({ txid: T, vin: [{ txid: 'ee'.repeat(32), vout: 1 }], vout: [{ value: 50000, scriptpubkey: SPK }, { value: 700, scriptpubkey: '0014' + 'aa'.repeat(20) }], status: { confirmed: true, block_height: 900000, block_hash: '0'.repeat(63) + '1' }, ...o });
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
let n = 0;
const lock = (path = `/lock/${T}`, init = {}, e = { REGISTRY_KV: kv }) => worker.default.fetch(new Request('https://api.test/chain/main' + path, { headers: { 'cf-connecting-ip': `198.18.0.${++n}` }, ...init }), e, { waitUntil() {} });
const hosts = () => [...new Set(seen.map((s) => new URL(s.url).host))];

let pass = 0, fail = 0;
const ok = (name, c, d) => { if (c) { console.log('  PASS  ' + name); pass++; } else { console.log('  FAIL  ' + name + (d ? ' - ' + d : '')); fail++; } };

console.log('\ntwo explorers that show the lock alike: 200');
{
  answer = () => J(tx());
  seen.length = 0;
  const r = await lock();
  ok('200 with the transaction, and it was asked of two explorers of different operators', r.status === 200 && (await r.json()).txid === T && hosts().length === 2
    && new Set(hosts().map((h) => h.split('.').slice(-2).join('.'))).size === 2, `${r.status} ${hosts()}`);
  ok('  nothing of the caller went to an explorer, and the answer is not kept', seen.every((s) => Object.keys(s.headers).join() === 'user-agent') && /no-store/.test(r.headers.get('Cache-Control') || ''));
}

console.log('\nwhat the two show differing, or one not having it: 409 and never 200');
{
  const alike = (o) => { const hostsSeen = []; return (h) => { hostsSeen.push(h); return J(hostsSeen.length === 1 ? tx() : tx(o)); }; };
  for (const [name, o] of [
    ['another block hash', { status: { confirmed: true, block_height: 900000, block_hash: 'f'.repeat(64) } }],
    ['one confirmed and one not', { status: { confirmed: false } }],
    ['another output value', { vout: [{ value: 49999, scriptpubkey: SPK }, { value: 700, scriptpubkey: '0014' + 'aa'.repeat(20) }] }],
    ['another output script', { vout: [{ value: 50000, scriptpubkey: '0020' + 'cd'.repeat(32) }, { value: 700, scriptpubkey: '0014' + 'aa'.repeat(20) }] }],
    ['another input', { vin: [{ txid: 'ee'.repeat(32), vout: 2 }] }],
    ['an output fewer', { vout: [{ value: 50000, scriptpubkey: SPK }] }],
  ]) {
    answer = alike(o);
    const r = await lock();
    ok(`${name}: 409`, r.status === 409, `status ${r.status}`);
  }
  const first = []; answer = (h) => { first.push(h); return first.length === 1 ? J(tx()) : new Response('Transaction not found', { status: 404 }); };
  ok('one has it and one says it is not there: 409', (await lock()).status === 409);
  answer = () => new Response('Transaction not found', { status: 404 });
  ok('both say it is not there: 404', (await lock()).status === 404);
}

console.log('\nonly one could be asked: 202 with its view (the page waits for a second), never 200');
{
  // only mempool hosts answer: three hosts, one operator
  answer = (h) => (/mempool\.space$/.test(h) ? J(tx()) : null);
  seen.length = 0;
  let r = await lock();
  ok('hosts of one operator are one source: 202', r.status === 202 && (await r.json()).txid === T, `status ${r.status}`);
  answer = (h) => (h === 'blockstream.info' ? J(tx()) : new Response('busy', { status: 503 }));
  r = await lock();
  ok('one answers and the rest refuse: 202', r.status === 202, `status ${r.status}`);
  answer = (h) => (h === 'blockstream.info' ? new Response('Transaction not found', { status: 404 }) : null);
  r = await lock();
  ok('the one that answers says it is not there: not 200, not 404 (it needs a second), 502', r.status === 502, `status ${r.status}`);
  answer = () => null;
  r = await lock();
  ok('none answers: 502', r.status === 502, `status ${r.status}`);
  answer = () => new Response('<html>hello</html>', { status: 200 });
  r = await lock();
  ok('answers that are not a transaction do not count: 502', r.status === 502, `status ${r.status}`);
  answer = () => J(tx({ txid: 'ab'.repeat(32) }));
  r = await lock();
  ok('answers for another txid do not count: 502', r.status === 502, `status ${r.status}`);
  answer = () => J({ ...tx(), status: {} });
  r = await lock();
  ok('answers with no confirmed flag do not count: 502', r.status === 502, `status ${r.status}`);
}

console.log('\na failing explorer is replaced by the next, and our own node is one source:');
{
  const asked = [];
  answer = (h) => { asked.push(h); return asked.length <= 2 ? null : J(tx()); };
  const r = await lock();
  ok('the first two fail, the next two agree: 200', r.status === 200, `status ${r.status}, ${asked.length} asks`);
  ok('  and no more than four were asked', asked.length <= 4, String(asked.length));
  const own = { REGISTRY_KV: kv, OWN_ESPLORA: 'https://node.test/esplora', OWN_ESPLORA_INDEX: '1' };
  answer = (h) => (h === 'node.test' ? J(tx()) : /mempool\.space$/.test(h) ? J(tx()) : null);
  seen.length = 0;
  const r2 = await lock(`/lock/${T}`, {}, own);
  ok('our own node and one public explorer agree: 200 (the node counts as one)', r2.status === 200 && hosts().includes('node.test'), `status ${r2.status} ${hosts()}`);
  answer = (h) => (h === 'node.test' ? J(tx()) : null);
  const r3 = await lock(`/lock/${T}`, {}, own);
  ok('our own node alone is one: 202', r3.status === 202, `status ${r3.status}`);
}

console.log('\nonly the one read is carried, and it costs two:');
{
  answer = () => J(tx());
  for (const [name, p, init] of [['a POST', `/lock/${T}`, { method: 'POST', body: '{}' }], ['a query', `/lock/${T}?x=1`, {}], ['uppercase hex', `/lock/${T.toUpperCase()}`, {}], ['a short id', `/lock/${T.slice(2)}`, {}], ['a path past it', `/lock/${T}/0`, {}], ['no id', '/lock/', {}]]) {
    seen.length = 0;
    const r = await lock(p, init);
    ok(`${name} -> 4xx, nothing asked`, r.status >= 400 && r.status < 500 && !seen.length, `status ${r.status}, asked ${seen.length}`);
  }
  // the asker's allowance: one lock read takes two tokens of the bucket a plain read takes one of
  const spent = async (path) => {
    counts.clear();
    await worker.default.fetch(new Request('https://api.test/chain/main' + path, { headers: { 'cf-connecting-ip': '203.0.113.50' } }), { REGISTRY_KV: kv }, { waitUntil() {} });
    const e = [...counts.entries()].find(([k]) => /rl:chainget:/.test(k));
    const g = [...counts.entries()].find(([k]) => /rl:chainget-all:/.test(k));
    return [300 - JSON.parse(e[1]).tokens, 600 - JSON.parse(g[1]).tokens];
  };
  const plain = await spent(`/tx/${T}`), twice = await spent(`/lock/${T}`);
  ok('a plain read costs one of the asker\'s allowance and one of the shared one', plain[0] === 1 && plain[1] === 1, JSON.stringify(plain));
  ok('a lock read costs two of each', twice[0] === 2 && twice[1] === 2, JSON.stringify(twice));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
