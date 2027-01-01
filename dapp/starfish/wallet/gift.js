// A private gift as a link, for Starfish beta (drawn by gift-ui.js on the /starfish/ card).
//
// The link holds a secret. The secret (with a PIN, when the sender asks for one) derives the keys of a one-time Starfish wallet; the sender pays that
// wallet's whole address with an ordinary private send; whoever opens the link derives the same wallet, scans, and moves what it holds to an address of
// their own (a private send to their own Starfish address, or an exit to an Ethereum address). Nothing here is a new kind of spend: the node, the chain
// and the proofs see two ordinary spends, and the first one's recipient is an address no one has linked to a person.
//
// Bearer, on purpose: whoever holds the link (and its PIN) can spend the gift, the sender included. That is what lets it reach someone with no wallet
// at all, and it is why the sender can take a gift back until it is claimed (the same sweep, to the sender's own address).
//
// Recovery from the sender's keys alone. Gift number `i` has the secret HMAC(sender root, "…secret" ‖ i) and the PIN HMAC(sender root, "…pin" ‖ i), and
// `i` is read off the chain, not kept: the notes the wallet has ever held plus the notes it has spent. Every spend raises it (a spend spends a note), a
// scan of the keys finds it again on any device, and the wallet refuses a second send while one is still landing, so no two gifts of one wallet share an
// index. The local record (`readGifts`) only remembers what a gift was for; `findGifts` rediscovers every gift from the keys and the chain.
//
// What this module never does: touch the DOM, the network or the wasm directly. The wallet adapter (starfish-v2-wallet.js) is handed in.

const te = new TextEncoder();
const DOMAIN = Object.freeze({
  secret: 'tacit-starfish-gift-secret-v1',
  pin: 'tacit-starfish-gift-pin-v1',
  pinKey: 'tacit-starfish-gift-pinkey-v1',
  root: 'tacit-starfish-gift-root-v1',
  rootPin: 'tacit-starfish-gift-root-pin-v1',
});
export const GIFT_VERSION = 'g1';
export const GIFT_FRAGMENT = 'gift';
// V1's claim links use the same cost: each PIN tried costs as much as a passphrase unlock.
export const PIN_ITERATIONS = 600_000;
// Crockford's base32 (no I, L, O or U): a typed 0 or O, 1 or I or L mean the same, so a PIN read aloud survives. Eight symbols are 40 bits.
const PIN_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const PIN_SYMBOLS = 8;

const said = (message, extra = {}) => Object.assign(new Error(message), { said: true }, extra);
const subtle = () => { const s = globalThis.crypto?.subtle; if (!s) throw said('This browser cannot make a gift link.'); return s; };
const concat = (...xs) => { const out = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of xs) { out.set(x, at); at += x.length; } return out; };
const u64be = (n) => { const o = new Uint8Array(8); new DataView(o.buffer).setBigUint64(0, BigInt(n)); return o; };
const rootBytes = (root) => {
  if (root instanceof Uint8Array) { if (root.length !== 32) throw new Error('a root is 32 bytes'); return new Uint8Array(root); }
  const s = String(root || '').replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/i.test(s)) throw new Error('a root is 32 bytes');
  return Uint8Array.from(s.match(/../g).map((h) => parseInt(h, 16)));
};
const sha256 = async (...parts) => new Uint8Array(await subtle().digest('SHA-256', concat(...parts)));
const hmac = async (key, ...parts) => {
  const k = await subtle().importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle().sign('HMAC', k, concat(...parts)));
};

export const b64u = {
  enc(bytes) { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  dec(text) {
    const t = String(text || '');
    if (!/^[A-Za-z0-9_-]*$/.test(t) || t.length % 4 === 1) return null;
    try { const s = atob(t.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (t.length % 4)) % 4)); return Uint8Array.from(s, (c) => c.charCodeAt(0)); } catch { return null; }
  },
};

// ───────────── the keys ─────────────

