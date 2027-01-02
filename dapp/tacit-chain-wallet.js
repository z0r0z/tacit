
import { sha256, concatBytes } from './vendor/tacit-deps.min.js';
import { makeBtcPoolZk, assetField, bodyHash as zkBodyHash, ZK_N_IN, ZK_N_OUT, L_BJJ } from './btc-pool-zk.js';
import { memoKeys, sealMemo, openMemo, memoHash, MEMO_LEN } from './tacit-chain-memo.js';
import { lockOp } from './tacit-chain-lock.js';

export { assetField };
const te = new TextEncoder();
const OP_HOP = 1;
// at 200 notes a page, the fewest a leader gives, this many pages is four million notes: far past any chain this wallet reads
const SCAN_PAGES_MAX = 20000;
const SCAN_PAGE = 500, SCAN_AHEAD = 6;      // notes asked for in one page, and the pages asked for side by side
const SCAN_HELD = 12;                       // pages read and not yet opened, at the most
const SPENT_PAGE = 1000, SPENT_AHEAD = 8;
const AGAIN_MS = 500;
const OP_MIGRATE = 3;
const OP_POOL = 4;

export const EXIT_FEE_BPS = 10n;
export const MIN_POOL_FEE = 200_000n;
export const lockFee = (value) => { const f = ceilDiv(BigInt(value) * EXIT_FEE_BPS, 10_000n); return f > 0n ? f : 1n; };
export const lockAllowed = (value, rate) => { const [p, s] = rateOf(rate); return BigInt(value) > lockFee(value) && lockFee(value) * p >= MIN_POOL_FEE * s; };
export const VIRTUAL = 100_000_000n;
const rateOf = ({ pool, shares }) => [BigInt(pool) + VIRTUAL, BigInt(shares) + VIRTUAL];
const ceilDiv = (a, b) => (a + b - 1n) / b;
export const worthOf = (shares, rate) => { const [p, s] = rateOf(rate); return BigInt(shares) * p / s; };
export function shieldMargin(rate) {
  const [p] = rateOf(rate);
  const m = ceilDiv(5n * MIN_POOL_FEE * 10_000n, p);
  return m < 2n ? 2n : m > 200n ? 200n : m;
}
export function sharesFor(amount, rate, marginBps = null) {
  if (marginBps == null) marginBps = shieldMargin(rate);
  const [p, s] = rateOf(rate);
  return BigInt(amount) * s * (10_000n - BigInt(marginBps)) / (p * 10_000n);
}
export function pays(amount, shares, rate) {
  const [p, s] = rateOf(rate);
  const worth = BigInt(shares) * p;
  let fee = worth / 10_000n * EXIT_FEE_BPS + ceilDiv(worth % 10_000n * EXIT_FEE_BPS, 10_000n);
  if (fee < MIN_POOL_FEE * s) fee = MIN_POOL_FEE * s;
  return worth >= fee && BigInt(amount) * s <= worth - fee;
}
export function sharesToPay(amount, rate) {
  const [p, s] = rateOf(rate);
  let n = ceilDiv(BigInt(amount) * s * 10_000n, p * (10_000n - EXIT_FEE_BPS));
  const floor = ceilDiv((BigInt(amount) + MIN_POOL_FEE) * s, p);
  if (n < floor) n = floor;
  while (!pays(amount, n, rate)) n += 1n;
  return n;
}
export function poolShare(rate) {
  const [p, s] = rateOf(rate);
  return ceilDiv(MIN_POOL_FEE * s, p);
}
export const poolOp = () => Uint8Array.of(OP_POOL);

