// Read-only check of the dapp's built-in Ethereum endpoints against the real nodes (network needed; not part of the offline suite):
// each answers eth_blockNumber, and each that the page asks for logs returns the core's Published logs over one 9,500-block window
// (the window the page reads in) from a null origin with CORS open. publicnode is kept for calls only: it refuses archive log ranges.
//   node tests/tacit-v2-dapp-endpoints-live.mjs
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../build/tacit-v2-dapp/src/entry.js', import.meta.url), 'utf8');
// (the list names the house endpoint by its constant: each name in it is read from its own `const NAME = '…'` line)
const named = (n) => { const m = src.match(new RegExp(`const ${n} = '([^']+)';`)); if (!m) throw new Error(`entry.js: no const ${n}`); return m[1]; };
const urls = src.match(/const DEFAULT_RPCS = \[([^\]]+)\];/)[1].split(',').map((x) => x.trim()).filter(Boolean).map((x) => (/^'[^']+'$/.test(x) ? x.slice(1, -1) : named(x)));
if (!urls.length || !urls.every((u) => /^https:\/\//.test(u))) throw new Error(`entry.js: the endpoint list could not be read: ${urls.join(' ')}`);
const CORE = '0x000000000000001a8f86d612db457d7c0252a282', BORN = 26645808, CALLS_ONLY = new Set(['https://ethereum-rpc.publicnode.com']);
// the page's own content type (rpc.js); nownodes takes only application/json
const ask = async (u, method, params) => {
  const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'null' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30_000) });
  const cors = r.headers.get('access-control-allow-origin');
  const j = await r.json();
  if (j.error) throw new Error(`${j.error.code} ${String(j.error.message).slice(0, 80)}`);
  return { result: j.result, cors };
};
let bad = 0, counts = new Set();
for (const u of urls) {
  try {
    const { result: head, cors } = await ask(u, 'eth_blockNumber', []);
    let line = `ok    ${u} head ${parseInt(head, 16)} cors ${cors}`;
    if (cors !== '*' && cors !== 'null') { bad++; line = `FAIL  ${u}: CORS ${cors}`; }
    if (!CALLS_ONLY.has(u)) {
      const { result: logs } = await ask(u, 'eth_getLogs', [{ address: CORE, fromBlock: '0x' + BORN.toString(16), toBlock: '0x' + (BORN + 9499).toString(16) }]);
      counts.add(logs.length); line += ` | 9,500-block logs: ${logs.length}`;
    } else line += ' | calls only (no archive logs)';
    console.log(line);
  } catch (e) { bad++; console.log(`FAIL  ${u}: ${e.message}`); }
}
if (counts.size > 1) { bad++; console.log(`FAIL  the log endpoints disagree: ${[...counts].join(' vs ')}`); }
console.log(bad ? `endpoints: ${bad} FAILED` : 'endpoints: all ok'); process.exit(bad ? 1 : 0);
