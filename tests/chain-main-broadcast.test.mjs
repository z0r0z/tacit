// POST /chain/main/broadcast <transaction hex>: a page's broadcast through the private route (dapp/esplora-route.js esploraBroadcaster). The body is the transaction hex and nothing else (as text, or as one
// JSON string, which is what the sealed route carries). It must read as exactly one serialized transaction, or it is refused before it is counted or sent anywhere. The explorers that are not cooling are sent it
// together, each for a short time; the txid is worked out here and an explorer's 200 counts only when it says that txid.
//
// Runs offline with a stubbed fetch (no explorer is asked): node tests/chain-main-broadcast.test.mjs
import { createHash } from 'node:crypto';
const seen = [];
let custom = null;   // (url, init) => Response | Promise | undefined: a case's own answer for an explorer
const txids = new Map();   // hex -> the txid the built transaction really has (worked out by the builder below, not by the worker)
globalThis.fetch = async (url, init = {}) => {
  seen.push({ url: String(url), method: init.method || 'GET', body: init.body, headers: Object.fromEntries(new Headers(init.headers || {})) });
  if (custom) { const c = await custom(String(url), init); if (c) return c; }
  return new Response(txids.get(init.body) || 'f'.repeat(64), { status: 200, headers: { 'Content-Type': 'text/plain' } });
};
const worker = await import('../worker/src/index.js');
const counts = new Map();
const env = { REGISTRY_KV: { get: async (k) => counts.get(k) ?? null, put: async (k, v) => { counts.set(k, v); }, delete: async (k) => { counts.delete(k); } } };
const post = (body, init = {}) => worker.default.fetch(new Request('https://api.test/chain/main/broadcast', { method: 'POST', headers: { 'content-type': 'text/plain', 'cf-connecting-ip': init.ip || '203.0.113.7' }, body, ...init }), env, { waitUntil() {} });

let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { console.log('  PASS  ' + n); pass++; } else { console.log('  FAIL  ' + n + (d ? ' - ' + d : '')); fail++; } };
const sha = (b) => createHash('sha256').update(b).digest();
const varint = (n) => (n < 0xfd ? Buffer.from([n]) : Buffer.from([0xfd, n & 255, n >> 8]));
const le = (n, w) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return Buffer.from(b.subarray(0, w)); };
// A serialized transaction built from its parts. `txid` is double SHA-256 of the serialization without the witness, reversed: worked out here from the parts the builder wrote.
function build({ segwit = false, ins = 1, outs = 2, seed = 1, witness = true } = {}) {
  const inputs = Buffer.concat(Array.from({ length: ins }, (_, i) => Buffer.concat([Buffer.alloc(32, seed + i), le(i, 4), varint(0), le(0xfffffffd, 4)])));
  const outputs = Buffer.concat(Array.from({ length: outs }, (_, i) => Buffer.concat([le(1000 + i, 8), varint(22), Buffer.from([0x00, 0x14]), Buffer.alloc(20, 0xa0 + i)])));
  const stripped = Buffer.concat([le(2, 4), varint(ins), inputs, varint(outs), outputs, le(0, 4)]);
  const stack = (sig) => Buffer.concat([varint(2), varint(sig), Buffer.alloc(sig, 0x30), varint(33), Buffer.alloc(33, 0x02)]);
  const full = segwit ? Buffer.concat([le(2, 4), Buffer.from([0, 1]), varint(ins), inputs, varint(outs), outputs, ...Array.from({ length: ins }, () => (witness ? stack(71) : varint(0))), le(0, 4)]) : stripped;
  const hex = full.toString('hex'), txid = Buffer.from(sha(sha(stripped))).reverse().toString('hex');
  txids.set(hex, txid);
  return { hex, txid, wtxid: Buffer.from(sha(sha(full))).reverse().toString('hex') };
}
const LEGACY = build({ seed: 1 }), SEGWIT = build({ segwit: true, ins: 2, seed: 9 });
const posts = () => seen.filter((s) => s.method === 'POST');
const ip = (() => { let n = 0; return () => `198.18.${(n >> 8) & 255}.${n++ & 255}`; })();

