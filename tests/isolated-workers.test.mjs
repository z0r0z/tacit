// The workers the front page and TAC's page start, loaded in a real browser with the headers the site sends (tools/site-isolation-rules.mjs). Those pages are
// cross-origin isolated, and an isolated page loads a worker only when the worker's script is sent with the embedder policy too; without it the worker's `error`
// event fires with no message, and the page can only say that proving stopped. So: every worker script the page starts must have a rule, and each must load.
//   [PLAYWRIGHT=<path to playwright-core>] node --test tests/isolated-workers.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, dirname, resolve, relative } from 'node:path';
import { ISOLATION_RULES, isolationHeaders } from '../tools/site-isolation-rules.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css' };

// Every worker script the page can start: those it names itself and those named by the modules it loads (followed through their quoted '/x.js' and './x.js' paths;
// the vendor bundles are not read), the threaded prover's found next to its module. One that is started under a name (worker-start.js) is `path name`.
function workersFrom(entry) {
  const seen = new Set(), found = new Set(), todo = [entry];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file) || !existsSync(file) || statSync(file).isDirectory() || file.startsWith(DAPP + 'vendor/')) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/new Worker\('(\/[^'?]+)|WORKER_URL = '(\/[^'?]+)/g)) found.add(m[1] || m[2]);
    const name = text.match(/startWorker\(u, '([\w-]+)'\)/)?.[1];
    for (const m of text.matchAll(/new URL\('(\.\/[^'?]+-worker\.js)(?:\?[^']*)?', import\.meta\.url\)/g)) found.add('/' + relative(DAPP, resolve(dirname(file), m[1])) + (name ? ` ${name}` : ''));
    for (const m of text.matchAll(/['"]((?:\.{1,2})?\/[A-Za-z0-9_./-]+\.js)(?:\?[^'"]*)?['"]/g)) todo.push(m[1].startsWith('/') ? join(DAPP, m[1]) : resolve(dirname(file), m[1]));
  }
  return { workers: [...found].sort(), files: seen };
}
const { workers: WORKERS, files: reached } = workersFrom(DAPP + 'index.html');

test('the page starts the workers this test is about', () => {
  for (const w of ['/evm-pool-prove-worker.js', '/evm-pool-sync-worker.js', '/holding-prove-worker.js', '/btc-pool/halo2-worker.js', ...['confidential-memo', 'confidential-chain-memo', 'confidential-bridge', 'confidential-tree'].map((n) => `/btc-pool/workers/scan-worker.js ${n}`), '/btc-pool/workers/btc-pool-scan-worker.js btc-pool-scan']) assert.ok(WORKERS.includes(w), `${w} is no longer started by the page: update this test`);
  for (const f of ['swap/later.js', 'btc-pool-halo2-prover.js']) assert.ok(reached.has(DAPP + f), `${f} is no longer reached from index.html: the scan for workers does not follow the page's modules`);
});

test('every worker script an isolated page starts has the embedder policy rule', () => {
  for (const w of WORKERS) assert.equal(isolationHeaders(w.split(' ')[0])['cross-origin-embedder-policy'], 'credentialless', `${w} would be sent without Cross-Origin-Embedder-Policy: add it to tools/site-isolation-rules.mjs and run tools/site-isolation-headers.mjs`);
});

let browser, server, base, bare;
before(async () => {
  // `bare` (a worker asked for with ?bare): the rules without the worker scripts' own, to show the browser refuses what this test guards
  bare = ISOLATION_RULES.filter(([path]) => !/-worker\.js$/.test(path) || path.startsWith('/btc-pool/'));
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), p = decodeURIComponent(u.pathname);
    const headers = isolationHeaders(p, u.searchParams.has('bare') ? bare : ISOLATION_RULES);
    if (p === '/tac/blank.html') { res.writeHead(200, { 'content-type': 'text/html', ...headers }); return res.end('<!doctype html><title>blank</title>'); }
    const f = join(DAPP, p);
    if (!f.startsWith(DAPP) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', ...headers });
    res.end(readFileSync(f));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ channel: 'chromium-headless-shell' });
});
after(async () => { await browser?.close(); server?.close(); });

// from an isolated page, start the worker and ask it something: 'loaded' when it answers, 'refused' when its error event fires
async function load(worker) {
  const [url, name] = worker.split(' ');
  const page = await browser.newPage();
  try {
    await page.goto(`${base}/tac/blank.html`);
    return await page.evaluate(([url, name]) => new Promise((resolve) => {
      const w = new Worker(url, { type: 'module', name });
      const t = setTimeout(() => { w.terminate(); resolve({ state: 'silent', isolated: crossOriginIsolated }); }, 8000);
      const done = (state, extra = {}) => { clearTimeout(t); w.terminate(); resolve({ state, isolated: crossOriginIsolated, ...extra }); };
      w.onerror = (e) => done('refused', { message: e.message || '' });
      w.onmessage = () => done('loaded');
      w.postMessage({ id: 1, op: 'ping' });
    }), [url, name]);
  } finally { await page.close(); }
}

for (const w of WORKERS) {
  test(`${w} loads from an isolated page`, async () => {
    const r = await load(w);
    assert.equal(r.isolated, true, 'the page is cross-origin isolated, as the site makes it');
    assert.equal(r.state, 'loaded', `${w}: ${r.state} ${r.message || ''}`);
  });
}

test('a file of several workers refuses a name it does not hold, so a page does the work itself at once', async () => {
  const r = await load('/btc-pool/workers/scan-worker.js nobody');
  assert.equal(r.state, 'refused');
  assert.match(r.message, /no worker here is named "nobody"/);
});

test('control: without its own rule a worker script does not load on an isolated page', async () => {
  const r = await load('/evm-pool-prove-worker.js?bare');
  assert.equal(r.isolated, true);
  assert.equal(r.state, 'refused', 'the browser no longer refuses a worker that lacks the policy: this test no longer guards what it was written for');
  assert.equal(r.message, '', 'a refusal carries no message, which is why the page cannot say what stopped');
});
