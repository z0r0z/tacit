// The leader buys its own gas: while its ETH is below REFILL_BELOW_WEI it sells what its fees paid it in wstETH and DAI for ETH, through zQuoter's
// best route on zRouter. TAC is never sold. Each sale approves exactly what it sells, and is made only if the quote's least output is within 3% of
// the asset's price read apart from the quote (wstETH: stETH per token; DAI: Chainlink's ETH/USD).
//   REFILL_BELOW_WEI (0: off)  sell while the balance is below this     REFILL_TO_WEI (default: twice that)  and sell about up to this
export const ZQUOTER = '0x000000bd2db80567c23e353ca95a251c573cbf9b';
export const ZROUTER = '0x000000000000fb114709235f1ccbffb925f600e4';
export const WSTETH = '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0';
export const DAI = '0x6b175474e89094c44da98b954eedeac495271d0f';
const ETH_USD = '0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419';
const E18 = 10n ** 18n;
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const bytes = (hex) => Uint8Array.from(Buffer.from(hex.slice(2), 'hex'));
const at = (hex, i) => BigInt('0x' + hex.slice(2 + 64 * i, 66 + 64 * i));

/// `amount` of `token` in wei at its independent price, rounded down.
async function fairWei(call, token, amount) {
  if (token === WSTETH) return (amount * BigInt(await call(WSTETH, '0x035faf82'))) / E18;
  const usd = at(await call(ETH_USD, '0x50d25bcd'), 0);
  if (usd <= 0n) throw new Error('no ETH/USD price');
  return (amount * 10n ** 8n) / usd;
}

/// One pass: sells until the balance reaches `to` or nothing worth selling is left. Returns the sales made.
export async function refillPass({ rpc, me, send, log, below, to, minSale = E18 / 500n, now = () => Math.floor(Date.now() / 1000) }) {
  const call = (dest, data) => rpc.call('eth_call', [{ to: dest, data }, 'latest']);
  const balance = async () => BigInt(await rpc.call('eth_getBalance', [me, 'latest']));
  const sales = [];
  if (!below || (await balance()) >= below) return sales;
  for (const token of [WSTETH, DAI]) {
    const have = await balance();
    if (have >= to) break;
    const held = BigInt(await call(token, '0x70a08231' + word(me)));
    if (held === 0n) continue;
    const heldWei = await fairWei(call, token, held);
    if (heldWei < minSale) continue;
    const want = ((to - have) * 102n) / 100n;
    const amount = heldWei <= want || heldWei - want < minSale ? held : (held * want) / heldWei;
    try {
      const q = await call(ZQUOTER, '0xe7798987' + word(me) + word(0) + word(token) + word(0) + word(amount) + word(100) + word(now() + 900));
      const out = at(q, 3), off = Number(at(q, 4)) / 32, len = Number(at(q, off)), least = at(q, 5);
      const data = '0x' + q.slice(2 + 64 * (off + 1), 2 + 64 * (off + 1) + 2 * len);
      const fair = await fairWei(call, token, amount);
      if (at(q, 6) !== 0n || out === 0n || len < 4) throw new Error('no usable route');
      if (least * 100n < fair * 97n) throw new Error(`the quote's least output ${least} is more than 3% under ${fair}`);
      if (!data.toLowerCase().includes(me.slice(2).toLowerCase())) throw new Error('the route does not name this wallet');
      await send(token, bytes('0x095ea7b3' + word(ZROUTER) + word(amount)));
      let r;
      try { r = await send(ZROUTER, bytes(data)); } catch (e) {
        await send(token, bytes('0x095ea7b3' + word(ZROUTER) + word(0))).catch(() => {});
        throw e;
      }
      const sale = { token, amount: String(amount), least: String(least), tx: r?.transactionHash ?? null };
      sales.push(sale);
      log({ refilled: sale });
    } catch (e) { log({ refillFailed: token, error: String(e?.message || e).slice(0, 300) }); }
  }
  return sales;
}
