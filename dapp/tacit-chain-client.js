import { sha256, keccak_256, hmac, concatBytes, secp } from './vendor/tacit-deps.min.js';
import { poseidon2, poseidon3, poseidon4, poseidon5 } from './vendor/tacit-poseidon.min.js';
import { makeChainWallet, hopOp, poolOp, worthOf, sharesFor, sharesToPay, poolShare, VIRTUAL, voteBodyBytes, proposeBodyBytes, needShares } from './tacit-chain-wallet.js';
import { makeChainMemoWorkers } from './confidential-chain-memo-workers.js';
import { chainSeed, rootSeed, keptRoot, keepRoot } from './tacit-chain-lane.js';
import { stealthExitFor, resolveTarget } from './stealth-withdraw.js';

export const UNIT = 10n ** 10n;
const te = new TextEncoder();
const POSEIDON = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5 };
const poseidon = (xs) => POSEIDON[xs.length](xs);
const hx = (b) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const strip = (h) => String(h).replace(/^0x/, '').toLowerCase();
const sel = (sig) => hx(keccak_256(te.encode(sig)).slice(0, 4)).slice(2);
const hexBytes = (h) => Uint8Array.from(strip(h).match(/../g) || [], (x) => parseInt(x, 16));
const big = (h) => BigInt('0x' + (strip(h) || '0'));
const ZERO_LEAF = '0x' + '0'.repeat(64);
const PUBLICS_LEN = 12 * 32, PROOF_LEN = 2080, HINTS_LEN = 20 * 64, MEMO_LEN = 1152;
const KEEP_MS = 30 * 864e5;
const SHIELD_AHEAD_MS = 3 * 60e3;

export const keyMessage = (key, address) => sha256(concatBytes(te.encode('tacit-chain-key-v1'), key, address));
// A dated record (the leader keeps a key's newest, so one the key signed before cannot be posted again over it): ‖ at as 8 bytes big-endian
const be8 = (n) => { const o = new Uint8Array(8); new DataView(o.buffer).setBigUint64(0, BigInt(n)); return o; };
export const keyMessageDated = (key, address, at) => sha256(concatBytes(te.encode('tacit-chain-key-v2'), key, address, be8(at)));

export { chainSeed };

/// The balance tiers a governance vote proves (worker GOV_TIERS), in TAC units (1e-8).
export const GOV_TIERS = [1n, 10n, 100n, 1000n, 10000n, 100000n].map((t) => t * 10n ** 8n);
export const GOV_MAX_PROOFS = 4, GOV_PROOF_NOTES = 2;
export const GOV_BALLOT_MS = 8 * 60e3;
const tierAt = (shares, rate, cap) => {
  const w = worthOf(shares, rate);
  let t = null;
  for (const x of GOV_TIERS) if (x <= w && (cap == null || x <= cap)) t = x;
  return t;
};
/// How a ballot spends a holder's notes: `values` are the notes' shares, rate the snapshot's { pool, shares }. Each proof takes the largest note left, and
/// the next one only if that raises its tier; a further proof is made only if it adds at least `minGainPct` percent of what the ballot has so far (a
/// proof takes tens of seconds). With `maxTier` there is one proof, the best pair, at most at that tier. → { proofs: [{ tier, shares, idx: [index into
/// `values`] }], weight } (weight: the sum of the tiers, what the ballot counts for).
export function planBallot(values, rate, { maxTier = null, maxProofs = GOV_MAX_PROOFS, minGainPct = 10n } = {}) {
  const vs = values.map(BigInt);
  const order = vs.map((_, i) => i).sort((a, b) => (vs[b] > vs[a] ? 1 : vs[b] < vs[a] ? -1 : a - b));
  const proofs = [];
  let weight = 0n, at = 0;
  while (at < order.length && proofs.length < maxProofs) {
    const a = order[at], b = order[at + 1];
    const one = tierAt(vs[a], rate, maxTier);
    const two = b === undefined ? null : tierAt(vs[a] + vs[b], rate, maxTier);
    const take = two != null && (one == null || two > one) ? { tier: two, idx: [a, b] } : one != null ? { tier: one, idx: [a] } : null;
    if (!take) break;
    if (proofs.length && take.tier * 100n < weight * BigInt(minGainPct)) break;
    proofs.push({ ...take, shares: needShares(take.tier, rate) });
    weight += take.tier;
    at += take.idx.length;
    if (maxTier != null) break;
  }
  return { proofs, weight };
}

export function sharesWorth(units, rate) {
  let n = sharesFor(units, rate, 0n);
  while (worthOf(n, rate) < BigInt(units)) n += 1n;
  return n;
}

/// The most one spend of `kind` ('pay', or an exit: 'withdraw', 'hop') can carry out of notes worth `top` shares, after the leader's fee (`feeSh`
/// shares) and, for a payment, the pool's share.
export function reachOf(kind, top, rate, feeSh) {
  const avail = BigInt(top) - BigInt(feeSh) - (kind === 'pay' ? poolShare(rate) : 0n);
  if (avail <= 0n) return 0n;
  if (kind === 'pay') return worthOf(avail, rate);
  let lo = 0n, hi = worthOf(avail, rate);
  while (lo < hi) { const mid = (lo + hi + 1n) / 2n; if (sharesToPay(mid, rate) <= avail) lo = mid; else hi = mid - 1n; }
  return lo;
}

/// A spend proves two notes at most, so more than the two largest hold is sent by first merging notes: the two largest into one, again, each merge a
/// payment to oneself that costs the leader's fee and the pool's share. A merge helps only while the next note is worth more than that cost. How many
/// merges one send of `units` takes (`values`: the notes' shares): 0 when the two largest already carry it, null when no number of merges does.
export function mergeSteps(kind, values, units, rate, feeSh) {
  const cost = BigInt(feeSh) + poolShare(rate), u = BigInt(units);
  let vs = values.map(BigInt).sort((a, b) => (b > a ? 1 : -1)), steps = 0;
  for (;;) {
    const top = (vs[0] ?? 0n) + (vs[1] ?? 0n);
    if (reachOf(kind, top, rate, feeSh) >= u) return steps;
    if (vs.length < 3 || vs[2] <= cost) return null;
    vs = [top - cost, ...vs.slice(2)].sort((a, b) => (b > a ? 1 : -1));
    steps++;
  }
}

/// The most one send of `kind` can carry out of notes worth `values` once they are merged as far as that pays: the largest notes whose worth is more
/// than a merge costs, less those merges' fees, and the send's own.
export function mostOf(kind, values, rate, feeSh) {
  const vs = values.map(BigInt).sort((a, b) => (b > a ? 1 : -1)), cost = BigInt(feeSh) + poolShare(rate);
  let top = (vs[0] ?? 0n) + (vs[1] ?? 0n);
  for (let i = 2; i < vs.length && vs[i] > cost; i++) top += vs[i] - cost;
  return reachOf(kind, top, rate, feeSh);
}

/// Whether a deposit's `amount` no longer buys its `shares` at `rate` (the contract's `_stale`): every later block prices at that rate or a higher one,
/// so no block can take the deposit in (a posted spend is passed over too) and the contract sends it back at once instead of after RECLAIM_AFTER.
export const depositStale = (d, rate) => BigInt(d.amount) * (BigInt(rate.shares) + VIRTUAL) < BigInt(d.shares) * (BigInt(rate.pool) + VIRTUAL);

export function forcedBytes(submission, hints) {
  const publics = hexBytes(submission.publics), proof = hexBytes(submission.proof), data = hexBytes(submission.data), h = hints instanceof Uint8Array ? hints : hexBytes(hints);
  if (publics.length !== PUBLICS_LEN || proof.length !== PROOF_LEN || h.length !== HINTS_LEN) throw new Error('tacit chain: not a spend that can be posted');
  const memos = (submission.memos || []).map(hexBytes);
  const slots = [0, 1, 2].map((i) => {
    if (publics.subarray(32 * (5 + i), 32 * (6 + i)).every((x) => x === 0)) return new Uint8Array(MEMO_LEN);
    const m = memos.shift();
    if (!m || m.length !== MEMO_LEN) throw new Error('tacit chain: a memo for each new note');
    return m;
  });
  return concatBytes(publics, proof, h, ...slots, data.subarray(96), ...(submission.opMemos || []).map(hexBytes));
}

export function leaderTerms(f) {
  const n = (v) => (/^\d+$/.test(String(v ?? '')) ? BigInt(v) : 0n);
  // stealthExits / pqExits: the quote says this leader announces the exits it pays to one-time addresses (ERC-5564 scheme 1, ERC-8441 scheme 3); one that does not say so is taken not to
  return { fee: n(f?.fee), shieldCap: null, sweepFee: n(f?.sweepFee), announceFee: n(f?.announceFee), announcePqFee: n(f?.announcePqFee), stealthExits: f?.stealthExits === true, pqExits: f?.stealthExits === true && f?.pqExits === true };      // no cap on a shield: the contract has none, and the page sets none
}

/// The least a shield can carry, in chain units, for `shield` to take it: it refuses an amount whose shares do not exceed the leader's fee's, so the
/// chain's own fee (`feeUnits`) and a hair over it (the shield's margin and the rounding of shares) is the floor. What a shield below it would be told
/// is "too little to cover the leader's fee": the receive side and a sender both want the number before that.
export function minShieldUnits(feeUnits, rate) {
  const fee = BigInt(feeUnits), feeSh = fee > 0n ? sharesWorth(fee, rate) : 0n, ok = (u) => sharesFor(u, rate) > feeSh;
  let lo = fee, hi = fee * 2n + 16n;
  while (!ok(hi)) hi *= 2n;
  while (lo < hi) { const mid = (lo + hi) / 2n; if (ok(mid)) hi = mid; else lo = mid + 1n; }
  return lo;
}

