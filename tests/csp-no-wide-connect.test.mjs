// No page lets its scripts connect to "any host". A connect-src of a bare scheme (https:, http:, wss:, ws:), a bare *, or a wildcard over a hosting platform anybody can
// register a name on, would leave a page free to send whatever it holds to anyone who stood up a server there. Each page names the hosts its code reaches
// (tests/csp-rpc-nodes.test.mjs holds the node lists to that). A page that is wide on purpose is named below with its reason; a new wide page fails here until it is.
//   node tests/csp-no-wide-connect.test.mjs

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAPP = join(dirname(fileURLToPath(import.meta.url)), '..', 'dapp');

// wide on purpose: the person types the endpoints these pages talk to
const BY_DESIGN = {
  'tasks/index.html': 'the person sets their own nodes, rewards service and keepers there: any https URL, or a node on this machine',
  'starfish/app/tacit-v2.html': 'the one-file Starfish wallet: the person names the Ethereum endpoints it reads and the leaders it uses',
};
// hosting where anybody can register a name under the domain
const SHARED = ['onrender.com', 'workers.dev', 'pages.dev', 'github.io', 'vercel.app', 'netlify.app', 'herokuapp.com', 'web.app', 'firebaseapp.com', 'eth.limo', 'wei.limo', 'gwei.limo',
  'amazonaws.com', 'cloudfront.net', 'fly.dev', 'railway.app', 'azurewebsites.net', 'ipfs.io', 'dweb.link'];
const bareScheme = (s) => /^(?:https?|wss?):$/i.test(s) || s === '*';
const sharedWildcard = (s) => { const m = /^(?:[a-z]+:\/\/)?\*\.([^/:]+(?:\.[^/:]+)*)/i.exec(s); return m && SHARED.some((d) => m[1].toLowerCase() === d || m[1].toLowerCase().endsWith(`.${d}`)); };

const pages = [];
const walk = (d) => { for (const x of readdirSync(d)) { const p = join(d, x); if (statSync(p).isDirectory()) { if (x !== 'node_modules') walk(p); } else if (x.endsWith('.html')) pages.push(p); } };
walk(DAPP);

let checked = 0;
const wide = [];
for (const p of pages) {
  const rel = relative(DAPP, p);
  const csp = readFileSync(p, 'utf8').match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1];
  if (!csp) continue;
  const dirs = Object.fromEntries(csp.split(';').map((s) => s.trim()).filter(Boolean).map((s) => { const [k, ...v] = s.split(/\s+/); return [k, v]; }));
  const connect = dirs['connect-src'] || dirs['default-src'] || [];
  checked++;
  const bad = connect.filter((s) => bareScheme(s) || sharedWildcard(s));
  if (!bad.length) continue;
  wide.push(rel);
  assert.ok(BY_DESIGN[rel], `${rel} lets its scripts connect to ${bad.join(' ')}: name the hosts it reaches (or, if the person types the endpoints there, add it to BY_DESIGN with the reason)`);
}
for (const rel of Object.keys(BY_DESIGN)) assert.ok(wide.includes(rel), `${rel} is listed as wide on purpose but is not wide (or not found): take it off BY_DESIGN`);
assert.ok(checked > 30, `only ${checked} pages with a CSP were found: the walk is broken`);
console.log(`csp-no-wide-connect: ${checked} pages checked, ${wide.length} wide on purpose (${wide.join(', ')})`);
