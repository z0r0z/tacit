// What a route really pays, seen before anyone presses. The call a press would send is run against the chain (an eth_call at the latest block) from an address that is nobody's, made up for
// that one run, which holds what the swap spends for the length of the call only (a state override). So a node is told a pair and an amount, and never whose.
//
// Why: an aggregator's price is what it expects. Its route can pay a quarter of a percent less, or not run at all. The card (card.js `tryRoutes`) runs the best few and ranks them by what
// they paid.
//
// Paying in a token, the balance and the allowance to the router are written where the token keeps them. One call finds the two places: each usual one is given a figure of its own, and the token
// is asked what it reads. A token that keeps them anywhere else (stETH's shares, LDO's history) is not run: its routes are ranked by what they name.

const ZERO = '0x' + '0'.repeat(40);
const lc = (s) => String(s || '').toLowerCase(), strip = (h) => lc(h).replace(/^0x/, ''), word = (v) => BigInt(v).toString(16).padStart(64, '0'), pad = (a) => strip(a).padStart(64, '0');
const toBytes = (h) => Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16)), toHex = (u) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');
const nobody = () => '0x' + toHex(crypto.getRandomValues(new Uint8Array(20)));

// Where a holder's entry is: mapping `n` of a contract (Solidity hashes the holder and then the number, Vyper the other way round), OpenZeppelin's named storage, Solady's seeds.
const OZ = 0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n;
const MAPS = [...Array.from({ length: 16 }, (_, i) => BigInt(i)), 51n, 52n, 101n, 102n, 151n, 152n, 201n, 202n, OZ, OZ + 1n];

// ethCall(to, data, block, { from, value, state }); batch([{ to, data }], { state }) -> [hex | null] in one call; keccak(bytes) -> bytes; spender: the router the token is allowed to
export function makeTrials({ ethCall, batch, keccak, spender }) {
  const k = (h) => toHex(keccak(toBytes(h))), to = pad(spender);
  const BALANCE = [...MAPS.flatMap((n) => [(me) => k(pad(me) + word(n)), (me) => k(word(n) + pad(me))]), (me) => k(strip(me) + '87a211a2'.padStart(24, '0'))];
  const ALLOWED = [...MAPS.flatMap((n) => [(me) => k(to + k(pad(me) + word(n))), (me) => k(k(word(n) + pad(me)) + to)]), (me) => k(strip(me) + '7f5e9f20'.padStart(24, '0') + strip(spender))];

  const places = new Map();
  async function find(token) {
    const me = nobody(), base = 10n ** 20n, stateDiff = {};
    BALANCE.forEach((at, i) => { stateDiff['0x' + at(me)] = '0x' + word(base + BigInt(i)); });
    ALLOWED.forEach((at, i) => { stateDiff['0x' + at(me)] = '0x' + word(2n * base + BigInt(i)); });
    const [b, a] = await batch([{ to: token, data: '0x70a08231' + pad(me) }, { to: token, data: '0xdd62ed3e' + pad(me) + to }], { state: { [token]: { stateDiff } } });
    const nth = (h, from) => { const n = BigInt('0x' + (strip(h).slice(0, 64) || '0')) - from; return n >= 0n && n < BigInt(BALANCE.length) ? Number(n) : -1; };
    const balance = BALANCE[nth(b, base)], allowed = ALLOWED[nth(a, 2n * base)];
    return balance && allowed ? { balance, allowed } : null;
  }
  // (a node that did not answer is not an answer: the token is asked about again for the next swap)
  const placesOf = (token) => { const t = lc(token); if (!places.has(t)) places.set(t, find(t).catch(() => { places.delete(t); return null; })); return places.get(t); };

  // `make(me)`: the call to run, made out to `me`, or null for none. -> { paid } (the first word it returned: what a swap through `snwap` paid), { fails: true } when the chain refuses it,
  // null when that could not be seen: the token cannot be held for a call, or no node answered.
  async function run({ tokenIn, amountIn, make }) {
    const me = nobody(), eth = lc(tokenIn) === ZERO, at = eth ? null : await placesOf(tokenIn);
    if (!eth && !at) return null;
    const tx = make(me);
    if (!tx) return null;
    const state = eth ? { [me]: { balance: '0x' + (amountIn + 10n ** 18n).toString(16) } } : { [lc(tokenIn)]: { stateDiff: { ['0x' + at.balance(me)]: '0x' + word(amountIn), ['0x' + at.allowed(me)]: '0x' + word(amountIn) } } };
    try { return { paid: BigInt('0x' + (strip(await ethCall(tx.to, tx.data, 'latest', { from: me, ...(tx.value ? { value: tx.value } : {}), state })).slice(0, 64) || '0')) }; }
    catch (e) { return e?.revert ? { fails: true } : null; }
  }
  return { run, ready: placesOf };
}
