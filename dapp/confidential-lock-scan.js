
const SELECTOR_SETTLE = '717fd7f2';
// createPairAndSettle(bytes32,bytes32,uint32,bytes,bytes,bytes[]): a settle with the pair ahead of the same three arguments
const SELECTOR_CREATE_PAIR_AND_SETTLE = '6adfa454';
export const POOL_SETTLE_SELECTORS = Object.freeze([SELECTOR_SETTLE, SELECTOR_CREATE_PAIR_AND_SETTLE]);
// where each entry's three offsets start among its head words, in bytes
const headAt = (selector) => (selector === SELECTOR_CREATE_PAIR_AND_SETTLE ? 96 : 0);
const SELECTOR_RELAY_SETTLE = 'fcccb833';
const SELECTOR_RELAY_SETTLE_SEEDED = 'e2b28725';
const SELECTOR_SETTLE_WITH_TIP = '70b16a7d';
export const MAX_NESTED_SETTLES = 16;
export const MAX_NESTED_INPUT_BYTES = 256 * 1024;

const READ_AHEAD = 6;
const MAINNET_POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC';
export const MAINNET_RELAYER = '0x000000009C28617AC88B52Eae5EFaAcdD4aC34c3';

// The relayer passes over a call the pool refuses; its event says how many of how many ran.
export const RELAYED_SIG = 'Relayed(address,address,uint256,uint256)';
export function relayedAll(receipt, n, topic, relayer = MAINNET_RELAYER) {
  const ev = (receipt?.logs || []).find((l) => String(l?.address || '').toLowerCase() === String(relayer).toLowerCase() && String(l?.topics?.[0] || '').toLowerCase() === String(topic).toLowerCase());
  const d = String(ev?.data || '').replace(/^0x/, '');
  return d.length >= 128 && BigInt('0x' + d.slice(0, 64)) === BigInt(n) && BigInt('0x' + d.slice(64, 128)) === BigInt(n);
}

// Whether a transaction went to the pool, or is a relayer batch sent to the relayer: only then can its input say what the pool was given (a batch's, when every call of it ran: readsStraight).
export function sentStraight(input, to, pool = MAINNET_POOL, relayer = MAINNET_RELAYER) {
  const sel = String(input).replace(/^0x/, '').slice(0, 8).toLowerCase(), t = String(to).toLowerCase();
  return t === String(pool).toLowerCase() || ((sel === SELECTOR_RELAY_SETTLE || sel === SELECTOR_RELAY_SETTLE_SEEDED) && t === String(relayer).toLowerCase());
}

// The calls of a callTracer trace that took effect, as [{ to, input }]: plain CALLs, under no frame that reverted.
export function callsRan(trace) {
  const out = [];
  const walk = (f, depth) => {
    if (!f || typeof f !== 'object' || f.error || depth > 1024) return;
    if (!f.type || String(f.type).toUpperCase() === 'CALL') out.push({ to: f.to, input: f.input });
    for (const c of Array.isArray(f.calls) ? f.calls : []) walk(c, depth + 1);
  };
  walk(trace, 0);
  return out;
}