// A governance vote's body: what the owners of the notes a vote proof spends sign (the proof's public body hash). The proof is never landed: the
// block program rebuilds a landed spend's body from its own data, 'tacit-block-body-v1' or 'tacit-block-op-body-v1' first, and this one starts
// with another domain, so no vote proof can be taken as a spend. `id` is the proposal's id (32 bytes, hex), `issued` unix seconds (a later ballot
// from the same notes replaces an earlier one only if its time is later), `exitShares` the shares the proof's exit opens to. The API builds the
// same bytes (worker/src/gov-chain.js); tests/gov-chain-parity.test.mjs compares them.
export const VOTE_BODY_DOMAIN = new TextEncoder().encode('tacit-gov-chain-vote-v1');
export function voteBodyBytes({ chain, id, choice, issued, exitShares }, domain = VOTE_BODY_DOMAIN) {
  const c = Number(choice);
  if (!Number.isInteger(c) || c < 0 || c > 255) throw new Error('tacit-chain-wallet: a choice is 0 to 255');
  const t = BigInt(issued), e = BigInt(exitShares);
  if (t <= 0n || t >= 1n << 64n || e <= 0n || e >= 1n << 64n) throw new Error('tacit-chain-wallet: a vote body needs a time and shares that fit 64 bits');
  const hexB = (h, n, what) => {
    const x = String(h).replace(/^0x/, '').toLowerCase();
    if (!/^[0-9a-f]*$/.test(x) || x.length !== 2 * n) throw new Error(`tacit-chain-wallet: ${what} is not ${n} bytes`);
    return Uint8Array.from(x.match(/../g) || [], (b) => parseInt(b, 16));
  };
  const out = new Uint8Array(domain.length + 32 + 32 + 1 + 8 + 8);
  let at = 0;
  const put = (b) => { out.set(b, at); at += b.length; };
  if (chain instanceof Uint8Array && chain.length !== 32) throw new Error('tacit-chain-wallet: chain is not 32 bytes');
  put(domain); put(chain instanceof Uint8Array ? chain : hexB(chain, 32, 'chain'));
  put(hexB(id, 32, 'proposal id')); put(Uint8Array.of(c));
  const be8 = (v) => { const o = new Uint8Array(8); let x = v; for (let i = 7; i >= 0; i--) { o[i] = Number(x & 0xffn); x >>= 8n; } return o; };
  put(be8(t)); put(be8(e));
  return out;
}
// The body of a proof that counts toward opening a proposal: the same layout under its own domain, so it is neither a vote nor a spend. `id` is
// what the opening is bound to (dapp/govern/message.js proposeBindId), the choice byte is 0. worker/src/gov-chain.js govChainProposeBodyBytes.
export const PROPOSE_BODY_DOMAIN = new TextEncoder().encode('tacit-gov-chain-propose-v1');
export const proposeBodyBytes = ({ chain, id, issued, exitShares }) => voteBodyBytes({ chain, id, choice: 0, issued, exitShares }, PROPOSE_BODY_DOMAIN);
// The fewest shares worth at least `tierUnits` (TAC units, 1e-8) at the rate: what a vote proof's exit must open to for its tier.
export const needShares = (tierUnits, rate) => { const [p, s] = rateOf(rate); return ceilDiv(BigInt(tierUnits) * s, p); };
const hx = (b) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
// hex digit by character code; 255 for anything else
const NIB = new Uint8Array(128).fill(255); for (let i = 0; i < 16; i++) { NIB[i.toString(16).charCodeAt(0)] = i; NIB[i.toString(16).toUpperCase().charCodeAt(0)] = i; }
// A page of the chain's note list is 200 memos and a first scan reads all of them: cut with a pattern and parsed pair by pair, they were three seconds of a page's thread (2027-01-01). Text that is not
// plain hex is read as it always was.
const unhex = (h) => {
  const s = String(h), from = s.startsWith('0x') ? 2 : 0, o = new Uint8Array((s.length - from) >> 1);
  for (let i = 0, at = from; i < o.length; i++, at += 2) {
    const a = NIB[s.charCodeAt(at)], b = NIB[s.charCodeAt(at + 1)];
    if (!(a < 16 && b < 16)) return Uint8Array.from(s.replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));
    o[i] = a << 4 | b;
  }
  return o;
};
const bytes = (h, n, what) => {
  const b = h instanceof Uint8Array ? h : unhex(h);
  if (n != null && b.length !== n) throw new Error(`tacit-chain-wallet: ${what} is not ${n} bytes`);
  return b;
};
const be = (v, n) => { let x = BigInt(v); const o = new Uint8Array(n); for (let i = n - 1; i >= 0; i--) { o[i] = Number(x & 0xffn); x >>= 8n; } return o; };
const fromBe = (b) => b.reduce((a, x) => (a << 8n) | BigInt(x), 0n);
const randomBytes = (n) => { const o = new Uint8Array(n); globalThis.crypto.getRandomValues(o); return o; };
const randomBlinding = () => { for (;;) { const r = fromBe(randomBytes(32)) % L_BJJ; if (r > 0n && r < (1n << 250n)) return r; } };
const ZERO32 = new Uint8Array(32);

