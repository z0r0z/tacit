// The page suites' form of tests/_no-route.mjs: the page is served its private route with no API gateway named, so its Bitcoin reads and relay calls go to the
// addresses a suite answers for, and not sealed to the live forwarders (where, online, they would pass the suite's stand-ins by).
//   await direct(ctx);   (a context or a page, after its other routes: the last one added is asked first)
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const src = readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8');
const body = src.replace(/(\n {2}api: \{[^}]*gateway: ')[0-9a-f]+'/, "$1'");
assert.notEqual(body, src, 'dapp/private-route.js still names its API gateway the way this expects');
export const direct = (at) => at.route(/\/private-route\.js(\?|$)/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body }));
