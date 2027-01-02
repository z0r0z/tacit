// The page's modules load some others by site path ('/sealed-request.js?cb=...'), which Node cannot. This maps such a path to the file in dapp/.
// Without it the wallet module's private route never loads here, and every spend it checks the key's own coins for is refused ("could not read your locked coins").
import { register } from 'node:module';

const DAPP = new URL('../../dapp', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(DAPP)};
export async function resolve(spec, ctx, next) {
  return /^\\/[\\w-]+\\.js(\\?|$)/.test(spec) ? next(D + spec.split('?')[0], ctx) : next(spec, ctx);
}`));