/// The secret of the sender's gift number `index`: 32 bytes only the sender's root can make again.
export async function giftSecretAt(senderRoot, index) {
  return hmac(rootBytes(senderRoot), te.encode(DOMAIN.secret), u64be(index));
}
/// The PIN of the sender's gift number `index`, as shown: two groups of four (`7H2K-9QXM`).
export async function giftPinAt(senderRoot, index) {
  const h = await hmac(rootBytes(senderRoot), te.encode(DOMAIN.pin), u64be(index));
  // 8 symbols of 5 bits from the first 5 bytes
  let bits = 0n; for (let i = 0; i < 5; i++) bits = (bits << 8n) | BigInt(h[i]);
  let out = ''; for (let i = PIN_SYMBOLS - 1; i >= 0; i--) out += PIN_ALPHABET[Number((bits >> BigInt(i * 5)) & 31n)];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}
/// What a typed PIN means: upper case, no spaces or dashes, O as 0, I and L as 1. Null when it is not a PIN at all.
export function normalizePin(text) {
  const t = String(text ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return t.length === PIN_SYMBOLS && [...t].every((c) => PIN_ALPHABET.includes(c)) ? t : null;
}
/// The 32-byte root of the one-time wallet: from the secret alone, or from the secret and the PIN (the PIN goes through PBKDF2 salted with the secret, so
/// a link alone, without its PIN, derives a wallet that holds nothing).
export async function giftRoot(secret, pin = '', { iterations = PIN_ITERATIONS } = {}) {
  const s = secret instanceof Uint8Array ? secret : new Uint8Array(secret);
  if (s.length !== 32) throw new Error('a gift secret is 32 bytes');
  if (pin === '' || pin == null) return sha256(te.encode(DOMAIN.root), s);
  const norm = normalizePin(pin);
  if (!norm) throw said('That is not a gift PIN: it has eight letters and numbers, like 7H2K-9QXM.');
  const base = await subtle().importKey('raw', te.encode(norm), 'PBKDF2', false, ['deriveBits']);
  const key = new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: concat(te.encode(DOMAIN.pinKey), s), iterations }, base, 256));
  return sha256(te.encode(DOMAIN.rootPin), s, key);
}

// ───────────── the link ─────────────

