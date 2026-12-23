// A Bitcoin source that answers 501 does not serve that path (our own node's esplora reads leave a few out: /mempool/recent, a block's tx pages, a very busy
// address). The next source is asked, and nothing is held against the first: no cooldown (which would also pause the block reads it does serve), no
// failure score, and the source that answered instead is not made the new first choice. A real 5xx still cools the source it came from.
// Offline: node tests/upstream-501-not-served.test.mjs
const calls = [];   // every URL asked, in order
let ownTx = 501;    // what the own node answers for a /tx path
globalThis.fetch = async (url) => {
  const u = String(url);
  calls.push(u);
  const own = u.startsWith('https://own.main.test/api');
  if (own && /\/tx\//.test(u)) return new Response(ownTx === 200 ? '{"txid":"aa"}' : 'not here', { status: ownTx });
  if (/\/raw$/.test(u)) return new Response(new Uint8Array(own ? [9, 9] : [1, 1]), { status: 200 });
  return new Response(own ? 'own' : 'public', { status: 200 });
};
const { apiText, apiRawBytes } = await import('../worker/src/index.js');

let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { console.log('  PASS  ' + n); pass++; } else { console.log('  FAIL  ' + n + (d ? ' - ' + d : '')); fail++; } };
const hostsAsked = (from) => calls.slice(from).map((u) => new URL(u).host);
const env = { MAINNET_API: 'https://own.main.test/api' };   // ours first; the public mirrors follow it

// 1. a path it does not serve: answered by the next source, in one pass
let from = calls.length;
let body = await apiText(env, '/tx/aa', {}, 'mainnet');
ok('a 501 falls through to the next source, which answers', body === 'public', body);
ok('it asked ours once, then one public source', hostsAsked(from).length === 2 && hostsAsked(from)[0] === 'own.main.test', hostsAsked(from).join(','));

// 2. ours is not cooling: the block read still goes to it first, and the next read it serves starts there too
from = calls.length;
const raw = await apiRawBytes(env, '/block/00/raw', 'mainnet');
ok('the block read still goes to our node (no cooldown from the 501)', raw[0] === 9 && hostsAsked(from)[0] === 'own.main.test', `${raw} ${hostsAsked(from).join(',')}`);
from = calls.length;
body = await apiText(env, '/blocks/tip/height', {}, 'mainnet');
ok('the public source that answered the 501 is not the new start', body === 'own' && hostsAsked(from)[0] === 'own.main.test', `${body} ${hostsAsked(from).join(',')}`);

// 3. a real server fault still cools the source it came from (the change is for 501 only)
ownTx = 500;
await apiText(env, '/tx/bb', {}, 'mainnet').catch(() => {});
from = calls.length;
const raw2 = await apiRawBytes(env, '/block/01/raw', 'mainnet');
ok('a 500 still puts our node aside: the block read goes to a public source', raw2[0] === 1 && !hostsAsked(from).includes('own.main.test'), `${raw2} ${hostsAsked(from).join(',')}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
