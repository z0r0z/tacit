// A payment from the Ethereum pool goes out once, whatever becomes of the answer to it. The real wallet (dapp/evm-pool-wallet.js) pays through a small pool, chain and relay that can lose an answer before
// or after they took the payment, and what the payee got is counted on the chain, press by press. WALLET=<path> runs the same presses on another build of the wallet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const req = createRequire(import.meta.url), { poseidon2, poseidon3, poseidon4, poseidon5, poseidon7 } = req('poseidon-lite'), { keccak_256 } = req('@noble/hashes/sha3');
const M = await import(process.env.WALLET ? pathToFileURL(process.env.WALLET).href : '../dapp/evm-pool-wallet.js'), { makeEvmPoolWallet, evmPoolKeys } = M;
const { makeEvmPoolZk, publicSignals } = await import('../dapp/evm-pool-zk.js');

// Waits cost nothing here: a timer fires at once and the clock moves on by what it was set for.
const realSet = globalThis.setTimeout, realNow = Date.now;
let skew = 0;
globalThis.setTimeout = (f, ms = 0, ...a) => { skew += Number(ms) || 0; return realSet(f, 0, ...a); };
Date.now = () => realNow() + skew;

const P = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5, 7: poseidon7 }, zk = makeEvmPoolZk({ poseidon: (xs) => P[xs.length](xs) });
const POOL = '0x000000c2A20657CE25f2Ba99737933D031AFBEE9', ROUTER = '0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5', RELAY = 'https://relay.example/evm-pool/keeper', RELAYER = '0x' + 'a1'.repeat(20), ME = '0x' + '11'.repeat(20), E15 = 10n ** 15n;
const topic = (s) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(s))).toString('hex');
const TRANSACT = topic('Transact(bytes32,bytes32,bytes32,bytes32,uint256,bytes32,address,int256,address,uint256,bytes,bytes)'), RAN = topic('CallExecuted(address,address)');
const w64 = (x) => BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0'), bytes = (h) => Buffer.from(String(h ?? '').replace(/^0x/, ''), 'hex'), lc = (s) => String(s).toLowerCase();
const PROOF = { pi_a: ['1', '2', '1'], pi_b: [['3', '4'], ['5', '6'], ['1', '0']], pi_c: ['7', '8', '1'] };

