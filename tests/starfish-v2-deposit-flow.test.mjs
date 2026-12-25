// The wallet's deposit, end to end with the real wasm terms and a stand-in node, Ethereum and wallet: the calldata the page asks its wallet to sign
// (byte for byte), the order of the stages, and what a refused or interrupted send leaves behind.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync, AssetTerms } from '../dapp/starfish/wallet/tacit_wallet_v2.js';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`
  const root = ${JSON.stringify(new URL('../dapp/', import.meta.url).href)};
  export function resolve(spec, ctx, next) {
    if (spec.startsWith('/starfish/wallet/')) return next(root + spec.slice(1), ctx);
    return next(spec, ctx);
  }
`));
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const OWNER = '0x' + '11'.repeat(20);
const CHAIN = '0x000000000000001a8f86d612db457d7c0252a282';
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
globalThis.__tacitV2 = { routeFetch: (url, opts) => globalThis.fetch(url.replace('https://api.tacit.finance/v2-beta', 'http://127.0.0.1:1'), opts) };
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url), method = init.method || 'GET';
  calls.push(`${method} ${u.pathname}`);
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  if (u.pathname === '/fee') return ok({ assets: [{ asset: 1, least: '1000', tip: String(TIP), fee: '0', depositFee: String(DEPOSIT_FEE), pool: String(POOL), shares: String(SHARES), cap: String(CAP) },
    { asset: 2, depositFee: '1002' }] });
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
let phase = 'prepare', sent = [], sendError = null, confirms = 0;
let held = 10n ** 20n;
const openChain = row => ({ ...row, frozen: false });
const readEth = async (to, data) => {
  const sel = data.slice(2, 10);
  if (sel === '4d2301cc') return '0x' + word(held);
  if (sel === 'b5217bb4') return '0x' + word(POOL) + word(SHARES);
  if (sel === '6cc6a48c') return '0x' + word(CAP);
  return '0x' + word(0);
};
const sendFromWallet = async (tx) => { calls.push('SEND'); sent.push(tx); tx.onWalletPhase(phase); if (sendError) throw sendError; return `0x${'ee'.repeat(32)}`; };
T.configure({
  owner: OWNER, chainId: 1, read: readEth,
  sendTx: sendFromWallet,
});
const run = async (amountUnits, extra = {}) => {
  const stages = [];
  const options = { confirm: async () => { confirms++; return true; }, onStage: (s, i) => { calls.push(`stage:${s}`); stages.push([s, i]); }, ...extra };
  return { stages, out: await T.deposit(wallet, 1, amountUnits, options) };
};
const reset = () => { store.clear(); calls.length = 0; sent = []; sendError = null; confirms = 0; built = null; receipts = [{ status: 'queued' }, { status: 'queued' }, { status: 'landed', height: 9 }]; };

// A leader report changes the status but the wallet keeps the proof until its own scan.
function keptLanding(rows, id = ID) {
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, id);
  assert.equal(rows[0].status, 'landed');
  assert.ok(rows[0].payload);
  assert.ok(rows[0].reclaim);
  assert.equal(rows[0].receipt.status, 'landed');
}


// A known empty wallet stops before consent, posting or saving an uncertain row.
reset();
held = 0n;
await assert.rejects(run(300_000n), /0 ETH in your Ethereum wallet/);
assert.equal(confirms, 0);
assert.equal(sent.length, 0);
assert.ok(!calls.includes('POST /spend'));
assert.deepEqual(T.pendingRead(SHORT), []);
held = 10n ** 20n;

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
  assert.deepEqual(order, ['stage:sending', 'stage:fee', 'stage:proof', 'POST /spend', 'stage:wallet', 'SEND', 'stage:sent', 'stage:accepted', 'stage:landed']);
  assert.equal(stages.filter(([s]) => s === 'accepted').length, 1, 'two queued polls did not tell the page "accepted" again');
  assert.equal(out.txHash, `0x${'ee'.repeat(32)}`);
  assert.equal(out.receipt.status, 'landed');
  keptLanding(T.pendingRead(SHORT));
  assert.equal(confirms, 1, 'confirmed once');
}

// Only an actual Ethereum receipt advances the deposit step. A queued
// leader proof and a transaction hash alone leave the step unconfirmed.
for (const mined of [false, true]) {
  reset();
  const hash = '0x' + 'ee'.repeat(32);
  receipts = [{ status: 'landed', id: ID, height: 9 }];
  const receipt = { transactionHash: hash, blockHash: '0x' + word(7), status: '0x1' };
  T.configure({ depositReceipt: mined ? async () => receipt : undefined });
  try {
    const { stages } = await run(300_000n);
    const accepted = stages.find(([stage]) => stage === 'accepted')[1];
    assert.equal(accepted.txHash, hash);
    assert.equal(accepted.depositMined, mined);
    assert.equal(sent.length, 1);
    assert.equal(calls.filter(c => c === 'POST /spend').length, 1);
  } finally { T.configure({ depositReceipt: undefined }); }
}

// An Ethereum revert overrides a queued leader receipt without losing the recovery record.
reset();
{
  const hash = '0x' + 'ee'.repeat(32);
  T.configure({ depositReceipt: async () => ({ transactionHash: hash, blockHash: '0x' + word(7), status: '0x0' }) });
  const { stages, out } = await run(300_000n);
  assert.equal(out.receipt.status, 'reverted');
  assert.equal(stages.some(([stage]) => stage === 'accepted'), false);
  assert.equal(T.pendingRead(SHORT)[0].revertedTx, hash);
  assert.ok(T.pendingRead(SHORT)[0].reclaim);
  T.configure({ depositReceipt: undefined });
}

// ---- 2. a definite refusal leaves nothing: no record, no polling, no second post, plain words
const failures = [
  [new Error('Request was rejected'), /You cancelled the deposit in your wallet\. No funds moved\./],
  [{ code: 5000 }, /You cancelled the deposit in your wallet\. No funds moved\./],
  [{ code: 4100 }, /Reconnect/],
  [{ code: 4200 }, /does not support/],
  [new Error('Failed to fetch'), /could not prepare/],
  [Object.assign(new Error('User rejected the request.'), { code: 4001 }), /You cancelled the deposit/],
  [new Error('eth_estimateGas: failed to get storage for 0x0000000000000C9e1D42cBD694a1DD3715e22D83 at 97998732114: HTTP error 403 with body: {"jsonrpc":"2.0","error":{"code":-32602,"message":"Archive requests require a personal token. Get one at: https://www.allnodes.com/publicnode"},"id":1654}'), /could not reach Ethereum/],
  [Object.assign(new Error('insufficient funds for gas * price + value'), { code: -32000 }), /Not enough ETH for this deposit and its network fee/],
  [new Error('execution reverted: 0x3c8046cf'), /Ethereum refused this deposit/],
];
for (const [err, plain] of failures) {
  reset(); phase = err.code > 0 ? 'submit' : 'prepare'; sendError = err;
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
  reset(); phase = 'prepare'; sendError = new Error('execution reverted'); T.configure({ revertText: () => 'It is too late to post this one.' });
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
    assert.equal(caught?.message, `The amount is too small for the ${feeText} ETH node fee.`, `amount ${small}`);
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

// The proof is announced first, but Ethereum dispatch requires a verified local write.
for (const mode of ['quota', 'blocked', 'silent', 'corrupt']) {
  reset();
  const storage = globalThis.localStorage, key = 'tacit-v2-pending:' + SHORT;
  const prior = mode === 'corrupt' ? '{' : JSON.stringify([{ id: 'prior', payload: '0xaa', uncertain: true }]);
  store.set(key, prior);
  globalThis.localStorage = {
    ...storage,
    getItem(k) {
      if (k === key && mode === 'blocked') throw Error('blocked');
      return storage.getItem(k);
    },
    setItem(k, v) {
      if (k === key && mode === 'quota') throw Error('quota');
      if (k !== key || mode !== 'silent') storage.setItem(k, v);
    },
  };
  try {
    await assert.rejects(run(300_000n), /Could not save the deposit recovery details/);
    assert.equal(sent.length, 0);
    assert.ok(!calls.includes('stage:wallet'));
    assert.equal(store.get(key), prior);
  } finally { globalThis.localStorage = storage; }
}

// Exercise real pending writes through announcement. Keep all rows across reload, including both reclaim records.
{
  reset(); phase = 'submit'; sendError = new Error('offline');
  await assert.rejects(run(300_000n), /may have been sent/);
  const [lost] = T.pendingRead(SHORT);
  const waiting = { ...lost, id: 'ab'.repeat(32), uncertain: false };
  store.set('tacit-v2-pending:' + SHORT, JSON.stringify([lost, waiting]));
  const fetch = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async (url, init) => {
    const response = await fetch(url, init);
    return { ...response, json: async () => ({ id: word(++n), status: 'queued' }) };
  };
  try {
    for (let i = 0; i < 18; i++) await T.announce(spentFor(1n, 1n), { short: SHORT, pending: { kind: 'send' } }, false);
  } finally { globalThis.fetch = fetch; }
  const rows = T.pendingRead(SHORT);
  assert.deepEqual(rows.slice(0, 2), [lost, waiting]);
  assert.deepEqual(rows.slice(2).map(x => x.id), Array.from({ length: 18 }, (_, i) => word(i + 1)));
  receipts = [{ status: 'queued' }];
  assert.deepEqual((await T.reconcilePending(wallet))[0], openChain(lost));
}

// Beta Move completes a TAC box through a different Ethereum contract.
{
  const boxWallet = {
    ...wallet, boxOwner: () => new Uint8Array(20).fill(2),
    completeBox: (index, terms, shares, amount) => ({
      owner: () => boxWallet.boxOwner(), signature: () => new Uint8Array(65),
      spent: () => spentFor(shares, amount),
    }),
  };
  const complete = options => T.completeBox(boxWallet, 0, 2, 300_000n, options);
  // The public sender can change during proof creation or network preparation.
  for (const stage of ['proof', 'network', 'lock']) {
    reset();
    let account = OWNER, open = true, requests = 0;
    const change = () => { account = '0x' + '22'.repeat(20); };
    T.configure({ owner: () => account, sendTx: async tx => {
      tx.onWalletPhase('prepare');
      if (stage === 'network') change();
      tx.onWalletPhase('submit');
      requests++;
      return '0x' + 'ee'.repeat(32);
    } });
    await assert.rejects(complete({
      checkSession: () => { if (!open) throw new Error('Wallet changed'); },
      onStage: name => {
        if (name !== 'proof') return;
        if (stage === 'proof') change();
        if (stage === 'lock') open = false;
      },
    }), e => e.dropped === true, stage);
    assert.equal(requests, 0, stage);
    assert.equal(T.pendingRead(SHORT).length, 0, stage);
  }
  T.configure({ owner: OWNER, sendTx: sendFromWallet });
  reset(); phase = 'submit'; sendError = new Error('offline');
  const stages = [];
  await assert.rejects(complete({ onStage: stage => stages.push(stage) }), /may have been sent/);
  assert.ok(!stages.includes('accepted'));
  assert.equal(sent.length, 1);
  assert.ok(sent[0].data.startsWith('0x' + T.BOX_SEL.complete + word(2)));
  const [row] = T.pendingRead(SHORT);
  assert.equal(row.uncertain, true);
  assert.equal(row.asset, 2);
  assert.equal(row.reclaim.amount, '300000');
  receipts = [{ status: 'landed', id: ID, matched: 'effects' }];
  assert.deepEqual(await T.reconcilePending(boxWallet), [openChain(row)]);
  let review;
  await assert.rejects(complete({ confirm: info => { review = info; return false; } }), /Cancelled/);
  assert.equal(review.kind, 'complete-box');
  assert.equal(review.fee, '1000', '1002 fee shares pay out 1000 TAC base units after rounding');
  assert.equal(review.uncertain.amount, row.amount);
  const { confirmV2Spend } = await import('../dapp/starfish/wallet/starfish-v2.js');
  assert.equal(confirmV2Spend(review), false, 'without a prompt, do not repeat');
  let prompt;
  globalThis.confirm = text => { prompt = text; return false; };
  try { assert.equal(confirmV2Spend(review), false); } finally { delete globalThis.confirm; }
  assert.match(prompt, /Complete deposit box for .* TAC/);
  assert.match(prompt, /Node fee: 0\.00001 TAC/);
  assert.match(prompt, /may have been sent/);
  assert.match(prompt, /separate deposit/);
  assert.equal(sent.length, 1);
  assert.equal(calls.filter(c => c === 'POST /spend').length, 1);
  receipts = [{ status: 'landed', id: ID, height: 9 }];
  keptLanding(await T.reconcilePending(boxWallet));
  keptLanding(T.pendingRead(SHORT));

  reset(); sendError = { code: 4001 };
  await assert.rejects(complete(), /You cancelled/);
  assert.deepEqual(T.pendingRead(SHORT), []);
  reset(); receipts = [{ status: 'landed', id: ID, height: 10 }];
  assert.equal((await complete()).receipt.status, 'landed');
  keptLanding(T.pendingRead(SHORT));

  // A relay sends the Move completion, so its own answer decides what is kept.
  reset();
  await assert.rejects(complete({ submit: async () => { throw new Error('Press again.'); } }),
    e => e.dropped && e.droppedId === ID && e.message === 'Press again.');
  assert.deepEqual(T.pendingRead(SHORT), []);
  reset();
  let data;
  const unknown = Object.assign(new Error('Not confirmed yet.'), { ambiguous: true });
  await assert.rejects(complete({ submit: async d => { data = d; throw unknown; } }), e => e === unknown);
  assert.ok(data.startsWith('0x' + T.BOX_SEL.complete + word(2)));
  const [relayed] = T.pendingRead(SHORT);
  assert.equal(relayed.uncertain, undefined);
  assert.equal(relayed.reclaim.amount, '300000');
  // The box completes once. If the node lost the proof, a refresh posts it again.
  receipts = [{ status: 'missing' }];
  assert.equal((await T.reconcilePending(boxWallet, { startup: true }))[0].id, ID);
  assert.equal(calls.filter(c => c === 'POST /spend').length, 2);
  receipts = [{ status: 'landed', id: ID, height: 11 }];
  keptLanding(await T.reconcilePending(boxWallet));
  assert.equal(sent.length, 0, 'the connected wallet sends nothing');

  // Receive and Move now share the ETH box helper. A lost relay reply and a
  // lost wallet reply must still take different paths on the next refresh.
  const { completeEthBox } = await import('../dapp/starfish/wallet/box-complete.js');
  const address = '0x' + '22'.repeat(20);
  const ethBox = {
    w: { completeBox: (...args) => T.completeBox(boxWallet, ...args) },
    index: 0, address, held: 300_000n * 10n ** 10n,
    quote: async () => ({ relay: '0x' + '33'.repeat(20), tip: 10n ** 10n }),
  };
  reset();
  let submissions = 0;
  await assert.rejects(completeEthBox({
    ...ethBox, auto: true,
    submit: async () => { submissions++; throw unknown; },
  }), e => e === unknown);
  const [relayRow] = T.pendingRead(SHORT);
  assert.equal(relayRow.uncertain, undefined);
  assert.equal(relayRow.reclaim.amount, '299999');
  assert.equal(relayRow.reclaim.refund, address);
  receipts = [{ status: 'missing' }];
  await T.reconcilePending(boxWallet, { startup: true });
  assert.equal(calls.filter(c => c === 'POST /spend').length, 2);
  assert.equal(submissions, 1);
  assert.equal(sent.length, 0);

  reset(); phase = 'submit'; sendError = new Error('Failed to fetch');
  const offline = { ...ethBox, quote: async () => { throw new Error('Relay offline'); } };
  await assert.rejects(completeEthBox({ ...offline, auto: true }), /Relay offline/);
  assert.equal(sent.length, 0);
  assert.deepEqual(T.pendingRead(SHORT), []);
  await assert.rejects(completeEthBox({ ...offline, confirm: () => true }), /may have been sent/);
  const [walletRow] = T.pendingRead(SHORT);
  assert.equal(walletRow.uncertain, true);
  assert.equal(walletRow.reclaim.amount, '300000');
  assert.equal(walletRow.reclaim.refund, address);
  receipts = [{ status: 'missing' }];
  assert.deepEqual(await T.reconcilePending(boxWallet, { startup: true }), [openChain(walletRow)]);
  assert.equal(calls.filter(c => c === 'POST /spend').length, 1);
  assert.equal(sent.length, 1);
}

// A DAI approval can lose its reply too. Nothing has been deposited, and the page says so in words.
{
  const dai = '0x' + '44'.repeat(20), state = globalThis.fetch;
  const read = async (to, data) => {
    const sel = data.slice(2, 10);
    if (sel === 'b5217bb4') return `0x${word(POOL)}${word(SHARES)}`;
    if (sel === '6cc6a48c') return `0x${word(CAP)}`;
    if (sel === '70a08231') return `0x${word(10n ** 30n)}`;
    if (sel === 'e0bab4c4') return '0x' + word(dai);
    if (sel === '8f79306e') return '0x' + word(10n ** 30n); // stable swap quote
    return `0x${word(0)}`;
  };
  globalThis.fetch = async (url, init) => new URL(url).pathname === '/fee'
    ? { ok: true, status: 200, json: async () => ({ assets: [{ asset: 3, depositFee: String(DEPOSIT_FEE) }] }) } : state(url, init);
  try {
    for (const [at, words, code] of [['prepare', /could not prepare/], ['submit', /approval may have been sent, but nothing was deposited/], ['submit', /cancelled the DAI approval/, 4001]]) {
      reset();
      T.configure({ read, sendTx: async tx => { sent.push(tx); tx.onWalletPhase(at); throw Object.assign(new Error('offline'), { code }); } });
      await assert.rejects(T.deposit(wallet, 3, 300_000n, {}), e => words.test(e.message));
      assert.equal(sent.length, 1);
      assert.ok(sent[0].data.startsWith('0x095ea7b3'));
      assert.ok(!calls.includes('POST /spend'));
      assert.deepEqual(T.pendingRead(SHORT), []);
    }
    // A lost Permit2 approval reply leaves the allowance uncertain, before any deposit.
    for (const payToken of ['usdc', 'usdt', 'usds']) {
      for (const [at, error, words] of [
        ['prepare', new Error('insufficient funds'), /Not enough ETH to pay the network fee/],
        ['submit', { code: 4001 }, /cancelled the approval/],
        ['submit', new Error('offline'), /Permit2 approval may have been sent, but nothing was deposited/],
        [null, new Error('offline'), /Permit2 approval may have been sent, but nothing was deposited/],
      ]) {
        reset();
        T.configure({ read, sendTx: async tx => { sent.push(tx); if (at) tx.onWalletPhase?.(at); throw error; } });
        await assert.rejects(T.deposit(wallet, 3, 300_000n, { kind: 'stable-swap', payToken }), words);
        assert.equal(sent.length, 1);
        assert.ok(sent[0].data.startsWith('0x095ea7b3'));
        const base = built.amount * 10n ** 10n;
        const expected = (payToken === 'usds' ? base : base / 10n ** 12n) * 10050n / 10000n + 1n;
        assert.equal(BigInt('0x' + sent[0].data.slice(-64)), expected);
        assert.ok(!calls.includes('POST /spend'));
        assert.deepEqual(T.pendingRead(SHORT), []);
      }
    }
    // USDT requires a zero reset before replacing a smaller nonzero allowance.
    reset();
    let allowance = 1n;
    T.configure({
      read: (to, data) => data.startsWith('0xdd62ed3e') ? '0x' + word(allowance) : read(to, data),
      sendTx: async tx => {
        sent.push(tx);
        tx.onWalletPhase('submit');
        if (sent.length > 1) throw { code: 4001 };
        allowance = 0n;
        return '0x' + word(1);
      },
    });
    await assert.rejects(T.deposit(wallet, 3, 300_000n, { kind: 'stable-swap', payToken: 'usdt' }), /cancelled the approval/);
    assert.deepEqual(sent.map(tx => BigInt('0x' + tx.data.slice(-64))), [0n, built.amount / 100n * 10050n / 10000n + 1n]);
    assert.ok(!calls.includes('POST /spend'));
  } finally { globalThis.fetch = state; T.configure({ read: readEth }); }
}

// A wallet can broadcast and then lose its reply. A queued proof alone says nothing
// about the transaction. Only the exact receipt may clear this row on refresh.
for (const failure of [new Error('Request was rejected'), new TypeError('Failed to fetch'), new Error('Network request cancelled'), { code: 4900 }, { code: 4901 },
  new Error('eth_estimateGas timeout'), new Error('execution reverted'), new Error('insufficient funds'),
  new Error('user cancelled'), { code: 4001, after: true }, { weird: true }, null]) {
  reset();
  const broadcasts = [];
  const original = [];
  T.configure({ sendTx: async tx => {
    original.push(...T.pendingRead(SHORT));
    tx.onWalletPhase('submit');
    broadcasts.push(tx);
    if (failure?.after) tx.onWalletPhase('submitted');
    if (failure) throw failure;
    return null; // malformed success
  } });
  const caught = await run(300_000n).then(() => null, e => e);
  assert.match(caught.message, /may have been sent/);
  assert.equal(caught.uncertain.id, ID);
  assert.equal(original[0].uncertain, true);
  assert.equal(original[0].reclaim.amount, '300000');
  assert.ok(!calls.includes('stage:accepted'));
  assert.ok(!calls.includes('stage:sent'), 'an uncertain send is never shown as sent');
  for (const receipt of [
    null, { status: 'queued' }, { status: 'missing' }, { status: 'refused', error: 'mempool is full' },
    { status: 'refused' }, { status: 'landed', id: 'other' }, { status: 'landed', id: ID, matched: 'effects' },
  ]) {
    receipts = [receipt];
    assert.deepEqual(await T.reconcilePending(wallet), original.map(openChain));
    assert.deepEqual(T.pendingRead(SHORT), original);
  }
  let review;
  await assert.rejects(run(300_000n, { confirm: async i => { review = i; return false; } }), /Cancelled/);
  assert.equal(review.uncertain.amount, '300000');
  assert.equal(review.uncertain.acceptedAt, original[0].acceptedAt);
  receipts = [{ status: 'landed', id: ID, height: 9 }];
  assert.deepEqual(await T.reconcilePending(wallet, { startup: true }), original.map(openChain));
  assert.deepEqual(T.pendingRead(SHORT), original);
  const events = [];
  keptLanding(await T.reconcilePending(wallet, { onStage: (s, r) => { assert.equal(r.uncertain, true); events.push(s); } }));
  assert.deepEqual(events, ['landed']);
  keptLanding(T.pendingRead(SHORT));
  assert.equal(T.pendingRead(SHORT)[0].uncertain, false);
  receipts = [{ status: 'missing' }];
  keptLanding(await T.reconcilePending(wallet));
  assert.equal(T.pendingRead(SHORT)[0].uncertain, false);
  assert.equal(broadcasts.length, 1);
  assert.equal(calls.filter(c => c === 'POST /spend').length, 1);
}


// Once the hash is back the row is certain, so a refresh may post a lost proof again.
{
  reset(); receipts = [{ status: 'queued' }];
  const clock = Date.now, told = [];
  let row;
  try {
    T.configure({ sendTx: async tx => { tx.onWalletPhase('submit'); Date.now = () => clock() + 360_000; return '0x' + 'ee'.repeat(32); } });
    await run(300_000n, { timeoutMs: 1, onStage: (stage, info) => { if (stage === 'accepted') told.push(info); } });
    [row] = T.pendingRead(SHORT);
  } finally { Date.now = clock; }
  assert.equal(row.uncertain, false);
  assert.equal(row.depositTx, '0x' + 'ee'.repeat(32));
  assert.ok(row.sentAt - row.acceptedAt >= 360_000, 'the time in the wallet prompt is not time waiting to land');
  assert.equal(told[0].sentAt, row.sentAt);
  assert.equal(row.reclaim.amount, '300000');
  receipts = [{ status: 'missing' }];
  await T.reconcilePending(wallet);
  assert.equal(calls.filter(c => c === 'POST /spend').length, 2);
}

// Older wallets stored the transaction hash only in activity. Two deposits of
// the same amount must not inherit each other's Ethereum or Starfish outcome.
{
  reset();
  const hash = '0x' + '11'.repeat(32), body = 'ab'.repeat(32);
  const old = { id: ID, kind: 'deposit', asset: 1, amount: '300000', acceptedAt: Date.now() - 1197 * 60000,
    payload: '0xaa', reclaim: { body: '0x' + body, amount: '300000' } };
  const later = { ...old, id: 'ef'.repeat(32), acceptedAt: Date.now() - 72 * 60000, payload: '0xbb' };
  const activity = { id: ID, kind: 'deposit', units: '300000', marks: { body }, txHash: hash };
  const failed = { status: '0x0', transactionHash: hash, blockHash: '0x' + '33'.repeat(32) };
  const journal = entries => store.set('tacit-v2-activity:' + SHORT, JSON.stringify(entries));
  T.pendingPut(SHORT, old);
  receipts = [{ status: 'queued' }];
  T.configure({ depositReceipt: async () => failed });
  for (const entries of [[], [{ ...activity, id: later.id }], [{ ...activity, marks: { body: 'cc'.repeat(32) } }], [activity, activity]]) {
    journal(entries);
    await T.reconcilePending(wallet);
    assert.deepEqual(T.pendingRead(SHORT), [old]);
  }
  journal([activity]);
  for (const receipt of [null, {}, { ...failed, status: '0x1' }, { ...failed, blockHash: null }, { ...failed, transactionHash: '0x' + later.id }]) {
    T.configure({ depositReceipt: async () => receipt });
    await T.reconcilePending(wallet);
    assert.deepEqual(T.pendingRead(SHORT), [old]);
  }
  T.configure({ depositReceipt: async () => { throw new Error('offline'); } });
  await T.reconcilePending(wallet);
  assert.deepEqual(T.pendingRead(SHORT), [old]);

  const queries = [], landed = [];
  T.configure({ depositReceipt: async h => { queries.push(h); return failed; } });
  T.pendingPut(SHORT, later);
  receipts = [{ status: 'queued' }, { status: 'landed', id: later.id }];
  const rows = await T.reconcilePending(wallet, { onStage: (_, r) => landed.push(r.id) });
  assert.deepEqual(queries, [hash]);
  assert.deepEqual(landed, [later.id]);
  assert.deepEqual(rows[0], { ...openChain(old), revertedTx: hash });
  keptLanding(rows.slice(1), later.id);
  assert.equal(rows[1].payload, later.payload);
  store.set('tacit-v2-pending:' + SHORT, JSON.stringify([{ ...old, revertedTx: hash }]));
  T.reviewDeposit(wallet, ID);
  for (const r of [{ status: 'missing' }, { status: 'landed', id: later.id }, { status: 'landed', id: ID, matched: 'effects' }]) {
    receipts = [r];
    assert.deepEqual(await T.reconcilePending(wallet), [{ ...openChain(old), revertedTx: hash, reviewed: true }]);
  }
  receipts = [{ status: 'landed', id: ID }];
  keptLanding(await T.reconcilePending(wallet));
  keptLanding(T.pendingRead(SHORT));
  reset();
  journal([]);
  const direct = { ...old, depositTx: hash };
  for (const poll of [false, true]) {
    reset();
    T.pendingPut(SHORT, direct);
    receipts = [{ status: 'missing' }];
    T.configure({ depositReceipt: async () => {
      receipts = [{ status: 'landed', id: ID }];
      await T.reconcilePending(wallet);
      return failed;
    } });
    if (poll) await T.waitReceipt(direct, { short: SHORT, timeoutMs: 1 });
    else await T.reconcilePending(wallet);
    keptLanding(T.pendingRead(SHORT));
  }
  reset();
  T.configure({ depositReceipt: async () => failed });
  T.pendingPut(SHORT, direct);
  receipts = [{ status: 'missing' }];
  assert.equal((await T.waitReceipt(direct, { short: SHORT, timeoutMs: 1 })).status, 'reverted');
  assert.equal(T.pendingRead(SHORT)[0].revertedTx, hash);
  assert.equal(calls.filter(c => c === 'POST /spend').length, 0);
  assert.equal(sent.length, 0);
  T.configure({ depositReceipt: undefined });
}

// Exercise both pages' real host functions with a fake injected provider.
{
  const { runInNewContext } = await import('node:vm');
  const source = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const slice = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
  const prompts = [];
  let injected;
  const ctx = {
    S: { address: OWNER, fee: { assets: [{ asset: 1 }] } }, provider: () => injected,
    formatValue: String, feeShown: () => 100n, landing: () => ({ id: 1 }),
    askYes: text => { prompts.push(text); return false; }, confirm: text => { prompts.push(text); return false; },
  };
  const confirm = runInNewContext(slice('function confirmSpend(', 'async function ethToWsteth') + '; confirmSpend', ctx);
  for (const kind of ['deposit', 'complete-box']) {
    const info = { kind, amount: '1000', fee: '100', asset: 'ETH' };
    assert.equal(confirm(info), true);
    assert.equal(confirm({ ...info, uncertain: { amount: '500' } }), false);
    assert.match(prompts.at(-1), /500 ETH deposit may have been sent/);
  }
  assert.equal(prompts.length, 2);
  ctx.walletPrompts = await import('../dapp/wallet-prompts.js');
  runInNewContext('let reads = {}; ' + slice('function requirePromptGuard(', '// The wallet and its host'), ctx);
  const host = runInNewContext('({' + slice('sendTx: async (', '// the wallet takes') + '})', ctx);
  const page = readFileSync(new URL('../dapp/starfish/wallet/page.js', import.meta.url), 'utf8');
  const at = page.indexOf('async function onEthereum(');
  const pageSend = runInNewContext(page.slice(at, page.indexOf('async function waitTx(', at)) + '; sendTx', ctx);
  // The downloadable app must mark the boundary before asking the provider,
  // including a funding wallet opened from a recovery-phrase account.
  const entry = readFileSync(new URL('../build/tacit-v2-dapp/src/entry.js', import.meta.url), 'utf8');
  for (const failure of ['funding', 'network', 'submit']) {
    reset();
    const events = [];
    const appSend = runInNewContext(entry.slice(entry.indexOf('async function onEthereum('), entry.indexOf('async function receiptVote(')) + '; sendTx', {
      S: { address: OWNER }, WRONG_NETWORK: 'Switch your wallet to Ethereum mainnet. Nothing was sent.',
      fundingWallet: async () => { events.push('funding'); if (failure === 'funding') throw Error('offline'); },
      ensureMainnet: async () => { events.push('network'); return failure !== 'network'; },
      provider: () => ({ request: async ({ method }) => { events.push(method); throw Error('Request was rejected'); } }),
    });
    T.configure({ sendTx: tx => appSend({ ...tx, onWalletPhase: step => { events.push(step); tx.onWalletPhase(step); } }) });
    if (failure === 'submit') {
      await assert.rejects(run(300_000n), /may have been sent/);
      assert.deepEqual(events, ['prepare', 'funding', 'network', 'submit', 'eth_sendTransaction']);
      assert.equal(T.pendingRead(SHORT)[0].uncertain, true);
    } else {
      await assert.rejects(run(300_000n), e => e.dropped && /Nothing was sent/.test(e.message));
      assert.deepEqual(events, failure === 'funding' ? ['prepare', 'funding'] : ['prepare', 'funding', 'network']);
      assert.deepEqual(T.pendingRead(SHORT), []);
    }
  }
  // Cancelling a queued send or a refused prompt's retry never leaves a lost-reply row.
  const { guardProvider } = await import('../dapp/wallet-prompts.js');
  for (const retry of [false, true]) {
    reset();
    T.configure({ sendTx: host.sendTx });
    let now = 10000, attempts = 0, waited = 0;
    ctx.S.provider = injected = guardProvider({ request: async ({ method }) => {
      if (method === 'eth_chainId') return retry ? '0x1' : '0x2';
      if (method === 'wallet_switchEthereumChain') { now += 500; return; }
      attempts++;
      throw Object.assign(Error('denied'), { code: 4001 });
    } }, { now: () => now, sleep: async ms => { waited = ms; runInNewContext('reads = {}', ctx); } });
    await assert.rejects(run(300_000n), e => e.dropped && /Nothing was sent/.test(e.message));
    assert.equal(waited, retry ? 1200 : 600);
    assert.equal(attempts, retry ? 1 : 0);
    assert.deepEqual(T.pendingRead(SHORT), []);
  }
  for (const sendTx of [host.sendTx, pageSend]) for (const failAt of ['disconnected', 'wallet_switchEthereumChain', 'eth_sendTransaction']) {
    reset();
    T.configure({ sendTx });
    const methods = [];
    injected = failAt === 'disconnected' ? null : { request: async ({ method }) => {
      methods.push(method);
      if (method === failAt) throw new Error('offline');
      if (method === 'eth_chainId') return '0x2';
    } };
    ctx.S.provider = injected;
    if (failAt !== 'eth_sendTransaction') {
      await assert.rejects(run(300_000n), e => e.dropped && /Nothing was sent/.test(e.message));
      assert.ok(!methods.includes('eth_sendTransaction'));
      assert.deepEqual(T.pendingRead(SHORT), []);
      continue;
    }
    await assert.rejects(run(300_000n), /may have been sent/);
    assert.equal(methods.at(-1), 'eth_sendTransaction');
    const [lost] = T.pendingRead(SHORT);
    assert.equal(lost.uncertain, true);
    receipts = [{ status: 'refused', error: 'expired' }];
    assert.deepEqual(await T.reconcilePending(wallet), [openChain(lost)]);
    assert.equal(await T.hasUncertainDeposit(wallet), true);
    assert.equal(await T.hasUncertainDeposit({ shortAddress: () => 'other' }), false);
    T.reviewDeposit(wallet, ID);
    assert.equal(await T.hasUncertainDeposit(wallet), false);
    const [reviewed] = await T.reconcilePending(wallet);
    assert.equal(reviewed.reviewed, true);
    assert.equal(reviewed.uncertain, true);
    assert.deepEqual(reviewed.reclaim, lost.reclaim);
    let repeat;
    await assert.rejects(run(300_000n, { confirm: info => { repeat = info; return false; } }), /Cancelled/);
    assert.equal(repeat.uncertain, undefined);
    assert.equal(calls.filter(c => c === 'POST /spend').length, 1);
    T.configure({ sendTx: async tx => { sent.push(tx); return '0x' + 'ef'.repeat(32); } });
    await T.reclaim(wallet, ID);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].data.startsWith('0x1daa57fb' + word(1)));
    assert.ok(sent[0].data.endsWith(OWNER.slice(2)));
    assert.deepEqual(T.pendingRead(SHORT), [{ ...lost, reviewed: true }], 'submission alone does not prove a refund');
  }
}
// Exercise the card's actual submit and balance refresh paths, without a browser.
{
  const { runInNewContext } = await import('node:vm');
  const { minedTxStatus } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
  const hash = '0x' + ID, other = '0x' + '11'.repeat(32);
  const tx = { transactionHash: hash, status: '0x0', blockHash: other };
  assert.equal(minedTxStatus(hash, tx), 'reverted');
  assert.equal(minedTxStatus(hash, { ...tx, status: '0x1' }), 'mined');
  for (const value of [null, {}, { ...tx, transactionHash: other }, { ...tx, blockHash: null }, { ...tx, status: undefined }]) {
    assert.equal(minedTxStatus(hash, value), null);
  }
  const src = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  const part = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  const el = {
    value: '', set textContent(v) { this.text = v; this.link = null; },
    toggleAttribute(_, v) { this.bad = v; }, append(_, link) { this.link = link; },
  };
  let rows = [], status = 'waiting', depositError = null;
  const w = {
    view: async () => ({ rows }),
    deposit: async (_, __, { onStage }) => {
      onStage('restarting', { before: true });
      assert.match(el.text, /not confirmed receipt.*same proof/);
      onStage('accepted', { txHash: hash });
      return { txHash: hash, receipt: { status } };
    },
  };
  const noop = () => {};
  // Balance freshness and the deposit notice are distinct elements on the card.
  const elements = new Map([['sfc-say', el]]);
  function byId(id) {
    if (!elements.has(id)) elements.set(id, { value: '', children: [], toggleAttribute() {} });
    return elements.get(id);
  }
  const card = runInNewContext(part('const RECOVERY =', '// The wallet and its host') +
    part('const restartText =', 'async function combineNotes(') +
    part('const stablePay =', 'const stablePaid =') + part('let flow =', 'const waiting =') + part('async function go(', 'if (!V2_ALPHA') + '; ({ go, balances, say })', {
    walletPrompts: await import('../dapp/wallet-prompts.js'),
    landing: () => ({ id: 1 }), landsPrivate: () => null, warmCheer: noop, settleFlights: noop, paintActs: noop,
    S: { root: {}, flights: [], tab: 'deposit', asset: { id: 1 } }, $: byId, document: { createElement: () => ({}) },
    wallet: () => w, typed: () => 1n, zapping: noop, swapping: noop, paint: noop, cheer: noop,
    setTimeout: f => f(), confirmSpend: noop,
    plain: e => { if (e !== depositError) throw e; return e.message; },
  });
  await card.go();
  assert.match(el.text, /Deposit sent/);
  rows = [{ kind: 'deposit', state: 'failed', txHash: other }];
  await card.balances();
  assert.match(el.text, /Deposit sent/);
  rows[0].txHash = hash;
  await card.balances();
  assert.match(el.text, /Ethereum transaction reverted/);
  assert.equal(el.bad, true);
  assert.equal(el.link.href, '/starfish/wallet/#deposit-recovery');
  card.say('Newer action');
  await card.balances();
  assert.equal(el.text, 'Newer action');
  rows = [];
  status = 'reverted';
  await card.go();
  assert.match(el.text, /Ethereum transaction reverted/);
  assert.equal(el.link.href, '/starfish/wallet/#deposit-recovery');
  status = 'landed';
  await card.go();
  assert.equal(el.text, '');

  // A lost reply needs a wallet activity check. A cancelled prompt must clear that link.
  w.deposit = async () => { throw depositError; };
  depositError = Object.assign(new Error('Your deposit may have been sent.'), { uncertain: { id: ID } });
  await card.go();
  assert.match(el.text, /may have been sent/);
  assert.equal(el.bad, true);
  assert.equal(el.link?.textContent, 'Open wallet');
  assert.equal(el.link.href, '/starfish/wallet/');

  depositError = new Error('Cancelled. Nothing was sent.');
  await card.go();
  assert.equal(el.text, depositError.message);
  assert.equal(el.link, null);
}

console.log('starfish v2 deposit flow: ok');
