// A relative import: the Starfish relay (server/starfish-route.mjs) loads this file too.
import { ZROUTER, SNWAP_EXECUTORS } from '../zrouter-guard.js';

const ETH = '0x0000000000000000000000000000000000000000', SENT = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE', ZFI = 'https://api.zfi.wei.is';
const lc = (s) => String(s || '').toLowerCase();
const strip = (h) => String(h || '').replace(/^0x/, '');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const addr = (a) => lc(strip(a)).padStart(64, '0');
const bytes = (h) => { const s = strip(h); return word(s.length / 2) + s.padEnd(Math.ceil(s.length / 64) * 64, '0'); };
const big = (v) => (/^\d+$/.test(String(v ?? '')) && BigInt(v) > 0n ? BigInt(v) : null);
const OKX_APPROVE = '0x40aa958dd87fc8305b97f2ba922cddca374bcd7f';
const tok = (a) => (lc(a) === ETH ? SENT : a);
const fwdOf = (name) => Object.keys(SNWAP_EXECUTORS).find((a) => SNWAP_EXECUTORS[a] === name);
// (a busy or broken answer throws, so it can be asked again; any other refusal is an answer: that aggregator has no route)
const json = async (url, signal, init) => { const r = await fetch(url, { signal, ...init }); if (r.status === 429 || r.status >= 500) throw new Error(`busy ${r.status}`); return r.ok ? r.json() : null; };
const post = (url, body, signal) => json(url, signal, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
// Who a lane's calldata is made out to: the card's forwarder, or `q.taker` (a relay's own helper). `q.init` goes with the calls to the key-holding proxy.
const takerOf = (q, name) => q.taker || fwdOf(name);

const ensoRoute = (q, from, s) => json(`${ZFI}/enso/api/v1/shortcuts/route?${new URLSearchParams({ chainId: '1', fromAddress: from, receiver: from, tokenIn: tok(q.tokenIn), tokenOut: tok(q.tokenOut), amountIn: String(q.amountIn), slippage: String(q.slippageBps ?? 50), routingStrategy: 'router' })}`, s, q.init);

export const SOLVERS = [
  { id: '0x', name: '0x', fwd: fwdOf('0x'),
    price: (q, s) => json(`${ZFI}/0x/swap/allowance-holder/price?${new URLSearchParams({ chainId: '1', sellToken: tok(q.tokenIn), buyToken: tok(q.tokenOut), taker: takerOf(q, '0x'), sellAmount: String(q.amountIn) })}`, s, q.init)
      .then((j) => ({ out: big(j?.buyAmount) })),
    firm: (q, _c, s) => json(`${ZFI}/0x/swap/allowance-holder/quote?${new URLSearchParams({ chainId: '1', sellToken: tok(q.tokenIn), buyToken: tok(q.tokenOut), taker: takerOf(q, '0x'), slippageBps: String(q.slippageBps), sellAmount: String(q.amountIn) })}`, s, q.init)
      .then((j) => j?.transaction?.to && { router: j.transaction.to, data: j.transaction.data, out: big(j.buyAmount) }) },
  { id: 'paraswap', name: 'ParaSwap', fwd: fwdOf('ParaSwap'),
    price: (q, s) => json(`https://api.paraswap.io/prices?${new URLSearchParams({ srcToken: tok(q.tokenIn), destToken: tok(q.tokenOut), amount: String(q.amountIn), srcDecimals: String(q.decIn), destDecimals: String(q.decOut), side: 'SELL', network: '1', version: '6.2' })}`, s)
      .then((j) => ({ out: big(j?.priceRoute?.destAmount), ctx: j?.priceRoute })),
    firm: async (q, route, s) => {
      const fresh = await json(`https://api.paraswap.io/prices?${new URLSearchParams({ srcToken: tok(q.tokenIn), destToken: tok(q.tokenOut), amount: String(q.amountIn), srcDecimals: String(q.decIn), destDecimals: String(q.decOut), side: 'SELL', network: '1', version: '6.2' })}`, s).then((j) => j?.priceRoute).catch(() => null).catch(() => null);
      const pr = fresh?.destAmount ? fresh : route;
      return post('https://api.paraswap.io/transactions/1?ignoreChecks=true', { srcToken: tok(q.tokenIn), destToken: tok(q.tokenOut), srcAmount: String(q.amountIn), srcDecimals: pr.srcDecimals, destDecimals: pr.destDecimals, priceRoute: pr, userAddress: takerOf(q, 'ParaSwap'), partner: 'tacit', slippage: q.slippageBps }, s)
        .then((j) => j?.to && { router: j.to, data: j.data, out: big(pr.destAmount) });
    } },
  { id: 'kyber', name: 'KyberSwap', fwd: fwdOf('KyberSwap'),
    price: (q, s) => json(`https://aggregator-api.kyberswap.com/ethereum/api/v1/routes?${new URLSearchParams({ tokenIn: tok(q.tokenIn), tokenOut: tok(q.tokenOut), amountIn: String(q.amountIn) })}`, s)
      .then((j) => ({ out: big(j?.data?.routeSummary?.amountOut), ctx: j?.data?.routeSummary })),
    firm: (q, summary, s) => post('https://aggregator-api.kyberswap.com/ethereum/api/v1/route/build', { routeSummary: summary, sender: takerOf(q, 'KyberSwap'), recipient: takerOf(q, 'KyberSwap'), slippageTolerance: q.slippageBps }, s)
      .then((j) => j?.data?.routerAddress && { router: j.data.routerAddress, data: j.data.data, out: big(j.data.amountOut) }) },
  { id: '1inch', name: '1inch', fwd: fwdOf('1inch'),
    price: (q, s) => json(`${ZFI}/1inch/swap/v6.0/1/quote?${new URLSearchParams({ src: tok(q.tokenIn), dst: tok(q.tokenOut), amount: String(q.amountIn) })}`, s, q.init)
      .then((j) => ({ out: big(j?.dstAmount) })),
    firm: (q, _c, s) => json(`${ZFI}/1inch/swap/v6.0/1/swap?${new URLSearchParams({ src: tok(q.tokenIn), dst: tok(q.tokenOut), amount: String(q.amountIn), from: takerOf(q, '1inch'), slippage: String(Number(q.slippageBps) / 100), disableEstimate: 'true' })}`, s, q.init)
      .then((j) => j?.tx?.to && { router: j.tx.to, data: j.tx.data, out: big(j.dstAmount) }) },
  { id: 'okx', name: 'OKX', fwd: fwdOf('OKX'),
    price: (q, s) => json(`${ZFI}/okx/dex/aggregator/quote?${new URLSearchParams({ chainIndex: '1', fromTokenAddress: tok(q.tokenIn), toTokenAddress: tok(q.tokenOut), amount: String(q.amountIn), swapMode: 'exactIn' })}`, s, q.init)
      .then((j) => ({ out: j?.code === '0' ? big(j.data?.[0]?.toTokenAmount) : null })),
    firm: (q, _c, s) => json(`${ZFI}/okx/dex/aggregator/swap?${new URLSearchParams({ chainIndex: '1', fromTokenAddress: tok(q.tokenIn), toTokenAddress: tok(q.tokenOut), amount: String(q.amountIn), slippagePercent: String(Number(q.slippageBps) / 100), userWalletAddress: takerOf(q, 'OKX'), swapMode: 'exactIn' })}`, s, q.init)
      .then((j) => { const d = j?.code === '0' ? j.data?.[0] : null; return d?.tx?.to && { router: d.tx.to, data: d.tx.data, out: big(d.routerResult?.toTokenAmount), spender: lc(q.tokenIn) === ETH ? d.tx.to : OKX_APPROVE }; }) },
  // Enso answers its quote and its calldata in one call, both made out to the forwarder that will carry it
  { id: 'enso', name: 'Enso', fwd: fwdOf('Enso'),
    price: (q, s) => ensoRoute(q, takerOf(q, 'Enso'), s).then((j) => ({ out: big(j?.amountOut) })),
    firm: (q, _c, s) => ensoRoute(q, takerOf(q, 'Enso'), s).then((j) => j?.tx?.to && { router: j.tx.to, data: j.tx.data, out: big(j.amountOut) }) },
];
export const solverOf = (id) => SOLVERS.find((v) => v.id === id) || null;

const timed = async (ms, f) => { const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms); try { return await f(ac.signal); } catch { return null; } finally { clearTimeout(t); } };