// The pool, the chain it is on and its relay. `W.relay`: what the relay does with the payments handed to it, one after the other, the last one again for all after it:
//   ok         takes it, and it is in a block at once
//   lost       takes it, and the answer is lost; it is in a block at once          lost:N   ... in a block once the chain's head was read N more times        lost:   ... waits until W.mine()
//   504        takes it, and a gateway answers for it; it waits until W.mine()
//   never      the request does not reach it
//   refuse     refuses it, with nothing sent
let mined = 0;
function world() {
  const tree = zk.incTree(), sizeOf = new Map([[tree.root, 0]]), logs = [], spent = new Set(), W = { relay: ['ok'], waiting: [], posts: 0, block: 0, paid: [], fee: 1000n, logsDown: 0, reads: 0, head: Infinity };
  W.transact = ({ out, memo = [null, null], nf = [0n, 0n], to = 0, ext = 0n, fee = 0n, call = false }) => {
    const b = ++W.block, firstIndex = tree.size, tx = '0x' + w64(0xabc000 + ++mined), m = memo.map((x) => Buffer.from(x ?? []).toString('hex')), pad = (h) => h + '0'.repeat((64 - (h.length % 64)) % 64), m0 = w64(m[0].length / 2) + pad(m[0]);
    if (out.some((x) => BigInt(x) !== 0n)) { tree.append(out.map(BigInt)); sizeOf.set(tree.root, tree.size); }
    nf.forEach((x) => x && spent.add(String(x)));
    if (ext < 0n) W.paid.push({ to: lc(to), v: -ext, tx });
    logs.push({ address: POOL, blockNumber: '0x' + b.toString(16), transactionHash: tx, logIndex: '0x0', topics: [TRANSACT, '0x' + w64(nf[0]), '0x' + w64(nf[1])],
      data: '0x' + [out[0], out[1], firstIndex, tree.root, to, ext, RELAYER, fee, 320, 320 + m0.length / 2].map(w64).join('') + m0 + w64(m[1].length / 2) + pad(m[1]) });
    if (call) logs.push({ address: ROUTER, blockNumber: '0x' + b.toString(16), transactionHash: tx, logIndex: '0x1', topics: [RAN, '0x' + w64(to)], data: '0x' });
    return tx;
  };
  const nfs = (tx) => [7, 8].map((i) => tx.publicInputs[i]).filter((x) => x !== '0');
  const land = ({ tx, call }) => (nfs(tx).some((x) => spent.has(x)) ? null      // (the pool counts one spend of a note: the second reverts)
    : W.transact({ out: [9, 10].map((i) => BigInt(tx.publicInputs[i])), memo: [bytes(tx.memo0), bytes(tx.memo1)], nf: [7, 8].map((i) => BigInt(tx.publicInputs[i])), to: tx.recipient, ext: BigInt(tx.extAmount), fee: BigInt(tx.fee), call }));
  W.mine = () => W.waiting.splice(0).map(land);
  W.node = async (m, p) => {
    if (m === 'eth_blockNumber') { W.reads++; for (const x of [...W.waiting]) if (x.at && W.reads >= x.at) { W.waiting.splice(W.waiting.indexOf(x), 1); land(x); } return '0x' + Math.min(W.block, W.head).toString(16); }
    if (m === 'eth_getLogs') {
      const f = p[0], at = [f.address].flat().map(lc), one = f.fromBlock === f.toBlock;
      if (one && W.logsDown-- > 0) return [];                     // (a node behind the others serves a short answer)
      return logs.filter((l) => at.includes(lc(l.address)) && [f.topics?.[0]].flat().includes(l.topics[0]) && Number(l.blockNumber) >= Number(f.fromBlock) && Number(l.blockNumber) <= Math.min(Number(f.toBlock), W.head));
    }
    if (m === 'eth_call') return p[0]?.from ? (W.refused?.(p[0]) ?? '0x') : '0x' + w64(sizeOf.get(BigInt('0x' + p[0].data.slice(-64))) ?? 0);
    if (m === 'eth_getTransactionReceipt') { const l = logs.filter((x) => x.transactionHash === p[0]); return l.length ? { status: '0x1', logs: l, transactionHash: p[0], blockNumber: l[0].blockNumber } : null; }
    if (m === 'eth_getBlockByNumber') return { timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16), baseFeePerGas: '0x1' };
    return '0x0';
  };
  const answer = (status, body) => ({ ok: status < 300, status, json: async () => body, headers: { get: () => null } });
  W.fetch = async (url, init = {}) => {
    const path = url.slice(RELAY.length).split('?')[0];
    if (path === '/quote') return W.fee == null ? answer(503, { error: 'the relay cannot front the gas now' }) : answer(200, { chainId: 1, pool: POOL, relayer: RELAYER, fee: String(W.fee) });
    if (path !== '/relay') return answer(500, { error: 'no queue here' });
    W.posts++;
    const { tx, call } = JSON.parse(init.body), how = W.relay.length > 1 ? W.relay.shift() : W.relay[0], it = { tx, call: !!call };
    if (how === 'never') throw new TypeError('Failed to fetch');
    if (nfs(tx).some((x) => spent.has(x))) return answer(409, { error: "AlreadyNullified: re-prove against the pool's current root", stale: true });
    if (W.waiting.some((x) => nfs(x.tx).some((n) => nfs(tx).includes(n)))) return answer(409, { error: 'this spend is already being relayed', stale: true });
    if (how === 'refuse') return answer(400, { error: 'the relay does not take this' });
    if (how === 'ok') return answer(200, { txHash: land(it) });
    if (how === 'lost') land(it); else W.waiting.push({ ...it, at: Number(String(how).split(':')[1]) ? W.reads + Number(how.split(':')[1]) : 0 });
    if (how === '504') return answer(504, {});
    throw new TypeError('Failed to fetch');
  };
  return W;
}

