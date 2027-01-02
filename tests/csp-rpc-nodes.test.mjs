// Every page that reads a chain through the shared node lists (dapp/eth-nodes.js) names every node of those lists in its connect-src, or the browser blocks
// the read of that node and the page falls to the next one with an error in the console. A node added to a list must be added to these pages.
//   node tests/csp-rpc-nodes.test.mjs

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { ETH_NODES, ETH_LOG_NODES, ETH_ARCHIVE_NODES, BASE_NODES, ROBINHOOD_NODES } from '../dapp/eth-nodes.js';
import { ROUTE } from '../dapp/private-route.js';
import { TACIT_CHAIN } from '../dapp/tacit-chain-config.js';

// the pages whose script imports the lists (the front page and TAC's page, the pay page for Ethereum pools, the Bitcoin pool's Ethereum side, the tasks page, and the
// Discord, face, governance and shop pages)
const PAGES = ['index.html', 'tac/index.html', 'pay/eth/index.html', 'sats/index.html', 'tasks/index.html', 'discord/index.html', 'face/index.html', 'govern/index.html', 'shop/index.html'];
const origin = (u) => new URL(u).origin;
const nodes = [...new Set([...ETH_NODES, ...ETH_LOG_NODES, ...ETH_ARCHIVE_NODES, ...BASE_NODES, ...ROBINHOOD_NODES].map(origin))];

let n = 0;
for (const page of PAGES) {
  const html = readFileSync(new URL(`../dapp/${page}`, import.meta.url), 'utf8');
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1];
  assert.ok(csp, `${page} carries a CSP`);
  const connect = (csp.match(/connect-src([^;]*)/)?.[1] || '').split(/\s+/).filter(Boolean);
  if (connect.includes('https:')) { console.log(`  ok - ${page}: any https host`); n++; continue; }
  const missing = nodes.filter((o) => !connect.includes(o));
  assert.deepEqual(missing, [], `${page} leaves out ${missing.join(', ')}`);
  console.log(`  ok - ${page}: all ${nodes.length} node hosts`); n++;
}
// the Bitcoin page reads Ethereum only (the price and the pool), and the classic page's script reads it through the same list: every node of the Ethereum list
for (const page of ['btc/index.html', 'classic.html']) {
  const html = readFileSync(new URL(`../dapp/${page}`, import.meta.url), 'utf8');
  const connect = (html.match(/Content-Security-Policy" content="[^"]*?connect-src([^;]*)/)?.[1] || '').split(/\s+/).filter(Boolean);
  const missing = [...new Set(ETH_NODES.map(origin))].filter((o) => !connect.includes(o));
  assert.deepEqual(missing, [], `${page} leaves out ${missing.join(', ')}`);
  console.log(`  ok - ${page}: every Ethereum node host`); n++;
}
// A page that lets the private route's forwarders through lets through the public relays it falls back to when no forwarder answers (docs/PRIVATE-ROUTE-NOSTR.md);
// and the vote page reads TAC on the Tacit chain from its leader. Every page in dapp/ is looked at, so a new one is covered as it is added.
{
  const root = new URL('../dapp/', import.meta.url), csp = (html) => (html.match(/Content-Security-Policy"[^>]*?connect-src([^;]*)/)?.[1] || '').split(/\s+/).filter(Boolean);
  let carry = 0;
  for (const page of readdirSync(root, { recursive: true }).map(String).filter((f) => f.endsWith('.html'))) {
    const connect = csp(readFileSync(new URL(page, root), 'utf8'));
    if (!ROUTE.forwarders.some((h) => connect.includes(h)) || connect.includes('wss:')) continue;
    const missing = [...ROUTE.forwarders, ...ROUTE.nostr].filter((h) => !connect.includes(h));
    assert.deepEqual(missing, [], `${page} leaves out ${missing.join(', ')}`); carry++;
  }
  assert.ok(carry > 12, `the pages that carry the private route were found (${carry})`);
  assert.ok(csp(readFileSync(new URL('govern/index.html', root), 'utf8')).includes(new URL(TACIT_CHAIN.leader).origin), 'govern/index.html allows the chain leader');
  console.log(`  ok - ${carry} pages: every host of the private route; the vote page: the chain leader`); n++;
}
// The public stats page reads through its own list (dapp/stats/read.js CHAINS: the nodes and the block explorers of each chain, and the API): every one of them is in its connect-src,
// or the browser blocks that node and the read goes on to the next with an error in the console (a Base node the page names was missing).
{
  const { CHAINS, API } = await import('../dapp/stats/read.js');
  const html = readFileSync(new URL('../dapp/stats/index.html', import.meta.url), 'utf8');
  const connect = (html.match(/Content-Security-Policy"[^>]*?connect-src([^;]*)/)?.[1] || '').split(/\s+/).filter(Boolean);
  const named = [...new Set([...Object.values(CHAINS).flatMap((c) => [...c.rpc, c.bs]), API].filter(Boolean).map(origin))];
  const missing = named.filter((o) => !connect.includes(o));
  assert.deepEqual(missing, [], `stats/index.html leaves out ${missing.join(', ')}`);
  console.log(`  ok - stats/index.html: the ${named.length} hosts its reader names`); n++;
}
console.log(`csp-rpc-nodes: ${n} pages ok`);
