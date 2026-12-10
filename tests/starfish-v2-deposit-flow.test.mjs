// The wallet's deposit, end to end with the real wasm terms and a stand-in node, Ethereum and wallet: the calldata the page asks its wallet to sign
// (byte for byte), the order of the stages, and what a failed send leaves behind (nothing).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync, AssetTerms } from '../dapp/tacit_wallet_v2.js';
import { __test as T } from '../dapp/starfish-v2-wallet.js';

initSync({ module: readFileSync(new URL('../dapp/tacit_wallet_v2_bg.wasm', import.meta.url)) });

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const OWNER = '0x' + '11'.repeat(20);
const CHAIN = '0x0000000000000c9e1d42cbd694a1dd3715e22d83';
const SHORT = `tacit2:${'ab'.repeat(32)}`;
const ID = 'cd'.repeat(32);
const POOL = 250_000_000n, SHARES = 250_000_000n, CAP = 1_000_000_000n, TIP = 17_168n;
const terms = new AssetTerms(1, POOL, SHARES);
const DEPOSIT_FEE = terms.feeForTip(TIP, false);
assert.ok(DEPOSIT_FEE > 0n);

// ---- stand-ins
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };
const calls = [];                       // every request the page made to the node, in order
let receipts = [];                      // what GET /receipt answers, one per poll (the last one repeats)
globalThis.__tacitV2 = { node: 'http://127.0.0.1:1' };
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url), method = init.method || 'GET';
  calls.push(`${method} ${u.pathname}`);
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  if (u.pathname === '/fee') return ok({ assets: [{ asset: 1, least: '1000', tip: String(TIP), fee: '0', depositFee: String(DEPOSIT_FEE), pool: String(POOL), shares: String(SHARES), cap: String(CAP) }] });
  if (u.pathname === '/state') return ok({ height: 3, pools: [{ asset: 1, pool: String(POOL), cap: String(CAP) }] });
  if (method === 'POST' && u.pathname === '/spend') return ok({ id: ID, status: 'queued', acceptedAt: 1 });
  if (u.pathname.startsWith('/receipt/')) { const r = receipts.length > 1 ? receipts.shift() : receipts[0]; return ok(r); }
  return { ok: false, status: 404, json: async () => ({}) };
};
const spentFor = (shares, amount) => ({ depositShares: () => shares, depositAmount: () => amount, body: () => new Uint8Array(32).fill(7), payload: () => new Uint8Array(200).fill(1) });
let built = null;
const wallet = {
  shortAddress: () => SHORT, counters: () => [1n, 0],
  deposit: (t, shares, amount, fee, refund) => { built = { shares, amount, fee, refund: Buffer.from(refund).toString('hex') }; return spentFor(shares, amount); },
};
let sent = [], sendError = null, confirms = 0;
T.configure({
  owner: OWNER, chainId: 1,
  read: async (to, data) => { const sel = data.slice(2, 10); return sel === 'b5217bb4' ? `0x${word(POOL)}${word(SHARES)}` : sel === '6cc6a48c' ? `0x${word(CAP)}` : `0x${'00'.repeat(32)}`; },
  sendTx: async (tx) => { calls.push('SEND'); sent.push(tx); if (sendError) throw sendError; return `0x${'ee'.repeat(32)}`; },
});
const run = async (amountUnits, extra = {}) => {
  const stages = [];
  const options = { confirm: async () => { confirms++; return true; }, onStage: (s, i) => { calls.push(`stage:${s}`); stages.push([s, i]); }, ...extra };
  return { stages, out: await T.deposit(wallet, 1, amountUnits, options) };
};
const reset = () => { store.clear(); calls.length = 0; sent = []; sendError = null; confirms = 0; built = null; receipts = [{ status: 'queued' }, { status: 'queued' }, { status: 'landed', height: 9 }]; };

// ---- 1. the deposit the wallet is asked to sign: the contract, the selector, the five words, and the exact value
reset();
{
  const amount = 300_000n;                               // 0.003 ETH in units of 1e-8
  const { stages, out } = await run(amount);
  assert.equal(sent.length, 1);
  const tx = sent[0], shares = terms.bought(amount, 25n);
  assert.equal(tx.to.toLowerCase(), CHAIN, 'to TacitBlocksV2');
  assert.equal(tx.value, amount * 10n ** 10n, 'the value is the amount, exact');
  assert.equal(tx.data, `0xc86a63b1${word(1)}${word(shares)}${word(amount)}${'07'.repeat(32)}${'0'.repeat(24)}${OWNER.slice(2)}`, 'deposit(asset 1, shares, amount, body, refund = the account), byte for byte');
  assert.equal(built.shares, shares); assert.equal(built.fee, DEPOSIT_FEE); assert.equal(built.refund, OWNER.slice(2));
  // the order: the node has the spend, then the wallet is asked, then (and only then) the card says accepted, and once
  const order = calls.filter((c) => c === 'POST /spend' || c === 'SEND' || c.startsWith('stage:'));
  assert.deepEqual(order, ['stage:sending', 'stage:fee', 'POST /spend', 'stage:wallet', 'SEND', 'stage:accepted', 'stage:landed']);
  assert.equal(stages.filter(([s]) => s === 'accepted').length, 1, 'two queued polls did not tell the page "accepted" again');
  assert.equal(out.txHash, `0x${'ee'.repeat(32)}`);
  assert.equal(out.receipt.status, 'landed');
  assert.deepEqual(T.pendingRead(SHORT), [], 'a landed deposit leaves no record');
  assert.equal(confirms, 1, 'confirmed once');
}

