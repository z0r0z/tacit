// ERC-5564 announcements for v2's stealth exits, in any of the chain's four assets: the earlier leader's design (../tacit-leader/announce.mjs, whose
// checked form of an announcement this uses) keyed as v2's payout ledger keys an exit, "asset:address".
//
// A spend may carry { scheme?, ephemeralPublicKey, viewTag } (POST /spend `announce`, its shape checked by the node, which names it again with
// the exit's asset and address in the block it builds: /build `announces`). The exit's address is the one-time address, so the leader has all an
// announcement needs: when it pays that exit out it first sends Announcer.announce(scheme, to, ephemeralPublicKey, metadata), then
// withdraw(asset, to). The metadata is the ERC-5564 convention: view tag ‖ 0xeeeeeeee ‖ 0xee…ee ‖ amount (wei) for ETH, view tag ‖ a9059cbb ‖
// token ‖ amount for a token, the amount being what the landed exit credits (its value units times UNIT). The announcement is not bound to the
// block: a leader that skips it costs the recipient finding the payment, never the money (the sender's wallet keeps the same fields and anyone
// can announce them).
import { cleanAnnounce, ANNOUNCER } from '../tacit-leader/announce.mjs';
import { bytesOf, hexOf, calldataOf, EXIT_LEN } from './abi.mjs';

export { ANNOUNCER };
export const ETH_ASSET = '0x' + '00'.repeat(31) + '01';
const UNIT = 10n ** 10n;
const MAX_BOOK = 65536;
const KEY = /^0x[0-9a-f]{64}:0x[0-9a-f]{40}$/;
const keyOf = (asset, to) => `${hexOf(bytesOf(asset))}:${String(to).toLowerCase()}`;