const BODY_DOMAIN = te.encode('tacit-block-body-v1');
const OP_BODY_DOMAIN = te.encode('tacit-block-op-body-v1');

export function bodyBytes(chain, outs, memoHashes, exitTo, amounts, salt) {
  return concatBytes(BODY_DOMAIN, bytes(chain, 32, 'chain'), ...outs.map((o) => be(o, 32)), ...memoHashes, bytes(exitTo, 20, 'exit address'), amountsBytes(amounts), bytes(salt, 32, 'salt'));
}

const amountsBytes = ([dep, exit]) => concatBytes(be(dep ?? 0n, 8), be(exit ?? 0n, 8));

export function opBodyBytes(chain, outs, memoHashes, opBytes, amounts, salt) {
  return concatBytes(OP_BODY_DOMAIN, bytes(chain, 32, 'chain'), ...outs.map((o) => be(o, 32)), ...memoHashes, opBytes, amountsBytes(amounts), bytes(salt, 32, 'salt'));
}

const opening = (o) => (o ? concatBytes(Uint8Array.of(1), be(o.v, 8), be(o.r, 32), be(o.amount ?? 0n, 8)) : Uint8Array.of(0));

export function spendData({ memoHashes, exitTo, salt, dep, exit, opBytes }) {
  return concatBytes(...memoHashes, bytes(exitTo, 20, 'exit address'), salt, opening(dep), opening(exit), ...(opBytes ? [Uint8Array.of(1), opBytes] : []));
}

export const hopOp = (commit) => concatBytes(Uint8Array.of(OP_HOP), bytes(commit, 32, 'commit'));

export const migrateOp = (to, note) => {
  const t = bytes(to, 20, 'successor');
  if (t.every((x) => x === 0)) throw new Error('tacit-chain-wallet: a successor address');
  return concatBytes(Uint8Array.of(OP_MIGRATE), t, bytes(note, 32, 'note'));
};
export const migrationItem = (to, note, value) => sha256(concatBytes(te.encode('tacit-block-migrate-v1'), bytes(to, 20, 'successor'), bytes(note, 32, 'note'), be(value, 8)));