const memo = () => { const mem = new Map(); return { mem, get: (k) => mem.get(k) ?? null, set: (k, v) => { mem.set(k, v); } }; };
const keysOf = (b) => evmPoolKeys(zk, new Uint8Array(32).fill(b));
// A wallet of the key `b`, its deposits made by its own signer. `signer`: how the person's wallet sends (default: in a block at once).
function walletOf(W, b, store = null) {
  let made = null;
  const send = () => W.transact({ out: [9, 10].map((i) => BigInt(made.publicInputs[i])), memo: [bytes(made.memo0), bytes(made.memo1)], nf: [7, 8].map((i) => BigInt(made.publicInputs[i])), to: made.recipient, ext: BigInt(made.extAmount) });
  const X = makeEvmPoolWallet({ zk, keys: keysOf(b), keeper: RELAY, store, feed: false, prove: async (i) => ({ proof: PROOF, publicSignals: publicSignals(i) }), fetchImpl: W.fetch,
    chain: { chainId: 1, pool: POOL, router: ROUTER, rpc: W.node, deployBlock: 1, confirmations: 0, logChunk: 50000 } });
  X.connect({ address: ME, send: async () => send() });
  X.put = (a) => X.deposit({ amount: a, selfCall: (tx) => { made = tx; return { to: POOL, data: '0x00000000' }; } });
  return X;
}
const PAYEE = '0x' + '5e'.repeat(20);
// One holder with the notes given, and someone to pay; `got()` counts what reached them: [payments, what they come to].
async function scene(notes = [50n, 50n, 50n]) {
  const W = world(), store = memo(), me = walletOf(W, 7, store), them = walletOf(W, 9);
  for (const n of notes) await me.put(n * E15);
  W.posts = 0;
  return { W, store, me, them, reload: () => walletOf(W, 7, store),
    send: (w = me, a = 10n * E15, more = {}) => w.send({ to: them.address, amount: a, via: 'relay', once: true, ...more }), out: (w = me, a = 10n * E15, more = {}) => w.withdraw({ to: PAYEE, amount: a, via: 'relay', once: true, ...more }),
    got: async () => { await them.sync(); return [them.summary().notes, them.summary().balance]; }, paid: () => { const p = W.paid.filter((x) => x.to === PAYEE); return [p.length, p.reduce((a, x) => a + x.v, 0n)]; } };
}
const open = (e) => e.said === true && e.maybeSent === true && e.again === true && /may or may not have gone out\. It is kept here: pressing again finishes this same payment, which can only go out once/.test(e.message);
const HASH = /^0x[0-9a-f]{64}$/, ONE = [1, 10n * E15], TWO = [2, 20n * E15];

for (const [name, how] of [['in a block at once', 'lost'], ['in a block a little later', 'lost:4'], ['a gateway answers for the relay', '504']]) {
  test(`the answer to a payment is lost (${name}): it is found on the chain and answered with its own hash, and the payee has it once`, async () => {
    for (const kind of ['send', 'out']) {
      const s = await scene();
      s.W.relay = [how, 'ok'];
      const tick = how === '504' ? () => s.W.mine() : () => {};
      const h = await s[kind](s.me, 10n * E15, { onStep: (x) => { if (/waiting for it|looking for/.test(x)) tick(); } });
      assert.match(h, HASH);
      assert.deepEqual(kind === 'send' ? await s.got() : s.paid(), ONE);
      assert.equal(M.lastPress(h), '', 'it is this press’s own');
      assert.equal(s.me.unanswered(kind === 'send' ? 'send' : 'withdraw', kind === 'send' ? s.them.address : PAYEE, 10n * E15), '', 'nothing is left open');
      await s[kind]();
      assert.deepEqual(kind === 'send' ? await s.got() : s.paid(), TWO, 'paid again on purpose, it is another payment');
    }
  });
}

test('a withdrawal that takes the whole of a note, and leaves nothing in the pool to know it by, is found by whom it paid', async () => {
  const s = await scene();
  s.W.relay = ['lost', 'ok'];
  const all = 50n * E15 - 1000n, h = await s.out(s.me, all);
  assert.deepEqual(s.paid(), [1, all]);
  assert.equal(h, s.W.paid[0].tx);
  // the same where the node the block is read from is behind at first
  s.W.relay = ['lost', 'ok']; s.W.logsDown = 2;
  await s.out(s.me, all);
  assert.deepEqual(s.paid(), [2, 2n * all]);
});