// One aggregator's figure. A request that fails early (a dropped connection, a busy answer) is made once more, so a route does not blink out of the
// list for a refresh. `cut` ends it at once: the amount it was asked about is no longer the one on screen.
export async function priceOf(v, q, ms = 3500, cut = null) {
  const from = Date.now();
  for (let again = false; ; again = true) {
    const left = ms - (Date.now() - from), ac = new AbortController(), stop = () => ac.abort(), t = setTimeout(stop, left);
    cut?.addEventListener('abort', stop);
    try {
      if (cut?.aborted) return null;
      const p = await v.price(q, ac.signal);
      return p?.out ? { id: v.id, name: v.name, fwd: v.fwd, out: p.out, ctx: p.ctx } : null;
    } catch {
      if (again || cut?.aborted || Date.now() - from > ms / 2) return null;
    } finally { clearTimeout(t); cut?.removeEventListener('abort', stop); }
    await new Promise((r) => setTimeout(r, 200));
  }
}
export const prices = async (q, ms = 3500) => (await Promise.all(SOLVERS.map((v) => priceOf(v, q, ms)))).filter(Boolean);
export const firm = (id, q, ctx, ms = 10000) => { const v = solverOf(id); return v ? timed(ms, (s) => v.firm(q, ctx, s)) : Promise.resolve(null); };

export function snwapCall({ tokenIn, tokenOut, amountIn, to, minOut, fwd, router, data }) {
  const ethIn = lc(tokenIn) === ETH;
  const inner = '54d61b9c' + addr(router) + addr(tokenIn) + addr(tokenOut) + addr(to) + word(5 * 32) + bytes(data);
  const call = '0x5f3bd1c8' + addr(tokenIn) + word(ethIn ? 0n : amountIn) + addr(to) + addr(tokenOut) + word(minOut) + addr(fwd) + word(7 * 32) + bytes(inner);
  return { to: ZROUTER, data: call, value: ethIn ? BigInt(amountIn) : 0n };
}