export const FEE_CEILING = 2n * 10n ** 8n;
export const SWEEP_FEE_CEILING = 2n * FEE_CEILING * 10n ** 10n;

export async function chooseLeader({ cfg, route = null, fetchImpl = (...a) => globalThis.fetch(...a), memo = new Map(), valid = () => true, routeMs = 4000 }) {
  let t = { base: cfg.leader, until: Infinity };
  let timer;
  try { if (route) t = (await Promise.race([route.target(), new Promise((ok) => { timer = setTimeout(() => ok(null), routeMs); })])) || t; } catch { } finally { clearTimeout(timer); }
  const ask = async (base) => {
    try { const r = await fetchImpl(base + '/fee', { signal: AbortSignal.timeout(10e3) }); return r.ok ? await r.json() : null; } catch { return null; }
  };
  if (t.base !== cfg.leader) {
    let hit = memo.get(t.base);
    if (!hit || Date.now() - hit.at > 5e3) { hit = { at: Date.now(), f: await ask(t.base) }; memo.set(t.base, hit); }
    const terms = hit.f ? leaderTerms(hit.f) : null;
    if (terms && terms.fee <= FEE_CEILING && terms.announceFee <= FEE_CEILING && terms.announcePqFee <= FEE_CEILING && terms.sweepFee <= SWEEP_FEE_CEILING && valid(hit.f)) return { base: t.base, until: t.until, f: hit.f };
  }
  return { base: cfg.leader, until: Infinity, f: await ask(cfg.leader) };
}

// The Ethereum transaction that landed a Tacit block: TacitBlocks emits Landed(height indexed, ...), so the block's own height finds it.
// Best effort and quick (a node that refuses the range, or a tx not yet indexed, gives null and never an error): the page links it when there is one.
const LANDED_TOPIC = hx(keccak_256(te.encode('Landed(uint256,bytes32,bytes32,address)')));
export async function landedTxOf({ cfg, rpcCall }, height) {
  if (!Number.isSafeInteger(height) || height < 0) return null;
  try {
    const head = Number(BigInt(await rpcCall('eth_blockNumber', [])));
    for (const span of [300, 9000]) {
      const logs = await rpcCall('eth_getLogs', [{ address: cfg.blocks, topics: [LANDED_TOPIC, '0x' + word(height)], fromBlock: '0x' + Math.max(0, head - span).toString(16), toBlock: 'latest' }]);
      const hash = Array.isArray(logs) && logs.length ? logs[logs.length - 1]?.transactionHash : null;
      if (/^0x[0-9a-fA-F]{64}$/.test(hash || '')) return hash;
    }
  } catch { /* the Landed line just goes without a link */ }
  return null;
}

// The Ethereum transaction that paid an exit out: the leader's withdraw(to) moves the TAC from TacitBlocks to the recipient, so it is the
// first TAC Transfer(TacitBlocks -> to) at or after the landing block. Null until it is there (the page asks again); never throws.
const TAC_TOKEN = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', TRANSFER_TOPIC = hx(keccak_256(te.encode('Transfer(address,address,uint256)')));
export async function paidOutTxOf({ cfg, rpcCall }, to, landingTx) {
  try {
    if (!/^0x[0-9a-fA-F]{40}$/.test(to || '') || !/^0x[0-9a-fA-F]{64}$/.test(landingTx || '')) return null;
    const rc = await rpcCall('eth_getTransactionReceipt', [landingTx]);
    const from = rc?.blockNumber ? Number(BigInt(rc.blockNumber)) : null;
    if (from == null) return null;
    const pad = (a) => '0x' + String(a).replace(/^0x/, '').toLowerCase().padStart(64, '0');
    const logs = await rpcCall('eth_getLogs', [{ address: TAC_TOKEN, topics: [TRANSFER_TOPIC, pad(cfg.blocks), pad(to)], fromBlock: '0x' + from.toString(16), toBlock: 'latest' }]);
    const hash = Array.isArray(logs) && logs.length ? logs[0]?.transactionHash : null;
    return /^0x[0-9a-fA-F]{64}$/.test(hash || '') ? hash : null;
  } catch { return null; }
}

export async function chainStatus({ cfg, rpcCall, fetchImpl = (...a) => globalThis.fetch(...a), timeoutMs = 10e3 }) {
  if (!cfg) throw new Error('tacit chain: not deployed');
  const read = async (sig) => big(await rpcCall('eth_call', [{ to: cfg.blocks, data: '0x' + sel(sig) }, 'latest']));
  const terms = (async () => {
    try {
      const r = await fetchImpl(cfg.leader + '/fee', { signal: AbortSignal.timeout(timeoutMs) });
      return r.ok ? leaderTerms(await r.json()) : null;
    } catch { return null; }
  })();
  const [height, lastLanded, pool, shares, leader] = await Promise.all([read('height()'), read('lastLanded()'), read('pool()'), read('shares()'), terms]);
  return { height: Number(height), lastLanded: Number(lastLanded), pool, shares, leader };
}

/// What a chain's contract answers for its own name and for TAC's asset, by the contract's address. Both are constants in its code (no proxy), so a page need not ask; any other contract is asked.
export const KNOWN_CHAINS = {
  '0x00000000000a9147ffd8d41d152d730ca5f84e6c': { chain: '9f37b5d63a21e8f8d4fb57cfee82681877fd344b61a5bedf6c5f19d1fb396f9d', asset: '18449ee50d1514fd1f8124bacf8e4ac738d73a44ea66508422a3fca21b276a11' },
};

// opens the chain's memos in workers when the page has them (the wallet opens them itself otherwise); one set of workers for the page
const sharedMemoWorkers = makeChainMemoWorkers();

