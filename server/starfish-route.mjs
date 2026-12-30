// Routes chosen when an exit runs (contracts/starfish/src/TacitV2LiveRoute.sol): the swap desk (server/starfish-swap.mjs) asks the aggregators the swap card
// asks (dapp/swap/solvers.js) for calldata made out to the helper, at the moment the exit has landed. An aggregator learns a pair and an amount, never the
// intent or where the coin goes: what it quotes is the helper's swap. Nothing here is trusted with the owner's floor, which the router holds whatever the
// route does.
//
// The page's own onchain quoter (zQuoter, dapp/swap/aggregate.js) is asked beside them: its answer is a zRouter call read from the chain, so it needs no
// third party, and it goes through the same simulation as any other route.
import { SOLVERS } from '../dapp/swap/solvers.js';
import { bestRoute } from '../dapp/swap/aggregate.js';
import { ZROUTER } from '../dapp/zrouter-guard.js';

const ZFI_ORIGIN = 'https://tacit.finance';   // the key-holding proxy answers the site's own origin
const PRICE_MS = 5000, FIRM_MS = 10_000, ONCHAIN_MS = 15_000, ONCHAIN_SECS = 1200;
const timed = async (ms, f) => { const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms); try { return await f(ac.signal); } catch { return null; } finally { clearTimeout(t); } };

/// An `eth_call` as dapp/swap/aggregate.js asks one, over the relay's `rpc(method, params)`.
export const quoterCall = (rpc) => (to, data, block = 'latest', o = {}) => rpc('eth_call', [
  { to, data, ...(o.from ? { from: o.from } : {}), ...(o.value ? { value: '0x' + BigInt(o.value).toString(16) } : {}), ...(o.gas ? { gas: o.gas } : {}) },
  block, ...(o.state ? [o.state] : []),
]);

/// The onchain quoter as one more of the solvers: what it prices is already the call to send.
export const onchainSolver = (ethCall) => ({
  id: 'onchain',
  ms: ONCHAIN_MS,
  price: async (q) => {
    const r = await bestRoute({ ethCall, to: q.taker, refundTo: q.taker, tokenIn: q.tokenIn, tokenOut: q.tokenOut, amountIn: q.amountIn,
      slippageBps: q.slippageBps, deadline: Math.floor(Date.now() / 1000) + ONCHAIN_SECS });
    return r ? { out: r.out, ctx: r } : null;
  },
  firm: async (q, r) => ({ router: ZROUTER, spender: ZROUTER, data: r.callData, out: r.out }),
});

/// -> (q) => [{ id, out, firm() -> { target, spender, data, out } | null }], the best quote first. `q`: { tokenIn, tokenOut (zero: ETH), amountIn,
/// decIn, decOut, slippageBps, taker }.
export function makeLiveRoutes({ solvers = SOLVERS, ethCall = null } = {}) {
  const asked = ethCall ? [...solvers, onchainSolver(ethCall)] : solvers;
  return async function routes(q) {
    const ask = { ...q, init: { headers: { origin: ZFI_ORIGIN } } };
    const priced = await Promise.all(asked.map(async (v) => {
      const p = await timed(v.ms || PRICE_MS, (s) => v.price(ask, s));
      return p?.out ? { v, out: p.out, ctx: p.ctx } : null;
    }));
    return priced.filter(Boolean).sort((a, b) => (b.out > a.out ? 1 : b.out < a.out ? -1 : 0)).map(({ v, out, ctx }) => ({
      id: v.id,
      out,
      firm: async () => {
        const f = await timed(FIRM_MS, (s) => v.firm(ask, ctx, s));
        return f?.data && f.router ? { target: f.router, spender: f.spender || f.router, data: f.data, out: f.out } : null;
      },
    }));
  };
}