// `openMany` (optional): opens a page of memos off the page's thread (confidential-chain-memo-workers.js): (memos, secret) -> one entry per memo, null where it is not
// the key's, { value, s } where it is, undefined where it could not say (that one is opened here). Without it, or when it fails, every memo is opened here, as it always was.
export function makeChainWallet({ poseidon, prover, chain, asset, network = 'mainnet', openMany = null }) {
  const Z = makeBtcPoolZk({ poseidon });
  const assetF = BigInt(asset);
  const chainB = bytes(chain, 32, 'chain');

  const treeLeaves = [];
  let built = null;
  // Both lists only grow, or start over: how often each was cut and how long it is tells whether it is the one that was kept last.
  let leafCuts = 0, nfCuts = 0;
  const cutLeaves = (n = 0) => { treeLeaves.length = n; built = null; leafCuts++; };
  const cutNullifiers = () => { nfList.length = 0; nfSet.clear(); nfCuts++; };
  const listsAt = () => ({ leaves: `${leafCuts}:${treeLeaves.length}`, spent: `${nfCuts}:${nfList.length}` });
  const leavesKept = () => treeLeaves.map((x) => x.toString(16).padStart(64, '0')).join('');
  const leavesKeep = (str) => {
    if (typeof str !== 'string' || str.length % 64 !== 0 || !/^[0-9a-f]*$/.test(str)) return false;
    cutLeaves();
    for (let i = 0; i < str.length; i += 64) treeLeaves.push(BigInt('0x' + str.slice(i, i + 64)));
    return true;
  };
  const nfList = [], nfSet = new Set();
  let nfRoute = true;
  const nullifiersKept = () => nfList.map((h) => h.slice(2)).join('');
  const nullifiersKeep = (str) => {
    if (typeof str !== 'string' || str.length % 64 !== 0 || !/^[0-9a-f]*$/.test(str)) return false;
    cutNullifiers();
    for (let i = 0; i < str.length; i += 64) { const h = '0x' + str.slice(i, i + 64); nfList.push(h); nfSet.add(h); }
    return true;
  };
  // One read of the list at a time: each goes on from where the list kept here ends.
  let nfRun = Promise.resolve();
  const syncNullifiers = (leader) => (nfRun = nfRun.catch(() => {}).then(() => readNullifiers(leader)));
  async function readNullifiers(leader) {
    if (typeof leader.nullifiers !== 'function' || !nfRoute) return null;
    const pageAt = async (at) => {
      const r = await leader.nullifiers(at, SPENT_PAGE);
      if (!r || r.ok === false) { if (r && r.status === 404) nfRoute = false; return null; }
      const total = Number(r.total), list = Array.isArray(r.nullifiers) ? r.nullifiers : null;
      return Number.isInteger(total) && total >= 0 && list ? { total, list } : null;
    };
    const take = (list) => {
      for (const h of list) {
        const x = String(h).toLowerCase();
        if (!/^0x[0-9a-f]{64}$/.test(x)) return false;
        nfList.push(x); nfSet.add(x);
      }
      return true;
    };
    for (let guard = 0; guard < 1000; guard++) {
      const p = await pageAt(nfList.length);
      if (!p) return null;
      if (p.total < nfList.length) { cutNullifiers(); continue; }
      if (!take(p.list)) return null;
      if (nfList.length >= p.total || !p.list.length) return nfSet;
      // The pages after the first side by side, and taken in their order. One that is shorter than the first, or could not be read, ends the row: the next round asks from where the list stands.
      const size = p.list.length, from = nfList.length;
      if (size < 200) continue;
      const row = await Promise.all(Array.from({ length: Math.min(SPENT_AHEAD, Math.ceil((p.total - from) / size)) }, (_, i) => pageAt(from + i * size).catch(() => null)));
      for (const [i, q] of row.entries()) {
        if (!q || q.total < nfList.length || nfList.length !== from + i * size) break;
        if (!take(q.list)) return null;
      }
      if (row.at(-1) && nfList.length >= row.at(-1).total) return nfSet;
    }
    return null;
  }
  async function noteTree(leader) {
    if (typeof leader.state !== 'function' || typeof leader.notes !== 'function') return null;
    const st = await leader.state();
    const total = Number(st?.leaves), want = BigInt(st?.noteRoot ?? -1);
    if (!Number.isInteger(total) || total < 0) throw new Error('tacit-chain-wallet: the leader did not say how many notes the chain holds');
    const grow = async () => {
      while (treeLeaves.length < total) {
        const page = await leader.notes(treeLeaves.length, 500);
        if (!page?.leaves?.length) break;
        for (const l of page.leaves) treeLeaves.push(BigInt(l));
        built = null;
      }
      if (treeLeaves.length > total) cutLeaves(total);
    };
    const tree = () => (built && built.n === treeLeaves.length ? built.tree : (built = { n: treeLeaves.length, tree: Z.tree(treeLeaves) }).tree);
    if (treeLeaves.length > total) cutLeaves();
    await grow();
    let t = treeLeaves.length === total ? tree() : null;
    if (!t || t.root !== want) {
      cutLeaves();
      await grow();
      t = treeLeaves.length === total ? tree() : null;
      if (!t || t.root !== want) throw new Error('tacit-chain-wallet: the notes the leader serves do not make the root it reports');
    }
    return t;
  }

  // The tree of the chain's first `count` notes (the leaves are append-only, so that is the tree as it stood when it had that many), built from the
  // leader's notes and kept only if its root is `root`, the one the chain itself gave for that point. Leaves kept from before are tried first; if
  // they do not make the root they are dropped and read again once.
  async function snapshotTree(leader, count, root) {
    const want = BigInt(root);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('tacit-chain-wallet: a note count');
    for (let attempt = 0; attempt < 2; attempt++) {
      while (treeLeaves.length < count) {
        const page = await leader.notes(treeLeaves.length, 500);
        if (!page?.leaves?.length) break;
        for (const l of page.leaves) treeLeaves.push(BigInt(l));
        built = null;
      }
      if (treeLeaves.length >= count) {
        const t = Z.tree(treeLeaves.slice(0, count));
        if (t.root === want) return t;
      }
      cutLeaves();
    }
    throw new Error('tacit-chain-wallet: the notes the leader serves do not make the chain’s root at the snapshot');
  }
  // The leader's nullifiers, in the order they entered the chain: the first `n` are the ones spent by the point where the chain had n. Null until
  // that many are known.
  const nullifierPrefix = (n) => (Number.isSafeInteger(n) && n >= 0 && nfList.length >= n ? new Set(nfList.slice(0, n)) : null);

  function keys(seed) {
    const zk = Z.walletKeys(seed, network);
    return { seed, zk, memo: memoKeys(seed) };
  }

  function address(k) {
    return { A: k.zk.A, N: k.zk.N, scanPub: k.memo.address.scanPub, kemPub: k.memo.address.kemPub };
  }

  const ADDRESS_LEN = 128 + 33 + 1184;
  const addressBytes = (a) => concatBytes(be(a.A[0], 32), be(a.A[1], 32), be(a.N[0], 32), be(a.N[1], 32), a.scanPub, a.kemPub);
  const chainAddressHash = (a) => sha256(concatBytes(te.encode('tacit-chain-address-v1'), addressBytes(a)));
  async function resolve(hash, leader) {
    const h = bytes(hash, 32, 'chain address hash');
    const full = await leader.address(hx(h));
    if (!full) throw new Error('tacit-chain-wallet: no leader knows this chain address yet');
    const a = decodeAddress('tc1' + String(full).replace(/^0x/, ''));
    if (hx(chainAddressHash(a)) !== hx(h)) throw new Error('tacit-chain-wallet: the directory answered with another address');
    return a;
  }
  const publish = (k, leader) => leader.publish(hx(addressBytes(address(k))));
  function encodeAddress(a) {
    return 'tc1' + hx(addressBytes(a)).slice(2);
  }
  function decodeAddress(s) {
    if (!String(s).startsWith('tc1')) throw new Error('tacit-chain-wallet: not a tacit chain address');
    const b = bytes('0x' + s.slice(3), ADDRESS_LEN, 'address');
    return { A: [fromBe(b.subarray(0, 32)), fromBe(b.subarray(32, 64))], N: [fromBe(b.subarray(64, 96)), fromBe(b.subarray(96, 128))], scanPub: b.slice(128, 161), kemPub: b.slice(161) };
  }

  function makeNote(to, value) {
    const { memo, s } = sealMemo({ scanPub: to.scanPub, kemPub: to.kemPub }, value);
    const { npk, rho } = Z.outputKeys(to.A, to.N, s);
    return { v: BigInt(value), npk, rho, memo, s, leaf: Z.leafOf(assetF, value, npk, rho) };
  }

  async function spend(k, { inputs = [], outputs = [], dep = null, exit = null, leader, pad = 2, opMemo = null, onProgress } = {}) {
    if (inputs.length > ZK_N_IN) throw new Error('tacit-chain-wallet: at most two inputs');
    const me = address(k);
    const total = inputs.reduce((t, n) => t + BigInt(n.value), 0n) + BigInt(dep?.v ?? 0);
    const spent = outputs.reduce((t, o) => t + BigInt(o.value), 0n) + BigInt(exit?.v ?? 0);
    if (spent > total) throw new Error('tacit-chain-wallet: more out than in');
    const outs = outputs.map((o) => ({ ...makeNote(o.to, o.value), self: false }));
    if (total > spent) outs.push({ ...makeNote(me, total - spent), self: true });
    while (outs.length < pad) outs.push({ ...makeNote(me, 0n), self: true });
    if (outs.length > ZK_N_OUT) throw new Error('tacit-chain-wallet: at most three output notes');

    const slots = [...outs, ...Array(ZK_N_OUT - outs.length).fill(null)];
    const memoHashes = slots.map((o) => (o ? memoHash(o.memo) : ZERO32));
    const outLeaves = slots.map((o) => (o ? o.leaf : 0n));
    const salt = randomBytes(32);

    const isOp = exit && exit.op;
    const exitTo = isOp || !exit ? new Uint8Array(20) : bytes(exit.to, 20, 'exit address');
    const amounts = [BigInt(dep?.amount ?? 0n), BigInt(exit?.amount ?? 0n)];
    const body = isOp ? opBodyBytes(chainB, outLeaves, memoHashes, exit.op, amounts, salt) : bodyBytes(chainB, outLeaves, memoHashes, exitTo, amounts, salt);
    const bh = zkBodyHash(body);

    let root = 0n;
    const witnessIn = [];
    const tree = inputs.length ? await noteTree(leader) : null;
    for (const n of inputs) {
      let path;
      if (tree) {
        if (treeLeaves[n.index] !== BigInt(n.leaf)) throw new Error('tacit-chain-wallet: a note is not where the chain\'s tree holds it');
        root = tree.root; path = tree.path(n.index);
      } else {
        const got = await leader.path(n.index);
        root = BigInt(got.root); path = got.path;
      }
      // (a note may name its own keys, n.k: each input is proven and signed under its own, so a note held under older keys can be spent beside
      // the wallet's, its change going to the wallet's address)
      const own = Z.ownedKeys((n.k || k).zk, n.s);
      if (Z.leafOf(assetF, n.value, own.npk, own.rho) !== BigInt(n.leaf)) throw new Error('tacit-chain-wallet: a note is not this wallet\'s');
      witnessIn.push({ v: BigInt(n.value), rho: own.rho, nk: own.nk, Ak: own.Ak, index: BigInt(n.index), path: path.map(BigInt), sig: Z.sign(own.sk, bh) });
    }
    while (witnessIn.length < ZK_N_IN) witnessIn.push(null);

    const depO = dep ? { v: BigInt(dep.v), r: randomBlinding(), amount: BigInt(dep.amount) } : null;
    const exitO = exit ? { v: BigInt(exit.v), r: randomBlinding(), amount: BigInt(exit.amount ?? 0n) } : null;
    const w = Z.buildWitness({ root, bodyHash: bh, assetF, inputs: witnessIn, outputs: slots.map((o) => (o ? { v: o.v, npk: o.npk, rho: o.rho } : null)), exit: exitO && { v: exitO.v, r: exitO.r }, dep: depO && { v: depO.v, r: depO.r } });
    const proved = await prover.prove(w.input, { onProgress });
    const signals = proved.publicSignals.map(BigInt);
    const publics = concatBytes(...signals.map((x) => be(x, 32)));
    const data = spendData({ memoHashes, exitTo, salt, dep: depO, exit: exitO, opBytes: isOp ? exit.op : null });
    const memos = slots.filter(Boolean).map((o) => hx(o.memo));
    const submission = { publics: hx(publics), proof: hx(proved.wire), data: hx(data), memos, opMemos: opMemo ? [hx(opMemo)] : [] };
    const created = outs.map((o, j) => ({ slot: j, value: o.v, self: o.self, s: o.s, leaf: o.leaf }));
    const deposit = depO ? { shares: depO.v, amount: depO.amount, cx: hx(be(signals[10], 32)), cy: hx(be(signals[11], 32)), body: hx(be(signals[1], 32)) } : null;
    return { submission, deposit, created, publics: signals, nullifiers: signals.slice(3, 5).filter((x) => x !== 0n).map((x) => hx(be(x, 32))) };
  }

  // A governance vote proof: a spend that is never landed. It proves, under the snapshot's note root, that notes this wallet owns are worth at least
  // `exitShares`, by opening an exit of that many shares; the rest comes back as a change note that no one is ever given (random keys, never
  // published). Its body hash is the vote's (voteBodyBytes), so the owners sign for this proposal and choice only, and the chain's own body check
  // refuses it as a spend. `tree` is snapshotTree's; `inputs` one or two notes { index, value, s, leaf, k? } read from the chain.
  async function voteSpend(k, { inputs = [], tree, root, exitShares, body, onProgress } = {}) {
    if (!inputs.length || inputs.length > ZK_N_IN) throw new Error('tacit-chain-wallet: a vote proof takes one or two notes');
    if (new Set(inputs.map((n) => n.index)).size !== inputs.length) throw new Error('tacit-chain-wallet: one note twice');
    const exitV = BigInt(exitShares);
    if (exitV <= 0n) throw new Error('tacit-chain-wallet: a vote proof needs shares to open');
    const total = inputs.reduce((t, n) => t + BigInt(n.value), 0n);
    if (total < exitV) throw new Error('tacit-chain-wallet: these notes hold less than that tier');
    const rootF = BigInt(root);
    if (!tree || tree.root !== rootF) throw new Error('tacit-chain-wallet: the tree is not the snapshot’s');
    const bh = zkBodyHash(body);
    const witnessIn = inputs.map((n) => {
      const path = tree.path(n.index);
      const own = Z.ownedKeys((n.k || k).zk, n.s);
      if (Z.leafOf(assetF, n.value, own.npk, own.rho) !== BigInt(n.leaf)) throw new Error('tacit-chain-wallet: a note is not this wallet\'s');
      if (Z.rootFromPath(BigInt(n.leaf), n.index, path) !== rootF) throw new Error('tacit-chain-wallet: a note is not where the snapshot\'s tree holds it');
      return { v: BigInt(n.value), rho: own.rho, nk: own.nk, Ak: own.Ak, index: BigInt(n.index), path, sig: Z.sign(own.sk, bh) };
    });
    while (witnessIn.length < ZK_N_IN) witnessIn.push(null);
    const change = total - exitV;
    const rnd = () => fromBe(randomBytes(31));
    const outputs = [change > 0n ? { v: change, npk: rnd(), rho: rnd() } : null, null, null];
    const exitO = { v: exitV, r: randomBlinding() };
    const w = Z.buildWitness({ root: rootF, bodyHash: bh, assetF, inputs: witnessIn, outputs, exit: exitO, dep: null });
    const proved = await prover.prove(w.input, { onProgress });
    const signals = proved.publicSignals.map(BigInt);
    return {
      proof: hx(proved.wire),
      publics: signals.map((x) => x.toString()),
      exit: { v: exitV.toString(), r: exitO.r.toString() },
      nullifiers: signals.slice(3, 5).filter((x) => x !== 0n).map((x) => hx(be(x, 32))),
    };
  }

  async function scan(k, leader, o = {}) {
    const run = { over: false };      // (a read that stopped, for an error too, asks for no more pages)
    try { return await scanPages(k, leader, run, o); } finally { run.over = true; }
  }
  async function scanPages(k, leader, run, { from = 0, known = [], keep = true, onPage = null }) {
    const mine = [...known];
    const record = keep && typeof leader.state === 'function';
    let next = from, rounds = 0;
    // The list is long and each page is a round trip: after the first, SCAN_AHEAD pages are on their way at a time, the next one asked for as one lands. (Not as one is opened: the first waits for
    // its workers to start, and nothing was asked for meanwhile.) No more than SCAN_HELD wait to be opened. Each is given to the workers as it lands, so they have the next one before this
    // thread is done with the one before.
    const ahead = new Map();
    let reading = 0, size = 0, asked = 0, total = 0, tail = null;
    // one page of thirty that fails does not fail them all: it is asked for once more
    const askPage = async (at) => {
      for (let last = false; ; last = true) {
        try {
          const page = await leader.notes(at, SCAN_PAGE);
          if (page?.ok !== false) return page;
          if (last || run.over) throw new Error(`tacit-chain-wallet: the chain's notes could not be read just now (${page.status})`);
        } catch (e) { if (last || run.over) throw e; }
        await new Promise((ok) => setTimeout(ok, AGAIN_MS));
      }
    };
    const landed = (page) => {
      if (Number.isSafeInteger(page?.total)) total = page.total;
      // The spent list is read to its end once the last page of notes is in (so no note is told of whose spend came before it), while the pages in hand are still being opened.
      if (record && page?.next >= page?.total) tail ||= syncNullifiers(leader).catch(() => null);
      askAhead();
    };
    const askAhead = () => {
      while (!run.over && size && reading < SCAN_AHEAD && asked < total && asked < next + size * SCAN_HELD) { const at = asked; asked += size; pageAt(at); }
    };
    const openPage = async (page) => {
      const memos = page.leaves.map((_, i) => bytes(page.memos[i], MEMO_LEN, 'memo'));
      let said = null;
      if (openMany && memos.length) { try { said = await openMany(memos, k.memo.secret); } catch { said = null; } }
      return { memos, said };
    };
    const pageAt = (at) => {
      let p = ahead.get(at);
      if (!p) {
        reading++;
        const read = askPage(at).then((page) => { reading--; landed(page); return page; }, (e) => { reading--; run.over = true; throw e; });
        ahead.set(at, (p = { read, opened: read.then(openPage) }));
        p.opened.catch(() => {});
      }
      return p;
    };
    for (;;) {
      // The pages come from a leader (any seat holder names the endpoint a visitor is sent to): one that never ends, or whose `next` does not move on, is not read for ever.
      if (++rounds > SCAN_PAGES_MAX) throw new Error('the leader\'s note list does not end');
      const at = pageAt(next), page = await at.read;
      ahead.delete(next);
      const got = page.leaves.length;      // (a leader may give fewer than it is asked for: the pages ahead are then asked for where its own will begin)
      if (got >= 200 && page.next === next + got && got !== size) { size = got; asked = page.next; }
      askAhead();
      // (on a long read the spent list, many pages too, is read beside the notes; what is added to it meanwhile is read once the last page is in, `landed`. One page of notes: it is read once, after it)
      if (record && rounds === 1 && page.next < page.total) syncNullifiers(leader).catch(() => {});
      if (record && treeLeaves.length === next && page.leaves.length) { for (const leaf of page.leaves) treeLeaves.push(BigInt(leaf)); built = null; }
      const { memos, said } = await at.opened;
      page.leaves.forEach((leaf, i) => {
        const opened = said && said[i] !== undefined ? said[i] : openMemo(memos[i], k.memo.secret);
        if (!opened) return;
        const own = Z.ownedKeys(k.zk, opened.s);
        const mineLeaf = Z.leafOf(assetF, opened.value, own.npk, own.rho);
        if (mineLeaf !== BigInt(leaf) || opened.value === 0n) return;
        if (!mine.some((n) => n.index === next + i)) mine.push({ index: next + i, value: opened.value, s: opened.s, leaf: mineLeaf });
      });
      if (page.next >= page.total || page.leaves.length === 0) { next = page.total; break; }
      if (!(page.next > next)) throw new Error('the leader\'s note pages do not move on');
      next = page.next;
      if (onPage) try { onPage({ next, mine, pages: rounds }); } catch { }
    }
    const notes = [];
    const spent = [];
    // A leader's spends are read as its whole list: a note's own nullifier is never asked about on its own, which would tell the leader every note
    // a wallet holds. A list that could not be read leaves the scan to be tried again. (A caller's own leader with no `state` answers `spent` itself.)
    const spentSet = record ? (await tail) || (await syncNullifiers(leader).catch(() => null)) : null;
    if (record && !spentSet) throw new Error('tacit-chain-wallet: the chain\'s spent list could not be read just now');
    for (const n of mine) {
      const own = Z.ownedKeys(k.zk, n.s);
      const nf = Z.nullifier(own.nk, n.leaf, n.index), nfHex = hx(be(nf, 32));
      const isSpent = spentSet ? spentSet.has(nfHex.toLowerCase()) : await leader.spent(nfHex);
      (isSpent ? spent : notes).push({ ...n, nullifier: nfHex });
    }
    return { notes, spent, next };
  }

  return { keys, address, encodeAddress, decodeAddress, chainAddressHash, resolve, publish, spend, scan, makeNote, leavesKept, leavesKeep, nullifiersKept, nullifiersKeep, listsAt, syncNullifiers, nullifierPrefix, snapshotTree, voteSpend, Z };
}

export { sha256, lockOp };