export function makeConfidentialLockScan({ pool }) {
  const strip0x = (h) => String(h == null ? '' : h).replace(/^0x/, '');
  const hexWord = (data, byteOff) => (data.slice(byteOff * 2, byteOff * 2 + 64) || '').padEnd(64, '0');
  const u256At = (data, byteOff) => BigInt('0x' + hexWord(data, byteOff));

  // A lock's memo sits where the pool pairs it, after the note memos. A batch whose ops went in an order the pool pairs wrong (an op that makes locks ahead of one that makes notes)
  // left a lock's memo on a note's place in the same settle, and the note memos one place on. The other memos of that settle are offered for the lock too: the openers check the
  // lock's own leaf, so a memo that is not for it opens nothing. Only a memo of a stealth lock's size is offered (the recipient's 145 bytes, or with the sender's tail 322), which a
  // note's memo is not, so an ordinary settle offers nothing more and a scan of the whole set costs no more than before.
  const STEALTH_MEMO_BYTES = new Set([33 + 112, 33 + 112 + 177, 1088 + 33 + 112, 1088 + 33 + 112 + 177]);   // classical, and hybrid (confidential-airdrop.js)
  const strayLockMemos = (memos, own) => (memos || []).filter((m, k) => k !== own && m != null && STEALTH_MEMO_BYTES.has(strip0x(m).length / 2));
  const addCandidate = (list, m) => { if (m != null && !list.some((c) => String(c).toLowerCase() === String(m).toLowerCase())) list.push(m); };

  // A count or a length read from calldata is only as large as the bytes that are there: it is checked before anything is looped over or padded to it, so a short input cannot ask
  // for millions of memos or a string of megabytes (a settle any calldata carries is read here, and the input of a transaction is whatever its sender made it). A last word may
  // be short of its padding (up to 31 bytes), which the readers fill with zeros.
  const PAD_SLACK = 62;
  const bytesFit = (data, start, len) => Number.isSafeInteger(len) && len >= 0 && Number.isSafeInteger(start) && start >= 0 && start + len * 2 <= data.length + PAD_SLACK;
  const wordsFit = (data, off, count) => Number.isSafeInteger(count) && count >= 0 && Number.isSafeInteger(off) && off >= 0 && (off + 32 + count * 32) * 2 <= data.length;
  // The bytes read in all are bounded by the bytes there are (`room`, with the slack of the last word's padding): an honest encoding has no two parts on the same bytes, so
  // memos that all point at one payload are not each read in full.
  const roomFor = (data) => ({ left: Math.floor(data.length / 2) + 31 });
  const readBytesIn = (data, room = roomFor(data)) => (byteOff) => {
    const len = Number(u256At(data, byteOff));
    const start = (byteOff + 32) * 2;
    if (!bytesFit(data, start, len)) throw new Error('settle calldata: its bytes do not fit its input');
    if ((room.left -= len) < 0) throw new Error('settle calldata: its parts overlap');
    return '0x' + data.slice(start, start + len * 2).padEnd(len * 2, '0');
  };

  function decodeSettleCalldata(inputHex) {
    const data = strip0x(inputHex).slice(8);
    const at = headAt(strip0x(inputHex).slice(0, 8).toLowerCase());
    const readBytes = readBytesIn(data);
    const offPv = Number(u256At(data, at));
    const offProof = Number(u256At(data, at + 32));
    const offMemos = Number(u256At(data, at + 64));
    const publicValues = readBytes(offPv);
    const proof = readBytes(offProof);
    const count = Number(u256At(data, offMemos));
    if (!wordsFit(data, offMemos, count)) throw new Error('settle calldata: its memo count does not fit its input');
    const memos = [];
    for (let i = 0; i < count; i++) {
      const rel = Number(u256At(data, offMemos + 32 + i * 32));
      memos.push(readBytes(offMemos + 32 + rel));
    }
    return { publicValues, proof, memos };
  }

  // The public values of a settle sent to the pool, without its proof and memos: all that a claim's reader needs.
  function decodeSettlePublicValues(inputHex) {
    const raw = strip0x(inputHex), selector = raw.slice(0, 8).toLowerCase(), data = raw.slice(8);
    if (!POOL_SETTLE_SELECTORS.includes(selector)) return null;
    try { return { calls: [{ publicValues: readBytesIn(data)(Number(u256At(data, headAt(selector)))), proof: '0x', memos: [] }], direct: true }; } catch { return null; }
  }

  function decodeSettleTuple(data, byteOff, room = null) {
    const local = data.slice(byteOff * 2);
    const readBytes = readBytesIn(local, room || roomFor(local));
    const offPv = Number(u256At(local, 0));
    const offProof = Number(u256At(local, 32));
    const offMemos = Number(u256At(local, 64));
    const publicValues = readBytes(offPv);
    const proof = readBytes(offProof);
    const count = Number(u256At(local, offMemos));
    if (!wordsFit(local, offMemos, count)) throw new Error('settle calldata: its memo count does not fit its input');
    const memos = [];
    for (let i = 0; i < count; i++) {
      const rel = Number(u256At(local, offMemos + 32 + i * 32));
      memos.push(readBytes(offMemos + 32 + rel));
    }
    return { publicValues, proof, memos };
  }

  function decodeSettleCallArray(data, headByteOff) {
    const arrOff = Number(u256At(data, headByteOff));
    const count = Number(u256At(data, arrOff));
    if (!wordsFit(data, arrOff, count)) throw new Error('settle calldata: its call count does not fit its input');
    const out = [], room = roomFor(data);
    for (let i = 0; i < count; i++) {
      const elOff = Number(u256At(data, arrOff + 32 + i * 32));
      out.push(decodeSettleTuple(data, arrOff + 32 + elOff, room));
    }
    return out;
  }

  function decodeRelaySettleCalldata(inputHex) {
    const raw = strip0x(inputHex);
    const selector = raw.slice(0, 8).toLowerCase();
    const data = raw.slice(8);
    if (selector === SELECTOR_RELAY_SETTLE) return decodeSettleCallArray(data, 0);
    if (selector === SELECTOR_RELAY_SETTLE_SEEDED) return decodeSettleCallArray(data, 32);
    throw new Error(`decodeRelaySettleCalldata: unrecognized selector 0x${selector}`);
  }

  // A settle carried inside another contract's calldata is found by its selector, wherever it sits: an input is read for at most MAX_NESTED_SETTLES of them, and
  // one larger than MAX_NESTED_INPUT_BYTES is not searched at all (no settle a forwarder carries comes near it), so one transaction's calldata cannot ask every
  // reader for hundreds of full decodes.
  function decodeNestedSettles(inputHex) {
    const raw = strip0x(inputHex).toLowerCase();
    const out = [];
    if (raw.length > MAX_NESTED_INPUT_BYTES * 2) return out;
    for (const selector of POOL_SETTLE_SELECTORS) {
      for (let i = raw.indexOf(selector, 8); i >= 0 && out.length < MAX_NESTED_SETTLES; i = raw.indexOf(selector, i + 1)) {
        if (i % 2) continue;
        const data = raw.slice(i + 8);
        const size = BigInt(Math.floor(data.length / 2));
        const fits = (off) => off + 32n <= size && off + 32n + u256At(data, Number(off)) <= size;
        const heads = [0, 32, 64].map((o) => u256At(data, headAt(selector) + o));
        if (heads.some((h) => h + 32n > size)) continue;
        if (!fits(heads[0]) || !fits(heads[1])) continue;
        const count = u256At(data, Number(heads[2]));
        if (heads[2] + 32n + count * 32n > size) continue;
        let memosFit = true;
        for (let k = 0n; k < count && memosFit; k++) memosFit = fits(heads[2] + 32n + u256At(data, Number(heads[2] + 32n + k * 32n)));
        if (!memosFit) continue;
        try { out.push(decodeSettleCalldata('0x' + raw.slice(i))); } catch { }
      }
    }
    return out;
  }

  function decodeSettleCalls(inputHex) {
    const selector = strip0x(inputHex).slice(0, 8).toLowerCase();
    let calls, direct = true;
    try {
      if (POOL_SETTLE_SELECTORS.includes(selector)) calls = [decodeSettleCalldata(inputHex)];
      else if (selector === SELECTOR_RELAY_SETTLE || selector === SELECTOR_RELAY_SETTLE_SEEDED) calls = decodeRelaySettleCalldata(inputHex);
      else if (selector === SELECTOR_SETTLE_WITH_TIP) { direct = false; calls = [decodeSettleCalldata(inputHex)]; }
      else { direct = false; calls = decodeNestedSettles(inputHex); }
    } catch { return null; }
    return calls && calls.length ? { calls, direct } : null;
  }

  // Whether an input says what the pool was given. `receiptOf()` is asked only for a relayer batch.
  async function readsStraight(input, to, receiptOf, topic, { pool = MAINNET_POOL, relayer = MAINNET_RELAYER } = {}) {
    if (!sentStraight(input, to, pool, relayer)) return false;
    if (String(to).toLowerCase() === String(pool).toLowerCase()) return true;
    let n;
    try { n = decodeRelaySettleCalldata(input).length; } catch { return false; }
    return relayedAll(await receiptOf(), n, topic, relayer);
  }

  // the settles the pool was given among the calls that ran
  function settlesRan(ran, pool = MAINNET_POOL) {
    const poolTo = String(pool).toLowerCase(), out = [];
    for (const c of ran || []) {
      if (String(c.to || '').toLowerCase() !== poolTo || !POOL_SETTLE_SELECTORS.includes(strip0x(c.input).slice(0, 8).toLowerCase())) continue;
      try { out.push(decodeSettleCalldata(c.input)); } catch { }
    }
    return out;
  }

  function readBytes32Array(data, headByteOff) {
    const arrOff = Number(u256At(data, headByteOff));
    const count = Number(u256At(data, arrOff));
    // a count that is larger than the bytes there are is not an array: it is never allocated (public values inside any calldata are read here)
    if (!Number.isSafeInteger(arrOff) || !Number.isSafeInteger(count) || arrOff < 0 || (arrOff + 32 + count * 32) * 2 > data.length) throw new Error('public values: an array does not fit its bytes');
    const out = new Array(count);
    for (let i = 0; i < count; i++) out[i] = '0x' + hexWord(data, arrOff + 32 + i * 32);
    return out;
  }

  function decodePublicValuesLockFields(publicValuesHex) {
    const outer = strip0x(publicValuesHex);
    const structOff = Number(u256At(outer, 0)) * 2;
    const data = outer.slice(structOff);
    const nullifiers = readBytes32Array(data, 3 * 32);
    const leaves = readBytes32Array(data, 4 * 32);
    const lockSetRoot = '0x' + hexWord(data, 16 * 32);
    const lockLeaves = readBytes32Array(data, 17 * 32);
    return { leaves, leavesCount: leaves.length, lockSetRoot, lockLeaves, nullifiers };
  }

  // The adaptor-swap fields of a settle's public values: what a lock appended, what a claim or refund spent, and
  // each claim's completed kernel s (the value the claimed lock's counterparty reads t from).
  function decodePublicValuesAdaptorFields(publicValuesHex) {
    const outer = strip0x(publicValuesHex);
    const data = outer.slice(Number(u256At(outer, 0)) * 2);
    return {
      nullifiers: readBytes32Array(data, 3 * 32),
      leaves: readBytes32Array(data, 4 * 32),
      deadline: Number(u256At(data, 15 * 32)),
      lockSetRoot: '0x' + hexWord(data, 16 * 32),
      lockLeaves: readBytes32Array(data, 17 * 32),
      lockNullifiers: readBytes32Array(data, 18 * 32),
      adaptorClaimS: readBytes32Array(data, 19 * 32),
      refundNotBefore: Number(u256At(data, 20 * 32)),
    };
  }

  // `getTx(hash) -> { input, to, straight }` (to left out for an input already known to say what ran; straight, when given, says whether it does) and
  // `trace(hash) -> [{ to, input }]`, the calls that ran. Without them, or while no trace can be had, the settles are read from the input.
  async function scanLockLeaves({ events, getTxInput, getTx, trace = null, getLockState, strict = false, poolAddress = MAINNET_POOL, relayerAddress = MAINNET_RELAYER }) {
    const sameArray = (a, b) => a.length === b.length && a.every((x, i) => String(x).toLowerCase() === String(b[i]).toLowerCase());
    const poolTo = String(poolAddress).toLowerCase();
    const relayerTo = String(relayerAddress).toLowerCase();

    const traced = async (txHash) => {
      const ran = trace ? await Promise.resolve().then(() => trace(txHash)).catch(() => null) : null;
      return ran ? { calls: settlesRan(ran, poolTo), trusted: true, traced: true } : null;
    };

    async function callsOf(txHash) {
      let input, to, straight;
      try {
        if (getTx) { const tx = await getTx(txHash); input = tx && tx.input; to = tx && tx.to; straight = tx && tx.straight; }
        else input = await getTxInput(txHash);
      } catch { return null; }
      if (!input) return null;
      if (trace && !(straight ?? (to === undefined || sentStraight(input, to, poolTo, relayerTo)))) {
        const read = await traced(txHash);
        if (read) return read;
      }
      const selector = strip0x(input).slice(0, 8).toLowerCase();
      let calls, direct = true;
      if (POOL_SETTLE_SELECTORS.includes(selector)) {
        try { calls = [decodeSettleCalldata(input)]; } catch { return null; }
      } else if (selector === SELECTOR_RELAY_SETTLE || selector === SELECTOR_RELAY_SETTLE_SEEDED) {
        try { calls = decodeRelaySettleCalldata(input); } catch { return null; }
      } else if (selector === SELECTOR_SETTLE_WITH_TIP) {
        direct = false;
        try { calls = [decodeSettleCalldata(input)]; } catch { return null; }
      } else {
        direct = false;
        calls = decodeNestedSettles(input);
        if (!calls.length) return null;
      }
      const trusted = direct && (!getTx || to === undefined || String(to || '').toLowerCase() === (POOL_SETTLE_SELECTORS.includes(selector) ? poolTo : relayerTo));
      return { calls, trusted };
    }

    let found;
    if ((events || []).some((e) => e && e.type === 'LockLeavesInserted')) {
      const byFirst = new Map();
      for (const e of events) {
        if (!e || e.type !== 'LockLeavesInserted' || !Array.isArray(e.lockLeaves) || !e.lockLeaves.length) continue;
        const first = Number(e.firstLockIndex);
        const prior = byFirst.get(first);
        if (prior) {
          if (!sameArray(prior.lockLeaves, e.lockLeaves)) throw new Error(`stealth lock stream: two LockLeavesInserted events disagree at lock index ${first}`);
          continue;
        }
        byFirst.set(first, e);
      }
      found = [];
      const cache = new Map();
      const firsts = [...byFirst.keys()].sort((a, b) => a - b);
      if (firsts.every((first, i) => first === (i ? firsts[i - 1] + byFirst.get(firsts[i - 1]).lockLeaves.length : 0))) {
        const queue = [...new Set(firsts.map((first) => byFirst.get(first).txHash).filter(Boolean))];
        await Promise.all(Array.from({ length: Math.min(READ_AHEAD, queue.length) }, async () => {
          for (let h; (h = queue.shift()) !== undefined;) cache.set(h, await callsOf(h));
        }));
      }
      let next = 0;
      for (const first of firsts) {
        const e = byFirst.get(first);
        if (first !== next) throw new Error(`stealth lock stream is not contiguous: expected lock index ${next}, found ${first} (tx ${e.txHash}) — a LockLeavesInserted log was missed`);
        next += e.lockLeaves.length;
        const candidates = e.lockLeaves.map(() => []);
        // adds the memos of every call that appended these locks; false when no call did
        const take = (info) => {
          let found = false;
          for (const decoded of (info && info.calls) || []) {
            let fields;
            try { fields = decodePublicValuesLockFields(decoded.publicValues); } catch { continue; }
            if (!sameArray(fields.lockLeaves, e.lockLeaves) || decoded.memos.length !== fields.leavesCount + fields.lockLeaves.length) continue;
            found = true;
            const tail = decoded.memos.slice(fields.leavesCount);
            e.lockLeaves.forEach((_, i) => {
              addCandidate(candidates[i], tail[i]);
              for (const m of strayLockMemos(decoded.memos, fields.leavesCount + i)) addCandidate(candidates[i], m);
            });
          }
          return found;
        };
        if (e.txHash) {
          if (!cache.has(e.txHash)) cache.set(e.txHash, await callsOf(e.txHash));
          // an input that does not account for the locks the pool appended does not say what ran: the trace does
          if (!take(cache.get(e.txHash)) && !cache.get(e.txHash)?.traced) {
            const read = await traced(e.txHash);
            if (read) { cache.set(e.txHash, read); take(read); }
          }
        }
        found.push({ txHash: e.txHash, trusted: true, lockLeaves: e.lockLeaves, lockMemos: candidates.map((c) => (c.length ? c[0] : null)), lockMemoCandidates: candidates });
      }
    } else {
      const groups = new Map();
      for (const e of events || []) {
        if (!e || !e.txHash) continue;
        let g = groups.get(e.txHash);
        if (!g) {
          g = { txHash: e.txHash, blockNumber: e.blockNumber, logIndex: e.logIndex, leavesEvents: [], nullifierEvents: [] };
          groups.set(e.txHash, g);
        } else {
          g.blockNumber = Math.min(g.blockNumber, e.blockNumber);
          g.logIndex = Math.min(g.logIndex, e.logIndex);
        }
        if (e.type === 'LeavesInserted') g.leavesEvents.push({ leaves: e.leaves || [], memos: e.memos || [] });
        else if (e.type === 'NullifiersSpent') g.nullifierEvents.push({ nullifiers: e.nullifiers || [] });
      }
      const rows = [...groups.values()].sort((a, b) => (a.blockNumber - b.blockNumber) || (a.logIndex - b.logIndex));
      found = [];
      for (const g of rows) {
        const info = await callsOf(g.txHash);
        if (!info) continue;
        const usedLeavesEvent = new Set();
        const usedNullifierEvent = new Set();
        for (const decoded of info.calls) {
          let fields;
          try { fields = decodePublicValuesLockFields(decoded.publicValues); } catch { continue; }
          if (!fields.lockLeaves.length) continue;
          const ordinaryMemos = decoded.memos.slice(0, fields.leavesCount);
          const tail = decoded.memos.slice(fields.leavesCount);
          let landed = false;
          if (fields.leaves.length) {
            for (let i = 0; i < g.leavesEvents.length && !landed; i++) {
              if (usedLeavesEvent.has(i)) continue;
              const ev = g.leavesEvents[i];
              if (sameArray(ev.leaves, fields.leaves) && (sameArray(ev.memos, decoded.memos) || sameArray(ev.memos, ordinaryMemos))) { landed = true; usedLeavesEvent.add(i); }
            }
          } else if (fields.nullifiers.length) {
            for (let i = 0; i < g.nullifierEvents.length && !landed; i++) {
              if (usedNullifierEvent.has(i)) continue;
              if (sameArray(g.nullifierEvents[i].nullifiers, fields.nullifiers)) { landed = true; usedNullifierEvent.add(i); }
            }
          }
          if (!landed) continue;
          const lockMemos = fields.lockLeaves.map((_, i) => (tail[i] != null ? tail[i] : null));
          const lockMemoCandidates = lockMemos.map((m, i) => { const list = []; addCandidate(list, m); for (const s of strayLockMemos(decoded.memos, fields.leavesCount + i)) addCandidate(list, s); return list; });
          found.push({ txHash: g.txHash, trusted: info.trusted, lockLeaves: fields.lockLeaves, lockMemos, lockMemoCandidates });
        }
      }
    }

    const build = (list) => {
      const tree = new pool.Tree();
      for (const c of list) for (const leaf of c.lockLeaves) tree.insert(leaf);
      return {
        tree, lockLeaves: list.flatMap((c) => c.lockLeaves), lockMemos: list.flatMap((c) => c.lockMemos),
        lockMemoCandidates: list.flatMap((c) => c.lockMemoCandidates), lockSetRoot: tree.root(),
      };
    };
    const all = build(found);
    const unverifiable = (reason) => ({ ...all, verified: null, unverifiedReason: reason, excluded: [] });
    if (!getLockState) return unverifiable('no getLockState reader was wired');
    const word32 = (h) => '0x' + strip0x(h).toLowerCase().padStart(64, '0');
    let chain;
    try {
      const s = await getLockState();
      chain = { count: Number(BigInt(s.count)), root: word32(s.root) };
    } catch (e) { return unverifiable(`lockNextLeafIndex/lockRoot read failed: ${String(e && e.message || e).slice(0, 120)}`); }
    const matches = (b) => b.lockLeaves.length === chain.count && word32(b.lockSetRoot) === chain.root;
    if (matches(all)) return { ...all, verified: true, excluded: [] };
    const untrusted = found.filter((c) => !c.trusted);
    if (untrusted.length) {
      const kept = build(found.filter((c) => c.trusted));
      if (matches(kept)) return { ...kept, verified: true, excluded: untrusted.map(({ txHash, lockLeaves }) => ({ txHash, lockLeaves })) };
    }
    if (strict) throw new Error(`stealth lock set does not match the pool: rebuilt ${all.lockLeaves.length} lock leaves, the pool holds ${chain.count} (root ${chain.root}); the event stream is incomplete or the RPC served a different head — retry, or use another RPC`);
    return { ...all, verified: false, excluded: [] };
  }

  return { decodeSettleCalldata, decodeRelaySettleCalldata, decodeNestedSettles, decodeSettleCalls, decodeSettlePublicValues, sentStraight, readsStraight, settlesRan, decodePublicValuesLockFields, decodePublicValuesAdaptorFields, scanLockLeaves };
}
