// ERC-5564 announcements for stealth exits. A spend may carry { ephemeralPublicKey, viewTag } (POST /spend `announce`, checked by the node, which
// hands it back on /pending with the exit's address). The exit's address is the one-time address, so the leader has all an announcement needs: when
// it pays that exit out it first sends Announcer.announce(1, to, ephemeralPublicKey, metadata), metadata = view tag ‖ a9059cbb ‖ TAC ‖ amount owed,
// then withdraw(to). The announcement is not bound to the block body: a leader that skips it costs the recipient finding the payment, never the TAC
// (the sender's wallet keeps the same fields and anyone can announce them). Pure but for the calls it is given, so tested:
//   node tests/tacit-stealth-withdraw.test.mjs
import { selector, encode, hexOf, bytesOf } from './abi.mjs';

export const ANNOUNCER = '0x55649E01B5Df198D18D95b5cc5051630cfD45564';
export const TAC_TOKEN = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
const MAX_BOOK = 65536;
const MAX_PQ = 2048;                      // scheme 3 entries (about 2.4 kB each in the book file, which is rewritten whole at every change): the cap that keeps that file near 5 MB
const EXIT_LEN = 96;                     // an exit in a block's list: asset ‖ amount (1e-8 TAC) ‖ address
const UNIT = 10n ** 10n;                  // 1e-8 TAC in TAC wei

/// { ephemeralPublicKey (33 B, 02/03), viewTag (1 B) } in its one form, or null when it does not read. With `pq`, also ERC-8441 scheme 3:
/// { scheme: 3, ephemeralPublicKey: epk (33) ‖ ML-KEM-768 ciphertext (1,088), viewTag }; without it a scheme 3 one is left alone.
export function cleanAnnounce(a, { pq = false } = {}) {
  try {
    const scheme = a?.scheme == null ? 1 : Number(a.scheme);
    const e = bytesOf(a?.ephemeralPublicKey), t = bytesOf(a?.viewTag);
    if (t.length !== 1 || (e[0] !== 2 && e[0] !== 3)) return null;
    if (scheme === 1 && e.length === 33) return { ephemeralPublicKey: hexOf(e), viewTag: hexOf(t) };
    if (scheme === 3 && pq && e.length === 1121) return { scheme: 3, ephemeralPublicKey: hexOf(e), viewTag: hexOf(t) };
    return null;
  } catch { return null; }
}

/// view tag ‖ transfer(address,uint256) ‖ token ‖ amount (the token's own units), the ERC-5564 convention for an ERC-20.
export function metadataOf(viewTag, amount, token = TAC_TOKEN) {
  const t = String(viewTag).replace(/^0x/, ''), k = String(token).replace(/^0x/, '').toLowerCase();
  if (!/^[0-9a-fA-F]{2}$/.test(t) || !/^[0-9a-f]{40}$/.test(k)) throw new Error('announce: bad tag or token');
  return '0x' + t.toLowerCase() + 'a9059cbb' + k + BigInt(amount).toString(16).padStart(64, '0');
}

export function announceCalldata(to, a, amount, token = TAC_TOKEN) {
  return new Uint8Array([...selector('announce(uint256,address,bytes,bytes)'), ...encode(['uint256', 'address', 'bytes', 'bytes'], [BigInt(a.scheme ?? 1), to, bytesOf(a.ephemeralPublicKey), bytesOf(metadataOf(a.viewTag, amount, token))])]);
}

