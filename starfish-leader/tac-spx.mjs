// Dedicated Tide chain only. All price and gas math is integer, LP and ETH both have 18 decimals.
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

export const LP = '0x213bc9633cb834926ae1728bf427b1c69ca9bc4c';
const SPX_ETH = '0x52c77b0cb827afbad022e6d6caf2c44452edbc39';
const E = 10n ** 18n;
const min = (...xs) => xs.reduce((a, b) => a < b ? a : b);
const hex = b => Buffer.from(b).toString('hex');
const word = n => BigInt(n).toString(16).padStart(64, '0');
const sig = name => hex(keccak_256(new TextEncoder().encode(name))).slice(0, 8);
const out = (n, a, b) => n * 997n * b / (a * 1000n + n * 997n);
const call = (rpc, to, data, block = 'latest', from) => rpc.call('eth_call', [{ to, data, ...(from ? { from } : {}) }, block]);
const uint = (s, i = 0) => {
  const h = s.slice(2 + 64 * i, 66 + 64 * i);
  if (!/^[0-9a-f]{64}$/i.test(h)) throw Error('invalid TAC/SPX chain read');
  return BigInt('0x' + h);
};

export async function tideTokens(rpc, chain) {
  const tokens = await Promise.all([1, 2, 3, 4].map(async i => {
    const n = uint(await call(rpc, chain, '0x' + sig('tokenOf(bytes32)') + word(i)));
    if (!n || n >= 1n << 160n) throw Error('invalid Tide token');
    return '0x' + word(n).slice(-40);
  }));
  if (tokens[1] !== LP || new Set(tokens).size !== 4) throw Error('wrong TAC/SPX chain');
  return tokens;
}

export function config(env) {
  const positive = k => {
    const n = BigInt(env[k] || 0);
    if (n <= 0n || n >= 1n << 256n) throw Error('invalid ' + k);
    return n;
  };
  const floor = positive('LP_MIN_WEI'), ceiling = positive('LP_MAX_WEI');
  const reserve = positive('MIN_BALANCE_WEI'), below = positive('REFILL_BELOW_WEI'), target = positive('REFILL_TO_WEI');
  const helper = env.TAC_SPX_REFILL, hash = env.TAC_SPX_REFILL_HASH;
  if (!/^0x[0-9a-f]{40}$/i.test(helper) || !/^0x[0-9a-f]{64}$/i.test(hash)) throw Error('pin the refill address and runtime hash');
  if (floor >= ceiling || reserve >= below || below >= target) throw Error('invalid LP bounds or ETH reserves');
  return { floor, ceiling, reserve, below, target, helper, hash: hash.toLowerCase(), max: positive('REFILL_MAX_LP'),
    proof: positive('PROOF_COST_WEI'), retryGas: positive('PAYOUT_GAS_FLOOR'), saleGas: 600000n };
}

// Model the actual burn then TAC -> SPX against reduced reserves, followed by SPX -> WETH.
// The simulation and on-chain minimum also cover protocol fee minting and reserve changes.
export function proceeds({ a, b, supply, weth, spx }, amount) {
  if (amount <= 0n || amount >= supply || !a || !b || !weth || !spx) throw Error('empty TAC/SPX route');
  const x = amount * a / supply, y = amount * b / supply;
  if (!x || !y) throw Error('LP below burn precision');
  return out(y + out(x, a - x, b - y), spx, weth);
}

export async function market(rpc, cfg, block) {
  const [r, s, w] = await Promise.all([call(rpc, LP, '0x0902f1ac', block), call(rpc, LP, '0x18160ddd', block), call(rpc, SPX_ETH, '0x0902f1ac', block)]);
  const m = { a: uint(r), b: uint(r, 1), supply: uint(s), weth: uint(w), spx: uint(w, 1) };
  // Never model or liquidate more than 0.1% of outstanding LP per pass.
  const size = min(cfg.max, m.supply / 1000n);
  const price = proceeds(m, size) * E / size;
  if (price < cfg.floor || price > cfg.ceiling) throw Error('LP outside independent ETH price bounds');
  const net = price * 9700n / 10000n;
  if (!net) throw Error('unpriced LP');
  return { ...m, size, price, net, perEth: (E * 100000000n + net - 1n) / net };
}

export function plan(cfg, m, balance, held, gasPrice) {
  if (balance >= cfg.below) return null;
  const gas = cfg.saleGas * gasPrice;
  if (balance < gas || gas <= 0n) throw Error('fund leader ETH for refill gas');
  const amount = min(held, m.size, ((cfg.target - balance + gas) * E + m.net - 1n) / m.net);
  if (!amount) throw Error('no earned LP available');
  const least = proceeds(m, amount) * 9900n / 10000n;
  if (least <= gas * 2n || least * E < amount * cfg.floor) throw Error('refill below gas or price floor');
  return { amount, least };
}

export async function refill({ rpc, cfg, m, me, balance, gasPrice, send, now }) {
  if (balance >= cfg.below) return;
  const held = uint(await call(rpc, LP, '0x70a08231' + word(me)));
  const { amount, least } = plan(cfg, m, balance, held, gasPrice);
  const code = await rpc.call('eth_getCode', [cfg.helper, 'latest']);
  if (code === '0x' || '0x' + hex(keccak_256(Buffer.from(code.slice(2), 'hex'))) !== cfg.hash) throw Error('refill bytecode mismatch');
  const submit = (to, data) => send(to, Uint8Array.from(Buffer.from(data.slice(2), 'hex')));
  const allowance = uint(await call(rpc, LP, '0xdd62ed3e' + word(me) + word(cfg.helper)));
  if (allowance !== amount) await submit(LP, '0x095ea7b3' + word(cfg.helper) + word(amount));
  const data = '0x' + sig('refill(uint256,uint256,uint256)') + word(amount) + word(least) + word(now() + 180);
  if (uint(await call(rpc, cfg.helper, data, 'latest', me)) < least) throw Error('refill simulation under minimum');
  const estimate = BigInt(await rpc.call('eth_estimateGas', [{ from: me, to: cfg.helper, data }]));
  if (estimate > cfg.saleGas - 80000n) throw Error('refill gas estimate exceeds budget');
  const receipt = await submit(cfg.helper, data);
  return { lp: String(amount), minWei: String(least), tx: receipt.transactionHash };
}