console.log('\na valid transaction, as text and as a JSON string:');
{
  seen.length = 0;
  let r = await post(LEGACY.hex, { ip: ip() });
  ok('text: 200 and the txid', r.status === 200 && (await r.text()) === LEGACY.txid, `status ${r.status}`);
  ok('  the explorers got exactly the hex, as a POST to /tx, with no header of the caller\'s', posts().length >= 3 && posts().every((s) => s.body === LEGACY.hex && /\/tx$/.test(s.url) && !s.headers['cf-connecting-ip'] && !s.headers.cookie));
  ok('  no store', /no-store/.test(r.headers.get('Cache-Control') || ''));
  ok('  every explorer was sent it once', new Set(posts().map((s) => s.url)).size === posts().length && posts().length >= 5, `${posts().length} posts`);
  seen.length = 0;
  r = await post(JSON.stringify(SEGWIT.hex.toUpperCase()), { headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip() } });
  ok('JSON string, uppercase hex, with a witness: 200 and the txid (not the witness id), and it is sent in lowercase', r.status === 200 && (await r.text()) === SEGWIT.txid && SEGWIT.txid !== SEGWIT.wtxid && posts().every((s) => s.body === SEGWIT.hex), `status ${r.status}`);
}

console.log('\nwhat is not exactly a transaction is refused, and nothing is sent to any explorer:');
{
  const ok1 = (hex) => hex.length >= 120;
  const bad = [
    ['a GET', () => worker.default.fetch(new Request('https://api.test/chain/main/broadcast'), env, { waitUntil() {} })],
    ['a query', () => worker.default.fetch(new Request('https://api.test/chain/main/broadcast?x=1', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: LEGACY.hex }), env, { waitUntil() {} })],
    ['a PUT', () => worker.default.fetch(new Request('https://api.test/chain/main/broadcast', { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: LEGACY.hex }), env, { waitUntil() {} })],
    ['no content type', () => post(new TextEncoder().encode(LEGACY.hex), { headers: {} })],
    ['another content type', () => post(LEGACY.hex, { headers: { 'content-type': 'application/octet-stream' } })],
    ['a JSON object', () => post(JSON.stringify({ hex: LEGACY.hex }), { headers: { 'content-type': 'application/json' } })],
    ['a JSON list of one', () => post(JSON.stringify([LEGACY.hex]), { headers: { 'content-type': 'application/json' } })],
    ['JSON that does not parse', () => post('"abc', { headers: { 'content-type': 'application/json' } })],
    ['hex with a word in it', () => post(LEGACY.hex + 'zz')],
    ['hex with a space or a 0x', () => post('0x' + LEGACY.hex)],
    ['an odd count of digits', () => post(LEGACY.hex + 'a')],
    ['empty', () => post('')],
    ['too short', () => post('ab'.repeat(40))],
    ['hex plus a path', () => post(LEGACY.hex + '/../../x')],
    ['a URL', () => post('https://mempool.space/api/tx')],
    // hex-shaped data of a good length that is not a transaction
    ['120 hex digits of anything', () => post('ab'.repeat(60))],
    ['200 bytes of 0xff', () => post('ff'.repeat(200))],
    ['a transaction with a byte after the lock time', () => post(LEGACY.hex + '00')],
    ['a transaction cut short', () => post(LEGACY.hex.slice(0, -8))],
    ['a transaction cut in the middle of an output', () => post(LEGACY.hex.slice(0, 200))],
    ['no inputs', () => post('02000000' + '00' + '01' + '00e1f50500000000' + '16' + '0014' + 'a0'.repeat(20) + '00000000' + '00'.repeat(40))],
    ['a witness marker with another flag', () => post(SEGWIT.hex.replace(/^02000000(0001)/, '02000000' + '0002'))],
    ['a witness marker with every stack empty', () => post(build({ segwit: true, ins: 2, seed: 20, witness: false }).hex)],
    ['an input count that runs past the end', () => post('02000000' + 'fd' + 'ffff' + 'ab'.repeat(100))],
    ['a script length of 2^64', () => post('02000000' + '01' + 'ab'.repeat(32) + '00000000' + 'ff' + 'ff'.repeat(8) + 'cd'.repeat(40))],
  ];
  for (const [name, go] of bad) {
    seen.length = 0;
    const r = await go();
    ok(`${name} -> 4xx, nothing sent`, r.status >= 400 && r.status < 500 && !seen.length, `status ${r.status}, sent ${seen.length}`);
  }
  seen.length = 0;
  const long = await post('ab'.repeat(200_001));
  ok('one byte over 200 kB -> 400, nothing sent', long.status === 400 && !seen.length, `status ${long.status}`);
  const huge = await post('ab'.repeat(210_000));
  ok('well over 200 kB -> 413, nothing sent', huge.status === 413 && !seen.length, `status ${huge.status}`);
  // a request that does not read as a transaction is not counted against anything: one sender's allowance (20) and the shared one are untouched by many of them
  const same = '198.51.100.99';
  for (let i = 0; i < 60; i++) await post('ab'.repeat(60 + (i % 7)), { ip: same });
  seen.length = 0;
  const after = await post(build({ seed: 77 }).hex, { ip: same });
  ok('sixty refused requests used none of the sender\'s allowance: a real transaction from it still goes', after.status === 200, `status ${after.status}`);
  ok('  and the shared allowance was not touched by them (nothing was kept under chainbcast-all but the real ones)', ![...counts.entries()].some(([k, v]) => /chainbcast-all/.test(k) && JSON.parse(v).tokens < 600 - 3), JSON.stringify([...counts.entries()].filter(([k]) => /chainbcast-all/.test(k))));
  void ok1;
}