// ---- 2. a failed send leaves nothing: no record, no polling, no second post, plain words
const failures = [
  [Object.assign(new Error('User rejected the request.'), { code: 4001 }), /You cancelled the deposit/],
  [new Error('eth_estimateGas: failed to get storage for 0x0000000000000C9e1D42cBD694a1DD3715e22D83 at 97998732114: HTTP error 403 with body: {"jsonrpc":"2.0","error":{"code":-32602,"message":"Archive requests require a personal token. Get one at: https://www.allnodes.com/publicnode"},"id":1654}'), /could not reach Ethereum/],
  [Object.assign(new Error('insufficient funds for gas * price + value'), { code: -32000 }), /Not enough ETH for this deposit and its network fee/],
  [new Error('execution reverted: 0x3c8046cf'), /Ethereum refused this deposit/],
  [new TypeError('Failed to fetch'), /could not reach Ethereum/],
  [{ weird: true }, /could not send the deposit/],
];
for (const [err, plain] of failures) {
  reset(); sendError = err;
  const stages = [];
  const caught = await T.deposit(wallet, 1, 300_000n, { confirm: async () => true, onStage: (s) => stages.push(s) }).then(() => null, (e) => e);
  assert.ok(caught, 'it fails');
  assert.match(caught.message, plain);
  assert.equal(caught.said, true, 'the page shows these words as they are');
  assert.equal(caught.dropped, true); assert.equal(caught.droppedId, ID);
  assert.doesNotMatch(caught.message, /[{}]|jsonrpc|https?:|0x|eth_|HTTP|archive|storage/i, 'no raw wallet or RPC text');
  assert.deepEqual(T.pendingRead(SHORT), [], `the record is gone (${caught.message.slice(0, 30)})`);
  assert.equal(calls.filter((c) => c === 'POST /spend').length, 1, 'posted once');
  assert.equal(calls.filter((c) => c.startsWith('GET /receipt/')).length, 0, 'no polling and no repost after a failed send');
  assert.ok(!stages.includes('accepted'), 'the page was never told accepted');
}
// the page's own words for a contract's known refusal come first
{
  reset(); sendError = new Error('execution reverted'); T.configure({ revertText: () => 'It is too late to post this one.' });
  const caught = await T.deposit(wallet, 1, 300_000n, {}).then(() => null, (e) => e);
  assert.equal(caught.message, 'It is too late to post this one. Nothing was sent.');
  T.configure({ revertText: undefined });
}

// ---- 3. a deposit that does not buy more than its fee is refused in plain words before the confirm box and before anything is posted
{
  // the smallest amount that buys more shares than the fee
  let v = DEPOSIT_FEE; while (terms.bought(v, 25n) <= DEPOSIT_FEE) v++;
  const feeText = (Number(terms.paidOut(DEPOSIT_FEE)) / 1e8).toString();
  for (const small of [1n, v - 1n]) {
    reset();
    const caught = await T.deposit(wallet, 1, small, { confirm: async () => { confirms++; return true; } }).then(() => null, (e) => e);
    assert.equal(caught?.message, `Deposit more than the ${feeText} ETH node fee.`, `amount ${small}`);
    assert.equal(caught.said, true);
    assert.equal(confirms, 0, 'refused before the confirm box');
    assert.equal(calls.filter((c) => c === 'POST /spend').length, 0, 'nothing posted');
    assert.equal(sent.length, 0);
  }
  reset();
  await T.deposit(wallet, 1, v, { confirm: async () => { confirms++; return true; } });
  assert.equal(confirms, 1, 'one unit more than that goes through');
  assert.equal(sent.length, 1);
}
// the over-cap refusal still comes before the confirm box
{
  reset();
  const caught = await T.deposit(wallet, 1, CAP, { confirm: async () => { confirms++; return true; } }).then(() => null, (e) => e);
  assert.match(caught.message, /over the live ETH cap/); assert.equal(confirms, 0);
}

console.log('starfish v2 deposit flow: ok');