/// `gift=g1.<secret>.<0|1>`: the secret in base64url, then whether a PIN is needed (the PIN itself never rides in the link).
export const giftFragment = ({ secret, pinned }) => `${GIFT_FRAGMENT}=${GIFT_VERSION}.${b64u.enc(secret)}.${pinned ? 1 : 0}`;
export const giftHash = (link) => `#${giftFragment(link)}`;
export const giftUrl = (origin, link) => `${String(origin).replace(/\/+$/, '')}/starfish/${giftHash(link)}`;
/// → { secret: Uint8Array(32), pinned } or null for anything that is not a well-formed gift link fragment.
export function parseGiftHash(hash) {
  let v = null;
  try { v = new URLSearchParams(String(hash || '').replace(/^#/, '')).get(GIFT_FRAGMENT); } catch { return null; }
  const m = /^g1\.([A-Za-z0-9_-]{43})\.([01])$/.exec(v || '');
  if (!m) return null;
  const secret = b64u.dec(m[1]);
  return secret && secret.length === 32 ? { secret, pinned: m[2] === '1' } : null;
}

// ───────────── the index, read off the chain ─────────────

/// Gift numbers the wallet has used or may use next: the notes it has ever held plus the notes it has spent. `notes` is the adapter's `notes()`.
export function giftIndexOf(notes) {
  const list = Array.isArray(notes) ? notes : [];
  return list.length + list.filter((n) => n && n.spent != null).length;
}

// ───────────── the local record (a cache, never the only copy) ─────────────

const recKey = (short) => `tacit-starfish-gifts-v1:${short}`;
export function readGifts(short, storage = globalThis.localStorage) {
  try {
    const rows = JSON.parse(storage?.getItem(recKey(short)) || '[]');
    return Array.isArray(rows) ? rows.filter((r) => r && Number.isSafeInteger(r.i) && r.i >= 0) : [];
  } catch { return []; }
}
export function putGift(short, rec, storage = globalThis.localStorage) {
  try {
    const rows = readGifts(short, storage), at = rows.findIndex((r) => r.i === rec.i);
    if (at >= 0) rows[at] = { ...rows[at], ...rec }; else rows.push(rec);
    storage.setItem(recKey(short), JSON.stringify(rows));
    return true;
  } catch { return false; }
}

// ───────────── making a gift ─────────────

/// The sender's gift number `index` as a link: its secret, its PIN when pinned, the one-time wallet's keys and its whole address.
export async function giftAt(env, index, pinned) {
  const root = env.root();
  const secret = await giftSecretAt(root, index);
  const pin = pinned ? await giftPinAt(root, index) : '';
  const adapter = env.factory.forRoot(await giftRoot(secret, pin));
  return { index, secret, pin, pinned: !!pinned, adapter, address: await adapter.address(), link: { secret, pinned: !!pinned } };
}

/// Pays `amount` (value units) of `asset` privately to a new one-time wallet and returns its link (and PIN). The record is written before anything is
/// sent and says 'sending'; it says 'sent' once the node has taken the spend. `hooks.onStage` is the wallet's: 'fee', 'proof', 'accepted', 'landed'.
/// A failure before the node accepted the spend marks the record 'failed': nothing was sent, and the same number is used again. One no leader answered for is
/// marked 'unsure': it may still land, and until the wallet knows, its lock takes no other spend. A try the wallet's own lock
/// turns away leaves the number's earlier record as it was. A number whose wallet already holds or awaits money is refused: one link never pays for two gifts.
export async function makeGift(env, { asset, amount, pinned = false }, hooks = {}) {
  const w = env.wallet();
  if (!w) throw said('Connect your wallet first.');
  const value = BigInt(amount);
  if (value <= 0n) throw said('Enter an amount.');
  const short = await w.shortAddress();
  await w.balances();   // a scan first: the index and the notes the send will spend are the latest this wallet can know
  const index = giftIndexOf(await w.notes());
  // A number is one link, so two payments to it are one gift that the first claimer takes whole. The wallet's lock on a second send is this browser's
  // alone: the number's own wallet is read first, since another device or tab may have paid it with the payment still waiting for its block.
  // (the number's other wallet, with a PIN or without one, is read too: both are opened by the same secret. What cannot be read is not taken for empty)
  const [gift, other] = await Promise.all([giftAt(env, index, pinned), giftAt(env, index, !pinned)]);
  const both = await Promise.all([gift, other].map((one) => giftContents(one.adapter, { sure: true })));
  if (both.some((there) => Object.keys(there.have).length || Object.keys(there.coming).length)) throw said('A gift you made is still landing (perhaps on another device or tab). Make the next one once its block is in. Nothing was sent.');
  // (an earlier record under this number is put back if the wallet's own lock turns this try away, which it does before it reports any stage)
  const before = readGifts(short).find((r) => r.i === index) || null;
  const rec = { i: index, asset: Number(asset), amount: String(value), pinned: !!pinned, at: Date.now(), state: 'sending' };
  putGift(short, rec);
  let accepted = false, started = false;
  const onStage = (stage, info) => {
    started = true;
    if (stage === 'accepted' && !accepted) { accepted = true; putGift(short, { ...rec, state: 'sent' }); }
    hooks.onStage?.(stage, info, gift);
  };
  try {
    const sent = await w.send(Number(asset), value, gift.address, { ...(hooks.options || {}), onStage, confirm: hooks.confirm });
    // a spend the node took and then refused is not in any block: the gift was not made, and its number is free to use again
    if (sent?.receipt?.status === 'refused') {
      putGift(short, { ...rec, state: 'failed' });
      throw said('The node refused this gift, so it was not sent. Check your activity before you try again.', { refused: true });
    }
    if (!accepted) { accepted = true; putGift(short, { ...rec, state: 'sent' }); }
    return { ...gift, record: { ...rec, state: 'sent' }, sent };
  } catch (e) {
    if (!accepted) putGift(short, !started && before ? before : { ...rec, state: e?.unanswered ? 'unsure' : 'failed' });
    throw e;
  }
}

// ───────────── claiming (or taking back) a gift ─────────────

/// The one-time wallet of a link: with the PIN when the link wants one. A wrong PIN is not an error here: it is a wallet that holds nothing.
export async function openGift(env, link, pin = '') {
  const root = await giftRoot(link.secret, link.pinned ? pin : '');
  return env.factory.forRoot(root);
}

/// What the one-time wallet holds and what is on its way to it, by asset, in value units:
///   { have: {asset: worth of its notes}, send: {asset: the most one spend can move}, partial: {asset: it needs more than one spend}, coming: {asset: arriving, in the wallet's own balance terms} }.
/// `have` is the notes' worth at the pool's rate (what the sender's payment was worth, give or take rounding), not the wallet's balance: `balances()` is what an EXIT would pay, 10 bps less.
/// `sure`: throws when what is on its way could not be read, instead of leaving it out.
export async function giftContents(adapter, { sure = false } = {}) {
  const have = {}, send = {}, partial = {}, coming = {};
  for (const [asset, units] of Object.entries(await adapter.balances())) {
    if (BigInt(units) <= 0n) continue;
    const s = await adapter.sendable(Number(asset));
    if (BigInt(s.gross) > 0n) { have[asset] = BigInt(s.gross); send[asset] = BigInt(s.send); partial[asset] = !!s.partial; }
  }
  const unread = (e) => { if (sure) throw said('Starfish could not be asked just now whether an earlier gift is still on its way, so nothing was sent. Try again in a minute.', { cause: e }); return []; };
  for (const x of await adapter.pendingIncoming({ sure }).catch(unread)) if (BigInt(x.value) > 0n) coming[x.asset] = (coming[x.asset] || 0n) + BigInt(x.value);
  return { have, send, partial, coming };
}

const NOT_ENOUGH = /not enough in two notes/i;
/// Moves everything of `asset` that one spend can (the wallet's own `sendable`: the notes' worth less the fee, which is more than its balance less the fee) to `to`: a whole Starfish
/// address, a .wei name, or an Ethereum address (an exit). `feeUnits` is what a spend of notes pays now (the node's quote, value units): the page shows it before this is called,
/// and the node's own quote is held to a bound of one and a half times it. A rate that moved between the reading and the send makes the wallet say the notes do not cover it:
/// the amount then comes down by a millionth, then twice that, and so on, a few times. → the wallet's send result.
export async function sweepGift(adapter, { asset, to, feeUnits, hooks = {} }) {
  const fee = feeUnits == null ? null : BigInt(feeUnits);
  if (fee == null || fee < 0n) throw said('The Starfish fee has not loaded yet. Try again in a moment.');
  await adapter.balances();   // a scan first
  const { send } = await adapter.sendable(Number(asset));
  let amount = BigInt(send);
  if (amount <= 0n) throw said('This gift is no more than the Starfish fee for moving it, so there is nothing to claim.');
  const maxTip = fee * 3n / 2n + 10n;
  let last = null;
  for (let k = 0n; k < 12n && amount > 0n; k++) {
    try { return await adapter.send(Number(asset), amount, to, { maxTip, onStage: hooks.onStage, confirm: hooks.confirm }); }
    catch (e) { if (!NOT_ENOUGH.test(String(e?.message || e))) throw e; last = e; amount -= (1n + (amount >> 20n)) << k; }
  }
  throw said('Starfish could not fit this move to what the gift holds. Nothing was sent. Try again in a minute.', { cause: last });
}

// ───────────── rediscovery from the keys ─────────────

/// Every gift the sender's keys made that still holds something: walks the gift numbers from 0 to the index the chain gives now, derives each one-time
/// wallet, scans it, and reports `{ index, pinned, have }` for each that holds funds, trying the PIN-less wallet and the PIN's. This is the path back when
/// the local record is gone. `onStep(index, of)` reports progress. Slow by nature (a scan for each wallet): the page offers it as a button, not at load.
export async function findGifts(env, { from = 0, onStep = () => {} } = {}) {
  const w = env.wallet();
  if (!w) throw said('Connect your wallet first.');
  await w.balances();
  const top = giftIndexOf(await w.notes()), found = [];
  for (let i = from; i <= top; i++) {
    onStep(i, top);
    for (const pinned of [false, true]) {
      const gift = await giftAt(env, i, pinned);
      const { have } = await giftContents(gift.adapter);
      if (Object.keys(have).length) found.push({ index: i, pinned, have, link: gift.link, pin: gift.pin });
    }
  }
  return found;
}