console.log('\nan explorer\'s 200 counts only when it says this transaction\'s id:');
{
  const T = build({ seed: 31 });
  // the first explorers answer 200 with a page, or with another id; one tells the truth
  let n = 0;
  custom = (url, init) => { if (init.method === 'POST') { n++; if (n === 1) return new Response('<html>welcome</html>', { status: 200 }); if (n === 2) return new Response('a'.repeat(64), { status: 200 }); } };
  seen.length = 0;
  let r = await post(T.hex, { ip: ip() });
  ok('an HTML page and a wrong id are not a taking: the one that says the id is the answer, and the answer is the computed id', r.status === 200 && (await r.text()) === T.txid);
  // none says the id
  custom = (url, init) => (init.method === 'POST' ? new Response('<html>ok</html>', { status: 200 }) : undefined);
  r = await post(T.hex, { ip: ip() });
  ok('every explorer answers 200 with something that is not the id: not a success (502)', r.status === 502, `status ${r.status}`);
  // a 200 with the right id in capitals is the id
  custom = (url, init) => (init.method === 'POST' ? new Response(T.txid.toUpperCase() + '\n', { status: 200 }) : undefined);
  r = await post(T.hex, { ip: ip() });
  ok('the id in capitals with a newline is the id; the answer is the computed one in lowercase', r.status === 200 && (await r.text()) === T.txid);
  custom = null;
}

