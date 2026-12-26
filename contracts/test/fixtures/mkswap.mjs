// Builds a real ETH -> TAC swap call for the zap, with the dapp's own venue builder against the live chain,
// and writes it as a fixture the fork test replays at the same block.
import { writeFileSync } from 'node:fs';
import { keccak_256 } from '/Users/z/zFi/node_modules/@noble/hashes/sha3.js';
import { makeEvmTradeVenues } from '/Users/z/fv-work/wts/shop-royalties/dapp/evm-trade-venues.js';

const RPC = 'https://node.tacit.finance/eth';
const ZAP = process.argv[2] || '0xf2Eb441Bab59Ad1bdee12f44DB306FcaECe0dA25';
const PRICE = 25n * 10n ** 18n;

let id = 1;
async function rpc(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(method + ': ' + JSON.stringify(j.error));
  return j.result;
}
const block = Number(await rpc('eth_blockNumber', []));
const tag = '0x' + block.toString(16);
const ethCall = (to, data, b = tag) => rpc('eth_call', [{ to, data }, b === 'latest' ? tag : b]);
const keccak256 = (hex) => '0x' + Buffer.from(keccak_256(Buffer.from(String(hex).replace(/^0x/, ''), 'hex'))).toString('hex');
const venues = makeEvmTradeVenues({ ethCall, keccak256 });

const deadline = BigInt((await rpc('eth_getBlockByNumber', [tag, false])).timestamp) + 3600n;
const target = (PRICE * 10300n) / 10000n;                       // ask for 3% over the price, as the page does
let amountIn = 10n ** 16n;
let best = null;
for (let i = 0; i < 8; i++) {
  const [precision, tacit] = await Promise.all([
    venues.quotePrecision({ dir: 'ETH_TO_TAC', amountIn, account: ZAP, block: tag }).catch((e) => { console.error('precision:', e.message); return null; }),
    venues.quoteTacitAmm({ dir: 'ETH_TO_TAC', amountIn, block: tag }).catch((e) => { console.error('tacit:', e.message); return null; }),
  ]);
  const cands = [precision, tacit].filter((q) => q && q.amountOut > 0n).sort((a, b) => (b.amountOut > a.amountOut ? 1 : -1));
  const q = cands[0];
  if (!q) { console.error('no venue at', amountIn); amountIn *= 2n; continue; }
  if (q.amountOut >= target) { best = { amountIn, q }; if (q.amountOut * 1000n <= target * 1005n) break; amountIn = (amountIn * target) / q.amountOut; }
  else amountIn = (amountIn * target * 10100n) / (q.amountOut * 10000n);
  if (amountIn === 0n) amountIn = 10n ** 15n;
}
if (!best) { console.error('no route for', PRICE); process.exit(1); }
const tx = venues.build({ quote: best.q, dir: 'ETH_TO_TAC', account: ZAP, to: ZAP, minOut: PRICE, deadline });
if (!tx || !tx.value) { console.error('no tx built'); process.exit(1); }
const out = { block, zap: ZAP, price: PRICE.toString(), venue: best.q.venue, to: tx.to, value: tx.value.toString(), data: tx.data };
writeFileSync('/Users/z/fv-work/wts/shop-royalties/contracts/test/fixtures/cardzapv2-swap.json', JSON.stringify(out, null, 2) + '\n');
console.log('block', block, 'venue', best.q.venue, 'value', tx.value.toString(), 'data', tx.data.length, 'chars');
