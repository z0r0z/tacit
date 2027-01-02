// The page suites' form of tests/_no-route.mjs: the page is served its private route with no API gateway named, so its Bitcoin reads and relay calls go to the
// addresses a suite answers for, and not sealed to the live forwarders (where, online, they would pass the suite's stand-ins by).
//   await direct(ctx);                                  (a context or a page, after its other routes: the last one added is asked first)
//   await direct(ctx, ['api', 'rpc', 'btcPool']);       the wallet's chain reads and the Bitcoin pool's relayer in the open as well
//   await direct(ctx, ['api', 'rpc', 'keeper']);        and the private pools' relay, for a suite that answers for it. A read a page holds back rather than send in the open still fails (walletRpcFetch `sensitive`)
//   await ownRoad(ctx);                                 the route as it is, but for the road a page's own reads of one wallet go by (private-route.js ownFetch). The page never sends those in the open, so
//                                                       here they land as plain requests to the API, which the suite answers, and the page lists them in window.__ownReads. `direct` does the same.
//                                                       (and so does the road its own NFTs and its picture go by, private-route.js nftFetch: `ownRoad` alone)
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const src = readFileSync(new URL('../dapp/private-route.js', import.meta.url), 'utf8');
const without = (text, name) => { const out = text.replace(name === 'keeper' ? /(\n {2}gateway: ')[0-9a-f]+'/ : new RegExp(`(\\n {2}${name}: \\{[^}]*gateway: ')[0-9a-f]+'`), "$1'"); assert.notEqual(out, text, `dapp/private-route.js still names its ${name} gateway the way this expects`); return out; };
export const OWN_ROAD = 'export const ownFetch = () => (u, i) => { (globalThis.__ownReads ||= []).push(String(u)); return fetch(u, i); };';
const own = (text) => { const out = text.replace(/^export const ownFetch = .*$/m, () => OWN_ROAD); assert.notEqual(out, text, 'dapp/private-route.js still has its ownFetch the way this expects'); return out; };
const serve = (at, body) => at.route(/\/private-route\.js(\?|$)/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body }));
export const direct = (at, names = ['api']) => serve(at, own(names.reduce(without, src)));
const nfts = (text) => { const out = text.replace(/^export const nftFetch = .*$/m, () => OWN_ROAD.replace('ownFetch', 'nftFetch')); assert.notEqual(out, text, 'dapp/private-route.js still has its nftFetch the way this expects'); return out; };
export const ownRoad = (at) => serve(at, nfts(own(src)));