test('a payment nobody answers for is kept: pressed again once it is in a block, also after a reload, it is that one and nothing more is sent', async () => {
  for (const kind of ['send', 'out']) for (const again of ['the same page', 'a reload']) {
    const s = await scene();
    s.W.relay = ['lost:', 'never', 'never', 'ok'];
    await assert.rejects(s[kind](), open);
    const w = again === 'a reload' ? s.reload() : s.me, asked = ['send', 'withdraw'][Number(kind === 'out')], to = kind === 'send' ? s.them.address : PAYEE;
    assert.match(w.unanswered(asked, to, 10n * E15), /^You pressed this same payment before \(\d\d:\d\d\) and no answer came back\. Pressing again finishes that one: it can only go out once\.$/);
    assert.equal(w.unanswered(asked, to, 11n * E15), '', 'and only as it was asked for');
    s.W.mine();
    const posts = s.W.posts, h = await s[kind](w);
    assert.equal(s.W.posts, posts, 'the relay is not asked for anything');
    assert.match(h, HASH);
    assert.match(M.lastPress(h, 'withdrawal'), /^ This is the withdrawal from your last press \(\d\d:\d\d\): it went out once, and nothing new was sent\.$/);
    assert.deepEqual(kind === 'send' ? await s.got() : s.paid(), ONE);
    assert.ok(!w.unanswered(asked, to, 10n * E15));
    const h2 = await s[kind](w);
    assert.equal(M.lastPress(h2), '');
    assert.deepEqual(kind === 'send' ? await s.got() : s.paid(), TWO, 'and the one after it is another payment');
  }
});

test('pressed again while the first may still land, it is built from the same notes: whichever lands, the payee has one payment', async () => {
  for (const first of [true, false]) {
    const s = await scene();
    s.W.relay = ['lost:', 'never', 'never'];
    await assert.rejects(s.send(), open);
    const held = s.W.waiting.splice(0);                             // the first waits somewhere, unseen by the relay the second goes to
    s.W.relay = ['lost:', 'never', 'never'];
    await assert.rejects(s.send(s.reload()), open);
    const second = s.W.waiting.splice(0);
    assert.equal(held.length + second.length, 2, 'both are out there');
    assert.ok([7, 8].some((i) => held[0].tx.publicInputs[i] !== '0' && [second[0].tx.publicInputs[7], second[0].tx.publicInputs[8]].includes(held[0].tx.publicInputs[i])), 'and spend a note in common');
    s.W.waiting.push(...(first ? [held[0], second[0]] : [second[0], held[0]]));
    assert.equal(s.W.mine().filter(Boolean).length, 1, 'the pool takes one of them');
    s.W.relay = ['ok'];
    const h = await s.send(s.reload());
    assert.ok(M.lastPress(h));
    assert.deepEqual(await s.got(), ONE);
  }
});

test('another tab that finds the payment out takes the record away: the press still looking for it knows its own', async () => {
  const s = await scene();
  s.W.relay = ['lost:', 'never', 'never'];
  const gone = () => { for (const k of [...s.store.mem.keys()]) if (/-open-v1:/.test(k)) s.store.mem.delete(k); };
  const h = await s.out(s.me, 10n * E15, { onStep: (x) => { if (/looking for/.test(x)) { gone(); s.W.mine(); } } });
  assert.match(h, HASH);
  assert.equal(M.lastPress(h), '', 'its own');
  assert.deepEqual(s.paid(), ONE);
});

test('a request that never reached the relay is made again by the next press, once', async () => {
  const s = await scene();
  s.W.relay = ['never', 'never', 'never', 'ok'];
  await assert.rejects(s.out(), open);
  assert.deepEqual(s.paid(), [0, 0n]);
  const h = await s.out(s.reload());
  assert.equal(M.lastPress(h), '', 'this press sent it');
  assert.deepEqual(s.paid(), ONE);
  assert.ok(!s.reload().unanswered('withdraw', PAYEE, 10n * E15));
});