/// The metadata of an announcement: for ETH (`token` 'eth') view tag ‖ 0xeeeeeeee ‖ 0xee…ee ‖ amount, else view tag ‖ a9059cbb ‖ token ‖
/// amount, the amount a 32-byte word in the asset's smallest unit.
export function metadataOf(viewTag, amount, token) {
  const t = String(viewTag).replace(/^0x/, '').toLowerCase(), word = BigInt(amount).toString(16).padStart(64, '0');
  if (!/^[0-9a-f]{2}$/.test(t)) throw new Error('announce: bad view tag');
  if (token === 'eth') return '0x' + t + 'eeeeeeee' + 'ee'.repeat(20) + word;
  const k = String(token).replace(/^0x/, '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(k)) throw new Error('announce: bad token');
  return '0x' + t + 'a9059cbb' + k + word;
}

export const announceCalldata = (to, a, amount, token) =>
  calldataOf('announce(uint256,address,bytes,bytes)', ['uint256', 'address', 'bytes', 'bytes'], [BigInt(a.scheme ?? 1), to, bytesOf(a.ephemeralPublicKey), bytesOf(metadataOf(a.viewTag, amount, token))]);

/// "asset:address" → announcement, from what /build names. Kept until it is sent; `store` ({ read() → text | null, write(text) }) keeps it
/// across restarts (the leader takes an announcement as it builds the block that lands the spend, and the payout may come after a restart). When
/// the book is full a new one is refused and logged, not an older one dropped. `landed(exits)` notes what a landed block's exit list credits each
/// key, so the announcement names that exit's own amount and can be sent even when someone else paid it out first (`announceLeft`).
export function makeAnnounceBook({ store = null, max = MAX_BOOK, log = () => {}, now = () => Date.now() } = {}) {
  const m = new Map();
  try {
    const t = store?.read();
    for (const e of (t ? JSON.parse(t) : [])) {
      const a = cleanAnnounce(e?.announce, { pq: true }), key = String(e?.key || '');
      if (!a || !KEY.test(key) || m.size >= max) continue;
      m.set(key, { ...a, sent: !!e.sent, at: Number(e.at) || now(), ...(/^\d+$/.test(String(e.amount ?? '')) ? { amount: String(e.amount) } : {}), ...(Number.isFinite(Number(e.landedAt)) && e.landedAt != null ? { landedAt: Number(e.landedAt) } : {}) });
    }
  } catch (e) { log({ announceBookUnread: String(e?.message || e).slice(0, 200) }); }
  const save = () => {
    if (!store) return;
    try {
      store.write(JSON.stringify([...m].map(([key, a]) => ({ key, announce: { ...(a.scheme ? { scheme: a.scheme } : {}), ephemeralPublicKey: a.ephemeralPublicKey, viewTag: a.viewTag }, sent: a.sent, at: a.at, ...(a.amount ? { amount: a.amount } : {}), ...(a.landedAt != null ? { landedAt: a.landedAt } : {}) }))));
    } catch (e) { log({ announceBookUnsaved: String(e?.message || e).slice(0, 200) }); }
  };
  return {
    size: () => m.size,
    /// a built block's `announces` ({ asset, exitTo, announce }); → how many were new
    take(list) {
      let n = 0;
      for (const x of list || []) {
        const a = cleanAnnounce(x?.announce, { pq: true });
        let key;
        try { key = keyOf(x.asset, x.exitTo); } catch { continue; }
        if (!a || !KEY.test(key) || m.has(key)) continue;
        if (m.size >= max) { log({ announceBookFull: key }); continue; }
        m.set(key, { ...a, sent: false, at: now() }); n++;
      }
      if (n) save();
      return n;
    },
    /// a landed block's exit list (asset ‖ amount in value units ‖ address, 96 bytes each); → how many keys it named
    landed(list) {
      const b = bytesOf(list || '0x'), seen = new Map();
      for (let i = 0; i + EXIT_LEN <= b.length; i += EXIT_LEN) {
        const key = keyOf(b.subarray(i, i + 32), hexOf(b.subarray(i + 76, i + 96)));
        seen.set(key, (seen.get(key) || 0n) + BigInt(hexOf(b.subarray(i + 32, i + 64))));
      }
      let n = 0;
      for (const [key, units] of seen) {
        const a = m.get(key);
        if (!a || a.amount) continue;
        a.amount = String(units * UNIT); a.landedAt = now(); n++;
      }
      if (n) save();
      return n;
    },
    get: (key) => m.get(String(key).toLowerCase()) || null,
    sent: (key) => { const a = m.get(String(key).toLowerCase()); if (a) { a.sent = true; save(); } },
    done: (key) => { const had = m.delete(String(key).toLowerCase()); if (had) save(); return had; },
    /// entries older than `ms` (sent or not) are let go: a spend the node dropped never lands, and its announcement must not wait forever
    expire(ms, t = now()) { let n = 0; for (const [k, a] of m) if (t - a.at > ms) { m.delete(k); n++; } if (n) save(); return n; },
    entries: () => [...m],
  };
}

/// pay(key) with its announcement first, when the book has one: the amount is the landed exit's own, else `owed(key)`; `tokenOf(asset)` is 'eth'
/// or the token the contract pays the asset in now; `announce(data)` sends the Announcer call and resolves once it is mined. If the
/// announcement fails the payout throws, so the ledger tries both again later; the `sent` mark is written before the payout, so a restart
/// between the two does not announce twice.
export function withAnnounce({ book, owed, announce, pay, tokenOf, log = () => {} }) {
  return async (key) => {
    const a = book.get(key);
    if (a && !a.sent) {
      const [asset, to] = String(key).split(':');
      const amount = a.amount ? BigInt(a.amount) : BigInt(await owed(key));
      if (amount > 0n) {
        const tx = await announce(announceCalldata(to, a, amount, await tokenOf(asset)));
        book.sent(key);
        log({ announced: key, tx });
      }
    }
    const tx = await pay(key);
    if (a) book.done(key);
    return tx;
  };
}

/// Announcements whose exit landed but that no payout of this leader's will send (the exit was paid out by someone else, or payouts are off):
/// each is sent with its landed amount once `graceMs` has passed since the landing, at most `max` a pass. → how many were sent.
export async function announceLeft({ book, pending = () => false, announce, tokenOf, now = () => Date.now(), graceMs = 120_000, max = 3, log = () => {} }) {
  let sent = 0;
  for (const [key, a] of book.entries()) {
    if (a.sent) { if (!pending(key)) book.done(key); continue; }
    if (sent >= max || !a.amount || a.landedAt == null || now() - a.landedAt < graceMs || pending(key)) continue;
    const [asset, to] = key.split(':');
    try {
      const tx = await announce(announceCalldata(to, a, BigInt(a.amount), await tokenOf(asset)));
      book.done(key); sent++;
      log({ announced: key, tx, late: true });
    } catch (e) { log({ announceFailed: key, error: String(e?.message || e).slice(0, 200) }); }
  }
  return sent;
}
