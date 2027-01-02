// The page suites' form of tests/_no-route.mjs: the page is served its private route with no API gateway named, so its Bitcoin reads and relay calls go to the
// addresses a suite answers for, and not sealed to the live forwarders (where, online, they would pass the suite's stand-ins by).
//   await direct(ctx);                                  (a context or a page, after its other routes: the last one added is asked first)
//   await direct(ctx, ['api', 'rpc', 'btcPool']);       the wallet's chain reads and the Bitcoin pool's relayer in the open as well
//   await direct(ctx, ['api', 'rpc', 'keeper']);        and the private pools' relay, for a suite that answers for it. A read a page holds back rather than send in the open still fails (walletRpcFetch `sensitive`)
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const src = readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8');
const without = (text, name) => { const out = text.replace(name === 'keeper' ? /(\n {2}gateway: ')[0-9a-f]+'/ : new RegExp(`(\\n {2}${name}: \\{[^}]*gateway: ')[0-9a-f]+'`), "$1'"); assert.notEqual(out, text, `dapp/private-route.js still names its ${name} gateway the way this expects`); return out; };
export const direct = (at, names = ['api']) => { const body = names.reduce(without, src); return at.route(/\/private-route\.js(\?|$)/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body })); };
