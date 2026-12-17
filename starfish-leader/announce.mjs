// ERC-5564 announcements for v2's stealth exits, in any of the chain's four assets: the earlier leader's design (../tacit-leader/announce.mjs, whose
// checked form of an announcement this uses) keyed as v2's payout ledger keys an exit, "asset:address".
//
// A spend may carry { scheme?, ephemeralPublicKey, viewTag } (POST /spend `announce`, its shape checked by the node, which names it again with
// the exit's asset and address in the block it builds: /build `announces`). The exit's address is the one-time address, so the leader has all an
// announcement needs. `land` pays an exit as the block lands (or credits one it cannot pay), so Announcer.announce(scheme, to,
// ephemeralPublicKey, metadata) is sent once the landing is mined, never before it: a landing that reverts paid nothing. The metadata is the ERC-5564 convention: view tag ‖ 0xeeeeeeee ‖ 0xee…ee ‖ amount (wei) for ETH, view tag ‖ a9059cbb ‖
// token ‖ amount for a token, the amount being what the landed exit credits (its value units times UNIT). The announcement is not bound to the
// block: a leader that skips it costs the recipient finding the payment, never the money (the sender's wallet keeps the same fields and anyone
// can announce them).
import { cleanAnnounce, ANNOUNCER } from '../tacit-leader/announce.mjs';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { bytesOf, hexOf, calldataOf, decode, EXIT_LEN } from './abi.mjs';

export { ANNOUNCER };
export const ETH_ASSET = '0x' + '00'.repeat(31) + '01';
const UNIT = 10n ** 10n;
const topicOf = (sig) => hexOf(keccak_256(new TextEncoder().encode(sig)));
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
      m.set(key, { ...a, sent: !!e.sent, ...(e.own ? { own: true } : {}), ...(Number.isSafeInteger(e.from) ? { from: e.from } : {}), ...(Number(e.sentAt) ? { sentAt: Number(e.sentAt) } : {}), at: Number(e.at) || now(), ...(/^\d+$/.test(String(e.amount ?? '')) ? { amount: String(e.amount) } : {}), ...(Number.isFinite(Number(e.landedAt)) && e.landedAt != null ? { landedAt: Number(e.landedAt) } : {}) });
    }
  } catch (e) { log({ announceBookUnread: String(e?.message || e).slice(0, 200) }); }
  const save = () => {
    if (!store) return;
    try {
      store.write(JSON.stringify([...m].map(([key, a]) => ({ key, announce: { ...(a.scheme ? { scheme: a.scheme } : {}), ephemeralPublicKey: a.ephemeralPublicKey, viewTag: a.viewTag }, sent: a.sent, ...(a.own ? { own: true } : {}), ...(a.from != null ? { from: a.from } : {}), ...(a.sentAt ? { sentAt: a.sentAt } : {}), at: a.at, ...(a.amount ? { amount: a.amount } : {}), ...(a.landedAt != null ? { landedAt: a.landedAt } : {}) }))));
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
    /// a landed block's exit list (asset ‖ amount in value units ‖ address, 96 bytes each), `own` when this leader has just landed it; → how
    /// many keys it named
    landed(list, { own = false } = {}) {
      const b = bytesOf(list || '0x'), seen = new Map();
      for (let i = 0; i + EXIT_LEN <= b.length; i += EXIT_LEN) {
        const key = keyOf(b.subarray(i, i + 32), hexOf(b.subarray(i + 76, i + 96)));
        seen.set(key, (seen.get(key) || 0n) + BigInt(hexOf(b.subarray(i + 32, i + 64))));
      }
      let n = 0;
      for (const [key, units] of seen) {
        const a = m.get(key);
        if (!a || a.amount) continue;
        a.amount = String(units * UNIT); a.landedAt = now(); if (own) a.own = true; n++;
      }
      if (n) save();
      return n;
    },
    get: (key) => m.get(String(key).toLowerCase()) || null,
    /// written before the Announcer call is broadcast, with the Ethereum block its log is looked for from
    sending: (key, from) => { const a = m.get(String(key).toLowerCase()); if (a) { a.sent = true; a.from ??= from; a.sentAt = now(); save(); } },
    done: (key) => { const had = m.delete(String(key).toLowerCase()); if (had) save(); return had; },
    /// entries older than `ms` (sent or not) are let go: a spend the node dropped never lands, and its announcement must not wait forever
    expire(ms, t = now()) { let n = 0; for (const [k, a] of m) if (t - a.at > ms) { m.delete(k); n++; } if (n) save(); return n; },
    entries: () => [...m],
  };
}

const T_ANNOUNCEMENT = topicOf('Announcement(uint256,address,address,bytes,bytes)');
/// Whether `announcer` has logged exactly this announcement (by anyone: scheme, address, key and metadata) since Ethereum block `from`.
export async function announcedOn(rpc, announcer, from, to, a, amount, token) {
  const word = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
  const logs = await rpc.call('eth_getLogs', [{ address: announcer, topics: [T_ANNOUNCEMENT, word(a.scheme ?? 1), null, word(to)], fromBlock: '0x' + from.toString(16), toBlock: 'latest' }]);
  const key = hexOf(bytesOf(a.ephemeralPublicKey)), meta = metadataOf(a.viewTag, amount, token);
  return logs.some((lg) => {
    try { const [k, d] = decode(['bytes', 'bytes'], bytesOf(lg.data)); return hexOf(bytesOf(k)) === key && hexOf(bytesOf(d)) === meta; } catch { return false; }
  });
}

/// Sends the announcements whose exit has landed: at once for a block this leader landed, and `graceMs` after the landing was read for any other
/// (whoever landed it may announce it). `send(data)` broadcasts the Announcer call and does not wait for it to be mined; the mark that it is
/// being sent is written first, and the entry is done only once `seen` finds its log, so a restart in between neither loses it nor repeats it.
/// One broadcast and not seen is sent again after `retryMs`. At most `max` are sent a pass, none while `busy()`. → how many were sent.
export async function announceLeft({ book, send, seen, head, tokenOf, busy = () => false, now = () => Date.now(), graceMs = 120_000, retryMs = 1_800_000, max = 3, lookBack = 300, log = () => {} }) {
  let sent = 0;
  for (const [key, a] of book.entries()) {
    if (busy()) break;
    if (!a.amount || a.landedAt == null || (!a.own && now() - a.landedAt < graceMs)) continue;
    const [asset, to] = key.split(':');
    try {
      const amount = BigInt(a.amount), token = await tokenOf(asset);
      const from = a.from ?? Math.max(0, (await head()) - lookBack);
      if (await seen(from, to, a, amount, token)) { book.done(key); log({ announced: key }); continue; }
      if (sent >= max || (a.sent && now() - (a.sentAt || 0) < retryMs) || busy()) continue;
      book.sending(key, from);
      const tx = await send(announceCalldata(to, a, amount, token)).catch((e) => { a.sentAt = 0; throw e; });
      sent++;
      log({ announcing: key, tx });
    } catch (e) {
      log({ announceFailed: key, error: String(e?.message || e).slice(0, 200) });
    }
  }
  return sent;
}
