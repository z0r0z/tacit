// One aggregator's swap, quoted now for TacitV2LiveRoute as the taker, printed as abi.encode(target, spender, data) for the fork test
// (TacitV2LiveRouteFork.t.sol, LIVE_QUOTES=1). Asks only the quote APIs; nothing is signed or sent.
//   node test/live-route-quote.mjs <lane> <tokenIn> <tokenOut> <amountIn> <decIn> <decOut> <helper>
import { register } from 'node:module';
const DAPP = new URL('../../../dapp', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, n) { if (s.startsWith('/') && !s.startsWith('//') && c.parentURL?.startsWith('${DAPP}')) return n('${DAPP}' + s.split('?')[0], c); return n(s, c); }`));
const [lane, tokenIn, tokenOut, amountIn, decIn, decOut, helper] = process.argv.slice(2);
const { SOLVERS } = await import(`${DAPP}/swap/solvers.js`);
const v = SOLVERS.find((x) => x.id === lane);
// the card's lanes name zSwap's forwarders as the taker; here the taker is the helper
const swapTaker = (s) => s.replace(new RegExp(v.fwd, 'gi'), helper);
const real = globalThis.fetch;
globalThis.fetch = (u, i = {}) => real(swapTaker(String(u)), { ...i, body: i.body && swapTaker(i.body), headers: { ...i.headers, ...(String(u).startsWith('https://api.zfi.wei.is') ? { origin: 'https://tacit.finance' } : {}) } });
const q = { tokenIn, tokenOut, amountIn: BigInt(amountIn), decIn: Number(decIn), decOut: Number(decOut), slippageBps: 100 };
const p = await v.price(q);
const f = await v.firm(q, p.ctx);
if (!f?.data) throw new Error(`${lane} gave no route`);
// OKX pulls through its own approval contract; the others through the router they are called at
const spender = lane === 'okx' && tokenIn !== '0x0000000000000000000000000000000000000000' ? '0x40aA958dd87FC8305b97f2BA922CDdCa374bcD7f' : f.router;
const word = (x) => String(x).replace(/^0x/, '').toLowerCase().padStart(64, '0'), d = f.data.slice(2);
process.stdout.write('0x' + word(f.router) + word(spender) + word('60') + word((d.length / 2).toString(16)) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'));