// root: the key's PQ ID root (32 bytes, tacit-chain-lane.js rootSeed), or null for none; left out, the one this device keeps for the key is used.
export function makeChainClient({ cfg, rpcCall, priv, system, root = undefined, route = null, routeMs = 4000, storage = globalThis.localStorage, fetchImpl = (...a) => globalThis.fetch(...a), memoWorkers = sharedMemoWorkers }) {
  if (!cfg) throw new Error('tacit chain: not deployed');
  const call = async (sig, args = '') => strip(await rpcCall('eth_call', [{ to: cfg.blocks, data: '0x' + sel(sig) + args }, 'latest']));
  const api = async (method, path, body, base = cfg.leader) => {
    // (the header only with a body: on a read it made the browser ask leave first, a round trip for every page of notes)
    const r = await fetchImpl(base + path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(method === 'GET' ? 30e3 : 90e3) });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, ...j };
  };
  const leader = {
    path: (i) => api('GET', `/path/${i}`),
    state: () => api('GET', '/state'),
    notes: (from, limit) => api('GET', `/notes?from=${from}&limit=${limit}`),
    nullifiers: (from, limit) => api('GET', `/nullifiers?from=${from}&limit=${limit}`),
    spent: async (nf) => (await api('GET', `/spent/${nf}`)).spent,
    address: async (h) => {
      const r = await api('GET', `/address/${h}`);
      if (!r.ok && r.status !== 404) throw new Error(`the leader did not say which address that is (${r.status})`);      // (not the same as having none)
      return r.address;
    },
    // (signed both ways: the dated signature orders the key's records, and the undated one is what clients from before it check; dated after the
    // key's record now, so one made in the same second, or on a device whose clock is behind, still comes after it)
    publish: async (a) => {
      const key = secp.getPublicKey(priv, true), ab = hexBytes(a), now = Math.floor(Date.now() / 1000);
      const cur = await api('GET', `/address/key/${hx(key).slice(2)}`).catch(() => null);
      const at = Math.max(now, Math.min(Number.isSafeInteger(cur?.at) ? cur.at + 1 : 0, now + 86_000));
      const sig = (await secp.signAsync(keyMessage(key, ab), priv)).toCompactRawBytes(), sig2 = (await secp.signAsync(keyMessageDated(key, ab, at), priv)).toCompactRawBytes();
      const r = await api('POST', '/address', { address: a, key: hx(key), sig: hx(sig), at, sig2: hx(sig2) });
      if (!r.ok) throw new Error(r.error || `the leader did not take the address (${r.status})`);
      return r.hash;
    },
  };
  // The chain address a key's own record names, checked against the key, or null when the leader has none for it (or one that does not check out).
  // A record that could not be read throws, so it is never taken for none. A key's record is its latest chain address (its PQ ID's, once it
  // has one), so a Tacit address stays the same while the keys behind it change. A dated record's date is checked too.
  async function keyRecord(k) {
    const r = await api('GET', `/address/key/${strip(k)}`);
    if (!r.ok && r.status !== 404) throw new Error(`The Tacit chain did not say which address this wallet is paid at (${r.status}). Try again in a moment.`);
    if (!r.ok || !r.address || !r.sig) return null;
    let good = false;
    try {
      const kb = hexBytes(k), ab = hexBytes(r.address);
      good = secp.verify(hexBytes(r.sig), keyMessage(kb, ab), kb)
        && (r.sig2 == null || (Number.isSafeInteger(r.at) && r.at > 0 && secp.verify(hexBytes(r.sig2), keyMessageDated(kb, ab, r.at), kb)));
    } catch { }
    return good ? 'tc1' + strip(r.address) : null;
  }
  // A payer asks for the key's record first (it is signed by the key the Tacit address carries), and the address's chain lane is the fallback.
  async function recipientOf(lanes) {
    const off = (cause) => Object.assign(new Error('The Tacit chain did not answer about that address. Try again in a moment.'), { unread: true, cause });
    await ready().catch((e) => { throw off(e); });
    const keys = [lanes?.evm?.ownerPub, lanes?.btc?.spendPub].filter(Boolean).map(hx);
    let unread = false;
    for (const k of [...new Set(keys)]) {
      const a = await keyRecord(k).catch(() => { unread = true; return null; });
      if (a) { try { return w.decodeAddress(a); } catch { } }
    }
    if (lanes?.chain?.hash) return w.resolve(lanes.chain.hash, leader).catch((e) => { throw unread || !/no leader knows/.test(e?.message) ? off(e) : e; });
    if (unread) throw off();
    throw new Error('tacit chain: this Tacit address has not opened the Tacit chain yet');
  }
  let w = null, prover = null, assetHex = null, chainHex = null, rootNow = root;
  // me: the keys new notes go to. old: the keys from before the PQ ID (made from the Tacit key), still read and spent; null with no PQ ID.
  // Each is { k, lane, st: { next, notes } }. elsewhere: the key's record names a PQ ID this device does not hold. conflict: this device holds a
  // PQ ID and the key's record names another one.
  let me = null, old = null, elsewhere = false, conflict = false;
  const sets = () => (old ? [me, old] : [me]);
  const allNotes = () => sets().flatMap((K) => K.st.notes);
  const keyset = (k) => ({ k, lane: hx(w.chainAddressHash(w.address(k))).slice(2, 18), st: { next: 0, notes: [], spent: [], hist: false } });
  // (the keys from before a PQ ID name the spends and hops kept here, so those stay where they were)
  const lane = () => (old || me).lane;
  const notesKey = (K) => `tacit-chain-notes-v1:${cfg.blocks.toLowerCase()}:${K.lane}`;
  const leavesKey = () => `tacit-chain-leaves-v1:${cfg.blocks.toLowerCase()}`;
  const nullifiersKey = () => `tacit-chain-nullifiers-v1:${cfg.blocks.toLowerCase()}`;
  // (the two lists are a megabyte and a half: written when they changed, not on every look)
  let leavesAt = -1, spentAt = -1;
  const keepLeaves = () => { const at = w.listsAt().leaves; if (at !== leavesAt) try { storage?.setItem(leavesKey(), w.leavesKept()); leavesAt = at; } catch {} };
  const keepSpent = () => { const at = w.listsAt().spent; if (at !== spentAt) try { storage?.setItem(nullifiersKey(), w.nullifiersKept()); spentAt = at; } catch {} };
  const save = () => {
    // (spent notes are kept too, for the notes a governance vote counts as they stood at a proposal's snapshot; `hist`: the notes were read from the
    // first one on, so none that was spent has been missed)
    const rec = (n) => ({ ...n, value: String(n.value), leaf: String(n.leaf) });
    for (const K of sets()) { try { storage?.setItem(notesKey(K), JSON.stringify({ next: K.st.next, hist: !!K.st.hist, notes: K.st.notes.map(rec), spent: (K.st.spent || []).map(rec) })); } catch {} }
    keepLeaves();
    keepSpent();
  };
  const loadSet = (K) => {
    try {
      const j = JSON.parse(storage?.getItem(notesKey(K)) || 'null');
      if (j) { K.st.notes = j.notes.map((n) => ({ ...n, value: BigInt(n.value), leaf: BigInt(n.leaf) })); K.st.next = j.next; K.st.spent = (j.spent || []).map((n) => ({ ...n, value: BigInt(n.value), leaf: BigInt(n.leaf) })); K.st.hist = !!j.hist; }
    } catch {}
  };
  const load = () => {
    for (const K of sets()) loadSet(K);
    try { w.leavesKeep(storage?.getItem(leavesKey()) || ''); } catch {}
    try { w.nullifiersKeep(storage?.getItem(nullifiersKey()) || ''); } catch {}
    ({ leaves: leavesAt, spent: spentAt } = w.listsAt());
  };
  const proverP = () => (prover ||= Promise.resolve(system()).then((s) => ({ prove: (input, o) => s.prove(input, o) })));

  async function ready() {
    if (w) return;
    const known = KNOWN_CHAINS[cfg.blocks.toLowerCase()];
    const [chain, asset] = known ? [known.chain, known.asset] : await Promise.all([call('CHAIN()'), call('TAC_ASSET()')]);
    if (w) return;      // (another call was asking too)
    chainHex = '0x' + chain;
    w = makeChainWallet({ poseidon, prover: { prove: async (i, o) => (await proverP()).prove(i, o) }, chain: '0x' + chain, asset: BigInt('0x' + asset), openMany: memoWorkers });
    const before = keyset(w.keys(chainSeed(priv)));
    if (rootNow === undefined) rootNow = keptRoot(priv, storage)?.root ?? null;
    if (rootNow) { me = keyset(w.keys(rootSeed(rootNow))); old = before; } else me = before;
    assetHex = asset.padStart(64, '0');
    load();
  }

  // A long first read is kept as it goes, so a page left half way through does not start it again. This record is only where the next read takes up from
  // and what it had found by then: no balance is told from it (the notes found are not yet checked for being spent, which the finished read does).
  const partKey = (K) => `${notesKey(K)}:part`;
  const partRead = (K) => {
    try {
      const j = JSON.parse(storage?.getItem(partKey(K)) || 'null');
      if (j && j.start === K.st.next && Number.isSafeInteger(j.next) && j.next > j.start) return { next: j.next, found: j.found.map((n) => ({ index: n.index, value: BigInt(n.value), s: n.s, leaf: BigInt(n.leaf) })) };
    } catch { }
    return null;
  };
  const partKeep = (K, next, found) => {
    try {
      storage?.setItem(partKey(K), JSON.stringify({ start: K.st.next, next, found: found.map((n) => ({ index: n.index, value: String(n.value), s: hx(n.s), leaf: String(n.leaf) })) }));
    } catch { }
    keepLeaves();
  };
  async function scan() {
    await ready();
    // What a share is worth is asked for as the last page comes in: the page wants the balance's worth next, and need not wait again for it.
    const page = async (from, limit) => { const r = await leader.notes(from, limit); if (r?.next >= r?.total) rateNear().catch(() => {}); return r; };
    // Two sets of keys that start at the same note are looked for side by side, and each page is asked for once: the second to want it takes what the first asked for.
    const asked = new Map();
    const shared = (from, limit) => {
      const k = `${from}:${limit}`;
      let p = asked.get(k);
      if (p) { asked.delete(k); return p; }
      const gone = () => { if (asked.get(k) === p) asked.delete(k); };      // (one that failed is asked for again, by either)
      asked.set(k, (p = page(from, limit)));
      p.then((r) => { if (r?.ok === false) gone(); }, gone);
      return p;
    };
    const look = async ({ K, part, start }, notes) => {
      const had = K.st.notes.map((n) => ({ ...n, s: hexBytes(n.s) }));
      const have = new Set(had.map((n) => n.index));
      const known = part ? [...had, ...part.found.filter((n) => !have.has(n.index)).map((n) => ({ ...n, s: hexBytes(n.s) }))] : had;
      const r = await w.scan(K.k, { ...leader, notes }, { from: start, known, onPage: ({ next, mine, pages }) => { if (pages % 4 === 0) partKeep(K, next, mine); } });
      const from = K.st.next, stored = (n) => ({ index: n.index, value: n.value, s: hx(n.s), leaf: n.leaf, nullifier: n.nullifier });
      K.st.next = Math.max(K.st.next, r.next);
      K.st.notes = r.notes.map(stored);
      // a note found spent moves to the spent list (by its leaf); a scan from the first note has seen them all
      const gone = new Map((K.st.spent || []).map((n) => [leafKey(n.leaf), n]));
      for (const n of r.spent) gone.set(leafKey(n.leaf), stored(n));
      K.st.spent = [...gone.values()];
      if (from === 0) K.st.hist = true;
    };
    const todo = sets().map((K) => { const part = partRead(K); return { K, part, start: part ? part.next : K.st.next }; });
    if (todo.length > 1 && todo.every((t) => t.start === todo[0].start)) {
      const bad = (await Promise.allSettled(todo.map((t) => look(t, shared)))).find((x) => x.status === 'rejected');
      if (bad) throw bad.reason;
    } else for (const t of todo) await look(t, page);
    save();
    for (const K of sets()) try { storage?.removeItem?.(partKey(K)); } catch { }
    return balance();
  }
  const myKey = () => hx(secp.getPublicKey(priv, true));
  // The key's record names the PQ ID's address once it has one; keys without it (a device that does not hold the root) must not replace it, and a
  // device holding another root does not replace it either. Published only once the record is read (a read that fails throws, to be tried again).
  async function publishMine() {
    await ready();
    const a = await keyRecord(myKey()), mine = w.encodeAddress(w.address(me.k));
    if (a && a !== mine && !(old && a === w.encodeAddress(w.address(old.k)))) {
      if (old) conflict = true; else elsewhere = true;
      return null;
    }
    return w.publish(me.k, leader);
  }
  const held = () => kept().filter((e) => e.queued && !e.refused && (e.nullifiers || []).length);
  const taken = () => new Set(held().flatMap((e) => e.nullifiers.map(strip)));
  const leafKey = (l) => BigInt(l).toString(16).padStart(64, '0');
  const settling = () => { const have = new Set(allNotes().map((n) => leafKey(n.leaf))); return held().flatMap((e) => e.own || []).filter((o) => !have.has(leafKey(o.leaf))).reduce((t, o) => t + BigInt(o.value), 0n); };
  const balance = () => { const t = taken(); return allNotes().filter((n) => !t.has(strip(n.nullifier))).reduce((a, n) => a + BigInt(n.value), 0n) + settling(); };
  // What a share is worth: each call asks the chain. A payment or a quote reads its own.
  let near = null;
  function rate() {
    const n = near = { at: Date.now(), p: Promise.all([call('pool()'), call('shares()')]).then(([pool, shares]) => ({ pool: big(pool), shares: big(shares) })) };
    n.p.catch(() => { if (near === n) near = null; });
    return n.p;
  }
  // What is only shown takes the rate last asked for if that was in the last few seconds (it moves by the block): one a payment read is what is shown next, so a balance is never older than a quote.
  const rateNear = () => (near && Date.now() - near.at <= 5e3 ? near.p : rate());
  // The leader asked for incoming payments, kept for a minute (or to the end of its slot) so the poll does not ask for its fee each time.
  let lastBase = null;
  async function incomingBase() {
    const now = Date.now();
    if (lastBase && now - lastBase.at < 60e3 && now < lastBase.until) return lastBase.base;
    const p = await pick().catch(() => null);
    lastBase = p ? { base: p.base, until: p.until ?? Infinity, at: now } : null;
    return p?.base ?? null;
  }
  // (the last list asked for stays at hand: a page that has just asked for the total reads the notes behind it from here, without asking the leader again)
  let incomingList = [];
  const listIncoming = async () => (incomingList = await incomingNotes());
  const INCOMING_MAX = 1000;
  async function incomingNotes() {
    await ready();
    const bases = [...new Set([cfg.leader, await incomingBase()].filter(Boolean))];
    const all = await Promise.all(bases.map((b) => api('GET', '/pending-notes', undefined, b).catch(() => null)));
    if (!all.some((x) => x?.ok)) throw new Error('tacit chain: the notes on their way could not be read');      // (an unread list is not an empty one)
    const rs = all.filter((x) => x?.ok && Array.isArray(x.leaves) && x.leaves.length && x.memos?.length === x.leaves.length);
    // Every leaf is trial-opened on every poll, and the endpoints are a leader's: one of them (the slot's names its own) can list as many as it likes. No more than INCOMING_MAX are opened.
    const seen = new Set(), r = { ok: true, leaves: [], memos: [] };
    for (const x of rs) x.leaves.forEach((l, i) => { const k = leafKey(l); if (!seen.has(k) && r.leaves.length < INCOMING_MAX) { seen.add(k); r.leaves.push(l); r.memos.push(x.memos[i]); } });
    if (!r.leaves.length) return [];
    const skip = new Set([...held().flatMap((e) => e.own || []).map((x) => leafKey(x.leaf)), ...allNotes().map((x) => leafKey(x.leaf))]);
    const page = { leaves: r.leaves, memos: r.memos, next: r.leaves.length, total: r.leaves.length };
    const got = [];
    for (const K of sets()) got.push(...(await w.scan(K.k, { notes: async () => page, spent: async () => false }, { from: 0, known: [], keep: false })).notes.filter((x) => !skip.has(leafKey(x.leaf))));
    if (!got.length) return [];
    const at = await rateNear();
    return got.map((x) => ({ key: leafKey(x.leaf), units: worthOf(BigInt(x.value), at) }));
  }
  // (a note under the keys from before the PQ ID names them, k, and is spent under them)
  const owned = () => { const t = taken(); return sets().flatMap((K) => K.st.notes.filter((n) => !t.has(strip(n.nullifier))).map((n) => ({ ...n, s: hexBytes(n.s), ...(K === old ? { k: old.k } : {}) }))); };
  const olderHeld = () => owned().filter((n) => n.k).reduce((a, n) => a + BigInt(n.value), 0n);

  async function feeAt(base = cfg.leader) {
    await ready();
    const f = await api('GET', '/fee', undefined, base);
    if (!f.ok) throw new Error('the Tacit chain’s leader did not answer');
    return termsOf(f);
  }
  const quoted = new Map();
  const termsOf = (f) => {
    const t = leaderTerms(f);
    if (t.fee === 0n) return { units: 0n, to: null, shieldCap: t.shieldCap, sweepFee: t.sweepFee, announceUnits: 0n, announcePqUnits: 0n, stealthExits: t.stealthExits, pqExits: t.pqExits };
    if (typeof f.address !== 'string') throw new Error('the leader asks a fee but names no address for it');
    return { units: t.fee, to: w.decodeAddress(f.address), shieldCap: t.shieldCap, sweepFee: t.sweepFee, announceUnits: t.announceFee, announcePqUnits: t.announcePqFee, stealthExits: t.stealthExits, pqExits: t.pqExits };
  };
  // `need(terms)`: a routed leader that does not meet it is passed over for the house leader (what the page asked first)
  async function pick(need = null) {
    await ready();
    const c = await chooseLeader({ cfg, route, routeMs, fetchImpl, memo: quoted, valid: (f) => { try { const t = termsOf(f); return !need || !!need(t); } catch { return false; } } });
    let t = null;
    try { t = c.f ? termsOf(c.f) : null; } catch { }
    return { ...(t || { units: 0n, to: null, shieldCap: null, sweepFee: 0n }), base: c.base, until: c.until };
  }
  const feeNow = () => pick();
  // A stealth exit needs a leader whose quote says it announces (stealthExits; pqExits for scheme 3): one that does not would pay the exit to a one-time
  // address the recipient is never told of. The page's switch reads the house leader's /state, but a spend can be routed to another leader, so the
  // leader the spend goes to is asked too: a routed one that does not announce is passed over, and when the house leader does not either, nothing is sent.
  const announces = (pq) => (t) => !!(pq ? t.pqExits : t.stealthExits);
  async function feeNowStealth(pq = false) {
    const f = await pick(announces(pq));
    if (!announces(pq)(f)) throw Object.assign(new Error(pq ? 'No leader is announcing post-quantum exits right now, so nothing was sent.' : 'No leader is announcing stealth exits right now, so nothing was sent: the recipient could not find the payment.'), { noAnnounce: true });
    return f;
  }
  const overCap = (cap) => {
    const whole = (cap / 10n ** 8n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','), frac = (cap % 10n ** 8n).toString().padStart(8, '0').replace(/0+$/, '');
    return Object.assign(new Error(`For now the Tacit chain takes up to ${whole}${frac ? '.' + frac : ''} TAC a shield.`), { overCap: true, cap });
  };
  const feeOut = (f, r) => (f.units > 0n ? [{ to: f.to, value: sharesWorth(f.units, r) }] : []);

  // Two notes at most. Notes under the keys from before the PQ ID go first, and one rides in a slot a spend leaves free (it proves two inputs either
  // way), its value coming back as change under the PQ ID: what the old keys hold moves over with the next spends, at no cost. A note rides only
  // when it is not one of the two largest left free, so a payment straight after this one can spend as much as it could without the ride.
  function inputs(need) {
    const ns = owned().sort((a, b) => (BigInt(b.value) > BigInt(a.value) ? 1 : -1));
    const cover = (xs) => {
      if (xs[0] && BigInt(xs[0].value) >= need) return [xs.filter((n) => BigInt(n.value) >= need).pop()];
      if (xs.length >= 2 && BigInt(xs[0].value) + BigInt(xs[1].value) >= need) return xs.slice(0, 2);
      return null;
    };
    const ins = cover(ns.filter((n) => n.k)) || cover(ns);
    if (ins) {
      const ride = ins.length === 1 && ns.filter((n) => n !== ins[0]).slice(2).reverse().find((n) => n.k);
      return ride ? [...ins, ride] : ins;
    }
    if (settling() > 0n && balance() >= need) throw Object.assign(new Error('your last payment is settling: this one can go once it lands, in about a minute'), { settling: true });
    throw new Error(balance() >= need ? 'that amount is more than your notes carry once they are merged, with the fees of merging: send a little less' : 'more than you hold on the tacit chain, with its fees');
  }

  const pkey = () => `tacit-chain-pending-v1:${cfg.blocks.toLowerCase()}:${lane()}`;
  const kept = () => { try { return JSON.parse(storage?.getItem(pkey()) || '[]'); } catch { return []; } };
  const keepAll = (list) => { try { if (list.length || !storage?.removeItem) storage?.setItem(pkey(), JSON.stringify(list)); else storage.removeItem(pkey()); } catch {} };
  const idOf = (submission) => strip(hx(sha256(concatBytes(hexBytes(submission.publics), hexBytes(submission.data)))));
  function remember(spent, meta) {
    const id = idOf(spent.submission);
    const list = kept().filter((e) => e.id !== id);
    const old = kept().find((e) => e.id === id);
    const leaves = [5, 6, 7].map((i) => '0x' + strip(spent.submission.publics).slice(64 * i, 64 * i + 64)).filter((l) => l !== ZERO_LEAF);
    for (const l of leaves) madeKeys.add(leafKey(l));
    const own = (spent.created || []).filter((c) => c.self && BigInt(c.value) > 0n).map((c) => ({ leaf: '0x' + BigInt(c.leaf).toString(16).padStart(64, '0'), value: String(c.value) }));
    const e = { ...old, ...meta, id, submission: spent.submission, nullifiers: spent.nullifiers || [], leaves, ...(own.length || !old?.own ? { own } : {}), at: old?.at ?? Date.now() };
    if (spent.deposit) e.deposit = { shares: String(spent.deposit.shares), amount: String(spent.deposit.amount), cx: spent.deposit.cx, cy: spent.deposit.cy, body: spent.deposit.body };
    list.push(e);
    keepAll(list);
    return e;
  }
  const forget = (id) => { const e = kept().find((x) => x.id === id); if (e) noteMade(e); keepAll(kept().filter((x) => x.id !== id)); };
  const mark = (id, meta) => keepAll(kept().map((e) => (e.id === id ? { ...e, ...meta } : e)));
  // Every leaf and nullifier is asked at once; a landed leaf counts first, and a probe that fails counts as not yet.
  async function settled(e) {
    const [ls, ns] = await Promise.all([
      Promise.all((e.leaves || []).map((l) => api('GET', `/leaf/${l}`).then((r) => !!r.ok, () => false))),
      Promise.all((e.nullifiers || []).map((nf) => leader.spent(nf).then((x) => !!x, () => false))),
    ]);
    return ls.includes(true) ? 'landed' : ns.includes(true) ? 'spent' : null;
  }
  const madeKeys = new Set();
  const noteMade = (e) => { for (const l of e.leaves || []) madeKeys.add(leafKey(l)); };
  const keptErr = (err, e) => Object.assign(err, { kept: e });

  async function submit(spent, extra = {}, { onStatus, timeoutMs = 30 * 60e3, slowMs = 10 * 60e3, kind = 'spend', units = null, meta = {}, base = cfg.leader } = {}) {
    const e = remember(spent, { kind, units: units == null ? null : String(units), extra, ...(base !== cfg.leader ? { lead: base } : { lead: null }), ...meta });
    let r;
    try { r = await api('POST', '/spend', { ...spent.submission, ...extra }, base); } catch { throw keptErr(new Error('the Tacit chain’s leader did not answer'), e); }
    if (!r.ok) {
      const refused = r.status >= 400 && r.status < 500 && r.status !== 429 && r.status !== 408;
      if (refused) mark(e.id, { refused: true });
      throw Object.assign(keptErr(new Error(r.error || `the leader refused the spend (${r.status})`), e), { refused });
    }
    mark(e.id, { queued: true, refused: false });
    onStatus?.({ id: r.id, status: 'queued', kept: e });
    const t0 = Date.now();
    let slow = false, looked = t0, height = null;
    for (;;) {
      const rc = await api('GET', `/receipt/${r.id}`, undefined, base).catch(() => null);
      if (rc?.ok && rc.status === 'landed') { height = Number.isSafeInteger(rc.height) ? rc.height : null; break; }
      if (rc?.ok && rc.status === 'refused') { mark(e.id, { refused: true }); throw Object.assign(keptErr(new Error(rc.error || 'the leader refused the spend'), e), { refused: true }); }
      if (rc && !rc.ok && rc.status === 404) {
        if (await settled(e).catch(() => null)) break;
        throw keptErr(new Error('the leader no longer has this spend'), e);
      }
      if (Date.now() - looked > 30e3) { looked = Date.now(); if (await settled(e).catch(() => null)) break; }
      if (!slow && Date.now() - t0 > slowMs) { slow = true; onStatus?.({ id: r.id, status: 'slow', kept: e }); }
      if (Date.now() - t0 > timeoutMs) throw keptErr(new Error('not landed yet: it stays with the leader, and lands when a block takes it'), e);
      await new Promise((ok) => setTimeout(ok, 4000));
    }
    await scan().catch(() => {});
    hopNote(e);
    forget(e.id);
    const gone = new Set((spent.nullifiers || []).map(strip));
    for (const K of sets()) K.st.notes = K.st.notes.filter((n) => !gone.has(strip(n.nullifier)));
    save();
    onStatus?.({ id: r.id, status: 'landed', height });
    return { id: r.id, height, tx: await landedTxOf({ cfg, rpcCall }, height) };
  }

  async function offer(spent, extra = {}, { kind = 'spend', units = null, meta = {}, base = cfg.leader } = {}) {
    const e = remember(spent, { kind, units: units == null ? null : String(units), extra, ...(base !== cfg.leader ? { lead: base } : { lead: null }), ...meta });
    let r;
    try { r = await api('POST', '/spend', { ...spent.submission, ...extra }, base); } catch { throw keptErr(new Error('the Tacit chain’s leader did not answer'), e); }
    if (!r.ok) throw keptErr(new Error(r.error || `the leader refused the spend (${r.status})`), e);
    return { id: r.id, kept: e };
  }

  const hkey = () => `tacit-chain-hops-v1:${cfg.blocks.toLowerCase()}:${lane()}`;
  const hopsKept = () => { try { return JSON.parse(storage?.getItem(hkey()) || '[]'); } catch { return []; } };
  const hopsKeep = (list) => { try { list.length ? storage?.setItem(hkey(), JSON.stringify(list)) : storage?.removeItem?.(hkey()); } catch {} };
  const hopNote = (e) => { if (e.kind === 'hop' && e.commit && e.units) hopsKeep([...hopsKept().filter((h) => strip(h.commit) !== strip(e.commit)), { units: String(e.units), commit: '0x' + strip(e.commit), at: Date.now() }]); };
  const hopsHeld = async (units, commit) => big(await call('hops(bytes32)', strip(hx(keccak_256(hexBytes(word(units) + strip(commit)))))));

  async function spend(opts) {
    await ready();
    const made = await w.spend(me.k, { ...opts, leader });
    save();
    return made;
  }
  const AHEAD_MS = 8 * 60e3;
  const MERGE_WIDE = 8;
  // Before a send the two largest notes cannot carry: merges them in rounds (the largest notes in pairs that share nothing, each pair a payment to
  // oneself, up to MERGE_WIDE handed to the leader together so one block can take them all; a round lands before the next starts) until they can,
  // so a balance spends whole whatever notes it is in. `o.onCombine({ step, steps })` before each round, then `o.onCombine({ done })`. Returns the merges made; a send that no merging would fit goes on to say so itself.
  async function combine(kind, units, o = {}) {
    await ready();
    const u = BigInt(units || 0n);
    let done = 0;
    for (;;) {
      const [r, f] = await Promise.all([rate(), feeNow()]);
      const feeSh = f.units > 0n ? sharesWorth(f.units, r) : 0n, need = mergeSteps(kind, owned().map((n) => BigInt(n.value)), u, r, feeSh);
      if (!need) { if (done) o.onCombine?.({ done }); return done; }
      if (settling() > 0n || held().length) throw Object.assign(new Error('your last payment is settling: this one can go once it lands, in about a minute'), { settling: true });
      if (done >= 64) throw new Error('your notes are too many to merge in one go: send a little less');
      o.onCombine?.({ step: done + 1, steps: done + need });
      const all = owned().sort((a, b) => (BigInt(b.value) > BigInt(a.value) ? 1 : -1)), pool = poolShare(r), out = feeOut(f, r);
      const wide = Math.max(1, Math.min(need, MERGE_WIDE, Math.floor(all.length / 2)));
      const landing = [], mine = [];
      let failed = null;
      for (let i = 0; i < wide; i++) {
        const ns = all.slice(2 * i, 2 * i + 2);
        // past the first pair, a note worth no more than a merge costs is left where it is
        if (i && BigInt(ns[1].value) <= pool + feeSh) break;
        const change = ns.reduce((t, n) => t + BigInt(n.value), 0n) - pool - feeSh;
        let queued;
        const handed = new Promise((ok) => { queued = ok; });
        try {
          const spent = await spend({ inputs: ns, outputs: out, exit: { v: pool, amount: 0n, op: poolOp() }, onProgress: o.onProgress });
          const p = submit(spent, {}, { kind: 'pay', units: worthOf(change, r), base: f.base, meta: { merge: true }, onStatus: (x) => { if (x.status === 'queued') queued(); } });
          p.catch(() => {});
          landing.push(p);
          mine.push(...(spent.created || []).filter((c) => c.self && BigInt(c.value) > 0n).map((c) => leafKey('0x' + BigInt(c.leaf).toString(16).padStart(64, '0'))));
          await Promise.race([handed, p]);
        } catch (e) { failed = e; break; }
      }
      // every merge handed over is waited for, so none is still in flight when the notes are counted again or an error is told
      const ended = await Promise.allSettled(landing);
      failed ||= ended.find((x) => x.status === 'rejected')?.reason;
      if (failed) throw failed;
      // the merged notes are read before the next round counts the notes
      for (let i = 0; i < 10; i++) { await scan().catch(() => {}); if (!mine.some((k) => !allNotes().some((n) => leafKey(n.leaf) === k))) break; await new Promise((ok) => setTimeout(ok, 1500)); }
      done += landing.length;
    }
  }
  async function preparePay(to, amount, o = {}) {
    await ready();
    const [r, f] = await Promise.all([rate(), feeNow()]);
    const shares = sharesWorth(amount, r), pool = poolShare(r), out = feeOut(f, r);
    const ins = inputs(shares + pool + (out[0]?.value ?? 0n));
    return { kind: 'pay', units: amount, at: Date.now(), base: f.base, until: f.until, spent: await spend({ inputs: ins, outputs: [{ to, value: shares }, ...out], exit: { v: pool, amount: 0n, op: poolOp() }, onProgress: o.onProgress }) };
  }
  // `o.stealth`: a scheme 1 meta-address (st:eth:0x… or 0x + 132 hex), or a scheme 3 one (ERC-8441, 1,250 bytes, stealth-pq.js). The exit then goes to a fresh one-time ERC-5564 address derived from it,
  // the spend carries the announcement's public half for the leader to emit (stealth-withdraw.js), and the wallet keeps the same fields so it
  // can be announced again by anyone. `to` is then only what the person typed, for the record.
  async function prepareWithdraw(to, amount, o = {}) {
    const st = o.stealth ? await stealthExitFor(o.stealth) : null;
    if (st) to = st.to;
    if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error('an Ethereum address');
    // a withdrawal to a Starfish beta deposit box this browser drew must fit under the beta's TAC cap (starfish/wallet/move-guard.js)
    if (storage?.getItem?.('tacit-starfish-boxes')) await (await import('./starfish/wallet/move-guard.js')).assertFitsBox(to, amount, (t, data) => rpcCall('eth_call', [{ to: t, data }, 'latest']), storage);
    await ready();
    const pqSt = !!st && (st.announce.scheme ?? 1) === 3;
    const [r, f] = await Promise.all([rate(), st ? feeNowStealth(pqSt) : feeNow()]);   // a stealth exit goes only to a leader that announces it
    // a stealth exit also pays for the announcement the leader sends (the quote's announceFee, announcePqFee for scheme 3)
    const extra = st ? (pqSt ? (f.announcePqUnits || 0n) : (f.announceUnits || 0n)) : 0n;
    const shares = sharesToPay(amount, r), out = feeOut(st && f.units > 0n ? { ...f, units: f.units + extra } : f, r);
    const meta = st ? { to, stealth: { scheme: st.announce.scheme ?? 1, meta: st.kept.meta, ephemeralPublicKey: st.announce.ephemeralPublicKey, viewTag: st.announce.viewTag } } : { to };
    return { kind: 'withdraw', units: amount, meta, ...(st ? { extra: { announce: st.announce } } : {}), at: Date.now(), base: f.base, until: f.until, spent: await spend({ inputs: inputs(shares + (out[0]?.value ?? 0n)), outputs: out, exit: { v: shares, amount: BigInt(amount), to }, onProgress: o.onProgress }) };
  }
  /// The withdraw form's input → a stealth withdrawal: a meta-address as given, or the one an 0x address registered (ERC-6538). With none
  /// registered it throws with `noMeta` set, so the page asks before an ordinary withdrawal.
  // `o.pq`: post-quantum exits (ERC-8441 scheme 3), off by default; the node takes them only when run with TACIT_PQ_EXITS=1.
  async function withdrawStealth(input, amount, o = {}) {
    const t = await resolveTarget(input, rpcCall, { pq: !!o.pq });
    if (!t.meta) throw Object.assign(new Error(t.scheme === 3 ? 'That address has no post-quantum one-time address registered (ERC-8441 scheme 3), so nothing was sent. Turn the post-quantum option off to pay its plain one-time address, or withdraw to it as usual.' : 'That address has no stealth meta-address registered (ERC-6538). Withdraw to it as usual, or ask for their st:eth: address.'), { noMeta: true });
    await feeNowStealth(t.scheme === 3);   // before any notes are combined: a leader that does not announce would have the recipient never find the payment
    await combine('withdraw', amount, o);
    return send(await prepareWithdraw(t.address || '0x' + '0'.repeat(40), amount, { ...o, stealth: t.meta }), o);
  }
  const fresh = (p) => !!p?.spent && Date.now() - p.at < AHEAD_MS && Date.now() < (p.until ?? Infinity) && (p.spent.nullifiers || []).every((nf) => owned().some((n) => strip(n.nullifier) === strip(nf)));
  const send = (p, o = {}) => submit(p.spent, p.extra || {}, { ...o, kind: p.kind, units: p.units, base: p.base || cfg.leader, ...(p.meta ? { meta: p.meta } : {}) });

  async function forcePayload(submission) {
    let last = new Error('no node could make the posting');
    for (const base of [cfg.leader, ...(cfg.nodes || [])].filter(Boolean)) {
      try {
        const r = await api('POST', '/forced', submission, base);
        if (!r.ok || typeof r.payload !== 'string') { last = new Error(r.error || `the node refused (${r.status})`); continue; }
        const p = hexBytes(r.payload), at = PUBLICS_LEN + PROOF_LEN;
        if (p.length < at + HINTS_LEN || hx(forcedBytes(submission, p.subarray(at, at + HINTS_LEN))) !== hx(p)) { last = new Error('a node answered with another spend'); continue; }
        return r.payload;
      } catch (err) { last = err; }
    }
    throw last;
  }
  const depWords = (d) => word(d.shares) + word(d.amount) + strip(d.cx) + strip(d.cy) + strip(d.body);

  // ── governance: a vote counts the notes as they stood at a proposal's snapshot ──
  // The snapshot is the API's (GET /governance/proposal/:id/chain): { eth_block, height, note_root, leaves, nullifiers, pool, shares, chain, asset }. It is
  // checked here against what this client reads from the chain itself (the chain's binding and asset), and the tree built for a proof must hash to its
  // note_root, which the API read from Ethereum.
  const hex64 = (h) => /^0x[0-9a-fA-F]{64}$/.test(String(h || ''));
  function checkSnapshot(snap) {
    const bad = (m) => Object.assign(new Error(`tacit chain: the snapshot ${m}`), { code: 'gov-snapshot' });
    if (!snap || !hex64(snap.note_root)) throw bad('has no note root');
    if (!Number.isSafeInteger(snap.leaves) || snap.leaves < 0 || !Number.isSafeInteger(snap.nullifiers) || snap.nullifiers < 0) throw bad('has no counts');
    let pool, shares;
    try { pool = BigInt(snap.pool); shares = BigInt(snap.shares); } catch { throw bad('has no share price'); }
    if (pool < 0n || shares < 0n) throw bad('has no share price');
    if (snap.chain != null && strip(snap.chain) !== strip(chainHex)) throw bad('is for another chain');
    if (snap.asset != null && BigInt(snap.asset) !== BigInt('0x' + assetHex)) throw bad('is for another asset');
    return { rate: { pool, shares }, leaves: snap.leaves };
  }
  // Every note the keys ever held, spent ones too: older notes are read once from the first, as a scan of a device that had only the unspent ones.
  async function history() {
    await ready();
    let fresh = false;
    for (const K of sets()) {
      if (K.st.hist) continue;
      const r = await w.scan(K.k, leader, { from: 0, known: [] });
      const stored = (n) => ({ index: n.index, value: n.value, s: hx(n.s), leaf: n.leaf, nullifier: n.nullifier });
      K.st.next = Math.max(K.st.next, r.next);
      K.st.notes = r.notes.map(stored);
      K.st.spent = r.spent.map(stored);
      K.st.hist = true; fresh = true;
    }
    if (fresh) save();
  }
  // The notes that count at the snapshot (made by then, not spent by then; one spent since still counts) and how a ballot would use them. `sync`: read
  // the leader's nullifiers again first; `rescan`: read the older history if this device lacks it (a pass over the whole chain's notes).
  async function govNotes(snap, { maxTier = null, sync = true, rescan = true } = {}) {
    await ready();
    const { rate: at, leaves } = checkSnapshot(snap);
    const needsRescan = sets().some((K) => !K.st.hist);
    if (needsRescan && rescan) await history();
    if (sync) await w.syncNullifiers(leader).catch(() => null);
    const before = w.nullifierPrefix(snap.nullifiers);
    if (!before) throw Object.assign(new Error('the Tacit chain’s leader has not read the chain up to this proposal’s snapshot yet'), { code: 'gov-leader-behind' });
    const seen = new Set(), notes = [];
    for (const K of sets()) {
      for (const n of [...K.st.notes, ...(K.st.spent || [])]) {
        const key = leafKey(n.leaf);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!(n.index < leaves) || BigInt(n.value) === 0n || before.has('0x' + strip(n.nullifier))) continue;
        notes.push({ index: n.index, value: BigInt(n.value), leaf: n.leaf, nullifier: strip(n.nullifier), s: hexBytes(n.s), ...(K === old ? { k: old.k } : {}) });
      }
    }
    notes.sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : a.index - b.index));
    const plan = planBallot(notes.map((n) => n.value), at, { maxTier });
    const used = new Set(plan.proofs.flatMap((p) => p.idx));
    const worth = (n) => worthOf(n.value, at);
    return { notes, at, plan, used, worth, needsRescan: needsRescan && !rescan };
  }
  // What a ballot would count for, without proving: { eligible, worthUnits, proofs: [{ tier, notes }], weight, usedNotes, leftUnits (what notes left out hold),
  // nullifiers (of every eligible note, for finding this holder's vote), needsRescan }. Holds no secret.
  async function govPlan({ snapshot, maxTier = null, sync = true, rescan = true } = {}) {
    const g = await govNotes(snapshot, { maxTier, sync, rescan });
    const worthUnits = g.notes.reduce((t, n) => t + g.worth(n), 0n);
    const left = g.notes.filter((_, i) => !g.used.has(i)).reduce((t, n) => t + g.worth(n), 0n);
    return {
      eligible: g.notes.length, worthUnits,
      proofs: g.plan.proofs.map((p) => ({ tier: p.tier, notes: p.idx.length })), weight: g.plan.weight,
      usedNotes: g.used.size, leftUnits: maxTier == null ? left : 0n,
      nullifiers: g.notes.map((n) => '0x' + n.nullifier), needsRescan: g.needsRescan,
    };
  }
  // The ballot's proofs, made one after the other: [{ tier, proof, publics, exit: { v, r } }], what the API's `proofs` carries. `onProgress({ proof, of, phase })`.
  // `issued` is signed into every proof, and the API takes a ballot only within ten minutes of it, so it is fixed once, before the first proof, and a
  // ballot whose proofs took longer than GOV_BALLOT_MS since is not sent: the holder votes again with a fresh time.
  async function voteProofs({ proposalId, choice, issued, snapshot, maxTier = null, onProgress } = {}) {
    await ready();
    if (!/^[0-9a-f]{64}$/i.test(String(proposalId || ''))) throw new Error('tacit chain: a proposal id');
    return weightProofs({ issued, snapshot, maxTier, onProgress, late: 'That took longer than a vote can wait. Vote again to start it fresh.', none: 'no Tacit chain TAC counts at this proposal’s snapshot',
      bodyFor: (exitShares) => voteBodyBytes({ chain: chainHex, id: proposalId, choice, issued, exitShares }) });
  }
  // ── opening a proposal: chain TAC counted toward its floor ──
  // What to show to count for at least `need` TAC units at the snapshot: one proof at the lowest tier that covers it when the notes reach one, which
  // shows the least, otherwise the whole ballot plan. govPlan's answer with { maxTier, enough }.
  async function openPlan({ snapshot, need, sync = true } = {}) {
    const want = BigInt(need);
    let first = sync;
    for (const t of GOV_TIERS.filter((x) => x >= want)) {
      const p = await govPlan({ snapshot, maxTier: t, sync: first });
      first = false;
      if (p.weight >= want) return { ...p, maxTier: t, enough: true };
    }
    const p = await govPlan({ snapshot, sync: first });
    return { ...p, maxTier: null, enough: p.weight >= want };
  }
  // The proofs of that plan, bound to one opening (`bindId`: dapp/govern/message.js proposeBindId).
  async function openProofs({ bindId, issued, snapshot, maxTier = null, onProgress } = {}) {
    await ready();
    if (!/^[0-9a-f]{64}$/i.test(String(bindId || ''))) throw new Error('tacit chain: what the proof is bound to');
    return weightProofs({ issued, snapshot, maxTier, onProgress, late: 'That took longer than opening can wait. Press again to start it fresh.', none: 'no Tacit chain TAC counts at the snapshot',
      bodyFor: (exitShares) => proposeBodyBytes({ chain: chainHex, id: bindId, issued, exitShares }) });
  }
  async function weightProofs({ issued, snapshot, maxTier, onProgress, late, none, bodyFor }) {
    const stale = () => Date.now() - Number(issued) * 1000 > GOV_BALLOT_MS && Object.assign(new Error(late), { code: 'gov-stale' });
    if (!Number.isSafeInteger(Number(issued)) || Number(issued) <= 0) throw new Error('tacit chain: a ballot time');
    if (stale()) throw stale();
    const g = await govNotes(snapshot, { maxTier, sync: true, rescan: true });
    if (!g.plan.proofs.length) throw Object.assign(new Error(none), { code: 'gov-none' });
    const tree = await w.snapshotTree(leader, snapshot.leaves, snapshot.note_root);
    const out = [];
    for (let i = 0; i < g.plan.proofs.length; i++) {
      const p = g.plan.proofs[i];
      onProgress?.({ proof: i + 1, of: g.plan.proofs.length, phase: 'start' });
      const body = bodyFor(p.shares);
      const made = await w.voteSpend(me.k, { inputs: p.idx.map((j) => g.notes[j]), tree, root: snapshot.note_root, exitShares: p.shares, body, onProgress: (phase) => onProgress?.({ proof: i + 1, of: g.plan.proofs.length, phase }) });
      out.push({ tier: String(p.tier), proof: made.proof, publics: made.publics, exit: made.exit });
      if (stale()) throw stale();
    }
    return out;
  }

  return {
    ready, scan, balance, rate, fee: feeAt, govPlan, voteProofs, openPlan, openProofs,
    paidOutTx: (to, landingTx) => paidOutTxOf({ cfg, rpcCall }, to, landingTx),
    shieldCap: async () => (await feeNow()).shieldCap,
    leaderNow: async () => { const f = await pick(); return { base: f.base, routed: f.base !== cfg.leader }; },
    address: async () => { await ready(); return w.address(me.k); },
    lane: async () => { await ready(); return w.chainAddressHash(w.address(me.k)); },
    publish: publishMine,
    // PQ ID: chain keys from a root no published key leads to (a passkey's own output). → { on, elsewhere, older (shares still under the keys from
    // before it), olderUnits (what they are worth), credentialId }
    async pqState() {
      await ready();
      if (!old && !elsewhere) { const a = await keyRecord(myKey()).catch(() => undefined); if (a !== undefined) elsewhere = !!a && a !== w.encodeAddress(w.address(me.k)); }
      const older = olderHeld();
      return { on: !!old, elsewhere: !old && elsewhere, conflict: !!old && conflict, older, olderUnits: older > 0n ? worthOf(older, await rate()) : 0n, credentialId: old ? keptRoot(priv, storage)?.credentialId ?? null : null };
    },
    // Takes a PQ ID's root: kept on this device (sealed under the Tacit key), its keys made the ones new notes go to, and its address named in the
    // key's record so payers of the same Tacit address reach it. A root that does not make the PQ ID the key's record names is refused.
    async harden(r, credentialId = null) {
      await ready();
      if (!(r instanceof Uint8Array) || r.length !== 32) throw new Error('tacit chain: a root is 32 bytes');
      const next = keyset(w.keys(rootSeed(r)));
      if (old) {
        if (next.lane === me.lane) return w.address(me.k);
        throw new Error('This wallet already has a PQ ID, made with another passkey.');
      }
      const a = await keyRecord(myKey());
      if (a && a !== w.encodeAddress(w.address(me.k)) && a !== w.encodeAddress(w.address(next.k))) throw new Error('That is not the passkey this wallet’s PQ ID was made with. Choose the other one.');
      keepRoot(priv, r, credentialId, storage);
      rootNow = Uint8Array.from(r); old = me; me = next; elsewhere = false;
      loadSet(me);
      await w.publish(me.k, leader);
      await scan().catch(() => {});
      return w.address(me.k);
    },
    // Moves up to two notes from the keys from before the PQ ID to it now, as a payment to itself (the next spends move them anyway).
    async moveOlder(o = {}) {
      await ready();
      const ns = owned().filter((n) => n.k).sort((a, b) => (BigInt(b.value) > BigInt(a.value) ? 1 : -1)).slice(0, 2);
      if (!ns.length) return null;
      const [r, f] = await Promise.all([rate(), feeNow()]);
      const pool = poolShare(r), out = feeOut(f, r), total = ns.reduce((a, n) => a + BigInt(n.value), 0n);
      if (total <= pool + (out[0]?.value ?? 0n)) throw new Error('Too little is under the older keys to pay for moving it. It moves with your next payment.');
      const units = worthOf(total - pool - (out[0]?.value ?? 0n), r);
      return submit(await spend({ inputs: ns, outputs: out, exit: { v: pool, amount: 0n, op: poolOp() }, onProgress: o.onProgress }), {}, { ...o, kind: 'pay', units, base: f.base, meta: { self: true } });
    },
    resolve: async (hash) => { await ready(); return w.resolve(hash, leader); },
    recipientOf,
    resubmit: (e, o = {}) => submit({ submission: e.submission, nullifiers: e.nullifiers }, e.extra || {}, { kind: e.kind, units: e.units, base: e.lead || cfg.leader, ...o }),
    worth: async () => worthOf(balance(), await rateNear()),
    settling: () => settling() > 0n || held().length > 0,
    async incoming() {
      return (await listIncoming()).reduce((t, x) => t + x.units, 0n);
    },
    incomingNotes: listIncoming,
    incomingLast: () => incomingList,
    // the chain's height as the leader reads it, or null: a page dates what it first saw by it
    height: async () => { const s = await leader.state().catch(() => null); return Number.isSafeInteger(s?.height) ? s.height : null; },
    // whether this leader's node advertises post-quantum stealth exits (GET /state pqExits, TACIT_PQ_EXITS=1)
    pqExits: async () => { const s = await leader.state().catch(() => null); return s?.pqExits === true; },
    async noteList() {
      await ready();
      const r = await rateNear();
      return allNotes().map((n) => ({ key: leafKey(n.leaf), units: worthOf(BigInt(n.value), r) }));
    },
    has: (key) => allNotes().some((x) => leafKey(x.leaf) === key),
    ownLeaf: (key) => madeKeys.has(key) || kept().some((e) => (e.leaves || []).some((l) => leafKey(l) === key)),
    async pending() {
      await ready();
      const gone = new Set(), list = kept();
      let i = 0;
      // up to four kept spends are checked at a time
      const work = async () => {
        while (i < list.length) {
          const e = list[i++];
          if (!e.deposit && Date.now() - e.at > KEEP_MS) { gone.add(e.id); noteMade(e); continue; }
          if (await settled(e).catch(() => null)) { gone.add(e.id); noteMade(e); hopNote(e); }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, list.length) }, work));
      const left = kept().filter((e) => !gone.has(e.id));
      if (gone.size) keepAll(left);
      return left;
    },
    forget: async (id) => { await ready(); forget(id); },
    forcePayload,
    forceCalldata: (payload) => {
      const b = strip(payload);
      return '0x' + sel('force(bytes)') + word(32) + word(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0');
    },
    posted: async (id, tx) => { await ready(); mark(id, { forced: { tx, at: Date.now() } }); },
    forceDelay: async () => Number(big(await call('FORCE_DELAY()'))),
    async depositState(d) {
      await ready();
      const k = hx(keccak_256(hexBytes(assetHex + word(d.shares) + strip(d.cx) + strip(d.cy) + strip(d.body) + word(d.amount))));
      const [r, rt, done] = await Promise.all([call('pending(bytes32)', strip(k)), rate().catch(() => null), call('queueDone()').then(big, () => null)]);
      return { from: '0x' + r.slice(24, 64), at: Number(big(r.slice(64, 128))), forced: Number(big(r.slice(128, 192))), stale: !!rt && depositStale(d, rt), done: done == null ? null : Number(done) };
    },
    reclaimAfter: async () => Number(big(await call('RECLAIM_AFTER()'))),
    reclaimCalldata: (d) => '0x' + sel('reclaim(uint256,uint256,bytes32,bytes32,bytes32)') + depWords(d),
    giveBackCalldata: (d, back) => '0x' + sel('giveBack(uint256,uint256,bytes32,bytes32,bytes32,bytes32)') + depWords(d) + strip(back),
    // 'withdraw-stealth' / 'withdraw-stealth-pq': a withdrawal to a one-time address, which also pays the leader's announceFee / announcePqFee
    async quote(kind, units = 0n) {
      await ready();
      const stealthOut = kind === 'withdraw-stealth' || kind === 'withdraw-stealth-pq', pqOut = kind === 'withdraw-stealth-pq';
      const [r, f0] = await Promise.all([rate(), stealthOut ? feeNowStealth(pqOut) : feeNow()]);
      if (stealthOut) kind = 'withdraw';
      const f = stealthOut && f0.units > 0n ? { ...f0, units: f0.units + ((pqOut ? f0.announcePqUnits : f0.announceUnits) || 0n) } : f0;
      const feeSh = f.units > 0n ? sharesWorth(f.units, r) : 0n;
      const u = BigInt(units || 0n);
      if (kind === 'shield') {
        const sh = sharesFor(u, r);
        const arrives = sh > feeSh ? worthOf(sh - feeSh, r) : 0n;
        return { fee: f.units, holders: u > arrives + f.units ? u - arrives - f.units : 0n, arrives, most: null, cap: f.shieldCap, sweepFee: f.sweepFee, minUnits: minShieldUnits(f.units, r) };
      }
      const values = owned().map((n) => BigInt(n.value)), first = worthOf(values.reduce((m, v) => (v > m ? v : m), 0n), r);
      const most = mostOf(kind, values, r, feeSh), steps = u > 0n && u <= most ? mergeSteps(kind, values, u, r, feeSh) : 0;
      const merge = steps ? { steps, fee: worthOf(BigInt(steps) * (feeSh + poolShare(r)), r) } : null;
      if (kind === 'pay') return { fee: f.units, holders: worthOf(poolShare(r), r), most, first, merge };
      // for a stealth exit: what its recipient will need at the one-time address to move it into their Tacit balance (the leader's sweep fee and the chain's own, at this leader's terms)
      const move = stealthOut ? { sweepFee: f0.sweepFee, fee: f0.units, minUnits: minShieldUnits(f0.units, r) } : null;
      return { fee: f.units, holders: u > 0n ? worthOf(sharesToPay(u, r), r) - u : 0n, most, first, merge, ...(move ? { move } : {}) };
    },
    async shield(amount, { onProgress } = {}) {
      await ready();
      const [r, f] = await Promise.all([rate(), feeNow()]);
      if (f.shieldCap != null && BigInt(amount) > f.shieldCap) throw overCap(f.shieldCap);
      const shares = sharesFor(amount, r);
      const out = feeOut(f, r);
      if (shares <= (out[0]?.value ?? 0n)) throw new Error(out.length ? 'too little to cover the leader’s fee' : 'too little to buy a share');
      const s = await spend({ dep: { v: shares, amount: BigInt(amount) }, outputs: out, onProgress });
      const d = s.deposit;
      const args = depWords(d);
      return {
        deposit: d,
        fee: f.units,
        rate: r, at: Date.now(), units: BigInt(amount), base: f.base, until: f.until,
        sweepFee: f.sweepFee,
        permitValue: (sweepFee = f.sweepFee) => BigInt(amount) * UNIT + BigInt(sweepFee),
        submission: s.submission,
        depositCalldata: '0x' + sel('deposit(uint256,uint256,bytes32,bytes32,bytes32)') + args,
        inbox: async (back) => '0x' + (await call('inbox(uint256,uint256,bytes32,bytes32,bytes32,bytes32)', args + strip(back))).slice(24),
        submit: (o = {}) => submit(s, { ...(o.back ? { back: o.back } : {}), ...(o.permit ? { permit: o.permit } : {}) }, { ...o, kind: 'shield', units: amount, base: f.base, meta: { from: o.from, tx: o.tx, back: o.back || o.permit?.back } }),
        offer: (o = {}) => offer(s, { ...(o.back ? { back: o.back } : {}), ...(o.permit ? { permit: o.permit } : {}) }, { kind: 'shield', units: amount, base: f.base, meta: { back: o.back || o.permit?.back, ...(o.meta || {}) } }),
      };
    },
    async shieldFresh(sh, amount) {
      await ready();
      const [r, f] = await Promise.all([rate(), feeNow()]);
      if (!sh?.rate || sh.units !== BigInt(amount) || r.pool !== sh.rate.pool || r.shares !== sh.rate.shares || Date.now() - sh.at > SHIELD_AHEAD_MS) return false;
      if (f.base !== (sh.base || cfg.leader) || Date.now() >= (sh.until ?? Infinity)) return false;
      sh.sweepFee = f.sweepFee;
      return true;
    },
    async inboxState(addr) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) throw new Error('an inbox address');
      const [tac, code] = await Promise.all([call('TAC()'), rpcCall('eth_getCode', [addr, 'latest'])]);
      const held = big(await rpcCall('eth_call', [{ to: '0x' + tac.slice(24), data: '0x70a08231' + strip(addr).padStart(64, '0') }, 'latest']));
      return { held, swept: strip(code).length > 0 };
    },
    sweepCalldata: (d, back) => '0x' + sel('sweep(uint256,uint256,bytes32,bytes32,bytes32,bytes32)') + depWords(d) + strip(back),
    sweepWithPermitCalldata: (d, p) => '0x' + sel('sweepWithPermit(uint256,uint256,bytes32,bytes32,bytes32,bytes32,address,uint256,uint256,uint8,bytes32,bytes32)') + depWords(d)
      + strip(p.back).padStart(64, '0') + strip(p.owner).padStart(64, '0') + word(p.fee) + word(p.deadline) + word(p.v) + strip(p.r).padStart(64, '0') + strip(p.s).padStart(64, '0'),
    pay: async (to, amount, o = {}) => { await combine('pay', amount, o); return send(await preparePay(to, amount, o), o); },
    withdraw: async (to, amount, o = {}) => { await combine('withdraw', amount, o); return send(await prepareWithdraw(to, amount, o), o); },
    preparePay, prepareWithdraw, withdrawStealth, fresh, send, combine,
    warm: async () => { await ready(); const s = await Promise.resolve(system()); await s.ready?.(); },
    async hop(commit, amount, o = {}) {
      await combine('hop', amount, o);
      const [r, f] = await Promise.all([rate(), feeNow()]);
      const shares = sharesToPay(amount, r), out = feeOut(f, r);
      const done = await submit(await spend({ inputs: inputs(shares + (out[0]?.value ?? 0n)), outputs: out, exit: { v: shares, amount: BigInt(amount), op: hopOp(commit) }, onProgress: o.onProgress }), {}, { ...o, kind: 'hop', units: amount, base: f.base, meta: { commit } });
      hopsKeep([...hopsKept().filter((h) => strip(h.commit) !== strip(commit)), { units: String(amount), commit: '0x' + strip(commit), at: Date.now() }]);
      return done;
    },
    async hopsWaiting() {
      await ready();
      const gone = new Set();
      for (const h of hopsKept()) {
        const n = await hopsHeld(h.units, h.commit).catch(() => null);
        if (n === 0n) gone.add(strip(h.commit) + ':' + h.units);
      }
      const left = hopsKept().filter((h) => !gone.has(strip(h.commit) + ':' + h.units));
      if (gone.size) hopsKeep(left);
      return left;
    },
    sendHopCalldata: (units, commit) => '0x' + sel('sendHop(uint256,bytes32)') + word(units) + strip(commit),
    owed: async (addr) => BigInt('0x' + (await call('owed(address)', strip(addr).padStart(64, '0')))),
    withdrawCalldata: (addr) => '0x' + sel('withdraw(address)') + strip(addr).padStart(64, '0'),
  };
}
