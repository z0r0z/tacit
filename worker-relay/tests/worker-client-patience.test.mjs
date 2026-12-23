// lib/worker-client.js: the reflection job is waited for as long as the API needs (it takes 5 to 14 minutes to assemble), and a failed request names its cause.
//   node worker-relay/tests/worker-client-patience.test.mjs
import http from 'node:http';
import { gzipSync } from 'node:zlib';

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ok -', m); else { fails++; console.log('  FAIL -', m); } };

let delayMs = 0, mode = 'ok';
const body = JSON.stringify({ jobId: '0xabc', attestedTo: 977875, blocks: 5, input: { data: 'x'.repeat(2_000_000) } });
const server = http.createServer((req, res) => {
  if (!/Bearer /.test(String(req.headers.authorization))) { res.writeHead(401); return res.end(); }
  setTimeout(() => {
    if (mode === 'reset') return req.socket.destroy();
    if (mode === '503') { res.writeHead(503, { 'content-type': 'application/json' }); return res.end('{}'); }
    if (mode === 'gzip') { const z = gzipSync(body); res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' }); return res.end(z); }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(body);
  }, delayMs);
}).listen(0);
await new Promise((r) => server.on('listening', r));
process.env.RPC_URL ||= 'http://127.0.0.1:1';            // config.js asks for these at import; nothing here reads a chain
process.env.POOL_ADDR ||= '0x000000000Ed1eabD231Be41d93b719056F7febFC';
process.env.CHAIN_ID ||= '1';
process.env.WORKER_BASE = `http://127.0.0.1:${server.address().port}`;
process.env.BOX_TOKEN = 'test-token';
process.env.NETWORK = 'mainnet';
const { reflectionJob } = await import('../src/lib/worker-client.js');

// a job that takes a while to come is received
delayMs = 1500;
let j = await reflectionJob({ maxBlocks: 5 });
ok(j.jobId === '0xabc' && j.input?.data?.length === 2_000_000, 'a 2 MB job that took 1.5 s to answer is received whole');
// a gzipped one too (the API's edge compresses)
mode = 'gzip'; delayMs = 200;
j = await reflectionJob({ maxBlocks: 5 });
ok(j.jobId === '0xabc' && j.input?.data?.length === 2_000_000, 'and a gzipped one');
// a refusal says so, as before
mode = '503'; delayMs = 0;
j = await reflectionJob({ maxBlocks: 5 });
ok(j.unavailable === 503, 'an HTTP refusal reads as { unavailable: status }');
// a dropped connection names its cause instead of a bare "fetch failed"
mode = 'reset';
let err = null; try { await reflectionJob({ maxBlocks: 5 }); } catch (e) { err = e; }
ok(err && /ECONNRESET|socket hang up/i.test(err.message), `a reset connection says why (${err && err.message})`);
// no answer in the allowed time ends the wait and says so
process.env.REFLECTION_JOB_PATIENCE_MS = '300';
const again = await import('../src/lib/worker-client.js?short');
mode = 'ok'; delayMs = 2000;
err = null; try { await again.reflectionJob({ maxBlocks: 5 }); } catch (e) { err = e; }
ok(err && /no answer within/.test(err.message), `an answer that does not come ends the wait with a clear reason (${err && err.message})`);

server.close(); server.closeAllConnections?.();
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