/// Exit address → announcement, from what /pending hands over. Kept until it is sent. `store` ({ read() → text | null, write(text) }) keeps the
/// book across restarts: the leader takes an announcement from /pending as it builds the block that lands the spend, and the payout may
/// come after a restart, so a book only in memory would pay that exit unannounced (the TAC arrives, but its recipient's scan never finds it).
/// When the book is full a new announcement is refused and logged rather than an older one dropped. `landed(list)` notes the amount a landed
/// block's exit list credits the address (TAC wei), so the announcement names that exit's own amount and can be sent even when another leader,
/// or the holder, paid it out first (see announceLeft).
export function makeAnnounceBook({ pq = false, store = null, max = MAX_BOOK, maxPq = MAX_PQ, log = () => {}, now = () => Date.now() } = {}) {
  const m = new Map();
  const pqCount = () => { let n = 0; for (const a of m.values()) if (a.scheme === 3) n++; return n; };
  try {
    const t = store?.read();
    for (const e of (t ? JSON.parse(t) : [])) {
      const a = cleanAnnounce(e?.announce, { pq }), to = String(e?.exitTo || '').toLowerCase();
      if (!a || !/^0x[0-9a-f]{40}$/.test(to) || m.size >= max) continue;
      m.set(to, { ...a, sent: !!e.sent, at: Number(e.at) || now(), ...(/^\d+$/.test(String(e.amount ?? '')) ? { amount: String(e.amount) } : {}), ...(e.landedAt != null && Number.isFinite(Number(e.landedAt)) ? { landedAt: Number(e.landedAt) } : {}) });
    }
  } catch (e) { log({ announceBookUnread: String(e?.message || e).slice(0, 200) }); }
  const dump = (all = false) => [...m].map(([exitTo, a]) => ({
    exitTo, announce: { ...(a.scheme ? { scheme: a.scheme } : {}), ephemeralPublicKey: a.ephemeralPublicKey, viewTag: a.viewTag },
    ...(all ? { sent: a.sent, at: a.at, ...(a.amount ? { amount: a.amount } : {}), ...(a.landedAt != null ? { landedAt: a.landedAt } : {}) } : {}),
  }));
  const save = () => { if (store) try { store.write(JSON.stringify(dump(true))); } catch (e) { log({ announceBookUnsaved: String(e?.message || e).slice(0, 200) }); } };
  return {
    size: () => m.size,
    /// the waiting spends of a /pending answer; → how many were new
    take(spends) {
      let n = 0;
      for (const s of spends || []) {
        const a = s?.announce && cleanAnnounce(s.announce, { pq }), to = String(s?.exitTo || '').toLowerCase();
        if (!a || !/^0x[0-9a-f]{40}$/.test(to) || m.has(to)) continue;
        if (m.size >= max) { log({ announceBookFull: to }); continue; }
        if (a.scheme === 3 && pqCount() >= maxPq) { log({ announcePqBookFull: to }); continue; }
        m.set(to, { ...a, sent: false, at: now() }); n++;
      }
      if (n) save();
      return n;
    },
    /// a landed block's exit list (asset ‖ amount in 1e-8 TAC ‖ address, 96 bytes each); → how many book entries it named
    landed(list) {
      const b = bytesOf(list || '0x'), seen = new Map();
      for (let i = 0; i + EXIT_LEN <= b.length; i += EXIT_LEN) {
        const to = hexOf(b.subarray(i + 76, i + 96)), units = BigInt(hexOf(b.subarray(i + 32, i + 64)));
        seen.set(to, (seen.get(to) || 0n) + units);
      }
      let n = 0;
      for (const [to, units] of seen) {
        const a = m.get(to);
        if (!a || a.amount) continue;
        a.amount = String(units * UNIT); a.landedAt = now(); n++;
      }
      if (n) save();
      return n;
    },
    get: (to) => m.get(String(to).toLowerCase()) || null,
    sent: (to) => { const a = m.get(String(to).toLowerCase()); if (a) { a.sent = true; save(); } },
    done: (to) => { const had = m.delete(String(to).toLowerCase()); if (had) save(); return had; },
    /// entries older than `ms` (sent or not) are let go: a spend the node dropped never lands, and its announcement must not wait forever
    expire(ms, t = now()) { let n = 0; for (const [to, a] of m) if (t - a.at > ms) { m.delete(to); n++; } if (n) save(); return n; },
    entries: () => [...m].map(([to, a]) => [to, a]),
    dump: () => dump(false),
  };
}

/// pay(to) with its announcement first, when the book has one: the amount the metadata names is the landed exit's own (book.landed), else
/// `owed(to)` (TAC wei); `announce(data)` sends the Announcer call and resolves once it is mined. If the announcement fails the payout throws, so the
/// exit ledger tries both again later. The `sent` mark is written before the payout, so a restart between the two does not announce twice.
export function withAnnounce({ book, owed, announce, pay, token = TAC_TOKEN, log = () => {} }) {
  return async (to) => {
    const a = book.get(to);
    if (a && !a.sent) {
      const amount = a.amount ? BigInt(a.amount) : BigInt(await owed(to));
      if (amount > 0n) {
        const tx = await announce(announceCalldata(to, a, amount, token));
        if (book.sent) book.sent(to); else a.sent = true;
        log({ announced: to, tx });
      }
    }
    const tx = await pay(to);
    if (a) book.done(to);
    return tx;
  };
}

/// Announcements whose exit landed but that no payout of this leader's will send: the address left the exit ledger (paid out by another leader or
/// by the holder, or given up) or payouts are off. Each is sent with its landed amount once `graceMs` has passed since the landing (time for this
/// leader's own payout to go first), at most `max` a pass; a failure is left for the next pass. → how many were sent.
export async function announceLeft({ book, pending = () => false, announce, token = TAC_TOKEN, now = () => Date.now(), graceMs = 120_000, max = 3, log = () => {} }) {
  let sent = 0;
  for (const [to, a] of book.entries()) {
    if (a.sent) { if (!pending(to)) book.done(to); continue; }
    if (sent >= max || !a.amount || a.landedAt == null || now() - a.landedAt < graceMs || pending(to)) continue;
    try {
      const tx = await announce(announceCalldata(to, a, BigInt(a.amount), token));
      book.done(to); sent++;
      log({ announced: to, tx, late: true });
    } catch (e) { log({ announceFailed: to, error: String(e?.message || e).slice(0, 200) }); }
  }
  return sent;
}