console.log('\nthe explorers answer together:');
{
  const T = build({ seed: 41 });
  // one refuses for its fee floor, another takes it
  let n = 0;
  custom = (url, init) => { if (init.method === 'POST') { n++; if (n === 1) return new Response('min relay fee not met, 100 < 110', { status: 400 }); } };
  seen.length = 0;
  let r = await post(T.hex, { ip: ip() });
  ok('a refusal for the fee is not the last word: another explorer takes it', r.status === 200 && posts().length >= 2, `status ${r.status}, ${posts().length} posts`);
  // every explorer refuses: the words of a refusal that is not for the fee are the answer when the others are for the fee
  let k = 0;
  custom = (url, init) => (init.method === 'POST' ? new Response(++k === 1 ? 'min relay fee not met' : 'bad-txns-inputs-missingorspent', { status: 400 }) : undefined);
  seen.length = 0;
  r = await post(T.hex, { ip: ip() });
  let said = await r.text();
  ok('every explorer refuses: 400 with the words of the refusal that is not the fee floor', r.status === 400 && /missingorspent/.test(said), `${r.status} ${said}`);
  custom = (url, init) => (init.method === 'POST' ? new Response('bad-txns-inputs-missingorspent', { status: 400 }) : undefined);
  r = await post(T.hex, { ip: ip() });
  ok('every explorer refuses alike: 400 with its words', r.status === 400 && /missingorspent/.test(await r.text()));
  // already known is passed on as it came (the caller reads it)
  custom = (url, init) => (init.method === 'POST' ? new Response('txn-already-known', { status: 400 }) : undefined);
  r = await post(T.hex, { ip: ip() });
  ok('"already known" is passed on as the explorer said it', r.status === 400 && /already-known/.test(await r.text()));
  custom = (url, init) => (init.method === 'POST' ? new Response('Transaction already in block chain', { status: 400 }) : undefined);
  r = await post(T.hex, { ip: ip() });
  ok('"already in block chain" is passed on too', r.status === 400 && /already in block chain/i.test(await r.text()));
  // every explorer fails
  custom = (url, init) => (init.method === 'POST' ? new Response('busy', { status: 503 }) : undefined);
  r = await post(T.hex, { ip: ip() });
  ok('none answers: 502', r.status === 502, `status ${r.status}`);
  custom = (url, init) => { if (init.method === 'POST') throw new TypeError('Failed to fetch'); };
  r = await post(T.hex, { ip: ip() });
  ok('none reachable: 502', r.status === 502, `status ${r.status}`);
  custom = null;
}

console.log('\nthe whole call is bounded: an explorer that never answers does not hold it, and none holds it past its own time:');
{
  const T = build({ seed: 51 });
  const hang = (url, init) => (init.method === 'POST' ? new Promise((_, rej) => init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))) : undefined);
  // (the explorers stay cooling from the cases above, so the ones asked together are the cooling ones in a second wave: the bound is the same)
  let first = true;
  custom = (url, init) => { if (init.method !== 'POST') return; if (first) { first = false; return hang(url, init); } };
  let t0 = Date.now();
  let r = await post(T.hex, { ip: ip() });
  ok('one explorer hangs and another takes it: answered at once, not after the hang', r.status === 200 && Date.now() - t0 < 3000, `status ${r.status}, ${Date.now() - t0} ms`);
  custom = hang;
  seen.length = 0; t0 = Date.now();
  r = await post(T.hex, { ip: ip() });
  const took = Date.now() - t0;
  ok('every explorer hangs: 502 within the bound (no abort-retry; well inside the page\'s 60 s)', r.status === 502 && took < 25_000, `status ${r.status}, ${took} ms`);
  ok('  and nothing was asked a second time', posts().length === new Set(posts().map((s) => s.url)).size, `${posts().length} posts`);
  custom = null;
}

console.log('\neach sender has an allowance:');
{
  seen.length = 0;
  let last = 0;
  for (let i = 0; i < 40; i++) { const r = await post(build({ seed: 100 + i }).hex, { ip: '198.51.100.5' }); last = r.status; if (r.status === 429) break; }
  ok('a sender that sends more than its allowance is refused with 429', last === 429);
  const other = await post(build({ seed: 150 }).hex, { ip: '198.51.100.6' });
  ok('another sender is not held up by it', other.status === 200, `status ${other.status}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
