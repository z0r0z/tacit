// Stealth withdrawals: a Tacit chain exit (or a Pay pool withdrawal) paid to a one-time ERC-5564 address, so the receiving wallet is not linked
// to the recipient's public address. Scheme 1 (secp256k1, view tag), the canonical Announcer and the ERC-6538 registry, the same contracts on
// Ethereum, Base and Robinhood Chain. Nothing on chain changes: an exit already takes any 20-byte address in its signed body, and anyone may send
// withdraw(to). What rides along with the spend is the announcement's public half (ephemeral public key and view tag); the leader emits it when it
// pays the exit out (tacit-leader/announce.mjs), and anyone can send it again from what the sender's wallet kept.
// What it hides: who receives. What stays public: the amount and time of the exit (use round amounts and let time pass), and that this is scheme 1,
// which is not post-quantum (a future quantum attacker can link announcements to a meta-address; ERC-8441 scheme 3 is the hybrid successor).
// The receive side scans the announcer, recovers the one-time key, and signs an ERC-2612 permit so TAC can move with no ETH at that address.
import { keccak_256, secp } from './vendor/tacit-deps.min.js';

export const ANNOUNCER = '0x55649E01B5Df198D18D95b5cc5051630cfD45564';
export const REGISTRY = '0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538';
export const SCHEME_ID = 1;
export const T_ANNOUNCE = '0x5f0eab8057630ba7676c49b4f21a0231414e79474595be8e4c432fbf6bf0f4e7';
export const SCHEME_TOPIC = '0x' + '1'.padStart(64, '0');
export const TAC_TOKEN = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
export const ERC20_TRANSFER = 'a9059cbb';
export const TAC_UNIT = 10n ** 10n;                      // a chain unit (1e-8 TAC) in the ERC-20's 18-decimal units, as TacitBlocks.UNIT

/// What a one-time address must hold for its owner to move it into the Tacit chain with no ETH there: the leader's sweep fee (TAC wei) and `margin`
/// of it (a fraction, kept back for the fee to rise before the leader sends), plus the least the shield itself can carry (`minUnits`, chain units:
/// the chain's own fee and a hair over it, tacit-chain-client.js quote's `minUnits`). → TAC wei. The page asks the same of a sender, who sees it
/// before paying, and of the receive side, which sees it before offering the move.
export function moveMinimumWei(sweepFee, minUnits = 0n, { margin = 0.2 } = {}) {
  const fee = BigInt(sweepFee);
  return fee + (fee * BigInt(Math.round(margin * 1000))) / 1000n + BigInt(minUnits) * TAC_UNIT;
}

const te = new TextEncoder();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const hx = (b) => '0x' + hex(b);
const unhex = (h) => { const s = String(h).replace(/^0x/, ''); if (s.length % 2 || /[^0-9a-fA-F]/.test(s)) throw new Error('stealth: not hex'); return Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16)); };
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const sel = (sig) => hex(keccak_256(te.encode(sig)).slice(0, 4));
const N = secp.CURVE.n;
const P = secp.ProjectivePoint;