test('what the relay refuses, and what the person declines in their wallet, is not kept; a wallet whose answer is lost is', async () => {
  const s = await scene();
  s.W.relay = ['refuse'];
  await assert.rejects(s.out(), /does not take this/);
  assert.ok(!s.me.unanswered('withdraw', PAYEE, 10n * E15));
  let signer = null;
  const me = s.reload(), sent = [];
  me.connect({ address: ME, send: (c) => signer(c) });
  signer = async () => { throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); };
  await assert.rejects(me.withdraw({ to: PAYEE, amount: 10n * E15, via: 'self', once: true }), /rejected/);
  assert.ok(!me.unanswered('withdraw', PAYEE, 10n * E15));
  // The wallet sends it and its answer is lost on the way back.
  signer = async ({ data }) => { sent.push(data); throw new Error('Request expired. Please try again.'); };
  await assert.rejects(me.withdraw({ to: PAYEE, amount: 10n * E15, via: 'self', once: true }), /expired/);
  assert.ok(me.unanswered('withdraw', PAYEE, 10n * E15));
  const words = sent[0].slice(10).match(/.{64}/g).map((x) => BigInt('0x' + x));       // transact's own calldata: 8 proof words, 11 public inputs, recipient, extAmount
  s.W.transact({ out: [words[17], words[18]], nf: [words[15], words[16]], to: '0x' + w64(words[19]).slice(24), ext: BigInt.asIntN(256, words[20]) });
  const h = await me.withdraw({ to: PAYEE, amount: 10n * E15, via: 'relay', once: true });
  assert.ok(M.lastPress(h), 'found, also by another road');
  assert.deepEqual(s.paid(), ONE);
});

test('everything there is (max): pressed again by the amount that was shown, or as max, it is the same payment', async () => {
  for (const again of ['max', 'the amount']) {
    const s = await scene([40n, 40n, 40n, 40n]), shown = 80n * E15 - 1000n;
    s.W.relay = ['lost:', 'never', 'never', 'ok'];
    await assert.rejects(s.out(s.me, 'max', { once: shown }), open);
    s.W.fee = 900n;
    // found in a block; or gone from the relay, and made again from the same two notes
    const first = again === 'max' ? (s.W.mine(), []) : s.W.waiting.splice(0), h = await (again === 'max' ? s.out(s.me, 'max', { once: shown }) : s.out(s.me, shown));
    assert.equal(!!M.lastPress(h), again === 'max');
    s.W.waiting.push(...first);
    assert.deepEqual(s.W.mine(), first.map(() => null));
    assert.deepEqual(s.paid(), [1, shown], 'one payment, though the notes left would cover another');
  }
});

test('where the fee has gone up since, the next try takes one note of the open one and another, and where no two cover it, the merge before it ends the open one', async () => {
  const s = await scene([10n, 30n]);
  s.W.fee = 10n;
  s.W.relay = ['lost:', 'never', 'never', 'ok'];
  const a = 10n * E15 - 10n;
  await assert.rejects(s.out(s.me, a), open);                        // from the note of 10 alone
  const held = s.W.waiting.splice(0);
  s.W.fee = E15;
  const h = await s.out(s.me, a);
  s.W.waiting.push(...held);
  assert.deepEqual(s.W.mine(), [null], 'the first cannot land any more');
  assert.equal(M.lastPress(h), '');
  assert.deepEqual(s.paid(), [1, a]);

  const t = await scene([10n, 10n, 10n, 10n]), b = 20n * E15 - 10n;
  t.W.fee = 10n;
  t.W.relay = ['lost:', 'never', 'never', 'ok'];
  await assert.rejects(t.out(t.me, b), open);                        // from two notes of 10
  const first = t.W.waiting.splice(0), steps = [];
  t.W.fee = E15;
  await t.out(t.me, b, { onStep: (x) => steps.push(x) });
  assert.ok(steps.includes('combining notes first'));
  t.W.waiting.push(...first);
  assert.deepEqual(t.W.mine(), [null], 'the merge took a note of the first, so that one cannot land');
  assert.deepEqual(t.paid(), [1, b]);
});

