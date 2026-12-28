// Routes chosen when an exit runs (contracts/starfish/src/TacitV2LiveRoute.sol): the swap desk (server/starfish-swap.mjs) asks the aggregators the swap card
// asks (dapp/swap/solvers.js) for calldata made out to the helper, at the moment the exit has landed. An aggregator learns a pair and an amount, never the
// intent or where the coin goes: what it quotes is the helper's swap. Nothing here is trusted with the owner's floor, which the router holds whatever the
// route does.
import { SOLVERS } from '../dapp/swap/solvers.js';

const ZFI_ORIGIN = 'https://tacit.finance';   // the key-holding proxy answers the site's own origin
const PRICE_MS = 5000, FIRM_MS = 10_000;
const timed = async (ms, f) => { const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms); try { return await f(ac.signal); } catch { return null; } finally { clearTimeout(t); } };

/// -> (q) => [{ id, out, firm() -> { target, spender, data, out } | null }], the best quote first. `q`: { tokenIn, tokenOut (zero: ETH), amountIn,
/// decIn, decOut, slippageBps, taker }.
export function makeLiveRoutes({ solvers = SOLVERS } = {}) {
  return async function routes(q) {
    const ask = { ...q, init: { headers: { origin: ZFI_ORIGIN } } };
    const priced = await Promise.all(solvers.map(async (v) => {
      const p = await timed(PRICE_MS, (s) => v.price(ask, s));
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