export function checksum(addr) {
  const a = String(addr).replace(/^0x/, '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(a)) throw new Error('stealth: not an address');
  const h = hex(keccak_256(te.encode(a)));
  return '0x' + Array.from(a, (c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
}
const addressOfPoint = (pt) => checksum(hex(keccak_256(pt.toRawBytes(false).slice(1)).slice(12)));

/// A scheme 1 meta-address: 0x + 132 hex, or st:eth:0x… → { PSpend, PView, meta } (both compressed, checked on the curve).
export function parseMeta(input) {
  const raw = String(input || '').trim().replace(/^st:eth:/i, '').replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{132}$/.test(raw)) throw new Error('stealth: a meta-address is two compressed public keys (66 bytes)');
  const PSpend = '0x' + raw.slice(0, 66).toLowerCase(), PView = '0x' + raw.slice(66).toLowerCase();
  P.fromHex(PSpend.slice(2)); P.fromHex(PView.slice(2));
  return { PSpend, PView, meta: '0x' + raw.toLowerCase() };
}
export const isMeta = (s) => /^(st:eth:)?(0x)?[0-9a-fA-F]{132}$/i.test(String(s || '').trim());

/// Sender: the one-time address for `meta` and the announcement's public half. `ephPriv` (32 bytes) only for tests or a re-derivation.
export function deriveStealth(meta, ephPriv = null) {
  const { PSpend, PView } = parseMeta(meta);
  const e = ephPriv ? unhex(ephPriv) : secp.utils.randomPrivateKey();
  const shared = secp.getSharedSecret(e, PView.slice(2), true);
  const sh = keccak_256(shared);
  const pt = P.fromHex(PSpend.slice(2)).add(P.BASE.multiply(BigInt(hx(sh)) % N));
  return { stealthAddress: addressOfPoint(pt), ephemeralPublicKey: hx(secp.getPublicKey(e, true)), viewTag: hx(sh.slice(0, 1)) };
}

/// ERC-5564 metadata for an ERC-20 transfer: view tag ‖ transfer selector ‖ token ‖ amount (token units), 57 bytes.
export function erc20Metadata(viewTag, token, amount) {
  const t = unhex(viewTag); if (t.length !== 1) throw new Error('stealth: a view tag is one byte');
  return '0x' + hex(t) + ERC20_TRANSFER + checksum(token).slice(2).toLowerCase() + word(amount);
}

/// ERC-5564 metadata for ETH: view tag ‖ 0xeeeeeeee ‖ 0xeeee…ee (20 bytes) ‖ amount (wei), 57 bytes.
export function ethMetadata(viewTag, amount) {
  const t = unhex(viewTag); if (t.length !== 1) throw new Error('stealth: a view tag is one byte');
  return '0x' + hex(t) + 'eeeeeeee' + 'ee'.repeat(20) + word(amount);
}

/// Announcer.announce(scheme, stealth, ephemeralPublicKey, metadata) calldata: anyone may send it, with no value. Scheme 1 here, 3 for ERC-8441.
export function announceCalldata(stealthAddress, ephemeralPublicKey, metadata, scheme = SCHEME_ID) {
  const tail = (h) => { const b = String(h).replace(/^0x/, ''); return word(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };
  const a = tail(ephemeralPublicKey);
  return '0x' + sel('announce(uint256,address,bytes,bytes)') + word(scheme) + word(BigInt(checksum(stealthAddress))) + word(128) + word(128 + a.length / 2) + a + tail(metadata);
}

/// ERC-6538: what an address registered under scheme 1, or null. `rpcCall(method, params)` is any JSON-RPC call (the client's own).
export async function metaOf(address, rpcCall) {
  const data = '0x' + sel('stealthMetaAddressOf(address,uint256)') + word(BigInt(checksum(address))) + word(SCHEME_ID);
  const r = String(await rpcCall('eth_call', [{ to: REGISTRY, data }, 'latest']) || '0x').replace(/^0x/, '');
  if (r.length < 128) return null;
  const off = Number(BigInt('0x' + r.slice(0, 64))), len = Number(BigInt('0x' + r.slice(off * 2, off * 2 + 64)));
  if (len !== 66) return null;
  try { return parseMeta(r.slice(off * 2 + 64, off * 2 + 64 + 132)).meta; } catch { return null; }
}

/// What the withdraw form was given → { meta } to pay by stealth, or { meta: null } when an address has registered none. Never falls back silently:
/// the caller says so and asks before an ordinary withdrawal.
/// With `pq` (ERC-8441 scheme 3, stealth-pq.js, loaded only then) a 1,250-byte meta-address is taken too, and an address's scheme 3 registration
/// is preferred to its scheme 1. Without it a scheme 3 meta-address is refused rather than read as something else.
export async function resolveTarget(input, rpcCall, { pq = false } = {}) {
  const v = String(input || '').trim();
  // With `pq` a payment is post-quantum or it is not made: a plain meta-address, or an address with no scheme 3 registration, is never paid by scheme 1 under
  // the post-quantum option's name (the page tells the sender that this one is protected against a quantum computer)
  if (isMeta(v)) {
    if (pq) throw new Error('stealth: that is a plain one-time address (ERC-5564 scheme 1), not a post-quantum one. Turn the post-quantum option off to pay it.');
    return { meta: parseMeta(v).meta, from: 'meta', scheme: 1 };
  }
  if (isPqMeta(v)) {
    if (!pq) throw new Error('stealth: that is a post-quantum (ERC-8441) meta-address, and post-quantum exits are off');
    return { meta: (await import('./stealth-pq.js')).parsePqMeta(v).meta, from: 'meta', scheme: 3 };
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error('stealth: an 0x address or a meta-address (st:eth:0x…)');
  if (pq) {
    const m3 = await (await import('./stealth-pq.js')).pqMetaOf(v, rpcCall);
    return m3 ? { meta: m3, from: 'registry', address: checksum(v), scheme: 3 } : { meta: null, from: 'registry', address: checksum(v), scheme: 3 };
  }
  return { meta: await metaOf(v, rpcCall), from: 'registry', address: checksum(v), scheme: 1 };
}
export const isPqMeta = (s) => /^(st:eth:)?(0x)?[0-9a-fA-F]{2500}$/i.test(String(s || '').trim());

/// stealthExit for either scheme: a scheme 3 meta-address goes through stealth-pq.js (loaded only then).
export async function stealthExitFor(meta, test = null) {
  if (isPqMeta(meta)) return (await import('./stealth-pq.js')).stealthExitPq(meta, test || {});
  return stealthExit(meta, test);
}

/// The fields a spend carries to its leader (POST /spend `announce`), and what the wallet keeps to send the announcement again itself.
export function stealthExit(meta, ephPriv = null) {
  const d = deriveStealth(meta, ephPriv);
  return { to: d.stealthAddress, announce: { ephemeralPublicKey: d.ephemeralPublicKey, viewTag: d.viewTag }, kept: { ...d, meta: parseMeta(meta).meta } };
}

// ---- receive side ----

/// An Announcement log → { stealthAddress, caller, ephemeralPublicKey, viewTag, token, amount } or null (scheme 1, ERC-20 or ETH metadata).
export function parseAnnouncement(log) {
  try {
    const t = log.topics || [];
    if (String(t[0]).toLowerCase() !== T_ANNOUNCE || BigInt(t[1]) !== 1n) return null;
    const d = String(log.data).replace(/^0x/, ''), at = (o) => Number(BigInt('0x' + d.slice(o * 2, o * 2 + 64)));
    const bytesAt = (o) => '0x' + d.slice(o * 2 + 64, o * 2 + 64 + at(o) * 2);
    const ephemeralPublicKey = bytesAt(at(0)), md = bytesAt(at(32)).slice(2);
    if (ephemeralPublicKey.length !== 68 || md.length < 2) return null;
    const s = md.slice(2, 10), token = s === ERC20_TRANSFER ? checksum(md.slice(10, 50)) : s === 'eeeeeeee' ? 'ETH' : null;
    return {
      stealthAddress: checksum(String(t[2]).slice(-40)), caller: checksum(String(t[3]).slice(-40)), ephemeralPublicKey, viewTag: '0x' + md.slice(0, 2),
      token, amount: token && md.length >= 114 ? BigInt('0x' + md.slice(50, 114)) : null, tx: log.transactionHash ?? null, block: log.blockNumber != null ? Number(BigInt(log.blockNumber)) : null,
    };
  } catch { return null; }
}

/// The payments among `logs` that `keys` ({ pView, pSpend } private, hex) can open, each with its one-time private key. `token` narrows to one asset.
export function scanStealth(logs, { pView, pSpend }, { token = null } = {}) {
  const out = [], v = unhex(pView), s = BigInt(hx(unhex(pSpend)));
  for (const l of logs || []) {
    const a = parseAnnouncement(l);
    if (!a || (token && (a.token || '').toLowerCase() !== token.toLowerCase())) continue;
    let sh;
    try { sh = keccak_256(secp.getSharedSecret(v, a.ephemeralPublicKey.slice(2), true)); } catch { continue; }
    if (hx(sh.slice(0, 1)) !== a.viewTag.toLowerCase()) continue;     // the cheap miss, 255 in 256
    const k = (s + BigInt(hx(sh))) % N;
    const priv = k.toString(16).padStart(64, '0');
    if (addressOfPoint(P.BASE.multiply(k)) !== a.stealthAddress) continue;
    out.push({ ...a, stealthPrivateKey: '0x' + priv });
  }
  return out;
}

/// eth_getLogs filter for scheme 1 announcements from `fromBlock` (a Tacit exit's caller is the leader).
/// Block numbers go out as hex quantities, as JSON-RPC wants them (a node such as anvil or geth refuses a bare number).
const quantity = (b) => (typeof b === 'number' || typeof b === 'bigint' ? '0x' + b.toString(16) : b);
export const announceFilter = (fromBlock, toBlock = 'latest') => ({ address: ANNOUNCER, topics: [T_ANNOUNCE, SCHEME_TOPIC], fromBlock: quantity(fromBlock), toBlock: quantity(toBlock) });

/// ERC-2612 permit, signed by the one-time key, so the TAC at a stealth address can move with no ETH there: TacitBlocks.sweepWithPermit takes it
/// into the Tacit chain (re-shield) with the fee the permit names, or TacitGasRelay spends it. `domain`: { name, version, chainId, verifyingContract }
/// as the token reports (TAC: read name() and the EIP-5267 eip712Domain() or DOMAIN_SEPARATOR() and check it matches).
export function permitDigest({ domain, owner, spender, value, nonce, deadline }) {
  const k = (s) => hex(keccak_256(te.encode(s)));
  const dom = keccak_256(unhex(k('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)') + k(domain.name) + k(domain.version) + word(domain.chainId) + word(BigInt(checksum(domain.verifyingContract)))));
  const st = keccak_256(unhex(k('Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)') + word(BigInt(checksum(owner))) + word(BigInt(checksum(spender))) + word(value) + word(nonce) + word(deadline)));
  return keccak_256(unhex('1901' + hex(dom) + hex(st)));
}
export async function signPermit(stealthPrivateKey, fields) {
  const sig = await secp.signAsync(permitDigest(fields), unhex(stealthPrivateKey));
  return { v: 27 + sig.recovery, r: '0x' + word(sig.r), s: '0x' + word(sig.s) };
}