test('the open payment lands while the next press is at work: it is found, and nothing else is paid', async () => {
  const s = await scene();
  s.W.relay = ['lost:', 'never', 'never', 'ok'];
  await assert.rejects(s.send(), open);
  let done = false;
  const h = await s.send(s.reload(), 10n * E15, { onStep: (x) => { if (/^proving/.test(x) && !done) { done = true; s.W.mine(); } } });
  assert.ok(done && M.lastPress(h), 'the press before paid it');
  assert.deepEqual(await s.got(), ONE);
});

test('notes that another payment has taken since: the open one cannot go out any more, and the press pays', async () => {
  const s = await scene();
  s.W.relay = ['never', 'never', 'never', 'ok'];
  await assert.rejects(s.out(), open);
  await s.me.withdraw({ to: '0x' + '77'.repeat(20), amount: 12n * E15, via: 'relay' });      // takes the same note
  const h = await s.out();
  assert.equal(M.lastPress(h), '');
  assert.deepEqual(s.paid(), ONE);
});

test('rebuilt from a node that is behind, the wallet has not read the note of the open payment: that one is not taken for gone, and nothing else is paid', async () => {
  const s = await scene([60n, 50n]);
  s.W.relay = ['lost:', 'never', 'never', 'ok'];
  await assert.rejects(s.out(), open);                               // from the note of 50, made in block 2
  s.W.head = 1;
  await s.me.rescan();
  assert.equal(s.me.summary().notes, 1, 'the other note would cover it');
  await assert.rejects(s.out(), (e) => e.said && e.again && /^Could not check whether this payment went out already\. Nothing more was sent/.test(e.message));
  s.W.head = Infinity;
  s.W.mine();
  assert.ok(M.lastPress(await s.out()));
  assert.deepEqual(s.paid(), ONE);
});

test('a payment that makes a call (a one-time address) pressed again is the first one, with the address that one paid', async () => {
  const s = await scene();
  const meta = 'st:eth:0x' + [3, 5].map((b) => Buffer.from(keysOf(b).V.toRawBytes(true)).toString('hex')).join('');
  const go = (w) => w.withdrawStealth({ to: meta, amount: 10n * E15, once: true });
  s.W.relay = ['lost:', 'never', 'never', 'ok'];
  await assert.rejects(go(s.me), open);
  const escrow = s.W.waiting[0].tx.recipient;
  s.W.mine();
  const w = s.reload();
  assert.ok(w.unanswered('stealth', meta, 10n * E15));
  const r = await go(w);
  assert.ok(M.lastPress(r.hash));
  assert.match(r.to, /^0x[0-9a-fA-F]{40}$/);
  assert.deepEqual(s.W.paid.map((p) => p.to), [lc(escrow)], 'one escrow was paid');
  assert.ok(r.kept && r.announce.ephemeralPublicKey, 'what announces it again is the first one’s');
});

test('without `once` a second call is a second payment, and its own lost answer is still found', async () => {
  const s = await scene();
  s.W.relay = ['lost', 'ok'];
  assert.match(await s.out(s.me, 10n * E15, { once: false }), HASH);
  await s.out(s.me, 10n * E15, { once: false });
  assert.deepEqual(s.paid(), TWO);
  s.W.relay = ['lost:', 'never', 'never', 'ok'];
  await assert.rejects(s.out(s.me, 10n * E15, { once: false }), (e) => e.maybeSent === true && /may still have sent your payment\. Check Activity/.test(e.message));
  assert.ok(!s.store.mem.has(`tacit-evm-pool-open-v1:1:${lc(POOL)}:${s.me.address}`), 'nothing is kept of it');
});

test('the record is ciphertext, and a browser that keeps nothing still knows the payment for the visit', async () => {
  const s = await scene();
  s.W.relay = ['lost:', 'never', 'never', 'ok'];
  await assert.rejects(s.out(), open);
  const text = s.store.mem.get(`tacit-evm-pool-open-v1:1:${lc(POOL)}:${s.me.address}`);
  assert.ok(text.startsWith('enc1:') && !text.includes(PAYEE.slice(2, 12)));
  const t = await scene();
  t.store.set = () => { throw new Error('full'); };
  t.W.relay = ['lost:', 'never', 'never', 'ok'];
  await assert.rejects(t.out(), open);
  t.W.mine();
  assert.ok(M.lastPress(await t.out()));
  assert.deepEqual(t.paid(), ONE);
});
